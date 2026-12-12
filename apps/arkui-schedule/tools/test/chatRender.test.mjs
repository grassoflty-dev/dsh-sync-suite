// b64m：Markdown Phase-1 纯解析器（`model/chatRender.ts`）的单测。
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
// - 表格、#### 及以下标题、列表懒续行、嵌套列表：不解析（原样文本或摊平），见各用例钉子。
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
  parseAssistantText
} = mod;

/** 把 span 数组拼回纯文本（断言「样式可丢、字符不丢」时用）。 */
function spanText(spans) {
  return spans.map((span) => span.text).join('');
}

// ---------------------------------------------------------------- 导出面与上限常量

describe('导出面与上限常量', () => {
  test('导出表逐字钉住：只有解析函数与四个上限常量，不许长出第二个入口', () => {
    assert.deepEqual(
      Object.keys(mod).sort(),
      [
        'CHAT_RENDER_MAX_BLOCKS',
        'CHAT_RENDER_MAX_INPUT_CHARS',
        'CHAT_RENDER_MAX_LIST_ITEMS',
        'CHAT_RENDER_MAX_SPANS_PER_BLOCK',
        'parseAssistantText'
      ],
      'chatRender 的公开面必须只有 parseAssistantText 与四个上限常量'
    );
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

  test('表格不解析：| 行原样段落（Phase-1 明确出界，D1）', () => {
    assert.deepEqual(parseAssistantText('| 列一 | 列二 |\n| --- | --- |'), [
      { type: 'paragraph', spans: [{ text: '| 列一 | 列二 |\n| --- | --- |' }] }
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
