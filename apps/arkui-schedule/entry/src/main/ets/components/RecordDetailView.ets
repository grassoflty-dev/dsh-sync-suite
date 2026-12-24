/**
 * 日程详情视图（可嵌入 Detail 页，也可作为首页横屏主从布局的右栏）。
 *
 * 入参是**记录 id** 而不是记录对象：组件自己从 `scheduleStore` 读，容器在保存/返回后用
 * `refreshTick` 加一触发重读；记录不存在 → 渲染空态（被删/换日期后自然回空态）。
 *
 * 契约：BRIEF §3.2（`ocr_text` 保留原始识别结果不被覆盖）、§3.5、`docs/CONTRACT.md` §3.4。
 * - 保存 AI 文本时**不改变记录日期**：ts 取「原日期 + 当前时钟」，记录留在原 `YYYY-MM-DD.jsonl`，
 *   同时 ts 严格变大，`foldById` 稳定取新值；
 * - 截图预览用沙箱文件 URI 交给 `Image()`；共享层禁止引用 `@kit.ImageKit` / PixelMap（validate 规则 4）。
 */
import { promptAction } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { formatClock, nextTsSameDate, nowIso } from '../common/date';
import { recordDateKey } from '../model/jsonl';
import { validDueDate } from '../model/scheduleRange';
import { buildAiPayload } from '../model/aiPayload';
import type { Attachment, CompletionChange, ScheduleRecord } from '../model/types';
import { cloneRecord } from '../model/types';
import { describeError, scheduleStore } from '../services/scheduleStore';
// mod-app-record-open-v2：v2 时间线是唯一写入路径，详情页必须先从它读记录，再退回 v1 设备目录。
import { timelineStore } from '../services/timelineStore';
import { recordWriter } from '../services/recordWriter';
import { settingsStore } from '../services/settingsStore';
import { attachmentStore } from '../services/attachmentStore';
import { MEDIA_PLACEHOLDER, mediaPlaceholderLineOf } from '../model/mediaView';
import type { MediaViewState } from '../model/mediaView';
import { deviceTimeZone, summarize } from '../services/deepseek';
import { loadingText, toastMsFor } from '../common/copy';
import { DIVIDER, FONT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { StateView } from './StateView';
import { DEFAULT_SPACE, spaceOf } from '../model/timelineGroups';
import { timelineGroups } from '../services/timelineGroups';
import { timelineLabel } from './TimelineChooser';

const PRIMARY_HEIGHT: number = 48;
const THUMB: number = 88;
const AI_TEXT_HEIGHT: number = 160;

@Component
export struct RecordDetailView {
  /** 要展示的记录 id；空串 = 空态（「从左侧选一条日程查看」）。 */
  @Prop spaceId: string = DEFAULT_SPACE;
  @Prop recordId: string = '';
  /** 容器在保存/切页后 +1，触发重新读记录。 */
  @Prop @Watch('onRefreshTick') refreshTick: number = 0;
  @Prop @Watch('onListCompletion') listCompletion: CompletionChange = { id: '', done: false, ts: '' };
  /** 「编辑」动作：由容器决定（跳页面或切右栏）；为 null 时不渲染该按钮。 */
  onEdit: (() => void) | null = null;
  /** 「AI 整理」动作：默认组件内直接跑；容器传了就交给容器。 */
  onAi: (() => void) | null = null;
  /** 删除动作：当前应用没有删除语义（契约无墓碑字段），传 null 时不渲染。 */
  onDelete: (() => void) | null = null;

  @State title: string = '';
  @State timelineName: string = '';
  @State dueDate: string = '';
  @State ts: string = '';
  @State author: string = '';
  @State done: boolean = false;
  @State body: string = '';
  @State ocrText: string = '';
  @State aiText: string = '';
  @State attachments: Attachment[] = [];
  @State previewSha: string = '';
  /** 与 `attachments` 等长的图片 URI：可读才有值（缺媒体时为空串，见 `resolveImages`）。 */
  @State imageUris: string[] = [];
  /** 与 `attachments` 等长的类型化原因：空串 = 可读；非空 = 缺媒体（`MEDIA_REASON_*`）。 */
  @State imageReasons: string[] = [];
  /**
   * 第一轮解析是否已完成。**首帧（false）不渲染任何占位**：那时还不知道有没有图，
   * 直接写「媒体待迁移」是假消息（REVIEW-b30-r2 N1）；解析完仍没有 URI 才显示占位。
   */
  @State mediaResolved: boolean = false;
  /** 大图预览用的 URI（解压后可能不是散图路径）。 */
  @State previewUri: string = '';
  @State statusText: string = '';
  @State loaded: boolean = false;
  @State aiBusy: boolean = false;
  private raw: ScheduleRecord | null = null;

  aboutToAppear(): void {
    this.bootstrap();
  }

  /** 存储可能尚未初始化（深链/冷启动直达详情）：先确保就绪再读。 */
  private async bootstrap(): Promise<void> {
    if (!scheduleStore.isReady()) {
      try {
        await scheduleStore.ensureReady(getContext(this) as common.UIAbilityContext);
      } catch (error) {
        this.statusText = `存储初始化失败：${describeError(error)}`;
        this.loaded = false;
        return;
      }
    }
    this.load();
  }

  /** 容器刷新（保存 / 切选中行）时重读。 */
  onRefreshTick(): void {
    this.load();
  }

  /** 列表勾选时只更新当前详情的完成状态及保存基线，保留尚未保存的 AI 文本。 */
  onListCompletion(): void
  {
    const change: CompletionChange = this.listCompletion;
    const base: ScheduleRecord | null = this.raw;

    if (base === null || base.id !== change.id || this.recordId !== change.id)
    {

      return;
    }
    base.ts = change.ts;
    base.done = change.done;
    base.completedDate = change.completedDate;
    this.ts = change.ts;
    this.done = change.done;
  }

  /**
   * 三态里的「重试」：先清掉错误文案，再重跑一次「确保存储就绪 → 读取记录」。
   *
   * 重跑走 `bootstrap()` 而不是只 `load()`：失败可能发生在 `ensureReady`（深链/冷启动直达详情），
   * 只重读记录会在存储尚未就绪时立刻再失败一次。
   */
  private retryLoad(): void {
    this.statusText = '';
    this.bootstrap();
  }

  /** 错误标题：取 `statusText` 里冒号前那半句（「存储初始化失败」「记录不存在」…），取不到给通用标题。 */
  private statusTitle(): string {
    const cut: number = this.statusText.indexOf('：');
    if (cut > 0) {
      return this.statusText.slice(0, cut);
    }
    return '读取失败';
  }

  private load(): void {
    this.previewSha = '';
    if (this.recordId.length === 0) {
      this.raw = null;
      this.loaded = false;
      this.statusText = '';
      return;
    }
    if (!scheduleStore.isReady()) {
      this.raw = null;
      this.loaded = false;
      this.statusText = '存储尚未就绪';
      return;
    }
    let record: ScheduleRecord | null = null;
    try {
      // v2 优先（本机与**其他设备**的记录都只在 timeline/**），查不到才退回 v1 设备目录兼容查询。
      // 旧实现只查 v1，导致任何 v2 记录的详情页都报「记录不存在」，手迹自然也无从显示。
      record = timelineStore.findById(this.recordId);
      if (record === null) {
        record = scheduleStore.findByIdAny(this.recordId);
      }
      if (record && spaceOf(record) !== this.spaceId)
      {
        record = null;
      }
    } catch (error) {
      this.raw = null;
      this.loaded = false;
      this.statusText = `读取记录失败：${describeError(error)}`;
      return;
    }
    if (record === null)
    {
      this.raw = null;
      this.loaded = false;
      this.statusText = '记录不存在：可能已被其他设备改写';
      return;
    }
    this.raw = record;
    this.title = record.title;
    this.timelineName = '';
    if (record.timelineId)
    {
      try
      {
        this.timelineName = timelineLabel(timelineGroups.list(this.spaceId), record.timelineId);
      }
      catch (error)
      {
        this.timelineName = '时间线暂不可用';
      }
    }
    this.ts = record.ts;
    this.dueDate = typeof record.dueDate === 'string' ? record.dueDate : '';
    this.author = record.author;
    this.done = record.done;
    this.body = record.body;
    this.ocrText = record.ocr_text === undefined ? '' : record.ocr_text;
    this.aiText = record.ai_structured === undefined ? '' : record.ai_structured;
    this.attachments = record.attachments === undefined ? [] : record.attachments;
    this.loaded = true;
    this.statusText = '';
    // 解析是异步的、且失败必须只影响占位（不影响「记录已载入」）：确认 rejection 不会变成浮空错误
    this.resolveImages().catch((error: Error) => {
      console.info(`[hw] resolve media failed: ${describeError(error)}`);
      this.mediaResolved = true;
    });
  }

  /**
   * 解析每页媒体（`mod-app-media-missing-honest`）：走 `openMedia()`，**失败不渲染图片**。
   *
   * 旧实现先给一个 `attachmentUri(sha)`（`devices/<id>/attachments/<sha>.png`，v2 起没有任何写入方）
   * 当种子，失败就保持那个 URI —— 于是缺媒体的记录显示破图，而契约 §5 P1-5 要求显示
   * 类型化占位 `媒体待迁移`（REVIEW-b25 §C P2-3）。现在：可读才写 URI，不可读写类型化原因，
   * 由 `AttachmentStrip()` 渲染占位并通过点击把原因说出来。
   */
  private async resolveImages(): Promise<void>
  {
    const base = this.raw;
    const uris: string[] = [];
    const reasons: string[] = [];
    const day: string = recordDateKey(this.ts);

    this.mediaResolved = false;
    // 先清空上一轮结果（与编辑页同一形状）：否则重载/换记录期间旧原因会把这一刻可读的媒体标成「媒体待迁移」，
    // 旧 URI 也可能指向已经消失的文件（REVIEW-b30-r3 N6）。
    this.imageUris = [];
    this.imageReasons = [];
    for (let index = 0; index < this.attachments.length; index++) {
      const item: Attachment = this.attachments[index];
      const state: MediaViewState = await attachmentStore.openMedia(item, day);

      if (!base || this.raw !== base || this.recordId !== base.id || this.spaceId !== spaceOf(base))
      {

        return;
      }
      uris.push(state.ok ? state.uri : '');
      reasons.push(state.ok ? '' : state.reason);
      if (!state.ok) {
        console.info(`[hw] media missing (page ${item.pageIndex + 1}): ${state.reason}`);
      }
    }
    this.imageUris = uris;
    this.imageReasons = reasons;
    this.mediaResolved = true;
    this.previewUri = '';
    this.previewSha = '';
  }

  /** 是否渲染占位：已知缺媒体，或解析完仍没有 URI；解析中（首帧）返回 false，不提前说「待迁移」。 */
  private showMediaPlaceholder(index: number): boolean {
    if (this.reasonAt(index).length > 0) {
      return true;
    }
    return this.mediaResolved && this.uriAt(index).length === 0;
  }

  /** 是否渲染图片：解析出 URI 且没有原因。 */
  private showMediaImage(index: number): boolean {
    return this.reasonAt(index).length === 0 && this.uriAt(index).length > 0;
  }

  /** 第 index 页的可读 URI（不可读时为空串，调用方必须先看 `imageReasons`）。 */
  private uriAt(index: number): string {
    if (index >= 0 && index < this.imageUris.length) {
      return this.imageUris[index];
    }
    return '';
  }

  /** 第 index 页缺媒体的原因（空串 = 可读）。 */
  private reasonAt(index: number): string {
    if (index >= 0 && index < this.imageReasons.length) {
      return this.imageReasons[index];
    }
    return '';
  }

  /** 保存可编辑的 AI 结构化文本（不触碰 ocr_text）。 */
  private saveAiText(): void {
    const base = this.raw;
    if (base === null) {
      promptAction.showToast({ message: '记录尚未载入，无法保存' });
      return;
    }
    const text = this.aiText.trim();
    const next: ScheduleRecord = cloneRecord(base);
    next.ts = nextTsSameDate(base.ts);
    next.ai_structured = text;
    next.ai_processed = true;
    try
    {
      const current = timelineStore.findById(base.id) ?? scheduleStore.findByIdAny(base.id);

      if (!current || spaceOf(current) !== this.spaceId || current.ts !== base.ts ||
        base.id !== this.recordId || spaceOf(base) !== this.spaceId)
      {
        throw new Error('日程已更新或移至其他空间，请返回列表刷新后再编辑');
      }
      recordWriter.writeRecord(next);
    } catch (error) {
      promptAction.showToast({ message: `保存失败：${describeError(error)}`, duration: toastMsFor(true) });
      return;
    }
    promptAction.showToast({ message: 'AI 结构化内容已保存' });
    this.load();
  }

  /** 只对当前记录跑一次 AI 结构化。 */
  private async runAiForRecord(): Promise<void> {
    const base = this.raw;
    if (base === null) {
      promptAction.showToast({ message: '记录尚未载入，无法整理' });
      return;
    }
    let aiKey = '';
    let providerId = '';
    let model = '';
    let baseURL = '';
    try {
      const settings = await settingsStore.load(getContext(this) as common.UIAbilityContext);
      aiKey = settings.aiKey;
      providerId = settings.aiProviderId;
      model = settings.aiModel;
      baseURL = settings.aiBaseURL;
    } catch (error) {
      promptAction.showToast({ message: `读取设置失败：${describeError(error)}` });
      return;
    }
    if (aiKey.trim().length === 0) {
      promptAction.showToast({ message: '请先在设置页填写 AI Key', duration: toastMsFor(true) });
      return;
    }
    if (base !== this.raw || spaceOf(base) !== this.spaceId || base.id !== this.recordId)
    {

      return;
    }
    const candidate: ScheduleRecord = cloneRecord(base);
    candidate.ai_processed = false;
    const payload = buildAiPayload(recordDateKey(candidate.ts), [candidate]);
    if (payload.records.length === 0) {
      promptAction.showToast({ message: '这条记录没有可整理的内容（正文与识别文本都为空）' });
      return;
    }
    this.aiBusy = true;
    try {
      const text = await summarize(payload, aiKey, nowIso(), deviceTimeZone(), model, providerId, baseURL);
      if (base !== this.raw || spaceOf(base) !== this.spaceId || base.id !== this.recordId)
      {

        return;
      }
      this.aiText = text;
      promptAction.showToast({ message: 'AI 结果已填入，点「保存」写入记录', duration: toastMsFor(false) });
    } catch (error) {
      promptAction.showToast({ message: describeError(error), duration: toastMsFor(true) });
    } finally {
      this.aiBusy = false;
    }
  }

  private metaLine(): string {
    const clock = formatClock(this.ts);
    const parts: string[] = [];
    if (this.ts.length >= 10) {
      parts.push(this.ts.slice(0, 10));
    }
    if (clock.length > 0) {
      parts.push(clock);
    }
    if (this.dueDate && validDueDate(this.ts.slice(0, 10), this.dueDate))
    {
      parts.push('截止 ' + this.dueDate);
    }
    if (this.author.length > 0) {
      parts.push(this.author);
    }
    parts.push(this.done ? '已完成' : '未完成');

    return parts.join(' · ');
  }

  // ------------------------------------------------------------------ UI

  @Builder
  FieldLabel(text: string) {
    Text(text)
      .fontSize(TYPE.meta)
      .lineHeight(LEADING.meta)
      .fontColor($r('app.color.text_secondary'))
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  @Builder
  BodyBlock() {
    Column({ space: SPACING.sm }) {
      Text(this.title.length > 0 ? this.title : '(未命名日程)')
        .fontSize(TYPE.heading)
        .lineHeight(LEADING.heading)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      Text(this.metaLine())
        .fontSize(TYPE.meta)
        .lineHeight(LEADING.meta)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      if (this.timelineName.length > 0)
      {
        Text('时间线 · ' + this.timelineName)
          .fontSize(TYPE.meta)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.timeline'))
          .backgroundColor($r('app.color.timeline_soft'))
          .padding({ left: SPACING.sm, right: SPACING.sm, top: SPACING.xs, bottom: SPACING.xs })
          .borderRadius(CORNER.control)
      }
      Text(this.body.length > 0 ? this.body : '暂无正文')
        .fontSize(FONT.body)
        .lineHeight(LEADING.body)
        .fontColor(this.body.length > 0 ? $r('app.color.text_primary') : $r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
        .copyOption(CopyOptions.LocalDevice)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  AiBlock() {
    Column({ space: SPACING.sm }) {
      Row({ space: SPACING.sm }) {
        Text('AI 结构化')
          .fontSize(TYPE.section)
          .fontWeight(FontWeight.Medium)
          .lineHeight(LEADING.section)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
          .textAlign(TextAlign.Start)
        if (this.aiText.trim().length > 0) {
          Text(this.aiBusy ? '保存中…' : '保存')
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.brand'))
            .height(TOUCH_MIN)
            .padding({ left: SPACING.md, right: SPACING.md })
            .textAlign(TextAlign.Center)
            .onClick(() => this.saveAiText())
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.aiText.trim().length === 0) {
        Text(this.aiBusy ? '正在整理…' : '点「AI 整理」将正文及识别文本发给已配置的服务。结果可修改，保存后写入日程。')
          .fontSize(TYPE.meta)
          .lineHeight(LEADING.meta)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.Start)
      } else {
        TextArea({ text: this.aiText, placeholder: 'AI 结构化结果' })
          .width('100%')
          .height(AI_TEXT_HEIGHT)
          .fontSize(FONT.body)
          .backgroundColor($r('app.color.field_fill'))
          .borderRadius(CORNER.control)
          .fontColor($r('app.color.text_primary'))
          .padding(SPACING.md)
          .onChange((value: string) => {
            this.aiText = value;
          })
        Divider()
          .strokeWidth(DIVIDER)
          .color($r('app.color.divider'))
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  OcrBlock() {
    Column({ space: SPACING.sm }) {
      this.FieldLabel('原始识别文本（只读）')
      Text(this.ocrText.length > 0 ? this.ocrText : '（这条记录没有手写识别原文）')
        .fontSize(FONT.body)
        .lineHeight(LEADING.body)
        .fontColor(this.ocrText.length > 0 ? $r('app.color.text_primary') : $r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
        .copyOption(CopyOptions.LocalDevice)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  AttachmentStrip() {
    Column({ space: SPACING.sm }) {
      Text(`媒体（${this.attachments.length} 项）`)
        .fontSize(TYPE.meta)
        .lineHeight(LEADING.meta)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      List({ space: SPACING.sm }) {
        ForEach(
          this.attachments,
          (item: Attachment, index: number) => {
            ListItem() {
              Column({ space: SPACING.xs }) {
                if (this.showMediaPlaceholder(index)) {
                  // 已知缺媒体（或解析完仍没有 URI）：诚实占位（契约 §5 P1-5「绝不显示破图」）。
                  // 有类型化原因时点一下把原因说出来；解析完仍无原因时只说占位标题，不编原因。
                  Column() {
                    Text(MEDIA_PLACEHOLDER)
                      .fontSize(TYPE.meta)
                      .lineHeight(LEADING.meta)
                      .fontColor($r('app.color.text_secondary'))
                      .textAlign(TextAlign.Center)
                  }
                  .width(THUMB)
                  .height(THUMB)
                  .justifyContent(FlexAlign.Center)
                  .backgroundColor($r('app.color.page_background'))
                  .borderRadius(RADIUS.none)
                  .onClick(() => {
                    const reason: string = this.reasonAt(index);
                    promptAction.showToast({
                      message: reason.length > 0 ? mediaPlaceholderLineOf(reason) : MEDIA_PLACEHOLDER,
                      duration: toastMsFor(false)
                    });
                  })
                } else if (this.showMediaImage(index)) {
                  Image(this.uriAt(index))
                    .width(THUMB)
                    .height(THUMB)
                    .borderRadius(RADIUS.none)
                    .objectFit(ImageFit.Cover)
                    .backgroundColor($r('app.color.page_background'))
                    .onClick(() => {
                      this.previewSha = item.sha256;
                      this.previewUri = this.uriAt(index);
                    })
                }
                Text(`第 ${item.pageIndex + 1} 页`)
                  .fontSize(TYPE.meta)
                  .lineHeight(LEADING.meta)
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

  /** 底部动作行：编辑（主）+ AI 整理（次）；删除槽位存在但默认不渲染。 */
  @Builder
  Actions() {
    Row({ space: SPACING.md }) {
      if (this.onEdit !== null) {
        Button('编辑')
          .layoutWeight(1)
          .fontWeight(FontWeight.Medium)
          .height(PRIMARY_HEIGHT)
          .fontSize(FONT.body)
          .backgroundColor($r('app.color.brand_solid'))
          .fontColor($r('app.color.text_inverse'))
          .borderRadius(CORNER.control)
          .onClick(() => {
            const handler: (() => void) | null = this.onEdit;
            if (handler !== null) {
              handler();
            }
          })
      }
      Button(this.aiBusy ? '整理中…' : 'AI 整理')
        .height(PRIMARY_HEIGHT)
        .fontSize(FONT.body)
        .backgroundColor($r('app.color.brand_soft'))
        .fontColor($r('app.color.brand'))
        .borderRadius(CORNER.control)
        .enabled(!this.aiBusy)
        .onClick(() => {
          const handler: (() => void) | null = this.onAi;
          if (handler !== null) {
            handler();
          } else {
            this.runAiForRecord();
          }
        })
      if (this.onDelete !== null) {
        Button('删除')
          .height(PRIMARY_HEIGHT)
          .fontSize(FONT.body)
          .backgroundColor($r('app.color.brand_soft'))
          .fontColor($r('app.color.danger'))
          .borderRadius(CORNER.control)
          .onClick(() => {
            const handler: (() => void) | null = this.onDelete;
            if (handler !== null) {
              handler();
            }
          })
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ top: SPACING.sm, bottom: SPACING.sm })
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        if (this.recordId.length === 0) {
          // 空态：没选记录（主从布局右栏 / 深链缺参）
          Column() {
            StateView({ kind: 'empty', title: '从左侧选一条日程查看' })
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
        } else if (!this.loaded) {
          // 未载入：有 statusText = 出错（给重试），没有 = 还在读（loading）
          Column() {
            if (this.statusText.length > 0) {
              StateView({
                kind: 'error',
                title: this.statusTitle(),
                detail: this.statusText,
                retryLabel: '重试',
                onRetry: () => {
                  this.retryLoad();
                }
              })
            } else {
              StateView({ kind: 'loading', title: loadingText('日程') })
            }
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
        } else {
          Scroll() {
            Column({ space: SPACING.lg }) {
              Column()
              {
                this.BodyBlock()
              }
              .width('100%')
              .padding(SPACING.lg)
              .backgroundColor($r('app.color.surface'))
              .borderRadius(CORNER.panel)
              if (this.attachments.length > 0 || this.ocrText.length > 0)
              {
                Column({ space: SPACING.md })
                {
                  if (this.attachments.length > 0)
                  {
                    this.AttachmentStrip()
                  }
                  if (this.ocrText.length > 0)
                  {
                    this.OcrBlock()
                  }
                }
                .width('100%')
                .padding(SPACING.lg)
                .backgroundColor($r('app.color.surface'))
                .borderRadius(CORNER.panel)
              }
              Column()
              {
                this.AiBlock()
              }
              .width('100%')
              .padding(SPACING.lg)
              .backgroundColor($r('app.color.section_fill'))
              .borderRadius(CORNER.panel)
              if (this.statusText.length > 0) {
                // 已载入但仍有错误文案（例如二次读取失败）：行内错误条 + 重试，不再直接铺红字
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
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ bottom: SPACING.xl })
          }
          .layoutWeight(1)
          .width('100%')
          .scrollBar(BarState.Auto)
          .align(Alignment.TopStart)
          this.Actions()
        }
      }
      .width('100%')
      .height('100%')

      if (this.previewSha.length > 0 && this.previewUri.length > 0) {
        Column() {
          Image(this.previewUri)
            .width('100%')
            .height('82%')
            .objectFit(ImageFit.Contain)
          Text('点击任意位置关闭')
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.text_inverse'))
            .margin({ top: SPACING.md })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor($r('app.color.preview_background'))
        .onClick(() => {
          this.previewSha = '';
        })
      }
    }
    .width('100%')
    .height('100%')
  }
}
