/**
 * 设置页「数据」组唯一的导出 / 导入面板（**纯展示 + 回调**）。
 *
 * 分工（`docs/EXPORT-IMPORT.md` §4）：
 * - 本组件**不做 IO、不做路由、不 import services**：dry-run 统计、按钮可用性、提示文案
 *   全部来自 `model/exportImport.ts` 的纯函数；导出 / 选文件 / 确认导入 / 取消都通过回调交给页面；
 * - 页面负责调 `services/exportService.ets`，再把结果写回 `state`（本组件的 `@Prop`）；
 * - **一个入口**：主「导出」按钮导出完整包（记录 + 媒体 + 账本），导入由同一套
 *   「选文件 → 试算 → 确认」流程自动识别完整包 manifest 或兼容 JSON。
 *   已删除独立的「日程备份」节——媒体能力保留在主流程里，界面上不再有第二套按钮与文案。
 *
 * 两步导入（关键交互）：
 * 1. 「选择文件」→ 页面调 `pickImportFile`，自动识别完整包 manifest（含媒体）或兼容 JSON，
 *    把 dry-run 计数写进 `state`；
 * 2. 面板展示「将新增 N 条 / 跳过 M 条 / 冲突 K 条 / 非法 J 条」；**只有 `N>0 && J===0` 才能点
 *    「确认导入」**（有非法条目就 fail-closed，提示「先修正文件」），点确认才真正追加。
 *
 * A 批（`docs/STATE-UI.md` §4/§5）：
 * - 五个动作按钮 + 三个文字入口统一换成 `ActionButton`：禁用时**仍可点**，点了给具体中文原因
 *   （不做「静默吞点击」的禁用——那正是 `docs/STATE-UI.md` §0 第 4 条要解决的问题）；
 * - 忙 → `LoadingState`（>3s 出现「取消」，走**独立的** `onCancelWait`——它只复位「等待」，
 *   与「取消导入（清空 dry-run）」不是同一件事，见两个回调的注释）；
 * - 失败 → `ErrorState`（三段式 + 诊断四要素 + 重试）。
 *
 * 复制路径：路径用 `Text(...).copyOption(CopyOptions.LocalDevice)` 渲染，**长按即可复制**，
 * 不需要 pasteboard API、也不需要任何新权限；宿主若想要一个显式按钮，传 `onCopyPath` 即可
 * （此时才会渲染「复制路径」按钮）。
 */
import { APP_VERSION } from '../common/version';
import { DIVIDER, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import {
  EMPTY_EXPORT_IMPORT_STATE,
  QUICK_RANGE_OPTIONS,
  QUICK_RANGE_TODAY,
  canConfirmImport,
  dryRunSummary,
  importBlockedTip,
  isDryRunEmpty,
  isQuickRangeActive,
  parseDateRange,
  quickRange
} from '../model/exportImport';
import type { DateRangeResult, ExportImportState, ExportRequest, QuickRangeOption } from '../model/exportImport';
import { formatDiagnostics } from '../model/stateView';
import type { DiagnosticsInput } from '../model/stateView';
import { ActionButton } from './ActionButton';
import { ErrorState } from './state/ErrorState';
import { LoadingState } from './state/LoadingState';

/** 导出按钮忙碌时的原因。 */
const EXPORT_BUSY_REASON: string = '请等待当前操作完成';

/** 选文件 / 取消按钮忙碌时的原因。 */
const IMPORT_BUSY_REASON: string = '请等待当前操作完成';

/** 取消按钮在导入进行中的原因（与上一句同义，但这里是「取消」这个动作自己的口径）。 */
const CANCEL_BUSY_REASON: string = '请等待当前操作完成';

/** 确认导入还没选文件时的原因（点了要知道下一步做什么）。 */
const CONFIRM_NEED_FILE: string = '先选择文件（完整包 manifest 或兼容 JSON，会先试算、不写任何记录）';

/** 错误态的三段式文案（面板拿不到设备号，诊断里的设备写「未登记」由 model 兜底）。 */
const PANEL_ERROR_NEXT: string = '检查日期区间后重试';

/**
 * 失败文案的前缀。
 *
 * `state.message` 同时承载**成功**提示（页面写「已导出 N 条…」/「已追加 N 条…」/「已取消导入…」），
 * 所以错误态不能只看「message 非空」——否则成功提示会被渲染成「导出/导入失败」。
 * 这里按页面的文案前缀认（页面所有失败提示都以这几个词开头，成功提示一律以「已」开头）。
 */
const FAILURE_PREFIXES: string[] = ['导出失败', '导入失败', '选择文件失败', '无法读取导入文件', '复制路径失败', '没有待确认'];

@Component
export struct ExportImportPanel {
  /** 展示状态（区间初值、dry-run 计数、导出路径、错误文案、忙碌标志）。 */
  @Prop importing: boolean = false;
  @Prop state: ExportImportState = EMPTY_EXPORT_IMPORT_STATE;
  /**
   * 导出回调：把用户当前选的区间原样交回页面。
   * 页面据此调 `exportService.exportV2Timeline(request, zip)` 产出含媒体的完整包。
   */
  onExport: ((request: ExportRequest) => void) | null = null;
  /** 选导入文件（页面负责 picker + dry-run）。 */
  onPickFile: (() => void) | null = null;
  /** 确认导入（仅 `canConfirmImport(state)` 为真时可点）。 */
  onConfirmImport: (() => void) | null = null;
  /** 取消（清空 dry-run 结果；页面用 `clearDryRun` 更新 state）。**不是**「停止等待」。 */
  onCancel: (() => void) | null = null;
  /**
   * 停止等待（loading 里点「取消」时调用）：页面把 `state.busy` 复位为 false。
   *
   * 与 `onCancel` 刻意分开：`onCancel` 的语义是「丢掉 dry-run 计划」（用户主动放弃导入），
   * 这里只是「不再等这次读写」——文件可能已经写出一部分，所以页面给的是「已停止等待」而不是
   * 「已取消」，避免假反馈（`docs/STATE-UI.md` §4.1）。
   */
  onCancelWait: () => void = () => {};
  /** 可选：显式「复制路径」按钮（`null` = 不渲染，只靠长按复制）。 */
  onCopyPath: (() => void) | null = null;

  // 可编辑项在组件本地承接：`@Prop` 是单向的，输入框直接改父状态会来回抖动。
  // 初始值来自 `state`（`aboutToAppear` 同步一次），之后由用户输入主导并随 `onExport` 回传。
  // 格式已固定为 JSON / git 格式 bundle，没有格式选择器。
  @State fromText: string = '';
  @State toText: string = '';

  /** 默认显示今天，所有导出均使用用户实际看到的日期。 */
  aboutToAppear(): void
  {
    this.fromText = this.state.fromText;
    this.toText = this.state.toText;
    if (!this.fromText && !this.toText)
    {
      this.applyQuickRange(QUICK_RANGE_TODAY);
    }
  }

  /** 当前选择（回传给页面的导出请求）。 */
  private currentRequest(): ExportRequest {
    const request: ExportRequest = { fromText: this.fromText, toText: this.toText };
    return request;
  }

  private emitExport(): void {
    if (this.state.busy) {
      return;
    }
    const handler: ((request: ExportRequest) => void) | null = this.onExport;
    if (handler !== null) {
      handler(this.currentRequest());
    }
  }

  private emitPickFile(): void {
    if (this.state.busy) {
      return;
    }
    const handler: (() => void) | null = this.onPickFile;
    if (handler !== null) {
      handler();
    }
  }

  private emitConfirmImport(): void {
    if (!canConfirmImport(this.state)) {
      return;
    }
    const handler: (() => void) | null = this.onConfirmImport;
    if (handler !== null) {
      handler();
    }
  }

  private emitCancel(): void {
    const handler: (() => void) | null = this.onCancel;
    if (handler !== null) {
      handler();
    }
  }

  /** 停止等待：只通知页面复位忙碌标志，组件自己**不**把界面说成「已取消」。 */
  private emitCancelWait(): void {
    this.onCancelWait();
  }

  private emitCopyPath(): void {
    const handler: (() => void) | null = this.onCopyPath;
    if (handler !== null) {
      handler();
    }
  }

  /** 选文件按钮文案：还没选过 → 「选择文件」；选过 → 「重新选择文件」。 */
  private pickLabel(): string {
    return this.state.importFileName.length > 0 ? '重新选择文件' : '选择文件';
  }

  /** 确认导入按钮文案：有非法条目时明确写「先修正文件」，避免用户以为按钮坏了。 */
  private confirmLabel(): string {
    if (this.state.dryRunInvalid > 0) {
      return '请先修正文件';
    }
    if (this.state.dryRunReady && this.state.dryRunSpaces && this.state.dryRunAdded === 0)
    {

      return '恢复空间目录';
    }
    if (this.state.dryRunReady && this.state.dryRunAdded === 0) {
      return '无可导入记录';
    }
    return '确认导入';
  }

  // ------------------------------------------------------------------ 可用性与三态判定

  /**
   * 「导出」不可用的具体原因（空串 = 可以点）。
   *
   * 忙碌优先（这时区间怎么改都不该再发一次），其次用 `parseDateRange` 的**原话**说明区间哪里不对：
   * 用户点了不可用的按钮会看到同一句原因，不必等一次失败的导出才知道。
   */
  private exportBlockedReason(): string {
    if (this.state.busy) {
      return EXPORT_BUSY_REASON;
    }
    const range: DateRangeResult = parseDateRange(this.fromText, this.toText);
    if (!range.ok) {
      return range.reason;
    }
    return '';
  }

  /** 「选文件 / 取消」不可用的原因：只有忙碌一种。 */
  private busyReason(text: string): string {
    return this.state.busy ? text : '';
  }

  /** 「确认导入」不可用的原因：忙碌 → 文件里的阻塞提示（非法/无可导入）→ 还没选文件。 */
  private confirmBlockedReason(): string {
    if (this.state.busy) {
      return IMPORT_BUSY_REASON;
    }
    const blocked: string = importBlockedTip(this.state);
    if (blocked.length > 0) {
      return blocked;
    }
    if (!this.state.dryRunReady) {
      return CONFIRM_NEED_FILE;
    }
    return '';
  }

  /** 当前 message 是一条失败提示（成功提示共用同一个字段，不能一律当错误）。 */
  private isFailureMessage(): boolean {
    const message: string = this.state.message.trim();
    if (message.length === 0) {
      return false;
    }
    for (let index = 0; index < FAILURE_PREFIXES.length; index++) {
      if (message.indexOf(FAILURE_PREFIXES[index]) === 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * 是否渲染错误态：失败文案 + 没有更近的阻塞提示（`importBlockedTip` 更近，优先显示）。
   *
   * `docs/STATE-UI.md` §5 的口径（message 非空 + 阻塞提示为空）在这里加了一道「是失败文案」的
   * 判定——否则「已导出 3 条」这种成功提示会被画成「导出/导入失败」。
   */
  private showErrorState(): boolean {
    return this.isFailureMessage() && (!this.importing || importBlockedTip(this.state).length === 0);
  }

  /** 诊断单行：面板拿不到设备号（`deviceId: ''` → model 写「未登记」），错误码也不编。 */
  private panelDiagnostics(): string {
    const input: DiagnosticsInput = {
      version: APP_VERSION,
      deviceId: '',
      errorCode: '',
      timestamp: Date.now()
    };
    return formatDiagnostics(input);
  }

  /** 应用快捷区间：只写本地输入态；手改后以手改为准（本组件不记住任何 chip 选择）。 */
  private applyQuickRange(kind: string): void {
    const range: DateRangeResult = quickRange(kind);
    if (!range.ok) {
      return;
    }
    this.fromText = range.from;
    this.toText = range.to;
  }

  /** chip 是否处于高亮（现算，不存状态）。 */
  private isQuickActive(kind: string): boolean {
    return isQuickRangeActive(kind, this.fromText, this.toText);
  }

  /** 提示文案：dry-run 的阻塞提示优先于普通 message（阻塞提示更「近」，不能被别的话盖掉）。 */
  private tipText(): string {
    const blocked: string = this.importing ? importBlockedTip(this.state) : '';
    if (blocked.length > 0) {
      return blocked;
    }
    return this.state.message;
  }

  /** 提示颜色：非法条目用 danger，其余用 secondary。 */
  private tipColor(): Resource {
    if (this.importing && this.state.dryRunReady && this.state.dryRunInvalid > 0)
    {
      return $r('app.color.danger');
    }
    return $r('app.color.text_secondary');
  }

  // ------------------------------------------------------------------ UI

  @Builder
  GroupTitle(title: string)
  {
    Text(title)
      .fontSize(TYPE.section)
      .lineHeight(LEADING.section)
      .fontWeight(FontWeight.Medium)
      .fontColor($r('app.color.text_primary'))
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  /** 一行说明文字（辅助级）。 */
  @Builder
  HintLine(text: string)
  {
    Text(text)
      .fontSize(TYPE.meta)
      .lineHeight(LEADING.meta)
      .fontColor($r('app.color.text_secondary'))
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  /** 开始日期输入框。 */
  @Builder
  FromInput()
  {
    TextInput({ text: this.fromText, placeholder: 'YYYY-MM-DD' })
      .fontSize(TYPE.body)
      .height(TOUCH_MIN + SPACING.xs)
      .padding({ left: SPACING.sm, right: SPACING.sm })
      .backgroundColor($r('app.color.section_fill'))
      .fontColor($r('app.color.text_primary'))
      .placeholderColor($r('app.color.text_secondary'))
      .borderRadius(CORNER.control)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
      .width('100%')
      .onChange((text: string) =>
      {
        this.fromText = text;
      })
  }

  /** 结束日期输入框（同上）。 */
  @Builder
  ToInput()
  {
    TextInput({ text: this.toText, placeholder: 'YYYY-MM-DD' })
      .fontSize(TYPE.body)
      .height(TOUCH_MIN + SPACING.xs)
      .padding({ left: SPACING.sm, right: SPACING.sm })
      .backgroundColor($r('app.color.section_fill'))
      .fontColor($r('app.color.text_primary'))
      .placeholderColor($r('app.color.text_secondary'))
      .borderRadius(CORNER.control)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
      .width('100%')
      .onChange((text: string) =>
      {
        this.toText = text;
      })
  }

  /** 三个快捷 chip：点一下把 from/to 写成对应区间（不触发导出、不碰 IO）。 */
  @Builder
  QuickRangeRow()
  {
    Flex({ wrap: FlexWrap.Wrap })
    {
      ForEach(
        QUICK_RANGE_OPTIONS,
        (option: QuickRangeOption) =>
        {
          Column()
          {
            ActionButton({
              label: option.label,
              actionEnabled: true,
              disabledReason: '',
              busy: false,
              variant: this.isQuickActive(option.kind) ? 'primary' : 'ghost',
              block: false,
              onTap: (): void =>
              {
                this.applyQuickRange(option.kind);
              },
              onBlockedTap: null
            })
          }
          .margin({ right: SPACING.xs, bottom: SPACING.xs })
        },
        (option: QuickRangeOption) => option.kind
      )
    }
    .width('100%')
  }

  /** 最近一次导出的可读路径（长按复制）+ 可选的显式按钮。 */
  @Builder
  ExportPathLine()
  {
    Column({ space: SPACING.xs })
    {
      Text(this.state.exportPath)
        .fontSize(TYPE.meta)
        .lineHeight(LEADING.meta)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Start)
        .copyOption(CopyOptions.LocalDevice)
      Row({ space: SPACING.sm })
      {
        Text('长按路径可复制')
          .fontSize(TYPE.meta)
          .lineHeight(LEADING.meta)
          .fontColor($r('app.color.text_secondary'))
          .layoutWeight(1)
          .textAlign(TextAlign.Start)
        if (this.onCopyPath !== null)
        {
          ActionButton({
            label: '复制路径',
            actionEnabled: !this.state.busy,
            disabledReason: this.busyReason(EXPORT_BUSY_REASON),
            busy: false,
            variant: 'ghost',
            block: false,
            onTap: (): void =>
            {
              this.emitCopyPath();
            },
            onBlockedTap: null
          })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  /** dry-run 统计块（选文件后出现）。 */
  @Builder
  DryRunBlock()
  {
    Column({ space: SPACING.xs })
    {
      Text(dryRunSummary(this.state))
        .fontSize(TYPE.meta)
        .lineHeight(LEADING.meta)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Start)
      if (isDryRunEmpty(this.state))
      {
        this.HintLine('没有可导入的记录')
      }
      if (this.state.dryRunConflict > 0)
      {
        this.HintLine('冲突的记录会跳过，本机版本保留。')
      }
      if (this.state.dryRunInvalid > 0)
      {
        this.HintLine('请先修正文件中的错误。此次不会写入任何记录。')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  /** 重试导入时重新选文件，必须重新预览和确认，不自动写入。 */
  private retryTask(): void
  {
    if (this.state.busy)
    {

      return;
    }
    if (this.importing)
    {
      this.emitPickFile();
    }
    else if (this.state.message.startsWith('复制路径失败'))
    {
      this.emitCopyPath();
    }
    else if (this.state.message.startsWith('导出失败') && this.exportBlockedReason().length === 0)
    {
      this.emitExport();
    }
  }

  @Builder
  Feedback()
  {
    if (this.state.busy)
    {
      LoadingState({
        title: this.importing ? '正在处理导入文件…' : '正在导出完整包…',
        progress: -1,
        compact: true,
        onCancel: (): void =>
        {
          this.emitCancelWait();
        }
      })
    }
    else if (this.showErrorState())
    {
      ErrorState({
        what: this.importing ? '无法导入' : (this.state.message.startsWith('复制路径失败') ? '无法复制' : '无法导出'),
        why: this.state.message,
        next: this.importing ? '请重新选择文件并检查预览'
          : (this.state.message.startsWith('复制路径失败') ? '可长按路径复制' : PANEL_ERROR_NEXT),
        diagnostics: this.panelDiagnostics(),
        compact: true,
        onRetry: (): void =>
        {
          this.retryTask();
        },
        onOpenSettings: null
      })
    }
    else if (this.tipText().length > 0)
    {
      Text(this.tipText())
        .fontSize(TYPE.meta)
        .lineHeight(LEADING.meta)
        .fontColor(this.tipColor())
        .padding(SPACING.md)
        .backgroundColor($r('app.color.section_fill'))
        .borderRadius(CORNER.control)
        .width('100%')
        .textAlign(TextAlign.Start)
    }
  }

  build()
  {
    Column({ space: SPACING.lg })
    {
      Column({ space: SPACING.md })
      {
        this.GroupTitle('导出')
        this.HintLine('按日期区间导出完整包，包含全部空间的日程、附件、汇总和变更记录。')
        this.QuickRangeRow()
        Row({ space: SPACING.sm })
        {
          Column({ space: SPACING.xs })
          {
            this.HintLine('开始日期')
            this.FromInput()
          }
          .layoutWeight(1)
          Column({ space: SPACING.xs })
          {
            this.HintLine('结束日期')
            this.ToInput()
          }
          .layoutWeight(1)
        }
        .width('100%')

        ActionButton({
          label: '导出完整包',
          actionEnabled: this.exportBlockedReason().length === 0,
          disabledReason: this.exportBlockedReason(),
          busy: this.state.busy && !this.importing,
          variant: 'primary',
          block: true,
          onTap: (): void =>
          {
            this.emitExport();
          },
          onBlockedTap: null
        })

        if (!this.importing)
        {
          this.Feedback()
        }
        if (this.state.exportPath.length > 0)
        {
          this.ExportPathLine()
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.lg)
      .backgroundColor($r('app.color.surface'))
      .borderRadius(CORNER.panel)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })

      Column({ space: SPACING.md })
      {
        this.GroupTitle('导入')
        this.HintLine('选择完整包的 manifest.json 或兼容 JSON。预览后再确认导入，已有记录不会被覆盖。')
        ActionButton({
          label: this.pickLabel(),
          actionEnabled: !this.state.busy,
          disabledReason: this.busyReason(IMPORT_BUSY_REASON),
          busy: false,
          variant: 'secondary',
          block: true,
          onTap: (): void =>
          {
            this.emitPickFile();
          },
          onBlockedTap: null
        })

        if (this.state.importFileName.length > 0)
        {
          this.HintLine(`已选：${this.state.importFileName}`)
        }

        if (this.state.dryRunReady)
        {
          this.DryRunBlock()
        }

        if (this.importing)
        {
          this.Feedback()
        }
        if (this.state.dryRunReady)
        {
          Row({ space: SPACING.sm })
          {
            Column()
            {
              ActionButton({
                label: this.confirmLabel(),
                actionEnabled: canConfirmImport(this.state),
                disabledReason: this.confirmBlockedReason(),
                busy: this.state.busy && this.importing,
                variant: 'primary',
                block: true,
                onTap: (): void =>
                {
                  this.emitConfirmImport();
                },
                onBlockedTap: null
              })
            }
            .layoutWeight(1)

            Column()
            {
              ActionButton({
                label: '取消',
                actionEnabled: !this.state.busy,
                disabledReason: this.busyReason(CANCEL_BUSY_REASON),
                busy: false,
                variant: 'secondary',
                block: true,
                onTap: (): void =>
                {
                  this.emitCancel();
                },
                onBlockedTap: null
              })
            }
            .layoutWeight(1)
          }
          .width('100%')
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.lg)
      .backgroundColor($r('app.color.surface'))
      .borderRadius(CORNER.panel)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
