/**
 * 云端对话分段：真实只读会话列表（mod-shell-cloud-chat-pane）。
 *
 * 对外契约（Home 装配，一字未改）：
 *   - `@Prop deepLinkId`：深链携带的会话 id，预留给「按 id 打开指定云端会话」，当前不消费；
 *   - `@Prop active`：由 Home 按当前分段传入，根 Scroll 据此在 Visible / Hidden 间切换；
 *     Hidden 仍留在组件树上，切段不丢 `@State`（不卸载、`@State` 保留）；页级返回首页 Home.onPageShow() 会推进云端 tick 并触发本地索引重读（另一处推进是周期 settle 后的 globalRefreshCoordinator.reloadCloudChat），页内切段不推进 tick、不重读——但 Chats 页在途 pull 可能尚未落地，读到的仍是上次结果（见文件头）。
 *
 * 只做一件事：把 `services/chatStore` + `model/chatList` 的投影渲染成可点的只读列表，
 * 点行进既有 `pages/ChatDetail`（只传 id，路由写法与 `pages/Chats.ets` 完全一致）。
 * 没有搜索框、没有下拉刷新、没有新建 / 发送 / 设置控件，也没有配置行或机制说明段落；
 * 空态经 `components/state/EmptyState` 显式 `showAction: false`：只讲一句事实（先在设置里配置仓库；
 * 云端会话要在电脑上以 Chat 模式新建，之后随同步出现在这里；本页显示上次读取到的同步结果），
 * 不渲染同步 / 导出形状的按钮（旧「刷新」按钮出路已作废）。
 * 第三句按触发那一刻的本地索引说真话，不承诺时效性；重读只有三处：aboutToAppear()（兼 chatStore.prepare）、@Watch('onGlobalRefreshTick') 收到 tick 变化（Home 把 cloudChatRefreshTick 传入，Home.ets:557）、错误态用户按「重试」；
 * tick 两处推进：周期 settle 后的 globalRefreshCoordinator.reloadCloudChat +1（Home.ets:172-177）、d90c75e 起 Home.onPageShow() 每次从其他页面返回首页（页级返回，Home.ets:256-263）无条件把 dots / cloudChat 两个 chat tick +1 → @Watch → 本地索引重读；页内切段（rail 分段来回切，Home.selectSection / Home.ets:499-502 只赋 section / drawerOpen）不推进 tick，保活面板不重读；旧注释把页级返回与页内切段混作一句话，对页内切段仍成立、对页级返回自 d90c75e 起不再成立，错在所指事件本身而非文案陈旧；
 * 重读只是 chatStore.listChats() 读本地会话索引，不跑网络 / 第二个周期 / 定时器 / toast；第三句保留是因为 Chats 页下拉 pullAndReload() 跑的是 v2 周期（mod-app-refresh-v2-path：与自动周期同一把单飞闸），
 * 回首页时该周期可能仍在飞行、落地晚于本次读取，面板仍是上次结果；无后续订阅，下一次触发才反映；`pages/Chats.ets` 页面 onPageShow 真会重读并保留自己的句子，本面板不照抄。
 *
 * 历史锚点（mod-cloud-chat-no-config-note 的守卫按源码文本钉住，勿删）：
 * 旧占位原因 REASON_CLOUD 与「会话列表与只读详情即将迁入」只保留在本注释里作迁移记录，
 * 已从渲染树移除——本面板现在渲染真实记录，不再是「即将迁入」的 scaffold。
 */
import { common } from '@kit.AbilityKit';
import { promptAction, router } from '@kit.ArkUI';
import { loadingText } from '../../common/copy';
import { DIVIDER, FONT, LINE_HEIGHT, SPACING, TOUCH_MIN } from '../../common/uiTokens';
import { EmptyState } from '../../components/state/EmptyState';
import { ErrorState } from '../../components/state/ErrorState';
import { LoadingState } from '../../components/state/LoadingState';
import { chatSummaryLine, filterBySegment, sortChats } from '../../model/chatList';
import type { ChatIndexEntry, ChatKind } from '../../model/chatList';
import { chatStore } from '../../services/chatStore';
import type { ChatListResult } from '../../services/chatStore';
import { describeError } from '../../services/scheduleStore';

/** 本分段只看纯云端会话；dots 会话不在这里展示（分段切换只由 ShellRail 负责）。 */
const PANE_KIND: ChatKind = 'cloud';

/** 空态文案（old→new）：前两条沿用批准措辞、与 `pages/Chats.ets` 云端句逐字相同；第二句改为「云端会话要在电脑上以 Chat 模式新建，之后随同步出现在这里」——只有电脑上的 Chat 预设能创建云端会话，配置仓库本身不会凭空产生会话；第三句仍是「本页显示上次读取到的同步结果」——重读来自 aboutToAppear、@Watch 的 tick 变化（周期 settle 与每次回到首页 Home.onPageShow() 两处推进）与错误态重试，只读本地云端会话索引；回首页虽会重读，但 Chats 页在途 pull 未落地时仍可能是上次结果（详见文件头），故不承诺时效性。 */
const EMPTY_CLOUD_TITLE: string = '还没有云端对话';
const EMPTY_CLOUD_DETAIL: string =
  '先在设置里配置仓库；云端会话要在电脑上以 Chat 模式新建，之后随同步出现在这里；本页显示上次读取到的同步结果。';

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
   * 这里**只重读 chatStore 的本地云端会话索引**（无网络、无第二个周期、无定时器、无 toast），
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

  aboutToAppear(): void {
    chatStore.prepare(getContext(this) as common.UIAbilityContext);
    this.reload();
  }

  /** 外壳全局刷新信号有两源：一次周期 settle，以及从其他页面返回首页这一页级事件 Home.onPageShow()（页内切段不推进 tick）；这里只从 chatStore 重读本地云端会话索引，不跑同步 / 网络 / 定时器；Chats 页在途 pull 未落地时仍是上次结果（见文件头）。 */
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

  /** 会话列表：行间 1vp 细线；滚动交给面板根 Scroll（竖屏 / 横屏都只有一层滚动容器）。 */
  @Builder
  ChatList() {
    Column() {
      ForEach(
        this.chats,
        (item: ChatIndexEntry) => {
          Column() {
            this.ChatRow(item.id, item.title, chatSummaryLine(item))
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
  }
}
