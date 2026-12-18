/**
 * b75 / mod-plugin-config-mirror：PC 侧非敏感配置镜像 `config/nonsecret.json`。
 *
 * 钉住的合同：
 *  - 只从 profile 的 `cordis.patch.yml` 读 `agent-default-model` 的 provider/model 与匹配
 *    provider 块的 baseURL；绝不读 `.credentials.yaml`，apiKeyEnv/headers/keys 不进镜像；
 *  - 字段缺失/非法 → null；文件/行缺失、不可读、畸形 → skip（保留旧文件）；
 *  - canonical JSON：固定键序、单结尾 LF、UTF-8、≤1024 字节；严格校验拒绝 extras/类型/模式/超限；
 *  - 同一字段不重写（updatedAt 不变）；字段变化才写；与周期同一次 add/commit/push；
 *  - 提交门禁只收字面 `config/nonsecret.json`，镜像内容必须是严格 schema；
 *  - 内嵌宿主环境下阶段 no-op；生产装配把阶段注入周期。
 *
 * 被测对象是编译产物（前置：`node scripts/build.mjs`）。夹具全部合成，绝不读取真实 profile。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  CONFIG_MIRROR_KEYS,
  CONFIG_MIRROR_MAX_BYTES,
  CONFIG_MIRROR_PATH,
  buildConfigMirrorText,
  createConfigMirrorPhase,
  extractConfigMirrorFromPatch,
  isValidConfigMirrorText,
  parseConfigMirrorText,
  sanitizeBaseURL,
  sanitizeModel,
  sanitizeProviderId,
} from '../dist/sync/configMirror.js'
import {
  describePendingOwnership,
  isConfinedSyncPath,
  isOursCommit,
  runV2Cycle,
  v2TrailerLine,
} from '../dist/sync/cycle.js'
import { V2SyncRuntime } from '../dist/sync/bootstrap.js'
import { GitRepoV2Port } from '../dist/sync/gitPort.js'
import { SettingsStore, defaultSettings } from '../dist/engine/settings.js'
import { statePaths } from '../dist/engine/paths.js'
import { FRESH_SCHEMA_TEXT } from '../dist/timeline/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const DAY = '2026-11-19'
const T0930 = `${DAY}T09:30:00+08:00`
const FIXED_ISO = '2026-12-18T12:00:00.000Z'
const FIELDS = { providerId: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', baseURL: null }

/* ============================================================ 合成夹具 */

const SYNTHETIC_API_KEY_ENV = 'SYNTHETIC_OPENCODE_KEY_ENV_NAME'
const SYNTHETIC_HEADER_VALUE = 'SYNTHETIC_HEADER_TOKEN_VALUE'
const SYNTHETIC_API_KEY_VALUE = 'SYNTHETIC_API_KEY_VALUE'
const SYNTHETIC_TOKEN_VALUE = 'SYNTHETIC_ACCESS_TOKEN_VALUE'
const SYNTHETIC_PASSWORD_VALUE = 'SYNTHETIC_PASSWORD_VALUE'
const SYNTHETIC_CREDENTIAL_VALUE = 'SYNTHETIC_CREDENTIAL_YAML_VALUE'

function linesOfProvider(key, { baseURL, baseUrl, extra = [] } = {}) {
  const lines = [
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    `      ${key}:`,
    '        models:',
    '          - id: deepseek-v4.1-flash',
    '            name: DeepSeek V4.1 Flash',
    '        apiKeyEnv: ' + SYNTHETIC_API_KEY_ENV,
    '        headers:',
    '          authorization: Bearer ' + SYNTHETIC_HEADER_VALUE,
    '          x-opencode-session: ' + SYNTHETIC_HEADER_VALUE,
    '        apiKey: ' + SYNTHETIC_API_KEY_VALUE,
  ]
  if (baseURL !== undefined) lines.push(`        baseURL: ${baseURL}`)
  if (baseUrl !== undefined) lines.push(`        baseUrl: ${baseUrl}`)
  lines.push(...extra)
  return lines
}

function linesOfDefault({
  provider = 'dsh-opencode-go', model = 'deepseek-v4.1-flash',
  includeProvider = true, includeModel = true,
} = {}) {
  const lines = [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
  ]
  if (includeProvider) lines.push(`    provider: ${provider}`)
  if (includeModel) lines.push(`    model: ${model}`)
  lines.push('    reasoningEffort: high')
  return lines
}

function linesOfSecrets() {
  return [
    '- id: opencode-go',
    '  name: dsh-opencode-go',
    '  config:',
    '    enabled: true',
    '    apiKeyEnv: ' + SYNTHETIC_API_KEY_ENV,
    '    accounts:',
    '      - id: synthetic-account',
    '        name: synthetic',
    '        apiKeyEnv: ' + SYNTHETIC_API_KEY_ENV,
    '    apiKey: ' + SYNTHETIC_API_KEY_VALUE,
    '    token: ' + SYNTHETIC_TOKEN_VALUE,
    '    password: ' + SYNTHETIC_PASSWORD_VALUE,
  ]
}

function fixture(...groups) {
  return `${groups.flat().join('\n')}\n`
}

function makeDefaults(overrides = {}) {
  return { ...FIELDS, ...overrides }
}

/* ============================================================ 内存端口 */

class MemFs {
  constructor(seed = {}) {
    this.files = new Map(Object.entries(seed))
    this.calls = []
  }
  async read(rel) { return this.files.has(rel) ? this.files.get(rel) : null }
  async writeTemp(rel, text) {
    this.calls.push(['writeTemp', rel])
    const tmp = `${rel}.tmp`
    this.files.set(tmp, text)
    return tmp
  }
  async readTemp(tmp) { return this.files.get(tmp) ?? '' }
  async rename(tmp, rel) {
    this.calls.push(['rename', rel])
    this.files.set(rel, this.files.get(tmp))
    this.files.delete(tmp)
  }
  async backupIfExists(rel, backup) {
    this.calls.push(['backup', rel])
    if (!this.files.has(rel)) return false
    this.files.set(backup, this.files.get(rel))
    return true
  }
  async append(rel, text) { this.files.set(rel, (this.files.get(rel) ?? '') + text) }
  async exists(rel) { return this.files.has(rel) }
}

class FakeGit {
  constructor(options = {}) {
    this.branch = options.branch ?? 'main'
    this.head = options.head ?? 'sha-1'
    this.origin = options.origin ?? 'sha-1'
    this.calls = []
  }
  async branchName() { return this.branch }
  async fetchMain() { this.calls.push(['fetch']) }
  async headSha() { return this.head }
  async originMainSha() { return this.origin }
  async showRemote() { return '' }
  async showHead() { return '' }
  async addPaths(paths) { this.calls.push(['add', paths.slice()]) }
  async commit(message, body) { this.calls.push(['commit', message, body]) }
  async pushMain(args) { this.calls.push(['push', args]) }
  async aheadBehind() { return { ahead: 0, behind: 0 } }
  async aheadCommits() { return [] }
  writes() {
    return this.calls.filter((call) => ['add', 'commit', 'push'].includes(call[0]))
  }
}

class MemOutbox {
  constructor() { this.entries = [] }
  async load() { return this.entries.slice() }
  async save(entries) { this.entries = entries.slice() }
}

function cycleOptions(extra = {}) {
  return {
    days: [],
    git: extra.git ?? new FakeGit(),
    fs: extra.fs ?? new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT }),
    outbox: new MemOutbox(),
    now: new Date(FIXED_ISO),
    ...(extra.configMirror === undefined ? {} : { configMirror: extra.configMirror }),
  }
}

/* ============================================================ 提取 */

test('CM-01 提取：dsh-opencode-go + model → providerId/model，无匹配 baseURL → null', () => {
  const patch = fixture(
    linesOfProvider('opencode-go'), // 真实 PC 里 llm-pi-ai 的 key 与 agent 路由 id 不同
    linesOfSecrets(),
    linesOfDefault(),
  )
  const result = extractConfigMirrorFromPatch(patch)
  assert.deepEqual(result, {
    status: 'ok',
    fields: { providerId: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', baseURL: null },
  })
})

test('CM-02 提取：deepseek-official 路由 + 匹配 provider 的 baseURL/baseUrl（llm-pi-ai 与插件块）', () => {
  const withBaseURL = fixture(
    linesOfProvider('deepseek-official', { baseURL: 'https://api.deepseek.test/v1' }),
    linesOfDefault({ provider: 'deepseek-official', model: 'deepseek-chat' }),
  )
  assert.deepEqual(extractConfigMirrorFromPatch(withBaseURL), {
    status: 'ok',
    fields: { providerId: 'deepseek-official', model: 'deepseek-chat', baseURL: 'https://api.deepseek.test/v1' },
  })

  const withBaseUrl = fixture(
    linesOfProvider('deepseek-official', { baseUrl: 'https://api.deepseek.test/v2' }),
    linesOfDefault({ provider: 'deepseek-official', model: 'deepseek-chat' }),
  )
  assert.equal(extractConfigMirrorFromPatch(withBaseUrl).fields.baseURL, 'https://api.deepseek.test/v2')

  const pluginBlock = fixture(
    ['- id: deepseek-official', '  name: dsh-deepseek-official', '  config:', '    baseURL: https://plugin.example.test/v1'],
    linesOfDefault({ provider: 'deepseek-official', model: 'deepseek-chat' }),
  )
  assert.equal(extractConfigMirrorFromPatch(pluginBlock).fields.baseURL, 'https://plugin.example.test/v1')

  const pluginNameMatch = fixture(
    ['- id: deepseek-row', '  name: deepseek-official', '  config:', '    baseUrl: https://plugin.example.test/v2'],
    linesOfDefault({ provider: 'deepseek-official', model: 'deepseek-chat' }),
  )
  assert.equal(extractConfigMirrorFromPatch(pluginNameMatch).fields.baseURL, 'https://plugin.example.test/v2')
})

test('CM-03 安全：apiKeyEnv/headers/apiKey/token/password 等合成敏感串绝不进入镜像字节或 JSON', () => {
  const patch = fixture(
    linesOfProvider('dsh-opencode-go', { baseURL: 'https://provider.example.test/v1' }),
    linesOfSecrets(),
    linesOfDefault(),
  )
  const result = extractConfigMirrorFromPatch(patch)
  assert.equal(result.status, 'ok')
  const text = buildConfigMirrorText(result.fields, FIXED_ISO)
  const doc = JSON.parse(text)
  assert.deepEqual(Object.keys(doc), [...CONFIG_MIRROR_KEYS])
  const sensitive = [
    SYNTHETIC_API_KEY_ENV, SYNTHETIC_HEADER_VALUE, SYNTHETIC_API_KEY_VALUE,
    SYNTHETIC_TOKEN_VALUE, SYNTHETIC_PASSWORD_VALUE,
  ]
  for (const secret of sensitive) {
    assert.equal(text.includes(secret), false, `镜像字节泄漏 ${secret}`)
    assert.equal(JSON.stringify(result.fields).includes(secret), false, `字段泄漏 ${secret}`)
    assert.equal(Object.values(result.fields).some((v) => typeof v === 'string' && v.includes(secret)), false, secret)
  }
  assert.equal(/apiKeyEnv|headers|authorization|x-opencode-session/i.test(text), false)
  assert.equal(Object.keys(result.fields).sort().join(','), 'baseURL,model,providerId')
})

test('CM-04 只读 profile：阶段仅请求 cordis.patch.yml，绝不读 .credentials.yaml', async () => {
  const profileDir = path.join(tmpdir(), 'dsh-cm-synthetic-profile')
  const patch = fixture(linesOfProvider('dsh-opencode-go'), linesOfDefault())
  const reads = []
  const readFile = (file) => {
    reads.push(file)
    if (file === path.join(profileDir, 'cordis.patch.yml')) return patch
    if (file.endsWith('.credentials.yaml')) throw new Error('must never read credentials')
    throw new Error(`unexpected read: ${file}`)
  }
  const phase = createConfigMirrorPhase({ profileDir, env: {}, readFile })
  const result = await phase.run()
  assert.equal(result.status, 'ok')
  assert.deepEqual(reads, [path.join(profileDir, 'cordis.patch.yml')])
  assert.equal(reads.some((file) => file.includes('.credentials')), false)
  // 读侧本身也不暴露凭据文件名构造。
  const source = readFileSync(path.resolve(here, '../src/sync/configMirror.ts'), 'utf8')
  assert.equal(/credentials/i.test(source), false, 'configMirror 源码不应出现 credentials 字样')
})

test('CM-05 缺失/不可读/畸形/缺 agent-default-model 行 → skip（不抛）', async () => {
  const throws = createConfigMirrorPhase({
    profileDir: path.join(tmpdir(), 'dsh-cm-missing'), env: {},
    readFile: () => { throw new Error('ENOENT') },
  })
  assert.equal((await throws.run()).status, 'skip')
  assert.equal(extractConfigMirrorFromPatch('').status, 'skip')
  assert.equal(extractConfigMirrorFromPatch('not a patch at all').status, 'skip')
  assert.equal(extractConfigMirrorFromPatch(fixture(linesOfProvider('dsh-opencode-go'))).status, 'skip')
  // agent-default-model 行存在但 config 是畸形标量 → skip（不当成缺失字段发布 null）。
  assert.equal(extractConfigMirrorFromPatch(fixture([
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config: [broken',
  ])).status, 'skip')
})

test('CM-06 可读但缺 provider/model → 对应字段 null；非法字符 → null；缺整行才 skip', () => {
  const neither = fixture(linesOfDefault({ includeProvider: false, includeModel: false }))
  assert.deepEqual(extractConfigMirrorFromPatch(neither), {
    status: 'ok', fields: { providerId: null, model: null, baseURL: null },
  })
  const onlyModel = fixture(linesOfDefault({ includeProvider: false }))
  assert.deepEqual(extractConfigMirrorFromPatch(onlyModel).fields, {
    providerId: null, model: 'deepseek-v4.1-flash', baseURL: null,
  })
  const badChars = fixture(
    linesOfProvider('deepseek-official', { baseURL: 'https://api.deepseek.test/v1' }),
    linesOfDefault({ provider: 'bad provider!', model: 'has space' }),
  )
  assert.deepEqual(extractConfigMirrorFromPatch(badChars).fields, {
    providerId: null, model: null, baseURL: null,
  })
})

test('CM-07 baseURL/provider/model 清洗：非法形状一律 null（userinfo/query/fragment/空白/非 http(s)/超长）', () => {
  assert.equal(sanitizeProviderId('dsh-opencode-go'), 'dsh-opencode-go')
  assert.equal(sanitizeProviderId('a'.repeat(64)), 'a'.repeat(64))
  assert.equal(sanitizeProviderId('a'.repeat(65)), null)
  assert.equal(sanitizeProviderId('bad provider'), null)
  assert.equal(sanitizeProviderId(''), null)
  assert.equal(sanitizeProviderId(123), null)

  assert.equal(sanitizeModel('deepseek-v4.1-flash'), 'deepseek-v4.1-flash')
  assert.equal(sanitizeModel('a'.repeat(128)), 'a'.repeat(128))
  assert.equal(sanitizeModel('a'.repeat(129)), null)
  assert.equal(sanitizeModel('has space'), null)
  assert.equal(sanitizeModel('模型'), null)
  assert.equal(sanitizeModel(null), null)

  assert.equal(sanitizeBaseURL('https://api.example.test/v1'), 'https://api.example.test/v1')
  assert.equal(sanitizeBaseURL('http://localhost:8080/api'), 'http://localhost:8080/api')
  assert.equal(sanitizeBaseURL('https://user:pass@example.test/v1'), null)
  assert.equal(sanitizeBaseURL('https://user@example.test/v1'), null)
  assert.equal(sanitizeBaseURL('https://example.test/v1?x=1'), null)
  assert.equal(sanitizeBaseURL('https://example.test/v1#frag'), null)
  assert.equal(sanitizeBaseURL('https://example.test/v 1'), null)
  assert.equal(sanitizeBaseURL('ftp://example.test/v1'), null)
  assert.equal(sanitizeBaseURL(`https://example.test/${'a'.repeat(600)}`), null)
  assert.equal(sanitizeBaseURL(null), null)
})

/* ============================================================ canonical JSON */

test('CM-08 canonical JSON：精确键序/UTF-8/单 LF/≤1024；严格校验拒绝 extras/类型/模式/顺序/超限', () => {
  const text = buildConfigMirrorText(FIELDS, FIXED_ISO)
  assert.equal(text, `${JSON.stringify({
    schemaVersion: 1, source: 'pc-dsh', updatedAt: FIXED_ISO,
    providerId: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', baseURL: null,
  })}\n`)
  assert.equal(text.endsWith('\n'), true)
  assert.equal(text.slice(0, -1).includes('\n'), false)
  assert.equal(Buffer.byteLength(text, 'utf8') <= CONFIG_MIRROR_MAX_BYTES, true)
  assert.equal(isValidConfigMirrorText(text), true)
  const parsed = parseConfigMirrorText(text)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, {
    schemaVersion: 1, source: 'pc-dsh', updatedAt: FIXED_ISO, ...FIELDS,
  })

  const nulls = buildConfigMirrorText({ providerId: null, model: null, baseURL: null }, FIXED_ISO)
  assert.equal(parseConfigMirrorText(nulls).ok, true)

  const rejects = [
    text.replace('{"schemaVersion":1,', '{"extra":true,"schemaVersion":1,'),
    text.replace('"schemaVersion":1', '"schemaVersion":2'),
    text.replace('"schemaVersion":1', '"schemaVersion":"1"'),
    text.replace('"source":"pc-dsh"', '"source":"tablet"'),
    text.replace(`"updatedAt":"${FIXED_ISO}"`, '"updatedAt":"not-a-date"'),
    text.replace('"providerId":"dsh-opencode-go"', '"providerId":"bad provider"'),
    text.replace('"providerId":"dsh-opencode-go"', `"providerId":"${'a'.repeat(65)}"`),
    text.replace('"providerId":"dsh-opencode-go"', '"providerId":123'),
    text.replace('"model":"deepseek-v4.1-flash"', '"model":"has space"'),
    text.replace('"model":"deepseek-v4.1-flash"', `"model":"${'a'.repeat(129)}"`),
    text.replace('"baseURL":null', '"baseURL":"https://user:pass@example.test/v1"'),
    text.replace('"baseURL":null', '"baseURL":"https://example.test/v1?x=1"'),
    text.replace('"baseURL":null', '"baseURL":"https://example.test/v1#frag"'),
    text.replace('"baseURL":null', '"baseURL":"ftp://example.test/v1"'),
    text.replace('"baseURL":null', '"baseURL":"https://example.test/v 1"'),
    text.replace('"baseURL":null', '"baseURL":123'),
    text.slice(0, -1), // 缺结尾 LF
    `${text}\n`, // 两个结尾 LF
    text.replace('\n', '\r\n'),
    // 键序被交换（非 canonical）
    `{"schemaVersion":1,"source":"pc-dsh","updatedAt":"${FIXED_ISO}","model":"deepseek-v4.1-flash","providerId":"dsh-opencode-go","baseURL":null}\n`,
    `${' '.repeat(CONFIG_MIRROR_MAX_BYTES)}\n`, // 超长
  ]
  for (const bad of rejects) {
    assert.equal(parseConfigMirrorText(bad).ok, false, bad.slice(0, 96))
    assert.equal(isValidConfigMirrorText(bad), false, bad.slice(0, 96))
  }
  // 缺字段
  assert.equal(parseConfigMirrorText(`${JSON.stringify({ schemaVersion: 1, source: 'pc-dsh', updatedAt: FIXED_ISO, providerId: null, model: null })}\n`).ok, false)
})

/* ============================================================ 变更检测与周期 */

test('CM-09 同字段不重写：updatedAt 保持旧值，零 add/commit/push', async () => {
  const oldText = buildConfigMirrorText(FIELDS, '2026-01-01T00:00:00.000Z')
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT, [CONFIG_MIRROR_PATH]: oldText })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions({
    fs, git, configMirror: { run: async () => ({ status: 'ok', fields: makeDefaults() }) },
  }))
  assert.equal(result.ok, true)
  assert.equal(fs.files.get(CONFIG_MIRROR_PATH), oldText, '仅 updatedAt 不同不得重写')
  assert.deepEqual(result.writtenPaths, [])
  assert.deepEqual(git.writes(), [])
})

test('CM-10 字段变化：写 canonical 镜像（updatedAt = 周期时钟），随同一次 add/commit/push', async () => {
  const oldText = buildConfigMirrorText(makeDefaults({ model: 'old-model' }), '2026-01-01T00:00:00.000Z')
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT, [CONFIG_MIRROR_PATH]: oldText })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions({
    fs, git, configMirror: { run: async () => ({ status: 'ok', fields: makeDefaults() }) },
  }))
  assert.equal(result.ok, true, JSON.stringify(result))
  const expected = buildConfigMirrorText(FIELDS, FIXED_ISO)
  assert.equal(fs.files.get(CONFIG_MIRROR_PATH), expected)
  assert.deepEqual(result.writtenPaths, [CONFIG_MIRROR_PATH])
  assert.deepEqual(git.writes().find((call) => call[0] === 'add')[1], [CONFIG_MIRROR_PATH])
  assert.equal(git.writes().filter((call) => call[0] === 'commit').length, 1)
  assert.equal(git.writes().filter((call) => call[0] === 'push').length, 1)
})

test('CM-11 缺文件：skip 零写入；可读但字段缺失 → 发布 null 字段并提交', async () => {
  const fsSkip = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const skipped = await runV2Cycle(cycleOptions({
    fs: fsSkip, configMirror: { run: async () => ({ status: 'skip' }) },
  }))
  assert.equal(skipped.ok, true)
  assert.equal(fsSkip.files.has(CONFIG_MIRROR_PATH), false)
  assert.deepEqual(skipped.writtenPaths, [])

  const fsNull = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const nulls = await runV2Cycle(cycleOptions({
    fs: fsNull,
    configMirror: { run: async () => ({ status: 'ok', fields: { providerId: null, model: null, baseURL: null } }) },
  }))
  assert.equal(nulls.ok, true)
  assert.equal(
    fsNull.files.get(CONFIG_MIRROR_PATH),
    buildConfigMirrorText({ providerId: null, model: null, baseURL: null }, FIXED_ISO),
  )
  assert.deepEqual(nulls.writtenPaths, [CONFIG_MIRROR_PATH])
})

test('CM-12 已有镜像不是严格 schema（extra/apiKey 等）→ 重写为 canonical 并提交', async () => {
  const bad = `{"schemaVersion":1,"source":"pc-dsh","updatedAt":"${FIXED_ISO}","providerId":"dsh-opencode-go","model":"deepseek-v4.1-flash","baseURL":null,"apiKey":"${SYNTHETIC_API_KEY_VALUE}"}\n`
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT, [CONFIG_MIRROR_PATH]: bad })
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions({
    fs, git, configMirror: { run: async () => ({ status: 'ok', fields: makeDefaults() }) },
  }))
  assert.equal(result.ok, true)
  assert.equal(fs.files.get(CONFIG_MIRROR_PATH), buildConfigMirrorText(FIELDS, FIXED_ISO))
  assert.deepEqual(result.writtenPaths, [CONFIG_MIRROR_PATH])
  assert.equal(git.writes().filter((call) => call[0] === 'push').length, 1)
})

test('CM-13 阶段抛错 → 镜像跳过，时间线周期照常成功', async () => {
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const result = await runV2Cycle(cycleOptions({
    fs, configMirror: { run: async () => { throw new Error('boom') } },
  }))
  assert.equal(result.ok, true)
  assert.equal(fs.files.has(CONFIG_MIRROR_PATH), false)
  assert.deepEqual(result.writtenPaths, [])
})

test('CM-14 提交前内容闸：即使 writtenPaths 里有镜像路径，工作树内容不合法也不提交它', async () => {
  // 用真实片段语法与 FakeGit：这里用一个“已写路径但 fs.read 返回非法文本”的 MemFs，
  // 并直接走周期的提交装配。为了把非法文本留在读路径上，先让 writeTemp/rename 写入有效文本、
  // 再由测试替换正式文件字节（模拟外部篡改 / 端口异常）。
  const fs = new MemFs({ 'timeline/schema.json': FRESH_SCHEMA_TEXT })
  const originalRename = fs.rename.bind(fs)
  fs.rename = async (tmp, rel) => {
    await originalRename(tmp, rel)
    if (rel === CONFIG_MIRROR_PATH) fs.files.set(rel, '{"schemaVersion":1,"source":"pc-dsh","updatedAt":"2026-12-18T12:00:00.000Z","providerId":null,"model":null,"baseURL":null,"extra":1}\n')
  }
  const git = new FakeGit()
  const result = await runV2Cycle(cycleOptions({
    fs, git, configMirror: { run: async () => ({ status: 'ok', fields: makeDefaults() }) },
  }))
  assert.equal(result.ok, true)
  assert.deepEqual(result.writtenPaths, [])
  assert.deepEqual(git.writes(), [], '非法镜像不得进入 add/commit/push')
})

/* ============================================================ 路径与归属门禁 */

test('CM-15 路径收容：只接受字面 config/nonsecret.json；近似/穿越/devices/其它 config 拒绝', () => {
  assert.equal(isConfinedSyncPath(CONFIG_MIRROR_PATH), true)
  const rejected = [
    'config/nonsecret.json.bak', 'config/nonsecret.json/extra', 'config/other.json',
    'config', 'config/', 'config\\nonsecret.json', '/config/nonsecret.json',
    'C:/config/nonsecret.json', 'config/../config/nonsecret.json', 'config/./nonsecret.json',
    'config//nonsecret.json', 'devices/pc-a/cordis.patch.yml', 'cordis.patch.yml',
    'locations/nonsecret.json', 'config/nonsecret.JSON',
  ]
  for (const p of rejected) assert.equal(isConfinedSyncPath(p), false, p)
  // 既有路径规则不变。
  assert.equal(isConfinedSyncPath('chats/index.jsonl'), true)
  assert.equal(isConfinedSyncPath(`timeline/${DAY}/records.json`), true)
  assert.equal(isConfinedSyncPath('chats/x/meta.json'), false)
  assert.equal(isConfinedSyncPath('devices/x/y.jsonl'), false)
})

test('CM-16 归属门禁：镜像提交需提供有效内容；缺失/非法/混合越界拒绝，既有 timeline 规则不变', () => {
  const valid = buildConfigMirrorText(FIELDS, FIXED_ISO)
  const ownMirror = {
    subject: '[v2] sync 0 days', body: v2TrailerLine(), paths: [CONFIG_MIRROR_PATH],
    files: { [CONFIG_MIRROR_PATH]: valid },
  }
  assert.equal(isOursCommit(ownMirror), true)
  assert.equal(isOursCommit({ ...ownMirror, files: {} }), false, '缺内容 fail-closed')
  assert.equal(isOursCommit({ ...ownMirror, files: { [CONFIG_MIRROR_PATH]: '{"x":1}\n' } }), false)
  assert.equal(isOursCommit({ ...ownMirror, files: { [CONFIG_MIRROR_PATH]: valid.replace('"providerId":"dsh-opencode-go"', '"providerId":"bad id"') } }), false)
  assert.equal(isOursCommit({ ...ownMirror, paths: [CONFIG_MIRROR_PATH, 'config/other.json'] }), false)
  assert.equal(isOursCommit({ ...ownMirror, paths: [CONFIG_MIRROR_PATH, 'devices/x'] }), false)

  const timelineOwn = { subject: '[v2] sync 1 days', body: v2TrailerLine(), paths: [`timeline/${DAY}/records.json`] }
  assert.equal(isOursCommit(timelineOwn), true, '既有 timeline 提交不受镜像内容影响')
  const mixed = { ...ownMirror, paths: [`timeline/${DAY}/records.json`, CONFIG_MIRROR_PATH] }
  assert.equal(isOursCommit(mixed), true, 'timeline + 有效镜像可同笔提交')

  const invalidVerdict = describePendingOwnership([{ ...ownMirror, files: {} }])
  assert.equal(invalidVerdict.ours, false)
  assert.equal(invalidVerdict.verdicts[0].verdict, 'foreign')
  const outsideVerdict = describePendingOwnership([{ ...ownMirror, paths: [CONFIG_MIRROR_PATH, 'devices/x'] }])
  assert.equal(outsideVerdict.ours, false)
  assert.equal(outsideVerdict.verdicts[0].outsideScopePaths, 1)
})

/* ============================================================ 内嵌门控与生产接线 */

test('CM-17 内嵌宿主：阶段 no-op（零文件读取、返回 skip）；PC 环境正常读 cordis.patch.yml', async () => {
  const profileDir = path.join(tmpdir(), 'dsh-cm-synthetic-profile')
  const patch = fixture(linesOfProvider('dsh-opencode-go'), linesOfDefault())
  const reads = []
  const readFile = (file) => { reads.push(file); return patch }
  const embedded = createConfigMirrorPhase({
    profileDir, env: { DSH_OHOS_APP_REPO_DIR: path.join(tmpdir(), 'synthetic-app-repo') }, readFile,
  })
  assert.equal((await embedded.run()).status, 'skip')
  assert.deepEqual(reads, [], '内嵌宿主阶段不得读 profile')

  const pc = createConfigMirrorPhase({ profileDir, env: {}, readFile })
  const result = await pc.run()
  assert.equal(result.status, 'ok')
  assert.deepEqual(reads, [path.join(profileDir, 'cordis.patch.yml')])
})

test('CM-18 生产接线：bootstrap 注入 configMirror 阶段与 profileDir；index 传入 profileDir；无新定时器', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-cm-wiring-'))
  try {
    const store = new SettingsStore(statePaths(root))
    store.writeSettings({ ...defaultSettings(), repoUrl: 'https://example.test/cm-wiring.git' })
    let captured
    const runtime = new V2SyncRuntime({
      homeDir: root,
      appFilesDir: '',
      profileDir: path.join(root, 'profile-desktop'),
      cycleRunner: async (options) => {
        captured = options
        return {
          ok: true, code: 'ok', message: 'stub', days: options.days.slice(),
          applied: 0, dropped: 0, failed: 0, pending: 0, attempts: 1, conflicts: 0,
          writtenPaths: [], outbox: [],
        }
      },
    })
    await runtime.syncNow([DAY])
    assert.notEqual(captured, undefined)
    assert.equal(typeof captured.configMirror?.run, 'function', 'bootstrap 必须把镜像阶段交给周期')
    assert.equal(runtime.profileDir, path.join(root, 'profile-desktop'), '显式 profileDir 必须原样解析')
    runtime.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const bootstrapSrc = readFileSync(path.resolve(here, '../src/sync/bootstrap.ts'), 'utf8')
  assert.match(bootstrapSrc, /createConfigMirrorPhase/)
  assert.match(bootstrapSrc, /configMirror:\s*this\.createConfigMirrorPhase\(\)/)
  assert.match(bootstrapSrc, /resolveProfileDir\(/)
  const indexSrc = readFileSync(path.resolve(here, '../src/index.ts'), 'utf8')
  assert.match(indexSrc, /profileDir:\s*config\.profileDir/)
  assert.match(indexSrc, /if \(!embedded\)\s*\{\s*v2Runtime = mountV2Sync\(/)
})

test('CM-19 真实 git 端口：aheadCommits 读取镜像 blob 原文；合法专属提交判 ours，非法内容拒绝', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-cm-git-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bare = path.join(root, 'remote.git')
  const work = path.join(root, 'work')
  execFileSync('git', ['init', '--bare', '--initial-branch=main', bare], { stdio: 'ignore' })
  execFileSync('git', ['clone', '--quiet', bare, work], { stdio: 'ignore' })
  const git = (args) => execFileSync('git', args, {
    cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  git(['config', 'user.email', 'cm@localhost'])
  git(['config', 'user.name', 'cm-test'])
  writeFileSync(path.join(work, 'README.md'), 'init\n')
  git(['add', 'README.md'])
  git(['commit', '--quiet', '-m', 'init'])
  git(['push', '--quiet', 'origin', 'main'])
  git(['fetch', '--quiet', 'origin'])

  const valid = buildConfigMirrorText(FIELDS, FIXED_ISO)
  mkdirSync(path.join(work, 'config'), { recursive: true })
  writeFileSync(path.join(work, 'config', 'nonsecret.json'), valid, 'utf8')
  git(['add', '--', CONFIG_MIRROR_PATH])
  git(['commit', '--quiet', '-m', '[v2] sync 0 days', '-m', v2TrailerLine()])

  const port = new GitRepoV2Port({
    dir: work, repoUrl: bare, branch: 'main', authMode: 'https', allowLocalRepo: true, token: null,
  })
  try {
    const commits = await port.aheadCommits()
    assert.equal(commits.length, 1)
    assert.deepEqual(commits[0].paths, [CONFIG_MIRROR_PATH])
    assert.equal(commits[0].files?.[CONFIG_MIRROR_PATH], valid, 'gitPort 必须从提交树读出镜像原文')
    assert.equal(isOursCommit(commits[0]), true)
    assert.equal(describePendingOwnership(commits).ours, true)

    // 再追加一条内容非法的镜像提交：端口仍读出原文，但归属判定必须拒绝它。
    writeFileSync(path.join(work, 'config', 'nonsecret.json'), '{"schemaVersion":1}\n', 'utf8')
    git(['add', '--', CONFIG_MIRROR_PATH])
    git(['commit', '--quiet', '-m', '[v2] sync 0 days', '-m', v2TrailerLine()])
    const after = await port.aheadCommits()
    assert.equal(after.length, 2)
    const invalid = after.find((commit) => commit.files?.[CONFIG_MIRROR_PATH] !== valid)
    assert.notEqual(invalid, undefined)
    assert.equal(isOursCommit(invalid), false)
    const ownership = describePendingOwnership(after)
    assert.equal(ownership.ours, false)
    assert.equal(ownership.verdicts.some((v) => v.reason.includes('镜像文件不是严格 schema')), true)
  } finally {
    await port.dispose().catch(() => undefined)
  }
})
