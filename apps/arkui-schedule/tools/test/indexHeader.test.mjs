import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const etsDir = join(here, '..', '..', 'entry', 'src', 'main', 'ets');
// S3：日程契约锚点已从 fallback 路由 pages/Index.ets 移到真 body 所在的日程面板。
const pagePath = join(etsDir, 'pages', 'panes', 'SchedulePane.ets');
const source = readFileSync(pagePath, 'utf8');
const HOME = readFileSync(join(etsDir, 'pages', 'Home.ets'), 'utf8');
const stripNotes = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HOME_CODE = stripNotes(HOME);
const INDEX_ETS = readFileSync(join(etsDir, 'pages', 'Index.ets'), 'utf8');
const INDEX_ETS_CODE = stripNotes(INDEX_ETS);
/** 去掉注释后的「代码」视图（注释里可以解释为什么删，不算违规）。 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
/** 取某个成员（`@Builder` / 普通方法）的定义体：两空格缩进的 `name(` 到下一个两空格收尾。 */
function memberBody(name) {
  const match = new RegExp(`\\n  (?:private |static |async |protected )*${name}\\(`).exec(code);
  assert.ok(match !== null, `找不到 ${name} 的定义`);
  const start = match.index;
  const end = code.indexOf('\n  }\n', start);
  return end > 0 ? code.slice(start, end + 5) : code.slice(start);
}

/** `build()` 里 `PageLayout({ ... })` 的属性区（不含尾随闭包内容）。 */
function pageLayoutProps() {
  const start = code.indexOf('PageLayout({');
  assert.notEqual(start, -1, 'build() 必须渲染 PageLayout');
  const end = code.indexOf('}) {', start);
  assert.ok(end > start, '找不到 PageLayout 的尾随闭包起点');
  return code.slice(start, end);
}

// S4：原「首页页头」四例保留，重标为「日程面板契约」。S3 落盘后把 pagePath 指向
// 日程 pane 的 body 源文件即可；断言逐字不变，覆盖不降级。
describe('日程面板契约（S3 已迁入 SchedulePane.ets）：AI 汇总图标入口已删除', () => {
  test('源码里不再出现「✨ AI 汇总」文案与页头 handler 标识', () => {
    // 全文（含注释）断言：连解释性注释里也不要留着这个入口的名字，防止被误恢复
    for (const banned of ['✨ AI 汇总', '✨ 生成中…', 'headerActionOne', 'onHeaderActionOne', 'onHeaderSummaryAction']) {
      assert.equal(source.includes(banned), false, `SchedulePane.ets 不得再出现「${banned}」`);
    }
    // 也没有改名后残留的页头 AI 入口（例如 aiPanelOpen / openAiPanelFromHeader 之类）
    assert.equal(/openAiPanel(?:FromHeader|OnHeader)/.test(code), false, '不得有页头专用的 AI 面板 opener');
  });

  test('日程页头只提供设置入口', () =>
  {
    const head = pageLayoutProps();
    assert.match(head, /title: this\.pageTitle\(\)/, '页头标题仍走 pageTitle()');
    assert.match(head, /subtitle: this\.subtitleText\(\)/, '页头副标题仍走 subtitleText()');
    assert.match(head, /headerActionTwo: '⚙ 设置'/);
    assert.match(head, /onHeaderActionTwo:[\s\S]*?router\.pushUrl\(\{ url: 'pages\/Settings' \}\)/);
    assert.equal((code.match(/'pages\/Settings'/g) ?? []).length, 1);
    for (const leaked of ['✨', 'AI', 'aiBusy', 'AiPanel', 'openAiPanel', 'headerActionOne']) {
      assert.equal(head.includes(leaked), false, `PageLayout 属性区不得包含「${leaked}」`);
    }
    // 「今天」由标题函数给出（左侧语义不变）
    assert.match(code, /return this\.selectedDate === localDateKey\(new Date\(\)\) \? '今天' : '日程';/);
  });

  test('列表第一项仍是 AI 汇总块：summaryStore 读取/生成调用都在，且排在列表之前', () => {
    for (const builder of ['CompactBody', 'WideBody']) {
      const body = memberBody(builder);
      const cardAt = body.indexOf('this.SummaryCard()');
      const listAt = body.indexOf('this.RefreshableList()');
      assert.ok(cardAt >= 0, `${builder} 必须渲染汇总块`);
      assert.ok(listAt > cardAt, `${builder} 的汇总块必须在列表之前（列表第一项）`);
    }
    assert.equal((code.match(/this\.SummaryCard\(\)/g) ?? []).length, 2, '单列与双栏各渲染一次汇总块');
    // 数据源仍在：读 = summaryStore.read，生成 = summaryStore.generate
    assert.match(code, /summaryStore\.read\(this\.selectedDate, this\.spaceId\)/, '汇总必须从 summaryStore 读取');
    assert.match(code, /summaryStore\.generate\(/, '生成必须走 summaryStore（失败不覆盖旧文件）');
    assert.match(code, /今日 AI 汇总/, '块标题文案仍在');
    // A 批（`docs/STATE-UI.md` §5）把「生成今日汇总」那一行改成空态：
    // 标题 + 说明 + 「生成汇总」动作（空态必须带下一步，不能再是一行可点文字）。
    assert.match(code, /actionLabel: '生成汇总'/, '块内「生成汇总」入口仍在（页头入口删除后这是唯一 AI 汇总入口）');
    // 生成入口不止一个：空态生成 / 失败态重试 / 有汇总态「AI 汇总」（幂等再生成），三处仍都调 generate。
    const card = memberBody('SummaryCard');
    const generateCalls = (card.match(/this\.generateSummary\(\)/g) ?? []).length;
    assert.ok(generateCalls >= 3, `汇总块内应有生成/重试/有汇总态三个入口，实际 ${generateCalls} 处`);
    // mod-ai-summarize-label（old→new，收紧）：旧文案把有汇总态钉成「重新生成」，现在钉成「AI 汇总」。
    // 真 body（SchedulePane.ets）与 fallback（Index.ets）两个日程源码都做全文禁用词绝迹 + 块内正向钉标签，
    // 避免只改 fallback 而用户实际看到的面板仍显示旧标签。上面的三入口与 actionLabel 断言原样保留。
    assert.match(card, /label: '更新汇总'/, '已有汇总时提供更新入口');
    assert.equal(/重新生成/.test(source), false, 'SchedulePane.ets 全文（含注释与停止等待文案）不得出现「重新生成」');
    assert.equal(/重新生成/.test(code), false, 'SchedulePane.ets 代码视图不得出现「重新生成」');
    const idxCardAt = INDEX_ETS_CODE.indexOf('SummaryCard() {');
    assert.ok(idxCardAt >= 0, 'Index.ets 必须保留 SummaryCard 汇总块');
    const idxCardEnd = INDEX_ETS_CODE.indexOf('\n  }\n', idxCardAt);
    assert.ok(idxCardEnd > idxCardAt, 'Index.ets 的 SummaryCard 必须能定位到定义末尾');
    const idxCard = INDEX_ETS_CODE.slice(idxCardAt, idxCardEnd + 5);
    assert.match(idxCard, /label: 'AI 汇总'/, '有汇总态动作标签必须是「AI 汇总」（幂等，不再显示「重新生成」）');
    assert.equal(/重新生成/.test(idxCard), false, '有汇总态渲染出的 action label 不得出现「重新生成」');
    assert.equal(/重新生成/.test(INDEX_ETS), false, 'Index.ets 全文（含注释与停止等待文案）不得出现「重新生成」');
    const idxGenerateCalls = (idxCard.match(/this\.generateSummary\(\)/g) ?? []).length;
    assert.ok(idxGenerateCalls >= 3, `Index.ets 汇总块内应有生成/重试/有汇总态三个入口，实际 ${idxGenerateCalls} 处`);
  });

  test('AiPanel 仍保留（列表项逐条 AI 操作），但只能由结果面板的「重选」触发', () => {
    assert.match(code, /AiPanel\(\) \{/, '逐条勾选的候选面板 builder 必须还在');
    const calls = code.match(/this\.openAiPanel\(\)/g) ?? [];
    assert.equal(calls.length, 1, 'openAiPanel 只能有 1 个调用点（结果面板的「重选」）');
    assert.ok(memberBody('AiResultPanel').includes('this.openAiPanel()'), '「重选」必须来自 AiResultPanel');
    // 汇总块能打开结果面板（查看全部 / 点标题与要点），链路上不经过页头
    assert.match(memberBody('SummaryCard'), /this\.aiResultVisible = true;/, '汇总块必须能打开结果面板');
    assert.equal(pageLayoutProps().includes('aiResultVisible'), false, '页头不得再直接开结果面板');
  });
});
describe('首页布局', () =>
{
  test('H-3 旧页头 AI 图标标识在外壳里绝迹（负向断言不删，换锚点）', () => {
    for (const banned of ['✨ AI 汇总', '✨ 生成中…', 'headerActionOne', 'onHeaderActionOne',
      'onHeaderSummaryAction', 'AiPanel', 'openAiPanel', 'pageTitle()', 'subtitleText()', 'MoreSheet']) {
      assert.equal(HOME.includes(banned), false, `Home.ets 不得出现「${banned}」`);
    }
    assert.equal(/✨/.test(HOME), false, '外壳不应残留 ✨ 图标');
  });

  test('H-4 外壳不复制日程面板的 tab / 汇总 / 列表逻辑（旧断言保留在日程契约里）', () => {
    for (const scheduleOnly of ['今日', '未完成', 'summaryStore', 'RecordList(', 'ModeTabs(', '✨ 今日汇总']) {
      assert.equal(HOME.includes(scheduleOnly), false, `「${scheduleOnly}」属于日程面板，不得出现在外壳`);
    }
    // 反向证明旧断言没有被 drop：日程契约四例仍钉在原锚点上（设置动作那条已正向改为「无」）。
    assert.match(source, /this\.SummaryCard\(\)/);
    assert.match(source, /AiPanel\(\) \{/);
  });
  test('H-7 全局下拉只有一处 typed 失败渲染面（SyncStatusRow），外壳不复制状态行', () => {
    const row = memberBody('SyncStatusRow');
    assert.match(row, /Text\(this\.syncStatus\.text\)/, '状态行是唯一 typed 失败渲染点');
    assert.match(row, /this\.syncStatus\.state === 'failed'/);
    // 外壳只有全局 Refresh 容器与转圈状态，没有第二处状态行 / 失败文案
    assert.equal(/SyncStatusRow|失败：\$\{|失败：$/.test(HOME_CODE), false,
      'Home 不得复制状态行或拼第二处 typed 失败文案');
    assert.equal(/promptAction|showToast/.test(source.slice(
      source.indexOf('private async onPullRefresh(): Promise<void> {'),
      source.indexOf('private async retrySync(): Promise<void> {'))), false,
      '面板下拉路径零 toast');
    // 状态行仍在竖屏与横屏两栏各一处（p0a syncWiring 62b 的同一契约）
    for (const builder of ['CompactBody', 'WideBody']) {
      assert.match(memberBody(builder), /this\.SyncStatusRow\(\)/, `${builder} 仍渲染同一状态行`);
    }
  });
});
