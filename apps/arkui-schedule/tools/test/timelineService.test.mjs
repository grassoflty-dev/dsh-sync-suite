// mod-v2-read-service（v2-only  retarget）：v2 唯一只读服务 + 首页无条件读路径的静态契约测试。
//
// 服务层 import 了 @kit.*，无法在 Node 里运行，所以这里断言**代码形状**与它依赖的纯模型契约：
//   - timelineStore.ets 只复用 model/timeline 的解析函数，不含任何写 API；
//   - 空仓库首用起点 / 未知版本只读门槛 / 读方法单一 ready 前置都在源码里可证；
//   - Index.ets 在 bootstrap 以空仓库为起点、reload 无条件读 v2；页头与 PageLayout 不动；
//   - 另从编译产物 import parseSchemaMarker，跑 2 条真实行为断言（版本 2 / 3）。
//
// 前置构建：node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/etsSource.mjs';
import { requireOverlayRestored } from './guard.mjs';
import { parseSchemaMarker } from '../.build/model/timeline.js';

requireOverlayRestored('timelineService.test.mjs');

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
const SERVICE = readFileSync(join(APP, 'entry', 'src', 'main', 'ets', 'services', 'timelineStore.ets'), 'utf8');
const INDEX = readFileSync(join(APP, 'entry', 'src', 'main', 'ets', 'pages', 'Index.ets'), 'utf8');
const SERVICE_CODE = stripComments(SERVICE);
const INDEX_CODE = stripComments(INDEX);

/** 取「有返回类型 + 花括号」的方法声明体（避开 this.reload() 之类的调用点）。 */
function methodBody(code, name) {
  const signature = new RegExp(`\\b${name}\\s*\\([^)]*\\)\\s*:\\s*[^;{}]+\\{`);
  const matched = signature.exec(code);
  assert.ok(matched, `${name}() 声明未找到`);
  const open = code.indexOf('{', matched.index + matched[0].length - 1);
  assert.ok(open > 0, `${name}() 方法体起始花括号未找到`);
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') {
      depth += 1;
    } else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return code.slice(open, i + 1);
      }
    }
  }
  throw new Error(`${name}() 花括号不配对`);
}

/** 从源码抽 DATE_KEY_RE 字面值，测试与实现共用同一份正则，避免各写一份造成假绿。 */
function dateKeyRegex() {
  const matched = /DATE_KEY_RE:\s*RegExp\s*=\s*(\/.*?\/[a-z]*)/.exec(SERVICE_CODE);
  assert.ok(matched, 'DATE_KEY_RE 声明未找到');
  const literal = matched[1];
  const split = literal.lastIndexOf('/');
  return new RegExp(literal.slice(1, split), literal.slice(split + 1));
}

/** 服务 import 了 @kit.* 无法在 Node 里 import：抽出 isCalendarDate() 的真实方法体求值。 */
function calendarCheck(date) {
  // ArkTS 的 `const x: number =` 不是合法 JS，求值前只剥这三处类型标注，逻辑一字不改。
  const body = methodBody(SERVICE_CODE, 'isCalendarDate').replace(/:\s*(?:number|string|boolean)\s*=/g, ' =');
  const factory = new Function('DATE_KEY_RE', `"use strict"; return function (name) ${body};`);
  return factory(dateKeyRegex())(date);
}

// ---------------------------------------------------------------- 服务：模型复用与只读边界

test('服务 import model/timeline 的五个解析/读函数，且没有自带解析器', () => {
  assert.match(SERVICE_CODE, /from '\.\.\/model\/timeline'/);
  assert.match(SERVICE_CODE, /from '\.\.\/model\/freshStart'/);
  for (const fn of ['decideFreshStart', 'parseTimelineDay', 'parseLedger', 'visibleRecords', 'openRecords', 'timelineDayPath']) {
    assert.match(SERVICE_CODE, new RegExp(`\\b${fn}\\b`), `缺少对 ${fn} 的复用`);
    assert.doesNotMatch(SERVICE_CODE, new RegExp(`function\\s+${fn}\\s*\\(`), `${fn} 不得在服务里重新实现`);
  }
});

test('服务里没有任何写 API（writeTextSync/writeSync/append/mkdirSync/unlinkSync/renameSync）', () => {
  assert.doesNotMatch(SERVICE, /writeTextSync|writeSync|append|mkdirSync|unlinkSync|renameSync/);
});

test('服务只用 CoreFileKit 的只读文件接口（readTextSync/accessSync/listFileSync）', () => {
  assert.match(SERVICE_CODE, /import \{ fileIo as fs \} from '@kit\.CoreFileKit'/);
  assert.match(SERVICE_CODE, /fs\.readTextSync/);
  assert.match(SERVICE_CODE, /fs\.accessSync/);
  assert.match(SERVICE_CODE, /fs\.listFileSync/);
});

test('首用门槛：缺标记 = 空仓库正常起点；未知版本 = E_SCHEMA_UNKNOWN 只读', () => {
  const ensure = methodBody(SERVICE_CODE, 'ensureReady');
  assert.match(ensure, /decideFreshStart\(markerText\)/);
  assert.match(ensure, /schemaProblem = 'E_SCHEMA_UNKNOWN'/);
  assert.doesNotMatch(SERVICE_CODE, /NOT_MIGRATED|isMigrated|迁移/);
  assert.match(SERVICE, /schema\.json/);
});

test('schemaProblemText() 只有未知版本才返回 typed 只读码', () => {
  const body = methodBody(SERVICE_CODE, 'schemaProblemText');
  assert.match(body, /return this\.ready \? this\.schemaProblem : ''/);
  assert.doesNotMatch(SERVICE_CODE, /\bisV2\s*\(|\bisMigrated\s*\(/);
});

test('v2-only：没有读模式开关，也没有已删除的迁移门槛', () => {
  assert.doesNotMatch(SERVICE_CODE, /\bisMigrated\s*\(/);
  assert.doesNotMatch(SERVICE_CODE, /\breadMode\s*\(/);
  assert.doesNotMatch(SERVICE_CODE, /\bsetReadMode\s*\(/);
  assert.doesNotMatch(SERVICE_CODE, /\buseV2\s*\(/);
  assert.doesNotMatch(SERVICE_CODE, /AppStorage/);
});

test('readDay 只读 records.json + deleted.jsonl + restore.jsonl，并应用 visibleRecords', () => {
  assert.match(SERVICE_CODE, /timelineDayPath\(date\)/);
  assert.match(SERVICE_CODE, /records\.json/);
  assert.match(SERVICE_CODE, /DELETED_FILE_NAME/);
  assert.match(SERVICE_CODE, /RESTORE_FILE_NAME/);
  const body = methodBody(SERVICE_CODE, 'readDay');
  assert.match(body, /visibleRecords\(day\.day, day\.deleted, day\.restored\)/);
  assert.doesNotMatch(body, /day\.allRecords/);
});

test('pendingRecords 走 openRecords（closed_at 派生），不用 done / 不碰 open.jsonl', () => {
  const body = methodBody(SERVICE_CODE, 'pendingRecords');
  assert.match(body, /openRecords\(loaded\.day, loaded\.deleted, loaded\.restored\)/);
  assert.doesNotMatch(body, /\.done\b/);
  assert.doesNotMatch(body, /openIndexStore/);
});

test('每个公开读方法都有 try/catch，异常只记一条 [tl] 日志并返回空', () => {
  for (const name of ['ensureReady', 'listDates', 'readDay', 'readAll', 'pendingRecords', 'readSummaryText']) {
    const body = methodBody(SERVICE_CODE, name);
    assert.match(body, /try\s*\{/, `${name}() 缺 try`);
    assert.match(body, /catch\s*\(/, `${name}() 缺 catch`);
  }
  const logs = SERVICE.match(/console\.info\('\[tl\]/g) || [];
  assert.ok(logs.length >= 6, `期望至少 6 条 [tl] 日志，实际 ${logs.length}`);
});

test('fresh start：读方法只判 ready，空仓库返回 [] 且无 banner', () => {
  for (const name of ['readDay', 'readAll', 'pendingRecords']) {
    const body = methodBody(SERVICE_CODE, name);
    assert.match(body, /if \(!this\.isReady\(\)/, `${name}() 必须以 ready 为唯一前置`);
    assert.match(body, /return \[\]/, `${name}() 必须返回空数组`);
  }
});

test('非法日历日目录 2026-13-99 被跳过：不进 listDates、不被读取，且记一条计数日志', () => {
  const body = methodBody(SERVICE_CODE, 'listDates');
  assert.match(body, /if \(!DATE_KEY_RE\.test\(name\)\)/);
  assert.match(body, /if \(!this\.isCalendarDate\(name\)\)/);
  assert.match(body, /skipped \+= 1/);
  assert.match(body, /console\.info\('\[tl\] skipped invalid day dirs=' \+ skipped\)/);
  assert.ok(
    body.indexOf('this.isCalendarDate(name)') < body.indexOf('dates.push(name)'),
    '日历校验必须发生在 dates.push 之前'
  );
  // 对真实源码方法体求值：形状命中但非日历日的目录判非法
  assert.equal(calendarCheck('2026-13-99'), false);
  assert.equal(calendarCheck('2026-02-30'), false);
  // 直接按非法日期读也不能落盘；两处守卫都在读文件之前
  for (const name of ['readDay', 'readSummaryText']) {
    const read = methodBody(SERVICE_CODE, name);
    assert.match(read, /!this\.isCalendarDate\(date\)/, `${name}() 必须拒绝非法日历日`);
    assert.ok(read.indexOf('isCalendarDate(date)') < read.indexOf('try'), `${name}() 必须在读文件前拒绝`);
  }
});

test('合法闰日目录 2028-02-29 被接受：本地 new Date 往返校验通过', () => {
  assert.equal(calendarCheck('2028-02-29'), true);
  assert.equal(calendarCheck('2028-02-28'), true);
  assert.equal(calendarCheck('2026-02-29'), false); // 非闰年
  assert.equal(calendarCheck('0000-01-01'), false); // 年份下界
  const body = methodBody(SERVICE_CODE, 'isCalendarDate');
  assert.match(body, /if \(year < 1 \|\| year > 9999\)/);
  assert.match(body, /new Date\(year, month - 1, day\)/);
  assert.match(body, /probe\.setFullYear\(year\)/);
  assert.match(body, /probe\.getFullYear\(\) === year && probe\.getMonth\(\) === month - 1 && probe\.getDate\(\) === day/);
});

test('服务不调用 openIndexStore / reconcile，也不建立派生索引', () => {
  assert.doesNotMatch(SERVICE_CODE, /openIndexStore/);
  assert.doesNotMatch(SERVICE_CODE, /\breconcile\s*\(/);
  assert.doesNotMatch(SERVICE_CODE, /OPEN_INDEX|openIndex/);
});

test('服务导出契约要求的完整 API 与单例', () => {
  for (const name of [
    'ensureReady', 'isReady', 'schemaProblemText',
    'listDates', 'readDay', 'readAll', 'pendingRecords', 'readSummaryText'
  ]) {
    assert.match(SERVICE_CODE, new RegExp(`\\b${name}\\s*\\(`), `缺少 API ${name}`);
  }
  assert.match(SERVICE_CODE, /export class TimelineStore/);
  assert.match(SERVICE_CODE, /export const timelineStore: TimelineStore = new TimelineStore\(\)/);
});

// ---------------------------------------------------------------- 首页：最小 flag 接线

test('Index 导入 timelineStore，并在 bootstrap 中于 scheduleStore 之后 ensureReady', () => {
  assert.match(INDEX_CODE, /import \{ timelineStore \} from '\.\.\/services\/timelineStore'/);
  const body = methodBody(INDEX_CODE, 'bootstrap');
  assert.match(body, /await scheduleStore\.ensureReady/);
  assert.match(body, /await timelineStore\.ensureReady/);
  assert.ok(
    body.indexOf('scheduleStore.ensureReady') < body.indexOf('timelineStore.ensureReady'),
    'timelineStore.ensureReady 必须排在 scheduleStore.ensureReady 之后'
  );
});

test('reload 无条件读 v2：未完成 tab 走 pendingSorted，今日 tab 走 readDay', () => {
  const body = methodBody(INDEX_CODE, 'reload');
  assert.match(body, /this\.tab === 'pending'\s*\n\s*\? this\.pendingSorted\(\)/);
  assert.match(body, /: inSpace\(timelineStore\.readDay\(this\.selectedDate\), DEFAULT_SPACE\)/);
  assert.doesNotMatch(body, /scheduleStore\.readDay|openIndexStore\.pendingRecords|timelineStore\.useV2\(\)/);
});

test('reload 只读 timelineStore，不触发 v1 写入或对账', () => {
  const body = methodBody(INDEX_CODE, 'reload');
  assert.match(body, /timelineStore\.readDay\(this\.selectedDate\)/);
  assert.match(body, /this\.pendingSorted\(\)/);
  assert.match(methodBody(INDEX_CODE, 'pendingSorted'), /timelineStore\.pendingRecords\(\)/);
  assert.doesNotMatch(body, /openIndexStore|reconcile|loadSummary/);
  assert.doesNotMatch(body, /appendRecord|saveText/);
});

test('reload 赋值后仍执行 refreshQuery + pruneSelection（筛选/排序逻辑不变）', () => {
  const body = methodBody(INDEX_CODE, 'reload');
  assert.match(body, /this\.refreshQuery\(\);/);
  assert.match(body, /this\.pruneSelection\(\);/);
  assert.ok(body.lastIndexOf('this.refreshQuery()') > body.indexOf('timelineStore.readDay'));
});

test('v2-only：无任何读模式开关/激活位的 AppStorage 写入', () => {
  for (const key of ['timeline.readMode', 'timeline.v2WriteEnabled', 'timeline.v1Retained']) {
    assert.equal(INDEX_CODE.includes(key), false, `首页不得写 ${key}`);
    assert.equal(SERVICE_CODE.includes(key), false, `服务不得写 ${key}`);
  }
  assert.doesNotMatch(INDEX_CODE, /timelineModeSwitch|v2ActivationService/);
});

test('bootstrap 走空仓库起点：没有 unmigrated 态与迁移入口，不写 v1 索引', () => {
  const body = methodBody(INDEX_CODE, 'bootstrap');
  assert.match(body, /await timelineStore\.ensureReady/);
  assert.doesNotMatch(body, /unmigrated|isMigrated|Migration|迁移/);
  assert.doesNotMatch(body, /openIndexStore|reconcile\(/);
  assert.doesNotMatch(INDEX_CODE, /import \{ openIndexStore \}/);
});

test('onPageShow / reconcileSavedRow 不再做任何 v1 对账写盘', () => {
  const onShow = methodBody(INDEX_CODE, 'onPageShow');
  assert.doesNotMatch(onShow, /reconcileIfDue/);
  const saved = methodBody(INDEX_CODE, 'reconcileSavedRow');
  assert.doesNotMatch(saved, /openIndexStore\.reconcile\(\)/);
});

test('页头注释与 PageLayout 结构未被本模块改动', () => {
  assert.match(INDEX, /页头唯一动作「⚙ 设置」/);
  assert.match(INDEX, /页头 AI 汇总入口已删除/);
  assert.match(INDEX_CODE, /PageLayout/);
});

// ---------------------------------------------------------------- 纯模型契约（编译产物真实行为）

test('parseSchemaMarker：版本 3 判为不支持（服务据此标记只读）', () => {
  const marker = parseSchemaMarker('{"schemaVersion":3}');
  assert.equal(marker.ok, false);
  assert.equal(marker.version, 3);
});

test('parseSchemaMarker：版本 2 判为通过（正常 v2 仓库）', () => {
  const marker = parseSchemaMarker('{"schemaVersion":2}');
  assert.equal(marker.ok, true);
  assert.equal(marker.version, 2);
});
