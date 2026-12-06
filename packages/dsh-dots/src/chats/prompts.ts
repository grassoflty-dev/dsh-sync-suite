/**
 * 平板 → 共享仓库的**待发消息**模型（b50 / mod-plugin-chat-prompt-delivery，纯函数、零 IO）。
 *
 * 事实来源是 `docs/CHAT-SEND-PATH.md` §2（冻结设计）：一条待发消息 = 一个文件 = 一个写者：
 *   `chat-prompts/<sessionId>/<promptId>.json`，promptId 命名空间 `tp-<16 位小写十六进制>`。
 *
 * 为什么不是往 `chats/<id>/session.jsonl` 追加一行：那个文件是导出器的投影，写完会被下一次导出
 * 覆盖，平板写它等于自己伪造转录。新目录 + 新文件 + 唯一写者（平板）才不会被共享字节区间吞掉。
 *
 * 四条硬约束：
 *  1. **行尾与紧凑度逐字节固定，键序只在写侧固定**（写侧永远产出 `id,sessionId,text,createdAt,origin`
 *     + 恰好一个 `\n`）：两端读同一份文件，格式漂移必须让测试当场红，而不是让电脑"偶尔解析失败"。
 *     读侧闸门是"自规范重建逐字节相等" + 五个键集合精确，**不含键序**：重排过的行对它自己仍是规范
 *     行，两端都接受（字段名承载语义，行内顺序不承载；写侧契约顺序不变）。
 *  2. **读比写更严**（fail-closed）：恰好五个键，多一个键都算坏文件——多余字段是把数据偷带进共享
 *     公开仓库的通道；任何坏文件的结论只有 `null`（忽略并计 `E_PROMPT_INVALID`），绝不抛。
 *  3. **`tp-` / `tab-` 是安全边界不是装饰**：`tp-` 同时是宿主 `requestId`（幂等键）与仓库路径分量；
 *     `tab-` 是 v1 唯一允许的会话命名空间（平板自己声明、电脑采纳出来的会话）。给电脑上人建的会话
 *     写消息需要"这条会话现在没人在用"的判据，今天不存在（§1），所以非 `tab-` 一律
 *     `E_PROMPT_SESSION_NOT_ALLOWED`——这是显式代价，不是遗漏。
 *  4. **正文字节原样投递**：`text` 只做校验（trim 后 1..4000 个 UTF-16 码元、不含 NUL），
 *     **绝不**改写 Markdown、不加前缀、不拼作者名：会话自己的转录会记角色。
 *
 * 这里**没有** preset / cwd / path / deviceId 字段：平板无权指定任何宿主侧属性。
 *
 * 与 `chats/declarations.ts` 的分工：声明是"建一个会话"，本文件是"往一个已存在的会话里说一句话"。
 * 两个命名空间、两个目录、两位写者，互不重叠。
 */

/** 共享仓库里的待发消息目录（唯一的合法目录段）。 */
export const CHAT_PROMPTS_DIR = 'chat-prompts'

/**
 * 待发消息 id：`tp-` + 16 个小写十六进制。
 *
 * 大写、15/17 位、缺前缀、前后空白、`..` 全部非法：id 同时是文件名、宿主 `requestId`（幂等键）
 * 与仓库路径分量，一处宽松就会把一个外来名字带进宿主。
 * 不带 `g` 标志：带 `g` 的 `test()` 会被 `lastIndex` 影响，第二次调用结果翻转。
 */
export const PROMPT_ID_PATTERN: RegExp = /^tp-[0-9a-f]{16}$/

/**
 * v1 唯一允许的目标会话命名空间：`tab-` + 16 位小写十六进制。
 *
 * 与 `chats/declarations.ts::DECLARATION_ID_PATTERN` 同一个形状，但**刻意不 import 它**：两个命名
 * 空间将来可以分别演进（例如 v2 允许给 `session-…` 投递但需要租约），共用一条常量会让那次改动
 * 变成一次跨模块的隐式行为变更。
 */
export const PROMPT_SESSION_ID_PATTERN: RegExp = /^tab-[0-9a-f]{16}$/

/** 正文上限（trim 后的 UTF-16 码元数；与平板侧同一个数）。 */
export const MAX_PROMPT_TEXT_LENGTH = 4000

/** 文件后缀。 */
const PROMPT_SUFFIX = '.json'

/**
 * 八个冻结失败码（`docs/CHAT-SEND-PATH.md` §5 的七个 + P2-2 补的第八个，逐字）。
 *
 * 为什么是封闭集合：这些码会进面板状态行、`state.json` 与周期结果。宿主原始错误文本、路径、token
 * 一律不进——它们会出现在共享仓库与 Git 历史里（b39 的教训）。
 */
export const CHAT_PROMPT_CODE = {
  /** 文件读不懂 / 键数不对 / 字段非法 / 字节框架不是自规范行 / 文档 id 与文件名或目录不符。 */
  INVALID: 'E_PROMPT_INVALID',
  /** 目标会话还没就绪（声明刚写、电脑还没采纳）：本轮不投递、不失败终结，下一轮再看。 */
  SESSION_NOT_READY: 'E_PROMPT_SESSION_NOT_READY',
  /** 目标会话不存在且不可能存在（没有声明、也没有已发布 / 本机会话）：按 id 闩，重启即清。 */
  SESSION_UNKNOWN: 'E_PROMPT_SESSION_UNKNOWN',
  /** `tab-` 之外的 sessionId（电脑上人建的会话）：v1 拒收。 */
  SESSION_NOT_ALLOWED: 'E_PROMPT_SESSION_NOT_ALLOWED',
  /** 宿主 `session/agent-busy`：本轮停在这条，下一轮重试。 */
  AGENT_BUSY: 'E_PROMPT_AGENT_BUSY',
  /** 其它投递失败（服务缺席 / 未知码 / 非 `{accepted:true}` 返回 / abort）。 */
  DELIVERY_FAILED: 'E_PROMPT_DELIVERY_FAILED',
  /** 已投递成功，但账本读写失败：**不**把已投递说成未投递，也不自动重发。 */
  LEDGER_FAILED: 'E_PROMPT_LEDGER_FAILED',
  /**
   * `chat-prompts/**` 这棵树读不出来（readdir / stat 失败，不是"不存在"）：
   * 与"平板还没发过消息"必须不是同一个输出——否则队列可以永远卡住而面板一片空白（P2-2）。
   * 它**不**计入 `failed`（我们不知道里面有多少条），单独记 `unreadable: 1`。
   */
  QUEUE_UNREADABLE: 'E_PROMPT_QUEUE_UNREADABLE',
} as const

export type ChatPromptCode = (typeof CHAT_PROMPT_CODE)[keyof typeof CHAT_PROMPT_CODE]

/**
 * 唯一一张「码 → 冻结句子」表（中文即面板默认语言；英文由 locale 表提供同一份语义）。
 * 改这里的任何一个字都是改面板契约，测试逐字钉住。
 */
export const CHAT_PROMPT_CODE_TEXT: Record<ChatPromptCode, string> = {
  E_PROMPT_INVALID: '仓库里有一条读不懂的待发消息，已忽略',
  E_PROMPT_SESSION_NOT_READY: '目标会话还没就绪，这条消息还在队列里',
  E_PROMPT_SESSION_UNKNOWN: '目标会话不存在，这条消息投不进去',
  E_PROMPT_SESSION_NOT_ALLOWED: '这条消息指向的不是平板发起的会话，已拒收',
  E_PROMPT_AGENT_BUSY: '目标会话正忙，这条消息下一轮再试',
  E_PROMPT_DELIVERY_FAILED: '电脑端把消息送进会话失败',
  E_PROMPT_LEDGER_FAILED: '电脑端的投递账本读写失败，请先刷新会话再决定是否重发',
  // 一个码覆盖两种"读不出来"：整棵队列读不出来（一条都没检查）与单个待发消息读不出来
  // （它自己与它之后的消息没有被检查）。句子必须对两种情形都为真，所以不写"消息目录"或
  // "没有检查任何消息"（后者在单文件失败时是假的）。
  E_PROMPT_QUEUE_UNREADABLE: '仓库里的待发消息读不出来，这一轮有消息没有被检查',
}

/** 是否这张表里的码（越界值一律 false：面板与 state.json 只认冻结码）。 */
export function isChatPromptCode(value: unknown): value is ChatPromptCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHAT_PROMPT_CODE_TEXT, value)
}

/** 码 → 冻结句子；未知码返回空串（绝不把未知文本当句子）。 */
export function chatPromptMessageOf(code: string): string {
  return isChatPromptCode(code) ? CHAT_PROMPT_CODE_TEXT[code] : ''
}

/**
 * 面板那一行的唯一构造：`<冻结句子>（<码>）`，未知码 / 空码返回空串。
 * 形如 `目标会话正忙，这条消息下一轮再试（E_PROMPT_AGENT_BUSY）`——括号里永远是冻结码，不是宿主原文。
 */
export function chatPromptLineOf(code: string): string {
  const message = chatPromptMessageOf(code)
  if (message === '') return ''
  return `${message}（${code}）`
}

/** 是否合法待发消息 id（非字符串一律 false，绝不靠模板串偷偷 `String()`）。 */
export function isPromptId(value: unknown): boolean {
  return typeof value === 'string' && PROMPT_ID_PATTERN.test(value)
}

/** 是否 v1 允许的目标会话 id（`tab-` + 16 位小写十六进制）。 */
export function isPromptSessionId(value: unknown): boolean {
  return typeof value === 'string' && PROMPT_SESSION_ID_PATTERN.test(value)
}

/** 待发消息文件的仓库相对 POSIX 路径；任一 id 非法时返回空串（绝不拼未受信输入）。 */
export function promptPathOf(sessionId: string, promptId: string): string {
  if (!isPromptSessionId(sessionId) || !isPromptId(promptId)) return ''
  return `${CHAT_PROMPTS_DIR}/${sessionId}/${promptId}${PROMPT_SUFFIX}`
}

/**
 * 是否「唯一允许的待发消息路径」：字面 `chat-prompts/tab-<16hex>/tp-<16hex>.json`。
 *
 * 比 path 构造更严格：反斜杠、盘符、前导 `/`、空段 / `.` / `..`、大写十六进制、多一层目录、
 * 别的目录一律 false。相位只读，这个谓词是"我们永不写这个目录"的**读侧**对称物：
 * 只承认唯一字面形状，别的东西连读都不读。
 */
export function isConfinedPromptPath(path: string): boolean {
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
  if (dir !== CHAT_PROMPTS_DIR) return false
  if (!isPromptSessionId(sessionId)) return false
  if (name === '' || name === '.' || name === '..') return false
  if (!name.endsWith(PROMPT_SUFFIX)) return false
  return isPromptId(name.slice(0, -PROMPT_SUFFIX.length))
}

/** 合法待发消息文件名：恰好 `<tp-16hex>.json`。别的名字（临时残片、README）一律忽略。 */
export function isPromptFileName(name: unknown): boolean {
  if (typeof name !== 'string') return false
  if (!name.endsWith(PROMPT_SUFFIX)) return false
  return isPromptId(name.slice(0, -PROMPT_SUFFIX.length))
}

/** 文件名 → promptId；非法文件名返回空串。 */
export function promptIdOfFileName(name: string): string {
  return isPromptFileName(name) ? name.slice(0, -PROMPT_SUFFIX.length) : ''
}

/** 一条待发消息（键序即契约顺序；`origin` 是字面量）。 */
export interface ChatPrompt {
  id: string
  sessionId: string
  /** 已校验（trim 后 1..4000、无 NUL），但**保留原字节**：投递逐字，不做任何改写。 */
  text: string
  /** epoch 毫秒，整数、> 0；**组内排序键**。 */
  createdAt: number
  origin: 'tablet'
}

/** 五个键，逐字（键序即写侧顺序；读侧只要求集合相等 + 数量相等）。 */
const PROMPT_KEYS = ['id', 'sessionId', 'text', 'createdAt', 'origin'] as const

/**
 * `JSON.parse` + **字节框架**闸门 + 形状闸门。
 *
 * 框架判据与平板模型（`model/chatPrompt.ts::parsePrompt`，`JSON.stringify(raw) === body`）**同一条**：
 * 正文必须逐字节等于它**自己的**规范重建 `JSON.stringify(parsed) + '\n'`。于是
 *   - 缺结尾 `\n`、两个结尾 `\n`、`\r\n`、前导空白、对象内部空格 ⇒ 拒绝；
 *   - 重复键 ⇒ `JSON.parse` 只留最后一个，重建后少一段字节 ⇒ 拒绝；
 *   - **键序不是判据**：`JSON.stringify` 的键序跟随解析顺序（= 输入文本里的键序），所以一行重排过
 *     的正文对它自己仍然"规范重建相等"，**两端都接受**（平板 `model/chatPrompt.ts::parsePrompt`
 *     是同一条判据）。这是有意的留白：字段名承载语义，行内顺序不承载。写侧契约仍是
 *     `id,sessionId,text,createdAt,origin`（平板只按这个顺序写），而键**集合**由下面
 *     `parsePrompt` 单独钉死（恰好五个键），所以重排既加不进字段，也删不掉字段。
 * 只做 `JSON.parse` 的宽松读会让平板拒绝的字节在电脑上被投进会话（P3-1）。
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
  // 先钉框架再钉形状：解析器接受、但不是它自己规范重建的字节，一律读不懂。
  if (text !== `${JSON.stringify(parsed)}\n`) return null
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

/** epoch 毫秒：必须是整数且**严格大于 0**（0 不是"创建时刻"，把它排序会永远排第一）。 */
function isEpochMillis(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/**
 * 解析一条待发消息；任何一条规则不满足都返回 `null`（调用方据此忽略并计 `E_PROMPT_INVALID`）。
 *
 * 读侧比写侧**更严**，逐条：
 *   - 字节框架：正文必须逐字节等于 `JSON.stringify(parsed) + '\n'`（恰好一个结尾 LF、紧凑 JSON；
 *     多一个 LF / 少一个 LF / 空格 / 重复键都拒——与平板模型同一条判据）。**键序不是判据**：
 *     重排过的行对它自己仍是规范行，两端都接受；写侧契约顺序仍是
 *     `id,sessionId,text,createdAt,origin`，键**集合**由下一条钉死，重排加不进也删不掉字段；
 *   - 恰好五个键（多一个键 = 走私通道 ⇒ 拒绝）；
 *   - `id` 是字符串且匹配 `^tp-[0-9a-f]{16}$`；
 *   - `sessionId` 是非空字符串（**形状**的判定不在这里：非 `tab-` 是 `E_PROMPT_SESSION_NOT_ALLOWED`
 *     而不是解析失败，见 §2/§5——"拒收"与"读不懂"必须分得开）；
 *   - `text` 是字符串、不含 NUL、trim 后长度 1..4000；原文原样保留（逐字投递）；
 *   - `createdAt` 是整数、> 0；
 *   - `origin` 字段**存在且逐字** `'tablet'`（只是 truthy 或 `'tablet '` 都不算）。
 *
 * 永不抛：坏 JSON / 坏形状一律 `null`，这样一条坏文件只影响它自己。
 */
export function parsePrompt(text: unknown): ChatPrompt | null {
  const record = parseRecord(text)
  if (record === null) return null

  const keys = Object.keys(record)
  if (keys.length !== PROMPT_KEYS.length) return null
  for (const key of PROMPT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return null
  }

  const id = record.id
  if (typeof id !== 'string' || !isPromptId(id)) return null

  const sessionId = record.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') return null

  const body = record.text
  if (typeof body !== 'string') return null
  if (body.includes('\u0000')) return null
  const trimmed = body.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_PROMPT_TEXT_LENGTH) return null

  const createdAt = record.createdAt
  if (!isEpochMillis(createdAt)) return null

  if (record.origin !== 'tablet') return null

  return { id, sessionId, text: body, createdAt, origin: 'tablet' }
}

/**
 * 构造一条待发消息的**唯一**一行文本：键序 `id,sessionId,text,createdAt,origin`，
 * 紧凑 `JSON.stringify`，末尾恰好一个 `\n`。
 *
 * 写侧（平板）只负责产出可被 `parsePrompt` 读回的行；`createdAt` 由调用方给出（纯函数、可重放）。
 * 这里对 doc 做**规范化**投影，以免调用方多塞字段（例如一个 `targetPreset`）把多余键带进共享公开仓库。
 */
export function promptTextOf(prompt: ChatPrompt): string {
  const line = {
    id: prompt.id,
    sessionId: prompt.sessionId,
    text: prompt.text,
    createdAt: prompt.createdAt,
    origin: 'tablet',
  }
  return `${JSON.stringify(line)}\n`
}

/**
 * 文件级解析：文件名 + 正文一起判定，**文档 id 必须等于文件名 stem**、`sessionId` 必须等于目录名。
 *
 * 为什么必须两步一起：只按文件名投递会允许一个"自称别的 id"的文档被当成另一条消息（幂等键错位）；
 * 只按文档读会允许一个改名后的文件重复投递同一条消息。两者都是"同一事实两个名字"。
 * 不一致一律 `null`（调用方计 `E_PROMPT_INVALID`），绝不按其中任意一个去投。
 *
 * **刻意不在这里要求 `sessionId` 匹配 `^tab-`**：非 `tab-` 是"拒收"（`E_PROMPT_SESSION_NOT_ALLOWED`），
 * 与"读不懂"（`E_PROMPT_INVALID`）必须分得开——前者说明文件本身是好的、只是 v1 不接受这个目标，
 * 后者说明字节坏了。命名空间判定放在投递决策那一步（`chats/promptDelivery.ts`）。
 */
export function parsePromptFile(sessionId: string, fileName: string, text: unknown): ChatPrompt | null {
  const promptId = promptIdOfFileName(fileName)
  if (promptId === '' || sessionId === '') return null
  const doc = parsePrompt(text)
  if (doc === null) return null
  if (doc.id !== promptId) return null
  if (doc.sessionId !== sessionId) return null
  return doc
}

/**
 * 组内排序：`(createdAt, id)` 升序。
 *
 * `id` 用码元比较（ASCII 小写十六进制 ⇒ 码元序 = 字节序），**不用** `localeCompare`：
 * 后者随本地化 / ICU 版本变化，而"两条消息谁先"必须是可复现的事实（σ 相同时间戳时靠 id 定序）。
 */
export function comparePrompts(left: ChatPrompt, right: ChatPrompt): number {
  if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

/** 文件名 / 会话 id 的字节序（与 `comparePrompts` 同一条纪律）。 */
export function byteOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * 按 `sessionId` 分组的**确定性**视图：组按 sessionId 字节升序，组内按 `(createdAt, id)` 升序。
 *
 * 一个 Map 而不是对象：sessionId 是外部输入，用对象键会把 `__proto__` 之类的东西带进原型链。
 */
export function groupPrompts(prompts: readonly ChatPrompt[]): Map<string, ChatPrompt[]> {
  const groups = new Map<string, ChatPrompt[]>()
  for (const prompt of prompts) {
    const bucket = groups.get(prompt.sessionId)
    if (bucket === undefined) groups.set(prompt.sessionId, [prompt])
    else bucket.push(prompt)
  }
  const ordered = new Map<string, ChatPrompt[]>()
  for (const sessionId of [...groups.keys()].sort(byteOrder)) {
    ordered.set(sessionId, (groups.get(sessionId) ?? []).slice().sort(comparePrompts))
  }
  return ordered
}

/**
 * 账本里是否已经有这条 `(sessionId, promptId)`。
 *
 * **不用**窗口：`remote/promptLedger.ts` 的 `seenInWindow` 是"24 小时内不重复"的语义（远程 RPC 的
 * 重放窗口），而仓库里的 prompt 文件**永不删除**，所以这里的判据必须是"见过就够"——
 * 一条 3 天前投过的消息不能被重新投一遍。账本格式仍共用同一份（record-on-success）。
 */
export function ledgerHasPrompt(
  view: Readonly<Record<string, readonly { requestId: string }[]>>,
  sessionId: string,
  promptId: string,
): boolean {
  if (!Object.prototype.hasOwnProperty.call(view, sessionId)) return false
  const bucket = view[sessionId]
  if (bucket === undefined) return false
  for (const entry of bucket) {
    if (entry.requestId === promptId) return true
  }
  return false
}
