// b40 / mod-chat-declaration — **平板 UI 侧**的静态守卫（说明在前，读数在后）。
//
// 背景（为什么这批要一条新守卫）：b35 的「新建」走 `chat-requests/**` 请求 + 回执，平板的 UI 因此有
// 三块 b40 删掉的东西：`ChatPendingList`（「待建会话」列表）、逐行「取消」、以及一堆「等电脑处理 /
// 电脑若已开始处理」的措辞。那条路径的守卫（`chatRequest.test.mjs` / `chatAckFromObjects.test.mjs`）
// 随主体一起删除，所以**这一批必须自己钉住新落点**，否则删掉的东西会静默回潮、而新东西无人看管。
//
// 本文件钉七件事：
//  1. 弹层不再渲染「待建」块，也不再 import 任何请求 / 回执模块（CDU-01）；
//  2. 弹层有了种类选择，**词与 `pages/Chats.ets` 顶部分段逐字相同**，默认 = 打开它的分段（CDU-02/03）；
//  3. 每个面**恰好一个**新建入口（两段都渲染，但只一个按钮），入口只经 `chatDeclarationStore.declare`（CDU-04/05）；
//  4. 声明行的现状句由模型的 `DECLARED_DETAIL` 经 `model/chatList.mergeDeclaredRows` 合并成行内 `detail`，
//     页面渲染它、**不重写**那句（CDU-06）；
//  5. `pages/ChatDetail.ets` 对「已声明、内容还没到」的行渲染诚实的未同步空态：不是错误、不说会话不存在，
//     并且**没有输入框 / 发送入口**（没有 transcript，也没有任何一端在听）（CDU-07/08）；
//  6. `tab-` 形状**不是**「内容待同步」的证据（评审 F-P3-2）：载荷读失败时还要向 store 复核声明真的可读，
//     声明不在就落回原有的「会话文件不完整」错误态（CDU-09）；
//  7. 四份 UI 文件的可执行代码里不再残留同意 / 请求 / 回执类措辞（CDU-10），种类换算只有一个出口（CDU-11）。
//
// 只读源码，不跑 ArkUI：ArkTS 编译是设计者的活（`build-harmony.ps1`），本文件只保证「文案与结构不会漂」。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ETS_ROOT, matchBrace, readEts, stripComments } from './helpers/etsSource.mjs';

/** 四份 UI 文件（本批的全部界面改动面）。 */
const SHEET_REL = 'main/ets/components/ChatCreateSheet.ets';
const CHATS_REL = 'main/ets/pages/Chats.ets';
const PANE_REL = 'main/ets/pages/panes/CloudChatPane.ets';
const DETAIL_REL = 'main/ets/pages/ChatDetail.ets';
const MODEL_REL = 'main/ets/model/chatDeclaration.ts';

const SHEET_RAW = readEts(SHEET_REL);
const CHATS_RAW = readEts(CHATS_REL);
const PANE_RAW = readEts(PANE_REL);
const DETAIL_RAW = readEts(DETAIL_REL);
const MODEL_RAW = readEts(MODEL_REL);

const SHEET = stripComments(SHEET_RAW);
const CHATS = stripComments(CHATS_RAW);
const PANE = stripComments(PANE_RAW);
const DETAIL = stripComments(DETAIL_RAW);

/** b39 那一句（唯一来源是 `model/chatDeclaration.DECLARED_DETAIL`，任何页面都不许再写一遍）。 */
const DECLARED_SENTENCE = '已写进共享仓库；电脑下次同步会建好这个会话';

/** 逐字取 `const NAME: string = '…';`（跨行写法不参与：本批常量都是单行）。 */
function stringConst(source, name) {
  const matched = new RegExp(`const\\s+${name}\\s*:\\s*string\\s*=\\s*'([^'\\n]*)'\\s*;`).exec(source);
  assert.ok(matched, `找不到字符串常量 ${name} 的逐字定义`);
  return matched[1];
}

/** 一个方法 / @Builder 的整段（按括号配对；`aboutToAppear(): void {`、`private async x(): Promise<T> {` 都能认）。 */
function builderRegion(source, name) {
  const header = new RegExp(
    `\\n  (?:private |public |protected |static |async )*${name}\\s*\\([^)]*\\)[^{\\n]*\\{`
  ).exec(source);
  assert.ok(header, `找不到 ${name}() 的渲染区间`);
  const braceAt = header.index + header[0].length - 1;
  const [start, end] = matchBrace(source, braceAt);
  return source.slice(start, end);
}

describe('b40 平板 UI：声明的落点（弹层 / 列表 / 详情）', () => {
  test('CDU-01 弹层不再渲染「待建」块，也不再 import 请求 / 回执模块', () => {
    assert.equal(/struct\s+ChatPendingList/.test(SHEET_RAW), false,
      'ChatPendingList 组件必须整个删除（声明行已经在会话列表里）');
    assert.equal(SHEET.includes('ChatPendingList'), false, '弹层不得再引用 ChatPendingList');
    assert.equal(/chatRequestStore|chatRequest\b|chatAckRead/.test(SHEET), false,
      '弹层不得再 import / 调用请求或回执模块（那条路径已删）');
    assert.equal(/待建会话|待创建/.test(SHEET), false, '弹层可执行代码里不得残留「待建会话 / 待创建」');
    // 逐行撤回一起消失：声明是写者自己的追加，界面不给「撤回」的错觉。
    assert.equal(/cancelOne|chatRequestStore\.cancel|取消成功/.test(SHEET), false,
      '弹层不得有逐行撤回（b35 的 cancelOne / 取消成功已随请求路径删除）');
    // 仍保留的只有「取消弹层」这一个动作。
    assert.equal((SHEET.match(/label: '取消'/g) ?? []).length, 1, '弹层只剩一个「取消」（关弹层，不碰数据）');
  });

  test('CDU-02 种类选择的词与 pages/Chats.ets 顶部分段逐字相同（不新造名词）', () => {
    const cloudLabel = stringConst(SHEET, 'SEGMENT_CLOUD_LABEL');
    const dotsLabel = stringConst(SHEET, 'SEGMENT_DOTS_LABEL');
    assert.equal(cloudLabel, '纯云端对话', '纯云端对话的选项文案必须逐字复用分段词');
    assert.equal(dotsLabel, 'dots 对话', 'dots 的选项文案必须逐字复用分段词');
    // 两个选项真的被渲染（常量给值、界面没读 = 死文案）。
    assert.equal((SHEET.match(/label: SEGMENT_CLOUD_LABEL/g) ?? []).length, 1, '必须渲染纯云端对话选项');
    assert.equal((SHEET.match(/label: SEGMENT_DOTS_LABEL/g) ?? []).length, 1, '必须渲染 dots 选项');
    // 选中态沿用分段同一套档位（选中 secondary / 未选中 ghost），不是新视觉语言。
    assert.match(SHEET, /variant: this\.segment === SEGMENT_CLOUD \? 'secondary' : 'ghost'/, '选中态与分段同款');
    assert.match(SHEET, /variant: this\.segment === SEGMENT_DOTS \? 'secondary' : 'ghost'/, '选中态与分段同款');
    // 与 pages/Chats.ets 的分段标签逐字对齐（两处漂移 = 同一件事两种叫法）。
    const segmentRegion = builderRegion(CHATS, 'KindSegment');
    const segmentLabels = [...segmentRegion.matchAll(/label: '([^']+)'/g)].map((matched) => matched[1]);
    assert.deepEqual(segmentLabels, [cloudLabel, dotsLabel],
      `Chats.ets 顶部分段标签必须与弹层选项逐字相同，实测 ${JSON.stringify(segmentLabels)}`);
  });

  test('CDU-03 默认种类 = 打开弹层时的分段，且状态用 string（联合类型不进 @State / @Prop）', () => {
    assert.match(SHEET, /@Prop initialSegment: string = SEGMENT_CLOUD;/, '打开分段作为 @Prop 传入，默认纯云端');
    assert.match(SHEET, /@State segment: string = SEGMENT_CLOUD;/, '选中分段是本地 @State（string，不是联合类型）');
    // ArkTS 侧的保守写法：@State / @Prop 一律 string，种类只在提交那一刻经一个方法换算。
    assert.equal(/@(?:State|Prop)\s+segment\s*:\s*(?:DeclarationKind|ChatKind)/.test(SHEET_RAW), false,
      '@State 不得声明成字符串联合类型（ArkTS 状态类型保持 string，换算集中在一处）');
    // @State 不会自动跟随 @Prop：必须在 aboutToAppear 显式取一次。
    const about = builderRegion(SHEET, 'aboutToAppear');
    assert.match(about,
      /this\.segment = this\.initialSegment === SEGMENT_DOTS \? SEGMENT_DOTS : SEGMENT_CLOUD;/,
      'aboutToAppear 必须把 @Prop 的打开分段同步到本地 @State');
    // 两个装配点各自给出真实的「打开分段」。
    assert.match(CHATS, /initialSegment: this\.kind,/, 'Chats 页必须把当前分段作为默认种类');
    assert.match(PANE, /initialSegment: PANE_SEGMENT,/, '云端面板必须把本面板的分段（纯云端）作为默认种类');
    assert.match(PANE, /const PANE_SEGMENT: string = 'cloud';/, '面板的默认分段有唯一常量');
  });

  test('CDU-04 每个面恰好一个新建入口，两段都渲染（不再有「只在云端段」的分支）', () => {
    for (const [label, code] of [['pages/Chats.ets', CHATS], ['CloudChatPane.ets', PANE]]) {
      assert.equal((code.match(/label: '新建云端对话'/g) ?? []).length, 1,
        `${label} 必须恰好一个新建入口（kind 在弹层里选，不是每段一个按钮）`);
      assert.equal(/ChatPendingList/.test(code), false, `${label} 不得再装配 ChatPendingList`);
    }
    // b35 的「只有云端段才有新建按钮」随 kind 选择一起作废：那段条件不在渲染树里了。
    assert.equal(/if \(this\.kind === 'cloud'\) \{/.test(CHATS), false,
      'Chats.ets 不得再用「只在云端段」的 if 包住新建入口');
    // 也不许在 dots 段另造第二个入口（弹层里的选择就是 dots 的入口）。
    assert.equal(/新建 dots|新建dots/.test(CHATS + PANE), false, '不得新造第二个新建按钮');
  });

  test('CDU-05 两个视图都只经 chatDeclarationStore.declare(title, kind)，且没有 tick / 请求残留', () => {
    for (const [label, code, spec] of [
      ['pages/Chats.ets', CHATS, "'../services/chatDeclarationStore'"],
      ['CloudChatPane.ets', PANE, "'../../services/chatDeclarationStore'"]
    ]) {
      assert.equal((code.match(/chatDeclarationStore\.declare\(title, kind\)/g) ?? []).length, 1,
        `${label} 必须恰好一次 declare(title, kind)`);
      assert.ok(code.includes(`from ${spec}`), `${label} 必须 import services/chatDeclarationStore`);
      assert.equal(/chatRequestStore|chatRequest\b|chatAckRead/.test(code), false,
        `${label} 不得残留请求 / 回执模块的 import`);
      assert.equal(/createTick/.test(code), false, `${label} 的「待建」重读 tick 必须删除`);
      assert.equal(/deviceId\.length > 0|DEVICE_HINT/.test(code), false,
        `${label} 的新建不得再以设备标识为前置（声明不带 deviceId）`);
      assert.equal(/this\.createReason = outcome\.reason;/.test(code), true,
        `${label} 的失败原因必须来自 store 的 typed reason`);
    }
  });

  test('CDU-06 声明行的现状句只在模型里：页面渲染行内 detail，不重写那句', () => {
    assert.equal(stringConst(MODEL_RAW, 'DECLARED_DETAIL'), DECLARED_SENTENCE,
      'model/chatDeclaration.DECLARED_DETAIL 必须逐字等于 b39 那一句');
    for (const [label, code] of [['pages/Chats.ets', CHATS], ['CloudChatPane.ets', PANE]]) {
      assert.match(code, /private summaryOf\(item: ChatIndexEntry\): string/, `${label} 必须有一个行摘要出口`);
      assert.match(code, /item\.declared === true/, `${label} 必须只在声明行上换现状句`);
      assert.match(code, /item\.detail === undefined \? '' : item\.detail/, `${label} 必须读模型给的 detail 字段`);
      assert.match(code, /return chatSummaryLine\(item\);/, `${label} 的导出条目仍走时间 + 条数`);
      assert.match(code, /this\.summaryOf\(item\)/, `${label} 的列表必须渲染普通行摘要出口`);
    }
    // 那句只存在一份：四份 UI 文件里都不许再写一遍。
    for (const [label, code] of [['ChatCreateSheet.ets', SHEET], ['pages/Chats.ets', CHATS],
      ['CloudChatPane.ets', PANE], ['ChatDetail.ets', DETAIL]]) {
      assert.equal(code.includes('已写进共享仓库'), false,
        `${label} 不得重写声明现状句（应 import DECLARED_DETAIL）`);
    }
    // 成功 toast 也读同一份常量（两页各一次），不是各自拼的句子。
    for (const [label, code] of [['pages/Chats.ets', CHATS], ['CloudChatPane.ets', PANE]]) {
      assert.match(code, /promptAction\.showToast\(\{ message: DECLARED_DETAIL \}\)/, `${label} 的 toast 读同一常量`);
      assert.ok(code.includes("from '../model/chatDeclaration'") || code.includes("from '../../model/chatDeclaration'"),
        `${label} 必须 import 模型的 DECLARED_DETAIL`);
    }
  });

  test('CDU-07 声明行详情：诚实的「内容还没同步过来」，不报错、不说会话不存在', () => {
    assert.match(DETAIL, /const DECLARED_TITLE: string = '这个会话的内容还没同步过来';/,
      '声明行详情标题必须只陈述「内容还没同步过来」');
    assert.equal(DETAIL.includes(DECLARED_SENTENCE), false, '正文不许抄那一句，只许引用常量');
    assert.match(DETAIL, /detail: DECLARED_DETAIL/, '正文必须逐字取模型的 DECLARED_DETAIL');
    assert.match(DETAIL, /@State declaredPending: boolean = false;/, '声明未到 = 独立状态，不是错误态');
    // 评审 F-P3-2：**id 形状不是证据**。判据=「声明文件真的可读」+ 命名空间，且复核只走 store 的公开读。
    assert.match(DETAIL, /private async declaresThisId\(id: string\): Promise<boolean>/,
      '必须有一个「声明是否真的还在」的复核出口');
    const declares = builderRegion(DETAIL, 'declaresThisId');
    assert.match(declares, /if \(!isChatSessionId\(id\)\) \{\s*return false;/, '命名空间先挡一层（非 tab- 直接否）');
    assert.match(declares, /await chatStore\.listChats\(\)/,
      '复核必须走 store 的公开列表读（声明在 `chat-declarations/` 的解析只有 store 一份）');
    assert.match(declares, /if \(!result\.ok\) \{\s*return false;/, '列表读失败不算「有声明」（fail-closed）');
    assert.match(declares, /entry\.id === id && entry\.declared === true/,
      '只有合并出来的 declared 行才算「声明还在」');
    assert.equal((DETAIL.match(/await this\.declaresThisId\(this\.chatId\)/g) ?? []).length, 2,
      '读失败与兜底异常两条路都必须先复核声明（两处）');
    assert.equal(
      (DETAIL.match(/await this\.declaresThisId\(this\.chatId\);[\s\S]{0,400}?if \(pendingDeclaration\) \{[\s\S]{0,160}?this\.declaredPending = true;/g) ?? []).length,
      2, 'declaredPending 只能由复核结果置位（不能凭 id 形状）');
    assert.equal(/if \(isChatSessionId\(this\.chatId\)\)/.test(DETAIL), false,
      '旧「只凭 id 形状就声称待同步」的分流必须绝迹（F-P3-2）');
    assert.equal(/tab-\[0-9a-f\]/.test(DETAIL), false, '页面不得自己复制 tab- 命名空间正则');
    // 分支顺序：声明态优先于「没有可读消息」的空态，且不落错误态。
    const declaredAt = DETAIL.indexOf('} else if (this.declaredPending) {');
    const emptyAt = DETAIL.indexOf('this.EmptyMessages()');
    assert.ok(declaredAt >= 0, '渲染树必须有 declaredPending 分支');
    assert.ok(emptyAt > declaredAt, '声明态必须排在「没有可读消息」之前（否则会先落错空态）');
    const region = builderRegion(DETAIL, 'DeclaredPending');
    assert.match(region, /EmptyState\(\{/, '声明态必须复用站内 EmptyState（不新拼渲染树）');
    assert.match(region, /actionLabel: BACK_LABEL/, '声明态必须给出「返回列表」出路');
    for (const forbidden of ['不存在', '找不到', '失败', '错误', '未创建']) {
      assert.equal(region.includes(forbidden), false,
        `声明态不得声称「${forbidden}」（会话已声明，只是内容还没到本机）`);
    }
  });

  test('CDU-08 声明行没有任何输入 / 发送入口（没有 transcript，也没有任何一端在听）', () => {
    assert.equal(/\bTextInput\b/.test(DETAIL), false, 'ChatDetail 不得出现输入框');
    assert.equal(/\bTextArea\b/.test(DETAIL), false, 'ChatDetail 不得出现文本域');
    assert.equal(/发送/.test(DETAIL), false, 'ChatDetail 不得出现发送入口');
    const region = builderRegion(DETAIL, 'DeclaredPending');
    for (const forbidden of ['TextInput', 'TextArea', 'ActionButton', '发送', '输入', 'prompt']) {
      assert.equal(region.includes(forbidden), false, `声明态不得出现「${forbidden}」`);
    }
    // 唯一出口仍是跳远程页的那一个（本批没有改动它）。
    assert.match(DETAIL, /label: '在电脑上继续'/, '只读出口仍是「在电脑上继续」');
  });

  test('CDU-09 id 形状不是证据：声明不在 ⇒ 通用错误态，且「还没同步过来」一句都不出现', () => {
    // 复核之后才分流：`!result.ok` 分支里必须先复核声明，再决定「待同步空态」还是「文件不完整」。
    // 切片限定在 load() 内：`declaresThisId()` 自己也有一个 `if (!result.ok)`，全局 indexOf 会切错。
    const loadBody = builderRegion(DETAIL, 'load');
    const notOkAt = loadBody.indexOf('if (!result.ok) {');
    assert.ok(notOkAt >= 0, 'load() 必须保留 !result.ok 分支');
    const notOk = loadBody.slice(notOkAt, loadBody.indexOf('this.applyMeta(result);'));
    const checkAt = notOk.indexOf('await this.declaresThisId(this.chatId)');
    const genericAt = notOk.indexOf("'会话文件不完整'");
    assert.ok(checkAt >= 0, '必须先复核声明是否真的还在');
    assert.ok(genericAt > checkAt, '声明不在时落到原有的「会话文件不完整」通用错误态（不是新句子）');
    assert.match(notOk, /this\.errorText = result\.reason === undefined \? '会话文件不完整' : result\.reason;/,
      '通用错误态仍取 store 的 typed 原因（不自造文案）');
    // 既有事实句只有一份：`DECLARED_TITLE` 定义一次、只被 DeclaredPending 渲染一次。
    assert.equal((DETAIL.match(/还没同步过来/g) ?? []).length, 1,
      '「还没同步过来」只允许出现在 DECLARED_TITLE 里（声明不在的那条路不许说它）');
    assert.equal((DETAIL.match(/DECLARED_TITLE/g) ?? []).length, 2,
      'DECLARED_TITLE 只能「定义一次 + DeclaredPending 渲染一次」');
    const declaredRegion = builderRegion(DETAIL, 'DeclaredPending');
    assert.ok(declaredRegion.includes('title: DECLARED_TITLE'), '待同步空态渲染那句标题');
    const errorRegion = builderRegion(DETAIL, 'ErrorBlock');
    assert.equal(errorRegion.includes('DECLARED_TITLE'), false, '错误态不得借用「待同步」标题');
    for (const invented of ['会话不存在', '没有这条声明', '声明不存在', '已被删除', '找不到这个会话']) {
      assert.equal(DETAIL.includes(invented), false, `不得新造「${invented}」这类句子`);
    }
    // 异步安全（b30 r3 的教训）：两次判断都完成之前 loading 一直是 true，绝不先渲染占位再改口。
    assert.ok(notOk.indexOf('this.loading = false') > checkAt,
      '复核完成之前不得结束加载态（否则会先渲染一个占位再改口）');
    assert.equal(/this\.loading = false;[\s\S]{0,200}?await this\.declaresThisId/.test(notOk), false,
      '不允许「先结束加载再复核」的顺序');
  });

  test('CDU-10 四份 UI 文件的可执行代码里没有同意 / 请求 / 回执类措辞', () => {
    const banned = [
      '待建会话', '待创建', '等待电脑', '等电脑处理', '电脑若已开始处理', '已请求',
      '请求已提交', '审批', '同意', 'chat-requests', 'chatRequest', 'expired', 'cancelled'
    ];
    for (const [label, code] of [['ChatCreateSheet.ets', SHEET], ['pages/Chats.ets', CHATS],
      ['CloudChatPane.ets', PANE], ['ChatDetail.ets', DETAIL]]) {
      for (const shape of banned) {
        assert.equal(code.includes(shape), false, `${label} 不得残留「${shape}」`);
      }
    }
  });

  test('CDU-11 弹层把选中分段换算成声明种类：cloud → chat、dots → dots（唯一映射点）', () => {
    assert.match(SHEET, /private declaredKind\(\): DeclarationKind/,
      '换算必须有唯一出口，返回模型的两值白名单类型');
    assert.match(SHEET, /return this\.segment === SEGMENT_DOTS \? DECLARED_KIND_DOTS : DECLARED_KIND_CHAT;/,
      '换算只认：选 dots → DECLARED_KIND_DOTS，其余（含默认 cloud）→ DECLARED_KIND_CHAT');
    assert.match(SHEET, /onSubmit: \(title: string, kind: DeclarationKind\) => void/,
      '弹层的提交回调必须把种类交给页面（页面不再自己猜）');
    assert.match(SHEET, /this\.onSubmit\(this\.title, this\.declaredKind\(\)\);/,
      '「创建」必须同时提交标题与选中的种类');
    for (const [label, code] of [['pages/Chats.ets', CHATS], ['CloudChatPane.ets', PANE]]) {
      assert.match(code, /onSubmit: \(title: string, kind: DeclarationKind\): void => \{/,
        `${label} 必须原样接收种类（不重新推导）`);
      assert.match(code, /this\.submitCreate\(title, kind\);/, `${label} 必须把种类交给 submitCreate`);
      assert.match(code, /private async submitCreate\(title: string, kind: DeclarationKind\): Promise<void>/,
        `${label} 的 submitCreate 必须接收种类`);
    }
    // 种类只在这两个值之间：任何 `kind: 'cloud'` 之类把 UI 分段当声明种类传出去都算漂移。
    assert.equal(/declare\(title, this\.kind\)/.test(CHATS + PANE), false,
      '不得把 UI 分段（cloud / dots）直接当声明种类传给 store');
  });
});
