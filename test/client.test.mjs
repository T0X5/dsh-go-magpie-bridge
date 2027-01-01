import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, it } from 'node:test'

const CLIENT = fileURLToPath(new URL('../client.js', import.meta.url))
const code = readFileSync(CLIENT, 'utf8')

function depsChanged(previous, next) {
  if (previous === undefined || next === undefined) return true
  return previous.length !== next.length || previous.some((value, index) => value !== next[index])
}

/** 极简 React hooks 渲染器，只覆盖本插件用到的 useState / useRef / useEffect / useCallback。 */
function createReactHarness() {
  const slots = []
  let index = 0
  let dirty = false
  let mounted = null
  let lastTree = null

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useState(initial) {
      const i = index++
      if (slots[i] === undefined) {
        slots[i] = { value: typeof initial === 'function' ? initial() : initial }
      }
      const slot = slots[i]
      return [
        slot.value,
        (next) => {
          slot.value = typeof next === 'function' ? next(slot.value) : next
          dirty = true
        },
      ]
    },
    useRef(initial) {
      const i = index++
      if (slots[i] === undefined) slots[i] = { current: initial }
      return slots[i]
    },
    useEffect(fn, deps) {
      const i = index++
      const previous = slots[i]
      if (previous === undefined || depsChanged(previous.deps, deps)) {
        slots[i] = { deps, fn, pending: true, cleanup: previous?.cleanup }
      }
    },
    useCallback(fn, deps) {
      const i = index++
      const previous = slots[i]
      if (previous === undefined || depsChanged(previous.deps, deps)) slots[i] = { deps, fn }
      return slots[i].fn
    },
  }

  function renderOnce() {
    index = 0
    lastTree = mounted.component(mounted.props)
    for (const slot of slots) {
      if (slot !== undefined && slot.pending === true) {
        slot.pending = false
        if (typeof slot.cleanup === 'function') slot.cleanup()
        const cleanup = slot.fn()
        slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined
      }
    }
    return lastTree
  }

  return {
    React,
    mount(component, props) {
      slots.length = 0
      mounted = { component, props }
      return renderOnce()
    },
    async settle() {
      for (let round = 0; round < 8; round++) {
        for (let i = 0; i < 8; i++) await Promise.resolve()
        if (!dirty) continue
        dirty = false
        renderOnce()
      }
      return lastTree
    },
  }
}

function loadClient(React, extraModules = {}) {
  let definition
  const calls = []
  const timers = []
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) {
          definition = def
        },
      },
    },
    document: { documentElement: { lang: 'zh-CN' }, body: { tagName: 'BODY' } },
    fetch: async (url, init) => {
      calls.push({ url: String(url), init })
      return sandbox.__respond(url, init)
    },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms })
      return timers.length
    },
    clearTimeout: () => {},
    console,
  }
  sandbox.__respond = async () => ({ ok: false, status: 500, json: async () => ({}) })
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.equal(typeof definition?.id, 'string', 'client bundle registers with the module loader')
  const plugin = definition.factory((id) => {
    if (id === 'react') return React
    if (id in extraModules) return extraModules[id]
    throw new Error('unexpected require: ' + id)
  })
  return { definition, plugin, sandbox, calls, timers }
}

function setupClient(responder, extraModules = {}) {
  const harness = createReactHarness()
  const { plugin, sandbox, calls, timers } = loadClient(harness.React, extraModules)
  sandbox.__respond = responder
  let dictionaries
  const registrations = []
  const t = (key) => dictionaries?.zh?.[key] ?? key
  const ctx = {
    locale: {
      bind: () => t,
      register: (ns, dicts) => {
        dictionaries = dicts
        return () => {}
      },
      getSnapshot: () => ({ active: 'zh' }),
    },
    effect: (fn) => fn(),
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  const find = (name, id) => registrations.find((r) => r.options.name === name && r.options.id === id)
  return { harness, plugin, sandbox, calls, timers, registrations, t, dictionaries, find }
}

function elements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) elements(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.children) elements(node.children, predicate, out)
  return out
}

function textOf(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return node.children ? node.children.map(textOf).join('') : ''
}

const findButton = (tree) => elements(tree, (el) => el.type === 'button')[0]

describe('client bundle', () => {
  it('registers dictionaries and three slot entries', () => {
    const { registrations, t, dictionaries, find } = setupClient(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    assert.equal(typeof dictionaries.zh, 'object')
    assert.equal(typeof dictionaries.en, 'object')
    assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
    assert.deepEqual(
      registrations.map((entry) => [entry.options.name, entry.options.id]),
      [
        ['conversation.input.left', 'dsh-magpie-bridge-relink'],
        ['plugins.detail.actions', 'dsh-magpie-bridge-relink'],
        ['plugins.detail.section', 'dsh-magpie-bridge-status'],
      ],
    )
    for (const entry of registrations) {
      const face = entry.options.inject()
      assert.equal(face.t, t)
      assert.equal(face.localeApi.getSnapshot().active, 'zh')
    }
    assert.ok(find('conversation.input.left', 'dsh-magpie-bridge-relink'))
  })

  it('composer button posts a resync and shows the result', async () => {
    const payload = { ok: true, message: '已建立 3 个桥接链接；MCP 中枢需重启引擎后生效', result: {} }
    const { harness, calls, find } = setupClient(async () => ({ ok: true, status: 200, json: async () => payload }))
    const entry = find('conversation.input.left', 'dsh-magpie-bridge-relink')
    const face = entry.options.inject()
    let tree = harness.mount(entry.component, { t: face.t, localeApi: face.localeApi })
    const button = findButton(tree)
    assert.match(textOf(tree), /重建桥接/)
    assert.equal(button.props.disabled, false)

    button.props.onClick()
    tree = await harness.settle()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/magpie-bridge/resync')
    assert.equal(calls[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(calls[0].init.body), { locale: 'zh' })
    assert.match(textOf(tree), /已建立 3 个桥接链接/)
    assert.equal(findButton(tree).props.disabled, false)
  })

  it('shows the server message when resync fails', async () => {
    const { harness, find } = setupClient(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, message: '接桥失败：boom' }),
    }))
    const entry = find('conversation.input.left', 'dsh-magpie-bridge-relink')
    const face = entry.options.inject()
    const tree = harness.mount(entry.component, { t: face.t, localeApi: face.localeApi })
    findButton(tree).props.onClick()
    const next = await harness.settle()
    assert.match(textOf(next), /接桥失败：boom/)
  })

  it('falls back to the generic failure text for network errors', async () => {
    const { harness, find } = setupClient(async () => {
      throw new Error('network down')
    })
    const entry = find('conversation.input.left', 'dsh-magpie-bridge-relink')
    const face = entry.options.inject()
    const tree = harness.mount(entry.component, { t: face.t, localeApi: face.localeApi })
    findButton(tree).props.onClick()
    const next = await harness.settle()
    assert.match(textOf(next), /重建失败/)
  })

  it('detail contributions ignore other plugins', () => {
    const { find } = setupClient(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    const actions = find('plugins.detail.actions', 'dsh-magpie-bridge-relink')
    const actionFace = actions.options.inject()
    assert.equal(actions.component({ ...actionFace, subject: { kind: 'bundle', pkg: { name: 'dsh-other' } } }), null)
    assert.equal(typeof actions.component({ ...actionFace, subject: { kind: 'bundle', pkg: { name: 'dsh-magpie-bridge' } } }).type, 'function')

    const section = find('plugins.detail.section', 'dsh-magpie-bridge-status')
    const sectionFace = section.options.inject()
    const foreign = { kind: 'row', pkg: { name: 'dsh-other' }, row: { rowId: 'other', moduleName: 'other' } }
    assert.equal(section.component({ ...sectionFace, subject: foreign }), null)
  })

  it('detail section shows bridge status and reloads it after resync', async () => {
    const status = {
      bridge: 'Download/Magpie/dsh-go-home',
      entries: [
        { id: 'skills', label: '~/.agents/skills', state: 'linked' },
        { id: 'agents', label: '~/.agents/AGENTS.md', state: 'missing' },
        { id: 'patch', label: '~/.dsh/cordis.patch.yml', state: 'blocked' },
      ],
    }
    const { harness, calls, find } = setupClient(async (url) => {
      if (String(url).startsWith('/api/magpie-bridge/status')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, status }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, message: 'Magpie 桥接已就绪', result: {} }) }
    })
    const entry = find('plugins.detail.section', 'dsh-magpie-bridge-status')
    const face = entry.options.inject()
    const subject = { kind: 'bundle', pkg: { name: 'dsh-magpie-bridge' } }
    const wrapper = harness.mount(entry.component, { ...face, subject })
    assert.equal(typeof wrapper.type, 'function')
    let tree = harness.mount(wrapper.type, wrapper.props)
    tree = await harness.settle()

    assert.equal(calls[0].url, '/api/magpie-bridge/status?locale=zh')
    const text = textOf(tree)
    assert.match(text, /Download\/Magpie\/dsh-go-home/)
    assert.match(text, /已链接/)
    assert.match(text, /未链接/)
    assert.match(text, /已占用/)

    findButton(tree).props.onClick()
    tree = await harness.settle()
    const resyncCall = calls.find((call) => call.url === '/api/magpie-bridge/resync')
    assert.ok(resyncCall, 'resync route was called')
    assert.match(textOf(tree), /Magpie 桥接已就绪/)
    assert.equal(calls.filter((call) => call.url.startsWith('/api/magpie-bridge/status')).length, 2)
  })

  it('sends the active locale with the request', async () => {
    const { harness, calls, find, sandbox } = setupClient(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, message: 'Linked', result: {} }),
    }))
    sandbox.document.documentElement.lang = 'en'
    const entry = find('conversation.input.left', 'dsh-magpie-bridge-relink')
    const face = entry.options.inject()
    const tree = harness.mount(entry.component, { t: face.t, localeApi: { getSnapshot: () => ({ active: 'en' }) } })
    findButton(tree).props.onClick()
    await harness.settle()
    assert.deepEqual(JSON.parse(calls[0].init.body), { locale: 'en' })
  })

  it('portals the result toast to document.body instead of squeezing the composer row', async () => {
    const portals = []
    const reactDom = {
      createPortal(node, container) {
        portals.push({ node, container })
        return { type: 'portal', props: { container }, children: [node] }
      },
    }
    const { harness, find, sandbox } = setupClient(
      async () => ({ ok: true, status: 200, json: async () => ({ ok: true, message: 'Magpie 桥接已就绪', result: {} }) }),
      { 'react-dom': reactDom },
    )
    const entry = find('conversation.input.left', 'dsh-magpie-bridge-relink')
    const face = entry.options.inject()
    sandbox.window.innerHeight = 800
    sandbox.document.querySelector = (selector) =>
      selector === '[data-composer-card]'
        ? { getBoundingClientRect: () => ({ top: 700, height: 120 }) }
        : null
    const tree = harness.mount(entry.component, { t: face.t, localeApi: face.localeApi })
    assert.equal(portals.length, 0)
    findButton(tree).props.onClick()
    const next = await harness.settle()
    const portal = elements(next, (el) => el.type === 'portal')[0]
    assert.ok(portal, 'toast is rendered through a portal')
    assert.equal(portal.props.container, sandbox.document.body)
    assert.match(textOf(portal), /Magpie 桥接已就绪/)
    const toast = elements(portal, (el) => el.props?.className === 'dshmb-toast')[0]
    assert.equal(toast.props.style.bottom, '110px', 'toast sits above the composer card')
    const directToast = (next.children ?? []).some(
      (child) => child && typeof child === 'object' && child.props?.className === 'dshmb-toast',
    )
    assert.equal(directToast, false, 'no toast node stays inside the composer row')
  })
})
