#!/usr/bin/env node
/**
 * b39 / D-1（主修）：**快进必须同时对齐 index / 工作树**（真实 git 仓库 + 真桥，不用网络）。
 *
 * 真机证据（`docs/VERIFICATION.md` §15.25.5 D-1）：平板拉取后 `refs/heads/main` 前进到
 * `2aac734`、`objects/pack` 也有新包，但 `.git/index` 仍是旧的 1176 B，工作树里没有电脑写的
 * `<id>.ack.json`。根因在 vendored isomorphic-git 1.25.3：`merge --ff-only` 只写分支引用。
 *
 * 后果不止「读不到」：`git.commit` 用 **index** 造树，而父提交已经是新 HEAD —— 平板下一次
 * 提交会把快进带进来的文件从远端**静默删掉**（ack 被删、`chats/index.jsonl` 退回旧 blob）。
 * 本文件用真桥复现并钉住修复：
 *
 * - FF-01 快进后工作树/index 都有 ack；平板下一轮提交**不删**它（RED on 7e8599e）；
 * - FF-02 同一轮提交后 `chats/index.jsonl` 仍是电脑那一版（桌面导出的会话行不消失）；
 * - FF-03 `protect` 名单里的本机脏路径不被 checkout 覆盖，其余改动路径照常同步；
 * - FF-04 同步失败时分支回滚到快进前（下一轮仍看到 behind），且返回 typed 失败。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const GIT_DIR = join(APP_ROOT, 'entry/src/main/resources/rawfile/git');
const ISO_PATH = join(GIT_DIR, 'isomorphic-git.js');
const BRIDGE_PATH = join(GIT_DIR, 'git-bridge.js');
const BRIDGE_SOURCE = readFileSync(BRIDGE_PATH, 'utf8');
const nodeRequire = createRequire(import.meta.url);
/** 夹具根：`.tmp/b39/app/`（`.tmp/` 已 gitignore）。 */
const FIXTURE_ROOT = join(REPO_ROOT, '.tmp', 'b39', 'app');

const GIT_ID = ['-c', 'user.name=b39', '-c', 'user.email=b39@localhost'];
const ACK_REL = 'chat-requests/cr-0000000000000001.ack.json';
const REQUEST_REL = 'chat-requests/cr-0000000000000001.json';
const CHAT_INDEX_REL = 'chats/index.jsonl';
const SCHEMA_REL = 'timeline/schema.json';
const ACK_TEXT = `${JSON.stringify({
  v: 1, requestId: 'cr-0000000000000001', state: 'failed', sessionId: '',
  code: 'E_SESSION_PRESET_UNKNOWN', message: '电脑端没有 chat 会话模式，未创建会话', at: 1796296628993
})}\n`;
const CHAT_INDEX_TEXT = '{"id":"chat-1","title":"b39-ack-from-objects","updatedAt":1796296628993}\n';

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响测试结论
    }
  }
});

function makeTempDir() {
  mkdirSync(FIXTURE_ROOT, { recursive: true });
  const dir = mkdtempSync(join(FIXTURE_ROOT, 'ff-worktree-'));
  tempDirs.push(dir);
  return dir;
}

function g(args, cwd) {
  return execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 与 GitSyncService 行为一致的同步宿主假实现（HTTP 恒 404，本套不验证传输）。 */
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
    unlink: (p) => { try { rmSync(p); return true; } catch { return false; } },
    rename: (o, n) => { mkdirSync(dirname(n), { recursive: true }); rmSync(n, { force: true }); renameSync(o, n); return true; },
    httpRequest(id) {
      Promise.resolve().then(() => globalThis.DshGitBridge.onHttpResult(JSON.stringify({
        id, statusCode: 404, statusMessage: 'Not Found', headers: {}, bodyBase64: ''
      })));
    },
    onEvent(json) {
      const event = JSON.parse(json);
      const waiter = waiters.get(String(event.id));
      if (waiter) { waiters.delete(String(event.id)); waiter(event); }
    }
  };
  host.call = (bridge, op, args) => {
    const id = `d${++seq}`;
    return new Promise((resolvePromise) => {
      waiters.set(id, resolvePromise);
      assert.equal(bridge.call(JSON.stringify({ id, op, args })), undefined, 'call 必须无返回值');
    });
  };
  return host;
}

function loadBridge(host, source = BRIDGE_SOURCE) {
  globalThis.dshGitHost = host;
  delete globalThis.DshGitBridge;
  globalThis.self = globalThis;
  nodeRequire(ISO_PATH);
  vm.runInThisContext(source, { filename: BRIDGE_PATH });
  return globalThis.DshGitBridge;
}

const CFG = {
  branch: 'main', deviceId: 'tablet', repoUrl: 'https://invalid.example/r.git',
  authorName: 'b39', authorEmail: 'b39@localhost'
};

/** 建 host + 载桥，返回 `(op, args) => Promise<event>`（每次调用带同一份 CFG）。 */
function bridgeOf(repoRoot, source = BRIDGE_SOURCE) {
  const host = createHost(repoRoot);
  const bridge = loadBridge(host, source);
  return (op, args) => host.call(bridge, op, { ...CFG, ...args });
}

/**
 * 设备状态夹具：bare 远端 + tablet（落后 1 提交）+ desktop（写了 ack 与 chats/index.jsonl 并推送）。
 * tablet 的 origin/main 用系统 git fetch 更新（桥的 fetch 走 HTTP，本套不验证传输）。
 */
function makeFixture() {
  const work = makeTempDir();
  const remote = join(work, 'remote.git');
  const tablet = join(work, 'tablet');
  const desktop = join(work, 'desktop');
  g(['init', '-b', 'main', '--bare', remote], work);
  g(['clone', remote, tablet], work);
  mkdirSync(join(tablet, 'chat-requests'), { recursive: true });
  mkdirSync(join(tablet, 'timeline'), { recursive: true });
  mkdirSync(join(tablet, 'chats'), { recursive: true });
  writeFileSync(join(tablet, REQUEST_REL), `${JSON.stringify({
    v: 1, requestId: 'cr-0000000000000001', state: 'pending', title: 'b39-ack-from-objects',
    createdAt: 1796296586092, deviceId: 'tablet'
  })}\n`);
  writeFileSync(join(tablet, SCHEMA_REL), '{"schemaVersion":2}\n');
  writeFileSync(join(tablet, CHAT_INDEX_REL), '');
  g(['add', '-A'], tablet);
  g(['commit', '-m', '[v2] sync 0 days'], tablet);
  g(['push', '-u', 'origin', 'main'], tablet);
  const beforeSha = g(['rev-parse', 'HEAD'], tablet).trim();

  g(['clone', remote, desktop], work);
  writeFileSync(join(desktop, ACK_REL), ACK_TEXT);
  writeFileSync(join(desktop, CHAT_INDEX_REL), CHAT_INDEX_TEXT);
  g(['add', '-A'], desktop);
  g(['commit', '-m', '[v2] sync 0 days'], desktop);
  g(['push', 'origin', 'main'], desktop);
  const originSha = g(['rev-parse', 'HEAD'], desktop).trim();

  g(['fetch', 'origin', 'main'], tablet);
  return { work, remote, tablet, desktop, beforeSha, originSha };
}

describe('b39 / D-1：快进同时对齐 index + 工作树（真桥 + 真仓库）', () => {
  test('FF-01 快进后 ack 进工作树/index，平板下一轮提交不再删它', async () => {
    const fx = makeFixture();
    const call = bridgeOf(fx.tablet);
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), false, '快进前工作树里不该有 ack');
    const ff = await call('v2Git', { op: 'fastForward' });
    assert.equal(ff.ok, true, `fastForward 必须 typed 成功：${JSON.stringify(ff.error)}`);
    // 主修的直接证据：分支、index、工作树三者一致。
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), fx.originSha);
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), true, '快进后 ack 必须落到工作树（D-1 的修复点）');
    assert.equal(readFileSync(join(fx.tablet, ACK_REL), 'utf8'), ACK_TEXT);
    const status = g(['status', '--porcelain'], fx.tablet).trim();
    assert.equal(status, '', `快进后工作区必须干净（index 已对齐），实测：${status}`);
    // 平板下一轮提交：本地改动 + 从 index 造树。旧代码在这里会把 ack 从树上删掉。
    writeFileSync(join(fx.tablet, 'timeline/2026-12-03.json'), '{"id":"local-1"}\n');
    g(['add', '-A'], fx.tablet);
    g(['commit', '-m', '[v2] sync 1 days'], fx.tablet);
    const tree = g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'chat-requests/'], fx.tablet);
    assert.match(tree, /cr-0000000000000001\.ack\.json/, `下一轮提交必须保留 ack，实测：${tree}`);
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), true);
    const deletions = g(['log', '--diff-filter=D', '--name-only', '--format=%H', '-1'], fx.tablet).trim();
    assert.equal(deletions.includes('.ack.json'), false, `提交历史里不得出现 ack 的删除：${deletions}`);
  });

  test('FF-02 同一轮提交后 chats/index.jsonl 仍是电脑那一版', async () => {
    const fx = makeFixture();
    const call = bridgeOf(fx.tablet);
    const ff = await call('v2Git', { op: 'fastForward' });
    assert.equal(ff.ok, true, `fastForward 必须 typed 成功：${JSON.stringify(ff.error)}`);
    writeFileSync(join(fx.tablet, 'timeline/2026-12-03.json'), '{"id":"local-1"}\n');
    g(['add', '-A'], fx.tablet);
    g(['commit', '-m', '[v2] sync 1 days'], fx.tablet);
    const text = g(['show', `HEAD:${CHAT_INDEX_REL}`], fx.tablet);
    assert.equal(text, CHAT_INDEX_TEXT, '桌面导出的会话行不得被平板的下一轮提交退回旧 blob');
  });

  test('FF-03 protect：本机脏路径不被覆盖，其余改动路径照常同步', async () => {
    const fx = makeFixture();
    // 平板本地也改了 schema.json（脏），而电脑那一版把 schema 改成 3 —— 冲突场景。
    writeFileSync(join(fx.tablet, SCHEMA_REL), '{"schemaVersion":2,"localNote":"keep-me"}\n');
    const desktopSchema = '{"schemaVersion":3}\n';
    writeFileSync(join(fx.desktop, SCHEMA_REL), desktopSchema);
    g(['add', '-A'], fx.desktop);
    g(['commit', '-m', '[v2] schema 3'], fx.desktop);
    g(['push', 'origin', 'main'], fx.desktop);
    const originSha = g(['rev-parse', 'HEAD'], fx.desktop).trim();
    g(['fetch', 'origin', 'main'], fx.tablet);

    const call = bridgeOf(fx.tablet);
    const ff = await call('v2Git', { op: 'fastForward', protect: JSON.stringify([SCHEMA_REL]) });
    assert.equal(ff.ok, true, `fastForward 必须 typed 成功：${JSON.stringify(ff.error)}`);
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), originSha, '分支仍应前进');
    assert.equal(readFileSync(join(fx.tablet, SCHEMA_REL), 'utf8'), '{"schemaVersion":2,"localNote":"keep-me"}\n',
      'protect 名单里的本机改动不得被 checkout 覆盖');
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), true, '没被 protect 的改动路径仍要同步');
    // 对照：不带 protect 时，同一个脏路径会被远端版本覆盖（这就是 protect 存在的理由）。
    const fx2 = makeFixture();
    writeFileSync(join(fx2.tablet, SCHEMA_REL), '{"schemaVersion":2,"localNote":"keep-me"}\n');
    writeFileSync(join(fx2.desktop, SCHEMA_REL), desktopSchema);
    g(['add', '-A'], fx2.desktop);
    g(['commit', '-m', '[v2] schema 3'], fx2.desktop);
    g(['push', 'origin', 'main'], fx2.desktop);
    g(['fetch', 'origin', 'main'], fx2.tablet);
    const call2 = bridgeOf(fx2.tablet);
    const ff2 = await call2('v2Git', { op: 'fastForward' });
    assert.equal(ff2.ok, true);
    assert.equal(readFileSync(join(fx2.tablet, SCHEMA_REL), 'utf8'), desktopSchema,
      '没有 protect 时 checkout 会覆盖本机改动（force:true 的已知代价，由调用方传 protect 兜住）');
  });

  test('FF-04 同步失败 ⇒ 分支回滚到快进前（下一轮仍看到 behind），返回 typed 失败', async () => {
    const fx = makeFixture();
    const call = bridgeOf(fx.tablet);
    const original = globalThis.git;
    globalThis.git = new Proxy(original, {
      get(target, prop) {
        if (prop === 'checkout') {
          return async () => { throw new Error('E_FAKE_CHECKOUT: 注入的同步失败'); };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    let ff;
    try {
      ff = await call('v2Git', { op: 'fastForward' });
    } finally {
      globalThis.git = original;
    }
    assert.equal(ff.ok, false, '同步失败必须返回 typed 失败，不得假装成功');
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), fx.beforeSha,
      '分支必须回滚到快进前（留下「ref 前进 + index 陈旧」是禁态）');
    assert.equal(g(['rev-parse', 'refs/remotes/origin/main'], fx.tablet).trim(), fx.originSha);
    assert.equal(g(['rev-list', '--count', 'HEAD..origin/main'], fx.tablet).trim(), '1',
      '下一轮必须仍看到 behind，才能重试');
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), false, '失败时不得留下半个同步结果');
  });

  test('FF-07 b38 遗留态（refs 已前进、index 陈旧）被下一轮对齐治好（P1-1，本树修复前红）', async () => {
    // 复现设备真实现状（§15.25.5）：旧版 ref-only 快进把 refs 推到 origin，index/工作树没动。
    // 这种设备 headRelation() === 'equal'，所以「只在 behind 时对齐」永远不会修它 —— 它的下一轮
    // 提交仍会用陈旧 index 造树，把电脑写的 ack 从远端删掉。
    const fx = makeFixture();
    g(['update-ref', 'refs/heads/main', 'refs/remotes/origin/main'], fx.tablet);
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), fx.originSha, '夹具：refs 已与 origin 相同');
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), false, '夹具：ack 不在工作树（设备现状）');
    assert.match(g(['status', '--porcelain'], fx.tablet), /D\s+chat-requests\/.*\.ack\.json/,
      '夹具：HEAD 有 ack、index/工作树没有');
    const call = bridgeOf(fx.tablet);
    const aligned = await call('v2Git', { op: 'alignWorktree' });
    assert.equal(aligned.ok, true, `alignWorktree 必须成功：${JSON.stringify(aligned.error)}`);
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), true, '对齐后 ack 必须回到工作树（遗留 backlog 被治好）');
    assert.equal(readFileSync(join(fx.tablet, ACK_REL), 'utf8'), ACK_TEXT);
    assert.equal(g(['status', '--porcelain'], fx.tablet).trim(), '', '对齐后工作区必须干净');
    // 下一轮提交不得删掉它。
    writeFileSync(join(fx.tablet, 'timeline/2026-12-04.json'), '{"id":"local-2"}\n');
    g(['add', '-A'], fx.tablet);
    g(['commit', '-m', '[v2] sync 1 days'], fx.tablet);
    const tree = g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'chat-requests/'], fx.tablet);
    assert.match(tree, /cr-0000000000000001\.ack\.json/, `遗留态设备的下一轮提交必须保留 ack，实测：${tree}`);
    assert.equal(g(['log', '--diff-filter=D', '--name-only', '--format=%H', '-1'], fx.tablet).includes('.ack.json'),
      false, '提交历史里不得出现 ack 的删除');
  });

  test('FF-09 protect 看着被截断时**只降级不卡死**：跳过同步、周期继续（修复轮 P2）', async () => {
    const fx = makeFixture();
    const call = bridgeOf(fx.tablet);
    const tooMany = Array.from({ length: 100 }, (_v, index) => `timeline/2026-01-01/p${index}.json`);
    const aligned = await call('v2Git', { op: 'alignWorktree', protect: JSON.stringify(tooMany) });
    // 旧实现抛错 → 周期 return gateFailure → 永远不 union / 不提交 / 不推送（永久卡死）。
    assert.equal(aligned.ok, true, `必须降级而不是失败：${JSON.stringify(aligned.error)}`);
    assert.match(String(aligned.data.value), /protect-may-be-truncated/, '返回值必须点明这次被跳过');
    assert.equal(existsSync(join(fx.tablet, ACK_REL)), false, '跳过时一个文件都不许动');
    // 对照：调用方声明 protect 完整（生产路径）时，条数再多也照做。
    const declared = await call('v2Git', {
      op: 'alignWorktree', protect: JSON.stringify(tooMany), protectFull: 'true'
    });
    assert.equal(declared.ok, true);
    assert.equal(String(declared.data.value).indexOf('skipped'), -1, '声明完整后不得再跳过');
  });

  test('FF-11 100+ 脏路径：status 全量可选、状态行仍是 100 行上限、对齐不拒绝（修复轮 P2）', async () => {
    const fx = makeFixture();
    const call = bridgeOf(fx.tablet);
    // 造 105 条脏路径：timeline/**（可上传、union 拥有）+ 不可上传路径混在一起。
    for (let i = 0; i < 90; i++) {
      mkdirSync(join(fx.tablet, 'timeline/2026-02-01'), { recursive: true });
      writeFileSync(join(fx.tablet, `timeline/2026-02-01/f${i}.json`), `{"id":"f${i}"}\n`);
    }
    for (let i = 0; i < 15; i++) {
      mkdirSync(join(fx.tablet, 'scratch'), { recursive: true });
      writeFileSync(join(fx.tablet, `scratch/s${i}.txt`), `s${i}\n`);
    }
    const capped = await call('status', { fetchRemote: 'false' });
    assert.equal(capped.ok, true);
    assert.equal(capped.data.changed.length, 100, '显示路径必须仍然只回前 100 行');
    assert.equal(capped.data.changedCount, 105, '状态行拿到的总数必须是真实总数');
    const full = await call('status', { fetchRemote: 'false', full: 'true' });
    assert.equal(full.ok, true);
    assert.equal(full.data.changed.length, 105, '周期要全量：105 条一条不少');
    // 全量 protect 交给对齐：不得拒绝、不得跳过。
    const protect = full.data.changed.map((row) => row.path).filter((p) => p.indexOf('timeline/') === 0);
    assert.equal(protect.length, 90);
    const aligned = await call('v2Git', {
      op: 'alignWorktree', protect: JSON.stringify(protect), protectFull: 'true'
    });
    assert.equal(aligned.ok, true, `对齐不得拒绝：${JSON.stringify(aligned.error)}`);
    assert.equal(String(aligned.data.value).indexOf('skipped'), -1);
    // protect 完整 ⇒ 那些 timeline 脏文件一个都没被覆盖。
    assert.equal(readFileSync(join(fx.tablet, 'timeline/2026-02-01/f0.json'), 'utf8'), '{"id":"f0"}\n');
  });

  test('FF-13 拿不到脏路径清单（protectFull:false）⇒ 跳过、不 checkout（终审 §15.1 A）', async () => {
    // 洞：`dirtyPathsOf()` 抛错时周期退回 protect=[]；如果还声明「完整」，force checkout 会把
    // 已 stage 的改动覆盖掉。这里复现同一状态：本地有 staged 改动 + 调用方明说「我不知道」。
    const fx = makeFixture();
    writeFileSync(join(fx.tablet, 'timeline/schema.json'), '{"schemaVersion":2,"staged":true}\n');
    g(['add', 'timeline/schema.json'], fx.tablet);
    const call = bridgeOf(fx.tablet);
    const aligned = await call('v2Git', { op: 'alignWorktree', protect: '[]', protectFull: 'false' });
    assert.equal(aligned.ok, true, '必须降级而不是失败（周期要继续）');
    assert.match(String(aligned.data.value), /protect-may-be-truncated/, '未知完整性 ⇒ 走 skip 路径');
    assert.equal(readFileSync(join(fx.tablet, 'timeline/schema.json'), 'utf8'), '{"schemaVersion":2,"staged":true}\n',
      '跳过时不得覆盖已 stage 的改动');
    // 对照：真的拿到了（空列表 + protectFull:true）才允许同步，且空列表是合法事实。
    const known = await call('v2Git', { op: 'alignWorktree', protect: '[]', protectFull: 'true' });
    assert.equal(known.ok, true);
    assert.equal(String(known.data.value).indexOf('skipped'), -1, '声明拿到之后不得再跳过');
  });

  test('FF-12 已登记边界（不修）：staged 的 timeline 改动也是 [1,2,2]，会被当成陈旧 index 回退', async () => {
    // 评审 P3（A3）：`[1,2,2]` 无法区分「旧快进留下的陈旧 index」与「用户已 stage 的编辑」。
    // 本测试**故意**钉住这个已知行为：stage 过的 timeline 改动在对齐时被回退到 HEAD 那版。
    // 为什么不修：需要区分「stage 时间」与「快进时间」，属协议级改动。
    // 能恢复的范围要说准：**日文件**（`timeline/<date>/*.jsonl`）的意图在仓库外的 outbox 里，
    // 下一轮会重放；`timeline/schema.json` 与 `chats/index.jsonl` **没有** outbox 意图，
    // 被回退后不会自动回来 —— 这正是本条边界登记的内容。
    const fx = makeFixture();
    writeFileSync(join(fx.tablet, 'timeline/schema.json'), '{"schemaVersion":2,"staged":true}\n');
    g(['add', 'timeline/schema.json'], fx.tablet);
    assert.match(g(['status', '--porcelain'], fx.tablet), /M\s+timeline\/schema\.json/);
    const call = bridgeOf(fx.tablet);
    const aligned = await call('v2Git', { op: 'alignWorktree' });
    assert.equal(aligned.ok, true);
    assert.equal(readFileSync(join(fx.tablet, 'timeline/schema.json'), 'utf8'), '{"schemaVersion":2}\n',
      '已知边界：staged 的 schema.json 被回退，且没有 outbox 意图可重放（本轮不修）');
  });
});

describe('b39 / D-1：桥源码形状（protect 校验 / 只同步改动路径 / 回滚）', () => {
  test('FF-05 fastForward 块：先 merge 再按差集 checkout，失败先 writeRef 回滚', () => {
    const block = BRIDGE_SOURCE.slice(
      BRIDGE_SOURCE.indexOf("op === 'fastForward'"), BRIDGE_SOURCE.indexOf("op === 'addCommit'"));
    assert.match(block, /fastForwardOnly:\s*true/);
    assert.match(block, /await git\.merge\(\{/);
    assert.match(block, /changedPathsBetween\(git, root, before, target\)/);
    assert.match(block, /protectPathsFromJson\(args\.protect\)/);
    assert.match(block, /ref: 'main', force: true, filepaths: paths/);
    assert.match(block, /ref: 'refs\/heads\/main', value: before, force: true/);
    assert.equal(block.indexOf('git.merge(') < block.indexOf('git.checkout('), true, '先 merge 后 checkout');
    assert.equal(block.indexOf('git.checkout(') < block.indexOf('writeRef('), true, '回滚写在 checkout 之后');
  });

  test('FF-06 protect 路径校验：越界 / 空 / 非字符串一律丢弃', () => {
    const bridge = loadBridge(createHost(makeTempDir()));
    const protect = bridge.internals.protectPathsFromJson;
    assert.deepEqual(protect(JSON.stringify(['timeline/a.json', '../etc/passwd', 'C:\\x', '/abs', 'a\\b', '', 42])),
      ['timeline/a.json']);
    assert.deepEqual(protect('not json'), []);
    assert.deepEqual(protect(''), []);
    assert.deepEqual(protect(undefined), []);
    assert.deepEqual(protect(JSON.stringify({ a: 1 })), []);
  });

  test('FF-08 protect 只认本轮 union / 提交真正拥有的路径（P2-1）', () => {
    const bridge = loadBridge(createHost(makeTempDir()));
    const protect = bridge.internals.protectPathsFromJson;
    // timeline/** 与 chat-requests/cr-<16 小写 hex>.json 之外的一律不保护：
    // chats/index.jsonl 没有 union，保护它等于让下一轮提交把电脑导出的行退回旧 blob。
    assert.deepEqual(protect(JSON.stringify([
      'timeline/2026-12-03/records.json',
      'chat-requests/cr-0123456789abcdef.json',
      'chats/index.jsonl',
      'chat-requests/cr-0123456789ABCDEF.json',
      'devices/phone-a/schedules/x.jsonl',
      'timelineish/x.json'
    ])), ['timeline/2026-12-03/records.json', 'chat-requests/cr-0123456789abcdef.json']);
  });

  test('FF-10 周期在两个分支上都会对齐：behind 走 fastForward，之后无条件 alignWorktree（P1-1）', () => {
    const cycle = readFileSync(join(APP_ROOT, 'entry/src/main/ets/model/syncCycle.ts'), 'utf8');
    assert.match(cycle, /await port\.alignWorktree\(protect, protectKnown\)/,
      '周期必须调用 alignWorktree（否则「ref 已前进、index 陈旧」的现存设备永远治不好）');
    // 位置：在 behind 分支之后（这样 behind 时先 merge 再补齐 backlog；equal 时只补齐）。
    assert.equal(cycle.indexOf("relation === 'behind'") < cycle.indexOf('await port.alignWorktree('), true);
    assert.match(cycle, /alignWorktree\?\(protect\?: string\[\], protectKnown\?: boolean\): Promise<void>/,
      'GitPort 必须声明这个可选能力（旧端口不实现时跳过，不改变既有周期语义）');
    const bridge = BRIDGE_SOURCE.slice(BRIDGE_SOURCE.indexOf("op === 'alignWorktree'"),
      BRIDGE_SOURCE.indexOf("op === 'addCommit'"));
    assert.match(bridge, /staleIndexPaths\(git, root\)/);
    assert.match(BRIDGE_SOURCE, /async function staleIndexPaths[\s\S]{0,400}git\.statusMatrix\(/);
    assert.match(bridge, /ref: 'main', force: true, filepaths: repair/);
    assert.match(bridge, /protectPathsFromJson\(args\.protect\)/);
  });
});
