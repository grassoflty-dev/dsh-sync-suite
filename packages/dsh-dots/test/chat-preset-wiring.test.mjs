/**
 * mod-plugin-chat-tool-isolation：chat preset 的工具隔离**真的接上了**（fail-closed）。
 *
 * 这个文件证明的是**装配层**的性质（`isolate.ts` 的纯函数已由 `chat-preset.test.mjs` 覆盖）：
 *
 * (i)  chat preset 的装配行会在**每一场 chat 会话**装配时调用 `installChatToolDeny`，掩码落在
 *      该会话**自己的 scope** 上，且该会话的可见集恰好等于白名单；
 * (ii) `standard` 会话**完全不受影响**：chat 装配行的监听器根本不会被调用（不是靠 if 判断，
 *      是 scope 过滤的结构性结果），可见集一个名字都不少；
 * (iii) 安装失败 / 宿主没有 `restrict` / 拿不到 agent ctx → 监听器 reject ⇒ **会话创建失败**，
 *      码是冻结码（`E_CHAT_TOOLS_NOT_ISOLATED` / `E_CHAT_DENY_FAILED`），绝不静默降级。
 *
 * ## 事件语义按已安装 asar 复刻（不是凭空假设）
 *
 * - `agent/created` 是 **serial** 派发：监听器 reject 会让 `announce()` 抛错、`agents.create()` 失败
 *   （`<ASAR>/dsh-agent/src/index.ts:551-573`；事件签名 `dsh-agent/src/runtime-types.ts:291`）。
 * - 派发用 `scopeTarget(agent, agent)`（`dsh-agent/src/index.ts:479`），过滤规则是"监听器 ctx 的
 *   scope tag 是否在派发 key 的祖先链上"（`<ASAR>/dsh-scope/src/index.ts:170-185`、
 *   `<ASAR>/cordis/src/events.ts:162-171`）——这就是 `standard` 会话收不到 chat 监听器的原因。
 * - **agent 对象本身就是它的 scope key**（`<ASAR>/dsh-agent-loop/src/agent.ts:148-149` 的
 *   `createScope(loopCtx, this)`），所以下面把 agent 自身放进作用域链的最前端。
 * - 从 agent.ctx 上取到的 `tools` 是**可追溯代理**，方法调用里的 `ctx` 是使用点 ctx
 *   （`<ASAR>/cordis/src/utils.ts:118-126`、`:170-201`），所以 `agent.ctx.tools.restrict()`
 *   落在这个 agent 的 scope 上（`<ASAR>/dsh-scope/src/store.ts:226-266`）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAT_ALLOW_TOOLS } from '../dist/chatPreset/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(here, '..')

/*
 * HEAD 上 `dist/chatPreset/guard.js` 不存在（隔离从没接上）。这里用受控的动态 import，
 * 让"没有接线"在红跑里表现为一条**看得懂**的断言失败，而不是整个文件 ERR_MODULE_NOT_FOUND。
 */
let guard
let guardImportError
try {
  guard = await import('../dist/chatPreset/guard.js')
} catch (error) {
  guard = undefined
  guardImportError = error
}

/** 取装配行模块；缺失时给出一条能直接指出"没接线"的断言失败。 */
function guardModule() {
  assert.ok(
    guard !== undefined,
    `dist/chatPreset/guard.js 必须存在（chat preset 的装配行）：${guardImportError?.message ?? ''}`,
  )
  return guard
}

/* -------------------------------------------------------------------------- */
/* 假宿主：事件总线（带 scope 过滤）+ 按 scope 保存掩码的 tools 注册表           */
/* -------------------------------------------------------------------------- */

/** 一个假的 scope key（适配 `preset` 这一层；agent 层的 key 就是 agent 对象本身）。 */
function scopeKey(label) {
  return { label }
}

/**
 * 假 Cordis 事件总线。
 *
 * `ctxOf(ownerScope)` 造出"装配行的 ctx"：它的 `on` 把监听器登记在 `ownerScope` 下。
 * `dispatchCreated(payload, chain)` 按 serial 语义派发：只有 **ownerScope 命中派发链**的监听器
 * 会被调用（顺序 = 登记顺序），任一监听器 reject 就让整次派发 reject。
 */
function makeBus() {
  const hooks = []
  const logs = []
  return {
    hooks,
    logs,
    ctxOf(ownerScope) {
      return {
        on(name, listener) {
          hooks.push({ name, ownerScope, listener })
          return () => true
        },
        logger: { warn: (message) => logs.push(message) },
      }
    },
    async dispatchCreated(payload, chain) {
      const admitted = hooks.filter((hook) => hook.name === 'agent/created' && chain.includes(hook.ownerScope))
      for (const hook of admitted) await hook.listener(payload)
      return admitted.map((hook) => hook.ownerScope.label)
    },
  }
}

/**
 * 假 `ctx.tools`：掩码**按 scope** 保存，`definitions(scope)` 只返回该 scope 链上看得到的名字。
 *
 * `facadeFor(scope, chain)` 模拟 Cordis 的 traceable 代理：从 agent.ctx 上拿到的服务，
 * `restrict` 落在该 ctx 的 scope 上（真实宿主里由 `layers.effect(this.ctx, …)` + `scopeOf(ctx)` 决定）。
 */
function makeTools(registered) {
  const masks = new Map() // scopeKey -> Set(deny)
  const restrictCalls = [] // { scope, filter }
  const definitionReads = [] // 每次读可见集时传入的 scope
  const chains = new WeakMap() // scopeKey -> 祖先链
  const visibleFor = (scope) => {
    const chain = scope === undefined ? [] : chains.get(scope) ?? [scope]
    let names = [...registered]
    for (const [key, deny] of masks) {
      if (chain.includes(key)) names = names.filter((name) => !deny.has(name))
    }
    return names
  }
  const definitions = (scope) => {
    definitionReads.push(scope)
    return visibleFor(scope).map((name) => ({ name }))
  }
  const facadeFor = (scope, options = {}) => {
    chains.set(scope, options.chain ?? [scope])
    return {
      definitions,
      restrict(filter) {
        restrictCalls.push({ scope, filter })
        if (typeof options.restrict === 'function') return options.restrict(filter)
        masks.set(scope, new Set(filter.deny ?? []))
        return () => true
      },
    }
  }
  return { definitions, facadeFor, restrictCalls, definitionReads, visibleFor }
}

/**
 * 造一个 agent：agent 对象自己就是它的 scope key（`createScope(loopCtx, this)`），
 * 所以作用域链是 `[agent, presetScope]`，`agent.ctx.tools` 的掩码落在 agent 上。
 */
function makeAgent(id, presetScope, registry, restrict) {
  const logs = []
  const agent = { id, logs }
  const chain = [agent, presetScope]
  agent.chain = chain
  agent.ctx = {
    tools: registry.facadeFor(agent, { chain, ...(restrict === undefined ? {} : { restrict }) }),
    logger: { warn: (message) => logs.push(message) },
  }
  return agent
}

/** 断言异步调用抛出带冻结码的错误，并返回它（便于继续断言 code/details）。 */
async function rejectsWithCode(promise, code) {
  let caught
  try {
    await promise
  } catch (error) {
    caught = error
  }
  assert.ok(caught !== undefined, `必须 reject（fail-closed，期望 ${code}），不许静默通过`)
  assert.equal(caught.code, code, `必须用冻结码 ${code}，实际 ${String(caught.code)}`)
  return caught
}

/* -------------------------------------------------------------------------- */
/* (i) chat 装配行：调用 installer，掩码落在该会话 scope，可见集 = 白名单        */
/* -------------------------------------------------------------------------- */

const REGISTERED = ['ask_user_question', 'todo_write', 'pwsh', 'dsh_dots', 'bcdp_page_info']

test('(i) chat 装配行注册 agent/created 监听器，并在会话装配时调用 installer', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  assert.equal(bus.hooks.length, 1, '装配行必须注册恰好一个监听器')
  assert.equal(bus.hooks[0].name, 'agent/created', '监听的事件必须是 agent/created（serial，reject ⇒ 建会话失败）')
  assert.equal(bus.hooks[0].ownerScope, chatPreset, '监听器必须登记在 preset scope 的 ctx 上（scope 过滤靠它）')

  const registry = makeTools(REGISTERED)
  const agent = makeAgent('tab-0123456789abcdef', chatPreset, registry)
  const called = await bus.dispatchCreated({ agent, source: 'startup' }, agent.chain)

  assert.deepEqual(called, ['preset:chat'], 'chat 会话的派发必须命中装配行的监听器')
  assert.equal(registry.restrictCalls.length, 1, 'restrict 必须只调一次')
  const call = registry.restrictCalls[0]
  assert.equal(call.scope, agent, '掩码必须落在 **agent 自己的 scope** 上（不是 preset 层、更不是全局）')
  assert.deepEqual(Object.keys(call.filter), ['deny'], '只传 deny（传 allow 会连带遮蔽未来工具）')
  assert.deepEqual([...call.filter.deny], ['pwsh', 'dsh_dots', 'bcdp_page_info'], 'deny = 已注册 − 白名单')
  assert.deepEqual(
    registry.visibleFor(agent).slice().sort(),
    [...CHAT_ALLOW_TOOLS].sort(),
    '装配之后该会话的可见集必须**恰好**是白名单',
  )
})

test('(i) 接线仍然是运行期反算：新注册的工具在下一次会话装配时自动落 deny', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  const registry = makeTools([...REGISTERED, 'newtool_x'])
  const agent = makeAgent('tab-aaaaaaaaaaaaaaaa', chatPreset, registry)
  await bus.dispatchCreated({ agent, source: 'resume' }, agent.chain)

  assert.ok(registry.restrictCalls[0].filter.deny.includes('newtool_x'), '没见过的新工具必须自动进 deny（不是静态名单）')
  assert.deepEqual(registry.visibleFor(agent).slice().sort(), [...CHAT_ALLOW_TOOLS].sort())
})

test('(i) resume（source=resume）也会重新遮蔽：重启后恢复的 chat 会话不是"全量工具"', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  const registry = makeTools(REGISTERED)
  const agent = makeAgent('tab-bbbbbbbbbbbbbbbb', chatPreset, registry)
  // 模拟"进程重启后恢复一个已经存在、此前从没被遮蔽过的会话"
  assert.deepEqual(registry.visibleFor(agent).slice().sort(), [...REGISTERED].sort())
  await bus.dispatchCreated({ agent, source: 'resume' }, agent.chain)
  assert.deepEqual(registry.visibleFor(agent).slice().sort(), [...CHAT_ALLOW_TOOLS].sort())
})

/* -------------------------------------------------------------------------- */
/* (ii) standard 会话不受影响：监听器根本不被调用                                */
/* -------------------------------------------------------------------------- */

test('(ii) standard 会话的派发不命中 chat 装配行：零调用、可见集一个不少', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  const registry = makeTools(REGISTERED)
  const stdPreset = scopeKey('preset:standard')
  const stdAgent = makeAgent('std-session-1', stdPreset, registry)

  const called = await bus.dispatchCreated({ agent: stdAgent, source: 'startup' }, stdAgent.chain)
  assert.deepEqual(called, [], 'standard 会话的 scope 链里没有 chat preset scope → 监听器不该被调用')
  assert.equal(registry.restrictCalls.length, 0, '**绝不**给 standard 会话装掩码')
  assert.equal(registry.definitionReads.length, 0, '连可见集都不该被读一次（不是"读了再放过"）')
  assert.deepEqual(
    registry.visibleFor(stdAgent).slice().sort(),
    [...REGISTERED].sort(),
    'standard 会话必须保留全量工具',
  )
})

test('(ii) 同一个总线里 chat 与 standard 交替：只有 chat 的可见集变化', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  const registry = makeTools(REGISTERED)
  const stdPreset = scopeKey('preset:standard')
  const stdAgent = makeAgent('std-session-2', stdPreset, registry)
  const chatAgent = makeAgent('tab-cccccccccccccccc', chatPreset, registry)

  await bus.dispatchCreated({ agent: stdAgent, source: 'startup' }, stdAgent.chain)
  await bus.dispatchCreated({ agent: chatAgent, source: 'startup' }, chatAgent.chain)
  await bus.dispatchCreated({ agent: stdAgent, source: 'startup' }, stdAgent.chain)

  assert.deepEqual(registry.visibleFor(stdAgent).slice().sort(), [...REGISTERED].sort())
  assert.deepEqual(registry.visibleFor(chatAgent).slice().sort(), [...CHAT_ALLOW_TOOLS].sort())
  assert.equal(registry.restrictCalls.length, 1, '三次派发只有 chat 那一次调用了 restrict')
  assert.equal(registry.restrictCalls[0].scope, chatAgent)
})

/* -------------------------------------------------------------------------- */
/* (iii) fail-closed：任何一处失败都必须让**会话创建失败**，不许静默降级          */
/* -------------------------------------------------------------------------- */

test('(iii) 掩码没生效（可见集多出工具）→ 派发 reject，码 E_CHAT_TOOLS_NOT_ISOLATED', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  // restrict 收下但"没落地"：可见集仍是注册表全量（模拟作用域不对 / 掩码没生效）。
  const registry = makeTools(['ask_user_question', 'xxx'])
  const agent = makeAgent('tab-dddddddddddddddd', chatPreset, registry, () => () => true)
  const error = await rejectsWithCode(
    bus.dispatchCreated({ agent, source: 'startup' }, agent.chain),
    'E_CHAT_TOOLS_NOT_ISOLATED',
  )
  assert.ok(error.message.includes('xxx'), 'message 必须点名多出来的工具')
  assert.deepEqual(error.details.extra, ['xxx'])
  assert.equal(error.details.preset, 'chat')
  assert.ok(bus.logs.some((line) => line.includes('xxx')), '失败必须打日志（不静默）')
})

test('(iii) 宿主没有 tools.restrict → 派发 reject，码 E_CHAT_DENY_FAILED', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))

  const agent = makeAgent('tab-eeeeeeeeeeeeeeee', chatPreset, makeTools(REGISTERED))
  // 只有 definitions，没有 restrict：宿主契约不满足。
  agent.ctx.tools = { definitions: () => [{ name: 'pwsh' }] }
  const error = await rejectsWithCode(
    bus.dispatchCreated({ agent, source: 'startup' }, agent.chain),
    'E_CHAT_DENY_FAILED',
  )
  assert.equal(error.details.reason, 'restrict-unavailable')
})

test('(iii) 载荷里没有 agent.ctx → 派发 reject，码 E_CHAT_DENY_FAILED（不许当"没工具所以安全"）', async () => {
  const bus = makeBus()
  const chatPreset = scopeKey('preset:chat')
  guardModule().installChatToolGuard(bus.ctxOf(chatPreset))
  const error = await rejectsWithCode(
    bus.dispatchCreated({ agent: { id: 'tab-ffffffffffffffff' }, source: 'startup' }, [chatPreset]),
    'E_CHAT_DENY_FAILED',
  )
  assert.equal(error.details.reason, 'agent-context-unavailable')
})

test('(iii) 装配行的 ctx 没有 on() → 装配时就抛 E_CHAT_DENY_FAILED（preset 起不来，不是静默跳过）', () => {
  for (const ctx of [{}, { on: 1 }, { on: 'nope' }, null, undefined]) {
    let caught
    try {
      guardModule().installChatToolGuard(ctx)
    } catch (error) {
      caught = error
    }
    assert.ok(caught !== undefined, `ctx=${JSON.stringify(ctx)} 必须抛错（fail-closed）`)
    assert.equal(caught.code, 'E_CHAT_DENY_FAILED', `ctx=${JSON.stringify(ctx)} 必须用冻结码`)
    assert.equal(caught.details.reason, 'listener-unavailable')
  }
})

test('(iii) 直接调 guardChatAgent：读 tools 抛错也必须是冻结码，不许降级', async () => {
  const scopeError = new Error('cannot get property "tools" without inject')
  const agent = {
    id: 'tab-1111111111111111',
    ctx: {
      get tools() {
        throw scopeError
      },
    },
  }
  const error = await rejectsWithCode(guardModule().guardChatAgent(agent), 'E_CHAT_DENY_FAILED')
  assert.equal(error.details.reason, 'agent-tools-unavailable')
  assert.match(error.details.cause, /without inject/)
})

/* -------------------------------------------------------------------------- */
/* 静态契约：接线必须在 preset 行里，不许回退成"插件根 ctx 的全局 deny"            */
/* -------------------------------------------------------------------------- */

test('cordis.patch.yml：chat preset 的 plugins 里有且只有一个 chat-tool-guard 行，name 与常量一致', () => {
  const guardModuleExports = guardModule()
  const patch = readFileSync(path.join(pkgDir, 'cordis.patch.yml'), 'utf8')
  const blocks = patch.split(/^-\s+insert:/m).slice(1)
  const presetBlock = blocks.find((block) => block.includes('id: preset-chat'))
  assert.ok(presetBlock !== undefined, '必须按内容找到 id: preset-chat 的 insert 块')

  const rows = [...presetBlock.matchAll(/^ {10}- id: (\S+)$/gm)].map((match) => match[1])
  assert.deepEqual(
    rows,
    ['persona', guardModuleExports.CHAT_TOOL_GUARD_ROW_ID, 'compaction'],
    'chat preset 的 plugins 必须恰好是 persona / chat-tool-guard / compaction（装配行在 compaction 组之前，见 cordis.patch.yml 的注释）',
  )
  assert.ok(
    presetBlock.includes(`name: '${guardModuleExports.CHAT_TOOL_GUARD_MODULE}'`),
    `装配行的 name 必须是 ${guardModuleExports.CHAT_TOOL_GUARD_MODULE}（包内子路径导出）`,
  )
  assert.equal(guardModuleExports.CHAT_TOOL_GUARD_ROW_ID, 'chat-tool-guard')
  assert.equal(guardModuleExports.CHAT_TOOL_GUARD_MODULE, 'dsh-dots/chat-preset-guard')
})

test('package.json：exports 暴露 ./chat-preset-guard，且目标文件随 dist 真实存在', () => {
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./chat-preset-guard'], './dist/chatPreset/guard.js')
  assert.ok(existsSync(path.join(pkgDir, 'dist', 'chatPreset', 'guard.js')), 'dist 里必须有装配行（已构建产物）')
  assert.ok(pkg.files.includes('dist'), 'files 必须覆盖 dist（装配行随包发布）')
})

test('仍是"装配行接线"：插件根入口不碰 installer，inject 仍是 [webServer, connection]', () => {
  const text = readFileSync(path.join(pkgDir, 'src', 'index.ts'), 'utf8')
  assert.ok(!text.includes('installChatToolDeny'), '根入口不许调 installer（那会遮蔽标准会话）')
  assert.ok(!text.includes('applyChatToolGuard'), '根入口不许挂装配行')
  assert.ok(!text.includes('agent/created'), '根入口不许自己监听会话创建')
  assert.match(text, /export const inject = \['webServer', 'connection'\]/, 'inject 不许因本次接线而扩大')
})
