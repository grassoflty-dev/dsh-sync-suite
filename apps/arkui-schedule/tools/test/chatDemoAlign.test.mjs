// b47「会话页对齐 chat demo」的契约守卫（b48C 已按用户的纠正改口径）。
//
// 参考物：`deepseek-ai/chat-demo`（MIT）的会话页 —— 页头标题、消息流（user 右侧气泡 /
// assistant 左侧整行）、底部输入区。平板今天**没有**把消息送进会话的通道，所以底部那一块
// **按「有没有归一化后的远程目标」二选一**（b48C 口径：云端与 dots 都能和远程 DSH 对话；
// 两者的差别只是 dots 作为 agent 多一份按目标实例的远程控制工具授权——那是授权表里的权限，
// 不是页面按种类分的支）：有目标 → 「在电脑上继续」；没有目标 → 一句事实。
// 参考清单与差距表：`docs/CHAT-DEMO-INTEGRATION.md` §9；发送通道设计：`docs/CHAT-SEND-PATH.md`。
//
// 两类断言：
// 1. 纯模型（`model/chatConversation.ts` + `model/remoteCapability.ts`）——走 tsc 产出的 `.build`，直接跑；
// 2. 页面源码（`pages/ChatDetail.ets`）——ArkTS 在 Node 里跑不起来，但「能力判据从哪里来」
//    「哪一块归谁」「有没有长出输入框 / 假流式」都是纯文本可判定的事实。
//
// 前置：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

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
  kindLabelOf,
  KIND_LABEL_CLOUD,
  KIND_LABEL_DOTS,
  READ_ONLY_SLOT_NOTE,
  READ_ONLY_TAG,
  subtitleOf
} = conversation;

/** 远程能力闸（b48C）：`converse` 只看目标，`dotsTool` 只看按实例授权。 */
const { CONTROL_TOOL, remoteGateStateOf } = await import('../.build/model/remoteCapability.js');

/** 声明行的种类映射（与 `mergeDeclaredRows` 同一条规则）——store 的查询只是它的转发。 */
const { declaredPresetOf } = await import('../.build/model/chatList.js');

const DETAIL = readFileSync(
  new URL('../../entry/src/main/ets/pages/ChatDetail.ets', import.meta.url),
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

/** 截取两个锚点之间的源码（左闭右开）；锚点必须存在，否则断言失败而不是静默返回空串。 */
function between(source, startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  assert.ok(start >= 0, `找不到起点锚：${startAnchor}`);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  assert.ok(end > start, `找不到终点锚：${endAnchor}`);
  return source.slice(start, end);
}

describe('A. 纯模型：种类标签 / 副标题 / 底部那句话 + 远程能力闸的对等判据', () => {
  test('CDA-01 种类标签与列表页顶部分段逐字同词；未知值不升级成 dots', () => {
    assert.equal(KIND_LABEL_CLOUD, '云端对话', '云端标签必须与列表分段的词逐字相同');
    assert.equal(KIND_LABEL_DOTS, 'dots 对话', 'dots 标签必须与列表分段的词逐字相同');
    assert.equal(kindLabelOf('cloud'), KIND_LABEL_CLOUD);
    assert.equal(kindLabelOf('dots'), KIND_LABEL_DOTS);
    // 运行期不会有第三个值；真出现了也只能落到云端（保守侧），绝不冒充 dots。
    assert.equal(kindLabelOf('other'), KIND_LABEL_CLOUD, '未知种类必须回落云端，不能升级成 dots');
  });

  test('CDA-02 页头副标题：`<种类> · 只读[ · <时间>]`，缺时间不留悬空分隔符', () => {
    assert.equal(READ_ONLY_TAG, '只读');
    assert.equal(subtitleOf('cloud', '2026-12-05 17:52'), '云端对话 · 只读 · 2026-12-05 17:52');
    assert.equal(subtitleOf('dots', '2026-12-05 17:52'), 'dots 对话 · 只读 · 2026-12-05 17:52');
    assert.equal(subtitleOf('cloud', ''), '云端对话 · 只读', '没有时间时不能留下「· 」');
    assert.equal(subtitleOf('dots', ''), 'dots 对话 · 只读');
    assert.equal(subtitleOf('cloud', '   '), '云端对话 · 只读', '纯空白时间按缺失处理');
    // 不许把缺时间写成「时间未知」之类的新名词（页头不是诊断面）。
    assert.equal(subtitleOf('cloud', '').includes('未知'), false);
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
    assert.deepEqual(
      Object.keys(conversation).sort(),
      ['KIND_LABEL_CLOUD', 'KIND_LABEL_DOTS', 'READ_ONLY_SLOT_NOTE', 'READ_ONLY_TAG', 'kindLabelOf', 'subtitleOf'],
      'chatConversation 只能有展示口径（标签 / 副标题 / 那一句事实），不得再长能力判据'
    );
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
    assert.match(
      DETAIL,
      /import \{ READ_ONLY_SLOT_NOTE, subtitleOf \} from '\.\.\/model\/chatConversation';/,
      '页面必须引用纯模型的句子，不得在页面里另写一份'
    );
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

  test('CDA-06 底部只在「有记录可谈」时渲染：有目标 → 两种会话都给远程出口；没有目标 → 两种会话只给一句事实', () => {
    const bottom = between(
      DETAIL,
      'if (this.kindResolved && !this.declaredPending && this.messages.length > 0) {',
      '.constraintSize({ maxWidth: CONTENT_MAX_WIDTH })'
    );
    // 合并评审 P2-2：声明未同步态与「没有可读消息」态里不渲染这一块（否则「这里显示已经同步过来的记录」是假的）。
    assert.match(bottom, /this\.messages\.length > 0/, '只有真的有消息时才渲染底部');
    assert.match(bottom, /!this\.declaredPending/, '声明的未同步态不得渲染底部');
    // b48C：判据是远程能力闸的 `converse`（与种类无关），底部不得再对种类分支。
    assert.match(
      bottom,
      /if \(this\.remoteGate\(\)\.converse\.visible\) \{/,
      '出口可见性必须走远程能力闸的 converse（有目标就给，两种会话一样）'
    );
    assert.equal(
      /this\.sessionKind/.test(bottom),
      false,
      '底部不得再按会话种类分支（b47 的 dots-only 口径已被推翻）'
    );
    assert.match(bottom, /this\.ContinueOnPc\(\)/, '有远程目标时渲染远程出口（云端与 dots 相同）');
    assert.match(bottom, /this\.ReadOnlySlotNote\(\)/, '没有远程目标时渲染一句事实');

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

    const note = between(DETAIL, 'ReadOnlySlotNote() {', 'build() {');
    assert.match(note, /Text\(READ_ONLY_SLOT_NOTE\)/, '说明句必须逐字取模型常量');
    for (const forbidden of ['TextInput', 'TextArea', 'ActionButton', '发送', '提示输入']) {
      assert.equal(note.includes(forbidden), false, `云端的底部说明不得出现「${forbidden}」`);
    }
  });

  test('CDA-07 既有只读纪律仍然成立：整页代码里没有输入框，也没有发送入口', () => {
    assert.equal(/\bTextInput\b/.test(DETAIL_CODE), false, 'ChatDetail 不得出现输入框');
    assert.equal(/\bTextArea\b/.test(DETAIL_CODE), false, 'ChatDetail 不得出现文本域');
    assert.equal(/发送/.test(DETAIL_CODE), false, 'ChatDetail 不得出现发送入口');
    // 既有出口的文案逐字保留（这一批没有改它的措辞，只改了它对谁出现）。
    assert.match(DETAIL, /label: '在电脑上继续'/, '出口按钮文案不变');
    assert.match(DETAIL, /disabledReason: '先在设置里填写电脑上的 DSH 地址'/, '禁用原因不变');
    assert.match(
      DETAIL,
      /Text\('在电脑上继续：打开远程控制页，用你自己的 DSH 继续这条会话；本页只读，写入仍是电脑端的事。'\)/,
      '出口说明逐字不变'
    );
  });
});

describe('C. 消息流与打开位置：对齐 demo 的形状，不伪造流式', () => {
  test('CDA-08 user 是右侧气泡、assistant 是左侧整行、工具行仍是灰字等宽', () => {
    const userBranch = between(DETAIL, "if (role === 'user') {", "} else if (role === 'tool') {");
    assert.match(userBranch, /justifyContent\(FlexAlign\.End\)/, 'user 消息必须靠右');
    assert.match(userBranch, /brand_soft/, 'user 消息要有气泡底色');
    assert.match(userBranch, /borderRadius\(RADIUS\.md\)/, '气泡要有圆角');
    assert.match(userBranch, /USER_BUBBLE_MAX_WIDTH/, '气泡宽度要有上限（不能拉成整行）');
    assert.match(userBranch, /copyOption\(CopyOptions\.LocalDevice\)/, '气泡里的文字仍可复制');
    assert.equal(userBranch.includes('roleLabel'), false, 'user 侧不再重复角色小字（位置就是「我」）');

    const assistantBranch = DETAIL.slice(DETAIL.indexOf("} else {\n      Column({ space: SPACING.xs }) {"));
    assert.match(assistantBranch, /this\.roleLabel\(role\)/, 'assistant / system / other 保留角色小字');
    assert.equal(assistantBranch.includes('brand_soft'), false, 'assistant 不上气泡：长回答整行铺满');
    assert.match(assistantBranch, /copyOption\(CopyOptions\.LocalDevice\)/);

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
