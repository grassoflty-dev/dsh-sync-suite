import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixture, source } from './pageFixture.mjs';
import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('editableInk.test.mjs');

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const ink = await import('../.build/model/editableInk.js');
const drafts = await import('../.build/model/draft.js');
const { DEFAULT_SPACE, spaceOf } = await import('../.build/model/timelineGroups.js');
const formDrafts = await import('../.build/model/editorDraft.js');
const { resolveSaveTs } = await import('../.build/model/recordSaveTs.js');
const { cloneRecord } = await import('../.build/model/types.js');
const { buildV2RecordsText } = await import('../.build/model/exportImport.js');
const { parseTimelineDay } = await import('../.build/model/timeline.js');

hooks.deregister();

const editor = source('components/RecordEditorView');
const stamp = '2026-09-08T10:00:10+08:00';
const key = 'r-22';
const legacy = { sha256: 'f'.repeat(64), name: 'old.jpg', pageIndex: 4 };

function board(draftKey, count)
{
  const pages = [];
  const media = [];
  const stroke = {
    points: [{ x: 0.2, y: 0.4, time: 314159 }, { x: 0.3, y: 0.3 }],
    width: 2, color: '#000000', brush: 'pen', erase: false
  };

  for (let i = 0; i < count; i++)
  {
    pages.push({ id: 'p' + (17 + i), boxes: [], strokes: [stroke] });
    media.push({ sha256: i.toString(16).padStart(64, 'b'), name: i + '.jpg', pageIndex: i });
  }

  return {
    media, doc: { version: 1, draftKey, pages, updatedAt: 271828, canvas: { w: 400, h: 600 }, current: 0 }
  };
}

test('跨页重开和替换只影响本次管理的页，原截图与旧对象保留，备份不包含本机草稿信息', () =>
{
  const { doc, media } = board(key, 13);
  const oldObjects = '{"version":2,"legacy":true}';
  const normalized = drafts.parseDraft(JSON.stringify(doc), key).doc;
  const first = ink.replaceInk('', oldObjects, [legacy], normalized, media);
  const sourceDoc = JSON.parse(ink.editableSource(first.document, first.objects, key));
  const next = ink.replaceInk(first.document, first.objects, first.attachments, sourceDoc, media);
  const reduced = { ...sourceDoc, pages: sourceDoc.pages.slice(1) };
  const refs = media.slice(1).map((item, i) => ({ ...item, pageIndex: i }));
  const final = ink.replaceInk(next.document, next.objects, next.attachments, reduced, refs);
  const record = cloneRecord({
    id: key, ts: stamp, title: '曲线', body: '正文', timelineId: 't1', author: '测试', done: true,
    attachments: final.attachments, inkDocument: final.document, pageObjects: final.objects, ai_processed: false
  });
  const date = stamp.slice(0, 10);
  const text = buildV2RecordsText(date, [record]);
  const restored = parseTimelineDay(text, date).day.allRecords[0];

  assert.deepEqual(next, first);
  assert.deepEqual(final.attachments[0], legacy);
  assert.equal(final.attachments[1].pageIndex, 5);
  assert.equal(final.attachments.length, 13);
  assert.equal(final.objects, oldObjects);
  assert.equal(restored.inkDocument, final.document);
  assert.equal(JSON.parse(restored.inkDocument).pages[0].id, 'p18');
  assert.doesNotMatch(restored.inkDocument, /draftKey|updatedAt|canvas|314159|271828/);
  assert.throws(() => ink.replaceInk('', '', [], reduced, refs.slice(1)));
  assert.throws(() => ink.editableSource('{"version":2}', '', key));
});

/** 实际执行编辑器的回填、落盘和重启恢复分支，只替换系统存储及文件接口。 */
function form(recordId = key, local = new Map(), spaceId = DEFAULT_SPACE)
{
  const events = [];
  const data = new Map();
  const rows = [];
  const writingKey = formDrafts.spaceDraftKey(recordId || 'new-100', spaceId);
  const { doc, media } = board(writingKey, 2);
  const AppStorage = { get: data.get.bind(data), setOrCreate: data.set.bind(data) };
  const draftStore = {
    hasDraft: local.has.bind(local), readDraftSync: local.get.bind(local), saveDraftSync: local.set.bind(local),
    saveTextSync: local.set.bind(local), readTextSync: local.get.bind(local),
    deleteDraftSync: id => events.push('remove:' + id)
  };
  const attachmentStore = { publishInk: day => events.push('media:' + day) };
  const context = {
    DEFAULT_SPACE, spaceOf, timelineStore: { findById: () => ({ id: recordId, ts: stamp, spaceId }) },
    timelineGroups: { list: () => [{ id: 'work', spaceId }] },
    ...ink, ...drafts, ...formDrafts, resolveSaveTs, draftStore, attachmentStore, AppStorage,
    recordWriter: { writeRecord: row => rows.push(row) && events.push('record') },
    promptAction: { showToast() {} }, toastMsFor: () => 0, describeError: String,
    scheduleStore: { isReady: () => true }, parseAttachmentList: JSON.parse,
    SAVED_MARKER_KEY: 'marker', encodeSavedMarker: JSON.stringify, newRecordId: () => 'fresh', nowIso: () => stamp
  };
  const view = fixture(editor, [
    'onRefreshTick', 'applyPendingInkResult', 'acceptInk', 'keepInkReceipt', 'recoverInkReceipt',
    'maybeAutoSaveAfterInk', 'dismissInk', 'preserveLocalWriting', 'buildDraft', 'writingDraftKey', 'save', 'contentChanged'
  ], context);

  local.set(writingKey, JSON.stringify(doc));
  data.set('handwriting.owner', writingKey);
  data.set('handwriting.savedDraft', JSON.stringify(doc));
  data.set('handwriting.attachments', JSON.stringify(media));
  data.set('handwriting.autosave', '1');
  Object.assign(view, {
    spaceId, recordId, writingDraftKeyValue: recordId ? '' : 'new-100', title: recordId ? '示例' : '', body: '原文',
    originalTs: recordId ? stamp : '', originalTitle: '示例', originalBody: '原文',
    formDate: '2026-10-08', ocrText: '已识别', originalOcrTime: stamp, originalAiStructured: '先前摘要',
    originalAiProcessed: true, author: '测试', done: true, timelineId: 'work', originalTimelineId: 'work',
    loaded: true, ready: true, inkDocument: '', pageObjectsJson: '', attachments: recordId ? [legacy] : [],
    inkReceiptKey: '', inkReturned: false, onDirtyChange: null,
    refreshAttachmentThumbs() {}, notifyDirty() {}, clearPersistTimer() {}, savedMarkerOf: row => row.id,
    onSaved() {}, forgetDraft: id => local.delete(id),
    persistNow: draft => local.set('form', formDrafts.serializeEditorDraft(draft))
  });

  return { view, events, data, rows, local, context };
}

test('保存手写无需识别，已有日程保留日期、身份、状态、正文、摘要和时间线，回填消费一次', () =>
{
  const { view, events, rows } = form();

  view.onRefreshTick();
  view.onRefreshTick();
  assert.deepEqual(events, ['media:2026-09-08', 'record', 'remove:' + key]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, key);
  assert.equal(rows[0].title, '示例');
  assert.equal(rows[0].body, '原文');
  assert.equal(rows[0].timelineId, 'work');
  assert.equal(rows[0].ocr_text, '已识别');
  assert.equal(rows[0].ai_structured, '先前摘要');
  assert.equal(rows[0].done, true);
  assert.equal(rows[0].attachments.length, 3);
});

test('标题待填时只落本机，重启后可选日期保存并保留获准插入的识别内容', () =>
{
  const start = form('');
  const fresh = form('', start.local);

  start.data.set('handwriting.result', '识别内容');
  start.data.set('handwriting.ocrText', '识别内容');
  start.view.onRefreshTick();
  assert.equal(start.view.needsTitle, true);
  assert.equal(start.events.length, 0);
  const saved = formDrafts.parseEditorDraft(start.local.get('form'));

  fresh.view.writingDraftKeyValue = '';
  fresh.view.body = saved.body;
  fresh.view.recoverInkReceipt(saved);
  fresh.view.title = '已填标题';
  fresh.view.formDate = '2026-11-01';
  fresh.view.save();
  assert.deepEqual(fresh.events, ['media:2026-11-01', 'record', 'remove:new-100']);
  assert.equal(fresh.rows[0].body, '原文\n识别内容');
  assert.equal(fresh.rows[0].ocr_text, '已识别\n识别内容');
  assert.equal(fresh.rows[0].id, 'fresh');
  assert.equal(fresh.rows[0].inkDocument, start.view.inkDocument);
});

test('错配回填不会写盘，媒体失败或账本失败都不清草稿，重试成功后才清理', () =>
{
  const stale = form();
  const retry = form();
  const publish = retry.context.attachmentStore.publishInk;
  const write = retry.context.recordWriter.writeRecord;
  const fail = () =>
  {
    throw new Error('本机空间不足');
  };

  stale.data.set('handwriting.savedDraft', JSON.stringify(board('other', 2).doc));
  stale.view.onRefreshTick();
  assert.equal(stale.events.length, 0);
  assert.equal(stale.view.attachments.length, 1);
  assert.equal(stale.data.get('handwriting.autosave'), '');
  retry.context.attachmentStore.publishInk = fail;
  retry.view.onRefreshTick();
  assert.equal(retry.events.length, 0);
  assert.equal(retry.view.inkReturned, true);
  retry.context.attachmentStore.publishInk = publish;
  retry.context.recordWriter.writeRecord = fail;
  retry.view.save();
  assert.deepEqual(retry.events, ['media:2026-09-08']);
  retry.context.recordWriter.writeRecord = write;
  retry.view.save();
  assert.deepEqual(retry.events, ['media:2026-09-08', 'media:2026-09-08', 'record', 'remove:' + key]);
});

test('回填后又直接退出手写板，后续笔迹留在本机并跟随新编号，不覆盖已确认版本', () =>
{
  const created = form('');
  const newer = board('new-100', 3);

  created.view.onRefreshTick();
  created.local.set('new-100', JSON.stringify(newer.doc));
  created.view.title = '仅保存已确认版本';
  created.view.save();
  assert.equal(JSON.parse(created.rows[0].inkDocument).pages.length, 2);
  assert.equal(JSON.parse(created.local.get('fresh')).pages.length, 3);
  assert.deepEqual(created.events, ['media:2026-10-08', 'record', 'remove:new-100']);
});

test('默认键兼容旧版，非默认空间组合长标识时不同的末尾也能区分', () =>
{
  const space = 'a'.repeat(32);
  const first = 'b'.repeat(31) + '1';
  const second = 'b'.repeat(31) + '2';
  const keyOf = id => drafts.sanitizeDraftKey(formDrafts.draftKey('', id, space));

  assert.equal(formDrafts.draftKey('', '', DEFAULT_SPACE), 'editor.draft.new');
  assert.equal(formDrafts.draftKey(key, first, DEFAULT_SPACE), 'editor.draft.' + key);
  assert.equal(formDrafts.spaceDraftKey('new-100', DEFAULT_SPACE), 'new-100');
  assert.notEqual(keyOf(first), keyOf(second));
  assert.notEqual(formDrafts.draftKey(key, first, space), formDrafts.draftKey(key, first));
  assert.throws(() => formDrafts.spaceDraftKey(key, 'bad'));
});

test('手写回填只由发起的空间消费，错位刷新不会清除自动保存标记或另一空间的本机笔迹', () =>
{
  const space = 'c'.repeat(32);
  const session = form(key, new Map(), space);
  const owner = session.data.get('handwriting.owner');

  session.view.spaceId = DEFAULT_SPACE;
  session.view.onRefreshTick();
  assert.equal(session.rows.length, 0);
  assert.equal(session.data.get('handwriting.autosave'), '1');
  assert.ok(session.data.get('handwriting.savedDraft'));
  session.view.spaceId = space;
  session.view.onRefreshTick();
  assert.equal(session.rows[0].spaceId, space);
  assert.equal(session.rows[0].id, key);
  assert.equal(session.rows[0].ts.slice(0, 10), stamp.slice(0, 10));
  assert.deepEqual(session.events, ['media:2026-09-08', 'record', 'remove:' + owner]);
  assert.notEqual(owner, key);
});

test('未命名手写日程在其他空间无法读取回执，返回原空间后仍可保存', () =>
{
  const space = 'd'.repeat(32);
  const first = form('', new Map(), space);
  const other = form('', first.local, DEFAULT_SPACE);
  const restored = form('', first.local, space);
  let draft;

  first.view.onRefreshTick();
  draft = formDrafts.parseEditorDraft(first.local.get('form'));
  assert.equal(first.local.has(draft.inkReceipt), false);
  other.view.recoverInkReceipt(draft);
  assert.equal(other.view.inkReturned, false);
  restored.view.recoverInkReceipt(draft);
  assert.equal(restored.view.inkReturned, true);
  restored.view.title = '新建手写';
  restored.view.save();
  assert.equal(restored.rows[0].spaceId, space);
  assert.equal(restored.rows[0].inkDocument, first.view.inkDocument);
});
