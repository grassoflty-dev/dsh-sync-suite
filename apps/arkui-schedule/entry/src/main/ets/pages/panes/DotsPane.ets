/**
 * dots 分段：真实只读会话列表 + 新建入口（b60，默认 dots）+ 只读授权视图（mod-shell-dots-pane / mod-dots-readonly）。
 *
 * 对外契约（Home 装配，一字未改）：
 *   - `@Prop deepLinkId`：深链携带的会话 id，预留给「按 id 打开指定 dots 会话」，当前不消费；
 *   - `@Prop active`：由 Home 按当前分段传入，根 Scroll 据此在 Visible / Hidden 间切换；
 *     Hidden 仍留在组件树上，切段不丢 @State（不卸载、@State 保留）；页级返回首页 Home.onPageShow() 会推进 dots tick 并触发本地索引重读（另一处推进是周期 settle 后的 globalRefreshCoordinator.reloadDots），页内切段不推进 tick、不重读——但 Chats 页在途 pull 可能尚未落地，读到的仍是上次结果（见文件头）。
 *
 * 数据链与 CloudChatPane 同源：`services/chatStore` 的 prepare / listChats + `model/chatList`
 * 的 filterBySegment / sortChats / chatSummaryLine，只取投影 preset 为 dots 的会话；
 * 不读 `chats/index.jsonl` 的 `kind`（投影胜出），不另建 store、不自行解析 JSON。
 * 点行进既有 `pages/ChatDetail`（只传 id，路由写法与 `pages/Chats.ets` 完全一致）。
 *
 * b53（mod-app-dots-target-facts）：只读消费 `services/instanceGrantStore`（仅 lastProblem / redacted
 * 两个 read API，不调 upsert / revoke）、`services/instanceStore`（只 list）与 `services/settingsStore`
 * （只 cached；首次挂载再异步 load 一次补齐），把「目标实例 / 命令工具」事实**整体交给纯模型**
 * `model/dotsTargetFacts.dotsTargetFacts()`：设置里的地址 → `resolveTargetInstance()` 解出唯一目标实例
 * → 只取**那个实例**的活跃授权 → `remoteGateStateOf().dotsTool`。列表上方那条紧凑授权行因此只说这一台
 * 目标实例的 view 工具 + 派生的命令工具事实（旧的「N 个实例已授权查看」跨实例并集已移进纯模型，
 * 面板不再自行累加，也就不可能把 A 实例的授权说成 B 实例的）。坏信封 / 存储不可用由 store 的 typed
 * problem _fail-closed_ 到「未授权 / 未知（原因）」，绝不声称权限存在。**发指令保持禁用**：原因写在
 * 禁用的 Text 上（渲染文案，不是日志），且逐字来自冻结闸门 `COMMAND_WORDING`（经纯函数
 * `placeholderRefusalReason`），没有手写拒绝文案。没有 grant UI / 没有 RPC / 没有配置面。
 * 加载 / 空 / 错误+重试 / 列表四态齐全，不渲染任何假行。
 * 空态经 `components/state/EmptyState` 显式 `showAction: false`：空态块本身只给一句事实，
 * 不渲染同步 / 导出形状的按钮（旧「下一步 + 刷新按钮」口径已作废）；b60 的新建入口与云端面板同位
 * （页头信息之后、四态之上，见 build()），空态时同样可达，空态块本身仍不带按钮。
 * 事实句前两句说明配置仓库前提与 dots 会话的两个来源（b40 起平板可以在新建弹层里选「dots 对话」
 * 创建一个 dots 会话，内容随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来），
 * 第三句按触发那一刻的本地索引说真话「本页显示上次读取到的同步结果」，不承诺结果时效性；
 * 重读只有三处：首次挂载 aboutToAppear()（兼 chatStore.prepare）、@Watch('onGlobalRefreshTick') 收到 tick 变化（Home 把 dotsRefreshTick 传入，Home.ets:540）、错误态用户按「重试」；
 * tick 两处推进：周期 settle 后的 globalRefreshCoordinator.reloadDots +1（Home.ets:172-177）、d90c75e 起 Home.onPageShow() 每次从其他页面返回首页（页级返回，Home.ets:256-263）无条件把 dots / cloudChat 两个 chat tick +1 → @Watch → 本地索引重读；页内切段（rail 分段来回切，Home.selectSection / Home.ets:499-502 只赋 section / drawerOpen）不推进 tick，保活面板不重读；旧注释把页级返回与页内切段混作一句话，对页内切段仍成立、对页级返回自 d90c75e 起不再成立，错在所指事件本身而非文案陈旧；
 * 重读只是 chatStore.listChats() 读本地会话索引，不跑网络 / 第二个周期 / 定时器 / toast；第三句保留是因为 Chats 页下拉 pullAndReload() 跑的是 v2 周期（mod-app-refresh-v2-path：与自动周期同一把单飞闸），
 * 回首页时该周期可能仍在飞行、落地晚于本次读取，面板仍是上次结果；没有谁订阅稍后的落地，下一次触发才反映；`pages/Chats.ets` 页面 onPageShow 真会重读、保留自己的句子，本面板不照抄。
 *
 * 历史锚点（守卫按源码文本钉住，勿当作现行语义）：
 * scaffold 原因旧值「dots 尚未接线」与禁用输入框 `输入给 dots 的指令…` 已随真列表移除，
 * 旧的过度承诺副标题（「可发指令 + 所有操作需你确认」口径）已被只读口径取代；
 * 只在本注释里留迁移记录；渲染树里不再有它们。
 */
import { common } from '@kit.AbilityKit';
import { promptAction, router } from '@kit.ArkUI';
import { loadingText } from '../../common/copy';
import { getFeatures } from '../../common/features';
import { embeddedHostPageRoute } from '../../common/platformFeatures';
import { DIVIDER, FONT, LINE_HEIGHT, SPACING, TOUCH_MIN } from '../../common/uiTokens';
import { ActionButton } from '../../components/ActionButton';
import { ChatCreateSheet } from '../../components/ChatCreateSheet';
import { EmptyState } from '../../components/state/EmptyState';
import { ErrorState } from '../../components/state/ErrorState';
import { LoadingState } from '../../components/state/LoadingState';
import { chatSummaryLine, filterBySegment, groupChatsByTime, sortChats } from '../../model/chatList';
import type { ChatIndexEntry, ChatKind, ChatTimeGroup } from '../../model/chatList';
import { DECLARED_DETAIL } from '../../model/chatDeclaration';
import type { DeclarationKind } from '../../model/chatDeclaration';
import { dotsTargetFacts } from '../../model/dotsTargetFacts';
import type { DotsTargetFacts, DotsTargetFactsInput } from '../../model/dotsTargetFacts';
import { problemText, TOOL_SESSION_PROMPT } from '../../model/instanceGrant';
import type { GrantProblem, RedactedGrant } from '../../model/instanceGrant';
import { targetRowsOf } from '../../model/instanceTarget';
import type { TargetRow } from '../../model/instanceTarget';
import { placeholderRefusalReason, remoteChannelVerified } from '../../model/remoteCommandDraft';
import { chatDeclarationStore } from '../../services/chatDeclarationStore';
import { chatStore } from '../../services/chatStore';
import type { ChatListResult } from '../../services/chatStore';
import { instanceGrantStore } from '../../services/instanceGrantStore';
import { instanceStore } from '../../services/instanceStore';
import { settingsStore } from '../../services/settingsStore';
import { describeError } from '../../services/scheduleStore';

/** 本分段只看 dots 会话；云端会话不在这里展示（分段切换只由 ShellRail 负责）。 */
const PANE_KIND: ChatKind = 'dots';

/** 打开弹层时默认选中的分段：本面板只列 dots 会话，所以默认就是它（与云端面板的 'cloud' 对偶）。 */
const PANE_SEGMENT: string = 'dots';

/** 新副标题：取代过度承诺的旧句，只陈述今天真做到的事（只读查看 + 发指令暂不可用）。 */
const DOTS_SUBTITLE: string = 'dots 只读查看会话，暂不能发指令。';

/** 只读授权行的固定片段：前缀 + 命令工具未授予的结论（view 权永不隐含 command 权）。 */
const GRANT_LINE_PREFIX: string = 'dots 权限（只读）：';
const GRANT_LINE_NO_COMMAND: string = `；命令工具 ${TOOL_SESSION_PROMPT} 未授予。`;

/**
 * b53：授权行的三种**目标事实**句（旧句「N 个实例已授权查看 …」是跨实例并集，已移进纯模型）。
 * 三句都只说事实，不给「去配置 / 去选择」这类指令：没有目标实例、该实例没有 view 授权、
 * 该实例有 view 授权（工具名由模型按 canonical 顺序给出）。命令结论仍走上面那条。
 */
const GRANT_LINE_NO_TARGET: string = '没有可控制的目标实例';
const GRANT_LINE_TARGET_VIEWS: string = '目标实例已授权查看';
const GRANT_LINE_NO_VIEWS: string = '该目标实例未授权查看';

/** 空态文案（b40 old→new / b46 再改）：第一句与第三句逐字不变（配置仓库前提 / 只读现状）；第二句旧值把内部词「声明」当成用户动作（读起来像要用户办一道手续），既没交代内容怎么到，又把电脑写成建造方；新句只陈述两件真事——用户做过什么（在新建弹层里选「dots 对话」并创建）与后台同步的事实（内容随后台同步到达），电脑端 Dots 预设保留为第二个来源（电脑上以 Dots 模式新建的会话也会同步过来）。b60 起本面板有了新建按钮（默认选「dots 对话」的弹层，见 build() 入口），本句仍逐字保留不改——它陈述的弹层路径对该入口同样为真，改文案不在本批范围。第三句只说「本页显示上次读取到的同步结果」而不说「最近一次」——重读来自 aboutToAppear、@Watch 的 tick 变化（周期 settle 与每次回到首页 Home.onPageShow() 两处推进）与错误态重试，只读本地会话索引；回首页虽会重读，但 Chats 页在途 pull 未落地时仍可能是上次结果（详见文件头），故不承诺时效性。 */
const EMPTY_DOTS_TITLE: string = '还没有 dots 对话';
const EMPTY_DOTS_DETAIL: string =
  '先在设置里配置仓库；dots 会话可以在新建弹层里选「dots 对话」创建，内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。';

/** 兜底失败句（与 store 的 typed 写失败文案同一句；store 对页面永不抛，这里只是 belt）。 */
const WRITE_FAILED: string = '声明没有写成功，没有创建任何东西';

/** 错误态：为什么由 `errorText` 给，这里只给一句可执行的排查方向。 */
const ERROR_WHAT: string = '读取 dots 会话失败';
const ERROR_NEXT: string = '先确认本机拉取过同步仓库，再点重试';

@Component
export struct DotsPane {
  /** 深链 id：预留给后续按 id 打开指定 dots 会话。 */
  @Prop deepLinkId: string = '';
  /** 保活可见性：Home 当前分段为 dots 时传 true。 */
  @Prop active: boolean = true;
  /**
   * 首页全局下拉刷新的读回信号（mod-home-global-refresh）：tick 有两处推进——周期 settle 后的
   * globalRefreshCoordinator.reloadDots +1（Home.ets:172-177）、d90c75e 起 Home.onPageShow() 每次从其他页面返回首页（页级返回，Home.ets:256-263）无条件 +1（两个 chat tick）；页内切段（Home.selectSection / Home.ets:499-502）不推进 tick、不重读；
   * Home 把 dotsRefreshTick 传入（Home.ets:540）。
   * 本面板是保活 @Component，框架不会调用自己的 onPageShow，只能通过 @Watch 接收外壳传来的 prop；
   * 这里**只重读 chatStore 的本地会话索引**（无网络、无第二个周期、无定时器、无 toast），
   * 与 aboutToAppear 共用同一条 reload()。注意：Chats 页在途 pull 可能晚于本次读取落地，
   * 此刻读到的仍是上次结果（详见文件头），故此信号不保证已经呈现「最近一次」同步。
   */
  @Prop @Watch('onGlobalRefreshTick') globalRefreshTick: number = 0;

  /** 全部 dots 会话（已排序、已按投影 preset 过滤）；重读于 aboutToAppear / 错误态重试 / tick 变化（周期 settle 与回到首页两处推进），读触发时的本地索引，Chats 在途 pull 未落地时仍是上次结果。 */
  @State chats: ChatIndexEntry[] = [];
  /** 读取失败原因；空串 = 无错误。 */
  @State errorText: string = '';
  /** 首次读取中。 */
  @State loading: boolean = true;
  /** 只读授权行（aboutToAppear / 设置补读 / 全局 tick 各重算一次；坏信封 / 空表 fail-closed 到「未授权 / 未知」）。 */
  @State grantLine: string = '';
  /** 发指令禁用原因：逐字来自 COMMAND_WORDING，经纯函数派生；常量与面板都不写第二份中文。 */
  @State refusalReason: string = '';

  // ---- b60：新建声明（标题输入与种类选择在 `components/ChatCreateSheet`，这里只持有状态与回调，与云端面板同款） ----
  /** 声明写入进行中（重复点击不产生第二次写；弹层按钮同时转忙碌）。 */
  @State creating: boolean = false;
  /** 失败原因（模型的 typed 中文句；空串 = 不显示，弹层保持打开）。 */
  @State createReason: string = '';
  /** 新建弹层开关（与 `bindSheet` 唯一绑定）。 */
  @State showCreateSheet: boolean = false;

  /**
   * 本机 DSH 的准备状态行（b64 P1c）：与云端面板、宿主页看的是同一帧准备快照
   * （鸿蒙覆盖层的准备服务写 AppStorage，本面板只读）。
   *
   * 刻意**不用** `@State`：本面板的八个 `@State` 是结构守卫钉住的契约（SG-S7），
   * 而这一行不是本面板的状态——它只是同一条准备的第二个显示点。共享层（Android）恒空串，
   * 因此入口下方不渲染任何多余行。
   */
  @StorageLink('embeddedHost.statusLine') embeddedPrepareLine: string = '';

  /**
   * 设置缓存是否已补读过（b53）。**普通字段**，不是 `@State`：它不参与渲染，
   * 而本面板的 `@State` 恰好八个是守卫钉住的契约（structureGuards SG-S7，b60 起含新建弹层三态）。
   */
  private settingsLoaded: boolean = false;
  /** 组件是否已销毁（b53）：异步补读设置回来后不再写 `@State`（普通字段同上）。 */
  private disposed: boolean = false;

  aboutToAppear(): void {
    chatStore.prepare(getContext(this) as common.UIAbilityContext);
    this.reload();
    this.grantLine = this.buildGrantLine();
    this.refusalReason = this.buildRefusalReason();
    // 首帧 `cached()` 可能还是 null（设置从没加载过）。本面板是保活的，框架不会再调 aboutToAppear，
    // 所以这一次异步补读只能自己发：读完重算两条事实，不订阅、不定时、不弹 toast。
    this.loadSettingsOnce();
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  /**
   * 提交一次声明：与云端面板 submitCreate 同款，只把种类原样交给 store——
   * 成功后关弹层、重读列表（声明行由 `chatStore.listChats()` 的合并直接出现，不必等一次 pull），
   * 失败则把模型的 typed 原因留在弹层里（不关、不 toast：用户还在输入，原因要能看见）。
   * 种类由弹层选定的 segment 换算（`components/ChatCreateSheet.declaredKind()`），本面板不重新推导；
   * 打开弹层时默认 dots（`PANE_SEGMENT`），用户仍可在弹层里改选。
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
        // 成功提示与列表行的现状句逐字同一份（`DECLARED_DETAIL`）：两者说的是同一件事，不允许各自漂移。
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

  /** 外壳全局刷新信号有两源：一次周期 settle，以及从其他页面返回首页这一页级事件 Home.onPageShow()（页内切段不推进 tick）；这里只从 chatStore 重读本地会话索引、并从本地缓存重算两条目标/命令事实，不跑同步 / 网络 / 定时器；Chats 页在途 pull 未落地时仍是上次结果（见文件头）。 */
  onGlobalRefreshTick(): void {
    this.reload();
    // 回到首页时设置可能刚被改过：只重算两条本地事实（同一个 `factsOf()`），不跑周期、不弹 toast。
    this.grantLine = this.buildGrantLine();
    this.refusalReason = this.buildRefusalReason();
  }

  /**
   * 一次性补齐设置缓存（b53）：`cached()` 只返回「最近一次 load 的结果」，首次挂载可能还是 null；
   * 不补读的话，两条事实会一直停在「没有目标」这个悲观值上（宁可悲观，也绝不冒充权限）。
   *
   * 只在这里读一次、失败不重试：读失败就保持悲观事实（空地址 ⇒ `no-instance`），不弹 toast、
   * 不抛给渲染层；`disposed` 守卫保证异步回来后不写已经销毁的组件状态。
   */
  private async loadSettingsOnce(): Promise<void> {
    if (this.settingsLoaded) {
      return;
    }
    this.settingsLoaded = true;
    try {
      await settingsStore.load(getContext(this) as common.UIAbilityContext);
    } catch {
      return;
    }
    if (this.disposed) {
      return;
    }
    this.grantLine = this.buildGrantLine();
    this.refusalReason = this.buildRefusalReason();
  }

  // ------------------------------------------------------------------ 数据

  /**
   * 目标 / 命令事实：**只在这里**把四件事实各读一次，判决整体交给纯模型 `dotsTargetFacts()`。
   *
   * - `settingsStore.cached()`：零 IO 的已加载设置（首次挂载可能还是 null ⇒ 空地址 ⇒ 没有目标，
   *   随后 `loadSettingsOnce()` 补齐并重算）；
   * - `instanceStore.list()` 经 `targetRowsOf()` 投影成 `{id, url}`（结构上没有令牌）；
   * - `instanceGrantStore.lastProblem()`：不是 `ok` 时授权表**证明不了**任何权限，按空表传下去
   *   （fail-closed；授权行仍由 `buildGrantLine()` 说 typed 原因，两件事不互相冒充）；
   * - `redacted(nowMs)`：与 `lastProblem()` 同一次加载、同一个时刻。
   *
   * 面板不再自己数「有几条活跃授权行」、不再跨实例求 view 工具并集：那正是 b51 §7.36 登记的
   * 双向不一致（A 的授权说成 B 的 / 没授权说成没目标），判据现在只有纯模型一份。
   */
  private factsOf(): DotsTargetFacts {
    const nowMs: number = Date.now();
    const problem: GrantProblem = instanceGrantStore.lastProblem();
    const views: RedactedGrant[] = instanceGrantStore.redacted(nowMs);
    const cached = settingsStore.cached();
    const remoteUrl: string = cached === null ? '' : cached.remoteUrl;
    let rows: TargetRow[] = [];
    try {
      rows = targetRowsOf(instanceStore.list());
    } catch {
      rows = [];
    }
    // 授权表证明不了权限时传空表：宁可说「没有授权」，也绝不把读不到升级成「有」。
    const grants: RedactedGrant[] = [];
    if (problem === 'ok') {
      for (const view of views) {
        grants.push(view);
      }
    }
    const input: DotsTargetFactsInput = {
      remoteUrl: remoteUrl,
      targets: rows,
      grants: grants,
      nowMs: nowMs
    };
    return dotsTargetFacts(input);
  }

  /**
   * 只读授权行：只调 `instanceGrantStore.lastProblem()` / `redacted()`（`redacted()` 在 `factsOf()` 里），
   * 绝不 grant / revoke。坏信封 / 存储不可用 → 「未授权 / 未知（typed 原因）」+ 命令未授予，
   * 绝不声称权限存在；健康表 → 这一台**目标实例**的事实：没有目标实例 / 该实例未授权查看 /
   * 该实例的 view 工具（canonical 顺序），命令工具固定给「未授予」结论（view 权永不隐含 command 权）。
   */
  private buildGrantLine(): string {
    const problem: GrantProblem = instanceGrantStore.lastProblem();
    const tail: string = GRANT_LINE_NO_COMMAND;
    if (problem !== 'ok') {
      return `${GRANT_LINE_PREFIX}未授权 / 未知（${problemText(problem)}）${tail}`;
    }
    const facts: DotsTargetFacts = this.factsOf();
    if (!facts.hasTarget) {
      return `${GRANT_LINE_PREFIX}${GRANT_LINE_NO_TARGET}${tail}`;
    }
    if (facts.viewTools.length === 0) {
      return `${GRANT_LINE_PREFIX}${GRANT_LINE_NO_VIEWS}${tail}`;
    }
    return `${GRANT_LINE_PREFIX}${GRANT_LINE_TARGET_VIEWS} ${facts.viewTools.join(' / ')}${tail}`;
  }

  /**
   * 禁用原因 = 前置条件 → 闸门文案的唯一映射（纯函数在 model 里，面板只喂布尔、只渲染结果）。
   *
   * 三个布尔全部来自 `factsOf()` 的同一次判决：**目标是否存在**不再由「有没有授权行」反推
   * （那是旧缺陷的另一种说法）。没有目标实例 ⇒ 事实句；有目标但未显式授予 session.prompt ⇒
   * 未授权句；已授权但通道未过真机门禁 ⇒ 通道未校验句。今天 `remoteChannelVerified()` 恒 false。
   */
  private buildRefusalReason(): string {
    const facts: DotsTargetFacts = this.factsOf();
    return placeholderRefusalReason({
      hasTarget: facts.hasTarget, commandGranted: facts.commandGranted, remoteVerified: remoteChannelVerified()
    });
  }

  /** 读 `chats/index.jsonl` → 只取 dots 段 → 按更新时间倒序。失败只落 `errorText`，不抛。 */
  private async reload(): Promise<void> {
    this.errorText = '';
    this.loading = true;
    try {
      const result: ChatListResult = await chatStore.listChats();
      if (!result.ok) {
        this.chats = [];
        this.errorText = result.reason === undefined ? ERROR_WHAT : result.reason;
        this.loading = false;
        return;
      }
      this.chats = sortChats(filterBySegment(result.entries, PANE_KIND), 'updated');
    } catch (error) {
      this.chats = [];
      this.errorText = `${ERROR_WHAT}：${describeError(error)}`;
    }
    this.loading = false;
  }

  /**
   * 进内嵌本地宿主（b64 P1a）：与云端面板同一入口，只在 HarmonyOS 构建时渲染（见 CloudChatPane 同名方法）。
   * `preset=dots` 只是启动意图：rc.3 Web UI 无 preset 路由，宿主界面从会话总览打开；
   * 本面板的原生 dots 列表与只读授权行照常保留（落入宿主的是本机新建的 dots 会话，peer 会话仍走原生详情）。
   */
  private openLocalHost(): void {
    const route: string = embeddedHostPageRoute();
    if (route.length === 0) {
      return;
    }
    const params: Record<string, string> = { 'preset': 'dots' };
    router.pushUrl({ url: route, params: params }).catch((error: Error) => {
      promptAction.showToast({ message: `打开本地 DSH 失败：${describeError(error)}` });
    });
  }

  /** 进只读详情：与 `pages/Chats.ets` 一字一致，只传 id，不传会话正文。 */
  private openDetail(id: string): void {
    const params: Record<string, string> = { 'id': id };
    router.pushUrl({ url: 'pages/ChatDetail', params: params }).catch((error: Error) => {
      promptAction.showToast({ message: `打开会话失败：${describeError(error)}` });
    });
  }

  // ------------------------------------------------------------------ UI

  /** 一行会话：标题 + 摘要；整行可点，触摸目标 ≥ TOUCH_MIN。 */
  @Builder
  ChatRow(id: string, title: string, summary: string) {
    Column({ space: SPACING.xs }) {
      Text(title)
        .fontSize(FONT.body)
        .lineHeight(LINE_HEIGHT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .textAlign(TextAlign.Start)
      Text(summary)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .textAlign(TextAlign.Start)
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN })
    .padding({ top: SPACING.md, bottom: SPACING.md })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.openDetail(id);
    })
  }

  /**
   * 行第二行：声明行渲染模型合并进来的现状句（`entry.detail`，逐字 `DECLARED_DETAIL`），
   * 导出条目渲染「时间 · 条数」。与云端面板同款出口，本面板不重写那句话——
   * 否则本面板新建的 dots 声明行会误显「0 条消息」。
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
   * 没有点击、不携带任何 id；字号/颜色走既有辅助文字令牌（与摘要行同口径）。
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
   * 会话列表：行间 1vp 细线；滚动交给面板根 Scroll（竖屏 / 横屏都只有一层滚动容器）。
   *
   * b63b 时间分组：外层只遍历 `groupChatsByTime(this.chats)` 的组（标题 + 组内行），
   * 行仍只经内层 `ForEach(group.chats, ...)` 从已排序的 `this.chats` 摊平而来；
   * 分组不重排、不新增重读（读触发仍只有 aboutToAppear / tick / 重试三处）。
   */
  @Builder
  ChatList() {
    Column() {
      ForEach(
        groupChatsByTime(this.chats),
        (group: ChatTimeGroup) => {
          Column() {
            this.GroupHeader(group.label)
            ForEach(
              group.chats,
              (item: ChatIndexEntry) => {
                Column() {
                  this.ChatRow(item.id, item.title, this.summaryOf(item))
                  Divider()
                    .strokeWidth(DIVIDER)
                    .color($r('app.color.divider'))
                }
                .width('100%')
              },
              (item: ChatIndexEntry) => `dots-chat-${item.id}`
            )
          }
          .width('100%')
        },
        (group: ChatTimeGroup) => `dots-chat-group-${group.key}`
      )
    }
    .width('100%')
  }

  /** 空态（没有投影为 dots 的会话）：只讲事实；新建入口在 build() 四态之上（与云端面板同位），空态块本身显式不渲染按钮。 */
  @Builder
  EmptyChats() {
    EmptyState({
      title: EMPTY_DOTS_TITLE,
      detail: EMPTY_DOTS_DETAIL,
      showAction: false
    })
  }

  /** 加载中：行内紧凑档，只显示等待，不阻塞后续重试。 */
  @Builder
  LoadingHint() {
    Column() {
      LoadingState({
        compact: true,
        title: loadingText('dots 会话')
      })
    }
    .width('100%')
    .padding({ top: SPACING.lg, bottom: SPACING.lg })
    .alignItems(HorizontalAlign.Start)
  }

  /** 读取失败：三段式 + 重试；「去设置」不在这里给（唯一设置出口是 rail 齿轮）。 */
  @Builder
  ErrorBlock() {
    Column() {
      ErrorState({
        what: ERROR_WHAT,
        why: this.errorText,
        next: ERROR_NEXT,
        onRetry: (): void => {
          this.reload();
        }
      })
    }
    .width('100%')
    .padding({ top: SPACING.lg, bottom: SPACING.lg })
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 新建弹层正文：标题输入 + 种类选择 + 失败原因 + 「取消 / 创建」全在组件里，与云端面板同款装配。
   *
   * 本面板只把状态与两个回调接进去，提交仍走 `submitCreate()`（先写声明文件，成功才关弹层）。
   * 默认种类 = 本面板的分段（dots 对话），用户仍可在弹层里改选纯云端对话。
   */
  @Builder
  CreateSheet() {
    ChatCreateSheet({
      busy: this.creating,
      reason: this.createReason,
      initialSegment: PANE_SEGMENT,
      onSubmit: (title: string, kind: DeclarationKind): void => {
        this.submitCreate(title, kind);
      },
      onClose: (): void => {
        this.showCreateSheet = false;
      }
    })
  }

  build() {
    Scroll() {
      Column({ space: SPACING.md }) {
        Row() {
          Text('dots')
            .fontSize(FONT.title)
            .lineHeight(LINE_HEIGHT.title)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(`发指令（${this.refusalReason}）`)
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.text_secondary'))
            .height(TOUCH_MIN)
            .padding({ left: SPACING.sm, right: SPACING.sm })
            .enabled(false)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .border({ width: { bottom: DIVIDER }, color: $r('app.color.divider') })

        Text(DOTS_SUBTITLE)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')

        Text(this.grantLine)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })

        // b60：页头信息与三态之间只有一个新建入口——全宽主操作，与云端面板同一相对位置；
        // 标签取本分段名「dots 对话」加「新建」前缀（不借用云端字样）；种类在弹层里可改选，
        // 打开时默认本面板分段 dots（PANE_SEGMENT）。入口无条件渲染：空态同样可达。
        ActionButton({
          label: '新建 dots 对话',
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

        // b64 P1a：内嵌本地宿主入口（与云端面板同款双条件门控）。原生 dots 列表/授权行照常保留在上/下文，
        // 本入口只多开一个本机宿主页面；Android 构建不渲染，行为与改动前一致。
        if (getFeatures().embeddedHost && embeddedHostPageRoute().length > 0) {
          ActionButton({
            label: '本地 DSH',
            actionEnabled: true,
            disabledReason: '',
            busy: false,
            variant: 'secondary',
            block: true,
            onTap: (): void => {
              this.openLocalHost();
            },
            onBlockedTap: null
          })
          // b64 P1c：入口下方显示后台准备的同一个状态（准备中 / 就绪 / 失败+原因）；
          // 准备中点进去看到的是进度而不是白屏。
          if (this.embeddedPrepareLine.length > 0) {
            Text(this.embeddedPrepareLine)
              .fontSize(FONT.caption)
              .lineHeight(LINE_HEIGHT.caption)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
          }
        }

        if (this.errorText.length > 0) {
          this.ErrorBlock()
        } else if (this.loading && this.chats.length === 0) {
          this.LoadingHint()
        } else if (this.chats.length > 0) {
          this.ChatList()
        } else {
          this.EmptyChats()
        }
      }
      .width('100%')
      .padding({ left: SPACING.lg, right: SPACING.lg, top: SPACING.md, bottom: SPACING.xl })
    }
    .width('100%')
    .height('100%')
    .visibility(this.active ? Visibility.Visible : Visibility.Hidden)
    .bindSheet(this.showCreateSheet, this.CreateSheet(), {
      height: SheetSize.MEDIUM,
      dragBar: true,
      showClose: true,
      onDisappear: (): void => {
        this.showCreateSheet = false;
      }
    })
  }
}
