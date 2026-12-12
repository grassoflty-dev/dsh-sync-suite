// 「云端对话」纯逻辑层（`model/chatList.ts`）的单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatList.test.mjs
//
// 契约来源：`docs/CHAT-SYNC.md` §2.4（`index.jsonl` 只追加、同 id 取最后一行）、
// §2.3（`session.jsonl` 明文事件流）、`docs/RESEARCH-session-import.md` §3.2（事件行字段）。
// 断言里的文案逐字对应页面展示（「42 条消息」「未命名会话」），改文案就是改契约。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（与 pendingUploadDiagnosis.test.mjs 同一套解析钩子）：
// b40 起 chatList.js 会 import './chatDeclaration'，不补这个钩子 Node 直接 ERR_MODULE_NOT_FOUND。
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
  USER_MESSAGE_SOURCE_ALLOW,
  chatSummaryLine,
  filterBySegment,
  filterChatPreset,
  filterChats,
  formatChatTime,
  groupChatsByTime,
  isUserAuthoredSource,
  mergeDeclaredRows,
  parseChatIndex,
  parseDeclarationTexts,
  parseDeclarations,
  reconcileLocalTexts,
  sortChats,
  toMessages
} = await import('../.build/model/chatList.js');
// mod-chat-declaration：声明行的现状句是 b39 的逐字文案，只从模型拿（测试不另写一份）。
const { buildDeclarationText, DECLARED_DETAIL } = await import('../.build/model/chatDeclaration.js');

// ---------------------------------------------------------------- 测试数据

/** 一行合法的 index 投影（字段顺序无关，这里按文档顺序写）。 */
function indexLine(id, title, updatedAt, messageCount, sha256 = 'a'.repeat(64)) {
  return JSON.stringify({ id, title, updatedAt, messageCount, sha256 });
}

/** 事件行（`{type, seq, time, data}`，与 DSH session v4 同形）。 */
function eventLine(type, data, time = 1794126226642, seq = 1) {
  return JSON.stringify({ type, seq, time, data });
}

// ---------------------------------------------------------------- parseChatIndex

describe('parseChatIndex', () => {
  test('空串：没有条目、没有错误', () => {
    const result = parseChatIndex('');
    assert.equal(result.entries.length, 0);
    assert.equal(result.errors, 0);
  });

  test('空行 / 尾部换行不算坏行', () => {
    const text = [indexLine('s1', 'A', '2026-11-18T14:03:00+08:00', 2), '', '   ', ''].join('\n');
    const result = parseChatIndex(text);
    assert.equal(result.entries.length, 1);
    assert.equal(result.errors, 0);
  });

  test('单行：字段原样读出', () => {
    const result = parseChatIndex(indexLine('s1', '会话一', '2026-11-18T14:03:00+08:00', 42, 'f'.repeat(64)));
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].id, 's1');
    assert.equal(result.entries[0].title, '会话一');
    assert.equal(result.entries[0].updatedAt, '2026-11-18T14:03:00+08:00');
    assert.equal(result.entries[0].messageCount, 42);
    assert.equal(result.entries[0].sha256, 'f'.repeat(64));
  });

  test('只追加：同 id 多行取最后一行（标题 / 条数 / sha 都取最后一行）', () => {
    const text = [
      indexLine('s1', '旧标题', '2026-11-18T10:00:00+08:00', 5, 'a'.repeat(64)),
      indexLine('s1', '新标题', '2026-11-18T14:03:00+08:00', 42, 'b'.repeat(64))
    ].join('\n');
    const result = parseChatIndex(text);
    assert.equal(result.entries.length, 1, '同一个 id 只产出一条');
    assert.equal(result.entries[0].title, '新标题');
    assert.equal(result.entries[0].messageCount, 42);
    assert.equal(result.entries[0].sha256, 'b'.repeat(64));
  });

  test('只追加：取最后一行而不是「updatedAt 最大」，行序即追加序', () => {
    const text = [
      indexLine('s1', '较新时间但先写', '2026-11-18T23:00:00+08:00', 9),
      indexLine('s1', '较旧时间但后写', '2026-11-18T01:00:00+08:00', 3)
    ].join('\n');
    const entries = parseChatIndex(text).entries;
    assert.equal(entries[0].title, '较旧时间但后写');
    assert.equal(entries[0].messageCount, 3);
  });

  test('坏行计数：JSON 解析失败', () => {
    const text = [indexLine('s1', 'A', '2026-11-18T14:03:00+08:00', 1), '{不是 JSON'].join('\n');
    const result = parseChatIndex(text);
    assert.equal(result.errors, 1);
    assert.equal(result.entries.length, 1, '坏行不影响合法行');
  });

  test('坏行计数：合法 JSON 但不是对象（数字 / null）', () => {
    const result = parseChatIndex(['123', 'null', '[]'].join('\n'));
    assert.equal(result.errors, 3);
    assert.equal(result.entries.length, 0);
  });

  test('坏行计数：缺 id 的行算坏行', () => {
    const result = parseChatIndex([JSON.stringify({ title: '没有 id' }), indexLine('s2', 'B', '', 0)].join('\n'));
    assert.equal(result.errors, 1);
    assert.equal(result.entries.length, 1);
  });

  test('标题缺失回落「未命名会话」；messageCount 非法回落 0', () => {
    const result = parseChatIndex(
      [JSON.stringify({ id: 's1', updatedAt: '2026-11-18T14:03:00+08:00' }),
        JSON.stringify({ id: 's2', title: 'B', messageCount: -5 }),
        JSON.stringify({ id: 's3', title: 'C', messageCount: 'x' })].join('\n')
    );
    assert.equal(result.entries.length, 3);
    assert.equal(result.entries[0].title, '未命名会话');
    assert.equal(result.entries[0].messageCount, 0);
    assert.equal(result.entries[1].messageCount, 0);
    assert.equal(result.entries[2].messageCount, 0);
  });

  test('多个 id：保持首次出现顺序（排序交给 sortChats）', () => {
    const text = [
      indexLine('s2', 'B', '2026-11-18T09:00:00+08:00', 1),
      indexLine('s1', 'A', '2026-11-18T10:00:00+08:00', 1),
      indexLine('s2', 'B2', '2026-11-18T11:00:00+08:00', 2)
    ].join('\n');
    const ids = parseChatIndex(text).entries.map((entry) => entry.id);
    assert.deepEqual(ids, ['s2', 's1']);
  });

  test('CRLF 换行同样可解析', () => {
    const text = `${indexLine('s1', 'A', '2026-11-18T14:03:00+08:00', 1)}\r\n${indexLine('s2', 'B', '', 0)}\r\n`;
    const result = parseChatIndex(text);
    assert.equal(result.entries.length, 2);
    assert.equal(result.errors, 0);
  });

  test('坏输入不抛：undefined / null / 纯空白', () => {
    assert.doesNotThrow(() => parseChatIndex(undefined));
    assert.doesNotThrow(() => parseChatIndex(null));
    assert.equal(parseChatIndex(undefined).entries.length, 0);
    assert.equal(parseChatIndex('   \n  \n').entries.length, 0);
  });

  // mod-home-entries：additive `kind` 字段的读侧兼容（`docs/CLOUD-CHAT-AND-DOTS.md` §3）。
  test('kind 读侧默认：历史行（缺 kind）与存储侧 kind:"chat" 都归一为 cloud（不重写文件）', () => {
    const lines = [
      JSON.stringify({ id: 'legacy', title: 'A', updatedAt: '', messageCount: 0, sha256: '' }),
      JSON.stringify({ id: 'named-chat', title: 'B', updatedAt: '', messageCount: 0, sha256: '', kind: 'chat' }),
      JSON.stringify({ id: 'empty-kind', title: 'C', updatedAt: '', messageCount: 0, sha256: '', kind: '' }),
      JSON.stringify({ id: 'unknown-kind', title: 'D', updatedAt: '', messageCount: 0, sha256: '', kind: 'weird' })
    ].join('\n');
    const entries = parseChatIndex(lines).entries;
    assert.equal(entries.length, 4);
    for (const entry of entries) {
      assert.equal(entry.kind, 'cloud', `${entry.id} 应读侧回落 cloud`);
    }
  });

  test('kind=dots 被读出；大小写 / 首尾空白容错；只取同 id 最后一行的 kind', () => {
    const lines = [
      JSON.stringify({ id: 'd1', title: 'Dots', updatedAt: '', messageCount: 0, sha256: '', kind: 'dots' }),
      JSON.stringify({ id: 'd2', title: 'Dots2', updatedAt: '', messageCount: 0, sha256: '', kind: ' DoTs ' }),
      JSON.stringify({ id: 's1', title: '旧', updatedAt: '', messageCount: 0, sha256: '', kind: 'dots' }),
      JSON.stringify({ id: 's1', title: '新', updatedAt: '', messageCount: 0, sha256: '', kind: 'chat' })
    ].join('\n');
    const byId = new Map(parseChatIndex(lines).entries.map((entry) => [entry.id, entry.kind]));
    assert.equal(byId.get('d1'), 'dots');
    assert.equal(byId.get('d2'), 'dots', '首尾空白 + 大小写都应识别为 dots');
    assert.equal(byId.get('s1'), 'cloud', '同 id 取最后一行，其 kind=chat 归 cloud');
  });
});

// ---------------------------------------------------------------- toMessages

describe('toMessages', () => {
  test('user/message：content 是 string', () => {
    const parsed = toMessages(eventLine('user/message', { content: '帮我看下这个报错' }));
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].role, 'user');
    assert.equal(parsed.messages[0].text, '帮我看下这个报错');
    assert.equal(parsed.skipped, 0);
  });

  test('user/message：content 是 [{type:"text",text}] 数组', () => {
    const parsed = toMessages(
      eventLine('user/message', { content: [{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }] })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text, '第一段\n第二段', '多段 text 用换行拼接');
  });

  test('user/message：数组里的非 text 段（图片）被跳过', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: [{ type: 'image', mediaType: 'image/png' }, { type: 'text', text: '只有这段要' }]
      })
    );
    assert.equal(parsed.messages[0].text, '只有这段要');
  });

  test('assistant/message：走 data.message.content（数组形态）', () => {
    const parsed = toMessages(
      eventLine('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] } })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].role, 'assistant');
    assert.equal(parsed.messages[0].text, '好的');
  });

  test('assistant/message：没有 message 时回落 data.content（string 形态）', () => {
    const parsed = toMessages(eventLine('assistant/message', { content: '直接给正文' }));
    assert.equal(parsed.messages[0].role, 'assistant');
    assert.equal(parsed.messages[0].text, '直接给正文');
  });

  test('tool/call：压成一行「🔧 <name>」，带 toolName、不带参数', () => {
    const parsed = toMessages(
      eventLine('tool/call', { callId: 'call_1', name: 'pwsh', arguments: '{"command":"rm -rf /tmp/x"}' })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].role, 'tool');
    assert.equal(parsed.messages[0].text, '🔧 pwsh');
    assert.equal(parsed.messages[0].toolName, 'pwsh');
    assert.ok(!parsed.messages[0].text.includes('rm -rf'), '参数不得出现在摘要里');
  });

  test('tool/call：缺 name 回落「未知工具」', () => {
    const parsed = toMessages(eventLine('tool/call', { callId: 'call_2' }));
    assert.equal(parsed.messages[0].text, '🔧 未知工具');
    assert.equal(parsed.messages[0].toolName, '未知工具');
  });

  test('user / assistant / tool 的先后顺序 = 行序（不重排）', () => {
    const text = [
      eventLine('user/message', { content: '问' }, 1000, 1),
      eventLine('tool/call', { name: 'read' }, 2000, 2),
      eventLine('assistant/message', { content: '答' }, 3000, 3)
    ].join('\n');
    const roles = toMessages(text).messages.map((message) => message.role);
    assert.deepEqual(roles, ['user', 'tool', 'assistant']);
  });

  test('usage 事件被跳过并计入 skipped', () => {
    const parsed = toMessages(eventLine('usage', { inputTokens: 10, outputTokens: 20 }));
    assert.equal(parsed.messages.length, 0);
    assert.equal(parsed.skipped, 1);
  });

  test('tool/result 不渲染（只有调用留一行）', () => {
    const parsed = toMessages(eventLine('tool/result', { message: { role: 'tool', content: '一大段输出' } }));
    assert.equal(parsed.messages.length, 0);
    assert.equal(parsed.skipped, 1);
  });

  test('坏行计数：非法 JSON 只 skipped++', () => {
    const text = [eventLine('user/message', { content: '正常' }), 'not json at all'].join('\n');
    const parsed = toMessages(text);
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.skipped, 1);
  });

  test('空行不计入 skipped', () => {
    const text = ['', eventLine('user/message', { content: '有内容' }), '', '  '].join('\n');
    const parsed = toMessages(text);
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.skipped, 0);
  });

  test('内容为空的消息记为 skipped（不产出空行气泡）', () => {
    const parsed = toMessages(eventLine('user/message', { content: '   ' }));
    assert.equal(parsed.messages.length, 0);
    assert.equal(parsed.skipped, 1);
  });

  // b59 RETARGET（唯一允许改的既有断言）：原来这条钉的是缺陷行为 —— `system/message` 被映射成
  // `role:"system"` 一行并在详情页渲染，等于把 DSH 的完整系统提示词给终端用户看（真机 seq=10，3035 字符）。
  // 新规则：`system/message` 是内部指令，读侧一行都不产出，只 `skipped++`。
  test('system/message → 不进用户可见转录（内部提示词）', () => {
    const parsed = toMessages(eventLine('system/message', { content: '系统提醒' }));
    assert.equal(parsed.messages.length, 0, 'system/message 不产出任何行（更不产出 role:"system"）');
    assert.equal(parsed.skipped, 1, '丢弃计入 skipped');
  });

  // b59 纵深防御：导出侧正在加固，但**已经发布/提交**的转录里仍然带推理块与合成记录，
  // 所以读侧必须自己拒绝渲染（下面这些断言在修复前是红的）。
  test('assistant/message：[reasoning, text] → 只渲染 text 段，推理不出现在行文本里', () => {
    const parsed = toMessages(
      eventLine('assistant/message', {
        message: {
          role: 'assistant',
          content: [{ type: 'reasoning', text: 'R' }, { type: 'text', text: 'A' }]
        }
      })
    );
    assert.equal(parsed.messages.length, 1, '只产出一条助手行');
    assert.equal(parsed.messages[0].role, 'assistant');
    assert.equal(parsed.messages[0].text, 'A', '正文等于 text 段，推理不前置');
    assert.ok(!parsed.messages[0].text.includes('R'), '推理文字不得出现在正文里');
  });

  test('assistant/message：只有 reasoning + tool-call（无 text 段）→ 不产出助手行，计 skipped', () => {
    const parsed = toMessages(
      eventLine('assistant/message', {
        message: {
          role: 'assistant',
          content: [{ type: 'reasoning', text: 'R' }, { type: 'tool-call', name: 'read' }]
        }
      })
    );
    assert.equal(parsed.messages.length, 0, '没有 text 段就不产出助手行（真机 seq=15 的形态）');
    assert.equal(parsed.skipped, 1);
  });

  test('user/message：data.source.kind = runtime-context → 不进转录（合成运行期上下文）', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: [{ type: 'text', text: '<system-reminder>…Current working directory…' }],
        source: { kind: 'runtime-context' }
      })
    );
    assert.equal(parsed.messages.length, 0, '合成记录不是用户说的话，不画用户气泡');
    assert.equal(parsed.skipped, 1);
  });

  test('user/message：data.source.kind = user → 照常渲染', () => {
    const parsed = toMessages(
      eventLine('user/message', { content: '真人说的话', source: { kind: 'user' } })
    );
    assert.equal(parsed.messages.length, 1, '白名单内的 user 来源不受影响');
    assert.equal(parsed.messages[0].role, 'user');
    assert.equal(parsed.messages[0].text, '真人说的话');
    assert.equal(parsed.skipped, 0);
  });

  // b59 P2-2：黑名单只挡 runtime-context 一种；真实会话普查到的其余合成 kind 也必须挡掉
  // （skill-catalog / time-context / schedule / agent-instructions …），只有 user 能变成「我」的气泡。
  test('user/message：data.source.kind = skill-catalog → 不进转录（技能目录是注入上下文）', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: '技能目录正文',
        source: { kind: 'skill-catalog' }
      })
    );
    assert.equal(parsed.messages.length, 0, '技能目录不是用户说的话，不画用户气泡');
    assert.equal(parsed.skipped, 1);
  });

  test('user/message：source:{}（对象但没有 kind）→ 不进转录（来源不明 fail-closed）', () => {
    const parsed = toMessages(
      eventLine('user/message', { content: '来源不明的正文', source: {} })
    );
    assert.equal(parsed.messages.length, 0, '缺 kind 的对象来源按白名单丢弃');
    assert.equal(parsed.skipped, 1);
  });

  test('user/message：data.source.kind = " user "（带空格）→ 照常渲染（trim 后命中白名单）', () => {
    const parsed = toMessages(
      eventLine('user/message', { content: '真人说的话', source: { kind: ' user ' } })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text, '真人说的话');
    assert.equal(parsed.skipped, 0);
  });

  test('user/message：未知合成 kind（future-synthetic-kind）→ 不进转录', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: '未来的合成上下文',
        source: { kind: 'future-synthetic-kind' }
      })
    );
    assert.equal(parsed.messages.length, 0, '未知来源默认不可见：要可见必须显式改白名单');
    assert.equal(parsed.skipped, 1);
  });

  test('user/message：kind = "USER"（大小写不同）→ 不进转录（白名单大小写敏感）', () => {
    const parsed = toMessages(
      eventLine('user/message', { content: '大小写陷阱', source: { kind: 'USER' } })
    );
    assert.equal(parsed.messages.length, 0);
    assert.equal(parsed.skipped, 1);
  });

  test('assistant/message：data.content 回落路径同样只拼 text 段（无 data.message）', () => {
    const parsed = toMessages(
      eventLine('assistant/message', {
        content: [{ type: 'reasoning', text: 'R' }, { type: 'text', text: 'A' }]
      })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text, 'A');
    assert.ok(!parsed.messages[0].text.includes('R'));
  });

  test('[text, image] 混合数组：只拼 text 段（图片段不参与）', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: [{ type: 'text', text: '看这张图' }, { type: 'image', mediaType: 'image/png' }]
      })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text, '看这张图');
  });

  test('string content 仍然原样渲染（新规则不影响旧形态）', () => {
    const parsed = toMessages(
      eventLine('assistant/message', { content: '直接给正文', source: { kind: 'assistant' } })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text, '直接给正文');
  });

  test('developer/message 等其它 *​/message → role other（不丢内容、不假装助手）', () => {
    const parsed = toMessages(eventLine('developer/message', { content: '开发说明' }));
    assert.equal(parsed.messages[0].role, 'other');
    assert.equal(parsed.messages[0].text, '开发说明');
  });

  test('header 行（type:"session"）与 turn/start 被跳过', () => {
    const text = [
      JSON.stringify({ type: 'session', version: 4, id: 'session-1', createdAt: 1794126226642 }),
      eventLine('turn/start', { turn: 1 })
    ].join('\n');
    const parsed = toMessages(text);
    assert.equal(parsed.messages.length, 0);
    assert.equal(parsed.skipped, 2);
  });

  test('time（Unix 毫秒）→ at 是 ISO 8601', () => {
    const parsed = toMessages(eventLine('user/message', { content: 'x' }, Date.UTC(2026, 10, 18, 6, 3, 0)));
    assert.equal(parsed.messages[0].at, '2026-11-18T06:03:00.000Z');
  });

  test('缺 time → at 为空串（不是 undefined）', () => {
    const parsed = toMessages(JSON.stringify({ type: 'user/message', data: { content: 'x' } }));
    assert.equal(parsed.messages[0].at, '');
  });

  test('坏输入不抛：空串 / undefined / 顶层不是对象', () => {
    assert.doesNotThrow(() => toMessages(''));
    assert.doesNotThrow(() => toMessages(undefined));
    assert.equal(toMessages('').messages.length, 0);
    assert.equal(toMessages('42\n"str"').messages.length, 0);
    assert.equal(toMessages('42\n"str"').skipped, 2);
  });

  // b60：已完成投递的行携带 `data.source.rpcId`（= 平板发送时铸的 tp-id，是 host 原生
  // 「乐观消息 ↔ 落盘消息」的对账键）；解析器只在白名单通过且 rpcId 是非空字符串时把它
  // 原样带成 `promptId`，其余一切形状都不带这个字段。白名单口径本身不变（parity 测试另钉）。
  test('b60 promptId：source={kind:"user",rpcId} → promptId 原样带出（逐字，不 trim）', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: '已送达的话',
        source: { kind: 'user', rpcId: 'tp-0123456789abcdef' }
      })
    );
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].promptId, 'tp-0123456789abcdef');
    assert.equal(parsed.messages[0].text, '已送达的话');
    assert.equal(parsed.skipped, 0);
    const padded = toMessages(
      eventLine('user/message', {
        content: '带空格的键',
        source: { kind: 'user', rpcId: ' tp-0123456789abcdef ' }
      })
    );
    assert.equal(padded.messages[0].promptId, ' tp-0123456789abcdef ', 'trim 只用于判空，值逐字保留');
  });

  test('b60 promptId：无 rpcId / 非字符串 / 空 / 纯空白 / 非对象 source → promptId 缺席（仍渲染）', () => {
    const cases = [
      { kind: 'user' },
      { kind: 'user', rpcId: 42 },
      { kind: 'user', rpcId: null },
      { kind: 'user', rpcId: ['tp-0123456789abcdef'] },
      { kind: 'user', rpcId: '' },
      { kind: 'user', rpcId: '   ' },
      'user'
    ];
    for (const source of cases) {
      const parsed = toMessages(eventLine('user/message', { content: '照常显示', source }));
      assert.equal(parsed.messages.length, 1, `source=${JSON.stringify(source)} 仍应渲染`);
      assert.equal(parsed.messages[0].promptId, undefined, `source=${JSON.stringify(source)} 不得带 promptId`);
      assert.ok(!('promptId' in parsed.messages[0]), '字段应缺席，而不是写成 undefined');
    }
  });

  test('b60 promptId：合成来源 kind 带 rpcId → 整行按白名单丢弃，不泄漏 promptId', () => {
    const parsed = toMessages(
      eventLine('user/message', {
        content: '合成上下文',
        source: { kind: 'runtime-context', rpcId: 'tp-0123456789abcdef' }
      })
    );
    assert.equal(parsed.messages.length, 0, '白名单之外的来源不因带 rpcId 而放行');
    assert.equal(parsed.skipped, 1);
  });

  test('b60 promptId：无 source 的旧行 → 照常渲染、promptId 缺席', () => {
    const parsed = toMessages(eventLine('user/message', { content: '旧转录的话' }));
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text, '旧转录的话');
    assert.equal(parsed.messages[0].promptId, undefined);
    assert.ok(!('promptId' in parsed.messages[0]), '旧行不带 promptId 字段');
  });
});

// ---------------------------------------------------------------- user/message 来源白名单

// b59 P2-2：导出侧与读侧必须共用**同一条**命名白名单（另一条车道会加跨树一致性测试，
// 这里只锁读侧谓词本身的语义：只有 `user` 是真人打的字）。
describe('isUserAuthoredSource（user/message 来源白名单）', () => {
  test('白名单只有 user 一个字面量（加成员必须是显式决定）', () => {
    assert.deepEqual(USER_MESSAGE_SOURCE_ALLOW, ['user']);
  });

  test('source 缺失 / null / 非对象 → true（旧转录不写 source，不能整段丢）', () => {
    assert.equal(isUserAuthoredSource(undefined), true);
    assert.equal(isUserAuthoredSource(null), true);
    assert.equal(isUserAuthoredSource('runtime-context'), true, '非对象不是合成标记形状，按无标记处理');
  });

  test('对象但 kind 不是字符串（含缺字段）→ false（fail-closed）', () => {
    assert.equal(isUserAuthoredSource({}), false);
    assert.equal(isUserAuthoredSource({ kind: null }), false);
    assert.equal(isUserAuthoredSource({ kind: 42 }), false);
    assert.equal(isUserAuthoredSource({ kind: ['user'] }), false, '数组 kind 不是字符串');
  });

  test('kind = user / " user " → true；其他大小写与未知 kind → false', () => {
    assert.equal(isUserAuthoredSource({ kind: 'user' }), true);
    assert.equal(isUserAuthoredSource({ kind: ' user ' }), true);
    assert.equal(isUserAuthoredSource({ kind: 'USER' }), false);
    assert.equal(isUserAuthoredSource({ kind: 'runtime-context' }), false);
    assert.equal(isUserAuthoredSource({ kind: 'skill-catalog' }), false);
    assert.equal(isUserAuthoredSource({ kind: 'future-synthetic-kind' }), false);
  });
});

// ---------------------------------------------------------------- sortChats

/** 三条用于排序的投影。 */
const SORT_INPUT = [
  { id: 'a', title: 'banana', updatedAt: '2026-11-18T10:00:00+08:00', messageCount: 1, sha256: '' },
  { id: 'b', title: 'Apple', updatedAt: '2026-11-18T12:00:00+08:00', messageCount: 2, sha256: '' },
  { id: 'c', title: 'cherry', updatedAt: '2026-11-18T11:00:00+08:00', messageCount: 3, sha256: '' }
];

describe('sortChats', () => {
  test('updated 模式：新的在前', () => {
    const ids = sortChats(SORT_INPUT, 'updated').map((entry) => entry.id);
    assert.deepEqual(ids, ['b', 'c', 'a']);
  });

  test('title 模式：小写字典序（大小写不敏感）', () => {
    const ids = sortChats(SORT_INPUT, 'title').map((entry) => entry.id);
    assert.deepEqual(ids, ['b', 'a', 'c'], 'Apple → banana → cherry');
  });

  test('updated 相同：保持输入顺序（稳定）', () => {
    const same = [
      { id: 'first', title: 'x', updatedAt: '2026-11-18T10:00:00+08:00', messageCount: 0, sha256: '' },
      { id: 'second', title: 'y', updatedAt: '2026-11-18T10:00:00+08:00', messageCount: 0, sha256: '' },
      { id: 'third', title: 'z', updatedAt: '2026-11-18T10:00:00+08:00', messageCount: 0, sha256: '' }
    ];
    assert.deepEqual(
      sortChats(same, 'updated').map((entry) => entry.id),
      ['first', 'second', 'third']
    );
  });

  test('标题相同：保持输入顺序（稳定）', () => {
    const same = [
      { id: 's1', title: '同名', updatedAt: '2026-11-18T10:00:00+08:00', messageCount: 0, sha256: '' },
      { id: 's2', title: '同名', updatedAt: '2026-11-18T09:00:00+08:00', messageCount: 0, sha256: '' }
    ];
    assert.deepEqual(
      sortChats(same, 'title').map((entry) => entry.id),
      ['s1', 's2']
    );
  });

  test('时间解析不到的排最后（不因为一条坏数据打乱顺序）', () => {
    const mixed = [
      { id: 'bad', title: 'x', updatedAt: '不是时间', messageCount: 0, sha256: '' },
      { id: 'old', title: 'y', updatedAt: '2026-11-01T10:00:00+08:00', messageCount: 0, sha256: '' },
      { id: 'new', title: 'z', updatedAt: '2026-11-18T10:00:00+08:00', messageCount: 0, sha256: '' }
    ];
    assert.deepEqual(
      sortChats(mixed, 'updated').map((entry) => entry.id),
      ['new', 'old', 'bad']
    );
  });

  test('不改入参（返回新数组）', () => {
    const before = SORT_INPUT.map((entry) => entry.id);
    sortChats(SORT_INPUT, 'title');
    assert.deepEqual(SORT_INPUT.map((entry) => entry.id), before);
  });

  test('空数组 / 坏输入不抛', () => {
    assert.deepEqual(sortChats([], 'updated'), []);
    assert.doesNotThrow(() => sortChats(undefined, 'updated'));
    assert.equal(sortChats(undefined, 'title').length, 0);
  });
});

// ---------------------------------------------------------------- groupChatsByTime（b63b 时间分组）
//
// demo 事实（docs/CHAT-DEMO-INTEGRATION.md:264 §9.1）：按时间分组（今天 / 昨天 /
// 7 天内 / 30 天内），组标题 + 行。更早 / 时间未知是 §9 未写尾桶的本批决定（见
// chatList.ts 中 groupChatsByTime 的注释），不冒充 demo 标签。

/** 分组用的投影行（只填分组会读的字段，形状与 parseChatIndex 产出一致）。 */
function groupEntry(id, updatedAt) {
  return { id: id, title: id, updatedAt: updatedAt, messageCount: 0, sha256: '' };
}

/** 固定「现在」：本机本地 2026-11-18 00:30（刚过午夜，专戳日历日边界而非 24 小时滚动窗）。 */
const GROUP_NOW = new Date(2026, 10, 18, 0, 30, 0, 0).getTime();

/** 取分组标签序列（组顺序断言用）。 */
function groupLabels(groups) {
  return groups.map((group) => group.label);
}

/** 摊平所有组的行 id（集合相等断言用：组标题不是行，不得混入）。 */
function flatGroupIds(groups) {
  const ids = [];
  for (const group of groups) {
    for (const chat of group.chats) {
      ids.push(chat.id);
    }
  }
  return ids;
}

describe('groupChatsByTime', () => {
  test('b63b 标签与顺序逐字照 demo §9：今天 / 昨天 / 7 天内 / 30 天内（+ 尾桶 更早 / 时间未知）', () => {
    const groups = groupChatsByTime([
      groupEntry('older', '2026-10-18T12:00'),
      groupEntry('today', '2026-11-18T00:05'),
      groupEntry('unknown', ''),
      groupEntry('yesterday', '2026-11-17T12:00'),
      groupEntry('within7', '2026-11-16T12:00'),
      groupEntry('within30', '2026-10-19T12:00')
    ], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天', '昨天', '7 天内', '30 天内', '更早', '时间未知']);
    assert.deepEqual(groups.map((group) => group.key),
      ['today', 'yesterday', 'last7', 'last30', 'older', 'unknown']);
  });

  test('b63b 日历日边界：00:30 的「现在」下，昨晚 23:59 是昨天而非今天（不按 24 小时滚动）', () => {
    const groups = groupChatsByTime([
      groupEntry('today-start', '2026-11-18T00:00'),
      groupEntry('before-midnight', '2026-11-17T23:59'),
      groupEntry('just-now', '2026-11-18T00:29')
    ], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天', '昨天']);
    assert.deepEqual(groups[0].chats.map((chat) => chat.id), ['today-start', 'just-now']);
    assert.deepEqual(groups[1].chats.map((chat) => chat.id), ['before-midnight']);
  });

  test('b63b 7 天 / 30 天边界：恰好 7 天前还在「7 天内」，第 8 天起进「30 天内」；恰好 30 天前还在「30 天内」，第 31 天进「更早」', () => {
    const groups = groupChatsByTime([
      groupEntry('diff2', '2026-11-16T12:00'),
      groupEntry('diff7', '2026-11-11T12:00'),
      groupEntry('diff8', '2026-11-10T12:00'),
      groupEntry('diff30', '2026-10-19T12:00'),
      groupEntry('diff31', '2026-10-18T12:00')
    ], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['7 天内', '30 天内', '更早']);
    assert.deepEqual(groups[0].chats.map((chat) => chat.id), ['diff2', 'diff7']);
    assert.deepEqual(groups[1].chats.map((chat) => chat.id), ['diff8', 'diff30']);
    assert.deepEqual(groups[2].chats.map((chat) => chat.id), ['diff31']);
  });

  test('b63b 带时区标记按 formatChatTime 同口径换算本机本地日（构造于本地日，任意机器时区都成立）', () => {
    // 本地 2026-11-18 00:30 的真实时刻写成 Z：东八区时 UTC 日是前一天，分组仍须按本地日 = 今天，
    // 且与 formatChatTime 显示的本地日期一致（那正是 §9 分组标题要对齐的口径）。
    const zonedNow = new Date(2026, 10, 18, 0, 30, 0, 0);
    const zonedToday = zonedNow.toISOString();
    assert.equal(formatChatTime(zonedToday).slice(0, 10), '2026-11-18');
    const zonedYesterday = new Date(2026, 10, 17, 12, 0, 0, 0).toISOString();
    const groups = groupChatsByTime([
      groupEntry('zoned-today', zonedToday),
      groupEntry('zoned-yesterday', zonedYesterday),
      groupEntry('wall-today', '2026-11-18T14:03')
    ], zonedNow.getTime());
    assert.deepEqual(groupLabels(groups), ['今天', '昨天']);
    assert.deepEqual(groups[0].chats.map((chat) => chat.id), ['zoned-today', 'wall-today']);
    assert.deepEqual(groups[1].chats.map((chat) => chat.id), ['zoned-yesterday']);
  });

  test('b63b 未带时区标记取墙钟日期本身（与 formatChatTime 原样展示同口径）', () => {
    // now 取本地 2026-11-18 中午；墙钟 2026-11-17T23:59 无论机器在哪个时区都应是昨天。
    const noon = new Date(2026, 10, 18, 12, 0, 0, 0).getTime();
    const groups = groupChatsByTime([
      groupEntry('wall-yesterday', '2026-11-17T23:59'),
      groupEntry('wall-today', '2026-11-18T00:01')
    ], noon);
    assert.deepEqual(groupLabels(groups), ['今天', '昨天']);
    assert.deepEqual(groups[0].chats.map((chat) => chat.id), ['wall-today']);
    assert.deepEqual(groups[1].chats.map((chat) => chat.id), ['wall-yesterday']);
  });

  test('b63b 组内顺序 = 输入顺序（不重排）：组按 demo 顺序出，行按传入次序留', () => {
    const groups = groupChatsByTime([
      groupEntry('older-1', '2026-09-01T12:00'),
      groupEntry('today-early', '2026-11-18T00:05'),
      groupEntry('today-later', '2026-11-18T00:20'),
      groupEntry('yesterday-1', '2026-11-17T08:00'),
      groupEntry('older-2', '2026-08-01T12:00')
    ], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天', '昨天', '更早']);
    assert.deepEqual(groups[0].chats.map((chat) => chat.id), ['today-early', 'today-later'],
      '输入里 00:05 在 00:20 之前，分组不得改序');
    assert.deepEqual(groups[2].chats.map((chat) => chat.id), ['older-1', 'older-2']);
  });

  test('b63b 未来时间戳进「今天」（钳到首桶，不新造 demo 以外的「未来」标签，也不丢行）', () => {
    const groups = groupChatsByTime([
      groupEntry('tomorrow', '2026-11-19T00:00'),
      groupEntry('far-future', '2027-01-01T00:00'),
      groupEntry('today', '2026-11-18T00:10')
    ], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天']);
    assert.deepEqual(groups[0].chats.map((chat) => chat.id), ['tomorrow', 'far-future', 'today']);
  });

  test('b63b 缺失 / 非法时间进尾桶「时间未知」（与摘要 时间未知 同一词表），不抛', () => {
    const groups = groupChatsByTime([
      groupEntry('empty', ''),
      groupEntry('garbage', '不是时间'),
      groupEntry('bad-wall', '2026-13-40T99:99'),
      { id: 'missing', title: 'missing', messageCount: 0, sha256: '' },
      groupEntry('today', '2026-11-18T00:10')
    ], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天', '时间未知']);
    assert.deepEqual(groups[1].chats.map((chat) => chat.id),
      ['empty', 'garbage', 'bad-wall', 'missing']);
  });

  test('b63b 空输入 → []；无成员的组省略（只出现非空组）', () => {
    assert.deepEqual(groupChatsByTime([], GROUP_NOW), []);
    const groups = groupChatsByTime([groupEntry('only-today', '2026-11-18T00:10')], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天'], '其余桶无行即不出现，组标题不得空挂');
  });

  test('b63b 坏入参不抛：非数组 → []，数组里的空行跳过', () => {
    assert.deepEqual(groupChatsByTime(undefined, GROUP_NOW), []);
    assert.deepEqual(groupChatsByTime(null, GROUP_NOW), []);
    const groups = groupChatsByTime([null, groupEntry('today', '2026-11-18T00:10'), undefined], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天']);
    assert.deepEqual(flatGroupIds(groups), ['today']);
  });

  test('b63b 摊平集合与输入严格相等（按桶序）：已按 updated 倒序的输入摊平后次序不变、每行恰好一次', () => {
    const sorted = [
      groupEntry('s-today', '2026-11-18T00:20'),
      groupEntry('s-yesterday', '2026-11-17T20:00'),
      groupEntry('s-7', '2026-11-15T12:00'),
      groupEntry('s-30', '2026-11-01T12:00'),
      groupEntry('s-older', '2026-09-01T12:00'),
      groupEntry('s-unknown', '')
    ];
    const groups = groupChatsByTime(sorted, GROUP_NOW);
    assert.deepEqual(flatGroupIds(groups), sorted.map((entry) => entry.id));
    assert.equal(flatGroupIds(groups).length, sorted.length);
  });

  test('b63b 重复行原样保留（不去重）：同 id 两次进同一组两次', () => {
    const dup = groupEntry('dup', '2026-11-18T00:10');
    const groups = groupChatsByTime([dup, dup], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天']);
    assert.equal(groups[0].chats.length, 2);
    assert.equal(groups[0].chats[0], dup);
    assert.equal(groups[0].chats[1], dup);
  });

  test('b63b 声明行与导出行同口径分组（declared 的 updatedAt 来自 createdAt）', () => {
    const declaredToday = mergeDeclaredRows([], [
      { id: 'tab-decl-today', title: '今', kind: 'chat', createdAt: new Date(2026, 10, 18, 9, 0, 0, 0).getTime() }
    ]);
    const declaredBad = mergeDeclaredRows([], [
      { id: 'tab-decl-bad', title: '坏', kind: 'dots', createdAt: Number.NaN }
    ]);
    const groups = groupChatsByTime([...declaredToday, ...declaredBad], GROUP_NOW);
    assert.deepEqual(groupLabels(groups), ['今天', '时间未知']);
    assert.deepEqual(flatGroupIds(groups), ['tab-decl-today', 'tab-decl-bad']);
  });

  test('b63b 纯函数：不改入参，组的 chats 是新数组', () => {
    const input = [
      groupEntry('today', '2026-11-18T00:10'),
      groupEntry('yesterday', '2026-11-17T12:00')
    ];
    const before = input.map((entry) => ({ ...entry }));
    const groups = groupChatsByTime(input, GROUP_NOW);
    groups[0].chats.pop();
    assert.deepEqual(input, before, '改组数组不得影响入参');
    assert.equal(input.length, 2);
  });

  test('b63b nowMs 可省略（默认 Date.now()）：明天的行仍进「今天」；非法 nowMs 回落当前时刻不抛', () => {
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    assert.deepEqual(groupLabels(groupChatsByTime([groupEntry('future', tomorrow)])), ['今天']);
    assert.deepEqual(groupLabels(groupChatsByTime([groupEntry('future', tomorrow)], Number.NaN)), ['今天']);
  });
});

// ---------------------------------------------------------------- filterChats

describe('filterChats', () => {
  test('大小写不敏感的子串匹配', () => {
    const ids = filterChats(SORT_INPUT, 'an').map((entry) => entry.id);
    assert.deepEqual(ids, ['a'], '只命中 banana 里的 an（Apple 不含）');
    assert.deepEqual(filterChats(SORT_INPUT, 'APP').map((entry) => entry.id), ['b']);
  });

  test('空查询返回全部', () => {
    assert.equal(filterChats(SORT_INPUT, '').length, 3);
  });

  test('纯空白查询等同于空查询', () => {
    assert.equal(filterChats(SORT_INPUT, '   ').length, 3);
  });

  test('查询首尾空白被裁掉', () => {
    assert.equal(filterChats(SORT_INPUT, '  cherry  ').length, 1);
  });

  test('无命中返回空数组', () => {
    assert.deepEqual(filterChats(SORT_INPUT, '不存在'), []);
  });

  test('只匹配标题，不匹配 id', () => {
    assert.deepEqual(filterChats(SORT_INPUT, 'zzz'), []);
    assert.equal(filterChats(SORT_INPUT, 'Apple').length, 1);
  });

  test('返回副本：改结果不影响入参', () => {
    const copy = filterChats(SORT_INPUT, '');
    copy.pop();
    assert.equal(SORT_INPUT.length, 3);
  });

  test('坏输入不抛', () => {
    assert.doesNotThrow(() => filterChats(undefined, 'x'));
    assert.equal(filterChats(undefined, 'x').length, 0);
    assert.equal(filterChats(SORT_INPUT, undefined).length, 3);
  });
});

// ---------------------------------------------------------------- filterBySegment（mod-home-entries 分段过滤）

describe('filterBySegment', () => {
  // kind 是 index.jsonl 复制来的第二来源，故意与投影 preset 相反：
  // 只有「投影胜出」时下面按 preset 的分组断言才成立（旧 filterByKind 会立刻分组错）。
  const MIXED = [
    { id: 'c1', title: '云一', updatedAt: '', messageCount: 0, sha256: '', kind: 'dots', preset: 'chat' },
    { id: 'd1', title: '点一', updatedAt: '', messageCount: 0, sha256: '', kind: 'cloud', preset: 'dots' },
    { id: 'c2', title: '云二', updatedAt: '', messageCount: 0, sha256: '', kind: 'cloud', preset: 'chat' }
  ];

  test('cloud 段只留 cloud 行，dots 段只留 dots 行（顺序不变）', () => {
    assert.equal(MIXED[0].kind, 'dots', '先证明索引 kind 确实与 preset 矛盾');
    assert.equal(MIXED[1].kind, 'cloud', '先证明索引 kind 确实与 preset 矛盾');
    assert.deepEqual(filterBySegment(MIXED, 'cloud').map((e) => e.id), ['c1', 'c2']);
    assert.deepEqual(filterBySegment(MIXED, 'dots').map((e) => e.id), ['d1']);
  });

  test('返回副本：改结果不影响入参；两段计数相加 = 全部会话', () => {
    const snapshot = MIXED.map((e) => ({ ...e }));
    const copy = filterBySegment(MIXED, 'cloud');
    copy.pop();
    assert.equal(MIXED.length, 3);
    assert.deepEqual(MIXED, snapshot, '不改入参数组，也不就地改条目');
    assert.equal(filterBySegment(MIXED, 'cloud').length + filterBySegment(MIXED, 'dots').length, MIXED.length);
  });

  test('无命中返回空数组；坏输入不抛', () => {
    assert.deepEqual(filterBySegment(MIXED, 'cloud').filter((e) => e.preset !== 'chat'), []);
    assert.deepEqual(filterBySegment(MIXED, 'dots').filter((e) => e.preset !== 'dots'), []);
    assert.doesNotThrow(() => filterBySegment(undefined, 'cloud'));
    assert.doesNotThrow(() => filterBySegment(null, 'dots'));
    assert.equal(filterBySegment(undefined, 'cloud').length, 0);
    assert.equal(filterBySegment(null, 'dots').length, 0);
    assert.deepEqual(filterBySegment([undefined, null, MIXED[0]], 'cloud').map((e) => e.id), ['c1'],
      '数组里的空行也跳过（比旧 API 更严）');
  });
});

// ---------------------------------------------------------------- 文案

/** 本机时区的 `YYYY-MM-DD HH:MM`（测试里用来独立算出「带时区标记」的期望值）。 */
function localText(date) {
  const pad = (value) => (value < 10 ? `0${value}` : `${value}`);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

describe('chatSummaryLine / formatChatTime', () => {
  test('摘要格式：`YYYY-MM-DD HH:MM · N 条消息`', () => {
    const line = chatSummaryLine({
      id: 's1',
      title: 'A',
      // 不带时区标记 = 记录者墙钟，原样展示（断言因此与运行机器的时区无关）
      updatedAt: '2026-11-18T14:03',
      messageCount: 42,
      sha256: ''
    });
    assert.equal(line, '2026-11-18 14:03 · 42 条消息');
  });

  test('不带时区标记：原样展示墙钟（与日程 ts 的 formatClock 口径一致）', () => {
    assert.equal(formatChatTime('2026-11-18T14:03'), '2026-11-18 14:03');
    assert.equal(formatChatTime('2026-11-18 14:03:59'), '2026-11-18 14:03');
  });

  test('带时区标记（Z / +08:00）：换算到本机时区（插件写的是真实时刻）', () => {
    const zulu = '2026-11-18T06:03:00Z';
    assert.equal(formatChatTime(zulu), localText(new Date(Date.parse(zulu))));
    assert.match(formatChatTime(zulu), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    const offset = '2026-11-18T14:03:00+08:00';
    assert.equal(formatChatTime(offset), localText(new Date(Date.parse(offset))));
  });

  test('时间缺失：`时间未知 · 0 条消息`', () => {
    assert.equal(
      chatSummaryLine({ id: 's1', title: 'A', updatedAt: '', messageCount: 0, sha256: '' }),
      '时间未知 · 0 条消息'
    );
  });

  test('时间非法也不抛，回落「时间未知」', () => {
    assert.equal(formatChatTime('不是时间'), '');
    assert.equal(formatChatTime(''), '');
    assert.doesNotThrow(() => chatSummaryLine({ id: 's', title: '', updatedAt: 'x', messageCount: 1, sha256: '' }));
  });

  test('条数为 1 时也写「1 条消息」（不搞单复数）', () => {
    const line = chatSummaryLine({
      id: 's1',
      title: 'A',
      updatedAt: '2026-11-18T00:00',
      messageCount: 1,
      sha256: ''
    });
    assert.equal(line, '2026-11-18 00:00 · 1 条消息');
  });
});

// ---------------------------------------------------------------- 声明读侧（mod-chat-declaration）

const DECL_ID = 'tab-0123456789abcdef';
const DECL_ID2 = 'tab-ffffffffffffffff';
const DECL_AT = 1796296628993;

/** 一条合法声明文本（字节形状由 `buildDeclarationText` 自己的单测钉住）。 */
function declarationText(id, title, kind, createdAt = DECL_AT) {
  const text = buildDeclarationText(id, title, kind, createdAt);
  assert.notEqual(text, '', `夹具必须是合法声明：${id} / ${title} / ${kind}`);
  return text;
}

describe('parseDeclarations（声明读侧）', () => {
  test('CL-01 空 / 非数组：零行零错，绝不抛', () => {
    assert.deepEqual(parseDeclarationTexts([]), { rows: [], errors: 0 });
    assert.deepEqual(parseDeclarationTexts(undefined), { rows: [], errors: 0 });
    assert.deepEqual(parseDeclarationTexts(null), { rows: [], errors: 0 });
    assert.deepEqual(parseDeclarationTexts('not an array'), { rows: [], errors: 0 });
    assert.deepEqual(parseDeclarations(undefined), []);
    assert.deepEqual(parseDeclarations([]), []);
  });

  test('CL-02 合法文本逐条读出（顺序 = 传入顺序）', () => {
    const rows = parseDeclarations([
      declarationText(DECL_ID, '云端一', 'chat'),
      declarationText(DECL_ID2, '点一', 'dots', 1796296000000)
    ]);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { id: DECL_ID, title: '云端一', kind: 'chat', createdAt: DECL_AT });
    assert.deepEqual(rows[1], { id: DECL_ID2, title: '点一', kind: 'dots', createdAt: 1796296000000 });
  });

  test('CL-03 坏声明只计数、不抛（少一行，不少整张列表）', () => {
    const good = declarationText(DECL_ID, '好的', 'chat');
    const extraKey = `${good.trim().slice(0, -1)},"cwd":"/tmp"}\n`;
    const badJson = '{不是 JSON';
    const parsed = parseDeclarationTexts([good, badJson, extraKey, '']);
    assert.equal(parsed.rows.length, 1, '只有那一条合法声明成行');
    assert.equal(parsed.errors, 3, '坏 JSON / 多一个键 / 空文本各计一次');
    assert.doesNotThrow(() => parseDeclarationTexts([null, undefined, 42, {}]));
    assert.equal(parseDeclarationTexts([null, undefined, 42, {}]).errors, 4);
    assert.deepEqual(parseDeclarationTexts([good]).rows, parseDeclarations([good]), '两个读法同源');
  });

  test('CL-04 同 id 的两条声明都保留（去重属于合并，不属于解析）', () => {
    const rows = parseDeclarations([
      declarationText(DECL_ID, '先写', 'chat'),
      declarationText(DECL_ID, '后写', 'chat', DECL_AT + 1)
    ]);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.title), ['先写', '后写']);
  });
});

describe('mergeDeclaredRows（声明并入列表，导出条目胜出）', () => {
  /** 一行导出的索引条目（`chats/index.jsonl` 的读侧结果）。 */
  function exported(id, title, updatedAt = '2026-11-18T14:03:00.000Z') {
    return { id, title, updatedAt, messageCount: 12, sha256: 'f'.repeat(64), kind: 'cloud' };
  }

  test('CL-10 kind=chat 的声明 → cloud 段 / preset chat / createdAt 换成索引同形 ISO', () => {
    const merged = mergeDeclaredRows([], [{ id: DECL_ID, title: '新会话', kind: 'chat', createdAt: DECL_AT }]);
    assert.equal(merged.length, 1);
    const row = merged[0];
    assert.equal(row.id, DECL_ID);
    assert.equal(row.title, '新会话');
    assert.equal(row.kind, 'cloud', 'kind chat 映射到 cloud 段');
    assert.equal(row.preset, 'chat', 'preset 由声明自己的 kind 派生');
    assert.equal(row.updatedAt, new Date(DECL_AT).toISOString());
    assert.match(row.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, '与索引同一个 ISO 形状');
    assert.equal(row.messageCount, 0);
    assert.equal(row.sha256, '');
    assert.equal(row.declared, true, '声明行必须带 declared 标记');
    assert.equal(row.detail, DECLARED_DETAIL, '现状句逐字来自模型（b48：说明平板在本机做了什么 + 内容随后台同步到达，不把电脑写成审批步骤）');
    assert.equal(DECLARED_DETAIL, '已在本机创建；内容会随后台同步到达');
  });

  test('CL-11 kind=dots 的声明 → dots 段 / preset dots', () => {
    const merged = mergeDeclaredRows([], [{ id: DECL_ID2, title: '点会话', kind: 'dots', createdAt: DECL_AT }]);
    assert.equal(merged[0].kind, 'dots');
    assert.equal(merged[0].preset, 'dots');
    assert.equal(merged[0].declared, true);
  });

  test('CL-12 导出条目胜出：同 id 只有一行，字段全来自导出、且没有 declared 标记', () => {
    const entry = exported(DECL_ID, '真实标题');
    const merged = mergeDeclaredRows([entry], [{ id: DECL_ID, title: '声明标题', kind: 'dots', createdAt: DECL_AT }]);
    assert.equal(merged.length, 1, '声明不得把真实会话行复制成两行');
    assert.equal(merged[0], entry, '导出条目原样保留（同一个对象）');
    assert.equal(merged[0].title, '真实标题');
    assert.equal(merged[0].messageCount, 12);
    assert.equal(merged[0].sha256, 'f'.repeat(64));
    assert.equal(merged[0].declared, undefined, '导出条目没有 declared 标记');
    assert.equal(merged[0].detail, undefined);
    assert.equal(merged[0].preset, undefined, '导出条目的 preset 仍由 session 投影在准入时派生');
  });

  test('CL-13 union：导出在前、声明追加；入参不被修改', () => {
    const entries = [exported('s1', 'A'), exported('s2', 'B')];
    const rows = [{ id: DECL_ID, title: '声明', kind: 'chat', createdAt: DECL_AT }];
    const snapshot = JSON.parse(JSON.stringify(entries));
    const merged = mergeDeclaredRows(entries, rows);
    assert.deepEqual(merged.map((row) => row.id), ['s1', 's2', DECL_ID]);
    assert.deepEqual(entries, snapshot, '不得就地改入参');
    assert.equal(entries.length, 2);
  });

  test('CL-14 声明之间同 id 先到先得（复制成两个文件也只一行）', () => {
    const merged = mergeDeclaredRows([], [
      { id: DECL_ID, title: '先到', kind: 'chat', createdAt: DECL_AT },
      { id: DECL_ID, title: '后到', kind: 'chat', createdAt: DECL_AT + 1 }
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, '先到');
  });

  test('CL-15 坏输入不抛：非数组 / 空行 / 空 id / 空标题', () => {
    assert.deepEqual(mergeDeclaredRows(undefined, undefined), []);
    assert.deepEqual(mergeDeclaredRows(null, null), []);
    const merged = mergeDeclaredRows([], [
      null, undefined, { id: '', title: 'x', kind: 'chat', createdAt: DECL_AT },
      { title: '没有 id', kind: 'chat', createdAt: DECL_AT },
      { id: DECL_ID, title: '   ', kind: 'chat', createdAt: DECL_AT }
    ]);
    assert.equal(merged.length, 1, '只有那条有 id 的声明成行');
    assert.equal(merged[0].title, '未命名会话', '空标题回落既有兜底，不留空行');
  });

  test('CL-16 createdAt 非法 → updatedAt 空串（页面回落「时间未知」），不抛', () => {
    const merged = mergeDeclaredRows([], [
      { id: DECL_ID, title: 'x', kind: 'chat', createdAt: Number.NaN },
      { id: DECL_ID2, title: 'y', kind: 'chat', createdAt: -1 }
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].updatedAt, '');
    assert.equal(merged[1].updatedAt, '');
    assert.doesNotThrow(() => mergeDeclaredRows([], [{ id: 'x' }]));
  });
});

describe('filterChatPreset（声明行的准入）', () => {
  function merged() {
    return mergeDeclaredRows(
      [{ id: 's1', title: '导出', updatedAt: '2026-11-18T10:00:00.000Z', messageCount: 3, sha256: 'a'.repeat(64), kind: 'cloud' }],
      [
        { id: DECL_ID, title: '云端声明', kind: 'chat', createdAt: DECL_AT },
        { id: DECL_ID2, title: '点声明', kind: 'dots', createdAt: DECL_AT }
      ]
    );
  }

  test('CL-20 声明行被准入（没有 session 投影时用它自己的 kind），detail 跟着走', () => {
    const kept = filterChatPreset(merged(), { s1: 'chat' });
    assert.deepEqual(kept.map((row) => row.id), ['s1', DECL_ID, DECL_ID2]);
    const declaredChat = kept.find((row) => row.id === DECL_ID);
    assert.equal(declaredChat.preset, 'chat');
    assert.equal(declaredChat.kind, 'cloud');
    assert.equal(declaredChat.declared, true);
    assert.equal(declaredChat.detail, DECLARED_DETAIL, '准入后现状句不能丢（页面只渲染 detail）');
    const declaredDots = kept.find((row) => row.id === DECL_ID2);
    assert.equal(declaredDots.preset, 'dots');
    assert.equal(declaredDots.kind, 'dots');
    // 显式把声明 id 标成 other（模拟「读不到 session」的现状）也照样准入。
    assert.deepEqual(
      filterChatPreset(merged(), { s1: 'chat', [DECL_ID]: 'other', [DECL_ID2]: 'other' })
        .map((row) => row.id),
      ['s1', DECL_ID, DECL_ID2]
    );
  });

  test('CL-21 没有声明、也没有可读 session 的行仍被丢弃（fail-closed 不变，自带 preset 也不算）', () => {
    const forged = [
      { id: 'forged', title: '假装是云端', updatedAt: '', messageCount: 0, sha256: '', kind: 'cloud', preset: 'chat' }
    ];
    assert.deepEqual(filterChatPreset(forged, {}), [], '裸条目上的 preset 字段不构成证据');
    assert.deepEqual(filterChatPreset(forged, { forged: 'other' }), [], 'other 不因自带 preset 而放行');
    // 只有带 declared 标记的条目才能用自带 preset。
    const declaredOnly = [{ ...forged[0], id: 'decl', declared: true }];
    assert.deepEqual(filterChatPreset(declaredOnly, {}).map((row) => row.id), ['decl']);
    // declared=true 但 preset 不是 chat/dots 仍然丢弃（不放宽成任意 preset）。
    const badPreset = [{ ...forged[0], id: 'decl2', declared: true, preset: 'other' }];
    assert.deepEqual(filterChatPreset(badPreset, {}), []);
    assert.deepEqual(filterChatPreset(badPreset, { decl2: 'other' }), []);
  });

  test('CL-22 投影（session.jsonl）优先于声明自己的 kind', () => {
    const rows = mergeDeclaredRows([], [{ id: DECL_ID, title: 'x', kind: 'chat', createdAt: DECL_AT }]);
    assert.equal(filterChatPreset(rows, { [DECL_ID]: 'dots' })[0].preset, 'dots', '投影胜出');
    assert.equal(filterChatPreset(rows, { [DECL_ID]: 'chat' })[0].preset, 'chat');
    assert.equal(filterChatPreset(rows, {})[0].preset, 'chat', '没有投影时用声明自己的 kind');
  });

  test('CL-23 声明行进入正确分段，并按 createdAt 参与 updated 排序', () => {
    const kept = filterChatPreset(merged(), { s1: 'chat' });
    assert.deepEqual(filterBySegment(kept, 'cloud').map((row) => row.id), ['s1', DECL_ID]);
    assert.deepEqual(filterBySegment(kept, 'dots').map((row) => row.id), [DECL_ID2]);
    const sorted = sortChats(kept, 'updated').map((row) => row.id);
    assert.equal(sorted[0], DECL_ID, '声明时间（2026-12）比导出行（2026-11）新，排最前');
    assert.equal(sorted.length, 3, '排序不丢行');
  });
});

// ---------------------------------------------------------------- 本地气泡对账（b60）

/** 转录里的用户行（promptId 缺席形态与解析器产出一致：键不存在，而非 undefined）。 */
function userRow(text, promptId) {
  const row = { role: 'user', text, at: '' };
  if (promptId !== undefined) {
    row.promptId = promptId;
  }
  return row;
}

describe('reconcileLocalTexts（本地乐观气泡的退场对账）', () => {
  test('b60 (e) pending→delivered：promptId 命中 → 本地条目退场', () => {
    const locals = [{ id: 'tp-1111111111111111', text: '你好' }];
    const messages = [userRow('你好', 'tp-1111111111111111')];
    assert.deepEqual(reconcileLocalTexts(locals, messages), []);
  });

  test('b60 (f) 尚未进转录：promptId 不在转录里 → 本地条目保留', () => {
    const locals = [{ id: 'tp-1111111111111111', text: '你好' }];
    const messages = [userRow('别的内容', 'tp-9999999999999999')];
    const remaining = reconcileLocalTexts(locals, messages);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, 'tp-1111111111111111');
  });

  test('b60 (g) 被 host 拒收的 tp 永不进转录 → 保留（与「还没到」不可区分，但绝不误退场）', () => {
    const locals = [{ id: 'tp-blocked00000000', text: 'b59-refresh-check' }];
    const messages = [
      userRow('上一句', 'tp-1111111111111111'),
      { role: 'assistant', text: '上一句的回复', at: '' }
    ];
    const remaining = reconcileLocalTexts(locals, messages);
    assert.equal(remaining.length, 1, '转录里没有这个 tp（blocked 从不 append user/message），本地条目必须留下');
    assert.equal(remaining[0].id, 'tp-blocked00000000');
  });

  test('b60 (h) 同文不同 id：按 promptId 各自退场，不按文本连带', () => {
    const locals = [
      { id: 'tp-1111111111111111', text: 'hi' },
      { id: 'tp-2222222222222222', text: 'hi' }
    ];
    const onlySecond = reconcileLocalTexts(locals, [userRow('hi', 'tp-2222222222222222')]);
    assert.deepEqual(onlySecond.map((local) => local.id), ['tp-1111111111111111'], '只有 tp2 进了转录，tp1 留下');
    const both = reconcileLocalTexts(locals, [
      userRow('hi', 'tp-1111111111111111'),
      userRow('hi', 'tp-2222222222222222')
    ]);
    assert.deepEqual(both, [], '两条都进了转录则都退场');
  });

  test('b60 (i) 无 id 本地重复文本：按出现次序消费，剩下的必须是第二条', () => {
    const locals = [{ text: 'hi' }, { text: 'hi' }];
    const remaining = reconcileLocalTexts(locals, [userRow('hi')]);
    assert.equal(remaining.length, 1, '转录里只有一次 hi，只能退场一条');
    assert.equal(remaining[0], locals[1], '先写先被消费，留下的是第二条');
    const swapped = reconcileLocalTexts([{ text: 'A' }, { text: 'B' }], [userRow('B'), userRow('A')]);
    assert.deepEqual(swapped, [], '顺序不要求一致：A、B 各消费一次');
    const padded = reconcileLocalTexts([{ text: '  hi\r\nthere  ' }], [userRow('hi\nthere')]);
    assert.deepEqual(padded, [], '本地文本按与转录相同的 normalizeText 归一后匹配');
    const assistantOnly = reconcileLocalTexts([{ text: 'hi' }], [{ role: 'assistant', text: 'hi', at: '' }]);
    assert.equal(assistantOnly.length, 1, '只有 role=user 的转录行能被文本消费');
  });

  test('b60 (j) 带 id 的本地条目绝不按文本退场（无 promptId 的同文用户行不算）', () => {
    const locals = [{ id: 'tp-1111111111111111', text: 'hi' }];
    const remaining = reconcileLocalTexts(locals, [userRow('hi')]);
    assert.equal(remaining.length, 1, '同文但无 promptId：带 id 条目保留');
    assert.equal(remaining[0].id, 'tp-1111111111111111');
    const mixed = reconcileLocalTexts(
      [{ id: 'tp-1111111111111111', text: 'hi' }, { text: 'hi' }],
      [userRow('hi'), userRow('hi')]
    );
    assert.deepEqual(mixed.map((local) => local.id), ['tp-1111111111111111'],
      '混合列表：无 id 条目按文本退场，带 id 条目仍只认 promptId');
  });

  test('b60 (k) 空转录 → 本地条目原样返回（且是新数组）', () => {
    const locals = [{ id: 'tp-1111111111111111', text: 'hi' }, { text: 'ho' }];
    const remaining = reconcileLocalTexts(locals, []);
    assert.deepEqual(remaining, locals, '没有任何匹配时内容不变');
    assert.notEqual(remaining, locals, '返回新数组，入参不被复用');
  });

  test('b60 (l) 纯函数：入参（数组与条目）不被修改', () => {
    const locals = [{ id: 'tp-1111111111111111', text: 'hi' }, { text: 'hi' }];
    const messages = [userRow('hi', 'tp-1111111111111111'), userRow('hi')];
    const localsBefore = JSON.parse(JSON.stringify(locals));
    const messagesBefore = JSON.parse(JSON.stringify(messages));
    for (const entry of [...locals, ...messages]) {
      Object.freeze(entry);
    }
    Object.freeze(locals);
    Object.freeze(messages);
    const remaining = reconcileLocalTexts(locals, messages);
    assert.deepEqual(remaining, []);
    assert.deepEqual(locals, localsBefore, 'locals 入参不变（含冻结后不抛）');
    assert.deepEqual(messages, messagesBefore, 'messages 入参不变');
  });

  test('b60 精确键优先：同一条转录行先满足 promptId，不再被无 id 条目按文本连带消费', () => {
    const locals = [{ id: 'tp-1111111111111111', text: 'hi' }, { text: 'hi' }];
    const remaining = reconcileLocalTexts(locals, [userRow('hi', 'tp-1111111111111111')]);
    assert.equal(remaining.length, 1, '唯一一条转录行给了带 id 条目，无 id 条目留下');
    assert.equal(remaining[0], locals[1]);
    assert.equal(remaining[0].id, undefined);
  });

  test('b62 P3-1 promptId 为 "__proto__"：仍按精确键退场（键图须原型安全）', () => {
    const locals = [{ id: '__proto__', text: 'hi' }];
    // 正文故意不同：退场只能来自精确键命中，不能来自文本回退。
    assert.deepEqual(reconcileLocalTexts(locals, [userRow('别的正文', '__proto__')]), [],
      '普通对象键图会吞掉 "__proto__" 赋值致精确退场失效，Map 键图须命中');
  });

  test('b62 P3-1 纯空白 id 按无 id 处理：有同文用户行时按文本退场', () => {
    const locals = [{ id: '   ', text: 'hi' }];
    assert.deepEqual(reconcileLocalTexts(locals, [userRow('hi')]), [],
      'id 仅空白 → 与 promptIdOf 的 trim 判据一致，不算带 id 条目，走文本回退');
  });

  test('b62 P3-1 纯空白 id 无同文用户行时保留', () => {
    const locals = [{ id: '   ', text: 'hi' }];
    const remaining = reconcileLocalTexts(locals, [userRow('别的正文')]);
    assert.equal(remaining.length, 1, '纯空白 id 走文本回退但无匹配 → 留下，不误退场');
    assert.equal(remaining[0], locals[0]);
  });
});
