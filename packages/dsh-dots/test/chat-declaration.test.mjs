/**
 * b40 / mod-chat-declaration：会话声明**模型**（`src/chats/declarations.ts`）的纯单测（CDL-01…）。
 *
 * 被测对象是编译产物 `dist/chats/declarations.js`（前置：`node scripts/build.mjs`）。
 * 这个模块零 IO、零 `node:` import，所以测试只需要字符串与对象，不碰磁盘。
 *
 * 钉住四件事：
 *  1. **字节框架自证**：正文必须逐字节等于 `JSON.stringify(parsed) + '\n'`（b53 框架闸门）；
 *     写侧仍逐字节固定为一行 + 恰好一个 LF，键序 `id,title,kind,createdAt,origin,messageCount,sha256`；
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

/* ============================================================ CDL-11 框架闸门（拒收表） */

/**
 * 规范重建的**唯一**一行（键序 = 写侧契约顺序，紧凑 JSON，恰好一个 LF）。
 * 与 `declarationTextOf` 同构，但这里由测试独立拼出，避免"自己证明自己"。
 */
function canonicalText(overrides = {}) {
  return `${JSON.stringify(doc(overrides))}\n`
}

/** 框架是否本就规范（用于证明某一行是被**形状**规则拒掉的，不是被框架闸门顺手拒掉）。 */
function isSelfCanonical(text) {
  return text === `${JSON.stringify(JSON.parse(text))}\n`
}

test('CDL-11 框架闸门拒收表：缺/多 LF、CRLF、内部空白、重复键、BOM、顶层数组、坏字段', () => {
  const base = canonicalText()
  const obj = JSON.parse(base)
  const without = (key) => {
    const copy = { ...obj }
    delete copy[key]
    return `${JSON.stringify(copy)}\n`
  }
  // [行号, 说明, 字节, 框架本身是否规范（true ⇒ null 必须由形状规则给出）]
  const rows = [
    ['g', '缺结尾 LF', base.slice(0, -1), false],
    ['h', '多一个结尾 LF', `${base}\n`, false],
    ['i', 'CRLF 行尾', base.replace('\n', '\r\n'), false],
    ['j', '冒号后空格', base.replace('"id":"', '"id": "'), false],
    ['j', '花括号前空格', ` ${base}`, false],
    ['k', '重复键（JSON.parse 只留最后一个）', base.replace(`"id":"${ID}"`, `"id":"${ID}","id":"${ID}"`), false],
    ['l', '多余键 agentPreset', `${JSON.stringify({ ...obj, agentPreset: 'chat' })}\n`, true],
    ['l', '多余键 cwd', `${JSON.stringify({ ...obj, cwd: '/tmp/x' })}\n`, true],
    ['m', '缺键 sha256', without('sha256'), true],
    ['m', '缺键 kind', without('kind'), true],
    ['n', '非法 id 命名空间', `${JSON.stringify({ ...obj, id: `session-${'0'.repeat(16)}` })}\n`, true],
    ['o', 'kind=standard', `${JSON.stringify({ ...obj, kind: 'standard' })}\n`, true],
    ['p', '81 字标题', `${JSON.stringify({ ...obj, title: 'x'.repeat(81) })}\n`, true],
    ['q', 'createdAt 负数', `${JSON.stringify({ ...obj, createdAt: -1 })}\n`, true],
    ['q', 'createdAt 小数', `${JSON.stringify({ ...obj, createdAt: 1.5 })}\n`, true],
    ['r', 'BOM 前缀', `\uFEFF${base}`, false],
    ['s', '顶层数组', `[${JSON.stringify(obj)}]\n`, false],
  ]
  for (const [row, label, text, framed] of rows) {
    if (framed) assert.equal(isSelfCanonical(text), true, `${row} ${label}：夹具必须框架规范，否则测的是框架不是形状`)
    assert.equal(parseDeclaration(text), null, `${row} ${label}`)
  }
  // 负控制：同一份字节的规范形态必须仍然接受，证明上面的拒绝不是"什么都拒"。
  assert.notEqual(parseDeclaration(base), null)
  assert.notEqual(parseDeclaration(`${JSON.stringify({ ...obj, kind: 'dots' })}\n`), null)
})

/* ============================================================ CDL-12 接受表（含重排）+ 跨端行 */

test('CDL-12 接受表：规范行、dots 行、重排键、CJK/emoji、createdAt 0、80 字标题', () => {
  // (a) 规范 chat 行：与写侧基准逐字节相同。
  const a = canonicalText()
  assert.equal(a, FIXED_TEXT)
  const pa = parseDeclaration(a)
  assert.notEqual(pa, null)
  assert.equal(pa.id, ID)
  assert.equal(pa.title, '周报提纲')
  assert.equal(pa.kind, 'chat')
  assert.equal(pa.createdAt, 1796296628993)
  assert.equal(pa.origin, 'tablet')
  assert.equal(pa.messageCount, 0)
  assert.equal(pa.sha256, '')
  // (b) 规范 dots 行。
  const pb = parseDeclaration(canonicalText({ kind: 'dots' }))
  assert.notEqual(pb, null)
  assert.equal(pb.kind, 'dots')
  // (c) 重排键：一行重排过的正文对它自己仍然"规范重建相等"，两端都必须接受。
  const reordered = `${JSON.stringify({
    title: '周报提纲',
    id: ID,
    kind: 'chat',
    createdAt: 1796296628993,
    origin: 'tablet',
    messageCount: 0,
    sha256: '',
  })}\n`
  assert.notEqual(reordered, a, '重排夹具必须真的换了字节顺序')
  const pc = parseDeclaration(reordered)
  assert.notEqual(pc, null)
  assert.deepEqual(pc, pa)
  // 再换一种排列（键集合不变），证明闸门**不做**键序检查，而不是恰好放行某一种排列。
  const reordered2 = `${JSON.stringify({
    sha256: '',
    messageCount: 0,
    origin: 'tablet',
    createdAt: 1796296628993,
    kind: 'chat',
    title: '周报提纲',
    id: ID,
  })}\n`
  assert.notEqual(reordered2, a)
  assert.deepEqual(parseDeclaration(reordered2), pa)
  // (d) CJK / emoji 标题逐字保留。
  const emojiTitle = '周报😀提纲'
  const pd = parseDeclaration(canonicalText({ title: emojiTitle }))
  assert.notEqual(pd, null)
  assert.equal(pd.title, emojiTitle)
  // (e) createdAt 0 合法（≥ 0 是契约；0 不是"未来时间"）。
  const pe = parseDeclaration(canonicalText({ createdAt: 0 }))
  assert.notEqual(pe, null)
  assert.equal(pe.createdAt, 0)
  // (f) 80 字标题（上限本身合法）。
  const title80 = '字'.repeat(80)
  const pf = parseDeclaration(canonicalText({ title: title80 }))
  assert.notEqual(pf, null)
  assert.equal(pf.title, title80)
  assert.equal(pf.title.length, 80)
})

/* ============================================================ CDL-13 历史写者夹具 */

test('CDL-13 历史写者字节（七键 + 一个 LF）仍被接受，写侧未改', () => {
  // 这些字面量是**历史写者**的产物，不经 `declarationTextOf` 生成：读侧今天必须仍读得懂。
  const HIST_1796296628993 = '{"id":"tab-5c0b1f28a6de5fcc","title":"周报","kind":"chat","createdAt":1796296628993,"origin":"tablet","messageCount":0,"sha256":""}\n'
  const HIST_NON_ASCII = '{"id":"tab-5c0b1f28a6de5fcc","title":"实验记录 2026/12/06 · 草稿","kind":"chat","createdAt":1796296628993,"origin":"tablet","messageCount":0,"sha256":""}\n'
  const HIST_DOTS = '{"id":"tab-fedcba9876543210","title":"指向 dots 面板😀","kind":"dots","createdAt":1765000000000,"origin":"tablet","messageCount":0,"sha256":""}\n'

  const ph = parseDeclaration(HIST_1796296628993)
  assert.notEqual(ph, null, '历史规范行必须仍被接受')
  assert.equal(ph.id, 'tab-5c0b1f28a6de5fcc')
  assert.equal(ph.title, '周报')
  assert.equal(ph.kind, 'chat')
  assert.equal(ph.createdAt, 1796296628993)
  // 与共享仓库里已知的平板声明文件算术一致：空标题 128 B + 2 个汉字 6 B = 134 B。
  assert.equal(Buffer.byteLength(HIST_1796296628993, 'utf8'), 134)

  const pn = parseDeclaration(HIST_NON_ASCII)
  assert.notEqual(pn, null, '非 ASCII 标题的历史规范行必须仍被接受')
  assert.equal(pn.title, '实验记录 2026/12/06 · 草稿')

  const pdot = parseDeclaration(HIST_DOTS)
  assert.notEqual(pdot, null, '历史 dots 规范行必须仍被接受')
  assert.equal(pdot.kind, 'dots')
  assert.equal(pdot.title, '指向 dots 面板😀')

  // 写侧没有任何变化：今天的写者产出的字节与历史夹具逐字节相同。
  assert.equal(declarationTextOf({ ...doc({ id: 'tab-5c0b1f28a6de5fcc', title: '周报' }) }), HIST_1796296628993)
  assert.equal(
    declarationTextOf({ ...doc({ id: 'tab-5c0b1f28a6de5fcc', title: '实验记录 2026/12/06 · 草稿' }) }),
    HIST_NON_ASCII,
  )
  assert.equal(
    declarationTextOf({ ...doc({ id: ID2, title: '指向 dots 面板😀', kind: 'dots', createdAt: 1765000000000 }) }),
    HIST_DOTS,
  )
  // 往返：写侧 → 读侧仍是同一条声明。
  assert.deepEqual(parseDeclaration(HIST_NON_ASCII), pn)
})
