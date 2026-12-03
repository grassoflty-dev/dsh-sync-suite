/**
 * mod-chat-declaration-durability（b40 / 独立评审 R1 + R13）：声明待恢复记录的**IO 层**。
 *
 * 它只做三件事，且每一件都「要么做到、要么报 typed 原因」，永不抛、绝不阻断同步周期：
 *
 * 1. `append(filesDir, entry)` —— 声明文件终态回读通过之后，把同一条事实记进
 *    `<filesDir>/chat-declarations-pending.json`（**仓库之外**，绝不在 git 工作副本里）；
 * 2. `reconcile(filesDir)` —— 每个 v2 周期**开跑之前**把记录与本机工作副本对齐：
 *    * `chats/<id>/meta.json` 已存在（电脑端已经把会话导出回来了）且声明文件还在 ⇒ 删掉仓库里那份
 *      声明文件，**记录保留**；下一次周期开始时它已经不在 ⇒ 才把记录出队（删除要真的进了仓库才算数，
 *      push 被拒时 reset 会把文件恢复回来，见 F-P3-3）。删掉之后这个 id 也不会再被电脑端当成新声明接管；
 *    * 没有载荷、声明文件缺失或字节不同 ⇒ 用记录里的 `id/title/kind/createdAt` 原子重写
 *      （tmp 写 → 回读 → rename → 终态回读，与 `chatDeclarationStore` 同一套 b35 原子模式），记录保留；
 *    * 没有载荷、文件已经逐字相同 ⇒ 什么都不做（一次 IO 都不多）；
 *    * 记录不存在 / 空 ⇒ **零写入、零 git 调用**（最便宜的 no-op）；
 * 3. 全程**不碰** `chats/<id>/**`（只 `accessSync` 读 `meta.json` 是否在），也不删除任何别的东西。
 *
 * 为什么住在这里而不是 `chatDeclarationStore` 里：`chatDeclarationStore` 要 import
 * `syncProtocolStore`（`kickCycle`），若周期入口再反过来 import 它，就在服务层形成第一个**运行时循环
 * import**；把 reconcile 的 IO 放进这个不 import 任何服务/桥的模块，依赖图仍是单向的
 * （`chatDeclarationStore` → 本模块；`syncProtocolStore` → 本模块），而
 * `chatDeclarationStore.reconcile()` 仍作为同一实现的对外入口。
 *
 * 并发：本模块不拿提交锁。它只会读写「自己有记录的那个 id」的文件 —— 新 id 的记录只在声明写成功之后
 * 才出现，所以不可能与一次正在进行的 `declare()` 抢同一个 id；读写都是原子替换，周期入口在
 * 读脏路径之前调用它，因此恢复 / 剪除的结果会随**这一轮**提交出发。
 *
 * 记录文件路径的硬约束：`<filesDir>` 根目录，**不是** `<filesDir>/git-repo`。`git status` 只看工作副本，
 * 所以它既不会进 `stagePathsForCycle`，也不会被 `reset --hard origin/main` 波及。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import {
  JOURNAL_FILE_NAME, JOURNAL_REASON_CORRUPT, JOURNAL_REASON_PRUNE_FAILED, JOURNAL_REASON_PRUNE_UNSAVED,
  JOURNAL_REASON_READ_FAILED, JOURNAL_REASON_REPO_MISSING, JOURNAL_REASON_RESTORE_FAILED,
  JOURNAL_REASON_WRITE_FAILED,
  dropEntry, isJournalEntry, journalDroppedReason, journalTextOf, parseJournal, upsertEntry
} from '../model/declarationJournal';
import type { DeclarationJournalEntry, DeclarationJournalParse } from '../model/declarationJournal';
import { buildDeclarationText, declarationPathOf } from '../model/chatDeclaration';

/** 仓库工作副本根目录名（与 `chatStore` / `chatDeclarationStore` 同一个约定）。 */
const REPO_DIR_NAME: string = 'git-repo';

/** 电脑端导出载荷的目录与「已发布」判据文件。 */
const CHATS_DIR_NAME: string = 'chats';
const META_FILE_NAME: string = 'meta.json';

/** 原子替换的临时文件中缀（与 store / 周期同一套命名）。 */
const TMP_INFIX: string = '.tmp-';

/** `restoreOne` 的三态（用数字而不是字符串联合：ArkTS 侧最保守，也便于测试逐值断言）。 */
const RESTORE_UNCHANGED: number = 0;
const RESTORE_WRITTEN: number = 1;
const RESTORE_FAILED: number = -1;

/**
 * 一次 reconcile 的结果。
 *
 * `restored` = 真正重写了几个声明文件；`pruned` = 因为载荷已发布而**出队**了几条记录
 * （删除文件的那一轮只删、不出队，见 `reconcile` 的两轮语义）；`reason` 是**非致命**的 typed 中文
 * 原因（空串 = 一切干净），周期入口只把它当诊断信息，绝不当失败。
 */
export interface DeclarationReconcileOutcome {
  restored: number;
  pruned: number;
  reason: string;
}

/** 干净结果（每次返回新对象，调用方拿到的不会被后续调用改写）。 */
function cleanOutcome(): DeclarationReconcileOutcome {
  return { restored: 0, pruned: 0, reason: '' };
}

/**
 * 目录归一：反斜杠 → 正斜杠、去掉尾部分隔符；非字符串 / 空串 → 空串（后续一切当「没有目录」）。
 *
 * 只做字符串归一，不 `mkdir`、不 `stat` —— 路径存在与否由调用方用 `fileExists` 判。
 */
function cleanDir(dir: string): string {
  if (typeof dir !== 'string') {
    return '';
  }
  let text: string = dir.replace(/\\/g, '/');
  while (text.length > 1 && text.charAt(text.length - 1) === '/') {
    text = text.slice(0, text.length - 1);
  }
  return text === '/' ? '' : text;
}

export class DeclarationJournalStore {
  /** 最近一次 `reconcile()` 的结果（诊断用；不含任何用户可见文案，也不进任何 UI 状态）。 */
  private last: DeclarationReconcileOutcome = cleanOutcome();

  /** 最近一次 reconcile 的结果（副本；调用方不可改写内部状态）。 */
  lastReconcile(): DeclarationReconcileOutcome {
    return {
      restored: this.last.restored, pruned: this.last.pruned, reason: this.last.reason
    };
  }

  /** 记录文件路径：`<filesDir>/chat-declarations-pending.json`（仓库之外）。 */
  journalPath(filesDir: string): string {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return '';
    }
    return `${dir}/${JOURNAL_FILE_NAME}`;
  }

  /** 本机工作副本根：`<filesDir>/git-repo`（与其它 store 同一个约定，绝不在这里 mkdirp）。 */
  repoRoot(filesDir: string): string {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return '';
    }
    return `${dir}/${REPO_DIR_NAME}`;
  }

  // ------------------------------------------------------------------ 写：声明成功后追加一条记录

  /**
   * 追加 / 覆盖一条记录，返回 **typed 非致命原因**（空串 = 已经写好了）。
   *
   * 三种「写不进去」都只返回原因，绝不抛、绝不改写调用方已经成功的声明：
   * 记录读不出（`JOURNAL_REASON_READ_FAILED`）、记录读不懂（`JOURNAL_REASON_CORRUPT`，**原样保留**不覆盖）、
   * 写盘 / 回读失败（`JOURNAL_REASON_WRITE_FAILED`）。条目本身不合法也归最后一个（fail-closed）。
   *
   * 已经一字不差时**零写入**（同一条事实重复记不会产生任何 IO）。
   */
  append(filesDir: string, record: DeclarationJournalEntry): string {
    try {
      const dir: string = cleanDir(filesDir);
      if (dir.length === 0 || !isJournalEntry(record)) {
        return JOURNAL_REASON_WRITE_FAILED;
      }
      const path: string = this.journalPath(dir);
      let current: DeclarationJournalEntry[] = [];
      if (this.fileExists(path)) {
        const text: string | null = this.readText(path);
        if (text === null) {
          return JOURNAL_REASON_READ_FAILED;
        }
        const parsed: DeclarationJournalParse = parseJournal(text);
        if (!parsed.ok) {
          // 读不懂的记录是用户事实的唯一本地副本：绝不覆盖它（宁可这一条没有记录）。
          return JOURNAL_REASON_CORRUPT;
        }
        current = parsed.entries;
      }
      const next: DeclarationJournalEntry[] = upsertEntry(current, record);
      const before: string = journalTextOf(current);
      const after: string = journalTextOf(next);
      if (before === after) {
        return '';
      }
      if (!this.writeTextAtomic(path, after) || !this.readTextEquals(path, after)) {
        return JOURNAL_REASON_WRITE_FAILED;
      }
      return '';
    } catch (error) {
      return JOURNAL_REASON_WRITE_FAILED;
    }
  }

  // ------------------------------------------------------------------ 周期入口：恢复 / 剪除

  /**
   * 把记录与本机工作副本对齐（周期开跑之前调用；**永不抛**）。
   *
   * 只有一种删除：`chats/<id>/meta.json` 已存在 ⇒ 删 `chat-declarations/<id>.json`。
   * 其它任何路径（`chats/<id>/**`、记录文件本身、`timeline/**`）都不碰。
   *
   * **删除与出队分两轮**（`docs/REVIEW-b40.md` §1.2 F-P3-3）：删除是随这一轮 commit/push 出发的，
   * push 被拒时 `resetHardOrigin()` 会把声明文件从 `origin/main` 恢复回工作树。如果记录在同一轮就
   * 出队，这条声明再也不会被剪（文件永远留在仓库里、电脑端每轮都扫到、又按「已发布」跳过）。
   * 所以：文件还在 ⇒ 只删、记录保留；下一次周期开始时文件已经不在 ⇒ 才把记录出队。
   * 「周期开始时的缺席」就是上一次删除真的进了仓库的确认；被拒一次只会让下一轮再删一次，
   * 每轮至多一次删除、必然收敛。
   */
  async reconcile(filesDir: string): Promise<DeclarationReconcileOutcome> {
    try {
      return this.finish(this.reconcileOnce(filesDir));
    } catch (error) {
      // 任何未预料的异常都收敛成 typed 原因：声明恢复失败绝不升级成同步失败。
      return this.finish({ restored: 0, pruned: 0, reason: JOURNAL_REASON_RESTORE_FAILED });
    }
  }

  /** 记下结果并原样返回给调用方（`lastReconcile()` 可复读）。 */
  private finish(outcome: DeclarationReconcileOutcome): DeclarationReconcileOutcome {
    this.last = { restored: outcome.restored, pruned: outcome.pruned, reason: outcome.reason };
    return outcome;
  }

  /** reconcile 的本体（同步 IO；异常由 `reconcile` 兜底）。 */
  private reconcileOnce(filesDir: string): DeclarationReconcileOutcome {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return { restored: 0, pruned: 0, reason: JOURNAL_REASON_READ_FAILED };
    }
    const path: string = this.journalPath(dir);
    // 最便宜的 no-op：没有记录文件 = 从来没写过声明（或记录已删空）⇒ 零写入、零 git 调用。
    if (!this.fileExists(path)) {
      return cleanOutcome();
    }
    const text: string | null = this.readText(path);
    if (text === null) {
      return { restored: 0, pruned: 0, reason: JOURNAL_REASON_READ_FAILED };
    }
    const parsed: DeclarationJournalParse = parseJournal(text);
    if (!parsed.ok) {
      return { restored: 0, pruned: 0, reason: JOURNAL_REASON_CORRUPT };
    }
    if (parsed.entries.length === 0) {
      // 记录在、但没有可用条目：不动文件、不重建工作副本（坏条目只报数）。
      return { restored: 0, pruned: 0, reason: journalDroppedReason(parsed.dropped) };
    }
    const root: string = this.repoRoot(dir);
    if (root.length === 0 || !this.fileExists(root)) {
      return { restored: 0, pruned: 0, reason: JOURNAL_REASON_REPO_MISSING };
    }

    let restored: number = 0;
    let pruned: number = 0;
    let reason: string = journalDroppedReason(parsed.dropped);
    const dropped: string[] = [];
    for (let index = 0; index < parsed.entries.length; index++) {
      const record: DeclarationJournalEntry = parsed.entries[index];
      // 已发布判据只读 `chats/<id>/meta.json`：载荷是电脑端导出的产物，平板只读不写。
      if (this.fileExists(`${root}/${CHATS_DIR_NAME}/${record.id}/${META_FILE_NAME}`)) {
        const declarationPath: string = this.declarationPath(root, record.id);
        if (declarationPath.length === 0) {
          reason = JOURNAL_REASON_PRUNE_FAILED;
          continue;
        }
        // F-P3-3：文件还在 ⇒ 只删、**记录保留**（删除要随这一轮 push 才算数）；下一次周期开始时
        // 文件已经不在 ⇒ 才出队（缺席 = 上一次删除真的进了仓库的确认）。被拒一次只会让下一轮再删一次。
        if (this.fileExists(declarationPath)) {
          if (!this.removeFile(declarationPath)) {
            reason = JOURNAL_REASON_PRUNE_FAILED;
          }
          continue;
        }
        dropped.push(record.id);
        pruned += 1;
        continue;
      }
      const state: number = this.restoreOne(root, record);
      if (state === RESTORE_WRITTEN) {
        restored += 1;
        continue;
      }
      if (state === RESTORE_FAILED) {
        reason = JOURNAL_REASON_RESTORE_FAILED;
      }
    }

    if (dropped.length > 0) {
      let remaining: DeclarationJournalEntry[] = parsed.entries;
      for (let index = 0; index < dropped.length; index++) {
        remaining = dropEntry(remaining, dropped[index]);
      }
      const nextText: string = journalTextOf(remaining);
      if (!this.writeTextAtomic(path, nextText) || !this.readTextEquals(path, nextText)) {
        // 出队这一步没写成功：下一次周期还会再出队（此时文件已不在 ⇒ 直接走到出队，幂等）。
        reason = JOURNAL_REASON_PRUNE_UNSAVED;
      }
    }
    return { restored: restored, pruned: pruned, reason: reason };
  }

  /** 仓库里那条声明的绝对路径（id 不合法 ⇒ 空串，绝不拼坏路径）。 */
  private declarationPath(root: string, id: string): string {
    const rel: string = declarationPathOf(id);
    if (rel.length === 0) {
      return '';
    }
    return `${root}/${rel}`;
  }

  /**
   * 从记录恢复一条声明：字节相同 ⇒ 不动；缺失 / 不同 ⇒ 原子重写并终态回读。
   *
   * 返回值见 `RESTORE_*`。写失败时**不留**半个文件（tmp 由 `writeTextAtomic` 自己收拾），记录保留。
   */
  private restoreOne(root: string, record: DeclarationJournalEntry): number {
    const path: string = this.declarationPath(root, record.id);
    if (path.length === 0) {
      return RESTORE_FAILED;
    }
    const text: string = buildDeclarationText(record.id, record.title, record.kind, record.createdAt);
    if (text.length === 0) {
      return RESTORE_FAILED;
    }
    const existing: string | null = this.readText(path);
    // 字节比较在前：已经逐字相同就一个字节都不写（也绝不把「别的合法内容」当成待修的东西乱盖）。
    if (existing !== null && existing === text) {
      return RESTORE_UNCHANGED;
    }
    if (!this.ensureParentDir(path)) {
      return RESTORE_FAILED;
    }
    if (!this.writeTextAtomic(path, text)) {
      return RESTORE_FAILED;
    }
    if (!this.readTextEquals(path, text)) {
      this.removeFile(path);
      return RESTORE_FAILED;
    }
    return RESTORE_WRITTEN;
  }

  // ------------------------------------------------------------------ 文件原语（全部不抛，失败即 false）

  /** 文件 / 目录是否存在（`accessSync` 抛异常一律归一成 false）。 */
  private fileExists(path: string): boolean {
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    try {
      return fs.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  /** 读文本；读不到 / 读出错 ⇒ `null`（调用方据此区分「没有」与「空」）。 */
  private readText(path: string): string | null {
    if (typeof path !== 'string' || path.length === 0) {
      return null;
    }
    try {
      return fs.readTextSync(path);
    } catch (error) {
      return null;
    }
  }

  /** 读回一个文件并与期望字节比较（读不到 / 不一致都 false；绝不抛）。 */
  private readTextEquals(path: string, text: string): boolean {
    const actual: string | null = this.readText(path);
    return actual !== null && actual === text;
  }

  /**
   * 原子写：tmp 写 → 回读一致 → rename。任何一步失败都删掉**自己**的 tmp 并返回 false，
   * 正式文件一个字节都没动（也绝不留下会被下一次读目录扫到的残留）。
   */
  private writeTextAtomic(path: string, text: string): boolean {
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    const tmp: string = `${path}${TMP_INFIX}${Date.now()}`;
    let file: fs.File | null = null;
    try {
      file = fs.openSync(tmp, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, text);
      fs.closeSync(file);
      file = null;
    } catch (error) {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch (closeError) {
          // 关闭失败也不改变结论
        }
      }
      this.removeFile(tmp);
      return false;
    }
    if (!this.readTextEquals(tmp, text)) {
      this.removeFile(tmp);
      return false;
    }
    try {
      fs.renameSync(tmp, path);
    } catch (error) {
      this.removeFile(tmp);
      return false;
    }
    return true;
  }

  /** 补写目录（只用于 `chat-declarations/` 目录在 hard reset 后不存在的情况）；建不出来 ⇒ false。 */
  private ensureParentDir(path: string): boolean {
    const at: number = path.lastIndexOf('/');
    if (at <= 0) {
      return false;
    }
    const dir: string = path.slice(0, at);
    if (this.fileExists(dir)) {
      return true;
    }
    try {
      fs.mkdirSync(dir, true);
    } catch (error) {
      return this.fileExists(dir);
    }
    return this.fileExists(dir);
  }

  /** 删掉一个文件（只用于本模块自己写下的路径）；删不掉 / 本来就没有 ⇒ false。 */
  private removeFile(path: string): boolean {
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    try {
      if (!this.fileExists(path)) {
        return false;
      }
      fs.unlinkSync(path);
      return true;
    } catch (error) {
      return false;
    }
  }
}

/** App 级单例（无状态：filesDir 每次由调用方显式传入，不依赖页面生命周期）。 */
export const declarationJournalStore: DeclarationJournalStore = new DeclarationJournalStore();
