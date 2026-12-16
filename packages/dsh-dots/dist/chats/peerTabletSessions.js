/**
 * b68 Stage-2：平板 → PC 发布信封 `chat-sessions/<ownerDeviceId>/<sessionId>/{meta.json,session.jsonl}`
 * 的**纯解析契约**（无 IO、无写、无网络、无 git）。
 *
 * 与 Stage-1 `chats/` 契约（`peerSessions.ts`）的关系：
 *  - 这是**另一套信封**（多了 `ownerDeviceId` / `ownerHost` / `agentPreset`），因此单独定义类型与
 *    严格 meta 解析；**不改** Stage-1 的 `PeerMeta` / `PeerSession` / `chats/` 解析行为；
 *  - 转录解析、冻结 header 门、有效 preset、事件白名单、user 来源白名单、sha256 全部复用
 *    `peerSessions.ts` / `exportChats.ts` 的唯一实现，本文件不另造第二份投影/allow-list 表。
 *
 * 关键语义：
 *  - `meta.agentPreset`（以及暂存 `staged.agentPreset`）是**冻结 header 值**（`chat`/`dots`），
 *    必须等于投影首条 `session` 行的 `agentPreset`；
 *  - 展示 `preset` 取 `parsePeerTranscript()` 返回的**有效 preset**（header 门 + 后续
 *    `agent-preset/selected` 仍须是 `chat`/`dots`）；
 *  - 暂存记录 `StagedSessionRecord` 是最终 meta 去掉 `ownerDeviceId`/`ownerHost` 的精确形状，
 *    出现任何 owner/device/lease/未知键一律 fail-closed；
 *  - 任何坏输入都返回 `null` / `{ ok:false, reason }`，绝不抛含正文/路径的异常。
 */
import { PUBLISHABLE_PRESET_IDS } from './exportChats.js';
import { frozenHeaderPresetOf, isSafePeerSessionId, parsePeerTranscript, sha256Hex, } from './peerSessions.js';
/** 共享仓库里的新信封根目录（不是 `chats/`，也不是 timeline 的 device 命名空间）。 */
export const CHAT_SESSIONS_DIR = 'chat-sessions';
/** v1 唯一 ownerHost；未来若允许 PC 发布才会扩展枚举。 */
export const TABLET_OWNER_HOST = 'tablet-embedded';
/** 展示 owner 固定为 `tablet`（与 Stage-1 的 `pc` 区分）。 */
export const TABLET_OWNER = 'tablet';
/** 平板 App 私有暂存目录名：`<DSH_HOME>/peer-export/<sessionId>/`（不在 Git 工作树内）。 */
export const PEER_EXPORT_DIR = 'peer-export';
/** ownerDeviceId 白名单：与仓库 deviceId 规则同口径（小写、数字、连字符，1..32）。 */
const OWNER_DEVICE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** ownerDeviceId 会直接做路径段：只认合同正则，其它类型/值一律 false。 */
export function isSafeOwnerDeviceId(value) {
    return typeof value === 'string' && OWNER_DEVICE_ID.test(value);
}
/** 与 Stage-1 `presetOf` 同一来源表（`PUBLISHABLE_PRESET_IDS`），不另抄一份成员判断。 */
function presetOf(value) {
    if (typeof value !== 'string')
        return null;
    return PUBLISHABLE_PRESET_IDS.includes(value) ? value : null;
}
function isNonNegativeInteger(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hasOwn(record, key) {
    return Object.prototype.hasOwnProperty.call(record, key);
}
/* -------------------------------------------------------------------------- */
/* 严格键集合                                                                   */
/* -------------------------------------------------------------------------- */
const META_KEYS = new Set([
    'schemaVersion',
    'sessionId',
    'ownerDeviceId',
    'ownerHost',
    'agentPreset',
    'title',
    'createdAt',
    'updatedAt',
    'messageCount',
    'sha256',
    'workspaceName',
    'redactions',
    'model',
]);
const META_REQUIRED_KEYS = [
    'schemaVersion',
    'sessionId',
    'ownerDeviceId',
    'ownerHost',
    'agentPreset',
    'title',
    'createdAt',
    'updatedAt',
    'messageCount',
    'sha256',
    'workspaceName',
    'redactions',
];
const STAGED_KEYS = new Set([
    'schemaVersion',
    'sessionId',
    'agentPreset',
    'title',
    'createdAt',
    'updatedAt',
    'messageCount',
    'sha256',
    'workspaceName',
    'redactions',
    'model',
]);
const STAGED_REQUIRED_KEYS = [
    'schemaVersion',
    'sessionId',
    'agentPreset',
    'title',
    'createdAt',
    'updatedAt',
    'messageCount',
    'sha256',
    'workspaceName',
    'redactions',
];
function parseJsonRecord(text) {
    if (typeof text !== 'string' || text.trim() === '')
        return null;
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return null;
    }
    return isPlainRecord(parsed) ? parsed : null;
}
/* -------------------------------------------------------------------------- */
/* 最终 meta 严格解析                                                           */
/* -------------------------------------------------------------------------- */
/**
 * 严格解析最终 `chat-sessions/<ownerDeviceId>/<sessionId>/meta.json`。
 *
 * 允许的键恰为 {@link TabletSessionMeta} 的键（可选 `model`）；任何缺失/未知/错类型/不安全
 * 路径身份/非白名单 preset 返回 `null`（fail-closed，绝不抛）。
 */
export function parseTabletSessionMeta(text, expectedOwnerDeviceId, expectedSessionId) {
    if (!isSafeOwnerDeviceId(expectedOwnerDeviceId))
        return null;
    if (!isSafePeerSessionId(expectedSessionId))
        return null;
    const record = parseJsonRecord(text);
    if (record === null)
        return null;
    for (const key of Object.keys(record)) {
        if (!META_KEYS.has(key))
            return null;
    }
    for (const key of META_REQUIRED_KEYS) {
        if (!hasOwn(record, key))
            return null;
    }
    if (record.schemaVersion !== 1)
        return null;
    if (record.sessionId !== expectedSessionId)
        return null;
    if (record.ownerDeviceId !== expectedOwnerDeviceId)
        return null;
    if (record.ownerHost !== TABLET_OWNER_HOST)
        return null;
    const agentPreset = presetOf(record.agentPreset);
    if (agentPreset === null)
        return null;
    if (typeof record.title !== 'string')
        return null;
    if (typeof record.createdAt !== 'string')
        return null;
    if (typeof record.updatedAt !== 'string')
        return null;
    if (!isNonNegativeInteger(record.messageCount))
        return null;
    if (typeof record.sha256 !== 'string' || !SHA256_HEX.test(record.sha256))
        return null;
    if (typeof record.workspaceName !== 'string')
        return null;
    if (!isNonNegativeInteger(record.redactions))
        return null;
    if (record.model !== undefined && typeof record.model !== 'string')
        return null;
    const meta = {
        schemaVersion: 1,
        sessionId: expectedSessionId,
        ownerDeviceId: expectedOwnerDeviceId,
        ownerHost: TABLET_OWNER_HOST,
        agentPreset,
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        messageCount: record.messageCount,
        sha256: record.sha256,
        workspaceName: record.workspaceName,
        redactions: record.redactions,
    };
    if (typeof record.model === 'string')
        meta.model = record.model;
    return meta;
}
/* -------------------------------------------------------------------------- */
/* 暂存记录严格解析                                                             */
/* -------------------------------------------------------------------------- */
function parseStagedRecord(text, expectedSessionId) {
    if (!isSafePeerSessionId(expectedSessionId))
        return null;
    const record = parseJsonRecord(text);
    if (record === null)
        return null;
    // 未知键（含 ownerDeviceId/ownerHost/deviceId/lease）与缺失键都 fail-closed。
    for (const key of Object.keys(record)) {
        if (!STAGED_KEYS.has(key))
            return null;
    }
    for (const key of STAGED_REQUIRED_KEYS) {
        if (!hasOwn(record, key))
            return null;
    }
    if (record.schemaVersion !== 1)
        return null;
    if (record.sessionId !== expectedSessionId)
        return null;
    const agentPreset = presetOf(record.agentPreset);
    if (agentPreset === null)
        return null;
    if (typeof record.title !== 'string')
        return null;
    if (typeof record.createdAt !== 'string')
        return null;
    if (typeof record.updatedAt !== 'string')
        return null;
    if (!isNonNegativeInteger(record.messageCount))
        return null;
    if (typeof record.sha256 !== 'string' || !SHA256_HEX.test(record.sha256))
        return null;
    if (typeof record.workspaceName !== 'string')
        return null;
    if (!isNonNegativeInteger(record.redactions))
        return null;
    if (record.model !== undefined && typeof record.model !== 'string')
        return null;
    const staged = {
        schemaVersion: 1,
        sessionId: expectedSessionId,
        agentPreset,
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        messageCount: record.messageCount,
        sha256: record.sha256,
        workspaceName: record.workspaceName,
        redactions: record.redactions,
    };
    if (typeof record.model === 'string')
        staged.model = record.model;
    return staged;
}
function bytesOf(sessionBytes) {
    if (typeof sessionBytes === 'string')
        return Buffer.from(sessionBytes, 'utf8');
    if (sessionBytes instanceof Uint8Array)
        return Buffer.from(sessionBytes);
    return null;
}
/**
 * 解析暂存记录 + 校验 `session.jsonl` 字节 + 解析投影。
 *
 * 顺序：staged 严格门（`bad-meta`）→ sha256 字节（`hash-mismatch`）→
 * `parsePeerTranscript()`（冻结 header 门 + 有效 preset + 事件/来源白名单，`bad-transcript`）→
 * `staged.agentPreset` 必须等于投影首条 `session` 行的冻结 header 值（`bad-transcript`）。
 * 不抛；失败结果只含静态 `reason`。
 */
export function parseStagedSession(text, sessionBytes, expectedSessionId) {
    let staged;
    try {
        staged = parseStagedRecord(text, expectedSessionId);
    }
    catch {
        return { ok: false, reason: 'bad-meta' };
    }
    if (staged === null)
        return { ok: false, reason: 'bad-meta' };
    try {
        const bytes = bytesOf(sessionBytes);
        if (bytes === null)
            return { ok: false, reason: 'bad-transcript' };
        if (sha256Hex(bytes) !== staged.sha256)
            return { ok: false, reason: 'hash-mismatch' };
        const sessionText = bytes.toString('utf8');
        const transcript = parsePeerTranscript(sessionText, expectedSessionId);
        if (transcript === null)
            return { ok: false, reason: 'bad-transcript' };
        if (frozenHeaderPresetOf(sessionText) !== staged.agentPreset) {
            return { ok: false, reason: 'bad-transcript' };
        }
        return {
            ok: true,
            staged,
            transcript: { preset: transcript.preset, messages: transcript.messages },
        };
    }
    catch {
        return { ok: false, reason: 'bad-transcript' };
    }
}
/* -------------------------------------------------------------------------- */
/* 最终信封记录解析                                                             */
/* -------------------------------------------------------------------------- */
/**
 * 解析最终 `meta.json` + `session.jsonl` 字节：meta 门 → hash → 共享转录解析 →
 * `meta.agentPreset` 等于投影冻结 header 值。成功返回 `owner: 'tablet'` 与回显的 `ownerDeviceId`；
 * `title`/`messageCount`/`updatedAt` 原样取 meta，`preset` 取有效 preset。绝不抛。
 */
export function parseTabletPeerRecord(metaText, sessionBytes, expectedOwnerDeviceId, expectedSessionId) {
    let meta;
    try {
        meta = parseTabletSessionMeta(metaText, expectedOwnerDeviceId, expectedSessionId);
    }
    catch {
        meta = null;
    }
    if (meta === null)
        return { ok: false, reason: 'bad-meta' };
    try {
        const bytes = bytesOf(sessionBytes);
        if (bytes === null)
            return { ok: false, reason: 'bad-transcript' };
        if (sha256Hex(bytes) !== meta.sha256)
            return { ok: false, reason: 'hash-mismatch' };
        const sessionText = bytes.toString('utf8');
        const transcript = parsePeerTranscript(sessionText, expectedSessionId);
        if (transcript === null)
            return { ok: false, reason: 'bad-transcript' };
        if (frozenHeaderPresetOf(sessionText) !== meta.agentPreset) {
            return { ok: false, reason: 'bad-transcript' };
        }
        return {
            ok: true,
            session: {
                id: expectedSessionId,
                title: meta.title,
                preset: transcript.preset,
                owner: TABLET_OWNER,
                ownerDeviceId: meta.ownerDeviceId,
                messageCount: meta.messageCount,
                updatedAt: meta.updatedAt,
                messages: transcript.messages,
            },
        };
    }
    catch {
        return { ok: false, reason: 'bad-transcript' };
    }
}
