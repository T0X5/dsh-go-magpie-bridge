import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { BRIDGE_DIRS } from '../lib/bridge.js'
import { RESYNC_PATH, STATUS_PATH, apply, handleResync, handleStatus } from '../lib/index.js'

const roots = []

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'magpie-bridge-web-'))
  roots.push(root)
  return root
}

function setup() {
  const root = makeRoot()
  const homeDir = join(root, 'home')
  const dshHome = join(homeDir, '.dsh')
  const storageRoot = join(root, 'sdcard')
  mkdirSync(dshHome, { recursive: true })
  const dir = join(storageRoot, BRIDGE_DIRS[0])
  mkdirSync(join(dir, 'skills'), { recursive: true })
  writeFileSync(join(dir, 'skills', 'demo.md'), '# demo\n')
  writeFileSync(join(dir, 'AGENTS.md'), 'agents\n')
  writeFileSync(join(dir, 'dsh-home.patch.yml'), 'patch\n')
  return { root, homeDir, dshHome, storageRoot, options: { homeDir, dshHome, storageRoot, guestStorageRoot: storageRoot } }
}

function request(path, init) {
  return new Request('http://127.0.0.1' + path, init)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('web routes', () => {
  it('reports bridge status without touching the filesystem', async () => {
    const ctx = setup()
    const response = await handleStatus(request(STATUS_PATH), ctx.options)
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.ok, true)
    assert.equal(data.status.bridge, BRIDGE_DIRS[0])
    assert.deepEqual(
      data.status.entries.map((entry) => [entry.id, entry.state]),
      [
        ['skills', 'missing'],
        ['agents', 'missing'],
        ['patch', 'missing'],
      ],
    )
  })

  it('resyncs the links and answers in the requested language', async () => {
    const ctx = setup()
    const zh = await handleResync(
      request(RESYNC_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'zh' }),
      }),
      ctx.options,
    )
    assert.equal(zh.status, 200)
    const zhData = await zh.json()
    assert.equal(zhData.ok, true)
    assert.match(zhData.message, /已建立 3 个桥接链接/)
    assert.equal(zhData.result.linked.length, 3)

    const en = await handleResync(
      request(RESYNC_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
      ctx.options,
    )
    const enData = await en.json()
    assert.equal(enData.ok, true)
    assert.equal(enData.message, 'Magpie bridge is ready')
  })

  it('falls back to Chinese for an empty or malformed body', async () => {
    const ctx = setup()
    const response = await handleResync(request(RESYNC_PATH, { method: 'POST', body: 'not json' }), ctx.options)
    const data = await response.json()
    assert.equal(data.ok, true)
    assert.match(data.message, /已建立 3 个桥接链接/)
  })

  it('reports a failed resync with HTTP 500', async () => {
    const options = {
      get homeDir() {
        throw new Error('boom')
      },
    }
    const response = await handleResync(
      request(RESYNC_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'zh' }),
      }),
      options,
    )
    assert.equal(response.status, 500)
    const data = await response.json()
    assert.equal(data.ok, false)
    assert.match(data.message, /接桥失败：boom/)
  })

  it('registers both routes and the native action', () => {
    const routes = []
    const actions = []
    const ctx = {
      logger: { info() {}, warn() {} },
      inject(deps, callback) {
        if (deps.includes('dshGo')) {
          callback({ dshGo: { on: (id, fn) => { actions.push({ id, fn }); return () => {} } } })
        }
        if (deps.includes('connection')) {
          callback({
            effect(fn) { return fn() },
            connection: { fetch: { register(spec) { routes.push(spec); return () => {} } } },
          })
        }
        return () => {}
      },
    }
    const savedHome = process.env.HOME
    const savedDshHome = process.env.DSH_HOME
    const root = makeRoot()
    process.env.HOME = join(root, 'home')
    process.env.DSH_HOME = join(root, 'home', '.dsh')
    mkdirSync(process.env.DSH_HOME, { recursive: true })
    try {
      apply(ctx)
    } finally {
      process.env.HOME = savedHome
      if (savedDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = savedDshHome
    }
    assert.deepEqual(
      routes.map((route) => [route.path, route.methods, route.requestBody]),
      [
        [STATUS_PATH, ['GET'], 'buffered'],
        [RESYNC_PATH, ['POST'], 'buffered'],
      ],
    )
    assert.equal(actions.length, 1)
    assert.equal(actions[0].id, 'resync')
  })
})
