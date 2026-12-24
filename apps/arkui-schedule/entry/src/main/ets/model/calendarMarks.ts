import { endOfSchedule } from './scheduleRange';
import { matchesQuery } from './query';
import type { QueryFilter } from './query';
import { spaceOf } from './timelineGroups';
import type { ScheduleRecord } from './types';

export interface DayMarks
{
  colors: string[];
  total: number;
  due: number;
  done: number;
}

export type MonthMarks = Record<string, DayMarks>;

/** 只展开正在显示的日期格，不受日程列表的分页影响。 */
export function calendarMarks(days: string[], rows: ScheduleRecord[], space: string,
  timeline: string, pendingOnly: boolean, filter: QueryFilter): MonthMarks
{
  const marks: MonthMarks = {};
  const seen: Set<string> = new Set<string>();

  for (const row of rows)
  {
    const start: string = row.ts.slice(0, 10);
    const end: string = endOfSchedule(row);

    if (seen.has(row.id) || spaceOf(row) !== space || (pendingOnly && row.done) ||
      (timeline && row.timelineId !== timeline) || !matchesQuery(row, filter))
    {
      continue;
    }
    seen.add(row.id);
    for (const day of days)
    {
      let mark: DayMarks;

      if (day < start || day > end)
      {
        continue;
      }
      mark = marks[day] ?? { colors: [], total: 0, due: 0, done: 0 };

      mark.total++;
      if (row.done)
      {
        mark.done++;
      }
      else if (row.dueDate === day)
      {
        mark.due++;
      }
      marks[day] = mark;
    }
  }
  for (const day of Object.keys(marks))
  {
    const mark: DayMarks = marks[day];

    for (let index = 0; index < Math.min(3, mark.total); index++)
    {
      mark.colors.push(index < mark.due ? 'due' : (index < mark.total - mark.done ? 'pending' : 'done'));
    }
  }

  return marks;
}
