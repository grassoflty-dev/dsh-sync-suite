/**
 * 云端对话 · 会话详情。
 *
 * 数据源：`chats/<id>/meta.json` + `chats/<id>/session.jsonl`（见 `services/chatStore.ets`）。
 * b52 起底部按**会话 id 的命名空间**分两种口径（`isChatSessionId` 是唯一判据）：
 * - **可发消息**（`tab-`：平板自己声明、电脑采纳出来的会话）：底部是真实输入区
 *   `components/ChatComposer`。写下的消息先落共享仓库的 `chat-prompts/<tab-id>/<tp-id>.json`
 *   （`services/chatPromptStore`），再由电脑上的 DSH 在它自己的同步周期里投递进会话
 *   （`docs/CHAT-SEND-PATH.md` §2/§3）。写成功当场的反馈只有两样：列表下方一颗本机气泡 +
 *   输入区上方那句条数事实行。投递状态不许凭空宣称：只有电脑侧落账回执到达（`chat-acks/`，
 *   b64）时，对应本地气泡下方才以回执小字如实标注；没有回执就什么都不说。
 * - **只读**（电脑上人建的会话）：同一会话同一时刻只有一个写者（`docs/CHAT-SYNC.md` §1/§5），
 *   平板在这里续写会制造两条分叉的事件流（§1.1 的坏结局）。这一支的底部（demo 放输入区的位置）
 *   按**有没有归一化后的远程目标**二选一（b48C 口径）：有目标 → 唯一出口「在电脑上继续」（跳远程
 *   控制页，写入仍发生在电脑端），**云端会话与 dots 会话一样都有**；没有目标 → 只渲染一句事实
 *   （`model/chatConversation` 的 `READ_ONLY_SLOT_NOTE`）：内容是电脑上的 DSH 写的，本页显示
 *   同步过来的记录。判据来自纯模型 `model/remoteCapability.remoteGateStateOf()` 的 `converse`，
 *   **与种类无关**——b47 曾把这条出口做成 dots 独有，用户纠正后推翻：dots 相对云端多出来的不是
 *   对话入口，而是「按目标实例的远程控制工具授权」（`dotsTool`），那是授权表里的真实权限，由
 *   dots 面那个模块消费，本页不消费。b51 起本页喂给能力闸的 `hasTargetInstance` /
 *   `grantsForTarget` 都是**读出来的事实**：前者由 `model/instanceTarget.resolveTargetInstance()`
 *   从实例表按归一地址解析（解析不到就是 false = 显式未知，不用地址长度近似），后者只取该实例
 *   自己的授权；`dotsTool` 仍不由本页消费。两条都不是输入框、都不是发送按钮，
 *   `docs/CHAT-APP.md` §8.5「不做接管入口」的纪律不变；
 * - 种类来源只有两处 store 公开事实：**载荷已发布**时是 `chatStore.loadChat()` 顺带返回的 `preset`
 *   （它刚读过同一份 `session.jsonl`），**声明行**时是 `chatStore.declarationPresetOf(id)`（只读声明目录）；
 *   两者都拿不到就是云端（fail-closed：不把 dots 的能力给出去）。
 *   页头副标题因此是 `云端对话 · 只读 · <时间>` / `dots 对话 · 只读 · <时间>`（可发消息的会话换中间
 *   那个标签：`云端对话 · 可发消息 · <时间>`，句子只在 `model/chatConversation.subtitleOf` 里）。
 * - 工具调用只显示一行灰字等宽摘要（`🔧 <name>`），不渲染参数/结果（参数含绝对路径与命令输出）。
 *
 * 排版（b47 起对齐 `deepseek-ai/chat-demo` 的消息形状，理由见 `docs/CHAT-DEMO-INTEGRATION.md` §9）：
 * **user 右侧气泡 + assistant 左侧整行**。demo 就是这样：用户的提问是一颗右侧气泡，回答是左侧
 * 整行正文。只给 user 侧上气泡是刻意的折中——提问通常很短，气泡不会挤掉行宽；回答常有代码块与
 * 长段落，仍整行铺满（窄屏竖屏平板 673vp、手机 360–430vp 下不丢 20–30% 行宽）。
 * 角色小字保留在 assistant / system / other 一侧（`我` 的身份由气泡位置表达，不再重复一行字）。
 *
 * 旋转/切页：`messages` / 标题都在 `@State`，旋转不重新读盘；**重新可见**（应用回前台、从别的页面
 * 返回）时 `onPageShow` 先重读一次转录（无定时器、无轮询；首次 show 与 `aboutToAppear` 同帧，跳过
 * 那一次），b62 起再请求一次前台周期、完成后再重读。边界：连续可见期间没有定时器在跑周期，
 * 不会自己拉取；拉取只挂在重新可见这一个时刻，且受冷启动守卫、配置与冷却约束（与首页同口径）。
 *
 * 三态（`docs/STATE-UI.md` §4）：`LoadingState`（可取消，只停止等待）/
 * `EmptyState`（没有可读消息 → 「返回列表」）/ `ErrorState`（三段式 + 诊断 + 重试 + 「返回列表」）。
 * 顶部那条说明 `SessionNotice` 是产品约束，**永远保留**（在滚动区之外）：可发消息的会话说两件
 * 真事实（记录来自共享仓库、写下的消息先落共享仓库再由电脑上的 DSH 投递），只读会话说不能在这里
 * 继续对话；两句都只在 `model/chatConversation` 里定义一次。
 *
 * b40（`docs/CHAT-DECLARATION.md` §3）：本机声明的行（`tab-<16 位小写十六进制>`）在电脑把它建成会话
 * 之前，`chats/<id>/` 两个文件都还不存在——那不是错误，也不是「这个会话不存在」。这时本页渲染
 * `DeclaredPending`：标题只陈述「内容还没同步过来」，正文逐字取模型的 `DECLARED_DETAIL`
 * （b46 措辞：声明已在本机创建、内容随后台同步到达，与列表行同一句），出口仍是「返回列表」。
 * 会话一旦被导出回来，`loadChat` 成功，这一支自然不再出现。
 * **id 形状不是证据**（评审 F-P3-2）：载荷读失败时还要向 store 复核声明是否真的可读
 * （`declaresThisId()`，走 `chatStore.listChats()` 的 `declared` 标记）；声明不在就落回原有的
 * 「会话文件不完整」错误态——陈旧路由、发布后已清理的声明、手输的 id 都不会被说成「内容待同步」。
 */
import { promptAction, router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { loadingText } from '../common/copy';
import { APP_VERSION } from '../common/version';
import { formatChatTime, reconcileLocalTexts } from '../model/chatList';
import type { ChatIndexEntry, ChatKind, ChatMessage, LocalTextEntry } from '../model/chatList';
import {
  DELIVERED_TAG,
  EMPTY_DETAIL_SENDABLE,
  EMPTY_TITLE_SENDABLE,
  NOTICE_READ_ONLY,
  NOTICE_SENDABLE,
  READ_ONLY_SLOT_NOTE,
  subtitleOf
} from '../model/chatConversation';
import {
  COMPOSER_JOURNAL_WARN,
  COMPOSER_WRITE_FAILED_REASON
} from '../model/chatComposer';
import { countUndelivered, isDelivered } from '../model/chatAck';
import type { AckIndexBuild, ChatAck } from '../model/chatAck';
import { parseAssistantText } from '../model/chatRender';
import type { RenderBlock, RenderSpan } from '../model/chatRender';
import { remoteGateStateOf } from '../model/remoteCapability';
import type { RemoteGateInput, RemoteGateState } from '../model/remoteCapability';
import { resolveTargetInstance, targetRowsOf } from '../model/instanceTarget';
import type { TargetRow } from '../model/instanceTarget';
import { grantedTools } from '../model/instanceGrant';
import type { GrantTool, InstanceGrant } from '../model/instanceGrant';
import { DECLARED_DETAIL, isChatSessionId } from '../model/chatDeclaration';
import { normalizeRemoteUrl, routeToRemote } from '../model/remoteUrl';
import type { RemoteUrlCheck } from '../model/remoteUrl';
import { formatDiagnostics } from '../model/stateView';
import type { DiagnosticsInput } from '../model/stateView';
import { globalRefreshCoordinator } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
import { shouldRunForegroundTrigger } from '../model/syncTriggerPolicy';
import { homeStartupSync } from '../model/homeStartupSync';
import { isRepoConfigured } from '../model/repoConfigured';
import type { RepoConfigInput } from '../model/repoConfigured';
import { chatStore } from '../services/chatStore';
import type { ChatDetailResult, ChatListResult } from '../services/chatStore';
import { chatPromptStore } from '../services/chatPromptStore';
import { instanceGrantStore } from '../services/instanceGrantStore';
import { instanceStore } from '../services/instanceStore';
import { describeError } from '../services/scheduleStore';
import { settingsStore } from '../services/settingsStore';
import type { ScheduleSettings } from '../services/settingsStore';
import { bindBridgeRunner } from '../services/gitRunner';
import { syncProtocolStore } from '../services/syncProtocolStore';
import { syncStatusStore } from '../services/syncStatusStore';
import { ActionButton } from '../components/ActionButton';
import { ChatComposer } from '../components/ChatComposer';
import { PageLayout } from '../components/PageLayout';
import { EmptyState } from '../components/state/EmptyState';
import { ErrorState } from '../components/state/ErrorState';
import { LoadingState } from '../components/state/LoadingState';
import { DIVIDER, FONT, LINE_HEIGHT, RADIUS, SPACING } from '../common/uiTokens';

/** 宽屏下正文最大宽度（vp）：整行铺满宽屏会让 16fp 正文一行过长、难回行。 */
const CONTENT_MAX_WIDTH: number = 720;

/**
 * 用户消息气泡的宽度上限（vp）：竖屏平板 673vp 上约 83%，手机 360–430vp 上仍受父宽约束。
 * 目的只是不让一句短提问拉成整行；回答不走气泡，仍整行铺满。
 */
const USER_BUBBLE_MAX_WIDTH: number = 560;

/** 标题兜底（meta.title 缺失 / 为空时，页头也不能空着）。 */
const FALLBACK_TITLE: string = '云端会话';

/** 诊断行里的错误码（详情读取失败）：固定值，便于用户反馈时检索。 */
const CHAT_DETAIL_ERROR_CODE: string = 'CHAT_DETAIL';

/** 空态文案：文件完整但没有可读消息（全是工具/用量事件也会这样）。 */
const EMPTY_TITLE: string = '这个会话没有可读的消息内容';
const EMPTY_DETAIL: string = '工具输出、用量统计等事件不在只读视图里展示；换个会话看看';
/**
 * 声明行的空态标题（b40）：内容**还没到本机**，既不是「没有内容」也不是「会话不存在」。
 * 正文不在这里写：逐字用模型的 `DECLARED_DETAIL`（b48 措辞：声明已在本机创建、内容随后台同步到达；
 * 与列表行同一句，只有一份）。
 */
const DECLARED_TITLE: string = '这个会话的内容还没同步过来';
const BACK_LABEL: string = '返回列表';

/** 错误态文案：为什么失败由 `errorText` 运行时给。 */
const ERROR_WHAT: string = '读取会话失败';
const ERROR_NEXT: string = '文件可能只同步了一半；回列表下拉刷新后再进来';

@Entry
@Component
struct ChatDetail {
  /** 路由参数里的会话 id（空串 = 参数丢了，走错误态）。 */
  @State chatId: string = '';
  /** 页头标题（meta.title 优先）。 */
  @State chatTitle: string = FALLBACK_TITLE;
  /** 页头副标题：`<种类> · 只读|可发消息[ · <updatedAt>]`（种类来自 store 的公开事实，见 `setKind()`）。 */
  @State subtitle: string = '只读';
  /** 可读消息（工具调用压成一行摘要）。 */
  @State messages: ChatMessage[] = [];
  /** 失败原因；空串 = 无错误。 */
  @State errorText: string = '';
  /** 首次读取中。 */
  @State loading: boolean = true;
  /** 本机声明、电脑还没建好会话（`chats/<id>/` 还不存在）：渲染诚实的空态，不报「会话不存在」。 */
  @State declaredPending: boolean = false;
  /** 远程控制可用的地址；空串 = 不可用，按钮禁用并给原因。 */
  @State remoteUrl: string = '';
  /** 这条会话的种类（载荷用 `loadChat().preset`、声明用 `declarationPresetOf`）；默认云端 = 不把 dots 的能力给出去。 */
  @State sessionKind: ChatKind = 'cloud';
  /** 种类是否已经读过（没读过之前底部不渲染任何入口，避免先给一次再收回）。 */
  @State kindResolved: boolean = false;
  /** `meta.updatedAt` 的展示文本（页头副标题与种类拼在一起，缺字段就是空串）。 */
  @State updatedText: string = '';
  /**
   * 目标行快照（`model/instanceTarget.targetRowsOf(instanceStore.list())`）：只有 `id` + `url`，
   * 实例行里的 `token` / `lastSeen` / `reachable` / `name` / `mode` 都不进本页状态。
   * 读不到 / 还没有实例都是空数组 —— 那时解析结果是空串，能力闸拿到的是显式未知，不是猜。
   */
  @State targets: TargetRow[] = [];
  /**
   * 授权表快照（`services/instanceGrantStore.list()` 的副本）：**不整体**交给能力闸，
   * 只按解析出来的目标实例过滤（`grantedTools()`）后再传，跨实例不借授权（I8）。
   */
  @State grants: InstanceGrant[] = [];
  /**
   * 输入区正文（b52）：**页面是唯一持有者**，组件只渲染并把每一次编辑回传。
   * 写成功后清空（同一个 `@State` 变化让输入区自己重算闸门，不需要额外通知）。
   */
  @State draft: string = '';
  /** 上一次写入还在进行（单飞：同一个页面同时只允许一次写盘）。 */
  @State sendBusy: boolean = false;
  /** 一次写失败的原因（`chatPromptStore.send()` 的 typed reason）；空串 = 没有失败。 */
  @State sendFailure: string = '';
  /**
   * 非致命警告（评审 P3-2）：消息**已经**写进本机仓库，但仓库之外那份待恢复记录没写成。
   * 只放模型里那句冻结文案 `COMPOSER_JOURNAL_WARN`；`outcome.journal` 的 typed 原因只作诊断，不上屏。
   */
  @State journalWarn: string = '';
  /**
   * 输入区上方事实行的条数 N（b64 起为回执感知口径）：本机发出、既没进转录也没拿到电脑
   * 回执的本地条目数，由 `refreshPendingCount()` 在成功趟内以 `countUndelivered` 重算。
   * 不再是待恢复记录（journal）的条数——那条口径自 b64 起退场为显示来源。
   */
  @State pendingCount: number = 0;
  /**
   * 本机已经写成功的乐观条目（乐观显示用）：`id` 是 `send()` 返回的 tp-id（可能为空串，
   * 空 id 条目由纯函数 `reconcileLocalTexts` 按文本回退对账），`text` 是真正写下去的那串正文。
   * 按写入顺序追加；转录每次被替换时按 promptId 存在性退场已进转录的条目（见
   * `load()`/`refreshTranscript()`），判据不读条数、也不读恢复记录状态。
   * 每次**换一个新数组**（`@State` 数组不原地 push：原地修改不会触发刷新）。
   */
  @State localTexts: LocalTextEntry[] = [];
  /**
   * 电脑回执索引（b64）：**普通字段，不是 `@State`**。全站没有 `@State Map` 先例，
   * 而本字段只在 `load()` / `refreshTranscript()` 成功趟内、与替换 `messages` /
   * `localTexts` 的同一次更新里被整体换新（见 `refreshPendingCount()`），渲染读它
   * 发生在那次 `@State` 变更触发的重建周期内，不需要第二条刷新路径。
   * 初值为空索引：转录还没到、回执也没到时所有本地条目都只是「未投递」，诚实而非错误。
   */
  private ackIndex: Map<string, ChatAck> = new Map<string, ChatAck>();

  /** 消息流滚动控制器：打开会话时停在最新一条（与 demo 的行为一致）。 */
  private listScroller: Scroller = new Scroller();

  private disposed: boolean = false;

  /** 首次 `onPageShow` 与 `aboutToAppear` 同帧发生（那一次刚读过转录）：跳过以免重复读盘。 */
  private firstShow: boolean = true;

  aboutToAppear(): void {
    this.chatId = this.readParamId();
    chatStore.prepare(getContext(this) as common.UIAbilityContext);
    this.load();
    // 唯一出口的地址与正文读取互不依赖：并行取；失败也只是按钮禁用，不影响会话内容。
    this.loadRemoteTarget();
    // 目标实例解析要用的两张表：只读既有 store 的 list()，与上面同一条装配路径
    // （不新增周期、不新增 store API、不改任何写入路径）。
    this.loadTargetTables();
    // 写通道（b52）：store 装配一次（幂等；没有仓库时它自己内部失败关闭，不在本页抛），
    // 再把「本机有几条还没同步过去」读成一条可见事实。两者都不写仓库。
    chatPromptStore.prepare(getContext(this) as common.UIAbilityContext);
    this.refreshPendingCount();
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  /**
   * 页面重新可见时做三件事（评审 P3-5 + P3 + b62：重新可见不等于重新创建页面）。
   *
   * 1. 重读「还在等同步」的条数：后台周期会把已经进了共享仓库的记录剪掉，只读一次的话屏幕上那个 N
   *    会一直停在旧值；
   * 2. 重读一次转录（`refreshTranscript()`）：页面被遮住期间落进共享仓库的回复，只有重新读盘才看得见
   *    ——`aboutToAppear` 那一次读下的快照会一直留在屏幕上，用户得退回列表再进来（重建页面）才行；
   * 3. 请求一次前台周期（`requestForegroundOnShow()`，b62）：保活页面被别的页面遮住期间，
   *    电脑端新写的内容可能还没进本机仓库，只重读会一直停在旧快照——所以在立即重读之后再
   *    请求拉取，周期完成后再重读一次。守卫、配置与冷却全部与首页前台触发同口径，见该方法。
   *
   * 只挂在可见事件上：不新增定时器、不轮询、不新增订阅。首次 show 与 `aboutToAppear` 同帧发生，
   * 所以用 `firstShow` 跳过**转录**的那一次（条数照旧重读），与 `pages/Settings.ets` 同一个写法。
   * 诚实边界不变：页面连续可见期间没有定时器在跑周期，不会自己拉取；拉取只发生在重新可见
   * 这一个时刻，且要先过冷启动守卫、配置冷读与五分钟冷却（都走既有单例，不新造判据）。
   */
  onPageShow(): void {
    this.refreshPendingCount();
    if (this.firstShow) {
      this.firstShow = false;
      return;
    }
    if (!this.disposed) {
      this.refreshTranscript();
      void this.requestForegroundOnShow();
    }
  }

  // ------------------------------------------------------------------ 数据

  /** 读路由参数 `id`（没有参数 / 抛异常都当空串，走错误态）。 */
  private readParamId(): string {
    try {
      const params = router.getParams() as Record<string, string>;
      if (params === undefined || params === null) {
        return '';
      }
      const value = params['id'];
      if (value === undefined || value === null) {
        return '';
      }
      return value;
    } catch (error) {
      return '';
    }
  }

  /**
   * 这条 id 是不是**真的还有一条可读的声明**（b40 / 评审 F-P3-2）。
   *
   * `tab-` 形状只说明「可能是一条声明」，证明不了声明文件还在：陈旧路由、声明在载荷发布后被清理、
   * 手输的 id 都会命中形状。所以判据只走 store 的公开读 —— `chatStore.listChats()` 把
   * `chat-declarations/*.json` 并进列表，**可读的**声明才带 `declared: true`
   * （文件不存在 / 解析失败的声明不带标记，也不会被准入放行）。本页不自己拼路径、不自己解析目录，
   * 那份知识只有 `services/chatStore` 一份。
   *
   * 为什么不用 `chatStore.hasDeclaration()`：它是 `private`（`services/chatStore.ets:258`，
   * 供 `hideChat` 内部复核用），页面调不到；本批不允许改别的文件，因此取同一个 store 的公开
   * 列表读取同一个事实。差别只有一处且更保守：若该 id 同时有导出的索引行与声明文件，索引行胜出
   * （`declared` 为 false），此时载荷读失败落到「会话文件不完整」——索引声称载荷存在过，
   * 报「还没同步过来」才是错的。
   */
  private async declaresThisId(id: string): Promise<boolean> {
    if (!isChatSessionId(id)) {
      return false;
    }
    try {
      const result: ChatListResult = await chatStore.listChats();
      if (!result.ok) {
        return false;
      }
      for (let index = 0; index < result.entries.length; index++) {
        const entry: ChatIndexEntry = result.entries[index];
        if (entry.id === id && entry.declared === true) {
          return true;
        }
      }
      return false;
    } catch (error) {
      // 读不到列表就不是「有声明」：宁可走原有的错误态，也不凭形状声称内容待同步。
      return false;
    }
  }

  /**
   * 读会话：成功后铺标题/副标题/消息；失败只落 `errorText`（不抛、不留半截内容）。
   *
   * b40（含评审 F-P3-2）：`chat-declarations/<tab-id>.json` 那一族 id 在本机声明之后、电脑导出之前
   * **必然**读不到 `chats/<id>/` 两个文件 —— 但「读不到载荷」本身不是证据：声明文件可能早就不在了。
   * 所以这一支先向 store 复核声明是否真的可读，**只有声明还在**才落 `declaredPending`（诚实的
   * 未同步空态）；声明不在（陈旧路由 / 已清理 / 手输 id）便走原来的「会话文件不完整」错误态。
   * `loading` 在这两次判断都完成之前保持 true：屏幕先给「正在读取…」，绝不先渲染一个占位再改口。
   */
  private async load(): Promise<void> {
    this.errorText = '';
    this.declaredPending = false;
    this.loading = true;
    // 重试也要重新判定种类：上一轮可能已经解析成 dots，这一轮失败后不能再把 dots 的能力留在页面上。
    this.kindResolved = false;
    this.sessionKind = 'cloud';
    this.refreshSubtitle();
    if (this.chatId.length === 0) {
      this.errorText = '会话 ID 缺失：请从云端对话列表重新进入';
      this.loading = false;
      return;
    }
    try {
      const result: ChatDetailResult = await chatStore.loadChat(this.chatId);
      if (this.disposed) {
        return;
      }
      if (!result.ok) {
        this.messages = [];
        const pendingDeclaration: boolean = await this.declaresThisId(this.chatId);
        if (this.disposed) {
          return;
        }
        if (pendingDeclaration) {
          this.declaredPending = true;
          // 声明行的种类只由 store 的声明读取给出；拿不到就留在云端（不把 dots 的能力给出去）。
          this.applyDeclaredKind(this.chatId);
          this.loading = false;
          return;
        }
        this.errorText = result.reason === undefined ? '会话文件不完整' : result.reason;
        this.loading = false;
        return;
      }
      this.setKind(result.preset === 'dots' ? 'dots' : 'cloud');
      this.applyMeta(result);
      this.messages = result.messages === undefined ? [] : result.messages;
      // b60：转录刚被替换，按新转录的 promptId 退场已进转录的本地条目；还没进转录的原样保留。
      this.localTexts = reconcileLocalTexts(this.localTexts, this.messages);
      // b64：同一趟成功更新里刷回执索引并重算条数（对账之后；失败/声明在途路径不重算，保持旧值）。
      this.refreshPendingCount();
      this.scrollToLatest();
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.messages = [];
      const pendingDeclaration: boolean = await this.declaresThisId(this.chatId);
      if (this.disposed) {
        return;
      }
      if (pendingDeclaration) {
        this.declaredPending = true;
        this.applyDeclaredKind(this.chatId);
        this.loading = false;
        return;
      }
      this.errorText = `读取会话失败：${describeError(error)}`;
    }
    this.loading = false;
  }

  /**
   * 重新可见时重读一次转录（P3：页面被遮住期间落进共享仓库的回复，回到本页就该看得见）。
   *
   * 与首次 `load()` 走**同一份** store 读取、落**同一套**状态（种类 / 标题 / 消息 / 停在最新一条），
   * 区别只在三处，都是为了不把已经渲染好的页面弄坏：
   * - 失败（`ok:false`）或抛错：**什么都不改**——不写 `errorText`、不动 `loading`、不清空已渲染的
   *   `messages` / 标题 / 副标题。转录已经显示在屏幕上时，一次刷新撞上半写的文件不该把它变成错误屏
   *   （首次读取的失败路径仍由 `load()` 负责，那里才允许清空并报错）。刷新失败就是「这次没刷新」。
   * - 不点亮全屏 `loading`：`loading` 只归 `load()` 所有，重新可见不该闪一次加载。
   * - 成功但读出 **0 条**（评审 P3-4）：**不动** `messages`、也不滚到最新一条。`loadChat` 只要求
   *   `meta.json` 能 parse、两个文件在；`session.jsonl` 的半截行由 `toMessages` 整行跳过（只加
   *   `skipped`），所以快进把 `session.jsonl` 重写到一半时，重读拿到的正是 `ok:true` + 0 条——
   *   照抄就地把 `messages` 换成空数组，用户正在读的转录会在**没有任何报错**的情况下变成空态。
   *   规则：一段写着写着（瞬态、半写）的文件，绝不许擦掉屏幕上已经渲染的转录；空态的判决只归
   *   首次 `load()`（或第一次进来就真的是空文件），不归一次重读。零条成功仍然是一次成功的读：
   *   清 `errorText` / `declaredPending`、落种类、落标题 / 副标题 / 更新时间（这些都来自同一份
   *   `meta.json`，对屏幕无害）；位置（滚动）与消息一起视为「已渲染状态」，同样不动。
   *
   * 成功时清掉 `errorText` / `declaredPending`：这两句说的是「读不到 / 内容还没到」，而这一次刚读到了，
   * 留着会让屏幕继续顶着旧结论（错误态与「内容还没同步过来」都排在消息列表之前）。
   * 本方法**不拉取**：页面不跑同步周期，重读只显示本机仓库此刻已经有的内容。
   */
  private async refreshTranscript(): Promise<void> {
    // 首次读取还在进行 / 页面已销毁 / 没有 id：都不做第二次读（结论由 load() 落）。
    if (this.chatId.length === 0 || this.loading || this.disposed) {
      return;
    }
    try {
      const result: ChatDetailResult = await chatStore.loadChat(this.chatId);
      if (this.disposed) {
        return;
      }
      if (!result.ok) {
        return;
      }
      this.errorText = '';
      this.declaredPending = false;
      this.setKind(result.preset === 'dots' ? 'dots' : 'cloud');
      this.applyMeta(result);
      // P3-4：`ok:true` 只证明「这两个文件读到了」，不证明「屏幕该变空」。只有这次真读到消息、
      // 或者页面本来就是空的，才替换转录；否则（半写文件 → 0 条）保留屏幕上已有的那一份。
      const incomingCount: number = result.messages === undefined ? 0 : result.messages.length;
      if (incomingCount > 0 || this.messages.length === 0) {
        this.messages = result.messages === undefined ? [] : result.messages;
        // b60：与转录替换同一道闸——按新转录退场本地条目；被闸挡下（0 条）或失败的刷新不碰本地条目。
        this.localTexts = reconcileLocalTexts(this.localTexts, this.messages);
        // b64：重算也在同一道闸内、对账之后；被闸挡下或失败的刷新不重算（prior count 保留）。
        this.refreshPendingCount();
        this.scrollToLatest();
      }
    } catch {
      // 刷新失败不改任何状态：屏幕上已有的内容继续留着，不伪造一个失败结论。
      return;
    }
  }

  /**
   * b62：保活期间重新可见时，请求一次与首页同口径的前台周期（`pages/Home.ets` 的
   * `maybeForegroundSync()` 同一顺序），并在周期完成后重读转录一次。
   *
   * 顺序与首页一致：页面状态 → 冷启动挂起守卫（进程单例 `homeStartupSync.snapshot()`）→
   * 配置冷读（`settingsStore.load` + `isRepoConfigured`，三个字段与首页逐字同形）→
   * 在途事实（协调器 `isRefreshing()`）→ 冷却判定（`shouldRunForegroundTrigger`，
   * 最近一次尝试的时刻读协调器 `lastAttemptAt()`）。
   * 两处与首页刻意不同：
   * - 在途时不跳过：跟随同一次周期等它完成（协调器对跟随者共享同一结果），完成后再重读，
   *   所以刚写下就切回来也能看见随同一次周期落盘的内容；冷却判定里仍按首页那样把
   *   `inFlight` 写成 `false` 只为算是否到期，在途事实另行读，不互相顶替。
   * - 发起时自带与列表页下拉同形的绑定与覆盖项（`bindBridgeRunner` +
   *   `markSyncing` / `runCycle`）：首页钩子在时合并后照常继承其读回与状态落点；
   *   首页钩子不在时也不裸奔。触发名复用既有的前台名，不新增触发名。
   *
   * 冷却未到且无在途周期就直接返回：`onPageShow` 已经做过立即重读，屏幕显示的是本机仓库
   * 此刻已有的内容。周期完成后的那一次重读走 `refreshTranscript()` 自己内部的守卫（失败不擦屏、
   * 零条不清空）。没有定时器、没有轮询：请求只挂在重新可见这一个事件上；协调器拒绝只发生在
   * 未接线时，静默返回，不弹提示、不另写一份错误（状态行仍是唯一失败面）。
   */
  private async requestForegroundOnShow(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const startup = homeStartupSync.snapshot();
    if (startup.requested && !startup.attempted) {
      return;
    }
    try {
      const settings: ScheduleSettings =
        await settingsStore.load(getContext(this) as common.UIAbilityContext);
      const input: RepoConfigInput = {
        repoUrl: settings.repoUrl,
        token: settings.token,
        authMode: settings.authMode
      };
      if (!isRepoConfigured(input)) {
        return;
      }
    } catch {
      return;
    }
    if (this.disposed) {
      return;
    }
    const inFlight = globalRefreshCoordinator.isRefreshing();
    const due: boolean = shouldRunForegroundTrigger({
      configured: true,
      inFlight: false,
      nowMs: Date.now(),
      lastAttemptMs: globalRefreshCoordinator.lastAttemptAt()
    });
    if (!due && !inFlight) {
      return;
    }
    try {
      bindBridgeRunner(getContext(this) as common.UIAbilityContext);
      await globalRefreshCoordinator.runOnce({
        markSyncing: (): void => {
          syncStatusStore.setSyncing();
        },
        runCycle: async (): Promise<RefreshCycleResult | null> => {
          return await syncProtocolStore.runConfiguredCycle();
        }
      }, 'foreground');
    } catch {
      return;
    }
    if (this.disposed) {
      return;
    }
    await this.refreshTranscript();
  }

  /**
   * 记下这条会话的**种类**：页头标签与底部那一块都靠它。
   *
   * 种类的来源只有两处，都是 store 的公开事实、都不额外读整份会话：
   * - 载荷存在：`chatStore.loadChat()` 顺带返回的 `preset`（它刚刚读过 `session.jsonl`，
   *   与列表准入同一个 `sessionPresetOf`，不另造判据）；
   * - 载荷还没到（声明行）：`chatStore.declarationPresetOf(id)`（只读声明目录）。
   * 两者都拿不到 ⇒ 默认 `cloud`。fail-closed 的方向是「不把 dots 的能力给出去」，
   * 绝不会因为一次读失败就把入口给出去。**不读** `chats/index.jsonl` 的 `kind`（投影胜出）。
   */
  private setKind(kind: ChatKind): void {
    this.sessionKind = kind;
    this.kindResolved = true;
    this.refreshSubtitle();
  }

  /** 声明行的种类：只问 store（声明只由它解析），读不到就留在云端。 */
  private applyDeclaredKind(id: string): void {
    let kind: string = '';
    try {
      kind = chatStore.declarationPresetOf(id);
    } catch (error) {
      kind = '';
    }
    if (this.disposed) {
      return;
    }
    this.setKind(kind === 'dots' ? 'dots' : 'cloud');
  }

  /**
   * 页头副标题 = 种类 + 这一页能不能写（只读 / 可发消息）+ 更新时间。
   *
   * 句子只在 `model/chatConversation.subtitleOf` 里；`sendable` 与底部那块走**同一个**
   * `isSendableSession()`，所以「页头说能写」与「底部真有输入区」不会各说一套。
   */
  private refreshSubtitle(): void {
    this.subtitle = subtitleOf(this.sessionKind, this.updatedText, this.isSendableSession());
  }

  /**
   * 打开会话时停在**最新一条**消息（demo 的行为：进来先看到最近的内容）。
   *
   * 布局没完成时 `scrollEdge` 会被忽略，所以排两次：立刻一次 + 一帧后一次；每次都在回调里
   * 重新判断页面是否已销毁。滚动不是数据事实，任何异常都不改变状态、不弹提示。
   */
  private scrollToLatest(): void {
    setTimeout((): void => {
      this.scrollToLatestOnce();
    }, 0);
    setTimeout((): void => {
      this.scrollToLatestOnce();
    }, 80);
  }

  /** 一次滚到底；页面已销毁或滚动抛错都只是「这次没滚」，不改任何状态。 */
  private scrollToLatestOnce(): void {
    if (this.disposed) {
      return;
    }
    try {
      this.listScroller.scrollEdge(Edge.Bottom);
    } catch (error) {
      return;
    }
  }

  /** 读「电脑上的 DSH 地址」：只用于跳转出口；不可用就留空串（按钮禁用并给原因）。 */
  private async loadRemoteTarget(): Promise<void> {
    try {
      // 带 context：本页可能先于设置页被打开（历史栈返回 / 深链），load 会顺带幂等初始化
      const settings = await settingsStore.load(getContext(this) as common.UIAbilityContext);
      if (this.disposed) {
        return;
      }
      const check: RemoteUrlCheck = normalizeRemoteUrl(settings.remoteUrl);
      this.remoteUrl = check.ok ? check.url : '';
    } catch {
      if (!this.disposed) {
        this.remoteUrl = '';
      }
    }
  }

  /**
   * 读实例表与授权表的**只读快照**（b51）：只调两个 store 既有的 `list()`，不写、不探测、
   * 不新增周期，也不改 store API。两张表都随 `aboutToAppear()` 那一次装配一起取。
   *
   * 实例表先经 `targetRowsOf()` 投影成 `{id, url}`：页面只解析「这个地址属于哪一行」，
   * 不需要、也就不持有实例行里的令牌与其它字段（结构上没有，渲染 / 日志都拿不到）。
   *
   * 失败一律落空数组：空目标行 ⇒ 解析不到目标实例 ⇒ 能力闸拿到 `false`（显式未知）；
   * 空授权表 ⇒ 没有授权。两个方向都不会把「读不到」升级成「有」。
   *
   * 为什么不在这里就调用 `grantedTools()`：地址是 `loadRemoteTarget()` 异步读回来的，
   * 解析必须用**当前**地址做；把两张原始表留在状态里，`remoteGate()` 每次渲染都拿同一份
   * 输入算同一个结果（也就不需要在设置变化时另开订阅）。
   */
  private loadTargetTables(): void {
    if (this.disposed) {
      return;
    }
    try {
      this.targets = targetRowsOf(instanceStore.list());
    } catch {
      this.targets = [];
    }
    try {
      this.grants = instanceGrantStore.list();
    } catch {
      this.grants = [];
    }
  }

  /**
   * 这条会话能不能从平板写消息：**只看 id 命名空间**（b52）。
   *
   * `tab-` = 平板自己声明、电脑采纳出来的会话，电脑侧的投递器只认这一类
   * （`docs/CHAT-SEND-PATH.md` §2；插件侧拒收其余 id）。电脑上人建的会话需要「此刻没人在用」的
   * 判据，今天不存在（§1 第 2 条），所以本页对它们保持只读。
   * 判据只有 `model/chatDeclaration.isChatSessionId` 一份，页面不自己写正则。
   */
  private isSendableSession(): boolean {
    return isChatSessionId(this.chatId);
  }

  /**
   * 刷回执索引并重算条数（b64：全页**唯一**的 pending 重算点）。
   *
   * 口径钉死：pending = sent-from-this-device prompts neither transcribed nor acked
   * （本机发出、既没被转录退场、也没拿到电脑回执的本地条目数；纯函数 `countUndelivered`
   * 内部先按转录对账、再逐条扣回执，被拒条目回执永不到、照常计数——不据此发明失败状态）。
   *
   * 顺序：先读回执整批换新 `ackIndex`，再算条数。回执目录不存在是合法空态（空索引 →
   * 条数退化为「退场后剩余本地条目数」），照常成立。`readAcks` 抛错时（store 读法本就
   * 内部兜底，此处是防御兜底）：**保持 prior pendingCount + prior ackIndex 不动**——
   * prior 值即 journal 时代留下的条数，也就是本口径切换前的显示来源；绝不写一个
   * 没有回执凭据的新计数。
   *
   * 调用点只有五处：`aboutToAppear` / `onPageShow` 初次装配、`load()` 成功路径对账之后、
   * `refreshTranscript()` 替换闸内对账之后、`sendNow()` 写成功之后。失败 / 被闸挡下的
   * 刷新不经过这里（prior count 保留），见 CDA-16 的结构钉。
   */
  private refreshPendingCount(): void {
    try {
      const built: AckIndexBuild = chatStore.readAcks(this.chatId);
      this.ackIndex = built.index;
      this.pendingCount = countUndelivered(this.localTexts, this.ackIndex, this.messages);
    } catch {
      // 回执读失败 ⇒ 什么都不换：prior pendingCount 与 prior ackIndex 原样保留（防御兜底）
    }
  }

  /**
   * 写入一条消息（单飞 + 失败原因原地常驻）。
   *
   * 成功：把**真正写下去的那串正文与 send 返回的 tp-id**（`{id: outcome.id, text: sent}`）追加进
   * 本机气泡列表（**换一个新数组**，不原地 push）、清空输入区、
   * 经同一重算点更新条数。**不弹 toast**——气泡与输入区上方条数事实行才是反馈；刚写成功时
   * 回执不可能已经到，绝不当场宣称投递（回执到达后由门控在本地气泡下如实标注）。
   * 失败：`sendFailure` 由输入区用危险色常驻显示，用户看得见「这条没写进去」。
   * 记录没写成（非致命）：`journalWarn` 用警告色另起一行，说清「消息写下了、但可能丢」。
   * 无论成败都在 `finally` 里放开单飞：失败可以原样再试，不会把按钮永久卡在忙碌态。
   */
  private async sendNow(): Promise<void> {
    if (this.sendBusy) {
      return;
    }
    this.sendBusy = true;
    this.sendFailure = '';
    this.journalWarn = '';
    // 先**按值**捕获这串正文，再 await（评审 P2-1）：写锁可能要等一个同步周期，等回来时输入区里的
    // 字已经不一定是调用时那一串了。气泡必须显示真正交给 store 的那串字节，所以后面一律用 `sent`，
    // 绝不再读一次 `this.draft`；清空也只在正文还是这一串时才做，等待期间新打进来的字一个都不丢。
    const sent: string = this.draft;
    try {
      const outcome = await chatPromptStore.send(this.chatId, sent);
      if (this.disposed) {
        return;
      }
      if (outcome.ok) {
        const next: LocalTextEntry[] = [];
        for (let index = 0; index < this.localTexts.length; index++) {
          next.push(this.localTexts[index]);
        }
        next.push({ id: outcome.id, text: sent });
        this.localTexts = next;
        if (this.draft === sent) {
          this.draft = '';
        }
        // 非致命：消息已经写进仓库，但仓库之外那份待恢复记录没写成。只渲染模型里那句冻结文案，
        // `outcome.journal` 的 typed 原因只作诊断，绝不上屏。
        const journalReason: string = outcome.journal === undefined ? '' : outcome.journal;
        this.journalWarn = journalReason.length > 0 ? COMPOSER_JOURNAL_WARN : '';
        this.refreshPendingCount();
      } else {
        this.sendFailure = outcome.reason;
      }
    } catch (error) {
      // store 正常路径返回 typed 失败、不抛；这里兜住意外（例如拿不到 context），
      // 用模型里那句冻结文案，绝不把异常说成「写成功了」。
      if (!this.disposed) {
        this.sendFailure = COMPOSER_WRITE_FAILED_REASON;
      }
    } finally {
      this.sendBusy = false;
    }
  }

  /** 「在电脑上继续」：跳到远程控制页，把地址作为路由参数带过去（写入仍发生在电脑端）。 */
  private continueOnPc(): void {
    if (this.remoteUrl.length === 0) {
      return;
    }
    try {
      router.pushUrl({ url: routeToRemote(), params: { url: this.remoteUrl } });
    } catch (error) {
      promptAction.showToast({ message: `打开远程控制失败：${describeError(error)}` });
    }
  }

  /**
   * 停止等待（`LoadingState.onCancel`）：收掉本页的等待状态，并给一条可重试的说明。
   *
   * 后台读文件可能仍会完成，所以**不**假装成功、也**不**假装文件坏了：把「已停止等待」写进
   * `errorText`，让 `ErrorState` 同时给出原因与「重试」出路。
   */
  private stopWaiting(): void {
    this.loading = false;
    this.errorText = '已停止等待：这次没有读完会话文件，点「重试」可以重新读取';
    promptAction.showToast({ message: '已停止等待：可以点重试，或回列表下拉刷新后再进来' });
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

  /** `meta.json` → 页头标题与 `<种类> · 只读 · <updatedAt>` 副标题（字段缺失都安全降级）。 */
  private applyMeta(result: ChatDetailResult): void {
    const meta = result.meta;
    if (meta === undefined) {
      this.chatTitle = FALLBACK_TITLE;
      this.updatedText = '';
      this.refreshSubtitle();
      return;
    }
    const title: string = meta.title === undefined ? '' : meta.title.trim();
    this.chatTitle = title.length > 0 ? title : FALLBACK_TITLE;
    this.updatedText = meta.updatedAt === undefined ? '' : formatChatTime(meta.updatedAt);
    this.refreshSubtitle();
  }

  /** 角色中文标签（`tool` 行不显示标签：摘要本身已带「🔧」）。 */
  private roleLabel(role: string): string {
    if (role === 'user') {
      return '我';
    }
    if (role === 'assistant') {
      return '助手';
    }
    if (role === 'system') {
      return '系统';
    }
    if (role === 'tool') {
      return '工具';
    }
    return '其他';
  }

  // ------------------------------------------------------------------ UI

  /**
   * 顶部固定说明（**在滚动区之外**，滚到哪都能看见）。
   *
   * 两句都由同一个闸门选择，正文只在 `model/chatConversation` 里定义一次：
   * - 可发消息：记录来自共享仓库、写下的消息先落共享仓库，再由电脑上的 DSH 投递进这条会话；
   * - 只读：这是同步来的只读会话，不能在这里继续对话。
   * 用 `brand_soft` 底 + 辅助字号：它是说明而不是错误，不该用 danger 色。
   */
  @Builder
  SessionNotice() {
    Text(this.isSendableSession() ? NOTICE_SENDABLE : NOTICE_READ_ONLY)
      .fontSize(FONT.caption)
      .lineHeight(LINE_HEIGHT.caption)
      .fontColor($r('app.color.text_primary'))
      .width('100%')
      .padding({ top: SPACING.sm, bottom: SPACING.sm, left: SPACING.md, right: SPACING.md })
      .backgroundColor($r('app.color.brand_soft'))
      .borderRadius(RADIUS.sm)
      .textAlign(TextAlign.Start)
  }

  /**
   * 一条消息，形状对齐 demo：**user 右侧气泡 + assistant 左侧整行**；工具行仍是灰字等宽。
   *
   * - user：`Row` 靠右 + 一颗 `brand_soft` 气泡（宽度上限 `USER_BUBBLE_MAX_WIDTH`），不写角色小字
   *   （位置本身就是「我」）；提问通常很短，气泡不会挤掉行宽。
   * - assistant：整行铺满（长回答常有代码块与长段落，气泡会白丢行宽），保留「助手」小字，
   *   这样即使没有头像也不靠猜。
   * - system / other：与 assistant 同形，角色小字写清是谁。
   *
   * 参数只收**基础类型**（role / 正文 / 小字）：
   * `@Builder` 传对象是按值快照，消息列表刷新时会粘住旧值。
   * `deliveredTag` 只对还没进转录的本地气泡有值（调用方以回执门控给出），转录行恒传空串——
   * 已进转录本身即事实，气泡下不重复标注。
   *
   * 正文渲染（b64）：user / assistant 两支都委托 `MessageBody(text)`——每次渲染对当前
   * `text` 现算 `parseAssistantText` 后按块铺排，本地条目与转录行走同一条路径，
   * typed markdown 同样格式化（Phase-1 既定）。
   * 复制语义随之变：长按复制的是渲染后的文本（API 20 起 Text+Span 往剪贴板放
   * HTML 格式内容，见 `SpanText` 注释），`**粗**` 这类原样源码不再被复制——
   * SDK 声明里没有「复制原样源码」的开关，这是明示的行为变更，不是静默漂移。
   */
  @Builder
  MessageRow(role: string, text: string, deliveredTag: string) {
    if (role === 'user') {
      Row() {
        Column({ space: SPACING.xs }) {
          Column() {
            this.MessageBody(text)
          }
          .constraintSize({ maxWidth: USER_BUBBLE_MAX_WIDTH })
          .padding({ top: SPACING.sm, bottom: SPACING.sm, left: SPACING.md, right: SPACING.md })
          .backgroundColor($r('app.color.brand_soft'))
          .borderRadius(RADIUS.md)
          .alignItems(HorizontalAlign.Start)
          if (deliveredTag.length > 0) {
            Text(deliveredTag)
              .fontSize(FONT.caption)
              .lineHeight(LINE_HEIGHT.caption)
              .fontColor($r('app.color.text_secondary'))
              .textAlign(TextAlign.End)
          }
        }
        .alignItems(HorizontalAlign.End)
      }
      .width('100%')
      .justifyContent(FlexAlign.End)
      .padding({ top: SPACING.md, bottom: SPACING.md })
    } else if (role === 'tool') {
      // 工具调用：一行灰字等宽摘要（不渲染参数/结果）。
      // 工程里没有自带等宽字体文件，所以用通用族名 'monospace'：系统认得就用等宽，
      // 不认得就回落默认字体（不崩、仍然靠灰字 + 辅助字号与正文区分）。
      Text(text)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .fontFamily('monospace')
        .width('100%')
        .textAlign(TextAlign.Start)
        .padding({ top: SPACING.sm, bottom: SPACING.sm })
    } else {
      Column({ space: SPACING.xs }) {
        Text(this.roleLabel(role))
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.Start)
        this.MessageBody(text)
      }
      .width('100%')
      .padding({ top: SPACING.md, bottom: SPACING.md })
      .alignItems(HorizontalAlign.Start)
    }
  }

  /** 消息流（长会话靠 List 懒加载；消息之间靠间距分隔，不再画线——与 demo 的消息流一致）。 */
  @Builder
  MessageList() {
    List({ scroller: this.listScroller }) {
      ForEach(
        this.messages,
        (item: ChatMessage, index: number) => {
          ListItem() {
            this.MessageRow(item.role, item.text, '')
          }
        },
        (item: ChatMessage, index: number) => `msg-${index}-${item.role}`
      )
    }
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
  }

  /**
   * 正文 Markdown 渲染（b64 Phase-1）：每次渲染都对当前 `text` 现算 `parseAssistantText`，
   * 按块分发铺排。为什么不缓存：`@Builder` 传对象是按值快照，把解析结果存进 `@State`
   * 或消息对象都会粘住旧值（`model/chatRender` 文件头的口径）；现算一次纯扫描的成本
   * 远小于长列表滚动的帧预算，且上限（20000 字 / 200 块）由模型钉死。
   *
   * 块口径（与模型一一对应，页面只做视觉映射）：
   * - paragraph / blockquote：`SpanText` 扁平 spans；blockquote 另加软底左条
   *   （`brand_soft` + `RADIUS.sm`，既有令牌，不嵌块）；
   * - heading：字号令牌只有三级（`FONT` title 20 / body 16 / caption 14），一级标题用
   *   `FONT.title`、二三级用 `FONT.body`，一律加粗（`forceBold`）——没有第四个字号可发明；
   * - unorderedList / orderedList：逐条一行，前缀由页面生成（`• ` / `${i+1}. `，
   *   模型不保留原号），条目左内边距 `SPACING.sm` 作最小悬挂缩进；
   * - codeBlock：等宽原文 + 软底（`brand_soft` + `RADIUS.sm` + `SPACING.sm` 边距）。
   *   `lang`（含 katex / mermaid）只在模型里保留，页面**不**假装渲染成公式/图——
   *   一律惰性原样显示，Phase-1 无语言标签（标签行徒增噪声，待真渲染时再议）；
   * - table（b67 Phase-2a）：原生表格——表头行先铺、再逐行铺正文。块用 `Column`、行用 `Row`
   *   （自动高度），单元格一律 `layoutWeight(1)` 等分列宽并自动换行；不用 `Grid`、不做横向
   *   滚动（列/行/单元格上限与格式不合法时的字面回退都由模型层把住）。表头加粗并铺
   *   `brand_soft` 软底，单元格边框用 `grid_line`；每格是带 `Span` 子组件的 `Text`，长按复制
   *   这一格渲染后的文本（整表复制不在本批）。
   * 空块列表（空文本）渲染不出任何东西，消息本身已在上游被丢弃。
   */
  @Builder
  MessageBody(text: string) {
    Column({ space: SPACING.sm }) {
      ForEach(
        parseAssistantText(text),
        (block: RenderBlock, blockIndex: number) => {
          if (block.type === 'paragraph') {
            this.SpanText(block.spans, FONT.body, LINE_HEIGHT.body, false, '')
          } else if (block.type === 'heading') {
            if (block.level === 1) {
              this.SpanText(block.spans, FONT.title, LINE_HEIGHT.title, true, '')
            } else {
              this.SpanText(block.spans, FONT.body, LINE_HEIGHT.body, true, '')
            }
          } else if (block.type === 'blockquote') {
            Column() {
              this.SpanText(block.spans, FONT.body, LINE_HEIGHT.body, false, '')
            }
            .width('100%')
            .padding({ top: SPACING.xs, bottom: SPACING.xs, left: SPACING.md, right: SPACING.md })
            .backgroundColor($r('app.color.brand_soft'))
            .borderRadius(RADIUS.sm)
            .alignItems(HorizontalAlign.Start)
          } else if (block.type === 'unorderedList') {
            Column({ space: SPACING.xs }) {
              ForEach(
                block.items,
                (itemSpans: RenderSpan[], itemIndex: number) => {
                  this.SpanText(itemSpans, FONT.body, LINE_HEIGHT.body, false, '• ')
                },
                (itemSpans: RenderSpan[], itemIndex: number) => `ul-${blockIndex}-${itemIndex}`
              )
            }
            .width('100%')
            .padding({ left: SPACING.sm })
            .alignItems(HorizontalAlign.Start)
          } else if (block.type === 'orderedList') {
            Column({ space: SPACING.xs }) {
              ForEach(
                block.items,
                (itemSpans: RenderSpan[], itemIndex: number) => {
                  this.SpanText(itemSpans, FONT.body, LINE_HEIGHT.body, false, `${itemIndex + 1}. `)
                },
                (itemSpans: RenderSpan[], itemIndex: number) => `ol-${blockIndex}-${itemIndex}`
              )
            }
            .width('100%')
            .padding({ left: SPACING.sm })
            .alignItems(HorizontalAlign.Start)
          } else if (block.type === 'codeBlock') {
            Text(block.text)
              .fontSize(FONT.body)
              .lineHeight(LINE_HEIGHT.body)
              .fontColor($r('app.color.text_primary'))
              .fontFamily('monospace')
              .width('100%')
              .textAlign(TextAlign.Start)
              .padding({ top: SPACING.sm, bottom: SPACING.sm, left: SPACING.md, right: SPACING.md })
              .backgroundColor($r('app.color.brand_soft'))
              .borderRadius(RADIUS.sm)
              .copyOption(CopyOptions.LocalDevice)
          } else if (block.type === 'table') {
            // 表头行先铺，再逐行铺正文；外层圆角走既有 RADIUS 令牌。
            Column() {
              this.TableRow(block.header, true)
              ForEach(
                block.rows,
                (rowCells: RenderSpan[][], rowIndex: number) => {
                  this.TableRow(rowCells, false)
                },
                (rowCells: RenderSpan[][], rowIndex: number) => `tr-${blockIndex}-${rowIndex}`
              )
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .borderRadius(RADIUS.sm)
            .clip(true)
          }
        },
        (block: RenderBlock, blockIndex: number) => `blk-${blockIndex}-${block.type}`
      )
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 一段行内 spans → 一个 `Text`（Span 子组件承载行内样式）。
   *
   * 复制语义（b64 明示的行为变更，勿静默漂移）：`copyOption(LocalDevice)` 保留，
   * 但自 API 20 起 `Text` 含 Span 子组件时往剪贴板放的是渲染后的文本
   * （HTML 格式内容，SDK `text.d.ts` copyOption 段），`**粗**` / 反引号等原始
   * markdown 源码**不再**被复制。SDK 声明里没有「复制原文源码」的开关
   * （`bindSelectionMenu` 可自造菜单，但那不是 Phase-1 的面）——要恢复源码复制
   * 必须另行设计并在真机上验，本批只把这条变更写明。
   *
   * `prefix` 是列表条目的行首符（`• ` / `N. `），由页面生成、以普通 span 拼在最前；
   * 空串即无前缀。字号/行高由调用方按块种类给令牌；`forceBold` 给标题用
   * （标题 spans 多为无标志文本，不加此参会被 SpanRun 的 Normal 字重压掉）。
   */
  @Builder
  SpanText(spans: RenderSpan[], fontSize: number, lineHeight: number, forceBold: boolean, prefix: string) {
    Text() {
      if (prefix.length > 0) {
        this.SpanRun(prefix, false, false, false, '', false)
      }
      ForEach(
        spans,
        (span: RenderSpan) => {
          this.SpanRun(span.text, span.bold === true, span.italic === true, span.code === true,
            span.url === undefined ? '' : span.url, forceBold)
        },
        (span: RenderSpan, spanIndex: number) => `span-${spanIndex}`
      )
    }
    .fontSize(fontSize)
    .lineHeight(lineHeight)
    .fontColor($r('app.color.text_primary'))
    .width('100%')
    .textAlign(TextAlign.Start)
    .copyOption(CopyOptions.LocalDevice)
  }

  /**
   * 单个行内 span → 一个 `Span`：粗→`FontWeight.Bold`、斜→`FontStyle.Italic`、
   * 代码→`monospace`、链接→`brand` 色。四条映射各自独立打在同一条属性链上，
   * 故「粗体里的代码 / 链接」天然叠加，与模型的标志语义一致。
   *
   * 链接 Phase-1 只着色：**不挂任何点击处理**（Span 声明支持 onClick，
   * 本批明令不用——CDA-15 钉死全页无 onClick）。点不点、怎么点归后续批次。
   * 参数全为基础类型（`@Builder` 传对象快照口径，见 MessageRow 注释）；
   * `url` 空串表示非链接。字号不写在这里：Span 未设字号时继承父 `Text`
   * （SDK `span.d.ts` 继承清单含 fontSize/fontWeight 等），故标题的字号由
   * `SpanText` 的入参决定，本处只管字重/字形/字体族/颜色。
   */
  @Builder
  SpanRun(text: string, bold: boolean, italic: boolean, code: boolean, url: string, forceBold: boolean) {
    if (code) {
      Span(text)
        .fontFamily('monospace')
        .fontWeight(forceBold || bold ? FontWeight.Bold : FontWeight.Normal)
        .fontStyle(italic ? FontStyle.Italic : FontStyle.Normal)
        .fontColor(url.length > 0 ? $r('app.color.brand') : $r('app.color.text_primary'))
    } else {
      Span(text)
        .fontWeight(forceBold || bold ? FontWeight.Bold : FontWeight.Normal)
        .fontStyle(italic ? FontStyle.Italic : FontStyle.Normal)
        .fontColor(url.length > 0 ? $r('app.color.brand') : $r('app.color.text_primary'))
    }
  }

  /**
   * 表格行（b67 Phase-2a）：`Row` + 自动高度铺一行单元格，表头行与正文行共用这一份。
   *
   * 表头标志只做两件事：行底铺 `brand_soft`（正文行落 `page_background`），并把标志交给
   * 单元格作 `forceBold`。单元格 `layoutWeight(1)` 等分列宽——不用 `Grid`（`List` 内的
   * `Grid` 需要显式高度），也不横向滚动（列数上限与超限回退由模型层把住）。
   * 参数是基础类型/数组，遵守 `@Builder` 传对象按值快照的口径（见 `MessageRow` 注释）。
   */
  @Builder
  TableRow(cells: RenderSpan[][], isHeader: boolean) {
    Row() {
      ForEach(
        cells,
        (cellSpans: RenderSpan[], cellIndex: number) => {
          this.TableCell(cellSpans, isHeader)
        },
        (cellSpans: RenderSpan[], cellIndex: number) => `td-${cellIndex}`
      )
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .backgroundColor(isHeader ? $r('app.color.brand_soft') : $r('app.color.page_background'))
  }

  /**
   * 表格单元格（b67 Phase-2a）：一个 `Text` 承载该格的 `RenderSpan[]`，行内样式完全复用
   * `SpanRun`（不复制解析与样式映射）；`isHeader` 作 `forceBold`，表头一律加粗。
   *
   * 版式：`layoutWeight(1)` 等分列宽，`Text` 自动换行（不设单行截断/省略号），一律左对齐；
   * 空 span 数组就是一个空白格。边框用 `grid_line`，间距/字号/行高全走既有令牌。
   * 复制语义与既有正文一致、按格生效：`copyOption(LocalDevice)` 长按复制该格渲染后的文本
   * （整表复制不在本批）。
   */
  @Builder
  TableCell(spans: RenderSpan[], isHeader: boolean) {
    Text() {
      ForEach(
        spans,
        (span: RenderSpan) => {
          this.SpanRun(span.text, span.bold === true, span.italic === true, span.code === true,
            span.url === undefined ? '' : span.url, isHeader)
        },
        (span: RenderSpan, spanIndex: number) => `span-${spanIndex}`
      )
    }
    .fontSize(FONT.body)
    .lineHeight(LINE_HEIGHT.body)
    .fontColor($r('app.color.text_primary'))
    .textAlign(TextAlign.Start)
    .layoutWeight(1)
    .padding({ top: SPACING.xs, bottom: SPACING.xs, left: SPACING.sm, right: SPACING.sm })
    .border({ width: DIVIDER, color: $r('app.color.grid_line') })
    .copyOption(CopyOptions.LocalDevice)
  }

  /**
   * 空态：文件完整但没有任何可读消息（全是工具/用量事件也会这样）→ 「返回列表」有出路。
   *
   * 两套句子，按同一道闸门选择，页面不写第二份：
   * - 可发消息（`EMPTY_TITLE_SENDABLE` / `EMPTY_DETAIL_SENDABLE`）：这条会话确实一条消息都没有，
   *   而用户可以在下面写第一条（说明它先落共享仓库、再由电脑上的 DSH 投递）；
   * - 只读（`EMPTY_TITLE` / `EMPTY_DETAIL`）：本页没有可读内容，换个会话看看。
   * 两个分支的出口**都是** `BACK_LABEL`：空态必须有一个真动作。
   */
  @Builder
  EmptyMessages() {
    EmptyState({
      title: this.isSendableSession() ? EMPTY_TITLE_SENDABLE : EMPTY_TITLE,
      detail: this.isSendableSession() ? EMPTY_DETAIL_SENDABLE : EMPTY_DETAIL,
      actionLabel: BACK_LABEL,
      onAction: (): void => {
        router.back();
      }
    })
  }

  /**
   * 声明行、内容还没到本机（b40）：**不是错误**，也不声称会话不存在。
   *
   * 正文逐字取模型的 `DECLARED_DETAIL`（与列表行同一句，b48 措辞：声明已在本机创建、内容随后台同步到达），
   * 标题只陈述内容还没同步过来；
   * 出口与「没有可读消息」那支一样是「返回列表」（本页没有任何可点的会话内容）。
   */
  @Builder
  DeclaredPending() {
    EmptyState({
      title: DECLARED_TITLE,
      detail: DECLARED_DETAIL,
      actionLabel: BACK_LABEL,
      onAction: (): void => {
        router.back();
      }
    })
  }

  /**
   * 错误态：三段式 + 诊断行 + 「重试」。
   *
   * 第二按钮**不**走 `ErrorState.onOpenSettings`（文案固定「去设置」，本页要的是「返回列表」），
   * 所以 `onOpenSettings` 传 `null`，在组件外自己放一个 `ActionButton`。
   */
  @Builder
  ErrorBlock() {
    Column({ space: SPACING.md }) {
      ErrorState({
        what: ERROR_WHAT,
        why: this.errorText,
        next: ERROR_NEXT,
        diagnostics: this.diagnosticsText(CHAT_DETAIL_ERROR_CODE),
        onRetry: (): void => {
          this.load();
        },
        onOpenSettings: null
      })
      Row() {
        ActionButton({
          label: BACK_LABEL,
          actionEnabled: true,
          disabledReason: '',
          busy: false,
          variant: 'secondary',
          block: false,
          onTap: (): void => {
            router.back();
          },
          onBlockedTap: null
        })
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
    }
    .width('100%')
    .padding({ top: SPACING.lg, bottom: SPACING.lg })
    .alignItems(HorizontalAlign.Start)
  }

  /** 首次读取中：行内紧凑档，3 秒后可取消（只停止等待，不假装读完）。 */
  @Builder
  LoadingHint() {
    Column() {
      LoadingState({
        compact: true,
        title: loadingText('会话'),
        onCancel: (): void => {
          this.stopWaiting();
        }
      })
    }
    .width('100%')
    .padding({ top: SPACING.lg, bottom: SPACING.lg })
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 远程能力闸（b48C 建立，b51 把输入换成事实）：把「会话种类 / 有没有目标 / 目标实例 /
   * 该实例的授权」交给纯模型，拿回两个能力视图。
   *
   * **输入全部是读出来的事实，不是近似**（b48 评审 P2-1 的修复）：
   * - `hasTargetInstance` 由 `model/instanceTarget.resolveTargetInstance()` 按「归一后逐字相等」
   *   从目标行里解析（实例表先经 `targetRowsOf()` 投影成 `{id, url}`，令牌等字段不进本页）；
   *   地址非空只说明设置里填过东西，证明不了实例表里有一行属于它，
   *   所以**不能**再用地址长度冒充这个字段。解析不到（0 行 / 2 行以上命中）就是 `false`——
   *   显式未知，页面不猜；
   * - `grantsForTarget` 只取**那个实例**的授权（`grantedTools(grants, targetInstanceId, now)`），
   *   没有目标实例时显式空表：不把别的实例的授权借过来（I8 的调用方边界）。
   *
   * 本页仍然只消费 `converse`（与远程 DSH 对话，与种类无关）；`dotsTool` 由 dots 面那个模块
   * 消费，本页不读（`docs/CHAT-APP.md` §5）。这里只负责把诚实的事实喂给模型。
   */
  private remoteGate(): RemoteGateState {
    const nowMs: number = Date.now();
    const targetInstanceId: string = resolveTargetInstance(this.remoteUrl, this.targets);
    // I8：只传目标实例自己的授权；没有目标实例就没有「该实例的授权」可言（显式空表）。
    const grantsForTarget: string[] = [];
    if (targetInstanceId.length > 0) {
      const tools: GrantTool[] = grantedTools(this.grants, targetInstanceId, nowMs);
      for (const tool of tools) {
        grantsForTarget.push(tool);
      }
    }
    const input: RemoteGateInput = {
      kind: this.sessionKind,
      hasRemoteTarget: this.remoteUrl.length > 0,
      hasTargetInstance: targetInstanceId.length > 0,
      grantsForTarget: grantsForTarget
    };
    return remoteGateStateOf(input);
  }

  /**
   * 底部跳转出口「在电脑上继续」：**只跳转，不接管**（写入仍在电脑端）。
   *
   * 地址不可用时给出 `disabledReason`（由 `ActionButton` 在点击时 toast），而不是给一个点了
   * 没反应的假按钮；说明行用辅助字号 + 灰字，和顶部只读提示一样是「说明」而非操作。
   */
  @Builder
  ContinueOnPc() {
    Column({ space: SPACING.xs }) {
      ActionButton({
        label: '在电脑上继续',
        actionEnabled: this.remoteUrl.length > 0,
        disabledReason: '先在设置里填写电脑上的 DSH 地址',
        busy: false,
        variant: 'secondary',
        block: true,
        onTap: (): void => {
          this.continueOnPc();
        },
        onBlockedTap: null
      })
      Text('在电脑上继续：打开远程控制页，用你自己的 DSH 继续这条会话；本页只读，写入仍是电脑端的事。')
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
    }
    .width('100%')
    .padding({ top: SPACING.sm })
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 只读会话的底部（demo 放输入区的位置）：**一句事实，不是输入区**。
   *
   * 这一支只在电脑上人建的会话上出现（`tab-` 会话的底部是真实输入区，见 `ChatComposer`）：
   * 那些会话没有「此刻没人在用」的判据，平板写进去会与电脑上的写者分叉
   * （`docs/CHAT-SEND-PATH.md` §1），所以这里不画输入框、不画发送键、也不画灰掉的假控件：
   * 只说明内容是电脑写的、这里是同步过来的记录。
   */
  @Builder
  ReadOnlySlotNote() {
    Column({ space: SPACING.sm }) {
      Divider()
        .strokeWidth(DIVIDER)
        .color($r('app.color.divider'))
      Text(READ_ONLY_SLOT_NOTE)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
    }
    .width('100%')
    .padding({ top: SPACING.sm })
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 本机已经写成功的消息（b52 的乐观显示，b60 起与转录用户消息同形）：
   * 每条直接复用转录用户消息的渲染路径 `MessageRow('user', ...)`——靠右、`brand_soft`、
   * `RADIUS.md`、宽度上限与正文字体全由那一条路径决定，不自带第二套气泡样式。
   * b64 起唯一差别：电脑回执已到的条目在气泡下方多一行回执小字
   * （`isDelivered(item.id, ackIndex)` 门控，字面只有模型 `DELIVERED_TAG` 一份）；
   * 没有回执的条目与转录提问在屏幕上没有区别（正文同经 MessageBody 解析）。
   * 为什么还分开画：这些正文还没进转录的那一刻，转录里自然没有它们；一旦某条进了转录，
   * `reconcileLocalTexts` 在转录替换时把它退场（见 `load()`/`refreshTranscript()`），
   * 这里只画还没退场的那几条。列表按写入顺序；`@State` 数组每次换新，不原地修改。
   */
  @Builder
  LocalSentRows() {
    Column() {
      ForEach(
        this.localTexts,
        (item: LocalTextEntry, index: number) => {
          this.MessageRow('user', item.text, isDelivered(item.id, this.ackIndex) ? DELIVERED_TAG : '')
        },
        (item: LocalTextEntry, index: number) => `local-${index}-${item.text.length}`
      )
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    // 根节点必须是**容器组件**（同 Chats.ets：10905210 实测），与 Detail/Edit/Index/Settings 同形：
    // Stack 兜底 + PageLayout 作为其唯一子节点。
    Stack({ alignContent: Alignment.TopStart }) {
      PageLayout({
        title: this.chatTitle,
        subtitle: this.subtitle,
        onBack: () => {
          router.back();
        }
      }) {
        Column({ space: SPACING.md }) {
          // 顶部说明固定在顶部：无论列表滚到哪里都在
          this.SessionNotice()
          if (this.errorText.length > 0) {
            this.ErrorBlock()
          } else if (this.loading) {
            this.LoadingHint()
          } else if (this.declaredPending) {
            this.DeclaredPending()
          } else if (this.messages.length === 0) {
            this.EmptyMessages()
          } else {
            this.MessageList()
          }
          // 底部那一块在四选一内容区之外、列表之下：列表 layoutWeight(1) 吃剩余空间，它固定可见。
          //
          // b52：先是**可发消息的会话**（`tab-` 命名空间且种类已读出）——本机已写的消息 + 真实输入区。
          // 输入区自己按 `composerViewOf()` 决定渲不渲染（id 形状或转录就绪任一不满足就不出现），
          // 页面只把「会话 id / 种类已读出 / 单飞中 / 本机条数 / 失败原因 / 正文」这些事实传下去。
          //
          // 其余会话保持 b47/b48C 的口径：只在**真的有记录可谈**时渲染（内容已到、种类已知）——
          // 声明未同步态与「没有可读消息」态里既没有可继续的东西，也不该说「这里显示已经同步过来的
          // 记录」；那两句事实由上面的空态说。
          if (this.kindResolved && this.isSendableSession()) {
            this.LocalSentRows()
            ChatComposer({
              sessionId: this.chatId,
              sessionReady: this.kindResolved,
              busy: this.sendBusy,
              pendingCount: this.pendingCount,
              failureText: this.sendFailure,
              warningText: this.journalWarn,
              draft: this.draft,
              onDraftChange: (value: string): void => {
                this.draft = value;
              },
              onSend: (): void => {
                this.sendNow();
              }
            })
          } else if (this.kindResolved && !this.declaredPending && this.messages.length > 0) {
            if (this.remoteGate().converse.visible) {
              this.ContinueOnPc()
            } else {
              this.ReadOnlySlotNote()
            }
          }
        }
        .width('100%')
        .height('100%')
        .constraintSize({ maxWidth: CONTENT_MAX_WIDTH })
        .alignItems(HorizontalAlign.Start)
      }
    }
    .width('100%')
    .height('100%')
  }
}
