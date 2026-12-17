/**
 * 内嵌本地 DSH 宿主生命周期（b64 P1a，HarmonyOS 覆盖层专用）。
 *
 * 自探针工程 `dsh-desktop-ark` 的 `app/DshRuntime.ets` + `app/Probe.ets` 移植并整合为单文件，
 * 编排口径与探针逐字同构：准备目录 → 起宿主桥信箱 → 注册宿主能力 → 投递 Node → 等线程 →
 * 有界轮询 `ready.json`（新鲜度 + schema + 一次性 token 三校）→ HEAD 探活 → 交页。
 * 差异仅三处本机化：路径由本应用 `filesDir/resourceDir` 派生；Node 形态钉死 compat（`jitless: true`，
 * 与探针编译期 `NODE_MODE='compat'` 同形态）；不带 `--inspect` 端口（探针调试取证通道，P1a 不需要）。
 *
 * 进程语义（与探针及桥契约一致，如实声明，不伪装）：
 * - **懒启动**：`kick()` 之后才启动；应用启动、Home 装配、EntryAbility 创建均不触碰本类
 *   （b64 P1c：kick 由 Home 首帧之后的定时器经平台钩子发起，不在启动关键路径上）；
 * - **每进程至多启动一次**：`node::Start` 进程内不可重入，重复 `launch()` 只重放当前快照；
 *   唯一例外是 `retryBeforeStart()`——**只有还没碰过 `node::Start`** 的失败才允许再走一遍准备
 *   （信箱/目录阶段失败没有占住不可逆状态）；`node::Start` 之后一律不可重启；
 * - **没有优雅停止**：`prepareToTerminate()` 只把状态钉成 stopping/stopped 并转告桥，
 *   进程内 Node 随应用进程一同回收；离开本地宿主页**不**停宿主（回退到 Home 后宿主继续在进程内），
 *   切后台不停止（探针亦如此：只有用户退出/系统终止才收尾）。
 *
 * b64 P1c（白色等待屏修复）在本类新增的三件事——都是**事实**，不是装饰：
 * 1. `stage`：把「解包（payload）」与「宿主引导（host）」分开。解包发生在 Node 线程的 bootstrap 里，
 *    只有 `ready.json` 的 `phase: 'extracting'` 能证明它在解包；marker 已在则本次启动不需要解包。
 * 2. `elapsedMs`：从 `launch()` 起算的耗时，给页面显示「已等待 N 秒」用（此前只有一句不变文案）。
 * 3. `nodeStartAttempted`：`node::Start` 是否已经被调用过。准备服务据此决定失败后能不能重试
 *    （此前一律「不可重启」，连信箱阶段的瞬时失败也变成死路）。
 *
 * 安全纪律：`ready.json` 里的 URL/token 只在本类内部流转，**绝不写日志**（日志至多记 token 长度这一事实，
 * 与随包 host.js 的口径一致）；缺少 token 的公告一律拒绝交给页面。
 */
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  NodeRuntime,
  NodeRuntimeOptions,
  NodeStartResult,
  NodeState,
  CrashRecord
} from '@fellow99/node-bridge';
import { EmbeddedHostCapabilities } from './embeddedHostCapabilities';
import { EmbeddedProvider } from './embeddedProvider';
import type { EmbeddedProviderPrepare } from './embeddedProvider';
import { EmbeddedProviderSeed } from './embeddedProviderSeed';
import { embeddedPeerRepoDir } from '../model/embeddedPeer';

const DOMAIN: number = 0x0000;
const TAG: string = 'EmbeddedHost';

/** 启动编排的时间预算（与探针 Constants 同值） */
const START_TIMEOUT_MS: number = 60000;
const PROBE_RETRIES: number = 20;
const PROBE_INTERVAL_MS: number = 500;
const MAILBOX_POLL_MS: number = 100;
const LOG_TAIL_LINES: number = 200;

/**
 * 公告（`ready.json`）轮询间隔与**按阶段**的预算（b64 P1c）。
 *
 * 旧实现是「20 次 × 500 ms = 10 s」的一刀切预算：实测冷启动从 `bootstrap: start` 到宿主就绪要
 * 8.776 s（解包 5.764 s + 引导 3.011 s），余量不到 1.2 s，稍微慢一点就报「未在预算内读到有效公告」。
 * 现在按阶段分别计时：解包 90 s、宿主引导 60 s（与准备服务的看门狗同值）。
 */
const READY_POLL_MS: number = 500;
const PAYLOAD_TIMEOUT_MS: number = 90000;
const HOST_TIMEOUT_MS: number = 60000;

/** 随包载荷（resfile）与运行期目录名（与探针 Constants 同值） */
const PAYLOAD_ASSET_DIR: string = 'dsh-payload';
const BOOT_SCRIPT: string = 'bootstrap.js';
const ARCHIVE_NAME: string = 'dsh.tar.gz';
const VERSION_FILE: string = 'dsh.version';
const READY_FILE: string = 'ready.json';
const APP_LOG: string = 'app.log';
/**
 * 载荷解包幂等 marker 的前缀与解包目录名（与随包 `bootstrap.js:181-199` 逐字一致）：
 * bootstrap 写 `<payload>/.ready-<sha12>` 并把归档解到 `<payload>/<sha12>/dsh`。
 * 本类只**读**这两样，绝不自造第二份 marker。
 */
const MARKER_PREFIX: string = '.ready-';
const EXTRACT_DIR: string = 'dsh';
const SANDBOX_WORKSPACE: string = 'workspace';
const USER_ROOT: string = '/storage/Users/currentUser';

/** 启动编排阶段（与探针 LaunchPhase 同名同值） */
export enum EmbeddedLaunchPhase {
  IDLE = 'IDLE',
  PREPARING = 'PREPARING',
  STARTING = 'STARTING',
  WAITING = 'WAITING',
  PROBING = 'PROBING',
  READY = 'READY',
  RUNNING = 'RUNNING',
  FAILED = 'FAILED',
  STOPPING = 'STOPPING',
  STOPPED = 'STOPPED'
}

/**
 * 宿主启动的粗阶段（b64 P1c）：给准备服务映射「解包 / 引导」两段预算；
 * `web`（页面加载）不在这里——它由宿主页自己上报，宿主不知道 ArkWeb 什么时候画完。
 */
export enum EmbeddedHostStage {
  IDLE = 'idle',
  /** 目录/信箱/投递：还没进 Node（此段失败允许同进程重试） */
  LAUNCHING = 'launching',
  /** Node 内正在解包载荷（`ready.json phase=extracting`） */
  PAYLOAD = 'payload',
  /** 解包完成，宿主引导中 */
  HOST = 'host',
  READY = 'ready',
  FAILED = 'failed'
}

/** 面向 UI 的一帧状态（url 只在进程内传给宿主页，永不落日志） */
export interface EmbeddedLaunchSnapshot {
  phase: EmbeddedLaunchPhase;
  stage: EmbeddedHostStage;
  message: string;
  detail: string;
  url: string;
  /** 从本次 `launch()` 起算的耗时（毫秒）；从未启动时为 0。 */
  elapsedMs: number;
  /** `node::Start` 是否已被调用（true 之后进程内不可重启，页内重试只能重新加载界面）。 */
  nodeStartAttempted: boolean;
}

/** 载荷 marker 的只读结论（b64 P1c：准备服务的 marker 快路径用它）。 */
export interface PayloadMarkerInfo {
  /** marker 文件与 `<sha12>/dsh` 都在 ⇒ 载荷已解好，本次启动不需要再解包。 */
  prepared: boolean;
  /** `dsh.version` 声明的归档 sha 前 12 位；读不到（或格式不对）为空串。 */
  sha12: string;
}

/** `ready.json` 的读取视图（容忍未知字段；token 只读不记） */
interface ReadyInfo {
  schema?: number;
  at?: number;
  phase?: string;
  url?: string;
  origin?: string;
  token?: string;
  pid?: number;
  version?: string;
  diagnostic?: string;
}

/** 公告轮询的返回值：终态公告，或「哪一段先超预算」。 */
interface ReadyWaitResult {
  info: ReadyInfo | null;
  timedOutStage: EmbeddedHostStage;
}

function dshHome(ctx: common.Context): string {
  return ctx.filesDir + '/dsh-home';
}

function payloadRoot(ctx: common.Context): string {
  return ctx.filesDir + '/payload';
}

function assetRoot(ctx: common.Context): string {
  return ctx.resourceDir + '/' + PAYLOAD_ASSET_DIR;
}

function workspaceRoot(ctx: common.Context): string {
  return ctx.filesDir + '/' + SANDBOX_WORKSPACE;
}

function mailboxDir(ctx: common.Context): string {
  return ctx.filesDir + '/node-bridge/mailbox';
}

/** 创建运行期目录（幂等；父目录 filesDir 由系统保证存在） */
function ensureDirs(ctx: common.Context): void {
  const dirs: string[] = [
    payloadRoot(ctx),
    payloadRoot(ctx) + '/tmp',
    dshHome(ctx),
    workspaceRoot(ctx),
    ctx.filesDir + '/node-bridge',
    mailboxDir(ctx)
  ];
  for (let i = 0; i < dirs.length; i++) {
    try {
      fs.mkdirSync(dirs[i]);
    } catch (e) {
      // 已存在即忽略；真正的权限/磁盘问题会在后续真实读写时报错，不在这里伪装成功。
    }
  }
}

/** 读 `dsh.version` 首行声明的归档 sha 前 12 位（与 bootstrap 的 `version.sha12` 同一来源）。 */
function declaredSha12(ctx: common.Context): string {
  try {
    const text: string = fs.readTextSync(assetRoot(ctx) + '/' + VERSION_FILE);
    const firstLine: string = text.split('\n')[0].trim();
    const token: string = firstLine.split(/\s+/)[0];
    if (!/^[0-9a-f]{64}$/.test(token)) {
      return '';
    }
    return token.slice(0, 12);
  } catch (error) {
    // 版本文件读不到就不能声称「已准备好」：返回空串让调用方走慢路径（真解包）。
    return '';
  }
}

/**
 * 读载荷幂等 marker（b64 P1c 快路径，纯本地两次 stat，不解包、不起宿主）。
 *
 * 判据与随包 bootstrap 完全一致：`<payload>/.ready-<sha12>` 存在**且** `<payload>/<sha12>/dsh` 存在。
 * 只有两者同时成立才算「载荷已准备」——少了目录就是上一次解包被打断，必须重解。
 */
export function readPayloadMarker(ctx: common.Context): PayloadMarkerInfo {
  const sha12: string = declaredSha12(ctx);
  if (sha12 === '') {
    return { prepared: false, sha12: '' };
  }
  try {
    const marker: string = payloadRoot(ctx) + '/' + MARKER_PREFIX + sha12;
    const target: string = payloadRoot(ctx) + '/' + sha12 + '/' + EXTRACT_DIR;
    const prepared: boolean = fs.accessSync(marker) && fs.accessSync(target);
    return { prepared: prepared, sha12: sha12 };
  } catch (error) {
    return { prepared: false, sha12: sha12 };
  }
}

/**
 * HTTP 探活（自探针 `app/Probe.ets` 原样移植）：只判「能否连上」——
 * 状态码 401/404 也算可达（说明监听在，只是没带凭据）。
 */
class EmbeddedHostProbe {
  static async waitFor(url: string, retries: number, intervalMs: number): Promise<boolean> {
    for (let i = 0; i < retries; i++) {
      const reachable: boolean = await EmbeddedHostProbe.head(url);
      if (reachable) {
        return true;
      }
      if (i < retries - 1) {
        await EmbeddedHostProbe.sleep(intervalMs);
      }
    }
    return false;
  }

  private static head(url: string): Promise<boolean> {
    let request: http.HttpRequest | null = null;
    try {
      request = http.createHttp();
    } catch (error) {
      return Promise.resolve(false);
    }
    const current: http.HttpRequest = request;
    return new Promise<boolean>((resolve: (value: boolean) => void) => {
      try {
        current.request(
          url,
          {
            method: http.RequestMethod.HEAD,
            connectTimeout: 2000,
            readTimeout: 2000,
            expectDataType: http.HttpDataType.STRING
          },
          (err: BusinessError, _data: http.HttpResponse) => {
            try {
              current.destroy();
            } catch (error) {
              // destroy 失败不影响判定。
            }
            // err 为空即代表请求完成（含 4xx/5xx）：监听存在，凭据交给页面自己的 cookie。
            resolve(err === undefined || err === null);
          }
        );
      } catch (error) {
        // 同步抛出：必须销毁句柄，避免 HttpRequest 泄漏。
        try {
          current.destroy();
        } catch (destroyError) {
          // 同上。
        }
        resolve(false);
      }
    });
  }

  private static sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void) => {
      setTimeout(() => {
        resolve();
      }, ms);
    });
  }
}

/**
 * 内嵌宿主单例：`node::Start` 每进程只能一次，重复 `launch` 只重放最后一帧状态。
 * 探针 DshRuntime 的中文事实注释逐字保留在各关键点；本类是唯一持有者，
 * 不由任何共享层文件直接 import（共享层只经 platformFeatures 钩子触达）。
 */
export class EmbeddedHost {
  private static readonly instance: EmbeddedHost = new EmbeddedHost();

  private phase: EmbeddedLaunchPhase = EmbeddedLaunchPhase.IDLE;
  private stage: EmbeddedHostStage = EmbeddedHostStage.IDLE;
  private message: string = '尚未启动';
  private detail: string = '';
  private url: string = '';
  private launched: boolean = false;
  /** `node::Start` 是否已调用（true 之后不可重启，见文件头进程语义）。 */
  private nodeStartAttempted: boolean = false;
  /** 本次启动的起算时刻（毫秒）；0 = 从未启动。 */
  private startedAt: number = 0;
  private listener: ((s: EmbeddedLaunchSnapshot) => void) | null = null;

  static get(): EmbeddedHost {
    return EmbeddedHost.instance;
  }

  /** 当前帧（幂等读取） */
  snapshot(): EmbeddedLaunchSnapshot {
    return {
      phase: this.phase,
      stage: this.stage,
      message: this.message,
      detail: this.detail,
      url: this.url,
      elapsedMs: this.elapsedMs(),
      nodeStartAttempted: this.nodeStartAttempted
    };
  }

  /**
   * 启动一次（幂等，**不返回 Promise**：内部异步编排的异常全部兜住，调用方无须 catch）。
   * @param context - UIAbility 上下文
   * @param listener - 状态回调（每次迁移同步调用）。token/url 只经此回调到宿主页，不落日志。
   */
  launch(context: common.UIAbilityContext, listener: (s: EmbeddedLaunchSnapshot) => void): void {
    this.listener = listener;
    if (this.launched) {
      this.emit();
      return;
    }
    this.launched = true;
    this.startedAt = Date.now();
    // run() 内部已兜住全部业务异常；这里只兜「连编排都没跑起来」的极端情况，绝不留未处理拒绝。
    this.run(context).catch((error: Error): void => {
      this.fail(NodeRuntime.getInstance(), `编排未启动：${error.message}`);
    });
  }

  /**
   * 失败后在**同进程内**重试一次（b64 P1c）：只在还没调用过 `node::Start` 时可用。
   *
   * 为什么需要它：旧实现在 `launch()` 里把 `launched = true` 钉死，任何失败（含信箱没起来这种
   * 纯瞬时问题）都只能让用户退出应用重开——页面没有可重试的动作，等于把一次偶发失败变成死路。
   * 为什么只在 `node::Start` 之前：`node::Start` 之后运行时/线程已经存在，进程内没有重启接口，
   * 再走一遍只会得到第二个「已在运行」的真相，不如如实告诉用户（见 pages/LocalHost 的失败态）。
   *
   * @returns 是否真的重新开始了一次准备（false = 不可重试，已重放当前失败快照）
   */
  retryBeforeStart(context: common.UIAbilityContext, listener: (s: EmbeddedLaunchSnapshot) => void): boolean {
    if (this.nodeStartAttempted) {
      this.listener = listener;
      this.emit();
      return false;
    }
    this.launched = false;
    this.stage = EmbeddedHostStage.IDLE;
    this.phase = EmbeddedLaunchPhase.IDLE;
    this.launch(context, listener);
    return true;
  }

  /**
   * 应用将终止时的收尾通知（探针 `DshRuntime.shutdown` 同口径，由
   * `platformFeatures.onEmbeddedHostPrepareTerminate` 在 EntryAbility 回调里转调）。
   * 宿主从未启动时为空操作（状态停留在 IDLE，不投递 Node、不改已启动标记之外的事实）。
   * 注意：进程内 Node 没有优雅停止接口——本调用只通知桥并钉状态，随后进程照常结束。
   */
  prepareToTerminate(): void {
    if (!this.launched) {
      return;
    }
    this.phase = EmbeddedLaunchPhase.STOPPING;
    this.message = '正在退出…';
    this.emit();
    try {
      NodeRuntime.getInstance().shutdown('user-exit');
    } catch (error) {
      this.log(`shutdown failed: ${String(error)}`);
    }
    this.phase = EmbeddedLaunchPhase.STOPPED;
    this.emit();
  }

  /** 异步编排主体（原 `launch()` 正文；异常一律在本方法内落成 FAILED，不外抛）。 */
  private async run(context: common.UIAbilityContext): Promise<void> {
    const runtime: NodeRuntime = NodeRuntime.getInstance();
    const launchedAt: number = this.startedAt;
    const marker: PayloadMarkerInfo = readPayloadMarker(context);
    // compat 形态恒定（见文件头）：--jitless 由桥在脚本路径前插入；不做运行期切换。
    this.log('node mode: compat (jitless, compile-time)');
    this.log(`payload marker: prepared=${String(marker.prepared)} sha12=${marker.sha12 === '' ? '-' : marker.sha12}`);

    try {
      this.enter(EmbeddedLaunchPhase.PREPARING, EmbeddedHostStage.LAUNCHING, '正在准备运行目录…');
      ensureDirs(context);
      // b70：先把「AI 汇总」配置一次性播种进本机 DSH 模型专用偏好（DSH 未配置且源完整时），
      // 必须在 prepareForHost 之前完成，同一次宿主启动才会用上种子配置。
      // 播种失败不阻塞宿主启动：吞掉异常，prepareForHost 按未配置处理（fail-closed）。
      try {
        await EmbeddedProviderSeed.get().seedIfNeeded(context);
      } catch {
        // 播种失败不影响宿主继续启动（专用偏好未写，本次按未配置处理）。
      }
      // 本机 DSH 模型配置（b65）：在 Node 进程启动前写好只含非密钥路由的覆盖文件，
      // 并把 API Key 只放进 env（DSH_OHOS_APP_API_KEY）。外来 user-patch.yml 只提示、不覆盖。
      const providerPrep: EmbeddedProviderPrepare = await EmbeddedProvider.get().prepareForHost(context);

      const mailbox: string = runtime.host.startMailbox(mailboxDir(context), MAILBOX_POLL_MS);
      if (!mailbox.startsWith('started:')) {
        // 信箱不可用 ⇒ 宿主能力整体不可用；不能带着这个状态进入 RUNNING。
        // 这一段还没碰 node::Start，因此 retryBeforeStart() 允许再试（见方法注释）。
        this.fail(runtime, `宿主桥不可用（startMailbox=${mailbox}）`);
        return;
      }
      this.log(`mailbox transport: ${mailbox}`);

      EmbeddedHostCapabilities.install(runtime.host, context);

      this.enter(EmbeddedLaunchPhase.STARTING, EmbeddedHostStage.LAUNCHING, '正在启动 Node 运行时…');
      const env: Record<string, string> = {
        'DSH_OHOS_HOME': dshHome(context),
        'DSH_HOME': dshHome(context),
        'DSH_OHOS_WORKSPACE': workspaceRoot(context),
        'DSH_OHOS_APP_LOG': payloadRoot(context) + '/' + APP_LOG,
        'DSH_OHOS_MAILBOX': mailboxDir(context),
        'DSH_OHOS_USER_ROOT': USER_ROOT,
        // b66 阶段一：内嵌 dsh-dots 插件的仓库只读指针（<filesDir>/git-repo），不建目录、不写入。
        'DSH_OHOS_APP_REPO_DIR': embeddedPeerRepoDir(context.filesDir)
      };
      // provider env 与既有的 Node env 合并（只多出密钥引用项；不打印 env 对象）。
      const providerEnv: Record<string, string> = providerPrep.env;
      const providerEnvKeys: string[] = Object.keys(providerEnv);
      for (let i = 0; i < providerEnvKeys.length; i++) {
        const envKey: string = providerEnvKeys[i];
        env[envKey] = providerEnv[envKey];
      }
      const options: NodeRuntimeOptions = {
        scriptPath: assetRoot(context) + '/' + BOOT_SCRIPT,
        payloadRoot: payloadRoot(context),
        readonlyRoot: context.resourceDir,
        archive: assetRoot(context) + '/' + ARCHIVE_NAME,
        cwd: workspaceRoot(context),
        homeDir: context.filesDir,
        logPath: payloadRoot(context) + '/node.log',
        // --expose-internals：垫片 S6 靠它替代无 OHOS 目标的 node-addon-require-builtin
        // （app-boot 的 profile 解析要读 internal/modules/*）。缺它 ⇒ Host 启动即失败。
        flags: '--no-verify-heap --expose-internals',
        jitless: true,
        env: env,
        onStateChange: (state: NodeState, detail?: string): void => {
          this.log(`node state: ${state}${detail === undefined ? '' : ' - ' + detail}`);
        }
      };

      // 投递前的边界：这行之后 node::Start 已被调用，进程内不再可重启（失败也只能重启应用）。
      this.nodeStartAttempted = true;
      const started: NodeStartResult = runtime.start(context, options);
      if (!started.ok) {
        this.fail(runtime, `运行时投递失败（code=${started.code}）：${started.message}`);
        return;
      }

      // 线程存活 ≠ 业务就绪：先等线程，再等公告。
      // 阶段先按 marker 给一个诚实的初值（marker 在 = 本次不需要解包），随后由 ready.json 校正。
      const initialStage: EmbeddedHostStage =
        marker.prepared ? EmbeddedHostStage.HOST : EmbeddedHostStage.PAYLOAD;
      this.enter(EmbeddedLaunchPhase.WAITING, initialStage, '正在等待服务就绪…');
      await runtime.waitUntilRunning(START_TIMEOUT_MS);

      this.enter(EmbeddedLaunchPhase.PROBING, initialStage, '正在确认服务可达…');
      const waited: ReadyWaitResult = await EmbeddedHost.waitReady(
        context,
        launchedAt,
        initialStage,
        (stage: EmbeddedHostStage): void => {
          this.setStage(stage);
        }
      );
      const ready: ReadyInfo | null = waited.info;
      if (ready === null) {
        this.fail(runtime, `未在预算内读到有效公告（${waited.timedOutStage} 段超时）：` +
          `${payloadRoot(context)}/${READY_FILE}`);
        return;
      }
      if (ready.schema !== 1) {
        this.fail(runtime, `公告 schema 非法（${String(ready.schema)}）`);
        return;
      }
      if (ready.phase === 'payload-missing' || ready.phase === 'failed') {
        this.fail(runtime, ready.diagnostic ?? `服务未就绪（phase=${ready.phase ?? 'unknown'}）`);
        return;
      }
      if (ready.phase !== 'ready' || ready.url === undefined || ready.url === '') {
        this.fail(runtime, `服务未就绪（phase=${ready.phase ?? 'unknown'}）`);
        return;
      }
      if (ready.token === undefined || ready.token === '') {
        this.fail(runtime, '公告缺少一次性 token（拒绝把无凭据 URL 交给页面）');
        return;
      }

      this.setStage(EmbeddedHostStage.HOST);
      const reachable: boolean = await EmbeddedHostProbe.waitFor(
        ready.origin ?? ready.url,
        PROBE_RETRIES,
        PROBE_INTERVAL_MS
      );
      if (!reachable) {
        this.fail(runtime, `服务不可达：${ready.origin ?? ready.url}`);
        return;
      }

      runtime.markRunning();
      this.url = ready.url;
      this.stage = EmbeddedHostStage.READY;
      this.phase = EmbeddedLaunchPhase.RUNNING;
      this.message = `已就绪（${ready.version ?? 'unknown'}）`;
      this.detail = '';
      this.emit();
      // 只记版本事实：url 内的 token 与端口细节不落日志。
      this.log('runtime ready version=' + String(ready.version ?? 'unknown'));
    } catch (error) {
      const message: string = error instanceof Error ? error.message : String(error);
      this.fail(runtime, `启动异常：${message}`);
    }
  }

  /** 阶段迁移（同时把面向用户的阶段句改成与新阶段一致，不叠加第二套说法）。 */
  private setStage(stage: EmbeddedHostStage): void {
    if (this.stage === stage) {
      return;
    }
    this.stage = stage;
    if (stage === EmbeddedHostStage.PAYLOAD) {
      this.message = '正在解包载荷…';
    } else if (stage === EmbeddedHostStage.HOST) {
      this.message = '正在启动宿主…';
    }
    this.emit();
    this.log(`stage: ${stage}`);
  }

  private enter(phase: EmbeddedLaunchPhase, stage: EmbeddedHostStage, message: string): void {
    this.phase = phase;
    this.stage = stage;
    this.message = message;
    this.detail = '';
    this.emit();
    this.log(`${phase}: ${message}`);
  }

  /**
   * 有界等待公告进入终态（ready / failed / payload-missing），**按阶段分别计时**（b64 P1c）。
   * 只接受 `at >= notBefore` 的公告，避免读到上一轮的残留（旧端口/旧 token）。
   *
   * 阶段判据是事实而不是猜测：`phase: 'extracting'` 只可能在 Node 内解包时写出
   * （`bootstrap.js:187`），其余都算宿主引导。阶段每变化一次就通过 `onStage` 通知，
   * 让 UI 的「当前阶段」与「已等待 N 秒」说的是同一件事。
   */
  private static async waitReady(
    context: common.Context,
    notBefore: number,
    initialStage: EmbeddedHostStage,
    onStage: (stage: EmbeddedHostStage) => void
  ): Promise<ReadyWaitResult> {
    const path: string = payloadRoot(context) + '/' + READY_FILE;
    let stage: EmbeddedHostStage = initialStage;
    let stageSince: number = Date.now();
    onStage(stage);
    while (true) {
      const info: ReadyInfo | null = EmbeddedHost.readReady(path);
      if (info !== null) {
        const next: EmbeddedHostStage =
          info.phase === 'extracting' ? EmbeddedHostStage.PAYLOAD : EmbeddedHostStage.HOST;
        if (next !== stage) {
          stage = next;
          stageSince = Date.now();
          onStage(stage);
        }
        const fresh: boolean = info.at === undefined || info.at >= notBefore;
        if (fresh && (info.phase === 'ready' || info.phase === 'failed' || info.phase === 'payload-missing')) {
          return { info: info, timedOutStage: EmbeddedHostStage.IDLE };
        }
      }
      const budget: number = stage === EmbeddedHostStage.PAYLOAD ? PAYLOAD_TIMEOUT_MS : HOST_TIMEOUT_MS;
      if (Date.now() - stageSince > budget) {
        return { info: null, timedOutStage: stage };
      }
      await EmbeddedHost.delay(READY_POLL_MS);
    }
  }

  private elapsedMs(): number {
    if (this.startedAt === 0) {
      return 0;
    }
    return Date.now() - this.startedAt;
  }

  private fail(runtime: NodeRuntime, reason: string): void {
    const parts: string[] = [reason];
    const tail: string = EmbeddedHost.logTail(runtime);
    if (tail !== '') {
      parts.push('--- node.log (tail) ---');
      parts.push(tail);
    }
    const crash: CrashRecord | null = runtime.lastCrash();
    if (crash !== null) {
      parts.push('--- last crash ---');
      parts.push(`stage=${crash.stage} signal=${crash.signal ?? '-'} at=${crash.at}`);
      if (crash.hint !== undefined) {
        parts.push(crash.hint);
      }
    }
    this.stage = EmbeddedHostStage.FAILED;
    this.phase = EmbeddedLaunchPhase.FAILED;
    this.message = '启动失败';
    this.detail = parts.join('\n');
    this.emit();
    this.log(`FAILED: ${reason}`);
    try {
      runtime.markFailed(reason);
    } catch (error) {
      this.log(`markFailed failed: ${String(error)}`);
    }
  }

  private static logTail(runtime: NodeRuntime): string {
    const lines: string[] = [];
    const entries = runtime.logs(LOG_TAIL_LINES);
    for (let i = 0; i < entries.length; i++) {
      lines.push(entries[i].text);
    }
    return lines.join('\n');
  }

  private static readReady(path: string): ReadyInfo | null {
    try {
      if (!fs.accessSync(path)) {
        return null;
      }
      const text: string = fs.readTextSync(path);
      return JSON.parse(text) as ReadyInfo;
    } catch (error) {
      return null;
    }
  }

  private static delay(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void) => {
      setTimeout(() => {
        resolve();
      }, ms);
    });
  }

  private emit(): void {
    if (this.listener !== null) {
      this.listener(this.snapshot());
    }
  }

  private log(message: string): void {
    hilog.info(DOMAIN, TAG, '%{public}s', message);
  }
}
