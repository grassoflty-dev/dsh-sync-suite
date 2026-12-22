interface TextRoles
{
  display: number;
  heading: number;
  section: number;
  body: number;
  label: number;
  meta: number;
}

interface Corners
{
  panel: number;
  control: number;
  pill: number;
}

export const TYPE: TextRoles = {
  display: 26, heading: 22, section: 18, body: 16, label: 15, meta: 14
};

export const LEADING: TextRoles = {
  display: 36, heading: 32, section: 28, body: 26, label: 22, meta: 20
};

export const CORNER: Corners = { panel: 16, control: 12, pill: 24 };

export interface PageMetrics
{
  inset: number;
  headerInset: number;
  showMark: boolean;
  shortWindow: boolean;
  formInset: number;
}

/** 小窗优先保留标题和内容，大屏控制阅读宽度，避免编辑框横跨整张平板。 */
export function pageMetrics(width: number, height: number): PageMetrics
{
  const inset: number = width >= 840 ? 24 : (width >= 400 ? 16 : 12);
  const shortWindow: boolean = height > 0 && height < 480;
  const formInset: number = Math.max(inset, Math.floor((width - 760) / 2));

  return {
    inset: inset, headerInset: shortWindow ? 4 : 12, showMark: width >= 380 && !shortWindow,
    shortWindow: shortWindow, formInset: formInset
  };
}
