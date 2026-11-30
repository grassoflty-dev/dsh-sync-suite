// mod-app-config-read-cause（R8 / audit-sync R5 / REVIEW-b24 R2-2 同族）：
// 周期入口读配置抛错时，必须把**脱敏后的真实原因**透进 CycleResult.message，
// 绝不能塌缩成「未配置 / 缺少字段」；同时不得把 token / 绝对路径带进 UI。
// 前置：node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/etsSource.mjs';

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
  }
});

const {
  E_CONFIG_READ_FAILED, configReadFailure, repoCycleGuard, E_REPO_UNCONFIGURED
} = await import('../.build/model/repoConfigured.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const readEts = (rel) => readFileSync(join(ETS, rel), 'utf8');

// ---------------------------------------------------------- 1. typed 原因本体

test('CRC-01 读配置失败：保留真实原因 + 中文下一步，并打上 typed code', () => {
  const failure = configReadFailure('preferences read failed: disk I/O error');
  assert.equal(failure.code, E_CONFIG_READ_FAILED);
  assert.ok(failure.message.startsWith(`${E_CONFIG_READ_FAILED}：`),
    `message 必须以 typed code 开头（实际：${failure.message}）`);
  assert.ok(failure.message.includes('读取本机同步配置失败'),
    'message 必须点名「读取本机同步配置失败」，不能只说未配置');
  assert.ok(failure.message.includes('disk I/O error'), '真实原因必须原样保留（不能换成通用文案）');
  assert.ok(failure.message.includes('设置页'), 'message 必须给出下一步（设置页重新保存）');
  assert.ok(failure.message.includes('重新保存仓库地址与访问令牌'), '下一步要具体到要重存什么');
});

test('CRC-02 空原因也不许退化成「未配置」：只写「原因未知」且保持 typed', () => {
  const failure = configReadFailure('');
  assert.equal(failure.code, E_CONFIG_READ_FAILED);
  assert.ok(failure.message.includes('原因未知'));
  assert.ok(!failure.message.includes('未配置'), '读盘失败不是「未配置」');
  const spaced = configReadFailure('   \n\t  ');
  assert.equal(spaced.code, E_CONFIG_READ_FAILED);
  assert.ok(spaced.message.includes('原因未知'));
});

test('CRC-03 凭据与绝对路径不打码不进 message：token / ghp_ / github_pat_ / Bearer / sk- / 用户目录 / /opt / UNC 全挡', () => {
  const raw = 'open token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 via '
    + 'Authorization: Bearer sk-live-0123456789abcdef at C:\\Users\\GWL\\AppData\\Local\\token.txt';
  const failure = configReadFailure(raw);
  const text = failure.message;
  assert.ok(!/ghp_[A-Za-z0-9]{10,}/.test(text), 'GitHub token 不得出现在 message');
  assert.ok(!/sk-[A-Za-z0-9-]{6,}/.test(text), 'sk- 凭据不得出现在 message');
  // 「Bearer ***」是打码后的安全形态；只有 Bearer 后面还跟着真 token 才算泄漏。
  assert.ok(!/Bearer\s+(?!\*\*\*)\S+/i.test(text), 'Bearer 后面的凭据必须已打码成 ***');
  assert.ok(!/C:\\Users/i.test(text), '绝对用户路径不得出现在 message');
  assert.ok(text.includes('路径已隐藏'), '绝对路径应替换为「路径已隐藏」而不是整段丢掉原因');
  assert.ok(text.includes(E_CONFIG_READ_FAILED));

  // mod-app-redaction-truth（REVIEW-b25 P2-5）：评审用过的**原始字符串**逐字复现，
  // 它们当时都能穿过 configReadFailure —— 只修「一条路径」不够，这五类必须都被挡住。
  const fineGrained = configReadFailure('fine-grained github_pat_11ABCDEFG0123456789_abc… rejected').message;
  assert.ok(!/github_pat_[A-Za-z0-9_]{8,}/.test(fineGrained), `细粒度令牌不得出现在 message：${fineGrained}`);
  assert.ok(!fineGrained.includes('11ABCDEFG0123456789'), '令牌体不得残留');
  assert.ok(fineGrained.includes('rejected'), '真实原因必须保留（不是整段换掉）');

  const posix = configReadFailure('open /opt/secret/data/config.json failed').message;
  assert.ok(!posix.includes('/opt'), `/opt 绝对路径不得出现在 message：${posix}`);
  assert.ok(!posix.includes('config.json'), '路径尾部也不得残留');
  assert.ok(posix.includes('路径已隐藏'));

  const unc = configReadFailure('read \\\\fileserver\\share\\token.txt failed').message;
  assert.ok(!unc.includes('fileserver') && !unc.includes('share\\'), `UNC 路径不得出现在 message：${unc}`);
  assert.ok(unc.includes('路径已隐藏'));

  const url = configReadFailure('remote https://user:pass@example.com/u/r.git refused').message;
  assert.ok(!url.includes('user:pass'), `URL 内嵌凭据不得出现在 message：${url}`);
  assert.ok(url.includes('example.com'), '主机保留，原因才可读');
});

test('CRC-04 message 单行且有长度上界，不把整段栈塞进状态行', () => {
  const long = `disk error ${'x'.repeat(4000)}`;
  const failure = configReadFailure(long);
  assert.ok(!failure.message.includes('\n'), '状态行必须单行');
  assert.ok(failure.message.length <= 320, `message 过长：${failure.message.length}`);
  assert.ok(failure.message.includes(E_CONFIG_READ_FAILED));
});

// ---------------------------------------------------------- 2. 未配置判据没被改写

test('CRC-05 真正未配置仍是 E_UNCONFIGURED（fail-closed 不改成 fallback）', () => {
  const guard = repoCycleGuard({ repoUrl: '', token: '' });
  assert.equal(guard.start, false);
  assert.equal(guard.code, E_REPO_UNCONFIGURED);
  assert.notEqual(guard.code, E_CONFIG_READ_FAILED);
  const ok = repoCycleGuard({ repoUrl: 'https://example.com/u/r.git', token: 't' });
  assert.equal(ok.start, true);
  assert.equal(ok.code, '');
});

// ---------------------------------------------------------- 3. 调用点不再吞原因

test('CRC-06 周期入口的 catch 必须把 error 交给 configReadFailure（裸 catch 回归即红）', () => {
  const source = stripComments(readEts('services/syncProtocolStore.ets'));
  assert.ok(source.includes('configReadFailure(this.errorText(error))'),
    '读配置的 catch 必须调用 configReadFailure(this.errorText(error)) 保留原因');
  assert.ok(!source.includes("repoConfig = { repoUrl: '', token: '' };"),
    '旧的「读盘失败 = 未配置」赋值不得回归');
  // 该分支必须直接返回 typed 失败，而不是继续走 repoCycleGuard 的「未配置」文案。
  const at = source.indexOf('configReadFailure(this.errorText(error))');
  const tail = source.slice(at, at + 900);
  assert.ok(tail.includes('return readFailed'), '捕获到原因后必须直接 return typed 结果');
  assert.ok(tail.includes('ok: false'), 'typed 结果必须 ok: false（不得伪造成功）');
});

test('CRC-07 typed 码只有一处声明，且 message 走脱敏函数', () => {
  const model = readEts('model/repoConfigured.ts');
  assert.ok(model.includes('export const E_CONFIG_READ_FAILED: string = \'E_CONFIG_READ_FAILED\';'));
  assert.ok(model.includes('redactSecrets('), 'configReadFailure 必须复用 redactSecrets，不得自己写一份打码');
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!name.endsWith('.ts') && !name.endsWith('.ets')) {
        continue;
      }
      if (full.endsWith(join('model', 'repoConfigured.ts'))) {
        continue;
      }
      if (readFileSync(full, 'utf8').includes('E_CONFIG_READ_FAILED')) {
        offenders.push(full);
      }
    }
  };
  walk(ETS);
  // 调用方可以引用；但不能出现第二份「码表声明」。
  for (const file of offenders) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!/export const E_CONFIG_READ_FAILED/.test(text), `重复声明：${file}`);
  }
});
