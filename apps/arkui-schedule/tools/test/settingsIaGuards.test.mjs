import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  ETS_ROOT,
  readApiPage,
  readExportPage,
  readSettingsRoot,
  readSettingsSources,
  readSyncPage
} from './settingsSources.mjs';
import { countRows, rowBindingRe } from './helpers/settingsRowBinding.mjs';

/** 与 instancesEntryDedupe 同款：去块注释与整行行注释，只数可执行源码（注释里的说明不算控件/路由）。 */
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

/** 四个目的地（顺序 = 根页三行顺序）：读者来自共享助手，struct 名用于「读到真文件」 sanity。 */
const DESTINATIONS = [
  { label: '同步仓库', route: 'pages/SettingsSync', read: readSyncPage, struct: 'struct SettingsSync' },
  { label: '数据导入导出', route: 'pages/SettingsExportImport', read: readExportPage, struct: 'struct SettingsExportImport' },
  { label: '模型', route: 'pages/SettingsApi', read: readApiPage, struct: 'struct SettingsApi' }
];
const ROUTE_LITERALS = DESTINATIONS.map(({ route }) => `'${route}'`);

/**
 * 每页的动作词表：方法名 + 用户可见动作标签，都是可执行源码里的真实字面量。
 * 这些 token 才是 IA-05 的主判据（跨页独占 + 本页确实渲染）；`primary` 的 Button 字面量
 * 只作次要的 syntactic 信号，不是唯一断言——改成共享 ActionButton / 变量标签也能过主判据。
 * 单个动作的存在性另由 M-07 / M-08 / M-11、U-S5 钉住，这里钉的是「不串页」。
 */
const ACTIONS = [
  {
    name: 'SettingsSync',
    read: readSyncPage,
    primary: "Button('保存')",
    // mod-sync-silence-phase-b：三个手动同步出口已删；动作词表改为钉住仍存在的
    // 配置动作（保存方法 + 帮助弹层 + SSH 切换），不再是「空页也算过」。
    own: [
      'this.SyncMoreSheet()', 'switchToHttpsToken()',
      'SyncSection({'
    ]
  },
  {
    name: 'SettingsExportImport',
    read: readExportPage,
    primary: null,
    own: [
      'DataSection({', 'this.handleExport(request)', 'this.handlePickImportFile()', "{ text: '确认导入'"
    ]
  },
  {
    name: 'SettingsApi',
    read: readApiPage,
    primary: "Button('保存')",
    own: ['this.testAi()', 'AiSection({']
  },
];

describe('mod-settings-ia-guards：设置信息架构整体契约', () => {
  test('IA-01 根页只导航：配置控件族整族缺席（TextInput / TextArea / Password / Toggle / Slider / Checkbox / Select）', () => {
    const root = stripComments(readSettingsRoot());
    // mod-settings-cloud-no-config 第一例只钉 TextInput 缺席，settingsCopyGuard C6 只钉根页不渲染
    // section body。这里把「配置控件族」补齐，防止后人换一种控件把配置塞回根页而那两例仍绿。
    for (const control of [
      'TextInput(', 'TextArea(', 'InputType.Password',
      'Toggle(', 'Slider(', 'Checkbox(', 'Select('
    ]) {
      assert.equal(root.includes(control), false, `根页只做导航，不得出现配置控件 ${control}`);
    }
    // 正证据：根页不是被删空，而是仍有导航骨架（三行的细节由 B2-19/B2-20、C5 钉住）。
    assert.equal(countRows(root), 3, '根页仍是三行导航菜单（同步仓库 / 数据导入导出 / 模型）');
    // mod-app-instance-delete-in-row：删除入口搬到「远程实例」列表每一行后，根页**不得**再留
    // 第五行或它的路由常量——只改计数而不查残留，会让「行删了但路由/常量还在」静默过关。
    assert.equal(root.includes("title: '删除实例'"), false, '根页不得残留「删除实例」行');
    assert.equal(root.includes('ROUTE_INSTANCE_DELETE'), false, '根页不得残留已删除子页的路由常量');
    assert.match(
      root,
      /private push\(route: string\): void \{[\s\S]{0,160}router\.pushUrl\(\{ url: route \}\)/,
      '三行仍经唯一的 push() 落到 router'
    );
  });

  test('IA-05 动作词表：每个动作标识只在自己的页面出现，且每页确实渲染自己的动作（Button 计数仅次要信号）', () => {
    const codes = ACTIONS.map(({ name, read }) => [name, stripComments(read())]);

    // 主判据①（正向）：每页都必须渲染自己词表里的每个动作——空页 / 动作被整段删掉不可能通过。
    for (const { name, own } of ACTIONS) {
      const code = codes.find(([file]) => file === name)[1];
      for (const token of own) {
        assert.ok(code.includes(token), `${name} 必须渲染自己的动作「${token}」（不能变成空页）`);
      }
    }
    // 主判据②（独占）：任一动作标识只能出现在它的 owner 页，其它三个目的地都不许渲染。
    const owners = new Map();
    for (const { name, own } of ACTIONS) {
      for (const token of own) {
        owners.set(token, name);
      }
    }
    for (const [token, owner] of owners) {
      const hits = codes.filter(([, code]) => code.includes(token)).map(([name]) => name);
      assert.deepEqual(hits, [owner], `动作「${token}」只能在 ${owner} 出现，实际命中：${hits.join(', ') || '无'}`);
    }

    // 次要信号（不是主断言）：Button('…') 字面量的数量与标签与现状一致。若将来改用共享
    // ActionButton / 变量标签，只调整这一段即可，上面的动作词表判据仍然成立。
    for (const { name, primary } of ACTIONS) {
      const code = codes.find(([file]) => file === name)[1];
      const buttons = code.match(/Button\('[^']*'\)/g) ?? [];
      assert.equal(buttons.length, primary === null ? 0 : 1,
        `${name} 的 Button 字面量数量（次要信号）异常：${buttons.length}`);
      if (primary !== null) {
        assert.ok(buttons.includes(primary), `${name} 的 Button 标签（次要信号）异常`);
      }
    }
    // 说明：同步页的次要动作是「更多」弹层里的 查看状态 / 测试连接 / 重试（M-07 已钉），
    // 仓库里并没有「重试同步」这个字面量；这里钉的是源码中真实存在的那组动作词。
  });

  test('IA-06 三目的地之间无横跳：没有 pushUrl 到另一设置页，真页面只 router.back()', () => {
    for (const { label, read } of DESTINATIONS) {
      const code = stripComments(read());
      assert.equal(/router\.pushUrl\(/.test(code), false, `${label} 页不得有横向 pushUrl（返回只用 back）`);
      for (const literal of ROUTE_LITERALS) {
        assert.equal(code.includes(literal), false, `${label} 页不得引用另一设置目的地路由 ${literal}`);
      }
    }
    // 三个真页面自带 PageLayout.onBack → router.back()；U-S5 已钉「不得再 push pages/Settings」。
    for (const label of ['同步仓库', '数据导入导出', '模型']) {
      const code = stripComments(DESTINATIONS.find((d) => d.label === label).read());
      assert.match(code, /router\.back\(\)/, `${label} 页返回必须走 router.back()`);
    }
  });

  test('IA-07 根页不声明锚点机制：无 GroupAnchorBar / GroupAnchorChip / measureGroup / scrollTo', () => {
    const root = stripComments(readSettingsRoot());
    // 本例只证明「被路由的根页不声明任何锚点机制」，**不**证明 chip↔行一致性：
    for (const token of ['GroupAnchorBar', 'GroupAnchorChip', 'measureGroup', 'scrollTo(']) {
      assert.equal(root.includes(token), false, `根页不得声明锚点机制 ${token}`);
    }
    // 正证据：被检查的确实是三行导航菜单，不是一个恰好为空的文件（非空 sanity 另见 IA-08）。
    // 「根页不得残留删除实例行」的缺席钉在 IA-01（同一根页，不重复），这里只校正行数。
    assert.equal(countRows(root), 3, '根页仍是三行导航菜单，不是空文件');
  });

  test('IA-08 读者读到真实字节：每个页面源码非空且 struct 名正确（改名 / 截断不能静默过关）', () => {
    for (const { label, read, struct } of DESTINATIONS) {
      const source = read();
      assert.equal(typeof source, 'string', `${label} 的读者必须返回字符串`);
      assert.ok(source.trim().length > 100, `${label} 的读者返回空或过短源码`);
      assert.ok(source.includes(struct), `${label} 的读者没读到 ${struct}（文件可能被改名/换内容）`);
    }
    // mod-app-instance-delete-in-row：第五个目的地（删除实例）已随文件删除。缺席要**显式**钉住，
    // 不能只是把 loop 从 5 条缩到 4 条：四个保留目的地的活代码里都不得再引用那条路由
    //（注释里说明历史可以，所以先剥注释再查）。
    for (const { label, read } of DESTINATIONS) {
      assert.equal(stripComments(read()).includes('pages/SettingsInstances'), false,
        `${label} 页不得再引用已删除的 pages/SettingsInstances`);
    }
    const root = readSettingsRoot();
    assert.ok(root.includes('struct Settings {'), 'readSettingsRoot() 必须读到三行菜单根页');
    const sources = readSettingsSources();
    assert.ok(sources.includes('struct SettingsSync') && sources.includes('struct SettingsApi'),
      'readSettingsSources() 必须并入真子页源码');
    // 两份清单也必须是真实可读的 JSON（登记的具体路由由 C7 钉，这里只保证字节来源可靠）。
    for (const manifest of [
      join(ETS_ROOT, '..', 'resources', 'base', 'profile', 'main_pages.json'),
      join(ETS_ROOT, '..', '..', 'harmony', 'resources', 'base', 'profile', 'main_pages.json')
    ]) {
      const json = JSON.parse(readFileSync(manifest, 'utf8'));
      assert.ok(Array.isArray(json.src) && json.src.length >= 5, `${manifest} 必须是真实页面清单`);
    }
  });
});
