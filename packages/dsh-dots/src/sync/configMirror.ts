/**
 * b75 / mod-plugin-config-mirror：PC 侧非敏感配置镜像 `config/nonsecret.json`。
 *
 * 数据流（单向）：PC 周期读本机 profile 的 `cordis.patch.yml`，只提取
 * `agent-default-model` 的 `config.provider` / `config.model` 与匹配 provider 块里可安全
 * 确定的 `baseURL`，写成严格 canonical JSON；平板应用在用户主动操作时手动读取。
 * 应用侧不写这个文件，插件不读应用侧任何配置。
 *
 * 安全边界：
 *  - 本模块只打开 `<profileDir>/cordis.patch.yml`，不读凭据文件、不读环境变量里的密钥值；
 *  - 只输出 providerId / model / baseURL 三个字段，绝无 headers / apiKeyEnv / 密钥 / 插件 /
 *    MCP / cordis 行 / 路径；输入里的这些字段即使存在也从不进入输出；
 *  - 字段非法一律归 null（不静默映射到应用侧 id）；文件/行缺失、不可读、畸形 → skip，
 *    周期保留既有镜像文件、不抛错、不把原始内容写日志。
 *
 * 变更检测：`updatedAt` 只在 providerId / model / baseURL 实际变化，或既有文件不是严格
 * schema 时更新；同字段不重写，避免每 5 分钟制造仅时间戳变化的提交。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isEmbeddedHost } from '../chats/peerExport.js'
import { parseYamlSubset } from '../engine/collect.js'
import { parsePatch } from '../engine/patch.js'

/** 仓库内唯一允许的镜像路径（字面量，不做归一化/后缀/前缀匹配）。 */
export const CONFIG_MIRROR_PATH = 'config/nonsecret.json'
export const CONFIG_MIRROR_SCHEMA_VERSION = 1
export const CONFIG_MIRROR_SOURCE = 'pc-dsh'
export const CONFIG_MIRROR_MAX_BYTES = 1024

/** canonical 键序：写入与校验共用这一份顺序。 */
export const CONFIG_MIRROR_KEYS = Object.freeze([
  'schemaVersion', 'source', 'updatedAt', 'providerId', 'model', 'baseURL',
] as const)

export const CONFIG_MIRROR_PROVIDER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/
export const CONFIG_MIRROR_MODEL_RE = /^[\x21-\x7E]{1,128}$/
const BASE_URL_MAX = 512
const ISO_8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/

export interface ConfigMirrorFields {
  providerId: string | null
  model: string | null
  baseURL: string | null
}

export interface ConfigMirrorDocument extends ConfigMirrorFields {
  schemaVersion: 1
  source: 'pc-dsh'
  updatedAt: string
}

export type ConfigMirrorParse =
  | { ok: true; value: ConfigMirrorDocument }
  | { ok: false; reason: string }

/** 字段清洗：当前 PC 路由 id 原样保留（绝不映射到应用侧 id）；不合法即 null。 */
export function sanitizeProviderId(value: unknown): string | null {
  return typeof value === 'string' && CONFIG_MIRROR_PROVIDER_ID_RE.test(value) ? value : null
}

/** 模型 id 清洗：可打印、非空白的 ASCII；不合法即 null。 */
export function sanitizeModel(value: unknown): string | null {
  return typeof value === 'string' && CONFIG_MIRROR_MODEL_RE.test(value) ? value : null
}

/**
 * baseURL 清洗：只接受可安全拼写的 http(s) 基址。
 * 拒绝空白、userinfo（@）、查询（?）、片段（#）、反斜杠、非 http(s)、超长与解析失败；
 * 任一条件不满足都返回 null（不猜测、不截断、不改写）。
 */
export function sanitizeBaseURL(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > BASE_URL_MAX) return null
  if (/[\s?#@\\]/.test(trimmed)) return null
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username !== '' || url.password !== '') return null
    if (url.search !== '' || url.hash !== '') return null
    if (url.hostname === '') return null
  } catch {
    return null
  }
  return trimmed
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 归一化三个字段（未知输入一律降为 null），供变更检测与写入共用。 */
export function normalizeConfigMirrorFields(value: unknown): ConfigMirrorFields {
  const record = isPlainObject(value) ? value : {}
  return {
    providerId: sanitizeProviderId(record.providerId),
    model: sanitizeModel(record.model),
    baseURL: sanitizeBaseURL(record.baseURL),
  }
}

/** 三个可变字段是否相同（忽略 updatedAt）；两边都先经同一套清洗。 */
export function sameConfigMirrorFields(left: unknown, right: unknown): boolean {
  const a = normalizeConfigMirrorFields(left)
  const b = normalizeConfigMirrorFields(right)
  return a.providerId === b.providerId && a.model === b.model && a.baseURL === b.baseURL
}

/** 唯一 canonical 写出器：固定键序、单行紧凑 JSON + 恰好一个结尾 LF。 */
export function buildConfigMirrorText(fields: ConfigMirrorFields, updatedAt: string): string {
  const normalized = normalizeConfigMirrorFields(fields)
  const doc: ConfigMirrorDocument = {
    schemaVersion: CONFIG_MIRROR_SCHEMA_VERSION,
    source: CONFIG_MIRROR_SOURCE,
    updatedAt,
    providerId: normalized.providerId,
    model: normalized.model,
    baseURL: normalized.baseURL,
  }
  return `${JSON.stringify(doc)}\n`
}

function isValidUpdatedAt(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_8601_RE.test(value)) return false
  return Number.isFinite(Date.parse(value))
}

/**
 * 严格校验（fail-closed）：UTF-8 字节 ≤1024、恰好一个结尾 LF、无 CR、严格 JSON 对象、
 * 键集合与 canonical 键序完全一致、无额外键（因而也无 headers/密钥类字段）、各字段类型与
 * 模式合法、且字节必须与 canonical 写出器逐字节一致。全部通过才返回 `{ ok: true }`。
 */
export function parseConfigMirrorText(text: unknown): ConfigMirrorParse {
  if (typeof text !== 'string') return { ok: false, reason: 'not-string' }
  if (Buffer.byteLength(text, 'utf8') > CONFIG_MIRROR_MAX_BYTES) return { ok: false, reason: 'oversize' }
  if (Buffer.from(text, 'utf8').toString('utf8') !== text) return { ok: false, reason: 'utf8' }
  if (!text.endsWith('\n') || text.includes('\r')) return { ok: false, reason: 'line-endings' }
  if (text.slice(0, -1).includes('\n')) return { ok: false, reason: 'line-endings' }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'parse' }
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: 'shape' }
  const keys = Object.keys(parsed)
  if (keys.length !== CONFIG_MIRROR_KEYS.length ||
      keys.some((key, index) => key !== CONFIG_MIRROR_KEYS[index])) {
    return { ok: false, reason: 'keys' }
  }
  if (parsed.schemaVersion !== CONFIG_MIRROR_SCHEMA_VERSION) return { ok: false, reason: 'schemaVersion' }
  if (parsed.source !== CONFIG_MIRROR_SOURCE) return { ok: false, reason: 'source' }
  if (!isValidUpdatedAt(parsed.updatedAt)) return { ok: false, reason: 'updatedAt' }
  const providerId = parsed.providerId === null ? null : sanitizeProviderId(parsed.providerId)
  if (parsed.providerId !== null && providerId !== parsed.providerId) {
    return { ok: false, reason: 'providerId' }
  }
  const model = parsed.model === null ? null : sanitizeModel(parsed.model)
  if (parsed.model !== null && model !== parsed.model) {
    return { ok: false, reason: 'model' }
  }
  const baseURL = parsed.baseURL === null ? null : sanitizeBaseURL(parsed.baseURL)
  if (parsed.baseURL !== null && baseURL !== parsed.baseURL) {
    return { ok: false, reason: 'baseURL' }
  }
  if (text !== `${JSON.stringify(parsed)}\n`) return { ok: false, reason: 'canonical' }
  return {
    ok: true,
    value: {
      schemaVersion: CONFIG_MIRROR_SCHEMA_VERSION,
      source: CONFIG_MIRROR_SOURCE,
      updatedAt: parsed.updatedAt,
      providerId,
      model,
      baseURL,
    },
  }
}

export function isValidConfigMirrorText(text: unknown): boolean {
  return parseConfigMirrorText(text).ok
}

/* -------------------------------------------------------------------------- */
/* profile patch 只读提取                                                       */
/* -------------------------------------------------------------------------- */

export type ConfigMirrorExtraction =
  | { status: 'ok'; fields: ConfigMirrorFields }
  | { status: 'skip'; reason: string }

interface PatchEntryLike {
  kind: string
  id: string | null
  raw: string
}

/** 把单个 entry 的 raw 解析成对象；解析失败返回 null（调用方跳过/降级为 null 字段）。 */
function entryNodeOf(entry: PatchEntryLike): Record<string, unknown> | null {
  try {
    const parsed: unknown = parseYamlSubset(entry.raw)
    const node: unknown = Array.isArray(parsed) ? parsed[0] : parsed
    return isPlainObject(node) ? node : null
  } catch {
    return null
  }
}

interface BaseUrlCandidate {
  present: boolean
  value: unknown
}

/** 只认 baseURL / baseUrl 两个键；值原样带给清洗器。 */
function baseUrlOfConfig(config: unknown): BaseUrlCandidate {
  if (!isPlainObject(config)) return { present: false, value: undefined }
  if (Object.prototype.hasOwnProperty.call(config, 'baseURL')) {
    return { present: true, value: config.baseURL }
  }
  if (Object.prototype.hasOwnProperty.call(config, 'baseUrl')) {
    return { present: true, value: config.baseUrl }
  }
  return { present: false, value: undefined }
}

/**
 * 找与当前 provider 路由匹配的 provider 块：只做**字面匹配**，不做任何 id 映射。
 * 依次看 `llm-pi-ai` 的 `config.providers[providerId]`、`id === providerId` 的插件块、
 * `name === providerId` 的插件块；第一个声明了 baseURL/baseUrl 的候选决定结果（合法则原样、
 * 非法则 null）。任何块里其它字段（headers/apiKeyEnv/…) 都不读取。
 */
function providerBaseURLOf(entries: readonly PatchEntryLike[], providerId: string): string | null {
  for (const entry of entries) {
    if (entry.kind !== 'config') continue
    const node = entryNodeOf(entry)
    if (node === null) continue
    if (entry.id === 'llm-pi-ai' || node.name === '@deepseek-ai/dsh-llm-pi-ai') {
      const config = node.config
      if (isPlainObject(config) && isPlainObject(config.providers)) {
        const provider = config.providers[providerId]
        if (isPlainObject(provider)) {
          const candidate = baseUrlOfConfig(provider)
          if (candidate.present) return sanitizeBaseURL(candidate.value)
        }
      }
    }
    if (entry.id === providerId || node.name === providerId) {
      const candidate = baseUrlOfConfig(node.config)
      if (candidate.present) return sanitizeBaseURL(candidate.value)
    }
  }
  return null
}

/**
 * 从 profile patch 文本提取镜像字段（纯函数）。
 *  - 文本为空 / 没有 `agent-default-model` 行 / 该行解析不出对象或 config 是畸形标量 → skip；
 *  - 行存在且 config 可读但缺 provider/model → status ok + 对应字段 null（app 侧 typed 拒绝）；
 *  - 字段字符非法 → 对应 null；baseURL 不合法/不匹配 → null。
 */
export function extractConfigMirrorFromPatch(patchText: unknown): ConfigMirrorExtraction {
  if (typeof patchText !== 'string' || patchText.trim() === '') {
    return { status: 'skip', reason: 'missing-profile-patch' }
  }
  let doc: { entries: PatchEntryLike[] }
  try {
    doc = parsePatch(patchText) as unknown as { entries: PatchEntryLike[] }
  } catch {
    return { status: 'skip', reason: 'malformed-profile' }
  }
  if (!Array.isArray(doc.entries) || doc.entries.length === 0) {
    return { status: 'skip', reason: 'missing-agent-default-model' }
  }
  let defaultEntry: PatchEntryLike | null = null
  for (const entry of doc.entries) {
    if (entry.kind === 'config' && entry.id === 'agent-default-model') defaultEntry = entry
  }
  if (defaultEntry === null) return { status: 'skip', reason: 'missing-agent-default-model' }
  const node = entryNodeOf(defaultEntry)
  if (node === null) return { status: 'skip', reason: 'malformed-agent-default-model' }
  const rawConfig = node.config
  if (rawConfig !== undefined && rawConfig !== null && !isPlainObject(rawConfig)) {
    return { status: 'skip', reason: 'malformed-agent-default-model' }
  }
  const config: Record<string, unknown> = isPlainObject(rawConfig) ? rawConfig : {}
  const providerId = sanitizeProviderId(config.provider)
  const model = sanitizeModel(config.model)
  const baseURL = providerId === null ? null : providerBaseURLOf(doc.entries, providerId)
  return { status: 'ok', fields: { providerId, model, baseURL } }
}

export interface ConfigMirrorProfileReadOptions {
  /** 测试注入口：生产只用 readFileSync 读 `<profileDir>/cordis.patch.yml`。 */
  readFile?: (file: string) => string
}

/** 只读 `<profileDir>/cordis.patch.yml`；缺失/不可读返回 skip（绝不读其它文件）。 */
export function readConfigMirrorFromProfile(
  profileDir: string,
  options: ConfigMirrorProfileReadOptions = {},
): ConfigMirrorExtraction {
  const file = path.join(profileDir, 'cordis.patch.yml')
  const readFile = options.readFile ?? ((target: string): string => readFileSync(target, 'utf8'))
  let text: string
  try {
    text = readFile(file)
  } catch {
    return { status: 'skip', reason: 'unreadable-profile' }
  }
  if (typeof text !== 'string') return { status: 'skip', reason: 'unreadable-profile' }
  try {
    return extractConfigMirrorFromPatch(text)
  } catch {
    return { status: 'skip', reason: 'malformed-profile' }
  }
}

/* -------------------------------------------------------------------------- */
/* 周期阶段端口                                                                 */
/* -------------------------------------------------------------------------- */

export type ConfigMirrorPhaseResult =
  | { status: 'skip'; reason?: string }
  | { status: 'ok'; fields: ConfigMirrorFields }

/**
 * 周期阶段端口：只读提取，**不写仓库、不提交**；写入与提交由周期在唯一 commit 路径完成。
 * 端口约定永不抛；提取失败一律收敛成 `{ status: 'skip' }`。
 */
export interface ConfigMirrorPhasePort {
  run(): Promise<ConfigMirrorPhaseResult>
}

export interface ConfigMirrorPhaseOptions {
  /** PC profile 目录（由 `resolveProfileDir` 解析：显式注入 → DSH_PROFILE_DIR → 默认 web）。 */
  profileDir: string
  /** 测试注入的环境；缺省 process.env。 */
  env?: Record<string, string | undefined>
  /** 测试注入口：读 profile patch；生产缺省 readFileSync。 */
  readFile?: (file: string) => string
}

/**
 * 唯一阶段工厂。内嵌宿主（DSH_OHOS_APP_REPO_DIR 非空）下 `run()` 直接 skip：不读 profile、
 * 不产生任何写入——与 index.ts 的 `if (!embedded)` 挂载门禁构成双保险。PC 上每次周期只读
 * 一次 profile patch。
 */
export function createConfigMirrorPhase(options: ConfigMirrorPhaseOptions): ConfigMirrorPhasePort {
  return {
    async run(): Promise<ConfigMirrorPhaseResult> {
      try {
        const env = options.env ?? process.env
        if (isEmbeddedHost(env)) return { status: 'skip', reason: 'embedded-host' }
        return readConfigMirrorFromProfile(
          options.profileDir,
          options.readFile === undefined ? {} : { readFile: options.readFile },
        )
      } catch {
        return { status: 'skip', reason: 'phase-failed' }
      }
    },
  }
}
