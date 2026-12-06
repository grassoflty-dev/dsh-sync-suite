// mod-chat-declaration：声明文件纯逻辑（`model/chatDeclaration.ts`）的单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatDeclaration.test.mjs
//
// 契约来源：`docs/CHAT-DECLARATION.md` §3 + b40 DESIGN §1（键序 / 一行 + LF / 两值 kind /
// `tab-` 命名空间 / 解析 fail-closed 且比写入更严：多一个键也拒）。
// 断言里的字节串逐字对应共享仓库里的文件内容，改字节就是改契约。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';

import {
  CHAT_DECLARATIONS_DIR,
  DECLARATION_ID_PATTERN,
  DECLARED_DETAIL,
  DECLARED_KIND_CHAT,
  DECLARED_KIND_DOTS,
  buildDeclarationText,
  declarationPathOf,
  isChatDeclarationUploadPath,
  isChatSessionId,
  newChatSessionId,
  parseDeclaration,
  titleProblem
} from '../.build/model/chatDeclaration.js';

// ---------------------------------------------------------------- 夹具

const ID = 'tab-0123456789abcdef';
const ID2 = 'tab-ffffffffffffffff';
const CREATED_AT = 1796296628993;

/** 一行合法声明的**逐字**字节（键序 / 紧凑 / 结尾 LF 都在这一条串里）。 */
const EXACT_TEXT =
  '{"id":"tab-0123456789abcdef","title":"标题","kind":"chat","createdAt":1796296628993,' +
  '"origin":"tablet","messageCount":0,"sha256":""}\n';

/** 构造一条合法声明的各个字段（改一个字段即得到一条坏声明）。 */
function fields(overrides = {}) {
  return {
    id: ID,
    title: '标题',
    kind: 'chat',
    createdAt: CREATED_AT,
    origin: 'tablet',
    messageCount: 0,
    sha256: '',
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

// ---------------------------------------------------------------- 字节形状

describe('声明字节形状（键序 + LF 是契约）', () => {
  test('DCL-01 buildDeclarationText 产出逐字节固定的那一行', () => {
    const text = buildDeclarationText(ID, '标题', DECLARED_KIND_CHAT, CREATED_AT);
    assert.equal(text, EXACT_TEXT, '字节形状必须与契约逐字相同');
    assert.equal(text.endsWith('\n'), true, '必须以 LF 结尾');
    assert.equal(text.trim().includes('\n'), false, '只能有一行');
    assert.equal(JSON.stringify(JSON.parse(text)), text.trim(), '紧凑 JSON：没有多余空格');
    // 键序由对象字面量固定，不是 JSON.stringify 的偶然行为。
    const keys = Object.keys(JSON.parse(text));
    assert.deepEqual(keys, ['id', 'title', 'kind', 'createdAt', 'origin', 'messageCount', 'sha256']);
    assert.deepEqual(
      text,
      '{"id":"' + ID + '","title":"标题","kind":"chat","createdAt":1796296628993,' +
        '"origin":"tablet","messageCount":0,"sha256":""}\n'
    );
  });

  test('DCL-02 kind=dots 只换 kind，其余字节不变', () => {
    const text = buildDeclarationText(ID, '标题', DECLARED_KIND_DOTS, CREATED_AT);
    assert.equal(
      text,
      '{"id":"' + ID + '","title":"标题","kind":"dots","createdAt":1796296628993,' +
        '"origin":"tablet","messageCount":0,"sha256":""}\n'
    );
    assert.equal(DECLARED_KIND_CHAT, 'chat');
    assert.equal(DECLARED_KIND_DOTS, 'dots');
    assert.equal(CHAT_DECLARATIONS_DIR, 'chat-declarations');
  });

  test('DCL-03 标题在写入侧单行化 + trim（换行去掉而不是换成空格）', () => {
    assert.equal(buildDeclarationText(ID, '  标题  ', 'chat', CREATED_AT).includes('"title":"标题"'), true);
    assert.equal(buildDeclarationText(ID, '标\n题', 'chat', CREATED_AT).includes('"title":"标题"'), true);
    assert.equal(buildDeclarationText(ID, '标\r题', 'chat', CREATED_AT).includes('"title":"标题"'), true);
    const eighty = '字'.repeat(80);
    const text = buildDeclarationText(ID, eighty, 'chat', CREATED_AT);
    assert.notEqual(text, '', '80 字是上限、必须可写');
    assert.equal(parseDeclaration(text).title.length, 80);
  });

  test('DCL-04 buildDeclarationText 任一输入不合法 ⇒ 空串（绝不写半条声明）', () => {
    assert.equal(buildDeclarationText('', '标题', 'chat', CREATED_AT), '', '空 id');
    assert.equal(buildDeclarationText('tab-0123456789ABCDEF', '标题', 'chat', CREATED_AT), '', '大写十六进制');
    assert.equal(buildDeclarationText('tab-0123456789abcde', '标题', 'chat', CREATED_AT), '', '15 位');
    assert.equal(buildDeclarationText('tab-0123456789abcdef0', '标题', 'chat', CREATED_AT), '', '17 位');
    assert.equal(buildDeclarationText('cr-0123456789abcdef', '标题', 'chat', CREATED_AT), '', '别的命名空间');
    assert.equal(buildDeclarationText('session-abc', '标题', 'chat', CREATED_AT), '', '工作会话 id');
    assert.equal(buildDeclarationText('../tab-0123456789abcdef', '标题', 'chat', CREATED_AT), '', '目录穿越');
    assert.equal(buildDeclarationText(ID, '', 'chat', CREATED_AT), '', '空标题');
    assert.equal(buildDeclarationText(ID, '   ', 'chat', CREATED_AT), '', '空白标题');
    assert.equal(buildDeclarationText(ID, '字'.repeat(81), 'chat', CREATED_AT), '', '81 字超长');
    assert.equal(buildDeclarationText(ID, '标题', 'Chat', CREATED_AT), '', 'kind 大小写不放宽');
    assert.equal(buildDeclarationText(ID, '标题', 'standard', CREATED_AT), '', 'kind 未知值');
    assert.equal(buildDeclarationText(ID, '标题', '', CREATED_AT), '', 'kind 空串');
    assert.equal(buildDeclarationText(ID, '标题', 'chat', -1), '', 'createdAt 负数');
    assert.equal(buildDeclarationText(ID, '标题', 'chat', 1.5), '', 'createdAt 非整数');
    assert.equal(buildDeclarationText(ID, '标题', 'chat', Number.NaN), '', 'createdAt NaN');
    assert.equal(buildDeclarationText(ID, '标题', 'chat', Number.POSITIVE_INFINITY), '', 'createdAt 无穷');
  });

  test('DCL-05 titleProblem 只有 b35 那两句，且以 trim 后的长度判定', () => {
    assert.equal(titleProblem(''), '请先填写会话标题');
    assert.equal(titleProblem('   '), '请先填写会话标题');
    assert.equal(titleProblem('\n\t'), '请先填写会话标题');
    assert.equal(titleProblem('  标题  '), '');
    assert.equal(titleProblem('字'.repeat(80)), '');
    assert.equal(titleProblem('字'.repeat(81)), '标题最多 80 个字');
    assert.equal(titleProblem('  字'.repeat(41)), '标题最多 80 个字');
    assert.equal(titleProblem(undefined), '请先填写会话标题', '非字符串按空标题处理，不抛');
  });
});

// ---------------------------------------------------------------- 读侧 fail-closed

describe('parseDeclaration：逐条规则 fail-closed（绝不抛）', () => {
  test('DCL-10 合法声明往返：七个字段逐字读出', () => {
    const doc = parseDeclaration(EXACT_TEXT);
    assert.notEqual(doc, null);
    assert.equal(doc.id, ID);
    assert.equal(doc.title, '标题');
    assert.equal(doc.kind, 'chat');
    assert.equal(doc.createdAt, CREATED_AT);
    assert.equal(doc.origin, 'tablet');
    assert.equal(doc.messageCount, 0);
    assert.equal(doc.sha256, '');
    const dots = parseDeclaration(textOf({ kind: 'dots' }));
    assert.equal(dots.kind, 'dots');
  });

  test('DCL-11 坏文本：非 JSON / 非对象 / 空串 / undefined 全部 null', () => {
    for (const text of ['', '   ', 'not json', '{', 'null', '[]', '42', '"str"', 'true']) {
      assert.equal(parseDeclaration(text), null, `不得接受：${JSON.stringify(text)}`);
    }
    assert.equal(parseDeclaration(undefined), null);
    assert.equal(parseDeclaration(null), null);
  });

  test('DCL-12 缺任意一个键 ⇒ null（缺字段不靠默认值猜）', () => {
    const keys = ['id', 'title', 'kind', 'createdAt', 'origin', 'messageCount', 'sha256'];
    for (const key of keys) {
      assert.equal(parseDeclaration(textOf({}, [key])), null, `缺 ${key} 必须拒`);
    }
  });

  test('DCL-13 多一个键 ⇒ null（额外键是把数据偷带进共享仓库的通道）', () => {
    for (const extra of ['preset', 'cwd', 'deviceId', 'workspace', 'sessionId', 'path', 'kind2']) {
      const bad = JSON.parse(textOf());
      bad[extra] = 'x';
      assert.equal(parseDeclaration(JSON.stringify(bad)), null, `额外键 ${extra} 必须拒`);
    }
    // 对照：合法值 + 一个额外键仍是坏声明（拒绝只看键集合，不看值是否无害）。
    const bad = JSON.parse(textOf());
    bad.extra = '';
    assert.equal(parseDeclaration(JSON.stringify(bad)), null);
    // 键顺序改变不算错（JSON 对象无顺序），键集合相等即可。
    const reordered = '{"sha256":"","messageCount":0,"origin":"tablet","createdAt":' + CREATED_AT +
      ',"kind":"chat","title":"标题","id":"' + ID + '"}\n';
    assert.notEqual(parseDeclaration(reordered), null, '同集合不同顺序必须接受');
  });

  test('DCL-14 id 命名空间是安全边界：只认 tab- + 16 位小写十六进制', () => {
    for (const id of [
      'session-abc', 'tab-0123456789ABCDEF', 'tab-0123456789abcde', 'tab-0123456789abcdef0',
      'TAB-0123456789abcdef', 'tab_0123456789abcdef', '../tab-0123456789abcdef',
      'tab-0123456789abcdef/x', '', 'tab-', 'tab-0123456789abcdeg'
    ]) {
      assert.equal(parseDeclaration(textOf({ id })), null, `不得接受 id：${JSON.stringify(id)}`);
    }
    assert.notEqual(parseDeclaration(textOf({ id: ID2 })), null);
  });

  test('DCL-15 标题规则：单行、已 trim、1..80 字', () => {
    assert.equal(parseDeclaration(textOf({ title: '' })), null, '空标题');
    assert.equal(parseDeclaration(textOf({ title: '   ' })), null, '空白标题');
    assert.equal(parseDeclaration(textOf({ title: ' 标题' })), null, '未 trim 的前导空白');
    assert.equal(parseDeclaration(textOf({ title: '标题 ' })), null, '未 trim 的尾随空白');
    assert.equal(parseDeclaration(textOf({ title: '标\n题' })), null, '换行');
    assert.equal(parseDeclaration(textOf({ title: '标\r题' })), null, '回车');
    assert.equal(parseDeclaration(textOf({ title: '字'.repeat(81) })), null, '81 字');
    assert.equal(parseDeclaration(textOf({ title: 42 })), null, '非字符串');
    assert.equal(parseDeclaration(textOf({ title: null })), null);
    assert.notEqual(parseDeclaration(textOf({ title: '字'.repeat(80) })), null, '80 字是上限内');
  });

  test('DCL-16 kind 两值白名单（大小写 / 别名 / 空串全拒）', () => {
    for (const kind of ['Chat', 'CHAT', 'DOTS', 'DoTs', 'cloud', 'standard', 'other', '', ' chat', 'chat ']) {
      assert.equal(parseDeclaration(textOf({ kind })), null, `不得接受 kind：${JSON.stringify(kind)}`);
    }
    assert.equal(parseDeclaration(textOf({ kind: 1 })), null);
    assert.equal(parseDeclaration(textOf({ kind: null })), null);
    assert.notEqual(parseDeclaration(textOf({ kind: 'chat' })), null);
    assert.notEqual(parseDeclaration(textOf({ kind: 'dots' })), null);
  });

  test('DCL-17 createdAt：整数毫秒且 ≥ 0', () => {
    for (const createdAt of [-1, 1.5, '1796296628993', null, true, '']) {
      assert.equal(parseDeclaration(textOf({ createdAt })), null, `不得接受 createdAt：${JSON.stringify(createdAt)}`);
    }
    assert.notEqual(parseDeclaration(textOf({ createdAt: 0 })), null, '0 是合法时刻');
    assert.notEqual(parseDeclaration(textOf({ createdAt: CREATED_AT })), null);
  });

  test('DCL-18 origin / messageCount / sha256 都是字面量', () => {
    for (const origin of ['desktop', 'pc', 'tablet ', 'Tablet', '', null, 0]) {
      assert.equal(parseDeclaration(textOf({ origin })), null, `不得接受 origin：${JSON.stringify(origin)}`);
    }
    for (const messageCount of [1, -1, 0.5, '0', null]) {
      assert.equal(parseDeclaration(textOf({ messageCount })), null,
        `不得接受 messageCount：${JSON.stringify(messageCount)}`);
    }
    for (const sha256 of ['a'.repeat(64), 'x', null, 0]) {
      assert.equal(parseDeclaration(textOf({ sha256 })), null, `不得接受 sha256：${JSON.stringify(sha256)}`);
    }
  });

  test('DCL-19 解析对任意垃圾输入都不抛（调用方据此只忽略一条）', () => {
    const garbage = [undefined, null, 42, {}, [], true, '\u0000', '{"a":', '['.repeat(200)];
    for (const value of garbage) {
      assert.doesNotThrow(() => parseDeclaration(value), `不得抛：${String(value)}`);
      assert.equal(parseDeclaration(value), null);
    }
  });
});

// ---------------------------------------------------------------- id / 路径

describe('id 铸造与路径', () => {
  test('DCL-20 newChatSessionId：只接受 16 位小写十六进制', () => {
    assert.equal(newChatSessionId('0123456789abcdef'), ID);
    assert.equal(newChatSessionId('ffffffffffffffff'), ID2);
    assert.equal(newChatSessionId('0123456789ABCDEF'), '', '大写不放宽');
    assert.equal(newChatSessionId('0123456789abcde'), '', '15 位');
    assert.equal(newChatSessionId('0123456789abcdef0'), '', '17 位');
    assert.equal(newChatSessionId('0123456789abcdeg'), '', '非十六进制');
    assert.equal(newChatSessionId(' 0123456789abcdef'), '', '前导空白');
    assert.equal(newChatSessionId(''), '');
    assert.equal(newChatSessionId(null), '');
    assert.equal(newChatSessionId(42), '');
    assert.equal(DECLARATION_ID_PATTERN.test(ID), true);
    assert.equal(DECLARATION_ID_PATTERN.source, '^tab-[0-9a-f]{16}$');
  });

  test('DCL-21 isChatSessionId / declarationPathOf：坏 id 一律不拼路径', () => {
    assert.equal(isChatSessionId(ID), true);
    assert.equal(isChatSessionId('tab-0123456789ABCDEF'), false);
    assert.equal(isChatSessionId('cr-0123456789abcdef'), false);
    assert.equal(isChatSessionId(undefined), false);
    assert.equal(declarationPathOf(ID), 'chat-declarations/tab-0123456789abcdef.json');
    assert.equal(declarationPathOf(''), '');
    assert.equal(declarationPathOf('tab-0123456789ABCDEF'), '');
    assert.equal(declarationPathOf('../tab-0123456789abcdef'), '');
    assert.equal(declarationPathOf(undefined), '');
  });
});

// ---------------------------------------------------------------- 上传白名单

describe('isChatDeclarationUploadPath：恰好两段 + 字面量形状', () => {
  test('DCL-30 接受表：只接受 chat-declarations/<tab-id>.json 这一个形状', () => {
    assert.equal(isChatDeclarationUploadPath(`chat-declarations/${ID}.json`), true);
    assert.equal(isChatDeclarationUploadPath(`chat-declarations/${ID2}.json`), true);
    // 接受当且仅当等于「目录 + 合法 id + .json」，没有任何第三种写法能过。
    assert.equal(declarationPathOf(ID), `chat-declarations/${ID}.json`);
    assert.equal(isChatDeclarationUploadPath(declarationPathOf(ID)), true);
    assert.equal(isChatDeclarationUploadPath(declarationPathOf(ID2)), true);
  });

  test('DCL-31 拒绝表：目录 / 别名 / 穿越 / 大写 / 绝对路径 / 残留 / 别的窄例外', () => {
    const reject = [
      'chat-declarations/',                                  // 1 裸目录（带尾斜杠）
      'chat-declarations',                                   // 2 裸目录
      `chat-declarations/${ID}.json/`,                       // 3 当成目录
      `chat-declarations/${ID}.json.bak`,                    // 4 原子替换残留
      `chat-declarations/${ID}.json.tmp-1`,                  // 5 tmp 残留
      `chat-declarations/${ID}/x`,                           // 6 子目录
      'chat-declarations/TAB-0123456789ABCDEF.json',         // 7 大写前缀
      'chat-declarations/tab-0123456789ABCDEF.json',         // 8 大写十六进制
      'chat-declarations/tab-0123456789abcde.json',          // 9 15 位
      'chat-declarations/tab-0123456789abcdef0.json',        // 10 17 位
      'chat-declarations/../x.json',                         // 11 目录穿越
      `chat-declarations//${ID}.json`,                       // 12 空段别名
      `chat-declarations/./${ID}.json`,                      // 13 点段别名
      `/chat-declarations/${ID}.json`,                       // 14 绝对路径
      `C:\\repo\\chat-declarations\\${ID}.json`,             // 15 盘符 + 反斜杠
      `chat-declarations\\${ID}.json`,                       // 16 反斜杠
      'chats/index.jsonl',                                   // 17 隐藏行的窄例外，不是声明
      'chats//index.jsonl',                                  // 18 同一类空段别名
      'chat-requests/cr-0123456789abcdef.json',              // 19 已删除的协议路径
      `chat-declarations/${ID}.ack.json`                     // 20 已删除的回执形状
    ];
    for (const path of reject) {
      assert.equal(isChatDeclarationUploadPath(path), false, `不得接受：${path}`);
    }
    assert.equal(isChatDeclarationUploadPath(''), false);
    assert.equal(isChatDeclarationUploadPath(undefined), false);
    assert.equal(isChatDeclarationUploadPath(null), false);
    assert.equal(isChatDeclarationUploadPath(42), false);
  });

  test('DCL-32 名字空间的唯一性：不是前缀放宽（chat-declarations-evil/ 与更深目录都拒）', () => {
    for (const path of [
      `chat-declarations-evil/${ID}.json`,
      `chat-declarations/${ID}.json/x`,
      `chat-declarations/${ID}json`,
      `chat-declarations/${ID}.JSON`,
      `chat-declarations/x${ID}.json`,
      `x/chat-declarations/${ID}.json`
    ]) {
      assert.equal(isChatDeclarationUploadPath(path), false, `不得接受：${path}`);
    }
    assert.equal(DECLARED_DETAIL, '已在本机创建；内容会随后台同步到达', 'b48 措辞逐字保留：只说平板这一侧已在本机创建、内容随后台同步到达，不把电脑写成必须先同意的一步');
  });
});

// ---------------------------------------------------------------- b53 字节框架（跨读者 parity）

/**
 * b53 `mod-app-declaration-framing`：读侧**字节框架**闸门（一份契约、两个读者）。
 *
 * 判据（与桌面插件 `packages/dsh-dots/src/chats/declarations.ts::parseRecord` 逐字同一条）：
 * 正文必须逐字节等于它**自己**的规范重建 `JSON.stringify(parsed) + '\n'`。
 *
 * 下面三张表的**每一行字节与结论**都必须与插件同表逐字相同
 * （`packages/dsh-dots/test/chat-declaration.test.mjs` 的 CDL-11 / CDL-12 / CDL-13）：
 * 两端读同一批 `chat-declarations/*.json`，一端放宽就是「平板列出一行、电脑静默拒收」，
 * 一端收紧就是「电脑接受了、平板看不见」。这份表就是 parity 的钉子。
 */

/** parity 表的规范文档：与插件 `doc()` 同字节（标题 `周报提纲`，createdAt 1796296628993）。 */
function parityDoc(overrides = {}) {
  return {
    id: ID,
    title: '周报提纲',
    kind: 'chat',
    createdAt: CREATED_AT,
    origin: 'tablet',
    messageCount: 0,
    sha256: '',
    ...overrides
  };
}

/** 规范重建的一行（键序 = 写侧契约顺序，紧凑 JSON，恰好一个 LF）。 */
function parityText(overrides = {}) {
  return `${JSON.stringify(parityDoc(overrides))}\n`;
}

/** 框架是否本就规范（证明某一行是被**形状**规则拒掉的，不是被框架闸门顺手拒掉）。 */
function isSelfCanonical(text) {
  return text === `${JSON.stringify(JSON.parse(text))}\n`;
}

describe('b53 字节框架：与插件读侧同一张 parity 表', () => {
  test('DCL-22 拒收表：缺/多 LF、CRLF、内部空白、重复键、多余键、缺键、坏命名空间/kind/标题/时间戳、BOM、顶层数组', () => {
    const base = parityText();
    const obj = JSON.parse(base);
    const without = (key) => {
      const copy = { ...obj };
      delete copy[key];
      return `${JSON.stringify(copy)}\n`;
    };
    // [行号, 说明, 字节, 框架本身是否规范（true ⇒ null 必须由形状规则给出）]
    const rows = [
      ['g', '缺结尾 LF', base.slice(0, -1), false],
      ['h', '多一个结尾 LF', `${base}\n`, false],
      ['i', 'CRLF 行尾', base.replace('\n', '\r\n'), false],
      ['j', '冒号后空格', base.replace('"id":"', '"id": "'), false],
      ['j', '花括号前空格', ` ${base}`, false],
      ['k', '重复键（JSON.parse 只留最后一个）', base.replace(`"id":"${ID}"`, `"id":"${ID}","id":"${ID}"`), false],
      ['l', '多余键 agentPreset', `${JSON.stringify({ ...obj, agentPreset: 'chat' })}\n`, true],
      ['l', '多余键 cwd', `${JSON.stringify({ ...obj, cwd: '/tmp/x' })}\n`, true],
      ['m', '缺键 sha256', without('sha256'), true],
      ['m', '缺键 kind', without('kind'), true],
      ['n', '非法 id 命名空间', `${JSON.stringify({ ...obj, id: `session-${'0'.repeat(16)}` })}\n`, true],
      ['o', 'kind=standard', `${JSON.stringify({ ...obj, kind: 'standard' })}\n`, true],
      ['p', '81 字标题', `${JSON.stringify({ ...obj, title: 'x'.repeat(81) })}\n`, true],
      ['q', 'createdAt 负数', `${JSON.stringify({ ...obj, createdAt: -1 })}\n`, true],
      ['q', 'createdAt 小数', `${JSON.stringify({ ...obj, createdAt: 1.5 })}\n`, true],
      ['r', 'BOM 前缀', `\uFEFF${base}`, false],
      ['s', '顶层数组', `[${JSON.stringify(obj)}]\n`, false]
    ];
    for (const [row, label, text, framed] of rows) {
      if (framed) {
        // 框架规范的行被拒，只能是因为形状规则 —— 否则这张表测的是框架而不是它自称的那条规则。
        assert.equal(isSelfCanonical(text), true, `${row} ${label}：夹具必须框架规范，否则测的是框架不是形状`);
      }
      assert.equal(parseDeclaration(text), null, `${row} ${label}`);
    }
    // 负控制：同一份字节的规范形态必须仍然接受，证明上面的拒绝不是「什么都拒」。
    assert.notEqual(parseDeclaration(base), null);
    assert.notEqual(parseDeclaration(parityText({ kind: 'dots' })), null);
    // 关键区分：多余键 / 缺键在**框架规范**时仍被拒 ⇒ 键集合规则没有被框架闸门顶替掉。
    assert.equal(parseDeclaration(`${JSON.stringify({ ...obj, agentPreset: 'chat' })}\n`), null, '框架规范 + 多余键');
    assert.equal(parseDeclaration(without('sha256')), null, '框架规范 + 缺键');
  });

  test('DCL-23 接受表：规范行、dots 行、重排键、CJK/emoji、createdAt 0、80 字标题', () => {
    // (a) 规范 chat 行：与写侧基准、与插件 FIXED_TEXT 逐字节相同。
    const a = parityText();
    const PARITY_CANONICAL =
      '{"id":"tab-0123456789abcdef","title":"周报提纲","kind":"chat","createdAt":1796296628993,' +
      '"origin":"tablet","messageCount":0,"sha256":""}\n';
    assert.equal(a, PARITY_CANONICAL, '与插件 CDL-12 (a) 同一行字节');
    const pa = parseDeclaration(a);
    assert.notEqual(pa, null);
    assert.equal(pa.id, ID);
    assert.equal(pa.title, '周报提纲');
    assert.equal(pa.kind, 'chat');
    assert.equal(pa.createdAt, CREATED_AT);
    assert.equal(pa.origin, 'tablet');
    assert.equal(pa.messageCount, 0);
    assert.equal(pa.sha256, '');
    // (b) 规范 dots 行。
    const pb = parseDeclaration(parityText({ kind: 'dots' }));
    assert.notEqual(pb, null);
    assert.equal(pb.kind, 'dots');
    // (c) 重排键：重排过的正文对它自己仍是「规范重建相等」，两个读者都必须接受。
    const reordered = `${JSON.stringify({
      title: '周报提纲',
      id: ID,
      kind: 'chat',
      createdAt: CREATED_AT,
      origin: 'tablet',
      messageCount: 0,
      sha256: ''
    })}\n`;
    assert.notEqual(reordered, a, '重排夹具必须真的换了字节顺序');
    assert.equal(isSelfCanonical(reordered), true);
    const pc = parseDeclaration(reordered);
    assert.notEqual(pc, null);
    assert.deepEqual(pc, pa);
    // 再换一种排列（键集合不变）：闸门**不做**键序检查，而不是恰好放行某一种排列。
    const reordered2 = `${JSON.stringify({
      sha256: '',
      messageCount: 0,
      origin: 'tablet',
      createdAt: CREATED_AT,
      kind: 'chat',
      title: '周报提纲',
      id: ID
    })}\n`;
    assert.notEqual(reordered2, a);
    assert.equal(isSelfCanonical(reordered2), true);
    assert.deepEqual(parseDeclaration(reordered2), pa);
    // (d) CJK / emoji 标题逐字保留。
    const emojiTitle = '周报😀提纲';
    const pd = parseDeclaration(parityText({ title: emojiTitle }));
    assert.notEqual(pd, null);
    assert.equal(pd.title, emojiTitle);
    // (e) createdAt 0 合法（≥ 0 是契约；0 不是「未来时间」）。
    const pe = parseDeclaration(parityText({ createdAt: 0 }));
    assert.notEqual(pe, null);
    assert.equal(pe.createdAt, 0);
    // (f) 80 字标题（上限本身合法）。
    const title80 = '字'.repeat(80);
    const pf = parseDeclaration(parityText({ title: title80 }));
    assert.notEqual(pf, null);
    assert.equal(pf.title, title80);
    assert.equal(pf.title.length, 80);
  });

  test('DCL-24 历史写者字节（七键 + 一个 LF）仍被接受，且写侧一个字节都没改', () => {
    // 这些字面量是**历史写者**的产物（b40–b52 的 `buildDeclarationText`），不经今天任何函数生成：
    // 读侧加框架闸门之后必须仍读得懂，否则就是行为丢失。与插件 CDL-13 同字节。
    const HIST_1796296628993 =
      '{"id":"tab-5c0b1f28a6de5fcc","title":"周报","kind":"chat","createdAt":1796296628993,' +
      '"origin":"tablet","messageCount":0,"sha256":""}\n';
    const HIST_NON_ASCII =
      '{"id":"tab-5c0b1f28a6de5fcc","title":"实验记录 2026/12/06 · 草稿","kind":"chat",' +
      '"createdAt":1796296628993,"origin":"tablet","messageCount":0,"sha256":""}\n';
    const HIST_DOTS =
      '{"id":"tab-fedcba9876543210","title":"指向 dots 面板😀","kind":"dots",' +
      '"createdAt":1765000000000,"origin":"tablet","messageCount":0,"sha256":""}\n';

    const ph = parseDeclaration(HIST_1796296628993);
    assert.notEqual(ph, null, '历史规范行必须仍被接受');
    assert.equal(ph.id, 'tab-5c0b1f28a6de5fcc');
    assert.equal(ph.title, '周报');
    assert.equal(ph.kind, 'chat');
    assert.equal(ph.createdAt, 1796296628993);
    // 与共享仓库里已知的平板声明文件算术一致：空标题 128 B + 2 个汉字 6 B = 134 B。
    assert.equal(Buffer.byteLength(HIST_1796296628993, 'utf8'), 134);

    const pn = parseDeclaration(HIST_NON_ASCII);
    assert.notEqual(pn, null, '非 ASCII 标题的历史规范行必须仍被接受');
    assert.equal(pn.title, '实验记录 2026/12/06 · 草稿');
    assert.deepEqual(parseDeclaration(HIST_NON_ASCII), pn, '往返：读侧 → 同一份字节仍是同一条声明');

    const pdot = parseDeclaration(HIST_DOTS);
    assert.notEqual(pdot, null, '历史 dots 规范行必须仍被接受');
    assert.equal(pdot.kind, 'dots');
    assert.equal(pdot.title, '指向 dots 面板😀');

    // 写侧没有任何变化：今天的写者产出的字节与历史夹具逐字节相同（b53 不碰写入器）。
    assert.equal(buildDeclarationText('tab-5c0b1f28a6de5fcc', '周报', 'chat', 1796296628993),
      HIST_1796296628993);
    assert.equal(
      buildDeclarationText('tab-5c0b1f28a6de5fcc', '实验记录 2026/12/06 · 草稿', 'chat', 1796296628993),
      HIST_NON_ASCII
    );
    assert.equal(
      buildDeclarationText('tab-fedcba9876543210', '指向 dots 面板😀', 'dots', 1765000000000),
      HIST_DOTS
    );

    // 固定样本的写侧字节锚点（与 HEAD 写者逐字节同值，用运行期两次编译对照验证过：
    // HEAD 版与工作区版在 10 个样本上 0 差异；这里把该样本的字节与 sha256 钉进测试）。
    const fixed = buildDeclarationText(ID, '标题', 'chat', CREATED_AT);
    assert.equal(fixed, EXACT_TEXT, '固定样本必须与 HEAD 的写侧字节逐字相同');
    assert.equal(Buffer.byteLength(fixed, 'utf8'), 134);
    assert.equal(createHash('sha256').update(fixed, 'utf8').digest('hex'),
      '6c1017f21f18991b9cbcf71338a39b81d73a79168b301c6bd2364688c8d61cfa');
    // 写侧产出的每一行，读侧都必须读回来（框架闸门不会拒掉写者自己的字节）。
    assert.deepEqual(parseDeclaration(fixed).title, '标题');
  });
});
