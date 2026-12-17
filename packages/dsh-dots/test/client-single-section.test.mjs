/**
 * 「内置插件只有一个条目」护栏测试（中文注释）。
 *
 * 失败背景：client.js 曾注册两个 settings.section（dots / dots-remote），
 * 「内置插件」因此列出「配置同步」「远程控制」两行。现在全插件只注册一个
 * settings.section（label = DSH-dots），两种能力作为同一页内的两个折叠分组存在。
 *
 * 本文件同时守住四套命名空间，防止有人"顺手改名"：
 *   loader id = dsh-dots（来自 package.json.name）
 *   唯一 section slot id = dots；页内分组 id = dots-remote（不得再注册 section）
 *   locale NS = dots；RPC 路径 = /dsh-dots/rpc
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distPath = path.join(pkgDir, 'dist', 'client.js')
const builtText = readFileSync(distPath, 'utf8')
const zh = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'))

const matches = (text, re) => (text.match(re) || []).length

/* ------------------------------------------------------------------ */
/* 静态断言：构建产物里的注册数量与文案                                  */
/* ------------------------------------------------------------------ */

test('dist/client.js 只注册一个 settings.section', () => {
  assert.equal(
    matches(builtText, /ctx\.slots\.inject\('settings\.section'/g),
    1,
    'ctx.slots.inject(settings.section) 必须恰好一次'
  )
  assert.equal(
    matches(builtText, /name:\s*'settings\.section'/g),
    1,
    "name: 'settings.section' 必须恰好一次"
  )
  assert.match(
    builtText,
    /name:\s*'settings\.section',\s*\n\s*id:\s*'dots',\s*\n\s*order:\s*70/,
    '唯一 section 必须是 id=dots / order=70'
  )
})

test('dist/client.js 恰好五个显式注册：既有三个 + 两个 Dots 模式 list 条目', () => {
  // b66 Stage-1：对端只读会话页新增 main / sidebar.panellist；
  // retarget（b69 mod-plugin-dots-mode）：再追加行尾标记与 header pill；settings.section 仍恰好一个。
  assert.equal(matches(builtText, /ctx\.slots\.inject\(/g), 5, '必须恰好五次 slot 注入')
  assert.equal(matches(builtText, /ctx\.slots\.register\(/g), 5, '必须恰好五次显式注册')
  assert.equal(matches(builtText, /name:\s*'main'/g), 1, "name: 'main' 必须恰好一次")
  assert.equal(matches(builtText, /name:\s*'sidebar\.panellist'/g), 1, "name: 'sidebar.panellist' 必须恰好一次")
  assert.equal(matches(builtText, /name:\s*'settings\.section'/g), 1, "name: 'settings.section' 必须恰好一次")
  assert.equal(matches(builtText, /name:\s*'sidebar\.session\.row\.trailing'/g), 1, "name: 'sidebar.session.row.trailing' 必须恰好一次")
  assert.equal(matches(builtText, /name:\s*'conversation\.session\.header\.actions'/g), 1, "name: 'conversation.session.header.actions' 必须恰好一次")
  assert.match(builtText, /const PEER_PANEL_ID = 'dots-peer'/, '对端面板 id 必须是 dots-peer')
  assert.match(
    builtText,
    /name:\s*'main',\s*key:\s*PEER_PANEL_ID, locale: NS/,
    "main 的 key 必须与 panellist 的 id 相同（PEER_PANEL_ID），且 locale 为 NS"
  )
  assert.match(
    builtText,
    /name:\s*'sidebar\.panellist',\s*\n\s*id:\s*PEER_PANEL_ID,\s*\n\s*order:\s*20/,
    "sidebar.panellist 必须 id=dots-peer / order=20"
  )
})

test('单一条目标题 DSH-dots 与两个页内分组标题都在', () => {
  assert.match(builtText, /"panel\.title": "DSH-dots"/, '内置：`panel.title` 必须是 DSH-dots')
  assert.equal(zh['panel.title'], 'DSH-dots', 'locale/zh.json 的单一条目名必须是 DSH-dots')
  assert.match(builtText, /"group\.sync": "配置同步"/, '必须保留「配置同步」分组标题')
  assert.match(builtText, /"group\.remote": "远程控制"/, '必须保留「远程控制」分组标题')
  assert.equal(zh['group.sync'], '配置同步')
  assert.equal(zh['group.remote'], '远程控制')
  assert.match(
    builtText,
    /label: function \(\) \{\s*\n\s*return t\('panel\.title'\)/,
    'section label 必须取单一条目名，不得取 nav / remote.nav'
  )
})

test('dots-remote 不再是 section 注册，只保留为页内折叠分组 id', () => {
  assert.doesNotMatch(
    builtText,
    /name:\s*'settings\.section',\s*\n\s*id:\s*'dots-remote'/,
    'dots-remote 绝不能再注册 settings.section'
  )
  assert.equal(
    matches(builtText, /id:\s*'dots-remote'/g),
    1,
    "id: 'dots-remote' 只能出现一次（页内分组）"
  )
  assert.match(
    builtText,
    /'details',\s*\n\s*\{\s*id:\s*'dots-remote',\s*open:\s*true/,
    'dots-remote 必须只作为同一页内默认展开的 details 分组 id'
  )
})

test('loader id 仍是 dsh-dots（与包名一致）', () => {
  assert.match(
    builtText,
    /\bwindow\.__ModuleLoader__\.load\(\{\s*\n\s*id:\s*'dsh-dots'/,
    'loader id 必须仍是 dsh-dots'
  )
  assert.match(builtText, /const RPC_PATH = '\/dsh-dots\/rpc'/, 'RPC 路径不得改名')
  assert.match(builtText, /const NS = 'dots'/, 'locale NS 不得改名')
})

/* ------------------------------------------------------------------ */
/* 运行时断言：apply(ctx) 的注册结果 + 单页结构                          */
/* ------------------------------------------------------------------ */

function flatten(list, out) {
  for (const item of list) {
    if (Array.isArray(item)) flatten(item, out)
    else if (item !== null && item !== undefined && item !== false && item !== true) out.push(item)
  }
  return out
}

let activeMount = null
function makeFakeReact() {
  const Fragment = Symbol('Fragment')
  return {
    Fragment,
    createElement(type, props, ...children) {
      const next = Object.assign({}, props || {})
      const kids = flatten(children, [])
      if (kids.length === 1) next.children = kids[0]
      else if (kids.length > 1) next.children = kids
      // b73 P2-1：组件函数立即展开，hooks 才落在 activeMount 上并可被异步 setState 重渲染。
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
}

/** 迷你有状态渲染器：setState 同步重渲染，effect 仅在首次渲染后登记一次。 */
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

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

let loadedPromise = null
async function loadClient() {
  if (!loadedPromise) {
    loadedPromise = (async () => {
      let captured = null
      globalThis.window = {
        __ModuleLoader__: { load(cfg) { captured = cfg } }
      }
      await import(pathToFileURL(distPath).href + '?single-section=' + Date.now())
      assert.ok(captured, 'client.js 必须调用 window.__ModuleLoader__.load')
      const react = makeFakeReact()
      const mod = captured.factory((id) => {
        if (id === 'react') return react
        throw new Error(`unexpected require: ${id}`)
      })
      return mod
    })()
  }
  return loadedPromise
}

function applyAndCapture(mod) {
  const sections = []
  const registrations = []
  const injects = []
  const ctx = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : function () {} },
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
        if (options.name === 'settings.section') sections.push({ options, component })
        return function () {}
      }
    }
  }
  mod.apply(ctx)
  return { sections, registrations, injects }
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

test('运行时：五个显式注册，settings.section 仍恰好一个，label 为 DSH-dots', async () => {
  const mod = await loadClient()
  const { sections, registrations, injects } = applyAndCapture(mod)
  const expected = [
    'main', 'sidebar.panellist', 'settings.section',
    'sidebar.session.row.trailing', 'conversation.session.header.actions'
  ]
  assert.deepEqual(injects, expected, '必须恰好注入这五个 slot')
  assert.equal(registrations.length, 5, '运行时必须恰好五个显式注册')
  assert.deepEqual(
    registrations.map((entry) => entry.options.name),
    expected,
    '注册的名称与顺序固定：既有三个 → 两个 Dots 模式 list 条目'
  )
  assert.equal(sections.length, 1, '运行时必须只有一个 settings.section')
  assert.equal(sections[0].options.id, 'dots')
  assert.equal(sections[0].options.order, 70)
  assert.equal(sections[0].options.locale, 'dots')
  assert.equal(sections[0].options.label(), 'DSH-dots')
  assert.equal(sections[0].component, registrations[2].component, 'settings 组件必须照旧是 DotsPanel')
  assert.notEqual(sections[0].component, registrations[0].component, 'main 组件不得是 settings 组件')
  assert.notEqual(sections[0].component, registrations[1].component, '图标不得是 settings 组件')
})

test('运行时：单页里两组都在，dots-remote 只是页内分组 id', async () => {
  const mod = await loadClient()
  const { sections: [section] } = applyAndCapture(mod)
  // b73 P2-1 retarget：DotsPanel 先异步探测 getState 才挂 PC 编辑器；这里等解析后再断言。
  globalThis.fetch = async function (_url, options) {
    const body = JSON.parse(options.body)
    const payload = body.action === 'getState'
      ? { ok: true, data: {} }
      : { ok: false, error: { code: 'E_STUB', message: 'no stub' } }
    return { status: 200, async text() { return JSON.stringify(payload) } }
  }
  activeMount = mountPanel(section.component, { t: (key) => zh[key] || key, close() {} })
  activeMount.render()
  await settle()
  const tree = activeMount.tree

  const groups = []
  const summaries = []
  const sectionIds = []
  walk(tree, (node) => {
    if (node.type === 'details') groups.push(node)
    if (node.type === 'summary') summaries.push(textOf(node))
    if (node.type === 'button') sectionIds.push(node.props.id)
  })
  assert.deepEqual(
    groups.map((node) => node.props.id),
    ['dots', 'dots-remote'],
    '一页内两个分组：dots 与 dots-remote'
  )
  assert.ok(groups.every((node) => node.props.open === true), '两组默认展开，控件首屏可达')
  assert.ok(summaries.includes('配置同步'), '缺少「配置同步」分组标题')
  assert.ok(summaries.includes('远程控制'), '缺少「远程控制」分组标题')
  assert.equal(sectionIds.filter(Boolean).length, 0, '不得出现第二个 section 的 UI 入口')
  // retarget（mod-plugin-dormant-panel-removal）：旧 dormant 接缝已删除，改钉 shipped 接缝存在 + 旧接缝不存在。
  assert.equal(section.component.SettingsPanel, undefined, 'dormant SettingsPanel 接缝必须已删除')
  assert.equal(section.component.RemotePanel, undefined, 'dormant RemotePanel 接缝必须已删除')
  assert.equal(typeof section.component.LeanSyncGroup, 'function', '同步组接缝必须仍可单独挂载')
  assert.equal(typeof section.component.LeanRemoteGroup, 'function', '远程组接缝必须仍可单独挂载')
})
