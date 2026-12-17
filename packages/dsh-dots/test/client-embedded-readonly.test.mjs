/**
 * b73 / mod-plugin-embedded-readonly：设置页 `settings.section` id `dots` 的内嵌只读态。
 *
 * 合同（b73 P2-1 修复后）：
 *  - getState 未决前 → 中性加载态：没有 input / textarea / select / button / details，
 *    不挂 LeanSyncGroup / LeanRemoteGroup，除 getState 外不触发任何 RPC。
 *  - getState 回 `embeddedHost:true` → 只读面板：标题/说明 `配置由平板应用管理`、
 *    三行指针文案 + 一行 note；没有 input / password / select / button / details，
 *    不出现保存、二维码、rotate 等可编辑控件；挂载全程只调用 getState，
 *    绝不触发 pairingProvision / pairingTransports / remoteGetState 等配对/远程 RPC。
 *  - getState 缺 `embeddedHost` / 为 false → PC 可编辑面板
 *    （两个分组、两个输入、六个按钮照旧）；`embeddedHost` 必须是严格 true 才算内嵌。
 *  - getState 失败（错误响应 / 网络拒绝）→ fail-closed 中性不可编辑态：
 *    不挂 PC 编辑器、不触发配对/远程调用。
 *  - 五个 slot 注册数量、id、顺序不变；对端页面不受影响。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientDist = path.join(pkgDir, 'dist', 'client.js')
const zh = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'))

const EMBEDDED_TITLE = '配置由平板应用管理'
const EMBEDDED_ROWS = [
  '模型与 API Key：由平板应用管理（应用内 设置 → 模型 → 本机 DSH 模型）',
  '同步仓库与令牌：由平板应用管理（应用内 设置 → 同步仓库）',
  '远程控制与配对：由平板应用管理（应用内 设置 → 远程实例）',
]
const EMBEDDED_NOTE = '本机 DSH 内嵌宿主不会启动插件自身的同步、远程监听或日程工具；电脑端行为不变。'

function flatten(list, out) {
  for (const item of list) {
    if (Array.isArray(item)) flatten(item, out)
    else if (item !== null && item !== undefined && item !== false && item !== true) out.push(item)
  }
  return out
}

let activeMount = null
const reactStub = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    const next = Object.assign({}, props || {})
    const kids = flatten(children, [])
    if (kids.length === 1) next.children = kids[0]
    else if (kids.length > 1) next.children = kids
    if (typeof type === 'function') return type(next)
    return { type, props: next }
  },
  useState(init) { return activeMount.useState(init) },
  useRef(value) { return activeMount.useRef(value) },
  useEffect(fn) { activeMount.useEffect(fn) },
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  Children: { toArray(value) { return flatten(Array.isArray(value) ? value : [value], []) } }
}

function mountPanel(Panel, props) {
  const hooks = []
  let cursor = 0
  let pendingEffects = []
  let rendering = false
  let tree = null

  function render() {
    cursor = 0
    pendingEffects = []
    rendering = true
    tree = Panel(props)
    rendering = false
    const effects = pendingEffects
    pendingEffects = []
    for (const effect of effects) effect()
    return tree
  }

  return {
    useState(init) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { value: typeof init === 'function' ? init() : init }
      const hook = hooks[index]
      return [hook.value, function (next) {
        const value = typeof next === 'function' ? next(hook.value) : next
        if (value === hook.value) return
        hook.value = value
        if (!rendering) render()
      }]
    },
    useRef(value) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { current: value }
      return hooks[index]
    },
    useEffect(fn) {
      const index = cursor++
      if (hooks[index] === undefined) {
        hooks[index] = { ran: true }
        pendingEffects.push(fn)
      }
    },
    render,
    get tree() { return tree }
  }
}

let loadedPromise = null
async function loadPanel() {
  if (!loadedPromise) {
    loadedPromise = (async () => {
      let captured = null
      globalThis.window = { __ModuleLoader__: { load(cfg) { captured = cfg } } }
      await import(pathToFileURL(clientDist).href + '?b73-embedded=' + Date.now())
      assert.ok(captured, 'client.js 必须调用 window.__ModuleLoader__.load')
      const mod = captured.factory((id) => {
        if (id === 'react') return reactStub
        throw new Error(`unexpected require: ${id}`)
      })
      let Panel = null
      const injects = []
      const names = []
      const ctx = {
        effect(fn) { const d = fn(); return typeof d === 'function' ? d : function () {} },
        locale: {
          register() { return function () {} },
          bind() { return function (key) { return key } }
        },
        slots: {
          inject(name, cb) {
            injects.push(name)
            cb()
            return function () {}
          },
          register(options, component) {
            names.push(options.name)
            if (options.name === 'settings.section') Panel = component
            return function () {}
          }
        }
      }
      mod.apply(ctx)
      assert.deepEqual(injects, [
        'main', 'sidebar.panellist', 'settings.section',
        'sidebar.session.row.trailing', 'conversation.session.header.actions'
      ], '五个 slot 注入固定')
      assert.deepEqual(names, injects, '五个显式注册固定')
      assert.ok(Panel, '必须注册 settings.section 组件')
      return Panel
    })()
  }
  return loadedPromise
}

function walk(node, visit) {
  if (node === null || node === undefined || node === false || node === true) return
  if (Array.isArray(node)) { node.forEach((item) => walk(item, visit)); return }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') { walk(node.type(node.props), visit); return }
  if (typeof node.type === 'symbol') { walk(node.props.children, visit); return }
  visit(node)
  walk(node.props.children, visit)
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object') return textOf(node.props && node.props.children)
  return ''
}

function nodesOf(tree) {
  const nodes = []
  walk(tree, (node) => nodes.push(node))
  return nodes
}

const PC_STATE = {
  settings: { repoUrl: 'https://github.com/u/r.git', hasToken: true, mode: 'lan', port: 0 },
  status: { lastSyncAt: '2026-01-01T08:30:00+08:00', running: true, probe: null, visibilityBlocked: false },
  modes: []
}

const PAIR_VIEW = {
  v: 1, instanceId: 'gwl-pc', transport: 'lan', host: '192.168.1.6', port: 44996,
  tlsFingerprint: 'AA:BB', announceRef: '', token: 'present'
}

function printState(stub) {
  globalThis.fetch = async function (_url, options) {
    const body = JSON.parse(options.body)
    stub.calls.push(body)
    const handler = stub.routes[body.action]
    const payload = typeof handler === 'function' ? await handler(body) : handler
    return {
      status: 200,
      async text() {
        return JSON.stringify(payload === undefined
          ? { ok: false, error: { code: 'E_STUB', message: 'no stub' } }
          : payload)
      }
    }
  }
}

function makeStub(getStatePayload) {
  return {
    calls: [],
    routes: {
      getState: () => getStatePayload,
      saveSettings: () => ({ ok: true, data: { settings: { repoUrl: 'https://github.com/u/r.git' }, hasToken: true } }),
      remoteGetState: () => ({ ok: true, data: PC_STATE }),
      pairingProvision: () => ({
        ok: true,
        data: { view: PAIR_VIEW, changed: { port: false, token: false, cert: false }, republish: null }
      }),
      pairingTransports: () => ({
        ok: true,
        data: {
          selected: 'lan', selectedHost: '192.168.1.6', overrideUnavailable: false,
          candidates: {
            tailscale: { kind: 'tailscale', available: false, reason: 'tailnet', host: '' },
            lan: { kind: 'lan', available: true, reason: 'same wifi', host: '192.168.1.6' },
            ipv6: { kind: 'ipv6', available: false, reason: 'no ipv6', host: '' }
          },
          reasonLines: []
        }
      }),
      pairingConnections: () => ({ ok: true, data: [] }),
      remoteStop: () => ({ ok: true, data: { running: false } }),
      remoteStart: () => ({ ok: true, data: { running: true } }),
      remoteProbe: () => ({ ok: true, data: { level: 'ok', verdict: 'ok', checks: [] } })
    }
  }
}

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const realFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = realFetch })

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { language: 'zh', clipboard: { writeText: async () => {} } }
})

async function render(getStatePayload, configure) {
  const Panel = await loadPanel()
  const stub = makeStub(getStatePayload)
  if (typeof configure === 'function') configure(stub)
  printState(stub)
  activeMount = mountPanel(Panel, { t: (key) => (typeof zh[key] === 'string' ? zh[key] : key), close() {} })
  activeMount.render()
  await settle()
  return { stub, tree: activeMount.tree }
}

/** 中性态：不含任何可编辑控件 / 编辑器分组 / 只读面板标记；除 getState 外不触发 RPC。 */
function assertNeutral(tree, stub, label) {
  const nodes = nodesOf(tree)
  for (const tag of ['input', 'textarea', 'select', 'button', 'details', 'summary']) {
    assert.equal(nodes.filter((n) => n.type === tag).length, 0, `${label}：不得渲染 ${tag}`)
  }
  assert.equal(
    nodes.some((n) => n.props && n.props['data-embedded'] === 'readonly'),
    false,
    `${label}：未判定前不得提前渲染内嵌只读面板`
  )
  assert.equal(
    nodes.some((n) => n.props && typeof n.props['data-lean'] === 'string'),
    false,
    `${label}：不得渲染 sync/remote 组节点`
  )
  const text = textOf(tree)
  assert.equal(text.includes('仓库地址'), false, `${label}：不得出现仓库地址行`)
  assert.equal(text.includes('访问令牌'), false, `${label}：不得出现访问令牌行`)
  assert.equal(text.includes(EMBEDDED_TITLE), false, `${label}：未判定前不得出现内嵌只读标题`)
  if (stub) {
    const actions = stub.calls.map((c) => c.action)
    assert.deepEqual(
      [...new Set(actions)],
      ['getState'],
      `${label}：除 getState 外不得触发任何 RPC，实际 [${actions.join(',')}]`
    )
  }
}

function assertReadOnly(tree, stub) {
  const nodes = nodesOf(tree)
  const text = textOf(tree)
  assert.ok(text.includes(EMBEDDED_TITLE), `只读面板缺少标题「${EMBEDDED_TITLE}」`)
  for (const row of EMBEDDED_ROWS) assert.ok(text.includes(row), `只读面板缺少行「${row}」`)
  assert.ok(text.includes(EMBEDDED_NOTE), `只读面板缺少 note「${EMBEDDED_NOTE}」`)

  assert.equal(nodes.filter((n) => n.type === 'input').length, 0, '只读分支不得有 input')
  assert.equal(nodes.filter((n) => n.type === 'textarea').length, 0, '只读分支不得有 textarea')
  assert.equal(nodes.filter((n) => n.type === 'select').length, 0, '只读分支不得有 select')
  assert.equal(nodes.filter((n) => n.type === 'button').length, 0, '只读分支不得有 button')
  assert.equal(nodes.filter((n) => n.type === 'details').length, 0, '只读分支不得渲染配置同步/远程控制编辑器分组')
  assert.equal(nodes.some((n) => n.props && n.props['data-embedded'] === 'readonly'), true, '只读面板须带 data-embedded=readonly 标记')

  const labels = ['保存', '测试连接', '显示二维码', '复制配对串', '重新生成', '自检', '停止接受连接']
  for (const label of labels) {
    assert.equal(text.includes(label), false, `只读分支不得出现控件文案「${label}」`)
  }
  assert.equal(text.includes('仓库地址'), false, '只读分支不得出现仓库地址输入行')
  assert.equal(text.includes('访问令牌'), false, '只读分支不得出现访问令牌输入行')

  const actions = stub.calls.map((c) => c.action)
  assert.ok(actions.includes('getState'), '内嵌检测必须读取 getState')
  for (const banned of [
    'pairingProvision', 'pairingTransports', 'remoteGetState', 'remoteSaveSettings',
    'saveSettings', 'push', 'apply', 'remoteStart', 'remoteStop',
    'pairingShow', 'pairingRotateToken', 'pairingConnections', 'remoteProbe'
  ]) {
    assert.equal(actions.includes(banned), false, `内嵌分支挂载不得触发 ${banned}`)
  }
  // P2-1 探针：内嵌分支整次挂载只允许 getState（不允许任何配对/远程/写入调用）。
  assert.deepEqual([...new Set(actions)], ['getState'], `内嵌分支只允许 getState，实际 [${actions.join(',')}]`)
}

test('B73-C0 getState 未决前 → 中性加载态：无可编辑控件，除 getState 外 0 RPC', async () => {
  const Panel = await loadPanel()
  const stub = makeStub(null)
  const gate = deferred()
  stub.routes.getState = () => gate.promise
  printState(stub)
  activeMount = mountPanel(Panel, { t: (key) => (typeof zh[key] === 'string' ? zh[key] : key), close() {} })
  activeMount.render()
  // 让 fetch 发出、但 getState 尚未回归：此刻无论最终分支是什么，都只能看到中性加载态。
  await new Promise((resolve) => setTimeout(resolve, 30))
  assertNeutral(activeMount.tree, stub, 'getState 未决')
  assert.deepEqual(stub.calls.map((c) => c.action), ['getState'], '未决期间只允许探测 getState')

  // 回归内嵌：仍只走只读面板，且不追加任何配对/远程调用。
  gate.resolve({ ok: true, data: { embeddedHost: true, status: {}, hints: [] } })
  await settle()
  assertReadOnly(activeMount.tree, stub)
})

test('B73-C1 内嵌 getState（embeddedHost:true）→ 只读面板，0 可编辑控件、3 行指针 + note', async () => {
  const { stub, tree } = await render({ ok: true, data: { embeddedHost: true, status: {}, hints: [] } })
  assertReadOnly(tree, stub)
})

test('B73-C2 embeddedHost 缺失 → 安全回退 PC 可编辑面板（正常调用允许）', async () => {
  const { stub, tree } = await render({ ok: true, data: PC_STATE })
  const nodes = nodesOf(tree)
  const text = textOf(tree)
  assert.equal(text.includes(EMBEDDED_TITLE), false)
  assert.deepEqual(nodes.filter((n) => n.type === 'details').map((n) => n.props.id), ['dots', 'dots-remote'])
  assert.deepEqual(nodes.filter((n) => n.type === 'input').map((n) => n.props.type), ['text', 'password'])
  assert.equal(nodes.filter((n) => n.type === 'button').length, 6, 'PC 六个按钮保持')
  const actions = stub.calls.map((c) => c.action)
  for (const expected of ['getState', 'pairingProvision', 'pairingTransports', 'remoteGetState']) {
    assert.ok(actions.includes(expected), `PC 分支解析后应允许正常挂载调用 ${expected}`)
  }
})

test('B73-C3 embeddedHost:false → 等同 PC；非布尔真值（如字符串 true）不算内嵌', async () => {
  const { tree: falseTree } = await render({ ok: true, data: Object.assign({}, PC_STATE, { embeddedHost: false }) })
  assert.equal(nodesOf(falseTree).filter((n) => n.type === 'button').length, 6)
  const { tree: stringTree } = await render({ ok: true, data: Object.assign({}, PC_STATE, { embeddedHost: 'true' }) })
  assert.equal(nodesOf(stringTree).filter((n) => n.type === 'button').length, 6, 'embeddedHost 必须严格 === true')
})

test('B73-C4 getState 失败（错误响应）→ fail-closed 中性不可编辑，不挂 PC 编辑器/不触发配对', async () => {
  const { stub, tree } = await render({ ok: false, error: { code: 'E_INTERNAL', message: 'boom' } })
  assertNeutral(tree, stub, 'getState 错误响应')
  // 再等一轮，确认失败态不会自行回落到 PC 分支或延迟触发配对。
  await settle()
  assertNeutral(activeMount.tree, stub, 'getState 错误响应（稳定后）')
})

test('B73-C4b getState 网络拒绝（fetch reject）→ fail-closed 中性不可编辑，不触发配对', async () => {
  const { stub, tree } = await render(null, (s) => {
    s.routes.getState = () => Promise.reject(new Error('network down'))
  })
  assertNeutral(tree, stub, 'getState 拒绝')
  assert.equal(textOf(tree).includes('仓库地址'), false)
})

test('B73-C5 源码/产物：仍只有一个 settings.section（id dots/order 70），五个注册不变', () => {
  const built = readFileSync(clientDist, 'utf8')
  assert.equal((built.match(/ctx\.slots\.inject\s*\(/g) || []).length, 5)
  assert.equal((built.match(/ctx\.slots\.register\s*\(/g) || []).length, 5)
  assert.equal((built.match(/name:\s*'settings\.section'/g) || []).length, 1)
  assert.match(built, /name:\s*'settings\.section',\s*\n\s*id:\s*'dots',\s*\n\s*order:\s*70/)
})
