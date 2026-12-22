import { FONT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';
import type { TimelineGroup } from '../model/timelineGroups';
import { timelineGroups } from '../services/timelineGroups';
import { recordWriter } from '../services/recordWriter';
import { describeError } from '../services/scheduleStore';
import { ActionButton } from './ActionButton';

export function timelineLabel(groups: TimelineGroup[], id: string): string
{
  const match = groups.find((group: TimelineGroup): boolean => group.id === id);

  if (id.length === 0)
  {
    return '未关联';
  }

  return match === undefined ? '时间线暂不可用' : match.name;
}

@Component
export struct TimelineChooser
{
  @Prop groups: TimelineGroup[] = [];
  @Prop selectedId: string = '';
  @Prop allowClear: boolean = false;
  onSelect: (id: string) => void = (): void => {};
  @State query: string = '';
  @State errorText: string = '';

  private matches(): TimelineGroup[]
  {
    const keyword = this.query.trim().toLowerCase();

    return this.groups.filter((group: TimelineGroup): boolean =>
      group.name.toLowerCase().includes(keyword));
  }

  private create(): void
  {
    try
    {
      const group = timelineGroups.create(this.query.trim());

      recordWriter.triggerSync();
      this.onSelect(group.id);
    }
    catch (error)
    {
      this.errorText = describeError(error);
    }
  }

  private displayName(group: TimelineGroup): string
  {
    const duplicate = this.groups.some((item: TimelineGroup): boolean =>
      item.id !== group.id && item.name === group.name);

    return duplicate ? group.name + ' · ' + group.id.slice(0, 6) : group.name;
  }

  @Builder
  Choice(group: TimelineGroup)
  {
    Row({ space: SPACING.sm })
    {
      Column()
      {
      }
      .height(SPACING.xl)
      .width(SPACING.xs)
      .borderRadius(RADIUS.sm)
      .backgroundColor(group.id === this.selectedId ? $r('app.color.brand') : $r('app.color.selection_stroke'))
      Text(this.displayName(group))
        .fontSize(FONT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .layoutWeight(1)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(group.id === this.selectedId ? '已选' : (this.allowClear ? '选择' : '查看'))
        .fontSize(FONT.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.brand'))
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN + SPACING.sm })
    .padding({ left: SPACING.sm, right: SPACING.sm })
    .backgroundColor(group.id === this.selectedId ? $r('app.color.brand_soft') : $r('app.color.surface'))
    .borderRadius(RADIUS.sm)
    .accessibilityGroup(true)
    .accessibilityText(this.displayName(group) + (group.id === this.selectedId ? '，已选' : ''))
    .onClick(() => this.onSelect(group.id))
  }

  build()
  {
    Column({ space: SPACING.xs })
    {
      Row({ space: SPACING.sm })
      {
        TextInput({ text: this.query, placeholder: '搜索或新建时间线' })
          .layoutWeight(1)
          .height(TOUCH_MIN)
          .fontSize(FONT.body)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.field_fill'))
          .borderRadius(RADIUS.sm)
          .placeholderColor($r('app.color.text_secondary'))
          .accessibilityText('时间线名称')
          .onChange((text: string): void =>
          {
            this.query = text;
            this.errorText = '';
          })
        ActionButton({
          label: '新建',
          actionEnabled: this.query.trim().length > 0,
          disabledReason: '请先输入时间线名称',
          onTap: (): void => this.create()
        })
      }
      .width('100%')
      if (this.errorText.length > 0)
      {
        Text(this.errorText)
          .fontSize(FONT.caption)
          .fontColor($r('app.color.danger'))
      }
      if (this.allowClear && this.selectedId.length > 0)
      {
        ActionButton({
          label: '不关联时间线',
          variant: 'ghost',
          onTap: (): void => this.onSelect('')
        })
      }
      if (this.matches().length === 0 && this.errorText.length === 0)
      {
        Text(this.query.trim().length === 0 ? '输入名称，新建第一条时间线' : '没有匹配的时间线，可用此名称新建')
          .fontSize(FONT.caption)
          .fontColor($r('app.color.text_secondary'))
          .padding(SPACING.sm)
      }
      if (!this.allowClear && this.matches().length > 0)
      {
        Text((this.query.trim().length > 0 ? '匹配 ' : '共 ') + this.matches().length + ' 条时间线')
          .fontSize(FONT.caption)
          .fontColor($r('app.color.text_secondary'))
          .padding({ top: SPACING.sm, bottom: SPACING.xs })
      }
      List({ space: SPACING.xs })
      {
        ForEach(this.matches(), (group: TimelineGroup) =>
        {
          ListItem()
          {
            this.Choice(group)
          }
        }, (group: TimelineGroup): string => group.id + group.revision)
      }
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
