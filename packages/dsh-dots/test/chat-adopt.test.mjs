/**
 * b40 / mod-chat-declaration：声明**采纳相位**与周期接线的单测（ADP-01…）。
 *
 * 被测对象（前置：packages/dsh-dots 下 `node scripts/build.mjs`）：
 *   dist/chats/adopt.js         → 相位、冻结码表、宿主适配器
 *   dist/chats/declarations.js  → 声明文本构造（夹具用）
 *   dist/sync/cycle.js          → `chatAdopt` 端口、空视图、路径收容
 *
 * 全部夹具落在系统临时目录（mkdtemp），不联网、不碰真实 `~/.dsh`、**不创建任何真实会话**
 * （宿主一律是记录调用的假对象）。实证的正是"零写入 + 幂等 + 冻结码"这几件事。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

import {
  CHAT_ADOPT_CODE,
  CHAT_ADOPT_CODE_TEXT,
  adoptCodeOfHostError,
  chatAdoptLineOf,
  createChatAdoptPhase,
  hostSessionAdopterOf,
} from '../dist/chats/adopt.js'
import { declarationPathOf, declarationTextOf } from '../dist/chats/declarations.js'
import { statePaths } from '../dist/engine/paths.js'
import { LocalStateStore } from '../dist/engine/settings.js'
import { createRpcService } from '../dist/rpc.js'
import { V2SyncRuntime } from '../dist/sync/bootstrap.js'
import { FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'
import { CHAT_ADOPT_EMPTY_VIEW, isConfinedSyncPath, runV2Cycle } from '../dist/sync/cycle.js'

/* ------------------------------------------------------------------ 夹具 */

const NOW_MS = 1796296628993
const ID = 'tab-0123456789abcdef'
const ID2 = 'tab-fedcba9876543210'
const ID3 = 'tab-0011223344556677'

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-chat-adopt-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响断言 */
    }
  })
  return dir
}

function declarationDir(workDir) {
  const dir = path.join(workDir, 'chat-declarations')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 落一条声明文件，返回写入的字节与绝对路径。 */
function writeDeclaration(workDir, id, overrides = {}) {
  const dir = declarationDir(workDir)
  const abs = path.join(dir, `${id}.json`)
  const bytes = overrides.text ?? declarationTextOf({
    id,
    title: overrides.title ?? '周报提纲',
    kind: overrides.kind ?? 'chat',
    createdAt: overrides.createdAt ?? NOW_MS,
    origin: 'tablet',
    messageCount: 0,
    sha256: '',
  })
  writeFileSync(abs, bytes, 'utf8')
  return { abs, bytes }
}

/** 目录快照（相对路径 → 字节）：用于证明相位**零写入**。 */
function tree(workDir) {
  const out = {}
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(abs, rel)
      else out[rel] = readFileSync(abs, 'utf8')
    }
  }
  walk(workDir, '')
  return out
}

/**
 * 记录调用的假宿主：默认按请求建会话（返回**同一个** id 与 preset），rename 成功。
 * `create` / `rename` 可以用 options 覆盖成抛错或返回别的东西。
 */
function fakeHost(options = {}) {
  const calls = []
  const sessions = new Map()
  const host = {
    async create(request) {
      calls.push(['create', request])
      if (typeof options.create === 'function') return options.create(request, calls)
      const preset = options.preset ?? request.agentPreset
      sessions.set(request.sessionId, { preset, title: '' })
      return { sessionId: request.sessionId, agentPreset: preset }
    },
    async rename(request) {
      calls.push(['rename', request])
      if (typeof options.rename === 'function') return options.rename(request, calls)
      const session = sessions.get(request.sessionId)
      if (session !== undefined) session.title = request.title
      return { ok: true }
    },
  }
  return {
    host,
    calls,
    sessions,
    creates: () => calls.filter((call) => call[0] === 'create'),
    renames: () => calls.filter((call) => call[0] === 'rename'),
  }
}

/** 本机"没有这个会话"的端口。 */
const NO_LOCAL = async () => false

function phaseOf(workDir, host, extra = {}) {
  return createChatAdoptPhase({
    workDir,
    host,
    hasLocalSession: extra.hasLocalSession ?? NO_LOCAL,
    now: extra.now ?? (() => NOW_MS),
    ...(extra.latch === undefined ? {} : { latch: extra.latch }),
    ...(extra.readText === undefined ? {} : { readText: extra.readText }),
  })
}

function errorWithCode(code, message = 'host text') {
  const error = new Error(message)
  error.code = code
  return error
}

/* ============================================================ ADP-01 空态 */

test('ADP-01 声明目录不存在 ⇒ 零计数、零宿主调用、不抛', async (t) => {
  const workDir = tempDir(t)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.deepEqual(outcome, {
    declared: 0, adopted: 0, skipped: 0, failed: 0, deferred: 0,
    codes: {}, lastCode: '', lastAt: 0,
  })
  assert.deepEqual(fake.calls, [])
})

test('ADP-02 空目录（存在但没有文件）⇒ 同样零计数', async (t) => {
  const workDir = tempDir(t)
  declarationDir(workDir)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.declared, 0)
  assert.deepEqual(fake.calls, [])
})

/* ============================================================ ADP-03 正向采纳 */

test('ADP-03 一条 chat 声明 ⇒ 建会话 + rename，计数 exact，**零写入**', async (t) => {
  const workDir = tempDir(t)
  const written = writeDeclaration(workDir, ID, { title: '周报提纲' })
  const fake = fakeHost()
  const before = tree(workDir)

  const outcome = await phaseOf(workDir, fake.host).run()

  assert.deepEqual(outcome, {
    declared: 1, adopted: 1, skipped: 0, failed: 0, deferred: 0,
    codes: {}, lastCode: '', lastAt: 0,
  })
  // 宿主入参逐字：只有 sessionId + agentPreset（不带 cwd / workspaceId / preset 之外的任何东西）。
  assert.deepEqual(fake.creates(), [['create', { sessionId: ID, agentPreset: 'chat' }]])
  assert.deepEqual(fake.renames(), [['rename', { sessionId: ID, title: '周报提纲' }]])
  // 相位零写入：目录树逐字节不变（没有回执、没有判决文件、没有临时文件）。
  assert.deepEqual(tree(workDir), before)
  assert.equal(readFileSync(written.abs, 'utf8'), written.bytes)
})

test('ADP-04 kind=dots ⇒ agentPreset 逐字 dots（唯一映射）', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID2, { kind: 'dots', title: 'dots 会话' })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.adopted, 1)
  assert.deepEqual(fake.creates(), [['create', { sessionId: ID2, agentPreset: 'dots' }]])
})

test('ADP-05 顺序确定：文件名字节升序，多条声明全部尝试（无每轮配额）', async (t) => {
  const workDir = tempDir(t)
  for (const id of [ID3, ID, ID2]) writeDeclaration(workDir, id)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.declared, 3)
  assert.equal(outcome.adopted, 3)
  assert.deepEqual(fake.creates().map((call) => call[1].sessionId), [ID3, ID, ID2].sort())
})

/* ============================================================ ADP-06 幂等（三条机制） */

test('ADP-06 双跑幂等：第一条建一次、第二条 skipped，rename 只发生一次', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const fake = fakeHost()
  // 机制①：本机已有该会话（第一次 run 之后宿主里就有了）。
  const latch = new Map()
  const hasLocalSession = async (id) => fake.sessions.has(id)
  const first = await phaseOf(workDir, fake.host, { hasLocalSession, latch }).run()
  const second = await phaseOf(workDir, fake.host, { hasLocalSession, latch }).run()
  assert.equal(first.adopted, 1)
  assert.deepEqual(second, {
    declared: 1, adopted: 0, skipped: 1, failed: 0, deferred: 0,
    codes: {}, lastCode: '', lastAt: 0,
  })
  assert.equal(fake.creates().length, 1, '第二条绝不能再建一个会话')
  assert.equal(fake.renames().length, 1)
})

test('ADP-07 机制③：create 返回**不同 id** ⇒ E_SESSION_ID_TAKEN 且绝不 rename', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const fake = fakeHost({
    create: async () => ({ sessionId: 'session-other-id', agentPreset: 'chat' }),
  })
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.adopted, 0)
  assert.equal(outcome.failed, 1)
  assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.ID_TAKEN]: 1 })
  assert.equal(outcome.lastCode, CHAT_ADOPT_CODE.ID_TAKEN)
  assert.deepEqual(fake.renames(), [], '返回的 id 与声明不同，绝不许 rename 别人的会话')
})

/* ============================================================ ADP-08 preset 复核 */

test('ADP-08 返回 preset 与声明不符 ⇒ E_SESSION_PRESET_MISMATCH 且不 rename', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID, { kind: 'dots' })
  const fake = fakeHost({ create: async (request) => ({ sessionId: request.sessionId, agentPreset: 'chat' }) })
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.failed, 1)
  assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.PRESET_MISMATCH]: 1 })
  assert.deepEqual(fake.renames(), [])
})

test('ADP-09 返回 preset 与声明相同 ⇒ 正常采纳；未回报 preset ⇒ 不据此判失败', async (t) => {
  for (const created of [
    { sessionId: ID, agentPreset: 'chat' },
    { sessionId: ID },
    { sessionId: ID, agentPreset: 42 },
  ]) {
    const workDir = tempDir(t)
    writeDeclaration(workDir, ID)
    const fake = fakeHost({ create: async () => created })
    const outcome = await phaseOf(workDir, fake.host).run()
    assert.equal(outcome.adopted, 1, JSON.stringify(created))
    assert.equal(fake.renames().length, 1)
  }
})

/* ============================================================ ADP-10 错误分类与短路 */

test('ADP-10 系统性原因短路：一次尝试、其余 deferred、只记一个码', async (t) => {
  const workDir = tempDir(t)
  for (const id of [ID, ID2, ID3]) writeDeclaration(workDir, id)
  const fake = fakeHost({ create: async () => { throw errorWithCode('agent-preset/not-found', 'preset text') } })
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.declared, 3)
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.deferred, 2)
  assert.equal(outcome.adopted, 0)
  assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.PRESET_UNKNOWN]: 1 })
  assert.equal(fake.creates().length, 1, '系统性原因只需一次尝试')
})

test('ADP-11 按 id 的原因**不**短路：三条各自尝试，坏的两条不挡住好的', async (t) => {
  const workDir = tempDir(t)
  for (const id of [ID, ID2, ID3]) writeDeclaration(workDir, id)
  const fake = fakeHost({
    create: async (request) => {
      if (request.sessionId === ID3) throw errorWithCode('session/conflict')
      if (request.sessionId === ID) throw errorWithCode('session/agent-busy')
      return { sessionId: request.sessionId, agentPreset: request.agentPreset }
    },
  })
  const latch = new Map()
  const outcome = await phaseOf(workDir, fake.host, { latch }).run()
  assert.equal(outcome.deferred, 0, '按 id 的原因绝不能短路整轮')
  assert.equal(outcome.adopted, 1)
  assert.equal(outcome.failed, 2)
  assert.deepEqual(outcome.codes, {
    [CHAT_ADOPT_CODE.ID_CONFLICT]: 1,
    [CHAT_ADOPT_CODE.ID_TAKEN]: 1,
  })
  assert.equal(fake.creates().length, 3)
})

test('ADP-12 宿主码 → 冻结码的映射表（含 agent-preset/conflict）', () => {
  const cases = [
    ['agent-preset/not-found', CHAT_ADOPT_CODE.PRESET_UNKNOWN],
    ['agent-preset/invalid', CHAT_ADOPT_CODE.PRESET_INVALID],
    ['agent-preset/conflict', CHAT_ADOPT_CODE.PRESET_MISMATCH],
    ['gateway/internal', CHAT_ADOPT_CODE.HOST_INTERNAL],
    ['session/conflict', CHAT_ADOPT_CODE.ID_CONFLICT],
    ['session/agent-busy', CHAT_ADOPT_CODE.ID_TAKEN],
    ['something/else', CHAT_ADOPT_CODE.CREATE_FAILED],
    [CHAT_ADOPT_CODE.TITLE_NOT_APPLIED, CHAT_ADOPT_CODE.TITLE_NOT_APPLIED],
  ]
  for (const [hostCode, expected] of cases) {
    assert.equal(adoptCodeOfHostError(errorWithCode(hostCode)), expected, hostCode)
  }
  // 没有 code / 不是字符串 / 抛的不是对象 ⇒ 兜底码（绝不猜）。
  assert.equal(adoptCodeOfHostError(new Error('x')), CHAT_ADOPT_CODE.CREATE_FAILED)
  assert.equal(adoptCodeOfHostError({ code: 42 }), CHAT_ADOPT_CODE.CREATE_FAILED)
  assert.equal(adoptCodeOfHostError(null), CHAT_ADOPT_CODE.CREATE_FAILED)
  assert.equal(adoptCodeOfHostError('boom'), CHAT_ADOPT_CODE.CREATE_FAILED)
})

test('ADP-13 host=null ⇒ E_HOST_UNAVAILABLE + 剩余 deferred，绝不抛', async (t) => {
  const workDir = tempDir(t)
  for (const id of [ID, ID2]) writeDeclaration(workDir, id)
  const outcome = await phaseOf(workDir, null).run()
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.deferred, 1)
  assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.HOST_UNAVAILABLE]: 1 })
})

test('ADP-14 create 没返回可用 id ⇒ E_SESSION_ID_UNUSABLE 且不 rename', async (t) => {
  for (const created of [{}, { sessionId: '' }, { sessionId: 42 }, null]) {
    const workDir = tempDir(t)
    writeDeclaration(workDir, ID)
    const fake = fakeHost({ create: async () => created })
    const outcome = await phaseOf(workDir, fake.host).run()
    assert.equal(outcome.failed, 1, JSON.stringify(created))
    assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.ID_UNUSABLE]: 1 })
    assert.deepEqual(fake.renames(), [])
  }
})

/* ============================================================ ADP-15 rename 不是失败 */

test('ADP-15 rename 缺席 / 抛错 ⇒ 仍算采纳，只记 E_TITLE_NOT_APPLIED 说明', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const noRename = { create: async (request) => ({ sessionId: request.sessionId, agentPreset: 'chat' }) }
  const first = await phaseOf(workDir, noRename).run()
  assert.equal(first.adopted, 1, '会话确实建好了：rename 缺席不是失败')
  assert.deepEqual(first.codes, { [CHAT_ADOPT_CODE.TITLE_NOT_APPLIED]: 1 })

  const workDir2 = tempDir(t)
  writeDeclaration(workDir2, ID2)
  const fake = fakeHost({ rename: async () => { throw errorWithCode('whatever') } })
  const second = await phaseOf(workDir2, fake.host).run()
  assert.equal(second.adopted, 1)
  assert.deepEqual(second.codes, { [CHAT_ADOPT_CODE.TITLE_NOT_APPLIED]: 1 })
})

/* ============================================================ ADP-16 坏文件 */

test('ADP-16 坏 JSON / 文件名与文档 id 不符 ⇒ E_DECLARATION_INVALID，绝不碰宿主', async (t) => {
  const workDir = tempDir(t)
  // ① 坏 JSON
  writeDeclaration(workDir, ID, { text: '{not json\n' })
  const fake = fakeHost()
  const first = await phaseOf(workDir, fake.host).run()
  assert.equal(first.failed, 1)
  assert.deepEqual(first.codes, { [CHAT_ADOPT_CODE.DECLARATION_INVALID]: 1 })
  assert.deepEqual(fake.calls, [])

  // ② 文件名 id 与文档 id 不一致
  const workDir2 = tempDir(t)
  const dir = declarationDir(workDir2)
  writeFileSync(path.join(dir, `${ID}.json`), declarationTextOf({
    id: ID2, title: 't', kind: 'chat', createdAt: NOW_MS, origin: 'tablet', messageCount: 0, sha256: '',
  }), 'utf8')
  const fake2 = fakeHost()
  const second = await phaseOf(workDir2, fake2.host).run()
  assert.equal(second.failed, 1)
  assert.deepEqual(second.codes, { [CHAT_ADOPT_CODE.DECLARATION_INVALID]: 1 })
  assert.deepEqual(fake2.calls, [])
})

test('ADP-17 文档 id 越出命名空间 ⇒ 坏声明，绝不调宿主（安全边界）', async (t) => {
  const workDir = tempDir(t)
  const dir = declarationDir(workDir)
  // 文件名合法（tab-…），内容却自称别人的会话 id（session-… / ../x）：必须 fail-closed，
  // 否则一条伪造声明就能让插件去 rename 一个已存在的工作会话。
  for (const forged of [`session-${'0'.repeat(16)}`, '../x', `tab-${'A'.repeat(16)}`]) {
    writeFileSync(path.join(dir, `${ID}.json`), `{"id":"${forged}","title":"t","kind":"chat","createdAt":1,"origin":"tablet","messageCount":0,"sha256":""}\n`, 'utf8')
    const fake = fakeHost()
    const outcome = await phaseOf(workDir, fake.host).run()
    assert.equal(outcome.failed, 1, forged)
    assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.DECLARATION_INVALID]: 1 })
    assert.deepEqual(fake.calls, [], `伪造 id ${forged} 绝不许触达宿主`)
  }
})

test('ADP-18 非声明文件名（临时残片 / README / 大写 / 15-17 位）一律**忽略**，不计数也不失败', async (t) => {
  const workDir = tempDir(t)
  const dir = declarationDir(workDir)
  const strays = [
    `${ID}.json.tmp-1796296628993`,
    `${ID}.json.tmp-123`,
    'README.md',
    'notes.txt',
    `session-${'0'.repeat(16)}.json`,
    `tab-${'A'.repeat(16)}.json`,
    `tab-${'0'.repeat(15)}.json`,
    `tab-${'0'.repeat(17)}.json`,
    'tab-.json',
    '.json',
  ]
  for (const name of strays) writeFileSync(path.join(dir, name), 'garbage', 'utf8')
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.deepEqual(outcome, {
    declared: 0, adopted: 0, skipped: 0, failed: 0, deferred: 0,
    codes: {}, lastCode: '', lastAt: 0,
  }, '残片不许抬 E_DECLARATION_INVALID')
  assert.deepEqual(fake.calls, [])

  // 对照组：同一个目录里放一条合法声明，只有它被处理。
  writeDeclaration(workDir, ID)
  const second = await phaseOf(workDir, fake.host).run()
  assert.equal(second.declared, 1)
  assert.equal(second.adopted, 1)
})

/* ============================================================ ADP-19 已发布的事实 */

test('ADP-19 chats/index.jsonl 已有该 id ⇒ skipped，绝不建会话、字节不变', async (t) => {
  const workDir = tempDir(t)
  const written = writeDeclaration(workDir, ID)
  mkdirSync(path.join(workDir, 'chats'), { recursive: true })
  const indexRel = 'chats/index.jsonl'
  const indexBytes = `{"id":"${ID}","title":"旧标题","updatedAt":"2026-12-03T00:00:00.000Z","messageCount":4,"sha256":"abc"}\n`
  writeFileSync(path.join(workDir, indexRel), indexBytes, 'utf8')
  const before = tree(workDir)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.skipped, 1)
  assert.equal(outcome.adopted, 0)
  assert.deepEqual(fake.calls, [], '已发布的事实不能被一个空转写覆盖')
  assert.deepEqual(tree(workDir), before)
  assert.equal(readFileSync(written.abs, 'utf8'), written.bytes)
  assert.equal(readFileSync(path.join(workDir, indexRel), 'utf8'), indexBytes)
})

test('ADP-20 chats/<id>/session.jsonl 已存在 ⇒ skipped；坏 index 行不影响判定', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  mkdirSync(path.join(workDir, 'chats', ID), { recursive: true })
  writeFileSync(path.join(workDir, 'chats', ID, 'session.jsonl'), '{"type":"session"}\n', 'utf8')
  mkdirSync(path.join(workDir, 'chats'), { recursive: true })
  writeFileSync(path.join(workDir, 'chats', 'index.jsonl'), 'not json\n{"id":"other"}\n', 'utf8')
  const before = tree(workDir)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.skipped, 1)
  assert.deepEqual(fake.calls, [])
  assert.deepEqual(tree(workDir), before)
})

/* ============================================================ ADP-21 按 id 闩 */

test('ADP-21 按 id 的失败每进程只尝试一次：N 条坏声明第二轮 0 次宿主调用', async (t) => {
  const workDir = tempDir(t)
  for (const id of [ID, ID2, ID3]) writeDeclaration(workDir, id)
  const fake = fakeHost({ create: async () => { throw errorWithCode('session/conflict') } })
  const latch = new Map()
  const first = await phaseOf(workDir, fake.host, { latch }).run()
  assert.equal(first.failed, 3)
  assert.deepEqual(first.codes, { [CHAT_ADOPT_CODE.ID_CONFLICT]: 3 })
  assert.equal(fake.creates().length, 3)

  const second = await phaseOf(workDir, fake.host, { latch }).run()
  assert.equal(fake.creates().length, 3, '闩住之后第二轮不许再碰宿主')
  assert.equal(second.failed, 3, '声明仍然未完成：计数照实上报')
  assert.deepEqual(second.codes, { [CHAT_ADOPT_CODE.ID_CONFLICT]: 3 })
  assert.equal(latch.size, 3)
})

test('ADP-22 成功采纳不入闩：新声明继续被采纳（没有每轮/每进程成功上限）', async (t) => {
  const workDir = tempDir(t)
  const fake = fakeHost()
  const latch = new Map()
  // 机制①（本机已有该会话）由假宿主自己的会话表提供；闩只收按 id 的**失败**。
  const hasLocalSession = async (id) => fake.sessions.has(id)
  const outcomes = []
  for (const id of [ID, ID2, ID3]) {
    writeDeclaration(workDir, id)
    outcomes.push(await phaseOf(workDir, fake.host, { hasLocalSession, latch }).run())
  }
  assert.deepEqual(outcomes.map((outcome) => outcome.adopted), [1, 1, 1])
  // 第二轮起之前采纳过的被跳过（机制①），只有新的一条被采纳。
  assert.deepEqual(outcomes.map((outcome) => outcome.skipped), [0, 1, 2])
  assert.equal(fake.creates().length, 3)
  assert.equal(latch.size, 0, '成功绝不入闩')
})

/* ============================================================ ADP-23 端口抛错 */

test('ADP-23 hasLocalSession 抛错（扫描失败）⇒ 零 create、不编造码、文件留到下一轮，下一轮仍能采纳', async (t) => {
  const workDir = tempDir(t)
  const written = writeDeclaration(workDir, ID)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, {
    hasLocalSession: async () => { throw new Error('scan failed') },
  }).run()
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.adopted, 0)
  assert.equal(outcome.lastCode, '', '端口抛错不该编造一个码')
  assert.deepEqual(outcome.codes, {})
  assert.deepEqual(fake.calls, [], '一次失败的扫描不是"本机没有该会话"的证据：绝不建会话')
  // 声明原样留在原地（零写入），所以下一轮还能再试。
  assert.equal(readFileSync(written.abs, 'utf8'), written.bytes)

  const healthy = fakeHost()
  const retry = await phaseOf(workDir, healthy.host).run()
  assert.equal(retry.adopted, 1, '留到下一轮的声明必须仍能被采纳')
  assert.equal(healthy.creates().length, 1)
})

test('ADP-41 生产探针不吞扫描失败（源码守卫）：失败必须传播给相位的 catch，绝不返回空集', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.join(here, '..', 'dist', 'sync', 'bootstrap.js'), 'utf8')
  // 只取探针那一段：从 localSessionProbe 到 createChatAdoptPhase。
  const start = source.indexOf('localSessionProbe()')
  const end = source.indexOf('createChatAdoptPhase()')
  assert.ok(start > 0 && end > start, 'dist/sync/bootstrap.js 必须同时含探针与相位装配点')
  const region = source.slice(start, end)
  assert.equal(region.includes('.catch('), false, '扫描失败绝不能被 catch 成空集（会把"未知"当"不存在"而采纳）')
  assert.equal(region.includes('listLocalSessions'), true, '探针必须复用导出相位那套会话扫描')
})

test('ADP-24 坏时钟 / 好时钟：now 抛错只让 lastAt 为 0，绝不抛', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const fake = fakeHost({ create: async () => { throw errorWithCode('session/conflict') } })
  const outcome = await phaseOf(workDir, fake.host, { now: () => { throw new Error('clock') } }).run()
  assert.equal(outcome.lastCode, CHAT_ADOPT_CODE.ID_CONFLICT)
  assert.equal(outcome.lastAt, 0)
})

/* ============================================================ ADP-25 无宿主文本上屏 */

test('ADP-25 宿主原文 / 路径 / token 绝不出现在码、计数或面板行里', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const secret = 'ghp_TOKEN_LEAK_123456'
  const hostPath = 'C:/Users/someone/.dsh/sessions/x/session.v4.jsonl.zstd'
  const fake = fakeHost({
    create: async () => {
      throw errorWithCode(`weird/${secret}`, `${secret} at ${hostPath}`)
    },
  })
  const outcome = await phaseOf(workDir, fake.host).run()
  const serialized = JSON.stringify(outcome)
  assert.equal(serialized.includes(secret), false)
  assert.equal(serialized.includes(hostPath), false)
  assert.equal(serialized.includes('weird/'), false)
  assert.deepEqual(Object.keys(outcome.codes), [CHAT_ADOPT_CODE.CREATE_FAILED])
  // 面板行的每一个码都只来自冻结表，且括号里是码本身。
  for (const code of Object.keys(outcome.codes)) {
    assert.equal(Object.hasOwn(CHAT_ADOPT_CODE_TEXT, code), true, code)
    const line = chatAdoptLineOf(code)
    assert.equal(line.includes(secret), false)
    assert.equal(line.includes(hostPath), false)
    assert.equal(line, `${CHAT_ADOPT_CODE_TEXT[code]}（${code}）`)
  }
})

test('ADP-26 未知码的 chatAdoptLineOf 返回空串（绝不把未知文本当句子）', () => {
  assert.equal(chatAdoptLineOf(''), '')
  assert.equal(chatAdoptLineOf('E_NOT_A_REAL_CODE'), '')
  assert.equal(chatAdoptLineOf('token=abc'), '')
  assert.equal(chatAdoptLineOf(CHAT_ADOPT_CODE.ID_TAKEN), '该 id 已被占用，未接管（E_SESSION_ID_TAKEN）')
})

/* ============================================================ ADP-27 不变量 */

test('ADP-27 每个文件恰好落一个桶：declared === adopted + skipped + failed + deferred', async (t) => {
  const workDir = tempDir(t)
  // 1 条好的、1 条坏 JSON、1 条已发布（跳过）、1 条临时残片（忽略）。
  writeDeclaration(workDir, ID)
  writeDeclaration(workDir, ID2, { text: 'oops' })
  writeDeclaration(workDir, ID3)
  mkdirSync(path.join(workDir, 'chats'), { recursive: true })
  // 真正的五字段导出行（F-P3-5 之后"已发布"只认这种形状）：ID3 因此落 skipped 桶。
  writeFileSync(path.join(workDir, 'chats', 'index.jsonl'),
    `{"id":"${ID3}","title":"已导出","updatedAt":"2026-12-03T00:00:00.000Z","messageCount":1,"sha256":"abc123"}\n`, 'utf8')
  writeFileSync(path.join(workDir, 'chat-declarations', `${ID}.json.tmp-9`), 'x', 'utf8')
  const outcome = await phaseOf(workDir, fakeHost().host).run()
  assert.equal(outcome.declared, 3)
  assert.equal(outcome.adopted + outcome.skipped + outcome.failed + outcome.deferred, outcome.declared)
  assert.equal(outcome.adopted, 1)
  assert.equal(outcome.skipped, 1)
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.deferred, 0)
})

/* ============================================================ ADP-28 宿主适配器 */

test('ADP-28 hostSessionAdopterOf：服务缺席 / 没 create ⇒ E_HOST_UNAVAILABLE；rename 缺席 ⇒ 说明码', async () => {
  const absent = hostSessionAdopterOf(() => null)
  await assert.rejects(() => absent.create({ sessionId: ID, agentPreset: 'chat' }), (error) => {
    assert.equal(error.code, CHAT_ADOPT_CODE.HOST_UNAVAILABLE)
    return true
  })
  const noCreate = hostSessionAdopterOf(() => ({ prompt: async () => undefined }))
  await assert.rejects(() => noCreate.create({ sessionId: ID, agentPreset: 'chat' }), (error) => {
    assert.equal(error.code, CHAT_ADOPT_CODE.HOST_UNAVAILABLE)
    return true
  })

  const calls = []
  const controller = {
    async create(request) { calls.push(['create', request]); return { sessionId: request.sessionId, agentPreset: request.agentPreset } },
  }
  const adopter = hostSessionAdopterOf(() => controller)
  const created = await adopter.create({ sessionId: ID, agentPreset: 'chat' })
  assert.deepEqual(created, { sessionId: ID, agentPreset: 'chat' })
  assert.deepEqual(calls, [['create', { sessionId: ID, agentPreset: 'chat' }]])
  // rename 缺席：适配器抛带 E_TITLE_NOT_APPLIED 的错误（相位把它当说明，不当失败）。
  await assert.rejects(() => adopter.rename({ sessionId: ID, title: 't' }), (error) => {
    assert.equal(error.code, CHAT_ADOPT_CODE.TITLE_NOT_APPLIED)
    return true
  })
})

test('ADP-29 适配器每次调用都重新 lookup（宿主晚挂载也能用上）', async () => {
  let controller = null
  const adopter = hostSessionAdopterOf(() => controller)
  await assert.rejects(() => adopter.create({ sessionId: ID, agentPreset: 'chat' }))
  controller = { async create(request) { return { sessionId: request.sessionId } } }
  const created = await adopter.create({ sessionId: ID, agentPreset: 'chat' })
  assert.equal(created.sessionId, ID)
})

/* ============================================================ ADP-30 周期接线 */

/** 与 plugin-v2-cycle.test.mjs 同款内存端口（这里只放需要的兄弟实现）。 */
class MemFs {
  constructor(seed = {}) {
    this.files = new Map(Object.entries(seed))
  }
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
    this.failPush = options.failPush === true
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
  async pushMain(args) {
    this.calls.push(['push', args])
    if (this.failPush) throw new Error('push rejected by remote')
  }
  async aheadBehind() { return { ahead: 0, behind: 0 } }
  async aheadCommits() { return [] }
  writes() { return this.calls.filter((call) => ['add', 'commit', 'push'].includes(call[0])) }
}

class MemOutbox {
  constructor(entries = []) { this.entries = entries.slice(); this.saves = 0 }
  async load() { return this.entries.slice() }
  async save(entries) { this.saves += 1; this.entries = entries.slice() }
}

function cycleOptions(workDir, git, extra = {}) {
  return {
    days: [], git, fs: new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(), now: new Date(NOW_MS), ...extra,
  }
}

test('ADP-30 周期接端口：adopted>0、零提交、result.chatAdopt 带逐码计数', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const fake = fakeHost()
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions(workDir, git, { chatAdopt: phaseOf(workDir, fake.host) }))
  assert.equal(result.ok, true, JSON.stringify(result))
  // 采纳相位零写入 ⇒ 没有任何路径要提交，周期绝不 commit / push。
  assert.deepEqual(result.writtenPaths, [])
  assert.deepEqual(git.writes(), [])
  assert.deepEqual(result.chatAdopt, {
    declared: 1, adopted: 1, skipped: 0, failed: 0, deferred: 0, codes: {}, lastCode: '',
  })
  assert.equal(fake.creates().length, 1)
})

test('ADP-31 周期不接端口 ⇒ chatAdopt 是空视图（字段仍在，绝不是 undefined）', async (t) => {
  const workDir = tempDir(t)
  const result = await runV2Cycle(cycleOptions(workDir, new FakeGit()))
  assert.deepEqual(result.chatAdopt, CHAT_ADOPT_EMPTY_VIEW)
  assert.equal('chatAdopt' in result, true)
})

test('ADP-32 失败返回路径同样带 chatAdopt：导出阶段抛错 / push 被拒', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  const fake = fakeHost()
  // ① 导出阶段抛错（排在采纳之后）⇒ E_CHAT_EXPORT，采纳结果仍然上报。
  const exportThrows = {
    run: async () => { throw new Error('export boom') },
  }
  const first = await runV2Cycle(cycleOptions(workDir, new FakeGit(), {
    chatAdopt: phaseOf(workDir, fake.host), chatExport: exportThrows,
  }))
  assert.equal(first.ok, false)
  assert.equal(first.code, 'E_CHAT_EXPORT')
  assert.equal(first.chatAdopt.adopted, 1)
  assert.equal(first.chatAdopt.declared, 1)

  // ② push 被拒（导出阶段给出一条载荷，逼出唯一那次 commit + push）。
  const workDir2 = tempDir(t)
  writeDeclaration(workDir2, ID2)
  const pushGit = new FakeGit({ failPush: true })
  const exportPayload = { run: async () => ({ paths: ['chats/index.jsonl'], exported: 1, remaining: 0, truncated: 0, timedOut: false, reason: '' }) }
  const second = await runV2Cycle(cycleOptions(workDir2, pushGit, {
    chatAdopt: phaseOf(workDir2, fakeHost().host), chatExport: exportPayload,
  }))
  assert.equal(second.ok, false)
  assert.equal('chatAdopt' in second, true)
  assert.equal(second.chatAdopt.adopted, 1)
  assert.equal(second.chatAdopt.declared, 1)
})

test('ADP-33 端口自己抛错（违约）时周期带兜底计数，绝不把时间线同步带崩', async (t) => {
  const workDir = tempDir(t)
  const broken = { run: async () => { throw new Error('port violated its contract') } }
  const result = await runV2Cycle(cycleOptions(workDir, new FakeGit(), { chatAdopt: broken }))
  assert.equal(result.ok, true)
  assert.equal(result.chatAdopt.failed, 1)
  assert.deepEqual(result.chatAdopt.codes, {})
})

test('ADP-34 dist/sync/cycle.js 里不再有 chatCreate / isConfinedChatAckPath（删除无残留）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.join(here, '..', 'dist', 'sync', 'cycle.js'), 'utf8')
  // 注释里可以解释"为什么不再有这个例外"，但符号与导入绝不能复活。
  assert.equal(/\bchatCreate\b/.test(source), false)
  assert.equal(source.includes('isConfinedChatAckPath'), false)
  assert.equal(source.includes("from '../chats/requests.js'"), false)
  assert.equal(source.includes("from '../chats/createChat.js'"), false)
})

/* ============================================================ ADP-35 路径收容 */

test('ADP-35 isConfinedSyncPath：ack 例外已删除，声明目录**不**收容（评审 §0）', () => {
  assert.equal(isConfinedSyncPath('chats/index.jsonl'), true)
  assert.equal(isConfinedSyncPath('timeline/2026-12-03/records.json'), true)
  // 请求/回执路径整体删除：不再有任何例外。
  assert.equal(isConfinedSyncPath('chat-requests/cr-0123456789abcdef.ack.json'), false)
  assert.equal(isConfinedSyncPath('chat-requests/cr-0123456789abcdef.json'), false)
  // 声明目录刻意不放宽：平板提交没有 v2 尾注，永远不可能被认成"我们的领先提交"。
  assert.equal(isConfinedSyncPath(`chat-declarations/${ID}.json`), false)
  // 既有拒绝面逐字不变。
  assert.equal(isConfinedSyncPath('chats/x/meta.json'), false)
  assert.equal(isConfinedSyncPath('devices/x/y.jsonl'), false)
  assert.equal(isConfinedSyncPath('../x'), false)
  assert.equal(isConfinedSyncPath(''), false)
})

test('ADP-36 声明路径与相位使用的目录一致（declarationPathOf 与磁盘布局同源）', async (t) => {
  const workDir = tempDir(t)
  const written = writeDeclaration(workDir, ID)
  assert.equal(path.relative(workDir, written.abs).split(path.sep).join('/'), declarationPathOf(ID))
})

/* ============================================================ ADP-37 面板 / state.json */

test('ADP-37 getState 透传采纳行与逐码计数；非冻结码被过滤，不注入端口时空值', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-adopt-rpc-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const line = chatAdoptLineOf(CHAT_ADOPT_CODE.ID_TAKEN)
  const service = createRpcService({
    homeDir: home,
    allowLocalRepo: true,
    chatAdoptStatus: () => ({
      line,
      codes: { [CHAT_ADOPT_CODE.ID_TAKEN]: 2, TOKEN_LEAK_123: 1, E_NOT_A_REAL_CODE: 3 },
    }),
  })
  t.after(async () => { await service.dispose() })
  const res = await service.handleRpc({ action: 'getState' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.data.status.chatAdoptLine, '该 id 已被占用，未接管（E_SESSION_ID_TAKEN）')
  assert.deepEqual(res.data.status.chatAdoptCodes, { [CHAT_ADOPT_CODE.ID_TAKEN]: 2 })
  assert.equal(JSON.stringify(res.data).includes('TOKEN_LEAK_123'), false)

  // 没注入端口（旧宿主 / 没跑过）：两个字段都是空值，面板据此不渲染。
  const bare = createRpcService({ homeDir: home, allowLocalRepo: true })
  t.after(async () => { await bare.dispose() })
  const bareRes = await bare.handleRpc({ action: 'getState' })
  assert.equal(bareRes.ok, true)
  assert.equal(bareRes.data.status.chatAdoptLine, '')
  assert.deepEqual(bareRes.data.status.chatAdoptCodes, {})
})

test('ADP-39 面板采纳行（真实 dist/client.js）：一行一个冻结原因，中英各自翻译，没有码就不渲染', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const pkgDir = path.resolve(here, '..')
  const zh = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'))
  const en = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8'))
  const translatorOf = (dict) => (key, vars) => {
    let text = dict[key] ?? key
    if (vars) text = text.replace(/\{([a-zA-Z0-9_]+)\}/g, (all, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : all))
    return text
  }

  // 用真实 dist/client.js 取出渲染接缝（与 panel-status-truth.test.mjs 同一套宿主桩）。
  let captured = null
  const previous = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(cfg) { captured = cfg } } }
  try {
    await import(pathToFileURL(path.join(pkgDir, 'dist', 'client.js')).href)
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
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    locale: { register() { return () => {} }, bind() { return () => undefined } },
    slots: { inject(_name, cb) { cb(); return () => {} }, register(options, component) { if (options.name === 'settings.section') Panel = component; return () => {} } },
  }
  captured.factory((id) => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }).apply(ctx)
  assert.equal(typeof Panel?.chatAdoptLinesOf, 'function', 'client.js 必须暴露 chatAdoptLinesOf 测试接缝')
  const linesOf = Panel.chatAdoptLinesOf

  // 两个原因 ⇒ 两行，按码升序，一行一个（不是压成一句）。
  const status = {
    chatAdoptLine: '…',
    chatAdoptCodes: { [CHAT_ADOPT_CODE.ID_TAKEN]: 1, [CHAT_ADOPT_CODE.DECLARATION_INVALID]: 2 },
  }
  const zhLines = linesOf(status, translatorOf(zh))
  assert.deepEqual(zhLines, [
    '仓库里有一条读不懂的会话声明，已忽略（E_DECLARATION_INVALID）',
    '该 id 已被占用，未接管（E_SESSION_ID_TAKEN）',
  ])
  const enLines = linesOf(status, translatorOf(en))
  assert.equal(enLines.length, 2)
  assert.equal(enLines[1], 'That id is already taken; it was not adopted (E_SESSION_ID_TAKEN)')
  assert.notDeepEqual(enLines, zhLines, '英文界面必须显示英文文案')

  // 没有码 ⇒ 不渲染；只有未知码 ⇒ 退回服务端的冻结句（绝不显示码本身或空行）。
  assert.deepEqual(linesOf({ chatAdoptCodes: {} }, translatorOf(zh)), [])
  assert.deepEqual(linesOf({}, translatorOf(zh)), [])
  assert.deepEqual(linesOf(null, translatorOf(zh)), [])
  assert.deepEqual(linesOf({ chatAdoptCodes: { TOKEN_LEAK: 1 } }, translatorOf(zh)), [])
  assert.deepEqual(linesOf({ chatAdoptCodes: { E_NOT_REAL: 1 }, chatAdoptLine: '服务端冻结句（E_NOT_REAL）' }, translatorOf(zh)), ['服务端冻结句（E_NOT_REAL）'])
  // 每个冻结码都有本地化文案（中英都不回退成 key 本身）。
  for (const code of Object.keys(Panel.CHAT_ADOPT_CODE_KEYS)) {
    const line = linesOf({ chatAdoptCodes: { [code]: 1 } }, translatorOf(zh))[0]
    assert.equal(typeof line, 'string', code)
    assert.equal(line.includes(code), true, `${code} 的行必须带冻结码`)
    assert.equal(line.startsWith('lean.chatAdopt'), false, `${code} 的中文文案不能回退成 key`)
  }
})

test('ADP-44 无码失败不清掉已知原因（N1）：state.json 与面板保留上一条码；真干净才清除', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-adopt-record-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const store = new LocalStateStore(statePaths(home))
  // 上一轮的真因：一条 id 冲突（typed 码）。
  store.writeChatAdopt({ code: CHAT_ADOPT_CODE.ID_CONFLICT, at: 1, codes: { [CHAT_ADOPT_CODE.ID_CONFLICT]: 1 } })
  const stateFile = statePaths(home).stateFile
  const beforeBytes = readFileSync(stateFile, 'utf8')
  const runtime = new V2SyncRuntime({
    homeDir: home, allowLocalRepo: true, now: () => new Date(NOW_MS), markSynced: () => {},
  })
  // private 在编译产物里是普通方法：这里直接钉 recordChatAdopt 的判据。
  assert.equal(typeof runtime.recordChatAdopt, 'function')

  // ① 相位报 failed:1 但没有码（读取瞬时失败 / 本机扫描失败）⇒ 记录必须原样不动。
  runtime.recordChatAdopt({ declared: 1, adopted: 0, skipped: 0, failed: 1, deferred: 0, codes: {}, lastCode: '' })
  assert.equal(readFileSync(stateFile, 'utf8'), beforeBytes, '无码失败绝不许抹掉上一条已知码')
  assert.deepEqual(store.readChatAdopt(), { code: 'E_SESSION_ID_CONFLICT', at: 1, codes: { E_SESSION_ID_CONFLICT: 1 } })
  // 面板那一行仍然从持久记录恢复（不会因为一次无码失败变空）。
  assert.equal(runtime.statusBase().chatAdoptLine, chatAdoptLineOf(CHAT_ADOPT_CODE.ID_CONFLICT))

  // ② 真干净（failed:0、无码、无逐码计数）⇒ 清除。
  runtime.recordChatAdopt({ declared: 0, adopted: 1, skipped: 0, failed: 0, deferred: 0, codes: {}, lastCode: '' })
  assert.equal(store.readChatAdopt(), null)
  assert.equal(runtime.statusBase().chatAdoptLine, '')
})

test('ADP-42 读取瞬时失败 ≠ 坏内容（F-P2-1）：不落码、不入闩、下一轮照常采纳；确定性坏内容才入闩', async (t) => {
  // ① 第一次读抛错、第二次读成功：那条声明必须活到下一轮。
  const workDir = tempDir(t)
  const written = writeDeclaration(workDir, ID)
  const fake = fakeHost()
  const latch = new Map()
  let reads = 0
  const first = await phaseOf(workDir, fake.host, {
    latch,
    readText: async () => {
      reads += 1
      if (reads === 1) throw errorWithCode('EACCES', 'antivirus lock')
      return written.bytes
    },
  }).run()
  assert.equal(reads, 1)
  assert.equal(first.failed, 1)
  assert.equal(first.adopted, 0)
  assert.equal(first.lastCode, '', '读取失败不许编造 E_DECLARATION_INVALID')
  assert.deepEqual(first.codes, {}, '读取失败不许出现在逐码计数里（那会是一句假话）')
  assert.equal(latch.size, 0, '读取失败绝不许入闩')
  assert.deepEqual(fake.calls, [])
  assert.equal(readFileSync(written.abs, 'utf8'), written.bytes)

  // ② 同一个文件、下一个周期（真实 readFile）：照常采纳，且只建一次。
  const healthy = fakeHost()
  const second = await phaseOf(workDir, healthy.host, { latch }).run()
  assert.equal(second.adopted, 1, '留到下一轮的声明必须仍能被采纳')
  assert.equal(healthy.creates().length, 1)
  assert.equal(latch.size, 0)

  // ③ 对照组：确定性的坏内容**必须**入闩——同一份字节读一次就够，绝不每轮重读重报。
  const badDir = tempDir(t)
  writeDeclaration(badDir, ID2, { text: '{broken\n' })
  const badLatch = new Map()
  let badReads = 0
  const badHost = fakeHost()
  const badOutcomes = []
  for (let round = 0; round < 3; round += 1) {
    badOutcomes.push(await phaseOf(badDir, badHost.host, {
      latch: badLatch,
      readText: async (name) => {
        badReads += 1
        return readFileSync(path.join(badDir, 'chat-declarations', name), 'utf8')
      },
    }).run())
  }
  assert.equal(badReads, 1, '坏内容入闩后不该再被重读')
  assert.equal(badHost.creates().length, 0)
  assert.equal(badLatch.size, 1)
  for (const outcome of badOutcomes) {
    assert.deepEqual(outcome.codes, { [CHAT_ADOPT_CODE.DECLARATION_INVALID]: 1 })
    assert.equal(outcome.failed, 1)
  }
})

test('ADP-43 chats/index.jsonl 只认真正的导出投影行（F-P3-5）：只带 id 的外来行不算已发布', async (t) => {
  const workDir = tempDir(t)
  writeDeclaration(workDir, ID)
  writeDeclaration(workDir, ID2)
  mkdirSync(path.join(workDir, 'chats'), { recursive: true })
  // ID：只有"提到 id"的行（外来对象 + hide op 行）⇒ 仍然必须被采纳。
  // ID2：真正的五字段导出行 ⇒ skipped，零宿主调用。
  const indexBytes =
    `{"id":"${ID}","x":1}\n` +
    `{"op":"hide","id":"${ID}","at":1796296628993}\n` +
    `{"id":"${ID2}","title":"已导出","updatedAt":"2026-12-03T00:00:00.000Z","messageCount":4,"sha256":"abc123"}\n`
  writeFileSync(path.join(workDir, 'chats', 'index.jsonl'), indexBytes, 'utf8')
  const before = tree(workDir)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.declared, 2)
  assert.equal(outcome.adopted, 1, '只带 id 的外来行不得把声明降级成"已发布"')
  assert.equal(outcome.skipped, 1)
  assert.deepEqual(fake.creates().map((call) => call[1].sessionId), [ID])
  assert.deepEqual(outcome.codes, {})
  // 这段路径零写入：index 字节与声明字节都没变。
  assert.deepEqual(tree(workDir), before)

  // 对照组：把两条 id 都换成真正的五字段行 ⇒ 两条都必须被跳过（证明门不是"永远不跳过"）。
  const line = (id, sha) => `{"id":"${id}","title":"已导出","updatedAt":"2026-12-03T00:00:00.000Z","messageCount":2,"sha256":"${sha}"}\n`
  writeFileSync(path.join(workDir, 'chats', 'index.jsonl'), line(ID, 'def456') + line(ID2, 'abc123'), 'utf8')
  const skipHost = fakeHost()
  const skipOutcome = await phaseOf(workDir, skipHost.host).run()
  assert.equal(skipOutcome.declared, 2)
  assert.equal(skipOutcome.adopted, 0)
  assert.equal(skipOutcome.skipped, 2)
  assert.deepEqual(skipHost.calls, [])
})

test('ADP-40 更早的失败返回路径也带 chatAdopt：分支不符 / fetch 失败 / 坏 schema', async (t) => {
  // ① 分支不是 main：在任何写句柄之前就失败。
  const workDir = tempDir(t)
  const branchResult = await runV2Cycle(cycleOptions(workDir, new FakeGit({ branch: 'dev' })))
  assert.equal(branchResult.ok, false)
  assert.equal(branchResult.code, 'E_BRANCH_MISMATCH')
  assert.deepEqual(branchResult.chatAdopt, CHAT_ADOPT_EMPTY_VIEW)

  // ② fetch 抛错：同样是 failure() 返回，字段仍然在场。
  class FetchThrows extends FakeGit {
    async fetchMain() { this.calls.push(['fetch']); throw new Error('network down') }
  }
  const fetchResult = await runV2Cycle(cycleOptions(workDir, new FetchThrows()))
  assert.equal(fetchResult.ok, false)
  assert.equal('chatAdopt' in fetchResult, true)
  assert.deepEqual(fetchResult.chatAdopt, CHAT_ADOPT_EMPTY_VIEW)

  // ③ 未知 schema：任何写之前 typed 拒绝。
  const unknown = new MemFs({ 'timeline/schema.json': '{"schemaVersion":999}' })
  const schemaResult = await runV2Cycle({
    days: [], git: new FakeGit(), fs: unknown, outbox: new MemOutbox(), now: new Date(NOW_MS),
  })
  assert.equal(schemaResult.ok, false)
  assert.equal(schemaResult.code, 'E_SCHEMA_UNKNOWN')
  assert.deepEqual(schemaResult.chatAdopt, CHAT_ADOPT_EMPTY_VIEW)

  // 静态旁证：failure() 的默认值与成功字面量都必须写着 chatAdopt（防止以后有人漏掉一条返回路径）。
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.join(here, '..', 'dist', 'sync', 'cycle.js'), 'utf8')
  assert.equal(source.includes('chatAdopt: chatAdopt ??'), true, 'failure() 必须给 chatAdopt 兜底')
  assert.equal(/chatAdopt: chatAdoptView\b/.test(source), true, '成功字面量必须带 chatAdopt')
})

test('ADP-38 state.json 持久化 {code, at, codes}；坏值归一为空，绝不落宿主文本', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-adopt-state-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const store = new LocalStateStore(statePaths(home))
  assert.equal(store.readChatAdopt(), null, '没写过 = null')
  store.writeChatAdopt({ code: CHAT_ADOPT_CODE.ID_TAKEN, at: 1796296628993, codes: { [CHAT_ADOPT_CODE.ID_TAKEN]: 2 } })
  const stored = store.readChatAdopt()
  assert.deepEqual(stored, { code: 'E_SESSION_ID_TAKEN', at: 1796296628993, codes: { E_SESSION_ID_TAKEN: 2 } })
  // 落盘字节里只有冻结码与数字：没有宿主文本、没有路径。
  const bytes = readFileSync(statePaths(home).stateFile, 'utf8')
  assert.equal(bytes.includes('E_SESSION_ID_TAKEN'), true)
  assert.equal(bytes.includes('sessions/'), false)
  // 清除：null 写回后读回 null（不是 undefined / 不是空对象）。
  store.writeChatAdopt(null)
  assert.equal(store.readChatAdopt(), null)
  // 坏值（缺 at / 负时间 / 非对象）一律归零，绝不抛。
  store.writeChatAdopt({ code: 'E_X', at: -1, codes: { E_X: 1 } })
  assert.equal(store.readChatAdopt(), null)
  store.writeChatAdopt({ code: 42, at: 1, codes: {} })
  assert.equal(store.readChatAdopt(), null)
  store.writeChatAdopt('nope')
  assert.equal(store.readChatAdopt(), null)
})
