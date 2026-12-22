/**
 * 设置子页：同步仓库（mod-settings-sync-page）。
 *
 * 本页是**真页面**，不再是复用到实现宿主的薄壳：自带 `PageLayout`、一层 flex、
 * 自己的 `Scroll` 与唯一主操作「保存」；仓库地址 + 访问令牌的正文由
 * `components/settings/SyncSection.ets` 承接（presentational body，逐字复用）。
 *
 * - 保存只写本页拥有的同步字段（repoUrl / token 与静默派生的 authMode / gitUsername /
 *   gitPlatform），是 `settingsStore.save()` 的 patch —— 其它设置键保持原值，互不覆盖；
 * - 校验仍走 `checkSettingsFields`，与拆分前逐字一致（仓库地址可空、token 留空沿用已存值）；
 * - 诚实状态行：`已同步·HH:MM` / `同步中…` / `失败：原因`，只读、不可点；
 * - mod-sync-silence-phase-b：手动同步出口「查看状态 / 测试连接 / 重试」已全部删除；
 *   同步由冷启动 / 保存 / 下拉 / 前台恢复 / 网络恢复五个事件静默触发，对应能力方法留在代码里供排障。
 *
 * 凭据 hygiene：token 只走 HTTPS Basic 头，不打印、不写日志、不进 Git 载荷。
 */
import { promptAction, router } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { toastMsFor } from '../common/copy';
import {
  DIVIDER,
  SPACING,
  TOUCH_MIN
} from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { normalizeDeviceId, settingsStore } from '../services/settingsStore';
import type { ScheduleSettings, SettingsPatch } from '../services/settingsStore';
import { describeError } from '../services/scheduleStore';
import { GitSyncService } from '../services/GitSyncService';
import type { GitSyncConfig, GitSyncResult } from '../services/GitSyncService';
import { validateRepoUrl } from '../model/repoUrl';
import type { RepoUrlCheck } from '../model/repoUrl';
import { describeRepoProbe, repoProbeUrl } from '../model/repoUrl';
// mod-repo-privacy-gate：保存 / 测试连接都要做权威 provider API 私有校验（硬阻断）。
import { repoVisibilityChecker } from '../services/repoVisibilityChecker';
import { repoTargetFromUrl } from '../model/repoVisibilityClient';
import type { RepoVisibilityTarget } from '../model/repoVisibilityClient';
import { E_REPO_HOST_UNSUPPORTED, decisionForRepoCode } from '../model/repoVisibility';
import type { RepoVisibilityDecision } from '../model/repoVisibility';
import {
  AUTH_HTTPS,
  FIELD_REPO_URL,
  FIELD_TOKEN,
  checkSettingsFields,
  describeFirstIssue,
  describeIssues,
  effectiveToken,
  normalizeAuthMode,
  normalizePlatform
} from '../model/settingsForm';
import type { SettingsFieldIssue } from '../model/settingsForm';
import { DEFAULT_BRANCH, normalizeSyncAction } from '../model/syncError';
import { CUSTOM_PROVIDER_ID } from '../model/aiProvider';
import {
  GITEE_PLATFORM,
  PLATFORM_GITHUB,
  SSH_UNSUPPORTED_SHORT,
  describeAuthModeBlocker,
  httpsUsernameFor,
  isSshAuthMode,
  resolveGitUsername,
  resolvePlatformSelection
} from '../model/gitAuth';
import type { PlatformResolution } from '../model/gitAuth';
import { gitExtrasStore } from '../services/syncController';
// mod-status-honesty-regression：状态文案只由唯一渲染器给出，事实只来自 syncStatusStore。
import { syncStatusStore } from '../services/syncStatusStore';
import { syncStatusLineOf } from '../model/syncStatusLine';
import { repoConfigStateOf } from '../model/repoConfigured';
import { isRepoBlockedStatus } from '../model/homeGlobalRefresh';
import type { GitSyncExtras } from '../services/syncController';
import { PageLayout } from '../components/PageLayout';
import { SyncSection } from '../components/settings/SyncSection';
import { FieldLabel as FieldLabelBit, HintLine as HintLineBit } from '../components/settings/SettingsBits';

/** 仓库探测超时（毫秒）：只判断域名可达，不需要长超时。 */
const PROBE_TIMEOUT_MS: number = 10000;

/**
 * Wave C：本页用户可见状态只有 `honestStatus()` 一个来源（三态 + 启动中性面）。
 * `syncRowSummary` 只属于设置根页摘要，禁止在本页调用——保存不是一次同步，绝不写成功时刻。
 */

@Entry
@Component
struct SettingsSync {
  // ------------------------------------------------------------------ 主表单（本页唯一可编辑的两个字段）
  @State repoUrl: string = '';
  @State token: string = '';
  @State repoUrlError: string = '';
  @State tokenError: string = '';

  // ------------------------------------------------------------------ 静默派生（无输入控件）
  @State gitPlatform: string = PLATFORM_GITHUB;
  @State authMode: string = AUTH_HTTPS;
  @State gitUsername: string = '';
  @State platformTouched: boolean = false;
  @State deviceId: string = 'phone-a';
  @State author: string = '我';

  /** 已保存的 token：输入框留空时沿用（与拆分前同一语义）。 */
  private savedToken: string = '';

  // 只用于校验：这些字段的编辑在各自的子页，本页读取原值只为 `checkSettingsFields` 形状不变。
  @State aiProviderId: string = '';
  @State aiModel: string = '';
  @State aiBaseURL: string = '';

  // ------------------------------------------------------------------ 诚实状态行 / 失败出口
  @State lastSyncAt: string = '';
  @State lastSyncError: string = '';
  @State lastSyncAction: string = '';
  // 用户可见状态行由 honestStatus() 单一来源生成并直接传给 SyncSection；
  // 不再持有 syncMessage @State —— 保存 / 加载 / Web 就绪等事件都不许伪造同步结果。
  @State syncBusy: boolean = false;
  @State webReady: boolean = false;
  @State statusLine: string = '';
  @State ready: boolean = false;
  @State saveHint: string = '';
  @State issuesSummary: string = '';
  @State firstIssueText: string = '';
  @State connectionText: string = '';
  @State connectionBusy: boolean = false;
  /** 唯一「更多」弹层的开关（空串 = 关闭）。 */
  @State panel: string = '';

  private disposed: boolean = false;
  private gitController: webview.WebviewController = new webview.WebviewController();
  private sync: GitSyncService = new GitSyncService(this.gitController);
  private lastStatusResult: GitSyncResult | null = null;
  private pageScroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.bootstrap();
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.webReady = false;
  }

  /** 读盘一次，铺到表单与状态行；读失败留确定文案，不编造同步状态。 */
  private async bootstrap(): Promise<void> {
    const context = getContext(this) as common.UIAbilityContext;
    try {
      await settingsStore.init(context);
      const settings: ScheduleSettings = await settingsStore.load();
      if (this.disposed) {
        return;
      }
      this.applySettings(settings);
      const extras: GitSyncExtras = await gitExtrasStore.load(context);
      if (this.disposed) {
        return;
      }
      this.applyExtras(extras);
      GitSyncService.setFilesDir(context.filesDir);
      this.ready = true;
      this.ensureUsernameResolved();
      this.configure();
      this.refreshStatus(true);
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.ready = false;
      this.saveHint = `初始化失败：${describeError(error)}`;
    }
  }

  /** 把存储里的值铺到本页（读取与保存后共用）。 */
  private applySettings(settings: ScheduleSettings): void {
    this.deviceId = settings.deviceId;
    this.author = settings.author.trim().length > 0 ? settings.author : '我';
    this.repoUrl = settings.repoUrl;
    this.token = settings.token;
    this.savedToken = settings.token;
    this.gitUsername = settings.gitUsername;
    this.gitPlatform = normalizePlatform(settings.gitPlatform);
    this.authMode = normalizeAuthMode(settings.authMode);
    this.aiProviderId = settings.aiProviderId;
    this.aiModel = settings.aiModel;
    this.aiBaseURL = settings.aiBaseURL;
    this.lastSyncAt = settings.lastSyncAt;
    this.lastSyncError = settings.lastSyncError;
    this.lastSyncAction = normalizeSyncAction(settings.lastSyncAction);
  }

  /** 平台扩展设置（分支恒为 main）；旧 platformTouched 锁定标记一律退役、按地址重新推断。 */
  private applyExtras(extras: GitSyncExtras): void {
    this.platformTouched = false;
    if (extras.platform.length > 0) {
      this.gitPlatform = extras.platform;
    }
  }

  /** HTTPS 用户名按仓库地址静默推断；推不出来也不打断用户，失败由状态行给原因。 */
  private ensureUsernameResolved(): void {
    if (this.gitUsername.trim().length > 0) {
      return;
    }
    const inferred: string = httpsUsernameFor(this.gitPlatform, this.repoUrl, '');
    if (inferred.length > 0) {
      this.gitUsername = inferred;
    }
  }

  /** 把本页配置推给同步内核（每个操作前都推一次，避免用旧配置）。 */
  private configure(): void {
    const config: GitSyncConfig = {
      repoUrl: this.repoUrl.trim(),
      branch: DEFAULT_BRANCH,
      deviceId: normalizeDeviceId(this.deviceId),
      token: this.token.trim(),
      authorName: this.author.trim().length > 0 ? this.author.trim() : normalizeDeviceId(this.deviceId),
      authorEmail: `${normalizeDeviceId(this.deviceId)}@schedule.local`,
      platform: this.gitPlatform,
      gitUsername: this.gitUsername.trim(),
      authMode: this.authMode
    };
    this.sync.configure(config);
  }

  // ------------------------------------------------------------------ 保存（本页唯一主操作）

  /** 把校验问题摊到本页两个可见字段；无可见落点的问题不计入横幅（不造幽灵报错）。 */
  private applyIssues(issues: SettingsFieldIssue[]): void {
    this.repoUrlError = '';
    this.tokenError = '';
    const applied: SettingsFieldIssue[] = [];
    for (const issue of issues) {
      if (issue.field === FIELD_REPO_URL) {
        this.repoUrlError = issue.message;
      } else if (issue.field === FIELD_TOKEN) {
        this.tokenError = issue.message;
      } else {
        // 设备标识 / 作者名 / AI 接口地址不在本页编辑，由各自页面负责显示红字。
        continue;
      }
      applied.push(issue);
    }
    this.issuesSummary = describeIssues(applied.length > 0 || issues.length === 0 ? applied : issues);
    this.firstIssueText = applied.length > 0 && applied.length === issues.length
      ? describeFirstIssue(applied)
      : '';
  }

  /** 保存：整表校验（与拆分前同一入口），通过后只写本页拥有的同步字段。 */
  private async saveSettings(): Promise<void> {
    const repoEmpty: boolean = this.repoUrl.trim().length === 0;
    const repoCheck: RepoUrlCheck = validateRepoUrl(this.repoUrl);
    const platformResolution: PlatformResolution = resolvePlatformSelection(
      this.repoUrl,
      this.gitPlatform,
      this.platformTouched
    );
    const platform: string = platformResolution.platform;
    const silentAuthor: string = this.author.trim().length > 0 ? this.author.trim() : '我';
    const issues: SettingsFieldIssue[] = checkSettingsFields(
      {
        deviceId: normalizeDeviceId(this.deviceId),
        author: silentAuthor,
        repoUrl: this.repoUrl,
        token: this.token,
        authMode: this.authMode,
        savedToken: this.savedToken,
        customProvider: this.aiProviderId === CUSTOM_PROVIDER_ID,
        aiModel: this.aiModel,
        aiBaseURL: this.aiBaseURL
      },
      repoCheck
    );
    this.ensureUsernameResolved();
    this.applyIssues(issues);
    if (this.issuesSummary.length > 0) {
      this.saveHint = this.issuesSummary;
      this.pageScroller.scrollEdge(Edge.Top);
      return;
    }
    // mod-repo-privacy-gate（调用点 1/3）：只要填了仓库地址就必须实时确认私有。
    // 硬阻断：不落盘、不标记已配置；**不清空** repoUrl 输入框，用户改完仓库可一点重试。
    if (!repoEmpty) {
      const targetFromForm: RepoVisibilityTarget | null = repoTargetFromUrl(repoCheck.url);
      if (targetFromForm === null) {
        this.saveHint = decisionForRepoCode(E_REPO_HOST_UNSUPPORTED).message;
        return;
      }
      const tokenForGate: string = effectiveToken(this.token, this.savedToken);
      this.saveHint = '正在校验仓库可见性…';
      const verdict: RepoVisibilityDecision = await repoVisibilityChecker.checkNow(targetFromForm, tokenForGate);
      if (this.disposed) {
        return;
      }
      if (!verdict.ok) {
        this.saveHint = verdict.message;
        this.pageScroller.scrollEdge(Edge.Top);
        return;
      }
    }
    const context = getContext(this) as common.UIAbilityContext;
    try {
      const patch: SettingsPatch = {
        repoUrl: repoEmpty ? '' : repoCheck.url,
        token: effectiveToken(this.token, this.savedToken),
        authMode: this.authMode,
        gitPlatform: platform === GITEE_PLATFORM ? GITEE_PLATFORM : PLATFORM_GITHUB,
        gitUsername: this.gitUsername.trim()
      };
      await settingsStore.save(patch, context);
      if (this.disposed) {
        return;
      }
      await gitExtrasStore.save(
        { branch: DEFAULT_BRANCH, platform: platform, platformTouched: this.platformTouched },
        context
      );
      if (this.disposed) {
        return;
      }
      this.issuesSummary = '';
      this.firstIssueText = '';
      // 保存只写配置，不是一次同步：lastSyncAt / lastSyncError 一律不碰，
      // honestStatus() 因此保持不变，绝不出现「保存即已同步」的假成功。
      let hint: string = '';
      if (repoEmpty) {
        hint = '仅在本机记录。需要同步时请填写仓库地址。';
      } else if (isSshAuthMode(this.authMode)) {
        hint = `${SSH_UNSUPPORTED_SHORT}，请点「改用 HTTPS 令牌」后再同步`;
      }
      this.saveHint = hint;
      promptAction.showToast({ message: '设置已保存', duration: toastMsFor(false) });
      this.configure();
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.saveHint = `保存失败：${describeError(error)}`;
    }
  }

  /** 当前认证方式的阻塞原因（空串 = 可同步）。 */
  private authBlocker(): string {
    return describeAuthModeBlocker(this.authMode);
  }

  /** SSH 警告行的显式出口：只切本地状态 + toast，落盘仍由「保存」完成。 */
  private switchToHttpsToken(): void {
    this.authMode = AUTH_HTTPS;
    // 只改认证方式，不动任何同步状态；诚实状态行由页内唯一来源现算，不写也不清。
    promptAction.showToast({ message: '已切换为 HTTPS + 令牌，保存后生效' });
  }

  // ------------------------------------------------------------------ 测试连接

  /** Git 探测用的 Basic 头：token 只在这里出现，不打印、不落盘。 */
  private basicAuthHeader(): string {
    const encoder: util.TextEncoder = new util.TextEncoder();
    const helper: util.Base64Helper = new util.Base64Helper();
    const username: string = resolveGitUsername(this.gitPlatform, this.gitUsername);
    return helper.encodeToStringSync(encoder.encodeInto(`${username}:${this.token.trim()}`));
  }

  private async probeRepo(url: string): Promise<number> {
    const request = http.createHttp();
    const headers: Record<string, string> = { 'User-Agent': 'arkui-schedule' };
    if (this.token.trim().length > 0) {
      headers['Authorization'] = `Basic ${this.basicAuthHeader()}`;
    }
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      header: headers,
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: PROBE_TIMEOUT_MS,
      readTimeout: PROBE_TIMEOUT_MS
    };
    try {
      const response: http.HttpResponse = await request.request(url, options);
      return response.responseCode;
    } finally {
      try {
        request.destroy();
      } catch (error) {
        // 已销毁 / 未开始：忽略
      }
    }
  }

  /** 「测试连接」：校验地址 → 真实 Git smart-HTTP 探测 → 中文结果。 */
  private async testConnection(): Promise<void> {
    if (this.connectionBusy) {
      return;
    }
    const repoCheck: RepoUrlCheck = validateRepoUrl(this.repoUrl);
    this.repoUrlError = repoCheck.ok ? '' : repoCheck.error;
    if (!repoCheck.ok) {
      this.connectionText = `❌ 无法测试：${repoCheck.error}`;
      return;
    }
    if (repoCheck.scheme === 'ssh' || repoCheck.scheme === 'scp') {
      this.connectionText = `ℹ️ ${SSH_UNSUPPORTED_SHORT}：请改成 https:// 地址再测`;
      return;
    }
    // mod-repo-privacy-gate（调用点 2/3）：测试连接同样是权威 API 硬阻断。
    // 公开 / 无法校验的仓库绝不进入 Git 探测，更不会给出任何成功假象。
    const gateTarget: RepoVisibilityTarget | null = repoTargetFromUrl(repoCheck.url);
    if (gateTarget === null) {
      this.connectionText = decisionForRepoCode(E_REPO_HOST_UNSUPPORTED).message;
      return;
    }
    const gateToken: string = effectiveToken(this.token, this.savedToken);
    this.connectionBusy = true;
    this.connectionText = '正在校验仓库可见性…';
    let gatePassed: boolean = false;
    try {
      const gateVerdict: RepoVisibilityDecision = await repoVisibilityChecker.checkNow(gateTarget, gateToken);
      if (this.disposed) {
        return;
      }
      if (!gateVerdict.ok) {
        this.connectionText = gateVerdict.message;
        return;
      }
      gatePassed = true;
    } finally {
      if (!this.disposed && !gatePassed) {
        this.connectionBusy = false;
      }
    }
    const probeUrl: string = repoProbeUrl(repoCheck.url);
    if (probeUrl.length === 0) {
      this.connectionText = '失败：无法生成探测地址，请填写 https:// 或 http:// 形式的仓库地址（可重试）';
      return;
    }
    // mod-sync-silent-autoinit：测试连接不要求先手动拉取——先静默建好工作副本，再看真实远端状态。
    this.configure();
    const init: GitSyncResult = await this.sync.ensureRepoInitialised();
    if (!init.ok) {
      this.connectionText = `失败：${init.message}（可重试）`;
      return;
    }
    this.connectionBusy = true;
    this.connectionText = `正在探测 ${repoCheck.host} …`;
    try {
      const code: number = await this.probeRepo(probeUrl);
      if (this.disposed) {
        return;
      }
      this.connectionText = describeRepoProbe(code, '');
      // 真实远端状态（可达 / 领先 / 落后 / 一致 / 上次提交）只落诊断区，不进状态行。
      const state: GitSyncResult = await this.sync.status(true);
      if (!this.disposed && state.ok) {
        this.statusLine = state.diagnostics === undefined ? '' : state.diagnostics;
      }
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.connectionText = describeRepoProbe(0, describeError(error));
    } finally {
      if (!this.disposed) {
        this.connectionBusy = false;
      }
    }
  }

  // ------------------------------------------------------------------ 同步逻辑

  /** 隐藏 Web 的 onPageEnd：注册代理（refresh 会二次触发，用 isReady 做幂等）。 */
  private onWebReady(): void {
    if (this.disposed) {
      return;
    }
    this.configure();
    if (!this.sync.isReady()) {
      try {
        this.sync.registerProxy();
      } catch (error) {
        // 内核注册失败是环境问题，不是同步结果：只写 saveHint，不碰状态行。
        this.saveHint = `注册同步代理失败：${describeError(error)}`;
      }
      return;
    }
    this.webReady = true;
    if (!this.ready) {
      return;
    }
    // 状态行完全由 honestStatus() 现算；Web 就绪不产生任何同步结果。
    this.refreshStatus(true);
  }

  /** 刷新本地同步状态（分支 / ahead / behind / 冲突 / 本地改动）。 */
  private async refreshStatus(localOnly: boolean): Promise<void> {
    if (!this.webReady || !this.ready || this.disposed || this.syncBusy) {
      return;
    }
    const repoCheck: RepoUrlCheck = validateRepoUrl(this.repoUrl);
    if (!repoCheck.ok || (repoCheck.scheme !== 'https' && repoCheck.scheme !== 'http')) {
      return;
    }
    if (this.authBlocker().length > 0) {
      return;
    }
    try {
      this.configure();
      const result: GitSyncResult = await this.sync.status(!localOnly);
      if (this.disposed || !result.ok) {
        return;
      }
      this.lastStatusResult = result;
      this.statusLine = result.message;
      if (result.diagnostics !== undefined && result.diagnostics.length > 0) {
        this.statusLine = result.diagnostics;
      }
    } catch (error) {
      // 状态刷新失败不影响主流程（状态行由 honestStatus() 现算，诊断事实留旧值即可）
    }
  }

  /**
   * 用户可见状态行只有三态（mod-sync-silent-autoinit）：
   * `同步中…` / `已同步 · HH:MM` / `失败：<原因>（可重试）`。
   * mod-status-honesty-regression 后，权威失败态写作 `上次失败 · HH:MM`（同样是失败，不是成功）；
   * 文案的唯一定义在 `model/syncStatusLine.ts` 与 `model/syncStatusPersist.ts`，本页只委托、不插值。
   * 仓库是否已克隆、分支 / HEAD / 领先落后 / outbox 等待数一律只在诊断区出现。
   */
  private honestStatus(): string {
    // 页面不再持有状态文案：同步中… / 已同步 · HH:MM / 上次失败 · HH:MM / 尚未同步
    // 一律由唯一渲染器从 syncStatusStore 的最新一次尝试现算。
    // lastSyncAt / lastSyncError 只作比较证据传入，绝不插值成「已同步」。
    const view = syncStatusStore.snapshot();
    return syncStatusLineOf({
      latest: syncStatusStore.latestAttempt(),
      legacyLastSyncAt: this.lastSyncAt,
      legacyLastSyncError: this.lastSyncError,
      config: repoConfigStateOf({
        repoUrl: this.repoUrl,
        token: this.savedToken,
        authMode: this.authMode
      }),
      blocked: isRepoBlockedStatus(view),
      blockAt: view.lastAt
    });
  }

  @Builder
  FieldLabel(text: string) {
    FieldLabelBit(text)
  }

  @Builder
  HintLine(text: string) {
    HintLineBit(text)
  }

  /** 保存失败时的顶部红色汇总。 */
  @Builder
  IssuesBanner()
  {
    if (this.issuesSummary.length > 0)
    {
      Column({ space: SPACING.xs })
      {
        Text(this.issuesSummary)
          .fontSize(TYPE.meta)
          .lineHeight(LEADING.meta)
          .fontColor($r('app.color.danger'))
          .width('100%')
          .textAlign(TextAlign.Start)
        if (this.firstIssueText.length > 0)
        {
          Text(this.firstIssueText)
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.danger'))
            .width('100%')
            .textAlign(TextAlign.Start)
        }
      }
      .width('100%')
      .padding({ top: SPACING.sm, bottom: SPACING.sm, left: SPACING.md, right: SPACING.md })
      .backgroundColor($r('app.color.surface'))
      .border({ width: DIVIDER, color: $r('app.color.danger') })
      .borderRadius(CORNER.control)
      .alignItems(HorizontalAlign.Start)
    }
  }

  /**
   * 仓库填写说明（mod-sync-silence-phase-b）：同步已全部由事件静默触发，
   * 这里只保留仓库地址 / 平台 / token 的只读帮助文案，不再承载任何手动同步控制。
   * `testConnection()` 仍留在代码里供支持排障，
   * 但本页没有任何 UI 调用点（与 Phase A 的 `retrySync()` 同一模式）。
   */
  @Builder
  SyncMoreSheet()
  {
    Column({ space: SPACING.md })
    {
      Row({ space: SPACING.sm })
      {
        Text('填写说明')
          .fontSize(TYPE.section)
          .lineHeight(LEADING.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
          .textAlign(TextAlign.Start)
        Text('关闭')
          .fontSize(TYPE.meta)
          .fontColor($r('app.color.text_secondary'))
          .height(TOUCH_MIN + SPACING.xs)
          .padding({ left: SPACING.sm, right: SPACING.sm })
          .onClick(() =>
          {
            this.panel = '';
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Divider()
        .strokeWidth(DIVIDER)
        .color($r('app.color.divider'))
      if (this.connectionText.length > 0)
      {
        Text('诊断（仅排查用）')
          .fontSize(TYPE.meta)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.Start)
        this.HintLine(this.connectionText)
      }
      this.FieldLabel('只在本机使用')
      this.HintLine('仓库地址可以先留空。保存后仍能在本机记录日程。')
      this.FieldLabel('多设备同步')
      this.HintLine('填写私有仓库的 HTTPS 地址和具有读写权限的访问令牌，然后保存。')
      this.HintLine(`平台按仓库地址自动识别；分支固定 ${DEFAULT_BRANCH}。`)
      this.FieldLabel('隐私与安全')
      this.HintLine('访问令牌只保存在本机，不会写进同步仓库或日志。')
    }
    .width('100%')
    .padding(SPACING.lg)
    .alignItems(HorizontalAlign.Start)
  }

  /** 本页唯一主操作：保存（与拆分前同一校验入口）。 */
  @Builder
  SaveButton()
  {
    Button('保存')
      .width('100%')
      .height(48)
      .fontSize(TYPE.body)
      .fontWeight(FontWeight.Medium)
      .backgroundColor($r('app.color.brand_solid'))
      .fontColor($r('app.color.text_inverse'))
      .borderRadius(CORNER.control)
      .enabled(this.ready)
      .onClick(() =>
      {
        this.saveSettings();
      })
  }

  build()
  {
    Stack({ alignContent: Alignment.TopStart })
    {
      PageLayout({
        title: '同步仓库',
        subtitle: '',
        onBack: () =>
        {
          router.back();
        }
      })
      {
        Column({ space: SPACING.md })
        {
          Scroll(this.pageScroller)
          {
            Column({ space: SPACING.xl })
            {
              this.IssuesBanner()
              SyncSection({
                gitPlatform: this.gitPlatform,
                authMode: this.authMode,
                repoUrl: this.repoUrl,
                repoUrlError: this.repoUrlError,
                token: this.token,
                tokenError: this.tokenError,
                deviceId: this.deviceId,

                syncMessage: this.honestStatus(),
                syncBusy: this.syncBusy,
                webReady: this.webReady,
                statusLine: this.statusLine,
                lastSyncError: this.lastSyncError,
                lastSyncAction: this.lastSyncAction,
                authBlocker: (): string => this.authBlocker(),
                onChangeRepoUrl: (value: string): void =>
                {
                  this.saveHint = '';
                  this.repoUrl = value;
                  this.repoUrlError = '';
                },
                onChangeToken: (value: string): void =>
                {
                  this.saveHint = '';
                  this.token = value;
                  this.tokenError = '';
                },
                onOpenSyncMore: (): void =>
                {
                  this.panel = 'more';
                },
                onSwitchToHttpsToken: (): void =>
                {
                  this.switchToHttpsToken();
                },
                gitController: this.gitController,
                onWebReady: (): void =>
                {
                  this.onWebReady();
                },
                onWebError: (): void =>
                {
                  if (!this.disposed)
                  {
                    this.saveHint = '同步内核加载失败：rawfile/git/index.html 无法加载';
                  }
                }
              })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ bottom: SPACING.xl })
          }
          .layoutWeight(1)
          .width('100%')
          .scrollBar(BarState.Auto)
          .align(Alignment.TopStart)

          if (this.saveHint.length > 0 && this.saveHint !== this.issuesSummary)
          {
            Text(this.saveHint)
              .width('100%')
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor(this.saveHint.indexOf('失败') >= 0 ? $r('app.color.danger') : $r('app.color.text_primary'))
              .textAlign(TextAlign.Start)
          }
          this.SaveButton()
        }
        .width('100%')
        .height('100%')
        .padding({ bottom: SPACING.md })
      }

      if (this.panel.length > 0)
      {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor($r('app.color.scrim'))
          .onClick(() =>
          {
            this.panel = '';
          })
        Column()
        {
          Blank()
          Scroll()
          {
            this.SyncMoreSheet()
          }
          .constraintSize({ maxHeight: '80%', maxWidth: 760 })
          .width('100%')
          .backgroundColor($r('app.color.surface'))
          .borderRadius({ topLeft: CORNER.panel, topRight: CORNER.panel })
        }
        .width('100%')
        .height('100%')
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_background'))
  }
}
