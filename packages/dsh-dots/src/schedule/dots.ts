/**
 * `dsh_dots` 的数据层：给手机端「DSH-dots」的一次性快照（全部日程聚合 + DSH 状态）。
 *
 * 契约（与 `docs/DATA-CONTRACT-v2.md` §1、§3 的时间线契约一致）：
 * ```
 * <repo>/timeline/<YYYY-MM-DD>/records.json   # 共享单时间线（+ deleted/restore 两本账本）
 * ```
 * 聚合口只读共享 v2 时间线：最近 N 天逐日 `parseTimelineDay` → `visibleRecords`（删除/撤销按账本
 * 优先级过滤），记录属于哪一天由日文件与 `ts` 共同决定——与 `timeline_list` 同一套纯函数。
 *
 * v1 `devices/<deviceId>/schedules/*.jsonl` 的跨设备聚合（`aggregateDots` /
 * `listDeviceDirs` / `dotsSnapshotFromBridge` 等）在 b31 / R10 随整条 v1 读写栈删除；
 * 本文件只剩 v2 半边与两者共用的辅助函数（`DotsSnapshot` 形状、`digestDay`、`clampDays`、
 * `buildDshStatus`、`emptyDotsSnapshot`）。
 *
 * 纪律：
 *   1. 只读：不写仓库、不 commit、不 push；
 *   2. 同一天同一 id 折叠（取较晚 `ts` 的版本；v2 的折叠/字节序裁决由 `parseTimelineDay` 完成，
 *      `digestDay` 仍按同一规则再折一次，对已折叠输入是幂等的）；
 *   3. 坏行跳过但**不静默**：计入 `totals.skipped`；
 *   4. 文件系统异常（除 ENOENT 外）抛 `E_DOTS_IO`；没有数据不是错误（空数组）；
 *   5. DSH 状态只填能证明的字段：数据通道（`mode`）与版本（`version`）可证，
 *      会话级字段（`sessionCount` 等）在拿不到证据时**一律不填**，`reachable` 保持 `false`。
 *
 * DSH 状态为什么默认只有"可证部分"：`docs/DSH-DOTS.md` 的设计稿若把会话探测接进来，
 * 只需给 `dsh_dots` 传一个 `DotsDshProbe`（见下）；插件当前的工具上下文
 * （`ScheduleToolHostContext`）只注入 `tools`，没有 `sessions` 服务，
 * 所以默认实现不猜会话数/忙碌态/最近活动时间。
 */
import { SyncError, errorMessage } from '../engine/errors.js'
import { detectDshVersion } from '../engine/paths.js'
import { parseLedger, parseTimelineDay, visibleRecords } from '../timeline/records.js'
import type { TimelineRecord } from '../timeline/records.js'
import { timelineDeletedPath, timelineRecordsPath, timelineRestorePath } from '../timeline/paths.js'
import { localDateKey, nowIso } from './clock.js'
import type { ScheduleRecord } from './types.js'

/** 快照默认覆盖天数（`days` 缺省）。 */
export const DOTS_DEFAULT_DAYS = 7
/** 最少 1 天（0 / 负数夹上来）。 */
export const DOTS_MIN_DAYS = 1
/** 最多 90 天（再大会把手机端载荷撑爆，也超出仓库保留期）。 */
export const DOTS_MAX_DAYS = 90
/** 每天最多给几条标题。 */
export const DOTS_TOP_TITLES = 3
/** 坏行定位最多保留几条（`totals.skipped` 的计数不截断）。 */
export const DOTS_SKIPPED_DETAIL_LIMIT = 20

/** DSH 状态的数据通道：本次快照经哪种方式取到 DSH 数据。 */
export type DotsDshMode = 'git-bridge' | 'http-remote' | 'unknown'

/** 一天的日程聚合。 */
export interface DotsScheduleDigest {
  /** 归属日期 `YYYY-MM-DD`（`ts` 的本地日期，保留记录者时区）。 */
  dateKey: string
  /** 折叠后的记录数。 */
  total: number
  /** 未完成数。 */
  open: number
  /** 已完成数。 */
  done: number
  /** 最多 3 条标题：未完成优先、按 `ts` 倒序、去重。 */
  topTitles: string[]
  /** 该日贡献了记录的设备目录（升序；`docs/DSH-DOTS.md` §2.1 的 `devices`）。 */
  devices?: string[]
}

/** 整个窗口的合计（`days` = **有记录**的天数，空白天不进 `days` 数组）。 */
export interface DotsTotals {
  days: number
  records: number
  open: number
  done: number
  /** 跳过的坏行数（不是合法 JSON / 字段不合法）；不静默丢失。 */
  skipped?: number
}

/**
 * DSH 状态。**只填能证明的字段**：
 *   - `mode`：本次快照的数据通道（`git-bridge` = 经 Git 工作副本读到，`unknown` = 没有可用通道）；
 *   - `version`：`detectDshVersion()` 的结果；探测失败时按该函数自己的约定写 `'unknown'`
 *     （与 `docs/DSH-DOTS.md` §2.3 一致，不是猜出来的版本号）；
 *   - `reachable`：是否**探测到 DSH 运行态（会话级证据）**。默认工具上下文拿不到 `sessions` 服务，
 *     所以恒为 `false`——它表示"没有证据"，不表示"DSH 挂了"；
 *   - `detail`：人能看懂的原因，永远给出。
 * 会话级字段（`sessionCount` / `activeSessionTitle` / `busy` / `lastActivityAt`）只在
 * `DotsDshProbe` 明确给出时才出现。
 */
export interface DotsDshStatus {
  reachable: boolean
  mode: DotsDshMode
  sessionCount?: number
  activeSessionTitle?: string
  busy?: boolean
  lastActivityAt?: string
  version?: string
  /**
   * DSH Web 控制台的局域网地址（`docs/DSH-DOTS.md` §2.3）。
   * 本插件当前不填：需要 `ctx.webServer` 暴露 host/port，而工具上下文没有 webServer。
   */
  webUrl?: string
  /** 采集时刻（区别于快照的 `generatedAt`）；由快照组装时填同一个时刻。 */
  observedAt?: string
  detail?: string
}

/** 快照的格式版本（`docs/DSH-DOTS.md` §2.1 的 `v`，前向兼容靠它）。 */
export const DOTS_SNAPSHOT_VERSION = 1

/** 手机端「DSH-dots」的一次性快照。 */
export interface DotsSnapshot {
  /** 格式版本；当前恒为 `1`。 */
  v: number
  /** 生成时间（本地时区 ISO 8601，与日程 `ts` 同形）。 */
  generatedAt: string
  /** 本机 deviceId（读取方自己，不是被聚合数据的来源）。 */
  deviceId: string
  /** 最近 N 天里**有记录**的那些天，按 `dateKey` 倒序。 */
  days: DotsScheduleDigest[]
  totals: DotsTotals
  dsh: DotsDshStatus
  /** 可选提示（未配置仓库 / 拉取失败等），不影响数据本身。 */
  note?: string
}

/* -------------------------------------------------------------------------- */
/* 参数与日期窗口                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 把模型传进来的 `days` 夹到 1..90；缺省 / 非数字 → 7。
 *
 * 显式接受字符串数字（`"30"`）：模型的 JSON 参数有时给字符串，这里不因此报错。
 */
export function clampDays(value: unknown): number {
  let raw = Number.NaN
  if (typeof value === 'number') raw = value
  else if (typeof value === 'string' && value.trim() !== '') raw = Number(value)
  if (!Number.isFinite(raw)) return DOTS_DEFAULT_DAYS
  const truncated = Math.trunc(raw)
  if (truncated < DOTS_MIN_DAYS) return DOTS_MIN_DAYS
  if (truncated > DOTS_MAX_DAYS) return DOTS_MAX_DAYS
  return truncated
}

/**
 * 最近 N 天的日期键，按 `dateKey` 倒序（今天在最前）。
 *
 * 用 `new Date(y, m, d - i)` 做本地日历减法：跨月/跨年由 Date 自己进位，
 * 不碰 UTC，避免东八区 23:30 的记录被算到另一天。
 */
export function recentDateKeys(now: Date, days: number): string[] {
  const count = clampDays(days)
  const keys: string[] = []
  for (let offset = 0; offset < count; offset += 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
    keys.push(localDateKey(date))
  }
  return keys
}

/* -------------------------------------------------------------------------- */
/* 一天的聚合                                                                  */
/* -------------------------------------------------------------------------- */

/** ts → 毫秒；非法值排到最后（倒序时 `-Infinity` 沉底）。 */
function tsValue(ts: string): number {
  const value = Date.parse(typeof ts === 'string' ? ts : '')
  return Number.isNaN(value) ? Number.NEGATIVE_INFINITY : value
}

/** 倒序比较（ts 新的在前）；相等时保持折叠后的输入顺序。 */
function byTsDesc(left: ScheduleRecord, right: ScheduleRecord): number {
  return tsValue(right.ts) - tsValue(left.ts)
}

/* -------------------------------------------------------------------------- */
/* 折叠（原 v1 `jsonl.ts` 的 foldById；v2 只剩 digestDay 还需要它）             */
/* -------------------------------------------------------------------------- */

/** ts → 毫秒；非法返回 NaN。 */
function tsMillis(ts: string): number {
  const value = Date.parse(ts)
  return Number.isNaN(value) ? Number.NaN : value
}

/** 稳定升序排序：ts 早的在前，ts 相同保持输入顺序（与 App / 原 v1 实现同规则）。 */
function sortRecords(records: ScheduleRecord[]): ScheduleRecord[] {
  const list = records.slice()
  list.sort((left, right) => {
    const a = tsMillis(left.ts)
    const b = tsMillis(right.ts)
    if (!Number.isNaN(a) && !Number.isNaN(b)) return a - b
    if (left.ts < right.ts) return -1
    if (left.ts > right.ts) return 1
    return 0
  })
  return list
}

/**
 * 按 id 折叠：先按 ts 稳定升序，再让后者覆盖前者（同 id 取较晚记录）。
 * 输出顺序 = 各 id 首次出现的顺序，值为该 id 的最后一条记录。
 */
function foldById(records: ScheduleRecord[]): ScheduleRecord[] {
  const folded = new Map<string, ScheduleRecord>()
  for (const record of sortRecords(records)) folded.set(record.id, record)
  return Array.from(folded.values())
}

/**
 * 把某一天（已合并多设备）的记录折成一天的摘要；没有记录返回 `null`（空白天不进快照）。
 *
 * `topTitles` 顺序：未完成（按 ts 倒序）→ 已完成（按 ts 倒序），去重后取前 `limit` 条。
 * 空标题不占位（不让一天 3 个名额被空串吃掉）。
 */
export function digestDay(
  dateKey: string,
  records: ScheduleRecord[],
  limit: number = DOTS_TOP_TITLES,
): DotsScheduleDigest | null {
  const folded = foldById(records)
  if (folded.length === 0) return null
  const open = folded.filter((record) => record.done !== true).sort(byTsDesc)
  const done = folded.filter((record) => record.done === true).sort(byTsDesc)
  const titles: string[] = []
  const seen = new Set<string>()
  const cap = limit > 0 ? limit : DOTS_TOP_TITLES
  for (const record of [...open, ...done]) {
    if (titles.length >= cap) break
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    if (title === '' || seen.has(title)) continue
    seen.add(title)
    titles.push(title)
  }
  return {
    dateKey,
    total: folded.length,
    open: open.length,
    done: done.length,
    topTitles: titles,
  }
}

/* -------------------------------------------------------------------------- */
/* 跨天聚合的结果形状                                                          */
/* -------------------------------------------------------------------------- */

/** 聚合结果（不含 DSH 状态：那部分不读盘）。v2 `aggregateDotsV2` 与快照组装共用。 */
export interface DotsAggregate {
  generatedAt: string
  deviceId: string
  days: DotsScheduleDigest[]
  totals: DotsTotals
  /** 坏行定位（最多 `DOTS_SKIPPED_DETAIL_LIMIT` 条；总数见 `totals.skipped`）。 */
  skippedDetails: string[]
}

/* -------------------------------------------------------------------------- */
/* DSH 状态                                                                    */
/* -------------------------------------------------------------------------- */

/** 探测 DSH 运行态时能拿到的上下文（只有"数据通道"是可证的）。 */
export interface DotsDshProbeContext {
  /** 本次快照是否经 Git 工作副本读到。 */
  gitBridge: boolean
  /** 本机 deviceId。 */
  deviceId: string
}

/**
 * DSH 状态探测钩子。
 *
 * 默认实现不猜（见 `buildDshStatus`）；将来把 `sessions` 服务接进来时，
 * 在这里返回带 `sessionCount` / `activeSessionTitle` / `busy` / `lastActivityAt` 的结果即可，
 * 不需要改 `tools.ts`。
 */
export type DotsDshProbe = (context: DotsDshProbeContext) => DotsDshStatus | Promise<DotsDshStatus>

export interface DotsDshBuildOptions {
  /** 本次快照是否经 Git 工作副本读到（可证）。 */
  gitBridge?: boolean
  /** `detectDshVersion()` 的结果；空串 / "unknown" 不写入（不编造版本）。 */
  version?: string
  /** 覆盖默认说明文案（未配置仓库等）。 */
  detail?: string
}

/**
 * 只填能证明的字段的 DSH 状态。
 *
 * - `mode`：`gitBridge === true` → `'git-bridge'`，否则 `'unknown'`；
 * - `reachable`：**恒为 false**（除非由 `DotsDshProbe` 提供证据）——
 *   它不是"DSH 是否在运行"的离线探针，而是"有没有拿到会话级证据"；
 * - `version`：只写可信值，`unknown`/空串直接省略；
 * - `detail`：永远给出人能看懂的原因。
 */
export function buildDshStatus(options: DotsDshBuildOptions = {}): DotsDshStatus {
  const mode: DotsDshMode = options.gitBridge === true ? 'git-bridge' : 'unknown'
  const status: DotsDshStatus = { reachable: false, mode }
  const version = typeof options.version === 'string' ? options.version.trim() : ''
  if (version !== '' && version !== 'unknown') status.version = version
  const detail = typeof options.detail === 'string' ? options.detail.trim() : ''
  status.detail =
    detail !== ''
      ? detail
      : mode === 'git-bridge'
        ? '日程经 Git 工作副本读取（数据通道 git-bridge，可证）；DSH 会话级状态未探测：' +
          '工具上下文未注入 sessions 服务，故不填 sessionCount/activeSessionTitle/busy/lastActivityAt'
        : '取不到 DSH 状态：工具上下文未注入 sessions 服务，且没有可用的 Git 工作副本'
  return status
}

/** 只保留可证字段：探针给出的字段里，类型不对/明显未填的一律丢掉。 */
function sanitizeProbedStatus(probed: DotsDshStatus): DotsDshStatus {
  const status: DotsDshStatus = {
    reachable: probed.reachable === true,
    mode: probed.mode === 'git-bridge' || probed.mode === 'http-remote' || probed.mode === 'unknown' ? probed.mode : 'unknown',
  }
  if (typeof probed.sessionCount === 'number' && Number.isFinite(probed.sessionCount) && probed.sessionCount >= 0) {
    status.sessionCount = Math.trunc(probed.sessionCount)
  }
  if (typeof probed.activeSessionTitle === 'string' && probed.activeSessionTitle.trim() !== '') {
    status.activeSessionTitle = probed.activeSessionTitle.trim()
  }
  if (typeof probed.busy === 'boolean') status.busy = probed.busy
  if (typeof probed.lastActivityAt === 'string' && probed.lastActivityAt.trim() !== '') {
    status.lastActivityAt = probed.lastActivityAt.trim()
  }
  if (typeof probed.version === 'string' && probed.version.trim() !== '' && probed.version.trim() !== 'unknown') {
    status.version = probed.version.trim()
  }
  if (typeof probed.detail === 'string' && probed.detail.trim() !== '') status.detail = probed.detail.trim()
  return status
}

/* -------------------------------------------------------------------------- */
/* 快照组装                                                                    */
/* -------------------------------------------------------------------------- */

export interface EmptyDotsSnapshotOptions {
  /** 本机 deviceId；拿不到时给空串（快照仍然可用）。 */
  deviceId: string
  /** 请求的天数（只用于说明，不影响空数组）。 */
  days?: number
  now?: () => Date
  /** 为什么没有数据（写进 `note` 与 `dsh.detail`）。 */
  note?: string
  /** 覆盖版本探测结果；缺省 `detectDshVersion()`。 */
  version?: string
}

/**
 * 没有仓库（或还没有任何数据）时的空快照：日程用空数组，**不报错**。
 *
 * DSH 状态按 `mode: 'unknown'` 给出可读说明；不编造会话字段。
 */
export function emptyDotsSnapshot(options: EmptyDotsSnapshotOptions): DotsSnapshot {
  const now = options.now ?? ((): Date => new Date())
  const note =
    options.note !== undefined && options.note.trim() !== ''
      ? options.note.trim()
      : `最近 ${clampDays(options.days)} 天没有可聚合的日程数据（日程用空数组，不是错误）`
  return {
    v: DOTS_SNAPSHOT_VERSION,
    generatedAt: nowIso(now()),
    deviceId: typeof options.deviceId === 'string' ? options.deviceId : '',
    days: [],
    totals: { days: 0, records: 0, open: 0, done: 0, skipped: 0 },
    dsh: buildDshStatus({
      gitBridge: false,
      version: options.version ?? detectDshVersion(),
      detail: `${note}；DSH 会话级状态未探测（工具上下文未注入 sessions 服务）`,
    }),
    note,
  }
}

/* -------------------------------------------------------------------------- */
/* v2 共享时间线聚合（mod-plugin-tools-v2；b31 之后这是本文件唯一的聚合口）      */
/* -------------------------------------------------------------------------- */

/** 只需读能力：`V2SchedulePorts` 结构化满足，测试可用最小内存实现。 */
export interface DotsV2Ports {
  repoDir: string
  fs: { read(rel: string): Promise<string | null> }
}

/** v2 记录 → 摘要输入：`done` 由 closed_at 派生（不信记录的 done 字段），其余字段原样。 */
function v2RecordLike(record: TimelineRecord): ScheduleRecord {
  const closed: unknown = record.closed_at
  const open = closed === undefined || closed === null || (typeof closed === 'string' && closed.trim().length === 0)
  const out: ScheduleRecord = {
    id: record.id,
    ts: record.ts,
    title: typeof record.title === 'string' ? record.title : '',
    body: typeof record.body === 'string' ? record.body : '',
    author: typeof record.author === 'string' ? record.author : '',
    done: !open,
    ai_processed: record.ai_processed === true,
  }
  if (typeof record.ocr_text === 'string') out.ocr_text = record.ocr_text
  if (typeof record.ai_structured === 'string') out.ai_structured = record.ai_structured
  if (typeof record.ocr_time === 'string') out.ocr_time = record.ocr_time
  return out
}

/** v2 聚合选项：与 v1 的 `days` / `now` 同形，`deviceIds` 在 v2 无意义（单时间线）。 */
export interface DotsV2ScanOptions {
  days?: number
  now?: () => Date
}

/**
 * 跨天聚合共享 v2 时间线：`timeline/<date>/records.json` + deleted/restore 账本。
 *
 * 只读；v1 `devices/**` 不读、不迁移、不删除。同 id 折叠 / 同 ts 字节序裁决由
 * `parseTimelineDay` 完成，删除/撤销优先级由 `visibleRecords` 完成（与 App 同一套纯函数）。
 */
export async function aggregateDotsV2(
  ports: DotsV2Ports,
  deviceId: string,
  options: DotsV2ScanOptions = {},
): Promise<DotsAggregate> {
  const now = options.now ?? ((): Date => new Date())
  const dateKeys = recentDateKeys(now(), clampDays(options.days))
  const digests: DotsScheduleDigest[] = []
  const skippedDetails: string[] = []
  let skipped = 0
  for (const dateKey of dateKeys) {
    const read = async (rel: string): Promise<string> => {
      try {
        return (await ports.fs.read(rel)) ?? ''
      } catch (error) {
        throw new SyncError('E_DOTS_IO', `读取 v2 时间线失败：${rel}（${errorMessage(error)}）`, { path: rel })
      }
    }
    const parsed = parseTimelineDay(await read(timelineRecordsPath(dateKey)), dateKey)
    const deletions = parseLedger(await read(timelineDeletedPath(dateKey))).entries
    const restores = parseLedger(await read(timelineRestorePath(dateKey))).entries
    for (const error of parsed.errors) {
      skipped += 1
      if (skippedDetails.length < DOTS_SKIPPED_DETAIL_LIMIT) {
        skippedDetails.push(`${timelineRecordsPath(dateKey)}:${error.line} ${error.message}`)
      }
    }
    const visible = visibleRecords(parsed.day ?? { date: dateKey, open: [], allRecords: [] }, deletions, restores)
    const digest = digestDay(dateKey, visible.map(v2RecordLike))
    if (digest !== null) digests.push(digest)
  }
  const totals: DotsTotals = { days: digests.length, records: 0, open: 0, done: 0, skipped }
  for (const digest of digests) {
    totals.records += digest.total
    totals.open += digest.open
    totals.done += digest.done
  }
  return { generatedAt: nowIso(now()), deviceId, days: digests, totals, skippedDetails }
}

/** v2 快照选项：与 `DotsSnapshotOptions` 同形（设备枚举选项在 v2 不适用）。 */
export interface DotsV2SnapshotOptions extends DotsV2ScanOptions {
  dsh?: DotsDshProbe
  version?: string
  note?: string
}

/** 用 v2 端口造一份快照（不碰 git 写命令，只读）。 */
export async function collectDotsSnapshotV2(
  ports: DotsV2Ports,
  deviceId: string,
  options: DotsV2SnapshotOptions = {},
): Promise<DotsSnapshot> {
  const aggregate = await aggregateDotsV2(ports, deviceId, options)
  const dsh =
    options.dsh !== undefined
      ? sanitizeProbedStatus(await options.dsh({ gitBridge: true, deviceId: aggregate.deviceId }))
      : buildDshStatus({ gitBridge: true, version: options.version ?? detectDshVersion() })
  const snapshot: DotsSnapshot = {
    v: DOTS_SNAPSHOT_VERSION,
    generatedAt: aggregate.generatedAt,
    deviceId: aggregate.deviceId,
    days: aggregate.days,
    totals: aggregate.totals,
    dsh,
  }
  if (options.note !== undefined && options.note !== '') snapshot.note = options.note
  return snapshot
}

/** 工具入口：共享 v2 端口 → 快照。只读，不调用 git 的写命令。 */
export async function dotsSnapshotFromV2(
  ports: DotsV2Ports,
  deviceId: string,
  options: DotsV2SnapshotOptions = {},
): Promise<DotsSnapshot> {
  return await collectDotsSnapshotV2(ports, deviceId, options)
}
