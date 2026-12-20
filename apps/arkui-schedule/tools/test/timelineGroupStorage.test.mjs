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
