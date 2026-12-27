import { contrastRatio } from '../.build/model/theme.js';
import { BRUSHES, brushSpec, paintFor } from '../.build/model/brush.js';
import { PEN_COLORS, PEN_WIDTHS, DEFAULT_ERASER_INDEX, ERASER_BASES } from '../.build/model/strokeHistory.js';
import { fixture } from './pageFixture.mjs';
import { writingLayout } from '../.build/model/toolbarMetrics.js';
import { isLandscapeSize, SPACING } from '../.build/common/uiTokens.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const pagePath = join(here, '..', '..', 'entry', 'src', 'harmony', 'ets', 'pages', 'Handwriting.ets');
const source = readFileSync(pagePath, 'utf8');

/** 去掉注释，避免文档里的示例文字干扰断言。 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

/**
 * 取出某个 `@Builder`/方法**定义**体（两空格缩进的 `name(` 开头，到下一个 `@Builder` 或 `build()`）。
 *
 * 注意必须匹配「定义」而不是调用点：同一个 builder 可能先被 `this.xxx()` 调用、后定义
 * （例如 `pageStepperVertical` 先被 railBar 调用），用 `indexOf('xxx(')` 会命中调用处。
 */
function builderBody(name) {
  // 允许修饰符（`private` / `static` / `async`，如 `private async finish`）
  const match = new RegExp(`\\n  (?:private |static |async |protected )*${name}\\(`).exec(code);
  assert.ok(match !== null, `找不到 ${name} 的定义`);
  const start = match.index;
  // 成员结束 = 第一个「正好两空格缩进的收尾大括号」；嵌套块都是 4 空格以上，不会误判
  const end = code.indexOf('\n  }\n', start);
  return end > 0 ? code.slice(start, end + 5) : code.slice(start);
}

describe('手写板工具区与画布分界', () =>
{
  test('「笔迹设置」面板 = 笔形 + 粗细 + 颜色 三段：标题、chip、档位格、色块、两条 1vp 分割线', () => {
    const panel = builderBody('overlayPanel');
    // 面板宽度 ≥260vp（三段后用户定版），且只在「笔迹设置」时用宽面板
    assert.ok(/const INK_PANEL_MIN_WIDTH: number = 260;/.test(code), 'INK_PANEL_MIN_WIDTH 必须是 260');
    assert.ok(/INK_PANEL_MIN_WIDTH \+ 2 \* SPACING\.sm/.test(builderBody('panelWidth')), '笔迹设置面板宽 = 260 + 两侧 padding');
    assert.ok(/\.constraintSize\(\{ minWidth: MENU_MIN_WIDTH, maxHeight: this\.panelHeight\(\) \}\)/.test(panel), '面板仍要 ≥140 的下限兜底');

    // 三段小标题 + 总标题
    assert.ok(/Text\('笔迹设置'\)/.test(panel), '面板必须有「笔迹设置」标题');
    assert.ok(/Text\('笔形'\)/.test(panel), '面板必须有「笔形」小标题');
    assert.ok(/Text\('粗细'\)/.test(panel), '面板必须有「粗细」小标题');
    assert.ok(/Text\('颜色'\)/.test(panel), '面板必须有「颜色」小标题');

    // 段 1：5 个笔刷 chip（名称来自 BRUSHES，选中显示 ✓）
    assert.ok(/ForEach\(\s*BRUSHES/.test(panel), '笔形段必须遍历 5 种笔刷');
    assert.ok(/Text\(spec\.label\)/.test(panel), 'chip 必须显示笔刷名');
    assert.ok(/Text\('✓'\)/.test(panel), '选中 chip 必须显示 ✓');
    assert.ok(/Flex\(\{ direction: FlexDirection\.Row, wrap: FlexWrap\.Wrap/.test(panel), 'chip 必须可换行（窄屏两行）');
    assert.ok(/CHIP_HEIGHT/.test(panel), 'chip 触控高度必须用 CHIP_HEIGHT');
    assert.ok(/const CHIP_HEIGHT: number = 40;/.test(code), 'CHIP_HEIGHT 必须是 40（≥40 触控）');

    // 三条段之间各有 1vp 分割线（笔形→粗细、粗细→颜色）→ 至少 2 处
    const dividers = (panel.match(/Divider\(\)\s*\n\s*\.strokeWidth\(DIVIDER\)/g) ?? []).length;
    assert.ok(dividers >= 2, `段间应有 ≥2 条 1vp 分割线，实际 ${dividers}`);
    assert.ok(/\.color\(\$r\('app\.color\.divider'\)\)/.test(panel), '分割线颜色必须是 app.color.divider');

    // 段 2：5 个档位格（圆点 + 数值，等分，选中加粗描边 + 高亮）
    assert.ok(/ForEach\(\s*PEN_WIDTHS/.test(panel), '粗细段必须遍历 5 档');
    assert.ok(/\.width\(SIZE_DOTS\[index\]\)/.test(panel), '档位圆点必须显式 width');
    assert.ok(/\.height\(SIZE_DOTS\[index\]\)/.test(panel), '档位圆点必须显式 height');
    assert.ok(/\.borderRadius\(SIZE_DOTS\[index\] \/ 2\)/.test(panel), '档位圆点必须显式 borderRadius');
    assert.ok(/Text\(`\$\{width\}`\)/.test(panel), '档位格必须显示数值');
    assert.ok(/FontWeight\.Bold/.test(panel), '选中的档位数值必须加粗');

    // 段 3：5 个颜色（20×20 色块 + 色名，选中加 2vp 描边）
    assert.ok(/ForEach\(\s*PEN_COLORS/.test(panel), '颜色段必须遍历 5 种颜色');
    assert.ok(/Text\(COLOR_LABELS\[index\]\)/.test(panel), '颜色格必须显示色名');
    assert.ok(/width: this\.pagerState\.penColor === color \? 2 : 1/.test(panel), '选中色块必须加粗描边');
    assert.ok(/\.layoutWeight\(1\)/.test(panel), '档位格/颜色格必须等分');
  });

  test('点选项只生效、不关面板（方便连续调）；点面板外由 scrim 关', () => {
    for (const fn of ['pickBrush', 'pickWidth', 'pickColor']) {
      const body = builderBody(fn);
      assert.equal(/this\.panel = ''/.test(body), false, `${fn} 不得再关面板（用户要求连续调）`);
      assert.ok(/panel=open/.test(body), `${fn} 日志必须标明 panel=open`);
    }
    // 三个 pick 都被面板直接调用
    const panel = builderBody('overlayPanel');
    assert.ok(/this\.pickBrush\(spec\.kind\)/.test(panel), 'chip 点击必须直接 pickBrush');
    assert.ok(/this\.pickWidth\(width\)/.test(panel), '档位格点击必须直接 pickWidth');
    assert.ok(/this\.pickColor\(color\)/.test(panel), '颜色格点击必须直接 pickColor');
    // 点面板外仍能关（scrim 走 closeOverlays）
    assert.ok(/this\.closeOverlays\(\)/.test(builderBody('overlayScrim')), '点面板外必须走 closeOverlays 关闭');
  });

  test('菜单开合有 hilog 自证标记 `[hw] menu=<name> open=<0|1>` / `[hw] ink …`', () => {
    assert.ok(/\[hw\] menu=\$\{name\} open=/.test(source), '缺少 [hw] menu=<name> open=<0|1> 日志');
    for (const marker of [
      '[hw] menu=none open=0',
      '[hw] tool=',
      '[hw] delete confirm stage=',
      '[hw] page insert',
      '[hw] page deleted',
      '[hw] ink brush='
    ]) {
      assert.ok(source.includes(marker), `缺少日志标记 ${marker}`);
    }
    // 选笔形 / 选档位都要打「组合 + 已关闭」，真机可对照按钮文案
    for (const fn of ['pickBrush', 'pickWidth']) {
      const body = builderBody(fn);
      assert.ok(/panel=open/.test(body), `${fn} 日志必须标明 panel=open（选完不关面板）`);
      assert.ok(/\[hw\] ink brush=/.test(body), `${fn} 必须打 [hw] ink 日志`);
    }
  });

  test('颜色并入面板：色名表 + 面板内 5 个色块（工具条不再有颜色按钮）', () => {
    assert.ok(/COLOR_LABELS: string\[\] = \['黑', '红', '蓝', '绿', '橙'\]/.test(code), '色名表必须是 黑/红/蓝/绿/橙');
    const panel = builderBody('overlayPanel');
    assert.ok(/Text\(COLOR_LABELS\[index\]\)/.test(panel), '颜色段必须显示色名');
    assert.ok(/ForEach\(\s*PEN_COLORS/.test(panel), '颜色段必须遍历 5 种颜色');
    assert.ok(/\.width\(20\)/.test(panel) && /\.height\(20\)/.test(panel), '颜色色块必须 20×20');
    for (const bar of ['topBar', 'railBar']) {
      assert.equal(/colorMenuButton|railColorButton/.test(builderBody(bar)), false, `${bar} 不得再有颜色按钮`);
    }
  });
});

// ---------------------------------------------------------------------------
// 真机 P0（2026-11-15 横屏）：点 `+` 后内部状态已是 2/2、`ui layout` 里也出现了 hw-page-p2，
// 但父页面页码仍显示 1/1，`−` 因此一直禁用（删除功能完全不可用）。
// 根因：父页面自己维护了一份 @State pageCount/currentPage 副本，只在 onStateChange 里同步，
// 而插页/删页走的是 state.insertPageAfterCurrent()/removePage()（不触发回调）。
// 定版：**唯一真相源** = pagerState；父页面 build 里直接读，不再留副本。
// ---------------------------------------------------------------------------

describe('手写板页码状态：单一真相源（P0 回归）', () => {
  test('父页面不再持有 pageCount / currentPage / undoSteps / redoAvailable 的 @State 副本', () => {
    for (const field of ['pageCount', 'currentPage', 'undoSteps', 'redoAvailable']) {
      assert.equal(
        new RegExp(`@State ${field}:`).test(code),
        false,
        `不得再声明 @State ${field} 副本（真相源在 pagerState）`
      );
      assert.equal(
        new RegExp(`this\\.${field}\\b`).test(code),
        false,
        `不得再读写 this.${field}（会变成两份真相）`
      );
    }
  });

  test('页码/可用性都通过 pageTotal()/pageIndex() 读 pagerState', () => {
    const total = builderBody('pageTotal');
    assert.ok(/return this\.pagerState\.pages;/.test(total), 'pageTotal() 必须读 pagerState.pages');
    const index = builderBody('pageIndex');
    assert.ok(/return this\.pagerState\.current;/.test(index), 'pageIndex() 必须读 pagerState.current');
    // 三处页面文本 + 两处 enabled 都必须走这两个读取器
    assert.match(builderBody('pageStepper'), /this\.pageIndex\(\) \+ 1.*this\.pageTotal\(\)/);
    assert.ok(/\.enabled\(this\.pageTotal\(\) > 1\)/.test(code), '`−` 的 enabled 必须读 pageTotal()');
    assert.ok(/\.enabled\(this\.pageTotal\(\) < MAX_HANDWRITING_PAGES\)/.test(code), '`+` 的 enabled 必须读 pageTotal()');
  });

  test('插页/删页/翻页后都会 bump uiTick 强制重绘（不依赖隐式观察）', () => {
    assert.ok(/@State uiTick: number = 0;/.test(code), '必须有 uiTick 重绘信号');
    assert.ok(/private touchUi\(\): void/.test(code), '必须有 touchUi()');
    for (const fn of ['insertPage', 'confirmDelete', 'goPrevPage', 'goNextPage']) {
      assert.ok(/this\.touchUi\(\);/.test(builderBody(fn)), `${fn} 变更状态后必须 touchUi()`);
    }
    // build 里必须读取 uiTick 建立依赖
    assert.ok(/if \(this\.uiTick < 0\)/.test(builderBody('build')), 'build() 必须读取 uiTick 建立重绘依赖');
  });

  test('pager 的 onStateChange 只用于触发重绘，不再写回副本', () => {
    assert.ok(/onStateChange: \(\) =>\s*\{\s*this\.touchUi\(\);\s*\}/.test(code), 'onStateChange 必须只调 touchUi()');
  });

  test('插页/删页有 hilog 取证（页码文本可对照）', () => {
    assert.ok(/\[hw\] page insert after, now=/.test(source), '插页日志');
    assert.ok(/\[hw\] pages \$\{action\} total=\$\{this\.pageTotal\(\)\} current=\$\{this\.pageIndex\(\) \+ 1\}/.test(source), '页状态日志必须打印 total/current');
    assert.ok(/canDelete=\$\{this\.pageTotal\(\) > 1\}/.test(source), '页状态日志必须打印 canDelete');
  });
});

// ---------------------------------------------------------------------------

describe('返回与本机草稿', () =>
{
  test('退出 = 存草稿 → router.back()，不二次确认', () => {
    const body = builderBody('exitWritingBoard');
    assert.ok(/this\.clearDraftTimer\(\);/.test(body), '退出前先取消防抖定时器');
    assert.match(body, /!this\.saveDraftNow\(true\)\)\s*\{\s*return;/);
    assert.ok(/router\.back\(\)/.test(body), '退出必须返回上一页');
    assert.equal(/confirmStage/.test(body), false, '退出不得弹二次确认');
    assert.ok(body.indexOf('router.back()') > body.indexOf('saveDraftNow'), '必须先存再返回');
  });

  test('系统返回/侧滑返回走同一条路径（onBackPress 存草稿）', () => {
    const body = builderBody('onBackPress');
    assert.match(body, /this\.exitWritingBoard\(\);/);
    assert.match(body, /this\.cancelOperation\(\);/);
    assert.match(body, /this\.dismissPreview\(\);/);
    assert.match(body, /return true;/);
  });

  test('抬笔/页切换/插页/删页/建框删框都会触发防抖保存', () => {
    // 抬笔/建框/删框/拖框：画布组件调用 state.notifyDirty()（父页面据此防抖存盘）
    const pagerPath = pagePath.replace(/pages[\\/]Handwriting\.ets$/, 'handwriting/HandwritingPager.ets');
    const pager = readFileSync(pagerPath, 'utf8');
    const strokeUp = pager.slice(pager.indexOf('this.state.pushStroke('), pager.indexOf('this.state.pushStroke(') + 200);
    assert.ok(/notifyDirty\(\)/.test(strokeUp), '抬笔（pushStroke 之后）必须 notifyDirty()');
    for (const fn of ['handleGestureEnd', 'removeRegionAt']) {
      assert.ok(/notifyDirty\(\)/.test(pager.slice(pager.indexOf(fn), pager.indexOf(fn) + 900)), `${fn} 必须 notifyDirty()`);
    }
    assert.ok(pager.includes('.onAreaChange('), '画布必须有 onAreaChange');
    assert.ok(/this\.state\.notifyCanvasReady\(\)/.test(pager), '画布尺寸就绪必须通知父页面（恢复草稿要用）');
    // 页切换 / 插页 / 删页
    for (const fn of ['goPrevPage', 'goNextPage', 'insertPage', 'confirmDelete']) {
      assert.ok(/this\.scheduleDraftSave\(\);/.test(builderBody(fn)), `${fn} 必须触发 scheduleDraftSave()`);
    }
    // 防抖 2s
    assert.ok(/const DRAFT_SAVE_DEBOUNCE_MS: number = 2000;/.test(code), '防抖必须是 2s');
    assert.ok(/setTimeout\(\(\) =>\s*\{/.test(builderBody('scheduleDraftSave')), '必须用 setTimeout 防抖');
  });

  test('保存和取消保留草稿，只有清空内容才移除本机副本', () =>
  {
    const save = builderBody('saveDraftNow');

    assert.match(save, /if \(this\.draftClosed \|\| !this\.draftDirty\)/);
    assert.match(save, /if \(!hasContent\(doc\)\)\s*\{\s*draftStore\.deleteDraftSync/);
    assert.equal(code.split('draftStore.deleteDraftSync').length - 1, 1);
    assert.match(builderBody('handoff'), /this\.draftClosed = true;\s*router\.back\(\);/);
  });

  test('读取较新的完整版本，坏文件保留并告警，按原页号重投影', () =>
  {
    const restore = builderBody('restoreDraft');
    const apply = builderBody('applyPendingDraft');

    assert.match(restore, /parseDraft\(draftStore\.readDraftSync\(this\.draftKey\)/);
    assert.match(restore, /parseDraft\(AppStorage\.get<string>\('handwriting\.sourceDraft'\)/);
    assert.match(restore, /local\.doc\.updatedAt >= source\.doc\.updatedAt/);
    assert.match(restore, /local\.reason !== 'empty'/);
    assert.match(restore, /this\.restoreProblem =/);
    assert.doesNotMatch(restore, /deleteDraftSync/);
    assert.match(apply, /isUsableCanvas\(w, h\)/);
    assert.match(apply, /fromDraftStrokes\(doc\.pages\[index\]\.strokes, w, h\)/);
    assert.match(apply, /fromDraftBoxes\(page\.boxes\)/);
    assert.match(apply, /restorePages\(ids, boxes\)/);
    assert.match(apply, /parsePageObjectsDoc\(objects\)/);
    assert.match(apply, /jumpTo\(doc\.current\)/);
    assert.match(apply, /DRAFT_TOAST_RESTORED/);
  });

  test('draftKey：路由参数优先，其次 AppStorage，最后默认键', () => {
    const body = builderBody('resolveDraftKey');
    assert.ok(/params\['draftKey'\]/.test(body), '优先读路由参数 draftKey');
    assert.ok(/AppStorage\.get<string>\('handwriting\.draftKey'\)/.test(body), '其次读 AppStorage');
    assert.ok(/DRAFT_KEY_DEFAULT/.test(body), '兜底默认键');
    assert.ok(/sanitizeDraftKey/.test(body), '必须清洗 key（防目录穿越）');
  });

  test('草稿写入全部页面和对象，超限禁止截断', () =>
  {
    assert.doesNotMatch(code, /fitDraftToLimits|只保留前 10 页/);
    assert.match(builderBody('saveDraftNow'), /saveDraftSync\(this\.draftKey, JSON\.stringify\(doc\)\)/);
    assert.match(builderBody('buildDraftDoc'), /serializePageObjects\(this\.objectsByPage\)/);
    assert.match(builderBody('writeObjects'), /scheduleDraftSave\(\)/);
  });
});

// ---------------------------------------------------------------------------
// B3 步 1：完成流程（遮罩 + 占位符 + 反馈）的源码级集成断言
// ---------------------------------------------------------------------------

describe('完成流程：对象遮罩、占位符与完成反馈', () => {
  test('finish() 合并了 objectsToMask 的矩形（插入对象区域不送 OCR）', () => {
    const finish = builderBody('finish');
    assert.match(finish, /mergeObjectMasks\(/, 'finish 必须把插入对象合并进遮罩');
    assert.match(finish, /pageRegions: recognize \? this\.mergeObjectMasks/);
    const merge = builderBody('mergeObjectMasks');
    assert.match(merge, /objectsToMask\(/, '合并逻辑必须调用 objectsToMask（唯一开关点）');
    assert.match(merge, /objectsOfPage\(this\.objectsByPage/, '遮罩必须按页取对象（不串页）');
  });

  test('正文占位符按 y 升序拼装，且图片/表格各用自己的文案', () => {
    const compose = builderBody('composeBodyWithObjects');
    assert.match(compose, /sortObjectsByPosition\(/, '占位符必须按 y 升序（同 y 按 x）');
    assert.match(compose, /placeholderOf\(object, index \+ 1\)/, '每页占位符要带页号');
    const one = builderBody('placeholderOf');
    assert.match(one, /tablePlaceholder\(rows, cols, pageNumber\)/, '表格用 tablePlaceholder');
    assert.match(one, /objectPlaceholder\(object, pageNumber\)/, '图片/框用 objectPlaceholder');
  });

  test('识别仅从更多菜单进入，预览可追加、仅留原图或返回继续写', () =>
  {
    const preview = builderBody('operationPanel');

    assert.equal(code.split('this.finish(true)').length - 1, 1);
    assert.match(builderBody('overlayPanel'), /Button\('识别文字'\)[\s\S]*?this\.finish\(true\)/);
    assert.match(preview, /Button\('追加到正文'\)[\s\S]*?this\.handoff\(this\.previewText, this\.previewRaw\)/);
    assert.match(preview, /Button\('仅保存手写'\)[\s\S]*?this\.handoff\('', ''\)/);
    assert.match(preview, /Button\('继续书写'\)[\s\S]*?this\.dismissPreview\(\)/);
  });

  test('编辑页同时显示「媒体 N 项」（正文行 + 附件区；b30 起附件含插入图片，按「页」计数会多算）', () => {
    const editorPath = join(here, '..', '..', 'entry', 'src', 'main', 'ets', 'components', 'RecordEditorView.ets');
    const editor = readFileSync(editorPath, 'utf8');
    const hits = [...editor.matchAll(/媒体 \$\{this\.attachments\.length\} 项/g)];
    assert.ok(hits.length >= 2, `正文行与附件区都应有「媒体 N 项」，实际 ${hits.length} 处`);
    // 强化：同一份列表里既有页截图也有插图，不得再按「页」计数（mod-app-inserted-image-media）。
    assert.equal(/手迹 \$\{this\.attachments\.length\} 页/.test(editor), false,
      '插图也进同一份媒体列表，按「页」计数会把插图算成页');
  });

  // 回归：新建记录若不传 draftKey，手写板回退到固定 'default' 键，会把上一次验收/上一条记录的
  // 页数与笔迹恢复进新记录 —— 真机「插页后 2/3 而非 2/2」的根因。编辑器必须显式传每会话唯一键。
  test('打开手写板必须显式传 draftKey（新建记录不得复用固定 default 草稿）', () => {
    const editorPath = join(here, '..', '..', 'entry', 'src', 'main', 'ets', 'components', 'RecordEditorView.ets');
    const editor = readFileSync(editorPath, 'utf8');
    const open = editor.slice(editor.indexOf('private openWritingBoard()'), editor.indexOf('private save()'));
    assert.match(open, /'draftKey': this\.writingDraftKey\(\)/, '必须用每会话唯一的 draftKey 进入手写板');
    const keyFn = editor.slice(editor.indexOf('private writingDraftKey()'), editor.indexOf('private openWritingBoard()'));
    assert.match(keyFn, /this\.recordId\.length > 0[\s\S]{0,60}return spaceDraftKey\(this\.recordId, this\.spaceId\)/,
      '已有记录按空间和记录标识取草稿');
    assert.match(keyFn, /new-\$\{Date\.now\(\)\.toString\(\)\}/, '新建记录用 new-<时间戳> 独立键');
  });
});

describe('表格逐格 OCR（B3 步 2）的源码级接线', () => {
  test('finish() 把 ocrEnabled 的表格收集成任务并传给 OCR（含 cellRegions 使用点）', () => {
    const finish = builderBody('finish');
    assert.match(finish, /tableTasks: recognize \? this\.collectTableTasks\(ids\) : \[\]/);
    const collect = builderBody('collectTableTasks');
    assert.match(collect, /tableOcrEnabled\(object\)/, '只收开启识别的表格');
    // cellRegions 在管理器里用（整页截图坐标系）
    const manager = readFileSync(join(here, '..', '..', 'entry', 'src', 'harmony', 'ets', 'ocr', 'OcrBatchManager.ets'), 'utf8');
    assert.match(manager, /cellRegions\(task\.rect, pageW, pageH, task\.rows, task\.cols\)/, '必须用 cellRegions 换算格子');
  });

  test('成功路径用 tableToMarkdown，失败路径回退 tablePlaceholder', () => {
    const manager = readFileSync(join(here, '..', '..', 'entry', 'src', 'harmony', 'ets', 'ocr', 'OcrBatchManager.ets'), 'utf8');
    assert.match(manager, /markdown: tableToMarkdown\(matrix\)/, '成功必须产出 Markdown');
    const compose = builderBody('composeBodyWithObjects');
    assert.match(compose, /markdowns\.get\(object\.id\)/, '正文优先用识别出的 Markdown');
    const one = builderBody('placeholderOf');
    assert.match(one, /tablePlaceholder\(rows, cols, pageNumber\)/, '失败/关闭回退占位符');
  });

  test('超时与失败格策略：每格 5s、总 60s、失败过半放弃', () => {
    const manager = readFileSync(join(here, '..', '..', 'entry', 'src', 'harmony', 'ets', 'ocr', 'OcrBatchManager.ets'), 'utf8');
    assert.match(manager, /TABLE_CELL_TIMEOUT_MS/, '每格超时用常量');
    assert.match(manager, /TABLE_OCR_TIMEOUT_MS/, '总超时用常量');
    assert.match(manager, /failed > Math\.floor\(cells\.length \/ 2\)/, '失败格数过半必须放弃该表');
    assert.match(manager, /表格识别超时，已保留原图/, '失败要有可读原因');
  });

  test('ocrEnabled 开关写回对象（赋值存在 + 重绘）', () => {
    const toggle = builderBody('toggleTableOcr');
    assert.match(toggle, /ocrEnabled: !tableOcrEnabled\(table\)/, '开关必须写回 ocrEnabled');
    assert.match(toggle, /this\.writeObjects\(/, '写回当前页');
    assert.match(toggle, /this\.redrawObjects\(\)/, '必须重绘（关闭后整块填白）');
    const insert = builderBody('insertTable');
    assert.match(insert, /canOcrTable\(rows, cols\)/, '插入时按 canOcrTable 决定是否识别');
    assert.match(insert, /表格超过 6×6，已关闭文字识别/, '超限必须提示');
  });
});

describe('reviewer 阻塞缺陷 D2 / D4 的源码级回归', () => {
  const managerPath = join(here, '..', '..', 'entry', 'src', 'harmony', 'ets', 'ocr', 'OcrBatchManager.ets');

  test('D2：cellRegions 数量 != rows*cols 时直接 failed（不产出空壳 Markdown）', () => {
    const manager = readFileSync(managerPath, 'utf8');
    assert.match(
      manager,
      /if \(cells\.length !== task\.rows \* task\.cols\) \{/,
      '必须有「格子数 !== rows*cols」的守卫'
    );
    assert.match(manager, /表格格子数异常：已保留原图/, '守卫要给可读原因');
    // 守卫必须在 tableToMarkdown 之前（否则空壳会先被拼出来）
    const guard = manager.indexOf('cells.length !== task.rows * task.cols');
    const markdown = manager.indexOf('markdown: tableToMarkdown(matrix)');
    assert.ok(guard > 0 && markdown > 0 && guard < markdown, '守卫必须早于 tableToMarkdown');
  });

  test('D4：超时/失败分支不直接 release（改由 deferredReleases 收尾释放）', () => {
    const manager = readFileSync(managerPath, 'utf8');
    const cellBodyStart = manager.indexOf('private async recognizeCell');
    assert.ok(cellBodyStart > 0, '找不到 recognizeCell 的定义');
    const cell = manager.slice(cellBodyStart, manager.indexOf('private async decodePixel'));
    assert.match(cell, /this\.deferredReleases\.push\(pixel\)/, '超时路径必须把 PixelMap 交给延迟释放');
    // 超时分支内不得出现 immediate release 调用
    const timeoutBranch = cell.slice(cell.indexOf('timedOut'), cell.indexOf('finally'));
    assert.equal(/this\.releasePixelMap\(/.test(timeoutBranch), false, '超时分支不得直接释放（use-after-release）');
    assert.match(manager, /private drainDeferred\(\): void/, '必须有整批收尾释放');
    assert.match(manager, /this\.drainDeferred\(\)/, 'run() 收尾必须调用 drainDeferred()');
  });
});

// ---------------------------------------------------------------------------
// 2026-11-18 用户报的 P0（本轮修复的静态回归）：
//   缺陷 3：竖屏顶部工具条被塞进横向 Scroll —— 工具项被滚出屏幕，用户以为「按钮没了」。
//           定版：删掉 Scroll，9 项一屏排完；极窄屏（<640vp 或实算放不下）**折成两行**。
//   缺陷 4：撤销 / 重做点不动 —— ①手势被 Scrollable 抢走 ②enabled=false 且状态不刷新。
//           定版：历史按钮 = `Row` + `.onClick`（不是裸 `Text`），禁用时仍可点并 toast。
//   缺陷 2：penOnly 开关搬到笔迹面板「更多」二级菜单（设置页那条由别人删）。
// ---------------------------------------------------------------------------


describe('撤销与重做', () =>
{
  test('禁用态是响应式判断 + 点了有反馈：applyUndo/applyRedo 真被调用，没有可撤销时 toast', () => {
    const tap = builderBody('onHistoryTap');
    assert.ok(/this\.pagerState\.applyUndo\(\)/.test(tap), '撤销必须调用现有的 applyUndo()');
    assert.ok(/this\.pagerState\.applyRedo\(\)/.test(tap), '重做必须调用现有的 applyRedo()');
    assert.ok(/this\.touchUi\(\)/.test(tap), '撤销/重做之后必须 touchUi()（可用性会变）');
    assert.ok(/没有可撤销的笔画/.test(tap), '没有可撤销笔画时必须 toast 说明');
    assert.ok(/没有可重做的笔画/.test(tap), '没有可重做笔画时必须 toast 说明');
    assert.ok(/promptAction\.showToast/.test(tap), '必须用 toast 给反馈');
    // 可用性必须**渲染时现读** pagerState（不是构造时的一次性快照）：
    // 字色走 historyAvailable()，点击分派也在点下的那一刻现读
    const available = builderBody('historyAvailable');
    assert.ok(/this\.pagerState\.undoSteps > 0/.test(available), 'historyAvailable 必须读 pagerState.undoSteps');
    assert.ok(/this\.pagerState\.redoAvailable/.test(available), 'historyAvailable 必须读 pagerState.redoAvailable');
    const dispatch = builderBody('onCellTap');
    assert.ok(/this\.pagerState\.undoSteps > 0/.test(dispatch), '点击分派必须在点下时读 pagerState.undoSteps');
    assert.ok(/this\.pagerState\.redoAvailable/.test(dispatch), '点击分派必须在点下时读 pagerState.redoAvailable');
    // 布局壳不再自己快照可用性（唯一真相源在 pagerState / 单元格语义层）
    assert.equal(/undoSteps/.test(builderBody('topBar')), false, '顶部条只调单元格，不自己快照可用性');
    assert.equal(/redoAvailable/.test(builderBody('railBar')), false, 'rail 只调单元格，不自己快照可用性');
  });

  test('撤销栈变化会重建工具条：onStatsChange → onHistoryStats → touchUi（不靠 @Observed 碰运气）', () => {
    const build = builderBody('build');
    assert.ok(/onStatsChange: \(undoSteps: number, redoAvailable: boolean\) =>\s*\{/.test(build), 'build 必须接 onStatsChange');
    assert.ok(/this\.onHistoryStats\(undoSteps, redoAvailable\)/.test(build), 'onStatsChange 必须转给 onHistoryStats');
    const stats = builderBody('onHistoryStats');
    assert.ok(/this\.lastHistoryKey/.test(stats), '只在可用性变化时才重建（避免每笔都重绘）');
    assert.ok(/this\.touchUi\(\)/.test(stats), '可用性变化必须 touchUi() 触发工具条重建');
    // 抬笔（dirty）也要重建：画完第一笔撤销按钮必须立刻可用
    assert.doesNotMatch(source.slice(source.indexOf('dirtyImpl'), source.indexOf('canvasReadyImpl')), /this\.touchUi\(\);/, '连续落笔只在撤销可用性变化时刷新工具条');
  });
});

describe('仅手写笔输入', () =>
{
  test('切换即落盘、并立刻传给画布（不需要退出重进）', () => {
    const save = builderBody('savePenOnlyInput');
    assert.ok(/settingsStore\.save\(\{ penOnlyInput: next \}/.test(save), '必须 settingsStore.save({ penOnlyInput }) 落盘');
    assert.ok(/this\.pagerState\.setPenOnlyInput\(next\)/.test(save), '必须先写画布状态（立刻生效）');
    assert.ok(
      save.indexOf('this.pagerState.setPenOnlyInput(next)') < save.indexOf('await settingsStore.save('),
      '顺序：先作用于画布，再落盘（落盘失败不该让开关变成假开关）'
    );
    assert.ok(/this\.penOnlyInput = !next;/.test(save), '落盘失败必须回退界面状态');
    // 进页面读设置并铺给画布
    const load = builderBody('loadPenOnlyInput');
    assert.ok(/settingsStore\.load\(/.test(load), '进页面必须从 settingsStore 读 penOnlyInput');
    assert.ok(/settings\.penOnlyInput === true/.test(load), '读出来的值必须按 === true 归一');
    assert.ok(/this\.pagerState\.setPenOnlyInput\(this\.penOnlyInput\)/.test(load), '读到的值必须传给画布');
    assert.ok(/this\.loadPenOnlyInput\(\)/.test(builderBody('aboutToAppear')), 'aboutToAppear 必须发起读取');
  });
});


/** 运行原页面动作和尺寸方法，用内存页替代设备输入与系统存储。 */
function writingBoard(overrides = {})
{
  const events = [];
  const names = [...code.matchAll(/^const ((?:CELL|PANEL|CONFIRM)_\w+): \w+ = ('\w+'|\d+);/gm)];
  const values = Object.fromEntries(names.map(([, name, value]) =>
    [name, value.startsWith("'") ? value.slice(1, -1) : Number(value)]));
  const context = {
    ...values, PEN_COLORS, brushSpec, paintFor, ERASER_LABELS: ['小', '中', '大'], ERASER_BASES,
    COLOR_LABELS: ['黑', '红', '蓝', '绿', '橙'],
    HW_TOOL_SELECT: 'select', HW_TOOL_BRUSH: 'pen', HW_TOOL_ERASER: 'erase',
    SPACING, INK_PANEL_MIN_WIDTH: 260, MENU_MIN_WIDTH: 140,
    removePageObjects: (objects, id) => objects.filter(item => item !== id),
    console: { info() {} }, promptAction: { showToast: item => events.push(item.message) },
    DEFAULT_ERASER_INDEX, TIP_STORE: "handwriting", ERASER_KEY: "handwriting.eraserIndex",
    getContext: () => ({}), ...overrides
  };
  const view = fixture(code, [
    'loadEraser', 'pickEraser', 'eraserDiameter', 'toolName', 'inkSummary', 'currentBrushLabel', 'currentColorLabel', 'pickBrush', 'pickWidth', 'pickColor',
    'onCellTap', 'toolsReady', 'onHistoryTap', 'historyAvailable', 'cellSelected', 'cellLabel',
    'togglePanel', 'closeOverlays', 'toggleTool', 'onBackPress', 'pageTotal', 'pageIndex',
    'canPrevPage', 'canNextPage', 'goPrevPage', 'goNextPage', 'insertPage', 'startDeletePage',
    'confirmDelete', 'currentPageId', 'objectTop', 'objectLeft', 'objectWidth', 'objectHeight',
    'railTotalWidth', 'topBarTotalHeight', 'panelTop', 'panelLeft', 'panelHeight', 'panelWidth'
  ], context);
  const pagerState = {
    current: 0, eraserIndex: DEFAULT_ERASER_INDEX, pageIds: ['p1'], tool: 'pen', undoSteps: 0, redoAvailable: false,
    get pages()
    {

      return this.pageIds.length;
    },
    setTool: next => pagerState.tool = next,
    setPenColor: color => pagerState.penColor = color,
    setPenWidth: width => pagerState.penWidth = width,
    setBrush: brush => pagerState.brush = brush,
    applyUndo: () => events.push('undo'), applyRedo: () => events.push('redo'),
    prev: () => --pagerState.current >= 0, next: () => ++pagerState.current < pagerState.pages,
    insertPageAfterCurrent()
    {
      this.pageIds.splice(++this.current, 0, 'p2');

      return true;
    },
    removePage(index)
    {
      this.pageIds.splice(index, 1);
      this.current = 0;

      return true;
    }
  };

  Object.assign(view, {
    pagerState, confirmStage: 0, panel: '', previewText: '', objectsByPage: ['p1', 'p2'],
    logPageState() {}, touchUi() {}, onPageSwitched() {}, scheduleDraftSave: () => events.push('draft'),
    exitWritingBoard: () => events.push('exit'), cancelOperation: () => events.push('cancel'),
    dismissPreview: () => events.push('resume'), markTipShown: () => events.push('tip'),
    finish: recognize => events.push(recognize ? 'ocr' : 'save')
  });

  return { view, events, pagerState };
}

test('橡皮与框选一触回笔，连续调笔不干扰撤销重做', () =>
{
  const { view, events, pagerState } = writingBoard();

  assert.equal(view.cellSelected('ink'), true);
  view.onCellTap('eraser');
  assert.equal(view.cellSelected('eraser'), true);
  view.onCellTap('ink');
  assert.equal(pagerState.tool, 'pen');
  assert.equal(view.panel, '');
  view.onCellTap('ink');
  assert.equal(view.panel, 'ink');
  view.onBackPress();
  assert.equal(view.panel, '');
  view.onCellTap('insert');
  assert.equal(view.panel, 'insert');
  view.onCellTap('select');
  assert.equal(view.cellSelected('insert'), true);
  assert.equal(view.cellLabel('insert'), '框选');
  view.onCellTap('ink');
  assert.equal(pagerState.tool, 'pen');
  view.onCellTap('undo');
  view.onCellTap('redo');
  pagerState.undoSteps = 1;
  pagerState.redoAvailable = true;
  view.onCellTap('undo');
  view.onCellTap('redo');
  assert.deepEqual(events, ['没有可撤销的笔画', '没有可重做的笔画', 'undo', 'redo']);
});

test('翻页、加页、删除和取消保留页号及插图，唯一页不可删', () =>
{
  const { view, pagerState, events } = writingBoard();

  assert.equal(view.canPrevPage(), false);
  assert.equal(view.canNextPage(), false);
  view.startDeletePage();
  assert.equal(view.confirmStage, 0);
  view.insertPage();
  assert.equal(view.pageIndex(), 1);
  assert.equal(view.canPrevPage(), true);
  view.goPrevPage();
  assert.equal(view.canNextPage(), true);
  view.goNextPage();
  view.startDeletePage();
  view.confirmDelete();
  assert.equal(view.confirmStage, 2);
  assert.equal(view.pageTotal(), 2);
  view.onBackPress();
  assert.equal(view.confirmStage, 0);
  assert.deepEqual(pagerState.pageIds, ['p1', 'p2']);
  view.startDeletePage();
  view.confirmDelete();
  view.confirmDelete();
  assert.deepEqual(pagerState.pageIds, ['p1']);
  assert.deepEqual(view.objectsByPage, ['p1']);
  assert.equal(view.pageIndex(), 0);
  assert.deepEqual(events, Array(4).fill('draft'));
});

test('正在处理时只取消，识别预览返回继续写，弹层先收起，保存与退出各触发一次', () =>
{
  const { view, events } = writingBoard();

  for (const property of ['busy', 'previewText', 'tipVisible', 'restoring'])
  {
    view[property] = property === 'previewText' ? '待确认' : true;
    view.onCellTap('finish');
    view.onCellTap('exit');
    view.onCellTap('insert');
    assert.equal(view.panel, '');
    if (property !== 'restoring')
    {
      view.onBackPress();
    }
    view[property] = property === 'previewText' ? '' : false;
  }
  view.onCellTap('finish');
  view.onCellTap('exit');
  assert.deepEqual(events, ['cancel', 'resume', 'tip', 'save', 'exit']);
  assert.match(builderBody('operationPanel'), /Scroll\(\)[\s\S]*?this\.pageH - 24/);
  assert.match(builderBody('build'), /this\.toolsReady\(\).*HitTestMode.None/);
});

test('旋转后插入对象与纯纸面保持重合，菜单始终可达，工具不出现在截图目标中', () =>
{
  const { view } = writingBoard();
  const pager = readFileSync(pagePath.replace(/pages[\\/]Handwriting\.ets$/, 'handwriting/HandwritingPager.ets'), 'utf8');

  for (const [width, height] of [[256, 320], [320, 720], [540, 260], [760, 448], [1024, 673], [673, 1024]])
  {
    const layout = writingLayout(width, height, isLandscapeSize(width, height));

    Object.assign(view, { pageW: width, pageH: height, layout });
    assert.equal(view.objectLeft(), layout.railWidth + layout.paperInset);
    assert.equal(view.objectTop(), layout.topHeight + layout.paperInset);
    assert.equal(view.objectLeft() + view.objectWidth() + layout.paperInset, width);
    assert.equal(view.objectTop() + view.objectHeight() + layout.paperInset, height);
    for (const panel of ['ink', 'insert'])
    {
      view.panel = panel;
      assert.ok(view.panelLeft() >= layout.railWidth);
      assert.ok(view.panelLeft() + view.panelWidth() <= width);
      assert.ok(view.panelTop() + view.panelHeight() <= height);
    }
  }
  assert.match(pager, /Canvas\([\s\S]+?\.id\(.+HANDWRITING_PAGE_ID_PREFIX/);
  assert.doesNotMatch(pager, /this\.topBar\(|this\.railBar\(|paperInset/);
  assert.doesNotMatch(builderBody('build'), /\.id\(.+HANDWRITING_PAGE_ID_PREFIX/);
});

test('图标有标签和读屏名，配色随系统变化，菜单与分页入口唯一', () =>
{
  const top = builderBody('topBar');
  const rail = builderBody('railBar');
  const controls = builderBody('buttonCell');
  const menu = builderBody('overlayPanel');

  assert.match(top, /CELL_EXIT[\s\S]+pageStepper[\s\S]+finishButton/);
  assert.equal(code.split('this.finishButton()').length, 2);
  assert.match(builderBody('finishButton'), /brand_solid[\s\S]+Color.White/);
  assert.match(controls, /toolLabel\(id\)[\s\S]+rowBackground\(this\.cellSelected\(id\)\)[\s\S]+accessibilityText[\s\S]+focusable/);
  assert.match(controls, /this\.onCellTap\(id\)/);
  assert.doesNotMatch(controls, /opacity\(|\.enabled\(/);
  assert.match(rail, /app.color.surface[\s\S]+vertical\(true\)[\s\S]+app.color.divider/);
  assert.match(top, /app.color.divider[\s\S]+app.color.surface_raised/);
  assert.match(builderBody('pageArrow'), /accessibilityText\(previous \? '上一页' : '下一页'\)/);
  assert.match(builderBody('addPageButton'), /在当前页后加页[\s\S]+this\.insertPage\(\)/);
  assert.match(menu, /PANEL_INSERT[\s\S]+仅手写笔输入[\s\S]+this\.savePenOnlyInput\(isOn\)/);
  assert.match(menu, /CELL_SELECT[\s\S]+识别文字[\s\S]+this\.insertImage\(\)[\s\S]+this\.insertTable\(\)/);
  assert.match(menu, /this\.startDeletePage\(\)[\s\S]+this\.panelHeight\(\)[\s\S]+ScrollDirection.Vertical/);
  assert.equal(code.split('this.startDeletePage()').length, 2);
  assert.doesNotMatch(code, /TextOverflow\.Ellipsis|ScrollDirection\.Horizontal/);
});

for (const theme of ['base', 'dark'])
{
  test(theme + ' 工具、页码、选中态、保存按钮均有足够文字对比度', () =>
  {
    const path = join(here, '../../entry/src/main/resources', theme, 'element/color.json');
    const tokens = JSON.parse(readFileSync(path, 'utf8')).color;
    const colors = Object.fromEntries(tokens.map(item => [item.name, item.value]));
    const pairs = [
      ['text_primary', 'surface'], ['text_primary', 'control_fill_alt'],
      ['text_secondary', 'field_fill'], ['text_secondary', 'surface_raised'],
      ['brand', 'section_fill'], ['brand', 'selection_fill'], ['text_inverse', 'brand_solid'],
      ['text_primary', 'field_fill'], ['danger', 'surface_raised']
    ];

    for (const [foreground, background] of pairs)
    {
      const ratio = contrastRatio(colors[foreground], colors[background]);

      assert.ok(ratio >= 4.5, foreground + ' / ' + background + ' = ' + ratio);
    }
  });
}

test('工具栏和侧栏共用笔色预览，五种颜色随实际选色动作更新，笔迹标签保持短且完整', () =>
{
  const { view, pagerState } = writingBoard();
  const icon = builderBody('toolIcon');
  const binding = icon.match(/\.backgroundColor\((this\.pagerState\.penColor)\)/);
  const controls = builderBody('buttonCell');

  assert.match(icon, /if \(id === CELL_INK\)[\s\S]+\.width\(10\)[\s\S]+\.height\(10\)/);
  assert.ok(binding);
  assert.equal(controls.split('this.toolIcon(id)').length - 1, 2);
  assert.match(builderBody('toolLabel'), /Text\(this\.cellLabel\(id\)\)[\s\S]*\.maxLines\(1\)/);
  view.onCellTap('ink');
  for (const color of PEN_COLORS)
  {
    view.pickColor(color);
    assert.equal(pagerState.penColor, color);
    assert.equal(view.cellLabel('ink'), '笔迹');
    assert.equal(view.panel, 'ink');
  }
});

test('读屏摘要跟随笔形、粗细、笔色与仅笔输入开关，不丢失当前工具状态', () =>
{
  const { view } = writingBoard();
  const labels = ['黑', '红', '蓝', '绿', '橙'];

  assert.match(code, /COLOR_LABELS: string\[\] = \['黑', '红', '蓝', '绿', '橙'\]/);
  assert.match(builderBody('buttonCell'), /accessibilityText\(this\.toolName\(id\)\)/);
  view.onCellTap('ink');
  for (const [index, brush] of BRUSHES.entries())
  {
    view.pickBrush(brush.kind);
    view.pickWidth(PEN_WIDTHS[index]);
    view.pickColor(PEN_COLORS[index]);
    assert.equal(view.inkSummary(), [brush.label, PEN_WIDTHS[index], labels[index]].join(' · '));
    assert.ok(view.toolName('ink').includes(view.inkSummary() + '，已选中'));
  }
  view.penOnlyInput = true;
  assert.match(view.toolName('ink'), /仅手写笔输入/);
  view.closeOverlays();
  view.onCellTap('eraser');
  assert.doesNotMatch(view.toolName('ink'), /已选中/);
  assert.match(view.toolName('eraser'), /已选中/);
});

test('橡皮初次启用提示再点选大小，选中即收起并记住，单击笔迹切回画笔', async () =>
{
  const store = new Map();
  const prefs = {
    getSync: (key, fallback) => store.get(key) ?? fallback,
    putSync: (key, value) => store.set(key, value), flush: async () => {}
  };
  const preferences = { getPreferencesSync: () => prefs };
  const { view, pagerState, events } = writingBoard({ preferences });
  const next = writingBoard({ preferences });
  const panel = builderBody('eraserPanel');

  assert.match(panel, /\.onClick\([\s\S]+this\.pickEraser\(index\)/);
  assert.match(panel, /\.accessibilityText\('橡皮' \+ label[\s\S]+已选中/);
  view.eraserHintShown = false;
  view.loadEraser();
  pagerState.penColor = '#000000';
  assert.equal(pagerState.eraserIndex, 1);
  view.onCellTap('eraser');
  assert.deepEqual(events, ['再点橡皮可调大小']);
  assert.equal(view.panel, '');
  for (const [index, diameter] of [8, 14, 28].entries())
  {
    view.onCellTap('eraser');
    assert.equal(view.panel, 'eraser');
    assert.equal(view.eraserDiameter(index), diameter);
    await view.pickEraser(index);
    assert.equal(view.panel, '');
    assert.equal(pagerState.eraserIndex, index);
    assert.equal(view.cellSelected('eraser'), true);
    assert.ok(view.toolName('eraser').includes(['小', '中', '大'][index]));
  }
  view.onCellTap('ink');
  assert.equal(view.cellSelected('ink'), true);
  next.view.loadEraser();
  assert.equal(next.pagerState.eraserIndex, 2);
  next.view.onCellTap('eraser');
  next.view.onCellTap('eraser');
  next.view.busy = true;
  await next.view.pickEraser(0);
  assert.equal(next.pagerState.eraserIndex, 2);
  next.view.busy = false;
  prefs.flush = async () => Promise.reject(new Error('synthetic error'));
  await next.view.pickEraser(0);
  assert.equal(next.pagerState.eraserIndex, 0);
  assert.match(next.events.at(-1), /仅本次生效/);
  store.set('handwriting.eraserIndex', 17);
  {
    const fallback = writingBoard({ preferences });

    fallback.view.loadEraser();
    assert.equal(fallback.pagerState.eraserIndex, 1);
  }
});
