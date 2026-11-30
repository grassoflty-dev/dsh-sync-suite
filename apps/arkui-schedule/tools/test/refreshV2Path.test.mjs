// mod-app-refresh-v2-path（R9 / audit-sync R6）：下拉刷新、桥就绪启动、聊天页下拉
// 必须跑**与自动周期同一条** v2 周期（单飞协调器 + runConfiguredCycle），
// 不能再调 v1 `syncController.pullNow()/pullOnStartup()`；也不许因此新增任何手动同步 / 导出按钮。
// 前置：node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/etsSource.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const readSrc = (rel) => stripComments(readFileSync(join(ETS, rel), 'utf8'));

const INDEX = readSrc('pages/Index.ets');
const PANE = readSrc('pages/panes/SchedulePane.ets');
const CHATS = readSrc('pages/Chats.ets');
const HOME = readSrc('pages/Home.ets');

const countOf = (text, needle) => text.split(needle).length - 1;

// ---------------------------------------------------------- 1. v1 pull 不再被任何页面调用

test('RV-01 页面里不再有 v1 pull 调用（pullNow / pullOnStartup 回归即红）', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!name.endsWith('.ets')) {
        continue;
      }
      const source = stripComments(readFileSync(full, 'utf8'));
      if (/syncController\s*\.\s*(pullNow|pullOnStartup)\s*\(/.test(source)) {
        offenders.push(full);
      }
    }
  };
  walk(join(ETS, 'pages'));
  assert.deepEqual(offenders, [], `这些页面仍在跑 v1 pull：${offenders.join(', ')}`);
});

test('RV-02 Chats 页彻底不再依赖 v1 syncController', () => {
  assert.ok(!CHATS.includes('services/syncController'),
    'Chats 页不应再 import v1 syncController（下拉已改走 v2 周期）');
});

// ---------------------------------------------------------- 2. 三条入口都走单飞协调器

test('RV-03 Index：启动 / 下拉都经协调器跑 runConfiguredCycle', () => {
  assert.ok(INDEX.includes('globalRefreshCoordinator.runOnce({'),
    'Index 下拉必须经 globalRefreshCoordinator.runOnce');
  assert.equal(countOf(INDEX, 'syncProtocolStore.runConfiguredCycle()'), 1,
    'Index 只允许一个周期入口（在 runCycle 钩子里），不得另起第二份');
  // 桥就绪回调必须复用 onPullRefresh()，而不是自己再拉一条通道。
  const at = INDEX.indexOf('private onBridgeReady(');
  assert.ok(at > 0, 'Index.onBridgeReady 必须存在');
  const body = INDEX.slice(at, INDEX.indexOf('private async onPullRefresh('));
  assert.ok(body.includes('this.onPullRefresh()'),
    '桥就绪后必须走 onPullRefresh()（同一条 v2 周期）');
  assert.ok(!body.includes('runConfiguredCycle'),
    'onBridgeReady 不得自己再跑一个周期（周期只由 onPullRefresh 里的协调器发起）');
});

test('RV-04 SchedulePane：下拉 / 桥就绪共用同一个周期入口，且只有一个实现', () => {
  assert.ok(PANE.includes('globalRefreshCoordinator.runOnce({'),
    'SchedulePane 下拉必须经协调器');
  const at = PANE.indexOf('private onBridgeReady(');
  assert.ok(at > 0);
  const body = PANE.slice(at, at + 900);
  assert.ok(body.includes('this.onPullRefresh()'), '桥就绪后必须走 onPullRefresh()');
  assert.ok(!body.includes('pullOnStartup'), '桥就绪不得再调 v1 pullOnStartup');
});

test('RV-05 Chats：下拉跑 v2 周期并保留 typed 失败提示', () => {
  assert.ok(CHATS.includes('globalRefreshCoordinator.runOnce({'),
    'Chats 下拉必须经协调器（与自动周期同一把单飞闸）');
  assert.ok(CHATS.includes('syncProtocolStore.runConfiguredCycle()'),
    'Chats 下拉必须跑 v2 周期');
  assert.ok(CHATS.includes('同步失败：${describeError(error)}'),
    '协调器自身抛错时仍要给出 typed 原因，不得改成通用文案');
  const at = CHATS.indexOf('private async pullAndReload(');
  const body = CHATS.slice(at, at + 1500);
  assert.ok(body.includes('await this.reload()'), '周期结束后仍要重读本地索引');
});

// ---------------------------------------------------------- 3. 自动触发器仍在（注释与事实一致）

test('RV-06 四类自动触发都是真实存在的（Home 的 runOnce 触发名）', () => {
  for (const trigger of ['cold-launch', 'foreground', 'network', 'pull']) {
    assert.ok(HOME.includes(`runOnce(undefined, '${trigger}')`),
      `Home 缺少自动触发 '${trigger}'`);
  }
  // SchedulePane 顶部清单不得再把前台 / 网络触发说成 MISSING。
  const paneSource = readFileSync(join(ETS, 'pages/panes/SchedulePane.ets'), 'utf8');
  assert.ok(!paneSource.includes('③ 回到前台：MISSING'), '前台触发注释已过时（它现在是 present）');
  assert.ok(!paneSource.includes('④ 网络恢复：MISSING'), '网络触发注释已过时（它现在是 present）');
});

test('RV-07 没有借这次改动新增手动同步 / 导出按钮', () => {
  for (const [name, source] of [['Index', INDEX], ['SchedulePane', PANE], ['Chats', CHATS]]) {
    // 静态守卫：这些页面不得出现「立即同步 / 手动同步 / 导出」形状的控件文案。
    assert.ok(!/['"`](立即同步|手动同步|同步全部|导出备份)['"`]/.test(source),
      `${name} 出现了新的手动同步 / 导出控件文案`);
  }
});
