/**
 * 手写笔迹历史（纯逻辑：不 import 任何 SDK，可在 Node 直接跑）。
 *
 * 需求：自研分页画布上要支持「笔粗细 5 档 / 橡皮擦 / 撤销重做 / 颜色」。画笔与橡皮都只产出
 * `Stroke`（一串 vp 坐标点 + 笔宽 + 颜色 + 是否橡皮），真正的绘制由 UI 完成；本模块只负责
 * **按页隔离地记账**，让 UI 能「清屏 → 用 `strokesAt()` 整页重放」实现撤销/重做。
 *
 * 设计要点：
 * - 每页一条笔迹数组 + 一个重做栈（栈顶 = 最近被撤销的那一笔），页与页互不影响；
 * - 不设历史上限（一笔几十个点，内存可忽略），因此撤销深度天然 ≥ `MIN_UNDO_DEPTH`；
 * - 橡皮也是普通一笔（`erase: true`），所以「撤销橡皮」= 把橡皮那笔从序列里去掉、重放即恢复；
 * - 常规读写走深拷贝，绘制和存盘通过只读遍历复用已归档的笔迹。
 */
import type { BrushKind } from './brush';

/** 笔迹上的一个点（画布 vp 坐标）。 */
export interface StrokePoint {
  x: number;
  y: number;
}

/** 一笔（橡皮也算一笔，便于撤销）。 */
export interface Stroke {
  /** 采样点，按绘制顺序。 */
  points: StrokePoint[];
  width: number;
  segmentWidths?: number[];
  /** 颜色 `'#RRGGBB'`；橡皮忽略颜色。 */
  color: string;
  /** `true` = 橡皮（`destination-out` 擦除）。 */
  erase: boolean;
  /** 笔刷类型（钢笔/圆珠笔/铅笔/马克笔/荧光笔），见 `model/brush.ts`。 */
  brush: BrushKind;
}

/** 笔宽预设（5 档，vp，升序；3.5 是默认值）。 */
export const PEN_WIDTHS: number[] = [2, 3.5, 5, 7, 10];

/** 颜色预设（黑 / 红 / 蓝 / 绿 / 橙）。 */
export const PEN_COLORS: string[] = ['#1A1A1A', '#D93025', '#1A73E8', '#188038', '#E8710A'];

/** 默认笔宽（vp）。 */
export const DEFAULT_PEN_WIDTH: number = 3.5;

/** 默认颜色（黑）。 */
export const DEFAULT_PEN_COLOR: string = '#1A1A1A';

/** 橡皮宽度（vp）：明显比最粗的笔还宽，才擦得干净。 */
export const ERASER_WIDTH: number = 20;
export const ERASER_BASES: number[] = [2, DEFAULT_PEN_WIDTH, 7];
export const DEFAULT_ERASER_INDEX: number = 1;

/** 撤销深度保证（至少 20 步）。 */
export const MIN_UNDO_DEPTH: number = 20;

/** 页数归一化：非有限数回退到 1 页，负数按 0 页。 */
function normalizePageCount(pageCount: number | undefined): number {
  if (pageCount === undefined || !Number.isFinite(pageCount)) {
    return 1;
  }
  const value: number = Math.floor(pageCount);
  return value > 0 ? value : 0;
}

/** 页序是否是可用的非负整数（`push` 用：允许超出当前页数，自动扩容）。 */
function isPageNumber(pageIndex: number): boolean {
  return Number.isInteger(pageIndex) && pageIndex >= 0;
}

/** 深拷贝一个点。 */
function clonePoint(point: StrokePoint): StrokePoint {
  return { x: point.x, y: point.y };
}

/** 深拷贝一笔（点数组逐点复制；`erase` 归一化为布尔，`brush` 原样保留）。 */
function cloneStroke(stroke: Stroke): Stroke {
  const points: StrokePoint[] = [];
  const result: Stroke = {
    points: points, width: stroke.width, color: stroke.color, erase: stroke.erase === true, brush: stroke.brush
  };

  if (Array.isArray(stroke.points)) {
    for (let index = 0; index < stroke.points.length; index++) {
      const point: StrokePoint = stroke.points[index];
      if (point !== null && point !== undefined && typeof point === 'object') {
        points.push(clonePoint(point));
      }
    }
  }
  if (stroke.segmentWidths && stroke.segmentWidths.length === points.length - 1)
  {
    result.segmentWidths = stroke.segmentWidths.slice();
  }

  return result;
}

/** 深拷贝一组笔迹。 */
function cloneStrokes(strokes: Stroke[]): Stroke[] {
  const copy: Stroke[] = [];
  for (let index = 0; index < strokes.length; index++) {
    copy.push(cloneStroke(strokes[index]));
  }
  return copy;
}

/**
 * 按页隔离的笔迹历史（撤销/重做）。
 *
 * - 每页独立；一处撤销不影响别的页；
 * - 撤销返回「撤销后仍应留在画布上的笔迹」（UI 清屏后按此重放）；
 * - 不设上限地保留笔迹，因此撤销深度天然 ≥ `MIN_UNDO_DEPTH`。
 */
export class StrokeHistory {
  /** 每页当前笔迹（按绘制顺序，橡皮也是一笔）。 */
  private pages: Stroke[][];
  /** 每页重做栈（栈顶 = 最近被撤销的那一笔）。 */
  private redoPages: Stroke[][];
  private revisions: number[] = [];
  private revision: number = 0;

  constructor(pageCount?: number) {
    const count: number = normalizePageCount(pageCount);
    this.pages = [];
    this.redoPages = [];
    for (let index = 0; index < count; index++) {
      this.pages.push([]);
      this.redoPages.push([]);
      this.revisions.push(++this.revision);
    }
  }

  /** 当前记录的页数。 */
  pageCount(): number {
    return this.pages.length;
  }

  /** 页序变化时版本随页面移动，画布和草稿缓存据此识别实际内容变化。 */
  revisionAt(pageIndex: number): number
  {

    return this.hasPage(pageIndex) ? this.revisions[pageIndex] : 0;
  }

  /** 只截取笔画引用，避免在输入线程复制所有采样点。调用方不得修改笔画。 */
  snapshotForDraft(pageIndex: number): Stroke[]
  {

    return this.hasPage(pageIndex) ? this.pages[pageIndex].slice() : [];
  }

  /** 只供同步绘制和编码读取。回调不得修改笔迹、点、线宽或历史。 */
  forEachStroke(pageIndex: number, visit: (stroke: Stroke, index: number) => void): void
  {
    const strokes: Stroke[] = this.pages[pageIndex];

    if (!this.hasPage(pageIndex))
    {
      return;
    }
    for (let index = 0; index < strokes.length; index++)
    {
      visit(strokes[index], index);
    }
  }

  /** 在页序中插入空页，保留其他页的笔迹及重做栈。 */
  insertPage(pageIndex: number): void
  {
    if (!isPageNumber(pageIndex) || pageIndex > this.pages.length)
    {
      return;
    }
    this.pages.splice(pageIndex, 0, []);
    this.redoPages.splice(pageIndex, 0, []);
    this.revisions.splice(pageIndex, 0, ++this.revision);
  }

  /** 仅移除指定页的笔迹及重做栈。 */
  removePage(pageIndex: number): void
  {
    if (!this.hasPage(pageIndex))
    {
      return;
    }
    this.pages.splice(pageIndex, 1);
    this.redoPages.splice(pageIndex, 1);
    this.revisions.splice(pageIndex, 1);
  }

  /**
   * 记一笔到 `pageIndex`：越界页自动扩容后写入；`pageIndex` 非法（非整数/负数）忽略、不抛。
   * 新笔会**清空该页的重做栈**（画了新东西，旧的重做分支作废）。
   */
  push(pageIndex: number, stroke: Stroke): void {
    if (!isPageNumber(pageIndex)) {
      return;
    }
    if (stroke === null || stroke === undefined || typeof stroke !== 'object') {
      return;
    }
    this.ensurePageCount(pageIndex + 1);
    this.pages[pageIndex].push(cloneStroke(stroke));
    this.redoPages[pageIndex] = [];
    this.revisions[pageIndex] = ++this.revision;
  }

  /** 只移动最后一笔，避免撤销时复制整页。 */
  undoLast(pageIndex: number): boolean
  {
    const strokes: Stroke[] = this.pages[pageIndex];

    if (!this.canUndo(pageIndex))
    {

      return false;
    }
    this.redoPages[pageIndex].push(strokes[strokes.length - 1]);
    strokes.pop();
    this.revisions[pageIndex] = ++this.revision;

    return true;
  }

  /** 撤销并返回剩余笔迹的深拷贝。 */
  undo(pageIndex: number): Stroke[] | null
  {

    return this.undoLast(pageIndex) ? this.strokesAt(pageIndex) : null;
  }

  /** 只返回重做的一笔，供画布增量绘制。 */
  redoLast(pageIndex: number): Stroke | null
  {
    const redoStack: Stroke[] = this.redoPages[pageIndex];
    let restored: Stroke;

    if (!this.canRedo(pageIndex))
    {

      return null;
    }
    restored = redoStack[redoStack.length - 1];
    redoStack.pop();
    this.pages[pageIndex].push(restored);
    this.revisions[pageIndex] = ++this.revision;

    return cloneStroke(restored);
  }

  /** 重做并返回整页笔迹的深拷贝。 */
  redo(pageIndex: number): Stroke[] | null
  {

    return this.redoLast(pageIndex) === null ? null : this.strokesAt(pageIndex);
  }

  /** 该页是否还有可撤销的笔。 */
  canUndo(pageIndex: number): boolean {
    if (!this.hasPage(pageIndex)) {
      return false;
    }
    return this.pages[pageIndex].length > 0;
  }

  /** 该页是否还有可重做的笔。 */
  canRedo(pageIndex: number): boolean {
    if (!this.hasPage(pageIndex)) {
      return false;
    }
    return this.redoPages[pageIndex].length > 0;
  }

  /** 该页当前笔迹（深拷贝，UI 用它整页重绘）；越界页返回空数组。 */
  strokesAt(pageIndex: number): Stroke[] {
    if (!this.hasPage(pageIndex)) {
      return [];
    }
    return cloneStrokes(this.pages[pageIndex]);
  }

  /** 该页可撤销步数（= 当前笔迹数）；越界页返回 0。 */
  undoDepth(pageIndex: number): number {
    if (!this.hasPage(pageIndex)) {
      return 0;
    }
    return this.pages[pageIndex].length;
  }

  /** 清空该页笔迹与重做栈；越界页忽略。 */
  clearPage(pageIndex: number): void {
    if (!this.hasPage(pageIndex)) {
      return;
    }
    this.pages[pageIndex] = [];
    this.redoPages[pageIndex] = [];
    this.revisions[pageIndex] = ++this.revision;
  }

  /**
   * 页数变化后补齐（`PageBook.addPage()` 之后调用）：只增不减，已有页的笔迹全部保留。
   * 传更小的值 == 什么都不做（不丢数据）；非法值忽略。
   */
  ensurePageCount(count: number): void {
    if (!Number.isFinite(count)) {
      return;
    }
    const target: number = Math.max(0, Math.floor(count));
    while (this.pages.length < target) {
      this.pages.push([]);
      this.redoPages.push([]);
      this.revisions.push(++this.revision);
    }
  }


  /** 使用浮点坐标投影到新画布，保留重做栈并避免逐次取整。 */
  rescale(scaleX: number, scaleY: number): void
  {
    if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0)
    {
      return;
    }
    for (let index = 0; index < this.pages.length; index++)
    {
      this.revisions[index] = ++this.revision;
    }
    for (const history of [this.pages, this.redoPages])
    {
      for (const strokes of history)
      {
        for (const stroke of strokes)
        {
          for (const point of stroke.points)
          {
            point.x *= scaleX;
            point.y *= scaleY;
          }
        }
      }
    }
  }
  private hasPage(pageIndex: number): boolean {
    return isPageNumber(pageIndex) && pageIndex < this.pages.length;
  }
}
