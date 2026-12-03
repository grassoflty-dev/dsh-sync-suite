// mod-app-chat-create：平板「新建云端对话」的请求 / 应答**纯逻辑**单测（Node 可直接跑，无 ArkTS）。
// 前置（与其它纯模型单测同口径）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatRequest.test.mjs
//
// 本文件钉住的是**字节形状**与**逐字中文**：键序、一行 + LF、五种视图的 detail 文案、
// 24 h 边界、上限拒绝语，以及一切 fail-closed 的拒绝表。改契约前先改这里，别让两句文案漂移。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

/** ETS 源码根（`entry/src/main/ets/`），源码扫描类断言都从这里拼绝对路径。 */
const ETS_ROOT = fileURLToPath(new URL('../../entry/src/main/ets/', import.meta.url));

import {
  CHAT_REQUESTS_DIR, DETAIL_CANCELLED, DETAIL_CREATED, DETAIL_CREATED_STALE, DETAIL_EXPIRED,
  DETAIL_FAILED_PREFIX, DETAIL_PENDING, INVALID_REQUEST_DETAIL, KNOWN_FAILED_CODES,
  MAX_REQUEST_TITLE_LENGTH, TITLE_EMPTY, TITLE_TOO_LONG, VIEW_CANCELLED, VIEW_CREATED, VIEW_EXPIRED,
  VIEW_FAILED, VIEW_PENDING, ackPathOf, buildCancelledText, buildRequestText, entryOf,
  isChatRequestFileName, isChatRequestId, isChatRequestUploadPath, newChatRequestId, parseAck,
  parseRequest, pendingCount, requestPathOf, titleProblem, viewOf
} from '../.build/model/chatRequest.js';

const ID = 'cr-0123456789abcdef';
const ID2 = 'cr-ffffffffffffffff';
const T0 = 1780000000000;
const DEVICE = 'tablet-a';
/** 30 天（b39：平板不再有 24 h 过期，用它证明「很久以前写的声明仍是待建」）。 */
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

/** 请求行（键序与契约一致；over 只用于构造坏样本）。 */
const requestLine = (over = {}) => JSON.stringify({
  v: 1, requestId: ID, state: 'pending', title: '周报提纲', createdAt: T0, deviceId: DEVICE, ...over
});

/** 应答行（键序与契约一致；over 只用于构造坏样本）。 */
const ackLine = (over = {}) => JSON.stringify({
  v: 1, requestId: ID, state: 'created', sessionId: 'sess-1', code: '', message: '', at: T0 + 300000, ...over
});

const docOf = (id, title = '周报提纲', createdAt = T0, deviceId = DEVICE) =>
  parseRequest(buildRequestText(id, title, deviceId, createdAt));

const ackDoc = (over = {}) => parseAck(ackLine(over));

describe('mod-app-chat-create：请求 id / 文件名 / 路径（字面量，不放宽）', () => {
  test('CR-01 isChatRequestId：`cr-` + 16 位小写十六进制，9 类形状一律拒绝', () => {
    assert.equal(CHAT_REQUESTS_DIR, 'chat-requests');
    for (const good of [ID, ID2, 'cr-0000000000000000', newChatRequestId('0123456789abcdef')]) {
      assert.equal(isChatRequestId(good), true, `必须接受：${good}`);
    }
    const rejects = [
      'CR-0123456789abcdef',      // 1 前缀大写
      'cr-0123456789ABCDEF',      // 2 十六进制大写
      'cr-0123456789abcde',       // 3 15 位
      'cr-0123456789abcdef0',     // 4 17 位
      '0123456789abcdef',         // 5 缺 `cr-`
      'cr_0123456789abcdef',      // 6 分隔符不是 `-`
      'cr-0123456789abcdeg',      // 7 非十六进制字符
      'cr-0123456789abcdef ',     // 8 尾随空白
      ''                          // 9 空串
    ];
    assert.equal(rejects.length, 9);
    for (const bad of rejects) {
      assert.equal(isChatRequestId(bad), false, `不得接受：${bad}`);
    }
    for (const bad of [null, undefined, 1, {}, []]) {
      assert.equal(isChatRequestId(bad), false, `非字符串一律拒绝：${String(bad)}`);
    }
  });

  test('CR-02 isChatRequestFileName：只有 <合法 id>.json，应答文件永不算请求文件', () => {
    assert.equal(isChatRequestFileName(`${ID}.json`), true);
    assert.equal(isChatRequestFileName(`${ID2}.json`), true);
    const rejects = [
      `${ID}.ack.json`,           // 1 答复文件（插件的）
      `${ID}.json.bak`,           // 2 备份
      `${ID}`,                    // 3 无后缀
      `${ID}.JSON`,               // 4 后缀大写
      `x/${ID}.json`,             // 5 带目录（不是裸文件名）
      `CR-0123456789ABCDEF.json`, // 6 id 大写
      `cr-0123456789abcde.json`,  // 7 15 位
      `cr-0123456789abcdef0.json`,// 8 17 位
      '.json'                     // 9 只有后缀
    ];
    assert.equal(rejects.length, 9);
    for (const bad of rejects) {
      assert.equal(isChatRequestFileName(bad), false, `不得接受：${bad}`);
    }
    for (const bad of [null, undefined, 7, {}]) {
      assert.equal(isChatRequestFileName(bad), false);
    }
  });

  test('CR-03 requestPathOf / ackPathOf：合法 id 拼两个精确路径，坏 id 返回空串', () => {
    assert.equal(requestPathOf(ID), `chat-requests/${ID}.json`);
    assert.equal(ackPathOf(ID), `chat-requests/${ID}.ack.json`);
    assert.equal(ackPathOf(ID).endsWith('.ack.json'), true);
    for (const bad of ['CR-0123456789abcdef', 'cr-1', '', '../x', `${ID}.json`]) {
      assert.equal(requestPathOf(bad), '', `坏 id 不拼请求路径：${bad}`);
      assert.equal(ackPathOf(bad), '', `坏 id 不拼应答路径：${bad}`);
    }
    // 两个路径形状互不混淆：请求路径可上传，应答路径绝不可上传。
    assert.equal(isChatRequestUploadPath(requestPathOf(ID)), true);
    assert.equal(isChatRequestUploadPath(ackPathOf(ID)), false);
  });

  test('CR-04 isChatRequestUploadPath：接受恰好两段的请求文件，12 类越界一律拒绝', () => {
    assert.equal(isChatRequestUploadPath(`chat-requests/${ID}.json`), true);
    assert.equal(isChatRequestUploadPath(`chat-requests/${ID2}.json`), true);
    const rejects = [
      'chat-requests/',                                    // 1 裸目录（带尾斜杠）
      'chat-requests',                                     // 2 裸目录
      `chat-requests/${ID}.json/`,                          // 3 当成目录
      `chat-requests/${ID}.ack.json`,                       // 4 插件写的应答文件
      `chat-requests/${ID}/x`,                              // 5 子目录
      'chat-requests/CR-0123456789ABCDEF.json',             // 6 大写 hex
      'chat-requests/cr-0123456789abcde.json',              // 7 15 位
      'chat-requests/cr-0123456789abcdef0.json',            // 8 17 位
      'chat-requests/../x',                                 // 9 穿越
      `chat-requests//${ID}.json`,                          // 10 空段别名
      `/chat-requests/${ID}.json`,                          // 11 绝对路径
      `C:\\repo\\chat-requests\\${ID}.json`                 // 12 盘符 + 反斜杠
    ];
    assert.equal(rejects.length, 12);
    for (const bad of rejects) {
      assert.equal(isChatRequestUploadPath(bad), false, `不得接受：${bad}`);
    }
    for (const bad of ['', 'chats/index.jsonl', 'timeline/2026-11-28/records.json', null, undefined]) {
      assert.equal(isChatRequestUploadPath(bad), false);
    }
  });

  test('CR-05 newChatRequestId：16 位十六进制（大小写皆可）→ 小写 id；其余空串', () => {
    assert.equal(newChatRequestId('0123456789abcdef'), ID);
    assert.equal(newChatRequestId('0123456789ABCDEF'), ID, '大写输入统一转小写');
    assert.equal(newChatRequestId('  0123456789abcdef  '), ID, '首尾空白先 trim');
    for (const bad of ['', '0123456789abcde', '0123456789abcdef0', '0123456789abcdeg',
      'cr-0123456789abcdef', 'zzzzzzzzzzzzzzzz']) {
      assert.equal(newChatRequestId(bad), '', `不得生成 id：${bad}`);
    }
    for (const bad of [null, undefined, 123]) {
      assert.equal(newChatRequestId(bad), '');
    }
    assert.equal(isChatRequestId(newChatRequestId('deadbeefdeadbeef')), true);
  });
});

describe('mod-app-chat-create：标题校验与请求正文（逐字节）', () => {
  test('CR-06 titleProblem：空标题 / 81 字两句固定文案，80 字放行', () => {
    assert.equal(TITLE_EMPTY, '请先填写会话标题');
    assert.equal(TITLE_TOO_LONG, '标题最多 80 个字');
    assert.equal(MAX_REQUEST_TITLE_LENGTH, 80);
    assert.equal(titleProblem(''), TITLE_EMPTY);
    assert.equal(titleProblem('   '), TITLE_EMPTY, '全空白 trim 后为空');
    assert.equal(titleProblem('\n\n \r'), TITLE_EMPTY, '只有换行也算空');
    assert.equal(titleProblem('x'.repeat(80)), '', '恰好 80 字必须放行');
    assert.equal(titleProblem(`  ${'x'.repeat(80)}  `), '', '80 字 + 首尾空白仍放行（先 trim）');
    assert.equal(titleProblem('x'.repeat(81)), TITLE_TOO_LONG);
    assert.equal(titleProblem('a\nb'), '', '换行由写入侧剥离，不是标题问题');
    assert.equal(titleProblem('周报提纲'), '');
    // 非字符串一律按空处理，不抛。
    for (const bad of [null, undefined, 0, {}]) {
      assert.equal(titleProblem(bad), TITLE_EMPTY);
    }
  });

  test('CR-07 buildRequestText：键序固定、一行 + LF、与契约示例逐字节相同', () => {
    const line = buildRequestText(ID, '周报提纲', DEVICE, T0);
    assert.equal(line,
      `{"v":1,"requestId":"${ID}","state":"pending","title":"周报提纲",` +
      `"createdAt":1780000000000,"deviceId":"tablet-a"}\n`);
    assert.deepEqual(Object.keys(JSON.parse(line)),
      ['v', 'requestId', 'state', 'title', 'createdAt', 'deviceId'], '键序就是契约顺序');
    assert.equal(line.endsWith('\n'), true, '必须以一个 LF 结尾');
    assert.equal(line.split('\n').length, 2, '正文只有一行');
    assert.equal(line.includes('\r'), false);
    assert.match(line, /^\{.*\}\n$/);
  });

  test('CR-08 buildRequestText → parseRequest 往返逐字段等价', () => {
    const doc = docOf(ID, '周报提纲');
    assert.deepEqual(doc, {
      v: 1, requestId: ID, state: 'pending', title: '周报提纲', createdAt: T0, deviceId: 'tablet-a'
    });
    assert.equal(docOf(ID, '周报提纲', T0 + 1).createdAt, T0 + 1);
    assert.equal(docOf(ID, '  周报提纲  ').title, '周报提纲', '写入侧 trim');
    assert.equal(parseRequest(buildRequestText(ID, 'x', 'pc-1', 0)).deviceId, 'pc-1');
  });

  test('CR-09 buildRequestText 剥离标题里的 \\r / \\n，正文仍是单行', () => {
    const line = buildRequestText(ID, '  周报\n提纲\r\n', DEVICE, T0);
    assert.equal(line.split('\n').length, 2, '剥离后仍只有一行正文');
    assert.equal(line.includes('\r'), false);
    assert.equal(parseRequest(line).title, '周报提纲');
    // 只由换行 + 空白组成的标题剥完为空 ⇒ 失败关闭，不写半个文件。
    assert.equal(buildRequestText(ID, '\n\r\n', DEVICE, T0), '');
  });

  test('CR-10 buildRequestText 非法输入一律返回空串（调用方必须失败关闭）', () => {
    const bad = [
      buildRequestText('cr-1', '题目', DEVICE, T0),
      buildRequestText('CR-0123456789ABCDEF', '题目', DEVICE, T0),
      buildRequestText(ID, '', DEVICE, T0),
      buildRequestText(ID, '   ', DEVICE, T0),
      buildRequestText(ID, 'x'.repeat(81), DEVICE, T0),
      buildRequestText(ID, '题目', '', T0),
      buildRequestText(ID, '题目', 'd'.repeat(33), T0),
      buildRequestText(ID, '题目', ' tablet-a', T0),
      buildRequestText(ID, '题目', DEVICE, Number.NaN),
      buildRequestText(ID, '题目', DEVICE, Number.POSITIVE_INFINITY),
      buildRequestText(ID, '题目', DEVICE, 1.5),
      buildRequestText(ID, '题目', DEVICE, -1),
      buildRequestText(ID, '题目', DEVICE, '1780000000000')
    ];
    assert.equal(bad.length, 13);
    for (const text of bad) {
      assert.equal(text, '', `非法输入不得产出正文：${JSON.stringify(text)}`);
    }
    assert.doesNotThrow(() => buildRequestText(null, null, null, null));
    assert.equal(buildRequestText(null, null, null, null), '');
  });

  test('CR-11 buildCancelledText：只翻 state，其余字段逐字不变', () => {
    const doc = docOf(ID, '周报提纲');
    const pendingLine = buildRequestText(ID, '周报提纲', DEVICE, T0);
    const cancelledLine = buildCancelledText(doc, DEVICE);
    assert.equal(cancelledLine, pendingLine.replace('"state":"pending"', '"state":"cancelled"'));
    assert.deepEqual(parseRequest(cancelledLine), { ...doc, state: 'cancelled' });
    assert.deepEqual(Object.keys(JSON.parse(cancelledLine)),
      ['v', 'requestId', 'state', 'title', 'createdAt', 'deviceId'], '键序不变');
    // 已取消的 doc 再取消是幂等的：同一份正文。
    const cancelledDoc = parseRequest(cancelledLine);
    assert.equal(buildCancelledText(cancelledDoc, DEVICE), cancelledLine);
    // 失败关闭：别的设备不能撤回、坏 doc / 坏 deviceId 不产出正文。
    assert.equal(buildCancelledText(doc, 'tablet-b'), '', '只能撤回自己写的请求');
    assert.equal(buildCancelledText(doc, ''), '');
    assert.equal(buildCancelledText(doc, 'd'.repeat(33)), '');
    assert.equal(buildCancelledText(null, DEVICE), '');
    assert.equal(buildCancelledText({ ...doc, requestId: 'cr-1' }, DEVICE), '');
    assert.equal(buildCancelledText({ ...doc, state: 'created' }, DEVICE), '');
    assert.equal(buildCancelledText({ ...doc, createdAt: 1.5 }, DEVICE), '');
    assert.equal(buildCancelledText({ ...doc, title: '' }, DEVICE), '');
    assert.equal(buildCancelledText({ ...doc, title: 'a\nb' }, DEVICE), '');
  });
});

describe('mod-app-chat-create：解析（fail-closed，绝不抛）', () => {
  test('CR-12 parseRequest：合法行逐字段解析，14 类坏行一律 null', () => {
    assert.deepEqual(parseRequest(requestLine()), {
      v: 1, requestId: ID, state: 'pending', title: '周报提纲', createdAt: T0, deviceId: DEVICE
    });
    assert.equal(parseRequest(requestLine({ state: 'cancelled' })).state, 'cancelled');
    // 契约的正文就是「一行 + LF」，所以尾随换行必须照收；多一行对象才是坏行。
    assert.deepEqual(parseRequest(`${requestLine()}\n`), parseRequest(requestLine()));
    assert.equal(parseRequest(`${requestLine()}\n${requestLine()}`), null, '正文只允许一个 JSON 对象');
    const rejects = [
      requestLine({ v: 0 }),                              // 1 版本
      requestLine({ v: 2 }),                              // 2 版本
      requestLine({ v: '1' }),                            // 3 版本类型
      JSON.stringify({ requestId: ID, state: 'pending', title: 'x', createdAt: T0, deviceId: DEVICE }),
      requestLine({ state: 'created' }),                  // 5 应答状态混进请求
      requestLine({ state: '' }),                         // 6 空状态
      requestLine({ createdAt: 1.5 }),                    // 7 浮点时间
      requestLine({ createdAt: -1 }),                     // 8 负时间
      requestLine({ createdAt: '1780000000000' }),        // 9 字符串时间
      requestLine({ deviceId: 'd'.repeat(33) }),          // 10 deviceId 超长
      requestLine({ deviceId: '' }),                      // 11 deviceId 空
      requestLine({ title: '' }),                         // 12 空标题
      requestLine({ title: 'a\nb' }),                     // 13 标题带换行
      requestLine({ requestId: 'CR-0123456789ABCDEF' })   // 14 id 形状
    ];
    assert.equal(rejects.length, 14);
    for (const bad of rejects) {
      assert.equal(parseRequest(bad), null, `坏行必须拒绝：${bad}`);
    }
    assert.equal(parseRequest(requestLine({ title: 'x'.repeat(81) })), null);
    for (const bad of ['', '{坏 JSON', 'null', '[]', '[]{}', '123', undefined, null, 42]) {
      assert.equal(parseRequest(bad), null);
    }
  });

  test('CR-13 parseAck：三种状态的固定搭配都接受，逐字解析', () => {
    const created = ackDoc();
    assert.deepEqual(created, {
      v: 1, requestId: ID, state: 'created', sessionId: 'sess-1', code: '', message: '', at: T0 + 300000
    });
    const titled = ackDoc({ code: 'E_TITLE_NOT_APPLIED', message: '会话已创建，标题未设置' });
    assert.equal(titled.state, 'created');
    assert.equal(titled.code, 'E_TITLE_NOT_APPLIED');
    assert.equal(titled.message, '会话已创建，标题未设置');
    const failed = ackDoc({
      state: 'failed', sessionId: '', code: 'E_SESSION_CREATE_FAILED', message: '电脑端创建会话失败，未创建会话'
    });
    assert.equal(failed.state, 'failed');
    assert.equal(failed.sessionId, '');
    const expired = ackDoc({
      state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED', message: '请求已超过 24 小时未处理，未创建会话'
    });
    assert.equal(expired.state, 'expired');
    // message 允许空串（渲染侧有兜底），但状态 / code / sessionId 的搭配不能破。
    assert.equal(ackDoc({ state: 'failed', sessionId: '', code: 'E_HOST_UNAVAILABLE', message: '' }).message, '');
  });

  test('CR-14 parseAck：14 类坏应答一律 null（code / sessionId / 时间 / 形状）', () => {
    // 第 7 条在 b39 被**收紧改靶**：`failed` 的 code 从「封闭三值集合」改成形状规则
    // （`^E_[A-Z][A-Z0-9_]{1,63}$`，见 CR-24），所以「不认识的 E_XXX」不再算坏应答；
    // 这一格改钉「形状不合法」（小写开头），断言数与意图不变、规则更具体。
    const rejects = [
      ackLine({ v: 2 }),                                                // 1 版本
      ackLine({ state: 'pending' }),                                    // 2 请求状态混进应答
      ackLine({ state: '' }),                                           // 3 空状态
      ackLine({ sessionId: '' }),                                       // 4 created 必须有 sessionId
      ackLine({ code: 'E_REQUEST_INVALID' }),                           // 5 created 不认这个 code
      ackLine({ state: 'failed', sessionId: 'sess-1', code: 'E_REQUEST_INVALID' }),
      ackLine({ state: 'failed', sessionId: '', code: 'e_unknown' }),    // 7 code 形状不合法（小写开头）
      ackLine({ state: 'expired', sessionId: '', code: 'E_REQUEST_INVALID' }),
      ackLine({ state: 'expired', sessionId: 'sess-1', code: 'E_REQUEST_EXPIRED' }),
      ackLine({ at: 1.5 }),                                             // 10 浮点时间
      ackLine({ at: -1 }),                                              // 11 负时间
      ackLine({ requestId: 'cr-1' }),                                   // 12 id 形状
      ackLine({ message: 'a\nb' }),                                     // 13 message 换行
      ackLine({ sessionId: 'a\nb' })                                    // 14 sessionId 换行
    ];
    assert.equal(rejects.length, 14);
    for (const bad of rejects) {
      assert.equal(parseAck(bad), null, `坏应答必须拒绝：${bad}`);
    }
    assert.equal(parseAck(ackLine({ message: 'x'.repeat(201) })), null);
    for (const bad of ['', '{坏 JSON', 'null', '[]', undefined, null]) {
      assert.equal(parseAck(bad), null);
    }
  });

  test('CR-24 parseAck：failed 的 code 是**形状规则**（b39 / D-2），新 code 不再隐形', () => {
    // 旧实现把 `failed` 的 code 钉死成三个值。电脑端开始回更具体的原因（b39 那条 lane 新增
    // 四个）之后，旧平板会把整条 ack 判成「格式不合法」丢掉 —— 界面只会停在「待创建」
    // （24 小时后变「已过期」），电脑给的原因永远看不到。现在只校验形状：
    // `E_` + 大写字母 + 1..63 个 [A-Z0-9_]（总长 4..66）。
    const known = [
      'E_REQUEST_INVALID', 'E_SESSION_CREATE_FAILED', 'E_HOST_UNAVAILABLE',
      'E_SESSION_PRESET_UNKNOWN', 'E_SESSION_PRESET_INVALID', 'E_SESSION_HOST_INTERNAL',
      'E_SESSION_ID_UNUSABLE'
    ];
    assert.deepEqual(KNOWN_FAILED_CODES, known, 'KNOWN_FAILED_CODES 只用于文档 / 测试，不参与解析');
    for (const code of known) {
      const ack = ackDoc({ state: 'failed', sessionId: '', code, message: '电脑端没有 chat 会话模式，未创建会话' });
      assert.equal(ack === null ? null : ack.code, code, `${code} 必须被解析`);
      assert.equal(ack.state, 'failed');
      assert.deepEqual(viewOf(docOf(ID), ack, T0),
        { view: VIEW_FAILED, detail: `${DETAIL_FAILED_PREFIX}电脑端没有 chat 会话模式，未创建会话` });
    }
    // 前向兼容：未来电脑端加的、本机还不认识的 code，只要形状合法就必须能显示。
    const future = ackDoc({ state: 'failed', sessionId: '', code: 'E_SOMETHING_NEW', message: '电脑端的新原因' });
    assert.equal(future.code, 'E_SOMETHING_NEW');
    const futureEntry = entryOf(docOf(ID), future, T0);
    assert.equal(futureEntry.view, VIEW_FAILED);
    assert.equal(futureEntry.detail, '电脑未能创建：电脑端的新原因');
    // 形状不合法的仍然拒绝：这些不是「新 code」，是坏数据。
    const rejects = [
      ackLine({ state: 'failed', sessionId: '', code: '' }),                       // 空
      ackLine({ state: 'failed', sessionId: '', code: 'e_x' }),                    // 小写
      ackLine({ state: 'failed', sessionId: '', code: 'E_' }),                     // 只有前缀
      ackLine({ state: 'failed', sessionId: '', code: 'E_1BAD' }),                 // 数字开头
      ackLine({ state: 'failed', sessionId: '', code: `E_${'A'.repeat(68)}` }),    // 70 字符（上限 66）
      ackLine({ state: 'failed', sessionId: '', code: 'E_BAD\nX' })                // 换行
    ];
    assert.equal(rejects.length, 6);
    for (const bad of rejects) {
      assert.equal(parseAck(bad), null, `坏 code 必须拒绝：${bad}`);
    }
    // 边界：66 字符合法（形状上限），67 字符不合法；`E_A`（3 字符）也不合法。
    assert.notEqual(parseAck(ackLine({ state: 'failed', sessionId: '', code: `E_${'A'.repeat(64)}` })), null);
    assert.equal(parseAck(ackLine({ state: 'failed', sessionId: '', code: `E_${'A'.repeat(65)}` })), null);
    assert.equal(parseAck(ackLine({ state: 'failed', sessionId: '', code: 'E_A' })), null);
    // sessionId 必须仍为空：形状放宽只针对 code，不能顺带放松搭配。
    assert.equal(parseAck(ackLine({ state: 'failed', sessionId: 'sess-1', code: 'E_SOMETHING_NEW' })), null);
  });
});

describe('mod-app-chat-create：视图 / detail / 上限', () => {
  test('CR-15 viewOf：五种视图与逐字中文 detail', () => {
    // 逐字锁定文案常量（任何改动都必须先改契约）。
    // b39：pending 句从「已请求，等电脑处理」改成「已写进共享仓库」（docs/CHAT-DECLARATION.md §5）。
    assert.equal(DETAIL_PENDING, '已写进共享仓库；电脑下次同步会建好这个会话');
    assert.equal(DETAIL_CREATED, '电脑已创建；会话会随下次同步出现在列表');
    assert.equal(DETAIL_FAILED_PREFIX, '电脑未能创建：');
    // 评审 P1-3 / P1-5：这两句旧版都断言了「没有创建会话」——平板证不了（电脑可能已经建好，
    // 回执还在路上；取消窗口里电脑也可能已经读完请求）。现在只陈述本机能证明的事实。
    // P3-5：句子改成历史口吻（24 h 规则已不存在，只有历史回执还会带着 expired）。
    assert.equal(DETAIL_EXPIRED, '已过期：这是旧规则下的历史回执（24 小时未收到处理结果），可能没有创建会话');
    assert.equal(DETAIL_CANCELLED, '已请求取消；电脑若已开始处理，会话仍可能被创建');
    // 断言的是「不再给确定结论」：两句都必须带不确定性词，且不得以确定口吻收尾。
    assert.equal(DETAIL_EXPIRED.includes('可能没有创建会话'), true);
    assert.equal(DETAIL_EXPIRED.endsWith('没有创建会话。'), false, '不得以确定口吻收尾');
    assert.equal(DETAIL_CANCELLED.includes('仍可能被创建'), true);
    assert.equal(DETAIL_CANCELLED.includes('已取消，'), false, '旧句不得回潮');
    assert.equal(INVALID_REQUEST_DETAIL, '请求格式不合法，未创建会话');
    assert.deepEqual(
      [VIEW_PENDING, VIEW_CREATED, VIEW_FAILED, VIEW_EXPIRED, VIEW_CANCELLED],
      ['pending', 'created', 'failed', 'expired', 'cancelled']);

    const doc = docOf(ID);
    assert.deepEqual(viewOf(doc, null, T0 + 1000), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    assert.deepEqual(viewOf(docOf(ID, '题目', T0), ackDoc(), T0 + 1000),
      { view: VIEW_CREATED, detail: DETAIL_CREATED });
    assert.deepEqual(viewOf(doc, ackDoc({
      state: 'failed', sessionId: '', code: 'E_HOST_UNAVAILABLE', message: '电脑端没有可用的会话创建接口，未创建会话'
    }), T0 + 1000), { view: VIEW_FAILED, detail: `电脑未能创建：电脑端没有可用的会话创建接口，未创建会话` });
    // message 为空 ⇒ 用兜底中文句，绝不出现「电脑未能创建：」后面空着。
    assert.deepEqual(viewOf(doc, ackDoc({ state: 'failed', sessionId: '', code: 'E_REQUEST_INVALID', message: '' }), T0),
      { view: VIEW_FAILED, detail: `电脑未能创建：${INVALID_REQUEST_DETAIL}` });
    assert.deepEqual(viewOf(doc, ackDoc({ state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED' }), T0),
      { view: VIEW_EXPIRED, detail: DETAIL_EXPIRED });
    assert.deepEqual(viewOf(docOf(ID, '题目', T0, DEVICE), null, T0), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    const cancelled = parseRequest(buildCancelledText(doc, DEVICE));
    assert.deepEqual(viewOf(cancelled, null, T0 + 1000), { view: VIEW_CANCELLED, detail: DETAIL_CANCELLED });
  });

  test('CR-16 viewOf：平板不再自己判过期（30 天前的声明仍是待建）', () => {
    // b39（docs/CHAT-DECLARATION.md §5）：删除平板自己的 24 h 过期。旧的 CR-16 钉的是
    // 「== TTL 过期 / TTL-1 仍待建」，现在钉的是**相反**的规则：时间过去多久都还是 pending，
    // 因为一条声明不会因为电脑沉默就变成拒绝。
    const doc = docOf(ID);
    assert.deepEqual(viewOf(doc, null, T0 + THIRTY_DAYS), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    assert.deepEqual(viewOf(doc, null, T0 + THIRTY_DAYS * 12), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    assert.deepEqual(viewOf(doc, null, T0 + 1), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    // 时钟倒退（createdAt 在未来）也不谎报。
    assert.deepEqual(viewOf(doc, null, T0 - 5000), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    assert.deepEqual(viewOf(doc, null, Number.NaN), { view: VIEW_PENDING, detail: DETAIL_PENDING });
    // 非对称：**电脑写下的** expired 回执仍然渲染「已过期」（历史文件照原样显示）。
    assert.deepEqual(viewOf(doc, ackDoc({ state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED' }), T0 + THIRTY_DAYS),
      { view: VIEW_EXPIRED, detail: DETAIL_EXPIRED });
    // 常量确实删掉了：模块里不再有 REQUEST_TTL_MS（静态 import 会直接抛，所以用命名空间查）。
    return import('../.build/model/chatRequest.js').then((mod) => {
      assert.equal('REQUEST_TTL_MS' in mod, false, 'REQUEST_TTL_MS 必须已删除（平板不再判过期）');
      assert.equal('isExpiredAt' in mod, false);
    });
  });

  test('CR-17 viewOf：ack 胜过请求的 state；错配 requestId 的 ack 不生效', () => {
    const cancelled = parseRequest(buildCancelledText(docOf(ID), DEVICE));
    assert.deepEqual(viewOf(cancelled, ackDoc(), T0), { view: VIEW_CREATED, detail: DETAIL_CREATED },
      'ack 一旦存在就结束这条请求，取消不再算数');
    assert.deepEqual(viewOf(cancelled, ackDoc({ requestId: ID2 }), T0),
      { view: VIEW_CANCELLED, detail: DETAIL_CANCELLED }, '别的 id 的 ack 不能左右这一条');
    // 没有 ack 时，请求自己的 cancelled 一直有效（b39 起也没有 TTL 会来改写它）。
    assert.deepEqual(viewOf(cancelled, null, T0 + THIRTY_DAYS * 2),
      { view: VIEW_CANCELLED, detail: DETAIL_CANCELLED });
  });

  test('CR-18 viewOf(null)：没有 doc 时返回 pending + 空 detail（不编造失败）', () => {
    assert.deepEqual(viewOf(null, null, T0), { view: VIEW_PENDING, detail: '' });
    assert.deepEqual(viewOf(null, ackDoc(), T0), { view: VIEW_PENDING, detail: '' }, '没有请求就没有可匹配的 ack');
    assert.deepEqual(viewOf(undefined, undefined, T0), { view: VIEW_PENDING, detail: '' });
    assert.doesNotThrow(() => viewOf(null, null, Number.NaN));
  });

  test('CR-19 entryOf：行字段来自 doc，sessionId 只有 created 才有值', () => {
    const doc = docOf(ID, '周报提纲');
    assert.deepEqual(entryOf(doc, null, T0 + 1), {
      requestId: ID, title: '周报提纲', createdAt: T0, deviceId: DEVICE,
      view: VIEW_PENDING, detail: DETAIL_PENDING, sessionId: ''
    });
    assert.deepEqual(entryOf(doc, ackDoc(), T0 + 1), {
      requestId: ID, title: '周报提纲', createdAt: T0, deviceId: DEVICE,
      view: VIEW_CREATED, detail: DETAIL_CREATED, sessionId: 'sess-1'
    });
    for (const ack of [
      ackDoc({ state: 'failed', sessionId: '', code: 'E_REQUEST_INVALID', message: '' }),
      ackDoc({ state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED' })
    ]) {
      assert.equal(entryOf(doc, ack, T0 + 1).sessionId, '', '非 created 不暴露 sessionId');
    }
    const cancelled = parseRequest(buildCancelledText(doc, DEVICE));
    assert.equal(entryOf(cancelled, null, T0 + 1).view, VIEW_CANCELLED);
    assert.equal(entryOf(cancelled, null, T0 + 1).sessionId, '');
    // b39：30 天前写的声明仍是 pending（平板不再自己判过期）。
    assert.equal(entryOf(doc, null, T0 + THIRTY_DAYS).view, VIEW_PENDING);
  });

  test('CR-25 entryOf：第 4 参 ackSource 只改 created 的 detail（b39 / D-3）', () => {
    assert.equal(DETAIL_CREATED_STALE, '电脑已创建；本机还没同步到，下拉刷新后出现在列表');
    const doc = docOf(ID, '周报提纲');
    const created = ackDoc();
    const failed = ackDoc({
      state: 'failed', sessionId: '', code: 'E_SESSION_PRESET_UNKNOWN', message: '电脑端没有 chat 会话模式，未创建会话'
    });
    const expired = ackDoc({ state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED' });
    const base = entryOf(doc, created, T0 + 1);
    // 3 参调用 = 今天的行为，逐字不变（这就是「省略第 4 参必须 byte-for-byte 相同」的断言）。
    assert.deepEqual(base, {
      requestId: ID, title: '周报提纲', createdAt: T0, deviceId: DEVICE,
      view: VIEW_CREATED, detail: DETAIL_CREATED, sessionId: 'sess-1'
    });
    // 对象来源 ⇒ 只换 detail，其余字段（含 sessionId）逐字不变。
    assert.deepEqual(entryOf(doc, created, T0 + 1, 'object'), { ...base, detail: DETAIL_CREATED_STALE });
    for (const source of ['', 'worktree']) {
      assert.deepEqual(entryOf(doc, created, T0 + 1, source), base, `来源「${source}」与 3 参完全一致`);
    }
    // 非 created 一律不受来源影响：失败 / 过期 / 无 ack 的 detail 与 3 参逐字相同。
    for (const ack of [failed, expired, null]) {
      for (const source of ['', 'worktree', 'object']) {
        assert.deepEqual(entryOf(doc, ack, T0 + 1, source), entryOf(doc, ack, T0 + 1));
      }
    }
    // 「逐字相同」的机器可读版本：3 参与传 '' 的 JSON 完全相等。
    assert.equal(JSON.stringify(entryOf(doc, created, T0 + 1)), JSON.stringify(entryOf(doc, created, T0 + 1, '')));
    // 已取消的行也不会因为来源变成「已创建」。
    const cancelled = parseRequest(buildCancelledText(doc, DEVICE));
    assert.deepEqual(entryOf(cancelled, null, T0 + 1, 'object'), entryOf(cancelled, null, T0 + 1));
  });

  test('CR-20 没有名额：6 条声明都算待建，名额 API 已删除（b39）', () => {
    // b39（docs/CHAT-DECLARATION.md §5）：一条声明不是「申请许可」，所以没有「最多 5 条」。
    // 旧的 CR-20 钉「第 6 条被拒绝」；现在钉**相反**的规则：6 条全部待建、没有任何拒绝函数。
    const ids = Array.from({ length: 6 }, (_v, index) => `cr-${String(index).padStart(16, '0')}`);
    const entriesOf = (count) => ids.slice(0, count).map((id) => entryOf(docOf(id, `题目-${id}`), null, T0 + 1));
    assert.equal(pendingCount([]), 0);
    assert.equal(pendingCount(entriesOf(4)), 4);
    assert.equal(pendingCount(entriesOf(5)), 5);
    assert.equal(pendingCount(entriesOf(6)), 6, '第 6 条也是合法声明（不再有名额）');
    // 已有结局的行不算待建：created / failed / expired(存储回执) / cancelled 都数 0。
    const settled = [
      entryOf(docOf(ids[0], '题目'), ackDoc({ requestId: ids[0] }), T0 + 1),
      entryOf(docOf(ids[1], '题目'), ackDoc({
        requestId: ids[1], state: 'failed', sessionId: '', code: 'E_REQUEST_INVALID', message: ''
      }), T0 + 1),
      entryOf(docOf(ids[2], '题目'), ackDoc({
        requestId: ids[2], state: 'expired', sessionId: '', code: 'E_REQUEST_EXPIRED'
      }), T0 + 1),
      entryOf(parseRequest(buildCancelledText(docOf(ids[3], '题目'), DEVICE)), null, T0 + 1)
    ];
    assert.deepEqual(settled.map((entry) => entry.view), [VIEW_CREATED, VIEW_FAILED, VIEW_EXPIRED, VIEW_CANCELLED]);
    assert.equal(pendingCount(settled), 0);
    // 非数组 / 空值不抛，也不假装有请求。
    for (const bad of [null, undefined, {}]) {
      assert.equal(pendingCount(bad), 0);
    }
    // 名额相关的导出确实消失了（静态 import 会直接抛，所以用命名空间查）。
    return import('../.build/model/chatRequest.js').then((mod) => {
      for (const gone of ['createRefusal', 'MAX_PENDING_REQUESTS', 'REFUSE_PENDING_CAP']) {
        assert.equal(gone in mod, false, `${gone} 必须已删除（声明没有名额）`);
      }
    });
  });

  test('CR-21 待建计数不受时间影响：同一批声明 30 天后仍是 6 条待建', () => {
    const ids = Array.from({ length: 6 }, (_v, index) => `cr-${String(index).padStart(16, '0')}`);
    const entries = ids.map((id) => entryOf(docOf(id, '题目'), null, T0 + 1));
    assert.equal(pendingCount(entries), 6);
    // 同一批行在 30 天后再算一遍：没有 TTL，就没有「过期让位」这回事。
    const later = ids.map((id) => entryOf(docOf(id, '题目'), null, T0 + THIRTY_DAYS));
    assert.equal(pendingCount(later), 6);
    assert.deepEqual(later.map((entry) => entry.view), entries.map((entry) => entry.view));
  });
});

describe('mod-app-chat-create：写口与页面的一次性守卫（评审 P2-9 / HANDOFF §8-⑤(i)）', () => {
  const STORE = readFileSync(join(ETS_ROOT, 'services', 'chatRequestStore.ets'), 'utf8');

  test('CR-22 平板写口只有两处（新建 / 取消），且从不构造 .ack.json 写目标', () => {
    const writes = STORE.match(/this\.writeRequestText\(/g) ?? [];
    assert.equal(writes.length, 2, `写调用必须恰好两处（create / cancel），实测 ${writes.length}`);
    // 写目标的唯一构造方式是「请求目录 + <id>.json」；ack 只能被读，绝不能被写。
    assert.equal(/writeRequestText\([^)]*ACK_SUFFIX/.test(STORE), false, '写目标不得拼出 ack 路径');
    // b39 起 ack 路径由 `model/chatAckRead.ackRelPathOf` 提供（本层不再自带 id 正则），
    // 但它只能出现在**读**侧、只出现一次，且绝不能被当成写目标 —— 比旧的「完全不出现」更具体。
    assert.equal(/ackPathOf\(/.test(STORE), false, 'store 不自己拼 ack 路径（委托 ackRelPathOf）');
    assert.equal((STORE.match(/ackRelPathOf\(/g) ?? []).length, 1, 'ack 路径只构造一次（readAck 里）');
    assert.equal(/writeRequestText\([^)]*ackRelPathOf/.test(STORE), false, 'ack 路径不得成为写目标');
    assert.match(STORE, /const tmp: string = `\$\{path\}\.tmp-\$\{Date\.now\(\)\}`;/, '写必须走 tmp + 回读 + rename');
    assert.match(STORE, /fs\.renameSync\(tmp, path\)/);
    // 反向：请求文件后缀只能是 `.json`，ack 后缀只出现在读侧。
    assert.match(STORE, /const REQUEST_SUFFIX: string = '\.json';/);
    // 读函数签名：b39 把返回类型从 `ChatAckDoc | null` 放宽成 `AckReadResult`（回执 + 来源），
    // 修复轮再加一个「本次刷新预算」参数（P3-3）；参数语义与「唯一的 ack 读函数」这条约束不变。
    assert.match(STORE, /private async readAck\(dir: string, id: string, budget: AckReadBudget\): Promise<AckReadResult>/,
      'ack 只有读函数');
  });

  test('CR-26 store 的回执读法：工作树优先、对象兜底，且端口只读不写（b39 / D-1）', () => {
    // 端口接线在 store 自己身上（单例构造处），页面一行未改。
    assert.match(STORE, /configureUpstreamAckRead\(port: AckReadPort \| null\): void/);
    assert.equal(
      STORE.includes('this.ackReadPort = (relPath: string): Promise<string> => this.readAckFromObjects(relPath);'),
      true, '默认端口必须在构造处接上（否则对象读法永远不会生效）');
    const portStart = STORE.indexOf('private async readAckFromObjects');
    const readStart = STORE.indexOf('private async readAck(');
    assert.notEqual(portStart, -1);
    assert.equal(portStart < readStart, true);
    const portBody = STORE.slice(portStart, readStart);
    // (a) 仓库没配好 ⇒ 什么都不做；(b) 桥没就绪 ⇒ 不等 10 秒预算，直接空串。
    assert.match(portBody, /const root: string = this\.repoRoot\(\);/, '端口必须先看仓库根');
    assert.match(portBody, /!this\.fileExists\(`\$\{root\}\/\.git`\)/, '没有 .git ⇒ 不碰桥');
    assert.match(portBody, /if \(!bridgeGitRunner\.available\(\)\) \{\s*return '';/, '桥没就绪 ⇒ 直接空串');
    // (b) showMain 优先、showHead 兜底；(c) 任何异常都吞成空串。
    assert.match(portBody, /const fromMain: string = await bridgeGitRunner\.showMain\(relPath\);/);
    assert.match(portBody, /return await bridgeGitRunner\.showHead\(relPath\);/);
    assert.equal(portBody.indexOf('showMain') < portBody.indexOf('showHead'), true, 'origin/main 优先，HEAD 兜底');
    assert.match(portBody, /catch \(error\) \{\s*return '';/, '端口异常必须吞成空串（fail-closed）');
    // 读序：先读工作树（与 b38 逐字相同），工作树没有可用文本时才问端口；两份文本交给 resolveAckText。
    const readBody = STORE.slice(readStart, STORE.indexOf('private prepareWriteDir'));
    assert.match(readBody, /worktreeText = fs\.readTextSync\(path\);/);
    assert.equal(readBody.indexOf('fs.readTextSync(path)') < readBody.indexOf('await port(relPath)'), true,
      '工作树必须优先于对象（今天的读法不许被绕过）');
    assert.match(readBody, /const relPath: string = ackRelPathOf\(id\);/);
    // P3-1：判据是「工作树那份**能解析**」，不是「文本非空」——半行文件不许挡住对象里的好回执。
    assert.match(readBody, /if \(worktreeAck !== null && worktreeAck\.requestId === id\) \{/);
    assert.equal(readBody.indexOf('worktreeAck = parseAck(worktreeText)') < readBody.indexOf('await port(relPath)'),
      true, '工作树必须先自己解析一次（P3-1）');
    // P3-3：对象读取受本次刷新预算约束（名额删掉后声明可以很多）。
    assert.match(STORE, /const MAX_OBJECT_ACK_READS: number = 32;/);
    assert.match(readBody, /budget\.remaining > 0/);
    assert.match(readBody, /budget\.remaining -= 1/);
    // P3-b：预算按环形窗口发放，起点每次刷新前移（否则列目录顺序固定时尾部行永远饿死）。
    assert.match(STORE, /const window: AckReadWindow = ackReadWindow\(names\.length, this\.ackReadCursor, MAX_OBJECT_ACK_READS\);/);
    assert.match(STORE, /this\.ackReadCursor = window\.next;/);
    assert.match(STORE, /const index: number = \(window\.start \+ step\) % names\.length;/);
    assert.match(readBody, /const resolved: ChatAckText = resolveAckText\(/);
    assert.match(STORE, /entryOf\(request, ackRead\.ack, nowMs, ackRead\.source\)/,
      '来源必须传给 entryOf（否则 D-3 的文案永远不会出现）');
    // 读法不得变成写：整份 store 里没有任何 checkout / reset / 额外写盘的动作。
    assert.equal(/\.checkout\(|\.resetHard\(|writeFileSync/.test(STORE), false,
      'store 不做 checkout / reset / 额外写盘');
  });

  test('CR-23 两个视图都不自己写盘：只有 store 决定请求字节', () => {
    for (const rel of ['pages/panes/CloudChatPane.ets', 'pages/Chats.ets']) {
      const src = readFileSync(join(ETS_ROOT, rel), 'utf8');
      assert.equal(/fileIo|@kit\.CoreFileKit|fs\.(open|write|rename|mkdir)/.test(src), false,
        `${rel} 不得自己写盘（写口只有 services/chatRequestStore）`);
      assert.match(src, /chatRequestStore\.create\(/, `${rel} 必须经 store 提交请求`);
    }
  });
});
