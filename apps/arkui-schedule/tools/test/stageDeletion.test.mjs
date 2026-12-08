#!/usr/bin/env node
/**
 * b57 / 幽灵 index 条目：**index 里有、HEAD 与工作树都没有** 的路径，不许再把整个同步周期打死。
 *
 * 真机证据（本轮的复现对象）：平板仓库里 `chat-declarations/tab-2ebaed4487652e01.json`
 * 只在 index 里（`git status --porcelain` = `AD`），HEAD 与工作树都没有这个文件。
 * 上传范围把它留在 v2 的提交集合里（`syncUploadScope.ts:301-304` 的上传例外），
 * 于是 `addCommit` 里对缺失文件调 `git.add` → isomorphic-git 抛 `NotFoundError`
 * → 桥的分类器（`git-bridge.js:414-415`）把它说成「远端仓库为空，或分支/引用不存在」，
 * 周期在 commit/push 之前就死掉，两条本该上传的 timeline 文件也一起上不去。
 *
 * 本文件钉住的契约（行为为主，源码形状只做最少的边界证明）：
 *
 * - T-DEL-1（P0）`AD` 幽灵态下 `addCommit` 必须 typed 成功：两条 timeline 进提交、幽灵路径不在树里、
 *   三个路径的 `status --porcelain` 清零（幽灵**被 staged 删除**，不是被无视），推送到 bare 远端同样成立；
 *   并且提交的改动集合**恰好**是预期的那几条，一条都不许扩大。
 * - T-DEL-2 幽灵那一轮（树没变）与生产口径的空 `paths: []` 都不产出提交：HEAD oid、可达提交数、
 *   对象库里的提交对象数三者一律不变；`statusMatrix` 里幽灵行消失。对照：真有改动时**恰好**提交一次
 *   （守卫不许退化成「永不提交」）。
 * - T-DEL-3 正常路径不变 + 数据安全：**存在**于磁盘的白名单文件一律走 `add`，绝不被 `remove`；
 *   提交后磁盘字节逐字节不变。
 * - T-DEL-4 缺失且未跟踪的路径 ⇒ 诚实 typed 失败：错误文本点名该路径、不许出现「远端仓库为空」，HEAD 不动。
 * - T-DEL-5 上传范围**必须**继续保留这条幽灵路径（纯模块，修复前后都绿：它记录的是范围契约，
 *   丢掉它等于把真实待上传文件也一起丢掉）。
 * - T-DEL-6 源码形状：`addCommit` 块读 `statusMatrix`，`git.remove` 只按单个 `filepath` 调用，
 *   且位置在 workdir 判定之后。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * 仓库根：从本文件位置向上找「本仓」锚点。
 *
 * 为什么不用 `resolve(HERE,'..','..')`：本文件的字节会被原样复制到 `.tmp/b57-red/` 做红证
 * （对冻结的修复前桥跑同一套断言，见 `.tmp/b57-red/`）。用锚点向上找，副本无需改任何路径，
 * 两份文件**只差一行**（载入哪个 git-bridge.js），红证结论才只反映桥的字节差异。
 */
function findRepoRoot(start) {
  let dir = start;
  for (let depth = 0; depth < 8; depth++) {
    if (existsSync(join(dir, 'apps/arkui-schedule/entry/src/main/resources/rawfile/git/isomorphic-git.js'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) { break; }
    dir = parent;
  }
  throw new Error(`无法定位仓库根（从 ${start} 向上没找到 apps/arkui-schedule）`);
}

const REPO_ROOT = findRepoRoot(HERE);
const APP_ROOT = join(REPO_ROOT, 'apps', 'arkui-schedule');
const { requireOverlayRestored } = await import(pathToFileURL(join(APP_ROOT, 'tools/test/guard.mjs')).href);

requireOverlayRestored('stageDeletion.test.mjs');

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（与本仓其它纯模型测试同一套解析钩子）。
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

const GIT_DIR = join(APP_ROOT, 'entry/src/main/resources/rawfile/git');
const ISO_PATH = join(GIT_DIR, 'isomorphic-git.js');
/** 被测桥源码。红证（`.tmp/b57-red/stageDeletion.red.test.mjs`）只把这一行换成冻结副本的路径。 */
const BRIDGE_PATH = join(GIT_DIR, 'git-bridge.js');
const BRIDGE_SOURCE = readFileSync(BRIDGE_PATH, 'utf8');
const nodeRequire = createRequire(import.meta.url);
/** 夹具根：`.tmp/b57/app/`（`.tmp/` 已 gitignore，不进仓库）。 */
const FIXTURE_ROOT = join(REPO_ROOT, '.tmp', 'b57', 'app');

// `-c` 身份 + 关掉行尾转换：断言里有逐字节比较，不能让 autocrlf 插手。
const GIT_ID = ['-c', 'user.name=b57', '-c', 'user.email=b57@localhost', '-c', 'core.autocrlf=false'];

/** 真机那条幽灵声明的 id（index-only 路径的字面量）。 */
const DECL_ID = 'tab-2ebaed4487652e01';
const DECL_REL = `chat-declarations/${DECL_ID}.json`;
const DECL_TEXT = `{"id":"${DECL_ID}","title":"幽灵声明","kind":"chat","createdAt":1796296628993}\n`;
const SCHEMA_REL = 'timeline/schema.json';
const SCHEMA_TEXT = '{"schemaVersion":2}\n';

const DAY7 = '2026-12-07';
const DAY8 = '2026-12-08';
const DAY7_REL = `timeline/${DAY7}/records.json`;
const DAY8_REL = `timeline/${DAY8}/records.json`;
const IDS_1207 = [
  'mxcukqhz-recn', 'mxcuk016-m94h', 'mxcumbxf-o5h5', 'mxcun4kh-mqkq', 'mxcuo6aw-v2lg',
  'mxcuow62-zztp', 'mxcupep2-aqi0', 'mxcuq0o9-z0fj', 'mxcuvcgl-os17', 'mxcvfrqm-39z5'
];
const IDS_1208 = ['mxedkahz-e7p7'];
/** 最小但真实形状：records.json 是 id 数组的 JSON 数组（本套只比字节，不解析业务字段）。 */
function recordsText(ids) {
  return `${JSON.stringify(ids.map((id) => ({ id })))}\n`;
}
const RECORDS_1207_TEXT = recordsText(IDS_1207);
const RECORDS_1208_TEXT = recordsText(IDS_1208);
/** T-DEL-3 的未跟踪真实日文件（字节 B，提交后必须逐字节不变）。 */
const NEW_DAY_REL = 'timeline/2026-12-10/records.json';
const NEW_DAY_TEXT = 'B-BYTES-DO-NOT-TOUCH\n';
const SCHEMA_LOCAL_TEXT = '{"schemaVersion":2,"localNote":"b57"}\n';
/** T-DEL-4：磁盘上没有、也没被 git 跟踪的路径。 */
const GHOST_REL = 'timeline/2026-12-09/records.json';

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
  const dir = mkdtempSync(join(FIXTURE_ROOT, 'stage-del-'));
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
    const id = `s${++seq}`;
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
  authorName: 'b57', authorEmail: 'b57@localhost'
};

/** 建 host + 载桥，返回 `(op, args) => Promise<event>`（每次调用带同一份 CFG）。 */
function bridgeOf(repoRoot, source = BRIDGE_SOURCE) {
  const host = createHost(repoRoot);
  const bridge = loadBridge(host, source);
  return (op, args) => host.call(bridge, op, { ...CFG, ...args });
}

/**
 * 幽灵 index 夹具：bare 远端 + tablet。
 *
 * tablet 的历史：① 提交声明文件与 schema.json 并推送；② 提交该声明的删除并推送
 * ⇒ HEAD 与工作树都不再有它。③ 用 `git update-index --add --cacheinfo` 把 HEAD 那版 blob
 * 重新塞回 index —— 这就是真机上 `AD chat-declarations/<id>.json` 的实况（index 里唯一存在）。
 * 随后在磁盘上写下两条**真实**的日文件（未跟踪），它们本该随本轮上传。
 */
function makePhantomFixture(options = {}) {
  const withTimeline = options.withTimeline !== false;
  const work = makeTempDir();
  const remote = join(work, 'remote.git');
  const tablet = join(work, 'tablet');
  g(['init', '-b', 'main', '--bare', remote], work);
  g(['clone', remote, tablet], work);
  mkdirSync(join(tablet, 'chat-declarations'), { recursive: true });
  mkdirSync(join(tablet, 'timeline'), { recursive: true });
  writeFileSync(join(tablet, SCHEMA_REL), SCHEMA_TEXT);
  writeFileSync(join(tablet, DECL_REL), DECL_TEXT);
  g(['add', '-A'], tablet);
  g(['commit', '-m', '[v2] sync 0 days'], tablet);
  g(['push', '-u', 'origin', 'main'], tablet);
  const declBlob = g(['rev-parse', `HEAD:${DECL_REL}`], tablet).trim();
  g(['rm', '--', DECL_REL], tablet);
  g(['commit', '-m', '[v2] sync 0 days'], tablet);
  g(['push', 'origin', 'main'], tablet);
  assert.equal(existsSync(join(tablet, DECL_REL)), false, '夹具：工作树里没有那条声明');
  assert.equal(g(['ls-tree', '-r', '--name-only', 'HEAD', '--', 'chat-declarations/'], tablet).trim(), '',
    '夹具：HEAD 里没有那条声明');
  // 幽灵态：只让 index 记住它（mode,blob,path 三段式）。
  g(['update-index', '--add', '--cacheinfo', `100644,${declBlob},${DECL_REL}`], tablet);
  const porcelain = g(['status', '--porcelain'], tablet);
  assert.match(porcelain, new RegExp(`^AD\\s+${DECL_REL}$`, 'm'),
    `夹具：index-only 路径必须显示成 AD，实测：\n${porcelain}`);
  // 本轮真正要上传的两条日文件（未跟踪、内容真实）。`withTimeline:false` 时不留它们，
  // 用来复现「这一轮除了幽灵什么都没脏」的生产形状。
  if (withTimeline) {
    mkdirSync(join(tablet, 'timeline', DAY7), { recursive: true });
    mkdirSync(join(tablet, `timeline/${DAY8}`), { recursive: true });
    writeFileSync(join(tablet, DAY7_REL), RECORDS_1207_TEXT);
    writeFileSync(join(tablet, DAY8_REL), RECORDS_1208_TEXT);
  }
  return { work, remote, tablet, declBlob };
}

/** 干净夹具：HEAD = origin/main，工作树干净（不含幽灵态），供「正常提交」与「诚实报错」两组使用。 */
function makeCleanFixture() {
  const work = makeTempDir();
  const remote = join(work, 'remote.git');
  const tablet = join(work, 'tablet');
  g(['init', '-b', 'main', '--bare', remote], work);
  g(['clone', remote, tablet], work);
  mkdirSync(join(tablet, 'chat-declarations'), { recursive: true });
  mkdirSync(join(tablet, 'timeline'), { recursive: true });
  writeFileSync(join(tablet, SCHEMA_REL), SCHEMA_TEXT);
  writeFileSync(join(tablet, DECL_REL), DECL_TEXT);
  g(['add', '-A'], tablet);
  g(['commit', '-m', '[v2] sync 0 days'], tablet);
  g(['push', '-u', 'origin', 'main'], tablet);
  assert.equal(g(['status', '--porcelain'], tablet).trim(), '', '夹具：工作区必须干净');
  return { work, remote, tablet, head: g(['rev-parse', 'HEAD'], tablet).trim() };
}

/** 远端 bare 仓库里某个提交的某个文件正文（逐字节比较用）。 */
function remoteFile(remote, revPath) {
  return execFileSync('git', ['--git-dir', remote, 'show', revPath], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  });
}

/** 某个提交的完整路径清单（判定「树里到底有没有它」）。 */
function treeOf(repo, rev = 'HEAD') {
  return g(['ls-tree', '-r', '--name-only', rev], repo).split('\n').filter((line) => line.length > 0);
}

/** 对象库里 commit 对象的个数（含不可达对象）—— 用来证明「一个空提交对象都没被造出来」。 */
function commitObjectCount(repo) {
  return g(['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)'], repo)
    .split('\n').filter((line) => line.endsWith(' commit')).length;
}

describe('b57 / 幽灵 index 条目：addCommit 必须 staged 删除而不是撞死（真桥 + 真仓库）', () => {
  test('T-DEL-1 AD 幽灵路径不再打死周期：两条日文件进提交、幽灵路径不在树里、推送同样成立', async () => {
    const fx = makePhantomFixture();
    const call = bridgeOf(fx.tablet);

    const commit = await call('v2Git', {
      op: 'addCommit',
      paths: JSON.stringify([DECL_REL, DAY7_REL, DAY8_REL]),
      message: `[v2] sync 2 days`
    });
    assert.equal(commit.ok, true,
      `AD 幽灵态下 addCommit 必须 typed 成功，实测失败：${JSON.stringify(commit.error)}`);

    // ① 两条日文件真的进了提交（逐字节）。
    const tree = treeOf(fx.tablet);
    assert.ok(tree.includes(DAY7_REL), `提交树里必须有 ${DAY7_REL}，实测：${JSON.stringify(tree)}`);
    assert.ok(tree.includes(DAY8_REL), `提交树里必须有 ${DAY8_REL}，实测：${JSON.stringify(tree)}`);
    assert.equal(g(['show', `HEAD:${DAY7_REL}`], fx.tablet), RECORDS_1207_TEXT, '12-07 的字节必须原样进树');
    assert.equal(g(['show', `HEAD:${DAY8_REL}`], fx.tablet), RECORDS_1208_TEXT, '12-08 的字节必须原样进树');
    // 夹具自带校验：12-07 恰好是那 10 个 id。
    assert.deepEqual(JSON.parse(g(['show', `HEAD:${DAY7_REL}`], fx.tablet)).map((rec) => rec.id).sort(),
      IDS_1207.slice().sort(), '12-07 必须恰好含那 10 条记录');
    // ② 幽灵路径不在提交树里。
    assert.equal(tree.includes(DECL_REL), false, `提交树里不许有幽灵路径：${JSON.stringify(tree)}`);
    // ③ 幽灵被 staged 删除（不是被无视）：三个路径的 status 全部清零。
    const porcelain = g(['status', '--porcelain', '--', DECL_REL, DAY7_REL, DAY8_REL], fx.tablet).trim();
    assert.equal(porcelain, '', `幽灵必须被 staged 删除、日文件必须已提交，实测残留：\n${porcelain}`);

    // ④ 改动集合**恰好**是预期的这些，一条都不许扩大。
    //    注意父提交已经不含幽灵路径（那条删除是上一轮提交的），所以这里它是「无变化」而不是 D：
    //    `git.remove` 只清 index 那条幽灵记录，树的其余部分不动。若父提交仍含它，同一断言会多一条 D。
    const diff = g(['diff', '--name-status', 'HEAD~1', 'HEAD', '-z'], fx.tablet)
      .split('\0').filter((entry) => entry.length > 0);
    const pairs = [];
    for (let i = 0; i < diff.length; i += 2) { pairs.push(`${diff[i]}\t${diff[i + 1]}`); }
    assert.deepEqual(pairs.slice().sort(), [`A\t${DAY7_REL}`, `A\t${DAY8_REL}`].sort(),
      `提交必须恰好包含这两条新增（不得扩大、不得少），实测：${JSON.stringify(pairs)}`);
    assert.equal(g(['diff', '--name-status', 'HEAD~1', 'HEAD'], fx.tablet).includes(DECL_REL), false,
      '父提交已无幽灵路径 ⇒ 本次提交不得在它上面留下任何改动记录（既非 A 也非 D）');

    // ⑤ push 到本地 bare 远端：同样的结论在远端成立。
    g(['push', 'origin', 'main'], fx.tablet);
    assert.equal(remoteFile(fx.remote, `main:${DAY7_REL}`), RECORDS_1207_TEXT, '远端必须拿到 12-07（逐字节）');
    assert.equal(remoteFile(fx.remote, `main:${DAY8_REL}`), RECORDS_1208_TEXT, '远端必须拿到 12-08（逐字节）');
    const remoteTree = execFileSync('git', ['--git-dir', fx.remote, 'ls-tree', '-r', '--name-only', 'main'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\n');
    assert.equal(remoteTree.includes(DECL_REL), false, '远端分支里也不许出现幽灵路径');
  });

  test('T-DEL-2 幽灵那一轮不产出空提交；真有改动时仍然恰好提交一次（守卫不许退化成永不提交）', async () => {
    // 生产形状：这一轮的 stage 集合里**只有**那条幽灵（上传例外），别的一点都不脏。
    const fx = makePhantomFixture({ withTimeline: false });
    const call = bridgeOf(fx.tablet);
    const headBefore = g(['rev-parse', 'HEAD'], fx.tablet).trim();
    const commitsBefore = commitObjectCount(fx.tablet);
    assert.equal(g(['rev-list', '--count', 'HEAD'], fx.tablet).trim(), '2', '夹具：初提交 + 删除提交');

    // ① 只提那条幽灵：remove 之后 index 与 HEAD 一致、树没变 ⇒ 不许产出提交。
    const ghostOnly = await call('v2Git', {
      op: 'addCommit', paths: JSON.stringify([DECL_REL]), message: '[v2] sync 0 days'
    });
    assert.equal(ghostOnly.ok, true, `只有幽灵也必须 typed 成功，实测：${JSON.stringify(ghostOnly.error)}`);
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), headBefore,
      '幽灵被 staged 删除之后树与父提交相同 ⇒ 不许产出提交（HEAD oid 必须不变）。注意：' +
      'vendored isomorphic-git 1.25.3 在树与父提交相同时**仍会造一个空提交**（已实测），' +
      '所以 addCommit 必须自己判「这一轮 stage 前后没有任何差异就跳过 commit」，' +
      '不能指望 commit 抛 NothingToCommit');
    assert.equal(commitObjectCount(fx.tablet), commitsBefore,
      '连一个空的 [v2] sync 0 days 提交对象都不许造出来（对象库里提交对象数必须不变）');
    assert.equal(g(['rev-list', '--count', 'HEAD'], fx.tablet).trim(), '2', '可达提交数不变');
    const ghostPorcelain = g(['status', '--porcelain', '--', DECL_REL], fx.tablet).trim();
    assert.equal(ghostPorcelain, '', `幽灵必须被 staged 删除（index 已与 HEAD 一致），实测残留：${ghostPorcelain}`);
    const ghostRows = (await globalThis.git.statusMatrix(
      { fs: nodeRequire('node:fs'), dir: fx.tablet.replace(/\\/g, '/') })).filter((row) => row[0] === DECL_REL);
    assert.deepEqual(ghostRows, [], `statusMatrix 不许再有幽灵路径的行，实测：${JSON.stringify(ghostRows)}`);

    // ② 生产口径的空集合（`stagePathsForCycle` 什么都没算出来时就是这个形状）。
    const noop = await call('v2Git', { op: 'addCommit', paths: JSON.stringify([]), message: '[v2] sync 0 days' });
    assert.equal(noop.ok, true, `空集合必须 typed 成功（不是报错），实测：${JSON.stringify(noop.error)}`);
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), headBefore, '空集合同样不许产出空提交');
    assert.equal(commitObjectCount(fx.tablet), commitsBefore, '空集合连提交对象都不许造');

    // ③ 对照：真有改动时必须**恰好**提交一次 —— 否则「永不提交」也能让上面两组变绿。
    mkdirSync(join(fx.tablet, 'timeline', DAY7), { recursive: true });
    writeFileSync(join(fx.tablet, DAY7_REL), RECORDS_1207_TEXT);
    const real = await call('v2Git', {
      op: 'addCommit', paths: JSON.stringify([DAY7_REL]), message: '[v2] sync 2 days'
    });
    assert.equal(real.ok, true, `有真实改动时必须提交，实测：${JSON.stringify(real.error)}`);
    assert.notEqual(g(['rev-parse', 'HEAD'], fx.tablet).trim(), headBefore, '有真实改动时 HEAD 必须前进');
    assert.equal(commitObjectCount(fx.tablet), commitsBefore + 1,
      '有改动时恰好产出一个提交对象（不多不少）');
    assert.equal(g(['rev-list', '--count', 'HEAD'], fx.tablet).trim(), '3', '提交数：初提交 + 删除 + 这一轮');
    assert.equal(g(['show', `HEAD:${DAY7_REL}`], fx.tablet), RECORDS_1207_TEXT, '这次提交必须真的带上那条日文件');
  });

  test('T-DEL-3 正常提交不变 + 数据安全：存在于磁盘的白名单文件只 add 绝不 remove，字节不动', async () => {
    const fx = makeCleanFixture();
    // 未跟踪的日文件（字节 B）+ 已跟踪、磁盘上被改过的 schema.json。
    mkdirSync(join(fx.tablet, 'timeline/2026-12-10'), { recursive: true });
    writeFileSync(join(fx.tablet, NEW_DAY_REL), NEW_DAY_TEXT);
    writeFileSync(join(fx.tablet, SCHEMA_REL), SCHEMA_LOCAL_TEXT);
    const call = bridgeOf(fx.tablet);

    const commit = await call('v2Git', {
      op: 'addCommit', paths: JSON.stringify([NEW_DAY_REL, SCHEMA_REL]), message: '[v2] sync 1 days'
    });
    assert.equal(commit.ok, true, `正常提交不得回归：${JSON.stringify(commit.error)}`);

    // 提交内容正确。
    assert.equal(g(['show', `HEAD:${NEW_DAY_REL}`], fx.tablet), NEW_DAY_TEXT, '未跟踪的日文件必须进提交');
    assert.equal(g(['show', `HEAD:${SCHEMA_REL}`], fx.tablet), SCHEMA_LOCAL_TEXT, '已跟踪文件的改动必须进提交');

    // 数据安全：文件仍在、字节一个不改（修复若对「存在的文件」误用 remove 就会在这里炸）。
    assert.equal(existsSync(join(fx.tablet, NEW_DAY_REL)), true, '存在且被 add 的文件绝不许被删掉');
    assert.equal(readFileSync(join(fx.tablet, NEW_DAY_REL), 'utf8'), NEW_DAY_TEXT, '磁盘字节必须仍是 B');
    assert.equal(existsSync(join(fx.tablet, SCHEMA_REL)), true, '已跟踪文件提交后仍必须在磁盘上');
    assert.equal(readFileSync(join(fx.tablet, SCHEMA_REL), 'utf8'), SCHEMA_LOCAL_TEXT, '已跟踪文件字节必须不变');
    assert.equal(g(['status', '--porcelain', '--', NEW_DAY_REL, SCHEMA_REL], fx.tablet).trim(), '',
      '提交后这两个路径必须是干净的');
    // 对照：同一次提交没把别的白名单文件顺手删掉。
    assert.equal(g(['show', `HEAD:${DECL_REL}`], fx.tablet), DECL_TEXT, '另一条声明不许被这次提交带走');
  });

  test('T-DEL-4 磁盘上没有且未跟踪的路径 ⇒ 诚实 typed 失败：点名字面量、不说远端为空、HEAD 不动', async () => {
    const fx = makeCleanFixture();
    const call = bridgeOf(fx.tablet);
    assert.equal(existsSync(join(fx.tablet, GHOST_REL)), false, '夹具：该路径确实不存在');

    const result = await call('v2Git', {
      op: 'addCommit', paths: JSON.stringify([GHOST_REL]), message: '[v2] sync 0 days'
    });
    assert.equal(result.ok, false, '缺失且未跟踪的路径必须 typed 失败，不许假装提交成功');
    const message = String(result.error && result.error.message);
    assert.ok(message.includes(GHOST_REL),
      `错误文本必须点名那条路径（用户要能照着修），实测：${message}`);
    assert.equal(message.includes('远端仓库为空'), false,
      `缺失的本地路径不许被说成「远端仓库为空」：${message}`);
    assert.equal(g(['rev-parse', 'HEAD'], fx.tablet).trim(), fx.head, '失败时一个提交都不许产出（HEAD 不动）');
    assert.equal(g(['status', '--porcelain'], fx.tablet).trim(), '', '失败时 index 也不许被写脏');
  });
});

describe('b57 / 上传范围与源码形状', () => {
  test('T-DEL-5 上传范围必须继续保留幽灵路径（它不是可以丢掉的垃圾，而是待上传的文件）', async () => {
    const scope = await import(pathToFileURL(join(APP_ROOT, 'tools/.build/model/syncUploadScope.js')).href);
    const staged = scope.stagePathsForCycle([], [DECL_REL], []);
    assert.ok(staged.includes(DECL_REL),
      `days 为空也照样随周期走（上传例外），实测：${JSON.stringify(staged)}`);
    const split = scope.partitionDirtyPaths([DECL_REL, 'devices/tablet-b/open.jsonl']);
    assert.ok(split.uploadable.includes(DECL_REL), '分区里必须算「可上传」（它确实是一条待上传的声明）');
    assert.deepEqual(split.notUploadable, ['devices/tablet-b/open.jsonl'], '外机目录照旧不可上传');
  });

  test('T-DEL-6 源码形状：addCommit 读 statusMatrix，git.remove 只按单个 filepath 且在 workdir 判定之后', () => {
    const start = BRIDGE_SOURCE.indexOf("if (op === 'addCommit')");
    assert.ok(start >= 0, '桥必须仍有 addCommit 分支');
    const end = BRIDGE_SOURCE.indexOf("if (op === 'push')", start);
    assert.ok(end > start, 'addCommit 块之后必须紧跟 push 分支（切片锚点）');
    const block = BRIDGE_SOURCE.slice(start, end);
    assert.ok(block.length > 500, '切片必须覆盖整个 addCommit 块（不能 vacuous pass）');

    // ① 决策依据：一次性把 statusMatrix 读出来（不是靠 add 抛错再猜）。
    assert.match(block, /statusMatrix/, 'addCommit 必须读 statusMatrix 再决定 add / remove');
    // ② 幽灵的处理手段真的在。
    assert.match(block, /git\.remove\s*\(/, 'addCommit 块里必须有 git.remove（否则幽灵只能靠撞错误）');

    // ③ remove 必须是「单个 filepath」：不带 recursive / force / ref / 通配。
    const removeCalls = [...block.matchAll(/git\.remove\s*\(([\s\S]{0,400}?)\)\s*;/g)].map((m) => m[1]);
    assert.ok(removeCalls.length > 0, '必须能切出 git.remove 的实参（否则形状断言没有意义）');
    for (const args of removeCalls) {
      assert.match(args, /filepath\s*:/, `git.remove 必须只针对单个 filepath，实测实参：${args}`);
      for (const banned of ['recursive', 'force', '*']) {
        assert.equal(args.includes(banned), false,
          `git.remove 不许带 ${banned}（只 stage 这一条路径的删除），实测实参：${args}`);
      }
    }

    // ④ 位置：remove 在 workdir 判定之后（先判「工作树里还有没有」，再决定 add / remove）。
    const workdirAt = block.search(/workdir/i);
    assert.ok(workdirAt >= 0, 'addCommit 必须拿 statusMatrix 的 workdir 列做判定（工作树里还有没有）');
    assert.ok(block.indexOf('git.remove(') > workdirAt,
      'git.remove 必须在 workdir 判定之后：先看文件在不在，再决定 stage 删除');
  });
});
