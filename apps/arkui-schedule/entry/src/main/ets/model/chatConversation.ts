/**
 * 会话详情页（`pages/ChatDetail.ets`）的**展示口径**：种类标签、页头副标题、顶部那条说明、
 * 空态那一对句子。
 *
 * 为什么单独一份纯模型（与 `model/chatHide.ts` / `model/chatDeclaration.ts` 同一套做法）：
 * - 页面里不写第二份中文；同一句话只有一处定义，测试能直接钉住它；
 * - 零 SDK import、无 IO，`tools/tsconfig.json` 把它编译成 JS，Node 单测直接跑。
 *
 * 参考物是 DeepSeek 的开源 chat demo（`deepseek-ai/chat-demo`，MIT）：
 * 会话页 = 标题栏 + 消息流 + 底部输入区，输入区里没有消息可写时页面仍然是「能写」的。
 * b52 起平板**有**了写通道（`chat-prompts/<tab-id>/<tp-id>.json`，由电脑上的插件在同步周期里投递，
 * 见 `docs/CHAT-SEND-PATH.md` §2/§3），但只对平板自己声明出来的会话（`tab-` 命名空间）开放；
 * 电脑上人建的会话仍然只读。所以本文件的句子分两套，由页面按同一道闸门选择：
 * - **只读**（`NOTICE_READ_ONLY` / 旧空态句）：本页显示同步过来的记录，不能在这里继续对话；
 * - **可发**（`SENDABLE_TAG` / `NOTICE_SENDABLE` / `EMPTY_*_SENDABLE`）：写下的消息先落共享仓库，
 *   再由电脑上的 DSH 投递进会话。
 *
 * 文案纪律（没有回执就不许有送达状态）：b64 之前本文件任何一句都不含「已送达 / 发送成功 / 送达 /
 * 审批 / 同意 / 等待电脑 / 正在生成」；b64 起电脑侧投递落账回执（`chat-acks/`）落地后，下面的
 * `DELIVERED_TAG` 成了唯一例外——它不是承诺，是「回执已到达」这一事实的字面，只在回执门控下上屏
 * （判据在 `model/chatAck.isDelivered`，本文件仍不做能力判定）。其余句子继续禁这些词，
 * `tools/test/chatDemoAlign.test.mjs` 用一张禁用词表逐字钉住（`DELIVERED_TAG` 单独点名例外）。
 * 这里**只放展示口径**（标签 / 副标题 / 说明句 / 空态句 / 回执小字），不做能力判定：
 * 能不能发由 `model/chatComposer.composerViewOf()` 给出，本文件里没有第二个判据。
 */
import type { ChatKind } from './chatList';

/** 官方对话（`chat` 预设）的显示名（b69：与宿主预设名 / 新建弹层选项 / 合并列表徽章同名）。 */
export const KIND_LABEL_CLOUD: string = '官方对话';

/** Dots 模式（`dots` 预设）的显示名（b69：Dots 不再独占一节，而是内嵌宿主里的会话模式）。 */
export const KIND_LABEL_DOTS: string = 'Dots 模式';

/** 只读这件事在页头只写一次，不随种类变化。 */
export const READ_ONLY_TAG: string = '只读';

/** 可发消息这件事在页头只说一次（取代 `READ_ONLY_TAG` 的位置，两者不会同时出现）。 */
export const SENDABLE_TAG: string = '可发消息';

/**
 * 本机气泡的回执小字（b64）：电脑侧投递落账回执到达时，本地气泡下方才出现这一句；
 * 没有回执的条目（未投递 / 被拒 / 还在 pending）绝不出现。转录气泡不带此字——已进转录
 * 本身即事实，不需要再宣称一次。本文件唯一含「送达」二字的常量，见文件头文案纪律；
 * 出现与否由页面以 `model/chatAck.isDelivered(item.id, ackIndex)` 门控，本常量不做判据。
 */
export const DELIVERED_TAG: string = '已送达';

/**
 * 顶部固定说明（只读会话）：b52 从页面逐字搬到这里，句子一个字节都没改。
 *
 * 用词纪律：只说本页是同步来的只读记录、不能在这里继续对话；不说「发送」（本页没有发送入口，
 * 说了就是假入口），不承诺时间，也不出现审批词（`docs/REFUSAL-WORDING.md`）。
 */
export const NOTICE_READ_ONLY: string = '这是从 Git 同步来的只读会话，不能在这里继续对话';

/**
 * 顶部固定说明（可发消息的会话）：只陈述两件已经成立的事——记录来自共享仓库、写下的消息先落共享仓库，
 * 再由电脑上的 DSH 投递进这条会话。
 *
 * 刻意不写的：投递有没有发生（平板看不见，没有回执就没有「已送达」）、要等多久（不承诺时间），
 * 也不把电脑写成审批者（没有「审批 / 同意 / 等待电脑」）。
 */
export const NOTICE_SENDABLE: string =
  '本页显示从共享仓库同步过来的记录；这里写下的消息会先进共享仓库，再由电脑上的 DSH 投递进这条会话。';

/**
 * 可发消息的会话、但还没有任何可读消息时的空态标题。
 *
 * 与只读那对句子的差别只在「本页能不能写」：这条会话确实一条消息都没有，而用户可以在下面写第一条。
 */
export const EMPTY_TITLE_SENDABLE: string = '这条会话还没有消息';

/**
 * 可发消息的会话、但还没有任何可读消息时的空态正文（工具 / 用量事件不算可读消息）。
 *
 * 说明的仍是同一件事：先写进共享仓库，再由电脑上的 DSH 投递；不承诺送达、不写「等待电脑」。
 */
export const EMPTY_DETAIL_SENDABLE: string =
  '还没有可读的消息内容；在下面写一条，先写进共享仓库，再由电脑上的 DSH 投递进这条会话。';

/**
 * 只读会话底部那句事实（**不是**输入框的占位符，也不是禁用态的输入框）。
 *
 * 用词纪律：不说「发送」（只读会话没有发送入口，说了就是假入口），不承诺时间，不出现
 * 「等待 / 审批 / 同意」这类把电脑写成审批者的词（`docs/VERIFICATION.md` §15.29、
 * `docs/REFUSAL-WORDING.md`）。只陈述两件已经成立的事：内容是电脑上的 DSH 写的，
 * 这里显示的是同步过来的记录。
 */
export const READ_ONLY_SLOT_NOTE: string =
  '本页只读：这条会话的消息由电脑上的 DSH 写入；这里显示已经同步过来的记录。';

/** 种类 → 标签；未知值（运行期不该出现）也归到官方对话，绝不升级成 Dots 模式。 */
export function kindLabelOf(kind: ChatKind): string {
  return kind === 'dots' ? KIND_LABEL_DOTS : KIND_LABEL_CLOUD;
}

/**
 * 页头副标题：`<种类> · 只读[ · <更新时间>]`，或 `<种类> · 可发消息[ · <更新时间>]`。
 *
 * 时间缺失（meta 缺字段 / 解析不到）时只保留前半句，不写「时间未知」也不留悬空的分隔符：
 * 页头是导航信息，不是诊断面（诊断在错误态里）。
 *
 * `sendable` 默认 `false`：调用方没表态时按只读渲染——**宁可少说一个能力，也不多说一个**。
 * 这个参数只换中间那个标签，时间段的格式与两条分支逐字一致。
 */
export function subtitleOf(kind: ChatKind, updated: string, sendable: boolean = false): string {
  const tag: string = sendable === true ? SENDABLE_TAG : READ_ONLY_TAG;
  const head: string = `${kindLabelOf(kind)} · ${tag}`;
  const at: string = updated === undefined || updated === null ? '' : `${updated}`.trim();
  return at.length > 0 ? `${head} · ${at}` : head;
}
