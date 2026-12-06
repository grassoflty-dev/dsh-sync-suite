/**
 * 远程能力闸（b48C）：把「这条会话能不能远程对话」与「dots 这个 agent 能不能用远程控制工具」
 * 拆成两个互相独立的能力视图。
 *
 * 产品口径（用户纠正 b47 之后的口径，见 `docs/CHAT-APP.md` §5、`docs/CLOUD-CHAT-AND-DOTS.md` §4）：
 * - **云端会话与 dots 会话都能和远程 DSH 对话**：`converse` 只看有没有归一化后的远程目标，
 *   与种类无关（I1/I2）。b47 把远程入口做成 dots 独有，这一版推翻。
 * - **dots 作为 agent 多出来的是「按目标实例的远程控制工具授权」**：`dotsTool` 的可见性看
 *   (kind === 'dots') 与目标实例是否存在（I3/I4），是否**可用**还要看该实例的授权表里有没有
 *   `CONTROL_TOOL`（I5/I6）。授权是授权表里的真实权限，不是界面上的分配开关：本模型的判据输入
 *   里没有任何「分配 / 启用」状态（I7），也没有 instanceId——跨实例隔离由调用方边界保证（I8）。
 * - **判据输入必须是事实**（b51 `mod-dots-remote-control-tool`）：`hasTargetInstance` 由
 *   `model/instanceTarget.resolveTargetInstance()` 从实例表解析，`grantsForTarget` 只取那个实例的
 *   授权；解析不到就传 false + 空表（显式未知）。原因键分三档 `no-instance` / `not-granted` /
 *   `ok`，不再把「没有实例」说成「没有授权」（b48 评审 P2-1 / P3-2）。
 *
 * 为什么单独一份纯模型（与 `model/chatConversation` / `model/instanceGrant` 同一套做法）：
 * 零 SDK import、无 IO、**不产出用户可见文案**（reason 是键，页面自己按 key 写字），
 * `tools/tsconfig.json` 把它编译成 JS，Node 单测直接跑。
 */
import type { ChatKind } from './chatList';

/**
 * 能力不可用的原因：**键**，不是句子。
 *
 * - `ok`：可用；
 * - `no-target`：没有归一化后的远程目标（设置里没填地址 / 地址不合法）；
 * - `no-instance`：有地址，但这个地址在实例表里解析不到**唯一**的目标实例
 *   （0 行命中、2 行以上命中、实例行没有可用 id 都算；解析规则只有
 *   `model/instanceTarget.resolveTargetInstance()` 一份）。这是 b48 评审 P3-2 的修复点：
 *   「没有目标实例」与「有实例但没有授权」是两件事实，不能压成同一个键；
 * - `not-granted`：**目标实例存在**，但本会话没有把它交给 dots 远程控制工具的显式授权：
 *   dots 会话要求该实例的授权表里显式列出 `CONTROL_TOOL`（view 权永不隐含命令权）；
 *   云端会话按种类就没有这份 dots 授权（同一个实例的 dots 授权属于 dots 这个主体，
 *   不属于云端会话），所以云端会话的原因恒不在 `ok` 档。
 */
export type CapabilityReason = 'ok' | 'no-target' | 'no-instance' | 'not-granted';

/** 判据输入：恰好四个字段，没有任何「分配 / 启用」状态（I7）。 */
export interface RemoteGateInput {
  /** 会话种类：只影响 `dotsTool`，**不影响** `converse`。 */
  kind: ChatKind;
  /** 是否有归一化后的远程目标（`model/remoteUrl.normalizeRemoteUrl` 的结果非空）。 */
  hasRemoteTarget: boolean;
  /**
   * 这个远程目标是否对应实例表里的一个真实实例。
   *
   * 这是**读出来的事实**，不是近似：调用方用 `model/instanceTarget.resolveTargetInstance()`
   * 按「归一后逐字相等」从实例表解析唯一目标实例，解析到了才传 true；解析不到
   * （0 行 / 2 行以上命中）传 false —— 显式未知，不猜。`services/instanceStore.list()`
   * 里没有这一行、或地址归一后不相等，都不算存在于实例表。
   */
  hasTargetInstance: boolean;
  /**
   * **只属于目标实例**的授权工具 id 列表（调用方按实例过滤后再传进来）。
   *
   * 这是 I8 的边界：本模型没有 instanceId，也不做跨实例匹配；把别的实例的授权传进来就会越权。
   * 调用方用 `services/instanceGrantStore` 的 `grantedTools(grants, targetInstanceId, now)` 先过滤；
   * **没有解析出目标实例时必须传空表**（没有实例，就谈不上「该实例的授权」）。
   */
  grantsForTarget: readonly string[];
}

/** 一个能力的渲染视图：可见 / 可用 / 不可用的原因键。 */
export interface CapabilityView {
  visible: boolean;
  enabled: boolean;
  reason: CapabilityReason;
}

/** 两个能力合起来的结果（本模块的页面只消费 `converse`；`dotsTool` 由 dots 面那个模块消费）。 */
export interface RemoteGateState {
  /** 与远程 DSH 对话：云端会话与 dots 会话同一判据（I1/I2）。 */
  converse: CapabilityView;
  /** dots 的远程控制工具：按目标实例的授权（I3–I6）。 */
  dotsTool: CapabilityView;
}

/** 远程控制工具的 id（与 `model/instanceGrant.TOOL_SESSION_PROMPT` 逐字相同，测试对钉）。 */
export const CONTROL_TOOL: string = 'session.prompt';

/**
 * 由判据输入算出两个能力视图（纯函数，无副作用、无 IO、无文案）。
 *
 * 判据顺序刻意写成「先目标、后实例、再授权」，与 `model/instanceGrant.isGranted` 的 fail-closed
 * 口径一致：任何一个前提缺失都只是不可用，不会抛异常、也不会给出半截状态。原因键跟着这个顺序
 * 给出，`ok` 只在**两个前提都成立**时出现（b48 评审 P3-2：`not-granted` 不能用来回答
 * 「实例在不在」，那是 `no-instance` 的事）。
 */
export function remoteGateStateOf(input: RemoteGateInput): RemoteGateState {
  // I1/I2：与种类无关，只看有没有远程目标；可见即可用（真的能不能发出去是发送通道的事，
  // 那一步由 `model/remoteUrl` 与发送闸各自把关，本模型不冒充）。
  const converseVisible: boolean = input.hasRemoteTarget === true;
  const converse: CapabilityView = {
    visible: converseVisible,
    enabled: converseVisible,
    reason: converseVisible ? 'ok' : 'no-target'
  };

  // I3：dots agent 的远程控制工具需要一个真实的目标实例；I4：云端会话恒不可见。
  const dotsVisible: boolean = input.kind === 'dots' && input.hasTargetInstance === true;
  // I5：授权是授权表里的真实权限，必须**显式列出** `CONTROL_TOOL`；view 权永不隐含命令权。
  const granted: boolean =
    input.hasTargetInstance === true && input.grantsForTarget.indexOf(CONTROL_TOOL) >= 0;
  const dotsEnabled: boolean = dotsVisible && granted;
  // I6：原因按 fail-closed 顺序给，且 `ok` 必须与 `enabled` 同真同假：
  // 第一步问「目标实例在不在」——没有实例时连 `not-granted` 都是假话（授权是挂在实例上的，
  // 见本文件顶部对 `not-granted` 的定义），所以这一档必须单独是 `no-instance`；
  // 第二步才问「这个会话有没有这份显式授权」（云端会话按种类就没有 dots 的授权）。
  let dotsReason: CapabilityReason = 'no-instance';
  if (input.hasTargetInstance === true) {
    dotsReason = dotsEnabled ? 'ok' : 'not-granted';
  }
  const dotsTool: CapabilityView = {
    visible: dotsVisible,
    enabled: dotsEnabled,
    reason: dotsReason
  };

  const state: RemoteGateState = { converse: converse, dotsTool: dotsTool };
  return state;
}
