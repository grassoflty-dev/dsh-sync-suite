/**
 * b66 内嵌 dsh-dots 插件的仓库只读指针（`DSH_OHOS_APP_REPO_DIR`）守卫。
 *
 * 设计原文：`.tmp/b65/PEER-VISIBILITY-PLAN.md` §6.1 Slice 1。这里钉住四件事：
 *   E-1 纯模型 `model/embeddedPeer.ts`：常量逐字、`<filesDir>/git-repo` 路径函数、零 SDK / 零 IO / 零凭据；
 *   E-2 `harmony/ets/services/embeddedHost.ets`：恰好一个 env 项、引号键、值由 `embeddedPeerRepoDir(context.filesDir)`
 *       派生、位于 `ensureDirs` 之后与 `runtime.start` 之前、不打印 env、不新增权限、不改启动顺序；
 *   E-3 只读指针：宿主不创建/不写入 `git-repo`，不碰 `.credentials`/密钥，不新增 env 项；
 *   E-4 Android 共享默认路径未动：共享 main 树不 import harmony-only 宿主服务、不出现该 env 名。
 *
 * 前置：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`
 * （纯模型编译到 `tools/.build/model/embeddedPeer.js`；.ets 只做源码级断言）。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { requireOverlayRestored } from './guard.mjs';
import { listFiles, relToEts, stripComments } from './helpers/etsSource.mjs';

requireOverlayRestored('embeddedPeer.test.mjs');

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const readIfExists = (rel) => (existsSync(join(appRoot, rel)) ? read(rel) : '');
const code = (rel) => stripComments(read(rel));
const codeIfExists = (rel) => stripComments(readIfExists(rel));

const {
  EMBEDDED_PEER_REPO_ENV,
  embeddedPeerRepoDir
} = await import('../.build/model/embeddedPeer.js');

const MODEL_REL = 'entry/src/main/ets/model/embeddedPeer.ts';
const MODEL_SRC = readIfExists(MODEL_REL);
const MODEL_CODE = codeIfExists(MODEL_REL);

const HOST_REL = 'entry/src/harmony/ets/services/embeddedHost.ets';
const HOST = read(HOST_REL);
const HOST_CODE = code(HOST_REL);

const MODULE = read('entry/src/main/module.json5');

// ---------------------------------------------------------------- E-1 纯模型：常量 + 路径函数

test('E-1 常量逐字为 DSH_OHOS_APP_REPO_DIR', () => {
  assert.equal(EMBEDDED_PEER_REPO_ENV, 'DSH_OHOS_APP_REPO_DIR');
});

test('E-1 embeddedPeerRepoDir 返回 <filesDir>/git-repo（常规 / 尾斜杠 / 空输入）', () => {
  assert.equal(embeddedPeerRepoDir('/data/storage/el2/base/haps/entry/files'),
    '/data/storage/el2/base/haps/entry/files/git-repo', '常规 filesDir 应拼出 git-repo');
  assert.equal(embeddedPeerRepoDir('/data/files/'), '/data/files/git-repo', '单个尾斜杠应归整');
  assert.equal(embeddedPeerRepoDir('/data/files///'), '/data/files/git-repo', '多个尾斜杠应归整');
  assert.equal(embeddedPeerRepoDir(''), '', '空输入 → 空串');
  assert.equal(embeddedPeerRepoDir('   '), '', '纯空白输入 → 空串');
  assert.equal(embeddedPeerRepoDir('/data/files/').endsWith('/'), false, '结果不以斜杠结尾');
});

test('E-1 纯模型零 SDK / 零 IO / 零引号模板 / 零凭据', () => {
  assert.ok(MODEL_SRC.length > 0, 'model/embeddedPeer.ts 必须存在');
  for (const forbidden of ['@kit.', '@ohos.', 'hilog.', 'console.', 'fileIo', 'preferences', 'fs.']) {
    assert.equal(MODEL_CODE.includes(forbidden), false, `纯模型不得引用 ${forbidden}`);
  }
  for (const writeish of ['mkdirSync', 'writeFile', 'writeText', 'unlinkSync', 'renameSync', 'openSync']) {
    assert.equal(MODEL_CODE.includes(writeish), false, `纯模型不得做 IO：${writeish}`);
  }
  assert.equal(MODEL_SRC.includes('.credentials'), false, '模型不得出现凭据文件字面量');
  assert.equal(MODEL_SRC.includes('DSH_OHOS_APP_API_KEY'), false, '模型不得涉及 provider 密钥 env');
  assert.equal(MODEL_CODE.includes('${'), false, '模型只用静态字符串拼接（不引入模板插值）');
});

// ---------------------------------------------------------------- E-2 宿主接线：恰好一个 env 项 + 引号键 + 顺序

test('E-2 embeddedHost：恰好一个 DSH_OHOS_APP_REPO_DIR env 项，引号键，值由 helper 从 context.filesDir 派生', () => {
  assert.match(HOST_CODE, /import \{ embeddedPeerRepoDir \} from '\.\.\/model\/embeddedPeer';/,
    '必须从纯模型 import embeddedPeerRepoDir');
  const quotedKeyCount = HOST_CODE.split("'DSH_OHOS_APP_REPO_DIR'").length - 1;
  assert.equal(quotedKeyCount, 1, '正好一个引号键 DSH_OHOS_APP_REPO_DIR env 项');
  assert.equal(HOST_CODE.includes('"DSH_OHOS_APP_REPO_DIR"'), false, '不允许双引号写法');
  assert.match(
    HOST_CODE,
    /'DSH_OHOS_APP_REPO_DIR':\s*embeddedPeerRepoDir\(context\.filesDir\)/,
    'env 值必须由 embeddedPeerRepoDir(context.filesDir) 派生（只读指针）'
  );
  const callCount = [...HOST_CODE.matchAll(/embeddedPeerRepoDir\(/g)].length;
  assert.equal(callCount, 1, 'helper 只在 env 项里调用一次');
});

test('E-2 embeddedHost：env 对象只比改造前多出这一个键，其余既有键逐一保留', () => {
  const envStart = HOST_CODE.indexOf('const env: Record<string, string> = {');
  assert.ok(envStart > 0, '必须仍能定位 env 对象字面量');
  const envEnd = HOST_CODE.indexOf('};', envStart);
  assert.ok(envEnd > envStart, 'env 对象字面量必须闭合');
  const envBlock = HOST_CODE.slice(envStart, envEnd);
  const keys = [...envBlock.matchAll(/'([A-Z0-9_]+)'\s*:/g)].map((m) => m[1]);
  assert.deepEqual(keys, [
    'DSH_OHOS_HOME',
    'DSH_HOME',
    'DSH_OHOS_WORKSPACE',
    'DSH_OHOS_APP_LOG',
    'DSH_OHOS_MAILBOX',
    'DSH_OHOS_USER_ROOT',
    'DSH_OHOS_APP_REPO_DIR'
  ], 'env 只允许既有六项 + 新增指针一项，顺序不变');
});

test('E-2 embeddedHost：指针项在 ensureDirs 之后、runtime.start 之前，且不改启动顺序/不打印 env', () => {
  const ensureAt = HOST.indexOf('ensureDirs(context);');
  const providerAt = HOST.indexOf('await EmbeddedProvider.get().prepareForHost(context)');
  const entryAt = HOST.indexOf("'DSH_OHOS_APP_REPO_DIR'");
  const installAt = HOST.indexOf('EmbeddedHostCapabilities.install(runtime.host, context);');
  const optionsAt = HOST.indexOf('const options: NodeRuntimeOptions = {');
  const nodeStartFlagAt = HOST.indexOf('this.nodeStartAttempted = true;');
  const startAt = HOST.indexOf('const started: NodeStartResult = runtime.start(context, options);');
  assert.ok(ensureAt > 0 && providerAt > ensureAt, 'provider 准备仍在 ensureDirs 之后');
  assert.ok(entryAt > providerAt, '指针项必须在 provider 准备之后（不替换 provider env）');
  assert.ok(entryAt > installAt, '指针项位于宿主能力安装之后');
  assert.ok(optionsAt > entryAt, '指针项必须在 options 构建之前进入 env');
  assert.ok(startAt > entryAt, '指针项必须在 runtime.start 之前');
  assert.ok(nodeStartFlagAt > 0 && nodeStartFlagAt < startAt, 'nodeStartAttempted 置位仍在 runtime.start 之前');
  assert.ok(/nodeStartAttempted = true;\s*\n\s*const started: NodeStartResult = runtime\.start\(context, options\);/.test(
    HOST_CODE), 'nodeStartAttempted 与 runtime.start 的相邻顺序不得改变');
  assert.equal(/this\.log\([^)]*DSH_OHOS_APP_REPO_DIR/.test(HOST_CODE), false, '不得打印指针 env');
  assert.equal(/JSON\.stringify\([^)]*env/.test(HOST_CODE), false, '不得序列化 env');
  // provider env 合并仍在（指针项不能顶掉它）。
  assert.match(HOST_CODE, /env\[envKey\] = providerEnv\[envKey\];/, 'provider env 合并必须保留');
});

// ---------------------------------------------------------------- E-3 只读指针 + 零凭据/零权限

test('E-3 embeddedHost：不在 ensureDirs 里建 git-repo、不对指针路径做写操作、不碰凭据', () => {
  const ensureStart = HOST_CODE.indexOf('function ensureDirs(');
  assert.ok(ensureStart > 0, '必须仍能定位 ensureDirs');
  const ensureEnd = HOST_CODE.indexOf('\n}', ensureStart);
  const ensureBlock = HOST_CODE.slice(ensureStart, ensureEnd);
  assert.equal(ensureBlock.includes('embeddedPeerRepoDir'), false, 'ensureDirs 不得创建/触碰仓库指针目录');
  assert.equal(ensureBlock.includes('git-repo'), false, 'ensureDirs 不得涉及 git-repo');
  assert.equal(/fs\.[A-Za-z]+\([^)]*embeddedPeerRepoDir/.test(HOST_CODE), false,
    '宿主不得对指针路径调用任何 fs 操作（只读指针，不写不建）');
  assert.equal(HOST_CODE.includes('.credentials'), false, '宿主源码不得出现凭据文件字面量');
  const pointerAt = HOST_CODE.indexOf("'DSH_OHOS_APP_REPO_DIR'");
  const pointerLine = HOST_CODE.slice(pointerAt, HOST_CODE.indexOf('\n', pointerAt));
  assert.equal(/API_KEY|apiKey|\.credentials/.test(pointerLine), false,
    '指针 env 项不得夹带密钥引用');
  // 宿主不新增对外写权限：权限集合与改造前一致（8 个）。
  const permissions = [...MODULE.matchAll(/ohos\.permission\.[A-Za-z0-9_.]+/g)].map((m) => m[0]).sort();
  assert.deepEqual(permissions, [
    'ohos.permission.GET_NETWORK_INFO',
    'ohos.permission.INHERIT_PARENT_PERMISSION',
    'ohos.permission.INTERNET',
    'ohos.permission.KEEP_BACKGROUND_RUNNING',
    'ohos.permission.PREPARE_APP_TERMINATE',
    'ohos.permission.STYLUS_FRAME_BOOST',
    'ohos.permission.kernel.EXEMPT_ANONYMOUS_EXECUTABLE_MEMORY',
    'ohos.permission.kernel.IGNORE_LIBRARY_VALIDATION'
  ], 'module.json5 不得新增任何权限');
});

// ---------------------------------------------------------------- E-4 Android 共享默认路径未动

test('E-4 共享 main 树不 import harmony-only 宿主服务，也不出现该指针 env 名', () => {
  const sharedSources = listFiles(join(appRoot, 'entry/src/main/ets'), ['.ets', '.ts']);
  assert.ok(sharedSources.length > 0, '共享源码扫描不能为空');
  for (const file of sharedSources) {
    const rel = relToEts(file);
    const source = readFileSync(file, 'utf8');
    for (const pattern of [
      /from\s+'[^']*services\/embeddedHost'/,
      /from\s+'[^']*services\/embeddedHostCapabilities'/,
      /from\s+'[^']*services\/embeddedProvider'/,
      /from\s+'[^']*services\/embeddedPrepare'/,
      /from\s+'[^']*harmony\//
    ]) {
      assert.equal(pattern.test(source), false,
        `${rel} 共享层不得 import harmony-only 模块（${pattern}）`);
    }
    if (rel === 'main/ets/model/embeddedPeer.ts') {
      continue; // 纯模型是共享文件，唯一允许声明该常量字面量
    }
    assert.equal(source.includes('DSH_OHOS_APP_REPO_DIR'), false,
      `${rel} 共享层不得出现内嵌宿主专用 env 名`);
    assert.equal(source.includes('embeddedPeerRepoDir'), false,
      `${rel} 共享层不得引用仅在宿主侧接线的指针函数`);
  }
  // 内嵌宿主仍只存在于 harmony 覆盖树（共享 main 树不得出现这份服务）。
  assert.equal(existsSync(join(appRoot, 'entry/src/main/ets/services/embeddedHost.ets')), false,
    '内嵌宿主不得落入共享 main 树');
});
