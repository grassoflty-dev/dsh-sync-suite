/**
 * b68 Stage-2 平板→PC 暂存导出（`peerExport.ts`）的 IO 测试。
 *
 * 全部使用仓库 `.tmp/b68/fixture/` 下的临时 `$DSH_HOME` + 现造 zstd 帧会话；
 * 绝不读写真实 `~/.dsh`、不跑 git、不联网、不写仓库。
 * 被测对象是编译产物 `dist/chats/peerExport.js`（前置：`node scripts/build.mjs`）。
 *
 * 钉住的合同：
 *  - 只暂存冻结 header ∈ {chat,dots}、有效 preset ∈ {chat,dots}、且现有 `buildChatExport()`
 *    能构建投影的会话；standard / 未知 / 截断 / 坏行 / 空 / 不安全 id / builder 报错一律跳过；
 *  - 只写 `<dshHome>/peer-export/<sessionId>/{session.jsonl,staged.json}`（原子 tmp+rename，
 *    session.jsonl 先、staged.json 最后，tmp 清理），staged.json 单行紧凑 JSON + LF、键集合恰为
 *    合同字段（无 owner/device/lease）；sha256 对 session.jsonl 字节；无 git / 无仓库写入；
 *  - 幂等：注入 now 时再次运行（即使 now 不同）字节不变、written=0；未注入 now 时 updatedAt 取
 *    源会话文件 mtime，故清理暂存后重导出仍逐字节一致；部分/损坏记录原子重写；
 *  - 可发布 id 与 App/bridge 同口径：契约安全 id 之外，含 `.tmp-`/`.bak-`、以 `.tmp`/`.bak`
 *    结尾或含 `..` 的 id 也跳过（App 拒收，暂存也永远排不空）；
 *  - `session.jsonl` 与 `buildChatExport().jsonl` 逐字节一致（单一投影，不造第二套语义）；
 *  - `isEmbeddedHost()` 只认非空 trimmed 的 `DSH_OHOS_APP_REPO_DIR`；`apply` 的触发被它门控。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'

import { buildChatExport } from '../dist/chats/exportChats.js'
import { isEmbeddedHost, runPeerExportStaging } from '../dist/chats/peerExport.js'
import {
  PEER_EXPORT_DIR,
  TABLET_OWNER_HOST,
  parseStagedSession,
  parseTabletPeerRecord,
} from '../dist/chats/peerTabletSessions.js'
import { sha256Hex } from '../dist/chats/peerSessions.js'
import { listLocalSessions, readSessionEvents } from '../dist/chats/readSessions.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const FIXTURE_ROOT = path.join(REPO_ROOT, '.tmp', 'b68', 'fixture')

const STAGED_REQUIRED = [
  'schemaVersion',
  'sessionId',
  'agentPreset',
  'title',
  'createdAt',
  'updatedAt',
  'messageCount',
  'sha256',
  'workspaceName',
  'redactions',
]
const STAGED_KEY_ORDER = [...STAGED_REQUIRED, 'model']

/* -------------------------------------------------------------------------- */
/* 夹具：全部落在 .tmp/b68/fixture/                                             */
/* -------------------------------------------------------------------------- */

async function fixtureDir(t, prefix) {
  await mkdir(FIXTURE_ROOT, { recursive: true })
  const dir = await mkdtemp(path.join(FIXTURE_ROOT, prefix))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return dir
}

/** 压一帧（带 checksum，与现有 chat-export 测试同一造法）。 */
function frame(text) {
  return zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
}

const headerLine = (id, preset = 'chat', extra = {}) =>
  JSON.stringify({
    type: 'session',
    version: 4,
    id,
    agentPreset: preset,
    createdAt: 1700000000000,
    cwd: 'C:\\work\\proj',
    isSeeded: false,
    delegationDepth: 0,
    ...extra,
  })

const userLine = (text, extraData = {}, seq = 1) =>
  JSON.stringify({
    type: 'user/message',
    seq,
    time: 1700000001000 + seq,
    data: { role: 'user', content: [{ type: 'text', text }], ...extraData },
    surfaceOp: 'append',
  })

const assistantLine = (text = 'ack', seq = 2) =>
  JSON.stringify({
    type: 'assistant/message',
    seq,
    time: 1700000002000 + seq,
    data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
    surfaceOp: 'append',
  })

const selectLine = (preset, seq = 9) =>
  JSON.stringify({
    type: 'agent-preset/selected',
    seq,
    time: 1700000003000 + seq,
    data: { agentPreset: preset },
    surfaceOp: 'append',
  })

const titleLine = (title, seq = 3) =>
  JSON.stringify({
    type: 'session/title',
    seq,
    time: 1700000003000,
    data: { title, source: { kind: 'fallback' } },
    surfaceOp: 'append',
  })

const requestHeaderLine = (provider, model, seq = 4) =>
  JSON.stringify({
    type: 'request/header',
    seq,
    time: 1700000004000,
    data: { header: { config: { provider, model } }, reason: 'initial' },
  })

/** 写一个会话文件：chunks 每项是"一帧的明文"，Buffer 则视为已压好的帧。 */
async function writeSessionFile(sessionsRoot, sessionId, chunks, slug = '--work--') {
  const dir = path.join(sessionsRoot, slug, sessionId)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  const buffer = Buffer.concat(chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : frame(chunk))))
  await writeFile(file, buffer)
  return { file, dir }
}

async function setupHome(t) {
  const root = await fixtureDir(t, 'peer-export-')
  const homeDir = root
  const dshRoot = path.join(root, '.dsh')
  return {
    root,
    homeDir,
    dshRoot,
    sessionsRoot: path.join(dshRoot, 'sessions'),
    exportRoot: path.join(dshRoot, PEER_EXPORT_DIR),
  }
}

async function listFilesRecursive(dir, root = dir) {
  const out = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    const rel = path.relative(root, full)
    if (entry.isDirectory()) out.push(...(await listFilesRecursive(full, root)))
    else out.push(rel)
  }
  return out.sort()
}

async function treeHashes(dir) {
  const hashes = new Map()
  for (const rel of await listFilesRecursive(dir)) {
    hashes.set(rel, sha256Hex(await readFile(path.join(dir, rel))))
  }
  return hashes
}

/**
 * 13 个合成会话（同一 slug）：
 *  1 chat-1             header chat，有标题/model → 暂存
 *  2 dots-1             header dots → 暂存
 *  3 chat-to-dots       header chat + 后选 dots；含合成来源与原始 system/message → 暂存（冻结值 chat）
 *  4 chat-empty-1       header chat、零轮 → 暂存
 *  5 chat-to-standard   header chat + 后选 standard → 有效 preset 非白名单，跳过
 *  6 standard-to-chat   header standard + 后选 chat → 冻结 header 门，跳过
 *  7 weird-1            header 未知 preset → 跳过
 *  8 no-header          无 header → 跳过
 *  9 truncated-1        帧尾截断 → builder 拒绝，跳过
 * 10 bad-line-1         明文含坏 JSON 行 → builder 拒绝，跳过
 * 11 empty-1            空文件 → 跳过
 * 12 bad id             sessionId 不安全 → 跳过
 * 13 escape-1           header id '../escape'（builder 拒绝）→ 跳过，且不得写到根外
 */
async function writeFixtureSessions(sessionsRoot) {
  await writeSessionFile(sessionsRoot, 'chat-1', [
    `${headerLine('chat-1', 'chat')}\n`,
    `${userLine('hello', {}, 1)}\n`,
    `${assistantLine('ack', 2)}\n`,
    `${titleLine('Chat title', 3)}\n`,
    `${requestHeaderLine('provider', 'model', 4)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'dots-1', [
    `${headerLine('dots-1', 'dots')}\n`,
    `${userLine('dot user', {}, 1)}\n`,
    `${assistantLine('dot ack', 2)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'chat-to-dots', [
    `${headerLine('chat-to-dots', 'chat')}\n`,
    `${userLine('real user', {}, 1)}\n`,
    `${userLine('synthetic', { source: { kind: 'runtime-context' } }, 2)}\n`,
    `${assistantLine('answer', 3)}\n`,
    `${selectLine('dots', 4)}\n`,
    `${JSON.stringify({ type: 'system/message', seq: 5, time: 1700000005000, data: { content: 'raw system prompt' } })}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'chat-empty-1', [`${headerLine('chat-empty-1', 'chat')}\n`])
  await writeSessionFile(sessionsRoot, 'chat-to-standard', [
    `${headerLine('chat-to-standard', 'chat')}\n`,
    `${userLine('x', {}, 1)}\n`,
    `${selectLine('standard', 2)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'standard-to-chat', [
    `${headerLine('standard-to-chat', 'standard')}\n`,
    `${userLine('x', {}, 1)}\n`,
    `${selectLine('chat', 2)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'weird-1', [
    `${headerLine('weird-1', 'weird')}\n`,
    `${userLine('x', {}, 1)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'no-header', [`${userLine('x', {}, 1)}\n`])
  const fullFrame = frame(`${headerLine('truncated-1', 'chat')}\n${userLine('x', {}, 1)}\n`)
  await writeSessionFile(sessionsRoot, 'truncated-1', [fullFrame.subarray(0, Math.max(1, fullFrame.length - 3))])
  await writeSessionFile(sessionsRoot, 'bad-line-1', [
    `${headerLine('bad-line-1', 'chat')}\n`,
    'not-json\n',
  ])
  await writeSessionFile(sessionsRoot, 'empty-1', [])
  await writeSessionFile(sessionsRoot, 'bad id', [`${headerLine('bad id', 'chat')}\n`, `${userLine('x', {}, 1)}\n`])
  await writeSessionFile(sessionsRoot, 'escape-1', [
    `${headerLine('../escape', 'chat')}\n`,
    `${userLine('x', {}, 1)}\n`,
  ])
}

/* -------------------------------------------------------------------------- */
/* 1. 嵌入宿主门                                                                */
/* -------------------------------------------------------------------------- */

test('PE-1: isEmbeddedHost 只认非空 trimmed 的 DSH_OHOS_APP_REPO_DIR', () => {
  assert.equal(isEmbeddedHost({ DSH_OHOS_APP_REPO_DIR: '/data/git-repo' }), true)
  assert.equal(isEmbeddedHost({ DSH_OHOS_APP_REPO_DIR: '  /data/git-repo  ' }), true)
  assert.equal(isEmbeddedHost({ DSH_OHOS_APP_REPO_DIR: 'x' }), true)
  for (const env of [
    {},
    { DSH_OHOS_APP_REPO_DIR: '' },
    { DSH_OHOS_APP_REPO_DIR: '   ' },
    { DSH_OHOS_APP_REPO_DIR: undefined },
    { DSH_HOME: '/x' },
    { DSH_PROFILE_DIR: '/x' },
    { DSH_OHOS_APP_API_KEY: 'not-a-pointer' },
  ]) {
    assert.equal(isEmbeddedHost(env), false, `${JSON.stringify(env)} 不应视为嵌入宿主`)
  }
  assert.equal(isEmbeddedHost({ DSH_OHOS_APP_REPO_DIR: 42 }), false)
  assert.equal(isEmbeddedHost(null), false)
})

/* -------------------------------------------------------------------------- */
/* 2. 暂存导出：筛选 / 文件形状 / 只写 staging                                   */
/* -------------------------------------------------------------------------- */

test('PE-2: 只暂存 chat/dots；文件形状、键集合、hash、计数与"只写 staging"', async (t) => {
  const home = await setupHome(t)
  await writeFixtureSessions(home.sessionsRoot)

  const repoTopBefore = (await readdir(REPO_ROOT)).sort()
  const gitIndex = path.join(REPO_ROOT, '.git', 'index')
  const indexBefore = await stat(gitIndex).catch(() => null)
  const sessionHashesBefore = await treeHashes(home.sessionsRoot)
  const filesBefore = await listFilesRecursive(home.root)

  const now = new Date('2026-12-10T00:00:00.000Z')
  const result = await runPeerExportStaging({ homeDir: home.homeDir, now })
  assert.deepEqual(result, { scanned: 13, staged: 4, skipped: 9, written: 4 })

  // 仓库 / 工作树未被写：顶层条目、.git/index、无 chat-sessions；新增文件只在 staging 根内
  assert.deepEqual((await readdir(REPO_ROOT)).sort(), repoTopBefore, '仓库顶层条目不得变化')
  if (indexBefore !== null) {
    const indexAfter = await stat(gitIndex)
    assert.equal(indexAfter.size, indexBefore.size, '.git/index 大小不得变化')
    assert.equal(indexAfter.mtimeMs, indexBefore.mtimeMs, '.git/index 不得被改动')
  }
  assert.equal(existsSync(path.join(REPO_ROOT, 'chat-sessions')), false)
  assert.equal(existsSync(path.join(PACKAGE_DIR, 'chat-sessions')), false)
  const filesAfter = await listFilesRecursive(home.root)
  const added = filesAfter.filter((rel) => !filesBefore.includes(rel))
  assert.ok(added.length > 0)
  const exportPrefix = `${path.join('.dsh', PEER_EXPORT_DIR)}${path.sep}`
  for (const rel of added) {
    assert.ok(rel.startsWith(exportPrefix), `导出器只能写 <dshHome>/peer-export，却新增了 ${rel}`)
  }
  assert.deepEqual(await treeHashes(home.sessionsRoot), sessionHashesBefore, '源会话存储不得被改动')

  const exported = (await readdir(home.exportRoot)).sort()
  assert.deepEqual(exported, ['chat-1', 'chat-empty-1', 'chat-to-dots', 'dots-1'])
  assert.deepEqual(
    (await readdir(home.dshRoot)).sort(),
    ['peer-export', 'sessions'],
    'dshHome 下只应有既有 sessions 与 peer-export',
  )

  for (const id of exported) {
    const dir = path.join(home.exportRoot, id)
    assert.deepEqual((await readdir(dir)).sort(), ['session.jsonl', 'staged.json'], `${id} 无 tmp 残留`)
    const sessionBytes = await readFile(path.join(dir, 'session.jsonl'))
    const stagedText = await readFile(path.join(dir, 'staged.json'), 'utf8')
    assert.ok(stagedText.endsWith('\n'), `${id} staged.json 必须以 LF 结尾`)
    assert.equal(stagedText.split('\n').length, 2, `${id} staged.json 是单行紧凑 JSON + 一个 LF`)
    assert.equal(stagedText.includes('\r'), false)
    const raw = JSON.parse(stagedText)
    assert.equal(stagedText, `${JSON.stringify(raw)}\n`, `${id} staged.json 必须逐字节等于紧凑 JSON + LF`)
    assert.equal(raw.schemaVersion, 1)
    assert.equal(raw.sessionId, id)
    assert.equal(raw.sha256, sha256Hex(sessionBytes), `${id} sha256 必须等于 session.jsonl 字节`)
    assert.deepEqual(
      Object.keys(raw),
      raw.model === undefined ? STAGED_REQUIRED : STAGED_KEY_ORDER,
      `${id} staged.json 键集合/键序必须恰为合同字段`,
    )
    for (const banned of ['ownerDeviceId', 'ownerHost', 'deviceId', 'lease', 'cwd', 'path']) {
      assert.equal(banned in raw, false, `${id} staged 不得含 ${banned}`)
    }
    const parsed = parseStagedSession(stagedText, sessionBytes, id)
    assert.equal(parsed.ok, true, `${id}: ${JSON.stringify(parsed)}`)
    assert.equal(parsed.staged.sessionId, id)
    assert.equal(parsed.staged.sha256, raw.sha256)
    assert.ok(['chat', 'dots'].includes(parsed.staged.agentPreset))
    assert.ok(['chat', 'dots'].includes(parsed.transcript.preset))
  }

  // chat-to-dots：冻结 header=chat，有效 preset=dots；合成/原始事件不进转录
  const c2dText = await readFile(path.join(home.exportRoot, 'chat-to-dots', 'staged.json'), 'utf8')
  const c2dBytes = await readFile(path.join(home.exportRoot, 'chat-to-dots', 'session.jsonl'))
  const c2d = parseStagedSession(c2dText, c2dBytes, 'chat-to-dots')
  assert.equal(c2d.ok, true)
  assert.equal(c2d.staged.agentPreset, 'chat', 'agentPreset 是冻结 header 值，不是有效 preset')
  assert.equal(c2d.transcript.preset, 'dots', '展示 preset 是有效 preset')
  assert.deepEqual(c2d.transcript.messages, [
    { role: 'user', text: 'real user' },
    { role: 'assistant', text: 'answer' },
  ])
  const c2dJson = c2dBytes.toString('utf8')
  for (const banned of ['synthetic', 'raw system prompt']) assert.equal(c2dJson.includes(banned), false)

  // chat-empty-1：零轮会话也要发布
  const emptyStaged = JSON.parse(await readFile(path.join(home.exportRoot, 'chat-empty-1', 'staged.json'), 'utf8'))
  assert.equal(emptyStaged.messageCount, 0)
  assert.equal(emptyStaged.agentPreset, 'chat')

  // chat-1：model 取现有 builder 的 request/header 结果；workspaceName 仅是末段名
  const chatStaged = JSON.parse(await readFile(path.join(home.exportRoot, 'chat-1', 'staged.json'), 'utf8'))
  assert.equal(chatStaged.model, 'provider/model')
  assert.equal(chatStaged.workspaceName, 'proj')
  assert.equal(chatStaged.title, 'Chat title')
  assert.equal(chatStaged.messageCount, 2)
  assert.ok(chatStaged.redactions >= 1)
})

/* -------------------------------------------------------------------------- */
/* 3. 与现有导出器逐字节对拍（单一投影）                                          */
/* -------------------------------------------------------------------------- */

test('PE-3: staged session.jsonl 与 buildChatExport().jsonl 逐字节一致；staged 可升格为最终 meta', async (t) => {
  const home = await setupHome(t)
  await writeSessionFile(home.sessionsRoot, 'chat-1', [
    `${headerLine('chat-1', 'chat')}\n`,
    `${userLine('parity user', {}, 1)}\n`,
    `${userLine('synthetic', { source: { kind: 'runtime-context' } }, 2)}\n`,
    `${assistantLine('parity ack', 3)}\n`,
    `${titleLine('Parity title', 4)}\n`,
    `${requestHeaderLine('provider', 'model', 5)}\n`,
  ])
  const now = new Date('2026-12-10T00:00:00.000Z')
  const result = await runPeerExportStaging({ homeDir: home.homeDir, now })
  assert.deepEqual(result, { scanned: 1, staged: 1, skipped: 0, written: 1 })

  const local = await listLocalSessions({ sessionsRoot: home.sessionsRoot })
  const info = local.find((item) => item.sessionId === 'chat-1')
  assert.ok(info, '夹具会话应被现有读器看到')
  const events = await readSessionEvents(info.file)
  const built = buildChatExport(info, events, { deviceId: 'pc-a', now })
  const stagedBytes = await readFile(path.join(home.exportRoot, 'chat-1', 'session.jsonl'))
  assert.deepEqual(stagedBytes, Buffer.from(built.jsonl, 'utf8'), '暂存投影必须逐字节等于现有导出器产物')

  const staged = JSON.parse(await readFile(path.join(home.exportRoot, 'chat-1', 'staged.json'), 'utf8'))
  assert.equal(staged.title, built.meta.title)
  assert.equal(staged.createdAt, built.meta.createdAt)
  assert.equal(staged.updatedAt, built.meta.updatedAt)
  assert.equal(staged.messageCount, built.meta.messageCount)
  assert.equal(staged.sha256, built.meta.sha256)
  assert.equal(staged.workspaceName, built.meta.workspaceName)
  assert.equal(staged.redactions, built.meta.redactions)
  assert.equal(staged.model, built.meta.model)
  assert.equal('deviceId' in staged, false)
  assert.equal('lease' in staged, false)

  // 模拟 App 抬升为最终信封：staged + owner 字段 ⇒ Stage-1/新信封解析可消费
  const finalMeta = {
    schemaVersion: 1,
    sessionId: 'chat-1',
    ownerDeviceId: 'tab-1',
    ownerHost: TABLET_OWNER_HOST,
    ...staged,
  }
  const record = parseTabletPeerRecord(JSON.stringify(finalMeta), stagedBytes, 'tab-1', 'chat-1')
  assert.equal(record.ok, true, JSON.stringify(record))
  assert.equal(record.session.owner, 'tablet')
  assert.equal(record.session.ownerDeviceId, 'tab-1')
  assert.equal(record.session.preset, 'chat')
  assert.equal(record.session.title, built.meta.title)
  assert.equal(record.session.messageCount, built.meta.messageCount)
  assert.deepEqual(record.session.messages, [
    { role: 'user', text: 'parity user' },
    { role: 'assistant', text: 'parity ack' },
  ])
})

/* -------------------------------------------------------------------------- */
/* 4. 幂等与损坏修复                                                             */
/* -------------------------------------------------------------------------- */

test('PE-4: 幂等（now 变化也不改字节/written=0）、清理 tmp、部分/损坏记录原子重写', async (t) => {
  const home = await setupHome(t)
  await writeFixtureSessions(home.sessionsRoot)
  const day1 = new Date('2026-12-10T00:00:00.000Z')
  const day2 = new Date('2026-12-11T00:00:00.000Z')
  const day3 = new Date('2026-12-12T00:00:00.000Z')

  const first = await runPeerExportStaging({ homeDir: home.homeDir, now: day1 })
  assert.deepEqual(first, { scanned: 13, staged: 4, skipped: 9, written: 4 })
  const ids = ['chat-1', 'chat-empty-1', 'chat-to-dots', 'dots-1']
  const snapshot = new Map()
  for (const id of ids) {
    for (const name of ['session.jsonl', 'staged.json']) {
      snapshot.set(`${id}/${name}`, await readFile(path.join(home.exportRoot, id, name)))
    }
  }

  // 放入上一轮崩溃可能留下的 tmp；第二次运行必须清掉，且不重写任何字节
  await writeFile(path.join(home.exportRoot, 'chat-1', 'session.jsonl.tmp'), 'leftover')
  await writeFile(path.join(home.exportRoot, 'chat-1', 'staged.json.tmp'), 'leftover')
  const second = await runPeerExportStaging({ homeDir: home.homeDir, now: day2 })
  assert.deepEqual(second, { scanned: 13, staged: 4, skipped: 9, written: 0 })
  for (const id of ids) {
    for (const name of ['session.jsonl', 'staged.json']) {
      const bytes = await readFile(path.join(home.exportRoot, id, name))
      assert.deepEqual(bytes, snapshot.get(`${id}/${name}`), `${id}/${name} 第二次运行不得改变字节`)
    }
  }
  assert.deepEqual(
    (await readdir(path.join(home.exportRoot, 'chat-1'))).sort(),
    ['session.jsonl', 'staged.json'],
    'tmp 残留必须被清理',
  )

  // 破坏三种部分/损坏状态：不完整 staged、session 被篡改（hash 不符）、缺 staged.json
  await writeFile(path.join(home.exportRoot, 'chat-1', 'staged.json'), '{"schemaVersion":1}\n', 'utf8')
  await writeFile(path.join(home.exportRoot, 'dots-1', 'session.jsonl'), 'tampered\n', 'utf8')
  await writeFile(path.join(home.exportRoot, 'chat-empty-1', 'session.jsonl'), 'tampered\n', 'utf8')
  await rm(path.join(home.exportRoot, 'chat-empty-1', 'staged.json'), { force: true })
  const third = await runPeerExportStaging({ homeDir: home.homeDir, now: day3 })
  assert.deepEqual(third, { scanned: 13, staged: 4, skipped: 9, written: 3 })
  for (const id of ids) {
    assert.deepEqual((await readdir(path.join(home.exportRoot, id))).sort(), ['session.jsonl', 'staged.json'])
    const bytes = await readFile(path.join(home.exportRoot, id, 'session.jsonl'))
    const text = await readFile(path.join(home.exportRoot, id, 'staged.json'), 'utf8')
    const parsed = parseStagedSession(text, bytes, id)
    assert.equal(parsed.ok, true, `${id} 修复后应可解析: ${JSON.stringify(parsed)}`)
  }
  // 未被破坏的 chat-to-dots 仍保留首次字节（updatedAt 不因新的 now 变化）
  for (const name of ['session.jsonl', 'staged.json']) {
    assert.deepEqual(
      await readFile(path.join(home.exportRoot, 'chat-to-dots', name)),
      snapshot.get(`chat-to-dots/${name}`),
      `未变化的 chat-to-dots/${name} 字节必须保持`,
    )
  }
})

/* -------------------------------------------------------------------------- */
/* 5. 无导出 / 缺省路径 / 写失败不抛                                             */
/* -------------------------------------------------------------------------- */

test('PE-5: 没有可发布会话时不创建/不写 peer-export（standard 一个都不落盘）', async (t) => {
  const home = await setupHome(t)
  await writeSessionFile(home.sessionsRoot, 'std-only', [
    `${headerLine('std-only', 'standard')}\n`,
    `${userLine('x', {}, 1)}\n`,
  ])
  const result = await runPeerExportStaging({ homeDir: home.homeDir, now: new Date('2026-12-10T00:00:00.000Z') })
  assert.deepEqual(result, { scanned: 1, staged: 0, skipped: 1, written: 0 })
  assert.equal(existsSync(home.exportRoot), false, '无可暂存记录时不得创建 staging 根')
})

test('PE-6: sessions 根不存在 ⇒ 全 0 且不创建 staging 根', async (t) => {
  const home = await setupHome(t)
  const result = await runPeerExportStaging({ homeDir: home.homeDir, now: new Date('2026-12-10T00:00:00.000Z') })
  assert.deepEqual(result, { scanned: 0, staged: 0, skipped: 0, written: 0 })
  assert.equal(existsSync(home.exportRoot), false)
})

test('PE-7: 默认路径来自 DSH_HOME（sessions 与 peer-export 同根）', async (t) => {
  const root = await fixtureDir(t, 'peer-export-env-')
  const dshHomeDir = path.join(root, 'dsh-home')
  const sessionsRoot = path.join(dshHomeDir, 'sessions')
  await writeSessionFile(sessionsRoot, 'env-chat', [
    `${headerLine('env-chat', 'chat')}\n`,
    `${userLine('env hello', {}, 1)}\n`,
  ])
  const now = new Date('2026-12-10T00:00:00.000Z')
  const previous = process.env.DSH_HOME
  let result
  try {
    process.env.DSH_HOME = dshHomeDir
    result = await runPeerExportStaging({ now })
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
  assert.deepEqual(result, { scanned: 1, staged: 1, skipped: 0, written: 1 })
  const stagedText = await readFile(path.join(dshHomeDir, 'peer-export', 'env-chat', 'staged.json'), 'utf8')
  const sessionBytes = await readFile(path.join(dshHomeDir, 'peer-export', 'env-chat', 'session.jsonl'))
  const parsed = parseStagedSession(stagedText, sessionBytes, 'env-chat')
  assert.equal(parsed.ok, true)
  assert.equal(existsSync(path.join(root, '.dsh', 'peer-export')), false, '不得落到 <home>/.dsh 下的另一根')
})

test('PE-8: staging 根不可写时按会话计入 skipped，函数本身不抛', async (t) => {
  const home = await setupHome(t)
  await writeSessionFile(home.sessionsRoot, 'chat-1', [
    `${headerLine('chat-1', 'chat')}\n`,
    `${userLine('hi', {}, 1)}\n`,
  ])
  await mkdir(home.dshRoot, { recursive: true })
  await writeFile(home.exportRoot, 'not a directory', 'utf8')
  let result
  await assert.doesNotReject(async () => {
    result = await runPeerExportStaging({ homeDir: home.homeDir, now: new Date('2026-12-10T00:00:00.000Z') })
  })
  assert.deepEqual(result, { scanned: 1, staged: 0, skipped: 1, written: 0 }, '写失败的会话计入 skipped')
})

/* -------------------------------------------------------------------------- */
/* 6. apply 接线门（源码断言，不启动宿主）                                        */
/* -------------------------------------------------------------------------- */

test('PE-9: apply 只在 isEmbeddedHost(process.env) 为真时 fire-and-forget 调 runPeerExportStaging', () => {
  const source = readFileSync(path.join(PACKAGE_DIR, 'src', 'index.ts'), 'utf8')
  assert.match(
    source,
    /import \{ isEmbeddedHost, runPeerExportStaging \} from '\.\/chats\/peerExport\.js'/,
    'index.ts 必须从 peerExport 导入两个名字',
  )
  assert.match(
    source,
    /if \(isEmbeddedHost\(process\.env\)\) \{\s*void runPeerExportStaging\(\)\.catch\(\(\) => undefined\)\s*\}/,
    'staging 触发必须包在 isEmbeddedHost(process.env) 门内，且 fire-and-forget 吞错',
  )
  assert.equal((source.match(/runPeerExportStaging\(/g) ?? []).length, 1, 'apply 中只有一个 staging 触发点')
})

/* -------------------------------------------------------------------------- */
/* 7. 无注入时钟的稳定 updatedAt（P2-1：发布后清理暂存再导出不产生 meta-only 变更）   */
/* -------------------------------------------------------------------------- */

test('PE-10: 未注入 now 时 updatedAt = 源会话 mtime；清理 staging 后重导出字节一致；内容变化才改写', async (t) => {
  const home = await setupHome(t)
  const firstMtime = new Date('2026-01-02T03:04:05.000Z')
  const source = await writeSessionFile(home.sessionsRoot, 'stable-chat', [
    `${headerLine('stable-chat', 'chat')}\n`,
    `${userLine('first user', {}, 1)}\n`,
    `${assistantLine('first ack', 2)}\n`,
  ])
  await utimes(source.file, firstMtime, firstMtime)
  const firstMtimeIso = new Date((await stat(source.file)).mtime).toISOString()
  assert.equal(firstMtimeIso, firstMtime.toISOString(), 'utimes 必须精确设置源会话文件 mtime')

  // 生产路径：不注入 now。
  const first = await runPeerExportStaging({ homeDir: home.homeDir })
  assert.deepEqual(first, { scanned: 1, staged: 1, skipped: 0, written: 1 })
  const stagedDir = path.join(home.exportRoot, 'stable-chat')
  const stagedSessionFile = path.join(stagedDir, 'session.jsonl')
  const stagedMetaFile = path.join(stagedDir, 'staged.json')
  const sessionBytes1 = await readFile(stagedSessionFile)
  const stagedText1 = await readFile(stagedMetaFile, 'utf8')
  const staged1 = JSON.parse(stagedText1)
  assert.equal(staged1.updatedAt, firstMtimeIso, '未注入 now 时 updatedAt 必须取源会话文件 mtime')
  assert.equal(staged1.messageCount, 2)

  // 暂存仍在且内容未变：不重写，written=0，字节不变。
  const second = await runPeerExportStaging({ homeDir: home.homeDir })
  assert.deepEqual(second, { scanned: 1, staged: 1, skipped: 0, written: 0 })
  assert.deepEqual(await readFile(stagedSessionFile), sessionBytes1, '未变化时 session.jsonl 字节保持')
  assert.equal(await readFile(stagedMetaFile, 'utf8'), stagedText1, '未变化时 staged.json 字节保持')

  // 模拟 App 发布成功后清理 staging 会话目录。
  await rm(stagedDir, { recursive: true, force: true })
  assert.equal(existsSync(stagedDir), false)

  // 清理后再次触发（无 now）：内容未变 ⇒ 必须重建出逐字节相同的两个文件，updatedAt 不漂移。
  const third = await runPeerExportStaging({ homeDir: home.homeDir })
  assert.deepEqual(third, { scanned: 1, staged: 1, skipped: 0, written: 1 })
  assert.deepEqual(
    await readFile(stagedSessionFile),
    sessionBytes1,
    '清理后重导出 session.jsonl 必须逐字节一致',
  )
  assert.equal(
    await readFile(stagedMetaFile, 'utf8'),
    stagedText1,
    '清理后重导出 staged.json 必须逐字节一致（含 updatedAt）',
  )

  // 追加一轮（user+assistant）并显式推进 mtime：sha / updatedAt / messageCount 都要变化。
  const secondMtime = new Date('2026-01-03T03:04:05.000Z')
  await writeSessionFile(home.sessionsRoot, 'stable-chat', [
    `${headerLine('stable-chat', 'chat')}\n`,
    `${userLine('first user', {}, 1)}\n`,
    `${assistantLine('first ack', 2)}\n`,
    `${userLine('second user', {}, 3)}\n`,
    `${assistantLine('second ack', 4)}\n`,
  ])
  await utimes(source.file, secondMtime, secondMtime)
  const secondMtimeIso = new Date((await stat(source.file)).mtime).toISOString()
  assert.equal(secondMtimeIso, secondMtime.toISOString(), 'utimes 必须精确推进源会话文件 mtime')

  const fourth = await runPeerExportStaging({ homeDir: home.homeDir })
  assert.deepEqual(fourth, { scanned: 1, staged: 1, skipped: 0, written: 1 })
  const sessionBytes4 = await readFile(stagedSessionFile)
  const staged4 = JSON.parse(await readFile(stagedMetaFile, 'utf8'))
  assert.equal(staged4.updatedAt, secondMtimeIso, '内容变化后 updatedAt 取新的源会话 mtime')
  assert.notEqual(staged4.updatedAt, staged1.updatedAt)
  assert.notEqual(staged4.sha256, staged1.sha256)
  assert.equal(staged4.sha256, sha256Hex(sessionBytes4))
  assert.equal(staged4.messageCount, 4)
  assert.notDeepEqual(sessionBytes4, sessionBytes1)
})

/* -------------------------------------------------------------------------- */
/* 8. App/bridge 可发布 id 口径（P3-2：不可排空的暂存绝不生成）                     */
/* -------------------------------------------------------------------------- */

test('PE-11: 临时标记/`..` 会话 id 不暂存，普通 id 仍正常暂存', async (t) => {
  const home = await setupHome(t)
  const rejected = ['sess.tmp', 'a..b', 'x.bak-1', 'z.tmp-2', 'y.bak']
  for (const id of rejected) {
    await writeSessionFile(home.sessionsRoot, id, [
      `${headerLine(id, 'chat')}\n`,
      `${userLine('reject me', {}, 1)}\n`,
    ])
  }
  await writeSessionFile(home.sessionsRoot, 'normal-1', [
    `${headerLine('normal-1', 'chat')}\n`,
    `${userLine('stage me', {}, 1)}\n`,
  ])

  const result = await runPeerExportStaging({ homeDir: home.homeDir, now: new Date('2026-12-10T00:00:00.000Z') })
  assert.deepEqual(result, { scanned: 6, staged: 1, skipped: 5, written: 1 })
  assert.deepEqual((await readdir(home.exportRoot)).sort(), ['normal-1'], '只允许可发布 id 进入暂存区')
  for (const id of rejected) {
    assert.equal(existsSync(path.join(home.exportRoot, id)), false, `${id} 不得创建暂存目录`)
  }
})
