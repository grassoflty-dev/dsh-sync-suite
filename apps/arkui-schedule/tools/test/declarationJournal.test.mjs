// b40 / mod-chat-declaration-durability —— 声明待恢复记录（`model/declarationJournal.ts`）的纯逻辑单测。
//
// 前置（与其它纯逻辑单测同一口径）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/declarationJournal.test.mjs
//
// 本文件钉住三件事（评审 R1 的“仓库之外还有一份事实”之所以成立，全靠这三条）：
//  1. 记录字节形状固定且窄（顶层只有 entries、每条恰好四个键、紧凑 + LF）：改形状 = 改事实；
//  2. 解析 fail-closed 且**只丢坏条目、绝不抛**：一条坏记录不能让同步周期失败；
//  3. 增 / 删都是纯函数（同 id 原地替换、不篡改入参），恢复时才能逐字复原声明字节。
//
// 行为侧（真 reconcile 的删 / 写 / 字节比较 / 失败收敛）在 `declarationJournalReconcile.test.mjs`。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 `.build` 是「无扩展名相对 import」的 ESM（与 pendingUploadDiagnosis / chatHide 同一套解析钩子）：
// declarationJournal.js 会 import './chatDeclaration'，不补这个钩子 Node 直接 ERR_MODULE_NOT_FOUND。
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

const {
  E_JOURNAL_CODE,
  JOURNAL_FILE_NAME,
  JOURNAL_REASON_CORRUPT,
  JOURNAL_REASON_PRUNE_FAILED,
  JOURNAL_REASON_PRUNE_UNSAVED,
  JOURNAL_REASON_READ_FAILED,
  JOURNAL_REASON_REPO_MISSING,
  JOURNAL_REASON_RESTORE_FAILED,
  JOURNAL_REASON_SOURCE_UNREADABLE,
  JOURNAL_REASON_WRITE_FAILED,
  JOURNAL_TOP_KEY,
  dropEntry,
  isJournalEntry,
  journalDroppedReason,
  journalTextOf,
  parseJournal,
  upsertEntry
} = await import('../.build/model/declarationJournal.js');
const { buildDeclarationText, parseDeclaration } = await import('../.build/model/chatDeclaration.js');

const ID = 'tab-0123456789abcdef';
const ID2 = 'tab-ffffffffffffffff';
const CREATED_AT = 1796296628993;

/** 一条合法记录（改一个字段就得到一条坏记录）。 */
function entry(overrides = {}) {
  return { id: ID, title: '标题', kind: 'chat', createdAt: CREATED_AT, ...overrides };
}

/** 一条记录的**逐字**字节（键序 / 紧凑 / 结尾 LF 都在这一串里）。 */
const EXACT_TEXT =
  '{"entries":[{"id":"tab-0123456789abcdef","title":"标题","kind":"chat",' +
  '"createdAt":1796296628993}]}\n';

/** 顶层文档 → 一行文本（夹具故意与写入器同形）。 */
function docOf(entries) {
  return `${JSON.stringify({ entries })}\n`;
}

describe('记录字节形状（键序 + LF 是契约）', () => {
  test('DJR-01 journalTextOf 产出的就是逐字节固定的那一行', () => {
    const text = journalTextOf([entry()]);
    assert.equal(text, EXACT_TEXT);
    assert.equal(text.endsWith('\n'), true, '必须以 LF 结尾');
    assert.equal(text.trim().includes('\n'), false, '只能有一行');
    assert.equal(JSON.stringify(JSON.parse(text)), text.trim(), '紧凑 JSON：没有多余空格');
    assert.deepEqual(Object.keys(JSON.parse(text)), [JOURNAL_TOP_KEY], '顶层只有一个键');
    assert.deepEqual(JSON.parse(text).entries[0],
      { id: ID, title: '标题', kind: 'chat', createdAt: CREATED_AT },
      '每条恰好四个键，顺序在字节里固定');
    assert.equal(JOURNAL_TOP_KEY, 'entries');
    assert.equal(JOURNAL_FILE_NAME, 'chat-declarations-pending.json', '记录文件名是契约的一部分');
  });

  test('DJR-02 kind=dots 只换 kind；多条按入参顺序排列', () => {
    assert.equal(
      journalTextOf([entry({ kind: 'dots' })]),
      '{"entries":[{"id":"' + ID + '","title":"标题","kind":"dots","createdAt":' + CREATED_AT + '}]}\n'
    );
    const two = journalTextOf([entry(), entry({ id: ID2, title: '第二条' })]);
    assert.equal(
      two,
      '{"entries":[{"id":"' + ID + '","title":"标题","kind":"chat","createdAt":' + CREATED_AT + '},' +
        '{"id":"' + ID2 + '","title":"第二条","kind":"chat","createdAt":' + CREATED_AT + '}]}\n',
      '多条按入参顺序逐字节排列'
    );
    assert.deepEqual(parseJournal(two).entries.map((item) => item.id), [ID, ID2]);
  });

  test('DJR-03 空记录 / 非数组 / 含坏条目：写侧只写合法的那些（绝不写半个 JSON）', () => {
    assert.equal(journalTextOf([]), '{"entries":[]}\n');
    assert.equal(journalTextOf(undefined), '{"entries":[]}\n', '非数组按空记录处理，不抛');
    assert.equal(journalTextOf(null), '{"entries":[]}\n');
    const mixed = journalTextOf([entry(), entry({ id: 'bad' }), { nope: 1 }]);
    assert.equal(mixed, EXACT_TEXT, '坏条目在写侧静默跳过');
    assert.doesNotThrow(() => journalTextOf([entry({ title: '字'.repeat(81) })]));
    assert.equal(journalTextOf([entry({ title: '字'.repeat(81) })]), '{"entries":[]}\n');
  });
});

describe('parseJournal：fail-closed、只丢坏条目、绝不抛', () => {
  test('DJR-10 合法记录往返：四个字段逐字读出', () => {
    const parsed = parseJournal(EXACT_TEXT);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dropped, 0);
    assert.equal(parsed.entries.length, 1);
    assert.deepEqual(parsed.entries[0], entry());
    assert.deepEqual(parseJournal(journalTextOf([entry({ kind: 'dots' })])).entries[0].kind, 'dots');
  });

  test('DJR-11 空 / 空白 = 没有记录（ok:true、零条目）；坏 JSON/顶层形状 = ok:false', () => {
    for (const text of ['', '   ', '\n']) {
      assert.deepEqual(parseJournal(text), { entries: [], dropped: 0, ok: true }, `空记录：${JSON.stringify(text)}`);
    }
    for (const text of ['not json', '{', '[]', '42', '"str"', 'true', 'null',
      '{"entries":{}}', '{"entries":[] ,"extra":1}', '{"other":[]}']) {
      const parsed = parseJournal(text);
      assert.equal(parsed.ok, false, `整份不可用：${text}`);
      assert.deepEqual(parsed.entries, []);
      assert.equal(parsed.dropped, 0, '整体不可用不算“丢了一条”');
    }
  });

  test('DJR-12 条目逐条 fail-closed（坏一条只丢一条，绝不整份放弃）', () => {
    const bad = [
      entry({ id: 'session-abc' }),
      entry({ id: 'tab-0123456789ABCDEF' }),
      entry({ id: '' }),
      entry({ title: '' }),
      entry({ title: '  标题' }),
      entry({ title: '标\n题' }),
      entry({ title: '字'.repeat(81) }),
      entry({ title: 42 }),
      entry({ kind: 'Chat' }),
      entry({ kind: 'cloud' }),
      entry({ kind: '' }),
      entry({ createdAt: -1 }),
      entry({ createdAt: 1.5 }),
      entry({ createdAt: '1796296628993' }),
      { id: ID, title: '标题', kind: 'chat' },
      { id: ID, title: '标题', kind: 'chat', createdAt: CREATED_AT, origin: 'tablet' },
      { id: ID, title: '标题', kind: 'chat', createdAt: CREATED_AT, sha256: '' },
      null, [], 42, 'x'
    ];
    for (const item of bad) {
      const parsed = parseJournal(docOf([item]));
      assert.equal(parsed.ok, true, `单条坏记录不得让整份不可用：${JSON.stringify(item)}`);
      assert.equal(parsed.entries.length, 0, `必须丢弃：${JSON.stringify(item)}`);
      assert.equal(parsed.dropped, 1, `必须计数：${JSON.stringify(item)}`);
    }
    // 一好一坏：好的留下，坏的只计数。
    const mixed = parseJournal(docOf([entry(), entry({ id: 'bad' })]));
    assert.deepEqual(mixed.entries, [entry()]);
    assert.equal(mixed.dropped, 1);
    assert.equal(mixed.ok, true);
  });

  test('DJR-13 重复 id 只留先出现的一条（手改出来的重复不放大事实）', () => {
    const parsed = parseJournal(docOf([entry({ title: '先' }), entry({ title: '后' })]));
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].title, '先');
    assert.equal(parsed.dropped, 0, '重复不是坏条目');
  });

  test('DJR-14 任意垃圾输入都不抛（记录坏了也不能让周期失败）', () => {
    for (const value of [undefined, null, 42, {}, [], true, '\u0000', '{"entries":', '['.repeat(200)]) {
      assert.doesNotThrow(() => parseJournal(value), `不得抛：${String(value)}`);
      const parsed = parseJournal(value);
      assert.equal(typeof parsed.ok, 'boolean');
      assert.ok(Array.isArray(parsed.entries));
      assert.equal(typeof parsed.dropped, 'number');
    }
  });
});

describe('upsertEntry / dropEntry：纯、去重、不改入参', () => {
  test('DJR-20 upsert 追加到末尾；同 id 原地替换（顺序不变、后写胜出）', () => {
    const base = [entry(), entry({ id: ID2, title: '第二条' })];
    const snapshot = JSON.parse(JSON.stringify(base));
    const appended = upsertEntry(base, entry({ id: 'tab-0000000000000001', title: '第三条' }));
    assert.deepEqual(appended.map((item) => item.id), [ID, ID2, 'tab-0000000000000001']);
    assert.deepEqual(base, snapshot, '入参不得被改动');

    const replaced = upsertEntry(base, entry({ title: '改名了' }));
    assert.deepEqual(replaced.map((item) => item.id), [ID, ID2], '替换不改变顺序、不新增条目');
    assert.equal(replaced[0].title, '改名了');
    assert.equal(replaced[1].title, '第二条');
    assert.deepEqual(base, snapshot, '替换同样不得改入参');
  });

  test('DJR-21 upsert 对坏条目 / 坏入参 fail-closed（不追加、不抛）', () => {
    const base = [entry()];
    for (const bad of [entry({ id: 'bad' }), entry({ title: '' }), entry({ kind: 'x' }),
      entry({ createdAt: -1 }), null, undefined, 42]) {
      assert.equal(isJournalEntry(bad), false, `必须判为坏条目：${JSON.stringify(bad)}`);
      const next = upsertEntry(base, bad);
      assert.deepEqual(next, base, '坏条目不追加');
    }
    assert.equal(isJournalEntry(entry()), true);
    assert.deepEqual(upsertEntry(undefined, entry({ id: ID2 })).map((item) => item.id), [ID2]);
    assert.deepEqual(upsertEntry(null, entry()).map((item) => item.id), [ID]);
  });

  test('DJR-22 drop 按 id 删；不存在即原样副本；不改入参', () => {
    const base = [entry(), entry({ id: ID2 })];
    const snapshot = JSON.parse(JSON.stringify(base));
    assert.deepEqual(dropEntry(base, ID).map((item) => item.id), [ID2]);
    assert.deepEqual(dropEntry(base, 'tab-0000000000000009').map((item) => item.id), [ID, ID2]);
    assert.deepEqual(dropEntry(base, '').map((item) => item.id), [ID, ID2]);
    assert.deepEqual(base, snapshot);
    assert.deepEqual(dropEntry(undefined, ID), []);
  });
});

describe('恢复字节同源：记录 + 声明模型能逐字复原声明文件', () => {
  test('DJR-30 buildDeclarationText 从记录的四个字段复原原文（origin/messageCount/sha256 是常量）', () => {
    const original = buildDeclarationText(ID, '标题', 'chat', CREATED_AT);
    assert.notEqual(original, '');
    // 记录只存四个字段，其余三个字段由声明模型固定补回 —— 这就是“字节相同”的机械保证。
    const parsed = parseDeclaration(original);
    assert.notEqual(parsed, null);
    const restored = buildDeclarationText(parsed.id, parsed.title, parsed.kind, parsed.createdAt);
    assert.equal(restored, original, '复原必须逐字相同（不重新取时间戳、不加字段）');
    const dots = buildDeclarationText(ID, '标题', 'dots', CREATED_AT);
    assert.notEqual(buildDeclarationText(ID, '标题', 'chat', CREATED_AT), dots, 'kind 参与字节');
    assert.equal(buildDeclarationText(ID, '标题', 'dots', CREATED_AT).length, dots.length);
  });
});

describe('typed 原因（非致命，绝不进用户可见文案）', () => {
  test('DJR-40 所有原因共用 E_DECLARATION_JOURNAL 前缀，且 journalDroppedReason 只对正数给原因', () => {
    const reasons = [
      JOURNAL_REASON_WRITE_FAILED, JOURNAL_REASON_SOURCE_UNREADABLE, JOURNAL_REASON_READ_FAILED,
      JOURNAL_REASON_CORRUPT, JOURNAL_REASON_REPO_MISSING, JOURNAL_REASON_RESTORE_FAILED,
      JOURNAL_REASON_PRUNE_UNSAVED, JOURNAL_REASON_PRUNE_FAILED, journalDroppedReason(2)
    ];
    assert.equal(E_JOURNAL_CODE, 'E_DECLARATION_JOURNAL');
    for (const reason of reasons) {
      assert.equal(reason.startsWith(`${E_JOURNAL_CODE}: `), true, `原因必须带 typed 码：${reason}`);
      assert.equal(reason.length > E_JOURNAL_CODE.length + 2, true);
    }
    assert.equal(journalDroppedReason(0), '', '没有坏条目就没有原因');
    assert.equal(journalDroppedReason(-1), '');
    assert.equal(journalDroppedReason(undefined), '');
    assert.equal(journalDroppedReason(2).includes('2 条'), true, '条数只出现在 typed 原因里');
  });
});
