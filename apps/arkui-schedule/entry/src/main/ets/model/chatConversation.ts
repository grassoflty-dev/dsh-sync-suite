/**
 * 会话详情页（`pages/ChatDetail.ets`）的**展示口径**：种类标签、页头副标题、底部那一块该是什么。
 *
 * 为什么单独一份纯模型（与 `model/chatHide.ts` / `model/chatDeclaration.ts` 同一套做法）：
 * - 页面里不写第二份中文；同一句话只有一处定义，测试能直接钉住它；
 * - 零 SDK import、无 IO，`tools/tsconfig.json` 把它编译成 JS，Node 单测直接跑。
 *
 * 参考物是 DeepSeek 的开源 chat demo（`deepseek-ai/chat-demo`，MIT）：
 * 会话页 = 标题栏 + 消息流 + 底部输入区，输入区里没有消息可写时页面仍然是「能写」的。
 * 平板今天**没有**把消息送进会话的通道（写者只有电脑上的 DSH），所以底部这一块的
 * 唯一诚实形态是「一句事实」而不是输入框：见 `READ_ONLY_SLOT_NOTE`。
 * 设计记录：`docs/CHAT-SEND-PATH.md`；参考清单与差距表：`docs/CHAT-DEMO-INTEGRATION.md` §9。
 *
 * 这里**不做权限判定**：`remoteEntryVisible()` 只表达产品口径（远程入口是 dots 会话独有的能力），
 * 页面照它渲染；真正的授权表在 `services/instanceGrantStore`，两者不互相替代。
 */
import type { ChatKind } from './chatList';

/** 云端会话的种类标签（与列表页顶部分段的词逐字相同）。 */
export const KIND_LABEL_CLOUD: string = '云端对话';

/** dots 会话的种类标签（与列表页顶部分段的词逐字相同）。 */
export const KIND_LABEL_DOTS: string = 'dots 对话';

/** 只读这件事在页头只写一次，不随种类变化。 */
export const READ_ONLY_TAG: string = '只读';

/**
 * 云端会话底部那句事实（**不是**输入框的占位符，也不是禁用态的输入框）。
 *
 * 用词纪律：不说「发送」（本页没有发送入口，说了就是假入口），不承诺时间，不出现
 * 「等待 / 审批 / 同意」这类把电脑写成审批者的词（`docs/VERIFICATION.md` §15.29、
 * `docs/REFUSAL-WORDING.md`）。只陈述两件已经成立的事：内容是电脑上的 DSH 写的，
 * 这里显示的是同步过来的记录。
 */
export const READ_ONLY_SLOT_NOTE: string =
  '本页只读：这条会话的消息由电脑上的 DSH 写入；这里显示已经同步过来的记录。';

/** 种类 → 标签；未知值（运行期不该出现）也归到云端，绝不升级成 dots。 */
export function kindLabelOf(kind: ChatKind): string {
  return kind === 'dots' ? KIND_LABEL_DOTS : KIND_LABEL_CLOUD;
}

/**
 * 页头副标题：`<种类> · 只读[ · <更新时间>]`。
 *
 * 时间缺失（meta 缺字段 / 解析不到）时只保留前半句，不写「时间未知」也不留悬空的分隔符：
 * 页头是导航信息，不是诊断面（诊断在错误态里）。
 */
export function subtitleOf(kind: ChatKind, updated: string): string {
  const head: string = `${kindLabelOf(kind)} · ${READ_ONLY_TAG}`;
  const at: string = updated === undefined || updated === null ? '' : `${updated}`.trim();
  return at.length > 0 ? `${head} · ${at}` : head;
}

/**
 * 远程控制入口是否属于这一条会话：**只有 dots 会话**。
 *
 * 这是产品口径（用户原话：dots 与其他会话的唯一区别是「多一个远程控制 DSH 的权限」），
 * 不是从数据猜出来的：云端会话即使读到了 dots 的授权表，也不显示这个入口。
 */
export function remoteEntryVisible(kind: ChatKind): boolean {
  return kind === 'dots';
}
