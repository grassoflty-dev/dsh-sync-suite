/**
 * mod-app-chat-composer（b52）：会话详情页底部的**真实输入区**——薄渲染层，自己一句文案都不写。
 *
 * 三件事全在纯模型里，本组件只负责画：
 * - 这一刻该不该有输入区、发送键能不能按、按不动时说什么：`model/chatComposer.composerViewOf()`
 *   （`visible` / `sendable` / `reason` 三个字段是唯一判据）；
 * - 占位提示与发送键的字面量：`COMPOSER_PLACEHOLDER` / `COMPOSER_SEND_LABEL`；
 * - 「本机写在共享仓库里、还在等同步带过去的消息：N 条」：`pendingFactLine()`（`N <= 0` 时是空串，
 *   此时那一行根本不画，也不画「0 条」）。
 *
 * 为什么是这一种形态（`docs/CHAT-SEND-PATH.md` §1/§5/§7）：
 * - **没有假入口**：`view.visible === false` 时整个区域不存在（不是灰掉的输入框）；
 * - **没有假送达**：这里没有任何「已送达 / 发送成功」状态、没有勾、没有进度动画、没有打字机；
 *   写成功的唯一反馈是页面在列表下方多一颗本机气泡 + 本机事实那一行；
 * - **没有自己的定时器**：不 `setInterval` / 不 `setTimeout`，不伪造「对方正在输入」；
 * - **失败要说出来**：写盘失败时页面把原因作为 `failureText` 传进来，本组件用危险色常驻渲染，
 *   不靠 toast（toast 会消失，用户回头看就不知道那条消息没写进去）；
 * - **非致命的警告也要说出来**：消息写进了仓库、只有仓库之外那份待恢复记录没写成时，页面把
 *   `warningText` 传进来，本组件用警告色另起一行渲染（与写失败分开，不并成一句：这一条**已经**写下了）；
 * - **写入期间输入区锁住**：`busy` 为真时 `TextArea` 不可编辑（`.enabled(!this.busy)`）；
 *   用户在写入期间打不进字，就不会出现「气泡显示的字与真正写下的字不是同一串」。
 *
 * 长度上限只有一处：`PROMPT_MAX_TEXT`（`model/chatPrompt.ts`）。这里只把计数画成 `N/4000`，
 * `TextArea` 的 `maxLength` 也取同一个常量，不做第二套长度判断。
 */
import {
  COMPOSER_PLACEHOLDER,
  COMPOSER_SEND_LABEL,
  composerViewOf,
  pendingFactLine
} from '../model/chatComposer';
import type { ComposerView } from '../model/chatComposer';
import { PROMPT_MAX_TEXT } from '../model/chatPrompt';
import { FONT, LINE_HEIGHT, RADIUS, SPACING } from '../common/uiTokens';
import { ActionButton } from './ActionButton';

@Component
export struct ChatComposer {
  /** 目标会话 id（页面传 `this.chatId`）；能不能渲染由模型按 `tab-` 命名空间判断。 */
  @Prop @Watch('onSessionChanged') sessionId: string = '';
  /** 转录是否已经读过（页面的 `kindResolved`）：没读过就不给输入区，避免用户回错一条看不见的会话。 */
  @Prop @Watch('onReadyChanged') sessionReady: boolean = false;
  /** 上一次写入还在进行（页面单飞）：期间发送键变灰并给原因。 */
  @Prop @Watch('onBusyChanged') busy: boolean = false;
  /** 本机日志里还没同步过去的条数（页面读 store 得到，不是电脑的判决）。 */
  @Prop pendingCount: number = 0;
  /** 一次写失败的原因（页面给）；空串 = 没有失败。 */
  @Prop failureText: string = '';
  /** 非致命警告（页面给，只放冻结的那一句）；空串 = 没有警告。 */
  @Prop warningText: string = '';
  /** 正文（页面持有，组件只渲染并回传每一次编辑）。 */
  @Prop @Watch('onDraftChanged') draft: string = '';

  /** 正文变化：页面先落状态，再让本组件重算闸门。 */
  onDraftChange: (value: string) => void = () => {};

  /** 点发送：页面负责单飞、写盘、失败原因与气泡。 */
  onSend: () => void = () => {};

  /** 当前不可发送的原因（逐字来自模型，组件不拼句子）；空串 = 没有原因要说。 */
  @State reason: string = '';

  /** 这一刻的输入区视图（由 `composerViewOf()` 派生，只在 `refresh()` 里赋值）。 */
  @State view: ComposerView = { visible: false, sendable: false, reason: '' };

  aboutToAppear(): void {
    // 首次渲染就要有正确的闸门与原因：不能等用户打完字才第一次判断。
    this.refresh();
  }

  /** 唯一的派生入口：四个入参 → 一个视图 + 一句原因。 */
  private refresh(): void {
    const next: ComposerView = composerViewOf(this.sessionId, this.sessionReady, this.busy, this.draft);
    this.view = next;
    this.reason = next.reason;
  }

  private onSessionChanged(): void {
    this.refresh();
  }

  private onReadyChanged(): void {
    this.refresh();
  }

  private onBusyChanged(): void {
    this.refresh();
  }

  private onDraftChanged(): void {
    this.refresh();
  }

  /** 本机事实那一行（`N <= 0` 时为空串：一条都不等的时候不画这一行）。 */
  private factLine(): string {
    return pendingFactLine(this.pendingCount);
  }

  /** 编辑回调：先交给页面（页面是正文的唯一持有者），再按新正文重算闸门。 */
  private handleChange(value: string): void {
    this.onDraftChange(value);
    this.refresh();
  }

  /** 发送回调：组件不写盘、不判断成败，只把动作交给页面。 */
  private handleSend(): void {
    this.onSend();
  }

  build() {
    if (this.view.visible) {
      Column({ space: SPACING.sm }) {
        Divider()
          .strokeWidth(1)
          .color($r('app.color.divider'))

        // 本机事实：只说本机写了几条、还在等同步，不承诺电脑收到没有。
        if (this.factLine().length > 0) {
          Text(this.factLine())
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.text_secondary'))
            .width('100%')
            .textAlign(TextAlign.Start)
        }

        // 自适应高度（b63a）：不设固定高度——SDK 说明「未设高度时按内容自适应」，
        // 设了 .height(...) 就固定（`text_area.d.ts` 的 TextArea 说明）。2 行起、高到 6 行封顶：
        // 增长由外层消息列表的 layoutWeight(1) 吃掉（见 ChatDetail 的版面），计数与发送键
        // 始终贴在输入区底部下方不跳位；超过 6 行改走双参 maxLines 的 SCROLL overload
        // （API 20，`text_area.d.ts:898`；枚举 `MaxLinesMode.SCROLL = 1`，`text_common.d.ts:2201`）：
        // 该 overload 专给非内联（默认）样式——溢出时框内滚动而不是截断（`text_common.d.ts:2157-2161`），
        // 故不切 INLINE 样式（INLINE 还禁文本拖放等，`enums.d.ts:3737`）；SDK 注明 overflowMode
        // 生效需 textOverflow 配为 None 或 Clip（`text_common.d.ts:2158-2160`），本处已显式设
        // `.textOverflow(TextOverflow.Clip)`（见下方链式行）：真机证伪过「默认值即 Clip 就够」——
        // 未显式设时不可滚（`scrollable=false`，6 行以上够不到），显式设 Clip 后 SCROLL 已在真机证成
        // （`scrollable=true`、10 行输入自动跟随滚动；证据 `.tmp\b64-device\`），不再是未证假设。
        TextArea({ text: this.draft, placeholder: COMPOSER_PLACEHOLDER })
          .width('100%')
          .minLines(2)
          .maxLines(6, { overflowMode: MaxLinesMode.SCROLL })
          .textOverflow(TextOverflow.Clip)
          .fontSize(FONT.body)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.field_fill'))
          .borderRadius(RADIUS.sm)
          .padding(SPACING.sm)
          .maxLength(PROMPT_MAX_TEXT)
          // 写入期间锁住输入区：锁住的框是看得见的，比「照收键击但静默丢掉」诚实（评审 P2-1）。
          .enabled(!this.busy)
          .onChange((value: string) => {
            this.handleChange(value);
          })

        // 计数：上限与 maxLength 取同一个常量。
        Text(`${this.draft.length}/${PROMPT_MAX_TEXT}`)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.End)

        // 原因常驻可见（不是点了才知道）：但空输入框且不在写盘时不说教——
        // 「先写一条消息」这类提示只在一个已经有字的框里才有意义。
        if (this.reason.length > 0 && (this.draft.trim().length > 0 || this.busy)) {
          Text(this.reason)
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.text_secondary'))
            .width('100%')
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }

        // 写盘失败：危险色、常驻，不靠 toast（toast 消失后用户就不知道那条消息没写进去）。
        if (this.failureText.length > 0) {
          Text(this.failureText)
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.danger'))
            .width('100%')
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }

        // 非致命警告（消息已经写下、只有仓库之外的待恢复记录没写成）：警告色另起一行，
        // 绝不并进上面那句「没写成功」——两者说的是两件不同的事。
        if (this.warningText.length > 0) {
          Text(this.warningText)
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.warning'))
            .width('100%')
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }

        ActionButton({
          label: COMPOSER_SEND_LABEL,
          actionEnabled: this.view.sendable,
          disabledReason: this.reason,
          busy: this.busy,
          variant: 'primary',
          block: true,
          onTap: (): void => {
            this.handleSend();
          },
          onBlockedTap: null
        })
      }
      .width('100%')
      .padding({ top: SPACING.sm })
      .alignItems(HorizontalAlign.Start)
    }
  }
}
