import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

import {
  FALLBACK_VIEWPORT_H,
  FALLBACK_VIEWPORT_W,
  toolbarMetrics, writingLayout
} from '../.build/model/toolbarMetrics.js';
import { isLandscapeSize } from '../.build/common/uiTokens.js';

const here = dirname(fileURLToPath(import.meta.url));
const pagePath = join(here, '..', '..', 'entry', 'src', 'harmony', 'ets', 'pages', 'Handwriting.ets');
const source = readFileSync(pagePath, 'utf8');

/** 去掉注释，只对「代码」做断言（注释里解释旧数值不算违规）。 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

/** 取出某个成员（`@Builder` 或普通方法）的定义体。 */
function builderBody(name) {
  const match = new RegExp(`\\n  (?:private |static |async |protected )*${name}\\(`).exec(code);
  assert.ok(match !== null, `找不到 ${name} 的定义`);
  const start = match.index;
  const end = code.indexOf('\n  }\n', start);
  return end > 0 ? code.slice(start, end + 5) : code.slice(start);
}

/** 保留 1 位小数的断言辅助（与实现同一取整规则）。 */
function round1(value) {
  return Math.round(value * 10) / 10;
}

/** 五组验收视口（竖屏手机 / 平板竖屏 / 方屏竖屏 / 平板横屏 / 大屏竖屏）。 */
const VIEWPORTS = [
  { name: '360×780 竖屏手机', w: 360, h: 780, landscape: false },
  { name: '673×1024 平板竖屏', w: 673, h: 1024, landscape: false },
  { name: '840×1024 近平板竖屏', w: 840, h: 1024, landscape: false },
  { name: '1024×673 平板横屏', w: 1024, h: 673, landscape: true },
  { name: '1600×2560 大屏竖屏', w: 1600, h: 2560, landscape: false }
];

describe('toolbarMetrics：按视口比例自适应', () => {
  test('五组视口：每个字段都落在 clamp 区间内', () => {
    for (const viewport of VIEWPORTS) {
      const metrics = toolbarMetrics(viewport.w, viewport.h, viewport.landscape);
      if (viewport.landscape) {
        assert.ok(
          metrics.barThickness >= 56 && metrics.barThickness <= 84,
          `${viewport.name} barThickness=${metrics.barThickness} 必须落在 56~84`
        );
        assert.ok(
          metrics.itemSize >= 40 && metrics.itemSize <= 72,
          `${viewport.name} itemSize=${metrics.itemSize} 必须落在 40~72`
        );
      } else {
        assert.ok(
          metrics.barThickness >= 48 && metrics.barThickness <= 64,
          `${viewport.name} barThickness=${metrics.barThickness} 必须落在 48~64`
        );
        assert.ok(
          metrics.itemSize >= 40 && metrics.itemSize <= 64,
          `${viewport.name} itemSize=${metrics.itemSize} 必须落在 40~64`
        );
        // 竖屏：控件不能比顶部条还高（否则会被裁）
        assert.ok(
          metrics.itemSize <= metrics.barThickness,
          `${viewport.name} itemSize 不得大于 barThickness（控件会被顶部条裁掉）`
        );
      }
      assert.ok(metrics.fontSize >= 12 && metrics.fontSize <= 18, `${viewport.name} fontSize 必须落在 12~18`);
      assert.ok(metrics.iconSize > 0 && metrics.iconSize < metrics.itemSize, `${viewport.name} iconSize 必须小于 itemSize`);
      assert.ok(metrics.gap > 0 && metrics.gap < metrics.itemSize, `${viewport.name} gap 必须小于 itemSize`);
    }
  });

  test('派生关系：gap = itemSize×0.15、iconSize = itemSize×0.5、fontSize = clamp(12, itemSize×0.32, 18)', () => {
    for (const viewport of VIEWPORTS) {
      const metrics = toolbarMetrics(viewport.w, viewport.h, viewport.landscape);
      assert.equal(metrics.gap, round1(metrics.itemSize * 0.15), `${viewport.name} gap 派生不对`);
      assert.equal(metrics.iconSize, round1(metrics.itemSize * 0.5), `${viewport.name} iconSize 派生不对`);
      const expectedFont = round1(Math.min(18, Math.max(12, metrics.itemSize * 0.32)));
      assert.equal(metrics.fontSize, expectedFont, `${viewport.name} fontSize 派生不对`);
    }
  });

  test('单调性：屏更大时 itemSize / barThickness 不更小（竖屏按宽，横屏按高）', () => {
    const portraitSeries = [
      [320, 568],
      [360, 780],
      [600, 960],
      [673, 1024],
      [840, 1024],
      [1024, 1366],
      [1600, 2560]
    ];
    for (let index = 1; index < portraitSeries.length; index++) {
      const prev = toolbarMetrics(portraitSeries[index - 1][0], portraitSeries[index - 1][1], false);
      const next = toolbarMetrics(portraitSeries[index][0], portraitSeries[index][1], false);
      assert.ok(
        next.itemSize >= prev.itemSize,
        `竖屏 ${portraitSeries[index].join('×')} 的 itemSize=${next.itemSize} 不得小于前一档的 ${prev.itemSize}`
      );
      assert.ok(
        next.barThickness >= prev.barThickness,
        `竖屏 ${portraitSeries[index].join('×')} 的 barThickness=${next.barThickness} 不得小于前一档的 ${prev.barThickness}`
      );
    }

    const landscapeSeries = [
      [1024, 600],
      [1024, 673],
      [1280, 800],
      [1600, 900],
      [2400, 1200]
    ];
    for (let index = 1; index < landscapeSeries.length; index++) {
      const prev = toolbarMetrics(landscapeSeries[index - 1][0], landscapeSeries[index - 1][1], true);
      const next = toolbarMetrics(landscapeSeries[index][0], landscapeSeries[index][1], true);
      assert.ok(
        next.itemSize >= prev.itemSize,
        `横屏 ${landscapeSeries[index].join('×')} 的 itemSize=${next.itemSize} 不得小于前一档的 ${prev.itemSize}`
      );
      assert.ok(
        next.barThickness >= prev.barThickness,
        `横屏 ${landscapeSeries[index].join('×')} 的 barThickness=${next.barThickness} 不得小于前一档的 ${prev.barThickness}`
      );
    }
  });

  test('横竖屏用各自的基准边：横屏按宽算 rail 宽度、按高算控件边长', () => {
    // 同一块屏（1024×673）旋转后两组数值不同，且都落在自己方向的区间
    const portrait = toolbarMetrics(673, 1024, false);
    const landscape = toolbarMetrics(1024, 673, true);
    assert.notDeepEqual(portrait, landscape, '横竖屏必须给出不同的一组尺寸');
    assert.ok(portrait.barThickness <= 64 && landscape.barThickness >= 56);
    assert.ok(landscape.itemSize >= 40);
    // 横屏 rail 宽度由**宽**决定：同样高度下更宽的屏 → rail 更宽（直到上限 84）
    const narrow = toolbarMetrics(900, 700, true);
    const wide = toolbarMetrics(1900, 700, true);
    assert.ok(wide.barThickness >= narrow.barThickness, '横屏 rail 宽度必须随屏宽变大而不变小');
    assert.equal(wide.barThickness, 84, '超大屏 rail 宽度封顶 84');
  });

  test('非法输入不抛：0 / 负数 / NaN / Infinity 一律退化成竖屏 360×780 的默认值', () => {
    const fallback = toolbarMetrics(FALLBACK_VIEWPORT_W, FALLBACK_VIEWPORT_H, false);
    assert.equal(FALLBACK_VIEWPORT_W, 360);
    assert.equal(FALLBACK_VIEWPORT_H, 780);
    assert.ok(fallback.itemSize >= 40 && fallback.barThickness >= 48, '默认值本身必须合法');

    const bad = [
      [0, 780, false],
      [360, 0, false],
      [0, 0, true],
      [-1, 780, false],
      [360, -780, true],
      [Number.NaN, 780, false],
      [360, Number.NaN, true],
      [Number.POSITIVE_INFINITY, 780, false],
      [360, Number.NEGATIVE_INFINITY, true],
      [Number.NaN, Number.POSITIVE_INFINITY, true]
    ];
    for (const [w, h, landscape] of bad) {
      const metrics = toolbarMetrics(w, h, landscape);
      assert.deepEqual(metrics, fallback, `非法视口 ${String(w)}×${String(h)} 必须退化成 360×780 竖屏默认值`);
    }
  });

  test('所有返回值保留 1 位小数（避免亚像素抖动导致控件宽度来回跳）', () => {
    const samples = VIEWPORTS.concat([{ name: '零头视口', w: 411.7, h: 813.3, landscape: false }]);
    for (const sample of samples) {
      const metrics = toolbarMetrics(sample.w, sample.h, sample.landscape);
      for (const field of ['barThickness', 'itemSize', 'gap', 'iconSize', 'fontSize']) {
        const value = metrics[field];
        assert.equal(
          Math.abs(value * 10 - Math.round(value * 10)) < 1e-9,
          true,
          `${sample.name} ${field}=${value} 必须只有 1 位小数`
        );
        assert.notEqual(Object.is(value, -0), true, `${sample.name} ${field} 不得是 -0`);
      }
    }
  });
});


describe('手写板根据窗口实测值安排工具、分页和纸面', () =>
{
  const widths = [256, 280, 319, 320, 360, 383, 384, 412, 471, 472, 559, 560, 673, 759,
    760, 840, 943, 944, 1024, 1055, 1056, 1280, 1600];
  const heights = [260, 320, 447, 448, 480, 601, 673, 780, 960, 1200, 2560];

  for (const width of widths)
  {
    test('窗口宽 ' + width + ' vp，常用操作与页码无需滑动可见', () =>
    {
      for (const height of heights)
      {
        const view = writingLayout(width, height, isLandscapeSize(width, height));
        const add = view.addOnTools ? 0 : view.gap + view.addWidth;
        const pages = 2 * view.item + view.labelWidth + add;
        const buttons = 5 * view.toolWidth + 4 * view.toolsGap +
          (view.addOnTools ? view.toolsGap + view.addWidth : 0);
        const penBadge = width >= 640 ? 76 : 0;
        const required = penBadge + 2 * view.gutter + view.backWidth + view.finishWidth +
          (view.separatePages ? 0 : pages) + (view.inline ? buttons : 0);
        const available = width - view.railWidth;

        assert.ok(view.item >= 44 && view.toolWidth >= 44 && view.labelWidth >= 72);
        assert.ok(view.finishWidth >= 96 && view.addWidth >= 44 && view.backWidth >= 44);
        assert.ok(required <= available, '返回或保存超出首行 ' + width + ' × ' + height);
        assert.ok(pages <= available);
        if (view.rail)
        {
          assert.ok(view.header + 5 * 62 + 4 * view.toolsGap <= height);
          assert.ok(view.railWidth >= view.toolWidth + 1);
          assert.equal(view.inline, false);
        }
        else
        {
          assert.ok(buttons <= available);
        }
        assert.ok(height - view.topHeight - 2 * view.paperInset >= 96);
        assert.ok(available - 2 * view.paperInset >= 232);
        if (height >= 600 && width >= 320)
        {
          assert.ok(height - view.topHeight - 2 * view.paperInset >= height * 0.72);
        }
      }
    });
  }

  test('布局取实际可用区，不按设备名称猜方向，旋转不卸载画布', () =>
  {
    const build = builderBody('build');

    assert.match(build, /this\.layout = writingLayout\(width, height, this\.landscape\)/);
    assert.match(build, /this\.landscape = isLandscapeSize\(width, height\)/);
    assert.match(builderBody('metrics'), /toolbarMetrics\(this\.pageW, this\.pageH, this\.landscape\)/);
    assert.equal(build.split('HandwritingPager({').length - 1, 1);
    assert.match(build, /\.padding\(this\.layout\.paperInset\)/);
    assert.match(builderBody('topBar'), /this\.layout\.separatePages/);
    assert.match(builderBody('toolItems'), /CELL_INK[\s\S]+CELL_ERASER[\s\S]+CELL_UNDO[\s\S]+CELL_REDO[\s\S]+CELL_INSERT/);
    assert.match(builderBody('pageStepper'), /this\.pageArrow\(true\)[\s\S]+labelWidth[\s\S]+this\.pageArrow\(false\)/);
    assert.match(builderBody('railBar'), /this\.toolItems\(\)/);
    assert.match(builderBody('horizontalTools'), /this\.toolItems\(\)/);
    assert.match(builderBody('pageStepper'), /if \(!this\.layout\.addOnTools\)/);
    assert.match(builderBody('horizontalTools'), /if \(this\.layout\.addOnTools\)/);
    for (const name of ['topBar', 'railBar', 'horizontalTools', 'pageStepper', 'toolItems'])
    {
      assert.doesNotMatch(builderBody(name), /Scroll\(|\.scrollable\(/);
    }
  });
});
