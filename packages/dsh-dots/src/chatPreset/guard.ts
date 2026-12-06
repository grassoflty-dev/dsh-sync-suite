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
 * ## 为什么挂在 `agent/created` 上
 *
 * - 它是 **serial** 派发（`<ASAR>/dsh-agent/src/index.ts:551-573`；事件签名
 *   `dsh-agent/src/runtime-types.ts:291`），监听器 reject 会让 `announce()` 抛错、`agents.create()`
 *   失败——也就是**会话根本建不起来**。这正是"宁可不建会话，也不建一个没隔离的会话"。
 * - 它对 **create 与 resume 都发**（`SessionStartSource`：`runtime-types.ts:152`；resume 走同一条
 *   `announce`，`dsh-api-session-controller/src/agent.ts:298-318`），所以进程重启后恢复的 chat 会话
 *   也会被重新遮蔽——否则"重启一次就恢复全量工具"就是一条静默的降级路径。
 * - 掩码挂在 **agent 自己的 scope** 上：`agent.ctx` 就是 `createScope(loopCtx, this)` 的 scoped ctx
 *   （`<ASAR>/dsh-agent-loop/src/agent.ts:148-149`），scope key 恰是 agent 对象本身；`restrict` 的
 *   effect 由该 ctx 持有（`dsh-scope/src/store.ts:226-266`），agent 卸载时自动解除。
 * - 可见集断言也按 agent 作用域取：DSH 自己的 system-prompt 装配就是
 *   `assembleContextFor(agent)` → `{ agent, scope: agent }`（`dsh-agent/src/dispatch.ts:174-175`），
 *   `dsh-tools` 的 `definitions(scope)`/`resolve(agent)` 用的是同一个 key。
 *
 * ## 失败语义（fail-closed，三层，全部拒绝而不是降级）
 *
 * 1. 这一行自己起不来（宿主 ctx 没有 `on()`、模块解析不到）→ preset `broken`
 *    （`dsh-agent-preset-registry/src/index.ts:248-264` 的 `retain()` 抛 `agent-preset/invalid`）→
 *    **新 chat 会话建不起来**，roster 里能看到原因；
 * 2. 会话装配时安装失败（读不到注册表 / 可见集 / 多出工具 / `restrict` 抛错）→ 监听器 reject →
 *    `agent/created` 抛错 → **本次会话创建失败**（`adopt.ts` 侧报冻结码，绝不假装建好）；
 * 3. 反算与断言由 `./isolate.ts` 负责，本模块**不捕获**它的任何异常：
 *    绝不把"没隔离成功"吞成"看起来建好了"。
 *
 * 注：`deny` 仍是运行期反算（`computeDeny`），本模块不引入任何静态名单。
 */
import { CHAT_ERROR_CODES, SyncError } from '../engine/errors.js'
import { CHAT_PRESET_ID } from './ids.js'
import { installChatToolDeny } from './isolate.js'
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

/** 装配行自己的 ctx：只需要 `on()`（真实宿主还有 logger 等一切 ctx 能力）。 */
export interface ChatToolGuardContext {
  on?(name: 'agent/created', listener: (payload: AgentCreatedPayload) => unknown): unknown
  logger?: GuardLoggerLike
}

/** `installChatToolGuard` / `guardChatAgent` 的可选参数（测试注入用）。 */
export interface ChatToolGuardOptions {
  /** 覆盖日志口（默认用装配行 / agent 的 logger）。 */
  logger?: GuardLoggerLike
  /** 透传给 `installChatToolDeny`（白名单覆盖 / 注册表读取覆盖）。 */
  install?: InstallChatToolDenyOptions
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
  const listener = (payload: AgentCreatedPayload): Promise<void> => {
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

/**
 * Cordis 函数插件入口（`cordis.patch.yml` 的 `chat-tool-guard` 行 `import()` 的就是这个模块）。
 *
 * 只做一件事：注册 `agent/created` 监听器。安装失败在**每一场会话装配时**抛（fail-closed），
 * 不在这里连一次全局掩码。
 *
 * @param ctx - preset scope 的 ctx。
 */
export function apply(ctx: ChatToolGuardContext): void {
  installChatToolGuard(ctx)
}
