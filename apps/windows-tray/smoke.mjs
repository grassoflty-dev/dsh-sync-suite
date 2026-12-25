import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const archive = resolve(process.argv[2])
const scratch = tmpdir()
const base = mkdtempSync(join(scratch, '托盘 测试-'))
const dir = join(base, basename(archive, '.zip'))
const work = join(base, 'work')
const repo = join(base, 'fixture.git')
const plugin = join(dir, 'packages/codex-schedule')
const env = { ...process.env, APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'),
  SCHEDULE_GIT_URL: repo, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' }
const options = { cwd: base, env, windowsHide: true, encoding: 'utf8', timeout: 90000 }
const framework = join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319')
const refs = ['PresentationFramework', 'PresentationCore', 'WindowsBase']
const now = new Date()
const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
const files = execFileSync('tar.exe', ['-tf', archive], options)

function put(path, text)
{
  const file = join(work, path)

  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function git(...args)
{

  return execFileSync('git.exe', args, options).trim()
}

async function fixture()
{
  const module = name => import(pathToFileURL(join(plugin, 'lib', name + '.mjs')))
  const { nextGroup, nextSpace, groupPath, spacePath } = await module('timelineGroups')
  const { localDateKey } = await module('date')
  const { buildRecordsText } = await module('timelineWrite')
  const date = localDateKey(now)
  const ts = date + 'T08:00:00+08:00'
  const group = nextGroup([], 'a'.repeat(32), '春季发布', '', 'b'.repeat(32))
  const space = nextSpace([], 'c'.repeat(32), '生活', '', 'd'.repeat(32))
  const entry = { id: 'a', title: '核对演示流程', body: '合成数据 · 跨日任务，确认议程及问答安排。',
    author: '我', ts, opened_at: ts, done: false, media: [], ai_processed: false }
  const items = [
    { ...entry, timelineId: group.id, dueDate: localDateKey(tomorrow) },
    { ...entry, id: 'b', title: '提交讲稿', body: '合成数据 · 补充最后一页的示例。', dueDate: date },
    { ...entry, id: 'c', title: '发送邀请函', body: '合成数据 · 已发送。', done: true, closed_at: ts, completedDate: date },
    { ...entry, id: 'd', title: '散步', body: '空间二', spaceId: space.id }
  ]

  git('init', '-q', '-b', 'main', work)
  git('init', '-q', '--bare', '-b', 'main', repo)
  put('timeline/schema.json', '{"schemaVersion":2}')
  put(spacePath(space), JSON.stringify(space))
  put(groupPath(group), JSON.stringify(group))
  put('timeline/' + date + '/records.json', buildRecordsText(date, items))
  git('-C', work, 'add', '.')
  git('-C', work, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'Fixture')
  git('-C', repo, 'fetch', '-q', work, 'main:refs/heads/main')

  return date
}

assert.doesNotMatch(files, /dsh|\.schedule-git|node_modules/i)
execFileSync('tar.exe', ['-xf', archive], options)
assert.deepEqual(readFileSync(join(dir, 'Schedule.exe')), readFileSync(join(plugin, 'Schedule.exe')))
assert.equal(JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8')).hooks.SessionStart.length, 1)
const date = await fixture()
const before = git('-C', repo, 'rev-parse', 'main')
const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'schedule_list', arguments: { date } } }
const config = JSON.parse(readFileSync(join(plugin, '.mcp.json'), 'utf8')).mcpServers.schedule
const response = execFileSync(process.execPath, config.args,
  { ...options, cwd: resolve(plugin, config.cwd), input: JSON.stringify(request) + '\n' })

assert.equal(JSON.parse(JSON.parse(response).result.content[0].text).records.length, 3)
execFileSync(join(framework, 'csc.exe'), ['/nologo', '/codepage:65001', '/reference:System.Windows.Forms.dll',
  '/reference:System.Xaml.dll', ...refs.map(name => '/reference:' + join(framework, 'WPF', name + '.dll')),
  '/out:' + join(dir, 'Smoke.exe'), join(import.meta.dirname, 'Smoke.cs')], { ...options, stdio: 'inherit' })
execFileSync(join(dir, 'Smoke.exe'), [], { ...options, cwd: dir, stdio: 'inherit' })
assert.equal(git('-C', repo, 'rev-parse', 'main'), before)
console.log('Windows + MCP OK:', dir)
