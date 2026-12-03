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
 * 2. 读侧：请求 / 应答解析（fail-closed，绝不抛）、五种视图与逐字中文 detail、待建条数。
 *
 * b39（`docs/CHAT-DECLARATION.md` §5）：平板写下的是一条**声明**，不是「请求」，所以本模块
 * 里没有 24 h 过期、也没有「最多 5 条」的名额（`REQUEST_TTL_MS` / `MAX_PENDING_REQUESTS` /
 * `REFUSE_PENDING_CAP` / `createRefusal` 已删除）；`expired` 只剩「渲染仓库里已有的历史回执」。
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

import type { ChatAckSource } from './chatAckRead';

// ---------------------------------------------------------------- 常量（与桌面插件同值）

/** 请求文件目录（共享仓库里唯一新增的目录；平板只在这里写自己的请求文件）。 */
export const CHAT_REQUESTS_DIR: string = 'chat-requests';

/** 请求 / 应答 doc 的协议版本（`v` 字段的唯一合法值）。 */
export const REQUEST_DOC_VERSION: number = 1;

/** 请求 id：`cr-` + 16 位**小写**十六进制（必须等于文件名 basename）。 */
export const REQUEST_ID_PATTERN: RegExp = /^cr-[0-9a-f]{16}$/;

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

/**
 * `failed` 的 code **形状**（b39 / D-2：从封闭集合改成形状规则，**不是**放宽成任意字符串）。
 *
 * 旧实现把 `failed` 的 code 钉死成三个值（`E_REQUEST_INVALID` / `E_SESSION_CREATE_FAILED` /
 * `E_HOST_UNAVAILABLE`）。电脑端一旦开始回更具体的原因（`E_SESSION_PRESET_UNKNOWN` 等），
 * 旧平板会把整条 ack 判成「格式不合法」丢掉 —— 界面只会停在「待创建」（24 小时后变成
 * 「已过期」），电脑真正给出的原因永远看不到，比任何措辞都糟。
 * 所以解析只看形状：`E_` + 一个大写字母 + 1..63 个 `[A-Z0-9_]`（总长 4..66）。
 *
 * 仍然拒绝（测试逐条钉住）：空 code、小写（`e_x`）、数字开头（`E_1BAD`）、只有前缀（`E_`）、
 * 超长（70 字符）、含换行的值 —— 这些都不是「新 code」，而是坏数据。
 */
const ACK_FAILED_CODE_PATTERN: RegExp = /^E_[A-Z][A-Z0-9_]{1,63}$/;

/**
 * 已知的 `failed` code（**只用于测试与文档，不参与解析**）。
 *
 * 前三个是旧插件会写的；后四个是 b39 另一条 lane 新增的具体原因。新版本电脑端再写第五个、
 * 第六个 `E_…` 时，旧平板靠形状规则照样能显示 —— 这正是「不要让旧平板把新 ack 变成隐形」。
 * 消息由电脑端给（冻结的单行中文句，≤200 字），平板逐字渲染在 `DETAIL_FAILED_PREFIX` 之后，
 * 所以这里没有逐 code 的文案表。
 */
export const KNOWN_FAILED_CODES: string[] = [
  'E_REQUEST_INVALID',
  'E_SESSION_CREATE_FAILED',
  'E_HOST_UNAVAILABLE',
  'E_SESSION_PRESET_UNKNOWN',
  'E_SESSION_PRESET_INVALID',
  'E_SESSION_HOST_INTERNAL',
  'E_SESSION_ID_UNUSABLE'
];

/** `expired` 的唯一 code。 */
const ACK_EXPIRED_CODE: string = 'E_REQUEST_EXPIRED';

// ---------------------------------------------------------------- 逐字中文文案（唯一来源）

/**
 * 待建会话：声明**已经写进共享仓库**，电脑下次同步会把它建成会话。
 *
 * b39（`docs/CHAT-DECLARATION.md` §5）：这不是「请求」，没有等待同意这回事。写文件这件事本身
 * 就已经完成了平板这一侧的全部动作，所以句子只陈述两件事实：已写进仓库 + 电脑会建好。
 * 旧句「已请求，等电脑处理；处理前不会出现在会话列表」把状态说成了别人的决定，已删除。
 */
export const DETAIL_PENDING: string = '已写进共享仓库；电脑下次同步会建好这个会话';
/** 已创建：会话在下一次同步后出现在列表。 */
export const DETAIL_CREATED: string = '电脑已创建；会话会随下次同步出现在列表';
/**
 * 已创建，但回执是从 git 对象里读到的（b39 / D-3：工作树里还没有这份 ack）。
 *
 * 快进本身已经会同步工作树（b39 主修），所以这句只在**同步没赶上**的情况下出现：
 * 平板不是 `origin/main` 祖先时周期第 3 步不跑、同步失败被回滚、或这一轮还没跑到。
 * 它陈述的正是 `ackSource === 'object'` 在运行时证明的那件事——「回执已在对象里可读，
 * 工作树那份还没更新」；`chats/**` 列表读的是工作树，所以「电脑已经建好」与「本机列表里
 * 还没有」可以同时为真。这句话只陈述本机能证明的两件事，并给出下一步（下拉刷新）；
 * 它**不**说会话不存在，也不说创建失败。
 */
export const DETAIL_CREATED_STALE: string = '电脑已创建；本机还没同步到，下拉刷新后出现在列表';
/** 失败：固定前缀 + 电脑给的中文原因（原因缺失时用 `INVALID_REQUEST_DETAIL`）。 */
export const DETAIL_FAILED_PREFIX: string = '电脑未能创建：';
/**
 * 已过期：**只**用于渲染历史回执（电脑端旧规则写过 `state:'expired'`）。
 *
 * b39：平板自己**不再**判过期（`docs/CHAT-DECLARATION.md` §5 —— 一条声明不会因为时间过去
 * 就变成「被拒绝」，它一直待建，直到电脑把它建成）。这条句子保留给仓库里已经存在的
 * `expired` 回执文件：读到就照原样显示，不改写、不猜。
 *
 * P3-5：句子改成**历史**口吻。旧句「已过期：24 小时内没有收到…」读起来像一条仍在生效的规则，
 * 而 24 h 规则已经不存在了；现在明确说出「这是旧规则下的历史回执」，同时保留本机能证明的部分
 * （可能没有创建会话），不替电脑下结论。
 */
export const DETAIL_EXPIRED: string = '已过期：这是旧规则下的历史回执（24 小时未收到处理结果），可能没有创建会话';
/**
 * 已取消：本机把请求改写成 cancelled。
 *
 * 旧句「没有创建会话」同样证不了：电脑可能已经读完这条请求、正在建会话（ack 还没落盘），
 * 之后它仍会写回 `created` 并覆盖这一行。本机只能保证「我撤回了请求」（评审 P1-3）。
 */
export const DETAIL_CANCELLED: string = '已请求取消；电脑若已开始处理，会话仍可能被创建';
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

/** 渲染视图：ack 胜过请求自己的 state；无 ack 时声明就是 pending，**没有**时间上限。 */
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
 * - `failed`：`sessionId` 空串，`code` 匹配 `ACK_FAILED_CODE_PATTERN`（**形状规则**，b39 / D-2：
 *   不是封闭集合，新版本电脑端加更具体的原因不会被旧平板判成坏格式；见该常量的注释）；
 * - `expired`：`sessionId` 空串，`code === E_REQUEST_EXPIRED`。
 *
 * `message` 允许空串（渲染侧会回落 `INVALID_REQUEST_DETAIL`），但拒绝换行与超长文本
 * （上限 `ACK_MESSAGE_MAX_LENGTH = 200`：电脑端的固定中文句远短于此，不需要放宽）。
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
    if (sessionId.length !== 0 || !ACK_FAILED_CODE_PATTERN.test(code)) {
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
 * 请求 → 视图 + 逐字 detail。判定优先级（契约 §3，b39 起）：
 * 1. **ack 胜过**请求自己的 state：`created` / `failed` / `expired`（`expired` 只来自仓库里
 *    已存在的历史回执，见下）；
 * 2. 无 ack（或 ack 属于另一个 id）时，请求 `cancelled` ⇒ 已取消；
 * 3. 其余 ⇒ 待建会话（pending）。
 *
 * **平板不再自己判过期**（`docs/CHAT-DECLARATION.md` §5）：声明一旦写进共享仓库，就一直在那里
 * 待建，不会因为「电脑 24 小时没吭声」变成拒绝——沉默不是回答，而且平板的时钟也证不了电脑
 * 有没有处理。这里保留的非对称：**电脑写下的** `state:'expired'` 回执仍然照旧渲染成「已过期」，
 * 因为那是仓库里一个既成事实（旧插件规则写下的历史文件），删掉它就等于抹掉别人写下的记录。
 * `nowMs` 因此不再参与任何判定，只为签名兼容而保留（调用方与既有测试都不必改）。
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
  void nowMs; // b39：时间不再是判定输入（无 TTL）；保留参数只为不改调用方签名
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
  return { view: VIEW_PENDING, detail: DETAIL_PENDING };
}

/**
 * 请求 + 应答 → 列表行（视图 / detail / sessionId 都由 `viewOf` 决定，页面不再自己拼）。
 *
 * 第 4 个参数 `ackSource`（b39 / D-3）是可选的来源标注：只有 `'object'`（回执是从 git 对象
 * 读到的，工作树里还没有这份文件）且视图为 `created` 时，detail 换成 `DETAIL_CREATED_STALE`
 * ——「电脑已创建，但本机列表还没同步到」。省略该参数（或传 `'worktree'` / `''`）时输出与
 * 今天**逐字相同**，页面与既有调用点不需要改动。
 */
export function entryOf(
  request: ChatRequestDoc,
  ack: ChatAckDoc | null,
  nowMs: number,
  ackSource: ChatAckSource = ''
): ChatRequestEntry {
  const projection: { view: ChatRequestView; detail: string } = viewOf(request, ack, nowMs);
  let sessionId: string = '';
  const ackDoc: ChatAckDoc | null = ack ? ack : null;
  if (projection.view === VIEW_CREATED && ackDoc !== null && ackDoc.requestId === request.requestId) {
    sessionId = ackDoc.sessionId;
  }
  const detail: string =
    projection.view === VIEW_CREATED && ackSource === 'object' ? DETAIL_CREATED_STALE : projection.detail;
  return {
    requestId: request.requestId,
    title: request.title,
    createdAt: request.createdAt,
    deviceId: request.deviceId,
    view: projection.view,
    detail: detail,
    sessionId: sessionId
  };
}

/**
 * 待建条数（只数 `view === 'pending'`）。
 *
 * b39：**不再**是名额依据——`MAX_PENDING_REQUESTS` / `createRefusal` / `REFUSE_PENDING_CAP`
 * 已删除（`docs/CHAT-DECLARATION.md` §5：声明不是请求，没有「你只能问 5 次」这种状态）。
 * 这个函数只剩「数一数还有几条待建」这一个用途，供测试与将来的只读展示使用。
 */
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
