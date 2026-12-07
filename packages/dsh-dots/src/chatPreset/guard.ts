/**
 * 「云端对话模式」的**装配行**：把工具隔离真正接到 chat 会话上（fail-closed）。
 *
 * ## 为什么隔离点在这里，而不是 `src/index.ts`
 *
 * `ctx.tools.restrict()` 只能在**有 scope 的 ctx** 上调用：`<ASAR>/dsh-tools/src/index.ts:162-166`
 * 在 root/Host 层调用直接抛错（"a context-global restriction would mask every agent"）。在插件根
 * ctx 上装一个全局掩码会把 `standard` 会话的文件/命令工具一起摘掉——这正是
 * `src/chatPreset/index.ts:1-8` 记下的拒绝理由，也是本模块存在的唯一原因。
 *
 * ## 宿主里唯一的 per-preset 装配点：preset 的 `plugins` 行
 *
 * - chat preset 的 `plugins` 行在 **preset 自己的 scope** 里挂载
 *   （`<ASAR>/dsh-agent-preset-registry/src/index.ts:119-132`、`src/mount.ts:204-216`）；
 * - 每个 chat 会话的 agent scope 都 `bindScopeParent` 到这个 preset scope
 *   （`dsh-agent-preset-registry/src/index.ts:281-290`、`dsh-api-session-controller/src/agent.ts:261-274`）；
 * - 所以**在这一行里注册的事件监听器只收本 preset 的会话事件**：派发用
 *   `scopeTarget(agent, agent)`（`<ASAR>/dsh-agent/src/index.ts:479`），过滤按"监听器 ctx 的 scope
 *   tag 是否在派发 key 的祖先链上"判定（`<ASAR>/dsh-scope/src/index.ts:170-185`、
 *   `<ASAR>/cordis/src/events.ts:162-171`）。`standard` 会话的 scope 链里没有 chat preset scope，
 *   监听器**根本不会被调用**——"标准会话不受影响"是结构性的，不是靠 if 判断。
 *
 * ## 主路径：把掩码装进 **preset 自己的 scope**（不依赖任何事件）
 *
 * 只挂 `agent/created` 是不够的：它每个 agent **只宣告一次**
 * （`<ASAR>/dsh-agent/src/index.ts:551-573`），而切 preset 只是重写 scope 父链
 * （`binding.parent.rebind(generation.key)`，`<ASAR>/dsh-agent-preset-registry/src/index.ts:266-279`），
 * 不会重新宣告 ⇒ 空白会话从 standard 切到 chat 时监听器**根本不会再跑**，会话就以全量工具开跑。
 * 所以主路径必须落在"视图求值时必然经过"的那一层：**preset scope 自己**。
 *
 * - `tools.restrict()` 把编译好的 restriction 追加到**调用 ctx 所在 scope 的层**
 *   （`<ASAR>/dsh-tools/src/index.ts:162-189`；`:184-188` 走 `layers.effect(this.ctx, …)`，
 *   层归属由 `scopeOf(ctx)` 决定，`<ASAR>/dsh-scope/src/store.ts:226-266`）。
 * - 视图沿**整条 scope 链**求交：先收全局层与祖先层，再逐层 `admits(name)`，全真才可见
 *   （`<ASAR>/dsh-tools/src/index.ts:199-227`，admission 在 `:214`；`admits()` 在同文件
 *   `:78-85`）。视图 scope **自己**的注册是豁免的（同文件 `:219-225`）。
 * - 链是**活的**：`chainLayers()` 每次按 parent 链现算
 *   （`<ASAR>/dsh-scope/src/store.ts:192-199`），所以 `rebind()` 之后立刻生效
 *   （rebind 实现 `<ASAR>/dsh-scope/src/index.ts:54-59`、`:72-82`）。
 * - 于是掩码挂在 preset scope 上就覆盖**所有**绑定到该 preset 的 agent——新建、冷恢复、
 *   切换、热复用（`<ASAR>/dsh-api-session-controller/src/agent.ts:383-401` 的 warm reuse 也走
 *   `presets.select`），完全不依赖 `agent/created` 有没有再发一次。
 * - 早失败也是结构性的：preset 只有"行真的装上了"才可能被绑定——`mountPreset()` 对失败行直接抛
 *   （`<ASAR>/dsh-agent-preset-registry/src/mount.ts:204-216`），`activate()` 记 `broken`
 *   （`<ASAR>/dsh-agent-preset-registry/src/index.ts:119-138`），随后 `retain()`/`diagnostic()` 对
 *   broken/pending 的 generation 抛 `agent-preset/invalid`（同文件 `:248-264`、`:151-162`）
 *   ⇒ 这一行 `apply()` 抛错 = 建会话、恢复会话、切 preset **全部拒绝**。
 *
 * ## 兜底：`agent/created` 监听器（per-agent 带子，不是主路径）
 *
 * 它仍在：按 agent 自己的 scope 再算一遍并断言可见集。
 *
 * - 它是 **serial** 派发（`<ASAR>/dsh-agent/src/index.ts:551-573`；事件签名
 *   `dsh-agent/src/runtime-types.ts:291`），监听器 reject 会让 `announce()` 抛错、`agents.create()`
 *   失败——也就是**会话根本建不起来**。这正是"宁可不建会话，也不建一个没隔离的会话"。
 * - 它对 **create 与 resume 都发**（`SessionStartSource`：`runtime-types.ts:152`；resume 走同一条
 *   `announce`，`dsh-api-session-controller/src/agent.ts:298-318`），所以进程重启后恢复的 chat 会话
 *   也会被重新遮蔽。
 * - 掩码挂在 **agent 自己的 scope** 上：`agent.ctx` 就是 `createScope(loopCtx, this)` 的 scoped ctx
 *   （`<ASAR>/dsh-agent-loop/src/agent.ts:148-149`），scope key 恰是 agent 对象本身；`restrict` 的
 *   effect 由该 ctx 持有（`dsh-scope/src/store.ts:226-266`），agent 卸载时自动解除。
 * - 可见集断言也按 agent 作用域取：DSH 自己的 system-prompt 装配就是
 *   `assembleContextFor(agent)` → `{ agent, scope: agent }`（`dsh-agent/src/dispatch.ts:174-175`），
 *   `dsh-tools` 的 `definitions(scope)`/`resolve(agent)` 用的是同一个 key。
 * - 监听器只收本 preset 的会话事件：派发用 `scopeTarget(agent, agent)`
 *   （`<ASAR>/dsh-agent/src/index.ts:479`），过滤按"监听器 ctx 的 scope tag 是否在派发 key 的祖先链上"
 *   判定（`<ASAR>/dsh-scope/src/index.ts:170-185`、`<ASAR>/cordis/src/events.ts:162-171`）。
 *
 * ## 晚注册工具的闸门：`tools/change`
 *
 * preset 掩码装好之后才注册的全局工具不会自己进 deny，所以同一行还注册 `tools/change`
 * 监听器（`<ASAR>/dsh-tools/src/events.ts:50-56`）：它是 **emit** 且不过滤——`tools` 服务在层变化时
 * `this.ctx.emit('tools/change')`（`dsh-tools/src/index.ts:106`）。监听器同步重读全局名，对新增名
 * `restrict({ deny: delta })`，**只加不减**。重读或 restrict 失败就**抛**：`emit` 同步顺序调用
 * （`<ASAR>/cordis/src/events.ts:203-206`），抛错会传到触发这次变更的调用方——无法体检的工具
 * 宁可让注册方失败，也不能让它变可见。
 *
 * ## 失败语义（fail-closed，全部拒绝而不是降级）
 *
 * 1. 这一行自己起不来（没有 `tools.restrict`、没有 `on()`、读不到工具名）→ 抛冻结码 → 行失败 →
 *    preset `broken`（`dsh-agent-preset-registry/src/index.ts:248-264`）→ **新 chat 会话建不起来**；
 *    显式指定 chat 的建/恢复/切换都被 `agent-preset/invalid` 拒绝，绝不假装建好。
 * 2. 会话装配时安装失败（读不到注册表 / 可见集 / 多出工具 / `restrict` 抛错）→ 监听器 reject →
 *    `agent/created` 抛错 → **本次会话创建失败**（会话侧报冻结码）。
 * 3. 晚注册工具过不了体检 → `tools/change` 监听器抛错 → 注册方失败（工具不会悄悄可见）。
 * 4. 反算与断言由 `./isolate.ts` 负责，本模块**不捕获**它的任何异常：
 *    绝不把"没隔离成功"吞成"看起来建好了"。
 *
 * 注：`deny` 仍是运行期反算（`computeDeny`），本模块不引入任何静态名单。
 */
import { CHAT_ERROR_CODES, SyncError } from '../engine/errors.js'
import { CHAT_ALLOW_TOOLS } from './allow.js'
import { CHAT_PRESET_ID } from './ids.js'
import { computeDeny, installChatToolDeny } from './isolate.js'
import type { ChatToolDenyContext, InstallChatToolDenyOptions, ToolsRegistryLike } from './isolate.js'

/** 本模块在 chat preset 的 `plugins` 里的行 id（`cordis.patch.yml` 逐字对应）。 */
export const CHAT_TOOL_GUARD_ROW_ID = 'chat-tool-guard'

/**
 * 本模块的包内子路径说明符（`cordis.patch.yml` 的 `name:`，`package.json` 的 `exports` 键）。
 *
 * 宿主按 `EntryTree.import()` 解析：`name` 不以 `.` 开头时走 Node ESM 解析
 * （`<ASAR>/cordis-plugin-loader/src/config/tree.ts:181-201`），而 profile 的包解析由
 * `pluginPackages` 的运行时拦截提供（`<ASAR>/dsh-app-boot/src/profile-resolution/resolver.ts:130-171`
 * 明确支持"package subpath"），所以子路径导出可用，且 `dsh-dots` 在 profile 里是符号链接
 * （`~/.dsh/profiles/desktop/node_modules/dsh-dots`）——解析到的就是本仓库的 `dist`。
 */
export const CHAT_TOOL_GUARD_MODULE = 'dsh-dots/chat-preset-guard'

/**
 * Cordis 插件元数据：这一行要等 `tools` 服务就绪后才 apply。
 *
 * 没有它，在宿主里读 `ctx.tools` 会走 reflect 的 "cannot get property … without inject"
 * （`<ASAR>/cordis/src/reflect.ts:152`），preset 会带着一个"一读服务就抛"的装配行起来。
 * 导出名就是 Cordis 认的那个：`Inject.resolve(plugin.inject)`
 * （`<ASAR>/cordis/src/registry.ts:330`）；`plugin.apply` 的识别在同文件 `:222-228`。
 */
export const CHAT_TOOL_GUARD_INJECT: readonly string[] = ['tools']

/** Cordis 直接读的插件元数据名（与 `CHAT_TOOL_GUARD_INJECT` 同一个数组）。 */
export const inject = CHAT_TOOL_GUARD_INJECT

/** 宿主 logger 的最小形状（有就写一条诊断，没有就不写）。 */
export interface GuardLoggerLike {
  warn?(message: string, ...args: unknown[]): unknown
  error?(message: string, ...args: unknown[]): unknown
}

/** `agent/created` 载荷里本模块关心的那部分（只声明 `ctx`）。 */
export interface GuardAgentContext {
  /** agent 自己的 ctx：`agent.ctx.tools` 是带 agent scope 的可追溯服务视图。 */
  tools?: ToolsRegistryLike
  /** agent ctx 上继承的宿主 logger（可选）。 */
  logger?: GuardLoggerLike
}

/** 事件载荷里的 agent（结构性鸭子类型，不 import 宿主包）。 */
export interface GuardedAgent {
  ctx?: GuardAgentContext
}

/** `agent/created` 的载荷（`dsh-agent/src/runtime-types.ts:291`）。 */
export interface AgentCreatedPayload {
  agent?: GuardedAgent | null
}

/**
 * 装配行自己的 ctx：需要 `on()` 与（preset 掩码用的）`tools` 服务。
 *
 * `tools` 在宿主里是带 trace 的服务视图（`ctx.tools`），本模块只用鸭子类型的
 * `restrict`/`definitions`/`schemas`（见 `./isolate.ts` 的 `ToolsRegistryLike`），不 import 宿主包。
 */
export interface ChatToolGuardContext {
  on?(
    name: 'agent/created' | 'tools/change',
    listener: (payload?: AgentCreatedPayload) => unknown,
  ): unknown
  /** preset 作用域的 tools 服务视图；`restrict` 因此落在 **preset scope 的层**上。 */
  tools?: ToolsRegistryLike
  logger?: GuardLoggerLike
}

/** `installChatToolGuard` / `guardChatAgent` 的可选参数（测试注入用）。 */
export interface ChatToolGuardOptions {
  /** 覆盖日志口（默认用装配行 / agent 的 logger）。 */
  logger?: GuardLoggerLike
  /** 透传给 `installChatToolDeny`（白名单覆盖 / 注册表读取覆盖）。 */
  install?: InstallChatToolDenyOptions
}

/** `installChatToolPresetMask` 的可选参数（测试注入用）。 */
export interface ChatToolPresetMaskOptions {
  /** 覆盖纯对话白名单（默认 `CHAT_ALLOW_TOOLS`）。 */
  allow?: readonly string[]
  /** 覆盖日志口（默认用装配行 ctx 的 logger）。 */
  logger?: GuardLoggerLike
  /**
   * 覆盖"当前已注册的全局工具名"的读法。
   *
   * **必须同步**：返回 Promise 会被当作"这条读法不可用"，继续试下一条。
   */
  listRegistered?: () => readonly string[]
}

/**
 * `installChatToolPresetMask` 的返回值：本次装上的掩码与撤销入口。
 *
 * **释放契约**：生产路径（`apply()`）**丢掉**这个句柄，从不调用 `dispose()`——掩码的释放归
 * preset 行自己的 fiber 所有：`restrict()` 的 effect 与监听器都由该行的 scope ctx 持有，整代
 * preset scope 拆除时一并释放（`<ASAR>/dsh-scope/src/store.ts:226-266`）。`dispose()` 只为
 * **行拆卸与测试**存在。
 */
export interface ChatToolPresetMaskHandle {
  /** 本次使用的白名单。 */
  allow: readonly string[]
  /** 本次已经放进 deny 的工具名（累加、只增；`dispose()` 后保留记录，便于诊断）。 */
  denied: readonly string[]
  /**
   * 摘监听器并逆序撤销全部 restriction（幂等）。
   *
   * **绝不许在 chat 会话仍绑定在这个 preset 上时调用**：那会把活着的会话当场解除遮蔽
   * （视图下一次求值就回到全量工具）。生产路径不调用它；只有测试与"行拆卸"可以。
   */
  dispose(): void
}

/** 统一错误消息提取（不把 object 直接 String 成怪东西）。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 在**chat preset 的装配行**里注册隔离监听器。
 *
 * 调用点必须是 preset 的 `plugins` 行（`cordis.patch.yml` 的 `chat-tool-guard` 行）：
 * 那里的 ctx 带 preset scope，监听器因此只收本 preset 的会话事件。
 *
 * @param ctx - 装配行的 ctx（需要 `on()`；真实宿主里就是 preset scope 的 ctx）。
 * @param options - 日志口与安装参数覆盖（测试用）。
 * @throws {SyncError} `E_CHAT_DENY_FAILED`：宿主 ctx 没有 `on()`——这一行装不起来，
 *   按 fail-closed 让 preset 直接 `broken`，**不许**静默跳过（跳过 = 以为隔离了其实没有）。
 */
export function installChatToolGuard(
  ctx: ChatToolGuardContext | null | undefined,
  options: ChatToolGuardOptions = {},
): void {
  const host = ctx !== null && typeof ctx === 'object' ? ctx : undefined
  const on = host?.on
  if (host === undefined || typeof on !== 'function') {
    throw new SyncError(
      CHAT_ERROR_CODES.DENY_FAILED,
      'chat 模式工具遮蔽失败：装配行的 ctx 没有 on()，无法把隔离挂到会话装配路径上（拒绝让这个 preset 可用）',
      { preset: CHAT_PRESET_ID, reason: 'listener-unavailable' },
    )
  }
  const logger = options.logger ?? host.logger
  const resolved: ChatToolGuardOptions = {
    ...(options.install === undefined ? {} : { install: options.install }),
    ...(logger === undefined ? {} : { logger }),
  }
  const listener = (payload?: AgentCreatedPayload): Promise<void> => {
    const agent = payload !== null && typeof payload === 'object' ? payload.agent : undefined
    return guardChatAgent(agent, resolved)
  }
  on.call(host, 'agent/created', listener)
}

/**
 * 对一个**刚装配好的 chat agent** 施加 deny 并断言可见集（一次性、无状态）。
 *
 * 只读 `agent.ctx.tools`（agent scope 的可追溯视图）：掩码因此只落在这一条会话上，
 * `standard` 会话的 ctx 从不经过这里。
 *
 * @param agent - `agent/created` 载荷里的 agent。
 * @param options - 日志口与安装参数覆盖（测试用）。
 * @throws {SyncError} `E_CHAT_DENY_FAILED`：载荷里没有 agent ctx / 读不到 tools 服务；
 *   其余失败由 `installChatToolDeny` 原样抛出（`E_CHAT_TOOLS_NOT_ISOLATED` /
 *   `E_CHAT_DENY_FAILED`）。**任何失败都不吞**：监听器 reject ⇒ 会话创建失败。
 */
export async function guardChatAgent(
  agent: GuardedAgent | null | undefined,
  options: ChatToolGuardOptions = {},
): Promise<void> {
  const scope = agent !== null && typeof agent === 'object' ? agent.ctx : undefined
  if (scope === undefined || scope === null || typeof scope !== 'object') {
    throw new SyncError(
      CHAT_ERROR_CODES.DENY_FAILED,
      'chat 模式工具遮蔽失败：agent/created 的载荷里没有 agent.ctx，拿不到会话作用域（拒绝让这个会话运行）',
      { preset: CHAT_PRESET_ID, reason: 'agent-context-unavailable' },
    )
  }
  let tools: ToolsRegistryLike | undefined
  try {
    tools = scope.tools
  } catch (error) {
    // 宿主没有 tools 服务时，`agent.ctx.tools` 本身就是抛错点（reflect 的 "without inject" 路径）：
    // 读不到 = 不能证明隔离 = 拒绝，绝不退化成"没有工具所以安全"。
    throw new SyncError(
      CHAT_ERROR_CODES.DENY_FAILED,
      `chat 模式工具遮蔽失败：读不到 agent 作用域的 tools 服务（${messageOf(error)}）`,
      { preset: CHAT_PRESET_ID, reason: 'agent-tools-unavailable', cause: messageOf(error) },
    )
  }
  const logger = options.logger ?? scope.logger
  const context: ChatToolDenyContext = {
    tools,
    agent,
    ...(logger === undefined ? {} : { logger }),
  }
  await installChatToolDeny(context, options.install ?? {})
}

/* -------------------------------------------------------------------------- */
/* preset scope 掩码：主路径                                                    */
/* -------------------------------------------------------------------------- */

/** 把一条诊断交给宿主 logger（日志本身失败不能改变 fail-closed 结论）。 */
function presetLog(logger: GuardLoggerLike | undefined, message: string): void {
  try {
    if (logger !== undefined && typeof logger.warn === 'function') {
      logger.warn(message)
      return
    }
    if (logger !== undefined && typeof logger.error === 'function') logger.error(message)
  } catch {
    // 日志失败不影响"拒绝"这个结论。
  }
}

/** 规范化枚举结果：字符串或 `{ name: string }`；任何一项形态不对 → `undefined`（判这条读法失败）。 */
function presetNamesOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const names: string[] = []
  for (const entry of value as readonly unknown[]) {
    if (typeof entry === 'string') {
      names.push(entry)
      continue
    }
    if (entry !== null && typeof entry === 'object') {
      const name = (entry as { name?: unknown }).name
      if (typeof name === 'string') {
        names.push(name)
        continue
      }
    }
    return undefined
  }
  return names
}

/** 是否是 thenable（本模块要求同步读取，Promise 一律当作"这条读法不可用"）。 */
function presetIsThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

/**
 * 读"当前已注册的全局工具名"。
 *
 * 顺序：`options.listRegistered` → `tools.definitions()` → `tools.schemas()`。
 * 后两者**不传 scope**：不传就是全局视图（`<ASAR>/dsh-tools/src/index.ts:305-318`；省略 scope 即
 * `view(undefined)`，只收全局层、不受任何 scope restriction 影响，见同文件 `:199-206`），所以读到的是
 * 全部全局注册名，而不是被掩码筛过的可见集。任一条读法抛错 / 返回 Promise / 形态不对都跳过，
 * **全部**不可用才抛 `E_CHAT_TOOLS_NOT_ISOLATED`——绝不退回静态名单。
 *
 * @param tools - preset 作用域的 tools 服务视图。
 * @param options - 只用到 `listRegistered` 覆盖。
 * @param logger - 诊断出口（可选）。
 * @returns 当前已注册的全局工具名。
 * @throws {SyncError} `E_CHAT_TOOLS_NOT_ISOLATED`（`preset-registry-unavailable`）。
 */
function readPresetRegisteredNames(
  tools: ToolsRegistryLike,
  options: ChatToolPresetMaskOptions,
  logger: GuardLoggerLike | undefined,
): string[] {
  const readers: Array<{ label: string; read: () => unknown }> = []
  if (options.listRegistered !== undefined) {
    readers.push({ label: 'listRegistered', read: () => options.listRegistered!() })
  }
  if (typeof tools.definitions === 'function') {
    readers.push({ label: 'definitions', read: () => tools.definitions!() })
  }
  if (typeof tools.schemas === 'function') {
    readers.push({ label: 'schemas', read: () => tools.schemas!() })
  }
  for (const reader of readers) {
    let value: unknown
    try {
      value = reader.read()
    } catch (error) {
      presetLog(logger, `[chat-preset] preset 掩码读全局工具名失败（${reader.label}）：${messageOf(error)}`)
      continue
    }
    if (presetIsThenable(value)) {
      presetLog(logger, `[chat-preset] preset 掩码要求同步读取（${reader.label} 返回了 Promise）`)
      continue
    }
    const names = presetNamesOf(value)
    if (names === undefined) {
      presetLog(logger, `[chat-preset] preset 掩码读到非法形态（${reader.label} 没有返回工具名数组）`)
      continue
    }
    return names
  }
  const reason =
    'preset 掩码读不到"当前已注册的全局工具名"（listRegistered / definitions / schemas 都不可用）；' +
    '按 fail-closed 拒绝让 chat preset 可用，绝不退回静态名单'
  presetLog(logger, `[chat-preset] ${reason}`)
  throw new SyncError(CHAT_ERROR_CODES.TOOLS_NOT_ISOLATED, `云端对话模式没能隔离工具：${reason}`, {
    preset: CHAT_PRESET_ID,
    reason: 'preset-registry-unavailable',
    tried: readers.map((reader) => reader.label),
  })
}

/**
 * 在 **preset 自己的 scope** 里装上工具掩码（主路径），并挂一个 `tools/change` 闸门。
 *
 * 同步：没有 timer、没有 I/O、没有 promise。只在 preset 的 `plugins` 行（`cordis.patch.yml` 的
 * `chat-tool-guard` 行）里调用；`restrict` 因此落在 preset scope 的层上，对所有绑定该 preset 的 agent
 * 在**视图求值时**生效——不需要 `agent/created` 再发一次（理由见文件头）。
 *
 * `standard` / `dots` 会话的结构性隔离不变：它们的 scope 链里没有 chat preset scope，永远看不到这层掩码。
 *
 * @param ctx - preset 装配行的 ctx（需要 `tools.restrict` 与 `on()`）。
 * @param options - 白名单 / 日志口 / 注册表读取覆盖（测试用）。
 * @returns 掩码句柄（白名单、已 deny 的名字、幂等 dispose）。**生产路径（`apply()`）丢弃它、从不调用
 *   `dispose()`**：释放归 preset 行的 fiber 所有（整代 scope 拆除时一并释放）；`dispose()` 只为
 *   行拆卸与测试存在，且**绝不许在 chat 会话仍绑定时调用**（那会解除活会话的遮蔽）。
 * @throws {SyncError} `E_CHAT_DENY_FAILED`：没有 `tools.restrict`（`preset-restrict-unavailable`）、
 *   `restrict` 抛错（`preset-restrict-threw`）、没有 `on()`（`preset-listener-unavailable`）；
 *   `E_CHAT_TOOLS_NOT_ISOLATED`：读不到全局工具名（`preset-registry-unavailable`）。
 */
export function installChatToolPresetMask(
  ctx: ChatToolGuardContext | null | undefined,
  options: ChatToolPresetMaskOptions = {},
): ChatToolPresetMaskHandle {
  const host = ctx !== null && typeof ctx === 'object' ? ctx : undefined
  const logger = options.logger ?? host?.logger
  let resolved: ToolsRegistryLike | undefined
  try {
    resolved = host?.tools
  } catch (error) {
    // 没有 inject 的 reflect ctx 读服务就抛：读不到 = 装不上掩码 = 这一行必须失败。
    const reason = `读不到 preset 作用域的 tools 服务（${messageOf(error)}）`
    presetLog(logger, `[chat-preset] preset 掩码失败：${reason}`)
    throw new SyncError(CHAT_ERROR_CODES.DENY_FAILED, `chat 模式工具遮蔽失败：${reason}`, {
      preset: CHAT_PRESET_ID,
      reason: 'preset-restrict-unavailable',
      cause: messageOf(error),
    })
  }
  if (
    host === undefined ||
    resolved === undefined ||
    resolved === null ||
    typeof resolved !== 'object' ||
    typeof resolved.restrict !== 'function'
  ) {
    const reason =
      'preset 作用域没有可用的 tools.restrict，装不上 preset 级掩码；' +
      '按 fail-closed 让这一行失败（preset broken），绝不让 chat 会话裸跑'
    presetLog(logger, `[chat-preset] ${reason}`)
    throw new SyncError(CHAT_ERROR_CODES.DENY_FAILED, `chat 模式工具遮蔽失败：${reason}`, {
      preset: CHAT_PRESET_ID,
      reason: 'preset-restrict-unavailable',
    })
  }
  const tools: ToolsRegistryLike = resolved
  const allow = options.allow ?? CHAT_ALLOW_TOOLS
  const denied = new Set<string>()
  const restrictors: Array<() => void> = []
  const listenerDisposers: Array<() => void> = []
  let disposed = false

  /**
   * 装一批新的 deny：`delta = 全局名 − 白名单 − 已 deny`，空则不动。
   *
   * 先把名字记进 `denied` 再调 `restrict`：`restrict` 内部会**同步** `emit('tools/change')`
   * （`<ASAR>/dsh-tools/src/index.ts:106` 的层变更回调），监听器会重入；此刻 delta 已是空集，
   * 所以天然不递归、也不重装。restrict 抛错则回滚记录并抛冻结码（单调：失败不留下"半遮蔽"的账）。
   */
  const installDelta = (names: readonly string[]): void => {
    const delta = computeDeny(names, allow).filter((name) => !denied.has(name))
    if (delta.length === 0) return
    for (const name of delta) denied.add(name)
    let disposer: unknown
    try {
      // 必须保留接收者（`tools.restrict(...)`）：宿主靠这次属性读取把调用 trace 到本行 ctx，
      // 换成解构/绑定后的函数会丢掉 preset scope，restriction 就落到别处（或直接抛）。
      disposer = tools.restrict!({ deny: delta })
    } catch (error) {
      for (const name of delta) denied.delete(name)
      const cause = messageOf(error)
      presetLog(logger, `[chat-preset] preset 掩码 restrict() 抛错，按 fail-closed 拒绝：${cause}`)
      throw new SyncError(
        CHAT_ERROR_CODES.DENY_FAILED,
        `chat 模式工具遮蔽失败：preset 级 restrict 抛错（${cause}）`,
        { preset: CHAT_PRESET_ID, reason: 'preset-restrict-threw', names: delta, cause },
      )
    }
    if (typeof disposer === 'function') {
      restrictors.push(disposer as () => void)
    } else if (
      disposer !== null &&
      typeof disposer === 'object' &&
      typeof (disposer as { dispose?: unknown }).dispose === 'function'
    ) {
      const target = disposer as { dispose(): unknown }
      restrictors.push(() => {
        target.dispose()
      })
    } else {
      presetLog(
        logger,
        '[chat-preset] preset 掩码的 restrict() 没有返回 disposer，只能随 preset scope 一并释放',
      )
    }
  }

  // 先装初始掩码，再挂变更闸门：顺序反了会留下"监听器在、掩码没装"的窗口。
  installDelta(readPresetRegisteredNames(tools, options, logger))

  const on = host.on
  if (typeof on !== 'function') {
    const reason = 'preset 装配行的 ctx 没有 on()，挂不上 tools/change 闸门——晚注册的工具会漏进 chat 会话'
    presetLog(logger, `[chat-preset] ${reason}`)
    // 已装的 restriction 由 preset scope 的 ctx effect 持有：这里抛错 ⇒ 行失败 ⇒ 整代 scope 释放。
    throw new SyncError(CHAT_ERROR_CODES.DENY_FAILED, `chat 模式工具遮蔽失败：${reason}`, {
      preset: CHAT_PRESET_ID,
      reason: 'preset-listener-unavailable',
    })
  }

  const onChange = (): void => {
    if (disposed) return
    // 读不到或装不上都直接抛：`tools/change` 是同步 emit，抛错会传回触发这次注册的调用方。
    installDelta(readPresetRegisteredNames(tools, options, logger))
  }
  const rawListenerDisposer = on.call(host, 'tools/change', onChange)
  if (typeof rawListenerDisposer === 'function') {
    listenerDisposers.push(rawListenerDisposer as () => void)
  } else if (
    rawListenerDisposer !== null &&
    typeof rawListenerDisposer === 'object' &&
    typeof (rawListenerDisposer as { dispose?: unknown }).dispose === 'function'
  ) {
    const target = rawListenerDisposer as { dispose(): unknown }
    listenerDisposers.push(() => {
      target.dispose()
    })
  }

  const handle: ChatToolPresetMaskHandle = {
    allow,
    get denied(): readonly string[] {
      return [...denied]
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      // 先摘监听器（不再接新变更），再逆序撤销 restriction。
      for (const release of listenerDisposers.reverse()) {
        try {
          release()
        } catch (error) {
          presetLog(logger, `[chat-preset] 撤销 tools/change 监听器失败：${messageOf(error)}`)
        }
      }
      listenerDisposers.length = 0
      for (const release of restrictors.reverse()) {
        try {
          release()
        } catch (error) {
          presetLog(logger, `[chat-preset] 撤销 preset 掩码失败：${messageOf(error)}`)
        }
      }
      restrictors.length = 0
    },
  }
  return handle
}

/**
 * Cordis 函数插件入口（`cordis.patch.yml` 的 `chat-tool-guard` 行 `import()` 的就是这个模块）。
 *
 * 顺序固定：**先**装 preset scope 掩码（主路径，视图求值时必然生效），**再**注册
 * `agent/created` 监听器（per-agent 兜底）。掩码失败必须发生在注册监听器之前——否则会留下
 * "监听器装上了、掩码没装上"的窗口，那正是这一版要堵的洞。全程同步。
 *
 * @param ctx - preset scope 的 ctx（`inject = ['tools']` 保证 apply 时 tools 已就绪）。
 */
export function apply(ctx: ChatToolGuardContext): void {
  installChatToolPresetMask(ctx)
  installChatToolGuard(ctx)
}
