import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, source } from './pageFixture.mjs';

const pane = source('pages/panes/SchedulePane');
const FIRST_DATE = '0001-01-01';
const LAST_DATE = '9999-12-31';
const today = '2028-02-29';

/** 运行真实组件中的选择器分支与回调，使用合成日期和时间线，不创建应用存储。 */
function setup()
{
  const page = fixture(source('pages/Home'), ['onBackPress'], {});
  const buttons = new Map();
  const errors = [];
  const groups = [{ id: 'a', name: '周会', revision: 'r1' }, { id: 'b', name: '阅读' }];
  const ui = { reloads: 0, month: null, colors: new Map() };
  const methods = ['aboutToAppear', 'openDates', 'dateLabel', 'chooseDateMode', 'cancelRange', 'beginRange',
    'pickBoundary', 'applyRange', 'pickDate', 'shiftDate', 'goToday', 'allDates', 'weekdayLabel',
    'loadTimelines', 'startRename', 'closeTimelinePicker', 'selectTimeline', 'activeTimelineId', 'historyView',
    'toggleSearch', 'dismissScope', 'changeDestination', 'resetFilters', 'openTimeline',
    'ScopeBar', 'DateChoice', 'DateBlock', 'rangePicker'];
  const chain = label =>
  {
    const node = new Proxy({}, {
      get(_target, key)
      {

        return value =>
        {
          if (label && (key === 'fontColor' || key === 'backgroundColor'))
          {
            ui.colors.set(label + '/' + key, value);
          }
          if (key === 'onClick')
          {
            buttons.set(label, value);
          }

          return node;
        };
      }
    });

    return node;
  };
  const home = fixture(pane.replace(/}\n(\s*)\./g, '}\n$1container.'), methods, {
    FIRST_DATE, LAST_DATE, lastSpace: () => 'space', getContext: () => undefined,
    timelineGroups: { list: () => groups }, timelineStore: { readAll: () => [] },
    timelineProgress: () => ({}), inSpace: rows => rows, timelineLabel: (_, id) => groups.find(g => g.id === id).name,
    dateFromKey: value => new Date(value + 'T12:00:00Z'),
    Date: class extends Date
    {
      constructor()
      {
        super(today + 'T12:00:00Z');
      }
    },
    localDateKey: date => date.toISOString().slice(0, 10),
    validDueDate: (from, to) => from <= to, promptAction: { showToast: item => errors.push(item.message) },
    Row: () => chain(''), Column: () => chain(''), Divider: () => chain(''), Scroll: () => chain(''),
    MonthCalendar: options => ui.month = options, container: chain(''), Text: chain, Button: chain,
    FontWeight: {}, TextOverflow: {}, TextAlign: {}, FlexAlign: {}, Alignment: {}, Visibility: {},
    BarState: {}, CORNER: {}, TYPE: {}, SPACING: {}, DIVIDER: 1, TOUCH_MIN: 40, PRIMARY_HEIGHT: 48, $r: key => key
  });
  const render = () =>
  {
    ui.month = null;
    buttons.clear();
    ui.colors.clear();
    if (home.showDatePicker)
    {
      home.DateBlock();
    }
    else if (!home.showTimelines)
    {
      home.ScopeBar();
    }

    return [...buttons.keys()];
  };
  const tap = label =>
  {
    const action = buttons.get(label);

    assert.ok(action, '未渲染按钮 ' + label);
    action();

    return render();
  };

  Object.assign(home, {
    ready: true, tab: 'today', timelineId: '', selectedDate: today, rangeStart: '', rangeEnd: '', rangePage: 0,
    draftFrom: '', draftTo: '', groups, showTimelines: false, showDatePicker: false, rangePicking: false,
    paneMode: 'empty', hasActiveFilter: false, searchVisible: false,
    bindBack: handler => page.dismissScope = handler, bootstrap: () => undefined,
    loadSummary: () => undefined, reload: () => ui.reloads++, refreshQuery: () => undefined,
    scopeButton: (label, fn) => buttons.set(label, fn), rangeField: () => undefined
  });
  home.aboutToAppear();

  return { home, page, errors, render, tap, ui };
}

test('常态只有一个日期、一个时间线和一个搜索入口，选日不呈现其他方式或时间线控件', () =>
{
  const { home, render, tap, ui } = setup();
  const initial = render();
  const daily = tap(initial[0]);

  assert.deepEqual(initial, ['02-29 周二 ▾', '全部时间线 ▾', '搜索']);
  assert.deepEqual(daily, ['指定日期 ▾', '关闭', '前一天', '今天', '后一天']);
  assert.equal(ui.month.showFooter, false);
  assert.equal(ui.month.value, today);
  tap('后一天');
  assert.equal(home.selectedDate, '2028-03-01');
  tap(render()[0]);
  tap('前一天');
  assert.equal(home.selectedDate, today);
  tap(render()[0]);
  ui.month.onPick('2028-03-18');
  assert.equal(home.showDatePicker, false);
  assert.equal(home.selectedDate, '2028-03-18');
  assert.equal(home.tab, 'today');
});

test('日期方式切换及系统返回不提交草稿，范围校验、同日、所有日期和今天均走原列表', () =>
{
  const { home, page, errors, render, tap, ui } = setup();

  tap(render()[0]);
  tap('指定日期 ▾');
  assert.equal(page.onBackPress(), true);
  assert.equal(home.showDatePicker, true);
  assert.equal(home.dateMenu, false);
  render();
  tap('指定日期 ▾');
  assert.deepEqual(tap('时间范围'), ['时间范围 ▾', '关闭', '应用范围']);
  ui.month.onPick('2028-03-05');
  render();
  ui.month.onPick('2028-03-02');
  tap('应用范围');
  assert.equal(errors.length, 1);
  assert.equal(home.showDatePicker, true);
  assert.equal(ui.reloads, 0);
  ui.month.onPick('2028-03-12');
  tap('应用范围');
  assert.equal(home.dateLabel(), '03-05 至 03-12');
  tap(render()[0]);
  ui.month.onPick('2028-02-25');
  assert.equal(page.onBackPress(), true);
  assert.equal(home.rangeStart, '2028-03-05');
  assert.equal(home.rangeEnd, '2028-03-12');
  tap(render()[0]);
  tap('时间范围 ▾');
  tap('所有日期');
  assert.equal(home.allDates(), true);
  tap(render()[0]);
  tap('今天');
  assert.equal(home.selectedDate, today);
  assert.equal(home.rangeStart, '');
  tap(render()[0]);
  tap('指定日期 ▾');
  tap('时间范围');
  ui.month.onPick('2028-03-07');
  tap('应用范围');
  assert.equal(home.selectedDate, '2028-03-07');
  assert.equal(home.rangeEnd, '');
  assert.equal(page.onBackPress(), false);
});

test('选择器互斥，先选时间线再选日或范围均保留另一条件，关闭和返回不丢编辑草稿', () =>
{
  const { home, render, tap, ui, page } = setup();

  render();
  assert.deepEqual(tap('全部时间线 ▾'), []);
  assert.equal(home.showTimelines, true);
  home.selectTimeline('a');
  assert.equal(home.selectedDate, today);
  tap(render()[0]);
  ui.month.onPick('2028-03-08');
  assert.equal(home.activeTimelineId(), 'a');
  tap(render()[0]);
  tap('指定日期 ▾');
  tap('时间范围');
  ui.month.onPick('2028-03-01');
  render();
  ui.month.onPick('2028-03-31');
  tap('应用范围');
  tap('周会 ▾');
  home.selectTimeline('b');
  assert.equal(home.rangeStart, '2028-03-01');
  assert.equal(home.rangeEnd, '2028-03-31');
  assert.equal(home.activeTimelineId(), 'b');
  home.paneMode = 'editor';
  home.editorDirty = true;
  home.editorSession = 7;
  home.openDates();
  home.loadTimelines();
  assert.equal(home.showDatePicker, false);
  home.startRename();
  assert.equal(page.onBackPress(), true);
  assert.equal(home.renaming, false);
  assert.equal(home.showTimelines, true);
  assert.equal(page.onBackPress(), true);
  assert.equal(home.paneMode, 'editor');
  assert.equal(home.editorDirty, true);
  assert.equal(home.editorSession, 7);
  home.openTimeline('a');
  assert.equal(home.historyView(), true);
  home.selectTimeline('');
  assert.equal(home.allDates(), true);
  assert.equal(home.activeTimelineId(), '');
});

test('收起搜索不清空条件；应用中、清除和未完成入口状态相互独立', () =>
{
  const { home, render, tap, page } = setup();

  render();
  tap('搜索');
  home.queryText = '会议';
  home.authorFilter = '小林';
  home.hasActiveFilter = true;
  home.showAuthors = true;
  assert.equal(page.onBackPress(), true);
  assert.equal(home.showAuthors, false);
  assert.equal(home.searchVisible, true);
  assert.equal(page.onBackPress(), true);
  assert.equal(home.searchVisible, false);
  assert.equal(home.queryText, '会议');
  assert.equal(home.authorFilter, '小林');
  assert.ok(render().includes('筛选中'));
  tap('筛选中');
  home.resetFilters();
  assert.equal(home.queryText + home.authorFilter, '');
  home.changeDestination('pending');
  assert.equal(home.tab, 'pending');
  assert.equal(home.activeTimelineId(), '');
  assert.match(pane, /if \(this\.showDatePicker\)[\s\S]+this\.DateBlock\(\)[\s\S]+else if \(this\.showTimelines\)/);
  assert.match(source('components/PageLayout'), /accessibilityLevel\(this\.pickerOpen \? 'no-hide-descendants'/);
});

test('日期和时间线的强调色只跟随各自筛选条件，清空后恢复中性样式', () =>
{
  const { home, render, ui } = setup();
  const read = (slot, property = 'fontColor') => ui.colors.get(render()[slot] + '/' + property);

  assert.equal(read(0), 'app.color.brand');
  assert.equal(read(1), 'app.color.text_secondary');
  home.selectTimeline('a');
  assert.equal(read(1), 'app.color.timeline');
  assert.equal(read(1, 'backgroundColor'), 'app.color.timeline_soft');
  home.rangeStart = today;
  home.rangeEnd = '2028-03-01';
  assert.equal(read(0, 'backgroundColor'), 'app.color.brand_soft');
  assert.equal(read(1), 'app.color.timeline');
  home.rangeStart = FIRST_DATE;
  home.rangeEnd = LAST_DATE;
  assert.equal(read(0), 'app.color.text_secondary');
  assert.equal(read(0, 'backgroundColor'), 'app.color.surface');
  assert.equal(read(1), 'app.color.timeline');
  home.selectTimeline('');
  assert.equal(read(1), 'app.color.text_secondary');
  assert.equal(read(1, 'backgroundColor'), 'app.color.surface');
});
