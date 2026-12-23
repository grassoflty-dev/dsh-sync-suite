import { normalizeRepoPath } from './syncScope';
import { isCatalogPath } from './timelineGroups';

/** 仓库内时间线根目录名（与 timelineWriteStore / 桥侧白名单同一个字面量）。 */
export const TIMELINE_DIR_NAME: string = 'timeline';

/** 仓库级 schema 标记文件（§11 门禁读取的同一个文件）。 */
export const TIMELINE_SCHEMA_PATH: string = 'timeline/schema.json';

/** 原子替换的临时文件中缀（timelineWriteStore / syncProtocolStore 共用同一种命名）。 */
export const TEMP_INFIX: string = '.tmp-';

/** 旧文件备份后缀（原子替换失败时的留档）。 */
export const BAK_INFIX: string = '.bak-';

/** 日目录名必须是日历日：`YYYY-MM-DD`（与时间线目录约定一致）。 */
const DAY_DIR_RE: RegExp = /^\d{4}-\d{2}-\d{2}$/;

/** 脏路径分区结果：可上传 / 不在上传范围（后者只用于如实措辞，绝不静默丢弃计数）。 */
export interface DirtyPartition {
  uploadable: string[];
  notUploadable: string[];
}

/**
 * 路径是否是写入残留（原子替换的 `.tmp-` 中间件 / `.bak-` 备份）。
 *
 * 残留是**本机内部文件**：推给共享仓库会污染远端，也不该被当成「待上传的用户改动」。
 * 判定看任意一段是否含中缀，或文件名是否以 `.tmp` / `.bak` 结尾——两条都只认字面量，
 * 不猜扩展名。
 */
export function isTempLeftoverPath(path: string): boolean {
  const normalized: string | null = normalizeRepoPath(path);
  if (normalized === null) {
    return true;
  }
  const parts: string[] = normalized.split('/');
  for (let index = 0; index < parts.length; index++) {
    const segment: string = parts[index];
    if (segment.indexOf(TEMP_INFIX) >= 0 || segment.indexOf(BAK_INFIX) >= 0) {
      return true;
    }
    if (segment.endsWith('.tmp') || segment.endsWith('.bak')) {
      return true;
    }
  }
  return false;
}

/**
 * 路径取「时间线范围」：`timeline` 根 / `timeline/schema.json` / `timeline/<date>/…` 才算；
 * 其它（含 `devices/**`、仓库根文件、别的目录）返回 `null`。
 */
function timelineParts(path: string): string[] | null {
  const normalized: string | null = normalizeRepoPath(path);
  if (normalized === null) {
    return null;
  }
  const parts: string[] = normalized.split('/');
  if (parts[0] !== TIMELINE_DIR_NAME || parts.length < 2) {
    return null;
  }
  if (parts.length === 2) {
    // timeline/schema.json：仓库级标记；其它根下文件不属于 v2 契约
    return parts[1] === 'schema.json' ? parts : null;
  }
  if (parts[2].startsWith('summary-') &&
    (path !== normalized || parts.length !== 3 || !/^summary-[0-9a-f]{32}\.json$/.test(parts[2])))
  {

    return null;
  }
  if (!DAY_DIR_RE.test(parts[1])) {
    return null;
  }
  return parts;
}

/**
 * 日期目录取所属日，仓库标记和时间线分组事件返回空串。
 * 非法 / 不在时间线范围内返回 `null`（调用方据此丢弃，绝不猜日期）。
 */
export function timelineDayOfPath(path: string): string | null
{
  const parts: string[] | null = timelineParts(path);

  if (parts === null)
  {

    return isCatalogPath(path) ? '' : null;
  }

  return parts.length === 2 ? '' : parts[1];
}

/** 分组事件不依赖日程日期，普通文件仍排除临时写入和备份。 */
export function isUploadableTimelinePath(path: string): boolean
{

  return timelineDayOfPath(path) !== null && !isTempLeftoverPath(path);
}

export function partitionDirtyPaths(paths: string[]): DirtyPartition
{
  const uploadable: string[] = [];
  const notUploadable: string[] = [];
  const seen: Set<string> = new Set<string>();
  const list: string[] = Array.isArray(paths) ? paths : [];

  for (const path of list)
  {
    const raw: string = typeof path === 'string' ? path : '';
    const normalized: string | null = normalizeRepoPath(raw);
    const key: string = normalized === null || isCatalogPath(normalized) ||
      normalized.includes('/summary-') ? raw : normalized;

    if (seen.has(key))
    {
      continue;
    }
    seen.add(key);
    if (normalized !== null && isUploadableTimelinePath(key))
    {
      uploadable.push(normalized);
    }
    else
    {
      notUploadable.push(key);
    }
  }

  return { uploadable: uploadable, notUploadable: notUploadable };
}

export function notUploadableCount(paths: string[]): number
{

  return partitionDirtyPaths(paths).notUploadable.length;
}

/** 先提交合并改写的文件，再补上本轮读取过的日期中已经落盘的改动。 */
export function stagePathsForCycle(
  changedPaths: string[], dirtyPaths: string[] | undefined, days: string[]
): string[]
{
  const ordered: string[] = partitionDirtyPaths(changedPaths).uploadable;
  const seen: Set<string> = new Set<string>(ordered);
  const scope: Set<string> = new Set<string>(Array.isArray(days) ? days : []);
  const dirty: string[] = partitionDirtyPaths(dirtyPaths ?? []).uploadable;

  for (const path of dirty)
  {
    const day: string | null = timelineDayOfPath(path);

    if (day === null || seen.has(path) || (day.length > 0 && !scope.has(day)))
    {
      continue;
    }
    seen.add(path);
    ordered.push(path);
  }

  return ordered;
}

/** 提交集合里覆盖的日数（提交信息 `[v2] sync <n> days` 的 n 取下界）。 */
export function daysInStageSet(paths: string[]): number {
  const seen: Record<string, boolean> = {};
  let count: number = 0;
  const list: string[] = Array.isArray(paths) ? paths : [];
  for (let index = 0; index < list.length; index++) {
    const day: string | null = timelineDayOfPath(list[index]);
    if (day === null || day.length === 0 || seen[day] === true) {
      continue;
    }
    seen[day] = true;
    count += 1;
  }
  return count;
}
