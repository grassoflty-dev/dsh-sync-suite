/**
 * 「云端对话」列表 / 详情的**纯逻辑层**（零 SDK import）。
 *
 * 数据形态见 `docs/CHAT-SYNC.md` §2：
 * - `chats/index.jsonl`：**只追加**的列表投影，一行
 *   `{"id","title","updatedAt","messageCount","sha256","kind?"}`；同一个 id 可能出现多行，
 *   读侧**取最后一行**（§2.4：唯一允许「取最新」的地方，因为它是展示投影，不是事件流）。
 *   `kind` 是 `docs/CLOUD-CHAT-AND-DOTS.md` §3 的 additive 字段：缺字段的历史行**只在读侧**
 *   回落 `'cloud'`，不重写任何已有文件（存储侧 `kind:"chat"` 同样归一成 `'cloud'`）。
 * - `chats/<id>/session.jsonl`：**明文事件流**，行序即事件序；本模块只把它压成可读消息，
 *   绝不重排、不折叠（§1.2 明确拒绝在会话事件上做「按 ts 折叠」）。
 *
 * 三条硬约束（`docs/CONTRACT.md` §3.2 的纯逻辑层口径）：
 * 1. **不 import 任何鸿蒙 SDK**，也不用 `$r()` / ArkUI 类型 —— 因此可被
 *    `tools/tsconfig.json` 编译到 `tools/.build/` 并由 `tools/test/chatList.test.mjs` 直接跑；
 * 2. **任何函数都不抛异常**：坏 JSON 只计数（`errors` / `skipped`），调用方永远拿到可用结果；
 * 3. 不做 IO（读文件在 `services/chatStore.ets`），这里只吃字符串。
 *
 * 事件流的字段事实来自 `docs/RESEARCH-session-import.md` §3.2（workspace 根 docs/）：
 * `{type, seq, time(ms), data, ?surfaceOp, ?sourceEventSeqs}`；
 * - `user/message`        → `data.content`（string 或 `[{type:'text',text}]`；数组里**只认 `type:'text'` 的段**）；
 *   **只展示 `data.source` 缺失或 `kind === 'user'` 的行**（白名单）：`time-context` / `schedule` /
 *   `skill-catalog` / `runtime-context` 等来源（等等）都是 DSH 注入的上下文，不是用户打的字；
 *   画成用户气泡会让用户以为自己在跟机器对话；
 * - `assistant/message`   → `data.message.content`（同上，部分版本直接给 `data.content`）；
 *   `reasoning` 段是模型私有推理，和 `tool-call` / `image` / 未知段一样**不读其文本**；
 * - `tool/call`           → `data.name`（**只压成一行摘要，不渲染完整参数**：参数里常含绝对路径/命令输出）；
 * - `system/message`      → **不展示**：DSH 的系统提示词是内部指令，永不出现在用户可见转录里；
 * - 其它以 `/message` 结尾的事件（如 `developer/message`）→ 当消息展示（角色 `other`）；
 * - `usage` / `status` / `tool/result` / `turn/*` / `step/*` 等 → 跳过（列表页/详情页都不展示）。
 *
 * mod-chat-declaration（b40）：列表还有**第二个来源** —— `chat-declarations/<tab-id>.json`
 * （平板自己写下的声明）。它只补「`chats/index.jsonl` 里还没有这个 id」的行：导出条目永远胜出
 * （一份真实会话的载荷比一条声明权威）。声明行的 `preset` 由声明自己的 `kind` 派生（`chat` → `chat`、
 * `dots` → `dots`），这是**准入时派生**的同一条规则，不是从标题 / 工作区猜出来的。
 */

import { DECLARED_DETAIL, parseDeclaration } from './chatDeclaration';
import type { DeclarationKind } from './chatDeclaration';

// ---------------------------------------------------------------- 列表投影

/**
 * 会话种类（`docs/CLOUD-CHAT-AND-DOTS.md` §2/§3）：
 * - `cloud` = 纯云端对话（存储侧写 `kind:"chat"` 或缺 `kind` 的历史行都归到这里）；
 * - `dots` = 与 dots 对话。
 *
 * 页面顶部分段按此字段过滤；旧行不写盘、只在读侧补默认值。
 */
export type ChatKind = 'cloud' | 'dots';

/**
 * 会话 preset（**不是**上面的 `ChatKind` 分段）：事实来自 workspace 根
 * `docs/RESEARCH-chat-preset.md` §5.1 的 `agentPreset` 投影。
 * - `chat` = 云端对话模式，允许进平板列表 / 被隐藏；
 * - `dots` = dots 对话模式，同为云端种类，允许进平板列表（落到 dots 段）；
 * - `other` = standard（工作会话）/ 缺字段 / 未知 id / 读不到 —— 一律不可见、不可隐藏（fail-closed）。
 *
 * 不从标题、工作区、index 的 `kind` 猜测；没有可证明的 `agentPreset === 'chat' | 'dots'` 就当不是。
 */
export type ChatSessionPreset = 'chat' | 'dots' | 'other';

/** `chats/index.jsonl` 的一行（读侧已归一：缺字段用安全默认值补上）。 */
export interface ChatIndexEntry {
  /** 会话 id（= 目录名 = DSH header 的 `id`），空串绝不会出现在返回值里。 */
  id: string;
  /** 展示标题（缺失时回落「未命名会话」，**不会**为空串，避免列表行没字）。 */
  title: string;
  /** 最后一次上传时间（ISO 8601 字符串，原样保留，格式化见 `formatChatTime`）。 */
  updatedAt: string;
  /**
   * 消息条数（**不是**「事件行数」）：由导出器写入，只数**已发布**的 `user/message` +
   * `assistant/message` 行（`packages/dsh-dots/src/chats/exportChats.ts` 的
   * `publishableEventOf()` 投影之后，非 `kind:"user"` 的合成 `user/message` 与纯推理步骤都不在里面）；
   * 非法 / 缺失回落 0。
   *
   * 列表行的 `N 条消息` 读的就是它；口径完全在导出侧，本模块只如实展示这个数字，
   * 不自己重数事件流（那会让「2 条消息」和详情页的气泡数出现第二套口径）。
   */
  messageCount: number;
  /** 明文 `session.jsonl` 整文件的 sha256（P1 只展示不校验，校验属 `services/` 的活）。 */
  sha256: string;
  /** 会话种类；缺字段 / 未知值一律回落 `'cloud'`（只读默认，不改文件）。 */
  kind: ChatKind;
  /**
   * mod-app-three-kind：准入时由 `session.jsonl` 的 preset 投影派生的字段（只读）。
   * 只有经过 `filterChatPreset` 的条目才会带上它；分段判定只认这个派生值，
   * **绝不认上面来自 `chats/index.jsonl` 的 `kind`**（投影与索引冲突时投影胜出）。
   */
  preset?: ChatSessionPreset;
  /**
   * mod-chat-declaration：这一行来自 `chat-declarations/<id>.json`（还没有导出的会话载荷）。
   *
   * 它只可能由 `mergeDeclaredRows` 置为 `true`；`chats/index.jsonl` 的导出行永远不带这个标记。
   * 页面据此渲染「待建」现状句，不据此猜任何桌面事实。
   */
  declared?: boolean;
  /** 声明行的现状句（逐字 `DECLARED_DETAIL`）；导出条目没有它（`undefined`）。 */
  detail?: string;
}

/**
 * 一条声明解析出来的行（只保留列表合并需要的四个字段）。
 *
 * `kind` 是**声明自己的**事实：它是准入时派生 preset 的唯一依据（电脑端负责 `kind → preset` 的映射，
 * 平板只按同一个两值白名单分段）。
 */
export interface DeclarationRow {
  id: string;
  title: string;
  kind: DeclarationKind;
  createdAt: number;
}

/** `parseDeclarationTexts` 的结果：坏声明只计数，不抛（与 `parseChatIndex` 同口径）。 */
export interface DeclarationParse {
  rows: DeclarationRow[];
  /** 读不懂的声明条数（坏 JSON / 键集合不符 / 任何一条值规则不符）。 */
  errors: number;
}

/** `parseChatIndex` 的结果：坏行只计数，不抛。 */
export interface ChatIndexParse {
  entries: ChatIndexEntry[];
  /** 坏行数（JSON 解析失败 / 不是对象 / 缺 `id` / op 行时间非法）。 */
  errors: number;
}

/**
 * mod-chat-hide：op 行的决胜标记。`(ts, seq)` 字典序比较；seq = 行号（1 起），同毫秒时定胜负。
 */
export interface ChatFoldMarker {
  ts: number;
  seq: number;
}

/** 每个 id 的隐藏状态；普通行**永不**触碰它（迟到的重导出行不能解除隐藏）。 */
export interface ChatFoldState {
  hidden: boolean;
  at: ChatFoldMarker;
}

/** `foldChatIndex` 的结果：正常列表只取 `entries`（已排除隐藏 id）。 */
export interface ChatIndexFold {
  entries: ChatIndexEntry[];
  /** 当前隐藏的 id（含只有隐藏行的 id）；本模块不提供任何恢复入口。 */
  hiddenIds: string[];
  errors: number;
}

/** `chats/<id>/meta.json` 里本页用得到的字段（其余字段忽略；文件由插件侧写）。 */
export interface ChatMeta {
  title?: string;
  updatedAt?: string;
  createdAt?: string;
  messageCount?: number;
  model?: string;
  deviceId?: string;
  workspaceName?: string;
}

// ---------------------------------------------------------------- 消息

/**
 * 消息角色。`other` 兜住 `developer/message` 这类非对话消息，不丢内容也不假装是助手。
 *
 * `system` 只为类型与 `roleLabel()` 的分支保留：`toMessages()` **不再产出** `system` 行
 * （DSH 系统提示词是内部指令，读侧直接丢弃，见 `toMessages` 的文档）。变的是哪些事件能走到
 * 渲染器，不是渲染器的词汇表。
 */
export type ChatRole = 'user' | 'assistant' | 'tool' | 'system' | 'other';

/** 一条可读消息。 */
export interface ChatMessage {
  role: ChatRole;
  /** 可读文本：正文，或工具调用的一行摘要（`🔧 <name>`）。 */
  text: string;
  /** 事件时间（ISO 8601，UTC；解析不到时为空串）。 */
  at: string;
  /** 仅 `role === 'tool'` 时有值：工具名（页面据此做等宽灰字，不再解析参数）。 */
  toolName?: string;
  /**
   * 仅 `role === 'user'` 且已发布行带 `data.source.rpcId` 时有值：平板发送时铸的 tp-id
   * （host 原生「乐观消息 ↔ 落盘消息」的对账键）。页面据它退场本地乐观气泡
   * （见 `reconcileLocalTexts`）；旧行 / 无此字段的行没有它（键缺席，不写 `undefined`）。
   */
  promptId?: string;
}

/** `toMessages` 的结果：跳过多少行一并给出（页面可用来提示「部分事件不展示」）。 */
export interface ChatMessageParse {
  messages: ChatMessage[];
  /** 被跳过的行数（坏 JSON + 不展示的事件类型 + 内容为空的消息 + 系统提示词 / 非真人来源的 `user/message`）。 */
  skipped: number;
}

// ---------------------------------------------------------------- 内部：原始行形状

/** index.jsonl 的一行（只声明本模块读的键）。 */
interface RawIndexLine {
  id?: string;
  title?: string;
  updatedAt?: string;
  messageCount?: number;
  sha256?: string;
  /** additive 字段：存储侧可能写 `chat`（§3），读侧归一为 `cloud`。 */
  kind?: string;
  /** mod-chat-hide：隐藏 / 恢复行；本模块只产生 archive，unarchive 只读兼容。 */
  op?: string;
  deletedAt?: number;
  ts?: number;
}

/** 隐藏行的 id 白名单（与 `chatStore.isSafeChatId` 同口径），坏 id 只让该行失效。 */
const HIDE_ID_PATTERN: RegExp = /^[A-Za-z0-9._-]+$/;

/**
 * 消息内容数组里的一段。
 *
 * **只有 `type === 'text'` 的段会被读**：`reasoning`（模型私有推理）、`tool-call`、`image`、未知段
 * 一律跳过，且**连 `text` 字段都不读** —— `reasoning` 段恰好也带 `text`，读它就是本缺陷的成因。
 */
interface ChatPart {
  type?: string;
  text?: string;
}

/** 嵌套的 message 对象（`assistant/message.data.message`）。 */
interface ChatMessagePayload {
  role?: string;
  content?: string | ChatPart[] | null;
}

/**
 * 事件来源标记（`data.source`）。
 *
 * 只声明本模块读的两个字段：`kind` 决定白名单（真人输入是 `kind:"user"`；`runtime-context` /
 * `time-context` / `schedule` / `skill-catalog` 等（等等）是 DSH 注入的上下文，不是用户说的话）；
 * `rpcId` 是平板发送时铸的 tp-id，只在白名单通过后原样带成 `ChatMessage.promptId`，供本地气泡
 * 对账。其它 source 字段（`sections` / `principal` / `clientTimeZone` 之类）一概不读、不转发。
 */
interface ChatEventSource {
  kind?: string;
  rpcId?: string;
}

/** 事件行的 `data`（只声明本模块读的键）。 */
interface ChatEventData {
  content?: string | ChatPart[] | null;
  message?: ChatMessagePayload | null;
  name?: string;
  callId?: string;
  title?: string;
  /** 事件来源（缺字段 / `null` 都当「没有合成标记」）；本模块只读其中的 `kind` 与 `rpcId`。 */
  source?: ChatEventSource | null;
}

/** 事件行（`{type,seq,time,data,...}`）。 */
interface ChatEvent {
  type?: string;
  seq?: number;
  time?: number;
  data?: ChatEventData | null;
}

/** 稳定排序的装饰项（`index` 是输入下标，用来在同值时保持原顺序）。 */
interface SortEntry {
  entry: ChatIndexEntry;
  index: number;
  /** updatedAt 的毫秒值（解析不到 = -1，排最后）。 */
  key: number;
  /** 小写标题（排序键）。 */
  text: string;
}

/** 标题缺失时的兜底（与 `model/query.ts` 的空标题口径一致：不留空行）。 */
const UNTITLED: string = '未命名会话';

/** 时间未知时的摘要前缀（不显示「Invalid Date」之类机器味文案）。 */
const UNKNOWN_TIME: string = '时间未知';

/** 工具调用摘要前缀（详情页据此识别「这是工具行」的视觉标记）。 */
const TOOL_PREFIX: string = '🔧 ';

/** 数字兜底：非有限数字 / 负数 → 0（`messageCount` 只用于展示，不必区分「缺」与「0」）。 */
function countOf(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

/** 两位补零（日期格式化用）。 */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

/** 文本归一：统一换行、去掉首尾空白（**不改中间内容**，会话正文要原样可读）。 */
function normalizeText(text: string): string {
  if (typeof text !== 'string' || text.length === 0) {
    return '';
  }
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

/** 标题归一：非空字符串直接用；否则回落「未命名会话」（列表行不能没有字）。 */
function normalizeTitle(value: string | undefined): string {
  if (typeof value === 'string') {
    const text: string = value.trim();
    if (text.length > 0) {
      return text;
    }
  }
  return UNTITLED;
}

/**
 * 种类归一（**纯读侧**，绝不写回文件）：
 * - `dots`（忽略大小写与首尾空白）→ `'dots'`；
 * - 缺字段 / 空串 / `chat` / 任何未知值 → `'cloud'`。
 *
 * 历史索引行没有 `kind`，设计稿存储侧用 `chat` 表示纯云端对话；两种都归到 `'cloud'`，
 * 这样分段切换不会因为一条脏数据把会话藏起来（fail-open 到默认段，而不是丢行）。
 */
function normalizeChatKind(value: string | undefined): ChatKind {
  if (typeof value === 'string' && value.trim().toLowerCase() === 'dots') {
    return 'dots';
  }
  return 'cloud';
}

/** 按行切分 JSONL（空串 → 空数组；不做 trim，交给调用方逐行处理）。 */
function splitJsonl(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }
  return text.split('\n');
}

/** ISO 字符串 → 毫秒（解析不到返回 -1）。 */
function timeValue(iso: string): number {
  if (typeof iso !== 'string' || iso.length === 0) {
    return -1;
  }
  const millis: number = Date.parse(iso);
  if (!Number.isFinite(millis)) {
    return -1;
  }
  return millis;
}

/** 小写化（非字符串 → 空串；`filterChats` / `sortChats` 共用）。 */
function lowerOf(text: string): string {
  return typeof text === 'string' ? text.toLowerCase() : '';
}

/**
 * 事件时间（Unix 毫秒）→ ISO 8601（UTC）。
 *
 * 存机器可读值而不是「HH:MM」：详情页当前不展示时间（省空间），但保留原始时间便于以后加
 * 「按天分组」，也避免在纯逻辑层引入时区换算（跨机时区不同会让排序与展示不一致）。
 */
function isoAt(time: number | undefined): string {
  if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0) {
    return '';
  }
  const date: Date = new Date(time);
  const millis: number = date.getTime();
  if (Number.isNaN(millis)) {
    return '';
  }
  return date.toISOString();
}

/**
 * epoch 毫秒 → ISO 8601（UTC），与 `chats/index.jsonl` 里 `updatedAt` 的写法**同一个形状**。
 *
 * 声明只有 `createdAt`（整数毫秒），列表排序 / 摘要都读 `updatedAt` 字符串，所以合并时在**这里**
 * 换算一次（`toISOString()` 与插件侧 `exportChats.ts` 的 `new Date().toISOString()` 同形）。
 * 非法输入返回空串（页面回落「时间未知」），绝不抛。
 */
function isoFromEpochMs(millis: number): string {
  if (typeof millis !== 'number' || !Number.isFinite(millis) || millis < 0) {
    return '';
  }
  const date: Date = new Date(millis);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toISOString();
}

/**
 * `user/message` 的**来源白名单**（导出侧与读侧共用同一条口径）。
 *
 * 只有真人打字产生的 origin 才该出现在这里。真实会话普查（2595 个会话）里 `data.source.kind`
 * 有 19 种，其余 `time-context` / `schedule` / `skill-catalog` / `runtime-context` 等（等等）都是
 * DSH 注入的上下文。**每加一个成员就等于让它变成用户可见的「我」的气泡**，所以加成员必须是
 * 有意的决定，不能顺手加。
 */
export const USER_MESSAGE_SOURCE_ALLOW: string[] = ['user'];

/**
 * 来源标记里的 `kind`（只读这一个字段；缺字段 / 非字符串 → 空串，绝不抛）。
 *
 * 只给 `isUserAuthoredSource()` 用：成员判定只写在那个谓词里，这里不复制第二份。
 */
function sourceKindOf(source: ChatEventSource | null | undefined): string {
  if (source === undefined || source === null) {
    return '';
  }
  if (typeof source !== 'object') {
    return '';
  }
  const kind: string | undefined = source.kind;
  if (typeof kind !== 'string') {
    return '';
  }
  return kind.trim();
}

/**
 * 这条 `user/message` 的来源是否「真人写的」——**白名单**，fail-closed。
 *
 * 导出侧只发布「source 缺失」或白名单内的 kind；读侧用同一条白名单兜已发布/已提交的旧转录
 * （黑名单只挡得住 `runtime-context` 一种，其余合成分录会被画成「我」的气泡）：
 * - `source` 缺失 / `null` / 非对象 → **是**（旧版本转录根本不写 source，不能因此整段丢失）；
 * - `source` 是对象但 `kind` 不是字符串（含缺字段）→ **不是**（来源不明就 fail-closed）；
 * - `kind.trim()` 命中 `USER_MESSAGE_SOURCE_ALLOW` → 是；其余一律不是（大小写敏感）。
 *
 * 判断收口在这里：`toMessages` 只把 `data.source` 传进来，不自己拆形状；任何 JSON 形状都不抛。
 */
export function isUserAuthoredSource(source: ChatEventSource | null | undefined): boolean {
  if (source === undefined || source === null) {
    return true;
  }
  if (typeof source !== 'object') {
    return true;
  }
  const kind: string = sourceKindOf(source);
  if (kind.length === 0) {
    return false;
  }
  return USER_MESSAGE_SOURCE_ALLOW.indexOf(kind) >= 0;
}

/**
 * `data.source.rpcId` → `ChatMessage.promptId`（已完成投递的对账键；纯形状拆分，不做白名单判断）。
 *
 * 调用方（`toMessages`）必须先用 `isUserAuthoredSource()` 把关；这里只回答「形状里有没有可用的键」：
 * `source` 是非数组对象、且 `rpcId` 是字符串、且 `trim()` 非空 —— 三条全满足才返回值，
 * **逐字保留**（trim 只用于判空，与键的相等比较是精确匹配）。其余一切形状返回 `undefined`，
 * 调用方据此不写 `promptId` 字段。任何 JSON 形状都不抛。
 */
function promptIdOf(source: ChatEventSource | null | undefined): string | undefined {
  if (source === undefined || source === null || typeof source !== 'object' || Array.isArray(source)) {
    return undefined;
  }
  const rpcId: string | undefined = source.rpcId;
  if (typeof rpcId !== 'string' || rpcId.trim().length === 0) {
    return undefined;
  }
  return rpcId;
}

/**
 * 内容字段 → 可读文本：**同时支持 string 与 `[{type:'text',text}]` 两种形态**。
 *
 * 数组形态**只拼 `type === 'text'` 的段**：`reasoning` 是模型私有推理，把它当正文就是本缺陷
 * （真机 `seq=15` 的 `[reasoning, tool-call]` 被画成一条助手消息、`seq=22` 的推理排在正文之前）。
 * 其它类型的段连 `text` 字段都不读，所以任何形态的输入都不会抛。
 */
function contentText(content: string | ChatPart[] | null | undefined): string {
  if (typeof content === 'string') {
    return normalizeText(content);
  }
  if (content === undefined || content === null) {
    return '';
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (let index = 0; index < content.length; index++) {
      const part: ChatPart | null | undefined = content[index];
      if (part === null || part === undefined) {
        continue;
      }
      // 先看类型、再看文本：非 text 段（reasoning / tool-call / image / 未知）直接跳过且不读 text。
      if (part.type !== 'text') {
        continue;
      }
      if (typeof part.text !== 'string' || part.text.length === 0) {
        continue;
      }
      parts.push(part.text);
    }
    return normalizeText(parts.join('\n'));
  }
  return '';
}

/** 助手类消息取文本：优先 `data.message.content`，再回落 `data.content`。 */
function messageText(data: ChatEventData | null): string {
  if (data === null) {
    return '';
  }
  const message: ChatMessagePayload | null = data.message === undefined ? null : data.message;
  if (message !== null) {
    const inner: string = contentText(message.content);
    if (inner.length > 0) {
      return inner;
    }
  }
  return contentText(data.content);
}

// ---------------------------------------------------------------- 列表：解析 / 排序 / 过滤

/**
 * 折叠 `chats/index.jsonl`（mod-chat-hide，`docs/CHAT-DELETE-DESIGN.md` §11.3 / §12）。
 *
 * 全函数：任意行序列都有确定结果，坏行只计数、绝不抛。
 * 1. 普通行：同 id 取最后一行（行序即追加序），**只更新内容投影、永不改变 hidden**；
 * 2. `op:"archive"`（带 `deletedAt` 毫秒）：`(ts,seq)` 严格新于当前标记才隐藏；
 * 3. `op:"unarchive"`（带 `ts`，格式兼容、本模块不产生）：严格更新才恢复可见；
 * 4. 坏行 / 未知 op 只 `errors++`；返回顺序 = id 首次出现顺序（排序交给 `sortChats`）。
 */
export function foldChatIndex(jsonlText: unknown): ChatIndexFold {
  const text: string = typeof jsonlText === 'string' ? jsonlText : '';
  const byId: Map<string, ChatIndexEntry> = new Map<string, ChatIndexEntry>();
  const states: Map<string, ChatFoldState> = new Map<string, ChatFoldState>();
  const order: string[] = [];
  let errors: number = 0;
  const lines: string[] = splitJsonl(text);
  for (let index = 0; index < lines.length; index++) {
    const line: string = lines[index].trim();
    if (line.length === 0) {
      continue;
    }
    let raw: RawIndexLine | null = null;
    try {
      raw = JSON.parse(line) as RawIndexLine | null;
    } catch {
      errors++;
      continue;
    }
    if (raw === null || typeof raw !== 'object') {
      errors++;
      continue;
    }
    const id: string = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (id.length === 0) {
      errors++;
      continue;
    }
    if (raw.op !== undefined) {
      const op: string = raw.op === 'archive' || raw.op === 'unarchive' ? raw.op : '';
      const rawMillis: number | undefined = op === 'archive'
        ? raw.deletedAt
        : (raw.ts !== undefined ? raw.ts : raw.deletedAt);
      const ts: number = typeof rawMillis === 'number' && Number.isFinite(rawMillis) &&
        Number.isInteger(rawMillis) && rawMillis >= 0 ? rawMillis : -1;
      const safeId: boolean = id.length <= 200 && id !== '.' && id !== '..' && HIDE_ID_PATTERN.test(id);
      if (op.length === 0 || !safeId || ts < 0) {
        errors++;
        continue;
      }
      const seq: number = index + 1;
      const current: ChatFoldState | undefined = states.get(id);
      const at: ChatFoldMarker = current === undefined ? { ts: -1, seq: -1 } : current.at;
      if (ts > at.ts || (ts === at.ts && seq > at.seq)) {
        states.set(id, { hidden: op === 'archive', at: { ts: ts, seq: seq } });
      }
      continue;
    }
    if (!byId.has(id)) {
      order.push(id);
    }
    const entry: ChatIndexEntry = {
      id: id,
      title: normalizeTitle(raw.title),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.trim() : '',
      messageCount: countOf(raw.messageCount),
      sha256: typeof raw.sha256 === 'string' ? raw.sha256.trim() : '',
      kind: normalizeChatKind(raw.kind)
    };
    // 后写覆盖：只追加文件里「最后一行」才是该 id 的最新内容投影；这里刻意不碰 states。
    byId.set(id, entry);
  }
  const entries: ChatIndexEntry[] = [];
  for (let index = 0; index < order.length; index++) {
    const state: ChatFoldState | undefined = states.get(order[index]);
    if (state !== undefined && state.hidden) {
      continue;
    }
    const entry: ChatIndexEntry | undefined = byId.get(order[index]);
    if (entry !== undefined) {
      entries.push(entry);
    }
  }
  const hiddenIds: string[] = [];
  states.forEach((state: ChatFoldState, id: string): void => {
    if (state.hidden) {
      hiddenIds.push(id);
    }
  });
  return { entries: entries, hiddenIds: hiddenIds, errors: errors };
}

/** 解析索引：只把可见条目交给列表页；隐藏判定收口在 `foldChatIndex`。 */
export function parseChatIndex(jsonlText: string): ChatIndexParse {
  const folded: ChatIndexFold = foldChatIndex(jsonlText);
  return { entries: folded.entries, errors: folded.errors };
}

// ---------------------------------------------------------------- 声明（mod-chat-declaration）

/**
 * 解析一批声明文件正文（`chat-declarations/*.json`），坏文本只计数、绝不抛。
 *
 * 顺序 = 传入顺序（调用方按文件名字节序传进来，因此结果是确定的）；同一 id 出现两次时这里**不去重**
 * （去重属于合并，见 `mergeDeclaredRows`：导出条目胜出、声明之间先到先得）。
 *
 * 计数是给人看的诊断事实：一条读不懂的声明会被电脑端忽略（`E_DECLARATION_INVALID`），
 * 平板不能因此整页失败 —— 少一行声明，绝不少整张列表。
 */
export function parseDeclarationTexts(texts: string[]): DeclarationParse {
  const rows: DeclarationRow[] = [];
  let errors: number = 0;
  const list: string[] = Array.isArray(texts) ? texts : [];
  for (let index = 0; index < list.length; index++) {
    const text: string = typeof list[index] === 'string' ? list[index] : '';
    const doc = parseDeclaration(text);
    if (doc === null) {
      errors++;
      continue;
    }
    rows.push({ id: doc.id, title: doc.title, kind: doc.kind, createdAt: doc.createdAt });
  }
  return { rows: rows, errors: errors };
}

/** 只要行、不要计数的读法（`parseDeclarationTexts(...).rows` 的同义词）。 */
export function parseDeclarations(texts: string[]): DeclarationRow[] {
  return parseDeclarationTexts(texts).rows;
}

/**
 * 把声明行并进 `chats/index.jsonl` 的条目（**union by id**）。
 *
 * 规则（顺序即优先级）：
 * 1. 导出条目永远胜出：`chats/index.jsonl` 里已经有这个 id ⇒ 声明行被丢弃（一份真实会话的载荷
 *    比一条声明权威；这也保证声明不会把已经到达的会话行「降级」成待建）；
 * 2. 声明之间同 id 先到先得（同一份声明被复制成两个文件时不产生两行）；
 * 3. 声明行的字段：`kind` 由声明映射（`chat` → `cloud`、`dots` → `dots`），`preset` 由声明自己的
 *    `kind` 派生（准入时派生，与 `filterChatPreset` 同一条规则），`updatedAt` 由 `createdAt`
 *    换算成与索引同一个 ISO 形状，`messageCount` 0、`sha256` ''，并带上 `declared` 标记 +
 *    逐字现状句 `DECLARED_DETAIL`。
 *
 * 纯函数：不改入参、不抛；`entries` / `rows` 不是数组时按空处理。
 */
export function mergeDeclaredRows(
  entries: ChatIndexEntry[],
  rows: DeclarationRow[]
): ChatIndexEntry[] {
  const list: ChatIndexEntry[] = Array.isArray(entries) ? entries : [];
  const merged: ChatIndexEntry[] = list.slice();
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < list.length; index++) {
    const entry: ChatIndexEntry | null = list[index];
    if (entry === null || entry === undefined) {
      continue;
    }
    if (typeof entry.id === 'string' && entry.id.length > 0) {
      seen[entry.id] = true;
    }
  }
  const declaredRows: DeclarationRow[] = Array.isArray(rows) ? rows : [];
  for (let index = 0; index < declaredRows.length; index++) {
    const declared: DeclarationRow | null = declaredRows[index];
    if (declared === null || declared === undefined) {
      continue;
    }
    if (typeof declared.id !== 'string' || declared.id.length === 0) {
      continue;
    }
    if (seen[declared.id] === true) {
      continue; // 导出条目胜出
    }
    seen[declared.id] = true;
    const preset: ChatSessionPreset = declared.kind === 'dots' ? 'dots' : 'chat';
    merged.push({
      id: declared.id,
      title: normalizeTitle(declared.title),
      updatedAt: isoFromEpochMs(declared.createdAt),
      messageCount: 0,
      sha256: '',
      kind: preset === 'dots' ? 'dots' : 'cloud',
      preset: preset,
      declared: true,
      detail: DECLARED_DETAIL
    });
  }
  return merged;
}

/**
 * 一条**声明**的 preset（`dots` → `dots`，其余 → `chat`；没有这条声明 → `other`）。
 *
 * 与 `mergeDeclaredRows` 里 `declared.kind === 'dots' ? 'dots' : 'chat'` 是**同一个映射**：
 * 声明的 `kind` 是平板自己写下的权威事实（不是 `chats/index.jsonl` 的第二来源），
 * 所以这里可以读它；详情页要判断「一条还没发布的会话是什么种类」时只走这个入口，
 * 页面与 store 都不自己比较 `kind`（`chatHideWriteScope` 的 WS-09 会拦）。
 */
export function declaredPresetOf(rows: DeclarationRow[], id: string): ChatSessionPreset {
  const declaredRows: DeclarationRow[] = Array.isArray(rows) ? rows : [];
  for (let index = 0; index < declaredRows.length; index++) {
    const declared: DeclarationRow = declaredRows[index];
    if (declared.id === id) {
      return declared.kind === 'dots' ? 'dots' : 'chat';
    }
  }
  return 'other';
}

/**
 * 排序（返回新数组，**不改入参**）。
 *
 * - `updated`（默认）：`updatedAt` 新的在前；时间相同 → 保持输入顺序（稳定）；
 *   无法解析的时间排最后（`-1`），不因为一条坏数据把整个列表打乱；
 * - `title`：小写标题字典序；标题相同 → 保持输入顺序。
 *
 * 稳定性由装饰项里的 `index` 显式保证（不依赖引擎的 `Array#sort` 是否稳定）。
 */
export function sortChats(entries: ChatIndexEntry[], mode: 'updated' | 'title'): ChatIndexEntry[] {
  const list: ChatIndexEntry[] = Array.isArray(entries) ? entries : [];
  const keyed: SortEntry[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry: ChatIndexEntry | null = list[index];
    if (entry === null) {
      continue;
    }
    keyed.push({
      entry: entry,
      index: index,
      key: timeValue(entry.updatedAt),
      text: lowerOf(entry.title)
    });
  }
  const byTitle: boolean = mode === 'title';
  keyed.sort((left: SortEntry, right: SortEntry): number => {
    if (byTitle) {
      if (left.text < right.text) {
        return -1;
      }
      if (left.text > right.text) {
        return 1;
      }
      return left.index - right.index;
    }
    if (left.key !== right.key) {
      // 新的在前：key 大的先出
      return right.key - left.key;
    }
    return left.index - right.index;
  });
  const sorted: ChatIndexEntry[] = [];
  for (let index = 0; index < keyed.length; index++) {
    sorted.push(keyed[index].entry);
  }
  return sorted;
}

/**
 * 标题子串过滤（大小写不敏感，**只匹配标题**，与列表行展示的信息一致）。
 *
 * 空查询（或全空白）→ 返回全部（返回副本，调用方可以放心改）。
 */
export function filterChats(entries: ChatIndexEntry[], query: string): ChatIndexEntry[] {
  const list: ChatIndexEntry[] = Array.isArray(entries) ? entries : [];
  const needle: string = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (needle.length === 0) {
    return list.slice();
  }
  const matched: ChatIndexEntry[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry: ChatIndexEntry | null = list[index];
    if (entry === null) {
      continue;
    }
    if (lowerOf(entry.title).indexOf(needle) >= 0) {
      matched.push(entry);
    }
  }
  return matched;
}

// ---------------------------------------------------------------- 按时间分组（b63b，demo §9）

/**
 * 时间分组的一组（`groupChatsByTime` 的元素）：`label` 是组标题（逐字 demo 标签），
 * `chats` 是这一组里要渲染的行（顺序 = 输入顺序、一个不丢、一个不重），`key` 是稳定的
 * 英文键（页面 `ForEach` 的 key 生成只认它，不拿中文标题当身份）。
 */
export interface ChatTimeGroup {
  key: string;
  label: string;
  chats: ChatIndexEntry[];
}

/**
 * 分组的六个桶（下标即组输出顺序）。
 *
 * 前四个标签与顺序逐字照 demo：`docs/CHAT-DEMO-INTEGRATION.md:264`（§9.1「会话列表形状」）
 * —— 今天 / 昨天 / 7 天内 / 30 天内，组标题 + 行。其后两桶是 §9 **未写**的尾部，本批的决定
 * 明写在此（不冒充 demo 标签）：超过 30 天的行若硬塞进「30 天内」是说假话、若丢弃则违反
 * 「摊平分组 ≡ 输入」这条不变量，故单列「更早」；连日期都读不出的行（空 / 非法 `updatedAt`）
 * 单列尾桶「时间未知」，词与本模块摘要的 `UNKNOWN_TIME` 同一份（不另造第二套词表，
 * 也与 `sortChats` 把坏时间排最后的尾巴对齐）。
 */
const TIME_GROUP_KEYS: string[] = ['today', 'yesterday', 'last7', 'last30', 'older', 'unknown'];
const TIME_GROUP_LABELS: string[] = [
  '今天',
  '昨天',
  '7 天内',
  '30 天内',
  '更早',
  UNKNOWN_TIME
];
/** 尾桶下标（时间读不出来时去这里，永远是最后一桶）。 */
const TIME_GROUP_UNKNOWN: number = 5;

/** 本地年月日 → 日序号（用 UTC 承载算术：DST 切换不会让相邻日序号差出 2 或 0）。 */
function localDaySerial(year: number, monthIndex: number, day: number): number {
  return Math.floor(Date.UTC(year, monthIndex, day) / 86400000);
}

/**
 * 墙钟年月日是否真存在（月 13 / 日 40 / 25 点不是日期）：造出来再拆回去对一遍，
 * 对不上即不存在。存在返回日序号，不存在返回 NaN（调用方归「时间未知」）。
 */
function wallDaySerial(year: number, month: number, day: number, hour: number, minute: number): number {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return NaN;
  }
  const millis: number = Date.UTC(year, month - 1, day);
  const check: Date = new Date(millis);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day) {
    return NaN;
  }
  return Math.floor(millis / 86400000);
}

/**
 * 一条 `updatedAt` 的**本地日序号**（读不出返回 NaN），口径与 `formatChatTime` 逐条对齐：
 * - 带时区标记（`Z` / `±HH:MM`）→ 是真实时刻，`Date.parse` 后取**本机时区**年月日
 *   （东八区凌晨的会话在 UTC 里还是前一天，分组必须跟展示走，不能按 UTC 日切桶）；
 * - 不带时区标记 → 记录者墙钟，墙钟日期本身即本地日（不做时区换算，与原样展示同口径）；
 * - 带标记却解析不了 → 退回墙钟日期（同 `formatChatTime` 的回落）；再不行即 NaN。
 * - 无墙钟形状的其它可解析串 → `Date.parse` 取本地年月日（同 `formatChatTime` 的兜底路径）。
 */
function daySerialOfIso(iso: string): number {
  const text: string = typeof iso === 'string' ? iso.trim() : '';
  if (text.length === 0) {
    return NaN;
  }
  const wall: RegExpExecArray | null = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(text);
  const zoned: boolean = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  if (wall !== null && !zoned) {
    return wallDaySerial(Number(wall[1]), Number(wall[2]), Number(wall[3]),
      Number(wall[4]), Number(wall[5]));
  }
  const millis: number = Date.parse(text);
  if (Number.isFinite(millis)) {
    const date: Date = new Date(millis);
    return localDaySerial(date.getFullYear(), date.getMonth(), date.getDate());
  }
  if (wall !== null) {
    return wallDaySerial(Number(wall[1]), Number(wall[2]), Number(wall[3]),
      Number(wall[4]), Number(wall[5]));
  }
  return NaN;
}

/**
 * 按时间分组（纯函数：新数组、不改入参、不抛；不重排）。
 *
 * 桶界定锚的是**日历日整数差** `todaySerial - entrySerial`（两端都是各自的本地日序号），
 * 不是「距今多少小时」：`now` 是 00:30 时，昨晚 23:59 只有半小时远、仍然是「昨天」——
 * 标题说的是日期不是时长，与行内显示的时间在午夜两侧严格同口径。
 * - 差 ≤ 0 → 今天（**未来时间戳钳到首桶**：demo 未定义「未来」组，本批不新造标签，
 *   时钟偏差/导出方写出未来时刻时，行留在第一组照常可见，绝不丢行）；
 * - 差 = 1 → 昨天；
 * - 差 2..7 → 7 天内；差 8..30 → 30 天内；差 ≥ 31 → 更早；读不出的日期 → 时间未知（尾桶）。
 *
 * 顺序契约：组按上面 demo 的顺序出（与行在输入里谁先出现无关），组内行**保持输入顺序**
 * （本函数不重排）。页面三处入口都先 `sortChats(...,'updated')` 再喂进来，所以组内
 * 自然是更新的在前；若将来有页面按标题序喂入，组内会跟着标题序——那是调用方的不变量，
 * 不是本函数的活：调用方须保证输入已按 `updated` 倒序（现行三处入口都满足）。
 * 其余口径与 `sortChats` / `filterChats` 一致：非数组 → `[]`，空行跳过，重复行原样保留
 * （不去重）；声明行与导出行同走 `updatedAt`（声明的已由 `mergeDeclaredRows` 换算成同形状
 * ISO，`createdAt` 非法者为 '' → 落尾桶，与缺时间的导出行同一待遇）。
 * 空组不出现（没有行的桶连标题一起不出）；`nowMs` 非法时回落 `Date.now()`
 * （与 `model/syncStatusLine` 等既有纯模型的注入时钟口径一致）。
 */
export function groupChatsByTime(
  entries: ChatIndexEntry[],
  nowMs: number = Date.now()
): ChatTimeGroup[] {
  const list: ChatIndexEntry[] = Array.isArray(entries) ? entries : [];
  const now: number = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const nowDate: Date = new Date(now);
  const todaySerial: number = Number.isFinite(nowDate.getTime())
    ? localDaySerial(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate())
    : NaN;
  const buckets: ChatIndexEntry[][] = [[], [], [], [], [], []];
  for (let index = 0; index < list.length; index++) {
    const entry: ChatIndexEntry | null = list[index];
    if (entry === null || entry === undefined) {
      continue;
    }
    const serial: number = daySerialOfIso(entry.updatedAt);
    let bucket: number = TIME_GROUP_UNKNOWN;
    if (Number.isFinite(serial) && Number.isFinite(todaySerial)) {
      const diff: number = todaySerial - serial;
      if (diff <= 0) {
        bucket = 0;
      } else if (diff === 1) {
        bucket = 1;
      } else if (diff <= 7) {
        bucket = 2;
      } else if (diff <= 30) {
        bucket = 3;
      } else {
        bucket = 4;
      }
    }
    buckets[bucket].push(entry);
  }
  const groups: ChatTimeGroup[] = [];
  for (let index = 0; index < buckets.length; index++) {
    if (buckets[index].length === 0) {
      continue;
    }
    groups.push({
      key: TIME_GROUP_KEYS[index],
      label: TIME_GROUP_LABELS[index],
      chats: buckets[index]
    });
  }
  return groups;
}

// ---------------------------------------------------------------- 会话 preset（云端对话准入）

/** session.jsonl 里只声明 preset 投影要用的键；其它行内容一概不读。 */
interface SessionPresetLine {
  type?: string;
  agentPreset?: string;
  data?: { agentPreset?: string } | null;
}

/** 只有字面量 `'chat'` / `'dots'` 算云端 preset：大小写 / 空白 / 别名都不放宽。 */
function presetOf(value: unknown): ChatSessionPreset {
  if (value === 'chat') {
    return 'chat';
  }
  return value === 'dots' ? 'dots' : 'other';
}

/**
 * 从 `chats/<id>/session.jsonl` **原文**投影最终 agentPreset（纯函数、坏行跳过、不抛）。
 *
 * 与 DSH 的 `agentPreset` 投影同口径：header 首行的 `agentPreset` 给初值，
 * 后续 `agent-preset/selected` 事件按顺序覆盖；缺 header / 值非法 / 空输入 → `other`。
 * 这是判定「是不是云端会话、属于哪种云端会话」的**唯一**来源；`chats/index.jsonl` 的 `kind`
 * 与 `meta.json` 都没有这个事实，不能拿来分段（mod-app-three-kind）。
 */
export function sessionPresetOf(sessionJsonl: string): ChatSessionPreset {
  const text: string = typeof sessionJsonl === 'string' ? sessionJsonl : '';
  let current: ChatSessionPreset = 'other';
  let sawHeader: boolean = false;
  const lines: string[] = splitJsonl(text);
  for (let index = 0; index < lines.length; index++) {
    const line: string = lines[index].trim();
    if (line.length === 0) {
      continue;
    }
    let raw: SessionPresetLine | null = null;
    try {
      raw = JSON.parse(line) as SessionPresetLine | null;
    } catch {
      continue;
    }
    if (raw === null || typeof raw !== 'object') {
      continue;
    }
    if (raw.type === 'session') {
      sawHeader = true;
      current = presetOf(raw.agentPreset);
      continue;
    }
    if (raw.type === 'agent-preset/selected') {
      const data: { agentPreset?: string } | null =
        raw.data === undefined ? null : raw.data;
      current = presetOf(data === null ? undefined : data.agentPreset);
    }
  }
  return sawHeader ? current : 'other';
}

/**
 * allow-list：只保留 preset 恰好为 `chat` / `dots` 的条目（两种云端种类都要可见）；
 * 缺映射 / `other` / 未知 id 一律丢弃。工作会话即使被误写进索引也不会渲染，
 * 因此没有可点的行、也就没有可隐藏的目标。
 *
 * mod-chat-declaration（b40）：**声明行**没有 `chats/<id>/session.jsonl`，所以投影必然是 `other`。
 * 它的 preset 来自声明自己的 `kind`（`mergeDeclaredRows` 在准入时派生），这是**证据**而不是猜测：
 * 声明是平板写下的两值白名单事实。因此本函数在「投影为 chat/dots」之外，只对
 * `declared === true` 且自带 chat/dots preset 的行放行；**没有声明、也没有可读 session 的行
 * 仍然被丢弃**（fail-closed 不变）。声明行不会因为这里放行就被当成真实会话载荷 ——
 * 读载荷的 `loadChat` 只认 `chats/<id>/{meta,session}.json`。
 *
 * mod-app-three-kind：准入时把投影 preset 派生到条目的 `preset` 字段，并把 `kind` 同步成投影
 * 对应的分段（`chat` → `cloud`、`dots` → `dots`）。`chats/index.jsonl` 的 `kind` 只是第二来源，
 * 与投影冲突时**投影胜出**；这里从不按 `kind` 放行，所以索引谎称 `kind:'dots'` 的工作会话
 * 仍会被丢掉（工作种类永不可见）。
 */
export function filterChatPreset(
  entries: ChatIndexEntry[],
  presetById: Record<string, ChatSessionPreset>
): ChatIndexEntry[] {
  const list: ChatIndexEntry[] = Array.isArray(entries) ? entries : [];
  const presets: Record<string, ChatSessionPreset> =
    presetById === null || presetById === undefined ? {} : presetById;
  const kept: ChatIndexEntry[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry: ChatIndexEntry | null = list[index];
    if (entry === null || entry === undefined) {
      continue;
    }
    const projected: ChatSessionPreset | undefined = presets[entry.id];
    // 投影（session.jsonl）优先；只有「带声明标记且自带合法 preset」的行才用声明自己的事实。
    const declaredPreset: ChatSessionPreset | undefined =
      entry.declared === true ? entry.preset : undefined;
    const preset: ChatSessionPreset =
      projected === 'chat' || projected === 'dots'
        ? projected
        : (declaredPreset === 'chat' || declaredPreset === 'dots' ? declaredPreset : 'other');
    if (preset === 'chat' || preset === 'dots') {
      // 返回新对象，不改调用方入参；分段事实只来自投影 / 声明的 kind，不来自索引行的 kind。
      const admitted: ChatIndexEntry = {
        id: entry.id,
        title: entry.title,
        updatedAt: entry.updatedAt,
        messageCount: entry.messageCount,
        sha256: entry.sha256,
        kind: preset === 'dots' ? 'dots' : 'cloud',
        preset: preset
      };
      // 声明行的现状句必须跟着行走（页面只渲染 `detail`，不自己拼句子）。
      if (entry.declared === true) {
        admitted.declared = true;
        admitted.detail = typeof entry.detail === 'string' ? entry.detail : DECLARED_DETAIL;
      }
      kept.push(admitted);
    }
  }
  return kept;
}

/**
 * 分段过滤（页面与面板的唯一分组入口）：段归属只认 `filterChatPreset` 派生的 `preset`，
 * `chat` → `cloud`、`dots` → `dots`；`other` / 缺字段 → 两段都不收（工作会话永不出现）。
 *
 * **不读 `chats/index.jsonl` 的 `kind`**：索引行即使写成 `kind:'cloud'`，投影为 dots 仍进 dots 段；
 * 索引行即使写成 `kind:'dots'`，投影为 other 仍被丢弃。投影是唯一真相（mod-app-three-kind）。
 */
export function filterBySegment(
  entries: ChatIndexEntry[],
  segment: ChatKind
): ChatIndexEntry[] {
  const list: ChatIndexEntry[] = Array.isArray(entries) ? entries : [];
  const matched: ChatIndexEntry[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry: ChatIndexEntry | null = list[index];
    if (entry === null || entry === undefined) {
      continue;
    }
    const preset: ChatSessionPreset | undefined = entry.preset;
    const inSegment: boolean = (segment === 'cloud' && preset === 'chat') ||
      (segment === 'dots' && preset === 'dots');
    if (inSegment) {
      matched.push(entry);
    }
  }
  return matched;
}

// ---------------------------------------------------------------- 详情：事件流 → 消息

/**
 * 明文事件流 → 可读消息列表。
 *
 * 支持的内容形态（`docs/RESEARCH-session-import.md` §3.2 实测）：
 * 1. `content` 是 **string**（旧版本 / 单段文本）；
 * 2. `content` 是 **数组** `[{type:'text',text:'…'}, …]`（当前版本；**只拼 `type === 'text'` 的段**：
 *    `reasoning` 是模型私有推理，`tool-call` / `image` / 未知段也不是正文 —— 一律跳过且不读其 `text`）。
 *
 * 两类事件在这一层被丢弃（只 `skipped++`，不产出任何行）。导出侧已经在收紧，但**已经发布/提交的
 * 转录里仍然带着**这些内容，读侧兜不住就等于永远兜不住：
 * - `system/message`：DSH 的**系统提示词**是内部指令，详情页永远不给终端用户看（真机 3035 字符）；
 * - `user/message` 且来源**不在白名单**（`isUserAuthoredSource()` 为假）：只有 `data.source` 缺失或
 *   `kind:"user"` 才是用户自己打的字；`time-context` / `schedule` / `skill-catalog` / `runtime-context`
 *   等（等等）是 DSH 注入的上下文（工作目录、系统提醒、技能目录…），画成用户气泡会让用户以为
 *   自己在跟机器对话。
 *
 * 工具调用只留一行 `🔧 <name>`：参数与结果里常含绝对路径、命令输出、大段文件内容，
 * 列表/详情页把它们铺开会淹没对话本身（脱敏是上传侧的责任，见 `docs/CHAT-SYNC.md` §7）。
 */
export function toMessages(jsonlText: string): ChatMessageParse {
  const messages: ChatMessage[] = [];
  let skipped: number = 0;
  const lines: string[] = splitJsonl(jsonlText);
  for (let index = 0; index < lines.length; index++) {
    const line: string = lines[index].trim();
    if (line.length === 0) {
      continue;
    }
    let raw: ChatEvent | null = null;
    try {
      raw = JSON.parse(line) as ChatEvent | null;
    } catch {
      skipped++;
      continue;
    }
    if (raw === null || typeof raw !== 'object') {
      skipped++;
      continue;
    }
    const type: string = typeof raw.type === 'string' ? raw.type : '';
    const data: ChatEventData | null = raw.data === undefined ? null : raw.data;
    const at: string = isoAt(raw.time);

    if (type === 'user/message') {
      // 合成来源不是用户说的话（真机 seq=12 被画成含 `<system-reminder>` 的用户气泡）：
      // 已发布的转录里仍有 time-context / skill-catalog / runtime-context 等，读侧按白名单一律丢弃。
      const source: ChatEventSource | null | undefined = data === null ? null : data.source;
      if (!isUserAuthoredSource(source)) {
        skipped++;
        continue;
      }
      const text: string = contentText(data === null ? null : data.content);
      if (text.length === 0) {
        skipped++;
        continue;
      }
      const message: ChatMessage = { role: 'user', text: text, at: at };
      // 白名单已在上面通过；rpcId 形状合格（非数组对象 / 非空字符串）才原样带成 promptId，
      // 供页面按 tp-id 退场本地乐观气泡。旧行没有 source/rpcId 时字段缺席，行为与以前一致。
      const promptId: string | undefined = promptIdOf(source);
      if (promptId !== undefined) {
        message.promptId = promptId;
      }
      messages.push(message);
      continue;
    }

    if (type === 'assistant/message') {
      const text: string = messageText(data);
      if (text.length === 0) {
        skipped++;
        continue;
      }
      messages.push({ role: 'assistant', text: text, at: at });
      continue;
    }

    if (type === 'tool/call') {
      const rawName: string = data !== null && typeof data.name === 'string' ? data.name.trim() : '';
      const name: string = rawName.length > 0 ? rawName : '未知工具';
      messages.push({ role: 'tool', text: TOOL_PREFIX + name, at: at, toolName: name });
      continue;
    }

    if (type === 'system/message') {
      // DSH 的系统提示词是内部指令（真机 seq=10，3035 字符）：详情页永远不展示，一行都不产出。
      // `ChatRole` 的 `system` 分支只为类型 / `roleLabel()` 保留，`toMessages()` 不再产生该角色。
      skipped++;
      continue;
    }

    // 兜底：`developer/message` 等其它 `*​/message` 事件有正文就展示，不假装是助手消息
    if (type.endsWith('/message')) {
      const text: string = messageText(data);
      if (text.length === 0) {
        skipped++;
        continue;
      }
      messages.push({ role: 'other', text: text, at: at });
      continue;
    }

    // usage / status / tool/result / turn/* / step/* / header 等：不展示
    skipped++;
  }
  return { messages: messages, skipped: skipped };
}

// ---------------------------------------------------------------- 本地乐观气泡对账（b60）

/**
 * 一条页面乐观本地气泡：`text` 是发送时截下的草稿原文，`id` 是发送时铸的 tp-id。
 * 没有可用 `id` 的条目（`id` 缺席 / 空串 / 纯空白）只能按文本对账（见 `reconcileLocalTexts`）；
 * 「可用」与 `promptIdOf` 同一判据：字符串且 `trim()` 非空。
 */
export interface LocalTextEntry {
  id?: string;
  text: string;
}

/**
 * 本地乐观气泡退场对账（纯函数：不做 IO、不改入参、结果确定；返回新数组，条目仍是原对象）。
 *
 * 页面发送后先把 `{id, text}` 留在本地列表；转录重读后用本函数算「还剩哪些本地条目」：
 * 1. **精确键优先**：带可用 `id`（字符串且 `trim()` 非空；纯空白 / 空串 / 缺席都算无 `id`，
 *    与 `promptIdOf` 对 `promptId` 的判据一致）的条目，当且仅当某条转录消息的 `promptId === id` 时退场。
 *    相等比较逐字进行（`trim()` 只判空，不改键本身）。键图用 `Map` 而非普通对象，避免
 *    `promptId === "__proto__"` 之类键的赋值被原型语义吞掉。
 *    被精确键命中的转录行先被消费，不再进入下一步的文本池（同一条转录行不会退场两条本地气泡）。
 * 2. **文本回退（只对无可用 `id` 的条目，含纯空白 `id`）**：本地文本用与转录文本同一个 `normalizeText` 归一后，
 *    按转录顺序消费 `role === 'user'` 的行，一次一条、一条一次（重复文本逐次退场，
 *    如本地 `[A, A]` 对转录 `[A]` 只退场第一条；`[A, B]` 对 `[B, A]` 两条都退场）。
 * 3. **带 `id` 的条目永不按文本退场。** 已知界限：已送达消息的已发布行若还没有 `rpcId`
 *    （重新导出带上该字段之前），带 `id` 的本地条目不会被同文行误退场，要等重导出后才退场；
 *    被 host 拒收（blocked）的 tp 从不 append 成转录行，同样永不退场——与「还没到」在本地不可区分，
 *    但绝不会误判为已送达。转录为空 / 无任何匹配时本地条目原样保留（重读失败的兜底安全）。
 */
export function reconcileLocalTexts(
  locals: readonly LocalTextEntry[],
  messages: readonly ChatMessage[]
): LocalTextEntry[] {
  const localList: readonly LocalTextEntry[] = Array.isArray(locals) ? locals : [];
  const messageList: readonly ChatMessage[] = Array.isArray(messages) ? messages : [];

  // 精确键集合：转录里出现过的全部可用 promptId（trim 非空才算，与 promptIdOf 同判据；
  // 键逐字保留）。键图用 Map：普通对象的 "__proto__" 等键赋值会被原型语义吞掉。
  const promptIds: Map<string, boolean> = new Map<string, boolean>();
  for (let index = 0; index < messageList.length; index++) {
    const message: ChatMessage | null = messageList[index];
    if (message === null || message === undefined) {
      continue;
    }
    if (typeof message.promptId === 'string' && message.promptId.trim().length > 0) {
      promptIds.set(message.promptId, true);
    }
  }

  // 带可用 id 的本地条目集合：用来让精确键先行消费——命中 promptId 的用户行不进文本池。
  // 纯空白 id 不入此图（按无 id 处理），其同文行因此仍可被文本回退消费。
  const localIds: Map<string, boolean> = new Map<string, boolean>();
  for (let index = 0; index < localList.length; index++) {
    const local: LocalTextEntry | null = localList[index];
    if (local === null || local === undefined) {
      continue;
    }
    if (typeof local.id === 'string' && local.id.trim().length > 0) {
      localIds.set(local.id, true);
    }
  }

  // 文本池：可供无 id 条目按文本消费的用户行（已归一），保持转录顺序。
  const textPool: string[] = [];
  for (let index = 0; index < messageList.length; index++) {
    const message: ChatMessage | null = messageList[index];
    if (message === null || message === undefined || message.role !== 'user') {
      continue;
    }
    if (typeof message.promptId === 'string' && localIds.has(message.promptId)) {
      continue; // 精确键已认领这条转录行，不再按文本重复退场另一条本地气泡。
    }
    textPool.push(normalizeText(message.text));
  }

  const remaining: LocalTextEntry[] = [];
  for (let index = 0; index < localList.length; index++) {
    const local: LocalTextEntry | null = localList[index];
    if (local === null || local === undefined) {
      continue;
    }
    if (typeof local.id === 'string' && local.id.trim().length > 0) {
      // 带可用 id：只认精确键（逐字匹配），绝不按文本回退。纯空白 id 到这里即按无 id 走文本回退。
      if (!promptIds.has(local.id)) {
        remaining.push(local);
      }
      continue;
    }
    const wanted: string = normalizeText(local.text);
    let consumed = -1;
    for (let poolIndex = 0; poolIndex < textPool.length; poolIndex++) {
      if (textPool[poolIndex] === wanted) {
        consumed = poolIndex;
        break;
      }
    }
    if (consumed >= 0) {
      textPool.splice(consumed, 1);
    } else {
      remaining.push(local);
    }
  }
  return remaining;
}

// ---------------------------------------------------------------- 展示文案

/**
 * 时间展示：`YYYY-MM-DD HH:MM`。
 *
 * 两种输入形态（插件侧 `packages/dsh-dots/src/chats/exportChats.ts` 用
 * `new Date().toISOString()` 写 `updatedAt`，所以线上数据几乎都是第一种）：
 * - **带时区标记**（`Z` 或 `±HH:MM`）→ 这是一个真实时刻，**换算到本机时区**再展示。
 *   不换算的话东八区用户会看到比实际早 8 小时的时间（会话是「刚导出的」，一眼就错）；
 * - **不带时区标记**（`2026-11-18T14:03`）→ 视为「记录者本地墙钟」，原样展示
 *   （与 `common/date.ts` 的 `formatClock` 对日程 `ts` 的口径一致）。
 *
 * 解析不到返回空串（调用方决定显示「时间未知」还是干脆不显示）。
 */
export function formatChatTime(iso: string): string {
  const text: string = typeof iso === 'string' ? iso.trim() : '';
  if (text.length === 0) {
    return '';
  }
  const wall: RegExpExecArray | null = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(text);
  const wallText: string = wall === null ? '' : `${wall[1]} ${wall[2]}:${wall[3]}`;
  // 末尾是 Z / +08:00 / -0500 → 带时区标记，需要换算到本机时区
  const zoned: boolean = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  if (!zoned && wallText.length > 0) {
    return wallText;
  }
  const millis: number = Date.parse(text);
  if (!Number.isFinite(millis)) {
    // 带时区标记却解析不了：能取到墙钟就退回墙钟，否则空串
    return wallText;
  }
  const date: Date = new Date(millis);
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

/**
 * 列表行的第二行：`2026-11-18 14:03 · 42 条消息`。
 *
 * 时间缺失 → `时间未知`；`messageCount` 非法 → `0 条消息`（**不会**出现 NaN / undefined）。
 */
export function chatSummaryLine(entry: ChatIndexEntry): string {
  let time: string = '';
  let count: number = 0;
  try {
    time = formatChatTime(entry.updatedAt);
    count = countOf(entry.messageCount);
  } catch {
    time = '';
    count = 0;
  }
  const clock: string = time.length > 0 ? time : UNKNOWN_TIME;
  return `${clock} · ${count} 条消息`;
}
