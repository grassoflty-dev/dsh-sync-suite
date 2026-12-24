import { SPACING, TOUCH_MIN } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import type { TimelineGroup } from '../model/timelineGroups';
import { DEFAULT_SPACE, spaceOf } from '../model/timelineGroups';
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
  @Prop spaceId: string = DEFAULT_SPACE;
  @Prop groups: TimelineGroup[] = [];
  @Prop overview: boolean = false;
  @Prop progress: Record<string, string> = {};
  @Prop selectedId: string = '';
  @Prop allowClear: boolean = false;
  onSelect: (id: string) => void = (): void => {};
  @State query: string = '';
  @State errorText: string = '';

  private matches(): TimelineGroup[]
  {
    const keyword = this.query.trim().toLowerCase();

    return this.groups.filter((group: TimelineGroup): boolean =>
      spaceOf(group) === this.spaceId && group.name.toLowerCase().includes(keyword));
  }

  private exactMatches(): TimelineGroup[]
  {
    const name: string = this.query.trim();

    return this.groups.filter((group: TimelineGroup): boolean => spaceOf(group) === this.spaceId && group.name === name);
  }

  private create(): void
  {
    const existing: TimelineGroup[] = this.exactMatches();

    if (existing.length > 1)
    {
      this.errorText = '有多条同名时间线，请在下方按编号选择。';

      return;
    }
    if (existing.length === 1)
    {
      this.onSelect(existing[0].id);

      return;
    }
    try
    {
      const group = timelineGroups.create(this.query.trim(), this.spaceId);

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
      spaceOf(item) === this.spaceId && item.id !== group.id && item.name === group.name);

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
      .borderRadius(CORNER.control)
      .backgroundColor(group.id === this.selectedId ? $r('app.color.timeline') : $r('app.color.border'))
      Column()
      {
        Text(this.displayName(group))
          .fontSize(TYPE.body)
          .lineHeight(LEADING.body)
          .fontWeight(group.id === this.selectedId ? FontWeight.Bold : FontWeight.Medium)
          .fontColor(group.id === this.selectedId ? $r('app.color.timeline') : $r('app.color.text_primary'))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.overview)
        {
          Text(this.progress[group.id] || '暂无日程')
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.text_secondary'))
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Text(group.id === this.selectedId ? '已选' : (this.allowClear ? '选择' : '查看'))
        .fontSize(TYPE.meta)
        .fontWeight(FontWeight.Medium)
        .fontColor(group.id === this.selectedId ? $r('app.color.timeline') : $r('app.color.text_secondary'))
    }
    .width('100%')
    .constraintSize({ minHeight: TOUCH_MIN + SPACING.sm })
    .padding({ left: SPACING.sm, right: SPACING.sm })
    .backgroundColor(group.id === this.selectedId ? $r('app.color.timeline_soft') : $r('app.color.surface'))
    .borderRadius(CORNER.control)
    .accessibilityGroup(true)
    .accessibilityText(this.displayName(group) + (this.overview ? '，' + (this.progress[group.id] || '暂无日程') : '') +
      (group.id === this.selectedId ? '，已选' : ''))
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
          .fontSize(TYPE.body)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.field_fill'))
          .borderRadius(CORNER.control)
          .placeholderColor($r('app.color.text_secondary'))
          .accessibilityText('时间线名称')
          .onChange((text: string): void =>
          {
            this.query = text;
            this.errorText = '';
          })
        ActionButton({
          label: this.exactMatches().length > 0 ? (this.allowClear ? '选择' : '查看') : '新建',
          actionEnabled: this.query.trim().length > 0,
          disabledReason: '请先输入时间线名称',
          onTap: (): void => this.create()
        })
      }
      .width('100%')
      if (this.errorText.length > 0)
      {
        Text(this.errorText)
          .fontSize(TYPE.meta)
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
          .fontSize(TYPE.meta)
          .fontColor($r('app.color.text_secondary'))
          .padding(SPACING.sm)
      }
      if (this.matches().length > 0)
      {
        Text((this.query.trim().length > 0 ? '匹配 ' : '共 ') + this.matches().length + ' 条时间线')
          .fontSize(TYPE.meta)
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
