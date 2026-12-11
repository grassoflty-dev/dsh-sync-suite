// 批次 b46 · 新建会话文案守卫（CCP-01 … CCP-07）。只用 node: 内建模块 + 仓库内的源码读取 helper，无新依赖。
//
// 本批做了什么（b46）：「在平板新建一个云端会话」这件事**没有同意环节**——写下声明就已经完成了本机这一侧
// 的全部动作，剩下的只是内容随后台同步到达。旧文案把它叙述成「已写进共享仓库 → 电脑下次同步会建好」/
// 「由电脑在同步后执行创建」，读起来像一次等待电脑点头的审批。b46 把一句现状句 + 三处空态句换成
// 「已在本机创建；内容会随后台同步到达」（b48 把 b46 的「已创建」收紧成平板能证明的事实），并明确电脑只是**额外**来源（「电脑上以 Chat 模式新建的会话也会
// 同步过来」），不是闸门。
//
// 本文件钉住的批准句（逐字，全角标点，不许在测试里改写——要改先改 Designer 的批准）：
//   NEW_DECLARED_DETAIL   = 已在本机创建；内容会随后台同步到达（b48 起；b46 的「已创建」是平板证明不了的那半句）
//   NEW_CLOUD_EMPTY       = 先在设置里配置仓库；云端会话可以在本页新建，内容会随后台同步到达；电脑上以 Chat 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。
//   NEW_DOTS_PANE_EMPTY   = 先在设置里配置仓库；dots 会话可以在新建弹层里选「dots 对话」创建，内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。
//   NEW_CHATS_DOTS_EMPTY  = dots 会话也可以在本页新建（在新建弹层里选「dots 对话」），内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。
//   KEPT_DECLARED_TITLE   = 这个会话的内容还没同步过来（诚实的「内容还没到本机」状态，b46 不动它）
//
// 审计出的旧句（**只针对「新建」这条路径**，由 Designer 逐文件审计得出，不是拿正则扫全 App 扫出来的）：
//   已写进共享仓库；电脑下次同步会建好这个会话
//   已写进共享仓库
//   电脑下次同步会建好
//   电脑下次同步
//   由电脑在同步后执行创建
//   「dots 对话」声明
//   已请求
//   待建会话
//
// 审批 / 同意 / 排队词汇（同样来自这次审计，不是全仓词表）：
//   等电脑 · 等待电脑 · 电脑同意 · 电脑处理 · 电脑若 · 待电脑 · 请求已提交 · 审批 · 同意 · 批准 ·
//   待创建 · 排队 · 队列 · 待处理 · 工单
// **不**禁光秃秃的「电脑」：「电脑上以 Chat 模式新建的会话也会同步过来」是在说电脑是**额外**来源，
// 禁掉它就会把一句真话判成违规。
//
// 扫描范围（八份；CCP-01 逐份要求可读、数量必须恰好 8，防 vacuous pass）：
//   1. entry/src/main/ets/model/chatDeclaration.ts        —— DECLARED_DETAIL 的唯一来源
//   2. entry/src/main/ets/pages/Chats.ets                 —— 页面空态 + 成功 toast
//   3. entry/src/main/ets/pages/panes/CloudChatPane.ets   —— 云端分段空态 + 成功 toast
//   4. entry/src/main/ets/pages/panes/DotsPane.ets        —— dots 分段空态
//   5. entry/src/main/ets/pages/ChatDetail.ets            —— 诚实的「内容还没同步过来」详情锚点
//   6. entry/src/main/ets/components/ChatCreateSheet.ets  —— 新建弹层（另一条 lane 正在改，这里**只读**）
//   7. entry/src/main/ets/services/chatDeclarationStore.ets —— 声明的唯一写者
//   8. entry/src/main/ets/model/chatList.ts               —— 声明行并入列表 / 现状句随行走
//
// 红/绿：写这份守卫时主干还是旧文案，所以 CCP-02 / CCP-03 / CCP-05 / CCP-07 现在是红的——红的正是
// 「旧文案还在」这件事本身。实现 lane 落地后应当七条全绿；为了让红变绿而放宽任何一条断言都是错的方向
// （那等于把「不要把审批叙事带回来」这条纪律删掉）。
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ETS_ROOT, readEts, stripComments } from './helpers/etsSource.mjs';

// ------------------------------------------------------------------ 批准句（逐字）

/** 何时何地都只有这一句现状句：本机已经创建，内容随后台同步到达。 */
const NEW_DECLARED_DETAIL = '已在本机创建；内容会随后台同步到达';

/** 云端空态（Chats.ets 与 CloudChatPane.ets 必须逐字节相同）。 */
const NEW_CLOUD_EMPTY =
  '先在设置里配置仓库；云端会话可以在本页新建，内容会随后台同步到达；电脑上以 Chat 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。';

/** dots 分段空态（b60 起本面板有了默认 dots 的新建入口；本句逐字保留——它说的「在新建弹层里选「dots 对话」创建」对该入口仍为真，不在本批改文案）。 */
const NEW_DOTS_PANE_EMPTY =
  '先在设置里配置仓库；dots 会话可以在新建弹层里选「dots 对话」创建，内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。';

/** Chats 页 dots 段空态（本页能新建，所以逐字点名弹层里的选项）。 */
const NEW_CHATS_DOTS_EMPTY =
  'dots 会话也可以在本页新建（在新建弹层里选「dots 对话」），内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。';

/** b40 的诚实句：内容**还没到本机**。它说的是事实，不是审批，b46 必须原样留着。 */
const KEPT_DECLARED_TITLE = '这个会话的内容还没同步过来';

// ------------------------------------------------------------------ 审计出的旧形状（逐条来自审计，非全盘搜索）

/** 新建路径上被审计出来的旧句 / 旧片段（顺序无关；命中即红）。 */
const OLD_CREATE_SHAPES = [
  '已写进共享仓库；电脑下次同步会建好这个会话',
  '已写进共享仓库',
  '电脑下次同步会建好',
  '电脑下次同步',
  '由电脑在同步后执行创建',
  '「dots 对话」声明',
  '已请求',
  '待建会话'
];

/** 审批 / 同意 / 排队词汇：新建这件事不需要谁点头，所以这些词一个都不许回来。 */
const APPROVAL_SHAPES = [
  '等电脑',
  '等待电脑',
  '电脑同意',
  '电脑处理',
  '电脑若',
  '待电脑',
  '请求已提交',
  '审批',
  '同意',
  '批准',
  '待创建',
  '排队',
  '队列',
  '待处理',
  '工单'
];

// ------------------------------------------------------------------ 扫描范围（相对 entry/src）

const MODEL_DECLARATION = 'main/ets/model/chatDeclaration.ts';
const PAGE_CHATS = 'main/ets/pages/Chats.ets';
const PANE_CLOUD = 'main/ets/pages/panes/CloudChatPane.ets';
const PANE_DOTS = 'main/ets/pages/panes/DotsPane.ets';
const PAGE_DETAIL = 'main/ets/pages/ChatDetail.ets';
const SHEET_CREATE = 'main/ets/components/ChatCreateSheet.ets';
const STORE_DECLARATION = 'main/ets/services/chatDeclarationStore.ets';
const MODEL_LIST = 'main/ets/model/chatList.ts';

/** 八份在范围内的文件（顺序固定：报错信息可对照）。 */
const SCOPED_FILES = [
  MODEL_DECLARATION,
  PAGE_CHATS,
  PANE_CLOUD,
  PANE_DOTS,
  PAGE_DETAIL,
  SHEET_CREATE,
  STORE_DECLARATION,
  MODEL_LIST
];

/**
 * 一次读齐八份文件。
 *
 * 读失败只记在 `error` 里、**不在 import 期抛**：否则整份测试文件加载失败，CCP-01 就没机会说清
 * 是哪一份读不到（缺文件必须是「一条红的断言 + 文件名」，不是一句模块加载栈）。
 */
function loadScoped() {
  const loaded = [];
  for (const rel of SCOPED_FILES) {
    try {
      loaded.push({ rel: rel, source: readEts(rel), error: '' });
    } catch (error) {
      loaded.push({ rel: rel, source: '', error: `${error.message}` });
    }
  }
  return loaded;
}

const SCOPED = loadScoped();

/** 取一份已读源码；取不到返回空串（后续断言必然红，绝不 vacuous pass）。 */
function sourceOf(rel) {
  const found = SCOPED.find((item) => item.rel === rel);
  return found === undefined ? '' : found.source;
}

/**
 * 逐字取 `const NAME: string = '…';`（与 `tools/test/cloudCopyParity.test.mjs` 同一模式）：
 * `=\s*'` 里那个 `\s*` 同时吃下两个 `EMPTY_*` 常量用的 `=\n  '…'` 跨行写法。
 */
function stringConst(source, name) {
  const matched = new RegExp(`const\\s+${name}\\s*:\\s*string\\s*=\\s*'([^'\\n]*)'\\s*;`).exec(source);
  assert.ok(matched, `找不到字符串常量 ${name} 的逐字定义`);
  return matched[1];
}

/** 子串出现次数（逐字节比较，不做任何归一化）。 */
function countOf(text, needle) {
  return text.split(needle).length - 1;
}

/**
 * 取某个 `@Builder` 的花括号区间（本地配对，避免为一个区间判定再引一个 helper）。
 *
 * 找不到定义返回空串——调用方的断言会因此红，不会因为「没找到」而自动通过。
 */
function builderRegion(code, name) {
  const matched = new RegExp(`@Builder\\s*\\n\\s*${name}\\s*\\([^)]*\\)\\s*\\{`).exec(code);
  if (matched === null) {
    return '';
  }
  const openIndex = matched.index + matched[0].length - 1;
  let depth = 0;
  for (let index = openIndex; index < code.length; index++) {
    if (code[index] === '{') {
      depth += 1;
    } else if (code[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        return code.slice(openIndex, index + 1);
      }
    }
  }
  return code.slice(openIndex);
}

describe('新建会话文案（已在本机创建；内容会随后台同步到达）', () => {
  test('CCP-01 八份在范围内的文件都可读，扫描集合恰好 8 份', () => {
    assert.equal(SCOPED_FILES.length, 8, '扫描集合就是审计过的这八份，多一份少一份都要先改审计');
    const unreadable = [];
    for (const item of SCOPED) {
      if (item.error !== '') {
        unreadable.push(`${item.rel} [读不到：${item.error}]（entry/src 根：${ETS_ROOT}）`);
      } else if (typeof item.source !== 'string' || item.source.length === 0) {
        unreadable.push(`${item.rel} [空文件]`);
      }
    }
    assert.deepEqual(unreadable, [], `八份文件必须都可读，否则后面的「绝迹」断言是空转：\n${unreadable.join('\n')}`);
    assert.equal(SCOPED.length, 8, `扫描集合长度必须恰好是 8（实测 ${SCOPED.length}），不许 vacuous pass`);
    // 八份各自都真的读到了内容（长度只是下限，不是精确断言：源文件会继续长大）。
    for (const item of SCOPED) {
      assert.ok(item.source.length > 100, `${item.rel} 的内容短得不像一份源码（${item.source.length} 字符），先确认读的是对的文件`);
    }
  });

  test('CCP-02 旧句与审批 / 排队词汇在这八份文件的代码里绝迹', () => {
    const violations = [];
    for (const item of SCOPED) {
      if (item.error !== '') {
        violations.push(`${item.rel} [读不到] ${item.error}`);
        continue;
      }
      // 剥注释后扫描：注释里的历史记录不算用户可见文案（CCP-07 另行钉住五份文案所有者的原文）。
      const code = stripComments(item.source);
      for (const shape of OLD_CREATE_SHAPES) {
        if (code.includes(shape)) {
          violations.push(`${item.rel} [旧句] ${shape}`);
        }
      }
      for (const shape of APPROVAL_SHAPES) {
        if (code.includes(shape)) {
          violations.push(`${item.rel} [审批词] ${shape}`);
        }
      }
    }
    assert.deepEqual(violations, [],
      `新建路径不得残留旧句 / 审批词汇（共 ${violations.length} 处，file + shape）：\n${violations.join('\n')}`);
  });

  test('CCP-03 模型里的现状句逐字等于 b48 批准句，且不提电脑、不含审批词', () => {
    const model = sourceOf(MODEL_DECLARATION);
    const detail = stringConst(model, 'DECLARED_DETAIL');
    assert.equal(detail, NEW_DECLARED_DETAIL, `DECLARED_DETAIL 必须逐字等于 b48 批准句，实测「${detail}」`);
    assert.equal(detail.includes('电脑'), false,
      `现状句不得把创建说成经过电脑（电脑只是额外来源），实测「${detail}」`);
    for (const shape of APPROVAL_SHAPES) {
      assert.equal(detail.includes(shape), false, `现状句不得含审批词「${shape}」，实测「${detail}」`);
    }
  });

  // b60 retarget（CCP-04，old→new，收紧）：「两处」→「三处」——DotsPane 自 b60 起是第三个
  // 新建面（弹层默认 dots），其成功 toast 同样必须逐字读模型那一句且恰好一次。
  test('CCP-04 三处成功 toast 各自恰好一次，且逐字用模型那一句', () => {
    // 逐字节写死形状：多一个空格、换成双引号、自己拼同义句都不算。
    const toast = 'promptAction.showToast({ message: DECLARED_DETAIL })';
    const cases = [
      ['pages/Chats.ets', PAGE_CHATS],
      ['pages/panes/CloudChatPane.ets', PANE_CLOUD],
      ['pages/panes/DotsPane.ets', PANE_DOTS]
    ];
    for (const [label, rel] of cases) {
      const code = stripComments(sourceOf(rel));
      const found = countOf(code, toast);
      assert.equal(found, 1, `${label} 必须恰好一处 ${toast}（实测 ${found} 处）：成功后只有一句话，两处就会各说各的`);
    }
  });

  test('CCP-05 三处空态文案逐字对齐 b48 批准句，电脑只是额外来源', () => {
    const chats = sourceOf(PAGE_CHATS);
    const cloudPane = sourceOf(PANE_CLOUD);
    const dotsPane = sourceOf(PANE_DOTS);

    const paneCloudEmpty = stringConst(cloudPane, 'EMPTY_CLOUD_DETAIL');
    const chatsCloudEmpty = stringConst(chats, 'EMPTY_CLOUD_DETAIL');
    const paneDotsEmpty = stringConst(dotsPane, 'EMPTY_DOTS_DETAIL');
    const chatsDotsEmpty = stringConst(chats, 'EMPTY_DOTS_DETAIL');

    // 云端句：两页逐字节相同，并逐字等于批准句（全角标点 / 空格 / 句号都不许漂移）。
    assert.equal(paneCloudEmpty, NEW_CLOUD_EMPTY, `CloudChatPane.EMPTY_CLOUD_DETAIL 必须逐字等于批准句，实测「${paneCloudEmpty}」`);
    assert.equal(chatsCloudEmpty, NEW_CLOUD_EMPTY, `Chats.EMPTY_CLOUD_DETAIL 必须逐字等于批准句，实测「${chatsCloudEmpty}」`);
    assert.equal(paneCloudEmpty, chatsCloudEmpty, '云端空态两处必须逐字节相同（含全角标点与空格）');
    // dots 两句各自逐字等于批准句（b60 不改本句：面板句说弹层路径、Chats 句说本页路径，两句仍各自逐字钉住）。
    assert.equal(paneDotsEmpty, NEW_DOTS_PANE_EMPTY, `DotsPane.EMPTY_DOTS_DETAIL 必须逐字等于批准句，实测「${paneDotsEmpty}」`);
    assert.equal(chatsDotsEmpty, NEW_CHATS_DOTS_EMPTY, `Chats.EMPTY_DOTS_DETAIL 必须逐字等于批准句，实测「${chatsDotsEmpty}」`);

    const sentences = [
      ['CloudChatPane.EMPTY_CLOUD_DETAIL', paneCloudEmpty],
      ['Chats.EMPTY_CLOUD_DETAIL', chatsCloudEmpty],
      ['DotsPane.EMPTY_DOTS_DETAIL', paneDotsEmpty],
      ['Chats.EMPTY_DOTS_DETAIL', chatsDotsEmpty]
    ];
    for (const [label, detail] of sentences) {
      assert.equal(detail.includes('电脑下次同步'), false, `${label} 不得再写「电脑下次同步」，实测「${detail}」`);
      for (const shape of APPROVAL_SHAPES) {
        assert.equal(detail.includes(shape), false, `${label} 不得含审批词「${shape}」，实测「${detail}」`);
      }
    }

    // 电脑端只是**额外**来源：这两段必须各留一句「以 X 模式新建」的真话。
    assert.equal(paneCloudEmpty.includes('以 Chat 模式新建'), true, `云端空态必须保留电脑端作为额外来源的那句，实测「${paneCloudEmpty}」`);
    assert.equal(chatsCloudEmpty.includes('以 Chat 模式新建'), true, `Chats 云端空态必须保留电脑端作为额外来源的那句，实测「${chatsCloudEmpty}」`);
    assert.equal(paneDotsEmpty.includes('以 Dots 模式新建'), true, `dots 空态必须保留电脑端作为额外来源的那句，实测「${paneDotsEmpty}」`);
    assert.equal(chatsDotsEmpty.includes('以 Dots 模式新建'), true, `Chats dots 空态必须保留电脑端作为额外来源的那句，实测「${chatsDotsEmpty}」`);
  });

  test('CCP-06 诚实的「内容还没同步过来」详情锚点原样保留并仍被渲染', () => {
    const raw = sourceOf(PAGE_DETAIL);
    const code = stripComments(raw);

    // 标题必须逐字还是 b40 那句（b46 只改「新建」的叙述，不改「还没到」的诚实状态）。
    assert.equal(stringConst(code, 'DECLARED_TITLE'), KEPT_DECLARED_TITLE,
      `DECLARED_TITLE 必须逐字保持「${KEPT_DECLARED_TITLE}」`);
    assert.match(raw, /const DECLARED_TITLE: string = '这个会话的内容还没同步过来';/,
      'ChatDetail 必须保留逐字的 DECLARED_TITLE 声明（标题与正文是两件事，别合并）');

    // 正文逐字用模型那一句，详情页不另写一份。
    assert.ok(code.includes('detail: DECLARED_DETAIL'),
      'DeclaredPending 的正文必须逐字取模型的 DECLARED_DETAIL，页面不得自己拼句子');

    // `DeclaredPending` 这一支仍然同时渲染标题与正文（只留正文 = 丢掉「还没同步」这个事实）。
    const region = builderRegion(code, 'DeclaredPending');
    assert.ok(region.length > 0, 'ChatDetail 必须有 @Builder DeclaredPending（声明行、内容还没到本机的那一支）');
    assert.ok(region.includes('title: DECLARED_TITLE'), 'DeclaredPending 必须把 DECLARED_TITLE 渲染成标题');
    assert.ok(region.includes('detail: DECLARED_DETAIL'), 'DeclaredPending 必须把 DECLARED_DETAIL 渲染成正文');
    assert.ok(code.includes('this.DeclaredPending()'), 'build() 必须仍然渲染 DeclaredPending 这一支');
  });

  test('CCP-07 旧句在五份文案所有者的原文里也绝迹（注释同样不许复述）', () => {
    // 与 CCP-02 的分工：CCP-02 扫「剥注释后的代码」（管用户可见文案），CCP-07 扫原文（管注释叙事）。
    // 注释里要提这段历史，写「b39 旧句」即可，不要把旧句再抄一遍——抄一遍就又被下一次搜索当成现行文案。
    const ownerFiles = [MODEL_DECLARATION, PAGE_CHATS, PANE_CLOUD, PANE_DOTS, PAGE_DETAIL];
    const rawShapes = ['已写进共享仓库', '电脑下次同步会建好'];
    const violations = [];
    for (const rel of ownerFiles) {
      const raw = sourceOf(rel);
      for (const shape of rawShapes) {
        if (raw.includes(shape)) {
          violations.push(`${rel} [原文·含注释] ${shape}`);
        }
      }
    }
    assert.deepEqual(violations, [],
      `五份文案所有者的原文里不得再复述旧句（共 ${violations.length} 处）：\n${violations.join('\n')}`);
  });
});
