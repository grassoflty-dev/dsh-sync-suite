/**
 * b70 fix-overlay-layering 守卫：
 *   L-1 host.js 的 `--patch` 叠加顺序（用户 user-patch.yml 在前、应用覆盖层在后）、
 *       只加载存在的文件、路径来自 DSH_HOME、文件名与纯模型常量防漂移；
 *   L-2 应用覆盖层（ohos-app-provider.patch.yml）独立于用户 patch：服务只读写应用覆盖层，
 *       foreign 应用覆盖文件原样保留 + typed hint，LocalProvider 边界句仍然成立。
 *
 * 前置：`node ../../node_modules/typescript/bin/tsc -p tools/tsconfig.json`
 */
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { requireOverlayRestored } from './guard.mjs';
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

requireOverlayRestored('overlayLayerOrder.test.mjs');

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const code = (rel) => stripComments(read(rel));

const HOST_JS = read('entry/src/main/resources/resfile/dsh-payload/host.js');
const SERVICE_CODE = code('entry/src/harmony/ets/services/embeddedProvider.ets');
const PAGE_SRC = read('entry/src/harmony/ets/pages/LocalProvider.ets');
const PAGE_CODE = code('entry/src/harmony/ets/pages/LocalProvider.ets');

const {
  EMBEDDED_OVERLAY_DIR,
  EMBEDDED_OVERLAY_FILE,
  PROVIDER_OVERLAY_FOREIGN_HINT,
  OVERLAY_OWNERSHIP_FOREIGN,
  OVERLAY_ACTION_SKIP,
  decideOverlayAction,
  embeddedOverlayPath
} = await import('../.build/model/embeddedProvider.js');

/** host.js 是 CJS 载荷文件，而仓库 package.json 是 `type: module`；按 CommonJS 源码求值。 */
function loadHostLauncher() {
  const module = { exports: {} };
  const fn = new Function('require', 'module', 'exports', HOST_JS);
  fn(createRequire(import.meta.url), module, module.exports);
  return module.exports;
}

const hostLauncher = loadHostLauncher();

/** 造一个只够 host.js 走到 runProfile 的最小 runRoot（假上游包捕获 patchFiles）。 */
function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-host-layering-'));
  const runRoot = join(root, 'run');
  const dshHome = join(root, 'dsh-home');
  mkdirSync(join(runRoot, 'node_modules', '@deepseek-ai', 'dsh'), { recursive: true });
  mkdirSync(join(runRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot'), { recursive: true });
  mkdirSync(dshHome, { recursive: true });
  writeFileSync(
    join(runRoot, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.0', type: 'module' })
  );
  writeFileSync(
    join(runRoot, 'node_modules', '@deepseek-ai', 'dsh', 'profile-boot.js'),
    [
      'export function runProfile(options) {',
      '  globalThis.__dshPatchCapture = options.patchFiles;',
      "  return Promise.resolve({ ctx: { webServer: { port: 43123 }, connection: { authenticatedUrl: (origin) => origin + '/?token=test-token' } } });",
      '}',
      ''
    ].join('\n')
  );
  writeFileSync(
    join(runRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.0.0', main: 'index.mjs' })
  );
  writeFileSync(
    join(runRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'index.mjs'),
    [
      'export function loadProfileDirectory() { return { layers: [] }; }',
      'export function reportSkippedBundles() {}',
      'export function loadLayeredEnv() { return {}; }',
      ''
    ].join('\n')
  );
  return { root, runRoot, dshHome };
}

/** 以给定文件名集合调用真实 host.start()，把捕获到的 patchFiles 交给断言后清理。 */
async function withHost(files, check) {
  const fixture = makeFixture();
  for (const name of files) {
    writeFileSync(join(fixture.dshHome, name), `${name}\n`);
  }
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = fixture.dshHome;
  const ready = [];
  try {
    delete globalThis.__dshPatchCapture;
    await hostLauncher.start({
      runRoot: fixture.runRoot,
      payloadRoot: fixture.runRoot,
      assetDir: fixture.runRoot,
      version: { sha12: '0123456789ab' },
      shims: [],
      sqlite: {},
      compat: {},
      log: () => {},
      writeReady: (payload) => ready.push(payload)
    });
    assert.equal(ready.at(-1)?.phase, 'ready', `host 未就绪：${JSON.stringify(ready.at(-1))}`);
    assert.ok(Array.isArray(globalThis.__dshPatchCapture), 'runProfile 必须收到 patchFiles 数组');
    check(globalThis.__dshPatchCapture, fixture.dshHome);
  } finally {
    delete globalThis.__dshPatchCapture;
    if (previousHome === undefined) {
      delete process.env.DSH_HOME;
    } else {
      process.env.DSH_HOME = previousHome;
    }
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- L-1 host.js 叠加顺序

test('L-1 host.js 两个文件都存在：patchFiles 顺序是 user-patch.yml → ohos-app-provider.patch.yml', async () => {
  await withHost(['user-patch.yml', 'ohos-app-provider.patch.yml'], (patchFiles, dshHome) => {
    assert.deepEqual(patchFiles, [
      join(dshHome, 'user-patch.yml'),
      join(dshHome, 'ohos-app-provider.patch.yml')
    ]);
  });
});

test('L-1 host.js 只有应用覆盖层：只传 ohos-app-provider.patch.yml', async () => {
  await withHost(['ohos-app-provider.patch.yml'], (patchFiles, dshHome) => {
    assert.deepEqual(patchFiles, [join(dshHome, 'ohos-app-provider.patch.yml')]);
  });
});

test('L-1 host.js 只有用户 patch：只传 user-patch.yml', async () => {
  await withHost(['user-patch.yml'], (patchFiles, dshHome) => {
    assert.deepEqual(patchFiles, [join(dshHome, 'user-patch.yml')]);
  });
});

test('L-1 host.js 两个文件都不存在：patchFiles 为空数组', async () => {
  await withHost([], (patchFiles) => {
    assert.deepEqual(patchFiles, []);
  });
});

test('L-1 host.js 与纯模型的应用覆盖层文件名一致，且两个路径都来自 DSH_HOME', () => {
  assert.equal(EMBEDDED_OVERLAY_DIR, 'dsh-home');
  assert.equal(EMBEDDED_OVERLAY_FILE, 'ohos-app-provider.patch.yml');
  assert.equal(embeddedOverlayPath('/data/files'), '/data/files/dsh-home/ohos-app-provider.patch.yml');

  const joined = [...HOST_JS.matchAll(/path\.join\(dshHome, '([^']+)'\)/g)].map((match) => match[1]);
  assert.deepEqual(joined, ['user-patch.yml', 'ohos-app-provider.patch.yml'],
    'host.js 只从 DSH_HOME 拼两个 patch 路径，且用户层在前、应用层在后');
  assert.match(HOST_JS, /const dshHome = process\.env\.DSH_HOME \|\| path\.join\(process\.env\.HOME \|\| '\/', 'dsh-home'\);/,
    'DSH_HOME 仍是 patch 路径根');
  assert.match(HOST_JS, /const appPatch = path\.join\(dshHome, 'ohos-app-provider\.patch\.yml'\);/,
    '应用覆盖层路径必须逐字来自 DSH_HOME');
  assert.match(HOST_JS, /patchFiles: \[userPatch, appPatch\]\.filter\(\(file\) => file !== '' && fs\.existsSync\(file\)\)/,
    '只加载存在的文件，并保持 user → app 的 argv 顺序');
  assert.equal(HOST_JS.includes(`'${EMBEDDED_OVERLAY_FILE}'`), true,
    'host.js 的应用覆盖层文件名必须与 EMBEDDED_OVERLAY_FILE 一致（防漂移）');
});

// ---------------------------------------------------------------- L-2 应用覆盖层独立于用户 patch

test('L-2 服务只读写应用覆盖层：prepareForHost / ownership / clear 均不引用 user-patch.yml', () => {
  assert.equal(/user-patch|userPatch/.test(SERVICE_CODE), false,
    '服务源码（去注释）不得出现 user-patch 路径或变量');
  const ownership = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('private ownership'),
    SERVICE_CODE.indexOf('private writeOwnedOverlay')
  );
  assert.ok(ownership.length > 0);
  assert.equal(/user-patch|userPatch/.test(ownership), false, '所有权检查只看应用覆盖层');
  assert.match(ownership, /embeddedOverlayPath\(context\.filesDir\)/);
  const clear = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('private clearOwnedOverlay'),
    SERVICE_CODE.indexOf('private writeTextAtomically')
  );
  assert.ok(clear.length > 0);
  assert.equal(/user-patch|userPatch/.test(clear), false, '清理只针对应用覆盖层');
  const prepare = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('async prepareForHost'),
    SERVICE_CODE.indexOf('private ownership')
  );
  assert.ok(prepare.length > 0);
  assert.equal(/user-patch|userPatch/.test(prepare), false, '启动准备不得查看用户 patch');
  assert.match(prepare, /buildProviderOverlayWithSession\(check\.projection, sessionId\)/);
  assert.match(prepare, /env\[EMBEDDED_PROVIDER_KEY_ENV\] = key;/);
});

test('L-2 外来应用覆盖文件：hint 指向 ohos-app-provider.patch.yml，foreign 仍永久 SKIP', () => {
  assert.ok(PROVIDER_OVERLAY_FOREIGN_HINT.includes('ohos-app-provider.patch.yml'));
  assert.equal(PROVIDER_OVERLAY_FOREIGN_HINT.includes('user-patch.yml'), false);
  assert.ok(PROVIDER_OVERLAY_FOREIGN_HINT.includes('不覆盖'));
  assert.ok(PROVIDER_OVERLAY_FOREIGN_HINT.includes('仍可启动'));
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_FOREIGN, true), OVERLAY_ACTION_SKIP);
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_FOREIGN, false), OVERLAY_ACTION_SKIP);
});

test('L-2 LocalProvider 显示服务 hint，并保留不覆盖手写 user-patch.yml 的边界句', () => {
  assert.match(PAGE_CODE, /this\.foreignHint = EmbeddedProvider\.get\(\)\.hint\(\);/);
  assert.match(PAGE_CODE, /if \(this\.foreignHint !== ''\) \{\s*\n\s*Text\(this\.foreignHint\)/);
  assert.ok(PAGE_SRC.includes('这里配置本应用嵌入的本机 DSH 使用的模型提供方与 API Key；不会覆盖外部手写的 user-patch.yml。'));
});
