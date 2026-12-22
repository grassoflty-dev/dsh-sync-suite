import { TYPE, LEADING } from '../../common/visual';

/** 字段标题（标签，占满一行、左对齐）。 */
@Builder
export function FieldLabel(text: string)
{
  Text(text)
    .fontSize(TYPE.label)
    .lineHeight(LEADING.label)
    .fontWeight(FontWeight.Medium)
    .fontColor($r('app.color.text_primary'))
    .width('100%')
    .textAlign(TextAlign.Start)
}

/** 字段内联错误：danger 令牌（深色模式同样可见），与灰色说明文字区分开。 */
@Builder
export function ErrorText(text: string)
{
  Text(text)
    .fontSize(TYPE.meta)
    .lineHeight(LEADING.meta)
    .fontColor($r('app.color.danger'))
    .width('100%')
    .textAlign(TextAlign.Start)
}

/** 说明允许换行，避免窄屏缺失关键条件。 */
@Builder
export function HintLine(text: string)
{
  Text(text)
    .fontSize(TYPE.meta)
    .lineHeight(LEADING.meta)
    .fontColor($r('app.color.text_secondary'))
    .width('100%')
    .textAlign(TextAlign.Start)
}

/** 字段下方的说明。 */
@Builder
export function FieldNote(text: string)
{
  Text(text)
    .fontSize(TYPE.meta)
    .lineHeight(LEADING.meta)
    .fontColor($r('app.color.text_secondary'))
    .width('100%')
    .textAlign(TextAlign.Start)
}
