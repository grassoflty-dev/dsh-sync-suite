/**
 * b74 / mod-plugin-chat-intent-tools / mod-plugin-dots-preset-scope 验收测试。
 *
 * 被测对象：`dist/chatIntent/{mailbox,tools,types}.js`、`cordis.patch.yml`、`package.json`。
 * 覆盖：无 `DSH_OHOS_MAILBOX` 时完全惰性（零注册、零 fs I/O）；环境存在时经传入 ctx 的
 * preset scope 只注册两个工具；文件信箱 .req/.done/.fail 协议（双重编码 result、串行、
 * 超时、畸形响应）及工具 schema / 中文描述 / 渲染文案（accepted 只表示已写入）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFileSync, existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { syncBuiltinESMExports } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(here, '..')

const INTENT_DESC =
  '在已授权且已配对的电脑上新建一条 Dots 会话，或向本机（平板）在该电脑上创建的 tab- Dots 会话继续发一条消息。只登记共享仓库里的异步意图，由电脑在同步周期处理；返回 accepted 只表示意图已写入，不代表已送达。'
const STATUS_DESC =
  '查询可用电脑与 Dots 意图的投递状态。不带 intentId 时列出已配对电脑（能否新建 / 能否继续）；带 intentId 时返回是否已写入、是否已收到电脑回执（chat-acks）。没有回执只表示尚未证明送达，不代表失败。'
const BRIDGE_CODE = 'E_INTENT_BRIDGE_UNAVAILABLE'
const BRIDGE_MESSAGE = '本机 DSH 与平板应用桥当前不可用'
const CREATE_ID = 'ci-0123456789abcdef'
const PROMPT_ID = 'ci-fedcba9876543210'
const INST_A = 'inst-0123456789abcdef'
const INST_B = 'inst-fedcba9876543210'
const TAB_A = 'tab-0123456789abcdef'

let loadedTools = null
async function loadTools() {
  if (loadedTools === null) loadedTools = await import('../dist/chatIntent/tools.js')
  return loadedTools
}

function makeTempDir(prefix = 'dsh-chat-intent-b74-') {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

function removeDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响断言结论。
  }
}

async function withMailboxEnv(dir, fn) {
  const previous = process.env.DSH_OHOS_MAILBOX
  if (dir === undefined) delete process.env.DSH_OHOS_MAILBOX
  else process.env.DSH_OHOS_MAILBOX = dir
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.DSH_OHOS_MAILBOX
    else process.env.DSH_OHOS_MAILBOX = previous
  }
}

function writeAtomic(dir, fileName, text) {
  const target = path.join(dir, fileName)
  const tmp = `${target}.tmp`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, target)
}

/** 假主机侧信箱泵：轮询 `.req`，按 handler 返回写 `.done` / `.fail`，并记录串行度。 */
function startResponder(dir, handler) {
  const requests = []
  let stopped = false
  let busy = false
  let running = null
  let maxConcurrent = 0
  let timer = null

  async function tick() {
    if (stopped) return
    let names
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith('.req')).sort()
    } catch {
      return
    }
    const concurrent = (busy ? 1 : 0) + names.length
    if (concurrent > maxConcurrent) maxConcurrent = concurrent
    if (busy || names.length === 0) return
    busy = true
    try {
      const file = names[0]
      const requestPath = path.join(dir, file)
      const rawText = fs.readFileSync(requestPath, 'utf8')
      fs.unlinkSync(requestPath)
      const raw = JSON.parse(rawText)
      const record = {
        file,
        raw,
        name: raw && raw.name,
        argsText: raw && raw.args,
        args: raw && typeof raw.args === 'string' ? JSON.parse(raw.args) : undefined,
      }
      requests.push(record)
      const action = await handler(record)
      if (action && action.doneRaw !== undefined) {
        writeAtomic(dir, file.replace(/\.req$/, '.done'), String(action.doneRaw))
      } else if (action && action.result !== undefined) {
        // 与 ArkTS mailboxSettle 相同的双重编码：外层 ok:true，result 是能力返回的 JSON 字符串。
        writeAtomic(
          dir,
          file.replace(/\.req$/, '.done'),
          JSON.stringify({ ok: true, result: JSON.stringify(action.result) }),
        )
      } else if (action && action.fail !== undefined) {
        writeAtomic(dir, file.replace(/\.req$/, '.fail'), JSON.stringify(action.fail))
      }
    } finally {
      busy = false
    }
  }

  timer = setInterval(() => {
    if (running !== null) return
    running = tick()
      .catch(() => {})
      .finally(() => {
        running = null
      })
  }, 3)

  return {
    requests,
    get maxConcurrent() {
      return maxConcurrent
    },
    async stop() {
      stopped = true
      if (timer !== null) clearInterval(timer)
      if (running !== null) await running
    },
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('CI-01 静态接线：dots preset 含 chat-intent-tools 行（compaction 前），chat preset 不含；package.json 导出与产物存在', () => {
  const patch = readFileSync(path.join(pkgDir, 'cordis.patch.yml'), 'utf8')
  const blocks = patch.split(/^-\s+insert:/m).slice(1)
  const dots = blocks.find((block) => /^ {8}id:\s*dots\s*$/m.test(block) && block.includes('dsh-agent-preset'))
  assert.ok(dots !== undefined, '必须找到 dots preset 的 insert 块')
  const rows = [...dots.matchAll(/^ {10}- id:\s*(\S+)\s*$/gm)].map((m) => m[1])
  assert.deepEqual(rows, ['persona', 'chat-intent-tools', 'compaction'], 'dots plugins 顺序应为 persona / chat-intent-tools / compaction')
  assert.match(
    dots,
    /^ {10}- id: chat-intent-tools\s*\n {12}name:\s*'dsh-dots\/chat-intent-tools'\s*$/m,
    'chat-intent-tools 行必须使用包内子路径导出名 dsh-dots/chat-intent-tools',
  )
  assert.ok(
    dots.indexOf('- id: chat-intent-tools') < dots.indexOf('- id: compaction'),
    'chat-intent-tools 必须位于 compaction 组之前',
  )
  const chat = blocks.find((block) => /^ {8}id:\s*chat\s*$/m.test(block) && block.includes('dsh-agent-preset'))
  assert.ok(chat !== undefined, '必须找到 chat preset 的 insert 块')
  assert.equal(chat.includes('chat-intent-tools'), false, 'chat preset 不得声明 chat-intent-tools 行')

  const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./chat-intent-tools'], './dist/chatIntent/tools.js', 'package.json 必须导出 ./chat-intent-tools')
  assert.ok(pkg.files.includes('dist'), 'files 必须覆盖 dist')
  assert.ok(existsSync(path.join(pkgDir, 'dist', 'chatIntent', 'tools.js')), 'dist/chatIntent/tools.js 必须存在')
  assert.ok(existsSync(path.join(pkgDir, 'dist', 'chatIntent', 'mailbox.js')), 'dist/chatIntent/mailbox.js 必须存在')
  assert.ok(existsSync(path.join(pkgDir, 'dist', 'chatIntent', 'types.js')), 'dist/chatIntent/types.js 必须存在')
})

test('CI-02 无 DSH_OHOS_MAILBOX（缺失/空白）：apply 零注册、零 fs I/O、不触碰 ctx', async () => {
  const tracked = [
    'statSync', 'readFileSync', 'writeFileSync', 'renameSync', 'unlinkSync',
    'existsSync', 'mkdirSync', 'readdirSync',
  ]
  const originals = {}
  const fsCalls = []
  for (const name of tracked) {
    originals[name] = fs[name]
    fs[name] = (...args) => {
      fsCalls.push(name)
      return originals[name](...args)
    }
  }
  syncBuiltinESMExports()
  try {
    await withMailboxEnv(undefined, async () => {
      const mod = await loadTools()
      let toolsReads = 0
      const ctx = {
        get tools() {
          toolsReads += 1
          return {
            register() {
              throw new Error('env 缺失时不得注册任何工具')
            },
          }
        },
      }
      assert.equal(mod.apply(ctx), undefined)
      assert.equal(toolsReads, 0, 'env 缺失时 apply 不得触碰 ctx.tools')
      process.env.DSH_OHOS_MAILBOX = '   '
      assert.equal(mod.apply(ctx), undefined)
      assert.equal(toolsReads, 0, 'env 为空白时 apply 不得触碰 ctx.tools')
      assert.equal(mod.inject.includes('tools'), true, '工具行 inject 仍声明 tools（宿主等待服务就绪）')
      assert.deepEqual(fsCalls, [], 'env 缺失/空白时模块加载与 apply 不得发生任何 fs I/O')
    })
  } finally {
    for (const name of tracked) fs[name] = originals[name]
    syncBuiltinESMExports()
  }
})

test('CI-03 协议与 create：.req 能力名/参数精确、.done 双重编码 result 解包，渲染 accepted 仅表示已写入', async () => {
  const dir = makeTempDir()
  const capabilityResult = {
    ok: true,
    action: 'create',
    intentId: CREATE_ID,
    target: { instanceId: INST_A, name: '书房电脑' },
    declarationId: TAB_A,
    accepted: true,
  }
  const responder = startResponder(dir, () => ({ result: capabilityResult }))
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      assert.equal(tools.length, 2)
      const result = await tools[0].execute({
        action: 'create',
        targetInstanceId: INST_A,
        title: '周报整理',
        intentId: CREATE_ID,
      })
      assert.deepEqual(result, capabilityResult, '必须解开外层的双重编码 result')
      await sleep(10)
      assert.equal(responder.requests.length, 1)
      const req = responder.requests[0]
      assert.equal(req.name, 'chat.intent', '能力名必须是 chat.intent')
      assert.equal(typeof req.argsText, 'string', '.req.args 必须是 JSON 字符串')
      assert.deepEqual(req.args, {
        action: 'create',
        targetInstanceId: INST_A,
        title: '周报整理',
        intentId: CREATE_ID,
      }, 'create 参数必须精确且不含 kind/preset 等额外字段')
      assert.match(req.file, /^\d+-\d+-[0-9a-f]+\.req$/, '请求文件名必须是安全 id.req')
      const leftovers = readdirSync(dir).filter((name) => name.endsWith('.tmp') || name.endsWith('.req'))
      assert.deepEqual(leftovers, [], '请求必须原子发布，完成后不遗留 .tmp/.req')

      const rendered = tools[0].output.render({}, result)
      assert.equal(rendered.length, 1)
      assert.equal(rendered[0].type, 'text')
      const text = rendered[0].text
      assert.match(text, /意图已登记：accepted=true/)
      assert.match(text, new RegExp(`intentId=${CREATE_ID}`))
      assert.match(text, /action=create/)
      assert.match(text, /target=书房电脑（inst-0123456789abcdef）/)
      assert.match(text, /declarationId=tab-0123456789abcdef/)
      assert.match(text, /accepted 只表示意图已写入，不代表已送达。/)
      assert.equal(text.includes('失败'), false, '成功受理的渲染不得声称失败')
      assert.equal(text.includes('投递成功'), false, '成功受理的渲染不得声称投递成功')
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-04 prompt 参数精确，渲染 promptId/sessionId 且不冒充已送达', async () => {
  const dir = makeTempDir()
  const capabilityResult = {
    ok: true,
    action: 'prompt',
    intentId: PROMPT_ID,
    target: { instanceId: INST_A, name: '书房电脑' },
    promptId: 'tp-0123456789abcdef',
    sessionId: TAB_A,
    accepted: true,
  }
  const responder = startResponder(dir, () => ({ result: capabilityResult }))
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      const result = await tools[0].execute({
        action: 'prompt',
        targetInstanceId: INST_A,
        sessionId: TAB_A,
        text: '第一行\n第二行',
        intentId: PROMPT_ID,
      })
      assert.deepEqual(result, capabilityResult)
      await sleep(10)
      const req = responder.requests[0]
      assert.equal(req.name, 'chat.intent')
      assert.deepEqual(req.args, {
        action: 'prompt',
        targetInstanceId: INST_A,
        sessionId: TAB_A,
        text: '第一行\n第二行',
        intentId: PROMPT_ID,
      }, 'prompt 参数必须精确且不含 title/kind 等额外字段')

      const text = tools[0].output.render({}, result)[0].text
      assert.match(text, /action=prompt/)
      assert.match(text, /promptId=tp-0123456789abcdef/)
      assert.match(text, /sessionId=tab-0123456789abcdef/)
      assert.match(text, /accepted 只表示意图已写入，不代表已送达。/)
      assert.equal(text.includes('失败'), false)
      assert.equal(text.includes('投递成功'), false)
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-05 chat_status：targets 字段与 accepted/published/acked/delivered/transcribed 事实渲染', async () => {
  const dir = makeTempDir()
  const targets = [
    { instanceId: INST_A, name: '书房电脑', canCreate: true, canPrompt: false },
    { instanceId: INST_B, name: '客厅电脑', canCreate: false, canPrompt: true },
  ]
  const statusWithId = {
    ok: true,
    action: 'status',
    intentId: CREATE_ID,
    intentKind: 'create',
    target: { instanceId: INST_A, name: '书房电脑' },
    accepted: true,
    declarationId: TAB_A,
    published: true,
  }
  const promptStatus = {
    ok: true,
    action: 'status',
    intentId: PROMPT_ID,
    intentKind: 'prompt',
    target: { instanceId: INST_A, name: '书房电脑' },
    accepted: true,
    promptId: 'tp-0123456789abcdef',
    sessionId: TAB_A,
    acked: false,
    delivered: false,
    transcribed: false,
  }
  const responder = startResponder(dir, (req) => {
    if (req.args.action === 'status' && req.args.intentId === undefined) {
      return {
        result: {
          ok: true,
          action: 'status',
          targets,
          recent: [{ intentId: CREATE_ID, intentKind: 'create', target: targets[0], accepted: true }],
        },
      }
    }
    if (req.args.intentId === CREATE_ID) return { result: statusWithId }
    return { result: promptStatus }
  })
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      const statusTool = tools[1]
      assert.equal(statusTool.name, 'chat_status')

      const noId = await statusTool.execute({})
      assert.equal(noId.ok, true)
      const noIdText = statusTool.output.render({}, noId)[0].text
      assert.match(noIdText, /可用电脑（已配对）：2 台/)
      assert.match(noIdText, /name=书房电脑 instanceId=inst-0123456789abcdef canCreate=true canPrompt=false/)
      assert.match(noIdText, /name=客厅电脑 instanceId=inst-fedcba9876543210 canCreate=false canPrompt=true/)
      assert.match(noIdText, /最近意图：1 条/)
      assert.match(noIdText, new RegExp(`intentId=${CREATE_ID}`))
      assert.match(noIdText, /没有回执只表示尚未证明送达，不代表失败。/)
      assert.deepEqual(responder.requests[0].args, { action: 'status' }, '不带 intentId 时只发 action:status')

      const withCreate = await statusTool.execute({ intentId: CREATE_ID })
      const createText = statusTool.output.render({}, withCreate)[0].text
      assert.deepEqual(responder.requests[1].args, { action: 'status', intentId: CREATE_ID })
      assert.match(createText, /intentKind=create/)
      assert.match(createText, /accepted=true/)
      assert.match(createText, /declarationId=tab-0123456789abcdef/)
      assert.match(createText, /published=true/)
      assert.match(createText, /没有回执只表示尚未证明送达，不代表失败。/)
      assert.equal(createText.includes('已送达'), false, '无回执状态不得声称已送达')

      const withPrompt = await statusTool.execute({ intentId: PROMPT_ID })
      const promptText = statusTool.output.render({}, withPrompt)[0].text
      assert.deepEqual(responder.requests[2].args, { action: 'status', intentId: PROMPT_ID })
      assert.match(promptText, /intentKind=prompt/)
      assert.match(promptText, /promptId=tp-0123456789abcdef/)
      assert.match(promptText, /sessionId=tab-0123456789abcdef/)
      assert.match(promptText, /acked=false/)
      assert.match(promptText, /delivered=false/)
      assert.match(promptText, /transcribed=false/)
      assert.match(promptText, /没有回执只表示尚未证明送达，不代表失败。/)
      assert.equal(promptText.includes('投递失败'), false)
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-06 能力级 {ok:false,error}：如实渲染 typed code/message，不伪造 accepted/delivered', async () => {
  const dir = makeTempDir()
  const responder = startResponder(dir, (req) => {
    if (req.args.action === 'create') {
      return { result: { ok: false, error: { code: 'E_INTENT_NOT_GRANTED', message: '这台电脑未授权 Dots 新建会话' } } }
    }
    return { result: { ok: false, error: { code: 'E_INTENT_SESSION_UNKNOWN', message: '目标会话不存在' } } }
  })
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      const created = await tools[0].execute({
        action: 'create',
        targetInstanceId: INST_A,
        title: '标题',
        intentId: CREATE_ID,
      })
      assert.deepEqual(created, {
        ok: false,
        error: { code: 'E_INTENT_NOT_GRANTED', message: '这台电脑未授权 Dots 新建会话' },
      })
      const createdText = tools[0].output.render({}, created)[0].text
      assert.match(createdText, /意图请求未受理：E_INTENT_NOT_GRANTED/)
      assert.match(createdText, /这台电脑未授权 Dots 新建会话/)
      assert.equal(createdText.includes('accepted=true'), false)
      assert.equal(createdText.includes('已送达'), false)

      const statused = await tools[1].execute({ intentId: PROMPT_ID })
      assert.deepEqual(statused, {
        ok: false,
        error: { code: 'E_INTENT_SESSION_UNKNOWN', message: '目标会话不存在' },
      })
      const statusText = tools[1].output.render({}, statused)[0].text
      assert.match(statusText, /状态查询未受理：E_INTENT_SESSION_UNKNOWN/)
      assert.match(statusText, /目标会话不存在/)
      assert.equal(statusText.includes('delivered=true'), false)
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-07 .fail 与畸形响应统一映射 E_INTENT_BRIDGE_UNAVAILABLE，不泄漏路径/提示/URL', async () => {
  const dir = makeTempDir()
  const secretHint = `mailbox=${dir} token=ghp_SECRET https://example.invalid/path`
  let call = 0
  const responder = startResponder(dir, () => {
    call += 1
    if (call === 1) {
      return { fail: { ok: false, error: 'host-dispatch-failed', hint: secretHint } }
    }
    if (call === 2) return { doneRaw: 'not-json' }
    if (call === 3) return { doneRaw: JSON.stringify({ ok: true, result: '{broken-json' }) }
    if (call === 4) return { doneRaw: JSON.stringify({ ok: false, error: 'host-failed', hint: secretHint }) }
    return { doneRaw: JSON.stringify({ ok: true, result: JSON.stringify({ ok: true }) }) }
  })
  const expected = { ok: false, error: { code: BRIDGE_CODE, message: BRIDGE_MESSAGE } }
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      for (let i = 1; i <= 5; i += 1) {
        const result = await tools[1].execute({})
        assert.deepEqual(result, expected, `第 ${i} 种传输失败必须映射为固定的 bridge-unavailable 结果`)
        const text = tools[1].output.render({}, result)[0].text
        assert.match(text, /状态查询未受理：E_INTENT_BRIDGE_UNAVAILABLE/)
        assert.match(text, /本机 DSH 与平板应用桥当前不可用/)
        assert.equal(text.includes(dir), false, '不得泄漏信箱目录路径')
        assert.equal(text.includes('ghp_SECRET'), false, '不得泄漏提示里的 token')
        assert.equal(text.includes('example.invalid'), false, '不得泄漏提示里的 URL')
        assert.equal(text.includes('host-dispatch-failed'), false, '不得泄漏宿主内部错误文本')
        assert.equal(result.error && Object.keys(result.error).sort().join(','), 'code,message', '错误对象只保留 code/message')
      }
      assert.equal(responder.requests.length, 5)
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-08 超时：映射 E_INTENT_BRIDGE_UNAVAILABLE，清理信箱文件，不泄漏路径', async () => {
  const dir = makeTempDir()
  try {
    const { MailboxClient } = await import('../dist/chatIntent/mailbox.js')
    const { buildChatIntentTools } = await loadTools()
    const client = new MailboxClient({ mailbox: dir, defaultTimeoutMs: 80, pollIntervalMs: 5 })
    const tools = buildChatIntentTools({ mailbox: client })
    const started = Date.now()
    const result = await tools[1].execute({})
    const elapsed = Date.now() - started
    assert.deepEqual(result, { ok: false, error: { code: BRIDGE_CODE, message: BRIDGE_MESSAGE } })
    assert.ok(elapsed >= 40, `必须真的等待到超时（elapsed=${elapsed}ms）`)
    assert.ok(elapsed < 3000, `超时必须按配置的短超时返回（elapsed=${elapsed}ms）`)
    const text = tools[1].output.render({}, result)[0].text
    assert.equal(text.includes(dir), false)
    assert.deepEqual(readdirSync(dir), [], '超时后必须清理 .req/.tmp/.done/.fail')
  } finally {
    removeDir(dir)
  }
})

test('CI-09 串行：并发调用一次只有一个 .req，不并行', async () => {
  const dir = makeTempDir()
  const id1 = 'ci-1111111111111111'
  const id2 = 'ci-2222222222222222'
  const responder = startResponder(dir, async (req) => {
    await sleep(25)
    return {
      result: {
        ok: true,
        action: 'status',
        intentId: req.args.intentId,
        intentKind: 'create',
        target: { instanceId: INST_A, name: '书房电脑' },
        accepted: true,
        declarationId: TAB_A,
        published: true,
      },
    }
  })
  try {
    const { MailboxClient } = await import('../dist/chatIntent/mailbox.js')
    const { buildChatIntentTools } = await loadTools()
    const client = new MailboxClient({ mailbox: dir, defaultTimeoutMs: 2000, pollIntervalMs: 2 })
    const tools = buildChatIntentTools({ mailbox: client })
    const [first, second] = await Promise.all([
      tools[1].execute({ intentId: id1 }),
      tools[1].execute({ intentId: id2 }),
    ])
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(responder.maxConcurrent, 1, '共享客户端必须串行排队，任何时刻最多一个请求在途')
    assert.deepEqual(responder.requests.map((r) => r.args.intentId), [id1, id2], '请求必须按调用顺序串行处理')
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-10 工具 schema：两个工具、中文描述逐字、enum/pattern/required、output schema 仅宿主支持子集', async () => {
  const { buildChatIntentTools } = await loadTools()
  const tools = buildChatIntentTools()
  assert.deepEqual(tools.map((t) => t.name), ['chat_intent', 'chat_status'])
  const [intent, status] = tools

  assert.equal(intent.description, INTENT_DESC)
  assert.equal(status.description, STATUS_DESC)

  const ip = intent.parameters
  assert.equal(ip.type, 'object')
  assert.equal(ip.additionalProperties, true)
  assert.equal(ip.properties.action.type, 'string')
  assert.deepEqual(ip.properties.action.enum, ['create', 'prompt'])
  assert.equal(ip.properties.targetInstanceId.type, 'string')
  assert.equal(typeof ip.properties.targetInstanceId.description, 'string')
  assert.equal(ip.properties.intentId.type, 'string')
  assert.equal(ip.properties.intentId.pattern, '^ci-[0-9a-f]{16}$')
  assert.match(ip.properties.intentId.description, /复用/)
  assert.match(ip.properties.intentId.description, /intentId/)
  assert.equal(ip.properties.title.type, 'string')
  assert.equal(ip.properties.sessionId.type, 'string')
  assert.equal(ip.properties.sessionId.pattern, '^tab-[0-9a-f]{16}$')
  assert.equal(ip.properties.text.type, 'string')
  assert.deepEqual(ip.required, ['action', 'targetInstanceId', 'intentId'])

  const sp = status.parameters
  assert.equal(sp.type, 'object')
  assert.equal(sp.additionalProperties, true)
  assert.equal(sp.properties.intentId.type, 'string')
  assert.equal(sp.properties.intentId.pattern, '^ci-[0-9a-f]{16}$')
  assert.equal((sp.required || []).length, 0, 'status 的 intentId 必须可选')

  const allowedKeys = new Set([
    'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
    'description', 'title', 'default', 'examples',
  ])
  function checkOutputSchema(node, trail) {
    assert.ok(node !== null && typeof node === 'object' && !Array.isArray(node), `${trail} 必须是 schema 对象`)
    for (const key of Object.keys(node)) {
      assert.ok(allowedKeys.has(key), `${trail} 含宿主不支持的关键字 ${key}`)
      assert.notEqual(key, 'pattern', `${trail} 的 output schema 不得使用 pattern（宿主不支持）`)
    }
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, true, `${trail} 的 object 必须显式 additionalProperties:true`)
      for (const [key, child] of Object.entries(node.properties || {})) {
        checkOutputSchema(child, `${trail}.properties.${key}`)
      }
    }
    if (node.type === 'array') checkOutputSchema(node.items, `${trail}.items`)
    if (node.oneOf) node.oneOf.forEach((child, i) => checkOutputSchema(child, `${trail}.oneOf[${i}]`))
  }
  for (const tool of tools) {
    assert.equal(typeof tool.output.schema, 'object')
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(typeof tool.execute, 'function')
    assert.ok(Number.isFinite(tool.timeoutMs) && tool.timeoutMs > 0)
    checkOutputSchema(tool.output.schema, `${tool.name}.output.schema`)
  }
})

test('CI-11 环境存在时 apply 仅经传入 ctx.tools 注册两个工具（preset scope 绑定，保留接收者）', async () => {
  const dir = makeTempDir()
  try {
    await withMailboxEnv(dir, async () => {
      const mod = await loadTools()
      assert.deepEqual([...mod.inject], ['tools'])
      assert.equal(mod.CHAT_INTENT_TOOLS_ROW_ID, 'chat-intent-tools')
      assert.equal(mod.CHAT_INTENT_TOOLS_MODULE, 'dsh-dots/chat-intent-tools')
      const registered = []
      const disposed = []
      const effects = []
      const toolsObj = {
        register(definition) {
          assert.equal(this, toolsObj, 'register 必须保留 ctx.tools 接收者（宿主据此 trace 到 preset scope）')
          registered.push(definition)
          return () => {
            disposed.push(definition.name)
          }
        },
      }
      const ctx = {
        tools: toolsObj,
        effect(factory, label) {
          effects.push({ factory, label })
          return () => {}
        },
      }
      assert.equal(mod.apply(ctx), undefined)
      assert.deepEqual(registered.map((d) => d.name), ['chat_intent', 'chat_status'])
      assert.equal(effects.length, 2)
      assert.ok(effects.some((e) => e.label.includes('chat_intent')))
      assert.ok(effects.some((e) => e.label.includes('chat_status')))
      for (const effect of effects) {
        const cleanup = effect.factory()
        assert.equal(typeof cleanup, 'function')
      }
      const cleanups = effects.map((e) => e.factory())
      for (const cleanup of cleanups) cleanup()
      assert.deepEqual(disposed.sort(), ['chat_intent', 'chat_status'], '卸载 effect 必须注销两个工具')
    })
  } finally {
    removeDir(dir)
  }
})

test('CI-12 环境存在但信箱目录缺失：调用工具映射 E_INTENT_BRIDGE_UNAVAILABLE，不创建目录', async () => {
  const root = makeTempDir()
  const missing = path.join(root, 'missing-mailbox')
  try {
    await withMailboxEnv(missing, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      const result = await tools[1].execute({})
      assert.deepEqual(result, { ok: false, error: { code: BRIDGE_CODE, message: BRIDGE_MESSAGE } })
      const text = tools[1].output.render({}, result)[0].text
      assert.match(text, /本机 DSH 与平板应用桥当前不可用/)
      assert.equal(text.includes(missing), false)
      assert.equal(existsSync(missing), false, '工具不得自行创建信箱目录')
    })
  } finally {
    removeDir(root)
  }
})

test('CI-13 非法 action：本地 typed E_INTENT_BAD_ARGS，不向信箱写入 .req', async () => {
  const dir = makeTempDir()
  const responder = startResponder(dir, () => null)
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      const result = await tools[0].execute({ action: 'delete', targetInstanceId: INST_A, intentId: CREATE_ID })
      assert.deepEqual(result, {
        ok: false,
        error: { code: 'E_INTENT_BAD_ARGS', message: 'action 必须是 create 或 prompt' },
      })
      const text = tools[0].output.render({}, result)[0].text
      assert.match(text, /意图请求未受理：E_INTENT_BAD_ARGS/)
      assert.match(text, /action 必须是 create 或 prompt/)
      await sleep(20)
      assert.equal(responder.requests.length, 0, '非法 action 不应写请求文件')
      assert.deepEqual(readdirSync(dir), [])
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

const JOURNAL_WARNING = '意图已写入，但本机幂等记录没有写成；重试同一请求可能再写一次'

test('CI-14 journalWarning：accepted 只透传与 app 冻结警告逐字相等的串，未知串丢弃，渲染固定警告行', async () => {
  const dir = makeTempDir()
  const createBase = {
    ok: true,
    action: 'create',
    intentId: CREATE_ID,
    target: { instanceId: INST_A, name: '书房电脑' },
    declarationId: TAB_A,
    accepted: true,
  }
  const promptBase = {
    ok: true,
    action: 'prompt',
    intentId: PROMPT_ID,
    target: { instanceId: INST_A, name: '书房电脑' },
    promptId: 'tp-0123456789abcdef',
    sessionId: TAB_A,
    accepted: true,
  }
  let current = null
  const responder = startResponder(dir, () => ({ result: current }))
  try {
    await withMailboxEnv(dir, async () => {
      const { buildChatIntentTools } = await loadTools()
      const tools = buildChatIntentTools()
      // create：精确匹配冻结警告 → 透传（白名单外字段与任意字符串仍被丢弃）+ 渲染固定警告行
      current = { ...createBase, journalWarning: JOURNAL_WARNING, unknownField: '/data/secret' }
      const created = await tools[0].execute({
        action: 'create', targetInstanceId: INST_A, title: '周报整理', intentId: CREATE_ID,
      })
      assert.equal(created.journalWarning, JOURNAL_WARNING)
      assert.deepEqual(
        Object.keys(created).sort(),
        ['accepted', 'action', 'declarationId', 'intentId', 'journalWarning', 'ok', 'target'],
        '只允许白名单字段 + 精确冻结的 journalWarning',
      )
      const createdText = tools[0].output.render({}, created)[0].text
      assert.ok(createdText.includes(`警告：${JOURNAL_WARNING}`), '渲染必须显示固定中文警告行')
      assert.match(createdText, /重试同一请求可能再写一次/)
      assert.equal(createdText.includes('/data/secret'), false)
      assert.equal(createdText.includes('unknownField'), false)
      // prompt：精确匹配冻结警告 → 透传 + 渲染
      current = { ...promptBase, journalWarning: JOURNAL_WARNING }
      const prompted = await tools[0].execute({
        action: 'prompt', targetInstanceId: INST_A, sessionId: TAB_A, text: '继续', intentId: PROMPT_ID,
      })
      assert.equal(prompted.journalWarning, JOURNAL_WARNING)
      const promptedText = tools[0].output.render({}, prompted)[0].text
      assert.ok(promptedText.includes(`警告：${JOURNAL_WARNING}`))
      assert.match(promptedText, /accepted 只表示意图已写入，不代表已送达。/)
      // 非冻结值（路径 / 相似改写 / 非字符串）一律丢弃；accepted:true 仍保留，但不出现 warning
      for (const bad of [
        '/data/local/secret',
        `${JOURNAL_WARNING}（改写）`,
        '意图已写入',
        '/data/secret\n' + JOURNAL_WARNING,
        1,
        true,
        null,
        { text: JOURNAL_WARNING },
      ]) {
        current = { ...createBase, journalWarning: bad }
        const result = await tools[0].execute({
          action: 'create', targetInstanceId: INST_A, title: '周报整理', intentId: CREATE_ID,
        })
        assert.equal(result.ok, true)
        assert.equal(result.accepted, true)
        assert.equal('journalWarning' in result, false, `未知 warning 不得透传: ${JSON.stringify(bad)}`)
        const text = tools[0].output.render({}, result)[0].text
        assert.equal(text.includes('警告：'), false, '无冻结警告时不渲染警告行')
        assert.equal(text.includes('/data/'), false)
      }
      // prompt 的未知 warning 同样丢弃
      current = { ...promptBase, journalWarning: `${JOURNAL_WARNING}\n/data/secret` }
      const promptBad = await tools[0].execute({
        action: 'prompt', targetInstanceId: INST_A, sessionId: TAB_A, text: '继续', intentId: PROMPT_ID,
      })
      assert.equal('journalWarning' in promptBad, false)
      // 渲染层同样只认冻结串（直接给未清洗值也不输出）
      const rawText = tools[0].output.render({}, { ...createBase, journalWarning: '/data/local/secret' })[0].text
      assert.equal(rawText.includes('警告：'), false)
      assert.equal(rawText.includes('/data/'), false)
      // schema 暴露 journalWarning 字符串字段
      assert.equal(tools[0].output.schema.properties.journalWarning.type, 'string')
    })
  } finally {
    await responder.stop()
    removeDir(dir)
  }
})

test('CI-15 插件 INTENT_JOURNAL_WARNING 必须与 app model/chatIntent.ts 的冻结常量逐字一致', async () => {
  const appSource = readFileSync(
    path.resolve(pkgDir, '../../apps/arkui-schedule/entry/src/main/ets/model/chatIntent.ts'),
    'utf8',
  )
  const match = /export const INTENT_JOURNAL_WARNING: string =\s*'([^']*)'/.exec(appSource)
  assert.ok(match !== null, '必须能在 app model/chatIntent.ts 定位 INTENT_JOURNAL_WARNING')
  assert.equal(JOURNAL_WARNING, match[1], '测试内字面量必须与 app 冻结文案一致')
  const types = await import('../dist/chatIntent/types.js')
  assert.equal(types.INTENT_JOURNAL_WARNING, match[1], '插件常量必须与 app 冻结文案逐字一致')
})
