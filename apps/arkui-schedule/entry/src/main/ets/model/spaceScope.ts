import { cloneRecord, ScheduleRecord } from './types';
import { DEFAULT_SPACE, spaceOf } from './timelineGroups';
import { sha256Hex } from './sha256';

export function summaryFile(spaceId: string): string
{
  if (!/^[0-9a-f]{32}$/.test(spaceId))
  {
    throw new Error('空间标识无效');
  }

  return spaceId === DEFAULT_SPACE ? 'summary.json' : 'summary-' + spaceId + '.json';
}

export function inSpace(records: ScheduleRecord[], spaceId: string): ScheduleRecord[]
{

  return records.filter((record: ScheduleRecord): boolean => spaceOf(record) === spaceId);
}

/** 只保留参与汇总的记录集合指纹，移动事项后不展示旧汇总。 */
export function summaryScope(records: ScheduleRecord[], spaceId: string): string
{
  const ids: string[] = inSpace(records, spaceId).map((record: ScheduleRecord): string => record.id);

  return sha256Hex(JSON.stringify([spaceId, ...ids.sort()]));
}

/** 保留开始日期和原记录身份。时间线限定在原空间，移动时解除关联。 */
export function moveRecord(record: ScheduleRecord, target: string, ts: string): ScheduleRecord
{
  const next: ScheduleRecord = cloneRecord(record);

  if (!/^[0-9a-f]{32}$/.test(target) || target === spaceOf(record) || ts.slice(0, 10) !== record.ts.slice(0, 10))
  {
    throw new Error('请选择其他有效空间');
  }
  next.ts = ts;
  next.spaceId = target;
  next.timelineId = '';

  return next;
}
