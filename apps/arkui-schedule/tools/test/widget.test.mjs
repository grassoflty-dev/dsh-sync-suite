import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { source, fixture } from './pageFixture.mjs';
import { DEFAULT_SPACE } from '../.build/model/timelineGroups.js';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const widget = await import('../.build/model/widget.js');
const { widgetDay, projectWidget, readWidget, parseWidgetAction } = widget;
const now = new Date(2028, 1, 29, 23, 58).getTime();
const today = '2028-02-29';
const work = 'f'.repeat(32);
const record = {
  id: 'synthetic-id', title: '跨日\n会议', ts: '2028-02-27T10:00:00+08:00', dueDate: today, done: false,
  ocr_text: '识别原文', inkDocument: '原始笔迹', body: '测试正文', author: '测试作者', pageObjects: '附件'
};
const records = [record, record, { ...record, id: 'b', done: true, title: '已处理' },
  { ...record, id: 'c', spaceId: work, title: '异空间' },
  { ...record, id: 'd', dueDate: '', title: '单日事项' },
  { ...record, id: 'e', ts: '2028-03-01T09:00:00Z', dueDate: '', title: '下月' }];
const file = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const android = '.arkui-x/android/app/src/main/';
const harmony = 'entry/src/harmony/';

hooks.deregister();

test('卡片只计当前空间和当天，截止日展示一次，默认缓存中没有任何记录内容', () =>
{
  const text = JSON.stringify(projectWidget(records, DEFAULT_SPACE, false, now));
  const view = readWidget(text, now);
  const own = projectWidget(records, DEFAULT_SPACE, true, now);
  const next = readWidget(JSON.stringify(own), now + 180000);

  assert.deepEqual(view, { date: today, total: 2, pending: 1, dueToday: 1, later: 0, rows: [], titles: false, stale: false });
  assert.doesNotMatch(text, /synthetic-id|会议|下月|识别原文|原始笔迹|测试正文|测试作者|附件|异空间|单日事项|已处理/);
  assert.equal(own.days.length, 32);
  assert.deepEqual(readWidget(JSON.stringify(own), now).rows, ['跨日 会议']);
  assert.doesNotMatch(JSON.stringify(own), /synthetic-id|测试正文|已处理|异空间|识别原文|原始笔迹|测试作者|附件/);
  assert.deepEqual(next, { date: '2028-03-01', total: 1, pending: 1, dueToday: 0, later: 0, rows: ['下月'], titles: true, stale: false });
  assert.deepEqual(readWidget(JSON.stringify(projectWidget(records, work, true, now)), now).rows, ['异空间']);
  assert.throws(() => projectWidget(records, '../bad', true, now));
});

test('显示上限、标题净化、空日和过期状态互不混淆，跨月使用本地日历', () =>
{
  const many = Array.from({ length: 10 }, (_, index) =>
    ({ ...record, id: String(index), title: String(index) + '\u202e' + '长'.repeat(44) + '🙂'.repeat(10) }));
  const data = projectWidget(many, DEFAULT_SPACE, true, now);
  const text = JSON.stringify(data);
  const view = readWidget(text, now);
  const future = readWidget(text, new Date(2028, 2, 30, 23, 58).getTime());
  const invalid = ['{', 'x'.repeat(131073), '', '{"days":[]}', JSON.stringify({ ...data, version: 3 }),
    JSON.stringify({ ...data, generatedAt: now + 400000 }),
    JSON.stringify({ ...data, days: [{ date: today, pending: 2, total: 1, rows: ['无效'] }] })];

  assert.equal(widgetDay(new Date(2028, 2, 12, 0, 1).getTime(), 1), '2028-03-13');
  assert.equal(widgetDay(new Date(2028, 10, 5, 23, 59).getTime(), -1), '2028-11-04');
  assert.equal(view.pending, 10);
  assert.equal(view.rows.length, 6);
  assert.ok(view.rows.every((row, index) => row.startsWith(String(index)) &&
    row.length <= 48 && !row.includes('\u202e') && !/[\ud800-\udbff]…$/.test(row)));
  assert.equal(future.total, 0);
  assert.equal(future.stale, false);
  assert.equal(readWidget(text, new Date(2028, 2, 31, 0, 1).getTime()).stale, true);
  assert.deepEqual(readWidget(JSON.stringify({ ...data, titles: false }), now).rows, []);
  for (const entry of invalid)
  {
    const state = readWidget(entry, now);

    assert.equal(state.stale, true);
    assert.deepEqual(state.rows, []);
  }
});

test('卡片入口在现有空间切回今天，新增只打开编辑器，保留编辑中和手写中的内容', () =>
{
  const router = { getState: () => ({ name: 'Home' }) };
  const home = fixture(source('pages/panes/SchedulePane'), ['openWidget', 'openSpaces', 'pickDate', 'onNewTap', 'activeTimelineId'],
    { router, parseWidgetAction, localDateKey: () => today, timelineGroups: { spaces: () => [{ id: work }] } });
  const action = value => JSON.stringify({ action: value, at: Date.now(), spaceId: DEFAULT_SPACE });

  Object.assign(home, {
    widgetRequest: action('today'), tab: 'pending', selectedDate: '2028-01-01', timelineId: 'prior',
    rangeStart: '2028-01-01', rangeEnd: '2028-03-31', queryText: '旧搜索', authorFilter: '旧作者',
    spaceId: work, spaces: [{ id: work }], masterDetail: true, editorSession: 0, paneTick: 4, reads: 0,
    guardEditor: callback => callback(),
    reload()
    {
      this.reads++;
    },
    loadSummary: () => undefined
  });
  home.openWidget();
  assert.equal(home.reads, 0);
  home.ready = true;
  home.openWidget();
  assert.equal(home.tab, 'today');
  assert.equal(home.selectedDate, today);
  assert.equal(home.rangeStart + home.rangeEnd + home.timelineId + home.queryText + home.authorFilter, '');
  assert.equal(home.spaceId, work);
  assert.equal(home.reads, 1);
  home.widgetRequest = action('titles');
  home.openWidget();
  assert.equal(home.showSpaces, true);
  home.showSpaces = false;
  home.widgetRequest = action('new');
  home.openWidget();
  home.openWidget();
  assert.equal(home.paneMode, 'editor');
  assert.equal(home.editorSession, 1);
  assert.equal(home.editorTimelineId, '');
  home.widgetRequest = action('new');
  home.openWidget();
  home.paneMode = 'empty';
  router.getState = () => ({ name: 'Handwriting' });
  home.widgetRequest = action('today');
  home.openWidget();
  assert.equal(home.editorSession, 1);
  assert.equal(home.reads, 2);
  assert.equal(parseWidgetAction(action('delete'), Date.now()), '');
  assert.equal(parseWidgetAction(action('new'), Date.now() + 70000), '');
  assert.equal(parseWidgetAction('null', now), '');
});

test('真实发布方法合并写入，切换空间立即清旧标题，后台刷盘及写入失败均不会展示旧空间', () =>
{
  const settings = new Map();
  const files = new Map();
  const path = 'private/today-widget.json';
  const env = { current: DEFAULT_SPACE, writes: 0, notifications: 0 };
  const prefs = { putSync: (key, value) => settings.set(key, value), getSync: key => settings.get(key), flushSync: () => undefined };
  const store = fixture(source('services/widgetStore'),
    ['bind', 'settings', 'showsTitles', 'setTitles', 'invalidate', 'request', 'flush', 'publish'], {
      ...widget, SNAPSHOT: '/today-widget.json', Date: { now: () => now },
      fs: { accessSync: key => files.has(key), unlinkSync: key => files.delete(key) },
      preferences: { getPreferencesSync: () => prefs }, lastSpace: () => env.current,
      timelineStore: { isReady: () => true, readCalendar: () => records },
      writeSnapshot(key, text)
      {
        if (env.fail)
        {
          throw new Error('模拟存储不足');
        }
        env.writes++;
        files.set(key, text);
      },
      setTimeout: () => 7, clearTimeout: () => undefined, notifyWidgets: () => env.notifications++
    });

  store.timer = -1;
  store.bind({ filesDir: 'private' });
  store.request();
  store.request();
  store.flush();
  store.flush();
  assert.equal(env.writes, 1);
  assert.deepEqual(readWidget(files.get(path), now).rows, []);
  store.setTitles(DEFAULT_SPACE, true);
  assert.deepEqual(readWidget(files.get(path), now).rows, ['跨日 会议']);
  store.invalidate();
  assert.equal(files.size, 0);
  env.current = work;
  assert.throws(() => store.setTitles(DEFAULT_SPACE, true));
  store.publish();
  assert.doesNotMatch(files.get(path), /异空间|会议/);
  store.setTitles(work, true);
  assert.deepEqual(readWidget(files.get(path), now).rows, ['异空间']);
  store.setTitles(work, false);
  assert.deepEqual(readWidget(files.get(path), now).rows, []);
  env.fail = true;
  store.publish();
  assert.equal(files.size, 0);
  assert.ok(env.notifications > env.writes);
});

test('鸿蒙卡片按 2×2 / 2×4 投放不同数量的标题，过期状态不携带旧标题', () =>
{
  const configs = JSON.parse(file(harmony + 'resources/base/profile/form_config.json'));
  const provider = file(harmony + 'ets/services/widgetNotify.ets');
  const body = provider.slice(provider.indexOf('export function cardBinding'), provider.indexOf('async function sendCard'));
  const code = ts.transpile(body.replace('export ', ''), { target: ts.ScriptTarget.ES2021 });
  const bind = runInNewContext(code + '\ncardBinding',
    { formInfo: { FormDimension: { Dimension_2_4: 3 } }, formBindingData: { createFormBindingData: data => data } });
  const view = { date: today, total: 8, pending: 7, rows: ['一', '二', '三', '四', '五', '六'], titles: true };

  assert.deepEqual(configs.forms[0].supportDimensions, ['2*2', '2*4']);
  assert.equal(bind(view, 2).rows.length, 1);
  assert.equal(bind(view, 3).rows.length, 6);
  assert.equal(bind({ ...view, stale: true }, 3).rows.length, 0);
  assert.equal(bind({ ...view, titles: false }, 3).rows.length, 0);
  assert.match(provider, /formProvider\.updateForm/);
  assert.match(file(harmony + 'ets/widget/pages/TodayWidget.ets'), /@Entry\(storage\)/);
});

test('Android 注册双轴桌面组件，系统尺寸变化、日期切换、私有文件替换均触发重读', () =>
{
  const config = file(android + 'res/xml/today_widget.xml');
  const manifest = file(android + 'AndroidManifest.xml');
  const provider = file(android + 'java/com/itwill/schedule/TodayWidgetProvider.java');

  assert.match(config, /resizeMode="horizontal\|vertical"/);
  assert.match(config, /minResizeWidth="140dp"/);
  assert.match(config, /minResizeHeight="88dp"/);
  assert.match(manifest, /TodayWidgetProvider"[\s\S]+APPWIDGET_UPDATE[\s\S]+@xml\/today_widget/);
  assert.match(manifest, /TodayWidgetActivity"\s+android:exported="false"/);
  assert.match(provider, /onAppWidgetOptionsChanged[\s\S]+OPTION_APPWIDGET_SIZES/);
  assert.match(provider, /ACTION_DATE_CHANGED[\s\S]+ACTION_TIMEZONE_CHANGED/);
  assert.match(provider, /FileObserver\.MOVED_TO/);
  assert.match(source('services/recordWriter'), /widgetStore\.request/);
  assert.match(source('services/syncProtocolStore'), /widgetStore\.request/);
});

/** 复用卡片构建器的分支、循环、文字和点击逻辑；布局修饰器由无界面替身接收。 */
function renderCard(data)
{
  const sourceCode = file(harmony + 'ets/widget/pages/TodayWidget.ets');
  const body = sourceCode.slice(sourceCode.indexOf('struct TodayWidget')).replace('struct ', 'class ')
    .replace(/@LocalStorageProp\('[^']+'\) /g, '').replace(/@Builder/g, '')
    .replace(/}\s*\n(\s*)\./g, '}\n$1container.');
  const code = ts.transpile(body, { target: ts.ScriptTarget.ES2021 });
  const labels = [];
  const clicks = new Map();
  const actions = [];
  const enums = {};
  const chain = label =>
  {
    const node = new Proxy({}, {
      get(_target, method)
      {

        return value =>
        {
          if (method === 'onClick')
          {
            clicks.set(label, value);
          }

          return node;
        };
      }
    });

    return node;
  };
  const component = runInNewContext(code + '\nnew TodayWidget()', {
    Text(label)
    {
      labels.push(label);

      return chain(label);
    },
    Row: () => chain(''), Column: () => chain(''), Stack: () => chain(''),
    Progress: () => chain(''), container: chain('card'), ProgressType: enums,
    ForEach: (items, render) => items.forEach(render),
    FontWeight: enums, HorizontalAlign: enums, FONT: enums, FlexAlign: enums, Alignment: enums,
    TextAlign: enums, TextOverflow: enums, $r: key => key,
    postCardAction: (_view, request) => actions.push(request.params.widgetAction)
  });

  Object.assign(component, data);
  component.build();

  return { labels, clicks, actions };
}

function forms(records, titles)
{
  const service = file(harmony + 'ets/services/widgetNotify.ets');
  const extension = file(harmony + 'ets/widget/TodayFormAbility.ets');
  const body = (service + '\n' + extension).replace(/^import .*$/gm, '').replace(/export (default )?/g, '');
  const code = ts.transpile(body, { target: ts.ScriptTarget.ES2021 });
  const state = { text: JSON.stringify(projectWidget(records, DEFAULT_SPACE, titles, now)), sent: new Map() };
  const env = {
    Date: { now: () => now }, readWidget, FormExtensionAbility: class {},
    fs: { statSync: () => ({ size: state.text.length }), readTextSync: () => state.text },
    formBindingData: { createFormBindingData: data => JSON.parse(JSON.stringify(data)) },
    formInfo: {
      FormDimension: { Dimension_2_2: 2, Dimension_2_4: 3 },
      FormParam: { DIMENSION_KEY: 'dimension', WIDTH_KEY: 'width', HEIGHT_KEY: 'height' }
    },
    formProvider: {
      getPublishedRunningFormInfos: async () => [2, 3].map(dimension =>
        ({ formId: String(dimension), dimension, formName: 'TodayWidget', moduleName: 'entry' })),
      updateForm: async (id, data) => state.sent.set(id, data)
    }
  };
  const api = runInNewContext(code + '\n({ ability: new TodayFormAbility(), notifyWidgets })', env);

  api.ability.context = { filesDir: 'local' };

  return { ...api, state };
}

test('两条待办时小卡概览和宽卡分类不同，标题设置不自动授权，刷新后两行均可见', async () =>
{
  const items = [record, { ...record, id: 'other', title: '确认计划', dueDate: '2028-03-02' }];
  const { ability, state, notifyWidgets } = forms(items, false);
  const small = renderCard(ability.onAddForm({ parameters: { dimension: 2 } }));
  const large = renderCard(ability.onAddForm({ parameters: { dimension: '3' } }));

  assert.ok(small.labels.includes('待办 2'));
  assert.ok(!small.labels.includes('今天截止'));
  assert.ok(large.labels.includes('今天截止'));
  assert.deepEqual(large.labels.slice(3, 9), ['今天截止', '1', '以后截止', '1', '无截止日期', '0']);
  assert.doesNotMatch(large.labels.join(''), /会议|计划/);
  large.clicks.get('标题设置')();
  large.clicks.get('card')();
  large.clicks.get('＋')();
  assert.deepEqual(large.actions, ['titles', 'today', 'new']);
  assert.equal(JSON.parse(state.text).titles, false);
  state.text = JSON.stringify(projectWidget(items, DEFAULT_SPACE, true, now));
  notifyWidgets('local');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.sent.get('2').rows, ['跨日 会议']);
  assert.deepEqual(state.sent.get('3').rows, ['跨日 会议', '确认计划']);
  assert.ok(renderCard(state.sent.get('3')).labels.includes('确认计划'));
  assert.ok(!renderCard(state.sent.get('2')).labels.includes('确认计划'));
  state.text = JSON.stringify(projectWidget(items, DEFAULT_SPACE, false, now));
  notifyWidgets('local');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.sent.get('3').rows, []);
  assert.equal(state.sent.get('3').titles, false);
});

test('尺寸变更采用系统的新枚举，缺失时按宽高比适配，旧缓存和过期日不虚构分类', () =>
{
  const { ability, state } = forms(records, false);
  const view = () => ability.onAddForm({ parameters: { width: 320, height: 150 } });
  const cache = JSON.parse(state.text);

  assert.equal(view().wide, true);
  ability.onSizeChanged('a', 2, { width: 320, height: 150 });
  assert.equal(state.sent.get('a').wide, false);
  ability.onSizeChanged('a', 3, { width: 160, height: 150 });
  assert.equal(state.sent.get('a').wide, true);
  delete cache.days[1].dueToday;
  state.text = JSON.stringify(cache);
  assert.ok(renderCard(view()).labels.includes('打开日程更新分类'));
  cache.days[1].dueToday = 10;
  state.text = JSON.stringify(cache);
  assert.equal(view().hasBreakdown, false);
  state.text = '{"version":1}';
  assert.ok(renderCard(view()).labels.includes('打开日程更新'));
  state.text = JSON.stringify(projectWidget([], DEFAULT_SPACE, false, now));
  assert.match(renderCard(view()).labels.join(''), /今天暂无日程/);
  state.text = JSON.stringify(projectWidget([{ ...record, done: true }], DEFAULT_SPACE, true, now));
  assert.ok(renderCard(view()).labels.includes('今天已全部完成'));
});
