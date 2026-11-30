// mod-app-inserted-image-media（b30 · 第 1 项）：手写板里**插入的图片**必须跟着记录走。
//
// 背景（docs/REVIEW-b27.md §4 P2-1 / docs/REVIEW-b25.md §C P2-1）：手迹页 JPEG 在 b25 已改成共享媒体
// `timeline/<date>/media/<sha16>.jpg`，但「插图」只落到本机 `attachments-src/`（b27 删掉 devices/** 写入口后
// 连那张没人读的 zip 也没有了），于是插图仍只在录制它的设备上、也不在记录的媒体索引里。
//
// 本文件把三件事钉在一起：
//   * IIM-01/02：纯逻辑——插图引用不能被「按页折叠」吃掉（一页可以有多张图），页序以稳定页 id 的**页序**为准；
//   * IIM-03/04/09：写侧——完成时把插图复制进共享媒体（与页截图同一落点/同一去重），且不写 `devices/**`；
//   * IIM-05/06/10：读回与日期——`media[]` 里同页多条媒体都能还原、编辑保存不丢引用，日期用记录自己的日期。
//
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
  attachmentsFromMedia, buildArchivedAttachmentRefs, buildImageAttachmentRefs,
  dateKeyOfArchive, dayArchiveName, mediaFileName
} = await import('../.build/model/attachments.js');
const { imageObjectRefs, makePageObject } = await import('../.build/model/pageObjects.js');
const { buildRecordsText } = await import('../.build/model/timelineWrite.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const HARMONY = join(HERE, '..', '..', 'entry', 'src', 'harmony', 'ets');
const SRC = (rel) => stripComments(readFileSync(join(ETS, rel), 'utf8'));
const PAGE_SRC = (rel) => stripComments(readFileSync(join(HARMONY, rel), 'utf8'));

const SHA_A = 'ab12cd34ef567890abcdef0123456789abcdef0123456789abcdef0123456789';
const SHA_B = 'ffeeddccbbaa9988ffeeddccbbaa9988ffeeddccbbaa9988ffeeddccbbaa9988';
const DAY = '2026-12-01';

const imageObject = (id, sha, name) =>
  makePageObject(id, 'image', { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }, { sha256: sha, name: name });

// ---------------------------------------------------------------- 1. 纯逻辑：引用不按页折叠

test('IIM-01 同一页的两张插图都保留引用（页截图构建器会按页折叠，正是本模块不能复用它）', () => {
  const pageOnly = buildArchivedAttachmentRefs([
    { sha256: SHA_A, pageIndex: 0 },
    { sha256: SHA_B, pageIndex: 0 }
  ], DAY);
  // 对照：按页折叠的旧构建器只剩一条 —— 证明「插图必须走另一个构建器」不是空话。
  assert.equal(pageOnly.length, 1, 'buildArchivedAttachmentRefs 按 pageIndex 折叠（对照事实）');

  const refs = buildImageAttachmentRefs([
    { sha256: SHA_A, pageIndex: 0 },
    { sha256: SHA_B, pageIndex: 0 },
    { sha256: SHA_A, pageIndex: 0 }
  ], DAY);
  assert.equal(refs.length, 2, '同页两张不同插图都必须保留，同一 (sha,page) 只保留一条');
  assert.deepEqual(refs.map((item) => item.sha256), [SHA_A, SHA_B], '同页按摘要排序，输出稳定');
  for (const ref of refs) {
    assert.equal(ref.archive, dayArchiveName(DAY));
    assert.equal(dateKeyOfArchive(ref.archive), DAY, 'archive 只用来反推记录所属日');
    assert.equal(mediaFileName(ref.sha256), `${ref.sha256.slice(0, 16)}.jpg`,
      '记录里的 media[].file 与仓库文件名必须是同一个判定点');
    assert.equal(ref.name, ref.entry, 'name/entry 与页引用的形状一致（都是旧 zip 条目名）');
    assert.match(ref.entry, /^page-\d+-[0-9a-f]{8}\.jpg$/,
      'entry 与页引用同形（只服务旧 zip 回退；真实字节在 timeline/<date>/media/）');
  }
});

test('IIM-02 页序以稳定页 id 的页序为准；非法/非图片对象跳过，同一 (sha,page) 去重', () => {
  const pages = {
    p1: [
      imageObject('i1', SHA_A, 'image-ab12cd34.jpg'),
      makePageObject('box1', 'box', { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }),
      imageObject('i2', 'not-a-sha', 'image-x.jpg'),
      imageObject('i3', SHA_A.toUpperCase(), 'image-ab12cd34.jpg')
    ],
    p2: [imageObject('i4', SHA_B, 'image-ffeeddcc.jpg')]
  };
  const refs = imageObjectRefs(pages, ['p2', 'p1', 'pX']);
  assert.deepEqual(refs, [
    { sha256: SHA_B, pageIndex: 0 },
    { sha256: SHA_A, pageIndex: 1 }
  ], '页序=pageIds 下标；框 / 坏 sha 跳过；同一页同一图只一条');
  assert.deepEqual(imageObjectRefs({}, []), [], '空页表给空结果');
  assert.deepEqual(imageObjectRefs({ p1: [imageObject('i1', SHA_A, 'a.jpg')] }, ['pX']), [],
    '页 id 不在 pageIds 里的对象不参与（不猜页序）');
});

// ---------------------------------------------------------------- 2. 写侧：插图进共享媒体

test('IIM-03 archiveImageRefs 只写共享媒体，按 sha16 去重，源图缺失跳过', () => {
  const store = SRC('services/attachmentStore.ets');
  const at = store.indexOf('async archiveImageRefs(');
  assert.ok(at > 0, 'attachmentStore 必须提供 archiveImageRefs（插图的共享媒体写入口）');
  const end = store.indexOf('private ensureDir(');
  assert.ok(end > at, '结构漂移：archiveImageRefs 之后应是内部实现区');
  const body = store.slice(at, end);
  assert.ok(body.includes('buildImageAttachmentRefs('), '引用必须由纯逻辑构建（不按页折叠）');
  assert.ok(body.includes('this.mediaPath('), '必须写 timeline/<date>/media/<sha16>.jpg');
  assert.ok(body.includes('this.mediaDir('), '必须先确保共享媒体目录');
  assert.ok(body.includes('this.fileExists(target)'), '必须按目标文件存在与否去重（同一张图只落一份）');
  assert.ok(body.includes('if (!sourceExists && !targetExists)'), '源图/共享媒体都没有时跳过该图，不阻塞其它图');
  for (const forbidden of ['zipUpsert(', 'attachmentsDir(', 'attachmentPath(', 'devices/']) {
    assert.equal(body.includes(forbidden), false, `插图写侧不得再碰设备私有区：${forbidden}`);
  }
  // 不新增第二套文件名规则：插图文件名同样来自 mediaFileName（由 mediaPath 内部使用）。
  assert.equal(body.includes('slice(0, 16)'), false, '不得自己拼 <sha16>.jpg');
});

test('IIM-04 完成流程把手写板里的插图交给共享媒体，并写成记录附件', () => {
  const page = PAGE_SRC('pages/Handwriting.ets');
  const start = page.indexOf('private async finish(');
  assert.ok(start > 0, '找不到 finish()（结构漂移请同步更新，不要删断言）');
  const finish = page.slice(start, start + 6000);
  assert.ok(finish.includes('imageObjectRefs(this.objectsByPage, ids)'),
    'finish() 必须按页序收集插图对象（稳定页 id → 页序）');
  assert.ok(finish.includes('this.archiveAttachments(result.attachments, imageRefs)'),
    '页截图与插图必须一起进归档（同一完成流程）');
  assert.ok(finish.includes("AppStorage.setOrCreate<string>('handwriting.attachments'"),
    '归档结果仍按既有边键交给编辑页（不新增第二套通道）');

  const archive = page.slice(page.indexOf('private async archiveAttachments('), page.indexOf('private resolveRecordDateKey('));
  assert.ok(archive.includes('attachmentStore.archiveImageRefs('), 'archiveAttachments 必须调用插图归档');
  assert.ok(archive.includes('pages.concat(pictures)'), '页引用 + 插图引用都要返回（不互相覆盖）');
  assert.ok(archive.includes('archiveDay('), '页截图的既有归档路径不得被替换掉');
});

test('IIM-09 插图归档不写 devices/**：写盘目标只有 mediaPath 的 target', () => {
  const store = SRC('services/attachmentStore.ets');
  const body = store.slice(store.indexOf('async archiveImageRefs('), store.indexOf('private ensureDir('));
  // 写盘目标只能是 target（来自 mediaPath）；DWP-05 的允许清单与此一致。
  const targets = [...body.matchAll(/this\.writeFileSync\(([^,]+),/g)].map((matched) => matched[1].trim());
  assert.deepEqual(targets, ['target'], `插图写盘目标必须只有 mediaPath 的 target：${targets.join(', ')}`);
});

// ---------------------------------------------------------------- 3. 读回 / 编辑保存

test('IIM-05 media[] 里同页多条媒体都能还原成页面视图（插图不会挤掉页截图）', () => {
  const media = [
    { file: mediaFileName(SHA_A), sha256: SHA_A, pageIndex: 0 },
    { file: mediaFileName(SHA_B), sha256: SHA_B, pageIndex: 0 }
  ];
  const refs = attachmentsFromMedia(media, DAY);
  assert.equal(refs.length, 2, '同页两条媒体都必须还原（读侧不按页折叠）');
  assert.deepEqual(refs.map((item) => item.sha256), [SHA_A, SHA_B]);
  assert.equal(refs[1].entry, mediaFileName(SHA_B), 'entry 与共享媒体文件名一致');

  // 写回：规范行必须保留两条 media（否则编辑一次就丢一张图）。
  const text = buildRecordsText(DAY, [{
    id: 'rec-1', ts: `${DAY}T10:00:00+08:00`, title: 't', body: '', author: '我',
    done: false, media: media, ai_processed: false, opened_at: `${DAY}T10:00:00+08:00`
  }]);
  assert.equal(text.includes(mediaFileName(SHA_A)), true, '规范行必须含第一张媒体的 file');
  assert.equal(text.includes(mediaFileName(SHA_B)), true, '规范行必须含第二张媒体的 file');
});

// ---------------------------------------------------------------- 3. 失败路径不许写死引用

test('IIM-07 源图与共享媒体都没有的插图不返回引用（不写悬空 media[]）；失败 toast 不承诺重试（REVIEW-b30 F5/F6）', () => {
  const store = SRC('services/attachmentStore.ets');
  const body = store.slice(store.indexOf('async archiveImageRefs('), store.indexOf('private ensureDir('));
  assert.ok(body.includes('if (!sourceExists && !targetExists)'),
    '两边都没有的插图必须跳过（否则记录里多一条永远落不了地的 media[]）');
  assert.ok(body.includes('const archived: Attachment[] = []'), '结果必须来自「收集清单」而不是全部候选');
  assert.ok((body.match(/archived\.push\(ref\)/g) ?? []).length === 2, '已存在与刚写入两条路径都要收集该引用');
  assert.ok(body.includes('return archived;'), '必须返回过滤后的清单');
  // 失败路径：返回已归档成功的页引用，且不承诺「下次完成会自动重试」（重开记录没有重载路径）。
  const page = PAGE_SRC('pages/Handwriting.ets');
  const archive = page.slice(page.indexOf('private async archiveAttachments('), page.indexOf('private resolveRecordDateKey('));
  assert.equal(archive.includes('下次完成时会再试'), false, '不得承诺代码做不到的自动重试');
  assert.ok(archive.includes('return pages;'), '失败时返回已归档的页引用（不引用没落地的插图）');
  assert.ok(archive.includes("message: '手迹已保存，共享媒体写入失败'"), 'toast 只陈述已发生的事实');
});

test('IIM-06 打开手写板传记录自己的日期（插图的媒体按记录日期落 timeline/<date>/media/）', () => {
  const editor = SRC('components/RecordEditorView.ets');
  const open = editor.slice(editor.indexOf('private openWritingBoard()'), editor.indexOf('private save()'));
  assert.ok(open.includes('const dateParam: string = parseDateKey(this.formDate) !== null'),
    '必须用 formDate（记录自己的日期）而不是首页选中的 defaultDate');
  assert.equal(open.includes('this.defaultDate.length === 10 ?'), false,
    '旧的 defaultDate 直取（会把媒体写到别的日目录）不得回归');
  assert.ok(open.includes("'date': dateParam"), '路由参数名不变（手写板 resolveRecordDateKey 读它）');
});

test('IIM-10 编辑页合并附件按 (sha256,pageIndex) 去重：同页的页截图 + 插图都要留住', () => {
  const editor = SRC('components/RecordEditorView.ets');
  const merge = editor.slice(editor.indexOf('function mergeAttachments('), editor.indexOf('@Component'));
  assert.ok(merge.includes('kept.sha256 === item.sha256 && kept.pageIndex === item.pageIndex'),
    '去重键必须含 pageIndex（只按 sha 去重会把同页的页截图/插图合并掉）');
});

// ---------------------------------------------------------------- 4. 文案与契约

test('IIM-08 「插图仍属设备本地」的旧口径已删除，契约 §5 点名插图进共享媒体', () => {
  const store = readFileSync(join(ETS, 'services', 'attachmentStore.ets'), 'utf8');
  const page = readFileSync(join(HARMONY, 'pages', 'Handwriting.ets'), 'utf8');
  for (const [name, text] of [['attachmentStore', store], ['Handwriting', page]]) {
    assert.equal(text.includes('插图仍属设备本地'), false, `${name} 不得再声称插图只在本机（本批已让它同步）`);
    assert.equal(text.includes('插图只在本机可见'), false, `${name} 不得再声称插图只在本机可见`);
  }
  const contract = readFileSync(join(HERE, '..', '..', '..', '..', 'docs', 'DATA-CONTRACT-v2.md'), 'utf8');
  const section = contract.slice(contract.indexOf('## 5. 媒体'), contract.indexOf('## 6. 未完成索引'));
  assert.ok(section.includes('插入的图片'), '契约 §5 必须点名插入的图片也进共享媒体');
  assert.ok(section.includes('media[]'), '契约 §5 必须说明插图由 media[] 索引');
});
