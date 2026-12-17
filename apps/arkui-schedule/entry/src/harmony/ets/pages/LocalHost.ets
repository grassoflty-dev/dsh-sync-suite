/**
 * 内嵌本地宿主页（HarmonyOS 覆盖层专用，b64 P1a / P1c）：后台准备进程内 Node 宿主后用 ArkWeb 承载其 Web UI。
 *
 * ## 为什么这样改（真机白色等待屏，b64 P1c）
 * 旧实现在 `aboutToAppear` 里同步 `launch()`，并且**一开始就把 `Web` 挂在树上**（src = 白色
 * `boot.html`）；宿主一公告 URL 就把 overlay 撤掉（`showOverlay = false`），可那时 Web UI 连首帧
 * 都还没画。真机实测宿主侧冷路径 8.776 s（解包 5.764 s + 引导 3.011 s），这段时间里用户看到的是
 * 一张**纯白 Web 面**而不是进度；Web 画慢了/画挂了没有任何看门狗，于是「慢」和「死」长得一模一样；
 * 第二次进入（宿主已在跑）直接 loadUrl、连 overlay 都没有，Web 一次没画出来就是永久白屏。
 *
 * 现在的三条硬约束：
 * 1. **没有 URL 不挂 Web**：宿主就绪（`embeddedPrepare.ready`）之前，页面只渲染进度态；
 * 2. **首帧之前不撤 overlay**：只有 ArkWeb 报 `onPageEnd`（主文档加载完成）才撤；
 *    撤 overlay 与「URL 到达」彻底解耦（旧代码正是把这两件事绑在一起）；
 * 3. **没有无限等待**：准备服务的看门狗（解包 90 s / 引导 60 s / 首帧 30 s）一定落到 typed 失败态，
 *    失败态永远有正文 + 可执行出口（`重试` 仅对可重试的动作出现，`返回` 恒有）。
 *
 * ## 保留的宿主围栏（逐字保留，不得改动）
 * 页面来源是本地 HTTP（`http://127.0.0.1:<port>/`，随机端口 + 一次性 token，token 只在进程内从
 * 服务快照流到 `loadUrl`，永不落日志）；`RenderMode.SYNC_RENDER` 与关自动填充都是探针在真机上踩过的
 * 黑屏规避（HAD-W32）；导航围栏只放行 `127.0.0.1:` / `about:blank` / `data:`，外链交系统浏览器。
 *
 * ## 与探针的本机化差异（三处，如实声明）
 * 1. 本页是被云端 / dots 面板**推出来的页面**，不是应用入口页：启动失败没有「终止应用」出口，
 *    只给「返回」回 Home（以及说明进程内运行时不可重启——那是重启整个应用的事，不在这里代劳）；
 * 2. 系统返回：探针入口页恒消费（return true，应用永不因返回键退出）。本页若同样恒消费，
 *    用户将无法返回键离开本地宿主，故这里转发 seam（`__dshSystemBack`，关抽屉/弹窗用）后**放行**
 *    （return false）回上一页。Web UI 内部返回栈与页面返回共用一个按键，是本机化取舍。
 * 3. 路由参数 `preset`（云端面板传 `chat`、dots 面板传 `dots`）只记录为启动意图：
 *    rc.3 Web UI 没有按 preset/会话的 URL 路由（已核 dist：无 preset 查询参数、无 pushState 路由，
 *    路由全在内存态），故宿主界面一律从会话总览开场；preset 深链待上游路由能力再接。
 *
 * 本页不直连任何同步仓库：内嵌插件的周期保持未配置（GitBridgeHost 仍是唯一写入者，见评估 §2/§5）。
 */
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { router } from '@kit.ArkUI';
import {
  ELAPSED_HINT_SECONDS,
  EmbeddedPrepare,
  PrepareRetry,
  PrepareSnapshot,
  PrepareState
} from '../services/embeddedPrepare';
import { redactSecrets } from '../model/syncError';
import { FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';

const DOMAIN: number = 0x0000;
const TAG: string = 'EmbeddedHost';

/** 转圈直径（vp）：借用标题字号，不引入新尺寸令牌（与 components/state/LoadingState 同口径）。 */
const SPINNER_SIZE: number = FONT.title;
/** 诊断文本区高度（vp）：node.log 尾巴 / 启动失败明细，可滚动可复制。 */
const DETAIL_HEIGHT: number = 260;
/** 等待秒数的刷新步长（毫秒）：只在 overlay 可见时跑。 */
const TICK_MS: number = 1000;

@Entry
@Component
struct LocalHost {
  private controller: webview.WebviewController = new webview.WebviewController();
  private prepare: EmbeddedPrepare = EmbeddedPrepare.get();
  /** 订阅句柄（`aboutToDisappear` 必须退订，避免持有已销毁页面）。 */
  private listener: ((s: PrepareSnapshot) => void) | null = null;
  private attached: boolean = false;
  private historyCleared: boolean = false;
  private pendingUrl: string = '';
  /** 主文档失败过：异常页的 `onPageEnd` 不得当成「界面已就绪」。 */
  private documentFailed: boolean = false;
  /** 等待秒数刷新定时器（-1 = 未跑）。 */
  private tickerId: number = -1;
  /** 启动意图（路由参数 preset）：只记意图，Web UI 无 preset 路由（见文件头），不据此拼 URL。 */
  private launchPreset: string = '';

  // ---- 渲染态：全部来自 embeddedPrepare 的同一帧快照（本页不自己猜阶段） ----
  @State prepState: string = PrepareState.IDLE;
  @State prepMessage: string = '';
  @State phaseText: string = '';
  @State reason: string = '';
  @State guidance: string = '';
  @State detail: string = '';
  @State retryKind: string = PrepareRetry.NONE;
  @State webPending: boolean = true;
  @State elapsedSeconds: number = 0;
  /** 宿主 URL 到手才置 true —— 这是「不许提前挂 Web」的唯一开关。 */
  @State webMounted: boolean = false;

  aboutToAppear(): void {
    const params = router.getParams() as Record<string, string> | undefined;
    this.launchPreset = params?.preset ?? '';
    if (this.launchPreset !== '') {
      hilog.info(DOMAIN, TAG, '本地宿主启动意图 preset=%{public}s（Web UI 从会话总览打开，无 preset 路由）', this.launchPreset);
    }
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    const listener: (snapshot: PrepareSnapshot) => void = (snapshot: PrepareSnapshot): void => {
      this.applySnapshot(snapshot);
    };
    this.listener = listener;
    // 订阅时立刻回调一帧：重入（宿主已在跑）时这一帧就带着 URL，页面直接挂 Web。
    this.prepare.subscribe(listener);
    // 幂等：已在准备/已就绪只重放快照；`node::Start` 之后的失败不会被这里悄悄重跑。
    this.prepare.kick(context);
    this.applySnapshot(this.prepare.snapshot());
    this.syncTicker();
  }

  aboutToDisappear(): void {
    this.stopTicker();
    const listener = this.listener;
    if (listener !== null) {
      this.prepare.unsubscribe(listener);
      this.listener = null;
    }
  }

  /** 一帧快照 → 页面状态（含「何时允许挂 Web」「何时允许撤 overlay」两条判据的输入）。 */
  private applySnapshot(snapshot: PrepareSnapshot): void {
    this.prepState = snapshot.state;
    this.prepMessage = snapshot.message;
    this.phaseText = snapshot.phaseText;
    // 失败面板会原样渲染 reason / detail：宿主与公告的错误尾巴可能带一次性 token、用户路径
    // 与 ready.json 诊断，进用户可见状态字段前必须过唯一脱敏点（SRC-04 清单钉住）。
    this.reason = redactSecrets(snapshot.reason);
    this.guidance = snapshot.guidance;
    this.detail = redactSecrets(snapshot.detail);
    this.retryKind = snapshot.retry;
    this.webPending = snapshot.webPending;
    this.elapsedSeconds = Math.floor(snapshot.elapsedMs / 1000);
    if (snapshot.hasUrl) {
      this.mountWeb(this.prepare.hostUrl());
    }
    this.syncTicker();
  }

  /** 宿主就绪后挂 Web（幂等）：`src` 直接是宿主 URL，组件一上树就开始加载。 */
  private mountWeb(url: string): void {
    if (this.webMounted || url === '') {
      return;
    }
    this.pendingUrl = url;
    this.webMounted = true;
  }

  /**
   * 重新加载界面（失败态「重试」且宿主仍在运行时）：重新 loadUrl 并重新武装首帧看门狗。
   * 首次挂载不经过这里——`src` 已经是宿主 URL，`onControllerAttached` 只负责进入 web 阶段。
   */
  private reloadWeb(): void {
    if (!this.attached || this.pendingUrl === '') {
      return;
    }
    this.documentFailed = false;
    this.historyCleared = false;
    try {
      this.controller.loadUrl(this.pendingUrl);
      // loadUrl 返回只代表「请求已发出」：进入 web 阶段并（重新）武装 30 s 首帧看门狗。
      this.prepare.beginWebLoad();
    } catch (error) {
      const message: string = error instanceof Error ? error.message : String(error);
      // 异常原文可能回显带一次性 token 的宿主 URL：交给失败面板前先过唯一脱敏点（也不入日志）。
      this.prepare.reportWebFailed(`界面打不开（loadUrl 失败：${redactSecrets(message)}）`);
    }
  }

  /**
   * overlay 何时可见：**只有**「主文档已加载完成」才隐藏。
   * 旧实现是「URL 一到就隐藏」，那正是白屏的根因（Web 还没画，overlay 先撤）。
   */
  private overlayVisible(): boolean {
    if (this.prepState === PrepareState.FAILED) {
      return true;
    }
    if (this.prepState !== PrepareState.READY) {
      return true;
    }
    return this.webPending;
  }

  private startTicker(): void {
    if (this.tickerId !== -1) {
      return;
    }
    this.tickerId = setInterval((): void => {
      this.elapsedSeconds = Math.floor(this.prepare.snapshot().elapsedMs / 1000);
      if (!this.overlayVisible()) {
        this.stopTicker();
      }
    }, TICK_MS);
  }

  private stopTicker(): void {
    if (this.tickerId === -1) {
      return;
    }
    clearInterval(this.tickerId);
    this.tickerId = -1;
  }

  private syncTicker(): void {
    if (this.overlayVisible()) {
      this.startTicker();
    } else {
      this.stopTicker();
    }
  }

  /** 等待超过阈值才追加秒数：短等待不必吓人，长时间则必须给出「还在动」的事实。 */
  private showElapsed(): boolean {
    return this.overlayVisible() && this.elapsedSeconds > ELAPSED_HINT_SECONDS;
  }

  /** 失败态「重试」：动作由 prepare 决定（页面不自己推断能不能重试）。 */
  private onRetry(): void {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    const kind: PrepareRetry = this.prepare.retry(context);
    if (kind === PrepareRetry.RELOAD_WEB) {
      this.reloadWeb();
    }
  }

  private openExternal(url: string): void {
    if (!url.startsWith('https://')) {
      return;
    }
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    context.openLink(url).catch((error: BusinessError): void => {
      hilog.warn(DOMAIN, TAG, '外部打开失败：%{public}s', error.message);
    });
  }

  private backToShell(): void {
    router.back();
  }

  /**
   * 把系统返回转发给 Web UI seam（`window.__dshSystemBack`，由 `@dsh-ohos/back` 注入）。
   * seam 未就绪/页面未加载时静默降级（只记日志），随后放行页面返回（见文件头差异 2）。
   */
  private dispatchSystemBack(): void {
    try {
      this.controller.runJavaScript('(window.__dshSystemBack ? window.__dshSystemBack() : false)')
        .then((result: string): void => {
          hilog.info(DOMAIN, TAG, 'systemBack seam result: %{public}s', result);
        })
        .catch((error: BusinessError): void => {
          hilog.warn(DOMAIN, TAG, 'systemBack runJavaScript failed: %{public}s', error.message);
        });
    } catch (error) {
      const message: string = error instanceof Error ? error.message : String(error);
      hilog.warn(DOMAIN, TAG, 'systemBack dispatch error: %{public}s', message);
    }
  }

  /** 放行系统返回回 Home（本页是被推出页，必须可离开；探针入口页恒消费，差异见文件头差异 2）。 */
  onBackPress(): boolean {
    this.dispatchSystemBack();
    return false;
  }

  // ------------------------------------------------------------------ 渲染

  /** 进度态：标题 + 一句诚实文案 + 当前阶段 + （>5 s 时）已等待秒数 + 返回出口。 */
  @Builder
  ProgressPane() {
    Column({ space: SPACING.md }) {
      LoadingProgress()
        .width(SPINNER_SIZE)
        .height(SPINNER_SIZE)
        .color($r('app.color.brand'))
      Text('本机 DSH')
        .fontSize(FONT.title)
        .lineHeight(LINE_HEIGHT.title)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      Text(this.prepMessage)
        .fontSize(FONT.body)
        .lineHeight(LINE_HEIGHT.body)
        .fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)
        .width('86%')
      if (this.phaseText !== '') {
        Text(this.phaseText)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
      }
      if (this.showElapsed()) {
        Text(`仍在准备…（已等待 ${this.elapsedSeconds} 秒）`)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
      }
      Button('返回')
        .height(TOUCH_MIN)
        .fontSize(FONT.body)
        .backgroundColor($r('app.color.control_fill'))
        .fontColor($r('app.color.text_primary'))
        .borderRadius(RADIUS.sm)
        .padding({ left: SPACING.lg, right: SPACING.lg })
        .onClick((): void => {
          this.backToShell();
        })
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Center)
    .justifyContent(FlexAlign.Center)
    .padding({ left: SPACING.lg, right: SPACING.lg })
    .backgroundColor($r('app.color.canvas'))
  }

  /** 失败态：typed 原因（必有正文）+ 诊断明细 + 可重试动作 + 返回。 */
  @Builder
  FailurePane() {
    Column({ space: SPACING.md }) {
      Text('本机 DSH')
        .fontSize(FONT.title)
        .lineHeight(LINE_HEIGHT.title)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      Text(this.reason)
        .fontSize(FONT.body)
        .lineHeight(LINE_HEIGHT.body)
        .fontColor($r('app.color.danger'))
        .textAlign(TextAlign.Center)
        .width('86%')
      if (this.guidance !== '') {
        Text(this.guidance)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
          .width('86%')
      }
      if (this.detail !== '') {
        Scroll() {
          Text(this.detail)
            .fontSize(FONT.caption)
            .fontFamily('monospace')
            .width('100%')
            .copyOption(CopyOptions.LocalDevice)
        }
        .width('86%')
        .height(DETAIL_HEIGHT)
        .borderRadius(RADIUS.sm)
        .backgroundColor($r('app.color.control_fill'))
        .padding(SPACING.md)
      }
      if (this.retryKind !== PrepareRetry.NONE) {
        Button('重试')
          .height(TOUCH_MIN)
          .fontSize(FONT.body)
          .backgroundColor($r('app.color.brand'))
          .fontColor($r('app.color.text_inverse'))
          .borderRadius(RADIUS.sm)
          .padding({ left: SPACING.lg, right: SPACING.lg })
          .onClick((): void => {
            this.onRetry();
          })
      }
      Button('返回')
        .height(TOUCH_MIN)
        .fontSize(FONT.body)
        .backgroundColor($r('app.color.control_fill'))
        .fontColor($r('app.color.text_primary'))
        .borderRadius(RADIUS.sm)
        .padding({ left: SPACING.lg, right: SPACING.lg })
        .onClick((): void => {
          this.backToShell();
        })
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Center)
    .justifyContent(FlexAlign.Center)
    .padding({ left: SPACING.lg, right: SPACING.lg })
    .backgroundColor($r('app.color.canvas'))
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // **只有宿主 URL 到手才挂 Web**（b64 P1c）：没有 URL 时这里根本不存在 Web 节点，
      // 也就不存在「白面 + 无 overlay」的组合。src 直接是宿主 URL，因此 onPageEnd 一定是真页面的首帧
      // （不再有 boot.html 抢先 onPageEnd 把 overlay 骗走的风险）。
      //
      // RenderMode.SYNC_RENDER：ASYNC_RENDER 下 Web 是独立图形 surface 节点，真机上系统输入法
      // 窗口出现/关闭后该 surface 会脱离合成树（截图整片黑、DOM 仍正常），SYNC_RENDER 把内容
      // 作为画布节点与系统组件一起合成，规避该缺陷（探针实测，不得改动）。
      if (this.webMounted) {
        Web({ src: this.pendingUrl, controller: this.controller, renderMode: RenderMode.SYNC_RENDER })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .databaseAccess(true)
          .fileAccess(false)
          // 自动填充会拉起系统 AutoFillAbility 窗口，真机上会让 Web 表面变黑（探针实测）。
          // 关闭后输入框仍可正常键入。
          .enableAutoFill(false)
          // 导航围栏：只放行本机服务；外链交给系统。
          .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
            const url: string = event.data.getRequestUrl();
            if (url === 'about:blank' || url.startsWith('http://127.0.0.1:') || url.startsWith('data:')) {
              return false;
            }
            this.openExternal(url);
            return true;
          })
          .onErrorReceive((event: OnErrorReceiveEvent): void => {
            // 只有**主文档**失败才算「页面打不开」。子资源失败由 Web UI 前端自己处理。
            const url: string = event.request.getRequestUrl();
            const info: string = event.error.getErrorInfo();
            if (!event.request.isMainFrame()) {
              // 子资源 URL 带一次性 token：日志只记类型（扩展名白名单），绝不记 url/host/path/query。
              let pathOnly: string = url;
              const queryAt: number = pathOnly.indexOf('?');
              if (queryAt >= 0) {
                pathOnly = pathOnly.slice(0, queryAt);
              }
              const fragAt: number = pathOnly.indexOf('#');
              if (fragAt >= 0) {
                pathOnly = pathOnly.slice(0, fragAt);
              }
              const dotAt: number = pathOnly.lastIndexOf('.');
              const ext: string = dotAt >= 0 ? pathOnly.slice(dotAt + 1).toLowerCase() : '';
              let kind: string = 'unknown';
              if (ext === 'js' || ext === 'css' || ext === 'json' || ext === 'png' || ext === 'jpg' ||
                ext === 'jpeg' || ext === 'gif' || ext === 'svg' || ext === 'webp' || ext === 'ico' ||
                ext === 'woff' || ext === 'woff2' || ext === 'ttf' || ext === 'html' || ext === 'wasm') {
                kind = ext;
              }
              console.warn(`[EmbeddedHost] 子资源加载失败（不影响页面，类型=${kind}）`);
              return;
            }
            // 主文档失败：typed 失败态（有正文、有重试），不留白面。
            this.documentFailed = true;
            // getErrorInfo() 可能带 URL / 用户路径：进失败面板前过唯一脱敏点（token 不得进界面）。
            this.prepare.reportWebFailed(`页面加载失败：${redactSecrets(info)}`);
          })
          .onControllerAttached((): void => {
            this.attached = true;
            // `src` 已经是宿主 URL：组件挂上即开始加载，这里只负责进入 web 阶段并武装首帧看门狗。
            this.prepare.beginWebLoad();
          })
          .onPageEnd((): void => {
            // 主文档加载完成 = Web UI 首帧到了：**只有这一刻**才允许撤 overlay。
            if (this.documentFailed) {
              return;
            }
            // 只清一次：清掉启动历史，不打断 Web UI 自己的回退栈。
            if (!this.historyCleared) {
              try {
                this.controller.clearHistory();
                this.historyCleared = true;
              } catch (error) {
                // 页面尚未形成历史时忽略；不影响功能。
              }
            }
            this.prepare.reportWebLoaded();
          })
      }

      // overlay 与 Web 解耦：只要还没「主文档加载完成」就一直盖着（进度或失败），绝不留白。
      if (this.overlayVisible()) {
        if (this.prepState === PrepareState.FAILED) {
          this.FailurePane()
        } else {
          this.ProgressPane()
        }
      }
    }
    .width('100%')
    .height('100%')
  }
}
