import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { BusinessError } from '@kit.BasicServicesKit';
import { connection } from '@kit.NetworkKit';
import { globalRefreshCoordinator, isRepoBlockedStatus } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
// mod-sync-silence-phase-b：前台 5 分钟冷却 / 网络变化合并的纯决策（零 SDK，Node 可测）。
import {
  NETWORK_DEBOUNCE_MS,
  shouldArmNetworkDebounce,
  shouldRunForegroundTrigger
} from '../model/syncTriggerPolicy';
import { isRepoConfigured } from '../model/repoConfigured';
import type { RepoConfigInput } from '../model/repoConfigured';
import { homeStartupSync, BRIDGE_NOT_READY_REASON } from '../model/homeStartupSync';
import { GitBridgeHost } from '../components/GitBridgeHost';
import { syncController } from '../services/syncController';
import { settingsStore } from '../services/settingsStore';
import type { ScheduleSettings } from '../services/settingsStore';
import { bindBridgeRunner } from '../services/gitRunner';
import { syncProtocolStore } from '../services/syncProtocolStore';
import type { CycleResult } from '../services/syncProtocolStore';
import { syncStatusStore } from '../services/syncStatusStore';
import { SchedulePane } from './panes/SchedulePane';

const BRIDGE_HOST_SIZE: number = 1;

@Entry
@Component
struct Home {
  @State scheduleShowTick: number = 0;
  @State globalRefreshing: boolean = false;
  @State scheduleRefreshTick: number = 0;
  @State statusRefreshTick: number = 0;

  // ---------------------------------------------------------------- 静默触发（mod-sync-silence-phase-b）
  /** 前台触发 / 配置冷读共用的 Ability context（aboutToAppear 里取一次）。 */
  private abilityContext: common.UIAbilityContext | null = null;
  /** 网络恢复监听：页面销毁时 unregister，避免泄漏。 */
  private netConnection: connection.NetConnection | null = null;
  /** 网络变化 debounce 定时器（-1 = 未武装）。 */
  private netDebounceTimer: number = -1;
  /** 上一次已受理的 transport（同类型事件忽略）。 */
  private lastTransport: string = '';

  aboutToAppear(): void {
    // mod-sync-silence-phase-b：给纯层协调器安装唯一的日志落点。纯模型里不能引用 console
    // （Node tsc 无 DOM lib），所以由 ETS 宿主注入；日志无插值 / 无 token / 无 URL。
    globalRefreshCoordinator.setLogger((line: string): void => {
      console.info(line);
    });

    globalRefreshCoordinator.configure({
      runCycle: async (): Promise<RefreshCycleResult | null> => {
        bindBridgeRunner(getContext(this) as common.UIAbilityContext);
        return await syncProtocolStore.runConfiguredCycle();
      },
      markSyncing: (): void => {
        syncStatusStore.setSyncing();
      },
      reloadSchedule: (): void => {
        this.scheduleRefreshTick = this.scheduleRefreshTick + 1;
      },
      commitStatus: (cycle: RefreshCycleResult | null): void => {
        // 状态存储最后写；typed 失败原因原样落进 syncStatusStore，只有一个渲染点。
        // ArkTS 不允许两个 interface 之间结构化赋值：把纯层结果按字段构成服务层 CycleResult。
        if (cycle !== null) {
          const result: CycleResult = {
            ok: cycle.ok, code: cycle.code, message: cycle.message, days: cycle.days,
            conflicts: cycle.conflicts, added: cycle.added, dropped: cycle.dropped,
            pending: cycle.pending, failed: cycle.failed, attempts: cycle.attempts
          };
          syncStatusStore.fromCycle(result, new Date());
        }
        this.statusRefreshTick = this.statusRefreshTick + 1;
      },
      reportFailure: (reason: string): void => {
        syncStatusStore.setFailed(reason);
        this.statusRefreshTick = this.statusRefreshTick + 1;
      },
      // 隐私门禁的「已停止上传」更可执行：只读判定 + 独立落点，通用失败不得覆盖它。
      isRepoBlocked: (): boolean => isRepoBlockedStatus(syncStatusStore.snapshot()),
      reportRepoBlocked: (code: string): void => {
        syncStatusStore.setRepoBlocked(code, new Date());
        this.statusRefreshTick = this.statusRefreshTick + 1;
      }
    });

    // mod-home-startup-sync：真入口页冷启动自动同步（Legacy fallback pages/Index 的老接线
    // 在 Home 上补齐）。这里只登记钩子并提出一次请求；桥未就绪时由 GitBridgeHost.onReady
    // 兑现，绝不静默丢弃。重复 onPageShow / 重渲染不会再来第二个周期。
    const abilityContext: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    this.abilityContext = abilityContext;
    homeStartupSync.configure({
      isBridgeReady: (): boolean => syncController.isReady(),
      // 与前台 / 网络触发共用同一个「已配置」判据（冷读失败按未配置处理）。
      isConfigured: async (): Promise<boolean> => this.isSyncConfigured(),
      // 唯一周期入口就是单飞协调器；Home 里没有第二处 runConfiguredCycle 调用。
      // mod-sync-silence-phase-b：触发名交给协调器，leader 每次尝试恰好打一行日志。
      runOnce: async (): Promise<void> => {
        await globalRefreshCoordinator.runOnce(undefined, 'cold-launch');
      },
      reportFailure: (reason: string): void => {
        // 唯一失败面：既有状态行（SyncStatusRow）；不弹 toast、不写第二份错误文案。
        syncStatusStore.setFailed(reason);
        this.statusRefreshTick = this.statusRefreshTick + 1;
      }
    });
    homeStartupSync.request();

    // 网络恢复静默触发：订阅默认网络的 transport 变化，2 s debounce 合并突发；
    // 权限 / 后台限制导致订阅不可用时只降级到前台触发，绝不假装已经监听成功。
    this.subscribeNetworkRegain();
  }

  /** 返回首页后通知日程面板重读列表。 */
  onPageShow(): void {
    this.scheduleShowTick = this.scheduleShowTick + 1;
    // 冷启动请求只在进程第一次生效；这里再调也不会多跑一个周期（无定时器 / 无轮询）。
    homeStartupSync.request();
    // 前台恢复（mod-sync-silence-phase-b）：选 Home.onPageShow 而不是 EntryAbility.onForeground——
    // 这里才有已登记的协调器钩子和配置判据。冷启动刚同步完 / 5 分钟内 / 在途 / 未配置均零周期。
    void this.maybeForegroundSync();
  }

  /** 与冷启动 / 网络恢复共用的唯一「已配置」判据；读盘失败按未配置处理（零周期、零状态写入）。 */
  private async isSyncConfigured(): Promise<boolean> {
    const ctx: common.UIAbilityContext | null = this.abilityContext;
    if (ctx === null) {
      return false;
    }
    try {
      const settings: ScheduleSettings = await settingsStore.load(ctx);
      const input: RepoConfigInput = {
        repoUrl: settings.repoUrl,
        token: settings.token,
        authMode: settings.authMode
      };
      // 隐私阻断不等于未配置：照样进周期，由既有门禁决定能不能推。
      return isRepoConfigured(input);
    } catch {
      return false;
    }
  }

  /** 前台恢复的一次静默周期（冷却 / 配置 / 启动幂等全部在这里收敛）。 */
  private async maybeForegroundSync(): Promise<void> {
    const startup = homeStartupSync.snapshot();
    // 冷启动请求还挂着（桥未就绪）：绝不在前台插一脚，等它自己发一次，避免冷启动双同步。
    if (startup.requested && !startup.attempted) {
      return;
    }
    if (!(await this.isSyncConfigured())) {
      return;
    }
    if (globalRefreshCoordinator.isRefreshing()) {
      return;
    }
    const due: boolean = shouldRunForegroundTrigger({
      configured: true,
      inFlight: false,
      nowMs: Date.now(),
      lastAttemptMs: globalRefreshCoordinator.lastAttemptAt()
    });
    if (!due) {
      return;
    }
    // 唯一周期入口：单飞协调器，不由本方法直接调 runConfiguredCycle。
    await globalRefreshCoordinator.runOnce(undefined, 'foreground');
  }

  /**
   * 网络恢复订阅（mod-sync-silence-phase-b）：只关心默认网络的 transport 真正变化。
   * `register()` 需要 ohos.permission.GET_NETWORK_INFO（已声明在 module.json5）；权限被拒 /
   * 系统服务不可用 / 后台被限制时静默降级——前台触发仍在，不留「假装已监听」的假象。
   */
  private subscribeNetworkRegain(): void {
    try {
      const net: connection.NetConnection = connection.createNetConnection();
      net.on('netCapabilitiesChange', (info: connection.NetCapabilityInfo): void => {
        this.onNetTransportChanged(this.transportOf(info));
      });
      net.on('netLost', (_handle: connection.NetHandle): void => {
        // 断网后回到同一种 transport 也算一次真实变化，允许再次触发。
        this.lastTransport = '';
      });
      net.register((error: BusinessError): void => {
        if (error !== undefined && error !== null) {
          // 订阅失败只降级到前台触发，不写状态行、不弹 toast（这不是同步结果）。
          this.netConnection = null;
        }
      });
      this.netConnection = net;
    } catch {
      this.netConnection = null;
    }
  }

  /** transport 标识只取 bearer 类型号，不含地址 / 凭据；空串表示「没有可用网络」。 */
  private transportOf(info: connection.NetCapabilityInfo): string {
    const bearers: connection.NetBearType[] = info.netCap.bearerTypes;
    if (bearers.length === 0) {
      return '';
    }
    return `bearer-${String(bearers[0])}`;
  }

  /** 事件侧：同类型 / 断开 / 在途一律忽略，真正变化才（重新）武装 2 s debounce。 */
  private onNetTransportChanged(transport: string): void {
    const armed: boolean = shouldArmNetworkDebounce({
      // 配置在定时器触发时再冷读一次；这里无法 await，避免把异步读盘塞进网络回调。
      configured: true,
      inFlight: globalRefreshCoordinator.isRefreshing(),
      transport: transport,
      lastTransport: this.lastTransport
    });
    if (!armed) {
      return;
    }
    if (this.netDebounceTimer !== -1) {
      clearTimeout(this.netDebounceTimer);
      this.netDebounceTimer = -1;
    }
    this.netDebounceTimer = setTimeout((): void => {
      this.netDebounceTimer = -1;
      void this.runNetworkCycle(transport);
    }, NETWORK_DEBOUNCE_MS);
  }

  /** 定时器到期：再查一次配置 / 在途 / 同类型，然后经协调器跑唯一一次周期。 */
  private async runNetworkCycle(transport: string): Promise<void> {
    if (transport === this.lastTransport || globalRefreshCoordinator.isRefreshing()) {
      return;
    }
    if (!(await this.isSyncConfigured())) {
      return;
    }
    if (globalRefreshCoordinator.isRefreshing() || transport === this.lastTransport) {
      return;
    }
    this.lastTransport = transport;
    await globalRefreshCoordinator.runOnce(undefined, 'network');
  }

  /** 页面消失：撤定时器 + unregister，避免页面重建后重复订阅造成泄漏。 */
  aboutToDisappear(): void {
    if (this.netDebounceTimer !== -1) {
      clearTimeout(this.netDebounceTimer);
      this.netDebounceTimer = -1;
    }
    if (this.netConnection !== null) {
      try {
        this.netConnection.unregister((_error: BusinessError): void => {});
      } catch {
        // 已注销 / 订阅本就失败：忽略，不留悬挂引用。
      }
      this.netConnection = null;
    }
  }

  /**
   * 隐藏桥就绪：沿用 `pages/Index.ets` 的 proven 顺序——GitBridgeHost 先交出控制器，
   * `syncController.ensureStarted()` 把内核建好，再消费一次性启动请求。
   *
   * 未就绪不是静默跳过：ensureStarted 抛错 / 完成后 isReady() 仍为 false 都写一条 typed
   * 原因到唯一状态行；不弹 toast、不重试、不建第二把闸。
   */
  private async onBridgeReady(controller: webview.WebviewController): Promise<void> {
    try {
      await settingsStore.init(getContext(this) as common.UIAbilityContext);
      await syncController.ensureStarted(controller);
    } catch {
      homeStartupSync.onBridgeFail(BRIDGE_NOT_READY_REASON);
      return;
    }
    if (syncController.isReady()) {
      homeStartupSync.onBridgeReady();
    } else {
      homeStartupSync.onBridgeFail(BRIDGE_NOT_READY_REASON);
    }
  }

  /** 桥加载失败：记住原因供下拉周期给出可读文案，并把启动失败落到状态行。 */
  private onBridgeFail(message: string): void {
    syncController.markBridgeFailed(message);
    homeStartupSync.onBridgeFail(BRIDGE_NOT_READY_REASON);
  }

  /** 首页和列表下拉共用同一个同步周期。 */
  private async onGlobalPull(): Promise<void> {
    // 外壳下拉的触发名交给协调器；日程面板自己的下拉仍用 Phase A 的 runCycle 内日志，
    // 两条路径各自恰好一行，不重复定义（S5 守卫钉住面板那一行）。
    await globalRefreshCoordinator.runOnce(undefined, 'pull');
  }

  private dismissScope: () => boolean = (): boolean => false;

  onBackPress(): boolean
  {

    return this.dismissScope();
  }

  build()
  {
    Refresh({ refreshing: $$this.globalRefreshing })
    {
      Stack({ alignContent: Alignment.TopStart })
      {
        SchedulePane({
          bindBack: (handler: () => boolean): void =>
          {
            this.dismissScope = handler;
          },
          showTick: this.scheduleShowTick,
          globalRefreshTick: this.scheduleRefreshTick,
          statusRefreshTick: this.statusRefreshTick
        })
        GitBridgeHost({
          onReady: (controller: webview.WebviewController) =>
          {
            this.onBridgeReady(controller);
          },
          onFail: (message: string) =>
          {
            this.onBridgeFail(message);
          }
        })
          .width(BRIDGE_HOST_SIZE)
          .height(BRIDGE_HOST_SIZE)
          .opacity(0)
          .position({ x: 0, y: 0 })
          .hitTestBehavior(HitTestMode.None)
      }
      .width('100%')
      .height('100%')
    }
    .onRefreshing(() =>
    {
      this.globalRefreshing = true;
      this.onGlobalPull()
        .then(() =>
        {
          this.globalRefreshing = false;
        })
        .catch(() =>
        {
          this.globalRefreshing = false;
        });
    })
  }
}
