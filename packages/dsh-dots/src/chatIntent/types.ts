/**
 * b74 / mod-plugin-chat-intent-tools：`chat.intent` 能力契约与聊天意图工具的类型/常量。
 *
 * 本模块纯声明、零 I/O。插件侧只经文件信箱调用嵌入式宿主注册的 `chat.intent`
 * 能力；所有校验、授权与写入由平板应用负责，插件绝不接触共享仓库路径。
 */

/** 宿主能力名（冻结契约；应用侧注册同名 capability）。 */
export const CHAT_INTENT_CAPABILITY = 'chat.intent'

/** 意图幂等键格式：`ci-` + 16 位小写十六进制。 */
export const INTENT_ID_PATTERN_TEXT = '^ci-[0-9a-f]{16}$'
/** 目标会话格式：`tab-` + 16 位小写十六进制。 */
export const SESSION_ID_PATTERN_TEXT = '^tab-[0-9a-f]{16}$'

/** 与上面字符串逐字一致的校验正则（不带 g，避免 lastIndex 翻转）。 */
export const INTENT_ID_PATTERN: RegExp = /^ci-[0-9a-f]{16}$/
export const INTENT_SESSION_ID_PATTERN: RegExp = /^tab-[0-9a-f]{16}$/

/** 桥不可用时的固定错误码与固定中文消息（不得把宿主原始路径/提示透出）。 */
export const BRIDGE_UNAVAILABLE_CODE = 'E_INTENT_BRIDGE_UNAVAILABLE'
export const BRIDGE_UNAVAILABLE_MESSAGE = '本机 DSH 与平板应用桥当前不可用'

/**
 * 应用侧 `chat.intent` 的非致命日志警告（冻结定值）。
 * 必须与应用 `entry/src/main/ets/model/chatIntent.ts` 的 `INTENT_JOURNAL_WARNING` 逐字一致；
 * 插件只透传与它完全相等的字符串，且由守卫测试核对 app 源码。
 */
export const INTENT_JOURNAL_WARNING =
  '意图已写入，但本机幂等记录没有写成；重试同一请求可能再写一次'

/**
 * 能力级失败码的兜底中文文案：仅当应用返回的 message 缺失、为空或含路径/URL 等
 * 不可安全展示内容时使用，绝不把宿主原始文本或路径带到模型面前。
 */
export const INTENT_ERROR_FALLBACK: Readonly<Record<string, string>> = {
  E_INTENT_BAD_ARGS: '意图参数无效',
  E_INTENT_TARGET_UNKNOWN: '目标电脑不存在',
  E_INTENT_TARGET_NOT_PAIRED: '目标电脑尚未配对',
  E_INTENT_NOT_GRANTED: '目标电脑未授权该操作',
  E_INTENT_SESSION_UNKNOWN: '目标会话不存在',
  E_INTENT_SESSION_NOT_DOTS: '目标会话不是 Dots 会话',
  E_INTENT_ID_REUSED: '同一个 intentId 被用于不同的意图内容',
  E_INTENT_JOURNAL_UNAVAILABLE: '意图记录暂时不可读',
  E_INTENT_BUSY: '应用正忙，请稍后重试',
  E_INTENT_WRITE_FAILED: '写入意图失败',
  E_INTENT_BRIDGE_UNAVAILABLE: BRIDGE_UNAVAILABLE_MESSAGE,
}

/** 能力返回的 typed 错误体。 */
export interface IntentError {
  code: string
  message: string
}

/** 能力/工具的统一失败结果（渲染层只认真实错误码与消息）。 */
export interface IntentFailure {
  ok: false
  error: IntentError
}

/** `chat_status` 列表里的已配对电脑。 */
export interface IntentTarget {
  instanceId: string
  name: string
  canCreate: boolean
  canPrompt: boolean
}

/** 结果中回显的目标电脑（只含 id 与名称）。 */
export interface IntentTargetRef {
  instanceId: string
  name: string
}

/** `chat.intent` action=create 成功结果。 */
export interface ChatIntentCreateResult {
  ok: true
  action: 'create'
  intentId: string
  target: IntentTargetRef
  declarationId: string
  accepted: true
  /** 仅当应用返回与 `INTENT_JOURNAL_WARNING` 逐字一致时出现（幂等日志没写成）。 */
  journalWarning?: string
}

/** `chat.intent` action=prompt 成功结果。 */
export interface ChatIntentPromptResult {
  ok: true
  action: 'prompt'
  intentId: string
  target: IntentTargetRef
  promptId: string
  sessionId: string
  accepted: true
  /** 仅当应用返回与 `INTENT_JOURNAL_WARNING` 逐字一致时出现（幂等日志没写成）。 */
  journalWarning?: string
}

/** `chat.intent` action=status（无 intentId）结果。 */
export interface ChatIntentTargetsResult {
  ok: true
  action: 'status'
  targets: IntentTarget[]
  recent: Record<string, unknown>[]
}

/** `chat.intent` action=status（带 intentId）结果：只回报证据，不推断失败。 */
export interface ChatIntentStatusResult {
  ok: true
  action: 'status'
  intentId: string
  intentKind: 'create' | 'prompt'
  target: IntentTargetRef
  accepted: true
  declarationId?: string
  published?: boolean
  promptId?: string
  sessionId?: string
  acked?: boolean
  delivered?: boolean
  transcribed?: boolean
}

/** 模型渲染结果：与宿主 tools 服务 `output.render` 同形状。 */
export interface ToolRenderBlock {
  type: 'text'
  text: string
}

/** 与 `src/schedule/tools.ts` 相同的原始工具定义形状（不依赖宿主包）。 */
export interface ChatIntentToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: unknown, value: unknown) => ToolRenderBlock[]
  }
  timeoutMs: number
  execute: (args: unknown) => Promise<unknown>
}

/** 宿主 `tools` 服务的最小形状（`ctx.tools.register` 必须保留接收者以绑定 scope）。 */
export interface ToolsServiceLike {
  register(definition: ChatIntentToolDefinition): unknown
}

/** preset 行装配 ctx（真实宿主里是 dots preset scope 的 ctx）。 */
export interface ChatIntentPluginContext {
  tools?: ToolsServiceLike
  effect?: (effect: () => (() => void) | void, label?: string) => unknown
}

/** 信箱层抛出的结构化桥不可用错误（不外泄路径/宿主原文）。 */
export class IntentBridgeError extends Error {
  readonly code: string = BRIDGE_UNAVAILABLE_CODE
  readonly reason: 'unavailable' | 'timeout' | 'rejected' | 'malformed'

  constructor(reason: 'unavailable' | 'timeout' | 'rejected' | 'malformed', message: string) {
    super(message)
    this.name = 'IntentBridgeError'
    this.reason = reason
  }
}
