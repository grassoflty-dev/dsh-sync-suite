import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { SyncError } from '../engine/errors.js';
import { CHATS_DIR, INDEX_FILE_NAME, META_JSON_NAME, SESSION_JSONL_NAME } from './exportChats.js';
import { foldChatIndex } from './foldChatIndex.js';
import { isSafePeerSessionId, parsePeerRecord } from './peerSessions.js';
/** 唯一允许提供对端仓库根的只读环境指针（由内嵌宿主启动时注入）。 */
export const PEER_REPO_ENV = 'DSH_OHOS_APP_REPO_DIR';
/** 单会话投影文件字节上限（防御性：病态文件不拖垮列表/详情；超过按记录损坏处理）。 */
export const MAX_PEER_SESSION_BYTES = 4 * 1024 * 1024;
/** 索引文件字节上限（正常索引远小于此；超过按空索引处理，绝不读入病态大文件）。 */
const MAX_PEER_INDEX_BYTES = 4 * 1024 * 1024;
/** 静态中文错误消息（不拼任何正文/路径/仓库根）。 */
const MSG_NO_REPO = '电脑端仓库不可用（缺少只读仓库指针或目录不存在）';
const MSG_NOT_FOUND = '找不到这个电脑端会话';
const MSG_BAD_RECORD = '电脑端会话记录无效或不完整';
const MSG_BAD_ID = '会话 id 不合法';
function failNoRepo(reason) {
    throw new SyncError('E_NO_PEER_REPO', MSG_NO_REPO, { reason });
}
function failNotFound(reason) {
    throw new SyncError('E_NOT_FOUND', MSG_NOT_FOUND, { reason });
}
function failBadRecord(reason) {
    throw new SyncError('E_PEER_BAD_RECORD', MSG_BAD_RECORD, { reason });
}
/**
 * 从环境变量解析对端仓库根：只认 `DSH_OHOS_APP_REPO_DIR`。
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
/** 解析并验证环境指针；失败一律 `E_NO_PEER_REPO`（绝不抛原始 fs 错误 / 路径）。 */
async function resolvePeerRoot() {
    const root = peerRepoRootOf(process.env);
    if (root === '')
        failNoRepo('env-missing');
    let isDirectory = false;
    try {
        isDirectory = (await stat(root)).isDirectory();
    }
    catch {
        failNoRepo('repo-unavailable');
    }
    if (!isDirectory)
        failNoRepo('repo-unavailable');
    try {
        // 根自身可以是符号链接（由宿主配置）；解析后只在其真实路径内封闭读取。
        return await realpath(root);
    }
    catch {
        return failNoRepo('repo-unavailable');
    }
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
 * 列出对端可见会话（只读）。
 *
 * 顺序 = `foldChatIndex()` 折叠后的条目顺序（各 id 首次出现顺序；隐藏 id 已排除）；
 * 每条都重新读盘校验，坏记录静默跳过（不泄露原因/内容）。`updatedAt` 取折叠索引当前行的
 * 非空值，缺失时回落 meta 的值。仓库指针缺失/无效 → `E_NO_PEER_REPO`。
 */
export async function listPeerSessions() {
    const root = await resolvePeerRoot();
    const chatsDir = await chatsDirectoryOf(root);
    if (chatsDir === null)
        return { sessions: [] };
    const folded = foldChatIndex(await readIndexText(chatsDir));
    const sessions = [];
    for (const entry of folded.entries) {
        if (!isSafePeerSessionId(entry.id))
            continue;
        const loaded = await loadRecord(chatsDir, entry.id);
        if (!loaded.ok)
            continue;
        const session = loaded.session;
        const updatedAt = typeof entry.updatedAt === 'string' && entry.updatedAt !== '' ? entry.updatedAt : session.updatedAt;
        sessions.push({
            id: session.id,
            title: session.title,
            preset: session.preset,
            owner: session.owner,
            messageCount: session.messageCount,
            updatedAt,
        });
    }
    return { sessions };
}
/**
 * 读取一个对端会话的只读详情（只读）。
 *
 * 非法 id → `E_VALIDATION`；仓库指针问题 → `E_NO_PEER_REPO`；目录/文件缺失或索引隐藏 →
 * `E_NOT_FOUND`；meta/sha256/投影损坏 → `E_PEER_BAD_RECORD`。不返回半份消息。
 */
export async function readPeerSession(id) {
    const root = await resolvePeerRoot();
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
function failBadId() {
    throw new SyncError('E_VALIDATION', MSG_BAD_ID, { reason: 'peer-session-id-invalid' });
}
