import { SPACING, TOUCH_MIN } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { DEFAULT_SPACE, TimelineGroup } from '../model/timelineGroups';
import { timelineGroups } from '../services/timelineGroups';
import { widgetStore } from '../services/widgetStore';
import { recordWriter } from '../services/recordWriter';
import { describeError } from '../services/scheduleStore';

@Component
export struct SpacePicker
{
  @Prop spaces: TimelineGroup[] = [];
  @Prop active: string = DEFAULT_SPACE;
  @Prop moving: boolean = false;
  @Prop unlinking: boolean = false;
  onChoice: (id: string) => void = (): void => {};
  onClose: () => void = (): void => {};
  @State mode: string = '';
  @State name: string = '';
  @State problem: string = '';
  @State target: string = '';
  private revision: string = '';
  @State showTitles: boolean = false;

  aboutToAppear(): void
  {
    this.showTitles = widgetStore.showsTitles(this.active);
  }

  private begin(rename: boolean): void
  {
    const current: TimelineGroup | undefined = this.spaces.find((item: TimelineGroup): boolean =>
      item.id === this.active);

    this.name = rename && current ? current.name : '';
    this.revision = current ? current.revision : '';
    this.mode = rename ? '重命名当前空间' : '新建空间';
    this.problem = '';
  }

  private saveName(): void
  {
    try
    {
      const item: TimelineGroup = this.mode === '新建空间' ? timelineGroups.createSpace(this.name) :
        timelineGroups.renameSpace(this.active, this.name, this.revision);

      recordWriter.triggerSync();
      this.onChoice(item.id);
    }
    catch (error)
    {
      this.problem = describeError(error);
    }
  }

  @Builder
  action(label: string, handler: () => void, primary: boolean = false)
  {
    Button(label)
      .height(TOUCH_MIN)
      .fontSize(TYPE.label)
      .fontColor(primary ? $r('app.color.text_inverse') : $r('app.color.brand'))
      .backgroundColor(primary ? $r('app.color.brand_solid') : $r('app.color.brand_soft'))
      .borderRadius(CORNER.control)
      .layoutWeight(1)
      .onClick(handler)
  }

  build()
  {
    Scroll()
    {
      Column({ space: SPACING.md })
      {
        Row({ space: SPACING.sm })
        {
          Text(this.mode || (this.moving ? '移动到空间' : '切换空间'))
            .fontSize(TYPE.heading)
            .lineHeight(LEADING.heading)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .layoutWeight(1)
          Button('取消')
            .height(TOUCH_MIN)
            .backgroundColor($r('app.color.surface'))
            .fontColor($r('app.color.brand'))
            .fontSize(TYPE.label)
            .onClick(() => this.onClose())
        }
        .width('100%')

        if (this.mode)
        {
          TextInput({ text: this.name, placeholder: '空间名称' })
            .fontSize(TYPE.body)
            .fontColor($r('app.color.text_primary'))
            .backgroundColor($r('app.color.field_fill'))
            .maxLength(60)
            .accessibilityText('空间名称')
            .onChange((value: string) =>
            {
              this.name = value;
              this.problem = '';
            })
          if (this.problem)
          {
            Text(this.problem)
              .fontSize(TYPE.label)
              .fontColor($r('app.color.danger'))
          }
          Row({ space: SPACING.sm })
          {
            this.action('返回', (): void =>
            {
              this.mode = '';
            })
            this.action(this.mode === '新建空间' ? '创建并切换' : '保存', (): void => this.saveName(), true)
          }
          .width('100%')
        }
        else
        {
          if (this.moving)
          {
            Text(this.unlinking ? '移动会解除原时间线关联，所有日期同步移到新空间。' :
              '这条事项会连同所有日期和附件一起移动。')
              .fontColor($r('app.color.text_secondary'))
              .fontSize(TYPE.label)
              .width('100%')
          }
          ForEach(this.spaces, (item: TimelineGroup) =>
          {
            if (!this.moving || item.id !== this.active)
            {
              Button()
              {
                Row({ space: SPACING.sm })
                {
                  Text(item.name)
                    .fontSize(TYPE.body)
                    .lineHeight(LEADING.body)
                    .fontColor($r('app.color.text_primary'))
                    .layoutWeight(1)
                  if (item.id === (this.moving ? this.target : this.active))
                  {
                    Text('✓')
                      .fontSize(TYPE.section)
                      .fontColor($r('app.color.accent'))
                  }
                }
                .width('100%')
                .padding(SPACING.sm)
              }
              .width('100%')
              .constraintSize({ minHeight: TOUCH_MIN + SPACING.xs })
              .borderRadius(CORNER.control)
              .backgroundColor(item.id === (this.moving ? this.target : this.active) ?
                $r('app.color.accent_soft') : $r('app.color.section_fill'))
              .accessibilityText(item.name + (item.id === (this.moving ? this.target : this.active) ? '，已选中' : ''))
              .onClick(() =>
              {
                if (this.moving)
                {
                  this.target = item.id;
                }
                else
                {
                  this.onChoice(item.id);
                }
              })
            }
          }, (item: TimelineGroup): string => item.id + item.revision)

          if (!this.moving)
          {
            Row({ space: SPACING.sm })
            {
              Column()
              {
                Text('桌面卡片显示标题')
                  .fontSize(TYPE.body)
                  .fontColor($r('app.color.text_primary'))
                Text('仅限当前空间，关闭后只显示数量')
                  .fontSize(TYPE.meta)
                  .fontColor($r('app.color.text_secondary'))
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.showTitles })
                .selectedColor($r('app.color.brand_solid'))
                .accessibilityText('桌面卡片显示当前空间的未完成事项标题')
                .onChange((value: boolean) =>
                {
                  try
                  {
                    widgetStore.setTitles(this.active, value);
                    this.showTitles = value;
                    this.problem = '';
                  }
                  catch
                  {
                    this.showTitles = widgetStore.showsTitles(this.active);
                    this.problem = '无法更新卡片设置，请重试';
                  }
                })
            }
            .width('100%')
            .constraintSize({ minHeight: TOUCH_MIN })
            if (this.problem)
            {
              Text(this.problem)
                .fontSize(TYPE.label)
                .fontColor($r('app.color.danger'))
            }
          }
          Row({ space: SPACING.sm })
          {
            if (this.moving)
            {
              this.action('确认移动', (): void => this.onChoice(this.target), true)
            }
            else
            {
              this.action('重命名', (): void => this.begin(true))
              this.action('新建空间', (): void => this.begin(false), true)
            }
          }
          .width('100%')
          .enabled(!this.moving || this.target.length > 0)
          .opacity(this.moving && !this.target ? 0.5 : 1)
        }
      }
      .width('100%')
      .padding(SPACING.lg)
    }
    .width('92%')
    .constraintSize({ maxHeight: '82%', maxWidth: 460 })
    .backgroundColor($r('app.color.surface'))
    .borderRadius(CORNER.panel)
  }
}
