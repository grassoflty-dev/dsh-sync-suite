import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo as fs } from '@kit.CoreFileKit';
import { lastSpace } from './activeSpace';
import { timelineStore } from './timelineStore';
import { notifyWidgets } from './widgetNotify';
import { parseWidgetAction, projectWidget, widgetDay } from '../model/widget';

const SNAPSHOT: string = '/today-widget.json';
const ACTION_FILE: string = '/today-widget-action.json';

function writeSnapshot(path: string, text: string): void
{
  const stage: string = path + '.tmp';
  const file: fs.File = fs.openSync(stage, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);

  try
  {
    fs.writeSync(file.fd, text);
    fs.fsyncSync(file.fd);
  }
  finally
  {
    fs.closeSync(file);
  }
  if (fs.readTextSync(stage) !== text)
  {
    throw new Error('卡片缓存不完整');
  }
  fs.renameSync(stage, path);
}

/** 桌面快捷操作只允许进入当天、空白编辑页或本地标题设置，不接受外部传入的记录、空间和写入参数。 */
export function receiveWidgetAction(dir: string, action: string): void
{
  const path: string = dir + ACTION_FILE;
  let value: string = action;

  try
  {
    if (fs.accessSync(path))
    {
      const text: string = fs.statSync(path).size <= 256 ? fs.readTextSync(path) : '';

      fs.unlinkSync(path);
      value = parseWidgetAction(text, Date.now());
    }
  }
  catch
  {

    return;
  }
  if (value === 'today' || value === 'new' || value === 'titles')
  {
    AppStorage.setOrCreate<string>('widget.request', JSON.stringify({ action: value, at: Date.now() }));
  }
}

class WidgetStore
{
  private context: common.UIAbilityContext | null = null;
  private timer: number = -1;

  bind(context: common.UIAbilityContext): void
  {
    this.context = context;
  }

  private settings(): preferences.Preferences
  {
    if (!this.context)
    {
      throw new Error('卡片设置未就绪');
    }

    return preferences.getPreferencesSync(this.context, { name: 'schedule_widget' });
  }

  showsTitles(space: string): boolean
  {
    try
    {

      return this.settings().getSync(space, false) === true;
    }
    catch
    {

      return false;
    }
  }

  setTitles(space: string, enabled: boolean): void
  {
    const prefs: preferences.Preferences = this.settings();

    if (!this.context || space !== lastSpace(this.context))
    {
      throw new Error('请重新选择当前空间');
    }
    if (!enabled)
    {
      this.invalidate();
    }
    prefs.putSync(space, enabled);
    prefs.flushSync();
    this.publish();
  }

  /** 切换空间或隐藏标题时先清空旧内容。新内容写入失败也不沿用上个空间。 */
  invalidate(): void
  {
    const dir: string = this.context?.filesDir ?? '';
    const path: string = dir + SNAPSHOT;

    if (!dir)
    {

      return;
    }

    for (const file of [path, path + '.tmp'])
    {
      if (fs.accessSync(file))
      {
        fs.unlinkSync(file);
      }
    }
    notifyWidgets(dir);
  }

  /** 一批写入只读一次日历，进入后台时立即刷盘，桌面组件自身不触发同步。 */
  request(): void
  {
    if (this.context && this.timer < 0)
    {
      this.timer = setTimeout(() =>
      {
        this.timer = -1;
        this.publish();
      }, 180);
    }
  }

  flush(): void
  {
    if (this.timer >= 0)
    {
      clearTimeout(this.timer);
      this.timer = -1;
      this.publish();
    }
  }

  private publish(): void
  {
    const context: common.UIAbilityContext | null = this.context;
    const now: number = Date.now();

    if (!context || !timelineStore.isReady())
    {

      return;
    }
    try
    {
      const space: string = lastSpace(context);
      const rows = timelineStore.readCalendar(widgetDay(now, -1), widgetDay(now, 30));
      const snapshot = projectWidget(rows, space, this.showsTitles(space), now);

      writeSnapshot(context.filesDir + SNAPSHOT, JSON.stringify(snapshot));
      notifyWidgets(context.filesDir);
    }
    catch
    {
      try
      {
        this.invalidate();
      }
      catch
      {
        console.info('[widget] 暂时无法更新桌面卡片');
      }
    }
  }
}

export const widgetStore: WidgetStore = new WidgetStore();
