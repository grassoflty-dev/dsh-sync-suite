/**
 * b33 / mod-plugin-v2-trigger-stamp：v2 **触发**与**落戳**的契约（TGR-01…TGR-11）。
 *
 * 背景（既定事实，不在本文件重推）：插件没有周期触发；`start()` 在 outbox 为空时早退、
 * 一个周期都不跑（bootstrap.ts:324-333）；`shouldMarkSynced()` 要求 attempts>0，所以纯拉取
 * 周期永远不落戳；落戳时钟是构造时抓到的那个 Date（bootstrap.ts:192）。
 *
 * 本文件的被测对象（前置：packages/dsh-dots 下 `node scripts/build.mjs`）：
 *   dist/sync/bootstrap.js → V2SyncRuntime.pull / startPeriodic / dispose / periodicActive /
 *                            intervalMs、isConvergedCycle、stampIfConverged、SYNC_INTERVAL_MS
 *   dist/sync/cycle.js     → 真实周期（TGR-01/02 跑真 git，不塞 FakeGit）
 *
 * 两条判据必须**互相独立**且各自 fail-closed：
 *   · 写判据 `shouldMarkSynced`：attempts>0（至少一次真实 push）——语义一字不改；
 *   · 收敛判据 `isConvergedCycle`：ok && code==='ok' && days/writtenPaths/outbox 均为数组
 *     且 attempts 是有限数（attempts 可以为 0：纯拉取也是收敛）。
 *
 * 硬约束：夹具全部落在本包 `.tmp/` 下（mkdtemp）；只用真实本地裸仓库，无网络；
 * 绝不触碰真实 `~/.dsh`（homeDir + DSH_DOTS_REPO_ROOT 全部指向夹具根）；
 * 子进程 git 一律 `GIT_TERMINAL_PROMPT=0` + 固定 GIT_AUTHOR/COMMITTER 身份；
 * 不改产品源码、不构建 dist、不在项目仓库执行任何 git 写命令。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  SYNC_INTERVAL_MS,
  V2SyncRuntime,
  isConvergedCycle,
  shouldMarkSynced,
  stampIfConverged,
  stampIfSynced,
  withCycleLock,
} from '../dist/sync/bootstrap.js'
import { NodeOutboxPort } from '../dist/sync/outbox.js'
import { CHAT_EXPORT_REPO_MISSING_LINE } from '../dist/sync/cycle.js'
import { SyncError } from '../dist/engine/errors.js'
import { SHARED_REPO_DIR_NAME } from '../dist/sync/repoPath.js'
import { statePaths } from '../dist/engine/paths.js'
import { LocalStateStore, SettingsStore, defaultSettings } from '../dist/engine/settings.js'
import {
  FRESH_SCHEMA_TEXT,
  buildRecordsText,
  canonicalRecordLine,
  parseTimelineDay,
} from '../dist/timeline/index.js'
import { SCHEMA_MARKER_PATH, timelineRecordsPath } from '../dist/timeline/paths.js'
import { V2ScheduleBridge, newTimelineRecord } from '../dist/schedule/v2Bridge.js'

// ---------------------------------------------------------------- 常量

const TMP_BASE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.tmp')
const DAY = '2026-12-02'
const REC_ID = 'b33-tablet-1'
const REC_TS = `${DAY}T09:00:00+08:00`
const NOW = new Date('2026-12-02T06:05:00.000Z')
const STAMP_ISO = NOW.toISOString() // 与 v1 markSynced() 同一 Date.toISOString() 形状
const OLD_ISO = '2026-11-01T00:00:00.000Z'

/** 子进程 git 的固定环境：禁交互提示 + 固定身份（不读用户全局 git 配置里的身份/提示）。 */
const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'b33',
  GIT_AUTHOR_EMAIL: 'b33@localhost',
  GIT_COMMITTER_NAME: 'b33',
  GIT_COMMITTER_EMAIL: 'b33@localhost',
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

async function readIso(home) {
  return new LocalStateStore(statePaths(home)).readLastSyncAt()
}

/** 夹具根必须在本包 .tmp/ 下，且 DSH_DOTS_REPO_ROOT/env 只在测试期间指向它。 */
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

// ---------------------------------------------------------------- 夹具（真裸远端 + 真 clone）

/** 真实裸远端 + 一个只含规范 schema 标记的种子提交（照搬既有夹具拓扑，不另造第二套）。 */
async function makeTopology(t, label) {
  await mkdir(TMP_BASE, { recursive: true })
  const root = await mkdtemp(path.join(TMP_BASE, `${label}-`))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  assert.ok(isUnder(root, TMP_BASE), `夹具根必须落在 ${TMP_BASE} 下：${root}`)

  const bare = path.join(root, 'remote.git')
  assert.ok(isUnder(bare, root))
  git(root, ['init', '--bare', '--initial-branch=main', bare])

  const seed = path.join(root, 'seed')
  git(root, ['clone', '--quiet', bare, seed])
  git(seed, ['config', 'core.autocrlf', 'false'])
  git(seed, ['config', 'core.safecrlf', 'false'])
  await mkdir(path.join(seed, 'timeline'), { recursive: true })
  await writeFile(path.join(seed, repoPathOf(SCHEMA_MARKER_PATH)), FRESH_SCHEMA_TEXT)
  git(seed, ['add', '--', SCHEMA_MARKER_PATH])
  git(seed, ['commit', '--quiet', '-m', 'seed v2 schema'])
  git(seed, ['push', '--quiet', 'origin', 'main'])
  return { root, bare, seedSha: git(seed, ['rev-parse', 'HEAD']) }
}

/**
 * 一个 fixture = 自己的 temp home（state/outbox）+ 自己的工作根（repoDir 的父）+
 * 指向裸远端的**真工作副本** + 一个已装配好 settings / outbox / 旧 lastSyncAt 的运行时。
 */
async function makeRuntime(t, label, options = {}) {
  const top = await makeTopology(t, label)
  const home = path.join(top.root, 'home')
  const rootOverride = path.join(top.root, 'work-root')
  const repoDir = path.join(rootOverride, SHARED_REPO_DIR_NAME)
  useRepoRootEnv(t, rootOverride)

  const paths = statePaths(home)
  const settings = {
    ...defaultSettings(),
    repoUrl: top.bare,
    platform: 'custom',
    authMode: 'https',
    username: '',
    deviceId: 'pc-a',
  }
  new SettingsStore(paths, { allowLocalRepo: true }).writeSettings(settings)
  // outbox 显式 `[]`：本批要点就是「空 outbox 也要跑周期」。
  await new NodeOutboxPort({ stateRoot: paths.root, repoUrl: top.bare }).save([])
  new LocalStateStore(paths).writeLastSyncAt(OLD_ISO)

  // 真工作副本先就位（pull 只做 fetch + 快进，不负责首次 clone）。
  await mkdir(rootOverride, { recursive: true })
  git(top.root, ['clone', '--quiet', top.bare, repoDir])
  git(repoDir, ['config', 'core.autocrlf', 'false'])
  git(repoDir, ['config', 'core.safecrlf', 'false'])
  assert.equal(git(repoDir, ['rev-parse', 'HEAD']), git(repoDir, ['rev-parse', 'refs/remotes/origin/main']))

  const runtime = new V2SyncRuntime({
    homeDir: home, appFilesDir: '', allowLocalRepo: true, ...options,
  })
  assert.equal(runtime.repoDir, repoDir, '运行时必须解析到夹具里的工作副本')
  assert.ok(isUnder(runtime.repoDir, top.root))
  assert.ok(isUnder(paths.root, top.root))

  return { ...top, home, paths, repoDir, runtime, settings }
}

// ---------------------------------------------------------------- 周期结果夹具

/** 收敛周期（ok/code/数组齐全、attempts 为 0）：纯拉取也能收敛，这是本批的核心。 */
function convergedCycle(overrides = {}) {
  return {
    ok: true, code: 'ok', message: '已同步', days: [], applied: 0, dropped: 0,
    failed: 0, pending: 0, attempts: 0, conflicts: 0, writtenPaths: [], outbox: [],
    ...overrides,
  }
}

// ================================================================ TGR-01

test('TGR-01 pull() 在 outbox 为空时也跑一个周期并落戳（旧 start() 会早退，一周期都不跑）', async (t) => {
  const fx = await makeRuntime(t, 'tgr01', { now: NOW })
  assert.deepEqual(await fx.runtime.outbox.load(), [], 'fixture 的 outbox 必须是空的')

  const status = await fx.runtime.pull()
  assert.equal(status.ok, true, `pull() 必须在空 outbox 下成功：${status.code} ${status.message}`)
  assert.notEqual(status.cycle, undefined, 'pull() 必须真的跑了一个周期（status.cycle）')
  assert.equal(status.cycle.ok, true, status.cycle.message)
  assert.equal(status.cycle.code, 'ok')
  // 纯拉取没有任何推送：attempts===0 也必须被当成收敛（写判据在这里是 false）。
  assert.equal(status.cycle.attempts, 0)
  assert.equal(await readIso(fx.home), STAMP_ISO, '收敛的拉取周期必须落戳')
  assert.equal(fx.runtime.syncedStampCount, 1, '一个收敛周期恰好一戳')
})

// ================================================================ TGR-02

test('TGR-02 平板独有的提交被 pull() 拉下来并落戳：文件出现、HEAD 对齐 origin/main', async (t) => {
  const fx = await makeRuntime(t, 'tgr02', { now: NOW })
  const localFile = path.join(fx.repoDir, repoPathOf(timelineRecordsPath(DAY)))
  assert.equal(existsSync(localFile), false, '拉取前本地 clone 不得有平板提交的文件')

  // 平板 = 第二个真 clone：写一天规范日文件，提交并推到真裸远端。
  const tablet = path.join(fx.root, 'tablet')
  git(fx.root, ['clone', '--quiet', fx.bare, tablet])
  git(tablet, ['config', 'core.autocrlf', 'false'])
  const record = newTimelineRecord(REC_ID, REC_TS, {
    title: '平板新增', body: '只在平板上写入', author: 'tablet',
  })
  const dayText = buildRecordsText(DAY, [record])
  assert.notEqual(dayText, '', '规范日文件必须可构造')
  assert.ok(dayText.includes(canonicalRecordLine(record)), '日文件里必须含这条规范记录行')
  await mkdir(path.join(tablet, 'timeline', DAY), { recursive: true })
  await writeFile(path.join(tablet, repoPathOf(timelineRecordsPath(DAY))), dayText, 'utf8')
  git(tablet, ['add', '--', timelineRecordsPath(DAY)])
  git(tablet, ['commit', '--quiet', '-m', 'tablet: add record'])
  git(tablet, ['push', '--quiet', 'origin', 'main'])

  const status = await fx.runtime.pull()
  assert.equal(status.ok, true, `pull() 必须成功：${status.code} ${status.message}`)
  assert.notEqual(status.cycle, undefined)
  assert.equal(status.cycle.ok, true, status.cycle.message)

  assert.equal(existsSync(localFile), true, 'pull() 之后平板提交的文件必须出现在本地工作副本')
  const parsed = parseTimelineDay(readFileSync(localFile, 'utf8'), DAY)
  assert.equal(parsed.errors.length, 0, JSON.stringify(parsed.errors))
  assert.ok(parsed.day.allRecords.some((item) => item.id === REC_ID), '本地文件必须含同一条记录 id')
  assert.equal(
    git(fx.repoDir, ['rev-parse', 'HEAD']),
    git(fx.repoDir, ['rev-parse', 'refs/remotes/origin/main']),
    'pull() 之后本地 HEAD 必须等于 origin/main',
  )
  assert.equal(await readIso(fx.home), STAMP_ISO, '拉取到新提交的收敛周期必须落戳')
  assert.equal(fx.runtime.syncedStampCount, 1)
})

// ================================================================ TGR-03

test('TGR-03 start() 语义不变：空 outbox 仍早退、code ok、无 cycle、不落戳', async (t) => {
  const fx = await makeRuntime(t, 'tgr03', { now: NOW })
  const status = await fx.runtime.start()

  assert.equal(status.ok, true)
  assert.equal(status.code, 'ok')
  assert.equal(status.message, '迁移门禁通过，暂无待同步意图')
  assert.equal(status.cycle, undefined, 'start() 在空 outbox 下绝不跑周期')
  assert.equal(fx.runtime.syncedStampCount, 0, 'start() 的早退不得落戳')
  assert.equal(await readIso(fx.home), OLD_ISO, 'lastSyncAt 停在旧值')
})

// ================================================================ TGR-04

test('TGR-04 startPeriodic：周期化的收敛周期每 tick 恰好一戳、互不重叠、dispose 后停摆', async (t) => {
  // 周期执行器：记录并发峰值（前 3 个周期故意慢于 intervalMs，没有互斥就会重叠）。
  let cycles = 0
  let running = 0
  let maxRunning = 0
  const cycleRunner = async () => {
    running += 1
    cycles += 1
    maxRunning = Math.max(maxRunning, running)
    try {
      if (cycles <= 3) await sleep(30)
      return convergedCycle()
    } finally {
      running -= 1
    }
  }
  const fx = await makeRuntime(t, 'tgr04', { cycleRunner, intervalMs: 20 })
  assert.ok(Number.isFinite(SYNC_INTERVAL_MS) && SYNC_INTERVAL_MS > 0, 'SYNC_INTERVAL_MS 必须是有限正数毫秒')

  await fx.runtime.startPeriodic(20)
  await sleep(150)
  assert.equal(fx.runtime.periodicActive, true, '运行期间 periodicActive 必须为 true')
  assert.ok(cycles >= 2, `150 ms 内至少要跑 2 个周期，实际 ${cycles}`)
  assert.equal(maxRunning, 1, '周期绝不允许重叠执行')

  // 等已启动的周期跑完（仍在跑就继续等），让「周期数 / 戳数」在静止点上可比。
  const deadline = Date.now() + 2000
  while (running > 0 && Date.now() < deadline) await sleep(5)
  assert.equal(fx.runtime.syncedStampCount, cycles, '每个收敛周期必须恰好落一戳（不重不漏）')

  await fx.runtime.dispose()
  assert.equal(fx.runtime.periodicActive, false, 'dispose() 之后周期必须停摆')
  /*
   * dispose 之前可能刚好有一个 tick 已经进入 pull()：它此刻还在周期前的准备阶段
   * （读写 settings / outbox / 工作根），既没进到周期体（所以 running 仍是 0），也还没落戳。
   * 定时器已经清掉 ⇒ 这类在途拉取最多一个；给它一个宽限期跑完，再取「停摆基准」，
   * 否则会把在途周期误判成「dispose 之后又启动了一个」。
   */
  await sleep(250)
  const stopped = cycles
  const stoppedStamps = fx.runtime.syncedStampCount
  await sleep(80)
  assert.equal(cycles, stopped, 'dispose() 之后不得再启动新周期')
  assert.equal(fx.runtime.syncedStampCount, stoppedStamps, 'dispose() 之后戳数不得再增长')
})

// ================================================================ TGR-05

test('TGR-05 失败与畸形周期一律不落戳：typed 失败原样返回，undefined / {ok:true} fail-closed', async (t) => {
  const failure = { ok: false, code: 'E_PULL_FAILED', message: '拉取远端失败：网络不可达' }
  const failed = await makeRuntime(t, 'tgr05-fail', { now: NOW, cycleRunner: async () => failure })

  const status = await failed.runtime.pull()
  assert.equal(status.ok, false, '失败的拉取周期绝不得报告成功')
  assert.equal(status.code, 'E_PULL_FAILED', 'typed 代码必须原样带出')
  assert.equal(await readIso(failed.home), OLD_ISO, '失败路径零落戳：lastSyncAt 一字不动')
  assert.equal(failed.runtime.syncedStampCount, 0)

  // 畸形结果（undefined / 缺 days+writtenPaths+outbox 的 {ok:true}）：抛出可以，落戳不行。
  let malformed = undefined
  const broken = await makeRuntime(t, 'tgr05-malformed', {
    now: NOW, cycleRunner: async () => malformed,
  })
  for (const value of [undefined, { ok: true }]) {
    malformed = value
    try {
      await broken.runtime.pull()
    } catch {
      /* fail-closed：抛异常是允许的，被当成收敛/成功则不允许 */
    }
    assert.equal(broken.runtime.syncedStampCount, 0, `畸形结果不得落戳：${JSON.stringify(value)}`)
    assert.equal(await readIso(broken.home), OLD_ISO, `畸形结果不得改 lastSyncAt：${JSON.stringify(value)}`)
  }
})

// ================================================================ TGR-06

test('TGR-06 落戳时钟是活时钟（不是构造时刻）：无 now 注入时两次 pull() 的 lastSyncAt 必须严格前进', async (t) => {
  // 关键：构造选项里**没有** now ⇒ 落戳不能用构造时抓到的那个 Date。
  const fx = await makeRuntime(t, 'tgr06', { cycleRunner: async () => convergedCycle() })

  const first = await fx.runtime.pull()
  assert.equal(first.ok, true)
  const firstIso = await readIso(fx.home)
  assert.notEqual(firstIso, null, '第一个收敛周期必须落戳')
  assert.notEqual(firstIso, OLD_ISO, '戳必须真的被写新')
  assert.ok(Number.isFinite(Date.parse(firstIso)))

  await sleep(10)
  const second = await fx.runtime.pull()
  assert.equal(second.ok, true)
  const secondIso = await readIso(fx.home)
  assert.ok(Number.isFinite(Date.parse(secondIso)))
  assert.ok(
    Date.parse(secondIso) > Date.parse(firstIso),
    `第二次落戳必须严格更晚（活时钟），实际 ${firstIso} → ${secondIso}`,
  )
  assert.equal(fx.runtime.syncedStampCount, 2)
})

// ================================================================ TGR-07

test('TGR-07 两条判据互相独立且各自 fail-closed：写判据拒收、收敛判据接收', () => {
  const convergedNoop = convergedCycle()
  // 同一个对象：写判据（attempts>0）说「没同步」，拉取判据说「已收敛」。
  assert.equal(shouldMarkSynced(convergedNoop), false, 'attempts===0 的纯拉取周期不得走写判据')
  assert.equal(isConvergedCycle(convergedNoop), true, 'attempts===0 的纯拉取周期必须算收敛')

  const convergedMarks = []
  const writeMarks = []
  assert.equal(stampIfConverged(convergedNoop, (value) => convergedMarks.push(value)), true)
  assert.equal(convergedMarks.length, 1, '收敛判据为真时恰好落一戳')
  assert.equal(convergedMarks[0], convergedNoop)
  assert.equal(stampIfSynced(convergedNoop, (value) => writeMarks.push(value)), false)
  assert.equal(writeMarks.length, 0, '写判据仍然拒绝纯拉取周期，两条判据不得互相顶替')

  const malformed = [
    null, undefined, [], {},
    { ok: true }, { ok: true, code: 'ok' },
    { ok: true, code: 'ok', days: [], writtenPaths: [], outbox: [], attempts: '1' },
    { ok: false, code: 'E_PULL_FAILED', days: [], writtenPaths: [], outbox: [], attempts: 0 },
    convergedCycle({ outbox: 'not-an-array' }),
  ]
  for (const value of malformed) {
    assert.equal(isConvergedCycle(value), false, `不得判成收敛：${JSON.stringify(value)}`)
  }
  const throwing = new Proxy({}, { get() { throw new Error('getter boom') } })
  assert.equal(isConvergedCycle(throwing), false, '抛异常的 Proxy 必须 fail-closed 返回 false')
})

// ================================================================ TGR-08（评审 P1-1）

test('TGR-08 withCycleLock：严格串行、并发峰值恒为 1、前一个失败不毒化链条', async () => {
  const order = []
  let active = 0
  let maxActive = 0
  const task = (id, ms) => async () => {
    active += 1
    maxActive = Math.max(maxActive, active)
    order.push(`start-${id}`)
    await sleep(ms)
    order.push(`end-${id}`)
    active -= 1
    return id
  }
  const results = await Promise.all([
    withCycleLock(task('a', 30)),
    withCycleLock(task('b', 5)),
    withCycleLock(task('c', 5)),
  ])
  assert.deepEqual(results, ['a', 'b', 'c'], '各自拿到自己的结果')
  assert.equal(maxActive, 1, '同一时刻只允许一个周期（进程级闸）')
  assert.deepEqual(order, ['start-a', 'end-a', 'start-b', 'end-b', 'start-c', 'end-c'],
    '严格按调用顺序串行，不重叠')

  await assert.rejects(withCycleLock(async () => { throw new Error('boom') }), /boom/)
  assert.equal(await withCycleLock(async () => 'after'), 'after',
    '前一个任务抛错不得毒化链条（下一个照跑）')
})

// ================================================================ TGR-09（评审 P1-1）

test('TGR-09 工具写入与后台周期共用同一把锁：pull() 在跑时 timeline_add 的写路径必须等锁', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const fx = await makeRuntime(t, 'tgr09', {
    now: NOW,
    cycleRunner: async () => { await gate; return convergedCycle() },
  })

  const pullPromise = fx.runtime.pull() // 周期体拿到锁后阻塞在 gate 上
  await sleep(20)

  const gitCalls = []
  const bridge = new V2ScheduleBridge({
    ports: {
      repoDir: fx.runtime.repoDir,
      // 只读门禁需要的两个端口：schema 文本 + 分支名（分支故意不是 main ⇒ 走到门禁就 typed 拒绝）。
      fs: { read: async (rel) => (rel === SCHEMA_MARKER_PATH ? FRESH_SCHEMA_TEXT : null) },
      git: { branchName: async () => { gitCalls.push('branchName'); return 'dev' } },
      outbox: { load: async () => [], save: async () => {} },
    },
    deviceId: 'pc-a',
    now: () => NOW,
    paths: statePaths(fx.home),
  })

  let addError = null
  const addPromise = bridge.add('pc-a', DAY, { title: 'written during a background pull' })
    .catch((error) => { addError = error })
  await sleep(40)
  assert.deepEqual(gitCalls, [], '锁被后台周期持有时，add() 不得开始它的 git 阶段')

  release()
  const status = await pullPromise
  await addPromise
  assert.equal(status.ok, true)
  assert.deepEqual(gitCalls, ['branchName'], '锁释放后 add() 继续，并只走到分支门禁')
  assert.equal(addError === null ? '' : addError.code, 'E_BRANCH_MISMATCH',
    'add() 自己的 typed 结果不被闸改写')
})

// ================================================================ TGR-10（评审 P2-1）

test('TGR-10 pull() 失败时不得把「未配置」那条 chat 行漏到面板（仓库是配置过的）', async (t) => {
  const fx = await makeRuntime(t, 'tgr10', {
    now: NOW,
    cycleRunner: async () => { throw new SyncError('E_IO', '读 outbox 失败') },
  })
  const status = await fx.runtime.pull()
  assert.equal(status.ok, false)
  assert.equal(status.code, 'E_IO', 'typed 码原样带出')
  assert.equal(status.chatExportLine, '',
    '配置过的仓库上，失败分支绝不能带「未配置同步仓库，自动发布暂停」')
  assert.notEqual(status.chatExportLine, CHAT_EXPORT_REPO_MISSING_LINE)
  assert.equal(fx.runtime.syncedStampCount, 0)
})

// ================================================================ TGR-11（评审 P2-2）

test('TGR-11 收敛判据只认有限 attempts：NaN / Infinity / -Infinity 一律拒收，0 仍算收敛', () => {
  const base = convergedCycle()
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.equal(isConvergedCycle({ ...base, attempts: value }), false,
      `非有限 attempts 不得判成收敛：${String(value)}`)
  }
  assert.equal(isConvergedCycle({ ...base, attempts: 0 }), true, 'attempts===0 的纯拉取仍是收敛')
  assert.equal(isConvergedCycle({ ...base, attempts: 3 }), true, '有限正整数仍是收敛')
})
