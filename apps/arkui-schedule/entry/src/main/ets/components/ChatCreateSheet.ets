/**
 * 「新建云端对话」的两个纯界面件（b35）：弹层正文 `ChatCreateSheet` + 「待建会话」列表 `ChatPendingList`（b39 改名）。
 *
 * 为什么输入框只住在这里：`pages/panes/CloudChatPane.ets` 被源码守卫禁止出现 `TextInput(`（面板不得
 * 自建输入 / 假发送入口）。所以标题输入收进本组件的 `@State`，面板只装配组件并把回调交进来。
 *
 * 两件都**不写规则、不写状态句子**：
 * - 标题长度 / 上限 / 过期 / 失败措辞全部来自纯模型 `model/chatRequest.ts`（另一条 lane 维护），
 *   这里只渲染 store 给的 `detail`；失败原因由调用方（页面）经 `reason` 传回，组件原样显示；
 * - 取消按钮只在 `entry.view === 'pending'` 的行出现：ack 已存在的请求是终态，界面不给撤回的错觉；
 *   行本身不可点进会话（`sessionId` 为空时没有可跳的目标，干脆不给点击）。
 *
 * 视觉沿用全站约定：白底无卡片、颜色只走 `$r('app.color.*')`、字号只走 `FONT`、触控目标 ≥ `TOUCH_MIN`。
 *
 * 评审 b35 之后的两条纪律（改这里之前先读）：① 全仓只有 `services/chatRequestStore` 写请求文件，
 * 这两个件连 `fileIo` 都不 import；② 状态句子只有 `model/chatRequest.ts` 一份，这里只渲染 store 给的 `detail`。
 */
import { promptAction } from '@kit.ArkUI';
import { toastMsFor } from '../common/copy';
import { FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { ActionButton } from './ActionButton';
import type { ChatRequestEntry } from '../model/chatRequest';
import { chatRequestStore } from '../services/chatRequestStore';
import type { ChatRequestOutcome } from '../services/chatRequestStore';

/** 弹层标题（CONTRACT §3：逐字固定，页面与组件都不得改写）。 */
const SHEET_TITLE: string = '新建云端对话';

/** 输入框占位符（CONTRACT §3 的说明句；长度上限由模型 `titleProblem` 判定，不在这里再加一条规则）。 */
const TITLE_PLACEHOLDER: string = '会话标题，最多 80 个字';

@Component
export struct ChatCreateSheet {
  /** 创建进行中：重复点击不产生第二次写。 */
  @Prop busy: boolean = false;
  /** 失败原因（来自模型的 typed 中文句子；空串 = 不显示）。 */
  @Prop reason: string = '';
  /** 输入框里正在编辑的标题（组件自己持有，页面只在提交时拿到最终文本）。 */
  @State title: string = '';

  /** 「创建」：把当前输入原样交给页面（trim / 长度判定只在模型里做一次）。 */
  onSubmit: (title: string) => void = () => {};

  /** 「取消」：只关闭弹层，不碰任何数据。 */
  onClose: () => void = () => {};

  build() {
    Column({ space: SPACING.md }) {
      Text(SHEET_TITLE)
        .fontSize(FONT.title)
        .lineHeight(LINE_HEIGHT.title)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Start)

      TextInput({ text: this.title, placeholder: TITLE_PLACEHOLDER })
        .fontSize(FONT.body)
        .placeholderFont({ size: FONT.caption })
        .height(TOUCH_MIN)
        .width('100%')
        .backgroundColor($r('app.color.field_fill'))
        .borderRadius(RADIUS.sm)
        .padding({ left: SPACING.md, right: SPACING.md })
        .onChange((value: string) => {
          this.title = value;
        })

      // 失败原因只在真的失败后出现；文案由页面从 store 的 typed 原因原样转来，组件不拼句子。
      if (this.reason.length > 0) {
        Text(this.reason)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.danger'))
          .width('100%')
          .textAlign(TextAlign.Start)
      }

      Row({ space: SPACING.sm }) {
        Column() {
          ActionButton({
            label: '取消',
            actionEnabled: true,
            disabledReason: '',
            busy: false,
            variant: 'secondary',
            block: true,
            onTap: (): void => {
              this.onClose();
            },
            onBlockedTap: null
          })
        }
        .layoutWeight(1)

        Column() {
          ActionButton({
            label: '创建',
            actionEnabled: true,
            disabledReason: '',
            busy: this.busy,
            variant: 'primary',
            block: true,
            onTap: (): void => {
              this.onSubmit(this.title);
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
}

@Component
export struct ChatPendingList {
  /** 本机 deviceId：空串时既读不到也证明不了所有权，直接不渲染。 */
  @Prop @Watch('onDeviceChanged') deviceId: string = '';
  /** 外部推进的重读信号（页面在创建成功 / 取消成功后 +1）。 */
  @Prop @Watch('onTick') tick: number = 0;
  /** 区块标题（页面传「待建会话」，组件不写死第二份文案）。 */
  @Prop title: string = '';

  /** 本机的请求行（已排序、已按 deviceId 过滤、已折叠 ack）。 */
  @State entries: ChatRequestEntry[] = [];
  /** 正在取消的 requestId（空串 = 没有在途取消；避免重复点击发两次写）。 */
  @State cancellingId: string = '';

  aboutToAppear(): void {
    this.load();
  }

  /** tick 变化 = 页面要求重读一次（创建成功 / 取消成功后）。 */
  onTick(): void {
    this.load();
  }

  /** deviceId 从空串变成真值（设置读回来的那一刻）也要重读，否则会一直显示空区块。 */
  onDeviceChanged(): void {
    this.load();
  }

  /** 只读 store：失败 / 空目录都落成空数组（本区块是加法信息，读不到就不渲染）。 */
  private async load(): Promise<void> {
    const device: string = this.deviceId;
    if (device.length === 0) {
      this.entries = [];
      return;
    }
    try {
      const rows: ChatRequestEntry[] = await chatRequestStore.entries(device, Date.now());
      if (device !== this.deviceId) {
        return; // 回来时 deviceId 已换人：这份结果作废，不覆盖新设备的视图
      }
      this.entries = rows;
    } catch (error) {
      this.entries = [];
    }
  }

  /** 取消一条 pending：写口在 store（ack 已存在会被拒绝），随后无条件重读，绝不留乐观状态。 */
  private async cancelOne(requestId: string): Promise<void> {
    if (this.cancellingId.length > 0) {
      return;
    }
    this.cancellingId = requestId;
    try {
      const outcome: ChatRequestOutcome = await chatRequestStore.cancel(requestId);
      if (!outcome.ok) {
        promptAction.showToast({ message: outcome.reason, duration: toastMsFor(true) });
      }
    } catch (error) {
      // 写者对页面永不抛；兜底静默，重读会给出磁盘上的真相
    }
    this.cancellingId = '';
    await this.load();
  }

  /**
   * 一行请求：标题 + 模型给的现状句（+ pending 时一个行内「取消」）。
   *
   * 参数只收**基础类型**（id / 标题 / 现状句 / 是否 pending）：`@Builder` 传对象属于按值快照，
   * 重读后容易被旧快照粘住（与 `pages/Chats.ChatRow` 同一条理由）。
   */
  @Builder
  PendingRow(requestId: string, title: string, detail: string, cancellable: boolean) {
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
      Text(detail)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .textAlign(TextAlign.Start)
      // 只有还没被电脑处理的请求能取消；ack 一到就是终态，按钮直接消失（不给假的可撤回）。
      if (cancellable) {
        Row() {
          ActionButton({
            label: '取消',
            actionEnabled: true,
            disabledReason: '',
            busy: this.cancellingId === requestId,
            variant: 'ghost',
            block: false,
            onTap: (): void => {
              this.cancelOne(requestId);
            },
            onBlockedTap: null
          })
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
      }
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN })
    .padding({ top: SPACING.sm, bottom: SPACING.sm })
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: SPACING.sm }) {
      Text(this.title)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)

      ForEach(
        this.entries,
        (item: ChatRequestEntry) => {
          this.PendingRow(item.requestId, item.title, item.detail, item.view === 'pending')
        },
        (item: ChatRequestEntry) => `chat-request-${item.requestId}`
      )
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    // 没有请求行时整块不占位（Visibility.None 既不渲染也不参与布局）：空列表不制造 12vp 空档。
    .visibility(this.entries.length > 0 ? Visibility.Visible : Visibility.None)
  }
}
