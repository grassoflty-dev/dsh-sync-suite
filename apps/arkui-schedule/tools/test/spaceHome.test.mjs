import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fixture, source } from './pageFixture.mjs';
import { DEFAULT_SPACE, spaceOf, groupRecords } from '../.build/model/timelineGroups.js';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const scope = await import('../.build/model/spaceScope.js');
const daily = await import('../.build/model/dailySummary.js');
const agenda = await import('../.build/model/agenda.js');
const query = await import('../.build/model/query.js');
const range = await import('../.build/model/scheduleRange.js');
const backup = await import('../.build/model/exportImport.js');
const pane = source('pages/panes/SchedulePane');
const work = 'f'.repeat(32);
const date = '2028-02-28';
const ts = date + 'T09:30:00+08:00';
const old = {
  id: 'legacy', title: '标题', ts, body: '旧正文', done: false, author: '甲', timelineId: 'x', dueDate: '2028-03-01',
  ocr_text: '图纸', inkDocument: '笔迹', pageObjects: '图层', ai_processed: false
};
const other = { ...old, id: 'new', title: '计划', author: '乙', spaceId: work, timelineId: 'y' };

hooks.deregister();

function setup()
{
  const rows = [old, other];
  const events = [];
  const spaces = [{ id: DEFAULT_SPACE, name: '生活' }, { id: work, name: '工作' }];
  const groups = [{ id: 'x', name: '同名' }, { id: 'y', name: '同名', spaceId: work }];
  const timelineStore = {
    readDay: () => rows, readAll: () => rows, pendingRecords: () => rows,
    readCalendar: () => rows, findById: id => rows.find(r => r.id === id)
  };
  const home = fixture(pane, ['reload', 'switchSpace', 'chooseSpace', 'spaceName', 'loadTimelines',
    'openSpaces', 'findRecordById', 'currentFilter', 'refreshQuery', 'pendingSorted', 'todayCountText',
    'pruneSelection', 'emptyCopy', 'openTimeline', 'toggleDone', 'selectTimeline', 'activeTimelineId',
    'historyView', 'changeDestination', 'onQueryTextChange', 'pickAuthor', 'pickDate', 'resetFilters'], {
    ...scope, ...agenda, ...query, ...range, spaceOf, groupRecords, DEFAULT_SPACE, timelineStore,
    nextTsSameDate: () => ts.replace('09:30', '09:31'),
    timelineGroups: { spaces: () => spaces, list: id => scope.inSpace(groups, id) },
    recordWriter: { writeRecord: record => rows.splice(rows.findIndex(r => r.id === record.id), 1, record) },
    promptAction: { showToast: item => events.push(item.message) },
    widgetStore: { invalidate() {}, request() {} },
    rememberSpace: id => events.push(id), getContext: () => ({}), syncStatusStore: { snapshot: () => ({}) },
    localDateKey: () => date, describeError: error => error.message
  });

  Object.assign(home, {
    spaceId: DEFAULT_SPACE, records: [], selectedId: '', rangeStart: date, rangeEnd: '2028-03-01',
    selectedDate: date, tab: 'today', paneMode: 'empty', timelineId: '', queryText: '', authorFilter: '',
    aiRequest: 0, rangePage: 0, showSpaces: false, movingId: '', ready: true, rowReset: 0,
    finishPendingDelete() {}, loadSummary() {}, applySummary() {}, isToday: () => true
  });
  home.reload();

  return { rows, home, events };
}

test('首页按空间过滤后再分日、筛选和统计，同名时间线互不影响', () =>
{
  const { home, events } = setup();

  assert.equal(home.spaceName(), '生活');
  assert.equal(home.visibleRecords.length, 3);
  assert.ok(home.visibleRecords.every(item => item === old));
  home.queryText = '旧正文';
  home.authorFilter = '甲';
  home.chooseSpace(work);
  assert.deepEqual(events, [work]);
  assert.equal(home.queryText, '');
  assert.equal(home.spaceName(), '工作');
  assert.equal(home.visibleRecords.length, 3);
  assert.ok(home.visibleRecords.every(item => item === other));
  assert.deepEqual(home.authorChips, ['乙']);
  home.tab = 'pending';
  home.reload();
  assert.deepEqual(home.visibleRecords, [other]);
  home.changeDestination('today');
  home.loadTimelines();
  assert.deepEqual(Object.keys(home.progress), ['y']);
  home.openTimeline('y');
  assert.deepEqual(home.visibleRecords, [other]);
  home.chooseSpace(DEFAULT_SPACE);
  assert.equal(home.timelineId, '');
  assert.equal(home.showTimelines, false);
  home.loadTimelines();
  assert.deepEqual(Object.keys(home.progress), ['x']);
});

test('时间线与范围、作者和搜索取交集，空时间线可选，未完成不受时间线影响', () =>
{
  const { home, rows } = setup();
  const free = { ...old, id: 'free', timelineId: '', author: '乙' };
  const closed = { ...old, id: 'done', done: true, author: '丙', title: '归档', body: '' };

  rows.push(free);
  home.selectTimeline('x');
  assert.deepEqual(home.rangeDates, [date, '2028-02-29', '2028-03-01']);
  assert.ok(home.visibleRecords.every(item => item === old));
  home.changeDestination('pending');
  assert.equal(home.activeTimelineId(), '');
  assert.deepEqual(home.visibleRecords, [old, free]);
  home.changeDestination('today');
  assert.equal(home.activeTimelineId(), 'x');
  home.selectTimeline('');
  assert.equal(home.visibleRecords.length, 6);
  home.selectTimeline('empty');
  assert.equal(home.visibleRecords.length, 0);
  assert.equal(home.activeTimelineId(), 'empty');
  home.selectTimeline('x');
  home.onQueryTextChange('旧正文');
  home.pickAuthor('甲');
  rows.push(closed);
  home.openTimeline('x');
  assert.equal(home.historyView(), true);
  assert.equal(home.authorFilter + home.queryText, '');
  assert.deepEqual(home.visibleRecords.map(row => row.id), ['done', 'legacy']);
  home.onQueryTextChange('归档');
  assert.deepEqual(home.visibleRecords, [closed]);
  home.resetFilters();
  home.pickAuthor('甲');
  assert.deepEqual(home.visibleRecords, [old]);
  home.pickDate(date);
  assert.equal(home.historyView(), false);
  assert.equal(home.authorFilter, '甲');
  assert.equal(home.activeTimelineId(), 'x');
  assert.deepEqual(home.visibleRecords, [old]);
});

test('移动一条跨日手写日程只改变归属、时间线和修订时间，旧列表不能覆盖新空间', () =>
{
  const { home, rows, events } = setup();

  home.openSpaces(old.id);
  assert.equal(home.unlinking, true);
  home.chooseSpace(work);
  assert.deepEqual(rows[0], { ...old, spaceId: work, timelineId: '', ts: ts.replace('09:30', '09:31') });
  assert.equal(home.records.length, 0);
  home.records = [old];
  home.toggleDone(old.id, true);
  assert.equal(rows[0].done, false);
  assert.equal(home.rowReset, 1);
  home.chooseSpace(work);
  assert.equal(home.records.length, 2);
  home.openSpaces(old.id);
  rows[0].ts = ts.replace('09:30', '09:32');
  home.chooseSpace(DEFAULT_SPACE);
  assert.equal(rows[0].spaceId, work);
  assert.match(events.at(-1), /事项已变化/);
});

test('AI 按当前空间筛选后发送，同日分别读写。移动记录时不展示或落盘迟到的旧汇总', async () =>
{
  const files = new Map();
  const input = [];
  const rows = [old, other];
  const service = fixture(source('services/summaryStore'), ['read', 'generate'], {
    ...scope, ...daily, DEFAULT_SPACE, deviceTimeZone: () => 'Asia/Shanghai', nowIso: () => ts,
    summarize: async payload =>
    {
      input.push(payload.records.map(item => item.id));
      if (input.length === 3)
      {
        rows.pop();
      }

      return '合成汇总';
    },
    timelineStore: { readDay: () => rows, readSummaryText: (day, id) => files.get(scope.summaryFile(id)) || '' },
    timelineWriteStore: { appendSummary: (day, text, id) => files.set(scope.summaryFile(id), text) }
  });
  const generate = id => service.generate(rows, date, '', 'offline', 'test', '', id);

  service.isReady = () => true;
  await generate(DEFAULT_SPACE);
  await generate(work);
  assert.deepEqual(input, [[old.id], [other.id]]);
  assert.deepEqual(Array.from(files.keys()), ['summary.json', 'summary-' + work + '.json']);
  assert.equal(service.read(date, work).headline, '合成汇总');
  await assert.rejects(generate(work), /已变化/);
  assert.equal(service.read(date, work), null);
  assert.equal(service.read(date, DEFAULT_SPACE).headline, '合成汇总');
  assert.throws(() => scope.summaryFile('../unsafe'));
});

test('旧兼容导入仍禁止空计划，只有空间目录的完整包也能确认', () =>
{
  const state = { ...backup.defaultExportImportState(), dryRunReady: true };

  assert.equal(backup.canConfirmImport(state), false);
  state.dryRunSpaces = 1;
  assert.equal(backup.canConfirmImport(state), true);
  assert.equal(backup.importBlockedTip(state), '');
  assert.match(source('components/ExportImportPanel'), /全部空间/);
  assert.match(source('components/PageLayout'), /切换或管理空间/);
  assert.match(source('services/activeSpace'), /putSync\('id', id\)[\s\S]*?flushSync\(\)/);
});
