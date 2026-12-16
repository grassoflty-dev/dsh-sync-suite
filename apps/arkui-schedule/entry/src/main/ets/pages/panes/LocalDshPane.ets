/**
 * 本地 DSH 分段（b69 mod-app-entry-merge）：一个入口、一张只读同步会话列表、一个新建电脑端会话入口。
 *
 * 由来：b69 把原来的 `dots` 与 `云端对话` 两节合并为一节 `本地 DSH`，两个旧面板
 * （`DotsPane` / `CloudChatPane`）合并为本组件。Dots 不再是 app 级入口，而是内嵌本机宿主里的
 * 一个会话模式（`dots` 预设，显示名 `Dots 模式`）；云端类会话的预设 `chat` 显示名 `官方对话`。
 *
 * 对外契约（Home 装配）：
 *   - `@Prop deepLinkId`：深链携带的会话 id，预留「按 id 打开指定会话」，当前不消费；
 *   - `@Prop active`：由 Home 按当前分段传入，根 Scroll 据此在 Visible / Hidden 间切换；
 *     Hidden 仍留在组件树上，切段不丢 @State；页级返回首页 Home.onPageShow() 与周期读回
 *     钩子都推进 `localDshRefreshTick`，经 `@Watch` 触发本地索引重读；页内切段不重读；
 *   - `@Prop @Watch('onGlobalRefreshTick') globalRefreshTick`：外壳传入的唯一读回信号。
 *
 * 三件事（外加从旧 dots 面板原样保留的只读目标权限事实行）：
 * 1. **打开本地 DSH**：`getFeatures().embeddedHost && embeddedHostPageRoute().length > 0`
 *    双条件门控（Android 构建不渲染；共享层零宿主页字面量），路由只经平台钩子取；不传 preset
 *    参数——宿主没有 preset 路由，模式在宿主内新建会话时选。入口下方显示后台准备的同一个状态行
 *    （`@StorageLink('embeddedHost.statusLine')`，只读）。
 * 2. **同步会话（只读）**：`chatStore.listChats()` 已做预设准入（只保留投影 / 声明派生为
 *    `chat` / `dots` 的会话），这里不再按分段过滤；一次 `sortChats(entries, 'updated')`
 *    按更新时间倒序，仍走 `groupChatsByTime` 时间分组。行保留标题 + 摘要，并显示模式徽章：
 *    `官方对话`（中性令牌）/ `Dots 模式`（品牌蓝 token，浅色 / 深色可读）；点行进既有
 *    `pages/ChatDetail`（只传 `id`，与 `pages/Chats.ets` 一致）。列表徽章只认投影派生的
 *    `preset`，绝不读 `chats/index.jsonl` 的 `kind`。
 * 3. **新建电脑端会话**：打开既有 `ChatCreateSheet`（机制、校验、typed 失败文案都在组件 / 纯模型里），
 *    声明种类选 `官方对话`（`chat` 预设）/ `Dots 模式`（`dots` 预设）。本页只经
 *    `services/chatDeclarationStore.declare(title, kind)` 写声明文件；一条声明创建一个电脑端
 *    会话（电脑端随后台同步按 kind 选预设采纳），本页不写 `chats/**`、不等回执、不创建本地宿主会话。
 *    模式在创建时选定，本页不提供任何「创建后切换模式」的入口或话术（宿主同样只在空白会话时可改）。
 *
 * 只读目标事实（b53 / 原 DotsPane 契约原样保留）：`services/instanceGrantStore` 仅 lastProblem /
 * redacted 两个 read API、`services/instanceStore.list` 与 `settingsStore.cached` 交给纯模型
 * `model/dotsTargetFacts.dotsTargetFacts()` 判决；坏信封 / 存储不可用 fail-closed 到
 * 「未授权 / 未知（原因）」。命令工具保持禁用，原因逐字来自 COMMAND_WORDING 闸门
 * （`placeholderRefusalReason`）；没有 grant UI / RPC / 写盘。
 *
 * 状态与边界：`@State` 八个（chats / errorText / loading / grantLine / refusalReason /
 * creating / createReason / showCreateSheet），全部有渲染落点；不新增定时器、不新增路由、
 * 不碰同步仓库写入与宿主生命周期。空态 / 加载 / 错误 / 列表四态沿用旧面板经
 * `components/state/*` 的同一套接入，空态显式 `showAction: false`（不渲染同步 / 导出按钮）。
 */
import { common } from '@kit.AbilityKit';
import { promptAction, router } from '@kit.ArkUI';
import { loadingText } from '../../common/copy';
import { getFeatures } from '../../common/features';
import { embeddedHostPageRoute } from '../../common/platformFeatures';
import { DIVIDER, FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../../common/uiTokens';
import { ActionButton } from '../../components/ActionButton';
import { ChatCreateSheet } from '../../components/ChatCreateSheet';
import { EmptyState } from '../../components/state/EmptyState';
import { ErrorState } from '../../components/state/ErrorState';
import { LoadingState } from '../../components/state/LoadingState';
import { chatSummaryLine, groupChatsByTime, sortChats } from '../../model/chatList';
import type { ChatIndexEntry, ChatTimeGroup } from '../../model/chatList';
import { DECLARED_DETAIL } from '../../model/chatDeclaration';
import type { DeclarationKind } from '../../model/chatDeclaration';
import { KIND_LABEL_CLOUD, KIND_LABEL_DOTS } from '../../model/chatConversation';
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

/** 打开弹层时默认选中的种类：`cloud`（`官方对话`，对应声明 kind `chat`）。 */
const PANE_SEGMENT: string = 'cloud';

/** 新只读副标题：陈述今天真做到的事（只读查看 + 发指令暂不可用）；旧过度承诺句绝迹。 */
const PANE_SUBTITLE: string = '同步会话只读查看，暂不能发指令。';

/** 只读授权行的固定片段：前缀 + 命令工具未授予的结论（view 权永不隐含 command 权，沿用原 dots 面板口径）。 */
const GRANT_LINE_PREFIX: string = 'dots 权限（只读）：';
const GRANT_LINE_NO_COMMAND: string = `；命令工具 ${TOOL_SESSION_PROMPT} 未授予。`;

/** 授权行的三种目标事实句（没有目标 / 有目标未授权 view / 有目标已授权 view）。 */
const GRANT_LINE_NO_TARGET: string = '没有可控制的目标实例';
const GRANT_LINE_TARGET_VIEWS: string = '目标实例已授权查看';
const GRANT_LINE_NO_VIEWS: string = '该目标实例未授权查看';

/**
 * 空态文案：只讲事实（配置仓库前提 / 两种创建路径 / 只读现状）；不写「声明」等内部词，不给按钮。
 * 模式只在创建时选择：这里只说「新建（选择…）」，绝不说创建后切换 / 改动模式。
 */
const EMPTY_LOCAL_DSH_TITLE: string = '还没有同步会话';
const EMPTY_LOCAL_DSH_DETAIL: string =
  '先在设置里配置仓库；电脑端会话可以在本页新建（选择「官方对话」或「Dots 模式」），内容会随后台同步到达；电脑上以「官方对话」或「Dots 模式」新建的会话也会同步过来；本页显示上次读取到的同步结果。';

/** 兜底失败句（与 store 的 typed 写失败文案同一句；store 对页面永不抛，这里只是 belt）。 */
const WRITE_FAILED: string = '声明没有写成功，没有创建任何东西';

/** 错误态：为什么由 `errorText` 给，这里只给一句可排查方向。 */
const ERROR_WHAT: string = '读取同步会话失败';
const ERROR_NEXT: string = '先确认本机拉取过同步仓库，再点重试';

@Component
export struct LocalDshPane {
  /** 深链 id：预留给后续按 id 打开指定同步会话。 */
  @Prop deepLinkId: string = '';
  /** 保活可见性：Home 当前分段为 localDsh 时传 true。 */
  @Prop active: boolean = true;
  /**
   * 外壳全局读回信号（周期 settle 与 Home.onPageShow 两处推进同一个 `localDshRefreshTick`）。
   * 本面板是保活 @Component，拿不到自己的 onPageShow，只能经 @Prop 接收；@Watch 里只重读本地索引，
   * 不跑网络 / 不跑第二个周期 / 不建定时器 / 不弹 toast。
   */
  @Prop @Watch('onGlobalRefreshTick') globalRefreshTick: number = 0;

  /** 全部同步会话（已准入、按更新时间倒序）。 */
  @State chats: ChatIndexEntry[] = [];
  /** 读取失败原因；空串 = 无错误。 */
  @State errorText: string = '';
  /** 首次读取中。 */
  @State loading: boolean = true;
  /** 只读授权行（aboutToAppear / 设置补读 / 全局 tick 各重算一次；坏信封 / 空表 fail-closed）。 */
  @State grantLine: string = '';
  /** 发指令禁用原因：逐字来自 COMMAND_WORDING，经纯函数派生；常量与面板都不写第二份中文。 */
  @State refusalReason: string = '';

  // ---- 新建声明（标题输入与种类选择在 `components/ChatCreateSheet`，这里只持有状态与回调） ----
  /** 声明写入进行中（重复点击不产生第二次写；弹层按钮同时转忙碌）。 */
  @State creating: boolean = false;
  /** 失败原因（模型的 typed 中文句；空串 = 不显示，弹层保持打开）。 */
  @State createReason: string = '';
  /** 新建弹层开关（与 `bindSheet` 唯一绑定）。 */
  @State showCreateSheet: boolean = false;

  /**
   * 本机 DSH 的准备状态行（b64 P1c）：与旧面板、宿主页读同一帧准备快照
   * （鸿蒙覆盖层的准备服务写 AppStorage，本面板只读）。共享层（Android）恒空串，不渲染多余行。
   * 刻意不用 `@State`：八个 `@State` 是结构守卫钉住的契约（SG-S7），这一行只是同一条准备的第二个显示点。
   */
  @StorageLink('embeddedHost.statusLine') embeddedPrepareLine: string = '';

  /** 设置缓存是否已补读过（b53）。普通字段，不是 @State（不参与渲染）。 */
  private settingsLoaded: boolean = false;
  /** 组件是否已销毁（b53）：异步补读设置回来后不再写 @State。 */
  private disposed: boolean = false;

  aboutToAppear(): void {
    chatStore.prepare(getContext(this) as common.UIAbilityContext);
    this.reload();
    this.grantLine = this.buildGrantLine();
    this.refusalReason = this.buildRefusalReason();
    // 首帧 `cached()` 可能还是 null；保活面板拿不到第二次 aboutToAppear，所以异步补读一次，
    // 读完重算两条事实，不订阅、不定时、不弹 toast。
    this.loadSettingsOnce();
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  /**
   * 提交一次声明：成功后关弹层、重读列表（声明行由 `chatStore.listChats()` 的合并直接出现，
   * 不必等一次 pull），失败则把模型的 typed 原因留在弹层里（不关、不 toast：用户还在输入）。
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

  /** 外壳全局刷新信号：只从 chatStore 重读本地会话索引，并重算两条本地目标 / 命令事实；不跑周期 / 不定时 / 不 toast。 */
  onGlobalRefreshTick(): void {
    this.reload();
    this.grantLine = this.buildGrantLine();
    this.refusalReason = this.buildRefusalReason();
  }

  /**
   * 一次性补齐设置缓存（b53）：`cached()` 只返回最近一次 load 的结果，首次挂载可能还是 null；
   * 只在这里读一次、失败不重试：读失败保持悲观事实（空地址 ⇒ no-instance），不弹 toast、不抛给渲染层；
   * `disposed` 守卫保证异步回来后不写已销毁组件状态。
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
   * 目标 / 命令事实：只在这里把四件事实各读一次，判决整体交给纯模型 `dotsTargetFacts()`。
   * - `settingsStore.cached()`：零 IO 的已加载设置（首次可能为 null ⇒ 没有目标，随后补读重算）；
   * - `instanceStore.list()` 经 `targetRowsOf()` 投影成 `{id, url}`（结构上没有令牌）；
   * - `instanceGrantStore.lastProblem()`：不是 `ok` 时授权表证明不了任何权限，按空表传下去；
   * - `redacted(nowMs)`：与 `lastProblem()` 同一次加载、同一个时刻。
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
   * 只读授权行：只调 `instanceGrantStore.lastProblem()` / `redacted()`，绝不 grant / revoke。
   * 坏信封 / 存储不可用 → 「未授权 / 未知（typed 原因）」+ 命令未授予，绝不声称权限存在。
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

  /** 禁用原因 = 前置条件 → 闸门文案的唯一映射（纯函数在 model 里，面板只喂布尔、只渲染结果）。 */
  private buildRefusalReason(): string {
    const facts: DotsTargetFacts = this.factsOf();
    return placeholderRefusalReason({
      hasTarget: facts.hasTarget, commandGranted: facts.commandGranted, remoteVerified: remoteChannelVerified()
    });
  }

  /** 读同步仓库工作副本的会话索引 → 全部准入会话（chat + dots）→ 按更新时间倒序。失败只落 `errorText`，不抛。 */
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
      this.chats = sortChats(result.entries, 'updated');
    } catch (error) {
      this.chats = [];
      this.errorText = `${ERROR_WHAT}：${describeError(error)}`;
    }
    this.loading = false;
  }

  /**
   * 进内嵌本地宿主（b64 P1a / b69 合并入口）：只在 HarmonyOS 构建（能力开关开 + 覆盖层路由非空）时渲染。
   * 路由经 `embeddedHostPageRoute()` 平台钩子取，共享层不出现宿主页路径字面量（Android 无此页、入口不渲染）。
   * 不传 preset：宿主没有 preset 路由，模式在宿主内新建会话时选（本 app 不预选、不切换）。
   */
  private openLocalHost(): void {
    const route: string = embeddedHostPageRoute();
    if (route.length === 0) {
      return;
    }
    router.pushUrl({ url: route }).catch((error: Error) => {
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

  /** 模式徽章文案：只认投影派生的 `preset`（chat → 官方对话，dots → Dots 模式），不读 index.kind。 */
  private modeLabelOf(item: ChatIndexEntry): string {
    return item.preset === 'dots' ? KIND_LABEL_DOTS : KIND_LABEL_CLOUD;
  }

  /** 是否 Dots 模式（决定徽章用品牌强调色还是中性色）。 */
  private isDotsMode(item: ChatIndexEntry): boolean {
    return item.preset === 'dots';
  }

  /**
   * 一行会话：标题 + 模式徽章 + 摘要；整行可点，触摸目标 ≥ TOUCH_MIN。
   * Dots 徽章 = 品牌蓝字 `$r('app.color.brand')` + `$r('app.color.brand_soft')` 底；
   * 官方徽章 = 中性 `$r('app.color.text_secondary')` + `$r('app.color.control_fill')` 底；
   * 全部走资源令牌，无裸色值 / 裸字号。
   */
  @Builder
  ChatRow(id: string, title: string, summary: string, modeLabel: string, dotsMode: boolean) {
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
        // 模式徽章：非交互元素，不占独立触控区（详情区都可点）
        Text(modeLabel)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor(dotsMode ? $r('app.color.brand') : $r('app.color.text_secondary'))
          .backgroundColor(dotsMode ? $r('app.color.brand_soft') : $r('app.color.control_fill'))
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
   * 导出条目渲染「时间 · 条数」。页面不重写那句话。
   */
  private summaryOf(item: ChatIndexEntry): string {
    const detail: string = item.detail === undefined ? '' : item.detail;
    if (item.declared === true && detail.length > 0) {
      return detail;
    }
    return chatSummaryLine(item);
  }

  /** 时间组标题：一行说明文字，不是会话行（无点击、无 id）。 */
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
   * 外层只遍历 `groupChatsByTime(this.chats)` 的组（标题 + 组内行），行仍只经内层
   * `ForEach(group.chats, ...)` 渲染；分组不重排、不新增重读。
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
                  this.ChatRow(item.id, item.title, this.summaryOf(item),
                    this.modeLabelOf(item), this.isDotsMode(item))
                  Divider()
                    .strokeWidth(DIVIDER)
                    .color($r('app.color.divider'))
                }
                .width('100%')
              },
              (item: ChatIndexEntry) => `sync-chat-${item.id}`
            )
          }
          .width('100%')
        },
        (group: ChatTimeGroup) => `sync-chat-group-${group.key}`
      )
    }
    .width('100%')
  }

  /** 空态（没有准入的同步会话）：只讲事实；两个入口在 build() 四态之上，空态块本身显式不渲染按钮。 */
  @Builder
  EmptyChats() {
    EmptyState({
      title: EMPTY_LOCAL_DSH_TITLE,
      detail: EMPTY_LOCAL_DSH_DETAIL,
      showAction: false
    })
  }

  /** 加载中：行内紧凑档，只显示等待，不阻塞后续重试。 */
  @Builder
  LoadingHint() {
    Column() {
      LoadingState({
        compact: true,
        title: loadingText('同步会话')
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
   * 新建弹层正文：标题输入 + 种类选择（`官方对话` / `Dots 模式`）+ 失败原因 + 「取消 / 创建」
   * 全在既有 `ChatCreateSheet` 里。提交仍走 `submitCreate()`（先写声明文件，成功才关弹层）。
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
          Text('本地 DSH')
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

        Text(PANE_SUBTITLE)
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

        // b64 P1a / b69：唯一宿主入口（双条件门控；Android 不渲染）。点击才懒启动宿主。
        if (getFeatures().embeddedHost && embeddedHostPageRoute().length > 0) {
          ActionButton({
            label: '打开本地 DSH',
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
          // b64 P1c：入口下方显示后台准备的同一个状态（准备中 / 就绪 / 失败+原因）。
          if (this.embeddedPrepareLine.length > 0) {
            Text(this.embeddedPrepareLine)
              .fontSize(FONT.caption)
              .lineHeight(LINE_HEIGHT.caption)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
          }
        }

        // b69：唯一新建入口——声明创建电脑端会话（种类在弹层里选：官方对话 / Dots 模式）。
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

        Text('同步会话（只读）')
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.Start)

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
