/**
 * b68 Stage-2 平板 → PC 往返（读侧闭环）：
 *   合成 `session.v4.jsonl.zstd` + 夹具 `$DSH_HOME`
 *     → `runPeerExportStaging()`（只写 `<DSH_HOME>/peer-export/`，不碰仓库/git）
 *     → 测试侧按合同把暂存记录写成 `chat-sessions/<tabletDeviceId>/<sessionId>/{meta.json,session.jsonl}`
 *     → PC 模式 `listPeerSessions()` / `readPeerSession(id, tabletDeviceId)` 只读回读。
 *
 * 全部夹具（含 throwaway git 仓库）在仓库 `.tmp/b68/fixture/` 下；不碰真实 `~/.dsh` /
 * 真实仓库 / 网络；不写 app 文件。被测对象是编译产物 `dist/chats/*`（前置：`node scripts/build.mjs`）。
 *
 * 钉住的合同：
 *  - 只有冻结 header ∈ {chat,dots} 且有效 preset ∈ {chat,dots} 的会话进入暂存；standard /
 *    后续切 standard / malformed 一律跳过；
 *  - 暂存投影与现有 `buildChatExport()` 逐字节一致（不 fork allow-list）；
 *  - 导出/暂存不改仓库任何字节（chats/**、timeline/**、其它命名空间），新增文件只在 peer-export；
 *  - 最终 `meta.json` 严格键集合/键序 + owner 字段；PC 模式能列出 tablet 行并读取消息；
 *  - 同名冲突（chats/ 与 tablet 同 id）两行都标记 collision 且都保留；
 *  - 幂等：再次导出 `written=0` 且字节不变；重发同一记录不产生重复行；
 *  - 坏 meta / 不支持 schemaVersion / 坏 hash / 坏 transcript / 所有权不符：列表跳过、读取
 *    `E_PEER_BAD_RECORD`；标准会话不出现。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'

import { buildChatExport } from '../dist/chats/exportChats.js'
import { listLocalSessions, readSessionEvents } from '../dist/chats/readSessions.js'
import { runPeerExportStaging } from '../dist/chats/peerExport.js'
import { listPeerSessions, readPeerSession } from '../dist/chats/peerRead.js'
import { sha256Hex } from '../dist/chats/peerSessions.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const FIXTURE_ROOT = path.join(REPO_ROOT, '.tmp', 'b68', 'fixture')

const ENV_KEY = 'DSH_OHOS_APP_REPO_DIR'
const PC_ROOT_KEY = 'DSH_DOTS_REPO_ROOT'
const PC_ALIAS_KEY = 'DSH_DOTS_APP_FILES_DIR'

const DEVICE = 'tab-rt'
const OTHER = 'tab-other'

/* -------------------------------------------------------------------------- */
/* 夹具 / 环境                                                                  */
/* -------------------------------------------------------------------------- */

async function tempDir(t, prefix) {
  await mkdir(FIXTURE_ROOT, { recursive: true })
  const dir = await mkdtemp(path.join(FIXTURE_ROOT, prefix))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return dir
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

function git(root, cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
      GIT_TERMINAL_PROMPT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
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

/** throwaway 本地 git 仓库（`.tmp/b68/fixture/.../work/git-repo`）+ 合成 DSH_HOME。 */
async function setupRoundtrip(t, prefix = 'peer-roundtrip-') {
  const root = await tempDir(t, prefix)
  const dshHome = path.join(root, 'dsh-home')
  const sessionsRoot = path.join(dshHome, 'sessions')
  const workRoot = path.join(root, 'work')
  const repo = path.join(workRoot, 'git-repo')
  await mkdir(sessionsRoot, { recursive: true })
  await mkdir(repo, { recursive: true })
  await writeFile(path.join(root, 'gitconfig'), '', 'utf8')
  git(root, repo, ['init', '-b', 'main'])
  await mkdir(path.join(repo, 'timeline'), { recursive: true })
  await writeFile(path.join(repo, 'timeline', 'schema.json'), '{"schemaVersion":2}\n', 'utf8')
  git(root, repo, ['add', '-A'])
  git(root, repo, ['-c', 'user.name=b68rt', '-c', 'user.email=b68rt@localhost', 'commit', '-m', '[fixture] init'])
  useEnv(t, {
    DSH_HOME: dshHome,
    [ENV_KEY]: undefined,
    [PC_ROOT_KEY]: workRoot,
    [PC_ALIAS_KEY]: undefined,
  })
  return { root, dshHome, sessionsRoot, workRoot, repo }
}

/* -------------------------------------------------------------------------- */
/* 造数据                                                                      */
/* -------------------------------------------------------------------------- */

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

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

const userEvent = (text, extraData = {}, seq = 1) => ({
  type: 'user/message',
  seq,
  time: 1000 + seq,
  data: { role: 'user', content: [{ type: 'text', text }], ...extraData },
})

const assistantEvent = (text, seq = 2) => ({
  type: 'assistant/message',
  seq,
  time: 2000 + seq,
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

function sessionTextOf(id, preset = 'chat', events = []) {
  const lines = [{ type: 'session', version: 4, id, agentPreset: preset, createdAt: 1700000000000 }, ...events]
  return `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
}

function chatsMetaOf(id, sessionText, extra = {}) {
  return {
    schemaVersion: 1,
    sessionId: id,
    title: `pc-title-${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    messageCount: 2,
    sha256: sha256(sessionText),
    deviceId: 'pc-a',
    workspaceName: 'desktop',
    redactions: 0,
    lease: null,
    ...extra,
  }
}

function tabletMetaOf(ownerDeviceId, id, sessionText, extra = {}) {
  return {
    schemaVersion: 1,
    sessionId: id,
    ownerDeviceId,
    ownerHost: 'tablet-embedded',
    agentPreset: 'chat',
    title: `tablet-title-${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    messageCount: 2,
    sha256: sha256(sessionText),
    workspaceName: 'tablet-ws',
    redactions: 0,
    ...extra,
  }
}

async function writeSessionFile(sessionsRoot, sessionId, chunks, slug = '--work--') {
  const dir = path.join(sessionsRoot, slug, sessionId)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  const buffer = Buffer.concat(chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : frame(chunk))))
  await writeFile(file, buffer)
  return { file, dir }
}

async function writeChatsRecord(repo, id, sessionText) {
  const dir = path.join(repo, 'chats', id)
  await mkdir(dir, { recursive: true })
  const meta = chatsMetaOf(id, sessionText)
  await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta)}\n`, 'utf8')
  await writeFile(path.join(dir, 'session.jsonl'), sessionText, 'utf8')
  await mkdir(path.join(repo, 'chats'), { recursive: true })
  const row = {
    id,
    title: meta.title,
    updatedAt: meta.updatedAt,
    messageCount: meta.messageCount,
    sha256: meta.sha256,
  }
  await appendFile(path.join(repo, 'chats', 'index.jsonl'), `${JSON.stringify(row)}\n`, 'utf8')
}

async function writeTabletRecord(repo, ownerDeviceId, id, sessionText, metaOverride) {
  const dir = path.join(repo, 'chat-sessions', ownerDeviceId, id)
  await mkdir(dir, { recursive: true })
  const meta = metaOverride !== undefined ? metaOverride : tabletMetaOf(ownerDeviceId, id, sessionText)
  await writeFile(path.join(dir, 'meta.json'), typeof meta === 'string' ? meta : `${JSON.stringify(meta)}\n`, 'utf8')
  await writeFile(path.join(dir, 'session.jsonl'), sessionText, 'utf8')
  return dir
}

/**
 * 5 个合成会话：
 *  chat-rt              header chat（含标题/模型/合成来源/system）→ 暂存
 *  dots-rt              header dots → 暂存
 *  standard-rt          header standard → 跳过
 *  eff-standard-rt      header chat + 后选 standard → 跳过
 *  malformed-rt         header chat + 坏 JSON 行 → 跳过
 */
async function writeFixtureSessions(sessionsRoot) {
  await writeSessionFile(sessionsRoot, 'chat-rt', [
    `${headerLine('chat-rt', 'chat')}\n`,
    `${userLine('rt user', {}, 1)}\n`,
    `${userLine('rt synthetic', { source: { kind: 'runtime-context' } }, 2)}\n`,
    `${assistantLine('rt ack', 3)}\n`,
    `${titleLine('RT chat', 4)}\n`,
    `${requestHeaderLine('prov-rt', 'model-rt', 5)}\n`,
    `${JSON.stringify({ type: 'system/message', seq: 6, time: 1700000006000, data: { content: 'rt system prompt' } })}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'dots-rt', [
    `${headerLine('dots-rt', 'dots')}\n`,
    `${userLine('dots user', {}, 1)}\n`,
    `${assistantLine('dots ack', 2)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'standard-rt', [
    `${headerLine('standard-rt', 'standard')}\n`,
    `${userLine('standard user', {}, 1)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'eff-standard-rt', [
    `${headerLine('eff-standard-rt', 'chat')}\n`,
    `${userLine('eff user', {}, 1)}\n`,
    `${selectLine('standard', 2)}\n`,
  ])
  await writeSessionFile(sessionsRoot, 'malformed-rt', [
    `${headerLine('malformed-rt', 'chat')}\n`,
    'not-json\n',
  ])
}

/** 合同最终 meta：staged 字段 + owner 字段（键序即合同写出顺序）。 */
function finalMetaOf(staged, ownerDeviceId) {
  const meta = {
    schemaVersion: staged.schemaVersion,
    sessionId: staged.sessionId,
    ownerDeviceId,
    ownerHost: 'tablet-embedded',
    agentPreset: staged.agentPreset,
    title: staged.title,
    createdAt: staged.createdAt,
    updatedAt: staged.updatedAt,
    messageCount: staged.messageCount,
    sha256: staged.sha256,
    workspaceName: staged.workspaceName,
    redactions: staged.redactions,
  }
  if (Object.prototype.hasOwnProperty.call(staged, 'model')) meta.model = staged.model
  return meta
}

/** 测试侧 App 模拟：把暂存区记录排空成 `chat-sessions/<device>/<id>/`。 */
async function publishStagedToRepo(dshHome, repo, deviceId) {
  const exportRoot = path.join(dshHome, 'peer-export')
  const ids = (await readdir(exportRoot)).sort()
  for (const id of ids) {
    const stagedDir = path.join(exportRoot, id)
    const staged = JSON.parse(await readFile(path.join(stagedDir, 'staged.json'), 'utf8'))
    const sessionBytes = await readFile(path.join(stagedDir, 'session.jsonl'))
    const target = path.join(repo, 'chat-sessions', deviceId, id)
    await mkdir(target, { recursive: true })
    await writeFile(
      path.join(target, 'meta.json'),
      `${JSON.stringify(finalMetaOf(staged, deviceId))}\n`,
      'utf8',
    )
    await writeFile(path.join(target, 'session.jsonl'), sessionBytes)
  }
}

function rowKeyOf(row) {
  return row.owner === 'pc' ? `pc:${row.id}` : `tablet:${row.ownerDeviceId}/${row.id}`
}

/* -------------------------------------------------------------------------- */
/* 1. 往返主链路                                                                */
/* -------------------------------------------------------------------------- */

test('RT-1: 暂存导出 → 合同 meta 写入 chat-sessions → PC 模式列出/读取；标准/坏输入排除；投影逐字节同源；仓库其它命名空间不变', async (t) => {
  const layout = await setupRoundtrip(t)
  await writeFixtureSessions(layout.sessionsRoot)

  // 现有 PC chats/ 记录：一条独立，一条与 tablet dots-rt 同 id（制造跨来源冲突）。
  await writeChatsRecord(layout.repo, 'pc-only', sessionTextOf('pc-only', 'chat', [
    userEvent('pc only user'),
    assistantEvent('pc only ack', 2),
  ]))
  await writeChatsRecord(layout.repo, 'dots-rt', sessionTextOf('dots-rt', 'chat', [
    userEvent('pc dots same id'),
    assistantEvent('pc dots ack', 2),
  ]))
  git(layout.root, layout.repo, ['add', '-A'])
  git(layout.root, layout.repo, [
    '-c', 'user.name=b68rt', '-c', 'user.email=b68rt@localhost', 'commit', '-m', '[fixture] pc chats',
  ])

  const repoBefore = await treeHashes(layout.repo)
  const sessionsBefore = await treeHashes(layout.sessionsRoot)
  const dshFilesBefore = await listFilesRecursive(layout.dshHome)
  const now1 = new Date('2026-12-16T00:00:00.000Z')
  const first = await runPeerExportStaging({ now: now1 })
  assert.deepEqual(first, { scanned: 5, staged: 2, skipped: 3, written: 2 })

  // 导出/暂存不碰仓库与会话存储；新增文件只在 <DSH_HOME>/peer-export/。
  assert.deepEqual(await treeHashes(layout.repo), repoBefore, '导出/暂存不得改仓库任何字节')
  assert.deepEqual(await treeHashes(layout.sessionsRoot), sessionsBefore, '源会话存储不得被改动')
  const dshFilesAfter = await listFilesRecursive(layout.dshHome)
  const added = dshFilesAfter.filter((rel) => !dshFilesBefore.includes(rel))
  assert.ok(added.length > 0)
  for (const rel of added) {
    assert.ok(
      rel.startsWith(`${path.join('peer-export')}${path.sep}`),
      `暂存只能写 <DSH_HOME>/peer-export，却新增了 ${rel}`,
    )
  }
  assert.deepEqual((await readdir(path.join(layout.dshHome, 'peer-export'))).sort(), ['chat-rt', 'dots-rt'])

  // 投影同源：暂存 session.jsonl 与现有 buildChatExport().jsonl 逐字节一致。
  const local = await listLocalSessions({ sessionsRoot: layout.sessionsRoot })
  for (const id of ['chat-rt', 'dots-rt']) {
    const info = local.find((item) => item.sessionId === id)
    assert.ok(info, `夹具会话 ${id} 应被现有读器看到`)
    const events = await readSessionEvents(info.file)
    const built = buildChatExport(info, events, { deviceId: 'pc-parity', now: now1 })
    const stagedBytes = await readFile(path.join(layout.dshHome, 'peer-export', id, 'session.jsonl'))
    assert.deepEqual(
      stagedBytes,
      Buffer.from(built.jsonl, 'utf8'),
      `${id} 暂存投影必须与 buildChatExport 逐字节一致（不 fork allow-list）`,
    )
  }

  // 模拟 App 排水：按合同写 chat-sessions/<device>/<id>/{meta.json,session.jsonl}。
  await publishStagedToRepo(layout.dshHome, layout.repo, DEVICE)
  for (const id of ['chat-rt', 'dots-rt']) {
    assert.deepEqual(
      await readFile(path.join(layout.repo, 'chat-sessions', DEVICE, id, 'session.jsonl')),
      await readFile(path.join(layout.dshHome, 'peer-export', id, 'session.jsonl')),
      `${id} 入仓字节必须与暂存投影一致`,
    )
  }

  // PC 模式列表：chats 行在前（索引顺序），tablet 行按 owner/sessionId 排序；同名两行都标冲突。
  const listed = await listPeerSessions()
  assert.deepEqual(listed.sessions.map(rowKeyOf), [
    'pc:pc-only',
    'pc:dots-rt',
    'tablet:tab-rt/chat-rt',
    'tablet:tab-rt/dots-rt',
  ])
  for (const row of listed.sessions) {
    if (row.id === 'dots-rt') assert.equal(row.collision, true, `${rowKeyOf(row)} 必须标 collision:true`)
    else assert.equal('collision' in row, false, `${rowKeyOf(row)} 无冲突不得带 collision`)
  }
  assert.equal(listed.sessions.filter((row) => row.id === 'dots-rt').length, 2, '同名行保留不合并')
  const tabletRow = listed.sessions.find((row) => row.owner === 'tablet' && row.id === 'chat-rt')
  assert.equal(tabletRow.ownerDeviceId, DEVICE)
  assert.equal(tabletRow.preset, 'chat')

  // 读取 tablet 会话：消息 = 投影里的 user/assistant（合成来源与 system 不出现）。
  const read = await readPeerSession('chat-rt', DEVICE)
  assert.equal(read.session.owner, 'tablet')
  assert.equal(read.session.ownerDeviceId, DEVICE)
  assert.equal(read.session.preset, 'chat')
  assert.equal(read.session.title, 'RT chat')
  assert.deepEqual(read.session.messages, [
    { role: 'user', text: 'rt user' },
    { role: 'assistant', text: 'rt ack' },
  ])
  const dotsRead = await readPeerSession('dots-rt', DEVICE)
  assert.equal(dotsRead.session.preset, 'dots')
  assert.deepEqual(dotsRead.session.messages, [
    { role: 'user', text: 'dots user' },
    { role: 'assistant', text: 'dots ack' },
  ])
  // 不带 ownerDeviceId 仍然只读 chats/。
  const pcRead = await readPeerSession('dots-rt')
  assert.equal(pcRead.session.owner, 'pc')
  assert.equal(pcRead.session.title, 'pc-title-dots-rt')
  // standard / 有效 standard / malformed 从未进入仓库。
  for (const excluded of ['standard-rt', 'eff-standard-rt', 'malformed-rt']) {
    assert.equal(
      (await listPeerSessions()).sessions.some((row) => row.id === excluded),
      false,
      `${excluded} 不得出现在列表`,
    )
    await assert.rejects(
      () => readPeerSession(excluded, DEVICE),
      (error) => error.code === 'E_NOT_FOUND',
      `${excluded} 不应存在于 chat-sessions`,
    )
  }

  // 幂等：再次导出 written=0、暂存字节不变；重发同一记录不产生重复行。
  const stagedBefore = new Map()
  for (const id of ['chat-rt', 'dots-rt']) {
    for (const name of ['session.jsonl', 'staged.json']) {
      stagedBefore.set(`${id}/${name}`, await readFile(path.join(layout.dshHome, 'peer-export', id, name)))
    }
  }
  const second = await runPeerExportStaging({ now: new Date('2026-12-17T00:00:00.000Z') })
  assert.deepEqual(second, { scanned: 5, staged: 2, skipped: 3, written: 0 }, '第二次导出必须字节幂等')
  for (const [key, bytes] of stagedBefore) {
    assert.deepEqual(await readFile(path.join(layout.dshHome, 'peer-export', key)), bytes, `${key} 不得变化`)
  }
  const publishedBefore = await treeHashes(layout.repo)
  await publishStagedToRepo(layout.dshHome, layout.repo, DEVICE)
  assert.deepEqual(await treeHashes(layout.repo), publishedBefore, '重发同一记录不得改字节')
  assert.deepEqual((await listPeerSessions()).sessions.map(rowKeyOf), [
    'pc:pc-only',
    'pc:dots-rt',
    'tablet:tab-rt/chat-rt',
    'tablet:tab-rt/dots-rt',
  ], '重发不得产生重复行')
})

/* -------------------------------------------------------------------------- */
/* 2. 最终信封坏记录 / 所有权                                                   */
/* -------------------------------------------------------------------------- */

test('RT-2: 最终信封坏 meta / 不支持 schemaVersion / 坏 hash / 坏 transcript / 所有权不符：列表跳过、读取 E_PEER_BAD_RECORD', async (t) => {
  const layout = await setupRoundtrip(t)
  const goodText = sessionTextOf('good-1', 'chat', [
    userEvent('good user'),
    assistantEvent('good ack', 2),
  ])
  await writeTabletRecord(layout.repo, DEVICE, 'good-1', goodText)

  const body = [userEvent('hi'), assistantEvent('ok')]
  const badSchemaText = sessionTextOf('bad-schema', 'chat', body)
  await writeTabletRecord(layout.repo, DEVICE, 'bad-schema', badSchemaText, {
    ...tabletMetaOf(DEVICE, 'bad-schema', badSchemaText),
    schemaVersion: 2,
  })
  await writeTabletRecord(layout.repo, DEVICE, 'bad-meta', sessionTextOf('bad-meta', 'chat', body), '{not json')
  const badHashText = sessionTextOf('bad-hash', 'chat', body)
  await writeTabletRecord(layout.repo, DEVICE, 'bad-hash', badHashText, {
    ...tabletMetaOf(DEVICE, 'bad-hash', badHashText),
    sha256: '0'.repeat(64),
  })
  const badTranscript = `${JSON.stringify({ type: 'session', version: 4, id: 'bad-transcript', agentPreset: 'chat' })}\nnot-json\n`
  await writeTabletRecord(layout.repo, DEVICE, 'bad-transcript', badTranscript)
  const ownerText = sessionTextOf('owner-mismatch', 'chat', body)
  await writeTabletRecord(layout.repo, DEVICE, 'owner-mismatch', ownerText, tabletMetaOf(OTHER, 'owner-mismatch', ownerText))

  const listed = await listPeerSessions()
  assert.deepEqual(listed.sessions.map(rowKeyOf), ['tablet:tab-rt/good-1'], '坏记录与所有权不符记录必须被列表跳过')

  for (const badId of ['bad-schema', 'bad-meta', 'bad-hash', 'bad-transcript', 'owner-mismatch']) {
    const error = await readPeerSession(badId, DEVICE).then(
      () => assert.fail(`${badId} 应失败`),
      (failure) => failure,
    )
    assert.equal(error.code, 'E_PEER_BAD_RECORD', `${badId} 应为 E_PEER_BAD_RECORD，实际 ${error.code}`)
    const wire = JSON.stringify(error)
    assert.equal(wire.includes(layout.repo), false, `${badId} 错误不得回显仓库路径`)
    assert.equal(wire.includes('good user'), false, `${badId} 错误不得回显正文`)
  }

  const good = await readPeerSession('good-1', DEVICE)
  assert.equal(good.session.owner, 'tablet')
  assert.equal(good.session.ownerDeviceId, DEVICE)
  assert.deepEqual(good.session.messages, [
    { role: 'user', text: 'good user' },
    { role: 'assistant', text: 'good ack' },
  ])
})
