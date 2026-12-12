/**
 * b64 / R-PC receipt ack writer（plugin side）：promptDelivery 阶段 1.45 只记录「已投递且已落账」
 * 的集合；周期在导出阶段（1.5）的同一次提交里把它写成 `chat-acks/<tab>/<tp>.json` 回执。
 *
 * 被测对象是编译产物 `dist/chats/promptAcks.js`、`dist/chats/promptDelivery.js` 与
 * `dist/sync/cycle.js`（前置：`cd packages/dsh-dots && node scripts/build.mjs`）。
 *
 * 钉住五件事（Lead 批准语义）：
 *  1. 已投递 + 已落账 ⇒ 回执文件与随后的导出**同一次提交**（一次 add / 一次 commit / 一次 push）；
 *  2. 投递失败 / 账本失败 ⇒ 零回执，导出照常；
 *  3. 工作副本里已有一条坏回执 ⇒ 周期不崩：忽略 + 计数，字节不动（回执不可重写）；
 *  4. `isConfinedSyncPath` 只多接纳 `chat-acks/<tab-16hex>/<tp-16hex>.json` 这一个字面形状，
 *     近似形状（单数目录、多段、坏 id、穿越、反斜杠）一律拒绝；
 *  5. 第二个周期不重写回执：已存在的合法回执原样在场，且不为它单独造提交。
 * 另加：上一轮已落账、这一轮才补写（backfill）的路径由「已存在回执」用例的变体钉住。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CHAT_ACKS_DIR,
  isConfinedAckPath,
  promptAckPathOf,
  parsePromptAck,
  parsePromptAckFile,
  promptAckTextOf,
} from '../dist/chats/promptAcks.js'
import { CHAT_PROMPT_CODE } from '../dist/chats/prompts.js'
import { createChatPromptDeliveryPhase } from '../dist/chats/promptDelivery.js'
import { fileURLToPath } from 'node:url'
import { createPromptLedger } from '../dist/remote/promptLedger.js'
import { runV2Cycle, isConfinedSyncPath } from '../dist/sync/cycle.js'
import { FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'

const NOW_MS = 1796296628993
const SESSION = 'tab-0123456789abcdef'
const TP1 = 'tp-0000000000000001'
const TP2 = 'tp-0000000000000002'
const ACK_REL = `chat-acks/${SESSION}/${TP1}.json`
const ACK_TEXT = `{"id":"${TP1}","sessionId":"${SESSION}","requestId":"${TP1}","deliveredAt":${NOW_MS}}\n`

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-chat-prompt-ack-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响断言 */
    }
  })
  return dir
}

/** 在真实工作副本临时目录里落一条待发消息文件（投递相位读的是真 fs）。 */
function writePrompt(workDir, sessionId, id) {
  const dir = path.join(workDir, 'chat-prompts', sessionId)
  mkdirSync(dir, { recursive: true })
  const body = `${JSON.stringify({ id, sessionId, text: '把周报提纲补成三段', createdAt: NOW_MS, origin: 'tablet' })}\n`
  writeFileSync(path.join(dir, `${id}.json`), body, 'utf8')
}

class MemFs {
  constructor(seed = {}) { this.files = new Map(Object.entries(seed)) }
  async read(rel) { return this.files.has(rel) ? this.files.get(rel) : null }
  async writeTemp(rel, text) { const tmp = `${rel}.tmp`; this.files.set(tmp, text); return tmp }
  async readTemp(tmp) { return this.files.get(tmp) ?? '' }
  async rename(tmp, rel) { this.files.set(rel, this.files.get(tmp)); this.files.delete(tmp) }
  async backupIfExists(rel, backup) {
    if (!this.files.has(rel)) return false
    this.files.set(backup, this.files.get(rel))
    return true
  }
  async append(rel, text) { this.files.set(rel, (this.files.get(rel) ?? '') + text) }
  async exists(rel) { return this.files.has(rel) }
}

class FakeGit {
  constructor(options = {}) {
    this.branch = options.branch ?? 'main'
    this.head = options.head ?? 'sha-1'
    this.origin = options.origin ?? 'sha-1'
    this.calls = []
  }
  async branchName() { return this.branch }
  async fetchMain() { this.calls.push(['fetch']) }
  async headSha() { return this.head }
  async originMainSha() { return this.origin }
  async showRemote() { return '' }
  async showHead() { return '' }
  async addPaths(paths) { this.calls.push(['add', paths.slice()]) }
  async commit(message, body) { this.calls.push(['commit', message, body]) }
  async pushMain(args) { this.calls.push(['push', args]) }
  async aheadBehind() { return { ahead: 0, behind: 0 } }
  async aheadCommits() { return [] }
  writes() { return this.calls.filter((call) => ['add', 'commit', 'push'].includes(call[0])) }
}

class MemOutbox {
  constructor(entries = []) { this.entries = entries.slice() }
  async load() { return this.entries.slice() }
  async save(entries) { this.entries = entries.slice() }
}

function cycleOptions(git, extra = {}) {
  return {
    days: [], git,
    fs: extra.fs ?? new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(), now: new Date(NOW_MS),
    ...(extra.chatPrompt === undefined ? {} : { chatPrompt: extra.chatPrompt }),
    ...(extra.chatExport === undefined ? {} : { chatExport: extra.chatExport }),
  }
}

function exportPortOf(paths) {
  return {
    run: async () => ({
      paths: paths.slice(), exported: paths.length, remaining: 0,
      truncated: 0, timedOut: false, reason: '',
    }),
  }
}

/** 真投递相位 + 真账本（账本文件在工作副本之外的临时目录）。 */
function deliveryPhase(workDir, t, extra = {}) {
  const ledger = extra.ledger ?? createPromptLedger({
    filePath: path.join(tempDir(t), 'prompt-ledger.json'), now: () => NOW_MS,
  })
  const phase = createChatPromptDeliveryPhase({
    workDir,
    host: extra.host ?? { prompt: async () => ({ accepted: true }) },
    ledger,
    hasLocalSession: extra.hasLocalSession ?? (async () => true),
    now: () => NOW_MS,
  })
  return { phase, ledger }
}

/* ============================================================ ACK-01 模型字节固定 */

test('ACK-01 回执模型：键序/框架逐字节固定，四键恰好（读比写严）', () => {
  assert.equal(CHAT_ACKS_DIR, 'chat-acks')
  assert.equal(promptAckPathOf(SESSION, TP1), ACK_REL)
  assert.equal(promptAckPathOf('session-0123456789abcdef', TP1), '', '非 tab- 会话不许拼路径')
  assert.equal(promptAckPathOf(SESSION, 'tap-0000000000000001'), '', '非 tp- id 不许拼路径')

  const text = promptAckTextOf({ id: TP1, sessionId: SESSION, requestId: TP1, deliveredAt: NOW_MS })
  assert.equal(text, ACK_TEXT)
  assert.deepEqual(parsePromptAck(text), { id: TP1, sessionId: SESSION, requestId: TP1, deliveredAt: NOW_MS })
  assert.deepEqual(parsePromptAckFile(SESSION, `${TP1}.json`, text), {
    id: TP1, sessionId: SESSION, requestId: TP1, deliveredAt: NOW_MS,
  })

  // 键集合 / 关联键 / 时刻 / 框架，任一坏一条都拒（null，绝不抛）。
  assert.equal(parsePromptAck(text.replace('"deliveredAt"', '"extra":1,"deliveredAt"')), null, '多一个键')
  assert.equal(parsePromptAck(ACK_TEXT.replace(`"requestId":"${TP1}"`, '"requestId":"tp-0000000000000009"')), null, 'requestId 必须等于 id')
  assert.equal(parsePromptAck(ACK_TEXT.replace(String(NOW_MS), '0')), null, 'deliveredAt 必须是正整数')
  assert.equal(parsePromptAck(ACK_TEXT.replace(String(NOW_MS), '1.5')), null, 'deliveredAt 不许是小数')
  assert.equal(parsePromptAck(ACK_TEXT.replace(String(NOW_MS), `"${NOW_MS}"`)), null, 'deliveredAt 不许是字符串')
  assert.equal(parsePromptAck(ACK_TEXT.slice(0, -1)), null, '缺结尾 LF')
  assert.equal(parsePromptAck(`${ACK_TEXT}\n`), null, '两个结尾 LF')
  assert.equal(parsePromptAckFile(SESSION, `${TP2}.json`, text), null, '文件名与 id 必须一致')
  assert.equal(parsePromptAckFile('tab-fedcba9876543210', `${TP1}.json`, text), null, '目录段与 sessionId 必须一致')
})

/* ============================================================ ACK-02 同一提交 */

test('ACK-02 已投递+已落账：回执与导出同一次 add/commit/push', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1)
  const { phase } = deliveryPhase(workDir, t)
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const git = new FakeGit()
  const exportPaths = [`chats/${SESSION}/meta.json`, 'chats/index.jsonl']
  const result = await runV2Cycle(cycleOptions(git, {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf(exportPaths),
  }))

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.chatPrompt.delivered, 1)
  assert.equal(fs.files.get(ACK_REL), ACK_TEXT, '回执字节逐字（deliveredAt = 账本时刻）')
  assert.deepEqual(parsePromptAckFile(SESSION, `${TP1}.json`, fs.files.get(ACK_REL)), {
    id: TP1, sessionId: SESSION, requestId: TP1, deliveredAt: NOW_MS,
  })
  const writes = git.writes()
  assert.equal(writes.filter((c) => c[0] === 'add').length, 1, '只有一次 add')
  assert.equal(writes.filter((c) => c[0] === 'commit').length, 1, '只有一次 commit')
  assert.equal(writes.filter((c) => c[0] === 'push').length, 1, '只有一次 push')
  assert.deepEqual(writes.find((c) => c[0] === 'add')[1].sort(), [ACK_REL, ...exportPaths].sort())
  assert.deepEqual(result.writtenPaths.slice().sort(), [ACK_REL, ...exportPaths].sort())
  assert.deepEqual(result.chatPromptAck, { written: 1, alreadyPresent: 0, invalid: 0, failed: 0 })
})

/* ============================================================ ACK-03 零回执 */

test('ACK-03a 投递被宿主拒（agent-busy）：零回执，导出照常提交', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1)
  const busy = new Error('host text must not leak')
  busy.code = 'session/agent-busy'
  const { phase } = deliveryPhase(workDir, t, {
    host: { prompt: async () => { throw busy } },
  })
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions(git, {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf(['chats/index.jsonl']),
  }))

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.chatPrompt.failed, 1)
  assert.equal(result.chatPrompt.codes[CHAT_PROMPT_CODE.AGENT_BUSY], 1)
  assert.equal([...fs.files.keys()].some((rel) => rel.startsWith('chat-acks/')), false, '失败投递零回执')
  assert.equal(git.writes().filter((c) => c[0] === 'add').length, 1, '导出仍然提交')
  assert.equal(git.writes().find((c) => c[0] === 'add')[1].includes(ACK_REL), false)
  assert.equal(result.chatPromptAck?.written ?? 0, 0)
})

test('ACK-03b 已投递但账本写失败：零回执（回执的前提是已落账），导出照常', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1)
  const brokenLedger = {
    file: 'broken-ledger.json',
    async load() { return { ok: true, view: {}, problem: null } },
    async record() { return { ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' } },
    lastProblem() { return 'E_LEDGER_STORAGE_UNAVAILABLE' },
  }
  const { phase } = deliveryPhase(workDir, t, { ledger: brokenLedger })
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions(git, {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf(['chats/index.jsonl']),
  }))

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.chatPrompt.delivered, 0)
  assert.equal(result.chatPrompt.ledgerFailed, 1, '账本失败独立成桶，不冒充 delivered')
  assert.equal([...fs.files.keys()].some((rel) => rel.startsWith('chat-acks/')), false, '未落账 ⇒ 零回执')
  assert.equal(git.writes().filter((c) => c[0] === 'commit').length, 1, '导出提交不受影响')
  assert.equal(result.chatPromptAck?.written ?? 0, 0)
})

/* ============================================================ ACK-04 坏回执不崩 */

test('ACK-04 工作副本里已有一条坏回执：周期照常完成，字节不动，忽略计数', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1)
  const hostCalls = []
  const spyHost = { prompt: async (request) => { hostCalls.push(request); return { accepted: true } } }
  const { phase, ledger } = deliveryPhase(workDir, t, { host: spyHost })
  // 上一轮已经投递+落账（本轮走 alreadyDelivered 的 backfill 路径）。
  const recorded = await ledger.record(SESSION, TP1, NOW_MS)
  assert.equal(recorded.ok, true)
  const GARBAGE = 'this is not an ack\n'
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT, [ACK_REL]: GARBAGE })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions(git, {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf(['chats/index.jsonl']),
  }))

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.chatPrompt.alreadyDelivered, 1)
  assert.equal(hostCalls.length, 0, '账本已有的那条永不重投')
  assert.equal(fs.files.get(ACK_REL), GARBAGE, '坏回执是不可变文件：不覆盖、不删除')
  assert.deepEqual(result.chatPromptAck, { written: 0, alreadyPresent: 0, invalid: 1, failed: 0 })
  const add = git.writes().find((c) => c[0] === 'add')
  assert.equal(add[1].includes(ACK_REL), false, '坏回执不进提交')
  assert.equal(add[1].includes('chats/index.jsonl'), true, '导出仍然提交')
})

/* ============================================================ ACK-05 收容路径 */

test('ACK-05 isConfinedSyncPath：只接纳 chat-acks 字面形状，近似形状一律拒绝', () => {
  assert.equal(isConfinedSyncPath(ACK_REL), true)
  assert.equal(isConfinedAckPath(ACK_REL), true)

  const rejected = [
    `chat-ack/${SESSION}/${TP1}.json`, // 单数目录
    `chat-acks/../${TP1}.json`,
    `chat-acks/${SESSION}/../${TP1}.json`,
    `chat-acks/${SESSION}/${TP1}.json/extra`, // 多一段
    `chat-acks/${SESSION}/sub/${TP1}.json`, // 多一层目录
    `chat-acks/${SESSION}.json`, // 缺 prompt 段
    `chat-acks/${SESSION}/${TP1}.ack.json`, // 后缀不对
    `chat-acks/${SESSION}/${TP1}`, // 缺 .json
    'chat-acks/tab-0123456789ABCDEF/tp-0000000000000001.json', // 大写十六进制
    'chat-acks/tab-0123456789abcde/tp-0000000000000001.json', // tab 短一位
    'chat-acks/tab-0123456789abcdef/tp-000000000000001.json', // tp 短一位
    'chat-acks/session-0123456789abcdef/tp-0000000000000001.json', // 非 tab- 命名空间
    'chat-acks/tab-0123456789abcdef/tap-0000000000000001.json', // 非 tp- 命名空间
    `chat-acks\\${SESSION}\\${TP1}.json`, // 反斜杠
    `/chat-acks/${SESSION}/${TP1}.json`, // 前导斜杠
    `C:/chat-acks/${SESSION}/${TP1}.json`, // 盘符
    `chat-acks//${TP1}.json`, // 空段
    'chat-acks/', 'chat-acks', '',
  ]
  for (const p of rejected) {
    assert.equal(isConfinedSyncPath(p), false, p)
    assert.equal(isConfinedAckPath(p), false, p)
  }
  // 既有例外不许被这次放宽挤掉。
  assert.equal(isConfinedSyncPath('chats/index.jsonl'), true)
  assert.equal(isConfinedSyncPath('timeline/2026-12-03/records.json'), true)
})

/* ============================================================ ACK-06 不重写 + backfill */

test('ACK-06 第二个周期：合法回执原样在场、不重投、不为它单独造提交', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1)
  const hostCalls = []
  const host = { prompt: async (request) => { hostCalls.push(request); return { accepted: true } } }
  const { phase } = deliveryPhase(workDir, t, { host })
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })

  const first = await runV2Cycle(cycleOptions(new FakeGit(), {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf(['chats/index.jsonl']),
  }))
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(first.chatPromptAck.written, 1)
  assert.equal(fs.files.get(ACK_REL), ACK_TEXT)
  assert.equal(hostCalls.length, 1)

  const git2 = new FakeGit()
  const second = await runV2Cycle(cycleOptions(git2, {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf([]),
  }))
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.equal(second.chatPrompt.alreadyDelivered, 1, '账本命中 ⇒ 第二轮不重投')
  assert.equal(hostCalls.length, 1, '宿主只被调用过一次')
  assert.equal(fs.files.get(ACK_REL), ACK_TEXT, '回执字节不变（不可重写）')
  assert.deepEqual(second.chatPromptAck, { written: 0, alreadyPresent: 1, invalid: 0, failed: 0 })
  assert.deepEqual(git2.writes(), [], '没有导出也没有别的写入 ⇒ 第二轮零提交，绝不为回执单独造提交')
})

test('ACK-07 backfill：上一轮已落账、回执文件缺席 ⇒ 这一轮按账本时刻补写', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1)
  const { phase, ledger } = deliveryPhase(workDir, t)
  const recorded = await ledger.record(SESSION, TP1, NOW_MS)
  assert.equal(recorded.ok, true)
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions(git, {
    fs,
    chatPrompt: { run: () => phase.run() },
    chatExport: exportPortOf([]),
  }))

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.chatPrompt.alreadyDelivered, 1)
  assert.equal(fs.files.get(ACK_REL), ACK_TEXT, '补写的回执 deliveredAt 取账本记录时刻')
  assert.deepEqual(result.chatPromptAck, { written: 1, alreadyPresent: 0, invalid: 0, failed: 0 })
  assert.deepEqual(git.writes().find((c) => c[0] === 'add')[1], [ACK_REL], '只有回执要写时它单独成一笔提交')
  assert.equal(git.writes().filter((c) => c[0] === 'commit').length, 1)
})

// 源码旁证：读侧规格文件必须在 dist 里（本文件 import 失败即红，这里只做文件存在性补钉）。
test('ACK-08 dist/chats/promptAcks.js 真实存在且被 cycle 收容谓词引用', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const cycleDist = readFileSync(path.join(here, '..', 'dist', 'sync', 'cycle.js'), 'utf8')
  assert.equal(cycleDist.includes('promptAcks'), true, 'cycle 必须引用回执模块（不是在周期里另拼路径）')
})
