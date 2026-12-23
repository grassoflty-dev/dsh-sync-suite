import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { groupRecords } from '../.build/model/timelineGroups.js';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const {
  describeRestore, draftKey, parseEditorDraft, serializeEditorDraft, shouldPersistDraft
} = await import('../.build/model/editorDraft.js');

hooks.deregister();

function ui(file)
{
  const path = new URL('../../entry/src/main/ets/' + file + '.ets', import.meta.url);

  return readFileSync(path, 'utf8');
}

const pane = ui('pages/panes/SchedulePane');
const editor = ui('components/RecordEditorView');
const picker = ui('components/TimelineChooser');
const group = 'a'.repeat(32);
const other = 'b'.repeat(32);
const draft = {
  recordId: '', title: '明日计划', body: '复核', savedAt: 1000, timelineId: group, formDate: '2026-12-22'
};

test('目录选择与重命名均触发同步，重命名提交开始编辑时的版本', () =>
{
  assert.match(picker, /timelineGroups\.create\(this\.query\.trim\(\), this\.spaceId\);\s*recordWriter\.triggerSync\(\)/);
  assert.match(picker, /group\.name\.toLowerCase\(\)\.includes\(keyword\)/);
  assert.match(pane, /this\.renameRevision = current\.revision/);
  assert.match(pane, /timelineGroups\.rename\(this\.timelineId, this\.newName\.trim\(\), this\.renameRevision, this\.spaceId\);\s*recordWriter\.triggerSync\(\)/);
});

test('时间线不受所选日期、隐藏搜索或已完成状态影响，行中显示日期', () =>
{
  const records = [
    { id: 'late', ts: '2026-12-21T10:00:00Z', done: false, timelineId: group },
    { id: 'other', ts: '2026-12-20T05:00:00Z', done: false, timelineId: other },
    { id: 'early', ts: '2026-12-20T10:00:00Z', done: true, timelineId: group },
    { id: 'legacy', ts: '2026-12-19T05:00:00Z', done: false }
  ];

  assert.deepEqual(groupRecords(records, group).map(item => item.id), ['early', 'late']);
  assert.ok(pane.includes('groupRecords(timelineStore.readAll(), this.timelineId, this.spaceId)'));
  assert.ok(pane.includes("this.tab === 'timeline' ? makeFilter('', 'all', '')"));
  assert.ok(ui('components/RecordRow').includes('recordDateKey(this.record.ts)'));
});

test('横竖屏均预选当前时间线，新建时可选日期或手写', () =>
{
  assert.ok(pane.includes("'timelineId': this.tab === 'timeline' ? this.timelineId : ''"));
  assert.ok(pane.includes("this.editorTimelineId = this.tab === 'timeline' ? this.timelineId : ''"));
  assert.ok(pane.includes('defaultTimelineId: this.editorTimelineId'));
  assert.ok(ui('pages/Edit').includes('defaultTimelineId: this.defaultTimelineId'));
  assert.ok(editor.includes('this.timelineId = this.defaultTimelineId'));
  assert.ok(editor.includes('this.applyPickedDate(dateKey)'));
  assert.ok(editor.includes('this.maybeAutoSaveAfterInk(applied)'));
  assert.ok(editor.includes('this.TimelineField()'));
});

test('编辑原记录，允许改选、显式清空或保留手写对象', () =>
{
  assert.ok(picker.includes("this.onSelect('')"));
  assert.ok(editor.includes('this.originalTimelineId = record.timelineId'));
  assert.ok(editor.includes('this.timelineId = id;'));
  assert.ok(editor.includes('this.timelineId !== this.originalTimelineId'));
  assert.match(editor, /this\.timelineId\.length > 0 \|\| this\.originalTimelineId\.length > 0\)\s*\{\s*record\.timelineId = this\.timelineId;/);
  assert.ok(editor.includes('id: this.recordId.length > 0 ? this.recordId : newRecordId()'));
  assert.ok(editor.includes('this.pageObjectsJson = record.pageObjects'));
  assert.ok(editor.includes('record.pageObjects = this.pageObjectsJson;'));
});

test('新建草稿按发起位置隔离，已保存记录始终按记录标识恢复', () =>
{
  assert.notEqual(draftKey('', group), draftKey(''));
  assert.notEqual(draftKey('', group), draftKey('', other));
  assert.equal(draftKey('old', group), draftKey('old'));
  assert.deepEqual(parseEditorDraft(serializeEditorDraft(draft)), draft);
  assert.ok(describeRestore(parseEditorDraft(serializeEditorDraft(draft)), 1100).length > 0);
});

test('草稿只改时间线或日期也会保存，旧草稿不抹掉原有关联', () =>
{
  const clear = { ...draft, timelineId: '' };
  const shifted = { ...draft, formDate: '2026-12-23' };
  const old = { recordId: 'old', title: '早期草稿', body: '', savedAt: 50 };

  assert.equal(shouldPersistDraft(draft, clear, 1000, 2000), true);
  assert.equal(shouldPersistDraft(draft, shifted, 1000, 2000), true);
  assert.deepEqual(parseEditorDraft(serializeEditorDraft(clear)), clear);
  assert.deepEqual(parseEditorDraft(JSON.stringify(old)), old);
  assert.ok(editor.includes('if (draft.timelineId !== undefined)'));
  assert.ok(editor.includes('this.timelineId = draft.timelineId;'));
  assert.ok(editor.includes('this.formDate = draft.formDate;'));
});
