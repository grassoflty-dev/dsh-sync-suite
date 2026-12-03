/**
 * mod-app-chat-ack-objects（b39 / D-1）：**回执从 git 对象里读**的纯逻辑（零 SDK import，Node 可单测）。
 *
 * 背景（`docs/VERIFICATION.md` §15.25.5 D-1）：平板的 v2 快进原本只搬 ref。真机上
 * `refs/heads/main == refs/remotes/origin/main == 2aac734`、`objects/pack` 也有新包，
 * 但 `.git/index` 仍是旧的 1176 B，工作树 `chat-requests/` 里**只有**平板自己写的请求文件：
 * 电脑提交上去的 `<id>.ack.json` 不在工作树里。而旧读法只读工作树文件，于是平板
 * **结构上不可能**看到回执，这条「平板新建 → 电脑创建 → 平板看到结果」的闭环在真机上不成立。
 *
 * 位置（b39 定稿）：**主修是快进本身** —— 桥的 `fastForward` op 在 `merge --ff-only` 之后
 * 把 index / 工作树对齐到新 HEAD（只同步这次快进改过的路径，按 protect 名单排除本机脏路径，
 * 失败先把分支回滚再抛 typed 错）。那是必须的：不修它，平板下一次 `git.commit` 会用旧 index
 * 造树，把快进带进来的文件（ack、`chats/index.jsonl`）从远端**静默删掉**——只修「读」等于
 * 留着一个数据丢失路径。
 *
 * 本模块是**纵深防御**（不是替代品）：快进同步被跳过（平板不是 `origin/main` 祖先时周期第 3 步
 * 根本不跑）、失败并回滚、或还没跑到下一轮时，ack 仍要可读。它自己做这件事的三个理由都成立：
 * 1. 读 blob 是 v2 对**每一个**跨设备文件本来就在用的读路径（`syncProtocolStore.remoteText`
 *    → `gitRunner.showMain` → 桥的 `readBlob`），fetch 一跑完就可用；
 * 2. 它不需要自己改动工作树：没有 checkout、没有写盘，也就没有 `CheckoutConflict` 这一类
 *    把「一次成功拉取」变成失败周期的风险（设备上没有 shell，那种状态是永久卡死）；
 * 3. 它只决定「这条 ack 的文本从哪来」，不改变解析与写路径，删掉它也只是退回到
 *    「工作树里有 ack 才能看见」的旧世界。
 *
 * 本模块只做两件事，且都不碰 IO：
 * - `resolveAckText`：在「工作树原文」与「对象原文」之间选一个（对象优先，因为 ack 是
 *   write-once，对象里的那份**不可能**比工作树里的旧）；
 * - `ackRelPathOf`：`chat-requests/<cr-id>.ack.json`（复用 `model/chatRequest.ackPathOf`，
 *   不复制 id 正则；非法 id 给空串，调用方据此不读）。
 */

import { ackPathOf } from './chatRequest';

/**
 * 这次 ack 是从哪儿读到的：
 * - `'object'`：git 对象（`origin/main` 或 `HEAD` 的 blob）——工作树里没有这份文件；
 * - `'worktree'`：工作树里的文件（今天的读法，永远兜底）；
 * - `''`：两边都没有可用的回执。
 *
 * 它只影响 `created` 的 detail（D-3：本机还没同步到），不改变解析结果，也绝不改变写路径。
 */
export type ChatAckSource = 'object' | 'worktree' | '';

/** 解析后的回执文本 + 来源（`text` 为空串时 `source` 必为 `''`）。 */
export interface ChatAckText {
  text: string;
  source: ChatAckSource;
}

/** 把任意输入收敛成字符串（非字符串 / null / undefined ⇒ 空串；绝不抛）。 */
function asText(value: string | null): string {
  return typeof value === 'string' ? value : '';
}

/**
 * 在「工作树原文」与「对象原文」之间选回执文本。
 *
 * 规则（顺序即优先级）：
 * 1. 对象原文是**非空**字符串 ⇒ 用它，来源 `'object'`。ack 是 write-once（电脑只写一次、
 *    永不重写），所以对象里的那份不可能比工作树里的旧；工作树里那份若存在只可能是同一份。
 * 2. 否则工作树原文非空 ⇒ 用它，来源 `'worktree'`（与今天的读法完全一致）。
 * 3. 两边都没有 ⇒ `{ text: '', source: '' }`（调用方据此当「没有回执」，fail-closed）。
 *
 * 永不抛：`null` / `undefined` / 非字符串一律当空串（读取端口失败时调用方传 `null` 即可）。
 */
export function resolveAckText(worktreeText: string | null, objectText: string | null): ChatAckText {
  const object: string = asText(objectText);
  if (object.length > 0) {
    return { text: object, source: 'object' };
  }
  const worktree: string = asText(worktreeText);
  if (worktree.length > 0) {
    return { text: worktree, source: 'worktree' };
  }
  return { text: '', source: '' };
}

/**
 * 回执文件在仓库里的相对路径：`chat-requests/<cr-id>.ack.json`；id 不合法返回空串。
 *
 * 直接委托 `model/chatRequest.ackPathOf`：id 正则（`^cr-[0-9a-f]{16}$`）只有一个定义，
 * 本模块不复制它，也不接受任何「看起来像 id」的宽松变体。
 */
export function ackRelPathOf(id: string): string {
  return ackPathOf(id);
}

/** 一次列表刷新里，对象回执读取覆盖的那一段行（环形窗口）。 */
export interface AckReadWindow {
  /** 本次从哪一行开始（0..rowCount-1）。 */
  start: number;
  /** 本次有多少行可以问对象（≤ budget；rowCount 更小时等于 rowCount）。 */
  count: number;
  /** 下次刷新应从哪一行开始（环形推进，保证每一行**最终**都会被轮到）。 */
  next: number;
}

/**
 * 对象回执读取的环形窗口（b39 修复轮 P3-b）。
 *
 * 为什么要转：对象读取有每次刷新的预算（`MAX_OBJECT_ACK_READS`），而文件系统列目录的顺序是
 * 稳定的 —— 如果每次都从第 0 行开始花预算，一旦行数超过预算，后面的行就**永远**轮不到对象读取
 * （工作树里没有 ack 时它们会一直显示待建）。所以每次刷新把起点环形前移 `count`，
 * 连续几次刷新就能覆盖全部行；行数 ≤ 预算时窗口就是全部行、起点归零。
 *
 * 纯函数：不读 IO、不改状态、对非法输入（负数 / NaN / 非整数）一律按 0 / 全量处理，绝不抛。
 */
export function ackReadWindow(rowCount: number, cursor: number, budget: number): AckReadWindow {
  const rows: number = typeof rowCount === 'number' && Number.isFinite(rowCount) && rowCount > 0
    ? Math.floor(rowCount) : 0;
  if (rows === 0) {
    return { start: 0, count: 0, next: 0 };
  }
  const cap: number = typeof budget === 'number' && Number.isFinite(budget) && budget > 0
    ? Math.floor(budget) : 0;
  const start: number = typeof cursor === 'number' && Number.isFinite(cursor) && cursor > 0
    ? Math.floor(cursor) % rows : 0;
  const count: number = cap >= rows ? rows : cap;
  const next: number = count >= rows ? 0 : (start + count) % rows;
  return { start: start, count: count, next: next };
}
