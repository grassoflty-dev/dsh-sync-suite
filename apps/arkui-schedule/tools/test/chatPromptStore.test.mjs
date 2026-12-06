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
