/**
 * b73 / mod-plugin-embedded-readonly：内嵌宿主（DSH_OHOS_APP_REPO_DIR 非空）下
 * `apply()` 的装配门禁。
 *
 * 钉住的合同：
 *  - embedded：不创建远程模块（无 token 文件、无 remote dispose / autostart effect）、
 *    不挂日程工具（ctx.inject(['tools']) 不被调用）、不挂 v2 运行时（无 5 分钟定时器、
 *    无 host-load 身份戳）；两条 RPC 路由 + 既有 dispose effect 仍在。
 *  - PC（env 不存在）：行为与改动前逐项一致 —— 远程/日程/v2 全部挂载，effect 数量
 *    5 + 4 个工具（无 tools 注入时是既有 5，被 confirm-gate 单独钉住）。
 *
 * 夹具全部落在 os.tmpdir()；不联网、不读真实 ~/.dsh、不写仓库。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { LEGACY_RPC_PATH, RPC_PATH, apply, inject } from '../dist/index.js'
import { HOST_LOAD_FILE } from '../dist/sync/hostLoad.js'
import { SYNC_INTERVAL_MS } from '../dist/sync/bootstrap.js'
import { statePaths } from '../dist/engine/paths.js'

const TOOL_NAMES = ['timeline_list', 'timeline_add', 'timeline_summary', 'dsh_dots']

async function makeHome(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-b73-gating-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }).catch(() => {}) })
  const home = path.join(root, 'home')
  const dshHome = path.join(root, 'dsh-home')
  const appRepo = path.join(root, 'app-repo')
  const workRoot = path.join(root, 'work-root')
  await mkdir(home, { recursive: true })
  await mkdir(appRepo, { recursive: true })
  return { root, home, dshHome, appRepo, workRoot }
}

function useEnv(t, changes) {
  const saved = {}
  for (const [key, value] of Object.entries(changes)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

function timerSpy() {
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  const timers = []
  globalThis.setInterval = (fn, ms, ...rest) => {
    const handle = realSetInterval(fn, ms, ...rest)
    timers.push({ fn, ms, handle })
    return handle
  }
  globalThis.clearInterval = (handle) => realClearInterval(handle)
  return {
    timers,
    restoreSetInterval() { globalThis.setInterval = realSetInterval },
    restore() {
      globalThis.setInterval = realSetInterval
      globalThis.clearInterval = realClearInterval
    },
  }
}

/**
 * 模拟 Cordis 服务装配：ctx.inject(['tools'], cb) 同步回调一个带 tools 服务的子 scope，
 * 让 PC 侧日程工具真的注册进来（embedded 侧这个 inject 根本不应被调用）。
 */
function activate(t, home) {
  const spy = timerSpy()
  t.after(() => { spy.restore() })
  const routes = []
  const effects = []
  const tools = []
  const injects = []
  const cleanups = []
  const toolsService = {
    register(definition) {
      tools.push(definition.name)
      return () => undefined
    },
  }
  const makeScope = () => ({
    tools: toolsService,
    effect(fn, label) {
      effects.push(label)
      const cleanup = fn()
      cleanups.push(cleanup)
      return () => undefined
    },
  })
  const ctx = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => undefined
      },
    },
    effect(fn, label) {
      effects.push(label)
      const cleanup = fn()
      cleanups.push(cleanup)
      return () => undefined
    },
    inject(deps, callback) {
      injects.push(deps.join(','))
      callback(makeScope())
    },
  }
  let thrown = null
  try {
    apply(ctx, { homeDir: home, allowLocalRepo: true })
  } catch (error) {
    thrown = error
  } finally {
    spy.restoreSetInterval()
  }
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const cleanup of [...cleanups].reverse()) {
      if (typeof cleanup === 'function') {
        try { cleanup() } catch { /* 卸载异常不影响断言 */ }
      }
    }
  }
  t.after(dispose)
  return { spy, routes, effects, tools, injects, thrown, dispose }
}

test('B73-G1 内嵌宿主：无远程模块 / 无日程工具 / 无 v2 运行时，RPC 路由与 dispose 仍在', async (t) => {
  const fx = await makeHome(t)
  useEnv(t, {
    DSH_HOME: fx.dshHome,
    DSH_OHOS_APP_REPO_DIR: fx.appRepo,
    DSH_DOTS_REPO_ROOT: undefined,
    DSH_DOTS_APP_FILES_DIR: undefined,
  })
  const act = activate(t, fx.home)

  assert.equal(act.thrown, null, 'apply() 不得抛错')
  assert.deepEqual([...inject].sort(), ['connection', 'webServer'], 'inject 声明不变')
  assert.deepEqual(act.routes.map((r) => r.path), [RPC_PATH, LEGACY_RPC_PATH], '两条 RPC 路由仍注册')
  assert.equal(act.effects.length, 3, '只有两条路由 + 既有 dispose 三个 effect；无远程/v2/工具 effect')
  assert.deepEqual(
    act.effects,
    [
      'dsh-dots: /dsh-dots/rpc',
      'dsh-dots: legacy rpc route (临时兼容旧路径、后续删除)',
      'dsh-dots: dispose rpc service + askpass temp sweep',
    ],
    'embedded 不得注册远程 dispose / autostart / v2 / 工具 effect',
  )

  // 远程模块未创建：token 文件不存在，且无 remote.json。
  const dotsRoot = statePaths(fx.home).root
  assert.equal(existsSync(path.join(dotsRoot, 'remote-token.json')), false, '内嵌宿主不得生成远程令牌文件')
  assert.equal(existsSync(path.join(dotsRoot, 'remote.json')), false, '内嵌宿主不得创建远程配置')

  // 日程工具未挂载：inject 不被调用、零注册。
  assert.deepEqual(act.injects, [], '内嵌宿主不得调用 ctx.inject([\"tools\"])')
  assert.deepEqual(act.tools, [], '内嵌宿主不得注册任何日程工具')

  // v2 运行时未挂载：零 5 分钟定时器、无 host-load 身份戳。
  assert.equal(act.spy.timers.length, 0, '内嵌宿主不得排任何定时器')
  assert.equal(
    act.spy.timers.filter((timer) => timer.ms === SYNC_INTERVAL_MS).length,
    0,
    '内嵌宿主不得排 5 分钟同步周期',
  )
  assert.equal(existsSync(path.join(dotsRoot, HOST_LOAD_FILE)), false, '内嵌宿主不得写 v2 激活身份戳')

  // 允许的只读面仍可调用：getState 返回 embeddedHost:true 的最小态。
  const route = act.routes.find((r) => r.path === RPC_PATH)
  const body = JSON.stringify({ action: 'getState' })
  const req = Readable.from([Buffer.from(body, 'utf8')])
  req.method = 'POST'
  req.headers = { host: '127.0.0.1:39228' }
  let raw = ''
  await new Promise((resolve) => {
    route.handler(req, {
      statusCode: 0,
      setHeader() {},
      end(chunk) {
        if (chunk !== undefined) raw += String(chunk)
        resolve()
      },
    })
  })
  const parsed = JSON.parse(raw || '{}')
  assert.equal(parsed.ok, true, 'getState 必须仍可用')
  assert.equal(parsed.data && parsed.data.embeddedHost, true, 'getState 必须带 embeddedHost:true')

  act.dispose()
})

test('B73-G2 PC（env 不存在）：远程 / 日程工具 / v2 运行时全部按原样挂载', async (t) => {
  const fx = await makeHome(t)
  useEnv(t, {
    DSH_HOME: fx.dshHome,
    DSH_OHOS_APP_REPO_DIR: undefined,
    DSH_DOTS_REPO_ROOT: fx.workRoot,
    DSH_DOTS_APP_FILES_DIR: undefined,
  })
  const act = activate(t, fx.home)

  assert.equal(act.thrown, null, 'apply() 不得抛错')
  assert.deepEqual(act.routes.map((r) => r.path), [RPC_PATH, LEGACY_RPC_PATH], '两条 RPC 路由')
  assert.equal(act.injects.includes('tools'), true, 'PC 必须经 ctx.inject([\"tools\"]) 挂日程工具')
  assert.deepEqual(act.tools, TOOL_NAMES, 'PC 必须注册四个日程工具，顺序不变')
  assert.equal(act.effects.length, 9, 'PC effect = 既有 5 + 四个工具；v2 不新增 effect')
  for (const label of [
    'dsh-dots: dispose remote service',
    'dsh-dots: remote autostart',
    'dsh-dots: tool timeline_list',
    'dsh-dots: tool timeline_add',
    'dsh-dots: tool timeline_summary',
    'dsh-dots: tool dsh_dots',
  ]) {
    assert.ok(act.effects.includes(label), `PC 缺少 effect：${label}`)
  }

  const dotsRoot = statePaths(fx.home).root
  assert.equal(existsSync(path.join(dotsRoot, 'remote-token.json')), true, 'PC 远程模块仍创建令牌文件')
  assert.equal(
    act.spy.timers.filter((timer) => timer.ms === SYNC_INTERVAL_MS).length,
    1,
    'PC 仍恰好排一个 5 分钟同步周期',
  )
  assert.equal(existsSync(path.join(dotsRoot, HOST_LOAD_FILE)), true, 'PC v2 仍写激活身份戳')

  act.dispose()
})

test('B73-G3 源码形态：apply 只用 isEmbeddedHost 计算一次 embedded 并门控三处，peer 导出触发保留', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(path.resolve(here, '../src/index.ts'), 'utf8')
  assert.match(source, /const embedded = isEmbeddedHost\(process\.env\)/, 'apply 必须只计算一次 embedded')
  assert.match(source, /config\.remoteAccess !== false && !embedded/, '远程模块必须被 !embedded 门控')
  assert.match(source, /config\.scheduleTools !== false && !embedded/, '日程工具必须被 !embedded 门控')
  assert.match(source, /if \(!embedded\)\s*\{\s*v2Runtime = mountV2Sync\(/, 'v2 运行时必须被 !embedded 门控')
  assert.match(source, /if \(isEmbeddedHost\(process\.env\)\)\s*\{\s*\n\s*void runPeerExportStaging\(\)/, 'peer 导出触发保持原样')
})
