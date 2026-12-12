/**
 * 平板待发消息的**回执**模型（b64 / R-PC，纯函数、零 IO）：`chat-acks/<sessionId>/<promptId>.json`。
 *
 * 唯一写者是电脑（插件周期 `sync/cycle.ts` 的导出提交阶段）：一条回执 = 一条 prompt 已**投递成功且
 * 账本落账**的事实，由投递相位（`chats/promptDelivery.ts`）在结果里报出已落账集合，周期在同一次
 * commit 里把它落盘。平板只读（读侧 fail-closed 是平板车道的事，本模块只给规格与字节形状）。
 *
 * 与 `chats/declarations.ts` / `chats/prompts.ts` 同一纪律（先例为准）：
 *  1. **一个事实、一个文件、一个写者**：文件名 = `promptId`，目录段 = `sessionId`，与 prompt 文件同一对命名空间；
 *  2. **字节框架**：正文必须逐字节等于它自己的规范重建 `JSON.stringify(parsed) + '\n'`（compact JSON、
 *     恰好一个结尾 LF）；键序不是读侧判据，写侧永远按 `id,sessionId,requestId,deliveredAt` 产出；
 *  3. **读比写严**（fail-closed）：恰好四个键，`requestId` 必须与 `id` 逐字相等（显式关联键，
 *     平板侧按它对账而不是靠文件名猜），`deliveredAt` 必须是整数毫秒且 > 0（账本 `atMs`，账本只在
 *     投递成功后以正整数落账，所以 0 / 小数 / 字符串都不是合法回执）；
 *  4. **没有 `schemaVersion`**：`declarations.ts` 与 `prompts.ts` 都没有这个字段，版本门靠「恰好键集合 +
 *     字节框架」这条既有判据；新增字段必须先改两端解析器，这正是 fail-closed 想要的耦合方式。
 *
 * 本模块**不写文件**、不读时钟、不碰账本：谁写、何时写由周期决定（见 `cycle.ts` 的回执暂存段）。
 * 回执的 `deliveredAt` 取投递相位报告的账本时刻，而不是写盘时刻——补写（backfill）时它仍是
 * 「消息进会话的那一刻」，不是「回执文件出现的那一刻」。
 */
import {
  isPromptId,
  isPromptSessionId,
  promptIdOfFileName,
} from './prompts.js'

/** 共享仓库里的回执目录（唯一的合法目录段）。 */
export const CHAT_ACKS_DIR = 'chat-acks'

/** 文件后缀（与 prompt 文件同一个）。 */
const ACK_SUFFIX = '.json'

/** 一条回执（键序即契约顺序；`id` 与 `requestId` 同值，显式关联）。 */
export interface ChatPromptAck {
  id: string
  sessionId: string
  requestId: string
  /** epoch 毫秒，整数、> 0；取值是账本记录时刻（投递落账时刻），不是写盘时刻。 */
  deliveredAt: number
}

/**
 * 投递相位报告的「已落账交付」候选：回执的输入不是本轮计数，而是这份集合。
 * 只包含**已投递且已落账**的条目（本轮新投递、本轮才补写进账本的、账本里已有的三类）；
 * 被拒 / 失败 / deferred / stopped / 只投递未落账的条目永远不在其中（零回执纪律）。
 */
export interface PromptAckCandidate {
  sessionId: string
  promptId: string
  /** 账本 `atMs`（由相位从账本视图原样带出）；非正整数时 `promptAckOfCandidate` 返回 null。 */
  deliveredAt: number
}

/** 回执文件的仓库相对 POSIX 路径；任一 id 非法时返回空串（绝不拼未受信输入）。 */
export function promptAckPathOf(sessionId: string, promptId: string): string {
  if (!isPromptSessionId(sessionId) || !isPromptId(promptId)) return ''
  return `${CHAT_ACKS_DIR}/${sessionId}/${promptId}${ACK_SUFFIX}`
}

/**
 * 是否「唯一允许的回执路径」：字面 `chat-acks/tab-<16hex>/tp-<16hex>.json`。
 *
 * 与 `prompts.ts::isConfinedPromptPath` 逐条同构（段数恰好 3、第一段逐字、目录段过 tab- 白名单、
 * 文件名过 tp- 白名单）：反斜杠、盘符、前导 `/`、空段 / `.` / `..`、大写十六进制、多一层目录、
 * 单数目录名 `chat-ack` 一律 false。周期把它并进 `isConfinedSyncPath`——放行范围恰好是这一条字面形状，
 * 不是 `chat-acks/**` 前缀。
 */
export function isConfinedAckPath(path: string): boolean {
  if (typeof path !== 'string' || path === '') return false
  if (path.includes('\\')) return false
  if (path.startsWith('/')) return false
  // `C:` / `c:` 这类盘符前缀在 POSIX 相对路径里非法，先挡掉再看段数。
  if (/^[A-Za-z]:/.test(path)) return false
  const segments = path.split('/')
  if (segments.length !== 3) return false
  const dir = segments[0]!
  const sessionId = segments[1]!
  const name = segments[2]!
  if (dir !== CHAT_ACKS_DIR) return false
  if (!isPromptSessionId(sessionId)) return false
  if (name === '' || name === '.' || name === '..') return false
  if (!name.endsWith(ACK_SUFFIX)) return false
  return isPromptId(name.slice(0, -ACK_SUFFIX.length))
}

/** epoch 毫秒：必须是整数且严格大于 0（与账本 `atMs`、prompt `createdAt` 同一条门槛）。 */
function isEpochMillis(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/**
 * `JSON.parse` + **字节框架**闸门（与 `prompts.ts::parseRecord` 同一条判据，不另造第二套）：
 * 正文必须逐字节等于它自己的规范重建 `JSON.stringify(parsed) + '\n'`。
 * 键序不是判据（重建跟随解析顺序），键**集合**由 `parsePromptAck` 单独钉死。
 */
function parseRecord(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string') return null
  if (text.trim() === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (text !== `${JSON.stringify(parsed)}\n`) return null
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

/** 四个键，逐字（键序即写侧顺序；读侧只要求集合相等 + 数量相等）。 */
const ACK_KEYS = ['id', 'sessionId', 'requestId', 'deliveredAt'] as const

/**
 * 解析一条回执；任何一条规则不满足都返回 `null`（调用方据此忽略并计数：坏的既有回执
 * 既不进提交、也不被覆盖，周期绝不因此崩溃）。
 *
 * 逐条：字节框架同上；恰好四个键；`id` 过 `tp-` 白名单；`sessionId` 过 `tab-` 白名单；
 * `requestId` 是字符串且与 `id` 逐字相等；`deliveredAt` 是整数且 > 0。永不抛。
 */
export function parsePromptAck(text: unknown): ChatPromptAck | null {
  const record = parseRecord(text)
  if (record === null) return null

  const keys = Object.keys(record)
  if (keys.length !== ACK_KEYS.length) return null
  for (const key of ACK_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return null
  }

  const id = record.id
  if (typeof id !== 'string' || !isPromptId(id)) return null

  const sessionId = record.sessionId
  if (typeof sessionId !== 'string' || !isPromptSessionId(sessionId)) return null

  const requestId = record.requestId
  if (typeof requestId !== 'string' || requestId !== id) return null

  const deliveredAt = record.deliveredAt
  if (!isEpochMillis(deliveredAt)) return null

  return { id, sessionId, requestId, deliveredAt }
}

/**
 * 文件级解析：文件名 + 正文一起判定，**文档 id 必须等于文件名 stem**、`sessionId` 必须等于目录名。
 * 与 `prompts.ts::parsePromptFile` 同一条纪律：同一事实不许有两个名字。不一致一律 `null`，绝不按任意一个猜。
 */
export function parsePromptAckFile(sessionId: string, fileName: string, text: unknown): ChatPromptAck | null {
  const promptId = promptIdOfFileName(fileName)
  if (promptId === '' || sessionId === '') return null
  const doc = parsePromptAck(text)
  if (doc === null) return null
  if (doc.id !== promptId) return null
  if (doc.sessionId !== sessionId) return null
  return doc
}

/**
 * 构造一条回执的**唯一**一行文本：键序 `id,sessionId,requestId,deliveredAt`，紧凑 JSON，
 * 末尾恰好一个 `\n`。对 doc 做规范化投影，调用方多塞的字段不会被带进共享仓库。
 */
export function promptAckTextOf(ack: ChatPromptAck): string {
  const line = {
    id: ack.id,
    sessionId: ack.sessionId,
    requestId: ack.requestId,
    deliveredAt: ack.deliveredAt,
  }
  return `${JSON.stringify(line)}\n`
}

/**
 * 已落账候选 → 回执；形状或时刻不合法时返回 `null`（调用方据此计数为写失败，绝不拼路径）。
 * `requestId` 在这里显式写成与 `id` 同值——关联键不靠读者猜文件名。
 */
export function promptAckOfCandidate(candidate: PromptAckCandidate): ChatPromptAck | null {
  if (!isPromptSessionId(candidate.sessionId)) return null
  if (!isPromptId(candidate.promptId)) return null
  if (!isEpochMillis(candidate.deliveredAt)) return null
  return {
    id: candidate.promptId,
    sessionId: candidate.sessionId,
    requestId: candidate.promptId,
    deliveredAt: candidate.deliveredAt,
  }
}
