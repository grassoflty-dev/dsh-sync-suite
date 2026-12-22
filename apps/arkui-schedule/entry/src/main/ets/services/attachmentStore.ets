/**
 * 手写截图附件存储。
 *
 * 契约（`docs/DATA-CONTRACT.md` §3、`docs/DATA-CONTRACT-v2.md` §5）：
 * - 手写页 JPEG **与手写板里插入的图片**都落 **共享时间线媒体**：
 *   `<filesDir>/git-repo/timeline/<date>/media/<sha16>.jpg`（`mediaRepoPath()`；媒体跟着记录走，
 *   随 v2 周期提交、其他设备能拉到）；插入图片由 `archiveImageRefs()` 在「完成」时复制过去，
 *   并由记录的 `media[]` 索引（`mod-app-inserted-image-media`）；
 * - 本模块**不写 `devices/**`**：v1 的 `devices/<id>/attachments/<YYYY-MM-DD>.zip` /
 *   `<sha256>.png` 只保留**读**路径（`attachmentPath()` / `resolveImageUri()` 的旧 zip 回退），
 *   写侧一个入口都没有（mod-app-no-devices-media-write：`archiveImages()` 与
 *   `savePageAttachment()` 已删除，后者连调用方都没有）；
 * - 按 sha256 去重命名，同一张图重复保存只落一份；
 * - 手写板每页在 OCR **之前** 就先落盘，OCR 失败也能凭截图人工补录；
 * - 读取返回 `ArrayBuffer`（详情页预览与二次校验都用它）。
 *
 * 说明：共享层（main）禁止引用 `@kit.ImageKit` / PixelMap（validate 规则 4），
 * 因此详情页预览用沙箱文件 URI（`file://<绝对路径>`）交给 `Image()`，不在这里解码像素。
 */
import type { InkMedia } from '../model/editableInk';
import { imageEntryName } from '../model/pageObjects';
import { fileIo as fs } from '@kit.CoreFileKit';
import type { PageShotRef } from '../model/attachments';
import {
  attachmentFileName,
  buildArchivedAttachmentRefs,
  buildImageAttachmentRefs,
  dayArchiveName,
  isLegacyAttachment,
  jpegFileName,
  mediaDayKey,
  mediaFileName,
  TIMELINE_DIR_NAME
} from '../model/attachments';
import {
  MEDIA_REASON_ATTACHMENT_ABSENT,
  MEDIA_REASON_BRIDGE_UNREADY,
  MEDIA_REASON_MISSING,
  mediaViewMissing,
  mediaViewReady
} from '../model/mediaView';
import type { MediaViewState } from '../model/mediaView';
import { sha256Hex } from '../model/sha256';
import type { Attachment } from '../model/types';
import { describeError, scheduleStore } from './scheduleStore';
import { GitSyncService } from './GitSyncService';

/**
 * 原子替换的侧文件中缀（临时文件 / 备份文件）。
 *
 * 与 `services/timelineWriteStore.ets`（TMP_INFIX / BAK_INFIX）以及 `model/syncUploadScope.ts` 导出的
 * `TEMP_INFIX` / `BAK_INFIX` **同一字面量**：残留的 `<final>.tmp-*` / `<final>.bak-*` 会被上传口径
 * `isTempLeftoverPath()` 判为「写入残留」而从提交集合里排除，所以即使清理失败也不会污染共享仓库。
 */
const TMP_INFIX: string = '.tmp-';
const BAK_INFIX: string = '.bak-';

/** 校验 sha256 形状（64 位十六进制），防止用非法文件名拼出目录穿越路径。 */
export function isValidSha256(value: string): boolean {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value.trim().toLowerCase());
}

/** 解析手写页回传的 `Attachment[]` JSON（坏数据一律跳过，不让页面崩）。 */
export function parseAttachmentList(json: string): Attachment[] {
  const list: Attachment[] = [];
  const text = typeof json === 'string' ? json.trim() : '';
  if (text.length === 0) {
    return list;
  }
  let parsed: Attachment[] = [];
  try {
    parsed = JSON.parse(text) as Attachment[];
  } catch {
    return list;
  }
  if (!Array.isArray(parsed)) {
    return list;
  }
  for (const item of parsed) {
    if (item === null || item === undefined) {
      continue;
    }
    if (!isValidSha256(item.sha256) || typeof item.name !== 'string' || typeof item.pageIndex !== 'number') {
      continue;
    }
    list.push({ sha256: item.sha256.trim().toLowerCase(), name: item.name, pageIndex: item.pageIndex });
  }
  list.sort((left: Attachment, right: Attachment) => left.pageIndex - right.pageIndex);
  return list;
}

/** 保存插图后的返回值（sha256 + 页面对象上的条目名）。 */
export interface SavedImage {
  sha256: string;
  entry: string;
}

export class AttachmentStore {
  /** 侧文件命名的实例标签（只用于命名，不读墙钟做数据；与 timelineWriteStore 同一写法）。 */
  private instanceTag: string = Math.random().toString(36).slice(2, 10);

  /** 侧文件命名的单调序号：同一毫秒内的两次写也拿到不同后缀。 */
  private writeSeq: number = 0;

  /** 等待存储层就绪（页面进入时调用）。 */
  async ensureReady(context: object): Promise<void> {
    await scheduleStore.ensureReady(context);
  }

  isReady(): boolean {
    return scheduleStore.isReady();
  }

  attachmentsDir(): string {
    return scheduleStore.attachmentsDir();
  }

  /**
   * 共享时间线媒体目录（仓库内、可上传）：`<filesDir>/git-repo/timeline/<date>/media`。
   *
   * 这是 v2 手写媒体的唯一落点；日期先校验形状，绝不把调用方字符串直接拼进路径。
   */
  mediaDir(dateKey: string): string {
    // dayArchiveName() 会校验 YYYY-MM-DD 形状并在非法时抛错。
    const day: string = dayArchiveName(dateKey).slice(0, 10);
    return `${scheduleStore.getFilesDir()}/git-repo/${TIMELINE_DIR_NAME}/${day}/media`;
  }

  /** 共享媒体的绝对路径：`timeline/<date>/media/<sha16>.jpg` 的沙箱落点。 */
  mediaPath(dateKey: string, sha256: string): string {
    return `${this.mediaDir(dateKey)}/${mediaFileName(sha256)}`;
  }

  /** 附件的绝对沙箱路径。 */
  attachmentPath(sha256: string): string {
    return `${scheduleStore.attachmentsDir()}/${attachmentFileName(sha256)}`;
  }

  /** 交给 `Image()` 的沙箱文件 URI。 */
  attachmentUri(sha256: string): string {
    return `file://${this.attachmentPath(sha256)}`;
  }

  hasAttachment(sha256: string): boolean {
    return this.fileExists(this.attachmentPath(sha256));
  }

  /** 读取附件字节（只读兼容路径：`devices/<id>/attachments/<sha256>.png`；不存在抛中文错误）。 */
  readAttachment(sha256: string): Promise<ArrayBuffer> {
    return Promise.resolve(this.readAttachmentSync(sha256));
  }

  readAttachmentSync(sha256: string): ArrayBuffer {
    const path = this.attachmentPath(sha256);
    if (!this.fileExists(path)) {
      throw new Error(`附件不存在：${path}`);
    }
    try {
      const stat = fs.statSync(path);
      const buffer = new ArrayBuffer(stat.size);
      const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
      try {
        if (stat.size > 0) {
          fs.readSync(file.fd, buffer, { offset: 0, length: stat.size });
        }
      } finally {
        fs.closeSync(file);
      }
      return buffer;
    } catch (error) {
      throw new Error(`读取附件失败（${path}）：${describeError(error)}`);
    }
  }

  /** 列出已落盘的附件文件名（自检/排障用）。 */
  listAttachmentNames(): string[] {
    const dir = scheduleStore.attachmentsDir();
    if (!this.fileExists(dir)) {
      return [];
    }
    try {
      return fs.listFileSync(dir);
    } catch (error) {
      throw new Error(`列出附件目录失败：${describeError(error)}`);
    }
  }

  // ------------------------------------------------------------------ 附件：JPEG + 按天 zip（2026-11）

  /** 本地源图目录（**不进仓库**）：`<filesDir>/attachments-src`。 */
  sourceDir(): string {
    return `${scheduleStore.getFilesDir()}/attachments-src`;
  }

  /** 本地源图路径：`<filesDir>/attachments-src/<sha>.jpg`。 */
  sourcePath(sha256: string): string {
    return `${this.sourceDir()}/${jpegFileName(sha256)}`;
  }

  /** 解压缓存目录（详情页取图用）：`<filesDir>/cache/attachments`。 */
  cacheDir(): string {
    return `${scheduleStore.getFilesDir()}/cache/attachments`;
  }

  /**
   * 保存一页 **JPEG** 到本地源图目录（按 sha256 去重）。
   *
   * 源图只落本地（`attachments-src`，不进 git）；进仓库的是 `archiveDay()` 写出的共享媒体
   * `timeline/<date>/media/<sha16>.jpg`（v2 媒体，随记录同步）。返回的引用还没有 `archive/entry`，
   * 由 `archiveDay()` 补齐后再写进记录。
   */
  savePageJpeg(bytes: ArrayBuffer, pageIndex: number): Attachment {
    if (!scheduleStore.isReady()) {
      throw new Error('附件存储尚未初始化：请先调用 attachmentStore.ensureReady(context)');
    }
    if (bytes === undefined || bytes === null || bytes.byteLength === 0) {
      throw new Error('截图内容为空，无法保存附件');
    }
    const sha256 = sha256Hex(new Uint8Array(bytes));
    const path = this.sourcePath(sha256);
    if (!this.fileExists(path)) {
      this.ensureDir(this.sourceDir(), '创建源图目录失败');
      this.writeFileSync(path, bytes);
    }
    return { sha256: sha256, name: jpegFileName(sha256), pageIndex: pageIndex };
  }

  /**
   * 保存一张「插入的图片」（JPEG 字节）到本地源目录，返回 sha256 与页面对象上的条目名。
   *
   * 与 `savePageJpeg` 同一条落盘链路（按 sha256 去重），区别只在条目命名（`image-…`）。
   *
   * mod-app-no-devices-media-write：本方法**只写本机 `attachments-src/`**，不再把插图
   * `zipUpsert` 进 `devices/<id>/attachments/<date>.zip`。原 zip 本来就无人能读
   * （`image-<sha8>.<ext>` 不是 `model/attachments.parseZipEntryName()` 认的条目名，导出走的是
   * 自带 `<date>/<sha16>.jpg` 的 media.zip），删掉写侧不改变任何可观察行为。
   * mod-app-inserted-image-media：插图**由「完成」流程复制进共享媒体**
   * （`archiveImageRefs()`：`timeline/<date>/media/<sha16>.jpg`，并由记录 `media[]` 索引），
   * 所以这里仍只负责本机源图，不在插图当刻写仓库（用户可能取消整条记录）。
   */
  saveImageJpeg(bytes: ArrayBuffer, ext: string): SavedImage {
    if (!scheduleStore.isReady()) {
      throw new Error('附件存储尚未初始化：请先调用 attachmentStore.ensureReady(context)');
    }
    if (bytes === undefined || bytes === null || bytes.byteLength === 0) {
      throw new Error('图片内容为空，无法保存');
    }
    const sha256: string = sha256Hex(new Uint8Array(bytes));
    const path: string = this.sourcePath(sha256);
    if (!this.fileExists(path)) {
      this.ensureDir(this.sourceDir(), '创建源图目录失败');
      this.writeFileSync(path, bytes);
    }
    return { sha256: sha256, entry: imageEntryName(sha256, ext) };
  }

  /** 读本地源图 URI（画布插图预览用；已落盘才可用）。 */
  sourceUri(sha256: string): string {
    return `file://${this.sourcePath(sha256)}`;
  }

  /**
   * 把某一天的手写页 JPEG 写进**共享时间线媒体**：`timeline/<date>/media/<sha16>.jpg`。
   *
   * 媒体跟着记录走：该路径在 `model/syncUploadScope.ts` 的可上传范围内（`timeline/<日期>/**`），
   * 因此会随 v2 周期提交、被其他设备拉到。旧 `devices/<id>/attachments/<date>.zip` 是**设备私有区**，
   * 上传口径明确排除它——那正是「手迹只在录制它的那台设备上可见」的根因。
   *
   * 按 sha16 去重（已存在不重写）；源图缺失的页跳过、不阻塞其它页。返回的 refs 仍是记录里
   * 要写的 `Attachment[]`（`archive/entry` 只用于读取旧 zip 时的兼容回退）。
   */
  async archiveDay(dateKey: string, pages: PageShotRef[]): Promise<Attachment[]> {
    const refs: Attachment[] = buildArchivedAttachmentRefs(pages, dateKey);
    if (refs.length === 0) {
      return refs;
    }
    if (!scheduleStore.isReady()) {
      throw new Error('附件存储尚未初始化：请先调用 attachmentStore.ensureReady(context)');
    }
    const day: string = dayArchiveName(dateKey).slice(0, 10);
    const dir: string = this.mediaDir(day);
    let written: number = 0;
    for (let index = 0; index < refs.length; index++) {
      const ref: Attachment = refs[index];
      const source: string = this.sourcePath(ref.sha256);
      if (!this.fileExists(source)) {
        continue; // 源图缺失（被清理过）：跳过该页，不阻塞其它页
      }
      const target: string = this.mediaPath(day, ref.sha256);
      if (this.fileExists(target)) {
        continue; // sha16 去重：同一页重复保存只落一份
      }
      this.ensureDir(dir, '创建共享媒体目录失败');
      this.writeFileSync(target, this.readSourceBytes(ref.sha256));
      written += 1;
    }
    console.info(`[hw] media ${day} pages=${written}`);
    return refs;
  }

  /**
   * 旧接口：取图，失败**抛**中文错误（保留为兼容入口）。
   *
   * 新调用方请用 `openMedia()`：同一个解析顺序，失败变成类型化原因，页面因此能显示
   * `媒体待迁移` 占位而不是破图。**不要**再用本方法的返回值做「先渲染、失败再覆盖」的种子。
   */
  async resolveImageUri(item: Attachment): Promise<string> {
    const state: MediaViewState = await this.openMedia(item, '');
    if (!state.ok) {
      throw new Error(`附件条目不存在（共享媒体与旧 zip 均缺失）：${item.archive}/${item.entry}`);
    }
    return state.uri;
  }

  /**
   * 详情页 / 编辑页取图（**不抛异常**的版本）：可读给 URI，不可读给类型化原因。
   *
   * 解析顺序与 `resolveImageUri()` 完全相同（mod-app-handwriting-media-scope）：
   * 1. 解压缓存 `cache/attachments/<sha>.jpg`（命中即用，不重复解压）；
   * 2. **共享时间线媒体** `timeline/<date>/media/<sha16>.jpg`（v2 正路）；
   * 3. 旧设备私有 zip `devices/<id>/attachments/<date>.zip`（只读兼容）。
   *
   * 区别（mod-app-media-missing-honest）：失败**不抛**，而是返回 `MediaViewState`（`ok:false` +
   * `reason`），调用方据此渲染 `媒体待迁移` 占位，而不是一个会破图的 `file://` URI
   * （契约 §5 P1-5：绝不显示破图、不触发重复加载）。
   *
   * - 旧数据（无 `archive`/`entry`）：只有本机散图一条路，文件在才算可读；
   * - 新数据：日期先由 `archive` 名反推，反推不出来用 `dateKey`（记录自己的日期）兜底，
   *   这样即使引用丢了 `archive`，共享媒体也还找得到；
   * - 桥未就绪 → `media-bridge-unready`（不是文件缺失，重试可能就好）；条目不存在 → `media-missing`。
   */
  async openMedia(item: Attachment, dateKey: string): Promise<MediaViewState> {
    const sha: string = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '';
    if (!isValidSha256(sha)) {
      return mediaViewMissing(MEDIA_REASON_ATTACHMENT_ABSENT);
    }
    if (this.fileExists(this.sourcePath(sha)))
    {

      return mediaViewReady(this.sourceUri(sha));
    }
    if (isLegacyAttachment(item) || item.archive === undefined || item.entry === undefined) {
      if (this.fileExists(this.attachmentPath(sha))) {
        return mediaViewReady(this.attachmentUri(sha));
      }
      return mediaViewMissing(MEDIA_REASON_ATTACHMENT_ABSENT);
    }
    const cached: string = `${this.cacheDir()}/${jpegFileName(sha)}`;
    if (this.fileExists(cached)) {
      return mediaViewReady(`file://${cached}`);
    }
    const day: string = mediaDayKey(item.archive, dateKey);
    if (day.length > 0) {
      const shared: string = this.mediaPath(day, sha);
      if (this.fileExists(shared)) {
        return mediaViewReady(`file://${shared}`);
      }
    }
    const sync: GitSyncService | null = GitSyncService.active();
    if (sync === null) {
      return mediaViewMissing(MEDIA_REASON_BRIDGE_UNREADY);
    }
    const archivePath: string = `${this.attachmentsDir()}/${item.archive}`;
    let bytes: Uint8Array | null = null;
    try {
      bytes = await sync.zipRead(archivePath, item.entry);
    } catch (error) {
      // 桥抛错（非法 op / 桥已断）**不是**「文件不存在」：归到可重试的桥原因，且绝不让详情页出现浮空 rejection
      console.info(`[store] zip read rejected: ${describeError(error)}`);
      return mediaViewMissing(MEDIA_REASON_BRIDGE_UNREADY);
    }
    if (bytes === null) {
      return mediaViewMissing(MEDIA_REASON_MISSING);
    }
    try {
      this.ensureDir(this.cacheDir(), '创建解压缓存目录失败');
      this.writeFileSync(cached, this.toArrayBuffer(bytes));
    } catch (error) {
      // 解压缓存写不进：归到可重试的桥/IO 原因，**不**谎称「共享媒体与旧 zip 均缺失」
      console.info(`[store] cache write failed: ${describeError(error)}`);
      return mediaViewMissing(MEDIA_REASON_BRIDGE_UNREADY);
    }
    return mediaViewReady(`file://${cached}`);
  }

  /**
   * 把**插入到页面里的图片**写进共享时间线媒体：`timeline/<date>/media/<sha16>.jpg`。
   *
   * 与 `archiveDay()` 同一落点、同一去重口径（目标已存在就不重写），区别只有一处：**不按页折叠**
   * ——一页可以有多张插图（见 `model/attachments.buildImageAttachmentRefs()`）。字节来自本机源图
   * `attachments-src/<sha>.jpg`（`saveImageJpeg()` 在插图时就已落盘）；源图缺失的条目跳过、
   * 不阻塞其它条目，也不阻塞记录本身的保存。
   *
   * 返回的引用与页引用同形（带 `archive`/`entry`，只服务旧 zip 的读取回退）；记录里真正的媒体
   * 位置按契约 §5 从 `timeline/<date>/media/` 推导，由 `media[]`（`sha256`）索引。
   */
  async archiveImageRefs(dateKey: string, images: PageShotRef[]): Promise<Attachment[]> {
    const candidates: Attachment[] = buildImageAttachmentRefs(images, dateKey);
    if (candidates.length === 0) {
      return candidates;
    }
    if (!scheduleStore.isReady()) {
      throw new Error('附件存储尚未初始化：请先调用 attachmentStore.ensureReady(context)');
    }
    const day: string = dayArchiveName(dateKey).slice(0, 10);
    const dir: string = this.mediaDir(day);
    const archived: Attachment[] = [];
    let written: number = 0;
    for (let index = 0; index < candidates.length; index++) {
      const ref: Attachment = candidates[index];
      const source: string = this.sourcePath(ref.sha256);
      const target: string = this.mediaPath(day, ref.sha256);
      const sourceExists: boolean = this.fileExists(source);
      const targetExists: boolean = this.fileExists(target);
      if (!sourceExists && !targetExists) {
        // 字节不在这台设备上（源图被清理、共享媒体也没到）：**不返回**引用，
        // 避免记录里多一条永远落不了地的 media[]（宁可少一条索引，也不写死引用）。
        continue;
      }
      if (targetExists) {
        archived.push(ref); // sha16 去重：同一张图重复完成只落一份
        continue;
      }
      this.ensureDir(dir, '创建共享媒体目录失败');
      this.writeFileSync(target, this.readSourceBytes(ref.sha256));
      written += 1;
      archived.push(ref);
    }
    console.info(`[hw] media ${day} images=${written} refs=${archived.length}/${candidates.length}`);
    return archived;
  }

  /** 标题和日期均通过校验后才将手写原图移入所选日期，草稿始终留在私有目录。 */
  publishInk(dateKey: string, refs: InkMedia[]): void
  {
    const pending: InkMedia[] = [];
    const seen: Set<string> = new Set<string>();

    if (!scheduleStore.isReady() || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey))
    {
      throw new Error('请先确认日程日期和本机存储状态');
    }
    for (const item of refs)
    {
      if (!isValidSha256(item.sha256))
      {
        throw new Error('手写附件引用无效');
      }
      if (!seen.has(item.sha256) && !this.fileExists(this.mediaPath(dateKey, item.sha256)))
      {
        if (!this.fileExists(this.sourcePath(item.sha256)))
        {
          throw new Error('缺少手写原图，请返回手写板重新保存');
        }
        seen.add(item.sha256);
        pending.push(item);
      }
    }
    if (pending.length > 0)
    {
      this.ensureDir(this.mediaDir(dateKey), '创建共享媒体目录失败');
    }
    for (const item of pending)
    {
      const bytes: ArrayBuffer = this.readSourceBytes(item.sha256);
      const target: string = this.mediaPath(dateKey, item.sha256);

      if (bytes.byteLength === 0 || sha256Hex(new Uint8Array(bytes)) !== item.sha256)
      {
        throw new Error('手写原图不完整，请返回手写板重新保存');
      }
      this.writeFileSync(target, bytes);
    }
  }

  // ------------------------------------------------------------------ 内部实现

  /** 读本地源图字节（`attachments-src/<sha>.jpg`；不存在抛中文错误）。 */
  readSourceBytes(sha256: string): ArrayBuffer {
    const path: string = this.sourcePath(sha256);
    if (!this.fileExists(path)) {
      throw new Error(`源图不存在：${path}`);
    }
    const stat = fs.statSync(path);
    const buffer = new ArrayBuffer(stat.size);
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      if (stat.size > 0) {
        fs.readSync(file.fd, buffer, { offset: 0, length: stat.size });
      }
    } finally {
      fs.closeSync(file);
    }
    return buffer;
  }

  private toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy: Uint8Array = new Uint8Array(bytes.length);
    copy.set(bytes);
    return copy.buffer;
  }

  private ensureDir(dir: string, message: string): void {
    try {
      fs.mkdirSync(dir, true);
    } catch (error) {
      if (!this.fileExists(dir)) {
        throw new Error(`${message}：${describeError(error)}`);
      }
    }
  }

  private fileExists(path: string): boolean {
    try {
      return fs.accessSync(path);
    } catch {
      return false;
    }
  }

  /** 侧文件唯一后缀：实例标签 + 时间戳 + 单调序号（与 timelineWriteStore.uniqueSuffix() 同形）。 */
  private sideSuffix(): string {
    this.writeSeq += 1;
    return `${this.instanceTag}-${Date.now()}-${this.writeSeq}`;
  }

  /** 关句柄（尽力而为：关不掉也不能覆盖掉要上报的原始错误）。 */
  private closeQuietly(file: fs.File | null): void {
    if (file === null) {
      return;
    }
    try {
      fs.closeSync(file);
    } catch {
      // 关句柄失败不改变上报原因
    }
  }

  /** 只删**侧文件**（tmp / backup），绝不用于正式文件；清理失败不阻塞主流程。 */
  private removeSideQuietly(sidePath: string): void {
    try {
      if (this.fileExists(sidePath)) {
        fs.unlinkSync(sidePath);
      }
    } catch {
      // 清不掉也不阻塞：残留的 `<final>.tmp-*` 被 model/syncUploadScope.isTempLeftoverPath() 判为
      // 写入残留，不进提交集合，不会推给共享仓库
    }
  }

  /** 写附件失败的统一错误：与改造前同一句面（调用方看到的仍是「写入附件失败（path）：原因」）。 */
  private mediaWriteError(path: string, detail: string): Error {
    return new Error(`写入附件失败（${path}）：${detail}`);
  }

  /**
   * 写一个字节文件（**原子**）：同目录临时文件 + rename 覆盖正式文件。
   *
   * 为什么必须原子（b25 登记的 P2-2）：旧实现直接
   * `openSync(path, READ_WRITE | CREATE | TRUNC)` 写**正式路径**，写到一半被打断就留下截断的
   * `timeline/<date>/media/<sha16>.jpg`；文件名由 sha16 决定、且「已存在即跳过」，所以下一轮同步会
   * 把这份半截字节**永久提交**，之后所有设备都当它是完整的图（截断图无法自愈）。
   *
   * 采用的既有口径（不另立第二套）：`services/timelineWriteStore.ets` 的 `atomicWriteIn()`
   * 失败时先把正式文件改名备份（**绝不 unlink 正式文件**）再让 tmp 顶上，成功后才删备份。
   * 侧文件中缀 `.tmp-` / `.bak-` 与 `model/syncUploadScope.TEMP_INFIX / BAK_INFIX` 同一字面量，
   * 残留因此被上传口径排除（见文件头部的 TMP_INFIX 注释）。
   *
   * 字节**原样**写入：整条链路只搬 `ArrayBuffer`，不做文本编解码，所以文件里既有的 UTF-8 BOM
   * 等字节序原封不动（b25 的教训是改写文本路径时把 BOM 掉了；这里从不解码成字符串）。
   *
   * 失败语义（调用方必须仍然看到失败，绝不静默成功）：关句柄 → 尽力删 tmp → 抛出原始错误；
   * 正式文件在被 rename 覆盖之前一个字节都没动，也绝不被 unlink。
   */
  private writeFileSync(path: string, bytes: ArrayBuffer): void {
    const suffix: string = this.sideSuffix();
    // 临时文件与正式文件**同目录**：跨卷 rename 不是原子操作，还可能直接抛错。
    const tmpPath: string = `${path}${TMP_INFIX}${suffix}`;
    const backupPath: string = `${path}${BAK_INFIX}${suffix}`;
    let file: fs.File | null = null;
    // ① 只往同目录临时文件里写字节；此刻正式文件未被打开、未被截断。
    try {
      file = fs.openSync(tmpPath, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, bytes);
      fs.closeSync(file);
      file = null;
    } catch (error) {
      this.closeQuietly(file);
      this.removeSideQuietly(tmpPath);
      throw this.mediaWriteError(path, describeError(error));
    }
    // ② 首选：同目录覆盖式 rename（原子：读者要么看到旧的完整文件，要么看到新的完整文件）。
    try {
      fs.renameSync(tmpPath, path);
      return;
    } catch (primary) {
      const reason: string = describeError(primary);
      // ③ 回落：先把正式文件改名备份（**绝不 unlink 正式文件**），再让 tmp 顶上；任一步失败都恢复备份。
      let hadOriginal: boolean = false;
      if (this.fileExists(path)) {
        hadOriginal = true;
        try {
          fs.renameSync(path, backupPath);
        } catch (backupError) {
          // 正式文件仍在原地且未截断：只清掉自己的 tmp 就上报。
          this.removeSideQuietly(tmpPath);
          throw this.mediaWriteError(path,
            `覆盖式改名失败（${reason}），备份原文件失败（${describeError(backupError)}）`);
        }
      }
      try {
        fs.renameSync(tmpPath, path);
      } catch (fallbackError) {
        if (hadOriginal) {
          try {
            fs.renameSync(backupPath, path);
          } catch (restoreError) {
            // 唯一的例外分支：备份也还不回去（正式路径此刻空缺），此时**保留备份现场**而不是继续清理，
            // 与 timelineWriteStore.atomicWriteIn()「任一步失败都保留现场」的口径一致，并给出人工恢复路径。
            throw this.mediaWriteError(path,
              `覆盖式改名失败（${reason}），回落失败（${describeError(fallbackError)}），` +
                `备份恢复也失败（${describeError(restoreError)}）；请从 ${backupPath} 手工恢复`);
          }
        }
        this.removeSideQuietly(tmpPath);
        throw this.mediaWriteError(path,
          `覆盖式改名失败（${reason}），回落失败（${describeError(fallbackError)}）；原文件已恢复`);
      }
      // ④ 新文件已就位，才删备份（唯一被删的是 backup，正式文件从未被 unlink）。
      if (hadOriginal) {
        this.removeSideQuietly(backupPath);
      }
    }
  }
}

/** 全局单例。 */
export const attachmentStore: AttachmentStore = new AttachmentStore();
