import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { SyncError } from '../engine/errors.js';
import { CHATS_DIR, INDEX_FILE_NAME, META_JSON_NAME, SESSION_JSONL_NAME } from './exportChats.js';
import { foldChatIndex } from './foldChatIndex.js';
import { isSafePeerSessionId, parsePeerRecord } from './peerSessions.js';
import { CHAT_SESSIONS_DIR, TABLET_OWNER, isSafeOwnerDeviceId, parseTabletPeerRecord, } from './peerTabletSessions.js';
/** 内嵌宿主的只读仓库指针（由 ArkTS 启动时注入；PC 上没有）。 */
export const PEER_REPO_ENV = 'DSH_OHOS_APP_REPO_DIR';
/** PC 模式 v2 工作根的 env 覆盖（与 sync/repoRoot.ts 同一优先级）。 */
export const PC_REPO_ROOT_ENV = 'DSH_DOTS_REPO_ROOT';
/** 已废弃的 PC 工作根别名（与 sync/repoRoot.ts 同义，保留兼容）。 */
export const PC_APP_FILES_DIR_ENV = 'DSH_DOTS_APP_FILES_DIR';
/** 工作根内的仓库目录名（与 sync/repoRoot.ts 逐字一致）。 */
const SHARED_REPO_DIR_NAME = 'git-repo';
/** 单会话投影文件字节上限（防御性：病态文件不拖垮列表/详情；超过按记录损坏处理）。 */
export const MAX_PEER_SESSION_BYTES = 4 * 1024 * 1024;
/** 索引文件字节上限（正常索引远小于此；超过按空索引处理，绝不读入病态大文件）。 */
const MAX_PEER_INDEX_BYTES = 4 * 1024 * 1024;
/** 静态中文错误消息（不拼任何正文/路径/仓库根）。 */
const MSG_NO_REPO = '电脑端仓库不可用（缺少只读仓库指针或目录不存在）';
const MSG_NO_PC_REPO = '对端会话仓库不可用（本机共享工作副本不存在或不可读）';
const MSG_NOT_FOUND = '找不到这个电脑端会话';
const MSG_BAD_RECORD = '电脑端会话记录无效或不完整';
const MSG_BAD_ID = '会话 id 不合法';
const MSG_BAD_OWNER = '会话所属设备 id 不合法';
function failNoRepo(reason, message = MSG_NO_REPO) {
    throw new SyncError('E_NO_PEER_REPO', message, { reason });
}
function failNoPcRepo() {
    throw new SyncError('E_NO_PEER_REPO', MSG_NO_PC_REPO, { reason: 'pc-repo-unavailable' });
}
function failNotFound(reason) {
    throw new SyncError('E_NOT_FOUND', MSG_NOT_FOUND, { reason });
}
function failBadRecord(reason) {
    throw new SyncError('E_PEER_BAD_RECORD', MSG_BAD_RECORD, { reason });
}
function failBadId() {
    throw new SyncError('E_VALIDATION', MSG_BAD_ID, { reason: 'peer-session-id-invalid' });
}
function failBadOwner() {
    throw new SyncError('E_VALIDATION', MSG_BAD_OWNER, { reason: 'peer-session-owner-invalid' });
}
/**
 * 从环境变量解析嵌入宿主仓库根：只认 `DSH_OHOS_APP_REPO_DIR`。
 *
 * 去首尾空白；空串 / 非字符串 / 非绝对路径一律返回 `''`（**不做** cwd / 家目录 /
 * 插件配置仓库的任何回落）。目录是否存在由 `resolvePeerRoot()` 再做 IO 判定。
 */
export function peerRepoRootOf(env) {
    const raw = env[PEER_REPO_ENV];
    if (typeof raw !== 'string')
        return '';
    const trimmed = raw.trim();
    if (trimmed === '')
        return '';
    if (!path.isAbsolute(trimmed))
        return '';
    return trimmed;
}
/** 嵌入宿主判定：只认非空 trimmed 的 `DSH_OHOS_APP_REPO_DIR`（与 peerExport.isEmbeddedHost 同判据）。 */
export function isEmbeddedPeerHost(env = process.env) {
    const raw = env[PEER_REPO_ENV];
    return typeof raw === 'string' && raw.trim() !== '';
}
function trimmedEnv(env, name) {
    const value = env[name];
    return typeof value === 'string' ? value.trim() : '';
}
/** `<DSH_HOME>`（裸路径；与 engine/paths.ts 的 dshHome 同口径，但不 import 带写 API 的模块）。 */
function dshHomeOfEnv(env) {
    const envHome = trimmedEnv(env, 'DSH_HOME');
    if (envHome !== '')
        return path.resolve(envHome);
    return path.join(homedir(), '.dsh');
}
/** 与 engine/paths.ts `repoHash` 同口径：repoUrl 的 sha256 前 16 位。 */
function repoHashOf(repoUrl) {
    return createHash('sha256').update(String(repoUrl).trim(), 'utf8').digest('hex').slice(0, 16);
}
/** 只读读取 `<DSH_HOME>/dots/settings.json` 里的 repoUrl（缺失/坏文件按空串，不抛）。 */
async function configuredRepoUrlOf(dshHome) {
    const file = path.join(dshHome, 'dots', 'settings.json');
    try {
        const text = await readFile(file, 'utf8');
        const parsed = JSON.parse(text);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const value = parsed.repoUrl;
            if (typeof value === 'string')
                return value;
        }
    }
    catch {
        /* 缺失 / 不可读 / 坏 JSON：按未配置仓库处理（默认根的 hash 用空串，与 resolveV2RepoRoot 一致） */
    }
    return '';
}
/**
 * PC 模式仓库目录（纯路径计算 + `settings.json` 只读）：
 * `DSH_DOTS_REPO_ROOT` → 废弃 `DSH_DOTS_APP_FILES_DIR` → 默认 `<DSH_HOME>/dots/repos/<repoHash>`；
 * 再拼 `git-repo`。**不创建目录、不写探测文件、不跑 git**。
 */
async function pcRepoDirOf(env) {
    const override = trimmedEnv(env, PC_REPO_ROOT_ENV);
    const deprecatedAlias = trimmedEnv(env, PC_APP_FILES_DIR_ENV);
    let sharedRepoRoot;
    if (override !== '') {
        sharedRepoRoot = path.resolve(override);
    }
    else if (deprecatedAlias !== '') {
        sharedRepoRoot = path.resolve(deprecatedAlias);
    }
    else {
        const dshHome = dshHomeOfEnv(env);
        const repoUrl = await configuredRepoUrlOf(dshHome);
        sharedRepoRoot = path.join(dshHome, 'dots', 'repos', repoHashOf(repoUrl));
    }
    return path.join(sharedRepoRoot, SHARED_REPO_DIR_NAME);
}
/** 用 stat + realpath 验证根目录；失败用 `message`/`reason` 抛 typed `E_NO_PEER_REPO`。 */
async function realRootOf(candidate, message, reason) {
    let isDirectory = false;
    try {
        isDirectory = (await stat(candidate)).isDirectory();
    }
    catch {
        failNoRepo(reason, message);
    }
    if (!isDirectory)
        failNoRepo(reason, message);
    try {
        return await realpath(candidate);
    }
    catch {
        return failNoRepo(reason, message);
    }
}
/**
 * 解析本次读取的根（只读）：
 *  - `DSH_OHOS_APP_REPO_DIR` 存在（非空 trimmed）→ 嵌入模式；指针无效 → `E_NO_PEER_REPO`，
 *    绝不回落 PC 根；
 *  - 该 env 缺失/空 → PC 模式：读插件自己的 v2 共享工作副本；不可用 → `E_NO_PEER_REPO`
 *    （reason `pc-repo-unavailable`，静态消息不含路径）。
 */
async function resolvePeerRoot() {
    if (isEmbeddedPeerHost(process.env)) {
        const root = peerRepoRootOf(process.env);
        if (root === '')
            failNoRepo('env-missing');
        return { root: await realRootOf(root, MSG_NO_REPO, 'repo-unavailable'), mode: 'embedded' };
    }
    const repoDir = await pcRepoDirOf(process.env);
    return { root: await realRootOf(repoDir, MSG_NO_PC_REPO, 'pc-repo-unavailable'), mode: 'pc' };
}
async function lstatSafe(target) {
    try {
        return await lstat(target);
    }
    catch {
        return null;
    }
}
/** 真实目录（拒绝符号链接 / 文件 / 不存在）。 */
async function isRealDirectory(target) {
    const info = await lstatSafe(target);
    return info !== null && info.isDirectory() && !info.isSymbolicLink();
}
/** 真实普通文件（拒绝符号链接 / 目录 / 不存在）；返回大小。 */
async function realFileSize(target) {
    const info = await lstatSafe(target);
    if (info === null || !info.isFile() || info.isSymbolicLink())
        return null;
    return info.size;
}
/** `target` 必须严格位于 `base` 之内（按相对路径判定，跨盘符也安全）。 */
function insideOf(base, target) {
    const relative = path.relative(base, target);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
/** `<root>/chats` 必须是非符号链接目录；缺失/异常按 `null`（列表为空、详情找不到）。 */
async function chatsDirectoryOf(root) {
    const dir = path.join(root, CHATS_DIR);
    if (!insideOf(root, dir))
        return null;
    if (!(await isRealDirectory(dir)))
        return null;
    return dir;
}
/** `<root>/chat-sessions` 必须是非符号链接目录；缺失/异常按 `null`（无 tablet 行、详情找不到）。 */
async function chatSessionsDirectoryOf(root) {
    const dir = path.join(root, CHAT_SESSIONS_DIR);
    if (!insideOf(root, dir))
        return null;
    if (!(await isRealDirectory(dir)))
        return null;
    return dir;
}
/** 读 `chats/index.jsonl` 原文；缺失/非普通文件/过大/读失败都按空索引处理（不抛）。 */
async function readIndexText(chatsDir) {
    const file = path.join(chatsDir, INDEX_FILE_NAME);
    if (!insideOf(chatsDir, file))
        return '';
    const size = await realFileSize(file);
    if (size === null || size > MAX_PEER_INDEX_BYTES)
        return '';
    try {
        return await readFile(file, 'utf8');
    }
    catch {
        return '';
    }
}
/**
 * 读取并校验 `<chatsDir>/<id>/{meta.json,session.jsonl}`。
 *
 * `missing: true` 表示目录/文件不存在或不是普通文件（详情映射 `E_NOT_FOUND`）；
 * 目录与文件都在但内容非法则 `missing: false`（详情映射 `E_PEER_BAD_RECORD`）。
 * 永不抛 fs 异常（读失败按记录损坏返回，路径/原因不外泄）。
 */
async function loadRecord(chatsDir, id) {
    if (!isSafePeerSessionId(id))
        return { ok: false, missing: true, reason: 'peer-session-id-invalid' };
    const dir = path.join(chatsDir, id);
    if (!insideOf(chatsDir, dir))
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    if (!(await isRealDirectory(dir)))
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    const metaFile = path.join(dir, META_JSON_NAME);
    const sessionFile = path.join(dir, SESSION_JSONL_NAME);
    if (!insideOf(dir, metaFile) || !insideOf(dir, sessionFile)) {
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    }
    const metaSize = await realFileSize(metaFile);
    const sessionSize = await realFileSize(sessionFile);
    if (metaSize === null || sessionSize === null) {
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    }
    if (sessionSize > MAX_PEER_SESSION_BYTES) {
        return { ok: false, missing: false, reason: 'peer-session-too-large' };
    }
    let metaText;
    let sessionBytes;
    try {
        const [meta, bytes] = await Promise.all([readFile(metaFile, 'utf8'), readFile(sessionFile)]);
        metaText = meta;
        sessionBytes = bytes;
    }
    catch {
        return { ok: false, missing: false, reason: 'peer-read-failed' };
    }
    const parsed = parsePeerRecord(metaText, sessionBytes, id);
    if (!parsed.ok)
        return { ok: false, missing: false, reason: parsed.reason };
    return { ok: true, session: parsed.session };
}
/**
 * 读取并校验 `<chatSessionsDir>/<ownerDeviceId>/<id>/{meta.json,session.jsonl}`。
 *
 * 目录/owner 目录/会话目录/两个文件都拒绝符号链接与非普通文件（按缺失处理 → 详情 `E_NOT_FOUND`、
 * 列表跳过）；内容非法按 `E_PEER_BAD_RECORD`（列表跳过）。永不抛 fs 异常。
 */
async function loadTabletRecord(chatSessionsDir, ownerDeviceId, id) {
    if (!isSafeOwnerDeviceId(ownerDeviceId)) {
        return { ok: false, missing: true, reason: 'peer-session-owner-invalid' };
    }
    if (!isSafePeerSessionId(id))
        return { ok: false, missing: true, reason: 'peer-session-id-invalid' };
    const ownerDir = path.join(chatSessionsDir, ownerDeviceId);
    if (!insideOf(chatSessionsDir, ownerDir))
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    if (!(await isRealDirectory(ownerDir)))
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    const dir = path.join(ownerDir, id);
    if (!insideOf(ownerDir, dir))
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    if (!(await isRealDirectory(dir)))
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    const metaFile = path.join(dir, META_JSON_NAME);
    const sessionFile = path.join(dir, SESSION_JSONL_NAME);
    if (!insideOf(dir, metaFile) || !insideOf(dir, sessionFile)) {
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    }
    const metaSize = await realFileSize(metaFile);
    const sessionSize = await realFileSize(sessionFile);
    if (metaSize === null || sessionSize === null) {
        return { ok: false, missing: true, reason: 'peer-session-missing' };
    }
    if (sessionSize > MAX_PEER_SESSION_BYTES) {
        return { ok: false, missing: false, reason: 'peer-session-too-large' };
    }
    let metaText;
    let sessionBytes;
    try {
        const [meta, bytes] = await Promise.all([readFile(metaFile, 'utf8'), readFile(sessionFile)]);
        metaText = meta;
        sessionBytes = bytes;
    }
    catch {
        return { ok: false, missing: false, reason: 'peer-read-failed' };
    }
    const parsed = parseTabletPeerRecord(metaText, sessionBytes, ownerDeviceId, id);
    if (!parsed.ok)
        return { ok: false, missing: false, reason: parsed.reason };
    return { ok: true, session: parsed.session };
}
function compareText(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}
/**
 * 扫描 `<root>/chat-sessions/<owner>/<session>/`（PC 模式专用）。
 *
 * 目录/owner/会话/文件都拒绝符号链接与非普通文件；非法 owner/session 名、坏记录一律静默跳过；
 * 同一行内先按 ownerDeviceId 升序、再按 sessionId 升序（确定性顺序）。
 */
async function scanTabletRows(root) {
    const chatSessionsDir = await chatSessionsDirectoryOf(root);
    if (chatSessionsDir === null)
        return [];
    let ownerNames;
    try {
        ownerNames = (await readdir(chatSessionsDir)).slice().sort(compareText);
    }
    catch {
        return [];
    }
    const rows = [];
    for (const ownerDeviceId of ownerNames) {
        if (!isSafeOwnerDeviceId(ownerDeviceId))
            continue;
        const ownerDir = path.join(chatSessionsDir, ownerDeviceId);
        if (!insideOf(chatSessionsDir, ownerDir))
            continue;
        if (!(await isRealDirectory(ownerDir)))
            continue;
        let sessionNames;
        try {
            sessionNames = (await readdir(ownerDir)).slice().sort(compareText);
        }
        catch {
            continue;
        }
        for (const id of sessionNames) {
            if (!isSafePeerSessionId(id))
                continue;
            const loaded = await loadTabletRecord(chatSessionsDir, ownerDeviceId, id);
            if (!loaded.ok)
                continue;
            const session = loaded.session;
            rows.push({
                id: session.id,
                title: session.title,
                preset: session.preset,
                owner: TABLET_OWNER,
                ownerDeviceId: session.ownerDeviceId,
                messageCount: session.messageCount,
                updatedAt: session.updatedAt,
            });
        }
    }
    rows.sort((left, right) => {
        if (left.ownerDeviceId !== right.ownerDeviceId)
            return compareText(left.ownerDeviceId, right.ownerDeviceId);
        return compareText(left.id, right.id);
    });
    return rows;
}
/** 标记同名冲突：每个重复 id 的**所有**行都带 `collision: true`；行保留不合并。 */
function markCollisions(rows) {
    const counts = new Map();
    for (const row of rows)
        counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
    return rows.map((row) => ((counts.get(row.id) ?? 0) > 1 ? { ...row, collision: true } : row));
}
/**
 * 列出对端可见会话（只读）。
 *
 * - 嵌入模式：只有 `chats/index.jsonl` 折叠行（Stage-1 原顺序；隐藏排除；索引缺失为空列表）；
 * - PC 模式：同样先列 chats 行，再追加 `chat-sessions` 扫描行（ownerDeviceId、sessionId 升序）；
 *   同名 id 跨来源/跨设备时所有此类行都标 `collision: true`。
 *
 * 每条都重新读盘校验，坏记录静默跳过（不泄露原因/内容）。仓库不可用 → `E_NO_PEER_REPO`。
 */
export async function listPeerSessions() {
    const { root, mode } = await resolvePeerRoot();
    const rows = [];
    const chatsDir = await chatsDirectoryOf(root);
    if (chatsDir !== null) {
        const folded = foldChatIndex(await readIndexText(chatsDir));
        for (const entry of folded.entries) {
            if (!isSafePeerSessionId(entry.id))
                continue;
            const loaded = await loadRecord(chatsDir, entry.id);
            if (!loaded.ok)
                continue;
            const session = loaded.session;
            const updatedAt = typeof entry.updatedAt === 'string' && entry.updatedAt !== '' ? entry.updatedAt : session.updatedAt;
            rows.push({
                id: session.id,
                title: session.title,
                preset: session.preset,
                owner: session.owner,
                messageCount: session.messageCount,
                updatedAt,
            });
        }
    }
    if (mode === 'pc') {
        rows.push(...(await scanTabletRows(root)));
    }
    return { sessions: markCollisions(rows) };
}
/**
 * 读取一个对端会话的只读详情（只读）。
 *
 * - `ownerDeviceId === undefined`：Stage-1 `chats/` 读法不变（索引隐藏 → `E_NOT_FOUND`）。
 * - `ownerDeviceId` 提供：必须是安全 deviceId（否则 `E_VALIDATION`），读
 *   `<root>/chat-sessions/<owner>/<id>/`；缺失/符号链接/非普通文件 → `E_NOT_FOUND`，
 *   meta/hash/转录/所有权不符 → `E_PEER_BAD_RECORD`；没有索引/隐藏语义。
 *
 * 非法 id → `E_VALIDATION`；仓库不可用 → `E_NO_PEER_REPO`。不返回半份消息。
 */
export async function readPeerSession(id, ownerDeviceId) {
    let owner = null;
    if (ownerDeviceId !== undefined) {
        if (!isSafeOwnerDeviceId(ownerDeviceId))
            failBadOwner();
        owner = ownerDeviceId;
    }
    const { root } = await resolvePeerRoot();
    if (owner !== null) {
        if (!isSafePeerSessionId(id))
            failBadId();
        const chatSessionsDir = await chatSessionsDirectoryOf(root);
        if (chatSessionsDir === null)
            failNotFound('peer-session-missing');
        const loaded = await loadTabletRecord(chatSessionsDir, owner, id);
        if (loaded.ok)
            return { session: loaded.session };
        if (loaded.missing)
            failNotFound(loaded.reason);
        failBadRecord(loaded.reason);
    }
    if (!isSafePeerSessionId(id))
        failBadId();
    const sessionId = id;
    const chatsDir = await chatsDirectoryOf(root);
    if (chatsDir === null)
        failNotFound('peer-session-missing');
    // 隐藏语义与列表共用同一折叠结果：被 archive 的 id 直接读也一律找不到。
    const folded = foldChatIndex(await readIndexText(chatsDir));
    if (folded.hiddenIds.includes(sessionId))
        failNotFound('peer-session-hidden');
    const loaded = await loadRecord(chatsDir, sessionId);
    if (loaded.ok)
        return { session: loaded.session };
    if (loaded.missing)
        failNotFound(loaded.reason);
    failBadRecord(loaded.reason);
}
