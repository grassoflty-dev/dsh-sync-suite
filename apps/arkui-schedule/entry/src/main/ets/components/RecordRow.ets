import { formatClock } from '../common/date';
import { recordDateKey } from '../model/jsonl';
import type { ScheduleRecord } from '../model/types';
import { DIVIDER, FONT, LINE_HEIGHT, SPACING, TOUCH_MIN } from '../common/uiTokens';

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
  /** 是否选中（主从布局的左侧列表用：浅蓝底 + 2vp 品牌竖条）。 */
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
    const parts: string[] = [this.timeLabel()];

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
            .fontSize(FONT.body)
            .lineHeight(LINE_HEIGHT.body)
            .fontWeight(this.record.done ? FontWeight.Normal : FontWeight.Medium)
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
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(this.showDate ? 2 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .textAlign(TextAlign.Start)
          if (this.hasAi() || this.attachmentCount() > 0)
          {
            Text(this.extraInfo())
              .fontSize(FONT.caption)
              .fontColor($r('app.color.brand'))
              .fontWeight(FontWeight.Medium)
              .lineHeight(LINE_HEIGHT.caption)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .constraintSize({ minHeight: TOUCH_MIN })
        .accessibilityGroup(true)
        .accessibilityText(this.displayTitle() + (this.record.done ? '，已完成，' : '，未完成，') +
          this.recordContext() + ' ' + this.extraInfo())
        .onClick(() =>
        {
          this.onOpen(this.record.id);
        })

        if (this.onDelete !== null)
        {
          Text('删除')
            .fontSize(FONT.caption)
            .lineHeight(LINE_HEIGHT.caption)
            .fontColor($r('app.color.danger'))
            .height(TOUCH_MIN)
            .constraintSize({ minWidth: TOUCH_MIN })
            .accessibilityText('删除日程，' + this.displayTitle())
            .padding({ left: SPACING.xs, right: SPACING.xs })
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
      .padding({ top: SPACING.md, bottom: SPACING.md, left: SPACING.xs, right: SPACING.sm })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(this.selected ? $r('app.color.brand_soft') : $r('app.color.surface'))
      .border({
        width: { left: SPACING.xs },
        color: { left: this.selected ? $r('app.color.brand') : $r('app.color.surface') }
      })

      Divider()
        .strokeWidth(DIVIDER)
        .color($r('app.color.divider'))
    }
    .width('100%')
  }
}
