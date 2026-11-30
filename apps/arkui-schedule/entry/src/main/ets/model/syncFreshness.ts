/**
 * 同步结果「新鲜度」文案的纯函数（mod-sync-truth，R2）。
 *
 * 为什么单独一层：重启后从偏好读回的成功只是**历史事件**，`已同步` 是当前状态声明，
 * 没有周期在途/刚完成的证据就不能说。这里把「持久化成功 → 只报时间戳」与
 * 「本进程实时成功 → 保留既有 `已同步 · HH:MM`」收敛成一个零 SDK、零 IO 的 total function，
 * Node 通过 `tools/tsconfig.json` 直接测（model 目录下的 *.ts 已在 include 内）。
 *
 * 时间只从入参 `atMs` / `nowMs` 取，不读墙钟；`nowMs` 只用于拒绝「未来成功」这种不可能被证明的戳，
 * **不做陈旧度降级**：再旧的 `上次同步 MM-DD HH:MM` 都是真命题，而 `已同步` 不是。
 *
 * `ok === false` 时返回空串：失败文案（含 typed 原因）由调用方按原路径生成，
 * 本函数绝不覆盖、不重分类、不削弱既有失败断言。
 */

/** 一次同步结果的四个事实：是否来自持久化 / 发生时刻 / 参照时刻 / 是否成功。 */
export interface SyncFreshnessInput {
  persisted: boolean;
  /** 毫秒时间戳（本机）；非法（非有限或 ≤0）视为「无法证明发生过」。 */
  atMs: number;
  /** 参照「现在」的毫秒时间戳；非法时跳过未来校验。 */
  nowMs: number;
  /** true = 成功；false = 失败（本函数不产出失败文案）。 */
  ok: boolean;
}

/** 持久化成功的唯一声明：时间戳，不含任何当前态词。 */
export const TEXT_LAST_SYNC_PREFIX: string = '上次同步 ';

/** 本进程实时成功的既有文案前缀（逐字保持不变）。 */
export const TEXT_LIVE_SYNCED_PREFIX: string = '已同步 · ';

/** 没有可证明的时刻时的中性面（与 syncStatusPersist.TEXT_NEVER 同形）。 */
export const TEXT_NO_KNOWN_SYNC: string = '尚未同步';

/**
 * 失败后的下一步（R8）：名字必须是真实存在的触发器。
 * `Home.ets:268`（onPageShow → maybeForegroundSync）、`:227`（subscribeNetworkRegain → :387）
 * 确实会经 globalRefreshCoordinator 再跑一次周期；5 分钟前台冷却由 syncTriggerPolicy 决定。
 * 没有手动重试控件，所以这句话绝不指向按钮。
 */
export const TEXT_RETRY_NEXT: string = '回到首页或切到前台时会自动再试（5 分钟内不重复）';

/** 两位补零。 */
function two(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

function validMs(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** 本机 `HH:MM`；非法时刻返回空串。 */
export function clockOf(atMs: number): string {
  if (!validMs(atMs)) {
    return '';
  }
  const at: Date = new Date(atMs);
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** 本机 `MM-DD HH:MM`；非法时刻返回空串。 */
export function stampOf(atMs: number): string {
  if (!validMs(atMs)) {
    return '';
  }
  const at: Date = new Date(atMs);
  return `${two(at.getMonth() + 1)}-${two(at.getDate())} ${clockOf(atMs)}`;
}

/**
 * 事实 → 精确状态文案：
 * - `ok=false` → `''`：失败路径原样留给调用方；
 * - 无合法时刻 / 未来时刻 → `尚未同步`（不编造任何成功声明）；
 * - 本进程实时成功 → `已同步 · HH:MM`（既有字符串不变）；
 * - 持久化成功 → `上次同步 MM-DD HH:MM`（无论多旧都只报时间戳）。
 */
export function syncFreshnessText(input: SyncFreshnessInput): string {
  if (!input.ok) {
    return '';
  }
  if (!validMs(input.atMs)) {
    return TEXT_NO_KNOWN_SYNC;
  }
  if (validMs(input.nowMs) && input.atMs > input.nowMs) {
    return TEXT_NO_KNOWN_SYNC;
  }
  if (!input.persisted) {
    return TEXT_LIVE_SYNCED_PREFIX + clockOf(input.atMs);
  }
  const stamp: string = stampOf(input.atMs);
  return stamp.length > 0 ? TEXT_LAST_SYNC_PREFIX + stamp : TEXT_NO_KNOWN_SYNC;
}
