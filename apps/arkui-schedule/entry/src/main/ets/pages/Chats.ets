/**
 * 云端对话 · 会话列表（内容只读；每条会话可单条删除；两段都能新建）。
 *
 * 数据源：同步仓库工作副本里的 `chats/index.jsonl` + `chat-declarations/<tab-id>.json`（见
 * `services/chatStore.ets` 与 `docs/CHAT-SYNC.md` §2.4）。页面做六件事：按投影 preset 分段
 * （`filterBySegment`，不读 index 的 `kind`）、搜索（`filterChats`）、按更新时间排序（`sortChats`）、
 * 点行跳只读详情、**逐行**「删除」打开确认 sheet（mod-app-chat-hide）、「新建电脑端会话」打开输入 sheet（b35 / b40）。
 *
 * 新建走的是**声明**（b40，`docs/CHAT-DECLARATION.md` §3）：`submitCreate()` 只调
 * `services/chatDeclarationStore.declare(title, kind)` 写一个 `chat-declarations/<tab-id>.json`；
 * 本页**不写** `chats/**`，也不等任何回执——设计没有回执文件；会话最终只能由宿主（电脑）在后续同步里
 * 按 `kind` 选预设铸造出来，平板这一侧证明不了那件事，所以列表行只陈述模型里那一句
 * `DECLARED_DETAIL`（b46 措辞），不代它承诺落地。
 * 声明行由 `chatStore.listChats()` 的合并直接出现在本页列表里，因此弹层里**没有**第二份
 * 「待建会话」列表，也没有逐行撤回（一条声明是写者自己的追加，界面不给撤回的错觉）。
 *
 * 种类在弹层里显式选择（`官方对话` / `Dots 模式`，复用共享的预设显示名常量）：b35 的创建路径固定写
 * `chat` 预设，那时在 dots 段给同一个按钮就是骗人；b40 起 `kind` 随声明写进仓库、电脑端按 `kind`
 * 映射预设，两段都成立，所以新建按钮两段都渲染（**恰好一个**入口），默认种类 = 当前分段。
 *
 * 删除入口的形状是刻意的：`ChatRow` 内一行一个 `ActionButton`，`askHide(id)` 只接这一行的
 * 单个 id 字符串并写进单个 `@State pendingId`；没有长按、没有滑动、没有多选 / 批量 API，
 * 所以一次确认永远只隐藏一条会话。sheet 文案逐字来自 `chatHidePlanOf()`；确认失败时
 * `confirmHide()` 无条件重读索引，不保留本地乐观隐藏（索引是唯一真相）。两个 sheet（删除确认 / 新建）
 * 共用**一个** `bindSheet`，由 `ActiveSheet()` 按当前开关二选一，不会叠出两层弹层。
 *
 * 顶部「官方对话 | Dots 模式」两段共用同一份列表、搜索、三态与下拉刷新：切换只重算
 * `visibleChats`，不重读磁盘也不丢数据（`docs/CLOUD-CHAT-AND-DOTS.md` §2）。首页两个入口
 * 经 `kind` 路由参数预选分段；两段都已有空态与列表，dots 行与云端行一样进只读详情 `pages/ChatDetail.ets`。
 *
 * 页面骨架走 `PageLayout`（`docs/UI-DESIGN.md` §4）：标题栏返回按钮、白底无卡片、
 * 颜色只用 `$r('app.color.*')`、字号只用 `FONT`、触控目标 ≥ `TOUCH_MIN`。
 * **首页页头不动**（仍只有「今天 / ⚙ 设置」）：本页入口在「设置 → 云端对话」。
 *
 * **no config surface**（mod-cloud-chat-no-config-note）：云端会话直接复用「设置 → 同步仓库」的 Git
 * 配置；本页没有独立设置面，不渲染配置行或机制说明段落；空态只陈述事实，配置仓库仍是前提但不是下一步按钮。
 *
 * 三种非常规状态（`docs/CHAT-APP.md` 逐字记录，`docs/STATE-UI.md` §4 组件化）：
 * - **加载中**：`LoadingState`（行内紧凑档），3 秒后可取消——取消只停止「等待」，后台读文件可能仍会完成；
 * - **空态**（`chats/index.jsonl` 与 `chat-declarations/` 都没有可读行，`ok:true`）：只讲事实——先在设置里配置仓库；官方对话可以在本页新建，内容会随后台同步到达；电脑上以「官方对话」新建的会话也会同步过来；本页显示上次读取到的同步结果；Dots 模式会话也可以在本页新建（在新建弹层里选「Dots 模式」），内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。按产品规则不渲染同步 / 导出按钮，也不是一句「暂无数据」；
 * - **错误态**（读文件失败，`ok:false`）：`ErrorState` 三段式 + 诊断行 + 「重试」/「去设置」；
 * - **无匹配**（有会话但搜索词没命中）：提示清空搜索词，与「空态」区分开。
 *
 * 旋转/切页：数据全在 `@State` 里，`aboutToAppear()` 读一次；`onPageShow()` 每次页面显示再 `reload()` 一次；
 * 下拉 `onRefreshing()` 走 `pullAndReload()`——先跑与自动周期同一条 v2 周期（单飞协调器
 * `globalRefreshCoordinator` + `syncProtocolStore.runConfiguredCycle()`），再 `reload()`。两次读取都只读本地
 * `chats/index.jsonl` 投影，不承诺时效性；若本页发起的周期仍在飞行，回到本页时这次读取可能早于其落地，
 * 因此空态只陈述读到的是上次结果，不承诺回到本页就能看到最新数据，也不写「最近一次」。
 */
import { promptAction, router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { loadingText } from '../common/copy';
import { APP_VERSION } from '../common/version';
import { chatSummaryLine, filterBySegment, filterChats, groupChatsByTime, sortChats } from '../model/chatList';
import type { ChatIndexEntry, ChatKind, ChatTimeGroup } from '../model/chatList';
import { KIND_LABEL_CLOUD, KIND_LABEL_DOTS } from '../model/chatConversation';
import { chatHidePlanOf, hideReasonOf } from '../model/chatHide';
import type { ChatHidePlan } from '../model/chatHide';
import { formatDiagnostics } from '../model/stateView';
import type { DiagnosticsInput } from '../model/stateView';
import { chatStore } from '../services/chatStore';
import type { ChatListResult, HideOutcome } from '../services/chatStore';
import { chatDeclarationStore } from '../services/chatDeclarationStore';
import { DECLARED_DETAIL, DECLARED_KIND_DOTS } from '../model/chatDeclaration';
import type { DeclarationKind } from '../model/chatDeclaration';
import { describeError } from '../services/scheduleStore';
// mod-app-refresh-v2-path：下拉与自动周期共用同一把单飞闸（不再走 v1 syncController.pullNow）。
import { globalRefreshCoordinator } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
import { syncProtocolStore } from '../services/syncProtocolStore';
import { bindBridgeRunner } from '../services/gitRunner';
import { syncStatusStore } from '../services/syncStatusStore';
import { ActionButton } from '../components/ActionButton';
import { ChatCreateSheet } from '../components/ChatCreateSheet';
import { PageLayout } from '../components/PageLayout';
import { EmptyState } from '../components/state/EmptyState';
import { ErrorState } from '../components/state/ErrorState';
import { LoadingState } from '../components/state/LoadingState';
import { DIVIDER, FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';

/** 宽屏下内容最大宽度（vp）：单条会话行横跨宽屏会很难读。 */
const CONTENT_MAX_WIDTH: number = 720;

/** 诊断行里的错误码（列表读取失败）：固定值，便于用户反馈时检索。 */
const CHAT_LIST_ERROR_CODE: string = 'CHAT_LIST';

/**
 * 官方对话段空态：只讲事实——配置仓库 + 本页可新建（写声明文件，内容随后台同步到达）+ 电脑上以「官方对话」新建也会同步过来 + 本页显示上次读取到的同步结果；没有同步 / 导出按钮。
 *
 * b46 措辞：句子不能说成电脑在替用户创建——那样本页看起来是在等 PC 同意；现在说的是本页先建好、
 * 内容随后台同步到达，电脑只是**额外的来源**（下一句保留），不是前置条件。
 */
const EMPTY_CLOUD_TITLE: string = '还没有官方对话';
const EMPTY_CLOUD_DETAIL: string =
  '先在设置里配置仓库；官方对话可以在本页新建，内容会随后台同步到达；电脑上以「官方对话」新建的会话也会同步过来；本页显示上次读取到的同步结果。';
/**
 * Dots 模式段空态：两条创建路径（本页新建弹层选「Dots 模式」/ 电脑上以 Dots 模式新建）+ 只读现状（没有假的输入框、没有按钮，也不承诺发指令）。
 *
 * b46 措辞：「声明」是仓库里的实现词，不该出现在给用户看的句子里；现在直说两处都能新建，
 * 且内容随后台同步到达，电脑仍是额外来源，不是门槛。
 */
const EMPTY_DOTS_TITLE: string = '还没有 Dots 模式';
const EMPTY_DOTS_DETAIL: string =
  'Dots 模式会话也可以在本页新建（在新建弹层里选「Dots 模式」），内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。';

/** 错误态文案：为什么失败由 `errorText` 运行时给。 */
const ERROR_WHAT: string = '读取会话列表失败';
const ERROR_NEXT: string = '先确认本机拉取过同步仓库（设置 → 同步 → 立即同步）';

/** 兜底失败句（与 store 的 typed 写失败文案同一句；store 对页面永不抛，这里只是 belt）。 */
const WRITE_FAILED: string = '声明没有写成功，没有创建任何东西';

@Entry
@Component
struct Chats {
  /** 顶部分段：cloud = 官方对话（默认左），dots = Dots 模式。 */
  @State kind: ChatKind = 'cloud';
  /** 全部会话（已按更新时间倒序，含两段；分段只在渲染前过滤）。 */
  @State chats: ChatIndexEntry[] = [];
  /** 当前渲染的列表（= `chats` 过一遍搜索词）。 */
  @State visibleChats: ChatIndexEntry[] = [];
  /** 搜索框原始输入。 */
  @State queryText: string = '';
  /** 读取失败原因；空串 = 无错误。 */
  @State errorText: string = '';
  /** 首次读取中（决定「正在读取…」提示，不阻塞后续刷新）。 */
  @State loading: boolean = true;
  /** 下拉刷新状态（`Refresh` 组件 `$$` 双向绑定）。 */
  @State refreshing: boolean = false;

  // ---- mod-app-chat-hide：逐行删除（单 id，无批量状态） ----
  /** 正在确认的**单条**会话 id（空串 = 没有待确认项）；不存在 id 数组 / 多选集合。 */
  @State pendingId: string = '';
  /** 确认 sheet 文案（纯模型唯一来源，页面不拼规则）。 */
  @State hidePlan: ChatHidePlan = chatHidePlanOf();
  /** 确认 sheet 开关（`bindSheet` 唯一入口）。 */
  @State showHideSheet: boolean = false;
  /** 删除进行中：重复点击不产生第二次写。 */
  @State hiding: boolean = false;
  /** 失败说明（空串 = 不显示）；成功只 toast，不在这里声称跨设备已一致。 */
  @State hideHint: string = '';

  // ---- b40：新建声明（输入框与种类选择在 `components/ChatCreateSheet`；两段都能建） ----
  /** 声明写入进行中（重复点击不产生第二次写；弹层按钮同时转忙碌）。 */
  @State creating: boolean = false;
  /** 失败原因（模型的 typed 中文句；空串 = 不显示，弹层保持打开）。 */
  @State createReason: string = '';
  /** 新建弹层开关（与删除确认共用同一个 `bindSheet`，见 `ActiveSheet()`）。 */
  @State showCreateSheet: boolean = false;

  /** 页面是否已销毁（异步回调回来时不再 setState）。 */
  private disposed: boolean = false;

  aboutToAppear(): void {
    chatStore.prepare(getContext(this) as common.UIAbilityContext);
    // 首页双格条经路由参数预选分段；没有参数 / 坏参数都留在默认 cloud 段。
    this.kind = this.readKindParam();
    this.reload();
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  /**
   * 从详情页返回 / 从设置页回来：重读一次（文件很便宜，比让用户怀疑「怎么没更新」划算）。
   *
   * b40：只要**一次**重读。声明行与电脑导出回来的会话都来自 `chatStore.listChats()`
   * （前者由 `model/chatList.mergeDeclaredRows` 合并），所以没有第二个「待建」区块要跟着刷新。
   */
  onPageShow(): void {
    if (!this.disposed) {
      this.reload();
    }
  }

  // ------------------------------------------------------------------ 数据

  /** 读路由参数 `kind`；只认 `dots`，其它一律回落默认 `cloud`（与 ChatDetail 的读法一致）。 */
  private readKindParam(): ChatKind {
    try {
      const params = router.getParams() as Record<string, string>;
      if (params === undefined || params === null) {
        return 'cloud';
      }
      return params['kind'] === 'dots' ? 'dots' : 'cloud';
    } catch (error) {
      return 'cloud';
    }
  }

  /** 读 `chats/index.jsonl` → 排序 → 分段 → 搜索过滤。失败只落 `errorText`，不抛。 */
  private async reload(): Promise<void> {
    this.errorText = '';
    try {
      const result: ChatListResult = await chatStore.listChats();
      if (this.disposed) {
        return;
      }
      if (!result.ok) {
        this.chats = [];
        this.visibleChats = [];
        this.errorText = result.reason === undefined ? '读取会话列表失败' : result.reason;
        this.loading = false;
        return;
      }
      this.chats = sortChats(result.entries, 'updated');
      this.applyQuery();
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.chats = [];
      this.visibleChats = [];
      this.errorText = `读取会话列表失败：${describeError(error)}`;
    }
    this.loading = false;
  }

  /**
   * 重新按分段 + 搜索词过滤（只算内存，不重读磁盘；切段不丢数据）。
   * 分段只认准入时由 session.jsonl 投影派生的 `preset`，**不认 index.jsonl 的 `kind`**：
   * 两者冲突时投影胜出，工作种类无论索引怎么写都进不了任何一段。
   */
  private applyQuery(): void {
    this.visibleChats = filterChats(filterBySegment(this.chats, this.kind), this.queryText);
  }

  // ---------------------------------------------------------- 新建声明（b40，两段都能建）

  /**
   * 提交一次声明：`declare(title, kind)` 写共享仓库里的 `chat-declarations/<tab-id>.json`
   * （内部注记：声明文件只是一次请求，会话由宿主在后续同步里按 `kind` 物化；本页的行不等这件事），
   * 成功后关弹层、切到所选种类那一段并重读会话列表
   * （声明行立刻出现在列表里，不必等一次 pull）；失败把模型的 typed 原因留在弹层里（不关、不 toast）。
   *
   * 不判设备标识：声明不带 `deviceId`（`model/chatDeclaration` 的七个键里没有它），
   * 所以「先完成设备标识设置」在声明路径上不成立，按钮不再拿它当门槛。
   */
  private async submitCreate(title: string, kind: DeclarationKind): Promise<void> {
    if (this.creating) {
      return;
    }
    this.creating = true;
    this.createReason = '';
    try {
      const outcome = await chatDeclarationStore.declare(title, kind);
      if (outcome.ok) {
        this.showCreateSheet = false;
        // 声明的种类决定了这一行落在哪一段：切到那一段，用户才看得到刚写下的声明行
        // （否则「选了 dots、停在云端段」会让刚刚成功的操作看起来什么都没发生）。
        this.kind = kind === DECLARED_KIND_DOTS ? 'dots' : 'cloud';
        // 成功提示与列表行的现状句逐字同一份（`DECLARED_DETAIL`，b46 措辞）。
        promptAction.showToast({ message: DECLARED_DETAIL });
        this.creating = false;
        this.reload();
        return;
      }
      this.createReason = outcome.reason;
    } catch (error) {
      // store 对页面永不抛；兜底也只给同一句 typed 失败文案，不带原始错误。
      this.createReason = WRITE_FAILED;
    }
    this.creating = false;
  }

  /**
   * 下拉刷新：跑一次与自动周期**同一条** v2 周期（fetch → 门禁 → 并集 → 落盘 → commit → push），
   * 然后重读本地会话索引。
   *
   * mod-app-refresh-v2-path：旧实现调 v1 `syncController.pullNow()`（GitSyncService），那条通道只拉
   * 设备私有目录、不做 union / commit / push，电脑上刚导出的 `chats/**` 并不由它收敛——页面拿到的
   * 「成功」和它显示的列表不是同一条链。现复用 `globalRefreshCoordinator.runOnce`（与冷启动 /
   * 回前台 / 首页下拉同一把单飞闸），下拉不会与首页周期撞车，也不会起第二个 commit。
   *
   * 桥没就绪 / 仓库没配置时**不报错**、也不弹第二个 toast：周期自己返回 typed 结果（由三态行显示），
   * 本页只重读本地已有内容——列表页不能因为「同步没配好」就整页不可用。
   */
  private async pullAndReload(): Promise<void> {
    try {
      bindBridgeRunner(getContext(this) as common.UIAbilityContext);
      await globalRefreshCoordinator.runOnce({
        markSyncing: (): void => {
          syncStatusStore.setSyncing();
        },
        runCycle: async (): Promise<RefreshCycleResult | null> => {
          return await syncProtocolStore.runConfiguredCycle();
        }
      });
    } catch (error) {
      // 只有协调器自身抛错（配置判据 / 钩子）才走到这里；周期失败是 typed 结果，不在这里 toast。
      if (!this.disposed) {
        promptAction.showToast({ message: `同步失败：${describeError(error)}`, duration: 3000 });
      }
    }
    // 下拉跑完周期后，声明文件与电脑导出回来的会话都可能已经落地：这一次重读就够
    // （b40 起没有第二个「待建」区块要跟着刷新）。
    await this.reload();
  }

  /**
   * 停止等待（`LoadingState.onCancel`）：只把本页的等待状态收掉，并诚实说明后台可能仍在读。
   *
   * **不**清 `chats`：已经读出来的列表不变；`errorText` 清空后如果仍然空，会落到空态（有出路）。
   */
  private stopWaiting(): void {
    this.loading = false;
    this.errorText = '';
    promptAction.showToast({ message: '已停止等待：稍后可下拉刷新重试' });
  }

  /** 诊断行（`docs/STATE-UI.md` §4.3）：版本 / 设备 / 错误码 / 时间；设备 id 本页没有 → 兜底「未登记」。 */
  private diagnosticsText(errorCode: string): string {
    const input: DiagnosticsInput = {
      version: APP_VERSION,
      deviceId: '',
      errorCode: errorCode,
      timestamp: Date.now()
    };
    return formatDiagnostics(input);
  }

  /** 进只读详情：只传 `id`（会话内容由详情页自己读，参数不会被长文本撑爆）。 */
  private openDetail(id: string): void {
    const params: Record<string, string> = { 'id': id };
    router.pushUrl({ url: 'pages/ChatDetail', params: params }).catch((error: Error) => {
      promptAction.showToast({ message: `打开会话失败：${describeError(error)}` });
    });
  }

  // ---------------------------------------------------------- 逐行删除（mod-app-chat-hide）

  /**
   * 第一步：某一行的「删除」按钮只把**那一行**的 id 交给 sheet，不写任何数据。
   * 入参是单个 `string`，没有数组 / 批量入口；`hiding` 时忽略重复点击。
   */
  private askHide(id: string): void {
    if (this.hiding || id.length === 0) {
      return;
    }
    // 两个弹层共用一个 bindSheet：先收起新建 sheet，避免「确认删除」压在输入框上。
    this.showCreateSheet = false;
    this.pendingId = id;
    this.hidePlan = chatHidePlanOf();
    this.hideHint = '';
    this.showHideSheet = true;
  }

  /** 取消：sheet 关闭、待确认项清空，不写任何数据。 */
  private cancelHide(): void {
    this.showHideSheet = false;
    this.pendingId = '';
    this.hidePlan = chatHidePlanOf();
  }

  /**
   * 第二步：一次确认只删 `pendingId` 这一条。失败原因取写者的四句 typed 中文文案，
   * 逐字展示（不泄漏原始错误、不冒称成功）；无论成败都重读索引，绝不留乐观隐藏。
   */
  private async confirmHide(): Promise<void> {
    const id: string = this.pendingId;
    if (this.hiding || id.length === 0) {
      return;
    }
    this.hiding = true;
    try {
      const outcome: HideOutcome = await chatStore.hideChat(id);
      if (outcome.ok) {
        this.showHideSheet = false;
        this.pendingId = '';
        this.hideHint = '';
        promptAction.showToast({ message: '已删除；会话不再显示在本机列表' });
      } else {
        this.hideHint = outcome.reason;
        promptAction.showToast({ message: outcome.reason, duration: 4000 });
      }
    } catch (error) {
      // 写者对页面永不抛；兜底也只用模型的 typed 文案，不把原始错误带进界面。
      this.hideHint = hideReasonOf('prepare');
    } finally {
      this.hiding = false;
      await this.reload();
    }
  }

  /** 标题栏副标题：一句统计 / 一句状态（空态不写「0 个会话」，避免和列表空态重复）。 */
  private subtitleText(): string {
    if (this.errorText.length > 0) {
      return '读取失败';
    }
    if (this.loading && this.chats.length === 0) {
      return '正在读取…';
    }
    // 计数按当前分段：切到 dots 段时不该显示云端段的会话总数。
    const segmentCount: number = filterBySegment(this.chats, this.kind).length;
    if (segmentCount === 0) {
      return '可逐条删除';
    }
    if (this.queryText.trim().length > 0) {
      return `可逐条删除 · 共 ${segmentCount} 个会话 · 筛选出 ${this.visibleChats.length} 个`;
    }
    return `可逐条删除 · 共 ${segmentCount} 个会话`;
  }

  // ------------------------------------------------------------------ UI

  /**
   * 顶部分段：默认左侧「官方对话」，右侧「Dots 模式」。
   * 选中段用 `secondary` 控件灰底、未选中用 `ghost`；切换只重算 `visibleChats`，
   * 搜索词 / 三态 / 下拉刷新全部复用（不重读磁盘，不丢数据）。
   */
  @Builder
  KindSegment() {
    Row({ space: SPACING.sm }) {
      Column() {
        ActionButton({
          label: KIND_LABEL_CLOUD,
          actionEnabled: true,
          disabledReason: '',
          busy: false,
          variant: this.kind === 'cloud' ? 'secondary' : 'ghost',
          block: true,
          onTap: (): void => {
            this.kind = 'cloud';
            this.applyQuery();
          },
          onBlockedTap: null
        })
      }
      .layoutWeight(1)

      Column() {
        ActionButton({
          label: KIND_LABEL_DOTS,
          actionEnabled: true,
          disabledReason: '',
          busy: false,
          variant: this.kind === 'dots' ? 'secondary' : 'ghost',
          block: true,
          onTap: (): void => {
            this.kind = 'dots';
            this.applyQuery();
          },
          onBlockedTap: null
        })
      }
      .layoutWeight(1)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  /** 搜索框 + 「清空」（清空只在有输入时出现，避免常驻噪音）。 */
  @Builder
  SearchBar() {
    Row({ space: SPACING.sm }) {
      TextInput({ text: this.queryText, placeholder: '搜索会话标题' })
        .fontSize(FONT.body)
        .placeholderFont({ size: FONT.caption })
        .height(TOUCH_MIN)
        .backgroundColor($r('app.color.surface'))
        .borderRadius(RADIUS.sm)
        .padding({ left: SPACING.md, right: SPACING.md })
        .layoutWeight(1)
        .onChange((value: string) => {
          this.queryText = value;
          this.applyQuery();
        })
      if (this.queryText.length > 0) {
        ActionButton({
          label: '清空',
          actionEnabled: true,
          disabledReason: '',
          busy: false,
          variant: 'ghost',
          block: false,
          onTap: (): void => {
            this.queryText = '';
            this.applyQuery();
          },
          onBlockedTap: null
        })
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  /**
   * 一行会话：标题 + `chat`/`dots` 徽章 + 摘要行（`2026-11-18 14:03 · 42 条消息`）。
   *
   * 徽章替代原来固定的「只读」（`docs/CLOUD-CHAT-AND-DOTS.md` §2）：两段共用一行渲染，
   * 会话内容不可编辑（没有输入框、详情页只给「在电脑上继续」），但行尾有一个逐条删除按钮。
   * 参数只收**基础类型**（id / 标题 / 摘要 / 徽章）：`@Builder` 传对象属于按值快照，
   * 列表刷新时容易被旧快照粘住；传字符串既便宜又不会踩这个坑。
   */
  @Builder
  ChatRow(id: string, title: string, summary: string, badge: string) {
    Row({ space: SPACING.sm }) {
      // 只有这块「标题 + 徽章 + 摘要」区域进详情；删除按钮是兄弟节点，
      // 所以按钮的点击不会冒泡到 openDetail（不靠手势拦截，避免误触整行）。
      Column({ space: SPACING.xs }) {
        Row({ space: SPACING.sm }) {
          Text(title)
            .fontSize(FONT.body)
            .lineHeight(LINE_HEIGHT.body)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.Start)
          // 种类徽章：非交互元素，不占独立触控区（详情区都可点）
          Text(badge)
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.text_secondary'))
            .backgroundColor($r('app.color.control_fill'))
            .borderRadius(RADIUS.sm)
            .padding({ left: SPACING.sm, right: SPACING.sm })
            .flexShrink(0)
            .maxLines(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)

        Text(summary)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .textAlign(TextAlign.Start)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .constraintSize({ minHeight: TOUCH_MIN })
      .onClick(() => {
        this.openDetail(id);
      })

      // 每行恰好一个删除按钮：只携带本行的 id，不长按、不滑动、不多选。
      Column() {
        ActionButton({
          label: this.hidePlan.confirmLabel,
          actionEnabled: true,
          disabledReason: '',
          busy: this.hiding && this.pendingId === id,
          variant: 'danger',
          block: false,
          onTap: (): void => {
            this.askHide(id);
          },
          onBlockedTap: null
        })
      }
      .flexShrink(0)
      .alignItems(HorizontalAlign.Center)
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN })
    .padding({ top: SPACING.md, bottom: SPACING.md })
    .alignItems(VerticalAlign.Center)
  }

  /**
   * 行第二行：声明行渲染模型合并进来的现状句（`entry.detail`，逐字 `DECLARED_DETAIL`），
   * 导出条目渲染「时间 · 条数」。页面**不重写**那句话（b40：一份句子只在模型里）。
   */
  private summaryOf(item: ChatIndexEntry): string {
    const detail: string = item.detail === undefined ? '' : item.detail;
    if (item.declared === true && detail.length > 0) {
      return detail;
    }
    return chatSummaryLine(item);
  }

  /**
   * 时间组标题（b63b，demo §9「组标题 + 行」）：只是一行说明文字，**不是会话行**——
   * 没有点击、没有删除按钮、不携带任何 id；字号/颜色走既有辅助文字令牌
   * （`FONT.caption` + `text_secondary`，同摘要行与失败说明的口径）。
   */
  @Builder
  GroupHeader(label: string) {
    Text(label)
      .fontSize(FONT.caption)
      .lineHeight(LINE_HEIGHT.caption)
      .fontWeight(FontWeight.Medium)
      .fontColor($r('app.color.text_secondary'))
      .width('100%')
      .textAlign(TextAlign.Start)
      .maxLines(1)
      .padding({ top: SPACING.lg, bottom: SPACING.sm })
  }

  /**
   * 会话列表（行间 1vp 细线，与全站列表一致）。
   *
   * b63b 时间分组：外层 `ForEach` 只遍历 `groupChatsByTime(this.visibleChats)` 的组
   * （每个非空组一个 `ListItem` 纵向放标题 + 组内行），行仍只经内层
   * `ForEach(group.chats, ...)` 从 `visibleChats` 摊平而来——工作会话在 `visibleChats`
   * 里没有，组里就没有它的行、标题也不替它出现（WS-07）。分组函数不重排、输入是
   * `applyQuery()` 已按更新倒序排好的 `visibleChats`，故组内仍是新的在前；
   * 本页不新增任何刷新/重读，分组只是同一份快照的另一种排布（不修列表时效问题）。
   */
  @Builder
  ChatList() {
    List() {
      ForEach(
        groupChatsByTime(this.visibleChats),
        (group: ChatTimeGroup) => {
          ListItem() {
            Column() {
              this.GroupHeader(group.label)
              ForEach(
                group.chats,
                (item: ChatIndexEntry) => {
                  Column() {
                    // 徽章同样只认投影派生的 preset，不读 index 的 kind：投影与索引冲突时投影胜出。
                    this.ChatRow(item.id, item.title, this.summaryOf(item),
                      item.preset === 'dots' ? 'dots' : 'chat')
                    Divider()
                      .strokeWidth(DIVIDER)
                      .color($r('app.color.divider'))
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                },
                (item: ChatIndexEntry) => `chat-${item.id}`
              )
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }
        },
        (group: ChatTimeGroup) => `chat-group-${group.key}`
      )
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
  }

  /**
   * 空态：**只讲事实，不给按钮**（产品规则：不要有同步 / 导出按钮）。
   *
   * 两段各自的空文案不同：官方对话说清配置仓库 + 电脑上以「官方对话」新建 + 显示上次读取到的同步结果，
   * dots 说清电脑上以 Dots 模式新建 + 本页只读查看、暂不能发指令。两态都显式 `showAction: false`，出路由 `detail` 的
   * 事实句承担，不渲染假行、不写「暂无数据」。
   */
  @Builder
  EmptyCloudChats() {
    EmptyState({
      title: EMPTY_CLOUD_TITLE,
      detail: EMPTY_CLOUD_DETAIL,
      showAction: false
    })
  }

  /** dots 段空态：电脑上以 Dots 模式新建 + 随同步出现在这里 + 本页只读查看、暂不能发指令；没有假的输入框，也没有按钮。 */
  @Builder
  EmptyDotsChats() {
    EmptyState({
      title: EMPTY_DOTS_TITLE,
      detail: EMPTY_DOTS_DETAIL,
      showAction: false
    })
  }

  /** 按当前分段落空态；两段都不渲染按钮，只读事实句。 */
  @Builder
  EmptyChats() {
    if (this.kind === 'dots') {
      this.EmptyDotsChats()
    } else {
      this.EmptyCloudChats()
    }
  }

  /** 有会话但搜索没命中：与空态区分（否则用户会以为会话被删了）。 */
  @Builder
  NoMatch() {
    Column({ space: SPACING.md }) {
      Text('没有匹配的会话')
        .fontSize(FONT.body)
        .lineHeight(LINE_HEIGHT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      Text('换个关键词，或清空搜索框看全部会话。')
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      ActionButton({
        label: '清空搜索',
        actionEnabled: true,
        disabledReason: '',
        busy: false,
        variant: 'secondary',
        block: false,
        onTap: (): void => {
          this.queryText = '';
          this.applyQuery();
        },
        onBlockedTap: null
      })
    }
    .width('100%')
    .padding({ top: SPACING.xl, bottom: SPACING.xl })
    .alignItems(HorizontalAlign.Start)
  }

  /** 首次读取中：行内紧凑档（读取通常只有几毫秒），3 秒后可取消（只停止等待）。 */
  @Builder
  LoadingHint() {
    Column() {
      LoadingState({
        compact: true,
        title: loadingText('云端会话'),
        onCancel: (): void => {
          this.stopWaiting();
        }
      })
    }
    .width('100%')
    .padding({ top: SPACING.lg, bottom: SPACING.lg })
    .alignItems(HorizontalAlign.Start)
  }

  /** 错误态：三段式 + 诊断行 + 「重试」/「去设置」（可恢复，不把用户困在错误页）。 */
  @Builder
  ErrorBlock() {
    Column() {
      ErrorState({
        what: ERROR_WHAT,
        why: this.errorText,
        next: ERROR_NEXT,
        diagnostics: this.diagnosticsText(CHAT_LIST_ERROR_CODE),
        onRetry: (): void => {
          this.loading = true;
          this.reload();
        },
        onOpenSettings: (): void => {
          router.pushUrl({ url: 'pages/Settings' }).catch((error: Error) => {
            promptAction.showToast({ message: `打开设置页失败：${describeError(error)}` });
          });
        }
      })
    }
    .width('100%')
    .padding({ top: SPACING.lg, bottom: SPACING.lg })
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 删除确认 sheet（mod-app-chat-hide）：标题 / 两行正文 / 「删除」「取消」全部逐字来自
   * `chatHidePlanOf()`；没有恢复入口、没有「归档」第二个名词，也没有任何可逆承诺。
   */
  @Builder
  HideConfirmSheet() {
    Column({ space: SPACING.md }) {
      Text(this.hidePlan.title)
        .fontSize(FONT.title)
        .lineHeight(LINE_HEIGHT.title)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      ForEach(this.hidePlan.lines, (line: string) => {
        Text(line)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.Start)
      }, (line: string) => line)
      Row({ space: SPACING.sm }) {
        Column() {
          ActionButton({
            label: this.hidePlan.cancelLabel,
            actionEnabled: true,
            disabledReason: '',
            busy: false,
            variant: 'secondary',
            block: true,
            onTap: (): void => {
              this.cancelHide();
            },
            onBlockedTap: null
          })
        }
        .layoutWeight(1)
        Column() {
          ActionButton({
            label: this.hidePlan.confirmLabel,
            actionEnabled: true,
            disabledReason: '',
            busy: this.hiding,
            variant: 'danger',
            block: true,
            onTap: (): void => {
              this.confirmHide();
            },
            onBlockedTap: null
          })
        }
        .layoutWeight(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(SPACING.lg)
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 新建电脑端会话 sheet 的正文（b35 / b40）：标题输入 + 种类选择 + 失败原因 + 「取消 / 创建」全在
   * `components/ChatCreateSheet` 里；候选文案一句都不在这里重写，提交仍走 `submitCreate()`。
   * 默认种类 = 当前分段（`initialSegment: this.kind`），用户仍可在弹层里改选另一段。
   */
  @Builder
  CreateSheet() {
    ChatCreateSheet({
      busy: this.creating,
      reason: this.createReason,
      initialSegment: this.kind,
      onSubmit: (title: string, kind: DeclarationKind): void => {
        this.submitCreate(title, kind);
      },
      onClose: (): void => {
        this.showCreateSheet = false;
      }
    })
  }

  /**
   * 唯一的弹层出口：新建 sheet 打开时渲染它，否则渲染删除确认。
   *
   * 两个 sheet 共用同一个 `bindSheet`（不是两层弹层）：同一时刻只可能有一个开关为真——
   * `askHide()` 先关掉新建，新建按钮只在没有待确认删除时才可点（sheet 挡住整页）。
   */
  @Builder
  ActiveSheet() {
    if (this.showCreateSheet === false) {
      this.HideConfirmSheet()
    } else {
      this.CreateSheet()
    }
  }

  /** 列表区：分段（常驻）→ 新建入口 → 失败说明 → 错误 → 搜索框 + 下拉刷新（空态/列表/无匹配三选一）。 */
  @Builder
  Body() {
    Column({ space: SPACING.md }) {
      // 分段常驻：错误态下也能切段看另一段（错误来自本地读文件，与 kind 无关）
      this.KindSegment()
      // b40：**一个**新建入口，两段都渲染——种类在弹层里选（默认 = 当前分段），
      // 所以不再需要「云端段才有按钮」这条 b35 的分支，也没有第二份「待建会话」列表。
      ActionButton({
        label: '新建电脑端会话',
        actionEnabled: true,
        disabledReason: '',
        busy: this.creating,
        variant: 'primary',
        block: true,
        onTap: (): void => {
          this.createReason = '';
          this.showCreateSheet = true;
        },
        onBlockedTap: null
      })
      // 删除失败说明：逐字取写者的 typed 文案；成功后清空，不伪造「已同步到其它设备」。
      if (this.hideHint.length > 0) {
        Text(this.hideHint)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.danger'))
          .width('100%')
          .textAlign(TextAlign.Start)
      }
      if (this.errorText.length > 0) {
        this.ErrorBlock()
      } else {
        this.SearchBar()
        Refresh({ refreshing: $$this.refreshing }) {
          Column() {
            if (this.loading && this.chats.length === 0) {
              this.LoadingHint()
            } else if (this.visibleChats.length > 0) {
              this.ChatList()
            } else if (this.chats.length === 0) {
              this.EmptyChats()
            } else {
              this.NoMatch()
            }
          }
          .width('100%')
          .height('100%')
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .layoutWeight(1)
        .onRefreshing(() => {
          this.refreshing = true;
          this.pullAndReload()
            .then(() => {
              this.refreshing = false;
            })
            .catch(() => {
              this.refreshing = false;
            });
        })
      }
    }
    .width('100%')
    .height('100%')
    .constraintSize({ maxWidth: CONTENT_MAX_WIDTH })
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    // 根节点必须是**容器组件**：`PageLayout(...) { ... }` 尾随闭包形式只能出现在容器内部，
    // 直接当 @Entry 的 build() 根节点会被 ArkTS 拒绝（10905210，2026-11-18 构建实测）。
    // 与 Detail/Edit/Index/Settings 保持同一形态：Stack 兜底，PageLayout 作为其唯一子节点。
    Stack({ alignContent: Alignment.TopStart }) {
      PageLayout({
        title: '云端对话',
        subtitle: this.subtitleText(),
        onBack: () => {
          router.back();
        }
      }) {
        this.Body()
      }
    }
    .width('100%')
    .height('100%')
    .bindSheet(this.showHideSheet || this.showCreateSheet, this.ActiveSheet(), {
      height: SheetSize.MEDIUM,
      dragBar: true,
      showClose: true,
      onDisappear: (): void => {
        this.showHideSheet = false;
        this.showCreateSheet = false;
      }
    })
  }
}
