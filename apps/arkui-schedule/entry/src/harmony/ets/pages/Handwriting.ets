import { promptAction, router, UIUtils } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import {
  HANDWRITING_PAGE_ID_PREFIX,
  HandwritingPager,
  HandwritingPagerState,
  HW_TOOL_BRUSH,
  HW_TOOL_ERASER,
  HW_TOOL_SELECT,
  MAX_HANDWRITING_PAGES
} from '../handwriting/HandwritingPager';
import { OcrBatchManager } from '../ocr/OcrBatchManager';
import type { OcrBatchResult } from '../ocr/OcrBatchManager';
import { buildArchivedAttachmentRefs, buildImageAttachmentRefs } from '../model/attachments';
import type { PageShotRef } from '../model/attachments';
import { attachmentStore } from '../services/attachmentStore';
import { inkProbe } from '../handwriting/InkProbe';
import { InkAutosave } from '../handwriting/InkAutosave';
import { draftStore } from '../services/draftStore';
import { settingsStore } from '../services/settingsStore';
import { localDateKey } from '../common/date';
import { describeError, scheduleStore } from '../services/scheduleStore';
import { BRUSHES, brushSpec, paintFor } from '../model/brush';
import type { BrushKind, BrushSpec } from '../model/brush';
import { PEN_WIDTHS, PEN_COLORS, DEFAULT_ERASER_INDEX, ERASER_BASES } from '../model/strokeHistory';
import { CANVAS_PAINTS } from '../model/theme';
import type { Stroke } from '../model/strokeHistory';
import {
  DRAFT_KEY_DEFAULT,
  DRAFT_VERSION,
  fromDraftBoxes,
  fromDraftStrokes,
  hasContent,
  isUsableCanvas,
  parseDraft,
  sanitizeDraftKey,
  toDraftBoxes,
  toDraftStrokes
} from '../model/draft';
import type { DraftDoc, DraftPage, DraftParseResult } from '../model/draft';
import { DIVIDER, FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN, isLandscapeSize } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { toolbarMetrics, writingLayout } from '../model/toolbarMetrics';
import type { ToolbarMetrics, WritingLayout } from '../model/toolbarMetrics';
import type { RegionBox } from '../model/types';
import type { Attachment } from '../model/types';
import { IMAGE_MAX_BYTES, IMAGE_MAX_SIDE, TABLE_DEFAULT_LINES, addEmptyPage, bringToFront, clampTableLines, countObjects, deleteObject, findObject, hitTest, imageEntryName, imageObjectRefs, imageRectFor, makePageObject, moveObject, objectsOfPage, removePageObjects, replaceObject, resizeObject, serializePageObjects, setObjectsOfPage, tableRect } from '../model/pageObjects';
import type { ImageObjectRef, NormalizedRect, ObjectsByPage, PageObject } from '../model/pageObjects';
import { canOcrTable, objectsToMask, tableOcrEnabled, tablePlaceholder } from '../model/tableOcr';
import { imageObjectFromSelection, parsePageObjectsDoc } from '../model/pageObjects';
import type { SelectionImagePlan } from '../model/pageObjects';
import type { TableCellTask, TableOcrResult } from '../ocr/OcrBatchManager';
import { objectPlaceholder, sortObjectsByPosition } from '../model/pageObjects';
import type { SavedImage } from '../services/attachmentStore';

/** 插入图片的 JPEG 质量：先 90（清晰），体积仍超 5MB 再降到 60。 */
const IMAGE_JPEG_QUALITY: number = 90;
const IMAGE_JPEG_LOW_QUALITY: number = 60;

const CELL_EXIT: string = 'exit';
const CELL_INK: string = 'ink';
const CELL_ERASER: string = 'eraser';
const CELL_SELECT: string = 'select';
const CELL_INSERT: string = 'insert';
const CELL_UNDO: string = 'undo';
const CELL_REDO: string = 'redo';
const CELL_FINISH: string = 'finish';
const MENU_ROW_HEIGHT: number = 44;
/** 二级面板每项最小宽度（vp）——用户定版 ≥140。 */
const MENU_MIN_WIDTH: number = 140;
/** 面板里粗细圆点的直径（与 `PEN_WIDTHS` 一一对应，定版 4/7/10/13/16）。 */
const SIZE_DOTS: number[] = [4, 7, 10, 13, 16];
/** 颜色名（与 `PEN_COLORS` 顺序一一对应）。 */
const COLOR_LABELS: string[] = ['黑', '红', '蓝', '绿', '橙'];
/** 「笔迹设置」面板：笔形 + 粗细合在一个浮层里（用户需求：合并成一个二级菜单）。 */
const PANEL_INK: string = 'ink';
/** 「插入」二级菜单：图片 / 表格（不为它们各加一个 rail 按钮）。 */
const PANEL_ERASER: string = 'eraser';
const ERASER_LABELS: string[] = ['小', '中', '大'];
const ERASER_KEY: string = 'handwriting.eraserIndex';
const PANEL_INSERT: string = 'insert';
/** 笔迹设置面板最小宽度（vp）——用户定版 ≥260（三段：笔形 / 粗细 / 颜色）。 */
const INK_PANEL_MIN_WIDTH: number = 260;
/** 笔迹设置面板里 chip / 档位格的触控高度（vp）——定版 ≥40。 */
const CHIP_HEIGHT: number = 40;
/** 首次引导存储（不建设置项，只存一个布尔标记）。 */
const TIP_STORE: string = 'handwriting';
const TIP_KEY: string = 'handwriting.tipShown';
/** 两步删除确认的阶段。 */
const CONFIRM_NONE: number = 0;
const CONFIRM_FIRST: number = 1;
const CONFIRM_SECOND: number = 2;
/** 抬笔后自动保存草稿的防抖时间（ms）。 */
const DRAFT_SAVE_DEBOUNCE_MS: number = 2000;
/** 草稿提示文案（用户可见，别写内部术语）。 */
const DRAFT_TOAST_RESTORED: string = '已恢复上次未完成的手迹';
const DRAFT_TOAST_SAVE_FAILED: string = '暂存失败，请检查存储空间或减少内容后重试。手写板已保留。';

/** 归一化坐标点（拖拽起点、触摸换算共用，避免 ArkTS 禁止的"对象字面量当类型"）。 */
interface NormPoint {
  nx: number;
  ny: number;
}

@Entry
@Component
struct Handwriting {
  /**
   * 与手写板组件共享的分页/书写状态（工具条直接改 `state` 里的 brush/penWidth/penColor/tool，
   * 画布读同一份；撤销/重做由画布组件注册的实现转调）。
   */
  @State pagerState: HandwritingPagerState = new HandwritingPagerState();
  // ⚠ 不在这里维护 pageCount / currentPage / undoSteps / redoAvailable 副本：
  // 它们是 `HandwritingPagerState`（@Observed）的字段，**唯一真相源**在 pagerState 里。
  // 过去父页面持有一份 @State 副本，只靠 onStateChange 同步 —— 插页/删页走的是
  // `state.insertPageAfterCurrent()/removePage()`，不会触发那个回调，于是页码停在 1/1、
  // `−` 的 enabled 也停在旧值（删除功能直接不可用，真机 P0）。现改为 build 里直接读 pagerState。
  /** 当前展开的二级面板（'' = 全关）。 */
  @State panel: string = '';
  /** 删除确认阶段（0/1/2）。 */
  @State confirmStage: number = CONFIRM_NONE;
  /**
   * 当前页的可调对象（框 / 图片 / 表格，共用一套交互）。
   *
   * **B1 已知限制**：这里是「当前页一份列表」，翻页时不清空也不按页保存 ——
   * 按页持久化（以 `PageBook` 的稳定页 id 为键）会在 B2 与 `pageObjects` 写进 JSONL 时一起做，
   * 避免现在改数据形状把已通过的模型测试推翻。
   */
  @State objectsByPage: ObjectsByPage = {};
  /** 「插入 → 表格」面板里的行列选择（1..10，默认 3×3）。 */
  /** OCR 进度文案（表格逐格识别时显示在状态行）。 */
  @State ocrProgress: string = '';
  @State restoring: boolean = true;
  @State restoreProblem: string = '';
  @State previewText: string = '';
  private previewRaw: string = '';
  private stagedRefs: Attachment[] = [];
  private stagedDraft: string = '';
  private stagedObjects: string = '';
  private draftDirty: boolean = false;
  private draftRevision: number = 0;
  private firstDirtyAt: number = 0;
  private draftSaving: boolean = false;
  private draftSaver: InkAutosave = new InkAutosave();
  private localRestored: boolean = false;
  private imageGeneration: number = 0;
  @State insertRows: number = TABLE_DEFAULT_LINES;
  @State insertCols: number = TABLE_DEFAULT_LINES;
  /** 当前选中的对象 id（'' = 没选中）；选中态画品牌色描边 + 手柄 + ×。 */
  @State selectedObjectId: string = '';
  /** 对象层尺寸（vp，onAreaChange 写入；归一化坐标换算用）。 */
  private objectW: number = 0;
  private objectH: number = 0;
  /** 对象层画布上下文与图片位图缓存（B2 阶段用选图结果填充）。 */
  private objectCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private objectImages: Map<string, image.PixelMap> = new Map<string, image.PixelMap>();
  /** 拖拽中的对象与起始点（手势状态，不需要触发重绘）。 */
  private dragObject: PageObject | null = null;
  private dragPart: string = 'body';
  private dragStart: NormPoint = { nx: 0, ny: 0 };
  /** 是否横屏（由 `onAreaChange` 的宽高比较得出，不依赖 mediaquery）。 */
  @State landscape: boolean = false;
  /** 页面尺寸（vp）：浮层定位用。 */
  @State pageW: number = 0;
  @State pageH: number = 0;
  /** 首次引导是否可见。 */
  @State tipVisible: boolean = false;
  /**
   * 重绘信号（值本身无意义）：变更 pagerState 后 bump 一次，保证本页 build() 重跑。
   * 之所以还要它：`@Observed` 字段变化在个别 ArkUI 版本上不会稳定触发父页面重绘，
   * 而页码/`−` 的可用性必须立刻反映真实页数（真机 P0：插页后页码停在 1/1、删除按钮不可用）。
   */
  @State uiTick: number = 0;
  @State busy: boolean = false;
  /**
   * 「仅手写笔输入」（缺陷 1/2 的开关值，页面侧镜像）。
   *
   * 读取路径：`aboutToAppear → settingsStore.load() → penOnlyInput`；
   * 写入路径：笔迹面板「更多 → 仅手写笔输入」→ `savePenOnlyInput()` →
   * ① 立刻写 `pagerState.setPenOnlyInput()`（画布下一次触摸即生效，不用退出重进）
   * ② `settingsStore.save({ penOnlyInput })` 落盘。
   */
  @State penOnlyInput: boolean = false;
  @State layout: WritingLayout = writingLayout(0, 0, false);
  /** 上一次打印过的「撤销/重做可用性」组合（只在变化时打日志 + 触发重建）。 */
  private lastHistoryKey: string = '';
  private manager: OcrBatchManager | null = null;
  private eraserHintShown: boolean = false;
  private tipLoaded: boolean = false;
  /** 草稿键：编辑已有记录 = recordId，新建 = new-<时间戳>（由 Edit 页路由参数传入）。 */
  private draftKey: string = DRAFT_KEY_DEFAULT;
  /** 防抖定时器 id（-1 = 没有待触发的保存）。 */
  private draftTimer: number = -1;
  /** 已读到但还没落到画布上的草稿（等画布量出尺寸再按归一化重投影）。 */
  private pendingDraft: DraftDoc | null = null;
  /** 是否已经完成过一次草稿恢复（避免每次 onAreaChange 都重放）。 */
  private draftApplied: boolean = false;
  private draftClosed: boolean = false;

  // ------------------------------------------------------------------ 工具条尺寸（按视口比例自适应）

  /**
   * 当前视口 → 一组工具条尺寸（纯函数在 `model/toolbarMetrics`，Node 单测覆盖）。
   *
   * `pageW/pageH` 由 `build()` 的 `onAreaChange` 写入、`landscape` 由宽高比较得出；
   * 这三个 @State 一变，所有读 `metrics()` 的控件就跟着重算（不依赖 mediaquery）。
   */
  private metrics(): ToolbarMetrics {
    return toolbarMetrics(this.pageW, this.pageH, this.landscape);
  }

  private iconSize(): number
  {

    return Math.min(24, this.metrics().iconSize);
  }

  private toolbarFontSize(): number
  {

    return Math.min(16, Math.max(14, this.metrics().fontSize));
  }

  private railTotalWidth(): number
  {

    return this.layout.railWidth;
  }

  private topBarTotalHeight(): number
  {

    return this.layout.topHeight;
  }

  aboutToAppear(): void {
    this.draftKey = this.resolveDraftKey();
    this.loadEraser();
    this.loadTipFlag();
    // 「仅手写笔输入」：从 settingsStore 读一次（笔迹面板里改，退出重进也保持）
    this.loadPenOnlyInput();
    // 画布尺寸变化/落笔/改框都通过 state 的钩子回调本页（父页面拿不到子组件实例）
    this.pagerState.dirtyImpl = () =>
    {
      this.scheduleDraftSave();
    };
    this.pagerState.canvasReadyImpl = () => {
      this.applyPendingDraft();
    };
    this.restoreDraft();
  }

  aboutToDisappear(): void {
    this.clearDraftTimer();
    // 兜底再存一次（正常情况下退出按钮/返回键已经存过了）
    this.draftClosed = this.saveDraftNow(false);
    this.draftSaver.invalidate();
    this.releaseObjectImages();
    if (this.manager !== null) {
      this.manager.cancel();
      this.manager = null;
    }
  }

  onBackPress(): boolean
  {
    if (this.busy)
    {
      this.cancelOperation();
    }
    else if (this.previewText.length > 0)
    {
      this.dismissPreview();
    }
    else if (this.confirmStage !== CONFIRM_NONE || this.panel.length > 0)
    {
      this.closeOverlays();
    }
    else if (this.tipVisible)
    {
      this.markTipShown();
    }
    else
    {
      this.exitWritingBoard();
    }

    return true;
  }

  // ------------------------------------------------------------------ 仅手写笔输入（缺陷 1 / 2）

  /**
   * 读「仅手写笔输入」并铺到画布（进入页面时一次）。
   *
   * 读失败不阻塞手写：日志记一笔、按默认「手指 + 笔都能写」跑（旧数据缺键也是 false）。
   */
  private async loadPenOnlyInput(): Promise<void> {
    try {
      const settings = await settingsStore.load(getContext(this) as common.UIAbilityContext);
      this.penOnlyInput = settings.penOnlyInput === true;
    } catch (error) {
      console.error(`[hw] penOnly load failed, fallback=false: ${describeError(error)}`);
      this.penOnlyInput = false;
    }
    // 画布用的是 pagerState 里的同一份值（@Observed），这里同步过去即立刻生效
    this.pagerState.setPenOnlyInput(this.penOnlyInput);
    console.info(`[hw] penOnly=${this.penOnlyInput ? 1 : 0} source=settings`);
  }

  /**
   * 笔迹面板「更多 → 仅手写笔输入」切换：**先作用于画布、再落盘**。
   *
   * 先作用于画布是刻意的：落盘失败也不该让用户「拨了开关却还能用手指写」。
   * 落盘失败回退界面状态并 toast（与设置页的处理一致）。
   */
  private async savePenOnlyInput(enabled: boolean): Promise<void> {
    const next: boolean = enabled === true;
    this.penOnlyInput = next;
    this.pagerState.setPenOnlyInput(next);
    this.touchUi();
    console.info(`[hw] penOnly=${next ? 1 : 0} source=panel`);
    try {
      await settingsStore.save({ penOnlyInput: next }, getContext(this) as common.UIAbilityContext);
    } catch (error) {
      this.penOnlyInput = !next;
      this.pagerState.setPenOnlyInput(!next);
      this.touchUi();
      promptAction.showToast({ message: `保存「仅手写笔输入」失败：${describeError(error)}`, duration: 4000 });
      console.error(`[hw] penOnly save failed: ${describeError(error)}`);
    }
  }

  // ------------------------------------------------------------------ 撤销 / 重做（缺陷 4）

  /**
   * 撤销/重做可用性变化（`HandwritingPager.onStatsChange` 回调）→ 让工具条重建。
   *
   * 为什么还要重建：`undoSteps / redoAvailable` 是 `@Observed` 字段，但个别 ArkUI 版本
   * 不会因此重跑父页面 `build()`，于是按钮停在旧状态（真机「↶ 点不动 / 变灰了也不弹提示」）。
   * 子组件在 `aboutToAppear` 里也会回调一次（那一刻父页面正在 build），
   * 所以统一延到下一拍再写 `@State`，避免「build 期间改状态」。
   */
  private onHistoryStats(undoSteps: number, redoAvailable: boolean): void {
    const key: string = `${undoSteps > 0 ? 1 : 0}${redoAvailable ? 1 : 0}`;
    if (key === this.lastHistoryKey) {
      return;
    }
    this.lastHistoryKey = key;
    console.info(`[hw] history undo=${undoSteps} redo=${redoAvailable ? 1 : 0}`);
    setTimeout(() => {
      this.touchUi();
    }, 0);
  }

  /**
   * 撤销 / 重做点击。
   *
   * 禁用态（没有可撤销/可重做的笔画）**仍然可点**：点下去 toast 说明原因，
   * 而不是让按钮变成「看着能点、点了没反应」（缺陷 4b）。
   * 点击后 `touchUi()`：撤销/重做会改可用性，工具条必须立刻跟着变。
   */
  private onHistoryTap(kind: string, available: boolean): void {
    if (!available) {
      promptAction.showToast({
        message: kind === 'redo' ? '没有可重做的笔画' : '没有可撤销的笔画',
        duration: 1600
      });
      return;
    }
    if (kind === 'undo') {
      this.pagerState.applyUndo();
    } else {
      this.pagerState.applyRedo();
    }
    this.touchUi();
  }

  // ------------------------------------------------------------------ 草稿（退出暂存 / 再进恢复）

  /**
   * 解析 draftKey：优先路由参数 `draftKey`，其次 `AppStorage['handwriting.draftKey']`，都没有用默认键。
   *
   * Edit 页只加了一个传参（`router.pushUrl({ url, params: { draftKey } })`），
   * 编辑已有记录传 recordId、新建传 `new-<时间戳>`，同一次编辑会话内保持不变。
   */
  private resolveDraftKey(): string {
    try {
      const params: Record<string, string> = router.getParams() as Record<string, string>;
      if (params !== undefined && params !== null) {
        const fromRoute: string = params['draftKey'];
        if (typeof fromRoute === 'string' && fromRoute.length > 0) {
          return sanitizeDraftKey(fromRoute);
        }
      }
    } catch {
      // 取不到路由参数不算错，用下面的兜底
    }
    const fromStorage: string | undefined = AppStorage.get<string>('handwriting.draftKey');
    if (fromStorage !== undefined && fromStorage.length > 0) {
      return sanitizeDraftKey(fromStorage);
    }
    return DRAFT_KEY_DEFAULT;
  }

  /** 把当前分页状态打包成草稿（笔迹点在这里归一化）。 */
  private buildDraftDoc(): DraftDoc | null
  {
    const w: number = this.pagerState.canvasW;
    const h: number = this.pagerState.canvasH;
    const pages: DraftPage[] = [];
    const ids: string[] = this.pagerState.pageIds;

    if (!isUsableCanvas(w, h) || ids.length !== this.pageTotal())
    {
      return null;
    }
    for (let index = 0; index < ids.length; index++)
    {
      const strokes: Stroke[] = this.pagerState.history.strokesAt(index);

      pages.push({
        id: ids[index],
        strokes: toDraftStrokes(strokes, w, h),
        boxes: toDraftBoxes(this.pagerState.regionsAt(index))
      });
    }

    return {
      version: DRAFT_VERSION,
      draftKey: this.draftKey,
      canvas: { w: w, h: h },
      current: this.pageIndex(),
      pages: pages,
      pageObjects: this.hasAnyObject() ? serializePageObjects(this.objectsByPage) : '',
      updatedAt: Date.now()
    };
  }

  private saveDraftNow(notifyFailure: boolean): boolean
  {
    if (this.draftClosed || !this.draftDirty)
    {
      return true;
    }
    try
    {
      const doc: DraftDoc | null = this.buildDraftDoc();

      if (!this.draftSaver.invalidate())
      {
        throw new Error('上次草稿仍在提交，请重试');
      }
      if (doc === null)
      {
        throw new Error('画布未就绪');
      }
      if (!hasContent(doc))
      {
        draftStore.deleteDraftSync(this.draftKey);
      }
      else
      {
        draftStore.saveDraftSync(this.draftKey, JSON.stringify(doc));
      }
      this.draftDirty = false;

      return true;
    }
    catch
    {
      if (notifyFailure)
      {
        promptAction.showToast({ message: DRAFT_TOAST_SAVE_FAILED, duration: 3500 });
      }

      return false;
    }
  }

  /** 安排一次防抖保存（抬笔 2s 后、或页/框变化后触发）。 */
  private async saveDraftInBackground(): Promise<void>
  {
    const revision: number = this.draftRevision;
    const stillOpen = (): boolean =>
    {

      return !this.draftClosed && !this.busy && this.draftDirty;
    };
    const current = (): boolean =>
    {

      return stillOpen() && this.draftRevision === revision;
    };
    let saved: boolean = false;
    let retry: boolean = false;

    if (!current() || this.draftSaving)
    {
      return;
    }
    if (this.pagerState.writingImpl && this.pagerState.writingImpl() &&
      Date.now() - this.firstDirtyAt < 12000)
    {
      this.draftTimer = setTimeout(() =>
      {
        this.draftTimer = -1;
        this.saveDraftInBackground();
      }, 120);

      return;
    }
    this.draftSaving = true;
    inkProbe.save(true);
    this.firstDirtyAt = 0;
    try
    {
      const objects: ObjectsByPage | null = this.hasAnyObject() ? UIUtils.getTarget(this.objectsByPage) : null;

      saved = await this.draftSaver.save(this.draftKey, this.pagerState, objects, current, stillOpen);
      retry = !saved;
      if (saved && current())
      {
        this.draftDirty = false;
      }
    }
    catch
    {
      if (current())
      {
        promptAction.showToast({ message: DRAFT_TOAST_SAVE_FAILED, duration: 3000 });
      }
    }
    finally
    {
      inkProbe.save(false);
      this.draftSaving = false;
      if (this.draftDirty && this.draftTimer === -1 && (retry || this.draftRevision !== revision))
      {
        this.scheduleDraftSave();
      }
    }
  }

  private scheduleDraftSave(): void
  {
    const now: number = Date.now();
    let delay: number;

    if (this.restoring || this.restoreProblem.length > 0 || this.draftClosed || this.busy)
    {
      return;
    }
    this.draftRevision++;
    this.draftDirty = true;
    this.firstDirtyAt = this.firstDirtyAt || now;
    delay = Math.max(0, Math.min(DRAFT_SAVE_DEBOUNCE_MS, this.firstDirtyAt + 10000 - now));
    this.clearDraftTimer();
    this.draftTimer = setTimeout(() =>
    {
      this.draftTimer = -1;
      this.saveDraftInBackground();
    }, delay);
  }

  private clearDraftTimer(): void {
    if (this.draftTimer !== -1) {
      clearTimeout(this.draftTimer);
      this.draftTimer = -1;
    }
  }

  /** 以最近版本为准，发现坏档时保留原文件并阻止空白画布覆盖。 */
  private async restoreDraft(): Promise<void>
  {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    let local: DraftParseResult;
    let source: DraftParseResult;
    let owner: string | undefined;

    try
    {
      await scheduleStore.ensureReady(context);
      await attachmentStore.ensureReady(context);
      if (this.draftClosed)
      {
        return;
      }
      local = parseDraft(draftStore.readDraftSync(this.draftKey), this.draftKey);
      owner = AppStorage.get<string>('handwriting.owner');
      source = owner === this.draftKey ? parseDraft(AppStorage.get<string>('handwriting.sourceDraft'), this.draftKey) :
        parseDraft('', this.draftKey);

      if ((!local.ok && local.reason !== 'empty') || (!source.ok && source.reason !== 'empty' && !local.ok))
      {
        this.restoreProblem = local.reason === 'limit' || source.reason === 'limit' ?
          '手写内容超出 4096 页或 64 MB 限制，原件已保留。' : '手写内容损坏，未覆盖原件。';

        return;
      }
      if (!local.ok && !source.ok)
      {
        this.restoring = false;
        this.pagerState.inputBlocked = false;

        return;
      }
      this.localRestored = local.ok && (!source.ok || local.doc.updatedAt >= source.doc.updatedAt);
      this.pendingDraft = this.localRestored ? local.doc : source.doc;
      this.applyPendingDraft();
    }
    catch
    {
      this.restoreProblem = '无法打开手写内容，原件已保留。请检查本机存储后重试。';
    }
  }

  private applyPendingDraft(): void
  {
    const doc: DraftDoc | null = this.pendingDraft;
    const w: number = this.pagerState.canvasW;
    const h: number = this.pagerState.canvasH;

    if (doc === null || this.draftApplied || !isUsableCanvas(w, h) || this.draftClosed)
    {
      return;
    }
    this.draftApplied = true;
    this.pendingDraft = null;
    try
    {
      const ids: string[] = doc.pages.map((page: DraftPage) => page.id);
      const boxes: RegionBox[][] = doc.pages.map((page: DraftPage) => fromDraftBoxes(page.boxes));
      const objects: string = doc.pageObjects ?? '';
      const parsed: ObjectsByPage = parsePageObjectsDoc(objects).pages;
      const stableIds: Set<string> = new Set<string>(ids);

      if (objects.length > 0 && countObjects(parsed) === 0)
      {
        throw new Error('对象数据无效');
      }
      for (const id of Object.keys(parsed))
      {
        if (!stableIds.has(id))
        {
          throw new Error('对象所属页面缺失');
        }
      }
      if (!this.pagerState.restorePages(ids, boxes))
      {
        throw new Error('页号无效');
      }
      for (let index = 0; index < doc.pages.length; index++)
      {
        const strokes: Stroke[] = fromDraftStrokes(doc.pages[index].strokes, w, h);

        for (const stroke of strokes)
        {
          this.pagerState.history.push(index, stroke);
        }
      }
      this.objectsByPage = parsed;
      this.pagerState.jumpTo(doc.current);
      this.replayCurrentPage();
      this.onPageSwitched();
      this.restoring = false;
      this.pagerState.inputBlocked = false;
      if (this.localRestored)
      {
        promptAction.showToast({ message: DRAFT_TOAST_RESTORED, duration: 1800 });
      }
    }
    catch
    {
      this.restoreProblem = '手写页或插入对象无法完整恢复，原件已保留。';
    }
  }

  private replayCurrentPage(): void
  {
    const replay = this.pagerState.replayAllImpl;

    if (replay !== null)
    {
      replay();
    }
    this.touchUi();
  }

  /** 插图跟随记录保存时才进入共享媒体，此处只查找源文件或已有记录图片。 */
  private imagePath(sha: string): string
  {
    const local: string = attachmentStore.sourcePath(sha);
    const params: Record<string, string> = router.getParams() as Record<string, string>;
    const original: string = params?.['sourceDate'] ?? '';
    let path: string = fs.accessSync(local) ? local : attachmentStore.mediaPath(this.resolveRecordDateKey(), sha);

    if (!fs.accessSync(path) && /^\d{4}-\d{2}-\d{2}$/.test(original))
    {
      path = attachmentStore.mediaPath(original, sha);
    }

    if (!fs.accessSync(path))
    {
      throw new Error('插图文件缺失');
    }

    return path;
  }

  private releaseObjectImages(): void
  {
    this.imageGeneration++;
    this.objectImages.forEach((pixel: image.PixelMap) =>
    {
      this.releasePixelSafely(pixel);
    });
    this.objectImages.clear();
  }

  private async loadCurrentImages(): Promise<void>
  {
    const generation: number = this.imageGeneration;
    const objects: PageObject[] = this.currentObjects();

    for (const object of objects)
    {
      if (generation !== this.imageGeneration)
      {
        return;
      }
      if (object.kind !== 'image' || this.objectImages.has(object.id))
      {
        continue;
      }
      try
      {
        const file: fs.File = fs.openSync(this.imagePath(object.sha256 ?? ''), fs.OpenMode.READ_ONLY);
        let source: image.ImageSource | null = null;

        try
        {
          const active: image.ImageSource = image.createImageSource(file.fd);
          let pixel: image.PixelMap;

          source = active;
          pixel = await active.createPixelMap();

          if (generation !== this.imageGeneration || this.objectImages.has(object.id))
          {
            this.releasePixelSafely(pixel);
          }
          else
          {
            this.objectImages.set(object.id, pixel);
            this.redrawObjects();
          }
        }
        finally
        {
          fs.closeSync(file);
          if (source !== null)
          {
            await source.release();
          }
        }
      }
      catch
      {
        if (generation === this.imageGeneration)
        {
          promptAction.showToast({ message: '有插图无法打开，原有引用已保留。', duration: 2500 });
        }
      }
    }
  }

  /** 记录日期（`YYYY-MM-DD`）：优先路由参数 `date`，否则今天。 */
  private resolveRecordDateKey(): string {
    try {
      const params: Record<string, string> = router.getParams() as Record<string, string>;
      if (params !== undefined && params !== null) {
        const value: string = params['date'];
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
          return value;
        }
      }
    } catch {
      // 读不到路由参数就用今天
    }
    return localDateKey(new Date());
  }

  // ------------------------------------------------------------------ 完成流程：遮罩 + 占位符

  /**
   * 把每页的「插入对象」矩形合并进手动框遮罩（`objectsToMask` 是唯一开关点）。
   *
   * `objectsToMask()` 只返回**需要填白**的矩形：box/image 总是、table 在关闭识别或超 6×6 时
   * —— 因此「表格逐格 OCR」打开后，表格区域会自动从遮罩里消失（下一批接线）。
   */
  private mergeObjectMasks(base: RegionBox[][], pageIds: string[]): RegionBox[][] {
    const merged: RegionBox[][] = [];
    for (let index = 0; index < pageIds.length; index++) {
      const boxes: RegionBox[] = index < base.length ? base[index].slice() : [];
      const objects: PageObject[] = objectsOfPage(this.objectsByPage, pageIds[index]);
      const rects: NormalizedRect[] = objectsToMask(objects);
      for (const rect of rects) {
        boxes.push({ x: rect.x, y: rect.y, w: rect.w, h: rect.h });
      }
      merged.push(boxes);
    }
    return merged;
  }

  /**
   * 拼正文：每页「OCR 文本 + 该页占位符（按 y 升序、同 y 按 x）」。
   *
   * 占位符与正文的相对位置：遮罩已经把对象区域从识别图里挖掉，OCR 文本里没有对应内容，
   * 因此这里把该页的占位符**按 y 顺序追加在该页文本之后**（稳定、可预期，且不会打乱跨页顺序）。
   */
  private composeBodyWithObjects(pageTexts: string[], pageIds: string[], markdowns: Map<string, string>): string {
    const parts: string[] = [];
    for (let index = 0; index < pageIds.length; index++) {
      const text: string = index < pageTexts.length ? pageTexts[index].trim() : '';
      const objects: PageObject[] = sortObjectsByPosition(objectsOfPage(this.objectsByPage, pageIds[index]));
      const lines: string[] = [];
      if (text.length > 0) {
        lines.push(text);
      }
      for (const object of objects) {
        // 表格识别成功 → 用 Markdown 替换占位符；关闭/超时/失败 → 保留占位符
        const markdown: string | undefined = markdowns.get(object.id);
        if (object.kind === 'table' && markdown !== undefined && markdown.length > 0) {
          lines.push(markdown);
        } else {
          lines.push(this.placeholderOf(object, index + 1));
        }
      }
      if (lines.length > 0) {
        parts.push(lines.join('\n'));
      }
    }
    return parts.join('\n\n');
  }

  /** 单个对象的正文占位符（表格关闭识别/超限 → `tablePlaceholder`，否则先按占位符）。 */
  private placeholderOf(object: PageObject, pageNumber: number): string {
    if (object.kind === 'table') {
      const rows: number = object.rows === undefined ? TABLE_DEFAULT_LINES : object.rows;
      const cols: number = object.cols === undefined ? TABLE_DEFAULT_LINES : object.cols;
      return tablePlaceholder(rows, cols, pageNumber);
    }
    return objectPlaceholder(object, pageNumber);
  }

  /**
   * 收集需要逐格识别的表格（`ocrEnabled` 的才收）。
   *
   * 坐标（C 项注释订正）：`rect` 是**画布区域**归一化坐标，对象层与落盘 JPEG **同基准**，
   * `cellRegions()` 用该截图尺寸换算成像素 —— 因此这里**不做任何偏移修正**。
   * 若将来改成整窗截图，换算必须在此（offset = 横屏 `railTotalWidth()` / 竖屏 `topBarTotalHeight()`，
   * 两者都随视口自适应，写死数值会漂），不要改到 OCR 侧。
   */
  private collectTableTasks(pageIds: string[]): TableCellTask[] {
    const tasks: TableCellTask[] = [];
    for (let index = 0; index < pageIds.length; index++) {
      const objects: PageObject[] = objectsOfPage(this.objectsByPage, pageIds[index]);
      for (const object of objects) {
        if (object.kind !== 'table' || !tableOcrEnabled(object)) {
          continue;
        }
        tasks.push({
          id: object.id,
          pageIndex: index,
          rect: { x: object.x, y: object.y, w: object.w, h: object.h },
          rows: object.rows === undefined ? TABLE_DEFAULT_LINES : object.rows,
          cols: object.cols === undefined ? TABLE_DEFAULT_LINES : object.cols
        });
      }
    }
    return tasks;
  }

  /** 表格识别结果 → `Map<对象 id, markdown>`（失败/未识别的不进表）。 */
  private markdownMap(tables: TableOcrResult[]): Map<string, string> {
    const map: Map<string, string> = new Map<string, string>();
    for (const item of tables) {
      if (item.ok && item.markdown.length > 0) {
        map.set(item.id, item.markdown);
      }
    }
    return map;
  }

  private exitWritingBoard(): void
  {
    this.clearDraftTimer();
    if (this.busy || !this.saveDraftNow(true))
    {
      return;
    }
    this.draftClosed = true;
    if (AppStorage.get<string>('handwriting.owner') === this.draftKey)
    {
      AppStorage.setOrCreate<string>('handwriting.autosave', '');
      AppStorage.setOrCreate<string>('handwriting.sourceDraft', '');
      AppStorage.setOrCreate<string>('handwriting.owner', '');
    }
    router.back();
  }

  // ------------------------------------------------------------------ 首次引导（只弹一次）

  private loadEraser(): void
  {
    try
    {
      const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      const prefs: preferences.Preferences = preferences.getPreferencesSync(context, { name: TIP_STORE });
      const index: preferences.ValueType = prefs.getSync(ERASER_KEY, -1);

      if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < ERASER_BASES.length)
      {
        this.eraserHintShown = true;
        this.pagerState.eraserIndex = index;
      }
    }
    catch
    {
      this.pagerState.eraserIndex = DEFAULT_ERASER_INDEX;
    }
  }

  private async pickEraser(index: number): Promise<void>
  {
    if (!this.toolsReady() || this.pagerState.tool !== HW_TOOL_ERASER)
    {

      return;
    }
    this.pagerState.eraserIndex = index;
    this.closeOverlays();
    try
    {
      const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      const prefs: preferences.Preferences = preferences.getPreferencesSync(context, { name: TIP_STORE });

      prefs.putSync(ERASER_KEY, index);
      await prefs.flush();
    }
    catch
    {
      promptAction.showToast({ message: '橡皮大小已切换，仅本次生效' });
    }
  }

  private eraserDiameter(index: number): number
  {

    return paintFor('pen', this.pagerState.penColor, ERASER_BASES[index], true).lineWidth;
  }

  /** 读 `handwriting.tipShown`：读不到/出错都**不弹**（宁可少弹，也不要每次进来都骚扰）。 */
  private async loadTipFlag(): Promise<void> {
    if (this.tipLoaded) {
      return;
    }
    this.tipLoaded = true;
    try {
      const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      const prefs: preferences.Preferences = await preferences.getPreferences(context, { name: TIP_STORE });
      const shown: preferences.ValueType = await prefs.get(TIP_KEY, false);
      if (shown !== true) {
        this.tipVisible = true;
      }
    } catch {
      // 读不到偏好：视为已看过（不弹）
    }
  }

  /** 点「知道了」：写标记并关掉引导（写失败也关，下次最多再弹一次）。 */
  private markTipShown(): void {
    this.tipVisible = false;
    try {
      const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      preferences
        .getPreferences(context, { name: TIP_STORE })
        .then((prefs: preferences.Preferences) => {
          prefs
            .put(TIP_KEY, true)
            .then(() => {
              prefs.flush();
            })
            .catch(() => {});
        })
        .catch(() => {});
    } catch {
      // 忽略：不因为写偏好失败而卡住用户
    }
  }

  // ------------------------------------------------------------------ 工具条动作

  private togglePanel(name: string): void
  {
    const next: string = this.panel === name ? '' : name;

    this.confirmStage = CONFIRM_NONE;
    this.panel = next;
    console.info(`[hw] menu=${name} open=${next.length === 0 ? 0 : 1} panel=${next.length === 0 ? 'none' : next}`);
  }

  /**
   * 插入图片：拍照/相册选图 → 读入 → 以页中心插入（默认 40% 页宽、按原图比例）。
   *
   * 真机接线（`photoAccessHelper`）在 `beginInsertImage()`；选图失败/拒绝权限只 toast，不崩。
   */
  private insertImage(): void {
    this.panel = '';
    console.info('[hw] insert=image open=0');
    promptAction.showToast({ message: '插入图片：请选择图片', duration: 1500 });
    this.requestInsertImage();
  }

  /** 插入表格：把当前行列插入到页中心（默认 3×3、60%×40%）。 */
  private insertTable(): void {
    const rows: number = clampTableLines(this.insertRows);
    const cols: number = clampTableLines(this.insertCols);
    const obj: PageObject = makePageObject(`table-${Date.now().toString()}`, 'table', tableRect(), {
      rows: rows,
      cols: cols
    });
    this.writeObjects(this.objectsOfCurrentPage().concat([obj]));
    this.redrawObjects();
    this.panel = '';
    console.info(`[hw] insert=table rows=${rows} cols=${cols} count=${this.currentObjects().length}`);
    if (canOcrTable(rows, cols)) {
      promptAction.showToast({ message: `已插入表格 ${rows}×${cols}（可识别文字）`, duration: 1500 });
    } else {
      // 超过 6×6 或超 36 格：自动关闭文字识别，只保留原图 + 占位符
      promptAction.showToast({ message: '表格超过 6×6，已关闭文字识别', duration: 3000 });
    }
  }

  /** 当前选中的表格对象（没有选中或选中的不是表格 → undefined）。 */
  private selectedTableObject(): PageObject | undefined {
    if (this.selectedObjectId.length === 0) {
      return undefined;
    }
    const found: PageObject | undefined = findObject(this.currentObjects(), this.selectedObjectId);
    if (found === undefined || found.kind !== 'table') {
      return undefined;
    }
    return found;
  }

  /** 开关文案：开 = `识别文字：开`，关 = `识别文字：关`。 */
  private tableOcrSwitchText(): string {
    return this.tableOcrSwitchOn() ? '开' : '关';
  }

  /** 选中表格当前是否开启识别（没有选中表格时按关闭处理）。 */
  private tableOcrSwitchOn(): boolean {
    const table: PageObject | undefined = this.selectedTableObject();
    return table === undefined ? false : tableOcrEnabled(table);
  }

  /** 切换选中表格的「识别文字」开关（写回 `ocrEnabled` 并重绘：关闭后该表重新整块填白）。 */
  private toggleTableOcr(): void {
    const table: PageObject | undefined = this.selectedTableObject();
    if (table === undefined) {
      return;
    }
    const next: PageObject = {
      id: table.id,
      kind: table.kind,
      x: table.x,
      y: table.y,
      w: table.w,
      h: table.h,
      rows: table.rows,
      cols: table.cols,
      ocrEnabled: !tableOcrEnabled(table)
    };
    this.writeObjects(replaceObject(this.currentObjects(), next));
    this.redrawObjects();
    console.info(`[hw] table ocr toggle id=${table.id} enabled=${next.ocrEnabled === true ? 1 : 0}`);
  }

  /** 表格行列步进（1..10，超出夹回边界）。 */
  private stepTableLines(delta: number, isRows: boolean): void {
    if (isRows) {
      this.insertRows = clampTableLines(this.insertRows + delta);
    } else {
      this.insertCols = clampTableLines(this.insertCols + delta);
    }
  }

  /** 选图入口（真机接线替换：photoAccessHelper.PhotoViewPicker → 读入 → insertImageAt）。 */
  private requestInsertImage(): void {
    this.pickImageFromGallery().catch((error: Error) => {
      // 取消/权限拒绝/解码失败一律不崩：toast + 日志，用户可再试
      console.info(`[hw] insert=image failed reason=${describeError(error)}`);
      promptAction.showToast({ message: `插入图片失败：${describeError(error)}`, duration: 3000 });
    });
  }

  /**
   * 相册选图 → PixelMap → （必要时压缩）→ 存本地源图 → 插入到当前页中心。
   *
   * 流程细节：
   * - `PhotoViewPicker.select()` 返回 uri；用户取消时返回空数组 → 静默返回（不 toast 报错）；
   * - 用 `image.createImageSource(uri)` 直接解码（鸿蒙支持 file uri），拿到 PixelMap 与尺寸；
   * - 体积/边长超限（>5MB 或长边 >2048）→ `scale()` 等比缩到长边 2048，再 `packing(jpeg, q90)`；
   * - 落盘走 `attachmentStore.saveImageJpeg()`（按 sha256 去重，条目名 `image-<sha8>.jpg`）；
   * - 插到页中心后**必须重绘**（真机踩过：只改状态不重绘 → 画布全白）。
   */
  private async pickImageFromGallery(): Promise<void> {
    const options: photoAccessHelper.PhotoSelectOptions = new photoAccessHelper.PhotoSelectOptions();
    options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
    options.maxSelectNumber = 1;
    const picker: photoAccessHelper.PhotoViewPicker = new photoAccessHelper.PhotoViewPicker();
    const result: photoAccessHelper.PhotoSelectResult = await picker.select(options);
    const uris: string[] = result.photoUris === undefined ? [] : result.photoUris;
    if (uris.length === 0) {
      console.info('[hw] insert=image cancelled');
      return;
    }
    const uri: string = uris[0];
    console.info(`[hw] pick uri=${uri.slice(0, 40)} count=${uris.length}`);
    await this.insertImageFromUri(uri);
  }

  /**
   * 从 picker 返回的 **media URI** 插图（P0 修复点）。
   *
   * 为什么不能 `image.createImageSource(uri)`：picker 给的是 `file://media/Photo/…` 这类
   * **媒体 URI**，不是普通文件路径，鸿蒙上按 uri 解码不可靠（用户实测选完图后失败）。
   * 正确做法：`fs.openSync(uri)` 拿 **fd** → `createImageSource(fd)` 解码；
   * 需要原始字节时也从**同一个 fd** 读，避免"解码走 uri、读字节走路径"两套语义混用。
   *
   * 失败回滚：已落盘的源图/临时文件清掉；插图不再写任何仓库内 zip
   * （`archiveImages` 已删除，见 mod-app-no-devices-media-write），因此不会留下半成品。
   */
  private async insertImageFromUri(uri: string): Promise<void> {
    let file: fs.File | null = null;
    let pixel: image.PixelMap | null = null;
    // 位图是否已交给 objectImages（成功插入后由画布持有，不能再释放）
    let taken: boolean = false;
    try {
      // ① 打开 fd（media URI 必须走这一步）
      try {
        file = fs.openSync(uri, fs.OpenMode.READ_ONLY);
      } catch (error) {
        console.info(`[hw] insert image failed at open: ${describeError(error)}`);
        promptAction.showToast({ message: '插入图片失败（无法读取文件）', duration: 3000 });
        return;
      }
      console.info(`[hw] open ok fd=${file.fd}`);
      // ② 解码（fd，不是 uri）
      try {
        const source: image.ImageSource = image.createImageSource(file.fd);
        const info: image.ImageInfo = await source.getImageInfo();
        pixel = await source.createPixelMap();
        source.release().catch(() => {
          // 释放失败忽略
        });
        console.info(`[hw] decode ok w=${info.size.width} h=${info.size.height}`);
      } catch (error) {
        console.info(`[hw] insert image failed at decode: ${describeError(error)}`);
        promptAction.showToast({ message: '插入图片失败（解码）', duration: 3000 });
        return;
      }
      const info: image.ImageInfo = await pixel.getImageInfo();
      const width: number = Math.max(1, info.size.width);
      const height: number = Math.max(1, info.size.height);
      // ③ 按边长压（>2048 等比缩）
      const longest: number = Math.max(width, height);
      if (longest > IMAGE_MAX_SIDE) {
        const ratio: number = IMAGE_MAX_SIDE / longest;
        await pixel.scale(ratio, ratio);
        console.info(
          `[hw] insert=image scaled ${width}x${height} -> ${Math.round(width * ratio)}x${Math.round(height * ratio)}`
        );
      }
      // ④ 编 JPEG（q90，超 5MB 再 q60）
      let bytes: ArrayBuffer;
      try {
        bytes = await this.packJpeg(pixel, IMAGE_JPEG_QUALITY);
        if (bytes.byteLength > IMAGE_MAX_BYTES) {
          bytes = await this.packJpeg(pixel, IMAGE_JPEG_LOW_QUALITY);
        }
      } catch (error) {
        console.info(`[hw] insert image failed at encode: ${describeError(error)}`);
        promptAction.showToast({ message: '插入图片失败（压缩）', duration: 3000 });
        return;
      }
      // ⑤ 落本地源图 + 算条目名（纯函数决定扩展名/矩形）
      let saved: SavedImage;
      try {
        const plan: SelectionImagePlan = imageObjectFromSelection(uri, width, height, '');
        saved = attachmentStore.saveImageJpeg(bytes, plan.ext);
        console.info(`[hw] save ok name=${saved.entry} bytes=${bytes.byteLength}`);
      } catch (error) {
        console.info(`[hw] insert image failed at save: ${describeError(error)}`);
        promptAction.showToast({ message: '插入图片失败（保存附件）', duration: 3000 });
        return;
      }
      // ⑥ 插进当前页（画布上出现 + 可拖动缩放）
      this.objectImages.set('image-' + saved.sha256.slice(0, 8), pixel);
      taken = true;
      this.insertImageAt(saved.sha256, saved.entry, width, height);
      console.info(`[hw] insert ok id=image-${saved.sha256.slice(0, 8)}`);
    } finally {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch {
          // 关闭失败忽略
        }
      }
      // 位图已交给 objectImages（成功时），失败时释放，避免泄漏
      if (pixel !== null && !taken) {
        this.releasePixelSafely(pixel);
      }
    }
  }

  /** 编 JPEG（独立方法便于两档质量复用与释放）。 */
  private async packJpeg(pixel: image.PixelMap, quality: number): Promise<ArrayBuffer> {
    const packer: image.ImagePacker = image.createImagePacker();
    try {
      return await packer.packing(pixel, { format: 'image/jpeg', quality: quality });
    } finally {
      packer.release().catch(() => {
        // 释放失败忽略
      });
    }
  }

  /** 释放 PixelMap（吞掉异常）。 */
  private releasePixelSafely(pixel: image.PixelMap): void {
    try {
      pixel.release().catch(() => {
        // 释放失败忽略
      });
    } catch {
      // 同步抛错忽略
    }
  }

  /** 把已读入的图片按「页中心 + 40% 页宽」插入（选图回调里调它）。 */
  private insertImageAt(sha256: string, name: string, imageW: number, imageH: number): void {
    const rect: NormalizedRect = imageRectFor(imageW, imageH);
    const obj: PageObject = makePageObject('image-' + sha256.slice(0, 8), 'image', rect, {
      sha256: sha256,
      name: name
    });
    this.writeObjects(this.objectsOfCurrentPage().concat([obj]));
    this.redrawObjects();
    const ext: string = name.indexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : 'jpg';
    console.info('[hw] insert=image entry=' + imageEntryName(sha256, ext) + ' w=' + String(imageW) + ' h=' + String(imageH) + ' count=' + String(this.currentObjects().length));
  }

  private closeOverlays(): void {
    if (this.panel.length > 0) {
      console.info('[hw] menu=none open=0');
    }
    this.panel = '';
    this.confirmStage = CONFIRM_NONE;
  }

  private pickBrush(kind: BrushKind): void {
    this.pagerState.setBrush(kind);
    // 点选项**不关面板**（用户要连续调：笔形→粗细→颜色）；点面板外由 scrim 关闭
    console.info(
      `[hw] ink brush=${kind} label=${brushSpec(kind).label} width=${this.pagerState.penWidth}` +
        ` color=${this.pagerState.penColor} panel=open`
    );
  }

  private pickWidth(width: number): void {
    this.pagerState.setPenWidth(width);
    console.info(
      `[hw] ink brush=${this.pagerState.brush} width=${width} color=${this.pagerState.penColor} panel=open`
    );
  }

  private pickColor(color: string): void {
    this.pagerState.setPenColor(color);
    console.info(
      `[hw] ink brush=${this.pagerState.brush} width=${this.pagerState.penWidth} color=${color} panel=open`
    );
  }

  /** 工具互斥，点笔迹可从橡皮或框选切回画笔。 */
  private toggleTool(tool: string): void {
    this.panel = '';
    this.confirmStage = CONFIRM_NONE;
    const next: string = this.pagerState.tool === tool ? HW_TOOL_BRUSH : tool;
    this.pagerState.setTool(next);
    console.info(`[hw] tool=${next}`);
  }

  // ------------------------------------------------------------------ 页序动作

  /** 总页数（直接读唯一真相源）。 */
  private pageTotal(): number {
    return this.pagerState.pages;
  }

  /** 当前页下标 0 起（直接读唯一真相源）。 */
  private pageIndex(): number {
    return this.pagerState.current;
  }

  /**
   * 强制重绘信号：只用来让本页重新走一遍 `build()`，**不承载任何状态值**
   * （页数/当前页/撤销可用性都直接读 `pagerState`，那里才是唯一真相源）。
   */
  private touchUi(): void {
    this.uiTick = this.uiTick + 1;
  }

  /** 打印当前页状态（真机取证用：页码文本必须与这里一致）。 */
  private logPageState(action: string): void {
    console.info(
      `[hw] pages ${action} total=${this.pageTotal()} current=${this.pageIndex() + 1}` +
        ` canDelete=${this.pageTotal() > 1} canInsert=${this.pageTotal() < MAX_HANDWRITING_PAGES}`
    );
  }

  private goPrevPage(): void {
    if (this.pagerState.prev()) {
      this.onPageSwitched();
      this.touchUi();
      this.scheduleDraftSave();
    }
  }

  private goNextPage(): void {
    if (this.pagerState.next()) {
      this.onPageSwitched();
      this.touchUi();
      this.scheduleDraftSave();
    }
  }

  /** `+`：在当前页之后插入空白页（自动跳到新页）。 */
  private insertPage(): void {
    if (this.pagerState.insertPageAfterCurrent()) {
      console.info(`[hw] page insert after, now=${this.pagerState.current + 1}/${this.pagerState.pages}`);
      this.logPageState('insert');
      this.onPageSwitched();
      this.touchUi();
      this.scheduleDraftSave();
    }
  }

  /** 「更多」中删除当前页，保留两步确认。 */
  private startDeletePage(): void {
    if (this.pageTotal() <= 1) {
      return;
    }
    this.closeOverlays();
    this.confirmStage = CONFIRM_FIRST;
    console.info(`[hw] delete confirm stage=1 page=${this.pageIndex() + 1}/${this.pageTotal()}`);
  }

  private confirmDelete(): void {
    if (this.confirmStage === CONFIRM_FIRST) {
      this.confirmStage = CONFIRM_SECOND;
      console.info('[hw] delete confirm stage=2');
      return;
    }
    if (this.confirmStage === CONFIRM_SECOND) {
      this.confirmStage = CONFIRM_NONE;
      const pageNo: number = this.pagerState.current + 1;
      // 删页前先记下该页 id：删掉后它的对象要一起删（不让对象留在孤儿页上）
      const removedPageId: string = this.currentPageId();
      if (this.pagerState.removePage(this.pagerState.current)) {
        if (removedPageId.length > 0) {
          this.objectsByPage = removePageObjects(this.objectsByPage, removedPageId);
        }
        this.selectedObjectId = '';
        console.info(`[hw] page deleted ${pageNo}, pages=${this.pagerState.pages}`);
        this.logPageState('delete');
        this.onPageSwitched();
        this.touchUi();
        this.scheduleDraftSave();
      }
    }
  }

  /** 等目标页的画布完成挂载和笔迹回放，再截取这一页。 */
  private async preparePage(pageIndex: number): Promise<void>
  {
    const id: string = this.pagerState.pageIds[pageIndex];
    const manager: OcrBatchManager | null = this.manager;
    const deadline: number = Date.now() + 15000;

    if (manager === null || manager.isCancelled())
    {
      throw new Error('已取消');
    }
    if (this.pagerState.current !== pageIndex)
    {
      this.pagerState.jumpTo(pageIndex);
    }
    while (this.pagerState.readyPageId !== id && Date.now() < deadline && !manager.isCancelled())
    {
      await new Promise<void>((resolve) =>
      {
        setTimeout(resolve, 20);
      });
    }
    await new Promise<void>((resolve) =>
    {
      setTimeout(resolve, 80);
    });
    if (manager.isCancelled() || this.currentPageId() !== id || this.pagerState.readyPageId !== id)
    {
      throw new Error('页面尚未就绪');
    }
  }

  private packRefs(items: Attachment[], ids: string[]): Attachment[]
  {
    const date: string = this.resolveRecordDateKey();
    const images: ImageObjectRef[] = imageObjectRefs(this.objectsByPage, ids);
    const pages: PageShotRef[] = [];
    const pictures: PageShotRef[] = [];

    if (items.length !== ids.length)
    {
      throw new Error('手写页保存不完整');
    }
    for (let page = 0; page < ids.length; page++)
    {
      const item: Attachment = items[page];

      if (item.pageIndex !== page)
      {
        throw new Error('手写页顺序无效');
      }
      pages.push({ sha256: item.sha256, pageIndex: page });
    }
    for (const item of images)
    {
      this.imagePath(item.sha256);
      pictures.push({ sha256: item.sha256, pageIndex: item.pageIndex });
    }

    return buildArchivedAttachmentRefs(pages, date).concat(buildImageAttachmentRefs(pictures, date));
  }

  private handoff(body: string, raw: string): void
  {
    if (this.stagedDraft.length === 0 || this.stagedRefs.length === 0 || this.draftClosed)
    {
      return;
    }
    try
    {
      if (AppStorage.get<string>('handwriting.owner') !== this.draftKey)
      {
        promptAction.showToast({ message: '编辑对象已更换，笔迹已保留在本机草稿。' });

        return;
      }
      AppStorage.setOrCreate<string>('handwriting.savedDraft', this.stagedDraft);
      AppStorage.setOrCreate<string>('handwriting.attachments', JSON.stringify(this.stagedRefs));
      AppStorage.setOrCreate<string>('handwriting.pageObjects', this.stagedObjects);
      AppStorage.setOrCreate<string>('handwriting.result', body);
      AppStorage.setOrCreate<string>('handwriting.ocrText', raw);
      AppStorage.setOrCreate<string>('handwriting.autosave', '1');
      this.draftClosed = true;
      router.back();
    }
    catch
    {
      this.draftClosed = false;
      AppStorage.setOrCreate<string>('handwriting.autosave', '');
      AppStorage.setOrCreate<string>('handwriting.savedDraft', '');
      promptAction.showToast({ message: '返回编辑页失败，已保留本机草稿，请重试。', duration: 3000 });
    }
  }

  private dismissPreview(): void
  {
    this.previewText = '';
    this.previewRaw = '';
    this.stagedRefs = [];
    this.stagedDraft = '';
    this.stagedObjects = '';
    this.pagerState.inputBlocked = false;
  }

  private cancelOperation(): void
  {
    if (this.manager !== null)
    {
      this.manager.cancel();
      this.ocrProgress = '正在取消…';
    }
  }

  private async finish(recognize: boolean = false): Promise<void>
  {
    const ids: string[] = this.pagerState.pageIds.slice();
    const current: number = this.pageIndex();
    let doc: DraftDoc | null = null;
    let manager: OcrBatchManager | null = null;
    let saved: boolean = false;
    let result: OcrBatchResult;
    let markdowns: Map<string, string>;

    if (this.busy || this.restoring || this.draftClosed || this.previewText.length > 0)
    {
      return;
    }
    this.closeOverlays();
    this.clearDraftTimer();
    this.pagerState.inputBlocked = true;
    this.busy = true;
    this.ocrProgress = '正在暂存手写…';
    try
    {
      doc = this.buildDraftDoc();
      if (doc === null || !hasContent(doc))
      {
        promptAction.showToast({ message: '请先书写或插入内容。', duration: 1800 });

        return;
      }
      this.stagedObjects = doc.pageObjects ?? '';
      this.stagedDraft = JSON.stringify(doc);
      if (this.draftSaver?.invalidate() === false)
      {
        throw new Error('上次草稿仍在提交，请重试');
      }
      draftStore.saveDraftSync(this.draftKey, this.stagedDraft);
      this.draftDirty = false;
      saved = true;
      manager = new OcrBatchManager({
        snapshotIds: this.pagerState.snapshotIds(HANDWRITING_PAGE_ID_PREFIX),
        pageRegions: recognize ? this.mergeObjectMasks(this.pagerState.regionsList(), ids) : [],
        store: attachmentStore,
        preparePage: (index: number): Promise<void> =>
        {
          this.ocrProgress = (recognize ? '正在识别 ' : '正在保存 ') + (index + 1) + ' / ' + ids.length + ' 页';

          return this.preparePage(index);
        },
        maskPage: (index: number, boxes: RegionBox[]) => this.pagerState.maskPage(index, boxes),
        tableTasks: recognize ? this.collectTableTasks(ids) : [],
        onProgress: (message: string, _ratio: number) =>
        {
          this.ocrProgress = message;
        }
      });
      this.manager = manager;
      if (!recognize)
      {
        const pages: Attachment[] = await manager.captureOriginals();

        if (!manager.isCancelled() && !this.draftClosed)
        {
          this.stagedRefs = this.packRefs(pages, ids);
          this.handoff('', '');
        }

        return;
      }
      result = await manager.run();
      markdowns = this.markdownMap(result.tables);

      if (result.cancelled || manager.isCancelled() || this.draftClosed)
      {
        return;
      }
      if (result.tables.some((table: TableOcrResult) => !table.ok || table.failedCells > 0))
      {
        throw new Error('表格识别不完整');
      }
      if (result.rawText.trim().length === 0 && markdowns.size === 0)
      {
        promptAction.showToast({ message: '未识别到文字，可直接保存手写。', duration: 2500 });

        return;
      }
      this.stagedRefs = this.packRefs(result.attachments, ids);
      this.previewRaw = result.rawText;
      this.previewText = this.composeBodyWithObjects(result.pageTexts, ids, markdowns);
    }
    catch
    {
      const message: string = recognize ? '识别未完成，可重试或直接保存手写。' :
        '手写页或插图保存不完整，已保留本机草稿，请检查存储后重试。';

      if (manager === null || !manager.isCancelled())
      {
        promptAction.showToast({ message: saved ? message : DRAFT_TOAST_SAVE_FAILED, duration: 3500 });
      }
    }
    finally
    {
      this.busy = false;
      this.manager = null;
      if (!this.draftClosed)
      {
        this.pagerState.jumpTo(current);
        this.replayCurrentPage();
        if (this.previewText.length === 0)
        {
          this.dismissPreview();
        }
      }
    }
  }

  // ------------------------------------------------------------------ 图标（自绘几何，不依赖 sys.symbol 名字）

  /** 笔迹按钮向读屏提供当前笔刷、粗细与颜色。 */
  private inkSummary(): string {
    return `${this.currentBrushLabel()} · ${this.pagerState.penWidth} · ${this.currentColorLabel()}`;
  }

  /** 为读屏输出当前颜色名。 */
  private currentColorLabel(): string {
    const index: number = PEN_COLORS.indexOf(this.pagerState.penColor);
    return index >= 0 && index < COLOR_LABELS.length ? COLOR_LABELS[index] : '色';
  }

  /** 当前笔刷中文名（笔形按钮的动态文案：钢笔 / 圆珠笔 / 铅笔 / 马克笔 / 荧光笔）。 */
  private currentBrushLabel(): string {
    return brushSpec(this.pagerState.brush).label;
  }

  /** 工具栏与读屏共享同一套标签，选择框启用后仍显示在常用工具区。 */
  private cellLabel(id: string): string
  {
    switch (id)
    {
      case CELL_EXIT:

        return '返回';
      case CELL_INK:

        return '笔迹';
      case CELL_ERASER:

        return '橡皮';
      case CELL_SELECT:

        return '手动框';
      case CELL_UNDO:

        return '撤销';
      case CELL_REDO:

        return '重做';
      default:

        return this.pagerState.tool === HW_TOOL_SELECT ? '框选' : '更多';
    }
  }

  private toolSymbol(id: string): Resource
  {
    switch (id)
    {
      case CELL_EXIT:

        return $r('sys.symbol.arrow_left');
      case CELL_INK:

        return $r('sys.symbol.pen_tip');
      case CELL_ERASER:

        return $r('sys.symbol.eraser_line');
      case CELL_UNDO:

        return $r('sys.symbol.undo');
      case CELL_REDO:

        return $r('sys.symbol.redo');
      default:

        return $r('sys.symbol.more');
    }
  }

  private cellSelected(id: string): boolean
  {
    if (id === CELL_INK)
    {

      return this.pagerState.tool === HW_TOOL_BRUSH;
    }
    if (id === CELL_ERASER)
    {

      return this.pagerState.tool === HW_TOOL_ERASER;
    }

    return id === CELL_INSERT && (this.panel === PANEL_INSERT || this.pagerState.tool === HW_TOOL_SELECT);
  }

  private historyAvailable(id: string): boolean
  {

    return id === CELL_UNDO ? this.pagerState.undoSteps > 0 : this.pagerState.redoAvailable;
  }

  private cellTextColor(id: string): ResourceColor
  {
    if ((id === CELL_UNDO || id === CELL_REDO) && !this.historyAvailable(id))
    {

      return $r('app.color.text_secondary');
    }

    return this.cellSelected(id) ? $r('app.color.brand') : $r('app.color.text_primary');
  }

  private toolName(id: string): string
  {
    const selected: string = this.cellSelected(id) ? '，已选中' : '';

    if (id === CELL_INK)
    {

      return '笔迹，' + this.inkSummary() + selected + (this.penOnlyInput ? '，仅手写笔输入' : '');
    }
    if (id === CELL_ERASER)
    {

      return '橡皮，' + ERASER_LABELS[this.pagerState.eraserIndex] + selected + '，选中后再点调大小';
    }
    if (id === CELL_INSERT)
    {

      return '更多，识别文字、插入、手动框、仅手写笔输入、删除页' +
        (this.pagerState.tool === HW_TOOL_SELECT ? '，正在框选' : '');
    }
    if (id === CELL_UNDO || id === CELL_REDO)
    {

      return this.cellLabel(id) + (this.historyAvailable(id) ? '上一步' : '，暂无可用步骤');
    }

    return this.cellLabel(id) + selected;
  }

  private toolsReady(): boolean
  {

    return !this.restoring && !this.busy && !this.draftClosed && !this.previewText &&
      !this.tipVisible && this.confirmStage === CONFIRM_NONE;
  }

  /** 从橡皮或框选切回笔迹只需轻点一次，再点已选中的笔迹才展开设置。 */
  private onCellTap(id: string): void
  {
    if (!this.toolsReady())
    {

      return;
    }
    switch (id)
    {
      case CELL_EXIT:
        this.exitWritingBoard();
        break;
      case CELL_INK:
        if (this.pagerState.tool !== HW_TOOL_BRUSH)
        {
          this.toggleTool(HW_TOOL_BRUSH);
        }
        else
        {
          this.togglePanel(PANEL_INK);
        }
        break;
      case CELL_ERASER:
        if (this.pagerState.tool === HW_TOOL_ERASER)
        {
          this.togglePanel(PANEL_ERASER);
        }
        else
        {
          this.toggleTool(HW_TOOL_ERASER);
          if (this.eraserHintShown === false)
          {
            this.eraserHintShown = true;
            promptAction.showToast({ message: '再点橡皮可调大小' });
          }
        }
        break;
      case CELL_SELECT:
        this.toggleTool(HW_TOOL_SELECT);
        break;
      case CELL_INSERT:
        this.togglePanel(PANEL_INSERT);
        break;
      case CELL_UNDO:
        this.onHistoryTap('undo', this.pagerState.undoSteps > 0);
        break;
      case CELL_REDO:
        this.onHistoryTap('redo', this.pagerState.redoAvailable);
        break;
      case CELL_FINISH:
        this.finish();
        break;
    }
  }

  @Builder
  toolIcon(id: string)
  {
    Stack({ alignContent: Alignment.BottomEnd })
    {
      SymbolGlyph(this.toolSymbol(id))
        .fontSize(this.layout.labelled ? this.iconSize() : TYPE.section)
        .fontColor([this.cellTextColor(id)])
      if (id === CELL_INK)
      {
        Text('')
          .width(10)
          .height(10)
          .borderRadius(5)
          .backgroundColor(this.pagerState.penColor)
          .border({ width: 1, color: $r('app.color.surface') })
          .translate({ x: 3, y: 2 })
      }
      else if (id === CELL_ERASER && this.pagerState.tool === HW_TOOL_ERASER)
      {
        Text(ERASER_LABELS[this.pagerState.eraserIndex])
          .fontSize(FONT.caption)
          .fontWeight(FontWeight.Bold)
          .maxFontScale(1)
          .textAlign(TextAlign.Center)
          .width(16)
          .height(16)
          .borderRadius(8)
          .backgroundColor($r('app.color.brand_solid'))
          .fontColor($r('app.color.text_inverse'))
          .translate({ x: 5, y: 2 })
      }
    }
  }

  @Builder
  toolLabel(id: string)
  {
    Text(this.cellLabel(id))
      .fontSize(this.layout.rail || !this.layout.labelled ? FONT.caption : this.toolbarFontSize())
      .fontWeight(this.cellSelected(id) ? FontWeight.Bold : FontWeight.Medium)
      .fontColor(this.cellTextColor(id))
      .maxFontScale(this.layout.labelled ? 1.2 : 1.1)
      .maxLines(1)
  }

  @Builder
  buttonCell(id: string)
  {
    Row({ space: SPACING.xs })
    {
      if ((this.layout.rail || !this.layout.labelled) && id !== CELL_EXIT)
      {
        Column({ space: this.layout.rail ? 3 : 1 })
        {
          this.toolIcon(id)
          this.toolLabel(id)
        }
      }
      else
      {
        this.toolIcon(id)
        if (id !== CELL_EXIT || this.layout.backWidth > this.layout.item)
        {
          this.toolLabel(id)
        }
      }
    }
    .width(id === CELL_EXIT ? this.layout.backWidth : this.layout.toolWidth)
    .height(this.layout.rail && id !== CELL_EXIT ? 62 : this.layout.item)
    .justifyContent(FlexAlign.Center)
    .borderRadius(CORNER.control)
    .backgroundColor(this.rowBackground(this.cellSelected(id)))
    .border({ width: this.cellSelected(id) ? 1 : 0, color: $r('app.color.brand') })
    .accessibilityGroup(true)
    .accessibilityText(this.toolName(id))
    .focusable(true)
    .flexShrink(0)
    .onClick(() =>
    {
      this.onCellTap(id);
    })
  }

  @Builder
  finishButton()
  {
    Button(this.busy ? '处理中' : '保存手写')
      .width(this.layout.finishWidth)
      .height(this.layout.item)
      .padding({ left: SPACING.xs, right: SPACING.xs })
      .borderRadius(CORNER.control)
      .fontSize(this.toolbarFontSize())
      .fontWeight(FontWeight.Medium)
      .maxFontScale(1.22)
      .backgroundColor($r('app.color.brand_solid'))
      .fontColor(Color.White)
      .accessibilityText(this.busy ? '正在处理手写页' : '保存全部手写原图并返回日程')
      .enabled(this.toolsReady())
      .flexShrink(0)
      .onClick(() =>
      {
        this.onCellTap(CELL_FINISH);
      })
  }

  @Builder
  addPageButton()
  {
    Row({ space: SPACING.xs })
    {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(TYPE.section)
        .fontColor([this.pageTotal() < MAX_HANDWRITING_PAGES ?
          $r('app.color.brand') : $r('app.color.text_secondary')])
      if (this.layout.addWidth > this.layout.item)
      {
        Text('加页')
          .fontSize(this.toolbarFontSize())
          .maxFontScale(1.22)
          .maxLines(1)
          .fontColor($r('app.color.brand'))
      }
    }
    .width(this.layout.addWidth)
    .height(this.layout.item)
    .justifyContent(FlexAlign.Center)
    .borderRadius(CORNER.control)
    .backgroundColor($r('app.color.section_fill'))
    .accessibilityGroup(true)
    .accessibilityText('在当前页后加页')
    .focusable(true)
    .enabled(this.pageTotal() < MAX_HANDWRITING_PAGES)
    .onClick(() =>
    {
      this.insertPage();
    })
  }

  @Builder
  pageArrow(previous: boolean)
  {
    Row()
    {
      SymbolGlyph(previous ? $r('sys.symbol.chevron_left') : $r('sys.symbol.chevron_right'))
        .fontSize(TYPE.section)
        .fontColor([(previous ? this.canPrevPage() : this.canNextPage()) ?
          $r('app.color.text_primary') : $r('app.color.text_secondary')])
    }
    .width(this.layout.item)
    .height(this.layout.item)
    .justifyContent(FlexAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(previous ? '上一页' : '下一页')
    .focusable(true)
    .enabled(previous ? this.canPrevPage() : this.canNextPage())
    .onClick(() =>
    {
      if (previous)
      {
        this.goPrevPage();
      }
      else
      {
        this.goNextPage();
      }
    })
  }

  @Builder
  pageStepper()
  {
    Row({ space: this.layout.gap })
    {
      Row()
      {
        this.pageArrow(true)
        Text((this.pageIndex() + 1).toString() + ' / ' + this.pageTotal().toString())
          .width(this.layout.labelWidth)
          .maxFontSize(this.toolbarFontSize())
          .minFontSize(11)
          .maxLines(1)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .textAlign(TextAlign.Center)
          .accessibilityText('第' + (this.pageIndex() + 1) + '页，共' + this.pageTotal() + '页')
        this.pageArrow(false)
      }
      .height(this.layout.item)
      .borderRadius(CORNER.control)
      .backgroundColor($r('app.color.field_fill'))
      if (!this.layout.addOnTools)
      {
        this.addPageButton()
      }
    }
    .flexShrink(0)
  }

  private canPrevPage(): boolean
  {

    return this.pageIndex() > 0;
  }

  private canNextPage(): boolean
  {

    return this.pageIndex() < this.pageTotal() - 1;
  }

  @Builder
  toolItems()
  {
    this.buttonCell(CELL_INK)
    this.buttonCell(CELL_ERASER)
    this.buttonCell(CELL_UNDO)
    this.buttonCell(CELL_REDO)
    this.buttonCell(CELL_INSERT)
  }

  @Builder
  horizontalTools()
  {
    Row({ space: this.layout.toolsGap })
    {
      this.toolItems()
      if (this.layout.addOnTools)
      {
        this.addPageButton()
      }
    }
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .flexShrink(0)
  }

  @Builder
  topBar()
  {
    Column()
    {
      Row()
      {
        this.buttonCell(CELL_EXIT)
        if (this.penOnlyInput && this.pageW >= 640)
        {
          Text('仅手写笔')
            .fontSize(FONT.caption)
            .maxFontScale(1.2)
            .maxLines(1)
            .fontColor($r('app.color.brand'))
            .backgroundColor($r('app.color.section_fill'))
            .padding(SPACING.xs)
            .borderRadius(RADIUS.sm)
        }
        Blank()
        if (this.layout.inline)
        {
          this.horizontalTools()
          Blank()
        }
        if (!this.layout.separatePages)
        {
          this.pageStepper()
          Blank()
        }
        this.finishButton()
      }
      .height(this.layout.header)
      .width('100%')
      .padding({ left: this.layout.gutter, right: this.layout.gutter })
      .alignItems(VerticalAlign.Center)
      if (this.layout.separatePages)
      {
        Row()
        {
          this.pageStepper()
        }
        .height(this.layout.item + 6)
        .width('100%')
        .justifyContent(FlexAlign.Center)
      }
      if (!this.layout.rail && !this.layout.inline)
      {
        Row()
        {
          this.horizontalTools()
        }
        .height(this.layout.item + 6)
        .width('100%')
        .backgroundColor($r('app.color.control_fill_alt'))
        .justifyContent(FlexAlign.Center)
      }
      Divider().strokeWidth(DIVIDER).color($r('app.color.divider'))
    }
    .width('100%')
    .height(this.topBarTotalHeight())
    .backgroundColor($r('app.color.surface_raised'))
  }

  @Builder
  railBar()
  {
    Row()
    {
      Column({ space: this.layout.toolsGap })
      {
        this.toolItems()
      }
      .width(this.layout.railWidth - DIVIDER)
      .height('100%')
      .padding({ top: this.layout.header })
      .justifyContent(FlexAlign.Center)
      .backgroundColor($r('app.color.surface'))
      .alignItems(HorizontalAlign.Center)
      Divider().vertical(true).strokeWidth(DIVIDER).color($r('app.color.divider'))
    }
    .width(this.layout.railWidth)
    .height('100%')
  }

  // ------------------------------------------------------------------ 按页对象（B2 批 1）

  /** 当前页的稳定 id（`PageBook` 的 `p1/p2…`）；取不到返回空串。 */
  private currentPageId(): string {
    const ids: string[] = this.pagerState.pageIds;
    const index: number = this.pagerState.current;
    if (index < 0 || index >= ids.length) {
      return '';
    }
    return ids[index];
  }

  /** 当前页对象（只读副本；空页返回空数组）。 */
  private currentObjects(): PageObject[] {
    return objectsOfPage(this.objectsByPage, this.currentPageId());
  }

  /** 当前页对象（同 `currentObjects()`，命名区分「按页取」的语义）。 */
  private objectsOfCurrentPage(): PageObject[] {
    return this.currentObjects();
  }

  /** 写回当前页对象（按页 id 存；空页自动删键）。 */
  private writeObjects(objects: PageObject[]): void {
    const pageId: string = this.currentPageId();
    if (pageId.length === 0) {
      return;
    }
    this.objectsByPage = setObjectsOfPage(this.objectsByPage, pageId, objects);
    this.scheduleDraftSave();
  }

  /** 是否有任何页存在对象（finish 决定要不要写 pageObjects 字段）。 */
  private hasAnyObject(): boolean {
    return countObjects(this.objectsByPage) > 0;
  }

  /** 页面切换后：取消选中并重绘（对象随页切换，不会串页）。 */
  private onPageSwitched(): void
  {
    this.selectedObjectId = '';
    this.releaseObjectImages();
    this.redrawObjects();
    this.loadCurrentImages();
  }

  /** 与纸面外层共用同一内边距，对象触摸和缩放均以纯画布为坐标原点。 */
  private objectLeft(): number
  {

    return this.railTotalWidth() + this.layout.paperInset;
  }

  private objectTop(): number
  {

    return this.topBarTotalHeight() + this.layout.paperInset;
  }

  private objectWidth(): number
  {

    return Math.max(0, this.pageW - this.objectLeft() - this.layout.paperInset);
  }

  private objectHeight(): number
  {

    return Math.max(0, this.pageH - this.objectTop() - this.layout.paperInset);
  }

  /** 触摸点（`Up` 时 `touches` 可能已空，退到 `changedTouches`）。 */
  private primaryTouch(event: TouchEvent): TouchObject | null {
    const touches: TouchObject[] = event.touches;
    if (touches !== undefined && touches !== null && touches.length > 0) {
      return touches[0];
    }
    const changed: TouchObject[] = event.changedTouches;
    if (changed !== undefined && changed !== null && changed.length > 0) {
      return changed[0];
    }
    return null;
  }

  /** 触摸点 → 归一化坐标（用对象层自身尺寸，和画布 1:1）。 */
  private toNormalized(x: number, y: number): NormPoint {
    const width: number = Math.max(1, this.objectW);
    const height: number = Math.max(1, this.objectH);
    return { nx: x / width, ny: y / height };
  }

  @Builder
  objectLayer() {
    Canvas(this.objectCtx)
      .width(this.objectWidth())
      .height(this.objectHeight())
      .position({ x: this.objectLeft(), y: this.objectTop() })
      .hitTestBehavior(this.currentObjects().length > 0 ? HitTestMode.Transparent : HitTestMode.None)
      .onReady(() => {
        this.redrawObjects();
      })
      .onAreaChange((_oldArea: Area, newArea: Area) => {
        this.objectW = Number(newArea.width);
        this.objectH = Number(newArea.height);
        this.redrawObjects();
      })
      .onTouch((event: TouchEvent) => {
        this.onObjectTouch(event);
      })
  }

  /** 重绘整层：清屏 → 按 z 序画三种对象 → 选中态高亮 + 手柄/×。 */
  private redrawObjects(): void {
    const context: CanvasRenderingContext2D = this.objectCtx;
    const width: number = this.objectW;
    const height: number = this.objectH;
    if (width <= 0 || height <= 0) {
      return;
    }
    context.clearRect(0, 0, width, height);
    for (const obj of this.currentObjects()) {
      this.drawObject(context, obj, obj.id === this.selectedObjectId);
    }
  }

  /** 画单个对象（box：半透明描边；image：有 pixelMap 画图、否则占位框；table：网格线）。 */
  private drawObject(context: CanvasRenderingContext2D, obj: PageObject, selected: boolean): void {
    const width: number = this.objectW;
    const height: number = this.objectH;
    const x: number = obj.x * width;
    const y: number = obj.y * height;
    const w: number = obj.w * width;
    const h: number = obj.h * height;
    const stroke: string = selected ? CANVAS_PAINTS.selectionStroke : CANVAS_PAINTS.objectOutlineFaded;

    if (obj.kind === 'image') {
      const pixel: image.PixelMap | undefined = this.objectImages.get(obj.id);
      if (pixel !== undefined) {
        context.drawImage(pixel, x, y, w, h);
      } else {
        // 没有位图（B1 阶段/解码失败）：画占位框 + 「图片」字样，保证看得见
        context.globalAlpha = 0.12;
        context.fillStyle = CANVAS_PAINTS.objectTint;
        context.fillRect(x, y, w, h);
        context.globalAlpha = 1;
        context.fillStyle = CANVAS_PAINTS.objectStroke;
        context.font = '14vp sans-serif';
        context.fillText('图片', x + 8, y + h / 2);
      }
    } else if (obj.kind === 'table') {
      const rows: number = obj.rows === undefined ? 3 : obj.rows;
      const cols: number = obj.cols === undefined ? 3 : obj.cols;
      context.strokeStyle = CANVAS_PAINTS.grid;
      context.lineWidth = 1;
      for (let row = 0; row <= rows; row++) {
        const lineY: number = y + (h * row) / Math.max(1, rows);
        context.beginPath();
        context.moveTo(x, lineY);
        context.lineTo(x + w, lineY);
        context.stroke();
      }
      for (let col = 0; col <= cols; col++) {
        const lineX: number = x + (w * col) / Math.max(1, cols);
        context.beginPath();
        context.moveTo(lineX, y);
        context.lineTo(lineX, y + h);
        context.stroke();
      }
    } else {
      context.globalAlpha = 0.08;
      context.fillStyle = CANVAS_PAINTS.objectTint;
      context.fillRect(x, y, w, h);
      context.globalAlpha = 1;
    }

    // 外框 + 选中态加粗
    context.strokeStyle = stroke;
    context.lineWidth = selected ? 2 : 1;
    context.strokeRect(x, y, w, h);

    if (selected) {
      // 右下角缩放手柄
      context.fillStyle = CANVAS_PAINTS.selectionStroke;
      context.fillRect(x + w - 8, y + h - 8, 8, 8);
      // 左上角删除 ×
      context.strokeStyle = CANVAS_PAINTS.objectDanger;
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + 14, y + 14);
      context.moveTo(x + 14, y);
      context.lineTo(x, y + 14);
      context.stroke();
    }
  }

  /**
   * 对象层手势（定版：三类对象共用一套）。
   *
   * 互斥关系（**定死**）：`手动框`模式仍然是「拉出一个新框」（原有语义不变）；
   * 插入的对象在**选择/移动态**下操作 —— 两者不抢手势：
   * - `手动框` 激活时，对象层**不消费**触摸（`hitTestBehavior` 透明 + 这里直接 return），
   *   用户仍可拉新框；
   * - 否则对象层优先命中已有对象（选中/移动/缩放/删除），点空白才把事件让给画布。
   */
  private onObjectTouch(event: TouchEvent): void
  {
    const touch: TouchObject | null = this.primaryTouch(event);

    if (!this.toolsReady() || this.panel.length > 0)
    {

      return;
    }
    if (this.pagerState.tool === HW_TOOL_SELECT) {
      // 手动框优先：不拦截，让画布拉框
      return;
    }
    if (touch === null) {
      return;
    }
    const point = this.toNormalized(touch.x, touch.y);
    if (event.type === TouchType.Down) {
      const hit = hitTest(this.currentObjects(), point.nx, point.ny);
      if (hit.id.length === 0) {
        // 点空白：取消选中，并把事件让给画布（不 return，画笔照常落笔）
        if (this.selectedObjectId.length > 0) {
          this.selectedObjectId = '';
          this.redrawObjects();
        }
        return;
      }
      if (hit.part === 'close') {
        this.writeObjects(deleteObject(this.currentObjects(), hit.id));
        this.selectedObjectId = '';
        console.info(`[hw] object delete id=${hit.id} count=${this.currentObjects().length}`);
        this.redrawObjects();
        return;
      }
      // 选中即置顶（点谁谁在上）
      this.writeObjects(bringToFront(this.currentObjects(), hit.id));
      this.selectedObjectId = hit.id;
      const origin: PageObject | undefined = findObject(this.currentObjects(), hit.id);
      if (origin === undefined) {
        return;
      }
      this.dragObject = origin;
      this.dragPart = hit.part;
      this.dragStart = point;
      this.redrawObjects();
      console.info(`[hw] object select id=${hit.id} part=${hit.part}`);
      return;
    }
    if (event.type === TouchType.Move && this.dragObject !== null) {
      const origin: PageObject = this.dragObject;
      if (this.dragPart === 'handle') {
        const next: PageObject = resizeObject(origin, point.nx, point.ny);
        this.writeObjects(replaceObject(this.currentObjects(), next));
      } else {
        const dx: number = point.nx - this.dragStart.nx;
        const dy: number = point.ny - this.dragStart.ny;
        const next: PageObject = moveObject(origin, origin.x + dx, origin.y + dy);
        this.writeObjects(replaceObject(this.currentObjects(), next));
        this.dragStart = point;
      }
      this.redrawObjects();
      return;
    }
    if ((event.type === TouchType.Up || event.type === TouchType.Cancel) && this.dragObject !== null)
    {
      this.dragObject = null;
      this.dragPart = 'body';
      this.redrawObjects();
    }
  }

  private panelLeft(): number
  {
    const left: number = this.railTotalWidth() + SPACING.sm;
    const right: number = Math.max(left, this.pageW - this.panelWidth() - SPACING.sm);
    const tools: number = this.layout.toolWidth * 5 + this.layout.toolsGap * 4;
    const anchor: number = this.layout.inline ? this.layout.backWidth + this.layout.gutter :
      (this.pageW - tools) / 2;
    const position: number = this.panel === PANEL_INSERT ? anchor + tools - this.panelWidth() : anchor;

    return this.layout.rail ? left : Math.max(left, Math.min(right, position));
  }

  private panelTop(): number
  {

    return Math.max(SPACING.xs, Math.min(this.topBarTotalHeight() + SPACING.xs, this.pageH - 240));
  }

  private panelHeight(): number
  {

    return Math.max(1, this.pageH - this.panelTop() - SPACING.sm);
  }

  private panelWidth(): number
  {
    const target: number = this.panel === PANEL_INSERT ? 316 : INK_PANEL_MIN_WIDTH + 2 * SPACING.sm;

    return Math.min(target, Math.max(MENU_MIN_WIDTH, this.pageW - this.railTotalWidth() - 2 * SPACING.sm));
  }

  /** 选中行底色。 */
  private rowBackground(selected: boolean): ResourceColor {
    return selected ? $r('app.color.selection_fill') : Color.Transparent;
  }

  /** 行列各自占一行，数字和加减按钮在窄窗也有独立触控区。 */
  @Builder
  tableStepper(rows: boolean)
  {
    Row({ space: SPACING.sm })
    {
      Text(rows ? '表格行数' : '表格列数')
        .fontSize(TYPE.label)
        .fontColor($r('app.color.text_secondary'))
        .maxFontScale(1.2)
        .layoutWeight(1)
      Button('−')
        .width(MENU_ROW_HEIGHT)
        .height(MENU_ROW_HEIGHT)
        .padding(0)
        .fontSize(TYPE.section)
        .fontColor($r('app.color.text_primary'))
        .backgroundColor($r('app.color.control_fill_alt'))
        .accessibilityText(rows ? '减少一行' : '减少一列')
        .onClick(() =>
        {
          this.stepTableLines(-1, rows);
        })
      Text((rows ? this.insertRows : this.insertCols).toString())
        .fontSize(TYPE.label)
        .maxFontScale(1.2)
        .fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)
        .width(28)
      Button('+')
        .width(MENU_ROW_HEIGHT)
        .height(MENU_ROW_HEIGHT)
        .padding(0)
        .fontSize(TYPE.section)
        .fontColor($r('app.color.text_primary'))
        .backgroundColor($r('app.color.control_fill_alt'))
        .accessibilityText(rows ? '增加一行' : '增加一列')
        .onClick(() =>
        {
          this.stepTableLines(1, rows);
        })
    }
    .width('100%')
  }

  /** 按笔迹和更多两组展示设置，短窗可纵向滚动，避免挤压画布。 */
  @Builder
  eraserPanel()
  {
    Text('橡皮大小')
      .fontSize(TYPE.heading)
      .fontWeight(FontWeight.Bold)
      .fontColor($r('app.color.text_primary'))
    Row({ space: SPACING.xs })
    {
      ForEach(ERASER_LABELS, (label: string, index: number) =>
      {
        Column({ space: SPACING.xs })
        {
          Stack()
          {
            Text('')
              .width(this.eraserDiameter(index))
              .height(this.eraserDiameter(index))
              .borderRadius(this.eraserDiameter(index) / 2)
              .backgroundColor($r('app.color.text_primary'))
          }
          .height(32)
          Text((this.pagerState.eraserIndex === index ? '✓ ' : '') + label)
            .fontSize(TYPE.section)
            .maxFontScale(1.2)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
        }
        .layoutWeight(1)
        .height(76)
        .justifyContent(FlexAlign.Center)
        .backgroundColor(this.rowBackground(this.pagerState.eraserIndex === index))
        .borderRadius(CORNER.control)
        .border({ width: this.pagerState.eraserIndex === index ? 1 : 0, color: $r('app.color.brand') })
        .accessibilityGroup(true)
        .accessibilityText('橡皮' + label + (this.pagerState.eraserIndex === index ? '，已选中' : ''))
        .focusable(true)
        .onClick(() =>
        {
          this.pickEraser(index);
        })
      }, (label: string) => label)
    }
    .width('100%')
  }

  @Builder
  overlayPanel()
  {
    Scroll()
    {
      Column({ space: SPACING.xs })
      {
        if (this.panel === PANEL_INK)
        {
          Text('笔迹设置')
            .fontSize(TYPE.heading)
            .lineHeight(LEADING.heading)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.None })
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))

          Text('笔形')
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.None })
            .fontColor($r('app.color.text_secondary'))
          Flex({ direction: FlexDirection.Row, wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start })
          {
            ForEach(
              BRUSHES,
              (spec: BrushSpec) =>
              {
                Row({ space: 4 })
                {
                  if (this.pagerState.brush === spec.kind && this.pagerState.tool === HW_TOOL_BRUSH)
                  {
                    Text('✓')
                      .fontSize(FONT.caption)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.None })
                      .fontColor($r('app.color.brand'))
                  }
                  Text(spec.label)
                    .fontSize(FONT.caption)
                    .lineHeight(LINE_HEIGHT.caption)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.None })
                    .fontColor(
                      this.pagerState.brush === spec.kind && this.pagerState.tool === HW_TOOL_BRUSH
                        ? $r('app.color.brand')
                        : $r('app.color.text_primary')
                    )
                }
                .height(CHIP_HEIGHT)
                .focusable(true)
                .accessibilityGroup(true)
                .accessibilityText(spec.label + (this.pagerState.brush === spec.kind ? '，已选中' : ''))
                .constraintSize({ minWidth: 56 })
                .padding({ left: SPACING.sm, right: SPACING.sm })
                .margin({ right: SPACING.xs, bottom: SPACING.xs })
                .borderRadius(RADIUS.sm)
                .backgroundColor(
                  this.pagerState.brush === spec.kind && this.pagerState.tool === HW_TOOL_BRUSH ? $r('app.color.selection_fill') : $r('app.color.control_fill_alt')
                )
                .border({
                  width: this.pagerState.brush === spec.kind && this.pagerState.tool === HW_TOOL_BRUSH ? 1.5 : 0,
                  color: $r('app.color.brand')
                })
                .onClick(() =>
                {
                  this.pickBrush(spec.kind);
                })
              },
              (spec: BrushSpec) => `ink-brush-${spec.kind}`
            )
          }
          .width('100%')

          Divider()
            .strokeWidth(DIVIDER)
            .color($r('app.color.divider'))
            .width('100%')

          Text('粗细')
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.None })
            .fontColor($r('app.color.text_secondary'))
          Row()
          {
            ForEach(
              PEN_WIDTHS,
              (width: number, index: number) =>
              {
                Row({ space: 2 })
                {

                  Text('')
                    .width(SIZE_DOTS[index])
                    .height(SIZE_DOTS[index])
                    .borderRadius(SIZE_DOTS[index] / 2)
                    .backgroundColor(
                      this.pagerState.penWidth === width
                        ? $r('app.color.brand')
                        : $r('app.color.text_primary')
                    )
                  Text(`${width}`)
                    .fontSize(FONT.caption)
                    .lineHeight(LINE_HEIGHT.caption)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.None })
                    .fontColor(
                      this.pagerState.penWidth === width
                        ? $r('app.color.brand')
                        : $r('app.color.text_primary')
                    )
                    .fontWeight(this.pagerState.penWidth === width ? FontWeight.Bold : FontWeight.Normal)
                }
                .layoutWeight(1)
                .height(CHIP_HEIGHT)
                .justifyContent(FlexAlign.Center)
                .borderRadius(RADIUS.sm)
                .backgroundColor(this.pagerState.penWidth === width ? $r('app.color.selection_fill') : Color.Transparent)
                .border({
                  width: this.pagerState.penWidth === width ? 1.5 : 0,
                  color: $r('app.color.brand')
                })
                .focusable(true)
                .accessibilityGroup(true)
                .accessibilityText('粗细 ' + width + (this.pagerState.penWidth === width ? '，已选中' : ''))
                .onClick(() =>
                {
                  this.pickWidth(width);
                })
              },
              (width: number) => `ink-size-${width}`
            )
          }
          .width('100%')
          .height(CHIP_HEIGHT)

          Divider()
            .strokeWidth(DIVIDER)
            .color($r('app.color.divider'))
            .width('100%')

          Text('颜色')
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.None })
            .fontColor($r('app.color.text_secondary'))
          Row()
          {
            ForEach(
              PEN_COLORS,
              (color: string, index: number) =>
              {
                Row({ space: 4 })
                {
                  Text('')
                    .width(20)
                    .height(20)
                    .borderRadius(RADIUS.sm)
                    .backgroundColor(color)
                    .border({
                      width: this.pagerState.penColor === color ? 2 : 1,
                      color: this.pagerState.penColor === color ? $r('app.color.brand') : $r('app.color.border')
                    })
                  Text(COLOR_LABELS[index])
                    .fontSize(FONT.caption)
                    .lineHeight(LINE_HEIGHT.caption)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.None })
                    .fontColor(
                      this.pagerState.penColor === color
                        ? $r('app.color.brand')
                        : $r('app.color.text_primary')
                    )
                    .fontWeight(this.pagerState.penColor === color ? FontWeight.Bold : FontWeight.Normal)
                }
                .layoutWeight(1)
                .height(CHIP_HEIGHT)
                .justifyContent(FlexAlign.Center)
                .borderRadius(RADIUS.sm)
                .backgroundColor(this.pagerState.penColor === color ? $r('app.color.selection_fill') : Color.Transparent)
                .focusable(true)
                .accessibilityGroup(true)
                .accessibilityText(COLOR_LABELS[index] + (this.pagerState.penColor === color ? '，已选中' : ''))
                .onClick(() =>
                {
                  this.pickColor(color);
                })
              },
              (color: string) => `ink-color-${color}`
            )
          }
          .width('100%')
          .height(CHIP_HEIGHT)

        }
        else if (this.panel === PANEL_ERASER)
        {
          this.eraserPanel()
        }
        else if (this.panel === PANEL_INSERT)
        {
          Row({ space: SPACING.sm })
          {
            Text('仅手写笔输入')
              .fontSize(TYPE.label)
              .fontColor($r('app.color.text_primary'))
              .layoutWeight(1)
            Toggle({ type: ToggleType.Switch, isOn: this.penOnlyInput })
              .selectedColor($r('app.color.brand'))
              .accessibilityText('仅手写笔输入，开启后手指不能写')
              .onChange((isOn: boolean) =>
              {
                this.savePenOnlyInput(isOn);
              })
          }
          .width('100%')
          .height(MENU_ROW_HEIGHT)
          .padding({ left: SPACING.sm, right: SPACING.sm })
          Button(this.pagerState.tool === HW_TOOL_SELECT ? '结束手动框选' : '手动框选（跳过识别）')
            .height(MENU_ROW_HEIGHT)
            .width('100%')
            .fontSize(TYPE.label)
            .backgroundColor(this.rowBackground(this.pagerState.tool === HW_TOOL_SELECT))
            .fontColor($r('app.color.brand'))
            .onClick(() =>
            {
              this.onCellTap(CELL_SELECT);
            })
          Button('识别文字')
            .height(MENU_ROW_HEIGHT)
            .width('100%')
            .fontSize(TYPE.label)
            .fontColor($r('app.color.brand'))
            .backgroundColor($r('app.color.section_fill'))
            .accessibilityText('识别文字，预览后选择是否追加到正文')
            .onClick(() =>
            {
              this.finish(true);
            })
          Divider().strokeWidth(DIVIDER).color($r('app.color.divider'))
          Text('插入')
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.None })
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_secondary'))

          Row({ space: SPACING.xs })
          {
            Text('图片')
              .fontSize(FONT.body)
              .lineHeight(LINE_HEIGHT.body)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.None })
              .textAlign(TextAlign.Center)
              .height(CHIP_HEIGHT)
              .layoutWeight(1)
              .borderRadius(RADIUS.sm)
              .backgroundColor($r('app.color.control_fill_alt'))
              .fontColor($r('app.color.text_primary'))
              .focusable(true)
              .onClick(() =>
              {
                this.insertImage();
              })
            Text('表格')
              .fontSize(FONT.body)
              .lineHeight(LINE_HEIGHT.body)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.None })
              .textAlign(TextAlign.Center)
              .height(CHIP_HEIGHT)
              .layoutWeight(1)
              .borderRadius(RADIUS.sm)
              .backgroundColor($r('app.color.control_fill_alt'))
              .fontColor($r('app.color.text_primary'))
              .focusable(true)
              .onClick(() =>
              {
                this.insertTable();
              })
          }
          .width('100%')

          Divider()
            .strokeWidth(DIVIDER)
            .color($r('app.color.divider'))
            .width('100%')

          this.tableStepper(true)
          this.tableStepper(false)
          if (this.selectedTableObject() !== undefined)
          {
            Divider()
              .strokeWidth(DIVIDER)
              .color($r('app.color.divider'))
              .width('100%')
            Row({ space: SPACING.xs })
            {
              Text('识别选中表格')
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.None })
                .fontColor($r('app.color.text_primary'))
                .layoutWeight(1)
              Text(this.tableOcrSwitchText())
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.None })
                .fontColor(this.tableOcrSwitchOn() ? $r('app.color.brand') : $r('app.color.text_secondary'))
            }
            .width('100%')
            .height(CHIP_HEIGHT)
            .padding({ left: SPACING.sm, right: SPACING.sm })
            .borderRadius(RADIUS.sm)
            .backgroundColor($r('app.color.control_fill_alt'))
            .onClick(() =>
            {
              this.toggleTableOcr();
            })
          }
          Divider().strokeWidth(DIVIDER).color($r('app.color.divider'))
          Button('删除第 ' + (this.pageIndex() + 1) + ' 页')
            .height(MENU_ROW_HEIGHT)
            .width('100%')
            .fontSize(TYPE.label)
            .fontColor(this.pageTotal() > 1 ? $r('app.color.danger') : $r('app.color.text_secondary'))
            .backgroundColor($r('app.color.surface_raised'))
            .enabled(this.pageTotal() > 1)
            .onClick(() =>
            {
              this.startDeletePage();
            })
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.sm)
    }
    .constraintSize({ minWidth: MENU_MIN_WIDTH, maxHeight: this.panelHeight() })
    .width(this.panelWidth())
    .scrollable(ScrollDirection.Vertical)
    .scrollBar(BarState.Auto)
    .borderRadius(RADIUS.md)
    .backgroundColor($r('app.color.surface_raised'))
    .shadow({ radius: 16, color: $r('app.color.shadow'), offsetY: 4 })
    .position({ x: this.panelLeft(), y: this.panelTop() })
  }

  /** 透明遮罩：点空白处收起浮层（画布点击不会漏进去）。 */
  @Builder
  overlayScrim()
{
    Column()
      .width('100%')
      .height('100%')
      .backgroundColor($r('app.color.scrim'))
      .onClick(() =>
      {
        this.closeOverlays();
      })
  }

  private dialogWidth(): number {
    return Math.min(360, Math.max(240, this.pageW - 2 * SPACING.xl));
  }

  @Builder
  deleteDialog()
{
    Column()
    {
      Scroll()
      {
        Column({ space: SPACING.md })
        {
          Text(this.confirmStage === CONFIRM_FIRST ? '删除这一页？' : '再次确认')
            .fontSize(TYPE.heading)
            .lineHeight(LEADING.heading)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
          Text(
            this.confirmStage === CONFIRM_FIRST
              ? `删除第 ${this.pageIndex() + 1} 页？该页手迹与附件将一并移除。`
              : '再次确认：删除后无法恢复。'
          )
            .fontSize(FONT.body)
            .lineHeight(LEADING.body)
            .fontColor($r('app.color.text_secondary'))
          Row({ space: SPACING.sm })
          {
            Button('取消')
              .layoutWeight(1)
              .height(TOUCH_MIN)
              .fontSize(FONT.body)
              .backgroundColor($r('app.color.field_fill'))
              .fontColor($r('app.color.text_primary'))
              .onClick(() =>
              {
                this.confirmStage = CONFIRM_NONE;
                console.info('[hw] delete confirm cancelled');
              })
            Button(this.confirmStage === CONFIRM_FIRST ? '删除' : '确认删除')
              .layoutWeight(1)
              .height(TOUCH_MIN)
              .fontSize(FONT.body)
              .backgroundColor($r('app.color.danger_solid'))
              .fontColor($r('app.color.text_inverse'))
              .onClick(() =>
              {
                this.confirmDelete();
              })
          }
          .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACING.lg)
      }
      .width(this.dialogWidth())
      .constraintSize({ maxHeight: Math.max(1, this.pageH - 24) })
      .borderRadius(CORNER.panel)
      .backgroundColor($r('app.color.surface_raised'))
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.scrim'))
  }

  @Builder
  tipDialog()
{
    Column()
    {
      Scroll()
      {
        Column({ space: SPACING.md })
        {
          Text('手写与识别')
            .fontSize(TYPE.heading)
            .lineHeight(LEADING.heading)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
          Text('每页都会保留原图，框选区仅存图，不识别文字。')
            .fontSize(FONT.body)
            .lineHeight(LEADING.body)
            .fontColor($r('app.color.text_secondary'))
          Text('点「保存手写」保留全部原图。需要文字时，从「更多」选择「识别文字」。')
            .fontSize(TYPE.label)
            .lineHeight(LEADING.label)
            .fontColor($r('app.color.accent'))
            .backgroundColor($r('app.color.accent_soft'))
            .padding(SPACING.md)
            .borderRadius(CORNER.control)
          Button('知道了')
            .width('100%')
            .height(TOUCH_MIN)
            .fontSize(FONT.body)
            .backgroundColor($r('app.color.brand_solid'))
            .fontColor($r('app.color.text_inverse'))
            .onClick(() =>
            {
              this.markTipShown();
            })
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(SPACING.lg)
      }
      .width(this.dialogWidth())
      .constraintSize({ maxHeight: Math.max(1, this.pageH - 24) })
      .borderRadius(CORNER.panel)
      .backgroundColor($r('app.color.surface_raised'))
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.scrim'))
  }

  @Builder
  operationPanel()
  {
    Column()
    {
      Scroll()
      {
        Column({ space: SPACING.md })
        {
          if (this.restoreProblem.length > 0)
          {
            Text(this.restoreProblem)
              .fontSize(TYPE.body)
              .fontColor($r('app.color.text_primary'))
            Button('返回编辑页')
              .height(MENU_ROW_HEIGHT)
              .fontSize(TYPE.label)
              .maxFontScale(1.2)
              .padding({ left: SPACING.xs, right: SPACING.xs })
              .onClick(() =>
              {
                this.exitWritingBoard();
              })
          }
          else if (this.busy)
          {
            LoadingProgress()
              .width(30)
              .height(30)
              .color($r('app.color.brand'))
            Text(this.ocrProgress)
              .fontSize(TYPE.body)
              .fontColor($r('app.color.text_primary'))
            Button('取消')
              .fontColor($r('app.color.brand'))
              .backgroundColor($r('app.color.section_fill'))
              .onClick(() =>
              {
                this.cancelOperation();
              })
          }
          else if (this.previewText.length > 0)
          {
            Text('识别结果')
              .fontSize(TYPE.heading)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.text_primary'))
            Scroll()
            {
              Text(this.previewText)
                .width('100%')
                .fontSize(TYPE.body)
                .lineHeight(LEADING.body)
                .padding(SPACING.sm)
                .fontColor($r('app.color.text_primary'))
            }
            .scrollBar(BarState.Auto)
            .backgroundColor($r('app.color.field_fill'))
            .borderRadius(CORNER.control)
            .constraintSize({ maxHeight: Math.max(52, Math.min(this.pageH - 226, this.pageH * 0.48)) })
            .width('100%')
            Button('追加到正文')
              .height(MENU_ROW_HEIGHT)
              .fontSize(TYPE.label)
              .maxFontScale(1.2)
              .padding({ left: SPACING.xs, right: SPACING.xs })
              .width('100%')
              .backgroundColor($r('app.color.brand_solid'))
              .fontColor($r('app.color.text_inverse'))
              .onClick(() =>
              {
                this.handoff(this.previewText, this.previewRaw);
              })
            Row({ space: SPACING.sm })
            {
              Button('仅保存手写')
                .height(MENU_ROW_HEIGHT)
                .fontSize(TYPE.label)
                .maxFontScale(1.2)
                .padding({ left: SPACING.xs, right: SPACING.xs })
                .layoutWeight(1)
                .fontColor($r('app.color.brand'))
                .backgroundColor($r('app.color.section_fill'))
                .onClick(() =>
                {
                  this.handoff('', '');
                })
              Button('继续书写')
                .height(MENU_ROW_HEIGHT)
                .fontSize(TYPE.label)
                .maxFontScale(1.2)
                .padding({ left: SPACING.xs, right: SPACING.xs })
                .layoutWeight(1)
                .fontColor($r('app.color.text_primary'))
                .backgroundColor($r('app.color.section_fill'))
                .onClick(() =>
                {
                  this.dismissPreview();
                })
            }
            .width('100%')
          }
          else
          {
            Text('正在打开手写页…')
              .fontSize(TYPE.body)
              .fontColor($r('app.color.text_primary'))
          }
        }
        .width('100%')
        .padding(this.pageW < 360 ? SPACING.sm : SPACING.lg)
      }
      .width('92%')
      .constraintSize({ maxWidth: 540, maxHeight: Math.max(1, this.pageH - 24) })
      .scrollBar(BarState.Auto)
      .borderRadius(CORNER.panel)
      .backgroundColor($r('app.color.surface'))
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.scrim'))
    .onClick(() =>
    {
    })
  }
  build()
  {
    Stack()
    {
      Row()
      {
        Column()
        {
          if (this.layout.rail)
          {
            this.railBar()
          }
        }
        .width(this.railTotalWidth())
        .height('100%')

        Column()
        {
          this.topBar()
          Column()
          {
            Column()
            {
              HandwritingPager({
                state: this.pagerState,
                maxPages: MAX_HANDWRITING_PAGES,
                onStateChange: () =>
                {
                  this.touchUi();
                },
                onStatsChange: (undoSteps: number, redoAvailable: boolean) =>
                {
                  this.onHistoryStats(undoSteps, redoAvailable);
                }
              })
                .width('100%')
                .height('100%')
            }
            .width('100%')
            .height('100%')
            .backgroundColor($r('app.color.ink_paper'))
            .shadow({ radius: 6, color: $r('app.color.shadow'), offsetY: 2 })
          }
          .width('100%')
          .layoutWeight(1)
          .padding(this.layout.paperInset)
        }
        .layoutWeight(1)
        .height('100%')
      }
      .width('100%')
      .height('100%')
      .hitTestBehavior(this.toolsReady() && this.panel.length === 0 ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.toolsReady() && this.panel.length === 0 ? 'auto' : 'no-hide-descendants')

      if (this.pageW > 0)
      {
        this.objectLayer()
      }

      if (this.uiTick < 0)
{
        Text('')
      }

      if (this.panel !== '')
{
        this.overlayScrim()
        this.overlayPanel()
      }

      if (this.confirmStage !== CONFIRM_NONE)
{
        this.deleteDialog()
      }

      if (this.tipVisible)
{
        this.tipDialog()
      }
      if (this.restoring || this.busy || this.previewText.length > 0)
      {
        this.operationPanel()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_background'))
    .onAreaChange((_oldValue: Area, newValue: Area) =>
    {
      const width: number = newValue.width as number;
      const height: number = newValue.height as number;

      this.pageW = width;
      this.pageH = height;
      this.landscape = isLandscapeSize(width, height);
      this.layout = writingLayout(width, height, this.landscape);
    })
  }
}
