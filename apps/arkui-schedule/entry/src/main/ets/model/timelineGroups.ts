import type { ScheduleRecord } from './types';

export const DEFAULT_SPACE: string = '00000000000000000000000000000000';

export interface SpaceMember
{
  spaceId?: string;
}

export interface TimelineGroup extends SpaceMember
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

const SPACE_PATH: RegExp = /^timeline\/spaces\/[0-9a-f]{32}\/[0-9a-f]{32}\.json$/;

export function spaceOf(item: SpaceMember | ScheduleRecord): string
{
  const id: string = item.spaceId === undefined ? DEFAULT_SPACE : item.spaceId;

  if (typeof id !== 'string' || !ID_PATTERN.test(id))
  {
    throw new Error('空间标识无效');
  }

  return id;
}

export function isSpacePath(path: string): boolean
{

  return SPACE_PATH.test(path);
}

export function isCatalogPath(path: string): boolean
{

  return isGroupPath(path) || isSpacePath(path);
}

export function spacePath(event: TimelineEvent): string
{
  const path: string = 'timeline/spaces/' + event.id + '/' + event.revision + '.json';

  if (!isSpacePath(path))
  {
    throw new Error('空间标识无效');
  }

  return path;
}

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

export function groupName(value: string, kind: string = '时间线'): string
{
  const name: string = typeof value === 'string' ? value.trim() : '';

  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name))
  {
    throw new Error(kind + '名称需为 1 至 60 个字符，不能包含控制字符');
  }

  return name;
}

function parseEvent(text: string, path: string, space: boolean): TimelineEvent
{
  const item: TimelineEvent = JSON.parse(text) as TimelineEvent;
  const kind: string = space ? '空间' : '时间线';

  if (!item || typeof item.id !== 'string' || typeof item.revision !== 'string' ||
    !ID_PATTERN.test(item.id) || !ID_PATTERN.test(item.revision) ||
    !Number.isSafeInteger(item.version) || item.version < 1 ||
    item.name !== groupName(item.name, kind) || (space ? spacePath(item) : groupPath(item)) !== path ||
    (space && item.spaceId !== undefined))
  {
    throw new Error(kind + '文件无效');
  }
  spaceOf(item);

  return item;
}

export function parseGroupEvent(text: string, path: string): TimelineEvent
{

  return parseEvent(text, path, false);
}

export function parseSpaceEvent(text: string, path: string): TimelineEvent
{

  return parseEvent(text, path, true);
}

/** 同一版本的并发改名以修订标识排序，两份历史均保留。 */
export function currentGroups(events: TimelineEvent[]): TimelineEvent[]
{
  const groups: Map<string, TimelineEvent> = new Map<string, TimelineEvent>();
  const ordered: TimelineEvent[] = [];

  for (const event of events)
  {
    const old: TimelineEvent | undefined = groups.get(event.id);

    if (old && spaceOf(old) !== spaceOf(event))
    {
      throw new Error('同一时间线不能归属多个空间');
    }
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

export function currentSpaces(events: TimelineEvent[]): TimelineEvent[]
{
  const current: TimelineEvent[] = currentGroups(events);
  const fallback: TimelineEvent = { id: DEFAULT_SPACE, name: '默认', version: 0, revision: '' };
  const first: TimelineEvent = current.find((item: TimelineEvent): boolean => item.id === DEFAULT_SPACE) || fallback;

  return [first].concat(current.filter((item: TimelineEvent): boolean => item.id !== DEFAULT_SPACE));
}

function nextEvent(groups: TimelineEvent[], id: string, value: string,
  expected: string, revision: string, spaceId: string, kind: string): TimelineEvent
{
  const name: string = groupName(value, kind);
  const previous: TimelineEvent | undefined = groups.find((item: TimelineEvent): boolean => item.id === id);
  const version: number = previous ? previous.version + 1 : 1;
  const item: TimelineEvent = { id: id, name: name, revision: revision, version: version };

  if (typeof id !== 'string' || typeof revision !== 'string' || !Number.isSafeInteger(version) ||
    !ID_PATTERN.test(id) || !ID_PATTERN.test(revision) || (previous && spaceOf(previous) !== spaceId) ||
    (previous ? previous.revision !== expected : expected !== '') || expected === revision)
  {
    throw new Error(kind + '已发生变化，请重新查看后再编辑');
  }
  if (groups.some((item: TimelineEvent): boolean => item.id !== id && spaceOf(item) === spaceId && item.name === name))
  {
    throw new Error('该' + kind + '已存在，请直接选择或更换名称');
  }

  if (spaceId !== DEFAULT_SPACE || previous?.spaceId !== undefined)
  {
    item.spaceId = spaceId;
    spaceOf(item);
  }

  return item;
}

export function nextGroup(groups: TimelineEvent[], id: string, value: string,
  expected: string, revision: string, spaceId: string = DEFAULT_SPACE): TimelineEvent
{

  return nextEvent(groups, id, value, expected, revision, spaceId, '时间线');
}

export function nextSpace(spaces: TimelineEvent[], id: string, value: string,
  expected: string, revision: string): TimelineEvent
{

  return nextEvent(currentSpaces(spaces), id, value, expected, revision, DEFAULT_SPACE, '空间');
}

export function groupRecords(records: ScheduleRecord[], id: string, spaceId: string = DEFAULT_SPACE): ScheduleRecord[]
{
  const bound: ScheduleRecord[] = records.filter((item: ScheduleRecord): boolean =>
    id.length > 0 && item.timelineId === id && spaceOf(item) === spaceId);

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
