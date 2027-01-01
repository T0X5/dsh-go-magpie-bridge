import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { BRIDGE_DIRS, describe as describeResult, inspectBridge, syncBridge } from '../lib/bridge.js'

const roots = []

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'magpie-bridge-test-'))
  roots.push(root)
  return root
}

function setup() {
  const root = makeRoot()
  const homeDir = join(root, 'home')
  const dshHome = join(homeDir, '.dsh')
  const storageRoot = join(root, 'sdcard')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(storageRoot, { recursive: true })
  writeBridge(storageRoot, BRIDGE_DIRS[0])
  return {
    root,
    homeDir,
    dshHome,
    storageRoot,
    options: { homeDir, dshHome, storageRoot, guestStorageRoot: storageRoot },
  }
}

function writeBridge(storageRoot, rel, entries = ['skills', 'AGENTS.md', 'dsh-home.patch.yml']) {
  const dir = join(storageRoot, rel)
  mkdirSync(dir, { recursive: true })
  if (entries.includes('skills')) {
    mkdirSync(join(dir, 'skills'), { recursive: true })
    writeFileSync(join(dir, 'skills', 'demo.md'), '# demo\n')
  }
  if (entries.includes('AGENTS.md')) writeFileSync(join(dir, 'AGENTS.md'), 'agents\n')
  if (entries.includes('dsh-home.patch.yml')) writeFileSync(join(dir, 'dsh-home.patch.yml'), 'patch\n')
  return dir
}

function destinations({ homeDir, dshHome }) {
  return {
    skills: join(homeDir, '.agents/skills'),
    agents: join(homeDir, '.agents/AGENTS.md'),
    patch: join(dshHome, 'cordis.patch.yml'),
  }
}

function guestTarget(storageRoot, rel, name) {
  return `${storageRoot}/${rel}/${name}`
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('syncBridge', () => {
  it('links the three bridge paths into home and DSH_HOME', () => {
    const ctx = setup()
    const result = syncBridge(ctx.options)
    const paths = destinations(ctx)
    assert.equal(result.bridge, BRIDGE_DIRS[0])
    assert.deepEqual(result.linked.sort(), ['~/.agents/AGENTS.md', '~/.agents/skills', '~/.dsh/cordis.patch.yml'])
    assert.equal(result.changed, true)
    assert.equal(lstatSync(paths.skills).isSymbolicLink(), true)
    assert.equal(lstatSync(paths.agents).isSymbolicLink(), true)
    assert.equal(lstatSync(paths.patch).isSymbolicLink(), true)
    assert.equal(readlinkSync(paths.skills), guestTarget(ctx.storageRoot, BRIDGE_DIRS[0], 'skills'))
    assert.equal(readlinkSync(paths.agents), guestTarget(ctx.storageRoot, BRIDGE_DIRS[0], 'AGENTS.md'))
    assert.equal(readlinkSync(paths.patch), guestTarget(ctx.storageRoot, BRIDGE_DIRS[0], 'dsh-home.patch.yml'))
    assert.equal(readFileSync(paths.patch, 'utf8'), 'patch\n')
  })

  it('is idempotent', () => {
    const ctx = setup()
    syncBridge(ctx.options)
    const result = syncBridge(ctx.options)
    assert.equal(result.changed, false)
    assert.deepEqual(result.linked, [])
    assert.deepEqual(result.removed, [])
    assert.equal(result.unchanged.length, 3)
  })

  it('prefers the stable channel and falls back to debug', () => {
    const ctx = setup()
    writeBridge(ctx.storageRoot, BRIDGE_DIRS[1])
    assert.equal(syncBridge(ctx.options).bridge, BRIDGE_DIRS[0])

    const debugOnly = setup()
    rmSync(join(debugOnly.storageRoot, BRIDGE_DIRS[0]), { recursive: true, force: true })
    writeBridge(debugOnly.storageRoot, BRIDGE_DIRS[1])
    const result = syncBridge(debugOnly.options)
    assert.equal(result.bridge, BRIDGE_DIRS[1])
    assert.equal(
      readlinkSync(destinations(debugOnly).patch),
      guestTarget(debugOnly.storageRoot, BRIDGE_DIRS[1], 'dsh-home.patch.yml'),
    )
  })

  it('replaces its own link when the channel changes', () => {
    const ctx = setup()
    const debugStorage = makeRoot()
    writeBridge(debugStorage, BRIDGE_DIRS[1])
    const guestRoot = '/sdcard'
    syncBridge({ ...ctx.options, storageRoot: debugStorage, guestStorageRoot: guestRoot })
    assert.equal(
      readlinkSync(destinations(ctx).skills),
      guestTarget(guestRoot, BRIDGE_DIRS[1], 'skills'),
    )

    const result = syncBridge({ ...ctx.options, guestStorageRoot: guestRoot })
    assert.equal(result.bridge, BRIDGE_DIRS[0])
    assert.equal(result.linked.length, 3)
    assert.equal(
      readlinkSync(destinations(ctx).skills),
      guestTarget(guestRoot, BRIDGE_DIRS[0], 'skills'),
    )
  })

  it('keeps user files, user directories and foreign symlinks', () => {
    const ctx = setup()
    const paths = destinations(ctx)
    mkdirSync(join(ctx.homeDir, '.agents'), { recursive: true })
    writeFileSync(paths.agents, 'my instructions\n')
    mkdirSync(paths.skills, { recursive: true })
    writeFileSync(join(paths.skills, 'own.md'), 'own\n')
    symlinkSync('/somewhere/else.yml', paths.patch)

    const result = syncBridge(ctx.options)
    assert.equal(result.changed, false)
    assert.deepEqual(result.skipped.sort(), ['~/.agents/AGENTS.md', '~/.agents/skills', '~/.dsh/cordis.patch.yml'])
    assert.equal(readFileSync(paths.agents, 'utf8'), 'my instructions\n')
    assert.equal(lstatSync(paths.skills).isDirectory(), true)
    assert.equal(readlinkSync(paths.patch), '/somewhere/else.yml')
  })

  it('removes owned links when the bridge disappears', () => {
    const ctx = setup()
    syncBridge(ctx.options)
    rmSync(join(ctx.storageRoot, BRIDGE_DIRS[0]), { recursive: true, force: true })
    const result = syncBridge(ctx.options)
    assert.equal(result.bridge, null)
    assert.equal(result.removed.length, 3)
    for (const path of Object.values(destinations(ctx))) {
      assert.throws(() => lstatSync(path), { code: 'ENOENT' })
    }
  })

  it('only links entries that exist in the bridge', () => {
    const ctx = setup()
    rmSync(join(ctx.storageRoot, BRIDGE_DIRS[0], 'AGENTS.md'))
    const result = syncBridge(ctx.options)
    assert.equal(result.linked.length, 2)
    assert.throws(() => lstatSync(destinations(ctx).agents), { code: 'ENOENT' })
    assert.equal(
      readlinkSync(destinations(ctx).skills),
      guestTarget(ctx.storageRoot, BRIDGE_DIRS[0], 'skills'),
    )
  })

  it('refuses to write through a symlinked parent directory', () => {
    const ctx = setup()
    const outside = join(ctx.root, 'outside')
    mkdirSync(outside, { recursive: true })
    const agents = join(ctx.homeDir, '.agents')
    symlinkSync(outside, agents)

    const result = syncBridge(ctx.options)
    assert.equal(result.linked.length, 1)
    assert.ok(result.skipped.includes('~/.agents/skills'))
    assert.ok(result.skipped.includes('~/.agents/AGENTS.md'))
    assert.equal(lstatSync(agents).isSymbolicLink(), true)
    assert.deepEqual(readdirSync(outside), [])
  })

  it('reports readable messages for the native action', () => {
    const ctx = setup()
    const linked = syncBridge(ctx.options)
    assert.match(describeResult(linked, true), /已建立 3 个桥接链接/)
    const ready = syncBridge(ctx.options)
    assert.equal(describeResult(ready, true), 'Magpie 桥接已就绪')
    rmSync(join(ctx.storageRoot, BRIDGE_DIRS[0]), { recursive: true, force: true })
    const missing = syncBridge(ctx.options)
    assert.match(describeResult(missing, true), /未找到 Magpie 桥接目录/)
  })
})

describe('inspectBridge', () => {
  const states = (status) => Object.fromEntries(status.entries.map((entry) => [entry.id, entry.state]))

  it('is read-only and reports missing before sync, linked after', () => {
    const ctx = setup()
    const before = inspectBridge(ctx.options)
    assert.equal(before.bridge, BRIDGE_DIRS[0])
    assert.deepEqual(states(before), { skills: 'missing', agents: 'missing', patch: 'missing' })
    assert.throws(() => lstatSync(destinations(ctx).skills), { code: 'ENOENT' })

    syncBridge(ctx.options)
    const after = inspectBridge(ctx.options)
    assert.deepEqual(states(after), { skills: 'linked', agents: 'linked', patch: 'linked' })
    assert.equal(after.entries.every((entry) => entry.available), true)
  })

  it('reports blocked destinations and symlinked parents', () => {
    const ctx = setup()
    const paths = destinations(ctx)
    mkdirSync(join(ctx.homeDir, '.agents'), { recursive: true })
    writeFileSync(paths.agents, 'my instructions\n')
    symlinkSync('/somewhere/else.yml', paths.patch)
    assert.equal(states(inspectBridge(ctx.options)).agents, 'blocked')
    assert.equal(states(inspectBridge(ctx.options)).patch, 'blocked')

    const linkedParent = setup()
    const outside = join(linkedParent.root, 'outside')
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(linkedParent.homeDir, '.agents'))
    assert.equal(states(inspectBridge(linkedParent.options)).skills, 'blocked')
    assert.equal(states(inspectBridge(linkedParent.options)).agents, 'blocked')
  })

  it('reports stale owned links when the channel changes or the bridge disappears', () => {
    const ctx = setup()
    const guestRoot = '/sdcard'
    const debugStorage = makeRoot()
    writeBridge(debugStorage, BRIDGE_DIRS[1])
    syncBridge({ ...ctx.options, storageRoot: debugStorage, guestStorageRoot: guestRoot })
    const switched = inspectBridge({ ...ctx.options, guestStorageRoot: guestRoot })
    assert.equal(switched.bridge, BRIDGE_DIRS[0])
    assert.deepEqual(states(switched), { skills: 'stale', agents: 'stale', patch: 'stale' })

    rmSync(join(ctx.storageRoot, BRIDGE_DIRS[0]), { recursive: true, force: true })
    const gone = inspectBridge({ ...ctx.options, guestStorageRoot: guestRoot })
    assert.equal(gone.bridge, null)
    assert.deepEqual(states(gone), { skills: 'stale', agents: 'stale', patch: 'stale' })
    assert.equal(gone.entries.every((entry) => entry.available === false), true)
  })

  it('reports missing when the bridge has no sources yet', () => {
    const ctx = setup()
    rmSync(join(ctx.storageRoot, BRIDGE_DIRS[0]), { recursive: true, force: true })
    const status = inspectBridge(ctx.options)
    assert.equal(status.bridge, null)
    assert.deepEqual(states(status), { skills: 'missing', agents: 'missing', patch: 'missing' })
  })
})
