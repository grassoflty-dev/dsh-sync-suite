/**
 * b66 Stage-1 对端会话契约（纯函数，无 IO）。
 *
 * 被测对象是编译产物 `dist/chats/peerSessions.js`（前置：`node scripts/build.mjs`）。
 * 覆盖：
 *  - 路径/id 安全白名单（拒绝 `..` / 分隔符 / NUL / 超长）；
 *  - 现有 `chats/<id>/meta.json` 的严格解析（字段类型、sessionId 对目录、sha256 形状、拒绝未知键）；
 *  - 已发布 `session.jsonl` 的 preset 门（冻结 header：standard 永不可见；后续
 *    `agent-preset/selected` 仍按平板读侧「有效 preset」规则过滤）；
 *  - 转录白名单与 b59/b60 来源白名单复用导出器同一谓词（不另抄一份表）；
 *  - 完整性：meta.sha256 必须等于 session.jsonl 字节；
 *  - 与 `buildChatExport()` 的产物逐项对拍（同一来源，读侧不产生第二套语义）。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
  PEER_OWNER,
  isSafePeerSessionId,
  parsePeerMeta,
  parsePeerRecord,
  parsePeerTranscript,
  sha256Hex,
} from '../dist/chats/peerSessions.js'
import { buildChatExport, isUserAuthoredSource, publishableEventOf } from '../dist/chats/exportChats.js'

const ID = 'sess-1'

const header = (id = ID, preset = 'chat', extra = {}) => ({
  type: 'session',
  version: 4,
  id,
  agentPreset: preset,
  createdAt: 1700000000000,
  cwd: 'C:\\Users\\x\\proj',
  ...extra,
})

const userEvent = (text, extraData = {}, seq = 1) => ({
  type: 'user/message',
  seq,
  time: 1000,
  data: { role: 'user', content: [{ type: 'text', text }], ...extraData },
})

const assistantEvent = (text, seq = 2) => ({
  type: 'assistant/message',
  seq,
  time: 2000,
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

function jsonl(lines) {
  return `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
}

function sessionText(id = ID, preset = 'chat', events = []) {
  return jsonl([header(id, preset), ...events])
}

function baseMeta(id, text, extra = {}) {
  return {
    schemaVersion: 1,
    sessionId: id,
    title: `title-${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    messageCount: 2,
    sha256: sha256Hex(text),
    deviceId: 'pc-a',
    workspaceName: 'desktop',
    redactions: 0,
    lease: null,
    ...extra,
  }
}


/* -------------------------------------------------------------------------- */
/* 1. 常量 / id 安全                                                            */
/* -------------------------------------------------------------------------- */

test('PEER-1: owner 常量固定 pc，id 白名单与导出器同口径', () => {
  assert.equal(PEER_OWNER, 'pc')
  for (const good of ['sess-1', 'a.b_c-9', 'A', '0'.repeat(200)]) {
    assert.equal(isSafePeerSessionId(good), true, `${good} 应为安全 id`)
  }
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a b', 'a\0b', 'x'.repeat(201), 'tab-1\n', 1, null, undefined, {}]) {
    assert.equal(isSafePeerSessionId(bad), false, `${JSON.stringify(bad)} 应被拒绝`)
  }
})

test('PEER-2: sha256Hex 对字符串与字节给出同一 sha256', () => {
  const text = '{"type":"session"}\n'
  const expected = createHash('sha256').update(text, 'utf8').digest('hex')
  assert.equal(sha256Hex(text), expected)
  assert.equal(sha256Hex(Buffer.from(text, 'utf8')), expected)
  assert.equal(sha256Hex(new Uint8Array(Buffer.from(text, 'utf8'))), expected)
})

/* -------------------------------------------------------------------------- */
/* 2. meta.json 严格解析                                                         */
/* -------------------------------------------------------------------------- */

test('PEER-3: 合法 meta 原样保留展示字段（title/messageCount/updatedAt）', () => {
  const text = sessionText()
  const raw = baseMeta(ID, text, { title: '自定义标题', messageCount: 7, model: 'p/m' })
  const meta = parsePeerMeta(JSON.stringify(raw), ID)
  assert.ok(meta, '合法 meta 应解析成功')
  assert.equal(meta.sessionId, ID)
  assert.equal(meta.title, '自定义标题')
  assert.equal(meta.messageCount, 7)
  assert.equal(meta.updatedAt, '2026-12-02T00:00:00.000Z')
  assert.equal(meta.sha256, raw.sha256)
  assert.equal(meta.model, 'p/m')
})

test('PEER-4: 坏 meta 一律 fail-closed（拒绝未知键 / 错类型 / id 不一致 / 坏 sha）', () => {
  const text = sessionText()
  const valid = baseMeta(ID, text)
  assert.equal(parsePeerMeta('not json', ID), null)
  assert.equal(parsePeerMeta('', ID), null)
  assert.equal(parsePeerMeta('[]', ID), null)
  assert.equal(parsePeerMeta('null', ID), null)
  // 未知键（含被禁止的 cwd）
  assert.equal(parsePeerMeta(JSON.stringify({ ...valid, cwd: 'C:\\Users\\x' }), ID), null)
  // schemaVersion 不兼容
  assert.equal(parsePeerMeta(JSON.stringify({ ...valid, schemaVersion: 2 }), ID), null)
  // sessionId 与目录不一致
  assert.equal(parsePeerMeta(JSON.stringify({ ...valid, sessionId: 'other' }), ID), null)
  // 类型错误
  for (const [field, value] of [
    ['title', 42],
    ['createdAt', null],
    ['updatedAt', null],
    ['messageCount', -1],
    ['messageCount', 1.5],
    ['messageCount', '2'],
    ['sha256', 'abc'],
    ['sha256', 'A'.repeat(64)],
    ['deviceId', 'PC-A'],
    ['deviceId', 'pc a'],
    ['workspaceName', 5],
    ['redactions', -1],
    ['model', 7],
    ['lease', 'x'],
  ]) {
    assert.equal(parsePeerMeta(JSON.stringify({ ...valid, [field]: value }), ID), null, `${field}=${JSON.stringify(value)} 应拒绝`)
  }
  // 缺少必填
  for (const field of ['schemaVersion', 'sessionId', 'title', 'createdAt', 'updatedAt', 'messageCount', 'sha256', 'deviceId', 'workspaceName']) {
    const copy = { ...valid }
    delete copy[field]
    assert.equal(parsePeerMeta(JSON.stringify(copy), ID), null, `缺 ${field} 应拒绝`)
  }
  // 非安全目录 id
  assert.equal(parsePeerMeta(JSON.stringify({ ...valid, sessionId: '..' }), '..'), null)
})

/* -------------------------------------------------------------------------- */
/* 3. preset 门（冻结 header + 有效 preset）                                      */
/* -------------------------------------------------------------------------- */

test('PEER-5: preset 门：chat/dots 放行，standard/未知/缺 header 拒绝', () => {
  const body = [userEvent('hi'), assistantEvent('ok')]
  assert.equal(parsePeerTranscript(sessionText(ID, 'chat', body), ID)?.preset, 'chat')
  assert.equal(parsePeerTranscript(sessionText(ID, 'dots', body), ID)?.preset, 'dots')
  for (const preset of ['standard', 'CHAT', 'chat ', '', null, 42]) {
    assert.equal(parsePeerTranscript(sessionText(ID, preset, body), ID), null, `preset=${JSON.stringify(preset)} 应拒绝`)
  }
  // preset 缺失（header 里没有 agentPreset 键）
  const missingPreset = { ...header(ID), agentPreset: undefined }
  assert.equal(parsePeerTranscript(jsonl([missingPreset, ...body]), ID), null)
  // 缺 header
  assert.equal(parsePeerTranscript(jsonl(body), ID), null)
})

test('PEER-6: 冻结 header 规则：header=standard 后再选 chat 仍不可见；header=chat 后选 standard 按有效 preset 排除', () => {
  const select = (preset, seq = 9) => ({ type: 'agent-preset/selected', seq, time: 3000, data: { agentPreset: preset } })
  const body = [userEvent('hi')]
  // header 不合格：即使后续事件改回 chat，也不能进列表（冻结 header 门）。
  assert.equal(parsePeerTranscript(sessionText(ID, 'standard', [...body, select('chat')]), ID), null)
  // header 合格但有效 preset 变成 standard：平板读侧会隐藏，peer 读侧同样隐藏。
  assert.equal(parsePeerTranscript(sessionText(ID, 'chat', [...body, select('standard')]), ID), null)
  // header=chat + 选 dots ⇒ 有效 preset 为 dots。
  assert.equal(parsePeerTranscript(sessionText(ID, 'chat', [...body, select('dots')]), ID)?.preset, 'dots')
  // header=standard + 选 dots 仍被冻结 header 挡下。
  assert.equal(parsePeerTranscript(sessionText(ID, 'standard', [...body, select('dots')]), ID), null)
})

/* -------------------------------------------------------------------------- */
/* 4. 转录白名单 / 来源白名单（复用导出器谓词）                                  */
/* -------------------------------------------------------------------------- */

test('PEER-7: user/assistant 只取文本块；system/未知类型与合成来源丢弃；b59 来源规则复用导出器', () => {
  const lines = [
    header(),
    userEvent('真人', {}, 1),
    userEvent('合成', { source: { kind: 'runtime-context' } }, 2),
    userEvent('数组来源', { source: [] }, 3),
    userEvent('旧来源', { source: { kind: 'user' } }, 4),
    userEvent('带 rpcId', { source: { kind: 'user', rpcId: 'tp-1' } }, 5),
    userEvent('空白 rpcId', { source: { kind: 'user', rpcId: '   ' } }, 6),
    {
      type: 'user/message',
      seq: 7,
      time: 1000,
      data: { role: 'user', text: '旧 data.text 正文' },
    },
    {
      type: 'user/message',
      seq: 8,
      time: 1000,
      data: { role: 'user', content: '字符串正文' },
    },
    assistantEvent('答复', 9),
    {
      type: 'assistant/message',
      seq: 10,
      time: 2000,
      data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '私有推理' }] } },
    },
    { type: 'system/message', seq: 11, time: 2000, data: { content: '系统提示词' } },
    { type: 'developer/message', seq: 12, time: 2000, data: { content: '开发者消息' } },
    { type: 'tool/call', seq: 13, time: 2000, data: { name: 'bash' } },
    { type: 'session/title', seq: 14, time: 2000, data: { title: '标题' } },
    { type: 'usage', seq: 15, time: 2000, data: { total: 1 } },
  ]
  const parsed = parsePeerTranscript(jsonl(lines), ID)
  assert.ok(parsed)
  assert.equal(parsed.preset, 'chat')
  // 只保留 user/assistant 消息；tool/call 不进入 messages（本契约 role 仅 user|assistant）。
  assert.deepEqual(parsed.messages, [
    { role: 'user', text: '真人' },
    { role: 'user', text: '旧来源' },
    { role: 'user', text: '带 rpcId', rpcId: 'tp-1' },
    { role: 'user', text: '空白 rpcId' },
    { role: 'user', text: '旧 data.text 正文' },
    { role: 'user', text: '字符串正文' },
    { role: 'assistant', text: '答复' },
  ])
  // 与导出器的来源谓词逐项一致（同一来源，不另抄表）。
  assert.equal(isUserAuthoredSource({ kind: 'runtime-context' }), false)
  assert.equal(isUserAuthoredSource([]), false)
  assert.equal(isUserAuthoredSource({ kind: 'user' }), true)
  assert.equal(isUserAuthoredSource(undefined), true)
})

test('PEER-8: 文本块按行拼接、丢弃非 text/空块；坏 JSON 行视为记录损坏', () => {
  const lines = [
    header(),
    {
      type: 'user/message',
      seq: 1,
      time: 1000,
      data: {
        role: 'user',
        content: [
          { type: 'text', text: '第一段' },
          { type: 'reasoning', text: '不应出现' },
          { type: 'text', text: '' },
          { type: 'text', text: '第二段' },
        ],
      },
    },
  ]
  assert.deepEqual(parsePeerTranscript(jsonl(lines), ID)?.messages, [
    { role: 'user', text: '第一段\n第二段' },
  ])

  const broken = `${JSON.stringify(header())}\nnot-json\n`
  assert.equal(parsePeerTranscript(broken, ID), null)
  assert.equal(parsePeerTranscript(`${JSON.stringify(header())}\n[]\n`, ID), null)
  // 无尾换行（半行/尾撕裂）拒绝。
  assert.equal(parsePeerTranscript(jsonl([header(), userEvent('x')]).slice(0, -1), ID), null)
  // header id 与目录不一致拒绝。
  assert.equal(parsePeerTranscript(sessionText('other', 'chat', [userEvent('x')]), ID), null)
})

/* -------------------------------------------------------------------------- */
/* 5. 记录级完整性（hash）与展示形状                                             */
/* -------------------------------------------------------------------------- */

test('PEER-9: parsePeerRecord：hash 必须匹配；messageCount/title 原样透传；owner=pc', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi'), assistantEvent('ok')])
  const meta = baseMeta(ID, text, { title: '完整标题', messageCount: 99 })
  const ok = parsePeerRecord(JSON.stringify(meta), Buffer.from(text, 'utf8'), ID)
  assert.equal(ok.ok, true)
  assert.equal(ok.session.id, ID)
  assert.equal(ok.session.title, '完整标题')
  assert.equal(ok.session.preset, 'chat')
  assert.equal(ok.session.owner, 'pc')
  assert.equal(ok.session.messageCount, 99, 'messageCount 原样透传，不按消息数重算')
  assert.equal(ok.session.updatedAt, '2026-12-02T00:00:00.000Z')
  assert.deepEqual(ok.session.messages, [
    { role: 'user', text: 'hi' },
    { role: 'assistant', text: 'ok' },
  ])

  const badSha = { ...meta, sha256: '0'.repeat(64) }
  assert.deepEqual(parsePeerRecord(JSON.stringify(badSha), Buffer.from(text, 'utf8'), ID), {
    ok: false,
    reason: 'hash-mismatch',
  })
  assert.deepEqual(parsePeerRecord('nope', Buffer.from(text, 'utf8'), ID), { ok: false, reason: 'bad-meta' })
  const standardText = sessionText(ID, 'standard', [userEvent('hi')])
  assert.deepEqual(
    parsePeerRecord(JSON.stringify(baseMeta(ID, standardText)), Buffer.from(standardText, 'utf8'), ID),
    { ok: false, reason: 'bad-transcript' },
  )
})

/* -------------------------------------------------------------------------- */
/* 6. 与导出器对拍：buildChatExport → parsePeerRecord                            */
/* -------------------------------------------------------------------------- */

test('PEER-10: 导出器产物直接可被对端读侧消费（同一 allow-list，同一来源表）', () => {
  const rawEvents = [
    userEvent('用户说的第一句', {}, 1),
    { type: 'user/message', seq: 2, time: 1100, data: { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '运行期注入' }] } },
    { type: 'user/message', seq: 3, time: 1200, data: { role: 'user', source: { kind: 'user', rpcId: 'tp-9' }, content: [{ type: 'text', text: '平板投递' }] } },
    assistantEvent('助手的回答', 4),
    { type: 'system/message', seq: 5, time: 2200, data: { content: '完整系统提示词' } },
    { type: 'request/header', seq: 6, time: 2300, data: { header: { config: { provider: 'p', model: 'm' } } } },
    { type: 'session/title', seq: 7, time: 2400, data: { title: '会话标题' } },
  ]
  const rawJsonl = jsonl([header(), ...rawEvents])
  // 对拍前提：导出器会丢弃合成来源与系统提示词。
  assert.equal(publishableEventOf(rawEvents[1]), null)
  assert.equal(publishableEventOf(rawEvents[4]), null)
  const built = buildChatExport(
    { sessionId: ID, slug: '--x--', file: 'unused', bytes: 1, mtime: 1700000010000 },
    { header: header(), events: rawEvents, rawJsonl },
    { deviceId: 'pc-a', now: new Date('2026-12-02T00:00:00.000Z') },
  )
  const result = parsePeerRecord(JSON.stringify(built.meta), Buffer.from(built.jsonl, 'utf8'), ID)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.session.preset, 'chat')
  assert.equal(result.session.title, built.meta.title)
  assert.equal(result.session.messageCount, built.meta.messageCount)
  assert.equal(result.session.owner, 'pc')
  assert.deepEqual(result.session.messages, [
    { role: 'user', text: '用户说的第一句' },
    { role: 'user', text: '平板投递', rpcId: 'tp-9' },
    { role: 'assistant', text: '助手的回答' },
  ])
})
