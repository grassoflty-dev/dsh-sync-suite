import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { matchBrace, stripComments } from './helpers/etsSource.mjs';

const ETS = new URL('../../entry/src/main/ets/', import.meta.url);
const schedule = { source: stripComments(readFileSync(new URL('pages/panes/SchedulePane.ets', ETS), 'utf8')) };
function blockAfter(source, marker) {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `找不到 ${marker}`);
  const brace = source.indexOf('{', at);
  assert.notEqual(brace, -1, `${marker} 后面没有花括号`);
  const [start, end] = matchBrace(source, brace);
  return source.slice(start + 1, end - 1);
}
function columnWithAttributesBefore(body, index) {
  const at = body.lastIndexOf('Column() {', index);
  assert.ok(at >= 0, '目标调用之前必须有一个 Column() 包裹层');
  const [start, end] = matchBrace(body, body.indexOf('{', at));
  let tailEnd = end;
  let cursor = end;
  while (cursor < body.length) {
    const nl = body.indexOf('\n', cursor);
    if (nl === -1) {
      break;
    }
    const lineStart = nl + 1;
    const nextNl = body.indexOf('\n', lineStart);
    const line = body.slice(lineStart, nextNl === -1 ? body.length : nextNl).trimStart();
    if (!line.startsWith('.')) {
      break;
    }
    tailEnd = nextNl === -1 ? body.length : nextNl;
    cursor = tailEnd;
  }
  return body.slice(start, tailEnd);
}
describe('日程面板布局与刷新', () =>
{
  test('P-04 日程记录 List 自带 layoutWeight(1)（横屏零高度修复不回退）', () => {
    const rows = blockAfter(schedule.source, '\n  ListRows() ');
    assert.match(rows, /List\(\)\s*\{/, '列表行必须由 List 承载');
    assert.match(rows, /\.layoutWeight\(1\)/, '记录 List 必须持有 layoutWeight(1)，拿到余量');
    assert.equal(/\.height\(\s*\d+(\.\d+)?\s*\)/.test(rows), false, '记录 List 不得写死 vp 高度');
    assert.match(rows, /ForEach\(\s*this\.visibleRecords/, '列表源必须是真实记录');
    assert.match(rows, /RecordRow\(\{/, '列表行装配 RecordRow');
  });

  test('P-05 日历和汇总共用限高滚动区，列表与操作栏独立', () =>
  {
    const card = blockAfter(schedule.source, '\n  SummaryCard()');

    assert.doesNotMatch(card, /Scroll\(\)/);
    for (const name of ['CompactBody', 'WideBody'])
    {
      const body = blockAfter(schedule.source, '\n  ' + name + '() ');
      const tools = blockAfter(body, 'Scroll()');

      assert.match(tools, /this\.SummaryCard\(\)/);
      assert.match(tools, /this\.ScopeBar\(\)/);
      assert.doesNotMatch(tools, /this\.DateBlock\(\)/);
      assert.doesNotMatch(tools, /this\.(PrimaryAction|RefreshableList)\(\)/);
      assert.match(body, /maxHeight: '44%'/);
    }
  });

  test('P-06 两个断点都经同一个共享 Refresh 包装，列表包在加权 Column 里，SummaryCard 永远是其兄弟', () => {
    // 共享包装是唯一渲染 RecordList 的地方：竖屏 CompactBody 与横屏 WideBody 都必须调用它。
    const shared = blockAfter(schedule.source, '\n  RefreshableList() ');
    assert.match(shared, /this\.RecordList\(\)/, '共享包装必须渲染列表');
    assert.match(shared, /Refresh\(\{ refreshing: \$\$this\.refreshing \}\)/, '共享包装必须包 Refresh');
    assert.match(shared, /this\.onPullRefresh\(\)/, '共享包装复用同一 pull handler');
    assert.equal((shared.match(/this\.refreshing = false/g) || []).length, 2, '成功与失败都复位转圈');
    for (const builder of ['CompactBody', 'WideBody']) {
      const body = blockAfter(schedule.source, `\n  ${builder}() `);
      assert.equal((body.match(/this\.RefreshableList\(\)/g) || []).length, 1,
        `${builder} 必须且只能调用一次共享 Refresh 包装`);
      assert.doesNotMatch(body, /this\.RecordList\(\)/, `${builder} 不得绕过共享包装直接渲染列表`);
      assert.doesNotMatch(body, /Refresh\(\{/, `${builder} 不得内联第二套 Refresh`);
      const listAt = body.indexOf('this.RefreshableList()');
      assert.ok(listAt >= 0, `${builder} 必须渲染刷新列表`);
      const wrapper = columnWithAttributesBefore(body, listAt);
      assert.match(wrapper, /this\.RefreshableList\(\)/, `${builder} 的列表包裹层必须直接包含共享包装`);
      assert.match(wrapper, /\.layoutWeight\(1\)/, `${builder} 的列表包裹层必须吃余量`);
      assert.equal(/\.height\(\s*\d+(\.\d+)?\s*\)/.test(wrapper), false,
        `${builder} 的列表包裹层不得固定高度（否则列表被饿死）`);
      const wrapperAt = body.lastIndexOf('Column() {', listAt);
      const summaryAt = body.lastIndexOf('this.SummaryCard()', listAt);
      assert.ok(summaryAt >= 0 && summaryAt < wrapperAt, `${builder} 必须先渲染 SummaryCard 兄弟`);
    }
  });
  test('P-27 日程面板 show → reload → re-derive 链路（新建即时可见）', () => {
    assert.match(schedule.source, /@Prop @Watch\('onShowTick'\) showTick: number = 0;/,
      '日程面板必须声明 @Watch 的 showTick');
    const watcher = blockAfter(schedule.source, '\n  onShowTick(): void');

    assert.match(watcher, /widgetStore\.request\(\);[\s\S]+this\.openWidget\(\);/);
    assert.match(watcher, /this\.onPageShow\(\);/, 'watcher 必须复用原保存返回入口');
    assert.equal(/setInterval|setTimeout/.test(watcher), false, 'watcher 不得引入定时器');
    const onShow = blockAfter(schedule.source, '\n  onPageShow(): void ');
    assert.match(onShow, /this\.consumeSavedMarker\(\)[\s\S]{0,200}this\.reload\(\)/,
      '保存返回必须先消费标记再重读列表');
    const reload = blockAfter(schedule.source, '\n  private reload(): void');
    assert.match(reload, /this\.refreshQuery\(\);/, 'reload 必须重算 derive');
    const refresh = blockAfter(schedule.source, '\n  private refreshQuery(): void ');
    assert.match(refresh, /this\.visibleRecords = applyQuery\(this\.records, filter\);/,
      'visibleRecords 必须由当前 records + 当前 filter 派生');
    assert.match(schedule.source, /ForEach\(\s*this\.visibleRecords/, '列表必须渲染派生后的 visibleRecords');
  });
  test('P-28 全局刷新后重读本机日程和同步状态', () =>
  {
    for (const name of ['SchedulePane']) {
      const p = schedule;
      assert.match(p.source, /@Prop @Watch\('onGlobalRefreshTick'\) globalRefreshTick: number = 0;/,
        `${name} 必须暴露 @Watch 读回 tick`);
      const watcher = blockAfter(p.source, '\n  onGlobalRefreshTick(): void ');
      assert.match(watcher, /this\.reload\(\)/, `${name} 读回只重读本面板数据源`);
      assert.equal(/runConfiguredCycle|syncController|pullNow|showToast/.test(watcher), false,
        `${name} 读回不得重跑周期 / 弹 toast`);
    }
    assert.match(schedule.source, /@Prop @Watch\('onStatusRefreshTick'\) statusRefreshTick: number = 0;/);
    const statusWatcher = blockAfter(schedule.source, '\n  onStatusRefreshTick(): void ');
    assert.match(statusWatcher, /syncStatusStore\.snapshot\(\)/,
      '状态行在周期结果落进 store 之后才重读（status last）');
    const pull = blockAfter(schedule.source, '\n  private async onPullRefresh(');
    assert.match(pull, /globalRefreshCoordinator\.runOnce\(\{/, '面板自己的下拉也必须走同一把闸');
    assert.equal(/promptAction|showToast/.test(pull), false, '面板下拉失败不弹第二处 toast');
  });
});
