// 结构断言：**防「文本匹配抓得住出现、抓不住是否被用」**。
//
// 由来：A2 拆分把 `pages/Settings.ets` 的五个功能组搬进 `components/settings/*.ets` 之后，
// 原先的静态守卫都改成「在页面 + 五个 section 的合并源码里 grep」。合并源码里文本当然都在，
// 于是下面三种坏法一条都抓不到：
//   a. `@State` 字段声明了、只在方法里赋值，**界面上没有任何一处读它**（死状态）；
//   b. 校验类字段（`xxxIssue` / `xxxError` / `xxxWarning`）记进汇总，**没有渲染调用点**（幽灵报错）；
//   c. 页面把某个 prop 名字拼错 / 干脆忘了传，组件永远走默认值（数据在拆分处断掉）。
// 这三条都不是「文本在不在」的问题，是「结构连不连得上」的问题，所以单独一组断言盯着，
// 判据来自 `helpers/structureGuards.mjs`（`build()` / `@Builder` 区间 + 读写计数 + 双向装配）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { APP_ROOT, relToEts, stripComments } from './helpers/etsSource.mjs';
import { requireOverlayRestored } from './guard.mjs';
import {
  collectIssueFields,
  collectStateFields,
  componentFiles,
  declaredMembers,
  fieldUsage,
  fieldsWithoutRenderSite,
  hasRenderSite,
  passedKeys,
  propWiringViolations,
  structNameOf,
  unreadStateFields,
  wiringViolations
} from './helpers/structureGuards.mjs';

// 构建期 overlay 生效时，本文件的结构扫描结论无意义 → 硬失败（不跳过、不自动 restore）。
requireOverlayRestored('structureGuards.test.mjs');

// mod-settings-root（old→new）：section 装配点随实现从 pages/Settings.ets 搬到组件宿主，
// 断言（少传 / 多传都报）不变，只换锚点文件；根页现在是四行菜单，不再装配 section。
const PAGE_SETTINGS = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'components', 'settings', 'SettingsHost.ets');
// mod-settings-sync-page（old→new）：同步正文的真装配点在 pages/SettingsSync.ets，
// 不再由 SettingsHost 装配 SyncSection。断言跟着代码换锚点，双向对齐强度不变。
const PAGE_SYNC = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'pages', 'SettingsSync.ets');
// mod-settings-export-page（old→new）：数据正文的真装配点在 pages/SettingsExportImport.ets，
// 不再由 SettingsHost 装配 DataSection。断言跟着代码换锚点，双向对齐强度不变。
const PAGE_EXPORT = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'pages', 'SettingsExportImport.ets');
// mod-settings-api-page（old→new）：AI 正文的真装配点从 SettingsHost 换到 pages/SettingsApi.ets，
// 断言跟着代码换锚点，双向对齐强度不变。
const PAGE_API = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'pages', 'SettingsApi.ets');
// S4 外壳真值：装配（Home ↔ ShellRail）+ 两份页面清单登记。
const PAGE_HOME = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'pages', 'Home.ets');
const SHELL_RAIL = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'components', 'shell', 'ShellRail.ets');
const ENTRY_ABILITY = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'entryability', 'EntryAbility.ets');
const PANE_FILES = ['SchedulePane', 'InstancesPane', 'LocalDshPane']
  .map((name) => join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'pages', 'panes', `${name}.ets`));
const HOME_CODE = stripComments(readFileSync(PAGE_HOME, 'utf8'));
const RAIL_CODE = stripComments(readFileSync(SHELL_RAIL, 'utf8'));
const MAIN_PAGES = JSON.parse(readFileSync(join(APP_ROOT, 'entry', 'src', 'main', 'resources', 'base', 'profile', 'main_pages.json'), 'utf8'));
const HARMONY_PAGES = JSON.parse(readFileSync(join(APP_ROOT, 'entry', 'src', 'harmony', 'resources', 'base', 'profile', 'main_pages.json'), 'utf8'));
// mod-settings-sync-page / mod-settings-export-page / mod-settings-api-page：SyncSection /
// DataSection / AiSection 从宿主装配集合移出，分别改由三个真页面单独装配；
// 本宿主只剩 AboutSection 一个装配点。
const SECTION_FILES = [
  // RemoteSection.ets 随 mod-settings-remote-dedupe 删除（配置统一在 pages/Instances）
  'components/settings/AboutSection.ets'
].map((relative) => join(APP_ROOT, 'entry', 'src', 'main', 'ets', ...relative.split('/')));
const SYNC_SECTION_FILE = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'components', 'settings', 'SyncSection.ets');
const DATA_SECTION_FILE = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'components', 'settings', 'DataSection.ets');
const AI_SECTION_FILE = join(APP_ROOT, 'entry', 'src', 'main', 'ets', 'components', 'settings', 'AiSection.ets');

/**
 * 「只被写、从未被读」的 `@State` 白名单——**逐条写理由**。
 *
 * 这两条都是「只被 PageLayout 的 onBreakpointChange 布局回调写入」的半个断点字段：
 * 页面真正参与布局的是同一次回调里的另一个字段（Index 读 `contentWidth` 算栏宽、
 * SchedulePane 依 `contentWidth` 决定主从），留下来的这个既没有渲染影响，也不拦保存。
 * mod-settings-root 后 SettingsHost 的两个半断点字段已删除，不再需要白名单条目。
 * 之所以不直接删：回调签名 `(breakpoint, widthVp)` 是 PageLayout 定的，删一个字段要动
 * 组件的对外契约，属于另一件事；这里先用白名单把「新出现的死状态」挡住。
 */
const STATE_READ_ALLOWLIST = [
  {
    file: 'main/ets/pages/Index.ets',
    field: 'breakpoint',
    reason: '只由 PageLayout.onBreakpointChange 写入；Index 的栏宽分支读 contentWidth，breakpoint 暂无消费者'
  },
  // mod-settings-root：SettingsHost 的 `breakpoint` / `contentWidth` 随旧断点骨架一起删除
  //（子页只有一层 Scroll、没有消费者），原来给 contentWidth 的白名单条目也一并移除，
  // 不留过期白名单。下表只剩 Index 与 SchedulePane 两个真实半断点字段。
  {
    file: 'main/ets/pages/panes/SchedulePane.ets',
    field: 'breakpoint',
    reason: 'S3 从 Index 逐字迁入：同理由只由 PageLayout.onBreakpointChange 写入；主从分支读 contentWidth，breakpoint 暂无消费者'
  }
];

describe('结构断言：@State 至少被读一次 / issue 必须有渲染落点', () => {
  test('死状态：pages/*.ets 与 components/**/*.ets 里每个 @State 至少被读一次', (t) => {
    const files = componentFiles();
    assert.ok(files.length >= 20, `扫描文件太少（${files.length}），说明目录写错了`);
    const { violations, fields } = unreadStateFields(files, STATE_READ_ALLOWLIST);
    t.diagnostic(`扫描 ${files.length} 个文件 / ${fields.length} 个 @State / 白名单 ${STATE_READ_ALLOWLIST.length} 条`);
    assert.deepEqual(
      violations.map((item) => `${item.file}:${item.line} ${item.field} —— ${item.reason}`),
      [],
      '死状态：@State 只写不读（要么补渲染，要么删掉，要么进白名单并写理由）'
    );
  });

  // mod-settings-root（old→new，不是放宽）：旧自测拿 SettingsHost.contentWidth 当样本；
  // 该字段随旧断点骨架删除后，改用 Index.breakpoint（同类型「只写不读」字段）验证检查器有效性。
  test('死状态检查不会漏：临时把 Index.breakpoint 从白名单里去掉必须被抓住（自测）', () => {
    const { violations } = unreadStateFields(componentFiles(), STATE_READ_ALLOWLIST.filter((item) => !(item.file.endsWith('pages/Index.ets') && item.field === 'breakpoint')));
    assert.deepEqual(
      violations.map((item) => `${item.file} ${item.field}`),
      ['main/ets/pages/Index.ets breakpoint'],
      '去掉白名单条目后必须只剩这一条死状态，否则检查本身失效了'
    );
  });

  test('可见落点：校验类字段必须出现在 build()/@Builder 里（不是只声明）', (t) => {
    const files = componentFiles();
    const { violations, fields } = fieldsWithoutRenderSite(files);
    t.diagnostic(`校验类字段 ${fields.length} 个（@State+@Prop），全部要求有渲染调用点`);
    assert.deepEqual(
      violations.map((item) => `${item.file}:${item.line} ${item.field} —— ${item.reason}`),
      [],
      '幽灵报错：issue 字段没有渲染落点'
    );
    // 覆盖率下限：Settings 的 3 个内联错误（repoUrlError / tokenError / aiBaseUrlError；
    // branchError 随 mod-settings-lean、aiModelError 随 mod-ai-drop-advanced、
    // deviceIdError / authorError / gitUsernameError 随 mod-settings-sync-min 删除）
    // + 2 个警告（identityWarning / attachmentWarning）
    // + 页面侧同类字段（lastSyncError / remoteUrlError）都要被扫到；删除控件后下限同步减。
    // mod-settings-root（old→new）：锚点从 pages/Settings.ets 换到实现宿主，字段集合与下限不变。
    // mod-settings-sync-page / mod-settings-export-page（old→new，不是放宽）：repoUrlError /
    // tokenError / identityWarning / attachmentWarning / lastSyncError 随同步正文迁到
    // pages/SettingsSync，aiBaseUrlError 随 mod-settings-api-page 迁到 pages/SettingsApi；
    // 数据页没有任何校验类字段，宿主亦不再持有字段错误态。
    // 断言范围改为「宿主 + 同步页 + 数据页」并集，原来 6 个字段一个不少，下限不降。
    const settingsFields = collectIssueFields(files).filter((item) =>
      item.file.startsWith('main/ets/components/settings/SettingsHost.ets') ||
      item.file.startsWith('main/ets/pages/SettingsSync.ets') ||
      item.file.startsWith('main/ets/pages/SettingsExportImport.ets') ||
      item.file.startsWith('main/ets/pages/SettingsApi.ets'));
    // 6 = 3 内联错误（repoUrlError / tokenError / aiBaseUrlError）+ 2 警告 + lastSyncError
    // mod-settings-api-page（old→new，不是放宽）：aiBaseUrlError 随 AI 正文从宿主迁到
    // pages/SettingsApi，断言范围改为「宿主 + 同步页 + 数据页 + API 页」并集，6 个字段一个不少。
    assert.ok(settingsFields.length >= 6, `Settings 的校验类字段只剩 ${settingsFields.length} 个，检查范围疑似缩了`);
  });

  test('装配对齐：页面传给各 section 的 props 与组件声明双向一致', (t) => {
    // mod-settings-sync-page / mod-settings-export-page（old→new，不是放宽）：SyncSection 与
    // DataSection 的装配点从 SettingsHost 换到各自真页面；Ai/About 仍在宿主。三条断言各自
    // 双向对齐，覆盖的组件集合不变（少传 = 永远默认值，多传 = 名字拼错）。
    const hostViolations = propWiringViolations(PAGE_SETTINGS, SECTION_FILES);
    const syncViolations = propWiringViolations(PAGE_SYNC, [SYNC_SECTION_FILE]);
    const dataViolations = propWiringViolations(PAGE_EXPORT, [DATA_SECTION_FILE]);
    const apiViolations = propWiringViolations(PAGE_API, [AI_SECTION_FILE]);
    const violations = hostViolations.concat(syncViolations, dataViolations, apiViolations);
    t.diagnostic(`宿主装配点 ${SECTION_FILES.length} 个 + 同步页 1 个 + 数据页 1 个 + API 页 1 个`);
    assert.deepEqual(
      violations.map((item) => `${item.file} —— ${item.reason}`),
      [],
      'section 装配断了（少传 = 永远默认值，多传 = 名字拼错被静默忽略）'
    );
  });

  test('helper 自测：读写判定 / 声明解析 / 装配 key 解析（纯文本用例）', () => {
    const sample = [
      'struct Demo {',
      '  @State label: string = "";',
      '  @State count: number = 0;',
      '  save() {',
      '    this.label = "a";',
      '    this.count = 1;',
      '    this.count += 1;',
      '  }',
      '  @Builder Row() {',
      '    Text(this.label)',
      '  }',
      '}'
    ].join('\n');
    assert.deepEqual(fieldUsage(sample, 'label'), { reads: 1, writes: 1, total: 2 }, '读一次写一次');
    assert.deepEqual(fieldUsage(sample, 'count'), { reads: 0, writes: 2, total: 2 }, '`+=` 也算写');
    assert.deepEqual(
      fieldUsage('if (this.count == 1) {}', 'count'),
      { reads: 1, writes: 0, total: 1 },
      '`==` 是读，不是写'
    );
    assert.deepEqual(
      declaredMembers('  @Prop a: string = "";\n  onChange: (v: string) => void;\n  build() {\n  }\n').map((m) => m.name),
      ['a', 'onChange'],
      '声明解析要能认出回调函数成员'
    );
    const call = 'FooSection({\n      a: this.a,\n      b: this.b,\n      onChange: (v: string): void => {\n        this.a = v;\n      }\n    })';
    assert.deepEqual(passedKeys(call, 'FooSection'), ['a', 'b', 'onChange'], '装配 key 只取顶层缩进，不把回调体里的字段算进来');
    assert.equal(passedKeys(call, 'Missing'), null, '找不到调用点返回 null');
  });

  test('helper 自测：可见落点要「作为值」出现，只在条件里读不算（幽灵报错）', () => {
    const ghost = [
      'struct Demo {',
      "  @State deviceIdError: string = '';",
      '  build() {',
      '    if (this.deviceIdError.length > 0) {',
      "      Text('')",
      '    }',
      '  }',
      '}'
    ].join('\n');
    assert.equal(hasRenderSite(ghost, 'deviceIdError'), false, '只在 if 条件里读 = 界面上没有红字，必须判为没有落点');

    const rendered = ghost.replace("      Text('')", '      this.ErrorText(this.deviceIdError)');
    assert.equal(hasRenderSite(rendered, 'deviceIdError'), true, '作为参数传给 ErrorText 才是真落点');

    const templated = ghost.replace("      Text('')", '      Text(`${this.deviceIdError}`)');
    assert.equal(hasRenderSite(templated, 'deviceIdError'), true, '模板插值也算渲染');

    const outsideBuild = ghost.replace('  build() {', '  helper() {\n    this.ErrorText(this.deviceIdError);\n  }\n  build() {');
    assert.equal(hasRenderSite(outsideBuild, 'deviceIdError'), false, '只在普通方法里传给 ErrorText，不在渲染树里');
  });

  test('helper 自测：装配少传 / 多传都要报（拆分处断线）', () => {
    const section = [
      'export struct FooSection {',
      "  @Prop token: string = '';",
      "  @Prop tokenError: string = '';",
      '  onChangeToken: (v: string) => void;',
      '  build() {',
      '  }',
      '}'
    ].join('\n');
    const pageMissing = 'FooSection({\n      token: this.token,\n      onChangeToken: (v: string): void => {}\n    })';
    const missing = wiringViolations(pageMissing, 'FooSection', section).map((item) => item.reason);
    assert.deepEqual(
      missing,
      ['页面没给 FooSection.tokenError 传值（组件只会用默认值，拆分后数据断了）'],
      `少传必须报出来：\n${missing.join('\n')}`
    );

    const pageExtra = pageMissing.replace('      token: this.token,', '      token: this.token,\n      tokenErr: this.tokenError,');
    const extra = wiringViolations(pageExtra, 'FooSection', section).map((item) => item.reason);
    assert.deepEqual(
      extra,
      [
        '页面没给 FooSection.tokenError 传值（组件只会用默认值，拆分后数据断了）',
        '页面给 FooSection 传了未声明的 tokenErr（拼错名字会被静默忽略）'
      ],
      `拼错名字必须报出来：\n${extra.join('\n')}`
    );

    assert.deepEqual(wiringViolations('nothing here', 'FooSection', section), [
      { reason: '页面里找不到 FooSection({ … }) 调用点（组件没被挂上）' }
    ]);
  });

  test('白名单过期要报错（防止只增不减）', () => {
    // mod-settings-root（old→new）：deviceId 随实现搬到组件宿主，假白名单的文件锚点跟着改；
    // 自测意图不变（一条「字段现在会被读」+ 一条「字段不存在」）。
    const stale = [
      { file: 'main/ets/components/settings/SettingsHost.ets', field: 'deviceId', reason: 'fake：这个字段其实会被读' },
      { file: 'main/ets/components/settings/SettingsHost.ets', field: 'noSuchField', reason: 'fake：这个字段不存在' }
    ];
    const { violations } = unreadStateFields(componentFiles(), stale);
    const messages = violations.map((item) => `${item.field}: ${item.reason}`);
    assert.ok(messages.includes('deviceId: 白名单条目已过期（字段现在会被读了），请删掉'), `应报「字段现在会被读」：\n${messages.join('\n')}`);
    assert.ok(messages.includes('noSuchField: 白名单条目已过期（源码里没有这个 @State），请删掉'), `应报「字段不存在」：\n${messages.join('\n')}`);
  });

  test('collectStateFields 覆盖到页面与组件（不是只扫一个文件；S4 追加外壳两文件）', () => {
    const fields = collectStateFields(componentFiles());
    const files = new Set(fields.map((item) => item.file));
    assert.ok(files.has('main/ets/pages/Settings.ets'), '必须扫到 Settings 四行根页');
    // mod-settings-root：实现宿主搬到 components/settings，必须一并进死状态扫描范围。
    assert.ok(files.has('main/ets/components/settings/SettingsHost.ets'), '必须扫到 SettingsHost 实现宿主');
    assert.ok(files.has('main/ets/pages/Index.ets'), '必须扫到 Index 页面');
    // S4：新增的两个文件必须进扫描范围（否则外壳的 @State 死状态检查等于没跑）。
    assert.ok(files.has('main/ets/pages/Home.ets'), '必须扫到新的外壳页 Home.ets');
    assert.ok(files.has('main/ets/components/shell/ShellRail.ets'), '必须扫到 ShellRail.ets');
    // mod-settings-export-page：真页面也必须进死状态扫描，否则它的 @State 等于没检查。
    assert.ok(files.has('main/ets/pages/SettingsExportImport.ets'), '必须扫到数据真页面 SettingsExportImport.ets');
    assert.ok(files.has('main/ets/pages/SettingsApi.ets'), '必须扫到 API 真页面 SettingsApi.ets（AI @State 的死状态检查不能漏）');
    // mod-app-instance-delete-in-row（old→new，retarget 不削弱）：删除子页
    // `pages/SettingsInstances.ets` 已随实现删除，删除状态（@State deletePendingId / deletePlan /
    // showDeleteSheet / deleteBusy / deleteHint）随动作搬到 `pages/panes/InstancesPane.ets`。
    // 因此旧断言「必须扫到删除子页」改成「删除状态必须逐个被 collectStateFields 收到」：
    // 光「文件在扫描集里」不证明这五个字段进了同一套死状态纪律，逐个查字段才是等价的强度。
    const paneStates = fields
      .filter((item) => item.file === 'main/ets/pages/panes/InstancesPane.ets')
      .map((item) => item.field);
    assert.ok(paneStates.length >= 15,
      `InstancesPane 的 @State 只收到 ${paneStates.length} 个，扫描集可能漏了它`);
    for (const field of ['deletePendingId', 'deletePlan', 'showDeleteSheet', 'deleteBusy', 'deleteHint']) {
      assert.ok(paneStates.includes(field),
        `InstancesPane.${field} 必须进死状态扫描（删除状态同样受「@State 至少被读一次」约束）`);
    }
    assert.ok(fields.length > 100, `@State 总数 ${fields.length} 明显偏少`);
    // S3：面板下沉到 pages/panes/，必须全部进扫描文件集（b69 起旧 CloudChatPane / DotsPane 合并为
    // LocalDshPane；合并面板的 @State 同样受上方 unreadStateFields 检查）。
    const scanned = new Set(componentFiles().map((file) => relToEts(file)));
    for (const pane of ['SchedulePane', 'InstancesPane', 'LocalDshPane']) {
      assert.ok(scanned.has(`main/ets/pages/panes/${pane}.ets`), `必须扫到面板 ${pane}.ets`);
    }
    for (const gone of ['CloudChatPane', 'DotsPane']) {
      assert.equal(scanned.has(`main/ets/pages/panes/${gone}.ets`), false,
        `已合并删除的旧面板 ${gone}.ets 不得留在扫描树里`);
    }
  });
});

// ---------------------------------------------------------------- 外壳装配（S4 新增）
//
// 旧断言 → 新断言（都不是削弱）：
//   · 「页面传给五个 section 的 props 双向一致」→ SG-S1：Home 两处 ShellRail 装配的四个 props 双向齐全；
//   · 「@State 扫描覆盖 Index/Settings」→ 上方同一条用例扩展为 +Home/+ShellRail；
//   · 「结构守卫只管组件内部」→ SG-S2/SG-S3：把页面清单登记与四节/齿轮结构纳入结构检查。
describe('结构断言：外壳装配（Home ↔ ShellRail）', () => {
  test('SG-S1 两处 ShellRail 装配的四个 props 双向齐全（宽屏常驻轨 + compact 抽屉轨）', () => {
    const calls = [...HOME_CODE.matchAll(/ShellRail\(\{/g)];
    assert.equal(calls.length, 2, '常驻轨与抽屉轨各一处装配，缺一即某断点无导航');
    const expected = ['compact', 'onOpenSettings', 'onSelect', 'section'].sort();
    for (const call of calls) {
      const keys = passedKeys(HOME_CODE.slice(call.index), 'ShellRail');
      assert.ok(keys !== null, 'ShellRail 装配点必须有属性区');
      assert.deepEqual([...keys].sort(), expected, '少传 = 永远默认值，多传 = 拼错被静默忽略');
    }
    // 组件侧四个对外成员必须在（内部 @State 不算对外契约）。
    for (const member of ['@Prop section:', '@Prop compact:', 'onSelect:', 'onOpenSettings:']) {
      assert.ok(RAIL_CODE.includes(member), `ShellRail 缺少对外成员 ${member}`);
    }
  });

  test('SG-S2 外壳登记进两份页面清单（main 12 页，harmony 15 页为超集）', () => {
    assert.ok(MAIN_PAGES.src.includes('pages/Home'), 'main main_pages.json 缺少 pages/Home');
    assert.ok(HARMONY_PAGES.src.includes('pages/Home'), 'harmony main_pages.json 缺少 pages/Home');
    // 旧断言 main 9 → 12（+ 三个设置子页；mod-app-instance-delete-in-row 删掉删除实例子页后
    // 由 13 回到 12）；页数与 validate-app 的 pages 计数必须一致，四个设置路由逐个钉住，
    // harmony 必须是真超集；b64 P1a harmony 再 +LocalHost 页 → 14；b65 再 +LocalProvider 页 → 15（main 仍 12）。
    assert.equal(MAIN_PAGES.src.length, 12, 'main 清单应为 12 页（与 validate-app 的 pages 12 一致）');
    assert.equal(HARMONY_PAGES.src.length, 15,
      'harmony 清单应为 15 页（main 12 + Handwriting + LocalHost + LocalProvider）');
    assert.ok(HARMONY_PAGES.src.includes('pages/LocalHost'), 'harmony 清单缺少 pages/LocalHost');
    assert.ok(HARMONY_PAGES.src.includes('pages/LocalProvider'), 'harmony 清单缺少 pages/LocalProvider');
    assert.equal(new Set(MAIN_PAGES.src).size, MAIN_PAGES.src.length, 'main 清单不得重复');
    for (const route of [
      'pages/Settings', 'pages/SettingsSync', 'pages/SettingsExportImport',
      'pages/SettingsApi'
    ]) {
      assert.ok(MAIN_PAGES.src.includes(route), `main 清单缺少 ${route}`);
      assert.ok(HARMONY_PAGES.src.includes(route), `harmony 清单缺少 ${route}`);
    }
    // mod-app-instance-delete-in-row：删掉的子页必须**显式**不在任何一份清单里——
    // 只把页数 13→12 不会发现「清单还留着一条指向已删除 .ets 的路由」（那会让打包后点进去崩溃）。
    assert.equal(MAIN_PAGES.src.includes('pages/SettingsInstances'), false,
      'main 清单不得残留已删除的 pages/SettingsInstances');
    assert.equal(HARMONY_PAGES.src.includes('pages/SettingsInstances'), false,
      'harmony 清单不得残留已删除的 pages/SettingsInstances');
    for (const entry of MAIN_PAGES.src) {
      assert.ok(HARMONY_PAGES.src.includes(entry), `harmony 清单必须是 main 的超集，缺少 ${entry}`);
    }
  });

  test('SG-S3 三节平级顺序表 + 齿轮行与回调装配，齿轮不是第四个 section', () => {
    const order = /SHELL_SECTION_ORDER: ShellSectionInfo\[\] = \[([\s\S]*?)\];/.exec(RAIL_CODE);
    assert.ok(order, '必须存在 SHELL_SECTION_ORDER 顺序表');
    const ids = [...order[1].matchAll(/SHELL_INFO_([A-Z_]+)/g)].map((match) => match[1]);
    assert.deepEqual(ids, ['LOCAL_DSH', 'SCHEDULE', 'INSTANCES'],
      '顺序固定为 localDsh / schedule / instances（b69 合并后三节）');
    assert.match(RAIL_CODE, /export type ShellSection = 'localDsh' \| 'schedule' \| 'instances';/,
      'ShellSection 只允许三个合法 id，旧 dots / cloudChat 必须绝迹');
    const build = RAIL_CODE.slice(RAIL_CODE.indexOf('  build() {'));
    assert.match(build, /ForEach\(SHELL_SECTION_ORDER,[\s\S]{0,140}this\.SectionRow\(info\)/, '三节共用一个顺序表');
    assert.equal((build.match(/this\.SectionRow\(/g) ?? []).length, 1, '不手写第四个节行');
    assert.match(build, /Divider\(\)[\s\S]{0,200}this\.SettingsRow\(\)/, '齿轮行在分隔线之后');
    const settingsRow = RAIL_CODE.slice(RAIL_CODE.indexOf('  SettingsRow() {'));
    assert.match(settingsRow, /\.onClick\(\(\) => \{\s*\n\s*this\.onOpenSettings\(\);/, '齿轮只发 onOpenSettings');
    assert.match(HOME_CODE, /onOpenSettings: \(\): void => \{\s*\n\s*this\.openSettings\(\);/, '父页接住齿轮事件');
    const fired = RAIL_CODE.match(/this\.onOpenSettings\(\)/g) ?? [];
    assert.equal(fired.length, 1, 'rail 只在齿轮行 onClick 发一次事件，不得自行跳页或重复触发');
    assert.equal(/SHELL_SECTION_DOTS|SHELL_SECTION_CLOUD_CHAT/.test(HOME_CODE + RAIL_CODE), false,
      '旧 section 常量不得残留');
  });

  test('SG-S4 三面板的 id / active props 与 Home 的三处装配双向齐全', () => {
    assert.equal(PANE_FILES.length, 3, '三个面板文件必须齐全（b69 合并后旧两 chat 面板 → LocalDshPane）');
    const calls = [...HOME_CODE.matchAll(/\b(?:LocalDsh|Schedule|Instances)Pane\(\{/g)];
    assert.equal(calls.length, 3, 'Home 必须装配三个面板（不卸载）');
    for (const file of PANE_FILES) {
      const code = stripComments(readFileSync(file, 'utf8'));
      const name = structNameOf(file);
      assert.ok(name.length > 0, `${file} 必须导出一个 struct`);
      assert.match(code, /@Prop deepLinkId: string/, `${name} 缺少深链 id prop`);
      assert.match(code, /@Prop active: boolean/, `${name} 缺少保活 active prop`);
      const at = HOME_CODE.indexOf(`${name}({`);
      assert.ok(at >= 0, `Home 没有装配 ${name}`);
      const keys = passedKeys(HOME_CODE.slice(at), name);
      assert.ok(keys !== null, `${name} 装配点必须有属性区`);
      // mod-home-list-instant-refresh：日程面板多一个 showTick（Home.onPageShow 的 show 信号）。
      // mod-app-instance-delete-in-settings：InstancesPane 多一个 showTick（删实例返回首页后重读）。
      // mod-home-global-refresh：b69 合并后只有一个同步会话面板 LocalDshPane，接收单个 globalRefreshTick；
      // 日程因状态行最后重读再多一个 statusRefreshTick。旧 key 全部保留，只补新增项（更严）。
      const expected = name === 'SchedulePane'
        ? ['active', 'deepLinkId', 'globalRefreshTick', 'showTick', 'statusRefreshTick']
        : name === 'LocalDshPane'
          ? ['active', 'deepLinkId', 'globalRefreshTick']
          : ['active', 'deepLinkId', 'showTick'];
      assert.deepEqual([...keys].sort(), expected, '少传 = 保活/深链/即时刷新断线；多传 = 名字拼错被静默忽略');
      if (name === 'SchedulePane') {
        assert.match(code, /@Prop @Watch\('onShowTick'\) showTick: number = 0;/,
          '日程面板必须用 @Watch 接住 Home 转发的 show 信号');
        assert.match(HOME_CODE, /@State scheduleShowTick: number = 0;/, 'Home 必须持有 show tick');
        assert.match(HOME_CODE, /onPageShow\(\): void \{[\s\S]{0,200}scheduleShowTick = this\.scheduleShowTick \+ 1;/,
          'Home.onPageShow 必须推进 show tick');
      }
      if (name === 'InstancesPane') {
        assert.match(code, /@Prop @Watch\('onShowTick'\) showTick: number = 0;/,
          '实例面板必须用 @Watch 接住删除后的 show 信号');
        assert.match(HOME_CODE, /@State instancesShowTick: number = 0;/, 'Home 必须持有实例面板 show tick');
        assert.match(HOME_CODE, /onPageShow\(\): void \{[\s\S]{0,240}instancesShowTick = this\.instancesShowTick \+ 1;/,
          'Home.onPageShow 必须推进实例面板 show tick');
      }
    }
  });

  test('SG-S5 启动入口是 pages/Home，pages/Index 仍登记为 fallback 路由', () => {
    const entry = stripComments(readFileSync(ENTRY_ABILITY, 'utf8'));
    assert.match(entry, /loadContent\('pages\/Home'/, '入口必须翻到外壳 Home');
    assert.equal(entry.includes("loadContent('pages/Index'"), false, '入口不得再指向旧首页');
    for (const pages of [MAIN_PAGES, HARMONY_PAGES]) {
      assert.ok(pages.src.includes('pages/Home'), '页面清单必须登记外壳 Home');
      assert.ok(pages.src.includes('pages/Index'), '页面清单必须保留 fallback Index');
    }
  });

  test('SG-S6 设置出口唯一（mod-settings-entry-dedupe）：外壳 + 四面板恰好一处 Settings push、位于 Home，面板页头无设置动作', () => {
    const sources = [
      ['Home.ets', HOME_CODE],
      ['ShellRail.ets', RAIL_CODE],
      ...PANE_FILES.map((file) => [file.split(/[\\/]/).pop(), stripComments(readFileSync(file, 'utf8'))])
    ];
    const hits = sources
      .filter(([, code]) => /pushUrl\(\{\s*url:\s*'pages\/Settings'\s*\}\)/.test(code))
      .map(([name]) => name);
    assert.deepEqual(hits, ['Home.ets'],
      '正向断言：Settings push 恰好一处、位于 Home.ets（rail 齿轮 → Home.openSettings）');
    for (const [name, code] of sources.filter(([file]) => file.endsWith('Pane.ets'))) {
      assert.equal(/headerActionTwo|onHeaderActionTwo|⚙ 设置|private openSettings/.test(code), false,
        `${name} 不得含有设置动作（唯一出口 = rail 齿轮）`);
    }
    assert.match(RAIL_CODE, /this\.SettingsRow\(\)/, '唯一 UI 入口是 rail 页脚齿轮');
    assert.equal((HOME_CODE.match(/onOpenSettings: \(\): void => \{\s*\n\s*this\.openSettings\(\);/g) ?? []).length, 2,
      '宽屏常驻轨与 compact 抽屉轨都必须把齿轮事件接到 openSettings');
  });

  // mod-shell-dots-pane / mod-dots-readonly（b69 retarget）：原 DotsPane 与 CloudChatPane 合并为
  // LocalDshPane；只读授权行、八个 @State、单一 aboutToAppear 与渲染落点断言逐条原样保留，只换文件锚点。
  test('SG-S7 合并面板 LocalDshPane 落真 + 只读授权行：八个 @State 都有渲染落点，props / 保活 / 单一 aboutToAppear 不变', () => {
    const file = PANE_FILES.find((path) => path.endsWith('LocalDshPane.ets'));
    const code = stripComments(readFileSync(file, 'utf8'));
    const fields = collectStateFields(componentFiles()).filter((item) =>
      item.file.endsWith('pages/panes/LocalDshPane.ets'));
    assert.deepEqual(fields.map((item) => item.field).sort(),
      ['chats', 'createReason', 'creating', 'errorText', 'grantLine', 'loading', 'refusalReason', 'showCreateSheet'],
      'LocalDshPane 必须恰好声明这八个 @State（不多不少）');
    for (const field of ['chats', 'createReason', 'creating', 'errorText', 'grantLine', 'loading', 'refusalReason', 'showCreateSheet']) {
      assert.ok(fieldUsage(code, field).reads > 0, `@State ${field} 必须被渲染树读到（不是死状态）`);
    }
    // chats / errorText / grantLine / refusalReason 还必须是「作为值」的真落点；loading 是纯分支标志。
    // b60 新增三态同样作「作为值」落点要求：creating（busy:）、createReason（reason:）、showCreateSheet（bindSheet 第一参）。
    for (const field of ['chats', 'createReason', 'creating', 'errorText', 'grantLine', 'refusalReason', 'showCreateSheet']) {
      assert.equal(hasRenderSite(code, field), true, `@State ${field} 必须在 build()/@Builder 里有值落点`);
    }
    assert.match(code, /@Prop deepLinkId: string = '';/, '深链 prop 原样保留');
    assert.match(code, /@Prop active: boolean = true;/, 'active prop 原样保留');
    assert.match(code, /\.visibility\(this\.active \? Visibility\.Visible : Visibility\.Hidden\)/,
      'Hidden 保活接线保留');
    assert.equal((code.match(/aboutToAppear\(/g) ?? []).length, 1, '只读一次：只有一个 aboutToAppear');
    assert.equal(/onPageShow\(/.test(code), false, '无 onPageShow');
    const at = HOME_CODE.indexOf('LocalDshPane({');
    assert.ok(at >= 0, 'Home 必须装配 LocalDshPane');
    // mod-home-global-refresh：合并面板接收单个 localDsh 读回 tick；旧两面板各一个 tick 合并为一个（不放宽）。
    assert.deepEqual([...passedKeys(HOME_CODE.slice(at), 'LocalDshPane')].sort(),
      ['active', 'deepLinkId', 'globalRefreshTick'],
      '装配 props 双向齐全（少传 = 保活/深链/全局读回断线）');
    assert.match(code, /ForEach\(\s*groupChatsByTime\(this\.chats\)/, '真实会话数组必须经 ForEach 渲染');
    assert.match(code, /ForEach\(\s*group\.chats,/, '行必须经内层 ForEach(group.chats) 渲染');
    assert.equal(/ForEach\(\s*this\.chats/.test(code), false, '不得再平铺 ForEach(this.chats)');
    assert.match(code, /router\.pushUrl\(\{ url: 'pages\/ChatDetail', params: params \}\)/, '只 push 只读详情');
    assert.equal(/pushUrl\(\{\s*url:\s*'pages\/(Chats|Home|Settings)'/.test(code), false,
      '不得 push 跨节页 / 设置根页');
    // mod-dots-readonly（收紧）：授权行确由 store 的 read API 派生，坏信封 fail-closed，
    // 禁用原因有渲染落点且不是日志；任何 mutation / prompt API 都不许出现在代码视图里。
    assert.match(code, /instanceGrantStore\.lastProblem\(\)/, '必须读 typed problem');
    assert.match(code, /instanceGrantStore\.redacted\(nowMs\)/, '必须读 redacted 视图');
    assert.match(code, /Text\(this\.grantLine\)/, '授权行必须渲染在 Text 上');
    assert.ok(code.includes('未授权 / 未知'), '坏信封 / 空表 fail-closed');
    assert.ok(code.includes('Text(`发指令（${this.refusalReason}）`)'), '禁用原因必须有渲染落点');
    assert.match(code, /placeholderRefusalReason\(\{/, '禁用原因必须由 COMMAND_WORDING 纯函数派生');
    assert.equal(code.includes('指令确认闸尚未接线'), false, '假的「尚未接线」文案绝迹');
    assert.equal(/console\./.test(code), false, '禁用原因不得只写日志');
    for (const api of ['instanceGrantStore.upsert(', 'instanceGrantStore.revoke(', 'upsertGrant(',
      'revokeGrant(', 'session.prompt(', 'sessionPrompt(']) {
      assert.equal(code.includes(api), false, `只读面板不得调用 ${api}`);
    }
  });
});
