import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgDir = path.resolve(here, '..')

function readLocale(lang) {
  return JSON.parse(readFileSync(path.join(pkgDir, 'locale', `${lang}.json`), 'utf8'))
}

const en = readLocale('en')
const zh = readLocale('zh')

/**
 * 从 src/client.js 里取出内置的 zh/en 字典字面量（浏览器半侧必须与 locale JSON 一致，
 * 否则 host 注册的 key 与客户端兜底文案会漂移）。用括号配平扫描而不是正则，避免被字符串里的
 * `{` / `}` 干扰。
 */
function readClientDicts() {
  const source = readFileSync(path.join(pkgDir, 'src', 'client.js'), 'utf8')
  const pick = (name) => {
    const start = source.indexOf(`const ${name} = {`)
    assert.ok(start >= 0, `src/client.js 里找不到 const ${name} = {`)
    const open = source.indexOf('{', start)
    let depth = 0
    let i = open
    let inString = false
    let quote = ''
    for (; i < source.length; i += 1) {
      const ch = source[i]
      if (inString) {
        if (ch === '\\') {
          i += 1
          continue
        }
        if (ch === quote) inString = false
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = true
        quote = ch
        continue
      }
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          i += 1
          break
        }
      }
    }
    const literal = source.slice(open, i)
    // 只解析本文件自己的字面量（无外部可执行内容），用 Function 读回对象。
    return new Function(`return (${literal})`)()
  }
  return { zh: pick('zh'), en: pick('en') }
}

test('en/zh locale key sets are identical', () => {
  const a = Object.keys(en).sort()
  const b = Object.keys(zh).sort()
  assert.deepEqual(a, b, 'en 与 zh 的 key 集合必须完全一致')
})

test('locale exposes meta.title/description/detail', () => {
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    for (const key of ['meta.title', 'meta.description', 'meta.detail']) {
      assert.equal(typeof dict[key], 'string', `${lang} 缺少 ${key}`)
      assert.ok(dict[key].length > 0, `${lang}.${key} 不能为空`)
    }
  }
})

test('meta.detail 必须是真实存在的包内 Markdown 文档路径（不是说明文本）', () => {
  // DSH 插件详情页把 meta.detail 当文件路径读取：写成多行说明文本会显示加载失败，
  // 而不是回退到 README（见 dsh-doc references/plugin-details.md）。
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    const detail = dict['meta.detail']
    assert.match(detail, /^docs\/[A-Za-z0-9._-]+\.md$/, `${lang}.meta.detail 必须是 docs/*.md 路径，实际：${detail}`)
    assert.ok(!/[\r\n]/.test(detail), `${lang}.meta.detail 不能含换行`)
    assert.ok(existsSync(path.join(pkgDir, detail)), `${lang}.meta.detail 指向的文件必须存在：${detail}`)
  }
  assert.equal(en['meta.detail'], 'docs/DETAIL.md')
  assert.equal(zh['meta.detail'], 'docs/DETAIL.zh.md')
})

test('meta.description 是单行短文案（详情页展示用）', () => {
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    const description = dict['meta.description']
    assert.ok(!/[\r\n]/.test(description), `${lang}.meta.description 不能含换行`)
    assert.ok(description.length <= 200, `${lang}.meta.description 不得超过 200 字符，实际 ${description.length}`)
    assert.ok(!/^(TODO|待补充|template)/i.test(description), `${lang}.meta.description 不能是模板文案`)
  }
})

test('every UI string is non-empty', () => {
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    for (const [key, value] of Object.entries(dict)) {
      assert.equal(typeof value, 'string', `${lang}.${key} 必须是字符串`)
      assert.ok(value.trim().length > 0, `${lang}.${key} 不能为空`)
    }
  }
})

test('shipped 面板的文案 key 双份都在；dormant 旧面板文案已删除', () => {
  // retarget（mod-plugin-dormant-panel-removal）：原断言钉的是 dormant SettingsPanel 的
  // status.reachable / status.unreachable / status.unprobed / apply.fileSha / apply.blockSha，
  // 它们随旧面板一起删除。这里改钉 shipped DotsPanel 真正解析的文案 key（更强：逐条存在且非空）。
  const shippedKeys = [
    'meta.title', 'meta.description', 'meta.detail', 'panel.title', 'group.sync', 'group.remote',
    'error.badResponse', 'error.unknown',
    'lean.repo.url', 'lean.repo.token', 'lean.actions.save',
    'lean.remote.qr.show', 'lean.remote.copy', 'lean.remote.generate', 'lean.remote.selfcheck',
    'lean.remote.autostarted', 'lean.remote.accepting', 'lean.remote.listener-failed',
    // retarget（mod-plugin-remote-live-connections）：面板从历史审计改为「当前连接」，
    // 下面三行是新增的逐行文案 key，逐条点名而不是靠计数放行。
    'lean.remote.live.since', 'lean.remote.live.watching', 'lean.remote.live.more',
    'lean.status.failed', 'lean.status.synced', 'lean.status.never',
    // b24/R3+R7：最新 v2 结论失败的专用行，逐条点名（失败压过陈旧成功的唯一文案）。
    'lean.status.v2failed',
    // R2-1：持久化成功只报时间戳（`lean.status.synced` 字面保留给 live-ok，不删）。
    'lean.status.lastSynced',
    // retarget（mod-plugin-chat-export-auto）：常驻诚实声明与三条失败/部分发布文案，
    // 逐条点名（不靠计数代替），改名会当场失败。
    'lean.chatExport.honesty', 'lean.chatExport.scope', 'lean.chatExport.paused',
    'lean.chatExport.partial', 'lean.chatExport.skipped',
    // b40 / mod-chat-declaration：声明采纳的逐码文案（一行一个冻结原因）。
    // 逐条点名而不是靠计数：改一个 key 名会当场失败，等于钉住客户端码表与 locale 的对应。
    'lean.chatAdopt.presetUnknown', 'lean.chatAdopt.presetInvalid', 'lean.chatAdopt.presetMismatch',
    'lean.chatAdopt.hostInternal', 'lean.chatAdopt.idUnusable', 'lean.chatAdopt.idConflict',
    'lean.chatAdopt.idTaken', 'lean.chatAdopt.createFailed', 'lean.chatAdopt.hostUnavailable',
    'lean.chatAdopt.declarationInvalid', 'lean.chatAdopt.titleNotApplied',
    // b50 / mod-plugin-chat-prompt-delivery：待发消息投递的逐码文案（一行一个冻结原因）。
    // 与上面同样逐条点名：改名会当场失败，等于钉住客户端码表与 locale 的对应。
    // b50 修复 P2-2：新增第八个码 `E_PROMPT_QUEUE_UNREADABLE` 的文案 → 逐条点名。
    'lean.chatPrompt.invalid', 'lean.chatPrompt.sessionNotReady', 'lean.chatPrompt.sessionUnknown',
    'lean.chatPrompt.sessionNotAllowed', 'lean.chatPrompt.agentBusy',
    'lean.chatPrompt.deliveryFailed', 'lean.chatPrompt.ledgerFailed', 'lean.chatPrompt.queueUnreadable',
    // b66 Stage-1：对端只读会话页的 23 个 key（无工具行，故不含 peer.tool.*）。逐条点名：
    // 改名会当场失败，等于钉住客户端 peer.* 引用与 locale 的对应。
    'peer.title', 'peer.loading', 'peer.empty', 'peer.emptyHint', 'peer.unavailable',
    'peer.localCopy', 'peer.refresh', 'peer.back', 'peer.retry', 'peer.continueOnOwner',
    'peer.missing', 'peer.noMessages', 'peer.owner.pc', 'peer.owner.tablet', 'peer.preset.chat', 'peer.preset.dots',
    'peer.messages', 'peer.updated', 'peer.workspace', 'peer.role.user', 'peer.role.assistant',
    'peer.error', 'peer.integrity', 'peer.tooLarge',
    // b68 Stage-2：双来源对端页 —— 平板 owner 标签、同名冲突徽标、平板端继续说明。
    'peer.collision', 'peer.continueOnTablet',
    // b69 mod-plugin-dots-mode：会话模式徽标（官方对话 / Dots 模式）与 Dots 会话标记文案。
    'peer.mode.official', 'peer.mode.dots',
    // b73 mod-plugin-embedded-readonly：内嵌宿主设置页只读面板（标题 + 三行归属说明 + note）。
    'embedded.title', 'embedded.models', 'embedded.repo', 'embedded.remote', 'embedded.note'
  ]
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    for (const key of shippedKeys) {
      assert.equal(typeof dict[key], 'string', `${lang} 缺少 shipped key ${key}`)
      assert.ok(dict[key].trim().length > 0, `${lang}.${key} 不能为空`)
    }
    for (const dead of ['status.unprobed', 'actions.test', 'actions.push', 'actions.preview', 'error.retry']) {
      assert.equal(Object.hasOwn(dict, dead), false, `${lang} 不得复活 dormant 文案 key ${dead}`)
    }
  }
  // 246 个 dormant-only key 已删除：324 -> 78；mod-plugin-remote-hints-mode-keyed 新增 5 个
  // 按方式唯一的提示 key（auto/tailscale/lan/ipv6/fallback）→ 83；
  // mod-plugin-remote-autostart 新增 1 个 `lean.remote.autostarted`（自动恢复那一句）→ 84；
  // mod-plugin-remote-accepting-surface 新增 1 个 `lean.remote.accepting`
  // （活真相那一句「正在接受连接（{addr}）」，带一个 `{addr}` 占位符）→ 85。
  // mod-plugin-dispose-hygiene-residuals 新增 1 个 `lean.remote.listener-failed`
  // （监听在启动后死掉那一句，带 `{code}` 与 `{message}` 两个占位符）→ 86；
  // retarget（mod-plugin-remote-live-connections，locale.test.mjs:138）：新增
  // `lean.remote.live.since`（已连接 {n} 分钟）、`lean.remote.live.watching`（正在查看）、
  // `lean.remote.live.more`（还有 {n} 个）三个逐行文案 key → **89**；
  // retarget（mod-plugin-chat-export-auto，locale.test.mjs:144）：新增诚实声明
  // `lean.chatExport.honesty`、范围声明 `lean.chatExport.scope`
  // 与暂停 / 部分发布 / 跳过不完整会话三条文案 → **94**；
  // b24/R3+R7：新增 `lean.status.v2failed`（同步未完成：<typed 原因 + 下一步>）→ **95**。
  // R2-1：新增 `lean.status.lastSynced`（上次同步 {stamp} / Last synced {stamp}）→ **96**。
  // b40 / mod-chat-declaration：新增 `lean.chatAdopt.*` 11 条逐码文案（10 条失败/说明 +
  // 评审补的 `presetMismatch`）→ **107**。
  // b50 / mod-plugin-chat-prompt-delivery：新增 `lean.chatPrompt.*` 7 条逐码文案
  // （与 §5 的七个冻结码一一对应）→ **114**。
  // b50 修复 P2-2：新增第八条 `lean.chatPrompt.queueUnreadable`（`E_PROMPT_QUEUE_UNREADABLE`）→ **115**。
  // b66 Stage-1：新增 `peer.*` 23 个只读对端会话页 key（无工具行，故不含 `peer.tool.*`）→ **138**。
  // b68 Stage-2：双来源对端页新增 `peer.owner.tablet`（平板端 owner 标签）、
  // `peer.collision`（同名冲突徽标）、`peer.continueOnTablet`（平板端继续说明）→ **141**。
  // b69 mod-plugin-dots-mode：新增会话模式徽标 `peer.mode.official` / `peer.mode.dots` → **143**。
  // b73 mod-plugin-embedded-readonly：新增内嵌只读面板 5 条（`embedded.title` / `.models` /
  // `.repo` / `.remote` / `.note`）→ **148**。
  // 精确计数同时阻止整批复活与误删；新 key 还必须在上面逐条点名，改名会当场失败。
  assert.equal(Object.keys(en).length, 148, `locale 应恰好 148 个 shipped key，实际 ${Object.keys(en).length}`)
  // b66 Stage-1：对端页占位符 key 必须带占位符并中英各自翻译。
  for (const [key, placeholder] of [
    ['peer.messages', '{n}'], ['peer.updated', '{stamp}'], ['peer.workspace', '{name}'],
    ['peer.error', '{code}']
  ]) {
    for (const [lang, dict] of [['en', en], ['zh', zh]]) {
      assert.ok(dict[key].includes(placeholder), `${lang}.${key} 必须含 ${placeholder} 占位符`)
    }
    assert.notEqual(en[key], zh[key], `${key} 中英文案必须各自翻译，不许照抄`)
  }
  // 对端页散句必须中英各自翻译；不可用态必须明确说「不可用 / unavailable」（绝不伪造列表）。
  for (const key of ['peer.title', 'peer.empty', 'peer.emptyHint', 'peer.unavailable', 'peer.localCopy',
    'peer.refresh', 'peer.back', 'peer.retry', 'peer.continueOnOwner', 'peer.continueOnTablet', 'peer.missing',
    'peer.noMessages', 'peer.owner.pc', 'peer.owner.tablet', 'peer.collision',
    'peer.mode.official', 'peer.mode.dots',
    'peer.role.user', 'peer.role.assistant', 'peer.integrity', 'peer.tooLarge']) {
    assert.notEqual(en[key], zh[key], `${key} 中英文案必须各自翻译，不许照抄`)
  }
  assert.match(zh['peer.unavailable'], /不可用/, '不可用态必须明说「不可用」')
  assert.match(en['peer.unavailable'], /[Uu]navailable/, 'en 不可用态必须明说 unavailable')
  // retarget（b69 mod-plugin-dots-mode）：并入「本地 DSH」后页面标题改为同步会话（PC + 平板来源）。
  assert.equal(zh['peer.title'], '同步会话')
  assert.equal(en['peer.title'], 'Sync sessions')
  // b69：模式徽标精确字面（官方对话 / Dots 模式）。
  assert.equal(zh['peer.mode.official'], '官方对话')
  assert.equal(en['peer.mode.official'], 'Official chat')
  assert.equal(zh['peer.mode.dots'], 'Dots 模式')
  assert.equal(en['peer.mode.dots'], 'Dots mode')
  // b68 Stage-2：owner 标签必须是「电脑端 / 平板端」（en PC / Tablet）。
  assert.equal(zh['peer.owner.pc'], '电脑端')
  assert.equal(en['peer.owner.pc'], 'PC')
  assert.equal(zh['peer.owner.tablet'], '平板端')
  assert.equal(en['peer.owner.tablet'], 'Tablet')
  assert.match(zh['peer.collision'], /同名/)
  assert.match(en['peer.collision'], /Same id/i)
  // retarget（b69 mod-plugin-dots-mode）：preset 显示名跟随产品改名（官方对话 / Dots 模式），key 保留。
  assert.equal(zh['peer.preset.chat'], '官方对话')
  assert.equal(en['peer.preset.chat'], 'Official chat')
  assert.equal(zh['peer.preset.dots'], 'Dots 模式')
  assert.equal(en['peer.preset.dots'], 'Dots mode')
  // b50：投递那 8 条与采纳那 11 条同一条纪律——都要带 `{code}` 占位符、都要中英各自翻译。
  for (const key of [
    'lean.chatPrompt.invalid', 'lean.chatPrompt.sessionNotReady', 'lean.chatPrompt.sessionUnknown',
    'lean.chatPrompt.sessionNotAllowed', 'lean.chatPrompt.agentBusy',
    'lean.chatPrompt.deliveryFailed', 'lean.chatPrompt.ledgerFailed', 'lean.chatPrompt.queueUnreadable'
  ]) {
    for (const [lang, dict] of [['en', en], ['zh', zh]]) {
      assert.ok(dict[key].includes('{code}'), `${lang}.${key} 必须含 {code} 占位符`)
    }
    assert.notEqual(en[key], zh[key], `${key} 中英文案必须各自翻译，不许照抄`)
  }
  // b40：逐码文案必须带 `{code}` 占位符（否则面板那一行只说"失败了"，看不出是哪个原因），
  // 并且中英各自翻译（照抄英文算没做）。
  for (const key of [
    'lean.chatAdopt.presetUnknown', 'lean.chatAdopt.presetInvalid', 'lean.chatAdopt.presetMismatch',
    'lean.chatAdopt.hostInternal', 'lean.chatAdopt.idUnusable', 'lean.chatAdopt.idConflict',
    'lean.chatAdopt.idTaken', 'lean.chatAdopt.createFailed', 'lean.chatAdopt.hostUnavailable',
    'lean.chatAdopt.declarationInvalid', 'lean.chatAdopt.titleNotApplied'
  ]) {
    for (const [lang, dict] of [['en', en], ['zh', zh]]) {
      assert.ok(dict[key].includes('{code}'), `${lang}.${key} 必须含 {code} 占位符`)
    }
    assert.notEqual(en[key], zh[key], `${key} 中英文案必须各自翻译，不许照抄`)
  }
  // 点名（不靠计数代替）：这一句两边都必须真的有翻译，照抄英文也算没做。
  assert.equal(typeof en['lean.remote.autostarted'], 'string')
  assert.equal(typeof zh['lean.remote.autostarted'], 'string')
  assert.notEqual(en['lean.remote.autostarted'], zh['lean.remote.autostarted'], '中英文案必须各自翻译，不许照抄')
  // 活真相那一句：除了"两边都有"，还必须真的带 `{addr}` 占位符——写成固定文案就等于
  // 只说"在接"而不说"在哪个地址端口上接"，面板那一行的意义就没了。
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    assert.equal(typeof dict['lean.remote.accepting'], 'string', `${lang} 缺少 lean.remote.accepting`)
    assert.ok(dict['lean.remote.accepting'].includes('{addr}'), `${lang}.lean.remote.accepting 必须含 {addr} 占位符`)
  }
  assert.notEqual(en['lean.remote.accepting'], zh['lean.remote.accepting'], '中英文案必须各自翻译，不许照抄')
  // 监听失败那一句（mod-plugin-dispose-hygiene-residuals item 1）：必须同时带 typed code 与原因
  // （错误行只说"失败了"而不给 code，运维无法把面板与日志对上），并且必须给下一步动作。
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    assert.equal(typeof dict['lean.remote.listener-failed'], 'string', `${lang} 缺少 lean.remote.listener-failed`)
    assert.ok(dict['lean.remote.listener-failed'].includes('{code}'), `${lang}.lean.remote.listener-failed 必须含 {code} 占位符`)
    assert.ok(dict['lean.remote.listener-failed'].includes('{message}'), `${lang}.lean.remote.listener-failed 必须含 {message} 占位符`)
    assert.match(dict['lean.remote.listener-failed'], /接受连接|accepting connections/i, `${lang} 必须把下一步（停止/重新开始）说清楚`)
  }
  assert.notEqual(en['lean.remote.listener-failed'], zh['lean.remote.listener-failed'], '中英文案必须各自翻译，不许照抄')
  for (const key of ['lean.remote.live.since', 'lean.remote.live.watching', 'lean.remote.live.more']) {
    for (const [lang, dict] of [['en', en], ['zh', zh]]) {
      assert.equal(typeof dict[key], 'string', `${lang} 缺少当前连接文案 key ${key}`)
      assert.ok(dict[key].trim().length > 0, `${lang}.${key} 不能为空`)
    }
    assert.notEqual(en[key], zh[key], `${key} 中英文案必须各自翻译`)
  }
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    assert.ok(dict['lean.remote.live.since'].includes('{n}'), `${lang}.lean.remote.live.since 必须含 {n} 占位符`)
    assert.ok(dict['lean.remote.live.more'].includes('{n}'), `${lang}.lean.remote.live.more 必须含 {n} 占位符`)
  }
  // R2-1：持久化时间戳声明必须带 {stamp} 占位符、中英各自翻译；
  // 精确钉住中英字面，防止退回「已同步」当前态声明或照抄英文。
  for (const [lang, dict] of [['en', en], ['zh', zh]]) {
    assert.ok(dict['lean.status.lastSynced'].includes('{stamp}'), `${lang}.lean.status.lastSynced 必须含 {stamp} 占位符`)
    assert.ok(!dict['lean.status.lastSynced'].includes('已同步'), `${lang}.lean.status.lastSynced 不得宣称当前「已同步」`)
  }
  assert.equal(zh['lean.status.lastSynced'], '上次同步 {stamp}')
  assert.equal(en['lean.status.lastSynced'], 'Last synced {stamp}')
  assert.notEqual(en['lean.status.lastSynced'], zh['lean.status.lastSynced'], '中英文案必须各自翻译，不许照抄')
  assert.equal(zh['lean.remote.audit.title'], '当前连接', '标题必须是「当前连接」，旧历史文案不得复活')
  assert.equal(zh['lean.remote.audit.empty'], '当前没有设备连接', '空态必须是「当前没有设备连接」')
})

test('src/client.js 内置字典与 locale JSON 完全一致（key 与文案）', () => {
  const client = readClientDicts()
  for (const lang of ['en', 'zh']) {
    const json = lang === 'en' ? en : zh
    assert.deepEqual(Object.keys(client[lang]).sort(), Object.keys(json).sort(), `client.js ${lang} 的 key 集合必须与 locale/${lang}.json 一致`)
    for (const key of Object.keys(json)) {
      assert.equal(client[lang][key], json[key], `client.js ${lang}.${key} 必须与 locale/${lang}.json 逐字一致`)
    }
  }
})
