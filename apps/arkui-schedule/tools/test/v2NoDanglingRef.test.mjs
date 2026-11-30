// mod-app-record-no-dangling-ref —— v2 记录里不许再出现「没人会写的引用」（REVIEW-b25 P2-2）。
//
// 事实链（评审实测 + 本文件复核）：
//   1. 编辑器保存时 `components/RecordEditorView.ets:653` 给 `record.attachments` 赋值；
//   2. `services/timelineWriteStore.ets` 的「未知字段原样尾随」把 `attachments` 整段搬进 v2 记录
//      （`writtenFieldNames()` 没列它）；
//   3. `model/attachments.attachmentsFromMedia()` 造出来的 `archive:'<date>.zip'` / `entry:'<sha16>.jpg'`
//      指向一个**永远不会再被写**的按天 zip（`archiveDay()` 现在写 `timeline/<date>/media/<sha16>.jpg`），
//      而且 `<sha16>.jpg` 连旧 zip 的合法条目名都不是（旧条目是 `page-<N>-<sha8>.jpg`）。
//   结论：这条引用只在「读侧先查共享媒体」时侥幸不炸；任何信任 `archive/entry` 的读者（导出、
//   媒体迁移）都会拿到断链。契约 §5 规定媒体位置是**推导**的（`timeline/<date>/media/`），
//   所以落盘第二份位置声明本身就是违约——本模块按 §5 在写入侧丢弃该字段，并把例外写进契约。
//
// 前置：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/etsSource.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error !== null && typeof error === 'object' &&
          error.code === 'ERR_MODULE_NOT_FOUND' &&
          specifier.startsWith('.') && !specifier.endsWith('.js')) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  }
});

const {
  canonicalRecordLine, isV1OnlyRecordField, V1_ONLY_RECORD_FIELDS, withoutV1OnlyFields
} = await import('../.build/model/timeline.js');
const { mediaFileName, mediaRepoPath, attachmentsFromMedia } = await import('../.build/model/attachments.js');
const { buildRecordsText, planUpsert } = await import('../.build/model/timelineWrite.js');
const { imageEntryName, imageObjectFromSelection } = await import('../.build/model/pageObjects.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
const ETS = join(APP, 'entry', 'src', 'main', 'ets');
const ROOT = join(APP, '..', '..');
const readEts = (rel) => readFileSync(join(ETS, rel), 'utf8');

const DATE = '2026-12-01';
const SHA = 'ab12cd34ef567890abcdef0123456789abcdef0123456789abcdef0123456789';
const MEDIA_FILE = mediaFileName(SHA);

/** 记录里**已写出**的字段名（与 `timelineWriteStore.writtenFieldNames()` 同口径，VDR-06 会核对）。 */
const WRITTEN_FIELDS = [
  'id', 'ts', 'title', 'body', 'author', 'done', 'media', 'ai_processed', 'opened_at',
  'ocr_text', 'ai_structured', 'ocr_time', 'closed_at'
];

/**
 * 复刻写入侧的「v1 → v2 记录」尾部搬运规则，但判定函数用**生产代码里的那一个**
 * （`model/timeline.isV1OnlyRecordField`）。这样「名单被清空 / 判定被绕过」会直接让断言变红。
 */
function buildPersistedRecord(incoming, { applyFilter = true } = {}) {
  const media = attachmentsFromMedia(
    [{ file: MEDIA_FILE, sha256: SHA, pageIndex: 0 }], DATE
  ).map((item) => ({ file: item.name, sha256: item.sha256, pageIndex: item.pageIndex }));
  const out = {
    id: incoming.id,
    ts: incoming.ts,
    title: incoming.title,
    body: incoming.body,
    author: incoming.author,
    done: incoming.done,
    media,
    ai_processed: incoming.ai_processed,
    opened_at: incoming.ts
  };
  for (const key of Object.keys(incoming)) {
    if (WRITTEN_FIELDS.includes(key)) {
      continue;
    }
    if (applyFilter && isV1OnlyRecordField(key)) {
      continue;
    }
    out[key] = incoming[key];
  }
  return out;
}

/** 编辑器保存时交给写入侧的记录形状（含从 media[] 反推出来的 attachments[]）。 */
function editorShapedRecord(extra = {}) {
  const attachments = attachmentsFromMedia(
    [{ file: MEDIA_FILE, sha256: SHA, pageIndex: 0 }], DATE
  );
  return {
    id: 'm9x2k1-3fk',
    ts: `${DATE}T09:30:00+08:00`,
    title: '周会',
    body: '讨论同步方案',
    author: '我',
    done: false,
    ai_processed: false,
    attachments,
    ...extra
  };
}

// ---------------------------------------------------------------- 1. 死引用不再落盘

test('VDR-01 编辑器保存形状喂给写入侧：规范行里没有 attachments / archive / entry', () => {
  const persisted = buildPersistedRecord(editorShapedRecord());
  const line = canonicalRecordLine(persisted);
  assert.equal(line.includes('"attachments"'), false, `attachments 不得落盘：${line}`);
  assert.equal(line.includes('"archive"'), false, `archive 死引用不得落盘：${line}`);
  assert.equal(line.includes('"entry"'), false, `entry 死引用不得落盘：${line}`);
  assert.equal(line.includes('.zip'), false, `记录里不得出现按天 zip 名：${line}`);
  assert.ok(line.includes(`"media":[{"file":"${MEDIA_FILE}"`), `media[] 必须仍在：${line}`);
});

test('VDR-02 这个 fixture 真的有死引用（证明 VDR-01 不是空断言）', () => {
  const attachments = editorShapedRecord().attachments;
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].archive, `${DATE}.zip`, 'fixture 必须带 archive');
  assert.equal(attachments[0].entry, MEDIA_FILE, 'fixture 必须带 entry');
  // 去掉过滤后，死引用确实会出现在规范行里 —— 这正是修复前的状态。
  const unfiltered = canonicalRecordLine(buildPersistedRecord(editorShapedRecord(), { applyFilter: false }));
  assert.ok(unfiltered.includes('"archive"'), `未过滤时必须复现缺陷：${unfiltered}`);
  assert.ok(unfiltered.includes('"attachments"'));
});

test('VDR-03 名单只有一项且就是 attachments（多丢一个字段就算违约）', () => {
  assert.deepEqual([...V1_ONLY_RECORD_FIELDS], ['attachments']);
  assert.equal(isV1OnlyRecordField('attachments'), true);
  for (const safe of ['media', 'ocr_text', 'opened_at', 'closed_at', 'ocr_time', 'ai_structured', 'x']) {
    assert.equal(isV1OnlyRecordField(safe), false, `${safe} 不得被误伤`);
  }
});

test('VDR-04 契约 §3 未知字段仍然逐字节尾随（唯一例外之外的字段一个不少）', () => {
  const persisted = buildPersistedRecord(editorShapedRecord({ x: 1, custom_tag: 'abc' }));
  const line = canonicalRecordLine(persisted);
  assert.ok(line.includes('"x":1'), `未知字段必须保留：${line}`);
  assert.ok(line.includes('"custom_tag":"abc"'));
  // §3：已知字段按表序在前，未知字段排在末尾。
  const tail = line.slice(line.indexOf('"x":1'));
  assert.ok(tail.indexOf('"media"') === -1, '未知字段必须排在所有已知字段之后');
});

test('VDR-05 媒体位置只有一个推导来源：timeline/<date>/media/<sha16>.jpg', () => {
  assert.equal(mediaRepoPath(DATE, SHA), `timeline/${DATE}/media/${MEDIA_FILE}`);
  assert.equal(MEDIA_FILE, `${SHA.slice(0, 16)}.jpg`);
  const line = canonicalRecordLine(buildPersistedRecord(editorShapedRecord()));
  const mediaFile = /"media":\[\{"file":"([^"]+)"/.exec(line);
  assert.notEqual(mediaFile, null, '规范行必须带 media');
  assert.equal(mediaFile[1].includes('/'), false, 'media[].file 必须是不含路径的文件名（§5 P2-11）');
  assert.equal(mediaFile[1].includes('..'), false);
});

// ---------------------------------------------------------------- 2. 写入侧真的走了判定点

test('VDR-06 写入侧的尾部搬运必须调用 isV1OnlyRecordField（删掉判定即红）', () => {
  const store = stripComments(readEts('services/timelineWriteStore.ets'));
  const at = store.indexOf('const written: Set<string> = this.writtenFieldNames(out);');
  assert.ok(at > 0, '找不到尾部搬运循环（结构漂移请同步更新本断言，不要删）');
  const loop = store.slice(at, at + 400);
  assert.ok(loop.includes('isV1OnlyRecordField(key)'),
    `尾部搬运必须按名单排除 v1 遗留字段：${loop.replace(/\s+/g, ' ')}`);
  assert.ok(/if\s*\(\s*written\.has\(key\)\s*\|\|\s*isV1OnlyRecordField\(key\)\s*\)/.test(loop),
    '排除必须与已写字段同一处短路，不得另开一条容易漏的分支');
  assert.ok(store.includes("from '../model/timeline'") || store.includes("from '../model/timeline.js'"));
});

test('VDR-07 writtenFieldNames 不得把 attachments 当成「已写字段」（否则排除逻辑形同虚设）', () => {
  const store = stripComments(readEts('services/timelineWriteStore.ets'));
  const at = store.indexOf('private writtenFieldNames(');
  assert.ok(at > 0);
  const body = store.slice(at, at + 900);
  assert.equal(body.includes("'attachments'"), false,
    'attachments 不允许通过 writtenFieldNames 消失：排除必须走名单，读起来才有唯一解释');
});

test('VDR-08 记录只写一个媒体索引：写入侧不得再拼第二份位置声明', () => {
  const store = stripComments(readEts('services/timelineWriteStore.ets'));
  for (const forbidden of ["archive:", "entry:", "'.zip'", '".zip"']) {
    assert.equal(store.includes(forbidden), false, `写入侧不得构造媒体位置声明：${forbidden}`);
  }
  assert.ok(store.includes('mediaFileName('), 'media[].file 必须来自唯一判定点 mediaFileName()');
});

// ---------------------------------------------------------------- 3. 「没人会写」的那一侧

test('VDR-09 archiveDay 只写共享媒体，不再产出按天 zip（死引用的成因）', () => {
  const store = stripComments(readEts('services/attachmentStore.ets'));
  const at = store.indexOf('async archiveDay(');
  assert.ok(at > 0, '找不到 archiveDay()');
  const body = store.slice(at, at + 1400);
  assert.equal(body.includes('zipUpsert('), false, 'archiveDay 不得再写 zip');
  assert.equal(body.includes('attachmentsDir('), false, 'archiveDay 不得再碰 devices/** 附件目录');
  assert.ok(body.includes('mediaPath('), 'archiveDay 必须写共享媒体');
});

test('VDR-10 旧 zip 的条目名规则与本记录里的 entry 不一致（所以 entry 天生就是死引用）', () => {
  const attachments = readEts('model/attachments.ts');
  assert.match(attachments, /const ZIP_ENTRY_RE = \/\^page-\(\\d\{1,3\}\)-\(\[0-9a-f\]\{8\}\)\\\.jpg\$\//,
    '旧 zip 条目名规则必须是 page-<N>-<sha8>.jpg');
  // 记录里的 entry 是 <sha16>.jpg，永远匹配不上这条规则 —— 没有读者能拿它取到字节。
  assert.equal(/^page-\d{1,3}-[0-9a-f]{8}\.jpg$/.test(MEDIA_FILE), false);
});

// ---------------------------------------------------------------- 4. 已落盘旧行（REVIEW-b27 §I3 P1-1）

/** 一条合法的 v2 记录（写入侧自检要求 id/ts/title/body/author/done/media/ai_processed/opened_at 齐全）。 */
function v2Record(extra = {}) {
  return {
    id: 'm9x2k1-3fk',
    ts: `${DATE}T09:30:00+08:00`,
    title: '周会',
    body: '讨论同步方案',
    author: '我',
    done: false,
    media: [{ file: MEDIA_FILE, sha256: SHA, pageIndex: 0 }],
    ai_processed: false,
    opened_at: `${DATE}T09:30:00+08:00`,
    ...extra
  };
}

/**
 * 一条**已经落盘**的旧行：b27 之前写进去的 `attachments[archive,entry]` 死引用 + 一个未知扩展字段。
 * 它不是「本次进站的那条」，所以写入侧 `toTimelineRecord()` 的过滤根本不会经过它 ——
 * 评审正是用这种行证明「旧行会被重新持久化」（`.tmp/b27-review/dangling-print.out`）。
 */
function legacyRow(extra = {}) {
  return v2Record({
    id: 'legacy-1',
    ts: `${DATE}T08:00:00+08:00`,
    opened_at: `${DATE}T08:00:00+08:00`,
    body: '旧行',
    attachments: attachmentsFromMedia([{ file: MEDIA_FILE, sha256: SHA, pageIndex: 0 }], DATE),
    x: 1,
    ...extra
  });
}

test('VDR-11 planUpsert 重新规范化当日所有行：旧行里的死引用也必须消失', () => {
  const plan = planUpsert(DATE, [legacyRow()], v2Record());
  assert.equal(plan.ok, true, `写计划必须成功：${plan.reason}`);
  assert.equal(plan.text.includes('"attachments"'), false, `旧行的 attachments 不得留在字节里：\n${plan.text}`);
  assert.equal(plan.text.includes('"archive"'), false, '旧行的 archive 不得留在字节里');
  assert.equal(plan.text.includes('"entry"'), false, '旧行的 entry 不得留在字节里');
  assert.ok(plan.text.includes('"id":"legacy-1"'), '只删字段，不删行：旧行本身必须还在');
  assert.ok(plan.text.includes(`"file":"${MEDIA_FILE}"`), '旧行的 media[] 必须原样保留（它是唯一媒体索引）');
  assert.ok(plan.text.includes('"x":1'), '其它未知字段仍按 §3 尾随保留');
});

test('VDR-12 封堵点在 buildRecordsText（union 合并 / 导入走同一条路），且对照证明旧行本来带死引用', () => {
  const before = canonicalRecordLine(legacyRow());
  assert.ok(before.includes('"attachments"'), `对照：没过写入侧时旧行确实带死引用 —— ${before}`);
  assert.ok(before.includes('"archive"'));
  const text = buildRecordsText(DATE, [legacyRow()]);
  assert.notEqual(text, '', '合法旧行必须能写出来（解析自检通过）');
  assert.equal(text.includes('"attachments"'), false);
  assert.equal(text.includes('"archive"'), false);
  assert.ok(text.includes('"id":"legacy-1"'), '旧行本身必须保留');
  assert.ok(text.includes('"x":1'), '未知字段仍逐字节尾随');
});

test('VDR-13 契约 §5 与代码同口径：句中写明「每一行（含旧行）」，实现点就是 withoutV1OnlyFields', () => {
  const contract = readFileSync(join(ROOT, 'docs', 'DATA-CONTRACT-v2.md'), 'utf8');
  assert.ok(contract.includes('对**每一行**生效，含此前落盘的旧行'),
    '契约必须把「旧行也会被清」写成可测句子（只写「新写入」就是宽于代码的承诺）');
  assert.ok(contract.includes('withoutV1OnlyFields('), '契约必须点名唯一实现点，改名时两边一起改');
  assert.ok(contract.includes('从未再被写入的日文件在磁盘上仍可能保留该字段'),
    '契约必须如实说明未重写日的磁盘残留，否则又变成承诺大于事实');
  const writer = stripComments(readEts('model/timelineWrite.ts'));
  assert.ok(writer.includes('withoutV1OnlyFields(records[index])'),
    'buildRecordsText 必须对每一行调用剔除点（把过滤挪回进站映射 = 旧行复活）');
  const timeline = stripComments(readEts('model/timeline.ts'));
  assert.match(timeline, /export function withoutV1OnlyFields\(/);
  assert.ok(timeline.includes('isV1OnlyRecordField(keys[i])'), '剔除点必须复用同一份名单判定');
});

test('VDR-14 契约把「第二份位置声明」限定在 attachments[]/media[]：pageObjects 是不透明扩展字段', () => {
  const contract = readFileSync(join(ROOT, 'docs', 'DATA-CONTRACT-v2.md'), 'utf8');
  assert.ok(contract.includes('不属于本句的「媒体索引」范围'),
    '契约必须显式排除 pageObjects[]，否则那句话又宽于代码（REVIEW-b27 §I3 P2-2）');
  assert.ok(contract.includes('`pageObjects[]`'), '边界句必须点名 pageObjects[]');
  // 代码事实（边界句依赖这三条）：pageObjects 不是 v1 遗留字段、不被丢弃、name 仍按 image-<sha8>.<ext> 产出
  assert.equal(isV1OnlyRecordField('pageObjects'), false);
  assert.equal(imageEntryName(SHA, 'jpg'), `image-${SHA.slice(0, 8)}.jpg`);
  assert.equal(imageObjectFromSelection('file:///x/a.jpg', 100, 50, SHA).entry, `image-${SHA.slice(0, 8)}.jpg`);
  // 不透明字符串字段写回时逐字节保留（§3），所以「记录里没有第二份位置声明」不能覆盖它
  const doc = `{"version":2,"pages":{"p1":[{"id":"image-${SHA.slice(0, 8)}","kind":"image","name":"${MEDIA_FILE}"}]}}`;
  const text = buildRecordsText(DATE, [v2Record({ pageObjects: doc })]);
  assert.ok(text.includes(JSON.stringify(doc)), 'pageObjects 必须作为不透明字符串原样写出');
});
