import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixture, source } from './pageFixture.mjs';
import { cloneRecord } from '../.build/model/types.js';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const { endOfSchedule, validDueDate, schedulePage, FIRST_DATE, LAST_DATE } =
  await import('../.build/model/scheduleRange.js');
const { parseTimelineDay, isV1OnlyRecordField, openRecords } = await import('../.build/model/timeline.js');
const { planUpsert } = await import('../.build/model/timelineWrite.js');
const { buildV2RecordsText } = await import('../.build/model/exportImport.js');
const { applyQuery, makeFilter } = await import('../.build/model/query.js');
const start = '2028-02-28';
const item = {
  ts: start + 'T23:50:00-08:00', id: 'a', title: '复盘', body: '正文', dueDate: '2028-03-01',
  timelineId: 'a'.repeat(32), author: '甲', done: false, ai_processed: false, inkDocument: '手写文档'
};

hooks.deregister();

test('截止日含当天，不改变记录时间或把手写媒体搬到出现日，兼容旧格式与清除', () =>
{
  const original = [{ ...item, extension: { sample: true } }];
  const reader = fixture(source('services/timelineStore'), ['readCalendar'], { endOfSchedule });
  const roundTrip = parseTimelineDay(buildV2RecordsText(start, original), start).day.allRecords[0];

  reader.listDates = () => [start];
  reader.readDay = day => day === start ? original : [];
  assert.equal(roundTrip.ts, item.ts);
  assert.equal(roundTrip.dueDate, item.dueDate);
  assert.equal(roundTrip.inkDocument, item.inkDocument);
  assert.equal(roundTrip.timelineId, item.timelineId);
  assert.deepEqual(roundTrip.extension, { sample: true });
  assert.equal(cloneRecord(item).dueDate, item.dueDate);
  for (const day of [start, '2028-02-29', '2028-03-01'])
  {
    assert.equal(reader.readCalendar(day, day)[0], original[0]);
  }
  assert.equal(reader.readCalendar('2028-03-02', LAST_DATE).length, 0);
  for (const dueDate of [undefined, null, '', '2028-02-27', '2028-02-30', '2028-03-02 ', 15])
  {
    assert.equal(endOfSchedule({ ...item, dueDate }), start);
  }
  assert.equal(validDueDate(start, ''), true);
  assert.equal(validDueDate(start, start), true);
  assert.equal(validDueDate(start, '2028-02-29'), true);
  assert.equal(validDueDate(start, '2029-02-29'), false);
  assert.equal(validDueDate(start, '2027-12-31'), false);
});

test('跨日显示含完成日，提前完成保留开始日，逾期完成不延长，旧版关闭时间不等同于完成日', () =>
{
  const done = { ...item, done: true, closed_at: item.ts, completedDate: '2028-02-29' };
  const page = schedulePage([done], FIRST_DATE, LAST_DATE, 0);

  assert.deepEqual(page.dates, [start, '2028-02-29']);
  assert.equal(endOfSchedule({ ...done, completedDate: '2028-02-27' }), start);
  assert.equal(endOfSchedule({ ...done, completedDate: '2028-03-02' }), item.dueDate);
  assert.equal(endOfSchedule({ ...done, dueDate: undefined }), start);
  assert.equal(endOfSchedule({ ...done, done: false }), item.dueDate);
  for (const completedDate of [undefined, '', null, '2028-02-30', '2028-02-2 ', 5, {}])
  {
    assert.equal(endOfSchedule({ ...done, completedDate }), item.dueDate);
  }
});

test('写入前固定本地完成日，编辑与备份保持日期和手写，重开清除完成日并恢复未完成列表', () =>
{
  const initial = { ...item, spaceId: 'a'.repeat(32), extension: '保留', media: [], opened_at: item.ts };
  const v2 = fixture(source('services/timelineWriteStore'),
    ['toTimelineRecord', 'writtenFieldNames', 'mediaOf'], { isV1OnlyRecordField });
  const parked = [];
  const writer = fixture(source('services/recordWriter'), ['writeRecord', 'lineFor'], {
    localDateKey: () => today, dateOf: ts => ts.slice(0, 10),
    timelineWriteStore: {
      append(record, date)
      {
        const next = v2.toTimelineRecord(record, latest);
        const plan = planUpsert(date, [latest], next);

        assert.equal(plan.ok, true);
        latest = parseTimelineDay(plan.text, date).day.allRecords[0];
      }
    }
  });
  let latest = initial;
  let today = '2028-02-29';
  let backup;
  let reopened;

  writer.writeV2 = (op, record, apply) =>
  {
    parked.push(JSON.parse(writer.lineFor(op, record)));
    apply();
  };
  writer.writeRecord({ ...cloneRecord(latest), done: true }, false);
  assert.equal(parked[0].completedDate, today);
  assert.equal(latest.completedDate, today);
  assert.equal(latest.ts, item.ts);
  assert.equal(latest.closed_at, item.ts);
  today = '2028-03-03';
  writer.writeRecord({ ...cloneRecord(latest), ts: start + 'T23:51:00-08:00', title: '更新' });
  backup = parseTimelineDay(buildV2RecordsText(start, [latest]), start).day;
  assert.equal(openRecords(backup, [], []).length, 0);
  assert.equal(endOfSchedule(backup.allRecords[0]), '2028-02-29');
  assert.equal(backup.allRecords[0].closed_at, item.ts);
  assert.equal(backup.allRecords[0].completedDate, '2028-02-29');
  writer.writeRecord({ ...cloneRecord(backup.allRecords[0]), done: false }, true);
  assert.equal(Object.hasOwn(parked.at(-1), 'completedDate'), false);
  assert.equal(Object.hasOwn(latest, 'completedDate'), false);
  reopened = parseTimelineDay(buildV2RecordsText(start, [latest]), start).day;
  assert.equal(openRecords(reopened, [], [])[0].id, item.id);
  assert.equal(endOfSchedule(latest), item.dueDate);
  for (const key of ['inkDocument', 'timelineId', 'spaceId', 'extension', 'dueDate'])
  {
    assert.equal(latest[key], initial[key]);
  }
  writer.writeRecord({ ...cloneRecord(latest), done: true }, false);
  assert.equal(latest.completedDate, today);
  assert.equal(endOfSchedule(latest), item.dueDate);
  delete latest.completedDate;
  writer.writeRecord({ ...cloneRecord(latest), title: '编辑旧记录' }, true);
  assert.equal(latest.completedDate, undefined);
});

test('日期升序分组，重叠区间内多项保持独立，稀疏日期不补空行，作者和搜索先于展开', () =>
{
  const records = [
    item, { ...item, id: 'b', ts: '2028-02-29T00:00:00+08:00', author: '乙', done: true },
    { ...item, id: 'c', ts: '2030-01-01T10:00:00+08:00', dueDate: undefined }
  ];
  const page = schedulePage(records, '2028-02-29', LAST_DATE, 0);
  const filtered = applyQuery(records, makeFilter('复盘', 'all', '乙'));

  assert.deepEqual(page.dates, ['2028-02-29', '2028-02-29', '2028-03-01', '2028-03-01', '2030-01-01']);
  assert.deepEqual(page.records.map(row => row.id), ['a', 'b', 'a', 'b', 'c']);
  assert.equal(page.records[0], page.records[2]);
  assert.equal(page.records[1].done, true);
  assert.deepEqual(schedulePage(filtered, FIRST_DATE, LAST_DATE, 0).dates, ['2028-02-29', '2028-03-01']);
});

test('超长日期范围只生成当前页，连续翻页无重复或遗漏，夏令时不影响公历日', () =>
{
  const veryLong = [{ ...item, dueDate: LAST_DATE }];
  const first = schedulePage(veryLong, FIRST_DATE, LAST_DATE, 0);
  const last = schedulePage(veryLong, FIRST_DATE, LAST_DATE, first.pages - 1);
  const crowded = Array.from({ length: 61 }, (_, index) => ({ ...item, id: String(index) }));
  const one = schedulePage(crowded, FIRST_DATE, LAST_DATE, 0);
  const two = schedulePage(crowded, FIRST_DATE, LAST_DATE, 1);
  const dst = [{ ...item, ts: '2027-03-13T23:00:00-08:00', dueDate: '2027-03-15' }];

  assert.equal(first.records.length, 60);
  assert.ok(first.pages > 40000);
  assert.equal(last.dates.at(-1), LAST_DATE);
  assert.ok(last.records.length <= 60);
  assert.equal(one.records.at(-1).id, '59');
  assert.equal(two.records[0].id, '60');
  assert.equal(two.dates[0], start);
  assert.equal(two.dates[1], '2028-02-29');
  assert.deepEqual(schedulePage(dst, FIRST_DATE, LAST_DATE, 0).dates, ['2027-03-13', '2027-03-14', '2027-03-15']);
});
