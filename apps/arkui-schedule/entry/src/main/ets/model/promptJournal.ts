/**
 * mod-app-chat-composer（b52）：一条**已经写进共享仓库**的消息在本机的待恢复记录（prompt journal）
 * 纯逻辑，零 SDK import、零 IO、`console.*` 一句没有、不读时钟（时间戳是入参）、**永不抛**。
 *
 * 为什么需要它（与 `model/declarationJournal.ts` 同一条纪律，不是猜测）：
 * 平板把 `chat-prompts/<tab-id>/<tp-id>.json` 写进工作副本，随同一轮 v2 周期 commit 并 push。
 * push 一旦被远端拒绝，`resetHardOrigin()` 会把分支指回 `origin/main` 并把工作树对齐到它 —— 那一轮
 * 提交连同工作树里的消息文件一起消失。仓库外的 outbox 只重放**时间线意图**，消息不是意图，于是
 * **没有任何东西重放它**：界面已经把这条消息显示成本机发出的普通用户气泡（b60 起与转录里的用户气泡同形、气泡下方不带小字），那条事实（消息文件）却没了。
 * 修法不靠界面文案，而是让事实**在仓库之外还有一份**：
 *
 * ```
 * <filesDir>/chat-prompts-pending.json     ← 只在本机，绝不在 git 工作副本里
 * {"entries":[{"id":"tp-…","sessionId":"tab-…","text":"…","createdAt":1796296628993}]}\n
 * ```
 *
 * 三条硬约束（每条都在 `tools/test/promptJournal.test.mjs` 里逐条钉住）：
 * 1. **路径在仓库之外**：`<filesDir>` 而不是 `<filesDir>/git-repo`，既不会进 `stagePathsForCycle`，
 *    也不会被任何一次 `reset --hard` 波及（周期只重置工作副本）；
 * 2. **字节形状固定且窄**：顶层恰好一个 `entries` 数组，每条恰好 `id,sessionId,text,createdAt` 四个键
 *    （顺序固定），紧凑 `JSON.stringify` + 结尾**恰好一个** LF；多一个键 = 拒（多余字段是把别的东西
 *    塞进待恢复记录的通道），少一个键也拒（缺字段不靠默认值猜）；
 * 3. **坏条目只丢、只计数、绝不抛**：`parsePromptJournal` 返回 `{entries,dropped,ok}`。`ok:false`
 *    **只用于信封坏**（坏 JSON / 不是对象 / 顶层键不对 / `entries` 不是数组）；坏条目绝不致命，
 *    调用方据此跳过（`dropped`）或整体放弃（`ok:false`），绝不「猜一个能用的值」。
 *
 * 记录里只有**重建 b49 字节所需的最小事实**：`id / sessionId / text / createdAt`。`origin` 是
 * `buildPromptText` 的常量 `tablet`，不重复存。因此 `promptBytesOfEntry` 是回到 b49 的**唯一桥**：
 * 它用条目自己的字段调 `buildPromptText`，从记录恢复出来的字节与原文件**逐字相同** ——
 * 不重新取时间戳、不补字段、不 trim 正文。改这条桥就是改协议。
 *
 * 条目有效性（与 b49 完全同一套判据，全部 import，绝不在这里重新定义）：
 * `isPromptId(id)` + `isChatSessionId(sessionId)` + `textProblem(text) === ''` + `createdAt`
 * 是**正整数**毫秒。最后一条与 `buildPromptText` 的判据一致（它只接受 > 0）：`createdAt === 0`
 * 的条目**永远重建不出字节**，留着它只会让 `reconcile()` 每一轮都失败（`RESTORE_FAILED`），
 * 是假状态，所以按坏条目丢弃并计数。（本文件把这条判据收在 `isJournalEpochMs` 一处，
 * 万一产品口径要改成允许 0，只改这一个函数。）
 *
 * 什么时候写、什么时候删（真实执行在 `services/promptJournalStore.ets` 里，本文件只做纯逻辑）：
 * - 写：`send()` 的终态回读通过之后（磁盘上那份字节已经等于这一条消息），把同一条事实记进来；
 * - 删：`reconcile()` 在共享工作副本里读到 `promptPathOf(sessionId, id)` 且内容逐字相同
 *   （`isPromptInSharedRepo`）时才出队。**没有 TTL、没有条数上限**；没进仓库就一直留着。
 *   v1 没有回执（`docs/CHAT-SEND-PATH.md` §5），所以出队只看「文件真的在仓库里」，
 *   不看电脑的判决，也不看「发出去了多久」。
 */

import { isChatSessionId } from './chatDeclaration';
import { buildPromptText, isPromptId, textProblem } from './chatPrompt';

// ---------------------------------------------------------------- 常量：路径 / 形状 / typed 原因

/** 待恢复记录的文件名（住 `<filesDir>`，**不在** `git-repo/` 里）。 */
export const PROMPT_JOURNAL_FILE_NAME: string = 'chat-prompts-pending.json';

/** 顶层唯一的键（多一个键、少一个键都拒）。 */
export const PROMPT_JOURNAL_TOP_KEY: string = 'entries';

/** typed 码：与仓库里的 `E_*` 同一套形状；**不是**用户可见文案（本批没有任何页面渲染它）。 */
export const E_PROMPT_JOURNAL_CODE: string = 'E_PROMPT_JOURNAL';

/** 记录写盘失败（消息本身已经写成功，非致命）。 */
export const PROMPT_JOURNAL_REASON_WRITE_FAILED: string =
  'E_PROMPT_JOURNAL: 消息已写好，但本机待恢复记录没有写成功';

/** 终态回读通过之后却读不回那条消息（同一份字节，理论上不可达；仍然 fail-closed 地报原因）。 */
export const PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE: string =
  'E_PROMPT_JOURNAL: 消息已写好，但本机待恢复记录没有写成（读不回那条消息）';

/** 记录文件读不出（权限 / IO 故障）：**不写不删**，这一轮既恢复不了也记不进新事实。 */
export const PROMPT_JOURNAL_REASON_READ_FAILED: string =
  'E_PROMPT_JOURNAL: 本机待恢复记录读不出';

/** 记录文件读不懂（坏 JSON / 顶层形状不符）：**不覆盖、不删除**，原样留着等人工诊断。 */
export const PROMPT_JOURNAL_REASON_CORRUPT: string =
  'E_PROMPT_JOURNAL: 本机待恢复记录读不懂';

/** 本机仓库目录还没就绪：零写入，等下一次周期。 */
export const PROMPT_JOURNAL_REASON_REPO_MISSING: string =
  'E_PROMPT_JOURNAL: 本机仓库目录还没就绪，消息恢复已跳过';

/** 某一条消息没能恢复到工作副本（写 / rename / 回读失败）：记录保留，下一次周期再试。 */
export const PROMPT_JOURNAL_REASON_RESTORE_FAILED: string =
  'E_PROMPT_JOURNAL: 有一条消息没能恢复到本机，下次同步再试';

/** 出队已生效，但「删掉记录」这一步没写成功：消息文件已进仓库，下一次周期会再删一次（幂等）。 */
export const PROMPT_JOURNAL_REASON_PRUNE_UNSAVED: string =
  'E_PROMPT_JOURNAL: 已进仓库的消息没有从待恢复记录里清掉，下次同步再试';

/**
 * 记录里有读不懂的条目：条数只在 typed 原因里出现，不进任何用户可见字符串。
 *
 * 传 `count <= 0`（以及非有限值）返回空串（没有坏条目就没有原因），方便调用方直接赋值。
 */
export function promptJournalDroppedReason(count: number): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return '';
  }
  return `${E_PROMPT_JOURNAL_CODE}: 有 ${Math.floor(count)} 条待恢复消息读不懂，已忽略`;
}

/** 一条待恢复记录（只有重建 b49 字节所需的最小事实）。 */
export interface PromptJournalEntry {
  id: string;
  sessionId: string;
  text: string;
  createdAt: number;
}

/**
 * `parsePromptJournal` 的结果。
 *
 * - `ok:false` = 整份文件不可用（坏 JSON / 顶层不是 `{entries:[…]}`）：调用方必须**原样保留**它，
 *   不恢复、不覆盖、不删除（记录是用户本地事实的唯一副本，读不懂不等于可以丢）；
 * - `dropped` = 文件可用、但这些条目读不懂（已跳过，不抛）。
 */
export interface PromptJournalParse {
  entries: PromptJournalEntry[];
  dropped: number;
  ok: boolean;
}

/** 一条记录必须**恰好**有的四个键（顺序无关；多一个、少一个都拒）。 */
const ENTRY_KEYS: string[] = ['id', 'sessionId', 'text', 'createdAt'];

/** 记录文件正文：顶层恰好一个 `entries` 数组（键名是契约，不能用变量拼）。 */
interface PromptJournalDoc {
  entries: PromptJournalEntry[];
}

// ---------------------------------------------------------------- 内部：形状校验（与 b49 同口径）

/**
 * 正整数毫秒：`createdAt` 的唯一合法形状（0 / 负 / 小数 / 非有限都拒）。
 *
 * 为什么是 `> 0` 而不是 `>= 0`：`buildPromptText` 只接受正整数毫秒，`createdAt === 0` 的条目
 * **永远重建不出字节**，留在记录里就是一条每轮都失败、用户却一直看得见「还在等同步」的假事实。
 * 判据收在这一处，产品口径若要放宽只改这里。
 */
function isJournalEpochMs(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value > 0;
}

/** 是否**恰好**含那四个键（值不校验，只校验键集合）。 */
function hasExactEntryKeys(raw: Record<string, unknown>): boolean {
  const keys: string[] = Object.keys(raw);
  if (keys.length !== ENTRY_KEYS.length) {
    return false;
  }
  for (let index = 0; index < ENTRY_KEYS.length; index++) {
    if (keys.indexOf(ENTRY_KEYS[index]) < 0) {
      return false;
    }
  }
  return true;
}

/**
 * 一条记录的严格校验（与 `buildPromptText` 同一套值规则，只是没有常量 `origin`）。
 *
 * 任何一条不满足 ⇒ `null`；调用方据此丢弃并计数，绝不修正、绝不补默认值。
 */
function entryOf(raw: unknown): PromptJournalEntry | null {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const doc: Record<string, unknown> = raw as Record<string, unknown>;
  if (!hasExactEntryKeys(doc)) {
    return null;
  }
  const id: string = typeof doc.id === 'string' ? doc.id : '';
  if (!isPromptId(id)) {
    return null;
  }
  const sessionId: string = typeof doc.sessionId === 'string' ? doc.sessionId : '';
  if (!isChatSessionId(sessionId)) {
    return null;
  }
  if (textProblem(doc.text) !== '') {
    return null;
  }
  const text: string = typeof doc.text === 'string' ? doc.text : '';
  const createdAt: number = typeof doc.createdAt === 'number' ? doc.createdAt : 0;
  if (!isJournalEpochMs(createdAt)) {
    return null;
  }
  return { id: id, sessionId: sessionId, text: text, createdAt: createdAt };
}

/** 一个值是不是一条可用的记录（写侧在追加之前用它 fail-closed，绝不写进半条）。 */
export function isPromptJournalEntry(value: unknown): boolean {
  return entryOf(value) !== null;
}

/** 同一 id 只留**先出现**的那一条（写侧不会产生重复；手改出来的重复按“先到先得”定序）。 */
function dedupeById(entries: PromptJournalEntry[]): PromptJournalEntry[] {
  const out: PromptJournalEntry[] = [];
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < entries.length; index++) {
    const entry: PromptJournalEntry = entries[index];
    if (seen[entry.id] === true) {
      continue;
    }
    seen[entry.id] = true;
    out.push(entry);
  }
  return out;
}

/** 只留下合法条目（调用方的输入可能是手改过的数组；写侧与计数都先过这一步）。 */
function validEntriesOf(entries: PromptJournalEntry[]): PromptJournalEntry[] {
  const list: PromptJournalEntry[] = Array.isArray(entries) ? entries : [];
  const out: PromptJournalEntry[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry: PromptJournalEntry | null = entryOf(list[index]);
    if (entry !== null) {
      out.push(entry);
    }
  }
  return out;
}

/** 一行 JSON 对象（不是对象 / 数组 / 坏 JSON → null；绝不抛）。 */
function parseRawDoc(text: string): Record<string, unknown> | null {
  if (typeof text !== 'string' || text.trim().length === 0) {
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

// ---------------------------------------------------------------- 读

/**
 * 解析待恢复记录（fail-closed，绝不抛）。
 *
 * 空文本 / 只有空白 = **没有记录**（`ok:true, entries:[], dropped:0`）：这是「消息从来没写过」与
 * 「记录已被删空」的正常状态，调用方据此走零写入的便宜路径。
 *
 * 坏 JSON / 顶层不是对象 / 顶层键不是恰好一个 `entries` / `entries` 不是数组 ⇒ `ok:false`
 * （整份不可用，见 `PromptJournalParse`）。条目级问题只影响那一条（`dropped += 1`），
 * 因为一条坏记录绝不能让整个同步周期失败。
 */
export function parsePromptJournal(text: string): PromptJournalParse {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { entries: [], dropped: 0, ok: true };
  }
  const raw: Record<string, unknown> | null = parseRawDoc(text);
  if (raw === null) {
    return { entries: [], dropped: 0, ok: false };
  }
  const topKeys: string[] = Object.keys(raw);
  if (topKeys.length !== 1 || topKeys[0] !== PROMPT_JOURNAL_TOP_KEY) {
    return { entries: [], dropped: 0, ok: false };
  }
  const list: unknown = raw[PROMPT_JOURNAL_TOP_KEY];
  if (!Array.isArray(list)) {
    return { entries: [], dropped: 0, ok: false };
  }
  const entries: PromptJournalEntry[] = [];
  let dropped: number = 0;
  for (let index = 0; index < list.length; index++) {
    const entry: PromptJournalEntry | null = entryOf(list[index]);
    if (entry === null) {
      dropped += 1;
      continue;
    }
    entries.push(entry);
  }
  return { entries: dedupeById(entries), dropped: dropped, ok: true };
}

// ---------------------------------------------------------------- 写

/**
 * 记录的规范字节：`{"entries":[…]} + "\n"`，键序固定 `id,sessionId,text,createdAt`，紧凑 `JSON.stringify`。
 *
 * 坏条目在这里**静默跳过**（它们进不来，也不该把一个整体写成半份）；重复 id 只留先出现的一条。
 * 本函数永不抛：`entries` 不是数组时按空记录处理（写一个可用的空记录，而不是写半个 JSON）。
 */
export function promptJournalTextOf(entries: PromptJournalEntry[]): string {
  const doc: PromptJournalDoc = { entries: dedupeById(validEntriesOf(entries)) };
  return `${JSON.stringify(doc)}\n`;
}

// ---------------------------------------------------------------- 增 / 删（全部返回新数组，不改入参）

/**
 * 写入 / 覆盖一条记录：同 id 已在 ⇒ **原地替换**（后写的事实胜出，顺序不变）；否则追加到末尾。
 *
 * 入参里的坏条目被忽略（不是这里的职责：调用方拿到的就是 `parsePromptJournal` 的产物）。
 * `entry` 自身不合法（id / 会话 / 正文 / createdAt 任一不符）⇒ 返回入参的**校验后副本**，
 * 不追加，调用方据此判定「没有写进去」。
 */
export function upsertPromptJournalEntry(
  entries: PromptJournalEntry[],
  entry: PromptJournalEntry
): PromptJournalEntry[] {
  const base: PromptJournalEntry[] = dedupeById(validEntriesOf(entries));
  const next: PromptJournalEntry | null = entryOf(entry);
  if (next === null) {
    return base;
  }
  const out: PromptJournalEntry[] = [];
  let replaced: boolean = false;
  for (let index = 0; index < base.length; index++) {
    if (base[index].id === next.id) {
      out.push(next);
      replaced = true;
      continue;
    }
    out.push(base[index]);
  }
  if (!replaced) {
    out.push(next);
  }
  return out;
}

/** 删掉某个 id 的记录（不存在 ⇒ 原样副本）；返回新数组，入参不变。 */
export function dropPromptJournalEntry(
  entries: PromptJournalEntry[],
  id: string
): PromptJournalEntry[] {
  const base: PromptJournalEntry[] = validEntriesOf(entries);
  const out: PromptJournalEntry[] = [];
  for (let index = 0; index < base.length; index++) {
    if (typeof id === 'string' && base[index].id === id) {
      continue;
    }
    out.push(base[index]);
  }
  return out;
}

// ---------------------------------------------------------------- 回到 b49 的唯一桥

/**
 * 一条记录 → 它原本那条消息文件的字节（`buildPromptText`，`''` = 这条记录重建不出字节）。
 *
 * 这是本模块与 b49 之间**唯一**的桥：字节完全由条目的四个字段决定，所以恢复出来的文件与
 * 当初写下去的那个文件**逐字节相同** —— 不重新取时间戳、不加字段、不 trim 正文。
 * 入参不是一条合法记录时返回空串（绝不抛、绝不猜半个字节）。
 */
export function promptBytesOfEntry(entry: PromptJournalEntry): string {
  const raw: unknown = entry;
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return '';
  }
  const doc: Record<string, unknown> = raw as Record<string, unknown>;
  const id: string = typeof doc.id === 'string' ? doc.id : '';
  const sessionId: string = typeof doc.sessionId === 'string' ? doc.sessionId : '';
  const text: string = typeof doc.text === 'string' ? doc.text : '';
  const createdAt: number = typeof doc.createdAt === 'number' ? doc.createdAt : 0;
  if (!isPromptId(id) || !isChatSessionId(sessionId)) {
    return '';
  }
  if (textProblem(text) !== '') {
    return '';
  }
  if (!isJournalEpochMs(createdAt)) {
    return '';
  }
  return buildPromptText({ id: id, sessionId: sessionId, text: text, createdAt: createdAt });
}

// ---------------------------------------------------------------- 出队判据 / 计数

/**
 * 这条消息是否**已经确定**在共享仓库里：`remoteText` 与 `canonical` 都非空且逐字节相等。
 *
 * 两个反例都返回 false，因为「证明不了」不等于「在仓库里」：
 * - `remoteText === null`（工作副本里读不到这个文件）或 `remoteText === ''`；
 * - `canonical === ''`（重建不出字节 ⇒ 没有可比的事实）。
 * 只做逐字比较：不做归一化、不 trim、不解析 —— 出队是删本机事实的动作，判据必须最窄。
 */
export function isPromptInSharedRepo(remoteText: string | null, canonical: string): boolean {
  if (typeof remoteText !== 'string' || remoteText.length === 0) {
    return false;
  }
  if (typeof canonical !== 'string' || canonical.length === 0) {
    return false;
  }
  return remoteText === canonical;
}

/**
 * 某个会话里还在等同步的消息条数（会话页那一句本机事实的 N）。
 *
 * 只数**合法条目**、且 `sessionId` 逐字相等的；同 id 的重复只算一条（一个 id 就是一个文件，
 * 数两次会让用户看见一个不存在于磁盘上的数字）。非数组入参按 0 条处理，绝不抛。
 */
export function pendingCountFor(entries: PromptJournalEntry[], sessionId: string): number {
  if (!isChatSessionId(sessionId)) {
    return 0;
  }
  const listed: PromptJournalEntry[] = dedupeById(validEntriesOf(entries));
  let count: number = 0;
  for (let index = 0; index < listed.length; index++) {
    if (listed[index].sessionId === sessionId) {
      count += 1;
    }
  }
  return count;
}
