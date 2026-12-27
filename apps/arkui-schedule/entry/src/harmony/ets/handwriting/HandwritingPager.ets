/**
 * 分页手写板（**仅 HarmonyOS**）：Canvas 槽位化 + 顶部页条 + 5 种笔刷（钢笔/圆珠笔/铅笔/马克笔/荧光笔）
 * + 橡皮 + 框选 overlay + 按页撤销重做。
 *
 * 契约：BRIEF §3.2「分页手写板：Canvas 分页（`setMaxPages` 限制）」+「区域框内不做 OCR，只保存原图」。
 *
 * 设计要点：
 * - 页序与画布槽位**解耦**：账本由模型层 `PageBook`（`slots` / `regions` / `current`）维护，
 *   删除中间页后其余页的画布槽位与框都跟着页走，笔迹不会错位；
 * - 笔迹历史按页存在 `StrokeHistory`，插页和删页仅调整页序。撤销按页回放，重做只补画一笔。
 *   铅笔抖动已保存在采样点中，重放时不再二次抖动。
 * - `HandwritingPagerState` 仍是 `@Observed`，但 ArkUI 的 `@ObjectLink` 只监听**自身字段**，
 *   所以每次操作后由 `sync()` 把 `PageBook` 的值复制回扁平字段（`slots`/`regions` 重新赋值以触发刷新）；
 * - 只挂载当前页和最近访问的一页，按稳定页号与笔迹版本复用画布。冷页在离屏画布上
 *   完成全部回放后一次提交，避免逐段显示。
 * - **框选 overlay 是笔迹 Canvas 的兄弟节点**（同在 `Stack` 里）。`componentSnapshot.get(id)` 只截
 *   `hw-page-<slot>` 这一个 Canvas 节点，框/手柄/删除按钮作为兄弟天然不会进截图。
 *   ⚠ 后续改代码的人请勿把框画进 Canvas：一旦框进入 `hw-page-*` 的绘制内容，落盘的原始截图
 *   就会带上橙色虚线，「只保存原图」的语义就被破坏了。
 *
 * 手势设计（重要）：框的视觉必须随拖动每帧更新，而 ArkUI 的 `ForEach` 在键值不变时不会重建子组件，
 * 因此框的关键字里带了几何值（几何变化 → 组件重建 → 位置必然刷新）。若把 `PanGesture` 挂在
 * 会被重建的框组件上，拖动第一帧后手势就被取消，所以整个 overlay 只挂**一个** `PanGesture`，
 * 由坐标命中测试决定这次手势是「新建 / 移动 / 改大小」——overlay 自身不重建，手势可以连续。
 *
 * // TODO(一笔成形)：停顿 600ms 判定直线/矩形/圆（本轮不做，需要拟合与吸附）。
 * //   2026-11-15：一笔闭合轨迹自动成框的方案已评估并整体移除（用户拍板不做），
 * //   「不 OCR 区域」的唯一入口就是下面的「框选」。
 *
 * 手写笔手感（用户有手写笔）：
 * - **压感**：`TouchObject.pressure`(0..65535，API 15+) → `pressureWidth()` 映射线宽，
 *   夹在 `[0.5, 基础线宽×1.6]`；`pressure` 缺失或为 0（部分设备/手指不报压感）按「不缩放」处理；
 * - **历史点补采**：`TouchEvent.getHistoricalPoints()` 把一帧内硬件上报的多个点都收进来，
 *   高倍速书写时不再「一笔几个点」；
 * - **平滑**：实时绘制和回放共用二次贝塞尔控制点，保留原始采样位置；
 * - **速度调宽**：`speedWidthScaleFor()` —— 钢笔沿用原区间，圆珠笔/铅笔也用上「快细慢粗」。
 *
 * ⚠ 本机无设备：Canvas 笔迹、橡皮 `destination-out`、半透明笔刷接缝、
 * `componentSnapshot` 截图、手势表现均需真机核对。
 */
import { promptAction } from '@kit.ArkUI';
import { PageBook, MAX_HANDWRITING_PAGES } from '../model/pageBook';
import { MIN_REGION_SIDE, regionsToMaskRects, sanitizeRegion } from '../model/regions';
import type { MaskRect } from '../model/regions';
import { StrokeHistory, DEFAULT_PEN_WIDTH, DEFAULT_PEN_COLOR, ERASER_BASES, DEFAULT_ERASER_INDEX } from '../model/strokeHistory';
import type { Stroke, StrokePoint } from '../model/strokeHistory';
import { DEFAULT_BRUSH, paintFor, pressureWidth, speedWidthScaleFor, jitterPoint } from '../model/brush';
import type { BrushKind, BrushPaint } from '../model/brush';
import { strokeControl, filterWidth } from '../model/strokeSmooth';
import { PEN_TOOL, FINGER_TOOL, fingerRejectNoticeOnBoard, shouldAcceptTouch, shouldShowRejectNotice } from '../model/penInput';
import { inkProbe } from './InkProbe';
import { StylusAssist } from './StylusAssist';
import type { InkSource } from './InkAutosave';
import type { RegionBox } from '../model/types';
import { CANVAS_PAINTS } from '../model/theme';
import { FONT } from '../common/uiTokens';

export { MAX_HANDWRITING_PAGES };

/** 每页截图组件的 id 前缀：`hw-page-0`、`hw-page-1` …（OCR 截图按 id 定位）。 */
export const HANDWRITING_PAGE_ID_PREFIX: string = 'hw-page-';

/**
 * 区域框描边色（overlay 专用，绝不进截图）。
 *
 * 走 `warning` 令牌：浅色是深琥珀、深色是亮琥珀，两套主题下都在纸面上可辨
 * （纸面恒白，见 `model/theme.ts` 的 `CANVAS_PAINTS` 注释）。
 */
const REGION_STROKE: ResourceColor = $r('app.color.warning');
/** 区域框填充色（半透明，便于确认范围）：10% 琥珀，浅/深各自一档。 */
const REGION_FILL: ResourceColor = $r('app.color.region_fill');
/** 右下角改大小手柄的边长（vp）。 */
const HANDLE_SIZE: number = 14;
/** 右上角删除按钮的边长（vp）。 */
const DELETE_SIZE: number = 18;

/** 工具模式（字符串常量，避免 ArkTS 枚举样板）。 */
const TOOL_BRUSH: string = 'brush';
const TOOL_ERASER: string = 'eraser';
const TOOL_SELECT: string = 'select';

/** 手势类型。 */
const DRAG_NONE: string = 'none';
const DRAG_CREATE: string = 'create';
const DRAG_MOVE: string = 'move';
const DRAG_RESIZE: string = 'resize';

/** 工具模式（导出让父页面的工具条复用同一套取值）。 */
export const HW_TOOL_BRUSH: string = TOOL_BRUSH;
export const HW_TOOL_ERASER: string = TOOL_ERASER;
export const HW_TOOL_SELECT: string = TOOL_SELECT;

/**
 * 手写板状态（@Observed：父页面与子组件共享同一份）。
 *
 * 内部的 `book`（页序/框）与 `history`（笔迹）是事实来源；扁平字段只是 `book` 的**可观察快照**，
 * 供 `build()` / 父页面直接读取（ArkUI 不监听深层对象字段）。
 *
 * 2026-11-15 UI 定版：工具条挪到父页面（`pages/Handwriting.ets`），所以**笔刷/粗细/颜色/工具**
 * 也上收到这里，父页面直接改、子组件画布直接读；ArkUI 拿不到子组件实例，
 * 于是「撤销/重做」这类需要画布的动作由子组件注册回调（`*Impl`），父页面通过本类转调。
 */
@Observed
export class HandwritingPagerState implements InkSource
{
  /** 当前总页数（1 起）。 */
  pages: number = 1;
  /** 当前页索引（0 起）。 */
  current: number = 0;
  /** 页数上限。 */
  maxPages: number = MAX_HANDWRITING_PAGES;
  /** 页序 → 画布槽位（第 i 页用哪个 Canvas 索引；仅模型层/测试使用）。 */
  slots: number[] = [];
  /** 页序 → **稳定页 id**（p1…）：画布上下文与截图组件 id 都按它绑定，插页/删页都不漂移。 */
  pageIds: string[] = [];
  /** 每页的区域框（与 `slots` 等长同序；归一化坐标，框内不做 OCR）。 */
  regions: RegionBox[][] = [];
  history: StrokeHistory = new StrokeHistory(1);
  readyPageId: string = '';
  inputBlocked: boolean = true;
  writingImpl: (() => boolean) | null = null;

  // ---- 书写设置（工具条在父页面，画布在子组件，共享这一份）
  /** 当前工具：画笔 / 橡皮 / 框选。 */
  tool: string = TOOL_BRUSH;
  /** 当前笔刷。 */
  brush: BrushKind = DEFAULT_BRUSH;
  /** 粗细档（vp）。 */
  penWidth: number = DEFAULT_PEN_WIDTH;
  eraserIndex: number = DEFAULT_ERASER_INDEX;
  /** 颜色 `#RRGGBB`。 */
  penColor: string = DEFAULT_PEN_COLOR;
  /** 撤销可用步数（父页面用它控制撤销按钮）。 */
  undoSteps: number = 0;
  /** 是否有可重做的笔。 */
  redoAvailable: boolean = false;
  /**
   * 「仅手写笔输入」（缺陷 1 的开关值，**唯一真相源**）。
   *
   * 父页面（`pages/Handwriting.ets`）在 `aboutToAppear` 从 `settingsStore` 读到后写入，
   * 笔迹面板的「更多 → 仅手写笔输入」切换时立刻写回 —— 画布在 `handleTouch` 里
   * **每次触摸现读**这个字段，所以切换后不需要退出重进、也不需要重建画布。
   */
  penOnlyInput: boolean = false;

  /** 设置「仅手写笔输入」（只认 `true`，其余一律按关处理，避免坏值把笔锁死）。 */
  setPenOnlyInput(enabled: boolean): void {
    this.penOnlyInput = enabled === true;
  }

  /**
   * 区域填白实现（由 `HandwritingPager` 在 `aboutToAppear` 注册）。
   * 父页面拿不到子组件实例，只能通过它转调；未注册时 `maskPage()` 抛错。
   */
  maskImpl: ((pageIndex: number, regions: RegionBox[]) => Promise<void>) | null = null;

  /** 恢复文档或结束截图时检查当前画布是否需要重绘。 */
  replayAllImpl: (() => void) | null = null;
  pageChangeImpl: (() => void) | null = null;

  /** 撤销 / 重做（都需要重绘画布，所以由子组件注册实现）。 */
  undoImpl: (() => void) | null = null;
  redoImpl: (() => void) | null = null;
  /** 工具切换钩子：子组件用它结束进行中的这一笔（避免半笔悬空）。 */
  toolChangeImpl: (() => void) | null = null;

  /**
   * 画布 vp 尺寸（由子组件在 `onAreaChange` 里写入）。
   *
   * 草稿落盘要把笔迹点归一化（除以宽高），父页面因此必须能读到画布尺寸；
   * 恢复时再用**当前**宽高乘回去（旋转/换尺寸后位置才对）。
   */
  canvasW: number = 0;
  canvasH: number = 0;

  /** 「内容变了，该存草稿了」（抬笔 / 撤销重做 / 建框删框拖框后由子组件调用）。 */
  dirtyImpl: (() => void) | null = null;

  /** 画布首次量出尺寸时通知父页面（父页面据此把待恢复的草稿投影到画布上）。 */
  canvasReadyImpl: (() => void) | null = null;

  /** 通知「内容脏了」（父页面注册的 `dirtyImpl` 里做防抖存盘）。 */
  notifyDirty(): void {
    const impl: (() => void) | null = this.dirtyImpl;
    if (impl !== null) {
      impl();
    }
  }

  /** 画布尺寸就绪（父页面据此恢复草稿）。 */
  notifyCanvasReady(): void {
    const impl: (() => void) | null = this.canvasReadyImpl;
    if (impl !== null) {
      impl();
    }
  }

  /** 页序账本（模型层纯逻辑，负责增删页与区域框）。 */
  private book: PageBook = new PageBook(MAX_HANDWRITING_PAGES);

  constructor() {
    if (this.book.pageCount() < 1) {
      // 账本正常构造已含首页，这里只做防御
      this.book.addPage();
    }
    this.sync();
  }

  // ---- 书写设置（父页面工具条调用）
  /** 切笔刷：自动切回画笔模式（笔刷与橡皮/框选互斥）。 */
  setBrush(kind: BrushKind): void {
    this.brush = kind;
    this.setTool(TOOL_BRUSH);
  }

  /** 切粗细档（vp）。 */
  setPenWidth(width: number): void {
    if (Number.isFinite(width) && width > 0) {
      this.penWidth = width;
    }
  }

  /** 切颜色（`#RRGGBB`）。 */
  setPenColor(color: string): void {
    if (typeof color === 'string' && color.length > 0) {
      this.penColor = color;
    }
  }

  /** 切工具（画笔 / 橡皮 / 框选）；通知子组件结束进行中的一笔。 */
  setTool(tool: string): void {
    if (this.tool === tool) {
      return;
    }
    this.tool = tool;
    const impl: (() => void) | null = this.toolChangeImpl;
    if (impl !== null) {
      impl();
    }
  }

  /** 撤销当前页（子组件注册的实现；未就绪时无操作）。 */
  applyUndo(): void {
    const impl: (() => void) | null = this.undoImpl;
    if (impl !== null) {
      impl();
    }
  }

  /** 重做当前页（子组件注册的实现；未就绪时无操作）。 */
  applyRedo(): void {
    const impl: (() => void) | null = this.redoImpl;
    if (impl !== null) {
      impl();
    }
  }

  /** 把账本的值复制到可观察扁平字段（重新赋值才会触发刷新）。 */
  private sync(): void {
    this.pages = this.book.pageCount();
    this.current = this.book.current;
    this.maxPages = this.book.maxPages;
    this.slots = this.book.indexes().slice();
    this.pageIds = this.book.pageIds();
    const regions: RegionBox[][] = [];
    for (let index = 0; index < this.pages; index++) {
      // regionsAt 返回副本；外层再包一个新数组 → 赋值即触发刷新
      regions.push(this.book.regionsAt(index).slice());
    }
    this.regions = regions;
    this.history.ensurePageCount(this.pages);
  }

  restorePages(ids: string[], boxes: RegionBox[][]): boolean
  {
    if (ids.length !== boxes.length || !this.book.restoreIds(ids))
    {
      return false;
    }
    for (let index = 0; index < ids.length; index++)
    {
      this.book.setRegions(index, boxes[index]);
    }
    this.history = new StrokeHistory(ids.length);
    this.readyPageId = '';
    this.sync();

    return true;
  }
  /** 设置页数上限（模型层负责夹紧到 1..MAX 并裁剪多余页）。 */
  setMaxPages(max: number): void
  {
    const previous: number = this.pages;

    this.book.setMaxPages(max);
    this.sync();
    if (previous > this.pages)
    {
      for (let index = previous - 1; index >= this.pages; index--)
      {
        this.history.removePage(index);
      }
      this.pageChangeImpl?.();
    }
  }

  /** 新增一页（空白、无框、无笔迹）；已达上限返回 false。 */
  addPage(): boolean
  {
    if (!this.book.addPage())
    {

      return false;
    }
    this.history.insertPage(this.book.current);
    this.sync();
    this.pageChangeImpl?.();

    return true;
  }

  /** 插页只移动历史页序，现有画布仍按稳定页号匹配。 */
  insertPageAfterCurrent(): boolean
  {
    const at: number = this.book.insertPageAfter(this.book.current);

    if (at < 0)
    {

      return false;
    }
    this.history.insertPage(at);
    this.sync();
    this.pageChangeImpl?.();

    return true;
  }

  /** 删除指定页并保留其他页的撤销、重做记录。 */
  removePage(index: number): boolean
  {
    if (!this.book.removePage(index))
    {

      return false;
    }
    this.history.removePage(index);
    this.sync();
    this.pageChangeImpl?.();

    return true;
  }

  /** 跳到第 index 页；越界返回 false。 */
  jumpTo(index: number): boolean
  {
    const jumped: boolean = this.book.jumpTo(index);

    if (jumped && this.current !== this.book.current)
    {
      this.current = this.book.current;
      this.pageChangeImpl?.();
    }

    return jumped;
  }

  /** 上一页；已在首页返回 false。 */
  prev(): boolean
  {

    return this.jumpTo(this.current - 1);
  }

  /** 下一页；已在末页返回 false。 */
  next(): boolean
  {

    return this.jumpTo(this.current + 1);
  }

  /** 第 index 页的框（副本；越界为空数组）。 */
  regionsAt(index: number): RegionBox[] {
    return this.book.regionsAt(index);
  }

  /** 覆盖第 index 页的框（模型层内部清洗）。 */
  setRegions(index: number, boxes: RegionBox[]): void {
    this.book.setRegions(index, boxes);
    this.sync();
  }

  /** 给第 index 页加一个框；非法/太小返回 false。 */
  addRegion(index: number, box: RegionBox): boolean {
    const added: boolean = this.book.addRegion(index, box);
    this.sync();
    return added;
  }

  /** 删除第 index 页的第 regionIndex 个框。 */
  removeRegion(index: number, regionIndex: number): boolean {
    const removed: boolean = this.book.removeRegion(index, regionIndex);
    this.sync();
    return removed;
  }

  /** 更新第 index 页的第 regionIndex 个框（拖动 / 改大小都走这里）。 */
  updateRegion(index: number, regionIndex: number, box: RegionBox): boolean {
    const updated: boolean = this.book.updateRegion(index, regionIndex, box);
    this.sync();
    return updated;
  }

  /** 每页框列表（供 `finish()` 传给 OcrBatchManager；按页序）。 */
  regionsList(): RegionBox[][] {
    const list: RegionBox[][] = [];
    const source: RegionBox[][] = this.book.regions;
    for (let index = 0; index < source.length; index++) {
      const page: RegionBox[] = source[index];
      list.push(page.slice());
    }
    return list;
  }

  /** 按页序生成截图组件 id（`${prefix}${slot}`），供 OCR 批处理使用。 */
  snapshotIds(prefix: string): string[] {
    return this.book.snapshotIds(prefix);
  }

  /** 记录一笔（笔迹数 / 撤销深度变化由组件负责刷新文案）。 */
  pushStroke(pageIndex: number, stroke: Stroke): void {
    this.history.push(pageIndex, stroke);
  }

  /** 丢掉某页笔迹历史（重做栈一并丢弃）。 */
  clearPageHistory(pageIndex: number): void {
    this.history.clearPage(pageIndex);
  }

  /**
   * 区域填白（转调已注册的 `maskImpl`）：把第 pageIndex 页上的框填成白色。
   * 批次阶段 B 会紧接着二次截图送 OCR，框内内容因此不会进入识别结果。
   */
  async maskPage(pageIndex: number, regions: RegionBox[]): Promise<void> {
    const impl: ((pageIndex: number, regions: RegionBox[]) => Promise<void>) | null = this.maskImpl;
    if (impl === null) {
      throw new Error('手写板尚未就绪：没有可用的区域填白能力');
    }
    await impl(pageIndex, regions);
  }
}

/** 一个采样点（画布 vp 坐标 + 压感；`pressure < 0` 表示该点没有压感信息）。 */
interface StrokeSample {
  x: number;
  y: number;
  pressure: number;
  stamp: number;
}

@Component
export struct HandwritingPager {
  /** 与父页面共享的分页状态。 */
  @ObjectLink state: HandwritingPagerState;
  /** 页数上限（与 state.setMaxPages 联动）。 */
  maxPages: number = MAX_HANDWRITING_PAGES;
  /** 翻页/增页/删页后通知父页面（父页面用它显示页码）。 */
  onStateChange: (pages: number, current: number) => void = () => {};
  /**
   * 笔迹变化后通知父页面（工具条的撤销/重做按钮据此启用/禁用；不再有状态行文案）：
   * `(可撤销步数, 是否可重做)`。
   */
  onStatsChange: (undoSteps: number, redoAvailable: boolean) => void = () => {};

  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private contextById: Map<string, CanvasRenderingContext2D> = new Map<string, CanvasRenderingContext2D>();
  private rendered: Map<string, number> = new Map<string, number>();
  private renderedHistory: StrokeHistory | null = null;
  private replayTimer: number = -1;
  private replayRevision: number = -1;
  @State mountedPageIds: string[] = [];
  /** 正在书写的页 id（空串表示未落笔）。 */
  private drawingPageId: string = '';
  /** 正在画的那一笔（未结束时为 null）。 */
  private activeStroke: Stroke | null = null;
  /** 上一移动点与时间（钢笔速度调制用）。 */
  private lastX: number = 0;
  private lastY: number = 0;
  private lastMoveMs: number = 0;
  private pointerId: number = -1;
  private sampleStamp: number = 0;
  private lastPressure: number = -1;
  private activeTool: number = -1;
  private previewRadius: number = 0;
  private lastWidth: number = 0;
  private lengthDrawn: number = 0;
  private baseWidth: number = DEFAULT_PEN_WIDTH;
  private wash: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private washVisible: boolean = false;

  /** 画布可视尺寸（vp；归一化坐标换算用）。 */
  @State canvasW: number = 0;
  @State canvasH: number = 0;
  /** 新建框时的虚线预览（像素坐标）。 */
  @State dragging: boolean = false;
  @State dragStartX: number = 0;
  @State dragStartY: number = 0;
  @State dragCurX: number = 0;
  @State dragCurY: number = 0;
  /** 当前手势类型与命中框（不参与渲染）。 */
  private dragMode: string = DRAG_NONE;
  private dragIndex: number = -1;
  private dragBaseX: number = 0;
  private dragBaseY: number = 0;
  private dragBaseW: number = 0;
  private dragBaseH: number = 0;

  /** 手写笔快捷操作（轻捏切橡皮 / 双击撤销）是否注册成功。 */
  private stylusShortcuts: boolean = false;

  /**
   * 连续被「仅手写笔输入」拒绝的手指触摸次数。
   *
   * 只在**触摸起点**（`TouchType.Down` / 框选手势起手）累加：一次手指点击会先后产生
   * Down/Move/Up 三条事件，若每条都数，点两下就到阈值，提示会糊在画布上。
   * 任何非手指输入（笔 / Unknown）进来立刻清零 —— 这是「连续」的语义。
   */
  private fingerRejectCount: number = 0;

  aboutToAppear(): void
  {
    this.state.writingImpl = (): boolean => this.activeStroke !== null;
    if (inkProbe.start())
    {
      this.getUIContext().getUIObserver().on('willDraw', inkProbe.draw);
    }
    this.state.setMaxPages(this.maxPages);
    // 注册填白实现：父页面通过 state.maskPage() 用到它
    this.state.maskImpl = (pageIndex: number, regions: RegionBox[]): Promise<void> =>
      this.maskPage(pageIndex, regions);
    this.state.replayAllImpl = () => this.replayAllPages();
    this.state.pageChangeImpl = () => this.replayAllPages();
    this.replayAllPages();
    // 工具条在父页面：撤销/重做需要重绘画布，只能由本组件注册实现供父页面转调
    this.state.undoImpl = () => {
      this.onUndo();
    };
    this.state.redoImpl = () => {
      this.onRedo();
    };
    // 切工具时结束进行中的这一笔（避免半笔悬空）
    this.state.toolChangeImpl = () =>
    {
      const interrupted: boolean = this.activeStroke !== null;

      this.resetGestureState();
      if (interrupted)
      {
        this.replayAllPages();
      }
    };
    // 手写笔快捷操作：轻捏切橡皮、双击撤销（取不到就静默禁用，不影响书写）
    this.stylusShortcuts = StylusAssist.enableShortcuts(
      () =>
      {
        if (this.state.inputBlocked)
        {
          return;
        }
        this.state.setTool(HW_TOOL_ERASER);
        promptAction.showToast({ message: '手写笔轻捏：已切到橡皮', duration: 1200 });
      },
      () => {
        this.onUndo();
      }
    );
    this.notifyParent();
  }

  aboutToDisappear(): void
  {
    if (inkProbe.enabled)
    {
      this.getUIContext().getUIObserver().off('willDraw', inkProbe.draw);
      inkProbe.stop();
    }
    StylusAssist.disableShortcuts();
    this.cancelReplay();
    this.state.readyPageId = '';
    this.state.writingImpl = null;
    this.state.pageChangeImpl = null;
    this.state.replayAllImpl = null;
    this.state.maskImpl = null;
    this.state.undoImpl = null;
    this.state.redoImpl = null;
    this.state.toolChangeImpl = null;
    this.contextById.clear();
    this.rendered.clear();
    this.renderedHistory = null;
    this.mountedPageIds = [];
  }

  // ------------------------------------------------------------------ 状态辅助

  private notifyParent(): void {
    this.onStateChange(this.state.pages, this.state.current);
  }

  /** 刷新撤销/重做可用性（落到 state 的可观察字段 + 通知父页面工具条）。 */
  private refreshStats(): void
  {
    const current: number = this.state.current;
    const history: StrokeHistory = this.state.history;
    const depth: number = history.undoDepth(current);
    const redo: boolean = history.canRedo(current);

    if (this.state.undoSteps !== depth || this.state.redoAvailable !== redo)
    {
      this.state.undoSteps = depth;
      this.state.redoAvailable = redo;
      this.onStatsChange(depth, redo);
    }
  }

  /** 按稳定页号复用已挂载的画布。 */
  private contextFor(pageId: string): CanvasRenderingContext2D
  {
    const existing: CanvasRenderingContext2D | undefined = this.contextById.get(pageId);
    let created: CanvasRenderingContext2D;

    if (existing !== undefined)
    {
      return existing;
    }
    created = new CanvasRenderingContext2D(this.settings);
    this.contextById.set(pageId, created);

    return created;
  }

  /** 当前页的稳定 id（无效时返回空串）。 */
  private currentPageId(): string {
    const ids: string[] = this.state.pageIds;
    if (this.state.current < 0 || this.state.current >= ids.length) {
      return '';
    }
    return ids[this.state.current];
  }

  /** 当前页的框列表（缺页时给空数组，避免渲染期取到 undefined）。 */
  private currentRegions(): RegionBox[] {
    const regions: RegionBox[][] = this.state.regions;
    if (this.state.current < 0 || this.state.current >= regions.length) {
      return [];
    }
    return regions[this.state.current];
  }

  private isSelectMode(): boolean {
    return this.state.tool === HW_TOOL_SELECT;
  }

  private isEraseMode(): boolean {
    return this.state.tool === HW_TOOL_ERASER;
  }

  // ------------------------------------------------------------------ 「仅手写笔输入」过滤（缺陷 1）

  /**
   * 这次输入要不要交给画布（`true` = 放行）。
   *
   * 三条硬规则（纯函数在 `model/penInput`，`tools/test/penInput.test.mjs` 全矩阵覆盖）：
   * 1. `penOnlyInput=false`：一律放行（默认，手指 + 笔都能写）；
   * 2. `penOnlyInput=true`：**只拒绝 `SourceTool.Finger`**；笔、`Unknown`（拿不到笔类型的设备）
   *    以及其它任何取值一律放行 —— 宁可漏放一次手指，也不能让笔写不了字；
   * 3. 被拒时累加「连续拒绝次数」，达到 `FINGER_REJECT_THRESHOLD` 且是它的整数倍才 toast 一次
   *    （`shouldShowRejectNotice`），其余静默；任何非手指输入把计数清零。
   *
   * 被拒的输入**不落笔、不进橡皮、不进框选、不动撤销栈**：调用点都在各自的最前面 return。
   *
   * @param sourceTool 本次输入的 `event.sourceTool`（`SourceTool` 枚举，页面传数值）
   * @param countRejection 是否把这次算进「连续拒绝次数」（只有触摸起点算，Move/Up 不算）
   */
  private penInputAllowedFor(sourceTool: number, countRejection: boolean): boolean {
    if (shouldAcceptTouch(this.state.penOnlyInput, sourceTool)) {
      if (sourceTool !== FINGER_TOOL) {
        // 笔 / Unknown 进来了：手指的「连续」被打算断
        this.fingerRejectCount = 0;
      }
      return true;
    }
    if (!countRejection) {
      return false;
    }
    this.fingerRejectCount = this.fingerRejectCount + 1;
    if (shouldShowRejectNotice(this.fingerRejectCount)) {
      promptAction.showToast({
        message: fingerRejectNoticeOnBoard(this.fingerRejectCount),
        duration: 3000
      });
    }
    return false;
  }

  // ------------------------------------------------------------------ 笔迹绘制

  /** 把 `paintFor` 的产物落到 canvas 上（颜色/线宽/合成模式都由模型层决定）。 */
  private applyPaint(context: CanvasRenderer, paint: BrushPaint): void
  {
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.globalCompositeOperation = paint.composite;
    context.strokeStyle = paint.strokeStyle;
    context.fillStyle = paint.strokeStyle;
    context.lineWidth = paint.lineWidth;
  }

  /** 单点（按下没移动）：实心圆点；橡皮同样按半径擦除。 */
  private drawDot(context: CanvasRenderer, stroke: Stroke): void
  {
    const paint: BrushPaint = paintFor(stroke.brush, stroke.color, stroke.width, stroke.erase);
    const radius: number = paint.lineWidth / 2;

    this.applyPaint(context, paint);
    context.beginPath();
    context.arc(stroke.points[0].x, stroke.points[0].y, radius, 0, Math.PI * 2);
    context.fill();
  }

  /** 半透明笔迹在独立的临时画布上连续预览，整笔只合成一次，避免圆帽相交处变黑。 */
  private isWash(stroke: Stroke): boolean
  {

    return !stroke.erase && (stroke.brush === 'marker' || stroke.brush === 'highlighter');
  }

  private clearWash(): void
  {
    if (this.previewRadius > 0)
    {
      const radius: number = this.previewRadius;

      this.wash.clearRect(this.lastX - radius, this.lastY - radius, radius * 2, radius * 2);
      this.previewRadius = 0;
    }
    if (this.washVisible)
    {
      this.wash.clearRect(0, 0, this.wash.width, this.wash.height);
      this.washVisible = false;
    }
  }

  /** 实时绘制与回放都直接到达本次采样位置，不另画末端半段。 */
  private tracePoint(context: CanvasRenderer, stroke: Stroke, index: number): void
  {
    const points: StrokePoint[] = stroke.points;
    const point: StrokePoint = points[index];

    if (index < 2 || stroke.erase || stroke.brush === 'pencil')
    {
      context.lineTo(point.x, point.y);
    }
    else
    {
      const control: StrokePoint = strokeControl(points[index - 2], points[index - 1], point);

      context.quadraticCurveTo(control.x, control.y, point.x, point.y);
    }
  }

  private drawSegment(context: CanvasRenderer, stroke: Stroke, index: number): void
  {
    const start: StrokePoint = stroke.points[index - 1];

    if (stroke.segmentWidths && stroke.segmentWidths.length >= index)
    {
      context.lineWidth = stroke.segmentWidths[index - 1];
    }
    context.beginPath();
    context.moveTo(start.x, start.y);
    this.tracePoint(context, stroke, index);
    context.stroke();
  }

  /** 会话内复用逐段线宽，旧版及重新打开的文档按单笔宽度绘制。 */
  private drawStroke(context: CanvasRenderer, stroke: Stroke): void
  {
    const paint: BrushPaint = paintFor(stroke.brush, stroke.color, stroke.width, stroke.erase);

    if (stroke.points.length === 0)
    {

      return;
    }
    if (stroke.points.length === 1)
    {
      this.drawDot(context, stroke);

      return;
    }
    this.applyPaint(context, paint);
    if (stroke.segmentWidths)
    {
      for (let index = 1; index < stroke.points.length; index++)
      {
        this.drawSegment(context, stroke, index);
      }

      return;
    }
    context.beginPath();
    context.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let index = 1; index < stroke.points.length; index++)
    {
      this.tracePoint(context, stroke, index);
    }
    context.stroke();
  }

  /** 终止离屏绘制，避免快速翻页后旧任务覆盖新页面。 */
  private cancelReplay(): void
  {
    if (this.replayTimer >= 0)
    {
      clearTimeout(this.replayTimer);
      this.replayTimer = -1;
    }
    this.replayRevision = -1;
  }

  /** 当前页与最近访问的一页保留原画布，其余页面只保留笔迹数据。 */
  private mountPage(pageId: string): void
  {
    const previous: string = this.mountedPageIds[0];
    const retained: string[] = [pageId];

    if (previous && previous !== pageId && this.state.pageIds.includes(previous))
    {
      retained.push(previous);
    }
    for (const id of this.mountedPageIds)
    {
      if (!retained.includes(id))
      {
        this.rendered.delete(id);
        this.contextById.delete(id);
      }
    }
    this.mountedPageIds = retained;
  }

  /** 画布只在完整内容提交后开放输入和截图。 */
  private markReady(pageId: string): void
  {
    this.rendered.set(pageId, this.state.history.revisionAt(this.state.current));
    if (this.state.readyPageId !== pageId)
    {
      this.state.readyPageId = pageId;
    }
    this.refreshStats();
  }

  /** 画布重新挂载或改变尺寸后，原有像素不再有效。 */
  private canvasReady(pageId: string): void
  {
    this.rendered.delete(pageId);
    if (pageId === this.currentPageId())
    {
      this.cancelReplay();
      this.replayAllPages();
    }
  }

  /** 在离屏画布上分批绘制，按完整笔画让出主线程，最后一次提交。 */
  private replayPage(pageId: string, context: CanvasRenderingContext2D): void
  {
    const history: StrokeHistory = this.state.history;
    const revision: number = history.revisionAt(this.state.current);
    const strokes: Stroke[] = [];
    let index: number = 0;
    let buffer: OffscreenCanvasRenderingContext2D;
    let drawBatch: () => void;

    if (context.width <= 0 || context.height <= 0)
    {
      return;
    }
    if (history.undoDepth(this.state.current) === 0)
    {
      context.clearRect(0, 0, context.width, context.height);
      this.markReady(pageId);

      return;
    }
    history.forEachStroke(this.state.current, (stroke: Stroke) =>
    {
      strokes.push(stroke);
    });
    this.replayRevision = revision;
    buffer = new OffscreenCanvasRenderingContext2D(context.width, context.height, this.settings);
    drawBatch = () =>
    {
      const start: number = Date.now();

      this.replayTimer = -1;
      if (this.currentPageId() !== pageId || this.state.history !== history ||
        history.revisionAt(this.state.current) !== revision || this.contextById.get(pageId) !== context)
      {
        return;
      }
      while (index < strokes.length)
      {
        this.drawStroke(buffer, strokes[index++]);
        if (index < strokes.length && Date.now() - start >= 8)
        {
          this.replayTimer = setTimeout(drawBatch, 0);

          return;
        }
      }
      context.transferFromImageBitmap(buffer.transferToImageBitmap());
      this.replayRevision = -1;
      this.markReady(pageId);
    };
    drawBatch();
  }

  /** 切页、恢复文档与尺寸变化共用缓存校验，避免重复重放同一版本。 */
  private replayAllPages(): void
  {
    const pageId: string = this.currentPageId();
    const revision: number = this.state.history.revisionAt(this.state.current);
    const context: CanvasRenderingContext2D | undefined = this.contextById.get(pageId);

    if (this.renderedHistory !== this.state.history)
    {
      this.cancelReplay();
      this.rendered.clear();
      this.renderedHistory = this.state.history;
    }
    if (this.mountedPageIds[0] !== pageId)
    {
      this.cancelReplay();
      this.resetGestureState();
      this.mountPage(pageId);
    }
    if (context && this.rendered.get(pageId) === revision)
    {
      this.markReady(pageId);

      return;
    }
    if (this.replayRevision === revision)
    {
      return;
    }
    this.cancelReplay();
    this.state.readyPageId = '';
    if (context)
    {
      this.replayPage(pageId, context);
    }
  }

  // ------------------------------------------------------------------ 工具 / 笔刷

  /** 抬笔时以变化触点为准，避免用仍然按住屏幕的另一根手指来延长笔迹。 */
  private primaryTouch(event: TouchEvent): TouchObject | null
  {
    const changed: TouchObject[] = event.changedTouches;
    const touches: TouchObject[] = changed && changed.length > 0 ? changed : event.touches;

    if (!touches || touches.length === 0)
    {

      return null;
    }
    for (const touch of touches)
    {
      if (this.pointerId < 0 || touch.id === this.pointerId)
      {

        return touch;
      }
    }

    return null;
  }

  /** 优先用事件或历史原始力值。部分设备的触点是经过密度换算的小数。 */
  private readPressure(touch: TouchObject, force: number = 0): number
  {
    const raw: number | undefined = touch.pressure;

    if (Number.isFinite(force) && force > 0)
    {

      return force <= 1 ? force * 65535 : Math.min(force, 65535);
    }
    if (raw === undefined || !Number.isFinite(raw) || raw <= 0)
    {

      return -1;
    }

    return raw < 1 ? raw * 65535 : Math.min(raw, 65535);
  }

  /** 重采样点可能不含压力，缺失时只使用同一触点的硬件报告，避免混入另一只手。 */
  private currentPressure(event: TouchEvent, touch: TouchObject): number
  {
    const pressure: number = this.readPressure(touch, event.pressure);

    if (pressure <= 0 && event.touches)
    {
      for (const raw of event.touches)
      {
        if (raw.id === touch.id)
        {

          return this.readPressure(raw);
        }
      }
    }

    return pressure;
  }

  /** 历史点和当前点共用触点编号和时间域。无历史点的设备仍然可书写。 */
  private collectSamples(event: TouchEvent, touch: TouchObject | null): StrokeSample[]
  {
    const samples: StrokeSample[] = [];
    let history: HistoricalPoint[] = [];

    try
    {
      history = event.getHistoricalPoints();
    }
    catch
    {
      history = [];
    }
    if (history)
    {
      for (const point of history)
      {
        const prior: TouchObject = point.touchObject;

        if (prior && prior.id === this.pointerId &&
          (!(point.timestamp > 0) || point.timestamp > this.sampleStamp))
        {
          if (inkProbe.enabled)
          {
            inkProbe.stats.force.add(point.force);
          }
          if ((event.timestamp > 0 && point.timestamp > event.timestamp) ||
            (touch && prior.x === touch.x && prior.y === touch.y && point.timestamp === event.timestamp))
          {
            continue;
          }
          samples.push({
            x: prior.x, y: prior.y, pressure: this.readPressure(prior, point.force),
            stamp: point.timestamp
          });
        }
      }
    }
    if (touch)
    {
      samples.push({ x: touch.x, y: touch.y, pressure: this.currentPressure(event, touch), stamp: event.timestamp });
    }

    return samples;
  }

  /** 逐段压感只保留在撤销栈，文档沿用单笔宽度，按距离加权以免密集收笔改变整笔粗细。 */
  private sampleWidth(stroke: Stroke, sample: StrokeSample, distance: number,
    elapsedMs: number, release: boolean): number
  {
    const speed: number = distance / Math.max(1, elapsedMs);
    const base: number = this.baseWidth * speedWidthScaleFor(stroke.brush, speed);
    let width: number = this.lastWidth;

    if (sample.pressure > 0 && Number.isFinite(sample.pressure))
    {
      this.lastPressure = sample.pressure;
    }
    if (!release || width <= 0)
    {
      const ratio: number = Math.sqrt(Math.max(0, Math.min(1, this.lastPressure / 65535)));
      const target: number = this.lastPressure > 0 ?
        Math.max(1, pressureWidth(base, ratio * 65535) * 1.45, Math.round(this.baseWidth * 375) / 1000) : base;

      width = filterWidth(width, target, distance);
    }
    this.lengthDrawn += distance;
    stroke.width += (width - stroke.width) * distance / this.lengthDrawn;
    this.lastWidth = width;

    return width;
  }

  private appendSample(context: CanvasRenderingContext2D, stroke: Stroke, paint: BrushPaint,
    sample: StrokeSample, fallbackMs: number, release: boolean): void
  {
    const dx: number = sample.x - this.lastX;
    const dy: number = sample.y - this.lastY;
    const distance: number = Math.sqrt(dx * dx + dy * dy);
    const delta: number = (sample.stamp - this.sampleStamp) / 1000000;
    const elapsed: number = this.sampleStamp > 0 && delta > 0 ? delta : fallbackMs;
    const raw: StrokePoint = { x: sample.x, y: sample.y };
    const index: number = stroke.points.length;
    const previousWidth: number = this.lastWidth;

    if (!Number.isFinite(distance) || distance < 0.2 ||
      (sample.stamp > 0 && sample.stamp < this.sampleStamp))
    {
      if (inkProbe.enabled && sample.stamp > 0 && sample.stamp < this.sampleStamp)
      {
        inkProbe.stats.stale++;
      }

      return;
    }
    if (this.previewRadius > 0)
    {
      this.clearWash();
    }
    if (!stroke.erase)
    {
      const width: number = this.sampleWidth(stroke, sample, distance, elapsed, release);

      if (stroke.segmentWidths)
      {
        stroke.segmentWidths.push(width);
      }
    }
    stroke.points.push(paint.jitter > 0 ? jitterPoint(raw, paint.jitter) : raw);
    if (this.isWash(stroke))
    {
      this.tracePoint(this.wash, stroke, index);
    }
    else
    {
      this.drawSegment(context, stroke, index);
    }
    if (inkProbe.enabled)
    {
      inkProbe.segment(previousWidth > 0 && Math.abs(this.lastWidth - previousWidth) >= 0.05);
    }
    this.lastX = sample.x;
    this.lastY = sample.y;
    this.sampleStamp = sample.stamp;
  }

  private beginStroke(pageId: string, context: CanvasRenderingContext2D,
    touch: TouchObject, event: TouchEvent): void
  {
    const erase: boolean = this.isEraseMode();
    const base: number = erase ? ERASER_BASES[this.state.eraserIndex] : this.state.penWidth;
    const stroke: Stroke = {
      points: [{ x: touch.x, y: touch.y }], width: base, color: this.state.penColor,
      erase: erase, brush: this.state.brush
    };
    const paint: BrushPaint = paintFor(stroke.brush, stroke.color, stroke.width, erase);

    this.rendered.delete(pageId);
    this.clearWash();
    if (this.isWash(stroke))
    {
      this.applyPaint(this.wash, paint);
      this.wash.beginPath();
      this.wash.moveTo(touch.x, touch.y);
    }
    else if (!erase)
    {
      stroke.segmentWidths = [];
    }
    this.activeStroke = stroke;
    this.drawingPageId = pageId;
    this.pointerId = touch.id;
    this.sampleStamp = event.timestamp;
    this.activeTool = Number(event.sourceTool);
    this.lastX = touch.x;
    this.lastY = touch.y;
    this.baseWidth = base;
    this.lastPressure = this.currentPressure(event, touch);
    this.lastWidth = 0;
    this.lengthDrawn = 0;
    this.lastMoveMs = Date.now();
    this.applyPaint(context, paint);
    if (!erase && !this.isWash(stroke))
    {
      this.previewRadius = Math.ceil(paint.lineWidth / 2) + 2;
      this.drawDot(this.wash, stroke);
    }
    StylusAssist.boostFrame(0);
  }

  private handleTouch(pageId: string, event: TouchEvent): void
  {
    const end: boolean = event.type === TouchType.Up || event.type === TouchType.Cancel;
    const stroke: Stroke | null = this.activeStroke;
    let touch: TouchObject | null;
    let context: CanvasRenderingContext2D;

    if (this.state.inputBlocked || this.state.readyPageId !== pageId)
    {
      inkProbe.stats.blocked++;

      return;
    }
    if (!end && !this.penInputAllowedFor(Number(event.sourceTool), event.type === TouchType.Down))
    {
      inkProbe.stats.rejected++;

      return;
    }
    if (this.isSelectMode() || pageId !== this.currentPageId())
    {

      return;
    }
    touch = this.primaryTouch(event);
    if (inkProbe.enabled && touch)
    {
      inkProbe.stats.touch.add(touch.pressure);
    }
    context = this.contextFor(pageId);

    if (event.type === TouchType.Down)
    {
      if (stroke && pageId === this.drawingPageId && event.changedTouches &&
        event.changedTouches.length > 0 && (Number(event.sourceTool) === PEN_TOOL ||
        (touch && touch.id === this.pointerId)))
      {
        this.finishStroke(context, stroke);
        touch = this.primaryTouch(event);
      }
      if (!this.activeStroke && touch && Number.isFinite(touch.x) && Number.isFinite(touch.y))
      {
        this.beginStroke(pageId, context, touch, event);
      }

      return;
    }
    if (!stroke || pageId !== this.drawingPageId || (!end && event.type !== TouchType.Move))
    {
      inkProbe.stats.orphan++;

      return;
    }
    if (end && !touch && this.activeTool === PEN_TOOL && Number(event.sourceTool) === PEN_TOOL &&
      (!event.touches || event.touches.length === 0) && event.type === TouchType.Cancel)
    {
      this.finishStroke(context, stroke);

      return;
    }
    if (!touch && (!end || (event.changedTouches && event.changedTouches.length > 0)))
    {
      inkProbe.stats.mismatch++;

      return;
    }
    this.continueStroke(context, stroke, event, touch, end);
  }

  private continueStroke(context: CanvasRenderingContext2D, stroke: Stroke, event: TouchEvent,
    touch: TouchObject | null, end: boolean): void
  {
    const samples: StrokeSample[] = this.collectSamples(event, event.type === TouchType.Cancel ? null : touch);
    const now: number = Date.now();
    const fallbackMs: number = Math.max(1, (now - this.lastMoveMs) / Math.max(1, samples.length));
    const paint: BrushPaint = paintFor(stroke.brush, stroke.color, this.baseWidth, stroke.erase);

    for (let index = 0; index < samples.length; index++)
    {
      this.appendSample(context, stroke, paint, samples[index], fallbackMs,
        end && index === samples.length - 1);
    }
    this.lastMoveMs = now;
    if (!end)
    {
      if (this.isWash(stroke) && stroke.points.length > 1)
      {
        this.clearWash();
        this.wash.lineWidth = paintFor(stroke.brush, stroke.color, stroke.width, false).lineWidth;
        this.wash.stroke();
        this.washVisible = true;
      }
      if (StylusAssist.boostFrame(2))
      {
        inkProbe.stats.boosted++;
      }

      return;
    }
    this.finishStroke(context, stroke);
  }

  /** 丢失抬笔事件时，下一次落笔先封存旧笔画，禁止跨笔连线。 */
  private finishStroke(context: CanvasRenderingContext2D, stroke: Stroke): void
  {
    this.clearWash();
    this.drawingPageId = '';
    this.activeStroke = null;
    this.pointerId = -1;
    StylusAssist.boostFrame(1);
    if (stroke.points.length === 1 || this.isWash(stroke))
    {
      this.drawStroke(context, stroke);
    }
    this.state.pushStroke(this.state.current, stroke);
    this.markReady(this.currentPageId());
    this.state.notifyDirty();
  }

  // ------------------------------------------------------------------ 撤销 / 重做

  private onUndo(): void
  {
    if (this.state.inputBlocked || this.activeStroke !== null ||
      this.state.readyPageId !== this.currentPageId() || !this.state.history.undoLast(this.state.current))
    {
      return;
    }
    this.replayAllPages();
    this.state.notifyDirty();
  }

  private onRedo(): void
  {
    const pageId: string = this.currentPageId();
    const context: CanvasRenderingContext2D | undefined = this.contextById.get(pageId);
    let stroke: Stroke | null;

    if (this.state.inputBlocked || this.activeStroke !== null || this.state.readyPageId !== pageId || !context)
    {
      return;
    }
    stroke = this.state.history.redoLast(this.state.current);
    if (stroke === null)
    {
      return;
    }
    this.drawStroke(context, stroke);
    this.markReady(pageId);
    this.state.notifyDirty();
  }

  // ------------------------------------------------------------------ 区域框手势

  /** 命中测试：返回被点中的框下标（从最后绘制的开始，视觉上层优先）；没有命中返回 -1。 */
  private hitRegionIndex(x: number, y: number): number {
    const regions: RegionBox[] = this.currentRegions();
    if (this.canvasW <= 0 || this.canvasH <= 0) {
      return -1;
    }
    for (let index = regions.length - 1; index >= 0; index--) {
      const box: RegionBox = regions[index];
      const left: number = box.x * this.canvasW;
      const top: number = box.y * this.canvasH;
      const right: number = left + box.w * this.canvasW;
      const bottom: number = top + box.h * this.canvasH;
      if (x >= left && x <= right && y >= top && y <= bottom) {
        return index;
      }
    }
    return -1;
  }

  /** 点是否落在某个框的右下角「改大小」手柄上。 */
  private isOnHandle(index: number, x: number, y: number): boolean {
    const regions: RegionBox[] = this.currentRegions();
    if (index < 0 || index >= regions.length || this.canvasW <= 0 || this.canvasH <= 0) {
      return false;
    }
    const box: RegionBox = regions[index];
    const right: number = (box.x + box.w) * this.canvasW;
    const bottom: number = (box.y + box.h) * this.canvasH;
    return x >= right - HANDLE_SIZE - 2 && y >= bottom - HANDLE_SIZE - 2;
  }

  /** 手势开始：命中框 → 移动/改大小；空白处 → 新建。 */
  private handleGestureStart(event: GestureEvent): void {
    // 缺陷 1 的第二个入口：`手动框` 走的是 overlay 上的 PanGesture（不经过 handleTouch），
    // 所以「只接受手写笔」时手指也不能拉框 —— 一次起手算一次连续拒绝。
    if (!this.penInputAllowedFor(Number(event.sourceTool), true)) {
      return;
    }
    if (this.canvasW <= 0 || this.canvasH <= 0) {
      return;
    }
    const fingers = event.fingerList;
    if (fingers === undefined || fingers.length === 0) {
      return;
    }
    const x: number = fingers[0].localX;
    const y: number = fingers[0].localY;
    this.dragStartX = x;
    this.dragStartY = y;
    const index: number = this.hitRegionIndex(x, y);
    if (index >= 0) {
      const box: RegionBox = this.currentRegions()[index];
      this.dragIndex = index;
      this.dragBaseX = box.x;
      this.dragBaseY = box.y;
      this.dragBaseW = box.w;
      this.dragBaseH = box.h;
      this.dragMode = this.isOnHandle(index, x, y) ? DRAG_RESIZE : DRAG_MOVE;
      return;
    }
    // 空白处起手：拖拽新建（先显示虚线预览，松手才入账）
    this.dragIndex = -1;
    this.dragMode = DRAG_CREATE;
    this.dragCurX = x;
    this.dragCurY = y;
    this.dragging = true;
  }

  /** 手势移动：按模式翻译成归一化坐标。 */
  private handleGestureUpdate(event: GestureEvent): void {
    if (this.dragMode === DRAG_NONE) {
      return;
    }
    if (this.dragMode === DRAG_CREATE) {
      this.dragCurX = this.dragStartX + event.offsetX;
      this.dragCurY = this.dragStartY + event.offsetY;
      return;
    }
    const box: RegionBox = this.currentRegions()[this.dragIndex];
    if (box === undefined) {
      this.dragMode = DRAG_NONE;
      return;
    }
    if (this.dragMode === DRAG_MOVE) {
      const next: RegionBox = {
        x: this.dragBaseX + event.offsetX / this.canvasW,
        y: this.dragBaseY + event.offsetY / this.canvasH,
        w: this.dragBaseW,
        h: this.dragBaseH
      };
      this.state.updateRegion(this.state.current, this.dragIndex, next);
      return;
    }
    // DRAG_RESIZE：不小于 MIN_REGION_SIDE，避免缩成看不见的一条线
    const width: number = this.dragBaseW + event.offsetX / this.canvasW;
    const height: number = this.dragBaseH + event.offsetY / this.canvasH;
    const next: RegionBox = {
      x: this.dragBaseX,
      y: this.dragBaseY,
      w: width < MIN_REGION_SIDE ? MIN_REGION_SIDE : width,
      h: height < MIN_REGION_SIDE ? MIN_REGION_SIDE : height
    };
    this.state.updateRegion(this.state.current, this.dragIndex, next);
  }

  /** 手势结束：新建框归一化 + sanitize 后入账（太小/越界直接丢弃，不弹错）。 */
  private handleGestureEnd(event: GestureEvent): void {
    // 拖动/改大小结束时框已经变了，同样要存草稿
    const endedMode: string = this.dragMode;
    if (this.dragMode === DRAG_CREATE && this.dragging) {
      this.dragging = false;
      if (this.canvasW > 0 && this.canvasH > 0) {
        const left: number = Math.min(this.dragStartX, this.dragCurX);
        const top: number = Math.min(this.dragStartY, this.dragCurY);
        const raw: RegionBox = {
          x: left / this.canvasW,
          y: top / this.canvasH,
          w: Math.abs(this.dragCurX - this.dragStartX) / this.canvasW,
          h: Math.abs(this.dragCurY - this.dragStartY) / this.canvasH
        };
        const box: RegionBox | null = sanitizeRegion(raw);
        if (box !== null) {
          this.state.addRegion(this.state.current, box);
          this.refreshStats();
          this.state.notifyDirty();
        }
      }
    }
    this.dragMode = DRAG_NONE;
    this.dragIndex = -1;
    if (endedMode === DRAG_MOVE || endedMode === DRAG_RESIZE) {
      this.state.notifyDirty();
    }
  }

  private removeRegionAt(index: number): void {
    if (this.state.removeRegion(this.state.current, index)) {
      this.refreshStats();
      this.state.notifyDirty();
    }
  }

  /**
   * 区域填白（批次阶段 B 调用）：把第 pageIndex 页的框填成白色。
   *
   * ⚠ 填白会抹掉框内笔迹，这是**允许**的：原始页面截图已在阶段 A 落盘，
   * 框内内容随时可从附件原图查看；这里只是让送 OCR 的图不含框内内容。
   * 填白前把合成模式复位成 `source-over`，否则上一笔若是橡皮（`destination-out`）
   * 就会「填白变成擦成透明」。
   *
   * 填白后不需要手动刷新：`componentSnapshot.get` 前的 `preparePage` 会等一帧（80ms），
   * 画布重新绘制完成后再截图。
   */
  async maskPage(pageIndex: number, regions: RegionBox[]): Promise<void>
  {
    const ids: string[] = this.state.pageIds;
    const pageId: string = ids[pageIndex];
    const context: CanvasRenderingContext2D | undefined = this.contextById.get(pageId);
    let rects: MaskRect[];

    if (!context || this.state.readyPageId !== pageId || this.currentPageId() !== pageId)
    {
      throw new Error(`第 ${pageIndex + 1} 页不存在，无法区域填白`);
    }
    rects = regionsToMaskRects(regions, context.width, context.height);
    this.rendered.delete(pageId);
    context.save();
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = CANVAS_PAINTS.mask;
    for (const rect of rects)
    {
      context.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    context.restore();
  }

  // ------------------------------------------------------------------ 视图

  /** 单个区域框：虚线框体 + 右下角改大小手柄 + 右上角删除按钮（手势统一在 overlay 上）。 */
  @Builder
  regionBox(box: RegionBox, index: number) {
    Stack() {
      Text('×')
        .width(DELETE_SIZE)
        .height(DELETE_SIZE)
        .fontSize(FONT.caption)
        .textAlign(TextAlign.Center)
        .borderRadius(DELETE_SIZE / 2)
        .backgroundColor($r('app.color.surface_raised'))
        .fontColor($r('app.color.danger'))
        .border({ width: 1, color: REGION_STROKE })
        .position({ x: Math.max(0, box.w * this.canvasW - DELETE_SIZE - 2), y: 2 })
        .onClick(() => {
          this.removeRegionAt(index);
        })
      Text('')
        .width(HANDLE_SIZE)
        .height(HANDLE_SIZE)
        .backgroundColor($r('app.color.surface_raised'))
        .border({ width: 1, color: REGION_STROKE })
        .borderRadius(3)
        .position({
          x: Math.max(0, box.w * this.canvasW - HANDLE_SIZE - 2),
          y: Math.max(0, box.h * this.canvasH - HANDLE_SIZE - 2)
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width(box.w * this.canvasW)
    .height(box.h * this.canvasH)
    .position({ x: box.x * this.canvasW, y: box.y * this.canvasH })
    .border({ width: 1.5, color: REGION_STROKE, style: BorderStyle.Dashed })
    .backgroundColor(REGION_FILL)
    .borderRadius(4)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  /** 切页/增删页时清掉进行中的手势与未完成的一笔。 */
  private resetGestureState(): void {
    this.drawingPageId = '';
    this.activeStroke = null;
    this.pointerId = -1;
    this.clearWash();
    this.dragMode = DRAG_NONE;
    this.dragging = false;
  }

  build()
  {
    Stack()
    {
      ForEach(
        this.mountedPageIds,
        (pageId: string) =>
        {
          Canvas(this.contextFor(pageId))
            .id(`${HANDWRITING_PAGE_ID_PREFIX}${pageId}`)
            .width('100%')
            .height('100%')
            .opacity(pageId === this.currentPageId() && pageId === this.state.readyPageId ? 1 : 0)
            .backgroundColor($r('app.color.ink_paper'))
            .hitTestBehavior(
              pageId === this.state.readyPageId && !this.isSelectMode() ? HitTestMode.Default : HitTestMode.None
            )
            .onReady(() => this.canvasReady(pageId))
            .onTouch((event: TouchEvent) =>
            {
              if (inkProbe.enabled)
              {
                inkProbe.input(event);
              }
              this.handleTouch(pageId, event);
              if (inkProbe.enabled)
              {
                inkProbe.finishInput();
              }
            })
        },
        (pageId: string) => `page-id-${pageId}`
      )

      Canvas(this.wash)
        .width('100%')
        .height('100%')
        .hitTestBehavior(HitTestMode.None)

      if (!this.state.readyPageId)
      {
        LoadingProgress()
          .width(28)
          .height(28)
          .color($r('app.color.brand'))
          .accessibilityText('正在还原本页笔迹')
          .hitTestBehavior(HitTestMode.None)
      }

      // ---- 框选 overlay：与笔迹 Canvas **兄弟节点**，永远不会进入 componentSnapshot 截图。
      // 关键字里带几何值：几何一变组件就重建，保证拖动/改大小每帧都能看到新位置；
      // 手势挂在这一层（自身不重建），所以手势不会被重建打断。
      Stack() {
        ForEach(
          this.currentRegions(),
          (box: RegionBox, index: number) => {
            this.regionBox(box, index)
          },
          (box: RegionBox, index: number) =>
            `region-${this.state.current}-${index}-${box.x}-${box.y}-${box.w}-${box.h}`
        )
        if (this.dragging) {
          Stack() {}
          .width(Math.abs(this.dragCurX - this.dragStartX))
          .height(Math.abs(this.dragCurY - this.dragStartY))
          .position({
            x: Math.min(this.dragStartX, this.dragCurX),
            y: Math.min(this.dragStartY, this.dragCurY)
          })
          .border({ width: 1.5, color: REGION_STROKE, style: BorderStyle.Dashed })
          .backgroundColor(REGION_FILL)
          .borderRadius(4)
          .hitTestBehavior(HitTestMode.None)
        }
      }
      .width('100%')
      .height('100%')
      .hitTestBehavior(this.isSelectMode() ? HitTestMode.Default : HitTestMode.None)
      .gesture(
        PanGesture()
          .onActionStart((event: GestureEvent) => {
            this.handleGestureStart(event);
          })
          .onActionUpdate((event: GestureEvent) => {
            this.handleGestureUpdate(event);
          })
          .onActionEnd((event: GestureEvent) => {
            this.handleGestureEnd(event);
          })
      )
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.ink_paper'))
    .clip(true)
    .onAreaChange((_oldValue: Area, newValue: Area) =>
    {
      const width: number = Number(newValue.width);
      const height: number = Number(newValue.height);
      const resized: boolean = this.canvasW > 0 && this.canvasH > 0 &&
        (width !== this.canvasW || height !== this.canvasH);

      if (width <= 0 || height <= 0 || !Number.isFinite(width) || !Number.isFinite(height))
      {
        return;
      }
      if (resized)
      {
        this.state.history.rescale(width / this.canvasW, height / this.canvasH);
      }
      this.canvasW = width;
      this.canvasH = height;
      this.state.canvasW = width;
      this.state.canvasH = height;
      if (resized || !this.state.readyPageId)
      {
        this.replayAllPages();
      }
      this.state.notifyCanvasReady();
    })
  }
}
