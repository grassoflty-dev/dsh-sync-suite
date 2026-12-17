// 外壳布局守卫（mod-shell-rail / S4，源码级静态断言）。
//
// 真值：`pages/Home.ets`（外壳页）+ `components/shell/ShellRail.ets`（左轨）。
// 这里钉的是「外壳几何契约」：唯一一层 flex 切分、单 Stack 里的四面板保活、
// 默认 dots、返回键语义、compact 抽屉、各面板占位不得有假行。
// 不依赖 ArkTS 编译器，`node --test` 毫秒级跑完；真机 ArkTS 编译/观感不在本文件范围。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { matchBrace, stripComments } from './helpers/etsSource.mjs';

const HOME = stripComments(
  readFileSync(new URL('../../entry/src/main/ets/pages/Home.ets', import.meta.url), 'utf8')
);
const RAIL = stripComments(
  readFileSync(new URL('../../entry/src/main/ets/components/shell/ShellRail.ets', import.meta.url), 'utf8')
);
const MAIN_PAGES = JSON.parse(
  readFileSync(new URL('../../entry/src/main/resources/base/profile/main_pages.json', import.meta.url), 'utf8')
);
const HARMONY_PAGES = JSON.parse(
  readFileSync(new URL('../../entry/src/harmony/resources/base/profile/main_pages.json', import.meta.url), 'utf8')
);
const ENTRY_ABILITY = stripComments(
  readFileSync(new URL('../../entry/src/main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8')
);
const ETS_ROOT_URL = new URL('../../entry/src/main/ets/', import.meta.url);
// mod-app-instance-delete-in-row：删除入口已回到面板每一行（bindSheet 两步确认）。
// `pages/SettingsInstances.ets` 已随设置子页删除，本文件不再读它；删除真值全部改钉面板源码。
const PANE_DIR = new URL('pages/panes/', ETS_ROOT_URL);

/** 取 marker 之后那对花括号的内部文本（marker 形如 `build() ` / `onBackPress() `）。 */
function blockAfter(source, marker) {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `找不到 ${marker}`);
  const brace = source.indexOf('{', at);
  assert.notEqual(brace, -1, `${marker} 后面没有花括号`);
  const [start, end] = matchBrace(source, brace);
  return source.slice(start + 1, end - 1);
}

/**
 * 空态契约（old→new）：旧守卫钉「短下一步字面量 + Text(...) 真刷新按钮」，
 * 37c81f9 之后统一走 `EmptyState` + 显式 `showAction: false`。
 * 这里钉 import / 新常量 / 调用块 / 零按钮 token，旧覆盖面不删，只增加更严的形状断言。
 */
function assertPaneEmptyStateContract(source, upper) {
  assert.ok(source.includes("import { EmptyState } from '../../components/state/EmptyState';"),
    `${upper} 面板必须 import EmptyState，不得自己拼空态渲染树`);
  assert.match(source, new RegExp(`const EMPTY_${upper}_TITLE: string = '[^']+';`),
    `${upper} 面板必须有新标题常量 EMPTY_${upper}_TITLE`);
  assert.match(source, new RegExp(`const EMPTY_${upper}_DETAIL: string =`),
    `${upper} 面板必须有新事实句常量 EMPTY_${upper}_DETAIL`);
  const empty = blockAfter(source, '\n  EmptyChats() {');
  assert.match(empty, /EmptyState\(\{/, `${upper} 空态必须调用 EmptyState({…})`);
  assert.match(empty, /showAction: false/, `${upper} 空态必须显式 showAction: false`);
  assert.match(empty, new RegExp(`title: EMPTY_${upper}_TITLE`), `${upper} 空态标题必须走新常量`);
  assert.match(empty, new RegExp(`detail: EMPTY_${upper}_DETAIL`), `${upper} 空态事实句必须走新常量`);
  for (const token of ['ActionButton(', 'Button(', "'刷新'"]) {
    assert.equal(empty.includes(token), false, `${upper} 空态块不得残留按钮 token「${token}」`);
  }
}

/** 取 `Stack({...}) { ... }` 这类「配置对象 + builder 体」构造器的 builder 体（跳过第一对花括号）。 */
function configuredBlockAfter(source, marker) {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `找不到 ${marker}`);
  const configBrace = source.indexOf('{', at);
  const [, configEnd] = matchBrace(source, configBrace);
  const bodyBrace = source.indexOf('{', configEnd);
  const [start, end] = matchBrace(source, bodyBrace);
  return source.slice(start + 1, end - 1);
}

// b69 mod-app-entry-merge：四个 @Builder 已抽成面板文件；旧 DotsPane / CloudChatPane 合并为 LocalDshPane，
// PANES 保留三面板顺序（本地 DSH → 日程 → 远程 DSH）。
const PANES = [
  { name: 'LocalDshPane', file: 'LocalDshPane.ets', constant: 'SHELL_SECTION_LOCAL_DSH' },
  { name: 'SchedulePane', file: 'SchedulePane.ets', constant: 'SHELL_SECTION_SCHEDULE' },
  { name: 'InstancesPane', file: 'InstancesPane.ets', constant: 'SHELL_SECTION_INSTANCES' }
];
/**
 * 历史命名：SCAFFOLDS 现在只含合并后的本地 DSH 面板，且只用它仍保留的契约——
 * 「禁用主操作 + typed 原因」与「空态标题」（原 dots 面板的只读授权行与禁用动作随合并保留）。
 */
const SCAFFOLDS = [
  { name: 'LocalDshPane', file: 'LocalDshPane.ets', label: '本机 DSH', action: '发指令', reason: 'this.refusalReason', empty: '还没有同步会话' }
];
const DOTS_SUBTITLE = '同步会话只读查看，暂不能发指令。';
const OLD_DOTS_SUBTITLE = 'dots 可查看实例并对会话发指令，所有操作需你确认。';
const PANE_SOURCE = new Map(
  PANES.map((pane) => [pane.name, stripComments(readFileSync(new URL(pane.file, PANE_DIR), 'utf8'))])
);
/**
 * 原始源码（不剥注释）：模式分叉守卫必须用它——`stripComments()` 会把 URL 字面量里的
 * `http://` 当成行注释起点，截掉同一行的 `}`，破坏花括号配对（InstancesPane 的表单里有
 * `placeholder: 'http://192...`）。注释本身不含守卫用的代码形状字符串，留着无害。
 */
const PANE_RAW = new Map(
  PANES.map((pane) => [pane.name, readFileSync(new URL(pane.file, PANE_DIR), 'utf8')])
);

/** 外部组件的 build() 区间（替代旧 Home 里的同名 @Builder 区间）。 */
function paneBody(name) {
  return blockAfter(PANE_SOURCE.get(name), '\n  build() ');
}

// mod-instances-pane-readonly：Instan 面板同一个组件两种模式，守卫按模式切源码。
const CONFIG_GATE = 'if (this.configurable) {';
const CONFIG_BUILDER = '\n  FormPanel() {';

/** 配置专属区域（门控块 + 只由配置模式调用的 FormPanel builder）。 */
function configRegions(source) {
  const out = [];
  let at = source.indexOf(CONFIG_GATE);
  while (at >= 0) {
    const [start, end] = matchBrace(source, source.indexOf('{', at));
    out.push(source.slice(start + 1, end - 1));
    at = source.indexOf(CONFIG_GATE, end);
  }
  const builderAt = source.indexOf(CONFIG_BUILDER);
  if (builderAt >= 0) {
    const [start, end] = matchBrace(source, source.indexOf('{', builderAt));
    out.push(source.slice(start + 1, end - 1));
  }
  return out;
}

/** 首页只读模式可见源码（挖掉配置专属区域）。 */
function readonlyRegions(source) {
  let result = source;
  for (const marker of [CONFIG_GATE, CONFIG_BUILDER]) {
    let at = result.indexOf(marker);
    while (at >= 0) {
      const [start, end] = matchBrace(result, result.indexOf('{', at));
      result = result.slice(0, start) + ' '.repeat(end - start) + result.slice(end);
      at = result.indexOf(marker, end);
    }
  }
  return result;
}

const BUILD = blockAfter(HOME, '\n  build() ');
const STACK_MARKER = 'Stack({ alignContent: Alignment.TopStart })';

/** 内容面板 Stack 是 build() 里的第二处 Stack（第一处是只放覆盖层的 root Stack）。 */
function contentStackBody() {
  const first = BUILD.indexOf(STACK_MARKER);
  const second = BUILD.indexOf(STACK_MARKER, first + STACK_MARKER.length);
  assert.ok(first >= 0 && second > first, '必须有两层 Stack：root 覆盖层 + 内容面板层');
  return configuredBlockAfter(BUILD.slice(second), STACK_MARKER);
}

describe('外壳布局：单 flex 层 + 四面板保活 + 抽屉', () => {
  test('L-01 外壳页存在且登记进两份页面清单（main 12 页，harmony 13 页为超集；删除子页已移除）', () => {
    assert.ok(HOME.length > 0, 'pages/Home.ets 必须有内容');
    assert.ok(MAIN_PAGES.src.includes('pages/Home'), 'main main_pages.json 缺少 pages/Home');
    assert.ok(HARMONY_PAGES.src.includes('pages/Home'), 'harmony main_pages.json 缺少 pages/Home');
    // mod-app-instance-delete-in-row：删除实例子页已删除——两份清单都不得再登记它，
    // 但实例路由 pages/Instances 必须留在清单里（删除入口落在它的面板行上）。
    assert.equal(MAIN_PAGES.src.includes('pages/SettingsInstances'), false,
      'main 清单不得再登记已删除的删除子页');
    assert.equal(HARMONY_PAGES.src.includes('pages/SettingsInstances'), false,
      'harmony 清单不得再登记已删除的删除子页');
    assert.ok(MAIN_PAGES.src.includes('pages/Instances'), 'main 清单必须保留实例路由 pages/Instances');
    assert.ok(HARMONY_PAGES.src.includes('pages/Instances'), 'harmony 清单必须保留实例路由 pages/Instances');
    // 旧断言 9 → 12（+ 三个设置子页）→ 13（+ 删除实例子页）→ 12（删除子页随行内删除移除）；
    // 与 validate-app 的 pages 计数一致。
    assert.equal(MAIN_PAGES.src.length, 12, 'main 页面清单应为 12 页（validate-app 的 pages 计数）');
    assert.equal(new Set(MAIN_PAGES.src).size, MAIN_PAGES.src.length, 'main 清单不得重复登记');
    for (const entry of MAIN_PAGES.src) {
      assert.ok(HARMONY_PAGES.src.includes(entry), `harmony 清单必须是 main 的超集，缺少 ${entry}`);
    }
  });

  test('L-02 唯一的 flex 切分在内容 Stack；合并面板页头与行标题各一处 layoutWeight', () => {
    const buildSplits = BUILD.match(/layoutWeight\(1\)/g) ?? [];
    assert.equal(buildSplits.length, 1, `build() 里只允许一处 layoutWeight(1) flex 切分，实际 ${buildSplits.length} 处`);
    // 唯一的那一处紧跟在三面板 Stack 的闭合之后（width/height 100% → layoutWeight）。
    assert.match(
      BUILD,
      /InstancesPane\(\{[\s\S]*?\}\)\s*\n\s*\}\s*\n\s*\.width\('100%'\)\s*\n\s*\.height\('100%'\)\s*\n\s*\.layoutWeight\(1\)/,
      'flex 切分必须是包住三个面板的内容 Stack 的属性'
    );
    // 旧「PaneHeader 标题省略号」随页头搬进面板组件；Home 自身只剩内容 Stack。
    const all = HOME.match(/layoutWeight\(1\)/g) ?? [];
    assert.equal(all.length, 1, `外壳页只允许已登记的一处 layoutWeight(1)，实际 ${all.length} 处`);
    for (const scaffold of SCAFFOLDS) {
      // 合并面板 build() 的页头标题仍只有一处作为值的 layoutWeight(1)（行标题在 ChatRow builder 里，见下）。
      const count = (paneBody(scaffold.name).match(/layoutWeight\(1\)/g) ?? []).length;
      assert.equal(count, 1, `${scaffold.name} 的标题省略号只能占一处，不是新的外壳 flex 切分`);
    }
    // b69：模式徽章与标题同行需要一处行标题 layoutWeight（在 ChatRow builder 内，不在 build() 根层）。
    const rowBuilder = blockAfter(PANE_SOURCE.get('LocalDshPane'), '\n  ChatRow(');
    assert.equal((rowBuilder.match(/layoutWeight\(1\)/g) ?? []).length, 1,
      'ChatRow 里恰好一处 layoutWeight(1)（标题与模式徽章同行），不得新增第二处');
    // 远程 DSH 现在是真 body：页头标题与行内名称各一处省略号，build() 根层不新增切分。
    const instances = PANE_SOURCE.get('InstancesPane');
    assert.equal((paneBody('InstancesPane').match(/layoutWeight\(1\)/g) ?? []).length, 0,
      'InstancesPane.build() 不得自己新增 flex 切分');
    assert.equal((blockAfter(instances, '\n  Header() ').match(/layoutWeight\(1\)/g) ?? []).length, 1);
    assert.equal((blockAfter(instances, '\n  InstanceRow(').match(/layoutWeight\(1\)/g) ?? []).length, 1);
  });

  test('L-03 没有嵌套的固定高度 Column 包住内容区（只有一层 Row → Stack）', () => {
    const build = BUILD;
    const rowAt = build.indexOf('Row() {');
    assert.notEqual(rowAt, -1, '根容器里必须有一个横向 flex Row');
    const stackAt = build.indexOf('Stack({ alignContent: Alignment.TopStart })', rowAt);
    assert.ok(stackAt > rowAt, '内容区必须是 Row 里的 Stack，不能被 Column 包住');
    const between = build.slice(rowAt, stackAt);
    assert.equal(/Column\(/.test(between), false, 'Row 与内容 Stack 之间不得插入 Column 包裹层');
    // 内容 Stack 自身 height('100%')，不是固定 vp 高度。
    // mod-home-global-refresh：面板装配新增 globalRefreshTick / statusRefreshTick 三个 prop，
    // 内容 Stack 的 body 变长；窗口从 900 → 1600 只为覆盖同一条属性链（负向断言扫描范围只增不减）。
    const tail = build.slice(stackAt, stackAt + 1600);
    assert.match(tail, /\.height\('100%'\)/, '内容区必须 height(100%) 撑满');
    assert.equal(/\.height\(\s*\d+(\.\d+)?\s*\)/.test(tail), false, '内容区不得写死 vp 高度');
  });

  test('L-04 每个面板各自承载滚动，内容 Stack 本身不滚动', () => {
    const content = contentStackBody();
    assert.equal(/Scroll\(/.test(content), false, '内容 Stack 不得再包一层 Scroll');
    assert.equal(/Column\(/.test(content), false, '内容 Stack 只能是面板叠放层，不得有布局 Column');
    // 合并面板与远程面板根即 Scroll；日程面板根是 Stack（内部汇总块自带 Scroll）。
    for (const name of [...SCAFFOLDS.map((s) => s.name), 'InstancesPane', 'LocalDshPane']) {
      assert.match(paneBody(name), /^\s*Scroll\(\) \{/, `${name} 必须以自己的 Scroll 开头`);
    }
    // 日程真 body 的滚动纪律：汇总块自带 Scroll、列表区是唯一的加权兄弟（横屏修复不回退）。
    const schedule = PANE_SOURCE.get('SchedulePane');
    assert.match(schedule, /Scroll\(\) \{/, '日程面板必须自己承载汇总块的滚动');
    assert.match(blockAfter(schedule, '\n  ListRows() {'), /\.layoutWeight\(1\)/, '列表必须持有 layoutWeight(1)');
  });

  test('L-05 三面板在**同一个** Stack 里无条件实例化，顺序固定', () => {
    const content = contentStackBody();
    assert.equal((content.match(/Stack\(\{ alignContent/g) ?? []).length, 0, '三面板之间不得再嵌套 Stack');
    let previous = -1;
    for (const { name } of PANES) {
      const at = content.indexOf(`${name}({`);
      assert.ok(at >= 0, `内容 Stack 必须实例化 ${name}`);
      assert.ok(at > previous, `${name} 的顺序错乱`);
      previous = at;
    }
    assert.equal((content.match(/\b(?:LocalDsh|Schedule|Instances)Pane\(\{/g) ?? []).length, 3,
      '必须恰好三个面板装配');
    assert.equal(/\bif\s*\(/.test(content), false, '面板不得用 if/else 条件渲染（会卸载、丢 @State）');
  });

  test('L-06 保活：三面板都用 Visibility.Hidden 隐藏，不用 None/卸载', () => {
    const hidden = [...PANE_SOURCE.values()].flatMap((source) =>
      source.match(/\.visibility\(this\.active \? Visibility\.Visible : Visibility\.Hidden\)/g) ?? []);
    assert.equal(hidden.length, 3, `三个面板都要 active→Visible/Hidden，实际 ${hidden.length} 处`);
    for (const { name } of PANES) {
      assert.match(PANE_SOURCE.get(name), /\.visibility\(this\.active \? Visibility\.Visible : Visibility\.Hidden\)/,
        `${name} 必须保持 Hidden 保活接线`);
      assert.match(BUILD, new RegExp(`${name}\\(\\{[\\s\\S]{0,200}active: this\\.section === SHELL_SECTION_[A-Z_]+`),
        `${name} 必须收到 active 分段判定`);
    }
    // Visibility.None 只允许出现在抽屉轨的挂起上，不允许出现在任何面板里。
    for (const { name } of PANES) {
      assert.equal(/Visibility\.None/.test(PANE_SOURCE.get(name)), false, `${name} 不得用 None 卸载`);
    }
    assert.match(HOME, /\.visibility\(this\.drawerOpen \? Visibility\.Visible : Visibility\.None\)/,
      '抽屉轨用 None 挂起（不占布局但保持组件在树上）');
  });

  test('L-07 默认分段是 localDsh，id 常量取自 ShellRail；旧 dots / cloudChat 已删除', () => {
    assert.match(HOME, /@State section: ShellSection = SHELL_SECTION_LOCAL_DSH;/, '默认 section 必须是 localDsh');
    assert.match(RAIL, /export const SHELL_SECTION_LOCAL_DSH: ShellSection = 'localDsh';/);
    assert.match(HOME, /import \{[\s\S]*?SHELL_SECTION_LOCAL_DSH[\s\S]*?\} from '\.\.\/components\/shell\/ShellRail';/);
    assert.equal(/SHELL_SECTION_DOTS|SHELL_SECTION_CLOUD_CHAT/.test(HOME + RAIL), false,
      '旧 dots / cloudChat 常量必须彻底删除');
  });

  test('L-08 深链 section 严格归一：三个合法 id 之外（含旧 dots / cloudChat）一律回落 localDsh', () => {
    const fn = blockAfter(HOME, 'function parseSection(');
    for (const { constant } of PANES) {
      assert.ok(fn.includes(constant), `parseSection 必须认识 ${constant}`);
    }
    const returns = fn.match(/return\s+[^;]+;/g) ?? [];
    assert.deepEqual(returns, ['return value as ShellSection;', 'return SHELL_SECTION_LOCAL_DSH;'],
      '只允许「合法值原样返回」与「未知 / 旧值回落 localDsh」两条出口');
    assert.equal(/SHELL_SECTION_DOTS|SHELL_SECTION_CLOUD_CHAT|'dots'|'cloudChat'/.test(fn), false,
      'parseSection 不得再把旧 dots / cloudChat 当合法 section');
    assert.match(blockAfter(HOME, '\n  aboutToAppear('), /this\.section = SHELL_SECTION_LOCAL_DSH;/,
      '路由参数异常时也要回落 localDsh');
  });

  test('L-09 onBackPress：抽屉开→true、非 localDsh→true、localDsh→false', () => {
    const body = blockAfter(HOME, '\n  onBackPress(');
    assert.match(body, /if \(this\.drawerOpen\) \{[\s\S]*?this\.drawerOpen = false;[\s\S]*?return true;[\s\S]*?\}/,
      '抽屉开着先收抽屉并吃掉返回');
    assert.match(body, /if \(this\.section !== SHELL_SECTION_LOCAL_DSH\) \{[\s\S]*?this\.section = SHELL_SECTION_LOCAL_DSH;[\s\S]*?return true;[\s\S]*?\}/,
      '非 localDsh 先回 localDsh 并吃掉返回');
    const tail = body.slice(body.lastIndexOf('return true;') + 'return true;'.length);
    assert.match(tail, /\}\s*return false;\s*$/, '已在 localDsh 且无抽屉时放行（返回 false）');
    assert.equal((body.match(/return false;/g) ?? []).length, 1, '只有一条放行分支');
  });

  test('L-10 compact 断点（<600）走抽屉：同源 resolveBreakpoint + 蒙层 + 窄轨', () => {
    assert.match(HOME, /resolveBreakpoint\(width, isLandscapeSize\(width, height\)\)/, '断点必须复用 uiTokens 同一判据');
    assert.match(HOME, /@State breakpoint: string = 'compact';/, '初始断点为 compact');
    assert.match(HOME, /return this\.breakpoint === 'compact';/, 'compact 分支只看一个档位');
    assert.equal(/600|840/.test(HOME), false, '断点阈值只允许写在 uiTokens.ts，不得在本页写死');
    assert.match(HOME, /if \(this\.isCompact\(\) && this\.drawerOpen\)/, 'compact 抽屉蒙层分支必须存在');
    assert.match(HOME, /\.backgroundColor\(\$r\('app\.color\.scrim'\)\)/, '蒙层走 scrim 令牌');
    assert.match(HOME, /compact: true/, '抽屉里的 ShellRail 必须 compact=true');
    assert.match(HOME, /compact: false/, '常驻轨必须 compact=false');
    assert.match(RAIL, /const RAIL_COMPACT_WIDTH: number = 72;/, '抽屉窄轨 72vp');
  });

  // mod-shell-dots-pane（old→new，收紧）：旧断言只要求 dots 有一个禁用动作 + 任意原因；
  // 现在逐字钉住今天成立的 typed 原因，且禁止禁用输入框复活（正文已是真列表）。
  test('L-11 dots 面板有带标签的页头 + typed 禁用动作；日程 / 远程 / 云端用真页头', () => {
    for (const { name, label, action, reason } of SCAFFOLDS) {
      const body = paneBody(name);
      const source = PANE_SOURCE.get(name);
      assert.match(body, new RegExp(`Text\\('${label}'\\)`), `${name} 必须有「${label}」分段标签`);
      const actionSlot = 'Text(`' + action + '（${' + reason + '}）`)';
      assert.ok(body.includes(actionSlot), `${name} 的动作槽必须显示「${action}（原因）」`);
      assert.match(body, /\.enabled\(false\)/, `${name} 的「发指令」动作必须禁用（无假入口）`);
      assert.match(source, /@State refusalReason: string = '';/,
        `${name} 必须有渲染用的命名原因状态`);
      assert.match(source, /placeholderRefusalReason\(\{/,
        `${name} 的禁用原因必须由纯函数从 COMMAND_WORDING 派生`);
      assert.equal(source.includes('指令确认闸尚未接线'), false,
        `${name} 旧句必须绝迹（闸门已接线）`);
      assert.equal(/TextInput\(|输入给 dots 的指令…/.test(source), false,
        `${name} 不得保留禁用输入框 / 假发送入口`);
    }
    // b69 合并（old→new，收紧）：原 dots / 云端对话两面板合并为 LocalDshPane；旧云端占位 / 历史锚点
    // 必须绝迹，合并面板必须带「本机 DSH」标题与三件新事实（宿主入口 / 合并列表 / 在电脑上新建会话）。
    const merged = PANE_SOURCE.get('LocalDshPane');
    const mergedBody = paneBody('LocalDshPane');
    assert.match(mergedBody, /Text\('本机 DSH'\)/, '合并面板页头保留「本机 DSH」标题');
    assert.equal(mergedBody.includes("Text('本地 DSH')"), false, '合并面板不得残留旧标题「本地 DSH」');
    assert.equal(/REASON_CLOUD|REASON_DOTS|新建对话|即将迁入|\.enabled\(false\)/.test(
      merged.replace(/\.enabled\(false\)/, '')), false,
      '合并面板不得残留旧云端 / 旧 dots 占位说明或第二处禁用入口');
    assert.match(merged, /label: '打开本机 DSH'/, '合并面板必须有唯一宿主入口「打开本机 DSH」');
    assert.equal(merged.includes("label: '打开本地 DSH'"), false, '合并面板不得残留旧「打开本地 DSH」');
    assert.match(merged, /Text\('同步会话（只读）'\)/, '合并面板必须有「同步会话（只读）」列表标题');
    assert.match(merged, /label: '在电脑上新建会话'/, '合并面板必须有唯一「在电脑上新建会话」入口');
    assert.equal(merged.includes("label: '新建电脑端会话'"), false, '合并面板不得残留旧「新建电脑端会话」');
    for (const gone of ['DotsPane.ets', 'CloudChatPane.ets']) {
      assert.equal(existsSync(new URL(gone, PANE_DIR)), false, `旧面板 ${gone} 必须已合并删除`);
    }
    // old→new：旧锚点钉「CLOUD_REPO_SETUP + Text(CLOUD_REPO_SETUP) 真刷新按钮」；
    // 空态改走 EmptyState 显式 opt-out 后，新断言逐条钉调用块与新常量，并禁掉空态里的按钮。
    assertPaneEmptyStateContract(merged, 'LOCAL_DSH');
    assert.match(merged, /const EMPTY_LOCAL_DSH_TITLE: string = '还没有同步会话';/, '合并空态标题逐字保留');
    assert.equal(merged.includes('CLOUD_REPO_SETUP'), false, '旧常量 CLOUD_REPO_SETUP 必须彻底绝迹');
    // 日程不再是占位：真页头只留标题/副标题 + pane 专属「新建」；设置出口唯一在 rail 齿轮。
    const schedule = PANE_SOURCE.get('SchedulePane');
    assert.equal(/headerActionTwo|onHeaderActionTwo|⚙ 设置|private openSettings/.test(schedule), false,
      '日程面板页头不得有设置动作（唯一出口 = rail 齿轮 → Home.openSettings）');
    assert.match(schedule, /Button\('新建'\)/, '日程面板的主操作是「新建」');
    assert.equal(/即将迁入/.test(schedule), false, '日程面板不得残留占位文案');
    // mod-pane-header-nav-dedupe（old→new，收紧）：远程 DSH 不再是占位；首页只读页头只有标题
    // （无「添加实例」，也无「云端对话」跨节导航）；禁用原因已绝迹。
    const instances = PANE_SOURCE.get('InstancesPane');
    const instancesRaw = PANE_RAW.get('InstancesPane');
    const header = blockAfter(instancesRaw, '\n  Header() ');
    const readonlyHeader = readonlyRegions(header);
    assert.equal(/Text\('云端对话'\)|openChats|pages\/Chats/.test(header), false,
      '页头不得有跨节导航「云端对话」');
    assert.equal((readonlyHeader.match(/Text\(/g) ?? []).length, 1, '只读页头只有标题');
    assert.equal(/onClick\(/.test(readonlyHeader), false, '只读页头没有点击动作');
    assert.equal(/Text\('添加实例'\)/.test(readonlyHeader), false, '首页面板不得展示添加实例');
    assert.match(configRegions(instancesRaw).join('\n'), /Text\('添加实例'\)/, '配置模式保留添加实例');
    assert.equal(/REASON_REMOTE|远程面板即将迁入|本页暂不展示任何记录/.test(instances), false,
      '远程面板不得残留占位原因 / 说明');
  });

  // L-12（b69 retarget）：原 DotsPane 契约随合并面板保留；真列表数据源为合并列表（不再分段过滤）。
  test('L-12 合并面板落真：typed 禁用原因 + 空态 + 合并列表 + 无禁用输入框', () => {
    const source = PANE_SOURCE.get('LocalDshPane');
    const raw = PANE_RAW.get('LocalDshPane');
    const body = paneBody('LocalDshPane');
    assert.equal(/dots 尚未接线|输入给 dots 的指令…/.test(source), false,
      '旧 scaffold 原因与输入框文案必须绝迹');
    assert.equal(source.includes('指令确认闸尚未接线'), false,
      '假的「指令确认闸尚未接线」文案必须绝迹');
    assert.match(source, /placeholderRefusalReason\(\{/,
      '禁用原因必须由纯函数从 COMMAND_WORDING 派生');
    assert.match(body, /Text\(`发指令（\$\{this\.refusalReason\}）`\)/, '禁用原因必须渲染在 Text 上');
    assert.match(body, /\.enabled\(false\)/, '「发指令」动作必须禁用');
    assert.equal(/TextInput\(|placeholder: '输入给 dots 的指令…'/.test(body), false,
      '发指令尚未接线，不得有输入框假入口');
    // old→new：旧三连钉「短下一步字面量 + Text(DOTS_NEXT_STEP) + 标题」，正是设备抓到的刷新按钮旁路；
    // 新断言钉 EmptyState 调用 / showAction:false / 新常量 / 零按钮，旧形状一律绝迹。
    assertPaneEmptyStateContract(source, 'LOCAL_DSH');
    assert.match(source, /const EMPTY_LOCAL_DSH_TITLE: string = '还没有同步会话';/, '合并空态标题逐字保留');
    assert.equal(source.includes('DOTS_NEXT_STEP'), false, '旧常量 DOTS_NEXT_STEP 必须彻底绝迹');
    assert.equal(source.includes('先在设置里同步一次仓库'), false, '旧的「同步一次仓库」文案必须绝迹');
    assert.match(source, /ForEach\(\s*groupChatsByTime\(this\.chats\)/, '真实会话列表通过 ForEach 渲染');
    assert.match(source, /ForEach\(\s*group\.chats,/, '行必须经内层 ForEach(group.chats) 渲染');
    assert.equal(/ForEach\(\s*this\.chats/.test(source), false, '不得再平铺 ForEach(this.chats)');
    assert.equal(/filterBySegment\(/.test(source), false, '合并列表不得再按分段过滤');
    assert.match(source, /sortChats\(result\.entries, 'updated'\)/, '合并列表按更新时间倒序排序全部准入会话');
    assert.match(source, /chatSummaryLine\(item\)/, '行摘要走纯模型');
    assert.equal((source.match(/\.enabled\(false\)/g) ?? []).length, 1, '只有一处禁用动作');
    assert.equal(/pushUrl\(\{\s*url:\s*'pages\/(Chats|Home|Settings)'/.test(raw), false,
      '不得 push 跨节页 / 设置根页');
  });

  // mod-shell-dots-pane（old→new，收紧）：旧断言把 `ForEach(` 当假行一刀切禁掉；
  // dots 落真后必须有 ForEach(this.chats)，故改成「禁假行构造器 + 正向钉真实数据源」。
  test('L-13 合并面板不渲染假记录行；三个面板都必须渲染真行', () => {
    for (const { name } of SCAFFOLDS) {
      const body = paneBody(name);
      for (const fake of ['RecordRow(', 'Checkbox(', '示例', 'Lorem', '假数据', 'ForEach([', 'ForEach({']) {
        assert.equal(body.includes(fake), false, `${name} 不得出现假行标记「${fake}」`);
      }
      assert.match(PANE_SOURCE.get(name), /ForEach\(\s*groupChatsByTime\(this\.chats\)/, `${name} 必须 ForEach 真实会话数组`);
      assert.match(PANE_SOURCE.get(name), /ForEach\(\s*group\.chats,/, `${name} 行必须经内层 ForEach(group.chats) 渲染`);
      assert.equal(/ForEach\(\s*this\.chats/.test(PANE_SOURCE.get(name)), false, `${name} 不得再平铺 ForEach(this.chats)`);
      assert.match(PANE_SOURCE.get(name), /chatSummaryLine\(item\)/, `${name} 行摘要必须走纯模型`);
    }
    // b69（old→new，收紧）：旧云端 / dots 两个独立面板合为 LocalDshPane —— 旧占位说明全树绝迹 +
    // 合并面板渲染真实合并会话行 + ForEach 数值纪律不变。
    const explanatory = [...PANE_SOURCE.values()].flatMap((source) =>
      source.match(/本页暂不展示任何记录。/g) ?? []).length;
    assert.equal(explanatory, 0, '旧占位说明全部绝迹');
    const merged = PANE_SOURCE.get('LocalDshPane');
    assert.match(merged, /ForEach\(\s*groupChatsByTime\(this\.chats\)/,
      '合并面板必须渲染真实合并会话行');
    assert.match(merged, /ForEach\(\s*group\.chats,/,
      '合并面板行必须经内层 ForEach(group.chats) 渲染');
    assert.equal(/ForEach\(\s*this\.chats/.test(merged), false,
      '合并面板不得再平铺 ForEach(this.chats)');
    assert.equal(/ForEach\(/.test(HOME), false, '外壳页整体不渲染任何列表行');
    const schedule = PANE_SOURCE.get('SchedulePane');
    assert.match(schedule, /ForEach\(\s*this\.visibleRecords/, '日程面板必须渲染真实记录行');
    assert.match(schedule, /RecordRow\(\{/, '日程面板必须装配 RecordRow');
    const instances = PANE_SOURCE.get('InstancesPane');
    assert.match(instances, /ForEach\(\s*this\.views/, '远程面板必须渲染真实实例行');
    assert.match(instances, /this\.InstanceRow\(view\)/, '远程面板必须装配 InstanceRow');
  });

  // mod-app-instance-delete-in-row（old→new，收紧）：旧断言把三动作都算「面板真 body」；
  // 现在「打开」「删除」是两种模式的共用能力，「编辑」只在设置配置模式，分别钉住。
  test('L-19 远程 DSH 真 body：远程行 + 打开 + 删除（两种模式）+ 空态 + 播种；编辑只在设置模式', () => {
    const instances = PANE_RAW.get('InstancesPane');
    const readonly = readonlyRegions(instances);
    const config = configRegions(instances).join('\n');
    for (const token of [
      'instanceStore.ensureSeeded(', 'instanceStore.redacted()', 'instanceStore.lastProblem()',
      'ForEach(this.views', "label: '打开'", '还没有可管理的 DSH 实例'
    ]) {
      assert.ok(readonly.includes(token), `首页面板必须拥有 ${token}`);
    }
    for (const token of ["label: '编辑'"]) {
      assert.ok(config.includes(token), `配置模式必须拥有 ${token}`);
      assert.equal(readonly.includes(token), false, `首页面板不得渲染配置动作 ${token}`);
    }
    // mod-app-instance-delete-in-row（old→new，收紧）：旧断言钉「面板两种模式都没有删除
    // affordance，删除只在 pages/SettingsInstances」；该子页已删除，删除回到每行行尾 +
    // bindSheet 两步确认，所以旧禁令逐条反转成正向钉。
    for (const token of ["label: '删除'", 'instanceStore.remove(']) {
      assert.ok(instances.includes(token), `面板必须保留行尾删除，并真的调用 ${token}`);
    }
    // 仍然不许出现的旧形态：没有第二个删除方法、没有滑删、没有长按菜单。
    for (const token of ['this.deleteInstance(', 'swipeAction', 'longPress']) {
      assert.equal(instances.includes(token), false, `面板不得保留旧删除路径 / 滑删 / 长按 ${token}`);
    }
    // 旧断言把「删除入口在设置子页逐行存在」钉在已删除文件的标签字面量上；现在标签由纯模型
    // 给出、面板只渲染 plan，所以钉 deletePlanOf() + this.deletePlan.confirmLabel 是同一事实的
    // 等价正向断言（再钉模型字符串就是同一事实的第二份副本）。
    assert.match(instances, /deletePlanOf\(/, '确认文案必须来自纯模型 deletePlanOf()');
    assert.match(instances, /this\.deletePlan\.confirmLabel/, '确认键标签来自 deletePlan（不复制模型字符串）');
    // mod-instances-drop-local（old→new，收紧）：旧断言钉「删除分支排除本机、打开时按本机
    // 走参数缺省」；现在没有本机行——面板不得有 local 分支，打开时可拼 token。
    assert.equal(/LOCAL_INSTANCE_ID|localInstance\(/.test(instances), false, '面板不得有本机行分支');
    for (const stale of ['远程面板即将迁入', '实例列表与连接操作即将迁入', '本页暂不展示任何记录。']) {
      assert.equal(instances.includes(stale), false, `远程面板不得残留占位串「${stale}」`);
    }
    // 单一事实来源：路由页只装配面板，不复制正文；它是配置落点，必须显式打开模式。
    const route = stripComments(readFileSync(new URL('pages/Instances.ets', ETS_ROOT_URL), 'utf8'));
    assert.match(route, /InstancesPane\(\{/, 'pages/Instances 路由必须装配 InstancesPane');
    assert.match(route, /configurable: true/, '设置路由必须打开配置模式');
  });

  test('L-14 齿轮是出口不是第四个 section：三节顺序 + 分隔线 + SettingsRow', () => {
    const order = /SHELL_SECTION_ORDER: ShellSectionInfo\[\] = \[([\s\S]*?)\];/.exec(RAIL);
    assert.ok(order, '必须存在 SHELL_SECTION_ORDER 顺序表');
    const ids = [...order[1].matchAll(/SHELL_INFO_([A-Z_]+)/g)].map((match) => match[1]);
    assert.deepEqual(ids, ['LOCAL_DSH', 'SCHEDULE', 'INSTANCES'], '三节必须平级且顺序固定');
    assert.match(RAIL, /export type ShellSection = 'localDsh' \| 'schedule' \| 'instances';/);
    const build = blockAfter(RAIL, '\n  build() ');
    assert.match(build, /ForEach\(SHELL_SECTION_ORDER,[\s\S]{0,140}this\.SectionRow\(info\)/, '三节走同一份顺序表');
    assert.equal((build.match(/this\.SectionRow\(/g) ?? []).length, 1, '节行只经 ForEach，不手写第四个节行');
    assert.ok(build.indexOf('Divider()') > build.indexOf('ForEach(SHELL_SECTION_ORDER'), '齿轮行前必须有分隔线');
    assert.match(build, /this\.SettingsRow\(\)/, '页脚齿轮行必须渲染');
    assert.match(RAIL, /const SETTINGS_GLYPH: string = '⚙';/, '齿轮 glyph 与首页页头一致');
  });

  test('L-15 轨道尺寸令牌化：240 / 72 / 48，行高 ≥ TOUCH_MIN', () => {
    assert.match(RAIL, /const RAIL_WIDTH: number = 240;/);
    assert.match(RAIL, /const RAIL_COMPACT_WIDTH: number = 72;/);
    assert.match(RAIL, /const RAIL_ROW_HEIGHT: number = 48;/);
    assert.ok(48 >= 40, '行高 48 ≥ TOUCH_MIN 40');
    assert.match(RAIL, /TOUCH_MIN/, '轨道必须引用触控令牌');
    assert.match(RAIL, /\.height\(RAIL_ROW_HEIGHT\)/, '节行与齿轮行同高');
    assert.match(RAIL, /\.width\(this\.railWidth\(\)\)/, '轨宽由形态决定');
    assert.equal(/(?:#[0-9A-Fa-f]{3,8}|Color\.[A-Z]|rgba?\()/.test(RAIL), false, '轨道不得写裸色值');
  });

  test('L-16 覆盖层只在 root Stack：蒙层点按关闭 + 抽屉轨保持挂载', () => {
    const root = configuredBlockAfter(BUILD, STACK_MARKER);
    assert.match(root, /\.onClick\(\(\) => \{\s*\n\s*this\.drawerOpen = false;/, '点蒙层必须关抽屉');
    assert.match(root, /if \(this\.isCompact\(\)\) \{[\s\S]*?ShellRail\(\{[\s\S]*?\.visibility\(this\.drawerOpen \? Visibility\.Visible : Visibility\.None\)/,
      '抽屉轨以 Visibility.None 挂起，不 unmount');
    // 宽屏轨只在非 compact 渲染一次，抽屉轨只在 compact 渲染一次，二者互斥。
    assert.match(root, /if \(!this\.isCompact\(\)\) \{[\s\S]*?ShellRail\(\{/, '宽屏常驻轨分支');
    assert.equal((root.match(/ShellRail\(\{/g) ?? []).length, 2, '常驻轨 + 抽屉轨各一处装配');
  });

  test('L-17 入口翻转：EntryAbility 加载 pages/Home，pages/Index 仍是 fallback 路由', () => {
    assert.match(ENTRY_ABILITY, /loadContent\('pages\/Home'/, '启动页必须是外壳 Home');
    assert.equal(ENTRY_ABILITY.includes("loadContent('pages/Index'"), false, '入口不得再指向旧首页');
    assert.ok(MAIN_PAGES.src.includes('pages/Index'), 'main 清单必须保留 fallback 路由 pages/Index');
    assert.ok(HARMONY_PAGES.src.includes('pages/Index'), 'harmony 清单必须保留 fallback 路由 pages/Index');
    // mod-settings-root（old→new）：仍钉「入口是 Home、Index 是 fallback」，页数随四个设置子页计；
    // mod-app-instance-delete-in-row：删除实例子页移除后 main 12 / harmony 13（harmony 仍是超集）；
    // b64 P1a：harmony 多一页 LocalHost（内嵌宿主）→ harmony 14，main 不变（Android 无此页）；
    // b65：harmony 再加一页 LocalProvider（本机 DSH 模型）→ harmony 15，main 仍 12。
    assert.equal(MAIN_PAGES.src.length, 12, 'main 页面数应为 12（原 13 − 删除实例子页）');
    assert.equal(HARMONY_PAGES.src.length, 15,
      'harmony 页面数应为 15（main 超集 + Handwriting + LocalHost + LocalProvider）');
    assert.ok(HARMONY_PAGES.src.includes('pages/LocalHost'), 'harmony 清单必须登记内嵌宿主页 LocalHost');
    assert.ok(HARMONY_PAGES.src.includes('pages/LocalProvider'),
      'harmony 清单必须登记本机 DSH 模型页 LocalProvider（仅鸿蒙）');
  });

  test('L-18 日程真 body：SchedulePane 拥有两 tab / 搜索 / 汇总 / 撤销 / 加权列表', () => {
    const schedule = PANE_SOURCE.get('SchedulePane');
    for (const token of ['ModeTabs()', 'SearchFilterBar()', 'SummaryCard()', 'UndoBar()',
      'RecordList()', '当日全部日程', '未完成', "Button('新建')"]) {
      assert.ok(schedule.includes(token), `日程面板必须拥有 ${token}`);
    }
    const list = blockAfter(schedule, '\n  ListRows() {');
    assert.match(list, /List\(\) \{/, '列表区仍是 List');
    assert.match(list, /\.layoutWeight\(1\)/, '列表必须持有唯一吃余量的 layoutWeight(1)');
    assert.equal(/ChatEntries|openChats|ChatKind/.test(schedule.replace(/^\s*\*.*$/gm, '')), false,
      '日程面板不得保留被导航轨取代的两格入口（注释里的迁移说明不算）');
  });

  test('L-20 设置出口唯一（mod-settings-entry-dedupe）：恰好一处 Settings push 在 Home，rail 齿轮是唯一 UI 入口', () => {
    const sources = [['Home.ets', HOME], ['ShellRail.ets', RAIL], ...PANES.map((p) => [p.file, PANE_SOURCE.get(p.name)])];
    const hits = sources
      .filter(([, code]) => /pushUrl\(\{ url: 'pages\/Settings' \}\)/.test(code))
      .map(([name]) => name);
    assert.deepEqual(hits, ['Home.ets'],
      '正向断言：外壳 + 三面板中 Settings push 恰好一处、位于 Home.ets（rail 齿轮 → Home.openSettings）');
    for (const { name } of PANES) {
      assert.equal(/headerActionTwo|onHeaderActionTwo|⚙ 设置|private openSettings/.test(PANE_SOURCE.get(name)), false,
        `${name} 不得含有设置动作（唯一出口 = rail 齿轮）`);
    }
    // 齿轮是唯一 UI 入口：rail 声明 + 渲染 SettingsRow，Home 两处装配都接 openSettings。
    assert.match(RAIL, /const SETTINGS_GLYPH: string = '⚙';/);
    assert.match(RAIL, /this\.SettingsRow\(\)/, '齿轮行必须渲染');
    assert.equal((HOME.match(/onOpenSettings: \(\): void => \{\s*\n\s*this\.openSettings\(\);/g) ?? []).length, 2,
      '常驻轨与抽屉轨都把齿轮事件接到 openSettings');
    // 面板主操作必须 pane 专属，不能有设置动作。
    assert.match(PANE_SOURCE.get('SchedulePane'), /Button\('新建'\)/, '日程：新建');
    // mod-pane-header-nav-dedupe（old→new，收紧）：面板主操作仍 pane 专属，「添加实例」只在配置模式；
    // 只读页头没有跨节导航，云端对话分段只从 rail 进入。
    const instancesRaw = PANE_RAW.get('InstancesPane');
    assert.equal(/Text\('云端对话'\)|openChats|pages\/Chats/.test(instancesRaw), false,
      '远程 DSH（只读）：页头不得有跨节导航到云端对话');
    assert.match(configRegions(instancesRaw).join('\n'), /Text\('添加实例'\)/,
      '远程 DSH（设置模式）：添加实例');
    assert.match(PANE_SOURCE.get('LocalDshPane'), /发指令/, '本地 DSH：发指令（禁用并携带 typed 原因）');
    // mod-shell-cloud-chat-pane（b69 retarget，old→new，收紧）：合并面板已落真合并列表，
    // 旧「新建对话」假入口绝迹；新的唯一入口是「在电脑上新建会话」（b73 新标签）。
    assert.equal(/新建对话/.test(PANE_SOURCE.get('LocalDshPane')), false,
      '本地 DSH：旧「新建对话」禁用主操作绝迹');
    assert.match(PANE_SOURCE.get('LocalDshPane'), /label: '在电脑上新建会话'/,
      '本地 DSH：唯一新建入口是「在电脑上新建会话」');
    assert.equal(PANE_SOURCE.get('LocalDshPane').includes("label: '新建电脑端会话'"), false,
      '本地 DSH：不得残留旧「新建电脑端会话」标签');
  });

  // mod-pane-header-nav-dedupe（新增正向守卫）：跨节导航只在 rail；面板页头只放 pane 专属动作。
  test('L-21 四面板页头无跨节导航，换段只走 ShellRail.onSelect → Home.selectSection', () => {
    for (const { name } of PANES) {
      const code = PANE_SOURCE.get(name);
      assert.equal(/selectSection|SHELL_SECTION_[A-Z_]+|onSelect: \(next: ShellSection\)/.test(code), false,
        `${name} 不得在页头 / 面板里切段`);
      assert.equal(/pushUrl\(\{\s*url:\s*'pages\/(Chats|Home)'/.test(code), false,
        `${name} 不得 push 跨节目标页 pages/Chats / pages/Home`);
    }
    const header = blockAfter(PANE_RAW.get('InstancesPane'), '\n  Header() ');
    const readonlyHeader = readonlyRegions(header);
    assert.equal(/Text\('云端对话'\)|openChats|pages\/Chats/.test(header), false,
      '实例面板页头不得有云端对话跨节桥接');
    assert.equal((readonlyHeader.match(/Text\(/g) ?? []).length, 1, '只读页头只有标题');
    assert.equal(/onClick\(/.test(readonlyHeader), false, '只读页头无点击动作');
    assert.match(configRegions(PANE_RAW.get('InstancesPane')).join('\n'), /Text\('添加实例'\)/,
      '配置页头只有 pane 专属「添加实例」');
    assert.match(HOME, /private selectSection\(section: ShellSection\)/, '外壳拥有唯一选段入口');
    assert.equal((HOME.match(/onSelect: \(next: ShellSection\)/g) ?? []).length, 2,
      '常驻轨与抽屉轨都把选段回传给外壳');
    assert.match(RAIL, /onSelect: \(section: ShellSection\) => void/, 'rail 只发 onSelect');
  });

  // mod-shell-cloud-chat-pane（b69 retarget）：合并面板真列表复用 chatStore/chatList、四态、只读详情、零 RPC / 零配置。
  test('L-22 本地 DSH 合并面板落真：复用 chatStore/chatList、四态、只读详情、零 RPC / 零配置', () => {
    const cloud = PANE_SOURCE.get('LocalDshPane');
    const raw = PANE_RAW.get('LocalDshPane');
    const body = paneBody('LocalDshPane');
    for (const token of [
      'chatStore.prepare(', 'chatStore.listChats()', 'ChatListResult', 'sortChats(',
      'chatSummaryLine(item)', 'ForEach(', 'LoadingState(', 'ErrorState(',
      'EmptyState(', 'showAction: false', 'const EMPTY_LOCAL_DSH_TITLE', 'const EMPTY_LOCAL_DSH_DETAIL'
    ]) {
      assert.ok(raw.includes(token), `合并面板必须拥有 ${token}`);
    }
    assert.equal(/filterBySegment\(/.test(cloud), false, '合并面板不按分段过滤（chat + dots 一次展示）');
    assert.match(cloud, /sortChats\(result\.entries, 'updated'\)/, '合并列表按更新时间倒序排序全部准入会话');
    assert.equal(/JSON\.parse|readTextSync|syncController|pullNow|TextInput\(|pages\/Settings/.test(cloud), false,
      '合并面板不得自建解析 / RPC / 配置入口');
    assert.match(cloud, /@Prop deepLinkId: string = '';/, '深链 prop 不变');
    assert.match(cloud, /@Prop active: boolean = true;/, 'active prop 不变');
    assert.match(cloud, /\.visibility\(this\.active \? Visibility\.Visible : Visibility\.Hidden\)/,
      'Visible/Hidden 保活不变');
    assert.match(raw, /router\.pushUrl\(\{ url: 'pages\/ChatDetail', params: params \}\)/, '只 push 只读详情');
    assert.equal(/pushUrl/.test(body), false, '渲染树无跨节跳转');
  });

  // mod-shell-dots-pane（b69 retarget）：合并面板的入口 / 新建 / 数据源 / props / 保活 / 只读路由守卫。
  test('L-23 合并面板落真：唯一宿主入口 + 唯一新建电脑端会话 + 合并列表 + 单一 aboutToAppear', () => {
    const dots = PANE_SOURCE.get('LocalDshPane');
    const raw = PANE_RAW.get('LocalDshPane');
    const body = paneBody('LocalDshPane');
    for (const token of [
      'chatStore.prepare(', 'chatStore.listChats()', 'ChatListResult', 'sortChats(',
      'chatSummaryLine(item)', 'ForEach(', 'LoadingState(', 'ErrorState(',
      'EmptyState(', 'showAction: false', 'const EMPTY_LOCAL_DSH_TITLE', 'const EMPTY_LOCAL_DSH_DETAIL',
      "label: '打开本机 DSH'", "label: '在电脑上新建会话'", "Text('同步会话（只读）')",
      "Text('本机 DSH')", "@StorageLink('embeddedHost.statusLine')"
    ]) {
      assert.ok(raw.includes(token), `合并面板必须拥有 ${token}`);
    }
    assert.equal(/filterBySegment\(/.test(dots), false, '合并列表不按分段过滤');
    assert.equal(/JSON\.parse\(|readTextSync\(|syncController|pullNow|TextInput\(|pages\/Settings/.test(dots), false,
      '合并面板不得自建解析 / RPC / 配置 / 输入框');
    assert.match(dots, /@Prop deepLinkId: string = '';/, '深链 prop 不变');
    assert.match(dots, /@Prop active: boolean = true;/, 'active prop 不变');
    assert.match(dots, /\.visibility\(this\.active \? Visibility\.Visible : Visibility\.Hidden\)/, 'Hidden 保活不变');
    assert.match(body, /^\s*Scroll\(\) \{/, '合并面板自带唯一 Scroll（竖屏 / 横屏共用）');
    assert.equal((dots.match(/aboutToAppear\(/g) ?? []).length, 1, '只读一次：只有一个 aboutToAppear');
    assert.equal(/onPageShow\(|setInterval\(|setTimeout\(/.test(dots), false, '无 onPageShow / 定时器');
    for (const token of ['this.LoadingHint()', 'this.EmptyChats()', 'this.ErrorBlock()', 'this.ChatList()']) {
      assert.ok(body.includes(token), `必须渲染 ${token}`);
    }
    assert.match(raw, /router\.pushUrl\(\{ url: 'pages\/ChatDetail', params: params \}\)/, '只 push 只读详情');
    assert.equal(/pushUrl/.test(body), false, '渲染树无跨节跳转');
  });

  // mod-dots-readonly（b69 retarget）：授权行只读 sourcing + 渲染原因 + 新副标题 + 零 mutation（随合并保留）。
  test('L-24 合并面板只读授权行来自 instanceGrantStore；原因渲染在 Text；旧副标题绝迹；无 grant/revoke/prompt', () => {
    const raw = PANE_RAW.get('LocalDshPane');
    const code = PANE_SOURCE.get('LocalDshPane');
    const body = paneBody('LocalDshPane');
    assert.match(raw, /import \{ instanceGrantStore \} from '\.\.\/\.\.\/services\/instanceGrantStore';/);
    assert.match(code, /instanceGrantStore\.lastProblem\(\)/, '坏信封 typed problem 读取');
    assert.match(code, /instanceGrantStore\.redacted\(nowMs\)/, '只读 redacted 视图');
    assert.match(body, /Text\(this\.grantLine\)/, '授权行是渲染文案');
    assert.ok(code.includes('未授权 / 未知'), 'fail-closed 状态文案');
    assert.match(body, /Text\(`发指令（\$\{this\.refusalReason\}）`\)/, '禁用原因在 Text 上');
    assert.match(code, /placeholderRefusalReason\(\{/, '原因来自 COMMAND_WORDING 映射而非手写');
    assert.equal(raw.includes(OLD_DOTS_SUBTITLE), false, '旧过度承诺副标题全文绝迹');
    assert.ok(code.includes(`const PANE_SUBTITLE: string = '${DOTS_SUBTITLE}';`));
    assert.match(body, /Text\(PANE_SUBTITLE\)/, '新副标题渲染');
    for (const api of ['instanceGrantStore.upsert(', 'instanceGrantStore.revoke(', 'upsertGrant(',
      'revokeGrant(', 'session.prompt(', 'sessionPrompt(']) {
      assert.equal(code.includes(api), false, `只读面板不得调用 ${api}`);
    }
  });

  // mod-home-list-instant-refresh（新增正向守卫，旧 L-01..L-24 一条未删）：
  // shell 路由下只有 Home 拿得到 onPageShow，必须把 show 信号转给日程面板，
  // 否则新建记录要等用户切 tab 才显示（用户反馈的安装版 1000006 行为）。
  test('L-25 Home.onPageShow 把 show tick 转给日程面板（新建后即时可见）', () => {
    assert.match(HOME, /@State scheduleShowTick: number = 0;/, 'Home 必须持有单调递增的 show tick');
    const show = blockAfter(HOME, '\n  onPageShow(');
    assert.match(show, /this\.scheduleShowTick = this\.scheduleShowTick \+ 1;/,
      'onPageShow 必须推进 tick（不替面板读盘 / 改筛选）');
    assert.equal(/setInterval|setTimeout/.test(show), false, 'show 信号不得用定时器 / 轮询伪造');
    assert.match(HOME, /SchedulePane\(\{[\s\S]{0,240}showTick: this\.scheduleShowTick/,
      'SchedulePane 必须收到 show tick');
    assert.equal((HOME.match(/showTick: this\.scheduleShowTick/g) ?? []).length, 1,
      'show tick 只能装配给日程面板一处');
  });

  // mod-home-global-refresh（新增正向守卫，旧 L-01..L-25 一条未删）：
  // 全局下拉是外壳唯一的 Refresh 容器；它必须包住竖屏/横屏两种形态，且外壳下拉路径零 toast。
  test('L-26 外壳 owns 唯一全局 Refresh 容器，包住两种朝向，下拉只转交单飞协调器', () => {
    assert.equal((HOME.match(/Refresh\(\{ refreshing: \$\$this\.globalRefreshing \}\)/g) ?? []).length, 1,
      '外壳只能有一个全局 Refresh 容器');
    const build = blockAfter(HOME, '\n  build() ');
    assert.match(build, /^\s*Refresh\(\{ refreshing: \$\$this\.globalRefreshing \}\)/,
      'Refresh 必须是 build() 的最外层容器');
    assert.match(build, /if \(!this\.isCompact\(\)\)[\s\S]*?ShellRail\(\{/,
      '宽屏常驻轨仍在 Refresh 内');
    assert.match(build, /if \(this\.isCompact\(\)\)[\s\S]*?ShellRail\(\{/,
      'compact 抽屉轨仍在 Refresh 内');
    assert.match(build, /this\.onGlobalPull\(\)/, '下拉手势只转交外壳入口');
    const pull = blockAfter(HOME, '\n  private async onGlobalPull(');
    // mod-sync-silence-phase-b：仍是单飞协调器，只多带 pull 触发名给 leader 日志。
    assert.match(pull, /globalRefreshCoordinator\.runOnce\(undefined, 'pull'\)/, '外壳入口走单飞协调器');
    assert.equal(/promptAction|showToast/.test(pull), false, '下拉失败不得在外壳弹 toast');
  });
});
