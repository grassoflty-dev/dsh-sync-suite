// mod-app-chat-composer（b52）：会话页输入区的闸门与文案（`model/chatComposer.ts`）的纯逻辑单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatComposer.test.mjs
//
// 本文件钉住四件事：
//  1. 每一句文案都是**冻结字节**（`assert.equal` 逐字，不给同义改写留口子）；
//  2. 闸门的优先级：不可见 → ''；忙 → 忙的原因；正文有问题 → 那句原因；否则 ''；
//  3. 非 `tab-` 会话**永远不可见**（画了就是假入口：宿主一定以 `E_PROMPT_SESSION_NOT_ALLOWED` 拒收）；
//  4. 整片文案里**没有送达词汇**（没有回执就不许有送达状态），用一张禁用词表逐字钉住。
// 另加（b63a；b64 S-lane 改走双参 SCROLL overload）：输入框自适应高度的源码形状——`TextArea`
// 不设固定高度、用 `minLines(2)` / `maxLines(6, { overflowMode: MaxLinesMode.SCROLL })`
// （SDK `text_area.d.ts` 已核：未设高度时按内容自适应，设了高度则固定；双参 overload 溢出框内滚动）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 `.build` 是「无扩展名相对 import」的 ESM（`chatComposer.ts` → `./chatPrompt` /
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

const composerModule = await import('../.build/model/chatComposer.js');
const {
  COMPOSER_BUSY_REASON,
  COMPOSER_JOURNAL_WARN,
  COMPOSER_NOT_TAB_REASON,
  COMPOSER_PLACEHOLDER,
  COMPOSER_SEND_LABEL,
  COMPOSER_TEXT_EMPTY_REASON,
  COMPOSER_TEXT_NUL_REASON,
  COMPOSER_TEXT_TOO_LONG_REASON,
  COMPOSER_TEXT_UNKNOWN_REASON,
  COMPOSER_WRITE_FAILED_REASON,
  composerViewOf,
  pendingFactLine,
  sendFailureText,
  textReasonOf
} = composerModule;
const { PROMPT_MAX_TEXT, textProblem } = await import('../.build/model/chatPrompt.js');

// ---------------------------------------------------------------- 夹具

const SID = 'tab-0123456789abcdef';
const VALID_TEXT = '把周报提纲补成三段';

/** 输入区那一行本机事实的逐字形状（N 是唯一变量）。 */
function factLine(count) {
  return `本机写在共享仓库里、还在等同步带过去的消息：${count} 条`;
}

describe('冻结文案（逐字节是契约）', () => {
  test('CC-01 九句话逐字相等（b60 起每气泡小字常量已删除，缺席另钉）：别处不许再写第二份', () => {
    assert.equal(COMPOSER_PLACEHOLDER, '写一条消息…');
    assert.equal(COMPOSER_SEND_LABEL, '发送');
    assert.equal(COMPOSER_BUSY_REASON, '上一条消息还在写，稍等一下再发');
    assert.equal(COMPOSER_TEXT_EMPTY_REASON, '先写一条消息，再点发送');
    assert.equal(COMPOSER_TEXT_TOO_LONG_REASON, '一条消息最多 4000 字，删短一点再发');
    assert.equal(COMPOSER_TEXT_NUL_REASON, '消息里有看不见的字符，删掉再发');
    assert.equal(COMPOSER_TEXT_UNKNOWN_REASON, '这条消息不能发送，删掉重写一条');
    assert.equal(COMPOSER_NOT_TAB_REASON, '这条会话不是在平板上创建的，本页不能发消息');
    assert.equal(COMPOSER_WRITE_FAILED_REASON, '消息没有写成功，本机没有留下任何东西');
    // b60 retarget（点名）：旧 CC-01 曾逐字钉 LOCAL_BUBBLE_CAPTION === '本机写下，等同步带过去'；
    // b60 删除每气泡小字渲染且常量一并删除，旧断言对象不存在。替换为缺席断言（更严：导出表里没有这个名字）。
    assert.equal('LOCAL_BUBBLE_CAPTION' in composerModule, false,
      'b60：LOCAL_BUBBLE_CAPTION 已删除，不得再从 chatComposer 导出（页面不再渲染每气泡小字）');
    assert.equal(composerModule.LOCAL_BUBBLE_CAPTION, undefined,
      '缺席的值必须是 undefined，不能换个值继续供小字');
  });

  test('CC-02 每句都是非空字符串，且互不相同（没有复制粘贴撞车）', () => {
    // b60 retarget（点名）：旧 CC-02 的 copy 表含已删除的 LOCAL_BUBBLE_CAPTION（第十句）；
    // 删除该句后表里恰好九句，并由下面的长度钉显式守住（不许静默再多 / 再少一句）。
    const copy = [
      COMPOSER_PLACEHOLDER, COMPOSER_SEND_LABEL, COMPOSER_BUSY_REASON,
      COMPOSER_TEXT_EMPTY_REASON, COMPOSER_TEXT_TOO_LONG_REASON, COMPOSER_TEXT_NUL_REASON,
      COMPOSER_TEXT_UNKNOWN_REASON, COMPOSER_NOT_TAB_REASON, COMPOSER_WRITE_FAILED_REASON
    ];
    for (const sentence of copy) {
      assert.equal(typeof sentence, 'string', `必须是字符串：${String(sentence)}`);
      assert.equal(sentence.length > 0, true, '不能是空句子');
      assert.equal(sentence.trim(), sentence, '首尾不带空白');
    }
    assert.equal(COMPOSER_PLACEHOLDER.endsWith('…'), true, '占位提示以省略号收尾');
    assert.equal(COMPOSER_SEND_LABEL.length, 2, '两字按钮');
    assert.equal(COMPOSER_PLACEHOLDER.length > COMPOSER_SEND_LABEL.length, true);
    assert.equal(copy.length, 9, '冻结表恰好九句（b60 删除小字常量后不多不少）');
    assert.equal(new Set(copy).size, copy.length, '九句话两两不同');
  });

  test('CC-03 超长句里的上限与 PROMPT_MAX_TEXT 同值（两处必须一起改）', () => {
    assert.equal(PROMPT_MAX_TEXT, 4000);
    assert.equal(COMPOSER_TEXT_TOO_LONG_REASON.includes(String(PROMPT_MAX_TEXT)), true);
  });

  // 评审 P3-2：本机待恢复记录没写成时的警告句。它是**非致命**那一档的唯一一句用户可见文案，
  // 所以逐字节钉住，并且说清「消息已经写下了」——这一条不是「写失败」，两者不许混成一句。
  test('CC-04 记录没写成那句警告逐字冻结：说的是「可能丢这一条」，不是「没写成功」', () => {
    assert.equal(
      COMPOSER_JOURNAL_WARN,
      '消息已经写进本机仓库，但本机待恢复记录没写成：推送被拒或重启后可能丢这一条。'
    );
    assert.equal(COMPOSER_JOURNAL_WARN.includes('消息已经写进本机仓库'), true,
      '必须先说清消息已经写进仓库（非致命那一档与写失败不是一回事）');
    assert.equal(COMPOSER_JOURNAL_WARN.includes('待恢复记录'), true,
      '必须点名丢的是仓库之外那份待恢复记录');
    assert.equal(COMPOSER_JOURNAL_WARN.includes('可能丢这一条'), true,
      '只能承诺到「可能丢」：推送被拒或重启才会丢，不是已经丢了');
    assert.equal(COMPOSER_JOURNAL_WARN.includes(COMPOSER_WRITE_FAILED_REASON), false,
      '警告句不得包含「没写成功」那句：两者是不同的事实');
    assert.equal(COMPOSER_JOURNAL_WARN.trim(), COMPOSER_JOURNAL_WARN, '首尾不带空白');
    assert.equal(COMPOSER_JOURNAL_WARN.endsWith('。'), true, '以一个句号收尾');
  });
});

describe('textReasonOf / sendFailureText：原因键 → 句子', () => {
  test('CC-10 空串 → 空串（按值相等，并且是同一个空串）', () => {
    assert.equal(textReasonOf(''), '');
    assert.strictEqual(textReasonOf(''), '', '空原因必须按值相等（同一个空串）');
    assert.equal(typeof textReasonOf(''), 'string');
  });

  test('CC-11 四个原因键各给一句；未知键落到通用句（绝不泄漏键名）', () => {
    assert.equal(textReasonOf('empty'), COMPOSER_TEXT_EMPTY_REASON);
    assert.equal(textReasonOf('too-long'), COMPOSER_TEXT_TOO_LONG_REASON);
    assert.equal(textReasonOf('nul'), COMPOSER_TEXT_NUL_REASON);
    assert.equal(textReasonOf('not-string'), COMPOSER_TEXT_UNKNOWN_REASON);
    assert.equal(textReasonOf('some-new-key'), COMPOSER_TEXT_UNKNOWN_REASON);
    assert.equal(textReasonOf('some-new-key').includes('some-new-key'), false, '键名不得出现在用户可见句子里');
    assert.equal(textReasonOf('EMPTY'), COMPOSER_TEXT_UNKNOWN_REASON, '大小写不放宽');
  });

  test('CC-12 与 chatPrompt.textProblem 同口径：真实正文走同一张映射', () => {
    assert.equal(textProblem(''), 'empty');
    assert.equal(textReasonOf(textProblem('')), COMPOSER_TEXT_EMPTY_REASON);
    assert.equal(textReasonOf(textProblem('   ')), COMPOSER_TEXT_EMPTY_REASON);
    assert.equal(textReasonOf(textProblem('字'.repeat(PROMPT_MAX_TEXT))), '', '4000 字没有问题');
    assert.equal(textReasonOf(textProblem('字'.repeat(PROMPT_MAX_TEXT + 1))), COMPOSER_TEXT_TOO_LONG_REASON);
    assert.equal(textReasonOf(textProblem('a\u0000b')), COMPOSER_TEXT_NUL_REASON);
    assert.equal(textReasonOf(textProblem(42)), COMPOSER_TEXT_UNKNOWN_REASON);
    assert.equal(textReasonOf(textProblem(VALID_TEXT)), '');
  });

  test('CC-13 sendFailureText 与 textReasonOf 是同一张映射（同一句话，不是复制一份判断）', () => {
    for (const problem of ['', 'empty', 'too-long', 'nul', 'not-string', 'whatever']) {
      assert.equal(sendFailureText(problem), textReasonOf(problem), `映射必须一致：${problem}`);
    }
    assert.equal(sendFailureText('empty'), COMPOSER_TEXT_EMPTY_REASON);
    assert.equal(sendFailureText('too-long'), COMPOSER_TEXT_TOO_LONG_REASON);
    assert.equal(sendFailureText('nul'), COMPOSER_TEXT_NUL_REASON);
    assert.equal(sendFailureText(''), '');
  });
});

describe('composerViewOf：可见 / 可发送 / 原因', () => {
  test('CC-20 tab 会话 + 转录就绪 + 空闲 + 合法正文 ⇒ 唯一可发送的组合', () => {
    const view = composerViewOf(SID, true, false, VALID_TEXT);
    assert.equal(view.visible, true);
    assert.equal(view.sendable, true);
    assert.equal(view.reason, '');
    assert.deepEqual(view, { visible: true, sendable: true, reason: '' }, '唯一可发送的组合');
    assert.equal(view.visible && view.sendable, true, '可发送必须先可见');
  });

  test('CC-21 优先级：不可见 > 忙 > 正文问题（矩阵逐行钉住）', () => {
    const rows = [
      ['tab/就绪/空闲/合法', SID, true, false, VALID_TEXT,
        { visible: true, sendable: true, reason: '' }],
      ['tab/就绪/空闲/空', SID, true, false, '',
        { visible: true, sendable: false, reason: COMPOSER_TEXT_EMPTY_REASON }],
      ['tab/就绪/空闲/空白', SID, true, false, '   ',
        { visible: true, sendable: false, reason: COMPOSER_TEXT_EMPTY_REASON }],
      ['tab/就绪/空闲/超长', SID, true, false, '字'.repeat(PROMPT_MAX_TEXT + 1),
        { visible: true, sendable: false, reason: COMPOSER_TEXT_TOO_LONG_REASON }],
      ['tab/就绪/空闲/NUL', SID, true, false, 'a\u0000b',
        { visible: true, sendable: false, reason: COMPOSER_TEXT_NUL_REASON }],
      ['tab/就绪/空闲/非字符串', SID, true, false, 42,
        { visible: true, sendable: false, reason: COMPOSER_TEXT_UNKNOWN_REASON }],
      ['tab/就绪/忙/合法', SID, true, true, VALID_TEXT,
        { visible: true, sendable: false, reason: COMPOSER_BUSY_REASON }],
      ['tab/就绪/忙/空（忙优先）', SID, true, true, '',
        { visible: true, sendable: false, reason: COMPOSER_BUSY_REASON }],
      ['tab/就绪/忙/NUL（忙优先）', SID, true, true, 'a\u0000b',
        { visible: true, sendable: false, reason: COMPOSER_BUSY_REASON }],
      ['tab/未就绪/空闲/合法', SID, false, false, VALID_TEXT,
        { visible: false, sendable: false, reason: '' }],
      ['tab/未就绪/忙/空（区域不在）', SID, false, true, '',
        { visible: false, sendable: false, reason: '' }],
      ['非 tab/就绪/空闲/合法', 'session-abc', true, false, VALID_TEXT,
        { visible: false, sendable: false, reason: '' }],
      ['非 tab/就绪/忙/NUL', 'session-abc', true, true, 'a\u0000b',
        { visible: false, sendable: false, reason: '' }]
    ];
    for (const row of rows) {
      const [label, sessionId, ready, busy, text, expected] = row;
      assert.deepEqual(composerViewOf(sessionId, ready, busy, text), expected, label);
    }
  });

  test('CC-22 非 tab- 会话永远不可见（哪怕转录就绪、正文合法、不忙）', () => {
    const notTab = [
      '', 'session-abc', 'tab-0123456789ABCDEF', 'tab-0123456789abcde',
      'TAB-0123456789abcdef', 'tp-0123456789abcdef', 'tab-0123456789abcdef/x',
      '../tab-0123456789abcdef', undefined, null, 42
    ];
    for (const sessionId of notTab) {
      const view = composerViewOf(sessionId, true, false, VALID_TEXT);
      assert.equal(view.visible, false, `不得给这些会话画输入区：${JSON.stringify(sessionId)}`);
      assert.equal(view.sendable, false, '不可见就一定不可发送');
      assert.equal(view.reason, '', '区域不在就不说原因');
    }
    assert.equal(composerViewOf(SID, true, false, VALID_TEXT).visible, true, '对照：tab- 会话可见');
  });

  test('CC-23 转录未就绪：不可见、不可发送、不说原因（两种情况都试）', () => {
    for (const busy of [false, true]) {
      const view = composerViewOf(SID, false, busy, VALID_TEXT);
      assert.equal(view.visible, false);
      assert.equal(view.sendable, false);
      assert.equal(view.reason, '');
    }
    for (const ready of [undefined, null, 0, 'true', 1]) {
      assert.equal(composerViewOf(SID, ready, false, VALID_TEXT).visible, false,
        '只有逐字 true 才算转录就绪');
    }
  });

  test('CC-24 只有逐字 true 才算忙（非法入参按不忙处理，但结果仍然自洽）', () => {
    for (const busy of [undefined, null, 0, 'true', 1]) {
      const view = composerViewOf(SID, true, busy, VALID_TEXT);
      assert.equal(view.visible, true);
      assert.equal(view.sendable, true, '非 true 的忙标记不拦发送');
      assert.equal(view.reason, '');
    }
  });

  test('CC-25 返回对象形状固定：恰好三个字段，类型是布尔/布尔/字符串', () => {
    for (const view of [
      composerViewOf(SID, true, false, VALID_TEXT),
      composerViewOf(SID, true, true, VALID_TEXT),
      composerViewOf(SID, false, false, ''),
      composerViewOf('session-abc', true, false, VALID_TEXT)
    ]) {
      assert.deepEqual(Object.keys(view), ['visible', 'sendable', 'reason']);
      assert.equal(typeof view.visible, 'boolean');
      assert.equal(typeof view.sendable, 'boolean');
      assert.equal(typeof view.reason, 'string');
    }
    assert.equal(composerViewOf(SID, true, false, VALID_TEXT).sendable,
      composerViewOf(SID, true, false, VALID_TEXT).sendable, '同一入参永远同一结果');
  });

  test('CC-26 任意垃圾输入都不抛（页面永远画得出来）', () => {
    const junk = [
      [undefined, undefined, undefined, undefined],
      [null, null, null, null],
      [42, 'yes', {}, []],
      [SID, true, false, {}],
      [SID, true, false, () => 'x']
    ];
    for (const args of junk) {
      assert.doesNotThrow(() => composerViewOf(...args), `不得抛：${JSON.stringify(args)}`);
      const view = composerViewOf(...args);
      assert.equal(typeof view.visible, 'boolean');
      assert.equal(typeof view.sendable, 'boolean');
      assert.equal(typeof view.reason, 'string');
    }
  });

  test('CC-27 输入区原因的句子与冻结文案是同一份（不是页面里另拼的）', () => {
    assert.equal(composerViewOf(SID, true, false, '').reason, COMPOSER_TEXT_EMPTY_REASON);
    assert.equal(composerViewOf(SID, true, false, 'a\u0000b').reason, COMPOSER_TEXT_NUL_REASON);
    assert.equal(composerViewOf(SID, true, false, '字'.repeat(PROMPT_MAX_TEXT + 1)).reason,
      COMPOSER_TEXT_TOO_LONG_REASON);
    assert.equal(composerViewOf(SID, true, true, VALID_TEXT).reason, COMPOSER_BUSY_REASON);
  });
});

describe('pendingFactLine：本机那一句事实', () => {
  test('CC-30 0 / 负数 / NaN / 无穷 / 非数字 ⇒ 空串（一行都不等时不画这一行）', () => {
    for (const count of [0, -0, -1, -1000, NaN, Infinity, -Infinity, undefined, null, '3', {}, []]) {
      assert.equal(pendingFactLine(count), '', `不得画出这一行：${String(count)}`);
    }
  });

  test('CC-31 正整数逐字：1 条 / 7 条', () => {
    assert.equal(pendingFactLine(1), factLine(1));
    assert.equal(pendingFactLine(7), factLine(7));
    assert.equal(pendingFactLine(1), '本机写在共享仓库里、还在等同步带过去的消息：1 条');
    assert.equal(pendingFactLine(7).includes('：7 条'), true);
  });

  test('CC-32 非整数按 Math.floor 取整（宁可少说一条，也不说一条不存在的）', () => {
    assert.equal(pendingFactLine(2.7), factLine(2));
    assert.equal(pendingFactLine(2.2), factLine(2));
    assert.equal(pendingFactLine(99.999), factLine(99));
    assert.equal(pendingFactLine(2.7).includes('3'), false, '不得四舍五入');
  });
});

describe('禁用词表：整片文案里没有送达 / 审批 / 生成中的承诺', () => {
  // b60 retarget（点名）：旧 CC-40 扫描集含已删除的 LOCAL_BUBBLE_CAPTION（冻结文案第十一句）；
  // 常量删除后扫描集恰好十句冻结文案，计数由标题与 CC-02 的长度钉共同守住，不静默缩水。
  test('CC-40 十句冻结文案 + 动态句子里一个禁用词都没有', () => {
    const banned = ['已送达', '发送成功', '送达', '审批', '同意', '等待电脑', '正在生成', '正在输入'];
    const sentences = [
      COMPOSER_PLACEHOLDER, COMPOSER_SEND_LABEL, COMPOSER_BUSY_REASON,
      COMPOSER_TEXT_EMPTY_REASON, COMPOSER_TEXT_TOO_LONG_REASON, COMPOSER_TEXT_NUL_REASON,
      COMPOSER_TEXT_UNKNOWN_REASON, COMPOSER_NOT_TAB_REASON, COMPOSER_WRITE_FAILED_REASON,
      // 评审 P3-2 那一句警告也必须过同一张表：它说的是「可能丢」，不是「已经送到」。
      COMPOSER_JOURNAL_WARN,
      textReasonOf('empty'), textReasonOf('too-long'), textReasonOf('nul'), textReasonOf('not-string'),
      sendFailureText('empty'), pendingFactLine(1), pendingFactLine(7)
    ];
    assert.equal(sentences.includes(COMPOSER_JOURNAL_WARN), true,
      '记录没写成那句警告必须在扫描集合里（漏一句就等于这张表对它没约束）');
    for (const sentence of sentences) {
      for (const word of banned) {
        assert.equal(sentence.includes(word), false, `文案里不得出现「${word}」：${sentence}`);
      }
    }
    assert.equal(banned.length, 8);
    assert.equal(banned.indexOf('已送达') >= 0, true, '禁用词表必须点名「已送达」');
  });

  test('CC-41 本机事实那句话不承诺电脑收到了（只说本机 + 等同步）', () => {
    const sentence = pendingFactLine(3);
    assert.equal(sentence.includes('本机写在共享仓库里'), true);
    assert.equal(sentence.includes('等同步带过去'), true);
    assert.equal(sentence.includes('电脑'), false, '一个字都不提电脑的判决');
    // b60 retarget（点名）：旧 CC-41 曾钉 LOCAL_BUBBLE_CAPTION 含「本机写下」且不含「送达」，
    // 守的是「小字只说本机」；小字渲染与常量已按设计删除，旧断言对象不存在。
    // 替换为缺席钉（更严）：任何导出字符串都不得是旧小字本体，旧常量名不得再导出。
    assert.equal(
      Object.values(composerModule).filter((value) => typeof value === 'string')
        .includes('本机写下，等同步带过去'),
      false,
      '任何导出字符串都不得是旧小字本体（删除常量不许靠改名续命）');
    assert.equal('LOCAL_BUBBLE_CAPTION' in composerModule, false,
      '旧小字常量名不得再导出（与 CC-01 同钉，分守不同语境）');
    assert.equal(sentence.includes('：3 条'), true, '数字是唯一变量');
  });
});

// ---------------------------------------------------------------- 输入框高度（b63a：组件源码形状）

const COMPOSER_SOURCE = readFileSync(
  new URL('../../entry/src/main/ets/components/ChatComposer.ets', import.meta.url),
  'utf8'
);

/** `TextArea({...})` 到 `onChange(` 之间的属性链（与 chatDemoAlign CDA-12 同一切法）。 */
function textAreaChain() {
  const start = COMPOSER_SOURCE.indexOf('TextArea({');
  assert.ok(start >= 0, '必须能找到 TextArea（锚点存在）');
  const end = COMPOSER_SOURCE.indexOf('onChange(', start);
  assert.ok(end > start, 'TextArea 属性链必须以 onChange 收尾（锚点存在）');
  return COMPOSER_SOURCE.slice(start, end);
}

describe('输入框自适应高度：minLines(2) / maxLines(6, SCROLL)、无固定高度（b63a；b64 S-lane）', () => {
  test('CC-60 TextArea 必须声明 minLines(2) 与 maxLines(6, { overflowMode: MaxLinesMode.SCROLL })（默认 2 行起、高到 6 行后框内滚动）', () => {
    const chain = textAreaChain();
    assert.match(chain, /\.minLines\(2\)/, '起始高度必须是 2 行（minLines(2)）');
    // b64 retarget（点名，S-lane）：旧断言 `\.maxLines\(6\)` 钉单参截断形态；S-lane 已改双参
    // SCROLL overload（API 20，`text_area.d.ts:898`），旧正则不再命中。替换为逐字双参形状。
    assert.match(chain, /\.maxLines\(6, \{ overflowMode: MaxLinesMode\.SCROLL \}\)/,
      '增长上限必须是 6 行且走双参 SCROLL overload（maxLines(6, { overflowMode: MaxLinesMode.SCROLL })）');
    assert.equal(/\.maxLines\(6\)/.test(chain), false,
      '单参 maxLines(6) 形态必须绝迹（截断显示已被 SCROLL overload 取代）');
  });

  test('CC-61 TextArea 不得再设固定高度（设了高度，SDK 的按内容自适应就不生效）', () => {
    const chain = textAreaChain();
    assert.equal(/\.height\(/.test(chain), false,
      'TextArea 属性链不得出现 .height(：固定高度会关掉按内容自适应（b63a 删除 .height(SPACING.xl * 4)）');
  });
});

describe('不读时钟 / 不写状态（纯函数自证）', () => {
  test('CC-50 同样的入参调两次得到同样结果（没有隐藏状态、没有时钟）', () => {
    const first = composerViewOf(SID, true, false, VALID_TEXT);
    const second = composerViewOf(SID, true, false, VALID_TEXT);
    assert.deepEqual(first, second);
    assert.notEqual(first, second, '每次返回新对象，调用方改写不会污染下一次');
    assert.equal(pendingFactLine(5), pendingFactLine(5));
    assert.equal(textReasonOf('nul'), textReasonOf('nul'));
  });
});
