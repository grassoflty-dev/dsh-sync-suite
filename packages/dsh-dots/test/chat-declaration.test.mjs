/**
 * b40 / mod-chat-declaration：会话声明**模型**（`src/chats/declarations.ts`）的纯单测（CDL-01…）。
 *
 * 被测对象是编译产物 `dist/chats/declarations.js`（前置：`node scripts/build.mjs`）。
 * 这个模块零 IO、零 `node:` import，所以测试只需要字符串与对象，不碰磁盘。
 *
 * 钉住四件事：
 *  1. **字节固定**：一行 + 恰好一个 LF，键序 `id,title,kind,createdAt,origin,messageCount,sha256`；
 *  2. **读比写严**：每一条规则（含"多一个键"）都 fail-closed 到 null；
 *  3. **id 命名空间是安全边界**：`tab-` + 16 位小写十六进制，别的形状一律不认；
 *  4. **路径收容**只接受唯一字面形状（绝不把未受信名字拼进路径）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CHAT_DECLARATIONS_DIR,
  DECLARATION_ID_PATTERN,
  declarationPathOf,
  declarationTextOf,
  isConfinedDeclarationPath,
  isDeclarationId,
  isDeclarationKind,
  parseDeclaration,
  presetOfKind,
} from '../dist/chats/declarations.js'

/** 合法 id：`tab-` + 16 位小写十六进制。 */
const ID = 'tab-0123456789abcdef'
const ID2 = 'tab-fedcba9876543210'

function doc(overrides = {}) {
  return {
    id: overrides.id ?? ID,
    title: overrides.title ?? '周报提纲',
    kind: overrides.kind ?? 'chat',
    createdAt: overrides.createdAt ?? 1796296628993,
    origin: 'tablet',
    messageCount: 0,
    sha256: '',
  }
}

/** 写侧文本的逐字节基准（键序 + 紧凑 JSON + 一个 LF）。 */
const FIXED_TEXT = `{"id":"${ID}","title":"周报提纲","kind":"chat","createdAt":1796296628993,"origin":"tablet","messageCount":0,"sha256":""}\n`

/* ============================================================ CDL-01 字节固定 */

test('CDL-01 declarationTextOf 逐字节固定：键序、紧凑 JSON、恰好一个 LF', () => {
  const text = declarationTextOf(doc())
  assert.equal(text, FIXED_TEXT)
  // 恰好在末尾一个换行：没有 CR、没有第二个换行、没有 BOM。
  assert.equal(text.endsWith('\n'), true)
  assert.equal(text.endsWith('\n\n'), false)
  assert.equal(text.includes('\r'), false)
  assert.equal(text.charCodeAt(0) === 0xfeff, false)
  // 键序必须逐字是契约顺序（不是"JSON.parse 之后看起来一样"）。
  const keys = [...text.matchAll(/"([a-zA-Z0-9]+)":/g)].map((match) => match[1])
  assert.deepEqual(keys, ['id', 'title', 'kind', 'createdAt', 'origin', 'messageCount', 'sha256'])
  // 常量与 id 形状同源。
  assert.equal(CHAT_DECLARATIONS_DIR, 'chat-declarations')
  assert.equal(DECLARATION_ID_PATTERN.test(ID), true)
})

test('CDL-02 declarationTextOf 忽略 doc 上的额外字段，kind=dots 原样写', () => {
  const text = declarationTextOf({ ...doc({ kind: 'dots' }), agentPreset: 'chat', cwd: '/tmp/x' })
  assert.equal(text.includes('agentPreset'), false, '多塞的字段绝不能进共享仓库')
  assert.equal(text.includes('/tmp/x'), false)
  const parsed = parseDeclaration(text)
  assert.notEqual(parsed, null)
  assert.equal(parsed.kind, 'dots')
  assert.deepEqual(Object.keys(parsed), ['id', 'title', 'kind', 'createdAt', 'origin', 'messageCount', 'sha256'])
})

test('CDL-03 parseDeclaration 与 declarationTextOf 往返一致（含中文与转义）', () => {
  for (const title of ['周报提纲', 'a "quoted" title', 'tab-0123456789abcdef', '😀 emoji']) {
    const parsed = parseDeclaration(declarationTextOf(doc({ title })))
    assert.notEqual(parsed, null, title)
    assert.equal(parsed.title, title)
    assert.equal(parsed.id, ID)
    assert.equal(parsed.createdAt, 1796296628993)
    assert.equal(parsed.origin, 'tablet')
    assert.equal(parsed.messageCount, 0)
    assert.equal(parsed.sha256, '')
  }
})

/* ============================================================ CDL-04 id 命名空间 */

test('CDL-04 isDeclarationId 只认 tab- + 16 位小写十六进制', () => {
  assert.equal(isDeclarationId(ID), true)
  assert.equal(isDeclarationId(ID2), true)
  const rejects = [
    `session-${'0'.repeat(16)}`,
    `tab-${'0'.repeat(15)}`,
    `tab-${'0'.repeat(17)}`,
    `tab-${'A'.repeat(16)}`,
    `TAB-${'0'.repeat(16)}`,
    `tab-${'g'.repeat(16)}`,
    `tab-${'0'.repeat(15)}g`,
    ` tab-${'0'.repeat(16)}`,
    `tab-${'0'.repeat(16)} `,
    `tab-${'0'.repeat(16)}\n`,
    `../${ID}`,
    `${ID}/../x`,
    '',
    'tab-',
    'cr-0123456789abcdef',
  ]
  for (const value of rejects) assert.equal(isDeclarationId(value), false, JSON.stringify(value))
  for (const value of [null, undefined, 0, 1, {}, [], true]) {
    assert.equal(isDeclarationId(value), false, `非字符串 ${String(value)}`)
  }
  // 无 `g` 标志：连测两次结果不翻转（带 g 的 test() 会被 lastIndex 影响）。
  assert.equal(isDeclarationId(ID), true)
  assert.equal(isDeclarationId(ID), true)
})

test('CDL-05 declarationPathOf 只拼合法 id，非法 id 返回空串', () => {
  assert.equal(declarationPathOf(ID), `chat-declarations/${ID}.json`)
  assert.equal(declarationPathOf(ID2), `chat-declarations/${ID2}.json`)
  for (const bad of ['', 'session-0123456789abcdef', `tab-${'0'.repeat(15)}`, `tab-${'A'.repeat(16)}`, '../x', 'tab-0123456789abcdef.json']) {
    assert.equal(declarationPathOf(bad), '', bad)
  }
})

/* ============================================================ CDL-06 路径收容 */

test('CDL-06 isConfinedDeclarationPath 只接受唯一字面形状', () => {
  assert.equal(isConfinedDeclarationPath(`chat-declarations/${ID}.json`), true)
  const rejects = [
    '',
    'chat-declarations',
    'chat-declarations/',
    `chat-declarations//${ID}.json`,
    `chat-declarations/./${ID}.json`,
    `chat-declarations/../${ID}.json`,
    `chat-declarations/sub/${ID}.json`,
    `chats/${ID}.json`,
    `chat-declarations/session-0123456789abcdef.json`,
    `chat-declarations/tab-0123456789ABCDEF.json`,
    `chat-declarations/tab-0123456789abcde.json`,
    `chat-declarations/tab-0123456789abcdef0.json`,
    `chat-declarations/${ID}.json.bak`,
    `chat-declarations/${ID}.jsonx`,
    `chat-declarations/${ID}.json/`,
    `chat-declarations\\${ID}.json`,
    `/chat-declarations/${ID}.json`,
    `C:chat-declarations/${ID}.json`,
    `C:/chat-declarations/${ID}.json`,
    `chat-declarations/${ID}.json${'x'.repeat(200)}`,
  ]
  for (const value of rejects) assert.equal(isConfinedDeclarationPath(value), false, JSON.stringify(value))
  for (const value of [null, undefined, 0, {}, []]) {
    assert.equal(isConfinedDeclarationPath(value), false, `非字符串 ${String(value)}`)
  }
})

/* ============================================================ CDL-07 kind / preset */

test('CDL-07 kind 两值白名单；presetOfKind 是唯一映射且越界 fail-closed', () => {
  assert.equal(isDeclarationKind('chat'), true)
  assert.equal(isDeclarationKind('dots'), true)
  for (const bad of ['work', 'Chat', '', ' chat', null, 0, {}, []]) {
    assert.equal(isDeclarationKind(bad), false, String(bad))
  }
  assert.equal(presetOfKind('chat'), 'chat')
  assert.equal(presetOfKind('dots'), 'dots')
  // 越界值（运行时坏值）fail-closed 回 chat，绝不当成任意 preset 传给宿主。
  assert.equal(presetOfKind('work'), 'chat')
  assert.equal(presetOfKind(undefined), 'chat')
})

/* ============================================================ CDL-08 读比写严：逐条规则 */

test('CDL-08 parseDeclaration 对每条规则 fail-closed（坏 JSON / 形状）', () => {
  for (const text of ['', '   ', 'null', '[]', '"str"', '42', '{', 'not json', '{"id":1}']) {
    assert.equal(parseDeclaration(text), null, JSON.stringify(text))
  }
  for (const text of [null, undefined, 0, {}, []]) {
    assert.equal(parseDeclaration(text), null, `非字符串 ${String(text)}`)
  }
})

test('CDL-09 parseDeclaration 拒绝**多一个键**（走私通道），也拒绝缺键', () => {
  const base = JSON.parse(FIXED_TEXT)
  const withExtra = { ...base, agentPreset: 'chat' }
  assert.equal(parseDeclaration(`${JSON.stringify(withExtra)}\n`), null)
  const withExtraNested = { ...base, cwd: '/home/x' }
  assert.equal(parseDeclaration(`${JSON.stringify(withExtraNested)}\n`), null)
  for (const key of Object.keys(base)) {
    const without = { ...base }
    delete without[key]
    assert.equal(parseDeclaration(`${JSON.stringify(without)}\n`), null, `缺 ${key} 必须拒绝`)
  }
  // 正常七键仍然通过（对照组，证明上面的拒绝不是"什么都拒"）。
  assert.notEqual(parseDeclaration(FIXED_TEXT), null)
})

test('CDL-10 parseDeclaration 逐字段拒绝坏值', () => {
  const base = JSON.parse(FIXED_TEXT)
  /** 把某个字段换成坏值，序列化后解析必须 null。 */
  const rejects = (patch, label) => {
    const bad = { ...base, ...patch }
    assert.equal(parseDeclaration(`${JSON.stringify(bad)}\n`), null, label)
  }
  // id 命名空间
  rejects({ id: `session-${'0'.repeat(16)}` }, 'session- 前缀')
  rejects({ id: `tab-${'0'.repeat(15)}` }, '15 位')
  rejects({ id: `tab-${'0'.repeat(17)}` }, '17 位')
  rejects({ id: `tab-${'A'.repeat(16)}` }, '大写十六进制')
  rejects({ id: '../x' }, '相对路径')
  rejects({ id: 123 }, 'id 非字符串')
  // title
  rejects({ title: '' }, '空标题')
  rejects({ title: '   ' }, '全空白标题')
  rejects({ title: 'x'.repeat(81) }, '81 字')
  rejects({ title: ' 前后有空格 ' }, '未 trim')
  rejects({ title: '两\n行' }, '含 LF')
  rejects({ title: '两\r行' }, '含 CR')
  rejects({ title: 42 }, '标题非字符串')
  // kind
  rejects({ kind: 'work' }, 'kind 越界')
  rejects({ kind: 'Chat' }, 'kind 大小写')
  rejects({ kind: null }, 'kind null')
  // createdAt
  rejects({ createdAt: -1 }, '负数时间')
  rejects({ createdAt: 1.5 }, '小数时间')
  rejects({ createdAt: '1796296628993' }, '字符串时间')
  rejects({ createdAt: null }, 'null 时间')
  // 三个字面量
  rejects({ origin: 'desktop' }, 'origin 不是 tablet')
  rejects({ origin: true }, 'origin truthy 非字面量')
  rejects({ messageCount: 1 }, 'messageCount 非 0')
  rejects({ messageCount: '0' }, 'messageCount 字符串 0')
  rejects({ sha256: 'abc' }, 'sha256 非空')
  rejects({ sha256: null }, 'sha256 null')
  // 对照组：合法 80 字标题通过。
  const longTitle = '字'.repeat(80)
  assert.notEqual(parseDeclaration(`${JSON.stringify({ ...base, title: longTitle })}\n`), null)
})
