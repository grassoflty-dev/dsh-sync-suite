/**
 * b77 修复：rc.3 的 header.agentPreset 只是创建时默认（standard）；用户在预设 chip 选的 preset
 * 记在 `agent-preset/selected` 事件里。旧门只看 header → 所有 UI 新建的 chat/dots 会话被跳过。
 *
 * 这里钉住新门（`presetGateAllows` / `effectivePresetOf` / `initialPresetOf`）与暂存导出：
 *  - header standard + 「内容之前」选 chat/dots → 可发布，投影 header 归一为有效 preset；
 *  - header standard 无选择 → 跳过（work）；
 *  - header standard + 先有 user 消息再选 chat（宿主在开始后会锁、理论不会发生）→ 跳过（旧口径保留）；
 *  - header chat + 内容后选 dots → 仍可发布，header 值不变（旧语义保留）。
 *
 * 夹具全部落在仓库 `.tmp/b77/fixture/` 的临时目录；不读真实 `~/.dsh`、不跑 git、不联网。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'

import {
  buildChatExport,
  effectivePresetOf,
  initialPresetOf,
  presetGateAllows,
} from '../dist/chats/exportChats.js'
import { isEmbeddedHost, runPeerExportStaging } from '../dist/chats/peerExport.js'
import { PEER_EXPORT_DIR, parseStagedSession } from '../dist/chats/peerTabletSessions.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const FIXTURE_ROOT = path.join(REPO_ROOT, '.tmp', 'b77', 'fixture')

function frame(text) {
  return zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
}

const header = (id, preset, extra = {}) => ({ type: 'session', version: 4, id, agentPreset: preset, createdAt: 1700000000000, cwd: 'C:\\work\\proj', ...extra })
const select = (preset, seq) => ({ type: 'agent-preset/selected', seq, time: 1700000000000 + seq, data: { agentPreset: preset } })
const user = (text, seq) => ({ type: 'user/message', seq, time: 1700000000000 + seq, data: { role: 'user', content: [{ type: 'text', text }] } })
const assistant = (text, seq) => ({ type: 'assistant/message', seq, time: 1700000000000 + seq, data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } })

test('EP-1 presetGateAllows：初始组成与最终有效 preset 都在 chat/dots 才放行（b77）', () => {
  const h = (preset) => header('s', preset)
  assert.equal(presetGateAllows(h('chat'), []), true)
  assert.equal(presetGateAllows(h('dots'), []), true)
  assert.equal(presetGateAllows(h('standard'), []), false)
  assert.equal(presetGateAllows(h('weird'), []), false)
  assert.equal(presetGateAllows(null, []), false)

  // 旧口径保留：chat→dots 内容后可发布；chat→standard 不可
  assert.equal(presetGateAllows(h('chat'), [user('x', 1), select('dots', 2)]), true)
  assert.equal(presetGateAllows(h('chat'), [user('x', 1), select('standard', 2)]), false)

  // 新口径：header standard + 内容前选 chat/dots → 放行
  assert.equal(presetGateAllows(h('standard'), [select('chat', 0), user('x', 1)]), true)
  assert.equal(presetGateAllows(h('standard'), [select('dots', 0), user('x', 1)]), true)
  // 内容之后才选 chat：宿主会锁（理论不可达），仍拒（旧保护保留）
  assert.equal(presetGateAllows(h('standard'), [user('x', 1), select('chat', 2)]), false)
  // 选了 chat 之后又在内容后选 standard → 最终不在白名单 → 拒
  assert.equal(presetGateAllows(h('standard'), [select('chat', 0), user('x', 1), select('standard', 2)]), false)
  // 选了不可发布 preset → 拒
  assert.equal(presetGateAllows(h('standard'), [select('weird', 0), user('x', 1)]), false)
})

test('EP-2 effectivePresetOf / initialPresetOf：header 初值 + 逐条覆盖；内容开始后冻结初值', () => {
  const h = header('s', 'standard')
  const evs = [select('chat', 0), user('hi', 1), select('dots', 2)]
  assert.equal(effectivePresetOf(h, evs), 'dots')
  assert.equal(initialPresetOf(h, evs), 'chat')
  assert.equal(initialPresetOf(h, []), 'standard')
  assert.equal(effectivePresetOf(h, []), 'standard')
  assert.equal(effectivePresetOf(h, [{ type: 'agent-preset/selected', seq: 0, data: { agentPreset: 42 } }]), null)
})

test('EP-3 暂存导出：header standard + 内容前选 chat 的 UI 会话现在会被暂存（归一投影 header）', async (t) => {
  await mkdir(FIXTURE_ROOT, { recursive: true })
  const root = await mkdtemp(path.join(FIXTURE_ROOT, 'peer-effective-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }).catch(() => {}) })
  const sessionsRoot = path.join(root, '.dsh', 'sessions')
  const write = async (id, rows) => {
    const dir = path.join(sessionsRoot, '--work--', id)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(rows.map((r) => frame(`${JSON.stringify(r)}\n`))))
  }
  await write('session-78ced34c-f9db-43ae-8912-1cb0a411136d', [header('session-78ced34c-f9db-43ae-8912-1cb0a411136d', 'standard'), select('chat', 0), user('hello', 1), assistant('ack', 2)])
  await write('standard-no-select', [header('standard-no-select', 'standard'), user('x', 1)])
  await write('standard-user-then-chat', [header('standard-user-then-chat', 'standard'), user('x', 1), select('chat', 2)])
  await write('chat-then-dots', [header('chat-then-dots', 'chat'), user('x', 1), select('dots', 2)])
  await write('standard-select-dots', [header('standard-select-dots', 'standard'), select('dots', 0), user('x', 1)])

  const result = await runPeerExportStaging({ homeDir: root, now: new Date('2026-12-19T00:00:00Z') })
  assert.deepEqual(result, { scanned: 5, staged: 3, skipped: 2, written: 3 })

  const exported = (await (await import('node:fs/promises')).readdir(path.join(root, '.dsh', 'peer-export'))).sort()
  assert.deepEqual(exported, ['chat-then-dots', 'session-78ced34c-f9db-43ae-8912-1cb0a411136d', 'standard-select-dots'])

  const bytes = await readFile(path.join(root, '.dsh', 'peer-export', 'session-78ced34c-f9db-43ae-8912-1cb0a411136d', 'session.jsonl'))
  const firstLine = JSON.parse(bytes.toString('utf8').split('\n')[0])
  assert.equal(firstLine.type, 'session')
  assert.equal(firstLine.agentPreset, 'chat', '投影 header 归一为有效 preset（下游 frozen-header 解析依赖）')
  const stagedText = await readFile(path.join(root, '.dsh', 'peer-export', 'session-78ced34c-f9db-43ae-8912-1cb0a411136d', 'staged.json'), 'utf8')
  const parsed = parseStagedSession(stagedText, bytes, 'session-78ced34c-f9db-43ae-8912-1cb0a411136d')
  assert.equal(parsed.ok, true, JSON.stringify(parsed))
  assert.equal(parsed.staged.agentPreset, 'chat')
  assert.equal(parsed.transcript.preset, 'chat')
  assert.deepEqual(parsed.transcript.messages, [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'ack' }])

  // chat→dots 旧语义保留：staged.agentPreset 仍是冻结 header 值 chat，展示 preset 是 dots
  const c2dBytes = await readFile(path.join(root, '.dsh', 'peer-export', 'chat-then-dots', 'session.jsonl'))
  const c2dStaged = await readFile(path.join(root, '.dsh', 'peer-export', 'chat-then-dots', 'staged.json'), 'utf8')
  const c2d = parseStagedSession(c2dStaged, c2dBytes, 'chat-then-dots')
  assert.equal(c2d.ok, true)
  assert.equal(c2d.staged.agentPreset, 'chat')
  assert.equal(c2d.transcript.preset, 'dots')
})

test('EP-4 buildChatExport 归一：standard header + 内容前 select chat → 投影 header 写 chat；chat→dots 保持 chat', () => {
  const info = { sessionId: 's1', slug: 'w', file: 'fake://s1', bytes: 1, mtime: 1700000000000 }
  const src = (rows) => ({ header: rows[0], events: rows.slice(1), rawJsonl: `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, badLines: 0, truncated: false })
  const built = buildChatExport(info, src([header('s1', 'standard'), select('chat', 0), user('hello', 1), assistant('ack', 2)]), { deviceId: 'pc-a', now: new Date('2026-12-19T00:00:00Z') })
  const first = JSON.parse(built.jsonl.split('\n')[0])
  assert.equal(first.agentPreset, 'chat')
  assert.equal(built.meta.messageCount, 2)
  const built2 = buildChatExport(info, src([header('s1', 'chat'), user('hello', 1), select('dots', 2)]), { deviceId: 'pc-a', now: new Date('2026-12-19T00:00:00Z') })
  assert.equal(JSON.parse(built2.jsonl.split('\n')[0]).agentPreset, 'chat')
})

test('EP-5 isEmbeddedHost 契约不变', () => {
  assert.equal(isEmbeddedHost({ DSH_OHOS_APP_REPO_DIR: '/x' }), true)
  assert.equal(isEmbeddedHost({}), false)
})
