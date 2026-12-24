import { formBindingData, formInfo, formProvider } from '@kit.FormKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { WidgetView, readWidget } from '../model/widget';

const MAX_BYTES: number = 128 * 1024;
let publishing: boolean = false;
let pendingDir: string = '';

interface CardData extends WidgetView
{
  wide: boolean;
  hasBreakdown: boolean;
}

/** 仅从应用私有目录读取有限长度的桌面快照，异常时清空上次展示的标题。 */
export function widgetView(filesDir: string): WidgetView
{
  const path: string = filesDir + '/today-widget.json';
  let text: string = '';

  try
  {
    const size: number = fs.statSync(path).size;

    if (size > 0 && size <= MAX_BYTES)
    {
      text = fs.readTextSync(path, { length: size });
    }
  }
  catch
  {
    text = '';
  }

  return readWidget(text, Date.now());
}

/** 优先使用系统网格枚举，在预览或缺少枚举时才按卡片宽高比判断。 */
export function resolvedDimension(dimension: number, width: number, height: number): number
{
  if (dimension === formInfo.FormDimension.Dimension_2_2 || dimension === formInfo.FormDimension.Dimension_2_4)
  {

    return dimension;
  }

  return height > 0 && width >= height * 1.5 ?
    formInfo.FormDimension.Dimension_2_4 : formInfo.FormDimension.Dimension_2_2;
}

export function cardBinding(view: WidgetView, dimension: number): formBindingData.FormBindingData
{
  const wide: boolean = dimension === formInfo.FormDimension.Dimension_2_4;
  const data: CardData = {
    wide: wide, date: view.date, total: view.total, pending: view.pending, stale: view.stale,
    hasBreakdown: !view.stale && view.dueToday !== undefined && view.later !== undefined,
    dueToday: view.dueToday ?? 0, later: view.later ?? 0,
    titles: view.titles && !view.stale, rows: view.titles && !view.stale ? view.rows.slice(0, wide ? 6 : 1) : []
  };

  return formBindingData.createFormBindingData(data);
}

/** 移除卡片与刷新可能并发，单个实例失效不能阻止其余实例更新。 */
async function sendCard(id: string, dimension: number, view: WidgetView): Promise<void>
{
  try
  {
    await formProvider.updateForm(id, cardBinding(view, dimension));
  }
  catch
  {

    return;
  }
}

export async function refreshWidget(filesDir: string, id: string, dimension: number = 0): Promise<void>
{
  if (dimension === formInfo.FormDimension.Dimension_2_2 || dimension === formInfo.FormDimension.Dimension_2_4)
  {
    await sendCard(id, dimension, widgetView(filesDir));

    return;
  }
  try
  {
    const info: formInfo.RunningFormInfo = await formProvider.getPublishedRunningFormInfoById(id);

    if (info.formName === 'TodayWidget' && info.moduleName === 'entry')
    {
      await sendCard(id, info.dimension, widgetView(filesDir));
    }
  }
  catch
  {

    return;
  }
}

/** 系统维护卡片的添加、转正和移除。连续发布时串行读取最新快照，防止旧标题覆盖隐私设置。 */
async function publishWidgets(): Promise<void>
{
  publishing = true;
  try
  {
    while (pendingDir.length > 0)
    {
      const dir: string = pendingDir;

      pendingDir = '';
      try
      {
        const cards: formInfo.RunningFormInfo[] = await formProvider.getPublishedRunningFormInfos();
        const current: formInfo.RunningFormInfo[] = cards.filter((card: formInfo.RunningFormInfo): boolean =>
          card.formName === 'TodayWidget' && card.moduleName === 'entry');

        if (current.length > 0)
        {
          const view: WidgetView = widgetView(dir);

          await Promise.all(current.map((card: formInfo.RunningFormInfo): Promise<void> =>
            sendCard(card.formId, card.dimension, view)));
        }
      }
      catch
      {
        continue;
      }
    }
  }
  finally
  {
    publishing = false;
  }
}

export function notifyWidgets(filesDir: string): void
{
  pendingDir = filesDir;
  if (!publishing)
  {
    publishWidgets();
  }
}
