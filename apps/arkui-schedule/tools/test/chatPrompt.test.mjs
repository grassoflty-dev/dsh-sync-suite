// mod-app-chat-prompt-model（b49）：平板「一条待投递消息」纯逻辑（`model/chatPrompt.ts`）的单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatPrompt.test.mjs
//
// 契约来源：`docs/CHAT-SEND-PATH.md` §2（文件形状 / 五键 / `tp-` 命名空间 / 解析比写入更严）
// 与 §6 第 2 条（本模块）。断言里的字节串逐字对应共享仓库里的文件内容，改字节就是改协议。
//
// 本文件同时钉住**上传白名单**（`model/syncUploadScope.ts` 的第三个窄例外）：它必须与
// `model/chatPrompt.ts` 的判据完全同口径，不按目录前缀放宽，别名 / 残留 / 大写一律不可上传。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（`chatPrompt.ts` → `./chatDeclaration`），
// 与 chatHideWriteScope.test.mjs 同一套解析钩子。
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
  PROMPT_DIR, PROMPT_ID_PREFIX, PROMPT_ID_RE, PROMPT_MAX_TEXT,
  buildPromptText, isChatPromptUploadPath, isPromptId, newPromptId,
  parsePrompt, parsePromptAt, promptPathOf, textProblem
} = await import('../.build/model/chatPrompt.js');

const {
  daysInStageSet, isUploadableTimelinePath, partitionDirtyPaths, stagePathsForCycle, timelineDayOfPath
} = await import('../.build/model/syncUploadScope.js');

// ---------------------------------------------------------------- 夹具

const SID = 'tab-0123456789abcdef';
const SID2 = 'tab-ffffffffffffffff';
const PID = 'tp-0123456789abcdef';
const PID2 = 'tp-ffffffffffffffff';
const CREATED_AT = 1796296628993;

/**
 * 一行合法消息的**逐字**字节：`docs/CHAT-SEND-PATH.md` §2 的那一行。
 * 键序 / 紧凑 / 结尾恰好一个 LF 都在这一条串里；改一个字就是改协议。
 */
const EXACT_TEXT =
  '{"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcdef",' +
  '"text":"把周报提纲补成三段","createdAt":1796296628993,"origin":"tablet"}\n';

/** 构造一条合法消息的各个字段（改一个字段即得到一条坏消息）。 */
function fields(overrides = {}) {
  return {
    id: PID,
    sessionId: SID,
    text: '把周报提纲补成三段',
    createdAt: CREATED_AT,
    origin: 'tablet',
    ...overrides
  };
}

/** 对象 → 一行文本（JSON.stringify 保留插入顺序；夹具故意与写入器同形）。 */
function textOf(overrides = {}, drop = []) {
  const source = fields(overrides);
  const out = {};
  for (const key of Object.keys(source)) {
    if (!drop.includes(key)) { out[key] = source[key]; }
  }
  return `${JSON.stringify(out)}\n`;
}

/** 合法构造入参。 */
function bytesOf(overrides = {}) {
  return { id: PID, sessionId: SID, text: '把周报提纲补成三段', createdAt: CREATED_AT, ...overrides };
}

const PROMPT = promptPathOf(SID, PID);

// ---------------------------------------------------------------- 常量 / 字节形状

describe('消息字节形状（键序 + 恰好一个 LF 是契约）', () => {
  test('P-01 契约字面量：解析 → 逐字重建，字节完全相同', () => {
    const doc = parsePrompt(EXACT_TEXT);
    assert.notEqual(doc, null, 'CHAT-SEND-PATH §2 的那一行必须可解析');
    assert.equal(doc.id, PID);
    assert.equal(doc.sessionId, SID);
    assert.equal(doc.text, '把周报提纲补成三段');
    assert.equal(doc.createdAt, CREATED_AT);
    assert.equal(doc.origin, 'tablet');
    const rebuilt = buildPromptText({
      id: doc.id, sessionId: doc.sessionId, text: doc.text, createdAt: doc.createdAt
    });
    assert.equal(rebuilt, EXACT_TEXT, '重建必须与契约逐字节相同');
  });

  test('P-02 键序 / 紧凑 / 单个 LF：三个常量与一条串同时成立', () => {
    const text = buildPromptText(bytesOf());
    assert.equal(text, EXACT_TEXT);
    assert.deepEqual(Object.keys(JSON.parse(text)), ['id', 'sessionId', 'text', 'createdAt', 'origin'],
      '键序由对象字面量固定，不是 JSON.stringify 的偶然行为');
    assert.equal(JSON.stringify(JSON.parse(text)), EXACT_TEXT.slice(0, -1), '紧凑 JSON：没有多余空格');
    assert.equal(text.endsWith('\n'), true, '必须以 LF 结尾');
    assert.equal(text.endsWith('\n\n'), false, '只能有一个结尾 LF');
    assert.equal(text.split('\n').length, 2, '正文之外只有一个 LF（正文里的换行必须转义）');
    assert.equal(PROMPT_DIR, 'chat-prompts');
    assert.equal(PROMPT_ID_PREFIX, 'tp-');
    assert.equal(PROMPT_MAX_TEXT, 4000);
    assert.equal(PROMPT_ID_RE.source, '^tp-[0-9a-f]{16}$', 'id 正则的形状是契约的一部分');
    assert.equal(PROMPT_ID_RE.test(PID), true);
  });

  test('P-03 第二个 id / 会话：只换字节，形状不变', () => {
    const text = buildPromptText(bytesOf({ id: PID2, sessionId: SID2 }));
    assert.equal(text.indexOf(`"id":"${PID2}"`), 1);
    assert.equal(text.indexOf(`"sessionId":"${SID2}"`) > 0, true);
    assert.equal(parsePrompt(text).id, PID2);
    assert.equal(parsePrompt(text).sessionId, SID2);
  });

  test('P-04 转义完全交给 JSON.stringify：引号 / 反斜杠 / 换行 / 非 ASCII 逐字节可回读', () => {
    const raw = '他说："三行"\n第二行以\\结尾\n第三行';
    const text = buildPromptText(bytesOf({ text: raw }));
    assert.notEqual(text, '', '合法正文必须可写');
    // 原始字符不得直接出现在那一行里（否则 JSON 会被拆行 / 提前闭合）。
    assert.equal(text.split('\n').length, 2, '正文里的换行必须被转义成 \\n，不得拆行');
    assert.equal(text.includes('\\"三行\\"'), true, '双引号必须转义');
    assert.equal(text.includes('\\\\结尾'), true, '反斜杠必须转义');
    assert.equal(text.includes('\\n第二行'), true, '换行必须转义');
    assert.equal(text.includes('把周报提纲'), false, '这是另一条正文，不得出现');
    // 回读逐字相同：转义是可逆的，不是有损改写。
    assert.equal(parsePrompt(text).text, raw);
    // 非 ASCII 按 UTF-8 原样保留，不被写成 `\uXXXX`。
    const cjk = buildPromptText(bytesOf({ text: '把周报提纲补成三段' }));
    assert.equal(cjk.includes('\\u'), false, 'CJK 不得被转义成 \\u 序列');
    assert.equal(Buffer.from(cjk, 'utf8').equals(Buffer.from(EXACT_TEXT, 'utf8')), true,
      '非 ASCII 必须逐字节保留');
  });

  test('P-05 写入侧不 trim（逐字投递）：trim 只用于空 / 超长两条判据', () => {
    const spaced = '  把周报提纲补成三段  ';
    const text = buildPromptText(bytesOf({ text: spaced }));
    assert.equal(text.includes(`"text":"${spaced}"`), true, '正文原样写入，不替用户削掉空格');
    assert.equal(parsePrompt(text).text, spaced, '读侧也不 trim，回读逐字相同');
  });

  test('P-06 buildPromptText 任一输入不合法 ⇒ 空串（绝不写半条消息）', () => {
    assert.equal(buildPromptText(bytesOf({ id: '' })), '', '空 id');
    assert.equal(buildPromptText(bytesOf({ id: 'tp-0123456789ABCDEF' })), '', '大写十六进制');
    assert.equal(buildPromptText(bytesOf({ id: 'tp-0123456789abcde' })), '', '15 位');
    assert.equal(buildPromptText(bytesOf({ id: 'tp-0123456789abcdef0' })), '', '17 位');
    assert.equal(buildPromptText(bytesOf({ id: 'cr-0123456789abcdef' })), '', '别的命名空间');
    assert.equal(buildPromptText(bytesOf({ id: '../tp-0123456789abcdef' })), '', '目录穿越式 id');
    assert.equal(buildPromptText(bytesOf({ id: 42 })), '', '非字符串 id');
    assert.equal(buildPromptText(bytesOf({ sessionId: 'session-abc' })), '', '工作会话 id');
    assert.equal(buildPromptText(bytesOf({ sessionId: 'tab-0123456789ABCDEF' })), '', '会话大写十六进制');
    assert.equal(buildPromptText(bytesOf({ sessionId: '' })), '', '空会话 id');
    assert.equal(buildPromptText(bytesOf({ text: '' })), '', '空正文');
    assert.equal(buildPromptText(bytesOf({ text: '   ' })), '', '空白正文');
    assert.equal(buildPromptText(bytesOf({ text: '字'.repeat(4001) })), '', '4001 字超长');
    assert.equal(buildPromptText(bytesOf({ text: 'a\u0000b' })), '', 'NUL');
    assert.equal(buildPromptText(bytesOf({ createdAt: 0 })), '', 'createdAt 0');
    assert.equal(buildPromptText(bytesOf({ createdAt: -1 })), '', 'createdAt 负数');
    assert.equal(buildPromptText(bytesOf({ createdAt: 1.5 })), '', 'createdAt 非整数');
    assert.equal(buildPromptText(bytesOf({ createdAt: undefined })), '', 'createdAt 缺失');
    assert.equal(buildPromptText(null), '', '整体不是对象');
    // 对照：4000 字是上限内，必须可写。
    assert.notEqual(buildPromptText(bytesOf({ text: '字'.repeat(4000) })), '');
  });
});

// ---------------------------------------------------------------- textProblem

describe('textProblem：只有四个原因键，没有一句用户可见文案', () => {
  test('P-10 类型 → not-string（不抛）', () => {
    for (const value of [undefined, null, 42, true, {}, [], () => 'x']) {
      assert.equal(textProblem(value), 'not-string', `非字符串必须报 not-string：${String(value)}`);
    }
  });

  test('P-11 空 / 纯空白 → empty（trim 后判定）', () => {
    for (const value of ['', '   ', '\n\t\r ', '\u3000']) {
      assert.equal(textProblem(value), 'empty', `空正文必须报 empty：${JSON.stringify(value)}`);
    }
    assert.equal(textProblem('  把周报提纲补成三段  '), '', '两侧空白不算空');
  });

  test('P-12 超长 → too-long（长度按 trim 后计）', () => {
    assert.equal(textProblem('字'.repeat(4000)), '', '4000 是上限内');
    assert.equal(textProblem('字'.repeat(4001)), 'too-long');
    assert.equal(textProblem(`  ${'字'.repeat(4000)}  `), '', '两侧空白不计入长度');
    assert.equal(textProblem(`  ${'字'.repeat(4001)}  `), 'too-long');
  });

  test('P-13 任意位置含 NUL → nul（先于空判定）', () => {
    assert.equal(textProblem('a\u0000b'), 'nul');
    assert.equal(textProblem('\u0000'), 'nul');
    assert.equal(textProblem('  \u0000  '), 'nul', '含 NUL 的空白串仍是 NUL');
  });
});

// ---------------------------------------------------------------- 读侧 fail-closed

describe('parsePrompt：逐条规则 fail-closed（绝不抛）', () => {
  test('P-20 坏文本：非 JSON / 非对象 / 空串 / undefined 全部 null', () => {
    for (const text of ['', '   ', '\n', 'not json', '{', 'null', '[]', '42', '"str"', 'true', '{}']) {
      assert.equal(parsePrompt(text), null, `不得接受：${JSON.stringify(text)}`);
    }
    assert.equal(parsePrompt(undefined), null);
    assert.equal(parsePrompt(null), null);
    assert.equal(parsePrompt(42), null);
    assert.doesNotThrow(() => parsePrompt('['.repeat(200)));
  });

  test('P-21 缺任意一个键 ⇒ null（缺字段不靠默认值猜）', () => {
    for (const key of ['id', 'sessionId', 'text', 'createdAt', 'origin']) {
      assert.equal(parsePrompt(textOf({}, [key])), null, `缺 ${key} 必须拒`);
    }
  });

  test('P-22 多一个键 ⇒ null（额外键是把数据偷带进共享明文仓库的通道）', () => {
    for (const extra of ['preset', 'cwd', 'deviceId', 'workspace', 'path', 'kind', 'ack', 'sha256']) {
      const bad = JSON.parse(textOf());
      bad[extra] = 'x';
      assert.equal(parsePrompt(`${JSON.stringify(bad)}\n`), null, `额外键 ${extra} 必须拒`);
    }
    // 对照：合法值 + 一个额外空串键仍是坏消息（拒绝只看键集合，不看值是否无害）。
    const bad = JSON.parse(textOf());
    bad.extra = '';
    assert.equal(parsePrompt(`${JSON.stringify(bad)}\n`), null);
  });

  test('P-23 重复键 ⇒ null（同值也拒：两个读者可能读出两个事实）', () => {
    const dupDifferent =
      `{"id":"${PID}","sessionId":"${SID}","text":"a","text":"b","createdAt":${CREATED_AT},"origin":"tablet"}\n`;
    assert.equal(parsePrompt(dupDifferent), null, '重复 text 且值不同必须拒');
    const dupSame =
      `{"id":"${PID}","sessionId":"${SID}","text":"a","text":"a","createdAt":${CREATED_AT},"origin":"tablet"}\n`;
    assert.equal(parsePrompt(dupSame), null, '重复 text 且值相同也必须拒（写法本身就不规范）');
    const dupId =
      `{"id":"${PID}","id":"${PID2}","sessionId":"${SID}","text":"a","createdAt":${CREATED_AT},"origin":"tablet"}\n`;
    assert.equal(parsePrompt(dupId), null, '重复 id 必须拒');
    const dupCreatedAt =
      `{"id":"${PID}","sessionId":"${SID}","text":"a","createdAt":${CREATED_AT},"createdAt":1,"origin":"tablet"}\n`;
    assert.equal(parsePrompt(dupCreatedAt), null, '重复 createdAt 必须拒');
  });

  test('P-24 id 命名空间是安全边界：只认 tp- + 16 位小写十六进制', () => {
    for (const id of [
      'session-abc', 'tp-0123456789ABCDEF', 'tp-0123456789abcde', 'tp-0123456789abcdef0',
      'TP-0123456789abcdef', 'tp_0123456789abcdef', '../tp-0123456789abcdef',
      'tp-0123456789abcdef/x', 'tp-../x', '', 'tp-', 'tp-0123456789abcdeg',
      'tab-0123456789abcdef'
    ]) {
      assert.equal(parsePrompt(textOf({ id })), null, `不得接受 id：${JSON.stringify(id)}`);
    }
    assert.notEqual(parsePrompt(textOf({ id: PID2 })), null);
  });

  test('P-25 sessionId 只认 tab- 命名空间（v1 不接受电脑上人建的会话）', () => {
    for (const sessionId of [
      'session-abc', 'cr-0123456789abcdef', 'tab-0123456789ABCDEF', 'tab-0123456789abcde',
      'tab-0123456789abcdef0', 'TAB-0123456789abcdef', 'tp-0123456789abcdef', '', 'tab-',
      'tab-0123456789abcdef/x', '../tab-0123456789abcdef'
    ]) {
      assert.equal(parsePrompt(textOf({ sessionId })), null,
        `不得接受 sessionId：${JSON.stringify(sessionId)}`);
    }
    assert.notEqual(parsePrompt(textOf({ sessionId: SID2 })), null);
  });

  test('P-26 createdAt：整数毫秒且 > 0（0 / 负 / 小数 / 字符串全拒）', () => {
    for (const createdAt of [-1, 0, 1.5, '1796296628993', '1', null, true, '', false]) {
      assert.equal(parsePrompt(textOf({ createdAt })), null,
        `不得接受 createdAt：${JSON.stringify(createdAt)}`);
    }
    assert.notEqual(parsePrompt(textOf({ createdAt: 1 })), null, '1 是合法时刻（最小值）');
    assert.notEqual(parsePrompt(textOf({ createdAt: CREATED_AT })), null);
  });

  test('P-27 origin 是字面量 tablet（pc / desktop / 大小写全拒）', () => {
    for (const origin of ['pc', 'desktop', 'tablet ', 'Tablet', 'TABLET', '', null, 0]) {
      assert.equal(parsePrompt(textOf({ origin })), null, `不得接受 origin：${JSON.stringify(origin)}`);
    }
    assert.notEqual(parsePrompt(textOf({ origin: 'tablet' })), null);
  });

  test('P-28 正文规则与 textProblem 完全同口径', () => {
    assert.equal(parsePrompt(textOf({ text: '' })), null, '空正文');
    assert.equal(parsePrompt(textOf({ text: '   ' })), null, '空白正文');
    assert.equal(parsePrompt(textOf({ text: '字'.repeat(4001) })), null, '4001 字');
    assert.equal(parsePrompt(textOf({ text: 'a\u0000b' })), null, 'NUL');
    assert.equal(parsePrompt(textOf({ text: 42 })), null, '非字符串');
    assert.equal(parsePrompt(textOf({ text: null })), null);
    assert.notEqual(parsePrompt(textOf({ text: '字'.repeat(4000) })), null, '4000 字是上限内');
    assert.notEqual(parsePrompt(textOf({ text: '多行\n正文' })), null, '换行是合法正文');
  });

  test('P-29 body 必须自证规范：尾随垃圾 / 多一个 LF / 前导空白 / 多余空格全拒', () => {
    assert.equal(parsePrompt(`${EXACT_TEXT.slice(0, -1)}x\n`), null, 'JSON 之后的尾随垃圾');
    assert.equal(parsePrompt(`${EXACT_TEXT}\n`), null, '两个结尾 LF');
    assert.equal(parsePrompt(` ${EXACT_TEXT}`), null, '前导空白');
    assert.equal(parsePrompt(EXACT_TEXT.slice(0, -1)), null, '缺结尾 LF（读侧不替写入侧补）');
    const spacedBody = EXACT_TEXT.replace('{"id"', '{ "id"');
    assert.equal(parsePrompt(spacedBody), null, '多一个空格就不是写入器产出的字节');
    assert.equal(parsePrompt(EXACT_TEXT.replace('"origin":"tablet"', '"origin" :"tablet"')), null);
  });

  test('P-30 键顺序改变不算错（键集合相等 + 规范序列化即可）', () => {
    const reordered =
      `{"origin":"tablet","createdAt":${CREATED_AT},"text":"把周报提纲补成三段",` +
      `"sessionId":"${SID}","id":"${PID}"}\n`;
    const doc = parsePrompt(reordered);
    assert.notEqual(doc, null, '同集合不同顺序必须接受');
    assert.equal(doc.id, PID);
    assert.equal(doc.text, '把周报提纲补成三段');
  });
});

// ---------------------------------------------------------------- 名字与内容一致

describe('parsePromptAt：文件名与内容不匹配是拒绝，不是修复', () => {
  test('P-35 路径自洽时正常返回；别名 / 不匹配 / 空路径全部 null', () => {
    assert.notEqual(parsePromptAt(PROMPT, EXACT_TEXT), null);
    assert.notEqual(parsePromptAt(promptPathOf(SID2, PID2), textOf({ id: PID2, sessionId: SID2 })), null);
    // 名字与内容不一致的四种形态。
    assert.equal(parsePromptAt(promptPathOf(SID, PID2), EXACT_TEXT), null, '文件名里的 id 与内容不同');
    assert.equal(parsePromptAt(promptPathOf(SID2, PID), EXACT_TEXT), null, '文件名里的会话与内容不同');
    assert.equal(parsePromptAt(`chat-prompts//${SID}/${PID}.json`, EXACT_TEXT), null, '空段别名');
    assert.equal(parsePromptAt(`${PROMPT}.bak`, EXACT_TEXT), null, '残留后缀');
    assert.equal(parsePromptAt('', EXACT_TEXT), null);
    assert.equal(parsePromptAt(undefined, EXACT_TEXT), null);
    // 内容本身坏时，路径再对也 null。
    assert.equal(parsePromptAt(PROMPT, textOf({ origin: 'pc' })), null);
  });
});

// ---------------------------------------------------------------- id 铸造 / 路径

describe('id 铸造与路径', () => {
  test('P-40 newPromptId / isPromptId：只接受 16 位小写十六进制', () => {
    assert.equal(newPromptId('0123456789abcdef'), PID);
    assert.equal(newPromptId('ffffffffffffffff'), PID2);
    assert.equal(newPromptId('0123456789ABCDEF'), '', '大写不放宽');
    assert.equal(newPromptId('0123456789abcde'), '', '15 位');
    assert.equal(newPromptId('0123456789abcdef0'), '', '17 位');
    assert.equal(newPromptId('0123456789abcdeg'), '', '非十六进制');
    assert.equal(newPromptId(' 0123456789abcdef'), '', '前导空白');
    assert.equal(newPromptId(''), '');
    assert.equal(newPromptId(null), '');
    assert.equal(newPromptId(42), '');
    assert.equal(isPromptId(PID), true);
    assert.equal(isPromptId(PID2), true);
    assert.equal(isPromptId('tp-0123456789ABCDEF'), false);
    assert.equal(isPromptId('tab-0123456789abcdef'), false);
    assert.equal(isPromptId(undefined), false);
    assert.equal(isPromptId(`${PID}\n`), false, '尾随换行不是 id 的一部分');
  });

  test('P-41 promptPathOf：三个分量都必须已校验，否则空串（绝不拼坏路径）', () => {
    assert.equal(promptPathOf(SID, PID), `chat-prompts/${SID}/${PID}.json`);
    assert.equal(promptPathOf(SID2, PID2), `chat-prompts/${SID2}/${PID2}.json`);
    assert.equal(promptPathOf('', PID), '');
    assert.equal(promptPathOf(SID, ''), '');
    assert.equal(promptPathOf('session-abc', PID), '', '非 tab- 会话');
    assert.equal(promptPathOf(SID, 'tab-0123456789abcdef'), '', '会话 id 当消息 id');
    assert.equal(promptPathOf('../tab-0123456789abcdef', PID), '', '穿越');
    assert.equal(promptPathOf(`${SID}/x`, PID), '', '多段会话');
    assert.equal(promptPathOf(undefined, PID), '');
    assert.equal(promptPathOf(SID, undefined), '');
  });
});

// ---------------------------------------------------------------- 上传白名单（模型谓词）

describe('isChatPromptUploadPath：恰好三段 + 整条字面量', () => {
  test('P-45 接受表：只接受 chat-prompts/<tab-id>/<tp-id>.json 这一个形状', () => {
    assert.equal(isChatPromptUploadPath(`chat-prompts/${SID}/${PID}.json`), true);
    assert.equal(isChatPromptUploadPath(`chat-prompts/${SID2}/${PID2}.json`), true);
    // 接受当且仅当等于 promptPathOf 的结果，没有任何第三种写法能过。
    assert.equal(isChatPromptUploadPath(PROMPT), true);
    assert.equal(isChatPromptUploadPath(promptPathOf(SID2, PID2)), true);
  });

  test('P-46 拒绝表：别名 / 残留 / 大写 / 穿越 / 槽位互换 / 多段，一条都不放宽', () => {
    const reject = [
      'chat-prompts/',                                            // 1 裸目录（带尾斜杠）
      'chat-prompts',                                             // 2 裸目录
      `chat-prompts/${SID}/`,                                     // 3 裸会话目录
      `chat-prompts//${SID}/${PID}.json`,                         // 4 空段别名（归一化后才会变合法）
      `chat-prompts/${SID}/${PID}.json.tmp-1`,                    // 5 原子替换残留
      `chat-prompts/${SID}/${PID}.json.bak`,                      // 6 备份残留
      `chat-prompts/${SID}/${PID}.json/`,                         // 7 当成目录
      `chat-prompts/${SID}/${PID}/x.json`,                        // 8 多一段
      `chat-prompts/${SID}/x/${PID}.json`,                        // 9 多一段（中间）
      `chat-prompts/TAB-0123456789ABCDEF/${PID}.json`,            // 10 大写前缀
      `chat-prompts/${SID.toUpperCase()}/${PID}.json`,            // 11 会话大写十六进制
      `chat-prompts/${SID}/TP-0123456789ABCDEF.json`,             // 12 消息大写前缀
      `chat-prompts/${SID}/${PID.toUpperCase()}.json`,            // 13 消息大写十六进制
      `chat-prompts/${SID}/tp-0123456789abcde.json`,              // 14 15 位
      `chat-prompts/${SID}/tp-0123456789abcdef0.json`,            // 15 17 位
      `chat-prompts/${PID}/${PID}.json`,                          // 16 会话槽位放 tp-
      `chat-prompts/${SID}/${SID}.json`,                          // 17 消息槽位放 tab-
      `chat-prompts/../${SID}/${PID}.json`,                       // 18 目录穿越
      `/chat-prompts/${SID}/${PID}.json`,                         // 19 绝对路径
      `C:\\repo\\chat-prompts\\${SID}\\${PID}.json`,              // 20 盘符 + 反斜杠
      `chat-prompts\\${SID}\\${PID}.json`,                        // 21 反斜杠
      `chat-prompts-evil/${SID}/${PID}.json`,                     // 22 前缀放宽的近似目录
      `x/chat-prompts/${SID}/${PID}.json`,                        // 23 不是仓库根相对路径
      `chat-declarations/${SID}.json`,                            // 24 另一个窄例外，不冒充
      'chats/index.jsonl'                                        // 25 隐藏行的窄例外，不冒充
    ];
    for (const path of reject) {
      assert.equal(isChatPromptUploadPath(path), false, `不得接受：${path}`);
    }
    assert.equal(isChatPromptUploadPath(''), false);
    assert.equal(isChatPromptUploadPath(undefined), false);
    assert.equal(isChatPromptUploadPath(null), false);
    assert.equal(isChatPromptUploadPath(42), false);
  });
});

// ---------------------------------------------------------------- 上传白名单（集成）

describe('上传范围集成：第三个窄例外与既有两个例外互不冒充', () => {
  test('P-50 isUploadableTimelinePath：消息文件可上传，人可读的越界仍拒', () => {
    assert.equal(PROMPT, `chat-prompts/${SID}/${PID}.json`);
    assert.equal(isUploadableTimelinePath(PROMPT), true);
    assert.equal(isUploadableTimelinePath(promptPathOf(SID2, PID2)), true);
    for (const path of [
      'chat-prompts/', 'chat-prompts', `chat-prompts/${SID}/`,
      `chat-prompts//${SID}/${PID}.json`, `chat-prompts/${SID}/${PID}.json.tmp-1-2`,
      `chat-prompts/${SID}/${PID}.json.bak`, `chat-prompts/${SID}/${PID}/x.json`,
      `chat-prompts/${SID}/tp-0123456789ABCDEF.json`, `chat-prompts/${SID}/${SID}.json`,
      'chat-prompts-evil/x.json', 'chat-declarations/', 'chat-requests/x.json', 'devices/x',
      'README.md'
    ]) {
      assert.equal(isUploadableTimelinePath(path), false, `不得接受：${path}`);
    }
    // 既有两个例外的行为一字未变（回归）。
    assert.equal(isUploadableTimelinePath('chats/index.jsonl'), true);
    assert.equal(isUploadableTimelinePath(`chat-declarations/${SID}.json`), true);
    assert.equal(isUploadableTimelinePath('chats//index.jsonl'), false);
    assert.equal(isUploadableTimelinePath('timeline/schema.json'), true);
    assert.equal(isUploadableTimelinePath('timeline/2026-12-06/records.json'), true);
    assert.equal(isUploadableTimelinePath('timeline/2026-12-06/records.json.tmp-1-2'), false);
    assert.equal(timelineDayOfPath(PROMPT), null, '消息文件不属于任何日');
    assert.equal(daysInStageSet([PROMPT]), 0, '不改变 [v2] sync <n> days 的日数');
  });

  test('P-51 partitionDirtyPaths：消息文件进 uploadable，残留进 notUploadable，别名不占去重键', () => {
    const alias = `chat-prompts//${SID}/${PID}.json`;
    const leftover = `${PROMPT}.bak`;
    const split = partitionDirtyPaths([PROMPT, leftover, alias, 'timeline/2026-12-06/records.json']);
    assert.deepEqual(split.uploadable, [PROMPT, 'timeline/2026-12-06/records.json']);
    assert.deepEqual(split.notUploadable, [leftover]);
    // 别名先到也不压制精确字面量（与 chats/index.jsonl / 声明文件同一套去重口径）。
    const aliasFirst = partitionDirtyPaths([alias, PROMPT]);
    assert.deepEqual(aliasFirst.uploadable, [PROMPT]);
    assert.deepEqual(aliasFirst.notUploadable, []);
    const literalFirst = partitionDirtyPaths([PROMPT, alias]);
    assert.deepEqual(literalFirst.uploadable, [PROMPT]);
    assert.deepEqual(literalFirst.notUploadable, []);
    // 没有真字面量时，别名仍如实计入 notUploadable，且自身之间照旧去重。
    const onlyAlias = partitionDirtyPaths([alias, alias]);
    assert.deepEqual(onlyAlias.uploadable, []);
    assert.deepEqual(onlyAlias.notUploadable, [alias]);
  });

  test('P-52 stagePathsForCycle：消息文件总是随周期走（与 days 无关），别名与残留不进集合', () => {
    const alias = `chat-prompts//${SID}/${PID}.json`;
    assert.deepEqual(stagePathsForCycle([], [PROMPT, `${PROMPT}.bak`], []), [PROMPT],
      '消息文件不因 days 为空而被漏提交');
    assert.deepEqual(stagePathsForCycle([], [alias, PROMPT], []), [PROMPT], '归一化别名不算消息文件');
    assert.deepEqual(stagePathsForCycle([alias], undefined, []), [],
      'changedPaths 也必须过原始字面量守卫');
    assert.deepEqual(stagePathsForCycle([PROMPT], undefined, []), [PROMPT]);
    assert.deepEqual(
      stagePathsForCycle([], [PROMPT, `chat-declarations/${SID}.json`, 'chats/index.jsonl'], []),
      [PROMPT, `chat-declarations/${SID}.json`, 'chats/index.jsonl'],
      '三个窄例外在同一条通道上，顺序按输入'
    );
  });
});
