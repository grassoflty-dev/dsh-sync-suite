/**
 * b64r-tablet-ack：电脑侧投递回执的**平板读侧纯模型**（零 SDK import、零 IO、绝不抛）。
 *
 * 数据形态（PC 写侧 schema，本模块是镜像读侧）：回执由电脑在投递成功后写入
 * `chat-acks/<tab-id>/<tp-id>.json`，与同一轮的导出转录同一次提交落地：
 *
 * ```
 * {"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcdef",
 *  "requestId":"tp-0123456789abcdef","deliveredAt":1796296628993}
 * ```
 *
 * **与 PC 写侧的精确对齐（b64 reviewer P3-1，schema 已落地后钉紧）**：唯一写者是电脑
 * （`packages/dsh-dots/src/chats/promptAcks.ts`），它恰好写四个键
 * `{id, sessionId, requestId, deliveredAt}`（紧凑 JSON + 恰好一个 LF），`requestId` 恒等于 `id`，
 * `deliveredAt` 恒为整数毫秒且 > 0，且**没有** `schemaVersion` 键。本模块是它的镜像读侧，逐条同形：
 * 恰好四键（多一个键——含 `schemaVersion`——或缺任何一个都拒）、`requestId` 必写且等于 `id`、
 * `deliveredAt` 必须是整数且 > 0。理由与声明 / prompt 两条先例一致：唯一写者 + 恰好键集合，
 * 新增字段必须先改两端解析器，这正是 fail-closed 想要的耦合方式；读侧不预留任何容忍口，
 * 免得手工放入的异形回执（0 时刻 / 小数时刻 / 版本键）被平板认下、却被 PC 判 invalid 永不覆盖。
 * 正文按声明解析器的字节框架（紧凑 JSON + 恰好一个 LF，与 PC 写侧逐字节一致）；对象入参形态
 * （框架信息不可见、形状校验不变）仍是已知的互操作出口而非默认路径。
 *
 * 语义（与 b60 退场语义拼成一张表；退场规则本身住在 `model/chatList.reconcileLocalTexts`，本模块不改它）：
 * - **有回执 ⇒ delivered**：哪怕转录导出还没跟上（delivered-not-visible，与「已转录」是两个不同状态）；
 * - **只有转录、没有回执 ⇒ 不是 delivered 宣称**：转录到达是正常状态，读侧不据此产生任何宣称；
 * - **两者都没有 ⇒ 未投递**：本地条目仍在 pending（blocked 的 tp 从不进转录、也永远等不到回执，
 *   口径不能因为有了回执通道而变：它没有回执就是没有回执）。
 * - pending 计数（`countUndelivered`）= 本地条目里「既没被转录退场、也没有回执」的条数：
 *   回执到达即退出 pending（转录滞后一轮不影响这个事实）；被转录退场已先退出，与回执无关。
 *
 * 本模块**不含任何渲染词表**：没有标签、没有句子、没有计数行文案。页面要不要给本地气泡挂状态、
 * 挂哪一句词、计数行怎么拼，全部归页面 lane（模型只产出布尔与计数事实）。
 *
 * id 形状不复制第二份正则：`tp-` 认 `model/chatPrompt.isPromptId`，`tab-` 认
 * `model/chatDeclaration.isChatSessionId`（与声明 / 消息两个写侧同一条命名空间边界）。
 */

import { isChatSessionId } from './chatDeclaration';
import { isPromptId } from './chatPrompt';
import { reconcileLocalTexts } from './chatList';
import type { ChatMessage, LocalTextEntry } from './chatList';

// ---------------------------------------------------------------- 常量

/** 回执目录（共享仓库里电脑唯一新增的写入口；平板只读）。 */
export const CHAT_ACKS_DIR: string = 'chat-acks';

/**
 * 回执文件允许的键集合（顺序无关）：与 PC 写侧恰好四键逐字相等，四键全必填。
 *
 * 口径与声明解析器一致（多一个键也拒 —— 额外字段是把任意内容偷带进共享仓库的通道）；
 * PC 写侧没有 `schemaVersion`（声明 / prompt 先例都没有这个字段，版本门靠恰好键集合 +
 * 字节框架），故该键出现同样是多键 ⇒ 整条回执作废。缺任何一键（`requestId` 也不例外）
 * ⇒ 整条回执作废。允许集与必填集同为这四键，两个循环合起来即集合恰好相等。
 */
const ACK_KEYS: string[] = ['id', 'sessionId', 'requestId', 'deliveredAt'];
const ACK_REQUIRED_KEYS: string[] = ['id', 'sessionId', 'requestId', 'deliveredAt'];

// ---------------------------------------------------------------- 类型

/** 一条回执解析后的最小事实（只保留消费方需要的三样；不透传任何原始键）。 */
export interface ChatAck {
  /** 投递对象 promptId（`tp-` + 16 位小写十六进制；与文件名 basename 一致由写侧保证，读侧不查路径）。 */
  promptId: string;
  /** 目标会话 id（`tab-` + 16 位小写十六进制）。 */
  sessionId: string;
  /** 投递成功时刻，Unix 毫秒（整数且 > 0，与 PC 写侧账本时刻口径一致；读侧只做形状校验）。 */
  deliveredAt: number;
}

/** `buildAckIndex` 的结果：索引 + 被拒计数（调用方据此计数上报，不吞坏记录的存在）。 */
export interface AckIndexBuild {
  index: Map<string, ChatAck>;
  /** 解析失败的记录条数（非 JSON / 缺字段 / 形状不符）；合法重复回执不计入这里。 */
  skipped: number;
}

/**
 * 一个 promptId 的三事实并集（`promptDeliveryOf` 的产出）。
 *
 * 三项独立：`transcribed`（转录用户行里出现了这个精确 promptId）、`acked`（有回执）、
 * `delivered`（当前口径恒等于 `acked` —— 有回执即 delivered，不看转录是否跟上；
 * 单独留这个字段是给页面语义命名用的，值不另 invent 第二条判据）。
 */
export interface PromptDeliveryFacts {
  transcribed: boolean;
  acked: boolean;
  delivered: boolean;
}

// ---------------------------------------------------------------- 内部：形状

/** 键名是否在表内（用数组 `indexOf`：与 `chatDeclaration` 同写法，设备与 Node 行为一致）。 */
function hasKey(keys: string[], name: string): boolean {
  return keys.indexOf(name) >= 0;
}

/**
 * 正文（字符串）的字节框架（与 `chatDeclaration.parseRawDoc` 同一条判据）：
 * 解析成功之后，正文必须逐字节等于它自己的规范重建 `JSON.stringify(parsed) + '\n'`。
 * 于是恰好一个结尾 LF、紧凑 JSON、无内部空白、无重复键（重复键会被 parse 折叠、重建后少字节 ⇒ 拒）。
 * 键序不是判据（重建跟随解析顺序），键集合由 `parseAckRecord` 单独钉死。
 */
function parseFramedDoc(text: string): Record<string, unknown> | null {
  if (typeof text !== 'string' || text.length === 0) {
    return null;
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return null;
  }
  if (text !== `${JSON.stringify(parsed)}\n`) {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------- 读侧：解析

/**
 * 解析一条回执（fail-closed，绝不抛）：坏输入一律 `null`，调用方据此忽略并计数。
 *
 * 入参两种形态：
 * - **字符串正文**：先过字节框架（紧凑 JSON + 恰好一个 LF，见 `parseFramedDoc`）；
 * - **已解析对象**：框架信息不可见，只做形状校验（页面 lane 若自己 `JSON.parse` 过文件，
 *   重复键已在上游被折叠 —— 这是对象形态的已知代价，形状四键的校验不因此放宽）。
 *
 * 接受规则（PC schema 的精确镜像，唯一写者是 PC，见文件头）：键集合恰好
 * `{id, sessionId, requestId, deliveredAt}`（多任何键含 `schemaVersion`、缺任何键 ⇒ `null`）；
 * `id` 过 `isPromptId`、`sessionId` 过 `isChatSessionId`；`requestId` 必填，必须是字符串且逐字
 * 等于 `id`；`deliveredAt` 必须是整数且 > 0（`Number.isInteger` 同时挡掉 NaN / Infinity / 小数，
 * 与声明 `createdAt`、PC 写侧同一条整数口径）。产出是新对象，只含 `{promptId, sessionId, deliveredAt}`
 * 三字段（`requestId` 的事实已并入 `promptId`，不另透传）。
 */
export function parseAckRecord(raw: unknown): ChatAck | null {
  let doc: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    doc = parseFramedDoc(raw);
  } else if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    doc = raw as Record<string, unknown>;
  }
  if (doc === null) {
    return null;
  }
  const keys: string[] = Object.keys(doc);
  for (let index = 0; index < keys.length; index++) {
    if (!hasKey(ACK_KEYS, keys[index])) {
      return null;
    }
  }
  for (let index = 0; index < ACK_REQUIRED_KEYS.length; index++) {
    if (!hasKey(keys, ACK_REQUIRED_KEYS[index])) {
      return null;
    }
  }
  const id: string = typeof doc.id === 'string' ? doc.id : '';
  if (!isPromptId(id)) {
    return null;
  }
  const sessionId: string = typeof doc.sessionId === 'string' ? doc.sessionId : '';
  if (!isChatSessionId(sessionId)) {
    return null;
  }
  if (typeof doc.requestId !== 'string' || doc.requestId !== id) {
    return null;
  }
  const deliveredAt: unknown = doc.deliveredAt;
  if (typeof deliveredAt !== 'number' || !Number.isInteger(deliveredAt) || deliveredAt <= 0) {
    return null;
  }
  return { promptId: id, sessionId: sessionId, deliveredAt: deliveredAt };
}

// ---------------------------------------------------------------- 索引

/**
 * 一批回执记录（正文或已解析对象，顺序 = 调用方读到的顺序）→ 按 promptId 的索引。
 *
 * - 同 promptId 出现多条合法回执时**先到先得**（first wins）：回执是「发生过且只发生一次」的事实，
 *   重复文件（同名复制、双写残留）不产生第二条语义；合法重复**不计** `skipped`。
 * - 解析失败（`parseAckRecord` 返回 `null`）逐条计入 `skipped`，不中断整批、不抛。
 * - 非数组入参按空处理（`skipped` 0）；元素为 `null` 等坏值照常计 skipped。
 */
export function buildAckIndex(records: readonly unknown[]): AckIndexBuild {
  const index: Map<string, ChatAck> = new Map<string, ChatAck>();
  let skipped: number = 0;
  const list: readonly unknown[] = Array.isArray(records) ? records : [];
  for (let i = 0; i < list.length; i++) {
    const ack: ChatAck | null = parseAckRecord(list[i]);
    if (ack === null) {
      skipped++;
      continue;
    }
    if (!index.has(ack.promptId)) {
      index.set(ack.promptId, ack);
    }
  }
  return { index: index, skipped: skipped };
}

/**
 * 这个 promptId 有没有回执（索引层原语）。键逐字匹配（`trim()` 只判空，不改键）：
 * 带尾随空白的 id 不命中 —— 与 `reconcileLocalTexts` 对退场键的口径一致。
 * 非字符串 / 空白 promptId、空索引、`null` 索引一律 `false`，不抛。
 */
export function hasAck(
  index: Map<string, ChatAck> | null | undefined,
  promptId: unknown
): boolean {
  if (index === null || index === undefined) {
    return false;
  }
  if (typeof promptId !== 'string' || promptId.trim().length === 0) {
    return false;
  }
  return index.has(promptId);
}

/**
 * delivered 宣称判据（语义命名层）：**有回执即 delivered，不看转录是否跟上**。
 * 这是页面 lane 唯一应使用的 delivered 事实来源；转录单独出现不构成宣称（见文件头的三态表）。
 * 参数序与 `hasAck` 相反是派单 spec 的原样（语义函数的第一个参数是被问的 promptId），
 * 两个函数的实现共用同一条 `hasAck` 逻辑，不存在第二条判据。
 */
export function isDelivered(
  promptId: unknown,
  index: Map<string, ChatAck> | null | undefined
): boolean {
  return hasAck(index, promptId);
}

// ---------------------------------------------------------------- 状态三事实

/**
 * 一个 promptId 的转录 / 回执 / delivered 三事实（纯形状判定，不抛）。
 *
 * `transcribed` 只认转录消息里逐字等于该 promptId 的 `ChatMessage.promptId`
 * （与 `reconcileLocalTexts` 建键图时是同一条形状判据：非空字符串才算键）；
 * `acked` / `delivered` 委托 `hasAck`（delivered 恒等于 acked，见 `PromptDeliveryFacts`）。
 * 非法 promptId（非字符串 / 空白）三项皆假。
 */
export function promptDeliveryOf(
  promptId: unknown,
  messages: readonly ChatMessage[],
  index: Map<string, ChatAck> | null | undefined
): PromptDeliveryFacts {
  const acked: boolean = hasAck(index, promptId);
  let transcribed: boolean = false;
  if (typeof promptId === 'string' && promptId.trim().length > 0) {
    const list: readonly ChatMessage[] = Array.isArray(messages) ? messages : [];
    for (let i = 0; i < list.length; i++) {
      const message: ChatMessage | null = list[i];
      if (message === null || message === undefined) {
        continue;
      }
      if (typeof message.promptId === 'string' && message.promptId.trim().length > 0 &&
          message.promptId === promptId) {
        transcribed = true;
        break;
      }
    }
  }
  return { transcribed: transcribed, acked: acked, delivered: acked };
}

/**
 * 转录消息里「有 promptId 且有回执」的 id 列表（转录顺序、每个 id 只出现一次）。
 * 给页面 lane 逐行判断气泡状态时用；没有回执的转录行不进列表（转录单独出现不构成宣称）。
 * 非数组入参 / 空索引 → `[]`，不抛。
 */
export function deliveredPromptIds(
  messages: readonly ChatMessage[],
  index: Map<string, ChatAck> | null | undefined
): string[] {
  const delivered: string[] = [];
  if (index === null || index === undefined) {
    return delivered;
  }
  const list: readonly ChatMessage[] = Array.isArray(messages) ? messages : [];
  const seen: Map<string, boolean> = new Map<string, boolean>();
  for (let i = 0; i < list.length; i++) {
    const message: ChatMessage | null = list[i];
    if (message === null || message === undefined) {
      continue;
    }
    const promptId: string | undefined = message.promptId;
    if (typeof promptId !== 'string' || promptId.trim().length === 0) {
      continue;
    }
    if (seen.has(promptId)) {
      continue;
    }
    seen.set(promptId, true);
    if (hasAck(index, promptId)) {
      delivered.push(promptId);
    }
  }
  return delivered;
}

// ---------------------------------------------------------------- pending 计数

/**
 * 未投递计数（pending 口径）：本地条目里**既没回执、也没被转录退场**的条数。
 *
 * 设计决定（写死，页面 lane 的计数行应据此换算，勿另立口径）：
 * 1. 先用既有 `reconcileLocalTexts` 算退场后剩下的本地条目（精确键退场 + 无 id 条目的文本回退，
 *    与 b60 完全同一条规则，本函数不改写退场规则）；
 * 2. 剩下的再逐条扣回执：带可用 `id`（字符串且 trim 非空，与退场键同一判据）且 `hasAck` 为真
 *    的条目**不计数** —— 回执到达即不再 pending，转录导出滞后一轮不改变这个事实；
 * 3. 无可用 `id` 的条目回执键无处可认（回执按 tp-id 索引），未被文本退场就照常计数；
 * 4. 带 `id` 的条目永不按文本冒充回执或退场（与退场规则同一条纪律）；
 * 5. 重复的本地条目逐条计数（与 `reconcileLocalTexts` 的逐条语义一致，不按 id 去重）；
 * 6. blocked 的 tp（id 在本地、转录永不出现、回执永不到）照常计数 —— 这是诚实口径，
 *    不据此发明「失败」状态：读侧证明不了它是「被拒」还是「还没到」。
 *
 * 非数组入参按空处理；空索引 / `null` 索引时退化为「退场后剩余条数」，不抛。
 */
export function countUndelivered(
  locals: readonly LocalTextEntry[],
  index: Map<string, ChatAck> | null | undefined,
  messages: readonly ChatMessage[]
): number {
  const remaining: LocalTextEntry[] = reconcileLocalTexts(locals, messages);
  let count: number = 0;
  for (let i = 0; i < remaining.length; i++) {
    const local: LocalTextEntry | null = remaining[i];
    if (local === null || local === undefined) {
      continue;
    }
    if (typeof local.id === 'string' && local.id.trim().length > 0 &&
        hasAck(index, local.id)) {
      continue;
    }
    count++;
  }
  return count;
}
