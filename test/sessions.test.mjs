import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { BRIDGE_DIRS, syncSessions } from '../lib/bridge.js'

const roots = []

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'magpie-sessions-test-'))
  roots.push(root)
  return root
}

function setup() {
  const root = makeRoot()
  const homeDir = join(root, 'home')
  const dshHome = join(homeDir, '.dsh')
  const storageRoot = join(root, 'sdcard')
  const bridgeDir = join(storageRoot, BRIDGE_DIRS[0])
  mkdirSync(join(bridgeDir, 'skills'), { recursive: true })
  writeFileSync(join(bridgeDir, 'skills', 'demo.md'), '# demo\n')
  mkdirSync(join(dshHome, 'sessions'), { recursive: true })
  return {
    root,
    homeDir,
    dshHome,
    storageRoot,
    target: join(bridgeDir, 'sessions'),
    options: { homeDir, dshHome, storageRoot, guestStorageRoot: storageRoot },
  }
}

function writeSession(dshHome, project, session, name, content) {
  const dir = join(dshHome, 'sessions', project, session)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), content)
  return dir
}

function mirrored(ctx, project, session, name) {
  return join(ctx.target, project, session, name)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('syncSessions', () => {
  it('mirrors a session file into the bridge home and is idempotent', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'frame-a')
    const first = await syncSessions(ctx.options)
    assert.equal(first.bridge, BRIDGE_DIRS[0])
    assert.equal(first.copied, 1)
    assert.equal(readFileSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v4.jsonl.zstd'), 'utf8'), 'frame-a')

    const second = await syncSessions(ctx.options)
    assert.equal(second.copied, 0)
    assert.equal(second.appended, 0)
    assert.equal(second.unchanged, 1)
  })

  it('copies only the appended tail when a session grows', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'frame-a')
    await syncSessions(ctx.options)
    writeFileSync(
      join(ctx.dshHome, 'sessions', '--proj--', 'session-abc', 'session.v4.jsonl.zstd'),
      'frame-a|frame-b',
    )
    const result = await syncSessions(ctx.options)
    assert.equal(result.appended, 1)
    assert.equal(readFileSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v4.jsonl.zstd'), 'utf8'), 'frame-a|frame-b')
  })

  it('mirrors subagent directories but leaves mnemon internals out', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'main')
    writeSession(ctx.dshHome, '--proj--', '03a2f689-bded-462c-bcb9-c0654ac98f87', 'session.v4.jsonl.zstd', 'sub')
    writeSession(ctx.dshHome, '--proj--', 'mnemon-run-v1-11111111-2222-3333-4444-555555555555', 'session.v4.jsonl.zstd', 'inside')
    writeSession(ctx.dshHome, '--proj--', 'mnemon-task-v1-11111111-2222-3333-4444-555555555555', 'session.v4.jsonl.zstd', 'inside')
    writeSession(ctx.dshHome, '.dsh-go-lifecycle', 'session-abc', 'session.v4.jsonl.zstd', 'life')
    const result = await syncSessions(ctx.options)
    assert.equal(result.copied, 2)
    assert.ok(result.watchDirs.includes(join(ctx.dshHome, 'sessions')))
    assert.ok(result.watchDirs.includes(join(ctx.dshHome, 'sessions', '--proj--')))
    assert.ok(result.watchDirs.includes(join(ctx.dshHome, 'sessions', '--proj--', 'session-abc')))
    assert.ok(result.watchDirs.includes(join(ctx.dshHome, 'sessions', '--proj--', '03a2f689-bded-462c-bcb9-c0654ac98f87')))
    assert.equal(result.watchDirs.some((dir) => dir.includes('mnemon') || dir.includes('.dsh-go-lifecycle')), false)
    assert.equal(existsSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v4.jsonl.zstd')), true)
    assert.equal(existsSync(mirrored(ctx, '--proj--', '03a2f689-bded-462c-bcb9-c0654ac98f87', 'session.v4.jsonl.zstd')), true)
    assert.equal(existsSync(join(ctx.target, '--proj--', 'mnemon-run-v1-11111111-2222-3333-4444-555555555555')), false)
    assert.equal(existsSync(join(ctx.target, '--proj--', 'mnemon-task-v1-11111111-2222-3333-4444-555555555555')), false)
    assert.equal(existsSync(join(ctx.target, '.dsh-go-lifecycle')), false)
  })

  it('recopies when the source is rewritten shorter', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'long-content')
    await syncSessions(ctx.options)
    writeFileSync(
      join(ctx.dshHome, 'sessions', '--proj--', 'session-abc', 'session.v4.jsonl.zstd'),
      'new',
    )
    const result = await syncSessions(ctx.options)
    assert.equal(result.copied, 1)
    assert.equal(readFileSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v4.jsonl.zstd'), 'utf8'), 'new')
  })

  it('only mirrors the newest generation and removes older mirrored ones', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'v4')
    await syncSessions(ctx.options)
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v5.jsonl.zstd', 'v5')
    const result = await syncSessions(ctx.options)
    assert.equal(result.copied, 1)
    assert.equal(result.removed, 1)
    assert.equal(existsSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v4.jsonl.zstd')), false)
    assert.equal(readFileSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v5.jsonl.zstd'), 'utf8'), 'v5')
  })

  it('removes a mirrored session when the source session goes away', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'x')
    await syncSessions(ctx.options)
    rmSync(join(ctx.dshHome, 'sessions', '--proj--', 'session-abc'), { recursive: true, force: true })
    const result = await syncSessions(ctx.options)
    assert.equal(result.removed, 1)
    assert.equal(existsSync(join(ctx.target, '--proj--', 'session-abc')), false)
  })

  it('returns quietly without a bridge or source sessions folder', async () => {
    const ctx = setup()
    rmSync(join(ctx.storageRoot, BRIDGE_DIRS[0]), { recursive: true, force: true })
    const noBridge = await syncSessions(ctx.options)
    assert.equal(noBridge.bridge, null)
    assert.equal(noBridge.copied, 0)

    const ctx2 = setup()
    rmSync(join(ctx2.dshHome, 'sessions'), { recursive: true, force: true })
    const noSource = await syncSessions(ctx2.options)
    assert.equal(noSource.bridge, BRIDGE_DIRS[0])
    assert.equal(noSource.copied, 0)
    assert.deepEqual(noSource.watchDirs, [])
  })

  it('skips while another sync holds the mirror lock', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'x')
    mkdirSync(join(ctx.storageRoot, BRIDGE_DIRS[0], '.magpie-bridge-sessions.lock'))
    const result = await syncSessions(ctx.options)
    assert.equal(result.busy, true)
    assert.equal(result.copied, 0)
  })

  it('replaces a same-length rewritten source', async () => {
    const ctx = setup()
    writeSession(ctx.dshHome, '--proj--', 'session-abc', 'session.v4.jsonl.zstd', 'aaaa')
    await syncSessions(ctx.options)
    const source = join(ctx.dshHome, 'sessions', '--proj--', 'session-abc', 'session.v4.jsonl.zstd')
    writeFileSync(source, 'bbbb')
    // /tmp can keep the same mtime for two writes in one tick; make the
    // rewrite visible as a new generation regardless of filesystem timing.
    const later = new Date(Date.now() + 2000)
    utimesSync(source, later, later)
    const result = await syncSessions(ctx.options)
    assert.equal(result.copied, 1)
    assert.equal(readFileSync(mirrored(ctx, '--proj--', 'session-abc', 'session.v4.jsonl.zstd'), 'utf8'), 'bbbb')
  })
})
