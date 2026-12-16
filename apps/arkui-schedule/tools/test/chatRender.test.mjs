// b64m/b67：Markdown 纯解析器（Phase-1 + Phase-2a 原生管道表，`model/chatRender.ts`）的单测。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatRender.test.mjs
//
// 契约来源：
// - `.tmp/b62-demo-parity/REPORT.md` §5 Phase 1（子集范围）+ D1–D6（本 lane 逐条采纳/偏离见交付报告）；
// - 输入是 `model/chatList.ts` 的 `toMessages()` / `contentText()` **之后**的最终文本
//   （b59/b60 过滤在上游完成，本解析器不二次过滤、不改原文）；
// - 真实回复样本取自 `.tmp/chat-loop/`（b58 回复，含 **数据通道** 与列表）与
//   `.tmp/b62-device2/REPORT.md`（b62 回复片段，含行内代码）——只引短片段，助手回复属同步仓库内容。
//
// 钉死的子集决策（与 model 文件头注释逐字同口径）：
// - 强调只认 `**粗**` 与 `*斜*`；`_斜_`、`__粗__`、`***both***` **不**解析成强调（原样文本）；
// - 优先级 code > link > bold > italic；强调内部不再嵌套强调（只认 code/link，标志继承）；
// - 段内软换行保留为 '\n'（不折成空格：聊天文本按行读，用户气泡同走一条渲染路径）；
// - 链接只认 http/https（大小写不敏感），其余形态整段原样文本；url 只作数据，不打开；
// - ```katex / ```mermaid 等 fence 一律 codeBlock 只保 lang（惰性，页面不得假渲染）；
// - Phase-2a T1（b67）：GFM 管道表 → table 块（`:---`/`:---:`/`---:` 只判合法、对齐一律忽略）；
//   非法/超限整组原文回落（单个纯文本 span、不做行内解析、不丢字符）；表格识别只在段落起点
//   生效，围栏（表留在代码内）/标题/引用/列表的 Phase-1 块处理优先；表体同样只吞 Phase-1
//   段落类的非空管道行，表后紧跟的标题/引用/列表/围栏（即使含 `|`）结束表格并交回 Phase-1；
//   表头/正文/分隔行拆格的反斜杠转义按 GFM 奇偶口径：`|` 前连续反斜杠偶数（含 0）→ 结构管道，
//   奇数 → 转义、不拆格；拆完只还原 `\|`，其余反斜杠原样保留（不做通用反斜杠反转义）；
// - `####` 及以下标题、列表懒续行、嵌套列表、引用/列表容器内的表格：不解析（原样文本或摊平）。
//   表格契约来源：`.tmp/b66/RENDERER-PHASE2-MEMO.md` §0/§1.1/§3.1/§4.1/§4.4/§5.1。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（与 chatList.test.mjs 同一套解析钩子）。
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
    return undefined;
  }
});

const mod = await import('../.build/model/chatRender.js');
const {
  CHAT_RENDER_MAX_BLOCKS,
  CHAT_RENDER_MAX_INPUT_CHARS,
  CHAT_RENDER_MAX_LIST_ITEMS,
  CHAT_RENDER_MAX_SPANS_PER_BLOCK,
  CHAT_RENDER_MAX_TABLE_CELLS,
  CHAT_RENDER_MAX_TABLE_CELL_CHARS,
  CHAT_RENDER_MAX_TABLE_COLUMNS,
  CHAT_RENDER_MAX_TABLE_ROWS,
  parseAssistantText
} = mod;

/** 把 span 数组拼回纯文本（断言「样式可丢、字符不丢」时用）。 */
function spanText(spans) {
  return spans.map((span) => span.text).join('');
}

/** 纯文本表的期望值构造（空单元 → []，与模型口径一致）。 */
function plainTable(header, rows) {
  return {
    type: 'table',
    header: header.map((cell) => (cell === '' ? [] : [{ text: cell }])),
    rows: rows.map((row) => row.map((cell) => (cell === '' ? [] : [{ text: cell }])))
  };
}

/** fail-closed 回落形状：整组原文一个段落、单个纯文本 span。 */
function literalParagraph(text) {
  return { type: 'paragraph', spans: [{ text }] };
}

// ---------------------------------------------------------------- 导出面与上限常量

describe('导出面与上限常量', () => {
  test('导出表逐字钉住：解析函数 + 四个旧上限 + 四个表格上限，不许长出第二个入口', () => {
    assert.deepEqual(
      Object.keys(mod).sort(),
      [
        'CHAT_RENDER_MAX_BLOCKS',
        'CHAT_RENDER_MAX_INPUT_CHARS',
        'CHAT_RENDER_MAX_LIST_ITEMS',
        'CHAT_RENDER_MAX_SPANS_PER_BLOCK',
        'CHAT_RENDER_MAX_TABLE_CELLS',
        'CHAT_RENDER_MAX_TABLE_CELL_CHARS',
        'CHAT_RENDER_MAX_TABLE_COLUMNS',
        'CHAT_RENDER_MAX_TABLE_ROWS',
        'parseAssistantText'
      ],
      'chatRender 的公开面必须只有 parseAssistantText、四个旧上限与四个表格上限常量'
    );
  });

  test('表格上限常量：表头 8 列 / 正文 40 行 / 总格 400 / 每格 500 字', () => {
    assert.equal(CHAT_RENDER_MAX_TABLE_COLUMNS, 8);
    assert.equal(CHAT_RENDER_MAX_TABLE_ROWS, 40);
    assert.equal(CHAT_RENDER_MAX_TABLE_CELLS, 400);
    assert.equal(CHAT_RENDER_MAX_TABLE_CELL_CHARS, 500);
  });

  test('上限常量：输入 20000 / 块 200 / 每块 span 200 / 每表条目 100', () => {
    assert.equal(CHAT_RENDER_MAX_INPUT_CHARS, 20000);
    assert.equal(CHAT_RENDER_MAX_BLOCKS, 200);
    assert.equal(CHAT_RENDER_MAX_SPANS_PER_BLOCK, 200);
    assert.equal(CHAT_RENDER_MAX_LIST_ITEMS, 100);
  });
});

// ---------------------------------------------------------------- 真实回复样本（b58 / b62）

describe('真实回复样本：b58 数据通道回复与 b62 回复片段', () => {
  test('b58 首条列表项：**数据通道** 粗体 + 行内代码（含代码内的 ** 不解析）', () => {
    const text = '- **数据通道**：`git-bridge`，读取本地共享工作副本 `timeline/**`';
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'unorderedList',
        items: [[
          { text: '数据通道', bold: true },
          { text: '：' },
          { text: 'git-bridge', code: true },
          { text: '，读取本地共享工作副本 ' },
          { text: 'timeline/**', code: true }
        ]]
      }
    ]);
  });

  test('b58 整条回复：段落 + 无序列表（4 项）+ 段落，块序与条目数逐字', () => {
    const text = [
      '自检完成（只读，未写入任何内容，符合“ignore”）：',
      '',
      '- **数据通道**：`git-bridge`，读取本地共享工作副本 `timeline/**`；DSH 版本 `0.1.1-rc.2`，设备 `desktop-pvrp3qs`',
      '- **今天 2026-12-09**：1 条未完成 — 16:11「NBC800S-30」（调试程序变更，出厂程序为 101D）',
      '- **最近 7 天**：3 天有记录，共 12 条，未完成 9 / 已完成 3',
      '- **会话级状态**：`reachable=false`，表示工具上下文里没有 sessions 服务可证，不是 DSH 异常',
      '',
      '同步链路（读取侧）正常；未触发 add/push，所以写入侧本次未验证。'
    ].join('\n');
    const blocks = parseAssistantText(text);
    assert.equal(blocks.length, 3, '应为「段落 + 列表 + 段落」三块');
    assert.deepEqual(blocks[0], {
      type: 'paragraph',
      spans: [{ text: '自检完成（只读，未写入任何内容，符合“ignore”）：' }]
    });
    assert.equal(blocks[1].type, 'unorderedList');
    assert.equal(blocks[1].items.length, 4, 'b58 回复的列表恰好 4 项');
    assert.deepEqual(blocks[1].items[0][0], { text: '数据通道', bold: true });
    assert.deepEqual(blocks[1].items[1][0], { text: '今天 2026-12-09', bold: true });
    assert.deepEqual(blocks[1].items[2][0], { text: '最近 7 天', bold: true });
    assert.deepEqual(blocks[1].items[3][0], { text: '会话级状态', bold: true });
    assert.ok(
      blocks[1].items[3].some((span) => span.code === true && span.text === 'reachable=false'),
      '第四项的 `reachable=false` 必须是 code span'
    );
    assert.deepEqual(blocks[2], {
      type: 'paragraph',
      spans: [{ text: '同步链路（读取侧）正常；未触发 add/push，所以写入侧本次未验证。' }]
    });
  });

  test('b62 片段：行内代码 `b62-arrival-check` 前后纯文本逐字', () => {
    const text = '收到 `b62-arrival-check` — 我来对比上次快照（共 12 条 / 未完成 9 / 已完成 3）…';
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'paragraph',
        spans: [
          { text: '收到 ' },
          { text: 'b62-arrival-check', code: true },
          { text: ' — 我来对比上次快照（共 12 条 / 未完成 9 / 已完成 3）…' }
        ]
      }
    ]);
  });
});

// ---------------------------------------------------------------- 块级：标题 / 引用

describe('块级：标题与引用', () => {
  test('ATX 标题只认 1–3 级且须空格后有内容；#### 与 #无空格 与裸 # 一律段落', () => {
    assert.deepEqual(parseAssistantText('# 标题一'), [
      { type: 'heading', level: 1, spans: [{ text: '标题一' }] }
    ]);
    assert.deepEqual(parseAssistantText('## 二级 **粗**'), [
      { type: 'heading', level: 2, spans: [{ text: '二级 ' }, { text: '粗', bold: true }] }
    ]);
    assert.deepEqual(parseAssistantText('### 三级'), [
      { type: 'heading', level: 3, spans: [{ text: '三级' }] }
    ]);
    assert.deepEqual(parseAssistantText('#### 四级'), [
      { type: 'paragraph', spans: [{ text: '#### 四级' }] }
    ], '四级标题不在 Phase-1 子集内，原样段落');
    assert.deepEqual(parseAssistantText('#无空格'), [
      { type: 'paragraph', spans: [{ text: '#无空格' }] }
    ]);
    assert.deepEqual(parseAssistantText('#'), [
      { type: 'paragraph', spans: [{ text: '#' }] }
    ], '裸 # 没有内容，不冒充空标题');
  });

  test('引用：连续 > 行合成一块扁平 spans；> 后空格可有可无；软换行保留', () => {
    assert.deepEqual(parseAssistantText('> 引用 **粗**\n> 第二行 `code`'), [
      {
        type: 'blockquote',
        spans: [
          { text: '引用 ' },
          { text: '粗', bold: true },
          { text: '\n第二行 ' },
          { text: 'code', code: true }
        ]
      }
    ]);
    assert.deepEqual(parseAssistantText('>无空格引用'), [
      { type: 'blockquote', spans: [{ text: '无空格引用' }] }
    ]);
  });
});

// ---------------------------------------------------------------- 块级：列表

describe('块级：列表', () => {
  test('无序列表：- * + 同属一张表并连续；有序列表：. 与 ) 并存、号不进模型', () => {
    const ul = parseAssistantText('- 甲\n- 乙\n* 丙\n+ 丁');
    assert.equal(ul.length, 1, '四种无序标记连续出现只能是一块');
    assert.equal(ul[0].type, 'unorderedList');
    assert.deepEqual(ul[0].items.map(spanText), ['甲', '乙', '丙', '丁']);

    const ol = parseAssistantText('1. 第一\n2. 第二\n10) 第三');
    assert.equal(ol.length, 1);
    assert.equal(ol[0].type, 'orderedList');
    assert.deepEqual(ol[0].items.map(spanText), ['第一', '第二', '第三'],
      '有序条目模型不带原号（页面按下标编号）');
  });

  test('无序与有序相邻即分块；嵌套缩进条目摊平进同一表；裸 - 不是列表', () => {
    const mixed = parseAssistantText('- 甲\n1. 乙');
    assert.deepEqual(mixed.map((b) => b.type), ['unorderedList', 'orderedList']);

    const nested = parseAssistantText('- 外层\n  - 内层');
    assert.equal(nested.length, 1);
    assert.deepEqual(nested[0].items.map(spanText), ['外层', '内层'],
      'Phase-1 不建嵌套层，缩进条目摊平（子集决策，钉住不许悄悄变深）');

    assert.deepEqual(parseAssistantText('-\n- 乙'), [
      { type: 'paragraph', spans: [{ text: '-' }] },
      { type: 'unorderedList', items: [[{ text: '乙' }]] }
    ], '标记后无内容的行是段落文本，不产出空条目');
  });

  test('表格：合法的 GFM 管道表 → table 块（原「表格不解析」用例的 Phase-2a 重靶）', () => {
    assert.deepEqual(parseAssistantText('| 列一 | 列二 |\n| --- | --- |\n| 甲 | 乙 |'), [
      {
        type: 'table',
        header: [[{ text: '列一' }], [{ text: '列二' }]],
        rows: [[[{ text: '甲' }], [{ text: '乙' }]]]
      }
    ]);
  });
});

// ---------------------------------------------------------------- 块级：围栏代码

describe('块级：围栏代码（含 katex/mermaid 惰性）', () => {
  test('带语言 / 无语言 / 空围栏；未闭合围栏吃到文件尾', () => {
    assert.deepEqual(parseAssistantText('```ts\nconst x = 1;\n```'), [
      { type: 'codeBlock', lang: 'ts', text: 'const x = 1;' }
    ]);
    assert.deepEqual(parseAssistantText('```\ncode\n```'), [
      { type: 'codeBlock', text: 'code' }
    ], '无语言时 lang 键必须缺席（不写 undefined）');
    assert.deepEqual(parseAssistantText('```\n```'), [
      { type: 'codeBlock', text: '' }
    ]);
    assert.deepEqual(parseAssistantText('前言\n\n```py\na = 1\nb = 2'), [
      { type: 'paragraph', spans: [{ text: '前言' }] },
      { type: 'codeBlock', lang: 'py', text: 'a = 1\nb = 2' }
    ], '未闭合围栏：代码取到输入尾，不抛、不吞前言');
  });

  test('围栏可打断段落（无需空行）；带语言的围栏行不是收尾', () => {
    assert.deepEqual(parseAssistantText('正文行\n```\ncode\n```'), [
      { type: 'paragraph', spans: [{ text: '正文行' }] },
      { type: 'codeBlock', text: 'code' }
    ]);
    assert.deepEqual(parseAssistantText('```\n```ts\nx\n```'), [
      { type: 'codeBlock', text: '```ts\nx' }
    ], '收尾围栏后不许跟语言字样；```ts 在代码内是内容');
  });

  test('katex / mermaid fence 同样只出 codeBlock 并保留 lang（惰性，不假渲染）', () => {
    assert.deepEqual(parseAssistantText('```katex\nx^2 + y^2\n```'), [
      { type: 'codeBlock', lang: 'katex', text: 'x^2 + y^2' }
    ]);
    assert.deepEqual(parseAssistantText('```mermaid\ngraph TD\n  A --> B\n```'), [
      { type: 'codeBlock', lang: 'mermaid', text: 'graph TD\n  A --> B' }
    ]);
  });
});

// ---------------------------------------------------------------- 表格（Phase-2a T1，原生）

describe('Phase-2a T1：GFM 管道表（合法表 → table 块）', () => {
  test('2 列表格：表头 + 两行正文逐格输出 table 块', () => {
    const text = '| 名称 | 值 |\n| --- | --- |\n| 甲 | 1 |\n| 乙 | 2 |';
    assert.deepEqual(parseAssistantText(text), [
      plainTable(['名称', '值'], [['甲', '1'], ['乙', '2']])
    ]);
  });

  test('4 列表格：无外层管道的 GFM 写法', () => {
    const text = 'a | b | c | d\n--- | --- | --- | ---\n1 | 2 | 3 | 4';
    assert.deepEqual(parseAssistantText(text), [
      plainTable(['a', 'b', 'c', 'd'], [['1', '2', '3', '4']])
    ]);
  });

  test('可选首尾管道：表头/分隔行/正文各自可有可无，拆格结果一致', () => {
    const text = 'a | b\n| --- | --- |\n| 1 | 2';
    assert.deepEqual(parseAssistantText(text), [
      plainTable(['a', 'b'], [['1', '2']])
    ]);
  });

  test('表头/正文内联：粗体、行内代码、斜体、链接（链接只作 url 数据）', () => {
    const text = [
      '| **粗** | `code` |',
      '| --- | --- |',
      '| [链接](https://example.com) | *斜* |'
    ].join('\n');
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'table',
        header: [
          [{ text: '粗', bold: true }],
          [{ text: 'code', code: true }]
        ],
        rows: [
          [
            [{ text: '链接', url: 'https://example.com' }],
            [{ text: '斜', italic: true }]
          ]
        ]
      }
    ]);
  });

  test('转义 \\|：还原为字面 | 且不拆格（代码跨度内的 \\| 同样还原）', () => {
    const text = [
      '| 表达式 | 说明 |',
      '| --- | --- |',
      '| a \\| b | 位或 |',
      '| `a \\| b` | 代码跨度内的转义 |'
    ].join('\n');
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'table',
        header: [[{ text: '表达式' }], [{ text: '说明' }]],
        rows: [
          [[{ text: 'a | b' }], [{ text: '位或' }]],
          [[{ text: 'a | b', code: true }], [{ text: '代码跨度内的转义' }]]
        ]
      }
    ]);
  });

  test('行内代码里的 | 不拆格：`a | b` 是一格，代码 span 保留 |', () => {
    const text = '| 列 | 说明 |\n| --- | --- |\n| `a | b` | 代码内管道 |';
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'table',
        header: [[{ text: '列' }], [{ text: '说明' }]],
        rows: [
          [[{ text: 'a | b', code: true }], [{ text: '代码内管道' }]]
        ]
      }
    ]);
  });

  test('空单元 → []（表头与正文均可为空）；整表至少一格非空', () => {
    const text = '| | b |\n| --- | --- |\n| x | |';
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'table',
        header: [[], [{ text: 'b' }]],
        rows: [[[{ text: 'x' }], []]]
      }
    ]);
  });

  test('1 列表格成立（表头 1–8 列内），分隔行可省外层管道', () => {
    assert.deepEqual(parseAssistantText('| 只有一列 |\n| --- |\n| 甲 |\n| 乙 |'), [
      plainTable(['只有一列'], [['甲'], ['乙']])
    ]);
    assert.deepEqual(parseAssistantText('| 单列 |\n---:\n| 值 |'), [
      plainTable(['单列'], [['值']])
    ]);
  });

  test('对齐语法 :--- / :---: / ---: 只判合法、一律忽略（模型无对齐字段）', () => {
    const text = '| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| a | b | c |';
    const blocks = parseAssistantText(text);
    assert.deepEqual(blocks, [plainTable(['左', '中', '右'], [['a', 'b', 'c']])]);
    assert.equal('align' in blocks[0], false, '模型不携带对齐字段（对齐一律忽略）');
  });

  test('表可紧跟段落行、也可在空行之后起表；表可以结束消息', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    const direct = parseAssistantText('前言\n' + table);
    assert.deepEqual(direct, [
      { type: 'paragraph', spans: [{ text: '前言' }] },
      plainTable(['a', 'b'], [['1', '2']])
    ], '表头行紧跟段落行即可起表（无空行）');
    assert.deepEqual(parseAssistantText('前言\n\n' + table), direct, '空行之后起表结果一致');
    assert.deepEqual(parseAssistantText(table), [
      plainTable(['a', 'b'], [['1', '2']])
    ], '表在输入末尾即结束消息');
  });

  test('表被非管道行或空行打断；打断行按既有 Phase-1 规则解析', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    assert.deepEqual(parseAssistantText(table + '\n普通 **行**'), [
      plainTable(['a', 'b'], [['1', '2']]),
      { type: 'paragraph', spans: [{ text: '普通 ' }, { text: '行', bold: true }] }
    ], '无 | 的普通行结束表格，随后的行照常出段落块');
    assert.deepEqual(parseAssistantText(table + '\n\n普通 [x](https://example.com)'), [
      plainTable(['a', 'b'], [['1', '2']]),
      { type: 'paragraph', spans: [{ text: '普通 ' }, { text: 'x', url: 'https://example.com' }] }
    ], '空行结束表格，随后的行照常出段落块');
  });

  test('围栏代码优先：表形文本留在 codeBlock 内', () => {
    const text = '```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```';
    assert.deepEqual(parseAssistantText(text), [
      { type: 'codeBlock', text: '| a | b |\n| --- | --- |\n| 1 | 2 |' }
    ]);
  });

  test('块级优先级：标题/列表/引用行不因后随分隔行改判为表头', () => {
    assert.deepEqual(parseAssistantText('# a | b\n--- | ---'), [
      { type: 'heading', level: 1, spans: [{ text: 'a | b' }] },
      literalParagraph('--- | ---')
    ]);
    assert.deepEqual(parseAssistantText('- a | b\n--- | ---'), [
      { type: 'unorderedList', items: [[{ text: 'a | b' }]] },
      literalParagraph('--- | ---')
    ]);
    assert.deepEqual(parseAssistantText('> a | b\n--- | ---'), [
      { type: 'blockquote', spans: [{ text: 'a | b' }] },
      literalParagraph('--- | ---')
    ]);
  });

  test('表尝试判据：D 必须紧跟 H；代码跨度内/转义 | 不算表头；含 | 的散文照常行内解析', () => {
    assert.deepEqual(parseAssistantText('| a | b |\n\n| --- | --- |\n| 1 | 2 |'), [
      literalParagraph('| a | b |'),
      literalParagraph('| --- | --- |\n| 1 | 2 |')
    ], '分隔行不紧跟表头 → 不算表尝试（两张都是普通段落）');
    assert.deepEqual(parseAssistantText('`a | b`\n--- | ---'), [
      { type: 'paragraph', spans: [{ text: 'a | b', code: true }, { text: '\n--- | ---' }] }
    ], '表头管道全在代码跨度内 → 不算表尝试');
    const prose = '**说明** | 值\n下一行 [x](https://example.com)';
    assert.deepEqual(parseAssistantText(prose), [
      {
        type: 'paragraph',
        spans: [
          { text: '说明', bold: true },
          { text: ' | 值\n下一行 ' },
          { text: 'x', url: 'https://example.com' }
        ]
      }
    ], '无分隔行的含 | 散文保持 Phase-1 段落与行内解析');
  });
});

describe('Phase-2a T1：表体块级优先级（表后紧跟块行时表格结束）', () => {
  const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';

  test('表后紧跟含 | 的无序列表项：表格先结束，列表项保留管道与文字', () => {
    assert.deepEqual(parseAssistantText(table + '\n- 条目 | 说明'), [
      plainTable(['a', 'b'], [['1', '2']]),
      { type: 'unorderedList', items: [[{ text: '条目 | 说明' }]] }
    ]);
  });

  test('表后紧跟含 | 的 ATX 标题：表格先结束，标题仍是标题', () => {
    assert.deepEqual(parseAssistantText(table + '\n# 标题 | 备注'), [
      plainTable(['a', 'b'], [['1', '2']]),
      { type: 'heading', level: 1, spans: [{ text: '标题 | 备注' }] }
    ]);
  });

  test('表后紧跟含 | 的引用行：表格先结束，引用仍是 blockquote', () => {
    assert.deepEqual(parseAssistantText(table + '\n> 引用 | 注'), [
      plainTable(['a', 'b'], [['1', '2']]),
      { type: 'blockquote', spans: [{ text: '引用 | 注' }] }
    ]);
  });

  test('表后紧跟含 | 的围栏开场：表格先结束，围栏仍是 codeBlock（非法语言词不产 lang）', () => {
    assert.deepEqual(parseAssistantText(table + '\n```x|y\ncode | here\n```'), [
      plainTable(['a', 'b'], [['1', '2']]),
      { type: 'codeBlock', text: 'code | here' }
    ]);
  });

  test('畸形表后紧跟含 | 的列表项：回落只含表行（H+D+已吞段落类正文行），列表照常解析', () => {
    const bad = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 |';
    assert.deepEqual(parseAssistantText(bad + '\n- 条目 | 说明'), [
      literalParagraph(bad),
      { type: 'unorderedList', items: [[{ text: '条目 | 说明' }]] }
    ]);
  });

  test('回归护栏：正文单元以 - 开头但在管道内（行首为 |）仍是段落类，表格照常成立', () => {
    assert.deepEqual(parseAssistantText('| 列 | 值 |\n| --- | --- |\n| - x | y |'), [
      plainTable(['列', '值'], [['- x', 'y']])
    ]);
  });

  test('表后普通段落行含 |（段落类）仍并入表体成为正文行（既有行为不变）', () => {
    assert.deepEqual(parseAssistantText(table + '\n后续 | 说明'), [
      plainTable(['a', 'b'], [['1', '2'], ['后续', '说明']])
    ]);
  });
});

describe('Phase-2a T1：fail-closed 原文回落（整组一个段落、单纯文本 span）', () => {
  test('缺分隔行/分隔行不成立：不算表尝试，H 仍是 Phase-1 段落（行内解析仍生效）', () => {
    assert.deepEqual(parseAssistantText('| a | b |'), [literalParagraph('| a | b |')]);
    assert.deepEqual(parseAssistantText('| a | b |\n| c | d |'), [
      literalParagraph('| a | b |\n| c | d |')
    ]);
    assert.deepEqual(parseAssistantText('| **a** | b |\n| c | d |'), [
      {
        type: 'paragraph',
        spans: [
          { text: '| ' },
          { text: 'a', bold: true },
          { text: ' | b |\n| c | d |' }
        ]
      }
    ], '未成表时 H 按普通段落解析，** 仍出粗体 span');
  });

  test('分隔行/表头格数不符 → 整组原文回落，不做行内解析（** 原样保留）', () => {
    const text = '| a | **b** |\n| --- |\n| 1 | 2 |';
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('零正文行 → 整组原文回落', () => {
    const text = '| 列一 | 列二 |\n| --- | --- |';
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('正文某行格数与表头不符 → 整组原文回落（含后续已吞的管道行）', () => {
    const text = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 |';
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('全表单元皆空 → 整组原文回落', () => {
    const text = '| | |\n| --- | --- |\n| | |';
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('孤立管道：正文孤立 | 拆出 0 格 → 回落；表头孤立 | 拆出 0 格 → 回落', () => {
    const bodyLone = '| a | b |\n| --- | --- |\n|';
    assert.deepEqual(parseAssistantText(bodyLone), [literalParagraph(bodyLone)]);
    const headerLone = '|\n---\n|';
    assert.deepEqual(parseAssistantText(headerLone), [literalParagraph(headerLone)]);
    assert.deepEqual(parseAssistantText('|\n|'), [literalParagraph('|\n|')],
      '两个孤立 | 不成表（第二行不是分隔行）');
  });

  test('回落保字符：|、**、反斜杠、行首行尾空白逐字保留，后续普通行照常解析', () => {
    const bad = '  | a | b |  \n| --- |\n  | **x** | y |';
    assert.deepEqual(parseAssistantText(bad + '\n后续 **段**'), [
      literalParagraph(bad),
      { type: 'paragraph', spans: [{ text: '后续 ' }, { text: '段', bold: true }] }
    ], '回落原文不 trim、不做行内解析；被表打断后的行仍走正常规则');
  });

  test('回落原文含反斜杠与转义管道：\\| 不被提前反转义（整组原文逐字）', () => {
    const text = '| a | b |\n| --- |\n| x \\| y | z |';
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });
});

describe('Phase-2a T1：反斜杠奇偶（GFM 管道转义口径，P2-1）', () => {
  test('审阅探针：表头偶数反斜杠（两个）后的管道是结构分隔符 → 表头 3 格对 2 列分隔行，整组原文回落', () => {
    const text = String.raw`| c \\| d | e |` + '\n| --- | --- |\n| 1 | 2 |';
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)],
      '表头 \\\\| 拆成 c \\\\ / d / e 三格，对 2 列分隔行不符 → 单个纯文本 span 原文回落');
  });

  test('偶数反斜杠后的管道按结构管道拆格：3 列分隔行 + 3 列正文 → 3 列表格，首格保留两个反斜杠', () => {
    const text = String.raw`| c \\| d | e |` + '\n| --- | --- | --- |\n| 1 | 2 | 3 |';
    const blocks = parseAssistantText(text);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'table');
    assert.equal(blocks[0].header.length, 3, '表头拆成 3 格（\\\\| 中管道不是转义）');
    assert.deepEqual(blocks, [plainTable(['c \\\\', 'd', 'e'], [['1', '2', '3']])],
      '只还原 \\|，其余反斜杠原样保留：首格为 c \\\\（两个反斜杠）');
    assert.equal(blocks[0].header[0][0].text, 'c \\\\');
  });

  test('正文行含偶数反斜杠管道 → 拆出 3 格对 2 列表头 → 整组（H+D+正文行）原文回落', () => {
    const text = '| a | b |\n| --- | --- |\n' + String.raw`| x \\| y | z |`;
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('奇数反斜杠（三个）后的管道是转义、不拆格：2 列表格成立，单元格只按 \\| 还原', () => {
    const text = String.raw`| a \\\| b | c |` + '\n| --- | --- |\n| 1 | 2 |';
    assert.deepEqual(parseAssistantText(text), [plainTable(['a \\\\| b', 'c'], [['1', '2']])],
      '三个反斜杠 + 管道不拆格；还原一个 \\| 后单元格为 a \\\\| b（两个反斜杠 + 管道）');
  });

  test('代码跨度优先于反斜杠奇偶：反引号内的管道（含前置反斜杠）不拆格，列数不变', () => {
    const text = '| `a \\\\| b` | c |\n| --- | --- |\n| 1 | 2 |';
    assert.deepEqual(parseAssistantText(text), [{
      type: 'table',
      header: [[{ text: 'a \\| b', code: true }], [{ text: 'c' }]],
      rows: [[[{ text: '1' }], [{ text: '2' }]]]
    }], '代码跨度内管道不拆格；拆格后才统一还原 \\|（代码内也还原），列数仍为 2');
  });

  test('零正文行可见边：H+D 后紧跟含管道的列表项 → 仅 H+D 原文段落 + 列表正常解析', () => {
    const text = '| a | b |\n| --- | --- |\n- x | y';
    assert.deepEqual(parseAssistantText(text), [
      literalParagraph('| a | b |\n| --- | --- |'),
      { type: 'unorderedList', items: [[{ text: 'x | y' }]] }
    ]);
  });
});

describe('Phase-2a T1：表格上限（超限整组原文回落，字符逐字保留）', () => {
  test('9 列超过列上限 8 → 整组原文回落', () => {
    assert.equal(CHAT_RENDER_MAX_TABLE_COLUMNS, 8);
    const header = Array.from({ length: 9 }, (_, i) => `c${i}`).join(' | ');
    const delim = Array.from({ length: 9 }, () => '---').join(' | ');
    const body = Array.from({ length: 9 }, (_, i) => `v${i}`).join(' | ');
    const text = `${header}\n${delim}\n${body}`;
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('41 行正文超过行上限 40 → 整组原文回落；40 行边界仍成表', () => {
    assert.equal(CHAT_RENDER_MAX_TABLE_ROWS, 40);
    const makeRows = (count) => Array.from({ length: count }, (_, i) => `${i} | v${i}`).join('\n');
    const over = `a | b\n--- | ---\n${makeRows(41)}`;
    assert.deepEqual(parseAssistantText(over), [literalParagraph(over)]);
    const boundary = `a | b\n--- | ---\n${makeRows(40)}`;
    const blocks = parseAssistantText(boundary);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'table');
    assert.equal(blocks[0].rows.length, 40);
  });

  test('防御性总格 400 上界样例（8 列 × 50 行 = 408 格，同时越过 40 行上限）→ 整组原文回落；400 常量仍钉住', () => {
    assert.equal(CHAT_RENDER_MAX_TABLE_CELLS, 400);
    const columns = 8;
    const bodyRows = 50; // 8 + 8×50 = 408 格 > 400；本样例同时超过 40 行上限，并未单独隔离 400 格分支
    const header = Array.from({ length: columns }, (_, i) => `c${i}`).join(' | ');
    const delim = Array.from({ length: columns }, () => '---').join(' | ');
    const body = Array.from({ length: bodyRows }, (_, r) =>
      Array.from({ length: columns }, (_, c) => `r${r}c${c}`).join(' | ')).join('\n');
    const text = `${header}\n${delim}\n${body}`;
    assert.deepEqual(parseAssistantText(text), [literalParagraph(text)]);
  });

  test('501 字单元 → 整组原文回落；500 字恰好成表；表头单元同样受 500 字上限', () => {
    assert.equal(CHAT_RENDER_MAX_TABLE_CELL_CHARS, 500);
    const ok = 'x'.repeat(500);
    const okBlocks = parseAssistantText(`a | b\n--- | ---\n${ok} | ok`);
    assert.equal(okBlocks.length, 1);
    assert.equal(okBlocks[0].type, 'table');
    assert.equal(okBlocks[0].rows[0][0][0].text, ok);

    const over = 'y'.repeat(501);
    const overText = `a | b\n--- | ---\n${over} | ok`;
    assert.deepEqual(parseAssistantText(overText), [literalParagraph(overText)]);
    assert.equal(parseAssistantText(overText)[0].spans[0].text, overText,
      '501 字单元触发回落，整组原文逐字不丢');

    const headOver = `${'z'.repeat(501)} | b\n--- | ---\n1 | 2`;
    assert.deepEqual(parseAssistantText(headOver), [literalParagraph(headOver)],
      '表头单元超过 500 字同样回落');
  });
});

describe('Phase-2a T1：表格 fuzz（不抛、确定、CRLF 归一）', () => {
  test('CRLF 输入与 LF 输入解析结果一致；表形文本不抛且两次输出深等', () => {
    const lf = '| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |';
    const crlf = '| 甲 | 乙 |\r\n| --- | --- |\r\n| 1 | 2 |';
    assert.deepEqual(parseAssistantText(crlf), parseAssistantText(lf));

    const fuzz = [
      '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n',
      '| 中文 | 😀 | \u0000\u0001\ufffd |\n| --- | --- | --- |\n| 值 | です | \t |',
      '|'.repeat(500),
      '| a | b |\n' + '|'.repeat(400) + '\n| 1 | 2 |',
      '| a | `b | c` |\n| --- | --- |\n| `x \\| y` | z |',
      '`a | b` | c\n--- | ---\n1 | 2',
      '| a | b |\n| --- |\n' + '|'.repeat(100),
      '||\n||\n||',
      '| a | `b` | c` | d |\n| --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 |',
      '| a | b |\n| :---: | :---: |\n| \\| | ** |',
      '| a | b |\n| --- | --- |\n| ' + '`'.repeat(200) + ' | 2 |',
      '| a | b |\r\n| --- | --- |\r\n| 1 | 2',
      '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |',
      String.raw`| c \\| d | e |` + '\n| --- | --- |\n| 1 | 2 |',
      '| a | b |\n| --- | --- |\n' + String.raw`| x \\| y | z |`,
      String.raw`| a \\\| b | c |` + '\n| --- | --- |\n| 1 | 2 |'
    ];
    for (const input of fuzz) {
      let first = null;
      assert.doesNotThrow(() => { first = parseAssistantText(input); },
        `表格 fuzz 不得抛：${JSON.stringify(input.slice(0, 48))}`);
      assert.ok(Array.isArray(first), `必须返回数组：${JSON.stringify(input.slice(0, 48))}`);
      assert.deepEqual(parseAssistantText(input), first,
        `同输入两次结果必须逐字相同：${JSON.stringify(input.slice(0, 48))}`);
    }
  });
});

// ---------------------------------------------------------------- 行内：强调 / 代码 / 链接

describe('行内：强调、代码、链接', () => {
  test('四要素同行：粗 / 斜 / 代码 / http 链接各就各位', () => {
    const text = '这是 **粗体** 与 *斜体* 与 `code` 与 [链接](https://example.com/a?b=1) 结束';
    assert.deepEqual(parseAssistantText(text), [
      {
        type: 'paragraph',
        spans: [
          { text: '这是 ' },
          { text: '粗体', bold: true },
          { text: ' 与 ' },
          { text: '斜体', italic: true },
          { text: ' 与 ' },
          { text: 'code', code: true },
          { text: ' 与 ' },
          { text: '链接', url: 'https://example.com/a?b=1' },
          { text: ' 结束' }
        ]
      }
    ]);
  });

  test('下划线强调不解析：_斜_ 与 __粗__ 与 snake_case 一律原样纯文本', () => {
    const text = '变量 snake_case_name 与 _斜体_ 和 __粗体__ 不解析';
    assert.deepEqual(parseAssistantText(text), [
      { type: 'paragraph', spans: [{ text: text }] }
    ], '下划线在技术文本里多半是标识符，Phase-1 不碰它（与 * 并存的子集决策）');
  });

  test('优先级与嵌套：代码先行、强调内认代码与链接、强调不嵌套', () => {
    assert.deepEqual(parseAssistantText('`**不是粗体**`'), [
      { type: 'paragraph', spans: [{ text: '**不是粗体**', code: true }] }
    ], 'code 优先级高于 bold，代码内 ** 是字面');
    assert.deepEqual(parseAssistantText('**粗 `c` 尾**'), [
      {
        type: 'paragraph',
        spans: [
          { text: '粗 ', bold: true },
          { text: 'c', bold: true, code: true },
          { text: ' 尾', bold: true }
        ]
      }
    ], '粗体内的代码 span 继承 bold（标志可叠加，页面逐标志映射）');
    assert.deepEqual(parseAssistantText('**见 [说明](https://example.com)**'), [
      {
        type: 'paragraph',
        spans: [
          { text: '见 ', bold: true },
          { text: '说明', bold: true, url: 'https://example.com' }
        ]
      }
    ]);
    assert.deepEqual(parseAssistantText('*外 **内** 外*'), [
      { type: 'paragraph', spans: [{ text: '外 **内** 外', italic: true }] }
    ], '强调内部不再拆强调（防嵌套爆炸），** 在斜体内是字面');
  });

  test('链接校验：仅 http/https（大小写不敏感、url 去首尾空白）；坏形态整段原样', () => {
    assert.deepEqual(parseAssistantText('[翻](HTTPS://Example.COM/Path)'), [
      { type: 'paragraph', spans: [{ text: '翻', url: 'HTTPS://Example.COM/Path' }] }
    ], 'scheme 大小写不敏感，但 url 原样保留');
    assert.deepEqual(parseAssistantText('[ 含空格 ]( https://example.com )'), [
      { type: 'paragraph', spans: [{ text: ' 含空格 ', url: 'https://example.com' }] }
    ], 'label 原样（含空格），url 去首尾空白后校验');
    assert.deepEqual(parseAssistantText('[坏](javascript:alert(1))'), [
      { type: 'paragraph', spans: [{ text: '[坏](javascript:alert(1))' }] }
    ], 'javascript: 不是 http/https，整段原样纯文本');
    assert.deepEqual(parseAssistantText('[本地](/path) 与 [文件](ftp://x/y)'), [
      { type: 'paragraph', spans: [{ text: '[本地](/path) 与 [文件](ftp://x/y)' }] }
    ], '相对路径与 ftp 同样不冒充链接');
    assert.deepEqual(parseAssistantText('[空]()'), [
      { type: 'paragraph', spans: [{ text: '[空]()' }] }
    ]);
    const nested = parseAssistantText('[a [b] c](https://example.com)');
    assert.ok(
      nested[0].spans.every((span) => span.url === undefined),
      'label 里套括号的形态不认（保守），绝不产出半截链接'
    );
  });

  test('软换行保留为 \\n（段落内与强调内同口径，不折成空格）', () => {
    assert.deepEqual(parseAssistantText('第一行\n第二行'), [
      { type: 'paragraph', spans: [{ text: '第一行\n第二行' }] }
    ]);
    assert.deepEqual(parseAssistantText('**第一行\n第二行**'), [
      { type: 'paragraph', spans: [{ text: '第一行\n第二行', bold: true }] }
    ]);
  });
});

// ---------------------------------------------------------------- 对抗输入：不闭合 / 守卫 / 特殊形态

describe('对抗输入：未闭合标记与内容守卫（钉死退化形状）', () => {
  test('未闭合的粗 / 斜 / 代码一律字面，绝不抛', () => {
    assert.deepEqual(parseAssistantText('a **未闭合'), [
      { type: 'paragraph', spans: [{ text: 'a **未闭合' }] }
    ]);
    assert.deepEqual(parseAssistantText('a *未闭合'), [
      { type: 'paragraph', spans: [{ text: 'a *未闭合' }] }
    ]);
    assert.deepEqual(parseAssistantText('a `未闭合'), [
      { type: 'paragraph', spans: [{ text: 'a `未闭合' }] }
    ]);
  });

  test('交叉嵌套 a **b* c**：粗体先合、内层单 * 字面（优先级钉子）', () => {
    assert.deepEqual(parseAssistantText('a **b* c**'), [
      {
        type: 'paragraph',
        spans: [
          { text: 'a ' },
          { text: 'b* c', bold: true }
        ]
      }
    ]);
  });

  test('空格守卫：** ** / * * / 2 * 3 * 4 / *a * 全是字面；***x*** 按先粗后余星退化', () => {
    assert.deepEqual(parseAssistantText('** **'), [
      { type: 'paragraph', spans: [{ text: '** **' }] }
    ]);
    assert.deepEqual(parseAssistantText('前 * * 后'), [
      { type: 'paragraph', spans: [{ text: '前 * * 后' }] }
    ], '行内位置的孤星（开场后是空格）字面；整行 * * 则先按块级无序条目算（块先于行内）');
    assert.deepEqual(parseAssistantText('* *'), [
      { type: 'unorderedList', items: [[{ text: '*' }]] }
    ], '整行形态块级优先：* 是条目标记，余 * 是条目内容');
    assert.deepEqual(parseAssistantText('2 * 3 * 4'), [
      { type: 'paragraph', spans: [{ text: '2 * 3 * 4' }] }
    ], '运算符星的相邻不是空格，绝不冒充斜体');
    assert.deepEqual(parseAssistantText('*a *'), [
      { type: 'paragraph', spans: [{ text: '*a *' }] }
    ], '收尾与走位须无空白（这里收尾前是空格，整对不成立）');
    assert.deepEqual(parseAssistantText('***x***'), [
      {
        type: 'paragraph',
        spans: [
          { text: '*x', bold: true },
          { text: '*' }
        ]
      }
    ], '三重强调不在子集：先 ** 合并开头的 *x，尾巴剩单 * 字面（确定性退化）');
    assert.deepEqual(parseAssistantText('****'), [
      { type: 'paragraph', spans: [{ text: '****' }] }
    ], '空粗体不成立，星群原样');
  });

  test('标记单占一行两行：**\\n** 是纯文本段落（空白内容守卫）', () => {
    assert.deepEqual(parseAssistantText('**\n**'), [
      { type: 'paragraph', spans: [{ text: '**\n**' }] }
    ]);
  });

  test('空与纯空白 → 空数组；纯文本单段；CRLF 与单独 CR 归一到 \\n', () => {
    assert.deepEqual(parseAssistantText(''), []);
    assert.deepEqual(parseAssistantText('   \n\n  '), []);
    assert.deepEqual(parseAssistantText('纯文本'), [
      { type: 'paragraph', spans: [{ text: '纯文本' }] }
    ]);
    assert.deepEqual(parseAssistantText('# 标题\r\n\r\n正文第一行\r\n第二行'), [
      { type: 'heading', level: 1, spans: [{ text: '标题' }] },
      { type: 'paragraph', spans: [{ text: '正文第一行\n第二行' }] }
    ]);
    assert.deepEqual(parseAssistantText('甲\r乙'), [
      { type: 'paragraph', spans: [{ text: '甲\n乙' }] }
    ]);
  });

  test('运行期非字符串入参（JS 调用方）→ []，不抛（树纪律：所有函数都不抛）', () => {
    assert.deepEqual(parseAssistantText(null), []);
    assert.deepEqual(parseAssistantText(undefined), []);
    assert.deepEqual(parseAssistantText(123), []);
    assert.deepEqual(parseAssistantText({}), []);
  });
});

// ---------------------------------------------------------------- 上限行为

describe('上限行为：输入 / 块 / span / 条目四道闸', () => {
  test('超 20000 字：单段落原文回落（前 20000 字、无样式、截断静默但有界）', () => {
    const over = parseAssistantText('a'.repeat(20001));
    assert.equal(over.length, 1);
    assert.equal(over[0].type, 'paragraph');
    assert.equal(over[0].spans.length, 1);
    assert.equal(over[0].spans[0].text.length, 20000);
    assert.equal(over[0].spans[0].bold, undefined);

    const overStructured = parseAssistantText('# t\n' + 'a'.repeat(19997));
    assert.equal(overStructured.length, 1, '超限后连标题也不解析，整段原文');
    assert.ok(overStructured[0].spans[0].text.startsWith('# t\n'));

    const atCap = parseAssistantText('# t\n' + 'a'.repeat(19996));
    assert.equal(atCap[0].type, 'heading', '恰好 20000 字照常解析（闸在 > 上，不在 >= 上）');
  });

  test('块数上限 200：超限部分并进最后一块的原文段落（前 199 块正常）', () => {
    const text = Array.from({ length: 250 }, (_, i) => `p${i}`).join('\n\n');
    const blocks = parseAssistantText(text);
    assert.equal(blocks.length, 200, '块数绝不越过上限');
    assert.equal(blocks[0].spans[0].text, 'p0');
    assert.equal(blocks[199].type, 'paragraph');
    assert.ok(blocks[199].spans[0].text.startsWith('p199'), '第 200 块从 p199 起合并剩余');
    assert.ok(blocks[199].spans[0].text.includes('p249'), '尾巴不丢字（并进原文段落）');
  });

  test('每块 span 上限 200：超限样式尾折成无样式文本，字符不丢', () => {
    const text = '**a**'.repeat(300);
    const blocks = parseAssistantText(text);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].spans.length, 201, '200 个样式 span + 1 个合并尾');
    assert.deepEqual(blocks[0].spans[0], { text: 'a', bold: true });
    assert.equal(blocks[0].spans[200].bold, undefined, '尾段无样式（只保字符）');
    assert.equal(blocks[0].spans[200].text, 'a'.repeat(100), '尾段是被折叠的后 100 段渲染文本');
    assert.equal(spanText(blocks[0].spans), 'a'.repeat(300),
      '拼回渲染文本与原文去标记后的文本逐字相同（标记被样式消耗、字符不丢）');
  });

  test('每表条目上限 100：长列表按 100 切块、条目总数不丢', () => {
    const text = Array.from({ length: 150 }, (_, i) => `- 条目${i}`).join('\n');
    const blocks = parseAssistantText(text);
    assert.ok(blocks.every((b) => b.items.length <= 100));
    assert.equal(blocks.reduce((sum, b) => sum + b.items.length, 0), 150);
    assert.ok(blocks.every((b) => b.type === 'unorderedList'));
  });
});

// ---------------------------------------------------------------- 鲁棒性：任意字符串不抛 + 确定性

describe('鲁棒性：固定对抗串不抛、输出确定', () => {
  test('固定怪串集：每个都返回数组且不抛', () => {
    const fuzz = [
      '[', ']', '(', ')', '[a](', '[a](http://x', '`', '``', '```', '****', '***', '___',
      '>'.repeat(50), '#'.repeat(10), '- '.repeat(100),
      '['.repeat(500) + ']('.repeat(500),
      '\u0000\u0001\ufffd', 'a**'.repeat(2000), '*'.repeat(999),
      '[]()'.repeat(300), '```\n'.repeat(100),
      '**a*'.repeat(1000), '*a **'.repeat(500),
      ' \t \r\n ', 'https://example.com', '$x$ 与 $$y$$',
      '```katex\n未闭合的数学围栏'
    ];
    for (const input of fuzz) {
      let out = null;
      assert.doesNotThrow(() => { out = parseAssistantText(input); }, `输入不得抛：${JSON.stringify(input.slice(0, 40))}`);
      assert.ok(Array.isArray(out), `必须返回数组：${JSON.stringify(input.slice(0, 40))}`);
    }
  });

  test('数学符号 $…$ 在 Phase-1 是纯文本（KaTeX 出界）', () => {
    assert.deepEqual(parseAssistantText('$x$ 与 $$y$$'), [
      { type: 'paragraph', spans: [{ text: '$x$ 与 $$y$$' }] }
    ]);
  });

  test('同输入两次结果逐字相同（纯函数、无状态）', () => {
    const text = '# 标题\n\n- **数据通道**：`git-bridge`\n\n> 引用 [x](https://example.com)\n\n```mermaid\ngraph TD\n```';
    assert.deepEqual(parseAssistantText(text), parseAssistantText(text));
  });
});
