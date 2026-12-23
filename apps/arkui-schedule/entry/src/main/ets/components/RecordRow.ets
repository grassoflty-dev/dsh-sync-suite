import { promptAction } from '@kit.ArkUI';
import { bodyPreview, shortDate, deadlineLabel } from '../model/agenda';
import { formatClock, localDateKey } from '../common/date';
import { recordDateKey } from '../model/jsonl';
import type { ScheduleRecord } from '../model/types';
import { DIVIDER, SPACING } from '../common/uiTokens';
import { TYPE, LEADING } from '../common/visual';

const ROW_HIT: number = 44;

@Component
export struct RecordRow {
  /** 展示用的日程记录（父组件重新加载列表时整体替换，触发刷新）。 */
  @Prop record: ScheduleRecord = {
    id: '',
    ts: '',
    title: '',
    body: '',
    author: '',
    done: false,
    ai_processed: false
  };
  /** 勾选回调：页面负责 appendRecord 追加新记录。 */
  onToggle: (id: string, done: boolean) => void = () => {};
  /** 点击行回调：进入详情（紧凑屏跳页 / 主从布局切右栏）。 */
  onOpen: (id: string) => void = () => {};
  /**
   * 删除回调（软删除 + 撤销由页面负责）；`null` = 不渲染删除按钮。
   */
  onDelete: ((id: string) => void) | null = null;
  @Prop occurrenceDay: string = '';
  @Prop timelineName: string = '';
  @Prop expandedPreview: boolean = false;
  @Prop today: string = localDateKey(new Date());
  onTimeline: ((id: string) => void) | null = null;
  @Prop selected: boolean = false;
  @Prop showDate: boolean = true;

  private attachmentCount(): number {
    const list = this.record.attachments;
    return list === undefined ? 0 : list.length;
  }

  private displayTitle(): string
  {
    const title = this.record.title.trim();

    return title.length > 0 ? title : (this.record.inkDocument ? '手写事项' : '未命名日程');
  }

  private preview(): string
  {

    return bodyPreview(this.record);
  }

  private timeLabel(): string
  {
    const clock: string = formatClock(this.record.ts);
    const date: string = recordDateKey(this.record.ts);
    const deadline: string = deadlineLabel(this.record, this.occurrenceDay, this.today).text;

    if (deadline)
    {
      const carry: boolean = this.occurrenceDay.length > 0 && this.occurrenceDay !== date;

      return deadline + (this.showDate ? ' · ' + shortDate(date, this.today) + ' 起' : (carry ? ' · 跨日' : ''));
    }

    return this.showDate && date.length === 10 ? date + '  ' + clock : clock;
  }

  private statusColor(): ResourceColor
  {
    const tone: string = deadlineLabel(this.record, this.occurrenceDay, this.today).tone;

    if (this.record.done)
    {

      return $r('app.color.text_secondary');
    }
    if (tone === 'late')
    {

      return $r('app.color.danger');
    }

    if (tone === 'soon')
    {

      return $r('app.color.warning');
    }

    return tone === 'next' ? $r('app.color.brand') : $r('app.color.text_secondary');
  }

  private hasAi(): boolean {
    return this.record.ai_structured !== undefined && this.record.ai_structured.length > 0;
  }

  private recordContext(): string
  {
    const parts: string[] = [];

    if (this.record.done)
    {
      parts.push('已完成');
    }
    parts.push(this.timeLabel());

    return parts.join(' · ');
  }

  private extraInfo(spoken: boolean = false): string
  {
    const labels: string[] = [];

    if (this.record.inkDocument)
    {
      labels.push('手写');
    }
    else if (this.attachmentCount() > 0)
    {
      labels.push(`媒体 ${this.attachmentCount()} 项`);
    }
    if (this.timelineName)
    {
      labels.push(spoken ? '时间线 ' + this.timelineName : '「' + this.timelineName + '」');
    }
    if (this.hasAi())
    {
      labels.push('AI 已整理');
    }

    if (this.record.author && this.record.author !== '我')
    {
      labels.push(this.record.author);
    }

    return labels.join(' · ');
  }

  private dateDescription(): string
  {
    const start: string = recordDateKey(this.record.ts);
    const due: string = this.record.dueDate || '';

    return deadlineLabel(this.record, this.occurrenceDay, this.today).text && due !== start ?
      start + ' 至 ' + due : start;
  }

  /** 先展示操作范围，跨日事项仍按原始编号删除并保留撤销机会。 */
  private async moreActions(): Promise<void>
  {
    const id: string = this.record.id;
    const timelineId: string = this.record.timelineId || '';
    const openGroup: ((id: string) => void) | null = this.onTimeline;
    const remove: ((id: string) => void) | null = this.onDelete;
    const group: boolean = this.timelineName.length > 0 && openGroup !== null && timelineId.length > 0;
    const buttons: promptAction.Button[] = [
      { text: '查看详情', color: $r('app.color.brand') }
    ];

    if (group)
    {
      buttons.push({ text: '查看时间线', color: $r('app.color.brand') });
    }
    buttons.push({ text: '删除事项', color: $r('app.color.danger') });
    try
    {
      const result: promptAction.ShowDialogSuccessResponse = await promptAction.showDialog({
        title: this.displayTitle(),
        message: this.dateDescription() + (this.record.dueDate && this.record.dueDate > recordDateKey(this.record.ts) ?
          '\n删除将移除所有日期中的同一事项。' : ''),
        buttons: buttons
      });

      if (this.record.id !== id)
      {

        return;
      }
      if (result.index === 0)
      {
        this.onOpen(id);
      }
      else if (result.index === 1 && group && openGroup !== null)
      {
        openGroup(timelineId);
      }
      else if (result.index === buttons.length - 1 && remove !== null)
      {
        remove(id);
      }
    }
    catch
    {

      return;
    }
  }

  build()
  {
    Column()
    {
      Row({ space: SPACING.sm })
      {
        Checkbox({ name: `record-${this.record.id}-${this.occurrenceDay}` })
          .select(this.record.done)
          .selectedColor($r('app.color.brand_solid'))
          .accessibilityText((this.record.done ? '标为未完成，' : '标为已完成，') + this.displayTitle())
          .width(SPACING.xl)
          .height(SPACING.xl)
          .margin({ left: SPACING.sm, right: SPACING.xs, top: SPACING.xs })
          .responseRegion({ x: -10, y: -10, width: ROW_HIT, height: ROW_HIT })
          .focusable(true)
          .onChange((value: boolean) =>
          {
            if (value !== this.record.done)
            {
              this.onToggle(this.record.id, value);
            }
          })

        Column({ space: SPACING.xs })
        {
          Text(this.displayTitle())
            .fontSize(TYPE.section)
            .lineHeight(LEADING.section)
            .fontWeight(this.record.done ? FontWeight.Normal : FontWeight.Bold)
            .fontColor(this.record.done ? $r('app.color.text_secondary') : $r('app.color.text_primary'))
            .decoration({
              type: this.record.done ? TextDecorationType.LineThrough : TextDecorationType.None,
              color: $r('app.color.text_secondary')
            })
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .textAlign(TextAlign.Start)

          if (this.preview())
          {
            Text(this.preview())
              .fontSize(TYPE.label)
              .lineHeight(LEADING.label)
              .fontColor($r('app.color.text_secondary'))
              .maxLines(this.expandedPreview ? 2 : 1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
          Flex({ wrap: FlexWrap.Wrap })
          {
            Text(this.recordContext())
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .maxLines(2)
              .fontColor(this.statusColor())
              .fontWeight(FontWeight.Medium)
              .margin({ right: SPACING.sm })
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.extraInfo())
            {
              Text(this.extraInfo())
                .fontSize(TYPE.meta)
                .lineHeight(LEADING.meta)
                .fontColor($r('app.color.text_secondary'))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }
          .width('100%')
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .constraintSize({ minHeight: ROW_HIT })
        .focusable(true)
        .accessibilityGroup(true)
        .accessibilityText(this.displayTitle() + (this.record.done ? '，' : '，未完成，') +
          this.recordContext() + ' ' + this.dateDescription() + ' ' +
          this.extraInfo(true) + ' ' + this.preview())
        .onClick(() =>
        {
          this.onOpen(this.record.id);
        })

        if (this.onDelete !== null)
        {
          Button('⋯')
            .width(ROW_HIT)
            .height(ROW_HIT)
            .padding(0)
            .fontSize(TYPE.heading)
            .fontColor($r('app.color.text_secondary'))
            .backgroundColor(this.selected ? $r('app.color.field_fill') : $r('app.color.surface'))
            .accessibilityText('更多操作，' + this.displayTitle())
            .flexShrink(0)
            .onClick(() => this.moreActions())
        }
      }
      .width('100%')
      .padding({ top: SPACING.sm, bottom: SPACING.sm, left: SPACING.xs, right: SPACING.xs })
      .alignItems(VerticalAlign.Top)
      .backgroundColor(this.selected ? $r('app.color.field_fill') : $r('app.color.surface'))
      .border({
        width: { left: SPACING.xs },
        color: { left: this.selected ? $r('app.color.brand') : $r('app.color.surface') }
      })

      Divider()
        .strokeWidth(DIVIDER)
        .color($r('app.color.section_stroke'))
    }
    .width('100%')
  }
}
