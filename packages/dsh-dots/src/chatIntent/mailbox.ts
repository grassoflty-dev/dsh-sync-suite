/**
 * b74 / mod-plugin-chat-intent-tools：零依赖 Node 侧文件信箱客户端。
 *
 * 复刻 `@dsh-ohos/host-bridge` 的线协议（嵌入式宿主只在该 payload 中提供它，PC 没有）：
 *   request  -> `<dir>/<id>.req`   `{"name":"<能力名>","args":"<JSON 字符串>"}`（先 .tmp 再 rename）
 *   success  <- `<dir>/<id>.done`  `{"ok":true,"result":"<handler 返回的 JSON 字符串>"}`
 *   failure  <- `<dir>/<id>.fail`  `{"ok":false,"error":"…","hint":"…"}`
 *
 * 协议要点：`args` 始终是字符串；`result` 是二次编码的 JSON 字符串；客户端把调用串进
 * 一条队列（ArkTS 信箱泵一次只处理一个请求）；默认超时 15 秒；任何传输失败/超时/畸形
 * 响应都抛出 `IntentBridgeError`，由工具层统一映射为 `E_INTENT_BRIDGE_UNAVAILABLE`。
 *
 * 环境门：`DSH_OHOS_MAILBOX` 只在嵌入式宿主进程里存在。模块加载与构造不做任何 fs I/O；
 * 仅当环境变量非空时才可能解析目录/读写信箱。
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IntentBridgeError } from './types.js'

/** 环境变量：嵌入式宿主创建的信箱目录（PC 上没有）。 */
export const MAILBOX_ENV = 'DSH_OHOS_MAILBOX'

/** 默认单次调用超时（与 host.js#MAILBOX_TIMEOUT_MS 一致）。 */
export const DEFAULT_TIMEOUT_MS = 15_000

/** 轮询间隔；ArkTS 泵约 100ms 一次，50ms 足够低延迟。 */
export const POLL_INTERVAL_MS = 50

/** Node 定时器可接受的最大延迟。 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** 环境是否配置了非空信箱目录（只读 env，不触碰 fs）。 */
export function isMailboxConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[MAILBOX_ENV]
  return typeof raw === 'string' && raw.trim() !== ''
}

/** 信箱客户端最小接口（工具层测试可注入）。 */
export interface HostMailboxLike {
  invoke(
    name: string,
    args: unknown,
    options?: { timeoutMs?: number },
  ): Promise<Record<string, unknown>>
}

export interface MailboxClientOptions {
  /** 显式覆盖信箱目录（缺省每次调用读 `DSH_OHOS_MAILBOX`）。 */
  mailbox?: string
  pollIntervalMs?: number
  defaultTimeoutMs?: number
  now?: () => number
}

let sequence = 0

/** 生成 `<epochMs>-<seq>-<rand>` 形式的请求 id（只含安全字符）。 */
export function nextRequestId(now: () => number = Date.now): string {
  sequence = (sequence + 1) % 1_000_000
  return `${now()}-${sequence}-${randomBytes(4).toString('hex')}`
}

/** 规范化参数：字符串须是合法 JSON，其余 `JSON.stringify`；null/undefined → `{}`。 */
export function toArgsJson(args: unknown): string {
  if (args === undefined || args === null) return '{}'
  if (typeof args === 'string') {
    try {
      JSON.parse(args)
    } catch {
      throw new IntentBridgeError('rejected', 'chat-intent mailbox args string is not valid JSON')
    }
    return args
  }
  let text: string | undefined
  try {
    text = JSON.stringify(args)
  } catch {
    throw new IntentBridgeError('rejected', 'chat-intent mailbox args are not JSON-serializable')
  }
  if (typeof text !== 'string') {
    throw new IntentBridgeError('rejected', 'chat-intent mailbox args are not JSON-serializable')
  }
  return text
}

function resolveMailboxDir(explicit: string | undefined): string {
  const raw = explicit ?? process.env[MAILBOX_ENV]
  const dir = typeof raw === 'string' ? raw.trim() : ''
  if (dir === '') {
    throw new IntentBridgeError('unavailable', 'chat-intent mailbox is not configured')
  }
  let stat
  try {
    stat = statSync(dir)
  } catch {
    throw new IntentBridgeError('unavailable', 'chat-intent mailbox directory is unavailable')
  }
  if (!stat.isDirectory()) {
    throw new IntentBridgeError('unavailable', 'chat-intent mailbox path is not a directory')
  }
  return dir
}

function assertTimeout(timeoutMs: number): void {
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_TIMER_DELAY_MS
  ) {
    throw new IntentBridgeError('unavailable', 'chat-intent mailbox timeout is invalid')
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // ENOENT（已被宿主消费/从未写出）是常态。
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 解开 `.done` 外壳：ArkTS `mailboxSettle()` 写的是
 * `{"ok":true,"result":"<handler JSON 字符串>"}`，能力返回的结构化载荷在 `result`
 * 字符串里（二次编码）。也兼容 host-bridge 允许的 `result` 直接是对象。
 * 任何解析失败/非对象都按畸形响应失败（不假装成功）。
 */
function unwrapDoneEnvelope(body: Record<string, unknown>): Record<string, unknown> {
  const result = body.result
  if (typeof result === 'string') {
    if (result === '') throw new IntentBridgeError('malformed', 'chat-intent mailbox result is empty')
    let inner: unknown
    try {
      inner = JSON.parse(result)
    } catch {
      throw new IntentBridgeError('malformed', 'chat-intent mailbox result is not valid JSON')
    }
    if (!isPlainRecord(inner)) {
      throw new IntentBridgeError('malformed', 'chat-intent mailbox result is not an object')
    }
    return inner
  }
  if (isPlainRecord(result)) return result
  throw new IntentBridgeError('malformed', 'chat-intent mailbox result is missing')
}

function readResponseFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new IntentBridgeError('rejected', 'chat-intent mailbox response is unreadable')
  }
}

/**
 * 文件信箱客户端。一个实例 = 一条串行队列；模块级共享实例保证插件内所有调用
 * 与宿主信箱泵一样同一时刻最多一个在途请求。
 */
export class MailboxClient implements HostMailboxLike {
  readonly mailbox: string | undefined
  readonly pollIntervalMs: number
  readonly defaultTimeoutMs: number
  readonly now: () => number
  /** 串行队列尾部。 */
  tail: Promise<void> = Promise.resolve()

  constructor(options: MailboxClientOptions = {}) {
    this.mailbox = options.mailbox
    this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
    this.now = options.now ?? Date.now
  }

  /** 调用一个宿主能力；结果已解开双重编码的 `result`。 */
  invoke(
    name: string,
    args: unknown,
    options: { timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>> {
    if (typeof name !== 'string' || name.trim() === '') {
      return Promise.reject(new IntentBridgeError('rejected', 'chat-intent capability name is empty'))
    }
    const capability = name.trim()
    let argsJson: string
    try {
      argsJson = toArgsJson(args)
    } catch (error) {
      return Promise.reject(error)
    }
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    try {
      assertTimeout(timeoutMs)
    } catch (error) {
      return Promise.reject(error)
    }
    const operation = (): Promise<Record<string, unknown>> =>
      this.dispatch(capability, argsJson, timeoutMs)
    // 串行：等前一个调用结束后再发下一个（成功或失败都不阻塞后续）。
    const run = this.tail.then(operation, operation)
    this.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 一次真正的信箱往返；只在队列里被调用。 */
  private async dispatch(
    capability: string,
    argsJson: string,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const dir = resolveMailboxDir(this.mailbox)
    const id = nextRequestId(this.now)
    const reqPath = join(dir, `${id}.req`)
    const tmpPath = join(dir, `${id}.tmp`)
    const donePath = join(dir, `${id}.done`)
    const failPath = join(dir, `${id}.fail`)
    const deadline = this.now() + timeoutMs
    const payload = JSON.stringify({ name: capability, args: argsJson })

    try {
      writeFileSync(tmpPath, payload, 'utf8')
      renameSync(tmpPath, reqPath)
    } catch {
      unlinkQuietly(tmpPath)
      throw new IntentBridgeError('unavailable', 'chat-intent mailbox request could not be published')
    }

    const cleanup = (): void => {
      unlinkQuietly(tmpPath)
      unlinkQuietly(reqPath)
      unlinkQuietly(donePath)
      unlinkQuietly(failPath)
    }

    try {
      for (;;) {
        const response = this.takeResponse(donePath, failPath)
        if (response !== undefined) return response
        const remaining = deadline - this.now()
        if (remaining <= 0) {
          throw new IntentBridgeError('timeout', 'chat-intent mailbox request timed out')
        }
        await delay(Math.min(this.pollIntervalMs, remaining))
      }
    } catch (error) {
      cleanup()
      if (error instanceof IntentBridgeError) throw error
      throw new IntentBridgeError('unavailable', 'chat-intent mailbox transport failed')
    }
  }

  /**
   * 读取并消费一个响应文件；`.done` 优先于 `.fail`（宿主只写一个，回收竞态不应把成功翻成失败）。
   * 失败/畸形响应立即抛出；响应文件消费后删除。
   */
  private takeResponse(donePath: string, failPath: string): Record<string, unknown> | undefined {
    const candidates: Array<['done' | 'fail', string]> = [
      ['done', donePath],
      ['fail', failPath],
    ]
    for (const [kind, path] of candidates) {
      const text = readResponseFile(path)
      if (text === undefined) continue
      let body: unknown
      try {
        body = JSON.parse(text)
      } catch {
        unlinkQuietly(path)
        throw new IntentBridgeError('malformed', 'chat-intent mailbox response is not valid JSON')
      }
      if (!isPlainRecord(body)) {
        unlinkQuietly(path)
        throw new IntentBridgeError('malformed', 'chat-intent mailbox response is not an object')
      }
      unlinkQuietly(path)
      if (kind === 'fail' || body.ok === false) {
        throw new IntentBridgeError('rejected', 'chat-intent mailbox host rejected the request')
      }
      if (body.ok !== true) {
        throw new IntentBridgeError('malformed', 'chat-intent mailbox response has no ok status')
      }
      return unwrapDoneEnvelope(body)
    }
    return undefined
  }
}

/** 模块级共享串行实例（惰性：构造只保存配置，不做 fs I/O）。 */
export const sharedMailbox = new MailboxClient()

/** 经共享串行客户端调用一个宿主能力。 */
export function invokeHostCapability(
  name: string,
  args: unknown,
  options?: { timeoutMs?: number },
): Promise<Record<string, unknown>> {
  return sharedMailbox.invoke(name, args, options)
}
