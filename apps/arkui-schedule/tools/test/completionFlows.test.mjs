import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, source } from './pageFixture.mjs';
import { requireOverlayRestored } from './guard.mjs';
import { nextTsSameDate } from '../.build/common/date.js';
import { cloneRecord } from '../.build/model/types.js';
import { groupRecords } from '../.build/model/timelineGroups.js';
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
const query = await import('../.build/model/query.js');
const { attachmentsFromMedia, mediaFileName } = await import('../.build/model/attachments.js');
const { buildRecordsText, planUpsert } = await import('../.build/model/timelineWrite.js');

hooks.deregister();

const pane = source('pages/panes/SchedulePane');
const row = source('components/RecordRow');
const date = '2027-01-09';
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
  const code = '  bind(item: ScheduleRecord)\n  {\n    return ' + options + ';\n  }\n' +
    '  events()\n  {\n    return { change: ' + change + ', open: ' + open + ' };\n  }';
  const bindings = fixture(code, ['bind', 'events'], {});
  const target = home.visibleRecords.find(item => item.id === original.id);
  const props = bindings.bind.call(home, target);

  assert.ok(target);
  assert.match(checkbox, /\.select\(this.record.done\)/);
  assert.doesNotMatch(checkbox, /\.onClick\(|this\.onOpen\(/);

  return bindings.events.call(props);
}

/** 存储边界用内存日文件替换，读写转换、账本、未完成谓词与排序调用生产代码。 */
function setup()
{
  const parsed = () => parseTimelineDay(memory.text, date).day;
  const memory = { text: buildRecordsText(date, [original]), writes: 0, opened: 0, errors: [] };
  const v2 = fixture(source('services/timelineWriteStore'),
    ['toTimelineRecord', 'writtenFieldNames', 'mediaOf'], {
      mediaFileName, isV1OnlyRecordField, MEDIA_SHA_RE: /^[0-9a-fA-F]{64}$/
    });
  const reader = fixture(source('services/timelineStore'), ['asScheduleRecord'], { attachmentsFromMedia });
  const project = item => reader.asScheduleRecord(item, date);
  const day = () => visibleRecords(parsed(), [], []).map(project);
  const timelineStore = {
    readAll: () => day().concat([{ ...original, id: 'later', ts: '2027-01-10T10:00:00+08:00' }]),
    readDay: selected => selected === date ? day() : [],
    pendingRecords: () => openRecords(parsed(), [], []).map(project)
  };
  const recordWriter = {
    writeRecord(item)
    {
      const current = visibleRecords(parsed(), [], []);
      const record = v2.toTimelineRecord(item, current.find(value => value.id === item.id));
      const plan = planUpsert(item.ts.slice(0, 10), current, record);

      memory.writes++;
      if (memory.reject)
      {
        throw new Error('模拟写入停放');
      }
      assert.equal(plan.ok, true);
      memory.text = plan.text;
    }
  };
  const methods = ['toggleDone', 'findRecordById', 'reload', 'loadTimelines', 'pruneSelection', 'pendingSorted',
    'refreshQuery', 'currentFilter', 'emptyCopy', 'todayCountText', 'openTimeline'];
  const home = fixture(pane, methods, {
    ...query, timelineStore, recordWriter, groupRecords, cloneRecord, nextTsSameDate,
    syncStatusStore: { snapshot: () => ({}) }, timelineGroups: { list: () => [] },
    promptAction: { showToast: item => memory.errors.push(item.message) }, describeError: error => error.message
  });

  Object.assign(home, {
    ready: true, selectedDate: '2030-10-21', selectedId: original.id, paneMode: 'detail',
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
  home.tab = 'today';
  home.selectedDate = date;
  home.reload();
  assert.equal(home.visibleRecords[0].done, true);
  home.openTimeline('trip');
  wire(home).change(false);
  assert.equal(day()[0].closed_at, undefined);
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
    draftKey: () => '', promptAction: { showToast: () => {} }, toastMsFor: () => 0,
    AppStorage: { setOrCreate: () => {} }, SAVED_MARKER_KEY: '', encodeSavedMarker: () => ''
  });

  home.paneMode = 'editor';
  Object.assign(view, {
    ...original, recordId: original.id, loaded: true, originalDone: false, originalTs: ts,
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
  assert.equal(day()[0].timelineId, original.timelineId);
  assert.equal(day()[0].pageObjects, original.pageObjects);
  assert.equal(day()[0].ocr_text, original.ocr_text);
  assert.deepEqual(day()[0].media, original.media);
});
