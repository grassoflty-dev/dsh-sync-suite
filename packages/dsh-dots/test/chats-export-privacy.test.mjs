/**
 * 会话导出的**发布白名单**回归测试（FAILURE-MODES §13 第一行 / FEATURE-BACKLOG §8 第 14 条）。
 *
 * 这条缺陷的真机事实：`buildChatExport()` 曾逐行原样序列化，于是完整系统提示词（3035 字符）、
 * 合成的 `runtime-context` user 记录、三份重复的私有推理（`content[].type="reasoning"`、
 * `stream[].type="reasoning-chunks"`、`message.source.replayState.blocks[]`）、`request/header`
 * 里的工具 JSON schema、`tool/result` 正文全部进了共享仓库与 Git 历史。
 *
 * 本文件钉住修复后的合同：**存下来的字节 = 只读视图能消费的投影**，不是一个事件都不少的原流。
 * 断言一律基于「解析产物后的形状」，不是「某个 marker 字符串不出现」——只有形状断言才能让
 * 将来新增的事件类型在没人决定要不要发布时被挡住。
 *
 * 夹具全部是现造 JSON 行（不读真实 `~/.dsh`、不碰真机路径），`buildChatExport` 是纯函数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { buildChatExport, ChatExportError } from '../dist/chats/index.js'
// 名字表 + 谓词直接从 dist/chats/exportChats.js 取（后续 lane 也从这里 import；
// 本 lane 不允许改 `src/chats/index.ts`，所以不经过 barrel 再导出）。
import { USER_MESSAGE_SOURCE_ALLOW, isUserAuthoredSource } from '../dist/chats/exportChats.js'

/* -------------------------------------------------------------------------- */
/* 夹具                                                                        */
/* -------------------------------------------------------------------------- */

const NOW = new Date('2026-11-18T05:00:00Z')
const T = 1700000000000
const INFO = { sessionId: 'sess-p1', slug: '--slug--', file: '/tmp/x/session.v4.jsonl.zstd', bytes: 1, mtime: 1700000010000 }
const HEADER = { type: 'session', version: 4, id: 'sess-p1', createdAt: T, cwd: '/proj', agentPreset: 'dots' }

/** 只读客户端能消费的事件类型（与 `exportChats.ts` 的 allow-list 逐字对应）。 */
const ALLOWED_TYPES = ['session', 'session/title', 'user/message', 'assistant/message', 'tool/call', 'agent-preset/selected']

/** 首行是 header 的一组行 → `ChatSessionSource`（events 不含 header，与 readSessionEvents 同形）。 */
function sessionFrom(rows, extra = {}) {
  const header = rows[0]
  return {
    header,
    events: rows.slice(1),
    rawJsonl: `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`,
    badLines: 0,
    truncated: false,
    ...extra,
  }
}

const build = (session) => buildChatExport(INFO, session, { deviceId: 'pc-a', now: NOW })
const rowsOf = (built) => built.jsonl.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))
const typesOf = (built) => rowsOf(built).map((row) => row.type)
const sha256Of = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

/** 结构断言：产物里的类型集合必须是 allow-list 的子集（不是「这些 marker 不在」）。 */
function assertAllowListed(built) {
  for (const type of typesOf(built)) {
    assert.ok(ALLOWED_TYPES.includes(type), `产物里出现了未登记的事件类型：${type}`)
  }
}

const user = (text, seq = 1, extraData = {}) => ({
  type: 'user/message', seq, time: T + seq, data: { role: 'user', content: [{ type: 'text', text }], ...extraData },
})
const assistant = (content, seq = 2, extraData = {}) => ({
  type: 'assistant/message', seq, time: T + seq, data: { role: 'assistant', message: { role: 'assistant', content }, ...extraData },
})

/* -------------------------------------------------------------------------- */
/* 1. 逐类丢弃 / 逐类重建                                                       */
/* -------------------------------------------------------------------------- */

test('导出白名单：system/message（完整系统提示词）整行丢弃', () => {
  const SYSTEM = 'SYSTEM-PROMPT-MARKER-3035-CHARS'
  const built = build(sessionFrom([
    HEADER,
    { type: 'system/message', seq: 10, time: T + 10, data: { role: 'system', content: [{ type: 'text', text: SYSTEM }] } },
    user('hello'),
  ]))
  assert.equal(built.jsonl.includes(SYSTEM), false)
  assert.equal(typesOf(built).includes('system/message'), false)
  assert.equal(typesOf(built).includes('user/message'), true)
  assertAllowListed(built)
})

test('导出白名单：旧形状 user 事件把正文放在 data.text 时归一化成 text 块（不发布 text 键）', () => {
  // 既有夹具（chat-export-auto CE-04）用 `{type:'user/message', data:{text}}` 这个形状；
  // 它没有 content，若不归一化，两段不同正文会投影成同一份载荷（sha256 失去变更锚点）。
  // b59 P3-3：归一化的落点从「字符串 content」改成「text 块数组」，与块数组正文同形。
  const built = build(sessionFrom([
    HEADER,
    { type: 'user/message', seq: 1, time: T + 1, data: { text: '旧形状正文' } },
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.deepEqual(users[0].data, { content: [{ type: 'text', text: '旧形状正文' }] })
  assert.equal('text' in users[0].data, false, '不允许把 data.text 这个键原样抄出去')
  assert.equal(users[0].data.content[0].type, 'text')
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('导出白名单：runtime-context 合成 user 记录丢弃，普通 user 消息保留', () => {
  const RUNTIME = '<system-reminder>RUNTIME-CONTEXT-MARKER</system-reminder>'
  const built = build(sessionFrom([
    HEADER,
    {
      type: 'user/message', seq: 12, time: T + 12,
      data: {
        role: 'user',
        content: [{ type: 'text', text: RUNTIME }],
        source: { kind: 'runtime-context', sections: [{ name: 'working-directory:current' }] },
      },
    },
    user('真正的问题是这句'),
  ]))
  assert.equal(built.jsonl.includes('RUNTIME-CONTEXT-MARKER'), false)
  assert.equal(built.jsonl.includes('working-directory:current'), false)
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.deepEqual(Object.keys(users[0].data), ['role', 'content'])
  assert.deepEqual(users[0].data.content, [{ type: 'text', text: '真正的问题是这句' }])
  assertAllowListed(built)
})

/* -------------------------------------------------------------------------- */
/* 1b. b59 评审收口：source 白名单 / 空块 / 字符串正文 / 重复 header / 标题降级   */
/* -------------------------------------------------------------------------- */

test('导出白名单：user/message 的 source 是 allow-list——只有缺失或 kind:"user" 才发布', () => {
  // P2-2：真实数据里有 19 种 `source.kind`（skill-catalog / agent-instructions / time-context …），
  // 只有 `user` 是真人打的字。合成记录整行丢弃，绝不当成用户说的话发布。
  const built = build(sessionFrom([
    HEADER,
    user('SKILL-CATALOG-MARKER', 1, { source: { kind: 'skill-catalog' } }),
    user('KEPT-USER', 2, { source: { kind: 'user' } }),
    user('NO-SOURCE', 3),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(built.jsonl.includes('SKILL-CATALOG-MARKER'), false, '合成记录不是用户说的话')
  assert.equal(users.length, 2)
  assert.deepEqual(users.map((row) => row.data.content[0].text), ['KEPT-USER', 'NO-SOURCE'])
  assert.equal(built.meta.messageCount, 2)
  assertAllowListed(built)
})

test('导出白名单：source.kind 逐字判定——trim 后必须命中名字表，大小写与空对象 fail-closed', () => {
  // 白名单是**名字表 + 谓词**（`USER_MESSAGE_SOURCE_ALLOW` / `isUserAuthoredSource`），不是内联比较。
  const built = build(sessionFrom([
    HEADER,
    // 尾随空白的 kind trim 后是 `user`：发布。
    user('TRIMMED-KIND', 1, { source: { kind: 'user ' } }),
    // 大小写不折叠：`USER` 不在表里 ⇒ 丢弃。
    user('UPPER-KIND', 2, { source: { kind: 'USER' } }),
    // 空对象没有 kind（不是字符串）⇒ 丢弃（fail-closed）。
    user('EMPTY-SOURCE', 3, { source: {} }),
    // kind 不是字符串 ⇒ 丢弃。
    user('NON-STRING-KIND', 4, { source: { kind: 42 } }),
    // source 是字符串（不是对象）：旧形状没有 `kind` 可判定，按「无 source」发布。
    user('STRING-SOURCE', 5, { source: 'runtime-context' }),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.deepEqual(users.map((row) => row.data.content[0].text), ['TRIMMED-KIND', 'STRING-SOURCE'])
  assert.equal(built.jsonl.includes('UPPER-KIND'), false)
  assert.equal(built.jsonl.includes('EMPTY-SOURCE'), false)
  assert.equal(built.jsonl.includes('NON-STRING-KIND'), false)
  assert.equal(built.meta.messageCount, 2)
  assertAllowListed(built)
})

test('source 白名单谓词：未登记的未来 kind 与大小写变体都返回 false（只有改名字表才能放行）', () => {
  // 谓词是纯函数、不抛：未知 kind 只能通过显式编辑 `USER_MESSAGE_SOURCE_ALLOW` 变成可发布。
  assert.equal(isUserAuthoredSource(undefined), true)
  assert.equal(isUserAuthoredSource(null), true)
  assert.equal(isUserAuthoredSource('runtime-context'), true, '非对象 source 没有 kind 可判定')
  assert.equal(isUserAuthoredSource({}), false, '对象但没有 kind ⇒ fail-closed')
  assert.equal(isUserAuthoredSource({ kind: 42 }), false, 'kind 不是字符串 ⇒ fail-closed')
  assert.equal(isUserAuthoredSource({ kind: 'USER' }), false, '大小写敏感：USER 不在表里')
  assert.equal(isUserAuthoredSource({ kind: 'user' }), true)
  assert.equal(isUserAuthoredSource({ kind: ' user ' }), true)
  assert.equal(isUserAuthoredSource({ kind: 'future-synthetic-kind' }), false)
  assert.deepEqual([...USER_MESSAGE_SOURCE_ALLOW], ['user'], '名字表当前只登记 user')
  assert.equal(Object.isFrozen(USER_MESSAGE_SOURCE_ALLOW), true)
})

test('导出白名单：空 text 块不算正文——只含空块的 user / assistant 行整行丢弃且不计数', () => {
  // P3-2：`{type:'text',text:''}` 发布出去平板不渲染，却会计进 messageCount（数字与气泡不一致）。
  const built = build(sessionFrom([
    HEADER,
    user('real-question', 1),
    assistant([{ type: 'text', text: '' }], 2),
    { type: 'user/message', seq: 3, time: T + 3, data: { role: 'user', content: [{ type: 'text', text: '' }] } },
    assistant([{ type: 'text', text: '' }, { type: 'reasoning', text: 'SECRET-R3' }], 4),
  ]))
  assert.equal(typesOf(built).filter((type) => type === 'assistant/message').length, 0)
  assert.equal(rowsOf(built).filter((row) => row.type === 'user/message').length, 1)
  assert.equal(built.meta.messageCount, 1)
  assert.equal(built.jsonl.includes('SECRET-R3'), false)
  assertAllowListed(built)
})

test('导出白名单：assistant 的字符串 content 归一化成 text 块（不再整行丢弃）', () => {
  // P3-3：平板 `contentText` 认字符串正文，导出侧却整行丢掉 —— 与读侧不对称。
  const built = build(sessionFrom([
    HEADER,
    { type: 'assistant/message', seq: 2, time: T + 2, data: { role: 'assistant', content: 'ANSWER-AS-STRING' } },
    { type: 'assistant/message', seq: 3, time: T + 3, data: { role: 'assistant', content: '' } },
  ]))
  const assistants = rowsOf(built).filter((row) => row.type === 'assistant/message')
  assert.equal(assistants.length, 1, '空字符串仍然丢弃')
  assert.deepEqual(assistants[0].data, { message: { role: 'assistant', content: [{ type: 'text', text: 'ANSWER-AS-STRING' }] } })
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('导出白名单：user 字符串正文与旧 data.text 都归一化成 text 块（发布形状统一）', () => {
  const built = build(sessionFrom([
    HEADER,
    { type: 'user/message', seq: 1, time: T + 1, data: { role: 'user', content: 'STRING-USER-BODY' } },
    { type: 'user/message', seq: 2, time: T + 2, data: { text: 'LEGACY-TEXT-BODY' } },
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 2)
  assert.deepEqual(users[0].data, { role: 'user', content: [{ type: 'text', text: 'STRING-USER-BODY' }] })
  assert.deepEqual(users[1].data, { content: [{ type: 'text', text: 'LEGACY-TEXT-BODY' }] })
  assert.equal(built.meta.messageCount, 2)
  assertAllowListed(built)
})

test('标题降级：首条 runtime-context 不参与，第二条真人 user 文本成为标题', () => {
  // P3-5：标题降级读的是**已发布**事件；这条改进必须有测试钉住，否则改回 rawEvents 也全绿。
  const built = build(sessionFrom([
    { ...HEADER, title: undefined },
    user('RUNTIME-MARKER', 1, { source: { kind: 'runtime-context' } }),
    user('real-title-text', 2),
  ]))
  assert.equal(built.meta.title, 'real-title-text')
  assert.equal(built.jsonl.includes('RUNTIME-MARKER'), false)
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('导出白名单：只发布第一条 session header，重复 header 行整行丢弃', () => {
  // P3-1（部分）：平板 `sessionPresetOf` 是按行序后者覆盖前者，第二个 header 能把会话改出列表。
  const built = build(sessionFrom([
    HEADER,
    { ...HEADER, seq: 99, time: T + 99, agentPreset: 'standard' },
    user('hi', 1),
  ]))
  const rows = rowsOf(built)
  const sessions = rows.filter((row) => row.type === 'session')
  assert.equal(sessions.length, 1, '重复的 session 行必须丢弃')
  assert.equal(rows[0].type, 'session', '保留的是第一条')
  assert.deepEqual(sessions[0], HEADER)
  assert.equal(sessions[0].agentPreset, 'dots')
  assert.equal(built.jsonl.includes('"standard"'), false)
  assertAllowListed(built)
})

test('导出白名单：developer/message 丢弃', () => {
  const built = build(sessionFrom([
    HEADER,
    { type: 'developer/message', seq: 11, time: T + 11, data: { role: 'developer', content: [{ type: 'text', text: 'DEVELOPER-MARKER' }] } },
    user('hi'),
  ]))
  assert.equal(built.jsonl.includes('DEVELOPER-MARKER'), false)
  assert.equal(typesOf(built).includes('developer/message'), false)
  assertAllowListed(built)
})

test('导出白名单：assistant 的 reasoning 块丢弃、text 块保留（只留一个 text 块）', () => {
  const built = build(sessionFrom([
    HEADER,
    user('q'),
    assistant([
      { type: 'reasoning', text: 'SECRET-R' },
      { type: 'text', text: 'ANSWER' },
    ]),
  ]))
  assert.equal(built.jsonl.includes('SECRET-R'), false)
  assert.equal(built.jsonl.includes('ANSWER'), true)
  const assistants = rowsOf(built).filter((row) => row.type === 'assistant/message')
  assert.equal(assistants.length, 1)
  assert.equal(assistants[0].data.message.role, 'assistant')
  assert.deepEqual(assistants[0].data.message.content, [{ type: 'text', text: 'ANSWER' }])
  assertAllowListed(built)
})

test('导出白名单：只有 reasoning + tool-call（无 text）的 assistant 步骤整行丢弃且不计 messageCount', () => {
  const built = build(sessionFrom([
    HEADER,
    user('q'),
    assistant([{ type: 'reasoning', text: 'SECRET-R2' }, { type: 'tool-call', name: 'pwsh' }]),
  ]))
  assert.equal(built.jsonl.includes('SECRET-R2'), false)
  assert.equal(typesOf(built).includes('assistant/message'), false)
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('导出白名单：stream 的 reasoning-chunks 与 replayState.blocks 都不发布', () => {
  const row = {
    type: 'assistant/message', seq: 6, time: T + 6,
    data: {
      role: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'VISIBLE' }],
        source: { replayState: { blocks: [{ type: 'reasoning', text: 'REPLAY-MARKER' }] } },
      },
      stream: [{ type: 'reasoning-chunks', texts: { a: 'STREAM-MARKER' } }],
      usage: { inputTokens: 1, outputTokens: 2 },
    },
  }
  const built = build(sessionFrom([HEADER, row]))
  assert.equal(built.jsonl.includes('VISIBLE'), true)
  assert.equal(built.jsonl.includes('STREAM-MARKER'), false)
  assert.equal(built.jsonl.includes('REPLAY-MARKER'), false)
  assert.equal(built.jsonl.includes('reasoning-chunks'), false)
  assert.equal(built.jsonl.includes('replayState'), false)
  assert.equal(built.jsonl.includes('usage'), false)
  assertAllowListed(built)
})

test('导出白名单：request/header（工具 schema）与 tool/result 整行丢弃，但 meta.model 不回归', () => {
  const built = build(sessionFrom([
    HEADER,
    {
      type: 'request/header', seq: 4, time: T + 4,
      data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' }, tools: [{ name: 'TOOL-SCHEMA-MARKER' }] }, reason: 'initial' },
    },
    { type: 'tool/result', seq: 5, time: T + 5, data: { content: [{ type: 'text', text: 'TOOL-RESULT-MARKER' }] } },
    user('hi'),
  ]))
  assert.equal(built.jsonl.includes('TOOL-SCHEMA-MARKER'), false)
  assert.equal(built.jsonl.includes('TOOL-RESULT-MARKER'), false)
  assert.equal(typesOf(built).includes('request/header'), false)
  assert.equal(typesOf(built).includes('tool/result'), false)
  // model 仍从**原始**事件流里取（这条 request/header 本身不发布）。
  assert.equal(built.meta.model, 'deepseek/deepseek-chat')
  assertAllowListed(built)
})

test('导出白名单：tool/call 只留 name，arguments 不发布', () => {
  const built = build(sessionFrom([
    HEADER,
    { type: 'tool/call', seq: 5, time: T + 5, data: { name: 'pwsh', arguments: { command: 'ARG-MARKER' }, output: 'OUT-MARKER' } },
    { type: 'tool/call', seq: 6, time: T + 6, data: { name: 42, arguments: { command: 'ARG2-MARKER' } } },
  ]))
  assert.equal(built.jsonl.includes('pwsh'), true)
  assert.equal(built.jsonl.includes('ARG-MARKER'), false)
  assert.equal(built.jsonl.includes('OUT-MARKER'), false)
  assert.equal(built.jsonl.includes('ARG2-MARKER'), false)
  const calls = rowsOf(built).filter((row) => row.type === 'tool/call')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].data, { name: 'pwsh' })
  assert.deepEqual(calls[1].data, {}, 'name 不是字符串时只发空 data，不编造名字')
  assertAllowListed(built)
})

test('导出白名单：header 原样保留（含 agentPreset）；session/title 只留 title', () => {
  const session = sessionFrom([
    HEADER,
    { type: 'session/title', seq: 3, time: T + 3, data: { title: '真标题', messageSeqs: [1, 2], source: { kind: 'fallback' } } },
  ])
  const built = build(session)
  const rows = rowsOf(built)
  assert.equal(rows[0].type, 'session')
  assert.deepEqual(rows[0], HEADER, 'header 必须逐字段保留（平板靠 agentPreset 做准入）')
  assert.equal(rows[0].agentPreset, 'dots')
  const titles = rows.filter((row) => row.type === 'session/title')
  assert.equal(titles.length, 1)
  assert.deepEqual(titles[0], { type: 'session/title', seq: 3, time: T + 3, data: { title: '真标题' } })
  assert.deepEqual(Object.keys(titles[0].data), ['title'])
  assert.equal(built.meta.title, '真标题')
  assertAllowListed(built)
})

test('导出白名单：agent-preset/selected 保留 data.agentPreset（平板 sessionPresetOf 的第二个来源）', () => {
  const built = build(sessionFrom([
    HEADER,
    { type: 'agent-preset/selected', seq: 7, time: T + 7, data: { agentPreset: 'chat', by: 'user', extra: 'DROP-ME' } },
    { type: 'agent-preset/selected', seq: 8, time: T + 8, data: { agentPreset: 42 } },
  ]))
  const rows = rowsOf(built).filter((row) => row.type === 'agent-preset/selected')
  assert.equal(rows.length, 1, '非字符串 agentPreset 的那条必须丢弃')
  assert.deepEqual(rows[0], { type: 'agent-preset/selected', seq: 7, time: T + 7, data: { agentPreset: 'chat' } })
  assert.equal(built.jsonl.includes('DROP-ME'), false)
  assertAllowListed(built)
})

/* -------------------------------------------------------------------------- */
/* 2. messageCount / sha256                                                     */
/* -------------------------------------------------------------------------- */

test('messageCount：只数**已发布**的 user + assistant 行（2 user 含 1 合成 + 2 assistant 含 1 纯推理 → 2）', () => {
  const built = build(sessionFrom([
    HEADER,
    user('真人问句'),
    { type: 'user/message', seq: 12, time: T + 12, data: { role: 'user', content: [{ type: 'text', text: 'RUNTIME' }], source: { kind: 'runtime-context' } } },
    assistant([{ type: 'text', text: 'ack' }], 2),
    assistant([{ type: 'reasoning', text: 'ONLY-REASONING' }], 3),
  ]))
  assert.equal(built.meta.messageCount, 2)
  assert.equal(rowsOf(built).filter((row) => row.type === 'user/message').length, 1)
  assert.equal(rowsOf(built).filter((row) => row.type === 'assistant/message').length, 1)
})

test('messageCount：只有 header + title 的零轮会话为 0', () => {
  const built = build(sessionFrom([
    HEADER,
    { type: 'session/title', seq: 3, time: T + 3, data: { title: '零轮' } },
  ]))
  assert.equal(built.meta.messageCount, 0)
  assert.equal(typesOf(built).filter((type) => type === 'user/message' || type === 'assistant/message').length, 0)
  assertAllowListed(built)
})

test('sha256 = sha256(最终过滤后的 jsonl)，且不等于原样拼接的 hash', () => {
  const rows = [
    { ...HEADER, cwd: '/proj' },
    user('hi'),
    { type: 'system/message', seq: 10, time: T + 10, data: { role: 'system', content: [{ type: 'text', text: 'SYSTEM' }] } },
  ]
  const built = build(sessionFrom(rows))
  assert.equal(built.meta.sha256, sha256Of(built.jsonl))
  assert.equal(built.meta.sha256.length, 64)
  assert.equal(built.jsonl.endsWith('\n'), true)
  const verbatim = `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`
  assert.notEqual(built.meta.sha256, sha256Of(verbatim), '被过滤掉的行不参与哈希')
})

/* -------------------------------------------------------------------------- */
/* 3. kitchen sink：一次载荷覆盖全部类别（结构断言，不是 marker 断言）            */
/* -------------------------------------------------------------------------- */

test('kitchen sink：所有类别混在一个会话里，产物类型集合仍是 allow-list 的子集', () => {
  const SYSTEM = 'P1-SYSTEM-PROMPT-TEXT'
  const RUNTIME = 'P1-RUNTIME-CONTEXT-TEXT'
  const REASONING = 'P1-REASONING-TEXT'
  const session = sessionFrom([
    HEADER,
    { type: 'system/message', seq: 10, time: T + 10, data: { role: 'system', content: [{ type: 'text', text: SYSTEM }] } },
    { type: 'developer/message', seq: 11, time: T + 11, data: { role: 'developer', content: [{ type: 'text', text: 'DEV' }] } },
    { type: 'user/message', seq: 12, time: T + 12, data: { role: 'user', content: [{ type: 'text', text: RUNTIME }], source: { kind: 'runtime-context' } } },
    { type: 'request/header', seq: 13, time: T + 13, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' }, tools: [{ name: 'TOOL-SCHEMA' }] } } },
    { type: 'request/context', seq: 14, time: T + 14, data: { provider: 'deepseek', model: 'deepseek-chat' } },
    { type: 'tool/result', seq: 15, time: T + 15, data: { content: [{ type: 'text', text: 'TOOL-RESULT' }] } },
    { type: 'usage', seq: 16, time: T + 16, data: { inputTokens: 1 } },
    { type: 'turn/start', seq: 17, time: T + 17, data: {} },
    { type: 'step/end', seq: 18, time: T + 18, data: {} },
    { type: 'agent/inbox/spliced', seq: 19, time: T + 19, data: { entries: [1] } },
    { type: 'permission/preset', seq: 20, time: T + 20, data: { preset: 'read-only' } },
    user('真人问句'),
    assistant([{ type: 'reasoning', text: REASONING }, { type: 'text', text: 'ANSWER' }], 22),
    assistant([{ type: 'reasoning', text: REASONING }, { type: 'tool-call', name: 'pwsh' }], 23),
    { type: 'tool/call', seq: 24, time: T + 24, data: { name: 'pwsh', arguments: { command: 'TOOL-ARGS' } } },
    { type: 'agent-preset/selected', seq: 25, time: T + 25, data: { agentPreset: 'chat' } },
    { type: 'session/title', seq: 26, time: T + 26, data: { title: '标题', messageSeqs: [1] } },
  ])
  const built = build(session)
  const rows = rowsOf(built)
  const types = rows.map((row) => row.type)

  // 结构断言：不是「这些 marker 不在」，而是「产物里没有 allow-list 之外的类型」。
  assertAllowListed(built)
  assert.deepEqual([...new Set(types)].sort(),
    ['agent-preset/selected', 'assistant/message', 'session', 'session/title', 'tool/call', 'user/message'])
  assert.deepEqual(
    types.filter((type) => type === 'user/message').length, 1, '只有真人 user 行')
  assert.equal(types.filter((type) => type === 'assistant/message').length, 1, '纯推理步骤不发布')
  assert.equal(types.filter((type) => type === 'tool/call').length, 1)

  // 三条 P1 泄漏的正文都不能出现在产物里。
  for (const marker of [SYSTEM, RUNTIME, REASONING, 'TOOL-SCHEMA', 'TOOL-RESULT', 'TOOL-ARGS', 'DEV']) {
    assert.equal(built.jsonl.includes(marker), false, `${marker} 不得出现在产物里`)
  }

  // 每个 assistant 行只含 text 块；tool/call 只有 name；title 只有 title。
  for (const row of rows.filter((item) => item.type === 'assistant/message')) {
    assert.ok(row.data.message.content.length >= 1)
    assert.equal(row.data.message.content.every((block) => block.type === 'text'), true)
    assert.equal(Object.keys(row.data.message).sort().join(','), 'content,role')
  }
  assert.deepEqual(rows.find((row) => row.type === 'tool/call').data, { name: 'pwsh' })
  assert.deepEqual(rows.find((row) => row.type === 'agent-preset/selected').data, { agentPreset: 'chat' })

  // meta 与发布出去的字节严格一致。
  assert.equal(built.meta.messageCount, 2, '1 条真人 user + 1 条有正文的 assistant')
  assert.equal(built.meta.sha256, sha256Of(built.jsonl))
  assert.equal(built.meta.model, 'deepseek/deepseek-chat', 'model 仍取自原始 request/header')
})

/* -------------------------------------------------------------------------- */
/* 4. fail-closed 语义不变                                                       */
/* -------------------------------------------------------------------------- */

test('fail-closed 不变：坏 JSON 行 / 空正文 / 保留行里的路径泄漏仍然整会话拒绝', () => {
  const headerLine = JSON.stringify(HEADER)
  assert.throws(
    () => build({ ...sessionFrom([HEADER]), rawJsonl: `${headerLine}\noops\n` }),
    (error) => error instanceof ChatExportError && error.code === 'bad-jsonl',
  )
  assert.throws(
    () => build({ ...sessionFrom([HEADER]), rawJsonl: '' }),
    (error) => error instanceof ChatExportError && error.code === 'empty-session',
  )
  // key 里的路径 L2 不处理（只打码 string 值），必须由 L3 静态扫描拒绝；该行是 header，会被发布。
  const leakyHeader = JSON.stringify({ ...HEADER, 'C:\\Users\\gw': 1 })
  assert.throws(
    () => build({ header: HEADER, events: [], rawJsonl: `${leakyHeader}\n`, badLines: 0, truncated: false }),
    (error) => error instanceof ChatExportError && error.code === 'path-leak',
  )
})

/* -------------------------------------------------------------------------- */
/* 5. b60：user/message 携带 rpcId 发布（本地气泡退场键，Lead 合同）            */
/* -------------------------------------------------------------------------- */

test('b60 rpcId：kind:"user" 且 rpcId 非空字符串 → 发布 source={kind,rpcId}，正文与计数不变', () => {
  const built = build(sessionFrom([
    HEADER,
    user('RPCID-KEPT-TEXT', 1, { source: { kind: 'user', rpcId: 'tp-0123456789abcdef', principal: 'DROP-ME-PRINCIPAL' } }),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.deepEqual(users[0].data.source, { kind: 'user', rpcId: 'tp-0123456789abcdef' })
  assert.deepEqual(Object.keys(users[0].data.source), ['kind', 'rpcId'], 'source 只发 kind 与 rpcId，其余源字段不得泄漏')
  assert.equal(built.jsonl.includes('DROP-ME-PRINCIPAL'), false)
  assert.deepEqual(users[0].data.content, [{ type: 'text', text: 'RPCID-KEPT-TEXT' }])
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('b60 rpcId：source 缺 rpcId → 不发布 source 字段（旧形状逐字节同今日）', () => {
  const built = build(sessionFrom([
    HEADER,
    user('NO-RPCID-TEXT', 1, { source: { kind: 'user' } }),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.equal('source' in users[0].data, false)
  assert.deepEqual(Object.keys(users[0].data), ['role', 'content'])
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('b60 rpcId：rpcId 非字符串或空白 → 不发布 source 字段', () => {
  const built = build(sessionFrom([
    HEADER,
    user('RPCID-NUMBER', 1, { source: { kind: 'user', rpcId: 42 } }),
    user('RPCID-OBJECT', 2, { source: { kind: 'user', rpcId: { id: 'tp-object' } } }),
    user('RPCID-NULL', 3, { source: { kind: 'user', rpcId: null } }),
    user('RPCID-EMPTY', 4, { source: { kind: 'user', rpcId: '' } }),
    user('RPCID-BLANK', 5, { source: { kind: 'user', rpcId: '   ' } }),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 5, '行本身仍发布，只是没有可信的退场键')
  for (const row of users) assert.equal('source' in row.data, false, '无效 rpcId 不得发布 source')
  assert.equal(built.jsonl.includes('tp-object'), false)
  assert.equal(built.meta.messageCount, 5)
  assertAllowListed(built)
})

test('b60 rpcId：合成 kind 携带 rpcId → 整行丢弃，rpcId 不得泄漏', () => {
  const built = build(sessionFrom([
    HEADER,
    user('SYNTH-RUNTIME-TEXT', 1, { source: { kind: 'runtime-context', rpcId: 'tp-synthruntime1' } }),
    user('SYNTH-SKILL-TEXT', 2, { source: { kind: 'skill-catalog', rpcId: 'tp-synthskill001' } }),
    user('REAL-USER-TEXT', 3),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.deepEqual(users[0].data.content, [{ type: 'text', text: 'REAL-USER-TEXT' }])
  assert.equal(built.jsonl.includes('SYNTH-RUNTIME-TEXT'), false)
  assert.equal(built.jsonl.includes('SYNTH-SKILL-TEXT'), false)
  assert.equal(built.jsonl.includes('tp-synthruntime1'), false, '合成行的 rpcId 不得泄漏')
  assert.equal(built.jsonl.includes('tp-synthskill001'), false, '合成行的 rpcId 不得泄漏')
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('b60 rpcId：source 完全缺失 → 按今日发布，无 source 字段', () => {
  const built = build(sessionFrom([
    HEADER,
    user('NO-SOURCE-AT-ALL', 1),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.equal('source' in users[0].data, false)
  assert.deepEqual(users[0].data, { role: 'user', content: [{ type: 'text', text: 'NO-SOURCE-AT-ALL' }] })
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('b60 rpcId：kind 带空白 trim 通过 → 发布 source.kind 归一化为 "user" 并保留 rpcId', () => {
  const built = build(sessionFrom([
    HEADER,
    user('TRIMMED-KIND-RPCID', 1, { source: { kind: ' user ', rpcId: 'tp-trimmedkind01' } }),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1)
  assert.deepEqual(users[0].data.source, { kind: 'user', rpcId: 'tp-trimmedkind01' })
  assert.equal(built.meta.messageCount, 1)
  assertAllowListed(built)
})

test('b60 rpcId：含 rpcId 行的流 sha256 仍等于 sha256(已发布 jsonl) 不变量', () => {
  const built = build(sessionFrom([
    HEADER,
    user('SHA-WITH-RPCID', 1, { source: { kind: 'user', rpcId: 'tp-sha-invariant1' } }),
    assistant([{ type: 'text', text: 'ack' }], 2),
  ]))
  assert.equal(built.meta.sha256, sha256Of(built.jsonl))
  assert.equal(built.jsonl.includes('tp-sha-invariant1'), true, '该行确实带 rpcId 才有意义')
  assert.equal(built.meta.messageCount, 2)
  assertAllowListed(built)
})

test('b60 rpcId：被拦投递（只有 spliced/turn 等被丢弃类型、无 user/message）不发布该行且不计数，tp 不得出现', () => {
  // 真机事实（b60 recon Q1）：blocked 投递只出现在 agent/inbox/spliced，宿主从不 append user/message，
  // 因此退场键永远不会因被拦消息提前出现。夹具含被丢弃事件里的 tp 串，断言它在产物里彻底消失。
  const BLOCKED_TP = 'tp-blocked00000001'
  const built = build(sessionFrom([
    HEADER,
    {
      type: 'agent/inbox/spliced', seq: 5, time: T + 5,
      data: { inserted: [{ content: [{ type: 'text', text: 'BLOCKED-TEXT' }], source: { kind: 'user', rpcId: BLOCKED_TP }, role: 'user' }] },
    },
    { type: 'turn/start', seq: 6, time: T + 6, data: {} },
    { type: 'turn/end', seq: 7, time: T + 7, data: { kind: 'blocked' } },
    user('OTHER-REAL-TEXT', 8),
  ]))
  const users = rowsOf(built).filter((row) => row.type === 'user/message')
  assert.equal(users.length, 1, '被拦投递没有 user/message 行')
  assert.deepEqual(users[0].data.content, [{ type: 'text', text: 'OTHER-REAL-TEXT' }])
  assert.equal(built.jsonl.includes(BLOCKED_TP), false, '被拦 tp 不得出现在任何已发布字节里')
  assert.equal(built.jsonl.includes('BLOCKED-TEXT'), false)
  assert.equal(built.meta.messageCount, 1, '被拦投递不计数')
  assertAllowListed(built)
})
