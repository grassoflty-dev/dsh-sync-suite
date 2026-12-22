// ============================================================================
// mod-app-atomic-media-write（b31 第 2 项）：`attachmentStore` 的字节写必须是「同目录 tmp + rename」。
//
// 保护什么（b25 登记的 P2-2：`archiveDay()` 直接以 TRUNC 打开正式媒体路径）：
// - AWS-01 媒体字节写入不得以 `TRUNC` 打开**正式路径**（那正是「写一半 → 永久截断文件」的成因）；
// - AWS-02 临时路径必须由正式路径**同目录**派生，且 `renameSync(tmp, final)` 排在实际写入之后；
// - AWS-03 失败路径必须关句柄、删掉临时文件并抛出（调用方仍能看见失败，不许静默成功）；
// - AWS-04 文件里只有**一个**字节写入点，六处媒体写全部经它落地（不许出现第二个 writeSite）；
// - AWS-05 负控：同一守卫必须拒绝 HEAD（修复已提交时回退到最近的祖先）里的旧实现——
//          证明它真的测得出问题，而不是一条永远为真的断言。
//
// 边界（unverified）：这里全是**静态**守卫。真实平板上的 IO 行为——rename 是否原子、断电/杀进程
// 落在哪个窗口、`fs.renameSync` 在 ArkTS 沙箱里的真实语义——没有设备可验，一律 unverified；
// ArkTS 编译由集成期的 Rule 9 构建负责，本测试不跑构建、不碰任何 `devices/**`。
// ============================================================================
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { matchBrace, stripComments } from './helpers/etsSource.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** `apps/arkui-schedule`。 */
const APP = join(HERE, '..', '..');
const REPO = join(APP, '..', '..');
const STORE_REL = 'apps/arkui-schedule/entry/src/main/ets/services/attachmentStore.ets';
const STORE_PATH = join(REPO, STORE_REL);

/** 唯一的字节写助手签名（改签名 = 强制回来更新守卫，不静默放过）。 */
const WRITER_SIG = 'private writeFileSync(path: string, bytes: ArrayBuffer): void {';

/** 五处媒体/字节写调用点，按出现顺序；每一项都必须是那个助手的入参名。 */
const EXPECTED_CALL_TARGETS = ['path', 'path', 'target', 'cached', 'target', 'target'];

function storeCode() {
  return stripComments(readFileSync(STORE_PATH, 'utf8'));
}

/** 按花括号配对取出一个方法体（`{ … }`，含两侧花括号）。 */
function methodBody(source, signature) {
  const at = source.indexOf(signature);
  if (at < 0) {
    return null;
  }
  const open = source.indexOf('{', at);
  if (open < 0) {
    return null;
  }
  const [start, end] = matchBrace(source, open);
  return source.slice(start, end);
}

/**
 * 纯函数守卫：吃源码（已去注释），吐 `{ violations, callTargets, writeOpens }`。
 *
 * 之所以做成纯函数：负控要用**同一段**判定去跑 HEAD 的旧实现，否则「负控通过」本身没有意义。
 */
function auditAtomicMediaWrite(source, expectedTargets = EXPECTED_CALL_TARGETS)
{
  const violations = [];
  const add = (code, detail) => violations.push({ code, detail });

  const writer = methodBody(source, WRITER_SIG);
  if (writer === null) {
    add('AWS-01', '找不到唯一的字节写助手 writeFileSync(path, bytes)');
  }
  const writerText = writer === null ? '' : writer;

  // openSync 全量：目标 + 模式（本文件允许 2 个 READ_ONLY 读点 + 1 个写作点）。
  const writeOpens = [...source.matchAll(/fs\.openSync\(([^,]+),([^)]*)\)/g)].map((matched) => ({
    target: matched[1].trim(),
    mode: matched[2],
  }));
  const truncOpens = writeOpens.filter((item) => item.mode.includes('OpenMode.TRUNC'));
  const callTargets = [...source.matchAll(/this\.writeFileSync\(([^,)]+),/g)].map((matched) => matched[1].trim());

  // ---------------------------------------------------------------- AWS-01
  if (truncOpens.length !== 1) {
    add('AWS-01', `以 TRUNC 打开的写入点应恰好 1 个（临时文件），实得 ${truncOpens.length} 个`);
  }
  for (const item of truncOpens) {
    if (item.target === 'path' || !/tmp/i.test(item.target)) {
      add('AWS-01', `TRUNC 打开的是正式路径 ${item.target}（写入会就地截断正式文件）`);
    }
  }
  if (writerText.includes('fs.openSync(path,')) {
    add('AWS-01', '助手仍以正式路径 path 打开写入句柄（没有临时文件）');
  }

  // ---------------------------------------------------------------- AWS-02
  if (!/const TMP_INFIX: string = '\.tmp-';/.test(source)) {
    add('AWS-02', "缺少 TMP_INFIX = '.tmp-'（须与 timelineWriteStore / syncUploadScope 同一字面量）");
  }
  if (!/const tmpPath: string = `\$\{path\}[^`]*`/.test(writerText)) {
    add('AWS-02', '临时路径不是由正式路径 `${path}` 同目录派生的');
  }
  if (/tmpdir|TMPDIR|os\.tmp/i.test(writerText)) {
    add('AWS-02', '临时路径跑到系统临时目录（跨卷 rename 不是原子操作，还可能直接抛错）');
  }
  const writeAt = writerText.indexOf('fs.writeSync(');
  const renameAt = writerText.indexOf('fs.renameSync(tmpPath, path)');
  if (writeAt < 0) {
    add('AWS-02', '助手没有 fs.writeSync（那它就没写字节）');
  }
  if (renameAt < 0) {
    add('AWS-02', '缺少把临时文件顶上正式路径的 fs.renameSync(tmpPath, path)');
  } else if (writeAt >= 0 && renameAt < writeAt) {
    add('AWS-02', 'rename 排在了写入之前（顺序反了）');
  }

  // ---------------------------------------------------------------- AWS-03
  if (!writerText.includes('this.removeSideQuietly(tmpPath)')) {
    add('AWS-03', '失败路径没有删除临时文件（removeSideQuietly(tmpPath)）');
  }
  if (!writerText.includes('this.closeQuietly(file)')) {
    add('AWS-03', '失败路径没有关闭句柄（closeQuietly(file)）');
  }
  const unlinkAt = writerText.indexOf('this.removeSideQuietly(tmpPath)');
  const firstThrowAt = writerText.indexOf('throw this.mediaWriteError(path');
  if (firstThrowAt < 0) {
    add('AWS-03', '失败路径没有抛出（不许静默成功）');
  } else if (unlinkAt >= 0 && firstThrowAt < unlinkAt) {
    add('AWS-03', '先抛后清理：临时文件在抛出之后才被删（走不到）');
  }
  if (!/catch \(error\) \{\s*this\.closeQuietly\(file\);\s*this\.removeSideQuietly\(tmpPath\);\s*throw this\.mediaWriteError\(path, describeError\(error\)\);/.test(writerText)) {
    add('AWS-03', '写失败分支不是「关句柄 → 删临时文件 → 抛出原始错误」这个顺序');
  }
  // 绝不先 unlink 正式文件：正式路径只出现在 rename 的两端。
  if (/unlinkSync\(path\)/.test(source)) {
    add('AWS-03', '出现了直接 unlink 正式文件的写法（原文件必须先备份而不是删掉）');
  }

  // ---------------------------------------------------------------- AWS-04
  if (callTargets.length !== expectedTargets.length ||
      callTargets.some((item, index) => item !== expectedTargets[index])) {
    add('AWS-04',
      `字节写调用点应恰好是 ${expectedTargets.join(',')}，实得 ${callTargets.join(',') || '(无)'}`);
  }
  if (writeOpens.length !== 3) {
    add('AWS-04', `openSync 应恰好 3 处（2 读 + 1 写临时文件），实得 ${writeOpens.length} 处`);
  }
  if ((source.match(/fs\.writeSync\(/g) ?? []).length !== 1) {
    add('AWS-04', 'fs.writeSync 应恰好 1 处（唯一的字节写入点）');
  }
  for (const api of ['writeBytesFile(', 'appendFileSync(', 'fs.copyFileSync(', 'zipUpsert(']) {
    if (source.includes(api)) {
      add('AWS-04', `出现第二个写盘入口 ${api}`);
    }
  }

  return { violations, callTargets, writeOpens, hasWriter: writer !== null };
}

/** `git show <rev>:<path>`（与 git-bridge / pendingUploadDiagnosis 同一调用形状）。 */
function gitShow(rev) {
  return execFileSync('git', ['show', `${rev}:${STORE_REL}`], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  });
}

/** 触及本文件的提交列表（新 → 旧）。 */
function gitRevisions(limit = 30) {
  const out = execFileSync('git', ['log', `-${limit}`, '--format=%H', '--', STORE_REL], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  });
  return out.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

// ---------------------------------------------------------------- 当前树必须是原子的

test('AWS-01 媒体字节写入不以 TRUNC 打开正式路径（唯一 TRUNC 点落在临时文件上）', () => {
  const source = storeCode();
  const result = auditAtomicMediaWrite(source);
  const relevant = result.violations.filter((item) => item.code === 'AWS-01');
  assert.deepEqual(relevant, [], `写入路径不再原子：\n${relevant.map((item) => item.detail).join('\n')}`);
  const writer = methodBody(source, WRITER_SIG);
  assert.ok(writer !== null, '必须存在唯一的字节写助手 writeFileSync(path, bytes)');
  assert.equal(writer.includes('fs.openSync(path,'), false, '助手不得以正式路径打开写入句柄');
  assert.ok(writer.includes('fs.openSync(tmpPath,'), '助手必须先打开同目录临时文件');
});

test('AWS-02 临时路径由正式路径同目录派生，rename(tmp, final) 排在写入之后', () => {
  const source = storeCode();
  const result = auditAtomicMediaWrite(source);
  const relevant = result.violations.filter((item) => item.code === 'AWS-02');
  assert.deepEqual(relevant, [], `临时文件/改名不合口径：\n${relevant.map((item) => item.detail).join('\n')}`);
  const writer = methodBody(source, WRITER_SIG);
  // 同目录派生 = `${path}` 前缀 + 同一 TMP_INFIX；不是 %TEMP% 之类的另一个卷。
  assert.match(writer, /const tmpPath: string = `\$\{path\}\$\{TMP_INFIX\}\$\{suffix\}`;/,
    '临时路径必须是 `<正式路径>.tmp-<后缀>`（同目录，rename 才是原子替换）');
  assert.match(source, /const TMP_INFIX: string = '\.tmp-';/,
    "TMP_INFIX 必须是 '.tmp-'（与 timelineWriteStore / syncUploadScope 同一字面量，残留才被上传口径排除）");
  assert.ok(writer.indexOf('fs.renameSync(tmpPath, path)') > writer.indexOf('fs.writeSync('),
    'rename 必须排在实际写入之后');
});

test('AWS-03 失败路径关句柄、删临时文件、抛出原始错误（不静默成功）', () => {
  const source = storeCode();
  const result = auditAtomicMediaWrite(source);
  const relevant = result.violations.filter((item) => item.code === 'AWS-03');
  assert.deepEqual(relevant, [], `失败路径不合口径：\n${relevant.map((item) => item.detail).join('\n')}`);
  const writer = methodBody(source, WRITER_SIG);
  // 错误句面不变：调用方看到的仍是「写入附件失败（path）：原因」。
  assert.match(source, /private mediaWriteError\(path: string, detail: string\): Error \{\s*return new Error\(`写入附件失败（\$\{path\}）：\$\{detail\}`\);/,
    '错误文案必须保持「写入附件失败（path）：原因」这一原有句面');
  // 回落口径：正式文件先改名为 backup（绝不 unlink），新文件就位后才删 backup。
  assert.ok(writer.includes('fs.renameSync(path, backupPath)'), '回落必须先备份正式文件，而不是删掉它');
  assert.ok(writer.includes('fs.renameSync(backupPath, path)'), '回落失败必须能恢复备份');
});

test('AWS-04 六处媒体写全部走同一个助手，且全文件只有一个字节写入点', () => {
  const source = storeCode();
  const result = auditAtomicMediaWrite(source);
  const relevant = result.violations.filter((item) => item.code === 'AWS-04');
  assert.deepEqual(relevant, [], `写入点不唯一：\n${relevant.map((item) => item.detail).join('\n')}`);
  assert.deepEqual(result.callTargets, EXPECTED_CALL_TARGETS,
    '按出现顺序：savePageJpeg(path) / saveImageJpeg(path) / archiveDay(target) / openMedia(cached) / archiveImageRefs(target) / publishInk(target)');
  assert.equal(result.writeOpens.filter((item) => item.mode.includes('OpenMode.TRUNC')).length, 1,
    '全文件只允许一个写入句柄');
});

// ---------------------------------------------------------------- 负控：守卫必须拒绝旧实现

function historicalTargets(code)
{

  return code.includes('publishInk(') ? EXPECTED_CALL_TARGETS : EXPECTED_CALL_TARGETS.slice(0, -1);
}

function historicalAudit(raw)
{
  const code = stripComments(raw);

  return auditAtomicMediaWrite(code, historicalTargets(code));
}

test('AWS-05 负控：同一守卫必须拒绝 HEAD 的旧实现（证明它测得出问题）', (t) => {
  // 旧实现写到临时路径再审计，证明「吃文件内容」这条链路本身可用（不只看内存字符串）。
  const dir = mkdtempSync(join(tmpdir(), 'b31-atomic-head-'));
  try {
    const headRaw = gitShow('HEAD');
    const copy = join(dir, 'attachmentStore.head.ets');
    writeFileSync(copy, headRaw, 'utf8');
    const headViolations = historicalAudit(readFileSync(copy, 'utf8')).violations;

    // 修复已经提交时 HEAD 就是新实现：回退到最近的祖先版本，使负控长期有效（不会因 Lead 提交而变红）。
    let revUsed = 'HEAD';
    let violations = headViolations;
    if (headViolations.length === 0) {
      for (const candidate of gitRevisions()) {
        const found = historicalAudit(gitShow(candidate)).violations;
        if (found.length > 0) {
          revUsed = candidate;
          violations = found;
          break;
        }
      }
    }

    const codes = [...new Set(violations.map((item) => item.code))].sort();
    // 观测输出：负控到底拒绝了什么（一条汇总走 stdout、逐条走 diagnostic，两种 reporter 都能落到捕获文件里）。
    console.log(`[AWS-05] 负控版本 ${revUsed}：拒绝 ${violations.length} 条，代码 ${codes.join('/')}`);
    for (const item of violations) {
      t.diagnostic(`${item.code}: ${item.detail}`);
    }

    assert.ok(violations.length > 0, `${revUsed} 的旧实现没有被守卫拒绝 → 守卫测不出问题`);
    assert.deepEqual(codes, ['AWS-01', 'AWS-02', 'AWS-03'],
      '旧实现必须同时踩中「直接 TRUNC 写正式路径」「没有同目录 tmp+rename」「失败不清理」三条');
    // 旧实现同样是「一个写入点」，所以 AWS-04 在负控里仍应通过（说明 AWS-01/02/03 是真正的差异点）。
    assert.deepEqual(
      historicalAudit(readFileSync(copy, 'utf8')).callTargets,
      historicalTargets(headRaw),
      '负控版本必须覆盖当时所有字节写入点');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
