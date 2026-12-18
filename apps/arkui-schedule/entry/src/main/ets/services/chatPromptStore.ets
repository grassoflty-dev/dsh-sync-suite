/**
 * mod-app-chat-composer（b52）：平板把一条消息写进共享仓库的**唯一写者**。
 *
 * 一个事实 = 一个文件 = 一个写者（`docs/CHAT-SEND-PATH.md` §2）：
 *
 * ```
 * <filesDir>/git-repo/chat-prompts/<tab-16 位小写十六进制>/<tp-16 位小写十六进制>.json
 * ```
 *
 * 写进去就是平板这一侧的全部动作：没有等待、没有回执、没有「已发出」之类的状态，也没有取消。
 * 电脑端插件在自己的周期里读它、投递、再按既有导出器把转录发布回来（b50）；平板能说的只有
 * 「本机写在共享仓库里、还在等同步带过去的消息：N 条」（那一句的文案归 `model/chatComposer.ts`，
 * 本层只提供 N）。
 *
 * 六条约定（与 `chatDeclarationStore` 同一套纪律，不是复制粘贴的巧合）：
 * 1. **复用既有目录约定**（`<filesDir>/git-repo`），绝不调 `GitSyncService.getRepoRoot()` ——
 *    那个方法会 `mkdirp`，属于写副作用；本层只在写的时候建 `chat-prompts/<sessionId>/`，
 *    并且**不替同步层建仓库根**（根不在就按写失败处理）；
 * 2. **字节形状与全部规则都在纯模型里**：`model/chatPrompt.ts` 定义 `tp-` id、路径、那一行字节与
 *    `textProblem` 的四个原因键；`model/chatComposer.ts` 定义每一句用户可见的原因。本层不写第二份；
 * 3. **写就一次写完**：tmp 写 → 回读校验 → rename → **终态回读**；**成功判据是终态回读的逐字节
 *    相等**（不是 rename 成功）。终态回读不一致时删掉刚就位的正式文件并报失败，绝不留半条消息、
 *    绝不报假成功（`ok:true` 只在磁盘上那份字节与这条消息逐字一致之后成立）；
 * 4. **id 撞名重铸**：`tp-<16 hex>` 从随机源生成，目标路径已存在就重铸，最多 3 次；耗尽即失败
 *    （不覆盖别人写的消息：那个 id 同时是宿主投递侧的幂等键）；
 * 5. **并发**：`send()` 是单飞的（双击不铸两个 id），并在**与 `hideChat` / `declare` / 同步周期
 *    同一把提交锁**（`bridgeGitRunner.withWriteLock`）内落盘，避免消息正好落在周期
 *    「读脏路径 → add → commit」的中间那一轮被漏掉；
 * 6. **持久性**：终态回读通过之后立刻把同一条事实记进 `<filesDir>/chat-prompts-pending.json`
 *    （**仓库之外**，见 `services/promptJournalStore`），再由周期入口 `reconcile()` 恢复 / 出队。
 *    这样 push 被拒 → `resetHardOrigin()` 抹掉那一轮提交时，事实仍在仓库外；记录写失败只返回
 *    typed 非致命原因（`journal` 字段），绝不把一次成功的写入翻成失败。
 *
 * `kickCycle()` 不是用户可见的「同步」控件：它跑的就是 App 每次保存后已经在跑的那条后台周期
 * （同一把单飞闸 `globalRefreshCoordinator` + 同一个 `syncProtocolStore.runConfiguredCycle()`），
 * 只为了让刚写的消息尽早出发；失败一律吞掉，既不 toast 也不抛给页面。
 *
 * 依赖方向：本层 import `syncProtocolStore` 只为 `kickCycle`；`syncProtocolStore` 在周期入口调用
 * 本层的 `reconcile()`。两处都只在**函数体内**取值，模块初始化期互不读取对方，因此这条环不会在
 * 装载阶段被求值（`unverified`：ArkTS 合并构建的证明在 Designer 那一次 Rule 9 构建里）。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { isChatSessionId } from '../model/chatDeclaration';
import { PROMPT_DIR, buildPromptText, newPromptId, parsePrompt, promptPathOf, textProblem } from '../model/chatPrompt';
import type { ChatPrompt } from '../model/chatPrompt';
import { COMPOSER_NOT_TAB_REASON, COMPOSER_WRITE_FAILED_REASON, textReasonOf } from '../model/chatComposer';
import {
  PROMPT_JOURNAL_REASON_REPO_MISSING, PROMPT_JOURNAL_REASON_RESTORE_FAILED,
  PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE
} from '../model/promptJournal';
import type { PromptJournalEntry } from '../model/promptJournal';
import { promptJournalStore } from './promptJournalStore';
import type { PromptReconcileOutcome } from './promptJournalStore';
import { globalRefreshCoordinator } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
import { bindBridgeRunner, bridgeGitRunner } from './gitRunner';
import { syncProtocolStore } from './syncProtocolStore';
import { syncStatusStore } from './syncStatusStore';

/** 仓库工作副本根目录名（与 `chatStore` / `chatDeclarationStore` 同一个约定）。 */
const REPO_DIR_NAME: string = 'git-repo';

/** 消息文件后缀（与模型里 `promptPathOf` 拼出来的后缀同值；本层只用它查撞名）。 */
const PROMPT_FILE_SUFFIX: string = '.json';

/** 生成消息 id 时最多重铸几次（撞名概率极低，3 次足够且必然终止）。 */
const ID_MAX_TRIES: number = 3;

/** 十六进制字母表（只取小写：id 必须匹配 `^tp-[0-9a-f]{16}$`）。 */
const HEX_DIGITS: string = '0123456789abcdef';

/** 并发保护（单飞）：同一时刻只允许一条消息在写入，重复点击不得铸出两个 id。 */
export const REASON_BUSY: string = '上一条消息还在写入，请稍候再试';

/**
 * 一次发送的结果：成功时 `id` 是写下的消息 id（页面可据此画本机气泡），`reason` 为空串；
 * 失败时 `id` 为空串，`reason` 是 typed 中文原因（正文问题原样来自模型 / 输入区文案，其余为写失败句）。
 *
 * `journal` 是**非致命**的 typed 原因：空串 = 这条消息也已经记进本机待恢复记录；非空 = 消息
 * **已经写成功**（`ok` 仍为 true），但「仓库之外的那份记录」没写成，原因随结果返回。页面不渲染这个
 * 原因本身（它是诊断词汇），只在它非空时把模型里那句冻结警告 `COMPOSER_JOURNAL_WARN` 显示出来：
 * 消息写在，但推送被拒 / 重启后可能丢这一条（评审 P3-2）。
 */
export interface ChatPromptSendOutcome {
  ok: boolean;
  id: string;
  reason: string;
  /** 可选：非致命的记录写入原因（空串 = 已记进本机待恢复记录；缺省 = 这次没走到那一步）。 */
  journal?: string;
}

/** 16 位小写十六进制随机串（消息 id 不是密钥：`Math.random` 足够，撞名由 ID_MAX_TRIES 兜住）。 */
function randomHex16(): string {
  let text: string = '';
  for (let index = 0; index < 16; index++) {
    const at: number = Math.floor(Math.random() * 16);
    text += HEX_DIGITS.charAt(at);
  }
  return text;
}

export class ChatPromptStore {
  /**
   * 应用文件目录。与 `configStore` / `chatDeclarationStore` / `syncStatusStore` 同口径：
   * 拿不到预置值就落到环境 `getContext()`，见 `filesRoot()`。
   */
  private filesDir: string = '';

  /**
   * 单飞闸：一次只跑一条 `send()`。
   *
   * 为什么不是「排队」：双击 / 连点两次「发送」在语义上是**同一个**用户动作，排队执行会铸出两个 id、
   * 让电脑端投递两条一样的消息。第二次进入直接返回 typed 原因（页面用同一条 reason 提示），绝不写盘。
   * 闸在**校验与写入之前**上，覆盖「拿锁 → 铸 id → 落盘 → 记记录 → 触发周期」整段，并在 finally 里清。
   */
  private inFlight: boolean = false;

  /**
   * 可选：显式预置 filesDir 的入口（幂等）。本层不依赖页面生命周期；拿不到预置值时
   * `filesRoot()` 会走环境 `getContext()`，所以「页面必须预置」不成立，也不该再写。
   */
  prepare(context: object): void {
    try {
      const abilityContext: common.UIAbilityContext = context as common.UIAbilityContext;
      const dir: string = abilityContext.filesDir;
      if (typeof dir === 'string' && dir.length > 0) {
        this.filesDir = dir.replace(/\\/g, '/');
      }
    } catch (error) {
      // 拿不到 context 时保持原值：`filesRoot()` 会再试一次 getContext()（永不抛给页面）
    }
  }

  /** filesDir 是否可用（判据包含 `getContext()` 兜底，回答「现在能不能拼出目录」）。 */
  isReady(): boolean {
    return this.filesDir.length > 0 || this.repoRoot().length > 0;
  }

  /**
   * 应用文件目录（`<filesDir>`）：已预置就用预置值，否则用 `getContext()` 再试一次；拿不到返回空串。
   *
   * 单独抽出来是因为待恢复记录住在 `<filesDir>` **根目录**（仓库之外），与仓库工作副本
   * `<filesDir>/git-repo` 是同一个上级 —— 两条路径必须从同一个已归一的目录拼出来。
   */
  private filesRoot(): string {
    if (this.filesDir.length === 0) {
      try {
        const context: common.UIAbilityContext = getContext() as common.UIAbilityContext;
        const dir: string = context.filesDir;
        if (typeof dir === 'string' && dir.length > 0) {
          this.filesDir = dir.replace(/\\/g, '/');
        }
      } catch (error) {
        this.filesDir = '';
      }
    }
    return this.filesDir;
  }

  /** 仓库工作副本根：`<filesDir>/git-repo`；拿不到 filesDir 时返回空串（后续一切当「无数据」）。 */
  private repoRoot(): string {
    const dir: string = this.filesRoot();
    if (dir.length === 0) {
      return '';
    }
    return `${dir}/${REPO_DIR_NAME}`;
  }

  /** 文件 / 目录是否存在（`fs.accessSync` 抛异常一律归一成 false）。 */
  private fileExists(path: string): boolean {
    if (path.length === 0) {
      return false;
    }
    try {
      return fs.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  /** 读文本（读不到 / 读出错 ⇒ `null`；绝不抛）。 */
  private readText(path: string): string | null {
    if (path.length === 0) {
      return null;
    }
    try {
      return fs.readTextSync(path);
    } catch (error) {
      return null;
    }
  }

  /** 读回一个文件并与期望字节比较（读不到 / 不一致都返回 false；绝不抛）。 */
  private readTextEquals(path: string, text: string): boolean {
    const actual: string | null = this.readText(path);
    return actual !== null && actual === text;
  }

  /**
   * 删掉本层自己留下的文件（失败路径 / 原子替换的中间产物专用）。
   *
   * 「每个失败分支都收拾自己的 tmp」是硬要求：`chat-prompts/` 里的残留会被下一次列目录扫到（电脑端
   * 也可能把它算成一条坏消息）。删不掉也不改变结果 —— 只是残留，绝不影响已经返回的 typed 失败。
   */
  private removeFileQuietly(path: string): void {
    try {
      if (this.fileExists(path)) {
        fs.unlinkSync(path);
      }
    } catch (error) {
      // 残留清理失败不改变调用方看到的结果（正式文件本来就没写成）
    }
  }

  /**
   * tmp 写 + 回读 + rename + **终态回读**（照抄 b35 的原子模式，成功判据落在最后那次回读上）。
   *
   * 失败时正式文件**一个字节都没动**，不会出现半个 JSON：任何一步失败都先删掉**自己**的 tmp
   * 再返回 false；终态回读不一致时删掉刚就位的正式文件（`removeFileQuietly(path)` 只在这一支里出现）。
   * tmp 名是 `<id>.json.tmp-<id>`，不匹配上传白名单里的 `chat-prompts/<tab>/<tp>.json`，不会被误提交。
   *
   * tmp 后缀用这条消息自己的 id（不是时间戳）：同一个目录里 id 是新的，tmp 不可能撞名，
   * 也把 `Date.now()` 留在整个文件唯一该出现的那个参数里。
   */
  private writePromptFile(path: string, text: string, tag: string): boolean {
    const tmp: string = `${path}.tmp-${tag}`;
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
      this.removeFileQuietly(tmp);
      return false;
    }
    // tmp 回读：不一致就当作没写过（正式文件此时还没被动过）。
    if (!this.readTextEquals(tmp, text)) {
      this.removeFileQuietly(tmp);
      return false;
    }
    try {
      fs.renameSync(tmp, path);
    } catch (error) {
      this.removeFileQuietly(tmp);
      return false;
    }
    // 终态回读：这才是成功判据；不一致就删掉刚就位的正式文件并报失败（不留半条消息）。
    if (!this.readTextEquals(path, text)) {
      this.removeFileQuietly(path);
      return false;
    }
    return true;
  }

  /**
   * 铸一个目录里不存在的 id（撞名重铸，最多 ID_MAX_TRIES 次；耗尽返回空串 = 不写）。
   *
   * 不覆盖已有文件：那个 id 同时是宿主投递侧的幂等键，覆盖它等于改写别人的事实。
   */
  private freshId(dir: string): string {
    for (let attempt = 0; attempt < ID_MAX_TRIES; attempt++) {
      const id: string = newPromptId(randomHex16());
      if (id.length === 0) {
        continue;
      }
      if (this.fileExists(`${dir}/${id}${PROMPT_FILE_SUFFIX}`)) {
        continue;
      }
      return id;
    }
    return '';
  }

  /**
   * 写路径专用目录：`<repo>/chat-prompts/<sessionId>`。
   *
   * 只在写的时候建目录，且**只在 `git-repo` 已经存在时**建（调用方已确认）；建不出来就以
   * 「目录是否真的在」为准，不在这里抛。
   */
  private ensureSessionDir(root: string, sessionId: string): string {
    const dir: string = `${root}/${PROMPT_DIR}/${sessionId}`;
    if (this.fileExists(dir)) {
      return dir;
    }
    try {
      fs.mkdirSync(dir, true);
    } catch (error) {
      return this.fileExists(dir) ? dir : '';
    }
    return this.fileExists(dir) ? dir : '';
  }

  /** 真正的写盘（同步、不抛）：仓库根 → 会话目录 → id → 字节 → 原子替换 + 终态回读。 */
  private writePrompt(sessionId: string, text: string): ChatPromptSendOutcome {
    try {
      const root: string = this.repoRoot();
      if (root.length === 0 || !this.fileExists(root)) {
        // 仓库根是 `GitSyncService` 的地盘：本层不代替它 mkdirp（做不到就按写失败处理）
        return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
      }
      const dir: string = this.ensureSessionDir(root, sessionId);
      if (dir.length === 0) {
        return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
      }
      const id: string = this.freshId(dir);
      if (id.length === 0) {
        return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
      }
      const relPath: string = promptPathOf(sessionId, id);
      if (relPath.length === 0) {
        return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
      }
      // 时钟只在这里读一次，而且只作为这条消息的 createdAt（记录与文件因此逐字同源）。
      const bytes: string = buildPromptText({
        id: id, sessionId: sessionId, text: text, createdAt: Date.now()
      });
      if (bytes.length === 0) {
        return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
      }
      const path: string = `${root}/${relPath}`;
      if (!this.writePromptFile(path, bytes, id)) {
        return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
      }
      return { ok: true, id: id, reason: '' };
    } catch (error) {
      return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
    }
  }

  /**
   * 把刚写成功的那条消息记进本机待恢复记录（仓库之外），返回 **typed 非致命原因**（空串 = 记好了）。
   *
   * 顺序与信任来源：不重新拼字节，而是**读回刚刚落盘的那份文件**并解析 —— 记录里的
   * `id/sessionId/text/createdAt` 因此与仓库里那一行逐字同源，`reconcile()` 用
   * `promptBytesOfEntry` 复原时字节必然相同（不需要、也不允许再取一次 `Date.now()`）。
   *
   * 任何失败（读不回 / 解析不了 / 记录写不进去）都只返回 typed 原因：一次**已经成功**的写入
   * 绝不能被「记录没写成」翻成失败（那是把可用性换成持久性，方向反了）。
   */
  private remember(sessionId: string, id: string): string {
    try {
      const root: string = this.repoRoot();
      if (root.length === 0) {
        return PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const relPath: string = promptPathOf(sessionId, id);
      if (relPath.length === 0) {
        return PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const text: string | null = this.readText(`${root}/${relPath}`);
      if (text === null) {
        return PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const doc: ChatPrompt | null = parsePrompt(text);
      if (doc === null || doc.id !== id || doc.sessionId !== sessionId) {
        return PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const entry: PromptJournalEntry = {
        id: doc.id, sessionId: doc.sessionId, text: doc.text, createdAt: doc.createdAt
      };
      // 记录住在 `<filesDir>` 根目录（仓库之外），绝不用 `repoRoot()` 拼它。
      return promptJournalStore.append(this.filesRoot(), entry);
    } catch (error) {
      return PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE;
    }
  }

  // ------------------------------------------------------------------ 写

  /**
   * 发一条消息：单飞 → `tab-` 会话闸 → 正文闸 → 取**与 hideChat / declare / 周期同一把提交锁** →
   * 铸不撞名的 id → tmp 写 + 回读 + rename + **终态回读** → 记本机记录 → 触发后台周期。
   *
   * 两道并发保护（都不是装饰）：
   * 1. `inFlight`：双击 / 连点不得铸出两个 id（第二次直接返回 typed 原因，零写入）；
   * 2. `bridgeGitRunner.withWriteLock`：与 `hideChat`、`declare`、同步周期共用同一把提交锁，
   *    避免消息落盘正好落在周期「读脏路径 → add → commit」中间（那一轮会漏掉它）。
   *    锁是 runner 实例上的队列，不需要桥就绪，因此这里没有「拿不到锁就算了」的分支。
   *
   * 任何一步不满足都**不写盘**并返回 typed 原因：拒绝就是拒绝，绝不留下半条消息、也不报假成功；
   * `ok:true` 只在**终态回读逐字节相等**之后返回。
   */
  async send(sessionId: string, text: string): Promise<ChatPromptSendOutcome> {
    if (this.inFlight) {
      return { ok: false, id: '', reason: REASON_BUSY };
    }
    this.inFlight = true;
    try {
      if (!isChatSessionId(sessionId)) {
        // v1 只接受平板自己声明、电脑采纳出来的会话（`tab-` 命名空间），别的会话一定投递不到。
        return { ok: false, id: '', reason: COMPOSER_NOT_TAB_REASON };
      }
      const problem: string = textProblem(text);
      if (problem.length > 0) {
        return { ok: false, id: '', reason: textReasonOf(problem) };
      }
      const outcome: ChatPromptSendOutcome = await bridgeGitRunner.withWriteLock(
        async (): Promise<ChatPromptSendOutcome> => {
          const written: ChatPromptSendOutcome = this.writePrompt(sessionId, text);
          if (!written.ok) {
            return written;
          }
          // 记录也在这把锁里写：周期释放锁之后才 reset，所以「文件 + 待恢复记录」要么都在、
          // 要么都还没开始 —— 不会出现「文件写成功、记录还没写、reset 已经把它抹掉」的那一瞬。
          return {
            ok: true, id: written.id, reason: '', journal: this.remember(sessionId, written.id)
          };
        }
      );
      if (outcome.ok) {
        void this.kickCycle();
      }
      return outcome;
    } catch (error) {
      return { ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON };
    } finally {
      this.inFlight = false;
    }
  }

  /**
   * 把本机待恢复记录与共享仓库对齐（周期入口调用；永不抛）。
   *
   * 对外保留这个方法是为了让「消息的持久化」只有一个门面：页面 / 周期问消息的事，只问这个 store。
   * 出队判据（`origin/main` 上那份字节逐字节相等）与恢复都在 `promptJournalStore` 里。**代价要说准**
   * （评审 P3-1 记的就是原来那句「零网络 / 不阻断」不成立）：
   * - **恢复是本地、免费的**：只重写本机工作副本里那个消息文件，一次远端读都不发；
   * - **每条记录的出队证明要一次远端读**：`showMain` 走桥的 `readBlob`，桥没就绪时它自己要等
   *   `READY_TIMEOUT_MS`（10 s）才失败，所以 N 条记录最坏是 N 份这样的预算 —— 这是真实的成本；
   * - **桥不可用时连 reader 都不建**（`bridgeGitRunner.available()` 为 false）：这一轮一次远端读都不发，
   *   每条记录都只算「证明不了」⇒ 一条都不剪，恢复仍在本机照常进行（fail-safe）。
   * 本方法自己**不抛**：任何未预料的异常收敛成 typed 原因，绝不当同步失败。
   */
  async reconcile(): Promise<PromptReconcileOutcome> {
    try {
      if (this.repoRoot().length === 0) {
        return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_REPO_MISSING };
      }
      // 桥不可用时的 reader：不碰 `showMain`，立刻回答「证明不了」（空串 = 没有远端证据）。
      const unprovableReader: (relPath: string) => Promise<string> =
        async (relPath: string): Promise<string> => {
          void relPath;
          return '';
        };
      const reader: (relPath: string) => Promise<string> = bridgeGitRunner.available()
        ? (relPath: string): Promise<string> => bridgeGitRunner.showMain(relPath)
        : unprovableReader;
      return await promptJournalStore.reconcile(this.filesRoot(), reader);
    } catch (error) {
      return { restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_RESTORE_FAILED };
    }
  }

  /**
   * 这个会话里还在等同步的消息条数（会话页那一句本机事实的 N）。
   *
   * **只数本机待恢复记录里 `sessionId` 逐字相等的那几条**，不是仓库里所有消息的总数，
   * 也与投递结果无关（v1 没有回执）。记录读不出来就是 0：宁可不显示，也不显示别人的条数。
   */
  pendingCountFor(sessionId: string): number {
    try {
      if (!isChatSessionId(sessionId)) {
        return 0;
      }
      return promptJournalStore.pendingCountFor(this.filesRoot(), sessionId);
    } catch (error) {
      return 0;
    }
  }

  /**
   * 写完之后顺手触发一次既有后台周期（fire-and-forget：不 await、不 toast、永不抛）。
   *
   * 这**不是**用户可见的「同步」按钮：调用形状与 `chatDeclarationStore.kickCycle()`
   * （以及 `pages/Chats.pullAndReload()`）完全一致 —— `bindBridgeRunner` + 单飞闸
   * `globalRefreshCoordinator.runOnce` + `syncProtocolStore.runConfiguredCycle()`，也就是 App 每次
   * 保存后已经在跑的那条路；桥没就绪 / 仓库没配置时这里静默返回，失败由状态存储自己落点，
   * 本层不产生第二份错误文案。
   */
  private async kickCycle(): Promise<void> {
    try {
      bindBridgeRunner(getContext() as common.UIAbilityContext);
    } catch (error) {
      return; // 桥没就绪：消息已经落盘，等下一次周期自然会带上它
    }
    try {
      await globalRefreshCoordinator.runOnce({
        markSyncing: (): void => {
          syncStatusStore.setSyncing();
        },
        runCycle: async (): Promise<RefreshCycleResult | null> => {
          return await syncProtocolStore.runConfiguredCycle();
        }
      });
    } catch (error) {
      // 周期失败是 typed 结果（由 syncStatusStore 呈现）；这里不重复报、不打扰页面
    }
  }
}

/** App 级单例（页面共用；只持有 filesDir，不缓存消息内容）。 */
export const chatPromptStore: ChatPromptStore = new ChatPromptStore();
