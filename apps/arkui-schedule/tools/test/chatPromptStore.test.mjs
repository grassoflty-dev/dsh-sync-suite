// b52 / mod-app-chat-composer：平板「写」通道的契约守卫（只读源码，不跑 ArkTS）。
//
// ArkTS 在 Node 里跑不起来，所以本文件照既有 source-guard 的做法：`readFileSync` 读三个 `.ets`，
// 去掉注释行，用 `between()` 按函数边界截取，逐条钉住「谁拿哪把锁、成功判据是哪一次回读、
// 待恢复记录住在哪里、什么时候才出队」这些**纯文本可判定**的事实。
// 行为正确性（真正的 rename / 回读 / reconcile 循环）由 Designer 的合并 ArkTS 构建与真机验证，
// 不在本文件的声称范围内 → `unverified`。
//
// 前置：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatPromptStore.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

const APP = new URL('../../', import.meta.url);

/** 读相对 `apps/arkui-schedule/` 的源码。 */
function readSource(relativePath) {
  return readFileSync(new URL(relativePath, APP), 'utf8');
}

const PROMPT_STORE_SRC = readSource('entry/src/main/ets/services/chatPromptStore.ets');
const JOURNAL_STORE_SRC = readSource('entry/src/main/ets/services/promptJournalStore.ets');
const SYNC_STORE_SRC = readSource('entry/src/main/ets/services/syncProtocolStore.ets');

/** 只留可执行代码行（注释里描述纪律的否定句不是入口）。 */
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*\*)/;
function codeOf(source) {
  return source
    .split('\n')
    .filter((line) => !COMMENT_LINE.test(line))
    .join('\n');
}

const PROMPT_STORE = codeOf(PROMPT_STORE_SRC);
const JOURNAL_STORE = codeOf(JOURNAL_STORE_SRC);
const SYNC_STORE = codeOf(SYNC_STORE_SRC);

/** 截取两个锚点之间的源码（左闭右开）；锚点必须存在，否则断言失败而不是静默返回空串。 */
function between(source, startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  assert.ok(start >= 0, `找不到起点锚：${startAnchor}`);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  assert.ok(end > start, `找不到终点锚：${endAnchor}`);
  return source.slice(start, end);
}

/** 某个字面量出现的次数（用来钉「恰好一处」这类要求）。 */
function countOf(source, needle) {
  let count = 0;
  let at = source.indexOf(needle);
  while (at >= 0) {
    count += 1;
    at = source.indexOf(needle, at + needle.length);
  }
  return count;
}

// ---------------------------------------------------------------- 源码结构分析（E 组：互相导入的环）
//
// 「跨模块引用只许在函数体内」不能靠关键字 grep：注释里就写着这条纪律（`chatPromptStore.ets:38`、
// `syncProtocolStore.ets:62`），grep 命中的第一处永远是那句注释。所以这里做真结构判定：
// 先把注释掩码成等长空格（偏移量可回映射到原文件行号），再用花括号配对把类体拆成**成员**，
// 每个成员判成「方法」（有函数体，初始化期不执行）或「字段」（对象 / 箭头初始化，构造期就执行），
// 最后逐个引用问一句「你落在哪个成员里、是不是落在它的函数体里」。

/** `/` 紧跟在这些字符后面时按正则字面量开头读，否则按除号读。 */
const REGEX_PREFIX = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);

/** 跳过一段引号字符串，返回收尾引号之后的下标。 */
function skipQuoted(source, from) {
  const quote = source[from];
  let index = from + 1;
  while (index < source.length && source[index] !== quote) {
    index += source[index] === '\\' ? 2 : 1;
  }
  return index + 1;
}

/** 跳过一段模板字面量（含 `${…}` 插值里的字符串与嵌套模板），返回收尾反引号之后的下标。 */
function skipTemplate(source, from) {
  let index = from + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '`') {
      return index + 1;
    }
    if (char === '$' && source[index + 1] === '{') {
      index += 2;
      let depth = 1;
      while (index < source.length && depth > 0) {
        const inner = source[index];
        if (inner === "'" || inner === '"') {
          index = skipQuoted(source, index);
          continue;
        }
        if (inner === '`') {
          index = skipTemplate(source, index);
          continue;
        }
        if (inner === '{') {
          depth += 1;
        } else if (inner === '}') {
          depth -= 1;
        }
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return source.length;
}

/** 跳过一个正则字面量（含 `[...]` 字符类），返回收尾 `/` 之后的下标。 */
function skipRegex(source, from) {
  let index = from + 1;
  let inClass = false;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '\n') {
      return index;
    }
    if (char === '[') {
      inClass = true;
    } else if (char === ']') {
      inClass = false;
    } else if (char === '/' && !inClass) {
      return index + 1;
    }
    index += 1;
  }
  return source.length;
}

/**
 * 词法掩码：注释逐字节换成空格（换行保留、长度不变 ⇒ 偏移量就是原文件偏移量），
 * 字符串 / 模板 / 正则内部原样保留；`codeMask[i] === 0` 表示该位置不是结构代码。
 */
function lexSource(source) {
  const chars = source.split('');
  const codeMask = new Uint8Array(source.length);
  let previous = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '/' && source[index + 1] === '/') {
      while (index < source.length && source[index] !== '\n') {
        chars[index] = ' ';
        index += 1;
      }
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      const stop = close < 0 ? source.length : close + 2;
      while (index < stop) {
        if (source[index] !== '\n') {
          chars[index] = ' ';
        }
        index += 1;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipQuoted(source, index);
      previous = char;
      continue;
    }
    if (char === '`') {
      index = skipTemplate(source, index);
      previous = '`';
      continue;
    }
    if (char === '/' && (previous === '' || REGEX_PREFIX.has(previous))) {
      index = skipRegex(source, index);
      previous = '/';
      continue;
    }
    codeMask[index] = 1;
    if (!/\s/.test(char)) {
      previous = char;
    }
    index += 1;
  }
  return { text: chars.join(''), codeMask };
}

/** 结构括号配对（跳过注释 / 字符串 / 正则内部）：开括号下标 → 闭括号下标。 */
function bracePairsOf(lexed) {
  const open = new Map();
  const close = new Map();
  const stack = [];
  for (let index = 0; index < lexed.text.length; index += 1) {
    if (lexed.codeMask[index] === 0) {
      continue;
    }
    const char = lexed.text[index];
    if (char === '{' || char === '(' || char === '[') {
      stack.push(index);
      continue;
    }
    if (char === '}' || char === ')' || char === ']') {
      const start = stack.pop();
      if (start === undefined) {
        continue;
      }
      open.set(start, index);
      close.set(index, start);
    }
  }
  return { open, close };
}

/** `class <name> { … }` 的类体区间（不含两侧花括号）；找不到就断言失败，绝不静默返回空区间。 */
function classSpanOf(lexed, pairs, className) {
  const match = new RegExp(`\\bclass\\s+${className}\\b`).exec(lexed.text);
  assert.ok(match !== null, `找不到类声明：${className}`);
  const openAt = lexed.text.indexOf('{', match.index);
  assert.ok(openAt > match.index, `类声明后面没有花括号：${className}`);
  const closeAt = pairs.open.get(openAt);
  assert.ok(typeof closeAt === 'number' && closeAt > openAt, `类体没有配对的花括号：${className}`);
  return { start: openAt, end: closeAt };
}

/** 成员签名里有没有「顶层赋值」的 `=`（`==` / `=>` / `<=` / `>=` / `!=` 不算）。 */
function hasAssignAtDepthZero(head) {
  let depth = 0;
  for (let index = 0; index < head.length; index += 1) {
    const char = head[index];
    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
      continue;
    }
    if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      continue;
    }
    if (char !== '=' || depth !== 0) {
      continue;
    }
    const next = head[index + 1];
    if (next === '=' || next === '>') {
      index += 1;
      continue;
    }
    const before = head[index - 1];
    if (before === '=' || before === '<' || before === '>' || before === '!') {
      continue;
    }
    return true;
  }
  return false;
}

/** 成员名字（方法名 / 字段名），只用于把违规点指名到人。 */
function memberNameOf(head, kind) {
  if (kind === 'method') {
    const matches = [...head.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)];
    return matches.length > 0 ? matches[matches.length - 1][1] : '?';
  }
  const named = /(?:private|public|protected|readonly|static)\s+([A-Za-z_$][\w$]*)/.exec(head);
  if (named !== null) {
    return named[1];
  }
  const first = /^\s*([A-Za-z_$][\w$]*)/.exec(head);
  return first !== null ? first[1] : '?';
}

/**
 * 类体成员分解：`kind: 'method'` = 有函数体的成员（初始化期不执行，可以取对端的值）；
 * `kind: 'field'` = 字段声明（含对象字面量 / 箭头函数初始化，构造期就执行，绝不许取对端的值）。
 * 方法的整个函数体被跳过，所以方法内部的 `{` / `}` 不会被误认成成员。
 */
function membersOf(lexed, pairs, span) {
  const { text, codeMask } = lexed;
  const members = [];
  let index = span.start + 1;
  while (index < span.end) {
    if (codeMask[index] === 0 || /\s/.test(text[index]) || text[index] === ';' || text[index] === ',') {
      index += 1;
      continue;
    }
    const start = index;
    let depth = 0;
    let bodyAt = -1;
    let stopAt = -1;
    while (index < span.end) {
      if (codeMask[index] === 0) {
        index += 1;
        continue;
      }
      const char = text[index];
      if (char === '(' || char === '[') {
        depth += 1;
        index += 1;
        continue;
      }
      if (char === ')' || char === ']') {
        depth -= 1;
        index += 1;
        continue;
      }
      if (char === '{') {
        if (depth === 0) {
          bodyAt = index;
          break;
        }
        depth += 1;
        index += 1;
        continue;
      }
      if (char === '}') {
        if (depth === 0) {
          stopAt = index;
          break;
        }
        depth -= 1;
        index += 1;
        continue;
      }
      if (char === ';' && depth === 0) {
        stopAt = index;
        break;
      }
      index += 1;
    }
    const head = text.slice(start, bodyAt >= 0 ? bodyAt : (stopAt >= 0 ? stopAt : span.end));
    const fieldShaped = /=>\s*$/.test(head) || hasAssignAtDepthZero(head);
    const kind = fieldShaped || bodyAt < 0 ? 'field' : 'method';
    let end = stopAt >= 0 ? stopAt : span.end;
    let bodyStart = -1;
    let bodyEnd = -1;
    if (bodyAt >= 0) {
      const closeAt = pairs.open.get(bodyAt);
      bodyStart = bodyAt;
      bodyEnd = typeof closeAt === 'number' ? closeAt : span.end;
      if (kind === 'method') {
        end = bodyEnd;
        index = bodyEnd + 1;
      } else {
        // 字段的初始化表达式可能是箭头函数体 / 对象字面量：成员要到随后的 `;` 才结束。
        let after = bodyEnd + 1;
        while (after < span.end && !(codeMask[after] === 1 && text[after] === ';')) {
          after += 1;
        }
        end = Math.min(after, span.end);
        index = after + 1;
      }
    } else {
      index = stopAt + 1;
    }
    members.push({ kind, start, end, bodyStart, bodyEnd, name: memberNameOf(head, kind) });
  }
  return members;
}

/** 每一句 `import … ;` 的区间：import 语句里的名字是「导入」，不是「引用」。 */
function importSpansOf(lexed) {
  const spans = [];
  for (const match of lexed.text.matchAll(/\bimport\b/g)) {
    if (lexed.codeMask[match.index] === 0) {
      continue;
    }
    const semi = lexed.text.indexOf(';', match.index);
    spans.push({ start: match.index, end: semi < 0 ? lexed.text.length : semi });
  }
  return spans;
}

/** 模块顶层 `function … { }` 的函数体区间（顶层函数体内的引用同样落在函数内）。 */
function moduleFunctionBodiesOf(lexed, pairs) {
  const bodies = [];
  for (const match of lexed.text.matchAll(/\bfunction\b/g)) {
    if (lexed.codeMask[match.index] === 0) {
      continue;
    }
    const openAt = lexed.text.indexOf('{', match.index);
    const closeAt = openAt >= 0 ? pairs.open.get(openAt) : undefined;
    if (typeof closeAt === 'number' && closeAt > openAt) {
      bodies.push({ start: openAt, end: closeAt });
    }
  }
  return bodies;
}

/** 偏移量 → 1 基行号（掩码等长，所以这就是原文件行号）。 */
function lineOf(text, at) {
  let line = 1;
  for (let index = 0; index < at; index += 1) {
    if (text[index] === '\n') {
      line += 1;
    }
  }
  return line;
}

/**
 * 跨模块引用的位置判定。合格位置只有两种：类**方法体**内、模块顶层**函数体**内。
 * 违规：字段初始化区（类体开头 → 第一个方法体之间，或任意字段成员）、模块顶层、方法签名。
 * 返回值里的 `refs` 逐处记录（含所在方法名，`null` = 不合格位置），`violations` 只记不合格的那些。
 */
function crossReferenceReport(source, className, identifier) {
  const lexed = lexSource(source);
  const pairs = bracePairsOf(lexed);
  const span = classSpanOf(lexed, pairs, className);
  const members = membersOf(lexed, pairs, span);
  const importSpans = importSpansOf(lexed);
  const moduleBodies = moduleFunctionBodiesOf(lexed, pairs);
  const firstMethod = members.find((member) => member.kind === 'method');
  const fieldRegionEnd = firstMethod === undefined ? span.end : firstMethod.bodyStart;
  const refs = [];
  const violations = [];
  for (const match of lexed.text.matchAll(new RegExp(`\\b${identifier}\\b`, 'g'))) {
    const at = match.index;
    if (lexed.codeMask[at] === 0) {
      continue;
    }
    if (importSpans.some((item) => at >= item.start && at <= item.end)) {
      continue;
    }
    const line = lineOf(lexed.text, at);
    if (at >= span.start && at <= fieldRegionEnd) {
      refs.push({ at, line, method: null });
      violations.push({ at, line, where: '字段初始化区（类体开头 → 第一个方法体之间）' });
      continue;
    }
    const member = members.find((item) => at > item.start && at <= item.end) || null;
    if (member !== null && member.kind === 'method' && at > member.bodyStart && at < member.bodyEnd) {
      refs.push({ at, line, method: member.name });
      continue;
    }
    if (moduleBodies.some((body) => at > body.start && at < body.end)) {
      refs.push({ at, line, method: 'function' });
      continue;
    }
    refs.push({ at, line, method: null });
    if (member === null) {
      violations.push({ at, line, where: '模块顶层' });
    } else if (member.kind === 'method') {
      violations.push({ at, line, where: `方法 ${member.name} 的签名（不在函数体内）` });
    } else {
      violations.push({ at, line, where: `字段 ${member.name} 的初始化表达式` });
    }
  }
  return { refs, violations, fieldRegionEnd, members, span };
}

// ---------------------------------------------------------------- 三个真实函数体（锚点即契约）

/** `send()` 的整段（单飞 / 校验 / 提交锁 / 触发周期 / finally）。 */
const SEND = between(
  PROMPT_STORE,
  'async send(sessionId: string, text: string): Promise<ChatPromptSendOutcome> {',
  'async reconcile(): Promise<PromptReconcileOutcome> {'
);

/** `send()` 里那段提交锁（`withWriteLock` 的回调体）。 */
const SEND_LOCK = between(SEND, 'bridgeGitRunner.withWriteLock(', 'if (outcome.ok) {');

/** 真正的写盘助手（tmp → 回读 → rename → 终态回读）。 */
const WRITER = between(
  PROMPT_STORE,
  'private writePromptFile(path: string, text: string, tag: string): boolean {',
  'private freshId(dir: string): string {'
);

/** 失败路径的删除助手（全文件唯一的 `unlinkSync` 在它里面）。 */
const REMOVER = between(PROMPT_STORE, 'private removeFileQuietly(path: string): void {', 'private writePromptFile(');

/** 待恢复记录的写入口（append）。 */
const APPEND = between(
  JOURNAL_STORE,
  'append(filesDir: string, entry: PromptJournalEntry): string {',
  'load(filesDir: string): PromptJournalEntry[] {'
);

/** reconcile 的本体（恢复 / 出队）。 */
const RECONCILE_ONCE = between(JOURNAL_STORE, 'private async reconcileOnce(', 'private async readRemote(');

/** 恢复一条消息（字节相同就不写）。 */
const RESTORE_ONE = between(JOURNAL_STORE, 'private restoreOne(', 'private fileExists(');

/** 记录文件的原子写（tmp → 回读 → rename → 终态回读）。 */
const WRITE_ATOMIC = between(JOURNAL_STORE, 'private writeTextAtomic(', 'private ensureParentDir(');

/** 记录路径与仓库根的拼法（记录必须在仓库之外）。 */
const JOURNAL_PATH = between(JOURNAL_STORE, 'journalPath(filesDir: string): string {', 'repoRoot(filesDir: string): string {');

/** 本会话条数（只数这个会话，不数全仓）。 */
const JOURNAL_PENDING = between(
  JOURNAL_STORE,
  'pendingCountFor(filesDir: string, sessionId: string): number {',
  'async reconcile('
);

/** 周期入口的转发（store 门面）。 */
const STORE_PENDING = between(PROMPT_STORE, 'pendingCountFor(sessionId: string): number {', 'private async kickCycle(');

/** 写者门面的 reconcile（把 showMain 作为 reader 注入记录层）。 */
const STORE_RECONCILE = between(
  PROMPT_STORE,
  'async reconcile(): Promise<PromptReconcileOutcome> {',
  'pendingCountFor(sessionId: string): number {'
);

/** 周期里的那一句调用（声明记录之后、周期主体之前）。 */
const SYNC_CYCLE_TOP = between(
  SYNC_STORE,
  'async runConfiguredCycle(ctx?: SyncCycleContext): Promise<CycleResult | null> {',
  'if (this.runner === null'
);

/** 周期入口新增的私有方法。 */
const SYNC_PROMPT_RECONCILE = between(
  SYNC_STORE,
  'private async reconcilePromptJournals(): Promise<void> {',
  'private async runWiredCycle()'
);

// ---------------------------------------------------------------- 共用钉集（负控也走这一套）

/**
 * 一次发送的**核心写法钉**：真源码必须全过；负控（修前样本）必须在这里失败。
 *
 * 顺序（这是本批最重要的一条）：单飞闸先上，再取提交锁；锁恰好一处；finally 一定清闸。
 */
function assertSendCorePins(sendCode) {
  assert.equal(countOf(sendCode, 'bridgeGitRunner.withWriteLock('), 1,
    '一次发送必须恰好取一次 bridgeGitRunner.withWriteLock（与 hideChat / declare / 周期同一把）');
  assert.equal(countOf(sendCode, 'this.inFlight = true;'), 1, '单飞闸只许置一次');
  assert.ok(sendCode.indexOf('this.inFlight = true;') < sendCode.indexOf('bridgeGitRunner.withWriteLock('),
    '单飞闸必须在取提交锁之前上（双击不得铸出两个 id）');
  assert.match(sendCode, /finally\s*\{\s*this\.inFlight = false;/,
    '单飞闸必须在 finally 里清（失败路径也要恢复可发送）');
}

describe('A. chatPromptStore：写者（锁 / 单飞 / 成功判据 / 不报假成功）', () => {
  test('CPS-01 单飞闸：先上闸、再取锁、finally 清闸；连点返回 typed 忙碌原因', () => {
    assert.match(PROMPT_STORE, /private inFlight: boolean = false;/, '单飞闸字段必须叫 inFlight（与声明写者同名）');
    assert.match(SEND, /if \(this\.inFlight\) \{\s*return \{ ok: false, id: '', reason: REASON_BUSY \};/,
      '第二次进入必须直接返回忙碌原因，零写入');
    assert.match(PROMPT_STORE, /const REASON_BUSY: string = '[^']+';/, '忙碌原因必须是本层唯一的常量');
    assertSendCorePins(SEND);
  });

  test('CPS-02 提交锁：全文件恰好一处，且在 send 里包住「写文件 + 记记录 + 触发周期」', () => {
    assert.equal(countOf(PROMPT_STORE, 'withWriteLock('), 1, '提交锁只许在 send 里出现一处');
    assert.ok(SEND_LOCK.indexOf('this.writePrompt(sessionId, text)') >= 0, '写盘必须在锁内');
    assert.ok(SEND_LOCK.indexOf('this.remember(sessionId, written.id)') >= 0,
      '待恢复记录也必须在锁内写（文件与记录同一把锁）');
    assert.ok(SEND.indexOf('void this.kickCycle();') > SEND.indexOf('bridgeGitRunner.withWriteLock('),
      '触发周期必须在锁之后（fire-and-forget），不能在锁里等网络');
    assert.equal(countOf(SEND, 'void this.kickCycle();'), 1, '周期只触发一次');
  });

  test('CPS-03 两道闸在锁之前：tab 会话 → 正文 → 锁；两句原因来自模型，没有本地副本', () => {
    assert.ok(SEND.indexOf('isChatSessionId(sessionId)') >= 0, '必须校验 tab- 会话');
    assert.ok(SEND.indexOf('isChatSessionId(sessionId)') < SEND.indexOf('bridgeGitRunner.withWriteLock('),
      '会话闸必须在取锁之前');
    assert.ok(SEND.indexOf('textProblem(text)') < SEND.indexOf('bridgeGitRunner.withWriteLock('),
      '正文闸必须在取锁之前（拒绝就是拒绝，不拿锁）');
    assert.match(SEND, /reason: COMPOSER_NOT_TAB_REASON/, '不是 tab 会话时用模型的冻结句子');
    assert.match(SEND, /reason: textReasonOf\(problem\)/, '正文问题必须映射成模型里的句子');
    assert.match(PROMPT_STORE, /from '\.\.\/model\/chatComposer'/, '原因句子只能来自 chatComposer 模型');
    assert.equal(PROMPT_STORE_SRC.includes('这条会话不是在平板上创建的'), false, '不许复制 COMPOSER_NOT_TAB_REASON 的字面量');
    assert.equal(PROMPT_STORE_SRC.includes('消息没有写成功，本机没有留下任何东西'), false,
      '不许复制 COMPOSER_WRITE_FAILED_REASON 的字面量');
  });

  test('CPS-04 写盘助手的字面顺序：openSync → tmp 回读 → renameSync → 终态回读', () => {
    const openAt = WRITER.indexOf('fs.openSync(tmp');
    const tmpReadAt = WRITER.indexOf('this.readTextEquals(tmp, text)');
    const renameAt = WRITER.indexOf('fs.renameSync(tmp, path)');
    const finalReadAt = WRITER.indexOf('this.readTextEquals(path, text)');
    assert.ok(openAt >= 0, '写助手必须自己 openSync 一个 tmp');
    assert.ok(openAt < tmpReadAt, 'tmp 写完之后必须先回读 tmp');
    assert.ok(tmpReadAt < renameAt, 'tmp 回读通过之后才 rename');
    assert.ok(renameAt < finalReadAt, 'rename 之后必须再回读一次正式文件（成功判据是这一次）');
    assert.match(WRITER, /return true;/, '终态回读通过才返回成功');
  });

  test('CPS-05 成功路径不删文件：全文件唯一 unlinkSync 只在删除助手里，正式文件只在终态失败支被删', () => {
    assert.equal(countOf(PROMPT_STORE, 'unlinkSync'), 1, '全文件只有一处 unlinkSync');
    assert.match(REMOVER, /fs\.unlinkSync\(path\);/, '唯一那处 unlinkSync 必须在 removeFileQuietly 里');
    assert.equal(WRITER.includes('unlinkSync'), false, '写助手不直接删文件（删除走助手）');
    assert.equal(countOf(WRITER, 'removeFileQuietly(path)'), 1, '正式文件只许在一个分支里被删');
    assert.match(WRITER, /if \(!this\.readTextEquals\(path, text\)\) \{\s*this\.removeFileQuietly\(path\);\s*return false;\s*\}\s*return true;/,
      '删除正式文件只能发生在终态回读失败之后，成功路径直接 return true');
    const successTail = WRITER.slice(WRITER.indexOf('return true;'));
    assert.equal(successTail.includes('removeFileQuietly'), false, '成功返回之后不许有任何删除');
  });

  test('CPS-06 待恢复记录走 filesRoot()，绝不走 repoRoot()/git-repo', () => {
    assert.match(PROMPT_STORE, /promptJournalStore\.append\(this\.filesRoot\(\), entry\)/,
      '记录必须写在 <filesDir> 根目录（仓库之外）');
    assert.equal(PROMPT_STORE.includes('append(this.repoRoot()'), false, '绝不能用仓库根拼记录路径');
    assert.ok(JOURNAL_PATH.indexOf('${dir}/${PROMPT_JOURNAL_FILE_NAME}') >= 0, '记录路径 = <filesDir>/<记录文件名>');
    assert.equal(JOURNAL_PATH.includes('REPO_DIR_NAME'), false, '记录路径不得包含 git-repo 段');
    assert.equal(JOURNAL_PATH.includes('repoRoot('), false, '记录路径不得从仓库根方法拼出来');
    assert.equal(countOf(JOURNAL_STORE, 'chat-prompts-pending.json'), 0, '记录文件名只能来自模型常量（不复制字面量）');
  });

  test('CPS-07 本条数只数这个会话：走模型的 pendingCountFor，全仓 / 目录扫描一次都不做', () => {
    assert.match(JOURNAL_STORE, /pendingCountFor as pendingCountInJournal/, '必须复用模型的计数函数');
    assert.match(JOURNAL_PENDING, /pendingCountInJournal\(this\.load\(filesDir\), sessionId\)/,
      '计数必须带上 sessionId（不是全仓总数）');
    assert.match(STORE_PENDING, /promptJournalStore\.pendingCountFor\(this\.filesRoot\(\), sessionId\)/,
      '门面必须把这个 sessionId 原样传给记录层');
    assert.equal(STORE_PENDING.includes('PROMPT_DIR'), false, '不许扫描 chat-prompts 目录来数');
    assert.equal(STORE_PENDING.includes('readdirSync'), false, '不许列目录');
    assert.match(JOURNAL_PENDING, /catch \(error\) \{\s*return 0;/, '读不出来就是 0（绝不显示别人的条数）');
  });
});

describe('B. promptJournalStore：出队只看「真的在仓库里」，恢复 / 剪除永不抛', () => {
  test('CPS-08 出队判据：reader(showMain) 的字节与重建字节逐字节相等才剪；绝不看工作副本存在', () => {
    assert.ok(RECONCILE_ONCE.indexOf('readRemote(reader, relPath)') >= 0, '必须先读共享仓库里那份字节');
    assert.ok(RECONCILE_ONCE.indexOf('isPromptInSharedRepo(remote, canonical)') >
      RECONCILE_ONCE.indexOf('readRemote(reader, relPath)'), '判据读的是远端字节');
    assert.ok(RECONCILE_ONCE.indexOf('restoreOne(') > RECONCILE_ONCE.indexOf('isPromptInSharedRepo('),
      '证明不了才走恢复（先剪、后恢复，顺序固定）');
    const pruneBlock = between(RECONCILE_ONCE, 'if (isPromptInSharedRepo(remote, canonical)) {', 'const state: number');
    assert.equal(pruneBlock.includes('fileExists'), false, '出队不得以「工作副本里有这个文件」为判据');
    assert.match(STORE_RECONCILE, /bridgeGitRunner\.showMain\(relPath\)/, 'reader 必须是 showMain（origin/main）');
    assert.match(STORE_RECONCILE, /promptJournalStore\.reconcile\(\s*this\.filesRoot\(\),/, '门面注入 filesRoot 与 showMain');
  });

  test('CPS-09 reader 抛错只影响那一条：逐条 try/catch 收敛成 null，循环继续、周期不失败', () => {
    const readRemote = between(JOURNAL_STORE, 'private async readRemote(', 'private restoreOne(');
    assert.match(readRemote, /try \{/, 'reader 必须被 try 包住');
    assert.match(readRemote, /catch \(error\) \{\s*return null;/, 'reader 抛错 ⇒ 证明不了（null），不是失败');
    assert.ok(RECONCILE_ONCE.indexOf('await this.readRemote(') >= 0, '必须逐条 await，不批量抛');
    assert.ok(RECONCILE_ONCE.indexOf('continue;') >= 0, '证明不了的条目要继续下一条');
    assert.equal(countOf(JOURNAL_STORE, 'throw '), 0, '记录层一次都不抛');
    assert.match(JOURNAL_STORE, /catch \(error\) \{\s*return \{ restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_RESTORE_FAILED \};/,
      'reconcile 的兜底必须收敛成 typed 结果');
  });

  test('CPS-10 没有 TTL / 条数上限 / 时间剪除：记录层不读时钟', () => {
    assert.equal(countOf(JOURNAL_STORE_SRC, 'Date.now'), 0, 'promptJournalStore 不得出现 Date.now（连注释里也不该有）');
    assert.equal(JOURNAL_STORE.includes('setTimeout'), false, '记录层不设定时器');
    assert.match(JOURNAL_STORE_SRC, /没有 TTL、没有条数上限、没有按时间剪除/, '纪律必须写在头注释里');
    assert.equal(RECONCILE_ONCE.includes('MAX_'), false, '没有条数上限分支');
    assert.equal(JOURNAL_STORE.includes('createdAt <'), false, '没有按时间比较的剪除判据');
  });

  test('CPS-11 恢复：字节相同一个字节都不写；不同 / 缺失才原子重写并终态回读', () => {
    assert.ok(RESTORE_ONE.indexOf('existing === canonical') >= 0, '字节比较在最前');
    assert.ok(RESTORE_ONE.indexOf('existing === canonical') < RESTORE_ONE.indexOf('ensureParentDir('),
      '相同就早退，不建目录、不写盘');
    assert.ok(RESTORE_ONE.indexOf('ensureParentDir(') < RESTORE_ONE.indexOf('writeTextAtomic(path, canonical, tag)'),
      '不同 / 缺失才写');
    assert.match(RESTORE_ONE, /return RESTORE_UNCHANGED;/, '相同 ⇒ UNCHANGED（不计入 restored）');
    assert.match(RESTORE_ONE, /return RESTORE_WRITTEN;/, '写完 ⇒ WRITTEN（计入 restored）');
    assert.match(RESTORE_ONE, /return RESTORE_FAILED;/, '写不出来 ⇒ FAILED（记录保留）');
    assert.equal(RESTORE_ONE.includes('unlinkSync'), false, '恢复路径不删任何东西');
  });

  test('CPS-12 记录重写：先读后写、坏记录原样保留、tmp 后缀不依赖时钟', () => {
    assert.ok(APPEND.indexOf('upsertPromptJournalEntry(current, entry)') >= 0, '追加必须走模型的 upsert');
    assert.ok(APPEND.indexOf('if (before === after)') >= 0, '字节不变必须零写入');
    assert.ok(APPEND.indexOf('if (before === after)') < APPEND.indexOf('writeTextAtomic(path, after'),
      '不变判断必须在写之前');
    assert.ok(APPEND.indexOf('PROMPT_JOURNAL_REASON_CORRUPT') < APPEND.indexOf('writeTextAtomic('),
      '读不懂的记录绝不覆盖（先返回 typed 原因）');
    assert.match(APPEND, /writeTextAtomic\(path, after, entry\.id\)/, 'tmp 后缀用这条记录的 id，不用时间戳');
    assert.match(WRITE_ATOMIC, /const tmp: string = `\$\{path\}\$\{TMP_INFIX\}\$\{tag\}`;/, 'tmp = <path>.tmp-<tag>');
    assert.match(WRITE_ATOMIC, /return this\.readTextEquals\(path, text\);/,
      '原子写的返回值就是终态回读（rename 成功不等于写成功）');
  });

  test('CPS-13 出队重写与两轮收敛：改记录 + 回读校验，失败只报 PRUNE_UNSAVED（幂等）', () => {
    const pruneRewrite = RECONCILE_ONCE.slice(RECONCILE_ONCE.indexOf('if (prunedIds.length > 0)'));
    assert.ok(pruneRewrite.indexOf('dropPromptJournalEntry(remaining, prunedIds[index])') >= 0,
      '重写必须从剩余条目重建（不手拼 JSON）');
    assert.ok(pruneRewrite.indexOf('promptJournalTextOf(remaining)') >= 0, '字节必须由模型生成');
    assert.ok(pruneRewrite.indexOf('writeTextAtomic(path, nextText, ') >= 0, '重写也要走原子写（内含终态回读）');
    assert.match(pruneRewrite, /reason = PROMPT_JOURNAL_REASON_PRUNE_UNSAVED;/,
      '重写失败只报非致命原因，下一轮再剪');
    assert.equal(pruneRewrite.includes('PROMPT_JOURNAL_REASON_PRUNE_FAILED'), false, '消息文件永不删除（删除不是本层的动作）');
    assert.equal(RECONCILE_ONCE.includes('meta.json'), false, '出队不看导出载荷（消息没有「已发布」判据）');
  });
});

describe('C. 周期接线与卫生（syncProtocolStore / 无日志 / 无 git 写动词 / 无送达词）', () => {
  test('CPS-14 runConfiguredCycle 里紧跟声明记录对齐：一句调用 + 一个私有方法，never-throw', () => {
    assert.match(SYNC_STORE, /await this\.reconcileDeclarationJournal\(\);\n\s*await this\.reconcilePromptJournals\(\);/,
      '消息记录对齐必须紧跟在声明记录对齐之后（同一句之后，不许插别的）');
    assert.ok(SYNC_CYCLE_TOP.indexOf('reconcileDeclarationJournal') >= 0, '声明记录对齐仍在周期第一句');
    assert.ok(SYNC_CYCLE_TOP.indexOf('reconcilePromptJournals') > SYNC_CYCLE_TOP.indexOf('reconcileDeclarationJournal'),
      '两句顺序固定');
    assert.equal(countOf(SYNC_STORE, 'this.reconcilePromptJournals()'), 1, '唯一调用点');
    assert.match(SYNC_STORE, /import \{ chatPromptStore \} from '\.\/chatPromptStore';/, '周期只能经门面调用');
    assert.match(SYNC_PROMPT_RECONCILE, /await chatPromptStore\.reconcile\(\);/, '方法体就是这一句');
    assert.match(SYNC_PROMPT_RECONCILE, /catch \(error\) \{/, '必须有兜底 catch');
    assert.equal(SYNC_PROMPT_RECONCILE.includes('throw '), false, '周期入口不许抛');
  });

  test('CPS-15 两个新服务零日志：没有 console.* / hilog.*', () => {
    assert.equal(countOf(PROMPT_STORE_SRC, 'console.'), 0, 'chatPromptStore 不得写日志');
    assert.equal(countOf(PROMPT_STORE_SRC, 'hilog.'), 0, 'chatPromptStore 不得写 hilog');
    assert.equal(countOf(JOURNAL_STORE_SRC, 'console.'), 0, 'promptJournalStore 不得写日志');
    assert.equal(countOf(JOURNAL_STORE_SRC, 'hilog.'), 0, 'promptJournalStore 不得写 hilog');
  });

  test('CPS-16 两个新服务没有 git 写动词：只有锁 + 只读的 showMain', () => {
    for (const [label, code] of [['chatPromptStore', PROMPT_STORE], ['promptJournalStore', JOURNAL_STORE]]) {
      assert.equal(code.includes('addPaths('), false, `${label} 不许 addPaths`);
      assert.equal(code.includes('addCommit'), false, `${label} 不许 addCommit`);
      assert.equal(code.includes('v2Git('), false, `${label} 不许直接调桥`);
      assert.equal(code.includes('.commit('), false, `${label} 不许 commit`);
      assert.equal(code.includes('resetHard('), false, `${label} 不许 resetHard`);
    }
    assert.match(PROMPT_STORE, /bridgeGitRunner\.withWriteLock\(/, '写者只拿提交锁');
    assert.match(PROMPT_STORE, /bridgeGitRunner\.showMain\(relPath\)/, '唯一的 git 读是 showMain');
  });

  test('CPS-17 写者里没有一句送达 / 审批词汇：没有回执就没有那种状态', () => {
    for (const banned of ['已送达', '发送成功', '审批', '同意', '等待电脑']) {
      assert.equal(PROMPT_STORE_SRC.includes(banned), false, `chatPromptStore 不得出现「${banned}」`);
    }
    assert.equal(JOURNAL_STORE_SRC.includes('已送达'), false, 'promptJournalStore 也不得承诺送达');
  });

  test('CPS-18 失败一律 typed、绝不抛：catch 落写失败句，成功只在终态回读之后', () => {
    assert.match(SEND, /catch \(error\) \{\s*return \{ ok: false, id: '', reason: COMPOSER_WRITE_FAILED_REASON \};/,
      'send 的兜底必须返回 typed 写失败句');
    assert.equal(countOf(SEND, 'throw '), 0, 'send 一次都不抛');
    assert.ok(countOf(SEND, "id: ''") >= 3, '每个失败分支都必须是空 id（没有铸出半条消息）');
    assert.ok(SEND.indexOf('ok: true') > SEND.indexOf('bridgeGitRunner.withWriteLock('),
      'ok:true 只能在锁内终态回读通过之后产生');
    assert.match(STORE_RECONCILE, /catch \(error\) \{\s*return \{ restored: 0, pruned: 0, reason: PROMPT_JOURNAL_REASON_RESTORE_FAILED \};/,
      'reconcile 门面兜底成 typed 结果');
  });

  test('CPS-19 负控：同一套核心钉集作用在「没有提交锁」的修前样本上必须失败', () => {
    const preFixSend = [
      'async send(sessionId: string, text: string): Promise<ChatPromptSendOutcome> {',
      "  if (this.inFlight) { return { ok: false, id: '', reason: REASON_BUSY }; }",
      '  this.inFlight = true;',
      '  const written: ChatPromptSendOutcome = this.writePrompt(sessionId, text);',
      '  this.inFlight = false;',
      '  return written;',
      '}'
    ].join('\n');
    assert.match(preFixSend, /async send\(sessionId: string, text: string\)/, '负控样本必须是同一形状的发送入口');
    assert.ok(preFixSend.indexOf('this.inFlight = true;') < preFixSend.indexOf('this.writePrompt('),
      '负控样本先上闸再写（与真实现同序），坏的只是它没有提交锁');
    assert.throws(() => assertSendCorePins(preFixSend), /withWriteLock/,
      '核心钉集必须在修前样本上红（守卫能失败，不是恒真）');
  });

  test('CPS-20 负控覆盖 finally 与顺序：缺 finally / 锁在闸前的样本同样要红', () => {
    const noFinally = [
      'async send(sessionId: string, text: string): Promise<ChatPromptSendOutcome> {',
      '  this.inFlight = true;',
      '  const outcome = await bridgeGitRunner.withWriteLock(async (): Promise<ChatPromptSendOutcome> => {',
      '    return this.writePrompt(sessionId, text);',
      '  });',
      '  this.inFlight = false;',
      '  return outcome;',
      '}'
    ].join('\n');
    assert.throws(() => assertSendCorePins(noFinally), /finally/,
      '缺 finally 的样本必须红（单飞闸不能只关一半）');
    const lockBeforeFlag = [
      'async send(sessionId: string, text: string): Promise<ChatPromptSendOutcome> {',
      '  const outcome = await bridgeGitRunner.withWriteLock(async (): Promise<ChatPromptSendOutcome> => {',
      '    return this.writePrompt(sessionId, text);',
      '  });',
      '  this.inFlight = true;',
      '  try { return outcome; } finally { this.inFlight = false; }',
      '}'
    ].join('\n');
    assert.throws(() => assertSendCorePins(lockBeforeFlag), /单飞闸必须在取提交锁之前上/,
      '锁在闸前的样本必须红（双击不得铸出两个 id）');
  });
});

describe('D. 互相导入的环（E 组）：跨模块引用只许在函数体内', () => {
  // 掩码等长：`span` / `line` 都是原文件的偏移量与行号，报告可直接对回源码。
  const PROMPT_STORE_LEXED = lexSource(PROMPT_STORE_SRC);
  const SYNC_STORE_LEXED = lexSource(SYNC_STORE_SRC);

  test('E-01 两个文件仍然按名字互相导入（环是故意的，不许悄悄消失）', () => {
    assert.match(PROMPT_STORE_LEXED.text, /import\s*\{\s*syncProtocolStore\s*\}\s*from\s*'\.\/syncProtocolStore';/,
      'chatPromptStore.ets 必须**按名字**导入 syncProtocolStore（不是命名空间 / 默认导入）');
    assert.match(SYNC_STORE_LEXED.text, /import\s*\{\s*chatPromptStore\s*\}\s*from\s*'\.\/chatPromptStore';/,
      'syncProtocolStore.ets 必须**按名字**导入 chatPromptStore');
    assert.equal(countOf(PROMPT_STORE_LEXED.text, "from './syncProtocolStore';"), 1,
      '环的这一侧只许一处导入（重复导入说明有人手改了方向）');
    assert.equal(countOf(SYNC_STORE_LEXED.text, "from './chatPromptStore';"), 1,
      '环的另一侧同理只许一处导入');
    assert.equal(PROMPT_STORE_LEXED.text.includes("from './chatPromptStore';"), false,
      '写者不许导入自己（这个环只有两侧）');
    assert.equal(SYNC_STORE_LEXED.text.includes("from './syncProtocolStore';"), false,
      '周期门面不许导入自己（这个环只有两侧）');
  });

  test('E-02 chatPromptStore.ets：syncProtocolStore 只在 kickCycle 的方法体里，字段初始化区一次都没有', () => {
    const report = crossReferenceReport(PROMPT_STORE_SRC, 'ChatPromptStore', 'syncProtocolStore');
    assert.ok(report.refs.length > 0, '这条守卫不许恒真：至少要有一处真实引用');
    assert.deepEqual(report.violations.map((item) => `${item.line}:${item.where}`), [],
      '字段初始化区 / 模块顶层出现跨模块引用 ⇒ 启动期会读到未初始化的绑定');
    const fieldRegion = PROMPT_STORE_LEXED.text.slice(report.span.start, report.fieldRegionEnd);
    assert.equal(fieldRegion.includes('syncProtocolStore'), false,
      '类体开头到第一个方法体之间（字段初始化区）不许出现这个名字');
    assert.deepEqual(report.refs.map((item) => item.method), ['kickCycle'],
      '唯一的跨模块引用必须在 kickCycle 的方法体里（头注释 :38 的声称）');
  });

  test('E-03 红证：把同一处引用搬进字段初始化区，这套判定必须报违规（样本只在内存里）', () => {
    const sample = [
      "import { chatPromptStore } from './chatPromptStore';",
      'export class FakeStore {',
      '  private inFlight: boolean = false;',
      "  private cached: number = chatPromptStore.pendingCountFor('tab-1');",
      '  async kickCycle(): Promise<void> {',
      '    await chatPromptStore.reconcile();',
      '  }',
      '}'
    ].join('\n');
    const report = crossReferenceReport(sample, 'FakeStore', 'chatPromptStore');
    assert.equal(report.violations.length, 1, '字段初始化区里的那一处必须被报出来（且只报那一处）');
    assert.match(report.violations[0].where, /字段/,
      `违规点必须指名字段初始化区：${report.violations[0].where}`);
    assert.equal(report.violations[0].line, 4, '被报的必须是第 4 行那一处（字段初始化）');
    assert.deepEqual(report.refs.filter((item) => item.method === null).map((item) => item.line), [4],
      '不合格的那一处必须在 refs 里也标成 method=null');
    assert.deepEqual(report.refs.filter((item) => item.method === 'kickCycle').map((item) => item.line), [6],
      '方法体里的那一处仍然是合格的（判定按位置，不按名字出现次数）');
    // 反向自证：同一份样本去掉字段初始化那一行 ⇒ 零违规（判定不是「永远红」）。
    const fixed = sample.replace("  private cached: number = chatPromptStore.pendingCountFor('tab-1');\n", '');
    assert.notEqual(fixed, sample, '负控样本必须真的被改掉（否则下面是同义反复）');
    assert.deepEqual(crossReferenceReport(fixed, 'FakeStore', 'chatPromptStore').violations, [],
      '搬回方法体之后同一套判定必须放行');
    // 最短的那个形状（无类型标注、直接挂方法引用）也必须被报出来。
    const briefShape = ['export class FakeStore {', '  private x = chatPromptStore.send;', '}'].join('\n');
    const briefReport = crossReferenceReport(briefShape, 'FakeStore', 'chatPromptStore');
    assert.equal(briefReport.violations.length, 1, '「private x = chatPromptStore.send」必须在字段初始化区被报出');
    assert.match(briefReport.violations[0].where, /字段/, '最短形状同样要指出字段初始化区');
  });

  test('E-04 反方向：chatPromptStore 在 syncProtocolStore.ets 里也只在 reconcilePromptJournals 的方法体内', () => {
    const report = crossReferenceReport(SYNC_STORE_SRC, 'SyncProtocolStore', 'chatPromptStore');
    assert.ok(report.refs.length > 0, '反方向的守卫也不许恒真：至少要有一处真实引用');
    assert.deepEqual(report.violations.map((item) => `${item.line}:${item.where}`), [],
      'syncProtocolStore.ets 也不许在字段初始化区 / 模块顶层取 chatPromptStore 的值');
    const fieldRegion = SYNC_STORE_LEXED.text.slice(report.span.start, report.fieldRegionEnd);
    assert.equal(fieldRegion.includes('chatPromptStore'), false,
      '字段初始化区（类体开头 → 第一个方法体）里一次都不许出现');
    assert.deepEqual(report.refs.map((item) => item.method), ['reconcilePromptJournals'],
      '唯一的跨模块引用必须在周期入口那个方法体里（头注释 :62 的声称）');
    // 两侧用同一套判定：任一侧把引用搬进字段初始化区，都会在上面那两条里红。
    const forward = crossReferenceReport(PROMPT_STORE_SRC, 'ChatPromptStore', 'syncProtocolStore');
    assert.equal(forward.violations.length + report.violations.length, 0, '两个方向同时成立才算环被钉住');
    assert.equal(forward.refs[0].method === report.refs[0].method, false, '两个方向落在不同的方法里（不是同一个转发）');
  });
});
