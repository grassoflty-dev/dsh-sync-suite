import { webview } from '@kit.ArkWeb';
import { fileIo as fs } from '@kit.CoreFileKit';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import {
  checkSyncPrecondition,
  describeBridgeFailure,
} from '../model/syncGuard';
import { assertHttpsUsername, describeAuthModeBlocker, httpsAuthUsername, resolveGitUsername } from '../model/gitAuth';
import { AUTH_HTTPS } from '../model/settingsForm';
// mod-app-git-bridge-ready：就绪信号状态机、有界超时的 typed 文案全部在纯模型里，本文件只做适配。
import {
  E_BRIDGE_CALL_TIMEOUT,
  E_BRIDGE_NOT_READY,
  bridgeCallTimeoutText,
  bridgeNotReadyText,
  readinessAccept,
  readinessArm,
  readinessExpired,
  readinessFail,
  readinessIdle,
  readinessIsStale,
  readinessReady
} from '../model/bridgeReadiness';
import type { BridgeReadiness, BridgeSignal } from '../model/bridgeReadiness';
import {
  DEFAULT_BRANCH,
  describeSyncStatus,
  redactSecrets,
  validateBranchName
} from '../model/syncError';
import type { SyncStatusView, UploadState } from '../model/syncError';
import type { SyncPreconditionInput, SyncPreconditionResult } from '../model/syncGuard';
// mod-sync-silence-phase-b：本地改动数的措辞要与当前上传处境成对出现（只读，不驱动动作）。
import { syncStatusStore } from './syncStatusStore';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { partitionDirtyPaths } from '../model/syncUploadScope';
// mod-crash-settings-sync：构建可达路径上的 fs 调用一律经零 SDK 纯层归一成 typed 结果；
// 日志走独立出口（credentialHygiene 禁止本文件出现 hilog 字面量）。
import {
  bridgeFailureEnvelope,
  safeCall,
  safeList
} from '../model/settingsBuildSafety';
import type { FsListResult } from '../model/settingsBuildSafety';
import { logFsSafety } from '../common/fsSafetyLog';

// ---------------------------------------------------------------- 对外接口

export interface GitSyncConfig {
  /** HTTPS 仓库地址（GitHub/Gitee/GitLab/自建），不支持 SSH */
  repoUrl: string;
  /** 分支名，默认 main；可配（A2） */
  branch: string;
  /** 设备标识，匹配 ^[a-z0-9][a-z0-9-]{0,31}$ */
  deviceId: string;
  /** Personal Access Token（只用于 HTTPS Basic 认证，不落盘、不进日志） */
  token: string;
  /** 提交作者名 */
  authorName: string;
  /** 提交作者邮箱 */
  authorEmail: string;
  /** 托管平台：`github` | `gitee` | `gitlab` | `custom`（决定 HTTPS 用户名兜底规则）。旧数据可缺省。 */
  platform?: string;
  /** HTTPS 认证用户名（Gitee 必填 = 登录名）；空串表示未填写。旧数据可缺省。 */
  gitUsername?: string;
  /** 认证方式：`https`（本版本唯一可用）| `ssh`（会被拦，见 `describeAuthModeBlocker`）。旧数据可缺省。 */
  authMode?: string;
}

export interface GitSyncResult {
  ok: boolean;
  /** 面向用户的中文结果或错误说明（成功恒为三态之一：`已同步 · HH:MM`） */
  message: string;
  /**
   * 仅诊断区展示的仓库事实（分支 / HEAD / 领先落后 / 连接探测 / 保留文件等）。
   * 不是提示、不是下一步动作；用户可见的状态行永不读这个字段。
   */
  diagnostics?: string;
  /** 成功且产生了提交/HEAD 时给出 commit sha */
  commit?: string;
  /**
   * 失败时的机器可读错误码，供 `model/syncError.ts` 分级：
   * `E_AUTH` | `E_HTTP` | `E_GIT` | `E_FS`（来自桥）或 `E_INPUT`（本服务的配置/范围预检）。
   * 成功时为空。
   */
  code?: string;
  /** 本次操作涉及的分支（成功时给出，供页面展示）。 */
  branch?: string;
  /** 本地独有提交数（仅 status 返回）。 */
  ahead?: number;
  /** 远端独有提交数（仅 status 返回）。 */
  behind?: number;
  /** 冲突条目数（仅 status 返回；应用不 merge，正常为 0）。 */
  conflicts?: number;
  /** 本地与远端是否双向分叉（仅 status 返回）。 */
  diverged?: boolean;
  /** 工作区改动数（仅 status 返回）。 */
  changedCount?: number;
  /** 本机仓库是否已初始化（仅 status 返回）。 */
  initialized?: boolean;
  /** 远端是否已配置（仅 status 返回）。 */
  remoteConfigured?: boolean;
}

// ---------------------------------------------------------------- 桥协议类型

interface BridgeEventError {
  code?: string;
  message?: string;
  /** 仅桥诊断用；本服务绝不把 stack 拼进任何用户可见文案。 */
  stack?: string;
}

interface BridgeEvent {
  id?: string;
  ok?: boolean;
  data?: Object;
  error?: BridgeEventError;
}

interface BridgeCallRequest {
  id: string;
  op: string;
  args: Record<string, string>;
}

/** v2Git 薄桥的返回形状（显式接口：ArkTS 禁止把对象字面量当类型）。 */
export interface V2GitResult {
  ok: boolean;
  value: string;
  oid: string;
}

interface BridgeHttpOptions {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
}

interface BridgeHttpResult {
  id: string;
  url: string;
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  bodyBase64: string;
  error?: BridgeEventError;
}

interface PendingRequest {
  resolve: (event: BridgeEvent) => void;
  reject: (error: Object) => void;
  timer: number;
}

/**
 * 页面回传的就绪信号（`scheduleGitHost.onBridgeReady(json)` 的入参）。
 *
 * 三个字段缺一不可：`token` 认世代（刷新后旧页面的信号带旧令牌）、`pageAtMs` 认新旧页面
 * （必须是本次武装之后才加载的页面）、`pageId` 只做幂等（同一页面重复回传不产生第二次就绪）。
 */
interface HostSignal {
  token?: string;
  pageId?: string;
  pageAtMs?: number;
}

/** 就绪信号的应答（页面据此采纳当前令牌 / 知道已被接受）。 */
interface HostSignalReply {
  accept: boolean;
  token: string;
}

/** 等就绪信号的等待者（一个计时器 + 一个 resolve，超时即结束，绝不无限挂）。 */
interface ReadyWaiter {
  resolve: (value: boolean) => void;
  timer: number;
}

/** 写入 zip 的一个条目（`data` 由调用方分块成 base64，每块 ≤256KB 文本）。 */
export interface ZipEntryInput {
  name: string;
  chunks: string[];
}

/** media.zip 整包重写的一个条目（调用方给原始字节，服务层负责分块 base64）。 */
export interface ZipWriteBundleInput {
  name: string;
  bytes: Uint8Array;
}

/** zip 条目信息（`size` 是解压后字节数）。 */
export interface ZipEntryInfo {
  name: string;
  size: number;
}

/** `zipUpsert` 的返回。 */
export interface ZipUpsertResult {
  archivePath: string;
  bytes: number;
  entries: ZipEntryInfo[];
}

/**
 * media.zip 的整包重写结果（导出 bundle 专用）。
 *
 * 与附件按天 zip 不同：这里不允许同名合并、不允许相对路径以外的名字，且使用固定 DOS 时间，
 * 因此同一批条目重复写出的 zip 逐字节相同（manifest.mediaArchive.sha256 可审计）。
 */
export interface ZipWriteBundleResult {
  archivePath: string;
  bytes: number;
  entries: number;
}

/** 桥调用的请求形状（显式接口：ArkTS 禁止内联对象类型）。 */
interface ZipUpsertRequest {
  archivePath: string;
  entries: ZipEntryInput[];
}

interface ZipWriteBundleRequest {
  archivePath: string;
  entries: ZipEntryInput[];
}

interface ZipListRequest {
  archivePath: string;
}

interface ZipReadRequest {
  archivePath: string;
  entryName: string;
}

interface ZipListPayload {
  archivePath: string;
  entries: ZipEntryInfo[];
}

interface ZipReadPayload {
  name: string;
  size: number;
  chunks: string[];
}

interface StatPayload {
  mode: number;
  size: number;
  mtimeMs: number;
  type: string;
}

interface CommitPayload {
  sha?: string;
  message?: string;
  time?: string;
}

/**
 * `status` 里的一行工作区改动（桥 `changedFromStatusMatrix` 的形状）。
 *
 * 只取 `path`：诊断行要按路径判断「这处改动本机能不能上传」，不读 head/workdir/stage 数值。
 */
interface StatusChangedRow {
  path?: string | null;
}

interface StatusPayload {
  initialized?: boolean;
  /** 桥用 null 表示「没有值」（未初始化/空仓库），读取时必须过 `textOf`。 */
  branch?: string | null;
  head?: string | null;
  remoteUrl?: string | null;
  repoRoot?: string | null;
  changedCount?: number | null;
  /** 脏路径前 100 行（`opStatus` 的 `changed`）：分区「可上传 / 不在上传范围」的唯一事实来源。 */
  changed?: StatusChangedRow[] | null;
  lastCommit?: CommitPayload | null;
  /** 目标分支（配置里的分支名，可能是本地还没建出来的）。 */
  targetBranch?: string | null;
  localBranchExists?: boolean;
  remoteBranchExists?: boolean;
  localBranchOid?: string | null;
  remoteBranchOid?: string | null;
  /** 本地独有提交数（A2）。 */
  ahead?: number | null;
  /** 远端独有提交数（A2）。 */
  behind?: number | null;
  diverged?: boolean;
  comparable?: boolean;
  /** 冲突条目数（A2；应用不 merge，正常为 0）。 */
  conflicts?: number | null;
  /** 诊断专用：`fetchRemote` 刷新跟踪引用失败的原因（不进用户可见状态行）。 */
  remoteError?: string | null;
}

interface RemoteProbe {
  reachable: boolean;
  statusCode: number;
  detail: string;
}

// ---------------------------------------------------------------- 常量

const REQUEST_TIMEOUT_MS: number = 60000;
/**
 * 每次桥调用前等「就绪信号」的上限（mod-app-git-bridge-ready）。
 *
 * 为什么不靠 `onPageEnd` 置位：真机冷启动里 `onPageEnd` 之后代理仍未注册，UI 的第一句调用
 * 打在空对象上（`FindObject Unknown object: objectId = 10737418`）。这里改为**等页面自己回传
 * 的就绪信号**；等不到就抛 typed `E_BRIDGE_NOT_READY`（可重试），绝不把调用打到未注册的代理上。
 */
const READY_SIGNAL_BUDGET_MS: number = 10000;
const HTTP_CONNECT_TIMEOUT_MS: number = 15000;
const HTTP_READ_TIMEOUT_MS: number = 45000;
const REPO_DIR_NAME: string = 'git-repo';
const BRIDGE_PROXY_NAME: string = 'scheduleGitHost';
/** zip 条目分块：192KB 原始 → base64 ≈256KB 文本（与桥内 ZIP_CHUNK_BYTES 一致）。 */
const ZIP_CHUNK_BYTES: number = 192 * 1024;
/** 0o100644：普通文件 */
const MODE_FILE: number = 33188;
/** 0o040000：目录 */
const MODE_DIR: number = 16384;

const EMPTY_HEADERS: Record<string, string> = {};
/** mod-sync-silent-autoinit：成功只有一种用户可见文案 `已同步 · HH:MM`（与状态行三态同一词汇）。 */
const SYNCED_PREFIX: string = '已同步 · ';

/** 本机时钟 `HH:MM`（24 小时制补零，只用于成功结果文案，不编造远端时间）。 */
function syncedTextNow(): string {
  const at: Date = new Date();
  const hour: string = at.getHours().toString().padStart(2, '0');
  const minute: string = at.getMinutes().toString().padStart(2, '0');
  return SYNCED_PREFIX + hour + ':' + minute;
}

// ---------------------------------------------------------------- 错误

/** 桥内部未捕获 JS 异常的统一码（git-bridge.js 的 E_BRIDGE）。 */
const E_BRIDGE_CODE: string = 'E_BRIDGE';
/** 用户可见的固定中文：只说现状与下一步，不宣称成功、不宣称数据丢失。 */
const E_BRIDGE_USER_MESSAGE: string = '本地 Git 桥内部出错，本次操作未完成；请稍后重试，详细信息见诊断行';
/** 诊断行前缀：与原始 V8 文案一起只出现在「诊断（仅排查用）」区。 */
const BRIDGE_DIAGNOSTIC_PREFIX: string = '｜桥诊断：';
/** 诊断区里原始 JS 文案的最大长度（脱敏 + 折叠空白后截断）。 */
const BRIDGE_DIAGNOSTIC_MAX: number = 300;

/** 携带桥错误码（E_GIT | E_HTTP | E_AUTH | E_FS | E_BRIDGE）的异常。 */
class SyncError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function messageOf(error: Object): string {
  if (error instanceof Error) {
    return error.message;
  }
  return '未知错误';
}

function failed(prefix: string, error: Object): GitSyncResult {
  const result: GitSyncResult = { ok: false, message: prefix + '：' + messageOf(error) };
  if (error instanceof SyncError) {
    result.code = error.code;
  }
  return result;
}

/** 预检失败（配置/范围/未就绪）：统一标 `E_INPUT`，设置页据此显示「配置不完整」。 */
function rejected(prefix: string, problem: string): GitSyncResult {
  const result: GitSyncResult = { ok: false, message: prefix + '：' + problem, code: 'E_INPUT' };
  return result;
}

function normalizePath(path: string): string {
  let text: string = path.replace(/\\/g, '/');
  while (text.indexOf('//') >= 0) {
    text = text.replace('//', '/');
  }
  if (text.length > 1 && text.charAt(text.length - 1) === '/') {
    text = text.substring(0, text.length - 1);
  }
  return text;
}

function dirnameOf(path: string): string {
  const index: number = path.lastIndexOf('/');
  if (index < 0) {
    return '';
  }
  if (index === 0) {
    return '/';
  }
  return path.substring(0, index);
}

function mapHttpMethod(method: string): http.RequestMethod {
  const upper: string = method.toUpperCase();
  if (upper === 'POST') {
    return http.RequestMethod.POST;
  }
  if (upper === 'PUT') {
    return http.RequestMethod.PUT;
  }
  if (upper === 'DELETE') {
    return http.RequestMethod.DELETE;
  }
  if (upper === 'HEAD') {
    return http.RequestMethod.HEAD;
  }
  if (upper === 'OPTIONS') {
    return http.RequestMethod.OPTIONS;
  }
  return http.RequestMethod.GET;
}

function statusTextOf(code: number): string {
  if (code === 200) {
    return 'OK';
  }
  if (code === 201) {
    return 'Created';
  }
  if (code === 204) {
    return 'No Content';
  }
  if (code === 301) {
    return 'Moved Permanently';
  }
  if (code === 302) {
    return 'Found';
  }
  if (code === 304) {
    return 'Not Modified';
  }
  if (code === 400) {
    return 'Bad Request';
  }
  if (code === 401) {
    return 'Unauthorized';
  }
  if (code === 403) {
    return 'Forbidden';
  }
  if (code === 404) {
    return 'Not Found';
  }
  if (code === 409) {
    return 'Conflict';
  }
  if (code === 422) {
    return 'Unprocessable Entity';
  }
  if (code === 500) {
    return 'Internal Server Error';
  }
  if (code === 502) {
    return 'Bad Gateway';
  }
  if (code === 503) {
    return 'Service Unavailable';
  }
  return '';
}

// ---------------------------------------------------------------- 服务

export class GitSyncService {
  /**
   * 暴露给 Web 的代理方法名（顺序与 `registerJavaScriptProxy` 的 methodList 一致）。
   * 与 `git-bridge.js` 中调用 `scheduleGitHost.*` 的位置一一对应。
   */
  static readonly proxyMethodList: string[] = [
    'onEvent',
    'onBridgeReady',
    'onHttpResult',
    'readFileBase64',
    'writeFileBase64',
    'fileExists',
    'mkdirp',
    'readdir',
    'stat',
    'unlink',
    'rename',
    'getRepoRoot',
    'httpRequest'
  ];

  /** 应用文件目录（建议设置页/EntryAbility 启动时设置；未设置时回落到 getContext().filesDir）。 */
  private static filesDirOverride: string = '';
  private static base64Helper: util.Base64Helper | null = null;

  private controller: webview.WebviewController;
  private config: GitSyncConfig = {
    repoUrl: '',
    branch: 'main',
    deviceId: '',
    token: '',
    authorName: '日程',
    authorEmail: 'schedule@localhost'
  };
  private pending: Map<string, PendingRequest> = new Map<string, PendingRequest>();
  private requestSeq: number = 0;
  private ready: boolean = false;
  /**
   * 桥是否已被页面证明可调用（就绪信号的派生位；`onPageEnd` / registerProxy 都不再直接置位）。
   *
   * 闪退回归约束仍在：未就绪时所有操作必须先被拦住。
   */
  private bridgeReady: boolean = false;
  /**
   * 就绪状态机快照（纯模型 `model/bridgeReadiness.ts` 持有全部判定）。
   *
   * `bridgeReady` 只是它的派生位：**只有**页面在「本次武装之后」把信号回传过来才会置 true。
   * 为什么不能用 `onPageEnd` 或定时器代表就绪：`onPageEnd` 早于代理可调用（真机
   * `FindObject Unknown object: objectId = 10737418` 就是那句话作废的证据），定时器更是只能
   * 证明「时间过去了」，两样都证明不了「代理解得通」。
   */
  private bridgeState: BridgeReadiness = readinessIdle();
  /** 握手令牌序号（每次武装 +1，令牌里带序号与时刻 ⇒ 刷新前后一定不同）。 */
  private handshakeSeq: number = 0;
  /** 等就绪信号的等待者；收到信号或超时统一结算，等待者不会无限挂。 */
  private readyWaiters: ReadyWaiter[] = [];
  /** 桥不可用的原因（空串表示没有失败）。 */
  private bridgeError: string = '';
  /**
   * 最近一次 E_BRIDGE 的原始 JS 文案（已脱敏；**只进诊断区**）。
   * 用户可见错误永远是 E_BRIDGE_USER_MESSAGE，栈从不保存、更不上屏。
   */
  private bridgeDiagnostic: string = '';

  constructor(controller: webview.WebviewController) {
    this.controller = controller;
    // 自注册：附件按天 zip 需要桥能力，但鸿蒙只允许页面里创建 Web 控制器，
    // 所以 unify 到「最后创建的那个实例」，供 attachmentStore 取用（未打开设置页时为 null）。
    GitSyncService.activeService = this;
  }

  /** 当前可用的同步服务（没有则 null：附件走本地散图，zip 能力不可用）。 */
  static active(): GitSyncService | null {
    return GitSyncService.activeService;
  }

  /** base64 编码（供 attachmentStore 把 JPEG 分块传给桥）。 */
  static encodeBase64(bytes: Uint8Array): string {
    return GitSyncService.base64().encodeToStringSync(bytes);
  }

  private static activeService: GitSyncService | null = null;

  /** 预置应用文件目录（设置页在 bootstrap 时用 `context.filesDir` 调用）。 */
  static setFilesDir(filesDir: string): void {
    GitSyncService.filesDirOverride = normalizePath(filesDir);
  }

  private static base64(): util.Base64Helper {
    if (GitSyncService.base64Helper === null) {
      GitSyncService.base64Helper = new util.Base64Helper();
    }
    return GitSyncService.base64Helper as util.Base64Helper;
  }

  // -------------------------------------------------------------- 生命周期

  /**
   * 注册 JS 代理并刷新页面。**必须在 Web 页面 onPageEnd 之后调用**，
   * 否则页面里的 `window.scheduleGitHost` 不存在，桥会报 E_FS「宿主代理未注册」。
   * 注意：内部会 `controller.refresh()`，因此 onPageEnd 会再次触发；
   * 调用方用 `isReady()` 做幂等保护即可（设置页已这样处理）。
   */
  /**
   * 注册 JavaScript 代理并刷新页面。
   *
   * **闪退回归点**：`registerJavaScriptProxy` / `refresh` 在控制器尚未绑定到任何 `Web`
   * 组件时会抛 `BusinessError`（17100001 等）。历史上这条异常一路上抛到 UI 线程，
   * 把进程带走。现在整段包 try/catch，失败只把桥标记为「未就绪 + 原因」。
   *
   * **mod-app-git-bridge-ready（关键语义变更）**：本方法**不再**把桥标成就绪。注册代理只说明
   * 「宿主交出了代理」，不说明「页面已经能调到它」；真机冷启动正是 `onPageEnd` 之后代理仍未
   * 注册，UI 第一句调用落在空对象上（`FindObject Unknown object: objectId = 10737418`）。
   * 现在的就绪只由页面回传的信号（`onBridgeReady`）置位：
   * - 每次调用都**重新武装**握手（新令牌）⇒ 刷新 / 重建后旧页面的信号一律作废（不会残留 stale ready）；
   * - 首次调用才 register + `refresh()`（幂等：重复调用只重新武装，不反复刷新页面）；
   * - 武装后主动 `announceReady()` 唤醒页面：页面自己重试调用 `scheduleGitHost.onBridgeReady`，
   *   调得通才回传，才有资格把桥标成就绪。
   */
  registerProxy(): void {
    this.handshakeSeq = this.handshakeSeq + 1;
    const token: string = `h${this.handshakeSeq}-${Date.now()}`;
    const freshPage: boolean = !this.ready;
    this.bridgeState = readinessArm(this.bridgeState, token, Date.now(), freshPage);
    this.bridgeReady = false;
    try {
      if (!this.ready) {
        this.controller.registerJavaScriptProxy(this, BRIDGE_PROXY_NAME, GitSyncService.proxyMethodList);
        this.controller.refresh();
        this.ready = true;
      }
      this.bridgeError = '';
      this.wakePageHandshake();
    } catch (error) {
      this.ready = false;
      this.bridgeReady = false;
      this.bridgeError = `同步内核注册失败：${describeBridgeFailure(error as Object)}`;
      this.bridgeState = readinessFail(this.bridgeState, E_BRIDGE_NOT_READY);
      this.settleWaiters(false);
    }
  }

  /** Web 页面是否已完成代理注册（未就绪时所有操作会直接返回中文错误）。 */
  isReady(): boolean {
    return this.ready;
  }

  configure(config: GitSyncConfig): void {
    this.config = config;
  }

  getConfig(): GitSyncConfig {
    return this.config;
  }

  /**
   * 静默初始化前置步骤（mod-sync-silent-autoinit）：任何需要工作副本的入口都先过这里。
   *
   * 一次幂等 `clone` 桥调用就是全部：桥侧 `opClone` 在仓库已存在时直接返回 `alreadyInitialized`，
   * 不做任何网络往返；缺仓库时静默 clone（设备目录先备份后并集恢复），空远端本地 init 交给
   * E_REMOTE_EMPTY 引导。失败一律是 typed 结果（E_GIT/E_AUTH/E_HTTP/E_FS，可重试），
   * 页面仍保留「重试」，绝不提示用户「先拉取 / 首次克隆」。
   */
  async ensureRepoInitialised(): Promise<GitSyncResult> {
    const guard: SyncPreconditionResult = this.precondition(false);
    const problem: string = this.validateForSync();

    if (!guard.ok || problem.length > 0)
    {

      return rejected('同步失败', guard.ok ? problem : guard.message);
    }
    try {
      await this.callBridge('clone', this.configArgs());
      const ok: GitSyncResult = { ok: true, code: '', message: syncedTextNow() };
      return ok;
    } catch (error) {
      // 静默初始化失败要照常走三态失败行 + 重试，不把桥的内部不变量文案抛给用户。
      return failed('同步失败', error as Object);
    }
  }

  // -------------------------------------------------------------- 附件按天 zip（JSZip 在桥里）

  /**
   * 把若干条目写进（或合并进）一个 zip：`zipUpsert(archivePath, entries)`。
   *
   * 桥里用 JSZip（两端 WebView 都有），本方法只负责分块 base64 与错误归一。
   */
  async zipUpsert(archivePath: string, entries: ZipEntryInput[]): Promise<ZipUpsertResult> {
    const payload: ZipUpsertRequest = { archivePath: archivePath, entries: entries };
    const data: ZipUpsertResult = await this.callBridgeJson<ZipUpsertResult>('zipUpsert', payload);
    return data;
  }

  /**
   * media.zip 的整包重写（导出 bundle 专用）：固定 DOS 时间 + 排序条目 ⇒ 同数据逐字节相同。
   *
   * 条目名必须形如 `<date>/<sha16>.jpg`；桥会逐条校验，绝不走附件 zip 的「合并/覆盖」语义。
   * 分块 base64 与 `zipUpsert` 一致（每块 ≤192KB 原始字节）。
   */
  async zipWriteBundle(archivePath: string, entries: ZipWriteBundleInput[]): Promise<ZipWriteBundleResult> {
    const bridgeEntries: ZipEntryInput[] = [];
    for (const item of entries) {
      const chunks: string[] = [];
      for (let offset = 0; offset < item.bytes.length; offset += ZIP_CHUNK_BYTES) {
        const end: number = Math.min(offset + ZIP_CHUNK_BYTES, item.bytes.length);
        chunks.push(GitSyncService.base64().encodeToStringSync(item.bytes.subarray(offset, end)));
      }
      bridgeEntries.push({ name: item.name, chunks: chunks });
    }
    const payload: ZipWriteBundleRequest = { archivePath: archivePath, entries: bridgeEntries };
    return await this.callBridgeJson<ZipWriteBundleResult>('zipWrite', payload);
  }

  /** 列出 zip 条目（包不存在 → 空数组）。 */
  async zipList(archivePath: string): Promise<ZipEntryInfo[]> {
    const payload: ZipListRequest = { archivePath: archivePath };
    const data: ZipListPayload = await this.callBridgeJson<ZipListPayload>('zipList', payload);
    return data.entries === undefined ? [] : data.entries;
  }

  /** 读一个 zip 条目（不存在 → null）。分块 base64 在这里拼回字节。 */
  async zipRead(archivePath: string, entryName: string): Promise<Uint8Array | null> {
    const payload: ZipReadRequest = { archivePath: archivePath, entryName: entryName };
    const data: ZipReadPayload = await this.callBridgeJson<ZipReadPayload>('zipRead', payload);
    const chunks: string[] = data.chunks === undefined ? [] : data.chunks;
    if (chunks.length === 0) {
      return null;
    }
    const parts: Uint8Array[] = [];
    let total: number = 0;
    for (let index = 0; index < chunks.length; index++) {
      const bytes: Uint8Array = GitSyncService.base64().decodeSync(chunks[index]);
      parts.push(bytes);
      total += bytes.length;
    }
    const merged: Uint8Array = new Uint8Array(total);
    let offset: number = 0;
    for (let index = 0; index < parts.length; index++) {
      merged.set(parts[index], offset);
      offset += parts[index].length;
    }
    return merged;
  }

  /**
   * 通用桥调用（args 是任意 JSON 对象，不像 `callBridge` 只接受字符串表）。
   *
   * 复用同一套 `pending` 机制与超时：失败一律抛 `SyncError`。
   * mod-app-git-bridge-ready：下发前先过就绪闸（等页面信号，最多 `READY_SIGNAL_BUDGET_MS`），
   * 超时给 typed `E_BRIDGE_CALL_TIMEOUT` + 中文一句话（含下一步），绝不无限挂。
   */
  private async callBridgeJson<T>(op: string, args: Object): Promise<T> {
    await this.ensureBridgeReady();
    const id: string = 'g' + Date.now().toString() + '-' + (++this.requestSeq).toString();
    const payload: string = JSON.stringify({ id: id, op: op, args: args });
    return new Promise<T>((resolve: (value: T) => void, reject: (error: Object) => void) => {
      const timer: number = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new SyncError(
            E_BRIDGE_CALL_TIMEOUT,
            `${E_BRIDGE_CALL_TIMEOUT}：${bridgeCallTimeoutText(REQUEST_TIMEOUT_MS)}`
          )
        );
      }, REQUEST_TIMEOUT_MS);
      const pending: PendingRequest = {
        resolve: (event: BridgeEvent) => {
          if (event.ok === true) {
            resolve(event.data as T);
          } else {
            const failure: BridgeEventError | undefined = event.error;
            const code: string =
              failure === undefined || failure.code === undefined || failure.code.length === 0
                ? 'E_GIT'
                : failure.code;
            const text: string =
              failure === undefined || failure.message === undefined ? '桥调用失败' : failure.message;
            reject(this.failureOf(code, text));
          }
        },
        reject: reject,
        timer: timer
      };
      this.pending.set(id, pending);
      this.runScript('window.ScheduleGitBridge && window.ScheduleGitBridge.call(' + JSON.stringify(payload) + ')');
    });
  }

  // -------------------------------------------------------------- 就绪状态与前置守卫

  /**
   * 同步内核现在**能不能接调用**（幂等判定，不产生副作用）。
   *
   * 语义（mod-app-git-bridge-ready 明确写死，改之前先读 `model/bridgeReadiness.ts`）：
   * - `ready`：页面回传过就绪信号（代理真的调得通），可以直接下发；
   * - `waiting`：握手在飞（刚 register + refresh，页面正在重试调用代理）。这里返回 true 是
   *   **允许发起**而不是**允许盲调**：每一次真正的桥调用入口都会先 `awaitBridgeReady()`，
   *   等不到信号就抛 typed `E_BRIDGE_NOT_READY`（可重试），绝不会把调用打到未注册的代理上。
   *   把 waiting 也算「可以接」的原因：启动自动同步只被触发一次（`homeStartupSync` 的
   *   deferred 只有一次消费机会），若这里报未就绪，冷启动的那次同步就再也没人补。
   */
  isBridgeReady(): boolean {
    return this.bridgeReady || this.handshakePending();
  }

  /** 是否已收到过就绪信号（严格版：只认页面回传，供诊断 / 断言用）。 */
  isBridgeVerified(): boolean {
    return this.bridgeReady;
  }

  /** 握手是否在飞（已武装、还没被接受、也没超时）。 */
  private handshakePending(): boolean {
    return this.bridgeState.phase === 'waiting';
  }

  /**
   * 等就绪信号（**有界**）。
   *
   * 这是「不盲调」的唯一闸：返回 true 才允许下发桥调用；false 表示预算内没等到信号
   * （调用方据此给 typed `E_BRIDGE_NOT_READY` + 中文下一步，UI 必须离开「读取中…」）。
   * 不靠定时器轮询判断就绪，定时器只用来**给等待设上限**。
   */
  awaitBridgeReady(budgetMs: number): Promise<boolean> {
    if (this.bridgeReady) {
      return Promise.resolve(true);
    }
    if (this.bridgeState.token.length === 0) {
      // 从没武装过：先按「注册 + 刷新」武装一次，再等信号
      this.registerProxy();
    } else if (this.bridgeState.phase === 'failed') {
      // 上一轮已失败：重新武装（同一页面，不重复刷新），等下一次信号
      this.handshakeSeq = this.handshakeSeq + 1;
      this.bridgeState = readinessArm(this.bridgeState, `h${this.handshakeSeq}-${Date.now()}`, Date.now(), false);
    }
    this.wakePageHandshake();
    const budget: number = budgetMs > 0 ? budgetMs : 1;
    return new Promise<boolean>((resolve: (value: boolean) => void): void => {
      const waiter: ReadyWaiter = { resolve: resolve, timer: 0 };
      waiter.timer = setTimeout((): void => {
        this.removeWaiter(waiter);
        this.bridgeState = readinessExpired(this.bridgeState, Date.now(), budget);
        resolve(false);
      }, budget);
      this.readyWaiters.push(waiter);
    });
  }

  /**
   * 页面回传就绪信号（new proxy method；JS 同步调用，返回值是应答 JSON）。
   *
   * 接受条件是三件事同时成立：令牌等于当前握手令牌、页面在本次武装之后加载、页面身份没被更旧的
   * 一页占过。第一条挡「刷新前的旧页面」，第二条挡「旧页面抢在销毁前发信号」，第三条只做幂等。
   * 令牌对不上时把**当前令牌递回去**，页面下一轮就用新令牌重发——不靠 ArkTS 主动轮询。
   */
  onBridgeReady(json: string): string {
    let signal: BridgeSignal = { token: '', pageId: '', pageAtMs: 0 };
    try {
      const parsed: HostSignal = JSON.parse(json) as HostSignal;
      signal = {
        token: parsed.token === undefined ? '' : parsed.token,
        pageId: parsed.pageId === undefined ? '' : parsed.pageId,
        pageAtMs: parsed.pageAtMs === undefined ? 0 : parsed.pageAtMs
      };
    } catch (error) {
      return this.signalReply(false);
    }
    if (readinessIsStale(this.bridgeState, signal)) {
      // 旧页面 / 旧令牌：不认，但把当前令牌递回去让它自己跟上（不做第二套轮询）
      return this.signalReply(false);
    }
    const next: BridgeReadiness = readinessAccept(this.bridgeState, signal);
    const accepted: boolean = readinessReady(next);
    if (accepted) {
      this.bridgeState = next;
      this.bridgeReady = true;
      this.bridgeError = '';
      this.settleWaiters(true);
    }
    return this.signalReply(accepted);
  }

  /** 握手应答：`{ accept, token }`（页面据此采纳令牌 / 决定是否停下来）。 */
  private signalReply(accepted: boolean): string {
    const reply: HostSignalReply = { accept: accepted, token: this.bridgeState.token };
    return JSON.stringify(reply);
  }

  /** 唤醒页面握手：让页面重新尝试调用代理（脚本注入，不是就绪判定）。 */
  private wakePageHandshake(): void {
    this.runScript(
      'window.ScheduleGitBridge && window.ScheduleGitBridge.announceReady && window.ScheduleGitBridge.announceReady()'
    );
  }

  /** 结算全部等待者：收到信号 → true；注册失败 → false。 */
  private settleWaiters(ok: boolean): void {
    const waiters: ReadyWaiter[] = this.readyWaiters;
    this.readyWaiters = [];
    for (let index = 0; index < waiters.length; index++) {
      clearTimeout(waiters[index].timer);
      waiters[index].resolve(ok);
    }
  }

  /** 从等待队列里摘掉一个（超时路径用；已结算的队列会被整体替换，摘不到也无害）。 */
  private removeWaiter(waiter: ReadyWaiter): void {
    const index: number = this.readyWaiters.indexOf(waiter);
    if (index >= 0) {
      this.readyWaiters.splice(index, 1);
    }
  }

  /**
   * 每次桥调用前的就绪闸：没收到信号就先有界等待，等不到抛 typed 中文失败。
   *
   * 为什么每次调用都过一遍而不是只在第一次：`refresh()` / 页面重建会把「就绪」清掉，
   * 上一次的 ready 不能当作这一次的许可证。
   */
  private async ensureBridgeReady(): Promise<void> {
    if (this.bridgeReady) {
      return;
    }
    const ok: boolean = await this.awaitBridgeReady(READY_SIGNAL_BUDGET_MS);
    if (ok) {
      return;
    }
    throw new SyncError(
      E_BRIDGE_NOT_READY,
      `${E_BRIDGE_NOT_READY}：${bridgeNotReadyText(READY_SIGNAL_BUDGET_MS)}`
    );
  }

  /**
   * 标记桥就绪（旧入口，保留兼容）。
   *
   * **不再直接置 true**：`onPageEnd` 只说明页面加载完了，不说明代理解得通。现在等价于
   * 「重新武装握手」，真正的置位只发生在页面回传信号之后。
   */
  markBridgeReady(): void {
    this.registerProxy();
  }

  /** 桥加载失败：置未就绪并记下原因（页面据此禁用「立即同步」并展示）。 */
  markBridgeFailed(reason: string): void {
    this.bridgeReady = false;
    this.bridgeError = reason;
    this.bridgeState = readinessFail(this.bridgeState, E_BRIDGE_NOT_READY);
    this.settleWaiters(false);
  }

  /** 桥不可用的原因（`bridgeReady === true` 时为空串）。 */
  bridgeFailure(): string {
    return this.bridgeError;
  }

  /**
   * 同步前置守卫（**永不抛异常**）：忙 → 桥未就绪 → 仓库地址为空。
   * 结论来自纯函数 `model/syncGuard.ts`，与页面/控制器共用一套文案。
   */
  private precondition(busy: boolean): SyncPreconditionResult {
    const input: SyncPreconditionInput = {
      repoUrl: this.config.repoUrl,
      token: this.config.token,
      // 「能不能接调用」：ready 或握手在飞都算可接；真正的盲调风险由 ensureBridgeReady() 兜住。
      bridgeReady: this.isBridgeReady(),
      busy: busy
    };
    return checkSyncPrecondition(input);
  }

  /**
   * 状态：当前分支 / HEAD / ahead / behind / 冲突 / 本地改动 / 远端是否可连。
   *
   * **不抢重入闸**（只读）：`status` 只读本机仓库 + 发一次 `info/refs` 探测，不写工作副本、
   * 不写远端，**不会覆盖任何同步结果**；而且设置页每次同步结束都要立刻刷新状态，拦它只会
   * 让用户看到「正在同步，不能查看状态」的噪音。代价是同步进行中查出来的可能是中间态
   * （例如刚被附件守卫挪走的 zip 暂时看不到），这是可接受的信息精度损失，不是数据风险。
   *
   * @param withProbe 是否额外发一次真实的 `info/refs` 探测（默认 true）。
   *                  页面里「同步完成后刷新状态」用 `false`：只看本地仓库，不额外联网。
   */
  async status(withProbe: boolean = true): Promise<GitSyncResult> {
    const guard: SyncPreconditionResult = this.precondition(false);
    if (!guard.ok) {
      return rejected('查询失败', guard.message);
    }
    const problem: string = this.validateForStatus();
    if (problem.length > 0) {
      return rejected('查询失败', problem);
    }
    // mod-sync-silent-autoinit：查看状态 / 测试连接都先静默初始化，再看真实远端状态。
    const init: GitSyncResult = await this.ensureRepoInitialised();
    if (!init.ok) {
      return init;
    }
    try {
      const args: Record<string, string> = this.configArgs();
      // 带 probe 的「查看状态」要求 ahead/behind/equal 是真值：桥先 fetch 更新跟踪引用。
      args['fetchRemote'] = withProbe ? 'true' : 'false';
      const event: BridgeEvent = await this.callBridge('status', args);
      const data: StatusPayload = event.data === undefined ? {} : event.data as StatusPayload;
      const view: SyncStatusView = this.statusViewOf(data);
      let diagnostics: string = describeSyncStatus(view);
      // E_BRIDGE 的原始 JS 文案只在这里出现（前缀可检索）；用户可见状态行永不读它。
      if (this.bridgeDiagnostic.length > 0) {
        diagnostics = diagnostics + this.bridgeDiagnostic;
      }
      const remoteError: string = GitSyncService.textOf(data.remoteError, '');
      if (remoteError.length > 0) {
        diagnostics = diagnostics + '｜远端刷新失败：' + remoteError;
      }
      const result: GitSyncResult = {
        ok: true,
        message: syncedTextNow(),
        diagnostics: diagnostics,
        branch: view.branch,
        ahead: view.ahead,
        behind: view.behind,
        conflicts: view.conflicts,
        diverged: view.diverged,
        changedCount: view.changedCount,
        initialized: view.initialized,
        remoteConfigured: view.remoteConfigured
      };
      if (withProbe) {
        const probe: RemoteProbe = await this.probeRemote();
        result.diagnostics = diagnostics + '｜连接 ' + probe.detail;
      }
      return result;
    } catch (error) {
      return failed('查询失败', error as Object);
    }
  }

  /**
   * 桥的 status 载荷 → 纯逻辑视图（页面文案由 `describeSyncStatus` 统一生成）。
   *
   * 一律走 `textOf` / `numberOf`：桥里「没有值」是 **null**（`report.branch = null`），
   * 直接 `.length` 会抛 TypeError（历史上这类异常被 catch 成「查询失败」）。
   */
  private statusViewOf(data: StatusPayload): SyncStatusView {
    const remoteUrl: string = GitSyncService.textOf(data.remoteUrl, '');
    const targetText: string = GitSyncService.textOf(data.targetBranch, '');
    const headText: string = GitSyncService.textOf(data.head, '');
    const currentText: string = GitSyncService.textOf(data.branch, '');
    let branch: string = this.branchName();
    if (targetText.length > 0) {
      branch = targetText;
    } else if (currentText.length > 0) {
      branch = currentText;
    }
    const lastCommit: CommitPayload | null | undefined = data.lastCommit;
    let lastCommitMessage: string = '';
    if (lastCommit !== undefined && lastCommit !== null) {
      lastCommitMessage = GitSyncService.textOf(lastCommit.message, '');
    }
    const changedCount: number = GitSyncService.numberOf(data.changedCount, 0);
    const view: SyncStatusView = {
      initialized: data.initialized === true,
      branch: branch,
      head: headText,
      ahead: GitSyncService.numberOf(data.ahead, 0),
      behind: GitSyncService.numberOf(data.behind, 0),
      diverged: data.diverged === true,
      conflicts: GitSyncService.numberOf(data.conflicts, 0),
      changedCount: changedCount,
      // mod-app-pending-upload-diagnosis：脏路径里有本机永远不会上传的部分（devices/**、仓库根文件、
      // 写入残留），单独计数交给措辞层点名——不能把它们继续算进「待上传」的承诺里。
      notUploadableCount: GitSyncService.notUploadableOf(data.changed, changedCount),
      // mod-sync-silence-phase-b：改动数与上传状态成对输出，绝不暗示云端已经拿到这些改动。
      uploadState: GitSyncService.uploadStateOf(),
      remoteConfigured: remoteUrl.length > 0,
      lastCommitMessage: lastCommitMessage
    };
    return view;
  }

  /**
   * 脏路径前 100 行 → 「不在本机上传范围」的处数；拿不到全量时返回 `undefined`（不猜、不编造分区）。
   *
   * 只有桥回的行数与 `changedCount` 完全一致（说明没被 100 行截断）且每行都有字符串 path 时才计数；
   * 任何一行不合形就整体放弃分区，措辞退回单一「本机未上传」。分区口径由纯模型
   * `model/syncUploadScope.ts` 的 `partitionDirtyPaths` 决定（与 `syncCycle` 的提交集合同一份规则）。
   */
  private static notUploadableOf(
    rows: StatusChangedRow[] | null | undefined,
    changedCount: number
  ): number | undefined {
    if (changedCount <= 0 || rows === null || rows === undefined || !Array.isArray(rows)) {
      return undefined;
    }
    if (rows.length !== changedCount) {
      return undefined;
    }
    const paths: string[] = [];
    for (let index = 0; index < rows.length; index++) {
      const row: StatusChangedRow | null = rows[index];
      if (row === null || row === undefined) {
        return undefined;
      }
      const path: string | null | undefined = row.path;
      if (typeof path !== 'string' || path.length === 0) {
        return undefined;
      }
      paths.push(path);
    }
    return partitionDirtyPaths(paths).notUploadable.length;
  }

  /** 当前上传处境 → 诊断词；只读 status snapshot，不写盘、不触发任何同步。 */
  private static uploadStateOf(): UploadState {
    const state: string = syncStatusStore.snapshot().state;
    if (state === 'repo_public' || state === 'repo_unknown') {
      return 'blocked';
    }
    if (state === 'syncing') {
      return 'retrying';
    }
    if (state === 'failed' || state === 'past_failed') {
      return 'failed';
    }
    return 'pending';
  }

  /** 桥字段 → 字符串：非字符串（含 null/undefined）一律回落（桥用 null 表示「没有值」）。 */
  private static textOf(value: string | null | undefined, fallback: string): string {
    return typeof value === 'string' ? value : fallback;
  }

  /**
   * 工作副本脏路径（只读，给 v2 周期性决定提交集合用）。
   *
   * 与 `status()` 的区别：不 fetch（`fetchRemote=false`）、不探测远端、不改任何状态，
   * 只把桥 `status` 的 `changed` 行原样回传（最多 100 行，桥侧上限）。
   *
   * 为什么需要它（mod-app-pending-upload-diagnosis）：v2 周期原先只提交 union 重算过字节的路径，
   * 而应用写入器是「先写工作副本、再触发同步」，union 往往无需改写 → 本机改动永远不被提交，
   * 状态行于是永久显示「本地改动 N 处（本机未上传·待上传）」。周期拿这份实测脏路径与
   * `model/syncUploadScope.ts` 的可上传口径求交，才能把用户自己的改动真正推上去。
   */
  async v2DirtyPaths(): Promise<string[]> {
    const args: Record<string, string> = this.configArgs();
    args['fetchRemote'] = 'false';
    // b39 修复轮（P2）：这里要的是**完整**脏路径集合（周期用它算 protect），
    // 不能要状态行那份「前 100 行」的展示投影 —— 被截断的 protect 会让剩下的脏路径
    // 被 force checkout 静默覆盖，而周期又不能因此停摆（旧实现于是永久卡死）。
    // 显示 / 诊断路径（`status()`）不传这个参数，上限与字节完全不变。
    args['full'] = 'true';
    const event: BridgeEvent = await this.callBridge('status', args);
    const data: StatusPayload = event.data === undefined ? {} : event.data as StatusPayload;
    const rows: StatusChangedRow[] | null | undefined = data.changed;
    const out: string[] = [];
    if (rows === null || rows === undefined || !Array.isArray(rows)) {
      return out;
    }
    for (let index = 0; index < rows.length; index++) {
      const row: StatusChangedRow | null = rows[index];
      if (row === null || row === undefined) {
        continue;
      }
      const path: string | null | undefined = row.path;
      if (typeof path === 'string' && path.length > 0) {
        out.push(path);
      }
    }
    return out;
  }

  /** 桥字段 → 数字：非有限数字一律回落。 */
  private static numberOf(value: number | null | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  // -------------------------------------------------------------- v2 同步周期薄桥（mod-v2-sync-wiring）

  /**
   * 单一薄桥：v2 同步周期（services/gitRunner.ets 实现的 GitPort）经此调用 isomorphic-git。
   * 与 v1 的 pull/push 完全隔离：不写 devices/、不带设备范围、分支恒为 main、force 恒为 false。
   * 返回 `{ok,value,oid}`；桥报错（含 push 被拒）由 callBridge 以 SyncError 抛出。
   */
  async v2Git(op: string, args: Record<string, string>): Promise<V2GitResult> {
    const payload: Record<string, string> = this.configArgs();
    const keys: string[] = Object.keys(args);
    const problem: string = this.validateForSync();

    if (problem.length > 0)
    {
      throw new SyncError('E_INPUT', problem);
    }
    payload['op'] = op;
    for (let index = 0; index < keys.length; index++) {
      payload[keys[index]] = args[keys[index]];
    }
    const event: BridgeEvent = await this.callBridge('v2Git', payload);
    const data: V2GitResult = event.data === undefined
      ? { ok: true, value: '', oid: '' }
      : event.data as V2GitResult;
    const ok: boolean = data.ok !== false;
    const value: string = typeof data.value === 'string' ? data.value : '';
    const oid: string = typeof data.oid === 'string' ? data.oid : '';
    if (!ok) {
      throw new Error(`v2Git(${op}) 失败`);
    }
    const result: V2GitResult = { ok: ok, value: value, oid: oid };
    return result;
  }

  /**
   * 桥失败 → 用户可见 typed 错的唯一映射点。
   * E_BRIDGE 的原始 JS 文案（例如 V8 的 Cannot read properties of undefined）只写诊断成员，
   * 抛给上层的 message 恒为固定中文；stack 一律忽略。
   */
  private failureOf(code: string, rawMessage: string): SyncError {
    if (code === E_BRIDGE_CODE) {
      const safe: string = redactSecrets(typeof rawMessage === 'string' ? rawMessage : '')
        .replace(/\s+/g, ' ')
        .trim();
      const detail: string = safe.length > BRIDGE_DIAGNOSTIC_MAX
        ? safe.slice(0, BRIDGE_DIAGNOSTIC_MAX) + '…'
        : safe;
      this.bridgeDiagnostic = BRIDGE_DIAGNOSTIC_PREFIX + (detail.length > 0 ? detail : '无原始文案');
      return new SyncError(E_BRIDGE_CODE, E_BRIDGE_USER_MESSAGE);
    }
    return new SyncError(code, typeof rawMessage === 'string' ? rawMessage : '未知错误');
  }

  // -------------------------------------------------------------- 宿主代理：事件回传

  /** 桥的操作结果回传入口（JS 同步调用）。 */
  onEvent(json: string): void {
    let event: BridgeEvent;
    try {
      event = JSON.parse(json) as BridgeEvent;
    } catch (error) {
      return;
    }
    const id: string = event.id === undefined ? '' : event.id;
    const pending: PendingRequest | undefined = this.pending.get(id);
    if (pending === undefined) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (event.ok === true) {
      pending.resolve(event);
      return;
    }
    const failure: BridgeEventError = event.error === undefined ? {} : event.error;
    const code: string = failure.code === undefined ? 'E_GIT' : failure.code;
    const text: string = failure.message === undefined ? '未知错误' : failure.message;
    pending.reject(this.failureOf(code, text));
  }

  /** 把 HTTP 结果送回桥（由 httpRequest 内部调用）。 */
  onHttpResult(json: string): void {
    const script: string =
      'window.ScheduleGitBridge && window.ScheduleGitBridge.onHttpResult(' + JSON.stringify(json) + ')';
    this.runScript(script);
  }

  // -------------------------------------------------------------- 宿主代理：文件系统（同步）

  readFileBase64(path: string): string {
    const target: string = normalizePath(path);
    if (!this.fileExists(target)) {
      return '';
    }
    let file: fs.File | null = null;
    try {
      file = fs.openSync(target, fs.OpenMode.READ_ONLY);
      const info: fs.Stat = fs.statSync(target);
      const size: number = info.size;
      if (size <= 0) {
        return '';
      }
      const buffer: ArrayBuffer = new ArrayBuffer(size);
      const readLength: number = fs.readSync(file.fd, buffer);
      if (readLength <= 0) {
        return '';
      }
      const bytes: Uint8Array = new Uint8Array(buffer, 0, readLength);
      return GitSyncService.base64().encodeToStringSync(bytes);
    } catch (error) {
      return '';
    } finally {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch (error) {
          // 关闭失败不影响读取结果
        }
      }
    }
  }

  writeFileBase64(path: string, base64: string): boolean {
    const target: string = normalizePath(path);
    this.mkdirp(dirnameOf(target));
    const decoded: Uint8Array = GitSyncService.base64().decodeSync(base64);
    const bytes: Uint8Array = new Uint8Array(decoded.length);
    bytes.set(decoded);
    let file: fs.File | null = null;
    // 打开也在 try 内且带 catch：ENOTDIR / EACCES 归一为 false（桥侧转 typed E_FS），
    // 绝不让 openSync 的异常穿过 JS 代理落到 ArkUI 的构建/刷新路径上。
    try {
      file = fs.openSync(
        target,
        fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC
      );
      if (bytes.length > 0) {
        fs.writeSync(file.fd, bytes.buffer as ArrayBuffer);
      }
    } catch (error) {
      return false;
    } finally {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch (error) {
          // 关闭失败按写入成功处理（内容已落盘）
        }
      }
    }
    return true;
  }

  fileExists(path: string): boolean {
    try {
      return fs.accessSync(normalizePath(path));
    } catch (error) {
      return false;
    }
  }

  mkdirp(path: string): boolean {
    const target: string = normalizePath(path);
    if (target.length === 0 || target === '/' || target === '.') {
      return true;
    }
    // stat / mkdir 都经 typed 纯层：目标不存在是常态（不记日志），
    // 路径被文件挡住（ENOTDIR）或权限失败则记一次日志，但依旧不抛。
    const existing = safeCall<fs.Stat>(target, (): fs.Stat => fs.statSync(target));
    if (existing.ok && existing.value !== null && existing.value.isDirectory()) {
      return true;
    }
    const parent: string = dirnameOf(target);
    if (parent.length > 0 && parent !== target) {
      this.mkdirp(parent);
    }
    safeCall<void>(target, (): void => {
      fs.mkdirSync(target);
    }, logFsSafety);
    return true;
  }

  /**
   * 目录列举（WebView 桥代理，同步）。**永不抛**：异常在纯层归一成 typed 失败，
   * 返回带 `__fsFailure` 的信封；桥侧 fs adapter 据此变成带 ENOENT code 的 rejected promise，
   * 绝不谎报成空目录（那会让 unborn `.git` 被误判为空仓库）。
   */
  readdir(path: string): string {
    const target: string = normalizePath(path);
    const listed: FsListResult = safeList(target, (p: string): string[] => fs.listFileSync(p), logFsSafety);
    if (!listed.ok) {
      return bridgeFailureEnvelope(listed);
    }
    return JSON.stringify(listed.names);
  }

  /** UI / 构建侧目录列举：typed 结果，永不抛；缺目录 / 被文件挡住 = 没有 issue 可报。 */
  readdirTyped(path: string): FsListResult {
    return safeList(normalizePath(path), (p: string): string[] => fs.listFileSync(p), logFsSafety);
  }

  /** stat 同样 defensive：失败返回带 code 的失败信封，绝不跨 JS 代理抛成 fatal Js Error。 */
  stat(path: string): string {
    const target: string = normalizePath(path);
    const result = safeCall<fs.Stat>(target, (): fs.Stat => fs.statSync(target), logFsSafety);
    if (!result.ok || result.value === null) {
      const failed: FsListResult = { ok: false, names: [], code: result.code, path: target };
      return bridgeFailureEnvelope(failed);
    }
    const info: fs.Stat = result.value;
    const isDir: boolean = info.isDirectory();
    let mode: number = isDir ? MODE_DIR : MODE_FILE;
    if (info.mode > 0) {
      mode = info.mode;
    }
    const payload: StatPayload = {
      mode: mode,
      size: info.size,
      mtimeMs: info.mtime * 1000,
      type: isDir ? 'dir' : 'file'
    };
    return JSON.stringify(payload);
  }

  unlink(path: string): boolean {
    try {
      fs.unlinkSync(normalizePath(path));
      return true;
    } catch (error) {
      return false;
    }
  }

  rename(oldPath: string, newPath: string): boolean {
    const from: string = normalizePath(oldPath);
    const to: string = normalizePath(newPath);
    this.mkdirp(dirnameOf(to));
    try {
      fs.renameSync(from, to);
      return true;
    } catch (error) {
      return false;
    }
  }

  /** 仓库工作副本根目录：`<filesDir>/git-repo`（绝对路径、`/` 分隔）。 */
  getRepoRoot(): string {
    const filesDir: string =
      GitSyncService.filesDirOverride.length > 0
        ? GitSyncService.filesDirOverride
        : this.resolveFilesDir();
    const root: string = normalizePath(filesDir) + '/' + REPO_DIR_NAME;
    this.mkdirp(root);
    return root;
  }

  // -------------------------------------------------------------- 宿主代理：HTTP（异步）

  /**
   * 桥发起的 HTTP 请求。请求完成（成功或失败）后统一通过
   * `controller.runJavaScript("window.ScheduleGitBridge.onHttpResult(...)")` 回传。
   * 注意：token 只出现在 Authorization 头里，本方法不打印任何请求头。
   */
  httpRequest(id: string, optionsJson: string): void {
    let options: BridgeHttpOptions;
    try {
      options = JSON.parse(optionsJson) as BridgeHttpOptions;
    } catch (error) {
      this.deliverHttpFailure(id, '', 'E_HTTP', 'HTTP 请求参数不是合法 JSON');
      return;
    }
    const url: string = options.url === undefined ? '' : options.url;
    if (url.length === 0) {
      this.deliverHttpFailure(id, '', 'E_HTTP', 'HTTP 请求缺少 url');
      return;
    }
    const method: http.RequestMethod = mapHttpMethod(options.method === undefined ? 'GET' : options.method);
    const headers: Record<string, string> = options.headers === undefined ? EMPTY_HEADERS : options.headers;
    const bodyBase64: string = options.bodyBase64 === undefined ? '' : options.bodyBase64;
    const body: ArrayBuffer | string = bodyBase64.length > 0 ? this.decodeToArrayBuffer(bodyBase64) : '';
    const requestOptions: http.HttpRequestOptions = {
      method: method,
      header: headers,
      expectDataType: http.HttpDataType.ARRAY_BUFFER,
      connectTimeout: HTTP_CONNECT_TIMEOUT_MS,
      readTimeout: HTTP_READ_TIMEOUT_MS,
      extraData: body
    };
    const request: http.HttpRequest = http.createHttp();
    request.request(url, requestOptions).then((response: http.HttpResponse) => {
      const result: BridgeHttpResult = {
        id: id,
        url: url,
        statusCode: response.responseCode,
        statusMessage: statusTextOf(response.responseCode),
        headers: this.normalizeHeaders(response.header as Record<string, string>),
        bodyBase64: this.bodyToBase64(response.result)
      };
      this.safeDestroy(request);
      this.onHttpResult(JSON.stringify(result));
    }).catch((error: BusinessError) => {
      this.safeDestroy(request);
      this.deliverHttpFailure(id, url, 'E_HTTP', '网络请求失败：' + error.message);
    });
  }

  // -------------------------------------------------------------- 内部：桥调用

  private async callBridge(op: string, args: Record<string, string>): Promise<BridgeEvent> {
    // 先过就绪闸：页面没回传就绪信号就绝不把调用打到未注册的代理上（真机 FindObject 的根因）。
    await this.ensureBridgeReady();
    const id: string = 'g' + Date.now().toString() + '-' + (++this.requestSeq).toString();
    const request: BridgeCallRequest = { id: id, op: op, args: args };
    const payload: string = JSON.stringify(request);
    return new Promise<BridgeEvent>((resolve: (event: BridgeEvent) => void, reject: (error: Object) => void) => {
      const timer: number = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new SyncError(
            E_BRIDGE_CALL_TIMEOUT,
            `${E_BRIDGE_CALL_TIMEOUT}：${bridgeCallTimeoutText(REQUEST_TIMEOUT_MS)}`
          )
        );
      }, REQUEST_TIMEOUT_MS);
      const pending: PendingRequest = { resolve: resolve, reject: reject, timer: timer };
      this.pending.set(id, pending);
      this.runScript('window.ScheduleGitBridge && window.ScheduleGitBridge.call(' + JSON.stringify(payload) + ')');
    });
  }

  private runScript(script: string): void {
    try {
      this.controller.runJavaScript(script).catch(() => {
        // 页面已销毁/未加载完成：桥内有超时兜底，等待方会收到超时错误
      });
    } catch (error) {
      // 控制器未绑定：同上
    }
  }

  private deliverHttpFailure(id: string, url: string, code: string, message: string): void {
    const failure: BridgeHttpResult = {
      id: id,
      url: url,
      statusCode: 0,
      statusMessage: message,
      headers: EMPTY_HEADERS,
      bodyBase64: '',
      error: { code: code, message: message }
    };
    this.onHttpResult(JSON.stringify(failure));
  }

  private safeDestroy(request: http.HttpRequest): void {
    try {
      request.destroy();
    } catch (error) {
      // 已销毁/未开始：忽略
    }
  }

  private decodeToArrayBuffer(base64: string): ArrayBuffer {
    const decoded: Uint8Array = GitSyncService.base64().decodeSync(base64);
    const copy: Uint8Array = new Uint8Array(decoded.length);
    copy.set(decoded);
    return copy.buffer as ArrayBuffer;
  }

  private base64Text(text: string): string {
    const encoder: util.TextEncoder = new util.TextEncoder();
    return GitSyncService.base64().encodeToStringSync(encoder.encodeInto(text));
  }

  private bodyToBase64(result: ArrayBuffer | Object | string): string {
    if (result instanceof ArrayBuffer) {
      return GitSyncService.base64().encodeToStringSync(new Uint8Array(result));
    }
    if (typeof result === 'string') {
      return this.base64Text(result);
    }
    return '';
  }

  private normalizeHeaders(header: Record<string, string>): Record<string, string> {
    const result: Record<string, string> = {};
    const keys: string[] = Object.keys(header);
    for (let index = 0; index < keys.length; index++) {
      const key: string = keys[index];
      result[key.toLowerCase()] = header[key];
    }
    return result;
  }

  private resolveFilesDir(): string {
    const context: common.UIAbilityContext = getContext() as common.UIAbilityContext;
    return context.filesDir;
  }

  // -------------------------------------------------------------- 内部：配置与校验

  /**
   * 本次 HTTPS 认证使用的用户名。
   *
   * - 手填了用户名 → 一律用用户的（Gitee = 登录名；组织仓库时 owner 不是登录名，必须能手改）；
   * - 没填 → 按仓库地址推断（Gitee 取 owner），GitHub 等回落 `x-access-token`。
   */
  private authUsername(): string {
    const platform: string = this.config.platform === undefined ? '' : this.config.platform;
    const username: string = this.config.gitUsername === undefined ? '' : this.config.gitUsername;
    const inferred: string = httpsAuthUsername(platform, this.config.repoUrl, username);
    if (inferred.length > 0) {
      return inferred;
    }
    // 推不出来（Gitee 且地址不标准）：保持旧行为，由 assertHttpsUsername 给可读错误
    return resolveGitUsername(platform, username);
  }

  /** 生效分支名（空值回落 `main`；桥那边也有一层同样的兜底）。 */
  private branchName(): string {
    const branch: string = this.config.branch.trim();
    return branch.length > 0 ? branch : DEFAULT_BRANCH;
  }

  private configArgs(): Record<string, string> {
    const args: Record<string, string> = {
      'repoUrl': this.config.repoUrl,
      'branch': this.branchName(),
      'deviceId': this.config.deviceId,
      'token': this.config.token,
      'authorName': this.config.authorName,
      'authorEmail': this.config.authorEmail,
      // 桥的 onAuth 用这个用户名（Gitee = 登录名；GitHub = x-access-token）
      'username': this.authUsername(),
      // mod-sync-silent-autoinit：App 侧每次调用都带这个开关，桥内所有需要仓库的 op
      // 据此先跑静默初始化；直接调桥的单测不带它，旧内部不变量断言保持不变。
      'autoInit': 'true'
    };
    return args;
  }

  private validateForSync(): string {
    const config: GitSyncConfig = this.config;
    if (config.repoUrl.length === 0) {
      return '请先在设置页填写仓库地址（HTTPS）';
    }
    if (config.repoUrl.indexOf('https://') !== 0 && config.repoUrl.indexOf('http://') !== 0) {
      return '仓库地址必须以 https:// 开头（本应用不支持 SSH）';
    }
    // A1：认证方式。SSH 在本版本没有传输层（isomorphic-git 只实现 HTTP(S)），
    // 必须在发请求前拦住并说明原因，不能装作能同步。
    const authMode: string = config.authMode === undefined ? AUTH_HTTPS : config.authMode;
    const authBlocker: string = describeAuthModeBlocker(authMode);
    if (authBlocker.length > 0) {
      return authBlocker;
    }
    // A2：分支名。空/非法给可读错误（不再只是「请填写分支名」）。
    const branchProblem: string = validateBranchName(config.branch);
    if (branchProblem.length > 0) {
      return branchProblem;
    }
    if (config.token.length === 0) {
      return '请填写访问令牌（GitHub/Gitee Personal Access Token）';
    }
    // P0：Gitee 的 HTTPS 用户名必须=登录名（token 只作密码），不能兜底 x-access-token，
    // 否则一定 401。这里在**发请求前**拦住，任何情况下都不打网络。
    // 主表单不再要求手填用户名：能按仓库地址推断出 Gitee owner 时用推断值，推不出来才算问题。
    const usernameProblem: string | null = assertHttpsUsername(
      config.platform === undefined ? '' : config.platform,
      authMode,
      this.authUsername()
    );
    if (usernameProblem !== null) {
      return usernameProblem;
    }
    return '';
  }

  private validateForStatus(): string {
    if (!this.ready) {
      return '同步页面尚未就绪：请等待 Web 页面回传就绪信号（注册代理后会自动重试，无需手动操作）';
    }
    return '';
  }

  // -------------------------------------------------------------- 内部：远端连通性探测

  /**
   * 用一次真实的 `GET <repo>/info/refs?service=git-upload-pack` 判断远端是否可连。
   * 200 = 可连；401/403 = 可连但 token 无效；404 = 仓库不存在；其它/异常 = 不可连。
   */
  private async probeRemote(): Promise<RemoteProbe> {
    const repoUrl: string = this.config.repoUrl;
    if (repoUrl.length === 0) {
      const missing: RemoteProbe = { reachable: false, statusCode: 0, detail: '未配置仓库地址' };
      return missing;
    }
    const base: string = repoUrl.replace(/\/+$/, '');
    const url: string = base + '/info/refs?service=git-upload-pack';
    const headers: Record<string, string> = { 'User-Agent': 'arkui-schedule' };
    if (this.config.token.length > 0) {
      headers['Authorization'] = 'Basic ' + this.base64Text(this.authUsername() + ':' + this.config.token);
    }
    const requestOptions: http.HttpRequestOptions = {
      method: http.RequestMethod.GET,
      header: headers,
      expectDataType: http.HttpDataType.ARRAY_BUFFER,
      connectTimeout: HTTP_CONNECT_TIMEOUT_MS,
      readTimeout: HTTP_READ_TIMEOUT_MS
    };
    const request: http.HttpRequest = http.createHttp();
    try {
      const response: http.HttpResponse = await request.request(url, requestOptions);
      const code: number = response.responseCode;
      if (code === 200) {
        const okProbe: RemoteProbe = { reachable: true, statusCode: code, detail: '可连接（HTTP 200）' };
        return okProbe;
      }
      if (code === 401 || code === 403) {
        const authProbe: RemoteProbe = {
          reachable: true,
          statusCode: code,
          detail: '可连接但认证失败（HTTP ' + code.toString() + '），请检查 token 权限'
        };
        return authProbe;
      }
      if (code === 404) {
        const notFound: RemoteProbe = {
          reachable: true,
          statusCode: code,
          detail: '可连接但仓库/分支不存在（HTTP 404）'
        };
        return notFound;
      }
      const other: RemoteProbe = {
        reachable: false,
        statusCode: code,
        detail: '远端返回 HTTP ' + code.toString()
      };
      return other;
    } catch (error) {
      const failedProbe: RemoteProbe = {
        reachable: false,
        statusCode: 0,
        detail: '不可连接（' + messageOf(error as Object) + '）'
      };
      return failedProbe;
    } finally {
      this.safeDestroy(request);
    }
  }
}
