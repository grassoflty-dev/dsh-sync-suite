import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import {
  DRAFT_DIR_NAME, DRAFT_RECOVERY_BYTES, DRAFT_RECOVERY_PAGES, DRAFT_VERSION,
  DraftCanvas, DraftDoc, DraftPage, DraftParseResult, draftFileName, parseDraft, sanitizeDraftKey, sizeOfDraft
} from '../model/draft';
import { sha256Hex } from '../model/sha256';
import { describeError, scheduleStore } from './scheduleStore';

const TMP_SUFFIX: string = '.tmp';
const INDEX_VERSION: number = 2;
const TOO_LARGE: string = `手写草稿超过 ${DRAFT_RECOVERY_PAGES} 页或 ${DRAFT_RECOVERY_BYTES / 1024 / 1024} MiB，未截断原稿`;
const DAMAGED: string = '手写草稿损坏或不完整，已保留原稿';

interface DraftIndex
{
  version: number;
  draftKey: string;
  canvas: DraftCanvas;
  current: number;
  updatedAt: number;
  pages: string[];
  pageObjects?: string;
  checksum?: string;
}

/** 每页按内容命名，翻页或调序只需更新清单。 */
function fingerprint(text: string): string
{
  const encoder: util.TextEncoder = new util.TextEncoder();

  return sha256Hex(encoder.encodeInto(text));
}

/** 仅向上层传递可展示的错误，不附带路径、正文或解析器输出。 */
function draftError(error: Object, fallback: string): Error
{
  if (error instanceof Error && (error.message === TOO_LARGE || error.message === DAMAGED))
  {

    return error;
  }

  return new Error(fallback);
}

/** 限制单次读入和整本累计字节数，避免异常清单触发过量读取。 */
function readBounded(path: string, remaining: number): string
{
  const size: number = fs.statSync(path).size;
  let text: string;

  if (size > remaining)
  {
    throw new Error(TOO_LARGE);
  }
  text = fs.readTextSync(path);
  if (!text || sizeOfDraft(text) !== size)
  {
    throw new Error(DAMAGED);
  }

  return text;
}

/** 临时文件与目标同目录，不使用旧版启动时会自动提升的临时文件名。 */
function publish(path: string, text: string): void
{
  const pending: string = path + '.pending';
  const file: fs.File = fs.openSync(pending, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);

  try
  {
    if (fs.writeSync(file.fd, text) !== sizeOfDraft(text))
    {
      throw new Error('草稿写入不完整');
    }
    fs.fsyncSync(file.fd);
  }
  finally
  {
    fs.closeSync(file);
  }
  if (fs.readTextSync(pending) !== text)
  {
    throw new Error('草稿写入校验失败');
  }
  fs.renameSync(pending, path);
}

/** 清单提交后才清理未引用的旧页，中断留下的孤页由下次保存或删除回收。 */
function prune(path: string, keep: Set<string>): void
{
  const folder: string = path + '.pages';

  try
  {
    if (fs.accessSync(path + '.pending'))
    {
      fs.unlinkSync(path + '.pending');
    }
    if (fs.accessSync(folder))
    {
      for (const name of fs.listFileSync(folder))
      {
        if ((/^[a-f0-9]{64}(\.pending)?$/.test(name) && !keep.has(name)) ||
          /^\d+-\d+\.(head|[a-f0-9]{64})\.part(\.pending)?$/.test(name))
        {
          fs.unlinkSync(folder + '/' + name);
        }
      }
    }
  }
  catch
  {

    return;
  }
}

function readHead(path: string): string
{
  if (fs.accessSync(path))
  {

    return readBounded(path, DRAFT_RECOVERY_BYTES);
  }

  return fs.accessSync(path + TMP_SUFFIX) ? readBounded(path + TMP_SUFFIX, DRAFT_RECOVERY_BYTES) : '';
}

/** 旧草稿与清单共用入口，解析器错误可能包含正文，统一按损坏处理。 */
function parseHead(head: string): DraftIndex
{
  let index: DraftIndex;

  try
  {
    index = JSON.parse(head) as DraftIndex;
  }
  catch
  {
    throw new Error(DAMAGED);
  }
  if (!index)
  {
    throw new Error(DAMAGED);
  }

  return index;
}

/** 先验证清单，拦截缺页、错序或不属于当前草稿的索引。 */
function verifyIndex(index: DraftIndex, key: string): void
{
  const checksum: string | undefined = index.checksum;

  index.checksum = undefined;
  if (index.version !== INDEX_VERSION || index.draftKey !== key ||
    !Array.isArray(index.pages) || index.pages.length === 0 ||
    checksum !== fingerprint(JSON.stringify(index)))
  {
    throw new Error(DAMAGED);
  }
  if (index.pages.length > DRAFT_RECOVERY_PAGES)
  {
    throw new Error(TOO_LARGE);
  }
}

/** 迁移前检查旧文件，避免新草稿覆盖无法恢复的原件。 */
function previousPayloads(head: string, key: string): Set<string>
{
  const old: Set<string> = new Set<string>();
  let index: DraftIndex;

  if (head)
  {
    index = parseHead(head);
    if (index.version === DRAFT_VERSION)
    {
      checkedDraft(head, key);
    }
    else
    {
      verifyIndex(index, key);
      for (const digest of index.pages)
      {
        old.add(digest);
      }
      if (index.pageObjects !== undefined)
      {
        old.add(index.pageObjects);
      }
    }
  }

  return old;
}

/** 只允许读取本草稿目录中摘要匹配的页面，不信任清单里的文件名。 */
function restoreIndex(path: string, key: string, index: DraftIndex): string
{
  const pages: DraftPage[] = [];
  const doc: DraftDoc = {
    version: DRAFT_VERSION, draftKey: key, canvas: index.canvas, current: index.current,
    updatedAt: index.updatedAt, pages: pages
  };
  let remaining: number = DRAFT_RECOVERY_BYTES;

  verifyIndex(index, key);
  for (const digest of index.pages)
  {
    const text: string = readPayload(path, digest, remaining);

    remaining -= sizeOfDraft(text);
    pages.push(JSON.parse(text) as DraftPage);
  }
  if (index.pageObjects !== undefined)
  {
    const text: string = readPayload(path, index.pageObjects, remaining);

    doc.pageObjects = JSON.parse(text) as string;
  }

  return JSON.stringify(doc);
}

function readPayload(path: string, digest: string, remaining: number): string
{
  const target: string = path + '.pages/' + digest;
  let text: string;

  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || !fs.accessSync(target))
  {
    throw new Error(DAMAGED);
  }
  text = readBounded(target, remaining);
  if (fingerprint(text) !== digest)
  {
    throw new Error(DAMAGED);
  }

  return text;
}

function checkedDraft(text: string, key: string): DraftDoc
{
  const parsed: DraftParseResult = parseDraft(text, key);

  if (!parsed.ok)
  {
    throw new Error(parsed.reason === 'limit' ? TOO_LARGE : DAMAGED);
  }

  return parsed.doc;
}

/** 将补齐默认字段后的正文与分页间的逗号计入总大小，保证写出的整本仍可读。 */
function remainingBytes(doc: DraftDoc): number
{
  const header: DraftDoc = {
    version: doc.version, draftKey: doc.draftKey, canvas: doc.canvas, current: doc.current,
    pages: [], pageObjects: doc.pageObjects, updatedAt: doc.updatedAt
  };
  const separators: number = doc.pages.length - 1;

  return DRAFT_RECOVERY_BYTES - sizeOfDraft(JSON.stringify(header)) - separators;
}

function storePayload(path: string, text: string, old: Set<string>, keep: Set<string>): string
{
  const digest: string = fingerprint(text);
  const target: string = path + '.pages/' + digest;

  if (!fs.accessSync(target))
  {
    if (old.has(digest))
    {
      throw new Error(DAMAGED);
    }
    publish(target, text);
  }
  else if (readBounded(target, DRAFT_RECOVERY_BYTES) !== text)
  {
    throw new Error(DAMAGED);
  }
  old.delete(digest);
  keep.add(digest);

  return digest;
}

export interface InkPiece
{
  id: string;
  revision: number;
  boxes: string;
  hasInk: boolean;
  text: string;
  digest: string;
  bytes: number;
}

export interface InkBatch
{
  key: string;
  path: string;
  token: string;
  canvas: DraftCanvas;
  current: number;
  updatedAt: number;
  objects: string;
  pages: InkPiece[];
  staged: string[];
  keep: string[];
}

// 后台只写本批次临时文件，退出或改用同步保存时可直接放弃，绝不改写当前清单。
function stagePath(batch: InkBatch, name: string): string
{

  return batch.path + '.pages/' + batch.token + '.' + name + '.part';
}

export function discardInkBatch(batch: InkBatch): void
{
  for (const name of batch.staged)
  {
    try
    {
      const file: string = stagePath(batch, name);

      if (fs.accessSync(file))
      {
        fs.unlinkSync(file);
      }
      if (fs.accessSync(file + '.pending'))
      {
        fs.unlinkSync(file + '.pending');
      }
    }
    catch
    {
      continue;
    }
  }
}

function stagePiece(batch: InkBatch, text: string, previous: Set<string>): string
{
  const digest: string = fingerprint(text);
  const target: string = batch.path + '.pages/' + digest;

  if (fs.accessSync(target))
  {
    if (readBounded(target, DRAFT_RECOVERY_BYTES) !== text)
    {
      throw new Error(DAMAGED);
    }
  }
  else if (previous.has(digest))
  {
    throw new Error(DAMAGED);
  }
  else if (!batch.staged.includes(digest))
  {
    batch.staged.push(digest);
    publish(stagePath(batch, digest), text);
  }
  previous.delete(digest);
  batch.keep.push(digest);

  return digest;
}

// 仅在工作线程执行。复用已经提交且没有变化的页面，校验将被替换的旧内容。
export function prepareInkBatch(batch: InkBatch): InkBatch
{
  const folder: string = batch.path + '.pages';
  const index: DraftIndex = {
    version: INDEX_VERSION, draftKey: batch.key, canvas: batch.canvas,
    current: batch.current, updatedAt: batch.updatedAt, pages: []
  };
  const header: DraftDoc = {
    version: DRAFT_VERSION, draftKey: batch.key, canvas: batch.canvas,
    current: batch.current, updatedAt: batch.updatedAt, pages: [], pageObjects: batch.objects
  };
  const previous: Set<string> = previousPayloads(readHead(batch.path), batch.key);
  let remaining: number = remainingBytes(header) - batch.pages.length;

  if (batch.pages.length === 0 || batch.pages.length > DRAFT_RECOVERY_PAGES || remaining < 0)
  {
    throw new Error(TOO_LARGE);
  }
  if (!fs.accessSync(folder))
  {
    fs.mkdirSync(folder, true);
  }
  try
  {
    for (const page of batch.pages)
    {
      if (page.text.length > 0)
      {
        page.bytes = sizeOfDraft(page.text);
        if (page.bytes > remaining)
        {
          throw new Error(TOO_LARGE);
        }
        page.digest = stagePiece(batch, page.text, previous);
        page.text = '';
      }
      else
      {
        if (!previous.has(page.digest) || !/^[a-f0-9]{64}$/.test(page.digest) ||
          fs.statSync(folder + '/' + page.digest).size !== page.bytes)
        {
          throw new Error(DAMAGED);
        }
        previous.delete(page.digest);
        batch.keep.push(page.digest);
      }
      remaining -= page.bytes;
      if (remaining < 0)
      {
        throw new Error(TOO_LARGE);
      }
      index.pages.push(page.digest);
    }
    index.pageObjects = stagePiece(batch, JSON.stringify(batch.objects), previous);
    batch.objects = '';
    for (const digest of previous)
    {
      readPayload(batch.path, digest, DRAFT_RECOVERY_BYTES);
    }
    index.checksum = fingerprint(JSON.stringify(index));
    batch.staged.push('head');
    publish(stagePath(batch, 'head'), JSON.stringify(index));

    return batch;
  }
  catch (error)
  {
    discardInkBatch(batch);
    throw draftError(error, '手写草稿暂存失败');
  }
}

// 仅由当前编辑会话发布，先移入完整页，最后原子替换清单。
export function commitInkBatch(batch: InkBatch): void
{
  const target: string = batch.path + '.pages/';

  try
  {
    for (const digest of batch.staged)
    {
      if (digest !== 'head')
      {
        fs.renameSync(stagePath(batch, digest), target + digest);
      }
    }
    fs.renameSync(stagePath(batch, 'head'), batch.path);
    prune(batch.path, new Set<string>(batch.keep));
  }
  finally
  {
    discardInkBatch(batch);
  }
}

/** 后台任务没有页面上下文，使用调用方已解析好的草稿路径。 */
export function deleteInkAtPath(path: string): void
{
  if (fs.accessSync(path + TMP_SUFFIX))
  {
    fs.unlinkSync(path + TMP_SUFFIX);
  }
  if (fs.accessSync(path))
  {
    fs.unlinkSync(path);
  }
  prune(path, new Set<string>());
}

export class DraftStore {
  /**
   * 是否已经扫过残留 `.tmp`（进程内只扫一次）。
   *
   * 为什么不是「每个 store 方法都扫」：`listFileSync` 是 IO，输入去抖路径上每 1s 一次足够，
   * 每次都扫没必要；启动后第一次访问草稿目录时扫一次，正好覆盖「上次被杀」的场景。
   */
  private swept: boolean = false;

  /** 草稿目录（`<filesDir>/drafts`）。 */
  draftsDir(): string {
    return `${scheduleStore.getFilesDir()}/${DRAFT_DIR_NAME}`;
  }

  /** 某份草稿的绝对路径。 */
  draftPath(draftKey: string): string {
    return `${this.draftsDir()}/${draftFileName(draftKey)}`;
  }

  /** 只认已提交的清单或旧版草稿，绝不将未完成的分页写入当作草稿。 */
  hasDraft(draftKey: string): boolean
  {
    const path: string = this.draftPath(draftKey);

    return scheduleStore.isReady() && (this.fileExists(path) || this.fileExists(path + TMP_SUFFIX));
  }

  /** 一次只发布一份完整清单，旧清单引用的页在新清单就绪前始终可读。 */
  saveDraftSync(draftKey: string, json: string): void
  {
    const key: string = sanitizeDraftKey(draftKey);
    const path: string = this.draftPath(key);
    const keep: Set<string> = new Set<string>();
    const doc: DraftDoc = checkedDraft(json, key);
    const index: DraftIndex = {
      version: INDEX_VERSION, draftKey: key, canvas: doc.canvas, current: doc.current,
      updatedAt: doc.updatedAt, pages: []
    };

    if (!scheduleStore.isReady())
    {
      throw new Error('草稿存储尚未初始化');
    }
    try
    {
      const head: string = readHead(path);
      const old: Set<string> = previousPayloads(head, key);
      let remaining: number = remainingBytes(doc);

      this.ensureDirSync(path + '.pages');
      for (const page of doc.pages)
      {
        const text: string = JSON.stringify(page);

        remaining -= sizeOfDraft(text);
        if (remaining < 0)
        {
          throw new Error(TOO_LARGE);
        }
        index.pages.push(storePayload(path, text, old, keep));
      }
      if (doc.pageObjects !== undefined)
      {
        index.pageObjects = storePayload(path, JSON.stringify(doc.pageObjects), old, keep);
      }
      for (const digest of old)
      {
        readPayload(path, digest, DRAFT_RECOVERY_BYTES);
      }
      index.checksum = fingerprint(JSON.stringify(index));
      publish(path, JSON.stringify(index));
      prune(path, keep);
    }
    catch (error)
    {
      throw draftError(error, '手写草稿保存失败，请检查存储空间后重试');
    }
  }

  /**
   * 写一份文本草稿（编辑页正文/标题也走这里）。
   *
   * 失败抛中文错误：**调用方必须让用户看见**（编辑页显示 danger 文案），不许静默吞掉。
   */
  saveTextSync(draftKey: string, text: string): void {
    if (!scheduleStore.isReady()) {
      throw new Error('草稿存储尚未初始化：请先调用 scheduleStore.ensureReady(context)');
    }
    this.ensureDirSync(this.draftsDir());
    this.sweepTempFilesOnce();
    this.writeAtomically(this.draftPath(draftKey), text);
  }

  /** 旧版单文件原样读取。遇到损坏、缺页或超限时保留现场并明确报错。 */
  readDraftSync(draftKey: string): string
  {
    const key: string = sanitizeDraftKey(draftKey);
    const path: string = this.draftPath(key);
    let head: string;
    let index: DraftIndex;
    let text: string;

    if (!scheduleStore.isReady())
    {
      throw new Error('草稿存储尚未初始化');
    }
    try
    {
      head = readHead(path);
      if (!head)
      {

        return '';
      }
      index = parseHead(head);
      text = index.version === DRAFT_VERSION ? head : restoreIndex(path, key, index);
      checkedDraft(text, key);

      return text;
    }
    catch (error)
    {
      throw draftError(error, '手写草稿读取失败，已保留原稿');
    }
  }

  /** 读文本草稿；不存在返回空串（读失败才抛，`.tmp` 残留会被认）。 */
  readTextSync(draftKey: string): string {
    return this.readTextAtPath(this.draftPath(draftKey));
  }

  /** 先移除旧版备用文件，再删除清单，避免重启时复活已擦除的笔迹。 */
  deleteDraftSync(draftKey: string): void
  {
    const path: string = this.draftPath(draftKey);

    if (!scheduleStore.isReady())
    {
      throw new Error('草稿存储尚未初始化');
    }
    try
    {
      deleteInkAtPath(path);
    }
    catch
    {
      throw new Error('手写草稿删除失败，请重试');
    }
  }

  /**
   * 删除一份文本草稿（不存在也当成功）。
   *
   * 只删正式文件；`.tmp` 由下一次启动扫描清理（删一半被杀只是残留，不会把内容变成错的）。
   */
  removeTextSync(draftKey: string): void {
    const path: string = this.draftPath(draftKey);
    if (!this.fileExists(path)) {
      return;
    }
    try {
      fs.unlinkSync(path);
    } catch (error) {
      throw new Error(`删除草稿失败（${path}）：${describeError(error)}`);
    }
  }

  /** 草稿文件字节数（不存在返回 0）。 */
  draftSize(draftKey: string): number {
    const path: string = this.draftPath(draftKey);
    if (!this.fileExists(path)) {
      return 0;
    }
    try {
      return fs.statSync(path).size;
    } catch {
      return 0;
    }
  }

  // ------------------------------------------------------------------ 原子落盘

  /**
   * 原子写：`.tmp` → 覆盖式 rename，失败再回落「删旧 → 改名」。
   *
   * 「覆盖式 rename」在鸿蒙上的行为 **unverified**（没真机验证过）。
   * 这里两条路都走一遍，任一条成功即可；都失败时清掉 `.tmp` 并抛中文错误，
   * 让上层能明确告诉用户「草稿没写进去」。
   */
  private writeAtomically(path: string, text: string): void {
    const tmpPath: string = `${path}${TMP_SUFFIX}`;
    this.writeTextSync(tmpPath, text);
    let overwriteReason: string = '';
    try {
      // ① 首选：rename 直接覆盖（原子，中间没有「正式文件不存在」的窗口）
      fs.renameSync(tmpPath, path);
      return;
    } catch (error) {
      // 平台不接受覆盖式 rename —— 记下原因，走回落分支
      overwriteReason = describeError(error);
    }
    try {
      // ② 回落：删旧 → 改名（旧行为；窗口很小，但残留 .tmp 会被启动扫描接住）
      if (this.fileExists(path)) {
        fs.unlinkSync(path);
      }
      fs.renameSync(tmpPath, path);
    } catch (error) {
      this.cleanupTemp(tmpPath);
      throw new Error(
        `保存草稿失败（${path}）：覆盖式改名失败（${overwriteReason}），删旧后改名也失败（${describeError(error)}）`
      );
    }
  }

  /** 读一份草稿：正式文件优先；正式文件不在时看 `.tmp`（上次写在改名之前被杀的现场）。 */
  private readTextAtPath(path: string): string {
    if (!scheduleStore.isReady()) {
      return '';
    }
    this.sweepTempFilesOnce();
    const tmpPath: string = `${path}${TMP_SUFFIX}`;
    if (this.fileExists(path)) {
      try {
        return fs.readTextSync(path);
      } catch (error) {
        throw new Error(`读取草稿失败（${path}）：${describeError(error)}`);
      }
    }
    if (this.fileExists(tmpPath)) {
      try {
        return fs.readTextSync(tmpPath);
      } catch (error) {
        throw new Error(`读取草稿失败（${tmpPath}）：${describeError(error)}`);
      }
    }
    return '';
  }

  /**
   * 启动扫描（进程内一次）：处理草稿目录里的残留 `.tmp`。
   *
   * - 正式文件**不在** → 上次是在「删旧 → 改名」之间被杀的：把 `.tmp` 顶上去（恢复内容）；
   * - 正式文件**在** → `.tmp` 是写了一半的旧内容：删掉，别让它越积越多。
   *
   * 扫描本身失败（目录不存在 / 无权限 / 单个文件删不掉）只跳过，绝不影响正常读写。
   */
  private sweepTempFilesOnce(): void {
    if (this.swept) {
      return;
    }
    if (!scheduleStore.isReady()) {
      // 还没就绪：留到下次（此时也不该有草稿目录）
      return;
    }
    this.swept = true;
    const dir: string = this.draftsDir();
    let names: string[] = [];
    try {
      if (!this.fileExists(dir)) {
        return;
      }
      names = fs.listFileSync(dir);
    } catch {
      return;
    }
    for (let index = 0; index < names.length; index++) {
      const name: string = names[index];
      if (!name.endsWith(TMP_SUFFIX) || name.length <= TMP_SUFFIX.length) {
        continue;
      }
      const tmpPath: string = `${dir}/${name}`;
      const finalPath: string = `${dir}/${name.slice(0, name.length - TMP_SUFFIX.length)}`;
      try {
        if (this.fileExists(finalPath)) {
          fs.unlinkSync(tmpPath);
        } else {
          fs.renameSync(tmpPath, finalPath);
        }
      } catch {
        // 单个文件处理失败不阻塞其它文件（下次启动再试）
      }
    }
  }

  // ------------------------------------------------------------------ 内部实现

  private fileExists(path: string): boolean {
    try {
      return fs.accessSync(path);
    } catch {
      return false;
    }
  }

  private cleanupTemp(tmpPath: string): void {
    try {
      if (this.fileExists(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // 清理失败不影响主流程（启动扫描会兜底）
    }
  }

  private ensureDirSync(dir: string): void {
    try {
      fs.mkdirSync(dir, true);
    } catch (error) {
      // 目录已存在时 mkdirSync 会抛错，只有确实不可用时才向上抛
      if (!this.fileExists(dir)) {
        throw new Error(`创建草稿目录失败：${describeError(error)}`);
      }
    }
  }

  private writeTextSync(path: string, text: string): void {
    let file: fs.File | null = null;
    try {
      file = fs.openSync(path, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, text);
    } catch (error) {
      throw new Error(`写入草稿失败（${path}）：${describeError(error)}`);
    } finally {
      if (file !== null) {
        fs.closeSync(file);
      }
    }
  }
}

/** 全局单例。 */
export const draftStore: DraftStore = new DraftStore();
