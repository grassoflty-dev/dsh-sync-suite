/**
 * v2 同步周期编排（mod-v2-sync-protocol）：薄 IO 层，默认**惰性**。
 *
 * 三条硬约束（绝不违反）：
 * 1. **绝不 force-push**：推送只用 `git push origin main`，不出现 --force / -f / +refspec；
 * 2. **绝不重写远端历史**：唯一的 merge 形式是 `git merge --ff-only origin/main`（仅 behind 时，
 *    不改写任何提交）；push 被拒只 `git reset --hard origin/main` 回到远端真值后重来，
 *    不 pull --rebase / 不 amend / 不 clean / 不改写已推送提交；
 * 3. **绝不删除远端文件**：只写 `timeline/**` 的日文件与账本，不运行任何远端 rm / 清理。
 *
 * 门禁与职责：
 * - `isEnabled()` 恒为 true（v2 是唯一路径，空仓库也照常跑）；唯一保留的前置拒绝是
 *   未来未知 schema 版本的 E_SCHEMA_UNKNOWN。本模块不接 UI、不写 AppStorage、不写 v1 路径。
 * - §11 唯一门禁 assertWritable()：schema=2 + 分支 main + HEAD 是 origin/main 或其祖先
 *   （behind 放行、ahead/diverged 拒绝）。门禁在 fetch **之后**（需 freshly fetched origin/main
 *   才能算祖先关系），但早于任何写；behind 时先 `git merge --ff-only origin/main` 快进，
 *   失败即 `E_NOT_SYNCED: 本地与 origin/main 已分叉，请先手工处理` 且零写入；快进后复检
 *   schema+分支门禁（标记可能已变），再读文本 / union / 落盘。
 * - §9 周期固定 7 步（见 runCycle 内编号）：fetch → 门禁/ff/复检 → 读远端/本地文本 →
 *   unionDay（两侧账本并集） → 原子落盘 + 账本/conflicts 追加 → commit `[v2] sync <n> days`
 *   → push origin main。
 * - outbox 是周期之间唯一的本地真值：`<filesDir>/sync-outbox.json`，在 `git-repo/` 之外，
 *   JSON 数组 + tmp 改名原子替换；push 被拒 → reset --hard origin/main → 重放意图 →
 *   重试至多 MAX_ATTEMPTS(4) 次，耗尽则 failed 终态留在 outbox，报 pending=N failed=M。
 *   dropped 意图（记录已删被有意放弃）立即出队、不计 attempts、不误报 E_PUSH_REJECTED。
 *
 * git 命令通过注入的 GitRunner 执行（参数数组，绝不拼 shell 字符串）；这样本文件只负责
 * 命令**序列**的正确性，不依赖具体 git 绑定，也便于上层测试注入。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { timelineStore } from './timelineStore';
import { timelineWriteStore } from './timelineWriteStore';
import { parseSchemaMarker, timelineDayPath } from '../model/timeline';
import {
  assertWritable, isFastForwardable, unionDay, replayable, markAttempt,
  outboxAfterReplay, isApplied, MAX_ATTEMPTS, SYNC_RETRY_ERROR
} from '../model/syncProtocol';
import type {
  OutboxEntry, DayUnion, DayTexts, WriteGateInput, WriteGateResult
} from '../model/syncProtocol';
import type { ScheduleRecord } from '../model/types';
import { runCyclePure, E_SYNC_UNAVAILABLE_CODE, unavailableOutcome } from '../model/syncCycle';
import type { GitPort, CycleOutcome, DayRead, DayWriteTexts, WritePort } from '../model/syncCycle';
// mod-repo-privacy-gate（调用点 3/3）：推送前置门禁。本地写入 / outbox 停放不受影响，
// 只挡「推」这一步；公共 / 无法确认的判定 sticky，状态由 syncStatusStore 单线呈现。
import { repoVisibilityChecker } from './repoVisibilityChecker';
// mod-settings-configured-state：与设置页共用同一个「已配置」判据，缓存每次入周期前冷读刷新。
import { repoCycleGuard, configReadFailure } from '../model/repoConfigured';
import type { RepoConfigInput, RepoCycleGuardResult, ConfigReadFailure } from '../model/repoConfigured';
import { settingsStore } from './settingsStore';
import type { ScheduleSettings } from './settingsStore';
// mod-app-pending-upload-diagnosis：周期需要「git 实测的脏路径」才能把「写入器已落盘、
// union 无需改写」的本机改动纳入提交集合（否则它们永远留在工作区，状态行永久「待上传」）。
import { GitSyncService } from './GitSyncService';
import { syncController } from './syncController';
// b40 / mod-chat-declaration-durability（独立评审 R1 / R13）：声明的待恢复记录必须在**周期开跑之前**
// 与工作副本对齐 —— 恢复 / 剪除发生在本轮读脏路径之前，结果才会随**这一轮**的 commit/push 出发。
// 依赖方向是单向的：本模块 → declarationJournalStore（它不 import 任何服务或桥，也不 import 本模块）。
import { declarationJournalStore } from './declarationJournalStore';
// b52 / mod-app-chat-composer：消息的待恢复记录同样必须在周期开跑之前对齐（恢复 / 出队随这一轮提交出发）。
// 本模块与 chatPromptStore 互为依赖；两边都只在**函数体内**取对方的值（初始化期互不读取），
// 因此不会在模块装载阶段被求值。
import { chatPromptStore } from './chatPromptStore';

/** git 命令执行器：接收参数数组，返回 stdout；非 0 退出由 runner 抛错。 */
export type GitRunner = (args: string[]) => Promise<string>;

export interface SyncCycleContext {
  ability: common.UIAbilityContext;
  git: GitRunner;
}

/**
 * typed 周期结果：失败时 code/message 可直接驱动 §9 的三态 UI。
 * code 保留全部 typed 码（门禁四码 + E_PUSH_REJECTED / E_CORRUPT / push 原始 E_AUTH·E_IO 等），
 * 不再在转换处收窄（P2-1 cheap extra）。
 */
export interface CycleResult {
  ok: boolean;
  code: string;
  message: string;
  days: number;
  conflicts: number;
  added: number;
  /** F3：被有意放弃的 upsert 意图数（记录已删，出队且不重试，单独上报）。 */
  dropped: string[];
  pending: number;
  failed: number;
  attempts: number;
}

interface PrepareResult {
  gate: WriteGateResult | null;
  appliedIds: string[];
  droppedIds: string[];
  days: number;
  conflicts: number;
  added: number;
}

/** HEAD 与 origin/main 的祖先判据（由 git merge-base 得出，交给纯门禁函数）。 */
interface HeadFacts {
  branch: string;
  headSha: string;
  originMainSha: string;
  headIsAncestorOfOrigin: boolean;
  originIsAncestorOfHead: boolean;
}

const ROOT_DIR_NAME: string = 'git-repo';
/** outbox 在 git-repo 之外（契约 §9 本地 outbox 表）。 */
const OUTBOX_FILE_NAME: string = 'sync-outbox.json';
const CONFLICTS_FILE_NAME: string = 'conflicts.jsonl';
const DELETED_FILE_NAME: string = 'deleted.jsonl';
const RESTORE_FILE_NAME: string = 'restore.jsonl';
const TMP_INFIX: string = '.tmp-';
const COMMIT_PREFIX: string = '[v2] sync ';
/** F1：快进失败（本地分叉）时的 typed 文案；零写入。 */
const FF_DIVERGED_MESSAGE: string = '本地与 origin/main 已分叉，请先手工处理';

/** 冲突行解析形状（只读 id/ts/dedupeKey；未知字段忽略）。 */
interface ConflictRowShape {
  id?: string;
  ts?: string;
  dedupeKey?: string;
}

export class SyncProtocolStore {
  private filesDir: string = '';
  private ready: boolean = false;
  private sequence: number = 0;
  private instanceTag: string = Math.random().toString(36).slice(2, 10);
  /** mod-v2-sync-wiring：注入的 GitPort（未注入时保留原有 GitRunner 裸周期路径）。 */
  private runner: GitPort | null = null;

  /** 写路径始终可用（空仓库照常跑）；骨架由 write store 首用创建。 */
  isEnabled(): boolean {
    return true;
  }

  /** 注入真实 git 绑定（页面 bootstrap 调一次）；未注入时周期保持 inert。 */
  setRunner(port: GitPort): void {
    this.runner = port;
  }

  /**
   * mod-settings-configured-state：周期入口的配置读取缝。
   * 默认每次都冷读 preferences（顺带刷新 settingsStore 缓存），因此开机后第一周期不会拿
   * 「构造时 repoUrl='' 的旧缓存」误判未配置；单测注入 seam 即可断言 guard 的通过 / 拒绝。
   */
  private configReader: () => Promise<RepoConfigInput> = async (): Promise<RepoConfigInput> => {
    const settings: ScheduleSettings = await settingsStore.load();
    const input: RepoConfigInput = {
      repoUrl: settings.repoUrl,
      token: settings.token,
      authMode: settings.authMode
    };
    return input;
  };

  /** 仅供测试 / 显式重绑：替换配置读取缝。 */
  setConfigReader(reader: () => Promise<RepoConfigInput>): void {
    this.configReader = reader;
  }

  /** 真实 git 绑定是否已注入（未注入时周期保持惰性、不伪造成功）。 */
  hasRunner(): boolean {
    return this.runner !== null;
  }

  /**
   * 应用启动时的确定性绑定（EntryAbility.onCreate 调用）：runner + filesDir 同步一次到位。
   * 父生命周期先于任何页面 aboutToAppear / 记录写入，因此首轮周期不可能在「未绑定」态发起；
   * 页面 bootstrap 里的 setRunner/ensureReadyForBootstrap 保留为幂等兜底。
   */
  bindAtStartup(port: GitPort, ability: common.UIAbilityContext): void {
    this.runner = port;
    this.filesDir = ability.filesDir;
    this.ready = true;
  }

  /** 页面 bootstrap 调用的公开初始化（只取 filesDir，不执行任何 git / 写盘）。 */
  async ensureReadyForBootstrap(ability: common.UIAbilityContext): Promise<void> {
    await this.ensureReady(ability);
  }

  /**
   * 单一同步周期（§9 七步）。未启用时第一句即抛错，零 IO。
   */
  async runCycle(ctx: SyncCycleContext): Promise<CycleResult> {
    this.requireEnabled();
    await this.ensureReady(ctx.ability);
    // mod-v2-sync-wiring：注入 GitPort 后周期改走纯决策层 runCyclePure（outbox 文件仍在本服务）。
    // 未注入时保留原有 GitRunner 路径，老调用点语义不变。
    if (this.runner !== null) {
      return await this.runWiredCycle();
    }
    const git: GitRunner = ctx.git;
    const now = new Date();
    let outbox: OutboxEntry[] = this.readOutbox();

    // 步骤 1：git fetch origin main（绝不 pull --rebase；唯一 merge 是后面的 --ff-only）。
    await git(['fetch', 'origin', 'main']);

    // 步骤 2–6：门禁 → behind 快进 → 复检门禁 → 读文本 → union → 落盘 → commit。
    // 门禁 / 快进失败由 prepare 返回 typed，零写入。
    let prepared: PrepareResult = await this.prepare(git, outbox, now);
    if (prepared.gate !== null && !prepared.gate.ok) {
      return this.gateFailure(prepared.gate, outbox);
    }

    // F3：dropped 意图（记录已删，编辑被有意放弃）必须在进入推送循环前就出队：
    // 既不参与 bumpAttempts（永不被误判 failed / E_PUSH_REJECTED），也不被 reapplyIntents
    // 重放成"复活"本地行。它的出队与 push 成败无关，因为该记录按账本本就不可见。
    // 拒推重来后可能再产生新的 dropped，用 droppedReported 跨轮累计上报。
    const droppedReported: string[] = [];
    const dequeueDropped = (result: PrepareResult): void => {
      if (result.droppedIds.length === 0) {
        return;
      }
      const droppedSet = new Set<string>(result.droppedIds);
      outbox = outbox.filter((entry: OutboxEntry): boolean => !droppedSet.has(entry.intentId));
      for (const id of result.droppedIds) {
        if (droppedReported.indexOf(id) < 0) {
          droppedReported.push(id);
        }
      }
      this.writeOutbox(outbox);
    };
    dequeueDropped(prepared);

    // 步骤 7：git push origin main；被拒走唯一 reset --hard 路径，重试 ≤ MAX_ATTEMPTS。
    let attempts = 0;
    for (;;) {
      attempts += 1;
      // P1-1：每次进入推送前 attempts += 1 并落盘（跨会话累计，不重置）。
      outbox = this.bumpAttempts(outbox);
      this.writeOutbox(outbox);
      try {
        await git(['push', 'origin', 'main']); // 唯一推送命令：无 --force / 无 refspec 重写
        // F3：applied 与 dropped 一并出队；dropped 不计 attempts、单独上报。
        const done = outboxAfterReplay(outbox, prepared.appliedIds, [], droppedReported, now);
        this.writeOutbox(done);
        return {
          ok: true, code: 'ok', message: '已同步',
          days: prepared.days, conflicts: prepared.conflicts, added: prepared.added,
          dropped: droppedReported,
          pending: this.pendingCount(done), failed: this.failedCount(done), attempts: attempts
        };
      } catch (error) {
        // push 被拒（非快进）→ 本地唯一真值在仓库外 outbox，故 reset 不丢数据。
        await git(['reset', '--hard', 'origin/main']);
        if (attempts >= MAX_ATTEMPTS) {
          break;
        }
        // 重放 outbox 意图（复用写入服务的公开入口），随后重新并集 / 提交。
        this.reapplyIntents(outbox);
        prepared = await this.prepare(git, outbox, now);
        if (prepared.gate !== null && !prepared.gate.ok) {
          return this.gateFailure(prepared.gate, outbox);
        }
        dequeueDropped(prepared);
      }
    }

    // 重试预算耗尽：failed 终态留在 outbox，停自动重放，只等用户点「重试」。
    const failedIds: string[] = [];
    for (const entry of replayable(outbox)) {
      failedIds.push(entry.intentId);
    }
    const parked = outboxAfterReplay(outbox, [], failedIds, droppedReported, now);
    this.writeOutbox(parked);
    return {
      ok: false, code: 'E_PUSH_REJECTED', message: SYNC_RETRY_ERROR,
      days: prepared.days, conflicts: prepared.conflicts, added: prepared.added,
      dropped: droppedReported,
      pending: this.pendingCount(parked), failed: this.failedCount(parked), attempts: attempts
    };
  }

  // ------------------------------------------------------------------ 接线后的纯周期（mod-v2-sync-wiring）

  /**
   * 构造 wired 周期的 ctx（P1-2）：注入 GitPort 后 `runCycle` 走 `runWiredCycle`，
   * 完全不使用 ctx.git；该字段保留仅为满足既有签名，误用即 typed 抛错、绝不假同步。
   */
  wiredContext(ability: common.UIAbilityContext): SyncCycleContext {
    return {
      ability: ability,
      git: (args: string[]): Promise<string> => {
        void args;
        throw new Error('E_SYNC_UNAVAILABLE: wired 周期不使用 ctx.git（GitPort 已注入）');
      }
    };
  }

  /**
   * 配置好的周期入口：recordWriter 写成功后无参调用（fire-and-forget）；
   * UI「重试同步」传入 ctx → 经 `runCycle(ctx)`（P2-5：runCycle 在 App 中的真实调用点）
   * 再分派到同一 wired 周期。两者语义一致：未就绪返回 typed E_SYNC_UNAVAILABLE（带中文下一步），
   * 不伪造成功、也不静默停在「同步中…」。
   */
  async runConfiguredCycle(ctx?: SyncCycleContext): Promise<CycleResult | null> {
    // b40 / mod-chat-declaration-durability（R1 / R13）：先把「声明待恢复记录」与本机工作副本对齐，
    // 再跑周期。声明文件的恢复 / 剪除必须发生在本轮「读脏路径 → add → commit」之前，否则这一轮提交
    // 带不上它，刚被 reset 掉的声明要再等一个周期。**失败绝不阻断周期**（声明是加法事实，时间线照常同步）。
    await this.reconcileDeclarationJournal();
    await this.reconcilePromptJournals();
    if (this.runner === null || this.filesDir.length === 0 || !this.isEnabled()) {
      // 绝不静默返回 null（旧实现让三态行永远停在「同步中…」）：返回 typed 结果，状态行进失败态、
      // 文案带中文下一步，且可点「重试同步」。
      const outbox: OutboxEntry[] = this.filesDir.length === 0 ? [] : this.readOutbox();
      return this.outcomeToResult(unavailableOutcome(outbox));
    }
    // mod-settings-configured-state：与设置页共用同一个已配置判据（repoConfigured.ts）。
    // 只回答「配置齐不齐」；仓库可见性 / 推送许可是下一段独立的 privacy lane，二者绝不混用。
    let repoConfig: RepoConfigInput;
    try {
      repoConfig = await this.configReader();
    } catch (error) {
      // 读盘失败是真实的 typed 原因，不是「未配置」：保留脱敏后的原始原因 + 下一步，
      // 直接进 CycleResult.message（状态行原样展示），绝不折叠成「缺少字段」误导用户。
      const failure: ConfigReadFailure = configReadFailure(this.errorText(error));
      const parkedRead: OutboxEntry[] = this.filesDir.length === 0 ? [] : this.readOutbox();
      const readFailed: CycleResult = {
        ok: false, code: failure.code, message: failure.message,
        days: 0, conflicts: 0, added: 0, dropped: [],
        pending: this.pendingCount(parkedRead), failed: this.failedCount(parkedRead), attempts: 0
      };
      return readFailed;
    }
    const repoGuard: RepoCycleGuardResult = repoCycleGuard(repoConfig);
    if (!repoGuard.start) {
      const parkedConfig: OutboxEntry[] = this.filesDir.length === 0 ? [] : this.readOutbox();
      const unconfigured: CycleResult = {
        ok: false, code: repoGuard.code, message: repoGuard.message,
        days: 0, conflicts: 0, added: 0, dropped: [],
        pending: this.pendingCount(parkedConfig), failed: this.failedCount(parkedConfig), attempts: 0
      };
      return unconfigured;
    }
    // 推送前置：60 s 去重 + sticky。被挡时返回 typed CycleResult（ok=false，绝无「已同步」），
    // 记录已在本地写好、意图仍在 outbox；只有下一次自然周期 / 保存 / 测试连接才会重试。
    const guard = await repoVisibilityChecker.guardPush();
    if (!guard.allowed) {
      const parked: OutboxEntry[] = this.filesDir.length === 0 ? [] : this.readOutbox();
      const blocked: CycleResult = {
        ok: false, code: guard.decision.code, message: guard.decision.message,
        days: 0, conflicts: 0, added: 0, dropped: [],
        pending: this.pendingCount(parked), failed: this.failedCount(parked), attempts: 0
      };
      return blocked;
    }
    // 两条入口在此汇合：post-create fire-and-forget（无 ctx）与首页下拉刷新（无 ctx）直接进
    // runWiredCycle；「重试同步」传 ctx → runCycle(ctx) → runner 非空时同一 runWiredCycle。
    if (ctx !== undefined) {
      return await this.runCycle(ctx);
    }
    return await this.runWiredCycle();
  }

  /**
   * 周期入口的声明待恢复记录对齐（b40 durable，唯一调用点在 `runConfiguredCycle` 第一句）。
   *
   * 三条纪律：
   * 1. **永不抛**：`declarationJournalStore.reconcile` 自己就不抛，这里再兜一层 —— 声明恢复失败
   *    绝不能被 `runWiredCycle` 的 catch 收成 `E_SYNC_UNAVAILABLE` / 任何同步失败；
   * 2. **不新增用户可见文案**：结果（restored / pruned / typed 原因）留在 `lastReconcile()` 里，
   *    本批不加 UI、不改状态行；
   * 3. **零 git 调用**：实现只读 `chats/<id>/meta.json` 是否在、只写仓库外的记录与
   *    `chat-declarations/<tab-id>.json`，不碰任何 git op。
   */
  private async reconcileDeclarationJournal(): Promise<void> {
    try {
      await declarationJournalStore.reconcile(this.filesDir);
    } catch (error) {
      // 兜底：记录层的任何意外都只是「这一轮没恢复」，不是同步失败。
    }
  }

  /**
   * 周期入口的消息待恢复记录对齐（b52，唯一调用点在 `runConfiguredCycle` 第一句之后）。
   *
   * 三条纪律（与 `reconcileDeclarationJournal` 同形）：
   * 1. **永不抛**：`chatPromptStore.reconcile` 自己就不抛，这里再兜一层 —— 消息恢复 / 出队失败
   *    绝不能被 `runWiredCycle` 的 catch 收成 `E_SYNC_UNAVAILABLE` / 任何同步失败；
   * 2. **不新增用户可见文案**：结果留在 store 的返回值里（restored / pruned / typed 原因），
   *    本批没有任何页面渲染它，也不改状态行；
   * 3. **不阻断 / 不中止周期，但出队的证明不是免费的**：恢复只写本机工作副本（本地、零远端读）；
   *    出队的证据是 `origin/main` 上那份字节，每条记录一次 `readBlob`，耗时受 runner 自己的预算约束
   *    （桥没就绪时它最多等 `READY_TIMEOUT_MS`，N 条记录最坏是 N 份这样的预算）。桥不可用时
   *    `chatPromptStore` 连 reader 都不建：这一轮一次远端读都不发、一条记录都不剪（fail-safe）。
   *    即使全部失败，这一轮的时间线同步也照常跑完。
   */
  private async reconcilePromptJournals(): Promise<void> {
    try {
      await chatPromptStore.reconcile();
    } catch (error) {
      // 兜底：这一轮没对齐，不是同步失败
    }
  }

  /** 桥未就绪（超时后抛 E_SYNC_UNAVAILABLE）收敛成 typed CycleResult，统一走三态 + 重试入口。 */
  private async runWiredCycle(): Promise<CycleResult> {
    const outbox: OutboxEntry[] = this.readOutbox();
    try {
      return await this.runWiredCycleWithOutbox(outbox);
    } catch (error) {
      const text: string = this.errorText(error);
      if (text.indexOf(E_SYNC_UNAVAILABLE_CODE) === 0) {
        return this.outcomeToResult(unavailableOutcome(outbox));
      }
      // ArkTS strict（arkts-limited-throw）只允许抛 Error：原错误的 typed 文案已由 errorText 原样保留，
      // 重新包一层 Error 不丢分类信息，也让上层 catch（error as Error).message 稳定拿到同一串。
      throw new Error(text);
    }
  }

  /** 把 GitPort 绑定到本服务的文件 IO 后交给 runCyclePure；outbox 仍由本服务原子落盘。 */
  private async runWiredCycleWithOutbox(outbox: OutboxEntry[]): Promise<CycleResult> {
    const port: GitPort = this.runner as GitPort;
    const now: Date = new Date();
    const remoteDays: string[] = port.listRemoteDays === undefined ? [] : await port.listRemoteDays();
    // P1-1：停放意图自身的 date 必须进周期 days。否则「新日期首次写盘就失败」的意图
    // 既不在 localDates()（本地没有 records.json）也不在 remoteDays（远端也没有），
    // 任何后续周期都取不到它 → 永久滞留，构成 §9 禁止的「静默本地未推提交」。
    const parkedDays: string[] = [];
    for (const entry of outbox) {
      parkedDays.push(entry.date);
    }
    const days: string[] = this.mergeDates(this.localDates(), remoteDays.concat(parkedDays));
    /**
     * mod-empty-remote-unborn-head：引导阶段 remote=false。空远端上 origin/main 还不存在，
     * showMain → v2Git('readBlob') → resolveRef('origin/main') 会抛 NotFound
     * （设备上的「远端仓库为空，或分支/引用不存在：Could not find origin/main」）；
     * 此时只读本地工作副本，远端文本按空串交给 unionDay，等初始提交 + push + fetch 之后
     * 普通周期再读远端。remote 缺省 true，普通周期语义一字不改。
     */
    const readDay = async (date: string, remote: boolean = true): Promise<DayRead> => {
      const read: DayRead = {
        remote: remote ? await port.showMain(`timeline/${date}/records.json`) : '',
        local: this.readText(this.recordsPath(date)),
        deleted: this.readText(this.timelineFilePath(date, DELETED_FILE_NAME)),
        restore: this.readText(this.timelineFilePath(date, RESTORE_FILE_NAME)),
        remoteDeleted: remote ? await port.showMain(`timeline/${date}/${DELETED_FILE_NAME}`) : '',
        remoteRestore: remote ? await port.showMain(`timeline/${date}/${RESTORE_FILE_NAME}`) : ''
      };
      return read;
    };
    const write: WritePort = {
      writeDay: async (date: string, texts: DayWriteTexts): Promise<void> => {
        timelineWriteStore.ensureSkeleton(); // 引导阶段可能还没有仓库骨架（首装未进过任何页面就同步）；幂等：已存在 v2 标记时不写
        this.writeDayTexts(date, texts);
      },
      // P1-3：纯决策层每次失败尝试后当场落盘 attempts/state，崩溃不重置跨会话预算。
      writeOutbox: async (entries: OutboxEntry[]): Promise<void> => {
        this.writeOutbox(entries);
      }
    };
    const outcome: CycleOutcome = await runCyclePure(port, days, readDay, outbox, now, write, false,
      async (): Promise<string[]> => await this.dirtyPathsOf());
    this.writeOutbox(outcome.resultOutbox);
    return this.outcomeToResult(outcome);
  }

  /**
   * 工作副本脏路径（mod-app-pending-upload-diagnosis）：周期用它算出「本机真正该提交的路径」。
   *
   * 口径与 `services/gitRunner.ets` 的 `resolveService` 一致：优先 `syncController` 绑定的启动链服务，
   * 只有它尚未就绪时才退回落 `GitSyncService.active()`——设置页会 new 第二个实例并抢走 active，
   * 盯着错误实例会拿到「桥没就绪」而白等。
   *
   * 只读：`v2DirtyPaths` 走桥的 `status`（fetchRemote=false），不 fetch、不写盘、不触发同步。
   * 任何失败都返回空数组（= 退回「只提交 union 改写路径」的旧行为）：少传不谎报，
   * 剩余改动仍会被状态行如实计入「本地改动 N 处」。
   */
  private async dirtyPathsOf(): Promise<string[]> {
    const canonical: GitSyncService | null = syncController.readyService();
    const service: GitSyncService | null = canonical !== null ? canonical : GitSyncService.active();
    if (service === null) {
      return [];
    }
    try {
      return await service.v2DirtyPaths();
    } catch (error) {
      return [];
    }
  }

  /** union 结果的单日落盘：records 原子替换 + 账本只追加（前缀守卫）+ conflicts 去重追加。 */
  private writeDayTexts(date: string, texts: DayWriteTexts): void {
    const recordsPath: string = this.recordsPath(date);
    const localRecords: string = this.readText(recordsPath);
    if (texts.records.length > 0 && texts.records !== localRecords) {
      this.atomicReplaceText(recordsPath, texts.records);
    }
    if (texts.conflicts.length > 0) {
      this.appendDedupLines(
        this.timelineFilePath(date, CONFLICTS_FILE_NAME), texts.conflicts,
        (line: string): string => this.conflictKey(line));
    }
    const deletedPath: string = this.timelineFilePath(date, DELETED_FILE_NAME);
    const localDeleted: string = this.readText(deletedPath);
    if (texts.deleted !== localDeleted) {
      if (!texts.deleted.startsWith(localDeleted)) {
        throw new Error('E_LEDGER_APPEND: 删除账本并集破坏只追加前缀不变量，现场保留');
      }
      this.atomicReplaceText(deletedPath, texts.deleted);
    }
    const restorePath: string = this.timelineFilePath(date, RESTORE_FILE_NAME);
    const localRestore: string = this.readText(restorePath);
    if (texts.restore !== localRestore) {
      if (!texts.restore.startsWith(localRestore)) {
        throw new Error('E_LEDGER_APPEND: 撤销账本并集破坏只追加前缀不变量，现场保留');
      }
      this.atomicReplaceText(restorePath, texts.restore);
    }
  }

  /** CycleOutcome → CycleResult：typed code/message 原样透传（E_CORRUPT / E_AUTH / E_IO 不再塌缩）。 */
  private outcomeToResult(outcome: CycleOutcome): CycleResult {
    const result: CycleResult = {
      ok: outcome.ok, code: outcome.code, message: outcome.message,
      days: outcome.days.length, conflicts: outcome.conflicts, added: outcome.added,
      dropped: outcome.droppedIds, pending: outcome.pending, failed: outcome.failed,
      attempts: outcome.attempts
    };
    return result;
  }

  // ------------------------------------------------------------------ 门禁与初始化

  /** 每个公开 IO 方法的第一句：只有未知 schema 版本才拒绝（空仓库照常跑）。 */
  private requireEnabled(): void {
    const problem: string = timelineStore.schemaProblemText();
    if (problem.length > 0) {
      throw new Error(problem);
    }
  }

  private async ensureReady(ability: common.UIAbilityContext): Promise<void> {
    if (this.ready) {
      return;
    }
    this.filesDir = ability.filesDir;
    this.ready = true;
  }

  // ------------------------------------------------------------------ 步骤 2–6

  /** 读取 HEAD / origin/main 的祖先事实（纯 git 只读，无写句柄）。 */
  private async headFacts(git: GitRunner): Promise<HeadFacts> {
    const branch: string = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    const headSha: string = (await git(['rev-parse', 'HEAD'])).trim();
    const originMainSha: string = (await git(['rev-parse', 'origin/main'])).trim();
    let headIsAncestorOfOrigin: boolean = false;
    let originIsAncestorOfHead: boolean = false;
    if (headSha === originMainSha) {
      headIsAncestorOfOrigin = true;
      originIsAncestorOfHead = true;
    } else {
      try {
        const base: string = (await git(['merge-base', 'HEAD', 'origin/main'])).trim();
        headIsAncestorOfOrigin = base === headSha;
        originIsAncestorOfHead = base === originMainSha;
      } catch {
        // 无共同祖先 → 视为分叉；两个布尔量保持 false。
      }
    }
    return {
      branch: branch, headSha: headSha, originMainSha: originMainSha,
      headIsAncestorOfOrigin: headIsAncestorOfOrigin,
      originIsAncestorOfHead: originIsAncestorOfHead
    };
  }

  /** 组装 §11 门禁输入：schema + 分支 + HEAD 与 origin/main 的祖先事实。 */
  private gateInput(schemaVersion: number | null, facts: HeadFacts): WriteGateInput {
    return {
      schemaVersion: schemaVersion, branch: facts.branch,
      headSha: facts.headSha, originMainSha: facts.originMainSha,
      headIsAncestorOfOrigin: facts.headIsAncestorOfOrigin,
      originIsAncestorOfHead: facts.originIsAncestorOfHead
    };
  }

  /**
   * 步骤 2 门禁 → 步骤 3 behind 快进 → 步骤 4 复检门禁 →
   * 步骤 5 读文本 / unionDay（两侧账本并集） → 步骤 6 原子写 / commit。
   * 门禁与快进失败均 typed 返回且**零写入**（此前只有 git 只读命令与 show）。
   */
  private async prepare(git: GitRunner, outbox: OutboxEntry[], now: Date): Promise<PrepareResult> {
    const empty: PrepareResult = {
      gate: null, appliedIds: [], droppedIds: [], days: 0, conflicts: 0, added: 0
    };

    // 步骤 2：§11 唯一门禁（fetch 之后：origin/main 已是远端最新，才能算祖先关系）。
    const marker = parseSchemaMarker(await this.remoteText(git, '', 'schema.json'));
    const facts = await this.headFacts(git);
    const firstInput: WriteGateInput = this.gateInput(marker.ok ? marker.version : null, facts);
    let gate: WriteGateResult = assertWritable(firstInput);
    if (!gate.ok) {
      return { gate: gate, appliedIds: [], droppedIds: [], days: 0, conflicts: 0, added: 0 };
    }

    // 步骤 3：behind（HEAD 是 origin/main 的祖先）→ `git merge --ff-only origin/main`。
    // 这是全文件唯一的 merge 形式：不改写历史；失败即 typed E_NOT_SYNCED + 零写入。
    //
    // b39 / D-1 说明：本分支是**未注入 GitPort** 时的旧 exec 路径（`runCycle` 在 runner 非空时
    // 直接走 `runWiredCycle`，`runConfiguredCycle` 又先挡掉 runner 为空的情况，所以生产永远走
    // wired 周期）。「快进同时对齐 index / 工作树 + protect 名单 + 失败回滚」实现在 wired 周期的
    // 步骤 3（`model/syncCycle.ts` 的 `port.fastForward(protect)` → `services/gitRunner.ets`
    // → 桥的 `fastForward` op）；exec 形态的 `GitRunner` 只有 argv，没有承载 protect 的通道，
    // 所以这里不复制第二套（复制出来是死代码，且两套实现迟早会漂移）。
    if (isFastForwardable(firstInput)) {
      try {
        await git(['merge', '--ff-only', 'origin/main']);
      } catch {
        const diverged: WriteGateResult = {
          ok: false, code: 'E_NOT_SYNCED', message: FF_DIVERGED_MESSAGE
        };
        return { gate: diverged, appliedIds: [], droppedIds: [], days: 0, conflicts: 0, added: 0 };
      }
    }

    // 步骤 4：快进后复检 schema + 分支门禁（schema.json 可能已随快进改变），仍零写入。
    const recheck = parseSchemaMarker(await this.remoteText(git, '', 'schema.json'));
    const reFacts = await this.headFacts(git);
    gate = assertWritable(this.gateInput(recheck.ok ? recheck.version : null, reFacts));
    if (!gate.ok) {
      return { gate: gate, appliedIds: [], droppedIds: [], days: 0, conflicts: 0, added: 0 };
    }

    // 步骤 5：读远端/本地文本（含两本账本）→ 逐日 unionDay（远端 ∪ 本地 → 意图重放）。
    const dates = this.mergeDates(this.localDates(), await this.remoteDates(git));
    const changedPaths: string[] = [];
    const appliedIds: string[] = [];
    const droppedIds: string[] = [];
    let conflicts = 0;
    let added = 0;
    for (const date of dates) {
      const remoteTexts: DayTexts = {
        records: await this.remoteText(git, date, 'records.json'),
        deleted: await this.remoteText(git, date, DELETED_FILE_NAME),
        restore: await this.remoteText(git, date, RESTORE_FILE_NAME)
      };
      const localTexts: DayTexts = {
        records: this.readText(this.recordsPath(date)),
        deleted: this.readText(this.timelineFilePath(date, DELETED_FILE_NAME)),
        restore: this.readText(this.timelineFilePath(date, RESTORE_FILE_NAME))
      };
      const dayEntries = this.entriesForDate(outbox, date).filter((entry: OutboxEntry): boolean =>
        // P1-2：账本类意图先做幂等判定；已删 id 的 upsert 由 isApplied 放行，进 unionDay 计 dropped。
        entry.op === 'upsert' ||
        !isApplied(entry, localTexts.records, localTexts.deleted, localTexts.restore));
      const union: DayUnion = unionDay(date, remoteTexts, localTexts, dayEntries, now);
      for (const id of union.applied) {
        appliedIds.push(id);
      }
      for (const id of union.dropped) {
        droppedIds.push(id);
      }
      added += union.added;

      // 步骤 6：只写发生变化的日；records.json 由 buildRecordsText 产出后原子替换。
      let touched = false;
      if (union.text.length > 0 && union.text !== localTexts.records) {
        this.atomicReplaceText(this.recordsPath(date), union.text);
        changedPaths.push(`timeline/${date}/records.json`);
        touched = true;
      }
      // conflicts：远端审计行与本地审计行一起按 (id,ts,dedupeKey) 追加去重。
      const remoteConflicts: string = await this.remoteText(git, date, CONFLICTS_FILE_NAME);
      const conflictLines: string[] = union.conflicts.concat(
        remoteConflicts.split(/\r?\n/).filter((line: string): boolean => line.length > 0));
      if (conflictLines.length > 0) {
        const appended = this.appendDedupLines(
          this.timelineFilePath(date, CONFLICTS_FILE_NAME), conflictLines,
          (line: string): string => this.conflictKey(line));
        if (appended > 0) {
          changedPaths.push(`timeline/${date}/${CONFLICTS_FILE_NAME}`);
          conflicts += appended;
          touched = true;
        }
      }
      // F2：并集账本写回（本地原文是严格前缀，只追加远端/意图新行）。
      if (union.deleted !== localTexts.deleted) {
        if (!union.deleted.startsWith(localTexts.deleted)) {
          throw new Error('E_LEDGER_APPEND: 删除账本并集破坏只追加前缀不变量，现场保留');
        }
        this.atomicReplaceText(this.timelineFilePath(date, DELETED_FILE_NAME), union.deleted);
        changedPaths.push(`timeline/${date}/${DELETED_FILE_NAME}`);
        touched = true;
      }
      if (union.restored !== localTexts.restore) {
        if (!union.restored.startsWith(localTexts.restore)) {
          throw new Error('E_LEDGER_APPEND: 撤销账本并集破坏只追加前缀不变量，现场保留');
        }
        this.atomicReplaceText(this.timelineFilePath(date, RESTORE_FILE_NAME), union.restored);
        changedPaths.push(`timeline/${date}/${RESTORE_FILE_NAME}`);
        touched = true;
      }
      if (touched) {
        empty.days += 1;
      }
    }

    // 步骤 6（续）：git add 仅受影响日 → commit `[v2] sync <n> days`。
    if (changedPaths.length > 0) {
      const addArgs: string[] = ['add', '--'];
      for (const path of changedPaths) {
        addArgs.push(path);
      }
      await git(addArgs);
      await git(['commit', '-m', `${COMMIT_PREFIX}${empty.days} days`]);
    }
    return {
      gate: null, appliedIds: appliedIds, droppedIds: droppedIds,
      days: empty.days, conflicts: conflicts, added: added
    };
  }

  // ------------------------------------------------------------------ 重放 / outbox

  /**
   * push 被拒后重放意图：复用 timelineWriteStore 的公开入口（它自身也要求已启用）。
   * F4：timelineWriteStore.append 内部走 planUpsert，与正常路径 unionDay 的
   * normalizeForWrite（同样委托 planUpsert）是同一套规范化，两条路径产出逐字节一致。
   */
  private reapplyIntents(outbox: OutboxEntry[]): void {
    for (const entry of replayable(outbox)) {
      if (entry.op === 'upsert') {
        const obj: ScheduleRecord = JSON.parse(entry.line);
        this.timelineWriteStoreAppend(obj, entry.date);
      } else if (entry.op === 'delete') {
        timelineWriteStore.scheduleDelete(entry.id, entry.date, entry.ts);
      } else if (entry.op === 'restore') {
        timelineWriteStore.restore(entry.id, entry.date, entry.ts);
      } else {
        timelineWriteStore.purgeRows(entry.id, entry.date, entry.ts);
      }
    }
  }

  /** upsert 重放的类型转换隔离（payload 入队即固定，重放不重新生成 ts）。 */
  private timelineWriteStoreAppend(record: ScheduleRecord, date: string): void {
    timelineWriteStore.append(record, date);
  }

  /** 推送前累计尝试次数（attempts += 1，failed 终态不参与）。 */
  private bumpAttempts(outbox: OutboxEntry[]): OutboxEntry[] {
    const out: OutboxEntry[] = [];
    for (const entry of outbox) {
      if (entry.state === 'syncing' || entry.state === 'pending') {
        out.push(markAttempt(entry, ''));
      } else {
        out.push(entry);
      }
    }
    return out;
  }

  /** 读 outbox：坏文件 / 缺文件返回 []（fail-soft，绝不丢已落盘的意图）。 */
  private readOutbox(): OutboxEntry[] {
    const path = this.outboxPath();
    if (!this.fileExists(path)) {
      return [];
    }
    try {
      const parsed: OutboxEntry[] = JSON.parse(fs.readTextSync(path));
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // 坏文件按空处理；下一步写入会以合法数组覆盖，但不猜测任何历史意图内容。
    }
    return [];
  }

  /** outbox 原子替换：同目录 tmp 写 + 回读校验 + rename（tmp 在 git-repo 之外）。 */
  private writeOutbox(entries: OutboxEntry[]): void {
    const path = this.outboxPath();
    const tmp = `${path}${TMP_INFIX}${this.instanceTag}-${Date.now()}-${this.nextSequence()}`;
    const text = JSON.stringify(entries);
    this.writeTextToFile(tmp, text);
    if (fs.readTextSync(tmp) !== text) {
      throw new Error('E_OUTBOX_ATOMIC: outbox 临时文件回读不一致，现场保留');
    }
    fs.renameSync(tmp, path);
  }

  private nextSequence(): number {
    this.sequence += 1;
    return this.sequence;
  }

  // ------------------------------------------------------------------ 文件 / git 原语

  private outboxPath(): string {
    return `${this.filesDir}/${OUTBOX_FILE_NAME}`;
  }

  private recordsPath(date: string): string {
    return `${this.filesDir}/${ROOT_DIR_NAME}/${timelineDayPath(date)}`;
  }

  private timelineRoot(): string {
    return `${this.filesDir}/${ROOT_DIR_NAME}/timeline`;
  }

  private timelineFilePath(date: string, name: string): string {
    return `${this.timelineRoot()}/${date}/${name}`;
  }

  private async remoteText(git: GitRunner, date: string, name: string): Promise<string> {
    const spec = date.length === 0 ? 'origin/main:timeline/schema.json' : `origin/main:timeline/${date}/${name}`;
    try {
      return await git(['show', spec]);
    } catch {
      return ''; // 远端缺该文件 = 空文本（union 的 remote-only / local-only 口径）
    }
  }

  private async remoteDates(git: GitRunner): Promise<string[]> {
    const out: string[] = [];
    let listing = '';
    try {
      listing = await git(['ls-tree', '-r', '--name-only', 'origin/main', '--', 'timeline']);
    } catch {
      return out;
    }
    for (const raw of listing.split(/\r?\n/)) {
      const matched = /^timeline\/(\d{4}-\d{2}-\d{2})\/records\.json$/.exec(raw.trim());
      if (matched !== null) {
        out.push(matched[1]);
      }
    }
    return out.sort();
  }

  /** 本地日期列表：只列有 records.json 的合法日历日（复用只读服务的 listDates）。 */
  private localDates(): string[] {
    return timelineStore.listDates();
  }

  private mergeDates(local: string[], remote: string[]): string[] {
    const set = new Set<string>();
    for (const date of local) {
      set.add(date);
    }
    for (const date of remote) {
      set.add(date);
    }
    const out: string[] = [];
    for (const date of set) {
      out.push(date);
    }
    return out.sort();
  }

  private entriesForDate(outbox: OutboxEntry[], date: string): OutboxEntry[] {
    const out: OutboxEntry[] = [];
    for (const entry of outbox) {
      if (entry.date === date) {
        out.push(entry);
      }
    }
    return out;
  }

  /** 冲突行去重键：(id, ts, dedupeKey)（与 §4 / 迁移工具一致）。 */
  private conflictKey(line: string): string {
    try {
      const row: ConflictRowShape = JSON.parse(line);
      if (typeof row.id === 'string' && typeof row.ts === 'string' && typeof row.dedupeKey === 'string') {
        return `${row.id}\u0000${row.ts}\u0000${row.dedupeKey}`;
      }
    } catch {
      // 坏行退化为整行比较
    }
    return line;
  }

  /** 追加式写：旧字节恒为新字节严格前缀；按 key 去重；原子落盘。 */
  private appendDedupLines(path: string, lines: string[], keyOf: (line: string) => string): number {
    const existing = this.readText(path);
    const seen = new Set<string>();
    for (const raw of existing.split(/\r?\n/)) {
      if (raw.length > 0) {
        seen.add(keyOf(raw));
      }
    }
    const addedLines: string[] = [];
    for (const line of lines) {
      const key = keyOf(line);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      addedLines.push(line);
    }
    if (addedLines.length === 0) {
      return 0;
    }
    const head = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`;
    this.atomicReplaceText(path, `${head}${addedLines.join('\n')}\n`);
    return addedLines.length;
  }

  /** 原子替换（tmp 写 + 回读 + rename），不先删原文件、不删唯一副本。 */
  private atomicReplaceText(path: string, text: string): void {
    const slash = path.lastIndexOf('/');
    const dir = slash >= 0 ? path.slice(0, slash) : path;
    this.ensureDir(dir);
    const tmp = `${path}${TMP_INFIX}${this.instanceTag}-${Date.now()}-${this.nextSequence()}`;
    this.writeTextToFile(tmp, text);
    if (fs.readTextSync(tmp) !== text) {
      throw new Error(`E_SYNC_ATOMIC: 临时文件回读不一致（${path}），现场保留`);
    }
    fs.renameSync(tmp, path);
  }

  /** 写文本到指定路径（ArkTS 无 fs.writeTextSync；与 draftStore 同一写法）。 */
  private writeTextToFile(path: string, text: string): void {
    const file = fs.openSync(path, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(file.fd, text);
    } finally {
      fs.closeSync(file);
    }
  }

  private ensureDir(dir: string): void {
    if (this.fileExists(dir)) {
      return;
    }
    try {
      fs.mkdirSync(dir, true);
    } catch (error) {
      if (!this.fileExists(dir)) {
        throw new Error(`创建 v2 时间线目录失败（${dir}）：${this.errorText(error)}`);
      }
    }
  }

  private readText(path: string): string {
    if (!this.fileExists(path)) {
      return '';
    }
    return fs.readTextSync(path);
  }

  private fileExists(path: string): boolean {
    try {
      return fs.accessSync(path);
    } catch {
      return false;
    }
  }

  private pendingCount(outbox: OutboxEntry[]): number {
    return replayable(outbox).length;
  }

  private failedCount(outbox: OutboxEntry[]): number {
    let count = 0;
    for (const entry of outbox) {
      if (entry.state === 'failed') {
        count += 1;
      }
    }
    return count;
  }

  private gateFailure(gate: WriteGateResult, outbox: OutboxEntry[]): CycleResult {
    return {
      ok: false, code: gate.code, message: gate.message,
      days: 0, conflicts: 0, added: 0, dropped: [],
      pending: this.pendingCount(outbox), failed: this.failedCount(outbox), attempts: 0
    };
  }

  private errorText(error: object): string {
    return error instanceof Error ? error.message : String(error);
  }
}

/** 全局单例：与读 / 写服务共用同一份门槛与目录状态。 */
export const syncProtocolStore: SyncProtocolStore = new SyncProtocolStore();
