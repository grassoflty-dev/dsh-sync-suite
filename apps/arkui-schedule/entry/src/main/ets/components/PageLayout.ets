import { SPACING, DIVIDER, TOUCH_MIN, resolveBreakpoint, isLandscapeSize } from '../common/uiTokens';
import { TYPE, LEADING, CORNER, PageMetrics, pageMetrics } from '../common/visual';

@Component
export struct PageLayout {
  /** 页面标题（一级字号）。 */
  @Prop homeHeader: boolean = false;
  @Prop pickerOpen: boolean = false;
  @Prop homeSpace: string = '';
  onSpace: () => void = (): void => {};
  @Prop title: string = '';
  /** 副标题：一句统计 / 一句说明（辅助字号，可空）。 */
  @Prop subtitle: string = '';
  /** 返回回调；为 null 时不显示返回按钮（首页）。 */
  onBack: (() => void) | null = null;
  /** 「更多」回调；为 null 时不显示「更多」入口（详情页用）。 */
  onMore: (() => void) | null = null;
  /** 标题栏右侧动作 1（标签 + 回调；标签为空则不渲染，如 `✨ AI 汇总`）。 */
  headerActionOne: string = '';
  onHeaderActionOne: (() => void) | null = null;
  /** 标题栏右侧动作 2（标签 + 回调；标签为空则不渲染，如 `⚙ 设置`）。 */
  headerActionTwo: string = '';
  onHeaderActionTwo: (() => void) | null = null;
  /** 断点变化回调（页面据此做单列/双栏分支）。参数：断点名 + 内容区宽度(vp)。 */
  onBreakpointChange: ((breakpoint: string, widthVp: number) => void) | null = null;

  /** 默认内容（调用方不传尾随闭包时使用；ArkTS 要求 `@BuilderParam` 有默认值）。 */
  @Builder
  emptyContent() {
  }

  /** 页面内容（尾随闭包传入）。 */
  @BuilderParam content: () => void = this.emptyContent;
  /** 当前断点（权威值，对外只读语义：页面通过回调取同一份）。 */
  @State breakpoint: string = 'compact';
  /** 内容区宽度（vp），双栏页面用它算侧栏宽度。 */
  @State contentWidth: number = 0;

  @State metrics: PageMetrics = pageMetrics(0, 0);

  private inlineHome(): boolean
  {

    return this.homeHeader && this.contentWidth >= 480;
  }

  private headerHitSize(): number
  {

    return this.inlineHome() ? 44 : TOUCH_MIN;
  }

  private headerMarkSize(): number
  {

    return this.inlineHome() ? 32 : TOUCH_MIN;
  }

  private headerPadding(): number
  {

    return this.inlineHome() ? SPACING.xs : this.metrics.headerInset;
  }

  private horizontalPadding(): number
  {

    return this.onBack === null ? this.metrics.inset : this.metrics.formInset;
  }

  /**
   * `Area.width/height` 的静态类型是 `Length`（number 或字符串），直接 `as number` 遇到字符串会得到 0
   * → 断点永远停在 `compact`，横屏就不会出两栏。这里显式转换，非数字一律 0（fail-closed 到单列）。
   */
  private toVp(value: Length): number {
    if (typeof value === 'number') {
      return Number.isFinite(value) && value > 0 ? value : 0;
    }
    if (typeof value === 'string') {
      const parsed: number = Number(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    return 0;
  }

  private applyArea(area: Area): void
  {
    const width: number = this.toVp(area.width);
    const height: number = this.toVp(area.height);
    const metrics: PageMetrics = pageMetrics(width, height);
    const inset: number = this.onBack === null ? metrics.inset : metrics.formInset;
    const usable: number = Math.max(0, width - 2 * inset);
    const next: string = resolveBreakpoint(width, isLandscapeSize(width, height));

    if (width <= 0 || height <= 0)
    {

      return;
    }
    if (this.contentWidth !== usable || this.metrics.shortWindow !== metrics.shortWindow ||
      this.metrics.showMark !== metrics.showMark || this.metrics.formInset !== metrics.formInset)
    {
      this.metrics = metrics;
      this.contentWidth = usable;
    }
    if (next !== this.breakpoint)
    {
      this.breakpoint = next;
    }
    if (this.onBreakpointChange !== null)
    {
      this.onBreakpointChange(next, usable);
    }
  }

  @Builder
  HeaderButton(label: string, action: (() => void) | null)
  {
    Button(label)
      .height(this.headerHitSize())
      .padding({ left: SPACING.md, right: SPACING.md })
      .fontSize(TYPE.label)
      .fontWeight(FontWeight.Medium)
      .fontColor($r('app.color.brand'))
      .backgroundColor($r('app.color.brand_soft'))
      .borderRadius(CORNER.control)
      .accessibilityText(label)
      .onClick(() =>
      {
        if (action !== null)
        {
          action();
        }
      })
  }

  @Builder
  TitleBar()
  {
    Row({ space: SPACING.md })
    {
      if (this.onBack !== null)
      {
        Button('‹')
          .width(TOUCH_MIN)
          .height(TOUCH_MIN)
          .padding(0)
          .fontSize(TYPE.display)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.control_fill'))
          .borderRadius(CORNER.control)
          .accessibilityText('返回上一页')
          .onClick(() =>
          {
            const handler: (() => void) | null = this.onBack;

            if (handler !== null)
            {
              handler();
            }
          })
      }
      else if (this.metrics.showMark && (!this.homeSpace || this.contentWidth >= 440))
      {
        Image($r('app.media.icon'))
          .width(this.headerMarkSize())
          .height(this.headerMarkSize())
          .borderRadius(CORNER.control)
          .accessibilityLevel('no')
      }
      if (this.inlineHome())
      {
        Row({ space: SPACING.md })
        {
          Text(this.title)
            .fontSize(TYPE.heading)
            .lineHeight(LEADING.heading)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .maxFontScale(1.25)
          if (this.subtitle.length > 0)
          {
            Text(this.subtitle)
              .layoutWeight(1)
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor($r('app.color.text_secondary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center)
        .accessibilityGroup(true)
        .accessibilityText(this.title + ' ' + this.subtitle)
      }
      else
      {
        Column()
        {
          Text(this.title)
            .fontSize(this.metrics.shortWindow || this.onBack !== null ? TYPE.heading : TYPE.display)
            .lineHeight(this.metrics.shortWindow || this.onBack !== null ? LEADING.heading : LEADING.display)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .textAlign(TextAlign.Start)
          if (this.subtitle.length > 0)
          {
            Text(this.subtitle)
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor($r('app.color.text_secondary'))
              .maxLines(this.metrics.shortWindow ? 1 : 2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
              .textAlign(TextAlign.Start)
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .accessibilityGroup(true)
        .accessibilityText(this.title + ' ' + this.subtitle)
      }

      if (this.homeHeader && this.homeSpace.length > 0)
      {
        Button()
        {
          Row({ space: SPACING.xs })
          {
            Text(this.homeSpace)
              .fontSize(TYPE.label)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.accent'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: this.contentWidth >= 600 ? 128 : 64 })
            Text('▾')
              .fontSize(TYPE.meta)
              .fontColor($r('app.color.accent'))
          }
          .padding({ left: SPACING.sm, right: SPACING.sm })
        }
        .height(this.headerHitSize())
        .borderRadius(CORNER.control)
        .backgroundColor($r('app.color.accent_soft'))
        .accessibilityText('当前空间 ' + this.homeSpace + '，切换或管理空间')
        .onClick(() => this.onSpace())
      }
      if (this.headerActionOne.length > 0 && this.onHeaderActionOne !== null)
      {
        this.HeaderButton(this.headerActionOne, this.onHeaderActionOne)
      }
      if (this.headerActionTwo.length > 0 && this.onHeaderActionTwo !== null)
      {
        this.HeaderButton(this.headerActionTwo, this.onHeaderActionTwo)
      }
      if (this.onMore !== null)
      {
        this.HeaderButton('更多', this.onMore)
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .backgroundColor($r('app.color.surface'))
    .padding({
      left: this.horizontalPadding(), right: this.horizontalPadding(),
      top: this.headerPadding(), bottom: this.headerPadding()
    })
  }

  build()
  {
    Column()
    {
      this.TitleBar()
      Divider()
        .strokeWidth(DIVIDER)
        .color($r('app.color.section_stroke'))
      Column()
      {
        this.content()
      }
      .width('100%')
      .layoutWeight(1)
      .padding({
        left: this.horizontalPadding(), right: this.horizontalPadding(),
        top: this.metrics.shortWindow || this.inlineHome() ? SPACING.xs : SPACING.md,
        bottom: this.metrics.shortWindow ? SPACING.xs : SPACING.sm
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_background'))
    .accessibilityLevel(this.pickerOpen ? 'no-hide-descendants' : 'auto')
    .enabled(!this.pickerOpen)
    .onAreaChange((_oldValue: Area, newValue: Area) =>
    {
      this.applyArea(newValue);
    })
  }
}
