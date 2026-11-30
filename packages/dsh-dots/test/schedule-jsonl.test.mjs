/**
 * 日程纯逻辑测试：id/ts 与 App 对齐、AI 载荷、AI 请求、工具 schema 补齐。
 *
 * 参考实现是 App 的 `common/date.ts` 与 `model/aiPayload.ts`；
 * 这里断言的是"两端同形"，不是另起一套规则。
 *
 * b31（R10）：v1 `devices/<deviceId>/schedules/*.jsonl` 的 JSONL 编解码 / 折叠 / 路径越界用例
 * 已随 `src/schedule/{jsonl,paths}.ts` 一起删除（被测对象不存在了）；
 * 折叠与日期归属的不变式由活路径承担：`timeline_list` 的 `parseTimelineDay`
 * （`plugin-timeline-v2.test.mjs`）与 `dsh_dots` 的 `digestDay`（`dots.test.mjs`）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatClock, localDateKey, newRecordId, nextTsSameDate, nowIso } from '../dist/schedule/clock.js'
import { buildAiPayload, buildAiPrompt, buildDaySummaryPayload } from '../dist/schedule/aiPayload.js'
import { buildAiRequest, classifyAiError, parseAiReply } from '../dist/schedule/aiRequest.js'
import { sealToolSchema } from '../dist/schedule/tools.js'

/** 平板侧形状的一条记录（含扩展字段与附件）；本文件只用到 aiPayload 关心的字段。 */
const TABLET_ROW = {
  id: 'pad-row-1',
  ts: '2026-11-15T09:30:00+08:00',
  title: '平板记录',
  body: '手写内容一',
  ocr_text: '原始 OCR',
  author: '我',
  done: false,
  attachments: [{ sha256: 'ab12', name: 'ab12.png', pageIndex: 0 }],
  ai_processed: false,
  ocr_time: '2026-11-15T09:31:12+08:00',
  mood: 'happy',
}

test('clock：newRecordId 与 App 同形（base36 时间戳 + 随机后缀），nowIso 带本地时区偏移', () => {
  const now = new Date('2026-11-15T21:45:27+08:00')
  const id = newRecordId(now)
  // App：`${Date.now().toString(36)}-${Math.floor(Math.random()*1679615).toString(36)}`
  assert.match(id, /^[0-9a-z]+-[0-9a-z]{1,4}$/)
  assert.equal(id.split('-')[0], now.getTime().toString(36), 'id 前缀必须是毫秒时间戳的 base36')
  assert.notEqual(newRecordId(now), id, '随机后缀必须让同一毫秒的两个 id 不同')
  assert.equal(id.length <= 16, true)

  // App 的 nowIso：秒级、带本地偏移、没有毫秒与 Z
  const iso = nowIso(now)
  assert.match(iso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
  assert.equal(iso.includes('Z'), false)
  assert.equal(iso.includes('.'), false)
  assert.equal(iso.slice(0, 10), localDateKey(now))
  // 与 App 的算法逐字段一致（本地时区由运行环境决定，这里比对同一 Date 的分量）
  const pad = (n) => String(n).padStart(2, '0')
  const expectedClock = `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  assert.ok(iso.includes(expectedClock), `nowIso 的时钟部分应与本地时间一致：${iso}`)
})

test('clock：nextTsSameDate 保留原记录日期且严格大于原 ts', () => {
  const original = '2026-11-15T09:30:00+08:00'
  const later = nextTsSameDate(original, new Date('2026-11-16T10:00:00+08:00'))
  assert.equal(later.slice(0, 10), '2026-11-15', '记录不能被迁到别的日期文件')
  assert.ok(Date.parse(later) > Date.parse(original), '新版本 ts 必须更晚，折叠才能取到它')
  assert.equal(formatClock('2026-11-15T09:30:00+08:00'), '09:30')
})

test('aiPayload：每日汇总全量载荷（含已处理记录），text 优先 body、为空退回 ocr_text', () => {
  const records = [
    { ...TABLET_ROW, id: 'a', body: '正文命中', ocr_text: 'OCR 不该用', ai_processed: true },
    { ...TABLET_ROW, id: 'b', body: '   ', ocr_text: 'OCR 兜底', ai_processed: false },
    { ...TABLET_ROW, id: 'c', ts: '2026-11-16T09:00:00+08:00' },
  ]
  const full = buildDaySummaryPayload('2026-11-15', records)
  assert.deepEqual(full.records.map((item) => item.id), ['a', 'b'], '跨天记录不进入当天载荷')
  assert.equal(full.records[0].text, '正文命中')
  assert.equal(full.records[1].text, 'OCR 兜底')
  assert.equal(full.records[0].ocr_time, '2026-11-15T09:31:12+08:00')

  const incremental = buildAiPayload('2026-11-15', records)
  assert.deepEqual(incremental.records.map((item) => item.id), ['b'], '增量载荷只取 ai_processed=false')

  const prompt = buildAiPrompt(full, '2026-11-15T21:45:27+08:00', 'Asia/Shanghai')
  assert.ok(prompt.includes('当前时间：2026-11-15T21:45:27+08:00'))
  assert.ok(prompt.includes('时区：Asia/Shanghai'))
  assert.ok(prompt.includes('记录日期：2026-11-15'))
  assert.ok(prompt.includes('记录条数：2'))
  assert.ok(prompt.includes('### 记录 1'))
  assert.ok(buildAiPrompt({ date: '2026-11-15', records: [] }, '2026-11-15T21:45:27+08:00', 'Asia/Shanghai').includes('当天没有需要整理的记录'))
  // 日期归属只取 ts 的本地日期前缀（不换算 UTC）：23:30 的记录仍归当天。
  // 原 v1 `recordDateKey()` 单测的同一条不变式，改由活消费者 `buildDaySummaryPayload` 承担。
  assert.deepEqual(
    buildDaySummaryPayload('2026-11-15', [
      { ...TABLET_ROW, id: 'late', ts: '2026-11-15T23:30:00+08:00' },
    ]).records.map((item) => item.id),
    ['late'],
    '23:30（+08:00）的记录必须仍归 2026-11-15',
  )
})

test('aiRequest：端点拼接/请求体/错误文案/回复解析（不联网）', () => {
  const request = buildAiRequest('https://api.deepseek.com/', 'deepseek-chat', '提示词', 2000, '系统')
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions')
  const body = JSON.parse(request.body)
  assert.equal(body.model, 'deepseek-chat')
  assert.equal(body.temperature, 0.2)
  assert.equal(body.max_tokens, 2000)
  assert.equal(body.stream, false)
  assert.deepEqual(body.messages.map((item) => item.role), ['system', 'user'])
  assert.equal(buildAiRequest('https://x.test/v1/chat/completions', '', 'p').url, 'https://x.test/v1/chat/completions')
  assert.throws(() => buildAiRequest('https://x.test', 'm', '   '), /提示词不能为空/)
  assert.throws(() => buildAiRequest('', 'm', 'p'), /接口地址不能为空/)

  assert.equal(parseAiReply(JSON.stringify({ choices: [{ message: { content: ' 摘要 ' } }] })), '摘要')
  assert.throws(() => parseAiReply('not json'), /不是合法 JSON/)
  assert.throws(() => parseAiReply('{}'), /缺少 choices/)
  assert.equal(classifyAiError(401, '{"error":{"message":"bad key"}}'), 'AI 服务 401：密钥无效或已失效：bad key')
  assert.match(classifyAiError(0, ''), /网络异常/)
  assert.match(classifyAiError(-1, ''), /超时/)
})

test('tools：sealToolSchema 给每个 object 节点补齐 additionalProperties（宿主注册的硬要求）', () => {
  const sealed = sealToolSchema({
    type: 'object',
    properties: {
      date: { type: 'string' },
      records: {
        type: 'array',
        items: { type: 'object', properties: { id: { type: 'string' } } },
      },
    },
    required: ['date'],
  })
  assert.equal(sealed.additionalProperties, true)
  assert.equal(sealed.properties.records.items.additionalProperties, true)
  assert.deepEqual(sealed.required, ['date'], 'required 数组必须原样保留')
  // 非 object 节点不凭空加 additionalProperties
  assert.equal('additionalProperties' in sealed.properties.date, false)
  assert.equal('additionalProperties' in sealed.properties.records, false)
  // 幂等：再次封装不改变形状
  assert.deepEqual(sealToolSchema(sealed), sealed)
})
