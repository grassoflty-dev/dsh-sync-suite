/**
 * b69 mod-plugin-dots-mode —— Dots 模式（会话 preset）的视觉标记守卫（中文注释）。
 *
 * 钉住：
 *  1) apply(ctx) 追加两个 list 条目：sidebar.session.row.trailing 与会话 header actions；
 *     既有 main / sidebar.panellist / 唯一 settings.section 原样保留。
 *  2) 行尾标记与 header pill 只在 agentPreset === 'dots' 时渲染，官方/其它 preset 返回 null；
 *     读 preset 只经框架标准 hook `useSessions`（属性传入，不 import 宿主内部实现）。
 *  3) 视觉：只用业务蓝 token（business-primary / business-tertiary），新代码无硬编码色值；
 *     行尾是紧凑 `✦` + 可访问标签 `Dots 模式`，非交互；header pill 文案 `Dots 模式`。
 *  4) 对端页：标题/侧栏 label 为 `同步会话`；行与只读视图带 `官方对话` / `Dots 模式` 模式徽标，
 *     原有 owner / collision / 只读 / 无 composer 行为保持。
 *  5) locale zh/en 键集合一致，新增 peer.mode.official / peer.mode.dots，精确 143 个 key。
 *  6) cordis.patch.yml 只改两条 preset 的 display name；id 仍为 chat / dots。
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
const patchPath = path.join(pkgDir, 'cordis.patch.yml')
const zh = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'))
const en = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8'))
const tr = (key) => zh[key] || key

function flatten(list, out) {
  for (const item of list) {
    if (Array.isArray(item)) flatten(item, out)
    else if (item !== null && item !== undefined && item !== false && item !== true) out.push(item)
  }
  return out
}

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
  useState(value) { return [typeof value === 'function' ? value() : value, function () {}] },
  useRef(value) { return { current: value } },
  useEffect() {},
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  Children: { toArray(value) { return flatten(Array.isArray(value) ? value : [value], []) } }
}

let modulePromise = null
async function loadModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      let captured = null
      globalThis.window = { __ModuleLoader__: { load(cfg) { captured = cfg } } }
      globalThis.document = { documentElement: { getAttribute: () => 'zh', lang: 'zh' } }
      await import(pathToFileURL(distPath).href + '?dots-mode=' + Date.now())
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
      return { mod, injects, registrations }
    })()
  }
  return modulePromise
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

function styleText(node) {
  const style = node && node.props && node.props.style
  if (!style || typeof style !== 'object') return ''
  return Object.values(style).filter((value) => typeof value === 'string').join(' ')
}

const sessionsFor = (preset) => (selector) => selector({
  byId: { s1: { projectionValues: { agentPreset: preset } } }
})

/* ------------------------------------------------------------------ */
/* 1) 注册                                                              */
/* ------------------------------------------------------------------ */

test('注册：追加两个 list 条目，既有三个注册不变，inject 仍为 slots+locale', async () => {
  const { injects, registrations, mod } = await loadModule()
  assert.deepEqual(mod.inject, ['slots', 'locale'], 'inject 必须仍是 [slots, locale]')
  assert.deepEqual(injects, [
    'main', 'sidebar.panellist', 'settings.section',
    'sidebar.session.row.trailing', 'conversation.session.header.actions'
  ], '两个新 slot 追加在既有三个之后，顺序固定')
  assert.deepEqual(registrations.map((entry) => entry.options.name), injects, '注册顺序与注入一致')
  const rowMark = registrations.find((entry) => entry.options.name === 'sidebar.session.row.trailing')
  const headerPill = registrations.find((entry) => entry.options.name === 'conversation.session.header.actions')
  assert.ok(rowMark, '必须注册 sidebar.session.row.trailing')
  assert.ok(headerPill, '必须注册 conversation.session.header.actions')
  assert.equal(typeof rowMark.options.id, 'string')
  assert.ok(rowMark.options.id.length > 0, 'row mark 必须有 id')
  assert.equal(typeof rowMark.options.order, 'number', 'row mark 必须有数值 order')
  assert.equal(rowMark.options.locale, 'dots')
  assert.equal(typeof rowMark.component, 'function')
  assert.equal(typeof headerPill.options.id, 'string')
  assert.ok(headerPill.options.id.length > 0, 'header pill 必须有 id')
  assert.equal(typeof headerPill.options.order, 'number', 'header pill 必须有数值 order')
  assert.equal(headerPill.options.locale, 'dots')
  assert.equal(typeof headerPill.component, 'function')
  assert.equal(
    registrations.filter((entry) => entry.options.name === 'settings.section').length,
    1,
    'settings.section 仍必须恰好一个（不新增设置区）'
  )
  const main = registrations.find((entry) => entry.options.name === 'main')
  const panel = registrations.find((entry) => entry.options.name === 'sidebar.panellist')
  assert.equal(main.options.key, 'dots-peer')
  assert.equal(panel.options.id, 'dots-peer')
  assert.equal(panel.options.label(), zh['peer.title'], '侧栏 label 取同步会话标题')
})

/* ------------------------------------------------------------------ */
/* 2) 行尾标记 / header pill                                             */
/* ------------------------------------------------------------------ */

test('行尾标记：仅 dots 渲染紧凑 ✦ + 可访问 Dots 模式，业务蓝 token，非交互', async () => {
  const { registrations } = await loadModule()
  const Row = registrations.find((entry) => entry.options.name === 'sidebar.session.row.trailing').component
  const tree = Row({ sessionId: 's1', useSessions: sessionsFor('dots'), t: tr })
  assert.ok(tree, 'dots 会话必须渲染行尾标记')
  assert.equal(textOf(tree), '✦', '行尾标记必须是紧凑 ✦')
  assert.equal(tree.props['aria-label'], zh['peer.mode.dots'], '必须带可访问标签 Dots 模式')
  assert.equal(tree.props.title, zh['peer.mode.dots'], 'title 必须是 Dots 模式')
  assert.match(styleText(tree), /var\(--dsw-alias-state-business-primary\)/, '必须使用业务蓝 primary token')
  assert.equal(tree.props.onClick, undefined, '行尾标记不得可交互')
  assert.equal(tree.props.tabIndex, undefined, '行尾标记不得可聚焦')
  const styles = [styleText(tree)]
  walk(tree, (node) => styles.push(styleText(node)))
  assert.equal(styles.join(' ').includes('#'), false, '新标记不得含硬编码色值')
  for (const preset of ['chat', 'standard', '', undefined]) {
    assert.equal(
      Row({ sessionId: 's1', useSessions: sessionsFor(preset), t: tr }),
      null,
      `preset=${String(preset)} 必须不渲染任何行尾标记`
    )
  }
})

test('header pill：仅 dots 渲染 Dots 模式，业务蓝 primary/tertiary，无切换控件', async () => {
  const { registrations } = await loadModule()
  const Pill = registrations.find((entry) => entry.options.name === 'conversation.session.header.actions').component
  const tree = Pill({ sessionId: 's1', useSessions: sessionsFor('dots'), t: tr })
  assert.ok(tree, 'dots 会话必须渲染 header pill')
  assert.equal(textOf(tree), zh['peer.mode.dots'], 'pill 文案必须是 Dots 模式')
  const style = styleText(tree)
  assert.match(style, /var\(--dsw-alias-state-business-primary\)/, '必须使用业务蓝 primary token')
  assert.match(style, /var\(--dsw-alias-state-business-tertiary\)/, '必须使用业务蓝 tertiary token')
  assert.equal(style.includes('#'), false, 'pill 不得含硬编码色值')
  assert.equal(tree.props.onClick, undefined, 'pill 不得可交互（创建后无模式切换）')
  assert.equal(tree.props.tabIndex, undefined)
  for (const preset of ['chat', 'standard', '', undefined]) {
    assert.equal(
      Pill({ sessionId: 's1', useSessions: sessionsFor(preset), t: tr }),
      null,
      `preset=${String(preset)} 必须不渲染 pill`
    )
  }
})

test('预设读取：只用框架 useSessions 标准 hook，不 import 宿主内部实现', () => {
  const src = readFileSync(srcPath, 'utf8')
  assert.ok(src.includes('props.useSessions'), '新组件必须从 props 读取 useSessions')
  assert.ok(src.includes('projectionValues'), '必须读 projectionValues.agentPreset')
  assert.equal(src.includes("require('@deepseek-ai/"), false, '不得 require 宿主内部模块')
  assert.equal(src.includes('ctx.sessions'), false, '不得访问 Cordis sessions 服务')
})

/* ------------------------------------------------------------------ */
/* 3) 对端页标题 / 模式徽标                                              */
/* ------------------------------------------------------------------ */

test('对端页：标题/侧栏文案为同步会话，行与只读区段使用模式徽标 key', () => {
  const src = readFileSync(srcPath, 'utf8')
  assert.ok(src.includes('peerModeBadge'), '对端页必须使用模式徽标 helper')
  assert.ok(src.includes("peer.mode.official"), '必须使用 peer.mode.official')
  assert.ok(src.includes("peer.mode.dots"), '必须使用 peer.mode.dots')
  const start = src.indexOf('// b69 mod-plugin-dots-mode：会话行尾 / header 的 Dots 模式标记组件。\n')
  const end = src.indexOf('// Plugin body')
  assert.ok(start >= 0 && end > start, '必须能定位 b69 模式标记区段')
  const slice = src.slice(start, end)
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(slice), false, 'b69 新增区段不得含硬编码色值')
  assert.ok(slice.includes('DOTS_MODE_TOKENS'), '新增组件必须走业务蓝 token 常量')
  assert.ok(src.includes('var(--dsw-alias-state-business-primary)'), '必须定义业务蓝 primary token')
  assert.ok(src.includes('var(--dsw-alias-state-business-tertiary)'), '必须定义业务蓝 tertiary token')
  assert.equal(slice.includes('onClick'), false, '标记组件不得带点击交互')
  assert.equal(slice.includes('setInterval'), false, '不得引入轮询')
})

/* ------------------------------------------------------------------ */
/* 4) locale                                                            */
/* ------------------------------------------------------------------ */

test('locale：新增键、精确标签、zh/en 一致且共 148 个 key', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), 'en/zh key 集合必须一致')
  assert.equal(zh['peer.title'], '同步会话')
  assert.equal(en['peer.title'], 'Sync sessions')
  assert.equal(zh['peer.mode.official'], '官方对话')
  assert.equal(en['peer.mode.official'], 'Official chat')
  assert.equal(zh['peer.mode.dots'], 'Dots 模式')
  assert.equal(en['peer.mode.dots'], 'Dots mode')
  for (const key of ['peer.mode.official', 'peer.mode.dots']) {
    assert.equal(typeof zh[key], 'string')
    assert.ok(zh[key].length > 0, `${key} 不能为空`)
    assert.notEqual(zh[key], en[key], `${key} 中英必须各自翻译`)
  }
  // 旧 display key 跟随产品改名，不删 key（additive）。
  assert.equal(zh['peer.preset.chat'], zh['peer.mode.official'])
  assert.equal(en['peer.preset.chat'], en['peer.mode.official'])
  assert.equal(zh['peer.preset.dots'], zh['peer.mode.dots'])
  assert.equal(en['peer.preset.dots'], en['peer.mode.dots'])
  assert.equal(Object.keys(en).length, 148, 'locale 应恰好 148 个 shipped key（b73 新增内嵌只读面板 5 条）')
  assert.equal(Object.keys(zh).length, 148)
})

test('cordis.patch.yml：preset 显示名改为 官方对话 / Dots 模式，id 不变', () => {
  const patch = readFileSync(patchPath, 'utf8')
  assert.match(patch, /(^|\n) {8}id: chat\n {8}name: 官方对话\n/, 'chat preset 显示名必须改为 官方对话')
  assert.match(patch, /(^|\n) {8}id: dots\n {8}name: Dots 模式\n/, 'dots preset 显示名必须改为 Dots 模式')
  assert.doesNotMatch(patch, /^ {8}name: Chat$/m, '旧的 Chat 显示名不得残留')
  assert.doesNotMatch(patch, /^ {8}name: Dots$/m, '旧的 Dots 显示名不得残留')
  assert.equal((patch.match(/^ {8}name: 官方对话$/gm) || []).length, 1)
  assert.equal((patch.match(/^ {8}name: Dots 模式$/gm) || []).length, 1)
})
