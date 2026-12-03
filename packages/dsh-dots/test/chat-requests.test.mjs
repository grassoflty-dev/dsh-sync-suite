/**
 * 平板 → 电脑「新建云端对话」请求文件（`chat-requests/**`）的纯模型单测。
 *
 * 语义锁定自 `.tmp/b35/CONTRACT.md` §1–§3：请求文件平板写、ack 文件插件写一次，
 * 谁也不重写对方的文件；过期判定 `now - createdAt >= 86_400_000`。
 *
 * 本测试**不动 dist**：`src/chats/requests.ts` 是零 import 的纯模块，用已安装的
 * typescript 在系统临时目录里就地转译成 `.mjs` 再 import，因此
 * `packages/dsh-dots/dist` 与 HEAD 38038e5 逐字节一致，Lead 的 DSH 重启不被阻断。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(pkgDir, 'package.json'))
const ts = require('typescript')

const srcFile = path.join(pkgDir, 'src', 'chats', 'requests.ts')
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'dsh-chat-requests-'))
const dest = path.join(tmpRoot, 'requests.mjs')
const js = ts.transpileModule(readFileSync(srcFile, 'utf8'), {
  fileName: srcFile,
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
writeFileSync(dest, js, 'utf8')
const mod = await import(pathToFileURL(dest).href)
after(() => rmSync(tmpRoot, { recursive: true, force: true }))

const {
  CHAT_REQUESTS_DIR,
  REQUEST_ID_PATTERN,
  MAX_REQUESTS_PER_CYCLE,
  MAX_REQUEST_TITLE_LENGTH,
  isChatRequestId,
  isChatRequestFileName,
  requestPathOf,
  ackPathOf,
  isConfinedChatAckPath,
  parseChatRequest,
  parseChatAck,
  ackTextOf,
  verdictOf,
  sortRequestFileNames,
  REQUEST_INVALID_CODE,
  REQUEST_INVALID_MESSAGE,
  SESSION_CREATE_FAILED_CODE,
  SESSION_CREATE_FAILED_MESSAGE,
  HOST_UNAVAILABLE_CODE,
  HOST_UNAVAILABLE_MESSAGE,
  TITLE_NOT_APPLIED_CODE,
  TITLE_NOT_APPLIED_MESSAGE,
} = mod

/** 固定的合法请求 id（16 个小写十六进制）。 */
const ID = 'cr-0123456789abcdef'
const CREATED_AT = 1_780_000_000_000
const TITLE = '周报提纲'

/** 一行合法请求文本；`extra` 覆盖字段，用来造各类非法行。 */
const requestText = (extra = {}) =>
  JSON.stringify({ v: 1, requestId: ID, state: 'pending', title: TITLE, createdAt: CREATED_AT, deviceId: 'tablet-a', ...extra })

/** 一行合法 ack 文本（`created`）。 */
const ackText = (extra = {}) =>
  JSON.stringify({ v: 1, requestId: ID, state: 'created', sessionId: 'sess-1', code: '', message: '', at: CREATED_AT + 300_000, ...extra })

/* ------------------------------------------------------------------ CRQ-01 */

test('CRQ-01a 合法 id 与请求文件名被接受（只有 16 个小写十六进制）', () => {
  assert.equal(isChatRequestId(ID), true)
  assert.equal(isChatRequestId('cr-0000000000000000'), true)
  assert.equal(isChatRequestId('cr-ffffffffffffffff'), true)
  assert.equal(isChatRequestFileName(`${ID}.json`), true)
})

test('CRQ-01b 大写十六进制 / 15 与 17 位 / 缺前缀 / 非十六进制一律拒绝', () => {
  const rejects = [
    ['大写十六进制', 'cr-0123456789ABCDEF'],
    ['单个大写', 'cr-0123456789abcdeF'],
    ['15 位', 'cr-0123456789abcde'],
    ['17 位', 'cr-0123456789abcdef0'],
    ['缺前缀', '0123456789abcdef'],
    ['错前缀', 'cx-0123456789abcdef'],
    ['非十六进制', 'cr-0123456789abcdeg'],
    ['前缀后连字符', 'cr_0123456789abcdef'],
    ['空串', ''],
    ['尾部换行', `${ID}\n`],
    ['前后空格', ` ${ID} `],
  ]
  for (const [label, value] of rejects) assert.equal(isChatRequestId(value), false, label)
  for (const value of [null, undefined, 42, {}, [], true]) {
    assert.equal(isChatRequestId(value), false, `非字符串 ${String(value)}`)
  }
})

test('CRQ-01c .ack.json / .. / 子目录 / 绝对路径 / 反斜杠都不是请求文件名', () => {
  const rejects = [
    `${ID}.ack.json`,
    'cr-0123456789abcdef.',
    '..json',
    `../${ID}.json`,
    `sub/${ID}.json`,
    `C:/repo/chat-requests/${ID}.json`,
    `chat-requests\\${ID}.json`,
    `${ID}.json.bak`,
    '.json',
    'chat-requests/',
  ]
  for (const name of rejects) assert.equal(isChatRequestFileName(name), false, name)
  assert.equal(isChatRequestFileName(`${ID}.ack.json`), false, 'ack 文件绝不能当请求文件读')
})

test('CRQ-01d isConfinedChatAckPath 只接受唯一字面形状', () => {
  assert.equal(CHAT_REQUESTS_DIR, 'chat-requests')
  assert.equal(isConfinedChatAckPath(`chat-requests/${ID}.ack.json`), true)
  assert.equal(isConfinedChatAckPath(`chat-requests/${ID}.json`), false, '请求文件不是 ack 路径')
  assert.equal(isConfinedChatAckPath('chat-requests'), false)
  assert.equal(isConfinedChatAckPath(`chat-requests/${ID}.ack.json/`), false)
  assert.equal(isConfinedChatAckPath(`chats/${ID}.ack.json`), false, '目录必须逐字等于 chat-requests')
  assert.equal(isConfinedChatAckPath(''), false)
})

test('CRQ-01e isConfinedChatAckPath 拒绝反斜杠 / 盘符 / 前导斜杠 / 点段 / 大写 / 超长名', () => {
  const rejects = [
    `chat-requests\\${ID}.ack.json`,
    `C:chat-requests/${ID}.ack.json`,
    `C:/chat-requests/${ID}.ack.json`,
    `/chat-requests/${ID}.ack.json`,
    `chat-requests/../${ID}.ack.json`,
    `chat-requests/./${ID}.ack.json`,
    `chat-requests//${ID}.ack.json`,
    `chat-requests/sub/${ID}.ack.json`,
    `chat-requests/cr-0123456789ABCDEF.ack.json`,
    `chat-requests/cr-0123456789abcde.ack.json`,
    `chat-requests/cr-0123456789abcdef0.ack.json`,
    `chat-requests/${ID}.ack.json.bak`,
    `chat-requests/${ID}.ack.json${'x'.repeat(200)}`,
  ]
  for (const value of rejects) assert.equal(isConfinedChatAckPath(value), false, value)
  for (const value of [null, undefined, 42, {}]) {
    assert.equal(isConfinedChatAckPath(value), false, `非字符串 ${String(value)}`)
  }
})

/* ------------------------------------------------------------------ CRQ-02 */

test('CRQ-02a 合法 id 的路径字面量精确（POSIX，仓库相对）', () => {
  assert.equal(requestPathOf(ID), `chat-requests/${ID}.json`)
  assert.equal(ackPathOf(ID), `chat-requests/${ID}.ack.json`)
  assert.equal(isConfinedChatAckPath(ackPathOf(ID)), true)
  assert.equal(isChatRequestFileName(requestPathOf(ID).split('/')[1]), true)
})

test('CRQ-02b 坏 id 的路径构造返回空串（绝不用未受信输入拼路径）', () => {
  const bad = ['', '..', '../' + ID, `${ID}/x`, 'CR-0123456789ABCDEF', 'cr-0123456789abcde', `${ID} `, `${ID}.json`]
  for (const id of bad) {
    assert.equal(requestPathOf(id), '', `requestPathOf(${JSON.stringify(id)})`)
    assert.equal(ackPathOf(id), '', `ackPathOf(${JSON.stringify(id)})`)
  }
  for (const id of [null, undefined, 42, {}]) {
    assert.equal(requestPathOf(id), '')
    assert.equal(ackPathOf(id), '')
  }
})

test('CRQ-02c REQUEST_ID_PATTERN 没有 g 标志，重复调用不受 lastIndex 影响', () => {
  assert.equal(REQUEST_ID_PATTERN instanceof RegExp, true)
  assert.equal(REQUEST_ID_PATTERN.global, false)
  assert.equal(REQUEST_ID_PATTERN.test(ID), true)
  assert.equal(REQUEST_ID_PATTERN.test(ID), true, '带 g 时第二次会因 lastIndex 变 false')
  assert.equal(isChatRequestId(ID), isChatRequestId(ID))
})

/* ------------------------------------------------------------------ CRQ-03 */

test('CRQ-03a ackTextOf 两个可写状态读回、键序逐字节固定；历史 `expired` 行仍能读回（但写不出来）', () => {
  const created = ackTextOf({ requestId: ID, state: 'created', sessionId: 'sess-1', atMs: CREATED_AT })
  assert.equal(
    created,
    '{"v":1,"requestId":"cr-0123456789abcdef","state":"created","sessionId":"sess-1","code":"","message":"","at":1780000000000}\n',
  )
  assert.deepEqual(parseChatAck(created), {
    v: 1, requestId: ID, state: 'created', sessionId: 'sess-1', code: '', message: '', at: CREATED_AT,
  })

  const failed = ackTextOf({
    requestId: ID, state: 'failed', code: SESSION_CREATE_FAILED_CODE, message: SESSION_CREATE_FAILED_MESSAGE, atMs: 7,
  })
  assert.deepEqual(parseChatAck(failed), {
    v: 1, requestId: ID, state: 'failed', sessionId: '', code: 'E_SESSION_CREATE_FAILED', message: '电脑端创建会话失败，未创建会话', at: 7,
  })

  // b39：`expired` 不在写侧了，但 Git 历史 / 旧平板里真的有这一行——读侧必须继续认得，
  // 否则一条**已经发生**的回执会变成坏行。这一行只能是历史字节，不能由 ackTextOf 产出。
  const historicalExpired = '{"v":1,"requestId":"cr-0123456789abcdef","state":"expired","sessionId":"","code":"E_REQUEST_EXPIRED","message":"请求已超过 24 小时未处理，未创建会话","at":8}\n'
  assert.deepEqual(parseChatAck(historicalExpired), {
    v: 1, requestId: ID, state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED', message: '请求已超过 24 小时未处理，未创建会话', at: 8,
  })

  const titled = ackTextOf({
    requestId: ID, state: 'created', sessionId: 'sess-2', code: TITLE_NOT_APPLIED_CODE, message: TITLE_NOT_APPLIED_MESSAGE, atMs: 9,
  })
  assert.deepEqual(parseChatAck(titled), {
    v: 1, requestId: ID, state: 'created', sessionId: 'sess-2', code: 'E_TITLE_NOT_APPLIED', message: '会话已创建，标题未设置', at: 9,
  })
})

test('CRQ-03b ackTextOf 缺省字段落成空串、恰好一行且 LF 结尾', () => {
  const line = ackTextOf({ requestId: ID, state: 'failed', atMs: 0 })
  assert.equal(line, '{"v":1,"requestId":"cr-0123456789abcdef","state":"failed","sessionId":"","code":"","message":"","at":0}\n')
  assert.equal(line.split('\n').length, 2, '只有末尾一个换行')
  assert.equal(line.endsWith('\n'), true)
  assert.equal(line.includes('\r'), false)
  assert.equal(parseChatAck(line).state, 'failed')
  // 写侧只有 `created` / `failed` 两个状态：历史 `expired` 只能经 parseChatAck 读回（CRQ-03a）。
})

/* ------------------------------------------------------------------ CRQ-04 */

test('CRQ-04a 请求解析：v / state / createdAt 非法一律 null', () => {
  const rejects = [
    ['v=2', requestText({ v: 2 })],
    ['v="1"', requestText({ v: '1' })],
    ['缺 v', JSON.stringify({ requestId: ID, state: 'pending', title: TITLE, createdAt: CREATED_AT, deviceId: 'tablet-a' })],
    ['state=done', requestText({ state: 'done' })],
    ['state 大写', requestText({ state: 'Pending' })],
    ['createdAt 小数', requestText({ createdAt: 1.5 })],
    ['createdAt 负数', requestText({ createdAt: -1 })],
    ['createdAt 字符串', requestText({ createdAt: '1780000000000' })],
    ['createdAt Infinity', '{"v":1,"requestId":"cr-0123456789abcdef","state":"pending","title":"x","createdAt":1e999,"deviceId":"tablet-a"}'],
    ['createdAt NaN', '{"v":1,"requestId":"cr-0123456789abcdef","state":"pending","title":"x","createdAt":null,"deviceId":"tablet-a"}'],
  ]
  for (const [label, text] of rejects) assert.equal(parseChatRequest(text), null, label)
})

test('CRQ-04b 请求解析：title 空 / 超 80 / 非字符串一律 null，合法标题被 trim', () => {
  const rejects = [
    ['空串', requestText({ title: '' })],
    ['纯空白', requestText({ title: '   ' })],
    ['81 字', requestText({ title: '标'.repeat(81) })],
    ['数字', requestText({ title: 42 })],
    ['缺 title', JSON.stringify({ v: 1, requestId: ID, state: 'pending', createdAt: CREATED_AT, deviceId: 'tablet-a' })],
  ]
  for (const [label, text] of rejects) assert.equal(parseChatRequest(text), null, label)

  const ok = parseChatRequest(requestText({ title: '  周报提纲  ' }))
  assert.equal(ok.title, '周报提纲', '返回的 title 必须 trim')
  assert.equal(parseChatRequest(requestText({ title: '标'.repeat(80) })).title.length, 80, '正好 80 字要接受')
})

test('CRQ-04c 请求解析：deviceId 空 / 33 字 / 非字符串一律 null，32 字可以', () => {
  for (const [label, text] of [
    ['空串', requestText({ deviceId: '' })],
    ['纯空白', requestText({ deviceId: '   ' })],
    ['33 字', requestText({ deviceId: 'd'.repeat(33) })],
    ['数字', requestText({ deviceId: 7 })],
    ['缺字段', JSON.stringify({ v: 1, requestId: ID, state: 'pending', title: TITLE, createdAt: CREATED_AT })],
  ]) assert.equal(parseChatRequest(text), null, label)

  assert.equal(parseChatRequest(requestText({ deviceId: 'd'.repeat(32) })).deviceId.length, 32)
})

test('CRQ-04d 请求解析：数组 / null / 坏 JSON / 空串 / 缺 requestId 一律 null', () => {
  const rejects = [
    ['数组', '[]'],
    ['null', 'null'],
    ['数字', '1'],
    ['坏 JSON', '{"v":1,'],
    ['空串', ''],
    ['只有空白', '   \n'],
    ['缺 requestId', JSON.stringify({ v: 1, state: 'pending', title: TITLE, createdAt: CREATED_AT, deviceId: 'tablet-a' })],
    ['requestId 大写', requestText({ requestId: 'cr-0123456789ABCDEF' })],
    ['requestId 是文件名', requestText({ requestId: `${ID}.json` })],
  ]
  for (const [label, text] of rejects) assert.equal(parseChatRequest(text), null, label)
  for (const value of [null, undefined, 42, {}]) assert.equal(parseChatRequest(value), null)
})

test('CRQ-04e 请求解析：未知多余字段被忽略（前向兼容）', () => {
  const text = requestText({ preset: 'standard', cwd: 'C:/secret', future: { a: 1 } })
  const doc = parseChatRequest(text)
  assert.deepEqual(Object.keys(doc).sort(), ['createdAt', 'deviceId', 'requestId', 'state', 'title', 'v'])
  assert.equal(doc.state, 'pending')
  assert.equal(doc.preset, undefined, '多余字段绝不透传到 doc')
})

/* ------------------------------------------------------------------ CRQ-05 */

test('CRQ-05a ack 解析：state 越界 / 非字符串字段 / at 小数一律 null', () => {
  const rejects = [
    ['state=pending', ackText({ state: 'pending' })],
    ['state 未知', ackText({ state: 'done' })],
    ['sessionId 数字', ackText({ sessionId: 1 })],
    ['sessionId 缺', JSON.stringify({ v: 1, requestId: ID, state: 'created', code: '', message: '', at: 1 })],
    ['code 数字', ackText({ code: 1 })],
    ['message null', ackText({ message: null })],
    ['at 小数', ackText({ at: 1.5 })],
    ['at 字符串', ackText({ at: '1' })],
    ['at 负数', ackText({ at: -1 })],
    ['v=2', ackText({ v: 2 })],
    ['requestId 非法', ackText({ requestId: 'cr-xyz' })],
    ['坏 JSON', '{"v":1,'],
    ['数组', '[]'],
    ['空串', ''],
  ]
  for (const [label, text] of rejects) assert.equal(parseChatAck(text), null, label)
})

test('CRQ-05b ack 解析：最小合法行（空 sessionId/code/message）读回', () => {
  const doc = parseChatAck(ackText({ sessionId: '', at: 0 }))
  assert.deepEqual(doc, { v: 1, requestId: ID, state: 'created', sessionId: '', code: '', message: '', at: 0 })
  const failed = parseChatAck(ackText({ state: 'failed', sessionId: '', code: REQUEST_INVALID_CODE, message: REQUEST_INVALID_MESSAGE }))
  assert.equal(failed.code, 'E_REQUEST_INVALID')
  assert.equal(failed.message, '请求格式不合法，未创建会话')
})

/* ------------------------------------------------------------------ CRQ-06 */

test('CRQ-06a verdictOf：cancelled 跳过（不写 ack、不建会话）', () => {
  const verdict = verdictOf({ fileName: `${ID}.json`, text: requestText({ state: 'cancelled' }), nowMs: CREATED_AT + 1 })
  assert.deepEqual(verdict, { action: 'skip', reason: 'cancelled' })
})

test('CRQ-06b verdictOf：没有有效期——TTL-1 / 正好 24h / 一年后 / 十年后都是 create，坏时钟也照样 create', () => {
  const text = requestText()
  const expectedCreate = {
    action: 'create',
    doc: { v: 1, requestId: ID, state: 'pending', title: TITLE, createdAt: CREATED_AT, deviceId: 'tablet-a' },
  }
  // 旧的「沉默 24 小时 = 拒绝」已删除：仓库里的待处理请求没有有效期，桌面端下次 pull 就采纳。
  for (const age of [0, 86_400_000 - 1, 86_400_000, 86_400_000 + 1, 365 * 86_400_000, 3_650 * 86_400_000]) {
    assert.deepEqual(verdictOf({ fileName: `${ID}.json`, text, nowMs: CREATED_AT + age }), expectedCreate, `age=${age}`)
  }
  // 时间不再是判定输入：时钟坏了（NaN / Infinity）也不许变成一次拒绝，否则坏时钟就成了"不同意"。
  for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
    assert.deepEqual(verdictOf({ fileName: `${ID}.json`, text, nowMs }), expectedCreate, `clock=${nowMs}`)
  }
})

test('CRQ-06c verdictOf：文件名不合法跳过（绝不因文件名去读别的路径）', () => {
  for (const fileName of [`${ID}.ack.json`, `../${ID}.json`, `sub/${ID}.json`, `${ID}.JSON`, 'index.json', '']) {
    assert.deepEqual(verdictOf({ fileName, text: requestText(), nowMs: CREATED_AT }), { action: 'skip', reason: 'invalid-name' })
  }
})

test('CRQ-06d verdictOf：读不到 → skip（不写回执、下一轮重试）；解析不了 → 拒绝，带精确码与中文文案', () => {
  // 评审 P1-4：`text === null` 是**瞬时读失败**（EACCES / 杀毒锁 / 与 pull 撞车），不是"格式不合法"。
  // 把它写成终态 `E_REQUEST_INVALID` 会永久杀掉一条合法请求，还对用户说假话。
  assert.deepEqual(verdictOf({ fileName: `${ID}.json`, text: null, nowMs: CREATED_AT }), {
    action: 'skip', reason: 'unreadable',
  })
  assert.deepEqual(verdictOf({ fileName: `${ID}.json`, text: '{"v":1,', nowMs: CREATED_AT }), {
    action: 'reject', code: REQUEST_INVALID_CODE, message: REQUEST_INVALID_MESSAGE,
  })
  assert.deepEqual(verdictOf({ fileName: `${ID}.json`, text: requestText({ title: '' }), nowMs: CREATED_AT }), {
    action: 'reject', code: REQUEST_INVALID_CODE, message: REQUEST_INVALID_MESSAGE,
  })
  assert.deepEqual(verdictOf({ fileName: `${ID}.json`, text: requestText({ v: 9 }), nowMs: CREATED_AT }), {
    action: 'reject', code: REQUEST_INVALID_CODE, message: REQUEST_INVALID_MESSAGE,
  })
})

test('CRQ-06e verdictOf：合法 pending → create，且 doc 的 title 已 trim', () => {
  const verdict = verdictOf({ fileName: `${ID}.json`, text: requestText({ title: '  周报提纲  ' }), nowMs: CREATED_AT + 5 })
  assert.equal(verdict.action, 'create')
  assert.equal(verdict.doc.title, TITLE)
  assert.equal(verdict.doc.requestId, ID)
})

/* ------------------------------------------------------------------ CRQ-07 */

test('CRQ-07a sortRequestFileNames 过滤掉 ack 与非请求文件，并按字节升序', () => {
  const names = [
    `cr-ffffffffffffffff.json`,
    `${ID}.ack.json`,
    'index.json',
    `cr-0000000000000000.json`,
    `sub/cr-1111111111111111.json`,
    `cr-8000000000000000.json`,
    `${ID}.json`,
  ]
  assert.deepEqual(sortRequestFileNames(names), [
    `cr-0000000000000000.json`,
    `${ID}.json`,
    `cr-8000000000000000.json`,
    `cr-ffffffffffffffff.json`,
  ])
})

test('CRQ-07b sortRequestFileNames 重复项稳定、不改入参、非数组安全', () => {
  const names = [`${ID}.json`, 'cr-0000000000000000.json', `${ID}.json`]
  const copy = [...names]
  const sorted = sortRequestFileNames(names)
  assert.deepEqual(sorted, ['cr-0000000000000000.json', `${ID}.json`, `${ID}.json`])
  assert.deepEqual(names, copy, '入参必须原样')
  assert.notEqual(sorted, names, '必须返回新数组')
  assert.deepEqual(sortRequestFileNames([]), [])
  assert.deepEqual(sortRequestFileNames([`${ID}.ack.json`]), [])
  for (const value of [undefined, null, 0, 'x', {}]) assert.deepEqual(sortRequestFileNames(value), [])
})

/* ------------------------------------------------------------------ CRQ-08 */

test('CRQ-08a 冻结常量：改一个值必须是有意改测试', () => {
  // b39 删除：24 小时有效期不是本侧的概念了（请求没有有效期，过期状态只留作历史读取）。
  assert.equal('REQUEST_TTL_MS' in mod, false, 'REQUEST_TTL_MS 必须已从模块消失')
  assert.equal(MAX_REQUESTS_PER_CYCLE, 5, '每轮 5 条仍是吞吐上限，与同意与否无关')
  assert.equal(MAX_REQUEST_TITLE_LENGTH, 80)
  assert.equal(CHAT_REQUESTS_DIR, 'chat-requests')
})

test('CRQ-08b 中文文案与错误码逐字冻结（契约 §3 表格）；过期码与文案已删除', () => {
  assert.equal(REQUEST_INVALID_CODE, 'E_REQUEST_INVALID')
  assert.equal(REQUEST_INVALID_MESSAGE, '请求格式不合法，未创建会话')
  // 过期码与「请求已超过 24 小时…」文案随状态一起消失：ack 里不再可能有第二句"没被处理"的话。
  assert.equal('REQUEST_EXPIRED_CODE' in mod, false, 'E_REQUEST_EXPIRED 必须已从模块消失')
  assert.equal('REQUEST_EXPIRED_MESSAGE' in mod, false, '过期文案必须已从模块消失')
  assert.equal(SESSION_CREATE_FAILED_CODE, 'E_SESSION_CREATE_FAILED')
  assert.equal(SESSION_CREATE_FAILED_MESSAGE, '电脑端创建会话失败，未创建会话')
  assert.equal(HOST_UNAVAILABLE_CODE, 'E_HOST_UNAVAILABLE')
  assert.equal(HOST_UNAVAILABLE_MESSAGE, '电脑端没有可用的会话创建接口，未创建会话')
  assert.equal(TITLE_NOT_APPLIED_CODE, 'E_TITLE_NOT_APPLIED')
  assert.equal(TITLE_NOT_APPLIED_MESSAGE, '会话已创建，标题未设置')
})
