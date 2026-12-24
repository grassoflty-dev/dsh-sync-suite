import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, source } from './pageFixture.mjs';
import { requireOverlayRestored } from './guard.mjs';
import { masterPaneWidth } from '../.build/common/uiTokens.js';
import { nextTsSameDate } from '../.build/common/date.js';
import { cloneRecord } from '../.build/model/types.js';
import { groupRecords, DEFAULT_SPACE, spaceOf } from '../.build/model/timelineGroups.js';
import { registerHooks } from 'node:module';
import { isV1OnlyRecordField, openRecords, parseTimelineDay, visibleRecords } from '../.build/model/timeline.js';

requireOverlayRestored('completionFlows.test.mjs');

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const { resolveSaveTs } = await import('../.build/model/recordSaveTs.js');
const { schedulePage, endOfSchedule, validDueDate, FIRST_DATE, LAST_DATE } = await import('../.build/model/scheduleRange.js');
const { daySections, timelineProgress } = await import('../.build/model/agenda.js');
const { inSpace } = await import('../.build/model/spaceScope.js');
const query = await import('../.build/model/query.js');
const { attachmentsFromMedia, mediaFileName } = await import('../.build/model/attachments.js');
const { buildRecordsText, planUpsert } = await import('../.build/model/timelineWrite.js');

hooks.deregister();

const pane = source('pages/panes/SchedulePane');
const row = source('components/RecordRow');
const date = '2027-01-09';
const completed = '2027-01-15';
const ts = date + 'T10:00:00+08:00';
const sha = 'b'.repeat(64);
const original = {
  id: 'one', ts, timelineId: 'trip', done: false, title: '检查清单', body: '准备资料', author: '测试',
  ai_processed: true, ai_structured: '摘要', opened_at: ts, pageObjects: '{"version":2}',
  ocr_text: '手写', ocr_time: ts, media: [{ file: mediaFileName(sha), sha256: sha, pageIndex: 0 }]
};

/** 取真实行绑定和复选框事件，点击正文与勾选分别触发不同回调。 */
function wire(home)
{
  const options = pane.match(/RecordRow\((\{[\s\S]+?\n +\})\)/)[1];
  const checkbox = row.slice(row.indexOf('Checkbox('), row.indexOf('Text(this.displayTitle())'));
  const change = checkbox.match(/\.onChange\(([\s\S]*?\n +\})\)/)[1];
  const open = row.match(/\.onClick\((\(\) =>\s*\{\s*this\.onOpen\(this\.record\.id\);\s*\})\)/)[1];
  const code = '  bind(item: ScheduleRecord, index: number)\n  {\n    return ' + options + ';\n  }\n' +
    '  events()\n  {\n    return { change: ' + change + ', open: ' + open + ' };\n  }';
  const bindings = fixture(code, ['bind', 'events'], { masterPaneWidth });
  const target = home.visibleRecords.find(item => item.id === original.id);
  const props = bindings.bind.call(home, target, home.visibleRecords.indexOf(target));

  assert.ok(target);
  assert.match(checkbox, /\.select\(this.record.done\)/);
  assert.doesNotMatch(checkbox, /\.onClick\(|this\.onOpen\(/);

  return bindings.events.call(props);
}

/** 存储边界用内存日文件替换，读写转换、账本、未完成谓词与排序调用生产代码。 */
function setup(dueDate)
{
  const parsed = () => parseTimelineDay(memory.text, date).day;
  const memory = { text: buildRecordsText(date, [{ ...original, dueDate }]), writes: 0, opened: 0, errors: [] };
  const v2 = fixture(source('services/timelineWriteStore'),
    ['toTimelineRecord', 'writtenFieldNames', 'mediaOf'], {
      mediaFileName, isV1OnlyRecordField, MEDIA_SHA_RE: /^[0-9a-fA-F]{64}$/
    });
  const reader = fixture(source('services/timelineStore'), ['asScheduleRecord', 'readCalendar'], { attachmentsFromMedia, endOfSchedule });
  const project = item => reader.asScheduleRecord(item, date);
  const day = () => visibleRecords(parsed(), [], []).map(project);
  const timelineStore = {
    readAll: () => day().concat([{ ...original, id: 'later', ts: '2027-01-10T10:00:00+08:00' }]),
    listDates: () => [date], readDay: selected => selected === date ? day() : [],
    readCalendar: reader.readCalendar,
    pendingRecords: () => openRecords(parsed(), [], []).map(project)
  };
  const recordWriter = fixture(source('services/recordWriter'), ['writeRecord'], { localDateKey: () => completed });
  const methods = ['beginRange', 'cancelRange', 'pickBoundary', 'applyRange', 'pickDate', 'onQueryTextChange',
    'pickAuthor', 'resetFilters', 'turnPage', 'toggleDone', 'findRecordById', 'reload', 'loadTimelines', 'pruneSelection', 'pendingSorted',
    'refreshQuery', 'currentFilter', 'emptyCopy', 'todayCountText', 'openTimeline', 'selectTimeline',
    'activeTimelineId', 'historyView'];
  const home = fixture(pane, methods, {
    ...query, inSpace, spaceOf, daySections, timelineProgress, localDateKey: () => date, schedulePage, validDueDate, FIRST_DATE, LAST_DATE, timelineStore, recordWriter, groupRecords, cloneRecord, nextTsSameDate,
    syncStatusStore: { snapshot: () => ({}) }, timelineGroups: { spaces: () => [{ id: DEFAULT_SPACE, name: '默认', revision: '' }], list: () => [] },
    promptAction: { showToast: item => memory.errors.push(item.message) }, describeError: error => error.message
  });

  recordWriter.writeV2 = (kind, item) =>
  {
    const current = visibleRecords(parsed(), [], []);
    const record = v2.toTimelineRecord(item, current.find(value => value.id === item.id));
    const plan = planUpsert(item.ts.slice(0, 10), current, record);

    assert.equal(kind, 'upsert');
    memory.writes++;
    if (memory.reject)
    {
      throw new Error('模拟写入停放');
    }
    assert.equal(plan.ok, true);
    memory.text = plan.text;
  };
  Object.assign(home, {
    ready: true, spaceId: DEFAULT_SPACE, spaces: [], rangeStart: '', rangeEnd: '', rangePage: 0, loadSummary() {}, isToday: () => false,
    selectedDate: '2030-10-21', selectedId: original.id, paneMode: 'detail',
    editorRecordId: original.id, masterDetail: true, paneTick: 0, rowReset: 0, queryText: '', authorFilter: '',
    onRowTap: () =>
    {
      memory.opened++;
    }
  });
  home.openTimeline('trip');

  return { memory, home, day, recordWriter };
}

test('时间线左圈完成和重开各写一次，全部和未完成读取同一日文件，点正文只开详情', () =>
{
  const { memory, home, day } = setup();
  const control = wire(home);

  control.change(true);
  assert.equal(memory.opened, 0);
  assert.equal(memory.writes, 1);
  assert.equal(day()[0].done, true);
  assert.equal(day()[0].completedDate, completed);
  assert.equal(home.listCompletion.completedDate, completed);
  assert.ok(day()[0].closed_at);
  assert.equal(home.visibleRecords[0].done, true);
  assert.match(fixture(row, ['recordContext'], {}).recordContext.call({
    record: home.visibleRecords[0], timeLabel: () => date
  }), /^已完成/);
  assert.equal(home.visibleRecords[1].id, 'later');
  control.change(true);
  assert.equal(memory.writes, 1, '重复事件不应写入第二版');
  home.tab = 'pending';
  home.reload();
  assert.equal(home.visibleRecords.length, 0);
  home.pickDate(date);
  assert.equal(home.visibleRecords[0].done, true);
  home.openTimeline('trip');
  wire(home).change(false);
  assert.equal(day()[0].closed_at, undefined);
  assert.equal(day()[0].completedDate, undefined);
  assert.equal(home.listCompletion.completedDate, undefined);
  assert.equal(day()[0].done, false);
  home.tab = 'pending';
  home.reload();
  assert.equal(home.visibleRecords[0].id, original.id);
  wire(home).open();
  assert.equal(memory.opened, 1);
  assert.equal(memory.writes, 2);
  wire(home).change(true);
  assert.equal(home.visibleRecords.length, 0);
  home.tab = 'today';
  home.reload();
  wire(home).change(false);
  assert.equal(memory.writes, 4);
  assert.equal(day()[0].ts.slice(0, 10), date);
  for (const key of ['id', 'timelineId', 'body', 'title', 'author', 'pageObjects', 'media', 'ocr_text', 'ocr_time', 'ai_structured'])
  {
    assert.deepEqual(day()[0][key], original[key], key);
  }
});

test('右侧详情和编辑器跟随左圈，不覆盖未保存的正文、手写和 AI 草稿', () =>
{
  const { home, day } = setup();
  const views = ['RecordDetailView', 'RecordEditorView'];

  for (const name of views)
  {
    const code = source('components/' + name);
    const view = fixture(code, ['onListCompletion'], { cloneRecord });
    const done = name === 'RecordDetailView';

    home.paneMode = done ? 'detail' : 'editor';
    Object.assign(view, {
      raw: day()[0], recordId: original.id, done: !done, loaded: true, originalDone: !done,
      body: '正文草稿', aiText: 'AI 草稿', pageObjectsJson: '手写草稿', notifyDirty: () => {}
    });
    wire(home).change(done);
    assert.match(code, /@Watch\('onListCompletion'\) listCompletion/);
    assert.match(pane, new RegExp(name + '\\(\\{[\\s\\S]*?listCompletion: this\\.listCompletion,'));
    view.listCompletion = home.listCompletion;
    view.onListCompletion();
    assert.equal(view.done, day()[0].done, name + ' 内仍保留旧状态');
    assert.equal(view.body, '正文草稿');
    assert.equal(view.aiText, 'AI 草稿');
    assert.equal(view.pageObjectsJson, '手写草稿');
    if (name === 'RecordDetailView')
    {
      assert.equal(view.raw.done, done);
      assert.equal(view.raw.ts, day()[0].ts);
    }
    else
    {
      assert.equal(view.originalDone, done);
      assert.equal(view.originalTs, day()[0].ts);
    }
  }
});

test('写入停放时不向右栏发布假成功，也不触发第二次落盘', () =>
{
  const { memory, home, day } = setup();
  const previous = home.listCompletion;

  memory.reject = true;
  wire(home).change(true);
  assert.equal(day()[0].done, false);
  assert.equal(home.listCompletion, previous);
  assert.equal(memory.errors.length, 1);
  assert.equal(home.rowReset, 1);
  assert.match(pane, /item\.done[^\n]+this\.rowReset/);
  assert.equal(memory.writes, 1);
});

test('编辑正文时左侧完成，随后保存草稿不会重开该日程，其他日程的勾选不影响它', () =>
{
  const { home, day, recordWriter } = setup();
  const view = fixture(source('components/RecordEditorView'), ['onListCompletion', 'contentChanged', 'save'], {
    scheduleStore: { isReady: () => true }, recordWriter, resolveSaveTs,
    timelineStore: { findById: () => day()[0] }, DEFAULT_SPACE, spaceOf,
    draftKey: () => '', promptAction: { showToast: () => {} }, toastMsFor: () => 0,
    AppStorage: { setOrCreate: () => {} }, SAVED_MARKER_KEY: '', encodeSavedMarker: () => ''
  });

  home.paneMode = 'editor';
  Object.assign(view, {
    ...original, spaceId: DEFAULT_SPACE, recordId: original.id, loaded: true, originalDone: false, originalTs: ts,
    originalTitle: original.title, originalBody: original.body, originalTimelineId: original.timelineId,
    attachments: day()[0].attachments, pageObjectsJson: original.pageObjects, body: '正文草稿',
    ocrText: original.ocr_text, originalOcrTime: ts, onDirtyChange: null, formDate: date,
    notifyDirty: () => {}, onSaved: () => {}, savedMarkerOf: () => ({}),
    clearPersistTimer: () => {}, forgetDraft: () => {}
  });
  wire(home).change(true);
  view.listCompletion = home.listCompletion;
  view.onListCompletion();
  view.listCompletion = { id: 'other', done: false, ts: '2027-01-10T14:00:00+08:00' };
  view.onListCompletion();
  view.save();
  assert.equal(day()[0].done, true);
  assert.ok(day()[0].closed_at);
  assert.equal(day()[0].body, '正文草稿');
  assert.equal(day()[0].completedDate, completed);
  assert.equal(day()[0].timelineId, original.timelineId);
  assert.equal(day()[0].pageObjects, original.pageObjects);
  assert.equal(day()[0].ocr_text, original.ocr_text);
  assert.deepEqual(day()[0].media, original.media);
});

test('从跨日行完成再重开仅写原日期，范围与单日、未完成、时间线共享状态和手写', () =>
{
  const { home, day, memory } = setup('2027-01-12');
  const end = '2027-01-12';

  home.pickDate('2027-01-13');
  assert.equal(home.visibleRecords.length, 0);
  assert.equal(memory.writes, 0);
  home.tab = 'pending';
  home.reload();
  assert.equal(home.visibleRecords.length, 1);
  home.pickDate(end);
  wire(home).change(true);
  assert.equal(day()[0].done, true);
  assert.equal(day()[0].ts.slice(0, 10), date);
  assert.equal(day()[0].dueDate, end);
  home.beginRange();
  home.pickBoundary('2027-01-10');
  home.pickBoundary('2027-01-13');
  home.applyRange(false);
  assert.deepEqual(home.rangeDates, ['2027-01-10', '2027-01-11', end]);
  assert.equal(home.visibleRecords.length, 3);
  assert.ok(home.visibleRecords.every(item => item.done));
  assert.equal(home.records.length, 1);
  home.onQueryTextChange('不存在');
  assert.equal(home.visibleRecords.length, 0);
  home.resetFilters();
  home.pickAuthor(original.author);
  assert.equal(home.matchCount, 1);
  wire(home).change(false);
  assert.equal(memory.writes, 2);
  assert.ok(home.visibleRecords.every(item => !item.done));
  assert.equal(day().length, 1);
  assert.equal(day()[0].closed_at, undefined);
  assert.equal(day()[0].ts.slice(0, 10), date);
  assert.deepEqual(day()[0].media, original.media);
  home.openTimeline('trip');
  assert.equal(home.visibleRecords.filter(item => item.id === original.id).length, 1);
  assert.deepEqual([...home.rangeDates], []);
  home.pickDate('2027-01-08');
  assert.equal(home.records.length, 0);
  home.pickDate(date);
  assert.equal(home.records.length, 1);
});

test('范围选择取消或日期非法时保留原列表，所有日期可翻页并在筛选后回到首页', () =>
{
  const { home, memory } = setup('2027-05-01');

  home.pickDate(date);
  home.selectTimeline('');
  home.beginRange();
  home.pickBoundary('2027-04-30');
  home.pickBoundary('2027-04-01');
  home.applyRange(false);
  assert.equal(memory.errors.length, 1);
  assert.equal(home.rangePicking, true);
  home.cancelRange();
  assert.equal(home.selectedDate, date);
  home.beginRange();
  home.applyRange(true);
  assert.equal(home.rangePages, 2);
  home.turnPage(1);
  assert.equal(home.rangeDates.at(-1), '2027-05-01');
  home.onQueryTextChange('清单');
  assert.equal(home.rangePage, 0);
  assert.equal(home.rangeDates[0], date);
  home.pickDate('2027-03-10');
  assert.equal(home.rangeDates.length, 0);
  assert.equal(home.rangePages, 1);
  assert.equal(home.visibleRecords.length, 1);
  assert.equal(memory.writes, 0);
});
