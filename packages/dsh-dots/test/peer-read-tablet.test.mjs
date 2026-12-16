/**
 * b68 Stage-2 读侧：PC 模式从 `chat-sessions/<ownerDeviceId>/<sessionId>/` 只读读取
 * 平板会话，以及两种宿主模式（嵌入 / PC）的根解析与列表语义。
 *
 * 全部夹具在 `.tmp/b68/fixture/` 下；PC 模式一律把 `DSH_DOTS_REPO_ROOT` 指向夹具工作根
 * （仓库在 `<workRoot>/git-repo`）并把 `DSH_HOME` 隔离到夹具目录，绝不读真实 `~/.dsh`。
 * 被测对象是编译产物 `dist/chats/peerRead.js` 与 `dist/rpc.js`（前置：`node scripts/build.mjs`）。
 *
 * 钉住的合同：
 *  - 嵌入模式（env 存在）列表只走 `chats/`，不扫描 `chat-sessions/`；env 非法不回落；
 *  - PC 模式（env 缺失/空）列表 = `chats/` 折叠行（原顺序）+ tablet 行（owner 升序、sessionId 升序）；
 *  - 同名冲突：跨 chats/ 或跨设备命名空间的每个重复 id 的**所有**行都标 `collision: true`，
 *    行全部保留，绝不合并；
 *  - tablet 行形状 `{id,title,preset,owner:'tablet',ownerDeviceId,messageCount,updatedAt}`，
 *    preset 为有效 preset，title/messageCount/updatedAt 取 meta；
 *  - `readPeerSession(id)` 仍只读 `chats/`（Stage-1 语义含隐藏）；带 `ownerDeviceId` 才读
 *    `chat-sessions/<owner>/<id>/`，无索引/隐藏语义；非法 owner → E_VALIDATION；
 *  - 缺失目录/文件/非普通文件/符号链接 → E_NOT_FOUND（列表跳过）；坏 meta/hash/转录/
 *    所有权不符/标准会话 → E_PEER_BAD_RECORD（列表跳过）；错误不含正文/标题/路径；
 *  - 符号链接在 `chat-sessions` 目录、owner 目录、会话目录、两个文件位置一律拒绝；
 *  - RPC `peerList` 仅嵌入模式触发一次导出/暂存（幂等、失败不冒泡、不进列表错误）；
 *    `peerRead` 把 `payload.ownerDeviceId` 透传给 `readPeerSession`。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'

import { createRpcService } from '../dist/rpc.js'
import { listPeerSessions, readPeerSession } from '../dist/chats/peerRead.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const FIXTURE_ROOT = path.join(REPO_ROOT, '.tmp', 'b68', 'fixture')

const ENV_KEY = 'DSH_OHOS_APP_REPO_DIR'
const PC_ROOT_KEY = 'DSH_DOTS_REPO_ROOT'
const PC_ALIAS_KEY = 'DSH_DOTS_APP_FILES_DIR'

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

/** 设置并还原一组环境变量；undefined = 删除。 */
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

const pcEnvReady = new WeakMap()

/** 每个测试只登记一次 PC 模式环境还原；随后 setupPcRepo 直接改 env 指向各自夹具。 */
function ensurePcEnv(t) {
  if (pcEnvReady.has(t)) return
  pcEnvReady.set(t, true)
  useEnv(t, {
    [ENV_KEY]: undefined,
    [PC_ROOT_KEY]: undefined,
    [PC_ALIAS_KEY]: undefined,
    DSH_HOME: undefined,
  })
}

/** PC 模式夹具：`DSH_DOTS_REPO_ROOT=<workRoot>`，仓库目录为 `<workRoot>/git-repo`。 */
async function setupPcRepo(t, prefix = 'peer-tablet-pc-') {
  ensurePcEnv(t)
  const workRoot = await tempDir(t, `${prefix}work-`)
  const repo = path.join(workRoot, 'git-repo')
  await mkdir(repo, { recursive: true })
  process.env[PC_ROOT_KEY] = workRoot
  delete process.env[PC_ALIAS_KEY]
  delete process.env[ENV_KEY]
  process.env.DSH_HOME = path.join(workRoot, '.dsh-isolated')
  return { workRoot, repo }
}

/* -------------------------------------------------------------------------- */
/* 造数据                                                                      */
/* -------------------------------------------------------------------------- */

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const headerOf = (id, preset = 'chat') => ({
  type: 'session',
  version: 4,
  id,
  agentPreset: preset,
  createdAt: 1700000000000,
  cwd: 'C:\\Users\\x\\proj',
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

const selectEvent = (preset, seq = 9) => ({
  type: 'agent-preset/selected',
  seq,
  time: 3000 + seq,
  data: { agentPreset: preset },
})

function sessionTextOf(id, preset = 'chat', events = []) {
  const lines = [headerOf(id, preset), ...events]
  return `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
}

function chatsMetaOf(id, sessionText, extra = {}) {
  return {
    schemaVersion: 1,
    sessionId: id,
    title: `title-${id}`,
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

function tabletMetaOf(ownerDeviceId, id, sessionText, options = {}) {
  const { agentPreset = 'chat', ...extra } = options
  return {
    schemaVersion: 1,
    sessionId: id,
    ownerDeviceId,
    ownerHost: 'tablet-embedded',
    agentPreset,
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

async function ensureChats(repo) {
  await mkdir(path.join(repo, 'chats'), { recursive: true })
}

async function appendIndex(repo, lines) {
  await ensureChats(repo)
  const text = (Array.isArray(lines) ? lines : [lines])
    .map((line) => (typeof line === 'string' ? (line.endsWith('\n') ? line : `${line}\n`) : `${JSON.stringify(line)}\n`))
    .join('')
  await appendFile(path.join(repo, 'chats', 'index.jsonl'), text, 'utf8')
}

function indexRowOf(id, meta) {
  const record = meta !== null && typeof meta === 'object' ? meta : {}
  return {
    id,
    title: typeof record.title === 'string' ? record.title : `title-${id}`,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '2026-12-02T00:00:00.000Z',
    messageCount: typeof record.messageCount === 'number' ? record.messageCount : 0,
    sha256: typeof record.sha256 === 'string' ? record.sha256 : 'f'.repeat(64),
  }
}

async function writeChatsRecord(repo, id, sessionText, options = {}) {
  const dir = path.join(repo, 'chats', id)
  await mkdir(dir, { recursive: true })
  const meta = options.meta !== undefined
    ? options.meta
    : chatsMetaOf(id, sessionText, options.metaExtra ?? {})
  await writeFile(path.join(dir, 'meta.json'), typeof meta === 'string' ? meta : `${JSON.stringify(meta)}\n`, 'utf8')
  await writeFile(path.join(dir, 'session.jsonl'), options.sessionText ?? sessionText, 'utf8')
  if (options.indexRow !== false) {
    await appendIndex(repo, options.indexRow !== undefined ? options.indexRow : indexRowOf(id, meta))
  }
  return { dir, meta }
}

async function writeTabletRecord(repo, ownerDeviceId, id, sessionText, options = {}) {
  const dir = path.join(repo, 'chat-sessions', ownerDeviceId, id)
  await mkdir(dir, { recursive: true })
  const meta = options.meta !== undefined
    ? options.meta
    : tabletMetaOf(ownerDeviceId, id, sessionText, options.metaExtra ?? {})
  if (!options.skipMeta) {
    await writeFile(path.join(dir, 'meta.json'), typeof meta === 'string' ? meta : `${JSON.stringify(meta)}\n`, 'utf8')
  }
  if (!options.skipSession) {
    await writeFile(path.join(dir, 'session.jsonl'), options.sessionText ?? sessionText, 'utf8')
  }
  return { dir, meta }
}

/** 目录符号链接（Windows 用 junction，无需管理员权限；POSIX 用 dir）。 */
async function linkDir(target, link) {
  await mkdir(path.dirname(link), { recursive: true })
  await symlink(path.resolve(target), link, process.platform === 'win32' ? 'junction' : 'dir')
}

function rowKeyOf(row) {
  return row.owner === 'pc' ? `pc:${row.id}` : `tablet:${row.ownerDeviceId}/${row.id}`
}

/* -------------------------------------------------------------------------- */
/* 1. 列表：PC 模式 chats + chat-sessions；嵌入模式忽略 chat-sessions             */
/* -------------------------------------------------------------------------- */

test('PRT-1: PC 模式列 chats/ + chat-sessions/*/*：顺序、形状、有效 preset、updatedAt；chat-sessions 缺失不报错', async (t) => {
  const { repo } = await setupPcRepo(t)
  const body = [userEvent('hi'), assistantEvent('ok')]

  await writeChatsRecord(repo, 'pc-1', sessionTextOf('pc-1', 'chat', body), {
    metaExtra: { title: '电脑标题', messageCount: 7 },
  })

  // tab-a 下故意反序写入 sess-b / sess-a；sess-b 显示 preset = 有效 preset（header=chat 后选 dots）。
  const sessB = sessionTextOf('sess-b', 'chat', [
    userEvent('平板用户'),
    selectEvent('dots', 3),
    assistantEvent('平板回答', 4),
  ])
  await writeTabletRecord(repo, 'tab-a', 'sess-b', sessB, {
    metaExtra: { title: '平板B', messageCount: 5, updatedAt: '2026-12-03T00:00:00.000Z' },
  })
  await writeTabletRecord(repo, 'tab-a', 'sess-a', sessionTextOf('sess-a', 'dots', [userEvent('x')]), {
    metaExtra: { agentPreset: 'dots' },
  })
  await writeTabletRecord(repo, 'tab-b', 'sess-0', sessionTextOf('sess-0', 'chat', [userEvent('y')]))
  // 坏记录（meta 非 JSON）必须静默跳过。
  await writeTabletRecord(repo, 'tab-a', 'bad-1', sessionTextOf('bad-1', 'chat', [userEvent('z')]), {
    meta: 'not json',
  })

  const listed = await listPeerSessions()
  assert.deepEqual(listed.sessions.map(rowKeyOf), [
    'pc:pc-1',
    'tablet:tab-a/sess-a',
    'tablet:tab-a/sess-b',
    'tablet:tab-b/sess-0',
  ])

  const pcRow = listed.sessions[0]
  assert.deepEqual(Object.keys(pcRow).sort(), [
    'id', 'messageCount', 'owner', 'preset', 'title', 'updatedAt',
  ])
  assert.equal(pcRow.owner, 'pc')
  assert.equal(pcRow.preset, 'chat')
  assert.equal(pcRow.title, '电脑标题')
  assert.equal(pcRow.messageCount, 7)
  assert.equal('collision' in pcRow, false, '无冲突时不写 collision 字段')

  const sessBRow = listed.sessions[2]
  assert.deepEqual(Object.keys(sessBRow).sort(), [
    'id', 'messageCount', 'owner', 'ownerDeviceId', 'preset', 'title', 'updatedAt',
  ])
  assert.equal(sessBRow.owner, 'tablet')
  assert.equal(sessBRow.ownerDeviceId, 'tab-a')
  assert.equal(sessBRow.preset, 'dots', '展示 preset 必须是有效 preset')
  assert.equal(sessBRow.title, '平板B')
  assert.equal(sessBRow.messageCount, 5)
  assert.equal(sessBRow.updatedAt, '2026-12-03T00:00:00.000Z')
  assert.equal('collision' in sessBRow, false, '无冲突时不写 collision 字段')

  // 响应里不得出现仓库绝对路径。
  assert.equal(JSON.stringify(listed).includes(repo), false)

  // chat-sessions 目录缺失：只有 chats 行，不报错。
  const second = await setupPcRepo(t, 'peer-tablet-pc-nodir-')
  await writeChatsRecord(second.repo, 'only-pc', sessionTextOf('only-pc', 'chat', body))
  const onlyPc = await listPeerSessions()
  assert.deepEqual(onlyPc.sessions.map((row) => row.id), ['only-pc'])
})

test('PRT-2: 嵌入模式（env 存在）只列 chats/、忽略 chat-sessions；env 非法不回落 PC 工作副本', async (t) => {
  const { workRoot, repo } = await setupPcRepo(t)
  const body = [userEvent('hi'), assistantEvent('ok')]
  await writeChatsRecord(repo, 'pc-1', sessionTextOf('pc-1', 'chat', body))
  await writeTabletRecord(repo, 'tab-a', 'tab-1', sessionTextOf('tab-1', 'chat', body))

  process.env[ENV_KEY] = repo
  process.env[PC_ROOT_KEY] = workRoot
  delete process.env[PC_ALIAS_KEY]
  process.env.DSH_HOME = path.join(workRoot, '.dsh-isolated')
  const embedded = await listPeerSessions()
  assert.deepEqual(embedded.sessions.map((row) => row.id), ['pc-1'], '嵌入模式不得扫描 chat-sessions')
  assert.ok(embedded.sessions.every((row) => row.owner === 'pc'))

  // env 存在但非法 → E_NO_PEER_REPO，绝不回落到可用的 PC 工作副本。
  process.env[ENV_KEY] = 'relative/path'
  await assert.rejects(
    () => listPeerSessions(),
    (error) => {
      assert.equal(error.code, 'E_NO_PEER_REPO')
      assert.equal(JSON.stringify(error).includes(repo), false)
      assert.equal(JSON.stringify(error).includes('pc-1'), false)
      return true
    },
  )
})

/* -------------------------------------------------------------------------- */
/* 2. 同名冲突                                                                  */
/* -------------------------------------------------------------------------- */

test('PRT-3: 同名冲突：跨 chats/ 与跨设备命名空间的每个重复 id 的每行都标 collision:true，行保留不合并', async (t) => {
  const { repo } = await setupPcRepo(t)
  const body = [userEvent('hi'), assistantEvent('ok')]

  await writeChatsRecord(repo, 'dup', sessionTextOf('dup', 'chat', body))
  await writeChatsRecord(repo, 'pc-only', sessionTextOf('pc-only', 'chat', body))
  await writeTabletRecord(repo, 'tab-a', 'dup', sessionTextOf('dup', 'chat', [userEvent('a')]))
  await writeTabletRecord(repo, 'tab-b', 'dup', sessionTextOf('dup', 'chat', [userEvent('b')]))
  // 只在两个设备命名空间之间冲突的 id。
  await writeTabletRecord(repo, 'tab-a', 'shared', sessionTextOf('shared', 'chat', [userEvent('s1')]))
  await writeTabletRecord(repo, 'tab-b', 'shared', sessionTextOf('shared', 'chat', [userEvent('s2')]))

  const listed = await listPeerSessions()
  assert.deepEqual(listed.sessions.map(rowKeyOf), [
    'pc:dup',
    'pc:pc-only',
    'tablet:tab-a/dup',
    'tablet:tab-a/shared',
    'tablet:tab-b/dup',
    'tablet:tab-b/shared',
  ])
  assert.equal(listed.sessions.length, 6, '冲突行必须全部保留，绝不合并/去重')
  for (const row of listed.sessions) {
    if (row.id === 'dup' || row.id === 'shared') {
      assert.equal(row.collision, true, `${rowKeyOf(row)} 必须标 collision:true`)
    } else {
      assert.equal('collision' in row, false, `${rowKeyOf(row)} 无冲突不得带 collision`)
    }
  }
  assert.equal(listed.sessions.filter((row) => row.id === 'dup').length, 3)
  assert.equal(listed.sessions.filter((row) => row.id === 'shared').length, 2)
})

/* -------------------------------------------------------------------------- */
/* 3. peerRead：chats 与 tablet 两条读路径                                        */
/* -------------------------------------------------------------------------- */

test('PRT-4: peerRead 不带 ownerDeviceId 只读 chats/（形状/隐藏语义不变）；带 ownerDeviceId 读 tablet 且无隐藏语义', async (t) => {
  const { repo } = await setupPcRepo(t)
  const chatsText = sessionTextOf('s1', 'chat', [userEvent('电脑端问题'), assistantEvent('电脑端回答')])
  await writeChatsRecord(repo, 's1', chatsText, { metaExtra: { title: '电脑标题', messageCount: 2 } })

  // 被隐藏的 chats 记录；同名 tablet 记录必须仍可按 owner 读到。
  await writeChatsRecord(repo, 'hidden-1', sessionTextOf('hidden-1', 'chat', [userEvent('隐藏电脑')]), {
    metaExtra: { title: '隐藏电脑标题' },
    indexRow: { id: 'hidden-1', title: '隐藏电脑标题', updatedAt: '2026-12-02T00:00:00.000Z', messageCount: 1, sha256: 'f'.repeat(64) },
  })
  await appendIndex(repo, { op: 'archive', id: 'hidden-1', deletedAt: 1000 })

  await writeTabletRecord(repo, 'tab-a', 's1', sessionTextOf('s1', 'chat', [
    userEvent('平板端问题'),
    assistantEvent('平板端回答'),
    selectEvent('dots', 5),
  ]), {
    metaExtra: { title: '平板标题', messageCount: 4, updatedAt: '2026-12-04T00:00:00.000Z' },
  })
  await writeTabletRecord(repo, 'tab-a', 'hidden-1', sessionTextOf('hidden-1', 'chat', [userEvent('平板隐藏同名')]))
  await writeTabletRecord(repo, 'tab-a', 'tablet-only', sessionTextOf('tablet-only', 'dots', [userEvent('仅平板')]))

  // 不带 ownerDeviceId → 只读 chats/（Stage-1 形状，无 ownerDeviceId）。
  const pcRead = await readPeerSession('s1')
  assert.deepEqual(Object.keys(pcRead.session).sort(), [
    'id', 'messageCount', 'messages', 'owner', 'preset', 'title', 'updatedAt',
  ])
  assert.equal(pcRead.session.owner, 'pc')
  assert.equal(pcRead.session.title, '电脑标题')
  assert.deepEqual(pcRead.session.messages, [
    { role: 'user', text: '电脑端问题' },
    { role: 'assistant', text: '电脑端回答' },
  ])
  assert.equal('ownerDeviceId' in pcRead.session, false)

  // 带 ownerDeviceId → 读 tablet 信封（带 ownerDeviceId，展示 preset 为有效值）。
  const tabletRead = await readPeerSession('s1', 'tab-a')
  assert.deepEqual(Object.keys(tabletRead.session).sort(), [
    'id', 'messageCount', 'messages', 'owner', 'ownerDeviceId', 'preset', 'title', 'updatedAt',
  ])
  assert.equal(tabletRead.session.owner, 'tablet')
  assert.equal(tabletRead.session.ownerDeviceId, 'tab-a')
  assert.equal(tabletRead.session.preset, 'dots')
  assert.equal(tabletRead.session.title, '平板标题')
  assert.equal(tabletRead.session.messageCount, 4)
  assert.equal(tabletRead.session.updatedAt, '2026-12-04T00:00:00.000Z')
  assert.deepEqual(tabletRead.session.messages, [
    { role: 'user', text: '平板端问题' },
    { role: 'assistant', text: '平板端回答' },
  ])

  // 隐藏只约束 chats/：不带 owner 读隐藏 id → E_NOT_FOUND；带 owner 读 chat-sessions → 成功。
  await assert.rejects(() => readPeerSession('hidden-1'), (error) => error.code === 'E_NOT_FOUND')
  const tabletHidden = await readPeerSession('hidden-1', 'tab-a')
  assert.equal(tabletHidden.session.owner, 'tablet')
  assert.deepEqual(tabletHidden.session.messages, [{ role: 'user', text: '平板隐藏同名' }])

  // 仅 tablet 存在的 id：不带 owner 找不到；仅 chats 存在的 id：带 owner 找不到。
  await assert.rejects(() => readPeerSession('tablet-only'), (error) => error.code === 'E_NOT_FOUND')
  await assert.rejects(() => readPeerSession('s1', 'tab-b'), (error) => error.code === 'E_NOT_FOUND')
  await assert.rejects(() => readPeerSession('hidden-1'), (error) => error.code === 'E_NOT_FOUND')
})

test('PRT-5: tablet 记录校验：非法 owner → E_VALIDATION；缺文件/目录 → E_NOT_FOUND；坏 meta/hash/转录/所有权/标准 → E_PEER_BAD_RECORD；列表跳过', async (t) => {
  const { repo } = await setupPcRepo(t)
  const body = [userEvent('hi'), assistantEvent('ok')]

  // 一条合法记录作为对照。
  await writeTabletRecord(repo, 'tab-a', 'ok-1', sessionTextOf('ok-1', 'chat', body))

  // 坏 meta：非 JSON / 额外键 / 缺键 / sessionId 与目录不符 / ownerDeviceId 与路径不符。
  await writeTabletRecord(repo, 'tab-a', 'bad-json', sessionTextOf('bad-json', 'chat', body), { meta: '{not json' })
  const extraText = sessionTextOf('extra-key', 'chat', body)
  await writeTabletRecord(repo, 'tab-a', 'extra-key', extraText, {
    meta: { ...tabletMetaOf('tab-a', 'extra-key', extraText), lease: null },
  })
  const missingText = sessionTextOf('missing-key', 'chat', body)
  const missingMeta = tabletMetaOf('tab-a', 'missing-key', missingText)
  delete missingMeta.updatedAt
  await writeTabletRecord(repo, 'tab-a', 'missing-key', missingText, { meta: missingMeta })
  const idMismatchText = sessionTextOf('id-mismatch', 'chat', body)
  await writeTabletRecord(repo, 'tab-a', 'id-mismatch', idMismatchText, {
    meta: { ...tabletMetaOf('tab-a', 'id-mismatch', idMismatchText), sessionId: 'other' },
  })
  const ownerText = sessionTextOf('owner-mismatch', 'chat', body)
  await writeTabletRecord(repo, 'tab-a', 'owner-mismatch', ownerText, {
    meta: tabletMetaOf('tab-b', 'owner-mismatch', ownerText),
  })
  // 坏 hash。
  const badShaText = sessionTextOf('bad-sha', 'chat', body)
  await writeTabletRecord(repo, 'tab-a', 'bad-sha', badShaText, {
    meta: { ...tabletMetaOf('tab-a', 'bad-sha', badShaText), sha256: '0'.repeat(64) },
  })
  // 坏 transcript：坏行 / 缺 header / header=standard / 有效 standard / meta.agentPreset 与 header 不一致。
  await writeTabletRecord(repo, 'tab-a', 'bad-transcript', `${JSON.stringify(headerOf('bad-transcript'))}\nnot-json\n`)
  await writeTabletRecord(repo, 'tab-a', 'no-header', `${body.map((event) => JSON.stringify(event)).join('\n')}\n`)
  await writeTabletRecord(repo, 'tab-a', 'standard-1', sessionTextOf('standard-1', 'standard', body), {
    metaExtra: { agentPreset: 'standard' },
  })
  const effectiveStandard = sessionTextOf('eff-standard', 'chat', [userEvent('x'), selectEvent('standard')])
  await writeTabletRecord(repo, 'tab-a', 'eff-standard', effectiveStandard)
  const presetMismatch = sessionTextOf('preset-mismatch', 'chat', body)
  await writeTabletRecord(repo, 'tab-a', 'preset-mismatch', presetMismatch, {
    metaExtra: { agentPreset: 'dots' },
  })
  // 缺 meta / 缺 session 文件。
  await writeTabletRecord(repo, 'tab-a', 'no-meta', sessionTextOf('no-meta', 'chat', body), { skipMeta: true })
  await writeTabletRecord(repo, 'tab-a', 'no-session', sessionTextOf('no-session', 'chat', body), { skipSession: true })
  // 带敏感内容的坏记录：错误里不得回显。
  await writeTabletRecord(repo, 'tab-a', 'leak-1', `${JSON.stringify(headerOf('leak-1'))}\nnot-json TOP-SECRET-BODY\n`, {
    metaExtra: { title: 'TOP-SECRET-TITLE' },
  })

  const listed = await listPeerSessions()
  assert.deepEqual(listed.sessions.map(rowKeyOf), ['tablet:tab-a/ok-1'], '所有坏记录 / 标准会话都被列表跳过')

  for (const badId of [
    'bad-json', 'extra-key', 'missing-key', 'id-mismatch', 'owner-mismatch', 'bad-sha',
    'bad-transcript', 'no-header', 'standard-1', 'eff-standard', 'preset-mismatch', 'leak-1',
  ]) {
    const wire = await readPeerSession(badId, 'tab-a').then(
      () => assert.fail(`${badId} 应失败`),
      (error) => error,
    )
    assert.equal(wire.code, 'E_PEER_BAD_RECORD', `${badId} 应为记录错误，实际 ${wire.code}`)
    const serialized = JSON.stringify(wire)
    for (const banned of ['TOP-SECRET-TITLE', 'TOP-SECRET-BODY', repo]) {
      assert.equal(serialized.includes(banned), false, `${badId} 错误不得泄露 ${banned}`)
    }
  }

  for (const missingId of ['no-meta', 'no-session']) {
    await assert.rejects(() => readPeerSession(missingId, 'tab-a'), (error) => error.code === 'E_NOT_FOUND')
  }
  await assert.rejects(() => readPeerSession('no-such-session', 'tab-a'), (error) => error.code === 'E_NOT_FOUND')
  await assert.rejects(() => readPeerSession('ok-1', 'no-such-owner'), (error) => error.code === 'E_NOT_FOUND')

  // 非法 ownerDeviceId（任意类型）→ E_VALIDATION；不得被当成 chats 读。
  for (const badOwner of [
    '', 'Tab-1', 'tab_1', 'tab 1', 'tab/1', 'tab\\1', '-tab', 'a'.repeat(33), null, 42, true, {}, [],
  ]) {
    await assert.rejects(
      () => readPeerSession('ok-1', badOwner),
      (error) => error.code === 'E_VALIDATION',
      `owner=${JSON.stringify(badOwner)} 应为校验错误`,
    )
  }
  // 非法 id（带 owner）→ E_VALIDATION。
  for (const badId of ['../escape', 'a/b', 'a\\b', '..', '.', '', 'a b', 'x\0y', 'x'.repeat(201)]) {
    await assert.rejects(
      () => readPeerSession(badId, 'tab-a'),
      (error) => error.code === 'E_VALIDATION',
      `id=${JSON.stringify(badId)} 应为校验错误`,
    )
  }
})

/* -------------------------------------------------------------------------- */
/* 4. 符号链接拒绝                                                              */
/* -------------------------------------------------------------------------- */

test('PRT-6: chat-sessions 目录/owner 目录/会话目录/meta.json/session.jsonl 为符号链接时一律拒绝', async (t) => {
  const body = [userEvent('hi'), assistantEvent('ok')]

  async function makeValidRecord(repo, owner, id, sessionsRoot) {
    const targetDir = path.join(sessionsRoot, owner, id)
    await mkdir(targetDir, { recursive: true })
    const text = sessionTextOf(id, 'chat', body)
    await writeFile(path.join(targetDir, 'meta.json'), `${JSON.stringify(tabletMetaOf(owner, id, text))}\n`, 'utf8')
    await writeFile(path.join(targetDir, 'session.jsonl'), text, 'utf8')
    return { targetDir, text }
  }

  // (a) chat-sessions 本身是指向外部真实目录的符号链接 → 不扫描任何 tablet 行；读取 E_NOT_FOUND。
  {
    const { repo } = await setupPcRepo(t, 'peer-tablet-symlink-a-')
    const outside = await tempDir(t, 'peer-tablet-outside-a-')
    await makeValidRecord(repo, 'tab-a', 's1', outside)
    await linkDir(path.join(outside, 'chat-sessions'), path.join(repo, 'chat-sessions'))
    assert.equal((await listPeerSessions()).sessions.length, 0, '符号链接的 chat-sessions 必须忽略')
    await assert.rejects(() => readPeerSession('s1', 'tab-a'), (error) => error.code === 'E_NOT_FOUND')
  }

  // (b) owner 目录是指向外部真实目录的符号链接。
  {
    const { repo } = await setupPcRepo(t, 'peer-tablet-symlink-b-')
    const outside = await tempDir(t, 'peer-tablet-outside-b-')
    await makeValidRecord(repo, 'tab-a', 's1', outside)
    await mkdir(path.join(repo, 'chat-sessions'), { recursive: true })
    await linkDir(path.join(outside, 'tab-a'), path.join(repo, 'chat-sessions', 'tab-a'))
    assert.equal((await listPeerSessions()).sessions.length, 0, '符号链接的 owner 目录必须忽略')
    await assert.rejects(() => readPeerSession('s1', 'tab-a'), (error) => error.code === 'E_NOT_FOUND')
  }

  // (c) 会话目录是指向外部真实目录的符号链接。
  {
    const { repo } = await setupPcRepo(t, 'peer-tablet-symlink-c-')
    const outside = await tempDir(t, 'peer-tablet-outside-c-')
    await makeValidRecord(repo, 'tab-a', 's1', outside)
    await mkdir(path.join(repo, 'chat-sessions', 'tab-a'), { recursive: true })
    await linkDir(path.join(outside, 'tab-a', 's1'), path.join(repo, 'chat-sessions', 'tab-a', 's1'))
    assert.equal((await listPeerSessions()).sessions.length, 0, '符号链接的会话目录必须忽略')
    await assert.rejects(() => readPeerSession('s1', 'tab-a'), (error) => error.code === 'E_NOT_FOUND')
  }

  // (d) 文件位置（meta.json / session.jsonl）是符号链接（指向目录也可以证明 lstat 拒绝跟随）。
  for (const fileName of ['meta.json', 'session.jsonl']) {
    const { repo } = await setupPcRepo(t, `peer-tablet-symlink-d-${fileName.replace('.', '-')}-`)
    const decoy = await tempDir(t, 'peer-tablet-decoy-')
    const dir = path.join(repo, 'chat-sessions', 'tab-a', 's1')
    await mkdir(dir, { recursive: true })
    const text = sessionTextOf('s1', 'chat', body)
    await writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(tabletMetaOf('tab-a', 's1', text))}\n`, 'utf8')
    await writeFile(path.join(dir, 'session.jsonl'), text, 'utf8')
    await rm(path.join(dir, fileName), { force: true })
    await linkDir(decoy, path.join(dir, fileName))
    assert.equal((await listPeerSessions()).sessions.length, 0, `${fileName} 为符号链接时列表必须跳过`)
    await assert.rejects(() => readPeerSession('s1', 'tab-a'), (error) => error.code === 'E_NOT_FOUND')
  }
})

/* -------------------------------------------------------------------------- */
/* 5. RPC：staging 触发门 + ownerDeviceId 透传                                     */
/* -------------------------------------------------------------------------- */

function frame(text) {
  return zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
}

test('PRT-7: RPC peerList 只在嵌入模式触发导出/暂存（幂等、失败不冒泡）；PC 模式不触发；peerRead 透传 ownerDeviceId', async (t) => {
  const root = await tempDir(t, 'peer-rpc-')
  const dshHome = path.join(root, 'dsh-home')
  const repo = path.join(root, 'work', 'git-repo')
  const pluginHome = path.join(root, 'plugin-home')
  await mkdir(repo, { recursive: true })
  await mkdir(pluginHome, { recursive: true })

  // 夹具本机会话（zstd 帧）→ 嵌入模式 peerList 应把它导出到 <DSH_HOME>/peer-export。
  const sessionId = 'rpc-session-1'
  const sessionDir = path.join(dshHome, 'sessions', '--work--', sessionId)
  await mkdir(sessionDir, { recursive: true })
  const raw = [
    JSON.stringify({
      type: 'session', version: 4, id: sessionId, agentPreset: 'chat',
      createdAt: 1700000000000, cwd: 'C:\\work\\proj',
    }),
    JSON.stringify({
      type: 'user/message', seq: 1, time: 1700000001000,
      data: { role: 'user', content: [{ type: 'text', text: 'rpc hello' }] },
    }),
    JSON.stringify({
      type: 'assistant/message', seq: 2, time: 1700000002000,
      data: { message: { role: 'assistant', content: [{ type: 'text', text: 'rpc ack' }] } },
    }),
  ].join('\n') + '\n'
  await writeFile(path.join(sessionDir, 'session.v4.jsonl.zstd'), frame(raw))

  const body = [userEvent('hi'), assistantEvent('ok')]
  const pcText = sessionTextOf('pc-1', 'chat', body)
  await writeChatsRecord(repo, 'pc-1', pcText)
  await writeTabletRecord(repo, 'tab-a', 'tab-1', sessionTextOf('tab-1', 'chat', body))

  useEnv(t, {
    DSH_HOME: dshHome,
    [ENV_KEY]: repo,
    [PC_ROOT_KEY]: path.join(root, 'work'),
    [PC_ALIAS_KEY]: undefined,
  })
  const service = createRpcService({ homeDir: pluginHome, allowLocalRepo: true })
  t.after(async () => {
    await service.dispose()
  })

  // 嵌入模式 peerList：触发一次 staging；列表仍只含 chats 行。
  const embeddedList = await service.handleRpc({ action: 'peerList' })
  assert.equal(embeddedList.ok, true, JSON.stringify(embeddedList))
  assert.deepEqual(embeddedList.data.sessions.map((row) => row.id), ['pc-1'])
  const exportDir = path.join(dshHome, 'peer-export', sessionId)
  const stagedFiles = (await readdir(exportDir)).sort()
  assert.deepEqual(stagedFiles, ['session.jsonl', 'staged.json'], '嵌入模式 peerList 必须触发暂存导出')
  const stagedBytes = await readFile(path.join(exportDir, 'session.jsonl'))
  const stagedText = await readFile(path.join(exportDir, 'staged.json'), 'utf8')

  // 再次 peerList：幂等（同一份暂存字节，不重复写）。
  const embeddedAgain = await service.handleRpc({ action: 'peerList' })
  assert.equal(embeddedAgain.ok, true, JSON.stringify(embeddedAgain))
  assert.deepEqual(await readFile(path.join(exportDir, 'session.jsonl')), stagedBytes)
  assert.equal(await readFile(path.join(exportDir, 'staged.json'), 'utf8'), stagedText)

  // 切到 PC 模式：peerList 不再触发 staging；列表含 chats + tablet 行；peerRead 透传 ownerDeviceId。
  await rm(path.join(dshHome, 'peer-export'), { recursive: true, force: true })
  delete process.env[ENV_KEY]
  const pcList = await service.handleRpc({ action: 'peerList' })
  assert.equal(pcList.ok, true, JSON.stringify(pcList))
  assert.deepEqual(pcList.data.sessions.map(rowKeyOf), ['pc:pc-1', 'tablet:tab-a/tab-1'])
  await assert.rejects(
    () => stat(path.join(dshHome, 'peer-export')),
    (error) => error.code === 'ENOENT',
    'PC 模式 peerList 不得触发导出/暂存',
  )

  const tabletRead = await service.handleRpc({ action: 'peerRead', id: 'tab-1', ownerDeviceId: 'tab-a' })
  assert.equal(tabletRead.ok, true, JSON.stringify(tabletRead))
  assert.equal(tabletRead.data.session.owner, 'tablet')
  assert.equal(tabletRead.data.session.ownerDeviceId, 'tab-a')
  assert.deepEqual(tabletRead.data.session.messages, [
    { role: 'user', text: 'hi' },
    { role: 'assistant', text: 'ok' },
  ])

  // 省略 ownerDeviceId → 仍只读 chats/；tab-1 只在 chat-sessions → E_NOT_FOUND。
  const chatsOnly = await service.handleRpc({ action: 'peerRead', id: 'tab-1' })
  assert.equal(chatsOnly.ok, false)
  assert.equal(chatsOnly.error.code, 'E_NOT_FOUND')
  // 非法 ownerDeviceId → E_VALIDATION。
  const badOwner = await service.handleRpc({ action: 'peerRead', id: 'tab-1', ownerDeviceId: '../bad' })
  assert.equal(badOwner.ok, false)
  assert.equal(badOwner.error.code, 'E_VALIDATION')
})
