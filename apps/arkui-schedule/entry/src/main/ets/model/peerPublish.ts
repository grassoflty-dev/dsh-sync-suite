/**
 * 对端会话发布契约（b68 Stage-2，纯逻辑：不 import @ohos / UI，不碰文件系统，可在 Node 直接跑）。
 *
 * 平板内嵌宿主（`dsh-dots`）把可发布的本地会话投影暂存到
 *   `<filesDir>/dsh-home/peer-export/<sessionId>/{session.jsonl,staged.json}`
 * 平板 App 的同步周期把暂存记录排水进共享仓库的**自己的设备命名空间**：
 *
 *   `<repo>/chat-sessions/<ownerDeviceId>/<sessionId>/{meta.json,session.jsonl}`
 *   - `ownerDeviceId` = App 现有 `GitSyncService.config.deviceId`（`^[a-z0-9][a-z0-9-]{0,31}$`）；
 *   - `sessionId` = DSH header id（`^[A-Za-z0-9._-]{1,200}$`，不是 `.`/`..`，与导出器同一口径）；
 *   - `meta.json` 键序固定、紧凑 JSON + 单个 LF；`ownerHost` 恒为 `tablet-embedded`；
 *   - `staged.json` 恰为最终 meta 去掉 `ownerDeviceId`/`ownerHost`，出现任何 owner/device/lease/
 *     未知键一律 fail-closed；`agentPreset` 只允许 `chat` / `dots`（`standard` 永不发布）。
 *
 * 范围约束（与 `docs/PEER-VISIBILITY-PLAN` §3.2/§4.2/§5）：App 只写
 * `chat-sessions/<ownDeviceId>/…`；绝不改 `chats/**`、`chat-prompts/**`、`chat-declarations/**`、
 * `chat-acks/**`、schedule/timeline 与 DSH 会话存储。同一 sessionId 已在 `chats/<id>` 或别的
 * 设备命名空间存在时拒绝发布（冲突，只报告不发）；本机已存在且字节一致时幂等不重写；
 * 暂存只在本轮记录已进 HEAD 且 push 成功（调用点保证）后才清理。
 *
 * 桥 `git-bridge.js` 里有一份同口径的 JS 实现（桥不能在 ArkTS 侧 import 本文件）；两边的
 * 路径谓词/规范 meta/校验原因码由 `tools/test/peerPublish.test.mjs` 对拍钉死，禁止单边漂移。
 */
import { sha256Hex } from './sha256';

/** 新信封根目录名（与 `docs/PEER-VISIBILITY-PLAN` §3.2 / 插件 `CHAT_SESSIONS_DIR` 同字面量）。 */
export const PEER_SESSIONS_DIR: string = 'chat-sessions';

/** v1 唯一 ownerHost；平板内嵌宿主发布的记录固定盖这个值。 */
export const PEER_OWNER_HOST: string = 'tablet-embedded';

/** 暂存记录文件名（`staged.json`）与最终记录文件名。 */
export const PEER_STAGED_FILE_NAME: string = 'staged.json';
export const PEER_META_FILE_NAME: string = 'meta.json';
export const PEER_SESSION_FILE_NAME: string = 'session.jsonl';

/** 暂存目录名（`<DSH_HOME>/peer-export/`，App 私有，不随 git 提交）。 */
export const PEER_STAGING_DIR_NAME: string = 'peer-export';

/** 单会话投影字节上限（与插件读侧 `MAX_PEER_SESSION_BYTES` 同值；超过按损坏跳过）。 */
export const PEER_MAX_SESSION_BYTES: number = 4 * 1024 * 1024;

/** 设备标识白名单（与 `docs/DATA-CONTRACT-v2.md` / `deviceIdentity.ts` 同口径）。 */
const PEER_DEVICE_ID_RE: RegExp = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** 会话 id 白名单（与插件 `isSafePeerSessionId` 同口径；`.`/`..` 另行拒绝）。 */
const PEER_SESSION_ID_RE: RegExp = /^[A-Za-z0-9._-]{1,200}$/;
/** `sha256` 字段：64 位小写十六进制。 */
const PEER_SHA256_RE: RegExp = /^[0-9a-f]{64}$/;
/** 只允许的两个最终文件名。 */
const PEER_SESSION_FILE_RE: RegExp = /^(meta\.json|session\.jsonl)$/;

/** 可发布 preset（冻结 header 值；`standard` 永不在此表）。 */
export type PeerPreset = 'chat' | 'dots';
export const PEER_PUBLISHABLE_PRESETS: string[] = ['chat', 'dots'];

/** 暂存 `staged.json` 的严格解析结果（无 owner 字段）。 */
export interface PeerStagedRecord {
  schemaVersion: 1;
  sessionId: string;
  agentPreset: PeerPreset;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  sha256: string;
  workspaceName: string;
  redactions: number;
  model?: string;
}

/** 最终 `meta.json`（键序即规范写出顺序）。 */
export interface PeerPublishedMeta {
  schemaVersion: 1;
  sessionId: string;
  ownerDeviceId: string;
  ownerHost: string;
  agentPreset: PeerPreset;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  sha256: string;
  workspaceName: string;
  redactions: number;
  model?: string;
}

/** staged 严格校验失败原因（静态码，不含任何正文/路径/字段值）。 */
export type PeerMetaFailure =
  | 'bad-json'
  | 'not-object'
  | 'extra-key'
  | 'missing-key'
  | 'bad-schema-version'
  | 'bad-session-id'
  | 'bad-session-id-mismatch'
  | 'bad-preset'
  | 'bad-title'
  | 'bad-created-at'
  | 'bad-updated-at'
  | 'bad-message-count'
  | 'bad-sha256'
  | 'bad-workspace-name'
  | 'bad-redactions'
  | 'bad-model';

export type PeerStagedParse =
  | { ok: true; record: PeerStagedRecord }
  | { ok: false; reason: PeerMetaFailure };

/** 转录字节校验失败原因（静态码）。 */
export type PeerSessionFailure = 'empty-transcript' | 'missing-final-lf' | 'hash-mismatch' | 'bad-header';

/** staged 必需键（顺序即规范字段顺序；可选 `model` 追加在末尾）。 */
export const PEER_STAGED_REQUIRED_KEYS: string[] = [
  'schemaVersion',
  'sessionId',
  'agentPreset',
  'title',
  'createdAt',
  'updatedAt',
  'messageCount',
  'sha256',
  'workspaceName',
  'redactions'
];

/** 冲突原因（静态码）：`chats/<id>` 已存在 / 其它设备命名空间已有同 id。 */
export type PeerConflictReason = 'chats-session-exists' | 'other-device-session-exists';

/** 目标目录现状（读侧给 App / 测试用；缺文件为 null）。 */
export interface PeerTargetExisting {
  sessionText: string | null;
  metaText: string | null;
}

/** 幂等写计划：`unchanged` 不写任何文件；`write` 至少写一个（总是先 session 后 meta）。 */
export interface PeerWritePlan {
  action: 'invalid' | 'unchanged' | 'write';
  needsSession: boolean;
  needsMeta: boolean;
  metaText: string;
}

/** 清理判定：只有 pushed + 已提交 HEAD + 字节一致三者同时成立才删暂存。 */
export type PeerCleanupDecision = 'remove-staging' | 'keep-staging';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** 设备标识（小写/数字/连字符，1–32 位，字母数字开头）；非字符串一律 false。 */
export function isSafePeerDeviceId(value: unknown): value is string {
  return typeof value === 'string' && PEER_DEVICE_ID_RE.test(value);
}

/** 会话 id（会直接进路径）：只认合同正则，且不能是 `.` / `..`（与插件同一口径）。 */
export function isSafePeerSessionId(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  if (value.length === 0 || value.length > 200) {
    return false;
  }
  if (value === '.' || value === '..') {
    return false;
  }
  return PEER_SESSION_ID_RE.test(value);
}

/** 是否含写入残留/临时标记（`.tmp-` / `.bak-`，或以 `.tmp` / `.bak` 结尾）。 */
export function hasPeerTempMarker(value: string): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return value.indexOf('.tmp-') >= 0 || value.indexOf('.bak-') >= 0 ||
    value.endsWith('.tmp') || value.endsWith('.bak');
}

/** 可发布会话 id：合同安全 id + 不含临时残留标记（上传/提交白名单用，fail-closed）。 */
export function isPublishablePeerSessionId(value: unknown): value is string {
  return isSafePeerSessionId(value) && !hasPeerTempMarker(value);
}

/**
 * 是否为本机可上传/提交/保护的对端会话文件路径（**原始字面量**判定，不接受别名）：
 * 恰好 `chat-sessions/<ownerDeviceId>/<sessionId>/(meta.json|session.jsonl)`。
 * 拒绝：别的 deviceId、额外/临时文件名、sessionId 临时标记、`..`、反斜杠、绝对路径、
 * DOS 盘符、重复斜杠、其它任何命名空间。`ownerDeviceId` 非法时一律 false。
 */
export function isOwnPeerSessionPath(path: unknown, ownerDeviceId: string): boolean {
  if (!isSafePeerDeviceId(ownerDeviceId)) {
    return false;
  }
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  if (path.indexOf('..') >= 0 || path.indexOf('\\') >= 0 || path.charAt(0) === '/' ||
      /^[A-Za-z]:/.test(path)) {
    return false;
  }
  const parts: string[] = path.split('/');
  if (parts.length !== 4 || parts[0] !== PEER_SESSIONS_DIR) {
    return false;
  }
  if (parts[1] !== ownerDeviceId) {
    return false;
  }
  const sessionId: string = parts[2];
  if (!isPublishablePeerSessionId(sessionId)) {
    return false;
  }
  const fileName: string = parts[3];
  if (!PEER_SESSION_FILE_RE.test(fileName) || hasPeerTempMarker(fileName)) {
    return false;
  }
  return true;
}

/** 本机命名空间下某会话的仓库相对目录；非法入参返回 `null`。 */
export function peerSessionDirRelativePath(deviceId: string, sessionId: string): string | null {
  if (!isSafePeerDeviceId(deviceId)) {
    return null;
  }
  if (!isPublishablePeerSessionId(sessionId)) {
    return null;
  }
  return `${PEER_SESSIONS_DIR}/${deviceId}/${sessionId}`;
}

/** 本机命名空间下某会话的仓库相对文件路径；非法入参 / 文件名返回 `null`。 */
export function peerSessionFileRelativePath(
  deviceId: string,
  sessionId: string,
  fileName: string
): string | null {
  const dir: string | null = peerSessionDirRelativePath(deviceId, sessionId);
  if (dir === null) {
    return null;
  }
  if (typeof fileName !== 'string' || !PEER_SESSION_FILE_RE.test(fileName)) {
    return null;
  }
  return `${dir}/${fileName}`;
}

/** 校验 staged JSON 对象（已 parse）的完整严格契约。 */
function validateStagedRecord(value: unknown, expectedSessionId: string): PeerStagedParse {
  if (!isSafePeerSessionId(expectedSessionId)) {
    return { ok: false, reason: 'bad-session-id' };
  }
  if (!isPlainRecord(value)) {
    return { ok: false, reason: 'not-object' };
  }
  const keys: string[] = Object.keys(value);
  for (let index = 0; index < keys.length; index++) {
    const key: string = keys[index];
    if (PEER_STAGED_REQUIRED_KEYS.indexOf(key) < 0 && key !== 'model') {
      return { ok: false, reason: 'extra-key' };
    }
  }
  for (let index = 0; index < PEER_STAGED_REQUIRED_KEYS.length; index++) {
    if (!hasOwn(value, PEER_STAGED_REQUIRED_KEYS[index])) {
      return { ok: false, reason: 'missing-key' };
    }
  }
  if (value.schemaVersion !== 1) {
    return { ok: false, reason: 'bad-schema-version' };
  }
  if (typeof value.sessionId !== 'string' || !isSafePeerSessionId(value.sessionId)) {
    return { ok: false, reason: 'bad-session-id' };
  }
  if (value.sessionId !== expectedSessionId) {
    return { ok: false, reason: 'bad-session-id-mismatch' };
  }
  const preset: string = typeof value.agentPreset === 'string' ? value.agentPreset : '';
  if (PEER_PUBLISHABLE_PRESETS.indexOf(preset) < 0) {
    return { ok: false, reason: 'bad-preset' };
  }
  if (typeof value.title !== 'string') {
    return { ok: false, reason: 'bad-title' };
  }
  if (typeof value.createdAt !== 'string') {
    return { ok: false, reason: 'bad-created-at' };
  }
  if (typeof value.updatedAt !== 'string') {
    return { ok: false, reason: 'bad-updated-at' };
  }
  if (!isNonNegativeInteger(value.messageCount)) {
    return { ok: false, reason: 'bad-message-count' };
  }
  if (typeof value.sha256 !== 'string' || !PEER_SHA256_RE.test(value.sha256)) {
    return { ok: false, reason: 'bad-sha256' };
  }
  if (typeof value.workspaceName !== 'string') {
    return { ok: false, reason: 'bad-workspace-name' };
  }
  if (!isNonNegativeInteger(value.redactions)) {
    return { ok: false, reason: 'bad-redactions' };
  }
  if (hasOwn(value, 'model') && typeof value.model !== 'string') {
    return { ok: false, reason: 'bad-model' };
  }
  const record: PeerStagedRecord = {
    schemaVersion: 1,
    sessionId: value.sessionId,
    agentPreset: preset as PeerPreset,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    messageCount: value.messageCount,
    sha256: value.sha256,
    workspaceName: value.workspaceName,
    redactions: value.redactions
  };
  if (typeof value.model === 'string') {
    record.model = value.model;
  }
  return { ok: true, record: record };
}

/**
 * 严格解析暂存 `staged.json` 文本（`schemaVersion:1`、精确键集合、无 owner 字段、
 * `agentPreset ∈ {chat,dots}`、非负整数计数、64 位小写 sha256、`sessionId === 目录名`）。
 * 任何失败只返回静态原因码，不抛、不带出内容。
 */
export function parsePeerStagedText(text: string, expectedSessionId: string): PeerStagedParse {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'bad-json' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: 'bad-json' };
  }
  return validateStagedRecord(parsed, expectedSessionId);
}

/**
 * 构造规范最终 `meta.json` 文本：键序固定（见 `PeerPublishedMeta`）、紧凑 JSON + 单个 LF，
 * 由 App 盖章 `ownerDeviceId`（必须合法）与 `ownerHost: 'tablet-embedded'`。
 * 任何非法输入 / preset（含 `standard`）返回 `null`（调用方绝不写盘）。
 */
export function buildPeerMetaText(record: PeerStagedRecord, ownerDeviceId: string): string | null {
  if (!isSafePeerDeviceId(ownerDeviceId)) {
    return null;
  }
  if (!isPlainRecord(record) || !isSafePeerSessionId(record.sessionId)) {
    return null;
  }
  const checked: PeerStagedParse = validateStagedRecord(record, record.sessionId);
  if (!checked.ok) {
    return null;
  }
  const staged: PeerStagedRecord = checked.record;
  const meta: PeerPublishedMeta = {
    schemaVersion: 1,
    sessionId: staged.sessionId,
    ownerDeviceId: ownerDeviceId,
    ownerHost: PEER_OWNER_HOST,
    agentPreset: staged.agentPreset,
    title: staged.title,
    createdAt: staged.createdAt,
    updatedAt: staged.updatedAt,
    messageCount: staged.messageCount,
    sha256: staged.sha256,
    workspaceName: staged.workspaceName,
    redactions: staged.redactions
  };
  if (staged.model !== undefined) {
    meta.model = staged.model;
  }
  return `${JSON.stringify(meta)}\n`;
}

/**
 * 校验 `session.jsonl` 投影文本与 staged 记录：非空、以 LF 结尾、sha256 等于文件原始字节、
 * 首行是 `type:"session"` 且 `id === sessionId` 的 header。**不**复刻插件的转录/来源白名单
 * （那不是 App 的职责；字节来自插件且 hash 已锚定）。
 */
export function validatePeerSessionText(text: string, record: PeerStagedRecord): PeerSessionFailure | 'ok' {
  if (typeof text !== 'string' || text.length === 0) {
    return 'empty-transcript';
  }
  if (!text.endsWith('\n')) {
    return 'missing-final-lf';
  }
  if (typeof record !== 'object' || record === null || typeof record.sha256 !== 'string' ||
      sha256Hex(text) !== record.sha256) {
    return 'hash-mismatch';
  }
  const newline: number = text.indexOf('\n');
  const firstLine: string = newline >= 0 ? text.slice(0, newline) : text;
  let header: unknown;
  try {
    header = JSON.parse(firstLine);
  } catch (error) {
    return 'bad-header';
  }
  if (!isPlainRecord(header) || header.type !== 'session' || header.id !== record.sessionId) {
    return 'bad-header';
  }
  return 'ok';
}

/**
 * 幂等写计划：目标记录已存在且 session/meta 都逐字节相同 → `unchanged`；
 * 否则 `write` 并指出缺哪个（先写 session，再写 meta；目标目录有 session 无 meta 或内容不同
 * 都视为需重写/补齐）。非法记录/转录/设备标识 → `invalid`。
 */
export function planPeerPublishWrite(
  record: PeerStagedRecord,
  sessionText: string,
  ownerDeviceId: string,
  existing: PeerTargetExisting
): PeerWritePlan {
  const metaText: string | null = buildPeerMetaText(record, ownerDeviceId);
  const invalid: PeerWritePlan = { action: 'invalid', needsSession: false, needsMeta: false, metaText: '' };
  if (metaText === null) {
    return invalid;
  }
  if (validatePeerSessionText(sessionText, record) !== 'ok') {
    return invalid;
  }
  const existingSession: string | null =
    existing !== null && existing !== undefined && typeof existing.sessionText === 'string'
      ? existing.sessionText
      : null;
  const existingMeta: string | null =
    existing !== null && existing !== undefined && typeof existing.metaText === 'string'
      ? existing.metaText
      : null;
  const needsSession: boolean = existingSession !== sessionText;
  const needsMeta: boolean = existingMeta !== metaText;
  if (!needsSession && !needsMeta) {
    return { action: 'unchanged', needsSession: false, needsMeta: false, metaText: metaText };
  }
  return { action: 'write', needsSession: needsSession, needsMeta: needsMeta, metaText: metaText };
}

/**
 * 冲突判定：同一 sessionId 已在 `chats/<id>`（PC 导出命名空间）或 `<其它设备>/<id>`
 * （`chat-sessions/` 下除本机外的任何命名空间）存在 → 拒绝发布并报告静态原因。
 * 本机命名空间里的同 id 不算冲突（那是更新/幂等路径）。
 */
export function peerConflictOf(
  sessionId: string,
  ownerDeviceId: string,
  chatSessionIds: string[],
  peerNamespaceSessionIds: Record<string, string[]>
): PeerConflictReason | null {
  if (!isSafePeerSessionId(sessionId)) {
    return null;
  }
  const chats: string[] = Array.isArray(chatSessionIds) ? chatSessionIds : [];
  if (chats.indexOf(sessionId) >= 0) {
    return 'chats-session-exists';
  }
  if (!isPlainRecord(peerNamespaceSessionIds)) {
    return null;
  }
  const deviceIds: string[] = Object.keys(peerNamespaceSessionIds);
  for (let index = 0; index < deviceIds.length; index++) {
    const deviceId: string = deviceIds[index];
    if (deviceId === ownerDeviceId) {
      continue;
    }
    const ids: unknown = peerNamespaceSessionIds[deviceId];
    if (Array.isArray(ids) && ids.indexOf(sessionId) >= 0) {
      return 'other-device-session-exists';
    }
  }
  return null;
}

/**
 * 暂存清理判定：只有本轮 push 成功（`pushed`）、目标记录确实在当前 HEAD 提交树里
 * （`committedAtHead`）、且 HEAD/工作树字节与暂存推出的字节一致（`identicalBytes`）时
 * 才允许删暂存；任一不成立都保留暂存等下一周期重试。
 */
export function peerCleanupDecision(
  pushed: boolean,
  committedAtHead: boolean,
  identicalBytes: boolean
): PeerCleanupDecision {
  return pushed === true && committedAtHead === true && identicalBytes === true
    ? 'remove-staging'
    : 'keep-staging';
}
