/**
 * 手写附件与 OCR 文本整理（纯逻辑）。
 *
 * 契约：`docs/DATA-CONTRACT.md` §3.2 / `docs/DATA-CONTRACT-v2.md` §5
 * - 附件按 sha256 去重命名 `<sha256>.png`（旧散图）；
 * - **v2 共享媒体**：手写页 JPEG **与手写板里插入的图片**都落 `timeline/<date>/media/<sha16>.jpg`
 *   （`mediaRepoPath()`），跟着记录走、可上传、跨设备可见；旧 `devices/<id>/attachments/<date>.zip`
 *   只保留读取兼容；
 * - 分页识别结果 0→N 一次性拼接、空页跳过；
 * - 表格/公式不做整页结构化，统一降级为 `STRUCTURED_PLACEHOLDER` 占位符 + 原始截图兜底。
 */
import type { Attachment, RegionBox } from './types';
import type { TimelineMedia } from './timeline';
import { regionsToPlaceholders } from './regions';

/** 公式/图表在 AI 结构化文本中的占位符（原文仍可从 OCR 与截图查看）。 */
export const STRUCTURED_PLACEHOLDER = '[公式/图表: 查看手迹]';

/** 附件图片格式：JPEG（手写内容对画质要求不高，体积约 PNG 的 1/5）。 */
export const ATTACHMENT_IMAGE_EXT: string = '.jpg';

/** JPEG 压缩质量（0-100）——用户定版 ≈60，一页目标 ≤150KB。 */
export const ATTACHMENT_JPEG_QUALITY: number = 60;

/** 截图最长边上限（px）——超过就等比缩小，1440 足够看清手写。 */
export const ATTACHMENT_MAX_SIDE: number = 1440;

/** 按天打包的 zip 后缀。 */
export const ATTACHMENT_ARCHIVE_EXT: string = '.zip';

/** zip 内条目名前缀（`page-<pageIndex>-<sha8>.jpg`）。 */
const ZIP_ENTRY_PREFIX: string = 'page-';

const SHA256_RE = /^[0-9a-f]{64}$/;
/** 按天 zip 文件名：`YYYY-MM-DD.zip`。 */
const ARCHIVE_RE = /^\d{4}-\d{2}-\d{2}\.zip$/;
/** zip 条目名：`page-<N>-<8位十六进制>.jpg`。 */
const ZIP_ENTRY_RE = /^page-(\d{1,3})-([0-9a-f]{8})\.jpg$/;

/** 单页截图引用（生成 zip 格式附件时用）：页号 + sha256。 */
export interface PageShotRef {
  sha256: string;
  pageIndex: number;
}

/** 单页截图（生成散图格式附件时用）：额外带文件名。 */
export interface PageShot {
  sha256: string;
  name: string;
  pageIndex: number;
}

/** 校验并规范化 sha256：必须是小写/大写十六进制的 64 位摘要，输出小写。 */
function normalizeSha256(sha256: string): string {
  const value = typeof sha256 === 'string' ? sha256.trim().toLowerCase() : '';
  if (!SHA256_RE.test(value)) {
    throw new Error(`sha256 不合法（需 64 位十六进制）：${String(sha256)}`);
  }
  return value;
}

/** 附件文件名（散图，旧格式）：`<sha256>.png`。 */
export function attachmentFileName(sha256: string): string {
  return `${normalizeSha256(sha256)}.png`;
}

/** 新格式的散图名（本地 cache 里解出来的 JPEG）：`<sha256>.jpg`。 */
export function jpegFileName(sha256: string): string {
  return `${normalizeSha256(sha256)}${ATTACHMENT_IMAGE_EXT}`;
}

/** 按天 zip 的文件名：`2026-11-15.zip`（入参非法时抛错）。 */
export function dayArchiveName(dateKey: string): string {
  const value = typeof dateKey === 'string' ? dateKey.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`日期不合法（需 YYYY-MM-DD）：${String(dateKey)}`);
  }
  return `${value}${ATTACHMENT_ARCHIVE_EXT}`;
}

/** 仓库内共享时间线目录名（与 `model/syncUploadScope.ts` / 桥侧白名单同一个字面量）。 */
export const TIMELINE_DIR_NAME: string = 'timeline';

/**
 * v2 共享媒体文件名：`<sha256 前 16 位小写>.jpg`（`docs/DATA-CONTRACT-v2.md` §5）。
 *
 * 这是**唯一**判定点：记录里的 `media[].file` 与仓库里的实际文件名都从这里来，
 * 不允许调用方各自 `slice(0, 16)` 拼第二份。
 */
export function mediaFileName(sha256: string): string {
  return `${normalizeSha256(sha256).slice(0, 16)}${ATTACHMENT_IMAGE_EXT}`;
}

/**
 * v2 共享媒体的仓库相对路径：`timeline/<YYYY-MM-DD>/media/<sha16>.jpg`（契约 §5/§13）。
 *
 * 媒体跟着记录走（同一天的目录），因此它在可上传范围内、会随周期提交并被其他设备拉到；
 * 旧 `devices/<id>/attachments/` 是设备私有区，v2 上传口径明确排除（`model/syncUploadScope.ts`）。
 * 日期先过 `dayArchiveName()` 校验，非法日期抛错而不是拼出可疑路径。
 */
export function mediaRepoPath(dateKey: string, sha256: string): string {
  const date: string = dayArchiveName(dateKey).slice(0, 10);
  return `${TIMELINE_DIR_NAME}/${date}/media/${mediaFileName(sha256)}`;
}

/**
 * 从按天 zip 名反推日期（`2026-11-15.zip` → `2026-11-15`）；不是合法 zip 名返回空串。
 * 读侧据此把旧记录里的 `attachment.archive` 映射到共享媒体目录，不额外存第二个日期字段。
 */
export function dateKeyOfArchive(archive: string): string {
  const value: string = typeof archive === 'string' ? archive.trim() : '';
  if (!ARCHIVE_RE.test(value)) {
    return '';
  }
  return value.slice(0, 10);
}

/**
 * 媒体归属日：优先从 `archive` 名反推；反推不出来时用调用方给的**记录日期**兜底。
 *
 * 为什么需要兜底（`mod-app-media-missing-honest`）：旧引用 / 手工构造的 `Attachment` 可能没有
 * `archive`（`parseAttachmentList()` 对非法条目名会丢掉 archive+entry），但记录的日期一定知道。
 * 没有日期就不猜——返回空串，调用方不得拿它拼路径。
 */
export function mediaDayKey(archive: string, dateKey: string): string {
  const fromArchive: string = dateKeyOfArchive(archive);
  if (fromArchive.length > 0) {
    return fromArchive;
  }
  const fallback: string = typeof dateKey === 'string' ? dateKey.trim() : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(fallback) ? fallback : '';
}

/**
 * v2 记录的 `media[]` → 页面既有的 `Attachment[]` 视图（**读侧唯一转换点**）。
 *
 * 为什么需要：v2 记录只写 `media[{file,sha256,pageIndex}]`（契约 §5），而详情/编辑页吃的仍是
 * `attachments[]`。不映射的话，跨设备同步过来的记录会显示「0 页手迹」，并且编辑保存时
 * `timelineWriteStore.mediaOf()` 会把媒体引用整段丢掉。
 *
 * `archive/entry` 由**记录所在日**派生（`<date>.zip` / `<sha16>.jpg`）：
 * `archive` 只用于让 `resolveImageUri()` 反推日期去读 `timeline/<date>/media/<sha16>.jpg`，
 * `entry` 与共享媒体文件名一致，两条读路径（共享媒体 / 旧 zip）都不会拿到错名字。
 * 非法条目（sha256 非 64 位十六进制、文件名不是 `<sha16>.jpg`、日期非法）逐条跳过，不猜。
 */
export function attachmentsFromMedia(media: TimelineMedia[], dateKey: string): Attachment[] {
  const refs: Attachment[] = [];
  const list: TimelineMedia[] = Array.isArray(media) ? media : [];
  const date: string = typeof dateKey === 'string' ? dateKey.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return refs;
  }
  const archive: string = dayArchiveName(date);
  for (let index = 0; index < list.length; index++) {
    const item: TimelineMedia = list[index];
    if (item === null || item === undefined) {
      continue;
    }
    const sha256: string = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(sha256)) {
      continue;
    }
    const file: string = typeof item.file === 'string' ? item.file.trim() : '';
    if (file !== mediaFileName(sha256)) {
      continue; // 文件名必须与「唯一判定点」一致，否则宁可跳过也不指向可能不存在的图
    }
    const pageIndex: number = Number.isFinite(item.pageIndex) ? Math.max(0, Math.floor(item.pageIndex)) : 0;
    refs.push({ sha256: sha256, name: file, pageIndex: pageIndex, archive: archive, entry: file });
  }
  refs.sort((left: Attachment, right: Attachment) => left.pageIndex - right.pageIndex);
  return refs;
}

/** zip 内条目名：`page-<pageIndex>-<sha256 前 8 位>.jpg`（页号 0 起，负数按 0）。 */
export function zipEntryName(pageIndex: number, sha256: string): string {
  const digest = normalizeSha256(sha256);
  const page = Number.isFinite(pageIndex) ? Math.max(0, Math.floor(pageIndex)) : 0;
  return `${ZIP_ENTRY_PREFIX}${page}-${digest.slice(0, 8)}${ATTACHMENT_IMAGE_EXT}`;
}

/** 解析 zip 条目名；不是本应用的命名规则返回 `null`（调用方据此跳过）。 */
export function parseZipEntryName(entry: string): { pageIndex: number; sha8: string } | null {
  const value = typeof entry === 'string' ? entry.trim() : '';
  const matched = ZIP_ENTRY_RE.exec(value);
  if (matched === null) {
    return null;
  }
  const page = Number.parseInt(matched[1], 10);
  if (!Number.isFinite(page)) {
    return null;
  }
  return { pageIndex: page, sha8: matched[2] };
}

/** 是否是合法的按天 zip 名（用于过滤目录里的杂物）。 */
export function isDayArchiveName(name: string): boolean {
  return ARCHIVE_RE.test(typeof name === 'string' ? name.trim() : '');
}

/** 旧数据判定：没有 `archive`（或为空）→ 仍按散图路径读。 */
export function isLegacyAttachment(item: Attachment): boolean {
  return item.archive === undefined || item.archive === null || item.archive.length === 0;
}

/**
 * 由手写板各页截图信息生成 `Attachment[]`（按 pageIndex 升序，稳定）。
 * `name` 缺失或含路径分隔符时回退为 `<sha256>.png`，避免写出仓库目录之外。
 *
 * **旧格式（散图 PNG）**：仅在兼容旧数据/旧链路时使用；新链路用 `buildArchivedAttachmentRefs()`。
 */
export function buildAttachmentRefs(
  pages: PageShot[]
): Attachment[] {
  const refs: Array<{ attachment: Attachment; order: number }> = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const sha256 = normalizeSha256(page.sha256);
    const rawName = typeof page.name === 'string' ? page.name.trim() : '';
    const safeName =
      rawName.length > 0 && !rawName.includes('/') && !rawName.includes('\\')
        ? rawName
        : attachmentFileName(sha256);
    const pageIndex = Number.isFinite(page.pageIndex) ? Math.max(0, Math.floor(page.pageIndex)) : i;
    refs.push({ attachment: { sha256, name: safeName, pageIndex }, order: i });
  }
  refs.sort((left, right) => {
    if (left.attachment.pageIndex !== right.attachment.pageIndex) {
      return left.attachment.pageIndex - right.attachment.pageIndex;
    }
    return left.order - right.order;
  });
  return refs.map((item) => item.attachment);
}

/**
 * 由各页截图生成**按天 zip** 格式的 `Attachment[]`：
 * `{ sha256, name, pageIndex, archive: '2026-11-15.zip', entry: 'page-1-1a2b3c4d.jpg' }`。
 *
 * `dateKey` 是 `YYYY-MM-DD`（记录日期），决定条目落在哪一天的 zip 里；
 * 同一页重复出现时按 `页号` 去重（后写覆盖先写，保证同一页只引用一张图）。
 */
export function buildArchivedAttachmentRefs(
  pages: PageShotRef[],
  dateKey: string
): Attachment[] {
  const archive = dayArchiveName(dateKey);
  const byPage = new Map<number, Attachment>();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const sha256 = normalizeSha256(page.sha256);
    const pageIndex = Number.isFinite(page.pageIndex) ? Math.max(0, Math.floor(page.pageIndex)) : i;
    const entry = zipEntryName(pageIndex, sha256);
    byPage.set(pageIndex, { sha256, name: entry, pageIndex, archive, entry });
  }
  const result: Attachment[] = [];
  const keys: number[] = [];
  byPage.forEach((_value: Attachment, key: number) => {
    keys.push(key);
  });
  keys.sort((left: number, right: number) => left - right);
  for (let i = 0; i < keys.length; i++) {
    const item: Attachment | undefined = byPage.get(keys[i]);
    if (item !== undefined) {
      result.push(item);
    }
  }
  return result;
}

/**
 * 由**插入到页面里的图片**生成共享媒体引用（`mod-app-inserted-image-media`）。
 *
 * 与 `buildArchivedAttachmentRefs()` 的**唯一区别**：不按 `pageIndex` 折叠。一页可以既有页截图、
 * 又有多张插入图片，按页折叠（`Map<pageIndex, …>` 后写覆盖先写）会把其中一张的引用挤掉；
 * 记录要保留全部引用。这里按 `(sha256, pageIndex)` 去重：同一张图插到两页会保留两条引用
 * （契约 §5 允许同一个 `file` 被多处索引），内容仍只落一份（落盘侧按 sha16 去重）。
 *
 * 命名仍走 `zipEntryName()` / `mediaFileName()` 两个既有判定点，不新增第二套命名规则；
 * `archive`/`entry` 与页引用同形，只服务旧 zip 的读取回退 —— 真实字节在
 * `timeline/<date>/media/<sha16>.jpg`，位置按契约 §5 **推导**，不写进记录。
 *
 * 非法条目（sha256 不是 64 位十六进制）逐条跳过，不猜。
 */
export function buildImageAttachmentRefs(images: PageShotRef[], dateKey: string): Attachment[] {
  const archive: string = dayArchiveName(dateKey);
  const list: PageShotRef[] = Array.isArray(images) ? images : [];
  const seen: Set<string> = new Set<string>();
  const out: Attachment[] = [];
  for (let index = 0; index < list.length; index++) {
    const item: PageShotRef = list[index];
    if (item === null || item === undefined) {
      continue;
    }
    const sha256: string = typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '';
    if (!SHA256_RE.test(sha256)) {
      continue;
    }
    const pageIndex: number = Number.isFinite(item.pageIndex) ? Math.max(0, Math.floor(item.pageIndex)) : 0;
    const key: string = `${sha256}|${pageIndex}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const entry: string = zipEntryName(pageIndex, sha256);
    out.push({ sha256: sha256, name: entry, pageIndex: pageIndex, archive: archive, entry: entry });
  }
  out.sort((left: Attachment, right: Attachment) => {
    if (left.pageIndex !== right.pageIndex) {
      return left.pageIndex - right.pageIndex;
    }
    return left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0;
  });
  return out;
}

/**
 * 解析某条记录的附件 JSON（详情页/Edit 页共用）。
 *
 * 兼容两种形态：
 * - 旧：`{sha256, name, pageIndex}`（无 `archive`）→ 走散图路径；
 * - 新：额外带 `archive` + `entry` → 走 zip 解压路径。
 * 坏条目一律跳过（不让页面崩）。
 */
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
    if (!SHA256_RE.test(typeof item.sha256 === 'string' ? item.sha256.trim().toLowerCase() : '')) {
      continue;
    }
    if (typeof item.name !== 'string' || !Number.isFinite(item.pageIndex)) {
      continue;
    }
    const attachment: Attachment = {
      sha256: item.sha256.trim().toLowerCase(),
      name: item.name,
      pageIndex: Math.max(0, Math.floor(item.pageIndex))
    };
    // 新格式：archive + entry 必须同时合法才认；否则按旧格式（散图）处理
    if (typeof item.archive === 'string' && isDayArchiveName(item.archive)) {
      const entry = typeof item.entry === 'string' ? item.entry.trim() : '';
      if (parseZipEntryName(entry) !== null) {
        attachment.archive = item.archive.trim();
        attachment.entry = entry;
      }
    }
    list.push(attachment);
  }
  list.sort((left: Attachment, right: Attachment) => left.pageIndex - right.pageIndex);
  return list;
}

/**
 * 分页识别结果 0→N 拼接：逐页去除首尾空白，空页跳过，页间用单个换行连接。
 */
export function concatPageTexts(results: string[]): string {
  const parts: string[] = [];
  for (const raw of results) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length === 0) {
      continue;
    }
    parts.push(text);
  }
  return parts.join('\n');
}

/** 行内 LaTeX（`$x^2$`），只接受数学字符集，避免误伤「$5 和 $10」这类中文文本。 */
const LATEX_INLINE_RE = /\$[A-Za-z0-9\\^_{}()[\]+\-*=/. ]{1,120}\$/;
/** 行间公式定界符 `$$ … $$`、`\[ … \]`、`\( … \)`。 */
const LATEX_DISPLAY_RE = /\$\$|\\\[|\\\]|\\\(|\\\)/;
/** 常见 LaTeX 命令。 */
const LATEX_COMMAND_RE =
  /\\(?:frac|sqrt|sum|int|iint|prod|lim|alpha|beta|gamma|delta|theta|lambda|mu|sigma|omega|pi|times|cdot|div|pm|le|ge|leq|geq|neq|approx|infty|partial|nabla|begin|end|left|right|text|mathrm|mathbf|overline|vec|hat|bar|dot)\b/;
/** 表格行：一行里至少两根竖线（Markdown/OCR 表格）。 */
const TABLE_PIPE_RE = /\|.*\|/;
/** 表格分隔行：`| --- | --- |` 或 `+----+----+`。 */
const TABLE_SEPARATOR_RE = /^\s*\|?[\s:|-]*-{3,}[\s:|-]*\|?\s*$/;
const ASCII_TABLE_RE = /^\s*[+|][-=+|\s]{2,}[+|]\s*$/;

/** 该行是否为表格/公式等「不宜结构化」的内容。 */
function isComplexLine(trimmed: string): boolean {
  if (trimmed.length === 0) {
    return false;
  }
  return (
    LATEX_DISPLAY_RE.test(trimmed) ||
    LATEX_INLINE_RE.test(trimmed) ||
    LATEX_COMMAND_RE.test(trimmed) ||
    TABLE_SEPARATOR_RE.test(trimmed) ||
    ASCII_TABLE_RE.test(trimmed) ||
    TABLE_PIPE_RE.test(trimmed)
  );
}

/**
 * 按页拼正文：
 * - 文字页 = `replaceComplexBlocks(该页文本).trim()`，空串跳过（不产生空行）；
 * - 随后**追加该页的区域占位符**（`[图表/公式: 查看手迹 · 第N页·区域M]`，按 y 升序、区域序号 1 起，
 *   见 `regions.ts`）——框内内容不参与 OCR，正文只留占位符指向原图；
 * - 页间用单个 `'\n'` 连接；全空返回 `''`。
 *
 * `pageTexts` 与页一一对齐（页数以此为准）；`pageRegions` 短于 `pageTexts` 或缺省时，
 * 该页按「无区域」处理（多出的 `pageRegions` 会被忽略）。
 */
export function composePageBody(pageTexts: string[], pageRegions: RegionBox[][]): string {
  const texts: string[] = Array.isArray(pageTexts) ? pageTexts : [];
  const regionsByPage: RegionBox[][] = Array.isArray(pageRegions) ? pageRegions : [];
  const parts: string[] = [];
  for (let pageIndex = 0; pageIndex < texts.length; pageIndex++) {
    const raw: string = texts[pageIndex];
    const text: string = replaceComplexBlocks(typeof raw === 'string' ? raw : '').trim();
    if (text.length > 0) {
      parts.push(text);
    }
    let pageBoxes: RegionBox[] = [];
    if (pageIndex < regionsByPage.length && Array.isArray(regionsByPage[pageIndex])) {
      pageBoxes = regionsByPage[pageIndex];
    }
    const placeholders: string[] = regionsToPlaceholders(pageIndex, pageBoxes);
    for (let index = 0; index < placeholders.length; index++) {
      parts.push(placeholders[index]);
    }
  }
  return parts.join('\n');
}

/**
 * 把 OCR 文本里的表格/公式/LaTeX 行替换为占位符，普通文本原样保留。
 * 连续的多行复杂内容只保留一个占位符，避免刷屏；空行与普通行不做任何改动。
 */
export function replaceComplexBlocks(ocrText: string): string {
  const text = typeof ocrText === 'string' ? ocrText : '';
  if (text.length === 0) {
    return '';
  }
  const lines = text.split(/\r?\n/);
  const output: string[] = [];
  let previousWasPlaceholder = false;
  for (const line of lines) {
    if (isComplexLine(line.trim())) {
      if (!previousWasPlaceholder) {
        output.push(STRUCTURED_PLACEHOLDER);
      }
      previousWasPlaceholder = true;
      continue;
    }
    output.push(line);
    previousWasPlaceholder = false;
  }
  return output.join('\n');
}
