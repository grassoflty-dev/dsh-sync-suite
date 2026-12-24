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
  summary()
  {
    Row({ space: 6 })
    {
      Text('待办 ' + this.pending)
        .fontSize(FONT.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.brand'))
        .minFontSize(10)
        .maxFontSize(FONT.caption)
        .maxLines(1)
        .layoutWeight(1)
      Text('完成 ' + (this.total - this.pending))
        .fontSize(FONT.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.success'))
        .minFontSize(10)
        .maxFontSize(FONT.caption)
        .maxLines(1)
        .layoutWeight(1)
    }
    .height(24)
    .width('100%')
    Progress({ value: this.total - this.pending, total: this.total, type: ProgressType.Linear })
      .color($r('app.color.success'))
      .backgroundColor($r('app.color.control_fill'))
      .width('100%')
      .height(4)
      .margin({ top: 2, bottom: 5 })
  }

  build()
  {
    Stack({ alignContent: Alignment.TopEnd })
    {
      Column()
      {
        Row({ space: 8 })
        {
          Text('今日日程')
            .fontSize(FONT.body)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .minFontSize(12)
            .maxFontSize(FONT.body)
          if (this.wide)
          {
            Text(this.date)
              .fontSize(FONT.caption)
              .maxLines(1)
              .fontColor($r('app.color.text_secondary'))
          }
        }
        .width('100%')
        .height(24)
        .padding({ right: 32 })
        if (!this.wide)
        {
          Text(this.date.slice(5) + (this.stale ? '' : '   共 ' + this.total + ' 项'))
            .fontSize(FONT.caption)
            .minFontSize(10)
            .maxFontSize(FONT.caption)
            .fontColor($r('app.color.text_secondary'))
            .maxLines(1)
        }
        if (this.stale)
        {
          this.message('打开日程更新')
        }
        else if (this.total === 0)
        {
          this.message('今天暂无日程')
        }
        else
        {
          this.summary()
          if (this.pending === 0)
          {
            this.message('今天已全部完成')
          }
          else if (this.titles && this.rows.length > 0)
          {
            Row({ space: 10 })
            {
              this.titleColumn(0, 3)
              if (this.wide && this.rows.length > 3)
              {
                this.titleColumn(3, 6)
              }
            }
            .width('100%')
            .layoutWeight(1)
          }
          else
          {
            this.message('共 ' + this.total + ' 项 · 查看日程')
          }
        }
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Start)
      .onClick(() =>
      {
        this.open('today');
      })
      Text('＋')
        .width(32)
        .height(32)
        .accessibilityText('新建今日日程')
        .fontSize(FONT.title)
        .fontWeight(FontWeight.Medium)
        .textAlign(TextAlign.Center)
        .fontColor($r('app.color.brand'))
        .backgroundColor($r('app.color.brand_soft'))
        .borderRadius(16)
        .onClick(() =>
        {
          this.open('new');
        })
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .backgroundColor($r('app.color.surface'))
  }
}
