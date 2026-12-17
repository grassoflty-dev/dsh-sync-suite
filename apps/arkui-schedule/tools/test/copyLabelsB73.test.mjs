// b73 app-copy label guard（Lead 批准口径：本机 DSH / 在电脑上新建会话 / 同步会话 / 设置根页「模型」）。
//
// 只钉用户可见文案与活动入口，不改内部 id / 模型（localDsh、cloud/chat、ROUTE_API、apiSummary 等都保留）。
// 1. 活动源码（main + harmony 的 .ets/.ts，除 legacy `pages/Index.ets`）不得残留旧文案：
//    本地 DSH / 打开本地 DSH / 云端对话 / 新建电脑端会话 / API 配置 / 电脑端会话 / 新建云端对话；
// 2. 新标签逐字钉住：ShellRail + LocalDshPane + LocalHost（本机 DSH）、ChatCreateSheet + Chats + LocalDshPane
//    （在电脑上新建会话）、Chats 页头（同步会话）、Settings 根页 + SettingsApi 页头（模型），内层
//    `本机 DSH 模型` / `AI 汇总` 名称不变；
// 3. legacy `pages/Index.ets` 仍是注册的 fallback 路由但对用户不可达（入口 loadContent 是 pages/Home，
//    活动代码零引用），其中旧双格条文案原样保留，不顺手改。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, readEts, relToEts, stripComments } from './helpers/etsSource.mjs';

const LEGACY_INDEX = 'main/ets/pages/Index.ets';

/** 从 entry/src 读一份文件。 */
const read = (rel) => readEts(rel);

/** 全部活动源码（main + harmony，.ets/.ts），排除 legacy Index.ets。 */
function activeSources() {
  const files = [
    ...listFiles(join(ETS_ROOT, 'main'), ['.ets', '.ts']),
    ...listFiles(join(ETS_ROOT, 'harmony'), ['.ets', '.ts'])
  ];
  return files
    .map((file) => ({ file: file.replace(/\\/g, '/'), rel: relToEts(file) }))
    .filter(({ rel }) => rel !== LEGACY_INDEX);
}

const OLD_LABELS = [
  '本地 DSH',
  '打开本地 DSH',
  '云端对话',
  '新建电脑端会话',
  'API 配置',
  '电脑端会话',
  '新建云端对话',
  '纯云端对话',
  '与 dots 对话'
];

describe('b73 文案改名：本机 DSH / 在电脑上新建会话 / 同步会话 / 模型', () => {
  test('CP-01 活动源码（main + harmony）不得残留旧文案；legacy Index.ets 单列', () => {
    const sources = activeSources();
    assert.ok(sources.length > 100, `扫描集合必须覆盖全部活动源码（实测 ${sources.length}）`);
    const violations = [];
    for (const { file, rel } of sources) {
      const raw = readFileSync(file, 'utf8');
      for (const old of OLD_LABELS) {
        if (raw.includes(old)) {
          violations.push(`${rel} [${old}]`);
        }
      }
    }
    assert.deepEqual(violations, [],
      `活动源码不得残留旧文案（含注释；共 ${violations.length} 处）：\n${violations.join('\n')}`);
  });

  test('CP-02 新标签逐字钉住：rail / 面板 / 弹层 / Chats / Settings / SettingsApi / LocalHost', () => {
    const rail = read('main/ets/components/shell/ShellRail.ets');
    assert.match(rail, /label: '本机 DSH'/, 'ShellRail 分段标签必须是「本机 DSH」');
    assert.equal(rail.includes("label: '本地 DSH'"), false, 'ShellRail 不得保留旧标签');
    assert.match(rail, /label: '日程'/);
    assert.match(rail, /label: '远程 DSH'/);

    const pane = read('main/ets/pages/panes/LocalDshPane.ets');
    assert.equal((pane.match(/Text\('本机 DSH'\)/g) ?? []).length, 1, 'LocalDshPane 标题逐字为「本机 DSH」（一处）');
    assert.equal((pane.match(/label: '打开本机 DSH'/g) ?? []).length, 1, '入口按钮逐字为「打开本机 DSH」（一处）');
    assert.equal((pane.match(/label: '在电脑上新建会话'/g) ?? []).length, 1,
      '新建入口按钮逐字为「在电脑上新建会话」（一处）');
    assert.match(pane, /Text\('同步会话（只读）'\)/, '只读列表标题保持「同步会话（只读）」');
    assert.match(pane, /const EMPTY_LOCAL_DSH_TITLE: string = '还没有同步会话';/);
    assert.ok(pane.includes('本页「在电脑上新建会话」'), '空态事实句引用新按钮名「在电脑上新建会话」');
    assert.ok(pane.includes('`打开本机 DSH 失败：'), '打开失败提示同步改名「打开本机 DSH 失败」');

    const host = read('harmony/ets/pages/LocalHost.ets');
    assert.equal((host.match(/Text\('本机 DSH'\)/g) ?? []).length, 2,
      'LocalHost 进度态 / 失败态标题都为「本机 DSH」');
    assert.equal(host.includes("Text('本地 DSH')"), false, 'LocalHost 不得保留旧标题');

    const sheet = read('main/ets/components/ChatCreateSheet.ets');
    assert.match(sheet, /const SHEET_TITLE: string = '在电脑上新建会话';/,
      'ChatCreateSheet 标题逐字为「在电脑上新建会话」');
    assert.equal(sheet.includes('新建电脑端会话'), false, '弹层不得保留旧标题');

    const chats = read('main/ets/pages/Chats.ets');
    assert.match(chats, /title: '同步会话'/, 'Chats 页头标题必须是「同步会话」');
    assert.equal(chats.includes("title: '云端对话'"), false, 'Chats 页头不得保留旧标题');
    assert.equal((chats.match(/label: '在电脑上新建会话'/g) ?? []).length, 1,
      'Chats 新建按钮逐字为「在电脑上新建会话」（一处）');
    assert.ok(chats.includes("const EMPTY_CLOUD_DETAIL: string =\n  '先在设置里配置仓库；本页「在电脑上新建会话」可选「官方对话」"),
      '官方对话空态引用新按钮名');
    assert.ok(chats.includes("'Dots 模式会话也可以在本页「在电脑上新建会话」（在新建弹层里选「Dots 模式」）"),
      'Dots 模式空态引用新按钮名');

    const detail = read('main/ets/pages/ChatDetail.ets');
    assert.ok(detail.includes("this.errorText = '会话 ID 缺失：请从同步会话列表重新进入';"),
      'ChatDetail 缺 id 的提示改称「同步会话列表」');
    assert.equal(detail.includes('云端对话'), false, 'ChatDetail 不得残留「云端对话」');

    const settings = read('main/ets/pages/Settings.ets');
    assert.equal((settings.match(/title: '模型'/g) ?? []).length, 1, '设置根页第四行标题为「模型」（一处）');
    assert.match(settings, /title: '同步仓库'/);
    assert.match(settings, /title: '远程实例'/);
    assert.match(settings, /title: '数据导入导出'/);
    assert.equal((settings.match(/MenuSummaryRow\(\{/g) ?? []).length, 4, '设置根页仍恰好四行');
    assert.equal(settings.includes("title: 'API 配置'"), false, '设置根页不得保留旧标题');

    const api = read('main/ets/pages/SettingsApi.ets');
    assert.equal((api.match(/title: '模型'/g) ?? []).length, 1, '模型子页页头标题为「模型」（一处）');
    assert.ok(api.includes("title: '本机 DSH 模型'"), '内层「本机 DSH 模型」行名保持');
    assert.ok(api.includes('AiSection({'), '模型页仍装配 AiSection 正文');
    assert.equal(api.includes('API 配置'), false, '模型页不得保留旧标题');
    const ai = read('main/ets/components/settings/AiSection.ets');
    assert.ok(ai.includes("Text('AI 汇总')"), '内层「AI 汇总」名称保持');
  });

  test('CP-03 legacy pages/Index.ets：旧双格条文案原样保留，但对用户不可达（入口是 pages/Home、活动代码零引用）', () => {
    // 注册：main_pages 仍登记 pages/Home 与 legacy pages/Index（fallback 路由，不删）。
    const pages = read('main/resources/base/profile/main_pages.json');
    assert.ok(pages.includes('"pages/Home"'), '入口页 pages/Home 必须登记');
    assert.ok(pages.includes('"pages/Index"'), 'legacy pages/Index 仍作为 fallback 路由登记');

    // 真实入口：EntryAbility 只 loadContent pages/Home，不加载 pages/Index。
    const entry = read('main/ets/entryability/EntryAbility.ets');
    assert.ok(entry.includes("windowStage.loadContent('pages/Home'"), '应用入口仍是 pages/Home');
    assert.equal(/loadContent\(\s*'pages\/Index'/.test(stripComments(entry)), false,
      'EntryAbility 不得加载 legacy pages/Index');

    // 活动代码（剥注释）零引用 pages/Index：既没有 import 也没有路由跳转。
    const refs = [];
    for (const { file, rel } of activeSources()) {
      const code = stripComments(readFileSync(file, 'utf8'));
      if (code.includes('pages/Index')) {
        refs.push(rel);
      }
    }
    assert.deepEqual(refs, [], `活动代码不得引用 legacy pages/Index：\n${refs.join('\n')}`);

    // legacy 文件仍在，旧文案只允许留在这里（用户不可达）。
    const legacy = read(LEGACY_INDEX);
    assert.ok(legacy.includes("label: '纯云端对话'"), 'legacy Index.ets 的旧双格条文案原样保留');
    assert.ok(legacy.includes("label: '与 dots 对话'"), 'legacy Index.ets 的旧双格条文案原样保留');
  });
});
