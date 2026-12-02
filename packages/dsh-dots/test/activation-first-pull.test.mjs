/**
 * b37 / mod-plugin-activation-stamp：**激活是否真的走到"第一次拉取被排班"**（AFP-01…AFP-04）。
 *
 * 背景（既定事实，不在本文件重推）：2026-12-02 的事故里，**加载 `dist` 的宿主进程没有换**——取证时它仍是
 * 18:27:06 起的那个（GUI 端口归它、本会话的工具子进程也挂在它下面），23:27:03 那次启动只留下一个很快消失的进程；
 * 至于那次启动为什么没成为宿主（Electron 单实例锁？只把窗口拿到前台？）**本文件不下结论**（asar 未解包，未读
 * `requestSingleInstanceLock`）。可证的是：内存里跑的还是 18:27 那份 `dist`，它没有 b33 的 5 分钟定时器，
 * 插件"看起来什么都没做"，而**没有任何测试断言过 `apply()` 之后到底排了几个定时器**。
 * 既有测试里只有 b33 的 `v2-trigger-stamp` 直接对 `V2SyncRuntime` 调 `pull()` / `startPeriodic()`，其余十余份虽然
 * 也走 `apply()`，但都不数定时器（`periodicActive` 只在 b33 文件里被断言）。
 *
 * 本文件的被测对象 = **出厂入口** `dist/index.js` 的 `apply(ctx, config)`：
 *   · AFP-01 `apply()` 不抛错、注册恰好两条 exact RPC 路由、**恰好排一个** 5 分钟定时器；
 *   · AFP-02 被排班的那个 tick 真的同步：旧 `lastSyncAt` 前进到新的可解析 ISO 瞬时；
 *   · AFP-03 身份戳 `host-load.json` 是**激活事实**：未配置仓库时也写；
 *   · AFP-04 卸载 effect 真的把已排班的定时器清掉（`clearInterval` 收到同一个句柄）。
 *
 * 硬约束：夹具全部落在本包 `.tmp/` 下（mkdtemp）；只用真实本地裸仓库，**无网络**；
 * 绝不触碰真实 `~/.dsh`（homeDir + DSH_DOTS_REPO_ROOT 全部指向夹具根）；
 * 子进程 git 一律 `GIT_TERMINAL_PROMPT=0` + 固定 GIT_AUTHOR/COMMITTER 身份；
 * 不改产品源码、不构建 dist、不在项目仓库执行任何 git 写命令。
 *
 * 定时器卫生：插件自己 `unref()`（不改它），本文件另外在每个用例结束时跑完
 * `ctx.effect` 收集到的 cleanups，`globalThis.setInterval` 一律 try/finally 还原。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// 只从已构建的 `../dist/*.js` 取被测对象与契约常量（不重建 dist）。
import { LEGACY_RPC_PATH, RPC_PATH, apply, inject } from '../dist/index.js'
import { SYNC_INTERVAL_MS } from '../dist/sync/bootstrap.js'
import { HOST_LOAD_FILE } from '../dist/sync/hostLoad.js'
import { REPO_ROOT_PROBE_FILE, SHARED_REPO_DIR_NAME } from '../dist/sync/repoRoot.js'
import { NodeOutboxPort } from '../dist/sync/outbox.js'
import { statePaths } from '../dist/engine/paths.js'
import { LocalStateStore, SettingsStore, defaultSettings } from '../dist/engine/settings.js'
import { FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'
import { SCHEMA_MARKER_PATH } from '../dist/timeline/paths.js'

// ---------------------------------------------------------------- 常量

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_BASE = path.join(PKG, '.tmp')
const DIST_ENTRY = path.join(PKG, 'dist', 'index.js')
const PACKAGE_JSON = path.join(PKG, 'package.json')
/** 夹具里预置的"上次同步"旧值：tick 之后它必须前进。 */
const OLD_ISO = '2026-11-01T00:00:00.000Z'
/** 5 分钟节拍的**字面**值：与 `SYNC_INTERVAL_MS` 各钉一次，常量被偷偷改动时两边都会红。 */
const FIVE_MINUTES_MS = 300_000
/** 定时器：等首跑离开 prepareRepo 的上界（真 git 只在本地裸仓库上跑，远小于此）。 */
const PROBE_TIMEOUT_MS = 10_000
/** tick 派发 + 观察 `state.json` 的总上界（AFP-02 唯一的等待预算）。 */
const FIRST_PULL_TIMEOUT_MS = 10_000

/** 子进程 git 的固定环境：禁交互提示 + 固定身份（不读用户全局 git 配置里的身份/提示）。 */
const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'b37',
  GIT_AUTHOR_EMAIL: 'b37@localhost',
  GIT_COMMITTER_NAME: 'b37',
  GIT_COMMITTER_EMAIL: 'b37@localhost',
})

// ---------------------------------------------------------------- 小工具

function isUnder(child, parent) {
  const c = path.resolve(child)
  const p = path.resolve(parent)
  return c === p || c.startsWith(`${p}${path.sep}`)
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: GIT_ENV,
  }).trim()
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function repoPathOf(rel) {
  return path.join(rel.split('/').join(path.sep))
}

/** 有上界的等待：谓词为真即返回 true，超时返回 false（绝不无限等）。 */
async function waitFor(predicate, timeoutMs, stepMs = 20) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return true
    if (Date.now() >= deadline) return false
    await sleep(stepMs)
  }
}

function readLastSyncAt(home) {
  return new LocalStateStore(statePaths(home)).readLastSyncAt()
}

/** 夹具根必须在本包 `.tmp/` 下，且 DSH_DOTS_REPO_ROOT/env 只在测试期间指向它。 */
function useRepoRootEnv(t, rootOverride) {
  const saved = {
    root: process.env.DSH_DOTS_REPO_ROOT,
    app: process.env.DSH_DOTS_APP_FILES_DIR,
  }
  process.env.DSH_DOTS_REPO_ROOT = rootOverride
  delete process.env.DSH_DOTS_APP_FILES_DIR
  t.after(() => {
    if (saved.root === undefined) delete process.env.DSH_DOTS_REPO_ROOT
    else process.env.DSH_DOTS_REPO_ROOT = saved.root
    if (saved.app === undefined) delete process.env.DSH_DOTS_APP_FILES_DIR
    else process.env.DSH_DOTS_APP_FILES_DIR = saved.app
  })
}

// ---------------------------------------------------------------- 定时器探针

/**
 * 拦截 `globalThis.setInterval` / `clearInterval`：前者记录**每一次**排班（fn + 延迟 + 句柄），
 * 后者记录**每一次**清理收到的句柄。只做记录，真实行为一律转发给原生实现——
 * 本文件靠"排班记录 + 清理记录"断言，从不靠 sleep 猜时序。
 *
 * `restoreSetInterval()` 必须在 `apply()` 的 try/finally 里调用（否则会污染其它测试文件）；
 * `clearInterval` 的拦截留在本用例生命周期内（`t.after` 还原），因为卸载断言发生在 `apply()`
 * 之后。
 */
function timerSpy() {
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  const timers = []
  const clearCalls = []
  globalThis.setInterval = (fn, ms, ...rest) => {
    const handle = realSetInterval(fn, ms, ...rest)
    timers.push({ fn, ms, handle })
    return handle
  }
  globalThis.clearInterval = (handle) => {
    clearCalls.push(handle)
    return realClearInterval(handle)
  }
  return {
    timers,
    clearCalls,
    restoreSetInterval() {
      globalThis.setInterval = realSetInterval
    },
    restore() {
      globalThis.setInterval = realSetInterval
      globalThis.clearInterval = realClearInterval
    },
  }
}

// ---------------------------------------------------------------- 夹具（真裸远端 + 真 clone）

async function makeTopology(t, label) {
  await mkdir(TMP_BASE, { recursive: true })
  const root = await mkdtemp(path.join(TMP_BASE, `${label}-`))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  assert.ok(isUnder(root, TMP_BASE), `夹具根必须落在 ${TMP_BASE} 下：${root}`)

  const bare = path.join(root, 'remote.git')
  assert.ok(isUnder(bare, root), '裸远端必须落在夹具根内')
  git(root, ['init', '--bare', '--initial-branch=main', bare])

  // 种子提交只含规范 schema 标记：与既有夹具同一拓扑，不另造第二套。
  const seed = path.join(root, 'seed')
  git(root, ['clone', '--quiet', bare, seed])
  git(seed, ['config', 'core.autocrlf', 'false'])
  await mkdir(path.join(seed, 'timeline'), { recursive: true })
  await writeFile(path.join(seed, repoPathOf(SCHEMA_MARKER_PATH)), FRESH_SCHEMA_TEXT, 'utf8')
  git(seed, ['add', '--', SCHEMA_MARKER_PATH])
  git(seed, ['commit', '--quiet', '-m', 'seed v2 schema'])
  git(seed, ['push', '--quiet', 'origin', 'main'])
  return { root, bare }
}

/**
 * 已配置夹具：真裸远端 + 已就位的真工作副本 + 隔离 home（settings 指向裸远端、
 * outbox 显式为空、`lastSyncAt` 预置成旧值）。
 *
 * 空 outbox 是关键：`start()` 会早退、**一个周期都不跑**（所以 `lastSyncAt` 停在旧值），
 * 而排班后的 tick 走 `pull()`，空 outbox 也照跑周期——这正是"第一次拉取"。
 */
async function makeConfiguredFixture(t, label) {
  const top = await makeTopology(t, label)
  const home = path.join(top.root, 'home')
  const workRoot = path.join(top.root, 'work-root')
  const repoDir = path.join(workRoot, SHARED_REPO_DIR_NAME)
  useRepoRootEnv(t, workRoot)

  await mkdir(workRoot, { recursive: true })
  git(top.root, ['clone', '--quiet', top.bare, repoDir])
  git(repoDir, ['config', 'core.autocrlf', 'false'])

  const paths = statePaths(home)
  new SettingsStore(paths, { allowLocalRepo: true }).writeSettings({
    ...defaultSettings(),
    repoUrl: top.bare, platform: 'custom', authMode: 'https', username: '', deviceId: 'pc-a',
  })
  await new NodeOutboxPort({ stateRoot: paths.root, repoUrl: top.bare }).save([])
  new LocalStateStore(paths).writeLastSyncAt(OLD_ISO)
  assert.ok(isUnder(paths.root, top.root), '状态目录必须在夹具 home 里，绝不碰真实 ~/.dsh')

  return { ...top, home, workRoot, repoDir, paths }
}

/**
 * 未配置夹具：只有隔离 home（`repoUrl` 空串），没有远端、没有工作副本。
 *
 * `writeSettings()` 会建出 `<home>/.dsh/dots`——这是真实宿主的常态（目录早就存在，
 * 只是仓库还没配），身份戳要写进这个已存在的根。
 */
async function makeUnconfiguredFixture(t, label) {
  await mkdir(TMP_BASE, { recursive: true })
  const root = await mkdtemp(path.join(TMP_BASE, `${label}-`))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  const home = path.join(root, 'home')
  const workRoot = path.join(root, 'work-root')
  useRepoRootEnv(t, workRoot)

  const paths = statePaths(home)
  new SettingsStore(paths, { allowLocalRepo: true }).writeSettings({
    ...defaultSettings(),
    repoUrl: '', platform: 'custom', authMode: 'https', username: '', deviceId: 'pc-a',
  })
  assert.ok(isUnder(paths.root, root), '状态目录必须在夹具 home 里，绝不碰真实 ~/.dsh')
  assert.equal(new SettingsStore(paths, { allowLocalRepo: true }).readSettings().repoUrl, '',
    '未配置夹具的 repoUrl 必须是空串（否则 AFP-03 的"激活事实"就没有意义）')
  return { root, home, workRoot, paths }
}

// ---------------------------------------------------------------- 激活

/**
 * 像 Cordis 宿主那样激活出厂入口：`apply(stubCtx, config)`。
 *
 * stub ctx 只提供 `apply()` 真正要用的两个能力：
 *   · `webServer.register(route)` —— 记录路由，返回一个 cleanup；
 *   · `effect(fn, label)` —— **立刻执行** fn（与宿主一致），收集它的 cleanup 与 label。
 * 激活期间 `setInterval` 被拦截（try/finally 还原），卸载期间 `clearInterval` 仍被拦截。
 *
 * `dispose()` = 按宿主顺序（后注册先卸载）跑完收集到的 cleanups；幂等，测试体里显式调用，
 * `t.after` 再兜一次底，保证没有残留句柄（插件自己 `unref()`，不改它）。
 */
function activate(t, fixture) {
  const spy = timerSpy()
  t.after(() => { spy.restore() })

  const routes = []
  const labels = []
  const cleanups = []
  const ctx = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => undefined
      },
    },
    effect(fn, label) {
      labels.push(label)
      const cleanup = fn()
      cleanups.push(cleanup)
      return () => undefined
    },
  }

  let thrown = null
  try {
    apply(ctx, {
      homeDir: fixture.home,
      allowLocalRepo: true,
      // 远程监听与日程工具都不是本文件的被测面：关掉它们，激活就只剩 RPC + v2 接线。
      remoteAccess: false,
      scheduleTools: false,
    })
  }
  catch (error) {
    thrown = error
  }
  finally {
    // 硬约束：`apply()` 之后立刻还原 setInterval，绝不污染其它测试文件。
    spy.restoreSetInterval()
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const cleanup of [...cleanups].reverse()) {
      if (typeof cleanup !== 'function') continue
      try {
        cleanup()
      }
      catch {
        /* 卸载异常不影响本文件其余断言（宿主也不会因为 dispose 抛错而回滚激活） */
      }
    }
  }
  t.after(dispose)

  return { ...spy, routes, labels, cleanups, thrown, dispose }
}

/** 被排班的那个 5 分钟周期：从拦截记录里挑，而不是"假设有一个"。 */
function scheduledTick(act) {
  return act.timers.find((timer) => timer.ms === SYNC_INTERVAL_MS)
}

// ================================================================ AFP-01

test('AFP-01 激活必须真的到达排班点：apply() 注册两条 RPC 路由、恰好排一个 5 分钟定时器', async (t) => {
  const fx = await makeConfiguredFixture(t, 'afp01')
  const act = activate(t, fx)
  t.after(() => act.dispose())

  // ① 激活本身不抛错（抛错就等于宿主启动失败，比"没排班"更严重）。
  assert.equal(act.thrown, null,
    `apply() 不得抛错，实际：${act.thrown === null ? '' : String(act.thrown && act.thrown.message)}`)

  // ② 恰好两条 exact RPC 路由（新路径 + 临时兼容的旧路径），顺序即注册顺序。
  assert.equal(act.routes.length, 2, `必须恰好注册两条路由，实际 ${act.routes.length}`)
  assert.deepEqual(act.routes.map((route) => route.path), [RPC_PATH, LEGACY_RPC_PATH],
    'RPC 路由路径必须与新/旧两个常量逐字一致')
  assert.deepEqual(act.routes.map((route) => route.kind), ['exact', 'exact'],
    '两条路由都必须是 exact（前缀匹配会把别的路径吞掉）')
  for (const route of act.routes) assert.equal(typeof route.handler, 'function', '每条路由都必须带 handler')
  assert.deepEqual([...inject].sort(), ['connection', 'webServer'], 'inject 声明必须覆盖 apply 用到的服务')
  assert.ok(act.labels.length >= 1, 'ctx.effect 必须被真的调用过（否则 cleanups 是空的）')

  // ③ 节拍常量本身：字面值 + 导出的常量各钉一次（任何一边被偷偷改动都会红）。
  assert.equal(SYNC_INTERVAL_MS, FIVE_MINUTES_MS, '后台拉取节拍必须是 5 分钟')
  assert.ok(Number.isFinite(SYNC_INTERVAL_MS) && SYNC_INTERVAL_MS > 0, 'SYNC_INTERVAL_MS 必须是有限正数毫秒')

  // ④ 激活必须**恰好**排一个该延迟的定时器：0 = 没走到 startPeriodic（本次事故），2 = 重复排班。
  const atDelay = act.timers.filter((timer) => timer.ms === SYNC_INTERVAL_MS)
  assert.equal(atDelay.length, 1,
    `延迟 ${SYNC_INTERVAL_MS} ms 的定时器必须恰好 1 个，实际 ${atDelay.length}；全部拦截=${JSON.stringify(act.timers.map((timer) => timer.ms))}`)
  assert.equal(act.timers.length, 1,
    `apply() 只应排这一个周期，实际排了 ${act.timers.length} 个：${JSON.stringify(act.timers.map((timer) => timer.ms))}`)
  assert.equal(typeof atDelay[0].fn, 'function', '被排班的回调必须是函数（tick 体）')
  assert.notEqual(atDelay[0].handle, undefined, '必须拿到真实的定时器句柄（否则卸载断言无从下手）')

  act.dispose()
})

// ================================================================ AFP-02

test('AFP-02 被排班的第一个 tick 真的同步：lastSyncAt 从旧值前进到新鲜 ISO', async (t) => {
  const fx = await makeConfiguredFixture(t, 'afp02')

  // 前提：outbox 为空、旧戳就位（空 outbox 下 start() 早退、一周期都不跑，所以旧戳不会被首跑改掉）。
  assert.deepEqual(
    await new NodeOutboxPort({ stateRoot: fx.paths.root, repoUrl: fx.bare }).load(), [],
    '夹具的 outbox 必须是空的（这是纯拉取场景）',
  )
  assert.equal(readLastSyncAt(fx.home), OLD_ISO, '激活前 lastSyncAt 必须是夹具预置的旧值')

  const act = activate(t, fx)
  t.after(() => act.dispose())
  assert.equal(act.thrown, null, 'apply() 不得抛错')

  // 没有排班就无从"点第一次拉取"：这条断言让 AFP-02 对本次事故非空洞。
  const tick = scheduledTick(act)
  assert.notEqual(tick, undefined,
    `apply() 没有排出 ${SYNC_INTERVAL_MS} ms 的定时器（激活停在了排班点之前），拦截到的延迟=${JSON.stringify(act.timers.map((timer) => timer.ms))}`)

  // ① 先确认激活首跑真的走到了 prepareRepo：工作根探针文件出现（有上界，不无限等）。
  const probe = path.join(fx.workRoot, REPO_ROOT_PROBE_FILE)
  assert.equal(await waitFor(() => existsSync(probe), PROBE_TIMEOUT_MS), true,
    `激活首跑必须在 ${PROBE_TIMEOUT_MS} ms 内走到 prepareRepo（${probe} 仍未出现）`)

  /*
   * ② 派发 tick。`apply()` 对内部 `start()` 是 fire-and-forget，而 `start()`/`pull()` 共用
   * 单飞标志（`busy`）：首跑还没结束时派发的 tick 会被**整个跳过**（`pull()` 只回报现状）。
   * 我们不猜时长，而是"派发 → 有界观察 → 没前进就再派发"，整体上界 FIRST_PULL_TIMEOUT_MS。
   * 越过单飞之后，第一次真正执行的 tick 就会跑完整周期并落戳，循环随即退出。
   * （`pull()` 里 `busy` 是同步置位的，所以并发派发不会叠加出第二个周期。）
   */
  const deadline = Date.now() + FIRST_PULL_TIMEOUT_MS
  let dispatches = 0
  let observed = OLD_ISO
  while (Date.now() < deadline) {
    tick.fn()
    dispatches += 1
    const quietUntil = Date.now() + 100
    while (Date.now() < quietUntil) {
      await sleep(10)
      observed = readLastSyncAt(fx.home)
      if (observed !== OLD_ISO) break
    }
    if (observed !== OLD_ISO) break
  }

  assert.ok(dispatches >= 1, '至少必须派发过一次 tick')
  assert.notEqual(observed, OLD_ISO,
    `tick 派发 ${dispatches} 次后 lastSyncAt 仍停在旧值 ${OLD_ISO}（第一次拉取没跑成）`)
  assert.ok(Number.isFinite(Date.parse(observed)), `lastSyncAt 必须是可解析 ISO，实际 ${observed}`)
  assert.ok(Date.parse(observed) > Date.parse(OLD_ISO),
    `lastSyncAt 必须真的前进：${OLD_ISO} → ${observed}`)
  assert.equal(existsSync(probe), true, '拉取之后工作根探针仍必须存在')

  act.dispose()
})

// ================================================================ AFP-03

test('AFP-03 身份戳是激活事实、不是同步结果：仓库未配置也写 host-load.json', async (t) => {
  const fx = await makeUnconfiguredFixture(t, 'afp03')
  assert.equal(existsSync(path.join(fx.paths.root, HOST_LOAD_FILE)), false,
    '激活前不得有 host-load.json（否则无法证明是本次激活写的）')

  const act = activate(t, fx)
  t.after(() => act.dispose())
  assert.equal(act.thrown, null, '未配置仓库时 apply() 也不得抛错')

  const file = path.join(fx.paths.root, HOST_LOAD_FILE)
  assert.equal(existsSync(file), true, `激活必须写下身份戳：${file}`)
  assert.ok(isUnder(file, fx.root), '身份戳必须落在夹具的 dots 根内')

  const raw = readFileSync(file, 'utf8')
  assert.equal(raw.trimStart().startsWith('{'), true, 'host-load.json 必须是 JSON 对象文本')
  assert.equal(raw.trimEnd().endsWith('}'), true, 'host-load.json 必须是单个 JSON 对象（不是数组/多行拼接）')
  const stamp = JSON.parse(raw)

  // 恰好五个键：多一个就是契约外的事实，少一个就读不出「加载了哪个构建 / 哪个进程」。
  assert.deepEqual(Object.keys(stamp).sort(),
    ['distBuiltAt', 'loadedAt', 'pid', 'pluginVersion', 'syncIntervalMs'],
    `host-load.json 必须恰好这五个键，实际 ${JSON.stringify(Object.keys(stamp))}`)

  // pid：只有它与你正在看的宿主对得上，distBuiltAt 才代表「那个进程加载的构建」。
  // 没有它就是评审 P2-1 指出的反向风险——另一个进程覆盖写之后，读者会把新进程的 fresh 戳
  // 当成「我正在看的这个进程是新构建」。
  assert.equal(typeof stamp.pid, 'number', `pid 必须是数字，实际 ${typeof stamp.pid}`)
  assert.equal(Number.isInteger(stamp.pid) && stamp.pid > 0, true, `pid 必须是正整数，实际 ${stamp.pid}`)
  assert.equal(stamp.pid, process.pid, `pid 必须指向**写这份戳的进程**（本测试进程），实际 ${stamp.pid} ≠ ${process.pid}`)

  assert.equal(typeof stamp.loadedAt, 'string')
  assert.ok(Number.isFinite(Date.parse(stamp.loadedAt)), `loadedAt 必须可解析，实际 ${stamp.loadedAt}`)

  // pluginVersion：与磁盘上的 package.json 版本逐字相等。**它只是附加身份**——版本长期是
  // `1.0.0`（`git show 7d193f8:packages/dsh-dots/package.json` 也是它），没有任何批次升过，
  // 所以「版本没变 ⇒ 不是旧构建」这个方向是错的；判新旧只能用 `distBuiltAt`。
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'))
  assert.equal(stamp.pluginVersion, pkg.version,
    `pluginVersion 必须等于 package.json.version，实际 ${stamp.pluginVersion} ≠ ${pkg.version}`)

  assert.equal(stamp.syncIntervalMs, SYNC_INTERVAL_MS, 'syncIntervalMs 必须等于本构建声明的节拍')

  // distBuiltAt：测试时从磁盘现读 dist/index.js 的 mtime（ISO 形状与 Date.toISOString() 一致）。
  const distMtimeIso = statSync(DIST_ENTRY).mtime.toISOString()
  assert.equal(stamp.distBuiltAt, distMtimeIso,
    `distBuiltAt 必须等于磁盘上 dist/index.js 的 mtime，实际 ${stamp.distBuiltAt} ≠ ${distMtimeIso}`)

  // 它是「激活」事实，不是「同步结果」：未配置仓库 ⇒ 没有任何同步发生，`lastSyncAt` 仍是空。
  assert.equal(readLastSyncAt(fx.home), null, '未配置仓库时不得产生任何同步结果（lastSyncAt 必须仍为空）')

  act.dispose()
})

// ================================================================ AFP-04

test('AFP-04 卸载 effect 必须停掉已排班的定时器：clearInterval 收到同一个句柄', async (t) => {
  const fx = await makeConfiguredFixture(t, 'afp04')
  // AFP-04 故意在**激活刚返回**时就卸载（首跑可能还在飞）：定时器是同步排出的，
  // 所以这不影响可断言性，同时覆盖了"激活/卸载紧邻"的最坏时序。
  const act = activate(t, fx)
  t.after(() => act.dispose())
  assert.equal(act.thrown, null, 'apply() 不得抛错')

  const tick = scheduledTick(act)
  assert.notEqual(tick, undefined, '必须先把 5 分钟定时器排出来，否则"停掉它"无从谈起')
  assert.equal(act.clearCalls.length, 0, '卸载之前绝不允许有 clearInterval 调用（排班必须是真的在跑）')

  // 真正卸载：按宿主顺序（后注册先卸载）跑完所有 ctx.effect 的 cleanups。
  act.dispose()

  const cleared = act.clearCalls.filter((handle) => handle === tick.handle)
  assert.equal(cleared.length, 1,
    `卸载必须用**同一个句柄**调用一次 clearInterval，实际收到该句柄 ${cleared.length} 次（全部清理调用=${act.clearCalls.length}）`)
  assert.equal(act.clearCalls.length, 1, `卸载只应清掉这一个定时器，实际 clearInterval 调用 ${act.clearCalls.length} 次`)

  // 卸载不是空转：收集到的 cleanups 里确实有那个"dispose rpc service + askpass temp sweep"出口
  // （v2 定时器的释放就挂在它里面），并且句柄已经从定时器表里消失。
  assert.ok(act.labels.includes('dsh-dots: dispose rpc service + askpass temp sweep'),
    `卸载出口必须被注册过，实际 labels=${JSON.stringify(act.labels)}`)
  assert.equal(act.cleanups.some((cleanup) => typeof cleanup === 'function'), true,
    '必须真的收集到可执行的 cleanup（否则"卸载"是空转）')
})
