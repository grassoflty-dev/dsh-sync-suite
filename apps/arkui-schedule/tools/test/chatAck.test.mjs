// 回执纯逻辑层（`model/chatAck.ts`，b64r-tablet-ack）的单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatAck.test.mjs
//
// 契约来源（PC 写侧 schema，tablet 读侧镜像）：
//   `chat-acks/<tab-id>/<tp-id>.json`，正文
//   `{"id":"tp-…","sessionId":"tab-…","requestId":"tp-…","deliveredAt":<ms>}`（恰好一个结尾 LF）。
//   PC lane 已落地（b64 reviewer P3-1）：恰好四键、requestId 必写且等于 id、
//   deliveredAt 整数 > 0、无 schemaVersion —— 平板解析器与 PC 写侧逐条同形（见模型头）。
//
// 语义（b60 退场语义的回执扩展，不改 `reconcileLocalTexts`）：
//   - 有回执 ⇒ delivered（哪怕转录导出还没跟上）；
//   - 只有转录、没有回执 ⇒ 不是 delivered 宣称（正常无宣称状态）；
//   - 两者都没有 ⇒ 未投递事实不存在（pending / blocked 语义不变）。
//   - pending 计数只数「既没被转录退场、也没回执」本地条目：回执到达即不再 pending。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（与 chatList.test.mjs 同一套解析钩子）。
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
  buildAckIndex,
  countUndelivered,
  deliveredPromptIds,
  hasAck,
  isDelivered,
  parseAckRecord,
  promptDeliveryOf
} = await import('../.build/model/chatAck.js');

// ---------------------------------------------------------------- 测试数据

const TAB = 'tab-0123456789abcdef';
const TAB2 = 'tab-fedcba9876543210';
const TP = 'tp-0123456789abcdef';
const TP2 = 'tp-fedcba9876543210';
const TP3 = 'tp-0000000000000001';
const DELIVERED_AT = 1796296628993;

/** 合法回执对象（PC schema：id / sessionId / requestId / deliveredAt）。 */
function ackObject(overrides = {}) {
  return { id: TP, sessionId: TAB, requestId: TP, deliveredAt: DELIVERED_AT, ...overrides };
}

/** 合法回执正文：紧凑 JSON + 恰好一个 LF（声明框架同形）。 */
function ackText(overrides = {}) {
  return `${JSON.stringify(ackObject(overrides))}\n`;
}

/** 转录用户行（带 promptId 精确键的形状，与 `toMessages` 产出同形）。 */
function userRow(text, promptId) {
  const row = { role: 'user', text, at: '' };
  if (promptId !== undefined) {
    row.promptId = promptId;
  }
  return row;
}

// ---------------------------------------------------------------- parseAckRecord：合法

describe('parseAckRecord 合法形态', () => {
  test('正文形态（紧凑 JSON + LF）：四字段齐全 → {promptId, sessionId, deliveredAt}', () => {
    assert.deepEqual(parseAckRecord(ackText()), {
      promptId: TP,
      sessionId: TAB,
      deliveredAt: DELIVERED_AT
    });
  });

  test('对象形态（已解析的 JSON 对象）：同样的三字段产出', () => {
    assert.deepEqual(parseAckRecord(ackObject()), {
      promptId: TP,
      sessionId: TAB,
      deliveredAt: DELIVERED_AT
    });
  });

});

// ---------------------------------------------------------------- parseAckRecord：malformed → null

describe('parseAckRecord 拒绝表（fail-closed，一律 null）', () => {
  const cases = [
    ['非 JSON 正文', '{不是 JSON'],
    ['空串', ''],
    ['JSON 数组正文', '[]\n'],
    ['JSON 数字正文', '123\n'],
    ['缺 id', ackText({ id: undefined })],
    ['id 是数字', ackObject({ id: 123 })],
    ['缺 sessionId', (() => { const o = ackObject(); delete o.sessionId; return o; })()],
    ['sessionId 是数字', ackObject({ sessionId: 42 })],
    ['缺 deliveredAt', (() => { const o = ackObject(); delete o.deliveredAt; return o; })()],
    ['deliveredAt 是字符串', ackObject({ deliveredAt: '1796296628993' })],
    ['deliveredAt 小数 1.5（PC 整数 > 0）', ackObject({ deliveredAt: 1.5 })],
    ['id ≠ requestId', ackObject({ requestId: TP2 })],
    ['requestId 是数字', ackObject({ requestId: 123 })],
    ['id 大写十六进制', ackObject({ id: 'tp-0123456789ABCDEF', requestId: 'tp-0123456789ABCDEF' })],
    ['id 15 位十六进制', ackObject({ id: 'tp-0123456789abcde', requestId: 'tp-0123456789abcde' })],
    ['id 17 位十六进制', ackObject({ id: 'tp-0123456789abcdef0', requestId: 'tp-0123456789abcdef0' })],
    ['id 用 tab- 命名空间', ackObject({ id: TAB, requestId: TAB })],
    ['sessionId 用 tp- 命名空间', ackObject({ sessionId: TP })],
    ['sessionId 大写十六进制', ackObject({ sessionId: 'tab-0123456789ABCDEF' })],
    ['sessionId 17 位十六进制', ackObject({ sessionId: 'tab-0123456789abcdef0' })],
    ['deliveredAt 负数', ackObject({ deliveredAt: -1 })],
    ['deliveredAt NaN', ackObject({ deliveredAt: NaN })],
    ['deliveredAt Infinity', ackObject({ deliveredAt: Infinity })],
    ['未知额外键（声明解析器同口径：多一个键也拒）', ackObject({ note: 'x' })],
    ['schemaVersion 是字符串', ackObject({ schemaVersion: '2' })],
    ['schemaVersion 非正整数', ackObject({ schemaVersion: 0 })],
    ['数组对象', [ackObject()]],
    ['null', null],
    ['undefined', undefined],
    ['数字', 42],
    ['布尔', true]
  ];

  for (const [label, input] of cases) {
    test(`拒绝：${label}`, () => {
      assert.equal(parseAckRecord(input), null);
    });
  }

  test('拒绝：正文缺结尾 LF（字节框架同声明解析器）', () => {
    assert.equal(parseAckRecord(JSON.stringify(ackObject())), null,
      '紧凑 JSON 无结尾 LF 不过框架闸门');
  });

  test('拒绝：正文带内部空白（非规范重建）', () => {
    assert.equal(parseAckRecord('{ "id": "tp-0123456789abcdef" }\n'), null);
  });

  test('拒绝：正文重复键（规范重建后少一段字节，框架闸门拒绝）', () => {
    const dup = `{"id":"${TP}","id":"${TP2}","sessionId":"${TAB}","requestId":"${TP2}","deliveredAt":${DELIVERED_AT}}\n`;
    assert.equal(parseAckRecord(dup), null);
  });

  // P3-1 改判（原合法形态三例，逐名改判拒绝，PC schema 已落地）：
  test('拒绝：requestId 缺席也可 → 改判拒绝（PC 必写键，恰好四键；对象+正文两形态）', () => {
    const { requestId, ...withoutRequest } = ackObject();
    assert.equal(parseAckRecord(withoutRequest), null,
      '对象形态缺 requestId 不再容忍');
    assert.equal(parseAckRecord(`${JSON.stringify(withoutRequest)}\n`), null,
      '正文形态缺 requestId 不再容忍');
  });

  test('拒绝：schemaVersion 假设：正整数版本键可存在 → 改判拒绝（PC 无此键，恰好四键）', () => {
    assert.equal(parseAckRecord(ackObject({ schemaVersion: 2 })), null,
      '正整数 schemaVersion 出现即多键，逐字拒绝');
    assert.equal(parseAckRecord(ackText({ schemaVersion: 2 })), null,
      '正文形态的 schemaVersion 同样拒绝');
  });

  test('拒绝：deliveredAt = 0 边界合法 → 改判拒绝（PC 整数 > 0，有限且 >= 0 作废）', () => {
    assert.equal(parseAckRecord(ackObject({ deliveredAt: 0 })), null);
    assert.equal(parseAckRecord(ackText({ deliveredAt: 0 })), null);
  });
});

// ---------------------------------------------------------------- buildAckIndex

describe('buildAckIndex', () => {
  test('混合正文与对象：按 promptId 建索引', () => {
    const { index, skipped } = buildAckIndex([
      ackText(),
      ackObject({ id: TP2, requestId: TP2, deliveredAt: 7 })
    ]);
    assert.equal(skipped, 0);
    assert.equal(index.size, 2);
    assert.deepEqual(index.get(TP), { promptId: TP, sessionId: TAB, deliveredAt: DELIVERED_AT });
    assert.deepEqual(index.get(TP2), { promptId: TP2, sessionId: TAB, deliveredAt: 7 });
  });

  test('坏记录只计数 skipped，不影响合法记录', () => {
    const { index, skipped } = buildAckIndex([
      ackObject(),
      '{坏 JSON',
      ackObject({ id: 'bogus' }),
      null
    ]);
    assert.equal(index.size, 1);
    assert.equal(skipped, 3);
  });

  test('同 promptId 重复合法回执：先到先得（first wins），不计 skipped', () => {
    const { index, skipped } = buildAckIndex([
      ackObject({ deliveredAt: 111 }),
      ackObject({ deliveredAt: 222 })
    ]);
    assert.equal(index.size, 1);
    assert.equal(index.get(TP).deliveredAt, 111, '重复时保留第一条');
    assert.equal(skipped, 0, '合法重复不是坏记录');
  });

  test('先坏后好：坏的计 skipped，好的照常入索引', () => {
    const { index, skipped } = buildAckIndex([
      ackObject({ deliveredAt: -5 }),
      ackObject({ deliveredAt: 222 })
    ]);
    assert.equal(skipped, 1);
    assert.equal(index.get(TP).deliveredAt, 222);
  });

  test('空数组 / 非数组入参：空索引、skipped 0，不抛', () => {
    assert.deepEqual(buildAckIndex([]), { index: new Map(), skipped: 0 });
    assert.deepEqual(buildAckIndex(null), { index: new Map(), skipped: 0 });
    assert.deepEqual(buildAckIndex(undefined), { index: new Map(), skipped: 0 });
  });
});

// ---------------------------------------------------------------- hasAck / isDelivered

describe('hasAck / isDelivered', () => {
  const { index } = buildAckIndex([ackObject(), ackObject({ id: TP2, requestId: TP2 })]);

  test('有回执 → true；无回执 → false', () => {
    assert.equal(hasAck(index, TP), true);
    assert.equal(hasAck(index, TP3), false);
    assert.equal(isDelivered(TP, index), true);
    assert.equal(isDelivered(TP3, index), false);
  });

  test('非法 promptId（空 / 空白 / 非字符串）→ false，不抛', () => {
    for (const bad of ['', '   ', null, undefined, 42, {}, []]) {
      assert.equal(hasAck(index, bad), false);
      assert.equal(isDelivered(bad, index), false);
    }
  });

  test('索引为空 / null → false，不抛', () => {
    assert.equal(hasAck(new Map(), TP), false);
    assert.equal(hasAck(null, TP), false);
    assert.equal(hasAck(undefined, TP), false);
    assert.equal(isDelivered(TP, null), false);
  });

  test('键逐字匹配：尾随空白不算命中回执（与 reconcileLocalTexts 精确键同口径）', () => {
    assert.equal(hasAck(index, `${TP} `), false);
    assert.equal(isDelivered(`${TP} `, index), false);
  });
});

// ---------------------------------------------------------------- promptDeliveryOf：delivered 状态模型

describe('promptDeliveryOf（delivered 宣称只认回执）', () => {
  const { index } = buildAckIndex([ackObject()]);
  const transcribed = [userRow('第一问', TP3)];

  test('只有回执、没有转录：delivered-not-visible（acked 且 delivered 为真，transcribed 为假）', () => {
    assert.deepEqual(promptDeliveryOf(TP, [], index), {
      transcribed: false,
      acked: true,
      delivered: true
    });
  });

  test('只有转录、没有回执：transcribed 为真，但不是 delivered 宣称（正常无宣称）', () => {
    assert.deepEqual(promptDeliveryOf(TP3, transcribed, index), {
      transcribed: true,
      acked: false,
      delivered: false
    });
  });

  test('回执与转录都有：三者皆真', () => {
    const both = [...transcribed, userRow('回执那条', TP)];
    assert.deepEqual(promptDeliveryOf(TP, both, index), {
      transcribed: true,
      acked: true,
      delivered: true
    });
  });

  test('两者都没有：全假', () => {
    assert.deepEqual(promptDeliveryOf(TP2, transcribed, index), {
      transcribed: false,
      acked: false,
      delivered: false
    });
  });

  test('非法 promptId / 空入参：全假不抛', () => {
    const none = { transcribed: false, acked: false, delivered: false };
    assert.deepEqual(promptDeliveryOf(null, transcribed, index), none);
    assert.deepEqual(promptDeliveryOf('', transcribed, index), none);
    assert.deepEqual(promptDeliveryOf(TP, null, null), { ...none, transcribed: false });
  });
});

// ---------------------------------------------------------------- deliveredPromptIds

describe('deliveredPromptIds', () => {
  test('只回转录中有 promptId 且有回执的 id（转录顺序、去重）', () => {
    const { index } = buildAckIndex([
      ackObject(),
      ackObject({ id: TP2, requestId: TP2 })
    ]);
    const messages = [
      userRow('无回执那条', TP3),
      userRow('回执那条', TP2),
      userRow('重复行', TP2),
      { role: 'assistant', text: '回复', at: '' },
      userRow('另一条回执', TP)
    ];
    assert.deepEqual(deliveredPromptIds(messages, index), [TP2, TP]);
  });

  test('无回执 / 空入参 → 空数组', () => {
    assert.deepEqual(deliveredPromptIds([userRow('问', TP)], new Map()), []);
    assert.deepEqual(deliveredPromptIds([], null), []);
    assert.deepEqual(deliveredPromptIds(null, null), []);
  });
});

// ---------------------------------------------------------------- countUndelivered：pending 口径

describe('countUndelivered（pending = 既未转录退场、也无回执的本地条目）', () => {
  const { index: ackOne } = buildAckIndex([ackObject()]);

  test('本地条目 + 有回执、无转录 → 不 pending（回执到达即退出 pending，转录滞后不影响）', () => {
    assert.equal(countUndelivered([{ id: TP, text: '问' }], ackOne, []), 0);
  });

  test('blocked-tp 形态：id 在本地、无回执、无转录 → pending 保持（b60 口径不变）', () => {
    assert.equal(countUndelivered([{ id: TP2, text: '问' }], ackOne, []), 1);
    assert.equal(
      countUndelivered([{ id: TP2, text: '问' }], ackOne, [userRow('别的问', TP3)]),
      1
    );
  });

  test('本地条目被转录精确键退场、无回执 → 不 pending（退场优先，回执无关）', () => {
    const messages = [userRow('问', TP2)];
    assert.equal(countUndelivered([{ id: TP2, text: '问' }], ackOne, messages), 0);
  });

  test('本地条目被转录退场且有回执 → 不 pending', () => {
    const messages = [userRow('问', TP)];
    assert.equal(countUndelivered([{ id: TP, text: '问' }], ackOne, messages), 0);
  });

  test('无 id 本地条目：被转录文本退场 → 不 pending；未退场 → pending（无键可认回执）', () => {
    const messages = [userRow('问', TP3)];
    assert.equal(countUndelivered([{ text: '问' }], ackOne, messages), 0);
    assert.equal(countUndelivered([{ text: '别的问' }], ackOne, messages), 1);
  });

  test('带 id 条目永不按文本退场（与 reconcileLocalTexts 同口径）', () => {
    const messages = [userRow('问', TP3)];
    assert.equal(countUndelivered([{ id: TP2, text: '问' }], ackOne, messages), 1,
      '同文无键行不能退场带 id 条目，也不能凭文本冒充回执');
  });

  test('混合多条：精确计数（回执一条、退场一条、pending 两条）', () => {
    const locals = [
      { id: TP, text: '已回执' },
      { id: TP2, text: '已退场' },
      { id: TP3, text: '还 pending' },
      { text: '无 id 也 pending' }
    ];
    const messages = [userRow('已退场', TP2)];
    assert.equal(countUndelivered(locals, ackOne, messages), 2);
  });

  test('回执 id 对不上任何本地条目时不减计数', () => {
    const others = buildAckIndex([ackObject({ id: TP2, requestId: TP2 })]).index;
    assert.equal(countUndelivered([{ id: TP, text: '问' }], others, []), 1);
  });

  test('空 / 非数组入参不抛，计数为 0', () => {
    assert.equal(countUndelivered([], ackOne, []), 0);
    assert.equal(countUndelivered(null, null, null), 0);
    assert.equal(countUndelivered(undefined, undefined, undefined), 0);
  });
});

// ---------------------------------------------------------------- 词汇纪律（页面 lane  owns 渲染词表）

describe('模型词汇纪律', () => {
  test('chatAck.ts 不得含「送达」类宣称词（delivered 词表归页面 lane，本 lane 零新增）', () => {
    const source = readFileSync(
      new URL('../../entry/src/main/ets/model/chatAck.ts', import.meta.url), 'utf8');
    for (const banned of ['已送达', '送达', '发送成功']) {
      assert.equal(source.includes(banned), false,
        `chatAck.ts 不得出现「${banned}」（含注释）`);
    }
  });
});
