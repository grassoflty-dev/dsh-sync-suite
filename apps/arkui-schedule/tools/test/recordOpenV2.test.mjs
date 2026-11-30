// mod-app-record-open-v2：v2 是唯一写入路径，详情页 / 编辑页必须能从 `timeline/**` 读到记录，
// 并把记录里的 `media[]` 还原成 `attachments[]`（否则跨设备同步来的手迹显示 0 页，编辑保存还会丢媒体）。
// 前置：node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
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
  attachmentsFromMedia, mediaFileName, dateKeyOfArchive
} = await import('../.build/model/attachments.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const SRC = (rel) => stripComments(readFileSync(join(ETS, rel), 'utf8'));

const SHA_A = 'ab12cd34ef567890abcdef0123456789abcdef0123456789abcdef0123456789';
const SHA_B = 'ffeeddccbbaa9988ffeeddccbbaa9988ffeeddccbbaa9988ffeeddccbbaa9988';
const DAY = '2026-12-01';

// ---------------------------------------------------------- 1. media → attachments 映射

test('ROV-01 media[] 映射成页面视图：文件名/条目名/日期三者同源，按页序排序', () => {
  const refs = attachmentsFromMedia([
    { file: mediaFileName(SHA_B), sha256: SHA_B, pageIndex: 2 },
    { file: mediaFileName(SHA_A), sha256: SHA_A, pageIndex: 0 }
  ], DAY);
  assert.equal(refs.length, 2);
  assert.deepEqual(refs.map((item) => item.pageIndex), [0, 2], '必须按页序排序');
  const first = refs[0];
  assert.equal(first.sha256, SHA_A);
  assert.equal(first.name, mediaFileName(SHA_A), '显示名必须是共享媒体文件名');
  assert.equal(first.entry, mediaFileName(SHA_A), 'entry 必须与共享媒体文件名一致');
  assert.equal(first.archive, `${DAY}.zip`);
  // 读侧用 archive 反推日期去读 timeline/<date>/media/<sha16>.jpg —— 必须能反推回同一天。
  assert.equal(dateKeyOfArchive(first.archive), DAY);
});

test('ROV-02 非法条目逐条跳过，不猜、不指向可能不存在的图', () => {
  const refs = attachmentsFromMedia([
    { file: 'not-a-media.jpg', sha256: SHA_A, pageIndex: 0 },
    { file: mediaFileName(SHA_A), sha256: 'short', pageIndex: 1 },
    { file: mediaFileName(SHA_B), sha256: SHA_B, pageIndex: 3 },
    null
  ], DAY);
  assert.equal(refs.length, 1, '只有第三条合法');
  assert.equal(refs[0].sha256, SHA_B);
  assert.deepEqual(attachmentsFromMedia([], DAY), []);
  assert.deepEqual(attachmentsFromMedia(undefined, DAY), []);
  assert.deepEqual(attachmentsFromMedia([{ file: mediaFileName(SHA_A), sha256: SHA_A, pageIndex: 0 }], '2026-12-1'), [],
    '日期非法时整批跳过（不拼可疑目录）');
});

// ---------------------------------------------------------- 2. 读路径：v2 优先

test('ROV-03 timelineStore 提供 findById，并把 media 映射接进读路径', () => {
  const source = SRC('services/timelineStore.ets');
  assert.ok(/findById\(id: string\): ScheduleRecord \| null \{/.test(source),
    'timelineStore 必须提供 findById（详情/编辑页的 v2 读入口）');
  assert.ok(source.includes('attachmentsFromMedia('), '读路径必须调用唯一映射点');
  assert.ok(/asScheduleRecord\(record: TimelineRecord, date: string\)/.test(source),
    'asScheduleRecord 必须带日期参数（archive 由记录所在日派生）');
  assert.ok(!/asScheduleRecords\(visibleRecords\(day\.day, day\.deleted, day\.restored\)\)/
    .test(source), 'readDay 不得再丢掉 date 直接映射（会拿不到 media 归属日）');
});

test('ROV-04 详情页与编辑页都先查 v2，再退回 v1 设备目录', () => {
  for (const rel of ['components/RecordDetailView.ets', 'components/RecordEditorView.ets']) {
    const source = SRC(rel);
    const v2 = source.indexOf('timelineStore.findById(');
    const v1 = source.indexOf('scheduleStore.findByIdAny(');
    assert.ok(v2 > 0, `${rel} 必须调用 timelineStore.findById`);
    assert.ok(v1 > v2, `${rel} 的 v1 兼容查询必须排在 v2 之后（先 timeline 再 devices）`);
    assert.ok(source.includes("from '../services/timelineStore'"), `${rel} 必须 import timelineStore`);
  }
});

test('ROV-05 编辑保存仍把 attachments 带回写入器（媒体引用不被编辑动作抹掉）', () => {
  const editor = SRC('components/RecordEditorView.ets');
  assert.ok(editor.includes('record.attachments = this.attachments.slice();'),
    '编辑保存必须把（从 media 映射来的）attachments 原样写回');
  const writer = SRC('services/timelineWriteStore.ets');
  assert.ok(writer.includes('mediaFileName('), '写入器仍用同一判定点把 attachments 映射回 media');
});
