/**
 * mod-app-chat-create：平板「新建云端对话」的**请求 / 应答纯逻辑**（零 SDK import，Node 可直接单测）。
 *
 * 机制（`docs/CHAT-APP.md` §9）：没有服务器、没有手动同步按钮，两台设备共用同一个 Git
 * 仓库，所以**请求和应答各自是一个文件**，两个写者、两个文件、永不互写：
 *
 * ```
 * chat-requests/<requestId>.json       ← 只由平板写（新建 = 新文件；取消 = 原地改写同一个文件）
 * chat-requests/<requestId>.ack.json   ← 只由桌面插件写（write-once，永不重写）
 * ```
 *
 * 本模块只吃字符串 / 数字，不碰 IO，也不 import 任何鸿蒙 SDK：
 * 1. 请求侧：id 生成、标题校验、请求文件正文（键序固定）、取消改写正文；
 * 2. 读侧：请求 / 应答解析（fail-closed，绝不抛）、五种视图与逐字中文 detail、待创建计数与上限拒绝。
 *
 * 三条硬约束：
 * - **字节形状是契约**：键序 `v, requestId, state, title, createdAt, deviceId`（应答是
 *   `v, requestId, state, sessionId, code, message, at`），一行 + LF；顺序由对象字面量固定，
 *   不用 JSON.stringify 的 replacer 之类花活，测试逐字节钉住。
 * - **解析一律 fail-closed**：`v !== 1`、id 形状不对、状态未知、时间不是整数、deviceId 越界……
 *   全部返回 `null`，调用方据此不渲染 / 不写，绝不「猜一个能用的值」。
 * - **请求不能携带任何桌面设置**：没有 preset、没有路径、没有 cwd、没有标题覆盖 —— 契约里没有的
 *   字段即使被写进文件也一概不读（preset 由桌面固定为 `chat`）。
 */

// ---------------------------------------------------------------- 常量（与桌面插件同值）

/** 请求文件目录（共享仓库里唯一新增的目录；平板只在这里写自己的请求文件）。 */
export const CHAT_REQUESTS_DIR: string = 'chat-requests';

/** 请求 / 应答 doc 的协议版本（`v` 字段的唯一合法值）。 */
export const REQUEST_DOC_VERSION: number = 1;

/** 请求 id：`cr-` + 16 位**小写**十六进制（必须等于文件名 basename）。 */
export const REQUEST_ID_PATTERN: RegExp = /^cr-[0-9a-f]{16}$/;

/** 有效期（24 h）：`now - createdAt >= REQUEST_TTL_MS` ⇒ 过期，绝不再创建会话。 */
export const REQUEST_TTL_MS: number = 86400000;

/** 同时在途的待创建请求上限（第 6 条被拒绝，一个字节都不写）。 */
export const MAX_PENDING_REQUESTS: number = 5;

/** 标题长度上限（trim 后按字符计）。 */
export const MAX_REQUEST_TITLE_LENGTH: number = 80;

/** 请求文件后缀。 */
const REQUEST_FILE_SUFFIX: string = '.json';

/** 应答文件后缀（**不是**请求文件；平板永不写它）。 */
const ACK_FILE_SUFFIX: string = '.ack.json';

/** deviceId 只校验长度（不透明短标识，不猜格式）。 */
const DEVICE_ID_MAX_LENGTH: number = 32;

/** 应答里 `message` 的长度上限（固定中文句子，留足余量但不接受整段文本）。 */
const ACK_MESSAGE_MAX_LENGTH: number = 200;

/** 应答里 `sessionId` 的长度上限（DSH 会话 id，不透明；只挡异常长文本）。 */
const ACK_SESSION_ID_MAX_LENGTH: number = 200;

/** `created` 的两种 code：空串（标题也设好了）/ 标题未设置（会话已创建，不算失败）。 */
const ACK_CREATED_CODE: string = '';
const ACK_TITLE_NOT_APPLIED_CODE: string = 'E_TITLE_NOT_APPLIED';

/** `failed` 的三种 code（封闭集合：多一个都算格式不合法）。 */
const ACK_FAILED_CODES: string[] = ['E_REQUEST_INVALID', 'E_SESSION_CREATE_FAILED', 'E_HOST_UNAVAILABLE'];

/** `expired` 的唯一 code。 */
const ACK_EXPIRED_CODE: string = 'E_REQUEST_EXPIRED';

// ---------------------------------------------------------------- 逐字中文文案（唯一来源）

/** 待创建：还没被电脑处理，列表里也不会出现。 */
export const DETAIL_PENDING: string = '已请求，等电脑处理；处理前不会出现在会话列表';
/** 已创建：会话在下一次同步后出现在列表。 */
export const DETAIL_CREATED: string = '电脑已创建；会话会随下次同步出现在列表';
/** 失败：固定前缀 + 电脑给的中文原因（原因缺失时用 `INVALID_REQUEST_DETAIL`）。 */
export const DETAIL_FAILED_PREFIX: string = '电脑未能创建：';
/**
 * 已过期：超过 24 h 未收到回执（插件没写 ack 时平板自己也这么渲染）。
 *
 * 旧句是「…没有创建会话」，那是**平板证不了**的断言：回执可能已提交但还没推送
 * （`packages/dsh-dots/src/sync/cycle.ts` 的「已提交未推送」分支），会话其实已经存在；
 * 两端时钟不同步时，平板也可能在电脑仍会创建的那一刻先判过期。所以只陈述本机能证明的事实：
 * 「24 小时内没有收到电脑的处理结果」（评审 P1-5）。
 */
export const DETAIL_EXPIRED: string = '已过期：24 小时内没有收到电脑的处理结果，可能没有创建会话';
/**
 * 已取消：本机把请求改写成 cancelled。
 *
 * 旧句「没有创建会话」同样证不了：电脑可能已经读完这条请求、正在建会话（ack 还没落盘），
 * 之后它仍会写回 `created` 并覆盖这一行。本机只能保证「我撤回了请求」（评审 P1-3）。
 */
export const DETAIL_CANCELLED: string = '已请求取消；电脑若已开始处理，会话仍可能被创建';
/** 待创建达到上限时的拒绝语（第 6 条不写盘）。 */
export const REFUSE_PENDING_CAP: string = '最多只能同时有 5 条待创建请求，请先取消或等电脑处理';
/** 标题为空。 */
export const TITLE_EMPTY: string = '请先填写会话标题';
/** 标题超长。 */
export const TITLE_TOO_LONG: string = '标题最多 80 个字';
/** 请求格式不合法（插件拒绝的原因；`failed` 且电脑没给原因时的兜底 detail）。 */
export const INVALID_REQUEST_DETAIL: string = '请求格式不合法，未创建会话';

// ---------------------------------------------------------------- 类型

/** 请求文件里的 `state`（平板可写）：待处理 / 已取消。 */
export type ChatRequestState = 'pending' | 'cancelled';

/** 应答文件里的 `state`（插件可写）：已创建 / 失败 / 过期。 */
export type ChatAckState = 'created' | 'failed' | 'expired';

/** 渲染视图：ack 胜过请求自己的 state，无 ack 时 TTL 决定 pending / expired。 */
export type ChatRequestView = 'pending' | 'created' | 'failed' | 'expired' | 'cancelled';

/** 请求文件正文（`chat-requests/<requestId>.json`，一行 LF 结尾）。 */
export interface ChatRequestDoc {
  v: number;
  requestId: string;
  state: ChatRequestState;
  title: string;
  createdAt: number;
  deviceId: string;
}

/** 应答文件正文（`chat-requests/<requestId>.ack.json`，write-once）。 */
export interface ChatAckDoc {
  v: number;
  requestId: string;
  state: ChatAckState;
  sessionId: string;
  code: string;
  message: string;
  at: number;
}

/** 列表行 / 面板行要的全部事实（视图与 detail 由本模块算好，页面只渲染）。 */
export interface ChatRequestEntry {
  requestId: string;
  title: string;
  createdAt: number;
  deviceId: string;
  view: ChatRequestView;
  detail: string;
  /** 只有 `view === 'created'` 才有值（打开会话用），其余一律空串。 */
  sessionId: string;
}

/** 视图常量（避免全仓散落字符串字面量）。 */
export const VIEW_PENDING: ChatRequestView = 'pending';
export const VIEW_CREATED: ChatRequestView = 'created';
export const VIEW_FAILED: ChatRequestView = 'failed';
export const VIEW_EXPIRED: ChatRequestView = 'expired';
export const VIEW_CANCELLED: ChatRequestView = 'cancelled';

/** 解析前的原始行形状（只声明本模块读的键；请求 / 应答共用，字段都可选）。 */
interface RawChatDoc {
  v?: number;
  requestId?: string;
  state?: string;
  title?: string;
  createdAt?: number;
  deviceId?: string;
  sessionId?: string;
  code?: string;
  message?: string;
  at?: number;
}

// ---------------------------------------------------------------- 内部：形状校验

/** 整数毫秒（有限、整数、非负）：epoch 时间戳的唯一合法形状。 */
function isEpochMs(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
}

/** deviceId：1..32 字符、无首尾空白、无换行（不透明，不猜格式）。 */
function isDeviceId(value: string): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  if (value.length === 0 || value.length > DEVICE_ID_MAX_LENGTH) {
    return false;
  }
  if (value.trim() !== value) {
    return false;
  }
  return value.indexOf('\n') < 0 && value.indexOf('\r') < 0;
}

/**
 * 标题单行化：先去掉 `\r` / `\n`（写入侧不允许换行），再 trim。
 * 去而不是换成空格：契约写的是 "strips `\r`/`\n`"，测试逐字钉住这个行为。
 */
function singleLineTitle(title: string): string {
  const text: string = typeof title === 'string' ? title : '';
  return text.replace(/\r/g, '').replace(/\n/g, '').trim();
}

/** 请求状态（只认两个字面量；未知值返回 null，不回落）。 */
function requestStateOf(value: string): ChatRequestState | null {
  if (value === 'pending' || value === 'cancelled') {
    return value;
  }
  return null;
}

/** 应答状态（只认两个字面量；未知值返回 null，不回落）。 */
function ackStateOf(value: string): ChatAckState | null {
  if (value === 'created' || value === 'failed' || value === 'expired') {
    return value;
  }
  return null;
}

/** 一行 JSON 对象（不是对象 / 数组 / 坏 JSON → null；绝不抛）。 */
function parseRawDoc(text: string): RawChatDoc | null {
  if (typeof text !== 'string' || text.length === 0) {
    return null;
  }
  let raw: RawChatDoc | null = null;
  try {
    raw = JSON.parse(text) as RawChatDoc | null;
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw;
}

/** 当前时刻是否已过有效期（非有限时钟不判过期：显示层不因坏时钟谎报失败）。 */
function isExpiredAt(createdAt: number, nowMs: number): boolean {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    return false;
  }
  return nowMs - createdAt >= REQUEST_TTL_MS;
}

// ---------------------------------------------------------------- 请求：id / 文件名 / 路径

/** 请求 id 是否合法（`cr-` + 16 位小写十六进制；大小写不放宽）。 */
export function isChatRequestId(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return REQUEST_ID_PATTERN.test(value);
}

/**
 * 是否是**请求文件名**（`<合法 id>.json`），且不是应答文件。
 *
 * `cr-….ack.json` 去掉 `.json` 后是 `cr-….ack`，天然不匹配 id 正则；这里仍显式挡一次，
 * 让「应答文件绝不被当成请求」成为可读的规则而不是正则的副作用。
 */
export function isChatRequestFileName(name: unknown): boolean {
  if (typeof name !== 'string' || name.length === 0) {
    return false;
  }
  if (!name.endsWith(REQUEST_FILE_SUFFIX)) {
    return false;
  }
  if (name.endsWith(ACK_FILE_SUFFIX)) {
    return false;
  }
  const base: string = name.slice(0, name.length - REQUEST_FILE_SUFFIX.length);
  return isChatRequestId(base);
}

/** 请求文件路径；id 不合法返回空串（调用方据此早退，绝不拼一个坏路径）。 */
export function requestPathOf(id: string): string {
  if (!isChatRequestId(id)) {
    return '';
  }
  return `${CHAT_REQUESTS_DIR}/${id}${REQUEST_FILE_SUFFIX}`;
}

/** 应答文件路径；id 不合法返回空串。 */
export function ackPathOf(id: string): string {
  if (!isChatRequestId(id)) {
    return '';
  }
  return `${CHAT_REQUESTS_DIR}/${id}${ACK_FILE_SUFFIX}`;
}

/**
 * 该路径是否属于平板可提交的请求文件：`chat-requests/<cr-id>.json`，**恰好两段**。
 *
 * 按**原始字符串**逐字判定（不先归一化）：归一化会把 `chat-requests//cr-….json`、
 * `chat-requests/./cr-….json` 折成合法形状，而这两种别名都不该被当成可上传路径 ——
 * 与 `chats/index.jsonl` 的窄例外同口径（字面量相等，不是前缀放宽）。
 *
 * 拒绝表（测试逐条钉住）：
 * | 输入 | 结果 | 原因 |
 * | --- | --- | --- |
 * | `chat-requests/` | 拒 | 裸目录 |
 * | `chat-requests` | 拒 | 裸目录 |
 * | `chat-requests/<id>.json/` | 拒 | 当成目录 / 多一段 |
 * | `chat-requests/<id>.ack.json` | 拒 | 那是插件的文件（一写者一文件） |
 * | `chat-requests/<id>/x` | 拒 | 子目录 |
 * | `chat-requests/CR-<HEX>.json` | 拒 | 只认小写十六进制 |
 * | 15 / 17 位十六进制 | 拒 | id 长度固定 |
 * | `chat-requests/../x` | 拒 | 目录穿越 |
 * | `chat-requests//cr-….json` | 拒 | 空段别名（归一化后才会变合法，故按原始串判） |
 * | `/chat-requests/cr-….json` | 拒 | 绝对路径 |
 * | `C:\…\chat-requests\cr-….json` | 拒 | 盘符 / 反斜杠 |
 */
export function isChatRequestUploadPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  const prefix: string = `${CHAT_REQUESTS_DIR}/`;
  if (path.indexOf(prefix) !== 0) {
    return false;
  }
  const rest: string = path.slice(prefix.length);
  // 只允许「一段文件名」：任何额外的 `/`（子目录 / 尾斜杠 / 空段）、`\`、`..` 都意味着多段。
  if (rest.indexOf('/') >= 0 || rest.indexOf('\\') >= 0 || rest.indexOf('..') >= 0) {
    return false;
  }
  return isChatRequestFileName(rest);
}

/**
 * 16 位十六进制 → 请求 id（`cr-` + 小写形式）；输入不是 16 位十六进制时返回空串。
 *
 * 大小写都接受但统一转小写：id 的形状（以及文件名）只允许小写，生成侧不必要求调用方先归一。
 */
export function newChatRequestId(hex16: string): string {
  if (typeof hex16 !== 'string') {
    return '';
  }
  const text: string = hex16.trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(text)) {
    return '';
  }
  return `cr-${text}`;
}

// ---------------------------------------------------------------- 请求：写入

/**
 * 标题问题（`''` = 可以写）：trim 后为空 ⇒ 空标题句；trim 后超过 80 字 ⇒ 超长句。
 *
 * 只做这两条：换行由写入侧剥离（`buildRequestText`），这里不额外发明第三种文案。
 */
export function titleProblem(title: string): string {
  const text: string = typeof title === 'string' ? title : '';
  const trimmed: string = text.trim();
  if (trimmed.length === 0) {
    return TITLE_EMPTY;
  }
  if (trimmed.length > MAX_REQUEST_TITLE_LENGTH) {
    return TITLE_TOO_LONG;
  }
  return '';
}

/**
 * 请求文件正文：一行 + `\n`，键序固定 `v, requestId, state, title, createdAt, deviceId`。
 *
 * 任一输入不合法（id / 标题 / deviceId / 时间戳）返回空串 —— 调用方必须据此**失败关闭**，
 * 不写半个文件（宁可报「请求没有写成功」，也不写一个电脑会拒收的请求）。
 */
export function buildRequestText(id: string, title: string, deviceId: string, createdAtMs: number): string {
  if (!isChatRequestId(id)) {
    return '';
  }
  if (!isDeviceId(deviceId)) {
    return '';
  }
  if (!isEpochMs(createdAtMs)) {
    return '';
  }
  const safeTitle: string = singleLineTitle(title);
  if (titleProblem(safeTitle) !== '') {
    return '';
  }
  const doc: ChatRequestDoc = {
    v: REQUEST_DOC_VERSION,
    requestId: id,
    state: 'pending',
    title: safeTitle,
    createdAt: createdAtMs,
    deviceId: deviceId
  };
  return `${JSON.stringify(doc)}\n`;
}

/**
 * 取消改写正文：**只翻 state**，其余字段逐字不变（同一个文件原地重写，不新增文件）。
 *
 * `deviceId` 必须是请求自己的 deviceId：本机只能撤回**自己写的**请求，别把另一台设备的请求
 * 改写成取消（那会让那台设备的界面凭空空转）。任一校验不过返回空串，调用方失败关闭。
 */
export function buildCancelledText(doc: ChatRequestDoc, deviceId: string): string {
  if (doc === null || doc === undefined) {
    return '';
  }
  if (!isChatRequestId(doc.requestId)) {
    return '';
  }
  if (doc.state !== 'pending' && doc.state !== 'cancelled') {
    return '';
  }
  if (!isDeviceId(deviceId) || doc.deviceId !== deviceId) {
    return '';
  }
  if (!isEpochMs(doc.createdAt)) {
    return '';
  }
  const title: string = typeof doc.title === 'string' ? doc.title : '';
  // 标题原样写回（不 trim、不单行化）：取消不允许顺手改内容，只允许改 state。
  if (title.indexOf('\n') >= 0 || title.indexOf('\r') >= 0 || titleProblem(title) !== '') {
    return '';
  }
  const cancelled: ChatRequestDoc = {
    v: REQUEST_DOC_VERSION,
    requestId: doc.requestId,
    state: 'cancelled',
    title: title,
    createdAt: doc.createdAt,
    deviceId: doc.deviceId
  };
  return `${JSON.stringify(cancelled)}\n`;
}

// ---------------------------------------------------------------- 读侧：解析

/**
 * 解析请求文件（fail-closed，绝不抛）。
 *
 * 接受规则 = 契约 §1：`v === 1`、id 形状、`state ∈ {pending, cancelled}`、标题单行且 trim 后
 * 1..80 字、`createdAt` 整数毫秒、`deviceId` 1..32 字符。任何一条不满足 ⇒ `null`。
 */
export function parseRequest(text: string): ChatRequestDoc | null {
  const raw: RawChatDoc | null = parseRawDoc(text);
  if (raw === null) {
    return null;
  }
  if (raw.v !== REQUEST_DOC_VERSION) {
    return null;
  }
  if (!isChatRequestId(raw.requestId)) {
    return null;
  }
  const state: ChatRequestState | null = requestStateOf(typeof raw.state === 'string' ? raw.state : '');
  if (state === null) {
    return null;
  }
  const title: string = typeof raw.title === 'string' ? raw.title : '';
  if (title.indexOf('\n') >= 0 || title.indexOf('\r') >= 0) {
    return null;
  }
  const trimmedTitle: string = title.trim();
  if (titleProblem(trimmedTitle) !== '') {
    return null;
  }
  const createdAt: number = typeof raw.createdAt === 'number' ? raw.createdAt : -1;
  if (!isEpochMs(createdAt)) {
    return null;
  }
  const deviceId: string = typeof raw.deviceId === 'string' ? raw.deviceId : '';
  if (!isDeviceId(deviceId)) {
    return null;
  }
  return {
    v: REQUEST_DOC_VERSION,
    requestId: typeof raw.requestId === 'string' ? raw.requestId : '',
    state: state,
    title: trimmedTitle,
    createdAt: createdAt,
    deviceId: deviceId
  };
}

/**
 * 解析应答文件（fail-closed，绝不抛）。
 *
 * 接受规则 = 契约 §2：`v === 1`、id 形状、`state ∈ {created, failed, expired}`、整数 `at`，
 * 以及状态与 `sessionId` / `code` 的固定搭配：
 * - `created`：`sessionId` 非空，`code` 为空串或 `E_TITLE_NOT_APPLIED`；
 * - `failed`：`sessionId` 空串，`code ∈ {E_REQUEST_INVALID, E_SESSION_CREATE_FAILED, E_HOST_UNAVAILABLE}`；
 * - `expired`：`sessionId` 空串，`code === E_REQUEST_EXPIRED`。
 *
 * `message` 允许空串（渲染侧会回落 `INVALID_REQUEST_DETAIL`），但拒绝换行与超长文本。
 */
export function parseAck(text: string): ChatAckDoc | null {
  const raw: RawChatDoc | null = parseRawDoc(text);
  if (raw === null) {
    return null;
  }
  if (raw.v !== REQUEST_DOC_VERSION) {
    return null;
  }
  if (!isChatRequestId(raw.requestId)) {
    return null;
  }
  const state: ChatAckState | null = ackStateOf(typeof raw.state === 'string' ? raw.state : '');
  if (state === null) {
    return null;
  }
  const sessionId: string = typeof raw.sessionId === 'string' ? raw.sessionId : '';
  const code: string = typeof raw.code === 'string' ? raw.code : '';
  const message: string = typeof raw.message === 'string' ? raw.message : '';
  if (sessionId.length > ACK_SESSION_ID_MAX_LENGTH) {
    return null;
  }
  if (sessionId.indexOf('\n') >= 0 || sessionId.indexOf('\r') >= 0) {
    return null;
  }
  if (message.length > ACK_MESSAGE_MAX_LENGTH) {
    return null;
  }
  if (message.indexOf('\n') >= 0 || message.indexOf('\r') >= 0) {
    return null;
  }
  const at: number = typeof raw.at === 'number' ? raw.at : -1;
  if (!isEpochMs(at)) {
    return null;
  }
  if (state === 'created') {
    if (sessionId.length === 0) {
      return null;
    }
    if (code !== ACK_CREATED_CODE && code !== ACK_TITLE_NOT_APPLIED_CODE) {
      return null;
    }
  } else if (state === 'failed') {
    if (sessionId.length !== 0 || ACK_FAILED_CODES.indexOf(code) < 0) {
      return null;
    }
  } else {
    if (sessionId.length !== 0 || code !== ACK_EXPIRED_CODE) {
      return null;
    }
  }
  return {
    v: REQUEST_DOC_VERSION,
    requestId: typeof raw.requestId === 'string' ? raw.requestId : '',
    state: state,
    sessionId: sessionId,
    code: code,
    message: message,
    at: at
  };
}

// ---------------------------------------------------------------- 读侧：视图

/**
 * 请求 → 视图 + 逐字 detail。判定优先级（契约 §3）：
 * 1. **ack 胜过**请求自己的 state：`created` / `failed` / `expired`；
 * 2. 无 ack（或 ack 属于另一个 id）时，请求 `cancelled` ⇒ 已取消；
 * 3. 否则 `now - createdAt >= 24h` ⇒ 已过期（平板自己的诚实判定：插件也永不迟到创建它）；
 * 4. 其余 ⇒ 待创建。
 *
 * `request === null` 时返回 `{pending, detail: ''}`：这不是渲染失败，而是**调用方的输入本来
 * 就没有 doc**（文件读不到 / 解析失败）。那一步的措辞（例如「请求格式不合法」）属于调用方，
 * 因为只有它知道「文件存在但坏」还是「文件根本不存在」；本函数不编第六种视图，也不把
 * 「没有 doc」说成「电脑没能创建」——后者只能由电脑的 ack 证明。
 */
export function viewOf(
  request: ChatRequestDoc | null,
  ack: ChatAckDoc | null,
  nowMs: number
): { view: ChatRequestView; detail: string } {
  const doc: ChatRequestDoc | null = request ? request : null;
  if (doc === null) {
    return { view: VIEW_PENDING, detail: '' };
  }
  const ackDoc: ChatAckDoc | null = ack ? ack : null;
  // ack 必须属于同一个 requestId：错配的应答不能左右这一条的渲染（否则一个坏文件名就能
  // 把别的请求显示成「已创建」）。
  if (ackDoc !== null && ackDoc.requestId === doc.requestId) {
    if (ackDoc.state === 'created') {
      return { view: VIEW_CREATED, detail: DETAIL_CREATED };
    }
    if (ackDoc.state === 'failed') {
      const reason: string = ackDoc.message.length > 0 ? ackDoc.message : INVALID_REQUEST_DETAIL;
      return { view: VIEW_FAILED, detail: DETAIL_FAILED_PREFIX + reason };
    }
    return { view: VIEW_EXPIRED, detail: DETAIL_EXPIRED };
  }
  if (doc.state === 'cancelled') {
    return { view: VIEW_CANCELLED, detail: DETAIL_CANCELLED };
  }
  if (isExpiredAt(doc.createdAt, nowMs)) {
    return { view: VIEW_EXPIRED, detail: DETAIL_EXPIRED };
  }
  return { view: VIEW_PENDING, detail: DETAIL_PENDING };
}

/** 请求 + 应答 → 列表行（视图 / detail / sessionId 都由 `viewOf` 决定，页面不再自己拼）。 */
export function entryOf(request: ChatRequestDoc, ack: ChatAckDoc | null, nowMs: number): ChatRequestEntry {
  const projection: { view: ChatRequestView; detail: string } = viewOf(request, ack, nowMs);
  let sessionId: string = '';
  const ackDoc: ChatAckDoc | null = ack ? ack : null;
  if (projection.view === VIEW_CREATED && ackDoc !== null && ackDoc.requestId === request.requestId) {
    sessionId = ackDoc.sessionId;
  }
  return {
    requestId: request.requestId,
    title: request.title,
    createdAt: request.createdAt,
    deviceId: request.deviceId,
    view: projection.view,
    detail: projection.detail,
    sessionId: sessionId
  };
}

/** 待创建条数（只数 `view === 'pending'`；其它四种都已有确定结局，不占名额）。 */
export function pendingCount(entries: ChatRequestEntry[]): number {
  const list: ChatRequestEntry[] = Array.isArray(entries) ? entries : [];
  let count: number = 0;
  for (let index = 0; index < list.length; index++) {
    const entry: ChatRequestEntry | null = list[index];
    if (entry === null || entry === undefined) {
      continue;
    }
    if (entry.view === VIEW_PENDING) {
      count += 1;
    }
  }
  return count;
}

/**
 * 新建准入：达到上限返回拒绝语，`''` = 可以新建。
 *
 * 为什么还要 `nowMs`：行是**之前**渲染出来的（页面可能已经停留很久），一条当时待创建、现在
 * 已过 24 h 的请求不会再被电脑创建，也不该继续占名额。所以在同一时钟下重算一次「仍然活着的
 * 待创建」；`entries` 与 `nowMs` 同一时刻时，这就等于 `pendingCount(entries) >= 5`。
 */
export function createRefusal(entries: ChatRequestEntry[], nowMs: number): string {
  const list: ChatRequestEntry[] = Array.isArray(entries) ? entries : [];
  let live: number = 0;
  for (let index = 0; index < list.length; index++) {
    const entry: ChatRequestEntry | null = list[index];
    if (entry === null || entry === undefined) {
      continue;
    }
    if (entry.view !== VIEW_PENDING) {
      continue;
    }
    if (isExpiredAt(entry.createdAt, nowMs)) {
      continue;
    }
    live += 1;
  }
  return live >= MAX_PENDING_REQUESTS ? REFUSE_PENDING_CAP : '';
}
