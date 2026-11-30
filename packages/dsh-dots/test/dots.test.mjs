/**
 * `dsh_dots`（手机端 DSH-dots 快照）测试：共享 v2 时间线的跨天聚合 + 只填可证字段的 DSH 状态。
 *
 * 用临时目录伪造 `timeline/<date>/records.json`（不需要 git），
 * 工具层那一组再用真实临时仓库（bare + 工作副本，`allowLocalRepo`）走一遍设置 → 工具 → 仓库。
 *
 * 覆盖验收项：
 *   - 单日数据 → totals/days 正确（dateKey 倒序）；
 *   - days 夹取：0 → 1、200 → 90、缺省 7（实数据窗口）；
 *   - 坏行跳过且不崩，计入 totals.skipped（带行号定位，不静默）；
 *   - topTitles 未完成优先 + 按 ts 倒序 + 去重 + 最多 3 条；
 *   - DSH 状态取不到时 reachable:false + detail 可读，且不编造会话字段/版本；
 *   - 文件系统异常 → E_DOTS_IO；没有仓库 → 空数组、不报错。
 *
 * b31（R10）：v1 `devices/<id>/schedules/*.jsonl` 的跨设备聚合（`aggregateDots` /
 * `collectDotsSnapshot` / `dotsSnapshotFromBridge`）已随 v1 读写栈删除；
 * 原来跑在它们上面的三条不变式（窗口夹取、坏行不静默、E_DOTS_IO）改由**活**的
 * `aggregateDotsV2` / `collectDotsSnapshotV2` 承担，断言逐条保留。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { statePaths } from '../dist/engine/paths.js'
import { defaultSettings, SettingsStore } from '../dist/engine/settings.js'
import { buildRecordsText, canonicalRecordLine, FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'
import { NodeTimelineFs } from '../dist/timeline/write.js'
import { GitRepoV2Port } from '../dist/sync/gitPort.js'
import { NodeOutboxPort } from '../dist/sync/outbox.js'
import { registerScheduleTools } from '../dist/schedule/tools.js'
import {
  DOTS_DEFAULT_DAYS,
  DOTS_MAX_DAYS,
  DOTS_MIN_DAYS,
  aggregateDotsV2,
  buildDshStatus,
  clampDays,
  collectDotsSnapshotV2,
  digestDay,
  emptyDotsSnapshot,
  recentDateKeys,
} from '../dist/schedule/dots.js'

const exec = promisify(execFile)
const IDENTITY = ['-c', 'user.name=dsh-test', '-c', 'user.email=test@localhost']
const DATE = '2026-11-15'
const NOW_ISO = '2026-11-15T21:45:27+08:00'
const NOW = () => new Date(NOW_ISO)

/* -------------------------------------------------------------------------- */
/* 夹具                                                                        */
/* -------------------------------------------------------------------------- */

async function tempDir(t, prefix = 'gcs-dots-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return dir
}

/** 一条契约记录；`overrides` 覆盖字段。 */
function record(overrides) {
  return {
    id: 'r-1',
    ts: `${DATE}T09:00:00+08:00`,
    title: '默认标题',
    body: '',
    author: '我',
    done: false,
    ai_processed: false,
    ...overrides,
  }
}

/** v2 只读端口：真实文件系统 + 共享工作副本目录（`aggregateDotsV2` / `collectDotsSnapshotV2` 的入参）。 */
function v2Ports(repoDir) {
  return { repoDir, fs: new NodeTimelineFs(repoDir) }
}

/** v2 日文件：`timeline/<date>/records.json`，字节由共享序列化器产出（不是测试自造 JSONL）。 */
async function writeV2Day(repoDir, dateKey, records) {
  const dir = path.join(repoDir, 'timeline', dateKey)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'records.json'), buildRecordsText(dateKey, records), 'utf8')
}

/** `YYYY-MM-DD`（本地日历；独立于被测实现重算，避免自证）。 */
function dateKeyOf(date) {
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

async function git(cwd, args) {
  const { stdout } = await exec('git', [...IDENTITY, ...args], { cwd, maxBuffer: 16 * 1024 * 1024 })
  return stdout
}

/**
 * 真仓库：bare 远端 + 一份 v2 seed 提交（两天数据，共享 timeline/**，无设备命名空间）。
 * `done` 故意与 closed_at 相反：证明 dsh_dots 的未完成判定只看 closed_at。
 */
function v2rec(overrides) {
  return {
    id: 'r', ts: `${DATE}T09:00:00+08:00`, title: '标题', body: '', author: '我', done: false,
    media: [], ai_processed: false, opened_at: `${DATE}T09:00:00+08:00`, ...overrides,
  }
}

async function setupRepo(t) {
  const root = await tempDir(t, 'gcs-dots-git-')
  const bare = path.join(root, 'remote.git')
  await git(root, ['init', '--bare', '-b', 'main', bare])
  const seed = path.join(root, 'seed')
  await git(root, ['clone', '--quiet', bare, seed])
  await mkdir(path.join(seed, 'timeline'), { recursive: true })
  await writeFile(path.join(seed, 'timeline', 'schema.json'), FRESH_SCHEMA_TEXT, 'utf8')
  await writeV2Day(seed, DATE, [
    // done:true 但没有 closed_at → v2 未完成
    v2rec({ id: 'pc-1', ts: `${DATE}T09:00:00+08:00`, title: 'PC 未完成', done: true }),
    // done:false 但有 closed_at → v2 已完成
    v2rec({ id: 'pc-2', ts: `${DATE}T10:00:00+08:00`, title: 'PC 已完成', done: false, closed_at: `${DATE}T10:30:00+08:00` }),
    v2rec({ id: 'pad-1', ts: `${DATE}T08:00:00+08:00`, title: '平板未完成', done: true }),
  ])
  await writeV2Day(seed, '2026-11-14', [
    v2rec({ id: 'pad-2', ts: '2026-11-14T20:00:00+08:00', title: '平板昨天的已完成', done: false, closed_at: '2026-11-14T20:30:00+08:00' }),
  ])
  await git(seed, ['add', '-A'])
  await git(seed, ['commit', '--quiet', '-m', 'seed: v2 dots fixtures'])
  await git(seed, ['push', '--quiet', 'origin', 'HEAD:main'])
  const workDir = path.join(root, 'work-v2')
  await git(root, ['clone', '--quiet', bare, workDir])
  return { root, bare, workDir }
}

/** 递归检查：每个 object 节点必须显式声明 additionalProperties（宿主注册时的硬要求）。 */
function assertSealedObjects(node, label) {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) assertSealedObjects(item, label)
    return
  }
  if (node.type === 'object') {
    assert.equal(typeof node.additionalProperties, 'boolean', `${label}: object 节点必须声明 additionalProperties`)
  }
  if (node.properties !== undefined) {
    for (const child of Object.values(node.properties)) assertSealedObjects(child, label)
  }
  if (node.items !== undefined) assertSealedObjects(node.items, label)
}

/** 用临时 home 造工具注册表；返回已注册的工具与 ctx。 */
function registerTools(paths, ownDeviceId, ports) {
  const store = new SettingsStore(paths, { allowLocalRepo: true })
  const settings = defaultSettings()
  store.writeSettings({ ...settings, repoUrl: '', deviceId: ownDeviceId })
  const registered = []
  const ctx = {
    tools: {
      register(definition) {
        registered.push(definition)
        return () => undefined
      },
    },
    effects: [],
    effect(effect, label) {
      this.effects.push(label)
      effect()
    },
  }
  const options = { paths, allowLocalRepo: true, now: NOW, ...(ports !== undefined ? { v2Ports: ports } : {}) }
  const names = registerScheduleTools(ctx, options)
  return { registered, ctx, names, store }
}

/* -------------------------------------------------------------------------- */
/* 聚合                                                                        */
/* -------------------------------------------------------------------------- */

test('days 夹取：0→1、200→90、缺省 7；窗口只取最近 N 天（跨月正确）', async (t) => {
  // 纯函数：边界与非法输入
  assert.equal(clampDays(0), DOTS_MIN_DAYS)
  assert.equal(clampDays(-5), DOTS_MIN_DAYS)
  assert.equal(clampDays(200), DOTS_MAX_DAYS)
  assert.equal(clampDays(undefined), DOTS_DEFAULT_DAYS)
  assert.equal(clampDays(null), DOTS_DEFAULT_DAYS)
  assert.equal(clampDays('abc'), DOTS_DEFAULT_DAYS)
  assert.equal(clampDays('30'), 30, '字符串数字不报错')
  assert.equal(clampDays(7.9), 7, '小数截断')
  assert.equal(clampDays(1), 1)
  assert.equal(clampDays(90), 90)
  assert.deepEqual(recentDateKeys(NOW(), 3), ['2026-11-15', '2026-11-14', '2026-11-13'])
  assert.deepEqual(recentDateKeys(new Date('2026-12-02T12:00:00+08:00'), 3), [
    '2026-12-02',
    '2026-12-01',
    '2026-11-30',
  ])

  // 实数据（v2 共享时间线）：92 天各 1 条 → days:200 只保留 90 天（从今天往回数 89 天）
  const repo = await tempDir(t)
  for (let offset = 0; offset < 92; offset += 1) {
    const date = new Date(NOW().getFullYear(), NOW().getMonth(), NOW().getDate() - offset)
    const key = dateKeyOf(date)
    await writeV2Day(repo, key, [v2rec({ id: `day-${offset}`, ts: `${key}T09:00:00+08:00`, title: `第 ${offset} 天` })])
  }
  const capped = await aggregateDotsV2(v2Ports(repo), 'pc-a', { days: 200, now: NOW })
  assert.equal(capped.days.length, DOTS_MAX_DAYS, '200 天夹到 90 天')
  assert.equal(capped.totals.days, 90)
  assert.equal(capped.days[0].dateKey, '2026-11-15')
  const oldestKey = dateKeyOf(new Date(NOW().getFullYear(), NOW().getMonth(), NOW().getDate() - 89))
  assert.equal(capped.days[89].dateKey, oldestKey)
  assert.equal(capped.days.some((day) => day.dateKey === dateKeyOf(new Date(NOW().getFullYear(), NOW().getMonth(), NOW().getDate() - 90))), false)

  // 只取最近 1 天
  const single = await aggregateDotsV2(v2Ports(repo), 'pc-a', { days: 0, now: NOW })
  assert.equal(single.days.length, 1, '0 夹到 1 天')
  assert.equal(single.days[0].dateKey, '2026-11-15')
})

test('aggregateDotsV2：坏行跳过且不崩，计入 totals.skipped 并带行号定位', async (t) => {
  const repo = await tempDir(t)
  const good = canonicalRecordLine(v2rec({ id: 'ok-1', ts: `${DATE}T09:00:00+08:00`, title: '好行一' }))
  const good2 = canonicalRecordLine(
    v2rec({ id: 'ok-2', ts: `${DATE}T11:00:00+08:00`, title: '好行二', closed_at: `${DATE}T11:30:00+08:00` }),
  )
  // 行号是断言的一部分：第 6 行不是合法 JSON、第 7 行是缺字段的对象。
  const lines = [
    '{',
    `  "date": "${DATE}",`,
    '  "open": ["ok-1"],',
    '  "records": [',
    `  ${good},`,
    '  {oops},',
    `  ${JSON.stringify({ id: 'bad-1', ts: `${DATE}T10:00:00+08:00`, title: '缺字段' })},`,
    `  ${good2}`,
    '  ]',
    '}',
  ]
  await mkdir(path.join(repo, 'timeline', DATE), { recursive: true })
  await writeFile(path.join(repo, 'timeline', DATE, 'records.json'), `${lines.join('\n')}\n`, 'utf8')

  const aggregate = await aggregateDotsV2(v2Ports(repo), 'pc-a', { now: NOW })
  assert.equal(aggregate.days.length, 1)
  assert.equal(aggregate.days[0].total, 2, '两条好行照常统计')
  assert.equal(aggregate.days[0].open, 1)
  assert.equal(aggregate.days[0].done, 1)
  assert.equal(aggregate.totals.skipped, 2, '坏行计数不丢')
  assert.equal(aggregate.totals.records, 2)
  assert.equal(aggregate.skippedDetails.length, 2)
  assert.match(aggregate.skippedDetails[0], /timeline\/2026-11-15\/records\.json:6/)
  assert.match(aggregate.skippedDetails[0], /不是合法 JSON/)
  assert.match(aggregate.skippedDetails[1], /:7 /)
  assert.match(aggregate.skippedDetails[1], /字段校验失败/)
})

test('digestDay：topTitles 未完成优先、按 ts 倒序、去重、最多 3 条', async () => {
  // 4 条未完成 + 1 条已完成（已完成 ts 最新，但未完成必须排在前面）
  const day = digestDay(DATE, [
    record({ id: 't1', ts: `${DATE}T20:00:00+08:00`, title: '开会' }),
    record({ id: 't2', ts: `${DATE}T21:00:00+08:00`, title: '写周报' }),
    record({ id: 't3', ts: `${DATE}T22:00:00+08:00`, title: '开会' }), // 同标题去重
    record({ id: 't4', ts: `${DATE}T18:00:00+08:00`, title: '第 4 个未完成' }),
    record({ id: 't5', ts: `${DATE}T23:30:00+08:00`, title: '已完成 A', done: true }),
  ])
  assert.deepEqual(day.topTitles, ['开会', '写周报', '第 4 个未完成'])
  assert.equal(day.total, 5)
  assert.equal(day.open, 4)
  assert.equal(day.done, 1)

  // 未完成不足 3 条时用已完成补齐（两组内部各自按 ts 倒序）
  const mixed = digestDay(DATE, [
    record({ id: 'm1', ts: `${DATE}T09:00:00+08:00`, title: '唯一未完成' }),
    record({ id: 'm2', ts: `${DATE}T23:00:00+08:00`, title: '完成 1', done: true }),
    record({ id: 'm3', ts: `${DATE}T22:00:00+08:00`, title: '完成 2', done: true }),
    record({ id: 'm4', ts: `${DATE}T21:00:00+08:00`, title: '完成 3', done: true }),
  ])
  assert.deepEqual(mixed.topTitles, ['唯一未完成', '完成 1', '完成 2'])

  // 同 id 折叠：较晚 ts 的版本胜出（原 v1 `jsonl.ts` 的 foldById，b31 迁进 `dots.ts`；这一组是它的钉子）
  const dup = digestDay(DATE, [
    record({ id: 'dup', ts: `${DATE}T09:00:00+08:00`, title: '旧标题', done: true }),
    record({ id: 'dup', ts: `${DATE}T12:00:00+08:00`, title: '新标题' }),
  ])
  assert.equal(dup.total, 1, '同 id 只算一条')
  assert.equal(dup.open, 1, 'open/done 也按折叠后的集合算：较早版本的 done:true 不生效')
  assert.equal(dup.done, 0)
  assert.deepEqual(dup.topTitles, ['新标题'], 'topTitles 只留较晚版本的标题，旧标题不出现')

  assert.equal(digestDay(DATE, []), null, '空白天不进快照')
})

/* -------------------------------------------------------------------------- */
/* DSH 状态                                                                    */
/* -------------------------------------------------------------------------- */

test('DSH 状态：取不到时 reachable=false + detail 可读，不编造会话字段/版本；探针注入才出现', async (t) => {
  const repo = await tempDir(t)
  const savedVersion = process.env.DSH_VERSION
  delete process.env.DSH_VERSION
  try {
    // 默认：没有任何会话证据
    const plain = buildDshStatus()
    assert.equal(plain.reachable, false)
    assert.equal(plain.mode, 'unknown')
    assert.equal(typeof plain.detail, 'string')
    assert.ok(plain.detail.length >= 8, 'detail 必须是人能看懂的原因')
    for (const field of ['sessionCount', 'activeSessionTitle', 'busy', 'lastActivityAt', 'version']) {
      assert.equal(field in plain, false, `不许编造 ${field}`)
    }

    // 经 Git 工作副本读到：通道可证，但会话态仍未探测
    const viaGit = buildDshStatus({ gitBridge: true, version: 'unknown' })
    assert.equal(viaGit.reachable, false)
    assert.equal(viaGit.mode, 'git-bridge')
    assert.equal('version' in viaGit, false, '版本探测不出来就不写')
    assert.match(viaGit.detail, /sessions/)
    assert.equal(buildDshStatus({ gitBridge: true, version: '1.2.3' }).version, '1.2.3')

    // 快照层：空仓库也是"没有数据"，不是错误
    const snapshot = await collectDotsSnapshotV2(v2Ports(repo), 'pc-a', { now: NOW })
    assert.deepEqual(snapshot.days, [])
    assert.deepEqual(snapshot.totals, { days: 0, records: 0, open: 0, done: 0, skipped: 0 })
    assert.equal(snapshot.dsh.reachable, false)
    assert.equal(snapshot.dsh.mode, 'git-bridge')
    assert.equal(snapshot.dsh.sessionCount, undefined)

    // 有探针（将来接 sessions 服务）时才出现会话字段
    const probed = await collectDotsSnapshotV2(v2Ports(repo), 'pc-a', {
      now: NOW,
      dsh: async () => ({
        reachable: true,
        mode: 'http-remote',
        sessionCount: 3,
        activeSessionTitle: '写 DSH-dots 设计稿',
        busy: true,
        lastActivityAt: '2026-11-15T21:00:00+08:00',
        version: '4.5.6',
        detail: '来自 sessions 服务',
      }),
    })
    assert.deepEqual(probed.dsh, {
      reachable: true,
      mode: 'http-remote',
      sessionCount: 3,
      activeSessionTitle: '写 DSH-dots 设计稿',
      busy: true,
      lastActivityAt: '2026-11-15T21:00:00+08:00',
      version: '4.5.6',
      detail: '来自 sessions 服务',
    })

    // 探针给出脏值：能证实的才留，其余丢掉（不把垃圾透传给手机）
    const garbage = await collectDotsSnapshotV2(v2Ports(repo), 'pc-a', {
      now: NOW,
      dsh: () => ({ reachable: 'yes', mode: 'weird', sessionCount: -1, version: 'unknown' }),
    })
    assert.equal(garbage.dsh.reachable, false)
    assert.equal(garbage.dsh.mode, 'unknown')
    for (const field of ['sessionCount', 'version']) assert.equal(field in garbage.dsh, false)
  } finally {
    if (savedVersion === undefined) delete process.env.DSH_VERSION
    else process.env.DSH_VERSION = savedVersion
  }
})

test('emptyDotsSnapshot：没有数据时日程为空数组、DSH 说明可读（不报错）', async () => {
  const snapshot = emptyDotsSnapshot({ deviceId: 'pc-a', days: 7, now: NOW })
  assert.equal(snapshot.generatedAt, NOW_ISO)
  assert.equal(snapshot.deviceId, 'pc-a')
  assert.deepEqual(snapshot.days, [])
  assert.deepEqual(snapshot.totals, { days: 0, records: 0, open: 0, done: 0, skipped: 0 })
  assert.equal(snapshot.dsh.reachable, false)
  assert.equal(snapshot.dsh.mode, 'unknown')
  assert.match(snapshot.note, /没有可聚合的日程数据/)
  assert.match(snapshot.dsh.detail, /没有可聚合的日程数据/)
})

test('aggregateDotsV2：文件系统异常 → E_DOTS_IO（可读错误码，不吞）', async (t) => {
  const repo = await tempDir(t)
  // records.json 其实是目录而不是文件 → readFile EISDIR
  await mkdir(path.join(repo, 'timeline', DATE, 'records.json'), { recursive: true })
  await assert.rejects(
    () => aggregateDotsV2(v2Ports(repo), 'pc-a', { now: NOW }),
    (error) => {
      assert.equal(error.code, 'E_DOTS_IO', `应报 E_DOTS_IO，实际：${error.code} ${error.message}`)
      assert.match(error.message, /timeline\/2026-11-15\/records\.json/)
      return true
    },
  )

  // 另一种读失败（权限/被占用等非 ENOENT 错误）同样只能变成 E_DOTS_IO，不许吞：
  // 只有 ENOENT（"这天没有数据"）才允许降级成空。
  // 注：Windows 上 `timeline/<date>` 是普通文件时 readFile 报 ENOENT（已被当作"没有数据"），
  // 所以这里用端口注入一个非 ENOENT 的读错误来覆盖第二种形状。
  const repo2 = await tempDir(t)
  const denied = {
    repoDir: repo2,
    fs: {
      async read(rel) {
        if (rel === `timeline/${DATE}/records.json`) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        }
        return null
      },
    },
  }
  await assert.rejects(
    () => aggregateDotsV2(denied, 'pc-a', { now: NOW }),
    (error) => {
      assert.equal(error.code, 'E_DOTS_IO')
      assert.match(error.message, /2026-11-15\/records\.json/)
      return true
    },
  )
})

/* -------------------------------------------------------------------------- */
/* 工具层（真实仓库）                                                          */
/* -------------------------------------------------------------------------- */

test('工具层：dsh_dots 注册、days 夹取、共享 v2 时间线快照字段齐全（真实仓库，只读）', async (t) => {
  const { root, bare, workDir } = await setupRepo(t)
  const paths = statePaths(path.join(root, 'home'))
  const v2git = new GitRepoV2Port({
    dir: workDir, repoUrl: bare, branch: 'main', authMode: 'https', platform: 'custom', allowLocalRepo: true,
  })
  t.after(async () => { await v2git.dispose() })
  const ports = {
    repoDir: workDir, fs: new NodeTimelineFs(workDir), git: v2git,
    outbox: new NodeOutboxPort({ filePath: path.join(root, 'outbox.json') }),
  }
  const { registered, ctx, store } = registerTools(paths, 'pc-a', ports)
  assert.deepEqual(
    registered.map((tool) => tool.name),
    ['timeline_list', 'timeline_add', 'timeline_summary', 'dsh_dots'],
  )
  assert.equal(ctx.effects.length, 4, '每个工具注册都要挂在 ctx.effect 上')

  const dotsTool = registered.find((tool) => tool.name === 'dsh_dots')
  assert.equal(typeof dotsTool.execute, 'function')
  assert.equal(typeof dotsTool.output.render, 'function')
  for (const schema of [dotsTool.parameters, dotsTool.output.schema]) {
    assertSealedObjects(schema, 'dsh_dots')
  }
  assert.equal(dotsTool.parameters.properties.days.type, 'integer')
  assert.match(dotsTool.description, /共享 v2 时间线聚合/)
  assert.match(dotsTool.description, /最近 N 天/)

  const settings = store.readSettings()
  store.writeSettings({
    ...settings,
    repoUrl: bare,
    platform: 'custom',
    authMode: 'https',
    branch: 'main',
    deviceId: 'pc-a',
  })
  const headBefore = (await git(path.dirname(bare), ['--git-dir', bare, 'rev-parse', 'main'])).trim()

  const savedVersion = process.env.DSH_VERSION
  process.env.DSH_VERSION = '9.9.9-dots'
  try {
    const snapshot = await dotsTool.execute({})
    assert.equal(snapshot.generatedAt, NOW_ISO)
    assert.equal(snapshot.deviceId, 'pc-a')
    assert.deepEqual(
      snapshot.days.map((day) => day.dateKey),
      ['2026-11-15', '2026-11-14'],
      '共享时间线聚合，按 dateKey 倒序',
    )
    assert.deepEqual(snapshot.totals, { days: 2, records: 4, open: 2, done: 2, skipped: 0 })
    assert.deepEqual(snapshot.days[0].topTitles, ['PC 未完成', '平板未完成', 'PC 已完成'])
    assert.equal(snapshot.dsh.reachable, false, '没有会话证据时为 false（不编造）')
    assert.equal(snapshot.dsh.mode, 'git-bridge', '数据通道可证')
    assert.equal(snapshot.dsh.version, '9.9.9-dots', '版本来自 detectDshVersion()，不是编的')
    assert.match(snapshot.dsh.detail, /会话级状态未探测/)

    // days:0 → 1（只今天）；days:200 → 90（不报错，仍覆盖全部有记录的天）
    const todayOnly = await dotsTool.execute({ days: 0 })
    assert.deepEqual(
      todayOnly.days.map((day) => day.dateKey),
      ['2026-11-15'],
    )
    assert.equal(todayOnly.totals.records, 3)
    const huge = await dotsTool.execute({ days: 200 })
    assert.deepEqual(
      huge.days.map((day) => day.dateKey),
      ['2026-11-15', '2026-11-14'],
    )

    const rendered = dotsTool.output.render({}, snapshot)[0]
    assert.equal(rendered.type, 'text')
    assert.match(rendered.text, /DSH-dots 快照/)
    assert.match(rendered.text, /2026-11-15 · 3 条/)
    assert.match(rendered.text, /reachable=false · mode=git-bridge · version=9\.9\.9-dots/)
  } finally {
    if (savedVersion === undefined) delete process.env.DSH_VERSION
    else process.env.DSH_VERSION = savedVersion
  }

  const headAfter = (await git(path.dirname(bare), ['--git-dir', bare, 'rev-parse', 'main'])).trim()
  assert.equal(headAfter, headBefore, 'dsh_dots 只读：不得产生提交/推送')
})

test('工具层：dsh_dots 未配置仓库地址时不报错（空数组 + DSH 说明可读）', async (t) => {
  const root = await tempDir(t, 'gcs-dots-norepo-')
  const paths = statePaths(path.join(root, 'home'))
  const { registered } = registerTools(paths, 'pc-a')
  const dotsTool = registered.find((tool) => tool.name === 'dsh_dots')

  const snapshot = await dotsTool.execute({ days: 30 })
  assert.deepEqual(snapshot.days, [])
  assert.deepEqual(snapshot.totals, { days: 0, records: 0, open: 0, done: 0, skipped: 0 })
  assert.equal(snapshot.deviceId, 'pc-a')
  assert.equal(snapshot.dsh.reachable, false)
  assert.equal(snapshot.dsh.mode, 'unknown')
  assert.match(snapshot.note, /尚未配置仓库地址/)
  assert.match(snapshot.dsh.detail, /sessions/)
  assert.equal(dotsTool.output.render({}, snapshot)[0].type, 'text')
})
