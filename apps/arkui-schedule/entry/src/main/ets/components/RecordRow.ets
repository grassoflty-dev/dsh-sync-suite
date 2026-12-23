import { formatClock, localDateKey } from '../common/date';
import { validDueDate } from '../model/scheduleRange';
import { recordDateKey } from '../model/jsonl';
import type { ScheduleRecord } from '../model/types';
import { DIVIDER, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';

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
  @Prop selected: boolean = false;
  @Prop showDate: boolean = true;

  private attachmentCount(): number {
    const list = this.record.attachments;
    return list === undefined ? 0 : list.length;
  }

  private displayTitle(): string {
    const title = this.record.title.trim();
    return title.length > 0 ? title : '(未命名日程)';
  }

  /** 当日列表已有完整日期，跨日列表逐行显示日期。 */
  private timeLabel(): string
  {
    const clock = formatClock(this.record.ts);
    const date = recordDateKey(this.record.ts);
    const due: string = this.record.dueDate || '';

    if (due && validDueDate(date, due))
    {
      const late: boolean = !this.record.done && due < localDateKey(new Date());

      return (this.showDate ? date + ' 起 · ' : clock + ' · ') + (late ? '已逾期 ' : '截止 ') + due;
    }
    if (clock.length === 0)
    {
      return this.record.ts;
    }

    return this.showDate && date.length === 10 ? date + '  ' + clock : clock;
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

    if (this.record.author.length > 0)
    {
      parts.push(this.record.author);
    }

    return parts.join(' · ');
  }

  private extraInfo(): string
  {
    const labels: string[] = [];

    if (this.attachmentCount() > 0)
    {
      labels.push(`媒体 ${this.attachmentCount()} 项`);
    }
    if (this.hasAi())
    {
      labels.push('AI 已整理');
    }

    return labels.join(' · ');
  }

  build()
  {
    Column()
    {
      Row({ space: SPACING.sm })
      {
        Checkbox({ name: `record-${this.record.id}` })
          .select(this.record.done)
          .selectedColor($r('app.color.brand_solid'))
          .accessibilityText((this.record.done ? '标为未完成，' : '标为已完成，') + this.displayTitle())
          .width(TOUCH_MIN)
          .height(TOUCH_MIN)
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

          Text(this.recordContext())
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor(this.showDate && !this.record.done ? $r('app.color.brand') : $r('app.color.text_secondary'))
            .maxLines(this.showDate || this.record.dueDate ? 2 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .textAlign(TextAlign.Start)
          if (this.hasAi() || this.attachmentCount() > 0)
          {
            Text(this.extraInfo())
              .fontSize(TYPE.meta)
              .fontColor($r('app.color.accent'))
              .fontWeight(FontWeight.Medium)
              .lineHeight(LEADING.meta)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .padding({ left: SPACING.sm, right: SPACING.sm })
              .backgroundColor($r('app.color.accent_soft'))
              .borderRadius(CORNER.pill)
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .constraintSize({ minHeight: TOUCH_MIN })
        .accessibilityGroup(true)
        .accessibilityText(this.displayTitle() + (this.record.done ? '，' : '，未完成，') +
          this.recordContext() + ' ' + this.extraInfo())
        .onClick(() =>
        {
          this.onOpen(this.record.id);
        })

        if (this.onDelete !== null)
        {
          Text('删除')
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.danger'))
            .height(TOUCH_MIN)
            .constraintSize({ minWidth: TOUCH_MIN })
            .accessibilityText('删除日程，' + this.displayTitle())
            .padding({ left: SPACING.sm, right: SPACING.sm })
            .backgroundColor($r('app.color.section_fill'))
            .borderRadius(CORNER.control)
            .textAlign(TextAlign.Center)
            .flexShrink(0)
            .onClick(() =>
            {
              const handler: ((id: string) => void) | null = this.onDelete;

              if (handler !== null)
              {
                handler(this.record.id);
              }
            })
        }
      }
      .width('100%')
      .padding({ top: SPACING.lg, bottom: SPACING.lg, left: SPACING.xs, right: SPACING.md })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(this.selected ? $r('app.color.brand_soft') : $r('app.color.surface'))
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
