// mod-app-redaction-truth —— 用户可见文案的脱敏**覆盖面**测试（REVIEW-b25 P2-5 / §D(ii)）。
//
// 背景（不是假设，是执行过的事实）：b25 的独立评审对 `.build/model/repoConfigured.js` 调
// `configReadFailure('fine-grained github_pat_11ABCDEFG0123456789_abc… rejected')`，
// 返回的 message 里**原样**带着这个细粒度令牌；`/opt/…` 只被抹掉一段、UNC `\\server\share`
// 完全没动；而当时只有 `configReadFailure()` 一条路径带路径打码。自评却写着
// 「No credential or user path can reach the message」。本文件就是让那句话变成可执行的断言：
//
//   1. RS-xx：五类打码（GitHub 令牌 / key=value / 带账号 URL / 绝对路径 / 认证头）**逐类**对抗用例，
//      并且**每个能产生用户文案的出口**（redactSecrets / configReadFailure / classifySyncError /
//      describeLastSyncOutcome / describeUserError）都用同一批字符串验一遍；
//   2. RS-2x：不许误伤正常文本（`HTTP 401`、中文句子、`a/b`、无凭据 URL 必须逐字不变）；
//   3. RS-3x：**覆盖清单**——整棵 `entry/src` 源码树扫描，任何把原始异常/`.message` 塞进
//      `showToast(...)` 的写法、任何把异常文本写进「用户可见状态字段」的文件，都必须走脱敏点；
//      新增一条没接脱敏的路径会让本文件变红（这就是「只修了一处」的回归口）。
//
// 前置：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`
// （model/** 编译到 tools/.build；services/** 不被编译，因此 service 侧只做源码级断言）。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, relative } from 'node:path';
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
  redactSecrets, classifySyncError, describeLastSyncOutcome
} = await import('../.build/model/syncError.js');
const { configReadFailure } = await import('../.build/model/repoConfigured.js');
const { describeUserError } = await import('../.build/model/userText.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
const MAIN = join(APP, 'entry', 'src', 'main', 'ets');
const HARMONY = join(APP, 'entry', 'src', 'harmony', 'ets');

const readMain = (rel) => readFileSync(join(MAIN, rel), 'utf8');

/** 递归收集 `.ts` / `.ets` 源文件（只用读，不跑 SDK）。 */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      walk(full, out);
      continue;
    }
    if (name.endsWith('.ts') || name.endsWith('.ets')) {
      out.push(full);
    }
  }
  return out;
}

const MAIN_SOURCES = walk(MAIN);
const HARMONY_SOURCES = walk(HARMONY);
const ALL_SOURCES = [...MAIN_SOURCES, ...HARMONY_SOURCES];
const relOf = (full) => relative(join(APP, 'entry', 'src'), full).replace(/\\/g, '/');

// 评审用过/点名的原始字符串：全部逐字照搬，不许改成「差不多」的形状。
const REVIEWER_FINE_GRAINED = 'fine-grained github_pat_11ABCDEFG0123456789_abc… rejected';
const REVIEWER_CLEAN_FINE_GRAINED = 'fine-grained github_pat_11ABCDEFG0123456789_abcdef rejected';
const REVIEWER_POSIX = 'open /opt/secret/data/config.json failed';
const REVIEWER_UNC = 'read \\\\fileserver\\share\\token.txt failed';
const REVIEWER_URL = 'remote https://user:pass@example.com/u/r.git refused';

/** 一条原始文本里**不允许**残留的片段（每条都对应五类之一）。 */
function assertNoForbidden(text, forbidden, label) {
  for (const fragment of forbidden) {
    assert.equal(text.includes(fragment), false, `${label} 泄漏：${fragment} → ${text}`);
  }
}

// ---------------------------------------------------------------- 1. 五类打码（逐类）

test('RS-01 GitHub 细粒度令牌 github_pat_ 必须打码（评审复现的原始字符串）', () => {
  const out = redactSecrets(REVIEWER_FINE_GRAINED);
  assertNoForbidden(out, ['github_pat_11ABCDEFG0123456789_abc', '11ABCDEFG0123456789'], 'github_pat_');
  assert.match(out, /github_pat_\*\*\*/);
  assert.ok(out.includes('fine-grained') && out.includes('rejected'), '前缀与句子必须保留');
  const clean = redactSecrets(REVIEWER_CLEAN_FINE_GRAINED);
  assert.equal(clean.includes('11ABCDEFG0123456789_abcdef'), false);
});

test('RS-02 gh*_ 五族（ghp_/gho_/ghu_/ghs_/ghr_）逐个打码，且前缀不乱码', () => {
  const families = ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'];
  for (const prefix of families) {
    const secret = `${prefix}ABCDEF0123456789abcdef`;
    const out = redactSecrets(`header ${secret} tail`);
    assert.equal(out.includes(secret), false, `${prefix} 未打码`);
    assert.equal(out.includes('ABCDEF0123456789abcdef'), false, `${prefix} 令牌体泄漏`);
    assert.match(out, new RegExp(`${prefix}\\*\\*\\*`), `${prefix} 打码后的前缀必须是字面量，不能是偏移量`);
    assert.equal(/\d+\*\*\*/.test(out), false, `${prefix} 打码结果出现了数字前缀（旧缺陷：无捕获组时回调第 2 参数是匹配偏移）`);
  }
});

test('RS-03 sk- 密钥打码（≥16 位；短的不误判）', () => {
  const secret = `sk-${'a1'.repeat(12)}`;
  const out = redactSecrets(`ai key ${secret} rejected`);
  assert.equal(out.includes(secret), false);
  assert.match(out, /sk-\*\*\*/);
});

test('RS-04 key=value 形凭据：键名表逐个打码，值可带引号', () => {
  const keys = ['token', 'secret', 'password', 'passwd', 'pwd', 'client_secret',
    'access_token', 'refresh_token', 'api_key', 'api-key', 'aiKey', 'credential',
    'authorization', 'cookie', 'session', 'sig', 'signature'];
  for (const key of keys) {
    const out = redactSecrets(`prefix ${key}=SuperSecretValue tail`);
    assert.equal(out.includes('SuperSecretValue'), false, `${key}= 未打码`);
    assert.ok(out.includes(`${key}=***`), `${key}= 应保留键名只打码值：${out}`);
  }
  const quoted = redactSecrets('token="abc def ghi" tail');
  assert.equal(quoted.includes('abc def ghi'), false, '带引号的值也必须打码');
});

test('RS-05 带内嵌账号的 URL：只抹 userinfo，主机与路径保留', () => {
  const out = redactSecrets(REVIEWER_URL);
  assert.equal(out.includes('user:pass'), false);
  assert.equal(out.includes('user'), false, '用户名也不得残留');
  assert.ok(out.includes('***@example.com'), `必须保留主机：${out}`);
  assert.match(out, /https:\/\/\*\*\*@example\.com\/u\/r\.git/);
});

test('RS-06 POSIX 绝对路径逐个打码（评审点名的 /opt 与常见根目录）', () => {
  const roots = ['/opt', '/home', '/data', '/storage', '/sdcard', '/Users', '/var', '/tmp', '/srv', '/mnt', '/etc'];
  for (const root of roots) {
    const path = `${root}/some/dir/file.txt`;
    const out = redactSecrets(`failed at ${path} now`);
    assert.equal(out.includes(path), false, `${path} 未打码`);
    assert.equal(out.includes(root + '/'), false, `${path} 仍残留根目录 ${root}/`);
    assert.ok(out.includes('路径已隐藏'), '必须给出「路径已隐藏」占位');
  }
  assert.match(redactSecrets(REVIEWER_POSIX), /^open 路径已隐藏 failed$/);
});

test('RS-07 Windows 盘符路径（反斜杠与正斜杠两种写法）', () => {
  for (const path of ['C:\\Users\\GWL\\AppData\\Local\\token.txt', 'C:/Users/GWL/token.txt', 'D:\\repo\\config.json']) {
    const out = redactSecrets(`open ${path} failed`);
    assert.equal(out.includes(path), false, `${path} 未打码`);
    assert.equal(out.includes('GWL'), false, '用户名目录不得残留');
    assert.ok(out.includes('路径已隐藏'));
  }
});

test('RS-08 UNC 路径 \\\\server\\share 打码（评审说完全没动的那一类）', () => {
  const out = redactSecrets(REVIEWER_UNC);
  assert.equal(out.includes('fileserver'), false);
  assert.equal(out.includes('share\\token.txt'), false);
  assert.match(out, /^read 路径已隐藏 failed$/);
});

test('RS-09 认证头 Basic / Bearer / x-access-token 形态不变（既有契约）', () => {
  const out = redactSecrets('Basic dXNlcjpwYXNz Bearer abcdef0123456789 x-access-token:ghp_abcdefghijkl');
  assert.match(out, /Basic \*\*\*/);
  assert.match(out, /Bearer \*\*\*/);
  assert.match(out, /x-access-token:\*\*\*/);
  assert.equal(out.includes('abcdef0123456789'), false);
});

// ---------------------------------------------------------------- 2. 不许误伤

test('RS-10 正常文本逐字不变（误伤回归口）', () => {
  const cases = [
    'HTTP 401 请先「拉取」再「推送」',
    '等待远端响应超时（单次最多 60 秒）',
    '本地改动 3 处（本机未上传·待上传）',
    'a/b 与 1/2 不是路径',
    'https://example.com/u/r.git 无凭据必须保留',
    '2026-12-01 与 12:00 不动',
    'token 未过期、有 repo 读写权限'
  ];
  for (const text of cases) {
    assert.equal(redactSecrets(text), text, `误伤正常文本：${text} → ${redactSecrets(text)}`);
  }
});

test('RS-11 空值 / 非字符串安全（既有契约不退化）', () => {
  assert.equal(redactSecrets(''), '');
  assert.equal(redactSecrets(null), '');
  assert.equal(redactSecrets(undefined), '');
  assert.equal(redactSecrets(12345), '');
});

// ---------------------------------------------------------------- 2b. 路径形状扩展（REVIEW-b27 §I3 P2-1）

/** 评审点名的两种「用户名带空格」形状（逐字照搬）。 */
const REVIEWER_SPACED_WIN = 'open C:\\Users\\John Smith\\AppData\\token.txt failed';
const REVIEWER_SPACED_POSIX = 'open /Users/John Smith/Library/secret.txt failed';

test('RS-16 含空格的路径：中间段带空格也必须整段抹掉', () => {
  const win = redactSecrets(REVIEWER_SPACED_WIN);
  assert.equal(win, 'open 路径已隐藏 failed', `含空格的 Windows 路径必须整段抹：${win}`);
  assertNoForbidden(win, ['John', 'Smith', 'AppData', 'token.txt'], 'spaced/win');
  const posix = redactSecrets(REVIEWER_SPACED_POSIX);
  assert.equal(posix, 'open 路径已隐藏 failed', `含空格的 POSIX 路径必须整段抹：${posix}`);
  assertNoForbidden(posix, ['John', 'Smith', 'Library', 'secret.txt'], 'spaced/posix');
});

test('RS-17 非标准前导（: / [ / CJK）不再漏网，且前导字符与紧贴的中文说明保留', () => {
  const colon = redactSecrets('open:/opt/secret/data/config.json failed');
  assert.equal(colon, 'open:路径已隐藏 failed', `冒号后的路径也要抹：${colon}`);
  const bracket = redactSecrets('error [/opt/secret/x.json] failed');
  assert.equal(bracket, 'error [路径已隐藏] failed', `方括号后的路径也要抹：${bracket}`);
  const cjkLead = redactSecrets('读取/opt/secret/data/config.json失败');
  assert.equal(cjkLead, '读取路径已隐藏失败', `中文前导与中文说明都必须保留：${cjkLead}`);
  assertNoForbidden(cjkLead, ['/opt', 'secret/data', 'config.json'], 'cjk-lead');
  // 反例：URL 与相对路径不能被前导放宽误伤（旧实现正是在 `:` 上把 URL 毁掉的）
  assert.equal(redactSecrets('https://example.com/u/r.git'), 'https://example.com/u/r.git');
});

test('RS-18 file:// URI 与 ~/ 家目录也要抹（scheme / 家目录标记保留）', () => {
  assert.equal(redactSecrets('file:///C:/Users/GWL/token.txt'), 'file://路径已隐藏');
  assert.equal(redactSecrets('file:///opt/secret/data/config.json failed'), 'file://路径已隐藏 failed');
  assert.equal(redactSecrets('~/secret/token.txt'), '~/路径已隐藏');
  const homeSpaced = redactSecrets('~/My Documents/secret.txt');
  assert.equal(homeSpaced, '~/路径已隐藏');
  assertNoForbidden(homeSpaced, ['My Documents', 'secret.txt'], 'home/spaced');
});

test('RS-19 引号封口的末段空格整段抹；抹完不能把原因吃掉（分类仍正确）', () => {
  const quoted = redactSecrets("EACCES: open 'C:\\Users\\John Smith' failed");
  assert.equal(quoted, "EACCES: open '路径已隐藏' failed", `引号封口时必须整段抹：${quoted}`);
  assertNoForbidden(quoted, ['John', 'Smith'], 'quoted');
  // 路径后面的说明文字是 classifySyncError 的分档依据，绝不能被路径规则吞掉
  assert.equal(redactSecrets('open C:\\x\\y.txt timed out'), 'open 路径已隐藏 timed out');
  assert.equal(classifySyncError('', 'open C:\\x\\y.txt timed out').kind, 'timeout');
  assert.equal(classifySyncError('', '读取/opt/secret/data/config.json失败 磁盘已满').kind, 'disk');
});

test('RS-20 紧贴路径的中文说明归还句子；全中文路径不能被截断泄漏', () => {
  const glued = redactSecrets('读取/opt/secret/data/config.json失败');
  assert.ok(glued.endsWith('失败'), `中文原因必须留在句子里：${glued}`);
  // 反过来：整条路径都是中文时不能「切掉尾巴当说明」，否则目录名会漏出来
  const chinesePath = redactSecrets('C:\\用户\\文档');
  assert.equal(chinesePath, '路径已隐藏');
  assertNoForbidden(chinesePath, ['用户', '文档'], 'cjk-path');
  assert.equal(redactSecrets('C:\\用户\\文档\\x失败'), '路径已隐藏失败');
});

test('RS-21 已知边界与代码注释同句（改代码必须同步改这句，不许偷偷放宽或收紧）', () => {
  const out = redactSecrets('open C:\\Users\\John Smith failed');
  assert.equal(out, 'open 路径已隐藏 Smith failed',
    '这条边界写在 PATH_PATTERNS 注释里；若代码改进，必须同时更新注释与本断言');
  const source = readMain('model/syncError.ts');
  assert.ok(source.includes('未加引号、末段自带空格、后面又没有'), '注释必须逐字保留这条边界说明');
  assert.ok(source.includes('家目录 `~/…`、`file://…`'), '头部五类声明必须写全 ⑤ 的实际覆盖（否则又是宽于代码的承诺）');
  // 单段 POSIX 路径仍不抹（与旧实现同口径：否则 a/b 这类相对写法会被误伤）
  assert.equal(redactSecrets('failed at /opt now'), 'failed at /opt now');
});

// ---------------------------------------------------------------- 3. 每个用户文案出口都过同一批字符串

test('RS-12 configReadFailure：typed 文案里既没有令牌也没有路径', () => {
  const token = configReadFailure(REVIEWER_FINE_GRAINED);
  assert.equal(token.code, 'E_CONFIG_READ_FAILED');
  assertNoForbidden(token.message, ['github_pat_11ABCDEFG0123456789_abc', '11ABCDEFG0123456789', 'abc…'], 'configReadFailure/token');
  assert.ok(token.message.includes('E_CONFIG_READ_FAILED'));
  assert.ok(token.message.includes('设置页'), '下一步必须保留');

  const posix = configReadFailure(REVIEWER_POSIX);
  assertNoForbidden(posix.message, ['/opt', 'secret/data', 'config.json'], 'configReadFailure/posix');
  assert.ok(posix.message.includes('路径已隐藏'));

  const unc = configReadFailure(REVIEWER_UNC);
  assertNoForbidden(unc.message, ['fileserver', 'share\\'], 'configReadFailure/unc');
  assert.ok(unc.message.includes('路径已隐藏'));

  const url = configReadFailure(REVIEWER_URL);
  assertNoForbidden(url.message, ['user:pass'], 'configReadFailure/url');
  assert.ok(url.message.includes('example.com'), '保留主机，原因才可读');
});

test('RS-13 classifySyncError：四档 detail 里同样不许出现令牌与路径', () => {
  for (const kind of ['E_FS', 'E_AUTH', 'E_HTTP', 'E_GIT', '', 'E_INPUT']) {
    for (const raw of [REVIEWER_FINE_GRAINED, REVIEWER_POSIX, REVIEWER_UNC, REVIEWER_URL]) {
      const info = classifySyncError(kind, raw);
      const joined = `${info.title}|${info.detail}`;
      assertNoForbidden(joined,
        ['github_pat_11ABCDEFG0123456789_abc', '11ABCDEFG0123456789', '/opt', 'fileserver', 'user:pass'],
        `classifySyncError(${kind})`);
    }
  }
});

test('RS-14 describeLastSyncOutcome：错误尾巴（原文直出点）也必须脱敏', () => {
  const text = describeLastSyncOutcome('2026-12-01T00:00:00+08:00', REVIEWER_POSIX, 'pull', '2026-12-01T01:00:00+08:00');
  assertNoForbidden(text, ['/opt', 'secret/data'], 'describeLastSyncOutcome/posix');
  assert.ok(text.includes('上次拉取失败'), '文案结构不变');
  const token = describeLastSyncOutcome('2026-12-01T00:00:00+08:00', REVIEWER_FINE_GRAINED, 'push', '2026-12-01T01:00:00+08:00');
  assertNoForbidden(token, ['11ABCDEFG0123456789'], 'describeLastSyncOutcome/token');
});

test('RS-15 describeUserError：平台异常 → 用户文本的唯一入口（40+ showToast 取它）', () => {
  const fromError = describeUserError(new Error(`EACCES: open 'C:\\Users\\GWL\\AppData\\token.txt' failed`));
  assertNoForbidden(fromError, ['C:\\Users', 'GWL'], 'describeUserError/win');
  assert.ok(fromError.includes('路径已隐藏'));
  const fromString = describeUserError('token=ghp_ABCDEFGHIJKLMNOPQRSTUV0123456789 rejected');
  assertNoForbidden(fromString, ['ghp_ABCDEFGHIJKLMNOPQRSTUV0123456789'], 'describeUserError/token');
  assert.equal(describeUserError(null), '');
  assert.equal(describeUserError(undefined), '');
  const plain = describeUserError(new Error('签名已过期，请重试'));
  assert.equal(plain, '签名已过期，请重试', '普通中文错误不能被改写');
});

// ---------------------------------------------------------------- 4. 覆盖清单（防「只修了一处」）

/** 唯一脱敏点：同步错误文案的模型层。新增第二份打码表 = 这条断言红。 */
test('SRC-01 脱敏函数只有一份声明，且 repoConfigured 不再自带路径正则表', () => {
  const declarations = ALL_SOURCES.filter((full) =>
    /export function redactSecrets\s*\(/.test(readFileSync(full, 'utf8')));
  assert.deepEqual(declarations.map(relOf), ['main/ets/model/syncError.ts'],
    'redactSecrets 必须只有一处实现（第二份打码表必然漂移）');

  const repoConfigured = readMain('model/repoConfigured.ts');
  assert.ok(repoConfigured.includes('redactSecrets('), 'configReadFailure 必须复用唯一脱敏点');
  assert.equal(repoConfigured.includes('路径已隐藏'), false,
    'repoConfigured 不得再自带路径正则表（原表只认盘符与固定根，/opt 与 UNC 会漏——正是本次根因）');
});

test('SRC-02 describeError 必须委派给已测过的 describeUserError（不许自己 if/else 拼原文）', () => {
  const store = readMain('services/scheduleStore.ets');
  const at = store.indexOf('export function describeError');
  assert.ok(at > 0, 'describeError 必须仍在 scheduleStore 中导出（40+ 调用点依赖它）');
  const body = store.slice(at, at + 400);
  assert.ok(body.includes('describeUserError('), `describeError 必须委派 describeUserError：${body}`);
  assert.equal(/error instanceof Error/.test(body), false, '取原文的逻辑不许在 service 里再写一份');

  const userText = readMain('model/userText.ts');
  assert.ok(userText.includes('redactSecrets('), 'userText 必须调用唯一脱敏点');
});

test('SRC-03 showToast 里出现原始异常 .message / String(error) = 红（新路径回归口）', () => {
  const offenders = [];
  for (const full of ALL_SOURCES) {
    const source = stripComments(readFileSync(full, 'utf8'));
    const rel = relOf(full);
    let index = source.indexOf('showToast(');
    while (index >= 0) {
      const snippet = source.slice(index, index + 320);
      const line = source.slice(0, index).split('\n').length;
      const rawMessage = /\.message\b|String\(\s*(?:error|err|e)\s*\)|\.stack\b/.test(snippet);
      const routed = /describeError\(|describeUserError\(|redactSecrets\(|classifySyncError\(|configReadFailure\(/.test(snippet);
      if (rawMessage && !routed) {
        offenders.push(`${rel}:${line} :: ${snippet.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
      index = source.indexOf('showToast(', index + 10);
    }
  }
  assert.deepEqual(offenders, [], `这些 toast 会把原始异常贴给用户：\n${offenders.join('\n')}`);
});

/** 用户可见错误状态字段：写进去的文本必须来自脱敏点。 */
const USER_TEXT_PRODUCERS = {
  'main/ets/components/settings/SettingsHost.ets': 'describeError',
  'main/ets/components/RecordEditorView.ets': 'describeError',
  // b69：dots 与云端对话两面板合并为 LocalDshPane；它同样只在 reload 的 catch 里接触原始异常并委派 describeError。
  'main/ets/pages/panes/LocalDshPane.ets': 'describeError',
  'main/ets/pages/panes/InstancesPane.ets': 'describeError',
  'main/ets/pages/panes/SchedulePane.ets': 'redactSecrets',
  'main/ets/pages/Index.ets': 'redactSecrets',
  'main/ets/pages/RemoteControl.ets': 'describeError',
  'main/ets/pages/SettingsApi.ets': 'describeError',
  'main/ets/pages/SettingsSync.ets': 'describeError',
  'main/ets/services/GitSyncService.ets': 'redactSecrets',
  'main/ets/services/syncController.ets': 'redactSecrets',
  // b35（mod-app-chat-create）：两个云端视图新增了 `createReason`（新建请求的 typed 拒绝原因）
  // 与既有的 `errorText` / `hideHint`。三者都只装纯模型 / 写者的冻结中文句，**不装**原始异常；
  // 唯一可能接触原始异常的是 reload 的 catch，它本来就委派 describeError（本行即登记这件事）。
  'main/ets/pages/Chats.ets': 'describeError',
  // b64 P1c 收口（fix-i）：鸿蒙覆盖层的内嵌宿主页。失败面板的 typed `reason` 与诊断 `detail`
  // 都先过 redactSecrets 再进 Text —— 宿主 URL 的一次性 token、ready.json / getErrorInfo()
  // 里的用户路径可能落在错误尾巴里。harmony 路径由 validate-app 按「覆盖层优先、main 兜底」
  // 解析，与 main/ets/model/syncError.ts 是同一份实现（SRC-01 钉住唯一声明）。
  'harmony/ets/pages/LocalHost.ets': 'redactSecrets',
  // b65：本机 DSH 模型设置页。保存/读取失败的 catch 走 describeError，外来应用覆盖文件
  // （ohos-app-provider.patch.yml）提示是纯模型 static 句，不含原始异常；密钥不经任何错误文案。
  'harmony/ets/pages/LocalProvider.ets': 'describeError'
};

/** 评审点名但**不在**上表的两个文件：理由必须写清，否则一律当漏网。 */
const PRODUCER_EXCEPTIONS = {
  'main/ets/model/aiRequest.ts':
    'AI 解析错误的 .message 只作为解析结果返回；渲染点 Index.ets / SchedulePane.ets 的 aiPanelError 已过 redactSecrets（SRC-05 反向钉住）'
};

test('SRC-04 每个「异常文本 → 用户可见状态」的产出文件都必须落在清单里且真的接了脱敏点', () => {
  const pattern = /this\.\w*(?:Error|Reason|Detail|Message|err)\s*=\s*/;
  const missing = [];
  for (const full of ALL_SOURCES) {
    const rel = relOf(full);
    const source = readFileSync(full, 'utf8');
    const looksLikeProducer = pattern.test(source) && /describeError\(|\.message\b|errorText/.test(source);
    if (!looksLikeProducer) {
      continue;
    }
    if (rel in PRODUCER_EXCEPTIONS) {
      continue;
    }
    const route = USER_TEXT_PRODUCERS[rel];
    if (route === undefined) {
      missing.push(`${rel}（新增的异常→界面文案路径？请接脱敏点并登记到 USER_TEXT_PRODUCERS）`);
      continue;
    }
    assert.ok(source.includes(`${route}(`), `${rel} 声明走 ${route}() 但源码里找不到它`);
  }
  assert.deepEqual(missing, [], `未登记的异常→用户文案路径：\n${missing.join('\n')}`);
  // 清单本身必须覆盖评审点名的每一个出口，不许靠删条目让测试变绿。
  for (const rel of Object.keys(USER_TEXT_PRODUCERS)) {
    assert.ok(statSync(join(APP, 'entry', 'src', rel)).isFile(), `清单里的文件已不存在：${rel}（路径漂移就更新清单，不许删）`);
  }
});

test('SRC-05 摘要 / AI 面板的渲染点仍然逐字保留 redactSecrets（清单里的例外才成立）', () => {
  for (const rel of ['pages/Index.ets', 'pages/panes/SchedulePane.ets']) {
    const source = readMain(rel);
    assert.ok(source.includes('redactSecrets(this.summaryError)'), `${rel} 的 summaryError 渲染点必须脱敏`);
    assert.ok(source.includes('redactSecrets(this.aiPanelError)'), `${rel} 的 aiPanelError 渲染点必须脱敏`);
  }
});

test('SRC-06 状态行构造器自身也不回显原文（describeSyncStatus 的提交说明尾巴）', () => {
  const source = readMain('model/syncError.ts');
  const at = source.indexOf('export function describeSyncStatus');
  assert.ok(at > 0);
  const body = source.slice(at, at + 1600);
  assert.ok(body.includes('redactSecrets(view.lastCommitMessage)'),
    '最近提交说明会进状态行，必须过脱敏点');
});

/**
 * b35（评审 P2-7）：把两个云端视图的登记从「文件里出现过 describeError」变成**字段级**断言。
 *
 * 这两页的 `createReason` 是新建请求的拒绝原因，只可能来自三处：清空、store 返回的 typed 中文
 * （`outcome.reason`，本身由纯模型 / 写者的冻结句子构成）、以及本文件的兜底常量。
 * 任何一处改成 `describeError(error)` 之外的原文（`.message` / `String(error)`）都会让这条红。
 */
test('SRC-07 新建请求的失败原因只取冻结句：createReason 的三个来源之外没有第四个', () => {
  for (const rel of ['pages/panes/LocalDshPane.ets', 'pages/Chats.ets']) {
    const source = readMain(rel);
    const assignments = source.match(/this\.createReason\s*=\s*[^;]+;/g) ?? [];
    assert.ok(assignments.length >= 3, `${rel} 必须至少有清空 / 失败 / 兜底三处赋值，实测 ${assignments.length}`);
    for (const line of assignments) {
      const ok = line.includes("this.createReason = '';") ||
        line.includes('this.createReason = outcome.reason;') ||
        line.includes('this.createReason = WRITE_FAILED;');
      assert.ok(ok, `${rel} 的 createReason 只允许取 '' / outcome.reason / WRITE_FAILED，实测：${line}`);
    }
    assert.equal(/this\.createReason\s*=\s*(?:describeError|String\()/.test(source), false,
      `${rel} 不得把原始异常文本写进 createReason`);
  }
});
