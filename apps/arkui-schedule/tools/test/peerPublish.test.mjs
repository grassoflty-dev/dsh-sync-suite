#!/usr/bin/env node
/**
 * b68 Stage-2（平板 → PC 发布，App 侧）：
 *   A. 纯模型 `model/peerPublish.ts` 契约（staged 严格解析 / 最终 meta 规范字节 / 路径谓词 /
 *      幂等写计划 / 冲突 / 清理判定 / 转录字节校验）；
 *   B. 上传范围 `model/syncUploadScope.ts`：仅本机 deviceId 的
 *      `chat-sessions/<own>/<sessionId>/{meta.json,session.jsonl}` 可上传（原始字面量，不认别名）；
 *   C. 桥 `git-bridge.js`：`protectPathsFromJson` / `addCommit` 白名单只多这一种形状，
 *      `v2Git peerPublish` 在夹具仓库上排水、幂等、冲突/非法不写、部分目标可修复，
 *      `v2Git peerPublishCleanup` 只在记录已进 HEAD（调用点=push 成功）后才删暂存文件。
 *
 * 所有文件系统夹具都在仓库 `.tmp/b68/fixture/` 下（mkdtemp + 清理）；绝不碰真实仓库、
 * 真实 `~/.dsh` 或真实日程数据。合成记录只含测试文本。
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
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('peerPublish.test.mjs');

// 与其它纯模型测试同一解析钩子：把 tsc `.build` 的无扩展名相对 import 补成 `.js`。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error !== null && typeof error === 'object' &&
          error.code === 'ERR_MODULE_NOT_FOUND' &&
          specifier.startsWith('.') && !specifier.endsWith('.js')) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  }
});

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const FIXTURE_ROOT = join(REPO_ROOT, '.tmp', 'b68', 'fixture');
const GIT_DIR = join(APP_ROOT, 'entry/src/main/resources/rawfile/git');
const ISO_PATH = join(GIT_DIR, 'isomorphic-git.js');
const BRIDGE_PATH = join(GIT_DIR, 'git-bridge.js');
const nodeRequire = createRequire(import.meta.url);

const model = await import('../.build/model/peerPublish.js');
const uploadScope = await import('../.build/model/syncUploadScope.js');

const DEVICE = 'tablet-01';
const OTHER = 'phone-b';
const SID = 'session-abc123';
const DOTS_SID = 'session-dots-9';
const OTHER_SID = 'session-other-7';
const GIT_ID = ['-c', 'user.name=b68', '-c', 'user.email=b68@localhost'];

const SESSION_TEXT =
  '{"type":"session","version":4,"id":"session-abc123","agentPreset":"chat"}\n' +
  '{"type":"user/message","data":{"content":[{"type":"text","text":"hello 世界"}]}}\n' +
  '{"type":"assistant/message","data":{"message":{"content":[{"type":"text","text":"ack"}]}}}\n';
const DOTS_SESSION_TEXT =
  '{"type":"session","version":4,"id":"session-dots-9","agentPreset":"dots"}\n' +
  '{"type":"user/message","data":{"content":[{"type":"text","text":"dot question"}]}}\n';

function sha256(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

const SESSION_SHA = sha256(SESSION_TEXT);

function stagedOf(overrides = {}) {
  return {
    schemaVersion: 1,
    sessionId: SID,
    agentPreset: 'chat',
    title: '合成会话',
    createdAt: '2026-12-15T01:02:03.000Z',
    updatedAt: '2026-12-16T04:05:06.000Z',
    messageCount: 2,
    sha256: SESSION_SHA,
    workspaceName: 'workspace',
    redactions: 1,
    model: 'provider/model-x',
    ...overrides
  };
}

function expectedMetaText(overrides = {}) {
  const s = stagedOf(overrides);
  return JSON.stringify({
    schemaVersion: 1,
    sessionId: s.sessionId,
    ownerDeviceId: DEVICE,
    ownerHost: 'tablet-embedded',
    agentPreset: s.agentPreset,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: s.messageCount,
    sha256: s.sha256,
    workspaceName: s.workspaceName,
    redactions: s.redactions,
    ...(Object.prototype.hasOwnProperty.call(s, 'model') ? { model: s.model } : {})
  }) + '\n';
}

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响结论
    }
  }
});

function makeFixture(prefix) {
  mkdirSync(FIXTURE_ROOT, { recursive: true });
  const dir = mkdtempSync(join(FIXTURE_ROOT, prefix));
  tempDirs.push(dir);
  return dir;
}

function g(args, cwd) {
  return execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// ------------------------------------------------------------------ 桥夹具（假宿主 + 真 git 仓库）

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
    const id = `t${++seq}`;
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

const CFG = {
  branch: 'main',
  deviceId: DEVICE,
  repoUrl: 'https://invalid.example/r.git',
  authorName: 'b68',
  authorEmail: 'b68@localhost'
};

function repoFixture() {
  const dir = makeFixture('peer-publish-');
  const filesDir = join(dir, 'files');
  const repoRoot = join(filesDir, 'git-repo');
  const staging = join(filesDir, 'dsh-home', 'peer-export');
  mkdirSync(repoRoot, { recursive: true });
  mkdirSync(staging, { recursive: true });
  mkdirSync(join(repoRoot, 'timeline'), { recursive: true });
  writeFileSync(join(repoRoot, 'timeline', 'schema.json'), '{"schemaVersion":2}\n');
  g(['init', '-b', 'main'], repoRoot);
  g(['add', '-A'], repoRoot);
  g(['commit', '-m', '[v2] init'], repoRoot);
  const { host, bridge } = loadBridge(repoRoot);
  const call = (op, args = {}) => host.call(bridge, op, { ...CFG, ...args });
  return { dir, filesDir, repoRoot, staging, call, host, bridge };
}

function writeStaging(stagingRoot, sid, record, sessionText, parts = {}) {
  const dir = join(stagingRoot, sid);
  mkdirSync(dir, { recursive: true });
  if (parts.session !== false) writeFileSync(join(dir, 'session.jsonl'), sessionText);
  if (parts.staged !== false) writeFileSync(join(dir, 'staged.json'), JSON.stringify(record) + '\n');
  return dir;
}

function readJsonlSummary(event) {
  assert.equal(event.ok, true, `桥调用必须成功：${JSON.stringify(event.error)}`);
  return JSON.parse(event.data.value);
}

// ================================================================== A. 纯模型契约

describe('A. peerPublish 纯模型：staged 严格契约与规范 meta', () => {
  test('PP-01 合法 staged → 规范 meta 文本（键序固定、紧凑 JSON + 单 LF、owner 盖章、sha 保留）', () => {
    const parsed = model.parsePeerStagedText(JSON.stringify(stagedOf()) + '\n', SID);
    assert.equal(parsed.ok, true, `合法 staged 必须通过：${JSON.stringify(parsed)}`);
    assert.equal(parsed.record.agentPreset, 'chat');
    assert.equal(parsed.record.model, 'provider/model-x');
    const text = model.buildPeerMetaText(parsed.record, DEVICE);
    assert.equal(text, expectedMetaText());
    assert.equal(text.endsWith('\n'), true);
    assert.equal(text.slice(0, -1).includes('\n'), false, '必须紧凑单行');
    assert.equal(text, `${JSON.stringify(JSON.parse(text))}\n`, '逐字节规范化');
    // 键序：owner 字段在 sessionId 之后、agentPreset 之前。
    const keys = Object.keys(JSON.parse(text));
    assert.deepEqual(keys, [
      'schemaVersion', 'sessionId', 'ownerDeviceId', 'ownerHost', 'agentPreset', 'title',
      'createdAt', 'updatedAt', 'messageCount', 'sha256', 'workspaceName', 'redactions', 'model'
    ]);
  });

  test('PP-02 可选 model：缺省时最终 meta 不出现 model 键；出现时必须为 string', () => {
    const noModel = stagedOf();
    delete noModel.model;
    const parsed = model.parsePeerStagedText(JSON.stringify(noModel), SID);
    assert.equal(parsed.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.record, 'model'), false);
    const text = model.buildPeerMetaText(parsed.record, DEVICE);
    assert.equal(text, expectedMetaText({ model: undefined }));
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(text), 'model'), false);
    assert.equal(model.buildPeerMetaText({ ...noModel, model: 42 }, DEVICE), null, 'model 非 string 拒绝');
    assert.equal(model.parsePeerStagedText(JSON.stringify({ ...noModel, model: 42 }), SID).reason, 'bad-model');
  });

  test('PP-03 缺键 / 多键（ownerDeviceId/ownerHost/deviceId/lease/未知）一律拒绝且原因是静态码', () => {
    for (const key of ['title', 'messageCount', 'sha256', 'redactions', 'workspaceName', 'createdAt', 'updatedAt']) {
      const record = stagedOf();
      delete record[key];
      const result = model.parsePeerStagedText(JSON.stringify(record), SID);
      assert.equal(result.ok, false, `缺 ${key} 必须拒绝`);
      assert.equal(result.reason, 'missing-key');
    }
    for (const extra of [
      { ownerDeviceId: DEVICE },
      { ownerHost: 'tablet-embedded' },
      { deviceId: DEVICE },
      { lease: null },
      { cwd: 'C:/secret/path' },
      { unknownKey: 1 }
    ]) {
      const result = model.parsePeerStagedText(JSON.stringify({ ...stagedOf(), ...extra }), SID);
      assert.equal(result.ok, false, `多余键 ${Object.keys(extra)[0]} 必须拒绝`);
      assert.equal(result.reason, 'extra-key');
      assert.equal(JSON.stringify(result).includes('secret'), false, '失败结果不得带出内容/路径');
    }
  });

  test('PP-04 schemaVersion / preset / 字段类型 / 数量字段严格校验（standard 永不通过）', () => {
    const cases = [
      [{ schemaVersion: 2 }, 'bad-schema-version'],
      [{ schemaVersion: '1' }, 'bad-schema-version'],
      [{ agentPreset: 'standard' }, 'bad-preset'],
      [{ agentPreset: 'CHAT' }, 'bad-preset'],
      [{ agentPreset: 'other' }, 'bad-preset'],
      [{ title: 7 }, 'bad-title'],
      [{ createdAt: 1700000000000 }, 'bad-created-at'],
      [{ updatedAt: null }, 'bad-updated-at'],
      [{ messageCount: -1 }, 'bad-message-count'],
      [{ messageCount: 1.5 }, 'bad-message-count'],
      [{ messageCount: '2' }, 'bad-message-count'],
      [{ redactions: -1 }, 'bad-redactions'],
      [{ redactions: 0.5 }, 'bad-redactions'],
      [{ sha256: 'A'.repeat(64) }, 'bad-sha256'],
      [{ sha256: 'a'.repeat(63) }, 'bad-sha256'],
      [{ workspaceName: 1 }, 'bad-workspace-name'],
      [{ sessionId: 'other-session' }, 'bad-session-id-mismatch'],
      [{ sessionId: '../escape' }, 'bad-session-id']
    ];
    for (const [patch, reason] of cases) {
      const result = model.parsePeerStagedText(JSON.stringify(stagedOf(patch)), SID);
      assert.equal(result.ok, false, `必须拒绝：${JSON.stringify(patch)}`);
      assert.equal(result.reason, reason, `原因不符：${JSON.stringify(patch)} → ${JSON.stringify(result)}`);
    }
    assert.equal(model.parsePeerStagedText('not json', SID).reason, 'bad-json');
    assert.equal(model.parsePeerStagedText('[]', SID).reason, 'not-object');
    assert.equal(model.parsePeerStagedText('null', SID).reason, 'not-object');
    assert.equal(model.parsePeerStagedText(JSON.stringify(stagedOf()), '../bad').reason, 'bad-session-id');
  });

  test('PP-05 session.jsonl 字节校验：非空 / 结尾 LF / sha 一致 / 首行 header id 匹配', () => {
    const record = stagedOf();
    assert.equal(model.validatePeerSessionText(SESSION_TEXT, record), 'ok');
    assert.equal(model.validatePeerSessionText('', record), 'empty-transcript');
    assert.equal(model.validatePeerSessionText(SESSION_TEXT.slice(0, -1), record), 'missing-final-lf');
    const tampered = SESSION_TEXT.replace('hello', 'HELLO');
    assert.equal(model.validatePeerSessionText(tampered, record), 'hash-mismatch');
    const wrongId = SESSION_TEXT.replace('"id":"session-abc123"', '"id":"session-other"');
    const wrongIdRecord = stagedOf({ sha256: sha256(wrongId) });
    assert.equal(model.validatePeerSessionText(wrongId, wrongIdRecord), 'bad-header');
    const noHeader = '{"type":"user/message","data":{}}\n';
    const noHeaderRecord = stagedOf({ sha256: sha256(noHeader) });
    assert.equal(model.validatePeerSessionText(noHeader, noHeaderRecord), 'bad-header');
  });

  test('PP-06 设备标识 / sessionId / 本机路径谓词（原始字面量，拒绝别名、穿越、跨设备、临时残留）', () => {
    assert.equal(model.isSafePeerDeviceId(DEVICE), true);
    assert.equal(model.isSafePeerDeviceId('Tablet'), false);
    assert.equal(model.isSafePeerDeviceId(''), false);
    assert.equal(model.isSafePeerDeviceId('a'.repeat(33)), false);
    assert.equal(model.isSafePeerSessionId(SID), true);
    assert.equal(model.isSafePeerSessionId('.'), false);
    assert.equal(model.isSafePeerSessionId('..'), false);
    assert.equal(model.isSafePeerSessionId('a/b'), false);
    assert.equal(model.isSafePeerSessionId('a\\b'), false);
    assert.equal(model.isSafePeerSessionId('a'.repeat(201)), false);
    assert.equal(model.isSafePeerSessionId('has space'), false);

    const ownMeta = `chat-sessions/${DEVICE}/${SID}/meta.json`;
    const ownSession = `chat-sessions/${DEVICE}/${SID}/session.jsonl`;
    assert.equal(model.isOwnPeerSessionPath(ownMeta, DEVICE), true);
    assert.equal(model.isOwnPeerSessionPath(ownSession, DEVICE), true);
    assert.equal(model.isOwnPeerSessionPath(ownMeta, OTHER), false, '别的设备命名空间');
    assert.equal(model.isOwnPeerSessionPath(ownMeta, 'BAD'), false);
    assert.equal(model.isOwnPeerSessionPath(ownMeta, ''), false);
    const rejects = [
      `chat-sessions/${OTHER}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/extra.txt`,
      `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl.bak`,
      `chat-sessions/${DEVICE}/${SID}/.tmp-x`,
      `chat-sessions/${DEVICE}/.tmp-abc/meta.json`,
      `chat-sessions/${DEVICE}/.bak-abc/meta.json`,
      `chat-sessions/${DEVICE}/foo.bak/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/meta.json/x`,
      `chat-sessions/${DEVICE}/../${OTHER}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/..`,
      `chat-sessions/${DEVICE}/${SID}/./meta.json`,
      `chat-sessions//${DEVICE}/${SID}/meta.json`,
      `chat-sessions\\${DEVICE}\\${SID}\\meta.json`,
      `/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `C:/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chats/${SID}/meta.json`,
      `chats/${SID}/session.jsonl`,
      `chats/index.jsonl`,
      `chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json`,
      `chat-declarations/tab-0123456789abcdef.json`,
      `devices/${DEVICE}/open.jsonl`,
      `chat-sessions/${DEVICE}/./meta.json`,
      `chat-sessions/${DEVICE}/${SID}/meta.json `,
      ` ${ownMeta}`,
      ''
    ];
    for (const path of rejects) {
      assert.equal(model.isOwnPeerSessionPath(path, DEVICE), false, `必须拒绝：${JSON.stringify(path)}`);
    }
    assert.equal(model.peerSessionDirRelativePath(DEVICE, SID), `chat-sessions/${DEVICE}/${SID}`);
    assert.equal(model.peerSessionFileRelativePath(DEVICE, SID, 'meta.json'), ownMeta);
    assert.equal(model.peerSessionFileRelativePath(DEVICE, SID, 'session.jsonl'), ownSession);
    assert.equal(model.peerSessionFileRelativePath(DEVICE, SID, 'extra.txt'), null);
    assert.equal(model.peerSessionFileRelativePath('BAD', SID, 'meta.json'), null);
    assert.equal(model.peerSessionFileRelativePath(DEVICE, '..', 'meta.json'), null);
  });

  test('PP-07 幂等写计划：相同字节 no-op；缺失/不同则写 session 先于 meta；非法不写', () => {
    const record = stagedOf();
    const canonical = expectedMetaText();
    const same = model.planPeerPublishWrite(record, SESSION_TEXT, DEVICE, {
      sessionText: SESSION_TEXT,
      metaText: canonical
    });
    assert.equal(same.action, 'unchanged');
    assert.equal(same.needsSession, false);
    assert.equal(same.needsMeta, false);

    const fresh = model.planPeerPublishWrite(record, SESSION_TEXT, DEVICE, { sessionText: null, metaText: null });
    assert.equal(fresh.action, 'write');
    assert.equal(fresh.needsSession, true);
    assert.equal(fresh.needsMeta, true);
    assert.equal(fresh.metaText, canonical);

    // 崩溃窗口：目标目录有 session.jsonl、没 meta.json → 视为不完整，重写/补齐。
    const repair = model.planPeerPublishWrite(record, SESSION_TEXT, DEVICE, {
      sessionText: SESSION_TEXT,
      metaText: null
    });
    assert.equal(repair.action, 'write');
    assert.equal(repair.needsSession, false);
    assert.equal(repair.needsMeta, true);

    const stale = model.planPeerPublishWrite(record, SESSION_TEXT, DEVICE, {
      sessionText: SESSION_TEXT,
      metaText: canonical.replace('合成会话', '旧标题')
    });
    assert.equal(stale.action, 'write');
    assert.equal(stale.needsSession, false);
    assert.equal(stale.needsMeta, true);

    const changedSession = SESSION_TEXT.replace('hello', 'hello2');
    const changedRecord = stagedOf({ sha256: sha256(changedSession) });
    const update = model.planPeerPublishWrite(changedRecord, changedSession, DEVICE, {
      sessionText: SESSION_TEXT,
      metaText: canonical
    });
    assert.equal(update.action, 'write');
    assert.equal(update.needsSession, true);
    assert.equal(update.needsMeta, true);

    const badPreset = model.planPeerPublishWrite({ ...record, agentPreset: 'standard' }, SESSION_TEXT, DEVICE, {
      sessionText: null,
      metaText: null
    });
    assert.equal(badPreset.action, 'invalid');
    const badHash = model.planPeerPublishWrite(record, SESSION_TEXT.replace('ack', 'ACK'), DEVICE, {
      sessionText: null,
      metaText: null
    });
    assert.equal(badHash.action, 'invalid');
    const badDevice = model.planPeerPublishWrite(record, SESSION_TEXT, 'BAD', {
      sessionText: null,
      metaText: null
    });
    assert.equal(badDevice.action, 'invalid');
  });

  test('PP-08 冲突判定：chats/<id> 或其它设备命名空间同 id 一律冲突，本机命名空间不算', () => {
    assert.equal(model.peerConflictOf(SID, DEVICE, [SID], {}), 'chats-session-exists');
    assert.equal(model.peerConflictOf(SID, DEVICE, ['other'], { [OTHER]: [SID] }), 'other-device-session-exists');
    assert.equal(model.peerConflictOf(SID, DEVICE, ['other'], { [OTHER]: ['x'] }), null);
    assert.equal(model.peerConflictOf(SID, DEVICE, ['other'], { [DEVICE]: [SID] }), null, '本机命名空间不算冲突');
    assert.equal(model.peerConflictOf(SID, DEVICE, [], {}), null);
    assert.equal(model.peerConflictOf(SID, DEVICE, ['other'], { [OTHER]: [SID], [DEVICE]: [SID] }), 'other-device-session-exists');
  });

  test('PP-09 清理判定：只有 pushed + 已提交 HEAD + 字节一致三者同时成立才删暂存', () => {
    assert.equal(model.peerCleanupDecision(true, true, true), 'remove-staging');
    assert.equal(model.peerCleanupDecision(false, true, true), 'keep-staging');
    assert.equal(model.peerCleanupDecision(true, false, true), 'keep-staging');
    assert.equal(model.peerCleanupDecision(true, true, false), 'keep-staging');
    assert.equal(model.peerCleanupDecision(false, false, false), 'keep-staging');
  });
});

// ================================================================== B. 上传范围

describe('B. syncUploadScope：只多出本机 chat-sessions 两个文件形状', () => {
  test('US-01 isUploadableTimelinePath：仅本机 deviceId 的 meta/session 可上传，原有规则不变', () => {
    const ownMeta = `chat-sessions/${DEVICE}/${SID}/meta.json`;
    const ownSession = `chat-sessions/${DEVICE}/${SID}/session.jsonl`;
    assert.equal(uploadScope.isUploadableTimelinePath(ownMeta, DEVICE), true);
    assert.equal(uploadScope.isUploadableTimelinePath(ownSession, DEVICE), true);
    assert.equal(uploadScope.isUploadableTimelinePath(ownMeta, OTHER), false, '别的设备不可上传');
    assert.equal(uploadScope.isUploadableTimelinePath(ownMeta, ''), false);
    assert.equal(uploadScope.isUploadableTimelinePath(ownMeta, undefined), false, '未配置本机 deviceId 时 fail-closed');
    for (const path of [
      `chat-sessions/${DEVICE}/${SID}/extra.txt`,
      `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl.bak`,
      `chat-sessions/${DEVICE}/.tmp-abc/meta.json`,
      `chat-sessions/${OTHER}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/meta.json/`,
      `chat-sessions/${DEVICE}//${SID}/meta.json`,
      `chat-sessions/${DEVICE}/../${OTHER}/${SID}/meta.json`,
      `chat-sessions\\${DEVICE}\\${SID}\\meta.json`,
      `/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `C:/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chats/${SID}/meta.json`,
      `chats/${SID}/session.jsonl`,
      `devices/${DEVICE}/open.jsonl`,
      `timeline/2026-12-16/records.json.tmp-1`
    ]) {
      assert.equal(uploadScope.isUploadableTimelinePath(path, DEVICE), false, `必须不可上传：${JSON.stringify(path)}`);
    }
    // 既有规则保持
    assert.equal(uploadScope.isUploadableTimelinePath('timeline/2026-12-16/records.json', DEVICE), true);
    assert.equal(uploadScope.isUploadableTimelinePath('timeline/schema.json', DEVICE), true);
    assert.equal(uploadScope.isUploadableTimelinePath('chats/index.jsonl', DEVICE), true);
    assert.equal(uploadScope.isUploadableTimelinePath('chat-declarations/tab-0123456789abcdef.json', DEVICE), true);
    assert.equal(uploadScope.isUploadableTimelinePath('chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json', DEVICE), true);
  });

  test('US-02 模块级本机 deviceId（.ets configure 注入路径）：配置后默认接受本机、切换后拒绝旧命名空间', () => {
    uploadScope.configurePeerUploadDeviceId(DEVICE);
    try {
      assert.equal(uploadScope.isUploadableTimelinePath(`chat-sessions/${DEVICE}/${SID}/meta.json`), true);
      assert.equal(uploadScope.isUploadableTimelinePath(`chat-sessions/${OTHER}/${SID}/meta.json`), false);
      assert.equal(uploadScope.partitionDirtyPaths([`chat-sessions/${DEVICE}/${SID}/meta.json`]).uploadable.length, 1);
      uploadScope.configurePeerUploadDeviceId(OTHER);
      assert.equal(uploadScope.isUploadableTimelinePath(`chat-sessions/${DEVICE}/${SID}/meta.json`), false,
        '设备标识轮换后旧命名空间只读');
      assert.equal(uploadScope.isUploadableTimelinePath(`chat-sessions/${OTHER}/${SID}/meta.json`), true);
    } finally {
      uploadScope.configurePeerUploadDeviceId('');
    }
  });

  test('US-03 partitionDirtyPaths：本机 chat-sessions 归 uploadable；跨设备/别名/残留归 notUploadable 且不丢计数', () => {
    const ownMeta = `chat-sessions/${DEVICE}/${SID}/meta.json`;
    const ownSession = `chat-sessions/${DEVICE}/${SID}/session.jsonl`;
    const otherMeta = `chat-sessions/${OTHER}/${OTHER_SID}/meta.json`;
    const alias = `chat-sessions/${DEVICE}//${SID}/meta.json`;
    const tmp = `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`;
    const split = uploadScope.partitionDirtyPaths(
      [ownSession, ownMeta, otherMeta, alias, tmp, 'timeline/2026-12-16/records.json'],
      DEVICE
    );
    // 与既有窄例外同口径：全量里存在合法字面量时，归一化同形的别名被忽略（不算可上传、
    // 也不占计数；不能压制合法字面量）；只有别名时它照旧进 notUploadable。
    assert.deepEqual(split.uploadable, [ownSession, ownMeta, 'timeline/2026-12-16/records.json']);
    assert.deepEqual(split.notUploadable, [otherMeta, tmp]);
    // 字面量优先：别名先到不得压制后到的合法路径
    const aliasFirst = uploadScope.partitionDirtyPaths([alias, ownMeta], DEVICE);
    assert.deepEqual(aliasFirst.uploadable, [ownMeta]);
    assert.deepEqual(aliasFirst.notUploadable, []);
    const literalFirst = uploadScope.partitionDirtyPaths([ownMeta, alias], DEVICE);
    assert.deepEqual(literalFirst.uploadable, [ownMeta]);
    assert.deepEqual(literalFirst.notUploadable, []);
    // 只有别名（没有合法字面量）时按不可上传计数，且别名之间去重不丢计数
    const onlyAlias = uploadScope.partitionDirtyPaths([alias, alias], DEVICE);
    assert.deepEqual(onlyAlias.uploadable, []);
    assert.deepEqual(onlyAlias.notUploadable, [alias]);
    assert.equal(uploadScope.notUploadableCount([ownMeta, alias], DEVICE), 0);
    assert.equal(uploadScope.notUploadableCount([alias, otherMeta], DEVICE), 2);
  });

  test('US-04 stagePathsForCycle：脏的本机 chat-sessions 路径总随周期提交（不受 days 限制）；跨设备/别名不提交', () => {
    uploadScope.configurePeerUploadDeviceId(DEVICE);
    try {
      const ownMeta = `chat-sessions/${DEVICE}/${SID}/meta.json`;
      const ownSession = `chat-sessions/${DEVICE}/${SID}/session.jsonl`;
      const otherMeta = `chat-sessions/${OTHER}/${OTHER_SID}/meta.json`;
      const alias = `chat-sessions/${DEVICE}//${SID}/meta.json`;
      const tmp = `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`;
      const dirty = [otherMeta, alias, ownMeta, tmp, ownSession, 'devices/x/open.jsonl'];
      const staged = uploadScope.stagePathsForCycle([], dirty, []);
      assert.deepEqual(staged, [ownMeta, ownSession]);
      assert.equal(uploadScope.daysInStageSet(staged), 0, '不改变 [v2] sync <n> days 的日数');
      assert.deepEqual(uploadScope.stagePathsForCycle([alias, otherMeta], [ownMeta], []), [ownMeta]);
      // changed 路径里的别名/跨设备也拒绝
      assert.deepEqual(uploadScope.stagePathsForCycle([otherMeta, alias, ownMeta], undefined, []), [ownMeta]);
    } finally {
      uploadScope.configurePeerUploadDeviceId('');
    }
  });
});

// ================================================================== C. 桥白名单 + 端到端发布

describe('C. 桥：白名单与发布/清理', () => {
  test('BW-01 protectPathsFromJson：只保护本机 deviceId 的 chat-sessions 两个形状，既有三类不变', () => {
    const fx = repoFixture();
    const protect = globalThis.DshGitBridge.internals.protectPathsFromJson;
    const own = [
      `chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl`
    ];
    const keepExisting = [
      'timeline/2026-12-16/records.json',
      'chat-declarations/tab-0123456789abcdef.json',
      'chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json'
    ];
    const rejects = [
      `chat-sessions/${OTHER}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/extra.txt`,
      `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl.bak`,
      `chat-sessions/${DEVICE}/.tmp-x/meta.json`,
      `chat-sessions/${DEVICE}/../${OTHER}/${SID}/meta.json`,
      `chat-sessions\\${DEVICE}\\${SID}\\meta.json`,
      `/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `C:/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chats/index.jsonl`,
      `chats/${SID}/meta.json`,
      `chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json.bak`,
      `devices/${DEVICE}/open.jsonl`,
      `timeline/../chat-sessions/${DEVICE}/${SID}/meta.json`,
      ''
    ];
    assert.deepEqual(protect(JSON.stringify([...own, ...keepExisting, ...rejects]), DEVICE), [...own, ...keepExisting]);
    // 无 deviceId / 别的 deviceId：chat-sessions 一个都不保护，既有三类照旧。
    assert.deepEqual(protect(JSON.stringify([...own, ...keepExisting]), undefined), keepExisting);
    assert.deepEqual(protect(JSON.stringify([...own, ...keepExisting]), OTHER), keepExisting);
    assert.deepEqual(protect(JSON.stringify([...own, ...keepExisting]), 'BAD'), keepExisting);
    // 桥内纯谓词与 TS 纯模型同一口径
    const matrix = [...own, ...rejects, ...keepExisting];
    for (const path of matrix) {
      assert.equal(
        globalThis.DshGitBridge.internals.isOwnPeerSessionPath(path, DEVICE),
        model.isOwnPeerSessionPath(path, DEVICE),
        `谓词不一致：${JSON.stringify(path)}`
      );
    }
  });

  test('BW-03 桥纯函数与 TS 模型对拍：谓词 / sha256 / 规范 meta / staged 原因码逐项一致', () => {
    repoFixture();
    const internals = globalThis.DshGitBridge.internals;
    assert.equal(internals.peerSha256Hex(Buffer.from(SESSION_TEXT, 'utf8')), SESSION_SHA);
    assert.equal(internals.peerSha256Hex(Buffer.from('', 'utf8')),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    const parsed = model.parsePeerStagedText(JSON.stringify(stagedOf()), SID);
    assert.equal(parsed.ok, true);
    for (const [label, record, expected] of [
      ['valid', stagedOf(), ''],
      ['extra', { ...stagedOf(), ownerDeviceId: DEVICE }, 'extra-key'],
      ['standard', { ...stagedOf(), agentPreset: 'standard' }, 'bad-preset'],
      ['schema', { ...stagedOf(), schemaVersion: 2 }, 'bad-schema-version'],
      ['missing', (() => { const r = stagedOf(); delete r.title; return r; })(), 'missing-key'],
      ['bad-sha', { ...stagedOf(), sha256: 'A'.repeat(64) }, 'bad-sha256'],
      ['bad-count', { ...stagedOf(), messageCount: -1 }, 'bad-message-count'],
      ['bad-model', { ...stagedOf(), model: 5 }, 'bad-model']
    ]) {
      const text = JSON.stringify(record);
      const bridgeResult = internals.parsePeerStagedForBridge(text, SID);
      if (expected === '') {
        assert.equal(bridgeResult.ok, true, `${label}: bridge 必须接受`);
        assert.equal(internals.peerMetaTextOf(bridgeResult.staged, DEVICE), model.buildPeerMetaText(parsed.record, DEVICE),
          '桥与 TS 模型的规范 meta 文本必须逐字节一致');
      } else {
        assert.equal(bridgeResult.ok, false, `${label}: bridge 必须拒绝`);
        assert.equal(bridgeResult.reason, expected, `${label}: bridge 原因码`);
        assert.equal(model.parsePeerStagedText(text, SID).reason, expected, `${label}: TS 原因码`);
      }
    }
    // 谓词矩阵逐项一致（桥 vs 模型）
    const paths = [
      `chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl`,
      `chat-sessions/${OTHER}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/extra.txt`,
      `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`,
      `chat-sessions/${DEVICE}/.tmp-x/meta.json`,
      `chat-sessions/${DEVICE}/../${OTHER}/${SID}/meta.json`,
      `chat-sessions\\${DEVICE}\\${SID}\\meta.json`,
      `/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `C:/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chats/index.jsonl`,
      ''
    ];
    for (const path of paths) {
      assert.equal(internals.isOwnPeerSessionPath(path, DEVICE), model.isOwnPeerSessionPath(path, DEVICE), path);
      assert.equal(internals.isOwnPeerSessionPath(path, 'BAD'), model.isOwnPeerSessionPath(path, 'BAD'), path);
    }
  });

  test('BW-02 addCommit：接受本机 chat-sessions 的 meta/session；跨设备/额外文件/临时残留/其它命名空间一律拒绝', async () => {
    const fx = repoFixture();
    const ownMeta = `chat-sessions/${DEVICE}/${SID}/meta.json`;
    const ownSession = `chat-sessions/${DEVICE}/${SID}/session.jsonl`;
    mkdirSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID), { recursive: true });
    writeFileSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID, 'meta.json'), expectedMetaText());
    writeFileSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID, 'session.jsonl'), SESSION_TEXT);
    const ok = await fx.call('v2Git', {
      op: 'addCommit', paths: JSON.stringify([ownMeta, ownSession]), message: '[v2] sync 0 days'
    });
    assert.equal(ok.ok, true, `合法本机会话文件必须可提交：${JSON.stringify(ok.error)}`);
    assert.equal(g(['show', `HEAD:${ownMeta}`], fx.repoRoot), expectedMetaText());
    assert.equal(g(['show', `HEAD:${ownSession}`], fx.repoRoot), SESSION_TEXT);

    const rejects = [
      `chat-sessions/${OTHER}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/extra.txt`,
      `chat-sessions/${DEVICE}/${SID}/meta.json.tmp-1`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl.bak`,
      `chat-sessions/${DEVICE}/.tmp-abc/meta.json`,
      `chat-sessions/${DEVICE}/../${OTHER}/${SID}/meta.json`,
      `chat-sessions\\${DEVICE}\\${SID}\\meta.json`,
      `/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `C:/chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}//${SID}/meta.json`,
      `chats/${SID}/meta.json`,
      `chats/index.jsonl.tmp-1`,
      `chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json.bak`,
      `devices/${DEVICE}/open.jsonl`,
      `../chat-sessions/${DEVICE}/${SID}/meta.json`
    ];
    for (const path of rejects) {
      const result = await fx.call('v2Git', { op: 'addCommit', paths: JSON.stringify([path]), message: '[v2] sync 0 days' });
      assert.equal(result.ok, false, `必须拒绝越界路径：${path}`);
      assert.match(String(result.error && result.error.message), /越界/, `typed 错误必须点明越界：${path}`);
    }
  });

  test('BP-01 peerPublish：把合法暂存写进 chat-sessions/<own>/<sid>/（规范 meta + 原字节 session），幂等', async () => {
    const fx = repoFixture();
    writeStaging(fx.staging, SID, stagedOf(), SESSION_TEXT);
    const first = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(first.published, [SID]);
    assert.deepEqual(first.unchanged, []);
    assert.deepEqual(first.conflicts, []);
    assert.deepEqual(first.invalid, []);
    assert.deepEqual(first.incomplete, []);
    const targetDir = join(fx.repoRoot, 'chat-sessions', DEVICE, SID);
    assert.equal(readFileSync(join(targetDir, 'meta.json'), 'utf8'), expectedMetaText());
    assert.equal(readFileSync(join(targetDir, 'session.jsonl'), 'utf8'), SESSION_TEXT);
    assert.deepEqual(readdirSync(targetDir).sort(), ['meta.json', 'session.jsonl'], '不得留下 tmp');
    // 暂存还在（清理属于 push 成功之后的单独一步）
    assert.equal(existsSync(join(fx.staging, SID, 'staged.json')), true);
    assert.equal(existsSync(join(fx.staging, SID, 'session.jsonl')), true);
    // 只写了本机命名空间：chats/、其它命名空间、timeline 等未变
    assert.equal(existsSync(join(fx.repoRoot, 'chats')), false);
    assert.deepEqual(readdirSync(join(fx.repoRoot, 'chat-sessions')), [DEVICE]);
    const metaMtime = statSync(join(targetDir, 'meta.json')).mtimeMs;
    const sessionMtime = statSync(join(targetDir, 'session.jsonl')).mtimeMs;

    // 周期实测脏路径（桥 status）必须把这两个新文件算进可上传集合（stagePaths 接线缝）。
    const status = await fx.call('status', { fetchRemote: 'false', full: 'true' });
    assert.equal(status.ok, true, `status 必须成功：${JSON.stringify(status.error)}`);
    const dirtyPaths = status.data.changed.map((row) => row.path);
    const ownMeta = `chat-sessions/${DEVICE}/${SID}/meta.json`;
    const ownSession = `chat-sessions/${DEVICE}/${SID}/session.jsonl`;
    assert.ok(dirtyPaths.includes(ownMeta), `脏路径必须含 ${ownMeta}：${JSON.stringify(dirtyPaths)}`);
    assert.ok(dirtyPaths.includes(ownSession), `脏路径必须含 ${ownSession}`);
    const staged = uploadScope.stagePathsForCycle([], dirtyPaths, [], DEVICE);
    assert.ok(staged.includes(ownMeta), '周期提交集合必须含本机 meta');
    assert.ok(staged.includes(ownSession), '周期提交集合必须含本机 session');
    // 别的设备身份下同一批脏路径不可上传（只认本机 deviceId）。
    assert.deepEqual(uploadScope.stagePathsForCycle([], dirtyPaths, [], OTHER), []);
    const second = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(second.published, []);
    assert.deepEqual(second.unchanged, [SID]);
    assert.equal(statSync(join(targetDir, 'meta.json')).mtimeMs, metaMtime, '幂等：不重写相同 meta 字节');
    assert.equal(statSync(join(targetDir, 'session.jsonl')).mtimeMs, sessionMtime, '幂等：不重写相同 session 字节');
    assert.equal(readFileSync(join(targetDir, 'meta.json'), 'utf8'), expectedMetaText());
  });

  test('BP-02 peerPublish：同 id 已在 chats/ 或别的设备命名空间 → 冲突、不写、暂存保留', async () => {
    const fx = repoFixture();
    mkdirSync(join(fx.repoRoot, 'chats', SID), { recursive: true });
    writeFileSync(join(fx.repoRoot, 'chats', SID, 'meta.json'), '{}\n');
    mkdirSync(join(fx.repoRoot, 'chat-sessions', OTHER, DOTS_SID), { recursive: true });
    writeFileSync(join(fx.repoRoot, 'chat-sessions', OTHER, DOTS_SID, 'meta.json'), '{}\n');
    writeStaging(fx.staging, SID, stagedOf(), SESSION_TEXT);
    writeStaging(fx.staging, DOTS_SID, stagedOf({
      sessionId: DOTS_SID, agentPreset: 'dots', sha256: sha256(DOTS_SESSION_TEXT), messageCount: 1, model: undefined
    }), DOTS_SESSION_TEXT);
    const summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.published, []);
    assert.deepEqual(summary.unchanged, []);
    assert.deepEqual(summary.conflicts, [
      { sessionId: SID, reason: 'chats-session-exists' },
      { sessionId: DOTS_SID, reason: 'other-device-session-exists' }
    ]);
    assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID)), false, '冲突记录绝不写');
    assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, DOTS_SID)), false, '跨命名空间冲突绝不写');
    assert.equal(existsSync(join(fx.staging, SID, 'staged.json')), true, '冲突时暂存保留（由人去处理/展示冲突）');
    assert.equal(existsSync(join(fx.staging, DOTS_SID, 'staged.json')), true);
    // 别的命名空间原样未动
    assert.equal(readFileSync(join(fx.repoRoot, 'chat-sessions', OTHER, DOTS_SID, 'meta.json'), 'utf8'), '{}\n');
    assert.equal(readFileSync(join(fx.repoRoot, 'chats', SID, 'meta.json'), 'utf8'), '{}\n');
  });

  test('BP-03 peerPublish：非法暂存（额外键 / standard / 坏 hash / schemaVersion）跳过并报告静态原因，不写目标', async () => {
    const fx = repoFixture();
    const badSid = 'session-bad';
    const badSession = SESSION_TEXT.replaceAll('session-abc123', badSid);
    const base = { ...stagedOf(), sessionId: badSid, sha256: sha256(badSession) };
    const cases = [
      ['owner-extra', { ...base, ownerDeviceId: DEVICE }, 'extra-key'],
      ['standard', { ...base, agentPreset: 'standard' }, 'bad-preset'],
      ['schema', { ...base, schemaVersion: 2 }, 'bad-schema-version'],
      ['bad-sha-format', { ...base, sha256: 'F'.repeat(64) }, 'bad-sha256'],
      ['hash-mismatch', { ...base, sha256: sha256(badSession + 'x') }, 'hash-mismatch']
    ];
    let index = 0;
    for (const [label, record, reason] of cases) {
      const sid = `${badSid}-${index++}`;
      const text = badSession.replaceAll(badSid, sid);
      let recSha = sha256(text);
      if (label === 'bad-sha-format') recSha = record.sha256;
      if (label === 'hash-mismatch') recSha = sha256(text + 'x');
      const rec = { ...record, sessionId: sid, sha256: recSha };
      writeStaging(fx.staging, sid, rec, text);
      const summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
      assert.deepEqual(summary.published, [], label);
      assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, sid)), false, `${label} 不得写目标`);
      const invalid = summary.invalid.find((item) => item.sessionId === sid);
      assert.ok(invalid, `${label} 必须报告 invalid：${JSON.stringify(summary)}`);
      assert.equal(invalid.reason, reason, `${label} 原因码`);
      assert.equal(JSON.stringify(summary).includes('hello'), false, '结果不得带出正文');
      assert.equal(existsSync(join(fx.staging, sid, 'staged.json')), true, `${label} 暂存保留`);
    }
    // 不安全目录名：不写、报告 unsafe-session-id，且不回显名字
    const unsafeDir = join(fx.staging, 'bad id');
    mkdirSync(unsafeDir, { recursive: true });
    writeFileSync(join(unsafeDir, 'staged.json'), '{"schemaVersion":1}\n');
    writeFileSync(join(unsafeDir, 'session.jsonl'), 'x\n');
    const summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.equal(summary.invalid.some((item) => item.reason === 'unsafe-session-id'), true);
    assert.equal(JSON.stringify(summary).includes('bad id'), false);
  });

  test('BP-04 peerPublish：部分暂存跳过；目标残缺（有 session 无 meta）可补齐；内容更新则重写并带新 hash/updatedAt', async () => {
    const fx = repoFixture();
    // 只有 session.jsonl 的暂存 → incomplete，不写
    writeStaging(fx.staging, SID, stagedOf(), SESSION_TEXT, { staged: false });
    let summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.incomplete, [SID]);
    assert.deepEqual(summary.published, []);
    assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID)), false);

    // 补全暂存；目标目录预置半截（只有相同 session.jsonl、无 meta.json）→ 修复写 meta。
    writeFileSync(join(fx.staging, SID, 'staged.json'), JSON.stringify(stagedOf()) + '\n');
    const targetDir = join(fx.repoRoot, 'chat-sessions', DEVICE, SID);
    mkdirSync(targetDir, { recursive: true });
    writeFileSync(join(targetDir, 'session.jsonl'), SESSION_TEXT);
    summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.published, [SID]);
    assert.equal(readFileSync(join(targetDir, 'meta.json'), 'utf8'), expectedMetaText());
    assert.equal(readFileSync(join(targetDir, 'session.jsonl'), 'utf8'), SESSION_TEXT);
    assert.deepEqual(readdirSync(targetDir).sort(), ['meta.json', 'session.jsonl']);

    // 会话内容更新：staged 的 sha/updatedAt/messageCount 更新 → 目标重写。
    const nextText = SESSION_TEXT +
      '{"type":"user/message","data":{"content":[{"type":"text","text":"second turn"}]}}\n';
    const nextRecord = stagedOf({
      updatedAt: '2026-12-16T09:00:00.000Z',
      messageCount: 3,
      sha256: sha256(nextText)
    });
    writeStaging(fx.staging, SID, nextRecord, nextText);
    summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.published, [SID]);
    assert.equal(readFileSync(join(targetDir, 'session.jsonl'), 'utf8'), nextText);
    const updatedMeta = expectedMetaText({
      updatedAt: '2026-12-16T09:00:00.000Z',
      messageCount: 3,
      sha256: sha256(nextText)
    });
    assert.equal(readFileSync(join(targetDir, 'meta.json'), 'utf8'), updatedMeta);
    // 再次发布幂等
    summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.unchanged, [SID]);
    assert.deepEqual(summary.published, []);
  });

  test('BP-05 peerPublishCleanup：未提交 HEAD 时保留暂存；addCommit 之后才删暂存文件，目标字节不动', async () => {
    const fx = repoFixture();
    writeStaging(fx.staging, SID, stagedOf(), SESSION_TEXT);
    writeStaging(fx.staging, DOTS_SID, stagedOf({
      sessionId: DOTS_SID, agentPreset: 'dots', sha256: sha256(DOTS_SESSION_TEXT), messageCount: 1, model: undefined
    }), DOTS_SESSION_TEXT);
    let summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.published, [DOTS_SID, SID].sort());

    // 还没提交：cleanup 不得删暂存（即使调用点错误也不删）。
    let cleanup = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublishCleanup' }));
    assert.deepEqual(cleanup.removed, []);
    assert.equal(cleanup.kept.length, 2);
    assert.equal(cleanup.kept.every((item) => item.reason === 'not-committed'), true);
    assert.equal(existsSync(join(fx.staging, SID, 'staged.json')), true);
    assert.equal(existsSync(join(fx.staging, SID, 'session.jsonl')), true);

    // 像周期一样提交（只提交本机两个会话的四个文件）。
    const paths = [
      `chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl`,
      `chat-sessions/${DEVICE}/${DOTS_SID}/meta.json`,
      `chat-sessions/${DEVICE}/${DOTS_SID}/session.jsonl`
    ];
    const commit = await fx.call('v2Git', {
      op: 'addCommit', paths: JSON.stringify(paths), message: '[v2] sync 0 days'
    });
    assert.equal(commit.ok, true, `提交必须成功：${JSON.stringify(commit.error)}`);
    cleanup = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublishCleanup' }));
    assert.deepEqual(cleanup.removed, [DOTS_SID, SID].sort());
    assert.deepEqual(cleanup.kept, []);
    assert.equal(existsSync(join(fx.staging, SID, 'staged.json')), false);
    assert.equal(existsSync(join(fx.staging, SID, 'session.jsonl')), false);
    assert.equal(existsSync(join(fx.staging, DOTS_SID, 'staged.json')), false);
    assert.equal(existsSync(join(fx.staging, DOTS_SID, 'session.jsonl')), false);
    // 已提交字节原样保留
    assert.equal(readFileSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID, 'meta.json'), 'utf8'), expectedMetaText());
    assert.equal(readFileSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID, 'session.jsonl'), 'utf8'), SESSION_TEXT);
    // 再次 cleanup 幂等：无暂存可删
    const again = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublishCleanup' }));
    assert.deepEqual(again.removed, []);
    assert.deepEqual(again.kept, []);
    // 提交树里只有预期四个文件，没把暂存(tmp/其它)带进去
    const tracked = g(['ls-tree', '-r', '--name-only', 'HEAD'], fx.repoRoot).trim().split('\n').sort();
    assert.deepEqual(tracked, ['timeline/schema.json', ...paths].sort());
  });

  test('BP-06 peerPublish：已提交但暂存仍在（push 曾失败）→ 下一周期重新排水后字节不变，清理仍可成功', async () => {
    const fx = repoFixture();
    writeStaging(fx.staging, SID, stagedOf(), SESSION_TEXT);
    let summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.published, [SID]);
    const paths = [
      `chat-sessions/${DEVICE}/${SID}/meta.json`,
      `chat-sessions/${DEVICE}/${SID}/session.jsonl`
    ];
    await fx.call('v2Git', { op: 'addCommit', paths: JSON.stringify(paths), message: '[v2] sync 0 days' });
    // 模拟 push 失败：清理未调用；工作树里文件仍在（或 reset 掉了也由暂存重排）。
    rmSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID), { recursive: true, force: true });
    assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID)), false);
    summary = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublish' }));
    assert.deepEqual(summary.published, [SID], '目标缺失时从暂存重写');
    assert.equal(readFileSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID, 'meta.json'), 'utf8'), expectedMetaText());
    // HEAD 里已有相同字节 → cleanup 允许删暂存（下一周期 push 成功后即可清理）。
    const cleanup = readJsonlSummary(await fx.call('v2Git', { op: 'peerPublishCleanup' }));
    assert.deepEqual(cleanup.removed, [SID]);
    assert.equal(existsSync(join(fx.staging, SID, 'staged.json')), false);
  });

  test('BP-07 peerPublish：deviceId 非法/缺失时 typed 失败且零写入', async () => {
    const fx = repoFixture();
    writeStaging(fx.staging, SID, stagedOf(), SESSION_TEXT);
    for (const deviceId of ['', 'BAD', '../x', undefined]) {
      const args = { ...CFG, op: 'peerPublish' };
      delete args.deviceId;
      if (deviceId !== undefined) args.deviceId = deviceId;
      const event = await fx.host.call(fx.bridge, 'v2Git', args);
      assert.equal(event.ok, false, `deviceId=${String(deviceId)} 必须拒绝`);
      assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID)), false);
      assert.equal(existsSync(join(fx.staging, SID, 'staged.json')), true, '拒绝不消费暂存');
    }
    // 别的设备身份发布：只写它自己的命名空间（绝不动 tablet-01 命名空间）。
    const otherEvent = await fx.host.call(fx.bridge, 'v2Git', { ...CFG, deviceId: OTHER, op: 'peerPublish' });
    const otherSummary = readJsonlSummary(otherEvent);
    assert.deepEqual(otherSummary.published, [SID]);
    assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', DEVICE, SID)), false, '不得写别的命名空间');
    assert.equal(readFileSync(join(fx.repoRoot, 'chat-sessions', OTHER, SID, 'meta.json'), 'utf8'),
      expectedMetaText().replace('"ownerDeviceId":"tablet-01"', `"ownerDeviceId":"${OTHER}"`));
    assert.equal(existsSync(join(fx.repoRoot, 'chat-sessions', OTHER, SID, 'session.jsonl')), true);
  });
});
