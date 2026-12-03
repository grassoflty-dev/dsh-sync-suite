/**
 * b35 / mod-plugin-chat-create：平板「新建云端对话」请求在桌面侧的执行端（CRC-01…CRC-10）。
 *
 * 被测对象（前置：packages/dsh-dots 下 `node scripts/build.mjs`，同 plugin-v2-cycle.test.mjs）：
 *   dist/chats/createChat.js → createChatCreatePhase / hostSessionCreatorOf
 *   dist/chats/requests.js   → 冻结常量 / ack 解析 / 路径收容谓词
 *   dist/sync/cycle.js       → runV2Cycle 的 chatCreate 端口与「唯一提交」路径
 *
 * 全部夹具落在系统临时目录（mkdtemp），不联网、不碰真实 `~/.dsh`、不在项目仓库执行 git；
 * 实证的是 src 编译产物：ack 真的落盘、请求文件逐字节不变、周期只有一次 add / commit / push。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  MAX_REQUESTS_PER_CYCLE,
  REQUEST_INVALID_CODE,
  SESSION_CREATE_FAILED_CODE,
  SESSION_CREATE_FAILED_MESSAGE,
  TITLE_NOT_APPLIED_CODE,
  TITLE_NOT_APPLIED_MESSAGE,
  HOST_UNAVAILABLE_CODE,
  ackPathOf,
  ackTextOf,
  parseChatAck,
} from '../dist/chats/requests.js'
import { createChatCreatePhase, hostSessionCreatorOf } from '../dist/chats/createChat.js'
import { FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'
import {
  runV2Cycle,
  isConfinedSyncPath,
  isOursCommit,
  syncCommitMessage,
  v2TrailerLine,
} from '../dist/sync/cycle.js'

/* ------------------------------------------------------------------ 夹具 */

const NOW_MS = 1780000300000
/** 收容谓词对 ack 路径的判定来自 requests.ts：这里只作为夹具常量用。 */
const ACK_SUFFIX = '.ack.json'

/** 合法请求 id：`cr-` + 16 位小写十六进制（序号补零，枚举顺序 = 序号顺序）。 */
function reqId(index) {
  return `cr-${index.toString(16).padStart(16, '0')}`
}

function requestLine(overrides = {}) {
  const doc = {
    v: 1,
    requestId: overrides.requestId ?? reqId(1),
    state: overrides.state ?? 'pending',
    title: overrides.title ?? '周报提纲',
    createdAt: overrides.createdAt ?? NOW_MS,
    deviceId: overrides.deviceId ?? 'tablet-a',
  }
  return { doc, line: `${JSON.stringify(doc)}\n` }
}

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-chat-create-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响断言 */
    }
  })
  return dir
}

/** 在 `<workDir>/chat-requests/` 落一个请求文件，返回其绝对路径与写入字节。 */
function writeRequest(workDir, doc) {
  const dir = path.join(workDir, 'chat-requests')
  mkdirSync(dir, { recursive: true })
  const abs = path.join(dir, `${doc.requestId}.json`)
  const bytes = `${JSON.stringify(doc)}\n`
  writeFileSync(abs, bytes, 'utf8')
  return { abs, bytes }
}

const NO_HEAD = { showHead: async () => '' }

/** 记录调用次数的假宿主：`create` 立刻成功，`rename` 也成功。 */
function fakeHost(sessions = 'sess-1') {
  const calls = []
  let seq = 0
  return {
    calls,
    host: {
      async create(title) {
        calls.push(['create', title])
        seq += 1
        return { sessionId: `${sessions}-${seq}` }
      },
      async rename(request) {
        calls.push(['rename', request])
        return { ok: true }
      },
    },
  }
}

/* ============================================================ CRC-01 正向 */

test('CRC-01 一条合法请求 → 建会话、写 created ack、路径进 paths、计数 1/0/0/0', async (t) => {
  const workDir = tempDir(t)
  const { doc, line } = requestLine({ requestId: reqId(1), title: '周报提纲' })
  const written = writeRequest(workDir, doc)
  const { host, calls } = fakeHost('sess')
  const phase = createChatCreatePhase({ workDir, host, now: () => NOW_MS })

  const outcome = await phase.run(NO_HEAD)

  assert.deepEqual(outcome.paths, [ackPathOf(reqId(1))])
  assert.equal(outcome.created, 1)
  assert.equal(outcome.expired, 0)
  assert.equal(outcome.failed, 0)
  assert.equal(outcome.skipped, 0)
  // 相位只调端口的 create（改名是适配器的事，见 CRC-11）；标题逐字来自请求（trim 后）。
  assert.deepEqual(calls, [['create', '周报提纲']])

  const ackAbs = path.join(workDir, ackPathOf(reqId(1)))
  assert.equal(existsSync(ackAbs), true, 'ack 必须真的落盘')
  const raw = readFileSync(ackAbs, 'utf8')
  assert.equal(raw.endsWith('\n'), true)
  const keys = Object.keys(JSON.parse(raw))
  // 键序即契约顺序（CONTRACT §2）；顺序一变，两端字节比对就会失配。
  assert.deepEqual(keys, ['v', 'requestId', 'state', 'sessionId', 'code', 'message', 'at'])
  const ack = parseChatAck(raw)
  assert.equal(ack.state, 'created')
  assert.equal(ack.sessionId, 'sess-1')
  assert.equal(ack.code, '')
  assert.equal(ack.message, '')
  assert.equal(ack.at, NOW_MS)
  // 请求文件逐字节不变：本模块只读它。
  assert.equal(readFileSync(written.abs, 'utf8'), line)
})

/* ============================================================ CRC-02 取消 */

test('CRC-02 已取消的请求 → 不调宿主、不写 ack、只计 skipped', async (t) => {
  const workDir = tempDir(t)
  writeRequest(workDir, requestLine({ requestId: reqId(2), state: 'cancelled' }).doc)
  const { host, calls } = fakeHost()
  const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)

  assert.deepEqual(outcome, { paths: [], created: 0, expired: 0, failed: 0, skipped: 1 })
  assert.deepEqual(calls, [])
  assert.equal(readdirSync(path.join(workDir, 'chat-requests')).some((n) => n.endsWith(ACK_SUFFIX)), false)
})

/* ============================================================ CRC-03 没有有效期 */

test('CRC-03 没有有效期：24 小时前 / 一年前的请求照样采纳（created），本端绝不写 expired；历史 expired ack 仍算已处理', async (t) => {
  // 旧规则「沉默 24 小时 = 拒绝」已删除（b39，docs/CHAT-DECLARATION.md §2）：多旧的待处理请求，
  // 桌面端下一次 pull 就采纳。时间不再是"同意与否"的输入。
  const DAY_MS = 86_400_000
  for (const [index, age] of [[3, DAY_MS], [4, 365 * DAY_MS]]) {
    const dir = tempDir(t)
    const id = reqId(index)
    writeRequest(dir, requestLine({ requestId: id, createdAt: NOW_MS - age }).doc)
    const { host, calls } = fakeHost()
    const outcome = await createChatCreatePhase({ workDir: dir, host, now: () => NOW_MS }).run(NO_HEAD)
    assert.equal(calls.length, 1, `age=${age}: 必须真的建会话`)
    assert.equal(outcome.created, 1, `age=${age}: 计数为 created`)
    assert.equal(outcome.expired, 0, '过期计数不再是可发生的结论')
    assert.deepEqual(outcome.paths, [ackPathOf(id)])
    const raw = readFileSync(path.join(dir, ackPathOf(id)), 'utf8')
    const ack = parseChatAck(raw)
    assert.equal(ack.state, 'created', `age=${age}: 回执必须是 created`)
    assert.notEqual(ack.sessionId, '')
    assert.equal(ack.code, '')
    assert.equal(raw.includes('expired'), false, '本端绝不写 expired')
  }

  // 历史 `expired` ack 仍在磁盘上：它是"已处理"的历史事实（读侧仍认得），相位只重新提交，
  // 绝不改写它、也绝不再建一个会话。这就是「读侧收、写侧不产」在相位层的实证。
  const priorDir = tempDir(t)
  const priorId = reqId(5)
  writeRequest(priorDir, requestLine({ requestId: priorId }).doc)
  const historical = `{"v":1,"requestId":"${priorId}","state":"expired","sessionId":"","code":"E_REQUEST_EXPIRED","message":"请求已超过 24 小时未处理，未创建会话","at":${NOW_MS - 2 * DAY_MS}}\n`
  writeFileSync(path.join(priorDir, ackPathOf(priorId)), historical, 'utf8')
  const priorHost = fakeHost()
  const prior = await createChatCreatePhase({ workDir: priorDir, host: priorHost.host, now: () => NOW_MS }).run(NO_HEAD)
  assert.deepEqual(priorHost.calls, [], '已有（历史的）ack ⇒ 不再建会话')
  assert.deepEqual(prior.paths, [ackPathOf(priorId)], '历史 ack 仍需重新交给提交')
  assert.equal(prior.skipped, 1)
  assert.equal(readFileSync(path.join(priorDir, ackPathOf(priorId)), 'utf8'), historical, '绝不改写历史 ack')
})

/* ============================================================ CRC-04 非法请求 */

test('CRC-04 请求形状非法（标题超长 / v 不对）→ failed ack E_REQUEST_INVALID，且不调宿主', async (t) => {
  const cases = [
    requestLine({ requestId: reqId(5), title: 'x'.repeat(81) }).doc,
    { ...requestLine({ requestId: reqId(6) }).doc, v: 2 },
  ]
  for (const doc of cases) {
    const workDir = tempDir(t)
    writeRequest(workDir, doc)
    const { host, calls } = fakeHost()
    const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)
    assert.deepEqual(calls, [], `${doc.requestId}: 非法请求绝不调宿主`)
    assert.equal(outcome.failed, 1)
    assert.equal(outcome.created, 0)
    const ack = parseChatAck(readFileSync(path.join(workDir, ackPathOf(doc.requestId)), 'utf8'))
    assert.equal(ack.state, 'failed')
    assert.equal(ack.code, REQUEST_INVALID_CODE)
    assert.equal(ack.sessionId, '')
  }
})

/* ============================================================ CRC-05 宿主缺席 / 抛错 */

test('CRC-05 宿主缺席 ⇒ E_HOST_UNAVAILABLE；宿主抛错 ⇒ E_SESSION_CREATE_FAILED 且不含原始错误文本', async (t) => {
  const absentDir = tempDir(t)
  writeRequest(absentDir, requestLine({ requestId: reqId(7) }).doc)
  const absent = await createChatCreatePhase({ workDir: absentDir, host: null, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(absent.failed, 1)
  const absentAck = parseChatAck(readFileSync(path.join(absentDir, ackPathOf(reqId(7))), 'utf8'))
  assert.equal(absentAck.state, 'failed')
  assert.equal(absentAck.code, HOST_UNAVAILABLE_CODE)

  const throwDir = tempDir(t)
  writeRequest(throwDir, requestLine({ requestId: reqId(8) }).doc)
  const rawError = 'C:\\Users\\secret\\tok-abc123 cannot open'
  const throwingHost = {
    async create() {
      throw new Error(rawError)
    },
  }
  const thrown = await createChatCreatePhase({ workDir: throwDir, host: throwingHost, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(thrown.failed, 1)
  const ackRaw = readFileSync(path.join(throwDir, ackPathOf(reqId(8))), 'utf8')
  const thrownAck = parseChatAck(ackRaw)
  assert.equal(thrownAck.state, 'failed')
  assert.equal(thrownAck.code, SESSION_CREATE_FAILED_CODE)
  // ack 里只能有冻结的那句中文：绝无原始错误、路径或令牌。
  assert.equal(thrownAck.message, SESSION_CREATE_FAILED_MESSAGE)
  assert.equal(ackRaw.includes('tok-abc123'), false)
  assert.equal(ackRaw.includes('secret'), false)
  assert.equal(ackRaw.includes('cannot open'), false)
})

/* ============================================================ CRC-06 幂等 */

test('CRC-06 幂等：磁盘已有 ack ⇒ 不再建会话但路径仍返回；HEAD 已有 ack ⇒ 路径不返回、只 skipped', async (t) => {
  const id = reqId(9)
  const diskDir = tempDir(t)
  writeRequest(diskDir, requestLine({ requestId: id }).doc)
  const priorAck = ackTextOf({ requestId: id, state: 'created', sessionId: 'sess-old', atMs: NOW_MS - 1 })
  writeFileSync(path.join(diskDir, ackPathOf(id)), priorAck, 'utf8')
  const diskHost = fakeHost()
  const diskOutcome = await createChatCreatePhase({ workDir: diskDir, host: diskHost.host, now: () => NOW_MS }).run(NO_HEAD)
  assert.deepEqual(diskHost.calls, [], '磁盘上已有 ack ⇒ 绝不再建第二个会话')
  assert.deepEqual(diskOutcome.paths, [ackPathOf(id)], '上次写了没提交的 ack 必须重新交给本周期提交')
  assert.deepEqual(diskOutcome, { paths: [ackPathOf(id)], created: 0, expired: 0, failed: 0, skipped: 1 })
  assert.equal(readFileSync(path.join(diskDir, ackPathOf(id)), 'utf8'), priorAck, 'ack 写一次就结束，绝不改写')

  const headDir = tempDir(t)
  writeRequest(headDir, requestLine({ requestId: id }).doc)
  const headHost = fakeHost()
  const headOutcome = await createChatCreatePhase({ workDir: headDir, host: headHost.host, now: () => NOW_MS }).run({
    showHead: async () => priorAck,
  })
  assert.deepEqual(headHost.calls, [])
  assert.deepEqual(headOutcome.paths, [], '已推送的 ack 不需要再次进入提交')
  assert.equal(headOutcome.skipped, 1)
})

/* ============================================================ CRC-07 单轮上限 */

test('CRC-07 单轮上限：7 条合法请求只处理 5 条，剩余 2 条零触碰', async (t) => {
  const workDir = tempDir(t)
  const ids = []
  for (let i = 1; i <= 7; i += 1) {
    const id = reqId(i)
    ids.push(id)
    writeRequest(workDir, requestLine({ requestId: id, title: `标题${i}` }).doc)
  }
  const { host, calls } = fakeHost()
  const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)

  assert.equal(MAX_REQUESTS_PER_CYCLE, 5)
  assert.equal(calls.filter((call) => call[0] === 'create').length, 5)
  assert.equal(outcome.created, 5)
  const names = readdirSync(path.join(workDir, 'chat-requests'))
  // 升序取前 5 条：最后两条（id 最大的）连 ack 都不该有。
  for (const id of ids.slice(0, 5)) assert.equal(names.includes(`${id}${ACK_SUFFIX}`), true)
  for (const id of ids.slice(5)) assert.equal(names.includes(`${id}${ACK_SUFFIX}`), false)
})

/* ============================================================ CRC-08 原子写 */

test('CRC-08 ack 原子落盘（无残留临时文件）且请求文件字节不变', async (t) => {
  const workDir = tempDir(t)
  const doc = requestLine({ requestId: reqId(10), title: '原子' }).doc
  const { abs, bytes } = writeRequest(workDir, doc)
  const outcome = await createChatCreatePhase({
    workDir, host: fakeHost().host, now: () => NOW_MS,
  }).run(NO_HEAD)

  const names = readdirSync(path.join(workDir, 'chat-requests'))
  assert.equal(names.some((name) => name.includes('.tmp-')), false, 'rename 之后不许残留 .tmp-<pid>')
  const ackRaw = readFileSync(path.join(workDir, ackPathOf(reqId(10))), 'utf8')
  const ack = parseChatAck(ackRaw)
  assert.notEqual(ack, null, 'ack 必须能被 parseChatAck 读回')
  assert.equal(ack.requestId, reqId(10))
  assert.equal(ack.state, 'created')
  assert.equal(ack.at, NOW_MS)
  assert.equal(readFileSync(abs, 'utf8'), bytes, '请求文件字节必须不变')
  assert.deepEqual(outcome.paths, [ackPathOf(reqId(10))])
})

/* ============================================================ CRC-09 路径收容 */

test('CRC-09 isConfinedSyncPath 只放行字面 ack 路径，拒绝请求文件与越界形态', () => {
  assert.equal(isConfinedSyncPath('chat-requests/cr-0123456789abcdef.ack.json'), true)
  assert.equal(isConfinedSyncPath('chat-requests/cr-0123456789abcdef.json'), false, '请求文件不是我们的写域')
  assert.equal(isConfinedSyncPath('chat-requests/x.ack.json'), false)
  assert.equal(isConfinedSyncPath('chat-requests/a/b.ack.json'), false)
  assert.equal(isConfinedSyncPath('chat-requests/CR-0123456789ABCDEF.ack.json'), false)
  // 原有白名单逐字不变：timeline/** 与 chats/index.jsonl 仍然只放行自己。
  assert.equal(isConfinedSyncPath('chats/index.jsonl'), true)
  assert.equal(isConfinedSyncPath('timeline/2026-12-02/records.json'), true)
  assert.equal(isConfinedSyncPath('chats/x/meta.json'), false)
})

/* ============================================================ CRC-10 周期集成 */

/** 与 plugin-v2-cycle.test.mjs 同款内存端口（这里只放 CRC-10 需要的兄弟实现）。 */
class MemFs {
  constructor(seed = {}) {
    this.files = new Map(Object.entries(seed))
  }
  async read(rel) {
    return this.files.has(rel) ? this.files.get(rel) : null
  }
  async writeTemp(rel, text) {
    const tmp = `${rel}.tmp`
    this.files.set(tmp, text)
    return tmp
  }
  async readTemp(tmp) {
    return this.files.get(tmp) ?? ''
  }
  async rename(tmp, rel) {
    this.files.set(rel, this.files.get(tmp))
    this.files.delete(tmp)
  }
  async backupIfExists(rel, backup) {
    if (!this.files.has(rel)) return false
    this.files.set(backup, this.files.get(rel))
    return true
  }
  async append(rel, text) {
    this.files.set(rel, (this.files.get(rel) ?? '') + text)
  }
  async exists(rel) {
    return this.files.has(rel)
  }
}

class FakeGit {
  constructor(options = {}) {
    this.branch = options.branch ?? 'main'
    this.head = options.head ?? 'sha-1'
    this.origin = options.origin ?? 'sha-1'
    this.headFiles = options.headFiles ?? {}
    this.calls = []
  }
  async branchName() { return this.branch }
  async fetchMain() { this.calls.push(['fetch']) }
  async headSha() { return this.head }
  async originMainSha() { return this.origin }
  async showRemote(rel) { return this.remote?.[rel] ?? '' }
  async showHead(rel) { return this.headFiles[rel] ?? '' }
  async addPaths(paths) { this.calls.push(['add', paths.slice()]) }
  async commit(message, body) { this.calls.push(['commit', message, body]) }
  async pushMain(args) { this.calls.push(['push', args]) }
  async aheadBehind() { return { ahead: 0, behind: 0 } }
  async aheadCommits() { return [] }
  writes() { return this.calls.filter((call) => ['add', 'commit', 'push'].includes(call[0])) }
}

class MemOutbox {
  constructor(entries = []) { this.entries = entries.slice(); this.saves = 0 }
  async load() { return this.entries.slice() }
  async save(entries) { this.saves += 1; this.entries = entries.slice() }
}

test('CRC-10 周期集成：ack 进唯一 addPaths/commit/push，subject 不变，result.chatCreate 在场', async (t) => {
  const workDir = tempDir(t)
  const id = reqId(11)
  writeRequest(workDir, requestLine({ requestId: id, title: '周期里建' }).doc)
  const phase = createChatCreatePhase({ workDir, host: fakeHost().host, now: () => NOW_MS })
  const ackRel = ackPathOf(id)

  const git = new FakeGit()
  const result = await runV2Cycle({
    days: [], git, fs: new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(), now: new Date(NOW_MS), chatCreate: phase,
  })

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(result.writtenPaths, [ackRel])
  assert.deepEqual(result.chatCreate, { created: 1, expired: 0, failed: 0, skipped: 0 })
  // 唯一提交路径：恰好一次 addPaths、一次 commit、一次 pushMain，实参逐字可核。
  assert.equal(git.writes().filter((call) => call[0] === 'add').length, 1)
  assert.equal(git.writes().filter((call) => call[0] === 'commit').length, 1)
  assert.equal(git.writes().filter((call) => call[0] === 'push').length, 1)
  assert.deepEqual(git.calls.find((call) => call[0] === 'add')[1], [ackRel])
  const commit = git.calls.find((call) => call[0] === 'commit')
  assert.equal(commit[1], '[v2] sync 0 days')
  assert.equal(commit[1], syncCommitMessage(0))
  assert.equal(commit[2], v2TrailerLine())
  assert.deepEqual(git.calls.find((call) => call[0] === 'push')[1], { remote: 'origin', branch: 'main', force: false })
  // 没有导出载荷时**不**多写导出尾注（既有字节契约不变）。
  assert.equal(commit[2].includes('dsh-dots-chat-sync:'), false)
  // 这条路之所以必须把 ack 收进白名单：下一次周期要认得出这笔提交是自己的。
  assert.equal(isOursCommit({ subject: commit[1], body: commit[2], paths: [ackRel] }), true)

  // 第二轮：ack 已在 HEAD ⇒ 不再建会话、不再提交（幂等，绝不能每轮加一个空提交）。
  const second = new FakeGit({ headFiles: { [ackRel]: readFileSync(path.join(workDir, ackRel), 'utf8') } })
  const again = await runV2Cycle({
    days: [], git: second, fs: new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(), now: new Date(NOW_MS), chatCreate: phase,
  })
  assert.equal(again.ok, true)
  assert.deepEqual(again.writtenPaths, [])
  assert.deepEqual(second.writes(), [], '没有新东西就不许提交/推送')
  assert.deepEqual(again.chatCreate, { created: 0, expired: 0, failed: 0, skipped: 1 })

  // 不注入端口时行为逐字节不变：没有 chatCreate 字段。
  const plain = await runV2Cycle({
    days: [], git: new FakeGit(), fs: new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(), now: new Date(NOW_MS),
  })
  assert.equal(plain.ok, true)
  assert.equal('chatCreate' in plain, false)
})

/* ============================================================ 适配器（hostSessionCreatorOf） */

test('CRC-11 适配器：preset 固定 chat、rename 失败只降级成 note、服务缺席抛 HOST_UNAVAILABLE', async () => {
  const seen = []
  let renameFails = false
  const creator = hostSessionCreatorOf(() => ({
    async create(request) {
      seen.push(request)
      return { sessionId: 'sess-h' }
    },
    async rename(request) {
      seen.push(request)
      if (renameFails) throw new Error('nope')
      return { ok: true }
    },
  }))

  assert.deepEqual(await creator.create('标题'), { sessionId: 'sess-h' })
  // preset 是硬编码的 chat，且不带 cwd / workspaceId——请求文件里根本没有这些字段。
  assert.deepEqual(seen[0], { agentPreset: 'chat' })
  assert.deepEqual(seen[1], { sessionId: 'sess-h', title: '标题' })

  renameFails = true
  const degraded = await creator.create('标题2')
  assert.deepEqual(degraded, { sessionId: 'sess-h', note: TITLE_NOT_APPLIED_CODE })
  assert.equal(TITLE_NOT_APPLIED_MESSAGE, '会话已创建，标题未设置')

  // 老宿主只有 prompt：没有 create 就是"服务缺席"，绝不用 prompt 猜会话。
  const absent = hostSessionCreatorOf(() => null)
  await assert.rejects(() => absent.create('x'), (error) => error.code === HOST_UNAVAILABLE_CODE)

  // 没有 rename 成员：会话仍然算建成，标题未应用。
  const noRename = hostSessionCreatorOf(() => ({ async create() { return { sessionId: 'sess-n' } } }))
  assert.deepEqual(await noRename.create('x'), { sessionId: 'sess-n', note: TITLE_NOT_APPLIED_CODE })
})

/* ============================================ CRC-12…16 评审 P1-1 / P1-4 / P2-3 / P2-4 回归 */

test('CRC-12 第二轮接手第一轮没处理完的请求（额度按动作算，不按枚举算）', async (t) => {
  const workDir = tempDir(t)
  const ids = []
  for (let i = 1; i <= 7; i += 1) {
    const id = reqId(i)
    ids.push(id)
    writeRequest(workDir, requestLine({ requestId: id, title: `标题${i}` }).doc)
  }
  const { host, calls } = fakeHost()
  const first = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(first.created, 5)
  assert.equal(calls.length, 5)

  // 第二轮必须接手剩下的两条——这才是"不会饿死"的可执行定义（旧实现这里恒为 0）。
  const second = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(second.created, 2)
  assert.equal(calls.length, 7)
  const names = readdirSync(path.join(workDir, 'chat-requests'))
  for (const id of ids) assert.equal(names.includes(`${id}${ACK_SUFFIX}`), true, `${id} 必须最终拿到回执`)
})

test('CRC-13 终态请求文件不占额度：5 条已回执 + 5 条取消之后，新请求仍然被处理', async (t) => {
  const workDir = tempDir(t)
  // 5 条已回执（HEAD 里就有）：字典序最小，旧实现里它们会永久占满 5 个名额。
  const acked = []
  for (let i = 1; i <= 5; i += 1) {
    const id = reqId(i)
    acked.push(id)
    writeRequest(workDir, requestLine({ requestId: id, title: `已处理${i}` }).doc)
  }
  const headOf = (rel) => (acked.some((id) => rel === `chat-requests/${id}${ACK_SUFFIX}`)
    ? ackTextOf({ requestId: rel.slice('chat-requests/'.length, -ACK_SUFFIX.length), state: 'created', sessionId: 'sess-old', atMs: NOW_MS })
    : '')
  const withHead = { showHead: async (rel) => headOf(rel) }
  // 5 条取消（永远不会有回执）：字典序也靠前，旧实现里它们同样会占满名额。
  for (let i = 6; i <= 10; i += 1) {
    const id = reqId(i)
    writeRequest(workDir, requestLine({ requestId: id, title: `取消${i}`, state: 'cancelled' }).doc)
  }
  const freshId = reqId(11)
  writeRequest(workDir, requestLine({ requestId: freshId, title: '新请求' }).doc)

  const { host, calls } = fakeHost()
  const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(withHead)
  assert.equal(calls.length, 1, '只有那条新请求该被创建')
  assert.equal(calls[0][1], '新请求')
  assert.equal(outcome.created, 1)
  const names = readdirSync(path.join(workDir, 'chat-requests'))
  assert.equal(names.includes(`${freshId}${ACK_SUFFIX}`), true, '新请求必须拿到回执')
  for (let i = 6; i <= 10; i += 1) {
    assert.equal(names.includes(`${reqId(i)}${ACK_SUFFIX}`), false, '取消的请求不写回执')
  }
})

test('CRC-14 读不到 HEAD（showHead 抛错）⇒ 本轮跳过、绝不再建第二个会话', async (t) => {
  const workDir = tempDir(t)
  const id = reqId(1)
  writeRequest(workDir, requestLine({ requestId: id }).doc)
  const { host, calls } = fakeHost()
  const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS })
    .run({ showHead: async () => { throw new Error('E_GIT') } })
  assert.equal(calls.length, 0, 'HEAD 读不到时 fail-closed，不得创建')
  assert.equal(outcome.created, 0)
  assert.equal(outcome.skipped, 1)
  assert.deepEqual(outcome.paths, [], '没有真的写下回执就不该有提交路径')
})

test('CRC-15 磁盘上的 ack 解析不了（0 字节 / 半行）⇒ 既不建会话也不把坏字节推上去', async (t) => {
  const workDir = tempDir(t)
  const id = reqId(1)
  writeRequest(workDir, requestLine({ requestId: id }).doc)
  writeFileSync(path.join(workDir, 'chat-requests', `${id}${ACK_SUFFIX}`), '', 'utf8')
  const { host, calls } = fakeHost()
  const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(calls.length, 0, '坏 ack 不能当成"已处理"之外的任何东西去再建会话')
  assert.deepEqual(outcome.paths, [], '坏 ack 不得进入提交集合')
  assert.equal(outcome.skipped, 1)
})

test('CRC-16 异常的目录条目（把 <id>.json 当目录）既不建会话也不写回执；恢复成文件后下一轮照常处理', async (t) => {
  const workDir = tempDir(t)
  const id = reqId(1)
  // 目录条目在枚举阶段就被 `!entry.isDirectory()` 丢掉：一个怪条目绝不能变成一次会话创建。
  // “文件读不出来”的那条路径由纯模型的 CRQ-06d（`text === null` → skip）钉住——相位不重写规则。
  mkdirSync(path.join(workDir, 'chat-requests', `${id}.json`), { recursive: true })
  const { host, calls } = fakeHost()
  const outcome = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(calls.length, 0, '目录条目不得触发创建')
  const names = readdirSync(path.join(workDir, 'chat-requests'))
  assert.equal(names.includes(`${id}${ACK_SUFFIX}`), false, '不得为怪条目写回执')
  assert.deepEqual(outcome.paths, [])

  // 下一轮文件恢复正常：必须真的被处理（证明坏条目不是终态）。
  rmSync(path.join(workDir, 'chat-requests', `${id}.json`), { recursive: true, force: true })
  writeRequest(workDir, requestLine({ requestId: id }).doc)
  const retry = await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(retry.created, 1)
  assert.equal(calls.length, 1)
})

