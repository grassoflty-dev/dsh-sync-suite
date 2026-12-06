/**
 * mod-app-chat-prompt-model（b49）：平板把一条消息送进会话的**纯模型**（零 SDK import、零 IO、
 * 没有一句用户可见文案 —— 只产出原因**键**，句子归 copy lane）。
 *
 * 本模块只做四件事：`tp-` 命名空间的 id 铸造与校验、一个事实一个文件的**路径形状**、
 * 那一行字节的构造、以及**比写入更严**的解析。写文件（单飞 / 提交锁 / tmp + 回读 + rename）、
 * 输入框、电脑侧投递与账本都**不在这里**：写者归 b52 `mod-app-chat-composer`，
 * 投递/账本归 b50 `mod-plugin-chat-prompt-delivery`。
 *
 * 一个事实 = 一个文件 = 一个写者（`docs/CHAT-SEND-PATH.md` §2）：
 *
 * ```
 * <repo>/chat-prompts/<sessionId>/<promptId>.json     ← 只由平板写；电脑只读、零写入
 * {"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcdef","text":"…","createdAt":1796296628993,"origin":"tablet"}\n
 * ```
 *
 * 为什么是**新目录 + 新文件**，而不是往 `chats/<id>/session.jsonl` 或 `chats/index.jsonl` 追加一行：
 * 前者的字节是导出器的投影，写完会被下一次导出覆盖；后者是两个写者共用的共享追加文件，
 * git 合的是字节不是行，保护与不保护都会丢数据（两个红证见 `docs/CHAT-DECLARATION.md` §3.3，
 * b40 已把这条路钉死）。独立文件没有共享字节范围，两个写者不可能互相覆盖；快进工作树对齐
 * 只需在桥的两个白名单各加一条**字面量**（与 `chat-declarations/tab-<16hex>.json` 同一处两行）。
 *
 * 三条硬约束：
 * - **字节形状是契约**：键序固定 `id, sessionId, text, createdAt, origin`，一行 + **恰好一个** `\n`，
 *   紧凑 `JSON.stringify`（`text` 的转义完全交给它：引号 / 反斜杠 / 换行 / 非 ASCII 都由它决定）。
 *   测试逐字节钉住；改字节就是改协议。
 * - **解析 fail-closed 且比写入更严**：恰好那五个键（**多一个键也拒** —— 多余字段是把数据偷带进
 *   共享明文仓库的通道）、值规则逐条、`origin` 必须逐字 `tablet`、`createdAt` 必须是**正整数**、
 *   正文过 `textProblem`、body 必须与它自己的规范序列化逐字节相等（这样**重复键**、JSON 之外的
 *   尾随垃圾、以及任何「两个读者会读出不同事实」的写法都在这里被拒，而不是被某个读者悄悄采纳）。
 * - **`tab-` 是安全边界，不是装饰**：v1 只接受平板自己声明、电脑采纳出来的会话（`sessionId` 匹配
 *   `^tab-[0-9a-f]{16}$`）。给电脑上人建的会话写消息需要「这条会话现在没人在用」的判据，
 *   今天不存在（`docs/CHAT-SEND-PATH.md` §1 第 2 条）；因此这里**不**放宽成任意会话 id。
 *   `tp-` 同理：id 同时是宿主 `requestId`（幂等键）与仓库路径分量，大写十六进制、15/17 位、
 *   `../x`、空段一律在**任何宿主调用之前**拒绝。
 *
 * 正文语义：**逐字投递** —— 不做 Markdown 改写、不加前缀、不拼接作者名（角色由会话转录记录）。
 * 因此写入侧**不 trim**（trim 掉的是用户打的字）；`trim` 只用于「空 / 超长」两条判据，
 * 与读侧同一口径。上限与四个原因键在纯模型里一处定义。
 */

import { isChatSessionId } from './chatDeclaration';

// ---------------------------------------------------------------- 常量（与电脑侧插件的解析器同值）

/** 消息文件目录（共享仓库里平板第二个、也是最后一个新增写入口）。 */
export const PROMPT_DIR: string = 'chat-prompts';

/** 消息 id 前缀：`tp-` + 16 位**小写**十六进制（必须等于文件名 basename）。 */
export const PROMPT_ID_PREFIX: string = 'tp-';

/** 消息 id 形状（前缀与十六进制都只认小写；长度固定 16）。 */
export const PROMPT_ID_RE: RegExp = /^tp-[0-9a-f]{16}$/;

/** 正文上限：`trim` 后最多 4000 个字符（换行不计代价，NUL 一律拒）。 */
export const PROMPT_MAX_TEXT: number = 4000;

/** 消息文件后缀。 */
const PROMPT_FILE_SUFFIX: string = '.json';

/** `origin` 的唯一合法值（`tablet` 逐字；`pc` / `desktop` 都是伪造）。 */
const PROMPT_ORIGIN: 'tablet' = 'tablet';

/** 正文的原因键：只有这四个，调用方据此计数 / 记本机日志，不在这里拼句子。 */
const TEXT_NOT_STRING: string = 'not-string';
const TEXT_EMPTY: string = 'empty';
const TEXT_TOO_LONG: string = 'too-long';
const TEXT_NUL: string = 'nul';

/**
 * 上传白名单的**整条字面量**正则：`chat-prompts/<tab-16hex>/<tp-16hex>.json`，恰好三段。
 *
 * 按原始字符串逐字判定（不归一化、不做前缀匹配、不接受别名）：归一化会把
 * `chat-prompts//tab-….json`、`chat-prompts/./tab-…/tp-….json` 折成合法形状，而这两种写法
 * 都不是写者产出的路径 —— 与 `chats/index.jsonl` / `chat-declarations/<id>.json` 两个窄例外同口径。
 */
const PROMPT_UPLOAD_PATH_RE: RegExp = /^chat-prompts\/tab-[0-9a-f]{16}\/tp-[0-9a-f]{16}\.json$/;

/**
 * 解析前必须**恰好**存在的五个键（顺序无关；多一个、少一个都拒）。
 *
 * 用数组而不是 `Set`：与 `model/chatDeclaration.ts` 同一写法，`Object.keys` + `indexOf`
 * 在设备与 Node 上行为一致，也不需要额外的运行时类型。
 */
const PROMPT_KEYS: string[] = ['id', 'sessionId', 'text', 'createdAt', 'origin'];

// ---------------------------------------------------------------- 类型

/** 构造那一行所需的四个输入（`origin` 由模型固定，调用方无权指定）。 */
export interface PromptBytes {
  id: string;
  sessionId: string;
  text: string;
  createdAt: number;
}

/** 消息文件正文（`chat-prompts/<sessionId>/<id>.json`，一行 + 恰好一个 LF）。 */
export interface ChatPrompt {
  id: string;
  sessionId: string;
  text: string;
  createdAt: number;
  origin: 'tablet';
}

// ---------------------------------------------------------------- 内部：形状校验

/** 正整数毫秒：`createdAt` 的唯一合法形状（0 / 负 / 小数 / 非有限都拒）。 */
function isPositiveEpochMs(value: number): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return false;
  }
  return value > 0;
}

/** 一行 JSON 对象（不是对象 / 数组 / 坏 JSON → null；绝不抛）。 */
function parseRawDoc(text: string): Record<string, unknown> | null {
  if (typeof text !== 'string' || text.length === 0) {
    return null;
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

/**
 * 是否**恰好**含那五个键（值不校验，只校验键集合）。
 *
 * 多一个键 = 拒：消息是共享仓库里的输入，额外字段是把任意内容偷带进去的通道；
 * 少一个键 = 拒：缺字段的文件不能靠默认值猜出来（宁可忽略并计数）。
 */
function hasExactPromptKeys(raw: Record<string, unknown>): boolean {
  const keys: string[] = Object.keys(raw);
  if (keys.length !== PROMPT_KEYS.length) {
    return false;
  }
  for (let index = 0; index < PROMPT_KEYS.length; index++) {
    if (keys.indexOf(PROMPT_KEYS[index]) < 0) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- id / 文件名 / 路径

/** 消息 id 是否合法（`tp-` + 16 位小写十六进制；大小写不放宽）。 */
export function isPromptId(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return PROMPT_ID_RE.test(value);
}

/**
 * 16 位十六进制 → 消息 id（`tp-` + 小写形式）；输入不是 16 位小写十六进制时返回空串。
 *
 * 只接受**小写**输入：id 的形状与文件名都只允许小写，拒绝比转换更不容易出错
 * （与 `newChatSessionId` 同一口径）。
 */
export function newPromptId(hex16: string): string {
  if (typeof hex16 !== 'string') {
    return '';
  }
  if (!/^[0-9a-f]{16}$/.test(hex16)) {
    return '';
  }
  return `${PROMPT_ID_PREFIX}${hex16}`;
}

/**
 * 消息文件路径：`chat-prompts/<sessionId>/<promptId>.json`。
 *
 * 两个分量都必须是**已经校验过**的形状，任一不合法返回空串 —— 调用方据此早退，
 * 绝不拿一个未校验的 id 去拼路径（拼出来就是目录穿越 / 别名 / 大写十六进制的入口）。
 */
export function promptPathOf(sessionId: string, promptId: string): string {
  if (!isChatSessionId(sessionId)) {
    return '';
  }
  if (!isPromptId(promptId)) {
    return '';
  }
  return `${PROMPT_DIR}/${sessionId}/${promptId}${PROMPT_FILE_SUFFIX}`;
}

/**
 * 该路径是否属于平板可提交的消息文件：`chat-prompts/<tab-16hex>/<tp-16hex>.json`，**恰好三段**。
 *
 * 拒绝表（测试逐条钉住）：
 * | 输入 | 结果 | 原因 |
 * | --- | --- | --- |
 * | `chat-prompts/` | 拒 | 裸目录 |
 * | `chat-prompts` | 拒 | 裸目录 |
 * | `chat-prompts/<tab>/` | 拒 | 裸会话目录 |
 * | `chat-prompts/<tab>/<tp>.json.tmp-1` | 拒 | 原子替换残留 |
 * | `chat-prompts/<tab>/<tp>.json.bak` | 拒 | 备份残留 |
 * | `chat-prompts/<tab>/<tp>/<x>.json` | 拒 | 多一段 |
 * | `chat-prompts//<tab>/<tp>.json` | 拒 | 空段别名（归一化后才会变合法，故按原始串判） |
 * | `chat-prompts/<tab>/tp-<HEX>.json` | 拒 | 只认小写十六进制 |
 * | `chat-prompts/<tp>/<tp>.json` | 拒 | 会话槽位只认 `tab-` 命名空间 |
 * | `chat-prompts/<tab>/<tab>.json` | 拒 | 消息槽位只认 `tp-` 命名空间 |
 * | `/chat-prompts/<tab>/<tp>.json` | 拒 | 绝对路径 |
 */
export function isChatPromptUploadPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  return PROMPT_UPLOAD_PATH_RE.test(path);
}

// ---------------------------------------------------------------- 写入

/**
 * 正文问题（`''` = 可以写）：返回的是**原因键**，不是句子。
 *
 * 判据顺序固定：类型 → NUL（任意位置，先于空判定：含 NUL 的空白串仍是 NUL）→
 * trim 后为空 → trim 后超过 4000 字符。
 */
export function textProblem(raw: unknown): string {
  if (typeof raw !== 'string') {
    return TEXT_NOT_STRING;
  }
  if (raw.indexOf('\u0000') >= 0) {
    return TEXT_NUL;
  }
  const trimmed: string = raw.trim();
  if (trimmed.length === 0) {
    return TEXT_EMPTY;
  }
  if (trimmed.length > PROMPT_MAX_TEXT) {
    return TEXT_TOO_LONG;
  }
  return '';
}

/**
 * 消息文件正文：一行 + **恰好一个** `\n`，键序固定 `id, sessionId, text, createdAt, origin`。
 *
 * 任一输入不合法（id / sessionId / 正文 / 时间戳）返回空串 —— 调用方必须据此**失败关闭**，
 * 不写半个文件（宁可报「没有写成功」，也不写一条电脑会忽略、且永远重试的消息）。
 *
 * 注意：正文**原样写入**（逐字投递），只把 trim 后的长度当作上限判据。
 */
export function buildPromptText(input: PromptBytes): string {
  if (input === null || typeof input !== 'object') {
    return '';
  }
  const id: string = typeof input.id === 'string' ? input.id : '';
  if (!isPromptId(id)) {
    return '';
  }
  const sessionId: string = typeof input.sessionId === 'string' ? input.sessionId : '';
  if (!isChatSessionId(sessionId)) {
    return '';
  }
  const text: string = typeof input.text === 'string' ? input.text : '';
  if (textProblem(text) !== '') {
    return '';
  }
  const createdAt: number = typeof input.createdAt === 'number' ? input.createdAt : 0;
  if (!isPositiveEpochMs(createdAt)) {
    return '';
  }
  const doc: ChatPrompt = {
    id: id,
    sessionId: sessionId,
    text: text,
    createdAt: createdAt,
    origin: PROMPT_ORIGIN
  };
  return `${JSON.stringify(doc)}\n`;
}

// ---------------------------------------------------------------- 读侧：解析

/**
 * 解析一条消息（fail-closed，绝不抛）。
 *
 * 接受规则 = `docs/CHAT-SEND-PATH.md` §2：恰好五个键；`id` 匹配 `^tp-[0-9a-f]{16}$`；
 * `sessionId` 匹配 `^tab-[0-9a-f]{16}$`；正文过 `textProblem`；`createdAt` 整数毫秒且 **> 0**；
 * `origin === 'tablet'`。任何一条不满足 ⇒ `null`。
 *
 * 比写入侧更严的三处（故意的，都已逐条钉住）：
 * 1. 键集合必须精确相等（多一个键也拒）；
 * 2. body 必须与 `JSON.stringify(解析结果)` 逐字节相等 —— 一个对象里出现**重复键**时
 *    `JSON.parse` 只留最后一个，于是「两个读者可能读出两个事实」，这是把数据偷带进共享仓库的
 *    通道，必须拒（同理拒掉 JSON 之外的尾随垃圾、多余空白与任何非规范写法）；
 * 3. 必须以**恰好一个** `\n` 结尾（写入侧永远这么写，读侧不替它补）。
 */
export function parsePrompt(text: string): ChatPrompt | null {
  if (typeof text !== 'string' || text.length < 2) {
    return null;
  }
  // 第 3 条：正文必须恰好以一个 LF 结束；这里只切一个字节，剩下的字节必须自证规范。
  if (!text.endsWith('\n')) {
    return null;
  }
  const body: string = text.slice(0, text.length - 1);
  const raw: Record<string, unknown> | null = parseRawDoc(body);
  if (raw === null) {
    return null;
  }
  if (!hasExactPromptKeys(raw)) {
    return null;
  }
  // 第 2 条：规范序列化必须逐字节等于 body（重复键 / 尾随垃圾 / 非规范数字都过不了）。
  if (JSON.stringify(raw) !== body) {
    return null;
  }
  const id: string = typeof raw.id === 'string' ? raw.id : '';
  if (!isPromptId(id)) {
    return null;
  }
  const sessionId: string = typeof raw.sessionId === 'string' ? raw.sessionId : '';
  if (!isChatSessionId(sessionId)) {
    return null;
  }
  if (textProblem(raw.text) !== '') {
    return null;
  }
  const textValue: string = typeof raw.text === 'string' ? raw.text : '';
  const createdAt: number = typeof raw.createdAt === 'number' ? raw.createdAt : 0;
  if (!isPositiveEpochMs(createdAt)) {
    return null;
  }
  const origin: string = typeof raw.origin === 'string' ? raw.origin : '';
  if (origin !== PROMPT_ORIGIN) {
    return null;
  }
  return {
    id: id,
    sessionId: sessionId,
    text: textValue,
    createdAt: createdAt,
    origin: PROMPT_ORIGIN
  };
}

/**
 * 解析一条消息，并要求**文件名与内容一致**：`promptPathOf(p.sessionId, p.id) === path`。
 *
 * 名字与内容不匹配是**拒绝**，不是修复：`tp-` / `tab-` 都是路径分量，文件名与 id 一旦可以
 * 不同，同一个事实就能以两个名字存在（电脑侧按 id 幂等，平板侧按路径去重，两边会各读一份）。
 */
export function parsePromptAt(path: string, text: string): ChatPrompt | null {
  const prompt: ChatPrompt | null = parsePrompt(text);
  if (prompt === null) {
    return null;
  }
  if (typeof path !== 'string' || path.length === 0) {
    return null;
  }
  if (promptPathOf(prompt.sessionId, prompt.id) !== path) {
    return null;
  }
  return prompt;
}
