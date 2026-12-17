// b69 mod-app-entry-merge 新增守卫（旧两 chat 面板合并为本地 DSH 一节一面板）。
//
// 钉住本批 Lead 批准的合并口径（纯源码级；ArkTS 真机编译/观感不在本文件范围）：
// 1. 外壳 rail 3 节（本地 DSH / 日程 / 远程 DSH）：id localDsh 默认、旧 dots / cloudChat 回落默认；
// 2. LocalDshPane 恰好一个「打开本地 DSH」宿主入口（原双条件门控 + 状态行 + 平台钩子，零 preset）、
//    恰好一个「同步会话（只读）」合并列表、恰好一个「新建电脑端会话」入口；
// 3. 合并列表来自 chatStore.listChats()（chat + dots 一次展示、不按分段过滤、updated 倒序），
//    行徽章 官方对话（中性令牌）/ Dots 模式（brand on brand_soft），全走资源令牌、无裸 hex；
// 4. 新建弹层种类标签 = 官方对话 / Dots 模式；创建流程仍走声明路径；
//    文案不得暗示「创建后可切换模式」或「本地创建会话」；
// 5. 旧 DotsPane.ets / CloudChatPane.ets 文件已删除，entry/src 代码不再引用它们。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, stripComments } from './helpers/etsSource.mjs';

const read = (rel) => readFileSync(join(ETS_ROOT, rel), 'utf8');
const code = (rel) => stripComments(read(rel));

const RAIL_RAW = read('main/ets/components/shell/ShellRail.ets');
const HOME_RAW = read('main/ets/pages/Home.ets');
const PANE_RAW = read('main/ets/pages/panes/LocalDshPane.ets');
const SHEET_RAW = read('main/ets/components/ChatCreateSheet.ets');
const CONVERSATION_RAW = read('main/ets/model/chatConversation.ts');

const RAIL = stripComments(RAIL_RAW);
const HOME = stripComments(HOME_RAW);
const PANE = stripComments(PANE_RAW);
const SHEET = stripComments(SHEET_RAW);

const countOf = (text, needle) => text.split(needle).length - 1;
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;

describe('b69 外壳合并：rail 三节 + 默认 localDsh + 旧 id 回落', () => {
  test('B69-R1 rail 恰好三节：本地 DSH ✦ / 日程 / 远程 DSH，id localDsh 为默认', () => {
    const order = /SHELL_SECTION_ORDER: ShellSectionInfo\[\] = \[([\s\S]*?)\];/.exec(RAIL);
    assert.ok(order, '必须存在 SHELL_SECTION_ORDER');
    const ids = [...order[1].matchAll(/SHELL_INFO_([A-Z_]+)/g)].map((match) => match[1]);
    assert.deepEqual(ids, ['LOCAL_DSH', 'SCHEDULE', 'INSTANCES'], '三节顺序固定：本地 DSH → 日程 → 远程 DSH');
    assert.match(RAIL, /export type ShellSection = 'localDsh' \| 'schedule' \| 'instances';/,
      'ShellSection 仅三个合法 id');
    assert.match(RAIL, /export const SHELL_SECTION_LOCAL_DSH: ShellSection = 'localDsh';/);
    assert.match(RAIL, /export const SHELL_INFO_LOCAL_DSH: ShellSectionInfo = \{[\s\S]*?id: SHELL_SECTION_LOCAL_DSH,[\s\S]*?label: '本机 DSH',[\s\S]*?glyph: '✦'/,
      '本机 DSH 节：id localDsh、标签 本机 DSH、图标 ✦');
    assert.equal(RAIL.includes("label: '本地 DSH'"), false, 'rail 不得残留旧标签「本地 DSH」');
    assert.match(RAIL, /@Prop section: ShellSection = SHELL_SECTION_LOCAL_DSH;/, 'rail 默认节必须是 localDsh');
    assert.match(RAIL, /return SHELL_INFO_LOCAL_DSH;/, '未知 / 旧 id fail-closed 回落默认节');
    assert.equal(/SHELL_INFO_DOTS|SHELL_INFO_CLOUD_CHAT|SHELL_SECTION_DOTS|SHELL_SECTION_CLOUD_CHAT|'dots'|'cloudChat'/.test(RAIL), false,
      'rail 代码不得残留旧 dots / cloudChat section');
    assert.match(RAIL, /label: '日程'/);
    assert.match(RAIL, /label: '远程 DSH'/);
    assert.match(RAIL, /const SETTINGS_GLYPH: string = '⚙';/, '设置齿轮不变');
    assert.equal(HEX.test(RAIL), false, 'rail 不得写裸 hex');
  });

  test('B69-R2 Home 默认 / 返回 / 深链归一均是 localDsh；旧 dots / cloudChat 一律回落默认', () => {
    assert.match(HOME, /@State section: ShellSection = SHELL_SECTION_LOCAL_DSH;/, 'Home 默认 section 为 localDsh');
    const fnAt = HOME.indexOf('function parseSection(');
    assert.ok(fnAt >= 0, 'Home 必须有 parseSection');
    const fnEnd = HOME.indexOf('\n}', fnAt);
    const fn = HOME.slice(fnAt, fnEnd + 2);
    for (const constant of ['SHELL_SECTION_LOCAL_DSH', 'SHELL_SECTION_SCHEDULE', 'SHELL_SECTION_INSTANCES']) {
      assert.ok(fn.includes(constant), `parseSection 必须接受 ${constant}`);
    }
    assert.equal(/'dots'|'cloudChat'|SHELL_SECTION_DOTS|SHELL_SECTION_CLOUD_CHAT/.test(fn), false,
      '旧 dots / cloudChat 不再是合法 section，只能走未知值落回 localDsh');
    const returns = fn.match(/return\s+[^;]+;/g) ?? [];
    assert.deepEqual(returns, ['return value as ShellSection;', 'return SHELL_SECTION_LOCAL_DSH;']);
    const back = HOME.slice(HOME.indexOf('\n  onBackPress('), HOME.indexOf('\n  onBackPress(') + 500);
    assert.match(back, /if \(this\.section !== SHELL_SECTION_LOCAL_DSH\) \{[\s\S]*?this\.section = SHELL_SECTION_LOCAL_DSH;[\s\S]*?return true;/,
      '返回键非默认节先回 localDsh');
    assert.match(HOME, /import \{ LocalDshPane \} from '\.\/panes\/LocalDshPane';/);
    assert.equal((HOME.match(/LocalDshPane\(\{/g) ?? []).length, 1, '内容 Stack 只装配一个 LocalDshPane');
    assert.equal((HOME.match(/\b(?:LocalDsh|Schedule|Instances)Pane\(\{/g) ?? []).length, 3, '三面板装配');
    assert.equal(/DotsPane|CloudChatPane|SHELL_SECTION_DOTS|SHELL_SECTION_CLOUD_CHAT/.test(HOME), false,
      'Home 不得引用旧面板 / 旧 section');
  });

  test('B69-R3 Home 读回 tick 合并为一个 localDshRefreshTick（两个既有 coordinator 钩子都推进它，onPageShow 顶层推进一次）', () => {
    assert.match(HOME, /@State localDshRefreshTick: number = 0;/);
    assert.equal(/dotsRefreshTick|cloudChatRefreshTick/.test(HOME), false, '旧双 tick 必须绝迹');
    const appear = HOME.slice(HOME.indexOf('\n  aboutToAppear('), HOME.indexOf('\n  onPageShow('));
    assert.match(appear, /reloadDots: \(\): void => \{[\s\S]{0,200}this\.localDshRefreshTick = this\.localDshRefreshTick \+ 1;/);
    assert.match(appear, /reloadCloudChat: \(\): void => \{[\s\S]{0,200}this\.localDshRefreshTick = this\.localDshRefreshTick \+ 1;/);
    const onShow = HOME.slice(HOME.indexOf('\n  onPageShow('), HOME.indexOf('\n  onPageShow(') + 900);
    assert.equal((onShow.match(/this\.localDshRefreshTick = this\.localDshRefreshTick \+ 1;/g) ?? []).length, 1,
      'onPageShow 顶层只推进一次合并 tick');
    assert.equal(/setTimeout|setInterval/.test(onShow), false, 'onPageShow 不新增定时器');
    assert.match(HOME, /globalRefreshTick: this\.localDshRefreshTick/, '合并 tick 传给 LocalDshPane');
  });
});

describe('b69 合并面板：一入口 / 一列表 / 一新建', () => {
  test('B69-P1 标题与三要素各恰好一处：本机 DSH / 打开本机 DSH / 同步会话（只读） / 在电脑上新建会话', () => {
    assert.equal(countOf(PANE, "Text('本机 DSH')"), 1, '标题「本机 DSH」恰好一处');
    assert.equal(countOf(PANE, "label: '打开本机 DSH'"), 1, '恰好一个「打开本机 DSH」按钮');
    assert.equal(countOf(PANE, "Text('同步会话（只读）')"), 1, '恰好一个「同步会话（只读）」列表标题');
    assert.equal(countOf(PANE, "label: '在电脑上新建会话'"), 1, '恰好一个「在电脑上新建会话」按钮');
    for (const old of ["Text('本地 DSH')", "label: '打开本地 DSH'", "label: '新建电脑端会话'"]) {
      assert.equal(PANE.includes(old), false, `合并面板不得残留旧文案「${old}」`);
    }
    assert.equal(countOf(PANE, 'ChatCreateSheet({'), 1, '新建弹层只装配一次既有 ChatCreateSheet');
    assert.equal(/DotsPane|CloudChatPane|Text\('dots'\)|Text\('云端对话'\)/.test(PANE), false,
      '合并面板不得再出现旧分段标题 / 旧面板名');
  });

  test('B69-P2 宿主入口：同一双条件门控 + 平台钩子 + 状态行，零 preset、零新路由 / 定时器', () => {
    assert.match(PANE, /if \(getFeatures\(\)\.embeddedHost && embeddedHostPageRoute\(\)\.length > 0\) \{/,
      '入口必须保持双条件门控（能力开关 + 平台钩子路由非空）');
    const open = PANE.slice(PANE.indexOf('private openLocalHost(): void {'), PANE.indexOf('private openDetail('));
    assert.match(open, /const route: string = embeddedHostPageRoute\(\);/, '路由只经平台钩子');
    assert.match(open, /if \(route\.length === 0\) \{\s*return;\s*\}/, '空路由早退（共享层不出现宿主页字面量）');
    assert.match(open, /router\.pushUrl\(\{ url: route \}\)/, '用平台的 route 打开宿主页');
    assert.equal(/preset/.test(open), false, '打开宿主不传 preset 启动意图（模式在宿主内创建时选）');
    assert.equal(PANE.includes('pages/LocalHost'), false, '共享层不得出现宿主页路径字面量');
    assert.match(PANE, /@StorageLink\('embeddedHost\.statusLine'\) embeddedPrepareLine: string = '';/);
    assert.equal(countOf(PANE, 'Text(this.embeddedPrepareLine)'), 1, '准备状态行按同一键渲染一处');
    assert.equal(/@State\s+embeddedPrepareLine/.test(PANE), false, '状态行不得做成 @State');
    // 路由清单：只有 ChatDetail 与宿主 route 两处，且无跨节页 / 设置根页。
    assert.equal((PANE.match(/router\.pushUrl\(/g) ?? []).length, 2, '只允许两处 pushUrl（详情 + 宿主）');
    assert.equal(/pushUrl\(\{\s*url:\s*'pages\/(Chats|Home|Settings)'/.test(PANE), false,
      '不得 push 跨节页 / 设置根页');
    assert.equal(/setTimeout\(|setInterval\(/.test(PANE), false, '不新增定时器');
    assert.equal(/onPageShow\(/.test(PANE), false, '保活面板不自带 onPageShow');
  });

  test('B69-P3 合并列表：chatStore.listChats 全部准入会话（不再分段过滤），updated 排序 + 时间分组 + 点行进 ChatDetail', () => {
    assert.ok(PANE.includes("import { chatSummaryLine, groupChatsByTime, sortChats } from '../../model/chatList';"));
    assert.equal(countOf(PANE, 'chatStore.listChats()'), 1);
    assert.match(PANE, /this\.chats = sortChats\(result\.entries, 'updated'\);/,
      '合并列表 sortChats(updated)，不再 filterBySegment');
    assert.equal(/filterBySegment\(|filterByKind\(/.test(PANE), false,
      '合并列表显示 chat + dots 两类准入会话，不得按分段过滤');
    assert.match(PANE, /ForEach\(\s*groupChatsByTime\(this\.chats\)/);
    assert.match(PANE, /ForEach\(\s*group\.chats,/);
    assert.equal(/ForEach\(\s*this\.chats/.test(PANE), false);
    assert.match(PANE, /private summaryOf\(item: ChatIndexEntry\): string/);
    assert.match(PANE, /item\.declared === true/);
    assert.match(PANE, /chatSummaryLine\(item\)/);
    const openDetail = PANE.slice(PANE.indexOf('private openDetail('), PANE.indexOf('// ------------------------------------------------------------------ UI'));
    assert.match(openDetail, /const params: Record<string, string> = \{ 'id': id \};/, '只传 id');
    assert.match(openDetail, /router\.pushUrl\(\{ url: 'pages\/ChatDetail', params: params \}\)/, '进既有只读详情');
    assert.match(PANE, /this\.openDetail\(id\)/);
    assert.equal(/JSON\.parse|readTextSync|fileIo/.test(PANE), false, '面板不得自建解析 / 读文件（数据源唯一在 chatStore）');
  });

  test('B69-P4 行徽章：官方对话 / Dots 模式，品牌蓝 token（brand on brand_soft）/ 中性 token，无裸 hex、无裸字号', () => {
    assert.match(CONVERSATION_RAW, /export const KIND_LABEL_CLOUD: string = '官方对话';/);
    assert.match(CONVERSATION_RAW, /export const KIND_LABEL_DOTS: string = 'Dots 模式';/);
    assert.ok(PANE.includes("import { KIND_LABEL_CLOUD, KIND_LABEL_DOTS } from '../../model/chatConversation';"),
      '徽章文案复用预设显示名单一来源');
    assert.match(PANE, /private modeLabelOf\(item: ChatIndexEntry\): string \{\s*return item\.preset === 'dots' \? KIND_LABEL_DOTS : KIND_LABEL_CLOUD;/,
      '徽章只认投影派生 preset，不读 index.kind');
    const row = PANE.slice(PANE.indexOf('\n  ChatRow('), PANE.indexOf('\n  private summaryOf('));
    assert.ok(row.length > 0, '必须存在 ChatRow builder');
    assert.match(row, /Text\(modeLabel\)/, '行渲染模式徽章 Text(modeLabel)');
    assert.match(row, /\.fontColor\(dotsMode \? \$r\('app\.color\.brand'\) : \$r\('app\.color\.text_secondary'\)\)/,
      'Dots 徽章字色 brand，官方徽章字色 text_secondary');
    assert.match(row, /\.backgroundColor\(dotsMode \? \$r\('app\.color\.brand_soft'\) : \$r\('app\.color\.control_fill'\)\)/,
      'Dots 徽章底色 brand_soft，官方徽章底色 control_fill');
    assert.match(PANE, /this\.ChatRow\(item\.id, item\.title, this\.summaryOf\(item\),\s*this\.modeLabelOf\(item\), this\.isDotsMode\(item\)\)/,
      '行把模式标签与是否 Dots 传入 builder');
    assert.match(PANE, /private isDotsMode\(item: ChatIndexEntry\): boolean \{\s*return item\.preset === 'dots';\s*\}/);
    assert.equal(HEX.test(PANE), false, 'LocalDshPane 不得写裸 hex 颜色');
    assert.equal(/\.fontSize\(\s*\d/.test(PANE), false, '不得写裸数字字号（走 FONT 令牌）');
    assert.equal(/\.lineHeight\(\s*\d/.test(PANE), false, '不得写裸数字行高（走 LINE_HEIGHT 令牌）');
    for (const token of ['FONT.body', 'FONT.caption', 'LINE_HEIGHT.body', 'LINE_HEIGHT.caption', 'RADIUS.sm', 'SPACING.', 'TOUCH_MIN']) {
      assert.ok(PANE.includes(token), `徽章 / 行必须走令牌 ${token}`);
    }
  });

  test('B69-P5 新建弹层：模式标签 官方对话 / Dots 模式，仍走创建时选择与声明路径', () => {
    assert.match(SHEET, /const SEGMENT_CLOUD_LABEL: string = '官方对话';/);
    assert.match(SHEET, /const SEGMENT_DOTS_LABEL: string = 'Dots 模式';/);
    assert.equal((SHEET.match(/label: SEGMENT_CLOUD_LABEL/g) ?? []).length, 1);
    assert.equal((SHEET.match(/label: SEGMENT_DOTS_LABEL/g) ?? []).length, 1);
    assert.match(PANE, /initialSegment: PANE_SEGMENT,/);
    assert.match(PANE, /const PANE_SEGMENT: string = 'cloud';/);
    assert.match(PANE, /onSubmit: \(title: string, kind: DeclarationKind\): void => \{/, '提交仍交回声明种类');
    assert.match(PANE, /private async submitCreate\(title: string, kind: DeclarationKind\): Promise<void>/);
    assert.equal(countOf(PANE, 'chatDeclarationStore.declare(title, kind)'), 1,
      '创建仍只经既有声明写口（不写 chats/**、不创建本地宿主会话）');
    assert.match(PANE, /promptAction\.showToast\(\{ message: DECLARED_DETAIL \}\)/, '成功提示仍读模型唯一现状句');
    assert.equal(/hideChat|writeFile|appendFile|startHost|launchHost/.test(PANE), false,
      '合并面板不得写会话索引 / 直接启动宿主');
    // 文案不得暗示创建后切换模式，也不得暗示本地创建会话（模式在创建时选、声明创建电脑端会话）。
    const flowCopy = PANE + '\n' + SHEET;
    for (const banned of [
      '切换模式', '切换为', '切换预设', '更换模式', '修改模式', '创建后切换', '创建后可改',
      '随时切换', '随时更改', '改为 Dots', '改为官方', '再切换'
    ]) {
      assert.equal(flowCopy.includes(banned), false, `创建流程文案不得暗示创建后切换模式「${banned}」`);
    }
    for (const banned of ['本机创建', '本地创建', '在本地创建', '在本地 DSH 创建', '创建本地会话', '创建本机会话']) {
      assert.equal(flowCopy.includes(banned), false, `创建流程文案不得暗示本地创建会话「${banned}」`);
    }
  });

  test('B69-D1 旧 DotsPane.ets / CloudChatPane.ets 已删除，entry/src 代码无引用', () => {
    for (const gone of [
      'main/ets/pages/panes/DotsPane.ets',
      'main/ets/pages/panes/CloudChatPane.ets'
    ]) {
      assert.equal(existsSync(join(ETS_ROOT, gone)), false, `${gone} 必须已合并删除`);
    }
    const offenders = [];
    for (const file of listFiles(ETS_ROOT, ['.ets', '.ts'])) {
      const source = stripComments(readFileSync(file, 'utf8'));
      if (/\bDotsPane\b|\bCloudChatPane\b/.test(source)) {
        offenders.push(file);
      }
    }
    assert.deepEqual(offenders, [], `entry/src 代码不得再引用已删除的旧面板：\n${offenders.join('\n')}`);
    assert.equal(existsSync(join(ETS_ROOT, 'main/ets/pages/panes/LocalDshPane.ets')), true,
      '合并后的 LocalDshPane.ets 必须存在');
    // 目录里只剩三个面板（合并后不再有第四份）。
    const panes = listFiles(join(ETS_ROOT, 'main/ets/pages/panes'), ['.ets']).map((file) =>
      file.replace(/\\/g, '/').split('/').pop()).sort();
    assert.deepEqual(panes, ['InstancesPane.ets', 'LocalDshPane.ets', 'SchedulePane.ets'],
      'pages/panes 只允许三个面板文件');
  });
});
