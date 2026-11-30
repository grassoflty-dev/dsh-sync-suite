/**
 * 「媒体在本机是否可读」的**纯**视图状态（零 SDK import，可被 `tools/tsconfig.json`
 * 编译成 JS 由 Node 单测直接跑）。
 *
 * 契约：`docs/DATA-CONTRACT-v2.md` §5 P1-5 —— 媒体解包 / 搬运未落地前，`timeline/<date>/media/`
 * 可能没有对应文件；此时 app 必须显示**类型化占位文案 `媒体待迁移`**，绝不显示破图、
 * 不触发重复加载（`docs/REVIEW-b25.md` §C P2-3、`docs/REVIEW-b27.md` §4 P2-6）。
 *
 * 分工：文件到底在不在由 `attachmentStore.openMedia()` 判（要读 `fileIo` / 解压旧 zip）；
 * 本文件只负责「失败原因 → 用户可见的一行」的映射，并把成功 / 失败收敛成**同一种返回值形状**，
 * 让详情页与编辑页走同一个分支渲染，而不是各自写一套「先给一个可能不存在的 URI 再试着覆盖」。
 *
 * 文案纪律（b30）：**不新增用户词汇**。占位标题逐字取契约里的 `媒体待迁移`；三条原因行复用既有错误
 * 文案的短语/句子（`附件条目不存在（共享媒体与旧 zip 均缺失）`、`同步桥未就绪：无法解压附件`、`附件不存在`）。
 * `媒体待迁移：<原因>` 是本批的**拼接格式**（标题取契约、原因取既有文案），不是另起一套说法。
 */

/** 占位标题（契约 §5 P1-5 的原文，不得改写）。 */
export const MEDIA_PLACEHOLDER: string = '媒体待迁移';

/** 失败原因：共享媒体与旧 zip 都没有这个文件。 */
export const MEDIA_REASON_MISSING: string = 'media-missing';

/** 失败原因：需要解旧 zip，但同步桥未就绪（非文件缺失，重试可能就好）。 */
export const MEDIA_REASON_BRIDGE_UNREADY: string = 'media-bridge-unready';

/** 失败原因：旧数据（无 archive/entry）的本机散图不存在。 */
export const MEDIA_REASON_ATTACHMENT_ABSENT: string = 'media-attachment-absent';

/** 原因行：共享媒体与旧 zip 均缺失（逐字取现有错误文案的短语）。 */
const DETAIL_MISSING: string = '共享媒体与旧 zip 均缺失';

/** 原因行：同步桥未就绪（逐字取现有 `resolveImageUri()` 的抛错句子）。 */
const DETAIL_BRIDGE: string = '同步桥未就绪：无法解压附件';

/** 原因行：本机旧散图不存在（逐字取现有 `readAttachmentSync()` 的抛错短语）。 */
const DETAIL_ATTACHMENT: string = '附件不存在';

/** 一条媒体的可读状态：成功给 URI；失败给类型化原因（UI 据此渲染占位）。 */
export interface MediaViewState {
  /** 可读：`uri` 是可直接交给 `Image()` 的沙箱文件 URI。 */
  ok: boolean;
  /** 可读时的文件 URI；不可读时为空串（调用方不得拿它渲染图片）。 */
  uri: string;
  /** 不可读时的原因（`MEDIA_REASON_*`）；可读时为空串。 */
  reason: string;
}

/** 可读结果。 */
export function mediaViewReady(uri: string): MediaViewState {
  return { ok: true, uri: uri, reason: '' };
}

/** 不可读结果（原因必须来自 `MEDIA_REASON_*` 常量，便于测试与排障）。 */
export function mediaViewMissing(reason: string): MediaViewState {
  return { ok: false, uri: '', reason: reason };
}

/** 原因 → 一行用户可见说明（未知原因按「均缺失」处理，不编造新说法）。 */
export function mediaReasonDetail(reason: string): string {
  if (reason === MEDIA_REASON_BRIDGE_UNREADY) {
    return DETAIL_BRIDGE;
  }
  if (reason === MEDIA_REASON_ATTACHMENT_ABSENT) {
    return DETAIL_ATTACHMENT;
  }
  return DETAIL_MISSING;
}

/** 占位是否要渲染（可读 → false）。 */
export function mediaNeedsPlaceholder(state: MediaViewState): boolean {
  return state.ok ? false : true;
}

/** 占位行的一整句：`媒体待迁移：<原因>`（标题与原因都是既有词汇）。 */
export function mediaPlaceholderLine(state: MediaViewState): string {
  if (state.ok) {
    return '';
  }
  return mediaPlaceholderLineOf(state.reason);
}

/** 只有原因时的同一句（UI 已经单独存原因、不想再造一个 state 时用）。 */
export function mediaPlaceholderLineOf(reason: string): string {
  return `${MEDIA_PLACEHOLDER}：${mediaReasonDetail(reason)}`;
}
