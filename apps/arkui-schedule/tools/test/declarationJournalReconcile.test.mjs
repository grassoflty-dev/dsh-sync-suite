// b40 / mod-chat-declaration-durability —— 真 `reconcile()` 的行为单测（评审 R1 / R13 的收口）。
//
// 前置（与其它纯逻辑单测同一口径）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/declarationJournalReconcile.test.mjs
//
// 为什么从 `.ets` 里截方法本体跑：`services/declarationJournalStore.ets` 依赖 ArkTS 运行时（@kit.*），
// Node 不能直接 import；本文件照 `chatHide.test.mjs` 的既有做法，把真实 class 截出来、tsc 转译、
// 接上**假 fs** 执行 —— 跑的是生产方法本体，不是复刻品。复刻体一旦漂移，本文件不会跟着红。
//
// 覆盖（对应派单的 a–g）：
//   DJX-10 (a) 模拟 hard reset（仓库里声明文件已没了、没有载荷）⇒ 从记录逐字恢复；
//   DJX-11 (b) 载荷已发布（chats/<id>/meta.json 在）⇒ 删掉仓库那份声明文件 + 记录出队；
//   DJX-12 (c) 记录不存在 / 为空 ⇒ 零写入、零 git 调用（一次仓库路径的访问都没有）；
//   DJX-13 (d) 记录读 / 写失败、剪除失败、未预期异常 ⇒ 全部 typed、永远不抛；
//   DJX-14 (e) 字节比较在前：同字节不写；不同字（错误正文）才按记录重写；
//   DJX-15 (f) 记录路径在仓库之外，且不在上传范围 / 提交集合里；
//   DJX-16 (g) 没有载荷 ⇒ 剪除分支一次都不跑（记录与声明文件都不动）；
//   DJX-20..22 接线：`declare()` 记记录的顺序、唯一调用点、依赖方向（无运行时循环 import）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

import { matchBrace, stripComments } from './helpers/etsSource.mjs';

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

const ts = (await import('typescript')).default;
const journalModel = await import('../.build/model/declarationJournal.js');
const declarationModel = await import('../.build/model/chatDeclaration.js');
const { isUploadableTimelinePath, stagePathsForCycle } = await import('../.build/model/syncUploadScope.js');

const {
  JOURNAL_FILE_NAME, JOURNAL_REASON_CORRUPT, JOURNAL_REASON_PRUNE_FAILED, JOURNAL_REASON_PRUNE_UNSAVED,
  JOURNAL_REASON_READ_FAILED, JOURNAL_REASON_REPO_MISSING, JOURNAL_REASON_RESTORE_FAILED,
  JOURNAL_REASON_WRITE_FAILED, journalTextOf
} = journalModel;
const { buildDeclarationText } = declarationModel;

const APP = new URL('../../', import.meta.url);
const STORE_REL = 'entry/src/main/ets/services/declarationJournalStore.ets';
const DECL_STORE_REL = 'entry/src/main/ets/services/chatDeclarationStore.ets';
const SYNC_STORE_REL = 'entry/src/main/ets/services/syncProtocolStore.ets';

const STORE_SRC = readFileSync(new URL(STORE_REL, APP), 'utf8');
const DECL_STORE_SRC = readFileSync(new URL(DECL_STORE_REL, APP), 'utf8');
const SYNC_STORE_SRC = readFileSync(new URL(SYNC_STORE_REL, APP), 'utf8');
const STORE_CODE = stripComments(STORE_SRC);

// ---------------------------------------------------------------- 从真实源码截出 class 并转译

/** 真实 class 的区间（`export class DeclarationJournalStore {` → 配对右花括号）。 */
function storeClassText(code) {
  const header = 'export class DeclarationJournalStore ';
  const at = code.indexOf(header);
  assert.ok(at >= 0, '必须读到真实 class DeclarationJournalStore');
  const [start, end] = matchBrace(code, at + header.length);
  return code.slice(at, end);
}

/** class 之前的一切（模块常量 + 两个纯助手）：去掉 import / `export` 关键字，其余原样带进 harness。 */
function preludeText(code, classAt) {
  const head = code.slice(0, classAt);
  return head
    .replace(/^import[\s\S]*?from '[^']+';\n/gm, '')
    .replace(/^export\s+/gm, '');
}

/** 被截出的 class 依赖的模型符号（全部由测试显式注入，缺失即大声失败）。 */
const EXTERNAL = [
  'JOURNAL_FILE_NAME', 'JOURNAL_REASON_CORRUPT', 'JOURNAL_REASON_PRUNE_FAILED',
  'JOURNAL_REASON_PRUNE_UNSAVED', 'JOURNAL_REASON_READ_FAILED', 'JOURNAL_REASON_REPO_MISSING',
  'JOURNAL_REASON_RESTORE_FAILED', 'JOURNAL_REASON_WRITE_FAILED',
  'dropEntry', 'isJournalEntry', 'journalDroppedReason', 'journalTextOf', 'parseJournal', 'upsertEntry',
  'buildDeclarationText', 'declarationPathOf'
];
for (const name of EXTERNAL) {
  assert.notEqual(journalModel[name] ?? declarationModel[name], undefined,
    `截出的 class 依赖 ${name}，模型必须导出它`);
}

const CLASS_AT = STORE_CODE.indexOf('export class DeclarationJournalStore ');
assert.ok(CLASS_AT > 0, '必须读到真实 class DeclarationJournalStore');
const PRELUDE = preludeText(STORE_CODE, CLASS_AT);
assert.match(PRELUDE, /function cleanOutcome\(/);
assert.match(PRELUDE, /function cleanDir\(/);
assert.match(PRELUDE, /const REPO_DIR_NAME: string = 'git-repo';/);

const HARNESS_JS = ts.transpileModule(
  `${PRELUDE}\n${storeClassText(STORE_CODE).replace(/^export\s+/, '')}`,
  { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.None } }
).outputText;

/** 假 fs：内存文件表 + 失败注入 + 全量调用迹（写入 / rename / unlink / mkdir 分开记）。 */
function fakeDisk(initialFiles = {}, initialDirs = []) {
  const files = new Map(Object.entries(initialFiles));
  const dirs = new Set(initialDirs);
  const fail = { open: null, write: null, read: null, rename: null, unlink: null };
  const trace = {
    writes: [], renames: [], unlinks: [], mkdirs: [], reads: [], opens: [], access: []
  };
  const pathOfFd = (fd) => (typeof fd === 'string' ? fd : fd !== null && fd.path !== undefined ? fd.path : '');
  const fs = {
    OpenMode: { READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
    accessSync(path) {
      trace.access.push(path);
      if (files.has(path) || dirs.has(path)) {
        return true;
      }
      throw new Error(`ENOENT ${path}`);
    },
    readTextSync(path) {
      trace.reads.push(path);
      if (typeof fail.read === 'function' && fail.read(path)) {
        throw new Error(`EIO ${path}`);
      }
      if (!files.has(path)) {
        throw new Error(`ENOENT ${path}`);
      }
      return files.get(path);
    },
    openSync(path) {
      trace.opens.push(path);
      if (typeof fail.open === 'function' && fail.open(path)) {
        throw new Error(`EIO ${path}`);
      }
      files.set(path, '');
      return { fd: path };
    },
    writeSync(fd, text) {
      const path = pathOfFd(fd);
      if (typeof fail.write === 'function' && fail.write(path)) {
        throw new Error(`EIO ${path}`);
      }
      files.set(path, (files.get(path) ?? '') + text);
      trace.writes.push({ path, text });
    },
    closeSync() {},
    renameSync(from, to) {
      if (typeof fail.rename === 'function' && fail.rename(from, to)) {
        throw new Error(`EIO ${from}`);
      }
      if (!files.has(from)) {
        throw new Error(`ENOENT ${from}`);
      }
      files.set(to, files.get(from));
      files.delete(from);
      trace.renames.push([from, to]);
    },
    unlinkSync(path) {
      if (typeof fail.unlink === 'function' && fail.unlink(path)) {
        throw new Error(`EIO ${path}`);
      }
      if (!files.has(path)) {
        throw new Error(`ENOENT ${path}`);
      }
      files.delete(path);
      trace.unlinks.push(path);
    },
    mkdirSync(path) {
      trace.mkdirs.push(path);
      dirs.add(path);
    },
    listFileSync(dir) {
      const out = [];
      for (const path of files.keys()) {
        if (path.startsWith(`${dir}/`)) {
          out.push(path.slice(dir.length + 1));
        }
      }
      return out;
    }
  };
  return { fs, files, dirs, fail, trace };
}

/** 用假 fs + 真模型构造一个**生产 class** 的实例（可覆盖个别模型符号以注入异常）。 */
function makeStore(disk, overrides = {}) {
  const params = EXTERNAL.map((name) => (overrides[name] !== undefined
    ? overrides[name]
    : journalModel[name] ?? declarationModel[name]));
  const Factory = new Function('fs', ...EXTERNAL, `${HARNESS_JS}\nreturn DeclarationJournalStore;`);
  const Store = Factory(disk.fs, ...params);
  return new Store();
}

// ---------------------------------------------------------------- 夹具

const ID = 'tab-0123456789abcdef';
const ID2 = 'tab-ffffffffffffffff';
const CREATED_AT = 1796296628993;
const FILES_DIR = '/app/files';
const ROOT = `${FILES_DIR}/git-repo`;
const JOURNAL = `${FILES_DIR}/${JOURNAL_FILE_NAME}`;
const DECL_DIR = `${ROOT}/chat-declarations`;
const DECL = `${DECL_DIR}/${ID}.json`;

/** 一条记录（四个字段与声明同源）。 */
function entry(overrides = {}) {
  return { id: ID, title: '标题', kind: 'chat', createdAt: CREATED_AT, ...overrides };
}

/** 记录对应的声明正文（与 `declare()` 写下的字节同形）。 */
function declarationText(item = entry()) {
  return buildDeclarationText(item.id, item.title, item.kind, item.createdAt);
}

function baseDirs() {
  return [FILES_DIR, ROOT, DECL_DIR];
}

/** 一次 reconcile 的结果断言（只比三个字段；reason 空串 = 干净）。 */
function assertOutcome(outcome, expected) {
  assert.deepEqual(
    { restored: outcome.restored, pruned: outcome.pruned, reason: outcome.reason },
    expected
  );
}

describe('DJX (a) 模拟 hard reset：记录把声明文件逐字恢复回来', () => {
  test('DJX-10 提交被 reset 抹掉（文件没了、没有载荷）⇒ restored=1，字节与原来逐字相同', async () => {
    const original = declarationText();
    assert.notEqual(original, '', '前置：声明正文合法');
    // reset 之后：记录仍在仓库外的 filesDir，声明目录还在但文件没了，chats/ 下什么都没有。
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]) }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);

    assertOutcome(outcome, { restored: 1, pruned: 0, reason: '' });
    assert.equal(disk.files.get(DECL), original, '恢复出来的字节必须与当初写下的逐字相同');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '载荷还没发布 ⇒ 记录保留');
    assert.deepEqual(disk.trace.unlinks, [], '恢复路径不删除任何文件');
    assert.deepEqual(disk.trace.mkdirs, [], '目录还在时不得建目录');
    assert.deepEqual(disk.trace.renames.map((pair) => pair[1]), [DECL], '只有一次原子替换，目标是声明文件');
    // 第二次运行是幂等的：字节已相同 ⇒ 零写入。
    const again = await store.reconcile(FILES_DIR);
    assertOutcome(again, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.trace.renames.length, 1, '第二次不得再写');
    // 恢复出来的文件必须是**这一轮周期**能提交的路径（否则恢复要再等 5 分钟）。
    const rel = declarationModel.declarationPathOf(ID);
    assert.equal(rel, `chat-declarations/${ID}.json`);
    assert.deepEqual(stagePathsForCycle([], [rel], []), [rel],
      '恢复的文件落在可上传的窄例外里，随同一轮 commit/push 出发');
  });

  test('DJX-10b 声明目录也一起没了 ⇒ 先建目录再恢复（仍然逐字相同）', async () => {
    const original = declarationText();
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]) }, [FILES_DIR, ROOT]);
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 1, pruned: 0, reason: '' });
    assert.equal(disk.files.get(DECL), original);
    assert.deepEqual(disk.trace.mkdirs, [DECL_DIR], '只在目录真的缺失时才建它');
  });

  test('DJX-10c 两条记录分别恢复（顺序稳定、逐条独立）', async () => {
    const second = entry({ id: ID2, title: '第二条', kind: 'dots' });
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry(), second]) }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 2, pruned: 0, reason: '' });
    assert.equal(disk.files.get(DECL), declarationText());
    assert.equal(disk.files.get(`${DECL_DIR}/${ID2}.json`), declarationText(second));
  });
});

describe('DJX (b) 载荷已发布：删文件与出队**分两轮**（F-P3-3：被拒的 push 不能把记录一起带走）', () => {
  test('DJX-11a 第一轮：载荷 + 声明文件都在 ⇒ 只删文件，记录**保留**、零记录写入', async () => {
    const metaPath = `${ROOT}/chats/${ID}/meta.json`;
    const sessionPath = `${ROOT}/chats/${ID}/session.jsonl`;
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry()]),
      [DECL]: declarationText(),
      [metaPath]: '{"title":"标题","messageCount":2}',
      [sessionPath]: '{"type":"session"}\n'
    }, baseDirs());
    const store = makeStore(disk);
    const first = await store.reconcile(FILES_DIR);

    assertOutcome(first, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.files.has(DECL), false, '已发布 ⇒ 平板那份声明文件必须删掉');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]),
      '删除还没进仓库 ⇒ 记录必须留到下一次确认（否则 push 被拒就再没人剪它）');
    assert.deepEqual(disk.trace.renames, [], '这一轮不许写记录（只删文件）');
    assert.deepEqual(disk.trace.unlinks, [DECL], '只删这一个文件');
    assert.equal(disk.files.get(metaPath), '{"title":"标题","messageCount":2}', 'meta.json 不动');
    assert.equal(disk.files.get(sessionPath), '{"type":"session"}\n', 'session.jsonl 不动');
    assert.deepEqual(disk.trace.writes.filter((item) => item.path.startsWith(`${ROOT}/chats/`)), [],
      '绝不写 chats/<id>/**');
  });

  test('DJX-11b 第二轮：周期开始时文件已不在 ⇒ 出队（缺席 = 上一次删除真的进了仓库）', async () => {
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry()]),
      [DECL]: declarationText(),
      [`${ROOT}/chats/${ID}/meta.json`]: '{}'
    }, baseDirs());
    const store = makeStore(disk);
    const first = await store.reconcile(FILES_DIR);
    assertOutcome(first, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '第一轮之后记录还在');

    const second = await store.reconcile(FILES_DIR);
    assertOutcome(second, { restored: 0, pruned: 1, reason: '' });
    assert.equal(disk.files.get(JOURNAL), '{"entries":[]}\n', '文件缺席确认后，记录出队');
    assert.deepEqual(disk.trace.unlinks, [DECL], '第二轮没有文件可删（不重复删）');
    assert.equal(disk.trace.renames.length, 1, '第二轮恰好一次原子替换（写记录）');
    assert.deepEqual(disk.trace.renames[0][1], JOURNAL, '写的是记录文件，不是仓库里的任何东西');

    // 第三轮：记录已空 ⇒ 零写入。
    const third = await store.reconcile(FILES_DIR);
    assertOutcome(third, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.trace.renames.length, 1, '第三轮零写入');
  });

  test('DJX-11c 模拟 push 被拒（reset 把文件恢复回来）⇒ 下一轮再删一次，记录仍保留', async () => {
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry()]),
      [DECL]: declarationText(),
      [`${ROOT}/chats/${ID}/meta.json`]: '{}'
    }, baseDirs());
    const store = makeStore(disk);
    const first = await store.reconcile(FILES_DIR);
    assertOutcome(first, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.files.has(DECL), false);

    // 被拒的 push：resetHardOrigin 把声明文件从 origin/main 恢复回工作树（记录在仓库外，不受影响）。
    disk.files.set(DECL, declarationText());
    const second = await store.reconcile(FILES_DIR);
    assertOutcome(second, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.files.has(DECL), false, '恢复回来的文件必须再删一次（收敛，不是放弃）');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '记录仍在：还没确认删除进仓库');
    assert.deepEqual(disk.trace.unlinks, [DECL, DECL], '总共两次删除，每次都是同一个文件');
    assert.deepEqual(disk.trace.renames, [], '两轮都没写记录');

    // 再一个周期（文件真的不在了）⇒ 才出队。
    const third = await store.reconcile(FILES_DIR);
    assertOutcome(third, { restored: 0, pruned: 1, reason: '' });
    assert.equal(disk.files.get(JOURNAL), '{"entries":[]}\n');
  });

  test('DJX-11d 除平板自己那份声明外，任何一轮都不删除别的东西', async () => {
    const other = entry({ id: ID2, title: '第二条' });
    const metaPath = `${ROOT}/chats/${ID}/meta.json`;
    const sessionPath = `${ROOT}/chats/${ID}/session.jsonl`;
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry(), other]),
      [DECL]: declarationText(),
      [`${DECL_DIR}/${ID2}.json`]: declarationText(other),
      [metaPath]: '{}',
      [sessionPath]: '{"type":"session"}\n',
      [`${ROOT}/chats/${ID2}/meta.json`]: '{}'
    }, baseDirs());
    const store = makeStore(disk);
    await store.reconcile(FILES_DIR);   // ID 删文件（保留记录），ID2 删文件（保留记录）
    disk.files.set(DECL, declarationText());  // 模拟一次被拒的 push 把 ID 的文件恢复
    await store.reconcile(FILES_DIR);   // 再删一次
    await store.reconcile(FILES_DIR);   // 两条都缺席 ⇒ 出队
    const unlinked = new Set(disk.trace.unlinks);
    assert.deepEqual([...unlinked].sort(), [DECL, `${DECL_DIR}/${ID2}.json`].sort(),
      '删除集合恰好是两个 id 的声明文件，没有第三个');
    for (const path of disk.trace.unlinks) {
      assert.equal(path.indexOf('/chats/') < 0, true, `不得删除 chats/**：${path}`);
      assert.equal(path === JOURNAL, false, '不得删除记录文件');
      assert.equal(path.indexOf('/timeline/') < 0, true, `不得删除 timeline/**：${path}`);
    }
    assert.equal(disk.files.has(metaPath), true);
    assert.equal(disk.files.get(sessionPath), '{"type":"session"}\n');
    assert.equal(disk.files.get(JOURNAL), '{"entries":[]}\n', '最后记录清空（文件仍在，大小固定）');
  });

  test('DJX-11e 载荷在、声明文件本来就不在 ⇒ 立刻出队（pruned=1，零删除）', async () => {
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry()]),
      [`${ROOT}/chats/${ID}/meta.json`]: '{}'
    }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 1, reason: '' });
    assert.deepEqual(disk.trace.unlinks, [], '没有文件可删就不删');
    assert.equal(disk.files.get(JOURNAL), '{"entries":[]}\n');
  });
});

describe('DJX (c) 没有记录 = 最便宜的 no-op（零写入、零 git 调用）', () => {
  test('DJX-12a 记录文件不存在 ⇒ 零 IO 变更，而且一次都没碰过仓库路径', async () => {
    const disk = fakeDisk({}, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: '' });
    assert.deepEqual(
      { opens: disk.trace.opens, writes: disk.trace.writes, renames: disk.trace.renames,
        unlinks: disk.trace.unlinks, mkdirs: disk.trace.mkdirs },
      { opens: [], writes: [], renames: [], unlinks: [], mkdirs: [] },
      '零写入'
    );
    assert.deepEqual(disk.trace.access.filter((path) => path.startsWith(`${ROOT}/`)), [],
      '连仓库路径都没访问过 ⇒ 不可能有 git 调用');
    assert.deepEqual(disk.trace.reads.filter((path) => path.startsWith(`${ROOT}/`)), []);
  });

  test('DJX-12b 记录文件存在但为空（含只有空白）⇒ 同样零写入', async () => {
    for (const text of ['', '   \n']) {
      const disk = fakeDisk({ [JOURNAL]: text }, baseDirs());
      const store = makeStore(disk);
      const outcome = await store.reconcile(FILES_DIR);
      assertOutcome(outcome, { restored: 0, pruned: 0, reason: '' });
      assert.deepEqual(disk.trace.renames, [], '不重写空记录');
      assert.deepEqual(disk.trace.unlinks, [], '不删空记录');
      assert.equal(disk.files.get(JOURNAL), text, '一个字节都不动');
    }
  });
});

describe('DJX (d) 读 / 写 / 剪除失败：全部 typed 原因，永远不抛', () => {
  test('DJX-13a 记录读不出 ⇒ READ_FAILED，零改动', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]) }, baseDirs());
    disk.fail.read = (path) => path === JOURNAL;
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: JOURNAL_REASON_READ_FAILED });
    assert.equal(disk.files.has(DECL), false);
    assert.deepEqual(disk.trace.renames, []);
  });

  test('DJX-13b 记录读不懂 ⇒ CORRUPT，原文件保留、不覆盖不删除', async () => {
    const disk = fakeDisk({ [JOURNAL]: 'not a journal' }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: JOURNAL_REASON_CORRUPT });
    assert.equal(disk.files.get(JOURNAL), 'not a journal', '读不懂的记录是事实的唯一副本：绝不覆盖');
    assert.deepEqual(disk.trace.renames, []);
    assert.deepEqual(disk.trace.unlinks, []);
  });

  test('DJX-13c append：记录写盘失败 / 读不出 / 读不懂 / 条目非法 ⇒ typed 原因，绝不抛', async () => {
    // 写盘失败（tmp 打不开）
    const disk = fakeDisk({}, [FILES_DIR]);
    disk.fail.open = (path) => path.startsWith(JOURNAL);
    const store = makeStore(disk);
    assert.equal(store.append(FILES_DIR, entry()), JOURNAL_REASON_WRITE_FAILED);
    assert.equal(disk.files.has(JOURNAL), false, '失败不留半个文件');

    // 记录读不出
    const unreadable = fakeDisk({ [JOURNAL]: journalTextOf([entry({ id: ID2 })]) }, [FILES_DIR]);
    unreadable.fail.read = (path) => path === JOURNAL;
    assert.equal(makeStore(unreadable).append(FILES_DIR, entry()), JOURNAL_REASON_READ_FAILED);

    // 记录读不懂：不覆盖
    const corrupt = fakeDisk({ [JOURNAL]: 'garbage' }, [FILES_DIR]);
    assert.equal(makeStore(corrupt).append(FILES_DIR, entry()), JOURNAL_REASON_CORRUPT);
    assert.equal(corrupt.files.get(JOURNAL), 'garbage');

    // 条目非法
    const good = fakeDisk({}, [FILES_DIR]);
    const goodStore = makeStore(good);
    assert.equal(goodStore.append(FILES_DIR, entry({ id: 'session-abc' })), JOURNAL_REASON_WRITE_FAILED);
    assert.equal(goodStore.append(FILES_DIR, entry({ title: '' })), JOURNAL_REASON_WRITE_FAILED);
    assert.equal(goodStore.append(FILES_DIR, entry({ kind: 'other' })), JOURNAL_REASON_WRITE_FAILED);
    assert.equal(goodStore.append('', entry()), JOURNAL_REASON_WRITE_FAILED, '没有目录也按写失败');
    assert.equal(good.files.has(JOURNAL), false);
  });

  test('DJX-13d append 成功写入逐字字节；重复追加同一事实零写入', async () => {
    const disk = fakeDisk({}, [FILES_DIR]);
    const store = makeStore(disk);
    assert.equal(store.append(FILES_DIR, entry()), '');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '记录字节由模型生成');
    const renamesAfterFirst = disk.trace.renames.length;
    assert.equal(store.append(FILES_DIR, entry()), '', '同一条事实再记一次仍报成功');
    assert.equal(disk.trace.renames.length, renamesAfterFirst, '一字不差 ⇒ 零写入');
    // 追加第二条：记录里两条，顺序稳定。
    assert.equal(store.append(FILES_DIR, entry({ id: ID2, title: '第二条' })), '');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry(), entry({ id: ID2, title: '第二条' })]));
  });

  test('DJX-13e 恢复写失败 ⇒ RESTORE_FAILED，记录保留（下次再试），不留残留', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]) }, baseDirs());
    disk.fail.open = (path) => path.startsWith(`${DECL_DIR}/`);
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: JOURNAL_REASON_RESTORE_FAILED });
    assert.equal(disk.files.has(DECL), false, '失败不得创建半个文件');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '记录保留');
    const leftovers = [...disk.files.keys()].filter((path) => path.indexOf('.tmp-') >= 0);
    assert.deepEqual(leftovers, [], '失败路径必须删掉自己的 tmp');
  });

  test('DJX-13f 剪除时删不掉声明文件 ⇒ PRUNE_FAILED，记录保留（绝不记录先丢）', async () => {
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry()]),
      [DECL]: declarationText(),
      [`${ROOT}/chats/${ID}/meta.json`]: '{}'
    }, baseDirs());
    disk.fail.unlink = (path) => path === DECL;
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: JOURNAL_REASON_PRUNE_FAILED });
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '记录必须保留，下一次再剪');
    assert.equal(disk.files.has(DECL), true);
  });

  test('DJX-13g 出队那一步记录写不回 ⇒ PRUNE_UNSAVED（文件早已缺席，下一次幂等再出队）', async () => {
    // 第二轮语义：声明文件在周期开始时已经不在 ⇒ 这一轮只做出队，失败也只影响出队。
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry()]),
      [`${ROOT}/chats/${ID}/meta.json`]: '{}'
    }, baseDirs());
    disk.fail.open = (path) => path.startsWith(JOURNAL);
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 1, reason: JOURNAL_REASON_PRUNE_UNSAVED });
    assert.equal(disk.files.has(DECL), false, '声明文件本来就不在（上一轮已删）');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '记录没删成 ⇒ 下次幂等再出队');
  });

  test('DJX-13h 未预期异常（模型解析抛错）⇒ 收敛成 typed 原因，reconcile 绝不 reject', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]) }, baseDirs());
    const store = makeStore(disk, {
      parseJournal: () => { throw new Error('boom'); }
    });
    let outcome = null;
    await assert.doesNotReject(async () => {
      outcome = await store.reconcile(FILES_DIR);
    });
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: JOURNAL_REASON_RESTORE_FAILED });
  });

  test('DJX-13i 仓库目录不在了 ⇒ REPO_MISSING，记录一个字节都不动', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]) }, [FILES_DIR]);
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: JOURNAL_REASON_REPO_MISSING });
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]));
    assert.deepEqual(disk.trace.renames, []);
  });
});

describe('DJX (e) 字节比较在前：不把正确内容盖掉，错误内容才修', () => {
  test('DJX-14a 文件已经逐字相同 ⇒ restored=0、零写入（不重复写同一个字节）', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]), [DECL]: declarationText() }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: '' });
    assert.deepEqual(disk.trace.opens, [], '一个字节都不写');
    assert.deepEqual(disk.trace.renames, []);
  });

  test('DJX-14b 文件正文不对（同 id、别的标题）⇒ 按记录重写成逐字正确的字节', async () => {
    const wrong = buildDeclarationText(ID, '旧标题', 'chat', CREATED_AT);
    assert.notEqual(wrong, declarationText(), '前置：正文确实不同');
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]), [DECL]: wrong }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 1, pruned: 0, reason: '' });
    assert.equal(disk.files.get(DECL), declarationText(), '以记录为准（记录就是当初那一条事实）');
  });

  test('DJX-14c 文件是空串（半写残留）⇒ 视为不同，重写', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]), [DECL]: '' }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 1, pruned: 0, reason: '' });
    assert.equal(disk.files.get(DECL), declarationText());
  });
});

describe('DJX (f) 记录住仓库之外，且不在上传范围 / 提交集合里', () => {
  test('DJX-15a journalPath 在 <filesDir> 根（不含 git-repo）；仓库根是另一个目录', () => {
    const disk = fakeDisk({}, baseDirs());
    const store = makeStore(disk);
    assert.equal(store.journalPath(FILES_DIR), JOURNAL);
    assert.equal(store.journalPath(`${FILES_DIR}/`), JOURNAL, '尾斜杠归一');
    assert.equal(store.journalPath(''), '');
    assert.equal(JOURNAL.includes('/git-repo/'), false, '记录绝不在工作副本里');
    assert.equal(store.repoRoot(FILES_DIR), ROOT);
    assert.equal(JOURNAL.startsWith(`${ROOT}/`), false);
    assert.equal(store.repoRoot(''), '');
  });

  test('DJX-15b 记录文件名不在上传范围，也进不了周期提交集合', () => {
    assert.equal(isUploadableTimelinePath(JOURNAL_FILE_NAME), false);
    assert.equal(isUploadableTimelinePath(`chat-declarations/${ID}.json`), true, '对照：声明文件本身可上传');
    const stage = stagePathsForCycle(
      [JOURNAL_FILE_NAME, `chat-declarations/${ID}.json`],
      [JOURNAL_FILE_NAME, `chat-declarations/${ID2}.json`],
      []
    );
    assert.deepEqual(stage, [`chat-declarations/${ID}.json`, `chat-declarations/${ID2}.json`],
      '提交集合只含声明文件；记录文件永远不出现');
  });

  test('DJX-15c 源码守卫：记录层不 import 任何服务 / 桥，也不碰提交集合与 timeline', () => {
    const code = STORE_CODE;
    for (const token of ['syncProtocolStore', 'chatDeclarationStore', 'gitRunner', 'GitSyncService',
      'syncController', 'git-bridge', 'stagePathsForCycle', 'isUploadableTimelinePath', "timeline/"]) {
      assert.equal(code.includes(token), false, `记录层不得依赖 / 触碰：${token}`);
    }
    // 只 import 纯模型（相对路径 + @kit.CoreFileKit），没有第二个服务依赖。
    const imports = [...code.matchAll(/^import[^\n]*from '([^']+)';$/gm)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['../model/chatDeclaration', '../model/declarationJournal', '@kit.CoreFileKit']);
    assert.equal(code.includes('getContext('), false, 'filesDir 由调用方显式传入（不依赖页面生命周期）');
  });
});

describe('DJX (g) 没有载荷 ⇒ 剪除分支一次都不跑', () => {
  test('DJX-16a 无载荷 + 文件已同字节 ⇒ 零删除、零写入、pruned=0', async () => {
    const disk = fakeDisk({ [JOURNAL]: journalTextOf([entry()]), [DECL]: declarationText() }, baseDirs());
    const store = makeStore(disk);
    const outcome = await store.reconcile(FILES_DIR);
    assertOutcome(outcome, { restored: 0, pruned: 0, reason: '' });
    assert.deepEqual(disk.trace.unlinks, [], '没有载荷就绝不删声明文件');
    assert.equal(disk.files.has(DECL), true);
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]));
  });

  test('DJX-16b 无载荷 + 别的 id 有载荷 ⇒ 只删/只剪那一条，另一条原样保留', async () => {
    const other = entry({ id: ID2, title: '第二条' });
    const disk = fakeDisk({
      [JOURNAL]: journalTextOf([entry(), other]),
      [DECL]: declarationText(),
      [`${DECL_DIR}/${ID2}.json`]: declarationText(other),
      [`${ROOT}/chats/${ID2}/meta.json`]: '{}'
    }, baseDirs());
    const store = makeStore(disk);
    const first = await store.reconcile(FILES_DIR);
    assertOutcome(first, { restored: 0, pruned: 0, reason: '' });
    assert.equal(disk.files.has(DECL), true, '没有载荷的 id 绝不被删');
    assert.equal(disk.files.has(`${DECL_DIR}/${ID2}.json`), false, '有载荷的 id 才删');
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry(), other]),
      '第一轮只删文件：两条记录都还在（F-P3-3 的两轮语义）');

    // 第二轮：ID2 的文件已经缺席 ⇒ 只有它出队；ID 的记录原样保留。
    const second = await store.reconcile(FILES_DIR);
    assertOutcome(second, { restored: 0, pruned: 1, reason: '' });
    assert.equal(disk.files.get(JOURNAL), journalTextOf([entry()]), '只出队文件已缺席的那一条');
    assert.equal(disk.files.has(DECL), true);
  });
});

// ---------------------------------------------------------------- 接线：写侧顺序 + 唯一调用点

describe('DJX (wiring) 记录在何时写、在哪个入口 reconcile', () => {
  const DECL_CODE = stripComments(DECL_STORE_SRC);
  const SYNC_CODE = stripComments(SYNC_STORE_SRC);

  test('DJX-20 declare：终态回读之后、提交锁之内记记录；触发周期在锁外；记录失败不翻案', () => {
    const declareAt = DECL_CODE.indexOf('async declare(title: string, kind: DeclarationKind)');
    assert.ok(declareAt >= 0, '必须读到 declare 本体');
    const [start, end] = matchBrace(DECL_CODE, DECL_CODE.indexOf('{', declareAt));
    const body = DECL_CODE.slice(start, end);
    const outcomeAt = body.indexOf('await this.declareUnderLock(title, kind)');
    const kickAt = body.indexOf('void this.kickCycle()');
    assert.ok(outcomeAt >= 0, '声明仍只经 declareUnderLock 写盘');
    assert.ok(kickAt > outcomeAt, '触发周期必须在写盘（含记记录）之后');
    assert.match(body, /if \(outcome\.ok\) \{\s*void this\.kickCycle\(\);/,
      '触发周期仍只在 ok 时发生（既有纪律不变）');
    assert.equal(body.includes('this.remember('), false,
      '记录只有唯一写入点（在提交锁内），declare 不再自己写一遍');
    assert.equal(/ok: !outcome\.ok|journal\.length > 0/.test(body), false, '记录失败绝不翻掉 ok');

    // 记录写入点在**同一把提交锁**的回调里，且排在 writeDeclaration 之后。
    const lockAt = DECL_CODE.indexOf('private declareUnderLock(title: string, kind: DeclarationKind)');
    assert.ok(lockAt >= 0, '必须读到 declareUnderLock');
    const lockBody = DECL_CODE.slice(lockAt, matchBrace(DECL_CODE, DECL_CODE.indexOf('{', lockAt))[1]);
    assert.match(lockBody, /bridgeGitRunner\.withWriteLock\(/);
    const writeAt = lockBody.indexOf('const written: ChatDeclareOutcome = this.writeDeclaration(title, kind);');
    const rememberAt = lockBody.indexOf('journal: this.remember(written.id)');
    assert.ok(writeAt >= 0 && rememberAt > writeAt, '记记录必须排在声明落盘 + 终态回读之后');
    assert.match(lockBody,
      /return \{\s*ok: true, id: written\.id, reason: written\.reason, journal: this\.remember\(written\.id\)\s*\};/,
      '记录随结果一起交回 declare（同一个对象，不另存字段）');
    assert.match(lockBody, /if \(!written\.ok\) \{\s*return written;/,
      '写失败不记记录（记录只对应真正落盘的事实）');

    // remember 自身读的是刚落盘的那份文件（与仓库那一行同源），不重新取时间戳。
    const rememberBody = DECL_CODE.slice(
      DECL_CODE.indexOf('private remember(id: string): string {'),
      matchBrace(DECL_CODE, DECL_CODE.indexOf('{', DECL_CODE.indexOf('private remember(id: string): string {')))[1]
    );
    assert.match(rememberBody, /parseDeclaration\(text\)/, '记录字段来自仓库里那份文件的解析');
    assert.match(rememberBody, /doc\.id !== id/, '正文 id 与目录名不一致即放弃记录（fail-closed）');
    assert.match(rememberBody, /declarationJournalStore\.append\(this\.filesRoot\(\), \{/);
    assert.equal(rememberBody.includes('Date.now()'), false, '记录里不得重新取时间戳（否则恢复字节不同）');
    // 写盘本体不得顺手记记录：ok:true 仍是「终态回读一致」的唯一出口。
    const writeBody = DECL_CODE.slice(
      DECL_CODE.indexOf('private writeDeclaration(title: string, kind: DeclarationKind)'),
      matchBrace(DECL_CODE, DECL_CODE.indexOf('{', DECL_CODE.indexOf('private writeDeclaration(title: string, kind: DeclarationKind)')))[1]
    );
    assert.match(writeBody, /return \{ ok: true, id: id, reason: '' \};/);
    assert.equal(writeBody.includes('remember'), false, 'writeDeclaration 只负责落盘与回读');
  });

  test('DJX-23 行为：记录写在 withWriteLock 的回调里，且在 writeDeclaration 之后（真方法本体执行）', async () => {
    const at = DECL_CODE.indexOf('private declareUnderLock(title: string, kind: DeclarationKind)');
    assert.ok(at >= 0, '必须读到 declareUnderLock 本体');
    const [start, end] = matchBrace(DECL_CODE, DECL_CODE.indexOf('{', at));
    const method = DECL_CODE.slice(at, end).replace(/^private\s+/, '');
    const js = ts.transpileModule(`class DeclareHarness {\n${method}\n}`,
      { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.None } }).outputText;
    const trace = [];
    const Store = new Function('bridgeGitRunner', `${js}\nreturn DeclareHarness;`)({
      withWriteLock: async (task) => {
        trace.push('lock-enter');
        const result = await task();
        trace.push('lock-exit');
        return result;
      }
    });
    const store = new Store();
    store.writeDeclaration = (title, kind) => {
      trace.push(`write:${title}:${kind}`);
      return { ok: true, id: 'tab-0123456789abcdef', reason: '' };
    };
    store.remember = (id) => {
      trace.push(`remember:${id}`);
      return 'E_DECLARATION_JOURNAL: 记录没写成';
    };
    const outcome = await store.declareUnderLock('标题', 'chat');
    assert.deepEqual(trace,
      ['lock-enter', 'write:标题:chat', 'remember:tab-0123456789abcdef', 'lock-exit'],
      '记录必须在锁内、且在写盘之后写（周期释放锁后才可能 reset）');
    assert.deepEqual(outcome, {
      ok: true, id: 'tab-0123456789abcdef', reason: '', journal: 'E_DECLARATION_JOURNAL: 记录没写成'
    }, '记录原因随结果交回，但 ok 仍是 true（记录失败不翻案）');

    // 写失败：不记记录、也不带 journal 字段（记录只对应真正落盘的事实）。
    trace.length = 0;
    store.writeDeclaration = () => {
      trace.push('write-fail');
      return { ok: false, id: '', reason: '声明没有写成功，没有创建任何东西' };
    };
    store.remember = () => {
      trace.push('remember-unexpected');
      return 'x';
    };
    const failed = await store.declareUnderLock('标题', 'chat');
    assert.deepEqual(trace, ['lock-enter', 'write-fail', 'lock-exit'], '失败路径不得记记录');
    assert.deepEqual(failed, { ok: false, id: '', reason: '声明没有写成功，没有创建任何东西' });
    assert.equal(Object.prototype.hasOwnProperty.call(failed, 'journal'), false);
  });

  test('DJX-21 唯一调用点：runConfiguredCycle 第一句，且被 try/catch 兜住（失败不阻断周期）', () => {
    const entryAt = SYNC_CODE.indexOf('async runConfiguredCycle(ctx?: SyncCycleContext)');
    assert.ok(entryAt >= 0, '必须读到 v2 周期入口');
    const [start, end] = matchBrace(SYNC_CODE, SYNC_CODE.indexOf('{', entryAt));
    const body = SYNC_CODE.slice(start, end);
    assert.equal((body.match(/await this\.reconcileDeclarationJournal\(\);/g) ?? []).length, 1,
      '周期入口恰好一次 reconcile');
    assert.equal((SYNC_CODE.match(/declarationJournalStore\.reconcile\(/g) ?? []).length, 1,
      '全文件只有一处真正调用 reconcile（在私有包装里）');
    const reconcileAt = body.indexOf('await this.reconcileDeclarationJournal();');
    const runnerAt = body.indexOf('if (this.runner === null');
    assert.ok(reconcileAt >= 0 && reconcileAt < runnerAt, 'reconcile 必须是周期入口的第一件事');
    // 私有包装：try { … } catch { … } —— 任何异常都不得升级成同步失败。
    const wrapperAt = SYNC_CODE.indexOf('private async reconcileDeclarationJournal(): Promise<void> {');
    assert.ok(wrapperAt >= 0, '必须读到私有包装方法');
    const wrapper = SYNC_CODE.slice(wrapperAt, matchBrace(SYNC_CODE, SYNC_CODE.indexOf('{', wrapperAt))[1]);
    assert.match(wrapper, /try \{\s*await declarationJournalStore\.reconcile\(this\.filesDir\);/);
    assert.match(wrapper, /catch \(error\) \{/);
    assert.equal(/throw /.test(wrapper), false, '兜底 catch 绝不重抛');
    assert.equal(/return null;/.test(SYNC_CODE), false, '不得引入旧的静默 null 路径');
  });

  test('DJX-22 依赖方向：周期入口不 import chatDeclarationStore（不引入运行时循环 import）', () => {
    assert.equal(SYNC_CODE.includes("from './chatDeclarationStore'"), false,
      '周期入口只能依赖记录层（单向），不得依赖声明写入口');
    assert.match(SYNC_CODE, /import \{ declarationJournalStore \} from '\.\/declarationJournalStore';/);
    // 记录层不反向 import 周期入口 / 声明写入口：`chatDeclarationStore` 才 import 它。
    assert.equal(STORE_CODE.includes("from './syncProtocolStore'"), false);
    assert.match(DECL_CODE, /import \{ declarationJournalStore \} from '\.\/declarationJournalStore';/);
    assert.match(DECL_CODE, /async reconcile\(\): Promise<DeclarationReconcileOutcome> \{[\s\S]*?declarationJournalStore\.reconcile\(this\.filesRoot\(\)\)/,
      'chatDeclarationStore.reconcile() 是同一实现的对外门面');
  });
});
