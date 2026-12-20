import type { ScheduleRecord } from './types';

export interface TimelineGroup
{
  id: string;
  name: string;
  revision: string;
}

export interface TimelineEvent extends TimelineGroup
{
  version: number;
}

const ID_PATTERN: RegExp = /^[0-9a-f]{32}$/;
const GROUP_PATH: RegExp = /^timeline\/groups\/[0-9a-f]{32}\/[0-9a-f]{32}\.json$/;

export function isGroupPath(path: string): boolean
{

  return GROUP_PATH.test(path);
}

export function groupPath(event: TimelineEvent): string
{
  const path: string = 'timeline/groups/' + event.id + '/' + event.revision + '.json';

  if (!isGroupPath(path))
  {
    throw new Error('时间线标识无效');
  }

  return path;
}

export function groupName(value: string): string
{
  const name: string = typeof value === 'string' ? value.trim() : '';

  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name))
  {
    throw new Error('时间线名称需为 1 至 60 个字符，不能包含控制字符');
  }

  return name;
}

export function parseGroupEvent(text: string, path: string): TimelineEvent
{
  const item: TimelineEvent = JSON.parse(text) as TimelineEvent;

  if (!item || typeof item.id !== 'string' || typeof item.revision !== 'string' ||
    !ID_PATTERN.test(item.id) || !ID_PATTERN.test(item.revision) ||
    !Number.isSafeInteger(item.version) || item.version < 1 ||
    item.name !== groupName(item.name) || groupPath(item) !== path)
  {
    throw new Error('时间线文件无效');
  }

  return { id: item.id, name: item.name, revision: item.revision, version: item.version };
}

/** 同一版本的并发改名以修订标识排序，两份历史均保留。 */
export function currentGroups(events: TimelineEvent[]): TimelineEvent[]
{
  const groups: Map<string, TimelineEvent> = new Map<string, TimelineEvent>();
  const ordered: TimelineEvent[] = [];

  for (const event of events)
  {
    const old: TimelineEvent | undefined = groups.get(event.id);

    if (!old || event.version > old.version ||
      (event.version === old.version && event.revision > old.revision))
    {
      groups.set(event.id, event);
    }
  }
  groups.forEach((item: TimelineEvent): void =>
  {
    ordered.push(item);
  });
  ordered.sort((a: TimelineEvent, b: TimelineEvent): number =>
  {
    const left: string = a.name + '\u0000' + a.id;
    const right: string = b.name + '\u0000' + b.id;

    return left === right ? 0 : (left < right ? -1 : 1);
  });

  return ordered;
}

export function nextGroup(groups: TimelineEvent[], id: string, value: string,
  expected: string, revision: string): TimelineEvent
{
  const name: string = groupName(value);
  const previous: TimelineEvent | undefined = groups.find((item: TimelineEvent): boolean => item.id === id);

  if (!ID_PATTERN.test(id) || !ID_PATTERN.test(revision) ||
    (previous ? previous.revision !== expected : expected !== '') || expected === revision)
  {
    throw new Error('时间线已发生变化，请重新查看后再编辑');
  }
  if (groups.some((item: TimelineEvent): boolean => item.id !== id && item.name === name))
  {
    throw new Error('该时间线已存在，请直接选择或更换名称');
  }

  return { id: id, name: name, revision: revision, version: previous ? previous.version + 1 : 1 };
}

export function groupRecords(records: ScheduleRecord[], id: string): ScheduleRecord[]
{
  const bound: ScheduleRecord[] = records.filter((item: ScheduleRecord): boolean =>
    id.length > 0 && item.timelineId === id);

  bound.sort((a: ScheduleRecord, b: ScheduleRecord): number =>
  {
    const dayA: string = a.ts.slice(0, 10);
    const dayB: string = b.ts.slice(0, 10);
    const difference: number = Date.parse(a.ts) - Date.parse(b.ts);

    if (dayA !== dayB)
    {

      return dayA < dayB ? -1 : 1;
    }

    return difference || (a.id === b.id ? 0 : (a.id < b.id ? -1 : 1));
  });

  return bound;
}
