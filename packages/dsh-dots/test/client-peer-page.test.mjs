/**
 * b66 Stage-1 — 对端（电脑端 chats/ 投影）只读会话页的客户端守卫。
 *
 * 钉住：
 *  1) apply(ctx) 注册五个 slot：main（key=dots-peer）+ sidebar.panellist
 *     （id=dots-peer / order=20 / label=peer.title）+ 既有的唯一 settings.section
 *     + b69 追加的 sidebar.session.row.trailing / conversation.session.header.actions。
 *  2) 页面只读：mount 调 peerList，开行调 peerRead；无输入框 / 发送 / 继续对话 /
 *     路由 / iframe / dangerouslySetInnerHTML；请求 action 只可能是 peerList / peerRead。
 *  3) 状态：loading / list / empty / unavailable / error（missing / integrity /
 *     tooLarge / generic）/ reading / read；刷新重列；返回重列。
 *  4) 无轮询：页面源码不含计时器，运行期 mount/unmount 不注册 setInterval。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(here, '..')
const distPath = path.join(pkgDir, 'dist', 'client.js')
const srcPath = path.join(pkgDir, 'src', 'client.js')
const zh = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'))
const en = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8'))

function flatten(list, out) {
  for (const item of list) {
    if (Array.isArray(item)) flatten(item, out)
    else if (item !== null && item !== undefined && item !== false && item !== true) out.push(item)
  }
  return out
}

/* 有状态 React 桩：useState 真的重渲染；useEffect 在首次渲染后只跑一次并保存 cleanup。 */
let active = null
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
  useState(init) { return active.useState(init) },
  useRef(value) { return active.useRef(value) },
  useEffect(fn) { active.useEffect(fn) },
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  Children: { toArray(value) { return flatten(Array.isArray(value) ? value : [value], []) } }
}

function mount(Component, props) {
  const hooks = []
  let cursor = 0
  let pendingEffects = []
  let cleanups = []
  let rendering = false
  let tree = null
  let unmounted = false

  function render() {
    if (unmounted) return
    cursor = 0
    pendingEffects = []
    rendering = true
    tree = Component(props)
    rendering = false
    const effects = pendingEffects
    pendingEffects = []
    for (const effect of effects) {
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
  }

  const api = {
    useState(init) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { value: typeof init === 'function' ? init() : init }
      const hook = hooks[index]
      return [hook.value, function (next) {
        if (unmounted) return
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
    unmount() {
      unmounted = true
      for (const cleanup of cleanups) {
        try { cleanup() } catch (e) { /* ignore */ }
      }
      cleanups = []
    },
    get tree() { return tree }
  }
  return api
}

let modulePromise = null
/** 载入 dist/client.js，apply 一次，返回 injects / registrations / main 组件。 */
async function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      let captured = null
      globalThis.window = { __ModuleLoader__: { load(cfg) { captured = cfg } } }
      // 固定内置字典语言为 zh，使 label 的 t('peer.title') 断言不依赖 Node navigator。
      globalThis.document = { documentElement: { getAttribute: () => 'zh', lang: 'zh' } }
      await import(pathToFileURL(distPath).href + '?peer-page=' + Date.now())
      assert.ok(captured, 'client.js 必须调用 window.__ModuleLoader__.load')
      const mod = captured.factory((id) => {
        if (id === 'react') return reactStub
        throw new Error(`unexpected require: ${id}`)
      })
      const injects = []
      const registrations = []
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
            registrations.push({ options, component })
            return function () {}
          }
        }
      }
      mod.apply(ctx)
      const main = registrations.find((entry) => entry.options.name === 'main')
      return { mod, injects, registrations, Page: main && main.component }
    })()
  }
  return modulePromise
}

/** 安装 fetch 桩：记录请求体；routes[action] 可以是对象、函数或函数数组（依次消费）。 */
function installFetch(routes) {
  const calls = []
  const queues = {}
  globalThis.fetch = async function (url, options) {
    const body = JSON.parse(options.body)
    calls.push(body)
    let handler = routes ? routes[body.action] : undefined
    if (Array.isArray(handler)) {
      if (queues[body.action] === undefined) queues[body.action] = handler.slice()
      const next = queues[body.action].shift()
      handler = typeof next === 'function' ? next : () => next
    }
    const payload = typeof handler === 'function'
      ? handler(body)
      : handler === undefined
        ? { ok: false, error: { code: 'E_UNKNOWN', message: 'no stub' } }
        : handler
    assert.equal(url, '/dsh-dots/rpc')
    return {
      status: 200,
      async text() { return JSON.stringify(payload) }
    }
  }
  return calls
}

const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setTimeout(resolve, 3))
}

const listOf = (entries) => ({ ok: true, data: { sessions: entries } })
const READ_OK = {
  ok: true,
  data: {
    session: {
      id: 's1',
      title: 'First chat',
      preset: 'chat',
      owner: 'pc',
      messageCount: 2,
      updatedAt: '2020-01-02T03:04:05',
      messages: [
        { role: 'user', text: '<b>hello</b>\nline two', rpcId: 'r1' },
        { role: 'assistant', text: 'hi there' }
      ]
    }
  }
}

async function renderPage(routes) {
  const { Page } = await loadModule()
  assert.equal(typeof Page, 'function', 'main slot 必须注册 PeerSessionsPage')
  const calls = installFetch(routes)
  active = mount(Page, { t: (key) => zh[key] || key })
  const mounted = active
  mounted.render()
  await settle()
  return { mounted, calls }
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

function nodesOf(tree) {
  const out = []
  walk(tree, (node) => out.push(node))
  return out
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object') return textOf(node.props && node.props.children)
  return ''
}

function buttonOf(tree, marker) {
  const found = nodesOf(tree).filter((node) => node.type === 'button' && node.props && node.props['data-peer'] === marker)
  assert.equal(found.length, 1, `必须恰好有一个 data-peer=${marker} 按钮`)
  return found[0]
}

function buttonsOf(tree) {
  return nodesOf(tree).filter((node) => node.type === 'button')
}

const BANNED_TAGS = ['input', 'textarea', 'select']

function assertReadOnlyTree(tree) {
  const nodes = nodesOf(tree)
  for (const tag of BANNED_TAGS) {
    assert.equal(nodes.filter((node) => node.type === tag).length, 0, `不得渲染 <${tag}>`)
  }
  assert.equal(nodes.filter((node) => node.type === 'a').length, 0, '不得渲染链接')
  assert.equal(nodes.filter((node) => node.type === 'iframe').length, 0, '不得渲染 iframe')
  for (const node of nodes.filter((n) => n.type === 'button')) {
    const label = textOf(node.props.children)
    assert.equal(/发送|继续对话|继续|send|resume|open session/i.test(label), false, `不得出现发送/继续会话按钮: ${label}`)
    assert.ok(
      ['refresh', 'back', 'retry', 'row'].includes(node.props['data-peer']),
      `只允许 refresh/back/retry/row 按钮，收到: ${node.props['data-peer']}`
    )
  }
}

/** 每个请求的 action 只能是 peerList / peerRead。 */
function assertOnlyPeerActions(calls) {
  for (const call of calls) {
    assert.ok(
      call.action === 'peerList' || call.action === 'peerRead',
      `对端页不得调用其它 action: ${call.action}`
    )
  }
}

/* ------------------------------------------------------------------ */
/* 1) 注册                                                              */
/* ------------------------------------------------------------------ */

test('注册：三个 slot 与既有唯一 settings.section 精确不变', async () => {
  const { injects, registrations, Page } = await loadModule()
  // retarget（b69 mod-plugin-dots-mode）：新增行尾标记与 header pill 两个 list 条目。
  assert.deepEqual(
    injects,
    [
      'main', 'sidebar.panellist', 'settings.section',
      'sidebar.session.row.trailing', 'conversation.session.header.actions'
    ],
    '必须恰好注入 main / sidebar.panellist / settings.section / 两个 Dots 模式 list 条目'
  )
  assert.deepEqual(
    registrations.map((entry) => entry.options.name),
    injects,
    '五个显式注册，顺序固定'
  )
  const main = registrations[0]
  const panel = registrations[1]
  const settings = registrations[2]
  assert.equal(main.options.name, 'main')
  assert.equal(main.options.key, 'dots-peer')
  assert.equal(main.options.locale, 'dots')
  assert.equal(typeof main.component, 'function')
  assert.notEqual(main.options.key, 'conversation', '绝不能用保留的 conversation key')
  assert.equal(panel.options.name, 'sidebar.panellist')
  assert.equal(panel.options.id, 'dots-peer')
  assert.equal(panel.options.order, 20)
  assert.equal(panel.options.locale, 'dots')
  assert.equal(panel.options.label(), zh['peer.title'], '侧边栏 label 必须取 peer.title')
  assert.equal(main.options.key, panel.options.id, 'main.key 必须等于 sidebar.panellist.id')
  // 既有 settings.section 原样保留。
  assert.equal(settings.options.name, 'settings.section')
  assert.equal(settings.options.id, 'dots')
  assert.equal(settings.options.order, 70)
  assert.equal(settings.options.locale, 'dots')
  assert.equal(settings.options.label(), zh['panel.title'])
  assert.equal(
    registrations.filter((entry) => entry.options.name === 'settings.section').length,
    1,
    'settings.section 必须恰好一个'
  )
  assert.notEqual(settings.component, main.component, 'PeerSessionsPage 不得注册为 settings.section')
  assert.notEqual(settings.component, panel.component, 'PeerSessionsIcon 不得注册为 settings.section')
  assert.equal(Page, main.component)
})

test('图标：内联 SVG、aria-hidden、无第三方 import', async () => {
  const { registrations } = await loadModule()
  const icon = registrations.find((entry) => entry.options.name === 'sidebar.panellist').component
  assert.equal(typeof icon, 'function')
  const tree = icon({ size: 20, active: false })
  assert.equal(tree.type, 'svg', '图标根必须是内联 svg')
  assert.equal(tree.props['aria-hidden'], 'true', '装饰性图标必须 aria-hidden')
  assert.equal(tree.props.width, 20)
  assert.equal(tree.props.height, 20)
  const nodes = nodesOf(tree)
  assert.ok(nodes.some((node) => node.type === 'rect'), '图标必须含内联图形')
  assert.ok(nodes.some((node) => node.type === 'path'), '图标必须含内联路径')
})

/* ------------------------------------------------------------------ */
/* 2) 列表 / 只读转录                                                    */
/* ------------------------------------------------------------------ */

test('列表：标题 / owner / preset / 消息数 / 更新时间，只有刷新与行按钮', async () => {
  const { mounted, calls } = await renderPage({
    peerList: listOf([
      { id: 's1', title: 'First chat', preset: 'chat', owner: 'pc', messageCount: 3, updatedAt: '2020-01-02T03:04:05' },
      { id: 's2', title: 'Dots session', preset: 'dots', owner: 'pc', messageCount: 1, updatedAt: '2020-01-03T04:05:06' }
    ])
  })
  const tree = mounted.tree
  assert.equal(tree.props['data-peer'], 'list')
  const text = textOf(tree)
  assert.ok(text.includes('First chat'), '必须显示标题')
  assert.ok(text.includes('Dots session'), '必须显示第二个标题')
  assert.ok(text.includes(zh['peer.owner.pc']), '必须显示 owner 标签（电脑端）')
  assert.ok(text.includes(zh['peer.preset.chat']) && text.includes(zh['peer.preset.dots']), '必须显示 preset 标签')
  // b69 mod-plugin-dots-mode：标题为同步会话，行上显示模式徽标（官方中性 / Dots 业务蓝）。
  assert.ok(text.includes(zh['peer.title']), '必须显示同步会话标题')
  assert.equal(zh['peer.title'], '同步会话')
  const modeBadges = nodesOf(tree).filter((node) => node.props && node.props['data-peer-badge'] === 'mode')
  assert.equal(modeBadges.length, 2, '每行必须恰好一个模式徽标')
  assert.equal(textOf(modeBadges[0]), zh['peer.mode.official'], 'chat 行徽标为官方对话')
  assert.equal(modeBadges[0].props['data-peer-mode'], 'official')
  assert.equal(textOf(modeBadges[1]), zh['peer.mode.dots'], 'dots 行徽标为 Dots 模式')
  assert.equal(modeBadges[1].props['data-peer-mode'], 'dots')
  assert.match(modeBadges[1].props.style.color, /var\(--dsw-alias-state-business-primary\)/, 'Dots 徽标前景用业务蓝 primary')
  assert.match(modeBadges[1].props.style.background, /var\(--dsw-alias-state-business-tertiary\)/, 'Dots 徽标背景用业务蓝 tertiary')
  assert.match(modeBadges[1].props.style.border, /var\(--dsw-alias-state-business-primary\)/, 'Dots 徽标边框用业务蓝 primary')
  assert.equal(/business/.test(String(modeBadges[0].props.style.color)), false, '官方行保持中性，不用业务蓝')
  assert.ok(text.includes(zh['peer.messages'].replace('{n}', '3')), '必须显示 meta 的消息数')
  assert.ok(text.includes(zh['peer.updated'].replace('{stamp}', '01-02 03:04')), '必须显示更新时间')
  assert.ok(text.includes(zh['peer.localCopy']), '必须显示「非实时」静态说明')
  const rows = nodesOf(tree).filter((node) => node.type === 'button' && node.props['data-peer'] === 'row')
  assert.equal(rows.length, 2, '两行必须都是行按钮')
  assert.equal(rows[0].props['data-peer-id'], 's1')
  assert.equal(rows[1].props['data-peer-id'], 's2')
  assert.equal(buttonsOf(tree).length, 3, '仅刷新 + 两行')
  assertReadOnlyTree(tree)
  assertOnlyPeerActions(calls)
  assert.deepEqual(calls.map((c) => c.action), ['peerList'])
  mounted.unmount()
})

test('开行：调用 peerRead，按 user/assistant 顺序渲染纯文本（含 HTML 字符原样）', async () => {
  const { mounted, calls } = await renderPage({ peerList: listOf([
    { id: 's1', title: 'First chat', preset: 'chat', owner: 'pc', messageCount: 2, updatedAt: '2020-01-02T03:04:05' }
  ]), peerRead: READ_OK })
  await buttonOf(mounted.tree, 'row').props.onClick()
  await settle()
  const tree = mounted.tree
  assert.equal(tree.props['data-peer'], 'read')
  const readCall = calls.find((c) => c.action === 'peerRead')
  assert.deepEqual(readCall, { action: 'peerRead', id: 's1' }, '开行必须发 peerRead {id}')
  const text = textOf(tree)
  assert.ok(text.includes('<b>hello</b>\nline two'), '用户文本必须原样作为文本节点渲染')
  assert.ok(text.includes('hi there'), '助手文本必须渲染')
  assert.ok(text.includes(zh['peer.role.user']) && text.includes(zh['peer.role.assistant']), '必须显示角色标签')
  assert.ok(text.includes(zh['peer.continueOnOwner']), '必须显示「继续请在电脑端」的只读说明')
  assert.ok(text.includes(zh['peer.localCopy']), '必须显示非实时说明')
  const roles = nodesOf(tree)
    .filter((node) => node.props && node.props['data-peer-role'])
    .map((node) => node.props['data-peer-role'])
  assert.deepEqual(roles, ['user', 'assistant'], '消息顺序与角色固定')
  const textNodes = nodesOf(tree).filter(
    (node) => node.type === 'div' && node.props.style && node.props.style.whiteSpace === 'pre-wrap'
  )
  assert.equal(textNodes.length, 2, '两条消息都必须以 pre-wrap 文本块渲染')
  assert.ok(textNodes.every((node) => typeof node.props.children === 'string'), '消息必须是文本子节点，不是 HTML')
  assert.equal(nodesOf(tree).filter((node) => node.type === 'b').length, 0, 'HTML 标签不得被解析为节点')
  assertReadOnlyTree(tree)
  assert.deepEqual(calls.map((c) => c.action), ['peerList', 'peerRead'], '只允许 peerList + peerRead')
  mounted.unmount()
})

test('b69：只读视图显示模式徽标（dots → Dots 模式 + 业务蓝），只读/无 composer 不变', async () => {
  const dotsRead = {
    ok: true,
    data: {
      session: {
        ...READ_OK.data.session,
        id: 's2',
        title: 'Dots session',
        preset: 'dots',
        messages: [{ role: 'user', text: 'add a schedule' }]
      }
    }
  }
  const { mounted, calls } = await renderPage({
    peerList: listOf([
      { id: 's2', title: 'Dots session', preset: 'dots', owner: 'pc', messageCount: 1, updatedAt: '2020-01-03T04:05:06' }
    ]),
    peerRead: dotsRead
  })
  await buttonOf(mounted.tree, 'row').props.onClick()
  await settle()
  const tree = mounted.tree
  assert.equal(tree.props['data-peer'], 'read')
  const badges = nodesOf(tree).filter((node) => node.props && node.props['data-peer-badge'] === 'mode')
  assert.equal(badges.length, 1, '只读视图必须恰好一个模式徽标')
  assert.equal(textOf(badges[0]), zh['peer.mode.dots'], 'dots 只读视图徽标为 Dots 模式')
  assert.equal(badges[0].props['data-peer-mode'], 'dots')
  assert.match(badges[0].props.style.color, /var\(--dsw-alias-state-business-primary\)/)
  assert.match(badges[0].props.style.background, /var\(--dsw-alias-state-business-tertiary\)/)
  assert.ok(textOf(tree).includes(zh['peer.owner.pc']), '只读视图仍显示 owner 标签')
  assert.ok(textOf(tree).includes(zh['peer.continueOnOwner']), '只读继续说明保留')
  assertReadOnlyTree(tree)
  assertOnlyPeerActions(calls)
  mounted.unmount()
})

test('空转录：显示 peer.noMessages', async () => {
  const { mounted } = await renderPage({
    peerList: listOf([{ id: 's1', title: 'Empty', preset: 'chat', owner: 'pc', messageCount: 0, updatedAt: '2020-01-02T03:04:05' }]),
    peerRead: { ok: true, data: { session: { ...READ_OK.data.session, messages: [] } } }
  })
  await buttonOf(mounted.tree, 'row').props.onClick()
  await settle()
  assert.equal(mounted.tree.props['data-peer'], 'read')
  assert.ok(textOf(mounted.tree).includes(zh['peer.noMessages']), '空转录必须显示 peer.noMessages')
  mounted.unmount()
})

test('刷新按钮重列；返回按钮重列', async () => {
  const { mounted, calls } = await renderPage({ peerList: listOf([
    { id: 's1', title: 'First chat', preset: 'chat', owner: 'pc', messageCount: 2, updatedAt: '2020-01-02T03:04:05' }
  ]), peerRead: READ_OK })
  assert.equal(calls.filter((c) => c.action === 'peerList').length, 1, 'mount 只列一次')
  await buttonOf(mounted.tree, 'refresh').props.onClick()
  await settle()
  assert.equal(calls.filter((c) => c.action === 'peerList').length, 2, '刷新必须重新 peerList')
  await buttonOf(mounted.tree, 'row').props.onClick()
  await settle()
  await buttonOf(mounted.tree, 'back').props.onClick()
  await settle()
  assert.equal(calls.filter((c) => c.action === 'peerList').length, 3, '返回必须重新 peerList')
  assert.equal(mounted.tree.props['data-peer'], 'list')
  assertOnlyPeerActions(calls)
  mounted.unmount()
})

/* ------------------------------------------------------------------ */
/* 3) 不可用 / 空 / 错误态                                               */
/* ------------------------------------------------------------------ */

test('不可用：E_NO_PEER_REPO 显示「不可用」，不伪造列表、不回落到本机会话', async () => {
  const { mounted, calls } = await renderPage({
    peerList: { ok: false, error: { code: 'E_NO_PEER_REPO', message: 'x', details: { reason: 'env-missing' } } }
  })
  const tree = mounted.tree
  assert.equal(tree.props['data-peer'], 'unavailable')
  const text = textOf(tree)
  assert.ok(text.includes(zh['peer.unavailable']), '必须显示不可用文案')
  assert.ok(text.includes('不可用'), '不可用态必须含「不可用」')
  assert.equal(nodesOf(tree).filter((node) => node.props['data-peer'] === 'row').length, 0, '不得伪造列表')
  assertReadOnlyTree(tree)
  assertOnlyPeerActions(calls)
  mounted.unmount()
})

test('不可用：data.available=false 同样不伪造列表', async () => {
  const { mounted } = await renderPage({ peerList: { ok: true, data: { available: false } } })
  assert.equal(mounted.tree.props['data-peer'], 'unavailable')
  assert.equal(nodesOf(mounted.tree).filter((node) => node.props['data-peer'] === 'row').length, 0)
  mounted.unmount()
})

test('空列表：显示 peer.empty / peer.emptyHint，不伪造行', async () => {
  const { mounted } = await renderPage({ peerList: listOf([]) })
  const tree = mounted.tree
  assert.equal(tree.props['data-peer'], 'empty')
  const text = textOf(tree)
  assert.ok(text.includes(zh['peer.empty']), '必须显示空态')
  assert.ok(text.includes(zh['peer.emptyHint']), '必须显示空态提示')
  assert.equal(nodesOf(tree).filter((node) => node.props['data-peer'] === 'row').length, 0)
  mounted.unmount()
})

test('列表错误：通用错误带 code 与重试；重试再次 peerList', async () => {
  const { mounted, calls } = await renderPage({
    peerList: [
      { ok: false, error: { code: 'E_IO', message: 'boom' } },
      listOf([{ id: 's1', title: 'Back again', preset: 'chat', owner: 'pc', messageCount: 1, updatedAt: '2020-01-02T03:04:05' }])
    ]
  })
  assert.equal(mounted.tree.props['data-peer'], 'error')
  assert.ok(textOf(mounted.tree).includes(zh['peer.error'].replace('{code}', 'E_IO')), '通用错误必须含 code')
  await buttonOf(mounted.tree, 'retry').props.onClick()
  await settle()
  assert.equal(mounted.tree.props['data-peer'], 'list', '重试成功后回到列表')
  assert.equal(calls.filter((c) => c.action === 'peerList').length, 2, '重试必须重新 peerList')
  assertOnlyPeerActions(calls)
  mounted.unmount()
})

test('读错误：E_NOT_FOUND → 缺失；E_PEER_BAD_RECORD → 完整性；too-large → 过大；E_VALIDATION → 通用', async () => {
  const row = { id: 's1', title: 'First chat', preset: 'chat', owner: 'pc', messageCount: 2, updatedAt: '2020-01-02T03:04:05' }
  const cases = [
    [{ ok: false, error: { code: 'E_NOT_FOUND', message: 'x', details: { reason: 'peer-session-hidden' } } }, 'peer.missing'],
    [{ ok: false, error: { code: 'E_PEER_BAD_RECORD', message: 'x', details: { reason: 'hash-mismatch' } } }, 'peer.integrity'],
    [{ ok: false, error: { code: 'E_PEER_BAD_RECORD', message: 'x', details: { reason: 'bad-meta' } } }, 'peer.integrity'],
    [{ ok: false, error: { code: 'E_PEER_BAD_RECORD', message: 'x', details: { reason: 'peer-session-too-large' } } }, 'peer.tooLarge'],
    [{ ok: false, error: { code: 'E_VALIDATION', message: 'x', details: { reason: 'peer-session-id-invalid' } } }, 'peer.error']
  ]
  for (const [failure, key] of cases) {
    const { mounted, calls } = await renderPage({ peerList: listOf([row]), peerRead: failure })
    await buttonOf(mounted.tree, 'row').props.onClick()
    await settle()
    const tree = mounted.tree
    assert.equal(tree.props['data-peer'], 'error', `${key} 必须进入 error 态`)
    const expected = key === 'peer.error'
      ? zh[key].replace('{code}', 'E_VALIDATION')
      : zh[key]
    assert.ok(textOf(tree).includes(expected), `${key} 文案缺失`)
    assert.equal(buttonOf(tree, 'back').type, 'button', '错误态必须可返回')
    assert.equal(buttonOf(tree, 'retry').type, 'button', '错误态必须可重试')
    assertReadOnlyTree(tree)
    assertOnlyPeerActions(calls)
    mounted.unmount()
  }
})

/* ------------------------------------------------------------------ */
/* 3b) 双来源（PC + 平板）：owner 标签 / collision / 按来源读                     */
/* ------------------------------------------------------------------ */

const TABLET_READ = {
  ok: true,
  data: {
    session: {
      id: 'dup',
      title: 'Tablet copy',
      preset: 'chat',
      owner: 'tablet',
      ownerDeviceId: 'tab-1',
      messageCount: 3,
      updatedAt: '2020-01-03T04:05:06',
      messages: [
        { role: 'user', text: 'tablet hello' },
        { role: 'assistant', text: 'tablet ack' }
      ]
    }
  }
}

test('双来源：owner 标签与 collision 徽标同时显示；行 key 按来源区分；平板行读取带 ownerDeviceId，PC 行不带', async () => {
  const rows = [
    { id: 'dup', title: 'PC copy', preset: 'chat', owner: 'pc', messageCount: 2, updatedAt: '2020-01-02T03:04:05', collision: true },
    { id: 'pc-only', title: 'PC only', preset: 'dots', owner: 'pc', messageCount: 1, updatedAt: '2020-01-02T03:04:05' },
    { id: 'dup', title: 'Tablet copy', preset: 'chat', owner: 'tablet', ownerDeviceId: 'tab-1', messageCount: 3, updatedAt: '2020-01-03T04:05:06', collision: true }
  ]
  const { mounted, calls } = await renderPage({
    peerList: listOf(rows),
    peerRead: (body) => (body.ownerDeviceId === 'tab-1' ? TABLET_READ : READ_OK)
  })
  const tree = mounted.tree
  const text = textOf(tree)
  assert.ok(text.includes(zh['peer.owner.pc']), '必须显示电脑端 owner 标签')
  assert.ok(text.includes(zh['peer.owner.tablet']), '必须显示平板端 owner 标签')
  assert.ok(text.includes(zh['peer.collision']), '同名冲突必须显示 collision 徽标')
  assert.equal(
    nodesOf(tree).filter((node) => node.props && node.props['data-peer-badge'] === 'collision').length,
    2,
    '两行同名冲突都必须带徽标（绝不合并成一行）'
  )
  const rowNodes = nodesOf(tree).filter((node) => node.type === 'button' && node.props['data-peer'] === 'row')
  assert.equal(rowNodes.length, 3, '同名两行 + 独立一行都保留')
  assert.deepEqual(
    rowNodes.map((node) => node.props.key),
    ['row-dup', 'row-pc-only', 'row-tab-1/dup'],
    '行 key 必须按来源区分：PC=id，tablet=ownerDeviceId/id'
  )

  // 打开平板行：peerRead 必须带 ownerDeviceId。
  await rowNodes[2].props.onClick()
  await settle()
  assert.equal(mounted.tree.props['data-peer'], 'read')
  const firstRead = calls.find((call) => call.action === 'peerRead')
  assert.deepEqual(firstRead, { action: 'peerRead', id: 'dup', ownerDeviceId: 'tab-1' }, '平板行读取必须带 ownerDeviceId')
  assert.ok(textOf(mounted.tree).includes(zh['peer.owner.tablet']), '平板会话详情必须显示平板端 owner 标签')
  assert.ok(textOf(mounted.tree).includes(zh['peer.continueOnTablet']), '平板会话必须显示回平板端继续的只读说明')

  // 返回后打开同名的 PC 行：peerRead 只带 id（不得携带 ownerDeviceId）。
  await buttonOf(mounted.tree, 'back').props.onClick()
  await settle()
  const rowNodes2 = nodesOf(mounted.tree).filter((node) => node.type === 'button' && node.props['data-peer'] === 'row')
  await rowNodes2[0].props.onClick()
  await settle()
  const readCalls = calls.filter((call) => call.action === 'peerRead')
  assert.equal(readCalls.length, 2)
  assert.deepEqual(readCalls[1], { action: 'peerRead', id: 'dup' }, 'PC 行读取只发 {id}')
  assert.ok(textOf(mounted.tree).includes(zh['peer.owner.pc']), 'PC 会话详情必须显示电脑端 owner 标签')
  assert.ok(textOf(mounted.tree).includes(zh['peer.continueOnOwner']), 'PC 会话必须显示回电脑端继续的只读说明')
  assertReadOnlyTree(mounted.tree)
  assertOnlyPeerActions(calls)
  mounted.unmount()
})

test('平板行读失败后重试仍带 ownerDeviceId；成功后显示平板 owner 标签', async () => {
  const tabletRow = {
    id: 't1', title: 'Tablet', preset: 'chat', owner: 'tablet',
    ownerDeviceId: 'tab-9', messageCount: 2, updatedAt: '2020-01-02T03:04:05'
  }
  const failure = { ok: false, error: { code: 'E_PEER_BAD_RECORD', message: 'x' } }
  const okRead = {
    ok: true,
    data: {
      session: {
        id: 't1', title: 'Tablet', preset: 'chat', owner: 'tablet', ownerDeviceId: 'tab-9',
        messageCount: 2, updatedAt: '2020-01-02T03:04:05', messages: [{ role: 'user', text: 'hi' }]
      }
    }
  }
  const { mounted, calls } = await renderPage({
    peerList: listOf([tabletRow]),
    peerRead: [failure, okRead]
  })
  await buttonOf(mounted.tree, 'row').props.onClick()
  await settle()
  assert.equal(mounted.tree.props['data-peer'], 'error')
  await buttonOf(mounted.tree, 'retry').props.onClick()
  await settle()
  const readCalls = calls.filter((call) => call.action === 'peerRead')
  assert.equal(readCalls.length, 2)
  assert.deepEqual(readCalls[0], { action: 'peerRead', id: 't1', ownerDeviceId: 'tab-9' })
  assert.deepEqual(readCalls[1], { action: 'peerRead', id: 't1', ownerDeviceId: 'tab-9' }, '重试必须保留 ownerDeviceId')
  assert.equal(mounted.tree.props['data-peer'], 'read')
  assert.ok(textOf(mounted.tree).includes(zh['peer.owner.tablet']))
  assertOnlyPeerActions(calls)
  mounted.unmount()
})

test('静态：双来源 owner/collision/continue 文案 key 与按来源行身份都在对端页区段内', () => {
  const src = readFileSync(srcPath, 'utf8')
  const start = src.indexOf('// b66 Stage-1：对端（电脑端 chats/ 投影）只读会话页\n')
  const end = src.indexOf('// Plugin body')
  assert.ok(start >= 0 && end > start, '必须能定位对端页源码区段')
  const slice = src.slice(start, end)
  for (const key of ['peer.owner.pc', 'peer.owner.tablet', 'peer.collision', 'peer.continueOnTablet', 'ownerDeviceId']) {
    assert.ok(slice.includes(key), `对端页区段必须包含 ${key}`)
  }
})

/* ------------------------------------------------------------------ */
/* 4) 源码 / 计时器                                                      */
/* ------------------------------------------------------------------ */

test('静态：源码只调 peerList/peerRead，无 HTML 注入 / iframe / 输入控件 / 会话域 / 计时器', () => {
  const src = readFileSync(srcPath, 'utf8')
  // 精确到区段标题行（locale 注释也含同一前缀，故带换行锚定）。
  const start = src.indexOf('// b66 Stage-1：对端（电脑端 chats/ 投影）只读会话页\n')
  const end = src.indexOf('// Plugin body')
  assert.ok(start >= 0 && end > start, '必须能定位对端页源码区段')
  const slice = src.slice(start, end)
  for (const banned of [
    'dangerouslySetInnerHTML', 'sessionPrompt', 'sessionController', 'chat-prompts', 'chat-sessions',
    'session.open', 'setInterval', 'setTimeout', 'fetch(', 'MarkdownText'
  ]) {
    assert.equal(slice.includes(banned), false, `对端页源码不得包含 ${banned}`)
  }
  assert.doesNotMatch(slice, /<iframe/i, '不得出现 iframe')
  assert.doesNotMatch(slice, /h\(\s*['"](?:input|textarea|select)['"]/, '不得创建输入控件')
  assert.doesNotMatch(slice, /h\(\s*['"]a['"]/, '不得创建链接')
  const actions = [...slice.matchAll(/rpcCall\('([^']+)'/g)].map((match) => match[1])
  assert.deepEqual(actions, ['peerList', 'peerRead'], '对端页只允许 peerList / peerRead')
  assert.ok(slice.includes('peer.continueOnOwner'), '必须含只读/继续在电脑端的说明 key')
  assert.ok(slice.includes('peer.localCopy'), '必须含非实时静态说明 key')
})

test('无轮询：mount / 交互 / unmount 期间不调用 setInterval，也无挂起的计时器', async () => {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  let intervalCalls = 0
  let clearCalls = 0
  globalThis.setInterval = function () { intervalCalls += 1; return originalSetInterval.apply(this, arguments) }
  globalThis.clearInterval = function () { clearCalls += 1; return originalClearInterval.apply(this, arguments) }
  try {
    const { mounted, calls } = await renderPage({ peerList: listOf([
      { id: 's1', title: 'First chat', preset: 'chat', owner: 'pc', messageCount: 2, updatedAt: '2020-01-02T03:04:05' }
    ]), peerRead: READ_OK })
    await buttonOf(mounted.tree, 'row').props.onClick()
    await settle()
    await buttonOf(mounted.tree, 'back').props.onClick()
    await settle()
    mounted.unmount()
    assert.equal(intervalCalls, 0, '对端页 mount/交互/unmount 不得注册 setInterval（Stage 1 不轮询）')
    assert.equal(clearCalls, 0, '未注册计时器自然也不应清理计时器')
    assertOnlyPeerActions(calls)
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('语言：en 字典下不可用态为 unavailable 等价文案，界面随 props.t 切换', async () => {
  const { Page } = await loadModule()
  installFetch({ peerList: { ok: false, error: { code: 'E_NO_PEER_REPO', message: 'x' } } })
  // 直接用 en 翻译函数重新挂载（不依赖内置语言）。
  const instance = mount(Page, { t: (key) => en[key] || key })
  active = instance
  instance.render()
  await settle()
  assert.ok(textOf(instance.tree).includes(en['peer.unavailable']), 'en 不可用文案必须渲染')
  assert.match(en['peer.unavailable'], /[Uu]navailable/, 'en 不可用态必须为 unavailable 等价')
  instance.unmount()
})
