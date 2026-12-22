import type { Attachment } from './types';
import type { DraftDoc, DraftPage } from './draft';
import { DRAFT_VERSION, parseDraft, sanitizeDraftKey } from './draft';

export interface InkMedia
{
  sha256: string;
  pageIndex: number;
}

interface InkDocument
{
  version: number;
  pages: DraftPage[];
  media: InkMedia[];
  separateObjects?: string;
}

export interface InkUpdate
{
  document: string;
  objects: string;
  attachments: Attachment[];
}

export interface InkReceipt
{
  recordId: string;
  baseTs: string;
  key: string;
  update: InkUpdate;
  ocrText: string;
}

function checkMedia(item: InkMedia): boolean
{

  return !!item && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256) &&
    Number.isSafeInteger(item.pageIndex) && item.pageIndex >= 0;
}

function decode(text: string): InkDocument
{
  const data: InkDocument = JSON.parse(text) as InkDocument;

  if (!data || data.version !== 1 || !Array.isArray(data.pages) || data.pages.length === 0 ||
    !Array.isArray(data.media) || data.media.length < data.pages.length ||
    !data.media.every((item: InkMedia): boolean => checkMedia(item)) ||
    (data.separateObjects !== undefined && typeof data.separateObjects !== 'string'))
  {
    throw new Error('无法编辑这份手写数据，已保留原件');
  }

  return data;
}

/** 重新进入手写板时只传可重绘内容，草稿键由当前表单分配。 */
export function editableSource(document: string, objects: string, key: string): string
{
  if (!document)
  {

    return '';
  }
  const data: InkDocument = decode(document);
  const draft: DraftDoc = {
    version: DRAFT_VERSION,
    draftKey: sanitizeDraftKey(key),
    canvas: { w: 1, h: 1 },
    current: 0,
    pages: data.pages,
    updatedAt: 0,
    pageObjects: data.separateObjects === undefined ? objects : data.separateObjects
  };
  const parsed = parseDraft(JSON.stringify(draft), key);

  if (!parsed.ok || parsed.doc.pages.length !== data.pages.length)
  {
    throw new Error('手写页无法完整恢复，已保留原件');
  }

  return JSON.stringify(parsed.doc);
}

function identity(item: InkMedia): string
{

  return item.sha256 + ':' + item.pageIndex.toString();
}

/** 仅替换这份笔迹拥有的截图与插图，旧日程中的其他媒体和对象原样保留。 */
export function replaceInk(previous: string, objects: string, base: Attachment[], draft: DraftDoc,
  incoming: Attachment[]): InkUpdate
{
  const old: InkDocument | null = previous ? decode(previous) : null;
  const previousMedia: Set<string> = new Set<string>();
  const attachments: Attachment[] = [];
  const pages: Set<number> = new Set<number>();
  const media: InkMedia[] = [];
  const added: Set<string> = new Set<string>();
  const separate: boolean = old === null ? objects.length > 0 : old.separateObjects !== undefined;
  const newObjects: string = draft.pageObjects === undefined ? '' : draft.pageObjects;
  const data: InkDocument = { version: 1, pages: draft.pages, media: media };
  let offset: number = 0;

  if (old !== null)
  {
    for (const item of old.media)
    {
      previousMedia.add(identity(item));
    }
  }
  for (const item of base)
  {
    if (!previousMedia.has(identity(item)))
    {
      attachments.push(item);
      offset = Math.max(offset, item.pageIndex + 1);
    }
  }
  for (const item of incoming)
  {
    const index: number = item.pageIndex + offset;
    const ref: InkMedia = { sha256: item.sha256, pageIndex: index };

    if (!checkMedia(item) || item.pageIndex >= draft.pages.length || !Number.isSafeInteger(index))
    {
      throw new Error('手写附件的页码不完整');
    }
    if (!added.has(identity(ref)))
    {
      added.add(identity(ref));
      pages.add(item.pageIndex);
      media.push(ref);
      attachments.push({ sha256: item.sha256, pageIndex: index, name: item.name });
    }
  }
  if (pages.size !== draft.pages.length || pages.size === 0)
  {
    throw new Error('页截图不完整，请重新保存手写');
  }
  if (separate)
  {
    data.separateObjects = newObjects;
  }

  return { document: JSON.stringify(data), objects: separate ? objects : newObjects, attachments: attachments };
}

/** 比较可见笔迹和插入对象，退出手写板时暂存的后续修改不能被上一次回执清除。 */
export function matchesDraft(text: string, key: string, document: string, objects: string): boolean
{
  const current = parseDraft(text, key);
  const data = decode(document);
  const expected = data.separateObjects === undefined ? objects : data.separateObjects;

  return current.ok && (current.doc.pageObjects || '') === expected &&
    JSON.stringify(current.doc.pages) === JSON.stringify(data.pages);
}

export function inkMedia(document: string): InkMedia[]
{

  return decode(document).media;
}

/** 回执只留在本机，核对记录、版本和草稿键后才恢复尚未提交的手写。 */
export function readInkReceipt(text: string, recordId: string, baseTs: string, key: string): InkReceipt
{
  const value: InkReceipt = JSON.parse(text) as InkReceipt;

  if (!value || value.recordId !== recordId || value.baseTs !== baseTs || value.key !== key ||
    typeof value.ocrText !== 'string' || !value.update || typeof value.update.objects !== 'string' ||
    !Array.isArray(value.update.attachments) ||
    !value.update.attachments.every((ref: Attachment): boolean => checkMedia(ref) && typeof ref.name === 'string') ||
    !editableSource(value.update.document, value.update.objects, key))
  {
    throw new Error('手写草稿与当前日程不一致');
  }

  return value;
}
