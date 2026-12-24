import { localDateKey } from '../common/date';
import { endOfSchedule } from './scheduleRange';
import { spaceOf } from './timelineGroups';
import type { ScheduleRecord } from './types';

interface WidgetDay
{
  date: string;
  total: number;
  pending: number;
  dueToday?: number;
  later?: number;
  rows: string[];
}

export interface WidgetView extends WidgetDay
{
  titles: boolean;
  stale: boolean;
}

export interface WidgetSnapshot
{
  version: number;
  generatedAt: number;
  spaceId: string;
  titles: boolean;
  days: WidgetDay[];
}

export interface WidgetAction
{
  action: string;
  at: number;
}

const DAY_MS: number = 86400000;
const MAX_ROWS: number = 6;
const HORIZON: number = 30;

export function widgetDay(now: number, offset: number): string
{
  const today: string = localDateKey(new Date(now));
  const midnight: number = Date.parse(today + 'T00:00:00Z');

  return new Date(midnight + offset * DAY_MS).toISOString().slice(0, 10);
}

function titleLine(title: string): string
{
  const line: string = title.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/g, ' ').trim();
  const prefix: string = line.slice(0, 47).replace(/[\ud800-\udbff]$/, '');

  return line.length > 48 ? prefix + '…' : line || '未命名日程';
}

/** 与当天列表共用原始日的排序和截止日，缓存只包含当前空间的计数及获准展示的未完成标题。 */
export function projectWidget(records: ScheduleRecord[], spaceId: string, titles: boolean, now: number): WidgetSnapshot
{
  const days: WidgetDay[] = [];
  const seen: Set<string> = new Set<string>();
  const snapshot: WidgetSnapshot = { version: 1, generatedAt: now, spaceId: spaceId, titles: titles, days: days };

  if (!/^[0-9a-f]{32}$/.test(spaceId))
  {
    throw new Error('无效的空间');
  }
  for (let offset = -1; offset <= HORIZON; offset++)
  {
    days.push({ date: widgetDay(now, offset), total: 0, pending: 0, dueToday: 0, later: 0, rows: [] });
  }
  for (const record of records)
  {
    const start: string = record.ts.slice(0, 10);
    const end: string = endOfSchedule(record);

    if (spaceOf(record) !== spaceId || seen.has(record.id))
    {
      continue;
    }
    seen.add(record.id);
    for (const day of days)
    {
      if (day.date < start || day.date > end)
      {
        continue;
      }
      day.total++;
      if (!record.done)
      {
        day.pending++;
        if (record.dueDate === day.date)
        {
          day.dueToday = (day.dueToday ?? 0) + 1;
        }
        else if (end > day.date)
        {
          day.later = (day.later ?? 0) + 1;
        }
        if (titles && day.rows.length < MAX_ROWS)
        {
          day.rows.push(titleLine(record.title));
        }
      }
    }
  }

  return snapshot;
}

/** 桌面服务只接受今天的有效分片。隐私开关关闭或数据异常时决不回退到旧标题。 */
export function readWidget(text: string, now: number): WidgetView
{
  const today: string = localDateKey(new Date(now));
  const empty: WidgetView = { date: today, total: 0, pending: 0, rows: [], titles: false, stale: true };

  if (!text || text.length > 131072)
  {

    return empty;
  }
  try
  {
    const data: WidgetSnapshot = JSON.parse(text) as WidgetSnapshot;

    if (!data || data.version !== 1 || !Number.isSafeInteger(data.generatedAt) ||
      data.generatedAt > now + 300000 || now - data.generatedAt > 32 * DAY_MS ||
      typeof data.spaceId !== 'string' || !/^[0-9a-f]{32}$/.test(data.spaceId) ||
      typeof data.titles !== 'boolean' || !Array.isArray(data.days) || data.days.length > HORIZON + 2)
    {

      return empty;
    }
    for (const day of data.days)
    {
      const dueToday: number = day.dueToday ?? -1;
      const later: number = day.later ?? -1;
      let rows: string[] = [];
      let result: WidgetView;

      if (day.date !== today)
      {
        continue;
      }
      if (!Number.isSafeInteger(day.total) || !Number.isSafeInteger(day.pending) ||
        day.pending < 0 || day.pending > day.total || !Array.isArray(day.rows))
      {

        return empty;
      }
      rows = data.titles ? day.rows.slice(0, Math.min(day.pending, MAX_ROWS)) : [];

      result = { date: today, total: day.total, pending: day.pending, rows: rows.map(titleLine),
        stale: false, titles: data.titles };
      if (Number.isSafeInteger(dueToday) && Number.isSafeInteger(later) &&
        dueToday >= 0 && later >= 0 && dueToday + later <= day.pending)
      {
        result.dueToday = dueToday;
        result.later = later;
      }

      return result;
    }
  }
  catch
  {

    return empty;
  }

  return empty;
}

export function parseWidgetAction(text: string, now: number): string
{
  try
  {
    const value: WidgetAction = JSON.parse(text) as WidgetAction;

    if (Number.isSafeInteger(value.at) && now >= value.at - 2000 && now - value.at <= 60000 &&
      (value.action === 'today' || value.action === 'new' || value.action === 'titles'))
    {

      return value.action;
    }
  }
  catch
  {

    return '';
  }

  return '';
}
