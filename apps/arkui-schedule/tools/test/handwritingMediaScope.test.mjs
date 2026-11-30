// mod-app-handwriting-media-scope（R7 / audit-sync R1）：手写媒体必须跟着记录走，
// 落在 `timeline/<date>/media/<sha16>.jpg`（契约 §5，可上传、跨设备可见），
// 不能再写设备私有 `devices/<id>/attachments/*.zip`（上传口径排除，别的设备永远看不到）。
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
  mediaFileName, mediaRepoPath, dateKeyOfArchive, dayArchiveName, TIMELINE_DIR_NAME
} = await import('../.build/model/attachments.js');
const {
  isUploadableTimelinePath, partitionDirtyPaths, stagePathsForCycle, timelineDayOfPath
} = await import('../.build/model/syncUploadScope.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const SRC = (rel) => stripComments(readFileSync(join(ETS, rel), 'utf8'));

const SHA = 'ab12cd34ef567890abcdef0123456789abcdef0123456789abcdef0123456789';
const SHA16 = 'ab12cd34ef567890';
const DAY = '2026-12-01';

// ---------------------------------------------------------- 1. 媒体路径就是契约路径

test('HW-01 媒体路径 = timeline/<date>/media/<sha16>.jpg，且在可上传范围内', () => {
  const path = mediaRepoPath(DAY, SHA);
  assert.equal(path, `${TIMELINE_DIR_NAME}/${DAY}/media/${SHA16}.jpg`);
  assert.equal(path, `timeline/${DAY}/media/${SHA16}.jpg`);
  assert.equal(mediaFileName(SHA), `${SHA16}.jpg`);
  // 记录里的 media[].file 与仓库里实际文件名必须是同一个判定点。
  assert.equal(mediaFileName(SHA), path.split('/').pop());
  assert.equal(isUploadableTimelinePath(path), true, '媒体路径必须可上传（否则又是一台设备可见）');
  assert.equal(timelineDayOfPath(path), DAY, '媒体归属记录所在日');
});

test('HW-02 sha 大小写归一 / 非法 sha 抛错 / 非法日期抛错（不拼可疑路径）', () => {
  assert.equal(mediaFileName(SHA.toUpperCase()), `${SHA16}.jpg`);
  assert.equal(mediaRepoPath(DAY, SHA.toUpperCase()), `timeline/${DAY}/media/${SHA16}.jpg`);
  assert.throws(() => mediaFileName('not-a-sha'), /sha256 不合法/);
  assert.throws(() => mediaRepoPath('2026-12-1', SHA), /日期不合法/);
  assert.equal(dayArchiveName(DAY), `${DAY}.zip`);
});

test('HW-03 由 archive 名反推日期：合法 zip 名给日期，别的一律空串（不猜）', () => {
  assert.equal(dateKeyOfArchive(`${DAY}.zip`), DAY);
  assert.equal(dateKeyOfArchive(' 2026-11-15.zip '), '2026-11-15');
  assert.equal(dateKeyOfArchive('2026-11-15'), '');
  assert.equal(dateKeyOfArchive('2026-11-15.zip.bak'), '');
  assert.equal(dateKeyOfArchive(''), '');
});

// ---------------------------------------------------------- 2. 上传口径：媒体进、devices 出

test('HW-04 周期提交集合包含当日媒体；devices/** 仍被排除（回归即红）', () => {
  const media = mediaRepoPath(DAY, SHA);
  const legacy = 'devices/phone-a/attachments/2026-12-01.zip';
  const staged = stagePathsForCycle([], [media, `${DAY}/../x`, legacy], [DAY]);
  assert.ok(staged.includes(media), '当日媒体必须进入提交集合');
  assert.ok(!staged.includes(legacy), 'devices/** 不得被提交（设备私有区）');
  assert.equal(isUploadableTimelinePath(legacy), false);
  const split = partitionDirtyPaths([media, legacy]);
  assert.deepEqual(split.uploadable, [media]);
  assert.deepEqual(split.notUploadable, [legacy]);
});

test('HW-05 非当日的媒体不进本轮提交（提交集合按 days 收敛，本轮没读它就不替它决定）', () => {
  const other = mediaRepoPath('2026-11-30', SHA);
  const staged = stagePathsForCycle([], [other], [DAY]);
  assert.deepEqual(staged, [], '不在本轮 days 内的日文件不提交');
  const stagedSame = stagePathsForCycle([], [other], ['2026-11-30']);
  assert.deepEqual(stagedSame, [other]);
});

// ---------------------------------------------------------- 3. 生产者：写共享媒体，不再写 devices zip

test('HW-06 archiveDay 只写共享媒体（timeline media），不再 zipUpsert 到设备私有目录', () => {
  const source = SRC('services/attachmentStore.ets');
  const at = source.indexOf('async archiveDay(');
  assert.ok(at > 0, 'archiveDay 必须存在');
  const body = source.slice(at, source.indexOf('async resolveImageUri('));
  assert.ok(body.includes('this.mediaPath('), 'archiveDay 必须写 mediaPath（timeline/<date>/media/<sha16>.jpg）');
  assert.ok(body.includes('this.mediaDir('), 'archiveDay 必须先确保共享媒体目录');
  assert.ok(!body.includes('zipUpsert('), 'archiveDay 不得再往 devices/** 写 zip');
  assert.ok(!body.includes('attachmentsDir()'), 'archiveDay 不得再定位设备私有 attachments 目录');
  // mediaDir() 必须真的拼出 <filesDir>/git-repo/timeline/<date>/media（与契约路径同域）。
  assert.ok(source.includes('/git-repo/${TIMELINE_DIR_NAME}/${day}/media'),
    'mediaDir 必须落在 <filesDir>/git-repo/timeline/<date>/media');
});

test('HW-07 读取顺序在 openMedia：解压缓存 → 共享媒体 → 旧 zip；resolveImageUri 只是兼容包装', () => {
  const source = SRC('services/attachmentStore.ets');
  const at = source.indexOf('async openMedia(');
  assert.ok(at > 0, 'openMedia 必须存在（详情/编辑页的取图入口，b30 起失败不抛而是给类型化原因）');
  const body = source.slice(at, source.indexOf('async archiveImageRefs(', at));
  const cacheAt = body.indexOf('this.cacheDir()');
  const mediaAt = body.indexOf('this.mediaPath(');
  const zipAt = body.indexOf('sync.zipRead(');
  assert.ok(cacheAt > 0, '必须先看解压缓存');
  assert.ok(mediaAt > 0, '必须看共享媒体');
  assert.ok(zipAt > 0, '必须保留旧 zip 回退（本机旧记录仍可看）');
  assert.ok(cacheAt < mediaAt && mediaAt < zipAt, '顺序必须是 缓存 → 共享媒体 → 旧 zip');
  // 单一实现（强化）：旧的 resolveImageUri 不得再自己走一遍解析，否则两份实现会漂移。
  const legacy = source.slice(source.indexOf('async resolveImageUri('), at);
  assert.ok(legacy.includes('this.openMedia('), 'resolveImageUri 必须委托 openMedia（唯一解析实现）');
  assert.equal(legacy.includes('sync.zipRead('), false, 'resolveImageUri 不得再保留第二份解压实现');
});

test('HW-08 旧实现注释不再宣称「仓库里只允许出现按天的 zip」', () => {
  const raw = readFileSync(join(ETS, 'services/attachmentStore.ets'), 'utf8');
  assert.ok(!raw.includes('仓库里只允许出现按天的 zip'),
    '该注释是旧口径（散图不进 git / 只允许 zip），会误导维护者把媒体又写回 devices');
});

test('HW-09 记录里的 media[].file 与落盘文件名同源（timelineWriteStore 不许自己 slice）', () => {
  const source = SRC('services/timelineWriteStore.ets');
  assert.ok(source.includes('mediaFileName('), 'mediaOf 必须复用 model/attachments.mediaFileName');
  assert.ok(!/slice\(0,\s*16\)/.test(source), '不得再出现第二份 slice(0,16) 文件名拼接');
});
