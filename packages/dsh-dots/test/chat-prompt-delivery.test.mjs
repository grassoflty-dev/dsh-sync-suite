/**
 * b50 / mod-plugin-chat-prompt-delivery：待发消息**模型 + 投递相位**的单测（PDL-01…）。
 *
 * 被测对象是编译产物 `dist/chats/prompts.js`、`dist/chats/promptDelivery.js` 与
 * `dist/sync/cycle.js` 的新阶段 1.45（前置：`node scripts/build.mjs`）。
 *
 * 钉住九件事：
 *  1. **字节固定**：`docs/CHAT-SEND-PATH.md` §2 的那一行逐字节读回（键序 `id,sessionId,text,createdAt,origin`
 *     + 紧凑 JSON + 恰好一个 LF），往返一致；
 *  2. **读比写严**：恰好五个键（多一个也拒）、`tp-` 命名空间、正文 trim 后 1..4000 且无 NUL、
 *     `createdAt` 整数 > 0、`origin` 逐字 `tablet`；
 *  3. **排序**：组按 sessionId 字节升序，组内按 `(createdAt, id)` 升序（同 ts 时按 id 字节序，稳定）；
 *  4. **组内停在前一条失败处**：后面的不越队，其它组不受影响；
 *  5. **同一个文件永不投两遍**：账本是 `(sessionId, promptId)` 的 record-on-success；
 *  6. **账本写失败**是独立的 `E_PROMPT_LEDGER_FAILED`（不把已投递说成未投递）；
 *  7. **非 `tab-` 拒收**（`E_PROMPT_SESSION_NOT_ALLOWED`）与**会话未就绪**（`E_PROMPT_SESSION_NOT_READY`
 *     只 deferred、不失败终结）；
 *  8. **零仓库写入**：`chat-prompts/**`、`chats/**`、`chat-declarations/**` 的字节一个不变；
 *  9. **`CycleResult.chatPrompt` 的形状**与阶段位置（1.4 之后、1.5 之前、唯一一次 commit/push 之前）。
 * 10. **R1**：单个待发消息读不出来 ⇒ `failed` + `E_PROMPT_QUEUE_UNREADABLE`，本组停住（PDL-51/52）。
 * 11. **R2**：事实文件不依赖时钟（`atMs: 0` 也是事实）、写不进去时本组停住（PDL-53/54）。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test, { after } from 'node:test'

import {
  CHAT_PROMPTS_DIR,
  CHAT_PROMPT_CODE,
  CHAT_PROMPT_CODE_TEXT,
  MAX_PROMPT_TEXT_LENGTH,
  PROMPT_ID_PATTERN,
  PROMPT_SESSION_ID_PATTERN,
  chatPromptLineOf,
  comparePrompts,
  groupPrompts,
  isChatPromptCode,
  isConfinedPromptPath,
  isPromptFileName,
  isPromptId,
  isPromptSessionId,
  ledgerHasPrompt,
  parsePrompt,
  parsePromptFile,
  promptPathOf,
  promptTextOf,
} from '../dist/chats/prompts.js'
import {
  createChatPromptDeliveryPhase,
  hostPromptControllerOf,
  promptCodeOfHostError,
} from '../dist/chats/promptDelivery.js'
import {
  PROMPT_PENDING_FILE,
  createPromptPendingGuard,
  decodePromptPending,
} from '../dist/chats/promptPendingGuard.js'
import { createPromptLedger } from '../dist/remote/promptLedger.js'
import { statePaths } from '../dist/engine/paths.js'
import { LocalStateStore } from '../dist/engine/settings.js'
import { createRpcService } from '../dist/rpc.js'
import { V2SyncRuntime } from '../dist/sync/bootstrap.js'
import { FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'
import { CHAT_PROMPT_EMPTY_VIEW, runV2Cycle } from '../dist/sync/cycle.js'

const NOW_MS = 1796296628993
const SESSION = 'tab-0123456789abcdef'
const SESSION2 = 'tab-fedcba9876543210'
const TP1 = 'tp-0000000000000001'
const TP2 = 'tp-0000000000000002'
const TP3 = 'tp-0000000000000003'
const TP4 = 'tp-0000000000000004'

/** `docs/CHAT-SEND-PATH.md` §2 的**逐字**一行（插件侧字节级基准）。 */
const FIXED_TEXT = '{"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcdef","text":"把周报提纲补成三段","createdAt":1796296628993,"origin":"tablet"}\n'

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-chat-prompt-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响断言 */
    }
  })
  return dir
}

/** 一条待发消息的规范文本。 */
function lineOf(id, sessionId, text, createdAt) {
  return promptTextOf({ id, sessionId, text, createdAt, origin: 'tablet' })
}

/** 落一条待发消息文件，返回写入的字节与绝对路径。 */
function writePrompt(workDir, sessionId, id, overrides = {}) {
  const dir = path.join(workDir, CHAT_PROMPTS_DIR, sessionId)
  mkdirSync(dir, { recursive: true })
  const abs = path.join(dir, `${id}.json`)
  const bytes = overrides.text ?? lineOf(
    overrides.docId ?? id,
    overrides.docSessionId ?? sessionId,
    overrides.body ?? '把周报提纲补成三段',
    overrides.createdAt ?? NOW_MS,
  )
  writeFileSync(abs, bytes, 'utf8')
  return { abs, bytes }
}

/** 目录快照（相对路径 → 字节）：用于证明相位**零仓库写入**。 */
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

/** 记录调用的假宿主：默认 `{accepted:true}`；可按 options 抛错 / 返回别的东西。 */
function fakeHost(options = {}) {
  const calls = []
  const host = {
    async prompt(request, signal) {
      calls.push([request, signal])
      if (typeof options.prompt === 'function') return options.prompt(request, signal, calls)
      return { accepted: true }
    },
  }
  return { host, calls }
}

/** 相位工厂：默认「本机有会话 / 账本在**仓库外**的临时目录 / 没有闩」。 */
let ledgerRoot = null
function defaultLedgerDir() {
  if (ledgerRoot === null) ledgerRoot = mkdtempSync(path.join(tmpdir(), 'dsh-chat-prompt-ledger-'))
  return ledgerRoot
}
after(() => {
  if (ledgerRoot === null) return
  try {
    rmSync(ledgerRoot, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响断言 */
  }
})

function phaseOf(workDir, host, extra = {}) {
  const ledger = extra.ledger ?? createPromptLedger({
    filePath: path.join(extra.ledgerDir ?? defaultLedgerDir(), `prompt-ledger-${Math.random().toString(16).slice(2)}.json`),
    now: () => NOW_MS,
  })
  return createChatPromptDeliveryPhase({
    workDir,
    host,
    ledger,
    hasLocalSession: extra.hasLocalSession ?? (async () => true),
    now: extra.now ?? (() => NOW_MS),
    ...(extra.latch === undefined ? {} : { latch: extra.latch }),
    ...(extra.deliveredUnledgered === undefined ? {} : { deliveredUnledgered: extra.deliveredUnledgered }),
    ...(extra.pendingGuard === undefined ? {} : { pendingGuard: extra.pendingGuard }),
    ...(extra.readText === undefined ? {} : { readText: extra.readText }),
    ...(extra.readDir === undefined ? {} : { readDir: extra.readDir }),
    ...(extra.statPath === undefined ? {} : { statPath: extra.statPath }),
  })
}

/** 「已投递、账本没写成」的仓库外事实文件（测试里每条用例一个临时目录）。 */
function pendingGuardOf(dir, now = () => NOW_MS) {
  return createPromptPendingGuard({ filePath: path.join(dir, PROMPT_PENDING_FILE), now })
}

/** 读出事实文件里的条目（文件不存在 ⇒ 空数组，坏内容 ⇒ null）。 */
function pendingEntriesOf(dir) {
  const file = path.join(dir, PROMPT_PENDING_FILE)
  if (!existsSync(file)) return []
  return decodePromptPending(readFileSync(file, 'utf8'))
}

/** 一条路径错误（带 node 的 code，供 readdir / stat 注入用）。 */
function pathErrorWithCode(code, message = 'injected fs failure') {
  const error = new Error(message)
  error.code = code
  return error
}

function errorWithCode(code, message = 'host text must not leak') {
  const error = new Error(message)
  error.code = code
  return error
}

/* ============================================================ PDL-01 字节固定 */

test('PDL-01 §2 的那一行逐字节读回：键序、紧凑 JSON、恰好一个 LF', () => {
  const doc = parsePrompt(FIXED_TEXT)
  assert.notEqual(doc, null, '§2 的规范行必须能被读回')
  assert.deepEqual(doc, {
    id: 'tp-0123456789abcdef',
    sessionId: 'tab-0123456789abcdef',
    text: '把周报提纲补成三段',
    createdAt: 1796296628993,
    origin: 'tablet',
  })
  // 写侧回写必须逐字节等于 §2 的字面量（不是"JSON.parse 之后看起来一样"）。
  assert.equal(promptTextOf(doc), FIXED_TEXT)
  // 键序必须逐字是契约顺序。
  const keys = [...FIXED_TEXT.matchAll(/"([a-zA-Z0-9]+)":/g)].map((match) => match[1])
  assert.deepEqual(keys, ['id', 'sessionId', 'text', 'createdAt', 'origin'])
  // 恰好一个 LF：没有 CR、没有第二个换行、没有 BOM。
  assert.equal(FIXED_TEXT.endsWith('\n'), true)
  assert.equal(FIXED_TEXT.endsWith('\n\n'), false)
  assert.equal(FIXED_TEXT.includes('\r'), false)
  assert.equal(FIXED_TEXT.charCodeAt(0) === 0xfeff, false)
  // 常量与 id 形状同源。
  assert.equal(CHAT_PROMPTS_DIR, 'chat-prompts')
  assert.equal(PROMPT_ID_PATTERN.test('tp-0123456789abcdef'), true)
  assert.equal(PROMPT_SESSION_ID_PATTERN.test(SESSION), true)
  assert.equal(MAX_PROMPT_TEXT_LENGTH, 4000)
})

test('PDL-02 promptTextOf 忽略 doc 上的额外字段（共享仓库只收五个键）', () => {
  const text = promptTextOf({ ...parsePrompt(FIXED_TEXT), targetPreset: 'chat', cwd: '/tmp/x' })
  assert.equal(text, FIXED_TEXT)
  assert.equal(text.includes('targetPreset'), false)
  assert.equal(text.includes('/tmp/x'), false)
})

/* ============================================================ PDL-03 命名空间与路径 */

test('PDL-03 tp- / tab- 命名空间：只认 16 位小写十六进制', () => {
  assert.equal(isPromptId(TP1), true)
  const badIds = [
    'tp-0123456789ABCDEF', `tp-${'0'.repeat(15)}`, `tp-${'0'.repeat(17)}`,
    `TP-${'0'.repeat(16)}`, 'tp-0123456789abcde', 'tp-0123456789abcdef0', `../${TP1}`,
    `${TP1}/../x`, '', 'tp-', 'cr-0123456789abcdef',
  ]
  for (const value of badIds) assert.equal(isPromptId(value), false, JSON.stringify(value))
  for (const value of [null, undefined, 0, 1, {}, [], true]) assert.equal(isPromptId(value), false, String(value))
  // 无 g 标志：连测两次结果不翻转。
  assert.equal(isPromptId(TP1), true)
  assert.equal(isPromptId(TP1), true)

  assert.equal(isPromptSessionId(SESSION), true)
  for (const value of ['session-0123456789abcdef', 'tab-0123456789ABCDEF', `tab-${'0'.repeat(15)}`, '', null, 0]) {
    assert.equal(isPromptSessionId(value), false, String(value))
  }

  assert.equal(promptPathOf(SESSION, TP1), `chat-prompts/${SESSION}/${TP1}.json`)
  assert.equal(promptPathOf('session-x', TP1), '', '非法会话 id 绝不拼路径')
  assert.equal(promptPathOf(SESSION, 'tp-X'), '')
})

test('PDL-04 isConfinedPromptPath 只接受唯一字面形状；isPromptFileName 只认 <tp-.json>', () => {
  assert.equal(isConfinedPromptPath(`chat-prompts/${SESSION}/${TP1}.json`), true)
  const rejects = [
    '', 'chat-prompts', 'chat-prompts/', `chat-prompts//${TP1}.json`,
    `chat-prompts/${SESSION}/./${TP1}.json`, `chat-prompts/${SESSION}/../${TP1}.json`,
    `chat-prompts/${SESSION}/sub/${TP1}.json`, `chats/${SESSION}/${TP1}.json`,
    `chat-prompts/session-0123456789abcdef/${TP1}.json`,
    `chat-prompts/${SESSION}/${TP1}.json.tmp`, `chat-prompts/${SESSION}/${TP1}.jsonx`,
    `chat-prompts\\${SESSION}\\${TP1}.json`, `/chat-prompts/${SESSION}/${TP1}.json`,
    `C:/chat-prompts/${SESSION}/${TP1}.json`, `chat-declarations/${SESSION}.json`,
  ]
  for (const value of rejects) assert.equal(isConfinedPromptPath(value), false, JSON.stringify(value))
  for (const value of [null, undefined, 0, {}, []]) assert.equal(isConfinedPromptPath(value), false, String(value))

  assert.equal(isPromptFileName(`${TP1}.json`), true)
  for (const name of [`${TP1}.json.tmp-1`, 'README.md', `${TP1}.JSON`, 'tp-1.json', '', null]) {
    assert.equal(isPromptFileName(name), false, String(name))
  }
})

/* ============================================================ PDL-05 读比写严 */

test('PDL-06 恰好五个键：多一个键拒、缺任一键拒（对照组：五键通过）', () => {
  const base = JSON.parse(FIXED_TEXT)
  for (const extra of [{ agentPreset: 'chat' }, { cwd: '/home/x' }, { targetInstance: 'i-1' }]) {
    assert.equal(parsePrompt(`${JSON.stringify({ ...base, ...extra })}\n`), null, JSON.stringify(extra))
  }
  for (const key of Object.keys(base)) {
    const without = { ...base }
    delete without[key]
    assert.equal(parsePrompt(`${JSON.stringify(without)}\n`), null, `缺 ${key} 必须拒绝`)
  }
  assert.notEqual(parsePrompt(FIXED_TEXT), null)
})

test('PDL-07 逐字段拒绝坏值；正文边界 1..4000 与 NUL', () => {
  const base = JSON.parse(FIXED_TEXT)
  const rejects = (patch, label) => {
    assert.equal(parsePrompt(`${JSON.stringify({ ...base, ...patch })}\n`), null, label)
  }
  rejects({ id: `tp-${'A'.repeat(16)}` }, '大写十六进制')
  rejects({ id: '../x' }, '相对路径')
  rejects({ id: 123 }, 'id 非字符串')
  rejects({ sessionId: '' }, '空会话 id')
  rejects({ sessionId: 42 }, '会话 id 非字符串')
  rejects({ text: '' }, '空正文')
  rejects({ text: '   ' }, '全空白正文')
  rejects({ text: 'a\u0000b' }, '含 NUL')
  rejects({ text: 42 }, '正文非字符串')
  rejects({ text: 'x'.repeat(MAX_PROMPT_TEXT_LENGTH + 1) }, '4001 字')
  rejects({ createdAt: 0 }, '时间 0')
  rejects({ createdAt: -1 }, '负时间')
  rejects({ createdAt: 1.5 }, '小数时间')
  rejects({ createdAt: '1796296628993' }, '字符串时间')
  rejects({ origin: 'desktop' }, 'origin 不是 tablet')
  rejects({ origin: true }, 'origin truthy 非字面量')
  // 对照组：4000 字通过；未 trim 的正文**是允许的**（逐字投递，只按 trim 后长度校验）。
  assert.notEqual(parsePrompt(`${JSON.stringify({ ...base, text: '字'.repeat(MAX_PROMPT_TEXT_LENGTH) })}\n`), null)
  const padded = parsePrompt(`${JSON.stringify({ ...base, text: '  两边有空格  ' })}\n`)
  assert.notEqual(padded, null)
  assert.equal(padded.text, '  两边有空格  ', '正文原样保留，绝不 trim 后再投')
  // 坏 JSON / 形状
  for (const bad of ['', '   ', 'null', '[]', '"str"', '42', '{', 'not json', '{"id":1}']) {
    assert.equal(parsePrompt(bad), null, JSON.stringify(bad))
  }
  for (const bad of [null, undefined, 0, {}, []]) assert.equal(parsePrompt(bad), null, String(bad))
})

test('PDL-08 parsePromptFile：文档 id 必须等于文件名 stem、sessionId 必须等于目录名', () => {
  const ok = parsePromptFile(SESSION, `${TP1}.json`, lineOf(TP1, SESSION, 'hi', 1))
  assert.notEqual(ok, null)
  // 文件名与文档 id 不一致 ⇒ 坏文件（绝不按其中任意一个去投）。
  assert.equal(parsePromptFile(SESSION, `${TP2}.json`, lineOf(TP1, SESSION, 'hi', 1)), null)
  // 目录名与文档 sessionId 不一致 ⇒ 坏文件。
  assert.equal(parsePromptFile(SESSION2, `${TP1}.json`, lineOf(TP1, SESSION, 'hi', 1)), null)
  // 非 tp- 文件名 ⇒ 不认。
  assert.equal(parsePromptFile(SESSION, 'README.md', lineOf(TP1, SESSION, 'hi', 1)), null)
  // 非 tab- 目录名**不是**解析失败：它是"拒收"，由投递决策给 E_PROMPT_SESSION_NOT_ALLOWED。
  assert.notEqual(parsePromptFile('session-0123456789abcdef', `${TP1}.json`, lineOf(TP1, 'session-0123456789abcdef', 'hi', 1)), null)
})

/* ============================================================ PDL-09 冻结码表 */

test('PDL-09 八个冻结码逐字固定；面板行 = <句子>（<码>）；未知码返回空串', () => {
  assert.deepEqual(Object.values(CHAT_PROMPT_CODE).sort(), [
    'E_PROMPT_AGENT_BUSY', 'E_PROMPT_DELIVERY_FAILED', 'E_PROMPT_INVALID',
    'E_PROMPT_LEDGER_FAILED', 'E_PROMPT_QUEUE_UNREADABLE', 'E_PROMPT_SESSION_NOT_ALLOWED',
    'E_PROMPT_SESSION_NOT_READY', 'E_PROMPT_SESSION_UNKNOWN',
  ])
  for (const code of Object.values(CHAT_PROMPT_CODE)) {
    assert.equal(isChatPromptCode(code), true, code)
    const line = chatPromptLineOf(code)
    assert.equal(line.endsWith(`（${code}）`), true, `${code} 的面板行必须以冻结码结尾`)
    assert.equal(line.length > code.length + 2, true)
    assert.equal(line.includes(CHAT_PROMPT_CODE_TEXT[code]), true)
  }
  assert.equal(chatPromptLineOf('E_NOT_A_REAL_CODE'), '')
  assert.equal(chatPromptLineOf(''), '')
  assert.equal(isChatPromptCode('E_NOT_A_REAL_CODE'), false)
  assert.equal(isChatPromptCode(null), false)
})

/* ============================================================ PDL-10 排序 */

test('PDL-10 组内按 (createdAt, id) 升序；组按 sessionId 字节升序', () => {
  const p = (id, sessionId, createdAt) => ({ id, sessionId, text: 'x', createdAt, origin: 'tablet' })
  // 同 createdAt ⇒ 按 id 字节序（TP1 < TP2 < TP3）。
  const same = [p(TP3, SESSION, 5), p(TP1, SESSION, 5), p(TP2, SESSION, 5)].sort(comparePrompts)
  assert.deepEqual(same.map((item) => item.id), [TP1, TP2, TP3])
  // 不同 createdAt ⇒ 时间优先，id 只在同时刻参与定序。
  const mixed = [p(TP3, SESSION, 9), p(TP1, SESSION, 7), p(TP2, SESSION, 8)].sort(comparePrompts)
  assert.deepEqual(mixed.map((item) => item.id), [TP1, TP2, TP3])

  const groups = groupPrompts([
    p(TP3, SESSION2, 1), p(TP1, SESSION, 3), p(TP2, SESSION, 2),
  ])
  assert.deepEqual([...groups.keys()], [SESSION, SESSION2], '组按 sessionId 字节升序')
  assert.deepEqual(groups.get(SESSION).map((item) => item.id), [TP2, TP1], '组内按 createdAt 升序')
})

test('PDL-11 ledgerHasPrompt 不设窗口（prompt 文件永不删除，见过就够）', () => {
  const view = { [SESSION]: [{ requestId: TP1, atMs: 1 }] }
  assert.equal(ledgerHasPrompt(view, SESSION, TP1), true)
  assert.equal(ledgerHasPrompt(view, SESSION, TP2), false)
  assert.equal(ledgerHasPrompt(view, SESSION2, TP1), false)
  assert.equal(ledgerHasPrompt({}, SESSION, TP1), false)
})

/* ============================================================ PDL-12 相位空态 */

test('PDL-12 目录不存在 / 空目录 ⇒ 零计数、零宿主调用、不抛', async (t) => {
  const workDir = tempDir(t)
  const fake = fakeHost()
  const empty = await phaseOf(workDir, fake.host).run()
  assert.deepEqual(empty, {
    seen: 0, delivered: 0, ledgerFailed: 0, alreadyDelivered: 0, failed: 0,
    deferred: 0, stopped: 0, latched: 0, retry: 0, unreadable: 0,
    codes: {}, lastCode: '', lastAt: 0,
    // b64：已落账集合是结果的新字段；空态时为空数组（不是计数桶，PDL-30 的视图形状不受影响）。
    ledgeredPrompts: [],
  })
  mkdirSync(path.join(workDir, CHAT_PROMPTS_DIR, SESSION), { recursive: true })
  assert.equal((await phaseOf(workDir, fake.host).run()).seen, 0)
  assert.deepEqual(fake.calls, [])
})

/* ============================================================ PDL-13 正常投递 */

test('PDL-13 投递成功的调用形状与计数：requestId=promptId、mode=queue、一条 text、每条一个新 signal', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10, body: '第一条' })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20, body: '第二条' })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.seen, 2)
  assert.equal(outcome.delivered, 2)
  assert.equal(outcome.failed, 0)
  assert.equal(outcome.retry, 0)
  assert.deepEqual(outcome.codes, {})
  assert.equal(outcome.lastCode, '')
  assert.equal(fake.calls.length, 2)

  const [first, second] = fake.calls
  assert.deepEqual(Object.keys(first[0]), ['requestId', 'sessionId', 'mode', 'content'])
  assert.deepEqual(first[0], {
    requestId: TP1,
    sessionId: SESSION,
    mode: 'queue',
    content: [{ type: 'text', text: '第一条' }],
  })
  assert.equal(first[0].mode, 'queue', '固定 queue：绝不 steer / 打断')
  assert.equal(first[1] instanceof AbortSignal, true)
  assert.notEqual(first[1], second[1], '每条一个新 AbortController（不是共用一个）')
  assert.deepEqual(second[0].content, [{ type: 'text', text: '第二条' }])
})

test('PDL-14 组内按 (createdAt, id) 顺序投递，绝不按文件名 / 目录遍历顺序', async (t) => {
  const workDir = tempDir(t)
  // 先写 TP3（最早创建），再写 TP1、TP2：磁盘顺序与投递顺序**相反**。
  writePrompt(workDir, SESSION, TP3, { createdAt: 30 })
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const fake = fakeHost()
  await phaseOf(workDir, fake.host).run()
  assert.deepEqual(fake.calls.map((call) => call[0].requestId), [TP1, TP2, TP3])
})

/* ============================================================ PDL-15 停在前一条失败 */

test('PDL-15 组内第一条失败 ⇒ 本组剩下的全部 stopped，绝不越队；其它组照常投递', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  writePrompt(workDir, SESSION, TP3, { createdAt: 30 })
  writePrompt(workDir, SESSION2, TP4, { createdAt: 40 })
  const fake = fakeHost({
    prompt: (request) => {
      if (request.requestId === TP2) throw errorWithCode('session/agent-busy')
      return { accepted: true }
    },
  })
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.seen, 4)
  assert.equal(outcome.delivered, 2, 'TP1 与另一组的 TP4 仍然投递')
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.stopped, 1, 'TP3 不越队')
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.AGENT_BUSY], 1)
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.AGENT_BUSY)
  assert.deepEqual(fake.calls.map((call) => call[0].requestId), [TP1, TP2, TP4])
  assert.equal(outcome.seen, outcome.delivered + outcome.ledgerFailed + outcome.alreadyDelivered
    + outcome.failed + outcome.deferred + outcome.stopped + outcome.latched)
})

/* ============================================================ PDL-16 幂等 */

test('PDL-16 同一个文件永不投两遍：第二轮全部 alreadyDelivered、零宿主调用', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const ledger = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })

  const first = fakeHost()
  const firstOutcome = await phaseOf(workDir, first.host, { ledger }).run()
  assert.equal(firstOutcome.delivered, 2)
  assert.equal(first.calls.length, 2)

  // 账本真的落盘了：文件里只有 (sessionId, requestId, atMs, payloadSha256)，没有正文。
  const ledgerBytes = readFileSync(path.join(ledgerDir, 'prompt-ledger.json'), 'utf8')
  assert.equal(ledgerBytes.includes(TP1), true)
  assert.equal(ledgerBytes.includes(SESSION), true)
  assert.equal(ledgerBytes.includes('把周报提纲补成三段'), false, '账本绝不存正文')
  assert.equal(ledgerBytes.includes('prompt-ledger'), false)

  const second = fakeHost()
  const secondOutcome = await phaseOf(workDir, second.host, { ledger }).run()
  assert.equal(secondOutcome.seen, 2)
  assert.equal(secondOutcome.alreadyDelivered, 2)
  assert.equal(secondOutcome.delivered, 0)
  assert.equal(secondOutcome.retry, 0)
  assert.deepEqual(second.calls, [], '账本已证明投过 ⇒ 第二条命令都不调宿主')
  assert.deepEqual(secondOutcome.codes, {})
})

/* ============================================================ PDL-17 账本失败 */

test('PDL-17 账本写失败 ⇒ 独立的 E_PROMPT_LEDGER_FAILED；delivered 只数「已投递且已落账」（P2-1）', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const real = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, { ledger: brokenWrite }).run()
  assert.equal(outcome.delivered, 0, 'delivered = 已投递**且**已落账；账本失败的那条不算 delivered')
  assert.equal(outcome.ledgerFailed, 1)
  assert.equal(outcome.failed, 0, '账本失败**不是**投递失败')
  assert.equal(outcome.stopped, 1, '账本不可用时本组到此停住')
  assert.equal(fake.calls.length, 1, '宿主调用是「确实投出去了」的唯一证据')
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.LEDGER_FAILED], 1)
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.LEDGER_FAILED)
  // P2-1 的不变量：旧实现这里 delivered+ledgerFailed+stopped = 3 > seen = 2。
  assert.equal(outcome.seen, outcome.delivered + outcome.ledgerFailed + outcome.alreadyDelivered
    + outcome.failed + outcome.deferred + outcome.stopped + outcome.latched)
})

/* ============================================================ PDL-18 账本失败后不重投 */

test('PDL-18 账本写失败过的消息本进程内不再重投（"不盲目重发"）', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const real = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const guard = new Set()
  const first = fakeHost()
  const firstOutcome = await phaseOf(workDir, first.host, { ledger: brokenWrite, deliveredUnledgered: guard }).run()
  assert.equal(firstOutcome.delivered, 0, 'P2-1：账本失败的那条不算 delivered')
  assert.equal(firstOutcome.ledgerFailed, 1)
  assert.equal(first.calls.length, 1, '第一条确实投出去了')
  assert.equal(guard.size, 1, '内存闩记住了"已投递、账本没写成"')

  // 第二轮：账本仍然写不进去，但这条消息**绝不再投**。
  const second = fakeHost()
  const secondOutcome = await phaseOf(workDir, second.host, { ledger: brokenWrite, deliveredUnledgered: guard }).run()
  assert.equal(secondOutcome.delivered, 0)
  assert.equal(secondOutcome.ledgerFailed, 1)
  assert.deepEqual(secondOutcome.codes, {}, '码上一轮已经报过，不再每轮刷屏')
  assert.deepEqual(second.calls, [], '绝不重投一条已经进过会话的消息')

  // 进程重启（新相位、新内存闩、同一份文件）的相反断言在 PDL-41：仓库外事实文件接管，
  // 重启同样不重投。这里刻意不再钉"重启会重投"——那正是评审 P1-1 指的缺陷。
})

/* ============================================================ PDL-18b 账本读失败 */

test('PDL-18b 账本读不出来 ⇒ 一条都不投（无法证明幂等就 fail-closed）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const brokenRead = {
    load: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_ENVELOPE_JSON' }),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_ENVELOPE_JSON' }),
  }
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, { ledger: brokenRead }).run()
  assert.equal(outcome.seen, 2)
  assert.equal(outcome.delivered, 0)
  assert.equal(outcome.deferred, 2)
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.LEDGER_FAILED], 2, '两条消息各记一次（码的口径是条数）')
  assert.deepEqual(fake.calls, [])
})

/* ============================================================ PDL-19 会话判定 */

test('PDL-19 非 tab- 会话 ⇒ E_PROMPT_SESSION_NOT_ALLOWED（拒收，不是解析失败），零宿主调用', async (t) => {
  const workDir = tempDir(t)
  const other = 'session-0123456789abcdef'
  writePrompt(workDir, other, TP1, { createdAt: 10 })
  writePrompt(workDir, other, TP2, { createdAt: 20 })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.seen, 2)
  assert.equal(outcome.failed, 2, '每一条都是一次被拒收的事实')
  assert.equal(outcome.delivered, 0)
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED], 2)
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED)
  assert.deepEqual(fake.calls, [], 'v1 绝不给电脑上人建的会话投递')
})

test('PDL-20 会话未就绪（有声明、还没采纳）⇒ 只 deferred、不失败终结、下一轮再看', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  mkdirSync(path.join(workDir, 'chat-declarations'), { recursive: true })
  writeFileSync(path.join(workDir, 'chat-declarations', `${SESSION}.json`), '{"id":"x"}\n', 'utf8')
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, { hasLocalSession: async () => false }).run()
  assert.equal(outcome.seen, 1)
  assert.equal(outcome.deferred, 1)
  assert.equal(outcome.failed, 0, '队列语义：还没就绪不是失败')
  assert.equal(outcome.retry, 1)
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.SESSION_NOT_READY], 1)
  assert.deepEqual(fake.calls, [])
  // 下一轮就绪了 ⇒ 同一条消息被投出去（deferred 不是终态）。
  const ready = fakeHost()
  const second = await phaseOf(workDir, ready.host).run()
  assert.equal(second.delivered, 1)
  assert.equal(ready.calls.length, 1)
})

test('PDL-21 会话不存在（没有声明）⇒ E_PROMPT_SESSION_UNKNOWN + 按 id 闩，重启即清', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const ledger = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const latch = new Map()
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const fake = fakeHost()
  const first = await phaseOf(workDir, fake.host, { latch, ledger, hasLocalSession: async () => false }).run()
  assert.equal(first.failed, 2)
  assert.equal(first.codes[CHAT_PROMPT_CODE.SESSION_UNKNOWN], 2)
  assert.equal(latch.get(SESSION), CHAT_PROMPT_CODE.SESSION_UNKNOWN)
  assert.deepEqual(fake.calls, [])

  // 第二轮：闩住 ⇒ 零宿主调用、**不再报一次码**（不每轮刷屏）。
  const second = fakeHost()
  const secondOutcome = await phaseOf(workDir, second.host, { latch, ledger, hasLocalSession: async () => false }).run()
  assert.equal(secondOutcome.latched, 2)
  assert.equal(secondOutcome.failed, 0)
  assert.deepEqual(secondOutcome.codes, {})
  assert.equal(secondOutcome.retry, 2)
  assert.deepEqual(second.calls, [])

  // 重启即清：新的闩 ⇒ 又会尝试一次并再次报码（不是永久的静默）。
  const restarted = fakeHost()
  const third = await phaseOf(workDir, restarted.host, { latch: new Map(), ledger, hasLocalSession: async () => false }).run()
  assert.equal(third.codes[CHAT_PROMPT_CODE.SESSION_UNKNOWN], 2)
})

test('PDL-22 本机会话扫描抛错 ⇒ deferred（"这次没扫出来"不是"会话不存在"的证据）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, {
    hasLocalSession: async () => { throw new Error('scan failed') },
  }).run()
  assert.equal(outcome.deferred, 1)
  assert.equal(outcome.failed, 0)
  assert.deepEqual(outcome.codes, {}, '不编造码')
  assert.deepEqual(fake.calls, [])
})

test('PDL-23 坏文件（E_PROMPT_INVALID）计数但不挡住整组：坏文件永不删除，挡住就是永久卡死', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20, text: 'not json\n' })
  writePrompt(workDir, SESSION, TP3, { createdAt: 30, text: lineOf(TP3, SESSION2, 'x', 30) })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.seen, 3)
  assert.equal(outcome.failed, 2, '坏 JSON + sessionId 与目录不符')
  assert.equal(outcome.delivered, 1)
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.INVALID], 2)
  assert.deepEqual(fake.calls.map((call) => call[0].requestId), [TP1])
})

/* ============================================================ PDL-24 宿主错误分类 */

test('PDL-24 宿主错误只按 code 分类：agent-busy / not-found / 未知码 / 非 accepted', async () => {
  assert.equal(promptCodeOfHostError(errorWithCode('session/agent-busy')), CHAT_PROMPT_CODE.AGENT_BUSY)
  assert.equal(promptCodeOfHostError(errorWithCode('session/not-found')), CHAT_PROMPT_CODE.SESSION_UNKNOWN)
  assert.equal(promptCodeOfHostError(errorWithCode('gateway/internal')), CHAT_PROMPT_CODE.DELIVERY_FAILED)
  assert.equal(promptCodeOfHostError(errorWithCode('E_PROMPT_DELIVERY_FAILED')), CHAT_PROMPT_CODE.DELIVERY_FAILED)
  assert.equal(promptCodeOfHostError(new Error('no code')), CHAT_PROMPT_CODE.DELIVERY_FAILED)
  assert.equal(promptCodeOfHostError(null), CHAT_PROMPT_CODE.DELIVERY_FAILED)
  assert.equal(promptCodeOfHostError(undefined), CHAT_PROMPT_CODE.DELIVERY_FAILED)
})

test('PDL-25 宿主返回非 {accepted:true} 一律 DELIVERY_FAILED（绝不把假成功当投递）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  for (const value of [null, undefined, {}, { accepted: false }, { accepted: 'true' }]) {
    const fake = fakeHost({ prompt: () => value })
    const outcome = await phaseOf(workDir, fake.host, {
      ledger: { load: async () => ({ ok: true, view: {}, problem: null }), record: async () => ({ ok: true, view: {}, problem: null }) },
    }).run()
    assert.equal(outcome.failed, 1, JSON.stringify(value))
    assert.equal(outcome.codes[CHAT_PROMPT_CODE.DELIVERY_FAILED], 1, JSON.stringify(value))
  }
})

test('PDL-26 宿主缺席（host=null）⇒ 每条尝试都是 DELIVERY_FAILED，组内停住', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const outcome = await phaseOf(workDir, null).run()
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.stopped, 1)
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.DELIVERY_FAILED], 1)
})

/* ============================================================ PDL-27 适配器 */

test('PDL-27 hostPromptControllerOf：服务晚挂载也能用上；缺席抛出冻结码（不带宿主原文）', async () => {
  let controller = null
  const port = hostPromptControllerOf(() => controller)
  await assert.rejects(() => port.prompt({ requestId: TP1, sessionId: SESSION, mode: 'queue', content: [] }, new AbortController().signal), (error) => {
    assert.equal(error.code, CHAT_PROMPT_CODE.DELIVERY_FAILED)
    return true
  })
  const calls = []
  controller = { async prompt(request) { calls.push(request); return { accepted: true } } }
  const accepted = await port.prompt({ requestId: TP1, sessionId: SESSION, mode: 'queue', content: [{ type: 'text', text: 'hi' }] }, new AbortController().signal)
  assert.deepEqual(accepted, { accepted: true })
  assert.equal(calls.length, 1, '每次调用都重新 lookup（不把"晚到"冻成"缺席"）')
  // lookup 自己抛错 ⇒ 同样当缺席。
  const throwing = hostPromptControllerOf(() => { throw new Error('boom') })
  await assert.rejects(() => throwing.prompt({ requestId: TP1, sessionId: SESSION, mode: 'queue', content: [] }, new AbortController().signal))
})

/* ============================================================ PDL-28 零写入 */

test('PDL-28 相位零仓库写入：chat-prompts/**、chats/**、chat-declarations/** 的字节一个不变', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  mkdirSync(path.join(workDir, 'chats', SESSION), { recursive: true })
  mkdirSync(path.join(workDir, 'chat-declarations'), { recursive: true })
  writeFileSync(path.join(workDir, 'chats', 'index.jsonl'), '{"id":"tab-0123456789abcdef","title":"t","updatedAt":"2026-12-06T00:00:00.000Z","messageCount":1,"sha256":"abc"}\n', 'utf8')
  writeFileSync(path.join(workDir, 'chat-declarations', `${SESSION}.json`), '{"id":"tab-0123456789abcdef"}\n', 'utf8')
  const before = tree(workDir)
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.delivered, 2)
  assert.deepEqual(tree(workDir), before, '相位不删文件、不写回执、不碰 chats/**')
  // 账本写在仓库**之外**：workDir 里除了原有文件没有新增。
  assert.deepEqual(Object.keys(tree(workDir)).sort(), Object.keys(before).sort())
})

/* ============================================================ PDL-29 周期接线 */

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
    days: [], git, fs: new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(), now: new Date(NOW_MS), ...extra,
  }
}

test('PDL-29 阶段 1.45 跑在采纳（1.4）之后、导出（1.5）之前；落账回执随唯一一次提交带出（b64 改判：原「零提交零推送」前提已被回执语义取代）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const order = []
  const adopt = { run: async () => { order.push('adopt'); return { declared: 0, adopted: 0, skipped: 0, failed: 0, deferred: 0, codes: {}, lastCode: '', lastAt: 0 } } }
  const fake = fakeHost({ prompt: () => { order.push('prompt'); return { accepted: true } } })
  const deliver = createChatPromptDeliveryPhase({
    workDir, host: fake.host, ledger: createPromptLedger({ filePath: path.join(tempDir(t), 'l.json'), now: () => NOW_MS }),
    hasLocalSession: async () => true, now: () => NOW_MS,
  })
  const prompt = { run: async () => { order.push('prompt-phase'); return deliver.run() } }
  const exportPort = { run: async () => { order.push('export'); return { paths: [], exported: 0, remaining: 0, truncated: 0, timedOut: false, reason: '' } } }
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions(git, { chatAdopt: adopt, chatPrompt: prompt, chatExport: exportPort }))
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(order, ['adopt', 'prompt-phase', 'prompt', 'export'], '1.4 → 1.45 → 1.5')
  assert.equal(result.chatPrompt.delivered, 1)
  // b64 / R-PC：投递相位仍零写入，但它报出的已落账集合由周期暂存成回执、随同一次提交带出——
  // 恰好一次 add / commit / push，回执路径与导出路径同列时也只有这一次（ACK-02 钉住混合情形）。
  assert.deepEqual(result.writtenPaths, [`chat-acks/${SESSION}/${TP1}.json`])
  assert.deepEqual(result.chatPromptAck, { written: 1, alreadyPresent: 0, invalid: 0, failed: 0 })
  const writes = git.writes()
  assert.equal(writes.filter((c) => c[0] === 'add').length, 1, '只有一次 add')
  assert.equal(writes.filter((c) => c[0] === 'commit').length, 1, '只有一次 commit（没有第二条提交路径）')
  assert.equal(writes.filter((c) => c[0] === 'push').length, 1, '只有一次 push')
})

test('PDL-30 CycleResult.chatPrompt 形状逐字段固定；不接端口 ⇒ 空视图（字段永远在场）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const fake = fakeHost()
  const deliver = createChatPromptDeliveryPhase({
    workDir, host: fake.host, ledger: createPromptLedger({ filePath: path.join(tempDir(t), 'l.json'), now: () => NOW_MS }),
    hasLocalSession: async () => true, now: () => NOW_MS,
  })
  const result = await runV2Cycle(cycleOptions(new FakeGit(), { chatPrompt: { run: () => deliver.run() } }))
  assert.deepEqual(result.chatPrompt, {
    seen: 1, delivered: 1, ledgerFailed: 0, alreadyDelivered: 0, failed: 0,
    deferred: 0, stopped: 0, latched: 0, retry: 0, unreadable: 0, ran: true,
    codes: {}, lastCode: '',
  })
  assert.deepEqual(Object.keys(result.chatPrompt).sort(), [
    'alreadyDelivered', 'codes', 'deferred', 'delivered', 'failed', 'lastCode',
    'latched', 'ledgerFailed', 'ran', 'retry', 'seen', 'stopped', 'unreadable',
  ])

  const bare = await runV2Cycle(cycleOptions(new FakeGit()))
  assert.deepEqual(bare.chatPrompt, CHAT_PROMPT_EMPTY_VIEW)
  assert.equal('chatPrompt' in bare, true, '不接端口也必须带这个字段')
})

test('PDL-31 端口违约抛错时周期带兜底计数，绝不把时间线同步带崩', async (t) => {
  const broken = { run: async () => { throw new Error('port violated its contract') } }
  const result = await runV2Cycle(cycleOptions(new FakeGit(), { chatPrompt: broken }))
  assert.equal(result.ok, true)
  assert.equal(result.chatPrompt.failed, 1)
  assert.deepEqual(result.chatPrompt.codes, {})
})

test('PDL-32 失败返回路径同样带 chatPrompt：导出阶段抛错 / 坏 schema / 分支不符', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const fake = fakeHost()
  const deliver = createChatPromptDeliveryPhase({
    workDir, host: fake.host, ledger: createPromptLedger({ filePath: path.join(tempDir(t), 'l.json'), now: () => NOW_MS }),
    hasLocalSession: async () => true, now: () => NOW_MS,
  })
  const exportThrows = { run: async () => { throw new Error('export boom') } }
  const first = await runV2Cycle(cycleOptions(new FakeGit(), { chatPrompt: { run: () => deliver.run() }, chatExport: exportThrows }))
  assert.equal(first.ok, false)
  assert.equal(first.code, 'E_CHAT_EXPORT')
  assert.equal(first.chatPrompt.delivered, 1, '投递已经发生：计数照实上报，不假装没发生')

  const branchResult = await runV2Cycle(cycleOptions(new FakeGit({ branch: 'dev' })))
  assert.equal(branchResult.ok, false)
  assert.deepEqual(branchResult.chatPrompt, CHAT_PROMPT_EMPTY_VIEW)
  const unknown = new MemFs({ 'timeline/schema.json': '{"schemaVersion":999}' })
  const schemaResult = await runV2Cycle({
    days: [], git: new FakeGit(), fs: unknown, outbox: new MemOutbox(), now: new Date(NOW_MS),
  })
  assert.equal(schemaResult.code, 'E_SCHEMA_UNKNOWN')
  assert.deepEqual(schemaResult.chatPrompt, CHAT_PROMPT_EMPTY_VIEW)
  // 静态旁证：成功字面量与 failure() 兜底都必须写着 chatPrompt（防以后漏掉一条返回路径）。
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.join(here, '..', 'dist', 'sync', 'cycle.js'), 'utf8')
  assert.equal(source.includes('chatPrompt: chatPrompt ??'), true)
  assert.equal(/chatPrompt: chatPromptView\b/.test(source), true)
})

/* ============================================================ PDL-33 面板 */

test('PDL-33 面板投递行（真实 dist/client.js）：一行一个冻结原因，中英各自翻译，没有码就不渲染', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const pkgDir = path.resolve(here, '..')
  const zh = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'))
  const en = JSON.parse(readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8'))
  const translatorOf = (dict) => (key, vars) => {
    let text = dict[key] ?? key
    if (vars) text = text.replace(/\{([a-zA-Z0-9_]+)\}/g, (all, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : all))
    return text
  }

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
  assert.equal(typeof Panel?.chatPromptLinesOf, 'function', 'client.js 必须暴露 chatPromptLinesOf 测试接缝')
  const linesOf = Panel.chatPromptLinesOf

  const status = {
    chatPromptLine: '…',
    chatPromptCodes: {
      [CHAT_PROMPT_CODE.SESSION_UNKNOWN]: 1,
      [CHAT_PROMPT_CODE.AGENT_BUSY]: 2,
    },
  }
  const zhLines = linesOf(status, translatorOf(zh))
  assert.deepEqual(zhLines, [
    '目标会话正忙，这条消息下一轮再试（E_PROMPT_AGENT_BUSY）',
    '目标会话不存在，这条消息投不进去（E_PROMPT_SESSION_UNKNOWN）',
  ])
  const enLines = linesOf(status, translatorOf(en))
  assert.equal(enLines.length, 2)
  assert.notDeepEqual(enLines, zhLines, '英文界面必须显示英文文案')

  // 没有码 ⇒ 不渲染；只有未知码 ⇒ 退回服务端的冻结句（绝不显示码本身或空行）。
  assert.deepEqual(linesOf({ chatPromptCodes: {} }, translatorOf(zh)), [])
  assert.deepEqual(linesOf({}, translatorOf(zh)), [])
  assert.deepEqual(linesOf(null, translatorOf(zh)), [])
  assert.deepEqual(linesOf({ chatPromptCodes: { TOKEN_LEAK: 1 } }, translatorOf(zh)), [])
  assert.deepEqual(linesOf({ chatPromptCodes: { E_NOT_REAL: 1 }, chatPromptLine: '服务端冻结句（E_NOT_REAL）' }, translatorOf(zh)), ['服务端冻结句（E_NOT_REAL）'])
  // 每个冻结码都有本地化文案（中英都不回退成 key 本身），且每个码都出现在映射表里。
  assert.deepEqual(Object.keys(Panel.CHAT_PROMPT_CODE_KEYS).sort(), Object.values(CHAT_PROMPT_CODE).sort())
  for (const code of Object.values(CHAT_PROMPT_CODE)) {
    const line = linesOf({ chatPromptCodes: { [code]: 1 } }, translatorOf(zh))[0]
    assert.equal(typeof line, 'string', code)
    assert.equal(line.includes(code), true, `${code} 的行必须带冻结码`)
    assert.equal(line.startsWith('lean.chatPrompt'), false, `${code} 的中文文案不能回退成 key`)
  }
})

/* ============================================================ PDL-34 state.json / RPC */

test('PDL-34 state.json 持久化 {code, at, codes}；坏值归一为空；绝不落会话 id / 正文', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-prompt-state-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const store = new LocalStateStore(statePaths(home))
  assert.equal(store.readChatPrompt(), null, '没写过 = null')
  store.writeChatPrompt({ code: CHAT_PROMPT_CODE.LEDGER_FAILED, at: NOW_MS, codes: { [CHAT_PROMPT_CODE.LEDGER_FAILED]: 1 } })
  assert.deepEqual(store.readChatPrompt(), { code: CHAT_PROMPT_CODE.LEDGER_FAILED, at: NOW_MS, codes: { E_PROMPT_LEDGER_FAILED: 1 } })
  const bytes = readFileSync(statePaths(home).stateFile, 'utf8')
  assert.equal(bytes.includes('E_PROMPT_LEDGER_FAILED'), true)
  assert.equal(bytes.includes(SESSION), false, 'state.json 绝不存会话 id')
  assert.equal(bytes.includes('把周报提纲补成三段'), false, 'state.json 绝不存正文')
  store.writeChatPrompt(null)
  assert.equal(store.readChatPrompt(), null)
  store.writeChatPrompt({ code: 'E_X', at: -1, codes: { E_X: 1 } })
  assert.equal(store.readChatPrompt(), null, '坏值一律归一为空')
})

test('PDL-35 getState 透传投递行与逐码计数；非冻结码被过滤；不注入端口时空值', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-prompt-rpc-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const line = chatPromptLineOf(CHAT_PROMPT_CODE.AGENT_BUSY)
  const service = createRpcService({
    homeDir: home,
    allowLocalRepo: true,
    chatPromptStatus: () => ({ line, codes: { [CHAT_PROMPT_CODE.AGENT_BUSY]: 2, TOKEN_LEAK_123: 1, E_PROMPT_NOT_REAL: 3 } }),
  })
  t.after(async () => { await service.dispose() })
  const res = await service.handleRpc({ action: 'getState' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.data.status.chatPromptLine, '目标会话正忙，这条消息下一轮再试（E_PROMPT_AGENT_BUSY）')
  assert.deepEqual(res.data.status.chatPromptCodes, { [CHAT_PROMPT_CODE.AGENT_BUSY]: 2 })
  assert.equal(JSON.stringify(res.data).includes('TOKEN_LEAK_123'), false)

  const bare = createRpcService({ homeDir: home, allowLocalRepo: true })
  t.after(async () => { await bare.dispose() })
  const bareRes = await bare.handleRpc({ action: 'getState' })
  assert.equal(bareRes.ok, true)
  assert.equal(bareRes.data.status.chatPromptLine, '')
  assert.deepEqual(bareRes.data.status.chatPromptCodes, {})
})

test('PDL-36 运行时的 state 记录：有码就落，真干净才清，无码残留保留上一条已知原因', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-prompt-record-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const store = new LocalStateStore(statePaths(home))
  store.writeChatPrompt({ code: CHAT_PROMPT_CODE.AGENT_BUSY, at: 1, codes: { [CHAT_PROMPT_CODE.AGENT_BUSY]: 1 } })
  const runtime = new V2SyncRuntime({ homeDir: home, allowLocalRepo: true, now: new Date(NOW_MS), markSynced: () => {} })
  assert.equal(typeof runtime.recordChatPrompt, 'function')
  // ① 无码但有残留（deferred）⇒ 记录原样不动。
  const before = readFileSync(statePaths(home).stateFile, 'utf8')
  runtime.recordChatPrompt({
    seen: 1, delivered: 0, ledgerFailed: 0, alreadyDelivered: 0, failed: 0,
    deferred: 1, stopped: 0, latched: 0, retry: 1, unreadable: 0, ran: true, codes: {}, lastCode: '',
  })
  assert.equal(readFileSync(statePaths(home).stateFile, 'utf8'), before, '无码残留绝不许抹掉上一条已知码')
  assert.deepEqual(store.readChatPrompt(), { code: 'E_PROMPT_AGENT_BUSY', at: 1, codes: { E_PROMPT_AGENT_BUSY: 1 } })
  // ② 真干净（每条都投出去了）⇒ 清除。
  runtime.recordChatPrompt({
    seen: 2, delivered: 2, ledgerFailed: 0, alreadyDelivered: 0, failed: 0,
    deferred: 0, stopped: 0, latched: 0, retry: 0, unreadable: 0, ran: true, codes: {}, lastCode: '',
  })
  assert.equal(store.readChatPrompt(), null)
  // ③ 面板那一行从持久记录恢复（重启后仍可诊断）。
  store.writeChatPrompt({ code: CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED, at: NOW_MS, codes: { [CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED]: 1 } })
  assert.equal(runtime.statusBase().chatPromptLine, chatPromptLineOf(CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED))
})

test('PDL-37 账本文件名与 remote/sessionPrompt.ts 的那一个常量一致（同一份账本，不另造格式）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const remoteSource = readFileSync(path.join(here, '..', 'dist', 'remote', 'sessionPrompt.js'), 'utf8')
  assert.equal(remoteSource.includes("const LEDGER_FILE = 'prompt-ledger.json'"), true)
  const bootstrapSource = readFileSync(path.join(here, '..', 'dist', 'sync', 'bootstrap.js'), 'utf8')
  assert.equal(bootstrapSource.includes("'prompt-ledger.json'"), true)
  // 相位从不自己拼账本路径：它只吃注入的 store。
  const deliverySource = readFileSync(path.join(here, '..', 'dist', 'chats', 'promptDelivery.js'), 'utf8')
  assert.equal(deliverySource.includes('prompt-ledger.json'), false)
})

test('PDL-38 相位源码里没有任何仓库写入动词（不删文件、不写回执）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.join(here, '..', 'dist', 'chats', 'promptDelivery.js'), 'utf8')
  for (const verb of ['writeFile', 'unlink', 'rmSync', 'mkdir', 'rename', 'appendFile', 'copyFile']) {
    assert.equal(source.includes(verb), false, `相位绝不能出现 ${verb}`)
  }
  // 只读 API 必须在：readdir / readFile / stat。
  assert.equal(source.includes('readdir'), true)
  assert.equal(source.includes('readFile'), true)
})

test('PDL-39 声明目录常量同源（投递用采纳那一个 chat-declarations）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.join(here, '..', 'dist', 'chats', 'promptDelivery.js'), 'utf8')
  assert.equal(source.includes("from './declarations.js'"), true, '必须 import CHAT_DECLARATIONS_DIR，不另写一份字面量')
  assert.equal(source.includes("'chat-declarations'"), false)
})

test('PDL-40 stat 只在只读意义上使用：readiness 判定不会创建任何东西', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const before = tree(workDir)
  const fake = fakeHost()
  // 没有本机会话、没有声明 ⇒ UNKNOWN 分支：必须存在 stat(chat-declarations/...) 这条只读探测，
  // 且它**不能**把目录建出来。
  await phaseOf(workDir, fake.host, { hasLocalSession: async () => false }).run()
  assert.deepEqual(tree(workDir), before)
  assert.equal(existsSync(path.join(workDir, 'chat-declarations')), false, '只读探测绝不建目录')
})

/* ============================================================ PDL-41…45 P1-1 持久化不重发 */

test('PDL-41 账本写失败后"重启"：仓库外的事实文件让同一条消息不再投第二次（P1-1）', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const guardDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const real = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const first = fakeHost()
  const firstOutcome = await phaseOf(workDir, first.host, { ledger: brokenWrite, pendingGuard: pendingGuardOf(guardDir) }).run()
  assert.equal(first.calls.length, 1, '第一次确实投出去了')
  assert.equal(firstOutcome.delivered, 0)
  assert.equal(firstOutcome.ledgerFailed, 1)
  assert.equal(firstOutcome.codes[CHAT_PROMPT_CODE.LEDGER_FAILED], 1)

  const persisted = pendingEntriesOf(guardDir)
  assert.equal(Array.isArray(persisted), true, '事实文件必须是可解码的')
  assert.deepEqual(persisted, [{ sessionId: SESSION, promptId: TP1, atMs: NOW_MS }], '事实文件记住了"已投递、账本没写成"')
  assert.equal(readFileSync(path.join(guardDir, PROMPT_PENDING_FILE), 'utf8').includes('把周报提纲'), false, '事实文件绝不存正文')

  // 进程重启：新的相位实例、新的内存闩，同一份文件（账本仍然写不进去）。
  const restarted = fakeHost()
  const restartedOutcome = await phaseOf(workDir, restarted.host, {
    ledger: brokenWrite, pendingGuard: pendingGuardOf(guardDir),
  }).run()
  assert.deepEqual(restarted.calls, [], '重启后绝不重投同一条消息（P1-1 的核心断言）')
  assert.equal(restartedOutcome.seen, 1)
  assert.equal(restartedOutcome.delivered, 0)
  assert.equal(restartedOutcome.alreadyDelivered, 1, '事实文件里的那一行算 alreadyDelivered')
  assert.equal(restartedOutcome.lastCode, CHAT_PROMPT_CODE.LEDGER_FAILED, '事实还在 ⇒ 仍然按账本失败报码')
  assert.equal(restartedOutcome.seen, restartedOutcome.delivered + restartedOutcome.ledgerFailed
    + restartedOutcome.alreadyDelivered + restartedOutcome.failed + restartedOutcome.deferred
    + restartedOutcome.stopped + restartedOutcome.latched, '每个桶仍然互斥')
})

test('PDL-42 账本恢复后：下一轮补写成功、回读证明后从事实文件删掉，账本里真的有了它（P1-1）', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const guardDir = tempDir(t)
  const ledgerFile = path.join(ledgerDir, 'prompt-ledger.json')
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const real = createPromptLedger({ filePath: ledgerFile, now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const first = fakeHost()
  await phaseOf(workDir, first.host, { ledger: brokenWrite, pendingGuard: pendingGuardOf(guardDir) }).run()
  assert.equal(pendingEntriesOf(guardDir).length, 1)

  // 账本恢复：下一轮先补写，补写不是投递（零宿主调用）。
  const good = createPromptLedger({ filePath: ledgerFile, now: () => NOW_MS })
  const second = fakeHost()
  const secondOutcome = await phaseOf(workDir, second.host, { ledger: good, pendingGuard: pendingGuardOf(guardDir) }).run()
  assert.deepEqual(second.calls, [], '补写轮次绝不投递')
  assert.equal(secondOutcome.alreadyDelivered, 1)
  assert.equal(secondOutcome.lastCode, '', '补写成功 ⇒ 不再报账本失败')
  assert.deepEqual(pendingEntriesOf(guardDir), [], '回读证明已落账 ⇒ 从事实文件删掉这一条')
  const reloaded = await good.load()
  assert.equal(reloaded.ok, true)
  assert.equal(ledgerHasPrompt(reloaded.view, SESSION, TP1), true, '账本里真的有了这条 (sessionId, promptId)')

  // 再下一轮：只看账本就够，仍然零宿主调用。
  const third = fakeHost()
  const thirdOutcome = await phaseOf(workDir, third.host, { ledger: good, pendingGuard: pendingGuardOf(guardDir) }).run()
  assert.equal(thirdOutcome.alreadyDelivered, 1)
  assert.deepEqual(third.calls, [])
})

test('PDL-43 事实文件里那条消息的文件已经不在：仍然补写进账本、不投递、不抛', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const guardDir = tempDir(t)
  // 队列目录存在但里面没有这条消息（平板删掉了自己的待发文件）。
  mkdirSync(path.join(workDir, CHAT_PROMPTS_DIR), { recursive: true })
  const ledger = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const guard = pendingGuardOf(guardDir)
  const saved = await guard.save([{ sessionId: SESSION, promptId: TP1, atMs: NOW_MS }])
  assert.equal(saved, true, '事实文件写入必须是原子且回读一致的')

  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, { ledger, pendingGuard: pendingGuardOf(guardDir) }).run()
  assert.equal(outcome.seen, 0)
  assert.deepEqual(fake.calls, [], '文件不在了 ⇒ 没有任何东西可以投递，也不凭空投')
  assert.deepEqual(pendingEntriesOf(guardDir), [], '已经落账 ⇒ 事实从清单里删掉')
  const reloaded = await ledger.load()
  assert.equal(ledgerHasPrompt(reloaded.view, SESSION, TP1), true, '账本里补上了这条事实')
})

test('PDL-44 事实文件也写不进去：本进程仍然不重投（内存闩），并报 E_PROMPT_LEDGER_FAILED（残余窗口）', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const real = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  // 事实文件写不进去：save() 返回 false（真实磁盘满 / 权限时与 readFileSync 回读失败同一条路）。
  const unwritableGuard = { file: 'unwritable', load: async () => [], save: async () => false }
  const guard = new Set()
  const first = fakeHost()
  const firstOutcome = await phaseOf(workDir, first.host, {
    ledger: brokenWrite, pendingGuard: unwritableGuard, deliveredUnledgered: guard,
  }).run()
  assert.equal(firstOutcome.delivered, 0)
  assert.equal(firstOutcome.ledgerFailed, 1)
  assert.equal(firstOutcome.codes[CHAT_PROMPT_CODE.LEDGER_FAILED], 1)
  assert.equal(guard.size, 1, '只剩内存闩：本进程内仍然记得这条已投递')
  assert.equal(first.calls.length, 1)

  const second = fakeHost()
  const secondOutcome = await phaseOf(workDir, second.host, {
    ledger: brokenWrite, pendingGuard: unwritableGuard, deliveredUnledgered: guard,
  }).run()
  assert.deepEqual(second.calls, [], '残余窗口里也不许在本进程内重投')
  assert.equal(secondOutcome.ledgerFailed, 1)
})

/* ============================================================ PDL-45 P2-1 反例 */

test('PDL-45 P2-1 反例：seen=2 时 delivered+ledgerFailed+stopped 是 2，不是 3', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const real = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, { ledger: brokenWrite }).run()
  assert.equal(outcome.seen, 2)
  const fold = outcome.delivered + outcome.ledgerFailed + outcome.alreadyDelivered
    + outcome.failed + outcome.deferred + outcome.stopped + outcome.latched
  assert.equal(fold, 2, '不变量：每个文件名合法的消息恰好落进一个桶')
  assert.equal(outcome.delivered + outcome.ledgerFailed + outcome.stopped, 2, '评审反例的三个桶之和：旧实现是 3')
  assert.deepEqual(
    {
      delivered: outcome.delivered,
      ledgerFailed: outcome.ledgerFailed,
      alreadyDelivered: outcome.alreadyDelivered,
      failed: outcome.failed,
      deferred: outcome.deferred,
      stopped: outcome.stopped,
      latched: outcome.latched,
    },
    { delivered: 0, ledgerFailed: 1, alreadyDelivered: 0, failed: 0, deferred: 0, stopped: 1, latched: 0 },
  )
  assert.equal(fake.calls.length, 1)
})

/* ============================================================ PDL-46 P2-2 队列读不出来 */

test('PDL-46 队列读不出来 ⇒ E_PROMPT_QUEUE_UNREADABLE + unreadable=1 + seen=0，且绝不算干净轮次（P2-2）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const root = path.join(workDir, CHAT_PROMPTS_DIR)
  const readDir = async (dir) => {
    if (dir === root) throw pathErrorWithCode('EACCES')
    return []
  }
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, { readDir }).run()
  assert.equal(outcome.seen, 0)
  assert.equal(outcome.unreadable, 1)
  assert.equal(outcome.failed, 0, '不知道里面有多少条，绝不编进 failed')
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.QUEUE_UNREADABLE], 1)
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.QUEUE_UNREADABLE)
  assert.deepEqual(fake.calls, [], '读不到队列 ⇒ 一条都不投')

  // 同一轮走完整周期：state.json 里的旧码**不得**被清掉（队列读不出来不是干净轮次）。
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-prompt-unreadable-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const store = new LocalStateStore(statePaths(home))
  store.writeChatPrompt({ code: CHAT_PROMPT_CODE.AGENT_BUSY, at: 1, codes: { [CHAT_PROMPT_CODE.AGENT_BUSY]: 1 } })
  const deliver = createChatPromptDeliveryPhase({
    workDir, host: fake.host,
    ledger: createPromptLedger({ filePath: path.join(tempDir(t), 'l.json'), now: () => NOW_MS }),
    hasLocalSession: async () => true, now: () => NOW_MS, readDir,
  })
  const result = await runV2Cycle(cycleOptions(new FakeGit(), { chatPrompt: { run: () => deliver.run() } }))
  assert.equal(result.chatPrompt.ran, true)
  assert.equal(result.chatPrompt.unreadable, 1)
  const runtime = new V2SyncRuntime({ homeDir: home, allowLocalRepo: true, now: new Date(NOW_MS), markSynced: () => {} })
  runtime.recordChatPrompt(result.chatPrompt)
  const record = store.readChatPrompt()
  assert.notEqual(record, null, '队列读不出来绝不许被当成干净轮次而清码')
  assert.equal(record.code, CHAT_PROMPT_CODE.QUEUE_UNREADABLE, 'state.json 记的是这一轮的冻结码（不是空的）')
})

/* ============================================================ PDL-47 P3-1 字节框架 */

test('PDL-47 解析与写侧同一条字节框架：缺 / 多结尾 LF、尾随空格、重复键一律拒（P3-1）', async (t) => {
  const base = JSON.parse(FIXED_TEXT)
  const line = `${JSON.stringify(base)}\n`
  assert.notEqual(parsePrompt(line), null, '对照组：写侧规范行必须通过')
  const rejects = [
    line.slice(0, -1),                                   // 缺结尾 LF
    `${line}\n`,                                         // 两个结尾 LF
    line.replace(/\n$/, ' \n'),                          // 结尾 LF 前有空格
    ` ${line}`,                                          // 前导空格
    line.replace('{"id"', '{ "id"'),                     // 对象内部空格
    line.replace(/\n$/, '\r\n'),                         // CRLF
    // 重复键：JSON.parse 只留最后一个（这里是**不同**的值）⇒ 重建后少一段字节 ⇒ 拒。
    line.replace('{"id"', '{"id":"tp-0000000000000000","id"'),
  ]
  for (const bad of rejects) assert.equal(parsePrompt(bad), null, JSON.stringify(bad))
  // 键序**不在**这条判据里：`JSON.stringify(parse(x))` 保留输入里的键序，所以换序的行与它自洽，
  // 仍会被接受（平板模型的同一判据也如此）。这里显式钉住这个边界，免得把"框架"误解成"键序"。
  const reordered = `${JSON.stringify({
    sessionId: base.sessionId, id: base.id, text: base.text, createdAt: base.createdAt, origin: 'tablet',
  })}\n`
  assert.notEqual(parsePrompt(reordered), null, '键序不是框架判据：五键集合与各字段规则才是')

  // 端到端：这些字节在相位里各记一次 E_PROMPT_INVALID，零宿主调用。
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10, text: line.slice(0, -1) })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20, text: `${line}\n` })
  writePrompt(workDir, SESSION, TP3, { createdAt: 30, text: line.replace(/\n$/, ' \n') })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host).run()
  assert.equal(outcome.seen, 3)
  assert.equal(outcome.failed, 3)
  assert.equal(outcome.codes[CHAT_PROMPT_CODE.INVALID], 3)
  assert.deepEqual(fake.calls, [], '框架不合格的行绝不被投进会话')
})

/* ============================================================ PDL-48 P3-2 探测失败 */

test('PDL-48 声明文件 stat 失败 ≠ 会话不存在：E_PROMPT_SESSION_NOT_READY + deferred，且绝不入闩（P3-2）', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const latch = new Map()
  const statPath = async () => { throw pathErrorWithCode('EACCES') }
  const fake = fakeHost()
  const first = await phaseOf(workDir, fake.host, { hasLocalSession: async () => false, latch, statPath }).run()
  assert.equal(first.seen, 1)
  assert.equal(first.deferred, 1)
  assert.equal(first.failed, 0, '读不到不是"会话不存在"')
  assert.equal(first.codes[CHAT_PROMPT_CODE.SESSION_NOT_READY], 1)
  assert.equal(first.lastCode, CHAT_PROMPT_CODE.SESSION_NOT_READY)
  assert.equal(latch.size, 0, '读不到 ≠ 不可能存在：绝不入闩')
  assert.deepEqual(fake.calls, [])

  // 下一轮仍然重试（不是粘住的错误判决）。
  const second = await phaseOf(workDir, fake.host, { hasLocalSession: async () => false, latch, statPath }).run()
  assert.equal(second.deferred, 1)
  assert.equal(second.codes[CHAT_PROMPT_CODE.SESSION_NOT_READY], 1)
  assert.equal(latch.size, 0)

  // 对照组：ENOENT 才是"确实没有声明"（unknown + 入闩）——两条路必须分得开。
  const unknown = await phaseOf(workDir, fake.host, {
    hasLocalSession: async () => false, latch: new Map(),
    statPath: async () => { throw pathErrorWithCode('ENOENT') },
  }).run()
  assert.equal(unknown.codes[CHAT_PROMPT_CODE.SESSION_UNKNOWN], 1)
})

/* ============================================================ PDL-49 P3-3 坏时钟 */

test('PDL-49 坏时钟绝不写 atMs:0：回退 Date.now()，账本回读干净；两个时钟都坏则跳过落账（P3-3）', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const ledgerFile = path.join(ledgerDir, 'prompt-ledger.json')
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const ledger = createPromptLedger({ filePath: ledgerFile, now: () => NOW_MS })
  const fake = fakeHost()
  const before = Date.now()
  const outcome = await phaseOf(workDir, fake.host, { ledger, now: () => 0 }).run()
  assert.equal(outcome.seen, 1)
  assert.equal(outcome.delivered, 1, '坏时钟不阻止投递，只影响落账时间的来源')
  assert.equal(fake.calls.length, 1)
  const reloaded = await ledger.load()
  assert.equal(reloaded.ok, true, '账本必须仍然可读（旧实现写 atMs:0 后整本账不可读）')
  assert.notEqual(reloaded.problem, 'E_LEDGER_ENVELOPE_ITEM')
  const keys = Object.keys(reloaded.view).length
  assert.equal(keys > 0, true, 'KEYS > 0')
  const entry = reloaded.view[SESSION][0]
  assert.equal(Number.isInteger(entry.atMs) && entry.atMs > 0, true, 'atMs 必须是正整数')
  assert.equal(entry.atMs >= before, true, '回退到 Date.now() 的真实时刻')
  assert.equal(readFileSync(ledgerFile, 'utf8').includes('"atMs":0'), false)

  // 对照组：注入时钟与 Date.now() 都不可用 ⇒ 一条账本记录都不写，报 E_PROMPT_LEDGER_FAILED。
  const workDir2 = tempDir(t)
  const ledgerDir2 = tempDir(t)
  const ledgerFile2 = path.join(ledgerDir2, 'prompt-ledger.json')
  writePrompt(workDir2, SESSION, TP1, { createdAt: 10 })
  const ledger2 = createPromptLedger({ filePath: ledgerFile2, now: () => NOW_MS })
  const fake2 = fakeHost()
  const realNow = Date.now
  let outcome2
  try {
    Date.now = () => 0
    outcome2 = await phaseOf(workDir2, fake2.host, { ledger: ledger2, now: () => 0 }).run()
  } finally {
    Date.now = realNow
  }
  assert.equal(outcome2.delivered, 0, '没有可用时间戳 ⇒ 不落账 ⇒ 不算 delivered（P2-1）')
  assert.equal(outcome2.ledgerFailed, 1)
  assert.equal(outcome2.codes[CHAT_PROMPT_CODE.LEDGER_FAILED], 1)
  assert.equal(fake2.calls.length, 1, '消息确实投出去了')
  assert.equal(existsSync(ledgerFile2), false, '绝不为了"写点什么"而写 atMs:0')
})

/* ============================================================ PDL-50 P3-4 清码资格 */

test('PDL-50 相位没跑的失败周期绝不清掉上一条投递码；只有真的跑过且干净才清（P3-4）', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dsh-prompt-ran-'))
  t.after(() => { rmSync(home, { recursive: true, force: true }) })
  const store = new LocalStateStore(statePaths(home))
  store.writeChatPrompt({ code: CHAT_PROMPT_CODE.AGENT_BUSY, at: 1, codes: { [CHAT_PROMPT_CODE.AGENT_BUSY]: 1 } })
  const runtime = new V2SyncRuntime({ homeDir: home, allowLocalRepo: true, now: new Date(NOW_MS), markSynced: () => {} })

  // 无关的失败周期（分支不符）：相位根本没跑，视图是零值但 ran=false。
  const branchResult = await runV2Cycle(cycleOptions(new FakeGit({ branch: 'dev' })))
  assert.equal(branchResult.ok, false)
  assert.equal(branchResult.chatPrompt.ran, false)
  runtime.recordChatPrompt(branchResult.chatPrompt)
  assert.deepEqual(store.readChatPrompt(), {
    code: CHAT_PROMPT_CODE.AGENT_BUSY, at: 1, codes: { E_PROMPT_AGENT_BUSY: 1 },
  }, '没跑过的轮次不许有结论：上一条已知码必须原样在')

  // 对照：真的跑过（ran=true）且干净 ⇒ 允许清除。
  runtime.recordChatPrompt({
    seen: 0, delivered: 0, ledgerFailed: 0, alreadyDelivered: 0, failed: 0,
    deferred: 0, stopped: 0, latched: 0, retry: 0, unreadable: 0, ran: true, codes: {}, lastCode: '',
  })
  assert.equal(store.readChatPrompt(), null, '真的跑过且干净才清')
})

/* ============================================================ PDL-51/52 R1 单文件读取失败 */

test('PDL-51 R1：组内第一条消息读不出来 ⇒ 计 failed + E_PROMPT_QUEUE_UNREADABLE，本组停住、后面的不越过它', async (t) => {
  const workDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, {
    readText: async (sessionId, name) => {
      if (name === `${TP1}.json`) throw pathErrorWithCode('EIO')
      return readFileSync(path.join(workDir, CHAT_PROMPTS_DIR, sessionId, name), 'utf8')
    },
  }).run()
  assert.equal(outcome.seen, 2, '两条都是合法待发消息，都进 seen')
  assert.equal(outcome.failed, 1, '恰好这一条读不出来 ⇒ 一次确定的失败（不是"这一轮没读到"）')
  assert.equal(outcome.deferred, 0)
  assert.equal(outcome.stopped, 1, '排在它后面的那条不越队')
  assert.deepEqual(outcome.codes, { [CHAT_PROMPT_CODE.QUEUE_UNREADABLE]: 1 })
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.QUEUE_UNREADABLE)
  assert.deepEqual(fake.calls, [], '一条都没投：读不出来的那条之后的绝不被越过')
  assert.equal(outcome.seen, outcome.delivered + outcome.ledgerFailed + outcome.alreadyDelivered
    + outcome.failed + outcome.deferred + outcome.stopped + outcome.latched, '桶仍然互斥')
})

test('PDL-52 R1 对照：组内第二条读不出来 ⇒ 第一条先投出去，然后停在它这里', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const ledger = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, {
    ledger,
    readText: async (sessionId, name) => {
      if (name === `${TP2}.json`) throw pathErrorWithCode('EIO')
      return readFileSync(path.join(workDir, CHAT_PROMPTS_DIR, sessionId, name), 'utf8')
    },
  }).run()
  assert.equal(outcome.seen, 2)
  assert.equal(outcome.delivered, 1, '前面那条照常投递')
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.stopped, 0, '后面没有更多消息可停')
  assert.deepEqual(outcome.codes, { [CHAT_PROMPT_CODE.QUEUE_UNREADABLE]: 1 })
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.QUEUE_UNREADABLE)
  assert.deepEqual(fake.calls.map((call) => call[0].requestId), [TP1], '读不出来的那条之后没有投递')

  // 下一轮读取恢复 ⇒ TP2 被投出去；TP1 已落账 ⇒ alreadyDelivered（停止不是终态）。
  const second = fakeHost()
  const next = await phaseOf(workDir, second.host, { ledger }).run()
  assert.equal(next.delivered, 1)
  assert.equal(next.alreadyDelivered, 1)
  assert.deepEqual(second.calls.map((call) => call[0].requestId), [TP2])
})

/* ============================================================ PDL-53/54 R2 事实文件不依赖时钟 */

test('PDL-53 R2：坏时钟 + 坏账本时事实照样落盘（atMs:0）⇒ 重启不重投；账本与时钟恢复后补写为正数', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  const guardDir = tempDir(t)
  const ledgerFile = path.join(ledgerDir, 'prompt-ledger.json')
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  const real = createPromptLedger({ filePath: ledgerFile, now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const fake = fakeHost()
  const realNow = Date.now
  let first
  try {
    Date.now = () => 0
    // 注入时钟与 Date.now() 都不可用 ⇒ at() === 0；账本也不可写。
    first = await phaseOf(workDir, fake.host, {
      ledger: brokenWrite, pendingGuard: pendingGuardOf(guardDir), now: () => 0,
    }).run()
  } finally {
    Date.now = realNow
  }
  assert.equal(fake.calls.length, 1, '消息确实投出去了')
  assert.equal(first.delivered, 0)
  assert.equal(first.ledgerFailed, 1)
  assert.equal(first.codes[CHAT_PROMPT_CODE.LEDGER_FAILED], 1)
  assert.deepEqual(pendingEntriesOf(guardDir), [{ sessionId: SESSION, promptId: TP1, atMs: 0 }],
    '事实文件不依赖时钟：时刻不知道就记 0，事实照样在盘上')

  // 重启（新相位、新内存闩、同一份文件）：账本仍然写不进去 ⇒ 绝不重投。
  const restarted = fakeHost()
  const second = await phaseOf(workDir, restarted.host, {
    ledger: brokenWrite, pendingGuard: pendingGuardOf(guardDir),
  }).run()
  assert.deepEqual(restarted.calls, [], '重启后不重投（P1-1 的核心断言，时钟坏也不影响）')
  assert.equal(second.alreadyDelivered, 1)
  assert.equal(second.lastCode, CHAT_PROMPT_CODE.LEDGER_FAILED)

  // 账本与时钟都恢复：补写用当时的新时钟（正数），回读证明后从事实文件删掉。
  const good = createPromptLedger({ filePath: ledgerFile, now: () => NOW_MS })
  const third = fakeHost()
  const thirdOutcome = await phaseOf(workDir, third.host, { ledger: good, pendingGuard: pendingGuardOf(guardDir) }).run()
  assert.deepEqual(third.calls, [], '补写轮次绝不投递')
  assert.equal(thirdOutcome.lastCode, '', '补写成功 ⇒ 不再报账本失败')
  assert.deepEqual(pendingEntriesOf(guardDir), [], '已经落账 ⇒ 事实从清单里删掉')
  const reloaded = await good.load()
  assert.equal(reloaded.ok, true)
  assert.equal(ledgerHasPrompt(reloaded.view, SESSION, TP1), true)
  assert.equal(reloaded.view[SESSION][0].atMs > 0, true, '账本里的时刻必须是正数（绝不写 0 的坏记录）')
})

test('PDL-54 R2：事实文件写不进去 ⇒ 只剩内存闩，并且本组当场停住、不再往下投', async (t) => {
  const workDir = tempDir(t)
  const ledgerDir = tempDir(t)
  writePrompt(workDir, SESSION, TP1, { createdAt: 10 })
  writePrompt(workDir, SESSION, TP2, { createdAt: 20 })
  const real = createPromptLedger({ filePath: path.join(ledgerDir, 'prompt-ledger.json'), now: () => NOW_MS })
  const brokenWrite = {
    load: () => real.load(),
    record: async () => ({ ok: false, view: {}, problem: 'E_LEDGER_STORAGE_UNAVAILABLE' }),
  }
  const unwritableGuard = { file: 'unwritable', load: async () => [], save: async () => false }
  const guard = new Set()
  const fake = fakeHost()
  const outcome = await phaseOf(workDir, fake.host, {
    ledger: brokenWrite, pendingGuard: unwritableGuard, deliveredUnledgered: guard,
  }).run()
  assert.equal(fake.calls.length, 1, '只投了第一条')
  assert.equal(outcome.ledgerFailed, 1)
  assert.equal(outcome.stopped, 1, '没有持久事实可写的消息之后，本组不再往下投（fail-closed）')
  assert.equal(guard.size, 1, '进程内闩记住第一条')
  assert.equal(outcome.lastCode, CHAT_PROMPT_CODE.LEDGER_FAILED)
  assert.equal(outcome.seen, outcome.delivered + outcome.ledgerFailed + outcome.alreadyDelivered
    + outcome.failed + outcome.deferred + outcome.stopped + outcome.latched)

  const second = fakeHost()
  await phaseOf(workDir, second.host, {
    ledger: brokenWrite, pendingGuard: unwritableGuard, deliveredUnledgered: guard,
  }).run()
  assert.deepEqual(second.calls, [], '本进程内仍然绝不重投')
})
