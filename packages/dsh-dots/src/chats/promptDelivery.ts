/**
 * 待发消息的**投递相位**（b50 / mod-plugin-chat-prompt-delivery）：把共享仓库里的 `chat-prompts/**`
 * 逐个送进电脑上真实存在的 DSH 会话。
 *
 * 位置（`sync/cycle.ts` 阶段 **1.45**）：采纳相位（1.4）之后、导出相位（1.5）之前、周期唯一一次
 * commit/push 之前。顺序是刻意的：同一周期刚被采纳出来的会话可以在同一轮收到消息，而提交仍然
 * 只有最后那一次——本相位**零仓库写入**（不删 prompt 文件、不碰 `chats/**`），它只在结果里报出
 * 「已投递且已落账」的集合（`ledgeredPrompts`）；回执文件（`chat-acks/**`，b64）由周期在导出阶段的
 * 同一次提交里据此写出，本相位自己一个字节都不落盘。prompt 文件的生死只由平板决定（`docs/CHAT-SEND-PATH.md` §3）。
 *
 * 幂等三层（缺一不可，§4）：
 *  1. **账本**（record-on-success，复用 `remote/promptLedger.ts` 同一份格式与同一个文件）：投递**前**
 *     不写账本，所以"投递失败"不会污染账本、可以安全重试；投递成功后才落账。账本里已经有这条
 *     `(sessionId, promptId)` ⇒ 直接跳过（`alreadyDelivered`），**永不重复投递**。
 *     账本读不出来（损坏 / 不可读）⇒ **本轮一条都不投**：读不出账本就无法证明幂等，宁可等下一轮。
 *     **账本写失败**（已投递、未落账）⇒ 把这条事实写进仓库外的兄弟文件
 *     `<dots 根>/prompt-ledger-pending.json`（`chats/promptPendingGuard.ts`）：进程重启后它仍然
 *     让这一条算 `alreadyDelivered`、永不重投（P1-1）；账本恢复后由下一轮先补写、**回读证明**
 *     才删除该条事实。内存 Set（`deliveredUnledgered`）只是同一事实的进程内副本。
 *  2. **每组停在前一条失败处**：组内顺序 = 用户输入顺序（`(createdAt, id)` 升序）；一条卡住时后面的
 *     不越队（`stopped`），否则转录顺序会与用户实际顺序分叉。**其它组不受影响**。
 *  3. **宿主 `requestId`**：把 `promptId` 原样传进去，作为额外一层；不把它当唯一保证
 *     （宿主重复 requestId 的真实行为 `unverified`，见 `remote/sessionPrompt.ts:29-31` 的同一条推理）。
 *
 * 会话就绪判定（§3 边界 1/2）：
 *  - 本机已有该 id 的会话 ⇒ 投递；
 *  - 没有本机会话，但仓库里有 `chat-declarations/<id>.json` ⇒ `E_PROMPT_SESSION_NOT_READY`
 *    （声明刚写、电脑还没采纳）：**不投递、不失败终结**，记 `deferred`，下一轮再看；
 *  - 两者都没有 ⇒ `E_PROMPT_SESSION_UNKNOWN`（不可能存在）：记一次码 + 按 id 内存闩，
 *    本进程后续轮次不再尝试、也不再报码（重启即清）；
 *  - 声明文件的 `stat` 抛错（EACCES / EIO，不是 ENOENT）⇒ 同样 `E_PROMPT_SESSION_NOT_READY` +
 *    deferred，但**绝不入闩**："读不到"不是"不可能存在"（P3-2）。本机会话扫描抛错则是"这次没扫出来"，
 *    只 deferred、不编造码（与 `chats/adopt.ts` 同一条）。
 *
 * 时钟（P3-3）：账本 `atMs` 用注入时钟；它不是有限正数时回退 `Date.now()`，两者都不可用时
 * **一条账本记录都不写**（`promptLedger.ts:109` 要求正整数，一条坏记录会让整个信封不可读），
 * 改报 `E_PROMPT_LEDGER_FAILED` 并保留内存闩。仓库外的事实文件**不依赖时钟**：拿不到时刻就记
 * `atMs: 0`（"时刻不知道"），事实本身仍然有效（R2）；补写账本时才要求正数。
 *
 * 队列（P2-2 / R1）：整棵 `chat-prompts/**` 读不出来（readdir 失败）⇒ `unreadable: 1` +
 * `E_PROMPT_QUEUE_UNREADABLE`，**不计入** `failed`（不知道有多少条）；
 * **单个待发消息**读不出来（readFile 失败，非 ENOENT）⇒ 计 `failed`（我们知道恰好这一条失败了）、
 * 同一个码，并且**停在那一组**：组里排在它后面的消息计 `stopped`、绝不被投递（顺序不变量）。
 * 两种情况都绝不因此被当成干净轮次而去清上一条码。
 *
 * 宿主调用形状与 `src/remote/sessionPrompt.ts:156-188` **逐字同形**：固定 `mode:'queue'`（绝不 steer、
 * 绝不打断正在跑的回合）、每条一个新 `AbortController`、无定时器、只读 `error.code` 分类。
 *
 * `run()` **永不抛**：目录 / 文件读失败、坏内容、宿主抛错、账本失败都只变成计数与冻结码，
 * 绝不让一次投递替代掉时间线同步。
 */
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { PromptLedgerStore, PromptLedgerView } from '../remote/promptLedger.js'
import { CHAT_DECLARATIONS_DIR } from './declarations.js'
import type { PromptAckCandidate } from './promptAcks.js'
import type { PromptPendingEntry, PromptPendingGuardStore } from './promptPendingGuard.js'
import {
  CHAT_PROMPTS_DIR,
  CHAT_PROMPT_CODE,
  byteOrder,
  groupPrompts,
  isPromptFileName,
  isPromptId,
  isPromptSessionId,
  ledgerHasPrompt,
  parsePromptFile,
  type ChatPrompt,
} from './prompts.js'

/* -------------------------------------------------------------------------- */
/* 端口与结果                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * 宿主 `sessionController` 的**窄形状**：只要求 `prompt`，且它可选（老宿主 / 服务未挂载时缺席）。
 *
 * 与 `remote/sessionPrompt.ts::SessionControllerLike.prompt` 同一个调用形状；`accepted` 之外什么都不读。
 */
export interface ChatPromptControllerLike {
  prompt?(
    request: {
      requestId: string
      sessionId: string
      mode: 'queue'
      content: readonly { type: 'text'; text: string }[]
    },
    signal: AbortSignal,
  ): Promise<unknown>
}

/** 适配后的投递端口：缺席 / 抛错由相位收敛成冻结码。 */
export interface ChatPromptController {
  prompt(
    request: {
      requestId: string
      sessionId: string
      mode: 'queue'
      content: readonly { type: 'text'; text: string }[]
    },
    signal: AbortSignal,
  ): Promise<unknown>
}

export interface ChatPromptPorts {
  /** 仓库工作副本根（待发消息在 `<workDir>/chat-prompts`，声明在 `<workDir>/chat-declarations`）。 */
  workDir: string
  /** 宿主投递端口；null = 宿主没挂这个服务（每条尝试都收敛成 `E_PROMPT_DELIVERY_FAILED`）。 */
  host: ChatPromptController | null
  /**
   * 投递账本：**必须**是 `remote/promptLedger.ts` 的同一份 store（同一个文件、同一种格式）。
   * 投递成功后才 `record()`；读不出来时本轮一条都不投。
   */
  ledger: PromptLedgerStore
  /**
   * 本机是否已有该 id 的会话。**必须**复用导出 / 采纳相位那套 sessions 根目录扫描
   * （`bootstrap.ts::localSessionProbe()`），不要另造一种"找本地会话"的办法。
   * 抛错 ⇒ 这一组记 deferred（"这次没扫出来"不是"会话不存在"的证据）。
   */
  hasLocalSession: (id: string) => Promise<boolean>
  /** 注入时钟：只用于账本 `atMs` 与结果 `lastAt`，不参与任何投递判定。 */
  now: () => number
  /**
   * 按 id 的失败闩（key = sessionId，只记 `E_PROMPT_SESSION_UNKNOWN`）：
   * 生产由运行时**每个进程**持有一个 Map 传进来；不注入 = 不启用闩。
   * 只存内存、绝不落盘：重启即清。
   */
  latch?: Map<string, string>
  /**
   * 「已投递、但账本没写成」的**仓库外**事实文件（`chats/promptPendingGuard.ts`）。
   *
   * 这是 P1-1 的修法：账本写失败时文件里没有这条 `(sessionId, promptId)`，若下一轮只看账本就
   * **会再投一遍**——那正是设计 §4 说「不要盲目重发」的那条路。进程内 Set 只能撑到重启边界；
   * 这个 store 把同一句事实放到 `<dots 根>/prompt-ledger-pending.json`，于是重启之后
   * 它仍然算 `alreadyDelivered`、仍然报 `E_PROMPT_LEDGER_FAILED`，账本恢复后**回读证明**才删除。
   * 记录里的 `atMs: 0` 表示"投递时刻不知道"（坏时钟），**事实照样有效**：绝不因为时钟坏了就
   * 丢掉"这一条已经进过会话"的记忆。不注入 = 只用内存闩（测试 / 老装配；生产在 `bootstrap.ts` 里注入）。
   */
  pendingGuard?: PromptPendingGuardStore
  /**
   * 「已投递、但账本没写成」的**内存**闩（key = `${sessionId}\u0000${promptId}`）。
   *
   * 与 `pendingGuard` 记的是同一句事实：文件写不进去（磁盘满 / 权限）时这是本进程内最后一道
   * 防线——本进程后续轮次不再投、也不再报码（`ledgerFailed` 计数照实上涨）。
   *
   * **「最多一次」的真实边界只有两处（已登记边界，逐字）**：
   *  (a) **这个事实文件不可写**（磁盘满 / 权限 ⇒ `save()` 返回 `false`），或**根本没有注入**
   *      `pendingGuard` store；
   *  (b) 进程在宿主**接受投递之后、这个事实文件写入之前**崩溃。
   * **账本单独写失败不在此列**：只要事实文件可写，那句"已经进过会话"就已经落盘
   * （`promptPendingGuard.ts` 的临时文件 → 回读 → rename → 再回读），重启之后照样算
   * `alreadyDelivered`、**0 次重投**——PDL-41 / PDL-53 逐字钉住这一点（坏账本 + 可写事实文件 ⇒
   * 重启后 `calls=[]`）。上面 (b) 是接受了的代价，本相位**不**声称已把它工程化消除。
   *
   * 走到 (a) 时也不是静默路径：本轮已报 `E_PROMPT_LEDGER_FAILED`，而且那一组当场停住
   * （fail-closed），重启之后只能由人先刷新会话再决定。账本只在投递成功之后记录
   * （record-on-success）；事实文件里的条目由下一轮补写，**只有重新 `load()` 证明账本里已经有了**
   * 才从清单里删掉，账本里已有的 `(sessionId, promptId)` **永不重投**。
   */
  deliveredUnledgered?: Set<string>
  /**
   * 可选注入（**只给测试**）：读一条待发消息的正文，默认是 `node:fs/promises` 的 `readFile`。
   * 存在的唯一理由：让"单个文件读取失败"（与"内容坏"两条不同的路）能被钉住：它计 `failed`、
   * 报 `E_PROMPT_QUEUE_UNREADABLE`，并让**那一组**停在它这里（后面的消息不越过它）。
   */
  readText?: (sessionId: string, name: string) => Promise<string>
  /**
   * 可选注入（**只给测试**）：目录枚举，默认 `node:fs/promises` 的 `readdir`。
   * 存在的唯一理由：让"队列读不出来"（readdir 抛 EACCES / EIO / ENOTDIR）这条路能被钉住。
   */
  readDir?: (dir: string) => Promise<readonly PromptDirEntry[]>
  /**
   * 可选注入（**只给测试**）：单文件 `stat`（用于声明文件的就绪探测），默认 `node:fs/promises` 的 `stat`。
   * 存在的唯一理由：让"探测本身失败"与"文件确实不存在"分得开（P3-2）。
   */
  statPath?: (filePath: string) => Promise<{ isFile(): boolean }>
}

/** 目录项的最小形状（`Dirent` 结构上满足它；只读用途，不碰 inode 细节）。 */
export interface PromptDirEntry {
  name: string
  isDirectory(): boolean
  isFile(): boolean
}

/**
 * 一轮的结果：计数 + 逐码计数 + 一个最后码，绝不含会话 id / 正文 / 路径原文。
 *
 * 每个**文件名合法**的待发消息恰好落进**一个**桶，因此这条不变量永远成立（测试钉住）：
 *   `seen = delivered + ledgerFailed + alreadyDelivered + failed + deferred + stopped + latched`
 * 其中 `retry = stopped + deferred + latched` 是"本轮没被尝试、下一轮自然重试"的条数。
 * 两个桶**互斥**：`delivered` 只数"投递成功**且**账本落账成功"的，账本失败的只进
 * `ledgerFailed`（P2-1：曾经两个桶同时 +1，令上式在账本失败时多算一条）。
 * `unreadable` 在式子**之外**：队列读不出来时我们不知道里面有多少条，编进 `failed` 就是假数字。
 */
export interface ChatPromptOutcome {
  /** 本轮看到的**文件名合法**的待发消息数（坏文件名 / 临时残片按设计忽略，不计入）。 */
  seen: number
  /** 投递成功**且**账本落账成功的条数（"delivered" 只指这个，见 P2-1）。 */
  delivered: number
  /** 投递成功但账本写失败的条数（**不**把已投递说成未投递，也不自动重发；不计入 `delivered`）。 */
  ledgerFailed: number
  /** 账本里已有、因此本轮不投递的条数（"同一个文件永不投两遍"的实现位置）。 */
  alreadyDelivered: number
  /** 尝试过但失败的条数（解析失败 / 非 `tab-` 拒收 / 就绪判定为不存在 / 宿主失败）。 */
  failed: number
  /** 目标会话尚未就绪、本轮不投递也不失败终结的条数（下一轮再看）。 */
  deferred: number
  /** 因为同组前一条失败而**没有被尝试**的条数（顺序纪律的代价，下一轮重试）。 */
  stopped: number
  /** 因为按 id 闩（`E_PROMPT_SESSION_UNKNOWN`）本轮没有尝试、也没有再报码的条数。 */
  latched: number
  /** 下一轮会自然重试的条数 = `stopped + deferred + latched`（派生值，只读上报）。 */
  retry: number
  /** 队列读不出来（readdir / stat 失败）：`0 | 1`，**在 `seen` 不变量之外**（P2-2）。 */
  unreadable: number
  /** 码 → 条数（只含冻结码；两组因为两个原因失败时仍然分得清）。 */
  codes: Record<string, number>
  /** 本轮最后一条非空码；全干净时为空串。 */
  lastCode: string
  /** `lastCode` 被记下的时刻（注入时钟）；没有码时为 0。 */
  lastAt: number
  /**
   * 本轮**已投递且已落账**的集合（回执候选，b64 / R-PC）：本轮新投递落账的、⑤里刚补写进账本的、
   * 以及账本里已有（`alreadyDelivered` 且来自账本视图）的条目，时刻一律取账本 `atMs`。
   * 这不是计数桶、不参与 `seen` 不变量：被拒 / 失败 / deferred / stopped / latched 与
   * 「已投递但账本没写成」（`ledgerFailed` / 仓库外事实文件里登记着的）**永远不在其中**——
   * 回执的门槛是「送达 + 落账」两个事实同时成立，缺一即零回执（`chats/promptAcks.ts`）。
   * 周期据此在导出提交里补写缺席的回执：上一轮已落账、这一轮回执文件仍缺席的条目靠
   * `alreadyDelivered` 这条路重新出现，所以「投递后崩溃在导出前」不会让回执永久缺席。
   */
  ledgeredPrompts: PromptAckCandidate[]
}

function emptyOutcome(): ChatPromptOutcome {
  return {
    seen: 0, delivered: 0, ledgerFailed: 0, alreadyDelivered: 0, failed: 0,
    deferred: 0, stopped: 0, latched: 0, retry: 0, unreadable: 0,
    codes: {}, lastCode: '', lastAt: 0,
    ledgeredPrompts: [],
  }
}

/* -------------------------------------------------------------------------- */
/* 宿主错误 → 冻结码：只读 `error.code` 这一个字段                               */
/* -------------------------------------------------------------------------- */

/**
 * 纯分类器：只读 `error.code`（先 `typeof === 'string'`，再白名单**全等**），
 * 绝不读 `message` / `stack` / 任何其它字段——原始错误文本因此没有任何上屏通道。
 *
 * 同时接受两类输入：宿主原始码（`session/agent-busy` / `session/not-found`）与本模块自己的冻结码
 * （适配器可能已经翻译过一次）。白名单外的码、没有 `code`、抛出物不是对象，一律
 * `E_PROMPT_DELIVERY_FAILED`。
 */
export function promptCodeOfHostError(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code
  if (typeof code !== 'string') return CHAT_PROMPT_CODE.DELIVERY_FAILED
  if (code === 'session/agent-busy') return CHAT_PROMPT_CODE.AGENT_BUSY
  if (code === 'session/not-found') return CHAT_PROMPT_CODE.SESSION_UNKNOWN
  switch (code) {
    case CHAT_PROMPT_CODE.INVALID:
    case CHAT_PROMPT_CODE.SESSION_NOT_READY:
    case CHAT_PROMPT_CODE.SESSION_UNKNOWN:
    case CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED:
    case CHAT_PROMPT_CODE.AGENT_BUSY:
    case CHAT_PROMPT_CODE.DELIVERY_FAILED:
      return code
    default:
      return CHAT_PROMPT_CODE.DELIVERY_FAILED
  }
}

/** 带 typed 码的错误：相位只读 `code`，码用于测试与面板定位（绝不带宿主原文）。 */
function promptError(code: string, message: string): Error {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

/** 我们自己的正文指纹（不是 DSH 的 seq / sha / messageId）；账本里的 `payloadSha256` 用它。 */
function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/* -------------------------------------------------------------------------- */
/* 相位                                                                         */
/* -------------------------------------------------------------------------- */

/** 单个会话组的就绪判定结论（"读不到"与"不存在"必须是两件事，P3-2）。 */
type Readiness = 'ready' | 'not-ready' | 'unknown' | 'scan-error' | 'declaration-error'

/** 一条消息的投递结论。 */
type DeliveryVerdict = { ok: true; payloadSha256: string } | { ok: false; code: string }

/** 路径确实不存在 / 父级不是目录：这两类错误才是"没有这个东西"的证据。 */
function isMissingPathError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * 顶层 `chat-prompts` 的"不存在"是正常空态（还没 clone / 平板还没发过）；**只有 ENOENT 算**。
 * `ENOTDIR`（一个文件占住了目录位置）是损坏，不是空态——它必须报码（P2-2）。
 */
function isMissingQueueRoot(error: unknown): boolean {
  return (error as { code?: unknown } | null | undefined)?.code === 'ENOENT'
}

/**
 * 相位工厂。`run()` 契约：**永不抛**、计数精确、零仓库写入、确定性顺序
 * （组按 sessionId 字节升序，组内按 `(createdAt, id)` 升序）。
 */
export function createChatPromptDeliveryPhase(ports: ChatPromptPorts): { run(): Promise<ChatPromptOutcome> } {
  const root = path.join(ports.workDir, CHAT_PROMPTS_DIR)
  const declarations = path.join(ports.workDir, CHAT_DECLARATIONS_DIR)

  /**
   * 时间戳唯一来源（P3-3）：注入时钟 → `Date.now()`，**只接受有限正数**；两者都不可用时返回 0。
   *
   * 0 是"没有可用时间"的哨兵：**绝不**把 0 写进账本（`promptLedger.ts` 的 `atMs` 门槛是正整数，
   * 一条坏记录会让整本账在下次 `load()` 里不可读），也绝不写进仓库外的事实文件（schema 同一条门槛）。
   */
  function at(): number {
    const usable = (value: unknown): number => (
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
    )
    try {
      const injected = usable(ports.now())
      if (injected > 0) return injected
    } catch {
      /* 注入时钟抛错：继续走系统时钟 */
    }
    try {
      return usable(Date.now())
    } catch {
      return 0
    }
  }

  function bump(outcome: ChatPromptOutcome, code: string): void {
    outcome.lastCode = code
    outcome.lastAt = at()
    outcome.codes[code] = (outcome.codes[code] ?? 0) + 1
  }

  /**
   * 同一原因命中 N 条消息时逐条计数：`codes` 的口径是"码 → **条数**"（不是"码 → 组数"），
   * 与 `failed / deferred` 的条数口径必须一致，否则面板上的数字与周期结果对不上。
   */
  function bumpMany(outcome: ChatPromptOutcome, code: string, count: number): void {
    for (let index = 0; index < count; index += 1) bump(outcome, code)
  }

  /** 目录枚举（只读）：注入给测试时也走同一条路径。 */
  async function listDir(dir: string): Promise<readonly PromptDirEntry[]> {
    if (ports.readDir !== undefined) return await ports.readDir(dir)
    return await readdir(dir, { withFileTypes: true })
  }

  /** 单文件 stat（只读）：注入给测试时也走同一条路径。 */
  async function statPath(filePath: string): Promise<{ isFile(): boolean }> {
    if (ports.statPath !== undefined) return await ports.statPath(filePath)
    return await stat(filePath)
  }

  /**
   * 就绪判定（每组一次）：
   *  - 本机有该会话 ⇒ ready（`prompt` 才有意义）；
   *  - 没有本机会话 + 有声明 ⇒ not-ready（声明刚写、1.4 相位还没采纳）；
   *  - 没有本机会话 + 没有声明 ⇒ unknown（不可能存在）；
   *  - 本机会话扫描抛错 ⇒ scan-error（"这次没扫出来"不是"不存在"的证据，只 deferred、不落码）；
   *  - 声明文件 `stat` 抛错（不是 ENOENT / ENOTDIR）⇒ declaration-error：**读不到不等于不存在**，
   *    记 `E_PROMPT_SESSION_NOT_READY` + deferred 并重试，**绝不入闩**（P3-2）。
   */
  async function readinessOf(sessionId: string): Promise<Readiness> {
    let exists = false
    try {
      exists = await ports.hasLocalSession(sessionId)
    } catch {
      return 'scan-error'
    }
    if (exists) return 'ready'
    try {
      const info = await statPath(path.join(declarations, `${sessionId}.json`))
      if (info.isFile()) return 'not-ready'
    } catch (error) {
      if (!isMissingPathError(error)) return 'declaration-error'
    }
    return 'unknown'
  }

  /**
   * 单条投递：固定 `mode:'queue'`，每条一个新 `AbortController`，无定时器。
   * 任何非 `{accepted:true}` 的返回、任何抛错都收敛成冻结码，绝不冒原始异常或假成功。
   */
  async function deliverOne(prompt: ChatPrompt): Promise<DeliveryVerdict> {
    const controller = ports.host
    if (controller === null || typeof controller.prompt !== 'function') {
      return { ok: false, code: CHAT_PROMPT_CODE.DELIVERY_FAILED }
    }
    const signal = new AbortController()
    let value: unknown
    try {
      value = await controller.prompt({
        requestId: prompt.id,
        sessionId: prompt.sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt.text }],
      }, signal.signal)
    } catch (error) {
      // 只取白名单码；原始错误对象到此为止，绝不带着路径 / token / 宿主原文上屏。
      return { ok: false, code: promptCodeOfHostError(error) }
    }
    if (value === null || typeof value !== 'object') {
      return { ok: false, code: CHAT_PROMPT_CODE.DELIVERY_FAILED }
    }
    if ((value as { accepted?: unknown }).accepted !== true) {
      return { ok: false, code: CHAT_PROMPT_CODE.DELIVERY_FAILED }
    }
    return { ok: true, payloadSha256: sha256Of(prompt.text) }
  }

  /** 账本落账（record-on-success）：只在投递成功之后调用，失败是一条独立的码。 */
  async function recordDelivered(prompt: ChatPrompt, payloadSha256: string, atMs: number): Promise<boolean> {
    try {
      const recorded = await ports.ledger.record(prompt.sessionId, prompt.id, atMs, { payloadSha256 })
      return recorded.ok === true
    } catch {
      return false
    }
  }

  /** 读账本（一次）：`null` = 读不出来（无法证明幂等），调用方必须 fail-closed。 */
  async function loadLedger(): Promise<PromptLedgerView | null> {
    try {
      const loaded = await ports.ledger.load()
      return loaded.ok === true ? loaded.view : null
    } catch {
      return null
    }
  }

  /** 「已投递、账本没写成」的键（内存闩与仓库外事实文件共用同一个形状）。 */
  function unledgeredKeyOf(sessionId: string, promptId: string): string {
    return `${sessionId}\u0000${promptId}`
  }

  /**
   * 把仓库外的事实文件补写进真账本：**只有回读证明已经落账的那一条才从清单里删掉**。
   *
   * 判据刻意不是 `record()` 的返回值：写失败可能是"写了但没回读成功"，也可能是"返回成功而实际
   * 没进文件"；唯一可信的证据是重新 `load()` 之后能在账本里看到这条 `(sessionId, promptId)`。
   *
   * 时刻（R2）：记录里的 `atMs` 可能是 `0`（投递时时钟坏了）——这时用**现在**的时钟补写；
   * 现在也拿不到（仍然 0）就**保持 pending**，绝不往账本里写 `atMs <= 0` 的坏记录（F6 同一条门槛）。
   */
  async function flushPending(
    entries: readonly PromptPendingEntry[],
    view: PromptLedgerView,
  ): Promise<{ remaining: PromptPendingEntry[]; view: PromptLedgerView; changed: boolean }> {
    const remaining: PromptPendingEntry[] = []
    let merged = view
    let changed = false
    for (const entry of entries) {
      if (ledgerHasPrompt(merged, entry.sessionId, entry.promptId)) {
        // 账本里已经有：事实无需再补写，从清单里删掉（下一次重启不再为它报码）。
        changed = true
        continue
      }
      // 0 = 当时不知道投递时刻：用现在补；现在也不可用就保持 pending（下一轮再试），不写坏账本。
      const stamp = Number.isInteger(entry.atMs) && entry.atMs > 0 ? entry.atMs : at()
      let verified = false
      if (stamp > 0) {
        try {
          const recorded = await ports.ledger.record(entry.sessionId, entry.promptId, stamp)
          if (recorded.ok === true) {
            const reloaded = await loadLedger()
            if (reloaded !== null && ledgerHasPrompt(reloaded, entry.sessionId, entry.promptId)) {
              merged = reloaded
              verified = true
            }
          }
        } catch {
          verified = false
        }
      }
      if (verified) {
        changed = true
        continue
      }
      remaining.push(entry)
    }
    return { remaining, view: merged, changed }
  }

  /**
   * 把"已投递、账本没写成"这条事实落进仓库外的事实文件（P1-1 的落盘位置）。
   *
   * 先读再写：不要用本轮开始时的快照覆盖同一进程里其它条写下的事实。读不出来就**不写**
   * （宁可保留旧文件，也不拿一份不完整的清单覆盖它）。
   *
   * **不依赖时钟**（R2）：`atMs` 优先用投递时刻；坏时钟回退 `Date.now()`；两者都不可用时记 `0`
   * （"时刻不知道"）——事实文件照样写，因为"这条已经进过会话"与"知不知道几时投的"是两件事。
   * 补写账本时才要求正数（见 `flushPending`）。
   *
   * 返回 `true` = 事实已经在盘上（重启后仍然有效）；`false` = 没写成 / 没有 store，只剩内存闩
   * （残余窗口只有两处：本文件不可写 / 没有注入 store，以及宿主接受之后、写入之前崩溃——
   * 账本单独写失败**不**在此列，见 `deliveredUnledgered` 的注释）。
   */
  async function rememberPending(prompt: ChatPrompt, atMs: number): Promise<boolean> {
    const store = ports.pendingGuard
    if (store === undefined) return false
    const usable = (value: number): number => (Number.isInteger(value) && value > 0 ? value : 0)
    let stamp = usable(atMs)
    if (stamp <= 0) stamp = at()
    let current: PromptPendingEntry[] | null
    try {
      current = await store.load()
    } catch {
      current = null
    }
    if (current === null) return false
    const entry: PromptPendingEntry = { sessionId: prompt.sessionId, promptId: prompt.id, atMs: stamp }
    const next = current.some((item) => item.sessionId === entry.sessionId && item.promptId === entry.promptId)
      ? current
      : [...current, entry]
    try {
      return await store.save(next)
    } catch {
      return false
    }
  }

  return {
    async run(): Promise<ChatPromptOutcome> {
      const outcome = emptyOutcome()
      /*
       * 回执候选登记（b64）：只有「投递成功且账本落账」同时成立的条目才记（时刻取账本 `atMs`），
       * 同一条在一轮里只记一次（⑤刚入账的条目可能又走 ⑥的账本命中分支）。形状/时刻不合法的
       * 条目直接跳过——它们没有资格变成仓库里的回执，周期侧还会再验一遍。
       */
      const ledgeredKeys = new Set<string>()
      const rememberLedgered = (sessionId: string, promptId: string, atMs: number): void => {
        if (!isPromptSessionId(sessionId) || !isPromptId(promptId)) return
        if (!Number.isInteger(atMs) || atMs <= 0) return
        const key = unledgeredKeyOf(sessionId, promptId)
        if (ledgeredKeys.has(key)) return
        ledgeredKeys.add(key)
        outcome.ledgeredPrompts.push({ sessionId, promptId, deliveredAt: atMs })
      }

      /*
       * ① 先读仓库外的事实文件（"已投递、但账本没写成"，P1-1）。`null` = 读不出来：
       * 与账本读不出来同一条纪律——**本轮一条都不投**，但先把码报出来。
       */
      let pending: PromptPendingEntry[] | null = []
      if (ports.pendingGuard !== undefined) {
        try {
          pending = await ports.pendingGuard.load()
        } catch {
          pending = null
        }
      }

      /*
       * ② 顶层目录枚举：不存在 = 平板还没发过消息（正常空态）；**其它任何错误**（EACCES / EIO /
       * ENOTDIR / "路径被一个文件占住"）= 队列读不出来，必须有冻结码（P2-2）——它绝不能与
       * "平板还没发过消息"是同一个输出，否则队列可以永远卡住、面板却一片空白。
       *
       * 这里**不**按 `tab-` 过滤目录名：非 `tab-` 的目标是"拒收"（`E_PROMPT_SESSION_NOT_ALLOWED`），
       * 必须在计数与面板上看得见。若在这一步就把它们滤掉，那些消息会既不投递、也不报码——
       * 一条永远不会有人知道的静默丢弃。
       */
      let queueUnreadable = false
      const sessionDirs: string[] = []
      try {
        const entries = await listDir(root)
        for (const entry of entries) {
          if (!entry.isDirectory()) continue
          if (entry.name === '' || entry.name === '.' || entry.name === '..') continue
          sessionDirs.push(entry.name)
        }
        sessionDirs.sort(byteOrder)
      } catch (error) {
        if (!isMissingQueueRoot(error)) {
          queueUnreadable = true
          outcome.unreadable = 1
          bump(outcome, CHAT_PROMPT_CODE.QUEUE_UNREADABLE)
        }
      }

      /*
       * ③ 先把所有**文件名合法**的文件读进来并解析。
       * 只有解析成功的才进入投递队列：坏内容（`E_PROMPT_INVALID`）**没有排序位置**，所以它
       * 记一条码、计 failed，但**不**让整组停住——prompt 文件永不删除，一旦"坏文件挡住整组"，
       * 那台平板在这个会话里就再也发不出任何消息（永久卡死），而坏文件本身永远不会自己消失。
       */
      const parsed: ChatPrompt[] = []
      for (const sessionId of sessionDirs) {
        const dir = path.join(root, sessionId)
        let names: string[]
        try {
          const entries = await listDir(dir)
          names = entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
        } catch (error) {
          /*
           * 子目录读不到同样是"这棵树读不出来"（P2-2 的第二条路径），必须看得见；
           * 但**不**挡住其它会话目录（别的会话的消息不该被它的故障连坐）。
           * ENOENT（目录刚被删）不算：里面已经没有可以卡住的消息。
           */
          if (!isMissingPathError(error)) {
            outcome.unreadable = 1
            bump(outcome, CHAT_PROMPT_CODE.QUEUE_UNREADABLE)
          }
          continue
        }
        const promptNames = names.filter(isPromptFileName).sort(byteOrder)
        /*
         * R1：单个文件读不出来是**一件确定的失败**（我们知道恰好这一条没读到），不是"这条不存在"，
         * 也不是"这一轮没读到、下一轮再说"——后者会让组里排在它后面的消息先被投出去（越队）。
         * 所以：计 `failed` + `E_PROMPT_QUEUE_UNREADABLE`，并让**这一组**停在这个位置；组内排在它
         * 后面的消息计 `stopped`、不读也不投。`seen` 仍按文件名逐条统计（它们都是合法的待发消息）。
         *
         * 边界（逐字）：读不出来的文件**没有可读的 `createdAt`**，没法按 `(createdAt, id)` 给它定位；
         * 这里的"停住"用的是扫描顺序（文件名 = promptId 字节序）。它能证明的是"扫描位置在它之后的
         * 消息不会被投"，不能证明"扫描位置在它之前的那条就一定更早"——这条残余已登记 `unverified`。
         */
        let readBroken = false
        for (let index = 0; index < promptNames.length; index += 1) {
          const name = promptNames[index]!
          outcome.seen += 1
          if (readBroken) {
            // 本组已在更早的扫描位置停住：后面的不读、不投，照实计 stopped。
            outcome.stopped += 1
            continue
          }
          let text: string
          try {
            text = ports.readText !== undefined
              ? await ports.readText(sessionId, name)
              : await readFile(path.join(dir, name), 'utf8')
          } catch (error) {
            if (isMissingPathError(error)) {
              // 文件在枚举与读取之间消失：它已经不在了，没有可以卡住或越队的消息。
              outcome.deferred += 1
              continue
            }
            outcome.failed += 1
            bump(outcome, CHAT_PROMPT_CODE.QUEUE_UNREADABLE)
            readBroken = true
            continue
          }
          const doc = parsePromptFile(sessionId, name, text)
          if (doc === null) {
            outcome.failed += 1
            bump(outcome, CHAT_PROMPT_CODE.INVALID)
            continue
          }
          parsed.push(doc)
        }
      }

      // 事实文件读不出来 ⇒ 无法证明幂等：不投、不补写，只报码（计数按已知的条数）。
      if (pending === null) {
        outcome.deferred += parsed.length
        bumpMany(outcome, CHAT_PROMPT_CODE.LEDGER_FAILED, Math.max(parsed.length, 1))
        return finish(outcome)
      }

      // 队列读不出来：不知道里面有多少条，本轮只报码、不碰账本（补写留到下一轮）。
      if (queueUnreadable) return finish(outcome)

      /*
       * ④ 账本读一次。读不出来（损坏 / 不可读）⇒ **本轮一条都不投**：读不出账本就无法证明
       * 幂等，宁可等下一轮，也绝不冒着重复发送的风险。
       */
      const loadedView = await loadLedger()
      if (loadedView === null) {
        outcome.deferred += parsed.length
        bumpMany(outcome, CHAT_PROMPT_CODE.LEDGER_FAILED, Math.max(parsed.length, 1))
        return finish(outcome)
      }
      let view: PromptLedgerView = loadedView

      /*
       * ⑤ 先把"已投递、未落账"的事实补写进账本，**回读证明**才从清单里删掉。
       * 剩下的每一条仍然成立（已经进过会话），照实报 `E_PROMPT_LEDGER_FAILED`——它只报一次，
       * 不会每轮刷屏；补写成功的那条下一轮就是干净的 `alreadyDelivered`。
       */
      const pendingKeys = new Set<string>()
      if (pending.length > 0) {
        const flushedFrom = pending
        const flushed = await flushPending(pending, view)
        view = flushed.view
        pending = flushed.remaining
        /*
         * b64 回执候选：⑤里刚补写进账本（或确认账本里本就有的）条目，此刻起同时满足
         * 「已送达 + 已落账」，尽管它的 prompt 文件这一轮可能不在解析队列里——按账本事实补候选。
         * 仍留在清单里的是真未落账，只报码、零回执。
         */
        for (const entry of flushedFrom) {
          const stillPending = pending.some(
            (item) => item.sessionId === entry.sessionId && item.promptId === entry.promptId,
          )
          if (stillPending) continue
          const atMs = view[entry.sessionId]?.find((item) => item.requestId === entry.promptId)?.atMs
          if (typeof atMs === 'number') rememberLedgered(entry.sessionId, entry.promptId, atMs)
        }
        if (flushed.changed) {
          let saved = true
          try {
            saved = await ports.pendingGuard!.save(pending)
          } catch {
            saved = false
          }
          if (!saved) bump(outcome, CHAT_PROMPT_CODE.LEDGER_FAILED)
        }
        for (const entry of pending) {
          pendingKeys.add(unledgeredKeyOf(entry.sessionId, entry.promptId))
          bump(outcome, CHAT_PROMPT_CODE.LEDGER_FAILED)
        }
      }

      if (parsed.length === 0) return finish(outcome)

      // ⑥ 逐组投递：组按 sessionId 字节升序，组内按 (createdAt, id) 升序。
      for (const [sessionId, bucket] of groupPrompts(parsed)) {
        // (a) 非 `tab-`：v1 拒收。每一条都是一次被拒收的事实，所以逐条计数（不调宿主）。
        if (!isPromptSessionId(sessionId)) {
          for (let index = 0; index < bucket.length; index += 1) {
            outcome.failed += 1
            bump(outcome, CHAT_PROMPT_CODE.SESSION_NOT_ALLOWED)
          }
          continue
        }
        // (b) 按 id 闩：本进程已经证明这个会话不存在 / 不可能被建出来，不再尝试也不再报码。
        const latch = ports.latch
        if (latch !== undefined && latch.has(sessionId)) {
          outcome.latched += bucket.length
          continue
        }
        // (c) 就绪判定。
        const readiness = await readinessOf(sessionId)
        if (readiness === 'scan-error') {
          // "这次没扫出来"不是"会话不存在"的证据：只 deferred、不落码、绝不入闩。
          outcome.deferred += bucket.length
          continue
        }
        if (readiness === 'declaration-error') {
          // 探测本身失败（EACCES / EIO）：读不到 ≠ 不存在，按"还没就绪"重试，**绝不入闩**（P3-2）。
          outcome.deferred += bucket.length
          bumpMany(outcome, CHAT_PROMPT_CODE.SESSION_NOT_READY, bucket.length)
          continue
        }
        if (readiness === 'not-ready') {
          outcome.deferred += bucket.length
          bumpMany(outcome, CHAT_PROMPT_CODE.SESSION_NOT_READY, bucket.length)
          continue
        }
        if (readiness === 'unknown') {
          outcome.failed += bucket.length
          bumpMany(outcome, CHAT_PROMPT_CODE.SESSION_UNKNOWN, bucket.length)
          if (latch !== undefined) latch.set(sessionId, CHAT_PROMPT_CODE.SESSION_UNKNOWN)
          continue
        }

        // (d) 顺序投递：账本里已有 ⇒ 跳过；第一条失败 ⇒ 本组剩下的全部 stopped（不越队）。
        for (let index = 0; index < bucket.length; index += 1) {
          const prompt = bucket[index]!
          const key = unledgeredKeyOf(prompt.sessionId, prompt.id)
          if (ledgerHasPrompt(view, prompt.sessionId, prompt.id)) {
            outcome.alreadyDelivered += 1
            // b64 回执候选：账本命中即「送达+落账」双事实齐备（上一轮投递、这一轮文件仍缺席回执的背靠它补齐，它就是 backfill 的入口）。
            const atMs = view[prompt.sessionId]?.find((item) => item.requestId === prompt.id)?.atMs
            if (typeof atMs === 'number') rememberLedgered(prompt.sessionId, prompt.id, atMs)
            continue
          }
          /*
           * 仓库外的事实文件里有这条：已经进过会话（账本没写成），**绝不重投**。
           * 它算 `alreadyDelivered`（账本里没有它，不是账本的功劳；码在⑤已经报过，
           * 这里不重复刷屏），也不让本组停住——它已经进会话了，后面的消息不该被它挡住。
           */
          if (pendingKeys.has(key)) {
            outcome.alreadyDelivered += 1
            continue
          }
          /*
           * 本进程内已经投递过、只是账本没写成：**绝不重投**（设计 §4「不盲目重发」）。
           * 计进 `ledgerFailed`。
           *
           * R2：走到这里说明**事实文件也写不进去**（否则上一条会在 `pendingKeys` 里，或者账本里
           * 已经有它）——继续往下投的每一条也只能留下"重启后无法证明"的事实，所以本组停在这里
           * （fail-closed），而不是让后面的消息去换一份同样无法持久化的投递。
           */
          const guard = ports.deliveredUnledgered
          if (guard !== undefined && guard.has(key)) {
            outcome.ledgerFailed += 1
            outcome.stopped += bucket.length - index - 1
            break
          }
          const verdict = await deliverOne(prompt)
          if (verdict.ok === false) {
            outcome.failed += 1
            bump(outcome, verdict.code)
            if (verdict.code === CHAT_PROMPT_CODE.SESSION_UNKNOWN && latch !== undefined) {
              latch.set(sessionId, CHAT_PROMPT_CODE.SESSION_UNKNOWN)
            }
            outcome.stopped += bucket.length - index - 1
            break
          }
          /*
           * 账本落账（record-on-success）。两个前置条件缺一不可：
           *  - 可用的时间戳（P3-3）：坏时钟绝不把 `atMs:0` 写进共享账本（一条坏记录会让整本账不可读）；
           *  - 账本写成功。
           * 任一不满足 ⇒ 这条**不算 delivered**（P2-1：delivered = 已投递 **且** 已落账），只进
           * `ledgerFailed`，并把这句事实写进仓库外的事实文件（P1-1）。事实文件**不依赖时钟**：
           * 时刻不知道就记 `atMs: 0`，事实本身照样有效（R2）。
           */
          const stamp = at()
          const recorded = stamp > 0 ? await recordDelivered(prompt, verdict.payloadSha256, stamp) : false
          if (!recorded) {
            outcome.ledgerFailed += 1
            bump(outcome, CHAT_PROMPT_CODE.LEDGER_FAILED)
            /*
             * `durable === true` ⇒ 事实已经在盘上，重启后仍然算 alreadyDelivered；
             * `durable === false` ⇒ **只剩内存闩**（事实文件没写成 / 没有 store）：本进程内仍然
             * 绝不重投，但重启后无法证明这条已投递——残余窗口只有"事实文件不可写 / 没有注入 store"
             * 与"宿主接受之后、写入之前崩溃"这两处（账本单独写失败不在此列），逐字写在本端口的
             * `deliveredUnledgered` 注释里，不声称更多。
             * 无论 durable 与否，本组都到此停住（fail-closed：继续往下投只会积累更多
             * "无法证明幂等"的投递）。
             */
            const durable = await rememberPending(prompt, stamp)
            if (!durable) guard?.add(key)
            outcome.stopped += bucket.length - index - 1
            break
          }
          outcome.delivered += 1
          // b64 回执候选：本轮唯一同时满足「送达+落账」的新鲜条目，时刻即落账时刻。
          rememberLedgered(prompt.sessionId, prompt.id, stamp)
          // 落账成功：把这条并进本地视图，同组后面的消息不会重复看到它。
          const bucketView = view[prompt.sessionId] ?? []
          view = {
            ...view,
            [prompt.sessionId]: [...bucketView, { requestId: prompt.id, atMs: stamp, payloadSha256: verdict.payloadSha256 }],
          }
        }
      }
      return finish(outcome)
    },
  }
}

/** `retry` 是派生值：唯一计算处（不变量与它同源，测试同时钉住两者）。 */
function finish(outcome: ChatPromptOutcome): ChatPromptOutcome {
  outcome.retry = outcome.stopped + outcome.deferred + outcome.latched
  return outcome
}

/* -------------------------------------------------------------------------- */
/* 宿主适配器                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * 把宿主 `sessionController` 适配成 `ChatPromptController`。
 *
 * 每次调用都重新 `lookup()`：宿主服务可能比插件晚挂载，构造时抓一次会把"晚到"冻成"缺席"。
 * 入参**只有** `requestId` / `sessionId` / `mode:'queue'` / 一条 text 内容——不传 cwd、不传 preset、
 * 不传任何别的字段。服务缺席或没有 `prompt` 成员 ⇒ typed `E_PROMPT_DELIVERY_FAILED`
 * （相位把它记成一次投递失败；冻结码集里没有"服务缺席"这个码，也不该新造一个）。
 */
export function hostPromptControllerOf(
  lookup: () => ChatPromptControllerLike | null | undefined,
): ChatPromptController {
  const controllerOf = (): ChatPromptControllerLike | null => {
    try {
      const controller = lookup()
      return controller === null || controller === undefined ? null : controller
    } catch {
      return null
    }
  }
  return {
    async prompt(request, signal: AbortSignal): Promise<unknown> {
      const controller = controllerOf()
      if (controller === null || typeof controller.prompt !== 'function') {
        throw promptError(CHAT_PROMPT_CODE.DELIVERY_FAILED, '电脑端没有可用的会话投递接口')
      }
      return await controller.prompt(request, signal)
    },
  }
}
