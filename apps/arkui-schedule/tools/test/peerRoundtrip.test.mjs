#!/usr/bin/env node
/**
 * b68 Stage-2 跨包往返（夹具仓库，全部在 `.tmp/b68/fixture/` 下）：
 *
 *   packages/dsh-dots 的平板导出（`runPeerExportStaging`，写 `<DSH_HOME>/peer-export/`）
 *     → App 桥 `v2Git peerPublish`（写 `<repo>/chat-sessions/<ownDeviceId>/<sessionId>/{meta,session}`）
 *     → 插件契约 `parseTabletPeerRecord`（dist/chats/peerTabletSessions.js）只读校验
 *     → `addCommit` 提交 → `peerPublishCleanup` 仅在已提交后删暂存。
 *
 * 另测：标准/有效 standard 不出现；坏 schema 被拒；幂等重发；冲突/所有权边界；
 * 以及插件 `peerRead` 一旦支持 `chat-sessions/`（PC 模式）时的只读回读（否则明确 SKIP，
 * 不伪造通过）。
 *
 * 不碰真实 `~/.dsh` / 真实仓库 / 真实日程；合成会话只在夹具里。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { constants, zstdCompressSync } from 'node:zlib';

import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('peerRoundtrip.test.mjs');

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const FIXTURE_ROOT = join(REPO_ROOT, '.tmp', 'b68', 'fixture');
const GIT_DIR = join(APP_ROOT, 'entry/src/main/resources/rawfile/git');
const ISO_PATH = join(GIT_DIR, 'isomorphic-git.js');
const BRIDGE_PATH = join(GIT_DIR, 'git-bridge.js');
const DOTS_DIST = join(REPO_ROOT, 'packages', 'dsh-dots', 'dist', 'chats');

const nodeRequire = createRequire(import.meta.url);

const peerExportPath = join(DOTS_DIST, 'peerExport.js');
const peerTabletPath = join(DOTS_DIST, 'peerTabletSessions.js');
const peerReadPath = join(DOTS_DIST, 'peerRead.js');
const pluginReady = existsSync(peerExportPath) && existsSync(peerTabletPath);
const peerExport = pluginReady ? await import(pathToFileURL(peerExportPath).href) : null;
const peerTablet = pluginReady ? await import(pathToFileURL(peerTabletPath).href) : null;
const peerRead = existsSync(peerReadPath) ? await import(pathToFileURL(peerReadPath).href) : null;

const DEVICE = 'tablet-01';
const OTHER = 'phone-b';
const GIT_ID = ['-c', 'user.name=b68rt', '-c', 'user.email=b68rt@localhost'];

const CHAT_ID = 'session-chat-rt1';
const DOTS_ID = 'session-dots-rt2';
const STANDARD_ID = 'session-standard-rt3';
const EFFECTIVE_STANDARD_ID = 'session-effstd-rt4';
const NOW = new Date('2026-12-16T00:00:00.000Z');

function sha256(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function frame(text) {
  // 每帧明文以 LF 结尾（与插件 peer-export 测试同一造法；JSONL 行分隔）。
  const body = text.endsWith('\n') ? text : `${text}\n`;
  return zstdCompressSync(Buffer.from(body, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
}

const headerLine = (id, preset) =>
  JSON.stringify({
    type: 'session', version: 4, id, agentPreset: preset,
    createdAt: 1700000000000, cwd: 'C:\\work\\proj', isSeeded: false, delegationDepth: 0
  });
const userLine = (text, seq = 1) =>
  JSON.stringify({ type: 'user/message', seq, time: 1700000001000 + seq, data: { role: 'user', content: [{ type: 'text', text }] }, surfaceOp: 'append' });
const assistantLine = (text = 'ack', seq = 2) =>
  JSON.stringify({ type: 'assistant/message', seq, time: 1700000002000 + seq, data: { message: { role: 'assistant', content: [{ type: 'text', text }] } }, surfaceOp: 'append' });
const titleLine = (title, seq = 3) =>
  JSON.stringify({ type: 'session/title', seq, time: 1700000003000, data: { title, source: { kind: 'fallback' } }, surfaceOp: 'append' });
const presetLine = (preset, seq = 4) =>
  JSON.stringify({ type: 'agent-preset/selected', seq, time: 1700000004000, data: { agentPreset: preset }, surfaceOp: 'append' });
const requestHeaderLine = (provider, model, seq = 5) =>
  JSON.stringify({ type: 'request/header', seq, time: 1700000005000, data: { header: { config: { provider, model } }, reason: 'initial' } });

async function writeSessionFile(sessionsRoot, sessionId, chunks, slug = '--work--') {
  const dir = join(sessionsRoot, slug, sessionId);
  mkdirSync(dir, { recursive: true });
  const buffer = Buffer.concat(chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : frame(chunk))));
  const file = join(dir, 'session.v4.jsonl.zstd');
  writeFileSync(file, buffer);
  return file;
}

function g(args, cwd) {
  return execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

function makeFixture(prefix) {
  mkdirSync(FIXTURE_ROOT, { recursive: true });
  const dir = mkdtempSync(join(FIXTURE_ROOT, prefix));
  tempDirs.push(dir);
  return dir;
}

// ------------------------------------------------------------------ 桥夹具

function createHost(repoRoot) {
  const waiters = new Map();
  let seq = 0;
  const host = {
    getRepoRoot: () => repoRoot.replace(/\\/g, '/'),
    fileExists: (p) => existsSync(p),
    readFileBase64: (p) => { try { return readFileSync(p).toString('base64'); } catch { return ''; } },
    writeFileBase64: (p, base64) => {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, Buffer.from(base64, 'base64'));
      return true;
    },
    mkdirp: (p) => { mkdirSync(p, { recursive: true }); return true; },
    readdir: (p) => JSON.stringify(readdirSync(p)),
    stat: (p) => {
      const s = statSync(p, { throwIfNoEntry: false });
      if (!s) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
      return JSON.stringify({ mode: s.mode, size: s.size, mtimeMs: s.mtimeMs, type: s.isDirectory() ? 'dir' : 'file' });
    },
    unlink: (p) => { try { rmSync(p, { force: true }); return true; } catch { return false; } },
    rename: (o, n) => { mkdirSync(dirname(n), { recursive: true }); rmSync(n, { force: true }); renameSync(o, n); return true; },
    httpRequest() {},
    onEvent(json) {
      const event = JSON.parse(json);
      const waiter = waiters.get(String(event.id));
      if (waiter) { waiters.delete(String(event.id)); waiter(event); }
    }
  };
  host.call = (bridge, op, args) => {
    const id = `rt${++seq}`;
    return new Promise((resolvePromise) => {
      waiters.set(id, resolvePromise);
      assert.equal(bridge.call(JSON.stringify({ id, op, args })), undefined, 'call 必须无返回值');
    });
  };
  return host;
}

function loadBridge(repoRoot) {
  const host = createHost(repoRoot);
  globalThis.dshGitHost = host;
  delete globalThis.DshGitBridge;
  globalThis.self = globalThis;
  nodeRequire(ISO_PATH);
  vm.runInThisContext(readFileSync(BRIDGE_PATH, 'utf8'), { filename: BRIDGE_PATH });
  return { host, bridge: globalThis.DshGitBridge };
}

const RT_CFG = {
  branch: 'main',
  deviceId: DEVICE,
  repoUrl: 'https://invalid.example/r.git',
  authorName: 'b68rt',
  authorEmail: 'b68rt@localhost'
};

/** 夹具：`<root>/files/git-repo`（App 工作副本） + `<root>/files/dsh-home`（内嵌宿主 DSH_HOME）。 */
async function setupLayout() {
  const root = makeFixture('peer-roundtrip-');
  const filesDir = join(root, 'files');
  const dshHome = join(filesDir, 'dsh-home');
  const sessionsRoot = join(dshHome, 'sessions');
  const stagingRoot = join(dshHome, 'peer-export');
  const repoRoot = join(filesDir, 'git-repo');
  mkdirSync(sessionsRoot, { recursive: true });
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(join(repoRoot, 'timeline'), { recursive: true });
  writeFileSync(join(repoRoot, 'timeline', 'schema.json'), '{"schemaVersion":2}\n');
  g(['init', '-b', 'main'], repoRoot);
  g(['add', '-A'], repoRoot);
  g(['commit', '-m', '[v2] init'], repoRoot);
  return { root, filesDir, dshHome, sessionsRoot, stagingRoot, repoRoot };
}

async function exportSessions(layout) {
  // 合成平板会话（只写夹具里的 sessions/）。
  const chatFile = await writeSessionFile(layout.sessionsRoot, CHAT_ID, [
    headerLine(CHAT_ID, 'chat'),
    titleLine('平板合成对话'),
    requestHeaderLine('prov-x', 'model-y'),
    userLine('平板端问题'),
    assistantLine('平板端回答')
  ]);
  const dotsFile = await writeSessionFile(layout.sessionsRoot, DOTS_ID, [
    headerLine(DOTS_ID, 'dots'),
    userLine('dots 提问')
  ]);
  const standardFile = await writeSessionFile(layout.sessionsRoot, STANDARD_ID, [
    headerLine(STANDARD_ID, 'standard'),
    userLine('standard 不该出现'),
    assistantLine('nope')
  ]);
  const effStdFile = await writeSessionFile(layout.sessionsRoot, EFFECTIVE_STANDARD_ID, [
    headerLine(EFFECTIVE_STANDARD_ID, 'chat'),
    userLine('后来切成 standard'),
    presetLine('standard'),
    assistantLine('不该出现')
  ]);
  const before = new Map();
  for (const file of [chatFile, dotsFile, standardFile, effStdFile]) {
    before.set(file, sha256(readFileSync(file, 'utf8')));
  }

  // 插件用 DSH_HOME 环境（内嵌宿主以 filesDir/dsh-home 作为 DSH_HOME）。
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = layout.dshHome;
  let result;
  try {
    result = await peerExport.runPeerExportStaging({ now: NOW });
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  }
  return { result, before, files: { chatFile, dotsFile, standardFile, effStdFile } };
}

function assertSessionsUnchanged(files, before) {
  for (const file of Object.values(files)) {
    assert.equal(sha256(readFileSync(file, 'utf8')), before.get(file), '导出/发布绝不改宿主会话文件');
  }
}

function expectedMetaFromStaged(staged, deviceId) {
  return JSON.stringify({
    schemaVersion: staged.schemaVersion,
    sessionId: staged.sessionId,
    ownerDeviceId: deviceId,
    ownerHost: 'tablet-embedded',
    agentPreset: staged.agentPreset,
    title: staged.title,
    createdAt: staged.createdAt,
    updatedAt: staged.updatedAt,
    messageCount: staged.messageCount,
    sha256: staged.sha256,
    workspaceName: staged.workspaceName,
    redactions: staged.redactions,
    ...(Object.prototype.hasOwnProperty.call(staged, 'model') ? { model: staged.model } : {})
  }) + '\n';
}

function listTree(dir, root = dir, out = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listTree(full, root, out);
    else out.push(full.slice(root.length + 1).replace(/\\/g, '/'));
  }
  return out.sort();
}

test('RT-00 前置：插件 dist/chats 的 peerExport + peerTabletSessions 存在', () => {
  assert.equal(pluginReady, true, '缺少 peerExport.js / peerTabletSessions.js（插件 lane 未产物化）');
});

test('RT-01 平板导出只暂存 chat/dots（standard 与有效 standard 不进暂存），宿主会话零改动', { skip: !pluginReady ? 'plugin dist missing' : false }, async () => {
  const layout = await setupLayout();
  const { result, before, files } = await exportSessions(layout);
  assert.equal(result.scanned, 4);
  assert.equal(result.staged, 2);
  assert.equal(result.skipped, 2);
  assert.equal(result.written, 2);
  assert.equal(existsSync(join(layout.stagingRoot, CHAT_ID, 'session.jsonl')), true);
  assert.equal(existsSync(join(layout.stagingRoot, CHAT_ID, 'staged.json')), true);
  assert.equal(existsSync(join(layout.stagingRoot, DOTS_ID, 'staged.json')), true);
  assert.equal(existsSync(join(layout.stagingRoot, STANDARD_ID)), false, 'standard 永不进暂存');
  assert.equal(existsSync(join(layout.stagingRoot, EFFECTIVE_STANDARD_ID)), false, '有效 standard 永不进暂存');
  // staged 键集合无 owner 字段
  for (const sid of [CHAT_ID, DOTS_ID]) {
    const staged = JSON.parse(readFileSync(join(layout.stagingRoot, sid, 'staged.json'), 'utf8'));
    assert.equal(Object.prototype.hasOwnProperty.call(staged, 'ownerDeviceId'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(staged, 'ownerHost'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(staged, 'deviceId'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(staged, 'lease'), false);
    const bytes = readFileSync(join(layout.stagingRoot, sid, 'session.jsonl'));
    assert.equal(sha256(bytes.toString('utf8')), staged.sha256);
    assert.equal(staged.sessionId, sid);
  }
  assertSessionsUnchanged(files, before);
  // 仓库里还没发布任何东西
  assert.equal(existsSync(join(layout.repoRoot, 'chat-sessions')), false);
  assert.equal(existsSync(join(layout.repoRoot, 'chats')), false);
});

test('RT-02 App 桥排水：chat-sessions/<own>/<sid> 规范 meta + 原字节 session；standard 不出现；幂等；插件契约可读', { skip: !pluginReady ? 'plugin dist missing' : false }, async () => {
  const layout = await setupLayout();
  const { before, files } = await exportSessions(layout);
  const { host, bridge } = loadBridge(layout.repoRoot);
  const call = (op, args = {}) => host.call(bridge, op, { ...RT_CFG, ...args });

  // 恶意/不支持 staged：schemaVersion 2 + 合法字节 → 拒绝且不写目标
  const badSid = 'session-bad-schema';
  const badText = headerLine(badSid, 'chat') + '\n' + userLine('bad') + '\n';
  const badStaged = {
    schemaVersion: 2, sessionId: badSid, agentPreset: 'chat', title: 'bad',
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), messageCount: 1,
    sha256: sha256(badText), workspaceName: 'work', redactions: 0
  };
  mkdirSync(join(layout.stagingRoot, badSid), { recursive: true });
  writeFileSync(join(layout.stagingRoot, badSid, 'session.jsonl'), badText);
  writeFileSync(join(layout.stagingRoot, badSid, 'staged.json'), JSON.stringify(badStaged) + '\n');

  const first = await call('v2Git', { op: 'peerPublish' });
  assert.equal(first.ok, true, `peerPublish 必须成功：${JSON.stringify(first.error)}`);
  const summary = JSON.parse(first.data.value);
  assert.deepEqual(summary.published, [CHAT_ID, DOTS_ID].sort());
  assert.deepEqual(summary.invalid, [{ sessionId: badSid, reason: 'bad-schema-version' }]);
  assert.deepEqual(summary.conflicts, []);
  assert.deepEqual(summary.incomplete, []);
  assert.equal(existsSync(join(layout.repoRoot, 'chat-sessions', DEVICE, badSid)), false);
  for (const excluded of [STANDARD_ID, EFFECTIVE_STANDARD_ID]) {
    assert.equal(existsSync(join(layout.repoRoot, 'chat-sessions', DEVICE, excluded)), false, `${excluded} 不得出现在仓库`);
  }
  assert.equal(existsSync(join(layout.repoRoot, 'chats')), false, 'PC chats/ 命名空间不得被触碰');
  assert.equal(existsSync(join(layout.repoRoot, 'chat-declarations')), false);
  assert.equal(existsSync(join(layout.repoRoot, 'chat-prompts')), false);
  assert.equal(existsSync(join(layout.repoRoot, 'chat-acks')), false);
  assert.deepEqual(readdirSync(join(layout.repoRoot, 'chat-sessions')), [DEVICE], '只写自己的命名空间');

  for (const sid of [CHAT_ID, DOTS_ID]) {
    const staged = JSON.parse(readFileSync(join(layout.stagingRoot, sid, 'staged.json'), 'utf8'));
    const stagedBytes = readFileSync(join(layout.stagingRoot, sid, 'session.jsonl'));
    const targetDir = join(layout.repoRoot, 'chat-sessions', DEVICE, sid);
    const metaText = readFileSync(join(targetDir, 'meta.json'), 'utf8');
    const sessionBytes = readFileSync(join(targetDir, 'session.jsonl'));
    assert.equal(metaText, expectedMetaFromStaged(staged, DEVICE), '规范 meta 字节（键序/紧凑/LF/owner 盖章）');
    assert.deepEqual(sessionBytes, stagedBytes, 'session 逐字节等于暂存投影');
    assert.equal(sha256(sessionBytes.toString('utf8')), staged.sha256);
    assert.deepEqual(readdirSync(targetDir).sort(), ['meta.json', 'session.jsonl']);
    // 插件契约只读解析（PC/平板共享同一解析规则）
    const parsed = peerTablet.parseTabletPeerRecord(metaText, sessionBytes, DEVICE, sid);
    assert.equal(parsed.ok, true, `插件契约必须接受该记录：${JSON.stringify(parsed)}`);
    assert.equal(parsed.session.id, sid);
    assert.equal(parsed.session.owner, 'tablet');
    assert.equal(parsed.session.ownerDeviceId, DEVICE);
    assert.equal(parsed.session.preset, sid === CHAT_ID ? 'chat' : 'dots');
    assert.equal(parsed.session.messages.length, sid === CHAT_ID ? 2 : 1);
    assert.equal(parsed.session.title, staged.title);
    // 篡改/额外键/坏 hash 的 typed 拒绝（读侧 fail-closed）
    assert.equal(peerTablet.parseTabletPeerRecord(metaText.replace('"schemaVersion":1', '"schemaVersion":2'), sessionBytes, DEVICE, sid).reason, 'bad-meta');
    assert.equal(peerTablet.parseTabletPeerRecord(metaText.replace('"ownerHost":"tablet-embedded",', '"ownerHost":"tablet-embedded","extra":1,'), sessionBytes, DEVICE, sid).reason, 'bad-meta');
    assert.equal(peerTablet.parseTabletPeerRecord(metaText, sessionBytes.toString('utf8').replace('"type":"session"', '"type":"not-session"'), DEVICE, sid).reason, 'hash-mismatch');
    assert.equal(peerTablet.parseTabletPeerRecord(metaText, sessionBytes, OTHER, sid).reason, 'bad-meta', 'ownerDeviceId 与期望不符');
  }

  // 幂等重发：不重写、字节/mtime 不变；坏暂存仍在报告 invalid
  const targetMeta = join(layout.repoRoot, 'chat-sessions', DEVICE, CHAT_ID, 'meta.json');
  const targetSession = join(layout.repoRoot, 'chat-sessions', DEVICE, CHAT_ID, 'session.jsonl');
  const metaMtime = statSync(targetMeta).mtimeMs;
  const sessionMtime = statSync(targetSession).mtimeMs;
  const second = JSON.parse((await call('v2Git', { op: 'peerPublish' })).data.value);
  assert.deepEqual(second.published, []);
  assert.deepEqual(second.unchanged, [CHAT_ID, DOTS_ID].sort());
  assert.deepEqual(second.invalid, [{ sessionId: badSid, reason: 'bad-schema-version' }]);
  assert.equal(statSync(targetMeta).mtimeMs, metaMtime, '幂等：不重写 meta');
  assert.equal(statSync(targetSession).mtimeMs, sessionMtime, '幂等：不重写 session');
  assert.equal(readFileSync(targetMeta, 'utf8'), expectedMetaFromStaged(JSON.parse(readFileSync(join(layout.stagingRoot, CHAT_ID, 'staged.json'), 'utf8')), DEVICE));

  // 提交 + 清理：清理仅在记录进入 HEAD 之后才删暂存；坏暂存保留。
  const paths = [CHAT_ID, DOTS_ID].flatMap((sid) => [
    `chat-sessions/${DEVICE}/${sid}/meta.json`,
    `chat-sessions/${DEVICE}/${sid}/session.jsonl`
  ]);
  const commit = await call('v2Git', { op: 'addCommit', paths: JSON.stringify(paths), message: '[v2] sync 0 days' });
  assert.equal(commit.ok, true, `提交必须成功：${JSON.stringify(commit.error)}`);
  const cleanup = JSON.parse((await call('v2Git', { op: 'peerPublishCleanup' })).data.value);
  assert.deepEqual(cleanup.removed, [CHAT_ID, DOTS_ID].sort());
  assert.equal(cleanup.kept.some((item) => item.sessionId === badSid && item.reason === 'invalid'), true);
  for (const sid of [CHAT_ID, DOTS_ID]) {
    assert.equal(existsSync(join(layout.stagingRoot, sid, 'staged.json')), false);
    assert.equal(existsSync(join(layout.stagingRoot, sid, 'session.jsonl')), false);
  }
  assert.equal(existsSync(join(layout.stagingRoot, badSid, 'staged.json')), true, '非法暂存不被清理');
  const tracked = g(['ls-tree', '-r', '--name-only', 'HEAD'], layout.repoRoot).trim().split('\n').sort();
  assert.deepEqual(tracked, ['timeline/schema.json', ...paths].sort());
  assert.equal(g(['status', '--porcelain'], layout.repoRoot).trim().includes('chat-sessions/'), false,
    '会话记录提交后，其文件不留在未跟踪/未提交态');
  assertSessionsUnchanged(files, before);
});

const peerReadSource = existsSync(peerReadPath) ? readFileSync(peerReadPath, 'utf8') : '';
const peerReadSupportsTablet = peerRead !== null &&
  /chat-sessions|CHAT_SESSIONS_DIR|parseTabletPeerRecord/.test(peerReadSource) &&
  typeof peerRead.readPeerSession === 'function' && peerRead.readPeerSession.length >= 2 &&
  typeof peerRead.listPeerSessions === 'function';

test('RT-03 peerRead PC 模式只读回读 chat-sessions（标准会话排除、坏记录不出现）', {
  skip: !peerReadSupportsTablet
    ? 'pending-plugin-read: dist/chats/peerRead.js 尚未支持 chat-sessions / readPeerSession(id, deviceId)'
    : (!pluginReady ? 'plugin dist missing' : false)
}, async () => {
  const layout = await setupLayout();
  await exportSessions(layout);
  const { host, bridge } = loadBridge(layout.repoRoot);
  const call = (op, args = {}) => host.call(bridge, op, { ...RT_CFG, ...args });
  const published = JSON.parse((await call('v2Git', { op: 'peerPublish' })).data.value);
  assert.deepEqual(published.published, [CHAT_ID, DOTS_ID].sort());
  // PC 模式腿：DSH_OHOS_APP_REPO_DIR 非空即内嵌宿主模式（只读 chats/，不扫 chat-sessions），
  // 所以必须先清掉所有 OHOS 环境；PC 根由 DSH_DOTS_REPO_ROOT（v2 工作根，仓库在其
  // git-repo/ 下）+ 隔离 DSH_HOME 指定，测试结束后恢复。
  const savedEnv = new Map();
  const rememberEnv = (key) => {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  };
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('DSH_OHOS_')) rememberEnv(key);
  }
  for (const key of ['DSH_OHOS_APP_REPO_DIR', 'DSH_DOTS_REPO_ROOT', 'DSH_DOTS_APP_FILES_DIR', 'DSH_HOME']) {
    rememberEnv(key);
  }
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('DSH_OHOS_')) delete process.env[key];
  }
  delete process.env.DSH_DOTS_APP_FILES_DIR;
  process.env.DSH_DOTS_REPO_ROOT = layout.filesDir;
  process.env.DSH_HOME = layout.dshHome;
  try {
    const listed = await peerRead.listPeerSessions(DEVICE);
    const ids = (listed.sessions || []).map((s) => s.id);
    assert.equal(ids.includes(CHAT_ID), true, `peerRead 列表必须含 ${CHAT_ID}：${JSON.stringify(ids)}`);
    assert.equal(ids.includes(DOTS_ID), true);
    assert.equal(ids.includes(STANDARD_ID), false);
    assert.equal(ids.includes(EFFECTIVE_STANDARD_ID), false);
    const read = await peerRead.readPeerSession(CHAT_ID, DEVICE);
    assert.equal(read.session.id, CHAT_ID);
    assert.equal(read.session.owner, 'tablet');
    assert.equal(read.session.messages.length, 2);
  } finally {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('RT-04 所有权/冲突：同 id 已在 chats/ 或别的设备命名空间 → App 拒绝发布并保留暂存；其它命名空间不被触碰', { skip: !pluginReady ? 'plugin dist missing' : false }, async () => {
  const layout = await setupLayout();
  const { before, files } = await exportSessions(layout);
  // 冲突：chats/<chatId> 与 chat-sessions/phone-b/<dotsId> 已存在（属于别的主体）。
  mkdirSync(join(layout.repoRoot, 'chats', CHAT_ID), { recursive: true });
  writeFileSync(join(layout.repoRoot, 'chats', CHAT_ID, 'meta.json'), '{"owner":"pc"}\n');
  mkdirSync(join(layout.repoRoot, 'chat-sessions', OTHER, DOTS_ID), { recursive: true });
  writeFileSync(join(layout.repoRoot, 'chat-sessions', OTHER, DOTS_ID, 'meta.json'), '{"owner":"other"}\n');
  const treeBeforeOther = listTree(join(layout.repoRoot, 'chat-sessions', OTHER));
  const { host, bridge } = loadBridge(layout.repoRoot);
  const call = (op, args = {}) => host.call(bridge, op, { ...RT_CFG, ...args });
  const summary = JSON.parse((await call('v2Git', { op: 'peerPublish' })).data.value);
  assert.deepEqual(summary.published, []);
  assert.deepEqual(summary.conflicts, [
    { sessionId: CHAT_ID, reason: 'chats-session-exists' },
    { sessionId: DOTS_ID, reason: 'other-device-session-exists' }
  ]);
  assert.equal(existsSync(join(layout.repoRoot, 'chat-sessions', DEVICE, CHAT_ID)), false, '绝不覆盖/绕过 PC chats 同 id');
  assert.equal(existsSync(join(layout.repoRoot, 'chat-sessions', DEVICE, DOTS_ID)), false, '绝不写别的设备的同 id');
  assert.deepEqual(listTree(join(layout.repoRoot, 'chat-sessions', OTHER)), treeBeforeOther, '别的设备命名空间零改动');
  assert.equal(readFileSync(join(layout.repoRoot, 'chats', CHAT_ID, 'meta.json'), 'utf8'), '{"owner":"pc"}\n');
  assert.equal(existsSync(join(layout.stagingRoot, CHAT_ID, 'staged.json')), true, '冲突时暂存保留');
  assert.equal(existsSync(join(layout.stagingRoot, DOTS_ID, 'staged.json')), true);
  assertSessionsUnchanged(files, before);
});
