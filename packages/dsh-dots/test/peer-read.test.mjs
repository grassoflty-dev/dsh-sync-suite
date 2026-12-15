/**
 * b66 Stage-1 `peerList` / `peerRead`（PC → 平板只读）的 IO + RPC 测试。
 *
 * 全部使用临时目录里的假仓库；**绝不读真实的 `~/.dsh`**，不联网、不写任何仓库字节。
 * 被测对象是编译产物 `dist/chats/peerRead.js` 与 `dist/rpc.js`（前置：`node scripts/build.mjs`）。
 *
 * 钉住的合同：
 *  - 仓库根只来自 `process.env.DSH_OHOS_APP_REPO_DIR`；缺失/空/相对/不存在 → E_NO_PEER_REPO，
 *    插件自己已配置的仓库工作副本绝不能被当成 peer 读（无自回落）；
 *  - 列表只走 `chats/index.jsonl` 的折叠投影（顺序一致、隐藏排除、坏行跳过），索引缺失为空列表；
 *  - 只有仔细读过的聊天/点会话可见（冻结 header + 有效 preset 双重门）；standard 永不出现；
 *  - 坏 meta / 坏 session / hash 不符：列表跳过，直接读 → E_PEER_BAD_RECORD / E_PEER_BAD_RECORD；
 *  - id 穿越/非法 → E_VALIDATION；不存在 → E_NOT_FOUND；
 *  - 严格只读：调用前后仓库文件列表 + sha256 + mtime 一字不变；源码不含任何写 API 与
 *    `$DSH_HOME`/sessions/session-controller 引用；错误文案不泄露正文、标题或绝对路径。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createRpcService } from '../dist/rpc.js'
import { PEER_REPO_ENV, peerRepoRootOf } from '../dist/chats/peerRead.js'
import { repoHash } from '../dist/engine/paths.js'

const ENV_KEY = 'DSH_OHOS_APP_REPO_DIR'

/* -------------------------------------------------------------------------- */
/* 临时目录 / 服务 / 环境指针                                                    */
/* -------------------------------------------------------------------------- */

async function tempDir(t, prefix = 'dsh-peer-read-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  return dir
}

async function setupService(t) {
  const home = await tempDir(t, 'dsh-peer-home-')
  const service = createRpcService({ homeDir: home, allowLocalRepo: true })
  t.after(async () => {
    await service.dispose()
  })
  return { home, service }
}

function usePeerEnv(t, value) {
  const previous = process.env[ENV_KEY]
  if (value === undefined) delete process.env[ENV_KEY]
  else process.env[ENV_KEY] = value
  t.after(() => {
    if (previous === undefined) delete process.env[ENV_KEY]
    else process.env[ENV_KEY] = previous
  })
}

/* -------------------------------------------------------------------------- */
/* 夹具：现有 chats/ 记录                                                        */
/* -------------------------------------------------------------------------- */

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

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

function headerOf(id, preset = 'chat') {
  return {
    type: 'session',
    version: 4,
    id,
    agentPreset: preset,
    createdAt: 1700000000000,
    cwd: 'C:\\Users\\x\\proj',
  }
}

function sessionTextOf(id, preset = 'chat', events = []) {
  const lines = [headerOf(id, preset), ...events]
  return `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
}

function baseMeta(id, sessionText, extra = {}) {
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

async function ensureChats(root) {
  await mkdir(path.join(root, 'chats'), { recursive: true })
}

async function appendIndex(root, lines) {
  await ensureChats(root)
  const text = (Array.isArray(lines) ? lines : [lines])
    .map((line) => (typeof line === 'string' ? (line.endsWith('\n') ? line : `${line}\n`) : `${JSON.stringify(line)}\n`))
    .join('')
  await appendFile(path.join(root, 'chats', 'index.jsonl'), text, 'utf8')
}

function indexRowOf(id, meta, options = {}) {
  const metaRecord = meta !== null && typeof meta === 'object' ? meta : {}
  return {
    id,
    title: options.indexTitle ?? (typeof metaRecord.title === 'string' ? metaRecord.title : `title-${id}`),
    updatedAt: options.indexUpdatedAt ?? (typeof metaRecord.updatedAt === 'string' ? metaRecord.updatedAt : '2026-12-02T00:00:00.000Z'),
    messageCount: options.indexMessageCount ?? (typeof metaRecord.messageCount === 'number' ? metaRecord.messageCount : 0),
    sha256: options.indexSha256 ?? (typeof metaRecord.sha256 === 'string' ? metaRecord.sha256 : 'f'.repeat(64)),
  }
}

async function writeRecord(root, id, sessionText, options = {}) {
  const dir = path.join(root, 'chats', id)
  await mkdir(dir, { recursive: true })
  const meta = options.meta !== undefined ? options.meta : baseMeta(id, sessionText, options.metaExtra ?? {})
  if (!options.skipMeta) {
    await writeFile(path.join(dir, 'meta.json'), typeof meta === 'string' ? meta : `${JSON.stringify(meta)}\n`, 'utf8')
  }
  if (!options.skipSession) {
    await writeFile(path.join(dir, 'session.jsonl'), options.sessionText ?? sessionText, 'utf8')
  }
  if (options.indexRow !== false) {
    await appendIndex(root, options.indexRow !== undefined ? options.indexRow : indexRowOf(id, meta, options))
  }
  return { dir, meta }
}

/* -------------------------------------------------------------------------- */
/* 1. 环境指针 / 无自回落                                                        */
/* -------------------------------------------------------------------------- */

test('PR-1: 环境指针缺失/空/相对/目录不存在 → E_NO_PEER_REPO；插件自配仓库工作副本绝不当作 peer', async (t) => {
  assert.equal(PEER_REPO_ENV, ENV_KEY)
  const { home, service } = await setupService(t)

  // 给插件配置一个本地仓库，并把一条合法 chats 记录种进它自己的工作副本。
  const configuredRepo = await tempDir(t, 'dsh-peer-configured-')
  const settings = {
    repoUrl: configuredRepo,
    platform: 'custom',
    authMode: 'https',
    deviceId: 'pc-a',
    branch: 'main',
    scope: { config: true, providers: true, plugins: true, mcp: true },
  }
  const saved = await service.handleRpc({ action: 'saveSettings', settings })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const workDir = path.join(home, '.dsh', 'dots', 'work', repoHash(configuredRepo))
  await ensureChats(workDir)
  const selfText = sessionTextOf('self-1', 'chat', [userEvent('自己'), assistantEvent('自己的回答')])
  await writeRecord(workDir, 'self-1', selfText)

  // 另一个真正配置为 peer 的仓库。
  const peerRepo = await tempDir(t, 'dsh-peer-repo-')
  await ensureChats(peerRepo)
  await writeRecord(
    peerRepo,
    'peer-1',
    sessionTextOf('peer-1', 'chat', [userEvent('对端'), assistantEvent('对端的回答')]),
  )

  usePeerEnv(t, undefined)
  const noEnv = await service.handleRpc({ action: 'peerList' })
  assert.equal(noEnv.ok, false)
  assert.equal(noEnv.error.code, 'E_NO_PEER_REPO')
  const readNoEnv = await service.handleRpc({ action: 'peerRead', id: 'self-1' })
  assert.equal(readNoEnv.ok, false)
  assert.equal(readNoEnv.error.code, 'E_NO_PEER_REPO')
  assert.equal(JSON.stringify(noEnv).includes('self-1'), false, '不得自读插件工作副本')
  assert.equal(JSON.stringify(noEnv).includes(configuredRepo), false, '错误里不得回显仓库路径')

  for (const bad of ['', '   ', 'relative/path', path.join(peerRepo, 'does-not-exist')]) {
    process.env[ENV_KEY] = bad
    const res = await service.handleRpc({ action: 'peerList' })
    assert.equal(res.ok, false, `env=${JSON.stringify(bad)} 应为错误`)
    assert.equal(res.error.code, 'E_NO_PEER_REPO')
  }
  assert.equal(peerRepoRootOf({}), '')
  assert.equal(peerRepoRootOf({ [ENV_KEY]: 'relative' }), '')
  assert.equal(peerRepoRootOf({ [ENV_KEY]: `  ${peerRepo}  ` }), peerRepo)

  // 配了 env 后只看到 peer 仓库，永远看不到插件自己的 self-1。
  process.env[ENV_KEY] = peerRepo
  const list = await service.handleRpc({ action: 'peerList' })
  assert.equal(list.ok, true, JSON.stringify(list))
  assert.deepEqual(list.data.sessions.map((item) => item.id), ['peer-1'])
})

/* -------------------------------------------------------------------------- */
/* 2. 列表：preset 门 / 顺序 / updatedAt                                         */
/* -------------------------------------------------------------------------- */

test('PR-2: peerList 只列 chat/dots；顺序取折叠索引；standard 与后续切 standard 均排除；字段透传', async (t) => {
  const repo = await tempDir(t)
  await ensureChats(repo)
  const body = [userEvent('hi'), assistantEvent('ok')]

  await writeRecord(repo, 'chat-1', sessionTextOf('chat-1', 'chat', body), {
    metaExtra: { title: '聊天一', messageCount: 7 },
    indexUpdatedAt: '2026-12-05T00:00:00.000Z',
  })
  await writeRecord(repo, 'standard-1', sessionTextOf('standard-1', 'standard', body))
  await writeRecord(repo, 'dots-1', sessionTextOf('dots-1', 'dots', body))
  // header=chat，但后续事件切成 standard：平板读侧会隐藏，对端读侧也必须隐藏。
  const switched = sessionTextOf('switched-1', 'chat', [
    userEvent('hi'),
    { type: 'agent-preset/selected', seq: 2, time: 3000, data: { agentPreset: 'standard' } },
  ])
  await writeRecord(repo, 'switched-1', switched)

  usePeerEnv(t, repo)
  const { service } = await setupService(t)
  const res = await service.handleRpc({ action: 'peerList' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.data.sessions.map((item) => item.id), ['chat-1', 'dots-1'])

  const first = res.data.sessions[0]
  assert.equal(first.owner, 'pc')
  assert.equal(first.preset, 'chat')
  assert.equal(first.title, '聊天一')
  assert.equal(first.messageCount, 7, 'messageCount 由 meta 原样透传')
  assert.equal(first.updatedAt, '2026-12-05T00:00:00.000Z', 'updatedAt 取折叠索引的当前行')
  assert.equal(res.data.sessions[1].preset, 'dots')
  assert.deepEqual(Object.keys(first).sort(), ['id', 'messageCount', 'owner', 'preset', 'title', 'updatedAt'])
  // 响应不得包含任何仓库绝对路径。
  assert.equal(JSON.stringify(res).includes(repo), false)
})

/* -------------------------------------------------------------------------- */
/* 3. 索引缺失 / 坏行 / 隐藏                                                    */
/* -------------------------------------------------------------------------- */

test('PR-3: 索引缺失 → 空列表；坏行不崩；隐藏 id 不出列表且 peerRead → E_NOT_FOUND', async (t) => {
  // 索引缺失：即使磁盘上有记录也不列出（Stage-1 只认索引投影）。
  const noIndexRepo = await tempDir(t)
  await ensureChats(noIndexRepo)
  await writeRecord(
    noIndexRepo,
    'not-indexed',
    sessionTextOf('not-indexed', 'chat', [userEvent('hi'), assistantEvent('ok')]),
    { indexRow: false },
  )
  usePeerEnv(t, noIndexRepo)
  const { service } = await setupService(t)
  const noIndex = await service.handleRpc({ action: 'peerList' })
  assert.equal(noIndex.ok, true, JSON.stringify(noIndex))
  assert.deepEqual(noIndex.data.sessions, [])

  // 坏索引行 + 隐藏（archive 后迟到的普通行不得解除隐藏）+ 另一个 unarchive 重新可见。
  const repo = await tempDir(t)
  await ensureChats(repo)
  const body = [userEvent('hi'), assistantEvent('ok')]
  await writeRecord(repo, 'visible-1', sessionTextOf('visible-1', 'chat', body))
  await writeRecord(repo, 'hidden-1', sessionTextOf('hidden-1', 'chat', body), { indexRow: false })
  await writeRecord(repo, 'hidden-2', sessionTextOf('hidden-2', 'chat', body), { indexRow: false })
  await appendIndex(repo, [
    'this is not json',
    JSON.stringify({ id: '', title: '缺 id', updatedAt: '', messageCount: 0, sha256: '' }),
    { op: 'archive', id: 'hidden-1', deletedAt: 1000 },
    indexRowOf('hidden-1', baseMeta('hidden-1', sessionTextOf('hidden-1', 'chat', body))),
    { op: 'archive', id: 'hidden-2', deletedAt: 1000 },
    { op: 'unarchive', id: 'hidden-2', ts: 2000 },
    indexRowOf('hidden-2', baseMeta('hidden-2', sessionTextOf('hidden-2', 'chat', body))),
  ])

  process.env[ENV_KEY] = repo
  const list = await service.handleRpc({ action: 'peerList' })
  assert.equal(list.ok, true, JSON.stringify(list))
  assert.deepEqual(list.data.sessions.map((item) => item.id), ['visible-1', 'hidden-2'])

  const hiddenRead = await service.handleRpc({ action: 'peerRead', id: 'hidden-1' })
  assert.equal(hiddenRead.ok, false)
  assert.equal(hiddenRead.error.code, 'E_NOT_FOUND')
  assert.equal(JSON.stringify(hiddenRead).includes('hidden-1'), false, '错误/详情不回显 id')
})

/* -------------------------------------------------------------------------- */
/* 4. peerRead：转录白名单 / rpcId / messageCount 透传                            */
/* -------------------------------------------------------------------------- */

test('PR-4: peerRead 返回 user/assistant 文本行；合成来源、system/未知类型、tool 调用不入 messages；rpcId 透传', async (t) => {
  const repo = await tempDir(t)
  await ensureChats(repo)
  const id = 'read-1'
  const events = [
    userEvent('你好', {}, 1),
    userEvent('合成注入', { source: { kind: 'runtime-context' } }, 2),
    userEvent('数组来源', { source: [] }, 3),
    userEvent('带关联键', { source: { kind: 'user', rpcId: 'tp-7' } }, 4),
    userEvent('空白关联键', { source: { kind: 'user', rpcId: '  ' } }, 5),
    { type: 'user/message', seq: 6, time: 1006, data: { role: 'user', text: '旧 data.text' } },
    assistantEvent('回答', 7),
    { type: 'system/message', seq: 8, time: 2008, data: { content: '绝密系统提示词' } },
    { type: 'developer/message', seq: 9, time: 2009, data: { content: '旧式开发者消息' } },
    { type: 'tool/call', seq: 10, time: 2010, data: { name: 'bash' } },
    { type: 'session/title', seq: 11, time: 2011, data: { title: '标题' } },
    { type: 'usage', seq: 12, time: 2012, data: { total: 1 } },
  ]
  const sessionText = sessionTextOf(id, 'chat', events)
  await writeRecord(repo, id, sessionText, {
    metaExtra: { title: '读取标题', messageCount: 99 },
    indexUpdatedAt: '2026-12-09T00:00:00.000Z',
  })

  usePeerEnv(t, repo)
  const { service } = await setupService(t)
  const res = await service.handleRpc({ action: 'peerRead', id })
  assert.equal(res.ok, true, JSON.stringify(res))
  const session = res.data.session
  assert.equal(session.id, id)
  assert.equal(session.title, '读取标题')
  assert.equal(session.preset, 'chat')
  assert.equal(session.owner, 'pc')
  assert.equal(session.messageCount, 99, 'meta.messageCount 原样透传')
  assert.deepEqual(session.messages, [
    { role: 'user', text: '你好' },
    { role: 'user', text: '带关联键', rpcId: 'tp-7' },
    { role: 'user', text: '空白关联键' },
    { role: 'user', text: '旧 data.text' },
    { role: 'assistant', text: '回答' },
  ])
  assert.deepEqual(Object.keys(session).sort(), [
    'id',
    'messageCount',
    'messages',
    'owner',
    'preset',
    'title',
    'updatedAt',
  ])
  assert.equal(session.updatedAt, '2026-12-02T00:00:00.000Z')
  const wire = JSON.stringify(res)
  for (const banned of ['合成注入', '数组来源', '绝密系统提示词', '旧式开发者消息', 'bash']) {
    assert.equal(wire.includes(banned), false, `读响应不得出现 ${banned}`)
  }
  assert.equal(wire.includes(repo), false, '响应不得出现仓库绝对路径')
})

/* -------------------------------------------------------------------------- */
/* 5. 坏 meta / 坏 session / 穿越 id / 不存在                                     */
/* -------------------------------------------------------------------------- */

test('PR-5: 坏记录列表跳过、直接读 E_PEER_BAD_RECORD；非法 id E_VALIDATION；不存在 E_NOT_FOUND；错误不泄露内容', async (t) => {
  const repo = await tempDir(t)
  await ensureChats(repo)
  const body = [userEvent('hi'), assistantEvent('ok')]

  // 坏 meta
  await writeRecord(repo, 'bad-json-meta', sessionTextOf('bad-json-meta', 'chat', body), { meta: '{not json' })
  const validText = sessionTextOf('extra-key', 'chat', body)
  await writeRecord(repo, 'extra-key', validText, {
    meta: { ...baseMeta('extra-key', validText), cwd: 'C:\\Users\\x' },
  })
  const idMismatchText = sessionTextOf('id-mismatch', 'chat', body)
  await writeRecord(repo, 'id-mismatch', idMismatchText, {
    meta: { ...baseMeta('id-mismatch', idMismatchText), sessionId: 'other' },
  })
  // 坏 hash
  const badShaText = sessionTextOf('bad-sha', 'chat', body)
  await writeRecord(repo, 'bad-sha', badShaText, {
    meta: { ...baseMeta('bad-sha', badShaText), sha256: '0'.repeat(64) },
  })
  // 坏 session 行
  const badSession = `${JSON.stringify(headerOf('bad-session'))}\nnot-json\n`
  await writeRecord(repo, 'bad-session', badSession)
  // 缺 header
  const noHeader = `${body.map((event) => JSON.stringify(event)).join('\n')}\n`
  await writeRecord(repo, 'no-header', noHeader)
  // header=standard（永不出现）
  const standardText = sessionTextOf('standard-1', 'standard', body)
  await writeRecord(repo, 'standard-1', standardText)
  // 缺 meta 文件
  await writeRecord(repo, 'no-meta', sessionTextOf('no-meta', 'chat', body), { skipMeta: true })
  // 索引里放一个穿越 id（合法目录在别处也不能被读到）
  await appendIndex(repo, { id: '../escape', title: 'x', updatedAt: '', messageCount: 1, sha256: 'f'.repeat(64) })
  // 一个带敏感内容的坏记录：确保错误文案不回显
  const leakText = `${JSON.stringify(headerOf('leak-1'))}\nnot-json TOP-SECRET-BODY\n`
  await writeRecord(repo, 'leak-1', leakText, {
    metaExtra: { title: 'TOP-SECRET-TITLE' },
  })

  usePeerEnv(t, repo)
  const { service } = await setupService(t)

  const list = await service.handleRpc({ action: 'peerList' })
  assert.equal(list.ok, true, JSON.stringify(list))
  assert.deepEqual(list.data.sessions, [], '所有坏记录 / standard / 穿越 id 都不进列表')

  const unknownAction = await service.handleRpc({ action: 'peerListX' })
  assert.equal(unknownAction.ok, false)
  assert.equal(unknownAction.error.code, 'E_UNKNOWN_ACTION')

  for (const badId of ['bad-json-meta', 'extra-key', 'id-mismatch', 'bad-sha', 'bad-session', 'no-header', 'standard-1', 'leak-1']) {
    const res = await service.handleRpc({ action: 'peerRead', id: badId })
    assert.equal(res.ok, false, `${badId} 应失败`)
    assert.equal(res.error.code, 'E_PEER_BAD_RECORD', `${badId} 应为记录错误，实际 ${JSON.stringify(res.error)}`)
    const wire = JSON.stringify(res)
    for (const banned of ['TOP-SECRET-TITLE', 'TOP-SECRET-BODY', repo]) {
      assert.equal(wire.includes(banned), false, `${badId} 错误不得泄露 ${banned}`)
    }
  }

  const missingMeta = await service.handleRpc({ action: 'peerRead', id: 'no-meta' })
  assert.equal(missingMeta.ok, false)
  assert.equal(missingMeta.error.code, 'E_NOT_FOUND')

  for (const badId of ['../escape', 'a/b', 'a\\b', '..', '.', '', 'a b', 'x\0y', 'x'.repeat(201)]) {
    const res = await service.handleRpc({ action: 'peerRead', id: badId })
    assert.equal(res.ok, false, `${JSON.stringify(badId)} 应被拒绝`)
    assert.equal(res.error.code, 'E_VALIDATION', `${JSON.stringify(badId)} 应为校验错误，实际 ${JSON.stringify(res.error)}`)
  }
  for (const badId of [undefined, null, 42, {}]) {
    const res = await service.handleRpc({ action: 'peerRead', id: badId })
    assert.equal(res.ok, false)
    assert.equal(res.error.code, 'E_VALIDATION')
  }

  const missing = await service.handleRpc({ action: 'peerRead', id: 'no-such-session' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'E_NOT_FOUND')
})

/* -------------------------------------------------------------------------- */
/* 6. 严格只读：仓库树快照 + 源码守卫                                             */
/* -------------------------------------------------------------------------- */

async function snapshotTree(root) {
  const out = {}
  async function walk(dir, rel = '') {
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      const key = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(abs, key)
      } else if (entry.isFile()) {
        const [buffer, info] = await Promise.all([readFile(abs), stat(abs)])
        out[key] = {
          sha256: createHash('sha256').update(buffer).digest('hex'),
          mtimeMs: info.mtimeMs,
        }
      } else {
        out[key] = { type: 'other' }
      }
    }
  }
  await walk(root)
  return out
}

test('PR-6: peerList + peerRead 前后仓库文件列表 / sha256 / mtime 完全不变', async (t) => {
  const repo = await tempDir(t)
  await ensureChats(repo)
  const a = 'snap-a'
  const b = 'snap-b'
  await writeRecord(repo, a, sessionTextOf(a, 'chat', [userEvent('a'), assistantEvent('a-ok')]))
  await writeRecord(repo, b, sessionTextOf(b, 'dots', [userEvent('b')]))

  usePeerEnv(t, repo)
  const { service } = await setupService(t)
  const before = await snapshotTree(repo)
  const list = await service.handleRpc({ action: 'peerList' })
  assert.equal(list.ok, true, JSON.stringify(list))
  assert.deepEqual(list.data.sessions.map((item) => item.id), [a, b])
  for (const id of [a, b]) {
    const read = await service.handleRpc({ action: 'peerRead', id })
    assert.equal(read.ok, true, JSON.stringify(read))
  }
  const after = await snapshotTree(repo)
  assert.deepEqual(after, before, '只读调用不得新增/删除/改写任何仓库文件')
})

test('PR-7: 源码守卫：新模块无写 API / 无 DSH_HOME / 无 sessions 读 / 无 session-controller；复用导出器谓词', () => {
  const pkgDir = path.resolve(import.meta.dirname, '..')
  const pure = readFileSync(path.join(pkgDir, 'src', 'chats', 'peerSessions.ts'), 'utf8')
  const io = readFileSync(path.join(pkgDir, 'src', 'chats', 'peerRead.ts'), 'utf8')

  for (const [name, text] of [['peerSessions.ts', pure], ['peerRead.ts', io]]) {
    assert.equal(
      /\b(?:writeFile|appendFile|mkdir|rename|unlink|truncate|createWriteStream|copyFile|rmdir|chmod|utimes|symlink|link)\s*\(/.test(text),
      false,
      `${name} 不得调用任何写 API`,
    )
    assert.equal(/\brm\s*\(/.test(text), false, `${name} 不得调用 rm`)
    for (const banned of ['DSH_HOME', 'readSessions', 'readSessionEvents', 'listLocalSessions', 'sessionController', 'sessionPrompt', 'adopt']) {
      assert.equal(text.includes(banned), false, `${name} 不得出现 ${banned}`)
    }
  }
  // 纯模块不碰 fs；必须 import 导出器的既有谓词/表，而不是复制第二份。
  assert.equal(pure.includes('node:fs'), false, 'peerSessions 必须无 fs IO')
  assert.match(pure, /from '\.\/exportChats\.js'/, 'peerSessions 必须复用导出器谓词/表')
  assert.match(pure, /\bisPublishablePresetHeader\b/, '必须复用发布 preset 谓词')
  assert.match(pure, /\bpublishableEventOf\b/, '必须复用发布事件投影谓词')

  // IO 模块只从 env 读仓库根；import 面不含插件自身的 settings/paths/git/sync。
  const imports = [...io.matchAll(/^import[\s\S]*?from\s+'[^']+'\s*$/gm)].map((match) => match[0]).join('\n')
  for (const banned of ['engine/settings', 'engine/paths', 'engine/git', 'sync/', 'readSessions', 'settings']) {
    assert.equal(imports.includes(banned), false, `peerRead 不得 import ${banned}`)
  }
  assert.match(io, /process\.env/, 'peerRead 只经环境变量解析仓库根')
  assert.equal(io.includes('engine/errors.js'), true, 'peerRead 使用现有 typed 错误机制')
  assert.match(io, /E_NO_PEER_REPO/)
  assert.match(io, /E_PEER_BAD_RECORD/)
  assert.match(io, /E_NOT_FOUND/)
})
