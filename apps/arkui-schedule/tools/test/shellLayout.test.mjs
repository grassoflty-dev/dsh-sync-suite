import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEts, stripComments } from './helpers/etsSource.mjs';
import { passedKeys } from './helpers/structureGuards.mjs';

const home = stripComments(readEts('main/ets/pages/Home.ets'));
const pane = stripComments(readEts('main/ets/pages/panes/SchedulePane.ets'));

test('启动直接进入日程，鸿蒙额外提供手写板', () =>
{
  const entry = stripComments(readEts('main/ets/entryability/EntryAbility.ets'));
  const routes = [
    'pages/Home', 'pages/Index', 'pages/Detail', 'pages/Edit', 'pages/Settings',
    'pages/SettingsSync', 'pages/SettingsApi', 'pages/SettingsExportImport'
  ];

  assert.match(entry, /windowStage\.loadContent\('pages\/Home'/);
  for (const platform of ['main', 'harmony'])
  {
    const path = platform + '/resources/base/profile/main_pages.json';
    const registered = JSON.parse(readEts(path)).src;
    const expected = platform === 'main' ? routes : [...routes, 'pages/Handwriting'];

    assert.deepEqual(registered.sort(), expected.sort());
  }
});

test('日程独占首页并接收页面显示、刷新和同步状态变化', () =>
{
  const keys = ['globalRefreshTick', 'showTick', 'statusRefreshTick'];
  const props = [...pane.matchAll(/@Prop\s+(?:@Watch\('[^']+'\)\s+)?(\w+):/g)];

  assert.deepEqual([...passedKeys(home, 'SchedulePane')].sort(), ['bindBack', ...keys]);
  assert.deepEqual(props.map((match) => match[1]).sort(), keys);
  assert.equal((home.match(/\w+Pane\(\{/g) ?? []).length, 1);
  assert.doesNotMatch(home, /ShellRail|drawerOpen|Visibility\.Hidden/);
  assert.match(home, /onBackPress\(\): boolean\s*\{\s*return this\.dismissScope\(\);\s*\}/);
  assert.match(pane, /this\.bindBack\(\(\): boolean => this\.dismissScope\(\)\)/);
  assert.match(home, /showTick: this\.scheduleShowTick/);
  assert.match(home, /globalRefreshTick: this\.scheduleRefreshTick/);
  assert.match(home, /statusRefreshTick: this\.statusRefreshTick/);
});

test('首页和日程面板共享一个 Git 桥，刷新成功或失败都复位转圈', () =>
{
  assert.equal((home.match(/GitBridgeHost\(\{/g) ?? []).length, 1);
  assert.doesNotMatch(pane, /GitBridgeHost/);
  assert.match(home, /this\.onGlobalPull\(\)\s*\.then\([\s\S]*?\.catch\(/);
  assert.equal((home.match(/this\.globalRefreshing = false/g) ?? []).length, 2);
  assert.match(home, /globalRefreshCoordinator\.runOnce\(undefined, 'pull'\)/);
  assert.match(pane, /globalRefreshCoordinator\.runOnce\(\{/);
});
