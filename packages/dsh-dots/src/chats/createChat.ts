/**
 * 平板 → 桌面：**创建云端会话请求**的执行端（mod-plugin-chat-create）。
 *
 * 机制（与 `requests.ts` 同一份契约，两个写者、两个文件、永不同一个文件）：
 *   平板写 `chat-requests/<id>.json`（新建 = 新文件，取消 = 重写同一个文件）；
 *   桌面读它，真的在宿主里开一个会话，再写 `chat-requests/<id>.ack.json` 作为唯一回复。
 *
 * 三条硬约束：
 *  1. **请求文件只读**：本模块没有任何写 `<id>.json` 的代码路径，连临时文件都落在 ack 名下；
 *  2. **ack 写一次就结束**：HEAD 里已有（已推送）/ 磁盘上已有（上次写了没提交）都算这条请求
 *     已处理完，绝不第二次开会话——否则插件重启一次就多一个空会话；
 *  3. **ack 里只有冻结常量**：`code` / `message` 一律取 `requests.ts` 的常量，绝不把原始错误
 *     文本、路径、标题或令牌写进仓库（仓库是明文的，而且会永久留在 Git 历史里）。
 *
 * 本模块只依赖 `node:fs` 与 `./requests.js`，不 import 周期 / bootstrap：
 * 反向由 `sync/cycle.ts` 把它当端口注入，因此不存在循环依赖，也不会把周期决策带进 chats 域。
 */
import { readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  CHAT_REQUESTS_DIR,
  HOST_UNAVAILABLE_CODE,
  HOST_UNAVAILABLE_MESSAGE,
  MAX_REQUESTS_PER_CYCLE,
  SESSION_CREATE_FAILED_CODE,
  SESSION_CREATE_FAILED_MESSAGE,
  SESSION_HOST_INTERNAL_CODE,
  SESSION_HOST_INTERNAL_MESSAGE,
  SESSION_ID_UNUSABLE_CODE,
  SESSION_ID_UNUSABLE_MESSAGE,
  SESSION_PRESET_INVALID_CODE,
  SESSION_PRESET_INVALID_MESSAGE,
  SESSION_PRESET_UNKNOWN_CODE,
  SESSION_PRESET_UNKNOWN_MESSAGE,
  TITLE_NOT_APPLIED_CODE,
  TITLE_NOT_APPLIED_MESSAGE,
  ackFieldsOfCause,
  ackPathOf,
  ackTextOf,
  causeOfHostError,
  causeOfUnusableSessionId,
  parseChatAck,
  sortRequestFileNames,
  verdictOf,
} from './requests.js'
import type { SessionCreateAckFields } from './requests.js'

/** 请求文件名后缀（`<id>.json`；ack 是 `<id>.ack.json`，由 `sortRequestFileNames` 排除）。 */
const REQUEST_SUFFIX = '.json'

/**
 * 会话创建端口（宿主侧的窄接口）。
 * `create` 抛错 = 没建成；`note` 非空 = 会话建成了但标题没应用（**不算失败**：会话确实存在）。
 */
export interface ChatSessionCreator {
  create(title: string): Promise<{ sessionId: string; note?: string }>
}

/**
 * 只读端口：查一条 ack 是否已经进了 HEAD 提交树。
 * 用 HEAD 而不是工作树，与 `gitPort.showHead()` 同口径（不读未提交的外部改动）。
 */
export interface ChatCreateReadPort {
  showHead(rel: string): Promise<string>
}

/**
 * 一轮的结果：只回报**计数**与要交给周期唯一提交的 ack 路径。
 * 不携带标题、会话 id、请求 id 之外的任何内容，也不带原始错误。
 */
export interface ChatCreateOutcome {
  paths: string[]
  created: number
  /**
   * 恒为 0：b39 删除了「24 小时沉默即拒绝」，本相位不再有过期分支，也绝不写 `expired` 回执。
   * 字段保留是为了不改动周期侧 `result.chatCreate` 的既有形状（那是另一条 lane 的读契约）。
   */
  expired: number
  failed: number
  skipped: number
}

export interface ChatCreatePhaseOptions {
  /** 仓库工作副本根（ack 写在 `<workDir>/chat-requests/` 里）。 */
  workDir: string
  /** 宿主会话创建端口；null = 宿主没挂这个服务（每条请求都会得到 HOST_UNAVAILABLE 失败 ack）。 */
  host: ChatSessionCreator | null
  /** 注入时钟：只用于 ack 的 `at`（相位测试才能钉住字节）；**不参与**"要不要采纳"的判定。 */
  now: () => number
  /** 每轮最多处理几条请求（默认 `MAX_REQUESTS_PER_CYCLE`，与平板侧封顶一致）。 */
  maxPerCycle?: number
}

/** ack 里除 `requestId` / `at` 之外的三个字段（都由本模块的常量决定）。 */
interface AckFields {
  /** 只有两个：本端不写 `expired`（历史行只由 `parseChatAck` 读回）。 */
  state: 'created' | 'failed'
  sessionId: string
  code: string
  message: string
}

/**
 * 相位**自己认得**的六个失败码：`catch` 只允许把落在这张表里的码写进 ack，`message` 一律取表里
 * 的冻结句子。这是第二道闸（第一道在 `hostSessionCreatorOf` 的翻译处）：`catch` 收到的是任意
 * `unknown`，可能是别的模块塞进来的对象，若直接采信它的 `code`/`message`，一段原始错误文本就能
 * 顺着 ack 进共享公开仓库。码不认识（含空串 / 非字符串）⇒ `E_SESSION_CREATE_FAILED`。
 */
const KNOWN_SESSION_FAILURE_FIELDS: readonly SessionCreateAckFields[] = [
  { code: HOST_UNAVAILABLE_CODE, message: HOST_UNAVAILABLE_MESSAGE },
  { code: SESSION_PRESET_UNKNOWN_CODE, message: SESSION_PRESET_UNKNOWN_MESSAGE },
  { code: SESSION_PRESET_INVALID_CODE, message: SESSION_PRESET_INVALID_MESSAGE },
  { code: SESSION_HOST_INTERNAL_CODE, message: SESSION_HOST_INTERNAL_MESSAGE },
  { code: SESSION_ID_UNUSABLE_CODE, message: SESSION_ID_UNUSABLE_MESSAGE },
  { code: SESSION_CREATE_FAILED_CODE, message: SESSION_CREATE_FAILED_MESSAGE },
]

/** 把 `catch` 到的任意值折成一条冻结回执字段：只认六个已知码，`message` 只从表里取。 */
function sessionFailureAck(error: unknown): SessionCreateAckFields {
  const code = (error as { code?: unknown } | null | undefined)?.code
  if (typeof code === 'string') {
    for (const fields of KNOWN_SESSION_FAILURE_FIELDS) {
      if (fields.code === code) return fields
    }
  }
  return { code: SESSION_CREATE_FAILED_CODE, message: SESSION_CREATE_FAILED_MESSAGE }
}

/**
 * 端口返回值是别人实现的：按 `unknown` 防御，`null` / 非对象 / 缺字段 / 非字符串一律当"没有 id"。
 * 契约要求 `created` 的 `sessionId` 非空；返回空的只能落 `E_SESSION_ID_UNUSABLE`，绝不伪造成功。
 */
function sessionIdOf(created: unknown): string {
  if (created === null || created === undefined || typeof created !== 'object') return ''
  const value = (created as { sessionId?: unknown }).sessionId
  return typeof value === 'string' ? value : ''
}

/** 适配器把"标题没应用"折进 `note`；端口给的 `note` 不是字符串就等于没有。 */
function noteOf(created: unknown): string {
  if (created === null || created === undefined || typeof created !== 'object') return ''
  const value = (created as { note?: unknown }).note
  return typeof value === 'string' ? value : ''
}

function emptyOutcome(): ChatCreateOutcome {
  return { paths: [], created: 0, expired: 0, failed: 0, skipped: 0 }
}

function capOf(options: ChatCreatePhaseOptions): number {
  const requested = options.maxPerCycle
  if (typeof requested === 'number' && Number.isInteger(requested) && requested >= 0) return requested
  return MAX_REQUESTS_PER_CYCLE
}

/** 文件是否存在（任何 stat 失败都当"不存在"：判断只用于"要不要再建一个会话"）。 */
async function fileExists(abs: string): Promise<boolean> {
  try {
    const info = await stat(abs)
    return info.isFile()
  } catch {
    return false
  }
}

/** 读请求正文；读不到（被删 / 权限 / 变成目录）返回 null，交给 `verdictOf` 判成非法请求。 */
async function readTextOrNull(abs: string): Promise<string | null> {
  try {
    return await readFile(abs, 'utf8')
  } catch {
    return null
  }
}

/**
 * 原子写 ack：同目录 `<ack>.tmp-<pid>` → rename 覆盖。
 *
 * 为什么必须同目录：跨目录（例如系统临时目录）rename 会退化成拷贝，进程崩在拷贝中间
 * 就留下半行 JSON；同文件系统的 rename 才是原子的。
 * 写失败返回 false，**绝不**当成成功——调用方据此不把路径交给提交、并计一次失败；
 * 请求因此保持 pending，下一轮还会重试，绝不会出现"ack 没落盘却说已处理"。
 */
async function writeAckAtomic(workDir: string, ackRel: string, text: string): Promise<boolean> {
  const abs = path.join(workDir, ackRel)
  const tmp = `${abs}.tmp-${process.pid}`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, abs)
    return true
  } catch {
    try {
      await rm(tmp, { force: true })
    } catch {
      /* 清理失败不改变结论：这次 ack 没落盘 */
    }
    return false
  }
}

/**
 * 创建阶段的端口工厂。`run()` 契约：**永不抛**、计数精确、只有真正落盘的 ack 才进 `paths`。
 */
export function createChatCreatePhase(
  options: ChatCreatePhaseOptions,
): { run(read: ChatCreateReadPort): Promise<ChatCreateOutcome> } {
  const dir = path.join(options.workDir, CHAT_REQUESTS_DIR)

  /** 把已落盘的 ack 记进 paths（去重）——它是本周期唯一提交的输入之一。 */
  function pushAck(outcome: ChatCreateOutcome, ackRel: string): void {
    if (!outcome.paths.includes(ackRel)) outcome.paths.push(ackRel)
  }

  /**
   * 写一条 ack 并按结果计数。
   * ack 落盘成功才 push 路径 + 计入 created/failed；落盘失败一律计 failed（请求仍 pending）。
   */
  async function ack(
    outcome: ChatCreateOutcome,
    requestId: string,
    ackRel: string,
    fields: AckFields,
    atMs: number,
  ): Promise<void> {
    const text = ackTextOf({
      requestId,
      state: fields.state,
      sessionId: fields.sessionId,
      code: fields.code,
      message: fields.message,
      atMs,
    })
    const ok = await writeAckAtomic(options.workDir, ackRel, text)
    if (!ok) {
      outcome.failed += 1
      return
    }
    pushAck(outcome, ackRel)
    if (fields.state === 'created') outcome.created += 1
    else outcome.failed += 1
  }

  async function handleOne(
    name: string,
    read: ChatCreateReadPort,
    outcome: ChatCreateOutcome,
  ): Promise<boolean> {
    const id = name.slice(0, name.length - REQUEST_SUFFIX.length)
    const ackRel = ackPathOf(id)
    // 名字不合法（`sortRequestFileNames` 已经挡过一层）：不建路径、不建会话，只计跳过。
    // 返回 false = **不消耗本轮额度**（见 run()：额度只算真正处理掉一条的轮次，否则
    // 永久留在目录里的终态文件会把后来的请求永远挡在门外）。
    if (ackRel === '') {
      outcome.skipped += 1
      return false
    }

    // ① 已推送过的 ack：请求永久结束，连工作树都不看。
    //    `showHead` **抛错 ≠ 没有 ack**：读不到 HEAD 时 fail-closed 跳过本轮（下一轮再看），
    //    否则一次瞬时 git 失败就会被当成"还没处理"，为一条已有回执的请求**再建一个会话**。
    let headAck = ''
    try {
      headAck = await read.showHead(ackRel)
    } catch {
      outcome.skipped += 1
      return false
    }
    if (headAck.trim() !== '') {
      outcome.skipped += 1
      return false
    }

    // ② 上次周期的 ack 已落盘但没进提交（commit / push 失败）：把路径重新交给提交，
    //    绝不再开第二个会话——这就是"宕机后重跑不重复"的那一条。
    //    **trusted by content, not by existence**：解析不了（0 字节 / 半行 / 字段坏）就当没有，
    //    既不建第二个会话、也不把坏字节推上去；这条请求留在原地，等人看见。
    if (await fileExists(path.join(options.workDir, ackRel))) {
      let diskAck = ''
      try {
        diskAck = await readFile(path.join(options.workDir, ackRel), 'utf8')
      } catch {
        diskAck = ''
      }
      if (parseChatAck(diskAck) === null) {
        outcome.skipped += 1
        return false
      }
      pushAck(outcome, ackRel)
      outcome.skipped += 1
      return false
    }

    // ③ 裁决只由纯函数给出：取消 / 非法 / 该采纳。**没有**"过期"这一条——
    //    仓库里的一条待处理请求多久都算数，桌面端下一次 pull 就处理（b39，见
    //    docs/CHAT-DECLARATION.md §2：这是采纳，不是等桌面点头）。
    const nowMs = options.now()
    const text = await readTextOrNull(path.join(dir, name))
    const verdict = verdictOf({ fileName: name, text, nowMs })

    if (verdict.action === 'skip') {
      // 取消 / 读不到 / 名字不合法都不消耗本轮额度：它们永远不写回执，若占用额度就会
      // 把后来的请求永久挡在门外（评审 P1-1）。
      outcome.skipped += 1
      return false
    }

    // ④ 该创建：文件名与文档里的 id 必须一致。不一致说明这条文件被改过 / 被贴错名，
    //    直接跳过、**不写回执**：回执按文件名写，而平板会丢弃 `requestId ≠ 文件名` 的请求，
    //    那样写出去的回执永远没人读，只会在仓库里留一个孤儿文件（评审 P2-10）。
    if (verdict.action === 'create' && verdict.doc.requestId !== id) {
      outcome.skipped += 1
      return false
    }

    // 到这里才是"本轮真的处理了一条"：只有下面这些写回执的分支会消耗 MAX_REQUESTS_PER_CYCLE。
    if (verdict.action === 'reject') {
      await ack(outcome, id, ackRel, {
        state: 'failed', sessionId: '', code: verdict.code, message: verdict.message,
      }, nowMs)
      return true
    }

    // ⑤ 宿主没这个服务就是一条可解释的失败 ack，绝不是"什么都没发生"。
    if (options.host === null) {
      await ack(outcome, id, ackRel, {
        state: 'failed', sessionId: '', code: HOST_UNAVAILABLE_CODE, message: HOST_UNAVAILABLE_MESSAGE,
      }, nowMs)
      return true
    }

    let created: { sessionId: string; note?: string }
    try {
      created = await options.host.create(verdict.doc.title)
    } catch (error) {
      // 抛错原因可能是路径 / 令牌 / 宿主原文：只有表里的冻结码与句子能进 ack。
      // 适配器已把宿主错误翻译过一次；这里再按六个已知码验一遍，来路不明的对象只能落到兜底。
      const fields = sessionFailureAck(error)
      await ack(outcome, id, ackRel, {
        state: 'failed', sessionId: '', code: fields.code, message: fields.message,
      }, nowMs)
      return true
    }

    // 空 / 缺 / 非字符串的 sessionId 不能写进 `created`（契约要求非空），否则平板会把一条
    // 死记录当成功。端口是别人实现的，运行时要按 `unknown` 防御（`null` / 字符串也能被返回）。
    const sessionId = sessionIdOf(created)
    if (sessionId === '') {
      const fields = ackFieldsOfCause(causeOfUnusableSessionId())
      await ack(outcome, id, ackRel, {
        state: 'failed', sessionId: '', code: fields.code, message: fields.message,
      }, nowMs)
      return true
    }

    const note = noteOf(created)
    const titled = note === ''
    await ack(outcome, id, ackRel, {
      state: 'created',
      sessionId,
      code: titled ? '' : TITLE_NOT_APPLIED_CODE,
      message: titled ? '' : TITLE_NOT_APPLIED_MESSAGE,
    }, nowMs)
    return true
  }

  return {
    async run(read: ChatCreateReadPort): Promise<ChatCreateOutcome> {
      const outcome = emptyOutcome()
      let names: string[]
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        // 子目录一律忽略：`chat-requests/` 下只允许两个文件形态，别的一概不碰。
        names = entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name)
      } catch {
        // 目录不存在 = 平板还没写过任何请求（正常空态）；不可读也按空处理——
        // 请求原样留在仓库里，下一轮再试，绝不因为一个目录把时间线同步带崩。
        return outcome
      }

      /*
       * 额度只算**真正处理掉一条**（写出一条回执）的次数，不算枚举次数。
       *
       * 评审 P1-1 的根因：旧实现 `sortRequestFileNames(names).slice(0, cap)` 把额度切在**目录枚举**上，
       * 而两端都不删请求文件（取消的、已回执的都永久留在目录里），于是字典序最小的 5 条被每轮
       * 反复重看，后来的请求永远排在切片外——一条请求被跳过一次就是永久饿死，5 条取消就能让功能失效。
       * 现在：枚举全部（取消 / 已回执 / 读不到 / 名字非法都只 skipped、不占额度），
       * 只有 reject / created / failed 这些**会落下回执**的结论才 `+1`，到上限即停。
       * 这样每一轮至少向前推进一条，等待中的请求不会被终态文件挤掉。
       */
      const cap = capOf(options)
      let acted = 0
      for (const name of sortRequestFileNames(names)) {
        if (acted >= cap) break
        try {
          if (await handleOne(name, read, outcome)) acted += 1
        } catch {
          // 兜底：单条请求的任何意外失败都只影响它自己，绝不替代时间线同步。
          outcome.failed += 1
          acted += 1
        }
      }
      return outcome
    },
  }
}

/* ------------------------------------------------------------------ 宿主适配 */

/** 宿主 `sessionController.create()` 的入参（只用到这两项；cwd 交给宿主自己的默认值）。 */
export interface ChatSessionCreateRequest {
  agentPreset?: string
  cwd?: string
}

/** 宿主 `sessionController.rename()` 的入参。 */
export interface ChatSessionRenameRequest {
  sessionId: string
  title: string
}

/**
 * 宿主会话控制器的**窄形状**（与 `remote/sessionPrompt.ts::SessionControllerLike` 的
 * `create` / `rename` 成员逐字同形）。两个成员都是可选的：老宿主只有 `prompt`。
 */
export interface ChatSessionControllerPort {
  create?: (request: ChatSessionCreateRequest) => Promise<{ sessionId: string }>
  rename?: (request: ChatSessionRenameRequest) => Promise<unknown>
}

/** 带 typed 码的错误：相位只关心"抛了没有"，码用于测试与日志定位。 */
function sessionError(code: string, message: string): Error {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

/**
 * 把宿主服务适配成 `ChatSessionCreator`。
 *
 * 每次调用都重新 `lookup()`：宿主服务可能比插件晚挂载，构造时抓一次会把"晚到"冻成"缺席"。
 * `create` 固定 `agentPreset: 'chat'`——**这是全仓唯一决定 preset 的地方**，
 * 请求文件里没有、也不允许有 preset / cwd / workspaceId 字段。
 * 建完再改名：改名失败只会让标题留在默认值（ack 里带 `E_TITLE_NOT_APPLIED`），
 * 会话本身已经存在，因此**绝不能**把这条请求降级成失败——那会让平板以为没建、再去建第二个。
 */
export function hostSessionCreatorOf(
  lookup: () => ChatSessionControllerPort | null | undefined,
): ChatSessionCreator {
  return {
    async create(title: string): Promise<{ sessionId: string; note?: string }> {
      let controller: ChatSessionControllerPort | null | undefined
      try {
        controller = lookup()
      } catch {
        controller = null
      }
      if (controller === null || controller === undefined || typeof controller.create !== 'function') {
        throw sessionError(HOST_UNAVAILABLE_CODE, HOST_UNAVAILABLE_MESSAGE)
      }

      let created: unknown
      try {
        created = await controller.create({ agentPreset: 'chat' })
      } catch (error) {
        // 宿主错误在这里**翻译一次**：码只走白名单，句子只走冻结表。原始错误对象到此为止，
        // 绝不会带着路径 / token / 宿主原文继续向上走（它最终会落进共享公开仓库的 ack）。
        const fields = ackFieldsOfCause(causeOfHostError(error))
        throw sessionError(fields.code, fields.message)
      }
      const sessionId = sessionIdOf(created)
      if (sessionId === '') {
        const fields = ackFieldsOfCause(causeOfUnusableSessionId())
        throw sessionError(fields.code, fields.message)
      }

      if (typeof controller.rename !== 'function') {
        return { sessionId, note: TITLE_NOT_APPLIED_CODE }
      }
      try {
        await controller.rename({ sessionId, title })
      } catch {
        return { sessionId, note: TITLE_NOT_APPLIED_CODE }
      }
      return { sessionId }
    },
  }
}
