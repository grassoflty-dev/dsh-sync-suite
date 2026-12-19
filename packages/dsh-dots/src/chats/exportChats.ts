/**
 * 会话导出：本机 zstd 会话 → 共享仓库里的明文 `chats/<id>/{session.jsonl,meta.json}` + `chats/index.jsonl`。
 *
 * 诚实告知（常驻声明，不是对话框）：会话正文会像日程一样自动同步到云端仓库，以明文 JSONL 保存并进入 Git 历史，无法抹除。
 * 隐私过滤只打码凭据与绝对路径，并不改变「正文入仓」这一事实；告知文案不得软化成「备份 / 加密保存 / 仅本地可见」。
 *
 * 三个职责严格分开，别混：
 *   1. `buildChatExport`：**纯函数**（除读时间外无 IO）。隐私过滤 + 逐行校验 + 生成 meta；
 *   2. `uploadChats`：只做「落盘 + 每个会话一个 commit + 一次 push」。push 失败**不抛**、
 *      不删已写文件（`docs/CHAT-SYNC.md` §4：本地文件原样保留，下次可重试）；
 *   3. `readChatIndex`：只读 `chats/index.jsonl`，给 `chatExportStatus` 用。
 *
 * **发布出去的是只读视图的投影，不是原始事件流**（`session.jsonl` 是给只读客户端看的视图，不是会话本身）。
 * 每条事件按字段级 allow-list 重建（`publishableEventOf()`，见下面的表），客户端读不到的东西一律不发：
 *
 * | 事件类型 | 发什么 | 为什么丢弃其余字段 |
 * | --- | --- | --- |
 * | `session`（首行 header，DSH 自己的身份行） | 原样（L2 脱敏后；**只发第一条**，重复的 `session` 行丢弃） | 平板 `sessionPresetOf` 要靠 `agentPreset` 做准入；没有 header 行，会话会从列表里消失 |
 * | `session/title` | 只留 `data.title` | 标题的展示镜像（`meta.title` 已有一份），其余字段没有读者 |
 * | `user/message` | `role` + 正文 `text` 块；**只有**两种形状发布：① `source` 缺失（`undefined` / `null` / 非对象）；② `source` 是**非数组对象**且 `kind` 是字符串、`trim()` 后逐字等于白名单名（`user`）。数组（含 `[]` / `[{kind:"user"}]`）、空对象、非字符串 `kind`、其它 kind 一律丢弃（fail-closed）。字符串正文 / 旧 `data.text` 都归一化成 text 块。另（b60）：门通过且源是 `{kind:"user", rpcId:<非空字符串>}` 时额外发布 `source:{kind:"user", rpcId:<逐字>}`（关联键，其余源字段不抄）；门通过但无可信 rpcId 时不带 `source` 键，与旧形状逐字节一致 | `source.kind` 是合成来源（`runtime-context` / `skill-catalog` / `agent-instructions` … 普查到 19 种），不是用户说的话；数组没有可判的 `kind`，不能当「没有标记」放行；`rpcId` 是宿主逐字抄入的投递 promptId，只作本地气泡退场关联，不含正文 |
 * | `assistant/message` | `data.message.content` 里的 `text` 块 | `reasoning` 块、`stream`、`source.replayState`、`usage` 是内部推理与实现细节 |
 * | `tool/call` | 只留 `data.name` | 参数与输出常含命令、绝对路径、大段文件内容；列表只渲染一行工具名 |
 * | `agent-preset/selected` | 只留 `data.agentPreset` | 平板 `sessionPresetOf` 用它覆盖创建时的 preset（切过 preset 的会话） |
 * | 其它全部：`system/message`、`developer/message`、`request/header`（7.5 KB 内部工具 JSON schema）、`request/context`、`tool/result`、`usage`、`turn/*`、`step/*`、`permission/*`、`sandbox/*`、`approval/*`、`agent/inbox/spliced`、`session/end-seed` … | 不发 | 完整系统提示词、内部工具定义、运行期上下文、私有推理都不属于「用户能看到的对话」 |
 *
 * header 行是 DSH 自己的身份行：按解析结果**原样发布**（不做字段白名单），但**只发第一条**——
 * 平板 `sessionPresetOf` 是逐行后者覆盖前者，第二个 header 能把 dots 会话改出列表。
 *
 * 这改变的是**从现在起**写进仓库的字节：已经发布出去的旧行仍然留在 Git 历史里，删不掉
 * （下面「正文入仓」的诚实告知因此照样成立，一个字都不能软化）。`meta.messageCount` 只数
 * 已发布的 `user/message` + `assistant/message` 行，`meta.sha256` 是最终过滤后文本的哈希。
 *
 * 隐私（`docs/CHAT-SYNC.md` §7 三处调用点，这里是插件侧的三层）：
 *   L1 `redactSecrets()`：`sk-…` / `Bearer …` / `Basic …` / `token=` / `ghp_…` 打码成 `sk-***`；
 *   L2 `scrubAbsolutePathsDeep()`：递归只处理 **string 值**，把 `C:\…`、`/Users/…`、`/home/…`、
 *      `\\server\share`、`file://…` 整段换成 `<redacted-path>`，并计数（`meta.redactions`）；
 *      allow-list 投影在 L2 之前完成，所以 L2 只作用在**即将发布**的字段上（被丢弃的行不产生计数，
 *      也不参与 `sha256`）；
 *   L3 `scanForLeaks()`：写盘前对最终 JSONL 文本做静态扫描，命中即 fail-closed 整会话跳过。
 *
 * 注意：`redactSecrets` 在本包里**没有** engine 侧实现（`src/engine/secrets.ts` 只有结构化的
 * `stripSecretsDeep`，且本轮禁止修改 `src/engine/**`），所以按 App 侧
 * `apps/arkui-schedule/entry/src/main/ets/model/syncError.ts:84` 的同一套规则在下面**逐字复刻**。
 * 规则集必须与 App 侧保持一致，否则同一段文本在两端会得到不同结果。
 */
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  ChatExport,
  ChatExportMeta,
  ChatExportErrorCode,
  ChatGitRepoLike,
  ChatIndexEntry,
  ChatIndexSnapshot,
  ChatSessionSource,
  ChatUploadResult,
  LocalSessionInfo,
  SessionEvent,
  SessionHeader,
} from './types.js'
import { firstUserTextOf, latestTitleOf, modelOf } from './readSessions.js'
import { foldChatIndex } from './foldChatIndex.js'

/** 共享命名空间（不是 `devices/<id>/`，见 `docs/CHAT-SYNC.md` §2）。 */
export const CHATS_DIR = 'chats'
/** 只追加的列表页索引。 */
export const INDEX_FILE_NAME = 'index.jsonl'
/** 明文会话文件（App 无需 zstd 解帧即可读）。 */
export const SESSION_JSONL_NAME = 'session.jsonl'
export const META_JSON_NAME = 'meta.json'
export const CHAT_SCHEMA_VERSION = 1
/** 绝对路径的替换占位符（`docs/CHAT-SYNC.md` §7）。 */
export const REDACTED_PATH = '<redacted-path>'
/** 标题降级时取首条 user 文本的前 N 字。 */
const TITLE_FALLBACK_CHARS = 40
/** meta.title 上限（防御性：标题可能是一整段话）。 */
const MAX_TITLE_CHARS = 200
/** 索引行投影的字段（`docs/CHAT-SYNC.md` §2.4，多一个都不写）。 */
const INDEX_FIELDS = ['id', 'title', 'updatedAt', 'messageCount', 'sha256'] as const

/**
 * mod-plugin-chat-export-auto：**每轮最多发布 50 个 chat 会话的安全上限**。
 * 它是上限，不是选择窗口——绝不能按「最近 50 个」挑会话，否则会把 work 会话发出去。
 * 选择只认唯一白名单谓词 `isPublishablePresetHeader()`：preset 字面量恰在
 * `PUBLISHABLE_PRESET_IDS` 里的会话才是可发布的（chat / dots），
 * 零轮（刚创建）的会话也要发布（Lead 2026-11-28 裁决）。
 * 本机 readSessions 可见的 888 个规范会话全部是 `agentPreset:'standard'`（work），
 * 因此今天实际会发布 0 个；50 只是防御性天花板，保证将来真有可发布会话时
 * 单轮字节/时间仍有界，且远低于 `PUSH_TIMEOUT_MS = 120_000` 的推送纪律。
 *
 * 残余风险（照实记录，不在本 lane 关闭）：零轮的已发布会话尚未被 `agentPresets.select`
 * 锁定，只有产生过一轮的会话才锁定，因此它理论上仍可被重新选成别的 preset。
 * 本模块只读会话首行 header，**从不写、也不提供任何修改 preset 的 API**。
 */
export const CHAT_EXPORT_PER_RUN_CAP = 50

/**
 * 每轮导出阶段的硬时间上限（毫秒），只覆盖解码 + 哈希 + 写盘，不含网络。
 * 20 s 远小于 `PUSH_TIMEOUT_MS = 120_000`；触顶时只在会话边界停下，
 * 已写文件与已追加的索引行保留，随后仍由周期统一提交一次、推送一次。
 */
export const AUTO_EXPORT_PHASE_TIMEOUT_MS = 20_000

/**
 * 产品裁决（2026-11-28，三种会话形态）：可静默发布的 preset 白名单只有两项。
 *   - `'chat'`：我们的 chat 入口创建（preset `chat`），只做对话；
 *   - `'dots'`：我们的 dots 入口创建（preset `dots`），对话之外还有调整日程 / 定时任务 /
 *     远程控制访问远程 DSH 的能力。
 * DSH 自己 UI（preset `standard`）创建的 work 会话**只留本地、永不发布**。
 *
 * 这是 allow-list 精确全等，不是包含 / 前缀 / 大小写匹配；来源只有会话首行 header。
 * `standard` / `null` / `undefined` / 空串 / 非字符串 / 未知 id 一律 fail-closed 为 work。
 * 两份字面量只在这里出现一次；选择处与变更门控共用下面的同一个谓词，绝不各写一份成员判断。
 * 零轮会话也要发布：刚建好时本就没有轮次，用户期望它出现在平板上。
 *
 * P2-4：`Object.freeze(new Set(...))` 只是容器本身冻结，`set.add()` 仍能改内容，不是真不可变。
 * 这里换成冻结数组 + `includes`：数组冻结后没有可调用的增删成员方法，成员关系逐字节固定。
 */
export const PUBLISHABLE_PRESET_IDS: readonly string[] = Object.freeze(['chat', 'dots'] as string[])

/**
 * 唯一的发布白名单谓词：两个调用点（选择 + 变更门控）都调它。
 * 先挡非对象 header，再挡非字符串 preset，最后才做一次 allow-list 成员判断。
 */
export function isPublishablePresetHeader(header: SessionHeader | null | undefined): boolean {
  if (header === null || header === undefined || typeof header !== 'object') return false
  const preset: unknown = header.agentPreset
  if (typeof preset !== 'string') return false
  return PUBLISHABLE_PRESET_IDS.includes(preset)
}

/**
 * b77 修复：有效 preset（rc.3 语义）。
 *
 * rc.3 的 `header.agentPreset` 只是**创建时的默认值**（UI 空白会话一般是 `standard`）；
 * 用户在新会话预设 chip 上选的 preset 记在后续 `agent-preset/selected` 事件（`data.agentPreset`）。
 * 宿主在会话开始后拒绝再切换 preset（`agent-preset/locked`），因此最后一条选择就是整个会话的组成。
 * 扫描顺序与 DSH 投影一致：header 初值 → 逐条 `agent-preset/selected` 覆盖；非字符串 → 视为 null。
 * 旧实现只看 header，把 UI 建的所有 chat/dots 会话都当成 work 跳过（永不发布）。
 */
export function effectivePresetOf(header: SessionHeader | null | undefined, events: unknown): string | null {
  let effective: unknown = header !== null && header !== undefined && typeof header === 'object'
    ? (header as { agentPreset?: unknown }).agentPreset
    : null
  if (Array.isArray(events)) {
    for (const raw of events) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
      const event = raw as Record<string, unknown>
      if (event.type !== 'agent-preset/selected') continue
      const data = event.data
      const preset = data !== null && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>).agentPreset
        : null
      effective = typeof preset === 'string' ? preset : null
    }
  }
  return typeof effective === 'string' ? effective : null
}

/** 有效 preset 的发布白名单判定（与 `isPublishablePresetHeader` 同一张表，不另写成员判断）。 */
export function isPublishablePreset(preset: string | null | undefined): boolean {
  return typeof preset === 'string' && PUBLISHABLE_PRESET_IDS.includes(preset)
}

/** 开始产生会话内容的事件类型：见到其中任一条后，宿主即拒绝再切 preset（agent-preset/locked）。 */
const COMPOSITION_START_TYPES: readonly string[] = Object.freeze([
  'turn/start', 'user/message', 'assistant/message', 'assistant/attempt', 'tool/call', 'step/start',
])

/**
 * b77：**内容开始前**生效的 preset（header 初值 → 其后的 agent-preset/selected，直到第一条内容/回合事件）。
 * 无内容事件（零轮会话）时等于最终有效 preset。
 */
export function initialPresetOf(header: SessionHeader | null | undefined, events: unknown): string | null {
  let current: unknown = header !== null && header !== undefined && typeof header === 'object'
    ? (header as { agentPreset?: unknown }).agentPreset
    : null
  if (Array.isArray(events)) {
    for (const raw of events) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
      const event = raw as Record<string, unknown>
      const type = typeof event.type === 'string' ? event.type : ''
      if (COMPOSITION_START_TYPES.includes(type)) break
      if (type !== 'agent-preset/selected') continue
      const data = event.data
      const preset = data !== null && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>).agentPreset
        : null
      current = typeof preset === 'string' ? preset : null
    }
  }
  return typeof current === 'string' ? current : null
}

/**
 * b77 发布预设门：**开始时的组成**与**最终有效 preset** 都必须在 `[chat, dots]` 白名单里。
 *
 * - 旧门只看 header（冻结 header）：但 rc.3 里 `header.agentPreset` 是创建时默认（standard），
 *   用户在预设 chip 选的 preset 记在 `agent-preset/selected` 事件 —— 旧门把所有 UI 新建的
 *   chat/dots 会话误判成 work 永不发布。
 * - 新门口径：`初始组成`（header 或第一条内容之前的选择）与 `最终有效 preset`（最后一条选择）
 *   都在白名单内才发布。`standard`（内容前未选）→ 永不发布；`standard` 先有内容再切 chat
 *   （宿主已锁、理论上不会发生）也不发布；`chat` 切 `dots` 仍可发布（有效 preset 是 dots）。
 */
export function presetGateAllows(header: SessionHeader | null | undefined, events: unknown): boolean {
  if (!isPublishablePreset(initialPresetOf(header, events))) return false
  return isPublishablePreset(effectivePresetOf(header, events))
}

/** 会话导出失败（fail-closed）：`code` 机器可读，`message` 只含原因，**不含正文/路径**。 */
export class ChatExportError extends Error {
  readonly code: ChatExportErrorCode

  constructor(code: ChatExportErrorCode, message: string) {
    super(message)
    this.name = 'ChatExportError'
    this.code = code
  }
}

/* -------------------------------------------------------------------------- */
/* L1：凭据打码（App 侧 syncError.ts:61 SECRET_PATTERNS 的逐字复刻）             */
/* -------------------------------------------------------------------------- */

/** 顺序敏感：先长前缀（Basic/Bearer/x-access-token），再裸 token 形态。 */
const SECRET_PATTERNS: RegExp[] = [
  /(Basic\s+)[A-Za-z0-9+/=._~-]{8,}/g,
  /(Bearer\s+)[A-Za-z0-9+/=._~-]{8,}/g,
  /(x-access-token:)[^\s"',;]+/g,
  /((?:token|secret|password|access_token|api[_-]?key|aiKey)=)[^\s"'&,;]+/gi,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
]

/**
 * 把凭据打码：保留「标识前缀」，其余替换成 `***`。
 * 与 App 侧 `redactSecrets()` 行为一致；非字符串/空值返回空串。
 */
export function redactSecrets(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) return ''
  let text = raw
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (matched: string, prefix: unknown): string => {
      if (typeof prefix !== 'string') return '***'
      return `${prefix}***`
    })
  }
  return text
}

/* -------------------------------------------------------------------------- */
/* L2：绝对路径替换（递归，只处理 string 值）                                    */
/* -------------------------------------------------------------------------- */

/**
 * 一个字符串值里所有「绝对路径样」的片段。
 *
 * 顺序要紧：先说 UNC（`\\server\share`）与 `file://`，再说盘符；
 * 盘符必须要求冒号前不是字母数字，否则 `https://x` 里的 `s://x` 会被误吞。
 */
const PATH_PATTERNS: RegExp[] = [
  /\\\\[A-Za-z0-9._$-]+\\[^\s"']*/g,
  /\bfile:\/\/[^\s"']*/gi,
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"']*/g,
  /\/Users\/[^\s"']*/g,
  /\/home\/[^\s"']*/g,
  /\/root\/[^\s"']*/g,
]

/** 单个字符串：替换所有绝对路径片段，返回新串与替换次数。 */
export function scrubAbsolutePaths(text: string): { text: string; count: number } {
  if (typeof text !== 'string' || text === '') return { text: typeof text === 'string' ? text : '', count: 0 }
  let result = text
  let count = 0
  for (const pattern of PATH_PATTERNS) {
    result = result.replace(pattern, (): string => {
      count += 1
      return REDACTED_PATH
    })
  }
  return { text: result, count }
}

/** 递归处理 JSON 树里的**每一个 string 值**（key 不动，数组/对象照走）。 */
export function scrubAbsolutePathsDeep(value: unknown): { value: unknown; count: number } {
  let count = 0
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const scrubbed = scrubAbsolutePaths(node)
      count += scrubbed.count
      return scrubbed.text
    }
    if (Array.isArray(node)) return node.map((item) => walk(item))
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) out[key] = walk(child)
      return out
    }
    return node
  }
  return { value: walk(value), count }
}

/* -------------------------------------------------------------------------- */
/* L3：写盘前的静态扫描（fail-closed）                                          */
/* -------------------------------------------------------------------------- */

/**
 * 命中即拒传的规则（`docs/CHAT-SYNC.md` §7 表格）。
 *
 * 注意匹配的是**最终 JSONL 文本**，所以 Windows 路径里的单个 `\` 在文本里是 `\\`；
 * 正则里的 `\\\\` 正好等于"文本里的两个反斜杠"。
 */
const LEAK_RULES: Array<{ name: string; re: RegExp }> = [
  { name: 'windows-user-path', re: /[A-Za-z]:\\\\+Users\\\\/i },
  { name: 'user-home-path', re: /\/home\/[^/\s"']+/ },
  { name: 'mac-user-path', re: /\/Users\/[^/\s"']+/ },
  { name: 'unc-user-path', re: /\\\\{2,}Users\\\\/i },
  { name: 'file-url', re: /\bfile:\/\//i },
  { name: 'api-key', re: /\bsk-[A-Za-z0-9_-]{8,}/ },
  { name: 'bearer-credential', re: /(?:Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{12,}/ },
  { name: 'gh-token', re: /\bgh[pousr]_[A-Za-z0-9]{16,}/ },
]

/** 返回命中的规则名（空数组 = 干净）。只用于 fail-closed，不用于展示。 */
export function scanForLeaks(text: string): string[] {
  const source = typeof text === 'string' ? text : ''
  const hits: string[] = []
  for (const rule of LEAK_RULES) {
    if (rule.re.test(source)) hits.push(rule.name)
  }
  return hits
}

/* -------------------------------------------------------------------------- */
/* 发布白名单：事件流 → 只读视图的投影                                          */
/* -------------------------------------------------------------------------- */

/**
 * 唯一允许出现在 `chats/<id>/session.jsonl` 里的事件类型（新增类型必须先接住再放行）。
 *
 * 只读客户端只有两个读者：`sessionPresetOf()` 读 `session` / `agent-preset/selected`，
 * `toMessages()` 读 `user/message` / `assistant/message` / `tool/call`；
 * `session/title` 只是标题镜像。没有登记的类型默认不可见，这是 fail-closed 的默认值。
 */
export const PUBLISHABLE_EVENT_TYPES: readonly string[] = Object.freeze([
  'session',
  'session/title',
  'user/message',
  'assistant/message',
  'tool/call',
  'agent-preset/selected',
] as string[])

/**
 * 唯一登记「真人写的 user 消息」的 `source.kind` 名字表。
 *
 * 真实数据普查（本机 2595 个会话）里 `user/message.source.kind` 有 19 种：
 * `user` / `time-context` / `schedule` / `subagent-settled` / `agent-message` /
 * `agent-instructions` / `skill-catalog` / `plugin` / `runtime-context` / …，只有 `user`
 * 是人打的字。**增加成员是刻意行为**：每个新成员都会变成可发布、平板可见的「我」的气泡，
 * 必须先确认它不是合成记录。
 * 与 `PUBLISHABLE_PRESET_IDS` 同一写法：冻结数组 + `includes`（`Set` 冻结后仍可 `add`）。
 */
export const USER_MESSAGE_SOURCE_ALLOW: readonly string[] = Object.freeze(['user'] as string[])

/**
 * 唯一的 user 消息来源谓词：`true` = 真人写的，可以发布。
 *
 * 合同（**导出侧与平板读侧逐字一致**：`apps/arkui-schedule/entry/src/main/ets/model/chatList.ts`
 * 的同名函数必须对同一输入给出同一答案，跨树对拍见
 * `apps/arkui-schedule/tools/test/chatSourceAllowlistParity.test.mjs`）：
 *   - `source` 缺失：`undefined` / `null` / **非对象**（字符串、数字、布尔…）⇒ `true`
 *     （旧形状没有来源标记，没有 `kind` 可判）；
 *   - **数组**（裸 `[]`、`[{kind:"user"}]`）⇒ `false`：数组不是「没有来源标记」，它没有任何可判的
 *     `kind`，fail-closed 丢弃（`Array.isArray` 曾在这里留过一个发布口子，已删除）；
 *   - 非数组对象但 `kind` 不是字符串（空对象 / `kind:null` / `kind:42` / `kind:['user']`）⇒ `false`；
 *   - `kind` trim 后必须**逐字**命中 `USER_MESSAGE_SOURCE_ALLOW`（大小写敏感，不做折叠）。
 *
 * 纯函数、不抛；成员判断只在这张表里做，别处不得再抄一份内联比较。
 */
export function isUserAuthoredSource(source: unknown): boolean {
  if (source === null || source === undefined) return true
  if (typeof source !== 'object') return true
  // 数组没有可判的 `kind`：不单独放行，落到下面「没有字符串 kind ⇒ false」的 fail-closed 分支。
  const kind = (source as Record<string, unknown>).kind
  if (typeof kind !== 'string') return false
  return USER_MESSAGE_SOURCE_ALLOW.includes(kind.trim())
}

/**
 * b60：唯一允许随已发布 user 行带出去的 `source` 形状——只有这一份投影能出门。
 *
 * 宿主把平板投递的 promptId 原样写进 `data.source.rpcId`（`kind:"user"`），它是
 * 「本地乐观气泡已在转录中落地」的关联键。发布条件（全部满足才发）：`source` 是非数组对象、
 * `kind` trim 后命中 `USER_MESSAGE_SOURCE_ALLOW`、`rpcId` 是 trim 后非空的字符串。
 * 发布形状恰为 `{ kind: "user", rpcId: <原文逐字> }`：`kind` 归一化成名字表里的成员，
 * `rpcId` 不 trim、不改写；其余源字段（`principal` 等）一个不抄。其余任何形状
 * （旧形状缺失 / 非对象 / 数组、缺 `rpcId`、非字符串或空白 `rpcId`、合成 kind）
 * 一律返回 `undefined` ⇒ 已发布行不带 `source` 键，与今日逐字节一致。
 * 注意与 `isUserAuthoredSource()` 的分工：后者判「整行能否发布」（旧形状放行），
 * 本函数判「发布时能否额外携带关联键」（旧形状永不携带）。
 */
function publishableUserSourceOf(source: unknown): { kind: 'user'; rpcId: string } | undefined {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return undefined
  const record = source as Record<string, unknown>
  const kind = record.kind
  if (typeof kind !== 'string' || !USER_MESSAGE_SOURCE_ALLOW.includes(kind.trim())) return undefined
  const rpcId = record.rpcId
  if (typeof rpcId !== 'string' || rpcId.trim() === '') return undefined
  return { kind: 'user', rpcId }
}

/** 取 `data`：必须是普通对象，其它形状（缺失 / 数组 / 标量）按空对象处理，不抛。 */
function publishDataOf(event: Record<string, unknown>): Record<string, unknown> {
  const data = event.data
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
}

/**
 * 只挑**非空** `{ type:"text", text }` 块。重建时**不复制**任何其它块键，
 * 于是推理 / 图片 / 工具块自然消失，不会因为顺手 spread 又漏出去。
 *
 * 空串 text 也算「没有正文」：平板 `contentText` 不渲染它，发布了只会白白计入 `messageCount`。
 */
function textBlocksOf(content: unknown): Array<{ type: 'text'; text: string }> {
  const blocks: Array<{ type: 'text'; text: string }> = []
  if (!Array.isArray(content)) return blocks
  for (const block of content) {
    if (block === null || typeof block !== 'object' || Array.isArray(block)) continue
    const record = block as Record<string, unknown>
    if (record.type !== 'text' || typeof record.text !== 'string' || record.text === '') continue
    blocks.push({ type: 'text', text: record.text })
  }
  return blocks
}

/**
 * 把一条已解析的事件投影成「只读视图能消费的形状」；`null` = 整行不发布。
 *
 * 纯函数、不抛：未知/未登记类型静默丢弃（不是坏行，不算错误），所以将来新增的事件类型
 * 默认进不了共享仓库，直到有人显式改这张 allow-list 并在平板侧接住。
 * 被丢弃的内容包括：完整系统提示词、合成 user 记录（`source.kind` 不在 `USER_MESSAGE_SOURCE_ALLOW`）、
 * 私有推理（含 `stream` 里的 `reasoning-chunks` 与 `replayState.blocks`）、工具 JSON schema、
 * `tool/result` 正文、`usage`、`turn/*` / `step/*` / `agent/inbox/spliced` / `permission/*` 等内部记录。
 */
export function publishableEventOf(parsed: unknown): Record<string, unknown> | null {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const event = parsed as Record<string, unknown>
  const type = typeof event.type === 'string' ? event.type : ''
  // 未登记类型在这里就退出：新增事件类型默认不可见（fail-closed），不靠下面的分支兜底。
  if (!PUBLISHABLE_EVENT_TYPES.includes(type)) return null
  const data = publishDataOf(event)
  // header 是 DSH 自己的身份行：按解析结果原样发布（平板 `sessionPresetOf` 读 agentPreset），
  // 这里**不做字段白名单**——L3 的 key-borne 路径检测依赖 header 原样进最终文本；重复 header
  // 由 `buildChatExport` 的循环只放行第一条。
  if (type === 'session') return event
  // 其余五种只重建白名单字段：`seq` / `time` 保留（平板据此排时间），其它键一个不抄。
  const base: Record<string, unknown> = { type, seq: event.seq, time: event.time }
  if (type === 'session/title') {
    const title = data.title
    if (typeof title !== 'string' || title === '') return null
    return { ...base, data: { title } }
  }
  if (type === 'agent-preset/selected') {
    const preset = data.agentPreset
    if (typeof preset !== 'string') return null
    return { ...base, data: { agentPreset: preset } }
  }
  if (type === 'user/message') {
    // 合成记录不是用户说的话：整行丢弃 ⇒ 标题降级也绝不会挑到它。
    // 判定走唯一谓词 + 名字表（`isUserAuthoredSource` / `USER_MESSAGE_SOURCE_ALLOW`），
    // 这里不再写第二份内联比较：`runtime-context` 黑名单挡不住将来新增的合成 kind。
    if (!isUserAuthoredSource(data.source)) return null
    const role = typeof data.role === 'string' ? data.role : undefined
    // b60：门通过后，若源是 `{kind:"user", rpcId}` 形状才额外带关联键；其余形状不带 `source` 键（逐字同今日）。
    const publishedSource = publishableUserSourceOf(data.source)
    const content = data.content
    if (typeof content === 'string') {
      if (content === '') return null
      // 字符串正文与块数组归一化成同一种发布形状（平板两种都认，块数组才是合同形状）。
      return { ...base, data: { role, content: [{ type: 'text', text: content }], ...(publishedSource ? { source: publishedSource } : {}) } }
    }
    if (content === undefined) {
      // 旧形状 / 平板自造事件：正文放在 `data.text` 而不是 `data.content`。
      // 只接受非空字符串并统一重建成 text 块（绝不发布 `text` 键）；这是常见夹具的唯一正文来源。
      const legacyText = data.text
      if (typeof legacyText === 'string' && legacyText !== '') {
        return { ...base, data: { role, content: [{ type: 'text', text: legacyText }], ...(publishedSource ? { source: publishedSource } : {}) } }
      }
      return null
    }
    const blocks = textBlocksOf(content)
    if (blocks.length === 0) return null
    return { ...base, data: { role, content: blocks, ...(publishedSource ? { source: publishedSource } : {}) } }
  }
  if (type === 'assistant/message') {
    // content 优先取 `data.message.content`，旧版本直接给 `data.content`。
    const message = data.message
    const content =
      message !== null && typeof message === 'object' && !Array.isArray(message) && 'content' in message
        ? (message as Record<string, unknown>).content
        : data.content
    // 字符串正文（平板 `contentText` 的 string 分支认）同样归一化成 text 块，不再整行丢弃；
    // 空串仍然没有可渲染正文 ⇒ 整行丢弃。
    if (typeof content === 'string') {
      if (content === '') return null
      return { ...base, data: { message: { role: 'assistant', content: [{ type: 'text', text: content }] } } }
    }
    const blocks = textBlocksOf(content)
    // 只有推理 / 工具调用的步骤没有可渲染正文：整行丢弃（不占 messageCount，也不进 L3）。
    if (blocks.length === 0) return null
    return { ...base, data: { message: { role: 'assistant', content: blocks } } }
  }
  if (type === 'tool/call') {
    const name = data.name
    return { ...base, data: typeof name === 'string' ? { name } : {} }
  }
  return null
}

/* -------------------------------------------------------------------------- */
/* 小工具                                                                      */
/* -------------------------------------------------------------------------- */

/** 同时认 `/` 与 `\` 的 basename（`path.basename` 在 POSIX 上认不出 `C:\a\b`）。 */
export function workspaceNameOf(cwd: unknown): string {
  if (typeof cwd !== 'string') return ''
  const parts = cwd.split(/[\\/]+/).filter((item) => item !== '')
  return parts.length === 0 ? '' : parts[parts.length - 1]!
}

function toIso(millis: unknown): string {
  if (typeof millis === 'number' && Number.isFinite(millis) && millis >= 0) {
    const date = new Date(millis)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return ''
}

/** 会话 id 会直接做目录名：只允许安全字符，挡住 `..` / 分隔符 / 冒号。 */
function assertSafeSessionId(id: string): void {
  if (id === '' || id.length > 200) throw new ChatExportError('bad-session-id', '会话 id 为空或过长')
  if (!/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..') {
    throw new ChatExportError('bad-session-id', '会话 id 含不安全字符，拒绝写进路径')
  }
}

/** 标题清洗：先打码凭据、再替换路径、最后截断（都不含正文以外的副作用）。 */
function cleanTitle(raw: string): string {
  const redacted = redactSecrets(raw)
  const scrubbed = scrubAbsolutePaths(redacted)
  const collapsed = scrubbed.text.replace(/\s+/g, ' ').trim()
  return collapsed.length <= MAX_TITLE_CHARS ? collapsed : `${collapsed.slice(0, MAX_TITLE_CHARS)}…`
}

/* -------------------------------------------------------------------------- */
/* buildChatExport                                                             */
/* -------------------------------------------------------------------------- */

export interface BuildChatExportOptions {
  /** 最后写者（`^[a-z0-9][a-z0-9-]{0,31}$`），写进 `meta.deviceId`。 */
  deviceId: string
  /** 注入时钟（测试用）；缺省 `new Date()`。 */
  now?: Date
  /** 显式覆盖标题（缺省按 header → session/title → 首条 user → sessionId 的顺序降级）。 */
  title?: string
}

/**
 * 构造一次导出的内存结果：`{ dir, id, meta, jsonl }`。
 *
 * 产物是**只读视图的投影**（`publishableEventOf()` 的字段级 allow-list），不是原样事件流：
 * 完整系统提示词、合成 user 记录（`source.kind` 不在 `USER_MESSAGE_SOURCE_ALLOW`）、私有推理、
 * 工具 JSON schema / 参数 / 输出、
 * `usage`、`turn/*`、`step/*` 等一律不发（逐类原因见文件头那张表）。
 *
 * fail-closed 清单（任何一条命中都**抛** `ChatExportError`，调用方据此跳过整会话并记原因）：
 *   - 明文为空（空会话）；
 *   - 有坏行（`session.badLines > 0`）；
 *   - 帧被截断 / 尾撕裂（`session.truncated`，`docs/CHAT-SYNC.md` §2.3「半行拒绝上传」）；
 *   - 没有 header（`type:"session"` 缺失）；
 *   - 脱敏后仍扫描出绝对路径/凭据（L3 兜底，扫的是最终要写盘的文本）。
 *
 * 输出约束：`jsonl` 每行是投影对象的 `JSON.stringify` 紧凑单行（键序固定），LF 结尾。
 * `meta.messageCount` = 已发布的 `user/message` + `assistant/message` 行数（合成记录与
 * 纯推理步骤都不数）；`meta.sha256` = 最终过滤后文本的 sha256（被丢弃的行不参与哈希）。
 * 已经发布过旧版原样转录的仓库：本函数只改**今后**写入的字节，历史里的旧行不会被删除。
 */
export function buildChatExport(
  info: LocalSessionInfo,
  session: ChatSessionSource,
  options: BuildChatExportOptions,
): ChatExport {
  if (session === null || typeof session !== 'object') {
    throw new ChatExportError('empty-session', '会话内容为空')
  }
  if (typeof session.rawJsonl !== 'string' || session.rawJsonl === '') {
    throw new ChatExportError('empty-session', '会话明文为空（没有可导出的行）')
  }
  if ((session.badLines ?? 0) > 0) {
    throw new ChatExportError('bad-jsonl', `会话明文含 ${session.badLines} 行坏 JSON，整会话跳过`)
  }
  if (session.truncated === true) {
    throw new ChatExportError('truncated-session', '会话文件尾部不完整（zstd 帧被截断或末行撕裂），整会话跳过')
  }
  if (session.header === null || session.header === undefined) {
    throw new ChatExportError('missing-header', '会话缺少 type="session" 的 header 行，整会话跳过')
  }

  const header = session.header
  const headerId = typeof header.id === 'string' && header.id.trim() !== '' ? header.id.trim() : ''
  const sessionId = headerId !== '' ? headerId : info.sessionId
  assertSafeSessionId(sessionId)

  const now = options.now ?? new Date()
  const updatedAt = Number.isNaN(now.getTime()) ? new Date().toISOString() : now.toISOString()
  const headerCreatedAt = toIso(header.createdAt)
  const fileMtime = toIso(info.mtime)
  const createdAt = headerCreatedAt !== '' ? headerCreatedAt : fileMtime !== '' ? fileMtime : updatedAt

  const rawEvents = Array.isArray(session.events) ? session.events : []
  /* 已发布的事件（投影后的形状）：标题降级只认这份，合成记录永远进不了标题。 */
  const publishedEvents: SessionEvent[] = []

  /* L1 + 逐行 JSON.parse 校验 + allow-list 投影 + L2，一次遍历完成。 */
  const redacted = redactSecrets(session.rawJsonl)
  const rawLines = redacted.split('\n')
  const out: string[] = []
  let redactions = 0
  let messageCount = 0
  /* header 是 DSH 自己的身份行：只发第一条（平板 `sessionPresetOf` 按行序后者覆盖前者）。 */
  let headerPublished = false
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index]!
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // 只报行号，绝不带出该行内容（隐私 + 日志纪律）。
      throw new ChatExportError('bad-jsonl', `脱敏后第 ${index + 1} 行不是合法 JSON，整会话跳过`)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ChatExportError('bad-jsonl', `脱敏后第 ${index + 1} 行不是 JSON 对象，整会话跳过`)
    }
    // 先按白名单投影，再对「即将发布的值」做 L2：被丢弃的行不产生脱敏计数，也不进 L3 文本。
    const projected = publishableEventOf(parsed)
    if (projected === null) continue
    // `session` header 只发布第一条：平板 `sessionPresetOf` 逐行后者覆盖前者，第二个 header
    // 能把 dots 会话改成别的 preset、从列表里消失。重复行整行丢弃（不进 L2 / L3 / 哈希）。
    // b77：rc.3 的 header.agentPreset 只是创建时默认（standard）；用户选的 preset 记在
    // agent-preset/selected 事件里。投影的 header 写明**有效 preset**（最后一条选择），
    // 这样下游 frozen-header 解析（parsePeerTranscript / frozenHeaderPresetOf）与
    // staged/meta 的 agentPreset 才与真实组成一致；原有 header=chat/dots 的会话字节不变。
    let toPublish: Record<string, unknown> = projected
    if (projected.type === 'session') {
      if (headerPublished) continue
      headerPublished = true
      const effectivePreset = effectivePresetOf(session.header, rawEvents)
      if (typeof effectivePreset === 'string' && !isPublishablePresetHeader(session.header)
        && effectivePreset !== projected.agentPreset) {
        // 仅当源 header 不是可发布 preset（rc.3 的默认 standard）但内容前选成了 chat/dots 时，
        // 把投影 header 的 agentPreset 写成有效 preset。header=chat 再切 dots 的保持原样
        // （staged.agentPreset 仍是冻结 header 值，展示用有效 preset——既有语义不变）。
        toPublish = { ...projected, agentPreset: effectivePreset }
      }
    }
    const scrubbed = scrubAbsolutePathsDeep(toPublish)
    redactions += scrubbed.count
    const published = scrubbed.value as SessionEvent
    publishedEvents.push(published)
    const publishedType = typeof published.type === 'string' ? published.type : ''
    // 每个已发布 assistant 行按构造至少有一个 text 块，所以行数就是「用户看得到的回合数」。
    if (publishedType === 'user/message' || publishedType === 'assistant/message') messageCount += 1
    out.push(JSON.stringify(published))
  }
  if (out.length === 0) throw new ChatExportError('empty-session', '会话明文没有非空行，整会话跳过')

  const jsonl = `${out.join('\n')}\n`
  const leaks = scanForLeaks(jsonl)
  if (leaks.length > 0) {
    throw new ChatExportError('path-leak', `脱敏后仍命中静态扫描规则（${leaks.join(',')}），整会话跳过`)
  }

  /* 标题降级：显式覆盖 → header.title → 最后一条 session/title → 首条**已发布** user 前 40 字 → id。 */
  const headerTitle = typeof header.title === 'string' ? header.title : ''
  const fallbackUser = firstUserTextOf(publishedEvents).slice(0, TITLE_FALLBACK_CHARS)
  const rawTitle =
    (typeof options.title === 'string' && options.title.trim() !== '' ? options.title : '') ||
    headerTitle ||
    latestTitleOf(rawEvents) ||
    fallbackUser ||
    sessionId
  const title = cleanTitle(rawTitle) || sessionId

  const meta: ChatExportMeta = {
    schemaVersion: CHAT_SCHEMA_VERSION,
    sessionId,
    title,
    createdAt,
    updatedAt,
    messageCount,
    sha256: createHash('sha256').update(jsonl, 'utf8').digest('hex'),
    deviceId: options.deviceId,
    workspaceName: workspaceNameOf(header.cwd),
    redactions,
    lease: null,
  }
  const model = modelOf(rawEvents)
  if (model !== '') meta.model = model

  return { dir: `${CHATS_DIR}/${sessionId}`, id: sessionId, meta, jsonl }
}

/* -------------------------------------------------------------------------- */
/* uploadChats                                                                 */
/* -------------------------------------------------------------------------- */

export interface UploadChatsOptions {
  /** 注入时钟（测试用）。 */
  now?: () => Date
  /** 是否 push；默认 true（测试可只验落盘）。 */
  push?: boolean
}

/** 读 `chats/index.jsonl` 的原文；文件不存在 / 读不到按空索引处理（fail-open 到空，不抛）。 */
async function readChatIndexText(indexFile: string): Promise<string> {
  try {
    return await readFile(indexFile, 'utf8')
  } catch {
    return ''
  }
}

/**
 * 当前隐藏 id 集合（mod-chat-hide 的导出抑制层）。
 *
 * 每次都**重新读盘**：选中前过滤与 `appendIndexLine` 前复核都调它，才能关住 TOCTOU 窗口。
 * 文件不存在 = 没有隐藏项；坏行只计数、不抛。
 */
export async function readHiddenChatIds(workDir: string): Promise<Set<string>> {
  const file = path.join(workDir, CHATS_DIR, INDEX_FILE_NAME)
  const folded = foldChatIndex(await readChatIndexText(file))
  return new Set(folded.hiddenIds)
}

/** 读 `chats/index.jsonl`；文件不存在按空索引处理，隐藏 id 不进正常投影，坏行只计数。 */
export async function readChatIndex(workDir: string): Promise<ChatIndexSnapshot> {
  const file = path.join(workDir, CHATS_DIR, INDEX_FILE_NAME)
  const folded = foldChatIndex(await readChatIndexText(file))
  return {
    entries: folded.entries,
    exported: folded.entries.length,
    lastExportAt: folded.lastExportAt,
    badLines: folded.badLines,
  }
}

/** 该 id 在隐藏感知折叠后的索引里最后一条普通行（没有则 undefined）。 */
export function indexEntryOf(index: ChatIndexSnapshot, id: string): ChatIndexEntry | undefined {
  for (const entry of index.entries) {
    if (entry.id === id) return entry
  }
  return undefined
}

/**
 * 索引里记录的 sha256（设计 §2 的变更锚点）。
 * 走 `foldChatIndex` 后的投影：op 行只折叠隐藏状态，绝不会折成 `sha256:''` 打动门控；
 * 坏行折出的空串按「内容变了」处理，绝不静默跳过。
 */
export function recordedSha256Of(index: ChatIndexSnapshot, id: string): string | undefined {
  return indexEntryOf(index, id)?.sha256
}

/** 变更门控的结局：`export` 含「修复」（索引有行但载荷缺失），`skip` 含未变与 work 会话。 */
export type ChatExportGateDecision =
  | { action: 'export'; reason: 'new' | 'sha256-changed' | 'payload-missing' }
  | { action: 'skip'; reason: 'unchanged' | 'work-session' }

/**
 * 纯函数：只有「本次 hash ≠ 索引记录的 sha256」或「索引有行但载荷文件缺失」才导出。
 * 不读盘、不写盘：`indexEntry` 与 `payloadExists` 由调用方从同一份工作副本取来。
 *
 * **第二道 allow-list**（第一道在 index.ts 的选择处）：`header.agentPreset` 必须命中同一个
 * `isPublishablePresetHeader()` 谓词，否则连 sha256 都不算就跳过。
 * work 会话因此在任何调用路径上都进不了发布账本。
 * 顺序要紧：preset 门 → sha 不同（全量重写 + 新 sha 行）→ 载荷缺失（修复 + 原 sha 行）。
 */
export function shouldExportChat(
  built: ChatExport,
  indexEntry: ChatIndexEntry | undefined,
  payloadExists: boolean,
  header: SessionHeader | null | undefined,
  events?: unknown,
): ChatExportGateDecision {
  // b77：门禁看预设白名单（初始组成 + 最终有效 preset 都在 chat/dots；见 presetGateAllows）。
  // 不传 events 时退化为只看 header（旧调用方的字节语义不变）。
  if (!presetGateAllows(header, events)) return { action: 'skip', reason: 'work-session' }
  if (indexEntry === undefined) return { action: 'export', reason: 'new' }
  const recorded = typeof indexEntry.sha256 === 'string' ? indexEntry.sha256 : ''
  if (recorded === '' || recorded !== built.meta.sha256) return { action: 'export', reason: 'sha256-changed' }
  if (!payloadExists) return { action: 'export', reason: 'payload-missing' }
  return { action: 'skip', reason: 'unchanged' }
}

/**
 * 载荷两件套是否都在工作副本里（「索引有行但载荷缺失」的判定源）。
 * id 先过与写盘同款的白名单，坏 id 一律返回 false，绝不拼进文件系统路径。
 */
export async function chatPayloadExists(workDir: string, id: string): Promise<boolean> {
  if (typeof id !== 'string' || id === '' || id.length > 200) return false
  if (!/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..') return false
  try {
    await Promise.all([
      readFile(path.join(workDir, CHATS_DIR, id, SESSION_JSONL_NAME)),
      readFile(path.join(workDir, CHATS_DIR, id, META_JSON_NAME)),
    ])
    return true
  } catch {
    return false
  }
}

/**
 * 索引普通行的 5 字段门禁（设计 §8）：缺字段 / 多字段 / 坏 JSON 一律拒绝。
 * `op` 行（隐藏 / 恢复）由 `foldChatIndex` 单独折叠，不在这里按 5 字段判定。
 */
export function isValidChatIndexLine(line: string): boolean {
  try {
    const parsed: unknown = JSON.parse(line)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const record = parsed as Record<string, unknown>
    if (record.op !== undefined) return true
    const keys = Object.keys(record)
    return keys.length === INDEX_FIELDS.length &&
      INDEX_FIELDS.every((field) => Object.prototype.hasOwnProperty.call(record, field))
  } catch {
    return false
  }
}

/**
 * 只追加一行到 `chats/index.jsonl`。
 *
 * 「只追加」的实现保证：**从不重写**已有字节（`appendFile`），只在需要时先补一个 `\n`
 * （上一行没有行尾换行时才补）。首行字节因此在任何情况下都不变——App 侧与测试都依赖这点。
 */
async function appendIndexLine(indexFile: string, entry: ChatIndexEntry): Promise<void> {
  const line: Record<string, unknown> = {}
  for (const field of INDEX_FIELDS) line[field] = entry[field]
  const encoded = JSON.stringify(line)
  let needsNewline = false
  try {
    const existing = await readFile(indexFile, 'utf8')
    needsNewline = existing.length > 0 && !existing.endsWith('\n')
  } catch {
    // 文件不存在：直接创建。
  }
  await appendFile(indexFile, `${needsNewline ? '\n' : ''}${encoded}\n`, 'utf8')
}

async function readPreviousCreatedAt(metaFile: string): Promise<string> {
  try {
    const parsed: unknown = JSON.parse(await readFile(metaFile, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
    const value = (parsed as Record<string, unknown>).createdAt
    return typeof value === 'string' && value !== '' ? value : ''
  } catch {
    return ''
  }
}

/** 把任意异常压成「可展示但无敏感信息」的一行原因。 */
export function sanitizeChatReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const redacted = redactSecrets(raw).replace(/\s+/g, ' ').trim()
  const scrubbed = scrubAbsolutePaths(redacted).text
  return scrubbed.length <= 200 ? scrubbed : `${scrubbed.slice(0, 200)}…`
}

function reasonOf(error: unknown, fallback: string): string {
  if (error instanceof ChatExportError) return error.code
  const message = sanitizeChatReason(error)
  return message === '' ? fallback : `${fallback}: ${message}`
}

/**
 * 写入共享仓库并提交/推送。
 *
 * 落盘顺序（每个会话独立一个 commit，`docs/CHAT-SYNC.md` §6「一次上传 = 一个 commit」）：
 *   `chats/<id>/session.jsonl` → `chats/<id>/meta.json` → `chats/index.jsonl` 追加一行 → commit。
 * 同 id 二次导出**覆盖**这两个文件（折叠语义）但 index 仍然**追加**新行。
 * 全部会话写完才 push 一次。
 *
 * 失败语义：任何一个环节出错都返回 `{ok:false, reason}`，**已写的本地文件一律保留**，
 * 因此下一次调用重试即可（push 失败时工作副本里就是待提交/待推送的内容）。
 */
export async function uploadChats(
  repo: ChatGitRepoLike,
  exports: ChatExport[],
  options: UploadChatsOptions = {},
): Promise<ChatUploadResult> {
  const result: ChatUploadResult = { ok: true, sessionIds: [], commits: [], pushed: false }
  const list = Array.isArray(exports) ? exports.filter((item) => item !== null && typeof item === 'object') : []
  if (list.length === 0) return result

  try {
    if (typeof repo.ensureWorkTree === 'function') await repo.ensureWorkTree()
  } catch (error) {
    // 连工作副本都没有 → 一个字节都不写，直接失败（写进非 git 目录没有意义）。
    return { ok: false, reason: reasonOf(error, 'work-tree-unavailable'), sessionIds: [], commits: [], pushed: false }
  }

  const chatsRoot = path.join(repo.dir, CHATS_DIR)
  const indexFile = path.join(chatsRoot, INDEX_FILE_NAME)

  for (const item of list) {
    try {
      assertSafeSessionId(item.id)
      // 纵深第 2 层（写盘前）：隐藏集合每次重新读盘，命中即整会话跳过，不碰载荷。
      if ((await readHiddenChatIds(repo.dir)).has(item.id)) {
        throw new ChatExportError('deleted', '会话已隐藏，拒绝重新发布')
      }
      const sessionDir = path.join(chatsRoot, item.id)
      await mkdir(sessionDir, { recursive: true })

      const metaFile = path.join(sessionDir, META_JSON_NAME)
      const previousCreatedAt = await readPreviousCreatedAt(metaFile)
      const meta: ChatExportMeta =
        previousCreatedAt === '' ? item.meta : { ...item.meta, createdAt: previousCreatedAt }

      await writeFile(path.join(sessionDir, SESSION_JSONL_NAME), item.jsonl, 'utf8')
      await writeFile(metaFile, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
      // 纵深第 2 层（TOCTOU）：**紧挨着 appendIndexLine 之前**再读一次。
      // 隐藏行可能在本次导出期间被平板追加进来；此时绝不能再写一条普通行去"刷新"它。
      if ((await readHiddenChatIds(repo.dir)).has(meta.sessionId)) {
        throw new ChatExportError('deleted', '会话在导出期间被隐藏，拒绝追加普通行')
      }
      await appendIndexLine(indexFile, {
        id: meta.sessionId,
        title: meta.title,
        updatedAt: meta.updatedAt,
        messageCount: meta.messageCount,
        sha256: meta.sha256,
      })

      const message = `chats: export ${meta.sessionId} (${meta.messageCount} msgs)`
      const committed = await repo.commitAll(message, { onlyPath: CHATS_DIR })
      result.sessionIds.push(meta.sessionId)
      result.commits.push({ id: meta.sessionId, commit: committed.commit })
    } catch (error) {
      // 单个会话写失败不影响其它会话；但整体标记为失败（fail-closed 但不丢已写文件）。
      result.ok = false
      result.reason = reasonOf(error, 'write-failed')
    }
  }

  if (!result.ok) return result
  if (result.sessionIds.length === 0) return result
  if (options.push === false) return result

  try {
    const pushed = await repo.pushWithRebase()
    result.pushed = pushed.pushed
    return result
  } catch (error) {
    // push 失败：本地文件/提交都保留，下次重试即可。
    return { ...result, ok: false, pushed: false, reason: reasonOf(error, 'push-failed') }
  }
}

/* -------------------------------------------------------------------------- */
/* mod-plugin-chat-export-auto：只写盘，不提交、不推送                          */
/* -------------------------------------------------------------------------- */

export interface ChatExportWriteResult {
  ok: boolean
  reason?: string
  /** 仓库相对 POSIX 路径，交给 v2 周期唯一的 commitAll 一起提交。 */
  paths: string[]
  /** 实际写了载荷的 id。 */
  writtenIds: string[]
  /** 修复行的 id：索引有行但载荷缺失，sha256 不变、updatedAt 更新。 */
  repairedIds: string[]
}

/**
 * 把门控放行的会话写进工作副本，**绝不 commit / push**（设计 §10 的 A + mutex）。
 *
 * 落盘顺序与 `uploadChats` 一致：`session.jsonl` → `meta.json` → `index.jsonl` 追加一行。
 * 唯一的提交与推送由 `sync/cycle.ts` 在 pull/快进之后统一做一笔；push 失败时不会留下
 * 本地 ahead 提交，下一周期也就不会变成事实上的 rebase（`exportChats.ts` 旧路径的陷阱）。
 *
 * 索引始终是「已成功发布」的唯一账本：修复场景追加一行**原 sha256**、新 `updatedAt`，
 * 旧行留在 Git 历史里；既有字节从不重写。
 */
export async function writeChatExportPayloads(
  workDir: string,
  exports: ChatExport[],
  decisions: Map<string, ChatExportGateDecision>,
): Promise<ChatExportWriteResult> {
  const result: ChatExportWriteResult = { ok: true, paths: [], writtenIds: [], repairedIds: [] }
  const list = Array.isArray(exports) ? exports.filter((item) => item !== null && typeof item === 'object') : []
  if (list.length === 0) return result

  const indexFile = path.join(workDir, CHATS_DIR, INDEX_FILE_NAME)
  // schema 门：任何一条坏普通行都让整轮导出在设计 §8 的失败语义下停住，
  // 零载荷写入、零索引半行；本轮没有进程内重试，也不起定时器。
  const existingIndex = await readChatIndexText(indexFile)
  if (existingIndex.split('\n').some((line) => line.trim() !== '' && !isValidChatIndexLine(line))) {
    return { ...result, ok: false, reason: 'index-schema-rejected' }
  }
  for (const item of list) {
    try {
      assertSafeSessionId(item.id)
      // 纵深第三道：门控给出 work-session 的会话绝不落盘（调用方绕开选择处也挡住）。
      if (decisions.get(item.id)?.reason === 'work-session') continue
      // 隐藏集合每次重新读盘：写盘前与追加索引前各一次，关住 TOCTOU。
      if ((await readHiddenChatIds(workDir)).has(item.id)) continue
      const sessionDir = path.join(workDir, CHATS_DIR, item.id)
      await mkdir(sessionDir, { recursive: true })

      const metaFile = path.join(sessionDir, META_JSON_NAME)
      const previousCreatedAt = await readPreviousCreatedAt(metaFile)
      const meta: ChatExportMeta =
        previousCreatedAt === '' ? item.meta : { ...item.meta, createdAt: previousCreatedAt }

      await writeFile(path.join(sessionDir, SESSION_JSONL_NAME), item.jsonl, 'utf8')
      await writeFile(metaFile, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
      if ((await readHiddenChatIds(workDir)).has(meta.sessionId)) continue

      await appendIndexLine(indexFile, {
        id: meta.sessionId,
        title: meta.title,
        updatedAt: meta.updatedAt,
        messageCount: meta.messageCount,
        sha256: meta.sha256,
      })

      // 路径用 POSIX 字面量拼，绝不把 Windows 反斜杠带进 git 路径或门禁白名单。
      for (const rel of [
        `${CHATS_DIR}/${item.id}/${SESSION_JSONL_NAME}`,
        `${CHATS_DIR}/${item.id}/${META_JSON_NAME}`,
        `${CHATS_DIR}/${INDEX_FILE_NAME}`,
      ]) {
        if (!result.paths.includes(rel)) result.paths.push(rel)
      }
      result.writtenIds.push(meta.sessionId)
      if (decisions.get(item.id)?.reason === 'payload-missing') result.repairedIds.push(meta.sessionId)
    } catch (error) {
      result.ok = false
      result.reason = reasonOf(error, 'write-failed')
      break
    }
  }
  return result
}
