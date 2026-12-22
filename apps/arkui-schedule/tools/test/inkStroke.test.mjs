import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as brush from '../.build/model/brush.js';
import * as input from '../.build/model/penInput.js';
import * as smooth from '../.build/model/strokeSmooth.js';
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
    width: 128, height: 64, commands,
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

function board(options = {})
{
  const main = canvas();
  const wash = canvas();
  const history = new StrokeHistory(1);
  const state = {
    history, readyPageId: 'p1', current: 0, pageIds: ['p1'], penOnlyInput: false,
    tool: 'brush', brush: 'pen', penWidth: 3.5, penColor: '#000000', eraserIndex: DEFAULT_ERASER_INDEX,
    pushStroke: (index, stroke) => history.push(index, stroke), notifyDirty() {}, ...options
  };
  const view = fixture(code, [
    'applyPaint', 'drawDot', 'drawStroke', 'drawSegment', 'tracePoint', 'isWash', 'clearWash',
    'replayPage', 'replayAllPages', 'onUndo', 'onRedo', 'currentPageId', 'primaryTouch',
    'readPressure', 'collectSamples', 'sampleWidth', 'appendSample', 'beginStroke',
    'handleTouch', 'continueStroke', 'isSelectMode', 'isEraseMode', 'penInputAllowedFor'
  ], {
    ...brush, ...smooth, ...input, ERASER_BASES, TouchType, StylusAssist: { boostFrame() {} },
    HW_TOOL_ERASER: 'erase', HW_TOOL_SELECT: 'select'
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
    washVisible: false, contextFor: () => main, refreshStats() {}
  });

  return { touch, main, wash, history, view, state, commands: main.commands };
}

test('轻压笔迹在抬笔时不再叠画后半段，重做、旋转和文档重开都不补圆点', () =>
{
  const { touch, main, commands, history, view } = board();
  const expected = [{ path: [['M', 20, 32], ['L', 40, 32]], width: 0.693, op: 'source-over' }];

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
  view.replayPage(0, fromDraftStrokes(toDraftStrokes(history.strokesAt(0), main.width, main.height), 128, 64));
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
  const { touch, commands, history, view } = board();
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
    view.replayPage(0, fromDraftStrokes(saved, 128, 64));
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

      view.replayAllPages();
      assert.deepEqual(commands, live);
    }
  }
});

test('三档橡皮的实际擦除直径与笔粗无关，旧笔宽和撤销重做兼容', () =>
{
  const { touch, commands, history, view, state } = board({ tool: 'erase', penWidth: 10 });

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
    view.replayPage(0, fromDraftStrokes(saved, 128, 64));
    assert.equal(commands.at(-1).width, 40);
    assert.deepEqual(commands.filter(item => item.path[0][0] === 'M').map(item => item.width),
      [8, 8, 14, 14, 28, 28]);
  }
});
