import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { createAgendaSession, invoke as codex, readDesktopDay } from '../../codex-schedule/lib/calendar.mjs'
import { git as run, verifyPrivate } from '../../codex-schedule/lib/repository.mjs'

const root = resolve(import.meta.dirname, '../../..')
const date = '2026-12-12'
const records = 'timeline/' + date + '/records.json'
const env = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@localhost',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@localhost' }

function git(cwd, ...args)
{

  return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function put(dir, file, text)
{
  mkdirSync(resolve(dir, file, '..'), { recursive: true })
  writeFileSync(join(dir, file), text)
}

function setup(t)
{
  const dir = mkdtempSync(join(tmpdir(), 'calendar-test-'))
  const work = join(dir, 'work')
  const bare = join(dir, 'remote.git')
  const old = process.env.SCHEDULE_GIT_URL

  t.after(() =>
  {
    if (old === undefined)
    {
      delete process.env.SCHEDULE_GIT_URL
    }
    else
    {
      process.env.SCHEDULE_GIT_URL = old
    }
    rmSync(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  git(dir, 'init', '-b', 'main', work)
  git(dir, 'init', '--bare', '-b', 'main', bare)
  process.env.SCHEDULE_GIT_URL = bare

  return { work, bare }
}

function sync(work, bare)
{
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'Fixture')
  git(bare, 'fetch', work, 'main:refs/heads/main')
}

async function transport(dir, args, signal, input)
{
  if (args[0] === 'push')
  {
    const [, , bare, spec] = args

    assert.deepEqual(args.slice(0, 3), ['push', '--', process.env.SCHEDULE_GIT_URL])
    assert.match(spec, /^[a-f0-9]{40}:refs\/heads\/main$/)
    git(dir, 'update-ref', 'refs/heads/main', spec.split(':')[0])
    git(bare, 'fetch', dir, 'main:refs/heads/main')

    return ''
  }

  return run(dir, args, signal, input)
}

function mcp(params)
{
  const input = [['initialize', { protocolVersion: '2025-06-18' }], ['tools/list'], ['tools/call', params]]
    .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params })).join('\n')
  const server = resolve(root, 'packages/codex-schedule/server.mjs')
  const child = spawnSync(process.execPath, [server], { input, encoding: 'utf8' })
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line))

  assert.equal(child.status, 0)
  assert.equal(replies[0].result.protocolVersion, '2025-06-18')
  assert.deepEqual(replies[1].result.tools.map(tool => tool.name).sort(),
    ['schedule_add', 'schedule_edit', 'schedule_list', 'schedule_open_settings', 'schedule_open_window',
      'space_create', 'space_list', 'space_rename',
      'timeline_create', 'timeline_list', 'timeline_rename', 'timeline_view'])

  return replies[2].result
}

test('打开本机窗口拒绝来自日程或外部文本的命令参数', () =>
{
  const refused = mcp({ name: 'schedule_open_window', arguments: { command: '打开日程窗口' } })

  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /不接受参数/)
})

test('仅向目标仓库的官方接口验证私有状态，拒绝公开、未知和无凭据目标', async () =>
{
  const repo = 'git@github.com:owner/sample.git'
  const token = async () => 'fixture-only'
  const request = async (url, options) =>
  {
    assert.equal(url, 'https://api.github.com/repos/owner/sample')
    assert.equal(options.headers.Authorization, 'Bearer fixture-only')
    assert.equal(options.redirect, 'error')

    return Response.json({ full_name: 'owner/sample', private: true })
  }

  await verifyPrivate('.', repo, undefined, token, request)
  await assert.rejects(verifyPrivate('.', repo, undefined, token, async () => Response.json({ full_name: 'owner/sample', private: false })), /公开/)
  await assert.rejects(verifyPrivate('.', repo, undefined, async () => undefined, request), /凭据/)
  await assert.rejects(verifyPrivate('.', 'https://unknown.invalid/a/b', undefined, token, request), /目标/)
  await assert.rejects(verifyPrivate('.', repo, undefined, token, async () => Response.error()), /可见性|网络/)
})

test('Codex 初始化空仓库并拒绝过期编辑，托盘可读到结果', async t =>
{
  const { bare } = setup(t)
  const created = await codex('schedule_add', { date, title: '测试' }, undefined, transport)
  const response = mcp({ name: 'schedule_list', arguments: { date } })
  const [entry] = JSON.parse(response.content[0].text).records
  const edit = { date, id: entry.id, revision: entry.revision, done: true, body: '合成数据' }
  const edited = await codex('schedule_edit', edit, undefined, transport)
  const result = await readDesktopDay({ date })

  assert.equal(created.record.id, entry.id)
  assert.equal(created.record.revision, entry.revision)
  assert.equal(result.records[0].body, '合成数据')
  assert.equal(result.records[0].done, true)
  assert.deepEqual(JSON.parse(git(bare, 'show', 'main:' + records)).open, [])
  await assert.rejects(codex('schedule_edit', edit, undefined, transport), /变化/)
  await codex('schedule_edit', { ...edit, done: false, revision: edited.record.revision }, undefined, transport)
  assert.deepEqual(JSON.parse(git(bare, 'show', 'main:' + records)).open, [entry.id])
  await assert.rejects(codex('schedule_add', { title: 'x', date: '2026-02-30' }), /日期/)
})

test('迁移旧版记录，保留手写媒体和扩展字段，清理只涉及指定的五个目录', async t =>
{
  const { work, bare } = setup(t)
  const timelineId = 'f'.repeat(32)
  const revision = 'b'.repeat(32)
  const media = 'synthetic'
  const ink = JSON.stringify({ version: 1, pages: [{ id: 'p1', strokes: [{ points: [{ x: 0.3, y: 0.6 }] }] }] })
  const sha256 = createHash('sha256').update(media).digest('hex')
  const file = 'timeline/' + date + '/media/' + sha256.slice(0, 16) + '.jpg'
  const row = { id: 'a', title: '原始', ts: date + 'T01:00:00Z', attachments: [{ sha256, pageIndex: 0 }] }
  const script = join(root, 'tools/retire-chat.mjs')
  let doc
  let entry
  let before

  put(work, 'devices/t1/schedules/' + date + '.jsonl', JSON.stringify(row) + '\n')
  execFileSync(process.execPath, [join(root, 'tools/migrate-v1-to-v2.mjs'), '--repo', work, '--apply', '--quiet'])
  doc = JSON.parse(readFileSync(join(work, records), 'utf8'))
  doc.records[0].extra = 'keep'
  doc.records[0].dueDate = '2027-01-03'
  doc.records[0].ocr_text = '合成识别'
  doc.records[0].pageObjects = '[]'
  doc.records[0].inkDocument = ink
  put(work, 'timeline/groups/' + timelineId + '/' + revision + '.json',
    JSON.stringify({ id: timelineId, name: '平板时间线', revision, version: 1 }) + '\n')
  put(work, records, JSON.stringify(doc))
  put(work, file, media)
  for (const dir of ['chat-acks', 'chat-prompts', 'chat-requests', 'chat-sessions', 'chats', 'chat-other'])
  {
    put(work, dir + '/sample', 'test')
  }
  sync(work, bare)
  entry = (await codex('schedule_list', { date: '2027-01-01' })).records[0]
  assert.equal(entry.date, date)
  assert.equal(entry.hasMedia, true)
  assert.equal(Object.hasOwn(entry, 'inkDocument'), false)
  assert.equal(entry.timelineId, '')
  assert.deepEqual((await codex('timeline_view', { timelineId })).records, [])
  await codex('schedule_edit', { date: entry.date, id: entry.id, revision: entry.revision, title: '已改', timelineId },
    undefined, transport)
  assert.equal((await codex('timeline_view', { timelineId })).records[0].id, entry.id)
  git(work, 'pull', '--ff-only', bare, 'main')
  doc = JSON.parse(readFileSync(join(work, records), 'utf8'))
  assert.equal(doc.records[0].timelineId, timelineId)
  assert.equal(doc.records[0].dueDate, '2027-01-03')
  assert.equal(doc.records[0].ocr_text, '合成识别')
  assert.equal(doc.records[0].pageObjects, '[]')
  assert.equal(doc.records[0].inkDocument, ink)
  assert.equal(doc.records[0].extra, 'keep')
  assert.equal(doc.records[0].media[0].sha256, sha256)
  assert.equal(doc.records[0].title, '已改')
  assert.equal(git(bare, 'show', 'main:' + file), media)
  before = git(work, 'rev-parse', 'HEAD:timeline')
  assert.equal(JSON.parse(execFileSync(process.execPath, [script, work])).count, 5)
  assert.equal(git(work, 'status', '--porcelain'), '')
  execFileSync(process.execPath, [script, work, '--stage', git(work, 'rev-parse', 'HEAD')])
  sync(work, bare)
  assert.equal(git(bare, 'rev-parse', 'main:timeline'), before)
  assert.equal(git(bare, 'show', 'main:chat-other/sample'), 'test')
  assert.equal(git(bare, 'diff', '--name-only', 'main^', 'main').split('\n').length, 5)
})

test('跨日查询含首尾和闰日，仅按开始日期编辑，截止不自动完成且时间线只计一次', async t =>
{
  const { bare } = setup(t)
  const start = '2024-02-28'
  const middle = '2024-02-29'
  const end = '2024-03-01'
  const call = (name, args) => codex(name, args, undefined, transport)
  const { timeline } = await call('timeline_create', { name: '跨月' })
  const args = { date: start, dueDate: end, title: '跨月任务', timelineId: timeline.id }
  const { record } = await call('schedule_add', args)
  const list = await codex('schedule_list', { date: middle })
  const edit = { date: record.date, id: record.id, revision: record.revision }
  const file = 'timeline/' + start + '/records.json'
  const reader = join(root, 'packages/codex-schedule/read-day.mjs')
  const before = git(bare, 'rev-parse', 'main')
  const runReader = args => JSON.parse(execFileSync(process.execPath, [reader],
    { input: JSON.stringify(args), encoding: 'utf8' }))
  const desktop = runReader({ date: middle })
  let updated
  let cleared

  assert.equal(desktop.records[0].date, start)
  assert.equal(desktop.records[0].dueDate, end)
  assert.equal(desktop.records[0].timelineId, timeline.id)
  assert.equal(desktop.records[0].revision, undefined)
  assert.equal(desktop.records[0].inkDocument, undefined)
  assert.equal(runReader({ date: '2024-03-02' }).records.length, 0)
  assert.ok(runReader({ date, name: 'schedule_add', title: '禁止' }).error)
  assert.equal(git(bare, 'rev-parse', 'main'), before)
  assert.equal(record.date, start)
  assert.equal(record.dueDate, end)
  assert.equal(record.done, false)
  assert.deepEqual(list, { date: middle, records: [record] })
  assert.deepEqual((await codex('schedule_list', { date: '2024-02-27' })).records, [])
  assert.deepEqual((await codex('schedule_list', { date: start })).records, [record])
  assert.deepEqual((await codex('schedule_list', { date: end })).records, [record])
  assert.deepEqual((await codex('schedule_list', { date: '2024-03-02' })).records, [])
  assert.deepEqual((await codex('timeline_view', { timelineId: timeline.id })).records, [record])
  assert.deepEqual(JSON.parse(git(bare, 'show', 'main:' + file)).open, [record.id])
  await assert.rejects(call('schedule_edit', { ...edit, date: middle, done: true }), /变化/)
  await assert.rejects(call('schedule_edit', { ...edit, dueDate: '2024-02-27' }), /截止日期/)
  updated = await call('schedule_edit', { ...edit, done: true, dueDate: middle })
  assert.equal(updated.record.done, true)
  assert.deepEqual((await codex('schedule_list', { date: middle })).records, [updated.record])
  assert.deepEqual((await codex('schedule_list', { date: end })).records, [])
  cleared = await call('schedule_edit', { ...edit, revision: updated.record.revision, dueDate: '' })
  assert.equal(cleared.record.dueDate, '')
  assert.deepEqual((await codex('schedule_list', { date: middle })).records, [])
  assert.deepEqual((await codex('schedule_list', { date: start })).records, [cleared.record])
  assert.equal(Object.hasOwn(JSON.parse(git(bare, 'show', 'main:' + file)).records[0], 'dueDate'), false)
  assert.equal(git(bare, 'diff', '--name-only', 'main~3', 'main'), file)
})

test('Codex 按本地完成日缩短跨日显示，编辑保留完成日，重开恢复日期和可用修订号', async t =>
{
  const { bare, work } = setup(t)
  const today = '2026-12-13'
  const dueDate = '2026-12-15'
  const list = day => codex('schedule_list', { date: day }).then(reply => reply.records)
  const edit = (item, fields) => codex('schedule_edit',
    { date, id: item.id, revision: item.revision, ...fields }, undefined, transport).then(reply => reply.record)
  let record
  let doc

  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 13, 0, 5) })
  record = (await codex('schedule_add', { date, title: '合成任务', dueDate }, undefined, transport)).record
  assert.deepEqual(await list(dueDate), [record])
  record = await edit(record, { done: true })
  assert.equal(record.completedDate, today)
  assert.equal(record.dueDate, dueDate)
  assert.equal(record.ts.slice(0, 10), date)
  assert.deepEqual(await list(date), [record])
  assert.deepEqual(await list(today), [record])
  assert.deepEqual(await list('2026-12-14'), [])
  t.mock.timers.setTime(new Date(2026, 11, 14, 1, 10).getTime())
  record = await edit(record, { done: true, title: '修订' })
  assert.equal(record.completedDate, today)
  assert.deepEqual(await list(dueDate), [])
  record = await edit(record, { done: false })
  assert.equal(record.completedDate, '')
  assert.deepEqual(await list(dueDate), [record])
  assert.equal(Object.hasOwn(JSON.parse(git(bare, 'show', 'main:' + records)).records[0], 'completedDate'), false)
  record = await edit(record, { done: true })
  assert.equal(record.completedDate, '2026-12-14')
  assert.deepEqual(await list('2026-12-14'), [record])
  assert.deepEqual(await list(dueDate), [])
  git(work, 'pull', '--ff-only', bare, 'main')
  doc = JSON.parse(readFileSync(join(work, records), 'utf8'))
  delete doc.records[0].completedDate
  put(work, records, JSON.stringify(doc))
  sync(work, bare)
  record = (await list(dueDate))[0]
  assert.equal(record.done, true)
  assert.equal(record.completedDate, '')
  record = await edit(record, { body: '补充说明' })
  assert.equal(record.completedDate, '')
  assert.deepEqual(await list(dueDate), [record])
})

test('拒绝无效截止日期，省略、留空和与开始日期相同均只在当天显示，删除和恢复按原日账本', async t =>
{
  const { work, bare } = setup(t)
  const add = args => codex('schedule_add', { date, title: '示例', ...args }, undefined, transport)
  const next = '2026-12-13'
  const list = () => codex('schedule_list', { date: next })
  const { record } = await add({ dueDate: next })
  const event = { id: record.id, ts: '2026-12-13T10:00:00Z' }
  const dir = 'timeline/' + date + '/'
  let doc

  for (const dueDate of ['2027-02-29', '2026-12-11', '2027-1-01', ' ', 123, null])
  {
    await assert.rejects(add({ dueDate }), /日期/)
  }
  await add({})
  await add({ dueDate: '' })
  await add({ dueDate: date })
  assert.equal((await codex('schedule_list', { date })).records.length, 4)
  assert.deepEqual((await list()).records, [record])
  git(work, 'pull', '--ff-only', bare, 'main')
  doc = JSON.parse(readFileSync(join(work, records), 'utf8'))
  doc.records.find(item => item.dueDate === date).dueDate = { invalid: true }
  put(work, records, JSON.stringify(doc))
  put(work, dir + 'deleted.jsonl', JSON.stringify(event) + '\n')
  sync(work, bare)
  assert.deepEqual((await list()).records, [])
  assert.deepEqual((await codex('schedule_list', { date })).records.map(item => item.dueDate), ['', '', ''])
  event.ts = '2026-12-13T11:00:00Z'
  put(work, dir + 'restore.jsonl', JSON.stringify(event) + '\n')
  sync(work, bare)
  assert.deepEqual((await list()).records, [record])
})

test('损坏数据、删除账本、远端并发更新和敏感地址均不能静默覆盖', async t =>
{
  const { work, bare } = setup(t)
  const created = await codex('schedule_add', { date, title: 'x' }, undefined, transport)
  const { id, revision, ts } = created.record
  const edit = { date, id, revision, title: 'y' }
  const ledger = 'timeline/' + date + '/deleted.jsonl'
  let response

  git(work, 'pull', '--ff-only', bare, 'main')
  await assert.rejects(codex('schedule_edit', edit, undefined, async (dir, args, signal) =>
  {
    if (args[0] === 'push')
    {
      put(work, ledger, JSON.stringify({ id, ts, deletedAt: ts }) + '\n')
      sync(work, bare)
    }

    return transport(dir, args, signal)
  }), /fetch/)
  assert.equal((await codex('schedule_list', { date })).records.length, 0)
  await assert.rejects(codex('schedule_edit', edit, undefined, transport), /删除/)
  put(work, records, '{')
  sync(work, bare)
  await assert.rejects(codex('schedule_add', { date, title: 'y' }, undefined, transport), /损坏/)
  process.env.SCHEDULE_GIT_URL = 'https://user:secret@example.invalid/private'
  response = mcp({ name: 'schedule_list', arguments: { date } })
  assert.equal(response.isError, true)
  assert.doesNotMatch(JSON.stringify(response), /secret|example.invalid/)
})

test('Codex 的时间线共用原日程，跨日排序、完成、改名、改绑与解除均保真', async t =>
{
  const { bare } = setup(t)
  const call = (name, args) => codex(name, args, undefined, transport)
  const { timeline } = await call('timeline_create', { name: '  旅行  ' })
  const timelineId = timeline.id
  const later = await call('schedule_add', { date, title: '结束', timelineId })
  const before = await call('schedule_add', { date: '2026-11-11', title: '准备', done: true, timelineId })
  const other = await call('timeline_create', { name: '其他' })
  const rename = { timelineId, revision: timeline.revision, name: '新名称' }
  const renamed = await call('timeline_rename', rename)
  const response = mcp({ name: 'timeline_view', arguments: { timelineId } })
  const view = JSON.parse(response.content[0].text)
  const edit = { date, id: later.record.id, revision: later.record.revision, timelineId: other.timeline.id }
  let changed
  let cleared

  assert.equal(timeline.name, '旅行')
  assert.equal(renamed.timeline.id, timelineId)
  assert.equal(view.timeline.name, '新名称')
  assert.deepEqual(view.records.map(item => item.id), [before.record.id, later.record.id])
  assert.equal(view.records[0].done, true)
  assert.equal(view.records[0].date, '2026-11-11')
  assert.deepEqual(await codex('timeline_view', { timelineId }), view)
  assert.equal((await readDesktopDay({ date })).timelines.length, 2)
  await assert.rejects(call('timeline_rename', rename), /变化/)
  await assert.rejects(call('timeline_create', { name: '其他' }), /已存在/)
  await assert.rejects(call('schedule_edit', { ...edit, timelineId: '../x' }), /不存在/)
  changed = await call('schedule_edit', edit)
  assert.equal((await codex('timeline_view', { timelineId })).records.length, 1)
  assert.equal(changed.record.timelineId, other.timeline.id)
  cleared = await call('schedule_edit', { ...edit, revision: changed.record.revision, timelineId: '' })
  assert.equal(cleared.record.timelineId, '')
  assert.equal((await codex('timeline_view', { timelineId: other.timeline.id })).records.length, 0)
  assert.equal((await codex('schedule_list', { date })).records[0].title, '结束')
  assert.equal(git(bare, 'ls-tree', '-r', '--name-only', 'main', '--', 'timeline/groups').split('\n').length, 3)
})

test('Codex 与托盘共享空间目录，同日旧事项只在默认空间出现，移动仍是一条记录', async t =>
{
  const { bare } = setup(t)
  const call = (name, args) => codex(name, args, undefined, transport)
  const old = (await call('schedule_add', { date, title: '默认项' })).record
  const start = (await codex('space_list', {})).spaces[0]
  const space = (await call('space_create', { name: '旅行' })).space
  const spaceId = space.id
  const group = (await call('timeline_create', { name: '同行', spaceId })).timeline
  const timelineId = group.id
  const entry = (await call('schedule_add', { date, title: '计划', spaceId, timelineId })).record
  const action = { id: entry.id, date, revision: entry.revision, moveToSpaceId: start.id }
  const rename = { spaceId: start.id, revision: start.revision, name: '生活' }
  const desktop = await readDesktopDay({ date, spaceId })
  const home = await readDesktopDay({ date })
  let moved

  assert.deepEqual(desktop.spaces.map(item => item.name), ['默认', '旅行'])
  assert.deepEqual(desktop.timelines, [{ id: timelineId, name: '同行' }])
  assert.deepEqual(desktop.records.map(item => item.title), ['计划'])
  assert.deepEqual(home.records.map(item => item.title), ['默认项'])
  assert.deepEqual(home.timelines, [])
  assert.equal(start.name, '默认')
  assert.equal(start.id, old.spaceId)
  assert.deepEqual((await codex('schedule_list', { date })).records, [old])
  assert.deepEqual((await codex('schedule_list', { date, spaceId })).records, [entry])
  assert.equal((await call('space_rename', rename)).space.id, start.id)
  await assert.rejects(call('space_rename', rename), /变化/)
  await assert.rejects(call('schedule_edit', action), /变化/)
  await assert.rejects(codex('timeline_view', { timelineId }), /不存在/)
  assert.deepEqual((await codex('timeline_view', { timelineId, spaceId })).records, [entry])
  await assert.rejects(call('schedule_edit', { ...action, spaceId, timelineId }), /不存在/)
  moved = (await call('schedule_edit', { ...action, spaceId })).record
  assert.equal(moved.timelineId, '')
  assert.equal(moved.spaceId, start.id)
  assert.equal(moved.id, entry.id)
  assert.equal((await codex('schedule_list', { date })).records.length, 2)
  assert.equal((await codex('schedule_list', { date, spaceId })).records.length, 0)
  assert.equal(git(bare, 'ls-tree', '-r', '--name-only', 'main', '--', 'timeline/spaces').split('\n').length, 2)
})

test('桌面 MCP 连接跨日与时间线复用一次读取，刷新、写入和更换仓库后重读', async t =>
{
  const { bare } = setup(t)
  const { timeline } = await codex('timeline_create', { name: '合成计划' }, undefined, transport)
  const timelineId = timeline.id
  const add = { title: '跨日事项', date, dueDate: '2026-12-14', timelineId }
  const query = createAgendaSession((dir, args, signal, input) =>
  {
    if (args[0] === 'fetch')
    {
      reads++
    }

    return transport(dir, args, signal, input)
  })
  let reads = 0
  let record
  let view

  await codex('schedule_add', add, undefined, transport)
  record = (await query('schedule_list', { date })).records[0]
  for (let index = 1; index <= 28; index++)
  {
    const day = '2026-12-' + String(index).padStart(2, '0')
    const result = await query('schedule_list', { date: day })

    assert.equal(result.records.length, index >= 12 && index <= 14 ? 1 : 0)
  }
  assert.equal((await query('timeline_list', {})).timelines[0].id, timelineId)
  assert.deepEqual((await query('timeline_view', { timelineId })).records, [record])
  assert.equal(reads, 1)
  await query('space_list', { refresh: true })
  assert.equal(reads, 2)
  await query('schedule_edit', { date, id: record.id, revision: record.revision, done: true })
  view = await query('timeline_view', { timelineId })
  assert.equal(view.records[0].done, true)
  assert.equal(reads, 4)
  process.env.SCHEDULE_GIT_URL = bare + '-empty'
  git(root, 'init', '-q', '--bare', '-b', 'main', bare + '-empty')
  assert.deepEqual((await query('schedule_list', { date })).records, [])
  await assert.rejects(query('timeline_view', { timelineId }), /不存在/)
  process.env.SCHEDULE_GIT_URL = bare
  assert.equal((await query('timeline_view', { timelineId })).records.length, 1)
  assert.equal(reads, 5)
})
