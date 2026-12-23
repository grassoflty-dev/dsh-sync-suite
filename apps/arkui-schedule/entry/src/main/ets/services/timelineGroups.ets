import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { parseSchemaMarker } from '../model/timeline';
import { FRESH_SCHEMA_TEXT } from '../model/freshStart';
import {
  DEFAULT_SPACE, TimelineEvent, currentGroups, currentSpaces, groupPath, isCatalogPath,
  nextGroup, nextSpace, parseGroupEvent, parseSpaceEvent, spaceOf, spacePath
} from '../model/timelineGroups';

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

function events(root: string, space: boolean): TimelineEvent[]
{
  const result: TimelineEvent[] = [];
  const prefix: string = space ? 'timeline/spaces/' : 'timeline/groups/';
  const base: string = root + '/' + prefix;

  for (const id of directory(base))
  {
    if (!/^[0-9a-f]{32}$/.test(id))
    {
      continue;
    }
    for (const file of directory(base + id))
    {
      const relative: string = prefix + id + '/' + file;

      if (isCatalogPath(relative))
      {
        const text: string = fs.readTextSync(root + '/' + relative);

        result.push(space ? parseSpaceEvent(text, relative) : parseGroupEvent(text, relative));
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

  all(): TimelineEvent[]
  {
    this.checkSchema(false);

    return currentGroups(events(this.root, false).concat(events(this.journal, false)));
  }

  list(spaceId: string = DEFAULT_SPACE): TimelineEvent[]
  {

    return this.all().filter((item: TimelineEvent): boolean => spaceOf(item) === spaceId);
  }

  spaces(): TimelineEvent[]
  {
    this.checkSchema(false);

    return currentSpaces(events(this.root, true).concat(events(this.journal, true)));
  }

  createSpace(name: string): TimelineEvent
  {
    const item: TimelineEvent = nextSpace(this.spaces(), identifier(), name, '', identifier());

    this.restore([], [item]);

    return item;
  }

  renameSpace(id: string, name: string, expected: string): TimelineEvent
  {
    const spaces: TimelineEvent[] = this.spaces();
    const item: TimelineEvent = nextSpace(spaces, id, name, expected, identifier());

    if (!spaces.some((space: TimelineEvent): boolean => space.id === id))
    {
      throw new Error('空间不存在');
    }
    this.restore([], [item]);

    return item;
  }

  create(name: string, spaceId: string = DEFAULT_SPACE): TimelineEvent
  {
    const item: TimelineEvent = nextGroup(this.all(), identifier(), name, '', identifier(), spaceId);

    this.restore([item]);

    return item;
  }

  rename(id: string, name: string, revision: string, spaceId: string = DEFAULT_SPACE): TimelineEvent
  {
    const item: TimelineEvent = nextGroup(this.all(), id, name, revision, identifier(), spaceId);

    if (!revision)
    {
      throw new Error('请先选择要修改的时间线');
    }
    this.restore([item]);

    return item;
  }

  /** 同一批先检查全部归属和不可变文件，再写仓库外日志，防止拒推重置丢失改动。 */
  restore(items: TimelineEvent[], spaces: TimelineEvent[] = []): void
  {
    const known: TimelineEvent[] = currentSpaces(this.spaces().concat(spaces));
    const files: Map<string, string> = new Map<string, string>();

    currentGroups(this.all().concat(items));
    for (const space of spaces)
    {
      const path: string = spacePath(space);
      const text: string = JSON.stringify(space) + '\n';

      parseSpaceEvent(text, path);
      files.set(path, text);
    }
    for (const item of items)
    {
      const path: string = groupPath(item);
      const text: string = JSON.stringify(item) + '\n';

      parseGroupEvent(text, path);
      if (!known.some((space: TimelineEvent): boolean => space.id === spaceOf(item)))
      {
        throw new Error('时间线所属空间不存在');
      }
      files.set(path, text);
    }
    if (files.size !== spaces.length + items.length)
    {
      throw new Error('空间或时间线修订重复');
    }
    files.forEach((text: string, path: string): void =>
    {
      for (const root of [this.root, this.journal])
      {
        const file: string = root + '/' + path;

        if (fs.accessSync(file) && fs.readTextSync(file) !== text)
        {
          throw new Error('空间或时间线修订内容冲突');
        }
      }
    });
    this.checkSchema(true);
    files.forEach((text: string, path: string): void =>
    {
      saveOnce(this.journal + '/' + path, text);
      saveOnce(this.root + '/' + path, text);
    });
  }

  replay(): string[]
  {
    const paths: string[] = [];

    this.checkSchema(false);
    for (const space of [true, false])
    {
      for (const item of events(this.journal, space))
      {
        const path: string = space ? spacePath(item) : groupPath(item);

        this.checkSchema(true);
        saveOnce(this.root + '/' + path, JSON.stringify(item) + '\n');
        paths.push(path);
      }
    }

    return paths;
  }

  confirm(paths: string[]): void
  {
    for (const path of paths)
    {
      if (this.journal && isCatalogPath(path) && fs.accessSync(this.journal + '/' + path))
      {
        fs.unlinkSync(this.journal + '/' + path);
      }
    }
  }
}

export const timelineGroups: TimelineGroups = new TimelineGroups();
