/**
 * chat-adopt-host-resolution（b42）：**发布入口**的 apply() 必须把可用的 sessionController
 * 真正交到采纳相位手里，而不是让它在宿主上凭空缺席。
 *
 * 缺陷（本文件要钉住的那一条；下列 `index.ts` 行号是 `c0397fb` 的）：
 *   `index.ts:274` 用 `hostSessionAdopterOf(() => ctx.sessionController)` 裸读服务。Cordis 宿主里，
 *   名字既不在本 fiber、也不在任何祖先 fiber 的 `inject` 里的裸读**会抛**（`index.ts:78` 只声明了
 *   `['webServer','connection']`）：
 *   `cannot get property "sessionController" without inject`
 *   —— 依据 asar 里的 `@deepseek-ai/cordis/src/reflect.ts:152`、`:163-179`：只有 `inject` 声明的
 *   服务名才进 `fiber.committed`（`fiber.ts:196`、`:603-627`）。`chats/adopt.ts:520-527` 的适配器
 *   把这个抛错吞成 null、再由 `:532-533` 报 `E_HOST_UNAVAILABLE`，于是平板声明在真机上**永远**不被采纳。
 *   修法：`index.ts` 只经 `ctx.get('sessionController')` 解析（`sessionControllerOf`），`inject` 保持不变。
 *
 * 解析契约（与发货代码一致）：`ctx.get` 是**唯一**读法。宿主没有 `ctx.get`、或 `ctx.get` 抛错，
 * 一律当"服务缺席"（typed `E_HOST_UNAVAILABLE`），**绝不**回退到裸属性——裸读正是本批修掉的形态：
 * 在本机宿主链上它拿不到服务（`docs/VERIFICATION.md` §15.27 两轮实测都只报 `E_HOST_UNAVAILABLE`）。
 *
 * 用例性质（不夸大）：
 *   ① 缺陷复现（在 `c0397fb` 的行为下必红）：CAH-01、CAH-03、CAH-04。
 *      CAH-01 在"裸读会抛"的宿主上退回裸读 ⇒ adopted=0；CAH-03 钉住陈旧产物里仍有裸读；
 *      CAH-04 是 canary——夹具把裸属性做成**可读并返回替身**，旧代码一读即成功采纳 ⇒ adopted=1、
 *      替身被调用，三处断言同时红。该形状不是 Cordis 的真实形态（真宿主链上裸读拿不到服务），
 *      只为让"退回裸读"变成可观测的失败而不是同一个缺席码。
 *   ② 负向护栏：CAH-02 钉"宿主确实没挂服务时仍是 typed `E_HOST_UNAVAILABLE`、不入闩、不泄字段"。
 *      注意它**不是**"修复前后都绿"：CAH-02 里"确实经 ctx.get 解析过"这条断言在旧代码下为空
 *      （旧代码根本不碰 `ctx.get`），所以它同样会在 `c0397fb` 下变红。
 *
 * 手法沿用 `chat-sync-wiring.test.mjs`：把 `src/index.ts` 在内存里转译进 `os.tmpdir()`，
 * 相对 import 一律改写到 `dist/` 的现成产物（因此跑的是**与发布同构**的模块图，dist 一字不碰），
 * 唯独 `'./sync/bootstrap.js'` 换成本文件写的记录桩——`mountV2Sync` 不在被测范围内，
 * 被测的是接线 `apply() → CycleOptions.sessionAdopter`，以及相位拿去之后真的能建会话。
 *
 * 为什么这是回归钉子而不是 happy-path 镜像：
 *   ① 正向用例在**裸读会抛、只有 ctx.get 能拿到 controller** 的宿主建模下必须 adopted=1；
 *      产品一旦退回裸读，`adopted` 立刻变 0、`lastCode` 变 `E_HOST_UNAVAILABLE` ⇒ 红。
 *   ② 反向用例证明"确实没有服务"时仍然是 typed 的 `E_HOST_UNAVAILABLE`，且绝不让宿主原文 /
 *      路径 / id / 标题进任何码。
 *   ③ 顺带钉住 effect 数量（本配置 3 条）与"绝不为 sessionController 调 ctx.inject"
 *      （修复不许把激活条件从 inject 里加一条出来）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(pkgDir, 'package.json'))
const ts = require('typescript')
const srcDir = path.join(pkgDir, 'src')
const distDir = path.join(pkgDir, 'dist')

/* 真实相位与真实声明文本都取自 dist 的发布产物（不复制产品逻辑）。 */
const { createChatAdoptPhase, CHAT_ADOPT_CODE } =
  await import(pathToFileURL(path.join(distDir, 'chats', 'adopt.js')).href)
const { declarationTextOf } = await import(pathToFileURL(path.join(distDir, 'chats', 'declarations.js')).href)

const ID = 'tab-0123456789abcdef'
const TITLE = 'b42 回归-宿主解析'
const CREATED_AT = 1765000000000

/**
 * `'./sync/bootstrap.js'` 的桩：只记录 apply 交出来的 options（含 sessionAdopter），
 * 返回一个可卸载的假运行时。真实 `mountV2Sync` 会起后台拉取定时器、碰同步仓库——
 * 那些都不在"宿主解析"这条缺陷的范围内。
 */
const STUB_SOURCE = `// bootstrap 桩（测试写入 os.tmpdir）：记录接线，不起后台周期。
export const captured = []
export function mountV2Sync(ctx, options) {
  captured.push({ ctx, options })
  return {
    status: { chatAdoptLine: '', chatAdoptCodes: {} },
    dispose() {},
    async pull() {},
    async syncNow() { return null },
  }
}
`

/**
 * 把一份 `index.ts` 源码转译进 `root`，相对 import 改写到 dist/ 的同名产物。
 *
 * 说明：相对 import 的语义基准**恒为 `src/`**——`root` 里的副本可以是 `src/index.ts`，
 * 也可以是 RED 证明里 `git show HEAD:` 取出的原样副本，两种都按 src 解析。
 */
function materializeEntry(sourcePath, root) {
  const stubPath = path.join(root, 'bootstrap-stub.mjs')
  writeFileSync(stubPath, STUB_SOURCE, 'utf8')
  const output = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
    fileName: sourcePath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
    },
  }).outputText
  const rewritten = output.replace(/(\bfrom\s*|\bimport\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/g, (_all, prefix, spec) => {
    const absInSrc = path.resolve(srcDir, spec)
    const target = spec === './sync/bootstrap.js'
      ? stubPath
      : path.join(distDir, path.relative(srcDir, absInSrc))
    return `${prefix}'${pathToFileURL(target).href}'`
  })
  const entryPath = path.join(root, 'index.entry.mjs')
  writeFileSync(entryPath, rewritten, 'utf8')
  return { entryUrl: pathToFileURL(entryPath).href, stubUrl: pathToFileURL(stubPath).href }
}

/** 宿主 controller 的替身：记录 create / rename 的**完整**入参对象。 */
function makeController() {
  const calls = { create: [], rename: [] }
  const controller = {
    async create(request) {
      calls.create.push({ ...request })
      return { sessionId: request.sessionId, agentPreset: request.agentPreset }
    },
    async rename(request) {
      calls.rename.push({ ...request })
      return undefined
    },
  }
  return { controller, calls }
}

/**
 * 假 ctx：按真实 Cordis 宿主的形状建模，不是稻草人。
 *
 * 关键一条：`sessionController` 作为**自有属性**装成 getter，一读就抛
 * `cannot get property "sessionController" without inject`。
 * 依据 `@deepseek-ai/cordis/src/reflect.ts:152`（裸读即拒绝）与 `:163-179`（只有 inject 名
 * 进 fiber.committed，见 `fiber.ts:196`、`:603-627`）。产品若退回裸读，会在这里当场暴露成
 * `E_HOST_UNAVAILABLE`（而不是悄悄拿到服务），所以这条断言不会假绿。
 */
function makeCtx({ controller }) {
  const effects = []
  const getCalls = []
  const injectCalls = []
  const routes = []
  const bareReads = []
  const ctx = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => undefined
      },
    },
    connection: {
      requestRejection() {
        return undefined
      },
    },
    effect(effect, label) {
      effects.push(label)
      const dispose = effect()
      return typeof dispose === 'function' ? dispose : () => undefined
    },
    // mountScheduleTools 走这条（本文件用 scheduleTools:false，故只是形状齐备）。
    inject(deps, callback) {
      injectCalls.push({ deps: deps.slice(), callback })
      return () => undefined
    },
    get(name) {
      getCalls.push(name)
      // 没有服务时宿主返回 undefined（不是 null）：与真宿主一致。
      return name === 'sessionController' ? (controller ?? undefined) : undefined
    },
  }
  Object.defineProperty(ctx, 'sessionController', {
    configurable: true,
    enumerable: false,
    get() {
      bareReads.push('sessionController')
      throw new Error('cannot get property "sessionController" without inject')
    },
  })
  return { ctx, effects, getCalls, injectCalls, routes, bareReads }
}

/**
 * "连 `ctx.get` 都用不了"的宿主：两种形态，都不许退回裸读。
 *   `mode: 'missing'`  —— 删掉 `ctx.get`（`typeof !== 'function'`，老宿主）；
 *   `mode: 'throwing'` —— `ctx.get` 换成必抛函数（反射服务自身不可用）。
 *
 * 裸属性在这里被装成**可读的 canary**：读一次就记进 `bareReads`，并**返回替身 controller**。
 * 动机：如果只让裸读抛（Cordis 的真实形态），"退回裸读"会与"服务缺席"落成同一个 typed 码，
 * 断言只能靠 `bareReads` 侧证；而一个**仍然可读**的 `sessionController` 属性正是能让裸读回归
 * "成功"的宿主形状——故意让它可读，任何裸读就既被记录、又立刻表现为一次成功采纳，
 * 于是"即使可读也绝不读裸属性"这条契约变成可证伪的行为断言。
 * 这不是宿主建模：本机宿主链上裸读拿不到服务（`reflect.ts:152` 的抛错被适配器吞成缺席码），
 * canary 只为把"退回裸读"变成可观测的失败。
 */
function makeSeamlessCtx({ controller, mode, bareController }) {
  const base = makeCtx({ controller })
  Object.defineProperty(base.ctx, 'sessionController', {
    configurable: true,
    enumerable: false,
    get() {
      base.bareReads.push('sessionController')
      return bareController
    },
  })
  if (mode === 'missing') delete base.ctx.get
  else base.ctx.get = () => { throw new Error('reflect service unavailable') }
  return base
}

/** 写一条真实声明文件（文本由发布产物的 declarationTextOf 生成）。 */
function writeDeclaration(workDir) {
  const dir = path.join(workDir, 'chat-declarations')
  mkdirSync(dir, { recursive: true })
  const text = declarationTextOf({
    id: ID, title: TITLE, kind: 'chat', createdAt: CREATED_AT,
    origin: 'tablet', messageCount: 0, sha256: '',
  })
  writeFileSync(path.join(dir, `${ID}.json`), text, 'utf8')
  return path.join(dir, `${ID}.json`)
}

/**
 * 跑一遍"发布入口 apply → 真实相位"的完整链路。
 * `controller` 为 null 表示"宿主没有这个服务"（正/反两条用例的唯一差别）。
 * `ctxFactory` 缺省为 `makeCtx`：CAH-04 用它把宿主换成"没有可用 ctx.get"的形态。
 */
async function runAdoption({ sourcePath, controller, prefix, ctxFactory }) {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    const { entryUrl, stubUrl } = materializeEntry(sourcePath, root)
    const stub = await import(stubUrl)
    const fake = (ctxFactory ?? makeCtx)({ controller })
    const { ctx, effects, getCalls, injectCalls, bareReads } = fake
    const entry = await import(entryUrl)
    assert.equal(typeof entry.apply, 'function', '发布入口必须导出 apply')
    // homeDir/remoteAccess/scheduleTools 全部指向"不联网、不注册工具、不读用户 profile"的形状。
    entry.apply(ctx, { homeDir: path.join(root, 'home'), remoteAccess: false, scheduleTools: false })
    const captured = stub.captured[0]
    assert.notEqual(captured, undefined, 'apply 必须调用 mountV2Sync 并交出 options')

    const workDir = path.join(root, 'repo')
    const declarationPath = writeDeclaration(workDir)
    const latch = new Map()
    const phase = createChatAdoptPhase({
      workDir,
      host: captured.options.sessionAdopter ?? null,
      hasLocalSession: async () => false,
      now: () => CREATED_AT,
      latch,
    })
    const outcome = await phase.run()
    return { root, entry, ctx, effects, getCalls, injectCalls, bareReads, captured, outcome, workDir, declarationPath, latch }
  } catch (error) {
    // 中途失败也必须把临时目录收干净（用例本身的 finally 只管"拿到了 run"的情况）。
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

/* ---------------------------------------------------------------- 正向：真能建会话 */

/* 本配置（remoteAccess:false + scheduleTools:false）下 apply 只开 3 条 effect：
   新 RPC 路由、legacy 路由、RPC dispose + askpass 清理；远程关掉所以没有远程那 2 条
   （confirm-gate.test.mjs 的 5 是远程默认开着的形状）。修复**不许**为此再加一条。 */
const EXPECTED_EFFECTS = 3

test('CAH-01 shipped apply hands a usable sessionController to the adopt phase (via ctx.get)', async () => {
  const { controller, calls } = makeController()
  let run
  try {
    run = await runAdoption({ sourcePath: path.join(srcDir, 'index.ts'), controller, prefix: 'dsh-b42-adopt-ok-' })
    const { outcome, effects, getCalls, injectCalls, bareReads, captured } = run

    // ① 接线本身：apply 真的把适配器交出去了，不是空壳。
    assert.equal(typeof captured.options.sessionAdopter, 'object', 'CycleOptions.sessionAdopter 必须存在')
    assert.notEqual(captured.options.sessionAdopter, null)
    assert.equal(typeof captured.options.sessionAdopter.create, 'function')
    assert.equal(typeof captured.options.sessionAdopter.rename, 'function')

    // ② 采纳结论：这是在"裸读会抛"的宿主上跑出来的，退回裸读这里立刻变 0。
    assert.equal(outcome.declared, 1)
    assert.equal(outcome.adopted, 1, `声明必须被采纳；裸读次数=${bareReads.length}（修复退回裸读即红）`)
    assert.equal(outcome.failed, 0)
    assert.equal(outcome.skipped, 0)
    assert.equal(outcome.deferred, 0)
    assert.equal(outcome.lastCode, '')
    assert.deepEqual(outcome.codes, {})

    // ③ 宿主入参：只有 sessionId + agentPreset，preset 来自 kind='chat' 的唯一映射。
    assert.equal(calls.create.length, 1, 'create 必须恰好一次')
    assert.deepEqual(calls.create[0], { sessionId: ID, agentPreset: 'chat' })
    assert.deepEqual(Object.keys(calls.create[0]).sort(), ['agentPreset', 'sessionId'], '入参不许夹带别的键')
    assert.deepEqual(calls.rename, [{ sessionId: ID, title: TITLE }], '标题必须用声明里的那一条')

    // ④ 解析走的就是宿主服务通道：ctx.get 收到的名字集合恰好是 {'sessionController'}。
    assert.notEqual(getCalls.length, 0, 'apply 必须经 ctx.get 解析 controller')
    assert.deepEqual([...new Set(getCalls)], ['sessionController'])

    // ⑤ 修复不允许改激活条件：绝不为 sessionController 调 ctx.inject。
    assert.deepEqual(injectCalls.filter((call) => call.deps.includes('sessionController')), [])

    // ⑥ effect 数量契约（本配置 3 条，见上面的常量注释）。
    assert.equal(effects.length, EXPECTED_EFFECTS, 'apply 不许为了这次修复新开 ctx.effect')
  } finally {
    if (run !== undefined) rmSync(run.root, { recursive: true, force: true })
  }
})

/* -------------------------------------------------- 反向：没有服务时仍然是 typed 码 */

test('CAH-02 missing controller still reports E_HOST_UNAVAILABLE without leaking host text', async () => {
  // 宿主"没有挂这个服务"：get 一律 undefined，且裸读会抛。
  let run
  try {
    run = await runAdoption({ sourcePath: path.join(srcDir, 'index.ts'), controller: null, prefix: 'dsh-b42-adopt-absent-' })
    const { outcome, workDir, declarationPath } = run

    assert.equal(outcome.declared, 1)
    assert.equal(outcome.adopted, 0)
    assert.equal(outcome.failed, 1)
    assert.equal(outcome.lastCode, CHAT_ADOPT_CODE.HOST_UNAVAILABLE)
    assert.equal(outcome.lastCode, 'E_HOST_UNAVAILABLE')
    assert.deepEqual(outcome.codes, { E_HOST_UNAVAILABLE: 1 })
    assert.deepEqual(Object.keys(outcome.codes), ['E_HOST_UNAVAILABLE'])

    // 采纳相位确实经 ctx.get 尝试解析过（不是"没试就报缺席"）。
    assert.ok(run.getCalls.includes('sessionController'), '采纳相位必须真的经 ctx.get 解析 controller')
    // ctx.get 在场时绝不回退到裸属性（裸读会抛，见 makeCtx）。
    assert.deepEqual(run.bareReads, [], 'ctx.get 在场时不许触碰裸属性 sessionController')

    // 系统性原因：按 id 也不入闩（重启/下一轮会自然重试）。
    assert.equal(run.latch.size, 0)

    // 码里不许出现宿主原文 / 路径 / id / 标题：只认冻结码。
    const serialized = JSON.stringify(outcome)
    for (const key of Object.keys(outcome.codes)) {
      assert.match(key, /^E_[A-Z0-9_]+$/, '码只能是冻结的 typed 码')
    }
    assert.equal(serialized.includes('without inject'), false, '宿主原文绝不能进结果')
    assert.equal(serialized.includes('sessionController'), false, '服务名也不该进结果')
    assert.equal(serialized.includes(workDir), false, '仓库路径绝不能进结果')
    assert.equal(serialized.includes(declarationPath), false, '声明文件路径绝不能进结果')
    assert.equal(serialized.includes(ID), false, '会话 id 绝不能进结果')
    assert.equal(serialized.includes(TITLE), false, '标题绝不能进结果')
  } finally {
    if (run !== undefined) rmSync(run.root, { recursive: true, force: true })
  }
})

/* -------------------------------------- CAH-03：钉住**发货产物**（dist/index.js），不是源码 */

/**
 * 去掉注释后的"代码视图"（只对**测试自己**的文本判定用，不碰被测模块）。
 *
 * 为什么必须去注释再判：`dist/index.js` 里合法地存在**散文**提到裸读
 * （"而活宿主两轮实测都只报 `E_HOST_UNAVAILABLE`……"）。直接对原文做正则会假红，
 * 这条钉子就变成噪声而不是契约。因此只把字符串/模板字面量之外的 `//` 与 `/* … *\/`
 * 段抹掉：注释里的叙述不再干扰，真正的代码形态照旧被逐字钉住。
 */
function codeOnly(text) {
  let out = ''
  let i = 0
  let quote = ''
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (quote !== '') {
      out += ch
      if (ch === '\\') {
        out += next === undefined ? '' : next
        i += 2
        continue
      }
      if (ch === quote) quote = ''
      i += 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i += 2
      out += ' '
      continue
    }
    out += ch
    i += 1
  }
  return out
}

/**
 * CAH-01/02 跑的是**源码**（内存转译），绿了只证明 src 对；一份陈旧的 `dist` 仍可能是坏的。
 * 本用例因此只加载发货产物：`../dist/index.js`，普通动态 import，无转译、无 bootstrap 桩、
 * 不对被测模块做任何替换，调用真实的 `apply()`。
 *
 * 为什么末尾那条是"产物文本钉"而不是行为断言（这是可避免性的诚实交代）：
 *   ① 陈旧产物里的裸读包在闭包里（`hostSessionAdopterOf(() => ctx.sessionController)`），
 *      `apply()` 自己不触发它，所以"apply 不抛"对陈旧产物也是绿的；
 *   ② 采纳器只被 `mountV2Sync` 内部的运行时持有：`apply()` 返回 void，`v2Runtime` 是函数局部
 *      变量，`host-load.json` 只记构建身份、不含句柄；要真正跑采纳相位还得有已配置的
 *      `repoUrl` + outbox 记录 + 真实 git 远端（本环境无网络），而不 stub `bootstrap`
 *      就没有第二条路能把它交出来。
 *   因此在不许 stub 的前提下，产物文本钉是唯一能区分"陈旧 dist / 已修复 dist"的证据，
 *   并且它钉住的是发货契约本身：**产物里必须有 helper 调用 `sessionControllerOf(ctx)`，
 *   且（剥离注释后）不许出现任何裸读 `ctx.sessionController`**——`ctx.get` 是唯一读法。
 */
test('CAH-03 shipped dist/index.js adopts via sessionControllerOf without a bare ctx read', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-b42-dist-parity-'))
  const homeDir = path.join(root, 'home')
  const previousRepoRoot = process.env.DSH_DOTS_REPO_ROOT
  // v2 工作根也压到临时目录：真实 mountV2Sync 会按 env 解析仓库根，绝不许落到 ~/.dsh。
  process.env.DSH_DOTS_REPO_ROOT = path.join(root, 'repo-root')
  const disposers = []
  try {
    const { controller } = makeController()
    const fake = makeCtx({ controller })
    // 只包一层收集 disposer，让真实 effect 里的定时器/服务在 finally 里释放；
    // makeCtx 本体一字不改（CAH-01/02 的观测口径保持不变）。
    const innerEffect = fake.ctx.effect.bind(fake.ctx)
    fake.ctx.effect = (effect, label) => {
      const dispose = innerEffect(effect, label)
      disposers.push(dispose)
      return dispose
    }

    // 发货产物：普通动态 import（模块图全是 dist 里的真产物）。
    const artifact = await import(pathToFileURL(path.join(distDir, 'index.js')).href)
    assert.equal(typeof artifact.apply, 'function', '发货产物必须导出 apply')

    /* ---------- ① 在"裸读会抛、只有 ctx.get 能拿到"的宿主上，apply 必须活着走完 ---------- */
    let thrown = null
    try {
      artifact.apply(fake.ctx, { homeDir, remoteAccess: false, scheduleTools: false })
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, `发货产物 apply() 不得抛：${thrown === null ? '' : thrown.message}`)
    // 裸读一次都没被触发（getter 一读就抛，见 makeCtx），所以上面没抛是"没读"而非"读到了"。
    assert.deepEqual(fake.bareReads, [], 'apply 阶段绝不触发裸读 sessionController')

    /* ---------- ② 激活契约不变：inject 仍是这两项 ---------- */
    assert.deepEqual(artifact.inject, ['webServer', 'connection'])
    assert.deepEqual(
      fake.injectCalls.filter((call) => call.deps.includes('sessionController')),
      [],
      '修复不得为 sessionController 调 ctx.inject（那等于改激活条件）',
    )

    /* ---------- ③ effect 数量与 CAH-01 观测到的是同一个数（本配置 3 条） ---------- */
    assert.equal(fake.effects.length, EXPECTED_EFFECTS, '发货产物的 effect 数量必须与源码契约一致')

    /* ---------- ④ 产物文本钉：陈旧 dist（两条裸读、无 helper）必须在此变红 ---------- */
    const code = codeOnly(readFileSync(path.join(distDir, 'index.js'), 'utf8'))
    // 正向签名：两个读点都必须改走 helper（陈旧产物里一次都没有 ⇒ 红）。
    assert.match(code, /\bsessionControllerOf\s*\(/, '发货产物必须出现 sessionControllerOf(...) 调用')
    assert.match(code, /\bsessionControllerOf\s*\(\s*ctx\s*\)/, 'helper 必须拿到宿主 ctx 才能走 ctx.get')
    // 反向形态：**任何**裸读都必须为零——修复不再保留任何兜底裸读（`ctx.get` 是唯一读法）。
    // 注释里的散文已由 codeOnly 剥离，所以这里命中就只可能是真代码。
    assert.doesNotMatch(
      code,
      /\bctx\.sessionController\b/,
      '发货产物（剥离注释后）不得出现任何裸读 ctx.sessionController；宿主服务只能经 ctx.get 读',
    )
  } finally {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        /* 卸载失败不该掩盖真正的断言结论 */
      }
    }
    if (previousRepoRoot === undefined) delete process.env.DSH_DOTS_REPO_ROOT
    else process.env.DSH_DOTS_REPO_ROOT = previousRepoRoot
    // 真实 service.dispose() 是异步的，给一次微任务/定时器机会再收目录（Windows 上删占用会 EPERM）。
    await new Promise((resolve) => setTimeout(resolve, 25))
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* 临时目录清理失败不许把绿用例变成红 */
    }
  }
})

/* -------------------------------- CAH-04：没有可用 ctx.get ⇒ 缺席，绝不裸读兜底 */

/**
 * 缺陷复现（**在 `c0397fb` 的行为下红**，别当护栏）：`ctx.get` 不可用时，产品必须仍判"服务缺席"，
 * 绝不退回裸属性。canary 夹具把裸属性做成可读并返回替身，所以裸读回归会**成功采纳**，
 * 直接把 adopted / bareReads / 替身调用三处断言同时打红。两条独立运行：
 *   'missing'  —— 宿主没有 `ctx.get`（老宿主）；
 *   'throwing' —— `ctx.get` 在，但一调就抛（反射服务自身不可用）。
 * 两种情况都不许崩、不许静默跳过声明：仍要 declared=1 / failed=1 / E_HOST_UNAVAILABLE。
 */
test('CAH-04 a host without a usable ctx.get is treated as absent, never as a bare read', async () => {
  const runs = []
  try {
    for (const mode of ['missing', 'throwing']) {
      // 替身经 canary getter 可达：退回裸读就会真的建会话，所以"零调用"是能失败的行为断言。
      const spy = makeController()
      const run = await runAdoption({
        sourcePath: path.join(srcDir, 'index.ts'),
        controller: null,
        ctxFactory: (options) => makeSeamlessCtx({ ...options, mode, bareController: spy.controller }),
        prefix: `dsh-b43-adopt-seamless-${mode}-`,
      })
      runs.push({ mode, run, spy })
    }

    for (const { mode, run, spy } of runs) {
      const { outcome, workDir } = run
      assert.equal(outcome.declared, 1, `${mode}：声明仍必须被读出来`)
      assert.equal(outcome.adopted, 0, `${mode}：没有可用 ctx.get 时不许当成已采纳`)
      assert.equal(outcome.failed, 1, `${mode}：必须计一次失败`)
      assert.equal(outcome.lastCode, CHAT_ADOPT_CODE.HOST_UNAVAILABLE, `${mode}：必须是 typed 的宿主缺席码`)
      assert.equal(outcome.lastCode, 'E_HOST_UNAVAILABLE', `${mode}：冻结码文本不许漂移`)
      assert.deepEqual(outcome.codes, { E_HOST_UNAVAILABLE: 1 }, `${mode}：码表只许有这一个`)
      // 核心契约：没有可用 ctx.get 时更不许回退到裸属性（裸读会抛，见 makeCtx 的 getter）。
      assert.deepEqual(run.bareReads, [], `${mode}：绝不回退到裸读 sessionController`)
      // 系统性原因不进闩（重启/下一轮自然重试）。
      assert.equal(run.latch.size, 0, `${mode}：不许按 id 入闩`)
      // 替身不可达：一次都不许被碰（这里"零调用"是真能失败的行为断言）。
      assert.equal(spy.calls.create.length, 0, `${mode}：没有服务时不许尝试建会话`)
      assert.equal(spy.calls.rename.length, 0, `${mode}：没有服务时不许改标题`)

      // 结果序列化后不许带出宿主原文 / 路径 / id / 标题。
      const serialized = JSON.stringify(outcome)
      assert.equal(serialized.includes('cannot get property'), false, `${mode}：宿主原文绝不能进结果`)
      assert.equal(serialized.includes('without inject'), false, `${mode}：inject 报错原文绝不能进结果`)
      assert.equal(serialized.includes(workDir), false, `${mode}：仓库路径绝不能进结果`)
      assert.equal(serialized.includes(ID), false, `${mode}：会话 id 绝不能进结果`)
      assert.equal(serialized.includes(TITLE), false, `${mode}：标题绝不能进结果`)
    }
  } finally {
    for (const { run } of runs) {
      try {
        rmSync(run.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        /* 清理失败不许掩盖断言结论 */
      }
    }
  }
})
