import { DIVIDER, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { formatDateKey, monthGrid, parseDateKey, shiftMonth, weekdayLabels } from '../model/calendar';
import type { CalendarDay, CalendarMonth } from '../model/calendar';
import type { DayMarks, MonthMarks } from '../model/calendarMarks';

/** 面板最大宽度（vp）：平板/主从布局下不要把 7 列拉成一整行。 */
const PANEL_MAX_WIDTH: number = 400;
/** 兜底年月（`value` 与 `todayKey` 都非法时才会用到，正常路径不会走到）。 */
const FALLBACK_YEAR: number = 1970;
/** 兜底月份。 */
const FALLBACK_MONTH: number = 1;
/** 合法年份上下界（与 `model/calendar.ts` 保持一致，用于拦住 ‹ › 翻出边界）。 */
const MIN_YEAR: number = 1;
/** 合法年份上界。 */
const MAX_YEAR: number = 9999;

@Component
export struct MonthCalendar {
  /** 当前选中的日期键 `YYYY-MM-DD`（空串 = 不画选中态）。 */
  @Prop @Watch('onValueChange') value: string = '';
  /** 今天的日期键，由页面用 `localDateKey(new Date())` 传入（空串 = 不标今天）。 */
  @Prop todayKey: string = '';
  @Prop showFooter: boolean = true;
  @Prop @Watch('refreshGrid') markRevision: number = 0;
  loadMarks: ((days: string[]) => MonthMarks) | null = null;
  @State marks: MonthMarks = {};
  /** 每周首日：0 = 周日，1 = 周一（默认）。 */
  @Prop weekStart: number = 1;
  /**
   * 是否允许「点空白关闭」。
   *
   * 默认 `false`：面板整体挂了点击响应，若页面把它放进自己的遮罩层里，让页面统一处理
   * 「点遮罩关闭」更可控（首页已有 `app.color.scrim` + 点击关闭的现成写法）。
   */
  @Prop closeOnBlank: boolean = false;
  /** 选中某天（点日期格 / 点「今天」）。 */
  onPick: (dateKey: string) => void = () => {};
  /** 关闭（点「关闭」；`closeOnBlank` 为 true 时点空白也走这里）。 */
  onClose: () => void = () => {};

  /** 当前展示的年（与选中日期解耦：可以翻到别的月份看，不改变选中）。 */
  @State viewYear: number = FALLBACK_YEAR;
  /** 当前展示的月（1–12）。 */
  @State viewMonth: number = FALLBACK_MONTH;
  /** 头部标题（`2026 年 11 月`；网格不可用时为空串）。 */
  @State monthTitle: string = '';
  /** 6 行 × 7 列网格（`inMonth` 决定字形颜色）。 */
  @State weeks: CalendarDay[][] = [];

  aboutToAppear(): void {
    this.syncToValue();
  }

  /** `value` 变化时跟随（页面若常驻本组件、只改 `value`，视图月也要跟着走）。 */
  onValueChange(): void {
    this.syncToValue();
  }

  /** 把视图月对齐到 `value`；`value` 非法时退回 `todayKey`，都不行才用兜底年月。 */
  private syncToValue(): void {
    let anchor = parseDateKey(this.value);
    if (anchor === null) {
      anchor = parseDateKey(this.todayKey);
    }
    if (anchor === null) {
      this.viewYear = FALLBACK_YEAR;
      this.viewMonth = FALLBACK_MONTH;
    } else {
      this.viewYear = anchor.year;
      this.viewMonth = anchor.month;
    }
    this.refreshGrid();
  }

  /** 重建网格与标题（唯一的数据入口，全部走纯逻辑）。 */
  private refreshGrid(): void
  {
    const grid: CalendarMonth = monthGrid(this.viewYear, this.viewMonth, this.weekStart, this.todayKey);
    const days: string[] = [];

    for (const week of grid.weeks)
    {
      for (const day of week)
      {
        if (day.dateKey)
        {
          days.push(day.dateKey);
        }
      }
    }
    this.marks = this.loadMarks && days.length > 0 ? this.loadMarks(days) : {};
    this.monthTitle = grid.weeks.length ? grid.title : '';
    this.weeks = grid.weeks;
  }

  /** 翻月（`delta` 为 ±1）；翻出 1–9999 年就停住，不让网格变成不可用的空表。 */
  private shiftView(delta: number): void {
    const next = shiftMonth(this.viewYear, this.viewMonth, delta);
    if (next.year < MIN_YEAR || next.year > MAX_YEAR) {
      return;
    }
    this.viewYear = next.year;
    this.viewMonth = next.month;
    this.refreshGrid();
  }

  /** 「今天」：视图跳到今天所在月，并把今天交给 `onPick`（页面负责赋值 + 重载）。 */
  private pickToday(): void {
    const today = parseDateKey(this.todayKey);
    if (today === null) {
      return;
    }
    this.viewYear = today.year;
    this.viewMonth = today.month;
    this.refreshGrid();
    this.onPick(formatDateKey(today.year, today.month, today.day));
  }

  /** 该格是否为当前选中项。 */
  private isSelected(day: CalendarDay): boolean {
    return this.value.length > 0 && day.dateKey === this.value;
  }

  /** 该格是否需要「今天」描边（选中态优先级更高，不用再描边）。 */
  private needsTodayOutline(day: CalendarDay): boolean {
    return day.isToday && !this.isSelected(day);
  }

  private dayTextColor(day: CalendarDay): Resource
  {
    if (this.isSelected(day))
    {
      return $r('app.color.text_inverse');
    }
    if (day.isToday)
    {
      return $r('app.color.brand');
    }
    if (!day.inMonth)
    {
      return $r('app.color.text_secondary');
    }

    return day.weekday === 0 || day.weekday === 6 ? $r('app.color.accent') : $r('app.color.text_primary');
  }

  private spokenDay(day: CalendarDay): string
  {
    const selected = this.isSelected(day) ? '，已选中' : '';
    const today = day.isToday ? '，今天' : '';
    const mark: DayMarks = this.markFor(day);
    const counts: string = this.loadMarks ? '，共 ' + mark.total + ' 项，待办 ' +
      (mark.total - mark.done) + ' 项，其中当天截止 ' + mark.due + ' 项，已完成 ' + mark.done + ' 项' : '';

    return day.dateKey + today + selected + counts;
  }

  /**
   * `ForEach` 的键必须带上「选中 / 今天」状态。
   *
   * `ForEach` 按 key 做增量更新：只把 `dateKey` 当键时，切换选中日期（`value` 变了但网格没变）
   * 不会重建格子，选中高亮就会停在旧日期上。把状态塞进键里，状态一变键就变，格子必然重建。
   */
  private dayCellKey(day: CalendarDay): string {
    const selected = this.isSelected(day) ? '1' : '0';
    const today = day.isToday ? '1' : '0';
    return `${day.dateKey}|${today}|${selected}`;
  }

  private weekRowKey(week: CalendarDay[], rowIndex: number): string
  {
    const first = week.length > 0 ? week[0].dateKey : '';

    return rowIndex.toString() + '|' + first + '|' + this.viewMonth.toString() + '|' + this.value +
      '|' + this.markRevision.toString();
  }

  /** 头部切换月份，底部可返回今天。 */
  @Builder
  MonthNav() {
    Row({ space: SPACING.xs }) {
      Text('‹')
        .fontSize(TYPE.display)
        .lineHeight(LEADING.display)
        .backgroundColor($r('app.color.section_fill'))
        .borderRadius(CORNER.control)
        .fontColor($r('app.color.brand'))
        .width(TOUCH_MIN)
        .height(TOUCH_MIN)
        .textAlign(TextAlign.Center)
        .accessibilityText('上一个月')
        .onClick(() => {
          this.shiftView(-1);
        })

      Text(this.monthTitle.length > 0 ? this.monthTitle : '—')
        .fontSize(TYPE.section)
        .lineHeight(LEADING.section)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .layoutWeight(1)
        .textAlign(TextAlign.Center)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })

      Text('›')
        .fontSize(TYPE.display)
        .lineHeight(LEADING.display)
        .backgroundColor($r('app.color.section_fill'))
        .borderRadius(CORNER.control)
        .fontColor($r('app.color.brand'))
        .width(TOUCH_MIN)
        .height(TOUCH_MIN)
        .textAlign(TextAlign.Center)
        .accessibilityText('下一个月')
        .onClick(() => {
          this.shiftView(1);
        })

    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  /** 星期表头（首列跟随 `weekStart`）。 */
  @Builder
  WeekdayHeader() {
    Row() {
      ForEach(
        weekdayLabels(this.weekStart),
        (label: string) => {
          Text(label)
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontWeight(FontWeight.Medium)
            .fontColor(label === '六' || label === '日' ? $r('app.color.accent') : $r('app.color.text_secondary'))
            .layoutWeight(1)
            .height(SPACING.xl)
            .textAlign(TextAlign.Center)
        },
        (label: string) => label
      )
    }
    .width('100%')
    .backgroundColor($r('app.color.section_fill'))
    .borderRadius(CORNER.control)
  }

  private markFor(day: CalendarDay): DayMarks
  {

    return this.marks[day.dateKey] ?? { colors: [], total: 0, due: 0, done: 0 };
  }

  /** 选中日采用浅色标记，保留整格底色和待办、截止、完成三种含义。 */
  private dotColor(kind: string, selected: boolean): Resource
  {
    if (selected)
    {

      return kind === 'done' ? $r('app.color.selected_done') :
        (kind === 'due' ? $r('app.color.selected_due') : $r('app.color.selected_pending'));
    }

    return kind === 'done' ? $r('app.color.day_done') :
      (kind === 'due' ? $r('app.color.day_due') : $r('app.color.day_pending'));
  }

  @Builder
  MarkLine(mark: DayMarks, day: CalendarDay)
  {
    Row({ space: 2 })
    {
      ForEach(mark.colors, (kind: string) =>
      {
        Row()
          .width(5)
          .height(5)
          .borderRadius(3)
          .backgroundColor(this.dotColor(kind, this.isSelected(day)))
      }, (kind: string, index: number): string => kind + index.toString())
      if (mark.total > 3)
      {
        Text('+' + (mark.total - 3))
          .fontSize(TYPE.meta)
          .minFontSize(7)
          .maxFontSize(10)
          .maxLines(1)
          .height(12)
          .layoutWeight(1)
          .fontColor(this.isSelected(day) ? $r('app.color.text_inverse') : $r('app.color.text_primary'))
      }
    }
    .height(12)
    .width('100%')
    .padding({ left: 2, right: 2 })
    .justifyContent(FlexAlign.Center)
  }

  /** 单个日期格：高度 ≥ `TOUCH_MIN`，选中 = 品牌底反白，今天 = 品牌描边。 */
  @Builder
  dayCell(day: CalendarDay)
  {
    Column()
    {
      Text(`${day.day}`)
        .fontSize(TYPE.label)
        .lineHeight(LEADING.label)
        .fontWeight(this.isSelected(day) || day.isToday ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.dayTextColor(day))
        .textAlign(TextAlign.Center)
        .maxLines(1)
      if (this.loadMarks)
      {
        this.MarkLine(this.markFor(day), day)
      }
    }
    .layoutWeight(1)
    .height(TOUCH_MIN)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(this.spokenDay(day))
    .borderRadius(CORNER.control)
    .backgroundColor(this.isSelected(day) ? $r('app.color.brand_solid')
      : (day.isToday ? $r('app.color.brand_soft') : $r('app.color.surface')))
    .border({
      width: this.needsTodayOutline(day) ? DIVIDER : 0,
      color: $r('app.color.brand')
    })
    .onClick(() => {
      this.onPick(day.dateKey);
    })
  }

  /** 6 行 × 7 列网格。 */
  @Builder
  MonthGrid() {
    Column({ space: SPACING.xs }) {
      ForEach(
        this.weeks,
        (week: CalendarDay[]) => {
          Row() {
            ForEach(
              week,
              (day: CalendarDay) => {
                this.dayCell(day);
              },
              (day: CalendarDay) => this.dayCellKey(day)
            )
          }
          .width('100%')
        },
        (week: CalendarDay[], rowIndex: number) => this.weekRowKey(week, rowIndex)
      )
    }
    .width('100%')
  }

  @Builder
  Footer()
  {
    Row()
    {
      Text('回到今天')
        .fontSize(TYPE.label)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.brand'))
        .height(TOUCH_MIN)
        .padding({ left: SPACING.md, right: SPACING.md })
        .onClick(() => this.pickToday())
      Blank()
      Text('关闭')
        .fontSize(TYPE.label)
        .fontColor($r('app.color.text_secondary'))
        .height(TOUCH_MIN)
        .padding({ left: SPACING.md, right: SPACING.md })
        .accessibilityText('关闭月历')
        .onClick(() => this.onClose())
    }
    .width('100%')
    .border({ width: { top: DIVIDER }, color: $r('app.color.section_stroke') })
  }

  build() {
    Column({ space: SPACING.sm }) {
      this.MonthNav()
      this.WeekdayHeader()
      if (this.weeks.length > 0) {
        this.MonthGrid()
      }
      if (this.showFooter)
      {
        this.Footer()
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: PANEL_MAX_WIDTH })
    .padding(SPACING.sm)
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
    .border({ width: this.showFooter ? DIVIDER : 0, color: $r('app.color.section_stroke') })
    .onClick(() => {
      if (this.closeOnBlank) {
        this.onClose();
      }
    })
  }
}
