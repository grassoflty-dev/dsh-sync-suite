/**
 * 「云端对话」助手正文的 **Markdown Phase-1 纯解析器**（零 SDK import、无 IO、绝不抛）。
 *
 * 在流水线里的位置（b59/b60 契约，本文件一律不碰）：
 * `model/chatList.ts` 的 `toMessages()` / `contentText()` 先把事件流过滤成最终的
 * `ChatMessage.text`（`system/message`、合成来源、reasoning/tool-call 段在那里已经丢弃），
 * 本解析器只吃那份**已过滤的文本**，把它投影成块/span 描述供页面渲染。它不读事件、不回填
 * `text`、不动 `promptId` 与对账；页面必须在每次渲染时由 `text` 现算（`@Builder` 传对象是
 * 按值快照，见 `pages/ChatDetail.ets` 的 `MessageRow` 注释）。
 *
 * 子集口径（`docs/CHAT-DEMO-INTEGRATION.md` §9 的 demo 差距 + b62 parity 报告 Phase-1 的部署）：
 * - 块：段落、ATX 标题（只 1–3 级）、无序/有序列表、引用（扁平 spans）、三反引均围栏代码块；
 * - 行内：`**粗**`、`*斜*`、`` `代码` ``、`[文字](url)` 链接（只认 http/https，大小写不敏感；
 *   url 只作为数据给出，**本模型不打开任何链接**，点不点、怎么点归页面决定）；
 * - `_斜_`、`__粗__`、`***三重***` 一律**不**解析（下划线在技术文本里多半是标识符）；
 * - 优先级 code > link > bold > italic，单行左→右扫描；强调内部只再认 code/link（标志继承，
 *   如 `{bold:true, code:true}`），强调永不嵌套；不闭合/空内容/空白相邻的标记全部原样字面；
 * - 段内软换行保留为 '\n'（不按 CommonMark 折成空格：聊天文本按行读，且用户气泡与转录
 *   气泡共用同一条渲染路径，敲进气泡的行不能被并行）；
 * - 表格、`####` 及以下标题、列表懒续行、嵌套列表**不在子集内**：表格原样段落，
 *   四级标题原样段落，缩进列表条目摊平进同一表；
 * - **KaTeX / Mermaid 不渲染**：`$…$` 是纯文本，```katex / ```mermaid 围栏一律出
 *   `codeBlock` 并原样保留 lang——这是惰性回落（原文可读、零执行面）。页面层**不得**
 *   把这些块假装渲染成公式/图（假渲染禁区，与「不许伪造流式」同一条纪律）；
 * - 有序列表的原号不进模型（条目只给 spans），页面按下标编号即可。
 *
 * 上限（防「一条坏消息打爆列表渲染」，全部是可测的契约常量）：
 * - 输入 > 20000 字 → 单个纯文本段落回落（前 20000 字，不再解析；
 *   真实回复远小于此，闸只挡异常输入，截断保字符在前段）；
 * - 块数 > 200 → 前 199 块正常解析，其余并进最后一块原文段落（总数 ≤ 200，尾巴不丢字）；
 * - 每块 span > 200 → 超限尾部折成一个无样式 span（字符不丢，样式只保前段）；
 * - 每张列表 > 100 条 → 按 100 切成多块（条目总数不丢）。
 * 扫描全部用 `indexOf` 单遍推进（无回溯正则、无 lookbehind），复杂度近线性。
 *
 * 纯函数：不改入参、无状态；非字符串入参（JS 调用方越界）返回 `[]`。
 * 实现只用 ArkTS 子集（字符串/数组/锚定行首的简单正则），无任何宿主 API。
 */

// ---------------------------------------------------------------- 输出模型

/**
 * 一段行内样式文本runs。样式标志互斥地可叠：粗体里的代码是
 * `{bold:true, code:true}`、粗体里的链接是 `{bold:true, url}`——页面逐标志映射即可，
 * 不需要理解「谁套谁」。无标志（键缺席）即普通文本；`url` 只在 http/https 链接时出现。
 */
export interface RenderSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  url?: string;
}

/** 普通段落（连续非空行的并集；行内软换行以 '\n' 留在 span 文本里）。 */
export interface ParagraphBlock {
  type: 'paragraph';
  spans: RenderSpan[];
}

/** ATX 标题（`level` 只会是 1/2/3；四级及以上按段落处理）。 */
export interface HeadingBlock {
  type: 'heading';
  level: number;
  spans: RenderSpan[];
}

/** 无序列表（一行一个条目；缩进条目摊平在同一表）。 */
export interface UnorderedListBlock {
  type: 'unorderedList';
  items: RenderSpan[][];
}

/** 有序列表（原号不保留，页面按下标记数编号）。 */
export interface OrderedListBlock {
  type: 'orderedList';
  items: RenderSpan[][];
}

/** 引用块：连续 `>` 行的扁平 spans（块内不再二次解析块级结构）。 */
export interface BlockquoteBlock {
  type: 'blockquote';
  spans: RenderSpan[];
}

/**
 * 围栏代码块（原文逐字，多行以 '\n' 连接、尾不带换行）。
 * `lang` 是 fence 上第一个合法词（无合法词则键缺席）；katex/mermaid 等
 * 在 Phase-1 同样只到这里为止（惰性，见文件头），页面不得假渲染。
 */
export interface CodeBlock {
  type: 'codeBlock';
  lang?: string;
  text: string;
}

/** 解析输出的一块（判别式在 `type` 上，页面按块分发渲染）。 */
export type RenderBlock =
  ParagraphBlock | HeadingBlock | UnorderedListBlock | OrderedListBlock | BlockquoteBlock | CodeBlock;

// ---------------------------------------------------------------- 上限常量

/** 输入上限（字符）：超过则整段回落为单个纯文本段落（见文件头）。 */
export const CHAT_RENDER_MAX_INPUT_CHARS: number = 20000;

/** 块数上限：前 199 块正常解析，其余合并进最后一块。 */
export const CHAT_RENDER_MAX_BLOCKS: number = 200;

/** 每块 span 上限：超限尾部折成一个无样式 span。 */
export const CHAT_RENDER_MAX_SPANS_PER_BLOCK: number = 200;

/** 每张列表的条目上限：超出按此切块。 */
export const CHAT_RENDER_MAX_LIST_ITEMS: number = 100;

// ---------------------------------------------------------------- 行分类（块级正则，全锚行首，无回溯风险）

/** 围栏开场：行首（可缩进）三反引，后接语言串（可空）。 */
const RE_FENCE_OPEN: RegExp = /^[ \t]*```(.*)$/;

/** ATX 标题：1–3 个 # 后跟空白（或行尾）；#### 的结构天然穿不进这张表。 */
const RE_HEADING: RegExp = /^[ \t]{0,3}(#{1,3})(?:[ \t]+(.*))?$/;

/** 引用：行首 `>`，其后至多剥一个空格（在 `quoteContentOf` 里剥）。 */
const RE_QUOTE: RegExp = /^[ \t]{0,3}>(.*)$/;

/** 无序条目：- / * / + 后跟空白与内容。 */
const RE_UNORDERED: RegExp = /^[ \t]*[-*+][ \t]+(.*)$/;

/** 有序条目：1–9 位数字 + `.` 或 `)` 后跟空白与内容。 */
const RE_ORDERED: RegExp = /^[ \t]*\d{1,9}[.)][ \t]+(.*)$/;

/** 围栏语言词：字母数字与 `_ + . -`，余者当无语言（防 ``` 串冒充语言）。 */
const RE_LANG: RegExp = /^[A-Za-z0-9_+.-]+$/;

type LineKind = 'blank' | 'fence' | 'heading' | 'quote' | 'unordered' | 'ordered' | 'paragraph';

interface HeadingParts {
  level: number;
  content: string;
}

function isBlankLine(line: string): boolean {
  return line.trim().length === 0;
}

function isSpaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/** 标题拆解：有内容才算标题（裸 `#` / `#   ` 不是空标题，归段落）。 */
function headingOf(line: string): HeadingParts | null {
  const match: RegExpExecArray | null = RE_HEADING.exec(line);
  if (match === null) {
    return null;
  }
  const raw: string = match[2] === undefined ? '' : match[2];
  const content: string = raw.trim();
  if (content.length === 0) {
    return null;
  }
  return { level: match[1].length, content: content };
}

/** 是否围栏开场行（语言是否合法在 `fenceLangOf` 里单独判）。 */
function isFenceOpen(line: string): boolean {
  return RE_FENCE_OPEN.test(line);
}

/** 围栏语言：首个词；词形不合法（或无词）回 `undefined`（键缺席）。 */
function fenceLangOf(line: string): string | undefined {
  const match: RegExpExecArray | null = RE_FENCE_OPEN.exec(line);
  if (match === null) {
    return undefined;
  }
  const rest: string = match[1].trim();
  if (rest.length === 0) {
    return undefined;
  }
  const word: RegExpExecArray | null = /^[^ \t]+/.exec(rest);
  const token: string = word === null ? '' : word[0];
  return RE_LANG.test(token) ? token : undefined;
}

/** 收尾围栏：三反引后必须全空白（带语言的行在代码内是内容）。 */
function isClosingFence(line: string): boolean {
  const match: RegExpExecArray | null = RE_FENCE_OPEN.exec(line);
  return match !== null && match[1].trim().length === 0;
}

/** 引用行内容：`>` 后至多剥一个空格（`>引用` 与 `> 引用` 都合法）；非引用回 `null`。 */
function quoteContentOf(line: string): string | null {
  const match: RegExpExecArray | null = RE_QUOTE.exec(line);
  if (match === null) {
    return null;
  }
  let rest: string = match[1];
  if (rest.length > 0 && rest.charAt(0) === ' ') {
    rest = rest.slice(1);
  }
  return rest;
}

/** 列表条目内容：标记后须有非空内容（裸 `-` 不是条目）；非本类条目回 `null`。 */
function listContentOf(line: string, ordered: boolean): string | null {
  const match: RegExpExecArray | null = (ordered ? RE_ORDERED : RE_UNORDERED).exec(line);
  if (match === null) {
    return null;
  }
  const content: string = match[1].trim();
  return content.length > 0 ? content : null;
}

/** 一行的块种类（段落收集靠它判「能不能被下一行打断」，必须与分发共用这一份）。 */
function blockKindOf(line: string): LineKind {
  if (isBlankLine(line)) {
    return 'blank';
  }
  if (isFenceOpen(line)) {
    return 'fence';
  }
  if (headingOf(line) !== null) {
    return 'heading';
  }
  if (quoteContentOf(line) !== null) {
    return 'quote';
  }
  if (listContentOf(line, false) !== null) {
    return 'unordered';
  }
  if (listContentOf(line, true) !== null) {
    return 'ordered';
  }
  return 'paragraph';
}

// ---------------------------------------------------------------- 行内扫描

/** 造一个 span：只写成立的标志键（缺席即普通文本，页面与测试都按此读）。 */
function makeSpan(text: string, bold: boolean, italic: boolean, code: boolean, url: string | undefined): RenderSpan {
  const span: RenderSpan = { text: text };
  if (bold) {
    span.bold = true;
  }
  if (italic) {
    span.italic = true;
  }
  if (code) {
    span.code = true;
  }
  if (url !== undefined) {
    span.url = url;
  }
  return span;
}

/** 链接校验：label 非空且无换行；url 已 trim、须以 http/https（大小写不敏感）开头且其后非空、无空白/控制字符。 */
function isValidLink(label: string, url: string): boolean {
  if (label.length === 0 || label.indexOf('\n') >= 0) {
    return false;
  }
  if (url.length === 0) {
    return false;
  }
  for (let index = 0; index < url.length; index++) {
    const code: number = url.charCodeAt(index);
    if (code <= 32 || code === 127) {
      return false;
    }
  }
  const lower: string = url.toLowerCase();
  if (lower.indexOf('https://') === 0) {
    return url.length > 8;
  }
  if (lower.indexOf('http://') === 0) {
    return url.length > 7;
  }
  return false;
}

/**
 * 找斜体收尾的单 `*`：双星对（`**…**`）整段跳过；收尾前一字不得为空白。
 * 返回下标；找不到回 -1（调用方把开场星按字面处理后继续扫描，不回头）。
 */
function findItalicClose(text: string, from: number): number {
  let index: number = from;
  while (index < text.length) {
    if (text.charAt(index) === '*') {
      if (text.charAt(index + 1) === '*') {
        index += 2;
        continue;
      }
      if (!isSpaceChar(text.charAt(index - 1))) {
        return index;
      }
    }
    index++;
  }
  return -1;
}

/**
 * 行内单遍扫描：code > link > bold > italic 逐位试探，其余进纯文本缓冲。
 * `allowEmphasis=false` 是强调内部的那一层（只认 code/link，标志继承）——
 * 递归至多两层，不存在嵌套爆炸。未闭合/空/空白守卫不过的标记全部字面入缓冲。
 */
function parseInline(text: string, bold: boolean, italic: boolean, allowEmphasis: boolean): RenderSpan[] {
  const spans: RenderSpan[] = [];
  let plain: string = '';
  let index: number = 0;

  const flushPlain = (): void => {
    if (plain.length > 0) {
      spans.push(makeSpan(plain, bold, italic, false, undefined));
      plain = '';
    }
  };
  const appendSpans = (inner: RenderSpan[]): void => {
    for (let k = 0; k < inner.length; k++) {
      spans.push(inner[k]);
    }
  };

  while (index < text.length) {
    const ch: string = text.charAt(index);

    // —— 代码（最高优先级）：内容字面，须同行非空；双反引不作围栏语义，原样退化。
    if (ch === '`') {
      const close: number = text.indexOf('`', index + 1);
      if (close > index + 1) {
        const content: string = text.slice(index + 1, close);
        if (content.indexOf('\n') < 0) {
          flushPlain();
          spans.push(makeSpan(content, bold, italic, true, undefined));
          index = close + 1;
          continue;
        }
      }
      plain += '`';
      index++;
      continue;
    }

    // —— 链接：[label](url) 形状对上但校验不过 → 整段字面（不半截重解析其内）；
    //    形状对不上 → 只把 `[` 当字面，后文照常扫。
    if (ch === '[') {
      const labelEnd: number = text.indexOf(']', index + 1);
      if (labelEnd >= 0 && text.charAt(labelEnd + 1) === '(') {
        const urlEnd: number = text.indexOf(')', labelEnd + 2);
        if (urlEnd >= 0) {
          const label: string = text.slice(index + 1, labelEnd);
          const url: string = text.slice(labelEnd + 2, urlEnd).trim();
          if (isValidLink(label, url)) {
            flushPlain();
            spans.push(makeSpan(label, bold, italic, false, url));
          } else {
            plain += text.slice(index, urlEnd + 1);
          }
          index = urlEnd + 1;
          continue;
        }
      }
      plain += '[';
      index++;
      continue;
    }

    // —— 强调（只外层认）：粗先于斜；开场后须非空白字、收尾前须非空白字、内容须有非空白。
    if (allowEmphasis && ch === '*') {
      if (text.charAt(index + 1) === '*') {
        const start: number = index + 2;
        if (start < text.length && !isSpaceChar(text.charAt(start))) {
          const close: number = text.indexOf('**', start);
          if (close > start && !isSpaceChar(text.charAt(close - 1))) {
            const content: string = text.slice(start, close);
            if (content.trim().length > 0) {
              flushPlain();
              appendSpans(parseInline(content, true, italic, false));
              index = close + 2;
              continue;
            }
          }
        }
        plain += '**';
        index += 2;
        continue;
      }
      const start: number = index + 1;
      if (start < text.length && !isSpaceChar(text.charAt(start))) {
        const close: number = findItalicClose(text, start);
        if (close > start) {
          const content: string = text.slice(start, close);
          if (content.trim().length > 0) {
            flushPlain();
            appendSpans(parseInline(content, bold, true, false));
            index = close + 1;
            continue;
          }
        }
      }
      plain += '*';
      index++;
      continue;
    }

    plain += ch;
    index++;
  }
  flushPlain();
  return spans;
}

/** 每块 span 上限：前段保样式，超限尾折成单个无样式 span（字符不丢）。 */
function capSpans(spans: RenderSpan[]): RenderSpan[] {
  if (spans.length <= CHAT_RENDER_MAX_SPANS_PER_BLOCK) {
    return spans;
  }
  const kept: RenderSpan[] = spans.slice(0, CHAT_RENDER_MAX_SPANS_PER_BLOCK);
  let tail: string = '';
  for (let index = CHAT_RENDER_MAX_SPANS_PER_BLOCK; index < spans.length; index++) {
    tail += spans[index].text;
  }
  if (tail.length > 0) {
    kept.push({ text: tail });
  }
  return kept;
}

/** 一段行内文本的完整解析（外层入口 + span 上限）。 */
function parseInlineFull(text: string): RenderSpan[] {
  return capSpans(parseInline(text, false, false, true));
}

// ---------------------------------------------------------------- 主入口

/**
 * 已过滤的助手正文 → 渲染块（纯函数、确定性、绝不抛）。
 *
 * 输入须是 `toMessages()` 之后的字面文本（它不做任何过滤，也不读任何事件字段）；
 * 空/纯空白 → `[]`；非字符串（越界调用）→ `[]`。CRLF/CR 先归一成 LF。
 * 超上限的回落与切分口径全部在文件头钉死，且由常量可测。
 */
export function parseAssistantText(text: string): RenderBlock[] {
  if (typeof text !== 'string' || text.length === 0) {
    return [];
  }
  const normalized: string = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.length === 0) {
    return [];
  }
  if (normalized.length > CHAT_RENDER_MAX_INPUT_CHARS) {
    // 超限回落：整段当纯文本（前 20000 字），不再有任何样式解析——保内容、不保样式。
    return [{
      type: 'paragraph',
      spans: [{ text: normalized.slice(0, CHAT_RENDER_MAX_INPUT_CHARS) }]
    }];
  }

  const lines: string[] = normalized.split('\n');
  const blocks: RenderBlock[] = [];
  let index: number = 0;

  while (index < lines.length) {
    if (isBlankLine(lines[index])) {
      index++;
      continue;
    }
    // 块数闸：前 199 块正常解析；再有内容就把剩余全部并进最后一块原文段落。
    if (blocks.length >= CHAT_RENDER_MAX_BLOCKS - 1) {
      const rest: string = lines.slice(index).join('\n').trim();
      if (rest.length > 0) {
        blocks.push({ type: 'paragraph', spans: [{ text: rest }] });
      }
      break;
    }

    const kind: LineKind = blockKindOf(lines[index]);

    if (kind === 'fence') {
      const lang: string | undefined = fenceLangOf(lines[index]);
      const codeLines: string[] = [];
      index++;
      while (index < lines.length && !isClosingFence(lines[index])) {
        codeLines.push(lines[index]);
        index++;
      }
      if (index < lines.length) {
        index++; // 吃掉收尾围栏；吃到尾（未闭合）则代码取到输入尾。
      }
      const block: CodeBlock = { type: 'codeBlock', text: codeLines.join('\n') };
      if (lang !== undefined) {
        block.lang = lang;
      }
      blocks.push(block);
      continue;
    }

    if (kind === 'heading') {
      const parts: HeadingParts | null = headingOf(lines[index]);
      if (parts !== null) {
        blocks.push({ type: 'heading', level: parts.level, spans: parseInlineFull(parts.content) });
      }
      index++;
      continue;
    }

    if (kind === 'quote') {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const content: string | null = quoteContentOf(lines[index]);
        if (content === null) {
          break;
        }
        quoteLines.push(content);
        index++;
      }
      const joined: string = quoteLines.join('\n').trim();
      if (joined.length > 0) {
        blocks.push({ type: 'blockquote', spans: parseInlineFull(joined) });
      }
      continue;
    }

    if (kind === 'unordered' || kind === 'ordered') {
      const ordered: boolean = kind === 'ordered';
      const items: RenderSpan[][] = [];
      while (index < lines.length && items.length < CHAT_RENDER_MAX_LIST_ITEMS) {
        const content: string | null = listContentOf(lines[index], ordered);
        if (content === null) {
          break;
        }
        items.push(parseInlineFull(content));
        index++;
      }
      // 条目上限切块：这一表满 100 就散会，余下条目在下一轮另起一张同类表（不丢条目）。
      if (ordered) {
        blocks.push({ type: 'orderedList', items: items });
      } else {
        blocks.push({ type: 'unorderedList', items: items });
      }
      continue;
    }

    // 段落：连收非空白行，任一特殊块行（标题/列表/引用/围栏）即打断在它之前。
    const parts: string[] = [];
    while (index < lines.length) {
      if (isBlankLine(lines[index])) {
        break;
      }
      if (parts.length > 0 && blockKindOf(lines[index]) !== 'paragraph') {
        break;
      }
      parts.push(lines[index].trim());
      index++;
    }
    const joined: string = parts.join('\n');
    if (joined.trim().length > 0) {
      blocks.push({ type: 'paragraph', spans: parseInlineFull(joined) });
    }
  }
  return blocks;
}
