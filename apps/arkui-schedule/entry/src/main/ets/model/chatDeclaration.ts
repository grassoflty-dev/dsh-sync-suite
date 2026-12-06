/**
 * mod-chat-declaration（b40）：平板「新建云端会话」的**纯逻辑**（零 SDK import，Node 可直接单测）。
 *
 * 一条声明 = 一个文件 = 一个写者。路径与形状（`docs/CHAT-DECLARATION.md` §3 / b40 DESIGN §1）：
 *
 * ```
 * <repo>/chat-declarations/<tab-16 位小写十六进制>.json
 * {"id":"tab-0123456789abcdef","title":"标题","kind":"chat","createdAt":1796296628993,
 *  "origin":"tablet","messageCount":0,"sha256":""}\n
 * ```
 *
 * 为什么声明不写进 `chats/index.jsonl`（frozen design §0 + r2 addendum，有对照测试 T-B40-2 钉住）：
 * 那个文件是**两个写者共用的字节范围** —— 电脑追加导出行、平板追加隐藏行。git 合的是字节不是行，
 * 而桥的 `protect` 白名单**故意不含** `chats/index.jsonl`（它没有 union，保护它就会把电脑那一版
 * 的旧字节再推上去）。于是「平板往 index 追加一行」的下场是：电脑先前进时该路径进了快进的工作树
 * 对齐名单，平板自己那行被**静默回退**成远端字节 —— 仓库外没有它的 outbox 意图，什么都不会重放它；
 * 反过来保护它则会推回陈旧字节。共享追加文件**保护与不保护都丢数据**。
 * 独立文件没有共享字节范围：两个写者不可能互相覆盖。
 *
 * （第三条独立理由：`chats/index.jsonl` 有精确 schema 门禁，任何其他形状的行会让电脑端导出整轮
 * 失败 `index-schema-rejected`，连时间线一起停摆。）
 *
 * 三条硬约束（b53 `mod-app-declaration-framing`：与桌面插件读侧**同一条**契约，一份契约两个读者）：
 * - **字节框架由读侧自证**：正文必须逐字节等于它**自己**的规范重建 `JSON.stringify(parsed) + '\n'`
 *   （与插件 `src/chats/declarations.ts::parseRecord`、`src/chats/prompts.ts::parseRecord` 同一判据）。
 *   于是恰好一个结尾 LF、紧凑 JSON、无 `\r\n`、无前导 / 内部 / 尾随空白、无 BOM、无重复键。
 *   **键序不是读侧判据**：`JSON.stringify` 的键序跟随解析顺序，重排过的行对它自己仍是规范重建，
 *   两个读者都接受；写侧仍按 `id, title, kind, createdAt, origin, messageCount, sha256` 顺序
 *   产出一行 + `\n`（`buildDeclarationText`，b53 未改一个字节，测试用固定样本钉住）。
 * - **解析 fail-closed 且比写入更严**：恰好那七个键（**多一个键也拒** —— 多出来的键是把数据偷带进
 *   共享仓库的通道）、每条值规则、以及 `id` 必须落在 `tab-` 命名空间；任何一条不满足 ⇒ `null`，
 *   调用方据此忽略并计数，绝不「猜一个能用的值」。
 * - **声明不能携带任何桌面设置**：没有 preset、没有 cwd、没有路径、没有设备 id；`kind` 只有
 *   `chat` / `dots` 两个值，preset 由电脑端按 `kind` 映射（本模块不管映射）。
 *
 * `tab-` 命名空间是**安全边界，不是装饰**：电脑端接管时会 `rename(sessionId, title)`，没有命名空间
 * 的话一条伪造的声明就能命名一个已有的工作会话。所以 id 正则不接受任何别的形状
 * （`session-…`、`cr-…`、大写十六进制、15/17 位、`../x` 全部在这里就被挡掉）。
 *
 * 现状句（`DECLARED_DETAIL`，b46 起、b48 改用「已在本机创建」）也住在这里：写声明文件就是平板这一侧
 * 的全部动作，内容会随后台同步到达 —— 没有「等同意」这回事，句子也不把电脑写成前提。
 */

// ---------------------------------------------------------------- 常量（与桌面插件同值）

/** 声明文件目录（共享仓库里平板唯一新增的写入口）。 */
export const CHAT_DECLARATIONS_DIR: string = 'chat-declarations';

/** 声明 id：`tab-` + 16 位**小写**十六进制（必须等于文件名 basename）。 */
export const DECLARATION_ID_PATTERN: RegExp = /^tab-[0-9a-f]{16}$/;

/** 会话种类：两值白名单。电脑端负责 `kind → preset` 的映射（本模块不映射、不猜）。 */
export type DeclarationKind = 'chat' | 'dots';

/** `kind` 的两个合法值（避免全仓散落字符串字面量）。 */
export const DECLARED_KIND_CHAT: DeclarationKind = 'chat';
export const DECLARED_KIND_DOTS: DeclarationKind = 'dots';

/**
 * 声明行的现状句（b48 措辞；模型是唯一来源：toast / 列表行 / 详情正文都读它，页面不许再写一份）。
 *
 * 为什么是「已在本机创建」而不是「已创建」：平板能证明的只有 `chat-declarations/<id>.json` 这一个文件，
 * 加上仓库外那份 journal 记录（`model/declarationJournal.ts`）；它证明不了电脑上真的存在一个会话，
 * 接管失败也按设计对它不可见（`docs/CHAT-DECLARATION.md` §7.1）。所以「已创建」是一句不可证伪的承诺，
 * 「已在本机创建」才是可证明的事实 —— 而且没有因此多出任何审批方。
 *
 * 句子只陈述两件事：**本机这一侧的创建已经落盘**（声明文件 + 本机 journal 才是平板这一侧的全部动作），
 * 以及**内容会随后台同步到达**。它不点名任何「需要先做点什么」的一方，也不承诺内容已经在；
 * 电脑是否真的建成会话，平板证明不了（没有回执文件，这是设计的代价），所以句子不描述电脑。
 */
export const DECLARED_DETAIL: string = '已在本机创建；内容会随后台同步到达';

/** 标题长度上限（trim 后按字符计，与 b35 同值）。 */
const MAX_TITLE_LENGTH: number = 80;

/** 声明文件后缀。 */
const DECLARATION_FILE_SUFFIX: string = '.json';

/** `origin` 的唯一合法值。 */
const DECLARATION_ORIGIN: 'tablet' = 'tablet';

/** 标题为空 / 超长的两句用户可见文案（唯一来源，页面不另写一份）。 */
const TITLE_EMPTY: string = '请先填写会话标题';
const TITLE_TOO_LONG: string = '标题最多 80 个字';

/**
 * 解析前必须**恰好**存在的七个键（顺序无关；多一个、少一个都拒）。
 *
 * 用数组而不是 `Set`：ArkTS 的 `Object.keys` + 数组 `indexOf` 在设备与 Node 上行为一致，
 * 也不需要额外的运行时类型。
 */
const DECLARATION_KEYS: string[] = [
  'id', 'title', 'kind', 'createdAt', 'origin', 'messageCount', 'sha256'
];

// ---------------------------------------------------------------- 类型

/** 声明文件正文（`chat-declarations/<id>.json`，一行 + LF）。 */
export interface ChatDeclaration {
  id: string;
  title: string;
  kind: DeclarationKind;
  createdAt: number;
  origin: 'tablet';
  messageCount: 0;
  sha256: '';
}

// ---------------------------------------------------------------- 内部：形状校验

/** 整数毫秒（有限、整数、非负）：`createdAt` 的唯一合法形状。 */
function isEpochMs(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
}

/**
 * 标题单行化：先去掉 `\r` / `\n`（写入侧不允许换行），再 trim。
 *
 * 与 b35 的 `buildRequestText` 同口径：去而不是换成空格，避免多出一个肉眼看不见的字符；
 * 读侧则**不接受**未 trim 的值（见 `parseDeclaration`），写入侧负责补齐。
 */
function singleLineTitle(title: string): string {
  const text: string = typeof title === 'string' ? title : '';
  return text.replace(/\r/g, '').replace(/\n/g, '').trim();
}

/** `kind` 归一：只认两个字面量；未知值返回 `null`（不回落成 chat）。 */
function kindOf(value: unknown): DeclarationKind | null {
  if (value === 'chat') {
    return 'chat';
  }
  if (value === 'dots') {
    return 'dots';
  }
  return null;
}

/**
 * 一行 JSON 对象（不是对象 / 数组 / 坏 JSON / 框架不成立 → null；绝不抛）。
 *
 * b53 起这里多一道**字节框架**闸门（与插件读侧逐字同一条）：解析成功之后，正文必须逐字节等于
 * 它自己的规范重建 `JSON.stringify(parsed) + '\n'`。所以
 *   - 缺结尾 `\n`、两个结尾 `\n`、`\r\n`、前导 / 尾随空白、对象内部空格、BOM ⇒ 拒绝；
 *   - 重复键 ⇒ `JSON.parse` 只留最后一个，重建后少一段字节 ⇒ 拒绝；
 *   - **键序不是判据**：重建跟随输入文本里的键序，重排过的正文对它自己仍然「规范重建相等」；
 *     键**集合**由 `hasExactDeclarationKeys` 单独钉死（恰好七个键）。
 * 框架先于形状：先钉「这些字节是不是规范的一行」，再钉这一行里的七个值。
 */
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
  // 字节框架：解析器接受的字节，不等于它自己规范重建的字节时，一律读不懂。
  if (text !== `${JSON.stringify(parsed)}\n`) {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

/**
 * 是否**恰好**含那七个键（值不校验，只校验键集合）。
 *
 * 多一个键 = 拒：声明是共享仓库里的输入，额外字段是把任意内容偷带进去的通道；
 * 少一个键 = 拒：缺字段的文件不能靠默认值猜出来（宁可忽略并计数）。
 */
function hasExactDeclarationKeys(raw: Record<string, unknown>): boolean {
  const keys: string[] = Object.keys(raw);
  if (keys.length !== DECLARATION_KEYS.length) {
    return false;
  }
  for (let index = 0; index < DECLARATION_KEYS.length; index++) {
    if (keys.indexOf(DECLARATION_KEYS[index]) < 0) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- id / 文件名 / 路径

/** 声明 id 是否合法（`tab-` + 16 位小写十六进制；大小写不放宽）。 */
export function isChatSessionId(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return DECLARATION_ID_PATTERN.test(value);
}

/**
 * 16 位十六进制 → 声明 id（`tab-` + 小写形式）；输入不是 16 位十六进制时返回空串。
 *
 * 只接受**小写**输入的十六进制（大写不算：id 的形状与文件名都只允许小写，拒绝比转换更不容易出错），
 * 生成侧因此不需要猜调用方传进来的是哪种大小写。
 */
export function newChatSessionId(hex16: string): string {
  if (typeof hex16 !== 'string') {
    return '';
  }
  if (!/^[0-9a-f]{16}$/.test(hex16)) {
    return '';
  }
  return `tab-${hex16}`;
}

/** 声明文件路径；id 不合法返回空串（调用方据此早退，绝不拼一个坏路径）。 */
export function declarationPathOf(id: string): string {
  if (!isChatSessionId(id)) {
    return '';
  }
  return `${CHAT_DECLARATIONS_DIR}/${id}${DECLARATION_FILE_SUFFIX}`;
}

/**
 * 该路径是否属于平板可提交的声明文件：`chat-declarations/<tab-id>.json`，**恰好两段**。
 *
 * 按**原始字符串**逐字判定（不先归一化）：归一化会把 `chat-declarations//tab-….json`、
 * `chat-declarations/./tab-….json` 折成合法形状，而这两种别名都不该被当成可上传路径 ——
 * 与 `chats/index.jsonl` 的窄例外同口径（字面量相等，不是前缀放宽）。
 *
 * 拒绝表（测试逐条钉住）：
 * | 输入 | 结果 | 原因 |
 * | --- | --- | --- |
 * | `chat-declarations/` | 拒 | 裸目录 |
 * | `chat-declarations` | 拒 | 裸目录 |
 * | `chat-declarations/<id>.json/` | 拒 | 当成目录 / 多一段 |
 * | `chat-declarations/<id>.json.bak` | 拒 | 原子替换残留 |
 * | `chat-declarations/<id>/x` | 拒 | 子目录 |
 * | `chat-declarations/TAB-<HEX>.json` | 拒 | 只认小写十六进制 + 小写前缀 |
 * | 15 / 17 位十六进制 | 拒 | id 长度固定 |
 * | `chat-declarations/../x` | 拒 | 目录穿越 |
 * | `chat-declarations//<id>.json` | 拒 | 空段别名（归一化后才会变合法，故按原始串判） |
 * | `chat-declarations/./<id>.json` | 拒 | `.` 段别名 |
 * | `/chat-declarations/<id>.json` | 拒 | 绝对路径 |
 * | `C:\…\chat-declarations\<id>.json` | 拒 | 盘符 / 反斜杠 |
 * | `chats/index.jsonl`（及 `chats//index.jsonl`） | 拒 | 那是隐藏行的窄例外，不是声明 |
 */
export function isChatDeclarationUploadPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  const prefix: string = `${CHAT_DECLARATIONS_DIR}/`;
  if (path.indexOf(prefix) !== 0) {
    return false;
  }
  const rest: string = path.slice(prefix.length);
  // 只允许「一段文件名」：任何额外的 `/`（子目录 / 尾斜杠 / 空段）、`\`、`..` 都意味着多段。
  if (rest.indexOf('/') >= 0 || rest.indexOf('\\') >= 0 || rest.indexOf('..') >= 0) {
    return false;
  }
  // `.` 开头的段（`./<id>.json`、`.<id>.json`）不是文件名形状：写入器不会产出它。
  if (rest.indexOf('.') === 0) {
    return false;
  }
  if (!rest.endsWith(DECLARATION_FILE_SUFFIX)) {
    return false;
  }
  const base: string = rest.slice(0, rest.length - DECLARATION_FILE_SUFFIX.length);
  return isChatSessionId(base);
}

// ---------------------------------------------------------------- 写入

/**
 * 标题问题（`''` = 可以写）：trim 后为空 ⇒ 空标题句；trim 后超过 80 字 ⇒ 超长句。
 *
 * 只做这两条：换行由写入侧剥离（`buildDeclarationText`），这里不额外发明第三种文案
 * （与 b35 的 `titleProblem` 逐字相同）。
 */
export function titleProblem(title: string): string {
  const text: string = typeof title === 'string' ? title : '';
  const trimmed: string = text.trim();
  if (trimmed.length === 0) {
    return TITLE_EMPTY;
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    return TITLE_TOO_LONG;
  }
  return '';
}

/**
 * 声明文件正文：一行 + `\n`，键序固定 `id, title, kind, createdAt, origin, messageCount, sha256`。
 *
 * 任一输入不合法（id / 标题 / kind / 时间戳）返回空串 —— 调用方必须据此**失败关闭**，
 * 不写半个文件（宁可报「声明没有写成功」，也不写一条电脑会忽略的声明）。
 */
export function buildDeclarationText(
  id: string,
  title: string,
  kind: DeclarationKind,
  createdAtMs: number
): string {
  if (!isChatSessionId(id)) {
    return '';
  }
  if (kindOf(kind) === null) {
    return '';
  }
  if (!isEpochMs(createdAtMs)) {
    return '';
  }
  const safeTitle: string = singleLineTitle(title);
  if (titleProblem(safeTitle) !== '') {
    return '';
  }
  const doc: ChatDeclaration = {
    id: id,
    title: safeTitle,
    kind: kind,
    createdAt: createdAtMs,
    origin: DECLARATION_ORIGIN,
    messageCount: 0,
    sha256: ''
  };
  return `${JSON.stringify(doc)}\n`;
}

// ---------------------------------------------------------------- 读侧：解析

/**
 * 解析一条声明（fail-closed，绝不抛）。
 *
 * 接受规则 = b40 DESIGN §1 + b53 的字节框架：
 * - **框架**：正文逐字节等于 `JSON.stringify(parsed) + '\n'`（恰好一个结尾 LF、紧凑 JSON；
 *   少 / 多一个 LF、`\r\n`、前导 / 内部 / 尾随空白、BOM、重复键都拒）。**键序不是判据**：
 *   重排过的行对它自己仍是规范行，两端都接受；写侧契约顺序仍是
 *   `id, title, kind, createdAt, origin, messageCount, sha256`，键**集合**由下一条钉死；
 * - 恰好七个键；`id` 匹配 `^tab-[0-9a-f]{16}$`；标题是单行、**已 trim**、
 *   trim 后 1..80 字；`kind ∈ {chat, dots}`；`createdAt` 整数毫秒且 ≥ 0；`origin === 'tablet'`；
 *   `messageCount === 0`；`sha256 === ''`。任何一条不满足 ⇒ `null`。
 *
 * 比写入侧更严的两处（故意的）：`title` 必须等于它自己的 trim（写入器会 trim，读侧不接受
 * 「没 trim 过」的值），以及键集合必须精确相等（多一个键也拒）；外加框架本身 —— 写入器产出的
 * 就是规范重建的字节，读侧不额外放宽任何「等价但有别写法」的输入。
 */
export function parseDeclaration(text: string): ChatDeclaration | null {
  const raw: Record<string, unknown> | null = parseRawDoc(text);
  if (raw === null) {
    return null;
  }
  if (!hasExactDeclarationKeys(raw)) {
    return null;
  }
  const id: string = typeof raw.id === 'string' ? raw.id : '';
  if (!isChatSessionId(id)) {
    return null;
  }
  const rawTitle: unknown = raw.title;
  if (typeof rawTitle !== 'string') {
    return null;
  }
  const title: string = rawTitle;
  if (title.indexOf('\n') >= 0 || title.indexOf('\r') >= 0) {
    return null;
  }
  if (title !== title.trim()) {
    return null;
  }
  if (titleProblem(title) !== '') {
    return null;
  }
  const kind: DeclarationKind | null = kindOf(raw.kind);
  if (kind === null) {
    return null;
  }
  const createdAt: number = typeof raw.createdAt === 'number' ? raw.createdAt : -1;
  if (!isEpochMs(createdAt)) {
    return null;
  }
  const origin: string = typeof raw.origin === 'string' ? raw.origin : '';
  if (origin !== DECLARATION_ORIGIN) {
    return null;
  }
  const messageCount: number = typeof raw.messageCount === 'number' ? raw.messageCount : -1;
  if (messageCount !== 0) {
    return null;
  }
  const sha256: string = typeof raw.sha256 === 'string' ? raw.sha256 : 'x';
  if (sha256.length !== 0) {
    return null;
  }
  return {
    id: id,
    title: title,
    kind: kind,
    createdAt: createdAt,
    origin: DECLARATION_ORIGIN,
    messageCount: 0,
    sha256: ''
  };
}
