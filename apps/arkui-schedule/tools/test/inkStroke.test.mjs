import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import * as brush from '../.build/model/brush.js';
import * as input from '../.build/model/penInput.js';
import * as smooth from '../.build/model/strokeSmooth.js';
import { regionsToMaskRects } from '../.build/model/regions.js';
import { ERASER_BASES, DEFAULT_ERASER_INDEX, StrokeHistory } from '../.build/model/strokeHistory.js';
import { fixture } from './pageFixture.mjs';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const { toDraftStrokes, fromDraftStrokes } = await import('../.build/model/draft.js');
const source = new URL('../../entry/src/harmony/ets/handwriting/HandwritingPager.ets', import.meta.url);
const code = readFileSync(source, 'utf8');
const TouchType = { Down: 1, Move: 2, Up: 3, Cancel: 4 };

hooks.deregister();

/** 保留实际笔画路径和每次合成的宽度，清屏不会丢掉当前路径。 */
function canvas()
{
  const commands = [];
  let path = [];

  return {
    width: 128, height: 64, commands, transfers: 0,
    transferToImageBitmap()
    {

      return commands;
    },
    transferFromImageBitmap(bitmap)
    {
      this.transfers++;
      commands.length = 0;
      commands.push(...bitmap);
    },
    fillRect(x, y, w, h)
    {
      commands.push({ mask: [x, y, w, h] });
    },
    beginPath()
    {
      path = [];
    },
    moveTo: (x, y) => path.push(['M', x, y]),
    lineTo: (x, y) => path.push(['L', x, y]),
    quadraticCurveTo: (a, b, x, y) => path.push(['Q', a, b, x, y]),
    arc: (x, y, radius) => path.push(['dot', x, y, radius]),
    save() {},
    restore() {},
    fill()
    {
      this.stroke();
    },
    stroke()
    {
      commands.push({ path: path.slice(), width: this.lineWidth, op: this.globalCompositeOperation });
    },
    clearRect()
    {
      commands.length = 0;
    }
  };
}

function board(options = {}, runtime = {})
{
  const main = canvas();
  const wash = canvas();
  const history = new StrokeHistory(1);
  const state = {
    history, readyPageId: 'p1', current: 0, pageIds: ['p1'], penOnlyInput: false,
    tool: 'brush', brush: 'pen', penWidth: 3.5, penColor: '#000000', eraserIndex: DEFAULT_ERASER_INDEX,
    pushStroke: (index, stroke) => history.push(index, stroke), notifyDirty() {}, ...options
  };
  const view = fixture(code.slice(code.indexOf('export struct HandwritingPager')), [
    'applyPaint', 'drawDot', 'drawStroke', 'drawSegment', 'tracePoint', 'isWash', 'clearWash',
    'replayPage', 'replayAllPages', 'onUndo', 'onRedo', 'currentPageId', 'primaryTouch',
    'contextFor', 'mountPage', 'markReady', 'canvasReady', 'resetGestureState', 'cancelReplay', 'maskPage',
    'readPressure', 'currentPressure', 'collectSamples', 'sampleWidth', 'appendSample', 'beginStroke',
    'handleTouch', 'finishStroke', 'continueStroke', 'isSelectMode', 'isEraseMode', 'penInputAllowedFor'
  ], {
    ...brush, ...smooth, ...input, ERASER_BASES, TouchType, inkProbe: { stats: {} }, StylusAssist: { boostFrame() {} },
    HW_TOOL_ERASER: 'erase', HW_TOOL_SELECT: 'select', DRAG_NONE: 'none',
    OffscreenCanvasRenderingContext2D: canvas, CanvasRenderingContext2D: canvas,
    CANVAS_PAINTS: { mask: '#ffffff' }, regionsToMaskRects, setTimeout, clearTimeout, ...runtime
  });

  function touch(type, x, ms, pressure = 1000, extra = {})
  {
    const point = { id: 1, x, y: 32, pressure };
    const points = x === null ? [] : [point];

    view.handleTouch('p1', {
      type: TouchType[type], sourceTool: input.PEN_TOOL, timestamp: ms * 1000000,
      touches: type === 'Up' ? [] : points, changedTouches: points, getHistoricalPoints: () => [], ...extra
    });
  }

  Object.assign(view, {
    state, wash, fingerRejectCount: 0, pointerId: -1, activeStroke: null, drawingPageId: '',
    washVisible: false, refreshStats() {}, mountedPageIds: ['p1'], contextById: new Map([['p1', main]]),
    rendered: new Map(), renderedHistory: history, replayRevision: -1, replayTimer: -1
  });

  function reopen(strokes)
  {
    history.clearPage(0);
    for (const stroke of strokes)
    {
      history.push(0, stroke);
    }
    view.replayAllPages();
  }

  return { touch, main, wash, history, view, state, reopen, commands: main.commands };
}

test('轻压笔迹在抬笔时不再叠画后半段，重做、旋转和文档重开都不补圆点', () =>
{
  const { touch, main, commands, history, view, reopen } = board();
  const expected = [{ path: [['M', 20, 32], ['L', 40, 32]], width: 1.313, op: 'source-over' }];

  touch('Down', 20, 1);
  touch('Move', 40, 6);
  touch('Up', 40, 11, 0);
  touch('Up', 40, 12, 0);
  assert.deepEqual(commands, expected);
  view.onUndo();
  assert.equal(commands.length, 0);
  view.onRedo();
  assert.deepEqual(commands, expected);
  history.rescale(2, 0.5);
  view.replayAllPages();
  assert.deepEqual(commands[0], { ...expected[0], path: [['M', 40, 16], ['L', 80, 16]] });
  history.rescale(0.5, 2);
  reopen(fromDraftStrokes(toDraftStrokes(history.strokesAt(0), main.width, main.height), 128, 64));
  assert.deepEqual(commands, expected);
});

test('真实点按、极短快划、手指与仅手写笔模式互不混淆，取消只保留已落笔部分', () =>
{
  const { touch, commands, history, state } = board();
  const finger = { sourceTool: input.FINGER_TOOL };

  touch('Down', 2, 1);
  touch('Move', 2.1, 2);
  touch('Up', 2, 3, 0);
  assert.deepEqual(commands[0].path, [['dot', 2, 32, 1.75]]);
  touch('Down', 20, 4);
  touch('Up', 21, 5, 0);
  assert.deepEqual(commands[1].path, [['M', 20, 32], ['L', 21, 32]]);
  touch('Down', 4, 6, 0, finger);
  touch('Move', 12, 20, 0, finger);
  touch('Cancel', null, 25, 0, finger);
  assert.deepEqual(commands[2].path, [['M', 4, 32], ['L', 12, 32]]);
  state.penOnlyInput = true;
  touch('Down', 4, 26, 0, finger);
  touch('Up', 11, 28, 0, finger);
  assert.equal(history.strokesAt(0).length, 3);
});

test('合并历史采样排除旧点和其他触点，末段沿用上个宽度，文档只保存等效笔宽', () =>
{
  const { touch, commands, history, view, reopen } = board();
  const samples = [[20, 1, 1], [30, 2, 1], [120, 3, 2], [40, 4, 1]];
  const historyPoints = () => samples.map(([x, ms, id]) =>
    ({ timestamp: ms * 1000000, touchObject: { x, y: 32, id, pressure: 1000 } }));

  touch('Down', 20, 1);
  touch('Move', 40, 4, 1000, { getHistoricalPoints: historyPoints });
  touch('Move', 50, 80, 65535, { getHistoricalPoints: historyPoints });
  touch('Up', 90, 81, 0, { changedTouches: [{ x: 90, y: 32, id: 2 }] });
  touch('Up', 52, 82, 0);
  assert.deepEqual(commands.map(item => item.path.at(-1).at(-2)), [30, 40, 50, 52]);
  assert.ok(commands[2].width > commands[1].width);
  assert.equal(commands[3].width, commands[2].width);
  assert.equal(commands[2].path[1][0], 'Q');
  {
    const live = structuredClone(commands);
    const saved = toDraftStrokes(history.strokesAt(0), 128, 64);
    const expected = (commands[0].width * 10 + commands[1].width * 10 + commands[2].width * 12) / 32;

    assert.ok(Math.abs(saved[0].width - expected) < 1e-8);
    assert.doesNotMatch(JSON.stringify(saved), /segmentWidths|pressure|timestamp|force/);
    view.onUndo();
    view.onRedo();
    assert.deepEqual(commands, live);
    reopen(fromDraftStrokes(saved, 128, 64));
    assert.equal(commands.length, 1);
    assert.equal(commands[0].width, brush.paintFor('pen', '#000000', expected).lineWidth);
    assert.deepEqual(commands[0].path.slice(1), live.map(item => item.path[1]));
  }
});

test('不同压感和速度的首段仍有粗细差异，抬笔压力归零或跳变均不加粗', () =>
{
  const { commands, touch } = board();

  for (const [pressure, elapsed] of [[1000, 5], [65535, 5], [65535, 100]])
  {
    touch('Down', 20, 1, pressure);
    touch('Move', 40, 1 + elapsed, pressure);
    touch('Up', 41, 2 + elapsed, pressure === 1000 ? 65535 : 0);
    assert.equal(commands.at(-1).width, commands.at(-2).width);
  }
  assert.ok(commands[0].width < commands[2].width && commands[2].width < commands[4].width);
});

test('半透明预览只合成一次，不重复压深接头和尾部；铅笔抖动不会让抬笔凭空增加采样', () =>
{
  for (const kind of ['marker', 'highlighter', 'pencil', 'ballpoint'])
  {
    const { touch, commands, wash, view, history } = board({ brush: kind });
    const translucent = ['marker', 'highlighter'].includes(kind);

    touch('Down', 20, 1);
    touch('Move', 40, 8);
    touch('Move', 60, 15);
    assert.equal(wash.commands.length, translucent ? 1 : 0);
    touch('Up', 60, 16, 0);
    assert.equal(history.strokesAt(0)[0].points.length, 3);
    assert.equal(wash.commands.length, 0);
    assert.equal(commands.length, translucent ? 1 : 2);
    {
      const live = structuredClone(commands);

      view.rendered.clear();
      view.replayAllPages();
      assert.deepEqual(commands, live);
    }
  }
});

test('三档橡皮的实际擦除直径与笔粗无关，旧笔宽和撤销重做兼容', () =>
{
  const { touch, commands, history, view, state, reopen } = board({ tool: 'erase', penWidth: 10 });

  assert.equal(DEFAULT_ERASER_INDEX, 1);
  for (const [index, width] of [8, 14, 28].entries())
  {
    state.eraserIndex = index;
    touch('Down', 20, 1);
    touch('Up', 20, 2, 0);
    assert.deepEqual(commands.at(-1).path, [['dot', 20, 32, width / 2]]);
    touch('Down', 4, 3);
    touch('Move', 14, 4, 50000);
    touch('Up', 19, 8, 0);
    assert.equal(commands.at(-1).op, 'destination-out');
    assert.equal(commands.at(-1).width, width);
    view.onUndo();
    view.onRedo();
    assert.equal(commands.at(-1).width, width);
  }
  {
    const saved = toDraftStrokes(history.strokesAt(0), 128, 64);

    saved.push({ ...saved[0], width: 10 });
    reopen(fromDraftStrokes(saved, 128, 64));
    assert.equal(commands.at(-1).width, 40);
    assert.deepEqual(commands.filter(item => item.path[0][0] === 'M').map(item => item.width),
      [8, 14, 28]);
  }
});

test('已挂载的最近两页来回切换不重绘，遮白页、缩放和文档替换按版本失效', async () =>
{
  const { view, history, state, main, touch } = board();
  const switchTo = index =>
  {
    state.current = index;
    view.replayAllPages();
  };

  touch('Down', 1, 1);
  touch('Up', 12, 2);
  state.pageIds.push('p2', 'p3');
  history.ensurePageCount(3);
  history.push(1, history.strokesAt(0)[0]);
  switchTo(1);
  assert.equal(state.readyPageId, '');
  const second = view.contextFor('p2');

  view.canvasReady('p2');
  assert.equal(state.readyPageId, 'p2');
  assert.equal(second.transfers, 1);
  switchTo(0);
  switchTo(1);
  assert.equal(main.transfers, 0);
  assert.equal(second.transfers, 1);
  await view.maskPage(1, [{ x: 0, y: 0, w: 0.5, h: 0.5 }]);
  assert.equal(second.commands.length, 2);
  switchTo(0);
  switchTo(1);
  assert.equal(second.transfers, 2);
  assert.equal(second.commands.length, 1);
  history.rescale(2, 2);
  view.replayAllPages();
  view.replayAllPages();
  assert.equal(second.transfers, 3);
  switchTo(0);
  assert.equal(main.transfers, 1);
  assert.deepEqual(main.commands[0].path[0], ['M', 2, 64]);
  switchTo(2);
  view.contextFor('p3');
  view.canvasReady('p3');
  assert.equal(view.contextById.size, 2);
  assert.equal(view.contextById.has('p2'), false);
  state.history = new StrokeHistory(3);
  switchTo(0);
  assert.equal(main.commands.length, 0);
  await assert.rejects(view.maskPage(1, []));
});

test('密集笔迹分批绘制时只提交完整页，快速切页丢弃旧任务，重做只追加一笔', () =>
{
  const jobs = new Map();
  let clock = 0;
  let next = 0;
  const { history, view, state, main, touch } = board({}, {
    Date: { now: () => clock += 4 },
    setTimeout: job =>
    {
      jobs.set(++next, job);

      return next;
    },
    clearTimeout: key => jobs.delete(key)
  });
  const points = Array.from({ length: 110 }, (_, index) => ({ x: index, y: 32 + Math.sin(index) }));
  const widths = points.slice(1).map((_, index) => 2 + Math.sin(index / 20));
  const stroke = { points, segmentWidths: widths, brush: 'pen', width: 2, erase: false, color: '#000000' };

  for (let index = 0; index < 32; index++)
  {
    history.push(0, stroke);
  }
  view.replayAllPages();
  view.replayAllPages();
  assert.equal(jobs.size, 1);
  assert.equal(state.readyPageId, '');
  assert.equal(main.transfers, 0);
  touch('Down', 1, 1);
  assert.equal(view.activeStroke, null);
  state.pageIds.push('p2');
  history.ensurePageCount(2);
  state.current = 1;
  view.replayAllPages();
  assert.equal(jobs.size, 0);
  assert.equal(main.transfers, 0);
  state.current = 0;
  view.replayAllPages();
  while (jobs.size)
  {
    const [key, job] = jobs.entries().next().value;

    assert.equal(main.transfers, 0);
    jobs.delete(key);
    job();
  }
  assert.equal(main.transfers, 1);
  assert.equal(main.commands.length, 32 * 109);
  assert.equal(state.readyPageId, 'p1');
  assert.deepEqual(main.commands.slice(0, 109).map(item => item.width), widths);
  view.onUndo();
  while (jobs.size)
  {
    const [key, job] = jobs.entries().next().value;

    jobs.delete(key);
    job();
  }
  assert.equal(main.transfers, 2);
  assert.equal(main.commands.length, 31 * 109);
  view.onRedo();
  assert.equal(main.transfers, 2);
  assert.equal(main.commands.length, 32 * 109);
});

test('插删页只移动笔迹和版本，旋转和清空更新版本，保留原页的重做分支', () =>
{
  const history = new StrokeHistory(2);
  const stroke = { points: [{ x: 6, y: 12 }], width: 2, color: '#000000', erase: false, brush: 'pen' };
  const reads = [];

  history.push(1, stroke);
  history.push(1, stroke);
  history.undoLast(1);
  const revision = history.revisionAt(1);

  history.forEachStroke(1, item => reads.push(item));
  history.insertPage(1);
  history.removePage(0);
  assert.equal(history.revisionAt(1), revision);
  history.forEachStroke(1, item => reads.push(item));
  assert.equal(reads[0], reads[1]);
  assert.equal(history.canRedo(1), true);
  history.redoLast(1);
  assert.ok(history.revisionAt(1) > revision);
  const restored = history.revisionAt(1);

  history.rescale(2, 2);
  assert.ok(history.revisionAt(1) > restored);
  const resized = history.revisionAt(1);

  history.clearPage(1);
  assert.ok(history.revisionAt(1) > resized);
});

test('事件级压感与触点压感等效，落笔立即预览，轻压快写保留可见宽度', () =>
{
  const { touch, wash, commands } = board();

  for (const pressure of [0.01, 0.5, 1])
  {
    for (const normalized of [true, false])
    {
      const raw = normalized ? 0 : pressure * 65535;
      const extra = normalized ? { pressure } : {};

      touch('Down', 10, 1, raw, extra);
      assert.equal(wash.commands.length, 1);
      touch('Move', 30, 6, raw, extra);
      assert.equal(wash.commands.length, 0);
      touch('Up', 30, 7, 0);
    }
  }
  assert.ok(commands[0].width >= 1);
  assert.ok(commands[0].width < commands[2].width && commands[2].width < commands[4].width);
  for (let index = 0; index < commands.length; index += 2)
  {
    assert.equal(commands[index].width, commands[index + 1].width);
  }
});

test('连续书写遇到丢失抬笔或结束事件工具变化，下一笔仍立即出墨且不跨笔连线', () =>
{
  const { touch, commands, history, view } = board({ penOnlyInput: true });

  for (let index = 0; index < 500; index++)
  {
    const time = 1 + index * 40;

    touch('Down', 2, time);
    touch('Move', 10, time + 5);
    assert.equal(commands.length, index + 1);
    assert.deepEqual(commands[index].path[0], ['M', 2, 32]);
    if (index % 2)
    {
      touch('Up', 10, time + 8, 0, { sourceTool: input.FINGER_TOOL });
      assert.equal(view.activeStroke, null);
    }
  }
  assert.equal(history.undoDepth(0), 500);
});

test('长笔画中的后台草稿短暂让出输入线程，同时保留保存时限', async () =>
{
  const page = readFileSync(new URL('../../entry/src/harmony/ets/pages/Handwriting.ets', import.meta.url), 'utf8');
  const pending = [];
  const saves = [];
  const view = fixture(page, ['saveDraftInBackground'], {
    inkProbe: { save() {} },
    setTimeout: (callback, delay) => pending.push({ callback, delay })
  });

  Object.assign(view, {
    draftDirty: true, draftRevision: 3, firstDirtyAt: Date.now(), pagerState: { writingImpl: () => true },
    hasAnyObject: () => false, draftSaver: { save: async () => saves.push(1) }
  });
  await view.saveDraftInBackground();
  assert.equal(saves.length, 0);
  assert.equal(pending[0].delay, 120);
  view.firstDirtyAt -= 13000;
  pending[0].callback();
  assert.equal(saves.length, 1);
});


test('历史原始压力优先于密度换算后的触点，未来时间戳不能卡住后续采样', () =>
{
  const { touch, commands, view } = board();
  const history = () => [
    { timestamp: 2000000, force: 0.04, touchObject: { id: 1, x: 10, y: 32, pressure: 0.02 } },
    { timestamp: 3000000, force: 0.95, touchObject: { id: 1, x: 20, y: 32, pressure: 0.4 } },
    { timestamp: 4000000, force: 0.05, touchObject: { id: 1, x: 30, y: 32, pressure: 0.02 } },
    { timestamp: 9000000000, force: 0.7, touchObject: { id: 1, x: 126, y: 32, pressure: 0.3 } }
  ];

  assert.equal(view.currentPressure({
    pressure: 0, touches: [{ id: 2, pressure: 0.7 }, { id: 1, pressure: 0.25 }]
  }, { id: 1, pressure: 0 }), 0.25 * 65535);
  assert.equal(view.currentPressure({ touches: [{ id: 2, pressure: 0.7 }] }, { id: 1 }), -1);
  assert.equal(view.readPressure({ pressure: 0.2 }), 0.2 * 65535);
  assert.equal(view.readPressure({ pressure: 0.2 }, 0.8), 0.8 * 65535);
  assert.equal(view.readPressure({ pressure: 1000 }, 16000), 16000);
  touch('Down', 0, 1);
  touch('Move', 30, 4, 0.5, { getHistoricalPoints: history, pressure: 1 });
  touch('Move', 40, 5, 0.5, { pressure: 1 });
  touch('Up', 40, 6, 0);
  assert.deepEqual(commands.map(item => item.path.at(-1).at(-2)), [10, 20, 30, 40]);
  assert.ok(commands[1].width > commands[0].width);
  assert.ok(commands[2].width > commands[1].width);
});

test('普通抬笔不再清空对象层，只在对象拖动完成后重绘', () =>
{
  const page = readFileSync(new URL('../../entry/src/harmony/ets/pages/Handwriting.ets', import.meta.url), 'utf8');
  const view = fixture(page, ['onObjectTouch'], { TouchType, HW_TOOL_SELECT: 'select' });
  let redraw = 0;

  Object.assign(view, {
    toolsReady: () => true, panel: '', pagerState: { tool: 'brush' }, dragObject: null,
    primaryTouch: () => ({ x: 2, y: 1 }), toNormalized: () => ({}), redrawObjects: () => redraw++
  });
  for (let index = 0; index < 500; index++)
  {
    view.onObjectTouch({ type: TouchType.Up });
  }
  assert.equal(redraw, 0);
  view.dragObject = {};
  view.onObjectTouch({ type: TouchType.Cancel });
  assert.equal(redraw, 1);
  assert.equal(view.dragObject, null);
});

test('诊断按秒输出统计，发布模式不启动，不写位置、标识和文本', () =>
{
  const file = new URL('../../entry/src/harmony/ets/handwriting/InkProbe.ets', import.meta.url);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 }
  }).outputText;
  const lines = [];
  const hilog = { info: (domain, tag, format, summary) => lines.push(summary) };
  const event = {
    type: TouchType.Down, sourceTool: input.PEN_TOOL, pressure: 0.25, timestamp: 5000000,
    changedTouches: [{ id: 777123, x: 912345, y: 765432, text: 'PRIVATE' }]
  };
  let timer;
  let now = 1000;

  for (const DEBUG of [false, true])
  {
    const module = {};
    const run = Function('require', 'exports', 'TouchType', 'SourceTool', 'setInterval', 'clearInterval', 'Date', js);

    run(() => ({ hilog, DEBUG }), module, TouchType, { Pen: input.PEN_TOOL, Finger: input.FINGER_TOOL },
      callback =>
      {
        timer = callback;

        return 1;
      }, () => {}, { now: () => now });
    assert.equal(module.inkProbe.start(), DEBUG);
    if (!DEBUG)
    {
      assert.equal(timer, undefined);
      continue;
    }
    module.inkProbe.input(event);
    now += 3;
    module.inkProbe.segment(true);
    module.inkProbe.finishInput();
    now += 17;
    module.inkProbe.draw();
    now += 980;
    timer();
    assert.equal(lines.length, 1);
    assert.match(lines[0], /ev=1\/0.25000\/0.25000/);
    assert.match(lines[0], /frames\/wait=1\/17/);
    assert.doesNotMatch(lines[0], /PRIVATE|777123|912345|765432/);
    module.inkProbe.stop();
  }
});
