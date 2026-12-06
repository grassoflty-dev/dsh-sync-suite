/**
 * 平板 → 共享仓库的**会话声明**模型（b40 / mod-chat-declaration，纯函数、零 IO、零 `node:` import）。
 *
 * 事实来源是 `.tmp/b40/DESIGN.md` §1（冻结设计）：一条声明 = 一个文件 = 一个写者：
 *   `chat-declarations/<id>.json`，id 命名空间 `tab-<16 位小写十六进制>`。
 *
 * 为什么不是把一行追加进 `chats/index.jsonl`（DESIGN §0 的证明）：那个文件已有两个写者（导出器
 * 与平板的 hide 行），而 git 合并的是**字节**不是行；平板周期会把 git 判定的脏路径从快进里跳过，
 * 于是"旧 blob + 自己那行"会**删掉**电脑刚推的那行。新文件没有共享字节区间，就不可能吞掉别人的行。
 *
 * 三条硬约束：
 *  1. **字节框架由读侧自证**（与 `src/chats/prompts.ts::parseRecord` 同一条判据）：正文必须逐字节等于
 *     它**自己**的规范重建 `JSON.stringify(parsed) + '\n'`。于是恰好一个结尾 LF、紧凑 JSON、无 `\r\n`、
 *     无前导 / 内部 / 尾随空白、无 BOM、无重复键；**键序不是读侧判据**（`JSON.stringify` 的键序跟随解析
 *     顺序，重排过的行对它自己仍是规范重建，两端都接受），写侧仍按
 *     `id,title,kind,createdAt,origin,messageCount,sha256` 顺序产出一行。格式漂移必须让测试当场红，
 *     而不是让平板"偶尔解析失败"。
 *  2. **读比写更严**（fail-closed）：恰好七个键，多一个键都算坏行——多余键是把数据偷渡进共享
 *     公开仓库的一条通道；任何坏行的结论只有 `null`（忽略并计数），绝不抛。
 *  3. **`tab-` 命名空间是安全边界不是装饰**：采纳会对这个 id 调 `rename(sessionId,title)`。
 *     没有命名空间，一条伪造的声明就能点名一个已存在的工作会话（`session-…`）并让插件去改它的标题。
 *     因此 `parseDeclaration` 与 `declarationPathOf` 都先过同一条 id 白名单，再谈别的。
 *
 * 声明里**没有** preset / cwd / path / workspace / deviceId 字段：`kind ∈ {chat,dots}` 两值白名单，
 * `kind → preset` 的映射只有 `presetOfKind()` 一处（电脑端拥有该映射，平板无权指定 preset）。
 */

/** 共享仓库里的声明目录（唯一的合法目录段）。 */
export const CHAT_DECLARATIONS_DIR = 'chat-declarations'

/** 声明类别：两值白名单，平板只能选这两个。 */
export type DeclarationKind = 'chat' | 'dots'

/** 宿主 agent preset 名。**与 kind 同名是巧合，映射仍只经 `presetOfKind()`**。 */
export type DeclarationPreset = 'chat' | 'dots'

/**
 * 声明 id：`tab-` + 16 个小写十六进制。
 *
 * 大写、15/17 位、缺前缀、前后空白、`..` 全部非法：id 同时是文件名、幂等键与
 * `sessionController.create({sessionId})` 的身份，一处宽松就会把一个外来名字带进宿主。
 * 不带 `g` 标志：带 `g` 的 `test()` 会被 `lastIndex` 影响，第二次调用结果翻转。
 */
export const DECLARATION_ID_PATTERN: RegExp = /^tab-[0-9a-f]{16}$/

/** 标题去掉首尾空白后的字符上限（1..80，与平板侧同一个数）。 */
const MAX_TITLE_LENGTH = 80

/** 声明文件后缀。 */
const DECLARATION_SUFFIX = '.json'

/** 路径长度上界：`chat-declarations/`(18) + `/`(1) + `tab-`+16(20) + `.json`(5) = 44。 */
const DECLARATION_PATH_MAX_LENGTH = CHAT_DECLARATIONS_DIR.length + 1 + 20 + DECLARATION_SUFFIX.length

/** 一条声明（键序即契约顺序；`origin` / `messageCount` / `sha256` 是字面量）。 */
export interface ChatDeclaration {
  id: string
  /** 已 trim、单行、1..80 字。 */
  title: string
  kind: DeclarationKind
  /** epoch 毫秒，整数、非负。 */
  createdAt: number
  origin: 'tablet'
  messageCount: 0
  sha256: ''
}

/** 是否合法声明 id（非字符串一律 false，绝不靠模板串偷偷 `String()`）。 */
export function isDeclarationId(value: unknown): boolean {
  return typeof value === 'string' && DECLARATION_ID_PATTERN.test(value)
}

/** 是否两值白名单里的 kind。 */
export function isDeclarationKind(value: unknown): value is DeclarationKind {
  return value === 'chat' || value === 'dots'
}

/**
 * kind → preset 的**唯一**映射（全仓唯一决定 preset 的地方）。
 * 越界值 fail-closed 到 `'chat'`：宁可回到默认模式，也绝不把未知字符串当 preset 传给宿主。
 */
export function presetOfKind(kind: DeclarationKind): DeclarationPreset {
  return kind === 'dots' ? 'dots' : 'chat'
}

/** 声明文件的仓库相对 POSIX 路径；id 非法时返回空串（绝不拼未受信输入）。 */
export function declarationPathOf(id: string): string {
  if (!isDeclarationId(id)) return ''
  return `${CHAT_DECLARATIONS_DIR}/${id}${DECLARATION_SUFFIX}`
}

/**
 * 是否「唯一允许的声明路径」：字面 `chat-declarations/tab-<16 小写十六进制>.json`。
 *
 * 这是提交白名单与上传白名单**共同**的谓词，所以它比 path 构造更严格：反斜杠、盘符、
 * 前导 `/`、空段 / `.` / `..`、大写十六进制、别的目录、多余段一律 false。
 * 任何一条漏掉，就等于让一个可被平板侧影响的名字进入提交路径。
 */
export function isConfinedDeclarationPath(path: string): boolean {
  if (typeof path !== 'string' || path === '') return false
  if (path.length > DECLARATION_PATH_MAX_LENGTH) return false
  if (path.includes('\\')) return false
  if (path.startsWith('/')) return false
  // `C:` / `c:` 这类盘符前缀在 POSIX 相对路径里非法，先挡掉再看段数。
  if (/^[A-Za-z]:/.test(path)) return false
  const segments = path.split('/')
  if (segments.length !== 2) return false
  const dir = segments[0]!
  const name = segments[1]!
  if (dir !== CHAT_DECLARATIONS_DIR) return false
  if (name === '' || name === '.' || name === '..') return false
  if (!name.endsWith(DECLARATION_SUFFIX)) return false
  return isDeclarationId(name.slice(0, -DECLARATION_SUFFIX.length))
}

/**
 * `JSON.parse` + **字节框架**闸门 + 形状闸门：非字符串、空白、坏 JSON、非对象（含数组、`null`）都返回 null。
 *
 * 框架判据与平板模型（`model/chatDeclaration.ts::parseRawDoc`）是**同一条**：正文必须逐字节等于
 * 它自己的规范重建 `JSON.stringify(parsed) + '\n'`（见 `prompts.ts:217`）。于是
 *   - 缺结尾 `\n`、两个结尾 `\n`、`\r\n`、前导空白、对象内部空格、BOM ⇒ 拒绝；
 *   - 重复键 ⇒ `JSON.parse` 只留最后一个，重建后少一段字节 ⇒ 拒绝；
 *   - **键序不是判据**：重建跟随解析顺序（= 输入文本里的键序），所以重排过的正文对它自己仍然
 *     "规范重建相等"，两端都接受；键**集合**由 `parseDeclaration` 单独钉死（恰好七个键）。
 * 注意这里**不**丢弃多余键：多余键的拒绝由 `parseDeclaration` 用键数显式判定（见下）。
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

/** epoch 毫秒：必须是整数、非负；小数 / 负数 / NaN / Infinity / 字符串都不是时间。 */
function isEpochMillis(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** 七个键，逐字（键序即写侧顺序；读侧只要求集合相等 + 数量相等）。 */
const DECLARATION_KEYS = ['id', 'title', 'kind', 'createdAt', 'origin', 'messageCount', 'sha256'] as const

/**
 * 解析一条声明；任何一条规则不满足都返回 `null`（调用方据此忽略并计 `E_DECLARATION_INVALID`）。
 *
 * 读侧比写侧**更严**，逐条：
 *   - 字节框架：正文必须逐字节等于 `JSON.stringify(parsed) + '\n'`（恰好一个结尾 LF、紧凑 JSON；
 *     少 / 多一个 LF、`\r\n`、前导 / 内部 / 尾随空白、BOM、重复键都拒）。**键序不是判据**：
 *     重排过的行对它自己仍是规范行，两端都接受；写侧契约顺序仍是
 *     `id,title,kind,createdAt,origin,messageCount,sha256`，键**集合**由下一条钉死；
 *   - 恰好七个键（多一个键 = 走私通道 ⇒ 拒绝）；
 *   - `id` 是字符串且匹配 `^tab-[0-9a-f]{16}$`（安全边界）；
 *   - `title` 是字符串、不含 CR/LF、**已经 trim**（`raw === raw.trim()`）、长度 1..80；
 *   - `kind` 落在两值白名单；
 *   - `createdAt` 是整数、非负；
 *   - `origin` 字段**存在且逐字** `'tablet'`（只是 truthy 或 `'tablet '` 都不算）；
 *   - `messageCount` 逐字 `0`（字符串 `'0'` 也不算）；`sha256` 逐字 `''`。
 *
 * 永不抛：坏 JSON / 坏形状一律 `null`，这样一条坏文件只影响它自己。
 */
export function parseDeclaration(text: string): ChatDeclaration | null {
  const record = parseRecord(text)
  if (record === null) return null

  const keys = Object.keys(record)
  if (keys.length !== DECLARATION_KEYS.length) return null
  for (const key of DECLARATION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return null
  }

  const id = record.id
  if (typeof id !== 'string' || !isDeclarationId(id)) return null

  const title = record.title
  if (typeof title !== 'string') return null
  if (title.includes('\n') || title.includes('\r')) return null
  if (title !== title.trim()) return null
  if (title.length === 0 || title.length > MAX_TITLE_LENGTH) return null

  const kind = record.kind
  if (!isDeclarationKind(kind)) return null

  const createdAt = record.createdAt
  if (!isEpochMillis(createdAt)) return null

  if (record.origin !== 'tablet') return null
  if (record.messageCount !== 0) return null
  if (record.sha256 !== '') return null

  return { id, title, kind, createdAt, origin: 'tablet', messageCount: 0, sha256: '' }
}

/**
 * 构造一条声明的**唯一**一行文本：键序 `id,title,kind,createdAt,origin,messageCount,sha256`，
 * 紧凑 `JSON.stringify`，末尾恰好一个 `\n`。
 *
 * 为什么不在这里读时钟 / 校验：写侧（平板）只负责产出可被 `parseDeclaration` 读回的行，
 * `createdAt` 由调用方给出（纯函数、可重放）。这里对 doc 的字段做**规范化**投影，
 * 以免调用方多塞字段（例如一个 `agentPreset`）把多余键带进共享公开仓库。
 */
export function declarationTextOf(doc: ChatDeclaration): string {
  const line = {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    createdAt: doc.createdAt,
    origin: 'tablet',
    messageCount: 0,
    sha256: '',
  }
  return `${JSON.stringify(line)}\n`
}
