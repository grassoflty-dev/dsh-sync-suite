/**
 * v2 写半侧的**生产接线点**（M1）：把迁移门禁、仓库外 outbox、真实 git 端口和
 * 同步周期组装成一个运行时，并从插件真实启动路径 `src/index.ts:apply()` 挂载。
 *
 * 这里刻意**不重连** v1 的 `timeline_*` 工具（v1 `devices/**` 读写栈已在 b31 / R10 删除，
 * 工具侧只剩 v2 `src/schedule/{tools,v2Bridge}.ts` 这一条活路径）；
 * 本模块只负责 v2 timeline 的首跑迁移与周期，失败一律 typed、零静默。
 *
 * 两条触发路径：`start()` 是激活时的首跑（只在 outbox 有待同步意图时跑周期），
 * `pull()` 是后台定时器（`startPeriodic()`，默认 `SYNC_INTERVAL_MS` 一次）的拉取——
 * 空 outbox 也照跑，否则远端（平板）先提交的记录永远不会被拉下来。
 *
 * 工作根由 `src/sync/repoRoot.ts` 按 `DSH_DOTS_REPO_ROOT` → `DSH_DOTS_APP_FILES_DIR`
 * （已废弃别名）→ 默认 `~/.dsh/dots/repos/<repoHash>` 的优先级解析；没有 env 也照样工作，
 * 旧的「缺 App filesDir」fail-closed 分支已删除。根不可创建/写入时 typed `E_REPO_ROOT_UNAVAILABLE`。
 * 迁移只在「旧 work 目录存在且新 repos 根不存在」时发生，先备份再移动且幂等。
 */
import path from 'node:path'
import { SettingsStore, LocalStateStore } from '../engine/settings.js'
import { resolveProfileDir, statePaths } from '../engine/paths.js'
import type { StatePaths } from '../engine/paths.js'
import { SyncError } from '../engine/errors.js'
import { NodeTimelineFs } from '../timeline/write.js'
import {
  NodeMigrationIo,
  ensureRepoRoot,
  legacyWorkDir,
  migrateIfNeeded,
  resolveV2RepoDirDetailed,
} from './repoPath.js'
import type { RepoRootLogger } from './repoRoot.js'
import { NodeOutboxPort } from './outbox.js'
import { GitRepoV2Port } from './gitPort.js'
import { runV2Cycle, chatExportSuccessLineOf } from './cycle.js'
import { CHAT_EXPORT_REPO_MISSING_LINE } from './cycle.js'
import type {
  AutoChatExportOutcome, ChatAdoptCycleView, ChatAdoptPhasePort, ChatExportCycleView, ChatExportPhasePort,
  ChatPromptCycleView, ChatPromptPhasePort, CycleOptions, CycleResult,
} from './cycle.js'
import {
  listLocalSessions,
  readChatIndex,
  readHiddenChatIds,
  selectAutoExportCandidates,
  writeChatExportPayloads,
} from '../chats/index.js'
import { createChatAdoptPhase as createChatAdoptPhaseFn, chatAdoptLineOf, isChatAdoptCode } from '../chats/adopt.js'
import type { ChatSessionAdopter } from '../chats/adopt.js'
// b50 / mod-plugin-chat-prompt-delivery：待发消息投递相位（只装配；规则全在 chats/promptDelivery.ts）。
import { createChatPromptDeliveryPhase } from '../chats/promptDelivery.js'
import type { ChatPromptController } from '../chats/promptDelivery.js'
import { chatPromptLineOf, isChatPromptCode } from '../chats/prompts.js'
// 账本是**同一份**（record-on-success）：文件与格式全部复用 remote/promptLedger.ts，不另造第二套。
import { createPromptLedger } from '../remote/promptLedger.js'
import type { PromptLedgerStore } from '../remote/promptLedger.js'
// P1-1：「已投递、但账本没写成」的仓库外事实文件（账本的兄弟，活过进程重启）。
import { PROMPT_PENDING_FILE, createPromptPendingGuard } from '../chats/promptPendingGuard.js'
import type { PromptPendingGuardStore } from '../chats/promptPendingGuard.js'
// b37：激活身份落盘（「本进程加载了哪个构建」），纯诊断，从不 throw。
import { writeHostLoadStamp } from './hostLoad.js'
// b75 / mod-plugin-config-mirror：PC 非敏感配置镜像阶段（只读 profile；embedded 环境下 run() no-op）。
import { createConfigMirrorPhase as createConfigMirrorPhaseFn } from './configMirror.js'
import type { ConfigMirrorPhasePort } from './configMirror.js'

/**
 * 写入侧的同步判据（**总函数**，任何输入都返回 boolean，绝不抛）。
 *
 * 它只回答「这次写入真的到达远端了吗」；后台拉取周期是否跑完、是否与远端一致，
 * 由下面的 `isConvergedCycle()` 回答（两个判据不可合并，见该函数的注释）。
 *
 * 只认「确实发生过同步」的三种结果形状，按优先级互斥判定：
 *  1. v1 `push()` 结果 `{ pushed }`：只要 `pushed` 是 boolean 就以它为准，
 *     `false` = 本次没有任何东西到达远端，拒绝；
 *  2. v1 `apply()` 结果（带 `verified: true`）：写回本地成功，接受（既有语义不变）；
 *  3. v2 `CycleResult`：只有 `ok === true && code === 'ok'`
 *     且 `attempts` 有限并为正数，才证明至少一次真实 push 成功返回。`attempts === 0` 的纯快进 / 无写入周期、
 *     outbox 只停放（nothing reached remote）以及 `ok === false` 的
 *     diverged / refused / push-rejected 周期一律拒绝。
 * 其余形状（null / 数组 / 缺字段 / 类型不符）fail-closed。
 */
export function shouldMarkSynced(result: unknown): boolean {
  // P2-2：「永不抛」必须是代码事实——被撤销的 Proxy / 抛异常的 getter 也只返回 false。
  try {
    if (result === null || typeof result !== 'object' || Array.isArray(result)) return false
    const record = result as Record<string, unknown>
    if (typeof record.pushed === 'boolean') return record.pushed === true
    if (record.verified === true) return true
    // P2-1：只有有限且为正的 attempts 才算真实推送的正面证据；Infinity / NaN 不算。
    const attempts = record.attempts
    return record.ok === true && record.code === 'ok' &&
      Number.isFinite(attempts) && (attempts as number) > 0
  } catch {
    return false
  }
}

/** 落戳回调的最小形状：只吃周期结果，不暴露 state.json / 时钟 / RPC 服务。 */
export type MarkSyncedFn = (result: CycleResult) => void

/**
 * v2 唯一落戳动作：判据为假时零动作；为真时**恰好调用一次** mark。
 * 保证口径是「每个成功周期恰好盖一次」——不是「一个 save 总共只能盖一次」：
 * 两个成功周期就是两戳，成功 + no-op 仍只有一戳。v1 push/apply 保持既有语义，不走这里。
 */
export function stampIfSynced(result: unknown, mark: MarkSyncedFn): boolean {
  if (!shouldMarkSynced(result)) return false
  mark(result as CycleResult)
  return true
}

/**
 * 拉取判据（**总函数**：任何输入都返回 boolean，绝不抛；被撤销的 Proxy / 抛异常的 getter
 * 也只返回 false）。
 *
 * 它回答的是与 `shouldMarkSynced()` **不同**的问题：
 *  - 本函数：「这一轮后台周期真的跑完并证明与远端一致」——包括 outbox 为空、`attempts === 0`
 *    的纯拉取 / 纯快进周期。只要周期把 days / writtenPaths / outbox 三份事实和 attempts 数字
 *    都交了出来，就说明它走完了 fetch + 门禁 + 一致性检查；
 *  - `shouldMarkSynced()`：「这次写入真的到达远端了吗」。
 *
 * 两个判据**绝不能合并**：合并会把 b24 的写入保证重新解释（纯拉取周期会被说成"推上去了"），
 * 而那条保证被多个测试逐字钉住。两者都 fail-closed：形状不全、类型不符、畸形输入一律 false。
 */
export function isConvergedCycle(result: unknown): boolean {
  try {
    if (result === null || typeof result !== 'object' || Array.isArray(result)) return false
    const record = result as Record<string, unknown>
    return record.ok === true && record.code === 'ok' &&
      Array.isArray(record.days) && Array.isArray(record.writtenPaths) &&
      Array.isArray(record.outbox) && typeof record.attempts === 'number' &&
      Number.isFinite(record.attempts)
  } catch {
    return false
  }
}

/**
 * 落戳动作（拉取侧）：判据为假时零动作；为真时**恰好调用一次** mark。
 *
 * 与 `stampIfSynced()` 同形状（那次回答"写入到达远端"，这次回答"周期跑完且与远端一致"），
 * 但 mark 自身的异常不外抛：抛错说明这一戳没落成，返回 false——与 runCycle 里
 * 「mark 抛错 ⇒ stampCount 不 +1」同口径，绝不把落戳失败包装成同步成功。
 */
export function stampIfConverged(result: unknown, mark: MarkSyncedFn): boolean {
  if (!isConvergedCycle(result)) return false
  try {
    mark(result as CycleResult)
    return true
  } catch {
    return false
  }
}

/**
 * mod-plugin-v2-marksynced：默认落戳器工厂（唯一实现）。
 * V2SyncRuntime 与 schedule v2 工具桥共用它，绝不出现第二份「何时算同步」的判定。
 * 与 rpc.ts 的 markSynced() 共用同一 ISO 形状：Date.toISOString()。
 * state.json 写失败只影响展示，绝不让已成功的同步变成失败（与 v1 markSynced 同口径）。
 */
export function createDefaultMarkSynced(
  paths: StatePaths,
  now: () => Date = (): Date => new Date(),
): MarkSyncedFn {
  const stateStore = new LocalStateStore(paths)
  return () => {
    try {
      stateStore.writeLastSyncAt(now().toISOString())
    } catch {
      /* state.json 只是 UI 展示用的运行事实 */
    }
  }
}

/**
 * 进程内唯一周期闸：后台 tick（`pull()`）、激活首跑（`start()`）与工具写入
 * （`V2ScheduleBridge.add`）共用同一条串行链。
 *
 * 为什么必须是**进程级**而不是各自的 single-flight：`runV2Cycle` 在周期开始时读一次 outbox
 * （`cycle.ts:1610`），之后用这份快照整份写回（`:1851/:1866/:1915/:1931`）。两个周期并发时，
 * 后写回的那一份会覆盖掉对方刚入队的意图——工具侧甚至会照旧返回 `pushed:true`，形成静默丢失。
 * `V2SyncRuntime` 与 `V2ScheduleBridge` 是两个端口、同一份工作副本，所以闸只能有一把。
 *
 * 语义：任务严格按调用顺序串行；前一个任务失败不毒化链条（下一个照跑）；各自拿到自己的
 * 结果或异常，闸本身绝不改写结果。
 */
let cycleChain: Promise<unknown> = Promise.resolve()
export function withCycleLock<T>(task: () => Promise<T>): Promise<T> {
  const run = cycleChain.then(() => task())
  cycleChain = run.then(() => undefined, () => undefined)
  return run
}

/**
 * 后台拉取节拍（毫秒）：本模块唯一的定时器来源，与平板端 5 分钟冷却同一数量级。
 *
 * 为什么是 5 分钟而不是更短：每个 tick 都要一次真实 `git fetch`（一次网络往返，https+token
 * 时还要拉起 askpass 的 node 子进程），压到秒级会把"远端有没有新提交"变成常态化的网络与
 * 进程抖动，而收益只是几十毫秒的时效。
 * 为什么不是更长：远端（平板）先提交的记录只有被拉下来才会出现在桌面端，用户对"刚在平板上
 * 记了一条"的容忍是分钟级；半小时会把两端看起来像不同步。
 * 所以 5 分钟是「fetch 成本 vs. 陈旧读」的折中：比它更短不值，比它更长就会真的看到旧数据。
 */
export const SYNC_INTERVAL_MS = 5 * 60_000

export interface V2RuntimeOptions {
  homeDir?: string
  /** 覆盖 profile 目录；b75 镜像只读源。未给时按 `resolveProfileDir`（DSH_PROFILE_DIR / 默认 web）解析。 */
  profileDir?: string
  /** 已废弃注入通道（等价于 DSH_DOTS_APP_FILES_DIR）；新 env DSH_DOTS_REPO_ROOT 优先。 */
  appFilesDir?: string
  /** 宿主 logger（可选）；工作根选择那一行只经它输出。 */
  logger?: RepoRootLogger
  allowLocalRepo?: boolean
  /**
   * 注入的固定时刻（测试接缝）：运行时把它当**时钟**用——周期的 `now` 与成功落戳的 ISO
   * 形状都取它。不注入时每处都现取一次 `new Date()`，因此生产落戳是"同步发生的瞬间"，
   * 而不是插件激活的瞬间。
   */
  now?: Date
  /** 后台拉取节拍（测试接缝）；不注入时用 `SYNC_INTERVAL_MS`。 */
  intervalMs?: number
  /**
   * mod-plugin-v2-marksynced：rpc.ts 的 `markSyncedFromCycle` 注入口（测试可塞 spy）。
   * 不注入时运行时自行落戳：`start()` / `syncNow()` 走 `stampIfSynced`，`pull()` 在写入判据
   * 未命中时再走 `stampIfConverged`；两条路共用同一个 `LocalStateStore` 与同一个 `clock`。
   */
  markSynced?: MarkSyncedFn
  /** 测试注入：替换唯一周期执行器，用来钉住「两个调用点共用一次落戳」。 */
  cycleRunner?: (options: CycleOptions) => Promise<CycleResult>
  /**
   * mod-chat-declaration：宿主会话采纳端口（由 `src/index.ts` 用 `hostSessionAdopterOf()`
   * 惰性适配 `ctx.sessionController`）。不注入 / null ⇒ 整轮短路成 `E_HOST_UNAVAILABLE`
   * （剩下的声明记 `deferred`，下一轮重试）——平板永远不会看到"已创建"的假象。
   * 只在构造时**保存**这个适配器；真正的服务解析发生在每次 create 调用里。
   */
  sessionAdopter?: ChatSessionAdopter | null
  /**
   * mod-chat-declaration：本机是否已有某个 id 的会话。
   * 不注入时运行时用**导出相位那一套** `listLocalSessions()`（同 sessions 根、同两段扫描）
   * 现扫一次，并在一个周期内复用扫描结果——绝不发明第二种"找本地会话"的办法。
   */
  hasLocalSession?: (id: string) => Promise<boolean>
  /**
   * mod-plugin-chat-prompt-delivery：宿主会话投递端口（由 `src/index.ts` 用
   * `hostPromptControllerOf()` 惰性适配 `ctx.get('sessionController')`）。不注入 / null ⇒
   * 每条尝试都收敛成 `E_PROMPT_DELIVERY_FAILED`（消息留在仓库里，绝不假装送进去了）。
   * 只在构造时**保存**这个适配器；真正的服务解析发生在每条消息的 prompt 调用里。
   */
  promptHost?: ChatPromptController | null
}

export interface V2RuntimeStatus {
  ok: boolean
  code: string
  message: string
  repoDir: string
  /** 工作根选择原因（env override / deprecated alias / default），结构化上报，不靠 stdout。 */
  repoRootSource: string
  /** 与上面同一行日志文本，供宿主/测试读取。 */
  repoRootLogLine: string
  outboxFile: string
  migrated: boolean
  synced: boolean
  cycle?: CycleResult
  /**
   * P1-1：`src/client.js` 渲染的 `status.chatExportLine` 的唯一生产物。
   * 空串 = 这一轮没有 chat 自动发布结果（面板就不渲染那一行）；非空一定是 typed 安全文案。
   */
  chatExportLine: string
  /**
   * mod-chat-declaration：`status.chatAdoptLine` 的唯一生产物（面板那一行）。
   * 空串 = 没有可展示的采纳结论（全干净 / 从未跑过）；非空一定是 `<冻结句子>（<冻结码>）`，
   * 句子与码都来自 `chats/adopt.ts` 的唯一一张表——宿主原文、路径、token 没有任何上屏通道。
   */
  chatAdoptLine: string
  /**
   * mod-chat-declaration：这一轮**逐码**条数（码 → 条数，只含冻结码）。
   * 面板按它一行一个原因渲染：两条声明因为两个原因失败时仍然分得清；
   * `state.json` 存同一张表，所以重启后仍可诊断。空对象 = 没有结论。
   */
  chatAdoptCodes: Record<string, number>
  /**
   * mod-plugin-chat-prompt-delivery：`status.chatPromptLine` 的唯一生产物（面板那一行）。
   * 空串 = 没有可展示的投递结论（全干净 / 从未跑过）；非空一定是 `<冻结句子>（<冻结码>）`，
   * 句子与码都来自 `chats/prompts.ts` 的唯一一张表——宿主原文、会话 id、正文、路径、token
   * 没有任何上屏通道。
   */
  chatPromptLine: string
  /** mod-plugin-chat-prompt-delivery：这一轮**逐码**条数（码 → 条数，只含冻结码）。 */
  chatPromptCodes: Record<string, number>
}

/**
 * P1-1：把最近一次周期投影成面板的安静状态行——没有按钮、没有 toast，也不拼成功假象。
 * 失败时周期 message 本身就是四点常量生成的唯一文案（`cycle.ts::chatExportFailureLineOf` /
 * `chatExportSuccessLineOf`），这里原样带出，绝不在运行时再写第二份措辞。
 */
export function chatExportLineFromCycle(cycle: CycleResult | null | undefined): string {
  if (cycle === null || typeof cycle !== 'object' || Array.isArray(cycle)) return ''
  const view: ChatExportCycleView | undefined = cycle.chatExport
  if (view === undefined) return ''
  return cycle.ok ? chatExportSuccessLineOf(view) : cycle.message
}

/**
 * mod-chat-declaration：把一次周期的采纳视图投影成面板「最后一条」那一行。
 * 只认冻结码（`chatAdoptLineOf` 对未知码返回空串），空码 = 空串——面板据此不渲染。
 */
export function chatAdoptLineFromCycle(cycle: CycleResult | null | undefined): string {
  if (cycle === null || typeof cycle !== 'object' || Array.isArray(cycle)) return ''
  const view: ChatAdoptCycleView | undefined = cycle.chatAdopt
  if (view === undefined || typeof view.lastCode !== 'string') return ''
  return chatAdoptLineOf(view.lastCode)
}

/**
 * 逐码计数的**唯一**消毒器：只留冻结码与非负整数。
 *
 * 面板与 `state.json` 都只认这张表里的码，所以任何来路不明的 key（宿主文本、带路径的字符串）
 * 在进入状态之前就被丢掉——这是"宿主文本永不上屏 / 永不落盘"的实现位置。
 */
export function adoptCodesOf(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [code, count] of Object.entries(value as Record<string, unknown>)) {
    if (!isChatAdoptCode(code)) continue
    if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) continue
    out[code] = count
  }
  return out
}

/** 同上，从周期视图取（空对象 = 没有结论）。 */
export function chatAdoptCodesFromCycle(cycle: CycleResult | null | undefined): Record<string, number> {
  if (cycle === null || typeof cycle !== 'object' || Array.isArray(cycle)) return {}
  const view: ChatAdoptCycleView | undefined = cycle.chatAdopt
  if (view === undefined) return {}
  return adoptCodesOf(view.codes)
}

/**
 * mod-plugin-chat-prompt-delivery：把一次周期的投递视图投影成面板「最后一条」那一行。
 * 只认冻结码（`chatPromptLineOf` 对未知码返回空串），空码 = 空串——面板据此不渲染。
 */
export function chatPromptLineFromCycle(cycle: CycleResult | null | undefined): string {
  if (cycle === null || typeof cycle !== 'object' || Array.isArray(cycle)) return ''
  const view: ChatPromptCycleView | undefined = cycle.chatPrompt
  if (view === undefined || typeof view.lastCode !== 'string') return ''
  return chatPromptLineOf(view.lastCode)
}

/**
 * 逐码计数的**唯一**消毒器（投递侧）：只留 `chats/prompts.ts` 冻结表里的码与非负整数。
 *
 * 与 `adoptCodesOf` 同一条纪律、不同一张表：面板与 `state.json` 只认冻结码，任何来路不明的 key
 * （宿主文本、带路径的字符串、会话 id）在进入状态之前就被丢掉——这是"宿主文本永不上屏 / 永不落盘"
 * 在投递侧的实现位置。
 */
export function promptCodesOf(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [code, count] of Object.entries(value as Record<string, unknown>)) {
    if (!isChatPromptCode(code)) continue
    if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) continue
    out[code] = count
  }
  return out
}

/** 同上，从周期视图取（空对象 = 没有结论）。 */
export function chatPromptCodesFromCycle(cycle: CycleResult | null | undefined): Record<string, number> {
  if (cycle === null || typeof cycle !== 'object' || Array.isArray(cycle)) return {}
  const view: ChatPromptCycleView | undefined = cycle.chatPrompt
  if (view === undefined) return {}
  return promptCodesOf(view.codes)
}

/** 稳定的逐码比较用表单（code 升序的 `[code, count]` 对）：只用于"要不要重写 state.json"。 */
function sortedCodes(value: unknown): Array<[string, number]> {
  const table = adoptCodesOf(value)
  return Object.keys(table).sort().map((code) => [code, table[code]!] as [string, number])
}

/** 同上（投递侧）：两张冻结表各自过滤，绝不共用一份（否则一方的码会在另一方被当成未知丢掉）。 */
function sortedPromptCodes(value: unknown): Array<[string, number]> {
  const table = promptCodesOf(value)
  return Object.keys(table).sort().map((code) => [code, table[code]!] as [string, number])
}

interface EffectContext {
  effect(effect: () => (() => void) | void, label?: string): unknown
  /** Cordis 宿主 logger（有就用，没有就静默）。 */
  logger?: RepoRootLogger
}

/** 唯一生产装配处：真实端口与路径都在这里 new 出来，不存在「库函数无人调用」。 */
export class V2SyncRuntime {
  readonly repoDir: string
  readonly outbox: NodeOutboxPort
  readonly repoRootSource: string
  readonly repoRootLogLine: string
  private readonly homeDir: string | undefined
  /** b75：镜像阶段只读的 profile 目录（只在构造时解析一次，运行期不读其它目录）。 */
  private readonly profileDir: string
  private readonly appFilesDir: string
  private readonly settings: SettingsStore
  private readonly allowLocalRepo: boolean
  /**
   * 唯一时钟：注入的固定时刻原样返回，未注入时每次现取 `new Date()`。
   * 周期的 `now` 与默认落戳器都用它，所以"上次同步"写的是同步发生的瞬间。
   */
  private readonly clock: () => Date
  private readonly markSynced: MarkSyncedFn
  private readonly cycleRunner: ((options: CycleOptions) => Promise<CycleResult>) | undefined
  /** 宿主会话采纳端口（可为 null）：采纳阶段每次 run 时读取，构造期只保存引用。 */
  private readonly sessionAdopter: ChatSessionAdopter | null
  /**
   * 本地会话检查端口：注入版原样使用；未注入时用导出相位同一套 `listLocalSessions()`，
   * 且每个周期只扫一次（见 `localSessionProbe()`）。null = 用默认实现。
   */
  private readonly injectedHasLocalSession: ((id: string) => Promise<boolean>) | null
  /**
   * 按 id 的失败闩（**每进程一份**）：key（声明 id，坏文件名用文件名）→ 冻结码。
   * 只存内存、绝不落盘；重启即清。它保证一条坏声明不会每 5 分钟撞一次宿主，
   * 同时**不限制**成功采纳的数量（成功从不入闩）。
   */
  private readonly adoptLatch = new Map<string, string>()
  /** 宿主会话投递端口（可为 null）：投递阶段每次 run 时读取，构造期只保存引用。 */
  private readonly promptHost: ChatPromptController | null
  /**
   * 按会话 id 的投递失败闩（**每进程一份**）：只记 `E_PROMPT_SESSION_UNKNOWN`。
   * 只存内存、绝不落盘；重启即清。它保证一条指向不存在会话的消息不会每 5 分钟撞一次面板 /
   * state.json，同时**不限制**成功投递的数量（成功从不入闩）。
   */
  private readonly promptLatch = new Map<string, string>()
  /**
   * 「已投递、账本没写成」的**内存**闩（key = `${sessionId}\u0000${promptId}`）。
   *
   * 为什么必须有：账本写失败时文件里没有这条记录，下一轮若只看账本就会**再投一遍**——那正是
   * 设计 §4 说「不盲目重发」的那条路。只存内存、重启即清（重启后确实无法证明，只能由人先
   * 刷新会话再决定；这条边界写在 `chats/promptDelivery.ts` 的端口注释里）。
   */
  private readonly promptDeliveredUnledgered = new Set<string>()
  /**
   * 投递账本（record-on-success）：**同一个文件、同一种格式**（`remote/promptLedger.ts`），
   * 与远程 RPC 的 `prompt-ledger.json` 是同一份（见构造函数的路径注释）。构造期只建 store，
   * 不读不写：只有真的跑投递相位时才碰磁盘。
   */
  private readonly promptLedger: PromptLedgerStore
  /**
   * P1-1：`<dots 根>/prompt-ledger-pending.json`——「已投递、但账本没写成」的**仓库外**事实文件。
   * 与 `promptLedger` 同一个目录（账本的兄弟），因此它的读写都在工作副本之外，相位仍然零仓库写入。
   * 内存里的 `promptDeliveredUnledgered` 只是同一句事实的进程内副本；这个 store 让它活过重启。
   */
  private readonly promptPendingGuard: PromptPendingGuardStore
  /** state.json 的唯一读写口：采纳失败记录（`{code, at, codes}`）落在这里，与 lastSyncAt 同一份文件。 */
  private readonly stateStore: LocalStateStore
  /** 后台拉取节拍（毫秒）：options 未注入时 undefined，起点由 SYNC_INTERVAL_MS 兜底。 */
  private readonly intervalMs: number | undefined
  /** 本运行时实际落戳次数（供测试断言每个成功周期恰好 +1）。 */
  private stampCount = 0
  private lastStatus: V2RuntimeStatus | null = null
  /** 后台拉取定时器句柄；null = 未启动 / 已释放。 */
  private timer: ReturnType<typeof setInterval> | null = null
  /**
   * 单飞标志：`start()` 与 `pull()` 互不重叠（激活首跑期间 tick 只回报现状）。
   * 诚实边界：`syncNow()` 也占用它（运行期间 tick 会被跳过），但 `syncNow()` 自己**不排队**——
   * 它是测试 / 运维接缝，生产中没有任何调用者（见 `syncNow()` 的注释）。
   */
  private busy = false

  constructor(options: V2RuntimeOptions) {
    this.homeDir = options.homeDir
    this.profileDir = resolveProfileDir({
      ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
      ...(options.profileDir === undefined ? {} : { profileDir: options.profileDir }),
    })
    this.appFilesDir = (options.appFilesDir ?? process.env.DSH_DOTS_APP_FILES_DIR ?? '').trim()
    this.allowLocalRepo = options.allowLocalRepo === true
    const injected = options.now
    this.clock = injected !== undefined ? ((): Date => injected) : ((): Date => new Date())
    this.intervalMs = options.intervalMs
    const paths = statePaths(this.homeDir)
    this.settings = new SettingsStore(paths, { allowLocalRepo: this.allowLocalRepo })
    // 保留字面的 `await runV2Cycle(...)`（WIR02 生产装配点守卫逐字钉住），注入只作测试覆盖。
    this.cycleRunner = options.cycleRunner
    // 只保存适配器本身：宿主服务可能比插件晚挂载，解析必须发生在每次 create 调用里。
    this.sessionAdopter = options.sessionAdopter ?? null
    this.promptHost = options.promptHost ?? null
    this.injectedHasLocalSession = options.hasLocalSession ?? null
    this.stateStore = new LocalStateStore(paths)
    /*
     * 投递账本 = 仓库外 `<dots 根>/prompt-ledger.json`，**与远程 RPC 的 `remote/sessionPrompt.ts`
     * 同一个文件名**（那里 `LEDGER_FILE = 'prompt-ledger.json'`，路径同为 `statePaths().root`）：
     * 同一份格式、同一个事实（这条 requestId 已经投过），绝不另造第二本账。
     * 时钟走 `this.clock`，与周期 / 落戳用同一个时钟（测试可注入固定时刻）。
     */
    this.promptLedger = createPromptLedger({
      filePath: path.join(paths.root, 'prompt-ledger.json'),
      now: (): number => this.clock().getTime(),
    })
    /*
     * P1-1：账本写失败时"已投递、未落账"这条事实必须活过进程重启，否则下一轮只看账本
     * 就会把同一条消息第二次送进会话。它放在账本的**兄弟**位置（同一个 dots 根、工作副本之外），
     * 与账本共用注入时钟（临时文件名里的唯一后缀）。
     */
    this.promptPendingGuard = createPromptPendingGuard({
      filePath: path.join(paths.root, PROMPT_PENDING_FILE),
      now: (): number => this.clock().getTime(),
    })
    // 缺省落戳器与 rpc.ts 的 markSynced() 共用同一 ISO 形状：Date.toISOString()。
    // state.json 写失败只影响展示，绝不让已成功的同步变成失败（与 v1 markSynced 同口径）。
    // 只传 `this.clock` 本身，不传构造时抓到的 Date：每个周期落的是"现在"，不是激活时刻。
    this.markSynced = options.markSynced ?? createDefaultMarkSynced(paths, this.clock)
    // 单一仓库目录决策点：env 优先级 + 默认 ~/.dsh/dots/repos/<repoHash>/git-repo。
    const resolved = resolveV2RepoDirDetailed({
      appFilesDir: this.appFilesDir,
      repoUrl: this.settings.readSettings().repoUrl,
      homeDir: this.homeDir,
      logger: options.logger,
    })
    this.repoDir = resolved.repoDir
    this.repoRootSource = resolved.source
    this.repoRootLogLine = resolved.logLine
    const configuredRepoUrl = this.settings.readSettings().repoUrl
    // 仓库外 outbox（%USERPROFILE%\.dsh\dots\outbox\<repoHash>.json）。
    this.outbox = new NodeOutboxPort({
      stateRoot: paths.root,
      repoUrl: configuredRepoUrl === '' ? 'unconfigured' : configuredRepoUrl,
    })
  }

  /**
   * mod-plugin-chat-export-auto：把 chats/ 现成导出函数适配成周期端口。
   * 只做编排与结果投影：选择 / 门控 / 写盘全部复用已有导出，绝不在本文件写第二份实现；
   * 只写盘，不 commit / push——唯一提交与推送仍由 v2 周期拿走（设计 §10）。
   */
  private createChatExportPhase(): ChatExportPhasePort {
    return {
      run: async (): Promise<AutoChatExportOutcome> => {
        const deviceId = this.settings.readSettings().deviceId
        const local = await listLocalSessions(
          this.homeDir === undefined ? {} : { homeDir: this.homeDir },
        )
        const hiddenIds = await readHiddenChatIds(this.repoDir)
        const index = await readChatIndex(this.repoDir)
        const selection = await selectAutoExportCandidates({
          local, hiddenIds, index, workDir: this.repoDir, deviceId,
        })
        const written = await writeChatExportPayloads(this.repoDir, selection.exports, selection.decisions)
        return {
          paths: written.paths,
          exported: written.writtenIds.length,
          remaining: selection.remaining + (selection.exports.length - written.writtenIds.length),
          truncated: selection.truncated,
          timedOut: selection.timedOut,
          reason: written.ok ? '' : (written.reason ?? 'write-failed'),
        }
      },
    }
  }

  /**
   * `hasLocalSession` 的生产实现：**复用导出相位那一套**扫描（同 sessions 根、同两段目录、同
   * `session.v4.jsonl.zstd` 文件名，全在 `chats/readSessions.ts`），绝不另造一种"找本地会话"。
   *
   * 每个周期只扫一次：相位对每条声明都会问一次"本机有没有这个会话"，而一次扫描要 stat
   * 全部会话（真实机器上数百个）。扫描结果按周期缓存（`scanned` 闭包），一个周期内的多次询问
   * 共用同一份快照——本周期刚采纳出来的会话不在快照里也没关系：一条声明只有一个文件，
   * 同一 id 不会被问第二次（重试落在下一个周期，那时快照是新的）。
   *
   * **扫描失败必须抛出去，绝不吞成空集**（评审冻结前的修正）：一次失败的扫描不是"本机没有
   * 该会话"的证据。宿主对**已经开始**的命名会话不会复用，而是新铸一个 `session-<uuid>`
   * （`.tmp/b40/probe/RESULT.md`），我们的 id 复核随后拒绝 rename，那个空转写就会留在本机、
   * 被导出器当成一条空 chat 行发布出去——这正好是采纳唯一不幂等的那条路。所以这里让
   * `listLocalSessions()` 的失败原样 reject：`chats/adopt.ts` 对 `hasLocalSession` 抛错的既有语义
   * 是"计 failed、不编造码、文件留到下一轮"，与"绝不在没有这项检查时采纳"同一条纪律。
   */
  private localSessionProbe(): (id: string) => Promise<boolean> {
    const injected = this.injectedHasLocalSession
    if (injected !== null) return injected
    let scanned: Promise<Set<string>> | null = null
    const snapshot = (): Promise<Set<string>> => {
      if (scanned === null) {
        // 不 catch：失败是事实，不是"空集"（见上面注释）。
        scanned = listLocalSessions(this.homeDir === undefined ? {} : { homeDir: this.homeDir })
          .then((list) => new Set(list.map((session) => session.sessionId)))
      }
      return scanned
    }
    return async (id: string): Promise<boolean> => (await snapshot()).has(id)
  }

  /**
   * mod-chat-declaration：把声明采纳相位适配成周期端口。
   * 只做装配（工作副本根 + 宿主端口 + 本地会话检查 + 每进程闩 + 唯一时钟）；
   * 读声明、判 id、查已发布、调宿主、复核返回 id/preset 全在 `chats/adopt.ts`，
   * 本文件不复制任何一条规则。相位**零写入**，commit / push 仍由 v2 周期独占。
   */
  private createChatAdoptPhase(): ChatAdoptPhasePort {
    return createChatAdoptPhaseFn({
      workDir: this.repoDir,
      host: this.sessionAdopter,
      hasLocalSession: this.localSessionProbe(),
      now: (): number => this.clock().getTime(),
      latch: this.adoptLatch,
    })
  }

  /**
   * mod-plugin-chat-prompt-delivery：把待发消息投递相位适配成周期端口（阶段 1.45）。
   * 只做装配（工作副本根 + 宿主端口 + 账本 + 本地会话检查 + 每进程闩 + 唯一时钟）；
   * 读消息、判命名空间、判就绪、调宿主、落账全在 `chats/promptDelivery.ts`，本文件不复制任何一条规则。
   * 相位**零仓库写入**，commit / push 仍由 v2 周期独占。
   */
  private createChatPromptPhase(): ChatPromptPhasePort {
    return createChatPromptDeliveryPhase({
      workDir: this.repoDir,
      host: this.promptHost,
      ledger: this.promptLedger,
      // **同一套**本地会话扫描（与采纳相位共用一个探针实现），不另造一种"找本地会话"的办法。
      hasLocalSession: (id: string): Promise<boolean> => this.localSessionProbe()(id),
      now: (): number => this.clock().getTime(),
      latch: this.promptLatch,
      deliveredUnledgered: this.promptDeliveredUnledgered,
      // P1-1：与内存闩记同一句事实，但这一份能活过进程重启（账本恢复后回读证明才删除）。
      pendingGuard: this.promptPendingGuard,
    })
  }

  /**
   * b75 / mod-plugin-config-mirror：PC 非敏感配置镜像阶段。
   * 只做只读提取（profileDir 在构造时解析一次）；写入/提交由周期在唯一 commit 路径完成。
   * 内嵌宿主环境（DSH_OHOS_APP_REPO_DIR 非空）在阶段内部直接 no-op，作为 index 挂载门禁之外的双保险。
   */
  private createConfigMirrorPhase(): ConfigMirrorPhasePort {
    return createConfigMirrorPhaseFn({ profileDir: this.profileDir })
  }

  /**
   * 状态基线：未配置时点名「未配置同步仓库，自动发布暂停」，绝不伪装成已同步。
   * 采纳 / 投递那两行与逐码计数从 `state.json` 的持久记录恢复：进程重启后，上一轮的失败仍然可见，
   * 不必等下一次周期（码只可能来自冻结表，重新映射回去即可；两个 `*CodesOf` 再过一遍白名单）。
   */
  private statusBase(): V2RuntimeStatus {
    let chatAdoptLine = ''
    let chatAdoptCodes: Record<string, number> = {}
    try {
      const record = this.stateStore.readChatAdopt()
      chatAdoptCodes = adoptCodesOf(record?.codes)
      chatAdoptLine = chatAdoptLineOf(isChatAdoptCode(record?.code) ? record.code : '')
    } catch {
      chatAdoptLine = ''
      chatAdoptCodes = {}
    }
    let chatPromptLine = ''
    let chatPromptCodes: Record<string, number> = {}
    try {
      const record = this.stateStore.readChatPrompt()
      chatPromptCodes = promptCodesOf(record?.codes)
      chatPromptLine = chatPromptLineOf(isChatPromptCode(record?.code) ? record.code : '')
    } catch {
      chatPromptLine = ''
      chatPromptCodes = {}
    }
    return {
      ok: false, code: 'E_UNCONFIGURED', message: '尚未配置仓库地址，v2 同步未启动',
      repoDir: this.repoDir, repoRootSource: this.repoRootSource, repoRootLogLine: this.repoRootLogLine,
      outboxFile: this.outbox.filePath, migrated: false, synced: false,
      chatExportLine: CHAT_EXPORT_REPO_MISSING_LINE,
      chatAdoptLine,
      chatAdoptCodes,
      chatPromptLine,
      chatPromptCodes,
    }
  }

  /**
   * state.json 的采纳记录：只在**内容变化**时写一次（不制造每 5 分钟一次的无意义写盘）。
   * `{code, at, codes}` 里的 `at` 是这次观察到码的时刻（注入时钟），不是任何宿主时间；
   * `codes` 已过白名单。写失败只影响事后诊断，绝不改变周期结果（与 lastSyncAt 同口径）。
   *
   * 清除的判据是"这一轮**真的干净**"：`code === ''`、`codes` 为空、**且 `failed === 0`**。
   * 相位可以报 `failed: 1` 却**没有码**（读取瞬时失败 / 本机扫描失败，两者都刻意不落码，见
   * `chats/adopt.ts` 的 F-P2-1 注释）：一次无码失败仍然是一次失败，抹掉上一条已知码会让面板与
   * `state.json` 比周期结果更乐观——句子里说"没事"，而结果里写着 `failed: 1`。
   * `deferred` 不参与判据：系统性短路一定带码，deferred 只出现在那种轮次之后。
   */
  private recordChatAdopt(view: ChatAdoptCycleView): void {
    try {
      const codes = adoptCodesOf(view.codes)
      const code = isChatAdoptCode(view.lastCode) ? view.lastCode : ''
      const previous = this.stateStore.readChatAdopt()
      const sameCodes = JSON.stringify(sortedCodes(previous?.codes)) === JSON.stringify(sortedCodes(codes))
      if (code === '' && Object.keys(codes).length === 0) {
        // 无码失败：保留上一条已知的 typed 原因，绝不写 null。
        if (typeof view.failed === 'number' && view.failed > 0) return
        // 真干净：清掉陈旧记录（没有旧记录时连写都不写）。
        if ((previous?.code ?? '') !== '' || !sameCodes) this.stateStore.writeChatAdopt(null)
        return
      }
      if ((previous?.code ?? '') === code && sameCodes) return
      this.stateStore.writeChatAdopt({ code, at: this.clock().getTime(), codes })
    } catch {
      /* state.json 只是诊断事实：写失败不影响同步结果 */
    }
  }

  /**
   * state.json 的投递记录：只在**内容变化**时写一次（不制造每 5 分钟一次的无意义写盘）。
   * `{code, at, codes}` 里的 `at` 是这次观察到码的时刻（注入时钟），不是任何宿主时间；
   * `codes` 已过白名单。写失败只影响事后诊断，绝不改变周期结果（与 lastSyncAt 同口径）。
   *
   * **先看 `ran`**（P3-4）：只有这一轮真的跑过投递相位（端口注入且 `run()` 正常返回）才有资格
   * 清除上一条已知码。分支不符 / schema 未知 / 导出前损坏等早期失败返回同样带一个空视图，
   * 但它们根本没看过 `chat-prompts/**`——拿它们去清码，面板与 state.json 就会比事实更乐观。
   *
   * 清除的判据是"这一轮**真的干净**"：`code === ''`、`codes` 为空、`unreadable !== 1`、**且这一轮
   * 没有任何未投递的消息**（`seen === 0` 或每条都进了 `delivered` / `alreadyDelivered`）。
   * `delivered` 的含义是"投递成功**且**账本落账成功"（P2-1），所以账本失败的那条会通过
   * `leftovers > 0` 留住上一条已知码，而不是被当成干净投递。无码却有残留（deferred / latched /
   * stopped / failed）时同样**保留**上一条已知码——抹掉它会让面板与 state.json 比周期结果更乐观。
   */
  private recordChatPrompt(view: ChatPromptCycleView): void {
    try {
      // P3-4：相位没跑（早期失败返回 / 端口没注入）⇒ 这一轮对 chatPrompt 没有任何结论，不写不抹。
      if (view.ran !== true) return
      const codes = promptCodesOf(view.codes)
      const code = isChatPromptCode(view.lastCode) ? view.lastCode : ''
      const previous = this.stateStore.readChatPrompt()
      const sameCodes = JSON.stringify(sortedPromptCodes(previous?.codes)) === JSON.stringify(sortedPromptCodes(codes))
      if (code === '' && Object.keys(codes).length === 0) {
        // P2-2：队列读不出来绝不算干净——那正是"卡住却把上一条诊断抹掉"的那条路。
        if (view.unreadable === 1) return
        const seen = typeof view.seen === 'number' ? view.seen : 0
        const clean = typeof view.delivered === 'number' && typeof view.alreadyDelivered === 'number'
          ? view.delivered + view.alreadyDelivered
          : 0
        const failed = typeof view.failed === 'number' ? view.failed : 0
        const leftovers = seen - clean - failed
        // 无码却还有残留（deferred / latched / stopped / 账本失败）：保留上一条已知原因。
        if (failed > 0 || leftovers > 0) return
        // 真干净：清掉陈旧记录（没有旧记录时连写都不写）。
        if ((previous?.code ?? '') !== '' || !sameCodes) this.stateStore.writeChatPrompt(null)
        return
      }
      if ((previous?.code ?? '') === code && sameCodes) return
      this.stateStore.writeChatPrompt({ code, at: this.clock().getTime(), codes })
    } catch {
      /* state.json 只是诊断事实：写失败不影响同步结果 */
    }
  }

  /**
   * 唯一周期 + 唯一落戳点：start() / pull() / syncNow() 三个调用点都经这里。
   * 写入判据 `stampIfSynced`：每个成功周期恰好盖一次；失败路径零写入、结果原样上报。
   * 周期的 `now` 取 `this.clock()`，所以落的是同步发生的瞬间（不是插件激活那一刻）。
   */
  private async runCycle(days: string[], git: GitRepoV2Port): Promise<CycleResult> {
    const options: CycleOptions = {
      days, git, fs: new NodeTimelineFs(this.repoDir), outbox: this.outbox, now: this.clock(),
      // 采纳排在导出之前：本周期新建的会话能被同一周期的导出接住；提交仍是最后唯一一次。
      chatAdopt: this.createChatAdoptPhase(),
      // 投递排在采纳之后、导出之前（阶段 1.45）：刚采纳出来的会话能在同一轮收到消息。
      chatPrompt: this.createChatPromptPhase(),
      chatExport: this.createChatExportPhase(),
      // 镜像阶段只读 profile 三个非敏感字段；写入/提交由周期唯一 commit 路径完成。
      configMirror: this.createConfigMirrorPhase(),
    }
    const cycle = await withCycleLock(async () => this.cycleRunner !== undefined
      ? await this.cycleRunner(options)
      : await runV2Cycle(options))
    try {
      if (stampIfSynced(cycle, this.markSynced)) this.stampCount += 1
    } catch {
      /* P2-5：落戳失败只影响 UI 展示，绝不改变周期结果 / 让宿主保存失败 */
    }
    // 采纳结论落 state.json（`{code, at, codes}`）：失败在重启后仍然可诊断，面板那一行也从它恢复。
    if (cycle !== null && typeof cycle === 'object' && cycle.chatAdopt !== undefined) {
      this.recordChatAdopt(cycle.chatAdopt)
    }
    // 投递结论同理（同一份 state.json、同一套冻结码纪律）。
    if (cycle !== null && typeof cycle === 'object' && cycle.chatPrompt !== undefined) {
      this.recordChatPrompt(cycle.chatPrompt)
    }
    return cycle
  }

  /** 本运行时已落戳次数；三个调用点都只经 runCycle / pull 的落戳点，每个周期最多 +1。 */
  get syncedStampCount(): number {
    return this.stampCount
  }

  /**
   * 首跑迁移 + 工作根准备（start() 与 pull() 共用的唯一实现）。
   * 成功返回 null；typed 中止返回与 start() 今天逐字相同的失败状态（零写入、原样可见）。
   */
  private async prepareRepo(config: ReturnType<SettingsStore['readSettings']>): Promise<V2RuntimeStatus | null> {
    const base = this.statusBase()
    const paths = statePaths(this.homeDir)
    const legacy = legacyWorkDir(paths.workRoot, config.repoUrl)
    const marker = path.join(paths.root, 'v2-migration.json')
    try {
      // 迁移无二义：仅 legacy 在、新 repos 根不在时搬运；其余情况零触碰。
      await migrateIfNeeded({
        legacyDir: legacy,
        newRoot: path.dirname(this.repoDir),
        targetDir: this.repoDir,
        markerPath: marker,
        io: new NodeMigrationIo(),
      })
      // 新根不存在时创建并验证可写（迁移已搬入时为幂等 no-op）。
      ensureRepoRoot(path.dirname(this.repoDir))
      return null
    } catch (error) {
      const code = error instanceof SyncError ? error.code : 'E_IO'
      return {
        ...base, ok: false, code,
        message: error instanceof Error ? error.message : String(error), migrated: false,
        chatExportLine: '',
      } // E_LEGACY_UNPUSHED / E_REPO_ROOT_UNAVAILABLE 原样可见，零写入
    }
  }

  /** 真实 git 端口的唯一构造点：复用 engine/git.ts 的 GitRepo（URL 校验 / 凭据卫生 / fetch）。 */
  private buildGit(config: ReturnType<SettingsStore['readSettings']>): GitRepoV2Port {
    return new GitRepoV2Port({
      dir: this.repoDir,
      repoUrl: config.repoUrl,
      branch: 'main',
      authMode: config.authMode,
      token: this.settings.readToken(),
      platform: config.platform,
      username: config.username,
      allowLocalRepo: this.allowLocalRepo,
    })
  }

  /** 首跑迁移 + 有待同步意图时跑一次周期；任何 typed 中止都原样上报，绝不吞。 */
  async start(): Promise<V2RuntimeStatus> {
    const config = this.settings.readSettings()
    const base = this.statusBase()
    if (config.repoUrl.trim() === '') {
      this.lastStatus = base
      return base
    }
    // 单飞：激活首跑期间后台 tick 只回报现状，绝不并行跑第二个周期。
    this.busy = true
    try {
      const prepared = await this.prepareRepo(config)
      if (prepared !== null) {
        this.lastStatus = prepared
        return prepared
      }
      const git = this.buildGit(config)
      try {
        const entries = await this.outbox.load()
        const days = [...new Set(entries.map((entry) => entry.date))].sort()
        if (days.length === 0) {
          const status: V2RuntimeStatus = {
            ...base, ok: true, code: 'ok', message: '迁移门禁通过，暂无待同步意图', migrated: true, synced: true,
            chatExportLine: '',
          }
          this.lastStatus = status
          return status
        }
        const cycle = await this.runCycle(days, git)
        const status: V2RuntimeStatus = {
          ...base, ok: cycle.ok, code: cycle.code, message: cycle.message,
          migrated: true, synced: cycle.ok, cycle,
          chatExportLine: chatExportLineFromCycle(cycle),
          chatAdoptLine: chatAdoptLineFromCycle(cycle),
          chatAdoptCodes: chatAdoptCodesFromCycle(cycle),
          chatPromptLine: chatPromptLineFromCycle(cycle),
          chatPromptCodes: chatPromptCodesFromCycle(cycle),
        }
        this.lastStatus = status
        return status
      } finally {
        // https+token 时 GitRepo 会留下 askpass 临时目录；一轮一释放，绝不留到下一次。
        await git.dispose()
      }
    } finally {
      this.busy = false
    }
  }

  /**
   * 后台拉取（后台定时器的唯一入口）：**空 outbox 也照跑周期**。
   *
   * 为什么不能用 start()：start() 在 outbox 为空时提前返回，而"远端（平板）先提交了新记录、
   * 本机没有任何待同步意图"正是纯拉取场景——那种情况下 start() 的提前返回会让桌面端永远
   * 看不到别人的提交。这里始终把（可能为空的）days 交给周期：fetch / 至多一次快进 / 读远端
   * 日文件都在周期内部完成。
   *
   * 落戳：写入判据已在 runCycle 里落过一戳时不再重复；`attempts === 0` 的纯拉取周期由
   * `stampIfConverged`（周期跑完且与远端一致）补一戳。两个判据互斥使用 ⇒ 每个周期最多一戳，
   * 既不重新解释 b24 的写入保证，也让"上次同步"在只拉取时同样前进。
   *
   * 绝不 reject：typed 失败原样上报，未知异常折叠成固定文案的 E_INTERNAL（不含路径 / token）；
   * git 端口无论成败都在 finally 释放，否则 5 分钟一个 tick 会泄漏一个 askpass 临时目录。
   */
  async pull(): Promise<V2RuntimeStatus> {
    // 单飞：上一轮（或激活首跑）还没结束就只回报现状，不叠加第二个周期。
    if (this.busy) return this.lastStatus ?? this.statusBase()
    this.busy = true
    let git: GitRepoV2Port | null = null
    try {
      const config = this.settings.readSettings()
      if (config.repoUrl.trim() === '') {
        const base = this.statusBase()
        this.lastStatus = base
        return base
      }
      const prepared = await this.prepareRepo(config)
      if (prepared !== null) {
        this.lastStatus = prepared
        return prepared
      }
      git = this.buildGit(config)
      const entries = await this.outbox.load()
      const days = [...new Set(entries.map((entry) => entry.date))].sort()
      const cycle = await this.runCycle(days, git)
      if (!shouldMarkSynced(cycle) && stampIfConverged(cycle, this.markSynced)) this.stampCount += 1
      const status: V2RuntimeStatus = {
        ...this.statusBase(), ok: cycle.ok, code: cycle.code, message: cycle.message,
        migrated: true, synced: cycle.ok, cycle, chatExportLine: chatExportLineFromCycle(cycle),
        chatAdoptLine: chatAdoptLineFromCycle(cycle),
        chatAdoptCodes: chatAdoptCodesFromCycle(cycle),
        chatPromptLine: chatPromptLineFromCycle(cycle),
        chatPromptCodes: chatPromptCodesFromCycle(cycle),
      }
      this.lastStatus = status
      return status
    } catch (error) {
      // P2-1（b33 评审）：这里已经证明仓库**是**配置过的（上面的未配置分支已早退），所以
      // `statusBase()` 的 `未配置同步仓库，自动发布暂停` 不能漏到面板上——那是一条假声明。
      const status: V2RuntimeStatus = error instanceof SyncError
        ? {
          ...this.statusBase(), ok: false, code: error.code, message: error.message,
          migrated: true, synced: false, chatExportLine: '',
        }
        : {
          ...this.statusBase(), ok: false, code: 'E_INTERNAL',
          message: '后台同步周期内部错误，本轮未做任何同步判定',
          migrated: true, synced: false, chatExportLine: '',
        }
      this.lastStatus = status
      return status
    } finally {
      this.busy = false
      if (git !== null) {
        try {
          await git.dispose()
        } catch {
          /* 临时目录清理失败不影响本次拉取结论（与 engine/git.ts dispose 同口径） */
        }
      }
    }
  }

  /**
   * 启动后台拉取定时器：幂等（已经在跑就什么都不做）。
   * `unref()` 让定时器绝不独自吊住宿主 / 测试进程；句柄由插件既有的 dispose effect
   * （`src/index.ts` 的 `v2Runtime?.dispose()`）在卸载时释放，不新增 ctx.effect。
   */
  startPeriodic(intervalMs: number = this.intervalMs ?? SYNC_INTERVAL_MS): void {
    if (this.timer !== null) return
    // 0 / 负数 / NaN 会退化成忙循环（把宿主 CPU 打满）：一律退回唯一节拍常量。
    const ms = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : SYNC_INTERVAL_MS
    this.timer = setInterval(() => {
      void this.pull().catch(() => undefined)
    }, ms)
    this.timer.unref?.()
  }

  /** 释放定时器（幂等）：只清自己的句柄，不碰 git 端口、不改 state.json。 */
  dispose(): void {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
  }

  /** 后台拉取定时器是否在跑（只读事实，供测试 / 运维断言）。 */
  get periodicActive(): boolean {
    return this.timer !== null
  }

  /** 供运维 / 后续 RPC 显式触发周期（本模块不注册新工具，接线留给下一模块）。 */
  async syncNow(days: string[]): Promise<CycleResult> {
    const config = this.settings.readSettings()
    if (config.repoUrl.trim() === '') throw new SyncError('E_UNCONFIGURED', '尚未配置仓库地址')
    this.busy = true
    try {
      const git = this.buildGit(config)
      try {
        const cycle = await this.runCycle(days, git)
        this.lastStatus = {
          ...this.statusBase(), ok: cycle.ok, code: cycle.code, message: cycle.message,
          synced: cycle.ok, cycle, chatExportLine: chatExportLineFromCycle(cycle),
          chatAdoptLine: chatAdoptLineFromCycle(cycle),
          chatAdoptCodes: chatAdoptCodesFromCycle(cycle),
          chatPromptLine: chatPromptLineFromCycle(cycle),
          chatPromptCodes: chatPromptCodesFromCycle(cycle),
        }
        return cycle
      } finally {
        await git.dispose()
      }
    } finally {
      this.busy = false
    }
  }

  get status(): V2RuntimeStatus | null {
    return this.lastStatus
  }
}

/**
 * 从 `apply()` 调用的挂载函数：fire-and-forget，失败只写 lastStatus，
 * 绝不让 v2 半侧影响配置同步 RPC 与日程工具（v2 工具）的启动。
 * 两条分支都会在首跑之后启动后台拉取定时器（详见 `startPeriodic()`）。
 */
export function mountV2Sync(
  ctx: EffectContext,
  options: V2RuntimeOptions = {},
  registerEffect = true,
): V2SyncRuntime {
  // 宿主 logger 可选：工作根那一行只交给它，绝不直接写 stdout（凭据卫生守卫）。
  const runtime = new V2SyncRuntime({
    ...options,
    logger: options.logger ?? ctx.logger,
  })
  // mod-plugin-activation-stamp：先把「本进程加载了哪个构建」落盘，再启动周期。
  // 顺序是关键：即使 `start()` 卡住或抛错，身份文件也已经存在——它证明的是**激活**，
  // 不是同步成功。best-effort，从不 throw（见 sync/hostLoad.ts 的契约）。
  writeHostLoadStamp({ root: statePaths(options.homeDir).root, syncIntervalMs: SYNC_INTERVAL_MS })
  if (registerEffect) {
    ctx.effect(() => {
      void runtime.start().catch(() => undefined)
      runtime.startPeriodic()
      // 这条 effect 自己拿着定时器句柄，卸载时就地释放（生产走下面那条分支）。
      return () => runtime.dispose()
    }, 'dsh-dots: v2 sync migration gate')
  } else {
    // 运行时**确实**持有一个可卸载句柄：后台拉取定时器。它不是漏的——插件的 dispose
    // effect（`src/index.ts` 里 `v2Runtime?.dispose()`）负责释放它，所以这里仍然不新增
    // ctx.effect，既有 effect 数量契约（测试钉死 5/9）保持不变；startup 失败只写 lastStatus。
    void runtime.start().catch(() => undefined)
    runtime.startPeriodic()
  }
  return runtime
}
