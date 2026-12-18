/**
 * b74 / mod-app-intent-grants：每台已配对 PC 的两枚 Dots 授权开关的**纯逻辑**
 * （零 SDK import、零 IO、零日志、永不抛；Node 可直接单测）。
 *
 * 产品口径（b74 计划 §2）：
 * - 只复用既有 app 授权表 `instance-grants.json` + 既有工具 id `session.create` / `session.prompt`；
 *   不新增工具 id、不碰插件侧的 `dots-instances.json` / 插件授权表；
 * - 每个实例一条授权（grantKey = instanceId + principal），grantId 固定 `dots-<instanceId>`；
 *   工具集中只有这两个命令开关，顺序走既有 `canonicalTools`；
 * - 开关是**默认关**（空表 / 只有 view 工具 / 过期 / 吊销 / 未生效 / 别的实例都不点亮）；
 * - 打开一项 = 用确定性 grant 覆盖同实例旧行；两项都关 = 按既有 grantId 吊销（写 revokedAt，
 *   不删历史）；已经是目标态 = 不写盘；
 * - 未配对 / 非法实例 id / 非法时间一律不写（fail-closed）；
 * - 实例改地址换 id（rekey）时旧实例的授权必须撤销，不静默带到新 id 上。
 *
 * 配对证据与该工具共享同一判据：行内有非空 `token`，且 `pairingInstanceId` 或合法
 * `tlsFingerprint` 至少一个（`model/pairingPayload.ts` 的配对写入三者）。
 */
import { INSTANCE_ID_PATTERN, pinnedFingerprintPrefix } from './instances';
import type { DsInstance } from './instances';
import {
  canonicalTools,
  grantActive,
  isGranted,
  problemText,
  TOOL_SESSION_CREATE,
  TOOL_SESSION_PROMPT
} from './instanceGrant';
import type { GrantProblem, GrantTool, InstanceGrant } from './instanceGrant';

/** 确定性 grantId 前缀：`dots-<instanceId>`。 */
export const GRANT_ID_PREFIX: string = 'dots-';

/** 两枚开关的逐字用户可见标签（唯一来源；页面不另写一份）。 */
export const GRANT_CREATE_LABEL: string = '允许 Dots 在电脑上新建会话';
export const GRANT_PROMPT_LABEL: string = '允许 Dots 继续已创建的 Dots 会话';

/** 配置模式下两枚开关下方的口径说明（异步、只限 Dots、不读其它会话）。 */
export const GRANT_NOTE: string =
  '只允许本机 Dots 模式通过共享仓库在这台电脑上新建 / 继续由本机创建的 Dots 会话；异步生效，不会读取或控制电脑上其它会话。电脑需运行本机 DSH 并同步同一仓库。';

/** 一个实例当前的两枚开关状态（由活跃授权实时计算，不落盘）。 */
export interface InstanceGrantUiState {
  instanceId: string;
  canCreate: boolean;
  canPrompt: boolean;
  /** 任一命令开关为真（view-only 授权不算）。 */
  active: boolean;
}

/** 一次开关切换的写入计划：none = 不动；upsert = 覆盖 grant；revoke = 按 grantId 吊销。 */
export type GrantWriteKind = 'none' | 'upsert' | 'revoke';

export interface GrantTogglePlan {
  writeKind: GrantWriteKind;
  /** upsert 时的授权载荷；其它情况为 null。 */
  grant: InstanceGrant | null;
  /** revoke 时要吊销的 grantId；其它情况为空串。 */
  grantId: string;
}

/**
 * 实例是否已配对：有非空 token，且有配对证据（pairingInstanceId 或合法 tlsFingerprint）。
 * 手工地址 / 只有 token / 只有配对元数据缺 token 的行都不算。
 */
export function isPairedInstance(instance: DsInstance | null | undefined): boolean {
  if (instance === null || instance === undefined || typeof instance !== 'object') {
    return false;
  }
  const token: unknown = instance.token;
  if (typeof token !== 'string' || token.trim().length === 0) {
    return false;
  }
  const pairingId: unknown = instance.pairingInstanceId;
  if (typeof pairingId === 'string' && pairingId.trim().length > 0) {
    return true;
  }
  const fingerprint: unknown = instance.tlsFingerprint;
  if (typeof fingerprint !== 'string') {
    return false;
  }
  return pinnedFingerprintPrefix(fingerprint).length > 0;
}

/** 确定性 grantId：`dots-<instanceId>`；实例 id 不合法返回空串（不拼坏 id）。 */
export function grantIdForInstance(instanceId: string): string {
  if (typeof instanceId !== 'string' || !INSTANCE_ID_PATTERN.test(instanceId)) {
    return '';
  }
  return `${GRANT_ID_PREFIX}${instanceId}`;
}

/** 该实例当前的两枚开关（时间语义沿用既有 isGranted；view 永不隐含 command）。 */
export function grantUiStateOf(
  grants: InstanceGrant[],
  instanceId: string,
  nowMs: number
): InstanceGrantUiState {
  const list: InstanceGrant[] = Array.isArray(grants) ? grants : [];
  const canCreate: boolean = isGranted(list, instanceId, TOOL_SESSION_CREATE, nowMs);
  const canPrompt: boolean = isGranted(list, instanceId, TOOL_SESSION_PROMPT, nowMs);
  return { instanceId: instanceId, canCreate: canCreate, canPrompt: canPrompt, active: canCreate || canPrompt };
}

/** 两个开关 → 授权工具（只可能是空 / 单工具 / 两个，按既有 canonical 顺序）。 */
export function toolsForGrantToggles(canCreate: boolean, canPrompt: boolean): GrantTool[] {
  const picked: GrantTool[] = [];
  if (canPrompt === true) {
    picked.push(TOOL_SESSION_PROMPT);
  }
  if (canCreate === true) {
    picked.push(TOOL_SESSION_CREATE);
  }
  return canonicalTools(picked);
}

/** 按实例找既有授权行（每实例最多一条；没有返回 null）。 */
export function firstGrantForInstance(
  grants: InstanceGrant[],
  instanceId: string
): InstanceGrant | null {
  const list: InstanceGrant[] = Array.isArray(grants) ? grants : [];
  for (let index = 0; index < list.length; index++) {
    const grant: InstanceGrant = list[index];
    if (grant !== null && grant !== undefined && grant.instanceId === instanceId) {
      return grant;
    }
  }
  return null;
}

function validNow(nowMs: number): boolean {
  return typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0;
}

/**
 * 计算一次开关切换要写什么：不写 / upsert / revoke。
 *
 * 规则：
 * - 未配对、实例 id 非法、时间非法 → none（fail-closed，界面本不该出现开关）；
 * - 两枚都关：该实例有当前有效授权 → 按它自己的 grantId revoke（兼容旧 grantId）；
 *   否则 none；
 * - 至少一枚开：若既有授权当前有效且工具集合已经等于目标集合 → none；
 *   否则生成确定性 grantId、grantedAt=now、无吊销/到期字段的新授权（覆盖同实例旧行）。
 */
export function planGrantToggle(
  existing: InstanceGrant | null,
  instance: DsInstance | null,
  canCreate: boolean,
  canPrompt: boolean,
  nowMs: number
): GrantTogglePlan {
  const none: GrantTogglePlan = { writeKind: 'none', grant: null, grantId: '' };
  if (instance === null || instance === undefined || !isPairedInstance(instance)) {
    return none;
  }
  if (typeof instance.id !== 'string' || !INSTANCE_ID_PATTERN.test(instance.id)) {
    return none;
  }
  if (!validNow(nowMs)) {
    return none;
  }
  const tools: GrantTool[] = toolsForGrantToggles(canCreate, canPrompt);
  const row: InstanceGrant | null =
    existing !== null && existing !== undefined && existing.instanceId === instance.id ? existing : null;
  const active: boolean = row !== null && grantActive(row, nowMs);
  if (tools.length === 0) {
    if (active && row !== null && typeof row.grantId === 'string' && row.grantId.length > 0) {
      return { writeKind: 'revoke', grant: null, grantId: row.grantId };
    }
    return none;
  }
  if (active && row !== null) {
    const current: GrantTool[] = canonicalTools(row.tools);
    if (current.length === tools.length) {
      let same: boolean = true;
      for (let index = 0; index < tools.length; index++) {
        if (current[index] !== tools[index]) {
          same = false;
          break;
        }
      }
      if (same) {
        return none;
      }
    }
  }
  const grantId: string = grantIdForInstance(instance.id);
  if (grantId.length === 0) {
    return none;
  }
  const grant: InstanceGrant = {
    grantId: grantId,
    instanceId: instance.id,
    principal: 'dots',
    tools: tools,
    grantedAt: Math.trunc(nowMs)
  };
  return { writeKind: 'upsert', grant: grant, grantId: grantId };
}

/** 编辑改地址换 id 时是否要撤销旧 id 的授权：旧 id 合法且新旧不同。 */
export function shouldRevokeOnRekey(oldId: string, newId: string): boolean {
  if (typeof oldId !== 'string' || typeof newId !== 'string') {
    return false;
  }
  if (oldId === newId) {
    return false;
  }
  return INSTANCE_ID_PATTERN.test(oldId);
}

/** typed 授权问题码 → 既有固定中文原因（ok → 空串）；页面只渲染这一句。 */
export function grantProblemReason(problem: GrantProblem): string {
  return problemText(problem);
}
