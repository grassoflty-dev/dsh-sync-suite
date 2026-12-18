/**
 * dsh-dots host 半侧入口（Cordis 函数插件）。
 *
 * 注册两样东西：
 *   1. Web 路由 `/dsh-dots/rpc` —— 配置同步的 RPC 面（设置/同步/状态/预览/回滚）；
 *   2. 模型工具 `timeline_list` / `timeline_add` / `timeline_summary` —— 桌面端日程桥，
 *      与平板 App 写同一个 Git 仓库（`devices/<deviceId>/schedules/*.jsonl`）。
 *
 * 鉴权（Host/Origin fence + 浏览器登录态）由 connection 服务负责，
 * 所以 handler 的第一件事永远是 `ctx.connection.requestRejection(req)`。
 *
 * `tools` 是**可选**依赖：用 `ctx.inject(['tools'], …)` 延迟注入，
 * 拿不到 tools 服务时插件照常挂载、RPC 照常可用，只是没有日程工具。
 * 这样 `inject` 声明保持 `['webServer','connection']` 不变，也避免因缺服务导致整个插件不激活。
 *
 * 所有注册都包在 `ctx.effect(...)` 里，便于插件卸载时释放路由、预览缓存与工具注册。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sweepAskpassDirsAtStartup } from './engine/askpassTemp.js'
import { createRemoteModule } from './remote/index.js'
import type { RemoteModule } from './remote/index.js'
import { createPairingService } from './remote/pairingProvision.js'
import { createHttpHandler, createRpcService } from './rpc.js'
import type { ConnectionLike, RpcService } from './rpc.js'
import type { SessionControllerLike } from './remote/sessionPrompt.js'
import { registerScheduleTools } from './schedule/tools.js'
import type { ScheduleToolOptions, ToolsServiceLike } from './schedule/tools.js'
// v2 写半侧：首跑迁移门禁 + 同步周期接线；与 v1 日程工具完全平行，不重连 timeline_*。
import { mountV2Sync } from './sync/bootstrap.js'
import type { V2SyncRuntime } from './sync/bootstrap.js'
// 平板创建请求的宿主适配：惰性解析 sessionController，preset 固定 'chat' 只在这个适配器里出现。
import { hostSessionAdopterOf } from './chats/adopt.js'
import { hostPromptControllerOf } from './chats/promptDelivery.js'
// b68 Stage-2：仅内嵌宿主（平板）启动时做一次导出/暂存；只写 $DSH_HOME/peer-export，不碰仓库/git。
import { isEmbeddedHost, runPeerExportStaging } from './chats/peerExport.js'

export interface PluginConfig {
  /** 覆盖 `~`（测试/多用户场景）；默认取 `os.homedir()` 或 `DSH_HOME`。 */
  homeDir?: string
  /** 覆盖 profile 目录；默认 `<.dsh>/profiles/web`（可用 `DSH_PROFILE_DIR`）。 */
  profileDir?: string
  /** 覆盖写入 manifest 的 DSH 版本。 */
  dshVersion?: string
  /** 仅集成测试用：允许本地路径 / file:// 作为 repoUrl。 */
  allowLocalRepo?: boolean
  /** 注册日程工具（默认 true）；关掉后只剩配置同步 RPC。 */
  scheduleTools?: boolean
  /** 启用远程访问域（默认 true）。关掉后 `remote*` action 一律 E_INTERNAL。 */
  remoteAccess?: boolean
}

interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void
  }): (() => void) | void
  /** DSH 自己实际监听的端口（`WebServer.port`，asar 已验证存在）。0/未监听时读不到。 */
  port?: number
}

export interface HostContext {
  webServer: WebServerLike
  /**
   * DSH 的 connection 服务。除鉴权围栏外，还提供 `authenticatedUrl()`——
   * 远程访问靠它换本机 DSH 会话（取不到就 fail-closed，不降级成无鉴权转发）。
   */
  connection?: ConnectionLike & { authenticatedUrl?(baseUrl: string): string }
  effect(effect: () => (() => void) | void, label?: string): unknown
  /** 宿主 `tools` 服务（可选）。 */
  tools?: ToolsServiceLike
  /**
   * Cordis 的免 inject 取值口 `ctx.get(name)`：宿主服务**只能**经它读。
   *
   * 这里刻意**不**声明 `sessionController?: …` 属性：它不是本插件的 `inject` 项，而
   * Cordis 里这个名字既不在本 fiber、也不在祖先 fiber 的 `inject` 中，裸读它会抛
   * `cannot get property "sessionController" without inject`（`reflect.ts:152`）。
   * 把它声明成属性只会诱导下一个人再写一次裸读。
   */
  get?(name: string): unknown
  /** Cordis 的服务注入：`ctx.inject(['tools'], (scope) => …)`（可选）。 */
  inject?(deps: string[], callback: (scope: HostContext) => void): unknown
}

export const inject = ['webServer', 'connection']

export const RPC_PATH = '/dsh-dots/rpc'

/**
 * 临时兼容旧路径、后续删除：老客户端仍可能请求旧 RPC 路径，这里用同一个 handler
 * 再挂一条 exact 路由。老客户端下线后删除此常量与下面对应的那条注册即可。
 */
export const LEGACY_RPC_PATH = '/dsh-git-config-sync/rpc'

/**
 * 尝试注册日程工具；宿主没有 `tools` 服务时静默跳过（不是错误：RPC 仍然完整可用）。
 *
 * 优先走 `ctx.inject(['tools'], …)`（服务晚到也能注册上），
 * 没有 `inject` 时退回"当前 ctx 上已经有 tools 就直接注册"。
 */
function mountScheduleTools(ctx: HostContext, options: ScheduleToolOptions): void {
  const run = (scope: HostContext): void => {
    try {
      registerScheduleTools(
        {
          tools: scope.tools as ToolsServiceLike,
          effect: scope.effect.bind(scope) as (effect: () => (() => void) | void, label?: string) => unknown,
        },
        options,
      )
    } catch {
      /* 拿不到 tools 服务/注册被拒：日程工具缺席，配置同步不受影响 */
    }
  }
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['tools'], (scope) => run(scope))
      return
    } catch {
      /* inject 不可用（老宿主）→ 落到下面的直连尝试 */
    }
  }
  if (ctx.tools !== undefined) run(ctx)
}

/**
 * 免 inject 读取宿主 `sessionController`（可选服务）。
 *
 * 机制：Cordis 的 `ctx.<service>` 裸读只承认本 fiber 或**祖先 fiber**在 `inject` 里声明过的
 * 名字（逐级查 `fiber.committed`，它只含 inject 项；见已安装 Cordis `src/fiber.ts:196`、
 * `:603-627`）。都声明不到时一路走到根 fiber（`reflect.ts:176`）并抛
 * `cannot get property "<name>" without inject`（`reflect.ts:152`、`:163-179`）。
 * 官方免 inject 的取法就是 `ctx.get(name)`（接口文档 `reflect.ts:9-19`，实现
 * `:239-257`；它由 `mixin('reflect', ['get', …])` 装到每个 ctx 上并已 `bind`
 * 到反射服务，见 `reflect.ts:233`、`:398`，所以这里 `.call(ctx, …)` 不会丢 `this`）。
 * 本插件 `inject` 只有 `['webServer','connection']`，而活宿主两轮实测都只报
 * `E_HOST_UNAVAILABLE`——即这条裸读在本机宿主链上拿不到服务（适配器
 * `chats/adopt.ts:520-527` 把它吞成 null，`:532-533` 报码）。
 *
 * 为什么不把 `'sessionController'` 加进 `inject`：它是**可选**能力，加进去等于把整个插件
 * 的激活挂到它上面（与文件头 :12-14 的约定相反），并且会改掉两条钉住的活断言
 * （`test/activation-first-pull.test.mjs:334`、`test/confirm-gate.test.mjs:208`）。
 *
 * 只有 `ctx.get` 一条读法：没有 `get`、或它抛错，一律当缺席；**绝不**回退到裸读——
 * 本机宿主链上那条裸读拿不到服务（§15.27 两轮实测），那正是本批要修掉的形态。
 * 任何情况下都不向上抛，缺席就是 null。
 */
function sessionControllerOf(ctx: HostContext): SessionControllerLike | null {
  try {
    const get = ctx.get
    if (typeof get !== 'function') return null
    return (get.call(ctx, 'sessionController') as SessionControllerLike | null | undefined) ?? null
  } catch {
    // 没有这个取值口、或读/调它的过程抛错：一律当缺席（绝不回退裸读）。
    return null
  }
}

export function apply(ctx: HostContext, config: PluginConfig = {}): void {
  // b73 / mod-plugin-embedded-readonly：内嵌宿主（平板本机 DSH）不启动插件自己的
  // 同步、远程监听与日程工具；这些配置由平板应用管理。PC 上没有该 env，行为不变。
  const embedded = isEmbeddedHost(process.env)
  // 配对服务先建：远程监听的入站连接要记进它的脱敏审计环；
  // provisioning 新生成的令牌经 onTokenChanged 同步给远程门（全程进程内，token 不进 RPC / DOM / 日志）。
  let remote: RemoteModule | null = null
  // P1-1：v2 运行时晚于 RPC 服务装配，用惰性闭包把最近一次 chat 发布结果交给 getState，
  // 不新增 ctx.effect（既有 5/9 effect 数量契约不变），也不新增任何可点控件。
  let v2Runtime: V2SyncRuntime | null = null
  const pairing = createPairingService({
    homeDir: config.homeDir,
    // mod-pairing-listener-truth：show() 只认运行监听的事实。这里从 remote.service 投影
    // boundAddress / port / mode / tls（都是 server.address() 与持久化的真值），进程内读取、
    // 不联网、不回显 token。remote 晚于 pairing 装配，故用闭包惰性读取。
    listenerState: async () => {
      const active = remote
      if (active === null) return null
      const state = await active.service.getState()
      const status = state.status
      return {
        running: status.running === true,
        address: status.boundAddress,
        port: status.port,
        mode: state.settings.mode,
        tls: status.tls === true,
      }
    },
    onTokenChanged: (event) => {
      const active = remote
      if (active === null) return
      try {
        active.service.adoptToken?.(event.token)
      } catch {
        /* 门还没就绪时下一次 provision 会再发；关键信息不写控制台（凭据卫生） */
      }
    },
  })
  // 远程访问域：**独立的失败面**——装配失败只是没有远程访问，配置同步/日程工具照常。
  // 内嵌宿主不创建远程模块：无监听、无 token 文件、无 remote dispose / autostart effect。
  if (config.remoteAccess !== false && !embedded) {
    try {
      remote = createRemoteModule({
        homeDir: config.homeDir,
        ...(ctx.connection === undefined ? {} : { connection: ctx.connection }),
        webServer: ctx.webServer,
        onConnect: (info) => {
          try {
            pairing.recordConnection(info.remoteAddress, info.at)
          } catch {
            /* 审计失败绝不影响监听 */
          }
        },
      })
    } catch {
      remote = null
    }
  }

  const service: RpcService = createRpcService({
    homeDir: config.homeDir,
    profileDir: config.profileDir,
    dshVersion: config.dshVersion,
    allowLocalRepo: config.allowLocalRepo === true,
    pairing,
    embeddedHost: embedded,
    ...(remote === null ? {} : { remote: remote.service }),
    // 每次调用都经 `sessionControllerOf(ctx)` 免 inject 现取（`ctx.get`）：服务晚到 / 未挂载
    // 都不影响插件启动，缺席 ⇒ E_SESSION_UNAVAILABLE。
    promptSessionController: () => sessionControllerOf(ctx),
    chatExportStatusLine: () => v2Runtime?.status?.chatExportLine ?? '',
    // mod-chat-declaration：同一个惰性接缝投影"声明采纳"那一行与逐码计数（空值 = 不渲染）。
    chatAdoptStatus: () => {
      const status = v2Runtime?.status
      if (status === null || status === undefined) return null
      return { line: status.chatAdoptLine, codes: status.chatAdoptCodes }
    },
    // mod-plugin-chat-prompt-delivery：同一个惰性接缝投影"待发消息投递"那一行与逐码计数
    // （空值 = 不渲染）。与上面两条完全同级：没有宿主原文、没有会话 id、没有正文、没有路径。
    chatPromptStatus: () => {
      const status = v2Runtime?.status
      if (status === null || status === undefined) return null
      return { line: status.chatPromptLine, codes: status.chatPromptCodes }
    },
    // b24/R3+R7：同一惰性接缝投影最近一次 v2 结论；v2Runtime 在 apply 末尾才赋值，
    // 这里按调用时现取，晚到 / 未挂载都只是空串。不新增 ctx.effect（数量被既有测试钉住）。
    v2Status: () => v2Runtime?.status ?? null,
  })
  const handler = createHttpHandler(service, ctx.connection)

  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: RPC_PATH, handler }),
    'dsh-dots: /dsh-dots/rpc',
  )
  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: LEGACY_RPC_PATH, handler }),
    'dsh-dots: legacy rpc route (临时兼容旧路径、后续删除)',
  )
  // mod-plugin-askpass-temp-hygiene：插件启动时**顺手**清一次超龄的 askpass 临时目录
  // （`%TEMP%\dsh-gcs-askpass-*`；`dispose()` 只清自己那一个，崩溃/被杀会留下）。
  //
  // 为什么和 RPC dispose 共用同一个 effect，而不是新开一个：
  //   1. 本仓库的既有测试（`confirm-gate` / `schedule-bridge`）把 ctx.effect **数量**当作
  //      契约逐一钉住，新开一个会让它们变成假失败，而那些断言不许删也不许放宽；
  //   2. 本 effect 同时是插件**唯一**的卸载出口：v2 运行时的后台拉取定时器确实是一个可
  //      卸载句柄，它就在下面的 cleanup 里经 `v2Runtime?.dispose()` 释放（惰性读取，赋值在
  //      apply() 末尾）。因此仍然不需要为那个定时器新开一个 ctx.effect。
  //
  // 为什么 fire-and-forget（不 await）：清理是尽力而为的收垃圾，绝不许拖慢或阻断插件激活；
  // `sweepAskpassDirsAtStartup()` 自己从不 throw（失败只进 `failed` 计数、不写日志），这里的
  // `.catch` 只是最后一道保险，保证"清理故障"永远不会变成"插件激活失败"。
  ctx.effect(
    () => {
      void sweepAskpassDirsAtStartup(process.env).catch(() => undefined)
      return () => {
        // v2 后台拉取定时器是运行时唯一的句柄：先停它（不再产生新的 tick），再关 RPC 服务。
        // `v2Runtime` 在 apply() 末尾才赋值，这里按调用时惰性读取：晚到 / 未挂载都是 no-op。
        // 仍然复用这一个 effect（数量契约被 confirm-gate / askpass 两条测试钉死）。
        v2Runtime?.dispose()
        void service.dispose()
      }
    },
    'dsh-dots: dispose rpc service + askpass temp sweep',
  )

  if (remote !== null) {
    const remoteModule = remote
    ctx.effect(
      () => () => {
        void remoteModule.service.dispose()
      },
      'dsh-dots: dispose remote service',
    )
    // mod-plugin-remote-autostart：自动恢复监听**只走这一条路径** —— 意图（`remote.json`
    // 的 `autoStart`）为真时，激活即自己把监听拉起来，不必运维再点一次「开始接受连接」。
    //
    // 为什么不再在这里读设置：`settings.enabled` 是句柄回声（见 `remote/service.ts` 的
    // `commitEnabledFlag`），把它当意图位会让"启动失败"看起来像"用户关掉了"。判据全部
    // 收在 `service.autoStart()` 里（意图 + 已有句柄幂等 + 前提由 start() fail-closed），
    // 插件层只负责**什么时候**问一次。
    //
    // 刻意 fire-and-forget 且吞错：监听起不来只写 `status.lastError`（typed，面板可显示），
    // 绝不冒到插件启动路径、也绝不拖慢激活。
    ctx.effect(
      () => {
        void remoteModule.service.autoStart().catch(() => undefined)
        return () => undefined
      },
      'dsh-dots: remote autostart',
    )
  }

  // 内嵌宿主不挂日程工具：日程归平板应用自有（ruling B：也没有只读 visibility）。
  if (config.scheduleTools !== false && !embedded) {
    mountScheduleTools(ctx, {
      paths: service.paths,
      allowLocalRepo: config.allowLocalRepo === true,
    })
  }

  // v2 写半侧：迁移门禁与同步周期只在这里挂一次；装配/启动失败不冒泡，v1 面不受影响。
  // 运行时**持有**一个可卸载句柄（后台拉取定时器），它由上面既有的 dispose effect 释放，
  // 因此这里仍然不新增 ctx.effect（保持既有 effect 数量契约）。
  // 内嵌宿主不挂 v2 同步运行时：无 5 分钟定时器、无 outbox/clone/native-git 同步、
  // 无会话导出运行时；v2Runtime 保持 null，既有 dispose effect 对 null 仍是 no-op。
  if (!embedded) {
    v2Runtime = mountV2Sync(ctx, {
      homeDir: config.homeDir,
      // b75 / mod-plugin-config-mirror：镜像阶段只读提取本机 profile 的 cordis.patch.yml。
      ...(config.profileDir === undefined ? {} : { profileDir: config.profileDir }),
      allowLocalRepo: config.allowLocalRepo === true,
      // 会话声明的宿主端口（mod-chat-declaration）：闭包每次调用时才经 `ctx.get` 免 inject
      // 取 `sessionController`，服务比插件晚挂载也能用上；没有服务 ⇒ 整轮短路成 E_HOST_UNAVAILABLE（不崩、不假装成功）。
      // `hasLocalSession` 不注入：运行时用导出相位同一套 `listLocalSessions()` 现扫（不另造一种找法）。
      sessionAdopter: hostSessionAdopterOf(() => sessionControllerOf(ctx)),
      // 待发消息的宿主投递端口（mod-plugin-chat-prompt-delivery）：同一条 `ctx.get`免 inject 接缝，
      // 每次 prompt 调用时现取；服务晚挂载也能用上，缺席 ⇒ 每条尝试收敛成 E_PROMPT_DELIVERY_FAILED
      // （绝不假装送进去了）。**不新增** inject 项、不新增 ctx.effect。
      promptHost: hostPromptControllerOf(() => sessionControllerOf(ctx)),
    }, false)
  }

  // b68 Stage-2（mod-plugin-peer-export）：仅平板内嵌宿主（有 DSH_OHOS_APP_REPO_DIR 指针）启动时
  // 触发一次导出/暂存；PC 上完全没有这个环境变量 ⇒ 不触发、不建暂存目录。fire-and-forget + 吞错：
  // 绝不阻塞/打断 apply；不新增 ctx.effect、定时器、RPC，也不写仓库/git（只写 $DSH_HOME/peer-export）。
  if (isEmbeddedHost(process.env)) {
    void runPeerExportStaging().catch(() => undefined)
  }
}
