#!/usr/bin/env node
/**
 * b39 / D-1：**从 git 对象里读回执**（真实 git fixture，不用 isomorphic-git、不联网）。
 *
 * 真机证据（`docs/VERIFICATION.md` §15.25.5 D-1）：平板拉取后 `refs/heads/main` 与
 * `refs/remotes/origin/main` 都前进到 `2aac734`、`objects/pack` 也有新包，但 `.git/index`
 * 仍是旧的 1176 B，工作树 `chat-requests/` 里**只有请求文件**，电脑提交上去的
 * `<id>.ack.json` 始终不在工作树里。而旧读法只读工作树文件，所以平板结构上永远看不到回执。
 *
 * 本文件用**普通 git** 复现那个状态，并钉住新读法（`model/chatAckRead.ts`）：
 * 1. 先 fetch，再 `git update-ref refs/heads/main refs/remotes/origin/main`——**不** checkout、
 *    **不** reset，于是 ref 前进而 index / 工作树原地不动，与设备逐字同形；
 * 2. 固定 fixture 不变式：工作树里**没有** ack 文件（只读工作树的读法看不见它）；
 * 3. Gate 1：`resolveAckText(null, 对象原文)` + `parseAck` 能拿到 failed 回执，`entryOf(..., 'object')`
 *    对 created 回执给「本机还没同步到」的文案；
 * 4. Gate 2：`git cat-file blob refs/remotes/origin/main:<ack 路径>` 与桌面推上去的字节逐字相等；
 * 5. 优先级 / 健壮性：对象胜过工作树、对象缺失用工作树、两边都空 ⇒ 空、坏 id ⇒ 空路径。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（与 pendingUploadDiagnosis.test.mjs /
// chatHideWriteScope.test.mjs 同一套解析钩子）；chatAckRead.js 会 import './chatRequest'。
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

const { ackReadWindow, ackRelPathOf, resolveAckText } = await import('../.build/model/chatAckRead.js');
const {
  DETAIL_CREATED, DETAIL_CREATED_STALE, DETAIL_FAILED_PREFIX, entryOf, parseAck, parseRequest
} = await import('../.build/model/chatRequest.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
/** 夹具根：`.tmp/b39/app/`（`.tmp/` 已 gitignore；先建目录再 mkdtemp，干净检出也能跑）。 */
const FIXTURE_ROOT = join(REPO_ROOT, '.tmp', 'b39', 'app');

const ID = 'cr-0000000000000001';
const ACK_REL = `chat-requests/${ID}.ack.json`;
const REQUEST_REL = `chat-requests/${ID}.json`;
const CREATED_AT = 1796296586092;
const ACK_AT = 1796296628993;

/** 请求文件正文（键序与契约一致：v, requestId, state, title, createdAt, deviceId；一行 + LF）。 */
const REQUEST_TEXT = `${JSON.stringify({
  v: 1, requestId: ID, state: 'pending', title: 'b39-ack-from-objects', createdAt: CREATED_AT, deviceId: 'phone-a'
})}\n`;

/**
 * 桌面推上去的 failed 回执：D-2 那条 lane 新加的**具体** code（旧平板的封闭集合会把它整条丢掉）。
 * 消息是冻结的单行中文句，平板逐字渲染在 `DETAIL_FAILED_PREFIX` 之后。
 */
const ACK_MESSAGE = '电脑端没有 chat 会话模式，未创建会话';
const ACK_TEXT = `${JSON.stringify({
  v: 1, requestId: ID, state: 'failed', sessionId: '', code: 'E_SESSION_PRESET_UNKNOWN',
  message: ACK_MESSAGE, at: ACK_AT
})}\n`;

const GIT_ID = ['-c', 'user.name=b39', '-c', 'user.email=b39@localhost'];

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
  const dir = mkdtempSync(join(FIXTURE_ROOT, 'ack-objects-'));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * 复现 §15.25.5 的设备状态：bare 远端 + desktop / tablet 两个 clone；
 * 平板写请求并推送 → 桌面拉取、写 failed ack、推送 → 平板 **只 fetch + update-ref**。
 */
function makeFixture() {
  const work = makeTempDir();
  const remote = join(work, 'remote.git');
  const tablet = join(work, 'tablet');
  const desktop = join(work, 'desktop');

  git(work, ['init', '-b', 'main', '--bare', remote]);
  git(work, ['clone', remote, tablet]);
  // 空仓 clone 之后平板是唯一写者：先落请求文件，再推上去，桌面才有东西可拉。
  mkdirSync(join(tablet, 'chat-requests'), { recursive: true });
  writeFileSync(join(tablet, REQUEST_REL), REQUEST_TEXT);
  git(tablet, ['add', '-A']);
  git(tablet, ['commit', '-m', '[v2] sync 0 days']);
  git(tablet, ['push', '-u', 'origin', 'main']);

  git(work, ['clone', remote, desktop]);
  git(desktop, ['pull', '--ff-only', 'origin', 'main']);
  writeFileSync(join(desktop, ACK_REL), ACK_TEXT);
  git(desktop, ['add', '-A']);
  git(desktop, ['commit', '-m', '[v2] sync 0 days']);
  git(desktop, ['push', 'origin', 'main']);
  const pushedSha = git(desktop, ['rev-parse', 'HEAD']).trim();

  // 设备那一跳：fetch 只写 refs/remotes/origin/main；update-ref 只动本地分支指针。
  // **不** checkout、**不** reset —— 工作树与 index 必须保持拉取前的样子。
  git(tablet, ['fetch', 'origin']);
  git(tablet, ['update-ref', 'refs/heads/main', 'refs/remotes/origin/main']);

  return { work, remote, tablet, desktop, pushedSha };
}

describe('b39 D-1：回执从 git 对象读（真 git fixture，工作树不动）', () => {
  const fixture = makeFixture();
  const request = parseRequest(REQUEST_TEXT);

  test('AK-01 固定 fixture 不变式：ref 已前进，但工作树里没有 ack 文件', () => {
    const head = git(fixture.tablet, ['rev-parse', 'HEAD']).trim();
    const origin = git(fixture.tablet, ['rev-parse', 'refs/remotes/origin/main']).trim();
    assert.equal(head, fixture.pushedSha, '本地 main 必须已快进到桌面那次推送');
    assert.equal(origin, fixture.pushedSha, 'refs/remotes/origin/main 必须指向同一提交');
    // 这就是设备上 19:21 的形状：ref 前进、objects 有包、工作树只有请求文件。
    assert.equal(existsSync(join(fixture.tablet, ACK_REL)), false,
      '工作树里不得出现 ack（否则本 fixture 证明不了「只读工作树看不见回执」）');
    assert.deepEqual(readdirSync(join(fixture.tablet, 'chat-requests')), [`${ID}.json`],
      'chat-requests/ 里只有平板自己的请求文件');
    // 反向确认：index 没有跟着前进，ack 在 HEAD 里但在 index/工作树里缺失。
    const status = git(fixture.tablet, ['status', '--porcelain']);
    assert.match(status, new RegExp(`D\\s+${ACK_REL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      `update-ref 之后 ack 必须表现为「HEAD 有、index/工作树没有」：${status}`);
  });

  test('AK-02 Gate 2：origin/main 的对象字节与桌面推送的逐字相等', () => {
    const blob = git(fixture.tablet, ['cat-file', 'blob', `refs/remotes/origin/main:${ACK_REL}`]);
    assert.equal(blob, ACK_TEXT, '对象里的 ack 必须与桌面写下的字节完全一致');
    assert.equal(readFileSync(join(fixture.desktop, ACK_REL), 'utf8'), ACK_TEXT);
  });

  test('AK-03 Gate 1：对象原文 ⇒ failed 回执可解析、可渲染（新 code 不再被封闭集合吞掉）', () => {
    const objectText = git(fixture.tablet, ['cat-file', 'blob', `refs/remotes/origin/main:${ACK_REL}`]);
    const resolved = resolveAckText(null, objectText);
    assert.deepEqual(resolved, { text: objectText, source: 'object' });
    const ack = parseAck(resolved.text);
    assert.notEqual(ack, null, 'D-2 新 code 必须仍被解析（否则旧平板永远显示 pending）');
    assert.equal(ack.state, 'failed');
    assert.equal(ack.sessionId, '');
    assert.equal(ack.code, 'E_SESSION_PRESET_UNKNOWN');
    assert.equal(ack.requestId, ID);
    const entry = entryOf(request, ack, CREATED_AT + 1000, resolved.source);
    assert.equal(entry.view, 'failed');
    assert.equal(entry.detail, `${DETAIL_FAILED_PREFIX}${ACK_MESSAGE}`);
    assert.equal(entry.detail, '电脑未能创建：电脑端没有 chat 会话模式，未创建会话');
    assert.equal(entry.sessionId, '', 'failed 不得暴露 sessionId');
  });

  test('AK-04 Gate 1：created 回执来自对象 ⇒ D-3 的「本机还没同步到」文案', () => {
    const createdText = `${JSON.stringify({
      v: 1, requestId: ID, state: 'created', sessionId: 'sess-b39', code: '', message: '', at: ACK_AT
    })}\n`;
    const resolved = resolveAckText(null, createdText);
    assert.equal(resolved.source, 'object');
    const ack = parseAck(resolved.text);
    assert.equal(ack.state, 'created');
    const stale = entryOf(request, ack, CREATED_AT + 1000, 'object');
    assert.equal(stale.view, 'created');
    assert.equal(stale.detail, DETAIL_CREATED_STALE);
    assert.equal(stale.detail, '电脑已创建；本机还没同步到，下拉刷新后出现在列表');
    assert.equal(stale.sessionId, 'sess-b39', 'created 仍要暴露 sessionId（可打开会话）');
    // 3 参调用（今天的样子）逐字不变；工作树来源也不变。
    assert.equal(entryOf(request, ack, CREATED_AT + 1000).detail, DETAIL_CREATED);
    assert.equal(entryOf(request, ack, CREATED_AT + 1000, 'worktree').detail, DETAIL_CREATED);
    assert.equal(entryOf(request, ack, CREATED_AT + 1000, '').detail, DETAIL_CREATED);
    // failed / expired / pending 一律不受来源影响：只有 created 会「还没同步到」。
    const failed = parseAck(ACK_TEXT);
    assert.equal(entryOf(request, failed, CREATED_AT + 1000, 'object').detail,
      `${DETAIL_FAILED_PREFIX}${ACK_MESSAGE}`);
    assert.equal(entryOf(request, null, CREATED_AT + 1000, 'object').detail,
      entryOf(request, null, CREATED_AT + 1000).detail);
  });

  test('AK-05 优先级：对象非空即胜出；否则用工作树；两边都空 ⇒ 空', () => {
    assert.deepEqual(resolveAckText('worktree-bytes', 'object-bytes'),
      { text: 'object-bytes', source: 'object' });
    assert.deepEqual(resolveAckText('worktree-bytes', ''), { text: 'worktree-bytes', source: 'worktree' });
    assert.deepEqual(resolveAckText('worktree-bytes', null), { text: 'worktree-bytes', source: 'worktree' });
    assert.deepEqual(resolveAckText(null, null), { text: '', source: '' });
    assert.deepEqual(resolveAckText('', ''), { text: '', source: '' });
    assert.deepEqual(resolveAckText(null, ''), { text: '', source: '' });
    // 对象在前：空字符串 / null 的对象文本不能挤掉工作树里的回执；但**非空**的对象文本
    // （哪怕是空白）就是对象赢 —— 这正是下面这条断言，别读反了。
    assert.equal(resolveAckText('ack-from-worktree', '  ').source, 'object');
  });

  test('AK-06 健壮性：任何怪输入都不抛，且不假装有回执', () => {
    for (const [worktree, object] of [
      [undefined, undefined], [undefined, 'obj'], ['wt', undefined], [0, 0], [{}, []], [true, false]
    ]) {
      const resolved = resolveAckText(worktree, object);
      assert.equal(typeof resolved.text, 'string');
      assert.ok(resolved.source === '' || resolved.source === 'object' || resolved.source === 'worktree');
      if (resolved.text.length === 0) {
        assert.equal(resolved.source, '');
      }
    }
    assert.deepEqual(resolveAckText(undefined, 'obj'), { text: 'obj', source: 'object' });
    assert.deepEqual(resolveAckText(0, 0), { text: '', source: '' });
  });

  test('AK-07 ackRelPathOf：合法 id 拼出契约路径，非法 id 一律空串', () => {
    assert.equal(ackRelPathOf(ID), ACK_REL);
    assert.equal(ackRelPathOf('cr-0123456789abcdef'), 'chat-requests/cr-0123456789abcdef.ack.json');
    for (const bad of ['', 'cr-1', 'cr-0123456789ABCDEF', 'cr-0123456789abcde', 'cr-0123456789abcdef0',
      'chat-requests/cr-0123456789abcdef.ack.json', '../cr-0123456789abcdef', null, undefined, 42]) {
      assert.equal(ackRelPathOf(bad), '', `非法 id 必须给空路径：${String(bad)}`);
    }
  });

  test('AK-08 对象读取窗口：连续刷新覆盖互不相交的行，每行最终都轮到（修复轮 P3-b）', () => {
    // 行数 = 2×预算：两次刷新必须正好覆盖全部 64 行且互不重叠。
    const first = ackReadWindow(64, 0, 32);
    assert.deepEqual(first, { start: 0, count: 32, next: 32 });
    const second = ackReadWindow(64, first.next, 32);
    assert.deepEqual(second, { start: 32, count: 32, next: 0 });
    const covered = new Set();
    for (let i = 0; i < first.count; i++) {
      covered.add((first.start + i) % 64);
    }
    for (let i = 0; i < second.count; i++) {
      const row = (second.start + i) % 64;
      assert.equal(covered.has(row), false, `第 ${row} 行被两次刷新重复覆盖`);
      covered.add(row);
    }
    assert.equal(covered.size, 64, '两次刷新合起来覆盖全部行');
    // 行数 ≤ 预算 ⇒ 窗口就是全部行，起点归零（不会因为游标残留而漏行）。
    assert.deepEqual(ackReadWindow(10, 7, 32), { start: 7, count: 10, next: 0 });
    // 100 行 / 预算 32：连续几次刷新后每一行都轮到（环行推进，不会永远饿死尾部）。
    const seen = new Set();
    let cursor = 0;
    for (let refresh = 0; refresh < 4; refresh++) {
      const window = ackReadWindow(100, cursor, 32);
      for (let i = 0; i < window.count; i++) {
        seen.add((window.start + i) % 100);
      }
      cursor = window.next;
    }
    assert.equal(seen.size, 100, '每一行最终都要轮到对象读取');
    // 非法输入不抛。
    assert.deepEqual(ackReadWindow(0, 0, 32), { start: 0, count: 0, next: 0 });
    assert.deepEqual(ackReadWindow(-3, -1, 0), { start: 0, count: 0, next: 0 });
    assert.deepEqual(ackReadWindow(Number.NaN, Number.NaN, Number.NaN), { start: 0, count: 0, next: 0 });
  });
});
