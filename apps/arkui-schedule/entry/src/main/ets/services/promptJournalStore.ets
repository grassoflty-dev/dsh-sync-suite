/**
 * mod-app-chat-composer（b52）：消息待恢复记录的 **IO 层**（`docs/CHAT-SEND-PATH.md` §3）。
 *
 * 它只做四件事，且每一件都「要么做到、要么报 typed 原因」，**方法本身不向调用方抛异常**。
 * 「不阻断同步周期」的确切含义只有一句：周期入口**不依赖**这些方法的返回值，所以记录读 / 写失败
 * 不会让这一轮同步失败。代价照实说：记录写不进去、或读不懂时，本机就**没有这一条待恢复消息的
 * 记录**，它只能靠工作副本里现存的字节被同步带走（工作副本一旦被 reset 打回，就没有东西能恢复它）。
 * 所以这里既不说「什么都不会丢」，也不说「绝不阻断任何东西」：能保证的只是「不抛、不升级成同步失败」。
 *
 * 1. `append(filesDir, entry)` —— 消息文件终态回读通过之后，把同一条事实记进
 *    `<filesDir>/chat-prompts-pending.json`（**仓库之外**：`git status` 只看工作副本，所以它既不会进
 *    `stagePathsForCycle`，也不会被任何一次 `reset --hard origin/main` 波及；路径从 `<filesDir>` 根
 *    拼出来，**绝不**从 `git-repo` 拼、也绝不调会 `mkdirp` 的仓库根方法）；
 * 2. `load(filesDir)` —— 读回记录；读不出 / 读不懂一律 `[]`（绝不抛，也绝不覆盖那个坏文件）；
 * 3. `pendingCountFor(filesDir, sessionId)` —— 会话页那一句本机事实的 N，**只数这个会话**；
 * 4. `reconcile(filesDir, reader)` —— 每个 v2 周期开跑之前把记录与共享仓库对齐：
 *    * 出队**只有一个判据**：`reader(relPath)` 读回 `origin/main` 上那份字节，且与
 *      `promptBytesOfEntry(entry)` **逐字节相等**（`isPromptInSharedRepo`）—— 这是「这条消息真的在
 *      共享仓库里」的唯一证明。`null` / 抛错 / 空串一律**证明不了**，记录保留。**绝不**把
 *      「工作副本里有这个文件」当判据：工作副本会被 reset 打回，文件在不在都不构成证据；
 *    * 其余情况**恢复**：工作副本缺这个文件、或字节不同 ⇒ tmp 写 → 回读 → rename → 终态回读；
 *    * `reader` 抛错**只影响那一条**（当成证明不了），绝不中断循环、绝不抛给周期；
 *    * 出现过出队才重写记录（`promptJournalTextOf(remaining)` + 回读校验）；重写失败只报
 *      `PROMPT_JOURNAL_REASON_PRUNE_UNSAVED`，下一轮会再剪一次（幂等，删除是随提交出发的）。
 *
 * **没有 TTL、没有条数上限、没有按时间剪除**：一条消息在仓库外的事实只有「进仓库」这一个终点。
 * 「发出去了多久」「本机记录多少条」都不构成删除理由（与 `declarationJournalStore` 同一条纪律；
 * v1 没有回执，出队只看文件真的在仓库里，见 `docs/CHAT-SEND-PATH.md` §5）。
 *
 * 并发：本模块不拿提交锁。它只读写「自己有记录的那个 id」的文件，`append` 是同步的；
 * 周期入口在读脏路径之前调用 `reconcile`，所以恢复 / 出队的结果会随**这一轮**提交出发。
 *
 * 记账格式与全部形状校验都在纯模型 `model/promptJournal.ts`（本模块不重写任何一条规则）；
 * 本文件**不读时钟**：tmp 后缀用事实里的 id（不是时间戳），因此「按时间剪除」在这里连原料都没有。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import {
  PROMPT_JOURNAL_FILE_NAME, PROMPT_JOURNAL_REASON_CORRUPT, PROMPT_JOURNAL_REASON_PRUNE_UNSAVED,
  PROMPT_JOURNAL_REASON_READ_FAILED, PROMPT_JOURNAL_REASON_REPO_MISSING,
  PROMPT_JOURNAL_REASON_RESTORE_FAILED, PROMPT_JOURNAL_REASON_WRITE_FAILED,
  dropPromptJournalEntry, isPromptInSharedRepo, isPromptJournalEntry, parsePromptJournal,
  pendingCountFor as pendingCountInJournal, promptBytesOfEntry, promptJournalDroppedReason,
  promptJournalTextOf, upsertPromptJournalEntry
} from '../model/promptJournal';
import type { PromptJournalEntry, PromptJournalParse } from '../model/promptJournal';
import { promptPathOf } from '../model/chatPrompt';

/** 仓库工作副本根目录名（与 `chatStore` / `chatDeclarationStore` 同一个约定）。 */
const REPO_DIR_NAME: string = 'git-repo';

/** 原子替换的临时文件中缀（与其它 store 同一套命名；后缀是事实里的 id，不是时间）。 */
const TMP_INFIX: string = '.tmp-';

/** `restoreOne` 的三态（用数字而不是字符串联合：ArkTS 侧最保守，也便于测试逐值断言）。 */
const RESTORE_UNCHANGED: number = 0;
const RESTORE_WRITTEN: number = 1;
const RESTORE_FAILED: number = -1;

/**
 * 一次 reconcile 的结果。
 *
 * `restored` = 真正重写了几个消息文件；`pruned` = 因为消息**已经逐字节在共享仓库里**而出了几条记录；
 * `reason` 是**非致命**的 typed 中文原因（空串 = 一切干净）。周期入口只把它当诊断信息，绝不当同步失败。
 */
export interface PromptReconcileOutcome {
  restored: number;
  pruned: number;
  reason: string;
}

/** 干净结果（每次返回新对象，调用方拿到的不会被后续调用改写）。 */
function cleanOutcome(): PromptReconcileOutcome {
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

export class PromptJournalStore {
  /** 记录文件路径：`<filesDir>/chat-prompts-pending.json`（**仓库之外**，与仓库工作副本同一个上级）。 */
  journalPath(filesDir: string): string {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return '';
    }
    return `${dir}/${PROMPT_JOURNAL_FILE_NAME}`;
  }

  /** 本机工作副本根：`<filesDir>/git-repo`（与其它 store 同一个约定，绝不在这里 mkdirp）。 */
  repoRoot(filesDir: string): string {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return '';
    }
    return `${dir}/${REPO_DIR_NAME}`;
  }

  // ------------------------------------------------------------------ 写：消息成功后追加一条记录

  /**
   * 追加 / 覆盖一条记录，返回 **typed 非致命原因**（空串 = 已经写好了）。
   *
   * 四种「写不进去」都只返回原因，绝不抛、绝不改写调用方已经成功的消息：
   * 记录读不出（`PROMPT_JOURNAL_REASON_READ_FAILED`）、记录读不懂
   * （`PROMPT_JOURNAL_REASON_CORRUPT`，**原样保留**不覆盖）、写盘 / 回读失败
   * （`PROMPT_JOURNAL_REASON_WRITE_FAILED`）。条目本身不合法也归最后一个（fail-closed）。
   *
   * 已经一字不差时**零写入**（同一条事实重复记不会产生任何 IO）。
   * 任何失败都不动正式文件：原子替换保证失败发生在 rename 之前。
   */
  append(filesDir: string, entry: PromptJournalEntry): string {
    try {
      const dir: string = cleanDir(filesDir);
      if (dir.length === 0 || !isPromptJournalEntry(entry)) {
        return PROMPT_JOURNAL_REASON_WRITE_FAILED;
      }
      const path: string = this.journalPath(dir);
      let current: PromptJournalEntry[] = [];
      if (this.fileExists(path)) {
        const text: string | null = this.readText(path);
        if (text === null) {
          return PROMPT_JOURNAL_REASON_READ_FAILED;
        }
        const parsed: PromptJournalParse = parsePromptJournal(text);
        if (!parsed.ok) {
          // 读不懂的记录是用户事实的唯一本地副本：绝不覆盖它（宁可这一条没有记录）。
          return PROMPT_JOURNAL_REASON_CORRUPT;
        }
        current = parsed.entries;
      }
      const next: PromptJournalEntry[] = upsertPromptJournalEntry(current, entry);
      const before: string = promptJournalTextOf(current);
      const after: string = promptJournalTextOf(next);
      if (before === after) {
        return '';
      }
      // tmp 后缀用这条记录自己的 id：既唯一，又不给本文件引入任何时钟依赖。
      if (!this.writeTextAtomic(path, after, entry.id)) {
        return PROMPT_JOURNAL_REASON_WRITE_FAILED;
      }
      return '';
    } catch (error) {
      return PROMPT_JOURNAL_REASON_WRITE_FAILED;
    }
  }

  // ------------------------------------------------------------------ 读

  /**
   * 读回记录里的合法条目（**永不抛**）：没有文件、读不出、读不懂一律 `[]`。
   *
   * 坏条目已经被模型丢弃并计数（`dropped`），本方法只回答「现在有哪些能用的记录」。
   */
  load(filesDir: string): PromptJournalEntry[] {
    try {
      const dir: string = cleanDir(filesDir);
      if (dir.length === 0) {
        return [];
      }
      const path: string = this.journalPath(dir);
      if (!this.fileExists(path)) {
        return [];
      }
      const text: string | null = this.readText(path);
      if (text === null) {
        return [];
      }
      const parsed: PromptJournalParse = parsePromptJournal(text);
      if (!parsed.ok) {
        return [];
      }
      return parsed.entries;
    } catch (error) {
      return [];
    }
  }

  /**
   * 某个会话里还在等同步的消息条数（会话页那一句本机事实的 N）。
   *
   * 只数**这个会话**的记录，且只数合法条目（判据在模型里的 `pendingCountFor`，本方法不复制规则）；
   * 任何失败一律 0 —— 一个数字读不出来时宁可不显示，也不显示别人的 / 不存在的条数。
   */
  pendingCountFor(filesDir: string, sessionId: string): number {
    try {
      return pendingCountInJournal(this.load(filesDir), sessionId);
    } catch (error) {
      return 0;
    }
  }

  // ------------------------------------------------------------------ 周期入口：恢复 / 出队

  /**
   * 把记录与共享仓库对齐（周期开跑之前调用；**永不抛**）。
   *
   * 出队判据只有 `isPromptInSharedRepo(远端字节, canonical)` 一条；`reader` 抛错或读回空串
   * 都只是「这一条证明不了」，记录保留并继续下一条。恢复不需要桥：它写的是本机工作副本。
   */
  async reconcile(
    filesDir: string,
    reader: (relPath: string) => Promise<string>
  ): Promise<PromptReconcileOutcome> {
    try {
      return await this.reconcileOnce(filesDir, reader);
    } catch (error) {
      // 任何未预料的异常都收敛成 typed 原因：消息恢复失败绝不升级成同步失败。
      return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_RESTORE_FAILED };
    }
  }

  /** reconcile 的本体（异常由 `reconcile` 兜底）。 */
  private async reconcileOnce(
    filesDir: string,
    reader: (relPath: string) => Promise<string>
  ): Promise<PromptReconcileOutcome> {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_READ_FAILED };
    }
    const path: string = this.journalPath(dir);
    // 最便宜的 no-op：没有记录文件 = 从来没写过消息（或记录已删空）⇒ 零写入、零 git 调用、零 IO。
    if (!this.fileExists(path)) {
      return cleanOutcome();
    }
    const text: string | null = this.readText(path);
    if (text === null) {
      return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_READ_FAILED };
    }
    const parsed: PromptJournalParse = parsePromptJournal(text);
    if (!parsed.ok) {
      return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_CORRUPT };
    }
    if (parsed.entries.length === 0) {
      // 记录在、但没有可用条目：不动文件、不重建工作副本（坏条目只报数）。
      return { restored: 0, pruned: 0, reason: promptJournalDroppedReason(parsed.dropped) };
    }
    const root: string = this.repoRoot(dir);
    if (root.length === 0 || !this.fileExists(root)) {
      return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_REPO_MISSING };
    }

    let restored: number = 0;
    let pruned: number = 0;
    let reason: string = promptJournalDroppedReason(parsed.dropped);
    const prunedIds: string[] = [];
    for (let index = 0; index < parsed.entries.length; index++) {
      const entry: PromptJournalEntry = parsed.entries[index];
      // 这条记录原本那条消息的字节：'' 表示重建不出来（坏条目），计入失败但绝不丢。
      const canonical: string = promptBytesOfEntry(entry);
      if (canonical.length === 0) {
        reason = PROMPT_JOURNAL_REASON_RESTORE_FAILED;
        continue;
      }
      const relPath: string = promptPathOf(entry.sessionId, entry.id);
      if (relPath.length === 0) {
        reason = PROMPT_JOURNAL_REASON_RESTORE_FAILED;
        continue;
      }
      const remote: string | null = await this.readRemote(reader, relPath);
      if (isPromptInSharedRepo(remote, canonical)) {
        // 只有逐字节相等才算证明：这一条已经真的在共享仓库里 ⇒ 出队。
        prunedIds.push(entry.id);
        pruned += 1;
        continue;
      }
      const state: number = this.restoreOne(root, relPath, canonical, entry.id);
      if (state === RESTORE_WRITTEN) {
        restored += 1;
        continue;
      }
      if (state === RESTORE_FAILED) {
        reason = PROMPT_JOURNAL_REASON_RESTORE_FAILED;
      }
    }

    if (prunedIds.length > 0) {
      let remaining: PromptJournalEntry[] = parsed.entries;
      for (let index = 0; index < prunedIds.length; index++) {
        remaining = dropPromptJournalEntry(remaining, prunedIds[index]);
      }
      const nextText: string = promptJournalTextOf(remaining);
      if (!this.writeTextAtomic(path, nextText, 'prune')) {
        // 出队这一步没写成功：下一次周期还会再出队（此时消息已在仓库里 ⇒ 直接走到出队，幂等）。
        reason = PROMPT_JOURNAL_REASON_PRUNE_UNSAVED;
      }
    }
    return { restored: restored, pruned: pruned, reason: reason };
  }

  /**
   * 读共享仓库里那条消息的字节：`null` = **证明不了**（reader 抛错 / 回空串 / 回非字符串）。
   *
   * 这是「桥没就绪」唯一会进来的地方：它只让这一条不出队，绝不中断循环、绝不抛给周期。
   */
  private async readRemote(
    reader: (relPath: string) => Promise<string>,
    relPath: string
  ): Promise<string | null> {
    try {
      const remote: string = await reader(relPath);
      if (typeof remote !== 'string' || remote.length === 0) {
        return null;
      }
      return remote;
    } catch (error) {
      return null;
    }
  }

  /**
   * 从记录恢复一条消息：字节相同 ⇒ 不动；缺失 / 不同 ⇒ 原子重写并终态回读。
   *
   * 返回值见 `RESTORE_*`。写失败时**不留**半个文件（tmp 由 `writeTextAtomic` 自己收拾），记录保留。
   */
  private restoreOne(root: string, relPath: string, canonical: string, tag: string): number {
    const path: string = `${root}/${relPath}`;
    const existing: string | null = this.readText(path);
    // 字节比较在前：已经逐字相同就一个字节都不写（也绝不把「别的合法内容」当成待修的东西乱盖）。
    if (existing !== null && existing === canonical) {
      return RESTORE_UNCHANGED;
    }
    if (!this.ensureParentDir(path)) {
      return RESTORE_FAILED;
    }
    if (!this.writeTextAtomic(path, canonical, tag)) {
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
   * 原子写：tmp 写 → 回读一致 → rename → **终态回读一致**。
   *
   * rename **之前**的任何一步失败都删掉**自己**的 tmp 并返回 false，正式文件一个字节都没动
   * （也绝不留下会被下一次读目录扫到的残留）。
   *
   * **终态回读不一致时没有回滚**（评审 P3-4：旧注释写「退回原内容」，代码并没有这么做）：rename 已经
   * 把新字节换进去了，这里只返回 false，既不删也不还原。**为什么不删**——这条理由只对**记录文件**成立
   * （调用方是 `append` 与出队重写的 `prune`）：那份文件就是整个待恢复记录，删掉等于把里面每一条记录
   * 一起丢掉，换不回任何东西。本方法也用于恢复时写消息文件（`chat-prompts/<sessionId>/<id>.json`），
   * 那里**没有**这条理由——删掉一条消息文件同样换不回东西，但结论是不删，而不是「删掉会丢一整本账」。
   * 后果照实说（记录文件）：下一次 `load()` 读到的是一个坏信封（`PROMPT_JOURNAL_REASON_CORRUPT`），
   * 于是那一轮既不剪除也不恢复任何一条；消息文件本身一个字节都没被碰（本模块在恢复时才写消息文件，
   * 记录只在出队后重写）。
   *
   * `tag` 只用来拼 tmp 后缀（**不是时间戳**）：append 传记录 id，出队重写传字面量 `prune`。
   * 结果是：本文件一次都不读时钟，「按时间剪除」无从谈起。
   */
  private writeTextAtomic(path: string, text: string, tag: string): boolean {
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    const tmp: string = `${path}${TMP_INFIX}${tag}`;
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
    // 终态回读：rename 成功不等于内容对；不一致只返回 false，**不回滚**（新字节已经换进去了，
    // 这里既不删也不还原）：记录文件就此变成坏信封，下一次 load() 读到它只会返回 []；消息文件
    // 本身一个字节都没被碰（本模块只在恢复时才写它，记录只在出队后重写）。
    return this.readTextEquals(path, text);
  }

  /** 补写目录（只用于恢复时 `chat-prompts/<sessionId>/` 在 hard reset 后不存在）；建不出来 ⇒ false。 */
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
export const promptJournalStore: PromptJournalStore = new PromptJournalStore();
