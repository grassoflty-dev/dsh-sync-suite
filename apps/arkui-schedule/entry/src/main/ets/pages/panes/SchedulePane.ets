/**
 * 列表区仍由唯一一个 .layoutWeight(1) 的加权兄弟吃掉余量（fix-landscape-list 的横屏修法不回退）。
 * 下拉刷新（mod-fix-pull-refresh → mod-fix-pull-refresh-shared）：先前只在 WideBody 左栏补过
 * Refresh（横屏），竖屏真机实际走的是 CompactBody（内容宽 <840vp → 单列）。现在两栏共用同一个
 * `RefreshableList()` @Builder，统一 `onPullRefresh()` → `runConfiguredCycle()`（拉远端 + 推本地）
 * → reload()/loadSummary()；右栏仍用自己的 `paneRefreshing`。共享包装让「只修一栏」的布局漂移
 * 无法再发生（静态守卫同时钉住竖屏与横屏两处调用）。
 *
 * 新建后即时可见（mod-home-list-instant-refresh）：shell 路由下页面生命周期属于 Home，
 * 本面板是保活的外部 @Component，框架不会调用自己的 onPageShow()。现在 Home.onPageShow()
 * 每次推进 `scheduleShowTick` 并作为 `showTick` 传进来，@Watch('onShowTick') 直接复用原来的
 * onPageShow() 入口：消费一次性保存标记 → reload() 重读 v2 时间线 → refreshQuery() 按当前
 * tab / 搜索 / 作者条件重算 visibleRecords。于是新建返回后不必切「未完成 / 当日全部日程」
 * 就能看到新记录；fallback 路由（Index）仍由它自己的 onPageShow 走同一条链。
 */
/**
 * 主页：日期条 + 当日全部日程/未完成 两段 + 列表（左勾选 / 中标题+时间 / 右手迹）
 * ## 页头 AI 汇总入口已删除（用户反馈：点了没反应，但图标还占着位置）
 * AI 汇总本来就是**列表第一项**（`SummaryCard`，数据源 `summaryStore.read` / `generate`），
 * 页头再放一个 AI 汇总图标属于同一动作两处入口，且点了没有可见反馈。现在页头不放任何
 * 空按钮；AI 汇总只能从汇总块进入
 * （空态「生成汇总」/ 失败态「重试」/ 有汇总态「AI 汇总」/「查看全部」/ 点标题与要点）。
 *
 * 契约：BRIEF §3.5、`docs/CONTRACT.md` §3.4：
 * - 勾选完成 = `appendRecord` 追加一条同 id 新记录（ts=nowIso()），绝不改写历史行；
 * - 「AI 汇总」读当天 `ai_processed:false` 的记录，允许逐条取消勾选（结果面板里可「重选」）；
 * - 同步配置（仓库 / token）在设置页；Git 操作由 app 自动完成，首页无手动同步按钮；
 * - 日历提醒功能已按用户要求删除（UI 侧调用点与文案已移除）。
 *
 * 布局：断点由 `PageLayout` 统一计算（`onAreaChange` + 方向），本页只做一处粗粒度分支
 * `breakpoint === 'compact'`：紧凑屏单列（日期条在上面），宽屏/横屏双栏（左日期条、右列表）。
 *
 * 每日 AI 汇总为**手动触发**（BRIEF §3.4）：不做定时汇总。原因：鸿蒙侧 `setInterval` 在应用
 * 退到后台后会被系统回收，纯 TS 定时器无法保证按时触发；真要做定时汇总，必须申请长时任务
 * （`continuousTask`）+ 前台通知，或在到点拉起应用后由用户点触发。这里刻意不加
 * 「看起来能用、实际会被回收」的定时器。
 *
 * ## 搜索 / 筛选（Wave 2-A；控件在 mod-home-filters 收敛为 2 段）
 * - 列表顶部：搜索框（标题/正文/OCR/作者，大小写不敏感、多关键词 AND）+ 作者 chips（来自 `authorsOf`）；
 *   原状态 chips 与完成状态开关均已删除（今日 tab 显示当天全部记录，完成状态只看行上勾选）；
 * - **与 tab 正交**：先按 tab 取数（v2 `timelineStore.readCalendar` / `timelineStore.pendingRecords`），
 *   今日 tab 显示当天全部记录（已完成 + 未完成，只靠行上的勾选状态区分），再 `applyQuery` 过滤
 *   （见 `model/query.ts`，纯逻辑可单测）；
 * - 列表真正渲染的是 `visibleRecords`；`records` 始终是 **tab 级全量**（汇总块 / 计数 / AI 面板都基于它）。
 *
 * ## 删除 + 5 秒撤销（Wave 2-A）
 * - 入口：行尾「删除」按钮（`RecordRow.onDelete`）+ 右栏详情的「删除」（`RecordDetailView.onDelete`）；
 * - 删除 = 追加一条 `deleted:true` 的同 id 新版本（软删除，见 `model/undoDelete.ts`），读取侧统一过滤；
 * - 删除后列表下方出现 5 秒倒计时条「已删除 · 撤销（Ns）」：点「撤销」再追加 `deleted:false` 版本，
 *   记录恢复；超时倒计时条自动消失（墓碑早已落盘，超时不需要补写）；
 * - 倒计时只是为了给用户一个撤销机会：即使定时器被系统回收（应用退后台），删除结论依然正确。
 */
/**
 * 同步触发清单（mod-sync-ui-silence / PHASE A，全文见 apps/arkui-schedule/docs/MOD-SYNC-UI-SILENCE.md）。
 *
 * 「静默」= 配置完成后软件自己跑周期，用户不需要、也没有手动同步控件。本面板的
 * SyncStatusRow() 是唯一的只读状态面；失败意图的复位能力（retrySync）保留给支持排障，
 * 但不再由任何 UI handler 调用。当前六类触发的真实状态（不臆造、只登记事实）：
 *   ① 冷启动：present —— Home.aboutToAppear → homeStartupSync → 协调器（'cold-launch'，Home.ets:215）；
 *   ② 保存成功：present —— services/recordWriter.ets 的 triggerSync()；
 *   ③ 回到前台：present —— Home.onPageShow → maybeForegroundSync（Home.ets:314，5 分钟冷却）；
 *   ④ 网络恢复：present —— Home.subscribeNetworkRegain（Home.ets:322/387，2 s 防抖）；
 *   ⑤ 下拉手势：present —— Home.onGlobalPull（:443）/ Index.onPullRefresh / 本面板 onPullRefresh，
 *      三者共用同一个单飞协调器（model/homeGlobalRefresh.ts），不各起一个周期；
 *
 * 可观测性：本面板 onPullRefresh 的 runCycle 回调里有一行
 * `console.info('[sync-trigger] pull')`——协调器只对 leader 执行一次 runCycle，
 * 所以一次尝试恰好一行日志，无载荷 / 无 token / 无 URL。
 */
import { promptAction, router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { loadingText, toastMsFor } from '../../common/copy';
import { localDateKey, nextTsSameDate, nowIso } from '../../common/date';
import { APP_VERSION } from '../../common/version';
import { applyAiResult, buildAiPayload } from '../../model/aiPayload';
import type { AiPayload, CompletionChange, ScheduleRecord } from '../../model/types';
import { cloneRecord } from '../../model/types';
import { daySections, timelineProgress } from '../../model/agenda';
import type { DaySection } from '../../model/agenda';
import { schedulePage, validDueDate, FIRST_DATE, LAST_DATE } from '../../model/scheduleRange';
import type { SchedulePage } from '../../model/scheduleRange';
import { lastSpace, rememberSpace } from '../../services/activeSpace';
import { widgetStore } from '../../services/widgetStore';
import { parseWidgetAction } from '../../model/widget';
import { SpacePicker } from '../../components/SpacePicker';
import { inSpace, moveRecord } from '../../model/spaceScope';
import { groupRecords, DEFAULT_SPACE, spaceOf } from '../../model/timelineGroups';
import type { TimelineGroup } from '../../model/timelineGroups';
import { timelineGroups } from '../../services/timelineGroups';
import { TimelineChooser, timelineLabel } from '../../components/TimelineChooser';
import { SUMMARY_MAX_POINTS, truncateSummaryForDisplay } from '../../model/dailySummary';
import type { DailySummary, SummaryDisplay } from '../../model/dailySummary';
import { applyQuery, authorsOf, hasKeyword, isFilterActive, makeFilter } from '../../model/query';
import type { QueryFilter } from '../../model/query';
import { UNDO_TTL_MS, UndoDelete, restoreRecord, softDeleteRecord } from '../../model/undoDelete';
import { formatDiagnostics } from '../../model/stateView';
import type { DiagnosticsInput } from '../../model/stateView';
import { SAVED_MARKER_KEY, decodeSavedMarker, containsRecordVersion } from '../../model/homeRefresh';
import type { SavedMarker } from '../../model/homeRefresh';
import { globalRefreshCoordinator } from '../../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../../model/homeGlobalRefresh';
import { redactSecrets } from '../../model/syncError';
import { TEXT_RETRY_NEXT } from '../../model/syncFreshness';
import { describeError, scheduleStore } from '../../services/scheduleStore';
import { timelineStore } from '../../services/timelineStore';
import { recordWriter } from '../../services/recordWriter';
import { syncProtocolStore } from '../../services/syncProtocolStore';
import type { CycleResult } from '../../services/syncProtocolStore';
import { bridgeGitRunner } from '../../services/gitRunner';
import { bindBridgeRunner } from '../../services/gitRunner';
import { syncStatusStore } from '../../services/syncStatusStore';
import type { SyncStatusView } from '../../services/syncStatusStore';
import { outboxStore } from '../../services/outboxStore';
import { summaryStore } from '../../services/summaryStore';
import { settingsStore } from '../../services/settingsStore';
import { deviceTimeZone, summarize } from '../../services/deepseek';
import { PageLayout } from '../../components/PageLayout';
import { RecordDetailView } from '../../components/RecordDetailView';
import { RecordEditorView } from '../../components/RecordEditorView';
import { RecordRow } from '../../components/RecordRow';
import { ActionButton } from '../../components/ActionButton';
import { MonthCalendar } from '../../components/MonthCalendar';
import { calendarMarks } from '../../model/calendarMarks';
import type { MonthMarks } from '../../model/calendarMarks';
import { LoadingState } from '../../components/state/LoadingState';
import { EmptyState } from '../../components/state/EmptyState';
import { ErrorState } from '../../components/state/ErrorState';
import {
  DIVIDER,
  FONT,
  LINE_HEIGHT,
  RADIUS,
  SPACING,
  TOUCH_MIN,
  isMasterDetailWidth,
  masterPaneWidth
} from '../../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../../common/visual';
/** `YYYY-MM-DD` → 本地 Date（避免 `new Date('2026-11-14')` 按 UTC 解析造成偏移）。 */
function dateFromKey(key: string): Date {
  const parts = key.split('-');
  if (parts.length !== 3) {
    return new Date();
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) {
    return new Date();
  }
  return new Date(year, month - 1, day);
}

const PRIMARY_HEIGHT: number = 48;
const CREATE_WIDTH: number = 112;
const LIST_MAX_WIDTH: number = 720;
const NAV_RAIL_THRESHOLD: number = 1024;
const NAV_TOP_THRESHOLD: number = 600;
const NAV_RAIL_WIDTH: number = 96;

/** 两位补零（本地 HH:MM 展示用）。 */
function two(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

type HomeTab = 'today' | 'pending';

@Component
export struct SchedulePane {
  /**
   * 页面重新显示信号（由 Home.onPageShow 每次 +1 转发）：@Watch 里消费一次性保存标记并重读列表。
   *
   * shell 路由下本面板常驻在 Home 的 Stack 里，框架不会调用它的
   * onPageShow()；这是「保存返回 → 列表即时刷新」唯一的 show 触发源。只传一个单调递增的
   * 数字，不在外壳里替面板读盘 / 改筛选，单一事实来源仍是面板自己的 reload()。
   */
  @Prop @Watch('onShowTick') showTick: number = 0;
  /**
   * 首页全局下拉刷新的日程读回信号：一次周期 settle 后 +1（mod-home-global-refresh）。
   * 保活面板拿不到 onPageShow，由 @Watch 复用自己的 reload() 重读 timelineStore + 汇总。
   */
  @Prop @Watch('onGlobalRefreshTick') globalRefreshTick: number = 0;
  /**
   * 状态行读回信号：Home 在把周期结果写进 syncStatusStore **之后**才 +1，
   * 保证唯一失败渲染点 SyncStatusRow() 与刚重读的三个列表看到同一份 typed 结果。
   */
  @Prop @Watch('onStatusRefreshTick') statusRefreshTick: number = 0;

  /** 单日视图的基准日，也是新建事项的默认开始日。 */
  @State selectedDate: string = localDateKey(new Date());
  /** 是否展开日期选择器。 */
  @State showDatePicker: boolean = false;
  @State dateMenu: boolean = false;
  @State searchVisible: boolean = false;
  bindBack: (handler: () => boolean) => void = () => undefined;
  @State rangeStart: string = '';
  @State rangeEnd: string = '';
  @State rangePicking: boolean = false;
  @State pickingEnd: boolean = false;
  @State draftFrom: string = '';
  @State draftTo: string = '';
  @State listDays: DaySection[] = [];
  @State referenceDay: string = localDateKey(new Date());
  @State progress: Record<string, string> = {};
  @State rangeDates: string[] = [];
  @State rangePage: number = 0;
  @State rangePages: number = 1;
  @State matchCount: number = 0;
  @State showAuthors: boolean = false;
  @State tab: HomeTab = 'today';
  @State timelineId: string = '';
  @State showTimelines: boolean = false;
  @State spaceId: string = DEFAULT_SPACE;
  @State spaces: TimelineGroup[] = [];
  @State showSpaces: boolean = false;
  @State calendarRevision: number = 0;
  @StorageLink('widget.request') @Watch('openWidget') widgetRequest: string = '';
  @State movingId: string = '';
  @State unlinking: boolean = false;
  private movingVersion: string = '';
  private aiRequest: number = 0;
  @State groups: TimelineGroup[] = [];
  @State renaming: boolean = false;
  @State newName: string = '';
  private renameRevision: string = '';
  @State editorTimelineId: string = '';
  @State editorSession: number = 0;
  @State listCompletion: CompletionChange = { id: '', done: false, ts: '' };
  @State rowReset: number = 0;
  private discardEditor: () => void = (): void => {};
  /** 列表数据（每次操作后重读存储，保证追加语义一致）。 */
  @State records: ScheduleRecord[] = [];
  @State statusText: string = '';
  /** v2 同步三态（已同步·时间 / N 条待同步·最近失败 / 错误·原因），来自 syncStatusStore。 */
  @State syncStatus: SyncStatusView = syncStatusStore.snapshot();
  /** 下拉刷新中的转圈状态（`Refresh` 组件用 `$$` 双向绑定）。 */
  @State refreshing: boolean = false;
  @State ready: boolean = false;

  // 搜索 / 筛选状态（与 tab 正交：tab 决定数据源，这里只按关键词/作者过滤）
  /** 搜索框原始输入（匹配时才做 trim / 小写 / 空白折叠）。 */
  @State queryText: string = '';
  /** 作者筛选（空串 = 全部作者；再点一次同一个 chip 取消）。 */
  @State authorFilter: string = '';
  /** 作者 chips（来自 `authorsOf(records)`，随 tab/日期变化）。 */
  @State authorChips: string[] = [];
  /** 过滤后的列表（列表真正渲染的数据源）。 */
  @State visibleRecords: ScheduleRecord[] = [];
  /** 是否有搜索词（决定空态文案用「没有匹配…」还是「没有符合筛选条件…」）。 */
  @State hasSearchWord: boolean = false;
  /** 是否有任何筛选条件（关键词 / 状态 / 作者）。 */
  @State hasActiveFilter: boolean = false;

  // 删除 + 5 秒撤销
  /** 待撤销删除的记录 id（空串 = 没有 → 倒计时条不渲染）。 */
  @State undoId: string = '';
  /** 待撤销记录的标题（倒计时条文案用）。 */
  @State undoTitle: string = '';
  /** 剩余毫秒（每 200ms 刷新一次，驱动「撤销（Ns）」重绘）。 */
  @State undoLeftMs: number = 0;

  /** 断点（由 `PageLayout` 回调同步，页面只按 compact / 非 compact 分支）。 */
  @State breakpoint: string = 'compact';
  /** 内容区宽度（vp），宽屏下算侧栏宽度。 */
  @State contentWidth: number = 0;
  /** 是否走左右主从（内容宽 ≥ 840vp）；`false` = 单列，点行进详情页/编辑页。 */
  @State masterDetail: boolean = false;

  // 主从布局（横屏/宽屏）右栏状态
  /** 右栏当前模式：`empty`（未选）/ `detail`（选中记录）/ `editor`（新建或编辑）。 */
  @State paneMode: string = 'empty';
  /** 左栏选中的记录 id（空串 = 未选）。 */
  @State selectedId: string = '';
  /** 右栏编辑器的目标 id（空串 = 新建）。 */
  @State editorRecordId: string = '';
  /** 右栏编辑器是否有未保存内容（切选中行时用来提示）。 */
  @State editorDirty: boolean = false;
  /** 右栏子组件重读触发器（保存/取消/手写板返回后 +1）。 */
  @State paneTick: number = 0;
  /** 右栏下拉刷新状态（与左栏的 `refreshing` 各管各的，互不干扰）。 */
  @State paneRefreshing: boolean = false;

  // AI 汇总面板状态
  @State showAiPanel: boolean = false;
  @State aiCandidates: ScheduleRecord[] = [];
  @State aiSelected: string[] = [];
  @State aiPanelDate: string = '';
  @State aiBusy: boolean = false;
  @State aiResultVisible: boolean = false;
  @State aiResultText: string = '';
  @State batchResult: string = '';

  // 「今日汇总」块（列表第一项）的展示状态。
  // 单一数据源 = `summaryStore.read(date)`（v2-only：落盘在 timeline/<date>/summary.json），
  // 仅把读到的结果物化到下面这几个 @State 供渲染；`aiResultText` 同时供「查看全部」面板使用。
  /** 汇总标题；空串 = 这一天还没有汇总。 */
  @State summaryHeadline: string = '';
  /** 正文要点（最多展示 3 条）。 */
  @State summaryPoints: string[] = [];
  /** 要点总条数（>3 时显示「查看全部」）。 */
  @State summaryPointTotal: number = 0;
  /** 更新时间（HH:MM）。 */
  @State summaryUpdatedAt: string = '';
  /** 生成失败的一行文案；空串 = 无错误。 */
  @State summaryError: string = '';
  /**
   * AI 候选面板里的失败原因（空串 = 无错误）。
   *
   * 为什么和 `summaryError` 分开：`runAi()` 的失败原先只弹 5 秒 toast，面板一关/一过就再也
   * 看不到原因（用户在面板里点「开始汇总」，toast 消失后面板还在，却不知道刚才是为什么失败）。
   * toast 保留（即时反馈），这条 @State 负责「可复读」。
   */
  @State aiPanelError: string = '';

  /** 撤销状态机（纯内存，5 秒窗口；墓碑在删除那一刻已落盘）。 */
  private undoState: UndoDelete = new UndoDelete();
  /**
   * 删除时落盘的墓碑版本。
   *
   * 撤销以它为底（它是该 id 的最新记录），因此不需要再读盘 —— 读取侧已过滤墓碑，
   * 从这里恢复字段最省事，也不会把「删除前的快照」和「删除后别人的修改」搞混。
   */
  private pendingTombstone: ScheduleRecord | null = null;
  /** 倒计时定时器 id（-1 = 未启动）。 */
  private undoTimer: number = -1;

  aboutToAppear(): void
  {
    this.bindBack((): boolean => this.dismissScope());
    this.spaceId = lastSpace(getContext(this) as common.UIAbilityContext);
    this.bootstrap();
  }

  /** 页面销毁：停掉撤销倒计时（墓碑已落盘，不需要任何补写）。 */
  aboutToDisappear(): void
  {
    this.bindBack((): boolean => false);
    this.clearUndoTimer();
    this.undoState.reset();
    this.pendingTombstone = null;
  }

  /**
   * 下拉刷新：跑一次 v2 同步周期（fetch → 门禁 → 并集 → 落盘 → commit → push），
   * 把本地待同步意图叠加在最新远端状态上推回去，随后重读列表与汇总。
   *
   * 复用 `syncProtocolStore.runConfiguredCycle()`（内部 `runCyclePure`），不另写同步实现；
   * 三态行经 `syncStatusStore` 更新，失败原因原样保留，不弹第二个「同步失败」toast。
   */
  private async onPullRefresh(): Promise<void> {
    // 与首页外壳下拉共用**同一把单飞闸 + 同一份在飞 Promise**（mod-home-global-refresh）。
    // 两个手势同时到达时第二个不另起周期也不被静默跳过，而是 await 同一结果；
    await globalRefreshCoordinator.runOnce({
      markSyncing: (): void => {
        syncStatusStore.setSyncing();
      },
      runCycle: async (): Promise<RefreshCycleResult | null> => {
        // PHASE A 可观测触发：本回调只由 globalRefreshCoordinator 的 leader 执行一次，
        // 故这条日志「一次尝试恰好一行」；无载荷 / 无 token / 无 URL（凭据卫生）。
        console.info('[sync-trigger] pull');
        // 与保留的重试能力（retrySync）同一条确定性绑定入口：下拉刷新也绝不在 runner 未绑定态发起周期。
        bindBridgeRunner(getContext(this) as common.UIAbilityContext);
        return await syncProtocolStore.runConfiguredCycle();
      },
      reloadSchedule: (): void => {
        this.reload();
        this.loadSummary();
      },
      commitStatus: (cycle: RefreshCycleResult | null): void => {
        // 纯层结果与服务的 CycleResult 是两个 interface：ArkTS 要求显式逐字段构成服务层值。
        if (cycle !== null) {
          const result: CycleResult = {
            ok: cycle.ok, code: cycle.code, message: cycle.message, days: cycle.days,
            conflicts: cycle.conflicts, added: cycle.added, dropped: cycle.dropped,
            pending: cycle.pending, failed: cycle.failed, attempts: cycle.attempts
          };
          this.syncStatus = syncStatusStore.fromCycle(result, new Date());
        } else {
          this.syncStatus = syncStatusStore.snapshot();
        }
      },
      reportFailure: (reason: string): void => {
        this.syncStatus = syncStatusStore.setFailed(reason);
      }
    });
  }

  /**
   * 失败意图复位 + 一次真实周期的能力保留（mod-sync-ui-silence / PHASE A）。
   *
   * 用户可见的手动同步重试控件已按需求移除，本方法不再由任何 UI handler 调用；保留它是
   * 为了支持 / 排障：诊断可复用同一条确定性绑定入口，不必另写第二份重试实现。行为不变——
   * 把 failed 意图原子复位（attempts=0, state=pending）后，用真实 ctx 跑一次周期
   * （runConfiguredCycle(ctx) → runCycle(ctx) → wired 周期），结果交三态行显示。
   * pending 但未 failed 的意图无需复位（预算未耗尽）。
   *
   * 单飞（mod-sync-single-flight）：与下拉 / 自动同步共用协调器的唯一在飞 Promise，
   * ctx 原样包在 runCycle 覆盖项里；否则撞上在飞周期仍会起第二个 commit。
   */
  private async retrySync(): Promise<void> {
    try {
      // 支持排障走本能力时同样是真实路径：绑定与周期同处一次调用，不再赌启动链 / bootstrap 的时序。
      bindBridgeRunner(getContext(this) as common.UIAbilityContext);
      for (const entry of outboxStore.list()) {
        if (entry.state === 'failed') {
          outboxStore.retry(entry.intentId);
        }
      }
      const ctx = syncProtocolStore.wiredContext(getContext(this) as common.UIAbilityContext);
      await globalRefreshCoordinator.runOnce({
        runCycle: async (): Promise<RefreshCycleResult | null> => {
          return await syncProtocolStore.runConfiguredCycle(ctx);
        },
        commitStatus: (cycle: RefreshCycleResult | null): void => {
          if (cycle !== null) {
            const result: CycleResult = {
              ok: cycle.ok, code: cycle.code, message: cycle.message, days: cycle.days,
              conflicts: cycle.conflicts, added: cycle.added, dropped: cycle.dropped,
              pending: cycle.pending, failed: cycle.failed, attempts: cycle.attempts
            };
            this.syncStatus = syncStatusStore.fromCycle(result, new Date());
          } else {
            this.syncStatus = syncStatusStore.snapshot();
          }
        },
        reportFailure: (reason: string): void => {
          this.syncStatus = syncStatusStore.setFailed(reason);
        }
      });
    } catch (error) {
      this.syncStatus = syncStatusStore.setPending(
        0, error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Home.onPageShow 转发来的 show 信号：复用既有的「保存返回 → 局部重读」入口。
   *
   * 不在这里另写刷新逻辑（避免两套语义漂移）：消费标记、重读 records、按当前 filter 重算
   * visibleRecords 全部由 onPageShow() 完成。没有定时器、没有轮询，只有页面生命周期的一次事件。
   */
  onShowTick(): void
  {
    this.onPageShow();
    widgetStore.request();
    this.openWidget();
  }

  /**
   * 外壳全局下拉的日程读回：只重读磁盘 / 重算派生，不在这里再跑一个周期
   * （周期由 Home 与纯层协调器单飞执行，两个入口共享同一份在飞 Promise）。
   */
  onGlobalRefreshTick(): void {
    this.reload();
    this.loadSummary();
  }

  /** 状态存储已由 Home 最后写入，这里只把唯一状态行的 @State 镜像刷新。 */
  onStatusRefreshTick(): void {
    this.syncStatus = syncStatusStore.snapshot();
  }

  /** 从编辑页/设置页返回时重新加载（追加写语义下必须重读）。 */
  onPageShow(): void {
    // v2-only：没有激活开关，三态行只跟随 syncStatusStore 的最近结果。
    this.syncStatus = syncStatusStore.snapshot();
    if (this.ready) {
      const saved: SavedMarker | null = this.consumeSavedMarker();
      if (saved !== null) {
        // 保存返回：只重读列表（v2 原子写入已完成），不跑 v1 对账 / 不重读 v1 汇总。
        this.reload();
        this.reconcileSavedRow(saved);
        return;
      }
      this.reload();
      this.loadSummary();
      this.paneTick = this.paneTick + 1;
      return;
    }
    summaryStore
      .ensureReady(getContext(this) as common.UIAbilityContext)
      .then(() => {
        this.ready = true;
        this.reload();
        this.loadSummary();
        this.paneTick = this.paneTick + 1;
      })
      .catch((error: Error) => {
        this.statusText = `存储初始化失败：${describeError(error)}`;
      });
  }

  /**
   * 取出并立刻清掉一次性「保存返回」标记。
   *
   * 一次性：读后即清，避免下一次从设置页返回被误判成保存返回
   * （从设置页返回仍要走全量对账 + 重读汇总）。
   */
  private consumeSavedMarker(): SavedMarker | null {
    const raw: string | undefined = AppStorage.get<string>(SAVED_MARKER_KEY);
    AppStorage.setOrCreate<string>(SAVED_MARKER_KEY, '');
    return decodeSavedMarker(raw);
  }

  /**
   * 保存返回、局部 `reload()` 之后对账刚保存的那一行（**不许静默**）。
   *
   * 三种情况直接返回（不需要额外开销，也不打扰用户）：
   * - 未完成 tab 里 `saved.done=true`：已完成的记录本来就不在该 tab；
   * - 今日 tab 且保存的是别的日期：当前列表本就不该出现它；
   * - 列表里已有同 id 且 `ts` 不早于标记 ts 的新版本：数据已是刚保存的最新版。
   * 兜底（读不到刚保存的版本）才全量重建，并明确 toast 告知用户。
   * `records` 是该 tab 的全量，列表渲染的只是它的过滤子集，这里按全量判断即可。
   */
  private reconcileSavedRow(saved: SavedMarker): void {
    if (this.activeTimelineId())
    {

      return;
    }
    if (this.tab === 'pending' && saved.done === true) {
      return;
    }
    if (this.tab === 'today' && saved.date !== this.selectedDate) {
      return;
    }
    if (containsRecordVersion(this.records, saved.id, saved.ts)) {
      return;
    }
    this.reload();
    this.loadSummary();
    promptAction.showToast({
      message: '返回列表时没读到刚保存的日程，已重新加载',
      duration: toastMsFor(true)
    });
  }

  private async bootstrap(): Promise<void> {
    try {
      // summaryStore.ensureReady 内部会先 ensureReady(scheduleStore)，这里两处都调以保持幂等与顺序清晰
      await scheduleStore.ensureReady(getContext(this) as common.UIAbilityContext);
      // v2 唯一路径：缺标记 = 空仓库正常起点；summaryStore.ensureReady 同时拉起
      // timelineStore 与 timelineWriteStore，后者在首用时创建 timeline/ 与 schema 标记。
      await timelineStore.ensureReady(getContext(this) as common.UIAbilityContext);
      await summaryStore.ensureReady(getContext(this) as common.UIAbilityContext);
      // 绑定真实 GitRunner（isomorphic-git 桥），并让周期服务记住 filesDir。
      syncProtocolStore.setRunner(bridgeGitRunner);
      await syncProtocolStore.ensureReadyForBootstrap(getContext(this) as common.UIAbilityContext);
      await outboxStore.ensureReady(getContext(this) as common.UIAbilityContext);
      // P1-2/P2-5：带残留 outbox 启动时仍显示「N 条待同步」（状态行只读，无手动重试控件）。
      // R8：下一步只指向真实触发器（回首页 / 切前台），不再出现指向手动重试的旧措辞。
      const parked = outboxStore.list();
      if (parked.length > 0) {
        syncStatusStore.setPending(parked.length, TEXT_RETRY_NEXT);
      }
      this.syncStatus = syncStatusStore.snapshot();
      // 旧设备目录与 open.jsonl 一律忽略：不读、不写、不删。
      this.ready = true;
      this.reload();
      this.loadSummary();
      widgetStore.request();
      this.openWidget();
    } catch (error) {
      this.ready = false;
      this.statusText = `存储初始化失败：${describeError(error)}`;
    }
  }

  /**
   * 读存储并刷新列表与状态文案。
   *
   * 数据流：tab 取数（`records`，tab 级全量）→ 搜索/作者过滤（`visibleRecords`）。
   * 全部按日期和时间线取交集，未完成跨日期和时间线，始终限定在当前空间。
   * 切 tab / 换日期只换数据源，搜索条件保留；搜索变化只重算 `visibleRecords`，不重读磁盘。
   */
  private reload(): void
  {
    const timeline: string = this.activeTimelineId();

    if (!this.ready)
    {

      return;
    }
    this.syncStatus = syncStatusStore.snapshot();
    try
    {
      this.spaces = timelineGroups.spaces();
      try
      {
        this.groups = timelineGroups.list(this.spaceId);
      }
      catch
      {
        this.groups = [];
      }
      if (this.historyView())
      {
        this.records = groupRecords(timelineStore.readAll(), timeline, this.spaceId);
      }
      else
      {
        const rows: ScheduleRecord[] = this.tab === 'pending'
          ? this.pendingSorted()
          : timelineStore.readCalendar(this.rangeStart || this.selectedDate, this.rangeEnd || this.selectedDate);

        this.records = timeline ? groupRecords(rows, timeline, this.spaceId) : inSpace(rows, this.spaceId);
      }
      this.statusText = this.records.length === 0 ? this.emptyCopy() :
        (this.tab === 'today' ? this.todayCountText() : `未完成 ${this.records.length} 条`);
    }
    catch (error)
    {
      this.records = [];
      this.groups = [];
      this.progress = {};
      this.statusText = `读取日程失败：${describeError(error)}`;
    }
    this.refreshQuery();
    this.pruneSelection();
  }

  private activeTimelineId(): string
  {

    return this.tab === 'today' ? this.timelineId : '';
  }

  /** 具名时间线的完整历史按原记录展示，每条跨日事项只出现一次。 */
  private historyView(): boolean
  {

    return !!this.activeTimelineId() && this.rangeStart === FIRST_DATE && this.rangeEnd === LAST_DATE;
  }

  private loadTimelines(): void
  {
    try
    {
      this.groups = timelineGroups.list(this.spaceId);
      this.progress = timelineProgress(inSpace(timelineStore.readAll(), this.spaceId));
      this.renaming = false;
      this.showAuthors = false;
      this.showDatePicker = false;
      this.dateMenu = false;
      this.rangePicking = false;
      this.showTimelines = true;
    }
    catch (error)
    {
      promptAction.showToast({ message: describeError(error), duration: toastMsFor(true) });
    }
  }

  private spaceName(): string
  {
    const current: TimelineGroup | undefined = this.spaces.find((item: TimelineGroup): boolean =>
      item.id === this.spaceId);

    return current ? current.name : (this.spaceId === DEFAULT_SPACE ? '默认' : '待同步');
  }

  private openSpaces(recordId: string): void
  {
    const item: ScheduleRecord | null = recordId ? this.findRecordById(recordId) : null;

    if (!this.ready || this.aiBusy || this.paneMode === 'editor')
    {
      promptAction.showToast({ message: this.paneMode === 'editor' ? '请先保存或退出编辑' : '请稍候再试' });

      return;
    }
    if (recordId && item === null)
    {
      this.reload();

      return;
    }
    try
    {
      this.spaces = timelineGroups.spaces();
      this.movingId = recordId;
      this.movingVersion = item ? item.ts : '';
      this.unlinking = !!item?.timelineId;
      this.showSpaces = true;
    }
    catch (error)
    {
      promptAction.showToast({ message: describeError(error) });
    }
  }

  private chooseSpace(id: string): void
  {
    let target: TimelineGroup | undefined;

    try
    {
      this.spaces = timelineGroups.spaces();
      target = this.spaces.find((item: TimelineGroup): boolean => item.id === id);
      if (!target)
      {
        throw new Error('空间已变化，请重新选择');
      }
      if (this.movingId)
      {
        const row: ScheduleRecord | null = timelineStore.findById(this.movingId);

        if (!row || row.ts !== this.movingVersion || spaceOf(row) !== this.spaceId)
        {
          throw new Error('事项已变化，请重新选择');
        }
        recordWriter.writeRecord(moveRecord(row, id, nextTsSameDate(row.ts)));
        promptAction.showToast({ message: '已移至「' + target.name + '」' });
      }
      else if (id !== this.spaceId)
      {
        widgetStore.invalidate();
        rememberSpace(id, getContext(this) as common.UIAbilityContext);
        widgetStore.request();
        this.switchSpace(id);
      }
    }
    catch (error)
    {
      promptAction.showToast({ message: describeError(error) });
    }
    this.showSpaces = false;
    this.movingId = '';
    this.reload();
    this.loadSummary();
  }

  /** 日期范围和视图类型保留，其余依赖原空间的选择、筛选、汇总及撤销状态一并清空。 */
  private switchSpace(id: string): void
  {
    this.finishPendingDelete();
    this.spaceId = id;
    this.timelineId = '';
    this.showTimelines = false;
    this.renaming = false;
    this.groups = [];
    this.progress = {};
    this.selectedId = '';
    this.paneMode = 'empty';
    this.paneTick++;
    this.editorRecordId = '';
    this.editorTimelineId = '';
    this.editorSession++;
    this.showAuthors = false;
    this.searchVisible = false;
    this.dateMenu = false;
    this.queryText = '';
    this.authorFilter = '';
    this.rangePage = 0;
    this.showDatePicker = false;
    this.rangePicking = false;
    this.showAiPanel = false;
    this.aiResultVisible = false;
    this.aiCandidates = [];
    this.aiSelected = [];
    this.aiPanelDate = '';
    this.aiPanelError = '';
    this.batchResult = '';
    this.aiRequest++;
    this.listCompletion = { id: '', done: false, ts: '' };
    this.applySummary(null);
  }

  private selectTimeline(id: string): void
  {
    this.timelineId = id;
    this.showTimelines = false;
    this.rangePage = 0;
    this.showAuthors = false;
    this.renaming = false;
    this.reload();
  }

  /** 从事项进入完整历史。选择器内切换时间线时保留日期、关键词和作者。 */
  private openTimeline(id: string): void
  {
    this.tab = 'today';
    this.searchVisible = false;
    this.queryText = '';
    this.authorFilter = '';
    this.rangeStart = FIRST_DATE;
    this.rangeEnd = LAST_DATE;
    this.rangePicking = false;
    this.showDatePicker = false;
    this.selectTimeline(id);
  }

  private startRename(): void
  {
    const current = this.groups.find((group: TimelineGroup): boolean => group.id === this.timelineId);

    if (current === undefined)
    {
      promptAction.showToast({ message: '未找到时间线，请刷新后重试' });

      return;
    }
    this.renameRevision = current.revision;
    this.newName = current.name;
    this.renaming = true;
  }

  private renameTimeline(): void
  {
    try
    {
      timelineGroups.rename(this.timelineId, this.newName.trim(), this.renameRevision, this.spaceId);
      recordWriter.triggerSync();
      this.renaming = false;
      this.showTimelines = false;
      this.reload();
    }
    catch (error)
    {
      promptAction.showToast({ message: describeError(error), duration: toastMsFor(true) });
      this.reload();
    }
  }

  private todayCountText(): string
  {
    const completed = this.records.filter((item: ScheduleRecord): boolean => item.done).length;

    return this.records.length.toString() + ' 条日程 · 已完成 ' + completed.toString() + ' 条';
  }

  /** 跨日未完成：按日期键、再按 ts 升序；返回新数组，不改动 store 的结果。 */
  private pendingSorted(): ScheduleRecord[] {
    const pending: ScheduleRecord[] = timelineStore.pendingRecords().slice();
    pending.sort((left: ScheduleRecord, right: ScheduleRecord): number => {
      const leftDate: string = left.ts.length >= 10 ? left.ts.slice(0, 10) : left.ts;
      const rightDate: string = right.ts.length >= 10 ? right.ts.slice(0, 10) : right.ts;
      if (leftDate !== rightDate) {
        return leftDate < rightDate ? -1 : 1;
      }
      return left.ts === right.ts ? 0 : (left.ts < right.ts ? -1 : 1);
    });
    return pending;
  }

  private isToday(): boolean
  {
    return this.selectedDate === localDateKey(new Date());
  }

  private emptyCopy(): string
  {
    if (this.tab === 'pending')
    {
      return '没有未完成的日程';
    }

    if (this.activeTimelineId())
    {

      return this.historyView() ? '这条时间线还没有日程' : '这条时间线在所选日期内没有日程';
    }
    if (this.rangeStart)
    {

      return '所选范围内没有日程';
    }

    return this.isToday() ? '今天还没有日程' : '当天还没有日程';
  }

  /** 刷新后如果选中的记录已不在列表里（被删/换日期）→ 右栏回空态。 */
  private pruneSelection(): void {
    if (this.selectedId.length === 0 || this.paneMode === 'editor') {
      return;
    }
    let found = false;
    for (const record of this.records) {
      if (record.id === this.selectedId) {
        found = true;
        break;
      }
    }
    if (!found) {
      this.selectedId = '';
      this.paneMode = 'empty';
    }
  }

  /** 页头标题：只给相对标签（今天 / 未完成 / 日程），具体日期归左栏或日期条，避免同一信息出现两次。 */
  private pageTitle(): string {
    if (this.tab === 'pending') {
      return '未完成';
    }

    if (this.rangeStart)
    {

      return '日程';
    }

    return this.selectedDate === localDateKey(new Date()) ? '今天' : '日程';
  }

  /** 页头副标题：只在有统计意义（或有错误）时显示；空态文案归列表，避免两处重复。 */
  private subtitleText(): string {
    if (!this.ready || this.statusText.indexOf('失败') >= 0)
    {
      return this.statusText;
    }
    if (this.hasActiveFilter && this.records.length > 0)
    {
      return this.matchCount.toString() + ' 条匹配 · ' + this.records.length.toString() + ' 条日程';
    }
    if (this.tab === 'pending')
    {
      return this.records.length.toString() + ' 条未完成 · 按日期升序';
    }

    return this.records.length === 0 ? '0 条日程' : this.statusText;
  }

  /** 星期几（辅助信息，跟着日期走）。 */
  private weekdayLabel(): string {
    const names: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return names[dateFromKey(this.selectedDate).getDay()];
  }

  private allDates(): boolean
  {

    return this.rangeStart === FIRST_DATE && this.rangeEnd === LAST_DATE;
  }

  private dateLabel(): string
  {
    const start: string = this.rangeStart;
    const end: string = this.rangeEnd;
    const currentYear: string = localDateKey(new Date()).slice(0, 4);

    if (start === FIRST_DATE && end === LAST_DATE)
    {

      return '所有日期';
    }
    if (start)
    {
      if (start.slice(0, 4) === currentYear && end.slice(0, 4) === currentYear)
      {

        return start.slice(5) + ' 至 ' + end.slice(5);
      }

      return start + ' 至 ' + end;
    }
    if (this.selectedDate.slice(0, 4) !== currentYear)
    {

      return this.selectedDate;
    }

    return this.selectedDate.slice(5) + ' ' + this.weekdayLabel();
  }

  /** 日期和时间线分开选择。打开选择器只准备草稿，关闭时不触及列表和右侧编辑器。 */
  private openDates(): void
  {
    this.showTimelines = false;
    this.renaming = false;
    this.showAuthors = false;
    this.dateMenu = this.allDates();
    this.rangePicking = false;
    this.showDatePicker = true;
    if (this.rangeStart && !this.dateMenu)
    {
      this.beginRange();
    }
  }

  private chooseDateMode(mode: string): void
  {
    this.dateMenu = false;
    if (mode === 'all')
    {
      this.applyRange(true);
    }
    else if (mode === 'today')
    {
      this.goToday();
    }
    else if (mode === 'range' && !this.rangePicking)
    {
      this.beginRange();
    }
    else if (mode === 'day')
    {
      this.rangePicking = false;
    }
  }

  private closeTimelinePicker(): void
  {
    if (this.renaming)
    {
      this.renaming = false;

      return;
    }
    this.showTimelines = false;
  }

  /** 系统返回只关闭当前层，不清空已经生效的日期、时间线和搜索条件。 */
  private dismissScope(): boolean
  {
    if (this.showTimelines)
    {
      this.closeTimelinePicker();

      return true;
    }
    if (this.showDatePicker)
    {
      if (this.dateMenu && (this.rangePicking || this.rangeStart !== FIRST_DATE || this.rangeEnd !== LAST_DATE))
      {
        this.dateMenu = false;
      }
      else
      {
        this.cancelRange();
      }

      return true;
    }
    if (this.showSpaces || this.showAiPanel || this.aiResultVisible || this.paneMode === 'editor')
    {

      return false;
    }
    if (this.showAuthors)
    {
      this.showAuthors = false;

      return true;
    }
    if (this.searchVisible && this.tab === 'today')
    {
      this.searchVisible = false;

      return true;
    }

    return false;
  }

  private toggleSearch(): void
  {
    this.searchVisible = !this.searchVisible;
    this.showAuthors = false;
  }

  private beginRange(): void
  {
    const custom: boolean = this.rangeStart !== '' && (this.rangeStart !== FIRST_DATE || this.rangeEnd !== LAST_DATE);

    this.draftFrom = custom ? this.rangeStart : this.selectedDate;
    this.draftTo = custom ? this.rangeEnd : this.selectedDate;
    this.pickingEnd = false;
    this.rangePicking = true;
    this.showDatePicker = true;
  }

  private cancelRange(): void
  {
    this.dateMenu = false;
    this.rangePicking = false;
    this.showDatePicker = false;
  }

  private pickBoundary(date: string): void
  {
    if (this.pickingEnd)
    {
      this.draftTo = date;
    }
    else
    {
      this.draftFrom = date;
      if (this.draftTo < date || !this.rangeStart || this.rangeStart === FIRST_DATE)
      {
        this.draftTo = date;
      }
      this.pickingEnd = true;
    }
  }

  private applyRange(all: boolean): void
  {
    const first: string = all ? FIRST_DATE : this.draftFrom;
    const last: string = all ? LAST_DATE : this.draftTo;

    if (!last || !validDueDate(first, last))
    {
      promptAction.showToast({ message: '结束日期不能早于开始日期' });

      return;
    }
    this.cancelRange();
    if (first === last)
    {
      this.pickDate(first);

      return;
    }
    if (!all)
    {
      this.selectedDate = first;
    }
    this.rangeStart = first;
    this.rangeEnd = last;
    this.rangePage = 0;
    this.reload();
  }

  private turnPage(delta: number): void
  {
    this.rangePage = Math.max(0, Math.min(this.rangePage + delta, this.rangePages - 1));
    this.refreshQuery();
  }

  private shiftDate(delta: number): void
  {
    const base = dateFromKey(this.selectedDate);

    base.setDate(base.getDate() + delta);
    if (base.getFullYear() < 1 || base.getFullYear() > 9999)
    {

      return;
    }
    this.pickDate(localDateKey(base));
  }

  private goToday(): void
  {
    this.pickDate(localDateKey(new Date()));
  }

  /**
   * 日历选中日期：复用 `MonthCalendar.onPick` 回传的 `YYYY-MM-DD` 键（选择器只发合法键），
   * 行为与原 `DatePicker.onDateChange` 完全一致，仅换控件。
   */
  private pickDate(dateKey: string): void {
    // 空串/非法宽度不应来自选择器；防御性早退且不打扰用户（合法键由选择器保证，无需提示）。
    if (dateKey.length !== 10) {
      return;
    }
    this.rangeStart = '';
    this.rangeEnd = '';
    this.rangePicking = false;
    this.rangePage = 0;
    this.dateMenu = false;
    this.selectedDate = dateKey;
    this.showDatePicker = false;
    this.tab = 'today';
    this.reload();
    this.loadSummary();
  }

  /** 开始编辑、手写或汇总时先保护原页面，不让桌面点击丢失未保存的内容。 */
  openWidget(): void
  {
    if (!this.ready || !this.widgetRequest)
    {

      return;
    }
    const action: string = parseWidgetAction(this.widgetRequest, Date.now());
    let page: string = '';

    this.widgetRequest = '';
    try
    {
      page = router.getState().name;
    }
    catch
    {

      return;
    }
    if (!action || (page && page !== 'Home' && page !== 'pages/Home') ||
      this.paneMode === 'editor' || this.editorDirty || this.aiBusy || this.showAiPanel ||
      this.showSpaces || this.showTimelines || this.showDatePicker)
    {

      return;
    }
    if (action === 'titles')
    {
      this.openSpaces('');

      return;
    }
    this.queryText = '';
    this.authorFilter = '';
    this.showAuthors = false;
    this.searchVisible = false;
    this.aiResultVisible = false;
    this.selectedId = '';
    this.paneMode = 'empty';
    this.paneTick++;
    this.timelineId = '';
    this.renaming = false;
    this.pickDate(localDateKey(new Date()));
    if (action === 'new')
    {
      this.onNewTap();
    }
  }

  private openNew(): void {
    const params: Record<string, string> = {
      'id': '',
      'date': this.selectedDate,
      'spaceId': this.spaceId,
      'timelineId': this.activeTimelineId()
    };

    router.pushUrl({ url: 'pages/Edit', params: params }).catch((error: Error) => {
      promptAction.showToast({ message: `打开编辑页失败：${describeError(error)}` });
    });
  }

  // ------------------------------------------------------------------ 主从布局交互（仅宽屏/横屏）

  /** 右栏编辑有未保存内容时先确认；确认后清脏标记再执行动作。 */
  private guardEditor(action: () => void): void {
    if (!this.editorDirty) {
      action();
      return;
    }
    promptAction
      .showDialog({
        title: '放弃当前编辑？',
        message: '右栏有未保存的内容，切换后会丢失。',
        buttons: [
          // 颜色一律走资源令牌（深色下系统对话框是深底，写死深灰字会直接看不见）
          { text: '继续编辑', color: $r('app.color.text_primary') },
          { text: '放弃修改', color: $r('app.color.selection_stroke') }
        ]
      })
      .then((result: promptAction.ShowDialogSuccessResponse) => {
        if (result.index === 1) {
          this.discardEditor();
          this.editorDirty = false;
          action();
        }
      })
      .catch(() => {
        // 对话框失败：保持当前编辑，不做危险动作
      });
  }

  /** 点列表行：单列（内容宽 <840vp）跳详情页；主从布局切右栏。 */
  private onRowTap(id: string): void {
    if (!this.masterDetail) {
      this.openDetail(id);
      return;
    }
    this.guardEditor(() => {
      this.selectedId = id;
      this.paneMode = 'detail';
      this.paneTick = this.paneTick + 1;
    });
  }

  /** 点「新建」：单列跳编辑页；主从布局右栏直接变编辑表单。 */
  private onNewTap(): void
  {
    if (!this.spaces.some((item: TimelineGroup): boolean => item.id === this.spaceId))
    {
      promptAction.showToast({ message: '请先选择可用空间或下拉同步' });

      return;
    }
    if (!this.masterDetail) {
      this.openNew();
      return;
    }
    this.guardEditor(() => {
      this.editorTimelineId = this.activeTimelineId();
      this.editorSession += 1;
      this.editorRecordId = '';
      this.editorDirty = false;
      this.paneMode = 'editor';
      this.paneTick = this.paneTick + 1;
    });
  }

  /** 右栏的「编辑」：切到编辑模式，目标 = 当前选中记录。 */
  private startEditSelected(): void {
    if (this.selectedId.length === 0) {
      return;
    }
    this.editorTimelineId = '';
    this.editorSession += 1;
    this.editorRecordId = this.selectedId;
    this.editorDirty = false;
    this.paneMode = 'editor';
    this.paneTick = this.paneTick + 1;
  }

  /** 右栏编辑保存成功：刷新左栏并把右栏切到该记录详情。 */
  private onEditorSaved(record: ScheduleRecord): void {
    // 右栏保存也会写标记，这里消费掉，避免之后从设置页返回时误走「保存返回」分支。
    this.consumeSavedMarker();
    this.editorDirty = false;
    this.editorRecordId = '';
    this.selectedId = record.id;
    this.paneMode = 'detail';
    this.reload();
    this.loadSummary();
    this.paneTick = this.paneTick + 1;
  }

  /** 右栏编辑取消：回上一条详情；没有上一条则回空态。 */
  private onEditorCancel(): void {
    this.editorDirty = false;
    this.editorRecordId = '';
    this.paneMode = this.selectedId.length > 0 ? 'detail' : 'empty';
    this.paneTick = this.paneTick + 1;
  }

  // ------------------------------------------------------------------ 今日汇总块（数据源：summaryStore 持久化）

  /** 是否已有可展示的汇总（决定汇总块走 ④「生成」态还是 ⑤「有汇总」态）。 */
  /** 日汇总只发送所选日原有的事项，跨日展示不扩大授权范围。 */
  private hasDailySource(): boolean
  {

    return this.hasSummary() || this.records.some((item: ScheduleRecord): boolean =>
      item.ts.slice(0, 10) === this.selectedDate);
  }

  private hasSummary(): boolean {
    return this.summaryHeadline.length > 0;
  }

  /** `generatedAt`（epoch ms）→ 本地 `HH:MM`。 */
  private clockOf(generatedAt: number): string {
    if (!Number.isFinite(generatedAt) || generatedAt <= 0) {
      return '';
    }
    const date = new Date(generatedAt);
    return `${two(date.getHours())}:${two(date.getMinutes())}`;
  }

  /** 把持久化汇总铺到块上（`null` = 该日无汇总 → ④ 态）。 */
  private applySummary(summary: DailySummary | null): void {
    if (summary === null) {
      this.summaryHeadline = '';
      this.summaryPoints = [];
      this.summaryPointTotal = 0;
      this.summaryUpdatedAt = '';
      this.aiResultText = '';
      return;
    }
    const display: SummaryDisplay = truncateSummaryForDisplay(summary, SUMMARY_MAX_POINTS);
    this.summaryHeadline = display.headline;
    this.summaryPoints = display.points;
    this.summaryPointTotal = summary.points.length;
    this.summaryUpdatedAt = this.clockOf(summary.generatedAt);
    // 「查看全部」复用结果面板：正文 = 标题 + 全部要点 + 一行元信息
    const lines: string[] = [];
    if (display.headline.length > 0) {
      lines.push(display.headline);
    }
    for (const point of display.points) {
      lines.push(`· ${point}`);
    }
    lines.push(`共 ${summary.recordCount} 条 · 已完成 ${summary.doneCount} 条 · ${summary.model}`);
    this.aiResultText = lines.join('\n');
  }

  /** 读当前日期的汇总（`aboutToAppear` / 换日期 / 换模式 都走它，单一数据源）。 */
  private loadSummary(): void {
    this.summaryError = '';
    if (!this.ready) {
      this.applySummary(null);
      return;
    }
    try {
      this.applySummary(summaryStore.read(this.selectedDate, this.spaceId));
    } catch (error) {
      this.applySummary(null);
      this.summaryError = `读取汇总失败：${describeError(error)}`;
    }
  }

  /**
   * 生成今日汇总并落盘（`summaryStore.generate` 内部保证：失败不覆盖旧文件）。
   *
   * 失败时**不清空**：重新 `read()` 一次旧汇总继续显示，块内只多一行错误 + 重试。
   */
  private async generateSummary(): Promise<void>
  {
    const requestedDate: string = this.selectedDate;
    const requestedSpace: string = this.spaceId;
    const request: number = this.aiRequest + 1;

    if (this.aiBusy || this.records.length === 0)
    {
      return;
    }
    this.aiRequest = request;
    this.summaryError = '';
    this.aiBusy = true;
    try {
      const context = getContext(this) as common.UIAbilityContext;
      let aiKey: string = '';
      let providerId: string = '';
      let model: string = '';
      let baseURL: string = '';
      try {
        const settings = await settingsStore.load(context);
        aiKey = settings.aiKey;
        providerId = settings.aiProviderId;
        model = settings.aiModel;
        baseURL = settings.aiBaseURL;
      }
      catch (error)
      {
        if (request !== this.aiRequest)
        {

          return;
        }
        this.summaryError = `读取设置失败：${describeError(error)}`;
        return;
      }
      if (requestedDate !== this.selectedDate || requestedSpace !== this.spaceId || request !== this.aiRequest)
      {

        return;
      }
      const dayRecords: ScheduleRecord[] = inSpace(timelineStore.readDay(requestedDate), requestedSpace);
      const saved: DailySummary = await summaryStore.generate(
        dayRecords,
        requestedDate,
        aiKey,
        providerId,
        model,
        baseURL,
        requestedSpace
      );
      if (requestedDate !== this.selectedDate || requestedSpace !== this.spaceId || request !== this.aiRequest)
      {

        return;
      }
      this.applySummary(saved);
      // 结果真的回来了：清掉「已停止等待」的提示，否则块内会同时显示旧错误与新汇总
      this.summaryError = '';
      // 结果已经进块里了，不自动弹面板（要看全部点汇总块）
      this.aiResultVisible = false;
    } catch (error) {
      if (requestedDate !== this.selectedDate || requestedSpace !== this.spaceId || request !== this.aiRequest)
      {

        return;
      }
      // C2 抛中文 Error；旧汇总保持不变 → 重新读回来继续显示
      this.summaryError = describeError(error);
      try {
        this.applySummary(summaryStore.read(this.selectedDate, this.spaceId));
      } catch (readError) {
        // 读失败也不清空错误文案
      }
    }
    finally
    {
      if (request === this.aiRequest)
      {
        this.aiBusy = false;
      }
    }
  }

  /**
   * 用户点「取消」停止等待 AI 回复（`LoadingState.onCancel`）。
   *
   * 三条刻意的选择：
   * 1. **不写「已取消」**：取消的是「等待」，请求本身可能已经发出去了，写「已取消」等于假成功；
   * 2. **不宣称结果不会回来**：文案直说「模型回复可能仍会到达」，让用户知道稍后要再点「AI 汇总」覆盖；
   * 3. **只置空闲 + 写原因**：结果若真回来了，`generateSummary` 的成功分支会清掉这条提示。
   */
  private cancelAiWait(): void {
    this.aiRequest++;
    this.aiBusy = false;
    this.summaryError = '已停止等待：模型回复可能仍会到达，稍后再点「AI 汇总」覆盖';
    console.info('[ai] wait cancelled by user');
  }

  /** AI 错误态用的单行诊断（版本 / 设备 / 错误码 / 时间四段永远都在，见 `model/stateView.ts`）。 */
  private aiDiagnostics(): string {
    const input: DiagnosticsInput = {
      version: APP_VERSION,
      deviceId: '',
      errorCode: 'AI_GENERATE',
      timestamp: Date.now()
    };
    return formatDiagnostics(input);
  }

  /** 打开详情页。 */
  private openDetail(id: string): void {
    const params: Record<string, string> = { 'id': id, 'spaceId': this.spaceId };
    router.pushUrl({ url: 'pages/Detail', params: params }).catch((error: Error) => {
      promptAction.showToast({ message: `打开详情页失败：${describeError(error)}` });
    });
  }

  /** 所有列表共用一次状态写入。只把落盘成功的变化送到右栏，失败时还原原生勾选状态。 */
  private toggleDone(id: string, done: boolean): void
  {
    const target: ScheduleRecord | null = this.findRecordById(id);
    let next: ScheduleRecord;

    if (target === null)
    {
      this.rowReset++;
      this.reload();
      promptAction.showToast({ message: '事项已变化，已刷新列表' });

      return;
    }
    if (target.done === done)
    {

      return;
    }
    next = cloneRecord(target);
    next.ts = nextTsSameDate(target.ts);
    next.done = done;
    try
    {
      recordWriter.writeRecord(next, target.done);
      this.listCompletion = { id: id, done: done, ts: next.ts, completedDate: next.completedDate };
    }
    catch (error)
    {
      this.rowReset += 1;
      promptAction.showToast({ message: `保存失败：${describeError(error)}` });
    }
    this.reload();
  }

  // ------------------------------------------------------------------ 搜索 / 筛选

  /** 月历独立读取正在显示的日期范围，列表分页不会截断标记。 */
  private monthMarks(days: string[]): MonthMarks
  {
    if (!this.ready || !days.length)
    {

      return {};
    }
    try
    {
      const rows: ScheduleRecord[] = timelineStore.readCalendar(days[0], days[days.length - 1]);

      return calendarMarks(days, rows, this.spaceId, this.activeTimelineId(),
        this.tab === 'pending', this.currentFilter());
    }
    catch
    {

      return {};
    }
  }

  /** 当前筛选条件（搜索框 + 作者 → 纯逻辑层 filter；状态恒为 all，完成状态不做筛选）。 */
  private currentFilter(): QueryFilter {
    return makeFilter(this.queryText, 'all', this.authorFilter);
  }

  /**
   * 重算 `visibleRecords` 与作者 chips（tab 取数之后调用；改筛选时只调它，不重读磁盘）。
   *
   * 今日 tab 显示当天全部记录（已完成 + 未完成），不再按完成状态过滤；未完成 tab 的数据源
   * 本身就是跨日未完成。唯一过滤是用户主动输入的关键词 / 作者 chip。
   * 作者 chip 已不在当前数据里（换日期 / 切 tab / 记录被删）时自动取消作者筛选，
   * 否则会出现「筛选条件看得见、列表却永远为空」的怪异状态。
   */
  private refreshQuery(): void {
    let filter: QueryFilter = this.currentFilter();

    this.authorChips = authorsOf(this.records);
    if (this.authorFilter.length > 0 &&
      this.authorChips.indexOf(this.authorFilter) < 0)
    {
      this.authorFilter = '';
      filter = this.currentFilter();
    }
    this.visibleRecords = applyQuery(this.records, filter);
    this.calendarRevision++;
    this.matchCount = this.visibleRecords.length;
    if (this.tab === 'today' && this.rangeStart && !this.historyView())
    {
      const page: SchedulePage = schedulePage(this.visibleRecords, this.rangeStart, this.rangeEnd, this.rangePage);

      this.rangePage = page.page;
      this.rangePages = page.pages;
      this.rangeDates = page.dates;
      this.visibleRecords = page.records;
    }
    else
    {
      this.rangeDates = [];
      this.rangePages = 1;
    }
    this.referenceDay = localDateKey(new Date());
    this.listDays = daySections(this.visibleRecords, this.rangeDates,
      this.historyView() ? [] : this.groups, this.referenceDay, this.rangePages > 1);
    this.hasSearchWord = hasKeyword(filter);
    this.hasActiveFilter = isFilterActive(filter);
  }

  private onQueryTextChange(value: string): void {
    this.rangePage = 0;
    this.queryText = value;
    this.refreshQuery();
  }

  /** 作者 chip：再点一次同一个 author 取消筛选。 */
  private pickAuthor(author: string): void {
    this.rangePage = 0;
    this.authorFilter = this.authorFilter === author ? '' : author;
    this.showAuthors = false;
    this.refreshQuery();
  }

  /** 清空搜索框 + 作者（空态里的「清空」与搜索框的「清空」共用）。 */
  private resetFilters(): void {
    this.rangePage = 0;
    this.queryText = '';
    this.authorFilter = '';
    this.showAuthors = false;
    this.searchVisible = false;
    this.refreshQuery();
  }

  // ------------------------------------------------------------------ 删除 + 5 秒撤销

  /** 倒计时条上的秒数（向上取整，5 → 0）。 */
  private undoSeconds(): number {
    const seconds: number = Math.ceil(this.undoLeftMs / 1000);
    return seconds > 0 ? seconds : 0;
  }

  /** 以展示项的开始日复核版本，避免刚同步的跨空间移动被旧列表操作覆盖。 */
  private findRecordById(id: string): ScheduleRecord | null
  {
    const seen: ScheduleRecord | undefined = this.records.find((row: ScheduleRecord): boolean => row.id === id);
    let current: ScheduleRecord | undefined;

    if (!seen)
    {

      return null;
    }
    current = timelineStore.readDay(seen.ts.slice(0, 10)).find((item: ScheduleRecord): boolean => item.id === id);

    return current && current.ts === seen.ts && spaceOf(current) === this.spaceId ? current : null;
  }

  /**
   * 请求删除：**立刻**追加墓碑（`deleted:true` 的同 id 新版本），然后开 5 秒撤销窗口。
   *
   * 选择「立刻落盘 + 撤销再追加」而不是「延迟删除」：删除结果随时可同步、崩溃不丢；
   * 撤销只是一次普通的反向追加事件，两台设备折叠后结论一致（详见 `model/undoDelete.ts` 文件头）。
   */
  private requestDelete(id: string): void {
    if (!this.ready) {
      promptAction.showToast({ message: '存储尚未就绪，请稍后再试' });
      return;
    }
    const target: ScheduleRecord | null = this.findRecordById(id);
    if (target === null) {
      promptAction.showToast({ message: '记录已不存在，列表已刷新' });
      this.reload();
      return;
    }
    const tombstone: ScheduleRecord = softDeleteRecord(target, nextTsSameDate(target.ts));
    try {
      recordWriter.deleteRecord(tombstone);
    } catch (error) {
      promptAction.showToast({ message: `删除失败：${describeError(error)}` });
      return;
    }
    // 顶替上一条待撤销项：它已经落盘，视为「已确认」，只需把界面上的倒计时换掉
    this.undoState.schedule(id, UNDO_TTL_MS);
    this.pendingTombstone = tombstone;
    this.undoId = id;
    const title: string = target.title.trim();
    this.undoTitle = title.length > 0 ? title : '(未命名日程)';
    this.undoLeftMs = this.undoState.remainingMs();
    this.startUndoTimer();
    this.reload();
    this.loadSummary();
  }

  /** 撤销删除：追加 `deleted:false` 的恢复版本（以墓碑为底，字段原样回来）。 */
  private undoDelete(): void {
    const id: string = this.undoState.cancel();
    const tombstone: ScheduleRecord | null = this.pendingTombstone;
    this.clearUndoTimer();
    this.undoId = '';
    this.undoTitle = '';
    this.undoLeftMs = 0;
    this.pendingTombstone = null;
    if (id.length === 0 || tombstone === null) {
      this.reload();
      return;
    }
    const restored: ScheduleRecord = restoreRecord(tombstone, nextTsSameDate(tombstone.ts));
    try {
      recordWriter.restoreRecord(restored);
      promptAction.showToast({ message: '已撤销删除', duration: 2000 });
    } catch (error) {
      promptAction.showToast({ message: `撤销失败：${describeError(error)}`, duration: 3000 });
    }
    this.reload();
    this.loadSummary();
  }

  /** 超时提交：墓碑早已落盘，这里只关掉撤销机会（不产生任何新写入）。 */
  private finishPendingDelete(): void {
    this.undoState.confirm();
    this.clearUndoTimer();
    this.undoId = '';
    this.undoTitle = '';
    this.undoLeftMs = 0;
    this.pendingTombstone = null;
  }

  /** 启动倒计时：200ms 一跳，到 0 自动提交；页面销毁时清掉。 */
  private startUndoTimer(): void {
    this.clearUndoTimer();
    this.undoTimer = setInterval(() => {
      this.undoLeftMs = this.undoState.remainingMs();
      if (this.undoLeftMs <= 0) {
        this.finishPendingDelete();
      }
    }, 200);
  }

  private clearUndoTimer(): void {
    if (this.undoTimer !== -1) {
      clearInterval(this.undoTimer);
      this.undoTimer = -1;
    }
  }

  // ------------------------------------------------------------------ AI 汇总

  private openAiPanel(): void {
    if (!this.ready) {
      promptAction.showToast({ message: '存储尚未就绪，请稍后再试' });
      return;
    }
    const dayRecords = inSpace(timelineStore.readDay(this.selectedDate), this.spaceId);
    const payload = buildAiPayload(this.selectedDate, dayRecords);
    if (payload.records.length === 0) {
      promptAction.showToast({ message: '这一天没有需要 AI 整理的记录（或已全部处理）' });
      return;
    }
    const ids: string[] = [];
    for (const item of payload.records) {
      ids.push(item.id);
    }
    const candidates: ScheduleRecord[] = [];
    for (const record of dayRecords) {
      if (ids.indexOf(record.id) >= 0) {
        candidates.push(record);
      }
    }
    this.aiCandidates = candidates;
    this.aiSelected = ids;
    this.aiPanelDate = this.selectedDate;
    this.aiBusy = false;
    // 上一次的失败原因不带进新面板（否则一打开就顶着一条旧报错）
    this.aiPanelError = '';
    this.showAiPanel = true;
  }

  private isAiSelected(id: string): boolean {
    return this.aiSelected.indexOf(id) >= 0;
  }

  private toggleAi(id: string): void {
    if (this.isAiSelected(id)) {
      this.aiSelected = this.aiSelected.filter((item: string) => item !== id);
    } else {
      this.aiSelected = this.aiSelected.concat([id]);
    }
  }

  private selectAllAi(): void {
    if (this.aiSelected.length === this.aiCandidates.length) {
      this.aiSelected = [];
      return;
    }
    const ids: string[] = [];
    for (const record of this.aiCandidates) {
      ids.push(record.id);
    }
    this.aiSelected = ids;
  }

  private async runAi(): Promise<void>
  {
    let aiKey: string = '';
    let providerId: string = '';
    let model: string = '';
    let baseURL: string = '';

    if (this.aiBusy)
    {

      return;
    }
    if (this.aiSelected.length === 0) {
      promptAction.showToast({ message: '请至少选择一条记录' });
      return;
    }
    const dayRecords = inSpace(timelineStore.readDay(this.aiPanelDate), this.spaceId);
    const payload = buildAiPayload(this.aiPanelDate, dayRecords);
    const selected: AiPayload = { date: payload.date, records: [] };
    for (const item of payload.records) {
      if (this.isAiSelected(item.id)) {
        selected.records.push(item);
      }
    }
    if (selected.records.length === 0) {
      this.showAiPanel = false;
      promptAction.showToast({ message: '所选记录已不在待处理列表中，请重新打开面板' });
      this.reload();
      return;
    }
    this.aiBusy = true;
    try
    {
      const settings = await settingsStore.load(getContext(this) as common.UIAbilityContext);

      aiKey = settings.aiKey;
      providerId = settings.aiProviderId;
      model = settings.aiModel;
      baseURL = settings.aiBaseURL;
    } catch (error) {
      // 面板还开着：除了 toast，把原因留在面板里（toast 5 秒后消失，面板里的可复读）
      this.aiBusy = false;
      this.aiPanelError = `读取设置失败：${describeError(error)}`;
      promptAction.showToast({ message: `读取设置失败：${describeError(error)}` });
      return;
    }
    if (aiKey.trim().length === 0) {
      this.showAiPanel = false;
      this.aiBusy = false;
      promptAction.showToast({ message: '请先在设置页填写 AI 密钥', duration: 4000 });
      return;
    }

    // 新一轮开始：上一次的失败原因作废（成功/失败分支会各自重新决定它）
    this.aiPanelError = '';
    try {
      if (JSON.stringify(dayRecords) !== JSON.stringify(inSpace(timelineStore.readDay(this.aiPanelDate), this.spaceId)))
      {
        throw new Error('空间内的事项已变化，请重新选择');
      }
      const structured = await summarize(selected, aiKey, nowIso(), deviceTimeZone(), model, providerId, baseURL);
      const structuredById: Record<string, string> = {};
      const processedIds: string[] = [];
      for (const item of selected.records) {
        structuredById[item.id] = structured;
        processedIds.push(item.id);
      }
      const current: ScheduleRecord[] = inSpace(timelineStore.readDay(this.aiPanelDate), this.spaceId);
      const updated = applyAiResult(current, structuredById, processedIds);

      if (JSON.stringify(dayRecords) !== JSON.stringify(current))
      {
        throw new Error('空间内的事项已变化，请重新选择');
      }
      for (const record of updated) {
        if (processedIds.indexOf(record.id) >= 0) {
          // 保留原 ts（记录仍归属原日期文件），只追加 ai_structured / ai_processed 变化
          recordWriter.writeRecord(record);
        }
      }
      this.batchResult = structured;
      this.aiPanelError = '';
      this.aiResultVisible = true;
      this.showAiPanel = false;
      this.reload();
    } catch (error) {
      // toast 保留即时反馈；面板里的 ErrorState 负责「可复读 + 诊断 + 重试」
      this.aiPanelError = describeError(error);
      promptAction.showToast({ message: describeError(error), duration: 5000 });
    } finally {
      this.aiBusy = false;
    }
  }

  // ------------------------------------------------------------------ UI

  @Builder
  scopeButton(label: string, action: () => void)
  {
    Button(label)
      .height(TOUCH_MIN)
      .constraintSize({ minWidth: TOUCH_MIN })
      .padding({ left: SPACING.sm, right: SPACING.sm })
      .fontSize(TYPE.label)
      .maxFontScale(1.1)
      .fontColor($r('app.color.brand'))
      .backgroundColor($r('app.color.section_fill'))
      .borderRadius(CORNER.control)
      .onClick(action)
  }

  @Builder
  rangeField(end: boolean)
  {
    Column({ space: SPACING.xs })
    {
      Text(end ? '结束日期' : '开始日期')
        .fontSize(TYPE.meta)
        .fontColor($r('app.color.text_secondary'))
      Text(end ? this.draftTo : this.draftFrom)
        .fontSize(TYPE.label)
        .fontWeight(FontWeight.Medium)
        .maxFontScale(1.2)
        .fontColor($r('app.color.text_primary'))
    }
    .height(PRIMARY_HEIGHT)
    .layoutWeight(1)
    .borderRadius(CORNER.control)
    .backgroundColor(this.pickingEnd === end ? $r('app.color.selection_fill') : $r('app.color.section_fill'))
    .border({ width: this.pickingEnd === end ? 1 : 0, color: $r('app.color.brand') })
    .accessibilityGroup(true)
    .accessibilityText((end ? '结束日期 ' + this.draftTo : '开始日期 ' + this.draftFrom) +
      (this.pickingEnd === end ? '，正在选择' : ''))
    .focusable(true)
    .onClick(() =>
    {
      this.pickingEnd = end;
    })
  }

  @Builder
  ScopeBar()
  {
    Row({ space: SPACING.xs })
    {
      Text(this.dateLabel() + ' ▾')
        .height(TOUCH_MIN)
        .layoutWeight(this.rangeStart && this.rangeStart !== FIRST_DATE ? 1.35 : 1)
        .maxLines(this.rangeStart ? 2 : 1)
        .fontSize(TYPE.label)
        .minFontSize(12)
        .maxFontSize(TYPE.label)
        .fontWeight(this.allDates() ? FontWeight.Medium : FontWeight.Bold)
        .fontColor(this.allDates() ? $r('app.color.text_secondary') : $r('app.color.brand'))
        .backgroundColor(this.rangeStart && !this.allDates() ?
          $r('app.color.brand_soft') : $r('app.color.surface'))
        .textAlign(TextAlign.Center)
        .borderRadius(CORNER.control)
        .focusable(true)
        .accessibilityText('日期，' + this.dateLabel() + '。选择单日、时间范围或所有日期')
        .onClick(() => this.openDates())
      Divider()
        .vertical(true)
        .height(SPACING.lg)
        .color($r('app.color.section_stroke'))
      Text((this.timelineId ? timelineLabel(this.groups, this.timelineId) : '全部时间线') + ' ▾')
        .layoutWeight(1)
        .height(TOUCH_MIN)
        .fontSize(TYPE.label)
        .fontWeight(this.timelineId ? FontWeight.Bold : FontWeight.Medium)
        .fontColor(this.timelineId ? $r('app.color.timeline') : $r('app.color.text_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.Center)
        .padding({ left: SPACING.xs, right: SPACING.xs })
        .backgroundColor(this.timelineId ? $r('app.color.timeline_soft') : $r('app.color.surface'))
        .borderRadius(CORNER.control)
        .accessibilityText('筛选时间线，' + (this.timelineId ? timelineLabel(this.groups, this.timelineId) : '全部时间线'))
        .focusable(true)
        .onClick(() => this.loadTimelines())
      Text(this.searchVisible ? '收起' : (this.hasActiveFilter ? '筛选中' : '搜索'))
        .height(TOUCH_MIN)
        .constraintSize({ minWidth: TOUCH_MIN })
        .padding({ left: SPACING.xs, right: SPACING.xs })
        .maxFontScale(1.2)
        .fontSize(TYPE.meta)
        .fontColor(this.hasActiveFilter || this.searchVisible ? $r('app.color.brand') : $r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .focusable(true)
        .accessibilityText(this.searchVisible ? '收起搜索' :
          (this.hasActiveFilter ? '已筛选，编辑搜索条件' : '展开搜索和作者筛选'))
        .onClick(() => this.toggleSearch())
    }
    .width('100%')
    .padding(SPACING.xs)
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
    .visibility(this.showDatePicker || this.showTimelines ? Visibility.Hidden : Visibility.Visible)
  }

  @Builder
  DateChoice(label: string, mode: string, active: boolean)
  {
    Text((active ? '✓  ' : '') + label)
      .width('100%')
      .height(PRIMARY_HEIGHT)
      .fontSize(TYPE.body)
      .fontWeight(active ? FontWeight.Bold : FontWeight.Medium)
      .fontColor(active ? $r('app.color.brand') : $r('app.color.text_primary'))
      .backgroundColor(active ? $r('app.color.brand_soft') : $r('app.color.surface'))
      .borderRadius(CORNER.control)
      .padding({ left: SPACING.md })
      .focusable(true)
      .accessibilityText(label + (active ? '，已选中' : ''))
      .onClick(() => this.chooseDateMode(mode))
  }

  @Builder
  rangePicker()
  {
    Row({ space: SPACING.sm })
    {
      this.rangeField(false)
      this.rangeField(true)
    }
    .width('100%')
    if (this.draftTo < this.draftFrom)
    {
      Text('请选择不早于开始日的结束日期')
        .fontSize(TYPE.meta)
        .fontColor($r('app.color.warning'))
    }
    MonthCalendar({
      showFooter: false,
      markRevision: this.calendarRevision,
      loadMarks: (days: string[]): MonthMarks => this.monthMarks(days),
      value: this.pickingEnd ? this.draftTo : this.draftFrom,
      todayKey: localDateKey(new Date()),
      onPick: (dateKey: string): void => this.pickBoundary(dateKey),
      onClose: (): void => this.cancelRange()
    })
  }

  /** 在独立面板展示 MonthCalendar 月视图。面板标题切换日期方式，列表保留原滚动位置。 */
  @Builder
  DateBlock()
  {
    Column({ space: SPACING.sm })
    {
      Row({ space: SPACING.xs })
      {
        if (this.dateMenu)
        {
          Text('查看日期')
            .layoutWeight(1)
            .fontSize(TYPE.section)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
        }
        else
        {
          Text(this.rangePicking ? '时间范围 ▾' : '指定日期 ▾')
            .layoutWeight(1)
            .height(TOUCH_MIN)
            .fontSize(TYPE.section)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.brand'))
            .focusable(true)
            .accessibilityText('切换日期方式，当前' + (this.rangePicking ? '时间范围' : '指定日期'))
            .onClick(() =>
            {
              this.dateMenu = true;
            })
        }
        this.scopeButton('关闭', (): void => this.cancelRange())
      }
      .width('100%')
      if (this.dateMenu)
      {
        this.DateChoice('指定日期', 'day', !this.rangeStart)
        this.DateChoice('时间范围', 'range', !!this.rangeStart && !this.allDates())
        this.DateChoice('所有日期', 'all', this.allDates())
        if (this.rangeStart)
        {
          this.DateChoice('今天', 'today', false)
        }
      }
      else
      {
        Scroll()
        {
          Column({ space: SPACING.sm })
          {
            if (this.rangePicking)
            {
              this.rangePicker()
            }
            else
            {
              MonthCalendar({
                showFooter: false,
                markRevision: this.calendarRevision,
                loadMarks: (days: string[]): MonthMarks => this.monthMarks(days),
                value: this.selectedDate,
                todayKey: localDateKey(new Date()),
                onPick: (dateKey: string): void => this.pickDate(dateKey),
                onClose: (): void => this.cancelRange()
              })
            }
          }
          .width('100%')
        }
        .width('100%')
        .layoutWeight(1)
        .align(Alignment.TopStart)
        .scrollBar(BarState.Auto)
        if (this.rangePicking)
        {
          Button('应用范围')
            .height(TOUCH_MIN)
            .width('100%')
            .fontSize(TYPE.label)
            .fontColor($r('app.color.text_inverse'))
            .backgroundColor($r('app.color.brand_solid'))
            .borderRadius(CORNER.control)
            .onClick(() => this.applyRange(false))
        }
        else
        {
          Row()
          {
            this.scopeButton('前一天', (): void => this.shiftDate(-1))
            this.scopeButton('今天', (): void => this.goToday())
            this.scopeButton('后一天', (): void => this.shiftDate(1))
          }
          .width('100%')
          .justifyContent(FlexAlign.SpaceBetween)
        }
      }
    }
    .width('94%')
    .height(this.dateMenu ? 'auto' : '94%')
    .constraintSize({ maxWidth: 424, maxHeight: this.rangePicking ? 570 : 510 })
    .padding(SPACING.md)
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
  }

  @Builder
  TimelinePicker()
  {
    Column({ space: SPACING.sm })
    {
      Row({ space: SPACING.xs })
      {
        Text(this.renaming ? '重命名时间线' : '选择时间线')
          .layoutWeight(1)
          .fontSize(TYPE.section)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.timeline'))
        this.scopeButton(this.renaming ? '取消' : '关闭', (): void => this.closeTimelinePicker())
      }
      .width('100%')
      if (this.renaming)
      {
        Row({ space: SPACING.xs })
        {
          TextInput({ text: this.newName, placeholder: '时间线名称' })
            .layoutWeight(1)
            .height(TOUCH_MIN)
            .fontSize(FONT.body)
            .fontColor($r('app.color.text_primary'))
            .backgroundColor($r('app.color.control_fill'))
            .onChange((name: string): void =>
            {
              this.newName = name;
            })
          ActionButton({
            label: '保存',
            actionEnabled: this.newName.trim().length > 0,
            disabledReason: '请先输入时间线名称',
            onTap: (): void => this.renameTimeline()
          })
        }
        .width('100%')
      }
      else
      {
        Row({ space: SPACING.sm })
        {
          this.scopeButton(this.timelineId ? '全部时间线' : '✓ 全部时间线', (): void => this.selectTimeline(''))
          if (this.timelineId)
          {
            Text(timelineLabel(this.groups, this.timelineId))
              .layoutWeight(1)
              .fontSize(TYPE.label)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.timeline'))
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            this.scopeButton('重命名', (): void => this.startRename())
          }
        }
        .width('100%')
        Text('统计所有日期 · 选择后保留当前日期范围')
          .fontSize(TYPE.meta)
          .fontColor($r('app.color.text_secondary'))
        Column()
        {
          TimelineChooser({
            spaceId: this.spaceId,
            groups: this.groups,
            overview: true,
            progress: this.progress,
            selectedId: this.timelineId,
            onSelect: (id: string): void => this.selectTimeline(id)
          })
        }
        .width('100%')
        .layoutWeight(1)
      }
    }
    .width('92%')
    .height(this.renaming ? 'auto' : '80%')
    .constraintSize({ maxWidth: 520, maxHeight: 640 })
    .alignItems(HorizontalAlign.Start)
    .padding(SPACING.md)
    .backgroundColor($r('app.color.surface'))
    .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
    .borderRadius(CORNER.panel)
  }

  private railVisible(): boolean
  {
    return this.contentWidth >= NAV_RAIL_THRESHOLD;
  }

  private bottomNavigation(): boolean
  {
    return this.contentWidth < NAV_TOP_THRESHOLD;
  }

  private changeDestination(destination: HomeTab): void
  {
    this.showAuthors = false;
    this.showDatePicker = false;
    this.rangePicking = false;
    this.showTimelines = false;
    this.tab = destination;
    this.reload();
    if (destination === 'today')
    {
      this.loadSummary();
    }
  }

  private symbolColor(destination: HomeTab): Resource
  {
    return this.tab === destination ? $r('app.color.brand') : $r('app.color.text_secondary');
  }

  @Builder
  MenuSymbol(destination: HomeTab)
  {
    if (destination === 'today')
    {
      Column({ space: SPACING.xs })
      {
        Row()
          .width('100%')
          .height(2)
          .backgroundColor(this.symbolColor(destination))
        Row()
          .width(SPACING.sm)
          .height(SPACING.xs)
          .borderRadius(SPACING.xs)
          .backgroundColor(this.symbolColor(destination))
      }
      .width(22)
      .height(20)
      .padding({ top: SPACING.xs })
      .borderRadius(SPACING.xs)
      .border({ width: 2, color: this.symbolColor(destination) })
    }
    else
    {
      Column()
      {
        Column()
          .width(2)
          .height(6)
          .backgroundColor(this.symbolColor(destination))
        Row()
          .width(6)
          .height(2)
          .backgroundColor(this.symbolColor(destination))
      }
      .width(20)
      .height(20)
      .padding({ top: SPACING.xs, left: SPACING.sm })
      .alignItems(HorizontalAlign.Start)
      .borderRadius(CORNER.pill)
      .border({ width: 2, color: this.symbolColor(destination) })
    }
  }

  @Builder
  Destination(destination: HomeTab, label: string, scope: string)
  {
    Column({ space: SPACING.xs })
    {
      if (this.bottomNavigation() || this.railVisible())
      {
        this.MenuSymbol(destination)
      }
      Text(label)
        .fontSize(TYPE.label)
        .lineHeight(LEADING.label)
        .fontWeight(this.tab === destination ? FontWeight.Bold : FontWeight.Medium)
        .fontColor(this.symbolColor(destination))
        .maxLines(1)
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN })
    .justifyContent(FlexAlign.Center)
    .padding({ top: SPACING.sm, bottom: SPACING.sm })
    .borderRadius(CORNER.control)
    .backgroundColor(this.tab === destination ? $r('app.color.brand_soft') : $r('app.color.surface'))
    .focusable(true)
    .accessibilityGroup(true)
    .accessibilityText(label + '，' + scope + (this.tab === destination ? '，已选中' : ''))
    .onClick(() => this.changeDestination(destination))
  }

  @Builder
  ModeTabs()
  {
    Row({ space: SPACING.xs })
    {
      Column()
      {
        this.Destination('today', '全部', '所选日期')
      }
      .layoutWeight(1)
      Column()
      {
        this.Destination('pending', '未完成', '所有日期')
      }
      .layoutWeight(1)
    }
    .width('100%')
    .padding(SPACING.xs)
    .borderRadius(CORNER.panel)
    .backgroundColor($r('app.color.surface'))
  }

  @Builder
  NavigationRail()
  {
    Column({ space: SPACING.sm })
    {
      this.Destination('today', '全部', '所选日期')
      this.Destination('pending', '未完成', '所有日期')
    }
    .width(NAV_RAIL_WIDTH)
    .height('100%')
    .padding(SPACING.sm)
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
  }

  @Builder
  PrimaryAction()
  {
    Button('新建')
      .width(CREATE_WIDTH)
      .height(TOUCH_MIN)
      .fontSize(TYPE.body)
      .fontWeight(FontWeight.Bold)
      .backgroundColor($r('app.color.brand_solid'))
      .fontColor($r('app.color.text_inverse'))
      .borderRadius(CORNER.control)
      .accessibilityText(this.activeTimelineId() ? '在当前时间线新建日程' : '新建日程')
      .onClick(() => this.onNewTap())
  }

  /** 只显示当日汇总预览，完整内容通过查看全部打开。 */
  @Builder
  SummaryCard()
  {
    Column({ space: SPACING.xs })
    {
      if (this.aiBusy)
      {
        LoadingState({
          title: loadingText('AI 汇总'),
          detail: '正在汇总所选日期的日程',
          progress: -1,
          compact: true,
          onCancel: (): void => this.cancelAiWait()
        })
      }
      else if (this.summaryError.length > 0)
      {
        ErrorState({
          what: 'AI 汇总失败',
          why: redactSecrets(this.summaryError),
          next: '检查设置中的 AI 密钥和网络连接后重试',
          diagnostics: this.aiDiagnostics(),
          compact: true,
          onRetry: (): void =>
          {
            this.generateSummary();
          },
          onOpenSettings: null
        })
      }
      else if (!this.hasSummary())
      {
        EmptyState({
          compact: true,
          title: this.isToday() ? '今日 AI 汇总' : '当日 AI 汇总',
          detail: '',
          actionLabel: '生成汇总',
          onAction: (): void =>
          {
            this.generateSummary();
          }
        })
        Text('生成时会将当天日程文本发送给已配置的 AI 服务。')
          .fontSize(TYPE.meta)
          .lineHeight(LEADING.meta)
          .fontColor($r('app.color.text_secondary'))
      }
      else
      {
        Row({ space: SPACING.sm })
        {
          Column()
          {
            Text(this.isToday() ? '今日 AI 汇总' : '当日 AI 汇总')
              .fontSize(TYPE.label)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.accent'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(`更新于 ${this.summaryUpdatedAt}`)
              .fontSize(TYPE.meta)
              .fontColor($r('app.color.text_secondary'))
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          ActionButton({
            label: '更新汇总',
            variant: 'ghost',
            onTap: (): void =>
            {
              this.generateSummary();
            }
          })
        }
        .width('100%')
        Row({ space: SPACING.sm })
        {
          Column({ space: SPACING.xs })
          {
            Text(this.summaryHeadline)
              .fontSize(TYPE.body)
              .lineHeight(LEADING.body)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.summaryPoints.length > 0)
            {
              Text(this.summaryPoints[0])
                .fontSize(TYPE.meta)
                .fontColor($r('app.color.text_secondary'))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          Text('查看全部 ›')
            .fontSize(TYPE.label)
            .fontColor($r('app.color.accent'))
        }
        .width('100%')
        .padding({ top: SPACING.sm, bottom: SPACING.xs })
        .constraintSize({ minHeight: TOUCH_MIN })
        .border({ width: { top: DIVIDER }, color: $r('app.color.section_stroke') })
        .accessibilityGroup(true)
        .accessibilityText(this.summaryHeadline + '，查看全部 ' + this.summaryPointTotal.toString() + ' 条要点')
        .onClick(() =>
        {
          this.batchResult = '';
          this.aiResultVisible = true;
        })
      }
    }
    .width('100%')
    .padding({ left: SPACING.md, right: SPACING.md, top: SPACING.xs, bottom: SPACING.xs })
    .backgroundColor($r('app.color.accent_soft'))
    .borderRadius(CORNER.panel)
  }

  // ------------------------------------------------------------------ 搜索 / 筛选 / 撤销（UI）

  /** 作者筛选按需展开，切换作者只重算可见列表。 */
  @Builder
  SearchFilterBar() {
    Column({ space: SPACING.sm }) {
      Row({ space: SPACING.sm }) {
        TextInput({ text: this.queryText, placeholder: '搜索日程或作者' })
          .accessibilityText('搜索日程')
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_secondary'))
          .fontSize(TYPE.body)
          .placeholderFont({ size: TYPE.meta })
          .height(TOUCH_MIN)
          .backgroundColor($r('app.color.surface'))
          .borderRadius(CORNER.control)
          .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
          .padding({ left: SPACING.md, right: SPACING.md })
          .layoutWeight(1)
          .onChange((value: string) => {
            this.onQueryTextChange(value);
          })
        if (this.authorChips.length > 0)
        {
          Text(this.authorFilter.length > 0 ? this.authorFilter : (this.showAuthors ? '收起' : '作者 ▾'))
            .constraintSize({ minWidth: TOUCH_MIN, maxWidth: '27%' })
            .height(TOUCH_MIN)
            .maxLines(1)
            .fontSize(TYPE.label)
            .fontColor($r('app.color.brand'))
            .fontWeight(FontWeight.Medium)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center)
            .padding({ left: SPACING.sm, right: SPACING.sm })
            .backgroundColor(this.authorFilter.length > 0 || this.showAuthors
              ? $r('app.color.brand_soft') : $r('app.color.surface'))
            .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
            .borderRadius(CORNER.control)
            .accessibilityText((this.showAuthors ? '收起作者筛选 ' : '筛选作者 ') + this.authorFilter)
            .onClick(() =>
            {
              this.showAuthors = !this.showAuthors;
            })
        }
        if (this.queryText.length > 0 || this.authorFilter.length > 0)
        {
          ActionButton({
            label: '清空',
            actionEnabled: true,
            disabledReason: '',
            busy: false,
            variant: 'ghost',
            block: false,
            onTap: (): void => {
              this.resetFilters();
            }
          })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.showAuthors && this.authorChips.length > 0)
      {
        Scroll() {
          Row({ space: SPACING.sm }) {
            ForEach(
              this.authorChips,
              (author: string) => {
                Row() {
                  ActionButton({
                    label: author,
                    actionEnabled: true,
                    disabledReason: '',
                    busy: false,
                    variant: this.authorFilter === author ? 'primary' : 'ghost',
                    block: false,
                    onTap: (): void => {
                      this.pickAuthor(author);
                    }
                  })
                }
                .flexShrink(0)
              },
              (author: string) => `author-chip-${author}`
            )
          }
          .alignItems(VerticalAlign.Center)
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')
        .height(TOUCH_MIN)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  EmptyResults()
  {
    Column({ space: SPACING.sm })
    {
      Text(this.hasSearchWord ? '未找到匹配的日程' : '筛选后没有日程')
        .fontSize(TYPE.section)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      Text('更换关键词或清空上方筛选条件')
        .fontSize(TYPE.meta)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
    }
    .width('100%')
    .padding(SPACING.xl)
  }

  /**
   * 删除后的 5 秒撤销条：「已删除 · 标题」+「撤销（Ns）」。
   *
   * 只在 `undoId` 非空时渲染；到 0 自动消失（墓碑已落盘，超时不需要补写）。
   */
  @Builder
  UndoBar() {
    Row({ space: SPACING.sm }) {
      Text(`已删除 · ${this.undoTitle}`)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_primary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
        .textAlign(TextAlign.Start)
      ActionButton({
        label: `撤销（${this.undoSeconds()}s）`,
        actionEnabled: this.undoId.length > 0,
        disabledReason: '没有可撤销的删除',
        busy: false,
        variant: 'secondary',
        block: false,
        onTap: (): void => {
          this.undoDelete();
        }
      })
    }
    .width('100%')
    .padding({ left: SPACING.md, right: SPACING.sm })
    .backgroundColor($r('app.color.brand_soft'))
    .borderRadius(RADIUS.sm)
    .alignItems(VerticalAlign.Center)
  }

  /**
   * 唯一同步状态行（mod-auto-sync / mod-sync-ui-silence PHASE A）：`已同步 · HH:MM` /
   * `同步中…` / `失败：<typed 原因>`。**只读**：三态文案由 syncStatusStore 逐字给出，
   * 这里只负责显示与着色，文案一个字不改；用户不需要也不应该手动发起同步，
   * 所以失败态不再渲染手动同步重试点击控件（PHASE A 删除，能力仍保留给支持排障）。
   */
  @Builder
  SyncStatusRow() {
    Row({ space: SPACING.xs }) {
      Text(this.syncStatus.text)
        .fontSize(TYPE.meta)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor(this.syncStatus.state === 'synced'
          ? $r('app.color.accent')
          : (this.syncStatus.state === 'failed' ? $r('app.color.danger') : $r('app.color.text_secondary')))
        .layoutWeight(1)
        .maxLines(this.syncStatus.state === 'failed' ? 2 : 1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .layoutWeight(1)
    .constraintSize({ minHeight: LINE_HEIGHT.caption })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  DayHeader(section: DaySection)
  {
    Row({ space: SPACING.sm })
    {
      Text(section.label)
        .layoutWeight(1)
        .fontSize(TYPE.label)
        .lineHeight(LEADING.label)
        .fontWeight(FontWeight.Bold)
        .fontColor(section.day === this.referenceDay ? $r('app.color.brand') : $r('app.color.text_primary'))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(section.summary)
        .fontSize(TYPE.meta)
        .lineHeight(LEADING.meta)
        .fontColor($r('app.color.text_secondary'))
        .constraintSize({ maxWidth: '40%' })
        .maxLines(2)
      Text('›')
        .fontSize(TYPE.heading)
        .fontColor($r('app.color.brand'))
        .accessibilityLevel('no')
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN })
    .padding({ left: SPACING.md, right: SPACING.md, top: SPACING.xs, bottom: SPACING.xs })
    .backgroundColor(section.day === this.referenceDay ? $r('app.color.brand_soft') : $r('app.color.section_fill'))
    .accessibilityGroup(true)
    .accessibilityText(section.label + '，' + section.summary + '，查看当天')
    .focusable(true)
    .onClick(() => this.pickDate(section.day))
  }

  /** 列表行（两条断点共用；行自带 1vp 分割线，所以 List space 为 0）。 */
  @Builder
  ListRows() {
    List() {
      ForEach(
        this.visibleRecords,
        (item: ScheduleRecord, index: number) =>
        {
          ListItem()
          {
            Column()
            {
              if ((this.tab === 'pending' || this.rangeStart) && this.listDays[index]?.label)
              {
                this.DayHeader(this.listDays[index])
              }
              RecordRow({
                record: item,
                selected: this.selectedId === item.id,
                showDate: false,
                occurrenceDay: this.listDays[index]?.day || '',
                timelineName: this.listDays[index]?.timeline || '',
                timelineInScope: item.timelineId === this.activeTimelineId(),
                today: this.referenceDay,
                listWidth: this.masterDetail ? masterPaneWidth(this.contentWidth) : this.contentWidth,
                onMove: this.spaces.length > 1 ? (id: string): void => this.openSpaces(id) : null,
                onTimeline: (id: string): void =>
                {
                  this.openTimeline(id);
                },
                onToggle: (id: string, done: boolean) =>
                {
                  this.toggleDone(id, done);
                },
                onOpen: (id: string) =>
                {
                  this.onRowTap(id);
                },
                onDelete: (id: string) =>
                {
                  this.requestDelete(id);
                }
              })
            }
            .width('100%')
          }
        },
        (item: ScheduleRecord, index: number) =>
          `${index}|${this.rangeDates[index] || this.tab}|${item.id}|${item.ts}|${item.done ? '1' : '0'}|${this.rowReset}` +
          `|${this.listDays[index]?.label}|${this.listDays[index]?.summary}|${this.listDays[index]?.timeline}|${this.activeTimelineId()}`
      )
    }
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Auto)
  }

  @Builder
  TabEmpty() {
    Column({ space: SPACING.sm })
    {
      if (this.statusText.indexOf('失败') >= 0)
      {
        Text('下拉刷新后再试')
          .fontSize(TYPE.body)
          .fontColor($r('app.color.text_secondary'))
      }
      else if (!this.ready)
      {
        Text(loadingText('日程'))
          .fontSize(TYPE.body)
          .fontColor($r('app.color.text_secondary'))
      }
      else
      {
        Column()
        {
          this.MenuSymbol(this.tab)
        }
        .width(PRIMARY_HEIGHT)
        .height(PRIMARY_HEIGHT)
        .justifyContent(FlexAlign.Center)
        .backgroundColor($r('app.color.brand_soft'))
        .borderRadius(CORNER.pill)
        Text(this.emptyCopy())
          .fontSize(TYPE.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .textAlign(TextAlign.Center)
        Text(this.tab === 'pending' ? '切换到「全部」可查看已完成的日程' : '点下方「新建」添加日程')
          .fontSize(TYPE.meta)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
      }
    }
    .width('100%')
    .padding(SPACING.xl)
  }

  /** 列表区：有结果渲染行；无结果时先看筛选空态，再看 tab 空态。 */
  @Builder
  RecordList() {
    if (!this.ready || this.statusText.indexOf('失败') >= 0)
    {
      this.TabEmpty()
    }
    else if (this.visibleRecords.length > 0)
    {
      Column()
      {
        ForEach([this.rangePage], (page: number) =>
        {
          this.ListRows()
        }, (page: number): string => this.spaceId + '|' + this.spaces.length + '|' + this.tab + '|' +
          this.activeTimelineId() + '|' + this.rangeStart + '|' + this.rangeEnd + '|' + page.toString())
        if (this.rangePages > 1)
        {
          Row({ space: SPACING.sm })
          {
            Button('上一页')
              .height(TOUCH_MIN)
              .fontSize(TYPE.label)
              .enabled(this.rangePage > 0)
              .backgroundColor($r('app.color.section_fill'))
              .fontColor($r('app.color.brand'))
              .onClick(() => this.turnPage(-1))
            Text((this.rangePage + 1).toString() + ' / ' + this.rangePages.toString())
              .layoutWeight(1)
              .textAlign(TextAlign.Center)
              .fontSize(TYPE.meta)
              .fontColor($r('app.color.text_primary'))
            Button('下一页')
              .height(TOUCH_MIN)
              .fontSize(TYPE.label)
              .enabled(this.rangePage + 1 < this.rangePages)
              .backgroundColor($r('app.color.section_fill'))
              .fontColor($r('app.color.brand'))
              .onClick(() => this.turnPage(1))
          }
          .width('100%')
          .padding(SPACING.xs)
        }
      }
      .width('100%')
      .height('100%')
    } else if (this.hasSearchWord || this.hasActiveFilter) {
      this.EmptyResults()
    } else {
      this.TabEmpty()
    }
  }

  /**
   * 唯一的「下拉刷新 → 同步周期 → 重绘」列表包装（mod-fix-pull-refresh-shared）。
   *
   * CompactBody（竖屏真机渲染的那一栏）与 WideBody 左栏（横屏/宽屏）都只调用这一处，
   * 避免以后有人只给其中一栏补 Refresh、另一栏在真机上拉不动却没有测试发现。
   * 三态状态行由两栏各自的 SyncStatusRow() 负责，这里不重复渲染。
   * 布局纪律：Refresh 只包列表，外层 Column 仍是唯一 .layoutWeight(1) 加权兄弟，不新增固定高度。
   */
  @Builder
  RefreshableList() {
    Refresh({ refreshing: $$this.refreshing }) {
      this.RecordList()
    }
    .onRefreshing(() => {
      this.refreshing = true;
      this.onPullRefresh()
        .then(() => {
          this.refreshing = false;
        })
        .catch(() => {
          // 下游意外 reject 也必须复位转圈，不能让用户只能杀进程
          this.refreshing = false;
        });
    })
  }

  /** 宽屏/横屏右栏：三态（空 / 详情 / 编辑），内容限宽 720vp 居中便于阅读；支持下拉刷新。 */
  @Builder
  RightPane() {
    Refresh({ refreshing: $$this.paneRefreshing }) {
      Column() {
        if (this.paneMode === 'editor') {
          ForEach([this.editorSession], (session: number) =>
          {
            RecordEditorView({
              spaceId: this.spaceId,
              defaultTimelineId: this.editorTimelineId,
              listCompletion: this.listCompletion,
              onRegisterGuard: (probe: () => boolean, discard: () => void): void =>
              {
                this.discardEditor = discard;
              },
              recordId: this.editorRecordId,
              defaultDate: this.selectedDate,
              refreshTick: this.paneTick,
              onSaved: (record: ScheduleRecord) => {
                this.onEditorSaved(record);
              },
              onCancel: () => {
                this.onEditorCancel();
              },
              onDirtyChange: (dirty: boolean) => {
                this.editorDirty = dirty;
              }
            })
          }, (session: number): string => session.toString())
        } else {
          RecordDetailView({
            spaceId: this.spaceId,
            listCompletion: this.listCompletion,
            recordId: this.paneMode === 'detail' ? this.selectedId : '',
            refreshTick: this.paneTick,
            onEdit: () => {
              this.startEditSelected();
            },
            onDelete: () => {
              this.requestDelete(this.selectedId);
            }
          })
        }
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: LIST_MAX_WIDTH })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .onRefreshing(() => {
      this.paneRefreshing = true;
      this.onPullRefresh()
        .then(() => {
          // 编辑态且有未保存内容：不推进 paneTick，否则子组件重读会把草稿冲掉
          if (this.paneMode === 'editor' && this.editorDirty) {
            promptAction.showToast({ message: '列表已刷新；右栏有未保存内容，保持原样', duration: 3000 });
          } else {
            this.paneTick = this.paneTick + 1;
          }
          this.paneRefreshing = false;
        })
        .catch(() => {
          this.paneRefreshing = false;
        });
    })
  }

  /** 导航与底部操作固定，筛选摘要和汇总共用滚动区，月历在独立面板打开。 */
  @Builder
  CompactBody() {
    Column({ space: SPACING.sm })
    {
      if (!this.bottomNavigation())
      {
        this.ModeTabs()
      }
      Column({ space: SPACING.sm })
      {
        Scroll()
        {
          Column({ space: SPACING.sm })
          {
            if (this.tab === 'today')
            {
              this.ScopeBar()
            }
            if (this.tab === 'pending' || this.searchVisible)
            {
              this.SearchFilterBar()
            }
            if (this.tab === 'today' && !this.rangeStart && this.records.length > 0)
            {
              if (this.hasDailySource())
              {
                this.SummaryCard()
              }
            }
          }
          .width('100%')
        }
        .width('100%')
        .constraintSize({ maxHeight: '44%' })
        .scrollBar(BarState.Auto)
        .align(Alignment.TopStart)
        Column()
        {
          Column() {
            this.RefreshableList()
          }
          .width('100%')
          .layoutWeight(1)
          if (this.undoId.length > 0)
          {
            this.UndoBar()
          }
          Row({ space: SPACING.sm })
          {
            this.SyncStatusRow()
            this.PrimaryAction()
          }
          .width('100%')
          .padding(SPACING.sm)
          .backgroundColor($r('app.color.section_fill'))
          .border({ width: { top: DIVIDER }, color: $r('app.color.section_stroke') })
        }
        .width('100%')
        .layoutWeight(1)
        .backgroundColor($r('app.color.surface'))
        .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
        .borderRadius(CORNER.panel)
        .clip(true)
      }
      .width('100%')
      .layoutWeight(1)
      if (this.bottomNavigation())
      {
        this.ModeTabs()
      }
    }
    .width('100%')
    .height('100%')
  }

  /** 宽屏给编辑栏保留操作空间，达到侧栏宽度后再把导航移到左侧。 */
  @Builder
  WideBody() {
    Row({ space: SPACING.md })
    {
      if (this.railVisible())
      {
        this.NavigationRail()
      }
      Column({ space: SPACING.sm })
      {
        if (!this.railVisible())
        {
          this.ModeTabs()
        }
        Scroll()
        {
          Column({ space: SPACING.sm })
          {
            if (this.tab === 'today')
            {
              this.ScopeBar()
            }
            if (this.tab === 'pending' || this.searchVisible)
            {
              this.SearchFilterBar()
            }
            if (this.tab === 'today' && !this.rangeStart && this.records.length > 0)
            {
              if (this.hasDailySource())
              {
                this.SummaryCard()
              }
            }
          }
          .width('100%')
        }
        .width('100%')
        .constraintSize({ maxHeight: '44%' })
        .scrollBar(BarState.Auto)
        .align(Alignment.TopStart)
        Column()
        {
          Column() {
            this.RefreshableList()
          }
          .width('100%')
          .layoutWeight(1)
          if (this.undoId.length > 0)
          {
            this.UndoBar()
          }
          Row({ space: SPACING.sm })
          {
            this.SyncStatusRow()
            this.PrimaryAction()
          }
          .width('100%')
          .padding(SPACING.sm)
          .backgroundColor($r('app.color.section_fill'))
          .border({ width: { top: DIVIDER }, color: $r('app.color.section_stroke') })
        }
        .width('100%')
        .layoutWeight(1)
        .backgroundColor($r('app.color.surface'))
        .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
        .borderRadius(CORNER.panel)
        .clip(true)
      }
      .width(masterPaneWidth(this.contentWidth))
      .height('100%')

      Divider()
        .vertical(true)
        .strokeWidth(DIVIDER)
        .color($r('app.color.section_stroke'))
        .height('100%')

      Column()
      {
        this.RightPane()
      }
      .layoutWeight(1)
      .height('100%')
      .constraintSize({ minWidth: 360 })
      .alignItems(HorizontalAlign.Center)
      .padding(SPACING.md)
      .backgroundColor($r('app.color.surface'))
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
      .borderRadius(CORNER.panel)
    }
    .width('100%')
    .height('100%')
    .alignItems(VerticalAlign.Top)
  }

  /** AI 汇总候选面板（保留逐条勾选与全选/全不选）。 */
  @Builder
  AiPanel() {
    Column({ space: SPACING.md }) {
      Row() {
        Text('选择日程')
          .layoutWeight(1)
          .fontSize(TYPE.section)
          .lineHeight(LEADING.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
        ActionButton({
          hardDisabled: this.aiBusy,
          label: this.aiSelected.length === this.aiCandidates.length ? '全不选' : '全选',
          actionEnabled: this.aiCandidates.length > 0,
          disabledReason: '没有可勾选的记录',
          busy: false,
          variant: 'ghost',
          block: false,
          onTap: (): void => {
            this.selectAllAi();
          }
        })
      }
      .width('100%')

      Text(`${this.aiPanelDate} · 已选 ${this.aiSelected.length} / ${this.aiCandidates.length} 条`)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')

      List({ space: SPACING.sm })
      {
        ListItem()
        {
          Text('仅发送勾选的日程文本。AI 返回后，同一份整理结果会写入每条所选日程。')
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.accent'))
            .padding(SPACING.sm)
            .backgroundColor($r('app.color.accent_soft'))
            .borderRadius(CORNER.control)
        }
        if (this.aiPanelError.length > 0)
        {
          ListItem()
          {
            ErrorState({
              compact: true,
              what: 'AI 生成失败',
              why: redactSecrets(this.aiPanelError),
              next: '检查设置中的 AI 密钥和网络连接后重试',
              diagnostics: this.aiDiagnostics(),
              onRetry: (): void =>
              {
                this.runAi();
              },
              onOpenSettings: null
            })
          }
        }
        ForEach(
          this.aiCandidates,
          (item: ScheduleRecord) => {
            ListItem() {
              Row({ space: SPACING.sm }) {
                Checkbox({ name: `ai-${item.id}` })
                  .select(this.isAiSelected(item.id))
                  .enabled(!this.aiBusy)
                  .accessibilityText(item.title.length > 0 ? item.title : '未命名日程')
                  .selectedColor($r('app.color.brand'))
                  .width(TOUCH_MIN)
                  .height(TOUCH_MIN)
                  .onChange(() => {
                    this.toggleAi(item.id);
                  })
                Column({ space: SPACING.xs }) {
                  Text(item.title.length > 0 ? item.title : '(未命名日程)')
                    .fontSize(FONT.body)
                    .lineHeight(LINE_HEIGHT.body)
                    .fontColor($r('app.color.text_primary'))
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                  Text(item.body.length > 0 ? item.body : '（无正文，将使用原始识别文本）')
                    .fontSize(FONT.caption)
                    .lineHeight(LINE_HEIGHT.caption)
                    .fontColor($r('app.color.text_secondary'))
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
              }
              .width('100%')
              .padding({ top: SPACING.xs, bottom: SPACING.xs })
            }
          },
          (item: ScheduleRecord) => `${item.id}|${this.isAiSelected(item.id) ? '1' : '0'}`
        )
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Auto)

      if (this.aiSelected.length === 0) {
        // 一条都没勾选：界面上的空态（toast 只有几秒，回头看不到「为什么生成按钮不动」）
        EmptyState({
          compact: true,
          title: '还没有选择记录',
          detail: '勾选要发给模型的记录，至少一条',
          actionLabel: '全选',
          onAction: (): void => {
            this.selectAllAi();
          }
        })
      }

      Row({ space: SPACING.sm }) {
        // 「取消」是面板级关闭（不是 Text 当按钮），形态与主操作不同档：保留原 48vp 次按钮，
        // 主操作换成 ActionButton（本批要求它走 `busy` 形态）；两者高度差 8vp 是刻意不改的既有外观。
        Button('取消')
          .layoutWeight(1)
          .height(PRIMARY_HEIGHT)
          .fontSize(FONT.body)
          .backgroundColor(Color.Transparent)
          .fontColor($r('app.color.text_secondary'))
          .borderRadius(RADIUS.sm)
          .onClick(() => {
            this.showAiPanel = false;
          })
          .enabled(!this.aiBusy)
        Column() {
          ActionButton({
            label: '开始汇总',
            actionEnabled: this.aiSelected.length > 0,
            disabledReason: '请至少选择一条记录',
            busy: this.aiBusy,
            variant: 'primary',
            block: true,
            onTap: (): void => {
              this.runAi();
            }
          })
        }
        .layoutWeight(1)
      }
      .width('100%')

      if (this.aiBusy) {
        Text('正在整理已选日程…')
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.brand'))
      }
    }
    .width('92%')
    .height('88%')
    .constraintSize({ maxWidth: 680, maxHeight: 720 })
    .padding(SPACING.lg)
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
  }

  /** AI 结果面板。 */
  @Builder
  AiResultPanel() {
    Column({ space: SPACING.md }) {
      Row() {
        Text(this.batchResult.length > 0 ? '批量整理' : '每日汇总')
          .layoutWeight(1)
          .fontSize(TYPE.section)
          .lineHeight(LEADING.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
        ActionButton({
          label: this.batchResult.length > 0 ? '重选' : '批量整理',
          actionEnabled: true,
          disabledReason: '',
          busy: false,
          variant: 'ghost',
          block: false,
          onTap: (): void => {
            // 逐条取消勾选的入口：关掉结果、回到候选面板
            this.aiResultVisible = false;
            this.openAiPanel();
          }
        })
        ActionButton({
          label: '关闭',
          actionEnabled: true,
          disabledReason: '',
          busy: false,
          variant: 'ghost',
          block: false,
          onTap: (): void => {
            this.aiResultVisible = false;
          }
        })
      }
      .width('100%')

      Scroll() {
        Text(this.batchResult.length > 0 ? this.batchResult : this.aiResultText)
          .fontSize(TYPE.body)
          .lineHeight(LEADING.body)
          .copyOption(CopyOptions.LocalDevice)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .textAlign(TextAlign.Start)
      }
      .layoutWeight(1)
      .width('100%')

      Text(this.batchResult.length > 0 ? '整理结果已保存到所选日程，识别原文已保留。' : '每日汇总独立保存。批量整理可将结果写入所选日程。')
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
    }
    .width('92%')
    .height('88%')
    .constraintSize({ maxWidth: 680, maxHeight: 720 })
    .padding(SPACING.lg)
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      PageLayout({
        homeHeader: true,
        pickerOpen: this.showDatePicker || this.showTimelines,
        homeSpace: this.spaceName(),
        onSpace: (): void => this.openSpaces(''),
        title: this.pageTitle(),
        subtitle: this.subtitleText(),
        headerActionTwo: '⚙ 设置',
        onHeaderActionTwo: () =>
        {
          router.pushUrl({ url: 'pages/Settings' }).catch(() =>
          {
            promptAction.showToast({ message: '暂时无法打开设置' });
          });
        },
        onBreakpointChange: (breakpoint: string, widthVp: number) => {
          this.breakpoint = breakpoint;
          this.contentWidth = widthVp;
          // 主从门槛按内容宽算（≥840vp）；竖屏平板/手机一律单列
          this.masterDetail = isMasterDetailWidth(widthVp);
        }
      }) {
        if (this.masterDetail) {
          this.WideBody()
        } else {
          this.CompactBody()
        }
      }

      if (this.showDatePicker)
      {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor($r('app.color.scrim'))
          .onClick(() => this.cancelRange())
        this.DateBlock()
      }
      else if (this.showTimelines)
      {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor($r('app.color.scrim'))
          .onClick(() => this.closeTimelinePicker())
        this.TimelinePicker()
      }
      if (this.showSpaces)
      {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor($r('app.color.scrim'))
          .onClick(() =>
          {
            this.showSpaces = false;
          })
        SpacePicker({
          active: this.spaceId,
          spaces: this.spaces,
          moving: this.movingId.length > 0,
          unlinking: this.unlinking,
          onClose: (): void =>
          {
            this.showSpaces = false;
          },
          onChoice: (id: string): void => this.chooseSpace(id)
        })
      }
      if (this.showAiPanel || this.aiResultVisible) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor($r('app.color.scrim'))
          .onClick(() => {
            if (!this.aiBusy) {
              this.showAiPanel = false;
              this.aiResultVisible = false;
            }
          })
      }
      if (this.showAiPanel) {
        this.AiPanel()
      }
      if (this.aiResultVisible) {
        this.AiResultPanel()
      }
    }
    .width('100%')
    .height('100%')
  }
}
