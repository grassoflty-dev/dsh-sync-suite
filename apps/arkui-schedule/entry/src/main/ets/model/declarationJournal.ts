/**
 * mod-chat-declaration-durability（b40 / 独立评审 R1 + R13）：声明事实的**设备本地待恢复记录**
 * （declaration journal）纯逻辑，零 SDK import、Node 可直接单测、**永不抛**。
 *
 * 为什么需要它（这条链是评审证明的，不是猜测）：
 * 平板把 `chat-declarations/<tab-id>.json` 写进工作副本、随同一轮 v2 周期 commit 并 push。push 一旦被
 * 远端拒绝，`resetHardOrigin()` 会把分支指回 `origin/main` 并把工作树对齐到它 —— 那一轮提交连同工作树
 * 里的声明文件一起消失。仓库外的 outbox 只重放**时间线意图**，声明不是意图，于是**没有任何东西重放它**：
 * 界面已经对用户说过「已在本机创建；内容会随后台同步到达」，那条事实（声明文件）却没了（R1）。
 *
 * 修法不是改那句话，而是让事实**在仓库之外还有一份**：
 *
 * ```
 * <filesDir>/chat-declarations-pending.json       ← 只在本机，绝不在 git 工作副本里
 * {"entries":[{"id":"tab-…","title":"标题","kind":"chat","createdAt":1796296628993}]}\n
 * ```
 *
 * 三条硬约束：
 * 1. **路径在仓库之外**：`<filesDir>` 而不是 `<filesDir>/git-repo`，因此它既不会进 `stagePathsForCycle`，
 *    也不会被任何一次 `reset --hard` 波及（周期只重置工作副本）；
 * 2. **字节形状固定且窄**：顶层恰好一个 `entries` 数组，每条恰好 `id,title,kind,createdAt` 四个键，
 *    紧凑 `JSON.stringify` + 结尾 LF。多一个键 = 拒（与声明模型同一条 fail-closed 纪律：多余字段是
 *    「把别的东西塞进待恢复记录」的通道）；
 * 3. **坏条目只丢、只计数、绝不抛**：`parseJournal` 返回 `{entries,dropped,ok}`，调用方据此跳过坏条目
 *    （`dropped`）或整体放弃（`ok:false`），绝不「猜一个能用的值」，也绝不让一条坏记录卡住同步周期。
 *
 * 记录里**只有恢复声明文件所需的最小事实**：`id / title / kind / createdAt`。`origin / messageCount /
 * sha256` 是声明模型的常量，`buildDeclarationText` 会原样补回 —— 所以从记录恢复出来的字节与原文件
 * **逐字相同**（不新增字段、不重新取时间戳）。
 *
 * 什么时候写、什么时候删（全部在 `services/declarationJournalStore` 里执行，本文件只做纯逻辑）：
 * - 写：`declare()` 的终态回读通过之后（磁盘上那份字节已经等于这一条声明），把同一条事实记进来；
 * - 删：`reconcile()` 发现 `chats/<id>/meta.json` 已经存在（电脑端已经把会话导出回来了）时，删掉仓库里
 *   那份声明文件。**删除与出队分两轮**：删除那一轮记录保留，下一次周期开始时文件已经不在（说明上一次
 *   删除真的进了仓库、没有被 reset 打回）才把记录出队 —— push 被拒时 `resetHardOrigin()` 会把文件恢复
 *   回来，记录要是同一轮就丢了，就再没人剪它了。这也是**唯一**的删除条件 —— 没有 TTL、没有条数上限、
 *   没有「恢复失败就丢」；没跑到这一条就一直留着（R13 的收敛点在这里，不在时间上）。
 */

import {
  DECLARED_KIND_CHAT, DECLARED_KIND_DOTS, isChatSessionId, titleProblem
} from './chatDeclaration';
import type { DeclarationKind } from './chatDeclaration';

// ---------------------------------------------------------------- 常量：路径 / 形状 / typed 原因

/** 待恢复记录的文件名（住 `<filesDir>`，**不在** `git-repo/` 里）。 */
export const JOURNAL_FILE_NAME: string = 'chat-declarations-pending.json';

/** 顶层唯一的键（多一个键、少一个键都拒）。 */
export const JOURNAL_TOP_KEY: string = 'entries';

/** typed 码：与仓库里的 `E_*` 同一套形状；**不是**用户可见文案（本批不加 UI）。 */
export const E_JOURNAL_CODE: string = 'E_DECLARATION_JOURNAL';

/** 记录写盘失败（声明本身已经写成功，非致命）。 */
export const JOURNAL_REASON_WRITE_FAILED: string =
  'E_DECLARATION_JOURNAL: 声明已写好，但本机待恢复记录没有写成功';

/** 终态回读通过之后却读不回那条声明（同一份字节，理论上不可达；仍然 fail-closed 地报原因）。 */
export const JOURNAL_REASON_SOURCE_UNREADABLE: string =
  'E_DECLARATION_JOURNAL: 声明已写好，但本机待恢复记录没有写成（读不回那条声明）';

/** 记录文件读不出（权限 / IO 故障）：**不写不删**，这一轮既恢复不了也记不进新事实。 */
export const JOURNAL_REASON_READ_FAILED: string =
  'E_DECLARATION_JOURNAL: 本机待恢复记录读不出';

/** 记录文件读不懂（坏 JSON / 顶层形状不符）：**不覆盖、不删除**，原样留着等人工诊断。 */
export const JOURNAL_REASON_CORRUPT: string =
  'E_DECLARATION_JOURNAL: 本机待恢复记录读不懂';

/** 本机仓库目录还没就绪：零写入，等下一次周期。 */
export const JOURNAL_REASON_REPO_MISSING: string =
  'E_DECLARATION_JOURNAL: 本机仓库目录还没就绪，声明恢复已跳过';

/** 某一条声明没能恢复到工作副本（写 / rename / 回读失败）：记录保留，下一次周期再试。 */
export const JOURNAL_REASON_RESTORE_FAILED: string =
  'E_DECLARATION_JOURNAL: 有一条声明没能恢复到本机，下次同步再试';

/** 剪除已经生效，但「删掉记录」这一步没写成功：声明文件已删，下一次周期会再剪一次（幂等）。 */
export const JOURNAL_REASON_PRUNE_UNSAVED: string =
  'E_DECLARATION_JOURNAL: 已发布的声明没有从待恢复记录里清掉，下次同步再试';

/** 已发布的声明文件删不掉（权限 / IO）：记录**保留**，下一次周期再剪（绝不「删一半就丢记录」）。 */
export const JOURNAL_REASON_PRUNE_FAILED: string =
  'E_DECLARATION_JOURNAL: 已发布的声明文件没删掉，下次同步再试';

/**
 * 记录里有读不懂的条目：条数只在 typed 原因里出现，不进任何用户可见字符串。
 *
 * 传 `count <= 0` 返回空串（没有坏条目就没有原因），方便调用方直接赋值。
 */
export function journalDroppedReason(count: number): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return '';
  }
  return `${E_JOURNAL_CODE}: 有 ${Math.floor(count)} 条待恢复记录读不懂，已忽略`;
}

/** 一条待恢复记录（只有恢复声明文件所需的最小事实）。 */
export interface DeclarationJournalEntry {
  id: string;
  title: string;
  kind: DeclarationKind;
  createdAt: number;
}

/**
 * `parseJournal` 的结果。
 *
 * - `ok:false` = 整份文件不可用（坏 JSON / 顶层不是 `{entries:[…]}`）：调用方必须**原样保留**它，
 *   不恢复、不覆盖、不删除（记录是用户事实的唯一本地副本，读不懂不等于可以丢）；
 * - `dropped` = 文件可用、但这些条目读不懂（已跳过，不抛）。
 */
export interface DeclarationJournalParse {
  entries: DeclarationJournalEntry[];
  dropped: number;
  ok: boolean;
}

/** 一条记录必须**恰好**有的四个键（顺序无关；多一个、少一个都拒）。 */
const ENTRY_KEYS: string[] = ['id', 'title', 'kind', 'createdAt'];

/** 记录文件正文：顶层恰好一个 `entries` 数组（键名是契约，不能用变量拼）。 */
interface DeclarationJournalDoc {
  entries: DeclarationJournalEntry[];
}

// ---------------------------------------------------------------- 内部：形状校验（与声明模型同口径）

/** `kind` 归一：只认两个字面量；未知值返回 `null`（不回落成 chat）。 */
function kindOf(value: unknown): DeclarationKind | null {
  if (value === DECLARED_KIND_CHAT) {
    return DECLARED_KIND_CHAT;
  }
  if (value === DECLARED_KIND_DOTS) {
    return DECLARED_KIND_DOTS;
  }
  return null;
}

/** 整数毫秒（有限、整数、非负）：`createdAt` 的唯一合法形状。 */
function isEpochMs(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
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
 * 一条记录的严格校验（与 `parseDeclaration` 同一套值规则，只是少了 `origin/messageCount/sha256`）。
 *
 * 任何一条不满足 ⇒ `null`；调用方据此丢弃并计数，绝不修正、绝不补默认值。
 */
function entryOf(raw: unknown): DeclarationJournalEntry | null {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const doc: Record<string, unknown> = raw as Record<string, unknown>;
  if (!hasExactEntryKeys(doc)) {
    return null;
  }
  const id: string = typeof doc.id === 'string' ? doc.id : '';
  if (!isChatSessionId(id)) {
    return null;
  }
  const title: string = typeof doc.title === 'string' ? doc.title : '';
  if (title.indexOf('\n') >= 0 || title.indexOf('\r') >= 0) {
    return null;
  }
  if (title !== title.trim()) {
    return null;
  }
  if (titleProblem(title) !== '') {
    return null;
  }
  const kind: DeclarationKind | null = kindOf(doc.kind);
  if (kind === null) {
    return null;
  }
  const createdAt: number = typeof doc.createdAt === 'number' ? doc.createdAt : -1;
  if (!isEpochMs(createdAt)) {
    return null;
  }
  return { id: id, title: title, kind: kind, createdAt: createdAt };
}

/** 一个值是不是一条可用的记录（写侧在追加之前用它 fail-closed，绝不写进半条）。 */
export function isJournalEntry(value: unknown): boolean {
  return entryOf(value) !== null;
}

/** 同一 id 只留**先出现**的那一条（写侧不会产生重复；手改出来的重复按“先到先得”定序）。 */
function dedupeById(entries: DeclarationJournalEntry[]): DeclarationJournalEntry[] {
  const out: DeclarationJournalEntry[] = [];
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < entries.length; index++) {
    const entry: DeclarationJournalEntry = entries[index];
    if (seen[entry.id] === true) {
      continue;
    }
    seen[entry.id] = true;
    out.push(entry);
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
 * 空文本 / 只有空白 = **没有记录**（`ok:true, entries:[], dropped:0`）：这是「声明从来没写过」与
 * 「记录已被删空」的正常状态，调用方据此走零写入的便宜路径。
 *
 * 坏 JSON / 顶层不是对象 / 缺 `entries` / `entries` 不是数组 ⇒ `ok:false`（整份不可用，见
 * `DeclarationJournalParse`）。条目级问题只影响那一条（`dropped += 1`）。
 */
export function parseJournal(text: string): DeclarationJournalParse {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { entries: [], dropped: 0, ok: true };
  }
  const raw: Record<string, unknown> | null = parseRawDoc(text);
  if (raw === null) {
    return { entries: [], dropped: 0, ok: false };
  }
  const topKeys: string[] = Object.keys(raw);
  if (topKeys.length !== 1 || topKeys[0] !== JOURNAL_TOP_KEY) {
    return { entries: [], dropped: 0, ok: false };
  }
  const list: unknown = raw[JOURNAL_TOP_KEY];
  if (!Array.isArray(list)) {
    return { entries: [], dropped: 0, ok: false };
  }
  const entries: DeclarationJournalEntry[] = [];
  let dropped: number = 0;
  for (let index = 0; index < list.length; index++) {
    const entry: DeclarationJournalEntry | null = entryOf(list[index]);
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
 * 记录的规范字节：`{"entries":[…]} + "\n"`，键序固定 `id,title,kind,createdAt`，紧凑 `JSON.stringify`。
 *
 * 坏条目在这里**静默跳过**（它们进不来，也不该把一个整体写成半份）；重复 id 只留先出现的一条。
 * 本函数永不抛：`entries` 不是数组时按空记录处理（写一个可用的空记录，而不是写半个 JSON）。
 */
export function journalTextOf(entries: DeclarationJournalEntry[]): string {
  const list: DeclarationJournalEntry[] = Array.isArray(entries) ? entries : [];
  const valid: DeclarationJournalEntry[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry: DeclarationJournalEntry | null = entryOf(list[index]);
    if (entry === null) {
      continue;
    }
    valid.push(entry);
  }
  const doc: DeclarationJournalDoc = { entries: dedupeById(valid) };
  return `${JSON.stringify(doc)}\n`;
}

// ---------------------------------------------------------------- 增 / 删（全部返回新数组，不改入参）

/**
 * 写入 / 覆盖一条记录：同 id 已在 ⇒ **原地替换**（后写的事实胜出，顺序不变）；否则追加到末尾。
 *
 * 入参里的坏条目被忽略（不是这里的职责：调用方拿到的就是 `parseJournal` 的产物）。
 * `entry` 自身不合法（id / 标题 / kind / createdAt 任一不符）⇒ 返回入参的**校验后副本**，不追加，
 * 调用方据此判定「没有写进去」（返回值长度与 id 是否出现即可）。
 */
export function upsertEntry(
  entries: DeclarationJournalEntry[],
  entry: DeclarationJournalEntry
): DeclarationJournalEntry[] {
  const base: DeclarationJournalEntry[] = [];
  const list: DeclarationJournalEntry[] = Array.isArray(entries) ? entries : [];
  for (let index = 0; index < list.length; index++) {
    const valid: DeclarationJournalEntry | null = entryOf(list[index]);
    if (valid !== null) {
      base.push(valid);
    }
  }
  const next: DeclarationJournalEntry | null = entryOf(entry);
  if (next === null) {
    return dedupeById(base);
  }
  const out: DeclarationJournalEntry[] = [];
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
export function dropEntry(entries: DeclarationJournalEntry[], id: string): DeclarationJournalEntry[] {
  const out: DeclarationJournalEntry[] = [];
  const list: DeclarationJournalEntry[] = Array.isArray(entries) ? entries : [];
  for (let index = 0; index < list.length; index++) {
    const valid: DeclarationJournalEntry | null = entryOf(list[index]);
    if (valid === null) {
      continue;
    }
    if (typeof id === 'string' && valid.id === id) {
      continue;
    }
    out.push(valid);
  }
  return out;
}
