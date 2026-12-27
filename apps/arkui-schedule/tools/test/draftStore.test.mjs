import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import * as sha from '../.build/model/sha256.js';

registerHooks({
  resolve(specifier, context, next)
  {
    if (specifier.startsWith('.') && !specifier.endsWith('.js'))
    {

      return next(specifier + '.js', context);
    }

    return next(specifier, context);
  }
});

const draft = await import('../.build/model/draft.js');
const objects = await import('../.build/model/pageObjects.js');
const source = new URL('../../entry/src/main/ets/services/draftStore.ets', import.meta.url);
const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 };
const code = ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions }).outputText;

class Encoder
{
  encodeInto(text)
  {

    return new TextEncoder().encode(text);
  }
}

/** 在独立临时目录执行应用源码，按文件操作注入异常并模拟重启。 */
function sandbox(t)
{
  const root = fs.mkdtempSync(join(tmpdir(), 'schedule-pages-'));
  const writes = [];
  const fileIo = {
    ...fs,
    accessSync: fs.existsSync,
    listFileSync: fs.readdirSync,
    mkdirSync: (path, recursive) => fs.mkdirSync(path, { recursive }),
    openSync: path =>
    {
      writes.push(path);

      return { fd: fs.openSync(path, 'w') };
    },
    closeSync: file => fs.closeSync(file.fd),
    readTextSync: path => fs.readFileSync(path, 'utf8'),
    OpenMode: {}
  };
  const scheduleStore = { getFilesDir: () => root, isReady: () => true };
  const imports = new Map([
    ['@kit.CoreFileKit', { fileIo }],
    ['@kit.ArkTS', { util: { TextEncoder: Encoder } }],
    ['../model/draft', draft],
    ['../model/sha256', sha],
    ['./scheduleStore', { scheduleStore, describeError: () => '模拟异常' }]
  ]);
  const output = {};

  Function('require', 'exports', code)(name => imports.get(name), output);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  return { root, fileIo, writes, output, store: output.draftStore, restart: () => new output.DraftStore() };
}

function notebook(count = 14)
{
  const doc = draft.emptyDraft('book', { w: 1000, h: 500 });

  doc.current = count - 1;
  doc.pages = Array.from({ length: count }, (_, index) => ({
    id: 'p' + (index + 1), strokes: [], boxes: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.3 }]
  }));
  doc.pageObjects = '{"version":2,"pages":{"p14":[{"kind":"table","title":"表格📆"}]}}';

  return doc;
}

test('跨启动恢复超过旧上限的整本草稿，单页更新、调序、对象更新仅写变更内容', t =>
{
  const { store, writes, restart } = sandbox(t);
  const doc = notebook();
  const path = store.draftPath('book');
  const points = Array.from({ length: 5500 }, (_, i) => ({ x: i / 5500, y: 0.2 }));
  const stroke = { points, width: 2, color: 'ink', brush: 'pen', erase: false };
  let text;

  for (const page of doc.pages)
  {
    page.strokes.push(stroke);
  }
  text = JSON.stringify(doc);
  assert.ok(Buffer.byteLength(text) > draft.DRAFT_MAX_BYTES);
  store.saveDraftSync('book', text);
  assert.equal(writes.length, 16);
  assert.equal(writes.at(-1), path + '.pending');
  assert.deepEqual(JSON.parse(restart().readDraftSync('book')), doc);
  writes.length = 0;
  doc.pages[13].boxes = [];
  restart().saveDraftSync('book', JSON.stringify(doc));
  assert.equal(writes.length, 2);
  writes.length = 0;
  doc.pages.reverse();
  doc.current = 0;
  store.saveDraftSync('book', JSON.stringify(doc));
  assert.deepEqual(writes, [path + '.pending']);
  writes.length = 0;
  doc.pageObjects = '{"pages":{"p2":[{"kind":"image"}]}}';
  store.saveDraftSync('book', JSON.stringify(doc));
  assert.equal(writes.length, 2);
  assert.deepEqual(JSON.parse(restart().readDraftSync('book')), doc);
  assert.equal(fs.readdirSync(path + '.pages').length, 15);
});

test('旧版备用文件保留到迁移提交成功，擦除后不能由旧文件或未提交清单复活', t =>
{
  const { store, restart, fileIo } = sandbox(t);
  const path = store.draftPath('book');
  const original = JSON.stringify(notebook());
  const doc = notebook(20);
  const editorKey = 'editor.draft.record';

  fs.mkdirSync(store.draftsDir());
  fs.writeFileSync(path + '.tmp', original);
  assert.equal(store.hasDraft('book'), true);
  assert.equal(store.readDraftSync('book'), original);
  fileIo.renameSync = (from, to) =>
  {
    if (to === path)
    {
      throw new Error('模拟改名失败');
    }
    fs.renameSync(from, to);
  };
  assert.throws(() => store.saveDraftSync('book', JSON.stringify(doc)), /保存失败/);
  assert.equal(restart().readDraftSync('book'), original);
  fileIo.renameSync = fs.renameSync;
  store.saveDraftSync('book', JSON.stringify(doc));
  assert.deepEqual(JSON.parse(restart().readDraftSync('book')), doc);
  fs.writeFileSync(path + '.pending', fs.readFileSync(path));
  store.deleteDraftSync('book');
  store.deleteDraftSync('book');
  restart().saveTextSync(editorKey, '编辑器正文');
  assert.equal(restart().readTextSync(editorKey), '编辑器正文');
  assert.equal(restart().hasDraft('book'), false);
  assert.equal(restart().readDraftSync('book'), '');
  assert.deepEqual(fs.readdirSync(path + '.pages'), []);
});

for (const phase of ['短写', '刷盘失败', '页面改名失败', '清单改名失败'])
{
  test(phase + '时仍能恢复上一版，失败的首存不能被当作草稿', t =>
  {
    const { store, fileIo, restart } = sandbox(t);
    const path = store.draftPath('book');
    const old = notebook();
    const next = notebook(15);
    const text = JSON.stringify(next);

    store.saveDraftSync('book', JSON.stringify(old));
    if (phase === '短写')
    {
      fileIo.writeSync = (fd, data) => fs.writeSync(fd, data.slice(0, 1));
    }
    else if (phase === '刷盘失败')
    {
      fileIo.fsyncSync = () =>
      {
        throw new Error('模拟刷盘失败');
      };
    }
    else
    {
      fileIo.renameSync = (from, to) =>
      {
        if (phase === '页面改名失败' || to.endsWith('.json'))
        {
          throw new Error('模拟改名失败');
        }
        fs.renameSync(from, to);
      };
    }
    assert.throws(() => store.saveDraftSync('book', text), /保存失败/);
    assert.throws(() => store.saveDraftSync('first', text), /保存失败/);
    assert.equal(restart().hasDraft('first'), false);
    assert.equal(restart().readDraftSync('first'), '');
    assert.deepEqual(JSON.parse(restart().readDraftSync('book')), old);
    assert.ok(fs.existsSync(path));
    Object.assign(fileIo, { renameSync: fs.renameSync, fsyncSync: fs.fsyncSync, writeSync: fs.writeSync });
    restart().saveDraftSync('book', text);
    assert.deepEqual(JSON.parse(restart().readDraftSync('book')), next);
  });
}

test('损坏页、缺页、清单错序或损坏的旧文件阻止自动覆盖，异常不泄漏内容', t =>
{
  const { store, restart } = sandbox(t);
  const path = store.draftPath('book');
  const text = JSON.stringify(notebook());
  let head;
  let index;
  let page;
  let saved;

  store.saveDraftSync('book', text);
  head = fs.readFileSync(path, 'utf8');
  index = JSON.parse(head);
  page = join(path + '.pages', index.pages[0]);
  saved = fs.readFileSync(page, 'utf8');
  fs.writeFileSync(page, saved.replace('p1', 'p2'));
  assert.throws(() => restart().readDraftSync('book'), /损坏/);
  assert.throws(() => store.saveDraftSync('book', text), /损坏/);
  fs.unlinkSync(page);
  assert.throws(() => restart().readDraftSync('book'), /损坏/);
  assert.throws(() => store.saveDraftSync('book', text));
  assert.equal(fs.readFileSync(path, 'utf8'), head);
  fs.writeFileSync(page, saved);
  index.pages.reverse();
  fs.writeFileSync(path, JSON.stringify(index));
  assert.throws(() => restart().readDraftSync('book'), /损坏/);
  fs.writeFileSync(path, '模拟隐私内容');
  assert.throws(() => restart().readDraftSync('book'), /^Error: 手写草稿损坏或不完整，已保留原稿$/);
  assert.throws(() => store.saveDraftSync('book', text), /损坏/);
  assert.equal(fs.readFileSync(path, 'utf8'), '模拟隐私内容');
});

test('旧版正式文件无损升级，清除失败明确报错；擦除重试不会影响其他记录', t =>
{
  const { store, restart, fileIo } = sandbox(t);
  const path = store.draftPath('book');
  const original = notebook(3);
  const image = draft.emptyDraft('book', { w: 800, h: 600 });
  let text;

  delete original.pageObjects;
  text = JSON.stringify(original);
  fs.mkdirSync(store.draftsDir());
  fs.writeFileSync(path, text);
  assert.equal(store.readDraftSync('book'), text);
  image.pageObjects = '{"version":2,"pages":{"p1":[{"kind":"image"}]}}';
  store.saveDraftSync('book', JSON.stringify(image));
  store.saveDraftSync('other', text);
  assert.deepEqual(JSON.parse(restart().readDraftSync('book')), image);
  fileIo.unlinkSync = () =>
  {
    throw new Error('模拟删除失败');
  };
  assert.throws(() => store.deleteDraftSync('book'), /删除失败/);
  assert.equal(restart().hasDraft('book'), true);
  fileIo.unlinkSync = fs.unlinkSync;
  restart().deleteDraftSync('book');
  assert.equal(restart().hasDraft('book'), false);
  assert.deepEqual(JSON.parse(restart().readDraftSync('other')).pages, original.pages);
});

test('超限时不读入大文件、不裁页、不覆盖可恢复版本', t =>
{
  const { store, restart, fileIo } = sandbox(t);
  const text = JSON.stringify(notebook());
  const limit = JSON.stringify(notebook(draft.DRAFT_RECOVERY_PAGES + 1));

  store.saveDraftSync('book', text);
  assert.throws(() => store.saveDraftSync('book', limit), /超过/);
  assert.deepEqual(JSON.parse(restart().readDraftSync('book')), JSON.parse(text));
  fileIo.statSync = () => ({ size: draft.DRAFT_RECOVERY_BYTES + 1 });
  fileIo.readTextSync = () => assert.fail('超限文件不能读入内存');
  assert.throws(() => restart().readDraftSync('book'), /超过/);
  assert.throws(() => store.saveDraftSync('book', text), /超过/);
});

// 用同一套临时文件系统执行真实自动暂存逻辑，记录发给后台的页数及编码笔数。
async function capture(t, count, threaded = false)
{
  const { store, restart, writes, fileIo, output, root } = sandbox(t);
  const { StrokeHistory } = await import('../.build/model/strokeHistory.js');
  const path = new URL('../../entry/src/harmony/ets/handwriting/InkAutosave.ets', import.meta.url);
  const module = {};
  const source = fs.readFileSync(path, 'utf8').replaceAll('@Concurrent', '');
  const compiled = ts.transpileModule(source, { compilerOptions }).outputText;
  const worker = threaded ? new Worker(new URL('./inkTaskWorker.mjs', import.meta.url), {
    workerData: { root, store: code, ink: compiled }
  }) : null;
  const board = {
    pageIds: Array.from({ length: count }, (_, i) => 'p' + (i + 1)), history: new StrokeHistory(count),
    current: 0, canvasW: 1200, canvasH: 800, regionsAt: () => []
  };
  const metrics = {
    strokes: 0, pages: 0, delay: null, dispatched: 0, maxPoints: 0, maxStrokes: 0,
    threads: new Set(), beforePublish: null, onSlice: null, phases: new Set()
  };
  const taskpool = {
    async execute(operation, batch)
    {
      const phase = operation.name;
      let result;

      metrics.phases.add(phase);
      if (phase === 'encodeInk')
      {
        const points = batch.strokes.reduce((total, item) => total + item.points.length, 0);

        metrics.maxPoints = Math.max(metrics.maxPoints, points);
        metrics.maxStrokes = Math.max(metrics.maxStrokes, batch.strokes.length);
        metrics.dispatched = performance.now();
        metrics.onSlice?.();
      }
      if (phase === 'stageInk')
      {
        metrics.pages = batch.batch.pages.filter(page => !page.digest).length;
      }
      if (phase === 'publishInk')
      {
        metrics.beforePublish?.();
      }
      if (worker)
      {
        const reply = once(worker, 'message');
        let message;

        worker.postMessage({ phase, batch });
        [message] = await reply;

        assert.equal(message.error, undefined, message.error);
        metrics.threads.add(message.threadId);
        result = message.result;
      }
      else
      {
        result = operation(structuredClone(batch));
      }
      if (phase === 'stageInk' && metrics.delay)
      {
        await metrics.delay();
      }

      return result;
    }
  };
  const imports = new Map([
    ['@kit.ArkTS', { taskpool, collections: { Array } }], ['../model/pageObjects', objects],
    ['../services/draftStore', output], ['../model/draft', {
      ...draft,
      toDraftStrokes(strokes, w, h)
      {
        metrics.strokes += strokes.length;

        return draft.toDraftStrokes(strokes, w, h);
      }
    }]
  ]);

  if (worker)
  {
    t.after(() => worker.terminate());
  }
  Function('require', 'exports', compiled)(name => imports.get(name), module);

  return { board, saver: new module.InkAutosave(), metrics, store, restart, writes, fileIo };
}

test('自动暂存长篇手写时仅追加笔画，换页只更新清单，旋转和撤销不丢笔画', async t =>
{
  const { board, saver, metrics, restart, writes, store } = await capture(t, 8);
  const save = () => saver.save('book', board, null, () => true);
  const stroke = {
    color: '#102030', brush: 'pen', width: 2, erase: false,
    points: Array.from({ length: 100 }, (_, i) => ({ x: 10 + i * 3, y: 700 - i * 5 }))
  };
  const full = notebook(8);
  let started;
  let baseline;
  let uiTime;
  let doc;

  full.canvas = { w: 1200, h: 800 };
  full.pageObjects = '';
  for (let page = 0; page < 8; page++)
  {
    for (let index = 0; index < 160; index++)
    {
      board.history.push(page, stroke);
    }
  }
  started = performance.now();
  for (let page = 0; page < 8; page++)
  {
    full.pages[page].boxes = [];
    full.pages[page].strokes = draft.toDraftStrokes(board.history.strokesAt(page), 1200, 800);
  }
  store.saveDraftSync('book', JSON.stringify(full));
  baseline = performance.now() - started;
  assert.equal(await save(), true);
  assert.equal(metrics.pages, 8);
  board.current = 7;
  board.history.push(7, { ...stroke, erase: true });
  metrics.strokes = 0;
  writes.length = 0;
  started = performance.now();
  assert.equal(await save(), true);
  uiTime = metrics.dispatched - started;
  assert.equal(metrics.strokes, 1);
  assert.equal(metrics.pages, 1);
  assert.equal(writes.length, 2);
  t.diagnostic('128000 点旧同步保存 ' + baseline.toFixed(1) + ' ms，热页追加一笔至移交后台 ' +
    uiTime.toFixed(1) + ' ms，后台写盘时间另计');
  board.current = 0;
  writes.length = 0;
  await save();
  assert.equal(metrics.pages, 0);
  assert.equal(writes.length, 1);
  doc = JSON.parse(restart().readDraftSync('book'));
  assert.equal(doc.current, 0);
  assert.equal(doc.pages[7].strokes.length, 161);
  assert.equal(doc.pages[7].strokes[160].erase, true);
  board.history.undoLast(7);
  board.history.rescale(0.5, 1);
  board.canvasW = 600;
  await save();
  assert.equal(metrics.pages, 8);
  assert.deepEqual(JSON.parse(restart().readDraftSync('book')).pages, full.pages);
});

test('延迟的后台任务不会覆盖新版本，写入中断可恢复，清零和重试正确', async t =>
{
  const { board, saver, metrics, restart, fileIo, store } = await capture(t, 1);
  const stroke = { points: [{ x: 4, y: 9 }], width: 2, color: '#001122', brush: 'pen', erase: false };
  const save = () => saver.save('book', board, null, () => true);
  const rename = fileIo.renameSync;
  let original;

  board.history.push(0, stroke);
  await save();
  original = store.readDraftSync('book');
  board.history.push(0, stroke);
  metrics.delay = () => saver.invalidate();
  assert.equal(await save(), false);
  assert.equal(restart().readDraftSync('book'), original);
  metrics.delay = null;
  fileIo.renameSync = (from, target) =>
  {
    if (target === store.draftPath('book'))
    {
      throw new Error('模拟中断');
    }
    rename(from, target);
  };
  await assert.rejects(save());
  assert.equal(restart().readDraftSync('book'), original);
  fileIo.renameSync = rename;
  assert.equal(await save(), true);
  assert.equal(JSON.parse(restart().readDraftSync('book')).pages[0].strokes.length, 2);
  board.history.clearPage(0);
  assert.equal(await save(), true);
  assert.equal(restart().hasDraft('book'), false);
});

test('独立线程编码和提交超长笔迹，切页、撤销分叉、收笔与迟到的发布互不覆盖', async t =>
{
  const { board, saver, metrics, restart, store, fileIo } = await capture(t, 2, true);
  const save = () => saver.save('book', board, null, () => true);
  const stroke = {
    color: '#123456', width: 2, erase: false, brush: 'pen',
    points: Array.from({ length: 8197 }, (_, i) => ({ x: i % 1200, y: i % 800 }))
  };
  const small = { ...stroke, points: [{ x: 25, y: 55 }] };
  const originalWrite = fileIo.writeSync;
  const originalRename = fileIo.renameSync;
  let restored;
  let last;
  let yielded = false;

  for (let index = 0; index < 128; index++)
  {
    board.history.push(0, small);
  }
  board.history.push(0, stroke);
  metrics.onSlice = () =>
  {
    metrics.onSlice = null;
    board.current = 1;
    board.history.push(1, small);
    setTimeout(() =>
    {
      yielded = true;
    }, 0);
  };
  fileIo.writeSync = fileIo.renameSync = () => assert.fail('自动暂存不应在输入线程写入或发布');
  assert.equal(await save(), true);
  assert.equal(yielded, true);
  assert.deepEqual([...metrics.phases], ['encodeInk', 'stageInk', 'publishInk']);
  assert.ok([...metrics.threads].every(id => id > 0) && metrics.threads.size > 0);
  assert.equal(metrics.maxPoints, 2048);
  assert.equal(metrics.maxStrokes, 32);
  restored = JSON.parse(restart().readDraftSync('book'));
  assert.equal(restored.current, 0);
  assert.equal(restored.pages[1].strokes.length, 0);
  assert.deepEqual(restored.pages[0].strokes.at(-1), draft.toDraftStrokes([stroke], 1200, 800)[0]);
  board.history.undoLast(0);
  board.history.push(0, { ...small, color: '#ff0000' });
  assert.equal(await save(), true);
  restored = JSON.parse(restart().readDraftSync('book'));
  assert.equal(restored.current, 1);
  assert.equal(restored.pages[1].strokes.length, 1);
  assert.equal(restored.pages[0].strokes.at(-1).color, '#ff0000');
  board.history.push(0, small);
  metrics.beforePublish = () =>
  {
    fileIo.writeSync = originalWrite;
    fileIo.renameSync = originalRename;
    saver.invalidate();
    restored.current = 0;
    store.saveDraftSync('book', JSON.stringify(restored));
    last = store.readDraftSync('book');
  };
  assert.equal(await save(), false);
  assert.equal(restart().readDraftSync('book'), last);
  metrics.beforePublish = null;
  board.history.clearPage(0);
  board.history.clearPage(1);
  assert.equal(await save(), true);
  assert.equal(restart().hasDraft('book'), false);
});

test('对象和框在后台编码，保存期间拒绝重入，单独修改框仍能提交', async t =>
{
  const { board, saver, metrics, restart } = await capture(t, 1, true);
  const box = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
  const tables = { p1: [objects.makePageObject('demo', 'table', box, { rows: 2, cols: 3 })] };
  const save = () => saver.save('book', board, tables, () => true);
  let overlap;
  let restored;

  board.regionsAt = () => [box];
  metrics.onSlice = () =>
  {
    overlap = save();
  };
  assert.equal(await save(), true);
  assert.equal(await overlap, false);
  restored = JSON.parse(restart().readDraftSync('book'));
  assert.equal(restored.pageObjects, objects.serializePageObjects(tables));
  assert.deepEqual(restored.pages[0].boxes, [box]);
  board.regionsAt = () => [];
  assert.equal(await save(), true);
  restored = JSON.parse(restart().readDraftSync('book'));
  assert.deepEqual(restored.pages[0].boxes, []);
  assert.equal(restored.pageObjects, objects.serializePageObjects(tables));
});
