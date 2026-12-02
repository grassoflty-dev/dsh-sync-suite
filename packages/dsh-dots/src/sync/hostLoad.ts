/**
 * `mod-plugin-activation-stamp`（批次 b37）：把「**本进程加载了哪个构建**」落成一个文件。
 *
 * 【为什么需要】2026-12-02 的事故复盘：`dsh-dots` 以 `link:` 装进 profile，仓库里的 `dist/`
 * 就是活代码；用户以为重启了 DSH（23:27:03 那次启动只留下一个很快消失的进程），但**加载 `dist`
 * 的宿主进程根本没有换**——它是 18:27:06 起的那个，直到取证时仍在监听 GUI 端口，于是内存里跑的
 * 还是 18:27 那份构建，它没有 b33 的 5 分钟定时器。为什么那次启动没成为宿主（Electron 单实例锁？
 * 只把窗口拿到前台？）本模块**不下结论**，只提供「哪个进程、哪个构建」的事实。
 * 要证明这件事过去只能靠进程取证（父进程 pid + 启动时刻 + GUI 端口归属），因为插件自己
 * 一个字节都没写。`~/.dsh/dots/repos/<hash>/.repo-root-probe` 只是**空文件**，它的 mtime 是
 * 「上一次 prepareRepo 的心跳」，不是「加载了哪个构建」的身份——所以它回答不了这个问题。
 *
 * 【本模块的契约】激活时（`mountV2Sync()` 里、启动周期**之前**）一次性写
 * `<dots 根>/host-load.json`：
 *
 *     { pid, loadedAt, distBuiltAt, pluginVersion, syncIntervalMs }
 *
 *   · `pid`             —— **写这份戳的进程**（`process.pid`）：没有它，任何另一个进程
 *                          （同名 home 的第二次激活 / 另一次启动）覆盖写之后，读者会把"新进程的
 *                          fresh 戳"误当成"我正在看的这个进程是新构建"，判据就反过来骗人；
 *   · `loadedAt`        —— 本次激活的本地瞬时（ISO）；
 *   · `distBuiltAt`     —— 本次加载的 `dist/index.js` 的 mtime（ISO，读不到是空串）；
 *   · `pluginVersion`   —— `package.json.version`（读不到是空串；它长期是 `1.0.0`，
 *                          所以**不能**用它判断新旧构建，只能当附加身份）；
 *   · `syncIntervalMs`  —— 本构建声明的后台拉取节拍（`SYNC_INTERVAL_MS`，由调用方传入，
 *                          避免与 `bootstrap.ts` 形成循环依赖）。
 *
 * 【判据（一眼可查，不需要进程取证）】
 *   ① `pid` 是不是**你正在看的那个宿主进程**（进程表 / 端口归属）；
 *   ② 磁盘上 `dist/index.js` 的 mtime **晚于** `host-load.json` 的 `distBuiltAt`
 *   ⇒ 说明重建之后进程没换，正在跑的仍是旧代码。这条判据的前提是 ①——只有 `pid` 对得上，
 *   `distBuiltAt` 才能代表"这个进程加载的构建"。两条合起来正是本次事故的判据。
 *
 * 【诚实边界】
 *   · 只在**进程激活**时写一次，不是心跳：它与「同步成功了吗」无关（未配置仓库时照样写）；
 *   · 纯诊断：不参与任何同步判定、不进 RPC、不进 UI，也没有新的 `ctx.effect`；
 *   · 写失败（权限 / 磁盘）**绝不**影响插件激活：本模块从不 throw，失败只返回 false；
 *   · 覆盖写：同一进程重复激活只留下最后一次（这正是「当前活代码」的语义）；跨进程覆盖由
 *     `pid` 字段暴露，不假装是同一个进程。
 *   · `distBuiltAt` 记的是**落戳那一瞬磁盘上**的 `dist/index.js` mtime，不是"本进程最初加载的字节"。
 *     同一个进程里二次激活（插件重载）若先重建了 `dist`，这里会读到**新** mtime——所以它回答
 *     「这个进程最后一次激活时磁盘上是哪个构建」，跨进程判据不受影响；进程内重载未验证。
 */
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 激活落盘文件名（在 `<dots 根>` 下，与 `state.json` / `outbox/` 同级）。 */
export const HOST_LOAD_FILE = 'host-load.json'

export interface HostLoadStamp {
  /** 写这份戳的进程 id：只有它与你正在看的宿主对得上，`distBuiltAt` 才代表"那个进程的构建"。 */
  pid: number
  /** 本次激活的瞬时（ISO）；注入时钟时取注入值。 */
  loadedAt: string
  /** 本次加载的 `dist/index.js` mtime（ISO）；读不到是空串。 */
  distBuiltAt: string
  /** `package.json.version`；读不到是空串（长期 `1.0.0`，不能用来判断新旧）。 */
  pluginVersion: string
  /** 本构建声明的后台拉取节拍（毫秒）。 */
  syncIntervalMs: number
}

export interface HostLoadOptions {
  /** `<dots 根>`（`statePaths().root`）。 */
  root: string
  /** 本构建的节拍常量；由调用方传入（避免循环依赖）。 */
  syncIntervalMs: number
  /** 注入时钟（测试接缝）；不注入时取 `new Date()`。 */
  now?: Date
  /** dist 入口（默认由本模块位置推出：`dist/sync/hostLoad.js` → `dist/index.js`）。 */
  distEntry?: string
  /** package.json 路径（默认 `dist/../package.json`）。 */
  packageJson?: string
  /** 写盘接缝（测试可替换）；默认 `writeFileSync`。 */
  write?: (file: string, text: string) => void
  /** stat 接缝（测试可替换）；默认 `statSync`。 */
  statMtime?: (file: string) => Date
  /** 进程 id 接缝（测试可替换）；默认 `process.pid`——戳必须能指认"哪个进程写的"。 */
  pid?: number
}

/** 由本模块位置推出包根：`<pkg>/dist/sync/hostLoad.js` → `<pkg>`。 */
export function packageRootOf(moduleUrl: string): string {
  return path.resolve(path.dirname(fileURLToPath(moduleUrl)), '..', '..')
}

function isoOrEmpty(date: Date | null): string {
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

/**
 * 采集本次激活的身份（只读、纯观测）：任何读取失败都退化成空串，绝不 throw。
 * 时间戳一律 ISO（与 `state.json` 的 `lastSyncAt` 同一形状）。
 */
export function readHostLoadStamp(options: HostLoadOptions): HostLoadStamp {
  const distEntry = options.distEntry
    ?? path.join(packageRootOf(import.meta.url), 'dist', 'index.js')
  const packageJson = options.packageJson
    ?? path.join(packageRootOf(import.meta.url), 'package.json')
  const statMtime = options.statMtime ?? ((file: string): Date => statSync(file).mtime)

  let distBuiltAt = ''
  try {
    distBuiltAt = isoOrEmpty(statMtime(distEntry))
  } catch {
    distBuiltAt = ''
  }
  let pluginVersion = ''
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJson, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      const version = (parsed as { version?: unknown }).version
      if (typeof version === 'string') pluginVersion = version
    }
  } catch {
    pluginVersion = ''
  }
  const now = options.now ?? new Date()
  return {
    // pid 就是**写这份戳的进程**：未注入 `options.pid`（生产路径）时取 `process.pid`。
    // 注入通道只给测试用；注入非整数（含 NaN / 字符串）时同样退回 `process.pid`，不会写出畸形值。
    pid: typeof options.pid === 'number' && Number.isInteger(options.pid) ? options.pid : process.pid,
    loadedAt: isoOrEmpty(now),
    distBuiltAt,
    pluginVersion,
    syncIntervalMs: options.syncIntervalMs,
  }
}

/**
 * 激活时落一次身份文件；**从不 throw**。返回是否真的写成功（读文件的人可以据此判断
 * 这个进程有没有走过本函数）。`<dots 根>` 不存在时先递归建出来（幂等）：新装的机器上
 * 也要能回答「加载了哪个构建」；建目录或写盘失败只会让本次落盘返回 false，绝不影响激活。
 */
export function writeHostLoadStamp(options: HostLoadOptions): boolean {
  try {
    const stamp = readHostLoadStamp(options)
    const file = path.join(options.root, HOST_LOAD_FILE)
    const text = `${JSON.stringify(stamp, null, 2)}\n`
    const write = options.write ?? ((target: string, body: string): void => {
      // 首次装在还没有 `<dots 根>` 的机器上也要留下身份：建目录是幂等的，
      // 失败（权限 / 磁盘）只让本次落盘失败，绝不影响激活。
      mkdirSync(path.dirname(target), { recursive: true })
      // 与 `chats/createChat.ts` 的 ack、`engine/settings.ts` 同口径：同目录 tmp + rename，
      // 读者（事故里是拿着 `Get-Content` 的人）永远不会看到半截 JSON。
      const tmp = `${target}.tmp-${process.pid}`
      try {
        writeFileSync(tmp, body, { encoding: 'utf8', flag: 'w' })
        renameSync(tmp, target)
      } catch (error) {
        try { unlinkSync(tmp) } catch { /* 清残片失败不影响结论 */ }
        throw error
      }
    })
    write(file, text)
    return true
  } catch {
    return false
  }
}
