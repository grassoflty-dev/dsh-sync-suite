import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { source, fixture } from './pageFixture.mjs';
import { DEFAULT_SPACE } from '../.build/model/timelineGroups.js';
import * as calendar from '../.build/model/calendar.js';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const { makeFilter } = await import('../.build/model/query.js');
const { calendarMarks } = await import('../.build/model/calendarMarks.js');
const { projectWidget, readWidget } = await import('../.build/model/widget.js');
const { schedulePage } = await import('../.build/model/scheduleRange.js');
const day = '2028-02-29';
const base = {
  id: 'a', title: '测试日程', body: '', author: '甲', timelineId: 't', ts: '2028-02-27T11:40:00+08:00',
  dueDate: '2028-03-02', done: false
};
const finished = { ...base, id: 'b', done: true, completedDate: day };
const due = { ...base, id: 'c', dueDate: day };
const clock = new Date(2028, 1, 29, 10).getTime();

hooks.deregister();

test('同一条跨日事项在月历、日列表和桌面卡片上使用相同的完成日和截止日边界', () =>
{
  const dates = ['2028-02-28', day, '2028-03-01', '2028-03-02', '2028-03-03'];
  const rows = [base, due, finished];
  const marks = calendarMarks(dates, rows, DEFAULT_SPACE, 't', false, makeFilter('', 'all', ''));
  const snapshot = JSON.stringify(projectWidget(rows, DEFAULT_SPACE, false, clock - 86400000));

  assert.deepEqual(marks[day], { total: 3, due: 1, done: 1, colors: ['due', 'pending', 'done'] });
  assert.equal(marks['2028-02-28'].due, 0);
  assert.equal(marks['2028-03-01'].total, 1);
  assert.equal(marks['2028-03-02'].due, 1);
  assert.equal(marks['2028-03-03'], undefined);
  for (const [index, date] of dates.entries())
  {
    const view = readWidget(snapshot, clock + (index - 1) * 86400000);
    const mark = marks[date];
    const page = schedulePage(rows, date, date, 0);

    assert.equal(view.total, mark?.total ?? 0);
    assert.equal(view.total, page.records.length);
    assert.equal(view.total - view.pending, mark?.done ?? 0);
    assert.equal(view.dueToday, mark?.due ?? 0);
  }
});

test('月历从当前显示的整页日期取数，跨页过滤后计数、读屏和翻月均独立于当前列表', () =>
{
  const records = Array.from({ length: 72 }, (_, n) => ({ ...base, id: String(n) }));
  const rows = [...records, due, due, finished, { ...base, id: 'd', author: '乙' },
    { ...base, id: 'e', title: '无关' }, { ...base, id: 'f', spaceId: 'f'.repeat(32) },
    { ...base, id: 'g', timelineId: 'other' }, { ...base, id: 'h', deleted: true }];
  const calls = [];
  const home = fixture(source('pages/panes/SchedulePane'), ['monthMarks', 'activeTimelineId', 'currentFilter'],
    { calendarMarks, makeFilter, timelineStore: { readCalendar(first, last)
    {
      calls.push([first, last]);

      return rows;
    } } });
  const grid = fixture(source('components/MonthCalendar'),
    ['refreshGrid', 'markFor', 'shiftView', 'isSelected', 'spokenDay', 'weekRowKey', 'dotColor'],
    { ...calendar, MIN_YEAR: 1, MAX_YEAR: 9999, $r: key => key });

  Object.assign(home, {
    tab: 'today', ready: true, spaceId: DEFAULT_SPACE, timelineId: 't', queryText: '测试', authorFilter: '甲',
    records: [due], visibleRecords: [due]
  });
  Object.assign(grid, {
    viewYear: 2028, viewMonth: 2, weekStart: 1, todayKey: day, value: day, markRevision: 1,
    loadMarks: days => home.monthMarks(days)
  });
  grid.refreshGrid();
  assert.deepEqual(calls[0], ['2028-01-31', '2028-03-12']);
  assert.equal(grid.marks[day].total, 74);
  assert.deepEqual(grid.marks[day].colors, ['due', 'pending', 'pending']);
  assert.match(grid.spokenDay({ dateKey: day }), /共 74 项，待办 73 项，其中当天截止 1 项，已完成 1 项/);
  for (const kind of ['pending', 'due', 'done'])
  {
    assert.equal(grid.dotColor(kind, false), 'app.color.day_' + kind);
    assert.equal(grid.dotColor(kind, true), 'app.color.selected_' + kind);
  }
  assert.match(source('components/MonthCalendar'), /Text\('\+' \+ \(mark\.total - 3\)\)/);
  assert.equal(source('pages/panes/SchedulePane').match(/loadMarks: .*this\.monthMarks\(days\)/g).length, 2);
  home.queryText = '无匹配';
  grid.markRevision++;
  grid.refreshGrid();
  assert.equal(grid.marks[day], undefined);
  home.queryText = '';
  home.authorFilter = '';
  home.tab = 'pending';
  grid.shiftView(1);
  assert.equal(calls.at(-1)[0], '2028-02-28');
  assert.equal(grid.marks[day].done, 0);
  assert.equal(grid.marks[day].total, 76);
});
