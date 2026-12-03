/**
 * b39 / mod-plugin-chat-create-cause：会话创建失败必须带**可解释的原因**（CCC-01…CCC-06）。
 *
 * 缺陷 D-2（`docs/VERIFICATION.md` §15.25.4–15.25.5）：真机请求 `cr-50e930951c08b470` 拿到的
 * 是一条冻结的 `E_SESSION_CREATE_FAILED`，谁也说不清宿主到底是「没有 chat preset」「preset 装载失败」
 * 还是「宿主内部错误」。本测试钉住三件事：
 *   1. 宿主 `RemoteError.code` 的**三个可达值**分别映射到各自冻结的 ack 码与句子；
 *   2. 认不出的抛错 / 没有 code 的抛错 / `sessionId` 不可用，各自有唯一且确定的回执；
 *   3. **不泄漏**：原始错误文本、路径、token 一个字节都不许进共享公开仓库的 ack。
 *
 * 与 `chat-requests.test.mjs` 同款做法：把 `src/chats/*.ts` 用已安装的 typescript 就地转译到
 * `.tmp/b39/plugin/` 下的临时目录再 import——因此本测试断言的是 **src**，不依赖 `dist` 是否已重建。
 * 夹具全是真实落盘文件，临时目录固定落在仓库的 `.tmp/b39/plugin/`（不入库），不联网、不碰真实 `~/.dsh`。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

/* ------------------------------------------------------------------ 被测源码（src → 临时 .js） */

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(pkgDir, '..', '..')
const require = createRequire(path.join(pkgDir, 'package.json'))
const ts = require('typescript')

/** 夹具根：`.tmp/b39/plugin/`（.gitignore 已忽略 `.tmp/`）。 */
const fixtureRoot = path.join(repoRoot, '.tmp', 'b39', 'plugin')
mkdirSync(fixtureRoot, { recursive: true })
const modRoot = mkdtempSync(path.join(fixtureRoot, 'ccc-mod-'))

/** 把两个源文件转译到同一目录，`./requests.js` 的相对 import 才能真的解析到。 */
writeFileSync(path.join(modRoot, 'package.json'), '{"type":"module"}\n', 'utf8')
for (const name of ['requests', 'createChat']) {
  const srcFile = path.join(pkgDir, 'src', 'chats', `${name}.ts`)
  const js = ts.transpileModule(readFileSync(srcFile, 'utf8'), {
    fileName: srcFile,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
  writeFileSync(path.join(modRoot, `${name}.js`), js, 'utf8')
}

const requests = await import(pathToFileURL(path.join(modRoot, 'requests.js')).href)
const chatCreate = await import(pathToFileURL(path.join(modRoot, 'createChat.js')).href)

const { createChatCreatePhase, hostSessionCreatorOf } = chatCreate
const {
  SESSION_CREATE_FAILED_CODE,
  SESSION_CREATE_FAILED_MESSAGE,
  SESSION_PRESET_UNKNOWN_CODE,
  SESSION_PRESET_UNKNOWN_MESSAGE,
  SESSION_PRESET_INVALID_CODE,
  SESSION_PRESET_INVALID_MESSAGE,
  SESSION_HOST_INTERNAL_CODE,
  SESSION_HOST_INTERNAL_MESSAGE,
  SESSION_ID_UNUSABLE_CODE,
  SESSION_ID_UNUSABLE_MESSAGE,
  HOST_UNAVAILABLE_CODE,
  HOST_UNAVAILABLE_MESSAGE,
  TITLE_NOT_APPLIED_CODE,
  TITLE_NOT_APPLIED_MESSAGE,
  ackPathOf,
  ackTextOf,
  parseChatAck,
} = requests

/* ------------------------------------------------------------------ 夹具 */

const NOW_MS = 1780000300000
const ACK_SUFFIX = '.ack.json'
const NO_HEAD = { showHead: async () => '' }

/** 合法请求 id：`cr-` + 16 位小写十六进制。 */
function reqId(index) {
  return `cr-${index.toString(16).padStart(16, '0')}`
}

function requestDoc(overrides = {}) {
  return {
    v: 1,
    requestId: overrides.requestId ?? reqId(1),
    state: overrides.state ?? 'pending',
    title: overrides.title ?? '周报提纲',
    createdAt: overrides.createdAt ?? NOW_MS,
    deviceId: overrides.deviceId ?? 'tablet-a',
  }
}

/** 在 `<workDir>/chat-requests/` 落一条真实请求文件。 */
function writeRequest(workDir, doc) {
  const dir = path.join(workDir, 'chat-requests')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, `${doc.requestId}.json`), `${JSON.stringify(doc)}\n`, 'utf8')
}

/** 每条用例自己的临时工作副本（真实文件系统，落在 `.tmp/b39/plugin/` 下）。 */
function tempWorkDir(t) {
  const dir = mkdtempSync(path.join(fixtureRoot, 'ccc-work-'))
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响断言 */
    }
  })
  return dir
}

/** 失败回执的**逐字节**期望：键序 `v,requestId,state,sessionId,code,message,at` + 一个换行。 */
function expectedFailedAck(requestId, code, message, at = NOW_MS) {
  return `${JSON.stringify({ v: 1, requestId, state: 'failed', sessionId: '', code, message, at })}\n`
}

function readAck(workDir, requestId) {
  return readFileSync(path.join(workDir, ackPathOf(requestId)), 'utf8')
}

/** 一个只会抛错的宿主端口；`error` 原样抛出（含原始文本夹具）。 */
function throwingHost(error) {
  return { async create() { throw error } }
}

/** 带 typed `code` 的宿主错误（形状同 DSH 的 RemoteError：`code` 是稳定机器码）。 */
function codedError(code, message = 'host says no') {
  const error = new Error(message)
  error.code = code
  return error
}

/* ============================================================ CCC-01 宿主错误码 → 冻结结论 */

test('CCC-01 三个可达宿主错误码各自映射到冻结的 ack 码与句子；无 code / 白名单外的 code 落到 E_SESSION_CREATE_FAILED', async () => {
  assert.equal(typeof requests.causeOfHostError, 'function', 'requests 必须导出 causeOfHostError')
  assert.equal(typeof requests.ackFieldsOfCause, 'function', 'requests 必须导出 ackFieldsOfCause')
  assert.equal(typeof requests.causeOfUnusableSessionId, 'function', 'requests 必须导出 causeOfUnusableSessionId')
  assert.equal(SESSION_PRESET_UNKNOWN_CODE, 'E_SESSION_PRESET_UNKNOWN')
  assert.equal(SESSION_PRESET_INVALID_CODE, 'E_SESSION_PRESET_INVALID')
  assert.equal(SESSION_HOST_INTERNAL_CODE, 'E_SESSION_HOST_INTERNAL')
  assert.equal(SESSION_ID_UNUSABLE_CODE, 'E_SESSION_ID_UNUSABLE')

  // 纯分类器：只认 code 字符串，别的一概 failed。
  const causes = [
    ['agent-preset/not-found', 'preset-unknown'],
    ['agent-preset/invalid', 'preset-invalid'],
    ['gateway/internal', 'host-internal'],
    ['session/conflict', 'failed'],
    ['gateway/internal ', 'failed'],
    ['', 'failed'],
  ]
  for (const [code, cause] of causes) {
    assert.equal(requests.causeOfHostError(codedError(code)), cause, `code ${JSON.stringify(code)} → ${cause}`)
  }
  for (const junk of [undefined, null, {}, 'gateway/internal', 42, { code: 42 }, { code: null }]) {
    assert.equal(requests.causeOfHostError(junk), 'failed', `${JSON.stringify(junk)} 必须落到 failed`)
  }
  assert.equal(requests.causeOfUnusableSessionId(), 'id-unusable')

  // 适配器把自己分组：三个宿主码 → 三条不同的冻结句子，且**不**透出宿主原文。
  const adapterCases = [
    ['agent-preset/not-found', SESSION_PRESET_UNKNOWN_CODE, SESSION_PRESET_UNKNOWN_MESSAGE],
    ['agent-preset/invalid', SESSION_PRESET_INVALID_CODE, SESSION_PRESET_INVALID_MESSAGE],
    ['gateway/internal', SESSION_HOST_INTERNAL_CODE, SESSION_HOST_INTERNAL_MESSAGE],
    ['session/conflict', SESSION_CREATE_FAILED_CODE, SESSION_CREATE_FAILED_MESSAGE],
  ]
  for (const [hostCode, ackCode, ackMessage] of adapterCases) {
    const creator = hostSessionCreatorOf(() => ({
      async create() { throw codedError(hostCode, `raw host text ${hostCode}`) },
      async rename() { throw new Error('unused') },
    }))
    await assert.rejects(
      () => creator.create('标题'),
      (error) => {
        assert.equal(error.code, ackCode, `${hostCode}: ack code`)
        assert.equal(error.message, ackMessage, `${hostCode}: 冻结句子`)
        assert.equal(String(error.message).includes('raw host text'), false, '原始宿主文本不得出现在错误里')
        return true
      },
      `${hostCode} 必须被翻译成 ${ackCode}`,
    )
  }

  // 无 code 的抛错：与今天一致，仍是 E_SESSION_CREATE_FAILED。
  const uncoded = hostSessionCreatorOf(() => ({
    async create() { throw new Error('boom C:\\tmp /etc/passwd') },
    async rename() { throw new Error('unused') },
  }))
  await assert.rejects(() => uncoded.create('标题'), (error) => {
    assert.equal(error.code, SESSION_CREATE_FAILED_CODE)
    assert.equal(error.message, SESSION_CREATE_FAILED_MESSAGE)
    assert.equal(error.message.includes('passwd'), false)
    return true
  })
})

/* ============================================================ CCC-02 相位 + 逐字节回执 */

test('CCC-02 相位对三个宿主错误码写出逐字节正确的 failed ack，并把 ack 路径恰好返回一次', async (t) => {
  const cases = [
    ['agent-preset/not-found', SESSION_PRESET_UNKNOWN_CODE, SESSION_PRESET_UNKNOWN_MESSAGE],
    ['agent-preset/invalid', SESSION_PRESET_INVALID_CODE, SESSION_PRESET_INVALID_MESSAGE],
    ['gateway/internal', SESSION_HOST_INTERNAL_CODE, SESSION_HOST_INTERNAL_MESSAGE],
  ]
  for (const [hostCode, ackCode, ackMessage] of cases) {
    const workDir = tempWorkDir(t)
    const requestId = reqId(1)
    writeRequest(workDir, requestDoc({ requestId }))
    // 真机链路：桩宿主控制器 → 真适配器（翻译一次）→ 真相位（再校验一次）。
    const host = hostSessionCreatorOf(() => ({
      async create() { throw codedError(hostCode, 'raw host text must not leak') },
      async rename() { throw new Error('unused') },
    }))
    const phase = createChatCreatePhase({ workDir, host, now: () => NOW_MS })

    const outcome = await phase.run(NO_HEAD)

    assert.equal(outcome.failed, 1, `${hostCode}: 计一次失败`)
    assert.equal(outcome.created, 0, `${hostCode}: 没有建成会话`)
    assert.deepEqual(outcome.paths, [ackPathOf(requestId)], `${hostCode}: 路径恰好一条`)
    assert.equal(outcome.paths.filter((rel) => rel === ackPathOf(requestId)).length, 1, `${hostCode}: 只返回一次`)
    // 逐字节：state/sessionId/新 code/新 message/注入时钟的 at，键序与换行都由 ackTextOf 定死。
    assert.equal(readAck(workDir, requestId), expectedFailedAck(requestId, ackCode, ackMessage), `${hostCode}: 逐字节`)
    const parsed = parseChatAck(readAck(workDir, requestId))
    assert.equal(parsed.state, 'failed')
    assert.equal(parsed.sessionId, '')
    assert.equal(parsed.at, NOW_MS, 'at 必须取注入时钟')
    assert.equal(readAck(workDir, requestId).includes('raw host text'), false, '原始宿主文本不得落盘')
  }

  // 第二道闸：`catch` 只认六个**回执码**。直接扔进一个宿主码（不在表里）⇒ 兜底；
  // 扔进一个白名单内的码但自带伪造 message ⇒ 句子仍取冻结表，伪造文本一个字节都不落盘。
  const rogueCases = [
    ['agent-preset/not-found', SESSION_CREATE_FAILED_CODE, SESSION_CREATE_FAILED_MESSAGE, 'rogue-host-code'],
    ['E_SESSION_PRESET_UNKNOWN', SESSION_PRESET_UNKNOWN_CODE, SESSION_PRESET_UNKNOWN_MESSAGE, 'injected rogue sentence'],
  ]
  let index = 40
  for (const [rogueCode, ackCode, ackMessage, rogueMessage] of rogueCases) {
    const workDir = tempWorkDir(t)
    const requestId = reqId(index)
    index += 1
    writeRequest(workDir, requestDoc({ requestId }))
    const rogue = new Error(rogueMessage)
    rogue.code = rogueCode
    const outcome = await createChatCreatePhase({
      workDir, host: throwingHost(rogue), now: () => NOW_MS,
    }).run(NO_HEAD)
    assert.equal(outcome.failed, 1)
    const raw = readAck(workDir, requestId)
    assert.equal(raw, expectedFailedAck(requestId, ackCode, ackMessage), `${rogueCode}: 逐字节`)
    assert.equal(raw.includes(rogueMessage), false, `${rogueCode}: 错误对象自带文本不得进入 ack`)
  }
})

/* ============================================================ CCC-03 sessionId 不可用 */

test('CCC-03 create 解析出不可用的 sessionId ⇒ E_SESSION_ID_UNUSABLE；好 sessionId + rename 失败仍是 created + E_TITLE_NOT_APPLIED', async (t) => {
  assert.equal(SESSION_ID_UNUSABLE_CODE, 'E_SESSION_ID_UNUSABLE')
  assert.equal(SESSION_ID_UNUSABLE_MESSAGE, '电脑端没有返回可用的会话 id，未创建会话')

  const unusable = [
    ['空串', async () => ({ sessionId: '' })],
    ['缺字段', async () => ({})],
    ['null', async () => null],
    ['undefined', async () => undefined],
    ['字符串', async () => 'sess-raw'],
    ['数字 id', async () => ({ sessionId: 42 })],
  ]
  let index = 1
  for (const [label, create] of unusable) {
    const workDir = tempWorkDir(t)
    const requestId = reqId(index)
    index += 1
    writeRequest(workDir, requestDoc({ requestId }))
    const outcome = await createChatCreatePhase({
      workDir, host: { create }, now: () => NOW_MS,
    }).run(NO_HEAD)

    assert.equal(outcome.failed, 1, `${label}: 计一次失败`)
    assert.equal(outcome.created, 0, `${label}: 不得算成功`)
    assert.deepEqual(outcome.paths, [ackPathOf(requestId)], `${label}: 路径恰好一条`)
    assert.equal(
      readAck(workDir, requestId),
      expectedFailedAck(requestId, SESSION_ID_UNUSABLE_CODE, SESSION_ID_UNUSABLE_MESSAGE),
      `${label}: 逐字节`,
    )
  }

  // 没带 sessionId 的宿主经适配器同样落到 E_SESSION_ID_UNUSABLE（相位与适配器口径一致）。
  const viaAdapterDir = tempWorkDir(t)
  const viaAdapterId = reqId(20)
  writeRequest(viaAdapterDir, requestDoc({ requestId: viaAdapterId }))
  const adapted = hostSessionCreatorOf(() => ({ async create() { return { sessionId: '' } } }))
  await createChatCreatePhase({ workDir: viaAdapterDir, host: adapted, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(
    readAck(viaAdapterDir, viaAdapterId),
    expectedFailedAck(viaAdapterId, SESSION_ID_UNUSABLE_CODE, SESSION_ID_UNUSABLE_MESSAGE),
    '适配器自己不抛 SESSION_CREATE_FAILED',
  )

  // 会话真的建成了，只是改名失败：仍是 created，多一条说明——这条行为一个字都不许变。
  const titledDir = tempWorkDir(t)
  const titledId = reqId(30)
  writeRequest(titledDir, requestDoc({ requestId: titledId }))
  const renameFails = hostSessionCreatorOf(() => ({
    async create() { return { sessionId: 'sess-ok' } },
    async rename() { throw new Error('rename exploded') },
  }))
  const titled = await createChatCreatePhase({ workDir: titledDir, host: renameFails, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(titled.created, 1)
  assert.equal(titled.failed, 0)
  assert.deepEqual(titled.paths, [ackPathOf(titledId)])
  const expectedCreated = `${JSON.stringify({
    v: 1,
    requestId: titledId,
    state: 'created',
    sessionId: 'sess-ok',
    code: TITLE_NOT_APPLIED_CODE,
    message: TITLE_NOT_APPLIED_MESSAGE,
    at: NOW_MS,
  })}\n`
  assert.equal(readAck(titledDir, titledId), expectedCreated, 'created + E_TITLE_NOT_APPLIED 逐字节不变')
  assert.equal(readAck(titledDir, titledId).includes('rename exploded'), false)
})

/* ============================================================ CCC-04 不泄漏 */

test('CCC-04 原始错误文本 / 路径 / token 绝不进 ack（有 code 与无 code 两条路），且回执行 ≤ 300 字节', async (t) => {
  assert.equal(typeof requests.ackFieldsOfCause, 'function')
  const rawText = 'C:\\Users\\x\\secret token=abc123 /etc/passwd'
  const forbidden = ['secret', 'token', 'abc123', 'passwd', '\\', '/']
  const variants = [
    ['无 code 的 Error', (() => new Error(rawText))()],
    ['gateway/internal', codedError('gateway/internal', rawText)],
  ]
  let index = 1
  for (const [label, error] of variants) {
    const workDir = tempWorkDir(t)
    const requestId = reqId(index)
    index += 1
    writeRequest(workDir, requestDoc({ requestId }))
    // 走真实适配器 + 真实相位：这是真机上会走的那条链。
    const host = hostSessionCreatorOf(() => ({
      async create() { throw error },
      async rename() { throw new Error(rawText) },
    }))
    await createChatCreatePhase({ workDir, host, now: () => NOW_MS }).run(NO_HEAD)

    const raw = readAck(workDir, requestId)
    const parsed = parseChatAck(raw)
    assert.equal(parsed.state, 'failed', `${label}: failed`)
    assert.equal(parsed.sessionId, '', `${label}: sessionId 空`)
    for (const needle of forbidden) {
      assert.equal(raw.includes(needle), false, `${label}: ack 不得含 ${JSON.stringify(needle)}`)
      assert.equal(parsed.code.includes(needle), false, `${label}: code 不得含 ${JSON.stringify(needle)}`)
      assert.equal(parsed.message.includes(needle), false, `${label}: message 不得含 ${JSON.stringify(needle)}`)
    }
    assert.equal(raw.includes(rawText), false, `${label}: 原始文本整段不得出现`)
    assert.equal(raw.includes('Users'), false, `${label}: 路径段不得出现`)
    assert.equal(Buffer.byteLength(raw, 'utf8') <= 300, true, `${label}: 一行 ack 不得超过 300 字节（实际 ${Buffer.byteLength(raw, 'utf8')}）`)
  }
})

/* ============================================================ CCC-05 封闭集合 */

test('CCC-05 封闭集合：恰好六个 E_* 码，形状合法；每条 message 单行、非空、≤200 字符', () => {
  assert.equal(typeof requests.ackFieldsOfCause, 'function')
  assert.equal(typeof requests.causeOfHostError, 'function')

  // 六个码 = 适配器/相位能写进 ack 的全部失败码（HOST_UNAVAILABLE + 五个原因）。
  const codes = [
    HOST_UNAVAILABLE_CODE,
    SESSION_PRESET_UNKNOWN_CODE,
    SESSION_PRESET_INVALID_CODE,
    SESSION_HOST_INTERNAL_CODE,
    SESSION_CREATE_FAILED_CODE,
    SESSION_ID_UNUSABLE_CODE,
  ]
  assert.equal(new Set(codes).size, 6, '六个码必须两两不同')
  const CODE_SHAPE = /^E_[A-Z][A-Z0-9_]{2,40}$/
  for (const code of codes) {
    assert.match(code, CODE_SHAPE, `${code} 形状必须匹配 ${CODE_SHAPE}`)
  }

  // 表里的每条 message 都必须能被平板解析：单行、非空、≤200 字符（平板侧上限）。
  const messages = [
    HOST_UNAVAILABLE_MESSAGE,
    SESSION_PRESET_UNKNOWN_MESSAGE,
    SESSION_PRESET_INVALID_MESSAGE,
    SESSION_HOST_INTERNAL_MESSAGE,
    SESSION_CREATE_FAILED_MESSAGE,
    SESSION_ID_UNUSABLE_MESSAGE,
  ]
  for (const message of messages) {
    assert.equal(typeof message, 'string')
    assert.equal(message.trim().length > 0, true, 'message 不得为空')
    assert.equal(message.includes('\n'), false, 'message 不得含 \\n')
    assert.equal(message.includes('\r'), false, 'message 不得含 \\r')
    assert.equal([...message].length <= 200, true, `message 不得超过 200 字符：${message}`)
  }

  // 每个 cause 都必须命中这六个码之一，且 code/message 成对取自同一张表。
  const causes = ['preset-unknown', 'preset-invalid', 'host-internal', 'id-unusable', 'failed']
  assert.equal(new Set(causes).size, 5)
  const seen = new Set()
  for (const cause of causes) {
    const fields = requests.ackFieldsOfCause(cause)
    assert.equal(typeof fields.code, 'string')
    assert.equal(codes.includes(fields.code), true, `${cause} 的 code 必须在六个码里`)
    assert.equal(messages.includes(fields.message), true, `${cause} 的 message 必须来自冻结表`)
    seen.add(fields.code)
  }
  assert.deepEqual(
    [...seen].sort(),
    [SESSION_CREATE_FAILED_CODE, SESSION_HOST_INTERNAL_CODE, SESSION_ID_UNUSABLE_CODE,
      SESSION_PRESET_INVALID_CODE, SESSION_PRESET_UNKNOWN_CODE].sort(),
    '五个 cause 必须一一对应五个码',
  )
  // 未知 cause（越界调用）fail-closed 到 E_SESSION_CREATE_FAILED，绝不返回空码。
  for (const unknown of ['nope', '', 'agent-preset/not-found', undefined, null, 42]) {
    assert.deepEqual(requests.ackFieldsOfCause(unknown), {
      code: SESSION_CREATE_FAILED_CODE, message: SESSION_CREATE_FAILED_MESSAGE,
    })
  }
})

/* ============================================================ CCC-06 回归钉 */

test('CCC-06 回归：宿主缺席仍是 E_HOST_UNAVAILABLE、取消请求不写 ack、磁盘已有 ack 仍只重新提交', async (t) => {
  // ① 没有控制器 / 控制器没有 create：适配器自己抛 E_HOST_UNAVAILABLE（相位写同一条冻结句）。
  await assert.rejects(
    () => hostSessionCreatorOf(() => null).create('x'),
    (error) => error.code === HOST_UNAVAILABLE_CODE && error.message === HOST_UNAVAILABLE_MESSAGE,
  )
  await assert.rejects(
    () => hostSessionCreatorOf(() => ({})).create('x'),
    (error) => error.code === HOST_UNAVAILABLE_CODE && error.message === HOST_UNAVAILABLE_MESSAGE,
  )
  const absentDir = tempWorkDir(t)
  const absentId = reqId(1)
  writeRequest(absentDir, requestDoc({ requestId: absentId }))
  const absent = await createChatCreatePhase({ workDir: absentDir, host: null, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(absent.failed, 1)
  assert.equal(
    readAck(absentDir, absentId),
    expectedFailedAck(absentId, HOST_UNAVAILABLE_CODE, HOST_UNAVAILABLE_MESSAGE),
    'host:null 的回执逐字节不变',
  )

  // ② 取消的请求：不调宿主、不写任何 ack。
  const cancelledDir = tempWorkDir(t)
  const cancelledId = reqId(2)
  writeRequest(cancelledDir, requestDoc({ requestId: cancelledId, state: 'cancelled' }))
  const cancellingHost = { async create() { throw new Error('must not be called') } }
  const cancelled = await createChatCreatePhase({ workDir: cancelledDir, host: cancellingHost, now: () => NOW_MS }).run(NO_HEAD)
  assert.deepEqual(cancelled, { paths: [], created: 0, expired: 0, failed: 0, skipped: 1 })
  assert.equal(readdirSync(path.join(cancelledDir, 'chat-requests')).some((name) => name.endsWith(ACK_SUFFIX)), false)

  // ③ 磁盘上已有合法 ack：不再建第二个会话，但路径重新交给本周期提交。
  const priorDir = tempWorkDir(t)
  const priorId = reqId(3)
  writeRequest(priorDir, requestDoc({ requestId: priorId }))
  const priorAck = ackTextOf({ requestId: priorId, state: 'created', sessionId: 'sess-old', atMs: NOW_MS - 1 })
  writeFileSync(path.join(priorDir, ackPathOf(priorId)), priorAck, 'utf8')
  let creates = 0
  const countingHost = { async create() { creates += 1; return { sessionId: 'sess-new' } } }
  const prior = await createChatCreatePhase({ workDir: priorDir, host: countingHost, now: () => NOW_MS }).run(NO_HEAD)
  assert.equal(creates, 0, '已有 ack ⇒ 绝不再建第二个会话')
  assert.deepEqual(prior.paths, [ackPathOf(priorId)], '上次写了没提交的 ack 必须重新进提交')
  assert.deepEqual(prior, { paths: [ackPathOf(priorId)], created: 0, expired: 0, failed: 0, skipped: 1 })
  assert.equal(readAck(priorDir, priorId), priorAck, 'ack 写一次就结束，绝不改写')
})
