import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import * as groups from '../.build/model/timelineGroups.js'

registerHooks({
  resolve(specifier, context, next)
  {
    if (specifier.startsWith('.') && !specifier.endsWith('.js'))
    {

      return next(specifier + '.js', context)
    }

    return next(specifier, context)
  }
})

const timeline = await import('../.build/model/timeline.js')
const fresh = await import('../.build/model/freshStart.js')
const backup = await import('../.build/model/exportImport.js')

/** 对真实临时目录使用最小的鸿蒙文件接口适配，执行与平板相同的存储代码。 */
function tablet(root)
{
  const fileIo = {
    ...fs,
    accessSync: fs.existsSync,
    listFileSync: fs.readdirSync,
    mkdirSync: (path, recursive) => fs.mkdirSync(path, { recursive }),
    openSync: path => ({ fd: fs.openSync(path, 'w') }),
    closeSync: file => fs.closeSync(file.fd),
    readTextSync: path => fs.readFileSync(path, 'utf8'),
    OpenMode: {}
  }
  const imports = new Map([
    ['@kit.CoreFileKit', { fileIo }],
    ['@kit.ArkTS', { util: { generateRandomUUID: () => randomUUID() } }],
    ['../model/timelineGroups', groups], ['../model/timeline', timeline], ['../model/freshStart', fresh]
  ])
  const source = new URL('../../entry/src/main/ets/services/timelineGroups.ets', import.meta.url)
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 }
  const code = ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions }).outputText
  const output = {}

  Function('require', 'exports', code)(name => imports.get(name), output)
  output.timelineGroups.initialize(root)

  return output.timelineGroups
}

function isolated(t)
{
  const root = fs.mkdtempSync(join(tmpdir(), 'schedule-groups-'))

  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  return root
}

test('空仓离线改名跨启动重放，拒推重置不丢失，确认只清理本次快照', t =>
{
  const root = isolated(t)
  const first = tablet(root)
  const created = first.create('行程')
  const snapshot = first.replay()
  const renamed = first.rename(created.id, '会议', created.revision)
  const reloaded = tablet(root)
  const checkout = join(root, 'git-repo')

  assert.throws(() => first.rename(created.id, '重复', created.revision), /变化/)
  fs.rmSync(checkout, { recursive: true })
  assert.deepEqual(reloaded.list(), [renamed])
  assert.equal(reloaded.replay().length, 2)
  assert.equal(reloaded.replay().length, 2)
  assert.ok(fs.existsSync(join(checkout, 'timeline/schema.json')))
  reloaded.confirm(snapshot)
  assert.deepEqual(reloaded.replay(), [groups.groupPath(renamed)])
  reloaded.confirm(reloaded.replay())
  assert.deepEqual(reloaded.replay(), [])
  assert.deepEqual(reloaded.list(), [renamed])
  fs.writeFileSync(join(checkout, 'timeline/schema.json'), '{"schemaVersion":3}')
  assert.throws(() => reloaded.create('拒绝'), /不兼容/)
})

test('并发改名无关加载顺序，损坏的事件和不可变路径冲突不能覆盖历史', t =>
{
  const root = isolated(t)
  const store = tablet(root)
  const first = store.create('计划')
  const a = groups.nextGroup([first], first.id, '并发甲', first.revision, '1'.repeat(32))
  const b = groups.nextGroup([first], first.id, '并发乙', first.revision, '2'.repeat(32))
  const path = join(root, 'git-repo', groups.groupPath(first))

  assert.deepEqual(groups.currentGroups([a, b, first]), [b])
  assert.deepEqual(groups.currentGroups([first, b, a]), [b])
  assert.throws(() => store.create('  计划 '), /已存在/)
  assert.throws(() => store.create('  '), /名称/)
  assert.throws(() => store.restore([{ ...first, id: '../unsafe' }]), /无效/)
  fs.writeFileSync(path, 'invalid')
  assert.throws(() => store.replay(), /冲突/)
  assert.equal(fs.readFileSync(path, 'utf8'), 'invalid')
})

test('区间备份兼容旧清单，绑定和时间线名称可往返，重复或恶意路径拒绝', t =>
{
  const event = tablet(isolated(t)).create('归档')
  const options = { from: '2026-01-01', to: '2026-01-01', days: [], media: [], exportedAt: '' }
  const legacy = backup.parseV2Manifest(backup.buildV2Manifest(options))
  const text = backup.buildV2Manifest({ ...options, timelines: [event] })
  const parsed = backup.parseV2Manifest(text)
  const restored = tablet(isolated(t))
  const record = { id: 'old', title: '旧记录', ts: '2026-01-01T00:00:00+08:00',
    author: '测试', body: '正文', done: false, ai_processed: false, pageObjects: '[]', ocr_text: '识别' }
  const entry = backup.asV2Record({ ...record, timelineId: event.id })

  assert.equal(legacy.ok, true)
  assert.equal(legacy.manifest.timelines, undefined)
  assert.equal(parsed.ok, true)
  restored.restore(parsed.manifest.timelines)
  assert.deepEqual(restored.list(), [event])
  assert.deepEqual(groups.groupRecords([record, entry], event.id), [entry])
  assert.equal(entry.pageObjects, '[]')
  assert.equal(entry.ocr_text, '识别')
  assert.equal(backup.parseV2Manifest(text.replace(event.id, '../x')).ok, false)
  assert.equal(backup.parseV2Manifest(backup.buildV2Manifest({ ...options, timelines: [event, event] })).ok, false)
})

test('新空间和默认空间同名时间线分别维护，改名不会挪动记录，离线双目录重放', t =>
{
  const root = isolated(t)
  const store = tablet(root)
  const defaultSpace = store.spaces()[0]
  const work = store.createSpace('工作')
  const first = store.create('周会')
  const second = store.create('周会', work.id)
  const renamed = store.renameSpace(work.id, '项目', work.revision)
  const updated = store.rename(second.id, '跟进', second.revision, work.id)
  const snapshot = store.replay()
  const home = store.renameSpace(defaultSpace.id, '生活', '')
  const records = [{ timelineId: first.id }, { timelineId: first.id, spaceId: work.id }]

  assert.equal(defaultSpace.id, '0'.repeat(32))
  assert.equal(defaultSpace.revision, '')
  assert.equal(home.version, 1)
  assert.equal(renamed.version, 2)
  assert.equal('spaceId' in first, false)
  assert.equal(updated.spaceId, work.id)
  assert.throws(() => store.renameSpace(defaultSpace.id, '失效', ''), /变化/)
  assert.throws(() => store.rename(second.id, '越界', updated.revision), /变化/)
  assert.throws(() => store.createSpace('项目'), /已存在/)
  assert.throws(() => store.create('丢失', 'a'.repeat(32)), /不存在/)
  assert.throws(() => store.restore([{ ...first, spaceId: work.id }]), /多个空间/)
  assert.deepEqual(groups.groupRecords(records, first.id), [records[0]])
  assert.deepEqual(groups.groupRecords(records, first.id, work.id), [records[1]])
  fs.rmSync(join(root, 'git-repo'), { recursive: true })
  assert.equal(tablet(root).replay().length, 6)
  store.confirm(snapshot)
  assert.deepEqual(store.replay(), [groups.spacePath(home)])
  assert.deepEqual(store.spaces(), [home, renamed])
  assert.deepEqual(store.list(), [first])
  assert.deepEqual(store.list(work.id), [updated])
})

test('空间目录和各自汇总随区间备份往返，拒绝错误归属、伪路径和损坏的空间字段', t =>
{
  const source = tablet(isolated(t))
  const target = tablet(isolated(t))
  const space = source.createSpace('学习')
  const group = source.create('笔记', space.id)
  const date = '2026-01-01'
  const record = { id: 'note', ts: date + 'T00:00:00+08:00', title: '自测', body: '', author: '甲',
    spaceId: space.id, timelineId: group.id, ai_processed: false, done: false, extension: { keep: true } }
  const day = { date, recordCount: 1, hasSummary: false, media: [], summarySpaces: [space.id] }
  const options = { from: date, to: date, exportedAt: '', days: [day], media: [], spaces: [space], timelines: [group] }
  const manifestText = backup.buildV2Manifest(options)
  const spaceSummaries = [{ spaceId: space.id, text: '{"generatedAt":1}' }]
  const input = { date, recordsText: backup.buildV2RecordsText(date, [record]), mediaFiles: [], spaceSummaries }
  const bundle = { manifestText, days: [input] }
  const plan = backup.planV2Import(bundle, { repoIsV2: true, writeEnabled: true })

  assert.ok(plan.ok, plan.reason)
  target.restore(plan.manifest.timelines, plan.manifest.spaces)
  assert.deepEqual(target.list(space.id), [group])
  assert.deepEqual(plan.days[0].spaceSummaries, spaceSummaries)
  assert.deepEqual(plan.days[0].records[0].extension, record.extension)
  assert.equal(backup.validateV2Bundle({ manifestText, days: [{ ...input, spaceSummaries: [] }] }).ok, false)
  assert.equal(backup.validateV2Bundle({ manifestText, days:
    [{ ...input, recordsText: input.recordsText.replace(space.id, groups.DEFAULT_SPACE) }] }).ok, false)
  for (const spaces of [[], [space, space], [{ ...space, spaceId: space.id }], [{ ...space, revision: '../x' }]])
  {
    assert.equal(backup.parseV2Manifest(backup.buildV2Manifest({ ...options, spaces })).ok, false)
  }
  for (const id of [null, 1, '', '../x', 'A'.repeat(32)])
  {
    const broken = { ...record, spaceId: id }

    assert.throws(() => groups.spaceOf(broken), /无效/)
    assert.match(backup.importRecordProblem(broken), /无效/)
    assert.equal(backup.buildV2RecordsText(date, [broken]), '')
  }
})

test('区间导出与恢复服务在独立目录往返两份同日汇总、空空间和引用时间线', async t =>
{
  const root = isolated(t)
  const source = tablet(root)
  const target = tablet(isolated(t))
  const work = source.createSpace('办公')
  const empty = source.createSpace('空空间')
  const group = source.create('例会', work.id)
  const date = '2026-01-01'
  const data = { id: 'weekly', ts: date + 'T00:00:00+08:00', title: '议题', author: '我', body: '',
    spaceId: work.id, timelineId: group.id, ai_processed: false, done: false }
  const saved = []
  const summaries = []
  const zip = { zipWriteBundle: async path =>
  {
    fs.writeFileSync(path, '')

    return { entries: 0 }
  } }
  const fileIo = {
    accessSync: fs.existsSync, mkdirSync: path => fs.mkdirSync(path, { recursive: true }),
    OpenMode: { READ_ONLY: 0, CREATE: 1, TRUNC: 2, READ_WRITE: 4 },
    openSync: (path, mode) => ({ fd: fs.openSync(path, mode ? 'w' : 'r') }),
    closeSync: file => fs.closeSync(file.fd), statSync: fd => fs.fstatSync(fd),
    writeSync: fs.writeSync, readSync: (fd, buffer) => fs.readSync(fd, new Uint8Array(buffer))
  }
  const timelineStore = {
    listDates: () => [date], readDay: () => [data],
    readSummaryText: (day, space = groups.DEFAULT_SPACE) =>
    {
      assert.equal(day, date)

      return space === empty.id ? '' : JSON.stringify({ generatedAt: 1, text: space })
    }
  }
  const timelineWriteStore = {
    isEnabled: () => true, append: record => saved.push(record),
    appendSummary: (day, text, id = groups.DEFAULT_SPACE) => summaries.push([day, JSON.parse(text).text, id])
  }
  const scheduleStore = { isReady: () => true, getFilesDir: () => root }
  const imports = new Map([
    ['@kit.CoreFileKit', { fileIo }], ['../model/exportImport', backup],
    ['../model/timelineGroups', groups], ['../model/spaceScope', await import('../.build/model/spaceScope.js')],
    ['../model/sha256', await import('../.build/model/sha256.js')],
    ['./scheduleStore', { scheduleStore, describeError: String }],
    ['./timelineStore', { timelineStore }], ['./timelineGroups', { timelineGroups: source }],
    ['./timelineWriteStore', { timelineWriteStore }]
  ])
  const service = new URL('../../entry/src/main/ets/services/exportService.ets', import.meta.url)
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 }
  const code = ts.transpileModule(fs.readFileSync(service, 'utf8'), { compilerOptions }).outputText
  const output = {}
  let result
  let plan

  source.create('未引用', empty.id)
  Function('require', 'exports', code)(name => imports.get(name), output)
  result = await output.exportV2Timeline({ from: date, to: date }, zip)
  assert.ok(result.ok, result.reason)
  timelineStore.readDay = () => []
  imports.get('./timelineGroups').timelineGroups = target
  plan = output.planV2ImportFromPicked(fs.readFileSync(result.manifestPath, 'utf8'), result.manifestPath)
  assert.ok(plan.ok, plan.reason)
  result = await output.applyV2Import(plan.plan, plan.bundleDir, zip)
  assert.ok(result.ok, result.reason)
  assert.deepEqual(target.spaces(), source.spaces())
  assert.deepEqual(target.all(), [group])
  assert.equal(saved[0].spaceId, work.id)
  assert.deepEqual(summaries, [[date, groups.DEFAULT_SPACE, groups.DEFAULT_SPACE], [date, work.id, work.id]])
})
