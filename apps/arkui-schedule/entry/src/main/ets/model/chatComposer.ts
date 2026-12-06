/**
 * mod-app-chat-composer（b52）：会话页输入区的**闸门与全部文案**——这个区域里每一句话的唯一来源。
 *
 * 纯逻辑：零 SDK import、零 IO、`console.*` 一句没有、不读时钟（时间戳是入参）、**永不抛**。
 * 页面只做两件事：把 `composerViewOf(...)` 的结果画出来；发送失败时把 `sendFailureText(...)`
 * 的句子贴在输入区原地。改一句文案 = 改这个文件；别处不许再写第二份。
 *
 * 为什么输入区是**有闸门**的（`docs/CHAT-SEND-PATH.md` §1/§3）：
 * - v1 只接受平板自己声明、电脑采纳出来的会话（`tab-` 命名空间）。电脑上人建的会话会被宿主以
 *   `E_PROMPT_SESSION_NOT_ALLOWED` 拒收，所以本页**不给**这类会话画输入框 —— 画了就是假入口
 *   （用户打了字、点了发送，电脑一定不收）；
 * - 转录没就绪（`transcriptReady === false`）时同样不画：拿不到上下文就发消息，用户不知道自己在回哪一句；
 * - 宿主 `session/agent-busy` 期间发送只会排队或被拒，所以那段时间发送键变灰，并给一句原因。
 *
 * 文案纪律（本批最容易违反的一条）：**没有回执就不许有送达状态**。所以这里每一句都不含
 * 「已送达 / 发送成功 / 送达 / 审批 / 同意 / 等待电脑 / 正在生成 / 正在输入」，
 * `tools/test/chatComposer.test.mjs` 用一张禁用词表逐字钉住。本机那一句事实只说「本机写下，等同步带过去」，
 * 不承诺电脑收到了没有，也不给勾。
 *
 * 上限数字只有一处：`PROMPT_MAX_TEXT` 与 `textProblem` 都在 `model/chatPrompt.ts`。
 * 本文件**不引用**那个常量，也不做第二套长度判断（`textProblem` 的四个原因键是唯一判据）；
 * 这里出现的 `4000` 只在那句**已经冻结**的文案里，改上限时两处必须一起改、并由测试发现。
 */

import { isChatSessionId } from './chatDeclaration';
import { textProblem } from './chatPrompt';

// ---------------------------------------------------------------- 冻结文案（逐字节是契约）

/** 输入区占位提示。 */
export const COMPOSER_PLACEHOLDER: string = '写一条消息…';

/** 发送键的字面量。 */
export const COMPOSER_SEND_LABEL: string = '发送';

/** 上一条消息还在写：发送键变灰的原因。 */
export const COMPOSER_BUSY_REASON: string = '上一条消息还在写，稍等一下再发';

/** 正文为空（含只有空白）：发送键变灰的原因。 */
export const COMPOSER_TEXT_EMPTY_REASON: string = '先写一条消息，再点发送';

/** 正文超长：原因。数字与 `PROMPT_MAX_TEXT` 同值（那句文案是冻结的，改上限时两处一起改）。 */
export const COMPOSER_TEXT_TOO_LONG_REASON: string = '一条消息最多 4000 字，删短一点再发';

/** 正文含 NUL：原因。 */
export const COMPOSER_TEXT_NUL_REASON: string = '消息里有看不见的字符，删掉再发';

/** 其余任何不能发送的正文（含非字符串 / 未知原因键）：通用句，不泄漏原因键。 */
export const COMPOSER_TEXT_UNKNOWN_REASON: string = '这条消息不能发送，删掉重写一条';

/** 不是平板自己声明出来的会话：本页不画输入区，这句话只用于解释「为什么没有输入区」。 */
export const COMPOSER_NOT_TAB_REASON: string = '这条会话不是在平板上创建的，本页不能发消息';

/** 写盘失败：一条消息都没留下（磁盘上的字节与这条消息不一致时，正式文件一个字节都没动）。 */
export const COMPOSER_WRITE_FAILED_REASON: string = '消息没有写成功，本机没有留下任何东西';

/**
 * 本机待恢复记录没写成：**非致命**警告，但它是唯一会丢消息的窗口（评审 P3-2）。
 *
 * 事实层级与 `COMPOSER_WRITE_FAILED_REASON` 不同：消息文件**已经写进本机仓库**（`ok` 仍是 true），
 * 丢的是仓库之外那份「待恢复记录」。没有那份记录，推送被拒后 `reset` 抹掉工作副本、重启后也无从
 * 恢复 —— 所以这句话说「可能丢这一条」，而不是「没写成功」。
 * `outcome.journal` 里的 typed 原因只作诊断，**绝不上屏**：页面上只有这一句冻结文案。
 */
export const COMPOSER_JOURNAL_WARN: string = '消息已经写进本机仓库，但本机待恢复记录没写成：推送被拒或重启后可能丢这一条。';

/** 发送成功后本机气泡下面的那一句事实（只说本机，不承诺送达）。 */
export const LOCAL_BUBBLE_CAPTION: string = '本机写下，等同步带过去';

// ---------------------------------------------------------------- 正文原因键 → 句子

/**
 * `textProblem` 的原因键 → 句子（`''` → `''`，表示「没有问题」）。
 *
 * 未知键一律落到 `COMPOSER_TEXT_UNKNOWN_REASON`：原因键是内部词汇，绝不直接出现在用户面前，
 * 也绝不因为某天 `chatPrompt` 多了一个键就把一句英文键名漏到界面上（fail-closed）。
 * 注意返回空串的只有「输入本身就是空串」这一种情况；非字符串会被当成 `not-string` 处理，
 * 因为它确实有问题。
 */
export function textReasonOf(problem: string): string {
  if (typeof problem !== 'string' || problem.length === 0) {
    return '';
  }
  if (problem === 'empty') {
    return COMPOSER_TEXT_EMPTY_REASON;
  }
  if (problem === 'too-long') {
    return COMPOSER_TEXT_TOO_LONG_REASON;
  }
  if (problem === 'nul') {
    return COMPOSER_TEXT_NUL_REASON;
  }
  return COMPOSER_TEXT_UNKNOWN_REASON;
}

/**
 * 发送失败时贴在输入区的那句话：与 `textReasonOf` **同一张映射**。
 *
 * 名字单独留一个，是因为调用点（发送动作）与渲染点（输入区）不是同一处；两者必须永远说同一句话，
 * 所以这里**委托**而不是复制一份判断。
 */
export function sendFailureText(problem: string): string {
  return textReasonOf(problem);
}

/**
 * 本机事实那一行：「本机写在共享仓库里、还在等同步带过去的消息：N 条」。
 *
 * `count <= 0`（以及 NaN / Infinity / 非数字）返回空串 —— 一行都不等的时候不画这一行，
 * 更不画「0 条」或负数。非整数按 `Math.floor` 取整（2.7 → 2 条：宁可少说一条，也不说一条不存在的）。
 */
export function pendingFactLine(count: number): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return '';
  }
  return `本机写在共享仓库里、还在等同步带过去的消息：${Math.floor(count)} 条`;
}

// ---------------------------------------------------------------- 闸门

/** 输入区这一刻该长什么样（页面唯一的渲染输入；三个字段都是**布尔 + 句子**，没有状态机）。 */
export interface ComposerView {
  visible: boolean;
  sendable: boolean;
  reason: string;
}

/**
 * 计算输入区的可见 / 可发送 / 原因。
 *
 * - `visible` = 会话 id 是 `tab-` 命名空间 **且** 转录就绪。两者任一不满足，整个区域不存在
 *   （不是灰掉：灰掉的输入框是假入口，`docs/CHAT-SEND-PATH.md` §7 已否决）；
 * - `reason` 的优先级：不可见 → `''`（区域不在，没有原因可说）；忙 → 忙的原因；
 *   正文有问题 → 那句原因；否则 `''`。忙优先于正文：用户先要知道「为什么现在按不下去」，
 *   而不是先被要求改正文；
 * - `sendable` = 可见 且 不忙 且 `textProblem(text) === ''`。只有这一种组合能真的写文件。
 *
 * 本函数不读钟、不写任何状态：同样的入参永远得到同样的结果（测试按矩阵钉住）。
 */
export function composerViewOf(
  sessionId: string,
  transcriptReady: boolean,
  busy: boolean,
  text: string
): ComposerView {
  const visible: boolean = isChatSessionId(sessionId) && transcriptReady === true;
  if (!visible) {
    return { visible: false, sendable: false, reason: '' };
  }
  if (busy === true) {
    return { visible: true, sendable: false, reason: COMPOSER_BUSY_REASON };
  }
  const problem: string = textProblem(text);
  if (problem !== '') {
    return { visible: true, sendable: false, reason: textReasonOf(problem) };
  }
  return { visible: true, sendable: true, reason: '' };
}
