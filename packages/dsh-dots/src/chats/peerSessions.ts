/**
 * b66 Stage-1：对端（PC 已发布）`chats/` 记录的**纯解析契约**（无 IO、无写、无网络）。
 *
 * 只读现有 PC 导出命名空间：`chats/<id>/{meta.json,session.jsonl}` + `chats/index.jsonl`。
 * 本文件不碰磁盘、不碰本机会话存储、不 import 任何会话控制器 / 导入 / 采纳实现；
 * IO 只在 `peerRead.ts`，且解析规则全部收在这里，供列表与详情共用。
 *
 * 关键语义（与 b59 导出器同一来源，不另抄一份）：
 *  - **preset 门**：`header` 的 `agentPreset` 必须由导出器的 `isPublishablePresetHeader()`
 *    放行（冻结 header：`standard`/未知/缺 header 一律不可见）；同时按平板读侧的有效 preset
 *    规则（后续 `agent-preset/selected` 覆盖）要求最终仍是 `chat`/`dots`，否则整条记录隐藏。
 *  - **转录白名单**：逐行再过一遍导出器的 `publishableEventOf()`；被它丢弃的行（未知事件类型、
 *    合成 `user/message` 来源等）整行丢弃。来源表 `USER_MESSAGE_SOURCE_ALLOW` 只有导出器那一份，
 *    本文件不写第二份成员判断。
 *  - **完整性**：`meta.sha256` 必须等于 `session.jsonl` 原始字节的 sha256；`session.jsonl`
 *    必须非空、以 LF 结尾、每行都是 JSON 对象，且第一条 `session` header 的 `id` 等于目录名。
 *  - **展示字段透传**：`title` / `messageCount` 直接取 `meta.json`（不重算）；`preset` 取有效
 *    preset；`owner` 固定 `'pc'`；user 行上的 `rpcId`（b60 关联键）原样透传为消息可选字段。
 *  - **错误文案**：本模块只返回 `null` / 失败原因码；不抛含正文/路径的异常。
 */
import { createHash } from 'node:crypto'
import {
  PUBLISHABLE_PRESET_IDS,
  isPublishablePresetHeader,
  publishableEventOf,
} from './exportChats.js'
import type { SessionHeader } from './types.js'

/** Stage-1 对端来源只有 PC 的 `chats/` 导出；展示 owner 固定为 `pc`。 */
export const PEER_OWNER = 'pc' as const
export type PeerOwner = typeof PEER_OWNER

/** 对端可见的 preset（与导出器 `PUBLISHABLE_PRESET_IDS` 同义；`standard` 永不出现在这里）。 */
export type PeerPreset = 'chat' | 'dots'

/** `chats/<id>/meta.json` 中展示所需字段（严格解析后的规范形）。 */
export interface PeerMeta {
  schemaVersion: 1
  sessionId: string
  title: string
  createdAt: string
  updatedAt: string
  messageCount: number
  sha256: string
  deviceId: string
  workspaceName: string
  redactions: number
  model?: string
}

/** 对端可读的一条消息（本契约只产出 user/assistant 两种角色）。 */
export interface PeerMessage {
  role: 'user' | 'assistant'
  text: string
  /** b60 关联键：只有 user 行、且来源是合法的 `{kind:"user",rpcId}` 形状时才带。 */
  rpcId?: string
}

/** 一条记录解析成功后的完整只读视图。 */
export interface PeerSession {
  id: string
  title: string
  preset: PeerPreset
  owner: PeerOwner
  messageCount: number
  updatedAt: string
  messages: PeerMessage[]
}

/** 列表行（`peerList` 的 `sessions[]`）。 */
export interface PeerSessionSummary {
  id: string
  title: string
  preset: PeerPreset
  owner: PeerOwner
  messageCount: number
  updatedAt: string
}

/** 转录解析结果：有效 preset + 过滤后的消息。 */
export interface PeerTranscript {
  preset: PeerPreset
  messages: PeerMessage[]
}

/** 记录失败原因（静态码；不含正文/路径，供 peerRead 映射 typed 错误）。 */
export type PeerRecordFailure = 'bad-meta' | 'hash-mismatch' | 'bad-transcript'

/** 记录级解析结果。 */
export type PeerRecordResult =
  | { ok: true; session: PeerSession }
  | { ok: false; reason: PeerRecordFailure }

const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/

/** 与导出器 `assertSafeSessionId()` 同口径的纯判定：会话 id 会直接拼进路径，必须安全。 */
export function isSafePeerSessionId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 200) return false
  if (value === '.' || value === '..') return false
  return SAFE_SESSION_ID.test(value)
}

/** meta 允许出现的键（含可选 `model` 与 `lease`；任何未知键 fail-closed）。 */
const META_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'sessionId',
  'title',
  'createdAt',
  'updatedAt',
  'messageCount',
  'sha256',
  'deviceId',
  'workspaceName',
  'redactions',
  'model',
  'lease',
])

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 安全取普通对象；数组/标量/null 一律视为空对象。 */
function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 严格解析现有 `chats/<id>/meta.json`；任何坏形状返回 `null`（fail-closed，绝不抛）。
 *
 * 必须字段：`schemaVersion`(1)、`sessionId`(===目录名)、`title`/`createdAt`/`updatedAt`
 * (string)、`messageCount`(非负整数)、`sha256`(64 位小写 hex)、`deviceId`
 * (与导出侧同一 id 规则)、`workspaceName`(string)。可选：`model`(string)、
 * `redactions`(非负整数，缺省按 0)、`lease`(null / 对象，忽略)。
 */
export function parsePeerMeta(text: unknown, expectedId: string): PeerMeta | null {
  if (!isSafePeerSessionId(expectedId)) return null
  if (typeof text !== 'string' || text.trim() === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!META_KEYS.has(key)) return null
  }
  if (record.schemaVersion !== 1) return null
  if (record.sessionId !== expectedId) return null
  if (typeof record.title !== 'string') return null
  if (typeof record.createdAt !== 'string') return null
  if (typeof record.updatedAt !== 'string') return null
  if (!isNonNegativeInteger(record.messageCount)) return null
  if (typeof record.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(record.sha256)) return null
  if (typeof record.deviceId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(record.deviceId)) return null
  if (typeof record.workspaceName !== 'string') return null
  if (record.redactions !== undefined && !isNonNegativeInteger(record.redactions)) return null
  if (record.model !== undefined && typeof record.model !== 'string') return null
  if (
    record.lease !== undefined
    && record.lease !== null
    && (typeof record.lease !== 'object' || Array.isArray(record.lease))
  ) return null

  const meta: PeerMeta = {
    schemaVersion: 1,
    sessionId: expectedId,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messageCount,
    sha256: record.sha256,
    deviceId: record.deviceId,
    workspaceName: record.workspaceName,
    redactions: record.redactions === undefined ? 0 : record.redactions,
  }
  if (typeof record.model === 'string') meta.model = record.model
  return meta
}

/** 有效 preset 归一：只有字面量 `chat` / `dots` 放行（与导出器同一张表）。 */
function presetOf(value: unknown): PeerPreset | null {
  if (typeof value !== 'string') return null
  return PUBLISHABLE_PRESET_IDS.includes(value) ? (value as PeerPreset) : null
}

/** 文本块 → 可读文本：只取 `type:'text'` 的非空块，多块按行拼接（与平板 `contentText` 同形）。 */
function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object' || Array.isArray(block)) continue
    const record = block as Record<string, unknown>
    if (record.type !== 'text' || typeof record.text !== 'string' || record.text === '') continue
    parts.push(record.text)
  }
  return parts.join('\n')
}

/**
 * 解析已发布的 `session.jsonl`（**投影**，不是原始日志）。
 *
 * 返回 `null` 的情况：非安全目录 id；空文本 / 无尾 LF；任一行不是 JSON 对象；
 * 没有 `session` header；第一条 header 的 `id` 不是目录名；第一条 header 的 preset 不在
 * 导出白名单（冻结 header，`standard` 永不通过）；有效 preset（header + 后续
 * `agent-preset/selected`）不是 `chat`/`dots`。
 *
 * 行级过滤：只把 `user/message` / `assistant/message` 变成消息，并且**每条**都先过导出器的
 * `publishableEventOf()`——b59 的 source 白名单因此与导出侧逐字同一份判定。
 */
export function parsePeerTranscript(text: unknown, expectedId: string): PeerTranscript | null {
  if (!isSafePeerSessionId(expectedId)) return null
  if (typeof text !== 'string' || text === '' || !text.endsWith('\n')) return null
  const lines = text.split('\n')

  let headerSeen = false
  let headerPublishable = false
  let effective: PeerPreset | null = null
  const messages: PeerMessage[] = []

  for (const line of lines) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const raw = parsed as Record<string, unknown>
    const type = typeof raw.type === 'string' ? raw.type : ''

    if (type === 'session') {
      if (!headerSeen) {
        headerSeen = true
        headerPublishable = isPublishablePresetHeader(raw as unknown as SessionHeader)
        // 身份必须与目录一致（header id 是投影里的唯一身份来源）。
        if (raw.id !== expectedId) return null
      }
      // 与平板 `sessionPresetOf` 同口径：header 行本身也参与有效 preset 的初值/覆盖。
      effective = presetOf(raw.agentPreset)
      continue
    }
    if (type === 'agent-preset/selected') {
      effective = presetOf(recordOf(raw.data).agentPreset)
      continue
    }
    if (type !== 'user/message' && type !== 'assistant/message') continue

    // 复用导出器的唯一发布谓词：合成来源、数组来源、非 allow-list 事件等在这里被丢弃。
    const projected = publishableEventOf(raw)
    if (projected === null) continue
    const data = recordOf(projected.data)
    if (type === 'user/message') {
      const content = textOfContent(data.content)
      if (content === '') continue
      const message: PeerMessage = { role: 'user', text: content }
      const source = recordOf(data.source)
      const rpcId = source.rpcId
      if (typeof rpcId === 'string' && rpcId.trim() !== '') message.rpcId = rpcId
      messages.push(message)
      continue
    }
    const messageRecord = recordOf(data.message)
    const content = textOfContent(messageRecord.content)
    if (content === '') continue
    messages.push({ role: 'assistant', text: content })
  }

  if (!headerSeen || !headerPublishable) return null
  if (effective !== 'chat' && effective !== 'dots') return null
  return { preset: effective, messages }
}

/**
 * b68 Stage-2：投影里**冻结 header** 的 `agentPreset`（只认 `chat`/`dots`，与 `presetOf` 同一张表）。
 *
 * 只读第一条 `type:"session"` 行，返回其原始 `agentPreset`；无 header / 未知 preset / 坏行返回
 * `null`（不抛、不带出正文）。它只用于把新信封 `meta.agentPreset` 与 header 冻结值对齐；
 * 展示用「有效 preset」仍由 `parsePeerTranscript()` 判定（后续 `agent-preset/selected` 可覆盖）。
 */
export function frozenHeaderPresetOf(text: unknown): PeerPreset | null {
  if (typeof text !== 'string' || text === '') return null
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const raw = parsed as Record<string, unknown>
    if (raw.type !== 'session') continue
    return presetOf(raw.agentPreset)
  }
  return null
}

/** 原始字节的 sha256（与导出器 `meta.sha256` 同一口径：对最终 JSONL 字节计算）。 */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/**
 * 记录级解析：meta 严格校验 → sha256 校验 → 投影解析。
 *
 * 任何一步失败都返回静态 `reason`，不返回半份消息、不带出任何正文/路径。
 */
export function parsePeerRecord(
  metaText: unknown,
  sessionBytes: string | Uint8Array,
  expectedId: string,
): PeerRecordResult {
  if (!isSafePeerSessionId(expectedId)) return { ok: false, reason: 'bad-meta' }
  const meta = parsePeerMeta(metaText, expectedId)
  if (meta === null) return { ok: false, reason: 'bad-meta' }
  const bytes = typeof sessionBytes === 'string' ? Buffer.from(sessionBytes, 'utf8') : Buffer.from(sessionBytes)
  if (sha256Hex(bytes) !== meta.sha256) return { ok: false, reason: 'hash-mismatch' }
  const transcript = parsePeerTranscript(bytes.toString('utf8'), expectedId)
  if (transcript === null) return { ok: false, reason: 'bad-transcript' }
  return {
    ok: true,
    session: {
      id: expectedId,
      title: meta.title,
      preset: transcript.preset,
      owner: PEER_OWNER,
      messageCount: meta.messageCount,
      updatedAt: meta.updatedAt,
      messages: transcript.messages,
    },
  }
}
