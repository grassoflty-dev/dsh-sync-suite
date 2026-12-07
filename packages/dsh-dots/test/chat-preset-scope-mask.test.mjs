/**
 * b55：chat preset 的 **preset scope 掩码**（`installChatToolPresetMask`，主路径）行为测试。
 *
 * ## 被测缺陷（已真机证明）
 *
 * 旧实现只在 `agent/created` 上挂监听器，而该事件每个 agent **只宣告一次**
 * （`<ASAR>/dsh-agent/src/index.ts:551-573`）；切 preset 只重写 scope 父链
 * （`<ASAR>/dsh-agent-preset-registry/src/index.ts:364-383` 的 `binding.parent.rebind`），
 * 不会再宣告 ⇒ 空白会话从 standard 切到 chat 时监听器根本不跑，会话带着 9 个全局工具开跑。
 * 修复把掩码装进 **chat preset 自己的 scope**：视图沿**活的**作用域链求交
 * （`<ASAR>/dsh-tools/src/index.ts:199-227`），所以切 preset 立刻生效，不依赖任何事件。
 *
 * ## 假宿主按真实语义复刻（不是凭空假设）
 *
 * - `view()`：`inherited = 全局层 + 祖先层`（**排除视图自己的层**），每个名字要**链上每一层**
 *   都 `admits` 才可见；视图自己层的注册**无条件豁免**
 *   （`<ASAR>/dsh-tools/src/index.ts:211-225`；`admits()` 在同文件 `:78-85`）。
 * - `restrict()`：只能点"继承来的（pre-restriction）全局名"，否则抛
 *   `tools.restrict() names unknown global tool …`；编译后追加到**调用 ctx 所在 scope 的层**，
 *   并**同步** emit `tools/change`（`:162-189`；`dsh-scope/src/store.ts:226-266`）。
 * - 事件：`agent/created` 按"监听器 ctx 的 scope 是否在派发链上"过滤、serial 派发
 *   （`dsh-scope/src/index.ts:170-185`、`cordis/src/events.ts:162-171`）；`tools/change` 是
 *   emit、不过滤（`dsh-tools/src/events.ts:50-56`），监听器抛错会同步传回触发方。
 * - agent 对象本身就是它的 scope key（`<ASAR>/dsh-agent-loop/src/agent.ts:148-149`）。
 * - `restrict` 的 scope **由调用的 `this` 解析**（`<ASAR>/cordis/src/utils.ts:150-165` 的可追溯代理
 *   把 `this` 换成携带调用方 ctx 的 shadow），所以丢了接收者的调用必须失败，不能"照样"本行生效。
 * - 注册期同步抛错会**回滚**（`<ASAR>/cordis/src/fiber.ts:527-543`）：被 `tools/change` 拒掉的工具
 *   不留在注册表里（M-06 因此能断言"没留下"）。
 *
 * 产品事实：chat preset **不挂任何 tool-* 行**（`persona / chat-tool-guard / compaction`），
 * `tool-ask-user` / `tool-todo` 只由 standard/ptc 挂载，所以正确隔离的 chat 会话可见集**今天是空**。
 * 白名单是上限（"这些允许，如果挂了"），不是"已经挂上"。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(here, '..')

/*
 * 受控动态 import（同 `test/chat-preset-wiring.test.mjs:40-56`）：产物缺失/导出缺失时
 * 表现为一条**看得懂**的断言失败，而不是整个文件 ERR_MODULE_NOT_FOUND。
 */
let guard
let guardImportError
try {
  guard = await import('../dist/chatPreset/guard.js')
} catch (error) {
  guard = undefined
  guardImportError = error
}

let preset
let presetImportError
try {
  preset = await import('../dist/chatPreset/index.js')
} catch (error) {
  preset = undefined
  presetImportError = error
}

/** 取装配行模块；缺失时给出一条能直接指出"没接线"的断言失败。 */
function guardModule() {
  assert.ok(
    guard !== undefined,
    `dist/chatPreset/guard.js 必须存在（chat preset 的装配行）：${guardImportError?.message ?? ''}`,
  )
  return guard
}

/**
 * 取"主路径"函数：`installChatToolPresetMask` 是本版修复的核心。
 *
 * HEAD 的 guard.js 没有这个导出（只有 `agent/created` 监听器路径）——红跑就是要它在这里失败，
 * 而不是等到某个视图断言才以难懂的方式失败。
 */
function maskModule() {
  const module = guardModule()
  assert.equal(
    typeof module.installChatToolPresetMask,
    'function',
    'dist/chatPreset/guard.js 必须导出 installChatToolPresetMask（preset scope 掩码是唯一不依赖 agent/created 的主路径；缺失就退回"切 preset 后裸跑"的缺陷）',
  )
  return module
}

/** 取 chat 域模块（`CHAT_ALLOW_TOOLS`）：缺失时给一条可读断言。 */
function allowModule() {
  assert.ok(
    preset !== undefined,
    `dist/chatPreset/index.js 必须存在并导出 CHAT_ALLOW_TOOLS：${presetImportError?.message ?? ''}`,
  )
  assert.ok(
    Array.isArray(preset.CHAT_ALLOW_TOOLS),
    'dist/chatPreset/index.js 必须导出 CHAT_ALLOW_TOOLS（白名单是反算 deny 的唯一输入）',
  )
  return preset
}

/** 排序后的浅拷贝：视图顺序不是本文件的契约，集合相等才是。 */
function sorted(names) {
  return [...names].sort()
}

/** 断言两个名字集合相等（不看顺序），message 必须写清"哪条性质会破"。 */
function assertSameNames(actual, expected, message) {
  assert.deepEqual(sorted(actual), sorted(expected), message)
}

/** 真人观察到的 9 个全局工具名（2026-12 的 chat 会话上实际可见的那一批）。 */
const GLOBAL_NINE = [
  'bcdp_status',
  'codex_image_generate',
  'codex_subscription_preferences',
  'dsh_dots',
  'load_workspace_dependencies',
  'timeline_add',
  'timeline_list',
  'timeline_summary',
  'working_directory',
]

/** 一个假的 preset scope key（agent 层的 key 是 agent 对象本身）。 */
function scopeKey(label) {
  return { label }
}

/* -------------------------------------------------------------------------- */
/* 假宿主：按 scope 分层的 tools 注册表 + 带 scope 过滤的事件总线                 */
/* -------------------------------------------------------------------------- */

/**
 * 造一个 host 忠实的假注册表。
 *
 * 结构：`globalTools`（可变、有序）+ `layers: Map<scopeKey, {tools, restrictions}>`
 * + `parentOf: Map<scopeKey, scopeKey>`。语义逐条对齐
 * `<ASAR>/dsh-tools/src/index.ts:162-227` 与 `<ASAR>/dsh-scope/src/store.ts:192-199`。
 *
 * @param initialNames - 初始全局工具名（顺序即注册顺序）。
 */
function makeHost(initialNames) {
  const globalTools = [...initialNames]
  const layers = new Map()
  const parentOf = new Map()
  const hooks = []
  const listenerSnapshots = []
  const restrictCalls = []
  const logs = []
  const readsBroken = { value: false }

  const peekLayer = (scope) => (scope === undefined ? undefined : layers.get(scope))

  const ensureLayer = (scope) => {
    let layer = layers.get(scope)
    if (layer === undefined) {
      layer = { tools: new Map(), restrictions: [] }
      layers.set(scope, layer)
    }
    return layer
  }

  /** 作用域链：nearest → root（`scopeChainOf`，`<ASAR>/dsh-scope/src/index.ts:98-102`）。 */
  const chainOf = (scope) => {
    const chain = []
    for (let cursor = scope; cursor !== undefined; cursor = parentOf.get(cursor)) chain.push(cursor)
    return chain
  }

  /**
   * `tools/change` 是 emit、不过滤：所有监听器按登记顺序同步调用，抛错立即传给触发方
   * （`<ASAR>/dsh-tools/src/index.ts:106`；`cordis/src/events.ts:203-206`）。
   */
  const emitToolsChange = () => {
    for (const hook of [...hooks]) {
      if (hook.removed || hook.name !== 'tools/change') continue
      hook.listener()
    }
  }

  /** 继承来的名字（pre-restriction）：全局 + 祖先层工具，**排除视图自己的层**。 */
  const inheritedNames = (scope) => {
    if (scope === undefined) return [...globalTools]
    const names = new Set(globalTools)
    for (const key of chainOf(scope)) {
      if (key === scope) continue // 视图自己的注册是豁免的，不算继承
      const layer = layers.get(key)
      if (layer === undefined) continue
      for (const name of layer.tools.keys()) names.add(name)
    }
    return [...names]
  }

  /** 链上每一层的每条 restriction 都要放行（`admits`，`dsh-tools/src/index.ts:78-85`）。 */
  const admits = (scope, name) => {
    for (const key of chainOf(scope)) {
      const layer = layers.get(key)
      if (layer === undefined) continue
      for (const restriction of layer.restrictions) {
        if (restriction.allow !== undefined && !restriction.allow.has(name)) return false
        if (restriction.deny !== undefined && restriction.deny.has(name)) return false
      }
    }
    return true
  }

  /** 某个 scope 看见的工具名（`view(scope).visible` 的键；`undefined` = 全局视图）。 */
  const viewNames = (scope) => {
    if (scope === undefined) return [...globalTools]
    const visible = inheritedNames(scope).filter((name) => admits(scope, name))
    const own = layers.get(scope)
    if (own !== undefined) {
      // 视图自己层的注册无条件可见（宿主 `:219-225` 的豁免路径）。
      for (const name of own.tools.keys()) {
        if (!visible.includes(name)) visible.push(name)
      }
    }
    return visible
  }

  /**
   * `ctx.tools` 的门面：`definitions`/`schemas` 收显式 `viewScope`；`restrict` 是**方法**，
   * scope 只能从 `this.ctx.scopeTag` 解析。
   *
   * 这是复刻真实宿主的**可追溯代理**：`ctx.tools` 上的方法调用会被换成"以携带调用方 ctx 的
   * shadow 为 `this`"再执行（`<ASAR>/cordis/src/utils.ts:150-165`、`:170-225`），
   * `ToolsService.restrict()` 因此读 `scopeOf(this.ctx)` 并把 restriction 追加到**本行**的 scope 层
   * （`<ASAR>/dsh-tools/src/index.ts:162-189`；`<ASAR>/dsh-scope/src/store.ts:226-266`）。
   *
   * 所以假宿主必须按 `this` 解析 scope：`const r = tools.restrict; r(...)` 这种**丢了接收者**的调用
   * 在真实宿主里要么把 restriction 落到别处、要么直接抛错，这里一律抛错（绝不允许它"照样装在本行
   * scope 上"——那会让测试完全抓不到 detached 调用这个致命退化）。
   */
  const facadeFor = (scope) => ({
    /** 调用方 ctx 的 scope tag（真实代理就是拿它算 `scopeOf(this.ctx)`）。 */
    ctx: { scopeTag: scope },
    definitions(viewScope) {
      if (readsBroken.value) throw new Error('fake tools registry: definitions() 读失败（测试注入）')
      return viewNames(viewScope).map((name) => ({ name }))
    },
    schemas(viewScope) {
      if (readsBroken.value) throw new Error('fake tools registry: schemas() 读失败（测试注入）')
      return viewNames(viewScope).map((name) => ({ name }))
    },
    restrict(filter) {
      // 接收者必须活着：丢了 `this` 就没有 scope，按真实代理的语义直接拒绝。
      const resolvedScope = this?.ctx?.scopeTag
      if (resolvedScope === undefined) {
        throw new Error(
          'fake trace: tools.restrict() 丢了接收者（真实宿主里 restriction 会落不到本行 scope）',
        )
      }
      const allow = filter?.allow
      const deny = filter?.deny
      if (allow === undefined && deny === undefined) {
        throw new Error('tools.restrict({}) is a no-op: pass `allow` and/or `deny`')
      }
      const named = [...(allow ?? []), ...(deny ?? [])]
      // 宿主只认"继承来的全局名"；scope 自己的注册名点不得（`dsh-tools/src/index.ts:179-183`）。
      const known = inheritedNames(resolvedScope)
      const unknown = named.filter((name) => !known.includes(name))
      if (unknown.length > 0) {
        throw new Error(
          `tools.restrict() names unknown global tool${unknown.length > 1 ? 's' : ''} ` +
            `${unknown.map((name) => `"${name}"`).join(', ')}`,
        )
      }
      const compiled = {
        ...(allow !== undefined ? { allow: new Set(allow) } : {}),
        ...(deny !== undefined ? { deny: new Set(deny) } : {}),
      }
      const layer = ensureLayer(resolvedScope)
      layer.restrictions.push(compiled)
      restrictCalls.push({ scope: resolvedScope, filter })
      // 宿主在层变更后同步 emit（`dsh-scope/src/store.ts:257-263`）。
      emitToolsChange()
      let lifted = false
      return () => {
        if (lifted) return
        lifted = true
        const index = layer.restrictions.indexOf(compiled)
        if (index >= 0) layer.restrictions.splice(index, 1)
        if (layer.tools.size === 0 && layer.restrictions.length === 0) layers.delete(resolvedScope)
        emitToolsChange()
      }
    },
  })

  /**
   * 注册一个全局工具（宿主 `register` 会同步 emit `tools/change`）。
   *
   * `emit` 抛错时必须**回滚这次注册**：真实 Cordis 在 effect 应用期同步抛错时会把这次 effect 撤销
   * （`<ASAR>/cordis/src/fiber.ts:527-543`），所以被 `tools/change` 监听器拒掉的工具不会留在注册表里。
   * 假宿主照此撤销（按 `lastIndexOf` 精确摘掉刚加入的那一个），"不可体检的工具没留下"才可断言。
   */
  const register = (name) => {
    globalTools.push(name)
    try {
      emitToolsChange()
    } catch (error) {
      const index = globalTools.lastIndexOf(name)
      if (index >= 0) globalTools.splice(index, 1)
      throw error
    }
  }

  /** 在**指定 scope 自己的层**里注册工具（模拟 preset 挂 `tool-*` 行 / agent 自己的工具）。 */
  const registerOn = (scope, name) => {
    ensureLayer(scope).tools.set(name, true)
    emitToolsChange()
  }

  /**
   * 造装配行的 ctx：`on` 把监听器登记在给定 scope 下（scope 过滤靠它）。
   *
   * `options` 只给 M-11 / M-12 的宿主缺陷形态用；**不传时与旧行为逐字一致**：
   * - `on: false`：ctx 上根本没有 `on`（M-12：掩码装好之后才发现挂不上闸门）；
   * - `toolsError`：`tools` 是**一读就抛**的 getter（M-11：没有 inject 声明的 reflect ctx）。
   * 两者都不碰 `facadeFor` 的接收者模型：`restrict` 仍只能从 `this.ctx.scopeTag` 解析 scope。
   */
  const ctxFor = (scope, options = {}) => {
    const ctx = {
      logger: { warn: (message) => logs.push(message) },
    }
    if (options.on !== false) {
      ctx.on = function on(name, listener) {
        const hook = { name, ownerScope: scope, listener, removed: false }
        hooks.push(hook)
        // 记录"注册这个监听器时，调用方层上已有几条 restriction"——用来观测 apply 的顺序。
        listenerSnapshots.push({ name, scope, restrictions: peekLayer(scope)?.restrictions.length ?? 0 })
        return () => {
          hook.removed = true
        }
      }
    }
    if (options.toolsError === undefined) {
      ctx.tools = facadeFor(scope)
    } else {
      // 复刻宿主 reflect 的拒绝路径（`<ASAR>/cordis/src/reflect.ts:152`）：读属性即抛。
      Object.defineProperty(ctx, 'tools', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(String(options.toolsError))
        },
      })
    }
    return ctx
  }

  /** serial 派发 `agent/created`：只调"owner scope 在派发链上"的监听器，任一 reject 即 reject。 */
  const dispatchCreated = async (payload, chain) => {
    const admitted = hooks.filter(
      (hook) => !hook.removed && hook.name === 'agent/created' && chain.includes(hook.ownerScope),
    )
    for (const hook of admitted) await hook.listener(payload)
    return admitted.map((hook) => hook.ownerScope.label ?? String(hook.ownerScope.id ?? 'agent'))
  }

  /** 造一个 agent：agent 对象自己就是 scope key，`parentOf` 指向它绑定的 preset scope。 */
  const agentFor = (id, presetScope) => {
    const agent = { id }
    parentOf.set(agent, presetScope)
    agent.ctx = {
      tools: facadeFor(agent),
      logger: { warn: (message) => logs.push(`[agent ${id}] ${message}`) },
    }
    /** 在 agent 自己的层里注册工具（宿主里的"豁免路径"：自己的注册不受 restriction 影响）。 */
    agent.registerOwn = (name) => registerOn(agent, name)
    return agent
  }

  /** 切 preset 只重写父链（`binding.parent.rebind`），不发任何事件。 */
  const rebind = (agent, presetScope) => {
    parentOf.set(agent, presetScope)
  }

  /** 让注册表读取失败（M-06：装好掩码之后读不动了）。 */
  const breakReads = () => {
    readsBroken.value = true
  }

  /** 某个 scope 自己层上的 restriction（不存在时为空数组）。 */
  const layerRestrictions = (scope) => peekLayer(scope)?.restrictions ?? []

  /** 当前仍生效的监听器（按事件名过滤）。 */
  const activeHooks = (name) => hooks.filter((hook) => !hook.removed && hook.name === name)

  return {
    globalTools,
    layers,
    parentOf,
    hooks,
    listenerSnapshots,
    restrictCalls,
    logs,
    viewNames,
    facadeFor,
    register,
    registerOn,
    ctxFor,
    dispatchCreated,
    agentFor,
    rebind,
    breakReads,
    layerRestrictions,
    activeHooks,
  }
}

/** 同步抛错断言：返回捕获的错误，便于继续断言 code / details。 */
function throwsWithCode(fn, code, reason) {
  let caught
  try {
    fn()
  } catch (error) {
    caught = error
  }
  assert.ok(caught !== undefined, `必须**同步**抛错（fail-closed，期望 ${code}），不许静默通过`)
  assert.equal(caught.code, code, `必须用冻结码 ${code}，实际 ${String(caught.code)}`)
  if (reason !== undefined) {
    assert.equal(caught.details?.reason, reason, `details.reason 必须是 ${reason}（诊断点名的原因）`)
  }
  return caught
}

/** 异步 reject 断言：返回捕获的错误，便于继续断言 code / details。 */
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
/* M-01：主路径——切 preset 只重绑父链，不派发 agent/created，掩码也必须生效        */
/* -------------------------------------------------------------------------- */

test('M-01（路径 b）：切成 chat 只重绑父链、不再派发 agent/created，掩码仍必须立刻把可见集变空', async () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const standard = scopeKey('preset:standard')

  // 装配行的 ctx 在 chat preset scope 里：掩码因此落在 preset 层，而不是某个 agent 上。
  maskModule().apply(host.ctxFor(chat))

  // 一个"空白会话"原本绑在 standard 上。
  const agent = host.agentFor('tab-0000000000000001', standard)
  assertSameNames(host.viewNames(agent), GLOBAL_NINE, 'standard 会话在任何时刻都该看到全部 9 个全局工具（chat 掩码不许外溢）')

  // 派发一次 agent/created：chat 的监听器不在 standard 的 scope 链上，必须一次都不被调用。
  const admitted = await host.dispatchCreated({ agent, source: 'startup' }, [agent, standard])
  assert.deepEqual(
    admitted,
    [],
    'chat preset 的 agent/created 监听器不得被 standard 会话的派发命中（命中就说明 scope 过滤失效）',
  )
  assertSameNames(host.viewNames(agent), GLOBAL_NINE, 'standard 会话派发后仍必须是全量 9 个（结构性隔离）')

  // 切 preset：只重写父链，**不**派发任何事件（这正是旧实现漏掉的那条路径）。
  host.rebind(agent, chat)
  assert.deepEqual(
    host.viewNames(agent),
    [],
    '切到 chat 之后、且没有再次派发 agent/created，会话可见集必须已经是空（chat preset 不挂 tool-* 行）；非空就是"切 preset 后裸跑"的缺陷复发',
  )
})

/* -------------------------------------------------------------------------- */
/* M-02：晚注册的全局工具同步进 deny（只增不减）                                 */
/* -------------------------------------------------------------------------- */

test('M-02：掩码装好之后注册的新全局工具同步进 preset 层 deny，chat 仍为空而 standard 能看到', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const standard = scopeKey('preset:standard')
  maskModule().installChatToolPresetMask(host.ctxFor(chat))

  const chatAgent = host.agentFor('tab-0000000000000002', chat)
  const stdAgent = host.agentFor('std-0000000000000003', standard)
  assert.deepEqual(host.viewNames(chatAgent), [], '安装后 chat 会话必须是空可见集（chat preset 今天不挂 tool-* 行）')

  host.register('bcdp_page_info')

  assert.deepEqual(
    host.viewNames(chatAgent),
    [],
    '晚注册的全局工具必须被同步补进 deny；chat 会话里出现 bcdp_page_info 就说明 tools/change 闸门没兜住',
  )
  assert.ok(
    host.viewNames(stdAgent).includes('bcdp_page_info'),
    'standard 会话必须照常看到新注册的工具（掩码只属于 chat preset 层）',
  )

  const restrictions = host.layerRestrictions(chat)
  assert.equal(restrictions.length, 2, '初始 9 名 deny + 晚注册 1 名 deny = preset 层恰好两条 restriction（只增不减、不重装）')
  assert.deepEqual(
    [...restrictions[1].deny],
    ['bcdp_page_info'],
    '第二条 deny 必须只点名晚注册的那一个工具（把 9 个旧名字重装一遍说明差量算错，且会叠出无意义的层）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-03：standard 完全不受影响                                                   */
/* -------------------------------------------------------------------------- */

test('M-03：掩码只落在 chat preset 层，standard 会话视图安装前后一致且层上从未被追加 restriction', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const standard = scopeKey('preset:standard')
  const stdAgent = host.agentFor('std-0000000000000004', standard)

  const before = host.viewNames(stdAgent)
  maskModule().installChatToolPresetMask(host.ctxFor(chat))
  const after = host.viewNames(stdAgent)

  assertSameNames(before, GLOBAL_NINE, '安装前 standard 会话必须看到全部 9 个全局工具（基线）')
  assertSameNames(after, GLOBAL_NINE, '安装后 standard 会话必须一个名字都不少（chat 掩码越界就会把用户的文件/命令工具摘掉）')
  assert.deepEqual(after, before, 'standard 视图在安装前后必须逐字一致（顺序也不该被掩码扰动）')
  assert.equal(
    host.layerRestrictions(standard).length,
    0,
    'standard 自己的层上不许出现任何 restriction（掩码必须只落在 chat preset 层）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-04 / M-05：装配期失败必须同步抛冻结码，且不留半装状态                        */
/* -------------------------------------------------------------------------- */

test('M-04：ctx.tools 只有 definitions、没有 restrict → apply 同步抛 E_CHAT_DENY_FAILED（preset 直接 broken）', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const ctx = host.ctxFor(chat)
  // 只有 definitions：宿主契约不满足（restrict 是主路径唯一入口）。
  ctx.tools = { definitions: () => GLOBAL_NINE.map((name) => ({ name })) }

  const error = throwsWithCode(
    () => maskModule().apply(ctx),
    'E_CHAT_DENY_FAILED',
    'preset-restrict-unavailable',
  )
  assert.ok(
    String(error.message).includes('restrict'),
    '错误消息必须点名"没有可用的 tools.restrict"（排障要能一眼看出是宿主契约问题）',
  )
  assert.equal(host.activeHooks('tools/change').length, 0, '掩码失败必须发生在注册监听器之前（否则留下"监听器在、掩码没装"的窗口）')
  assert.equal(host.layerRestrictions(chat).length, 0, '失败时不许留下任何半装的 restriction')
})

test('M-05：definitions/schemas 都读不出来 → E_CHAT_TOOLS_NOT_ISOLATED，且没有装过 restriction', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const ctx = host.ctxFor(chat)
  let restrictCount = 0
  ctx.tools = {
    restrict() {
      restrictCount += 1
      return () => {}
    },
    definitions() {
      throw new Error('definitions 读失败（测试注入）')
    },
    schemas() {
      throw new Error('schemas 读失败（测试注入）')
    },
  }

  throwsWithCode(
    () => maskModule().apply(ctx),
    'E_CHAT_TOOLS_NOT_ISOLATED',
    'preset-registry-unavailable',
  )
  assert.equal(restrictCount, 0, '读不到全局工具名时绝不许先装一个空/猜的 deny（那等于把"未知"当成"安全"）')
  assert.equal(host.layerRestrictions(chat).length, 0, '失败必须不留半装的 restriction（nothing half-done）')
  assert.equal(host.activeHooks('tools/change').length, 0, '失败必须发生在注册监听器之前，不能留下空转的闸门')
})

/* -------------------------------------------------------------------------- */
/* M-06：晚注册工具过不了体检 → 注册方同步失败                                    */
/* -------------------------------------------------------------------------- */

test('M-06：装好掩码后注册表读不动，register() 必须同步抛出（不可体检的工具不许悄悄变可见）', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  maskModule().apply(host.ctxFor(chat))
  assert.equal(host.restrictCalls.length, 1, '初始掩码必须恰好装一次（先掩码后监听器）')

  const chatAgent = host.agentFor('tab-0000000000000006', chat)
  assert.deepEqual(host.viewNames(chatAgent), [], '掩码装好后 chat 会话必须先为空（否则下面"没留下"的断言没有基线）')

  host.breakReads()
  assert.throws(
    () => host.register('bcdp_cdp'),
    (error) => {
      assert.equal(
        error.code,
        'E_CHAT_TOOLS_NOT_ISOLATED',
        'tools/change 的同步 emit 必须把"读不到全局名"抛回注册方；只打一行日志 = 工具会在 chat 会话里变可见',
      )
      assert.equal(
        error.details?.reason,
        'preset-registry-unavailable',
        'details.reason 必须点名"preset 掩码读不到全局工具名"（诊断要能定位到闸门）',
      )
      return true
    },
  )
  assert.equal(host.restrictCalls.length, 1, '体检失败时不许再装 deny（账目保持单调，不留半遮蔽记录）')

  // 注册失败必须**不留名**：Cordis 会回滚应用期同步抛错的 effect（`<ASAR>/cordis/src/fiber.ts:527-543`），
  // 所以这个名字既不该对 chat 会话可见，也不该继续留在全局注册表里（留着 = 下一个会话照样看得到）。
  assert.ok(
    !host.viewNames(chatAgent).includes('bcdp_cdp'),
    '体检失败的工具不许对 chat 会话可见（抛错却留下可见名 = 这道闸门形同虚设）',
  )
  assert.ok(
    !host.globalTools.includes('bcdp_cdp'),
    '体检失败的工具必须从全局注册表里撤销（注册被拒却留名 = 会话仍会看到它）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-07：白名单是上限，不是封堵                                                  */
/* -------------------------------------------------------------------------- */

test('M-07：白名单是上限而不是封堵——挂在 chat preset 自己层里的 todo_write 仍可见且不进 deny', () => {
  const allow = allowModule().CHAT_ALLOW_TOOLS
  assert.ok(
    allow.includes('todo_write'),
    '白名单必须包含 todo_write（否则"上限而非封堵"这条性质本身就不成立）',
  )

  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const handle = maskModule().installChatToolPresetMask(host.ctxFor(chat))
  const agent = host.agentFor('tab-0000000000000007', chat)

  // 掩码先挡住全部 9 个全局工具（chat preset 今天不挂 tool-* 行）。
  assert.deepEqual(host.viewNames(agent), [], '掩码装好后 chat 会话先必须是空（否则下面"todo_write 可见"只证明掩码没装）')

  // 模拟 chat preset 自己挂上 `tool-todo`：注册发生在 preset 自己的层里。
  host.registerOn(chat, 'todo_write')

  assert.ok(
    host.viewNames(agent).includes('todo_write'),
    'preset 自己层里挂上的白名单工具必须对 chat 会话可见（`allow` 是"允许上线"，不是"必须挡住"）',
  )
  assert.ok(
    !handle.denied.includes('todo_write'),
    'handle.denied 不许出现 todo_write（掩码只枚举全局名，白名单名字永远不进 deny）',
  )

  // 再用 apply 走一遍装配入口：apply 返回 void，所以从 preset 层的实际 deny 记录观察同一性质。
  const applied = makeHost(GLOBAL_NINE)
  const appliedChat = scopeKey('preset:chat')
  maskModule().apply(applied.ctxFor(appliedChat))
  const appliedAgent = applied.agentFor('tab-0000000000000008', appliedChat)
  assert.deepEqual(applied.viewNames(appliedAgent), [], 'apply 之后 chat 会话同样必须是空（掩码先于监听器装上）')
  applied.registerOn(appliedChat, 'todo_write')
  assert.deepEqual(
    applied.viewNames(appliedAgent),
    ['todo_write'],
    'preset 自己层挂上的 todo_write 必须活着（掩码只遮全局名，不许把 preset 自己挂的工具一起挡掉）',
  )
  const denied = applied.layerRestrictions(appliedChat).flatMap((restriction) => [...(restriction.deny ?? [])])
  assert.ok(
    !denied.includes('todo_write'),
    'preset 层的 deny 并集不许含 todo_write（白名单名字从不进 deny，掩码只枚举全局名）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-08：per-agent 兜底仍 fail-closed                                            */
/* -------------------------------------------------------------------------- */

test('M-08：掩码之后的 per-agent 兜底仍拒绝——agent 自己层多出 pwsh_run 时派发 reject', async () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  maskModule().apply(host.ctxFor(chat))
  const agent = host.agentFor('tab-0000000000000009', chat)

  // agent 自己层里的注册是**豁免**路径：掩码遮不住它，所以只能靠 agent/created 兜底断言拦住。
  agent.registerOwn('pwsh_run')
  assert.ok(
    host.viewNames(agent).includes('pwsh_run'),
    'agent 自己层的注册必须对本人可见（宿主语义：自己层的注册无条件可见），否则这条兜底测试没有压力',
  )

  /*
   * 本假宿主产生的是 **E_CHAT_DENY_FAILED**（details.reason = 'restrict-threw'），不是
   * E_CHAT_TOOLS_NOT_ISOLATED：`installChatToolDeny` 先读可见集得到 `['pwsh_run']`，再
   * `restrict({ deny: ['pwsh_run'] })`，而宿主的 restrict 只接受"继承来的全局名"，
   * scope 自己的注册名点不得（`<ASAR>/dsh-tools/src/index.ts:179-183`；`:156-158` 的注释写明
   * "unknown names, scope-local names … fail"），于是抛错被包成内部防御性码。
   * 两个码都是冻结码、都拒绝会话——这里断言实际路径，避免用"随便哪个码"把失败语义糊过去。
   */
  const error = await rejectsWithCode(
    host.dispatchCreated({ agent, source: 'startup' }, [agent, chat]),
    'E_CHAT_DENY_FAILED',
  )
  assert.equal(
    error.details?.reason,
    'restrict-threw',
    'per-agent 兜底必须因为 restrict 拒绝 scope-local 名而失败（details.reason 要能定位到这条路径）',
  )
  assert.ok(
    String(error.message).includes('pwsh_run'),
    '错误消息必须点名 pwsh_run（兜底要能说清是哪个工具没被隔离）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-09：apply 的装配顺序与插件元数据                                            */
/* -------------------------------------------------------------------------- */

test('M-09：apply 恰好各装一个 tools/change 与 agent/created 监听器，且预设层在注册监听器之前已有 deny', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  maskModule().apply(host.ctxFor(chat))

  assert.equal(host.activeHooks('tools/change').length, 1, 'apply 必须恰好注册一个 tools/change 闸门（零个 = 晚注册工具漏进 chat）')
  assert.equal(host.activeHooks('agent/created').length, 1, 'apply 必须恰好保留一个 agent/created 兜底监听器（零个 = per-agent 断言消失）')

  const restrictions = host.layerRestrictions(chat)
  assert.equal(restrictions.length, 1, 'apply 返回时 preset 层必须已经带上初始 deny（否则监听器先于掩码，存在裸跑窗口）')
  assertSameNames(
    [...restrictions[0].deny],
    GLOBAL_NINE,
    '初始 deny 必须恰好覆盖 9 个已注册全局工具（按运行期反算，不是静态名单）',
  )

  // 监听器登记那一刻，调用方层上已有的 restriction 数：tools/change 必须是 1（先掩码后监听）。
  const changeSnapshot = host.listenerSnapshots.find((entry) => entry.name === 'tools/change')
  assert.equal(changeSnapshot?.restrictions, 1, '注册 tools/change 时 preset 层必须已有掩码（顺序反了会留下"监听器在、掩码没装"的窗口）')
  const createdSnapshot = host.listenerSnapshots.find((entry) => entry.name === 'agent/created')
  assert.ok(createdSnapshot !== undefined, 'apply 必须注册 agent/created 兜底')
  assert.ok(
    createdSnapshot.restrictions >= 1,
    '注册 agent/created 时掩码必须已经在位（兜底不许先于主路径）',
  )

  assert.deepEqual(guardModule().inject, ['tools'], 'Cordis 元数据 inject 必须恰好是 [tools]（apply 读 ctx.tools 前要先就绪）')
  assert.deepEqual(
    guardModule().CHAT_TOOL_GUARD_INJECT,
    ['tools'],
    'CHAT_TOOL_GUARD_INJECT 必须与 inject 一致（宿主按 plugin.inject 解析依赖）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-10：dispose 幂等且彻底                                                      */
/* -------------------------------------------------------------------------- */

test('M-10：dispose 摘监听器并撤销全部 restriction（视图回到 9 个），二次 dispose 不抛、denied 保留记录', () => {
  const allow = allowModule().CHAT_ALLOW_TOOLS
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const handle = maskModule().installChatToolPresetMask(host.ctxFor(chat))
  const agent = host.agentFor('tab-0000000000000010', chat)

  assert.deepEqual(host.viewNames(agent), [], 'dispose 之前 chat 会话必须是空（掩码生效）')
  assertSameNames([...handle.denied], GLOBAL_NINE, 'denied 必须记录本次实际 deny 的 9 个全局名')
  for (const name of handle.denied) {
    assert.ok(!allow.includes(name), `denied 不许包含白名单工具 ${name}（反算只 deny 白名单之外的名字）`)
  }

  handle.dispose()

  assert.equal(host.activeHooks('tools/change').length, 0, 'dispose 必须摘掉 tools/change 监听器（否则后续注册还会被旧句柄改层）')
  assert.equal(host.layerRestrictions(chat).length, 0, 'dispose 必须撤销全部 restriction（否则视图永久被遮）')
  assertSameNames(host.viewNames(agent), GLOBAL_NINE, 'dispose 之后 chat 会话视图必须回到初始 9 个（还原不彻底 = 卸载不干净）')
  assertSameNames(
    [...handle.denied],
    GLOBAL_NINE,
    'dispose 之后 denied 仍要保留记录（诊断需要知道这轮遮过什么）',
  )
  assert.doesNotThrow(() => handle.dispose(), '二次 dispose 必须幂等（不许抛）')
})

/* -------------------------------------------------------------------------- */
/* 静态钉：主路径在 apply 里必须排在兜底之前，且掩码函数不依赖 agent/created       */
/* -------------------------------------------------------------------------- */

test('静态钉：apply 先 installChatToolPresetMask(ctx) 再 installChatToolGuard(ctx)，掩码函数不引用 agent/created', () => {
  const text = readFileSync(path.join(pkgDir, 'src', 'chatPreset', 'guard.ts'), 'utf8')

  const applyStart = text.indexOf('export function apply(')
  assert.ok(applyStart >= 0, 'src/chatPreset/guard.ts 必须有 apply（Cordis 函数插件入口）')
  const applyEnd = text.indexOf('\n}', applyStart)
  assert.ok(applyEnd > applyStart, 'apply 函数体必须能找到结束位置（钉子的切片边界）')
  const applyBody = text.slice(applyStart, applyEnd + 2)

  const maskIndex = applyBody.indexOf('installChatToolPresetMask(ctx)')
  const guardIndex = applyBody.indexOf('installChatToolGuard(ctx)')
  assert.ok(
    maskIndex >= 0,
    'apply 必须调用 installChatToolPresetMask(ctx)（只挂 agent/created 就是本版要修的缺陷）',
  )
  assert.ok(
    guardIndex >= 0,
    'apply 必须保留 installChatToolGuard(ctx)（per-agent 兜底不许被删）',
  )
  assert.ok(
    maskIndex < guardIndex,
    '掩码调用必须在兜底监听器注册**之前**（顺序反了会留下"监听器在、掩码没装"的窗口）',
  )

  const maskStart = text.indexOf('export function installChatToolPresetMask(')
  assert.ok(maskStart >= 0, 'src/chatPreset/guard.ts 必须有 installChatToolPresetMask（主路径）')
  const maskEnd = text.indexOf('\n}', maskStart)
  assert.ok(maskEnd > maskStart, 'installChatToolPresetMask 函数体必须能找到结束位置（钉子的切片边界）')
  const maskBody = text.slice(maskStart, maskEnd + 2)
  assert.ok(
    !maskBody.includes("'agent/created'"),
    '掩码函数不许引用 agent/created（主路径必须在视图求值时生效，不许退回事件依赖）',
  )
  assert.ok(
    !maskBody.includes('"agent/created"'),
    '掩码函数不许引用 agent/created（双引号写法同样算退回事件依赖）',
  )
})

/* -------------------------------------------------------------------------- */
/* M-11：读 preset 的 tools 服务就抛（没有 inject 的 reflect ctx）                 */
/* -------------------------------------------------------------------------- */

test('M-11：ctx.tools 一读就抛（without inject）→ apply 同步抛 E_CHAT_DENY_FAILED（preset-restrict-unavailable），且一个监听器都不许登记', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  // 没有 inject 声明的 ctx：宿主在**读服务**这一步就拒绝（`<ASAR>/cordis/src/reflect.ts:152`）。
  const ctx = host.ctxFor(chat, { toolsError: 'cannot get property "tools" without inject' })
  assert.equal(typeof ctx.on, 'function', '这条用例的 ctx 必须仍然带 on()（失败点要落在"读服务"，不是"没有监听器口"）')

  const error = throwsWithCode(() => maskModule().apply(ctx), 'E_CHAT_DENY_FAILED', 'preset-restrict-unavailable')
  assert.ok(
    String(error.details?.cause).includes('without inject'),
    'details.cause 必须带上宿主原话（"without inject" 是排障时唯一能指向 inject 声明的线索）',
  )
  assert.equal(
    host.restrictCalls.length,
    0,
    '读服务就已经失败，绝不许先装一个猜的 deny（读不到 = 装不上掩码，不是"没有工具所以安全"）',
  )
  assert.equal(host.activeHooks('tools/change').length, 0, '读服务失败必须发生在注册闸门之前（否则留下空转的 tools/change 监听器）')
  assert.equal(host.hooks.length, 0, '这条行整体不许留下任何监听器（apply 同步失败 = 整行失败，不许留半装）')
  assert.equal(host.layerRestrictions(chat).length, 0, '失败时 preset 层不许留下半装的 restriction')
})

/* -------------------------------------------------------------------------- */
/* M-12：掩码已装、之后才发现没有 on()                                            */
/* -------------------------------------------------------------------------- */

test('M-12：掩码装好之后才发现 ctx 没有 on() → apply 抛 E_CHAT_DENY_FAILED（preset-listener-unavailable），顺序钉为"先掩码后监听器"', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const ctx = host.ctxFor(chat, { on: false })
  assert.equal('on' in ctx, false, '这条用例的 ctx 必须真的没有 on（否则测的是另一条宿主缺陷路径）')

  const error = throwsWithCode(() => maskModule().apply(ctx), 'E_CHAT_DENY_FAILED', 'preset-listener-unavailable')
  assert.ok(
    String(error.message).includes('on()'),
    '错误消息必须点名 on()（排障要能一眼看出是闸门挂不上，而不是掩码没装上）',
  )

  const restrictions = host.layerRestrictions(chat)
  assert.equal(restrictions.length, 1, '初始 deny 必须**已经**装在 preset 层上（这条测试钉的就是"先掩码后监听器"的顺序）')
  assertSameNames(
    [...(restrictions[0].deny ?? [])],
    GLOBAL_NINE,
    '那条已装的 deny 必须恰好点名 9 个种入的全局工具（否则钉的就不是真实掩码）',
  )
  assert.equal(host.activeHooks('tools/change').length, 0, '没有 on() ⇒ 不许留下任何 tools/change 闸门（半装 = "掩码在、晚注册工具漏进会话"）')
  assert.equal(host.activeHooks('agent/created').length, 0, 'apply 在掩码处就失败，agent/created 兜底同样不许注册（顺序钉的另一半）')

  /*
   * 为什么这个"半装"仍然安全：这条 restriction 归本行 ctx 的 effect 所有
   * （`<ASAR>/dsh-scope/src/store.ts:226-266`），而 apply() 抛错会让这一行失败，
   * 失败行会整代释放 preset scope（`<ASAR>/dsh-agent-preset-registry/src/mount.ts:204-216`），
   * 所以半装的掩码活不过失败的行。本用例钉的是**顺序（先掩码后监听器）与冻结码**，
   * 不是 scope 拆除本身（假宿主不建模拆除）。
   */
})

/* -------------------------------------------------------------------------- */
/* M-13：注册表读法返回 Promise → 当作不可读（同步 apply 里没有 await）             */
/* -------------------------------------------------------------------------- */

test('M-13：listRegistered 返回 Promise 且 tools 没有 definitions/schemas → E_CHAT_TOOLS_NOT_ISOLATED（preset-registry-unavailable），restrict 一次都不许调', () => {
  const host = makeHost(GLOBAL_NINE)
  const chat = scopeKey('preset:chat')
  const ctx = host.ctxFor(chat)

  let restrictCount = 0
  ctx.tools = {
    // 保留接收者模型：restrict 仍只能从 `this.ctx.scopeTag` 解析 scope。
    ctx: { scopeTag: chat },
    restrict() {
      const resolvedScope = this?.ctx?.scopeTag
      if (resolvedScope === undefined) {
        throw new Error(
          'fake trace: tools.restrict() 丢了接收者（真实宿主里 restriction 会落不到本行 scope）',
        )
      }
      restrictCount += 1
      return () => {}
    },
  }

  // 一行里没有 await：Promise 读不了 ⇒ 只能当"这条读法不可用"，这是唯一的 fail-closed 选项。
  throwsWithCode(
    () =>
      maskModule().installChatToolPresetMask(ctx, {
        listRegistered: () => Promise.resolve(['ask_user_question']),
      }),
    'E_CHAT_TOOLS_NOT_ISOLATED',
    'preset-registry-unavailable',
  )
  assert.equal(restrictCount, 0, '读不到同步的全局工具名时绝不许先装 deny（把 Promise 当"可读" = 把"未知"当"安全"）')
  assert.equal(host.restrictCalls.length, 0, '宿主门面 restrict 同样一次都不许被调用（调用了说明读取顺序变成了"先装后读"）')
  assert.equal(host.layerRestrictions(chat).length, 0, '失败必须不留半装的 restriction')
  assert.equal(host.activeHooks('tools/change').length, 0, '失败必须发生在注册闸门之前，不能留下空转的监听器')
})
