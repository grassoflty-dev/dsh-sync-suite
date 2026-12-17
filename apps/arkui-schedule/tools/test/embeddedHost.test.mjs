/**
 * b64 P1a 内嵌本地宿主接线守卫（最小集）：
 *  - 懒启动只挂在两个面板的「本地 DSH」入口：EntryAbility/Home 不得触碰内嵌宿主服务；
 *  - 共享层（Android 产物）不得出现宿主 HAR import 与 LocalHost 路径字面量（平台钩子模式）；
 *  - module.json5 声明面含 singleton/taskKeeping/kernel 开放权限，根 oh-package 锁探针同款 HAR 版本；
 *  - LocalHost 只登记进鸿蒙 main_pages（共享清单不得登记，validate 规则 3 的超集口径）；
 *  - payload resfile 目录与 GENERATED_PATHS 生成物均已 gitignore（overlay 纪律）。
 * 纯文本守卫，不碰设备、不需要构建产物（features 行为沿用 platform.test.mjs 的形状钉子）。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { GENERATED_PATHS } from '../overlay.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = resolve(appRoot, '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const stripSrc = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const ENTRY = read('entry/src/main/ets/entryability/EntryAbility.ets');
const HOME = read('entry/src/main/ets/pages/Home.ets');
const LOCAL_DSH = read('entry/src/main/ets/pages/panes/LocalDshPane.ets');
const SHARED_PF = read('entry/src/main/ets/common/platformFeatures.ets');
const HARMONY_PF = read('entry/src/harmony/ets/common/platformFeatures.ets');
const MODULE = read('entry/src/main/module.json5');

test('P1a: 应用启动路径不启动内嵌宿主（EntryAbility 只经平台钩子通知收尾，Home 零触达）', () => {
  assert.equal(ENTRY.includes('@fellow99/'), false, 'EntryAbility 不得 import 宿主 HAR');
  assert.equal(ENTRY.includes('embeddedHost'), false, 'EntryAbility 不得直接引用内嵌宿主服务文件');
  assert.match(ENTRY, /onPrepareToTerminate\(\): boolean \{[\s\S]*?onEmbeddedHostPrepareTerminate\(\);[\s\S]*?return false;/,
    'EntryAbility 只在将终止时经钩子通知收尾且不拦截终止');
  assert.equal(HOME.includes('EmbeddedHost'), false, 'Home 不得引用内嵌宿主');
  assert.equal(HOME.includes('LocalHost'), false, 'Home 不得引用本地宿主页');
  assert.equal(existsSync(join(appRoot, 'entry/src/main/ets/services/embeddedHost.ets')), false,
    '内嵌宿主服务只能存在于 harmony 覆盖树，不得落入共享源码');
});

test('P1a: 懒启动入口只在合并后的本地 DSH 面板（恰好一处），且走平台钩子（共享层零字面量）', () => {
  const src = LOCAL_DSH;
  assert.equal((src.match(/label: '打开本机 DSH'/g) ?? []).length, 1,
    '合并后的本机 DSH 面板必须恰好一处「打开本机 DSH」入口按钮');
  assert.equal((src.match(/label: '打开本地 DSH'/g) ?? []).length, 0,
    '不得残留旧「打开本地 DSH」按钮');
  assert.equal((src.match(/embeddedHostPageRoute\(\)/g) ?? []).length >= 1, true,
    '路由须经平台钩子');
  assert.equal(/embeddedHostPageRoute\(\)\.length > 0/.test(src), true,
    '入口必须用平台钩子路由非空门控');
  assert.equal(/getFeatures\(\)\.embeddedHost/.test(src), true,
    '入口必须同时受能力开关门控');
  assert.equal(src.includes('pages/LocalHost'), false, '共享层不得出现宿主页路径字面量');
  assert.equal(src.includes('@fellow99/'), false, '共享层不得 import 宿主 HAR');
  // b69 合并入口：宿主内新建会话时选模式（Dots 模式 / 官方对话），app 不预选也不传 preset 路由参数。
  assert.equal(/['"]preset['"]/.test(stripSrc(src)), false,
    '合并入口不得向宿主传 preset 启动意图（宿主无 preset 路由，模式在宿主内创建时选）');
  // 旧的两个面板文件已合并删除，不得有第二处宿主入口。
  assert.equal(existsSync(join(appRoot, 'entry/src/main/ets/pages/panes/DotsPane.ets')), false,
    '旧 DotsPane 已合并删除');
  assert.equal(existsSync(join(appRoot, 'entry/src/main/ets/pages/panes/CloudChatPane.ets')), false,
    '旧 CloudChatPane 已合并删除');
  assert.match(SHARED_PF, /export function embeddedHostPageRoute\(\): string \{\s*\n\s*return '';/,
    '共享平台钩子在 Android 侧必须返回空串（入口不渲染）');
  assert.match(HARMONY_PF, /return 'pages\/LocalHost';/, '鸿蒙平台钩子应返回真实路由');
});

test('P1a: module 声明面（singleton + taskKeeping + kernel 开放权限）与根 HAR 版本锁', () => {
  assert.match(MODULE, /"launchType": "singleton"/, '单实例是随机端口 + 唯一数据目录的前提');
  assert.match(MODULE, /"backgroundModes": \[\s*"taskKeeping"\s*\]/, '长回合防挂起走 taskKeeping');
  assert.match(MODULE, /"compressNativeLibs": true/, 'libnode 压缩打包（探针口径）');
  assert.match(MODULE, /"extractNativeLibs": true/, '原生库安装时解出（探针口径）');
  for (const perm of [
    'ohos.permission.KEEP_BACKGROUND_RUNNING',
    'ohos.permission.PREPARE_APP_TERMINATE',
    'ohos.permission.INHERIT_PARENT_PERMISSION',
    'ohos.permission.kernel.IGNORE_LIBRARY_VALIDATION',
    'ohos.permission.kernel.EXEMPT_ANONYMOUS_EXECUTABLE_MEMORY'
  ]) {
    assert.ok(MODULE.includes(perm), `module.json5 应声明 ${perm}`);
  }
  // JIT ACL 绝不声明：compat/jitless 形态是 P1a 的前提（声明它需要 ACL profile，K2 红线）。
  assert.equal(MODULE.includes('ALLOW_WRITABLE_CODE_MEMORY'), false, '不得声明 JIT ACL 权限');

  const rootPkg = read('oh-package.json5');
  assert.match(rootPkg, /"@fellow99\/node-bridge": "\^0\.2\.0"/, 'node-bridge 版本须与探针逐字一致');
  assert.match(rootPkg, /"@fellow99\/node-runtime": "26\.13\.0"/, 'node-runtime 须严格锁定 26.13.0');
});

test('P1a: LocalHost 只登记鸿蒙清单；覆盖层生成物与载荷目录均已 gitignore', () => {
  const sharedPages = read('entry/src/main/resources/base/profile/main_pages.json');
  const harmonyPages = read('entry/src/harmony/resources/base/profile/main_pages.json');
  assert.equal(sharedPages.includes('LocalHost'), false, '共享清单不得登记 LocalHost（Android 无此页）');
  assert.match(harmonyPages, /"pages\/LocalHost"/, '鸿蒙清单须登记 LocalHost');
  for (const gen of [
    'ets/services/embeddedHost.ets',
    'ets/services/embeddedHostCapabilities.ets',
    'ets/pages/LocalHost.ets',
    'resources/rawfile/boot.html'
  ]) {
    assert.ok(GENERATED_PATHS.includes(gen), `GENERATED_PATHS 应登记 ${gen}`);
  }
  const gitignore = readFileSync(join(repoRoot, '.gitignore'), 'latin1');
  for (const line of [
    'apps/arkui-schedule/entry/src/main/ets/services/embeddedHost.ets',
    'apps/arkui-schedule/entry/src/main/ets/services/embeddedHostCapabilities.ets',
    'apps/arkui-schedule/entry/src/main/ets/pages/LocalHost.ets',
    'apps/arkui-schedule/entry/src/main/resources/rawfile/boot.html',
    '/apps/arkui-schedule/entry/src/main/resources/resfile/dsh-payload/'
  ]) {
    assert.ok(gitignore.includes(line), `.gitignore 应忽略 ${line}`);
  }
});

test('P1a: 内嵌宿主服务在 harmony 树、token 不落日志、ready 三校齐全', () => {
  const svc = read('entry/src/harmony/ets/services/embeddedHost.ets');
  assert.match(svc, /ready\.token === undefined \|\| ready\.token === ''/, '无 token 公告必须拒绝交页');
  assert.match(svc, /info\.at >= notBefore/, 'ready 公告须验新鲜度');
  assert.match(svc, /ready\.schema !== 1/, 'ready 公告须验 schema');
  assert.equal(/log\(`[^`]*\$\{[^}]*url/.test(svc), false, '日志不得拼接 url');
  assert.equal(svc.includes('token='), false, '日志不得拼接 token');
  assert.match(svc, /jitless: true/, 'compat 形态须钉死 jitless');
  assert.match(svc, /flags: '--no-verify-heap --expose-internals',/, 'flags 须为探针同款基线（无 inspector 拼接）');
  assert.equal(svc.includes('--inspect='), false, 'P1a 不开 inspector 端口');
});

/**
 * b64 P1c（新增，不放宽上面任何一条）：真机白色等待屏修复的**宿主侧**钉子。
 *
 * 旧实现用「20 次 × 500 ms = 10 s」一刀切等公告，而实测冷启动光到宿主就绪就要 8.776 s
 * （解包 5.764 s + 引导 3.011 s），余量不到 1.2 s；现在按 `ready.json` 的 `phase` 分段计时
 * （解包 90 s / 引导 60 s），并把「解包 vs 引导」作为 typed 阶段交给准备服务映射。
 */
test('P1c: 公告等待按阶段分段计时（解包 90 s / 引导 60 s），且 marker 快路径可复用', () => {
  const svc = read('entry/src/harmony/ets/services/embeddedHost.ets');
  assert.match(svc, /const PAYLOAD_TIMEOUT_MS: number = 90000;/, '解包段预算 90 s');
  assert.match(svc, /const HOST_TIMEOUT_MS: number = 60000;/, '引导段预算 60 s');
  assert.equal(svc.includes('READY_RETRIES'), false, '旧的次数上限式预算必须消失（会随阶段误判）');
  assert.match(svc, /if \(Date\.now\(\) - stageSince > budget\) \{/, '超预算必须按当前阶段判定');
  assert.match(svc, /info\.phase === 'extracting' \? EmbeddedHostStage\.PAYLOAD/, '解包阶段只能由 ready.json 证明');
  assert.match(svc, /export enum EmbeddedHostStage \{/, '阶段枚举必须存在');
  assert.match(svc, /export function readPayloadMarker\(/, 'marker 快路径必须是可复用的纯本地读');
  assert.match(svc, /elapsedMs: number;/, '快照必须带耗时（页面显示已等待秒数）');
});
