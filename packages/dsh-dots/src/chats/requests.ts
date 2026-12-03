/**
 * 平板 → 电脑「新建云端对话」的**请求/回执文件模型**（纯函数，零 import）。
 *
 * 事实来源是 `.tmp/b35/CONTRACT.md` §1–§3，本文件只实现其中的形状与判定，不做任何 IO：
 *   - 请求文件 `chat-requests/<requestId>.json`：**只有平板写**（新建 = 新文件，取消 = 改写同一文件）；
 *   - 回执文件 `chat-requests/<requestId>.ack.json`：**只有插件写一次**，存在即终结。
 * 两个文件、两个写者，谁也不重写对方的文件——这条不变量是本机制唯一的安全边界，
 * 所以下面的路径构造一律「先用白名单 id 校验、再拼字面量」，绝不把未受信名字拼进路径。
 *
 * 全部导出都是 fail-closed 且**永不抛**：平板与插件由不同的人按不同的节奏改，
 * 任何一端的坏行都必须变成「跳过 / 拒绝 / 采纳」这种可展示的结论，而不是把同步周期炸掉。
 * 代价是这里的解析比 `JSON.parse` + 类型断言啰嗦：`v` / `state` / 数字都逐字段验，
 * 因为「看起来能跑」的坏 doc 会以 `sessionController.create()` 带进宿主。
 *
 * 这一层刻意不认识 DSH 类型：请求里**没有** preset、cwd、路径或任何桌面设置字段
 * （契约 §1 最后一段），preset 在电脑端固定 `chat`。少一个字段就少一条被伪造的入口。
 */

/** 共享仓库里的请求目录（唯一的合法目录段）。 */
export const CHAT_REQUESTS_DIR = 'chat-requests'

/**
 * 请求 id：`cr-` + 16 个小写十六进制。
 * 大写、15/17 位、缺前缀、前后空白全部算非法：id 同时是文件名与幂等键，
 * 一处宽松就会让同一个请求在两端变成两个 id（或两个 id 撞成一个文件）。
 * 不要加 `g` 标志：带 `g` 的 `test()` 会被 `lastIndex` 影响，第二次调用结果翻转。
 */
export const REQUEST_ID_PATTERN = /^cr-[0-9a-f]{16}$/

/** 请求文件后缀。 */
const REQUEST_FILE_SUFFIX = '.json'
/** 回执文件后缀。注意它**也**以 `.json` 结尾，所以先判 ack 再判请求。 */
const ACK_FILE_SUFFIX = '.ack.json'

/**
 * 回执路径的字面长度上界：`chat-requests/`(14) + `/`(1) + `cr-`+16 位(19) + `.ack.json`(9) = 43。
 * 契约草案里写的是「25 字名字上界」，与 `cr-<16hex>.ack.json`（28 字）自相矛盾；
 * 这里按**真实字面形状**取 43，否则合法回执会被自己拒掉。长度检查只是便宜的短路，
 * 真正的白名单是下面逐段的全等判断。
 */
const ACK_PATH_MAX_LENGTH = CHAT_REQUESTS_DIR.length + 1 + 'cr-'.length + 16 + ACK_FILE_SUFFIX.length

/** 单轮最多检查 5 个请求文件（按 `requestId` 升序）。它是上限，不是「最近 5 条」的挑法。 */
export const MAX_REQUESTS_PER_CYCLE = 5

/** 标题去掉首尾空白后的字符上限（1..80）。平板上限与插件拒绝用的是同一个数。 */
export const MAX_REQUEST_TITLE_LENGTH = 80

/** `deviceId` 去掉首尾空白后的字符上限（1..32，与 `meta.deviceId` 的 32 字同源）。 */
const MAX_DEVICE_ID_LENGTH = 32

/** 请求自身的状态：只有「待处理」与「已取消」，没有成功态——成功只写在 ack 里。 */
export type ChatRequestState = 'pending' | 'cancelled'

/**
 * 本端**会写**的回执状态：只有 `created` / `failed`。写一次，永不改写。
 *
 * b39 起没有「过期」这个拒绝了：请求躺在仓库里，桌面端下一次 pull 就采纳，多久都不算晚
 * （见 `docs/CHAT-DECLARATION.md` §2）。因此 `expired` 被从**写**侧删除。
 */
export type ChatAckState = 'created' | 'failed'

/**
 * **读**侧认得的状态：多一个历史里的 `expired`。
 *
 * 不对称是故意的：平板旧版本与 Git 历史里真的躺着 `state:"expired"` 的 ack 行，
 * 它们是一段**已经发生的历史事实**，仍要能被解析、被渲染（否则平板会把它当成坏行）。
 * 本端从此只写 `created` / `failed`，绝不写 `expired`——ACCEPTED-HISTORY-NOT-WRITABLE。
 */
export type ChatAckStoredState = ChatAckState | 'expired'

/** 请求文件的一行（键序即契约顺序）。 */
export interface ChatRequestDoc {
  v: 1
  requestId: string
  state: ChatRequestState
  /** 已 trim；1..80 字。 */
  title: string
  /** epoch 毫秒，整数、非负、有限。 */
  createdAt: number
  deviceId: string
}

/** 回执文件的一行（键序即契约顺序）。 */
export interface ChatAckDoc {
  v: 1
  requestId: string
  /** 读侧认三个值：本端写的 `created` / `failed`，以及历史里遗留的 `expired`。 */
  state: ChatAckStoredState
  /** `created` 时非空；`failed`（以及历史 `expired`）时为空串。 */
  sessionId: string
  /** 空串 = 没有错误码。 */
  code: string
  /** 固定中文句子，绝不带原始异常 / 路径 / token。 */
  message: string
  /** epoch 毫秒，整数、非负、有限。 */
  at: number
}

/** 单个请求文件的处理结论：调用方只按 `action` 分派，不再自己判。 */
export type ChatRequestVerdict =
  | { action: 'skip'; reason: 'cancelled' | 'invalid-name' | 'unreadable' }
  | { action: 'reject'; code: string; message: string }
  | { action: 'create'; doc: ChatRequestDoc }

/** 请求格式不合法（插件侧）。 */
export const REQUEST_INVALID_CODE = 'E_REQUEST_INVALID'
export const REQUEST_INVALID_MESSAGE = '请求格式不合法，未创建会话'
/** 宿主创建会话失败（插件侧）。 */
export const SESSION_CREATE_FAILED_CODE = 'E_SESSION_CREATE_FAILED'
export const SESSION_CREATE_FAILED_MESSAGE = '电脑端创建会话失败，未创建会话'
/** 宿主没有会话创建接口（插件侧）。 */
export const HOST_UNAVAILABLE_CODE = 'E_HOST_UNAVAILABLE'
export const HOST_UNAVAILABLE_MESSAGE = '电脑端没有可用的会话创建接口，未创建会话'
/** 会话已建好但标题没设上：仍是 `created`，只是带一条说明。 */
export const TITLE_NOT_APPLIED_CODE = 'E_TITLE_NOT_APPLIED'
export const TITLE_NOT_APPLIED_MESSAGE = '会话已创建，标题未设置'
/*
 * 下面四对是「创建失败」的可解释原因（缺陷 D-2）。宿主 `RemoteError.code` 是稳定机器码，
 * 本仓库只把它翻成**自己冻结的**码与句子：原始错误文本、路径、token 一律不进 ack
 * （ack 落在共享公开仓库里，还会永久留在 Git 历史里）。
 * 只有本项目调用路径上**真的可达**的三个宿主码才配一条原因，其余一律落到 `E_SESSION_CREATE_FAILED`。
 */
/** 宿主没有注册 `chat` 这个 agent preset（`agent-preset/not-found`）。 */
export const SESSION_PRESET_UNKNOWN_CODE = 'E_SESSION_PRESET_UNKNOWN'
export const SESSION_PRESET_UNKNOWN_MESSAGE = '电脑端没有 chat 会话模式，未创建会话'
/** `chat` preset 已注册但挂载 / 装载失败（`agent-preset/invalid`）。 */
export const SESSION_PRESET_INVALID_CODE = 'E_SESSION_PRESET_INVALID'
export const SESSION_PRESET_INVALID_MESSAGE = '电脑端的 chat 会话模式加载失败，未创建会话'
/** 宿主把内部错误包成了 `gateway/internal`（`rejectCreation()` 走这条）。 */
export const SESSION_HOST_INTERNAL_CODE = 'E_SESSION_HOST_INTERNAL'
export const SESSION_HOST_INTERNAL_MESSAGE = '电脑端内部错误，未创建会话'
/** `create` 解析了，但 `sessionId` 不是非空字符串（空串 / 缺字段 / 非对象 / 非字符串）。 */
export const SESSION_ID_UNUSABLE_CODE = 'E_SESSION_ID_UNUSABLE'
export const SESSION_ID_UNUSABLE_MESSAGE = '电脑端没有返回可用的会话 id，未创建会话'

/* -------------------------------------------------------------------------- */
/* 创建失败的因果：封闭原因集合 + 唯一一张「原因 → 冻结码/句子」表                */
/* -------------------------------------------------------------------------- */

/**
 * 建会话失败的**封闭**原因集合。
 * `failed` 是兜底：一切认不出的抛错（含没有 `code`、`code` 不是字符串、白名单外的码）。
 */
export type SessionCreateCause = 'preset-unknown' | 'preset-invalid' | 'host-internal' | 'id-unusable' | 'failed'

/** 一条失败回执的两个文本字段：`code` 与 `message` 永远成对取自同一张表。 */
export interface SessionCreateAckFields {
  code: string
  message: string
}

/**
 * 唯一一张表：原因 → 回执字段。
 *
 * 写 ack 的地方只能经 `ackFieldsOfCause()` 读它，**不许**自己拼码或句子——
 * 这是「共享公开仓库里只可能出现冻结文本」这条硬约束的实现位置。
 * 表里只放本项目调用路径上可达的原因；`session/conflict`、`agent-preset/conflict`、
 * `session/agent-busy`、`workspace/not-found` 在这条路径上不可达（我们不传
 * `sessionId` / `workspaceId`），因此**不**给它们发明码。
 */
const CAUSE_ACK_FIELDS: Record<SessionCreateCause, SessionCreateAckFields> = {
  'preset-unknown': { code: SESSION_PRESET_UNKNOWN_CODE, message: SESSION_PRESET_UNKNOWN_MESSAGE },
  'preset-invalid': { code: SESSION_PRESET_INVALID_CODE, message: SESSION_PRESET_INVALID_MESSAGE },
  'host-internal': { code: SESSION_HOST_INTERNAL_CODE, message: SESSION_HOST_INTERNAL_MESSAGE },
  'id-unusable': { code: SESSION_ID_UNUSABLE_CODE, message: SESSION_ID_UNUSABLE_MESSAGE },
  failed: { code: SESSION_CREATE_FAILED_CODE, message: SESSION_CREATE_FAILED_MESSAGE },
}

/**
 * 纯分类器：只读 `error.code` 这一个字段（先 `typeof === 'string'`，再白名单**全等**），
 * 绝不读 `message` / `stack` / 任何其他字段——原始错误文本因此没有任何进入 ack 的通道。
 *
 * 白名单外的码、没有 `code`、`code` 不是字符串、甚至抛出的根本不是对象，一律 `failed`：
 * 猜错的码比兜底句更糟（平板会照着一条错原因去修一个不存在的问题）。
 */
export function causeOfHostError(error: unknown): SessionCreateCause {
  const code = (error as { code?: unknown } | null | undefined)?.code
  if (typeof code !== 'string') return 'failed'
  if (code === 'agent-preset/not-found') return 'preset-unknown'
  if (code === 'agent-preset/invalid') return 'preset-invalid'
  if (code === 'gateway/internal') return 'host-internal'
  return 'failed'
}

/**
 * `create` 解析了但 `sessionId` 不是非空字符串。
 * 单列成函数，是为了让「码从表里来」这条规则连一个分支都不用例外。
 */
export function causeOfUnusableSessionId(): SessionCreateCause {
  return 'id-unusable'
}

/**
 * 原因 → 冻结的 ack 字段（返回新对象，调用方改不动这张表）。
 * 未知原因（越界调用 / 运行时坏值）fail-closed 到 `E_SESSION_CREATE_FAILED`：
 * 宁可写兜底句，也绝不返回空码或把任何未知文本写进仓库。
 */
export function ackFieldsOfCause(cause: SessionCreateCause): SessionCreateAckFields {
  const known: SessionCreateCause = Object.prototype.hasOwnProperty.call(CAUSE_ACK_FIELDS, cause)
    ? cause
    : 'failed'
  const fields = CAUSE_ACK_FIELDS[known]
  return { code: fields.code, message: fields.message }
}

/* -------------------------------------------------------------------------- */
/* id / 文件名 / 路径：白名单先行，再拼字面量                                     */
/* -------------------------------------------------------------------------- */

/** 是否合法请求 id（非字符串一律 false，不用模板串偷偷 `String()`）。 */
export function isChatRequestId(value: unknown): boolean {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value)
}

/**
 * 是否请求文件名（**不含目录**、不含 `.ack.json`）。
 *
 * 只做「去掉后缀后 id 是否合法」这一件事：这样 `..`、子目录、绝对路径、反斜杠
 * 都因为 id 不合法被挡在外面，调用方不需要再自己剥 basename（剥错了反而会放过 `../x`）。
 */
export function isChatRequestFileName(name: unknown): boolean {
  if (typeof name !== 'string') return false
  if (!name.endsWith(REQUEST_FILE_SUFFIX)) return false
  if (name.endsWith(ACK_FILE_SUFFIX)) return false
  return isChatRequestId(name.slice(0, -REQUEST_FILE_SUFFIX.length))
}

/** 请求文件的仓库相对 POSIX 路径；id 非法时返回空串（绝不拼未受信输入）。 */
export function requestPathOf(id: string): string {
  if (!isChatRequestId(id)) return ''
  return `${CHAT_REQUESTS_DIR}/${id}${REQUEST_FILE_SUFFIX}`
}

/** 回执文件的仓库相对 POSIX 路径；id 非法时返回空串（同上）。 */
export function ackPathOf(id: string): string {
  if (!isChatRequestId(id)) return ''
  return `${CHAT_REQUESTS_DIR}/${id}${ACK_FILE_SUFFIX}`
}

/**
 * 是否「唯一允许的回执路径」：字面 `chat-requests/cr-<16 小写十六进制>.ack.json`。
 *
 * 这是提交白名单（另一条 lane 用它决定哪些路径可以进 git），所以它比 path 构造更严格：
 * 反斜杠、盘符、前导 `/`、空段 / `.` / `..`、大写十六进制、别的目录、`.json` 但无 `.ack`
 * 一律 false。任何一条漏掉，就等于让一条可被平板侧影响的名字进入提交路径。
 */
export function isConfinedChatAckPath(path: string): boolean {
  if (typeof path !== 'string' || path === '') return false
  if (path.length > ACK_PATH_MAX_LENGTH) return false
  if (path.includes('\\')) return false
  if (path.startsWith('/')) return false
  // `C:` / `c:` 这类盘符前缀在 POSIX 相对路径里非法，先挡掉再看段数。
  if (/^[A-Za-z]:/.test(path)) return false
  const segments = path.split('/')
  if (segments.length !== 2) return false
  const dir = segments[0]!
  const name = segments[1]!
  if (dir !== CHAT_REQUESTS_DIR) return false
  if (name === '' || name === '.' || name === '..') return false
  if (!name.endsWith(ACK_FILE_SUFFIX)) return false
  return isChatRequestId(name.slice(0, -ACK_FILE_SUFFIX.length))
}

/* -------------------------------------------------------------------------- */
/* 解析：一层一层验，坏行只变成 null                                             */
/* -------------------------------------------------------------------------- */

/**
 * `JSON.parse` + 形状闸门：非字符串、空白、坏 JSON、非对象（含数组、`null`）都返回 null。
 * 未知多余键保持原样留在 record 里，由各字段自己挑——解析函数只投影白名单字段。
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
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

/** epoch 毫秒：必须是整数、非负；小数 / 负数 / NaN / Infinity / 字符串都不是时间。 */
function isEpochMillis(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/**
 * 解析一行请求；不合法返回 null（调用方据此写 `E_REQUEST_INVALID` 回执）。
 *
 * 这里**不**校验 `requestId` 与文件名是否相等：那件事需要文件系统事实，属于调用方；
 * 本函数只保证 doc 自身自洽（形状 + 取值域 + 长度域），便于单独做对抗性单测。
 */
export function parseChatRequest(text: string): ChatRequestDoc | null {
  const record = parseRecord(text)
  if (record === null) return null
  if (record.v !== 1) return null

  // 先用 `typeof` 把类型收窄成 string，再走白名单正则：`isChatRequestId` 的签名是
  // 纯 boolean（契约冻结），本身不做类型收窄，所以两步不能合并成一次调用。
  const requestId = record.requestId
  if (typeof requestId !== 'string' || !isChatRequestId(requestId)) return null

  const state = record.state
  if (state !== 'pending' && state !== 'cancelled') return null

  const rawTitle = record.title
  if (typeof rawTitle !== 'string') return null
  const title = rawTitle.trim()
  if (title.length === 0 || title.length > MAX_REQUEST_TITLE_LENGTH) return null

  const createdAt = record.createdAt
  if (!isEpochMillis(createdAt)) return null

  const rawDeviceId = record.deviceId
  if (typeof rawDeviceId !== 'string') return null
  // deviceId 是**不透明**标识：只按 trim 后的长度判合法性，但原样保留，
  // 绝不 trim 后写进 doc（否则同一台平板可能被折成两个 id，取消请求就找不回自己那条）。
  const deviceIdLength = rawDeviceId.trim().length
  if (deviceIdLength < 1 || deviceIdLength > MAX_DEVICE_ID_LENGTH) return null

  return { v: 1, requestId, state, title, createdAt, deviceId: rawDeviceId }
}

/** 解析一行回执；不合法返回 null（调用方按「没有 ack」处理，绝不当成成功）。 */
export function parseChatAck(text: string): ChatAckDoc | null {
  const record = parseRecord(text)
  if (record === null) return null
  if (record.v !== 1) return null

  const requestId = record.requestId
  if (typeof requestId !== 'string' || !isChatRequestId(requestId)) return null

  // 读侧仍收历史里的 `expired`（旧平板 / Git 历史里真有这一行），写侧永远不再产出它。
  // 收窄这里会把一条**已经发生**的回执变成坏行，平板就只能显示"读不懂"。
  const state = record.state
  if (state !== 'created' && state !== 'failed' && state !== 'expired') return null

  // 三个文本字段都只要求是字符串（可以是空串）：跨字段的「created 必须带 sessionId」
  // 属于写 side 的责任，读 side 不做语义推导，否则一条写坏的行会被误读成成功。
  const sessionId = record.sessionId
  if (typeof sessionId !== 'string') return null
  const code = record.code
  if (typeof code !== 'string') return null
  const message = record.message
  if (typeof message !== 'string') return null

  const at = record.at
  if (!isEpochMillis(at)) return null

  return { v: 1, requestId, state, sessionId, code, message, at }
}

/* -------------------------------------------------------------------------- */
/* 回执行：写 side 只有这一个构造入口                                           */
/* -------------------------------------------------------------------------- */

/**
 * 构造回执的**唯一**一行的文本：键序 `v,requestId,state,sessionId,code,message,at`，
 * 紧凑 `JSON.stringify`，末尾恰好一个 `\n`（与 `chats/index.jsonl` 同款行约定）。
 *
 * 为什么要定死键序：两端都在读同一份文件，键序固定后 `ackTextOf` 的输出可以
 * 逐字节断言（含中文），出现格式漂移时测试会直接红，而不是让平板侧「偶尔解析失败」。
 *
 * 缺省字段落成空串，`at` 必须由调用方给出 `atMs`（不在这里读时钟：纯函数、可重放）。
 * 写侧状态类型里没有 `expired`：本端只写 `created` / `failed`；历史里的 `expired` 行
 * 只能经 `parseChatAck` 读回（`ChatAckStoredState`），这一个入口写不出来。
 * 永不抛：`requestId` 不合法的调用属于调用方 bug，本函数只负责产出可被
 * `parseChatAck` 读回的行；真正的门在 `parseChatAck` 与路径白名单上。
 */
export function ackTextOf(input: {
  requestId: string
  state: ChatAckState
  sessionId?: string
  code?: string
  message?: string
  atMs: number
}): string {
  const line = {
    v: 1,
    requestId: input.requestId,
    state: input.state,
    sessionId: typeof input.sessionId === 'string' ? input.sessionId : '',
    code: typeof input.code === 'string' ? input.code : '',
    message: typeof input.message === 'string' ? input.message : '',
    at: input.atMs,
  }
  return `${JSON.stringify(line)}\n`
}

/* -------------------------------------------------------------------------- */
/* 判定：一个文件 + 一行文本 + 当前时钟 → 唯一结论                              */
/* -------------------------------------------------------------------------- */

/**
 * 纯函数：把「文件名 + 文本」折成一个结论，调用方只按 `action` 分派。
 *
 * 顺序即语义，改顺序就是改行为：
 *   1. 文件名不合法 → `skip invalid-name`（绝不因为一个怪名字去读另一个路径）；
 *   2. 读不到（`text === null`）→ `skip unreadable`：**不写回执**，下一轮重试。
 *      回执是 write-once 的，把一次瞬时读失败（EACCES / 杀毒锁 / 与 pull 撞车）写成
 *      `E_REQUEST_INVALID` 会**永久**杀掉一条合法请求，还会对用户说"格式不合法"——那是假话。
 *      只有"读到了但内容不合法"才是 reject；
 *   3. 解析失败 → `reject`（回执照写，平板由此看到确切原因）；
 *   4. `cancelled` → `skip cancelled`（不写 ack：平板自己知道已取消，写 ack 反而会
 *      在两端产生第二条真相）；
 *   5. 其余 → `create`，doc 已 trim。
 *
 * b39 删掉了第 5 步的 24 小时「沉默即拒绝」：仓库里的一条待处理请求**没有有效期**，
 * 桌面端下一次 pull 就采纳，多旧都算数（`docs/CHAT-DECLARATION.md` §2）。
 * 因此 `nowMs` 仍被接受（调用方与既有测试的形状不变），但**不参与判定**：时间不是同意与否的输入，
 * 时钟坏了（NaN / Infinity）也不再拒绝一条合法请求——否则坏时钟会变成一次拒绝。
 */
export function verdictOf(input: { fileName: string; text: string | null; nowMs: number }): ChatRequestVerdict {
  if (!isChatRequestFileName(input.fileName)) return { action: 'skip', reason: 'invalid-name' }
  if (typeof input.text !== 'string') return { action: 'skip', reason: 'unreadable' }
  const doc = parseChatRequest(input.text)
  if (doc === null) return { action: 'reject', code: REQUEST_INVALID_CODE, message: REQUEST_INVALID_MESSAGE }
  if (doc.state === 'cancelled') return { action: 'skip', reason: 'cancelled' }
  return { action: 'create', doc }
}

/**
 * 只留请求文件、按文件名**字节升序**去重前的稳定排序（输入数组不修改）。
 *
 * 单轮上限 `MAX_REQUESTS_PER_CYCLE` 由调用方截断，这里只给稳定的枚举顺序：
 * 排序不稳定时同一批请求在两轮里的先后会漂移，`MAX_REQUESTS_PER_CYCLE` 就会
 * 让某个请求永远排在截断线外（饿死）。文件名是 ASCII，码元序 = 字节序，
 * 因此普通 `<`/`>` 比较即可，`localeCompare` 会引入本地化差异。
 */
export function sortRequestFileNames(names: string[]): string[] {
  if (!Array.isArray(names)) return []
  return names
    .filter((name) => isChatRequestFileName(name))
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
}
