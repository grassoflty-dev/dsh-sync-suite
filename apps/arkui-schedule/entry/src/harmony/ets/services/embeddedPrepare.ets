/**
 * 内嵌本地 DSH「准备」服务（b64 P1c，HarmonyOS 覆盖层专用）。
 *
 * ## 它解决什么
 * 真机实测（`<filesDir>/payload/app.log`，2026-12-14 19:30 +08）：
 * `bootstrap: start` 19:30:00.286 → `tar-extract: 19983 files` 19:30:06.050（解包 5.764 s）
 * → `host: ready at …34513` 19:30:09.062（bootstrap 起点后 8.776 s）。也就是说**宿主侧的冷路径
 * 就要 ~8.8 s**，而这段时间里页面既不显示进度、也没有任何超时出口，用户看到的是纯白屏。
 *
 * 本类把「准备」从「页面自己在 `aboutToAppear` 里同步等」拆成一条**有状态的后台流程**：
 *
 * - **状态**：`idle / preparing / ready / failed`（`PrepareState`），UI 只读快照，不自己猜；
 * - **阶段**：`payload`（解包）/ `host`（宿主引导）/ `web`（页面首帧），三段各有预算
 *   （90 s / 60 s / 30 s），任何一段超时都产出**typed 失败 + 面向用户的原因**，没有无限等待；
 * - **marker 快路径**：`<filesDir>/payload/.ready-<sha12>` 由随包 `bootstrap.js:199` 写、`bootstrap.js:183`
 *   读；本类在 `kick()` 时读同一对事实（marker + `<sha12>/dsh` 目录），存在即「载荷已解好」——
 *   本次启动**不需要解包**，阶段直接进 `host`，页面显示温启动文案，也不武装 90 s 的解包预算；
 * - **启动时机**：`kick()` 只由 Home **首帧之后的定时器**经平台钩子调用（见 `Home.scheduleEmbeddedPrepare`），
 *   绝不出现在应用启动关键路径上；准备本身再让出一次事件循环，重活都在 Node 线程里。
 *
 * ## 与任务书的一处有意差异（写明理由，不静默改口径）
 * 任务书写「marker 存在 → state 立即 `ready`」。这里到 `ready` 的时刻是**宿主 URL 到手**那一刻，
 * 而不是 marker 命中那一刻：`ready` 对页面的含义是「可以挂 Web 了」，而 marker 只证明载荷解好了，
 * 此时宿主还没起、没有 URL。若在 marker 命中的瞬间就报 `ready`，页面会拿到空 URL 去挂 Web，
 * 等于把白屏换个名字。因此快路径落成：**跳过 payload 阶段**（不武装解包预算、显示温启动文案、
 * `firstRun=false`），状态仍走 `preparing → ready`，而 `ready` 仍只在有 URL 时成立。
 *
 * ## 不可重启的诚实边界
 * `node::Start` 之后进程内没有重启接口：这类失败（解包失败、宿主引导失败、公告非法…）的重试动作
 * 只能是「退出应用重开」，页面如实说这句话；只有**还没碰 `node::Start`** 的失败（目录/信箱阶段）
 * 才允许在页内重试（`PrepareRetry.REPREPARE`），页面首帧超时则允许重新 loadUrl（`RELOAD_WEB`）。
 *
 * ## 与面板的关系（b64 P1c 要求 C）
 * 云端 / dots 面板的「本地 DSH」入口用 `@StorageLink('embeddedHost.statusLine')` 读**同一个**状态行
 * （`statusLine()`）；共享层（Android）永远读到空串，入口文案不受影响。面板不新增 @State，
 * 因此现有「dots 面板恰好八个 @State」的结构守卫一字不动。
 */
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  EmbeddedHost,
  EmbeddedHostStage,
  EmbeddedLaunchPhase,
  EmbeddedLaunchSnapshot,
  PayloadMarkerInfo,
  readPayloadMarker
} from './embeddedHost';

const DOMAIN: number = 0x0000;
const TAG: string = 'EmbeddedPrepare';

/**
 * AppStorage 状态行的键。面板侧用 `@StorageLink('embeddedHost.statusLine')` 读同一个键；
 * `@StorageLink` 只接受字面量，所以这个字符串在两处面板里各出现一次，由
 * `tools/test/embeddedPrepare.test.mjs` 钉住「三处逐字一致」。
 */
export const PREPARE_STATUS_KEY: string = 'embeddedHost.statusLine';

/** 解包阶段预算（90 s）。 */
export const PAYLOAD_TIMEOUT_MS: number = 90000;
/** 宿主引导阶段预算（60 s）。 */
export const HOST_TIMEOUT_MS: number = 60000;
/** 页面首帧预算（30 s）。 */
export const WEB_TIMEOUT_MS: number = 30000;

/** 首次启动的诚实句子（marker 缺失 = 本次真要解包）。 */
export const FIRST_RUN_SENTENCE: string =
  '首次启动正在准备本机 DSH（解包约 10–20 秒），之后启动会更快';
/** 温启动句子（marker 已在，本次不需要解包）。 */
export const WARM_SENTENCE: string = '正在启动本机 DSH…';
/** 等待超过该秒数才追加「已等待 N 秒」（短等待不必吓人）。 */
export const ELAPSED_HINT_SECONDS: number = 5;

/** typed 失败原因（页面正文直接用它们，不再自己造句）。 */
export const REASON_PAYLOAD_TIMEOUT: string = '解包载荷超时（90 秒内没有完成）';
export const REASON_HOST_TIMEOUT: string = '本机 DSH 启动超时（60 秒内没有就绪）';
export const REASON_WEB_TIMEOUT: string = '界面加载超时（30 秒内没有绘制完成）';
export const REASON_WEB_FAILED: string = '界面加载失败';
export const REASON_NOT_RESTARTABLE: string = '进程内运行时不可重启';

const PHASE_TEXT_PAYLOAD: string = '正在解包载荷';
const PHASE_TEXT_HOST: string = '正在启动宿主';
const PHASE_TEXT_WEB: string = '正在加载界面';

const GUIDANCE_RELOAD_WEB: string = '宿主仍在运行，可以直接重试重新加载界面';
const GUIDANCE_REPREPARE: string = '准备没有完成，可以重试';
const GUIDANCE_NOT_RESTARTABLE: string = '进程内运行时不可重启；如需重试，请退出应用后重新打开';

/** 准备状态（页面与面板只认这四个）。 */
export enum PrepareState {
  IDLE = 'idle',
  PREPARING = 'preparing',
  READY = 'ready',
  FAILED = 'failed'
}

/** 准备阶段（与预算一一对应）。 */
export enum PreparePhase {
  NONE = 'none',
  PAYLOAD = 'payload',
  HOST = 'host',
  WEB = 'web'
}

/** 失败后可重试的动作（页面据此决定按钮语义，不自己推断）。 */
export enum PrepareRetry {
  NONE = 'none',
  /** 重新走一遍准备（仅限 `node::Start` 之前的失败）。 */
  REPREPARE = 'reprepare',
  /** 宿主已就绪，只需重新 loadUrl 并重新武装首帧看门狗。 */
  RELOAD_WEB = 'reload-web'
}

/** 一帧面向 UI 的准备状态（不含 URL 本身：URL 只经 `hostUrl()` 给宿主页）。 */
export interface PrepareSnapshot {
  state: PrepareState;
  phase: PreparePhase;
  /** 诚实的进度句（首次 / 温启动两句之一）；失败态保留最后一句。 */
  message: string;
  /** 当前阶段的中文短语（页面「当前阶段」那一行）。 */
  phaseText: string;
  /** typed 失败原因（非失败态为空串）。 */
  reason: string;
  /** 失败后的建议句（非失败态为空串）。 */
  guidance: string;
  /** 失败态附带的诊断文本（node.log 尾巴等；非失败态为空串）。 */
  detail: string;
  /** 本次准备是否「首次」（marker 缺失）。 */
  firstRun: boolean;
  /** 本次等待已耗时（毫秒）。 */
  elapsedMs: number;
  /** 失败后可重试的动作。 */
  retry: PrepareRetry;
  /** 宿主已就绪但页面尚未报首帧。 */
  webPending: boolean;
  /** 宿主 URL 是否可用（只给布尔，不给 URL）。 */
  hasUrl: boolean;
}

/**
 * 内嵌准备单例：唯一的准备状态机与看门狗持有者。
 * 生命周期与进程一致（进程内运行时本来就不可重启），因此没有 stop/reset 之外的出口。
 */
export class EmbeddedPrepare {
  private static readonly instance: EmbeddedPrepare = new EmbeddedPrepare();

  private state: PrepareState = PrepareState.IDLE;
  private phase: PreparePhase = PreparePhase.NONE;
  private message: string = '';
  private reason: string = '';
  private guidance: string = '';
  private detail: string = '';
  private firstRun: boolean = false;
  private startedAt: number = 0;
  private webPending: boolean = false;
  private url: string = '';
  /** 宿主是否已调用过 `node::Start`（镜像宿主快照，决定能否页内重试）。 */
  private nodeStartAttempted: boolean = false;
  /** 本次 kick 已经排过一次后台启动（防重复排程）。 */
  private kickScheduled: boolean = false;
  /** 看门狗句柄（-1 = 未武装）与代数（旧回调一律作废）。 */
  private watchdogId: number = -1;
  private watchdogGen: number = 0;
  private listeners: ((s: PrepareSnapshot) => void)[] = [];

  static get(): EmbeddedPrepare {
    return EmbeddedPrepare.instance;
  }

  // ---------------------------------------------------------------- 读状态

  /** 当前快照（幂等读取；面板 / 页面都从这里取同一个真相）。 */
  snapshot(): PrepareSnapshot {
    return {
      state: this.state,
      phase: this.phase,
      message: this.message,
      phaseText: this.phaseText(),
      reason: this.reason,
      guidance: this.guidance,
      detail: this.detail,
      firstRun: this.firstRun,
      elapsedMs: this.elapsedMs(),
      retry: this.retryKind(),
      webPending: this.webPending,
      hasUrl: this.url !== ''
    };
  }

  /** 订阅状态帧（订阅时立刻回调一帧，订阅者不必等下一次迁移）。 */
  subscribe(listener: (s: PrepareSnapshot) => void): void {
    for (let i = 0; i < this.listeners.length; i++) {
      if (this.listeners[i] === listener) {
        listener(this.snapshot());
        return;
      }
    }
    this.listeners.push(listener);
    listener(this.snapshot());
  }

  /** 退订（页面 `aboutToDisappear` 必须调用，避免持有已销毁页面）。 */
  unsubscribe(listener: (s: PrepareSnapshot) => void): void {
    const kept: ((s: PrepareSnapshot) => void)[] = [];
    for (let i = 0; i < this.listeners.length; i++) {
      if (this.listeners[i] !== listener) {
        kept.push(this.listeners[i]);
      }
    }
    this.listeners = kept;
  }

  /** 宿主 URL（只有 `ready` 之后非空；只交给宿主页 loadUrl，永不落日志）。 */
  hostUrl(): string {
    return this.url;
  }

  /** 宿主是否已经在运行（页面复用/重入判据）。 */
  hostRunning(): boolean {
    return this.url !== '';
  }

  /** 面板用的状态行（Android 共享层永远读到空串，见文件头）。 */
  statusLine(): string {
    if (this.state === PrepareState.IDLE) {
      return '';
    }
    if (this.state === PrepareState.PREPARING) {
      const phase: string = this.phaseText();
      return phase === '' ? '本机 DSH 准备中' : `本机 DSH 准备中：${phase}`;
    }
    if (this.state === PrepareState.READY) {
      return this.webPending ? '本机 DSH 已就绪：界面加载中' : '本机 DSH 已就绪';
    }
    return `本机 DSH 准备失败：${this.reason}`;
  }

  // ---------------------------------------------------------------- 动作

  /**
   * 开始后台准备（幂等）。只由 Home 首帧之后的定时器经 `platformFeatures.kickEmbeddedPrepare` 调用。
   *
   * 幂等口径：`preparing` / `ready` 只重放当前帧；`node::Start` 已发生则一律不重跑（进程内不可重启）；
   * 只有「还没碰 node::Start 的失败」允许再次 kick（页面「重试」走 `retry()`，语义一致）。
   */
  kick(context: common.UIAbilityContext): void {
    if (this.state === PrepareState.PREPARING || this.state === PrepareState.READY) {
      this.publish();
      return;
    }
    if (this.nodeStartAttempted) {
      this.publish();
      return;
    }
    if (this.kickScheduled) {
      return;
    }
    this.kickScheduled = true;
    // marker 快路径：两次本地 stat（不解包、不起宿主），决定本次是首次还是温启动。
    const marker: PayloadMarkerInfo = readPayloadMarker(context);
    this.firstRun = !marker.prepared;
    this.resetFailure();
    this.state = PrepareState.PREPARING;
    this.phase = marker.prepared ? PreparePhase.HOST : PreparePhase.PAYLOAD;
    this.message = marker.prepared ? WARM_SENTENCE : FIRST_RUN_SENTENCE;
    this.startedAt = Date.now();
    this.webPending = false;
    this.publish();
    this.log(`kick: firstRun=${String(this.firstRun)} sha12=${marker.sha12 === '' ? '-' : marker.sha12}`);
    // 再让出一次事件循环：外壳首帧已经可交互，重活（解包）在 Node 线程里，不在 UI 线程。
    setTimeout((): void => {
      this.kickScheduled = false;
      this.startHost(context);
    }, 0);
  }

  /**
   * 宿主页挂载后告知「现在开始加载界面」：进入 web 阶段、武装 30 s 首帧看门狗。
   * 宿主没就绪时为空操作（页面此时应该显示进度，不挂 Web）。
   */
  beginWebLoad(): void {
    if (this.state !== PrepareState.READY || this.url === '') {
      return;
    }
    this.resetFailure();
    this.phase = PreparePhase.WEB;
    this.webPending = true;
    this.startedAt = Date.now();
    this.armWatchdog(PreparePhase.WEB, WEB_TIMEOUT_MS);
    this.publish();
  }

  /** Web 首帧（`onPageEnd`）已到：解除 web 阶段与看门狗，overlay 才允许撤。 */
  reportWebLoaded(): void {
    this.webPending = false;
    this.clearWatchdog();
    if (this.state === PrepareState.READY) {
      this.phase = PreparePhase.WEB;
    }
    this.publish();
    this.log('web: first paint reported');
  }

  /** 主文档加载失败（ArkWeb `onErrorReceive` 主框架）：typed 失败，可重试重新加载。 */
  reportWebFailed(reason: string): void {
    const detail: string = reason.trim() === '' ? REASON_WEB_FAILED : reason;
    this.fail(PreparePhase.WEB, detail, '');
  }

  /** 失败后页面「重试」按下的动作（返回本次实际做了什么，页面据此决定是否再 loadUrl）。 */
  retry(context: common.UIAbilityContext): PrepareRetry {
    const kind: PrepareRetry = this.retryKind();
    if (kind === PrepareRetry.RELOAD_WEB) {
      this.resetFailure();
      this.state = PrepareState.READY;
      this.phase = PreparePhase.WEB;
      this.webPending = true;
      this.startedAt = Date.now();
      this.armWatchdog(PreparePhase.WEB, WEB_TIMEOUT_MS);
      this.publish();
      return kind;
    }
    if (kind === PrepareRetry.REPREPARE) {
      // 重新取一次 marker：上一次失败可能就发生在解包完成的那一刻。
      const marker: PayloadMarkerInfo = readPayloadMarker(context);
      this.firstRun = !marker.prepared;
      this.resetFailure();
      this.state = PrepareState.PREPARING;
      this.phase = marker.prepared ? PreparePhase.HOST : PreparePhase.PAYLOAD;
      this.message = marker.prepared ? WARM_SENTENCE : FIRST_RUN_SENTENCE;
      this.startedAt = Date.now();
      this.webPending = false;
      this.armWatchdog(this.phase, this.budgetOf(this.phase));
      const restarted: boolean = EmbeddedHost.get().retryBeforeStart(
        context,
        (snapshot: EmbeddedLaunchSnapshot): void => {
          this.onHostSnapshot(snapshot);
        }
      );
      if (!restarted) {
        // 宿主拒绝重试（node::Start 已发生）：保留失败态并如实说明，不假装修好了。
        this.fail(this.phase, REASON_NOT_RESTARTABLE, '');
        return PrepareRetry.NONE;
      }
      this.publish();
      return kind;
    }
    return PrepareRetry.NONE;
  }

  /** 失败后可重试的动作（纯读取，页面渲染按钮时用同一份判据）。 */
  retryKind(): PrepareRetry {
    if (this.state !== PrepareState.FAILED) {
      return PrepareRetry.NONE;
    }
    if (this.url !== '') {
      return PrepareRetry.RELOAD_WEB;
    }
    if (!this.nodeStartAttempted) {
      return PrepareRetry.REPREPARE;
    }
    return PrepareRetry.NONE;
  }

  // ---------------------------------------------------------------- 宿主回调

  /** 排后台启动（kick 与 retry 共用）。 */
  private startHost(context: common.UIAbilityContext): void {
    this.armWatchdog(this.phase, this.budgetOf(this.phase));
    EmbeddedHost.get().launch(context, (snapshot: EmbeddedLaunchSnapshot): void => {
      this.onHostSnapshot(snapshot);
    });
  }

  /** 宿主快照 → 准备状态（阶段、耗时、失败与重试口径都从这里来）。 */
  private onHostSnapshot(snapshot: EmbeddedLaunchSnapshot): void {
    this.nodeStartAttempted = snapshot.nodeStartAttempted;
    if (snapshot.url !== '') {
      this.url = snapshot.url;
    }
    if (snapshot.phase === EmbeddedLaunchPhase.FAILED) {
      this.fail(this.phaseOf(snapshot.stage), snapshot.message, snapshot.detail);
      return;
    }
    if (snapshot.phase === EmbeddedLaunchPhase.RUNNING || snapshot.phase === EmbeddedLaunchPhase.READY) {
      this.becomeReady();
      return;
    }
    if (snapshot.phase === EmbeddedLaunchPhase.STOPPING || snapshot.phase === EmbeddedLaunchPhase.STOPPED) {
      return;
    }
    this.noteProgress(snapshot.stage);
  }

  /** 宿主进行中：映射阶段；阶段变化即按新阶段重新计时预算（解包 90 s / 引导 60 s）。 */
  private noteProgress(stage: EmbeddedHostStage): void {
    const next: PreparePhase = this.phaseOf(stage);
    this.resetFailure();
    this.state = PrepareState.PREPARING;
    this.message = this.firstRun ? FIRST_RUN_SENTENCE : WARM_SENTENCE;
    if (next !== PreparePhase.NONE && next !== this.phase) {
      this.phase = next;
      this.armWatchdog(next, this.budgetOf(next));
    }
    this.publish();
  }

  /** 宿主 URL 到手：这一刻才是 `ready`（marker 命中只是「不需要解包」，见文件头差异说明）。 */
  private becomeReady(): void {
    const already: boolean = this.state === PrepareState.READY;
    this.resetFailure();
    this.state = PrepareState.READY;
    this.phase = PreparePhase.HOST;
    this.message = WARM_SENTENCE;
    this.webPending = false;
    this.clearWatchdog();
    if (!already) {
      this.startedAt = Date.now();
    }
    this.publish();
  }

  private fail(phase: PreparePhase, reason: string, detail: string): void {
    const text: string = reason.trim() === '' ? REASON_NOT_RESTARTABLE : reason;
    this.state = PrepareState.FAILED;
    this.phase = phase;
    this.reason = text;
    this.detail = detail;
    this.guidance = this.guidanceFor(this.retryKind());
    this.webPending = false;
    this.clearWatchdog();
    this.publish();
    this.log(`FAILED(${phase}): ${text}`);
  }

  // ---------------------------------------------------------------- 内部工具

  private resetFailure(): void {
    this.reason = '';
    this.guidance = '';
    this.detail = '';
  }

  private guidanceFor(kind: PrepareRetry): string {
    if (kind === PrepareRetry.RELOAD_WEB) {
      return GUIDANCE_RELOAD_WEB;
    }
    if (kind === PrepareRetry.REPREPARE) {
      return GUIDANCE_REPREPARE;
    }
    return GUIDANCE_NOT_RESTARTABLE;
  }

  /** 宿主阶段 → 准备阶段（`web` 不在这里：宿主不知道 ArkWeb 什么时候画完）。 */
  private phaseOf(stage: EmbeddedHostStage): PreparePhase {
    if (stage === EmbeddedHostStage.PAYLOAD) {
      return PreparePhase.PAYLOAD;
    }
    if (stage === EmbeddedHostStage.HOST || stage === EmbeddedHostStage.LAUNCHING) {
      return PreparePhase.HOST;
    }
    if (stage === EmbeddedHostStage.READY) {
      return PreparePhase.HOST;
    }
    return PreparePhase.NONE;
  }

  private budgetOf(phase: PreparePhase): number {
    if (phase === PreparePhase.PAYLOAD) {
      return PAYLOAD_TIMEOUT_MS;
    }
    if (phase === PreparePhase.WEB) {
      return WEB_TIMEOUT_MS;
    }
    return HOST_TIMEOUT_MS;
  }

  private timeoutReason(phase: PreparePhase): string {
    if (phase === PreparePhase.PAYLOAD) {
      return REASON_PAYLOAD_TIMEOUT;
    }
    if (phase === PreparePhase.WEB) {
      return REASON_WEB_TIMEOUT;
    }
    return REASON_HOST_TIMEOUT;
  }

  private phaseText(): string {
    if (this.state === PrepareState.FAILED) {
      return '';
    }
    if (this.state === PrepareState.READY && !this.webPending) {
      return '';
    }
    if (this.phase === PreparePhase.PAYLOAD) {
      return PHASE_TEXT_PAYLOAD;
    }
    if (this.phase === PreparePhase.HOST) {
      return PHASE_TEXT_HOST;
    }
    if (this.phase === PreparePhase.WEB) {
      return PHASE_TEXT_WEB;
    }
    return '';
  }

  private elapsedMs(): number {
    if (this.startedAt === 0) {
      return 0;
    }
    return Date.now() - this.startedAt;
  }

  /** 武装看门狗：旧定时器作废，任何一段超预算都落成 typed 失败（绝不无限等）。 */
  private armWatchdog(phase: PreparePhase, ms: number): void {
    this.clearWatchdog();
    this.watchdogGen = this.watchdogGen + 1;
    const gen: number = this.watchdogGen;
    this.watchdogId = setTimeout((): void => {
      if (gen !== this.watchdogGen) {
        return;
      }
      this.watchdogId = -1;
      this.fail(phase, this.timeoutReason(phase), `看门狗：${phase} 段超过 ${Math.round(ms / 1000)} 秒`);
    }, ms);
  }

  private clearWatchdog(): void {
    if (this.watchdogId !== -1) {
      clearTimeout(this.watchdogId);
      this.watchdogId = -1;
    }
    this.watchdogGen = this.watchdogGen + 1;
  }

  /** 通知订阅者 + 写面板状态行（两处看的是同一帧快照）。 */
  private publish(): void {
    AppStorage.setOrCreate<string>(PREPARE_STATUS_KEY, this.statusLine());
    const frame: PrepareSnapshot = this.snapshot();
    for (let i = 0; i < this.listeners.length; i++) {
      try {
        this.listeners[i](frame);
      } catch (error) {
        // 单个订阅者抛错不能拖垮状态机，也不能影响其他订阅者。
      }
    }
  }

  private log(message: string): void {
    hilog.info(DOMAIN, TAG, '%{public}s', message);
  }
}
