/**
 * 目标实例解析（b51 模块 `mod-dots-remote-control-tool`）——纯逻辑，零 SDK import，Node 可直接单测。
 *
 * 本文件解决 b48 评审 P2-1：`pages/ChatDetail.ets` 曾把 `hasTargetInstance` 写成
 * 「地址非空」（`hasTargetInstance: this.remoteUrl.length > 0`），而 `model/remoteCapability.ts`
 * 把这个字段定义成「这个远程目标是否对应实例表里的一个真实实例」。地址非空只说明用户在设置里
 * 填过东西，证明不了实例表里有一行属于它——两件事不是同一个事实。
 *
 * 判据只有一条：**归一后逐字相等**。
 * - 设置里的地址与每个实例行的 `url` 都先过 `model/remoteUrl.normalizeRemoteUrl()`
 *   （补 `http://`、协议归一成小写，host / 端口 / 路径 / query / fragment **原样保留**），
 *   再比较整个字符串；
 * - 恰好命中一行才返回它的 id：**0 行不命中、2 行以上命中都返回空串**。
 *
 * 为什么歧义必须拒绝（而不是挑一行）：
 * 1. 两行实例指向同一个归一地址时，实例表本身就没有回答「是哪一台」。挑第一行等于用遍历顺序
 *    冒充事实，而这个返回值直接决定「用谁的授权表」——猜错就是把 A 的授权用在 B 上，
 *    正是 `model/instanceGrant` I8（跨实例不泄漏）要禁止的事；
 * 2. 拒绝回答仍然是可用状态：调用方拿到空串就走 `no-instance`（显式未知，见
 *    `model/remoteCapability`），用户看到的是「目标实例还没解析出来」，而不是一次静默的错配。
 *    所以要的是 fail-closed：宁可说「不知道」，也不给一个看起来能用的答案。
 *
 * 不做模糊匹配：不比较前缀 / 子串，不只比 host，不忽略端口或路径。那些「看起来是同一个」的
 * 判断就是本缺陷的另一种形态——用相似性冒充身份。端口不同就是不同服务，路径不同就是不同入口。
 * 大小写同理，照 `normalizeRemoteUrl` 的口径：只有**协议**被归一成小写，host 原样保留，
 * 因此 `http://HOST:3080` 与 `http://host:3080` 不算同一个目标。要放宽这条，应当改
 * `normalizeRemoteUrl` 这一层（并同时改它的所有调用方），不在这里偷偷加一条规则。
 *
 * 输入侧只收 `TargetRow`（`id` + `url` 两个字段），不收 `DsInstance`：实例行还带 `token?`
 * （secret）、`lastSeen`、`reachable`、`name`、`mode`，解析只需要两个字段。页面用
 * `targetRowsOf()` 投影一次，于是 `@State` 里根本没有令牌可在渲染 / 日志 / 导出里泄漏——
 * 不是「小心别打印」，而是「手里没有可打印的东西」。
 */
import { normalizeRemoteUrl } from './remoteUrl';
import type { RemoteUrlCheck } from './remoteUrl';
import type { DsInstance } from './instances';

/**
 * 解析目标实例只需要两个字段：`id` 与 `url`。
 *
 * 结构上**没有** `token` / `name` / `mode` / `reachable` / `lastSeen` / `capabilities`，
 * 所以持有它的一方（页面的 `@State`）不可能把它们带进渲染、日志或导出。
 */
export interface TargetRow {
  /** 实例 id（`inst-<16hex>`）；空串的行不构成命中。 */
  id: string;
  /** 实例行上存的 http(s) base（原样，不在这里归一 / trim）。 */
  url: string;
}

/**
 * 把实例行投影成目标行：**只保留 `id` 与 `url`**。
 *
 * - 这是结构性裁剪：结果对象上不存在 `token`、`lastSeen`、`reachable`、`name`、`mode`，
 *   不是「渲染时记得别读」；
 * - **不归一、不 trim、不校验** url：相等判定只有 `resolveTargetInstance` 一处
 *   （它自己调 `normalizeRemoteUrl`）。在投影里顺手规整一遍就等于造出第二份规则；
 * - 入参不被修改，返回新数组（每个元素也是新对象）。
 */
export function targetRowsOf(instances: readonly DsInstance[]): TargetRow[] {
  const rows: TargetRow[] = [];
  for (const instance of instances) {
    const row: TargetRow = { id: instance.id, url: instance.url };
    rows.push(row);
  }
  return rows;
}

/**
 * 解析「这个远程地址属于实例表里的哪一行」。
 *
 * 解析不到就返回空串，调用方据此传 `hasTargetInstance: false` + 空授权表（显式未知）；
 * 本函数只回答事实，不产出任何用户可见文案，也不抛异常。
 *
 * @param remoteUrl 设置里保存的远程地址（未归一也可以；不可解析按「没有目标实例」处理）
 * @param instances 目标行快照（`targetRowsOf(services/instanceStore.list())`；空表 = 还没有实例）
 * @returns 目标实例 id；0 命中 / 2 行以上命中 / 目标行没有可用 id 时为空串
 */
export function resolveTargetInstance(remoteUrl: string, instances: readonly TargetRow[]): string {
  const target: RemoteUrlCheck = normalizeRemoteUrl(remoteUrl);
  if (!target.ok || target.url.length === 0) {
    return '';
  }
  const matched: string[] = [];
  for (const instance of instances) {
    // 实例行的地址先过同一条归一规则：空串 / 坏地址 / 没写协议的都不能冒充目标。
    const row: RemoteUrlCheck = normalizeRemoteUrl(instance.url);
    if (!row.ok || row.url.length === 0 || row.url !== target.url) {
      continue;
    }
    // 没有 id 的行证明不了「是哪一行」，按不命中处理（不是「命中但名字为空」）。
    if (instance.id.length === 0) {
      continue;
    }
    matched.push(instance.id);
  }
  // 恰好命中一行才算解析出来；两行以上是歧义，拒绝回答（绝不按顺序挑一个）。
  return matched.length === 1 ? matched[0] : '';
}
