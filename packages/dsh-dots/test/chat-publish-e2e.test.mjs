/**
 * w2-publish-proof：把 chat 自动发布链路从「选择 → 载荷 → 唯一提交/推送」真正跑通一次。
 *
 * 与 chat-export-auto.test.mjs 同款手法：把**当前 src** 在内存里转译到临时目录，
 * 相对 import 改指到 HEAD 的 dist（未改动依赖），所以不重建 dist、不碰冻结产物。
 * 被测的是 src 生产代码，不是 dist 里的旧字节。
 *
 * 夹具：真 zstd 帧 + 真 git（bare remote + work clone）；唯一被替换的端口是
 * runV2Cycle 的 git/fs/outbox（RecordingGitPort 逐方法委托真 git 并记录实参，
 * NodeTimelineFs / NodeOutboxPort 都是生产实现）。chatExport 端口**不是重写的**：
 * 它取自真实 V2SyncRuntime.createChatExportPhase()（bootstrap.ts:215），即
 * bootstrap.ts:259 交给 runV2Cycle 的那一个。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { constants, zstdCompressSync } from 'node:zlib'

const exec = promisify(execFile)
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(pkgDir, 'package.json'))
const ts = require('typescript')
const srcDir = path.join(pkgDir, 'src')
const distDir = path.join(pkgDir, 'dist')
const transpileRoot = mkdtempSync(path.join(tmpdir(), 'dsh-chat-publish-e2e-src-'))

const MODULES = [
  'chats/readSessions.ts', 'chats/exportChats.ts', 'chats/index.ts',
  'sync/cycle.ts', 'sync/bootstrap.ts',
]
const tempBySource = new Map()
for (const rel of MODULES) {
  tempBySource.set(path.join(srcDir, rel), path.join(transpileRoot, `${rel.replace(/[\\/]/g, '__')}.mjs`))
}
function materialize(rel) {
  const src = path.join(srcDir, rel)
  const dest = tempBySource.get(src)
  if (existsSync(dest)) return dest
  const output = ts.transpileModule(readFileSync(src, 'utf8'), {
    fileName: src,
    compilerOptions: {
      module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
    },
  }).outputText
  const rewritten = output.replace(/(\bfrom\s*|\bimport\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/g, (_all, prefix, spec) => {
    const abs = path.resolve(path.dirname(src), spec)
    const asSource = abs.replace(/\.js$/, '.ts')
    const target = tempBySource.has(asSource)
      ? pathToFileURL(tempBySource.get(asSource)).href
      : pathToFileURL(path.join(distDir, path.relative(srcDir, abs))).href
    return `${prefix}'${target}'`
  })
  writeFileSync(dest, rewritten, 'utf8')
  return dest
}
for (const rel of MODULES) materialize(rel)

const cache = new Map()
function load(rel) {
  if (!cache.has(rel)) cache.set(rel, import(pathToFileURL(tempBySource.get(path.join(srcDir, rel))).href))
  return cache.get(rel)
}
async function fromDist(rel) {
  return import(pathToFileURL(path.join(distDir, rel)).href)
}

/* ------------------------------------------------------------------ 夹具 */

const DAY = '2026-11-30'
const NOW = new Date('2026-11-30T00:00:00Z')
const CHAT_ID = 'chat-e2e-1'
const WORK_ID = 'work-e2e-1'
const DEVICE = 'pc-a'
const SLUG = '--C-Users-gw-proj--'
const EXPECTED_PATHS = [
  `chats/${CHAT_ID}/session.jsonl`,
  `chats/${CHAT_ID}/meta.json`,
  'chats/index.jsonl',
]

function frame(text) {
  return zstdCompressSync(Buffer.from(text, 'utf8'), {
    params: { [constants.ZSTD_c_checksumFlag]: 1 },
  })
}
function headerLine(id, preset) {
  const header = {
    type: 'session', version: 4, id, createdAt: 1700000000000,
    cwd: 'C:\\Users\\gw\\proj', title: `title-${id}`,
  }
  // 'absent' 形状：连键都不写，用来钉住「缺失 = work」。
  if (preset !== 'absent') header.agentPreset = preset
  return JSON.stringify(header)
}
function userLine(text) {
  return JSON.stringify({
    type: 'user/message', seq: 1, time: 1700000001000,
    data: { role: 'user', content: [{ type: 'text', text }] }, surfaceOp: 'append',
  })
}
function writeSession(home, id, preset, text) {
  const dir = path.join(home, '.dsh', 'sessions', SLUG, id)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, Buffer.concat([
    frame(`${headerLine(id, preset)}\n`),
    frame(`${userLine(text)}\n`),
  ]))
  return file
}

async function git(dir, args, allowFail = false) {
  try {
    const { stdout } = await exec('git', args, {
      cwd: dir, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    return stdout
  } catch (error) {
    if (allowFail) return ''
    throw error
  }
}

/**
 * 逐方法委托真 git 的记录端口：所有写（add / commit / push）都在夹具仓库里真发生，
 * 只是把实参记下来供断言。读方法用真 git 事实；aheadCommits 恒空（夹具 ahead===0）。
 */
class RecordingGitPort {
  constructor(dir) {
    this.dir = dir
    this.calls = []
  }
  async branchName() { return (await git(this.dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim() }
  async fetchMain() { this.calls.push(['fetch']); await git(this.dir, ['fetch', 'origin']) }
  async headSha() { return (await git(this.dir, ['rev-parse', 'HEAD'])).trim() }
  async originMainSha() {
    return (await git(this.dir, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], true)).trim()
  }
  async showRemote(rel) { return git(this.dir, ['show', `refs/remotes/origin/main:${rel}`], true) }
  async showHead(rel) { return git(this.dir, ['show', `HEAD:${rel}`], true) }
  async aheadBehind() {
    const out = (await git(this.dir, ['rev-list', '--left-right', '--count', 'HEAD...refs/remotes/origin/main'], true)).trim()
    const [ahead, behind] = out.split(/\s+/).map((part) => Number.parseInt(part, 10))
    return { ahead: Number.isFinite(ahead) ? ahead : 0, behind: Number.isFinite(behind) ? behind : 0 }
  }
  async aheadCommits() { return [] }
  async addPaths(paths) {
    this.calls.push(['add', paths.slice()])
    if (paths.length > 0) await git(this.dir, ['add', '--', ...paths])
  }
  async commit(message, body) {
    this.calls.push(['commit', message, body])
    const args = [
      '-c', 'user.name=dsh-e2e', '-c', 'user.email=e2e@example.invalid',
      'commit', '--quiet', '--no-gpg-sign', '-m', message,
    ]
    if (typeof body === 'string' && body !== '') args.push('-m', body)
    await git(this.dir, args)
  }
  async pushMain(args) {
    this.calls.push(['push', { ...args }])
    await git(this.dir, ['push', 'origin', 'main'])
  }
}

/** 搭 bare remote + work clone + 已提交的 schema 标记（让 needSchema=false，提交路径只有三条）。 */
async function makeRepo(root) {
  const bare = path.join(root, 'remote.git')
  await git(root, ['init', '--bare', '-b', 'main', bare])
  const sharedDir = path.join(root, 'shared')
  mkdirSync(sharedDir, { recursive: true })
  const work = path.join(sharedDir, 'git-repo')
  await git(sharedDir, ['clone', bare, work])
  mkdirSync(path.join(work, 'timeline'), { recursive: true })
  writeFileSync(path.join(work, 'timeline', 'schema.json'), '{"schemaVersion":2}\n', 'utf8')
  await git(work, ['add', '--', 'timeline/schema.json'])
  await git(work, [
    '-c', 'user.name=dsh-e2e', '-c', 'user.email=e2e@example.invalid',
    'commit', '--quiet', '--no-gpg-sign', '-m', 'seed schema',
  ])
  await git(work, ['push', '-u', 'origin', 'main'])
  return { bare, work, shared: path.join(root, 'shared') }
}

/* ------------------------------------------------------------- E2E 正向证明 */

test('E2E-01 生产链路：选择 → 写载荷 → runV2Cycle 唯一提交/推送 → 远端确有 chats 三件套', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-chat-publish-e2e-'))
  t.after(() => {
    try { rmSync(root, { recursive: true, force: true }) } catch { /* 清理失败不影响断言 */ }
  })
  const { bare, work, shared } = await makeRepo(root)
  const home = path.join(root, 'home')
  mkdirSync(home, { recursive: true })

  const { statePaths, defaultSettings, SettingsStore } = {
    ...(await fromDist('engine/paths.js')),
    ...(await fromDist('engine/settings.js')),
  }
  const paths = statePaths(home)
  mkdirSync(paths.root, { recursive: true })
  new SettingsStore(paths, { allowLocalRepo: true }).writeSettings({
    ...defaultSettings(), repoUrl: bare, deviceId: DEVICE, platform: 'custom', authMode: 'https',
  })

  writeSession(home, CHAT_ID, 'chat', 'publish me')
  writeSession(home, WORK_ID, 'standard', 'never publish me')

  // bootstrap 用 process.env 解析 repoDir；env override 让它指向夹具 work clone。
  const previousRoot = process.env.DSH_DOTS_REPO_ROOT
  process.env.DSH_DOTS_REPO_ROOT = shared
  t.after(() => {
    if (previousRoot === undefined) delete process.env.DSH_DOTS_REPO_ROOT
    else process.env.DSH_DOTS_REPO_ROOT = previousRoot
  })

  const bootstrap = await load('sync/bootstrap.ts')
  const cycle = await load('sync/cycle.ts')
  const runtime = new bootstrap.V2SyncRuntime({
    homeDir: home, allowLocalRepo: true, now: NOW, markSynced: () => {},
  })
  assert.equal(runtime.repoDir, work, 'env override 必须把 repoDir 指到夹具工作副本')

  // 这就是 bootstrap.ts:259 交给 runV2Cycle 的真实端口（private 在转译后是普通方法）。
  const chatExport = runtime.createChatExportPhase()
  assert.equal(typeof chatExport.run, 'function')

  const { NodeTimelineFs } = await fromDist('timeline/write.js')
  const { NodeOutboxPort } = await fromDist('sync/outbox.js')
  const gitPort = new RecordingGitPort(work)
  const result = await cycle.runV2Cycle({
    days: [], git: gitPort, fs: new NodeTimelineFs(work),
    outbox: new NodeOutboxPort({ stateRoot: paths.root, repoUrl: bare }),
    now: NOW, chatExport,
  })

  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.attempts, 1)
  assert.equal(result.chatExport.exported, 1)
  assert.equal(result.chatExport.wrote, true)

  // ---- 落盘 artefact（不是意图）：只有 chat preset 那一会话 ----
  const sessionFile = path.join(work, 'chats', CHAT_ID, 'session.jsonl')
  const metaFile = path.join(work, 'chats', CHAT_ID, 'meta.json')
  const indexFile = path.join(work, 'chats', 'index.jsonl')
  assert.equal(existsSync(sessionFile), true, 'chats/<id>/session.jsonl 必须存在')
  const sessionLines = readFileSync(sessionFile, 'utf8').split('\n').filter((line) => line !== '')
  const header = JSON.parse(sessionLines[0])
  assert.equal(typeof header, 'object')
  assert.equal(header !== null && !Array.isArray(header), true)
  assert.equal(header.type, 'session')
  assert.equal(header.agentPreset, 'chat', '首行必须原样带 chat preset')

  assert.equal(existsSync(metaFile), true, 'chats/<id>/meta.json 必须存在')
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
  assert.equal(meta.schemaVersion, 1)
  assert.equal(meta.sessionId, CHAT_ID)
  assert.match(meta.sha256, /^[0-9a-f]{64}$/)
  assert.equal(typeof meta.redactions, 'number')
  assert.equal(meta.sha256, createHash('sha256').update(readFileSync(sessionFile)).digest('hex'))

  const indexLines = readFileSync(indexFile, 'utf8').split('\n').filter((line) => line !== '')
  assert.equal(indexLines.length, 1, 'index 恰好一条投影行')
  const entry = JSON.parse(indexLines[0])
  assert.deepEqual(Object.keys(entry).sort(), ['id', 'messageCount', 'sha256', 'title', 'updatedAt'])
  assert.equal(entry.id, CHAT_ID)
  assert.equal(entry.sha256, meta.sha256)
  assert.equal(existsSync(path.join(work, 'chats', WORK_ID)), false, 'standard 会话目录绝不出现')
  assert.equal(indexLines.some((line) => JSON.parse(line).id === WORK_ID), false, 'standard id 绝不进索引')

  // ---- commit / 路径纪律：三个相对 POSIX 路径 + 两行尾注 ----
  assert.deepEqual(result.writtenPaths, EXPECTED_PATHS)
  const addCall = gitPort.calls.find((call) => call[0] === 'add')
  assert.ok(addCall !== undefined)
  assert.deepEqual(addCall[1], EXPECTED_PATHS, '交给提交步骤的路径必须恰好是三条，顺序也对')
  const commitCall = gitPort.calls.find((call) => call[0] === 'commit')
  assert.ok(commitCall !== undefined)
  // 生产代码逐字产物：subject = [v2] sync 0 days；body 两行（导出尾注前缀是 dsh-dots-chat-sync:）。
  assert.equal(commitCall[1], cycle.syncCommitMessage(0))
  assert.equal(commitCall[1], '[v2] sync 0 days')
  assert.equal(commitCall[2], `${cycle.v2TrailerLine()}\n${cycle.chatExportTrailerLine()}`)
  assert.equal(cycle.CHAT_EXPORT_TRAILER_PREFIX, 'dsh-dots-chat-sync:')
  assert.equal(commitCall[2], 'dsh-dots-v2: plugin-git-store\ndsh-dots-chat-sync: plugin-git-store')
  assert.equal(cycle.hasV2Trailer(commitCall[2]), true)
  // 载荷在白名单里且带导出尾注 ⇒ isOursCommit 必须真（这是「尾注要求被满足」的判据）。
  assert.equal(cycle.isOursCommit({
    subject: commitCall[1], body: commitCall[2], paths: addCall[1],
  }), true)
  assert.equal(cycle.isOursCommit({
    subject: commitCall[1], body: cycle.v2TrailerLine(), paths: addCall[1],
  }), false, '只带 v2 尾注时载荷不归 ours')
  assert.deepEqual(gitPort.calls.find((call) => call[0] === 'push')[1],
    { remote: 'origin', branch: 'main', force: false })

  // ---- 真 git 事实：HEAD 提交体含尾注、只动三条路径、并已推到 bare remote ----
  const body = await git(work, ['log', '-1', '--format=%B'])
  assert.match(body, /^\[v2\] sync 0 days/)
  assert.match(body, /dsh-dots-v2: plugin-git-store/)
  assert.match(body, /dsh-dots-chat-sync: plugin-git-store/)
  const changed = (await git(work, ['show', '--pretty=format:', '--name-only', 'HEAD']))
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
  assert.deepEqual(changed.sort(), [...EXPECTED_PATHS].sort())
  assert.equal((await gitPort.headSha()) === (await gitPort.originMainSha()), true)
  const remoteSession = await git(bare, ['show', `main:${EXPECTED_PATHS[0]}`])
  assert.equal(JSON.parse(remoteSession.split('\n')[0]).agentPreset, 'chat')
  const remoteMeta = JSON.parse(await git(bare, ['show', `main:${EXPECTED_PATHS[1]}`]))
  assert.equal(remoteMeta.sessionId, CHAT_ID)
  assert.equal((await git(bare, ['show', `main:chats/${WORK_ID}/session.jsonl`], true)), '')
})

/* --------------------------------------------------- E2E 负向：四种 header 形状 */

test('E2E-02 standard / 缺失 / 非字符串 / 未知 preset 一律 skippedWork=1、exports=0、零落盘', async (t) => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'dsh-chat-publish-negative-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))
  const idx = await load('chats/index.ts')
  const ex = await load('chats/exportChats.ts')
  const index = await ex.readChatIndex(workDir)

  const shapes = [
    ['standard', 'standard'],
    ['absent', 'absent'],
    ['non-string', 42],
    ['unknown-id', 'some-unknown-preset'],
  ]
  for (const [name, preset] of shapes) {
    const id = `w-${name}`
    const headerLineText = headerLine(id, preset)
    const rawJsonl = `${headerLineText}\n${userLine('no' )}\n`
    const info = { sessionId: id, slug: SLUG, file: `fake://${id}`, bytes: rawJsonl.length, mtime: 1700000001000 }
    const source = {
      header: JSON.parse(headerLineText),
      events: [JSON.parse(userLine('no'))],
      rawJsonl, badLines: 0, truncated: false,
    }
    const selection = await idx.selectAutoExportCandidates({
      local: [info], hiddenIds: new Set(), index, workDir, deviceId: DEVICE, now: NOW,
      readEvents: async () => source,
    })
    assert.equal(selection.exports.length, 0, `${name}: 一个都不导出`)
    assert.equal(selection.skippedWork, 1, `${name}: 计为 work`)
    assert.equal(selection.eligible, 0, `${name}: 不进门控`)
    const written = await ex.writeChatExportPayloads(workDir, selection.exports, selection.decisions)
    assert.deepEqual(written.paths, [], `${name}: 零 payload 路径`)
  }
  assert.equal(existsSync(path.join(workDir, 'chats')), false, '四种负向形状合起来也没造出 chats/ 目录')
})
