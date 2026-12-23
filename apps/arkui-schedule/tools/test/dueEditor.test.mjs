import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { requireOverlayRestored } from './guard.mjs';
import { fixture, source } from './pageFixture.mjs';

requireOverlayRestored('dueEditor.test.mjs');

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const { DEFAULT_SPACE, spaceOf } = await import('../.build/model/timelineGroups.js');
const drafts = await import('../.build/model/editorDraft.js');
const { parseDateKey } = await import('../.build/model/calendar.js');
const { resolveSaveTs } = await import('../.build/model/recordSaveTs.js');
const { validDueDate } = await import('../.build/model/scheduleRange.js');
const { isV1OnlyRecordField } = await import('../.build/model/timeline.js');
const { cloneRecord } = await import('../.build/model/types.js');

hooks.deregister();

const editor = source('components/RecordEditorView');
const saved = {
  id: 'sample', ts: '2028-02-28T09:10:00+08:00', title: '复核', body: '正文', author: '测试',
  done: false, ai_processed: true, ai_structured: '摘要', timelineId: 'a'.repeat(32),
  inkDocument: '本条笔迹', pageObjects: '本条对象', dueDate: '2028-03-01'
};

/** 使用内存替身，执行编辑器的加载、选择、草稿、回填后保存与写入转换。 */
function openEditor(record = null, disk = new Map(), spaceId = DEFAULT_SPACE, groups = [])
{
  const memory = new Map();
  const messages = [];
  const rows = [];
  const view = fixture(editor, [
    'loadRecord', 'applyDueDate', 'applyPickedDate', 'contentChanged', 'isDirty', 'dateEditable',
    'schedulePersist', 'buildDraft', 'persistNow', 'forgetDraft', 'aboutToDisappear', 'discardDraft',
    'restoreDraft', 'readMemoryDraft', 'pickNewerDraft', 'recoverInkReceipt', 'dismissInk',
    'save', 'maybeAutoSaveAfterInk'
  ], {
    ...drafts, DEFAULT_SPACE, spaceOf, describeError: String,
    timelineGroups: { list: space => groups.filter(item => spaceOf(item) === space) }, validDueDate, resolveSaveTs, parseDateKey, DRAFT_MIN_INTERVAL_MS: 0,
    AppStorage: { get: key => memory.get(key), setOrCreate: (key, value) => memory.set(key, value) },
    draftStore: {
      readTextSync: key => disk.get(key), saveTextSync: (key, value) => disk.set(key, value),
      removeTextSync: key => disk.delete(key)
    },
    timelineStore: { findById: () => record }, scheduleStore: { isReady: () => true },
    recordWriter: { writeRecord: row => rows.push(row) }, resolveRecordDate: ts => ts.slice(0, 10),
    promptAction: { showToast: options => messages.push(options.message) }, toastMsFor: () => 0,
    newRecordId: () => 'created', SAVED_MARKER_KEY: 'marker', encodeSavedMarker: JSON.stringify
  });

  Object.assign(view, {
    spaceId, recordId: record?.id || '', defaultTimelineId: '', timelineId: '', originalTimelineId: '',
    formDate: '2028-02-28', dueDate: '', originalDueDate: '', title: '', originalTitle: '',
    body: '', originalBody: '', originalTs: '', author: '测试', originalAuthor: '测试',
    done: false, originalDone: false, originalOcrTime: '', originalAiStructured: '',
    inkDocument: '', pageObjectsJson: '', writingDraftKeyValue: '', ocrText: '', attachments: [],
    ready: true, loaded: !record, onDirtyChange: null, notifyDirty: () => undefined,
    clearPersistTimer: () => undefined, refreshAttachmentThumbs: () => undefined,
    onSaved: () => undefined, savedMarkerOf: row => row.id
  });
  if (record)
  {
    view.loadRecord();
  }

  return { view, rows, messages, disk, memory };
}

test('默认单日，先选择截止日期也能独立恢复，调整开始日不能使期限倒置', () =>
{
  const plain = openEditor();
  const current = openEditor();
  const restored = openEditor(null, current.disk);

  plain.view.title = '普通条目';
  plain.view.save();
  assert.equal(Object.hasOwn(plain.rows[0], 'dueDate'), false);
  current.view.applyDueDate('2028-02-29');
  assert.equal(current.view.isDirty(), true);
  current.view.applyPickedDate('2028-03-01');
  assert.equal(current.view.formDate, '2028-02-28');
  assert.match(current.messages.at(-1), /开始日期/);
  current.view.aboutToDisappear();
  assert.equal(restored.view.restoreDraft(), true);
  assert.equal(restored.view.dueDate, '2028-02-29');
  restored.view.title = '月底计划';
  restored.view.save();
  assert.equal(restored.rows[0].dueDate, '2028-02-29');
  assert.equal(restored.rows[0].ts.slice(0, 10), '2028-02-28');
  assert.equal(current.disk.size, 0);
});

test('无截止日期的旧记录默认单日，普通编辑和手写回填保留原有截止日期', () =>
{
  const legacy = openEditor({ ...saved, dueDate: undefined });
  const kept = openEditor(saved);

  legacy.view.save();
  assert.equal(legacy.view.dueDate, '');
  assert.equal(Object.hasOwn(legacy.rows[0], 'dueDate'), false);
  kept.view.body = '变更正文';
  assert.equal(kept.view.buildDraft(1000).dueDate, undefined);
  kept.memory.set('handwriting.autosave', '1');
  kept.view.maybeAutoSaveAfterInk(true);
  assert.equal(kept.rows[0].dueDate, saved.dueDate);
  assert.equal(kept.rows[0].inkDocument, saved.inkDocument);
});

test('修改截止日期保留原日期、摘要、手写和时间线，旧草稿不会抹掉期限', () =>
{
  const { view, rows, memory, disk } = openEditor(saved);
  const old = { recordId: saved.id, title: saved.title, body: saved.body, savedAt: 90 };

  disk.set(drafts.draftKey(saved.id), JSON.stringify(old));
  assert.equal(view.restoreDraft(), true);
  assert.equal(view.dueDate, saved.dueDate);
  assert.equal(view.isDirty(), false);
  view.applyDueDate('2028-02-28');
  assert.equal(view.isDirty(), true);
  memory.set('handwriting.autosave', '1');
  view.maybeAutoSaveAfterInk(true);
  assert.deepEqual({ ...rows[0], ts: saved.ts }, { ...saved, dueDate: '2028-02-28' });
  assert.equal(rows[0].ts.slice(0, 10), '2028-02-28');
  assert.equal(view.isDirty(), false);
});

test('清除截止日期可恢复或放弃，合并已有记录时不会复活旧期限', () =>
{
  const first = openEditor(saved);
  const second = openEditor(saved, first.disk);
  const writer = fixture(source('services/timelineWriteStore'), [
    'toTimelineRecord', 'writtenFieldNames', 'mediaOf'
  ], { isV1OnlyRecordField });

  first.view.applyDueDate('');
  assert.equal(first.view.isDirty(), true);
  first.view.aboutToDisappear();
  assert.equal(second.view.restoreDraft(), true);
  assert.equal(second.view.dueDate, '');
  second.view.discardDraft();
  assert.equal(second.view.dueDate, saved.dueDate);
  assert.equal(second.view.isDirty(), false);
  second.view.applyDueDate('');
  second.view.save();
  assert.equal(second.rows[0].dueDate, '');
  assert.ok(!writer.toTimelineRecord(cloneRecord(second.rows[0]), saved).dueDate);
});

test('选择和保存都拒绝无效截止日期，自动保存也不写入', () =>
{
  for (const day of ['2028-02-27', '2028-02-30', '2028-13-01', '2028-3-01'])
  {
    const { view, rows, memory, messages } = openEditor(saved);

    view.applyDueDate(day);
    assert.equal(view.dueDate, saved.dueDate);
    view.dueDate = day;
    memory.set('handwriting.autosave', '1');
    view.maybeAutoSaveAfterInk(true);
    assert.equal(rows.length, 0);
    assert.equal(messages.length, 2);
    assert.match(messages.at(-1), /截止日期/);
  }
});

test('只改期限或清空也触发草稿更新，详情未设置时不显示截止日期', () =>
{
  const base = { recordId: '', title: '', body: '', savedAt: 1000 };
  const due = { ...base, dueDate: saved.dueDate };
  const clear = { ...base, dueDate: '' };
  const detail = fixture(source('components/RecordDetailView'), ['metaLine'], { validDueDate, formatClock: () => '' });

  assert.equal(drafts.shouldPersistDraft(base, due, 1000, 2000), true);
  assert.equal(drafts.shouldPersistDraft(due, clear, 1000, 2000), true);
  assert.deepEqual(drafts.parseEditorDraft(drafts.serializeEditorDraft(clear)), clear);
  assert.ok(drafts.describeRestore(due, 2000));
  Object.assign(detail, saved);
  assert.match(detail.metaLine(), /截止 2028-03-01/);
  detail.dueDate = '';
  assert.doesNotMatch(detail.metaLine(), /截止/);
  detail.dueDate = '2028-02-27';
  assert.doesNotMatch(detail.metaLine(), /截止/);
});

test('新建草稿按空间分开，时间线只接受当前空间，保存或丢弃不会清除另一份草稿', () =>
{
  const left = '1'.repeat(32);
  const right = '2'.repeat(32);
  const groups = [{ id: saved.timelineId, spaceId: left }];
  const disk = new Map();
  const first = openEditor(null, disk, left, groups);
  const second = openEditor(null, disk, right, groups);
  const restored = openEditor(null, disk, left, groups);
  const legacy = openEditor(null, disk);

  first.view.title = '第一份';
  first.view.timelineId = saved.timelineId;
  first.view.aboutToDisappear();
  assert.equal(second.view.restoreDraft(), false);
  second.view.title = '第二份';
  second.view.timelineId = saved.timelineId;
  second.view.save();
  assert.equal(second.rows.length, 0);
  assert.match(second.messages.at(-1), /时间线/);
  second.view.timelineId = '';
  second.view.aboutToDisappear();
  assert.equal(legacy.view.restoreDraft(), false);
  assert.equal(restored.view.restoreDraft(), true);
  assert.equal(restored.view.title, '第一份');
  restored.view.save();
  assert.equal(restored.rows[0].spaceId, left);
  assert.equal(restored.rows[0].timelineId, saved.timelineId);
  assert.equal(disk.size, 1);
  assert.equal(second.view.restoreDraft(), true);
  assert.equal(second.view.title, '第二份');
  second.view.discardDraft();
  assert.equal(disk.size, 0);
});

test('已有日程保留空间、日期和手写，拒绝跨空间读取或覆盖已移动的日程', () =>
{
  const left = '1'.repeat(32);
  const right = '2'.repeat(32);
  const record = { ...saved, spaceId: left };
  const wrong = openEditor(record, new Map(), right);
  const current = openEditor(record, new Map(), left);

  assert.equal(wrong.view.loaded, false);
  assert.equal(wrong.view.title, '');
  current.view.save();
  assert.deepEqual({ ...current.rows[0], ts: saved.ts }, record);
  assert.equal(current.rows[0].ts.slice(0, 10), saved.ts.slice(0, 10));
  record.ts = current.rows[0].ts;
  record.spaceId = right;
  current.view.save();
  assert.equal(current.rows.length, 1);
  assert.match(current.messages.at(-1), /空间/);
});

test('详情不展示其他空间日程，待保存的摘要不会覆盖已移走的记录', () =>
{
  const spaceId = '1'.repeat(32);
  const rows = [];
  const base = { ...saved, spaceId };
  let current = base;
  const detail = fixture(source('components/RecordDetailView'), ['load', 'saveAiText'], {
    timelineStore: { findById: () => current }, scheduleStore: { isReady: () => true },
    timelineGroups: { list: space => [{ id: saved.timelineId, spaceId: space }] },
    timelineLabel: groups => groups[0].spaceId, spaceOf, cloneRecord, nextTsSameDate: ts => ts,
    recordWriter: { writeRecord: item => rows.push(item) }, promptAction: { showToast() {} },
    toastMsFor: () => 0, describeError: String
  });

  Object.assign(detail, { recordId: base.id, spaceId: DEFAULT_SPACE, resolveImages: async () => {} });
  detail.load();
  assert.equal(detail.loaded, false);
  assert.equal(detail.raw, null);
  detail.spaceId = spaceId;
  detail.load();
  assert.equal(detail.timelineName, spaceId);
  detail.aiText = '修改摘要';
  detail.saveAiText();
  assert.equal(rows[0].spaceId, spaceId);
  current = { ...base, spaceId: DEFAULT_SPACE };
  detail.saveAiText();
  assert.equal(rows.length, 1);
});
