// mod-app-media-missing-honest（b30 · 第 2 项）：记录里的媒体文件缺失时，**不许渲染破图**。
//
// 契约：`docs/DATA-CONTRACT-v2.md` §5 P1-5 —— 媒体解包 / 搬运未落地前 `timeline/<date>/media/` 可能没有
// 对应文件，此时必须显示类型化占位 `媒体待迁移`，绝不显示破图、不触发重复加载。
// 现状（REVIEW-b25 §C P2-3 / REVIEW-b27 §4 P2-6）：详情页先把 `attachmentUri(sha)`（`devices/<id>/
// attachments/<sha>.png`，v2 起没有任何写入方）当种子，失败就保持它 → 破图；编辑页更直接，每条
// v2 记录的缩略图都是 `Image(attachmentUri(...))`，整排破图。
//
// 本文件把「纯映射 → 取图不抛 → 两个渲染面 → 文案」四层钉住：
//   * MMH-01/02：原因 → 一句话的映射（且占位标题逐字取契约）；
//   * MMH-03：`openMedia()` 失败返回类型化原因而不是抛异常（三种原因各有来源）；
//   * MMH-04/05/06：详情页与编辑页都用同一分支渲染占位、不再把 `attachmentUri` 当种子；
//   * MMH-07：契约条文仍在（本批不改契约），代码现在真的按它做。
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
  MEDIA_PLACEHOLDER, MEDIA_REASON_ATTACHMENT_ABSENT, MEDIA_REASON_BRIDGE_UNREADY, MEDIA_REASON_MISSING,
  mediaNeedsPlaceholder, mediaPlaceholderLine, mediaPlaceholderLineOf, mediaReasonDetail,
  mediaViewMissing, mediaViewReady
} = await import('../.build/model/mediaView.js');
const { mediaDayKey, mediaFileName } = await import('../.build/model/attachments.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const SRC = (rel) => stripComments(readFileSync(join(ETS, rel), 'utf8'));

const SHA = 'ab12cd34ef567890abcdef0123456789abcdef0123456789abcdef0123456789';
const DAY = '2026-12-01';

// ---------------------------------------------------------------- 1. 纯映射

test('MMH-01 占位文案逐字取契约；原因行复用既有错误文案，不新增词汇', () => {
  assert.equal(MEDIA_PLACEHOLDER, '媒体待迁移', '占位标题必须是契约 §5 P1-5 的原文');
  assert.equal(mediaReasonDetail(MEDIA_REASON_MISSING), '共享媒体与旧 zip 均缺失',
    '缺文件的原因行逐字取既有抛错短语');
  assert.equal(mediaReasonDetail(MEDIA_REASON_BRIDGE_UNREADY), '同步桥未就绪：无法解压附件',
    '桥未就绪的原因行逐字取既有抛错句子');
  assert.equal(mediaReasonDetail(MEDIA_REASON_ATTACHMENT_ABSENT), '附件不存在',
    '旧散图缺失的原因行逐字取既有抛错短语');
  assert.equal(mediaReasonDetail('something-else'), '共享媒体与旧 zip 均缺失',
    '未知原因按缺文件处理，不编造新说法');
  assert.equal(mediaPlaceholderLineOf(MEDIA_REASON_MISSING), '媒体待迁移：共享媒体与旧 zip 均缺失');
});

test('MMH-02 可读/不可读收敛成同一种形状：不可读时 uri 必须为空串', () => {
  const ready = mediaViewReady('file:///x/y.jpg');
  assert.deepEqual(ready, { ok: true, uri: 'file:///x/y.jpg', reason: '' });
  assert.equal(mediaNeedsPlaceholder(ready), false);
  assert.equal(mediaPlaceholderLine(ready), '', '可读时不得有占位文案');
  for (const reason of [MEDIA_REASON_MISSING, MEDIA_REASON_BRIDGE_UNREADY, MEDIA_REASON_ATTACHMENT_ABSENT]) {
    const missing = mediaViewMissing(reason);
    assert.deepEqual(missing, { ok: false, uri: '', reason: reason });
    assert.equal(mediaNeedsPlaceholder(missing), true);
    assert.ok(mediaPlaceholderLine(missing).startsWith(`${MEDIA_PLACEHOLDER}：`),
      '占位行必须以契约标题开头，后面接真实原因');
  }
});

test('MMH-03 mediaDayKey：archive 反推优先，记录日期兜底；都没有就空串（不猜）', () => {
  assert.equal(mediaDayKey(`${DAY}.zip`, '2026-11-30'), DAY, 'archive 反推优先');
  assert.equal(mediaDayKey('', DAY), DAY, '旧引用丢了 archive 时用记录日期兜底');
  assert.equal(mediaDayKey('not-a-zip', DAY), DAY);
  assert.equal(mediaDayKey('', '2026-12-1'), '', '日期非法不拼可疑路径');
  assert.equal(mediaDayKey('', ''), '');
  assert.equal(mediaFileName(SHA), `${SHA.slice(0, 16)}.jpg`);
});

// ---------------------------------------------------------------- 2. 取图不抛，给类型化原因

test('MMH-04 openMedia 不抛异常：三种失败各给一个类型化原因，成功给 URI', () => {
  const store = SRC('services/attachmentStore.ets');
  const at = store.indexOf('async openMedia(');
  assert.ok(at > 0, 'attachmentStore 必须提供 openMedia（详情/编辑页的唯一取图入口）');
  const body = store.slice(at, store.indexOf('async archiveImageRefs(', at));
  assert.equal(/\bthrow\b/.test(body), false, 'openMedia 不得抛异常（失败必须变成类型化原因）');
  assert.ok(body.includes('mediaViewReady('), '成功要走 mediaViewReady');
  assert.ok(body.includes('mediaViewMissing(MEDIA_REASON_ATTACHMENT_ABSENT)'), '旧散图缺失要给 media-attachment-absent');
  assert.ok(body.includes('mediaViewMissing(MEDIA_REASON_BRIDGE_UNREADY)'), '桥未就绪要给 media-bridge-unready');
  assert.ok(body.includes('mediaViewMissing(MEDIA_REASON_MISSING)'), 'zip 条目不存在要给 media-missing');
  assert.ok(body.includes('this.fileExists(this.attachmentPath(sha))'),
    '旧数据必须先看本机散图是否存在（不再无条件返回会破图的 URI）');
  assert.ok(body.includes('mediaDayKey(item.archive, dateKey)'), '共享媒体日期：archive 反推 + 记录日期兜底');
});

// ---------------------------------------------------------------- 3. 两个渲染面都不再显示破图

test('MMH-05 详情页：可读才渲染 Image，缺媒体渲染「媒体待迁移」占位并能说出原因', () => {
  const detail = SRC('components/RecordDetailView.ets');
  assert.ok(detail.includes('attachmentStore.openMedia('), '详情页必须走 openMedia');
  assert.equal(detail.includes('attachmentStore.attachmentUri('), false,
    '详情页不得再把 attachmentUri 当种子（那正是破图的来源）');
  assert.ok(detail.includes("uris.push(state.ok ? state.uri : '')"), '不可读时 URI 必须为空串');
  assert.ok(detail.includes("reasons.push(state.ok ? '' : state.reason)"), '不可读时必须保留类型化原因');
  const strip = detail.slice(detail.indexOf('AttachmentStrip()'), detail.indexOf('Actions()'));
  assert.ok(strip.includes('if (this.showMediaPlaceholder(index))'),
    '缩略图必须走「占位 / 图片」两个判定分支');
  assert.ok(strip.includes('} else if (this.showMediaImage(index)) {'), '可读媒体走图片分支');
  assert.ok(strip.includes('Text(MEDIA_PLACEHOLDER)'), '缺媒体分支渲染契约占位文案');
  assert.ok(strip.includes('mediaPlaceholderLineOf(reason)'),
    '点占位必须把类型化原因说出来（占位不是哑的）');
  const placeholder = strip.slice(strip.indexOf('if (this.showMediaPlaceholder(index))'), strip.indexOf('} else if (this.showMediaImage(index)) {'));
  assert.equal(placeholder.includes('Image('), false, '缺媒体分支不得渲染 Image（否则还是破图）');
  // 预览也必须只对可读媒体打开：没有 URI 就不进全屏预览。
  assert.ok(detail.includes('this.previewSha.length > 0 && this.previewUri.length > 0'),
    '全屏预览必须以「有 URI」为前置条件');
  assert.equal(detail.includes('attachmentUri(this.previewSha)'), false,
    '全屏预览不得回退到 attachmentUri');
});

test('MMH-06 编辑页：缩略图同样走 openMedia + 占位（旧实现整排破图）', () => {
  const editor = SRC('components/RecordEditorView.ets');
  assert.ok(editor.includes('attachmentStore.openMedia('), '编辑页必须走 openMedia');
  assert.equal(editor.includes('attachmentStore.attachmentUri('), false,
    '编辑页不得再直接渲染 attachmentUri（那条 devices/ 路径 v2 起没有写入方）');
  const preview = editor.slice(editor.indexOf('AttachmentPreview()'), editor.indexOf('DraftStatus()'));
  assert.ok(preview.includes('if (this.showAttachmentPlaceholder(index))'),
    '缩略图必须走「占位 / 图片」两个判定分支');
  assert.ok(preview.includes('} else if (this.showAttachmentImage(index)) {'), '可读媒体走图片分支');
  assert.ok(preview.includes('Text(MEDIA_PLACEHOLDER)'), '缺媒体渲染契约占位文案');
  assert.ok(preview.includes('mediaPlaceholderLineOf(reason)'), '占位可点击说明原因');
  const placeholder = preview.slice(preview.indexOf('if (this.showAttachmentPlaceholder(index))'), preview.indexOf('} else if (this.showAttachmentImage(index)) {'));
  assert.equal(placeholder.includes('Image('), false, '缺媒体分支不得渲染 Image');
  assert.ok(editor.includes('this.refreshAttachmentThumbs();'), '读记录/回填后必须重算缩略图');
});

test('MMH-07 计数文案改成「媒体 N 项」（附件里既有页截图也可能有插图）', () => {
  const detail = SRC('components/RecordDetailView.ets');
  assert.ok(detail.includes('媒体（${this.attachments.length} 项）'), '详情页标题必须按「项」计数');
  const editor = SRC('components/RecordEditorView.ets');
  const hits = [...editor.matchAll(/媒体 \$\{this\.attachments\.length\} 项/g)];
  assert.ok(hits.length >= 2, `编辑页正文行与附件区都要按「项」计数，实际 ${hits.length} 处`);
});

// ---------------------------------------------------------------- 4. 契约条文仍在

test('MMH-08 契约 §5 P1-5 仍要求「媒体待迁移」且绝不显示破图（本批不改契约口径）', () => {
  const contract = readFileSync(join(HERE, '..', '..', '..', '..', 'docs', 'DATA-CONTRACT-v2.md'), 'utf8');
  const section = contract.slice(contract.indexOf('## 5. 媒体'), contract.indexOf('## 6. 未完成索引'));
  assert.ok(section.includes('媒体待迁移'), '契约必须保留占位文案');
  assert.ok(section.includes('绝不显示破图'), '契约必须保留「绝不显示破图」的要求');
  // 代码事实：占位文案只有一个来源（model/mediaView.ts），组件不得自己写第二份。
  const mediaView = SRC('model/mediaView.ts');
  assert.match(mediaView, /export const MEDIA_PLACEHOLDER: string = '媒体待迁移';/);
  for (const rel of ['components/RecordDetailView.ets', 'components/RecordEditorView.ets']) {
    assert.equal(SRC(rel).includes("'媒体待迁移'"), false, `${rel} 不得自己写占位文案（必须引用 MEDIA_PLACEHOLDER）`);
  }
});

// ---------------------------------------------------------------- 5. 评审 P2 的四个破口（b30 r2）

test('MMH-09 首帧/异常/列表行也走诚实路径：解析中不说「待迁移」、解析不浮空、列表按「项」计数（REVIEW-b30 F1/F2/F3 + r2 N1）', () => {
  const detail = SRC('components/RecordDetailView.ets');
  assert.ok(detail.includes('this.resolveImages().catch('), '详情页必须捕获解析 rejection（不得浮空）');
  assert.ok(detail.includes('@State mediaResolved: boolean = false'), '必须有「解析完成」标记，首帧不得渲染占位');
  assert.ok(detail.includes('this.mediaResolved = false'), '每次解析开始先复位');
  assert.ok(detail.includes('this.imageUris = [];') && detail.includes('this.imageReasons = [];'),
    '重载时必须先清空上一轮结果（否则旧原因会把可读媒体标成「待迁移」，REVIEW-b30-r3 N6）');
  assert.ok(detail.includes('this.mediaResolved = true'), '解析结束（含失败）必须置真');
  assert.ok(detail.includes('return this.mediaResolved && this.uriAt(index).length === 0'),
    '解析完仍没有 URI 才算占位（首帧不误报「媒体待迁移」）');
  const editor = SRC('components/RecordEditorView.ets');
  assert.ok(editor.includes('@State attachmentResolved: boolean = false'));
  assert.ok(editor.includes('return this.attachmentResolved && this.attachmentUriAt(index).length === 0'));
  const store = SRC('services/attachmentStore.ets');
  const body = store.slice(store.indexOf('async openMedia('), store.indexOf('async archiveImageRefs('));
  assert.ok(body.includes('zip read rejected'), '桥 zip 读取的 rejection 必须收敛成类型化原因（不抛）');
  assert.ok(body.includes('cache write failed'), '解压缓存写失败必须收敛成类型化原因（不抛）');
  assert.ok(body.includes('bytes = await sync.zipRead('), '桥读取的字节先落局部变量');
  assert.ok(body.slice(0, body.indexOf('bytes = await sync.zipRead(')).lastIndexOf('try {') > 0,
    'zipRead 必须包在 try 里（否则 rejection 会浮空成空图）');
  const row = SRC('components/RecordRow.ets');
  assert.ok(row.includes('媒体 ${this.attachmentCount()} 项'),
    '列表行的媒体计数也必须按「项」（F1：同一份列表现在含插图）');
});
