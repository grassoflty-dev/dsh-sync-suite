// b47「会话页对齐 chat demo」的契约守卫。
//
// 参考物：`deepseek-ai/chat-demo`（MIT）的会话页 —— 页头标题、消息流（user 右侧气泡 /
// assistant 左侧整行）、底部输入区。平板今天**没有**把消息送进会话的通道，所以底部那一块
// 按种类二选一：dots 会话给「在电脑上继续」（远程控制入口，dots 独有），云端会话只给一句事实。
// 参考清单与差距表：`docs/CHAT-DEMO-INTEGRATION.md` §9；发送通道设计：`docs/CHAT-SEND-PATH.md`。
//
// 两类断言：
// 1. 纯模型（`model/chatConversation.ts`）——走 tsc 产出的 `.build`，直接跑；
// 2. 页面源码（`pages/ChatDetail.ets`）——ArkTS 在 Node 里跑不起来，但「种类从哪里读」
//    「哪一块归 dots」「有没有长出输入框 / 假流式」都是纯文本可判定的事实。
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

const {
  kindLabelOf,
  KIND_LABEL_CLOUD,
  KIND_LABEL_DOTS,
  READ_ONLY_SLOT_NOTE,
  READ_ONLY_TAG,
  remoteEntryVisible,
  subtitleOf
} = await import('../.build/model/chatConversation.js');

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

describe('A. 纯模型 model/chatConversation：种类标签 / 副标题 / 入口可见性 / 底部那句话', () => {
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

  test('CDA-03 远程控制入口只属于 dots 会话', () => {
    assert.equal(remoteEntryVisible('dots'), true, 'dots 是超集：远程入口必须在');
    assert.equal(remoteEntryVisible('cloud'), false, '云端会话不得出现远程控制入口');
    // 这个判据只看种类，不读任何授权表 / 地址 / 标题：签名只收一个 kind。
    assert.equal(remoteEntryVisible.length, 1, '入口可见性只允许由种类决定（不要偷偷加第二个参数）');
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

describe('B. pages/ChatDetail.ets：种类从投影读、dots 独有入口、云端只给一句事实', () => {
  test('CDA-05 种类只从 store 的公开事实读：载荷用 loadChat 的 preset，声明用声明读取；读不到留在云端', () => {
    assert.match(
      DETAIL,
      /import \{ READ_ONLY_SLOT_NOTE, remoteEntryVisible, subtitleOf \} from '\.\.\/model\/chatConversation';/,
      '页面必须引用纯模型的句子与判据，不得在页面里另写一份'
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

    // 重试要重新判定种类（合并评审 P3-10）：否则上一轮解析成 dots 的页面在失败后仍显示 dots 独有入口。
    const load = between(DETAIL, 'private async load(): Promise<void> {', 'private refreshSubtitle');
    assert.match(load, /this\.kindResolved = false;/, '每次 load 都要把「种类已读出」重置');
    assert.match(load, /this\.sessionKind = 'cloud';/, '重置后的默认种类必须是云端');
  });

  test('CDA-06 底部只在「有记录可谈」时渲染：dots 给远程入口，云端只给一句事实；声明/空态都不渲染', () => {
    const bottom = between(
      DETAIL,
      'if (this.kindResolved && !this.declaredPending && this.messages.length > 0) {',
      '.constraintSize({ maxWidth: CONTENT_MAX_WIDTH })'
    );
    // 合并评审 P2-2：声明未同步态与「没有可读消息」态里不渲染这一块（否则「这里显示已经同步过来的记录」是假的）。
    assert.match(bottom, /this\.messages\.length > 0/, '只有真的有消息时才渲染底部');
    assert.match(bottom, /!this\.declaredPending/, '声明的未同步态不得渲染底部');
    assert.match(bottom, /if \(remoteEntryVisible\(this\.sessionKind\)\)/, '入口可见性必须走模型的判据');
    assert.match(bottom, /this\.ContinueOnPc\(\)/, 'dots 会话保留远程入口');
    assert.match(bottom, /this\.ReadOnlySlotNote\(\)/, '云端会话渲染一句事实');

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
