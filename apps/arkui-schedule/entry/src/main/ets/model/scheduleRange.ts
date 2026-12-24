import { parseDateKey } from './calendar';
import type { ScheduleRecord } from './types';

export const FIRST_DATE: string = '0001-01-01';
export const LAST_DATE: string = '9999-12-31';
const PAGE_SIZE: number = 60;
const DAY_MS: number = 86400000;

export interface SchedulePage
{
  records: ScheduleRecord[];
  dates: string[];
  page: number;
  pages: number;
}

interface Boundary
{
  day: number;
  index: number;
  add: boolean;
}

export function validDueDate(start: string, due: string): boolean
{

  return typeof start === 'string' && start.length === 10 && parseDateKey(start) !== null &&
    (due === '' || (typeof due === 'string' && due.length === 10 && due >= start && parseDateKey(due) !== null));
}

/** 只用真实完成日缩短显示范围。旧数据的版本时间和关闭时间可能都落在开始日。 */
export function endOfSchedule(record: ScheduleRecord): string
{
  const start: string = record.ts.slice(0, 10);
  const due: string = record.dueDate || '';
  const completed: string = record.completedDate || '';

  if (!due || !validDueDate(start, due))
  {

    return start;
  }
  if (record.done && typeof completed === 'string' && completed.length === 10 &&
    completed < due && parseDateKey(completed) !== null)
  {

    return completed < start ? start : completed;
  }

  return due;
}

/** 以 UTC 零点表示公历日序，跨越夏令时仍然只走一个自然日。 */
function ordinal(day: string): number
{

  return Date.parse(day + 'T00:00:00.000Z') / DAY_MS;
}

/** 只记录开始和结束后的变化点，跨越任意数量的空日和满页都不展开逐日数组。 */
function boundaries(records: ScheduleRecord[], first: string, last: string): Boundary[]
{
  const events: Boundary[] = [];

  for (let index = 0; index < records.length; index++)
  {
    const start: string = records[index].ts.slice(0, 10);
    const end: string = endOfSchedule(records[index]);
    const left: number = ordinal(start < first ? first : start);
    const right: number = ordinal(end > last ? last : end);

    if (left <= right)
    {
      events.push({ day: left, index: index, add: true });
      events.push({ day: right + 1, index: index, add: false });
    }
  }
  events.sort((a: Boundary, b: Boundary): number => a.day - b.day || a.index - b.index);

  return events;
}

/** 分页仅投影展示日期，记录引用、时间戳和写回目录始终指向原始事项。 */
export function schedulePage(records: ScheduleRecord[], first: string, last: string, page: number): SchedulePage
{
  const events: Boundary[] = boundaries(records, first, last);
  const active: Set<number> = new Set<number>();
  const result: SchedulePage = { records: [], dates: [], page: page, pages: 1 };
  const offset: number = page * PAGE_SIZE;
  let total: number = 0;

  for (let i = 0; i + 1 < events.length; i++)
  {
    const event: Boundary = events[i];
    const days: number = events[i + 1].day - event.day;
    let count: number;

    if (event.add)
    {
      active.add(event.index);
    }
    else
    {
      active.delete(event.index);
    }
    count = days * active.size;
    if (count > 0 && total + count > offset && result.records.length < PAGE_SIZE)
    {
      const indices: number[] = Array.from(active);
      const start: number = Math.max(0, offset - total);

      for (let row = start; row < count && result.records.length < PAGE_SIZE; row++)
      {
        const day: number = event.day + Math.floor(row / indices.length);

        result.records.push(records[indices[row % indices.length]]);
        result.dates.push(new Date(day * DAY_MS).toISOString().slice(0, 10));
      }
    }
    total += count;
  }
  result.pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page >= result.pages || page < 0)
  {

    return schedulePage(records, first, last, Math.max(0, Math.min(page, result.pages - 1)));
  }

  return result;
}
