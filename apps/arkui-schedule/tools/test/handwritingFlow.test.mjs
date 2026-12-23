import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

registerHooks({
  resolve(name, context, next)
  {
    if (name.startsWith('.') && !name.endsWith('.js'))
    {
      return next(name + '.js', context);
    }

    return next(name, context);
  }
});

const models = {};
const options = { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } };
const root = new URL('../../entry/src/harmony/ets/', import.meta.url);
const source = readFileSync(new URL('pages/Handwriting.ets', root), 'utf8');
const manager = readFileSync(new URL('ocr/OcrBatchManager.ets', root), 'utf8');
const runtime = ts.transpileModule(manager, options).outputText;

for (const name of ['attachments', 'pageCapture', 'pageObjects', 'tableOcr', 'sha256', 'draft', 'strokeHistory'])
{
  models['../model/' + name] = await import('../.build/model/' + name + '.js');
}

/** 提取真实页面方法并注入模拟设备接口，避免在宿主机运行 ArkUI 视图构建器。 */
function compileBoard()
{
  const methods = [
    'finish', 'packRefs', 'imagePath', 'handoff', 'dismissPreview', 'cancelOperation',
    'pageIndex', 'pageTotal', 'buildDraftDoc', 'hasAnyObject', 'mergeObjectMasks', 'collectTableTasks',
    'composeBodyWithObjects', 'placeholderOf', 'markdownMap', 'restoreDraft', 'applyPendingDraft'
  ];
  const body = methods.map(name =>
  {
    const start = source.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
    const end = source.indexOf('\n  }\n', start);

    assert.ok(start > 0 && end > start, name);

    return source.slice(start, end + 5);
  });

  return ts.transpileModule('export class Board {' + body.join('\n') + '}', options).outputText;
}

const boardCode = compileBoard();
const sha = models['../model/sha256'].sha256Hex;
const imageId = 'a'.repeat(64);

function fixture(failure = '')
{
  const calls = { active: 0, max: 0, init: 0, recognized: [], saved: [], errors: [], back: 0 };
  const slots = new Map([['handwriting.owner', 'book']]);
  const kit = {};
  const page = {};
  const draftStore = {
    readDraftSync: key => slots.get(key) || '',
    saveDraftSync(key, json)
    {
      if (failure === 'disk')
      {
        throw new Error('写入失败');
      }
      slots.set(key, json);
    }
  };
  const attachmentStore = {
    sourcePath: hash => 'local/' + hash,
    mediaPath: (date, hash) => date + '/' + hash,
    savePageJpeg(bytes, pageIndex)
    {
      const sha256 = sha(new Uint8Array(bytes));

      assert.ok(slots.get('book'));
      calls.saved.push(new Uint8Array(bytes)[0]);

      return { sha256, pageIndex };
    }
  };
  const image = {
    createImagePacker: () => ({
      release: async () => {},
      packing: async pixel => Uint8Array.of(pixel.value).buffer
    })
  };
  const textRecognition = {
    init: async () => calls.init++,
    release: async () => {},
    async recognizeText({ pixelMap })
    {
      calls.recognized.push(pixelMap.value);
      if (failure === 'recognition')
      {
        throw new Error('识别失败');
      }

      return { value: '第' + pixelMap.value + '份文字' };
    }
  };
  const componentSnapshot = {
    async get(id)
    {
      assert.equal(id, 'hw-page-' + ids[current]);
      if (failure === 'capture' && current === 2)
      {
        throw new Error('截图失败');
      }
      if (failure === 'cancel' && current === 1)
      {
        board.cancelOperation();
      }
      calls.active++;
      calls.max = Math.max(calls.max, calls.active);

      return {
        value: current + (masked ? 100 : 0),
        getImageInfo: async () => ({ size: { width: 100, height: 100 } }),
        release: async () => calls.active--
      };
    }
  };
  const imports = {
    ...models, '@kit.ArkUI': { componentSnapshot }, '@kit.ImageKit': { image },
    '@kit.CoreVisionKit': { textRecognition }
  };
  const env = Object.assign({}, ...Object.values(models), {
    draftStore, attachmentStore,
    AppStorage: { setOrCreate: (key, value) => slots.set(key, value), get: key => slots.get(key) },
    router: { back: () => calls.back++, getParams: () => ({ sourceDate: '2026-01-01' }) },
    fs: { accessSync: path => failure !== 'image' && path === '2026-01-01/' + imageId },
    promptAction: { showToast: info => calls.errors.push(info.message) },
    HANDWRITING_PAGE_ID_PREFIX: 'hw-page-', DRAFT_TOAST_SAVE_FAILED: '写入失败',
    DRAFT_TOAST_RESTORED: '已恢复', getContext: () => ({}), scheduleStore: { ensureReady: async () => {} }
  });
  const ids = Array.from({ length: 14 }, (_, index) => 'p' + (14 - index));
  const history = new env.StrokeHistory(ids.length);
  const pagerState = {
    pages: ids.length, current: 9, history, pageIds: ids, canvasW: 200, canvasH: 400,
    regionsAt: () => [], regionsList: () => ids.map(() => []),
    jumpTo: index => pagerState.current = index,
    snapshotIds: prefix => ids.map(id => prefix + id),
    maskPage: async () => masked = true,
    restorePages(next)
    {
      this.history = new env.StrokeHistory(next.length);
      this.pageIds = next;
      this.pages = next.length;

      return true;
    }
  };
  let current = 0;
  let masked = false;
  let board;

  attachmentStore.ensureReady = async () => {};
  Function('require', 'exports', runtime)(name => imports[name], kit);
  Function('exports', 'OcrBatchManager', ...Object.keys(env), boardCode)(
    page, kit.OcrBatchManager, ...Object.values(env)
  );
  history.push(13, {
    points: [{ x: 100, y: 300 }], width: 2, brush: 'pen', color: '#000000', erase: false
  });
  board = Object.assign(new page.Board(), {
    draftKey: 'book', pagerState, previewText: '', restoring: false, restoreProblem: '',
    closeOverlays() {}, clearDraftTimer() {}, replayCurrentPage() {}, onPageSwitched() {},
    resolveRecordDateKey: () => '2026-02-02',
    objectsByPage: {
      p12: [{ id: 'photo', kind: 'image', x: 0.1, y: 0.2, w: 0.4, h: 0.4, sha256: imageId, name: 'test.jpg' }]
    },
    async preparePage(index)
    {
      if (index !== current)
      {
        masked = false;
      }
      current = index;
      pagerState.jumpTo(index);
    }
  });

  return { board, calls, slots };
}

test('保存十四页原图不启动识别，旧日期插图和新笔迹一起回传，重开保留页号', async () =>
{
  const { board, calls, slots } = fixture();
  const next = fixture();
  let doc;
  let refs;

  await board.finish();
  assert.equal(calls.init, 0);
  assert.equal(calls.max, 1);
  assert.equal(calls.active, 0);
  assert.equal(calls.saved.length, 14);
  assert.equal(calls.back, 1);
  assert.equal(slots.get('handwriting.autosave'), '1');
  assert.equal(slots.get('handwriting.ocrText'), '');
  assert.equal(slots.get('handwriting.result'), '');
  assert.equal(slots.get('handwriting.savedDraft'), slots.get('book'));
  doc = JSON.parse(slots.get('book'));
  refs = JSON.parse(slots.get('handwriting.attachments'));
  assert.equal(doc.pageObjects, slots.get('handwriting.pageObjects'));
  assert.equal(refs.length, 15);
  assert.equal(refs[14].sha256, imageId);
  assert.equal(refs[14].pageIndex, 2);
  next.slots.set('handwriting.sourceDraft', slots.get('book'));
  next.board.pagerState.canvasW = 400;
  next.board.pagerState.canvasH = 200;
  await next.board.restoreDraft();
  assert.equal(next.board.restoreProblem, '');
  assert.equal(next.board.pagerState.current, 9);
  assert.deepEqual(next.board.pagerState.pageIds, doc.pages.map(page => page.id));
  assert.deepEqual(next.board.pagerState.history.strokesAt(13)[0].points[0], { x: 200, y: 150 });
  assert.equal(next.board.objectsByPage.p12[0].sha256, imageId);
});

test('显式识别逐页释放，遮罩不改变原图，预览确认前不回填', async () =>
{
  const { board, calls, slots } = fixture();

  await board.finish(true);
  assert.equal(calls.init, 1);
  assert.equal(calls.max, 1);
  assert.equal(calls.active, 0);
  assert.equal(calls.saved[2], 2);
  assert.equal(calls.recognized[2], 102);
  assert.equal(calls.recognized.length, 14);
  assert.equal(calls.back, 0);
  assert.equal(slots.has('handwriting.autosave'), false);
  assert.match(board.previewText, /第13份文字/);
  board.handoff(board.previewText, board.previewRaw);
  assert.equal(slots.get('handwriting.result'), board.previewText);
  assert.equal(slots.get('handwriting.ocrText'), board.previewRaw);
  assert.equal(calls.back, 1);
});

for (const failure of ['disk', 'capture', 'image', 'recognition', 'cancel'])
{
  test('失败或取消留板且不回填 ' + failure, async () =>
  {
    const { board, calls, slots } = fixture(failure);

    await board.finish(failure === 'recognition' || failure === 'cancel');
    assert.equal(calls.back, 0);
    assert.equal(calls.active, 0);
    assert.equal(board.busy, false);
    assert.equal(board.pagerState.inputBlocked, false);
    assert.equal(board.pagerState.current, 9);
    assert.equal(slots.has('handwriting.savedDraft'), false);
    assert.equal(slots.has('handwriting.autosave'), false);
    assert.equal(slots.has('book'), failure !== 'disk');
    assert.equal(calls.errors.length, failure === 'cancel' ? 0 : 1);
  });
}

test('损坏的暂存文件原样保留并阻止覆盖', async () =>
{
  const { board, slots } = fixture();

  slots.set('book', '{');
  board.restoring = true;
  await board.restoreDraft();
  assert.equal(slots.get('book'), '{');
  assert.equal(board.restoring, true);
  assert.match(board.restoreProblem, /损坏/);
});

test('返回目标已经切换时不覆盖另一个编辑器的内容，保留本机手写草稿', async () =>
{
  const { board, slots, calls } = fixture();

  slots.set('handwriting.owner', 'other');
  slots.set('handwriting.savedDraft', '其他草稿');
  await board.finish();
  assert.ok(slots.get('book'));
  assert.equal(slots.get('handwriting.savedDraft'), '其他草稿');
  assert.equal(slots.has('handwriting.autosave'), false);
  assert.equal(calls.back, 0);
});
