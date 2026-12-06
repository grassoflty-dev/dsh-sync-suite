// mod-app-chat-composer（b52）：平板「本机待恢复消息记录」（`model/promptJournal.ts`）的纯逻辑单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/promptJournal.test.mjs
//
// 本文件钉住四件事（`docs/CHAT-SEND-PATH.md` §3 的「本机日志」之所以成立，全靠这四条）：
//  1. 记录字节形状固定且窄（顶层只有 entries、每条恰好四个键、紧凑 + 恰好一个 LF）：改形状 = 改事实；
//  2. `promptBytesOfEntry` 是回到 b49 的唯一桥：记录 → 字节必须与原消息文件**逐字相同**（不重新取时间戳）；
//  3. 解析 fail-closed 且**只丢坏条目、绝不抛**：一条坏记录不能让同步周期失败；
//  4. 增 / 删 / 计数都是纯函数（同 id 原地替换、不改入参），恢复与出队才有可复现的次序。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 `.build` 是「无扩展名相对 import」的 ESM（`promptJournal.ts` → `./chatPrompt` /
// `./chatDeclaration`），与 chatPrompt.test.mjs 同一套解析钩子。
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
  E_PROMPT_JOURNAL_CODE,
  PROMPT_JOURNAL_FILE_NAME,
  PROMPT_JOURNAL_REASON_CORRUPT,
  PROMPT_JOURNAL_REASON_PRUNE_UNSAVED,
  PROMPT_JOURNAL_REASON_READ_FAILED,
  PROMPT_JOURNAL_REASON_REPO_MISSING,
  PROMPT_JOURNAL_REASON_RESTORE_FAILED,
  PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE,
  PROMPT_JOURNAL_REASON_WRITE_FAILED,
  PROMPT_JOURNAL_TOP_KEY,
  dropPromptJournalEntry,
  isPromptInSharedRepo,
  isPromptJournalEntry,
  parsePromptJournal,
  pendingCountFor,
  promptBytesOfEntry,
  promptJournalDroppedReason,
  promptJournalTextOf,
  upsertPromptJournalEntry
} = await import('../.build/model/promptJournal.js');
const { buildPromptText, parsePrompt } = await import('../.build/model/chatPrompt.js');

// ---------------------------------------------------------------- 夹具

const SID = 'tab-0123456789abcdef';
const SID2 = 'tab-ffffffffffffffff';
const PID = 'tp-0123456789abcdef';
const PID2 = 'tp-ffffffffffffffff';
const CREATED_AT = 1796296628993;

/** 一条合法记录（改一个字段就得到一条坏记录）。 */
function entry(overrides = {}) {
  return { id: PID, sessionId: SID, text: '把周报提纲补成三段', createdAt: CREATED_AT, ...overrides };
}

/**
 * 一条记录的**逐字**字节：键序 / 紧凑 / 结尾恰好一个 LF 都在这一串里。
 * 改一个字就是改协议（`docs/CHAT-SEND-PATH.md` §3 的 `<filesDir>/chat-prompts-pending.json`）。
 */
const EXACT_TEXT =
  '{"entries":[{"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcdef",' +
  '"text":"把周报提纲补成三段","createdAt":1796296628993}]}\n';

/** 顶层文档 → 一行文本（夹具故意与写入器同形）。 */
function docOf(entries) {
  return `${JSON.stringify({ entries })}\n`;
}

/** 深拷贝快照（用于证明入参没有被改动）。 */
function snapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

describe('记录字节形状（键序 + 恰好一个 LF 是契约）', () => {
  test('PJ-01 promptJournalTextOf 产出的就是逐字节固定的那一行', () => {
    const text = promptJournalTextOf([entry()]);
    assert.equal(text, EXACT_TEXT);
    assert.equal(text.endsWith('\n'), true, '必须以 LF 结尾');
    assert.equal(text.endsWith('\n\n'), false, '只能有一个结尾 LF');
    assert.equal(text.split('\n').length, 2, '记录之外只有一个 LF（正文里的换行必须被转义）');
    assert.equal(JSON.stringify(JSON.parse(text)), text.slice(0, -1), '紧凑 JSON：没有多余空格');
    assert.deepEqual(Object.keys(JSON.parse(text)), [PROMPT_JOURNAL_TOP_KEY], '顶层只有一个键');
    assert.deepEqual(Object.keys(JSON.parse(text).entries[0]),
      ['id', 'sessionId', 'text', 'createdAt'], '每条恰好四个键，顺序在字节里固定');
    assert.equal(PROMPT_JOURNAL_FILE_NAME, 'chat-prompts-pending.json', '记录文件名是契约的一部分');
    assert.equal(PROMPT_JOURNAL_TOP_KEY, 'entries');
    assert.equal(E_PROMPT_JOURNAL_CODE, 'E_PROMPT_JOURNAL');
  });

  test('PJ-02 第二条记录 / 多条顺序 / 空记录：只换字节，形状不变', () => {
    const second = '{"entries":[{"id":"tp-ffffffffffffffff","sessionId":"tab-ffffffffffffffff",' +
      '"text":"第二条","createdAt":1796296628993}]}\n';
    assert.equal(promptJournalTextOf([entry({ id: PID2, sessionId: SID2, text: '第二条' })]), second);
    const two = promptJournalTextOf([entry(), entry({ id: PID2, sessionId: SID2, text: '第二条' })]);
    assert.equal(two.includes(`"id":"${PID}"`), true);
    assert.equal(two.indexOf(PID) < two.indexOf(PID2), true, '多条按入参顺序逐字节排列');
    assert.equal(parsePromptJournal(two).entries.length, 2);
    assert.equal(promptJournalTextOf([]), '{"entries":[]}\n', '空记录是一个可用的空数组，不是半个 JSON');
    assert.equal(parsePromptJournal(promptJournalTextOf([])).ok, true);
  });

  test('PJ-03 坏条目在写侧静默跳过：绝不把一件坏东西写进记录', () => {
    const mixed = promptJournalTextOf([entry(), entry({ id: 'bad' }), { nope: 1 }]);
    assert.equal(mixed, EXACT_TEXT);
    assert.equal(promptJournalTextOf(undefined), '{"entries":[]}\n', '非数组按空记录处理，不抛');
    assert.equal(promptJournalTextOf(null), '{"entries":[]}\n');
    assert.equal(promptJournalTextOf([entry({ createdAt: 0 })]), '{"entries":[]}\n',
      'createdAt 0 重建不出字节，写侧也不收');
    assert.equal(promptJournalTextOf([entry(), entry({ text: '先' }), entry({ text: '后' })]), EXACT_TEXT,
      '重复 id 只留先出现的一条');
  });
});

describe('回到 b49 的唯一桥：记录 → 消息文件字节', () => {
  test('PJ-04 记录 → 字节 → 与原消息文件逐字相同（不重新取时间戳）', () => {
    const original = buildPromptText({
      id: PID, sessionId: SID, text: '把周报提纲补成三段', createdAt: CREATED_AT
    });
    assert.notEqual(original, '', 'b49 必须能构造这一条');
    const parsedPrompt = parsePrompt(original);
    assert.notEqual(parsedPrompt, null);
    const journalText = promptJournalTextOf([{
      id: parsedPrompt.id,
      sessionId: parsedPrompt.sessionId,
      text: parsedPrompt.text,
      createdAt: parsedPrompt.createdAt
    }]);
    assert.equal(journalText, EXACT_TEXT, '记录只存最小事实，形状仍由写入器固定');
    const restored = parsePromptJournal(journalText);
    assert.equal(restored.ok, true);
    assert.equal(restored.dropped, 0);
    assert.equal(restored.entries.length, 1);
    const rebuilt = promptBytesOfEntry(restored.entries[0]);
    assert.equal(rebuilt, original, '恢复出来的字节必须与原文件逐字相同');
    assert.equal(promptBytesOfEntry(restored.entries[0]), original, '两次重建必须相同（本模块不读时钟）');
    assert.equal(parsePrompt(rebuilt).text, parsedPrompt.text);
    assert.equal(parsePrompt(rebuilt).createdAt, CREATED_AT, '时间戳是条目自己的，不是现在');
  });

  test('PJ-05 多行 / 引号 / 反斜杠正文：两层 JSON 转义可逆，字节不变', () => {
    const raw = '他说："三行"\n第二行以\\结尾\n第三行';
    const original = buildPromptText({ id: PID, sessionId: SID, text: raw, createdAt: CREATED_AT });
    assert.notEqual(original, '');
    const journal = promptJournalTextOf([entry({ text: raw })]);
    assert.equal(journal.split('\n').length, 2, '记录本身也只是一行');
    assert.equal(journal.includes('\\n第二行'), true, '换行在记录里同样被转义');
    const parsed = parsePromptJournal(journal);
    assert.equal(parsed.entries[0].text, raw, '正文逐字回来（不 trim、不改写）');
    assert.equal(promptBytesOfEntry(parsed.entries[0]), original);
    assert.equal(parsePrompt(promptBytesOfEntry(parsed.entries[0])).text, raw);
  });

  test('PJ-06 正文两侧空白原样保留（写入侧不 trim，记录也不 trim）', () => {
    const spaced = '  把周报提纲补成三段  ';
    const parsed = parsePromptJournal(promptJournalTextOf([entry({ text: spaced })]));
    assert.equal(parsed.entries[0].text, spaced);
    assert.equal(promptBytesOfEntry(parsed.entries[0]),
      buildPromptText({ id: PID, sessionId: SID, text: spaced, createdAt: CREATED_AT }));
  });
});

describe('parsePromptJournal：fail-closed、只丢坏条目、绝不抛', () => {
  test('PJ-10 空 / 空白 = 没有记录（ok:true、零条目、零丢弃）', () => {
    for (const text of ['', '   ', '\n', '\u3000']) {
      assert.deepEqual(parsePromptJournal(text), { entries: [], dropped: 0, ok: true },
        `空记录必须走便宜路径：${JSON.stringify(text)}`);
    }
  });

  test('PJ-11 坏信封 = ok:false（整份不可用，绝不猜）', () => {
    const corrupt = [
      'not json', '{', '[]', '42', '"str"', 'true', 'null', '{}',
      '{"entries":{}}', '{"entries":[] ,"extra":1}', '{"other":[]}',
      '{"entries":[]} trailing', '{"entries":[]}\n{"entries":[]}'
    ];
    for (const text of corrupt) {
      const parsed = parsePromptJournal(text);
      assert.equal(parsed.ok, false, `整份不可用：${text}`);
      assert.deepEqual(parsed.entries, [], '整体不可用时零条目');
      assert.equal(parsed.dropped, 0, '整体不可用不算「丢了一条」');
    }
  });

  test('PJ-12 合法空信封：带不带结尾 LF 都可用；多一个顶层键就不可用', () => {
    for (const text of ['{"entries":[]}', '{"entries":[]}\n']) {
      const parsed = parsePromptJournal(text);
      assert.equal(parsed.ok, true, `空信封必须可用：${JSON.stringify(text)}`);
      assert.deepEqual(parsed.entries, []);
      assert.equal(parsed.dropped, 0);
    }
    assert.equal(parsePromptJournal('{"entries":[],"x":1}').ok, false, '多一个顶层键');
    assert.equal(parsePromptJournal('{"x":[],"entries":[]}').ok, false, '多一个顶层键（顺序无关）');
  });

  test('PJ-13 任意垃圾输入都不抛（记录坏了也不能让周期失败）', () => {
    for (const value of [undefined, null, 42, {}, [], true, '\u0000', '{"entries":', '['.repeat(200)]) {
      assert.doesNotThrow(() => parsePromptJournal(value), `不得抛：${String(value)}`);
      const parsed = parsePromptJournal(value);
      assert.equal(typeof parsed.ok, 'boolean');
      assert.ok(Array.isArray(parsed.entries));
      assert.equal(typeof parsed.dropped, 'number');
    }
  });

  test('PJ-14 条目逐条 fail-closed（坏一条只丢一条，绝不整份放弃）', () => {
    const bad = [
      entry({ id: 'session-abc' }),                       // 不是 tp- 命名空间
      entry({ id: 'tab-0123456789abcdef' }),              // 拿了会话 id
      entry({ id: 'tp-0123456789ABCDEF' }),               // 大写十六进制
      entry({ id: 'tp-0123456789abcde' }),                // 15 位
      entry({ id: 'tp-0123456789abcdef0' }),              // 17 位
      entry({ id: '../tp-0123456789abcdef' }),            // 目录穿越
      entry({ id: '' }),
      entry({ id: 42 }),
      entry({ sessionId: 'session-abc' }),                // 非 tab- 会话
      entry({ sessionId: 'tab-0123456789ABCDEF' }),       // 会话大写十六进制
      entry({ sessionId: 'tp-0123456789abcdef' }),        // 槽位互换
      entry({ sessionId: '' }),
      entry({ text: '' }),
      entry({ text: '   ' }),
      entry({ text: '\u0000' }),
      entry({ text: 'a\u0000b' }),
      entry({ text: '字'.repeat(4001) }),
      entry({ text: 42 }),
      entry({ createdAt: 0 }),                            // 重建不出字节
      entry({ createdAt: -1 }),
      entry({ createdAt: 1.5 }),
      entry({ createdAt: '1796296628993' }),
      entry({ createdAt: undefined }),
      { id: PID, sessionId: SID, text: 'x' },                                     // 缺 createdAt
      { id: PID, sessionId: SID, createdAt: CREATED_AT },                         // 缺 text
      { id: PID, text: 'x', createdAt: CREATED_AT },                              // 缺 sessionId
      { sessionId: SID, text: 'x', createdAt: CREATED_AT },                       // 缺 id
      { id: PID, sessionId: SID, text: 'x', createdAt: CREATED_AT, origin: 'tablet' }, // 多一个键
      { id: PID, sessionId: SID, text: 'x', createdAt: CREATED_AT, ack: true },   // 多一个键
      null, [], 42, 'x', true
    ];
    for (const item of bad) {
      const parsed = parsePromptJournal(docOf([item]));
      assert.equal(parsed.ok, true, `单条坏记录不得让整份不可用：${JSON.stringify(item)}`);
      assert.equal(parsed.entries.length, 0, `必须丢弃：${JSON.stringify(item)}`);
      assert.equal(parsed.dropped, 1, `必须计数：${JSON.stringify(item)}`);
    }
  });

  test('PJ-15 边界值被接受：4000 字、createdAt 1、多行、两侧空白', () => {
    const good = [
      entry({ text: '字'.repeat(4000) }),
      entry({ createdAt: 1 }),
      entry({ text: '多行\n正文' }),
      entry({ text: '  两边有空格  ' }),
      entry({ id: PID2, sessionId: SID2 })
    ];
    for (const item of good) {
      const parsed = parsePromptJournal(docOf([item]));
      assert.equal(parsed.ok, true, `合法条目不得被丢：${JSON.stringify(item)}`);
      assert.equal(parsed.entries.length, 1);
      assert.equal(parsed.dropped, 0);
    }
  });

  test('PJ-16 一好两坏：好的留下、坏的只计数，写回仍是那一行', () => {
    const mixed = parsePromptJournal(docOf([entry(), entry({ id: 'bad' }), entry({ createdAt: 0 })]));
    assert.equal(mixed.ok, true);
    assert.deepEqual(mixed.entries, [entry()]);
    assert.equal(mixed.dropped, 2);
    assert.equal(promptJournalTextOf(mixed.entries), EXACT_TEXT, '好的那条照旧逐字写回');
  });

  test('PJ-17 重复 id 只留先出现的一条（手改出来的重复不放大事实）', () => {
    const parsed = parsePromptJournal(
      docOf([entry({ text: '先' }), entry({ text: '后' }), entry({ id: PID2, text: '另一条' })])
    );
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].text, '先');
    assert.equal(parsed.entries[1].id, PID2);
    assert.equal(parsed.dropped, 0, '重复不是坏条目');
    assert.deepEqual(parsed.entries.map((item) => item.id), [PID, PID2]);
  });

  test('PJ-18 isPromptJournalEntry：写侧 fail-closed 判据与解析同口径', () => {
    assert.equal(isPromptJournalEntry(entry()), true);
    assert.equal(isPromptJournalEntry(entry({ id: PID2, sessionId: SID2 })), true);
    assert.equal(isPromptJournalEntry(entry({ createdAt: 0 })), false);
    assert.equal(isPromptJournalEntry(entry({ text: 'a\u0000b' })), false);
    assert.equal(isPromptJournalEntry(entry({ text: '' })), false);
    assert.equal(isPromptJournalEntry(null), false);
    assert.equal(isPromptJournalEntry(undefined), false);
    assert.equal(isPromptJournalEntry([]), false);
    assert.equal(isPromptJournalEntry(42), false);
    assert.equal(isPromptJournalEntry({ ...entry(), extra: 1 }), false, '多一个键就不是一条记录');
  });
});

describe('upsertPromptJournalEntry / dropPromptJournalEntry：纯、去重、不改入参', () => {
  test('PJ-20 upsert 追加到末尾；同 id 原地替换（顺序不变、后写胜出）', () => {
    const base = [entry(), entry({ id: PID2, text: '第二条' })];
    const frozen = snapshot(base);
    const appended = upsertPromptJournalEntry(base, entry({ id: 'tp-0000000000000001', text: '第三条' }));
    assert.deepEqual(appended.map((item) => item.id), [PID, PID2, 'tp-0000000000000001']);
    assert.deepEqual(base, frozen, '追加不得改入参');
    assert.notEqual(appended, base, '必须返回新数组');
    const replaced = upsertPromptJournalEntry(base, entry({ text: '改名了' }));
    assert.deepEqual(replaced.map((item) => item.id), [PID, PID2], '替换不改变顺序、不新增条目');
    assert.equal(replaced[0].text, '改名了');
    assert.equal(replaced[1].text, '第二条');
    assert.deepEqual(base, frozen, '替换同样不得改入参');
    assert.equal(replaced.length, 2);
  });

  test('PJ-21 upsert 对坏条目 / 坏入参 fail-closed（不追加、不抛）', () => {
    const base = [entry()];
    for (const bad of [entry({ id: 'bad' }), entry({ createdAt: 0 }), entry({ text: '' }),
      entry({ text: '字'.repeat(4001) }), null, undefined, 42]) {
      assert.equal(isPromptJournalEntry(bad), false, `必须判为坏条目：${JSON.stringify(bad)}`);
      assert.deepEqual(upsertPromptJournalEntry(base, bad), base, '坏条目不追加');
    }
    assert.deepEqual(upsertPromptJournalEntry(undefined, entry({ id: PID2 })).map((item) => item.id), [PID2]);
    assert.deepEqual(upsertPromptJournalEntry(null, entry()).map((item) => item.id), [PID]);
  });

  test('PJ-22 drop 按 id 删；不存在即原样副本；不改入参', () => {
    const base = [entry(), entry({ id: PID2 })];
    const frozen = snapshot(base);
    assert.deepEqual(dropPromptJournalEntry(base, PID).map((item) => item.id), [PID2]);
    assert.deepEqual(dropPromptJournalEntry(base, PID2).map((item) => item.id), [PID]);
    assert.deepEqual(dropPromptJournalEntry(base, 'tp-0000000000000009').map((item) => item.id),
      [PID, PID2], '不存在 ⇒ 原样副本');
    assert.deepEqual(dropPromptJournalEntry(base, '').map((item) => item.id), [PID, PID2]);
    assert.deepEqual(base, frozen, '删除不得改入参');
    assert.deepEqual(dropPromptJournalEntry(undefined, PID), []);
    assert.notEqual(dropPromptJournalEntry(base, PID), base, '必须返回新数组');
  });

  test('PJ-23 冻结的入参也不会被写：所有 mutator 都只读', () => {
    const frozen = Object.freeze([Object.freeze(entry())]);
    assert.doesNotThrow(() => promptJournalTextOf(frozen));
    assert.doesNotThrow(() => upsertPromptJournalEntry(frozen, entry({ id: PID2 })));
    assert.doesNotThrow(() => dropPromptJournalEntry(frozen, PID));
    assert.doesNotThrow(() => pendingCountFor(frozen, SID));
    assert.equal(promptJournalTextOf(frozen), EXACT_TEXT);
    assert.deepEqual(dropPromptJournalEntry(frozen, PID), []);
    assert.equal(pendingCountFor(frozen, SID), 1);
  });
});

describe('pendingCountFor：只数这个会话、只数合法条目', () => {
  test('PJ-30 按 sessionId 过滤；非 tab- 会话 / 空数组 / 非数组都是 0', () => {
    const entries = [entry(), entry({ id: PID2 }), entry({ id: 'tp-0000000000000003', sessionId: SID2 })];
    assert.equal(pendingCountFor(entries, SID), 2);
    assert.equal(pendingCountFor(entries, SID2), 1);
    assert.equal(pendingCountFor([], SID), 0);
    assert.equal(pendingCountFor(undefined, SID), 0);
    assert.equal(pendingCountFor(null, SID), 0);
    assert.equal(pendingCountFor(entries, 'session-abc'), 0, '非 tab- 会话不计数');
    assert.equal(pendingCountFor(entries, ''), 0);
  });

  test('PJ-31 同一 id 只算一条；坏条目不算（一个 id 就是一个文件）', () => {
    assert.equal(pendingCountFor([entry(), entry()], SID), 1, '同 id 数两次会让用户看见不存在的数字');
    assert.equal(pendingCountFor([entry({ createdAt: 0 })], SID), 0, '坏条目不计数');
    assert.equal(pendingCountFor([{ nope: 1 }], SID), 0);
    assert.equal(pendingCountFor([entry(), entry({ id: PID2 }), entry()], SID), 2);
  });
});

describe('isPromptInSharedRepo：出队判据（证明不了 ≠ 在仓库里）', () => {
  test('PJ-35 真值表：逐字节相等才是 true，null / 空串一律 false', () => {
    const canonical = buildPromptText({
      id: PID, sessionId: SID, text: '把周报提纲补成三段', createdAt: CREATED_AT
    });
    assert.notEqual(canonical, '');
    assert.equal(isPromptInSharedRepo(canonical, canonical), true);
    assert.equal(isPromptInSharedRepo(`${canonical} `, canonical), false, '多一个空格就不是同一份字节');
    assert.equal(isPromptInSharedRepo(canonical.slice(0, -1), canonical), false, '缺结尾 LF');
    assert.equal(isPromptInSharedRepo(canonical.replace('把周报', '把月报'), canonical), false, '内容不同');
    assert.equal(isPromptInSharedRepo(null, canonical), false, '读不到 ⇒ 证明不了');
    assert.equal(isPromptInSharedRepo('', canonical), false, '空串不是「在仓库里」');
    assert.equal(isPromptInSharedRepo(canonical, ''), false, '重建不出字节 ⇒ 没有可比的事实');
    assert.equal(isPromptInSharedRepo(null, ''), false);
    assert.equal(isPromptInSharedRepo('', ''), false);
    assert.equal(isPromptInSharedRepo(undefined, canonical), false);
  });
});

describe('promptBytesOfEntry：单条记录 → 单条消息字节', () => {
  test('PJ-40 等于同字段的 buildPromptText（唯一桥），且带 origin=tablet', () => {
    const item = entry();
    assert.equal(promptBytesOfEntry(item), buildPromptText({
      id: item.id, sessionId: item.sessionId, text: item.text, createdAt: item.createdAt
    }));
    assert.equal(promptBytesOfEntry(item), buildPromptText({
      id: PID, sessionId: SID, text: '把周报提纲补成三段', createdAt: CREATED_AT
    }));
    const bytes = promptBytesOfEntry(item);
    assert.equal(parsePrompt(bytes).id, PID);
    assert.equal(parsePrompt(bytes).sessionId, SID);
    assert.equal(parsePrompt(bytes).createdAt, CREATED_AT);
    assert.equal(parsePrompt(bytes).origin, 'tablet');
    assert.equal(bytes.endsWith('\n'), true);
  });

  test('PJ-41 非法记录 ⇒ 空串（绝不抛、绝不猜半个字节）', () => {
    for (const bad of [entry({ createdAt: 0 }), entry({ id: 'bad' }), entry({ sessionId: 'session-abc' }),
      entry({ text: '' }), entry({ text: '字'.repeat(4001) }), null, undefined, 42, {}, []]) {
      assert.equal(promptBytesOfEntry(bad), '', `重建不出字节必须返回空串：${JSON.stringify(bad)}`);
    }
    assert.notEqual(promptBytesOfEntry(entry({ text: '字'.repeat(4000) })), '', '4000 字仍可重建');
    assert.notEqual(promptBytesOfEntry(entry({ createdAt: 1 })), '', 'createdAt 1 仍可重建');
  });
});

describe('typed 原因（非致命，绝不进用户可见文案）', () => {
  test('PJ-50 所有原因共用 E_PROMPT_JOURNAL 前缀；丢弃原因只对正数给句子', () => {
    const reasons = [
      PROMPT_JOURNAL_REASON_WRITE_FAILED, PROMPT_JOURNAL_REASON_SOURCE_UNREADABLE,
      PROMPT_JOURNAL_REASON_READ_FAILED, PROMPT_JOURNAL_REASON_CORRUPT,
      PROMPT_JOURNAL_REASON_REPO_MISSING, PROMPT_JOURNAL_REASON_RESTORE_FAILED,
      PROMPT_JOURNAL_REASON_PRUNE_UNSAVED, promptJournalDroppedReason(2)
    ];
    for (const reason of reasons) {
      assert.equal(reason.startsWith(`${E_PROMPT_JOURNAL_CODE}: `), true, `原因必须带 typed 码：${reason}`);
      assert.equal(reason.length > E_PROMPT_JOURNAL_CODE.length + 2, true, '原因不能只有码');
    }
    assert.equal(promptJournalDroppedReason(0), '', '没有坏条目就没有原因');
    assert.equal(promptJournalDroppedReason(-1), '');
    assert.equal(promptJournalDroppedReason(undefined), '');
    assert.equal(promptJournalDroppedReason(NaN), '');
    assert.equal(promptJournalDroppedReason(2).includes('2 条'), true, '条数只出现在 typed 原因里');
    assert.equal(promptJournalDroppedReason(2.7).includes('2 条'), true, '条数取整');
  });
});
