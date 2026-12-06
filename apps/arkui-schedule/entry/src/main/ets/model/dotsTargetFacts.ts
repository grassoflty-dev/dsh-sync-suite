/**
 * dots 面板的「目标实例 / 命令工具」事实（b53 模块 `mod-app-dots-target-facts`）——
 * 纯逻辑：零 SDK import、零 IO、不读时钟、**永不抛异常**，`tools/tsconfig.json` 编译后 Node 可直接单测。
 *
 * 解决的问题（b51 §7.36「登记、不修」那一行）：`pages/panes/DotsPane.ets` 曾把
 * 「至少有一条活跃授权行」当作「有目标」，再把**全部**实例的授权行求并集当授权行文案；而
 * `model/remoteCapability.ts` 的 `dotsTool` 判据是「`resolveTargetInstance(设置里的地址, 实例表)`
 * 解出的**唯一**目标实例 + 该实例自己的授权」。两个面于是在两个方向上都说了假话：
 * - 地址指向实例 1、活跃授权只给了实例 2 ⇒ 面板说「已授权」（命令权其实属于别的实例，跨实例借权）；
 * - 实例已配对但一条授权都没有 ⇒ 面板说「目标缺失」（其实目标存在、只是没授权）。
 * 授权是挂在**实例**上的，不是挂在面板上的；只要还按跨实例并集算，两种错法都还在。
 *
 * 本文件是**唯一**把三件事组合起来的地方（面板只渲染结果，不自己算）：
 * 1. 目标解析：`model/instanceTarget.resolveTargetInstance()` —— 归一后逐字相等，恰好一行才算；
 * 2. 该目标实例的授权：只取 `instanceId === targetInstanceId` 且 `active` 的行，求工具并集；
 * 3. 判决：`model/remoteCapability.remoteGateStateOf({kind:'dots', …}).dotsTool`。
 *
 * 三条纪律：
 * - **不产出文案**：`reason` 是键（`no-instance` / `not-granted` / `ok`），页面按冻结文案自己渲染；
 * - **不复制规则**：相等判定、时间语义、`ok` 的判据全部在既有纯模型里，本文件不写第二份；
 * - **fail-closed**：入参形状坏 / 没有地址 / 0 行或 ≥2 行命中 / 目标行没有 id ⇒ 目标为空串、
 *   `no-instance`；永不抛异常，也永不给半截状态。
 *
 * 输入只收 `TargetRow`（`id` + `url`）与 `RedactedGrant`（无 token、无自由文本 note），
 * 所以本文件结构上拿不到令牌，也不持有任何 store / 持久层句柄（由调用方各读一次再传进来）。
 */
import { VIEW_TOOLS } from './instanceGrant';
import type { GrantTool, RedactedGrant } from './instanceGrant';
import { resolveTargetInstance } from './instanceTarget';
import type { TargetRow } from './instanceTarget';
import { normalizeRemoteUrl } from './remoteUrl';
import type { RemoteUrlCheck } from './remoteUrl';
import { remoteGateStateOf } from './remoteCapability';
import type { CapabilityReason, RemoteGateInput, RemoteGateState } from './remoteCapability';

/**
 * 判据输入：四件事实，全部由调用方各读一次（「一个事实一个读者」）。
 * 本文件不再调任何 store，也就不会出现第二份加载 / 第二次时钟。
 */
export interface DotsTargetFactsInput {
  /** 设置里的远程地址（原样；可空、可未归一 —— 归一规则只在 `model/remoteUrl` 一份）。 */
  remoteUrl: string;
  /** 实例表投影（`targetRowsOf(instanceStore.list())`；空表 = 这台平板还没配对过实例）。 */
  targets: readonly TargetRow[];
  /** 授权渲染视图（`instanceGrantStore.redacted(nowMs)`；本文件只按 `instanceId` + `active` 筛行）。 */
  grants: readonly RedactedGrant[];
  /** 判定时刻：与 `redacted(nowMs)` 用同一个值，避免授权有效期出现两套时间口径。 */
  nowMs: number;
}

/** 面板要展示的全部目标 / 命令事实（两个布尔都由 `reason` 派生，不会各说各话）。 */
export interface DotsTargetFacts {
  /** 解析出的目标实例 id；空串 = 解析不到（没有地址 / 0 行命中 / ≥2 行命中 / 行没有 id）。 */
  targetInstanceId: string;
  /** 是否存在目标实例（恒等于 `reason !== 'no-instance'`）。 */
  hasTarget: boolean;
  /** 该目标实例是否显式授予了命令工具 `session.prompt`（恒等于 `reason === 'ok'`）。 */
  commandGranted: boolean;
  /** 与被消费的 `dotsTool.reason` 同一个键：`no-instance` / `not-granted` / `ok`。 */
  reason: CapabilityReason;
  /** **只属于目标实例**的 view 工具，canonical `VIEW_TOOLS` 顺序，只取活跃行（不补、不推导命令工具）。 */
  viewTools: GrantTool[];
}

/** 失败关闭的空事实：没有目标实例、没有命令权、没有 view 工具（返回新数组，避免共享可变常量）。 */
function emptyFacts(): DotsTargetFacts {
  const facts: DotsTargetFacts = {
    targetInstanceId: '',
    hasTarget: false,
    commandGranted: false,
    reason: 'no-instance',
    viewTools: []
  };
  return facts;
}

/**
 * 由四件事实算出面板要展示的目标 / 命令事实（纯函数；同一个入参永远得到同一个结果）。
 *
 * 顺序刻意与 `model/remoteCapability` 的 fail-closed 口径一致：先问「有没有归一化后的远程目标」，
 * 再问「这个地址在实例表里解析不解析得到唯一一行」，最后才问「那一行自己有没有显式授权」。
 * `ok` 只在三段都成立时出现；`not-granted` 只用来回答「目标在、授权不在」，绝不用来回答
 * 「实例在不在」（那是 `no-instance` 的事，b48 评审 P3-2）。
 */
export function dotsTargetFacts(input: DotsTargetFactsInput): DotsTargetFacts {
  try {
    return composeFacts(input);
  } catch {
    // 纯组合本不该抛；真抛了只能是入参形状坏（调用方传了 null / 非数组）。
    // 此时也只能说「没有目标」：fail-closed 是唯一不会冒充权限的答案。
    return emptyFacts();
  }
}

/** 判据主体：只做「归一 → 解析 → 按实例筛授权 → 交既有闸门判决」四步，不写第二份规则。 */
function composeFacts(input: DotsTargetFactsInput): DotsTargetFacts {
  if (input === null || input === undefined) {
    return emptyFacts();
  }
  const remoteUrl: string = typeof input.remoteUrl === 'string' ? input.remoteUrl : '';
  const targets: readonly TargetRow[] = Array.isArray(input.targets) ? input.targets : [];
  const grants: readonly RedactedGrant[] = Array.isArray(input.grants) ? input.grants : [];

  // 1) 有没有「归一化后的远程目标」：与 `converse` 同一判据、同一条归一规则。
  const target: RemoteUrlCheck = normalizeRemoteUrl(remoteUrl);
  const hasRemoteTarget: boolean = target.ok === true && target.url.length > 0;

  // 2) 这个地址属于实例表里的哪一行：0 行 / ≥2 行命中都是空串（歧义拒绝回答，不按顺序挑）。
  const targetInstanceId: string = resolveTargetInstance(remoteUrl, targets);

  // 3) 只取**这个实例**的活跃授权，求工具并集（跨实例不借授权：I8 的调用方边界）。
  const toolsForTarget: GrantTool[] = [];
  if (targetInstanceId.length > 0) {
    for (const grant of grants) {
      if (grant === null || grant === undefined || grant.active !== true) {
        continue;
      }
      if (grant.instanceId !== targetInstanceId || !Array.isArray(grant.tools)) {
        continue;
      }
      for (const tool of grant.tools) {
        if (toolsForTarget.indexOf(tool) < 0) {
          toolsForTarget.push(tool);
        }
      }
    }
  }

  // 4) 判决只走既有纯模型：`no-instance` / `not-granted` / `ok` 的判据与页面无关。
  const gateInput: RemoteGateInput = {
    kind: 'dots',
    hasRemoteTarget: hasRemoteTarget,
    hasTargetInstance: targetInstanceId.length > 0,
    grantsForTarget: toolsForTarget
  };
  const state: RemoteGateState = remoteGateStateOf(gateInput);

  // 5) 目标实例的 view 工具：canonical 顺序；只保留该实例显式授予过的（不补、不推导命令工具）。
  const viewTools: GrantTool[] = [];
  for (const tool of VIEW_TOOLS) {
    if (toolsForTarget.indexOf(tool) >= 0) {
      viewTools.push(tool);
    }
  }

  const reason: CapabilityReason = state.dotsTool.reason;
  const facts: DotsTargetFacts = {
    targetInstanceId: targetInstanceId,
    hasTarget: reason !== 'no-instance',
    commandGranted: reason === 'ok',
    reason: reason,
    viewTools: viewTools
  };
  return facts;
}
