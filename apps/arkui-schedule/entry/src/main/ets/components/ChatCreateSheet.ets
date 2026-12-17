/**
 * 「在电脑上新建会话」弹层正文（b35 引入，b40 改成声明机制）：标题输入 + **种类选择**。
 *
 * 为什么输入框只住在这里：`pages/panes/LocalDshPane.ets` 被源码守卫禁止出现 `TextInput(`（面板不得
 * 自建输入 / 假发送入口）。所以标题输入收进本组件的 `@State`，面板只装配组件并把回调交进来。
 *
 * b40（docs/CHAT-DECLARATION.md §3）：弹层里**没有**「待建会话」列表了 —— 声明行现在直接出现在
 * 会话列表里（`model/chatDeclaration` + `model/chatList.mergeDeclaredRows`，由 `services/chatStore`
 * 的列表读取合并）。所以本文件也不再有逐行「取消」：一条声明是写者自己的追加，界面不给撤回的错觉。
 *
 * 种类选择的词 b69 起为预设显示名（`官方对话` / `Dots 模式`），与合并后的同步会话列表徽章同名；
 * 选中态**不能**照抄 Chats 顶部分段的档位：顶部分段住在白底页（`page_background`），`secondary` 的灰底在那里看得见；弹层住在平台 sheet 的
 * 灰底上（与 `control_fill` 同色），同一个 `secondary` 会与底色合并，选中那段反而"消失"——b44 真机
 * 就是这样把白色胶囊画到了未选中那侧（`docs/VERIFICATION.md` §15.29.4 D-1）。所以这里按"相对所在底色"
 * 取值：**选中 = `ghost`（`surface` 白胶囊 + 品牌字）、未选中 = `secondary`（`control_fill`，与 sheet
 * 底色同色、只剩文字）**。两边都满足同一条关系：选中的那一块是唯一与底色不同的面。
 * 默认种类 = **打开弹层时所处的分段**（`initialSegment`），组件不猜。`dots` 之所以在 b40 才可达：
 * b35 的创建路径固定写 chat 预设，给 dots 一个按钮就是骗人；现在 `kind` 是声明的显式字段，电脑端按
 * `kind` 选预设，两段都成立。
 *
 * 本组件**不写规则、不写状态句子**：
 * - 标题长度 / 上限 / 失败措辞来自纯模型 `model/chatDeclaration`（另一条 lane 维护），store 判定后
 *   把 typed 原因经页面 `reason` 传回，组件原样显示；
 * - 创建成功后的现状句只有 `DECLARED_DETAIL` 一份（b39 措辞），页面 toast 与列表行都读它。
 *
 * 视觉沿用全站约定：白底无卡片、颜色只走 `$r('app.color.*')`、字号只走 `FONT`、触控目标 ≥ `TOUCH_MIN`。
 *
 * 评审 b35 之后的两条纪律（改这里之前先读）：① 全仓只有 `services/chatDeclarationStore` 写声明文件，
 * 本组件连 `fileIo` 都不 import；② 状态句子只有 `model/chatDeclaration` 一份，这里只渲染 store 给的正文。
 */
import { FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { DECLARED_KIND_CHAT, DECLARED_KIND_DOTS } from '../model/chatDeclaration';
import type { DeclarationKind } from '../model/chatDeclaration';
import { ActionButton } from './ActionButton';

/** 弹层标题（CONTRACT §3：逐字固定，页面与组件都不得改写）。 */
const SHEET_TITLE: string = '在电脑上新建会话';

/** 输入框占位符（CONTRACT §3 的说明句；长度上限由模型 `titleProblem` 判定，不在这里再加一条规则）。 */
const TITLE_PLACEHOLDER: string = '会话标题，最多 80 个字';

/** 种类选项的文案：b69 起与预设显示名一致（`官方对话` / `Dots 模式`），宿主内新建会话同理。 */
const SEGMENT_CLOUD_LABEL: string = '官方对话';
const SEGMENT_DOTS_LABEL: string = 'Dots 模式';

/** 分段取值（与 `model/chatList.ChatKind` 同值；这里只当字符串用，避免把联合类型塞进 `@State`）。 */
const SEGMENT_CLOUD: string = 'cloud';
const SEGMENT_DOTS: string = 'dots';

@Component
export struct ChatCreateSheet {
  /** 创建进行中：重复点击不产生第二次写。 */
  @Prop busy: boolean = false;
  /** 失败原因（来自模型的 typed 中文句子；空串 = 不显示）。 */
  @Prop reason: string = '';
  /** 打开弹层时所处的分段（`cloud` / `dots`）：默认种类 = 这一段，组件不自己猜。 */
  @Prop initialSegment: string = SEGMENT_CLOUD;
  /** 输入框里正在编辑的标题（组件自己持有，页面只在提交时拿到最终文本）。 */
  @State title: string = '';
  /** 当前选中的分段（`cloud` = 官方对话，`dots` = Dots 模式）。 */
  @State segment: string = SEGMENT_CLOUD;

  /** 「创建」：把当前输入与**选中的种类**原样交给页面（trim / 长度判定只在模型里做一次）。 */
  onSubmit: (title: string, kind: DeclarationKind) => void = () => {};

  /** 「取消」：只关闭弹层，不碰任何数据。 */
  onClose: () => void = () => {};

  /** 默认选中打开它的那一段（`@State` 不会自动跟着 `@Prop` 走，必须在这里显式取一次）。 */
  aboutToAppear(): void {
    this.segment = this.initialSegment === SEGMENT_DOTS ? SEGMENT_DOTS : SEGMENT_CLOUD;
  }

  /** 选中分段 → 声明种类：`cloud` 在共享仓库里叫 `chat`（两值白名单，逐字取模型常量）。 */
  private declaredKind(): DeclarationKind {
    return this.segment === SEGMENT_DOTS ? DECLARED_KIND_DOTS : DECLARED_KIND_CHAT;
  }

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

      // 种类：词与顶部分段相同，但选中态按 sheet 的灰底取值——选中 = 白胶囊 + 品牌字，未选中 = 与底色同色。
      Row({ space: SPACING.sm }) {
        Column() {
          ActionButton({
            label: SEGMENT_CLOUD_LABEL,
            actionEnabled: true,
            disabledReason: '',
            busy: false,
            variant: this.segment === SEGMENT_CLOUD ? 'ghost' : 'secondary',
            block: true,
            onTap: (): void => {
              this.segment = SEGMENT_CLOUD;
            },
            onBlockedTap: null
          })
        }
        .layoutWeight(1)

        Column() {
          ActionButton({
            label: SEGMENT_DOTS_LABEL,
            actionEnabled: true,
            disabledReason: '',
            busy: false,
            variant: this.segment === SEGMENT_DOTS ? 'ghost' : 'secondary',
            block: true,
            onTap: (): void => {
              this.segment = SEGMENT_DOTS;
            },
            onBlockedTap: null
          })
        }
        .layoutWeight(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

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
              this.onSubmit(this.title, this.declaredKind());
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
