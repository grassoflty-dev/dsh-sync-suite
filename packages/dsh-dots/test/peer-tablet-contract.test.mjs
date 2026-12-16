/**
 * b68 Stage-2 平板会话信封契约（纯函数；只有少量夹具写入仓库 `.tmp/b68/fixture/`）。
 *
 * 被测对象是编译产物 `dist/chats/peerTabletSessions.js`（前置：`node scripts/build.mjs`）。
 * 钉住的合同：
 *  - `chat-sessions/<ownerDeviceId>/<sessionId>/{meta.json,session.jsonl}` 的新信封常量与 id 白名单；
 *  - 平板 `meta.json` / 暂存 `staged.json` 的**严格键集合**（未知键 / owner 字段 / deviceId / lease 一律拒绝）；
 *  - owner/path/sessionId/ownerHost 交叉校验；
 *  - 冻结 header preset 与有效 preset 的双重语义：`meta.agentPreset` 必须等于投影首条 header 的
 *    冻结值，展示 `preset` 取共享 `parsePeerTranscript()` 的有效 preset；effective=standard 拒绝；
 *  - hash 必须等于 `session.jsonl` 字节；转录解析完全复用 Stage-1 规则（不另抄 allow-list/来源表）；
 *  - `owner: 'tablet'`、`ownerDeviceId` 回显、title/messageCount/updatedAt 取自 meta；
 *  - 任何坏输入都不抛，失败结果只有 `{ok:false, reason}`（不含正文/路径）。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  CHAT_SESSIONS_DIR,
  PEER_EXPORT_DIR,
  TABLET_OWNER,
  TABLET_OWNER_HOST,
  isSafeOwnerDeviceId,
  parseStagedSession,
  parseTabletPeerRecord,
  parseTabletSessionMeta,
} from '../dist/chats/peerTabletSessions.js'
import {
  frozenHeaderPresetOf,
  isSafePeerSessionId,
  parsePeerTranscript,
  sha256Hex,
} from '../dist/chats/peerSessions.js'
import { buildChatExport } from '../dist/chats/exportChats.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const FIXTURE_ROOT = path.join(REPO_ROOT, '.tmp', 'b68', 'fixture')

const ID = 'sess-1'
const OWNER = 'tab-1'

/** 每个测试的临时目录都落在 `.tmp/b68/fixture/` 下，结束后清理；绝不碰真实仓库/主目录。 */
async function fixtureDir(t, prefix) {
  await mkdir(FIXTURE_ROOT, { recursive: true })
  const dir = await mkdtemp(path.join(FIXTURE_ROOT, prefix))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return dir
}

/* -------------------------------------------------------------------------- */
/* 造数据                                                                      */
/* -------------------------------------------------------------------------- */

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
  time: 1000 + seq,
  data: { role: 'user', content: [{ type: 'text', text }], ...extraData },
})

const assistantEvent = (text, seq = 2) => ({
  type: 'assistant/message',
  seq,
  time: 2000 + seq,
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

const selectEvent = (preset, seq = 9) => ({
  type: 'agent-preset/selected',
  seq,
  time: 3000 + seq,
  data: { agentPreset: preset },
})

function jsonl(lines) {
  return `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
}

function sessionText(id = ID, preset = 'chat', events = []) {
  return jsonl([header(id, preset), ...events])
}

const STAGED_REQUIRED = [
  'schemaVersion',
  'sessionId',
  'agentPreset',
  'title',
  'createdAt',
  'updatedAt',
  'messageCount',
  'sha256',
  'workspaceName',
  'redactions',
]

const META_REQUIRED = [
  'schemaVersion',
  'sessionId',
  'ownerDeviceId',
  'ownerHost',
  'agentPreset',
  'title',
  'createdAt',
  'updatedAt',
  'messageCount',
  'sha256',
  'workspaceName',
  'redactions',
]

const STAGED_KEY_ORDER = [...STAGED_REQUIRED, 'model']
const META_KEY_ORDER = [...META_REQUIRED.slice(0, 4), 'agentPreset', ...META_REQUIRED.slice(5), 'model']

function stagedRecord(id, text, extra = {}) {
  return {
    schemaVersion: 1,
    sessionId: id,
    agentPreset: 'chat',
    title: `title-${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    messageCount: 2,
    sha256: sha256Hex(text),
    workspaceName: 'workspace',
    redactions: 0,
    ...extra,
  }
}

function tabletMeta(id, text, extra = {}) {
  const { agentPreset = 'chat', ...rest } = extra
  return {
    schemaVersion: 1,
    sessionId: id,
    ownerDeviceId: OWNER,
    ownerHost: TABLET_OWNER_HOST,
    agentPreset,
    title: `title-${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    messageCount: 2,
    sha256: sha256Hex(text),
    workspaceName: 'workspace',
    redactions: 0,
    ...rest,
  }
}

/* -------------------------------------------------------------------------- */
/* 1. 常量 / id 白名单                                                          */
/* -------------------------------------------------------------------------- */

test('CT-1: 新信封常量与 ownerDeviceId 白名单', () => {
  assert.equal(CHAT_SESSIONS_DIR, 'chat-sessions')
  assert.equal(TABLET_OWNER_HOST, 'tablet-embedded')
  assert.equal(TABLET_OWNER, 'tablet')
  assert.equal(PEER_EXPORT_DIR, 'peer-export')
  for (const good of ['tab-1', 'a', 'tablet', '0', 'a'.repeat(32), 'a-1-2']) {
    assert.equal(isSafeOwnerDeviceId(good), true, `${good} 应为安全 deviceId`)
  }
  for (const bad of [
    '',
    '-a',
    'Tab-1',
    'tab_1',
    'tab 1',
    'tab/1',
    'tab\\1',
    'a'.repeat(33),
    'tab-1\n',
    'tab.1',
    1,
    null,
    undefined,
    {},
    [],
  ]) {
    assert.equal(isSafeOwnerDeviceId(bad), false, `${JSON.stringify(bad)} 应被拒绝`)
  }
})

test('CT-2: sessionId 复用 Stage-1 白名单；sha256Hex 对字符串/字节一致', () => {
  for (const good of ['sess-1', 'a.b_c-9', 'A', '0'.repeat(200)]) {
    assert.equal(isSafePeerSessionId(good), true)
  }
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a b', 'a\0b', 'x'.repeat(201), 1, null, undefined]) {
    assert.equal(isSafePeerSessionId(bad), false)
  }
  const text = '{"type":"session"}\n'
  assert.equal(sha256Hex(text), sha256Hex(Buffer.from(text, 'utf8')))
  assert.equal(sha256Hex(Buffer.from(text, 'utf8')), sha256Hex(new Uint8Array(Buffer.from(text, 'utf8'))))
})

test('CT-3: frozenHeaderPresetOf 只看投影首条 session 行；有效 preset 仍由 Stage-1 判定', () => {
  const effectiveDots = sessionText(ID, 'chat', [selectEvent('dots')])
  assert.equal(frozenHeaderPresetOf(effectiveDots), 'chat')
  assert.equal(parsePeerTranscript(effectiveDots, ID)?.preset, 'dots')
  assert.equal(frozenHeaderPresetOf(sessionText(ID, 'dots', [])), 'dots')
  assert.equal(frozenHeaderPresetOf(sessionText(ID, 'standard', [])), null)
  assert.equal(frozenHeaderPresetOf(jsonl([userEvent('x')])), null)
  assert.equal(frozenHeaderPresetOf(null), null)
  assert.equal(frozenHeaderPresetOf('not json\n'), null)
})

/* -------------------------------------------------------------------------- */
/* 2. 平板 meta 严格解析                                                         */
/* -------------------------------------------------------------------------- */

test('CT-4: 合法 meta 经文件往返后保留展示字段（严格键序、可选 model）', async (t) => {
  const dir = await fixtureDir(t, 'peer-tablet-')
  const text = sessionText(ID, 'chat', [userEvent('hi'), assistantEvent('ok', 2)])
  const raw = tabletMeta(ID, text, { title: '自定义标题', messageCount: 5, model: 'p/m' })
  const metaFile = path.join(dir, 'meta.json')
  await writeFile(metaFile, `${JSON.stringify(raw)}\n`, 'utf8')
  const meta = parseTabletSessionMeta(await readFile(metaFile, 'utf8'), OWNER, ID)
  assert.ok(meta, '合法 meta 应通过')
  assert.deepEqual(meta, raw)
  assert.deepEqual(Object.keys(meta), META_KEY_ORDER)

  const noModel = tabletMeta(ID, text)
  delete noModel.model
  const parsedNoModel = parseTabletSessionMeta(JSON.stringify(noModel), OWNER, ID)
  assert.ok(parsedNoModel)
  assert.deepEqual(parsedNoModel, noModel)
  assert.equal('model' in parsedNoModel, false)

  // 无 model 的规范键序（末尾的 model 不出现）
  assert.deepEqual(Object.keys(parsedNoModel), META_KEY_ORDER.slice(0, -1))
})

test('CT-5: 平板 meta 严格键集合：缺失/未知/owner 以外的 deviceId/lease/cwd 一律拒绝', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi')])
  const valid = tabletMeta(ID, text)
  for (const field of META_REQUIRED) {
    const copy = { ...valid }
    delete copy[field]
    assert.equal(parseTabletSessionMeta(JSON.stringify(copy), OWNER, ID), null, `缺 ${field} 应拒绝`)
  }
  for (const key of ['cwd', 'path', 'deviceId', 'lease', 'deviceName', 'extra', 'principal', 'created_at']) {
    assert.equal(
      parseTabletSessionMeta(JSON.stringify({ ...valid, [key]: 'x' }), OWNER, ID),
      null,
      `未知键 ${key} 应拒绝`,
    )
  }
  for (const [field, value] of [
    ['schemaVersion', 2],
    ['schemaVersion', '1'],
    ['sessionId', 'other'],
    ['ownerDeviceId', 'tab-2'],
    ['ownerHost', 'pc-dsh'],
    ['ownerHost', null],
    ['agentPreset', 'standard'],
    ['agentPreset', 'CHAT'],
    ['agentPreset', null],
    ['agentPreset', 42],
    ['title', 42],
    ['title', null],
    ['createdAt', null],
    ['createdAt', 1],
    ['updatedAt', null],
    ['messageCount', -1],
    ['messageCount', 1.5],
    ['messageCount', '2'],
    ['sha256', 'abc'],
    ['sha256', 'A'.repeat(64)],
    ['workspaceName', 5],
    ['workspaceName', null],
    ['redactions', -1],
    ['redactions', 1.5],
    ['redactions', '0'],
    ['model', 7],
    ['model', null],
  ]) {
    assert.equal(
      parseTabletSessionMeta(JSON.stringify({ ...valid, [field]: value }), OWNER, ID),
      null,
      `${field}=${JSON.stringify(value)} 应拒绝`,
    )
  }
  for (const bad of [null, undefined, 42, '', '   ', 'not json', '[]', 'null', '{}']) {
    assert.equal(parseTabletSessionMeta(bad, OWNER, ID), null, `${JSON.stringify(bad)} 应拒绝`)
  }
})

test('CT-6: 平板 meta 的 ownerDeviceId / sessionId / 路径身份必须一致', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi')])
  const valid = tabletMeta(ID, text)
  const metaText = JSON.stringify(valid)
  assert.ok(parseTabletSessionMeta(metaText, OWNER, ID))
  assert.equal(parseTabletSessionMeta(metaText, 'tab-2', ID), null, 'ownerDeviceId 必须等于期望路径段')
  assert.equal(parseTabletSessionMeta(metaText, OWNER, 'other'), null, 'sessionId 必须等于期望目录名')
  assert.equal(parseTabletSessionMeta(metaText, 'Tab-1', ID), null, '不安全的期望 deviceId 应拒绝')
  assert.equal(parseTabletSessionMeta(metaText, OWNER, '..'), null, '不安全的期望 sessionId 应拒绝')
  const badOwnerMeta = JSON.stringify({ ...valid, ownerDeviceId: 'tab 2' })
  assert.equal(parseTabletSessionMeta(badOwnerMeta, 'tab 2', ID), null, '非法 ownerDeviceId 即使相等也拒绝')
  const badSessionMeta = JSON.stringify({ ...valid, sessionId: '..' })
  assert.equal(parseTabletSessionMeta(badSessionMeta, OWNER, '..'), null, '非法 sessionId 即使相等也拒绝')
})

/* -------------------------------------------------------------------------- */
/* 3. 暂存记录解析                                                              */
/* -------------------------------------------------------------------------- */

test('CT-7: staged 合法记录往返；transcript 取有效 preset；agentPreset 冻结为 header 值', () => {
  const text = sessionText(ID, 'chat', [
    userEvent('真人', { source: { kind: 'user', rpcId: 'tp-1' } }, 1),
    assistantEvent('答复', 2),
    selectEvent('dots', 3),
  ])
  const raw = stagedRecord(ID, text, { title: '暂存标题', messageCount: 99, model: 'p/m' })
  const outcome = parseStagedSession(JSON.stringify(raw), text, ID)
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  assert.deepEqual(outcome.staged, raw)
  assert.equal(outcome.staged.agentPreset, 'chat', 'meta 的 agentPreset 是冻结 header 值')
  assert.deepEqual(Object.keys(outcome.staged), STAGED_KEY_ORDER)
  assert.equal('ownerDeviceId' in outcome.staged, false)
  assert.equal('ownerHost' in outcome.staged, false)
  assert.deepEqual(outcome.transcript, {
    preset: 'dots',
    messages: [
      { role: 'user', text: '真人', rpcId: 'tp-1' },
      { role: 'assistant', text: '答复' },
    ],
  })

  const noModel = stagedRecord(ID, text)
  delete noModel.model
  const asBytes = parseStagedSession(JSON.stringify(noModel), Buffer.from(text, 'utf8'), ID)
  assert.equal(asBytes.ok, true)
  assert.deepEqual(asBytes.staged, noModel)
  assert.deepEqual(Object.keys(asBytes.staged), STAGED_REQUIRED)

  const asUint8 = parseStagedSession(JSON.stringify(noModel), new Uint8Array(Buffer.from(text, 'utf8')), ID)
  assert.equal(asUint8.ok, true)
})

test('CT-8: staged 严格拒绝 owner/device/lease/未知键、缺失键与类型错误', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi')])
  const valid = stagedRecord(ID, text)
  for (const field of STAGED_REQUIRED) {
    const copy = { ...valid }
    delete copy[field]
    assert.deepEqual(parseStagedSession(JSON.stringify(copy), text, ID), { ok: false, reason: 'bad-meta' }, `缺 ${field}`)
  }
  for (const key of ['ownerDeviceId', 'ownerHost', 'deviceId', 'lease', 'cwd', 'path', 'extra']) {
    assert.deepEqual(
      parseStagedSession(JSON.stringify({ ...valid, [key]: 'x' }), text, ID),
      { ok: false, reason: 'bad-meta' },
      `未知/owner 键 ${key} 应拒绝`,
    )
  }
  for (const [field, value] of [
    ['schemaVersion', 2],
    ['sessionId', 'other'],
    ['agentPreset', 'standard'],
    ['agentPreset', 'CHAT'],
    ['agentPreset', null],
    ['title', 42],
    ['createdAt', null],
    ['updatedAt', null],
    ['messageCount', -1],
    ['messageCount', 1.5],
    ['messageCount', '2'],
    ['sha256', 'abc'],
    ['sha256', 'A'.repeat(64)],
    ['workspaceName', 5],
    ['redactions', -1],
    ['model', 7],
  ]) {
    assert.deepEqual(
      parseStagedSession(JSON.stringify({ ...valid, [field]: value }), text, ID),
      { ok: false, reason: 'bad-meta' },
      `${field}=${JSON.stringify(value)} 应拒绝`,
    )
  }
  assert.equal(parseStagedSession(JSON.stringify(valid), text, '..').ok, false, '不安全期望 id 应拒绝')
  assert.deepEqual(parseStagedSession(JSON.stringify(valid), text, 'other'), { ok: false, reason: 'bad-meta' })
})

test('CT-9: staged 的 hash 与转录完整性（no header / 坏行 / 冻结 header 不一致 / effective standard）', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi'), assistantEvent('ok', 2)])
  const valid = stagedRecord(ID, text)

  // hash 对不上
  assert.deepEqual(
    parseStagedSession(JSON.stringify({ ...valid, sha256: '0'.repeat(64) }), text, ID),
    { ok: false, reason: 'hash-mismatch' },
  )
  // 文件字节被改动但 staged.sha256 仍是旧值
  assert.deepEqual(parseStagedSession(JSON.stringify(valid), `${text}x`, ID), { ok: false, reason: 'hash-mismatch' })

  // 无 header
  const noHeaderText = jsonl([userEvent('x')])
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, noHeaderText)), noHeaderText, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // 坏 JSON 行
  const badLineText = `${JSON.stringify(header())}\nnot-json\n`
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, badLineText)), badLineText, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // 无尾 LF（半行）
  const noLf = text.slice(0, -1)
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, noLf)), noLf, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // header id 与目录不一致
  const otherIdText = sessionText('other', 'chat', [userEvent('x')])
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, otherIdText)), otherIdText, ID),
    { ok: false, reason: 'bad-transcript' },
  )

  // 冻结 header 是 chat，但 staged.agentPreset 写成 dots ⇒ 不一致
  const chatText = sessionText(ID, 'chat', [userEvent('x')])
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, chatText, { agentPreset: 'dots' })), chatText, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // 冻结 header 是 dots，但 staged.agentPreset 写成 chat ⇒ 不一致
  const dotsText = sessionText(ID, 'dots', [userEvent('x')])
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, dotsText, { agentPreset: 'chat' })), dotsText, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // header=chat 后选 standard ⇒ 有效 preset 非 chat/dots
  const effectiveStandard = sessionText(ID, 'chat', [userEvent('x'), selectEvent('standard')])
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, effectiveStandard)), effectiveStandard, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // header=standard 即使 meta 写 standard 也先在 meta 门被拒
  const standardText = sessionText(ID, 'standard', [userEvent('x'), selectEvent('chat')])
  assert.deepEqual(
    parseStagedSession(JSON.stringify(stagedRecord(ID, standardText, { agentPreset: 'standard' })), standardText, ID),
    { ok: false, reason: 'bad-meta' },
  )
})

test('CT-10: 额外原始事件与合成来源不进入消息（复用 Stage-1 唯一 allow-list/来源表，不另抄）', () => {
  const text = sessionText(ID, 'chat', [
    userEvent('真人', {}, 1),
    userEvent('合成注入', { source: { kind: 'runtime-context' } }, 2),
    userEvent('数组来源', { source: [] }, 3),
    { type: 'system/message', seq: 4, time: 1500, data: { content: '绝密系统提示词' } },
    { type: 'developer/message', seq: 5, time: 1600, data: { content: '旧式开发者消息' } },
    { type: 'tool/call', seq: 6, time: 1700, data: { name: 'bash' } },
    assistantEvent('答复', 7),
  ])
  const outcome = parseStagedSession(JSON.stringify(stagedRecord(ID, text)), text, ID)
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  assert.deepEqual(outcome.transcript.messages, [
    { role: 'user', text: '真人' },
    { role: 'assistant', text: '答复' },
  ])
  const json = JSON.stringify(outcome)
  for (const banned of ['合成注入', '绝密系统提示词', '旧式开发者消息', 'bash']) {
    assert.equal(json.includes(banned), false, `不应带出 ${banned}`)
  }
})

test('CT-11: parseStagedSession 任何坏入参都不抛，失败结果只有 ok/reason', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi')])
  const valid = stagedRecord(ID, text)
  const metaText = JSON.stringify(valid)
  const cases = [
    [null, text, ID],
    [undefined, text, ID],
    [42, text, ID],
    ['not json', text, ID],
    ['[]', text, ID],
    [metaText, null, ID],
    [metaText, 42, ID],
    [metaText, {}, ID],
    [metaText, text, undefined],
    [metaText, text, '..'],
    [JSON.stringify({ ...valid, sha256: 7 }), text, ID],
    [JSON.stringify({ ...valid, agentPreset: 'standard' }), text, ID],
    [JSON.stringify({ ...valid, ownerDeviceId: OWNER }), text, ID],
  ]
  for (const [metaTextArg, bytesArg, idArg] of cases) {
    let outcome
    assert.doesNotThrow(() => {
      outcome = parseStagedSession(metaTextArg, bytesArg, idArg)
    })
    assert.equal(outcome.ok, false)
    assert.deepEqual(Object.keys(outcome).sort(), ['ok', 'reason'])
    assert.ok(['bad-meta', 'hash-mismatch', 'bad-transcript'].includes(outcome.reason))
  }
})

/* -------------------------------------------------------------------------- */
/* 4. 记录级解析（平板信封）                                                     */
/* -------------------------------------------------------------------------- */

test('CT-12: parseTabletPeerRecord 成功形状：owner=tablet、ownerDeviceId 回显、展示 preset 为有效值', () => {
  const text = sessionText(ID, 'chat', [
    userEvent('hi', { source: { kind: 'user', rpcId: 'tp-1' } }, 1),
    assistantEvent('ok', 2),
    selectEvent('dots', 3),
  ])
  const raw = tabletMeta(ID, text, { title: '完整标题', messageCount: 99, model: 'p/m' })
  const outcome = parseTabletPeerRecord(JSON.stringify(raw), Buffer.from(text, 'utf8'), OWNER, ID)
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  assert.deepEqual(outcome.session, {
    id: ID,
    title: '完整标题',
    preset: 'dots',
    owner: 'tablet',
    ownerDeviceId: OWNER,
    messageCount: 99,
    updatedAt: '2026-12-02T00:00:00.000Z',
    messages: [
      { role: 'user', text: 'hi', rpcId: 'tp-1' },
      { role: 'assistant', text: 'ok' },
    ],
  })
  assert.equal(outcome.session.owner, TABLET_OWNER)
})

test('CT-13: parseTabletPeerRecord 失败原因：meta 门 / hash / 转录 / 冻结 header 与 meta.agentPreset 不一致', () => {
  const chatText = sessionText(ID, 'chat', [userEvent('hi')])
  const validMeta = tabletMeta(ID, chatText)
  const metaText = JSON.stringify(validMeta)

  assert.deepEqual(parseTabletPeerRecord('nope', chatText, OWNER, ID), { ok: false, reason: 'bad-meta' })
  assert.deepEqual(parseTabletPeerRecord(JSON.stringify({ ...validMeta, lease: null }), chatText, OWNER, ID), {
    ok: false,
    reason: 'bad-meta',
  })
  assert.deepEqual(parseTabletPeerRecord(metaText, chatText, 'tab-2', ID), { ok: false, reason: 'bad-meta' })
  assert.deepEqual(parseTabletPeerRecord(metaText, chatText, OWNER, 'other'), { ok: false, reason: 'bad-meta' })
  assert.deepEqual(
    parseTabletPeerRecord(JSON.stringify({ ...validMeta, ownerHost: 'pc-dsh' }), chatText, OWNER, ID),
    { ok: false, reason: 'bad-meta' },
  )
  assert.deepEqual(
    parseTabletPeerRecord(JSON.stringify({ ...validMeta, agentPreset: 'standard' }), chatText, OWNER, ID),
    { ok: false, reason: 'bad-meta' },
  )
  assert.deepEqual(parseTabletPeerRecord(JSON.stringify({ ...validMeta, sha256: '0'.repeat(64) }), chatText, OWNER, ID), {
    ok: false,
    reason: 'hash-mismatch',
  })
  assert.deepEqual(
    parseTabletPeerRecord(JSON.stringify(tabletMeta(ID, `${chatText}x`)), chatText, OWNER, ID),
    { ok: false, reason: 'hash-mismatch' },
  )
  const noHeaderText = jsonl([userEvent('hi')])
  assert.deepEqual(
    parseTabletPeerRecord(JSON.stringify(tabletMeta(ID, noHeaderText)), noHeaderText, OWNER, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // meta.agentPreset 必须等于冻结 header 值（header=chat，meta=dots ⇒ 拒绝）
  assert.deepEqual(
    parseTabletPeerRecord(JSON.stringify(tabletMeta(ID, chatText, { agentPreset: 'dots' })), chatText, OWNER, ID),
    { ok: false, reason: 'bad-transcript' },
  )
  // header=chat 但有效 preset 被改成 standard ⇒ 转录拒绝
  const effectiveStandard = sessionText(ID, 'chat', [userEvent('hi'), selectEvent('standard')])
  assert.deepEqual(
    parseTabletPeerRecord(JSON.stringify(tabletMeta(ID, effectiveStandard)), effectiveStandard, OWNER, ID),
    { ok: false, reason: 'bad-transcript' },
  )
})

test('CT-14: parseTabletPeerRecord 任何坏入参都不抛，失败结果只有 ok/reason', () => {
  const text = sessionText(ID, 'chat', [userEvent('hi')])
  const metaText = JSON.stringify(tabletMeta(ID, text))
  const cases = [
    [null, null, OWNER, ID],
    [undefined, undefined, undefined, undefined],
    [metaText, null, OWNER, ID],
    [metaText, 42, OWNER, ID],
    [42, text, OWNER, ID],
    [metaText, text, 'Tab-1', ID],
    [metaText, text, OWNER, '..'],
    [metaText, text, null, ID],
  ]
  for (const [metaTextArg, bytesArg, ownerArg, idArg] of cases) {
    let outcome
    assert.doesNotThrow(() => {
      outcome = parseTabletPeerRecord(metaTextArg, bytesArg, ownerArg, idArg)
    })
    assert.equal(outcome.ok, false)
    assert.deepEqual(Object.keys(outcome).sort(), ['ok', 'reason'])
    assert.ok(['bad-meta', 'hash-mismatch', 'bad-transcript'].includes(outcome.reason))
  }
})

/* -------------------------------------------------------------------------- */
/* 5. 与导出器对拍                                                                */
/* -------------------------------------------------------------------------- */

test('CT-15: buildChatExport 产物可无改造地形成 staged / 平板 meta 并被记录解析消费', () => {
  const headerRecord = header()
  const rawEvents = [
    userEvent('用户说的第一句', {}, 1),
    userEvent('合成注入', { source: { kind: 'runtime-context' } }, 2),
    userEvent('平板投递', { source: { kind: 'user', rpcId: 'tp-9' } }, 3),
    assistantEvent('助手的回答', 4),
    { type: 'system/message', seq: 5, time: 2200, data: { content: '完整系统提示词' } },
    { type: 'request/header', seq: 6, time: 2300, data: { header: { config: { provider: 'p', model: 'm' } } } },
    { type: 'session/title', seq: 7, time: 2400, data: { title: '会话标题' } },
  ]
  const rawJsonl = jsonl([headerRecord, ...rawEvents])
  const built = buildChatExport(
    { sessionId: ID, slug: '--x--', file: 'unused', bytes: 1, mtime: 1700000010000 },
    { header: headerRecord, events: rawEvents, rawJsonl },
    { deviceId: 'pc-a', now: new Date('2026-12-02T00:00:00.000Z') },
  )
  // 冻结 header preset（投影首条 session 行）等于 'chat'
  assert.equal(frozenHeaderPresetOf(built.jsonl), 'chat')

  const staged = {
    schemaVersion: 1,
    sessionId: ID,
    agentPreset: 'chat',
    title: built.meta.title,
    createdAt: built.meta.createdAt,
    updatedAt: built.meta.updatedAt,
    messageCount: built.meta.messageCount,
    sha256: built.meta.sha256,
    workspaceName: built.meta.workspaceName,
    redactions: built.meta.redactions,
    ...(built.meta.model === undefined ? {} : { model: built.meta.model }),
  }
  const parsedStaged = parseStagedSession(JSON.stringify(staged), Buffer.from(built.jsonl, 'utf8'), ID)
  assert.equal(parsedStaged.ok, true, JSON.stringify(parsedStaged))
  assert.equal(parsedStaged.staged.messageCount, built.meta.messageCount)
  assert.equal(parsedStaged.staged.sha256, sha256Hex(built.jsonl))
  assert.deepEqual(parsedStaged.transcript.messages, [
    { role: 'user', text: '用户说的第一句' },
    { role: 'user', text: '平板投递', rpcId: 'tp-9' },
    { role: 'assistant', text: '助手的回答' },
  ])

  const finalMeta = {
    schemaVersion: 1,
    sessionId: ID,
    ownerDeviceId: OWNER,
    ownerHost: TABLET_OWNER_HOST,
    ...staged,
  }
  const parsedRecord = parseTabletPeerRecord(JSON.stringify(finalMeta), built.jsonl, OWNER, ID)
  assert.equal(parsedRecord.ok, true, JSON.stringify(parsedRecord))
  assert.equal(parsedRecord.session.owner, 'tablet')
  assert.equal(parsedRecord.session.preset, 'chat')
  assert.equal(parsedRecord.session.title, built.meta.title)
  assert.equal(parsedRecord.session.ownerDeviceId, OWNER)
})
