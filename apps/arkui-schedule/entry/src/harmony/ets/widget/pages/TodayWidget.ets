import { FONT } from '../../common/uiTokens';

const storage: LocalStorage = new LocalStorage();

@Entry(storage)
@Component
struct TodayWidget
{
  @LocalStorageProp('wide') wide: boolean = false;
  @LocalStorageProp('date') date: string = '';
  @LocalStorageProp('total') total: number = 0;
  @LocalStorageProp('pending') pending: number = 0;
  @LocalStorageProp('hasBreakdown') hasBreakdown: boolean = false;
  @LocalStorageProp('dueToday') dueToday: number = 0;
  @LocalStorageProp('later') later: number = 0;
  @LocalStorageProp('stale') stale: boolean = true;
  @LocalStorageProp('titles') titles: boolean = false;
  @LocalStorageProp('rows') rows: string[] = [];

  private open(action: string): void
  {
    postCardAction(this, {
      action: 'router',
      abilityName: 'EntryAbility',
      params: { widgetAction: action }
    });
  }

  @Builder
  titleColumn(from: number, to: number)
  {
    Column()
    {
      ForEach(this.rows.slice(from, to), (title: string) =>
      {
        Row({ space: 6 })
        {
          Text('')
            .width(5)
            .height(5)
            .borderRadius(3)
            .backgroundColor($r('app.color.brand'))
          Text(title)
            .layoutWeight(1)
            .fontSize(FONT.caption)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .width('100%')
        .layoutWeight(1)
      }, (title: string, index: number): string => index.toString() + title)
    }
    .height('100%')
    .layoutWeight(1)
  }

  @Builder
  message(value: string)
  {
    Text(value)
      .fontColor($r('app.color.text_secondary'))
      .fontSize(FONT.caption)
      .maxLines(1)
      .minFontSize(11)
      .maxFontSize(FONT.caption)
      .layoutWeight(1)
      .width('100%')
  }

  @Builder
  metric(label: string, count: number, urgent: boolean)
  {
    Row({ space: 5 })
    {
      Text(label)
        .fontColor(urgent ? $r('app.color.warning') : $r('app.color.text_secondary'))
        .fontSize(FONT.caption)
        .minFontSize(10)
        .maxFontSize(FONT.caption)
        .maxLines(1)
        .layoutWeight(1)
      Text(count.toString())
        .fontSize(FONT.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(urgent ? $r('app.color.warning') : $r('app.color.text_primary'))
        .maxLines(1)
    }
    .layoutWeight(1)
    .width('100%')
  }

  @Builder
  overview()
  {
    Text('待办 ' + this.pending)
      .fontColor(this.pending > 0 ? $r('app.color.brand') : $r('app.color.success'))
      .fontSize(FONT.title)
      .fontWeight(FontWeight.Bold)
      .minFontSize(13)
      .maxFontSize(FONT.title)
      .maxLines(1)
      .width('100%')
    Progress({ value: this.total - this.pending, total: this.total, type: ProgressType.Linear })
      .color($r('app.color.success'))
      .backgroundColor($r('app.color.control_fill'))
      .width('100%')
      .height(5)
      .margin({ top: 5, bottom: 5 })
    Text('已完成 ' + (this.total - this.pending) + ' / ' + this.total)
      .fontSize(FONT.caption)
      .fontColor($r('app.color.text_secondary'))
      .minFontSize(10)
      .maxFontSize(FONT.caption)
      .maxLines(1)
      .width('100%')
  }

  @Builder
  compactAgenda()
  {
    Column()
    {
      this.overview()
      if (this.pending > 0 && this.titles && this.rows.length > 0)
      {
        Text(this.rows[0])
          .fontSize(FONT.caption)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 4 })
          .width('100%')
      }
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  wideAgenda()
  {
    Row({ space: 10 })
    {
      Column()
      {
        this.overview()
      }
      .width('34%')
      .alignItems(HorizontalAlign.Start)
      Row()
        .width(1)
        .height('85%')
        .backgroundColor($r('app.color.section_stroke'))
      if (this.pending === 0)
      {
        this.message('今天已全部完成')
      }
      else if (this.titles && this.rows.length > 0)
      {
        this.titleColumn(0, 3)
        if (this.rows.length > 3)
        {
          this.titleColumn(3, 6)
        }
      }
      else if (this.hasBreakdown)
      {
        Column()
        {
          this.metric('今天截止', this.dueToday, this.dueToday > 0)
          this.metric('以后截止', this.later, false)
          this.metric('无截止日期', this.pending - this.dueToday - this.later, false)
        }
        .height('100%')
        .layoutWeight(1)
      }
      else
      {
        this.message('打开日程更新分类')
      }
    }
    .width('100%')
    .layoutWeight(1)
  }

  build()
  {
    Stack({ alignContent: Alignment.TopEnd })
    {
      Column()
      {
        Row({ space: 6 })
        {
          Text((this.wide ? '今日日程  ' : '今日 ') + this.date.slice(5))
            .fontSize(FONT.body)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .minFontSize(10)
            .maxFontSize(FONT.body)
            .layoutWeight(1)
          if (this.wide && this.titles && this.hasBreakdown && this.dueToday > 0)
          {
            Text('今天截止 ' + this.dueToday)
              .fontSize(FONT.caption)
              .fontColor($r('app.color.warning'))
              .maxLines(1)
              .minFontSize(10)
              .maxFontSize(FONT.caption)
          }
        }
        .width('100%')
        .height(34)
        .padding({ right: this.wide && !this.titles && !this.stale ? 108 : 38 })
        if (this.stale)
        {
          this.message('打开日程更新')
        }
        else if (this.total === 0)
        {
          this.message(this.wide ? '今天暂无日程，点右上角新增' : '今天暂无日程')
        }
        else if (this.wide)
        {
          this.wideAgenda()
        }
        else
        {
          this.compactAgenda()
        }
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Start)
      .onClick(() =>
      {
        this.open('today');
      })
      Row({ space: 6 })
      {
        if (this.wide && !this.titles && !this.stale)
        {
          Text('标题设置')
            .height(34)
            .width(64)
            .fontSize(FONT.caption)
            .maxLines(1)
            .minFontSize(10)
            .maxFontSize(FONT.caption)
            .textAlign(TextAlign.Center)
            .fontColor($r('app.color.brand'))
            .accessibilityText('设置当前空间是否显示桌面卡片标题')
            .onClick(() =>
            {
              this.open('titles');
            })
        }
        Text('＋')
          .width(34)
          .height(34)
          .accessibilityText('新建今日日程')
          .fontSize(FONT.title)
          .fontWeight(FontWeight.Medium)
          .textAlign(TextAlign.Center)
          .fontColor($r('app.color.brand'))
          .backgroundColor($r('app.color.brand_soft'))
          .borderRadius(17)
          .onClick(() =>
          {
            this.open('new');
          })
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor($r('app.color.surface'))
  }
}
