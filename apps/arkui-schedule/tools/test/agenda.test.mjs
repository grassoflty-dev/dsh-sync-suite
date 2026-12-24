import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { formatClock } from '../.build/common/date.js';
import { SPACING, TOUCH_MIN, masterPaneWidth } from '../.build/common/uiTokens.js';
import { TYPE, LEADING } from '../.build/common/visual.js';
import { contrastRatio } from '../.build/model/theme.js';
import { fixture, source } from './pageFixture.mjs';

const hooks = registerHooks({
  resolve(specifier, context, next)
  {
    const local = context.parentURL?.includes('/tools/.build/') && specifier.startsWith('.');

    return next(local && !specifier.endsWith('.js') ? specifier + '.js' : specifier, context);
  }
});
const agenda = await import('../.build/model/agenda.js');
const { recordDateKey } = await import('../.build/model/jsonl.js');
const code = source('components/RecordRow');
const pane = source('pages/panes/SchedulePane');
const today = '2028-02-29';
const item = {
  id: 'a', title: '样机试装', body: '样机试装：核对外壳尺寸', ts: '2028-02-27T09:30:00+08:00',
  dueDate: today, author: '我', done: false, timelineId: 'x'
};

hooks.deregister();

function row(record, extra = {}, bindings = {})
{
  const view = fixture(code, ['attachmentCount', 'displayTitle', 'preview', 'inlinePreview', 'timeLabel', 'statusColor',
    'hasAi', 'recordContext', 'extraInfo', 'dateDescription', 'moreActions'],
  { ...agenda, TYPE, SPACING, ROW_HIT: 44, DIVIDER: 1, recordDateKey, formatClock, $r: name => name.slice(10), ...bindings });

  return Object.assign(view, { record, today, occurrenceDay: today, timelineName: '', showDate: false, ...extra });
}

test('按出现日分组，跨年保留年份，闰日星期正确，统计在翻页时标本页', () =>
{
  const records = [item, { ...item, id: 'b', done: true }, { ...item, id: 'c', done: true }];
  const groups = [{ id: 'x', name: '结构设计' }];
  const sections = agenda.daySections(records, [today, today, '2028-03-01'], groups, today, true);
  const timeline = agenda.daySections(records, [], [], today, false);

  assert.equal(sections[0].label, '今天  2月29日  周二');
  assert.equal(sections[0].summary, '本页 2 项 · 待办 1');
  assert.equal(sections[0].timeline, '结构设计');
  assert.equal(sections[1].label, '');
  assert.equal(sections[2].label, '明天  3月1日  周三');
  assert.equal(sections[2].summary, '本页 1 项 · 全部完成');
  assert.equal(timeline[0].day, '2028-02-27');
  assert.equal(timeline[0].timeline, '');
  assert.equal(agenda.timelineProgress(records).x, '3 项 · 待办 1');
  assert.equal(agenda.timelineProgress([records[1]]).x, '1 项 · 全部完成');
  assert.equal(agenda.dayLabel('2027-12-31', '2028-01-01'), '昨天  2027年12月31日  周五');
});

test('同名事项给出有区别的正文，不回显重复标题、私有手写原文或多余状态', () =>
{
  const sketch = row({ ...item, body: '', inkDocument: '原件', ocr_text: '原始识别', attachments: [{}, {}] });
  const media = row({ ...item, attachments: [{}, {}], author: '乙' }, { timelineName: '结构设计' });

  assert.equal(row(item).preview(), '核对外壳尺寸');
  assert.equal(row({ ...item, body: '样机试装' }).preview(), '');
  assert.equal(row({ ...item, body: '样机试装\n 改用短螺钉' }).preview(), '改用短螺钉');
  assert.equal(row({ ...item, body: '样机试装台安排' }).preview(), '样机试装台安排');
  assert.match(code, /Flex\(\{ wrap: FlexWrap\.Wrap \}\)[\s\S]+Text\(this\.recordContext\(\)\)[\s\S]+Text\(this\.extraInfo\(\)\)/);
  assert.equal(sketch.preview(), '');
  assert.equal(sketch.extraInfo(), '手写');
  assert.equal(media.extraInfo(), '媒体 2 项 · 「结构设计」 · 乙');
  assert.equal(row({ ...item, title: '', inkDocument: '原件' }).displayTitle(), '手写事项');
});

test('指定时间线只在筛选区显示一次名称，读屏与手写、作者信息仍在', () =>
{
  const media = row({ ...item, inkDocument: '原件', author: '乙' },
    { timelineName: '结构设计', timelineInScope: true });

  assert.equal(media.extraInfo(), '手写 · 乙');
  assert.equal(media.extraInfo(true), '手写 · 时间线 结构设计 · 乙');
  media.timelineInScope = false;
  assert.equal(media.extraInfo(), '手写 · 「结构设计」 · 乙');
  assert.ok(pane.includes('timelineInScope: item.timelineId === this.activeTimelineId()'));
  assert.ok(pane.includes('|${this.listDays[index]?.timeline}|${this.activeTimelineId()}'));
});

test('显示截止、逾期、完成和跨日开始日期，状态与真实今天比较，旧单日保留时钟', () =>
{
  const done = row({ ...item, done: true, dueDate: '2028-02-28' });
  const late = row({ ...item, dueDate: '2028-02-28' }, { occurrenceDay: '2028-02-27' });

  assert.equal(done.recordContext(), '已完成 · 2月28日 截止 · 跨日');
  assert.equal(done.statusColor(), 'success');
  assert.match(late.recordContext(), /已逾期 1 天/);
  assert.equal(late.dateDescription(), '2028-02-27 至 2028-02-28');
  assert.equal(row({ ...item, dueDate: 2 }).recordContext(), '09:30');
  assert.equal(late.statusColor(), 'danger');
  assert.equal(row(item).recordContext(), '今天截止 · 跨日');
  assert.equal(row(item).statusColor(), 'warning');
  assert.match(row({ ...item, dueDate: '2028-03-01' }).recordContext(), /明天截止/);
  assert.equal(row({ ...item, dueDate: '' }).recordContext(), '09:30');
  assert.equal(row({ ...item, dueDate: '2028-02-30' }).recordContext(), '09:30');
  assert.equal(item.done, false);
});

test('更多操作区分详情、时间线和删除；取消不写入，跨日删除告知影响范围', async () =>
{
  const actions = [];
  const dialogs = [];
  const bindings = {
    promptAction: {
      async showDialog(options)
      {
        dialogs.push(options);

        return { index: selected };
      }
    }
  };
  const view = row(item, {
    timelineName: '结构设计', onTimeline: id => actions.push('group ' + id),
    onDelete: id => actions.push('delete ' + id), onOpen: id => actions.push('open ' + id)
  }, bindings);
  let selected = -1;

  for (selected of [-1, 0, 1, 2])
  {
    await view.moreActions();
  }
  view.timelineName = '';
  selected = 1;
  await view.moreActions();
  assert.equal(dialogs[0].buttons.length, 3);
  assert.match(dialogs[0].message, /所有日期/);
  assert.equal(dialogs.at(-1).buttons.length, 2);
  assert.deepEqual(actions, ['open a', 'group x', 'delete a', 'delete a']);
  assert.match(code, /\.responseRegion\(\{ x: -10, y: -10, width: ROW_HIT, height: ROW_HIT/);
  assert.match(pane, /this\.tab === 'pending' \|\| this\.rangeStart[\s\S]*?this\.DayHeader\(this\.listDays\[index\]\)/);
  assert.match(pane, /\.onClick\(\(\) => this\.pickDate\(section.day\)\)/);
  assert.match(pane, /onTimeline:[\s\S]*this\.openTimeline\(id\)/);
});

test('浅深色正文与到期状态在普通和选中表面保持可读对比度', () =>
{
  for (const mode of ['base', 'dark'])
  {
    const file = new URL('../../entry/src/main/resources/' + mode + '/element/color.json', import.meta.url);
    const colors = JSON.parse(readFileSync(file, 'utf8')).color;
    const lookup = Object.fromEntries(colors.map(item => [item.name, item.value]));

    for (const text of ['brand', 'danger', 'warning', 'text_primary', 'text_secondary'])
    {
      for (const bg of ['surface', 'field_fill'])
      {
        assert.ok(contrastRatio(lookup[text], lookup[bg]) >= 4.5, [mode, text, bg].join(' '));
      }
    }
  }
});

test('摘要跟随列表列宽，短标题并排，窄窗和长标题保留独立摘要', () =>
{
  const view = row(item, { listWidth: masterPaneWidth(1280) });
  const long = row({ ...item, title: '改型件设计会审与生产样机首轮试装评估及修改' }, { listWidth: 420 });
  const medium = row({ ...item, title: '核对装配计划与设计排期' }, { listWidth: 328 });

  assert.ok(view.inlinePreview());
  assert.ok(row(item, { listWidth: 320 }).inlinePreview());
  assert.equal(row(item, { listWidth: 270 }).inlinePreview(), false);
  assert.equal(row({ ...item, body: item.title }, { listWidth: 720 }).inlinePreview(), false);
  assert.equal(medium.inlinePreview(), false);
  medium.listWidth = 720;
  assert.ok(medium.inlinePreview());
  assert.equal(long.inlinePreview(), false);
  assert.match(pane, /listWidth: this.masterDetail \? masterPaneWidth\(this.contentWidth\) : this.contentWidth/);
  assert.match(code, /if \(this.inlinePreview\(\)\)[\s\S]*?Text\(this.preview\(\)\)[\s\S]*?\.layoutWeight\(1\)/);
  assert.match(code, /if \(!this.inlinePreview\(\) && this.preview\(\)\)[\s\S]*?Text\(this.preview\(\)\)/);
  assert.match(code, /Text\(this.displayTitle\(\)\)[\s\S]*?\.maxLines\(2\)/);
});

test('两行常规事项的高度下限与三个独立触控区域，日期跳转区仍达到触控标准', () =>
{
  const hit = Number(code.match(/const ROW_HIT: number = (\d+);/)[1]);
  const height = Math.max(hit, LEADING.label + LEADING.meta) + SPACING.xs * 2 + 1;
  const old = LEADING.section + LEADING.label + LEADING.meta + SPACING.xs * 2 + SPACING.sm * 2 + 1;
  const space = (SPACING.xl - hit) / 2 + SPACING.sm + SPACING.xs;

  assert.equal(hit, 44);
  assert.ok(space >= 0);
  assert.equal(height, 53);
  assert.equal(old, 95);
  assert.ok(Math.floor((420 - TOUCH_MIN) / height) > Math.floor((420 - 44) / old));
  assert.match(code, /Text\(this.displayTitle\(\)\)\s*\.fontSize\(TYPE.body\)\s*\.lineHeight\(LEADING.label\)/);
  assert.match(code, /\.padding\(\{ top: SPACING.xs, bottom: SPACING.xs, left: SPACING.xs \}\)\s*\.alignItems\(VerticalAlign.Center\)/);
  assert.match(code, /\.constraintSize\(\{ minHeight: ROW_HIT \}\)/);
  assert.match(code, /Button\('⋯'\)\s*\.width\(ROW_HIT\)\s*\.height\(ROW_HIT\)/);
  assert.match(pane, /DayHeader\(section:[\s\S]*?\.constraintSize\(\{ minHeight: TOUCH_MIN \}\)[\s\S]*?查看当天/);
});
