import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { parseSchemaMarker } from '../model/timeline';
import { FRESH_SCHEMA_TEXT } from '../model/freshStart';
import { TimelineEvent, currentGroups, groupPath, isGroupPath, nextGroup, parseGroupEvent } from '../model/timelineGroups';

function identifier(): string
{

  return util.generateRandomUUID(false).replace(/-/g, '');
}

function directory(path: string): string[]
{

  return fs.accessSync(path) ? fs.listFileSync(path) : [];
}

/** 分组事件只追加。重复回放同一事件安全，内容不同则停止。 */
function saveOnce(path: string, text: string): void
{
  const parent: string = path.slice(0, path.lastIndexOf('/'));
  const temp: string = path + '.tmp';
  let file: fs.File;

  if (fs.accessSync(path))
  {
    if (fs.readTextSync(path) !== text)
    {
      throw new Error('时间线修订内容冲突');
    }

    return;
  }
  if (!fs.accessSync(parent))
  {
    fs.mkdirSync(parent, true);
  }
  file = fs.openSync(temp, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
  try
  {
    fs.writeSync(file.fd, text);
    fs.fsyncSync(file.fd);
  }
  finally
  {
    fs.closeSync(file);
  }
  if (fs.readTextSync(temp) !== text)
  {
    throw new Error('时间线写入不完整');
  }
  fs.renameSync(temp, path);
}

function events(root: string): TimelineEvent[]
{
  const result: TimelineEvent[] = [];
  const base: string = root + '/timeline/groups/';

  for (const id of directory(base))
  {
    if (!/^[0-9a-f]{32}$/.test(id))
    {
      continue;
    }
    for (const file of directory(base + id))
    {
      const relative: string = 'timeline/groups/' + id + '/' + file;

      if (isGroupPath(relative))
      {
        result.push(parseGroupEvent(fs.readTextSync(root + '/' + relative), relative));
      }
    }
  }

  return result;
}

class TimelineGroups
{
  private root: string = '';
  private journal: string = '';

  initialize(filesDir: string): void
  {
    this.root = filesDir + '/git-repo';
    this.journal = filesDir + '/pending-timeline-groups';
  }

  private checkSchema(create: boolean): void
  {
    const path: string = this.root + '/timeline/schema.json';

    if (!this.root)
    {
      throw new Error('时间线未初始化');
    }
    if (!fs.accessSync(path))
    {
      if (create)
      {
        saveOnce(path, FRESH_SCHEMA_TEXT);
      }

      return;
    }
    if (!parseSchemaMarker(fs.readTextSync(path)).ok)
    {
      throw new Error('日程仓库版本不兼容');
    }
  }

  list(): TimelineEvent[]
  {
    this.checkSchema(false);

    return currentGroups(events(this.root).concat(events(this.journal)));
  }

  create(name: string): TimelineEvent
  {
    const item: TimelineEvent = nextGroup(this.list(), identifier(), name, '', identifier());

    this.restore([item]);

    return item;
  }

  rename(id: string, name: string, revision: string): TimelineEvent
  {
    const item: TimelineEvent = nextGroup(this.list(), id, name, revision, identifier());

    if (!revision)
    {
      throw new Error('请先选择要修改的时间线');
    }
    this.restore([item]);

    return item;
  }

  /** 先将离线意图写在工作树外，避免同步重置吞掉刚创建的分组。 */
  restore(items: TimelineEvent[]): void
  {
    this.checkSchema(true);
    for (const item of items)
    {
      const path: string = groupPath(item);
      const event: TimelineEvent = parseGroupEvent(JSON.stringify(item), path);
      const text: string = JSON.stringify(event) + '\n';

      saveOnce(this.journal + '/' + path, text);
      saveOnce(this.root + '/' + path, text);
    }
  }

  replay(): string[]
  {
    const paths: string[] = [];
    let queued: TimelineEvent[];

    this.checkSchema(false);
    queued = events(this.journal);
    if (queued.length)
    {
      this.checkSchema(true);
    }
    for (const item of queued)
    {
      const path: string = groupPath(item);

      saveOnce(this.root + '/' + path, JSON.stringify(item) + '\n');
      paths.push(path);
    }

    return paths;
  }

  confirm(paths: string[]): void
  {
    for (const path of paths)
    {
      if (this.journal && isGroupPath(path) && fs.accessSync(this.journal + '/' + path))
      {
        fs.unlinkSync(this.journal + '/' + path);
      }
    }
  }
}

export const timelineGroups: TimelineGroups = new TimelineGroups();
