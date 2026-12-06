/**
 * host 半侧公共类型。
 *
 * 与 docs/CONTRACT.md §2.2、docs/DATA-CONTRACT.md §2/§4 严格一致：
 * 这些形状同时被 RPC 响应、同步载荷和持久化状态复用。
 */

/** 会写入远端 Git 快照的四个数据文件。 */
export type SyncFileName = 'cordis.patch.yml' | 'providers.json' | 'plugins.json' | 'mcp.json'

/** 仓库平台只影响 UI 的 URL 提示，不改变校验规则。 */
export type Platform = 'github' | 'gitee' | 'custom'

/** HTTPS 走临时 GIT_ASKPASS；SSH 走系统 ssh-agent。 */
export type AuthMode = 'https' | 'ssh'

export interface SyncScope {
  config: boolean
  providers: boolean
  plugins: boolean
  mcp: boolean
}

export interface SyncSettings {
  repoUrl: string
  platform: Platform
  authMode: AuthMode
  /**
   * HTTPS 认证用户名（Gitee 必填：登录名 + 私人令牌作密码；GitHub 可留空，
   * 默认 `x-access-token`）。只存 settings.json，**不进** credentials.json。
   */
  username?: string
  deviceId: string
  branch: string
  scope: SyncScope
}

export interface HeadInfo {
  sha: string
  message: string
  time: string
}

export interface SnapshotMeta {
  id: string
  time: string
  reason: string
  bytes: number
}

export interface ManifestFile {
  name: SyncFileName
  sha256: string
  bytes: number
}

export interface DeviceManifest {
  deviceId: string
  time: string
  scopes: SyncScope
  dshVersion: string
  files: ManifestFile[]
}

export interface PluginEntry {
  name: string
  version: string
  source: string
  enabled: boolean
}

export interface RpcErrorBody {
  code: string
  message: string
  details?: unknown
}

export type RpcResponse<T = unknown> = { ok: true; data: T } | { ok: false; error: RpcErrorBody }

/**
 * getState.status（CONTRACT §2.3）。
 *
 * `reachable` 是三态：true = 最近一次探测（testConnection/push/preview）成功，
 * false = 最近一次探测是网络错误，null = 从未探测（或换了仓库地址，旧结果作废）。
 * `getState` 本身**绝不联网**，所以不会把"没探测"当成错误。
 */
export interface SyncStatus {
  reachable: boolean | null
  branch: string
  headSha: string
  headMessage: string
  headTime: string
  /** 本地相对 origin/<branch> 领先的提交数；没有 upstream 引用时为 null（不 fetch）。 */
  localPending: number | null
  /** 本地相对 origin/<branch> 落后的提交数；没有 upstream 引用时为 null（不 fetch）。 */
  remotePending: number | null
  conflict: boolean
  lastSyncAt: string | null
  /** 只填本地读取错误（工作副本损坏等）；网络不可达不算错误。 */
  error?: string
  /**
   * 最近一次仓库门禁 / clone 失败的 typed 码（E_REPO_*，与 App 同词汇）；
   * null = 没有已知阻断。由 state.json 持久化，getState 只读不联网。
   * 「已配置仓库」不等于「可用仓库」：这个字段专门戳破那种假健康状态。
   */
  repoBlockCode?: string | null
  /**
   * 最近一次 v2 周期的 chat/dots 静默发布结果（P1-1）。只由 V2SyncRuntime → rpc.ts 注入，
   * 空串 = 本轮没有发布结果，面板不渲染那一行；非空一定是 typed 安全文案，绝不代表按钮。
   */
  chatExportLine?: string
  /**
   * mod-chat-declaration：最近一次会话声明采纳的结论行（b40）。
   * 只由 rpc.ts 从 V2SyncRuntime 的注入接缝取得；空串 = 没有可展示的结论（面板不渲染那一行），
   * 非空一定是 `<冻结句子>（<冻结码>）`——宿主原文 / 路径 / token 不上屏。
   */
  chatAdoptLine?: string
  /**
   * mod-chat-declaration：逐码条数（冻结码 → 条数，空对象 = 没有结论）。
   * 客户端用它在自己的逐码表里取本地化文案并一行一个原因；两边都只认冻结码，绝不认宿主文本。
   */
  chatAdoptCodes?: Record<string, number>
  /**
   * mod-plugin-chat-prompt-delivery：最近一次待发消息投递的结论行。
   * 与 `chatAdoptLine` 同一条接缝、同一条纪律：空串 = 没有可展示的结论（面板不渲染那一行），
   * 非空一定是 `<冻结句子>（<冻结码>）`——宿主原文 / 会话 id / 正文 / 路径 / token 都不上屏。
   */
  chatPromptLine?: string
  /**
   * mod-plugin-chat-prompt-delivery：逐码条数（冻结码 → 条数，空对象 = 没有结论）。
   * 客户端用它在自己的逐码表里取本地化文案并一行一个原因；两边都只认冻结码。
   */
  chatPromptCodes?: Record<string, number>
  /**
   * 最近一次 in-process v2 运行时结论的失败投影（b24 / R3 + R7）。
   * 非空 = typed 原因 + 下一步 + 「本轮未同步」的安全文案，面板据此压过陈旧的
   * `lastSyncAt`；空串 = 最新结论成功，或旧宿主未注入 v2Status 端口（行为与之前一致）。
   * 只由 rpc.ts 从 `v2FailureTextOf()` 写入，绝不读运行时 `message` 原文。
   */
  v2Failure?: string
}

/** getState 的 settings 额外带 hasToken（BRIEF §2.4）。 */
export interface GetStateSettings extends SyncSettings {
  hasToken: boolean
}

export interface GetStateData {
  settings: GetStateSettings
  status: SyncStatus
  snapshots: SnapshotMeta[]
}
