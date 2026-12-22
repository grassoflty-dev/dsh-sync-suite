import { test } from 'node:test';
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

  return { fileIo, writes, store: output.draftStore, restart: () => new output.DraftStore() };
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
