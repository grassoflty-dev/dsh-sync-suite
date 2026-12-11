/**
 * 跨树一致性：`user/message` 的**来源白名单**（导出侧 vs 平板读侧）。
 *
 * 背景（b58 P1 / b59 收口）：导出器过去把会话逐行原样发布，合成 `user/message`
 * （`source.kind:"runtime-context"` 等 19 种）被当成「用户说的话」进了共享仓库与 Git 历史；平板也把它
 * 画成「我」的气泡。修法是把判定收成**两侧各一个同名谓词 + 一张同名名字表**：
 *   - 导出侧 `packages/dsh-dots/src/chats/exportChats.ts`（`USER_MESSAGE_SOURCE_ALLOW` /
 *     `isUserAuthoredSource()`），决定什么进入共享仓库；
 *   - 读侧 `apps/arkui-schedule/entry/src/main/ets/model/chatList.ts`（同名同义），兜住**已经发布**
 *     的旧转录（历史改不掉，只能读侧再过滤一次）。
 *
 * 两份手写实现本来就是漂移的来源：本批曾出现裸数组 `source: []` 在导出侧被发布、在读侧被丢弃。
 * 所以这里不测「某一侧有哪些用例」，而是**同一张表逐行对拍**：任何一个输入形状，两侧必须给出同一个
 * 布尔值，而且必须等于表里写死的期望值。改任何一侧的规则而不改另一侧，这个文件先红。
 *
 * 位置说明：只有 App 的测试树能在一个进程里同时 import 两侧（读侧要先被 `tools/build.mjs` 编译到
 * `tools/.build/`），先例见 `repoPrivacyGate.test.mjs`（它也 import 插件 `dist`）。
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// `.build` 是 tsc 产出的「无扩展名相对 import」ESM（与 chatList.test.mjs 同一套解析钩子）。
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

const app = await import('../.build/model/chatList.js');
const plugin = await import('../../../../packages/dsh-dots/dist/chats/exportChats.js');
const { buildChatExport } = await import('../../../../packages/dsh-dots/dist/chats/index.js');

/* -------------------------------------------------------------------------- */
/* 1. 名字表与谓词：同一条规则，两份实现                                        */
/* -------------------------------------------------------------------------- */

describe('来源白名单：导出侧与读侧是同一张表、同一个谓词', () => {
  test('两侧名字表逐字相同，且当前只登记 user', () => {
    assert.deepEqual([...app.USER_MESSAGE_SOURCE_ALLOW], ['user'], '读侧名字表');
    assert.deepEqual([...plugin.USER_MESSAGE_SOURCE_ALLOW], ['user'], '导出侧名字表');
    assert.deepEqual([...plugin.USER_MESSAGE_SOURCE_ALLOW], [...app.USER_MESSAGE_SOURCE_ALLOW],
      '两侧名字表必须是同一份内容（任一侧加成员而未同步，列表页/仓库就会不一致）');
  });

  test('两侧都导出**具名函数**（不是一个内联比较、不是箭头常量）', () => {
    assert.equal(typeof app.isUserAuthoredSource, 'function', '读侧谓词必须是可 import 的具名函数');
    assert.equal(typeof plugin.isUserAuthoredSource, 'function', '导出侧谓词必须是可 import 的具名函数');
    assert.equal(app.isUserAuthoredSource.name, 'isUserAuthoredSource');
    assert.equal(plugin.isUserAuthoredSource.name, 'isUserAuthoredSource');
  });
});

/* -------------------------------------------------------------------------- */
/* 2. 逐行对拍：同一张输入表，两侧必须一致，且等于写死的期望                     */
/* -------------------------------------------------------------------------- */

/**
 * 唯一一张对拍表。`expected` 是合同值，不是「从某一侧读回来的值」——否则两侧一起错就测不出来。
 *
 * 语义（两侧同一条）：
 *   - `source` 缺失（`undefined` / `null`）或**非对象**（字符串 / 数字）⇒ `true`：旧形状没有来源标记；
 *   - 裸数组 / 对象数组 ⇒ `false`：没有可判的 `kind`，fail-closed（本批删除的 `Array.isArray` 口子）；
 *   - 非数组对象且 `kind` 不是字符串（`{}` / `kind:null` / `kind:42` / `kind:['user']`）⇒ `false`；
 *   - `kind.trim()` 逐字命中 `user` ⇒ `true`；大小写不折叠、未知 kind 一律 `false`。
 */
const CASES = [
  { name: 'source 缺失（undefined）', input: undefined, expected: true },
  { name: 'source 是 null', input: null, expected: true },
  { name: 'source 是字符串（旧形状没有 kind）', input: 'runtime-context', expected: true },
  { name: 'source 是数字（同上）', input: 42, expected: true },
  { name: 'source.kind === "user"', input: { kind: 'user' }, expected: true },
  { name: 'source.kind === " user "（trim 后命中）', input: { kind: ' user ' }, expected: true },
  { name: 'source.kind === "runtime-context"', input: { kind: 'runtime-context' }, expected: false },
  { name: 'source.kind === "skill-catalog"', input: { kind: 'skill-catalog' }, expected: false },
  { name: 'source.kind === "time-context"', input: { kind: 'time-context' }, expected: false },
  { name: 'source.kind 是未来新增的未知合成 kind', input: { kind: 'future-synthetic-kind' }, expected: false },
  { name: 'source.kind === "USER"（大小写不折叠）', input: { kind: 'USER' }, expected: false },
  { name: '空对象（没有 kind）', input: {}, expected: false },
  { name: 'source.kind === null', input: { kind: null }, expected: false },
  { name: 'source.kind === 42（不是字符串）', input: { kind: 42 }, expected: false },
  { name: 'source.kind === ["user"]（不是字符串）', input: { kind: ['user'] }, expected: false },
  { name: 'source 是裸数组 []', input: [], expected: false },
  { name: 'source 是对象数组 [{kind:"user"}]', input: [{ kind: 'user' }], expected: false }
];

describe('来源白名单：同一张输入表逐行对拍（导出侧 === 读侧 === 合同值）', () => {
  for (const item of CASES) {
    test(item.name, () => {
      const exported = plugin.isUserAuthoredSource(item.input);
      const rendered = app.isUserAuthoredSource(item.input);
      assert.equal(exported, item.expected, `导出侧对「${item.name}」的判定必须等于合同值`);
      assert.equal(rendered, item.expected, `读侧对「${item.name}」的判定必须等于合同值`);
      assert.equal(exported, rendered, `两侧对「${item.name}」必须给出同一个答案（这正是漂移点）`);
    });
  }

  test('裸数组必须 fail-closed：两侧都不许把 source: [] 当「没有来源标记」', () => {
    // 这是本批真实抓到过的漂移：导出侧曾因 `Array.isArray(source)` 放行、读侧丢弃。
    assert.equal(plugin.isUserAuthoredSource([]), false, '导出侧：裸数组不得发布');
    assert.equal(app.isUserAuthoredSource([]), false, '读侧：裸数组不得展示');
  });
});

/* -------------------------------------------------------------------------- */
/* 3. 端到端对拍：同一份事件流，导出出去的与读回来的必须一致                     */
/* -------------------------------------------------------------------------- */

const T = 1700000000000;
const HEADER = { type: 'session', version: 4, id: 'sess-parity', createdAt: T, cwd: '/proj', agentPreset: 'dots' };
const INFO = { sessionId: 'sess-parity', slug: '--slug--', file: '/tmp/x/session.v4.jsonl.zstd', bytes: 1, mtime: T + 1 };

/** 一条带来源标记的 user 事件；`source` 缺失时连键都不写（旧形状）。 */
function userEvent(seq, text, source) {
  const data = { role: 'user', content: [{ type: 'text', text }] };
  if (source !== undefined) data.source = source;
  return { type: 'user/message', seq, time: T + seq, data };
}

function sessionOf(rows) {
  return {
    header: HEADER,
    events: rows,
    rawJsonl: `${[HEADER, ...rows].map((row) => JSON.stringify(row)).join('\n')}\n`,
    badLines: 0,
    truncated: false
  };
}

describe('来源白名单：端到端（导出产物 === 平板读回的转录）', () => {
  const rows = [
    userEvent(1, 'KEEP-ABSENT', undefined),
    userEvent(2, 'KEEP-USER', { kind: 'user' }),
    userEvent(3, 'DROP-RUNTIME', { kind: 'runtime-context' }),
    userEvent(4, 'DROP-SKILL', { kind: 'skill-catalog' }),
    userEvent(5, 'DROP-UNKNOWN', { kind: 'future-synthetic-kind' }),
    userEvent(6, 'DROP-EMPTY-OBJECT', {}),
    userEvent(7, 'DROP-ARRAY', [])
  ];
  const built = buildChatExport(INFO, sessionOf(rows), { deviceId: 'pc-a', now: new Date('2026-11-18T05:00:00Z') });
  const published = built.jsonl.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))
    .filter((row) => row.type === 'user/message');

  test('导出侧只发布两条：source 缺失 + kind:"user"', () => {
    assert.deepEqual(published.map((row) => row.data.content[0].text), ['KEEP-ABSENT', 'KEEP-USER']);
    for (const row of published) {
      const source = row.data.source;
      assert.ok(source === undefined || source.kind === 'user', '发布行不得携带来源不明的 source');
    }
  });

  test('被丢弃的合成正文一个字都不进产物（结构 + marker 双证）', () => {
    for (const marker of ['DROP-RUNTIME', 'DROP-SKILL', 'DROP-UNKNOWN', 'DROP-EMPTY-OBJECT', 'DROP-ARRAY']) {
      assert.equal(built.jsonl.includes(marker), false, `${marker} 不得出现在发布产物里`);
    }
    assert.equal(built.meta.messageCount, 2, 'messageCount 只数已发布行');
  });

  test('读侧读同一份产物，得到同一批消息（不多也不少）', () => {
    const parsed = app.toMessages(built.jsonl);
    assert.deepEqual(parsed.messages.map((message) => message.text), ['KEEP-ABSENT', 'KEEP-USER'],
      '读侧展示的必须正好是导出侧发布的那两条');
    assert.equal(parsed.messages.every((message) => message.role === 'user'), true, '两条都是用户气泡');
  });

  test('读侧对旧载荷仍兜底：手工构造的合成 user 行被跳过并计入 skipped', () => {
    // 旧仓库里的 `session.jsonl` 已经带着合成行（导出侧收紧救不回历史），读侧必须自己再挡一次。
    const legacy = `${
      [HEADER,
        userEvent(1, 'OLD-REAL', undefined),
        userEvent(2, 'OLD-RUNTIME', { kind: 'runtime-context' }),
        userEvent(3, 'OLD-SKILL', { kind: 'skill-catalog' })].map((row) => JSON.stringify(row)).join('\n')
    }\n`;
    const parsed = app.toMessages(legacy);
    assert.deepEqual(parsed.messages.map((message) => message.text), ['OLD-REAL']);
    // 3 = header 行（`session` 不是可展示消息，读侧一直计 skipped）+ 两条合成 user 行。
    assert.equal(parsed.skipped, 3, '两条合成 user 行都必须被读侧跳过（另加 header 行）');
  });
});
