/**
 * 日程编辑视图（可嵌入 Edit 页，也可作为首页横屏主从布局的右栏）。
 *
 * 入参是**记录 id**（`''` = 新建）：编辑已有记录时保留原 id / 原日期 / 原 `ocr_text` /
 * 原 `attachments` / 原 `ocr_time`，正文或标题变更后置 `ai_processed:false` 等重新整理。
 *
 * 契约：BRIEF §3.2、§3.5、`docs/CONTRACT.md` §3.4：
 * - 保存 = 追加一条记录（新 id 用 `newRecordId()`；ts 由 `resolveSaveTs()` 决定：
 *   新建时日期可选（决定 ts 落在哪个日片），已有记录日期固定（同日升级 `nextTsSameDate`））；
 * - 手写板入口仅在 `getFeatures().handwriting` 为真时显示，回填走 AppStorage：
 *   容器在页面 `onPageShow` 里把 `refreshTick` 加一，组件在 `@Watch` 里读取并**立即清除**三个键。
 *
 * 草稿（`docs/FAILURE-MODES.md` §6 的两条 P1）：
 * - 输入变化后按 `EDITOR_DRAFT_MIN_INTERVAL_MS`（1s）去抖，把标题/正文写进磁盘草稿
 *   （`draftStore.saveTextSync`，键 = `editor.draft.<recordId>`）→ 进程被杀最多丢 1s 输入；
 * - 一条记录一把键：`restoreDraft` **先算本记录的键、先比对 `recordId`**，再决定恢复，
 *   绝不先清别的记录的键（旧实现从记录 A 切到 B 时会把 A 的草稿清掉）；
 * - 恢复时给一行灰字提示 + 「丢弃草稿」入口；写盘失败显示 danger 文案（不静默、内存态保留）。
 */
import { promptAction, router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { nowIso, localDateKey } from '../common/date';
import { getFeatures } from '../common/features';
import { handwritingPageRoute } from '../common/platformFeatures';
import { parseDateKey } from '../model/calendar';
import { resolveSaveTs } from '../model/recordSaveTs';
import { validDueDate } from '../model/scheduleRange';
import type { SaveTsPlan } from '../model/recordSaveTs';
import type { Attachment, CompletionChange, ScheduleRecord } from '../model/types';
import {
  EDITOR_DRAFT_MIN_INTERVAL_MS,
  describeRestore,
  dirtyAgainst,
  draftKey,
  spaceDraftKey,
  parseEditorDraft,
  serializeEditorDraft,
  shouldPersistDraft
} from '../model/editorDraft';
import type { EditorDraft, EditorText } from '../model/editorDraft';
import { SAVED_MARKER_KEY, encodeSavedMarker } from '../model/homeRefresh';
import type { SavedMarker } from '../model/homeRefresh';
import { newRecordId, resolveRecordDate, scheduleStore, describeError } from '../services/scheduleStore';
// mod-app-record-open-v2：编辑器读现有记录同样先查 v2 时间线，再退回 v1 设备目录。
import { timelineStore } from '../services/timelineStore';
import { recordWriter } from '../services/recordWriter';
import { settingsStore } from '../services/settingsStore';
import { attachmentStore, parseAttachmentList } from '../services/attachmentStore';
import { MEDIA_PLACEHOLDER, mediaPlaceholderLineOf } from '../model/mediaView';
import type { MediaViewState } from '../model/mediaView';
import { draftStore } from '../services/draftStore';
import { parseDraft, sanitizeDraftKey } from '../model/draft';
import { editableSource, matchesDraft, inkMedia, readInkReceipt, replaceInk } from '../model/editableInk';
import type { InkReceipt, InkUpdate } from '../model/editableInk';
import { loadingText, toastMsFor } from '../common/copy';
import { FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { ActionButton } from './ActionButton';
import { MonthCalendar } from './MonthCalendar';
import { TimelineChooser, timelineLabel } from './TimelineChooser';
import type { TimelineGroup } from '../model/timelineGroups';
import { DEFAULT_SPACE, spaceOf } from '../model/timelineGroups';
import { timelineGroups } from '../services/timelineGroups';
import { StateView } from './StateView';

interface InkOwner
{
  draftKey: string;
}

const INPUT_HEIGHT: number = 44;
const BODY_HEIGHT: number = 200;
const PRIMARY_HEIGHT: number = 48;
const THUMB: number = 88;

/**
 * 去抖间隔（ms）：停手 1s 内必定落盘，崩溃最多丢 1s 输入。
 *
 * 真值定义在 `model/editorDraft.ts`（那里有 Node 单测），这里只是给本文件用的本地别名，
 * 避免组件里出现第二个魔法数字。
 */
const DRAFT_MIN_INTERVAL_MS: number = EDITOR_DRAFT_MIN_INTERVAL_MS;

@Component
export struct RecordEditorView {
  /** 要编辑的记录 id；空串 = 新建。 */
  @Prop spaceId: string = DEFAULT_SPACE;
  @Prop recordId: string = '';
  /** 新建时用于副标题提示的日期（可空）。 */
  @Prop defaultDate: string = '';
  @Prop defaultTimelineId: string = '';
  /**
   * 是否让标题输入框在挂载时自动获得焦点（省掉「点标题」这一次 tap）。
   *
   * 只有「新建记录且没有草稿内容」才聚焦：已有记录不聚焦，避免软键盘遮挡正文、
   * 也避免用户误改标题。真正是否聚焦由 `defaultFocus` 的表达式再判一次
   * （`recordId` 为空 且 `title` 为空白），双保险。
   */
  @Prop autoFocusTitle: boolean = false;
  /** 容器在页面 `onPageShow` 时 +1（手写板返回后回填）。 */
  @Prop @Watch('onRefreshTick') refreshTick: number = 0;
  @Prop @Watch('onListCompletion') listCompletion: CompletionChange = { id: '', done: false, ts: '' };
  /** 保存成功回调：带上刚追加的记录。 */
  onSaved: (record: ScheduleRecord) => void = () => {};
  /** 取消回调；为 null 时不渲染「取消」。 */
  onCancel: (() => void) | null = null;
  /** 脏状态变化（容器用它做「放弃未保存内容？」提示）。 */
  onDirtyChange: ((dirty: boolean) => void) | null = null;
  /**
   * 容器登记「返回守卫」用的两个动作（返回键 / 返回手势要**同步**问「脏不脏」）。
   *
   * - `probe()`：同步返回当前是否脏（不抛）；
   * - `discard()`：用户确认「放弃修改」后要执行的清草稿动作。
   *
   * 默认 `null` = 不登记：既有装配（Index 主从右栏只传 `onDirtyChange`）行为不变。
   */
  onRegisterGuard: ((probe: () => boolean, discard: () => void) => void) | null = null;

  @State title: string = '';
  @State body: string = '';
  @State author: string = '';
  /** 本条记录要保存到的日期 `YYYY-MM-DD`（仅新建可选：决定 ts 落在哪个日片；已有记录只读）。 */
  @State formDate: string = '';
  @State dueDate: string = '';
  @State showDuePicker: boolean = false;
  private originalDueDate: string = '';
  @State timelineId: string = '';
  @State showTimelines: boolean = false;
  @State groups: TimelineGroup[] = [];
  private originalTimelineId: string = '';
  /** 是否展开日历选择器（复用 `MonthCalendar`，不另造一套日期 UI）。 */
  @State showDatePicker: boolean = false;
  @State done: boolean = false;
  @State ocrText: string = '';
  @State attachments: Attachment[] = [];
  /** 手写板插入对象（v2 按页文档 JSON；来自 AppStorage handwriting.pageObjects）。 */
  @State pageObjectsJson: string = '';
  /** 附件缩略图（与 `attachments` 等长）：可读才有值；缺媒体时为空串（见 `refreshAttachmentThumbs`）。 */
  @State attachmentUris: string[] = [];
  /** 附件缺媒体的类型化原因（与 `attachments` 等长，空串 = 可读）。 */
  @State attachmentReasons: string[] = [];
  /** 首轮缩略图解析是否完成：首帧（false）不渲染占位，避免对可读图片误报「媒体待迁移」。 */
  @State attachmentResolved: boolean = false;
  @State handwritingAvailable: boolean = false;
  @State ready: boolean = false;
  @State statusText: string = '';
  @State saving: boolean = false;
  /** 恢复提示（空 = 没恢复任何草稿，不占一行）。 */
  @State draftHint: string = '';
  /** 草稿写盘失败原因（空 = 正常）；非空时显示 danger 文案，内存态仍可编辑。 */
  @State draftError: string = '';

  private originalAuthor: string = '';
  private originalDone: boolean = false;
  @State inkReturned: boolean = false;
  @State needsTitle: boolean = false;
  private originalTitle: string = '';
  private originalBody: string = '';
  private originalTs: string = '';
  private originalOcrTime: string = '';
  private originalAiStructured: string = '';
  private originalAiProcessed: boolean = false;
  private loaded: boolean = false;
  private lastDirty: boolean = false;
  /** 最近一次落盘的草稿快照（`null` = 本记录还没落过盘）：去抖比较用。 */
  private lastPersistDraft: EditorDraft | null = null;
  /** 最近一次落盘时刻（ms）：去抖的「距上次落盘」用它。 */
  private lastPersistAt: number = 0;
  /** 尾部落盘定时器句柄（`-1` = 没排）。 */
  private persistTimer: number = -1;
  /** 新建记录的手写板草稿键：本编辑器实例内稳定，换一张新记录即换新键。 */
  private writingDraftKeyValue: string = '';
  private inkReceiptKey: string = '';
  @State inkDocument: string = '';

  aboutToAppear(): void {
    this.handwritingAvailable = getFeatures().handwriting;
    const registrar: ((probe: () => boolean, discard: () => void) => void) | null = this.onRegisterGuard;
    if (registrar !== null) {
      const probe: () => boolean = (): boolean => this.isDirty();
      const discard: () => void = (): void => {
        this.discardDraft();
      };
      registrar(probe, discard);
    }
    this.bootstrap();
  }

  /**
   * 卸载时（旋转到单列 / 切走 / 页面退出）把未保存内容写进**本记录专属**草稿。
   *
   * 两条路都写：
   * - `AppStorage`（键 = `draftKey(recordId)`）：同进程内回挂（旋转/切栏）不必等 IO；
   * - 磁盘（`draftStore.saveTextSync`）：进程被杀后仍能恢复。
   *
   * 磁盘写失败在这里**无处显示**（组件已卸载）：内存稿还在，下次挂载先从内存稿恢复，
   * 首次输入会重试落盘；能显示的场景（输入去抖写盘）在 `persistNow()` 里报 danger 文案。
   */
  aboutToDisappear(): void {
    this.clearPersistTimer();
    const saved: EditorText = { title: this.originalTitle, body: this.originalBody };
    const current: EditorText = { title: this.title, body: this.body };
    const key: string = draftKey(this.recordId, this.defaultTimelineId, this.spaceId);
    if (!this.loaded)
    {
      return;
    }
    if (!this.inkReturned && !this.writingDraftKeyValue && !dirtyAgainst(saved, current) &&
      this.timelineId === this.originalTimelineId && this.dueDate === this.originalDueDate)
    {
      // 与磁盘记录一致：草稿没意义，清掉本键（不会碰别的记录）
      this.forgetDraft(key);
      return;
    }
    const draft: EditorDraft = this.buildDraft(Date.now());
    const encoded: string = serializeEditorDraft(draft);
    AppStorage.setOrCreate<string>(key, encoded);
    try {
      draftStore.saveTextSync(key, encoded);
    } catch (error) {
      // 见方法头：此处无 UI 可报；内存稿已存，下次挂载会重试
    }
  }

  /**
   * 挂载时恢复**本记录专属**的草稿。
   *
   * 顺序契约（`tools/test/editorDraft.test.mjs` 有静态断言盯着）：
   * ① 先按当前 `recordId` 算键（`draftKey(this.recordId, this.defaultTimelineId, this.spaceId)`）并只读这把键；
   * ② 只有 `draft.recordId` 与 `this.recordId` **匹配**才用草稿覆盖表单；
   * ③ 最后才清「本记录」的键——别的记录的键一个字都不碰
   *    （旧实现先 `setOrCreate(DRAFT_KEY, '')` 再比对，从 A 切到 B 就把 A 的草稿销毁了）。
   */
  private restoreDraft(): boolean {
    const key: string = draftKey(this.recordId, this.defaultTimelineId, this.spaceId);
    this.draftHint = '';
    const memoryDraft: EditorDraft | null = this.readMemoryDraft(key);
    let diskDraft: EditorDraft | null = null;
    try {
      diskDraft = parseEditorDraft(draftStore.readTextSync(key));
    } catch (error) {
      // 读盘失败不算「没有草稿」：内存里那份还能用，下面的 savedAt 比较会挑它
      diskDraft = null;
    }
    const draft: EditorDraft | null = this.pickNewerDraft(memoryDraft, diskDraft);
    if (draft === null || draft.recordId !== this.recordId) {
      return false;
    }
    const hint: string = describeRestore(draft, Date.now());
    if (hint.length === 0) {
      // 空草稿（标题正文全空/只有空白）：没有可恢复内容，顺手清掉本键
      this.forgetDraft(key);
      return false;
    }
    this.title = draft.title;
    this.body = draft.body;
    if (draft.timelineId !== undefined)
    {
      this.timelineId = draft.timelineId;
    }
    if (this.dateEditable() && draft.formDate !== undefined && parseDateKey(draft.formDate) !== null)
    {
      this.formDate = draft.formDate;
    }
    if (draft.dueDate !== undefined)
    {
      this.dueDate = draft.dueDate;
    }
    this.draftHint = hint;
    this.draftError = '';
    this.recoverInkReceipt(draft);
    this.lastPersistDraft = draft;
    this.lastPersistAt = draft.savedAt;
    // 内存稿已经进表单：只清本记录这一把键（`key` 由本次 recordId 算出来）
    AppStorage.setOrCreate<string>(key, '');
    return true;
  }

  /** 读内存稿（键即按记录分槽的草稿键）；没有/脏数据返回 null。 */
  private readMemoryDraft(key: string): EditorDraft | null {
    const raw: string | undefined = AppStorage.get<string>(key);
    if (raw === undefined || raw.length === 0) {
      return null;
    }
    return parseEditorDraft(raw);
  }

  /** 两份草稿取 `savedAt` 较新的一份（相等取内存稿：它是本次进程里更新的）。 */
  private pickNewerDraft(memoryDraft: EditorDraft | null, diskDraft: EditorDraft | null): EditorDraft | null {
    if (memoryDraft === null) {
      return diskDraft;
    }
    if (diskDraft === null) {
      return memoryDraft;
    }
    return memoryDraft.savedAt >= diskDraft.savedAt ? memoryDraft : diskDraft;
  }

  /** 页面从手写板返回时触发回填；回填到内容时再决定要不要自动保存（B3 路径 2）。 */
  onRefreshTick(): void
  {
    const key: string = spaceDraftKey(this.recordId || this.writingDraftKeyValue, this.spaceId);
    const owner: string | undefined = AppStorage.get<string>('handwriting.owner');

    if (this.loaded && key && owner === sanitizeDraftKey(key))
    {
      const applied: boolean = this.applyPendingInkResult();

      this.maybeAutoSaveAfterInk(applied);
    }
  }

  /** 左栏已保存的完成状态同步进入表单，不重载正文、手写或其他草稿。 */
  onListCompletion(): void
  {
    const change: CompletionChange = this.listCompletion;

    if (!this.loaded || this.recordId.length === 0 || this.recordId !== change.id)
    {

      return;
    }
    this.originalTs = change.ts;
    this.originalDone = change.done;
    this.done = change.done;
    this.notifyDirty();
  }

  /**
   * 三态里的「重试」：清掉错误文案、退回未就绪，再重跑一次「确保存储就绪 → 读记录」。
   *
   * 失败的两种来源（`ensureReady` 失败 / `findByIdAny` 失败）都在 `bootstrap()` 里，
   * 所以重试必须整条链路重来，只 `loadRecord()` 会在存储未就绪时立刻再失败一次。
   */
  private retryLoad(): void {
    this.statusText = '';
    this.ready = false;
    this.bootstrap();
  }

  /** 错误标题：取 `statusText` 冒号前那半句，取不到给通用标题。 */
  private statusTitle(): string {
    const cut: number = this.statusText.indexOf('：');
    if (cut > 0) {
      return this.statusText.slice(0, cut);
    }
    return '读取失败';
  }

  private async bootstrap(): Promise<void> {
    const context = getContext(this) as common.UIAbilityContext;
    try {
      await scheduleStore.ensureReady(context);
      let defaultAuthor = '我';
      try {
        const settings = await settingsStore.load(context);
        defaultAuthor = settings.author.trim().length > 0 ? settings.author : '我';
      } catch (error) {
        // 读设置失败不阻断编辑：回落「我」
      }
      if (this.author.trim().length === 0) {
        this.author = defaultAuthor;
      }
      this.ready = true;
      if (this.recordId.length > 0) {
        this.loadRecord();
        if (!this.loaded)
        {

          return;
        }
      } else {
        this.loaded = true;
        this.originalTimelineId = this.defaultTimelineId;
        this.timelineId = this.defaultTimelineId;
        // 新建：日期默认取容器传入的 defaultDate（parseDateKey 严格校验），非法退回本机今天。
        // 仅当 formDate 仍为空才写：retryLoad() 重跑时不能冲掉用户已经选好的日期。
        if (this.formDate.length === 0) {
          this.formDate = parseDateKey(this.defaultDate) === null ? localDateKey(new Date()) : this.defaultDate;
        }
      }
      // 有草稿（同一条记录）就优先用草稿，覆盖刚读到的记录字段
      this.originalAuthor = this.author;
      this.originalDone = this.done;
      this.restoreDraft();
      if (this.timelineId.length > 0)
      {
        this.refreshTimelines();
      }
      if (AppStorage.get<string>('handwriting.savedDraft'))
      {
        this.onRefreshTick();
      }
    } catch (error) {
      this.ready = false;
      this.statusText = `初始化失败：${describeError(error)}`;
    }
    this.notifyDirty();
  }

  private loadRecord(): void {
    let record: ScheduleRecord | null = null;

    this.loaded = false;
    try {
      // v2 优先（见 RecordDetailView 同一处说明）；退回 v1 只为本机旧设备目录做只读兼容。
      record = timelineStore.findById(this.recordId);
      if (record === null) {
        record = scheduleStore.findByIdAny(this.recordId);
      }
      if (record && spaceOf(record) !== this.spaceId)
      {
        record = null;
      }
    } catch (error) {
      this.statusText = `读取记录失败：${describeError(error)}`;
      return;
    }
    if (record === null)
    {
      this.statusText = '记录不存在：可能已被其他设备改写，请返回列表重试';
      return;
    }
    this.title = record.title;
    this.body = record.body;
    this.author = record.author.length > 0 ? record.author : this.author;
    this.done = record.done;
    this.originalAuthor = this.author;
    this.originalDone = this.done;
    this.inkReturned = false;
    this.needsTitle = false;
    this.originalTimelineId = record.timelineId === undefined ? '' : record.timelineId;
    this.timelineId = this.originalTimelineId;
    this.pageObjectsJson = record.pageObjects === undefined ? '' : record.pageObjects;
    this.inkDocument = record.inkDocument === undefined ? '' : record.inkDocument;
    this.ocrText = record.ocr_text === undefined ? '' : record.ocr_text;
    this.attachments = record.attachments === undefined ? [] : record.attachments;
    this.originalTitle = record.title;
    this.originalBody = record.body;
    this.originalTs = record.ts;
    // 已有记录：日期 = 原 ts 所属日片（不是 defaultDate，也不是本机今天）。
    this.formDate = resolveRecordDate(this.originalTs);
    this.originalDueDate = typeof record.dueDate === 'string' ? record.dueDate : '';
    this.dueDate = this.originalDueDate;
    this.originalOcrTime = record.ocr_time === undefined ? '' : record.ocr_time;
    this.originalAiStructured = record.ai_structured === undefined ? '' : record.ai_structured;
    this.originalAiProcessed = record.ai_processed;
    this.loaded = true;
    // 附件缩略图：缺媒体时渲染占位而不是破图（日期已由原 ts 算好）
    this.refreshAttachmentThumbs();
  }

  /**
   * 解析附件缩略图（与详情页同一个 `attachmentStore.openMedia()`）：可读给 URI，缺文件给类型化原因。
   *
   * 旧实现直接 `Image(attachmentStore.attachmentUri(sha))` —— 那条 `devices/<id>/attachments/<sha>.png`
   * 自 v2 起没有任何写入方，于是每条 v2 记录的编辑页都显示一排破图；契约 §5 P1-5 要求缺媒体时
   * 显示 `媒体待迁移` 占位。日期用 `formDate`（记录自己的日期）给共享媒体兜底。
   */
  private refreshAttachmentThumbs(): void {
    this.attachmentResolved = false;
    const day: string = parseDateKey(this.formDate) !== null ? this.formDate : localDateKey(new Date());
    const list: Attachment[] = this.attachments.slice();
    const uris: string[] = [];
    const reasons: string[] = [];
    for (let index = 0; index < list.length; index++) {
      uris.push('');
      reasons.push('');
    }
    this.attachmentUris = uris;
    this.attachmentReasons = reasons;
    this.resolveAttachmentThumbs(list, day).catch((error: Error) => {
      console.info(`[editor] thumb resolve failed: ${describeError(error)}`);
      this.attachmentResolved = true;
    });
  }

  private async resolveAttachmentThumbs(list: Attachment[], day: string): Promise<void> {
    const uris: string[] = [];
    const reasons: string[] = [];
    for (let index = 0; index < list.length; index++) {
      const state: MediaViewState = await attachmentStore.openMedia(list[index], day);
      uris.push(state.ok ? state.uri : '');
      reasons.push(state.ok ? '' : state.reason);
    }
    this.attachmentUris = uris;
    this.attachmentReasons = reasons;
    this.attachmentResolved = true;
  }

  /** 是否渲染占位：已知缺媒体，或解析完仍没有 URI；解析中返回 false（不提前说「待迁移」）。 */
  private showAttachmentPlaceholder(index: number): boolean {
    if (this.attachmentReasonAt(index).length > 0) {
      return true;
    }
    return this.attachmentResolved && this.attachmentUriAt(index).length === 0;
  }

  /** 是否渲染缩略图：解析出 URI 且没有原因。 */
  private showAttachmentImage(index: number): boolean {
    return this.attachmentReasonAt(index).length === 0 && this.attachmentUriAt(index).length > 0;
  }

  /** 第 index 个附件的可读 URI（不可读时为空串）。 */
  private attachmentUriAt(index: number): string {
    if (index >= 0 && index < this.attachmentUris.length) {
      return this.attachmentUris[index];
    }
    return '';
  }

  /** 第 index 个附件缺媒体的原因（空串 = 可读）。 */
  private attachmentReasonAt(index: number): string {
    if (index >= 0 && index < this.attachmentReasons.length) {
      return this.attachmentReasons[index];
    }
    return '';
  }

  /** 本机回执把未填写标题时的原图、对象及 OCR 与正文草稿关联起来。 */
  private recoverInkReceipt(draft: EditorDraft): void
  {
    if (draft.writingKey && this.recordId.length === 0)
    {
      this.writingDraftKeyValue = draft.writingKey;
    }
    if (!draft.inkReceipt)
    {

      return;
    }
    try
    {
      const text = draftStore.readTextSync(spaceDraftKey(draft.inkReceipt, this.spaceId));
      const receipt = readInkReceipt(text, this.recordId, this.originalTs, this.writingDraftKey());

      this.inkReceiptKey = draft.inkReceipt;
      this.acceptInk(receipt.update);
      this.ocrText = receipt.ocrText;
    }
    catch
    {
      this.draftError = '手写回填未恢复，请打开手写板检查本机草稿后再保存。';
    }
  }

  private acceptInk(update: InkUpdate): void
  {
    this.inkDocument = update.document;
    this.pageObjectsJson = update.objects;
    this.attachments = update.attachments;
    this.inkReturned = true;
    this.refreshAttachmentThumbs();
  }

  /** 仅在用户已保存或明确放弃这份编辑时清除关联的本机回执。 */
  private dismissInk(clearLocal: boolean = true): void
  {
    const key: string = spaceDraftKey(this.recordId || this.writingDraftKeyValue, this.spaceId);

    if (key.length > 0 && clearLocal)
    {
      try
      {
        draftStore.deleteDraftSync(key);
      }
      catch
      {
        promptAction.showToast({ message: '本机仍有手写草稿，重新进入时请核对' });
      }
    }
    if (this.inkReceiptKey)
    {
      this.forgetDraft(spaceDraftKey(this.inkReceiptKey, this.spaceId));
    }
    this.writingDraftKeyValue = '';
    this.inkReceiptKey = '';
    this.inkReturned = false;
  }

  private keepInkReceipt(update: InkUpdate): void
  {
    const key: string = this.inkReceiptKey || 'ink-return-' + Date.now().toString();
    const receipt: InkReceipt = {
      recordId: this.recordId, baseTs: this.originalTs, key: this.writingDraftKey(),
      update: update, ocrText: this.ocrText
    };

    try
    {
      draftStore.saveTextSync(spaceDraftKey(key, this.spaceId), JSON.stringify(receipt));
      this.inkReceiptKey = key;
      this.persistNow(this.buildDraft(Date.now()));
    }
    catch
    {
      this.draftError = '手写仍在表单中，请先保存日程。重启后可从手写板恢复原笔迹。';
    }
  }

  /** 先校验回传所属的草稿和完整页序，再一次性应用。空返回或过期结果不能触发自动保存。 */
  private applyPendingInkResult(): boolean
  {
    const raw = AppStorage.get<string>('handwriting.savedDraft');
    const text = AppStorage.get<string>('handwriting.result');
    const ocrText = AppStorage.get<string>('handwriting.ocrText');
    const pageObjectsJson = AppStorage.get<string>('handwriting.pageObjects');
    const attachmentsJson = AppStorage.get<string>('handwriting.attachments');
    const key: string = spaceDraftKey(this.recordId || this.writingDraftKeyValue, this.spaceId);
    let update: InkUpdate;

    if (!raw || !this.loaded || !key)
    {

      return false;
    }
    try
    {
      const owner: string = (JSON.parse(raw) as InkOwner).draftKey;
      const parsed = parseDraft(raw, key);
      const incoming: Attachment[] = parseAttachmentList(attachmentsJson || '');

      if (owner !== sanitizeDraftKey(key) || !parsed.ok ||
        (parsed.doc.pageObjects || '') !== (pageObjectsJson || ''))
      {
        throw new Error('手写回填不匹配');
      }
      update = replaceInk(this.inkDocument, this.pageObjectsJson, this.attachments, parsed.doc, incoming);
    }
    catch
    {
      this.draftError = '手写页未完整返回。请打开手写板核对本机草稿后重试。';

      return false;
    }
    finally
    {
      AppStorage.setOrCreate<string>('handwriting.savedDraft', '');
      AppStorage.setOrCreate<string>('handwriting.owner', '');
      AppStorage.setOrCreate<string>('handwriting.sourceDraft', '');
      AppStorage.setOrCreate<string>('handwriting.result', '');
      AppStorage.setOrCreate<string>('handwriting.ocrText', '');
      AppStorage.setOrCreate<string>('handwriting.pageObjects', '');
      AppStorage.setOrCreate<string>('handwriting.attachments', '');
    }
    if (text && text.trim().length > 0)
    {
      this.body = this.body.length > 0 ? this.body + '\n' + text : text;
    }
    if (ocrText && ocrText.trim().length > 0 && this.ocrText !== ocrText)
    {
      this.ocrText = this.ocrText.length > 0 ? this.ocrText + '\n' + ocrText : ocrText;
    }
    this.acceptInk(update);
    this.keepInkReceipt(update);
    this.notifyDirty();

    return true;
  }

  /**
   * 手写板「保存手写」返回后的自动保存（B3 路径 2）：省掉「保存日程」这一 tap 与回首页那一次等待。
   *
   * 一次性键 `handwriting.autosave` 由手写板在**原图和笔迹就绪**时写 `'1'`；这里读后**立即清空**
   * （不管走不走自动保存），绝不让下一次进入编辑页误触发。以下情况不自动保存，只给原因并停在
   * 可继续操作的状态（`docs/FAILURE-MODES.md` §6：宁可多一步，不写半条坏记录）：
   * - 手写板没给可保存信号（识别失败 / 空笔迹 / 用户点的是「退出」）；
   * - 这次回来没有任何内容回填；
   * - 编辑页还没就绪（`ready`/`loaded` 为假：这时 `originalTs` 还没读到，保存会写出错误日期）；
   * - 标题为空（新记录必须先有标题）；
   * - 正在保存中。
   */
  private maybeAutoSaveAfterInk(applied: boolean): void {
    const flag: string | undefined = AppStorage.get<string>('handwriting.autosave');
    AppStorage.setOrCreate<string>('handwriting.autosave', '');
    if (flag !== '1' || !applied) {
      return;
    }
    if (this.saving) {
      return;
    }
    if (!this.ready || !this.loaded) {
      promptAction.showToast({ message: '手写内容已回填，但编辑页还没就绪：请稍后点「保存日程」', duration: toastMsFor(false) });
      return;
    }
    if (this.title.trim().length === 0) {
      this.needsTitle = true;
      promptAction.showToast({ message: '手写内容已回填：先填标题，再点「保存日程」', duration: toastMsFor(false) });
      return;
    }
    if (this.body.trim().length === 0 && this.attachments.length === 0 && this.pageObjectsJson.length === 0) {
      promptAction.showToast({ message: '没有可保存的内容：请补充正文后再保存', duration: toastMsFor(false) });
      return;
    }
    this.save();
  }

  private contentChanged(): boolean {
    if (!this.loaded) {
      return this.title.trim().length > 0 || this.body.length > 0;
    }
    return this.title.trim() !== this.originalTitle.trim() || this.body !== this.originalBody;
  }

  /**
   * 日期是否可编辑：只有新建记录能选日期；已有记录固定为原 ts 的日期。
   * 这是 UI 与交互的唯一开关（提示、点按、日历渲染都看它）。
   */
  private dateEditable(): boolean {
    return this.recordId.length === 0;
  }

  /** 脏判定：保护文字、手写回填、归属、作者与完成状态等尚未保存的变化。 */
  private isDirty(): boolean {
    if (this.inkReturned || (this.loaded && (this.author !== this.originalAuthor || this.done !== this.originalDone)))
    {

      return true;
    }
    if (this.timelineId !== this.originalTimelineId || this.dueDate !== this.originalDueDate)
    {

      return true;
    }
    if (this.recordId.length === 0) {
      return this.title.trim().length > 0 || this.body.length > 0 || this.attachments.length > 0;
    }
    return this.contentChanged();
  }

  /** 选中日期：写表单、收起面板，并同步脏状态给返回守卫。 */
  private applyPickedDate(dateKey: string): void {
    if (this.dueDate && !validDueDate(dateKey, this.dueDate))
    {
      promptAction.showToast({ message: '开始日期不能晚于截止日期，请先调整或清除截止日期' });

      return;
    }
    this.formDate = dateKey;
    this.showDatePicker = false;
    this.notifyDirty();
    this.schedulePersist();
  }

  private applyDueDate(dateKey: string): void
  {
    if (!validDueDate(this.formDate, dateKey))
    {
      promptAction.showToast({ message: '请选择有效的截止日期，不能早于开始日期' });

      return;
    }
    this.dueDate = dateKey;
    this.showDuePicker = false;
    this.notifyDirty();
    this.schedulePersist();
  }

  private notifyDirty(): void {
    const dirty: boolean = this.isDirty();
    if (dirty === this.lastDirty) {
      return;
    }
    this.lastDirty = dirty;
    const handler: ((dirty: boolean) => void) | null = this.onDirtyChange;
    if (handler !== null) {
      handler(dirty);
    }
  }

  // ------------------------------------------------------------------ 草稿落盘

  /** 造一份当前表单的草稿快照。 */
  private buildDraft(now: number): EditorDraft {
    const draft: EditorDraft = {
      recordId: this.recordId,
      title: this.title,
      body: this.body,
      timelineId: this.timelineId,
      formDate: this.formDate,
      dueDate: this.dueDate === this.originalDueDate ? undefined : this.dueDate,
      writingKey: this.writingDraftKeyValue || undefined,
      inkReceipt: this.inkReceiptKey || undefined,
      savedAt: now
    };
    return draft;
  }

  /**
   * 输入变化后的落盘决策（去抖的唯一入口）。
   *
   * - 内容回到「与磁盘记录一致」→ 草稿没有意义，删本键；
   * - `shouldPersistDraft()` 说该写 → **立刻写**（换记录永远立刻写）；
   * - 否则排一次尾部写：保证**停手 ≤1s** 后磁盘上一定是最新内容，
   *   即「进程被杀最多丢 1s 输入」。
   */
  private schedulePersist(): void {
    const now: number = Date.now();
    const saved: EditorText = { title: this.originalTitle, body: this.originalBody };
    const current: EditorText = { title: this.title, body: this.body };
    if (!this.loaded)
    {
      return;
    }
    if (!this.inkReturned && !this.writingDraftKeyValue && !dirtyAgainst(saved, current) &&
      this.timelineId === this.originalTimelineId && this.dueDate === this.originalDueDate)
    {
      this.clearPersistTimer();
      this.forgetDraft(draftKey(this.recordId, this.defaultTimelineId, this.spaceId));
      this.lastPersistDraft = null;
      this.lastPersistAt = now;
      return;
    }
    const next: EditorDraft = this.buildDraft(now);
    if (shouldPersistDraft(this.lastPersistDraft, next, DRAFT_MIN_INTERVAL_MS, now)) {
      this.persistNow(next);
      return;
    }
    const elapsed: number = now - this.lastPersistAt;
    const delay: number = elapsed >= DRAFT_MIN_INTERVAL_MS ? DRAFT_MIN_INTERVAL_MS : DRAFT_MIN_INTERVAL_MS - elapsed;
    this.scheduleTrailingPersist(delay);
  }

  /** 排一次尾部落盘（同一时刻只留一个定时器，新输入会重置）。 */
  private scheduleTrailingPersist(delay: number): void {
    this.clearPersistTimer();
    const wait: number = delay > 0 ? delay : 0;
    const timer: number = setTimeout(() => {
      this.persistTimer = -1;
      this.persistNow(this.buildDraft(Date.now()));
    }, wait);
    this.persistTimer = timer;
  }

  /**
   * 立刻写盘（唯一落盘点）。
   *
   * 写失败**不许静默**：`draftError` 显示 danger 文案，但内存态（`this.title` / `this.body`）
   * 一个字都不动——用户还能继续编辑、还能保存，只是别急着退出。
   */
  private persistNow(draft: EditorDraft): void {
    this.clearPersistTimer();
    const key: string = draftKey(draft.recordId, this.defaultTimelineId, this.spaceId);
    this.lastPersistDraft = draft;
    this.lastPersistAt = draft.savedAt;
    try {
      draftStore.saveTextSync(key, serializeEditorDraft(draft));
      this.draftError = '';
    } catch (error) {
      this.draftError = `草稿保存失败：${describeError(error)}（正文仍在内存里，别退出）`;
    }
  }

  private clearPersistTimer(): void {
    if (this.persistTimer >= 0) {
      clearTimeout(this.persistTimer);
      this.persistTimer = -1;
    }
  }

  /** 删掉某把草稿键（磁盘 + 内存）；两处互不拖累，失败只留下「可恢复的旧草稿」。 */
  private forgetDraft(key: string): void {
    try {
      draftStore.removeTextSync(key);
    } catch (error) {
      // 删不掉只是多一份旧草稿，不会丢内容；不打扰用户
    }
    AppStorage.setOrCreate<string>(key, '');
  }

  /**
   * 用户点「丢弃草稿」：删键 + 把表单退回保存态。
   *
   * 已有记录重读磁盘记录；新建记录清空标题/正文（作者、手迹附件保留——那是手写板已经
   * 落盘的工作，不做连带销毁）。之后内容与保存态一致，不会立刻被重新写成草稿。
   */
  private discardDraft(): void {
    this.clearPersistTimer();
    this.dismissInk(this.inkReturned || this.writingDraftKeyValue.length > 0);
    this.forgetDraft(draftKey(this.recordId, this.defaultTimelineId, this.spaceId));
    this.draftHint = '';
    this.draftError = '';
    this.lastPersistDraft = null;
    this.lastPersistAt = 0;
    this.needsTitle = false;
    this.showDuePicker = false;
    this.dueDate = this.originalDueDate;
    if (this.recordId.length > 0 && this.loaded) {
      this.loadRecord();
    } else {
      this.title = '';
      this.body = '';
      this.inkDocument = '';
      this.pageObjectsJson = '';
      this.ocrText = '';
      this.attachments = [];
      this.timelineId = this.defaultTimelineId;
    }
    this.notifyDirty();
  }

  /**
   * 手写草稿按空间区分。已有记录使用记录标识，新建使用本编辑器实例内稳定的 new-<时间戳>。
   *
   * 必须显式传参：手写板 `resolveDraftKey()` 拿不到路由参数时会回退到固定 'default' 键，
   * 于是上一张记录（或上一次验收）遗留下来的页数/笔迹会被当成草稿恢复进新记录 ——
   * 真机「插页后 2/3 而非 2/2」的根因。用实例字段而非 AppStorage：退出手写板再进来
   * （编辑器实例未换）仍恢复同一份；每新建一张记录字段重新分配，绝不复用旧页数。
   */
  private writingDraftKey(): string
  {
    if (this.recordId.length > 0)
    {

      return spaceDraftKey(this.recordId, this.spaceId);
    }
    if (this.writingDraftKeyValue.length === 0)
    {
      this.writingDraftKeyValue = `new-${Date.now().toString()}`;
    }

    return spaceDraftKey(this.writingDraftKeyValue, this.spaceId);
  }

  private openWritingBoard(): void {
    const route = handwritingPageRoute();
    if (route.length === 0) {
      promptAction.showToast({ message: '当前平台不支持手写板' });
      return;
    }
    // 记录日期透传给手写板：决定共享媒体落在 `timeline/<日期>/media/`（页截图与插图的媒体都跟着这条记录）。
    // 已有记录必须用**记录自己的日期**（`formDate` 由原 `ts` 派生），不能用首页选中的 `defaultDate`：
    // 传错日期会把媒体写进别的日目录，别的设备按记录日期推导路径时找不到这些字节。
    const dateParam: string = parseDateKey(this.formDate) !== null
      ? this.formDate
      : (parseDateKey(this.defaultDate) !== null ? this.defaultDate : localDateKey(new Date()));
    const params: Record<string, string> = {
      'date': dateParam, 'draftKey': this.writingDraftKey(),
      'sourceDate': this.originalTs ? resolveRecordDate(this.originalTs) : dateParam
    };
    if (!this.loaded || this.saving)
    {
      promptAction.showToast({ message: '日程还在准备，请稍后再试' });

      return;
    }
    try
    {
      const source = editableSource(this.inkDocument, this.pageObjectsJson, this.writingDraftKey());

      AppStorage.setOrCreate<string>('handwriting.savedDraft', '');
      AppStorage.setOrCreate<string>('handwriting.autosave', '');
      AppStorage.setOrCreate<string>('handwriting.owner', sanitizeDraftKey(this.writingDraftKey()));
      AppStorage.setOrCreate<string>('handwriting.sourceDraft', source);
    }
    catch
    {
      promptAction.showToast({ message: '手写页无法安全打开，原图和笔迹已保留' });

      return;
    }
    this.persistNow(this.buildDraft(Date.now()));
    router.pushUrl({ url: route, params: params }).catch((error: Error) => {
      promptAction.showToast({ message: `打开手写板失败：${describeError(error)}` });
    });
  }

  /** 用户直接退出手写板时，未确认的新修改只随日程编号转存到本机，绝不加入共享记录。 */
  private preserveLocalWriting(id: string): boolean
  {
    const key: string = this.writingDraftKey();
    const text: string = draftStore.readDraftSync(key);

    if (!text || (this.inkReturned && matchesDraft(text, key, this.inkDocument, this.pageObjectsJson)))
    {

      return false;
    }
    if (!this.recordId)
    {
      const target: string = spaceDraftKey(id, this.spaceId);

      if (draftStore.hasDraft(target))
      {
        throw new Error('日程编号已有本机草稿，请重新保存');
      }
      draftStore.saveDraftSync(target, text);
    }

    return true;
  }

  private save(): void {
    if (this.saving) {
      return;
    }
    const title = this.title.trim();
    if (title.length === 0) {
      this.needsTitle = true;
      promptAction.showToast({ message: '请先填写标题' });
      return;
    }
    if (!this.loaded || !scheduleStore.isReady())
    {
      promptAction.showToast({ message: '存储尚未就绪，请稍后重试' });
      return;
    }
    // 日期计划先算：新建所选日期非法在这里就被拦下，一条记录都不写；
    // 已有记录固定原 ts 的日期，只做同日升级，chosenDate 不参与。
    const plan: SaveTsPlan = resolveSaveTs(this.originalTs, this.formDate, new Date());
    if (!plan.ok) {
      promptAction.showToast({ message: plan.reason, duration: toastMsFor(true) });
      return;
    }
    if (this.dueDate && !validDueDate(plan.ts.slice(0, 10), this.dueDate))
    {
      promptAction.showToast({ message: '请选择有效的截止日期，不能早于开始日期', duration: toastMsFor(true) });

      return;
    }
    const changed = this.contentChanged();
    const record: ScheduleRecord = {
      id: this.recordId.length > 0 ? this.recordId : newRecordId(),
      // ts 由 plan 决定：新建落在所选日期；已有记录保持原日期并严格更晚（同日升级）
      ts: plan.ts,
      title: title,
      body: this.body,
      author: this.author.trim().length > 0 ? this.author.trim() : '我',
      done: this.done,
      ai_processed: changed ? false : this.originalAiProcessed
    };
    if (this.spaceId !== DEFAULT_SPACE)
    {
      record.spaceId = this.spaceId;
    }
    if (this.timelineId.length > 0 || this.originalTimelineId.length > 0)
    {
      record.timelineId = this.timelineId;
    }
    if (this.dueDate || this.originalDueDate)
    {
      record.dueDate = this.dueDate;
    }
    if (this.ocrText.length > 0) {
      record.ocr_text = this.ocrText;
    }
    if (this.attachments.length > 0) {
      record.attachments = this.attachments.slice();
    }
    // 手写板插入的对象（框/图片/表格，v2 按页文档）；只在有内容时写，别给旧记录塞空串
    if (this.pageObjectsJson.length > 0) {
      record.pageObjects = this.pageObjectsJson;
    }
    if (this.inkDocument)
    {
      record.inkDocument = this.inkDocument;
    }
    if (!changed && this.originalAiStructured.length > 0) {
      record.ai_structured = this.originalAiStructured;
    }
    const ocrTime =
      this.originalOcrTime.length > 0 ? this.originalOcrTime : (this.ocrText.length > 0 ? nowIso() : '');
    if (ocrTime.length > 0) {
      record.ocr_time = ocrTime;
    }
    let keepLocal: boolean = false;

    this.saving = true;
    try
    {
      if (this.recordId)
      {
        const current = timelineStore.findById(this.recordId) ?? scheduleStore.findByIdAny(this.recordId);

        if (!current || spaceOf(current) !== this.spaceId || current.ts !== this.originalTs)
        {
          throw new Error('日程已更新或移至其他空间，请返回列表刷新后再编辑');
        }
        if (record.done && current.done && current.completedDate !== undefined)
        {
          record.completedDate = current.completedDate;
        }
      }
      if (this.timelineId && (!this.recordId || this.timelineId !== this.originalTimelineId))
      {
        const groups: TimelineGroup[] = timelineGroups.list(this.spaceId);

        if (!groups.some((group: TimelineGroup): boolean => group.id === this.timelineId))
        {
          throw new Error('当前空间中没有这条时间线，请重新选择或取消关联');
        }
      }
      if (this.inkReturned && this.inkDocument)
      {
        attachmentStore.publishInk(plan.ts.slice(0, 10), inkMedia(this.inkDocument));
      }
      if (this.inkReturned || this.writingDraftKeyValue)
      {
        keepLocal = this.preserveLocalWriting(record.id);
      }
      recordWriter.writeRecord(record, this.originalDone);
    } catch (error) {
      if (keepLocal && !this.recordId)
      {
        try
        {
          draftStore.deleteDraftSync(spaceDraftKey(record.id, this.spaceId));
        }
        catch
        {
          this.draftError = '本机另有一份待清理的手写副本，原稿仍保留。';
        }
      }
      this.saving = false;
      promptAction.showToast({ message: `保存失败：${describeError(error)}`, duration: toastMsFor(true) });
      return;
    }
    this.saving = false;
    if (this.inkReturned || this.writingDraftKeyValue)
    {
      this.dismissInk(!keepLocal || !this.recordId);
    }
    this.originalAuthor = this.author;
    this.originalDone = this.done;
    this.inkReturned = false;
    this.needsTitle = false;
    this.originalTitle = title;
    this.originalBody = this.body;
    this.originalTimelineId = this.timelineId;
    this.originalDueDate = this.dueDate;
    this.originalTs = record.ts;
    this.showDatePicker = false;
    this.showDuePicker = false;
    this.lastDirty = false;
    // 保存成功 = 磁盘记录已是权威内容：清掉本记录的草稿键与「已恢复…」提示
    this.clearPersistTimer();
    this.forgetDraft(draftKey(this.recordId, this.defaultTimelineId, this.spaceId));
    this.draftHint = '';
    this.draftError = '';
    this.lastPersistDraft = null;
    this.lastPersistAt = Date.now();
    const dirtyHandler: ((dirty: boolean) => void) | null = this.onDirtyChange;
    if (dirtyHandler !== null) {
      dirtyHandler(false);
    }
    // 只弹一次成功提示：内容变更时说明待 AI 整理，日期固定不再有改期提示分支。
    const savedMessage: string = keepLocal ? '已保存日程，另有本机手写草稿，可重新进入手写板继续。' :
      (changed ? '已保存（待 AI 整理）' : '已保存');
    promptAction.showToast({ message: savedMessage });
    // 一次性「保存返回」标记：必须在 onSaved（它会 router.back() 触发首页 onPageShow）之前写好，
    // 首页读到就只做局部刷新（reload + 单行对账），不再跑全量对账 / 重读汇总 / 推进 paneTick。
    AppStorage.setOrCreate<string>(SAVED_MARKER_KEY, encodeSavedMarker(this.savedMarkerOf(record)));
    this.onSaved(record);
  }

  /**
   * 构造一次性「保存返回」标记。
   *
   * `date` 必须按 `ts` 算（`resolveRecordDate(record.ts)`）：新建记录的日期由用户任选
   * （`defaultDate` 只是默认值，首页 `selectedDate` 也可能与它不同），编辑已有记录则永远是
   * 原日期；只有 `ts` 同时是「分片键」和「首页该显示哪一天」的权威来源。拿 `defaultDate` /
   * `selectedDate` 猜会让首页把别的日期的保存误判成当前列表该出现的记录。
   */
  private savedMarkerOf(record: ScheduleRecord): SavedMarker {
    const marker: SavedMarker = {
      id: record.id,
      date: resolveRecordDate(record.ts),
      ts: record.ts,
      done: record.done
    };
    return marker;
  }

  // ------------------------------------------------------------------ UI

  @Builder
  FieldLabel(text: string) {
    Text(text)
      .fontSize(TYPE.label)
      .fontWeight(FontWeight.Medium)
      .lineHeight(LEADING.label)
      .fontColor($r('app.color.text_primary'))
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  @Builder
  DueDateField()
  {
    Column({ space: SPACING.xs })
    {
      Row({ space: SPACING.xs })
      {
        Row({ space: SPACING.sm })
        {
          Text('截止日期')
            .fontSize(FONT.caption)
            .fontColor($r('app.color.text_secondary'))
          Text(this.dueDate || '未设置')
            .layoutWeight(1)
            .fontSize(FONT.body)
            .fontColor(this.dueDate ? $r('app.color.text_primary') : $r('app.color.text_secondary'))
          Text(this.showDuePicker ? '收起' : '选择')
            .fontSize(FONT.caption)
            .fontColor($r('app.color.brand'))
        }
        .layoutWeight(1)
        .constraintSize({ minHeight: TOUCH_MIN })
        .accessibilityGroup(true)
        .accessibilityText('截止日期，' + (this.dueDate || '未设置') + (this.showDuePicker ? '，收起' : '，选择'))
        .onClick(() =>
        {
          this.showDatePicker = false;
          this.showTimelines = false;
          this.showDuePicker = !this.showDuePicker;
        })
        if (this.dueDate)
        {
          Text('清除')
            .fontSize(FONT.caption)
            .fontColor($r('app.color.brand'))
            .constraintSize({ minHeight: TOUCH_MIN, minWidth: TOUCH_MIN })
            .textAlign(TextAlign.Center)
            .accessibilityText('清除截止日期')
            .onClick(() => this.applyDueDate(''))
        }
      }
      .width('100%')
      if (!validDueDate(this.formDate, this.dueDate))
      {
        Text('截止日期无效或早于开始日期，请重新选择或清除')
          .fontSize(FONT.caption)
          .fontColor($r('app.color.danger'))
          .width('100%')
      }
      if (this.showDuePicker)
      {
        MonthCalendar({
          value: this.dueDate || this.formDate,
          todayKey: localDateKey(new Date()),
          onPick: (dateKey: string): void => this.applyDueDate(dateKey),
          onClose: (): void =>
          {
            this.showDuePicker = false;
          }
        })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  private refreshTimelines(): void
  {
    try
    {
      this.groups = timelineGroups.list(this.spaceId);
    }
    catch (error)
    {
      this.groups = [];
      promptAction.showToast({ message: describeError(error), duration: toastMsFor(true) });
    }
  }

  private selectTimeline(id: string): void
  {
    this.timelineId = id;
    this.showTimelines = false;
    this.refreshTimelines();
    this.notifyDirty();
    this.schedulePersist();
  }

  @Builder
  TimelineField()
  {
    Column({ space: SPACING.xs })
    {
      Row({ space: SPACING.sm })
      {
        Text('时间线（选填）')
          .fontSize(FONT.caption)
          .fontColor($r('app.color.text_secondary'))
        Text(timelineLabel(this.groups, this.timelineId))
          .layoutWeight(1)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontSize(FONT.body)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.timelineId.length > 0 ? $r('app.color.timeline') : $r('app.color.text_secondary'))
        Text(this.showTimelines ? '收起' : '选择')
          .fontSize(FONT.body)
          .fontColor($r('app.color.timeline'))
      }
      .constraintSize({ minHeight: TOUCH_MIN })
      .padding({ left: SPACING.md, right: SPACING.md })
      .backgroundColor(this.timelineId.length > 0 ? $r('app.color.timeline_soft') : $r('app.color.field_fill'))
      .borderRadius(CORNER.control)
      .accessibilityGroup(true)
      .accessibilityText('时间线，' + timelineLabel(this.groups, this.timelineId) + (this.showTimelines ? '，收起' : '，选择'))
      .width('100%')
      .onClick(() =>
      {
        this.showTimelines = !this.showTimelines;
        if (this.showTimelines)
        {
          this.showDatePicker = false;
          this.showDuePicker = false;
          this.refreshTimelines();
        }
      })
      if (this.showTimelines)
      {
        Column()
        {
          TimelineChooser({
            spaceId: this.spaceId,
            groups: this.groups,
            selectedId: this.timelineId,
            allowClear: true,
            onSelect: (id: string): void => this.selectTimeline(id)
          })
        }
        .width('100%')
        .height(292)
      }
    }
    .width('100%')
  }

  private inkHint(): string
  {
    if (!this.inkDocument && this.attachments.length > 0)
    {

      return '原图会保留，新手写页可继续编辑。';
    }

    return this.title.trim().length > 0 ? '保存手写时一并保存日程，识别文字可选。' : '可以先写，返回后补填标题再保存。';
  }

  @Builder
  WritingEntry() {
    if (this.handwritingAvailable) {
      Text(this.inkDocument.length > 0 ? '继续手写' : '打开手写板')
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.brand'))
        .height(TOUCH_MIN)
        .padding({ left: SPACING.md, right: SPACING.md })
        .textAlign(TextAlign.Center)
        .fontWeight(FontWeight.Medium)
        .backgroundColor($r('app.color.brand_soft'))
        .borderRadius(CORNER.control)
        .accessibilityText(this.inkDocument.length > 0 ? '继续编辑已有手写页' : '打开手写板，保存后返回日程')
        .onClick(() => this.openWritingBoard())
    }
  }

  @Builder
  AttachmentPreview() {
    Column({ space: SPACING.sm }) {
      // 用户报的「完成后编辑页没有任何反馈」：这里明确写「媒体 N 项」（不是附件 N 个）
      // 用「项」而不是「页」：附件里除了页截图，还可能有一条记录里的插入图片（mod-app-inserted-image-media）。
      Text(`媒体 ${this.attachments.length} 项`)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      List({ space: SPACING.sm }) {
        ForEach(
          this.attachments,
          (item: Attachment, index: number) => {
            ListItem() {
              Column({ space: SPACING.xs }) {
                if (this.showAttachmentPlaceholder(index)) {
                  // 已知缺媒体（或解析完仍没有 URI）：诚实占位（契约 §5 P1-5「绝不显示破图」）。
                  // 有类型化原因时点一下把原因说出来；解析完仍无原因时只说占位标题，不编原因。
                  Column() {
                    Text(MEDIA_PLACEHOLDER)
                      .fontSize(FONT.caption)
                      .lineHeight(LINE_HEIGHT.caption)
                      .fontColor($r('app.color.text_secondary'))
                      .textAlign(TextAlign.Center)
                  }
                  .width(THUMB)
                  .height(THUMB)
                  .justifyContent(FlexAlign.Center)
                  .backgroundColor($r('app.color.page_background'))
                  .borderRadius(RADIUS.none)
                  .onClick(() => {
                    const reason: string = this.attachmentReasonAt(index);
                    promptAction.showToast({
                      message: reason.length > 0 ? mediaPlaceholderLineOf(reason) : MEDIA_PLACEHOLDER,
                      duration: toastMsFor(false)
                    });
                  })
                } else if (this.showAttachmentImage(index)) {
                  Image(this.attachmentUriAt(index))
                    .width(THUMB)
                    .height(THUMB)
                    .borderRadius(RADIUS.none)
                    .objectFit(ImageFit.Cover)
                    .backgroundColor($r('app.color.page_background'))
                }
                Text(`第 ${item.pageIndex + 1} 页`)
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
              }
            }
          },
          (item: Attachment) => `${item.sha256}|${item.pageIndex}`
        )
      }
      .listDirection(Axis.Horizontal)
      .height(THUMB + 32)
      .width('100%')
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  /**
   * 草稿状态条（编辑器顶部）。
   *
   * - 有可恢复草稿：灰字说明「已恢复 N 分钟前未保存的草稿」+「丢弃草稿」（ghost）；
   * - 写盘失败：danger 文案，明确说「正文仍在内存里，别退出」。
   *
   * 两条都为空时整块不渲染（不占高度）。
   */
  @Builder
  DraftStatus() {
    if (this.draftHint.length > 0) {
      Row({ space: SPACING.sm }) {
        Text(this.draftHint)
          .fontSize(FONT.caption)
          .lineHeight(LINE_HEIGHT.caption)
          .fontColor($r('app.color.text_secondary'))
          .layoutWeight(1)
          .textAlign(TextAlign.Start)
        ActionButton({
          label: '丢弃草稿',
          variant: 'ghost',
          block: false,
          onTap: () => {
            this.discardDraft();
          }
        })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    if (this.draftError.length > 0) {
      Text(this.draftError)
        .fontSize(FONT.caption)
        .lineHeight(LINE_HEIGHT.caption)
        .fontColor($r('app.color.danger'))
        .width('100%')
        .textAlign(TextAlign.Start)
    }
  }

  build() {
    Column() {
      Scroll() {
        Column({ space: SPACING.lg }) {
          // 顶部草稿提示：恢复提示（灰字 + 「丢弃草稿」）/ 写盘失败（danger 文案）
          this.DraftStatus()

          Column({ space: SPACING.md })
          {
            Column({ space: SPACING.xs }) {
              this.FieldLabel('标题 · 必填')
              TextInput({ text: this.title, placeholder: '例如：周三项目周会' })
                .width('100%')
                .height(INPUT_HEIGHT + SPACING.sm)
                .fontSize(TYPE.heading)
                .fontWeight(FontWeight.Medium)
                .accessibilityText('日程标题，必填')
                .backgroundColor($r('app.color.field_fill'))
                .fontColor($r('app.color.text_primary'))
                .placeholderColor($r('app.color.text_secondary'))
                .borderRadius(CORNER.control)
                .padding(SPACING.md)
                // 纯组件属性、零新 API：仅「新建且标题未被草稿填入」时自动聚焦。
                // 不用 focusControl.requestFocus / getUIContext()——本机无 DevEco/SDK，无法验证新增 import。
                .defaultFocus(this.autoFocusTitle && this.recordId.length === 0 && this.title.trim().length === 0)
                .onChange((value: string) => {
                  this.title = value;
                  this.needsTitle = this.needsTitle && value.trim().length === 0;
                  this.notifyDirty();
                  this.schedulePersist();
                })
              if (this.needsTitle)
              {
                Text('请填写标题，已输入的内容会保留在这里。')
                  .fontSize(TYPE.meta)
                  .fontColor($r('app.color.danger'))
                  .lineHeight(LEADING.meta)
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)

            // 日期：仅新建可点整行展开日历（选项写进 formDate → ts）；已有记录只读，点行无动作
            Column({ space: SPACING.xs }) {
              Row({ space: SPACING.sm }) {
                Text('开始日期')
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
                Text(this.formDate)
                  .fontSize(FONT.body)
                  .lineHeight(LINE_HEIGHT.body)
                  .fontColor($r('app.color.text_primary'))
                Blank()
                if (this.dateEditable()) {
                  Text(this.showDatePicker ? '收起' : '选择')
                    .fontSize(FONT.caption)
                    .lineHeight(LINE_HEIGHT.caption)
                    .fontColor($r('app.color.brand'))
                }
              }
              .width('100%')
              .height(TOUCH_MIN)
              .alignItems(VerticalAlign.Center)
              .accessibilityGroup(true)
              .accessibilityText('开始日期 ' + this.formDate + (this.dateEditable() ? '，选择日期' : '，只读'))
              .onClick(() => {
                if (!this.dateEditable()) {
                  return;
                }
                this.showDuePicker = false;
                this.showTimelines = false;
                this.showDatePicker = !this.showDatePicker;
              })

              if (!this.dateEditable()) {
                Text('创建时选定，不可改')
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .textAlign(TextAlign.Start)
              }

              if (this.dateEditable() && this.showDatePicker) {
                MonthCalendar({
                  value: this.formDate,
                  todayKey: localDateKey(new Date()),
                  onPick: (dateKey: string): void => this.applyPickedDate(dateKey),
                  onClose: (): void => {
                    this.showDatePicker = false;
                  }
                })
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            this.DueDateField()
            this.TimelineField()
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(SPACING.md)
          .backgroundColor($r('app.color.surface'))
          .borderRadius(CORNER.panel)

          Column({ space: SPACING.md })
          {
            Column({ space: SPACING.xs }) {
              Row({ space: SPACING.sm }) {
                Text('正文')
                  .fontSize(TYPE.section)
                  .fontWeight(FontWeight.Medium)
                  .lineHeight(LEADING.section)
                  .fontColor($r('app.color.text_primary'))
                if (this.attachments.length > 0)
                {
                  Text(`媒体 ${this.attachments.length} 项`)
                    .fontSize(TYPE.meta)
                    .fontColor($r('app.color.accent'))
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1)
                }
                else
                {
                  Blank()
                }
                this.WritingEntry()
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)

              if (this.inkReturned)
              {
                Text('手写内容已加入，保存后可在详情中查看。')
                  .fontSize(TYPE.meta)
                  .fontColor($r('app.color.accent'))
                  .lineHeight(LEADING.meta)
              }
              else if (this.handwritingAvailable)
              {
                Text(this.inkHint())
                  .fontSize(TYPE.meta)
                  .lineHeight(LEADING.meta)
                  .fontColor($r('app.color.text_secondary'))
              }
              TextArea({ text: this.body, placeholder: this.handwritingAvailable ? '记录内容，也可用手写板补充' : '记录内容' })
                .width('100%')
                .height(BODY_HEIGHT)
                .lineHeight(LEADING.body)
                .accessibilityText('日程正文')
                .fontSize(FONT.body)
                .backgroundColor($r('app.color.field_fill'))
                .fontColor($r('app.color.text_primary'))
                .placeholderColor($r('app.color.text_secondary'))
                .borderRadius(CORNER.control)
                .padding(SPACING.md)
                .onChange((value: string) => {
                  this.body = value;
                  this.notifyDirty();
                  this.schedulePersist();
                })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            if (this.attachments.length > 0)
            {
              this.AttachmentPreview()
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(SPACING.md)
          .backgroundColor($r('app.color.surface'))
          .borderRadius(CORNER.panel)

          Column({ space: SPACING.md })
          {
            Column({ space: SPACING.xs }) {
              this.FieldLabel('记录者')
              TextInput({ text: this.author, placeholder: '记录者姓名' })
                .width('100%')
                .height(INPUT_HEIGHT)
                .fontSize(FONT.body)
                .backgroundColor($r('app.color.field_fill'))
                .fontColor($r('app.color.text_primary'))
                .placeholderColor($r('app.color.text_secondary'))
                .borderRadius(CORNER.control)
                .padding(SPACING.md)
                .onChange((value: string) => {
                  this.author = value;
                  this.notifyDirty();
                })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)

            Row({ space: SPACING.sm }) {
              Text('完成情况')
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_secondary'))
              Blank()
              Text(this.done ? '已完成' : '未完成')
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_primary'))
              Toggle({ type: ToggleType.Switch, isOn: this.done })
                .selectedColor($r('app.color.brand_solid'))
                .accessibilityText(this.done ? '日程已完成' : '日程未完成')
                .onChange((isOn: boolean) => {
                  this.done = isOn;
                  this.notifyDirty();
                })
            }
            .width('100%')
            .constraintSize({ minHeight: TOUCH_MIN + SPACING.sm })
            .alignItems(VerticalAlign.Center)
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(SPACING.md)
          .backgroundColor($r('app.color.surface'))
          .borderRadius(CORNER.panel)

          if (this.contentChanged() && this.originalAiProcessed) {
            Text('保存修改后，可重新生成 AI 汇总。')
              .fontSize(FONT.caption)
              .lineHeight(LINE_HEIGHT.caption)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
              .textAlign(TextAlign.Start)
          }

          if (this.statusText.length > 0) {
            // 初始化失败 / 记录不存在：行内错误条（原因 + 下一步），给「重试」出口
            StateView({
              kind: 'error',
              title: this.statusTitle(),
              detail: this.statusText,
              retryLabel: '重试',
              compact: true,
              onRetry: () => {
                this.retryLoad();
              }
            })
          } else if (!this.ready) {
            // 正在等存储就绪：行内加载态（与错误态共用同一套三态视觉）
            StateView({ kind: 'loading', title: loadingText('存储'), compact: true })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: SPACING.lg })
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Auto)
      .align(Alignment.TopStart)

      Row({ space: SPACING.md }) {
        if (this.onCancel !== null) {
          Button('取消')
            .height(PRIMARY_HEIGHT)
            .fontSize(FONT.body)
            .backgroundColor($r('app.color.control_fill'))
            .fontColor($r('app.color.text_primary'))
            .borderRadius(CORNER.control)
            .onClick(() => {
              const handler: (() => void) | null = this.onCancel;
              if (handler !== null) {
                handler();
              }
            })
        }
        Button(this.recordId.length > 0 ? '保存修改' : '保存日程')
          .layoutWeight(1)
          .height(PRIMARY_HEIGHT)
          .fontSize(FONT.body)
          .fontWeight(FontWeight.Medium)
          .backgroundColor($r('app.color.brand_solid'))
          .fontColor($r('app.color.text_inverse'))
          .borderRadius(CORNER.control)
          .enabled(!this.saving)
          .onClick(() => this.save())
      }
      .width('100%')
      .padding({ top: SPACING.sm, bottom: SPACING.xs })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
