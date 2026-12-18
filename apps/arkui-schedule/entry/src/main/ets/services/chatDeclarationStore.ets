/**
 * 云端会话「声明」的存储层（b40 / mod-chat-declaration）：平板这一侧的**唯一写者**。
 *
 * 机制（没有服务器、没有手动同步按钮）：两台设备本来就共用同一个 Git 仓库，
 * 平板把一条声明写进自己的工作副本，随既有 v2 同步周期 commit/push；电脑端插件在它的
 * 5 分钟周期里拉取，按 `sessionId = <id>` 无条件建会话（`docs/CHAT-DECLARATION.md` §3）。
 * **一条声明 = 一个文件 = 一个写者**：
 *
 * ```
 * <filesDir>/git-repo/
 *   chat-declarations/<tab-16 位小写十六进制>.json   ← 只由本层（平板）写：新建 = 新文件
 * ```
 *
 * 为什么不是「请求 + 回执」两个文件、也不是往 `chats/index.jsonl` 追加一行：见
 * `model/chatDeclaration.ts` 的头注释（`protect` 白名单故意不含该 index，快进的工作树对齐会把
 * 平板自己那行静默回退、且没有 outbox 可重放；保护它又会推回电脑那一版的旧字节 —— 对照测试
 * T-B40-2 钉住这个取舍）。声明写进去就是平板这一侧的全部动作 —— 没有等待、没有回执、
 * 没有 24 h 过期、没有名额上限，也没有取消（「撤回」会让电脑端的接管语义变成「取决于谁先到」）。
 *
 * 六条约定：
 * 1. **复用 chatStore 的目录约定**（`<filesDir>/git-repo`），绝不调 `GitSyncService.getRepoRoot()`
 *    ——那个方法会 `mkdirp`，属于写副作用；本层只在写的时候建 `chat-declarations/`；
 * 2. **标题 / kind / 字节形状的全部规则都在纯模型 `model/chatDeclaration.ts`**：本层不重写任何
 *    一句用户可见的句子，只负责落盘与 errno 收敛；
 * 3. **写就一次写完**：tmp 写 → 回读校验 → rename → 终态回读（b35 的原子模式 + 终态校验）；任何
 *    一步失败都把**自己**的 tmp 删掉并返回 typed 中文原因，正式文件**一个字节都没动**，
 *    绝不留半个 JSON、绝不留下会被下一次读目录扫到的残留、也绝不报假成功（`ok:true` 只在
 *    磁盘上那份字节与声明逐字一致之后成立）；
 * 4. **id 撞名重铸**：`tab-<16 hex>` 从随机源生成，目标路径已存在就重铸，最多 3 次；耗尽即失败
 *    （不覆盖别人写的声明 —— 那个 id 可能已经被电脑端接管）；
 * 5. **并发**：`declare()` 是单飞的（双击不铸两个 id），并在**与 `hideChat` 同一把提交锁**
 *    （`bridgeGitRunner.withWriteLock`）内落盘，避免声明正好落在周期「读脏路径 → add → commit」
 *    的中间那一轮被漏掉；
 * 6. **持久性（b40 durable，评审 R1/R13）**：终态回读通过之后立刻把同一条事实记进
 *    `<filesDir>/chat-declarations-pending.json`（仓库之外，见 `services/declarationJournalStore`），
 *    再由周期入口 `reconcile()` 恢复 / 剪除。这样 push 被拒 → `resetHardOrigin()` 抹掉那一轮提交时，
 *    事实仍在仓库外；记录写失败只返回 typed 非致命原因，绝不把一次成功的声明翻成失败。
 *
 * `kickCycle()` 不是用户可见的「同步」控件：它跑的就是 App 每次保存后已经在跑的那条后台周期
 * （同一把单飞闸 `globalRefreshCoordinator` + 同一个 `syncProtocolStore.runConfiguredCycle()`），
 * 只为了让刚写的声明尽早出发；失败一律吞掉，既不 toast 也不抛给页面。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import {
  CHAT_DECLARATIONS_DIR, DECLARED_KIND_CHAT, DECLARED_KIND_DOTS,
  buildDeclarationText, declarationPathOf, newChatSessionId, parseDeclaration, titleProblem
} from '../model/chatDeclaration';
import type { ChatDeclaration, DeclarationKind } from '../model/chatDeclaration';
import { JOURNAL_REASON_SOURCE_UNREADABLE } from '../model/declarationJournal';
import { declarationJournalStore } from './declarationJournalStore';
import type { DeclarationReconcileOutcome } from './declarationJournalStore';
import { globalRefreshCoordinator } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
import { bindBridgeRunner, bridgeGitRunner } from './gitRunner';
import { syncProtocolStore } from './syncProtocolStore';
import { syncStatusStore } from './syncStatusStore';

/** 仓库工作副本根目录名（与 `chatStore` 同一个约定）。 */
const REPO_DIR_NAME: string = 'git-repo';

/** 声明文件后缀（与模型里的同名常量同值；本层只用它拼文件名）。 */
const DECLARATION_SUFFIX: string = '.json';

/** 生成声明 id 时最多重铸几次（撞名概率极低，3 次足够且必然终止）。 */
const ID_MAX_TRIES: number = 3;

/** 十六进制字母表（只取小写：id 必须匹配 `^tab-[0-9a-f]{16}$`）。 */
const HEX_DIGITS: string = '0123456789abcdef';

/** 写失败唯一文案：没有写成功，也没有创建任何东西（与 b35 同形，主语换成「声明」）。 */
const REASON_WRITE: string = '声明没有写成功，没有创建任何东西';

/** 并发保护（单飞）：同一时刻只允许一条声明在写入，重复点击不得铸出两个 id。 */
export const REASON_BUSY: string = '上一条会话声明还在写入，请稍候再试';

/**
 * 一次声明的结果：成功时 `id` 是写下的声明 id（页面可据此高亮 / 打开），`reason` 为空串；
 * 失败时 `id` 为空串，`reason` 是 typed 中文原因（标题问题原样来自模型，其余为 `REASON_WRITE`）。
 *
 * `journal`（b40 durable）是**非致命**的 typed 原因：空串 = 这条声明也已经记进本机待恢复记录；
 * 非空 = 声明**已经写成功**（`ok` 仍为 true），但「仓库之外的那份记录」没写成，原因随结果返回。
 * 页面只在 `ok:false` 时读 `reason`，所以这一条不会变成第二句用户可见文案。
 */
export interface ChatDeclareOutcome {
  ok: boolean;
  id: string;
  reason: string;
  /** 可选：非致命的记录写入原因（空串 = 已记进本机待恢复记录；缺省 = 这次没走到那一步）。 */
  journal?: string;
}

/** 16 位小写十六进制随机串（声明 id 不是密钥：`Math.random` 足够，撞名由 ID_MAX_TRIES 兜住）。 */
function randomHex16(): string {
  let text: string = '';
  for (let index = 0; index < 16; index++) {
    const at: number = Math.floor(Math.random() * 16);
    text += HEX_DIGITS.charAt(at);
  }
  return text;
}

export class ChatDeclarationStore {
  /**
   * 应用文件目录。**没有页面预置这条路**（`prepare()` 当前零调用点）：本层与
   * `configStore` / `GitSyncService` / `syncStatusStore` 同口径，落到环境 `getContext()`，
   * 见 `filesRoot()`。`prepare()` / `isReady()` 只是保留的显式入口，不是运行前提。
   */
  private filesDir: string = '';

  /**
   * 单飞闸：一次只跑一条 `declare()`。
   *
   * 为什么不是「排队」：双击 / 连点两次「创建」在语义上是**同一个**用户动作，排队执行会铸出两个 id、
   * 让电脑端建两个会话。第二次进入直接返回 typed 原因（页面用同一条 reason 提示），绝不写盘。
   * 闸在**写入之前**上，覆盖「铸 id → 落盘 → 触发周期」整段。
   */
  private inFlight: boolean = false;

  /**
   * 可选：显式预置 filesDir 的入口（幂等）。**当前全仓没有调用点** —— 本层不依赖页面生命周期，
   * 拿不到预置值时 `filesRoot()` 会走环境 `getContext()`（与 `configStore` / `GitSyncService` /
   * `syncStatusStore` 同一口径），所以「页面必须在 aboutToAppear 预置」这个说法不成立，也不该再写。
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

  /**
   * filesDir 是否可用（当前没有调用点；页面若真要提示「存储未就绪」可以直接读它）。
   * 判据包含 `getContext()` 兜底，所以它回答的是「现在能不能拼出目录」，不是「页面预置过没有」。
   */
  isReady(): boolean {
    return this.filesDir.length > 0 || this.repoRoot().length > 0;
  }

  /**
   * 应用文件目录（`<filesDir>`）：已预置就用预置值，否则用 `getContext()` 再试一次；拿不到返回空串。
   *
   * 单独抽出来是因为 b40 durable 的待恢复记录住在 `<filesDir>` **根目录**（仓库之外），
   * 与仓库工作副本 `<filesDir>/git-repo` 是同一个上级 —— 两条路径必须从同一个已归一的目录拼出来。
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

  // ------------------------------------------------------------------ 写

  /**
   * 写一条声明：单飞 → 校验标题与 kind → 取**与 hideChat 同一把提交锁** → 铸不撞名的 id →
   * tmp 写 + 回读 + rename + 终态回读 → 触发后台周期。
   *
   * 两道并发保护（都不是装饰）：
   * 1. `inFlight`：双击 / 连点不得铸出两个 id（第二次直接返回 typed 原因，零写入）；
   * 2. `bridgeGitRunner.withWriteLock`：与 `hideChat`、同步周期共用同一把提交锁，避免声明落盘
   *    正好落在周期「读脏路径 → add → commit」中间（那一轮会漏掉它，用户要多等 5 分钟）。
   *    锁是 runner 实例上的队列，不需要桥就绪，因此这里没有「拿不到锁就算了」的分支。
   *
   * 任何一步不满足都**不写盘**并返回 typed 原因：拒绝就是拒绝，绝不留下半条声明、也不报假成功；
   * `ok:true` 只在**终态文件回读一致**之后返回。
   */
  async declare(title: string, kind: DeclarationKind): Promise<ChatDeclareOutcome> {
    if (this.inFlight) {
      return { ok: false, id: '', reason: REASON_BUSY };
    }
    this.inFlight = true;
    try {
      const problem: string = titleProblem(title);
      if (problem.length > 0) {
        return { ok: false, id: '', reason: problem };
      }
      if (kind !== DECLARED_KIND_CHAT && kind !== DECLARED_KIND_DOTS) {
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      const outcome: ChatDeclareOutcome = await this.declareUnderLock(title, kind);
      if (outcome.ok) {
        void this.kickCycle();
      }
      return outcome;
    } catch (error) {
      return { ok: false, id: '', reason: REASON_WRITE };
    } finally {
      this.inFlight = false;
    }
  }

  /**
   * 在提交锁内写盘：`bridgeGitRunner.withWriteLock` 与 `hideChat` / 同步周期是**同一把**闸。
   *
   * 锁本身不需要桥就绪（它是 runner 实例上的队列），所以这里没有「拿不到锁就算了」的分支 ——
   * 宁可让声明晚一次周期出发，也不在闸外落盘。`writeDeclaration` 自己永不抛，因此闸不会因为
   * 一次写失败卡死。
   *
   * **记录也在这把锁里写**（b40 durable / R1）：`runCyclePure` 的 `resetHardOrigin()` 发生在周期
   * 释放这把锁**之后**，所以「声明文件 + 它的待恢复记录」要么都在锁内落盘、要么都还没开始 ——
   * 不会出现「文件写成功、记录还没写、reset 已经把文件抹掉」的那一瞬。`writeDeclaration` 的
   * `ok:true` 本身就意味着终态回读通过（磁盘上那份字节 == 这一条声明），所以记录从这份文件读回
   * 来的四个字段与仓库里那一行同源，恢复时逐字相同。
   *
   * 记录写失败**不翻案**：`journal` 只带 typed 原因，`ok` 仍是 true（声明本身已经写成功）。
   */
  private declareUnderLock(title: string, kind: DeclarationKind): Promise<ChatDeclareOutcome> {
    return bridgeGitRunner.withWriteLock(
      async (): Promise<ChatDeclareOutcome> => {
        const written: ChatDeclareOutcome = this.writeDeclaration(title, kind);
        if (!written.ok) {
          return written;
        }
        return {
          ok: true, id: written.id, reason: written.reason, journal: this.remember(written.id)
        };
      }
    );
  }

  /** 真正的写盘（同步、不抛）：目录 → id → 字节 → 原子替换 → 终态回读。 */
  private writeDeclaration(title: string, kind: DeclarationKind): ChatDeclareOutcome {
    try {
      const root: string = this.repoRoot();
      if (root.length === 0 || !this.fileExists(root)) {
        // 仓库根是 `GitSyncService` 的地盘：本层不代替它 mkdirp（做不到就按写失败处理）
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      const dir: string = this.prepareDeclarationsDir(root);
      if (dir.length === 0) {
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      const id: string = this.freshId(dir);
      if (id.length === 0) {
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      const relPath: string = declarationPathOf(id);
      if (relPath.length === 0) {
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      const text: string = buildDeclarationText(id, title, kind, Date.now());
      if (text.length === 0) {
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      const path: string = `${root}/${relPath}`;
      try {
        this.writeDeclarationText(path, text);
      } catch (error) {
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      // ok 只在「磁盘上那份字节就是这一条声明」之后成立（rename 成功但内容不符 ⇒ 删掉、报失败）。
      if (!this.readBackMatches(path, text)) {
        this.removeFileQuietly(path);
        return { ok: false, id: '', reason: REASON_WRITE };
      }
      return { ok: true, id: id, reason: '' };
    } catch (error) {
      return { ok: false, id: '', reason: REASON_WRITE };
    }
  }

  /**
   * 写路径专用目录：`<repo>/chat-declarations`。
   *
   * 只在写的时候建目录，且**只在 `git-repo` 已经存在时**建（调用方已确认）；建不出来就以
   * 「目录是否真的在」为准，不在这里抛。
   */
  private prepareDeclarationsDir(root: string): string {
    const dir: string = `${root}/${CHAT_DECLARATIONS_DIR}`;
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

  /**
   * 铸一个目录里不存在的 id（撞名重铸，最多 ID_MAX_TRIES 次；耗尽返回空串 = 不写）。
   *
   * 不覆盖已有文件：那个 id 可能已经被电脑端接管成会话，覆盖它等于改写别人的事实。
   */
  private freshId(dir: string): string {
    for (let attempt = 0; attempt < ID_MAX_TRIES; attempt++) {
      const id: string = newChatSessionId(randomHex16());
      if (id.length === 0) {
        continue;
      }
      if (this.fileExists(`${dir}/${id}${DECLARATION_SUFFIX}`)) {
        continue;
      }
      return id;
    }
    return '';
  }

  /** 读回一个文件并与期望字节比较（读不到 / 不一致都返回 false；绝不抛）。 */
  private readBackMatches(path: string, text: string): boolean {
    try {
      return fs.readTextSync(path) === text;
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

  // ------------------------------------------------------------------ b40 durable（R1 / R13）

  /**
   * 把刚写成功的那条声明记进本机待恢复记录（仓库之外），返回 **typed 非致命原因**（空串 = 记好了）。
   *
   * 顺序与信任来源：不重新拼字节，而是**读回刚刚落盘的那份文件**并解析 —— 记录里的
   * `id/title/kind/createdAt` 因此与仓库里那一行逐字同源，`reconcile()` 用
   * `buildDeclarationText` 复原时字节必然相同（不需要、也不允许再取一次 `Date.now()`）。
   *
   * 任何失败（读不回 / 解析不了 / 记录写不进去）都只返回 typed 原因：一次**已经成功**的声明
   * 绝不能被「记录没写成」翻成失败（那是把可用性换成持久性，方向反了）。
   */
  private remember(id: string): string {
    try {
      const root: string = this.repoRoot();
      if (root.length === 0) {
        return JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const relPath: string = declarationPathOf(id);
      if (relPath.length === 0) {
        return JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const text: string | null = this.readText(`${root}/${relPath}`);
      if (text === null) {
        return JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      const doc: ChatDeclaration | null = parseDeclaration(text);
      if (doc === null || doc.id !== id) {
        return JOURNAL_REASON_SOURCE_UNREADABLE;
      }
      return declarationJournalStore.append(this.filesRoot(), {
        id: doc.id, title: doc.title, kind: doc.kind, createdAt: doc.createdAt
      });
    } catch (error) {
      return JOURNAL_REASON_SOURCE_UNREADABLE;
    }
  }

  /**
   * 把本机待恢复记录与工作副本对齐（周期入口调用；实现与 `declarationJournalStore.reconcile` 同一份）。
   *
   * 对外保留这个方法是为了让「声明的持久化」只有一个门面：页面 / 测试问声明的事，只问这个 store。
   * 返回 `{restored, pruned, reason}` —— `reason` 为非致命 typed 原因，**永不抛**。
   */
  async reconcile(): Promise<DeclarationReconcileOutcome> {
    return await declarationJournalStore.reconcile(this.filesRoot());
  }

  /**
   * 删掉本层自己留下的临时文件（失败路径专用）。
   *
   * 「每个失败分支都收拾自己的 tmp」是硬要求：`chat-declarations/` 里的 `*.tmp-<ts>` 残留会被下一次
   * 列目录扫到、被当作一条读不懂的声明计数（电脑端也会把它算成一条坏声明）。删不掉也不改变结果 ——
   * 只是残留，绝不影响已经返回的 typed 失败。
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
   * tmp 写 + 回读 + rename（照抄 b35 `chatRequestStore.writeRequestText` 的原子模式，并补上
   * 失败清理：任何一步失败都把**自己**的 tmp 删掉，不留给下一次读目录）。
   * 失败时正式文件**一个字节都没动**，不会出现半个 JSON。
   * tmp 名是 `<id>.json.tmp-<ts>`，不匹配上传白名单里的 `chat-declarations/<id>.json`，不会被误提交。
   */
  private writeDeclarationText(path: string, text: string): void {
    const tmp: string = `${path}.tmp-${Date.now()}`;
    let file: fs.File | null = null;
    try {
      file = fs.openSync(tmp, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, text);
    } catch (error) {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch (closeError) {
          // 关闭失败也不改变结论
        }
        file = null;
      }
      this.removeFileQuietly(tmp);
      throw new Error('E_DECLARATION_WRITE: 声明临时文件写入失败');
    } finally {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch (closeError) {
          // 关闭失败也不改变结论
        }
      }
    }
    if (!this.readBackMatches(tmp, text)) {
      this.removeFileQuietly(tmp);
      throw new Error('E_DECLARATION_WRITE: 声明临时文件回读不一致');
    }
    try {
      fs.renameSync(tmp, path);
    } catch (error) {
      this.removeFileQuietly(tmp);
      throw new Error('E_DECLARATION_WRITE: 声明文件替换失败');
    }
  }

  /**
   * 写完之后顺手触发一次既有后台周期（fire-and-forget：不 await、不 toast、永不抛）。
   *
   * 这**不是**用户可见的「同步」按钮：调用形状与 `pages/Chats.pullAndReload()` 完全一致
   * （`bindBridgeRunner` + 单飞闸 `globalRefreshCoordinator.runOnce` + `syncProtocolStore`），
   * 也就是 App 每次保存后已经在跑的那条路；桥没就绪 / 仓库没配置时这里静默返回，
   * 失败由状态存储自己落点，本层不产生第二份错误文案。
   */
  private async kickCycle(): Promise<void> {
    try {
      bindBridgeRunner(getContext() as common.UIAbilityContext);
    } catch (error) {
      return; // 桥没就绪：声明已经落盘，等下一次周期自然会带上它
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

/** App 级单例（页面共用；只持有 filesDir，不缓存声明内容）。 */
export const chatDeclarationStore: ChatDeclarationStore = new ChatDeclarationStore();
