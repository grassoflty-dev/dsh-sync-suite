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
 * - `not-granted`：dots 对这个目标实例没有 `CONTROL_TOOL` 的授权（云端会话也没有这份授权）。
 */
export type CapabilityReason = 'ok' | 'no-target' | 'not-granted';

/** 判据输入：恰好四个字段，没有任何「分配 / 启用」状态（I7）。 */
export interface RemoteGateInput {
  /** 会话种类：只影响 `dotsTool`，**不影响** `converse`。 */
  kind: ChatKind;
  /** 是否有归一化后的远程目标（`model/remoteUrl.normalizeRemoteUrl` 的结果非空）。 */
  hasRemoteTarget: boolean;
  /** 这个远程目标是否对应实例表里的一个真实实例（平板侧的实例注册表今天还解析不到）。 */
  hasTargetInstance: boolean;
  /**
   * **只属于目标实例**的授权工具 id 列表（调用方按实例过滤后再传进来）。
   *
   * 这是 I8 的边界：本模型没有 instanceId，也不做跨实例匹配；把别的实例的授权传进来就会越权。
   * 调用方用 `services/instanceGrantStore` 的 `grantedTools(grants, targetInstanceId, now)` 先过滤。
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
 * 判据顺序刻意写成「先目标、后授权」，与 `model/instanceGrant.isGranted` 的 fail-closed 口径一致：
 * 任何一个前提缺失都只是不可用，不会抛异常、也不会给出半截状态。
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
  const dotsTool: CapabilityView = {
    visible: dotsVisible,
    enabled: dotsEnabled,
    // I6：没有拿到授权时原因恒为 not-granted（云端会话没有这份授权，同样落这一档）。
    reason: dotsEnabled ? 'ok' : 'not-granted'
  };

  const state: RemoteGateState = { converse: converse, dotsTool: dotsTool };
  return state;
}
