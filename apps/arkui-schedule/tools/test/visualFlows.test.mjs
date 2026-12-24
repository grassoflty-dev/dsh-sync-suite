import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { source, fixture } from './pageFixture.mjs';
import { requireOverlayRestored } from './guard.mjs';
import { TYPE, LEADING, pageMetrics } from '../.build/common/visual.js';
import { DEFAULT_SPACE, spaceOf } from '../.build/model/timelineGroups.js';
import { contrastRatio } from '../.build/model/theme.js';
import {
  resolveBreakpoint, isLandscapeSize, isMasterDetailWidth, masterPaneWidth,
  SPACING, TOUCH_MIN, DIVIDER
} from '../.build/common/uiTokens.js';

requireOverlayRestored('visualFlows.test.mjs');

const pane = source('pages/panes/SchedulePane');
const editor = source('components/RecordEditorView');
const chooser = source('components/TimelineChooser');
const edit = source('pages/Edit');

function size(name)
{
  const found = pane.match(new RegExp('const ' + name + ': number = (\\d+);'));

  assert.ok(found, name);

  return Number(found[1]);
}

test('实际页面宽度决定底栏、顶栏、侧栏和双栏，不因横屏或键盘压缩高度而丢失空间', () =>
{
  const page = fixture(source('components/PageLayout'), ['toVp', 'applyArea'],
    { pageMetrics, resolveBreakpoint, isLandscapeSize });
  const home = fixture(pane, ['railVisible', 'bottomNavigation'],
    { NAV_TOP_THRESHOLD: size('NAV_TOP_THRESHOLD'), NAV_RAIL_THRESHOLD: size('NAV_RAIL_THRESHOLD') });
  const widths = [320, 375, 400, 599, 631, 632, 839, 887, 888, 1071, 1072, 1280, 1440];

  page.metrics = pageMetrics(0, 0);
  page.onBreakpointChange = (bp, usable) =>
  {
    home.contentWidth = usable;
  };
  for (const width of widths)
  {
    for (const height of [320, 740, 1280])
    {
      const inset = pageMetrics(width, height).inset;
      const available = width - 2 * inset;

      page.onBack = null;
      page.applyArea({ width: String(width), height });
      assert.equal(home.contentWidth, available);
      assert.equal(page.metrics.shortWindow, height < 480);
      assert.equal(home.bottomNavigation(), available < 600);
      assert.equal(home.railVisible(), available >= 1024);
      assert.ok(available / 3 >= TOUCH_MIN);
      if (isMasterDetailWidth(available))
      {
        const rail = home.railVisible() ? size('NAV_RAIL_WIDTH') + SPACING.md : 0;
        const right = available - masterPaneWidth(available) - 2 * SPACING.md - DIVIDER - rail;

        assert.ok(right >= 360, '详情最小宽度 ' + width);
      }
      page.onBack = () => {};
      page.applyArea({ width, height });
      assert.ok(home.contentWidth >= 296 && home.contentWidth <= 761);
    }
  }
  assert.match(editor, /Scroll\(\)[\s\S]*?\.layoutWeight\(1\)\s*\.width\('100%'\)\s*\.scrollBar\(BarState.Auto\)[\s\S]*?保存修改/);
  assert.match(editor, /\.defaultFocus\(this.autoFocusTitle && this.recordId.length === 0 && this.title.trim\(\).length === 0\)/);
  assert.match(editor, /this\.showTimelines = false;\s*this\.showDatePicker = !this\.showDatePicker/);
  assert.match(editor, /if \(this\.showTimelines\)\s*\{\s*this\.showDatePicker = false/);
});

test('正文与辅助文字在明暗分区均可读，标题和正文按语义区分行距', () =>
{
  const text = ['text_primary', 'text_secondary', 'accent', 'brand'];
  const surfaces = ['page_background', 'surface', 'section_fill', 'field_fill', 'surface_raised'];

  assert.ok(TYPE.display > TYPE.heading && TYPE.heading > TYPE.section && TYPE.section > TYPE.body);
  assert.ok(TYPE.body >= 16 && TYPE.meta >= 14);
  for (const role of Object.keys(TYPE))
  {
    assert.ok(LEADING[role] >= TYPE[role] * 1.3, role);
  }
  for (const mode of ['base', 'dark'])
  {
    const file = new URL('../../entry/src/main/resources/' + mode + '/element/color.json', import.meta.url);
    const colors = JSON.parse(readFileSync(file, 'utf8')).color;
    const lookup = Object.fromEntries(colors.map(item => [item.name, item.value]));
    const pairs = text.flatMap(fg => surfaces.map(bg => [fg, bg])).concat([
      ['brand', 'brand_soft'], ['text_inverse', 'brand_solid'], ['accent', 'accent_soft'],
      ['danger', 'surface'], ['warning', 'warning_soft'], ['text_secondary', 'control_fill']
    ]);

    assert.notEqual(lookup.page_background, lookup.surface);
    assert.notEqual(lookup.page_background, lookup.section_fill);
    for (const [fg, bg] of pairs)
    {
      const ratio = contrastRatio(lookup[fg], lookup[bg]);

      assert.ok(ratio >= 4.5, [mode, fg, bg, ratio].join(' '));
    }
  }
});

test('跨日浏览保留新建日期，未完成不预填时间线，返回全部恢复选择', () =>
{
  const events = [];
  const router = { pushUrl: async call => events.push([call.url, call.params.date, call.params.timelineId]) };
  const home = fixture(pane, ['changeDestination', 'pickDate', 'selectTimeline', 'activeTimelineId', 'openNew'], { router });

  home.reload = () => events.push(home.tab);
  home.loadSummary = () => events.push(home.selectedDate);
  home.pickDate('2027-03-29');
  home.showAuthors = true;
  home.showDatePicker = true;
  home.changeDestination('today');
  assert.equal(home.showDatePicker, false);
  assert.equal(home.showAuthors, false);
  home.selectTimeline('sample');
  home.openNew();
  home.changeDestination('pending');
  home.openNew();
  home.changeDestination('today');
  home.openNew();
  home.selectTimeline('');
  home.openNew();
  assert.deepEqual(events, [
    'today', '2027-03-29', 'today', '2027-03-29', 'today', ['pages/Edit', '2027-03-29', 'sample'],
    'pending', ['pages/Edit', '2027-03-29', ''], 'today', '2027-03-29', ['pages/Edit', '2027-03-29', 'sample'],
    'today', ['pages/Edit', '2027-03-29', '']
  ]);
});

test('选择、创建和清除时间线，遇到同名条目不自动归类或重复写入', () =>
{
  const events = [];
  const spaceId = 'e'.repeat(32);
  const groups = [{ id: 'a', name: '计划', spaceId }, { id: 'old', name: '计划' }, { id: 'other', name: '新任务' }];
  const picker = fixture(chooser, ['matches', 'exactMatches', 'create'], {
    spaceOf,
    timelineGroups: {
      create(name, owner)
      {
        assert.equal(owner, spaceId);

        return { id: 'b', name, spaceId: owner };
      }
    },
    recordWriter: { triggerSync: () => events.push('sync') }
  });
  const form = fixture(editor, ['selectTimeline', 'dateEditable', 'applyPickedDate'], {});

  form.refreshTimelines = () => {};
  form.notifyDirty = () => {};
  form.schedulePersist = () => events.push(form.timelineId);
  form.recordId = '';
  form.showTimelines = true;
  picker.spaceId = spaceId;
  picker.groups = groups;
  picker.onSelect = id => form.selectTimeline(id);
  picker.query = ' 计划 ';
  picker.create();
  assert.equal(form.showTimelines, false);
  picker.query = '新任务';
  picker.create();
  groups.push({ id: 'c', name: '计划', spaceId });
  picker.query = '计划';
  picker.create();
  assert.equal(picker.matches().length, 2);
  assert.match(picker.errorText, /同名/);
  picker.onSelect('');
  assert.deepEqual(events, ['a', 'sync', 'b', '']);
  assert.equal(form.dateEditable(), true);
  form.applyPickedDate('2027-04-06');
  assert.equal(form.formDate, '2027-04-06');
  assert.equal(form.showDatePicker, false);
  form.recordId = 'saved';
  assert.equal(form.dateEditable(), false);
});

test('作者、状态、手写回填和时间线变化均保护草稿，系统返回与标题栏返回行为相同', () =>
{
  const events = [];
  const form = fixture(editor, ['isDirty', 'contentChanged', 'maybeAutoSaveAfterInk'], {
    AppStorage: { get: () => '1', setOrCreate: () => {} },
    promptAction: { showToast: () => {} }, toastMsFor: () => 0
  });
  const page = fixture(edit, ['onBackPress', 'leave'], { router: { back: () => events.push('back') } });
  const baseline = {
    author: 'a', originalAuthor: 'a', done: false, originalDone: false, inkReturned: false,
    title: '示例', originalTitle: '示例', body: '', originalBody: '', recordId: 'saved',
    originalTimelineId: '', timelineId: '', loaded: true, ready: true, attachments: []
  };

  page.dirtyProbe = () => form.isDirty();
  page.confirmLeave = () => events.push('confirm');
  for (const change of [{ author: 'b' }, { done: true }, { inkReturned: true }, { timelineId: 'c' }])
  {
    Object.assign(form, baseline, change);
    page.leave();
    assert.equal(page.onBackPress(), true);
  }
  assert.deepEqual(events, Array(8).fill('confirm'));
  Object.assign(form, baseline);
  assert.equal(page.onBackPress(), false);
  form.title = '';
  form.body = '测试回填';
  form.save = () => events.push('save');
  form.maybeAutoSaveAfterInk(true);
  assert.equal(form.needsTitle, true);
  assert.equal(form.body, '测试回填');
  assert.equal(events.length, 8);
  form.title = '示例';
  form.maybeAutoSaveAfterInk(true);
  assert.equal(events.at(-1), 'save');
});

test('设置三条路由独立可达，读取失败只触发同步行重试', () =>
{
  const code = source('pages/Settings');
  const calls = [];
  const settings = fixture(code, ['push', 'isRetryable'],
    { ROUTE_SYNC: 'pages/SettingsSync', router: { pushUrl: async item => calls.push(item.url) } });

  settings.retryRows = async () => calls.push('retry');
  for (const key of ['SYNC', 'DATA', 'API'])
  {
    const route = code.match(new RegExp("const ROUTE_" + key + ": string = '([^']+)'"))[1];

    assert.ok(code.includes('this.push(ROUTE_' + key + ')'));
    settings.push(route);
  }
  settings.repoRetryable = true;
  settings.push('pages/SettingsSync');
  settings.push('pages/SettingsApi');
  assert.deepEqual(calls, ['pages/SettingsSync', 'pages/SettingsExportImport', 'pages/SettingsApi', 'retry', 'pages/SettingsApi']);
});

test('AI 日汇总的迟到回复不覆盖新日期，批量整理只发送选中的条目并使用已选服务', async () =>
{
  const events = [];
  const settings = { aiProviderId: 'test', aiModel: 'example', aiBaseURL: 'offline', aiKey: 'synthetic' };
  const rows = [{ id: 'a' }, { id: 'b' }];
  const home = fixture(pane, ['runAi', 'isAiSelected', 'generateSummary'], {
    getContext: () => ({}), settingsStore: { load: async () => settings },
    summaryStore: { generate: async (items, date) =>
    {
      events.push(date);
      home.selectedDate = '2027-05-06';

      return {};
    } },
    inSpace: (records, id) => records.filter(item => spaceOf(item) === id),
    timelineStore: { readDay: () => rows },
    buildAiPayload: (date, records) => ({ date, records }),
    summarize: async (payload, key, now, zone, model, provider, url) =>
    {
      events.push([payload.records.length, payload.records[0].id, model, provider, url]);

      return '测试整理';
    },
    nowIso: () => '', deviceTimeZone: () => '', applyAiResult: () => rows,
    recordWriter: { writeRecord: row => events.push(row.id) }
  });

  home.aiRequest = 0;
  home.spaceId = DEFAULT_SPACE;
  home.records = rows;
  home.selectedDate = '2027-05-05';
  home.applySummary = () => events.push('stale');
  home.reload = () => {};
  home.aiResultText = '新日期';
  await home.generateSummary();
  home.aiPanelDate = home.selectedDate;
  home.aiSelected = ['b'];
  await home.runAi();
  assert.deepEqual(events, ['2027-05-05', [1, 'b', 'example', 'test', 'offline'], 'b']);
  assert.equal(home.aiBusy, false);
  assert.equal(home.aiResultText, '新日期');
  assert.equal(home.batchResult, '测试整理');
});

test('首页宽窗标题和统计并排，设置保留热区，小窗和其他页保持双行', () =>
{
  const layout = source('components/PageLayout');
  const page = fixture(layout, ['toVp', 'applyArea', 'inlineHome', 'headerMarkSize', 'headerPadding', 'headerHitSize'],
    { pageMetrics, resolveBreakpoint, isLandscapeSize, TOUCH_MIN, SPACING });

  assert.match(pane, /PageLayout\(\{\s*homeHeader: true/);
  assert.match(layout, /if \(this\.inlineHome\(\)\)\s*\{\s*Row\([\s\S]+Text\(this\.title\)[\s\S]+Text\(this\.subtitle\)/);
  assert.match(layout, /Button\(label\)\s*\.height\(this\.headerHitSize\(\)\)/);
  assert.match(layout, /top: this\.headerPadding\(\), bottom: this\.headerPadding\(\)/);
  Object.assign(page, { homeHeader: true, metrics: pageMetrics(0, 0), onBack: null, onBreakpointChange: null });
  page.applyArea({ width: 1280, height: 800 });
  assert.equal(LEADING.display + LEADING.meta + 2 * page.metrics.headerInset, 80);
  assert.equal(page.headerHitSize(), 44);
  assert.equal(page.headerMarkSize(), 32);
  assert.equal(Math.max(page.headerHitSize(), LEADING.heading, LEADING.meta) + page.headerPadding() * 2, 52);
  page.homeHeader = false;
  assert.equal(page.inlineHome(), false);
  assert.equal(page.headerPadding(), 12);
  page.homeHeader = true;
  page.applyArea({ width: 375, height: 800 });
  assert.equal(page.inlineHome(), false);
  assert.equal(page.headerHitSize(), TOUCH_MIN);
  assert.equal(page.headerPadding(), 12);
});
