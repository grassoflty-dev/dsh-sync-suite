/**
 * 静态守卫：cordis.patch.yml 必须同时声明 chat / dots 两个 agent-preset 行，
 * 且 dots preset 的宣称与发布白名单一致。
 *
 * 只把文件当文本读，用锚定正则解析，不引入 YAML 依赖（无新依赖）。
 * 每个 case 自己读文件、独立命名，可用 `node --test --test-name-pattern '(a)'` 单独跑。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(here, '..')
const patchPath = path.join(pkgDir, 'cordis.patch.yml')
const exportPath = path.join(pkgDir, 'src', 'chats', 'exportChats.ts')

function patchText() {
  return readFileSync(patchPath, 'utf8')
}

/** 顶层 `- insert:` 从行首开始；块内插件行缩进 4 空格，config 子键缩进 8 空格。 */
function insertBlocks(text) {
  const blocks = text.split(/^-\s+insert:[^\n]*$/m).slice(1)
  assert.ok(blocks.length >= 1, 'cordis.patch.yml 必须至少有一个顶层 - insert: 块')
  return blocks
}

/** 每个 insert 块只放一行插件（README 2.2）：取 4 空格缩进的 `- id:`。 */
function rowIdOf(block) {
  const m = /^ {4}- id:\s*(\S+)\s*$/m.exec(block)
  assert.ok(m, 'insert 块必须有一行 4 空格缩进的插件行 id')
  return m[1]
}

function rowCountOf(block) {
  return (block.match(/^ {4}- id:\s*\S+\s*$/gm) || []).length
}

function agentPresetBlocks(blocks) {
  return blocks.filter((block) => /^ {6}name:\s*'@deepseek-ai\/dsh-agent-preset'\s*$/m.test(block))
}

function configIdOf(block) {
  const m = /^ {8}id:\s*(\S+)\s*$/m.exec(block)
  assert.ok(m, 'preset 行必须有 8 空格缩进的 config.id')
  return m[1]
}

function orderOf(block) {
  const m = /^ {8}order:\s*(\d+)\s*$/m.exec(block)
  assert.ok(m, 'preset 行必须有数字 order')
  return Number(m[1])
}

/** 取 persona 的 `prefix: >-` 折叠标量正文（16 空格缩进），到下一个 14 空格键为止。 */
function personaPrefixOf(block) {
  const m = /^ {14}prefix:\s*>-[^\n]*\n((?:^ {16}[^\n]*(?:\n|$))+)/m.exec(block)
  assert.ok(m, 'persona 必须有 prefix: >- 折叠标量（16 空格缩进的正文）')
  return m[1]
}

/** 取 compaction 组自 `- id: compaction` 到 command-compact 成员结束的逐字节片段。 */
function compactionGroupOf(block) {
  const start = block.search(/^ {10}- id: compaction\s*$/m)
  assert.notEqual(start, -1, 'preset 的 plugins 必须有 compaction 组')
  const tail = block.slice(start)
  const end = /^ {16}name:\s*'@deepseek-ai\/dsh-command-compact'\s*$/m.exec(tail)
  assert.ok(end, 'compaction 组必须含 command-compact 成员')
  return tail.slice(0, end.index + end[0].length)
}

function presetOf(text, id) {
  const found = agentPresetBlocks(insertBlocks(text)).find((block) => configIdOf(block) === id)
  assert.ok(found, `cordis.patch.yml 必须存在 config.id === ${id} 的 agent-preset 行`)
  return found
}

test('(a) exactly two agent-preset rows (chat, dots), each in its own top-level insert block', () => {
  const blocks = insertBlocks(patchText())
  const presets = agentPresetBlocks(blocks)
  assert.equal(presets.length, 2, 'cordis.patch.yml 必须恰好声明 2 个 dsh-agent-preset 行（chat 与 dots）')
  assert.deepEqual(presets.map(configIdOf).sort(), ['chat', 'dots'], '两个 preset 的 config.id 必须恰好是 chat 与 dots')
  assert.deepEqual(presets.map(rowIdOf).sort(), ['preset-chat', 'preset-dots'], 'Loader 行 id 必须是 preset-<config.id>')
  for (const block of presets) {
    assert.equal(rowCountOf(block), 1, `${rowIdOf(block)} 必须独占一个顶层 insert 块（README 2.2：一块一行）`)
  }
  assert.equal(new Set(presets.map(rowIdOf)).size, 2, 'chat 与 dots 不得出现在同一个 insert 块里')
  assert.equal(rowIdOf(blocks[0]), 'dots', '第一个 insert 块必须仍是原 dsh-dots 插件行，不得被改动')
})

test('(b) dots row name is @deepseek-ai/dsh-agent-preset and its config.id is dots', () => {
  const dots = presetOf(patchText(), 'dots')
  assert.equal(rowIdOf(dots), 'preset-dots', 'dots 行的 Loader id 必须是 preset-dots')
  assert.match(dots, /^ {6}name:\s*'@deepseek-ai\/dsh-agent-preset'\s*$/m, "dots 行的 name 必须是 '@deepseek-ai/dsh-agent-preset'")
  assert.equal(configIdOf(dots), 'dots', 'dots 行的 config.id 必须等于 preset id dots（会话 header 的 agentPreset）')
})

test('(c) both preset rows carry a numeric order and the two orders differ', () => {
  const presets = agentPresetBlocks(insertBlocks(patchText()))
  assert.equal(presets.length, 2, '必须先有 2 个 preset 行才能比较 order')
  const orders = presets.map((block) => [configIdOf(block), orderOf(block)])
  for (const [id, order] of orders) {
    assert.equal(typeof order, 'number', `${id} 的 order 必须是数字`)
    assert.ok(Number.isFinite(order), `${id} 的 order 必须是有限数字（实际 ${order}）`)
  }
  assert.notEqual(orders[0][1], orders[1][1], `chat 与 dots 的 order 必须不同（实际 ${orders[0][0]}=${orders[0][1]}, ${orders[1][0]}=${orders[1][1]}）`)
})

test('(d) dots plugins: persona + chat-intent-tools + verbatim compaction group', () => {
  const text = patchText()
  const chat = presetOf(text, 'chat')
  const dots = presetOf(text, 'dots')
  const rows = [...dots.matchAll(/^ {10}- id:\s*(\S+)\s*$/gm)].map((match) => match[1])
  assert.equal(rows.length, 3, 'dots 的 plugins 必须恰好 3 项：persona + chat-intent-tools + compaction 组')
  assert.deepEqual(rows, ['persona', 'chat-intent-tools', 'compaction'], 'dots 的 plugins 必须按 persona / chat-intent-tools / compaction 排列（装配行在 compaction 组之前）')
  assert.match(
    dots,
    /^ {10}- id: chat-intent-tools\s*\n {12}name:\s*'dsh-dots\/chat-intent-tools'\s*$/m,
    "chat-intent-tools 行的 name 必须是包内子路径导出 'dsh-dots/chat-intent-tools'",
  )
  const personas = dots.match(/name:\s*'@deepseek-ai\/dsh-persona'/g) || []
  assert.equal(personas.length, 1, 'dots 必须恰好有一个 @deepseek-ai/dsh-persona 条目')
  assert.match(dots, /^ {14}includeRuntimeContext:\s*false\s*$/m, 'dots persona 必须 includeRuntimeContext: false（与 chat 一致）')
  assert.equal(/^ {14}includeRuntimeContext:\s*true\s*$/m.test(dots), false, 'dots persona 不得把 includeRuntimeContext 改成 true')
  assert.match(compactionGroupOf(dots), /name:\s*'@deepseek-ai\/dsh-compaction-basic'/, 'compaction 组必须含 compaction-basic')
  assert.match(compactionGroupOf(dots), /name:\s*'@deepseek-ai\/dsh-command-compact'/, 'compaction 组必须含 command-compact')
  assert.equal(compactionGroupOf(dots), compactionGroupOf(chat), 'dots 的 compaction 组必须与 chat 逐字节一致（复制原文）')
})

test('(e) dots persona prefix does not contain the substring "no filesystem"', () => {
  // 为什么断言"没有 no filesystem"而不是要求 dots 零工具：`no filesystem` 是 chat 的说法；
  // dots 会话里宿主全局挂载的 timeline_list / timeline_add / timeline_summary 依然可见，
  // preset 的 plugins 摘不掉全局工具，写"没有任何工具"是不可兑现的承诺。这里只要求
  // dots 如实描述能力，而不是把 chat 的隔离声明硬套到 dots 上。
  const prefix = personaPrefixOf(presetOf(patchText(), 'dots'))
  assert.equal(prefix.includes('no filesystem'), false, 'dots persona prefix 不得包含 "no filesystem"（该说法只属于 chat，且在这里不成立）')
  assert.match(prefix, /schedule \(dots\) assistant/i, 'dots prefix 必须声明自己是用户的日程助手')
  assert.match(prefix, /timeline tools/i, 'dots prefix 必须说明可用 timeline 工具读取/更新日程')
  assert.match(prefix, /Never\s+claim/i, 'dots prefix 必须包含"没做的不能说做过"的诚实约束')
})

test('(f) PUBLISHABLE_PRESET_IDS still equals [\'chat\',\'dots\'] in src/chats/exportChats.ts', () => {
  const src = readFileSync(exportPath, 'utf8')
  const m = /^export const PUBLISHABLE_PRESET_IDS:[^\n]*$/m.exec(src)
  assert.ok(m, 'src/chats/exportChats.ts 必须导出 PUBLISHABLE_PRESET_IDS 常量')
  const line = m[0]
  assert.match(line, /Object\.freeze\(\['chat',\s*'dots'\]\s+as\s+string\[\]\)/, "PUBLISHABLE_PRESET_IDS 必须仍是 Object.freeze(['chat', 'dots'] as string[])")
  assert.equal(line.includes("'chat'"), true, "PUBLISHABLE_PRESET_IDS 必须包含 'chat'（与 preset 声明一致）")
  assert.equal(line.includes("'dots'"), true, "PUBLISHABLE_PRESET_IDS 必须包含 'dots'（与 preset 声明一致）")
  assert.match(src, /PUBLISHABLE_PRESET_IDS\.includes\(preset\)/, '发布谓词必须仍用 PUBLISHABLE_PRESET_IDS.includes 做 allow-list 判断')
})
