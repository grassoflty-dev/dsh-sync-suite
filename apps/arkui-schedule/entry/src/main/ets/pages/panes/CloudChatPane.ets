/**
 * 云端对话分段：真实会话列表 + 新建入口（mod-shell-cloud-chat-pane / b35；b40 改走声明机制）。
 *
 * 对外契约（Home 装配，一字未改）：
 *   - `@Prop deepLinkId`：深链携带的会话 id，预留给「按 id 打开指定云端会话」，当前不消费；
 *   - `@Prop active`：由 Home 按当前分段传入，根 Scroll 据此在 Visible / Hidden 间切换；
 *     Hidden 仍留在组件树上，切段不丢 `@State`（不卸载、`@State` 保留）；页级返回首页 Home.onPageShow() 会推进云端 tick 并触发本地索引重读（另一处推进是周期 settle 后的 globalRefreshCoordinator.reloadCloudChat），页内切段不推进 tick、不重读——但 Chats 页在途 pull 可能尚未落地，读到的仍是上次结果（见下）。
 *
 * 本面板做三件事（b40 之后）：
 * 1. **读**：`services/chatStore` + `model/chatList` 的投影 → 可点的只读列表，点行进 `pages/ChatDetail`
 *    （只传 id，路由写法与 `pages/Chats.ets` 完全一致）。列表里既有电脑导出回来的会话，也有本机刚声明的
 *    行（`model/chatDeclaration` + `model/chatList.mergeDeclaredRows`，由 `services/chatStore` 的
 *    列表读取合并）——声明行随写随见，不必等一次 pull；
 * 2. **建**：页头下方一个全宽 `新建云端对话` 按钮 → 弹层输入标题 + 选种类 →
 *    `services/chatDeclarationStore.declare(title, kind)` 写 `chat-declarations/<tab-id>.json`。
 *    这是平板这一侧的**全部**动作；本面板**不写** `chats/**`，也不等任何回执文件（设计没有回执；
 *    `docs/CHAT-DECLARATION.md` §3 明确把「电脑端是否采纳了这条声明」留给电脑端面板显示——采纳失败只在那里可见，不影响本页任何操作）；
 * 3. **说真话**：声明行在列表里的现状句只有模型的一份 `DECLARED_DETAIL`；本面板不重写第二句。
 *
 * 仍然没有的：输入框（标题输入住在 `components/ChatCreateSheet`，本文件连 `TextInput` 都不出现）、
 * 「待建会话」区块（b35 的 `ChatPendingList` 已删：声明行就在上面的列表里，不再有第二份列表）、
 * 逐行撤回、下拉刷新、搜索框、设置控件、配置行或机制说明段落；也不能继续会话——本页仍只读会话内容。
 * 空态经 `components/state/EmptyState` 显式 `showAction: false`：只讲一句事实
 * （先在设置里配置仓库；云端会话可以在本页新建，内容会随后台同步到达；电脑上以 Chat 模式新建的会话也会同步过来；
 * 本页显示上次读取到的同步结果），不渲染同步 / 导出形状的按钮（旧「刷新」按钮出路已作废）。
 * 第三句按触发那一刻的本地索引说真话，不承诺时效性；重读只有三处：aboutToAppear()（兼 chatStore.prepare）、@Watch('onGlobalRefreshTick') 收到 tick 变化（Home 把 cloudChatRefreshTick 传入，Home.ets:557）、错误态用户按「重试」；
 * tick 两处推进：周期 settle 后的 globalRefreshCoordinator.reloadCloudChat +1（Home.ets:172-177）、d90c75e 起 Home.onPageShow() 每次从其他页面返回首页（页级返回，Home.ets:256-263）无条件把 dots / cloudChat 两个 chat tick +1 → @Watch → 本地索引重读；页内切段（rail 分段来回切，Home.selectSection / Home.ets:499-502 只赋 section / drawerOpen）不推进 tick，保活面板不重读；
 * 重读只是 chatStore.listChats() 读本地会话索引与声明文件，不跑网络 / 第二个周期 / 定时器 / toast；第三句保留是因为 Chats 页下拉 pullAndReload() 跑的是 v2 周期（mod-app-refresh-v2-path：与自动周期同一把单飞闸），
 * 回首页时该周期可能仍在飞行、落地晚于本次读取，面板仍是上次结果；无后续订阅，下一次触发才反映；`pages/Chats.ets` 页面 onPageShow 真会重读并保留自己的句子，本面板不照抄。
 *
 * 历史锚点（mod-cloud-chat-no-config-note 的守卫按源码文本钉住，勿删）：
 * 旧占位原因 REASON_CLOUD 与「会话列表与只读详情即将迁入」只保留在本注释里作迁移记录，
 * 已从渲染树移除——本面板现在渲染真实记录，不再是「即将迁入」的 scaffold。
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
import { chatDeclarationStore } from '../../services/chatDeclarationStore';
import { chatStore } from '../../services/chatStore';
import type { ChatListResult } from '../../services/chatStore';
import { describeError } from '../../services/scheduleStore';

/** 本分段只看纯云端会话；dots 会话不在这里展示（分段切换只由 ShellRail 负责）。 */
const PANE_KIND: ChatKind = 'cloud';

/** 打开弹层时默认选中的分段：本面板只列纯云端会话，所以默认就是它。 */
const PANE_SEGMENT: string = 'cloud';

/** 输入框占位符 / 弹层标题 / 种类文案都由 `components/ChatCreateSheet` 与模型持有，本文件不复制。 */

/**
 * 空态文案（b46 措辞）：与 `pages/Chats.ets` 的云端空态句逐字同一份。
 * 事实句不能把电脑说成建造者——那样本页看起来在等 PC 同意；「已在本机创建」是用户在本页的动作，
 * 内容随后台同步到达（与声明行的现状句 `DECLARED_DETAIL` 说的是同一件事）；「电脑上以 Chat 模式新建
 * 的会话也会同步过来」保留，因为电脑是**额外的来源**，不是门槛；末句仍是「本页显示上次读取到的同步结果」。
 */
const EMPTY_CLOUD_TITLE: string = '还没有云端对话';
const EMPTY_CLOUD_DETAIL: string =
  '先在设置里配置仓库；云端会话可以在本页新建，内容会随后台同步到达；电脑上以 Chat 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。';

/** 兜底失败句（与 store 的 typed 写失败文案同一句；store 对页面永不抛，这里只是 belt）。 */
const WRITE_FAILED: string = '声明没有写成功，没有创建任何东西';

/** 错误态：为什么由 `errorText` 给，这里只给一句可执行的排查方向。 */
const ERROR_WHAT: string = '读取会话列表失败';
const ERROR_NEXT: string = '先确认本机拉取过同步仓库，再点重试';

@Component
export struct CloudChatPane {
  /** 深链 id：预留给后续按 id 打开指定云端会话。 */
  @Prop deepLinkId: string = '';
  /** 保活可见性：Home 当前分段为 cloudChat 时传 true。 */
  @Prop active: boolean = true;
  /**
   * 首页全局下拉刷新的读回信号（mod-home-global-refresh）：tick 有两处推进——周期 settle 后的
   * globalRefreshCoordinator.reloadCloudChat +1（Home.ets:172-177）、d90c75e 起 Home.onPageShow() 每次从其他页面返回首页（页级返回，Home.ets:256-263）无条件 +1（两个 chat tick）；页内切段（Home.selectSection / Home.ets:499-502）不推进 tick、不重读；
   * Home 把 cloudChatRefreshTick 传入（Home.ets:557）。
   * 保活面板拿不到自己的 onPageShow，只能通过 @Watch 接收外壳传来的 prop；
   * 这里**只重读 chatStore 的本地会话索引**（无网络、无第二个周期、无定时器、无 toast），
   * 与 aboutToAppear 共用同一条 reload()。注意：Chats 页在途 pull 可能晚于本次读取落地，
   * 此刻读到的仍是上次结果（详见文件头），故此信号不保证已经呈现「最近一次」同步。
   */
  @Prop @Watch('onGlobalRefreshTick') globalRefreshTick: number = 0;

  /** 全部云端会话（已排序、已按投影 preset 过滤）；重读于 aboutToAppear / 错误态重试 / tick 变化（周期 settle 与回到首页两处推进），读触发时的本地索引，Chats 在途 pull 未落地时仍是上次结果。 */
  @State chats: ChatIndexEntry[] = [];
  /** 读取失败原因；空串 = 无错误。 */
  @State errorText: string = '';
  /** 首次读取中。 */
  @State loading: boolean = true;

  // ---- b40：新建声明（输入框与种类选择在 `components/ChatCreateSheet`，这里只持有状态与回调） ----
  /** 声明写入进行中（重复点击不产生第二次写；弹层按钮同时转忙碌）。 */
  @State creating: boolean = false;
  /** 失败原因（模型的 typed 中文句；空串 = 不显示，弹层保持打开）。 */
  @State createReason: string = '';
  /** 新建弹层开关（与 `bindSheet` 唯一绑定）。 */
  @State showCreateSheet: boolean = false;

  /**
   * 本机 DSH 的准备状态行（b64 P1c）：由鸿蒙覆盖层的准备服务写进 AppStorage，本面板只读。
   *
   * 为什么用 `@StorageLink` 而不是 `@State`：面板的 `@State` 数量是结构守卫钉住的契约
   * （`tools/test/structureGuards.test.mjs`），状态行的真假也不属于本面板——它只是同一条准备的
   * 另一个显示点。共享层（Android）永远读到空串，因此入口下方不渲染任何多余行。
   */
  @StorageLink('embeddedHost.statusLine') embeddedPrepareLine: string = '';

  aboutToAppear(): void {
    chatStore.prepare(getContext(this) as common.UIAbilityContext);
    this.reload();
  }

  /**
   * 提交一次声明：`declare(title, kind)` 写共享仓库里的声明文件，成功后关弹层、重读列表
   * （声明行由 `chatStore.listChats()` 的合并直接出现，不必等一次 pull），
   * 失败则把模型的 typed 原因留在弹层里（不关、不 toast：用户还在输入，原因要能看见）。
   *
   * 不判设备标识：一条声明不携带 `deviceId`（`model/chatDeclaration` 的七个键里没有它），
   * 所以「先完成设备标识设置」这类前置条件在声明路径上不成立，按钮不再拿它当门槛。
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
        // 成功提示与列表行的现状句逐字同一份（`DECLARED_DETAIL`，b46 措辞）：两者说的是同一件事，
        // 不允许各自漂移；这句话既不承诺列表行马上出现，也不承诺电脑端接手什么——内容只是随后台同步到达。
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
   * 外壳全局刷新信号有两源：一次周期 settle，以及从其他页面返回首页这一页级事件 Home.onPageShow()
   * （页内切段不推进 tick）；这里只从 chatStore 重读本地云端会话索引，不跑同步 / 网络 / 定时器；
   * Chats 页在途 pull 未落地时仍是上次结果（见文件头）。
   *
   * b40：这里**只重读列表**。b35 的「待建会话」区块已删（声明行就在列表里），所以不再有第二个
   * 重读信号要跟着推进——列表读到的就是磁盘上的真相。
   */
  onGlobalRefreshTick(): void {
    this.reload();
  }

  // ------------------------------------------------------------------ 数据

  /** 读准入后的会话 → 只取投影 preset 为 chat 的 cloud 段 → 按更新时间倒序；不读 index 的 `kind`。 */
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
   * 进内嵌本地宿主（b64 P1a）：只在 HarmonyOS 构建（能力开关开 + 覆盖层路由非空）时由「本地 DSH」按钮调用。
   * 路由经 `embeddedHostPageRoute()` 平台钩子取，共享层不出现该页路径字面量（Android 无此页、入口不渲染）。
   * `preset=chat` 只是启动意图：Web UI 从会话总览打开（rc.3 无 preset 路由，见 LocalHost 文件头）。
   * 宿主只在本页进入时被懒启动——这里不做任何预启动，面板挂载/切段都不碰宿主。
   */
  private openLocalHost(): void {
    const route: string = embeddedHostPageRoute();
    if (route.length === 0) {
      return;
    }
    const params: Record<string, string> = { 'preset': 'chat' };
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
              (item: ChatIndexEntry) => `cloud-chat-${item.id}`
            )
          }
          .width('100%')
        },
        (group: ChatTimeGroup) => `cloud-chat-group-${group.key}`
      )
    }
    .width('100%')
  }

  /** 空态（index.jsonl 不存在）：只讲事实，显式不渲染按钮（没有可点的东西时出路靠 detail）。 */
  @Builder
  EmptyChats() {
    EmptyState({
      title: EMPTY_CLOUD_TITLE,
      detail: EMPTY_CLOUD_DETAIL,
      showAction: false
    })
  }

  /** 加载中：行内紧凑档，只显示等待，不阻塞后续重试。 */
  @Builder
  LoadingHint() {
    Column() {
      LoadingState({
        compact: true,
        title: loadingText('云端会话')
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
   * 新建弹层正文：标题输入 + 种类选择 + 失败原因 + 「取消 / 创建」全在组件里。
   *
   * 本面板只把状态与两个回调接进去：输入框不出现在本文件（面板不得自建输入 / 假发送入口），
   * 提交仍走 `submitCreate()`（先写声明文件，成功才关弹层）。默认种类 = 本面板的分段（纯云端对话），
   * 用户仍可在弹层里改选 dots。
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
          Text('云端对话')
            .fontSize(FONT.title)
            .lineHeight(LINE_HEIGHT.title)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .border({ width: { bottom: DIVIDER }, color: $r('app.color.divider') })

        // b40：页头与三态之间只有**一个**新建入口——全宽主操作；种类在弹层里选，
        // 所以本面板不再需要第二份「待建」列表，也没有逐行撤回。
        ActionButton({
          label: '新建云端对话',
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

        // b64 P1a：内嵌本地宿主入口。仅 HarmonyOS 构建渲染（能力开关 + 覆盖层路由双条件）；
        // Android 构建不渲染此按钮，面板仍是原来的声明/只读列表。点击才懒启动宿主（见 openLocalHost）。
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
          // b64 P1c：入口下方显示后台准备的**同一个**状态（准备中 / 就绪 / 失败+原因）。
          // 准备中点击照样进宿主页——那里显示进度而不是白屏；失败态也照样可进（页内有原因与重试）。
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
