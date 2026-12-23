import type { ScheduleRecord } from './types';
import type { TimelineGroup } from './timelineGroups';
import { validDueDate } from './scheduleRange';

export interface DaySection
{
  day: string;
  label: string;
  summary: string;
  timeline: string;
}

export interface DeadlineLabel
{
  text: string;
  tone: string;
}

const WEEK: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DAY_MS: number = 86400000;

function dayNumber(key: string): number
{

  return Date.parse(key + 'T00:00:00Z') / DAY_MS;
}

export function shortDate(day: string, today: string): string
{
  const year: string = day.slice(0, 4) === today.slice(0, 4) ? '' : day.slice(0, 4) + '年';

  return year + Number(day.slice(5, 7)).toString() + '月' + Number(day.slice(8)).toString() + '日';
}

export function dayLabel(day: string, today: string): string
{
  const time: number = dayNumber(day);
  const difference: number = time - dayNumber(today);
  const week: string = WEEK[new Date(time * DAY_MS).getUTCDay()];
  const relative: string = difference === 0 ? '今天' : (difference === 1 ? '明天' : (difference === -1 ? '昨天' : ''));

  if (!Number.isFinite(time))
  {

    return day;
  }

  return (relative ? relative + '  ' : '') + shortDate(day, today) + '  ' + week;
}

/** 分组只使用已经筛选、分页的展示行，跨页的数量明确标注为本页。 */
export function daySections(records: ScheduleRecord[], dates: string[], groups: TimelineGroup[],
  today: string, paged: boolean): DaySection[]
{
  const result: DaySection[] = [];
  const names: Map<string, string> = new Map<string, string>();
  let first: number = 0;
  let pending: number = 0;

  for (const group of groups)
  {
    names.set(group.id, group.name);
  }
  for (let i = 0; i < records.length; i++)
  {
    const item: ScheduleRecord = records[i];
    const day: string = dates[i] || item.ts.slice(0, 10);
    const timeline: string = names.get(item.timelineId || '') || '';
    const header: boolean = i === 0 || result[i - 1].day !== day;

    if (header)
    {
      first = i;
      pending = 0;
    }
    result.push({ day: day, label: header ? dayLabel(day, today) : '', summary: '', timeline: timeline });
    if (!item.done)
    {
      pending++;
    }
    result[first].summary = (paged ? '本页 ' : '') + (i + 1 - first).toString() + ' 项' +
      (pending === 0 ? ' · 全部完成' : (pending < i + 1 - first ? ' · 待办 ' + pending.toString() : ''));
  }

  return result;
}

/** 期限以真实今天判断，回看历史日期不会改变完成状态。 */
export function deadlineLabel(record: ScheduleRecord, day: string, today: string): DeadlineLabel
{
  const start: string = record.ts.slice(0, 10);
  const due: string = typeof record.dueDate === 'string' ? record.dueDate : '';
  let difference: number;
  let date: string;

  if (!due || !validDueDate(start, due))
  {

    return { text: '', tone: 'normal' };
  }
  difference = dayNumber(due) - dayNumber(today);
  date = shortDate(due, today);
  if (record.done)
  {

    return { text: date + ' 截止', tone: 'normal' };
  }
  if (difference < 0)
  {

    return { text: '已逾期 ' + (-difference).toString() + ' 天', tone: 'late' };
  }
  if (difference === 0 || difference === 1)
  {

    return { text: difference === 0 ? '今天截止' : '明天截止', tone: difference === 0 ? 'soon' : 'next' };
  }

  return { text: day === due && day !== start ? '本日截止' : date + ' 截止', tone: 'next' };
}

/** 从正文取一句有区别的预览，省去重复标题与空行，不把原始 OCR 和手写文档带到列表。 */
export function bodyPreview(record: ScheduleRecord): string
{
  const title: string = record.title.trim().replace(/\s+/g, ' ');
  const source: string = record.body.slice(0, 512).trim().replace(/\s+/g, ' ');

  if (source === title)
  {

    return '';
  }
  if (title && source.startsWith(title) && /^[\s:：,，。·—|｜-]/.test(source.slice(title.length)))
  {

    return source.slice(title.length).replace(/^[\s:：,，。·—|｜-]+/, '');
  }

  return source;
}

/** 时间线概览按原记录计数，不重复统计跨日显示的行。 */
export function timelineProgress(records: ScheduleRecord[]): Record<string, string>
{
  const totals: Map<string, number> = new Map<string, number>();
  const pending: Map<string, number> = new Map<string, number>();
  const result: Record<string, string> = {};

  for (const record of records)
  {
    const key: string = record.timelineId || '';

    if (key)
    {
      totals.set(key, (totals.get(key) || 0) + 1);
      if (!record.done)
      {
        pending.set(key, (pending.get(key) || 0) + 1);
      }
    }
  }
  totals.forEach((total: number, key: string) =>
  {
    const left: number = pending.get(key) || 0;

    result[key] = total.toString() + ' 项 · ' + (left ? '待办 ' + left.toString() : '全部完成');
  });

  return result;
}
