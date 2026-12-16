// b47「会话页对齐 chat demo」的契约守卫（b48C 改口径；b52 换上真实输入区）。
//
// 参考物：`deepseek-ai/chat-demo`（MIT）的会话页 —— 页头标题、消息流（user 右侧气泡 /
// assistant 左侧整行）、底部输入区。b52 起平板**有**了写通道：`tab-` 命名空间（平板自己声明、
// 电脑采纳出来的会话）的底部是真实输入区（`components/ChatComposer`），写下的消息先落共享仓库
// `chat-prompts/<tab-id>/<tp-id>.json`，再由电脑上的 DSH 在同步周期里投递；电脑上人建的会话仍然
// 只读，底部按「有没有归一化后的远程目标」二选一（b48C 口径）：有目标 → 「在电脑上继续」；
// 没有目标 → 一句事实。参考清单与差距表：`docs/CHAT-DEMO-INTEGRATION.md` §9；发送通道设计：
// `docs/CHAT-SEND-PATH.md`。
//
// 两类断言：
// 1. 纯模型（`model/chatConversation.ts` + `model/chatComposer.ts` + `model/remoteCapability.ts`）
//    ——走 tsc 产出的 `.build`，直接跑；
// 2. 页面 / 组件源码（`pages/ChatDetail.ets` + `components/ChatComposer.ets`）——ArkTS 在 Node 里
//    跑不起来，但「能力判据从哪里来」「哪一块归谁」「有没有假入口 / 假送达 / 假流式」都是纯文本
//    可判定的事实。
//
// 前置：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, relToEts, stripComments } from './helpers/etsSource.mjs';

// tsc 的 `.build` 是「无扩展名相对 import」的 ESM（`chatList.js` 会 import './chatDeclaration'）：
// 与 `chatList.test.mjs` 同一套解析钩子。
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

const conversation = await import('../.build/model/chatConversation.js');

const {
  DELIVERED_TAG,
  EMPTY_DETAIL_SENDABLE,
  EMPTY_TITLE_SENDABLE,
  kindLabelOf,
  KIND_LABEL_CLOUD,
  KIND_LABEL_DOTS,
  NOTICE_READ_ONLY,
  NOTICE_SENDABLE,
  READ_ONLY_SLOT_NOTE,
  READ_ONLY_TAG,
  SENDABLE_TAG,
  subtitleOf
} = conversation;

/** 输入区的闸门与全部文案（b52）：`composerViewOf` 是「有没有输入区 / 能不能按」的唯一判据。 */
const { COMPOSER_SEND_LABEL, composerViewOf, pendingFactLine } = await import('../.build/model/chatComposer.js');

/** 远程能力闸（b48C）：`converse` 只看目标，`dotsTool` 只看按实例授权。 */
const { CONTROL_TOOL, remoteGateStateOf } = await import('../.build/model/remoteCapability.js');

/** 声明行的种类映射（与 `mergeDeclaredRows` 同一条规则）——store 的查询只是它的转发。 */
const { declaredPresetOf } = await import('../.build/model/chatList.js');

const DETAIL = readFileSync(
  new URL('../../entry/src/main/ets/pages/ChatDetail.ets', import.meta.url),
  'utf8'
);

/** 输入区组件（b52）：这是全站唯一画聊天输入文本框的地方。 */
const COMPOSER = readFileSync(
  new URL('../../entry/src/main/ets/components/ChatComposer.ets', import.meta.url),
  'utf8'
);

/** 写通道的两个服务（b52 修复）：出队证明的真实成本与「桥不可用」的那条 fail-safe 分支。 */
const PROMPT_STORE = readFileSync(
  new URL('../../entry/src/main/ets/services/chatPromptStore.ets', import.meta.url),
  'utf8'
);
const SYNC_PROTOCOL_STORE = readFileSync(
  new URL('../../entry/src/main/ets/services/syncProtocolStore.ets', import.meta.url),
  'utf8'
);

/** 读 store 源码：种类必须由 store 的公开事实给出，页面不自己拼路径 / 不自己解析。 */
const STORE = readFileSync(
  new URL('../../entry/src/main/ets/services/chatStore.ets', import.meta.url),
  'utf8'
);

/** 只留可执行代码行（文件头注释里的否定句是在描述纪律，不是入口）。 */
const DETAIL_CODE = DETAIL.split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
  .join('\n');

/**
 * 输入区的可执行代码（注释已剥）：这一层**不许有自己的文案**，所以「中文字符为零」是可判定的
 * 强条件——每句话都必须来自 `model/chatComposer` / `model/chatPrompt` 的常量。
 */
const COMPOSER_CODE = stripComments(COMPOSER);

/** 截取两个锚点之间的源码（左闭右开）；锚点必须存在，否则断言失败而不是静默返回空串。 */
function between(source, startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  assert.ok(start >= 0, `找不到起点锚：${startAnchor}`);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  assert.ok(end > start, `找不到终点锚：${endAnchor}`);
  return source.slice(start, end);
}

/** 取一个方法 / `@Builder` 的整段（按花括号配平；只用于源码形状断言）。 */
function blockOf(source, header) {
  const at = source.indexOf(header);
  assert.ok(at >= 0, `找不到 ${header}`);
  const braceAt = source.indexOf('{', at + header.length - 1);
  assert.ok(braceAt >= 0, `${header} 后面没有花括号`);
  let depth = 0;
  for (let index = braceAt; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(braceAt, index + 1);
      }
    }
  }
  assert.fail(`${header} 的花括号没有配平`);
  return '';
}

describe('A. 纯模型：种类标签 / 副标题 / 底部那句话 + 远程能力闸的对等判据', () => {
  test('CDA-01 种类标签与预设显示名同源（官方对话 / Dots 模式）；未知值不升级成 dots', () => {
    assert.equal(KIND_LABEL_CLOUD, '官方对话', '官方对话（chat 预设）标签必须逐字是「官方对话」');
    assert.equal(KIND_LABEL_DOTS, 'Dots 模式', 'Dots 模式（dots 预设）标签必须逐字是「Dots 模式」');
    assert.equal(kindLabelOf('cloud'), KIND_LABEL_CLOUD);
    assert.equal(kindLabelOf('dots'), KIND_LABEL_DOTS);
    // 运行期不会有第三个值；真出现了也只能落到官方对话（保守侧），绝不冒充 dots。
    assert.equal(kindLabelOf('other'), KIND_LABEL_CLOUD, '未知种类必须回落官方对话，不能升级成 Dots 模式');
  });

  test('CDA-02 页头副标题：`<种类> · 只读[ · <时间>]` / `<种类> · 可发消息[ · <时间>]`，缺时间不留悬空分隔符', () => {
    assert.equal(READ_ONLY_TAG, '只读');
    assert.equal(subtitleOf('cloud', '2026-12-05 17:52'), '官方对话 · 只读 · 2026-12-05 17:52');
    assert.equal(subtitleOf('dots', '2026-12-05 17:52'), 'Dots 模式 · 只读 · 2026-12-05 17:52');
    assert.equal(subtitleOf('cloud', ''), '官方对话 · 只读', '没有时间时不能留下「· 」');
    assert.equal(subtitleOf('dots', ''), 'Dots 模式 · 只读');
    assert.equal(subtitleOf('cloud', '   '), '官方对话 · 只读', '纯空白时间按缺失处理');
    // 不许把缺时间写成「时间未知」之类的新名词（页头不是诊断面）。
    assert.equal(subtitleOf('cloud', '').includes('未知'), false);

    // b52（新增，不是替换）：第三参 `sendable` 只换中间那个标签，时间段的格式与两条分支逐字一致。
    const at = '2026-12-05 17:52';
    assert.equal(SENDABLE_TAG, '可发消息', '可发消息的标签是「可发消息」，不是「可发送 / 已连接」');
    assert.equal(subtitleOf('cloud', at, true), '官方对话 · 可发消息 · ' + at);
    assert.equal(subtitleOf('dots', at, true), 'Dots 模式 · 可发消息 · ' + at);
    assert.equal(subtitleOf('cloud', '', true), '官方对话 · 可发消息', '可发消息也遵守「缺时间不留悬空分隔符」');
    assert.equal(subtitleOf('dots', '   ', true), 'Dots 模式 · 可发消息', '纯空白时间同样按缺失处理');
    // 默认值必须是 false：调用方没表态时按只读渲染（宁可少说一个能力，也不多说一个）。
    assert.equal(subtitleOf('cloud', at), '官方对话 · 只读 · ' + at, 'sendable 默认 false');
    assert.equal(subtitleOf('cloud', at, false), '官方对话 · 只读 · ' + at, '显式 false 与省略同义');
    assert.equal(subtitleOf('cloud', at, true).includes(READ_ONLY_TAG), false,
      '可发消息的副标题不得同时写着「只读」（两个状态是互斥的）');
  });

  test('CDA-03 远程对话对等（b48C）：有目标时两种会话都能继续；dots 多出的只是按实例的工具授权', () => {
    // 有目标：云端与 dots 的 converse 都可见、都可用，而且两者逐字节相同（与种类无关）。
    const cloud = remoteGateStateOf({
      kind: 'cloud', hasRemoteTarget: true, hasTargetInstance: true, grantsForTarget: []
    });
    const dots = remoteGateStateOf({
      kind: 'dots', hasRemoteTarget: true, hasTargetInstance: true, grantsForTarget: [CONTROL_TOOL]
    });
    assert.deepEqual(cloud.converse, { visible: true, enabled: true, reason: 'ok' },
      '有目标时云端会话必须有「在电脑上继续」出口（b47 把这条抹掉了）');
    assert.deepEqual(dots.converse, cloud.converse, 'converse 不得随种类变化');
    // 没有目标：两种会话都没有出口——原因是「没有地址」，不是「云端被排除」。
    for (const kind of ['cloud', 'dots']) {
      const state = remoteGateStateOf({
        kind: kind, hasRemoteTarget: false, hasTargetInstance: false, grantsForTarget: []
      });
      assert.equal(state.converse.visible, false, `没有目标时 ${kind} 会话不得给出口`);
      assert.equal(state.converse.reason, 'no-target', '没有目标的原因键必须是 no-target');
      assert.equal(state.converse.enabled, false, '没有目标时出口不可启用');
    }
    // dots 多出来的那一项：只在 dots + 目标实例 + 显式授权时可用。
    assert.equal(dots.dotsTool.visible, true, 'dots 会话可以有远程控制工具入口');
    assert.equal(dots.dotsTool.enabled, true, 'dots 有该实例的 session.prompt 授权 → 可用');
    assert.equal(cloud.dotsTool.visible, false, '云端会话不得出现 dots 的远程控制工具');
    assert.equal(
      remoteGateStateOf({ kind: 'dots', hasRemoteTarget: true, hasTargetInstance: true, grantsForTarget: [] })
        .dotsTool.enabled,
      false,
      '没有授权时入口在但不可用（授权是表里的权限，不是页面给的）'
    );
    // 旧的 dots-only 判据必须**真的删除**：`model/chatConversation` 的导出表被完整钉住
    // （白名单，比按名字查更严——任何新长出来的第二个「谁能远程」判据都会在这里红）。
    // b52 白名单新增的五条仍然是展示口径（顶部两句说明 / 可发消息标签 / 空态一对），不是能力判据：
    // 能不能发由 `model/chatComposer.composerViewOf()` 决定，这个文件里没有第二个判据。
    // b64 retarget（点名）：旧白名单 11 项；新增 DELIVERED_TAG 一项——它是回执小字的唯一字面
    // （展示口径，不是能力判据：能不能出现由 model/chatAck.isDelivered 决定，本文件不判断）。
    assert.deepEqual(
      Object.keys(conversation).sort(),
      ['DELIVERED_TAG', 'EMPTY_DETAIL_SENDABLE', 'EMPTY_TITLE_SENDABLE', 'KIND_LABEL_CLOUD', 'KIND_LABEL_DOTS',
        'NOTICE_READ_ONLY', 'NOTICE_SENDABLE', 'READ_ONLY_SLOT_NOTE', 'READ_ONLY_TAG',
        'SENDABLE_TAG', 'kindLabelOf', 'subtitleOf'],
      'chatConversation 只能有展示口径（标签 / 副标题 / 说明句 / 空态句 / 回执小字），不得再长能力判据'
    );
    // b64：DELIVERED_TAG 是全模型唯一含「送达」的导出值，逐字钉死；其余任何字符串导出含「送达」即红。
    assert.equal(DELIVERED_TAG, '已送达', '回执小字必须逐字是「已送达」（有回执凭据时的事实字面，不是承诺）');
    for (const [name, value] of Object.entries(conversation)) {
      if (typeof value !== 'string') {
        continue;
      }
      assert.equal(value.includes('送达'), name === 'DELIVERED_TAG',
        `导出 ${name} 不得含「送达」（仅 DELIVERED_TAG 例外，它是回执到达才上屏的字面）`);
    }

    // b52 文案纪律（硬约束）：新句子一个都不许承诺送达、不许把电脑写成审批者、不许假装生成中。
    // 「送达」单列而不是只写「已送达」：任何含这三个字的说法都会读成回执。
    const bannedClaims = ['已送达', '发送成功', '送达', '审批', '同意', '等待电脑', '正在生成'];
    const b52Sentences = [
      ['NOTICE_READ_ONLY', NOTICE_READ_ONLY],
      ['NOTICE_SENDABLE', NOTICE_SENDABLE],
      ['SENDABLE_TAG', SENDABLE_TAG],
      ['EMPTY_TITLE_SENDABLE', EMPTY_TITLE_SENDABLE],
      ['EMPTY_DETAIL_SENDABLE', EMPTY_DETAIL_SENDABLE]
    ];
    assert.equal(b52Sentences.length, 5, '五句新文案必须全在表里（漏一句不许静默通过）');
    for (const [label, sentence] of b52Sentences) {
      assert.ok(sentence.length > 0, `${label} 不得为空`);
      for (const banned of bannedClaims) {
        assert.equal(sentence.includes(banned), false,
          `${label} 不得出现「${banned}」（没有回执就不许有送达状态，也不许把电脑写成审批者）`);
      }
    }
    // 可发消息的说明必须说出两条真实链路（共享仓库 → 电脑上的 DSH 投递），而不是「已经发过去了」。
    assert.ok(NOTICE_SENDABLE.includes('共享仓库'),
      `可发消息的说明必须点名共享仓库，实测「${NOTICE_SENDABLE}」`);
    assert.ok(NOTICE_SENDABLE.includes('电脑上的 DSH'),
      `可发消息的说明必须点名电脑上的 DSH，实测「${NOTICE_SENDABLE}」`);
    assert.equal(NOTICE_SENDABLE.includes('投递'), true, '可发消息的说明必须说「投递」这个动作');
    assert.match(EMPTY_DETAIL_SENDABLE, /共享仓库/, '空态正文也要说清消息先进共享仓库');
    // 只读说明是从页面逐字搬过来的（b52 只是换了存放位置，一个字节都没改）。
    assert.equal(NOTICE_READ_ONLY, '这是从 Git 同步来的只读会话，不能在这里继续对话',
      '只读说明必须与页面原来那一句逐字节相同');
  });

  test('CDA-04 底部那句话：说清「只读 + 电脑写入」，且没有把电脑写成审批者 / 没有假入口词', () => {
    assert.ok(READ_ONLY_SLOT_NOTE.length > 0);
    assert.match(READ_ONLY_SLOT_NOTE, /只读/, '必须说清这一页是只读');
    assert.match(READ_ONLY_SLOT_NOTE, /电脑上的 DSH 写入/, '必须说清消息是电脑上的 DSH 写的');
    for (const banned of [
      '发送', '输入', '等待电脑', '等电脑处理', '审批', '同意', '请求', '导出', '刷新', '接管'
    ]) {
      assert.equal(
        READ_ONLY_SLOT_NOTE.includes(banned),
        false,
        `底部说明不得出现「${banned}」（会读成假入口或把电脑写成审批者）`
      );
    }
  });

  test('CDA-11 声明行的种类映射与列表合并同一条规则，缺失一律 other', () => {
    const idDots = 'tab-0123456789abcdef';
    const idChat = 'tab-fedcba9876543210';
    const rows = [
      { id: idDots, title: 'a', kind: 'dots', createdAt: 1 },
      { id: idChat, title: 'b', kind: 'chat', createdAt: 2 }
    ];
    assert.equal(declaredPresetOf(rows, idDots), 'dots', '声明 dots → dots');
    assert.equal(declaredPresetOf(rows, idChat), 'chat', '声明 chat → chat');
    assert.equal(declaredPresetOf(rows, 'tab-0000000000000000'), 'other', '没有这条声明 → other');
    assert.equal(declaredPresetOf([], idDots), 'other', '空声明集 → other（fail-closed，不猜种类）');
  });
});

describe('B. pages/ChatDetail.ets：种类从投影读、远程出口按目标给、远端 dots 工具按授权给', () => {
  test('CDA-05 种类只从 store 的公开事实读：载荷用 loadChat 的 preset，声明用声明读取；读不到留在云端', () => {
    // b52 retarget：句子从页面的字面量搬进模型（五句 + 副标题都在 `model/chatConversation`），
    // 页面必须以常量形式引用——这里钉的是「引用哪几句」，不是「引用了几个名字」。
    // b64 retarget（点名）：旧导入表 6 项；新增 DELIVERED_TAG（回执小字唯一字面，只在模型里写一遍）。
    assert.match(
      DETAIL,
      /import \{\s*DELIVERED_TAG,\s*EMPTY_DETAIL_SENDABLE,\s*EMPTY_TITLE_SENDABLE,\s*NOTICE_READ_ONLY,\s*NOTICE_SENDABLE,\s*READ_ONLY_SLOT_NOTE,\s*subtitleOf\s*\} from '\.\.\/model\/chatConversation';/,
      '页面必须引用纯模型的句子（顶部两句 / 空态一对 / 底部那句 / 副标题 / 回执小字），不得在页面里另写一份'
    );
    // retarget（b52 修复，**加强**，不是放宽）：导入表里必须同时有这两条名字——b52 评审 P3-2 起
    // 页面还要拿到那句非致命警告，少写一条都会让「上屏的句子只来自模型」这条纪律出现缺口。
    // b60 retarget（点名）：旧断言要求导入表含 LOCAL_BUBBLE_CAPTION，因为旧设计在每颗本机气泡下面渲染那句事实；
    // b60 删除该渲染后旧断言失效。替换为：导入正则逐字只许这两条 + 全页缺席钉（更严，不是放宽）。
    assert.match(
      DETAIL,
      /import \{\s*COMPOSER_JOURNAL_WARN,\s*COMPOSER_WRITE_FAILED_REASON\s*\} from '\.\.\/model\/chatComposer';/,
      '意外写失败句与「记录没写成」的警告都必须来自输入区模型；b60 起本机气泡不再有事实小字，该常量不得再被页面导入'
    );
    assert.equal(DETAIL.includes('LOCAL_BUBBLE_CAPTION'), false,
      'b60：ChatDetail.ets 全文不得再引用已删除的本机气泡小字常量（包括注释）');
    assert.match(
      DETAIL,
      /import \{ remoteGateStateOf \} from '\.\.\/model\/remoteCapability';/,
      '远程能力判据必须来自纯模型（b48C：不得在页面里自己按种类分）'
    );
    assert.match(
      DETAIL,
      /import type \{ RemoteGateInput, RemoteGateState \} from '\.\.\/model\/remoteCapability';/,
      '判据的入参与出参类型也必须来自纯模型'
    );
    assert.equal(
      // 页面里「按种类」的地方只有三处（重置、setKind、页头副标题）+ 判据入参这一处；
      // 底部不再按种类分支（b47 的 dots-only 口径已被推翻）。
      (DETAIL_CODE.match(/this\.sessionKind/g) ?? []).length,
      4,
      '按种类的分支数必须是 4（重置 / setKind / 判据入参 / 页头副标题），底部不得再加一条'
    );
    assert.match(DETAIL, /@State sessionKind: ChatKind = 'cloud';/, '默认种类必须是云端（保守侧）');
    assert.match(DETAIL, /@State kindResolved: boolean = false;/, '种类要有一个「读过了」的标记');

    // 成功分支：种类顺带从 loadChat 已经读过的那份 session.jsonl 投影出来，不额外读整份会话。
    assert.match(
      DETAIL,
      /this\.setKind\(result\.preset === 'dots' \? 'dots' : 'cloud'\);/,
      '载荷存在时只用 loadChat 返回的 preset'
    );
    assert.match(STORE, /preset\?: ChatSessionPreset;/, 'loadChat 的结果要带上种类');
    assert.match(
      STORE,
      /preset: sessionPresetOf\(sessionText\)/,
      '种类必须由同一份 sessionText 投影（与列表准入同一个函数，零额外读盘）'
    );

    // 声明分支：只问 store 的声明读取，页面不拼路径、不解析 JSON。
    assert.equal(
      (DETAIL.match(/this\.applyDeclaredKind\(this\.chatId\);/g) ?? []).length,
      2,
      '两条「读不到载荷」的路径都要先问一次声明种类'
    );
    const applyDeclared = between(DETAIL, 'private applyDeclaredKind(id: string): void {', 'private refreshSubtitle');
    assert.match(applyDeclared, /chatStore\.declarationPresetOf\(id\)/, '声明种类只能问 store');
    assert.match(applyDeclared, /kind === 'dots' \? 'dots' : 'cloud'/, '只有逐字 dots 才算 dots');
    assert.match(STORE, /declarationPresetOf\(id: string\): ChatSessionPreset \{/, 'store 要有一个只读声明的种类查询');
    assert.match(STORE, /return declaredPresetOf\(rows, id\);/, '映射只能走纯模型的同一份规则（store 不比较 kind）');
    assert.equal(/row\.kind/.test(STORE), false, 'store 不得读行对象的 kind（WS-09 会拦）');

    // 全页不得读索引的 kind（投影胜出），也不得为种类再拉一遍整张列表。
    assert.equal(/entry\.kind/.test(DETAIL), false, '不得读 chats/index.jsonl 的 kind');
    assert.equal(/loadKind/.test(DETAIL), false, '不得为一个标签再读一遍整张会话列表');

    // 重试要重新判定种类（合并评审 P3-10）：否则上一轮解析成 dots 的页面在失败后仍显示 dots 的工具入口。
    const load = between(DETAIL, 'private async load(): Promise<void> {', 'private refreshSubtitle');
    assert.match(load, /this\.kindResolved = false;/, '每次 load 都要把「种类已读出」重置');
    assert.match(load, /this\.sessionKind = 'cloud';/, '重置后的默认种类必须是云端');
  });

  test('CDA-06 底部两种口径：可发消息的会话 → 本机气泡 + 输入区（只对 tab-）；其余会话原样保留远程出口 / 一句事实', () => {
    const bottom = between(
      DETAIL,
      'if (this.kindResolved && this.isSendableSession()) {',
      '.constraintSize({ maxWidth: CONTENT_MAX_WIDTH })'
    );

    // b52 第一支：闸是 `isSendableSession()`（与页头副标题同一个判据），与种类无关——
    // 云端与 dots 都可能有输入区（用户 2026-12-06 的纠正：对话不是 dots 独有）。
    assert.match(bottom, /if \(this\.kindResolved && this\.isSendableSession\(\)\) \{/,
      '输入区那一支必须先过「种类已读出 + 可发消息」这道闸');
    assert.equal(
      (bottom.match(/ChatComposer\(\{/g) ?? []).length,
      1,
      '页面必须恰好装配一个 ChatComposer（输入区只能在可发消息那一支出现一次）'
    );
    const localAt = bottom.indexOf('this.LocalSentRows()');
    const composerAt = bottom.indexOf('ChatComposer({');
    assert.ok(localAt >= 0, '可发消息的会话必须先渲染本机已写的消息（LocalSentRows）');
    assert.ok(composerAt > localAt, '本机气泡必须排在输入区之前（写入顺序 = 阅读顺序）');
    // 页面只传事实：单飞态 / 本机条数 / 失败原因 / 正文都来自 @State，组件自己不持有一份。
    assert.match(bottom, /sessionId: this\.chatId,/, '输入区必须绑这条会话');
    assert.match(bottom, /sessionReady: this\.kindResolved,/, '转录是否读出来自页面的 kindResolved');
    assert.match(bottom, /busy: this\.sendBusy,/, '单飞态来自页面 @State');
    assert.match(bottom, /pendingCount: this\.pendingCount,/, '本机条数来自页面 @State（不是组件自己读盘）');
    assert.match(bottom, /failureText: this\.sendFailure,/, '失败原因来自页面 @State');
    assert.match(bottom, /draft: this\.draft,/, '正文由页面持有，组件只是渲染');
    assert.match(bottom, /onDraftChange: \(value: string\): void => \{\s*\n\s*this\.draft = value;\s*\n\s*\},/,
      '编辑只回写页面的 @State（组件不自己留正文）');
    assert.match(bottom, /onSend: \(\): void => \{\s*\n\s*this\.sendNow\(\);\s*\n\s*\},?/,
      '发送动作只有一个出口 sendNow()');

    // b52 第二支（**old→new，原样保留**）：电脑上人建的会话仍按 b48C 的口径二选一。
    assert.match(bottom, /} else if \(this\.kindResolved && !this\.declaredPending && this\.messages\.length > 0\) \{/,
      '其余会话的兜底分支必须原样存在（输入区不吞掉它）');
    // 合并评审 P2-2：声明未同步态与「没有可读消息」态里不渲染这一块（否则「这里显示已经同步过来的记录」是假的）。
    assert.match(bottom, /this\.messages\.length > 0/, '只有真的有消息时才渲染兜底那一块');
    assert.match(bottom, /!this\.declaredPending/, '声明的未同步态不得渲染兜底那一块');
    // b48C：判据是远程能力闸的 `converse`（与种类无关），底部不得再对种类分支。
    assert.match(
      bottom,
      /if \(this\.remoteGate\(\)\.converse\.visible\) \{/,
      '出口可见性必须走远程能力闸的 converse（有目标就给，两种会话一样）'
    );
    assert.equal(
      /this\.sessionKind/.test(bottom),
      false,
      '底部不得按会话种类分支（b47 的 dots-only 口径已被推翻；输入区对云端与 dots 一视同仁）'
    );
    assert.match(bottom, /this\.ContinueOnPc\(\)/, '有远程目标时渲染远程出口（云端与 dots 相同）');
    assert.match(bottom, /this\.ReadOnlySlotNote\(\)/, '没有远程目标时渲染一句事实');

    // b52：`isSendableSession()` 必须**逐字**是命名空间判据（不是地址、不是 kind、不是猜测）。
    const sendable = between(DETAIL, 'private isSendableSession(): boolean {', 'private refreshPendingCount');
    assert.match(sendable, /return isChatSessionId\(this\.chatId\);/, '可发消息 ⇔ id 是 tab- 命名空间');
    assert.equal((sendable.match(/return /g) ?? []).length, 1, 'isSendableSession 只能有一个返回（不留旁路）');
    assert.equal(/tab-\[0-9a-f\]/.test(sendable), false, '页面不得自己复制 tab- 命名空间正则');

    // 三条纯模型事实（输入区自己算的依据，页面不重算）：空 id / 非 tab- 一律不可见。
    assert.equal(composerViewOf('', true, false, 'x').visible, false, '没有会话 id 就没有输入区');
    assert.equal(composerViewOf('ses-0123456789abcdef', true, false, 'x').visible, false,
      '非 tab- 命名空间的会话不得有输入区（假入口：电脑一定拒收）');
    assert.equal(composerViewOf('tab-0123456789abcdef', false, false, 'x').visible, false,
      '转录没就绪时不得有输入区（用户不知道自己在回哪一句）');
    assert.ok(COMPOSER_SEND_LABEL.length > 0, '发送键的字面量只能来自模型');
    assert.equal(pendingFactLine(0), '', '本机条数为 0 时不画那一行（也不画「0 条」）');

    // 闸的输入（retarget，b51 / 评审 P2-1：**加强**）：目标实例与授权都必须是读出来的事实。
    // 旧断言把「地址非空 ⇒ 目标实例存在」这条近似钉住（消息还写着「只能由地址近似」）；
    // 现在三个方向都钉：解析必须调纯模型、`hasTargetInstance` 必须取解析结果、近似写法必须绝迹。
    const gate = between(DETAIL, 'private remoteGate(): RemoteGateState {', 'ContinueOnPc() {');
    assert.match(gate, /kind: this\.sessionKind,/, '判据要带上会话种类');
    assert.match(gate, /hasRemoteTarget: this\.remoteUrl\.length > 0,/, '目标来自归一化后的地址');
    assert.match(
      DETAIL,
      /import \{ resolveTargetInstance, targetRowsOf \} from '\.\.\/model\/instanceTarget';/,
      '目标实例解析与「只留 id/url」的投影都必须来自纯模型（不得在页面里自己比较地址或裁剪实例行）'
    );
    assert.match(
      DETAIL,
      /import \{ grantedTools \} from '\.\.\/model\/instanceGrant';/,
      '按实例过滤授权必须用既有纯模型 API（view 权不隐含命令权那条判据只有一份）'
    );
    assert.match(
      DETAIL,
      /import \{ instanceStore \} from '\.\.\/services\/instanceStore';/,
      '实例表必须读既有 store（页面不自己解析持久层）'
    );
    // delta（b51 硬化）：页面**不得**持有 `DsInstance`（它带 `token?`）。目标行只能来自
    // `targetRowsOf()` 的投影，所以这条与上面那条 import 断言一起把「页面状态里没有令牌」钉死。
    assert.equal(
      DETAIL_CODE.includes('DsInstance'),
      false,
      '页面不得持有 DsInstance（带 token）：实例行必须先经 targetRowsOf 投影成 {id, url}'
    );
    assert.match(
      DETAIL,
      /import \{ instanceGrantStore \} from '\.\.\/services\/instanceGrantStore';/,
      '授权表必须读既有 store'
    );
    assert.match(
      gate,
      /const targetInstanceId: string = resolveTargetInstance\(this\.remoteUrl, this\.targets\);/,
      '目标实例必须由 resolveTargetInstance 从目标行解析出来（地址长度不是「实例存在」的证据）'
    );
    assert.match(
      gate,
      /hasTargetInstance: targetInstanceId\.length > 0,/,
      '「目标实例存在」必须是解析结果：解析不到就是 false（显式未知，不猜）'
    );
    assert.equal(
      /hasTargetInstance: this\.remoteUrl\.length > 0/.test(gate),
      false,
      '地址长度不得再冒充「目标实例存在」（b48 评审 P2-1 钉住的缺陷形态）'
    );
    assert.match(
      gate,
      /grantedTools\(this\.grants, targetInstanceId, nowMs\)/,
      '授权必须按解析出来的目标实例过滤（只取该实例自己的授权，I8）'
    );
    assert.match(
      gate,
      /if \(targetInstanceId\.length > 0\) \{/,
      '解析不到目标实例时必须走显式空表那一支（未知就是未知，不把整张表传进去）'
    );
    assert.equal(
      /grantsForTarget: this\.grants,/.test(gate),
      false,
      '不得把整张授权表当成「目标实例的授权」传给闸门（跨实例越权）'
    );
    assert.match(gate, /return remoteGateStateOf\(input\);/, '判据必须调纯模型，不得在页面里复算');
    // 本页不得**消费**第二个视图（名字可以出现在注释里说明它归谁，代码里不行）。
    assert.equal(/\.dotsTool/.test(DETAIL_CODE), false, '`dotsTool` 由 dots 面那个模块消费，本页不得消费（见 docs/CHAT-APP.md §5）');

    const note = between(DETAIL, 'ReadOnlySlotNote() {', 'LocalSentRows() {');
    assert.match(note, /Text\(READ_ONLY_SLOT_NOTE\)/, '说明句必须逐字取模型常量');
    for (const forbidden of ['TextInput', 'TextArea', 'ActionButton', '发送', '提示输入']) {
      assert.equal(note.includes(forbidden), false, `只读会话的底部说明不得出现「${forbidden}」`);
    }
  });

  // CDA-07 —— **REPLACED BY NAME（b52，契约变更，已在交付报告里点名）**。
  //
  // 旧主题：`ChatDetail` 里没有 `TextInput` / 没有 `TextArea` / 没有「发送」——因为当时平板上
  // **根本没有写通道**。b52 把这个主题按设计取消了：写通道存在，`tab-` 会话的底部就是真输入区。
  // 换上来的是**更强**的同一套纪律（不是放宽）：没有假入口、没有假送达、没有假流式，且每一句
  // 用户可见文案只有模型一份。
  test('CDA-07 没有假入口 / 没有假送达：文本域只在 ChatComposer 里，输入区只对 tab- 会话可达', () => {
    // (1) 文本域只有一个落点：`components/ChatComposer.ets`。页面上一个字都不能有。
    assert.equal(/\bTextInput\b/.test(DETAIL_CODE), false, 'ChatDetail 不得出现输入框（TextInput）');
    assert.equal(/\bTextArea\b/.test(DETAIL_CODE), false, 'ChatDetail 不得出现文本域（输入区只在 ChatComposer 里）');
    assert.equal(/\bTextInput\b/.test(COMPOSER_CODE), false, 'ChatComposer 也不得用 TextInput（会话正文要多行）');
    assert.equal((COMPOSER_CODE.match(/\bTextArea\b/g) ?? []).length, 1, 'ChatComposer 必须恰好一个 TextArea');
    const pageFiles = listFiles(join(ETS_ROOT, 'main', 'ets', 'pages'), ['.ets']);
    assert.ok(pageFiles.length > 10, `pages/** 扫描集合必须非空，实测 ${pageFiles.length} 个 .ets`);
    const pageTextAreas = pageFiles
      .filter((file) => /\bTextArea\b/.test(stripComments(readFileSync(file, 'utf8'))))
      .map((file) => relToEts(file));
    assert.deepEqual(pageTextAreas, [], 'pages/** 不得出现文本域：聊天输入区只能来自 components/ChatComposer.ets');
    // 输入区只有一处装配（CDA-06 钉了它在 `isSendableSession()` 那一支里）。
    assert.equal((DETAIL.match(/ChatComposer\(\{/g) ?? []).length, 1, 'ChatComposer 只能装配一次');

    // (2) 输入区不可绕过：模型级闸门对 `tab-` 之外的 ids 一律不可见（含空 id / ses- 前缀）。
    assert.equal(composerViewOf('ses-0123456789abcdef', true, false, 'x').visible, false,
      '模型级闸门：非 tab- 命名空间不得渲染输入区');
    assert.equal(composerViewOf('tab-0123456789abcdef', true, false, 'x').visible, true,
      '正控：tab- 会话 + 转录就绪必须渲染输入区（否则上面的否定是空洞的）');
    assert.equal(composerViewOf('', true, false, 'x').visible, false, '空 id 不得渲染输入区');

    // (3) 没有未凭据的送达承诺（b64 retarget，点名）：旧断言要求页面代码三词全缺席——b64 起回执通道落地，
    // 「已送达」第一次有了真实凭据（电脑侧投递落账回执），但字面量仍不许进页面代码：它只许以模型常量
    // DELIVERED_TAG 出现，且每次出现都必须在 isDelivered 门控三元里（R-tablet 提案 2/3/5 按实际渲染适配）。
    // ChatComposer 的毯子禁令**原样保留**（输入区永不宣称送达，与回执无关）。
    for (const claim of ['已送达', '发送成功', '送达']) {
      assert.equal(DETAIL_CODE.includes(claim), false,
        `ChatDetail 代码不得出现「${claim}」字面量（送达词只许以模型常量 DELIVERED_TAG 上屏，页面不写第二份）`);
      assert.equal(COMPOSER_CODE.includes(claim), false, `ChatComposer 代码不得出现「${claim}」（composer 毯子禁令保留）`);
    }
    assert.match(DETAIL_CODE, /isDelivered\(item\.id, this\.ackIndex\) \? DELIVERED_TAG : ''/,
      'DELIVERED_TAG 只许出现在 isDelivered(item.id, ackIndex) 门控三元里（没有回执就没有该词上屏）');
    assert.equal((DETAIL_CODE.match(/DELIVERED_TAG/g) ?? []).length, 2,
      'DELIVERED_TAG 在页面可执行代码里只许出现两次：chatConversation 的 import 一次、门控处一次');
    // 写成功不弹 toast：toast 会消失，回头看就以为发出去了；反馈只有气泡 + 本机事实那一行。
    const sendNow = blockOf(DETAIL_CODE, 'private async sendNow(): Promise<void> {');
    assert.equal(/promptAction\.showToast/.test(sendNow), false, 'sendNow() 不得弹 toast（没有回执就没有「成功」提示）');
    assert.match(sendNow, /this\.localTexts = next;/, '写成功后只追加本机气泡');
    assert.match(sendNow, /this\.draft = '';/, '写成功后清空输入区');
    assert.equal(/this\.sessionKind/.test(sendNow), false, '发送不看种类：云端与 dots 一视同仁');

    // (4) 没有假流式 / 假生成：输入区里既没有定时器，也没有「正在输入 / 生成 / 打字」。
    for (const fake of ['正在输入', '正在生成', '打字', 'typing', 'streaming', 'Streaming']) {
      assert.equal(COMPOSER_CODE.includes(fake), false, `ChatComposer 不得出现「${fake}」这类假流式`);
    }
    assert.equal(/setInterval\(/.test(COMPOSER_CODE), false, 'ChatComposer 不得用 setInterval 伪造节奏');
    assert.equal(/setTimeout\(/.test(COMPOSER_CODE), false, 'ChatComposer 不得用 setTimeout（没有任何在途动画）');
    assert.equal(/promptAction/.test(COMPOSER_CODE), false, 'ChatComposer 不得自己弹 toast（文案与提示都归页面/模型）');

    // (5) 页面自己的字面量不得复制模型文案：四句新文案只能以常量形式出现。
    assert.equal(DETAIL_CODE.includes('这是从 Git 同步来的只读会话'), false,
      '顶部只读说明不得在页面里再写一遍（必须引用 NOTICE_READ_ONLY）');
    assert.equal(DETAIL_CODE.includes('本页显示从共享仓库同步过来的记录'), false,
      '顶部可发消息说明不得在页面里再写一遍（必须引用 NOTICE_SENDABLE）');
    assert.equal(DETAIL_CODE.includes('这条会话还没有消息'), false,
      '空态标题不得在页面里再写一遍（必须引用 EMPTY_TITLE_SENDABLE）');
    assert.equal(DETAIL_CODE.includes('还没有可读的消息内容；在下面写一条'), false,
      '空态正文不得在页面里再写一遍（必须引用 EMPTY_DETAIL_SENDABLE）');
    assert.match(DETAIL_CODE, /Text\(this\.isSendableSession\(\) \? NOTICE_SENDABLE : NOTICE_READ_ONLY\)/,
      '顶部说明两句都必须是模型常量');
    assert.match(DETAIL_CODE, /title: this\.isSendableSession\(\) \? EMPTY_TITLE_SENDABLE : EMPTY_TITLE,/,
      '空态标题必须按同一道闸选模型常量');
    assert.match(DETAIL_CODE, /detail: this\.isSendableSession\(\) \? EMPTY_DETAIL_SENDABLE : EMPTY_DETAIL,/,
      '空态正文必须按同一道闸选模型常量');
    // b60 retarget（点名）：旧断言 `Text(LOCAL_BUBBLE_CAPTION)` 钉住「每颗本机气泡下渲染一句事实」；
    // b60 删除该小字（本地气泡与转录用户气泡同形，只留输入区上方的条数事实行），旧断言对象不存在。
    // 替换为缺席断言（更严）：可执行代码里不得再有该常量，全文不得再有「本机写下」字面量。
    assert.equal(DETAIL_CODE.includes('LOCAL_BUBBLE_CAPTION'), false,
      '页面代码不得渲染已删除的本机气泡小字（b60：本地气泡与转录用户气泡同形）');
    assert.equal(DETAIL.includes('本机写下'), false,
      'ChatDetail.ets 全文不得出现旧小字字面量（包括注释；输入区条数事实行不在此列）');
    assert.match(COMPOSER_CODE, /placeholder: COMPOSER_PLACEHOLDER/, '占位提示只能来自模型');
    assert.match(COMPOSER_CODE, /label: COMPOSER_SEND_LABEL,/, '发送键的字面量只能来自模型');
    // 输入区组件**没有自己的文案**：剥掉注释后一个中文字符都不该剩下（每句话都来自模型常量）。
    assert.equal(/[\u4e00-\u9fff]/.test(COMPOSER_CODE), false,
      'ChatComposer 不得写自己的文案（剥注释后不应有任何中文字面量）');
    assert.match(COMPOSER, /from '\.\.\/model\/chatComposer';/, '闸门与文案必须来自输入区模型');
    assert.match(COMPOSER, /from '\.\.\/model\/chatPrompt';/, '长度上限必须来自消息模型（PROMPT_MAX_TEXT）');
    assert.match(COMPOSER, /maxLength\(PROMPT_MAX_TEXT\)/, 'TextArea 的长度上限必须与模型同一个常量');
    assert.match(COMPOSER, /Text\(`\$\{this\.draft\.length\}\/\$\{PROMPT_MAX_TEXT\}`\)/,
      '计数行必须由同一个上限拼出来（不写第二份 4000）');
    assert.equal(/4000/.test(COMPOSER_CODE), false, '输入区不得写死 4000（上限只有 PROMPT_MAX_TEXT 一份）');

    // (6) 既有出口的两句文案逐字保留（这一批改了它「对谁出现」，没改措辞）。
    assert.match(DETAIL, /label: '在电脑上继续'/, '出口按钮文案不变');
    assert.match(DETAIL, /disabledReason: '先在设置里填写电脑上的 DSH 地址'/, '禁用原因不变');
    assert.match(
      DETAIL,
      /Text\('在电脑上继续：打开远程控制页，用你自己的 DSH 继续这条会话；本页只读，写入仍是电脑端的事。'\)/,
      '出口说明逐字不变'
    );
  });

  // CDA-12（b52 修复轮，五项评审的页面侧收口）：气泡只显示真正写下去的那串字节、写入期间输入区锁住、
  // 仓库之外的待恢复记录没写成必须说出来、页内「还在等同步」的条数在页面重新可见时重读、
  // 出队证明的真实成本与桥不可用时的 fail-safe 写进代码与注释。
  // 对应：P2-1 / P3-2 / P3-5 / P3-1。每一条都是纯文本可判定的事实，不声称 ArkTS 运行行为。
  test('CDA-12 写的是哪串就显示哪串；写入期间锁住输入区；记录没写成有警告；条数随页面可见刷新', () => {
    const sendNow = blockOf(DETAIL_CODE, 'private async sendNow(): Promise<void> {');

    // (a) P2-1：先按值捕获，再 await；气泡与真正写下去的都是这一串。
    assert.match(sendNow, /const sent: string = this\.draft;/,
      '写之前必须按值捕获正文（await 之后再读 this.draft 会把等待期间新打的字当成气泡正文）');
    assert.match(sendNow, /chatPromptStore\.send\(this\.chatId, sent\)/,
      '真正写下去的那串字节必须是捕获到的那一串');
    // b60 retarget（点名）：旧断言 `next.push(sent)` 钉住「只追加裸正文」；b60 起本地条目是 {id,text}，
    // 必须带上 send() 返回的 tp-id 才能按 promptId 对账退场，旧断言失效。替换为逐字形状断言（更严）。
    assert.match(sendNow, /next\.push\(\{ id: outcome\.id, text: sent \}\);/,
      '气泡条目必须是 {id: outcome.id, text: sent}：正文是真正写下去的那一串，id 是 send 返回的 tp-id（空 id 由纯函数按无 id 条目对账）');
    assert.equal(sendNow.includes('next.push(sent)'), false,
      '不得再只追加裸正文（旧 string 形态无键可认，正文退场无从对账）');
    assert.equal(sendNow.includes('.push(this.draft)'), false,
      '绝不许把 await 之后重新读到的 this.draft 推进气泡（评审 P2-1 的缺陷形态）');

    // (b) 清空只在正文仍是那一串时做：写入期间新打进来的字一个都不丢。
    assert.match(sendNow, /if \(this\.draft === sent\) \{\s*\n\s*this\.draft = '';\s*\n\s*\}/,
      '只在正文仍等于写下去的那一串时才清空（用户新打的字必须留下）');

    // (c) 输入区在写入期间锁住（锁住的框是看得见的，比静默丢键击诚实）。
    const area = COMPOSER_CODE.slice(COMPOSER_CODE.indexOf('TextArea({'), COMPOSER_CODE.indexOf('onChange('));
    assert.ok(area.length > 0, '必须能截到 TextArea 的属性链（锚点存在）');
    assert.match(area, /\.enabled\(!this\.busy\)/,
      'TextArea 必须在 busy 期间不可编辑（写入期间不许再收键击）');
    assert.match(area, /\.minLines\(2\)/, 'b63a：输入框默认 2 行起（自适应高度的下限）');
    // b64 retarget（点名，S-lane）：旧断言 `\.maxLines\(6\)` 钉单参截断形态；S-lane 已把源码改成
    // 双参 SCROLL overload（API 20，溢出走框内滚动），旧正则不再命中。替换为逐字双参形状（更严）+
    // 单参形态绝迹钉。
    assert.match(area, /\.maxLines\(6, \{ overflowMode: MaxLinesMode\.SCROLL \}\)/,
      'S-lane：输入框最高 6 行必须走双参 SCROLL overload（maxLines(6, { overflowMode: MaxLinesMode.SCROLL })；是否真滚动待真机验，见 ChatComposer.ets 注释）');
    assert.equal(/\.maxLines\(6\)/.test(COMPOSER_CODE), false,
      '单参 maxLines(6) 形态必须绝迹（截断显示已被 SCROLL overload 取代）');
    assert.equal(/\.height\(/.test(area), false, 'b63a：TextArea 不得设固定高度（设高度即关掉按内容自适应）');

    // (d) P3-2：非致命警告单独一行、警告色，位置在失败行之后、按钮之前；页面把冻结句传下去。
    assert.match(COMPOSER, /@Prop warningText: string = '';/, '组件要有一个只放冻结警告的入参');
    const failAt = COMPOSER.indexOf('if (this.failureText.length > 0) {');
    const warnAt = COMPOSER.indexOf('if (this.warningText.length > 0) {');
    const buttonAt = COMPOSER.indexOf('ActionButton({');
    assert.ok(failAt >= 0 && warnAt > failAt, '警告行必须排在失败行之后（两件事，不并成一句）');
    assert.ok(buttonAt > warnAt, '警告行必须排在按钮之前（在输入区里，不在按钮下面）');
    const warnBlock = COMPOSER.slice(warnAt, buttonAt);
    assert.match(warnBlock, /Text\(this\.warningText\)/, '警告正文必须来自页面的入参');
    assert.match(warnBlock, /fontColor\(\$r\('app\.color\.warning'\)\)/, '警告用警告色，不用危险色');
    assert.match(warnBlock, /\.width\('100%'\)/, '警告占满一行');
    assert.match(warnBlock, /\.maxLines\(3\)/, '警告最多三行');
    assert.match(warnBlock, /textOverflow\(\{ overflow: TextOverflow\.Ellipsis \}\)/, '超出省略，不撑破输入区');
    assert.match(DETAIL, /@State journalWarn: string = '';/, '页面要有一个警告状态');
    assert.match(sendNow, /this\.journalWarn = '';/, '每次写之前先清掉上一次的警告');
    assert.match(sendNow, /outcome\.journal/, '页面必须读 outcome.journal 才知道记录写没写成');
    assert.match(sendNow, /COMPOSER_JOURNAL_WARN/, '上屏的只能是模型里那句冻结句');
    assert.equal(/this\.journalWarn = outcome\.journal/.test(sendNow), false,
      'typed 原因是诊断词汇，绝不直接上屏');
    assert.match(DETAIL, /warningText: this\.journalWarn,/, '页面必须把那个状态传给输入区（组件自己不读盘）');

    // (e) P3-5：页面重新可见时重读「还在等同步」的条数（与 pages/Index.ets 同一个模式，不引定时器）。
    const pageShow = blockOf(DETAIL_CODE, 'onPageShow(): void {');
    assert.match(pageShow, /this\.refreshPendingCount\(\);/, 'onPageShow 必须重读条数');
    assert.equal((DETAIL.match(/onPageShow\(\): void/g) ?? []).length, 1, '只能有一个 onPageShow');

    // (e2) P3（b59）：重新可见时**也**重读转录——被遮住期间落进仓库的回复，不必等用户退回列表再进来
    // （重建页面）才看得见。只许「重读一次」：不许定时器 / 轮询；失败不许把已经渲染的转录变成错误屏，
    // 这条规则由源码钉住（不靠信任）。
    assert.match(pageShow, /this\.refreshTranscript\(\);/,
      'onPageShow 必须调用转录重读方法（否则重新可见仍是旧快照）');
    assert.match(pageShow, /if \(this\.firstShow\) \{/,
      '首次 show 与 aboutToAppear 同帧：必须用 firstShow 跳过一次（Settings.ets 的既有写法）');
    assert.match(pageShow, /this\.refreshPendingCount\(\);\s*\n\s*if \(this\.firstShow\) \{/,
      '条数照旧每次都重读；被跳过的只能是转录那一次（两件事不能一起跳过）');
    assert.match(DETAIL_CODE, /private firstShow: boolean = true;/,
      'firstShow 必须是页面自己的私有标志（初值 true = 首次 show 跳过转录重读）');
    assert.equal(/setInterval\(/.test(DETAIL), false,
      '转录重读只挂在 onPageShow 上：不得引入定时器 / 轮询');
    assert.match(DETAIL, /private async refreshTranscript\(\): Promise<void> \{/,
      '重读要是一个独立的小方法（onPageShow 里不抄第二套落状态的代码）');
    const refresh = blockOf(DETAIL_CODE, 'private async refreshTranscript(): Promise<void> {');
    assert.match(refresh, /chatStore\.loadChat\(this\.chatId\)/,
      '重读必须走同一个 store 读取（不自己拼路径、不另造判据）');
    assert.match(refresh, /if \(this\.disposed\) \{/, 'await 之后必须尊重 disposed');
    assert.match(refresh, /this\.setKind\(/, '成功后要落种类（与首次读取同一套状态）');
    assert.match(refresh, /this\.applyMeta\(result\)/, '成功后要落标题 / 副标题');
    assert.match(refresh, /this\.messages = result\.messages/, '成功后要落消息');
    assert.match(refresh, /this\.scrollToLatest\(\);/, '成功后仍停在最新一条（重新可见 = 重新进入）');

    // (e2-b) P3-4：`ok:true` 不等于「屏幕该变空」。快进把 `session.jsonl` 重写到一半时，`loadChat`
    // 仍然是成功（`meta.json` 能 parse、两个文件在），而 `toMessages` 把半截行整行跳过 —— 重读拿到的
    // 就是 `ok:true` + 0 条。替换转录必须**在闸内**发生：这次读到 ≥1 条 || 页面本来是空的。
    // 非空洞证明：删掉这道闸（把赋值提回无条件执行）时，下面的 blockOf 找不到锚点、断言即失败。
    assert.match(refresh,
      /const incomingCount: number = result\.messages === undefined \? 0 : result\.messages\.length;/,
      '重读必须先数一次这次读到几条（ok:true 也可能读出 0 条）');
    const replaceGuard = blockOf(refresh, 'if (incomingCount > 0 || this.messages.length === 0) {');
    assert.match(replaceGuard, /this\.messages = result\.messages/,
      '替换转录必须在「读到 ≥1 条 || 页面本来为空」这道闸里面（0 条成功不许清空屏幕上正在读的转录）');
    assert.match(replaceGuard, /this\.scrollToLatest\(\);/, '滚到最新一条也归这道闸（0 条重读不许把屏幕跳走）');
    assert.equal(refresh.replace(replaceGuard, '').includes('this.messages = result.messages'), false,
      '闸外不许再有第二个无条件的消息赋值（否则整道闸被绕过）');
    // 零条成功仍然是一次成功的读：标题 / 副标题照常更新（在闸外），只有消息与滚动位置不动。
    assert.equal(refresh.replace(replaceGuard, '').includes('this.applyMeta(result)'), true,
      '0 条成功仍要落标题 / 副标题（闸只守消息与位置，不守 meta）');
    // 确切的闸语义：页面已有内容（this.messages.length > 0）且这次 0 条时，两个落状态的写都不执行。
    // b60 retarget（点名）：旧断言钉「闸内恰好两步（替换消息 + 滚到最新）」；b60 起转录替换路径必须同闸
    // 按新转录退场本地条目，所以闸内恰好三步。旧断言因新增的合法一步失效，替换为仍逐字钉死全部内容与顺序的断言（等强）。
    // b64 retarget（点名）：旧断言钉「闸内恰好三步」；b64 起成功重读同一趟还要刷回执索引并重算 pending
    // （refreshPendingCount 内含唯一 countUndelivered 调用点），三步断言失效。替换为仍逐字钉死全部内容
    // 与顺序的四步断言（等强）：替换转录 → 对账 → 回执刷新兼重算条数 → 滚到最新。
    assert.match(replaceGuard, /^\{\s*this\.messages = result\.messages[\s\S]*this\.localTexts = reconcileLocalTexts\(this\.localTexts, this\.messages\);\s*this\.refreshPendingCount\(\);\s*this\.scrollToLatest\(\);\s*\}$/,
      '闸内恰好四步且顺序固定：替换转录 → 按新转录对账本地条目 → 刷回执并重算 pending → 滚到最新（没有第五个落状态写）');
    assert.equal(refresh.replace(replaceGuard, '').includes('refreshPendingCount'), false,
      '闸外不得重算 pending（ok:false / 抛错 / 0 条被挡的刷新绝不许动条数，prior count 保留）');
    assert.match(replaceGuard, /this\.localTexts = reconcileLocalTexts\(this\.localTexts, this\.messages\);/,
      '本地条目退场必须在替换闸内、用新转录对账（闸外对账会让失败 / 0 条刷新误退场）');
    assert.equal(refresh.replace(replaceGuard, '').includes('this.localTexts'), false,
      '闸外不得碰 localTexts（ok:false / 抛错 / 0 条被挡的刷新绝不许让本地气泡消失）');
    assert.equal(/this\.localTexts = \[\]/.test(refresh), false,
      '刷新路径不得把本地条目清空（失败重读不是退场对账）');
    assert.equal(/this\.messages = \[\]/.test(refresh), false,
      '刷新失败 / 抛错不许把已渲染的转录清空（空屏）');
    assert.equal(/this\.loading = true/.test(refresh), false,
      '刷新不许点亮全屏 loading（loading 只归 load() 所有）');
    assert.equal(/this\.errorText = `/.test(refresh), false,
      '刷新失败不许写错误原因（错误态只归 load()，那条失败路径不许被复制一份）');
    const loadBlock = blockOf(DETAIL_CODE, 'private async load(): Promise<void> {');
    assert.match(loadBlock, /this\.messages = \[\];/,
      '首次读取原有的失败清空路径必须保留（清空是 load() 的职责，不是刷新的）');

    // (f) P3-1：出队证明的真实成本 + 桥不可用时的 fail-safe（连 reader 都不建）。
    const reconcile = between(
      PROMPT_STORE,
      'async reconcile(): Promise<PromptReconcileOutcome> {',
      'pendingCountFor(sessionId: string): number {'
    );
    assert.ok(reconcile.indexOf('bridgeGitRunner.available()') >= 0,
      '必须先判桥可用，再决定要不要建远端 reader');
    assert.ok(reconcile.indexOf('bridgeGitRunner.available()') < reconcile.indexOf('bridgeGitRunner.showMain('),
      '可用性判断必须在 showMain 之前（否则每条记录都要等一次 runner 预算）');
    assert.match(
      reconcile,
      /async \(relPath: string\): Promise<string> => \{\s*\n\s*void relPath;\s*\n\s*return '';\s*\n\s*\}/,
      '桥不可用时的 reader 必须立刻回答「证明不了」（空串），一次远端读都不发'
    );
    assert.match(reconcile, /bridgeGitRunner\.showMain\(relPath\)/, '桥可用时仍然只读 origin/main 那一份字节');
    assert.equal(/两者都不需要网络/.test(PROMPT_STORE), false,
      '旧说法「恢复与出队都不需要网络」不成立：出队的证明要一次远端读');
    assert.match(PROMPT_STORE, /桥不可用时连 reader 都不建/, '真话必须写在注释里（不只看代码）');
    assert.match(PROMPT_STORE, /每条记录的出队证明要一次远端读/, '每条记录一次远端读的成本也要写清');
    assert.equal(/两者都不需要网络/.test(SYNC_PROTOCOL_STORE), false,
      '周期入口的注释同样不许再写「不需要网络」');
    assert.match(SYNC_PROTOCOL_STORE, /一次远端读都不发/, '桥不可用时周期的行为要写清（一条都不剪）');
  });

  // CDA-13（b60）：本地乐观气泡携带 tp-id、按转录存在性退场、渲染与转录用户气泡同形且无小字。
  // 点名废弃的旧形态：localTexts 是 string[]、sendNow 丢弃 outcome.id、条目从不退场、
  // LocalSentRows 自成一套气泡并挂一行小字。本测试逐项钉新形态。
  // ArkTS 编译不在 Node 门禁内（未验证，待构建轮），这里只钉源码事实。
  test('CDA-13 b60 本地条目 {id,text}：sendNow 带 outcome.id，load 与 refresh 同闸对账，渲染复用 MessageRow 且无小字', () => {
    // (1) 状态与导入：条目类型与对账纯函数都来自 model/chatList，页面不自己定义对账规则。
    assert.match(DETAIL, /@State localTexts: LocalTextEntry\[\] = \[\];/,
      'localTexts 状态必须是 LocalTextEntry[]（每条带 send 返回的 tp-id 与正文）');
    assert.match(DETAIL, /import \{ formatChatTime, reconcileLocalTexts \} from '\.\.\/model\/chatList';/,
      '对账函数 reconcileLocalTexts 必须从纯模型 chatList 导入（页面不自写退场规则）');
    assert.match(DETAIL, /import type \{ ChatIndexEntry, ChatKind, ChatMessage, LocalTextEntry \} from '\.\.\/model\/chatList';/,
      'LocalTextEntry 类型必须从纯模型导入（与 ChatMessage 同一来源）');
    assert.equal(/@State localTexts: string\[\]/.test(DETAIL), false,
      '旧 string[] 形态必须绝迹（裸正文条目无 tp-id 可认，退场无从对账）');

    // (2) sendNow 条目构造：新数组类型逐字钉住，outcome.id 只在此取一次。
    const sendNow = blockOf(DETAIL_CODE, 'private async sendNow(): Promise<void> {');
    assert.match(sendNow, /const next: LocalTextEntry\[\] = \[\];/,
      'sendNow 的新数组必须是 LocalTextEntry[]（与 @State 同类型）');
    assert.equal((sendNow.match(/outcome\.id/g) ?? []).length, 1,
      'outcome.id 必须在条目构造处被取用恰好一次（旧形态直接丢弃它）');

    // (3) load() 成功路径：先落新转录再对账恰好一次；该方法内不得有第二处写 localTexts，
    // 也不得拿条数 / journal 当退场判据（判据唯一是转录 promptId 存在性，纯函数内部实现）。
    const loadBlock = blockOf(DETAIL_CODE, 'private async load(): Promise<void> {');
    assert.equal((loadBlock.match(/reconcileLocalTexts\(this\.localTexts, this\.messages\)/g) ?? []).length, 1,
      'load() 成功路径必须恰好对账一次（在转录替换之后）');
    assert.ok(loadBlock.indexOf('this.messages = result.messages') >= 0 &&
      loadBlock.indexOf('this.localTexts = reconcileLocalTexts') > loadBlock.indexOf('this.messages = result.messages'),
      '必须先落新转录、再按新转录对账（顺序反了等于拿旧转录退场）');
    assert.equal((loadBlock.match(/this\.localTexts =/g) ?? []).length, 1,
      'load() 内只有成功路径这一处写 localTexts（失败 / 声明在途路径不碰本地条目）');
    // b64 retarget（点名）：旧断言禁 load/refresh 出现 `pendingCount|journal` 字样——那是为了钉
    // 「退场不读条数」。b64 起这两处合法地多一步 refreshPendingCount()（回执刷新 + 条数重算，在对账
    // 之后，与退场判据无关），旧正则会误伤。替换为精确禁令（等强）：仍禁直接读 journal 条数
    // （pendingCountFor）与 journal 字样，且不许绕过 helper 直接写 pendingCount。
    assert.equal(/pendingCountFor|journal/i.test(loadBlock), false,
      'load() 的退场不得读 journal 条数（退场键是转录存在性，不是出队剪枝；条数重算只能经 refreshPendingCount）');
    assert.equal(/this\.pendingCount =/.test(loadBlock), false,
      'load() 不得直接写 pendingCount（只能在对账之后调 refreshPendingCount() 重算一次）');

    // (4) refreshTranscript()：恰好对账一次（闸内由 CDA-12 (e2-b) 钉死位置），同样不读 journal 条数。
    const refresh = blockOf(DETAIL_CODE, 'private async refreshTranscript(): Promise<void> {');
    assert.equal((refresh.match(/reconcileLocalTexts\(this\.localTexts, this\.messages\)/g) ?? []).length, 1,
      'refreshTranscript() 必须恰好对账一次（且只能在替换闸内，见 CDA-12）');
    assert.equal(/pendingCountFor|journal/i.test(refresh), false,
      'refreshTranscript() 的退场不得读 journal 条数（失败重读绝不退场；重算只能经闸内 refreshPendingCount）');
    assert.equal(/this\.pendingCount =/.test(refresh), false,
      'refreshTranscript() 不得直接写 pendingCount（只能经闸内 refreshPendingCount 重算）');

    // (5) 全页对账调用点恰好两个：load 成功路径 + refresh 替换闸内（不多加一个旁路退场点）。
    assert.equal((DETAIL_CODE.match(/reconcileLocalTexts\(this\.localTexts, this\.messages\)/g) ?? []).length, 2,
      '对账调用点全文恰好两个（load 成功路径 + refresh 替换闸内），不得靠定时器 / 订阅另开退场路径');

    // (6) 渲染：复用转录 user 气泡的 MessageRow（同形由同一条路径保证），不自成一套气泡，
    // 无每气泡小字，无任何送达承诺词。
    const localBlock = blockOf(DETAIL_CODE, 'LocalSentRows() {');
    // b64 retarget（点名）：旧断言钉两参调用 `MessageRow('user', item.text)`；b64 起同一行多传回执小字
    // 门控三元（isDelivered 为真才给 DELIVERED_TAG，否则空串）。渲染路径仍是同一条 MessageRow。
    assert.match(localBlock, /this\.MessageRow\('user', item\.text, isDelivered\(item\.id, this\.ackIndex\) \? DELIVERED_TAG : ''\)/,
      '本地条目必须复用转录用户气泡渲染 MessageRow(\'user\', item.text, 门控小字)（同形靠同一条路径；小字只由回执门控给出）');
    assert.equal(localBlock.includes('brand_soft'), false,
      'LocalSentRows 不得自带气泡底色（自带一份就是两套形状，必然漂移；同形只能来自 MessageRow 复用）');
    assert.equal(localBlock.includes('LOCAL_BUBBLE_CAPTION'), false,
      'LocalSentRows 不得渲染已删除的每气泡小字常量');
    assert.equal(localBlock.includes('本机写下'), false,
      'LocalSentRows 不得出现旧小字字面量');
    for (const claim of ['已送达', '发送成功', '送达']) {
      assert.equal(localBlock.includes(claim), false, `本地气泡不得出现「${claim}」（没有回执就不许有送达状态）`);
    }
    assert.match(localBlock, /\(item: LocalTextEntry, index: number\)/,
      'LocalSentRows 的 ForEach 条目类型必须是 LocalTextEntry（渲染读 item.text）');
  });

  // CDA-14（b62）：保活的详情页重新可见时，除了立即重读转录，还要（在守卫与冷却允许时）
  // 请求一次前台周期并在完成后重读——与 Home.onPageShow 同一触发名、同一 5 分钟冷却、
  // 同一协调器单飞入口；不新增定时器 / 轮询 / 触发名，周期完成后的重读仍走 refreshTranscript。
  test('CDA-14 b62 保活详情页 show 时请求前台周期：守卫/配置/冷却/单飞全过后 runOnce(foreground)，完成后重读转录', () => {
    // (1) 方法定义与唯一调用点：onPageShow 里在立即重读之后才 fire-and-forget 发起。
    assert.match(DETAIL, /private async requestForegroundOnShow\(\): Promise<void> \{/,
      '保活详情页必须有私有的 requestForegroundOnShow 方法（show 的请求入口，不另开公开面）');
    const pageShow = blockOf(DETAIL_CODE, 'onPageShow(): void {');
    assert.equal((pageShow.match(/void this\.requestForegroundOnShow\(\);/g) ?? []).length, 1,
      'onPageShow 必须恰好发起一次前台周期请求');
    assert.equal((DETAIL_CODE.match(/this\.requestForegroundOnShow\(\)/g) ?? []).length, 1,
      'requestForegroundOnShow 全页只能有一个调用点（onPageShow），不得在别处另开请求入口');
    assert.ok(pageShow.indexOf('if (this.firstShow)') < pageShow.indexOf('this.refreshTranscript();'),
      '首次 show 必须先跳过（与 aboutToAppear 同帧已读过），请求同样不得在首次 show 发起');
    assert.ok(pageShow.indexOf('this.refreshTranscript();') < pageShow.indexOf('void this.requestForegroundOnShow();'),
      '立即重读（本机已有内容）必须在请求周期之前（顺序：先显示已有、再请求拉取）');
    assert.match(pageShow, /if \(!this\.disposed\) \{[\s\S]*this\.refreshTranscript\(\);[\s\S]*void this\.requestForegroundOnShow\(\);[\s\S]*\}/,
      '请求必须在 disposed 守卫内（页面已销毁不得再发起周期）');

    const fg = blockOf(DETAIL_CODE, 'private async requestForegroundOnShow(): Promise<void> {');

    // (2) 入口守卫顺序与 Home.maybeForegroundSync 一致：disposed → 冷启动挂起 → 配置。
    assert.match(fg, /^\{\s*if \(this\.disposed\) \{\s*return;/,
      '方法必须先判 disposed（页面已销毁直接返回，不读配置、不发请求）');
    assert.match(fg, /const startup = homeStartupSync\.snapshot\(\);/,
      '必须先读冷启动快照（与 Home 同一个进程单例）');
    assert.match(fg, /if \(startup\.requested && !startup\.attempted\) \{\s*return;/,
      '冷启动请求还挂着时绝不在详情页插一脚（与 Home 同一条守卫，避免双周期）');
    assert.ok(fg.indexOf('homeStartupSync.snapshot()') < fg.indexOf('settingsStore.load('),
      '冷启动守卫必须在配置冷读之前（挂起时连配置都不读）');
    assert.ok(fg.indexOf('settingsStore.load(') < fg.indexOf('globalRefreshCoordinator.runOnce('),
      '配置判据必须在发起周期之前（未配置零周期）');
    assert.match(fg, /settingsStore\.load\(getContext\(this\) as common\.UIAbilityContext\)/,
      '配置必须冷读 settingsStore（与本页 loadRemoteTarget 同一个读口）');
    assert.match(fg, /repoUrl: settings\.repoUrl,[\s\S]*token: settings\.token,[\s\S]*authMode: settings\.authMode/,
      '配置判据的三个字段必须与 Home.isSyncConfigured 逐字同形');
    assert.match(fg, /isRepoConfigured\(input\)/,
      '已配置判据必须复用 model/repoConfigured 的唯一谓词（不自写第二份）');
    assert.match(fg, /catch \{\s*return;/,
      '配置冷读抛错按未配置静默返回（零周期、零状态写入、不弹第二个错误面）');

    // (3) 冷却与单飞：一切镜像 Home，但 liveness 不跳过——在途时跟随同一周期等完成。
    assert.match(fg, /const inFlight = globalRefreshCoordinator\.isRefreshing\(\);/,
      '必须先读协调器在途事实（决定等完成还是直接返回）');
    assert.match(fg, /shouldRunForegroundTrigger\(\{[\s\S]*configured: true,[\s\S]*inFlight: false,[\s\S]*nowMs: Date\.now\(\),[\s\S]*lastAttemptMs: globalRefreshCoordinator\.lastAttemptAt\(\)/,
      '冷却判定必须与 Home 逐字同形（inFlight 硬编码 false 只为算 due，liveness 另行读）');
    assert.match(fg, /if \(!due && !inFlight\) \{\s*return;/,
      '冷却未到且无在途周期才返回（立即重读已完成；冷却对请求同样生效）');
    assert.ok(fg.indexOf('const due') > fg.indexOf('const inFlight'),
      'due 的计算在 liveness 读取之后（顺序与构造的 inFlight:false 判据一致）');

    // (4) 发起：复刻 Chats 下拉的 bind + overrides 形态，触发名复用 foreground。
    assert.match(fg, /bindBridgeRunner\(getContext\(this\) as common\.UIAbilityContext\);/,
      '发起前必须 bindBridgeRunner（与 Chats 下拉同一前置，Home 未配钩子时也不裸奔）');
    assert.match(fg, /markSyncing: \(\): void => \{\s*syncStatusStore\.setSyncing\(\);\s*\}/,
      'overrides.markSyncing 必须与 Chats 同形（状态行仍由 syncStatusStore 唯一落点）');
    assert.match(fg, /runCycle: async \(\): Promise<RefreshCycleResult \| null> => \{\s*return await syncProtocolStore\.runConfiguredCycle\(\);\s*\}/,
      'overrides.runCycle 必须与 Chats 同形（唯一周期入口仍是 runConfiguredCycle）');
    assert.equal((DETAIL_CODE.match(/globalRefreshCoordinator\.runOnce\(/g) ?? []).length, 1,
      '全页只能有一个 runOnce 调用点（单飞协调器唯一入口，不另开第二个周期）');
    assert.equal((DETAIL_CODE.match(/'foreground'/g) ?? []).length, 1,
      '触发名只能复用既有的 foreground 字面量恰好一次（不新增触发名）');
    assert.match(fg, /try \{[\s\S]*await globalRefreshCoordinator\.runOnce\(\{[\s\S]*\}, 'foreground'\);/,
      'runOnce 必须在 try 内并带 foreground 触发名（拒绝只发生在未接线时，由 catch 静默收尾）');

    // (5) 完成后重读：await 之后先判 disposed，再走既有 refreshTranscript（闸在那方法内部）。
    const afterRun = fg.slice(fg.indexOf("'foreground'"));
    assert.equal((afterRun.match(/catch \{\s*return;/g) ?? []).length, 1,
      'runOnce 的拒绝必须恰好由一个静默 catch 收尾（不弹提示、不写第二份错误）');
    assert.match(afterRun, /if \(this\.disposed\) \{/,
      '周期完成后必须再判 disposed（等待期间页面可能已销毁）');
    assert.ok(afterRun.indexOf('if (this.disposed)') < afterRun.indexOf('await this.refreshTranscript();'),
      'disposed 复核必须在完成重读之前（已销毁就不再触碰页面状态）');
    assert.equal((fg.match(/await this\.refreshTranscript\(\);/g) ?? []).length, 1,
      '方法内必须恰好完成重读一次（且是 await，跟随/领导周期落盘后才读）');
    assert.equal((fg.match(/reconcileLocalTexts/g) ?? []).length, 0,
      '完成重读不得直接调对账（必须走 refreshTranscript 既有的替换闸）');

    // (6) 纪律：无定时器 / 轮询、无新触发名、新代码与注释里没有被禁的字面量。
    assert.equal(/setInterval\(/.test(fg), false, '请求只能挂在 onPageShow 上：不得引入定时器');
    assert.equal(/setTimeout\(/.test(fg), false, '请求不得新增延时重试（滚动的那两处既有延时不在本方法内）');
    assert.equal((DETAIL_CODE.match(/reconcileLocalTexts\(this\.localTexts, this\.messages\)/g) ?? []).length, 2,
      '全页对账调用点仍恰好两个（CDA-13 不变：本方法不新增旁路退场点）');
    const rawAt = DETAIL.lastIndexOf('private async requestForegroundOnShow');
    assert.ok(rawAt >= 0, '源码里必须能找到 requestForegroundOnShow 定义（原始文本）');
    const docAt = DETAIL.lastIndexOf('/**', rawAt);
    const nextAt = DETAIL.indexOf('\n  private ', rawAt + 10);
    const rawSeg = DETAIL.slice(docAt, nextAt > rawAt ? nextAt : DETAIL.length);
    assert.equal(rawSeg.includes('发送'), false,
      '新方法与其注释不得出现被禁的字面量（见 bBatch/chatDeclarationUi 的原始禁令）');
    assert.equal(rawSeg.includes('[sync-trigger]'), false,
      '新代码不得写触发日志字面量（日志由协调器统一打）');

    // (7) 导入：全部来自既有单例 / 纯模型，没有新建面。
    assert.match(DETAIL, /import \{ globalRefreshCoordinator \} from '\.\.\/model\/homeGlobalRefresh';/);
    assert.match(DETAIL, /import type \{ RefreshCycleResult \} from '\.\.\/model\/homeGlobalRefresh';/);
    assert.match(DETAIL, /import \{ shouldRunForegroundTrigger \} from '\.\.\/model\/syncTriggerPolicy';/);
    assert.match(DETAIL, /import \{ homeStartupSync \} from '\.\.\/model\/homeStartupSync';/);
    assert.match(DETAIL, /import \{ isRepoConfigured \} from '\.\.\/model\/repoConfigured';/);
    assert.match(DETAIL, /import type \{ RepoConfigInput \} from '\.\.\/model\/repoConfigured';/);
    assert.match(DETAIL, /import \{ bindBridgeRunner \} from '\.\.\/services\/gitRunner';/);
    assert.match(DETAIL, /import \{ syncProtocolStore \} from '\.\.\/services\/syncProtocolStore';/);
    assert.match(DETAIL, /import \{ syncStatusStore \} from '\.\.\/services\/syncStatusStore';/);
    assert.match(DETAIL, /import type \{ ScheduleSettings \} from '\.\.\/services\/settingsStore';/);
  });
});

describe('C. 消息流与打开位置：对齐 demo 的形状，不伪造流式', () => {
  test('CDA-08 user 是右侧气泡、assistant 是左侧整行、工具行仍是灰字等宽', () => {
    const userBranch = between(DETAIL, "if (role === 'user') {", "} else if (role === 'tool') {");
    assert.match(userBranch, /justifyContent\(FlexAlign\.End\)/, 'user 消息必须靠右');
    assert.match(userBranch, /brand_soft/, 'user 消息要有气泡底色');
    assert.match(userBranch, /borderRadius\(RADIUS\.md\)/, '气泡要有圆角');
    assert.match(userBranch, /USER_BUBBLE_MAX_WIDTH/, '气泡宽度要有上限（不能拉成整行）');
    // b64 retarget（点名）：旧断言要求 copyOption 逐字出现在 user 分支的 Text(text) 上；b64 起正文改走
    // 共享 MessageBody/SpanText 渲染（parseAssistantText 逐次现算），copyOption 随之上移到 SpanText 的
    // Text 上（CDA-15 钉）。此处替换为委托钉：气泡正文必须经 MessageBody（同一条 Markdown 路径）。
    assert.match(userBranch, /this\.MessageBody\(text\)/, '气泡正文必须走共享 MessageBody（本地与转录同一路径现算解析）');
    assert.equal(userBranch.includes('roleLabel'), false, 'user 侧不再重复角色小字（位置就是「我」）');

    // b52 retarget（收紧，不是放宽）：切片终点从「文件结尾」改成「下一个 @Builder」，否则后面新增的
    // `LocalSentRows`（右侧气泡，本来就有 brand_soft）会被算进 assistant 分支，这条断言就失去对象。
    const assistantBranch = between(
      DETAIL,
      "} else {\n      Column({ space: SPACING.xs }) {",
      'MessageList() {'
    );
    assert.match(assistantBranch, /this\.roleLabel\(role\)/, 'assistant / system / other 保留角色小字');
    assert.equal(assistantBranch.includes('brand_soft'), false, 'assistant 不上气泡：长回答整行铺满');
    // b64 retarget（点名）：同上——copyOption 已上移到 SpanText（CDA-15 钉其存在），此处钉委托。
    assert.match(assistantBranch, /this\.MessageBody\(text\)/, 'assistant 正文同样走 MessageBody（与用户行同一代码路径）');

    const toolBranch = between(DETAIL, "} else if (role === 'tool') {", "} else {");
    assert.match(toolBranch, /fontFamily\('monospace'\)/, '工具行仍是等宽灰字');
    assert.match(toolBranch, /fontColor\(\$r\('app\.color\.text_secondary'\)\)/);
  });

  test('CDA-09 打开会话停在最新一条（demo 的行为），滚动失败不改变任何状态', () => {
    assert.match(DETAIL, /private listScroller: Scroller = new Scroller\(\);/, '消息列表需要一个滚动控制器');
    assert.match(DETAIL, /List\(\{ scroller: this\.listScroller \}\)/, 'List 必须挂上这个控制器');
    assert.match(DETAIL, /this\.listScroller\.scrollEdge\(Edge\.Bottom\)/, '必须滚到底部（最新一条）');
    const scroll = between(DETAIL, 'private scrollToLatest(): void {', 'private async loadRemoteTarget');
    assert.match(scroll, /if \(this\.disposed\) \{\s*return;/, '页面已销毁时不得再滚');
    assert.match(scroll, /catch \(error\) \{\s*return;/, '滚动异常只吞掉，不改状态、不弹提示');
    assert.equal(
      (scroll.match(/setTimeout\(\(\): void => \{/g) ?? []).length,
      2,
      '布局未完成时忽略 scrollEdge，所以要延后再滚一次（两次 setTimeout）'
    );
    assert.match(scroll, /this\.scrollToLatestOnce\(\)/, '两次定时都只调一次「滚到底」的私有方法');
  });

  test('CDA-10 不伪造流式 / 打字机：没有「正在输入」「正在生成」这类动画或文案', () => {
    for (const fake of ['正在输入', '正在生成', '打字', 'typing', 'streaming', 'Streaming']) {
      assert.equal(DETAIL_CODE.includes(fake), false, `只读页不得出现「${fake}」这类假流式`);
    }
    assert.equal(/setInterval\(/.test(DETAIL_CODE), false, '不得用定时器伪造「正在回答」的节奏');
  });
});

// ---------------------------------------------------------------- D. b64 页集成：回执小字 / pending 重算 / Markdown 渲染

describe('D. b64：电脑回执小字 + ack-aware pending + Markdown Phase-1 渲染（单一 MessageRow 路径）', () => {
  test('CDA-15 Markdown：MessageBody 逐次现算 parseAssistantText，块分发齐全，Span 行内样式，链接无点击，无假渲染', () => {
    // (1) 导入：解析器与块/span 类型都来自纯模型 chatRender，页面不自写第二份解析。
    assert.match(DETAIL, /import \{ parseAssistantText \} from '\.\.\/model\/chatRender';/,
      'parseAssistantText 必须从纯模型 chatRender 导入');
    assert.match(DETAIL, /import type \{ RenderBlock, RenderSpan \} from '\.\.\/model\/chatRender';/,
      'RenderBlock / RenderSpan 类型必须从纯模型导入');

    // (2) 逐次现算、绝不缓存：全页恰好一个 parseAssistantText( 调用点，且在 MessageBody 内；
    //     @State 里不得有任何 RenderBlock/RenderSpan 状态（@Builder 传对象是快照，缓存即粘旧值）。
    assert.equal((DETAIL_CODE.match(/parseAssistantText\(/g) ?? []).length, 1,
      'parseAssistantText 全页只能调用一次（MessageBody 每次渲染现算，不许在别处再解析一遍）');
    const body = blockOf(DETAIL_CODE, 'MessageBody(text: string) {');
    assert.match(body, /ForEach\(\s*parseAssistantText\(text\),/,
      'MessageBody 必须在每次渲染时对当前 text 现算 parseAssistantText(text)（不缓存到 @State / 消息对象上）');
    assert.equal(/@State[^\n]*(RenderBlock|RenderSpan|parseAssistantText)/.test(DETAIL_CODE), false,
      '不得把解析结果缓存在 @State 上（每次渲染现算，见 chatRender 文件头口径）');

    // (3) 块分发齐全：七种块各有一条分支，顺序与模型判别式一一对应（缺一条即该块静默丢失）。
    //     b67 点名 retarget：模型联合新增 table，这里把 table 加入同一个循环（既有六条断言一条不减）。
    for (const kind of ['paragraph', 'heading', 'blockquote', 'unorderedList', 'orderedList', 'codeBlock', 'table']) {
      assert.match(body, new RegExp(`block\\.type === '${kind}'`),
        `MessageBody 必须有 ${kind} 分支`);
    }
    assert.match(body, /block\.level === 1[\s\S]*FONT\.title[\s\S]*LINE_HEIGHT\.title/,
      '一级标题必须用 title 字号令牌（FONT.title / LINE_HEIGHT.title，大字号token真实存在）');
    assert.match(body, /'• '/, '无序列表条目前缀必须逐字是「• 」（页面生成，不进模型）');
    assert.match(body, /\$\{itemIndex \+ 1\}\. /, '有序列表前缀必须按下标记数生成「N. 」（模型不保留原号）');
    assert.match(body, /'blockquote'[\s\S]*app\.color\.brand_soft[\s\S]*RADIUS\.sm/,
      '引用块必须有软底左条（brand_soft + RADIUS.sm 既有令牌，扁平 spans 不嵌块）');
    const codeAt = body.indexOf("block.type === 'codeBlock'");
    assert.ok(codeAt >= 0, '必须能定位 codeBlock 分支');
    assert.match(body.slice(codeAt), /fontFamily\('monospace'\)/,
      'codeBlock 必须走等宽渲染（lang 只在模型保留，页面惰性原样渲染，不假渲染公式/图）');

    // (4) 无假渲染：页面代码不得出现 katex/mermaid 字样（惰性回落是模型层的事，页面不得冒充渲染）。
    assert.equal(/katex|mermaid/i.test(DETAIL_CODE), false,
      'ChatDetail 代码不得出现 katex/mermaid（围栏块一律惰性 codeBlock 渲染，假渲染禁区）');

    // (5) Span 行内样式：粗→Bold、斜→Italic、代码→monospace、链接→brand 色；四者各钉一处。
    const spanRun = blockOf(DETAIL_CODE, 'SpanRun(text: string, bold: boolean, italic: boolean, code: boolean, url: string, forceBold: boolean) {');
    assert.match(spanRun, /Span\(text\)/, '行内样式必须用 Span(text) 子组件（SDK span.d.ts 声明形态）');
    assert.match(spanRun, /FontWeight\.Bold/, 'bold / forceBold 必须映射 FontWeight.Bold');
    assert.match(spanRun, /FontStyle\.Italic/, 'italic 必须映射 FontStyle.Italic');
    assert.match(spanRun, /fontFamily\('monospace'\)/, 'code span 必须映射等宽字体');
    assert.match(spanRun, /url\.length > 0 \? \$r\('app\.color\.brand'\)/,
      'url span 必须以 brand 色着色（Phase-1 只着色，不给点击）');

    // (6) 链接无点击（Phase-1）：全页不得出现 .onClick(（Span 支持 onClick，但本批明令不用）。
    assert.equal(/\.onClick\(/.test(DETAIL_CODE), false,
      '全页不得出现 .onClick(（链接 span Phase-1 无点按处理；Span 的 onClick 能力本批禁用）');

    // (7) 复制语义在 SpanText 上：两条正文路径此前都有的 copyOption(LocalDevice) 上移到这里保留
    //     （复制内容自 API 20 起为渲染后文本/HTML 面板，** 等原样源码不再被复制 —— 见页面注释钉死的口径）。
    const spanText = blockOf(DETAIL_CODE, 'SpanText(spans: RenderSpan[], fontSize: number, lineHeight: number, forceBold: boolean, prefix: string) {');
    assert.match(spanText, /copyOption\(CopyOptions\.LocalDevice\)/,
      'SpanText 的 Text 必须保留 copyOption(LocalDevice)（长按可复制渲染后文本）');
    assert.match(spanText, /width\('100%'\)/, 'SpanText 必须占满行宽（段落/标题/列表条目同一形态）');
  });

  test('CDA-15b 表格块（b67 Phase-2a）：原生 Row/Column 单元格，表头加粗软底，token 边框，无 HTML/Web/点击', () => {
    const body = blockOf(DETAIL_CODE, 'MessageBody(text: string) {');

    // (1) 分发与顺序：table 分支读模型的 header / rows；表头行先铺，再从 block.rows 逐行铺正文。
    assert.match(body, /block\.type === 'table'/, 'MessageBody 必须有 table 分支');
    const tableAt = body.indexOf("block.type === 'table'");
    assert.ok(tableAt >= 0, '必须能定位 table 分支');
    const tableBranch = body.slice(tableAt);
    assert.match(tableBranch, /block\.header/, 'table 分支必须读模型给的 block.header');
    assert.match(tableBranch, /block\.rows/, 'table 分支必须读模型给的 block.rows');
    assert.match(tableBranch, /Column\(\)/, '表格块必须用 Column 纵向铺行');
    assert.match(tableBranch, /RADIUS\.\w+/, '表格外框必须用 RADIUS 圆角令牌');
    assert.match(tableBranch, /this\.TableRow\(\s*block\.header,\s*true\s*\)/,
      '表头行必须先渲染（header + 表头标志 true → 加粗 + brand_soft 软底）');
    assert.match(tableBranch, /ForEach\(\s*block\.rows,/, '正文行必须逐行 ForEach block.rows');
    assert.match(tableBranch, /this\.TableRow\(\s*\w+,\s*false\s*\)/, '正文行必须以非表头标志渲染');
    assert.ok(tableBranch.indexOf('block.header') < tableBranch.indexOf('block.rows'),
      '表头行必须排在正文行之前（先 header，后 rows）');

    // (2) 行构建器（本批定义的名字）：Row + ForEach 等分单元格；表头软底。
    const tableRow = blockOf(DETAIL_CODE, 'TableRow(cells: RenderSpan[][], isHeader: boolean) {');
    assert.match(tableRow, /\bRow\(\)/, '表格行必须用 Row（Grid 禁入；见下）');
    assert.match(tableRow, /ForEach\(/, '表格行必须逐格铺排单元格');
    assert.match(tableRow, /this\.TableCell\(\s*cellSpans,\s*isHeader\s*\)/,
      '单元格委托 TableCell 构建器（行内样式只有一份）');
    assert.match(tableRow, /isHeader\s*\?\s*\$r\('app\.color\.brand_soft'\)/,
      '表头行背景必须是 brand_soft 令牌（正文行落 page_background）');

    // (3) 单元格构建器：Text + SpanRun（复用已有行内样式），等分列宽、换行、左对齐、边框、复制。
    const tableCell = blockOf(DETAIL_CODE, 'TableCell(spans: RenderSpan[], isHeader: boolean) {');
    assert.match(tableCell, /\bText\(\)/, '单元格必须是 Text 组件');
    assert.match(tableCell, /ForEach\(/, '单元格必须遍历 spans');
    assert.match(tableCell, /this\.SpanRun\(\s*span\.text,[\s\S]*?,\s*isHeader\s*\)/,
      '单元格必须复用 SpanRun，并把表头标志作为 forceBold（CDA-15 已钉 forceBold → FontWeight.Bold）');
    assert.match(tableCell, /layoutWeight\(1\)/, '每个单元格必须 layoutWeight(1) 等分列宽');
    assert.match(tableCell, /\(CopyOptions\.LocalDevice\)/, '单元格必须 copyOption(LocalDevice) 复制该格渲染文本');
    assert.equal(/maxLines\(1\)|TextOverflow\.Ellipsis/.test(tableCell), false,
      '单元格必须换行，禁止单行省略截断');
    assert.match(tableCell, /textAlign\(TextAlign\.Start\)/, '单元格一律左对齐');
    assert.equal(/textAlign\(TextAlign\.(Center|End)\)/.test(tableCell), false,
      '单元格不得居中/右对齐');
    assert.match(tableCell, /app\.color\.grid_line/, '单元格边框必须用 grid_line 令牌');
    for (const token of ['SPACING.', 'FONT.', 'LINE_HEIGHT.']) {
      assert.match(tableCell, new RegExp(token.replace('.', '\\.')),
        `表格单元格必须使用 ${token} 令牌（不写裸数值）`);
    }
    const tablePath = tableBranch + tableRow + tableCell;
    assert.equal(/#[0-9a-fA-F]{3,8}/.test(tablePath), false,
      '表格路径不得硬编码十六进制颜色（必须走 $r 令牌）');
    assert.equal(/\.fontSize\(\s*\d/.test(tableCell), false, '表格单元格不得写裸数字字号（必须用 FONT 令牌）');
    assert.equal(/\.lineHeight\(\s*\d/.test(tableCell), false, '表格单元格不得写裸数字行高（必须用 LINE_HEIGHT 令牌）');

    // (4) 原生路径禁令：表格路径（全页同此纪律）不得有 Grid/Web/RichText/ImageSpan，
    //     也不得拼 HTML（innerHTML/createElement/document.*）——单元格内容只进 Text/Span。
    for (const forbidden of ['Grid', 'Web', 'RichText', 'ImageSpan']) {
      assert.equal(new RegExp(`\\b${forbidden}\\b`).test(DETAIL_CODE), false,
        `ChatDetail 不得出现 ${forbidden}（表格必须是原生 Text/Span；数学/图渲染不在本批）`);
    }
    assert.equal(/innerHTML|createElement|document\./.test(DETAIL_CODE), false,
      'ChatDetail 不得拼 HTML（无 innerHTML/createElement/document.*；原生 Text/Span 不需要转义引擎）');

    // (5) Phase-1 纪律在表格批次保持不变（不重复实现、不缓存、不点按、不假渲染）。
    assert.equal((DETAIL_CODE.match(/parseAssistantText\(/g) ?? []).length, 1,
      'parseAssistantText 全页仍只能有一个调用点（表格不另解析）');
    assert.equal(/@State[^\n]*(RenderBlock|RenderSpan|parseAssistantText)/.test(DETAIL_CODE), false,
      '仍不得把 RenderBlock/RenderSpan/解析结果缓存在 @State 上');
    assert.equal(/\.onClick\(/.test(DETAIL_CODE), false,
      '全页仍不得出现 .onClick(（表格单元格也不挂点击）');
    assert.equal(/katex|mermaid/i.test(DETAIL_CODE), false,
      'ChatDetail 仍不得出现 katex/mermaid（表格批次不引入假公式/假图）');
  });

  test('CDA-16 回执与 pending：ackIndex 普通字段同趟刷新，唯一 countUndelivered 调用点只在成功路径重算，小字只挂本地气泡', () => {
    // (1) 导入与字段形态：ackIndex 是**非 @State** 普通字段（全站无 @State Map 先例；
    //     它只在与 messages/localTexts 同一趟成功更新里被赋值，渲染读它发生在同一更新周期）。
    assert.match(DETAIL, /import \{ countUndelivered, isDelivered \} from '\.\.\/model\/chatAck';/,
      'countUndelivered / isDelivered 必须从纯模型 chatAck 导入');
    assert.match(DETAIL, /import type \{ AckIndexBuild, ChatAck \} from '\.\.\/model\/chatAck';/,
      'AckIndexBuild / ChatAck 类型必须从纯模型导入');
    assert.match(DETAIL, /private ackIndex: Map<string, ChatAck> = new Map<string, ChatAck>\(\);/,
      'ackIndex 必须是普通字段（非 @State Map）：只在成功趟内与 @State 同周期刷新并被渲染读取');
    assert.equal(/@State ackIndex/.test(DETAIL_CODE), false,
      'ackIndex 不得声明为 @State（Map 入 @State 无先例且会引入第二条刷新路径）');

    // (2) 唯一重算调用点：countUndelivered( 全页恰好一次，且只在 refreshPendingCount 内；
    //     喂给 pendingCount 的必须是这个返回值（pendingFactLine 的入参不变，仍是 pendingCount）。
    assert.equal((DETAIL_CODE.match(/countUndelivered\(/g) ?? []).length, 1,
      'countUndelivered( 全页只能调用一次（唯一重算点，不得在 load/refresh 里各写一份）');
    const recount = blockOf(DETAIL_CODE, 'private refreshPendingCount(): void {');
    assert.match(recount, /chatStore\.readAcks\(this\.chatId\)/, '重算前必须先刷新回执索引（同一趟读盘）');
    assert.match(recount, /this\.ackIndex = built\.index;/, '重算必须先把新索引落到 ackIndex 字段');
    assert.match(recount, /this\.pendingCount = countUndelivered\(this\.localTexts, this\.ackIndex, this\.messages\);/,
      'pendingCount 必须逐字来自 countUndelivered(localTexts, ackIndex, messages)（先退场后扣回执，纯函数内部定）');
    assert.match(recount, /catch \{\s*\}/,
      'readAcks 抛错时 catch 必须为空（保持 prior pendingCount + prior ackIndex，绝不写新计数）');
    assert.equal(DETAIL.includes('sent-from-this-device prompts neither transcribed nor acked'), true,
      'pending 口径必须以注释逐字钉死：sent-from-this-device prompts neither transcribed nor acked');

    // (3) load() 成功路径：对账之后恰好重算一次（失败 / 声明在途路径不重算——它们
    //     都在对账行之前 return，位置钉即结构钉）。
    const loadBlock = blockOf(DETAIL_CODE, 'private async load(): Promise<void> {');
    assert.equal((loadBlock.match(/this\.refreshPendingCount\(\);/g) ?? []).length, 1,
      'load() 内必须恰好重算一次（成功路径）');
    assert.ok(loadBlock.indexOf('this.refreshPendingCount();') > loadBlock.indexOf('this.localTexts = reconcileLocalTexts'),
      'load() 的重算必须排在对账之后（先退场本地条目，再按回执扣减计数）');

    // (4) refreshTranscript() 成功路径：替换闸内、对账之后恰好重算一次；闸外一次都不许有
    //     （失败 / 0 条被挡的刷新保持 prior count，见 CDA-12 的闸外缺席钉）。
    const refresh = blockOf(DETAIL_CODE, 'private async refreshTranscript(): Promise<void> {');
    const guard = blockOf(refresh, 'if (incomingCount > 0 || this.messages.length === 0) {');
    assert.equal((guard.match(/this\.refreshPendingCount\(\);/g) ?? []).length, 1,
      '替换闸内必须恰好重算一次');
    assert.ok(guard.indexOf('this.refreshPendingCount();') > guard.indexOf('this.localTexts = reconcileLocalTexts'),
      '闸内重算必须排在对账之后（顺序：落转录 → 对账 → 重算）');
    assert.equal((refresh.match(/this\.refreshPendingCount\(\);/g) ?? []).length, 1,
      'refreshTranscript() 内重算只能落在闸内这一次（失败路径不许另开重算）');

    // (5) sendNow 成功后仍走同一重算点（新本地条目进列表后立即按回执口径计数）。
    const sendNow = blockOf(DETAIL_CODE, 'private async sendNow(): Promise<void> {');
    assert.match(sendNow, /this\.refreshPendingCount\(\);/,
      'sendNow() 写成功后必须经同一重算点更新条数（不另写一份计数逻辑）');

    // (6) 小字渲染点：只在 MessageRow 的 user 分支、参数 deliveredTag 非空时出现；
    //     转录行调用必须传空串（转录气泡绝不带小字——已进转录本身即事实）。
    const userBranch = between(DETAIL_CODE, "if (role === 'user') {", "} else if (role === 'tool') {");
    assert.match(userBranch, /if \(deliveredTag\.length > 0\) \{[\s\S]*Text\(deliveredTag\)/,
      'user 分支必须只在 deliveredTag 非空时渲染小字 Text(deliveredTag)');
    assert.match(DETAIL_CODE, /this\.MessageRow\(item\.role, item\.text, ''\)/,
      '转录行必须传空小字参数（已进转录的气泡不带已送达小字）');

    // (7) store 侧：readAcks 走与 readDeclarations 同一条只读文件列举路径，独立于 loadChat；
    //     目录缺失即空索引，文件名先过 tp- 白名单，正文交 buildAckIndex 计 skipped。
    assert.match(STORE, /import \{ CHAT_ACKS_DIR, buildAckIndex \} from '\.\.\/model\/chatAck';/,
      'chatStore 必须从纯模型引入回执目录名与索引构造（不自写第二份解析）');
    const readAcks = between(STORE, 'readAcks(sessionId: string): AckIndexBuild {', 'hasDeclaration(id: string)');
    assert.match(readAcks, /fs\.listFileSync\(dir\)/, 'readAcks 必须列举 chat-acks/<sessionId>/ 目录（与 readDeclarations 同一读法）');
    assert.match(readAcks, /isPromptId\(stem\)/, '文件名 stem 必须先过 tp- 白名单才读正文');
    assert.match(readAcks, /return buildAckIndex\(texts\);/,
      'readAcks 必须把正文整批喂给 buildAckIndex 并原样返回 {index, skipped}');
    assert.equal(/loadChat/.test(readAcks), false,
      'readAcks 不得依赖 loadChat（转录缺失时回执仍须可读）');
  });
});
