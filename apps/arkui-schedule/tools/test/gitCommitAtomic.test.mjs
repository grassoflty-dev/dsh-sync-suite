import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('gitCommitAtomic.test.mjs');

// Compiled pure models use extension-less relative './model.js' specifiers (ArkTS style).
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

const ETS = new URL('../../entry/src/main/ets/', import.meta.url);
const src = (rel) => readFileSync(new URL(rel, ETS), 'utf8').replace(/\r\n/g, '\n');

const { GitCommitLock } = await import('../.build/model/gitCommitLock.js');
const { runCyclePure } = await import('../.build/model/syncCycle.js');

const FIRST_PATH = 'timeline/2026-11-27/summary.json';
const DAY = '2026-11-28';
const TIMELINE_PATH = `timeline/${DAY}/records.json`;
const FIRST_MESSAGE = '[v2] sync 2 days';
const SYNC_MESSAGE = '[v2] sync 1 days';

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/** Fixed number of microtask turns — deterministic scheduling, never wall-clock time. */
async function microtasks(count = 40) {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
}

/** A faithful stand-in for BridgeGitRunner's singleton buffer + bridge call. */
function recordingBridge() {
  const events = [];
  const commits = [];
  let pending = [];
  return {
    events,
    commits,
    get pending() { return pending; },
    async addPaths(paths) {
      pending = paths.slice();
      events.push(`add:${paths[0]}`);
    },
    async commit(message) {
      commits.push({ message, paths: pending.slice() });
      pending = [];
      events.push(`commit:${message}`);
    },
    async pushMain() { events.push('push'); }
  };
}

// ---------------------------------------------------------------- GCA-01/02: forced interleaving

test('GCA-01 locked writers: sync cannot enter addPaths inside first add→commit→push', async () => {
  const lock = new GitCommitLock();
  assert.equal(lock.active(), 0, '前置条件：闸必须空闲');
  const bridge = recordingBridge();
  const holdFirst = deferred();
  const firstAtAdd = deferred();

  const first = lock.run(async () => {
    bridge.events.push('first-enter');
    await bridge.addPaths([FIRST_PATH]);
    bridge.events.push('first-at-add');
    firstAtAdd.resolve();
    await holdFirst.promise; // 强制窗口：此刻任何无闸写者都会覆盖 pendingPaths
    await bridge.commit(FIRST_MESSAGE);
    await bridge.pushMain();
    bridge.events.push('first-done');
  });

  await firstAtAdd.promise;
  const sync = lock.run(async () => {
    bridge.events.push('sync-enter');
    await bridge.addPaths([TIMELINE_PATH]);
    await bridge.commit(SYNC_MESSAGE);
    await bridge.pushMain();
    bridge.events.push('sync-done');
  });

  await microtasks();
  assert.equal(
    bridge.events.includes(`add:${TIMELINE_PATH}`), false,
    '同步周期不得在第一轮写者持闸期间触碰共享缓冲');
  assert.equal(bridge.pending.length, 1, '第一轮路径仍独占缓冲');
  assert.equal(bridge.pending[0], FIRST_PATH);

  holdFirst.resolve();
  await Promise.all([first, sync]);
  assert.deepEqual(bridge.events, [
    'first-enter', `add:${FIRST_PATH}`, 'first-at-add',
    `commit:${FIRST_MESSAGE}`, 'push', 'first-done',
    'sync-enter', `add:${TIMELINE_PATH}`, `commit:${SYNC_MESSAGE}`, 'push', 'sync-done'
  ]);
  assert.deepEqual(bridge.commits, [
    { message: FIRST_MESSAGE, paths: [FIRST_PATH] },
    { message: SYNC_MESSAGE, paths: [TIMELINE_PATH] }
  ], '两次提交各带各的缓冲路径：共享 pendingPaths 不被另一写口覆盖；闸只消除缓冲竞态，'
    + '落盘后被周期扫到的发现竞态由 mod-app-first-commit-reconcile 在闸内对账处理');
  assert.equal(lock.active(), 0, '闸必须在成功路径释放');
});

test('GCA-02 negative control: the same interleaving corrupts the buffer with the lock removed', async () => {
  // This is the mutation GCA-01 catches: drop withWriteLock from either writer.
  const bridge = recordingBridge();
  const holdFirst = deferred();
  const firstAtAdd = deferred();
  const syncAtAdd = deferred();
  const holdSync = deferred();

  const first = (async () => {
    await bridge.addPaths([FIRST_PATH]);
    firstAtAdd.resolve();
    await holdFirst.promise;
    await bridge.commit(FIRST_MESSAGE); // 此刻 pending 已被同步写口覆盖
    await bridge.pushMain();
  })();

  await firstAtAdd.promise;
  const sync = (async () => {
    await bridge.addPaths([TIMELINE_PATH]);
    syncAtAdd.resolve();
    await holdSync.promise;
    await bridge.commit(SYNC_MESSAGE);
    await bridge.pushMain();
  })();

  await syncAtAdd.promise;
  holdFirst.resolve(); // 第一轮提交先落地，但提交的是同步写口缓冲的路径
  await first;
  holdSync.resolve(); // 第一轮提交完成后才放同步提交（仍拿到空缓冲）
  await sync;

  assert.deepEqual(bridge.commits[0],
    { message: FIRST_MESSAGE, paths: [TIMELINE_PATH] },
    '无闸时时间线路径被提交在 `chats: delete <id>` 下（review 的点名坏结果）');
  assert.deepEqual(bridge.commits[1],
    { message: SYNC_MESSAGE, paths: [] },
    '第一轮行留在工作区未提交，两个写口却都走完了成功路径');
});

test('GCA-02b negative control: an exception releases the lock (no deadlock on throw)', async () => {
  const lock = new GitCommitLock();
  await assert.rejects(lock.run(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(lock.active(), 0, '异常路径也必须释放闸');
  // 后续任务仍能进入：尾巴被归一，没有卡在前一次的 rejection 上。
  assert.equal(await lock.run(async () => 42), 42);
  assert.equal(lock.active(), 0);
});

// ---------------------------------------------------------------- GCA-03: real compiled cycle

function makeGatePort(withLock) {
  const events = [];
  const commits = [];
  const pending = [];
  const lock = new GitCommitLock();
  const entered = deferred();
  const release = deferred();
  const secondEntered = deferred();
  let addCalls = 0;
  return {
    events,
    commits,
    pending,
    async fetchMain() {},
    async headSha() { return '0'.repeat(40); },
    async originMainSha() { return '0'.repeat(40); },
    async showMain(path) {
      return path === 'timeline/schema.json' ? JSON.stringify({ schemaVersion: 2 }) : '';
    },
    async branchName() { return 'main'; },
    async headRelation() { return 'equal'; },
    async fastForward() {},
    async addPaths(paths) {
      addCalls += 1;
      const call = addCalls;
      events.push(`add:${paths[0]}`);
      pending.length = 0;
      pending.push(...paths);
      if (call === 1) {
        entered.resolve();
        await release.promise;
      } else if (call === 2) {
        secondEntered.resolve();
      }
    },
    async commit(message) {
      events.push(`commit:${message}`);
      commits.push({ message, paths: pending.slice() });
      pending.length = 0;
    },
    async pushMain() { events.push('push'); },
    async resetHardOrigin() { events.push('reset'); },
    async listRemoteDays() { return []; },
    withWriteLock: withLock ? (task) => lock.run(task) : undefined,
    firstEntered: entered.promise,
    secondEntered: secondEntered.promise,
    releaseFirst: release.resolve,
    get addCalls() { return addCalls; }
  };
}

const readDay = async () => ({ records: '', deleted: '', restore: '' });
const dirtyPathsOf = async () => [TIMELINE_PATH];
const cycle = (port) => runCyclePure(
  port, [DAY], readDay, [], new Date('2026-11-28T12:00:00.000Z'),
  undefined, undefined, dirtyPathsOf);

async function interleavingProbe(withLock) {
  const port = makeGatePort(withLock);
  const first = cycle(port);
  await port.firstEntered; // 第一个周期已停在 addPaths 之后
  const second = cycle(port);
  const sentinel = (async () => { await microtasks(); return 'yielded'; })();
  const winner = await Promise.race([
    port.secondEntered.then(() => 'entered'),
    sentinel
  ]);
  port.releaseFirst();
  const results = await Promise.all([first, second]);
  return { port, winner, results };
}

test('GCA-03 compiled runCyclePure serializes its own add→commit→push via the port lock', async () => {
  const { port, winner, results } = await interleavingProbe(true);
  assert.equal(winner, 'yielded',
    '第二个周期不得在第一个周期的 add→commit→push 完成前进入临界区');
  assert.equal(results[0].ok, true, results[0].message);
  assert.equal(results[1].ok, true, results[1].message);
  assert.deepEqual(port.events, [
    `add:${TIMELINE_PATH}`, `commit:${SYNC_MESSAGE}`, 'push',
    `add:${TIMELINE_PATH}`, `commit:${SYNC_MESSAGE}`, 'push'
  ]);
  assert.deepEqual(port.commits.map((c) => c.paths), [[TIMELINE_PATH], [TIMELINE_PATH]]);
});

test('GCA-03b negative control: the same compiled model without the port lock interleaves', async () => {
  const { winner } = await interleavingProbe(false);
  assert.equal(winner, 'entered',
    '摘掉 GitPort.withWriteLock 后第二个周期会闯入第一个的 add→commit 窗口——GCA-03 正是抓这个突变');
});

// ---------------------------------------------------------------- GCA-04: wiring guards

test('GCA-04 sync takes the write lock; buffer drain, subject and trailers unchanged', () => {
  const lockSrc = src('model/gitCommitLock.ts');
  const cycleSrc = src('model/syncCycle.ts');
  const runnerSrc = src('services/gitRunner.ets');

  assert.match(lockSrc, /export class GitCommitLock/);
  assert.match(lockSrc, /this\.tail = result\.then\(/, '失败尾巴必须归一，不能卡闸');
  assert.match(lockSrc, /finally[\s\S]{0,120}this\.activeTasks -= 1/, '抛错路径必须释放闸');

  assert.match(runnerSrc, /private readonly writeLock: GitCommitLock = new GitCommitLock\(\)/);
  assert.match(runnerSrc, /withWriteLock<T>\(task: \(\) => Promise<T>\): Promise<T>/);
  assert.match(runnerSrc, /return this\.writeLock\.run\(task\)/, 'runner 只有一把实例级闸');

  assert.match(cycleSrc, /withWriteLock\?<T>\(task: \(\) => Promise<T>\): Promise<T>;/);
  assert.match(cycleSrc, /async function runGitWrite<T>\(port: GitPort, task: \(\) => Promise<T>\): Promise<T>/);
  // b61 retarget（旧钉 2 → 3）：第三处写口是 b61 搁浅 ahead 恢复推送——ahead 且门禁码
  // E_NOT_SYNCED 时在同一把闸内只做既有 port.pushMain()（published stranded HEAD），
  // 随后重新 fetch + 重新推导关系。本文件 src 不剥注释，故只认调用形状
  // `runGitWrite(port, async`，注释里的字面量不计入。
  assert.equal((cycleSrc.match(/runGitWrite\(port, async/g) || []).length, 3,
    'bootstrap、普通周期与 b61 ahead 恢复三处写口都必须进闸');
  // b61 恢复写口钉死（加强）：(a) 在 runGitWrite 闸内；(b) 只调 pushMain，不 add/commit、
  // 不是本周期尾段推送；(c) 整条恢复分支绝不 resetHardOrigin（会丢弃搁浅提交）。
  const recoveryAt = cycleSrc.indexOf("relation === 'ahead' && gate.code === 'E_NOT_SYNCED'");
  assert.ok(recoveryAt >= 0, 'b61 ahead 恢复分支必须存在（ahead 且门禁码 E_NOT_SYNCED）');
  const recoveryBody = cycleSrc.slice(recoveryAt);
  const recoveryEnd = recoveryBody.indexOf('strandedRecovered = true;');
  assert.ok(recoveryEnd > 0, 'b61 恢复分支必须以 strandedRecovered 收口');
  const recoveryBranch = recoveryBody.slice(0, recoveryEnd);
  assert.match(recoveryBranch, /runGitWrite\(port, async \(\)[^\n]*\n\s*await port\.pushMain\(\);/,
    'b61 恢复推送必须在 runGitWrite 闸内只调 pushMain');
  assert.equal((recoveryBranch.match(/await port\.pushMain\(\);/g) || []).length, 1,
    'b61 恢复分支恰好一次 pushMain（不是尾段推送的副本）');
  assert.doesNotMatch(recoveryBranch, /port\.commit\(|port\.addPaths\(|port\.resetHardOrigin\(/,
    'b61 恢复分支绝不建新提交、绝不 resetHardOrigin');
  assert.doesNotMatch(recoveryBranch, /resetHardOrigin\(/,
    'b61 恢复分支零 resetHardOrigin 调用');
  // (d) 既有两处写口形状不变的正向钉：bootstrap 仍 commit→push 进闸，
  // 普通周期尾段仍在 commit(subject) 之后于同一闸内 pushMain。
  assert.match(cycleSrc, /await port\.commit\(BOOTSTRAP_COMMIT_MESSAGE\);[\s\S]{0,120}await port\.pushMain\(\);/,
    'bootstrap 写口形状不变（commit 后在闸内 pushMain）');
  assert.match(cycleSrc, /await port\.commit\(`\$\{COMMIT_PREFIX\}\$\{touchedDays\} days`\);[\s\S]{0,400}await port\.pushMain\(\);/,
    '普通周期写口形状不变（commit 后在闸内 pushMain）');
  assert.match(cycleSrc, /`\$\{COMMIT_PREFIX\}\$\{touchedDays\} days`/, 'subject 不能漂移');

  // runner 的缓冲仍存在，但只在 commit 里排空一次；桥参数与白名单保持原样。
  assert.equal((runnerSrc.match(/this\.pendingPaths = \[\]/g) || []).length, 1,
    'pendingPaths 只能被 commit 排空一次');
  assert.match(runnerSrc, /v2Git\('addCommit', args\)/);
});
