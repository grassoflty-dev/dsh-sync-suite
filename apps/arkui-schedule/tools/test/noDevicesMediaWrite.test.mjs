// mod-app-no-devices-media-write —— 「本机不再往 devices/** 写任何媒体」的可执行事实。
//
// 背景：b25 之后 `services/attachmentStore.ets` 的文件头写着
// 「旧 devices/<id>/attachments/*.zip / <sha256>.png 只读兼容，不再新写」，
// 但同一文件里 `archiveImages()` 仍在 `zipUpsert` 一个按天 zip（`:252` / `:266`，
// 调用方 `entry/src/harmony/ets/pages/Handwriting.ets:1198` 是活路径），
// 死的 `savePageAttachment()` 也还在写 `devices/<id>/attachments/<sha256>.png`。
// 评审的结论是「言过其实」（REVIEW-b25 P2-1 / §D(i)）。
//
// 本文件把「言」和「行」钉在一起：
//   * DWP-01..05：写侧入口（zipUpsert / attachmentsDir / attachmentPath / dayArchiveName）
//     在整个 entry/src 里只剩**读取兼容**的用法，任何新写入口立刻变红；
//   * DWP-06..08：被删掉的四个符号不许回来（源码级，注释剥离后查）；
//   * DWP-09..12：文件头与 toast 文案说的就是代码做的事（媒体写 timeline，插图只在本机）。
//
// 前置：无需 tsc（纯源码断言），但整套测试约定仍先跑 tsc。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/etsSource.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
const SRC = join(APP, 'entry', 'src');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      walk(full, out);
      continue;
    }
    if (name.endsWith('.ts') || name.endsWith('.ets')) {
      out.push(full);
    }
  }
  return out;
}

const SOURCES = walk(SRC).map((full) => ({
  rel: relative(SRC, full).replace(/\\/g, '/'),
  raw: readFileSync(full, 'utf8'),
  code: stripComments(readFileSync(full, 'utf8'))
})).filter((item) => !item.rel.startsWith('ohosTest/'));

const byRel = (rel) => {
  const hit = SOURCES.find((item) => item.rel === rel);
  assert.notEqual(hit, undefined, `源文件不存在（路径漂移请更新本测试，不要删断言）：${rel}`);
  return hit;
};

/** 某文件里某符号出现的行号列表（只给失败信息，不参与判定）。 */
function linesOf(item, needle) {
  const lines = item.code.split('\n');
  const hits = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].includes(needle)) {
      hits.push(index + 1);
    }
  }
  return hits;
}

// ---------------------------------------------------------------- 1. 写入口只剩「读兼容」

test('DWP-01 zipUpsert 只允许存在于 GitSyncService（桥的 zip 写实现），业务层一个都不许有', () => {
  const files = SOURCES.filter((item) => item.code.includes('zipUpsert(')).map((item) => item.rel);
  assert.deepEqual(files, ['main/ets/services/GitSyncService.ets'],
    `业务层又出现了 zip 写入口（devices/** 媒体写入的必经点）：${files.join(', ')}`);
});

test('DWP-02 attachmentsDir()（devices/<id>/attachments 的路径来源）只允许出现在两个 store 里', () => {
  const allowed = [
    'main/ets/services/attachmentStore.ets',
    'main/ets/services/scheduleStore.ets'
  ];
  const offenders = SOURCES
    .filter((item) => item.code.includes('attachmentsDir(') && !allowed.includes(item.rel))
    .map((item) => `${item.rel}:${linesOf(item, 'attachmentsDir(')[0]}`);
  assert.deepEqual(offenders, [], `新的 devices/** 附件目录调用点：${offenders.join(', ')}`);
});

test('DWP-03 attachmentPath()/attachmentUri() 只做读取：attachmentStore 内调用点都在只读方法里', () => {
  const store = byRel('main/ets/services/attachmentStore.ets');
  // attachmentPath 的定义 + 只读消费点（attachmentUri / hasAttachment / readAttachmentSync / openMedia）
  const pathCalls = linesOf(store, 'this.attachmentPath(');
  assert.equal(pathCalls.length, 4, `attachmentPath 的消费点应为 4 处（attachmentUri/hasAttachment/readAttachmentSync/openMedia），实际 ${pathCalls.join(',')}`);
  for (const method of ['attachmentUri(', 'hasAttachment(', 'readAttachmentSync(', 'openMedia(']) {
    assert.ok(store.code.includes(method), `只读方法不见了：${method}`);
  }
  // b30：详情/编辑页不再拿 attachmentUri 当「破图前的兜底种子」——缺媒体要渲染「媒体待迁移」占位。
  const detail = byRel('main/ets/components/RecordDetailView.ets');
  assert.ok(detail.code.includes('openMedia('), 'RecordDetailView 必须走 openMedia（可读/不可读同一分支）');
  assert.equal(detail.code.includes('attachmentUri('), false,
    'RecordDetailView 不得再把 attachmentUri 当初始 seed（那正是一个会破图的 file:// URI）');
  const editor = byRel('main/ets/components/RecordEditorView.ets');
  assert.ok(editor.code.includes('openMedia('), 'RecordEditorView 的缩略图也必须走 openMedia');
  assert.equal(editor.code.includes('attachmentUri('), false, '编辑页不得再直接渲染 attachmentUri（一排破图）');
});

test('DWP-04 devices/** 下的按天 zip 名不再被任何服务层代码构造（只剩 .slice(0,10) 取日期）', () => {
  const services = SOURCES.filter((item) => item.rel.startsWith('main/ets/services/'));
  const offenders = [];
  for (const item of services) {
    for (const line of localLines(item, 'dayArchiveName(')) {
      if (!line.includes('.slice(0, 10)')) {
        offenders.push(`${item.rel}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    `dayArchiveName() 只能用来取 YYYY-MM-DD（zip 名 = 没人写的死引用）：\n${offenders.join('\n')}`);
});

function localLines(item, needle) {
  return item.code
    .split('\n')
    .filter((line) => line.includes(needle) || (line.includes('dayArchiveName(') && needle === 'dayArchiveName('))
    .filter((line) => line.includes(needle));
}

test('DWP-05 写盘原语不得以 devices/** 路径为目标（新增写入口即红）', () => {
  // 只看「写原语 + 危险目标」这一组精确形状，避免用大窗口误判（resolveImageUri 里既有读 zip
  // 又有写 cache，窗口法会假红）。任何一条出现 = 媒体又进了设备私有区。
  const forbidden = [
    'writeFileSync(this.attachmentPath',
    'writeFileSync(this.attachmentsDir',
    'zipUpsert(this.attachmentPath',
    'zipUpsert(`${this.attachmentsDir',
    'zipWriteBundle(this.attachmentPath',
    'mkdirSync(this.attachmentsDir'
  ];
  const offenders = [];
  for (const item of SOURCES) {
    for (const shape of forbidden) {
      if (item.code.includes(shape)) {
        offenders.push(`${item.rel} :: ${shape}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    `写盘原语以 devices/** 路径为目标（媒体被写进设备私有区）：\n${offenders.join('\n')}`);

  // 反方向再钉一次：attachmentStore 里每个写盘的**目标**都必须是「共享媒体 / 本机源图 / 解压缓存」。
  const store = byRel('main/ets/services/attachmentStore.ets');
  const targets = [];
  for (const line of store.code.split('\n')) {
    const matched = /this\.writeFileSync\(([^,]+),/.exec(line);
    if (matched !== null) {
      targets.push(matched[1].trim());
    }
  }
  const allowedTargets = ['target', 'path', 'cached', 'bytes']; // path 只来自 sourcePath()，VDR/DWP-10 另钉
  for (const target of targets) {
    assert.ok(allowedTargets.includes(target),
      `新的写盘目标不在允许清单里（必须显式审查它落在哪）：${target}`);
  }
  assert.equal(store.code.includes('writeFileSync(this.attachmentPath'), false,
    'devices/<sha256>.png 写入口不得回归');
});

// ---------------------------------------------------------------- 2. 被删的符号不许回来

test('DWP-06 archiveImages / ArchiveImageEntry 已删除，且不存在第二个 ZipEntryInput 构造点', () => {
  for (const symbol of ['archiveImages', 'ArchiveImageEntry']) {
    const offenders = SOURCES.filter((item) => item.code.includes(symbol)).map((item) => item.rel);
    assert.deepEqual(offenders, [], `${symbol} 不得回归（插图不再写 devices/**）：${offenders.join(', ')}`);
  }
  const zipEntries = SOURCES.filter((item) => item.code.includes('ZipEntryInput')).map((item) => item.rel);
  assert.deepEqual(zipEntries, ['main/ets/services/GitSyncService.ets'],
    `ZipEntryInput 只应留在桥的实现侧：${zipEntries.join(', ')}`);
});

test('DWP-07 attachmentStore 不再暴露写 devices/<sha256>.png 的方法（savePageAttachment / saveAttachment）', () => {
  const store = byRel('main/ets/services/attachmentStore.ets');
  for (const symbol of ['savePageAttachment', 'saveAttachment']) {
    // 同名的**采集端口**（pageCapture / OcrBatchManager 的 savePageAttachment）落的是本机源图，
    // 不是 devices/** 写入口；这里钉的是 attachmentStore 自己那两个已删除的方法与它们的调用方。
    assert.equal(store.code.includes(symbol), false,
      `attachmentStore.${symbol} 必须删除（它就是 devices/** 的 <sha256>.png 写入口）`);
    const callers = SOURCES
      .filter((item) => item.code.includes(`attachmentStore.${symbol}(`))
      .map((item) => item.rel);
    assert.deepEqual(callers, [], `不得有调用方再走 attachmentStore.${symbol}()：${callers.join(', ')}`);
  }
  assert.equal(store.code.includes('toChunks('), false, '只为 zip 打包而存在的 toChunks 也必须一起删除');
});

test('DWP-08 活调用点消失：Handwriting 不再 archiveImages，也不再在插图成功路径里写仓库', () => {
  const page = byRel('harmony/ets/pages/Handwriting.ets');
  assert.equal(page.code.includes('archiveImages'), false, 'archive 插图入口必须删掉');
  const at = page.code.indexOf('private async insertImageFromUri(');
  assert.ok(at > 0, '找不到 insertImageFromUri（结构漂移请同步更新，不要删断言）');
  const body = page.code.slice(at, at + 3200);
  assert.equal(body.includes('zipUpsert'), false);
  assert.equal(body.includes('dayArchiveName'), false);
  assert.ok(body.includes('saveImageJpeg('), '插图仍要落本机源图（否则插入功能直接坏）');
});

// ---------------------------------------------------------------- 3. 文案与代码一致

test('DWP-09 attachmentStore 文件头不再声称「不写 devices/**」同时留写入口', () => {
  const store = byRel('main/ets/services/attachmentStore.ets');
  const header = store.raw.slice(0, store.raw.indexOf('*/'));
  assert.ok(header.includes('不写 `devices/**`'), '文件头必须如实写明不写设备私有区');
  assert.equal(header.includes('不再新写'), false, '旧的含糊表述（「旧 zip 只读兼容，不再新写」）已不成立，必须改写');
  assert.equal(store.code.includes('zipUpsert('), false, '写侧一个 zip 入口都不能留');
});

test('DWP-10 saveImageJpeg 只写本机源目录：不碰 devices/**、不碰共享媒体', () => {
  const store = byRel('main/ets/services/attachmentStore.ets');
  const at = store.code.indexOf('saveImageJpeg(');
  assert.ok(at > 0);
  const body = store.code.slice(at, at + 900);
  assert.ok(body.includes('this.sourcePath('), '插图字节只落 attachments-src/<sha>.jpg');
  for (const forbidden of ['attachmentsDir(', 'attachmentPath(', 'zipUpsert(', 'mediaPath(']) {
    assert.equal(body.includes(forbidden), false, `saveImageJpeg 不得写仓库内的任何位置：${forbidden}`);
  }
});

test('DWP-11 手迹媒体写侧仍只有共享媒体（timeline/<date>/media/）', () => {
  const store = byRel('main/ets/services/attachmentStore.ets');
  const at = store.code.indexOf('async archiveDay(');
  assert.ok(at > 0);
  const body = store.code.slice(at, at + 1400);
  assert.ok(body.includes('this.mediaPath('));
  assert.ok(body.includes('this.mediaDir('));
  for (const forbidden of ['zipUpsert(', 'attachmentsDir(', 'attachmentPath(']) {
    assert.equal(body.includes(forbidden), false, `archiveDay 只写共享媒体：${forbidden}`);
  }
});

test('DWP-12 插图改走共享媒体后，注释必须说「跟随记录」而不是「只在本机」（b30 改写口径）', () => {
  const store = byRel('main/ets/services/attachmentStore.ets');
  assert.ok(/插图/.test(store.raw) && /共享媒体/.test(store.raw),
    'attachmentStore 必须写明插图也落共享媒体（mod-app-inserted-image-media）');
  assert.equal(store.raw.includes('插图仍属设备本地'), false,
    '旧口径（插图仍属设备本地）已被本批推翻，不得保留');
  const page = byRel('harmony/ets/pages/Handwriting.ets');
  assert.ok(page.raw.includes('插图') && page.raw.includes('共享媒体'),
    'Handwriting 的插图路径也要如实写「完成时进共享媒体」');
  assert.equal(page.raw.includes('插图只在本机可见'), false, '不得再声称插图只在本机可见');
});

// ---------------------------------------------------------------- 4. v1 devices/** 媒体写入方已整体删除，且不许重建

/**
 * b27 时这里的钉子还是「`services/gitMerge.ets`（唯一还写着 devices/** 媒体的文件）
 * 必须保持零 importer」；b31 R10 把这段死代码连同只服务于它的 `model/attachmentMerge.ts`
 * 一起删除了，于是本段从「钉住它不可达」升级成「钉住它不存在 + 不许重建」：
 *
 * - `services/gitMerge.ets` = v1「拉取后合并」服务，会把合并结果写回
 *   `devices/<id>/attachments/<date>.zip`（`liveArchivePath()` → `writeBytesFile()`），
 *   自 v2（`timeline/<date>/records.json` + `timeline/<date>/media/`）起就是零 importer；
 * - `model/attachmentMerge.ts` = 它专用的纯逻辑（汇总 / open.jsonl / 按天 zip 合并），
 *   唯一 importer 就是上面那个服务，所以随之删除。
 *
 * 现在三种复发形状都会立刻变红：文件回来 / 有人 import 回来 / `devices/**` 写盘原语回来。
 * 那次改动要么别做，要么按契约 §5 把媒体迁到 `timeline/<date>/media/`。
 */
const DEAD_V1_MERGE_FILES = ['main/ets/services/gitMerge.ets', 'main/ets/model/attachmentMerge.ts'];

test('DWP-13 v1 gitMerge 合并链已删除：文件不存在、零 importer、devices/** 写盘原语不许回来', () => {
  const resurrected = SOURCES
    .filter((item) => DEAD_V1_MERGE_FILES.includes(item.rel))
    .map((item) => item.rel);
  assert.deepEqual(resurrected, [],
    `v1 合并链（最后一段会写 devices/** 媒体的代码）又出现在源码树里：${resurrected.join(', ')}`);
  const importers = SOURCES
    .filter((item) =>
      /from\s+['"][^'"]*gitMerge['"]/.test(item.code) ||
      /import\s*\(\s*['"][^'"]*gitMerge/.test(item.code) ||
      /from\s+['"][^'"]*attachmentMerge['"]/.test(item.code) ||
      /import\s*\(\s*['"][^'"]*attachmentMerge/.test(item.code))
    .map((item) => item.rel);
  assert.deepEqual(importers, [],
    `有源文件 import 了已删除的 v1 合并模块（等于把 dead 路径接回活图）：${importers.join(', ')}`);
  // v1 那对写盘原语：`liveArchivePath()` 拼 devices/<id>/attachments/<date>.zip 路径，
  // `writeBytesFile()` 把字节写进去。两个名字在整棵源码树里必须一个不剩。
  // （`attachmentsDir()` 仍有只读兼容用法，由 DWP-02 管；「路径构造器 + 写盘」的组合由 DWP-14 管。）
  for (const symbol of ['liveArchivePath(', 'writeBytesFile(']) {
    const offenders = SOURCES.filter((item) => item.code.includes(symbol)).map((item) => item.rel);
    assert.deepEqual(offenders, [],
      `${symbol} 是 v1 devices/** 媒体写入原语，不得回归：${offenders.join(', ')}`);
  }
});

test('DWP-14 任何「写盘 + devices 路径构造器」的组合都算活写入（不再有豁免文件）', () => {
  const builders = ['liveAttachmentsDir(', 'liveArchivePath(', 'attachmentsDir(', 'attachmentPath(', 'dayArchiveName('];
  const writeApis = ['writeBytesFile(', 'writeFileSync(', 'writeBytes(', 'zipUpsert(', 'zipWriteBundle('];
  const offenders = [];
  for (const item of SOURCES) {
    // b31：v1 gitMerge 已删除，本用例的豁免文件随之取消 —— 每个源文件都要过。
    const lines = item.code.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      if (!writeApis.some((api) => lines[index].includes(api))) {
        continue;
      }
      const window = lines.slice(Math.max(0, index - 4), index + 3).join('\n');
      const hit = builders.find((builder) => window.includes(builder));
      if (hit !== undefined) {
        offenders.push(`${item.rel}:${index + 1} ${lines[index].trim().slice(0, 90)} ↔ ${hit}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    `活路径又把媒体写进 devices/**（判定上下文 = 写调用前后 4 行）：\n${offenders.join('\n')}`);
});
