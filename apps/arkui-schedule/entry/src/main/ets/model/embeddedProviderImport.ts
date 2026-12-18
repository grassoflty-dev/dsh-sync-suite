/**
 * b75 手动配置带入/应用的纯决策模型（零 SDK import，Node 可直接跑）。
 *
 * 覆盖两条**显式用户动作**（都不自动执行、不带定时器、不读写仓库）：
 *
 * 1. **B：从「AI 汇总」重新带入**（`mod-app-model-refresh-b75`）
 *    - 输入是已保存 AI 汇总的四个字段（`settingsStore.load` 的归一值），不是未保存的表单；
 *    - 复用 `mapAiSourceToEmbeddedDraft` + `validateEmbeddedProvider`（唯一预设表 `AI_PROVIDERS`）；
 *    - 与自动播种不同：**不看 marker / 已配置状态**，settled 之后显式点击仍可覆盖；
 *    - 结果 `ProviderImportDecision` 永远不含密钥值，只返回四字段投影 + 静态中文句。
 *
 * 2. **A：应用电脑非密钥镜像**（`mod-app-pc-mirror-apply-b75`）
 *    - 只读共享仓库工作副本 `config/nonsecret.json`；应用绝不写该路径（上传范围/桥白名单均排除）；
 *    - 严格 schema：恰好六个键、`schemaVersion===1`、`source==='pc-dsh'`、ISO-8601 `updatedAt`
 *      （≤64 字符）、`providerId` null 或 `^[A-Za-z0-9._-]{1,64}$`、`model` null 或可打印非空白
 *      ASCII ≤128、`baseURL` null 或 `^https?://[^\s@?#]+$`（协议大小写不敏感，与 PC 写者一致）≤512；文本 UTF-8 ≤1024 字节；
 *      任何 headers/token/凭据/插件/MCP 等其他键一律按「格式不正确」拒绝；
 *    - `providerId` 必须**恰好**是应用支持的五个 id 之一（来自 `AI_PROVIDERS`，不做大小写/PC id 映射）；
 *      不支持时固定拒绝句且不回显不可信 id；
 *    - 本机 API Key 必须已存在；镜像永不携带密钥、也永不替换/覆盖密钥（`replaceKey=false`）；
 *    - 模型/地址/提供方组合复用 `validateEmbeddedProvider`（预设源强制预设地址，custom 需有效地址）；
 *    - 拒绝原因全是静态中文句，不含文件原文、路径、异常文本或密钥。
 */

import { AI_PROVIDERS } from './aiProvider';
import {
  normalizeProviderKey,
  validateEmbeddedProvider
} from './embeddedProvider';
import type {
  EmbeddedProviderDraft,
  EmbeddedProviderProjection
} from './embeddedProvider';
import { mapAiSourceToEmbeddedDraft } from './embeddedProviderSeed';
import type { AiSeedSource } from './embeddedProviderSeed';

// ---------------------------------------------------------------- 常量与文案

/** 电脑镜像在共享仓库里的相对路径（PC 插件唯一写者；应用只读）。 */
export const PC_MIRROR_REPO_PATH: string = 'config/nonsecret.json';
/** 镜像文件允许的最大 UTF-8 字节数。 */
export const PC_MIRROR_MAX_BYTES: number = 1024;
/** 镜像 schema 版本。 */
export const PC_MIRROR_SCHEMA_VERSION: number = 1;
/** 镜像来源标识。 */
export const PC_MIRROR_SOURCE: string = 'pc-dsh';
/** 镜像顶层键的精确集合（多一个/少一个都拒绝）。 */
export const PC_MIRROR_KEYS: string[] = [
  'schemaVersion',
  'source',
  'updatedAt',
  'providerId',
  'model',
  'baseURL'
];

/** B 控件文案。 */
export const AI_REIMPORT_BUTTON_TEXT: string = '从「AI 汇总」重新带入';
/** A 控件文案。 */
export const PC_MIRROR_BUTTON_TEXT: string = '从电脑同步模型配置';

/** B 成功句（逐字）。 */
export const AI_REIMPORT_SUCCESS_MESSAGE: string =
  '已从「AI 汇总」重新带入本机 DSH 模型；退出应用并重新打开后生效。';
/** B 配置无效/不完整/缺密钥的拒绝句。 */
export const AI_REIMPORT_INVALID_MESSAGE: string =
  '未带入：AI 汇总配置不完整或不支持，请先在「AI 汇总」填写并保存。';
/** B 读取已保存 AI 汇总失败。 */
export const AI_REIMPORT_READ_FAILED_MESSAGE: string =
  '读取「AI 汇总」配置失败，未带入；请稍后重试。';
/** B 写入（含回滚）失败。 */
export const AI_REIMPORT_WRITE_FAILED_MESSAGE: string =
  '写入本机 DSH 模型配置失败，未带入；请稍后重试。';

/** A 镜像缺失。 */
export const PC_MIRROR_ABSENT_MESSAGE: string =
  '电脑还没有同步可用的模型配置（需在电脑更新并运行同步插件并同步共享仓库）。';
/** A 镜像格式/schema 不正确（含超 1024 字节）。 */
export const PC_MIRROR_CORRUPT_MESSAGE: string = '电脑同步的模型配置格式不正确，未应用。';
/** A 镜像读取失败（文件存在但读不到）。 */
export const PC_MIRROR_READ_FAILED_MESSAGE: string = '读取电脑同步的模型配置失败，未应用。';
/** A 本机 API Key 尚未保存。 */
export const PC_MIRROR_KEY_REQUIRED_MESSAGE: string =
  '请先在本机 DSH 模型保存 API Key，再应用电脑配置。';
/** A 电脑 provider 不在平板支持范围（不回显不可信 id）。 */
export const PC_MIRROR_PROVIDER_UNSUPPORTED_MESSAGE: string =
  '电脑当前的模型提供方不在平板支持范围内（仅支持 deepseek、opencode-go、codex、openrouter、custom），未应用。';
/** A 组合未通过本机 `validateEmbeddedProvider`。 */
export const PC_MIRROR_INVALID_MESSAGE: string = '电脑同步的模型配置未通过本机校验，未应用。';
/** A 写入（含回滚）失败。 */
export const PC_MIRROR_WRITE_FAILED_MESSAGE: string =
  '写入本机 DSH 模型配置失败，未应用；请稍后重试。';

/** B 页面帮助文案（首次自动一次 + 手动带入需先保存 + 测试句语义 + 重启生效）。 */
export const AI_REIMPORT_HELP_TEXT: string =
  '从「AI 汇总」自动带入本机 DSH 模型仅在首次未配置时执行一次；之后修改「AI 汇总」不会自动同步，' +
  '需先在「AI 汇总」填写并保存，再点『从「AI 汇总」重新带入』。' +
  '「AI 汇总」的「测试」只检查该处表单/存储，不代表本机 DSH 宿主已使用该配置；退出应用并重新打开后生效。';
/** A 页面帮助文案（只读非密钥配置 + 需本机密钥 + 需电脑插件同步 + 重启生效）。 */
export const PC_MIRROR_HELP_TEXT: string =
  '『从电脑同步模型配置』只读取共享仓库 config/nonsecret.json 中的非密钥配置（提供方、模型、接口地址），' +
  '不会读取或写入 API Key；本机 DSH 模型需已保存 API Key，电脑需已更新并运行同步插件并同步共享仓库。' +
  '退出应用并重新打开后生效，API Key 始终只存本机。';

/** 镜像快照状态（服务层读盘后交给纯决策）。 */
export const PC_MIRROR_STATUS_ABSENT: string = 'absent';
export const PC_MIRROR_STATUS_TEXT: string = 'text';
export const PC_MIRROR_STATUS_TOO_LARGE: string = 'too-large';
export const PC_MIRROR_STATUS_READ_FAILED: string = 'read-failed';

// ---------------------------------------------------------------- 结果类型

/** 手动带入/应用决策：`text` 是可直接展示的静态中文句；`projection` 无密钥。 */
export interface ProviderImportDecision {
  ok: boolean;
  text: string;
  projection: EmbeddedProviderProjection;
  /** 是否把 AI 汇总的密钥写进专用偏好（B=true；A 恒 false，保持本机密钥不变）。 */
  replaceKey: boolean;
}

/** 电脑镜像解析结果。 */
export interface PcMirrorConfig {
  providerId: string | null;
  model: string | null;
  baseURL: string | null;
}

/** 镜像 schema 校验结果（失败时 `config` 为 null）。 */
export interface PcMirrorCheck {
  ok: boolean;
  config: PcMirrorConfig | null;
}

/** 服务层读取镜像文件后的快照（status 取 `PC_MIRROR_STATUS_*`）。 */
export interface PcMirrorSnapshot {
  status: string;
  text: string;
}

function emptyProjection(): EmbeddedProviderProjection {
  return { providerId: '', model: '', baseURL: '', label: '' };
}

function refuse(text: string): ProviderImportDecision {
  const decision: ProviderImportDecision = {
    ok: false,
    text: text,
    projection: emptyProjection(),
    replaceKey: false
  };
  return decision;
}

function accept(
  projection: EmbeddedProviderProjection,
  text: string,
  replaceKey: boolean
): ProviderImportDecision {
  const decision: ProviderImportDecision = {
    ok: true,
    text: text,
    projection: projection,
    replaceKey: replaceKey
  };
  return decision;
}

// ---------------------------------------------------------------- B：已保存 AI 汇总 → 本机 DSH 模型

/**
 * B 决策：显式点击才调用；输入为已保存 AI 汇总的四字段（`null` = 读取失败）。
 *
 * - 读取失败 → 固定读失败句；
 * - 密钥缺失/含换行、provider/model/baseURL 未过统一校验 → 固定「不完整或不支持」句；
 * - 成功 → `replaceKey=true`（覆盖密钥）+ 四字段投影；不检查 marker/已配置状态（settled 后仍可覆盖）。
 */
export function decideAiReimport(
  source: AiSeedSource | null | undefined
): ProviderImportDecision {
  if (source === null || source === undefined) {
    return refuse(AI_REIMPORT_READ_FAILED_MESSAGE);
  }
  const rawKey: string = typeof source.apiKey === 'string' ? source.apiKey : '';
  if (normalizeProviderKey(rawKey) === '') {
    return refuse(AI_REIMPORT_INVALID_MESSAGE);
  }
  const draft: EmbeddedProviderDraft = mapAiSourceToEmbeddedDraft(source);
  const check = validateEmbeddedProvider(draft);
  if (!check.ok) {
    return refuse(AI_REIMPORT_INVALID_MESSAGE);
  }
  return accept(check.projection, AI_REIMPORT_SUCCESS_MESSAGE, true);
}

// ---------------------------------------------------------------- A：电脑非密钥镜像 → 本机 DSH 模型

/** 纯函数：UTF-8 字节数（不依赖 TextEncoder / Buffer；与 ArkTS 严格模式兼容）。 */
function utf8ByteLength(text: string): number {
  const value: string = typeof text === 'string' ? text : '';
  let bytes: number = 0;
  for (let i = 0; i < value.length; i++) {
    const code: number = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const low: number = value.charCodeAt(i + 1);
      bytes += low >= 0xdc00 && low <= 0xdfff ? 4 : 3;
      if (low >= 0xdc00 && low <= 0xdfff) {
        i += 1;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** ISO-8601 时间戳：日期+时间+时区偏移/ Z，长度 ≤64 且 Date.parse 可解析。 */
function isIsoTimestamp(value: string): boolean {
  if (typeof value !== 'string' || value.length < 20 || value.length > 64) {
    return false;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function hasExactMirrorKeys(doc: Record<string, unknown>): boolean {
  const keys: string[] = Object.keys(doc);
  if (keys.length !== PC_MIRROR_KEYS.length) {
    return false;
  }
  for (const key of PC_MIRROR_KEYS) {
    if (keys.indexOf(key) < 0) {
      return false;
    }
  }
  return true;
}

/**
 * 严格解析电脑镜像文本（不含密钥；任何额外键/坏形状一律失败）。
 * 不读盘、不碰偏好；输入是文本本身。
 */
export function parsePcMirror(rawText: string): PcMirrorCheck {
  const text: string = typeof rawText === 'string' ? rawText : '';
  if (utf8ByteLength(text) > PC_MIRROR_MAX_BYTES) {
    return { ok: false, config: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, config: null };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, config: null };
  }
  const doc: Record<string, unknown> = parsed as Record<string, unknown>;
  if (!hasExactMirrorKeys(doc)) {
    return { ok: false, config: null };
  }
  if (doc.schemaVersion !== PC_MIRROR_SCHEMA_VERSION) {
    return { ok: false, config: null };
  }
  if (doc.source !== PC_MIRROR_SOURCE) {
    return { ok: false, config: null };
  }
  if (typeof doc.updatedAt !== 'string' || !isIsoTimestamp(doc.updatedAt)) {
    return { ok: false, config: null };
  }
  const rawProvider: unknown = doc.providerId;
  if (rawProvider !== null &&
    (typeof rawProvider !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(rawProvider))) {
    return { ok: false, config: null };
  }
  const rawModel: unknown = doc.model;
  if (rawModel !== null &&
    (typeof rawModel !== 'string' || !/^[\x21-\x7E]{1,128}$/.test(rawModel))) {
    return { ok: false, config: null };
  }
  const rawBaseURL: unknown = doc.baseURL;
  if (rawBaseURL !== null &&
    (typeof rawBaseURL !== 'string' || rawBaseURL.length > 512 ||
      !/^https?:\/\/[^\s@?#]+$/i.test(rawBaseURL))) {
    return { ok: false, config: null };
  }
  const config: PcMirrorConfig = {
    providerId: rawProvider === null ? null : rawProvider as string,
    model: rawModel === null ? null : rawModel as string,
    baseURL: rawBaseURL === null ? null : rawBaseURL as string
  };
  return { ok: true, config: config };
}

/** 镜像路径：`<filesDir>/git-repo/config/nonsecret.json`（只读；应用从不写它）。 */
export function pcMirrorPath(filesDir: string): string {
  return `${filesDir}/git-repo/${PC_MIRROR_REPO_PATH}`;
}

/** provider 是否**恰好**是应用支持的五个 id 之一（不做大小写/PC id 映射）。 */
function isSupportedProviderId(raw: string | null): boolean {
  if (raw === null || typeof raw !== 'string') {
    return false;
  }
  for (const preset of AI_PROVIDERS) {
    if (preset.id === raw) {
      return true;
    }
  }
  return false;
}

/** A 成功句：显示已应用的 provider/model，并说明重启生效与密钥仍只存本机。 */
export function pcMirrorSuccessText(projection: EmbeddedProviderProjection): string {
  return `已应用电脑同步的模型配置：${projection.providerId} / ${projection.model}；` +
    '退出应用并重新打开后生效；API Key 仍只存本机。';
}

/**
 * A 决策：先处理缺失/读失败/格式错误，再检查本机密钥 presence、provider 支持范围与本机校验。
 *
 * 成功时 `replaceKey=false`：只应用 providerId/model/baseURL，密钥保持不变。
 * 拒绝消息全是静态句，不含文件原文/不可信 provider id/路径/密钥。
 */
export function decidePcMirrorImport(
  snapshot: PcMirrorSnapshot | null | undefined,
  keyPresent: boolean
): ProviderImportDecision {
  if (snapshot === null || snapshot === undefined) {
    return refuse(PC_MIRROR_CORRUPT_MESSAGE);
  }
  if (snapshot.status === PC_MIRROR_STATUS_ABSENT) {
    return refuse(PC_MIRROR_ABSENT_MESSAGE);
  }
  if (snapshot.status === PC_MIRROR_STATUS_READ_FAILED) {
    return refuse(PC_MIRROR_READ_FAILED_MESSAGE);
  }
  if (snapshot.status === PC_MIRROR_STATUS_TOO_LARGE) {
    return refuse(PC_MIRROR_CORRUPT_MESSAGE);
  }
  const check: PcMirrorCheck = parsePcMirror(snapshot.text);
  if (!check.ok || check.config === null) {
    return refuse(PC_MIRROR_CORRUPT_MESSAGE);
  }
  const config: PcMirrorConfig = check.config;
  if (!keyPresent) {
    return refuse(PC_MIRROR_KEY_REQUIRED_MESSAGE);
  }
  if (!isSupportedProviderId(config.providerId)) {
    return refuse(PC_MIRROR_PROVIDER_UNSUPPORTED_MESSAGE);
  }
  const providerId: string = config.providerId === null ? '' : config.providerId;
  const draft: EmbeddedProviderDraft = {
    providerId: providerId,
    model: config.model === null ? '' : config.model,
    baseURL: config.baseURL === null ? '' : config.baseURL
  };
  const validated = validateEmbeddedProvider(draft);
  if (!validated.ok) {
    return refuse(PC_MIRROR_INVALID_MESSAGE);
  }
  return accept(validated.projection, pcMirrorSuccessText(validated.projection), false);
}
