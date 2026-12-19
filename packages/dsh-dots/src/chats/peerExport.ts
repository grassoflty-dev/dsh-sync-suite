/**
 * b68 Stage-2：平板内嵌宿主的**导出/暂存**阶段（只写 `$DSH_HOME/peer-export/`）。
 *
 * 只读本机 `$DSH_HOME/sessions`（与 PC 导出同一套 `listLocalSessions()` / `readSessionEvents()`），
 * 只把冻结 header ∈ {chat,dots}、有效 preset ∈ {chat,dots}、且现有 `buildChatExport()` 能成功
 * 构建投影的会话写成：
 *
 *   <DSH_HOME>/peer-export/<sessionId>/session.jsonl   # 与 chats/ 同一份 allow-list 投影字节
 *   <DSH_HOME>/peer-export/<sessionId>/staged.json     # 最终 meta 去掉 owner 字段的严格记录
 *
 * 本模块**不碰仓库 / 不跑 git / 不写 chats/ · chat-sessions/ · sessions/**，也不读凭据。
 * 暂存区由平板 App 排空并提交；插件这一侧只做导出。写入是 tmp+rename、`session.jsonl` 先、
 * `staged.json` 最后；`staged.json` 为单行紧凑 JSON + 一个 LF。函数本身绝不抛，逐会话失败
 * 只计入返回计数。重跑幂等：内容（sha256）未变的已存在合法记录不重写，字节保持不变。
 *
 * `updatedAt` 语义：生产环境（未注入 `options.now`）取源会话文件的 mtime（`info.mtime`），
 * 只有测试注入时钟时才用注入值。App 发布成功后会清理暂存，稳定时钟保证同一内容再次导出
 * 仍得到逐字节相同的 `staged.json`（不产生仅 meta 变化的提交/推送振荡）。
 * App/bridge 会拒绝的会话 id（含 `.tmp-`/`.bak-`、以 `.tmp`/`.bak` 结尾或含 `..`）同样跳过，
 * 不生成永远排不空的暂存。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { dshHome } from '../engine/paths.js'
import { TABLET_OWNER, PEER_EXPORT_DIR, parseStagedSession } from './peerTabletSessions.js'
import type { StagedSessionRecord } from './peerTabletSessions.js'
import { buildChatExport, presetGateAllows } from './exportChats.js'
import { frozenHeaderPresetOf, isSafePeerSessionId, parsePeerTranscript } from './peerSessions.js'
import { listLocalSessions, readSessionEvents } from './readSessions.js'
import type { LocalSessionInfo } from './types.js'

/** 内嵌宿主的环境指针：ArkTS 传入 App 的 git 工作树根；PC 宿主没有它。 */
const EMBEDDED_HOST_POINTER_ENV = 'DSH_OHOS_APP_REPO_DIR'

/** `runPeerExportStaging` 的选项（测试注入时钟与隔离目录；缺省走 `DSH_HOME` 环境）。 */
export interface PeerExportStagingOptions {
  /** 覆盖会话根（缺省 `<dshHome>/sessions`）。 */
  sessionsRoot?: string
  /** 覆盖用户主目录（缺省 `DSH_HOME` 环境 / `os.homedir()`；`dshHome(homeDir)` = `<homeDir>/.dsh`）。 */
  homeDir?: string
  /**
   * 注入导出时钟（测试专用）：注入时 `meta.updatedAt` 与 `buildChatExport` 的 `now` 均用它。
   * 生产不注入；缺省按会话取源会话文件 mtime（`info.mtime`）作为稳定时钟。
   */
  now?: Date
}

/** 一轮暂存导出的计数：`scanned = staged + skipped`；`written ≤ staged`（未变的合法记录不重写）。 */
export interface PeerExportStagingResult {
  /** 扫描到的本机会话数。 */
  scanned: number
  /** 成功存在于暂存区（本次写入或此前已合法存在）的会话数。 */
  staged: number
  /** 未暂存（不安全 id / 非发布 preset / 坏会话 / builder 或写盘失败）的会话数。 */
  skipped: number
  /** 本次实际（重）写了文件的会话数。 */
  written: number
}

/** 嵌入宿主判定：只认非空 trimmed 的 `DSH_OHOS_APP_REPO_DIR`（PC 上没有该变量）。 */
export function isEmbeddedHost(env: Record<string, string | undefined>): boolean {
  if (env === null || typeof env !== 'object') return false
  const pointer = env[EMBEDDED_HOST_POINTER_ENV]
  return typeof pointer === 'string' && pointer.trim() !== ''
}

type StageOutcome = 'skipped' | 'unchanged' | 'written'

/**
 * 导出侧"可发布会话 id"判定，与 App/bridge 的拒绝口径对齐（fail-closed）：
 *  - `isSafePeerSessionId()`（合同安全正则 + 长度 + 拒绝 `.`/`..`）本身保持不变；
 *  - App `isPublishablePeerSessionId()`/`hasPeerTempMarker()` 另外拒绝含 `.tmp-`/`.bak-`
 *    或以 `.tmp`/`.bak` 结尾的临时残留标记；
 *  - App `isOwnPeerSessionPath()` 另外拒绝任何含 `..` 的路径，因此也拒绝含 `..` 的会话 id。
 * 这些 id 的暂存永远会被 App/bridge 拒收、无法排空，所以导出器直接跳过（计入 skipped），
 * 不创建暂存目录。
 */
function isPublishableStagedSessionId(value: string): boolean {
  if (!isSafePeerSessionId(value)) return false
  if (value.includes('..')) return false
  if (value.includes('.tmp-') || value.includes('.bak-')) return false
  if (value.endsWith('.tmp') || value.endsWith('.bak')) return false
  return true
}

/** 清掉本模块自己的两个 tmp 名（尽力而为；失败不影响正确性，下一次会覆盖/清理）。 */
async function cleanupTmp(files: string[]): Promise<void> {
  for (const file of files) {
    try {
      await rm(file, { force: true })
    } catch {
      /* 清理失败不影响数据正确性 */
    }
  }
}

/**
 * 处理一个本机会话。`now` 是本次导出的 `updatedAt` 时钟（生产 = 源会话文件 mtime，测试 = 注入时钟）。
 * 任何失败都向上抛给调用方计数（调用方吞掉并记 skipped），本函数不写日志。
 */
async function stageOne(
  info: LocalSessionInfo,
  stagingRoot: string,
  now: Date,
): Promise<StageOutcome> {
  // 第一道：目录 id 会进路径，先过与 Stage-1 相同的安全 id 白名单，并跳过 App/bridge 拒收的 id。
  if (!isPublishableStagedSessionId(info.sessionId)) return 'skipped'
  const events = await readSessionEvents(info.file)
  // b77：有效 preset 门（header 初值 + 最后一条 agent-preset/selected）。
  // rc.3 里 UI 新建的空白会话 header 是默认 standard，用户选的 preset 只记在选择事件里；
  // 旧实现只看 header 会把所有 UI 建的 chat/dots 会话误判为 work 跳过。标准会话（无选择）仍拒。
  if (!presetGateAllows(events.header, events.events)) return 'skipped'
  // 复用现有导出器（唯一投影 + L1/L2/L3 + 消息计数 + workspaceName/model）；它返回的 chats meta
  // 中 deviceId/lease 等字段只用于 chats 命名空间，本模块只取投影与展示字段、绝不写进 staged。
  const built = buildChatExport(info, events, { deviceId: TABLET_OWNER, now })
  // 最终暂存目录名是 header 的 id（缺省回退目录 id）：仍须是 App/bridge 能排空的可发布 id。
  if (!isPublishableStagedSessionId(built.id)) return 'skipped'
  // 有效 preset 门（共享 Stage-1 规则）：header 门 + 后续 agent-preset/selected 仍须 chat/dots。
  // 这一调用同时要求投影首条 header 的 id 等于 sessionId、末尾有 LF、没有坏行。
  if (parsePeerTranscript(built.jsonl, built.id) === null) return 'skipped'
  // meta/staged 的 agentPreset 是投影首条 session 行的冻结 header 值（不是有效 preset）。
  const frozenPreset = frozenHeaderPresetOf(built.jsonl)
  if (frozenPreset === null) return 'skipped'

  const staged: StagedSessionRecord = {
    schemaVersion: 1,
    sessionId: built.id,
    agentPreset: frozenPreset,
    title: built.meta.title,
    createdAt: built.meta.createdAt,
    updatedAt: built.meta.updatedAt,
    messageCount: built.meta.messageCount,
    sha256: built.meta.sha256,
    workspaceName: built.meta.workspaceName,
    redactions: built.meta.redactions,
    ...(built.meta.model === undefined ? {} : { model: built.meta.model }),
  }
  const stagedText = `${JSON.stringify(staged)}\n`

  const dir = path.join(stagingRoot, built.id)
  const sessionFile = path.join(dir, 'session.jsonl')
  const stagedFile = path.join(dir, 'staged.json')
  const tmpFiles = [`${sessionFile}.tmp`, `${stagedFile}.tmp`]

  // 幂等：已存在且严格合法的记录，若 sha256 与本次投影一致（源会话的可见内容未变），
  // 保留原字节（包括首次写入的 updatedAt），只清理可能残留的 tmp。坏/缺/半记录走重写。
  try {
    const existingBytes = await readFile(sessionFile)
    const existingText = await readFile(stagedFile, 'utf8')
    const existing = parseStagedSession(existingText, existingBytes, built.id)
    if (existing.ok && existing.staged.sha256 === built.meta.sha256) {
      await cleanupTmp(tmpFiles)
      return 'unchanged'
    }
  } catch {
    // 文件缺失 / 不可读 / 未知状态：按需要重写处理。
  }

  await mkdir(dir, { recursive: true })
  try {
    // 先写 session.jsonl 的 tmp，再写 staged.json 的 tmp；rename 时也是 session 先、staged 最后。
    await writeFile(tmpFiles[0]!, built.jsonl, 'utf8')
    await writeFile(tmpFiles[1]!, stagedText, 'utf8')
    await rename(tmpFiles[0]!, sessionFile)
    await rename(tmpFiles[1]!, stagedFile)
  } catch (error) {
    await cleanupTmp(tmpFiles)
    throw error
  }
  return 'written'
}

/**
 * 导出并暂存本机可发布的会话（仅 `$DSH_HOME/peer-export`，无 git / 无仓库 / 无会话存储写入）。
 *
 * 逐会话失败只计数；函数本身不抛。再次运行对内容未变的合法记录是字节幂等的。
 */
export async function runPeerExportStaging(
  options: PeerExportStagingOptions = {},
): Promise<PeerExportStagingResult> {
  const result: PeerExportStagingResult = { scanned: 0, staged: 0, skipped: 0, written: 0 }
  try {
    const opts: PeerExportStagingOptions =
      options !== null && typeof options === 'object' ? options : {}
    const homeDir = typeof opts.homeDir === 'string' && opts.homeDir.trim() !== '' ? opts.homeDir : undefined
    const sessionsRoot =
      typeof opts.sessionsRoot === 'string' && opts.sessionsRoot.trim() !== '' ? opts.sessionsRoot : undefined
    // 未注入时钟（生产）时按会话使用源会话文件 mtime 作为稳定 clock；注入时钟仅测试使用。
    const injectedNow = opts.now instanceof Date ? opts.now : undefined
    const sessionOptions = {
      ...(sessionsRoot === undefined ? {} : { sessionsRoot }),
      ...(homeDir === undefined ? {} : { homeDir }),
    }
    // 与 PC 导出完全相同的会话发现方式；目录缺失/不可读时返回空数组。
    const sessions = await listLocalSessions(sessionOptions)
    // 确定性顺序：按 sessionId，再以 slug/file 打破并列（同一轮内写入顺序固定）。
    const ordered = sessions.slice().sort((left, right) => {
      if (left.sessionId !== right.sessionId) return left.sessionId < right.sessionId ? -1 : 1
      if (left.slug !== right.slug) return left.slug < right.slug ? -1 : 1
      return left.file < right.file ? -1 : left.file > right.file ? 1 : 0
    })
    const stagingRoot = path.join(dshHome(homeDir), PEER_EXPORT_DIR)
    for (const info of ordered) {
      result.scanned += 1
      try {
        // 生产：updatedAt = 源会话文件最后修改时间（内容不变则重导出字节稳定，App 清理暂存后
        // 不会制造仅 meta 变化的提交/推送）；测试：使用显式注入的 now。
        const clock = injectedNow ?? new Date(info.mtime)
        const outcome = await stageOne(info, stagingRoot, clock)
        if (outcome === 'skipped') {
          result.skipped += 1
        } else {
          result.staged += 1
          if (outcome === 'written') result.written += 1
        }
      } catch {
        // 单个会话的读取/构建/写盘失败不影响其它会话，也绝不把内容或路径带出函数。
        result.skipped += 1
      }
    }
  } catch {
    // 灾难性选项/环境失败也返回已统计计数（函数 total；绝不删除或改动用户数据）。
  }
  return result
}
