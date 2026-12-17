/**
 * 「AI 汇总」→ 本机 DSH 模型：一次性播种的纯决策模型（b70，零 SDK import，Node 可直接跑）。
 *
 * 设计原文：`.tmp/b70/PART1-AI-CONFIG-SEED.md`。边界：
 * - **只做纯决策**：marker 状态、身份映射、种子决策（seed / settle / noop）、披露文案；
 *   不读盘、不读偏好、不碰 env、不引 SDK、不访问 `settingsStore`。
 * - **不搬运密钥值**：`AiSeedSource.apiKey` 只用于「是否完整/有效」的判定；
 *   决策结果 `AiSeedDecision` 只有四字段投影（providerId / model / baseURL / label），**不含密钥**。
 *   真正把密钥写进专用偏好的是 harmony 配置服务（`applySeed`），键值只在那里过内存。
 * - **身份映射**：`aiProviderId/aiModel/aiBaseURL/aiKey` → `providerId/model/baseURL/apiKey`，
 *   校验复用 `embeddedProvider.validateEmbeddedProvider`（内部使用唯一预设表 `AI_PROVIDERS`），
 *   本文件不另建 provider 表、不写任何预设地址。
 *
 * marker（`ohos_app_provider` 的 `aiSeed` 键）：
 * - `''`      从未评估（允许自动播种）；
 * - `'seeded'` 当前 DSH 配置来自「AI 汇总」（设置页显示来源披露行）；
 * - `'settled'` 不再自动播种（手工保存 / 清除密钥 / 已有 DSH 配置或密钥时写入）。
 * 非空 marker 永远阻止自动播种；AI 汇总之后的修改不会自动同步（一次性复制）。
 */
import {
  isProviderConfigured,
  normalizeProviderKey,
  validateEmbeddedProvider
} from './embeddedProvider';
import type {
  EmbeddedProviderCheck,
  EmbeddedProviderDraft,
  EmbeddedProviderProjection
} from './embeddedProvider';

/** 专用偏好 `ohos_app_provider` 里保存播种状态的键（不含任何密钥）。 */
export const AI_SEED_MARKER_KEY: string = 'aiSeed';
/** marker 取值：从未评估（默认）。 */
export const AI_SEED_MARKER_NONE: string = '';
/** marker 取值：当前 DSH 配置来自「AI 汇总」。 */
export const AI_SEED_MARKER_SEEDED: string = 'seeded';
/** marker 取值：已结清，不再自动播种。 */
export const AI_SEED_MARKER_SETTLED: string = 'settled';

/** 决策动作。 */
export const AI_SEED_ACTION_NOOP: string = 'noop';
export const AI_SEED_ACTION_SEED: string = 'seed';
export const AI_SEED_ACTION_SETTLE: string = 'settle';

/** 决策原因（typed，不含密钥/用户输入）。 */
export const AI_SEED_REASON_READY: string = 'ready';
export const AI_SEED_REASON_MARKER_PRESENT: string = 'marker-present';
export const AI_SEED_REASON_DSH_MANAGED: string = 'dsh-managed';
export const AI_SEED_REASON_SOURCE_UNAVAILABLE: string = 'source-unavailable';
export const AI_SEED_REASON_SOURCE_KEY: string = 'source-key-invalid';
export const AI_SEED_REASON_SOURCE_CONFIG: string = 'source-config-invalid';
export const AI_SEED_REASON_ERROR: string = 'error';

/** 服务层结果状态。 */
export const AI_SEED_STATUS_SEEDED: string = 'seeded';
export const AI_SEED_STATUS_SETTLED: string = 'settled';
export const AI_SEED_STATUS_NOOP: string = 'noop';
export const AI_SEED_STATUS_FAILED: string = 'failed';

/** 来源披露句（marker 为 `seeded` 时逐字显示）。 */
export const AI_SEED_DISCLOSURE_TEXT: string =
  '当前模型与 API Key 首次从「AI 汇总」复制，仅在本机使用、未上传；清除后不会自动再次复制。';

/** AI 汇总里与播种相关的四个字段（来自 `schedule_settings` 的归一后值）。 */
export interface AiSeedSource {
  providerId: string;
  model: string;
  baseURL: string;
  apiKey: string;
}

/** 本机 DSH 模型的当前状态（与 `EmbeddedProviderConfigView` 同形，不含密钥值）。 */
export interface AiSeedDshState {
  providerId: string;
  model: string;
  baseURL: string;
  keyPresent: boolean;
}

/** 决策输入：marker + DSH 状态 + AI 源（读取失败时为 null）。 */
export interface AiSeedDecisionInput {
  marker: string;
  dsh: AiSeedDshState;
  source: AiSeedSource | null;
}

/** 决策结果（`projection` 只在 seed 时非空；永远不含密钥）。 */
export interface AiSeedDecision {
  action: string;
  marker: string;
  reason: string;
  projection: EmbeddedProviderProjection;
}

/** 服务层结果（只带 status/reason，不含密钥/异常原文）。 */
export interface AiSeedOutcome {
  status: string;
  reason: string;
}

function emptyProjection(): EmbeddedProviderProjection {
  return { providerId: '', model: '', baseURL: '', label: '' };
}

function emptyDecision(reason: string): AiSeedDecision {
  const decision: AiSeedDecision = {
    action: AI_SEED_ACTION_NOOP,
    marker: AI_SEED_MARKER_NONE,
    reason: reason,
    projection: emptyProjection()
  };
  return decision;
}

/** 取 marker 的规范值（去首尾空白；类型不对当空串）。 */
function markerOf(input: AiSeedDecisionInput | null | undefined): string {
  if (input === null || input === undefined) {
    return '';
  }
  return typeof input.marker === 'string' ? input.marker.trim() : '';
}

function dshOf(input: AiSeedDecisionInput | null | undefined): AiSeedDshState {
  if (input === null || input === undefined || input.dsh === null || input.dsh === undefined) {
    const empty: AiSeedDshState = { providerId: '', model: '', baseURL: '', keyPresent: false };
    return empty;
  }
  const raw: AiSeedDshState = input.dsh;
  const state: AiSeedDshState = {
    providerId: typeof raw.providerId === 'string' ? raw.providerId : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    baseURL: typeof raw.baseURL === 'string' ? raw.baseURL : '',
    keyPresent: raw.keyPresent === true
  };
  return state;
}

function sourceOf(input: AiSeedDecisionInput | null | undefined): AiSeedSource | null {
  if (input === null || input === undefined || input.source === null || input.source === undefined) {
    return null;
  }
  return input.source;
}

/**
 * 身份映射：AI 汇总的四个字段 → 本机 DSH 的草稿（字段名不同、值原样保留）。
 *
 * 只做形状转换与字符串兜底，不做校验/归一回退：校验交给 `validateEmbeddedProvider`。
 */
export function mapAiSourceToEmbeddedDraft(source: AiSeedSource): EmbeddedProviderDraft {
  const draft: EmbeddedProviderDraft = {
    providerId: typeof source.providerId === 'string' ? source.providerId : '',
    model: typeof source.model === 'string' ? source.model : '',
    baseURL: typeof source.baseURL === 'string' ? source.baseURL : ''
  };
  return draft;
}

/**
 * 纯决策状态机（不抛异常；类型不对/缺字段按「无」处理）。
 *
 * 1. marker 非空 → noop（不写 marker、不改任何值）。
 * 2. DSH 已配置（校验通过 + 有密钥）或已有保存的密钥 → settle（写 `settled`，绝不覆盖）。
 * 3. AI 源读取失败（null）→ noop、不写 marker（下次触发可重试）。
 * 4. AI 源不完整/无效（空/空白/换行密钥、未知 provider、空白模型、非法自定义地址）→ noop、不写 marker。
 * 5. 其余（DSH 未配置且无密钥 + AI 源有效）→ seed：返回四字段投影与 marker `seeded`；
 *    密钥值由调用方另行交给配置服务写入，本结果不携带。
 */
export function decideProviderSeed(
  input: AiSeedDecisionInput | null | undefined
): AiSeedDecision {
  const marker: string = markerOf(input);
  if (marker !== '') {
    return emptyDecision(AI_SEED_REASON_MARKER_PRESENT);
  }
  const dsh: AiSeedDshState = dshOf(input);
  const dshCheck: EmbeddedProviderCheck = validateEmbeddedProvider({
    providerId: dsh.providerId,
    model: dsh.model,
    baseURL: dsh.baseURL
  });
  if (isProviderConfigured(dshCheck, dsh.keyPresent) || dsh.keyPresent) {
    const settle: AiSeedDecision = {
      action: AI_SEED_ACTION_SETTLE,
      marker: AI_SEED_MARKER_SETTLED,
      reason: AI_SEED_REASON_DSH_MANAGED,
      projection: emptyProjection()
    };
    return settle;
  }
  const source: AiSeedSource | null = sourceOf(input);
  if (source === null) {
    return emptyDecision(AI_SEED_REASON_SOURCE_UNAVAILABLE);
  }
  const rawKey: string = typeof source.apiKey === 'string' ? source.apiKey : '';
  if (normalizeProviderKey(rawKey) === '') {
    return emptyDecision(AI_SEED_REASON_SOURCE_KEY);
  }
  const check: EmbeddedProviderCheck = validateEmbeddedProvider(
    mapAiSourceToEmbeddedDraft(source)
  );
  if (!check.ok) {
    return emptyDecision(AI_SEED_REASON_SOURCE_CONFIG);
  }
  const seed: AiSeedDecision = {
    action: AI_SEED_ACTION_SEED,
    marker: AI_SEED_MARKER_SEEDED,
    reason: AI_SEED_REASON_READY,
    projection: check.projection
  };
  return seed;
}

/** 手工保存成功后的 marker：`settled`（不再自动播种；披露行消失）。 */
export function seedMarkerForManualSave(): string {
  return AI_SEED_MARKER_SETTLED;
}

/** 清除已保存密钥后的 marker：`settled`（清除后不会自动再次复制）。 */
export function seedMarkerForClearKey(): string {
  return AI_SEED_MARKER_SETTLED;
}

/** 该 marker 是否显示来源披露行（只认 `seeded`；去首尾空白）。 */
export function isSeedDisclosureVisible(marker: string): boolean {
  const text: string = typeof marker === 'string' ? marker.trim() : '';
  return text === AI_SEED_MARKER_SEEDED;
}

/** 来源披露文案：仅 `seeded` 返回逐字句子，其余返回空串（不渲染）。 */
export function seedDisclosureText(marker: string): string {
  return isSeedDisclosureVisible(marker) ? AI_SEED_DISCLOSURE_TEXT : '';
}

/** 构造服务层结果（只带 status/reason）。 */
export function seedOutcome(status: string, reason: string): AiSeedOutcome {
  const outcome: AiSeedOutcome = {
    status: typeof status === 'string' ? status : AI_SEED_STATUS_FAILED,
    reason: typeof reason === 'string' ? reason : AI_SEED_REASON_ERROR
  };
  return outcome;
}
