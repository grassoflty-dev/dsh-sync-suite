/**
 * 「已投递、但账本没写成」的**仓库外**事实文件（b50 修复 P1-1）。
 *
 * 为什么需要它：账本是 record-on-success，账本写失败时文件里没有这条 `(sessionId, promptId)`。
 * 只靠进程内 Set（`chats/promptDelivery.ts` 的 `deliveredUnledgered`）记住"其实已经投进会话了"，
 * 一次 DSH 重启就会把这条事实清掉；下一轮只看账本 ⇒ 同一条消息第二次进会话（重复的自然语言指令）。
 * 这个文件把那句事实放到进程之外，位置是账本的**兄弟**：`<dots 根>/prompt-ledger-pending.json`
 * （账本自己也是 `<dots 根>/prompt-ledger.json`，两者都在工作副本之外，见 `sync/bootstrap.ts`）。
 *
 * 形状（冻结，逐字节可读回）：`{v:1, items:[{sessionId, promptId, atMs}]}`。
 * - 只放三个字段：会话 id、消息 id、投递时刻。**绝不放正文 / 路径 / 宿主原文**（与账本同一条隐私纪律）。
 * - `atMs` 是**非负**整数：`0` 表示"投递时刻不知道"（时钟坏了），但这句事实仍然成立——重启之后
 *   同样不能再投一次。补写账本时才要求正数（`promptLedger.ts:109` 的门槛不在这里放宽）：存储时刻
 *   不可用时用当时的新时钟，仍然拿不到就继续挂着，绝不写 `atMs:0` 的账本记录。
 *
 * 写法是仓库现有风格：临时文件 → 回读比对 → rename → 再回读比对；任何一步失败返回 `false`
 * （调用方保留内存闩、报 `E_PROMPT_LEDGER_FAILED` 并**停在那一组**，绝不静默丢事实）。
 * 读法 fail-closed：文件不存在 ⇒ 空清单（正常）；读失败 / JSON 坏 / 版本不认识 / 任一记录坏 ⇒ `null`
 * （= "无法证明幂等"），调用方据此**一条都不投**——宁可等下一轮，也不冒重复发送的风险。
 *
 * 边界（唯一两处，逐字）：(a) 本文件写不进去（磁盘满 / 权限 ⇒ `save()` 返回 `false`）或根本
 * 没有注入 store 时，相位退回内存闩，仍然在**本进程内**不重投，重启后无法证明该条已投递；
 * (b) 进程在宿主接受投递之后、本文件写入之前崩溃。**账本单独写失败不在此列**：只要本文件可写，
 * 那件事实就已经落盘，重启后照样算 `alreadyDelivered`、**0 次重投**（PDL-41 / PDL-53）。
 * (a) 与 (b) 是接受了的代价，不声称已工程化消除；同一段边界也写在 `chats/promptDelivery.ts`
 * 的端口注释里。本文件只在投递成功之后记一条（record-on-success）；账本恢复后由下一轮补写，
 * **只有重新 `load()` 证明账本里已经有了**才删除这条。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isPromptId, isPromptSessionId } from './prompts.js'

/** 文件名的唯一字面量（与账本 `prompt-ledger.json` 同目录、同后缀习惯）。 */
export const PROMPT_PENDING_FILE = 'prompt-ledger-pending.json'

/** 信封版本：不认识就整份拒读（fail-closed，绝不按半份事实投递）。 */
export const PROMPT_PENDING_VERSION = 1

/** 一条「已投递、账本未落」的事实（三个字段，键序即写侧顺序）。 */
export interface PromptPendingEntry {
  sessionId: string
  promptId: string
  atMs: number
}

/** 读回来的完整事实集合；`null` = 读不出来（调用方必须按"无法证明幂等"处理）。 */
export interface PromptPendingGuardStore {
  readonly file: string
  /** 文件不存在 ⇒ `[]`；读失败 / 内容坏 ⇒ `null`。永不抛。 */
  load(): Promise<PromptPendingEntry[] | null>
  /** 原子写（tmp → 回读 → rename → 回读）；`false` = 没写成（调用方保留内存闩）。永不抛。 */
  save(entries: readonly PromptPendingEntry[]): Promise<boolean>
}

/** 「已投递、账本未落」的唯一键：与相位里的内存闩同一个形状（`\u0000` 不是合法 id 字符）。 */
export function promptPendingKeyOf(sessionId: string, promptId: string): string {
  return `${sessionId}\u0000${promptId}`
}

/**
 * 判一条记录是否合法：两个 id 都得是各自的命名空间，`atMs` 得是**非负**整数
 * （`0` = 投递时刻不知道，事实仍然成立；账本那条"必须为正"的门槛不在这里）。
 */
function isPendingEntry(value: unknown): value is PromptPendingEntry {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Partial<PromptPendingEntry>
  const keys = Object.keys(entry)
  if (keys.length !== 3) return false
  if (!keys.includes('sessionId') || !keys.includes('promptId') || !keys.includes('atMs')) return false
  if (!isPromptSessionId(entry.sessionId)) return false
  if (!isPromptId(entry.promptId)) return false
  if (typeof entry.atMs !== 'number' || !Number.isInteger(entry.atMs) || entry.atMs < 0) return false
  return true
}

/**
 * 纯解码：空串 / 坏 JSON / 错结构 / 错版本 / 任一坏记录 ⇒ `null`（整份不认）。
 * 重复的 `(sessionId, promptId)` 只留第一条（同一事实只记一次）。
 */
export function decodePromptPending(raw: string | null | undefined): PromptPendingEntry[] | null {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const envelope = parsed as { v?: unknown; items?: unknown }
  if (envelope.v !== PROMPT_PENDING_VERSION) return null
  if (!Array.isArray(envelope.items)) return null
  const out: PromptPendingEntry[] = []
  const seen = new Set<string>()
  for (const item of envelope.items as unknown[]) {
    if (!isPendingEntry(item)) return null
    const key = promptPendingKeyOf(item.sessionId, item.promptId)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ sessionId: item.sessionId, promptId: item.promptId, atMs: item.atMs })
  }
  return out
}

/** 纯编码：固定键序 + `(sessionId, promptId)` 排序 + 紧凑 JSON（同一份清单永远同一串字节）。 */
export function encodePromptPending(entries: readonly PromptPendingEntry[]): string {
  const items = entries
    .map((entry) => ({ sessionId: entry.sessionId, promptId: entry.promptId, atMs: entry.atMs }))
    .sort((left, right) => {
      if (left.sessionId !== right.sessionId) return left.sessionId < right.sessionId ? -1 : 1
      if (left.promptId !== right.promptId) return left.promptId < right.promptId ? -1 : 1
      return 0
    })
  return `${JSON.stringify({ v: PROMPT_PENDING_VERSION, items })}\n`
}

export interface PromptPendingGuardOptions {
  filePath: string
  /** 只用于临时文件名里的唯一后缀；不参与任何判定。 */
  now?: () => number
}

export function createPromptPendingGuard(options: PromptPendingGuardOptions): PromptPendingGuardStore {
  const file = options.filePath
  const now = options.now ?? ((): number => Date.now())
  let seq = 0

  function stamp(): number {
    try {
      const value = now()
      return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0
    } catch {
      return 0
    }
  }

  async function load(): Promise<PromptPendingEntry[] | null> {
    let raw = ''
    try {
      if (!existsSync(file)) return []
      raw = readFileSync(file, 'utf8')
    } catch {
      return null
    }
    return decodePromptPending(raw)
  }

  async function save(entries: readonly PromptPendingEntry[]): Promise<boolean> {
    const content = encodePromptPending(entries)
    seq += 1
    const tmp = `${file}.${process.pid}.${stamp()}.${seq}.tmp`
    try {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 })
      // 回读：rename 之前先证明临时文件里真的是我们要写的字节。
      if (readFileSync(tmp, 'utf8') !== content) throw new Error('pending guard tmp read-back mismatch')
      renameSync(tmp, file)
      // 终态回读：rename 之后再证明正式文件里是同一份字节（原子写不是"写过了"的充分证据）。
      if (readFileSync(file, 'utf8') !== content) throw new Error('pending guard final read-back mismatch')
      if (process.platform !== 'win32') {
        try {
          chmodSync(file, 0o600)
        } catch {
          /* POSIX chmod 失败不改变已落盘内容 */
        }
      }
      return true
    } catch {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch {
        /* 清理失败不改变写入失败的事实 */
      }
      return false
    }
  }

  return { file, load, save }
}
