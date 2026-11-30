/**
 * 面板状态真值（b24 / R3 + R7）：把 in-process v2 运行时的最近一次结论投影成一行安全文案。
 *
 * 纪律（与 cycle.ts 的四类安全文案同一口径）：
 *   - 只输出固定白名单文案 + 固定 typed 码表；运行时 `message` 可能带绝对路径 / 令牌，
 *     **绝不原样送进面板**，只有逐字审查过的既有安全文案才允许直通；
 *   - 失败一律「typed 原因 + 下一步 + 本轮未同步」，绝不冒充成功；
 *   - 最新结论成功 / 没有运行时状态 / 状态畸形 ⇒ 空串，今天的 `已同步 · HH:MM` 逐字不变。
 */
import { REPO_VISIBILITY_MESSAGES } from '../remote/repoVisibility.js'
import {
  FF_FAILED_MESSAGE,
  LOCAL_PENDING_MESSAGE,
  NOT_SYNCED_MESSAGE,
} from './cycle.js'

/**
 * 已逐字审查过「不带正文 / 路径 / URL / 令牌，且自带下一步」的既有文案。
 * 命中就原样复用（不造第二套措辞），未命中一律走固定 typed 码表。
 */
const SAFE_KNOWN_MESSAGES: ReadonlySet<string> = new Set<string>([
  LOCAL_PENDING_MESSAGE,
  NOT_SYNCED_MESSAGE,
  FF_FAILED_MESSAGE,
  ...Object.values(REPO_VISIBILITY_MESSAGES),
])

/**
 * typed 码 → 安全面板文案。只使用 `REPO_BANNER_RULES` 已登记的码；
 * E_REPO_* 家族从既有文案表程序化带入，不在这里复制字面量（避免两份文案漂移）。
 */
export const V2_PANEL_FAILURE_COPY: Record<string, string> = {
  E_UNCONFIGURED: '尚未配置仓库地址，v2 同步未启动；下一步：在设置里填写仓库地址与访问令牌后保存',
  E_SCHEMA_UNKNOWN: '仓库索引格式无法识别，本轮未同步；下一步：确认 timeline/schema.json 由本插件写入后重试',
  E_BRANCH_MISMATCH: '仓库分支不是 main，本轮未同步；下一步：把远端默认分支改回 main 后重试',
  E_CORRUPT: '本地同步数据完整性校验失败，本轮未同步；下一步：检查本机仓库的 timeline 数据后重试',
  E_NOT_SYNCED: NOT_SYNCED_MESSAGE,
  E_PULL_FAILED: FF_FAILED_MESSAGE,
  E_LOCAL_PENDING: LOCAL_PENDING_MESSAGE,
  E_PUSH_REJECTED: '推送失败，本轮未同步；下一步：稍后重试，连续失败请检查网络、代理与令牌，并确认远端是否被其他设备推进',
  E_IO: '本地读写失败，本轮未同步；下一步：检查磁盘空间与目录权限后重试',
  E_LEGACY_UNPUSHED: '旧工作副本还有未推送数据，本轮未同步；下一步：在电脑上确认旧仓库状态后重试',
  E_INTERNAL: '同步运行时内部错误，本轮未同步；下一步：重启 DSH 后重试，持续出现请查看 DSH 日志',
}
for (const [code, copy] of Object.entries(REPO_VISIBILITY_MESSAGES)) {
  if (copy.trim() !== '' && V2_PANEL_FAILURE_COPY[code] === undefined) {
    V2_PANEL_FAILURE_COPY[code] = copy
  }
}

/** 只接受全大写 typed 码形状；路径 / 令牌 / 畸形值一律不进面板文案。 */
function safeTypedCode(code: unknown): string {
  return typeof code === 'string' && /^E_[A-Z0-9_]+$/.test(code) ? code : ''
}

const GENERIC_NEXT = '；下一步：稍后由下一次自动同步重试，持续失败请检查仓库地址与令牌'

/**
 * 唯一判定点（"prefer failure"）：
 *   - 最近一次整体失败（`ok === false`）**或** 最近一次周期失败（`cycle.ok === false`）都压过
 *     陈旧的 `lastSyncAt`；启动期失败 / 从未成功同样由 `ok === false` 覆盖（R7）。
 *   - 最新结论成功、或没有运行时状态（旧宿主未注入端口）⇒ 空串，面板走原有成功渲染。
 */
export function v2FailureTextOf(status: unknown): string {
  if (status === null || typeof status !== 'object' || Array.isArray(status)) return ''
  const view = status as { ok?: unknown; code?: unknown; message?: unknown; cycle?: unknown }
  const cycle = view.cycle
  const cycleFailed =
    cycle !== null && typeof cycle === 'object' && (cycle as { ok?: unknown }).ok === false
  if (view.ok !== false && !cycleFailed) return ''

  const message = typeof view.message === 'string' ? view.message : ''
  if (SAFE_KNOWN_MESSAGES.has(message)) return message

  const code = safeTypedCode(view.code)
  const mapped = code === '' ? undefined : V2_PANEL_FAILURE_COPY[code]
  if (mapped !== undefined && mapped.trim() !== '') return mapped
  return code === ''
    ? `自动同步未完成，本轮未同步${GENERIC_NEXT}`
    : `自动同步未完成（${code}），本轮未同步${GENERIC_NEXT}`
}

/**
 * 持久化成功只有时间戳这一个合法声明（与平板 `model/syncFreshness.ts:78-93` 同一教条）：
 * `上次同步 MM-DD HH:MM`。重启后没有在途 / 刚完成的证据，**绝不**说 `已同步`。
 * 缺戳 / 非法戳 / 未来戳 ⇒ 空串，调用方保留中性的 `尚未同步` 回退。
 */
export const LAST_SYNC_CLAIM_PREFIX = '上次同步 '

function validMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function two(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}

/** 本机 `MM-DD HH:MM`；调用方保证入参已通过 validMs。 */
function stampOf(atMs: number): string {
  const at = new Date(atMs)
  return `${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/**
 * 持久化成功时间戳声明的**契约 / 判定基准（oracle）**，不是浏览器面板的运行时判定点：
 * 浏览器半侧是单文件 bundle，不能 import 本模块，它在 `src/client.js::fmtStamp`（:931 起）
 * 刻意镜像这套规则（入参改为 `lastSyncAt` 的 ISO 字符串）。两侧不自动同步，靠
 * `test/panel-status-truth.test.mjs` 的 PT-08（:268 起）对拍同一夹具保持一致。
 *
 * `atMs` 是已落盘的成功时刻，`nowMs` 只用于拒绝未来戳，不做陈旧度降级
 * （再旧的 `上次同步` 都是真命题，而 `已同步` 不是）。
 * 时间只从入参取，不读墙钟；返回空串表示「没有可证明的时刻」。
 */
export function persistedPanelText(atMs: unknown, nowMs: unknown): string {
  if (!validMs(atMs)) return ''
  if (validMs(nowMs) && atMs > nowMs) return ''
  return LAST_SYNC_CLAIM_PREFIX + stampOf(atMs)
}
