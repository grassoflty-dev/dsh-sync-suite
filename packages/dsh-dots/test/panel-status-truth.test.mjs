/**
 * b24 / R3+R7：桌面插件面板「已同步」不得与后来失败的 v2 周期并存。
 *
 * 被测对象（先 `node scripts/build.mjs`，测试 import dist）：
 *   - dist/rpc.js             → createRpcService().handleRpc('getState') 的 `status.v2Failure`
 *   - dist/sync/panelStatus.js → v2FailureTextOf()（"prefer failure" 的唯一判定点）
 *   - dist/client.js          → DotsPanel.leanStatusText（失败压过陈旧 lastSyncAt 的唯一渲染点）
 *
 * 四条硬约束：
 *   (a) 运行时失败 + 陈旧 lastSyncAt ⇒ 面板数据/文案带失败，绝不带「已同步」；
 *   (b) 持久化成功（含没有注入 v2Status 端口的旧宿主）⇒ 只报
 *       `上次同步 MM-DD HH:MM`，绝不把历史事件说成当前态「已同步」（R2-1）；
 *   (c) 缺戳 / 非法戳 / 未来戳 ⇒ 中性 `尚未同步`（钉住精确字符串）；
 *   (d) 失败文案不含绝对路径、不含 token 形态子串（复用 tools/redact.mjs），
 *       且 v2Failure 仍压过持久化时间戳声明。
 *
 * 全程离线：只写临时 home 的 settings.json / state.json，不联网、不 push、不打印凭据。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createRpcService } from '../dist/rpc.js'
import { v2FailureTextOf, persistedPanelText } from '../dist/sync/panelStatus.js'
import { LocalStateStore, SettingsStore, defaultSettings } from '../dist/engine/settings.js'
import { statePaths } from '../dist/engine/paths.js'
import { redact } from '../../../tools/redact.mjs'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_URL = 'https://example.test/owner/repo.git'
const FIXED_DATE = new Date('2026-11-27T06:05:00.000Z')
const FIXED_ISO = FIXED_DATE.toISOString()
const OMIT = Symbol('no v2Status port')

/** 故意塞进运行时 status 的脏正文：投影若原样透传，(d) 的两条守卫都会当场失败。 */
const LEAKY =
  '/C:/Users/GWL/.dsh/dots/repos/83b24a6a05769119/git-repo token=0123456789abcdef0123456789abcdef0123456789'

function failedStatus(code = 'E_PUSH_REJECTED', overrides = {}) {
  return {
    ok: false,
    code,
    message: `周期失败：远端拒绝（${LEAKY}）`,
    repoDir: LEAKY,
    outboxFile: LEAKY,
    repoRootLogLine: LEAKY,
    migrated: true,
    synced: false,
    chatExportLine: '',
    ...overrides,
  }
}

function okStatus() {
  return {
    ok: true,
    code: 'ok',
    message: '已同步',
    repoDir: LEAKY,
    outboxFile: LEAKY,
    repoRootLogLine: LEAKY,
    migrated: true,
    synced: true,
    cycle: { ok: true, attempts: 1 },
    chatExportLine: '',
  }
}

function hhmmOf(iso) {
  const d = new Date(iso)
  assert.ok(!Number.isNaN(d.getTime()))
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 本机 `MM-DD HH:MM`，与 client.js 的 fmtStamp / panelStatus.ts 的 stampOf 对拍。 */
function stampOf(iso) {
  const d = new Date(iso)
  assert.ok(!Number.isNaN(d.getTime()))
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hhmmOf(iso)}`
}

function loadDict(lang) {
  return JSON.parse(readFileSync(path.join(PKG, 'locale', `${lang}.json`), 'utf8'))
}

const zhDict = loadDict('zh')
const enDict = loadDict('en')

function translator(dict) {
  return (key, vars) => {
    let text = dict[key] ?? key
    if (vars) {
      text = text.replace(/\{([a-zA-Z0-9_]+)\}/g, (all, name) =>
        Object.hasOwn(vars, name) ? String(vars[name]) : all)
    }
    return text
  }
}

async function makeService(t, status) {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-panel-truth-'))
  t.after(async () => { await rm(home, { recursive: true, force: true }) })
  const paths = statePaths(home)
  new SettingsStore(paths, { allowLocalRepo: true }).writeSettings({
    ...defaultSettings(), repoUrl: REPO_URL,
  })
  const options = { homeDir: home, allowLocalRepo: true, now: () => FIXED_DATE }
  if (status !== OMIT) options.v2Status = () => status
  const service = createRpcService(options)
  t.after(async () => { await service.dispose() })
  return { service, paths }
}

async function stateOf(service) {
  const res = await service.handleRpc({ action: 'getState' })
  assert.equal(res.ok, true, JSON.stringify(res))
  return res.data
}

let statusTextPromise = null
/** 用真实 dist/client.js + 最小宿主桩取出唯一的渲染函数（内部测试接缝）。 */
function leanStatusText() {
  if (statusTextPromise === null) {
    statusTextPromise = (async () => {
      let captured = null
      const previous = globalThis.window
      globalThis.window = { __ModuleLoader__: { load(cfg) { captured = cfg } } }
      try {
        await import(pathToFileURL(path.join(PKG, 'dist', 'client.js')).href)
      } finally {
        if (previous === undefined) delete globalThis.window
        else globalThis.window = previous
      }
      assert.ok(captured, 'client.js 必须调用 __ModuleLoader__.load')
      const react = {
        Fragment: Symbol('Fragment'),
        createElement() { return null },
        useState(init) { return [typeof init === 'function' ? init() : init, () => {}] },
        useRef(value) { return { current: value } },
        useEffect() {},
        useMemo(fn) { return fn() },
        useCallback(fn) { return fn },
        Children: { toArray(v) { return Array.isArray(v) ? v : [v] } },
      }
      let Panel = null
      const ctx = {
        effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
        locale: { register() { return () => {} }, bind() { return () => undefined } },
        slots: {
          inject(_name, cb) { cb(); return () => {} },
          register(options, component) { if (options.name === 'settings.section') Panel = component; return () => {} },
        },
      }
      captured.factory((id) => {
        if (id === 'react') return react
        throw new Error(`unexpected require: ${id}`)
      }).apply(ctx)
      assert.equal(typeof Panel?.leanStatusText, 'function', 'client.js 必须暴露 leanStatusText 测试接缝')
      return Panel.leanStatusText
    })()
  }
  return statusTextPromise
}

test('PT-01 (a) 启动失败 + 陈旧 lastSyncAt：面板数据带失败、不带「已同步」，渲染行也压过旧成功', async (t) => {
  const { service, paths } = await makeService(t, failedStatus())
  new LocalStateStore(paths).writeLastSyncAt(FIXED_ISO) // 10:00 成功留下的旧戳
  const data = await stateOf(service)
  const text = data.status.v2Failure
  assert.equal(typeof text, 'string')
  assert.ok(text.length > 0, 'latest v2 失败必须投影进 getState.status')
  assert.ok(text.includes('推送失败'), text)
  assert.ok(text.includes('下一步：'), text)
  assert.ok(!text.includes('已同步'), text)

  const lean = await leanStatusText()
  const line = lean(translator(zhDict), data.settings, data.status, true, '', '')
  assert.ok(line.startsWith('同步未完成：'), line)
  assert.ok(line.includes('推送失败'), line)
  assert.ok(!line.includes('已同步'), line)
})

test('PT-02 (b) 最近一次周期成功：v2Failure 为空，面板只报持久化时间戳', async (t) => {
  const { service, paths } = await makeService(t, okStatus())
  new LocalStateStore(paths).writeLastSyncAt(FIXED_ISO)
  const data = await stateOf(service)
  assert.equal(data.status.v2Failure, '')
  const lean = await leanStatusText()
  const line = lean(translator(zhDict), data.settings, data.status, true, '', '')
  assert.equal(line, `上次同步 ${stampOf(FIXED_ISO)}`)
  assert.ok(line.includes('上次同步'), line)
  assert.ok(!line.includes('已同步'), line)
})

test('PT-03 (c) 没有 v2Status 端口（旧宿主）：getState 不带失败字段，精确字符串为「上次同步 MM-DD HH:MM」', async (t) => {
  const { service, paths } = await makeService(t, OMIT)
  new LocalStateStore(paths).writeLastSyncAt(FIXED_ISO)
  const data = await stateOf(service)
  assert.equal(data.status.v2Failure, '', '旧宿主无端口 ⇒ 没有任何失败投影')
  const lean = await leanStatusText()
  const line = lean(translator(zhDict), data.settings, data.status, true, '', '')
  assert.equal(line, zhDict['lean.status.lastSynced'].replace('{stamp}', stampOf(FIXED_ISO)))
  assert.equal(line, `上次同步 ${stampOf(FIXED_ISO)}`)
  assert.ok(!line.includes('已同步'), line)
})

/** 下一步可以是显式「下一步：」，也可以是既有横幅文案的「请检查…后重试」。 */
const NEXT_STEP_RE = /下一步|请(?:检查|确认|在|安装|把|核对)|重试/

test('PT-04 (d) 失败文案不带绝对路径、不带 token 形态子串（复用 redact）', () => {
  const fixtures = [
    failedStatus('E_PUSH_REJECTED'),
    failedStatus('E_REPO_ROOT_UNAVAILABLE'),
    failedStatus('E_LOCAL_PENDING'),
    failedStatus('E_IO'),
    failedStatus('E_NOVEL_CODE_FROM_FUTURE'),
    failedStatus('bad code with /tmp/x and token=0123456789abcdef'),
    { ok: false, code: 'E_PUSH_REJECTED', message: LEAKY, cycle: { ok: false } },
  ]
  for (const status of fixtures) {
    const text = v2FailureTextOf(status)
    assert.ok(text.length > 0)
    assert.doesNotMatch(text, /[A-Za-z]:\\/, `Windows 绝对路径泄漏：${text}`)
    assert.doesNotMatch(text, /\/(?:home|Users|tmp|private)\//, `POSIX 绝对路径泄漏：${text}`)
    assert.doesNotMatch(text, /0123456789abcdef/, `token 片段泄漏：${text}`)
    assert.equal(redact(text), text, `redact 命中即说明含凭据形态子串：${text}`)
    assert.match(text, NEXT_STEP_RE, `失败文案必须给可执行的下一步：${text}`)
    assert.ok(!text.includes('已同步'), text)
  }
})

test('PT-05 最新整体标 ok 但 cycle.ok=false 仍判失败（不漏掉「后来失败的周期」）', () => {
  const inconsistent = okStatus()
  inconsistent.cycle = { ok: false }
  const text = v2FailureTextOf(inconsistent)
  assert.ok(text.length > 0)
  assert.ok(text.includes('下一步：'))
  assert.ok(!text.includes('已同步'))
})

test('PT-06 成功 / 空状态 / 畸形状态一律不投影失败，端口不存在与端口返回 null 等价', () => {
  assert.equal(v2FailureTextOf(okStatus()), '')
  assert.equal(v2FailureTextOf(null), '')
  assert.equal(v2FailureTextOf(undefined), '')
  assert.equal(v2FailureTextOf('ok'), '')
  assert.equal(v2FailureTextOf({}), '') // 缺 ok 字段不能凭空造失败
})

test('PT-07 zh/en 新文案各自翻译，英文面板也不宣称已同步', async (t) => {
  assert.equal(zhDict['lean.status.v2failed'], '同步未完成：{reason}')
  assert.equal(enDict['lean.status.v2failed'], 'Sync did not complete: {reason}')
  assert.notEqual(zhDict['lean.status.v2failed'], enDict['lean.status.v2failed'])
  const { service, paths } = await makeService(t, failedStatus('E_LOCAL_PENDING'))
  new LocalStateStore(paths).writeLastSyncAt(FIXED_ISO)
  const data = await stateOf(service)
  const lean = await leanStatusText()
  const line = lean(translator(enDict), data.settings, data.status, true, '', '')
  assert.ok(line.startsWith('Sync did not complete: '), line)
  assert.ok(!line.includes('已同步'), line)
  assert.ok(!/Synced ·/.test(line), line)
})

test('PT-08 (R2-1 i/ii) 持久化成功只报时间戳；缺戳 / 非法戳 / 未来戳退回精确中性文案', async (t) => {
  const nowMs = FIXED_DATE.getTime() + 1000
  // 服务端投影：唯一合法声明是时间戳，未来戳不可证明，非毫秒值一律不投影。
  assert.equal(persistedPanelText(FIXED_DATE.getTime(), nowMs), `上次同步 ${stampOf(FIXED_ISO)}`)
  assert.equal(persistedPanelText(FIXED_DATE.getTime(), FIXED_DATE.getTime() - 1), '', '未来戳不可证明')
  for (const bad of [undefined, null, NaN, 0, -1, FIXED_ISO, {}]) {
    assert.equal(persistedPanelText(bad, nowMs), '', `非法戳不得投影：${String(bad)}`)
  }
  assert.ok(!persistedPanelText(FIXED_DATE.getTime(), nowMs).includes('已同步'))

  const { service, paths } = await makeService(t, okStatus())
  new LocalStateStore(paths).writeLastSyncAt(FIXED_ISO)
  const data = await stateOf(service)
  assert.equal(data.status.v2Failure, '', '成功 ⇒ 无失败投影，才走持久化时间戳分支')
  const lean = await leanStatusText()
  const line = lean(translator(zhDict), data.settings, data.status, true, '', '')
  assert.equal(line, `上次同步 ${stampOf(FIXED_ISO)}`)
  assert.ok(line.includes('上次同步'), line)
  assert.ok(!line.includes('已同步'), line)
  // 英文镜像同样只报时间戳，不得出现 live 的 "Synced ·"。
  const enLine = lean(translator(enDict), data.settings, data.status, true, '', '')
  assert.equal(enLine, enDict['lean.status.lastSynced'].replace('{stamp}', stampOf(FIXED_ISO)))
  assert.ok(!/Synced ·/.test(enLine), enLine)

  // (ii) 缺戳 / 非法戳 / 未来戳 ⇒ 中性回退，精确字符串逐字钉住。
  for (const bad of [null, '', 'not-a-timestamp', '2999-01-01T00:00:00.000Z']) {
    data.status.lastSyncAt = bad
    const fallback = lean(translator(zhDict), data.settings, data.status, true, '', '')
    assert.equal(fallback, zhDict['lean.status.never'], `lastSyncAt=${String(bad)} 必须回退中性文案`)
    assert.equal(fallback, '尚未同步')
  }
})

test('PT-09 (R2-1 iii) 顺序断言：v2Failure 仍压过持久化时间戳，二者同对象时失败优先', async (t) => {
  const { service, paths } = await makeService(t, failedStatus())
  new LocalStateStore(paths).writeLastSyncAt(FIXED_ISO)
  const data = await stateOf(service)
  assert.ok(data.status.v2Failure.length > 0, '夹具必须真的有失败投影')
  assert.ok(data.status.lastSyncAt && data.status.lastSyncAt.length > 0, '夹具必须同时带持久化成功戳，顺序断言才成立')
  const lean = await leanStatusText()
  const line = lean(translator(zhDict), data.settings, data.status, true, '', '')
  assert.equal(line, zhDict['lean.status.v2failed'].replace('{reason}', data.status.v2Failure))
  assert.ok(line.startsWith('同步未完成：'), line)
  assert.ok(!line.includes('上次同步'), line, '失败必须压过持久化时间戳声明')
  assert.ok(!line.includes('已同步'), line)
  const enLine = lean(translator(enDict), data.settings, data.status, true, '', '')
  assert.ok(enLine.startsWith('Sync did not complete: '), enLine)
  assert.ok(!enLine.includes('Last synced'), enLine)
})
