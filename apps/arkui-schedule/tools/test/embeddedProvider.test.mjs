/**
 * b65 本机 DSH 模型配置（provider + API Key）的守卫。
 *
 * 设计原文：`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`。这里钉住六件事：
 *   P-1 纯模型 `model/embeddedProvider.ts`：三行覆盖配置（含第三行停用上游 Models 设置 UI）、无密钥参数、URL/模型校验、状态文案、所有权判定；
 *   P-2 `services/embeddedProvider.ets`：独立偏好存储、原子写应用覆盖文件 + 应用自有标记、密钥只进 env、
 *       外来应用覆盖文件 `ohos-app-provider.patch.yml` 绝不覆盖、未配置只清应用自有的文件、无日志；
 *   P-3 `embeddedHost.ets`：provider 准备在 `ensureDirs` 之后、`runtime.start` 之前，env 合并、不打印；
 *   P-4 `pages/LocalProvider.ets`：密码框写入式密钥、只回显 presence、边界句逐字、无日志；
 *   P-5 平台钩子 / 路由 / Android no-op / 覆盖层生成物登记；
 *   P-6 脱敏与凭据卫生登记。
 *
 * 前置：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`
 * （纯模型编译到 `tools/.build/model/embeddedProvider.js`；.ets 只做源码级断言）。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { GENERATED_PATHS } from '../overlay.mjs';
import { requireOverlayRestored } from './guard.mjs';
import { listFiles, relToEts, stripComments } from './helpers/etsSource.mjs';

// 模型源码里的相对 import 不带 `.js`（tsc 输出仍保持该写法）；Node ESM 加载时补后缀。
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

requireOverlayRestored('embeddedProvider.test.mjs');

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = resolve(appRoot, '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const readIfExists = (rel) => (existsSync(join(appRoot, rel)) ? read(rel) : '');
const code = (rel) => stripComments(read(rel));
const codeIfExists = (rel) => stripComments(readIfExists(rel));

const {
  AI_PROVIDERS,
  CUSTOM_PROVIDER_ID,
  DEFAULT_PROVIDER_ID
} = await import('../.build/model/aiProvider.js');
const { AI_SESSION_HEADER, newAiSessionId } = await import('../.build/model/aiRequest.js');
const {
  EMBEDDED_APP_PROVIDER_ROUTE,
  EMBEDDED_PROVIDER_KEY_ENV,
  EMBEDDED_PROVIDER_SESSION_HEADER,
  EMBEDDED_MODELS_UI_ROW_ID,
  OPENCODE_GO_PROVIDER_ID,
  PROVIDER_SESSION_INVALID_MESSAGE,
  EMBEDDED_OVERLAY_DIR,
  EMBEDDED_OVERLAY_FILE,
  EMBEDDED_OVERLAY_MARKER_FILE,
  EMBEDDED_OVERLAY_MARKER_TEXT,
  EMBEDDED_PROVIDER_PREFS_NAME,
  EMBEDDED_PROVIDER_PROTOCOL,
  PROVIDER_STATUS_CONFIGURED,
  PROVIDER_STATUS_UNCONFIGURED,
  PROVIDER_BOUNDARY_TEXT,
  PROVIDER_REOPEN_TEXT,
  PROVIDER_KEY_PLACEHOLDER,
  PROVIDER_KEY_REQUIRED_MESSAGE,
  PROVIDER_KEY_NEWLINE_MESSAGE,
  PROVIDER_OVERLAY_FOREIGN_HINT,
  PROVIDER_OVERLAY_WRITE_FAILED_HINT,
  OVERLAY_OWNERSHIP_ABSENT,
  OVERLAY_OWNERSHIP_OWNED,
  OVERLAY_OWNERSHIP_FOREIGN,
  OVERLAY_ACTION_WRITE,
  OVERLAY_ACTION_CLEAR,
  OVERLAY_ACTION_SKIP,
  buildProviderOverlay,
  buildProviderOverlayWithSession,
  validateEmbeddedProvider,
  decideOverlayOwnership,
  decideOverlayAction,
  providerStatusLabel,
  normalizeProviderKey,
  isProviderConfigured,
  saveKeyProblem,
  canRemoveOverlayMarker,
  embeddedOverlayPath,
  embeddedProviderMarkerPath
} = await import('../.build/model/embeddedProvider.js');

const SENTINEL = 'sk-SENTINEL-DO-NOT-LEAK-0123456789abcdef';
const DEEPSEEK = AI_PROVIDERS[0];
const PROJECTION = {
  providerId: DEEPSEEK.id,
  model: DEEPSEEK.models[0].id,
  baseURL: DEEPSEEK.baseURL,
  label: DEEPSEEK.label
};

const MODEL_SRC = readIfExists('entry/src/main/ets/model/embeddedProvider.ts');
const MODEL_CODE = codeIfExists('entry/src/main/ets/model/embeddedProvider.ts');
const HOST = read('entry/src/harmony/ets/services/embeddedHost.ets');
const HOST_CODE = code('entry/src/harmony/ets/services/embeddedHost.ets');
const SERVICE_SRC = readIfExists('entry/src/harmony/ets/services/embeddedProvider.ets');
const SERVICE_CODE = codeIfExists('entry/src/harmony/ets/services/embeddedProvider.ets');
const PAGE_SRC = readIfExists('entry/src/harmony/ets/pages/LocalProvider.ets');
const PAGE_CODE = codeIfExists('entry/src/harmony/ets/pages/LocalProvider.ets');
const SHARED_PF = read('entry/src/main/ets/common/platformFeatures.ets');
const HARMONY_PF = read('entry/src/harmony/ets/common/platformFeatures.ets');
const SETTINGS_API = read('entry/src/main/ets/pages/SettingsApi.ets');
const SETTINGS_ROOT = read('entry/src/main/ets/pages/Settings.ets');
const SHARED_PAGES = read('entry/src/main/resources/base/profile/main_pages.json');
const HARMONY_PAGES = read('entry/src/harmony/resources/base/profile/main_pages.json');
const MODULE = read('entry/src/main/module.json5');
const GITIGNORE = readFileSync(join(repoRoot, '.gitignore'), 'latin1');

// ---------------------------------------------------------------- P-1 纯模型：约定与覆盖文件

test('P-1 常量：DSH 路由 ohos-app、密钥引用 DSH_OHOS_APP_API_KEY、覆盖文件路径', () => {
  assert.equal(EMBEDDED_APP_PROVIDER_ROUTE, 'ohos-app');
  assert.equal(EMBEDDED_PROVIDER_KEY_ENV, 'DSH_OHOS_APP_API_KEY');
  assert.equal(EMBEDDED_OVERLAY_DIR, 'dsh-home');
  assert.equal(EMBEDDED_OVERLAY_FILE, 'ohos-app-provider.patch.yml');
  assert.equal(EMBEDDED_PROVIDER_PROTOCOL, 'openai-completions');
  assert.ok(EMBEDDED_PROVIDER_PREFS_NAME.length > 0);
  assert.notEqual(EMBEDDED_PROVIDER_PREFS_NAME, 'schedule_settings');
  assert.equal(embeddedOverlayPath('/data/files'), '/data/files/dsh-home/ohos-app-provider.patch.yml');
  assert.equal(embeddedProviderMarkerPath('/data/files'), `/data/files/dsh-home/${EMBEDDED_OVERLAY_MARKER_FILE}`);
  assert.equal(EMBEDDED_OVERLAY_MARKER_TEXT.length > 0, true);
});

test('P-1 纯模型零 SDK / 零日志 / 零凭据文件字面量', () => {
  assert.ok(MODEL_SRC.length > 0, 'model/embeddedProvider.ts 必须存在');
  for (const forbidden of ['@kit.', '@ohos.', 'hilog.', 'console.', 'fileIo', 'preferences']) {
    assert.equal(MODEL_CODE.includes(forbidden), false, `纯模型不得引用 ${forbidden}`);
  }
  assert.equal(MODEL_SRC.includes('.credentials.yaml'), false, '模型不得出现凭据文件字面量');
});

test('P-1 覆盖文件恰好三行：llm-pi-ai 的 ohos-app 路由 + agent-default-model + ui-settings-models 停用行', () => {
  const text = buildProviderOverlay(PROJECTION);
  const rows = JSON.parse(text);
  assert.ok(Array.isArray(rows), '覆盖文件必须是一个 JSON 数组');
  assert.equal(rows.length, 3, '覆盖文件只允许三行');
  assert.equal(rows[0].id, 'llm-pi-ai');
  assert.equal(rows[1].id, 'agent-default-model');
  assert.deepEqual(rows[2], { id: 'ui-settings-models', disabled: true },
    '第三行只按 id 停用上游 Models 设置 UI');
  assert.equal(EMBEDDED_MODELS_UI_ROW_ID, 'ui-settings-models', '停用行 id 必须逐字固定');

  const providers = rows[0].config.providers;
  assert.deepEqual(Object.keys(providers), [EMBEDDED_APP_PROVIDER_ROUTE], 'providers 只能有 ohos-app 一个路由');
  const route = providers[EMBEDDED_APP_PROVIDER_ROUTE];
  assert.equal(route.displayName, DEEPSEEK.label);
  assert.equal(route.api, 'openai-completions');
  assert.equal(route.baseURL, DEEPSEEK.baseURL);
  assert.equal(route.apiKeyEnv, EMBEDDED_PROVIDER_KEY_ENV);
  assert.equal(route.apiKeyEnv, 'DSH_OHOS_APP_API_KEY', '密钥引用名必须逐字钉住');
  assert.deepEqual(route.models, [{ id: PROJECTION.model, name: PROJECTION.model }]);
  assert.equal(Array.isArray(route.models) && route.models.length, 1, '只声明一个模型');
  assert.deepEqual(rows[1].config, { provider: EMBEDDED_APP_PROVIDER_ROUTE, model: PROJECTION.model });
  assert.equal(text.endsWith('\n'), true, '覆盖文件以换行结尾');
  assert.equal(text.includes('.credentials.yaml'), false);
});

test('P-1 构建器只接受投影（四字段），输入里混入的密钥哨兵不会出现在输出', () => {
  // 函数签名只允许一个参数；没有第二参数可以传 key。
  assert.equal(buildProviderOverlay.length, 1, 'buildProviderOverlay 只能接收投影一个参数');
  assert.deepEqual(
    Object.keys(PROJECTION).sort(),
    ['baseURL', 'label', 'model', 'providerId'],
    '投影只允许这四个字段（没有 key 字段）'
  );
  const text = buildProviderOverlay({ ...PROJECTION, apiKey: SENTINEL });
  assert.equal(text.includes(SENTINEL), false, '密钥哨兵不得进入覆盖文件');
  assert.equal(text.includes('"apiKey"'), false, '覆盖文件不得有 apiKey 字段（只能有 apiKeyEnv 引用名）');
  assert.equal(text.includes('apiKeyEnv'), true, '必须保留 apiKeyEnv 引用名');
  assert.equal(JSON.stringify(PROJECTION).includes(SENTINEL), false);
});

// ---------------------------------------------------------------- b70 模块 1：OpenCode Go 会话头

const OPENCODE_GO = AI_PROVIDERS.find((preset) => preset.id === 'opencode-go');
const OPENCODE_PROJECTION = {
  providerId: OPENCODE_GO.id,
  model: OPENCODE_GO.models[0].id,
  baseURL: OPENCODE_GO.baseURL,
  label: OPENCODE_GO.label
};

test('P-1b OpenCode Go 覆盖文件携带 x-opencode-session（仅该源），仍是三行且无密钥', () => {
  assert.equal(OPENCODE_GO.id, 'opencode-go', 'AI_PROVIDERS 的 id 必须逐字是 opencode-go');
  assert.equal(OPENCODE_GO_PROVIDER_ID, 'opencode-go');
  assert.equal(OPENCODE_GO_PROVIDER_ID, OPENCODE_GO.id);
  assert.equal(EMBEDDED_PROVIDER_SESSION_HEADER, AI_SESSION_HEADER, '头名必须与应用侧 AI 请求同一来源');
  assert.equal(EMBEDDED_PROVIDER_SESSION_HEADER, 'x-opencode-session');
  const sessionId = newAiSessionId();
  assert.match(sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  const text = buildProviderOverlayWithSession(OPENCODE_PROJECTION, sessionId);
  const rows = JSON.parse(text);
  assert.equal(rows.length, 3, '覆盖文件仍恰好三行');
  assert.equal(rows[0].id, 'llm-pi-ai');
  assert.equal(rows[1].id, 'agent-default-model');
  assert.deepEqual(rows[2], { id: 'ui-settings-models', disabled: true }, '第三行仍是 Models UI 停用行');
  const route = rows[0].config.providers[EMBEDDED_APP_PROVIDER_ROUTE];
  assert.deepEqual(route.headers, { [AI_SESSION_HEADER]: sessionId }, 'OpenCode Go 路由必须带会话头');
  assert.equal(route.headers[EMBEDDED_PROVIDER_SESSION_HEADER], sessionId);
  assert.equal(route.api, 'openai-completions');
  assert.equal(route.baseURL, OPENCODE_GO.baseURL);
  assert.equal(route.apiKeyEnv, EMBEDDED_PROVIDER_KEY_ENV);
  assert.equal(Array.isArray(route.models) && route.models.length, 1);
  assert.deepEqual(rows[1].config, { provider: EMBEDDED_APP_PROVIDER_ROUTE, model: OPENCODE_PROJECTION.model });
  assert.equal(text.includes(SENTINEL), false, '覆盖文件不得含密钥');
  assert.equal(text.includes('"apiKey"'), false, '覆盖文件不得有 apiKey 字段');
  assert.equal(text.endsWith('\n'), true);

  // 单参数构建器不给 OpenCode Go 编造会话标识：缺会话标识 fail-closed。
  assert.throws(() => buildProviderOverlay(OPENCODE_PROJECTION), /会话标识/);
});

test('P-1b 非 OpenCode Go 源不写 headers：会话 id 即使传入也不进覆盖文件', () => {
  const sessionId = newAiSessionId();
  for (const preset of AI_PROVIDERS) {
    if (preset.id === OPENCODE_GO_PROVIDER_ID) {
      continue;
    }
    const model = preset.id === CUSTOM_PROVIDER_ID ? 'my-model' : preset.models[0].id;
    const baseURL = preset.id === CUSTOM_PROVIDER_ID ? 'https://my.example.com/v1' : preset.baseURL;
    const projection = validateEmbeddedProvider({ providerId: preset.id, model, baseURL }).projection;
    for (const text of [
      buildProviderOverlayWithSession(projection, sessionId),
      buildProviderOverlayWithSession(projection, '')
    ]) {
      const rows = JSON.parse(text);
      assert.equal(rows.length, 3);
      assert.deepEqual(rows[2], { id: 'ui-settings-models', disabled: true },
        `${preset.id} 的覆盖文件第三行仍是 Models UI 停用行`);
      const route = rows[0].config.providers[EMBEDDED_APP_PROVIDER_ROUTE];
      assert.equal('headers' in route, false, `${preset.id} 不得带 headers`);
      assert.equal(text.includes('x-opencode-session'), false, `${preset.id} 覆盖文件不得出现会话头`);
      assert.equal(text.includes(sessionId), false);
      assert.equal(text.includes(SENTINEL), false);
    }
  }
});

test('P-1b 会话 id 校验 fail-closed：空/空白/换行/制表/非 ASCII/控制字符一律拒绝，合法 UUID 通过', () => {
  assert.ok(PROVIDER_SESSION_INVALID_MESSAGE.length > 0, '拒绝原因必须是 static 文案');
  for (const bad of ['', '   ', 'abc def', 'abc\ndef', 'abc\rdef', 'abc\tdef', 'abc\u0000def', 'sk-中文', 'abc\u007f']) {
    assert.throws(
      () => buildProviderOverlayWithSession(OPENCODE_PROJECTION, bad),
      /会话标识/,
      `应拒绝会话 id：${JSON.stringify(bad)}`
    );
  }
  const ok = newAiSessionId();
  const route = JSON.parse(buildProviderOverlayWithSession(OPENCODE_PROJECTION, ok))
    [0].config.providers[EMBEDDED_APP_PROVIDER_ROUTE];
  assert.equal(route.headers[EMBEDDED_PROVIDER_SESSION_HEADER], ok);
  // 会话 id 不是密钥：任何字符串里都不得混入哨兵密钥。
  for (const projection of [OPENCODE_PROJECTION, PROJECTION]) {
    const text = buildProviderOverlayWithSession(projection, ok);
    assert.equal(text.includes(SENTINEL), false);
  }
});

test('P-1c prepareForHost 仅在 OpenCode Go 时用进程内会话 id 构建覆盖文件（不持久化、不打印）', () => {
  assert.match(SERVICE_CODE, /import \{ currentAiSessionId \} from '\.\.\/model\/aiRequest';/);
  assert.match(SERVICE_CODE, /OPENCODE_GO_PROVIDER_ID/);
  const prepBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('async prepareForHost'),
    SERVICE_CODE.indexOf('private ownership')
  );
  assert.match(prepBlock, /const sessionId: string = check\.projection\.providerId === OPENCODE_GO_PROVIDER_ID\s*\n?\s*\? currentAiSessionId\(\)\s*\n?\s*: '';/,
    '只有 OpenCode Go 才取进程内会话 id（其它源为空串）');
  assert.match(prepBlock, /buildProviderOverlayWithSession\(check\.projection, sessionId\)/);
  assert.equal(/sessionId[^\n]*apiKey|apiKey[^\n]*sessionId/i.test(SERVICE_CODE), false, '会话 id 与密钥不得混用');
  assert.equal(/put\([^)]*session/i.test(SERVICE_CODE), false, '会话 id 不得写入偏好（不是凭据，只活在本进程）');
  assert.equal(/log\([^)]*session/i.test(SERVICE_CODE), false, '会话 id 不得进日志');
});

test('P-1d 第三行只按 id 停用上游 Models 设置 UI；无密钥字段，来源与未验证事实写进注释', () => {
  // 第三行是静态开关：没有 config（因此没有密钥/请求头字段），只是 disabled。
  for (const projection of [PROJECTION, {
    providerId: CUSTOM_PROVIDER_ID,
    model: 'my-model',
    baseURL: 'https://my.example.com/v1',
    label: '自定义（OpenAI 兼容）'
  }]) {
    const text = buildProviderOverlay(projection);
    const rows = JSON.parse(text);
    assert.equal(rows.length, 3, '任意源的覆盖文件都是三行');
    assert.deepEqual(rows[2], { id: EMBEDDED_MODELS_UI_ROW_ID, disabled: true });
    assert.deepEqual(Object.keys(rows[2]).sort(), ['disabled', 'id'], '第三行只有 id / disabled 两个键');
    assert.equal(rows[2].disabled, true, '第三行必须真的是 disabled: true');
    assert.equal(Object.prototype.hasOwnProperty.call(rows[2], 'config'), false, '第三行不得带 config');
    for (const secret of [SENTINEL, '"apiKey":', 'x-opencode-session']) {
      assert.equal(text.includes(secret), false, `覆盖文件不得含密钥 / 会话头字段「${secret}」`);
    }
  }
  // 注释里写明上游行存在（rc.3 payload 的 dsh-web-app/cordis.patch.yml 335–336 行）与设备渲染未验证，
  // 并且明确作用域只在被内嵌 host.js 加载的应用覆盖层。
  assert.ok(MODEL_SRC.includes('@deepseek-ai/dsh-client-ui-settings-models'),
    '注释必须写明上游插件包名（行存在性来源）');
  assert.ok(MODEL_SRC.includes('dsh-web-app/cordis.patch.yml'), '注释必须指向随包 payload 的 cordis.patch.yml');
  assert.ok(MODEL_SRC.includes('host.js'), '注释必须说明覆盖层只由内嵌 host.js 加载');
  assert.ok(/unverified/i.test(MODEL_SRC), '注释必须标明设备渲染尚未验证（unverified）');
});

test('P-1 五个预设都映射到各自预设 baseURL；模型可编辑（不要求在白名单内）', () => {
  assert.equal(AI_PROVIDERS.length, 5);
  for (const preset of AI_PROVIDERS) {
    const model = preset.id === CUSTOM_PROVIDER_ID ? 'my-model' : preset.models[0].id;
    const baseURL = preset.id === CUSTOM_PROVIDER_ID ? 'https://my.example.com/v1' : '';
    const check = validateEmbeddedProvider({ providerId: preset.id, model, baseURL });
    assert.equal(check.ok, true, `${preset.id} 应通过校验：${check.message}`);
    assert.equal(check.projection.providerId, preset.id);
    assert.equal(check.projection.label, preset.label);
    assert.equal(check.projection.model, model);
    assert.equal(check.projection.baseURL, preset.id === CUSTOM_PROVIDER_ID ? 'https://my.example.com/v1' : preset.baseURL);
  }
  // 可编辑模型名：不在预设列表里也接受（保留 trim）。
  const customModel = validateEmbeddedProvider({ providerId: 'deepseek', model: '  deepseek-next  ', baseURL: '' });
  assert.equal(customModel.ok, true);
  assert.equal(customModel.projection.model, 'deepseek-next');
});

test('P-1 自定义源 URL：归一化并拒绝空/非 http(s)/userinfo/query/fragment', () => {
  const okCustom = validateEmbeddedProvider({
    providerId: CUSTOM_PROVIDER_ID,
    model: 'm',
    baseURL: '  My.Example.com/v1/  '
  });
  assert.equal(okCustom.ok, true, okCustom.message);
  assert.equal(okCustom.projection.baseURL, 'https://my.example.com/v1');

  for (const bad of [
    '',
    'ftp://example.com/v1',
    'https://user:pass@example.com/v1',
    'https://user@example.com/v1',
    'https://example.com/v1?x=1',
    'https://example.com/v1#fragment'
  ]) {
    const check = validateEmbeddedProvider({ providerId: CUSTOM_PROVIDER_ID, model: 'm', baseURL: bad });
    assert.equal(check.ok, false, `自定义 URL 应被拒绝：${bad}`);
    assert.ok(check.message.length > 0, '拒绝必须带 typed 中文原因');
    assert.equal(check.projection.baseURL, '', '拒绝时投影为空');
  }
});

test('P-1 模型 id 为空 / 含空白 / 换行一律拒绝；未知 provider 拒绝', () => {
  for (const bad of ['', '   ', 'bad model', 'bad\nmodel', 'bad\tmodel']) {
    const check = validateEmbeddedProvider({ providerId: 'deepseek', model: bad, baseURL: '' });
    assert.equal(check.ok, false, `模型应被拒绝：${JSON.stringify(bad)}`);
  }
  const unknown = validateEmbeddedProvider({ providerId: 'not-a-provider', model: 'm', baseURL: '' });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.message.length > 0);
  // findProvider 的未知回落不能悄悄放过覆盖文件里的 provider id。
  assert.notEqual(unknown.projection.providerId, 'deepseek');
});

test('P-1 构建器独立校验：无效投影抛 typed 错误；非自定义源不得换地址', () => {
  assert.throws(
    () => buildProviderOverlay({ ...PROJECTION, model: '' }),
    /模型/,
    '空模型必须在构建器里被拒绝'
  );
  assert.throws(
    () => buildProviderOverlay({ ...PROJECTION, baseURL: 'https://user:pass@evil.example.com/v1' }),
    /接口地址/,
    '带账号信息的地址必须被拒绝'
  );
  assert.throws(
    () => buildProviderOverlay({ ...PROJECTION, baseURL: 'https://evil.example.com/v1' }),
    /预设|接口地址/,
    '预设源不得被改成任意地址（只有自定义源可改）'
  );
  assert.throws(
    () => buildProviderOverlay({ ...PROJECTION, label: '   ' }),
    /显示名|名称/,
    '空显示名必须被拒绝'
  );
  const custom = buildProviderOverlay({
    providerId: CUSTOM_PROVIDER_ID,
    model: 'm',
    baseURL: 'https://my.example.com/v1/',
    label: '自定义（OpenAI 兼容）'
  });
  assert.equal(JSON.parse(custom)[0].config.providers[EMBEDDED_APP_PROVIDER_ROUTE].baseURL, 'https://my.example.com/v1');
});

test('P-1 密钥归一化：去空白、拒绝换行（env 换行会被桥丢弃并告警）', () => {
  assert.equal(normalizeProviderKey(`  ${SENTINEL}  `), SENTINEL);
  assert.equal(normalizeProviderKey(''), '');
  assert.equal(normalizeProviderKey('   '), '');
  assert.equal(normalizeProviderKey('sk-a\nb'), '');
  assert.equal(normalizeProviderKey('sk-a\rb'), '');
});

test('P-1 状态文案逐字：已配置 / 未配置 / 边界句 / 重开应用提示 / 占位符', () => {
  assert.equal(providerStatusLabel(true), '已配置');
  assert.equal(providerStatusLabel(false), '未配置');
  assert.equal(PROVIDER_STATUS_CONFIGURED, '已配置');
  assert.equal(PROVIDER_STATUS_UNCONFIGURED, '未配置');
  assert.equal(PROVIDER_BOUNDARY_TEXT, '修改后下次启动本机 DSH 生效');
  assert.equal(PROVIDER_KEY_PLACEHOLDER, '已保存（不显示）');
  assert.ok(PROVIDER_REOPEN_TEXT.includes('重新打开'), '宿主已启动时必须提示重开应用');
  assert.ok(PROVIDER_OVERLAY_FOREIGN_HINT.includes('不覆盖'), '外来文件提示必须说明未覆盖');
  assert.ok(PROVIDER_OVERLAY_FOREIGN_HINT.includes('ohos-app-provider.patch.yml'),
    '外来应用覆盖文件提示必须指向应用覆盖层文件名');
  assert.equal(PROVIDER_OVERLAY_FOREIGN_HINT.includes('user-patch.yml'), false,
    '外来应用覆盖文件提示不得误指用户手写 user-patch.yml');
});

test('P-1 覆盖文件所有权：缺失=absent；有文件且标记匹配=owned；其余一律 foreign', () => {
  assert.equal(decideOverlayOwnership(false, ''), OVERLAY_OWNERSHIP_ABSENT);
  assert.equal(decideOverlayOwnership(false, EMBEDDED_OVERLAY_MARKER_TEXT), OVERLAY_OWNERSHIP_ABSENT);
  assert.equal(decideOverlayOwnership(true, EMBEDDED_OVERLAY_MARKER_TEXT), OVERLAY_OWNERSHIP_OWNED);
  assert.equal(decideOverlayOwnership(true, `  ${EMBEDDED_OVERLAY_MARKER_TEXT}\n`), OVERLAY_OWNERSHIP_OWNED);
  assert.equal(decideOverlayOwnership(true, ''), OVERLAY_OWNERSHIP_FOREIGN);
  assert.equal(decideOverlayOwnership(true, 'hand-written'), OVERLAY_OWNERSHIP_FOREIGN);
});

test('P-1 所有权动作：foreign 永不写/删；owned 已配置=覆盖、未配置=清理；absent 已配置=新建', () => {
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_FOREIGN, true), OVERLAY_ACTION_SKIP);
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_FOREIGN, false), OVERLAY_ACTION_SKIP);
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_OWNED, true), OVERLAY_ACTION_WRITE);
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_OWNED, false), OVERLAY_ACTION_CLEAR);
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_ABSENT, true), OVERLAY_ACTION_WRITE);
  assert.equal(decideOverlayAction(OVERLAY_OWNERSHIP_ABSENT, false), OVERLAY_ACTION_CLEAR);
});

// ---------------------------------------------------------------- P-2 服务：独立存储 / 密钥只进 env / 外来文件保护

test('P-2 服务存在且无 hilog/console；独立偏好文件名，不碰 settingsStore', () => {
  assert.ok(SERVICE_SRC.length > 0, 'harmony/ets/services/embeddedProvider.ets 必须存在');
  for (const line of SERVICE_CODE.split('\n')) {
    assert.equal(/console\.(log|info|warn|error|debug)/.test(line), false, `服务里有 console：${line.trim()}`);
    assert.equal(/hilog\.(debug|info|warn|error|fatal)/.test(line), false, `服务里有 hilog：${line.trim()}`);
  }
  assert.ok(SERVICE_CODE.includes('EMBEDDED_PROVIDER_PREFS_NAME'), '必须用专用偏好文件名');
  assert.equal(SERVICE_CODE.includes('settingsStore'), false, '服务不得读写 settingsStore');
  assert.equal(SERVICE_CODE.includes('ScheduleSettings'), false, '服务不得触碰 ScheduleSettings');
  assert.equal(SERVICE_CODE.includes('.credentials.yaml'), false, '服务不得出现凭据文件字面量');
  assert.equal(SERVICE_CODE.includes('CUSTOM_PROVIDER_ID'), false, '服务不需要自己分支 provider 类型（纯模型负责）');
});

test('P-2 服务只通过统一校验构建覆盖文件；密钥仅作为 env 值且只在已配置时注入', () => {
  assert.match(SERVICE_CODE, /validateEmbeddedProvider\(/, '必须用纯模型校验保存/准备');
  assert.match(SERVICE_CODE, /buildProviderOverlayWithSession\(check\.projection, sessionId\)/, '覆盖文件只能由四字段投影 + 会话 id 构建');
  assert.match(
    SERVICE_CODE,
    /if \(config\.keyPresent\) \{\s*\n\s*const key: string = await this\.readKey\(context\);\s*\n\s*if \(key !== ''\) \{\s*\n\s*env\[EMBEDDED_PROVIDER_KEY_ENV\] = key;/,
    '密钥只在已保存时读入并写入 env，键名用常量'
  );
  // 覆盖文件中不得出现 key 值：唯一写入覆盖文件的内容来自 buildProviderOverlay(投影)。
  const overlayCall = SERVICE_CODE.slice(SERVICE_CODE.indexOf('const overlay: string = buildProviderOverlayWithSession'));
  assert.ok(overlayCall.length > 0);
  assert.equal(/apiKey|readKey|KEY_API_KEY/.test(overlayCall.slice(0, 300)), false,
    '覆盖文件内容不得混入密钥/密钥读取');
  // 错误文案与提示不得拼密钥：无模板串/拼接把 key 放进 message/hint。
  assert.equal(/\$\{[^}]*\bkey\b[^}]*\}/.test(SERVICE_CODE), false, '不得把 key 插值进任何字符串');
  assert.equal(/throw\s+[^;]*key/.test(SERVICE_CODE), false, '错误里不得带 key');
  // 读取的密钥只作为 env 值使用，不落任何 getter 返回值。
  assert.equal(/return\s+\{[^}]*apiKey/.test(SERVICE_CODE), false, '不得把密钥放进返回对象（只能返回 keyPresent 布尔）');
});

test('P-2 偏好里只返回 presence：loadConfig 返回四字段且没有密钥字段', () => {
  assert.match(SERVICE_CODE, /export interface EmbeddedProviderConfigView \{[\s\S]*?keyPresent: boolean;[\s\S]*?\}/,
    '读取视图必须只有 keyPresent 布尔');
  const viewBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('export interface EmbeddedProviderConfigView'),
    SERVICE_CODE.indexOf('export interface EmbeddedProviderSaveInput')
  );
  assert.equal(/apiKey\s*:\s*string/.test(viewBlock), false, '读取视图不得带密钥字段');
  assert.match(SERVICE_CODE, /keyPresent: key\.length > 0/, 'presence 由布尔派生（只读一个 key 变量）');
});

test('P-2 原子写覆盖文件 + 应用自有标记；标记只由常量写入', () => {
  assert.match(SERVICE_CODE, /private writeOwnedOverlay\(/);
  assert.match(SERVICE_CODE, /let file: fs\.File \| null = null;/, '写文件用临时文件句柄');
  assert.match(SERVICE_CODE, /fs\.renameSync\(tmpPath, path\)/, '覆盖文件必须先写临时文件再 rename');
  assert.match(SERVICE_CODE, /EMBEDDED_OVERLAY_MARKER_TEXT/, '必须写应用自有标记');
  assert.match(SERVICE_CODE, /embeddedProviderMarkerPath\(context\.filesDir\)/, '标记路径来自纯模型');
  assert.match(SERVICE_CODE, /embeddedOverlayPath\(context\.filesDir\)/, '覆盖文件路径来自纯模型');
  // 不直接写 .credentials.yaml / 不调用 chmod 之类绕过方案。
  assert.equal(SERVICE_CODE.includes('chmod'), false);
  assert.equal(SERVICE_CODE.includes('writeFile'), false, '只允许自己的原子写实现');
});

test('P-2 外来应用覆盖文件 ohos-app-provider.patch.yml 绝不覆盖：SKIP 分支先于任何写操作，返回 typed hint', () => {
  const ownership = SERVICE_CODE.indexOf('decideOverlayAction(ownership, configured)');
  const skip = SERVICE_CODE.indexOf('action === OVERLAY_ACTION_SKIP');
  const clear = SERVICE_CODE.indexOf('action === OVERLAY_ACTION_CLEAR');
  const write = SERVICE_CODE.indexOf('this.writeOwnedOverlay(context, overlay, ownership)');
  assert.ok(ownership > 0 && skip > ownership, '必须先做所有权动作判定');
  assert.ok(clear > skip && write > clear, 'SKIP → CLEAR → WRITE 的顺序固定');
  assert.match(
    SERVICE_CODE,
    /if \(action === OVERLAY_ACTION_SKIP\) \{[\s\S]*?PROVIDER_OVERLAY_FOREIGN_HINT[\s\S]*?return \{ env: emptyEnv, hint: hint \};/,
    'foreign 必须直接返回 hint（不写不删）'
  );
  assert.match(
    SERVICE_CODE,
    /ownership === OVERLAY_OWNERSHIP_FOREIGN \? PROVIDER_OVERLAY_FOREIGN_HINT : ''/,
    '只有 foreign 才给外来文件提示'
  );
  assert.ok(SERVICE_CODE.includes('hint: hint'), '准备结果必须带 typed hint');
});

test('P-2 未配置只清应用自有文件：清理前必须核验 ownership === owned', () => {
  assert.match(
    SERVICE_CODE,
    /private clearOwnedOverlay\([^)]*\): void \{\s*\n\s*if \(ownership !== OVERLAY_OWNERSHIP_OWNED\) \{\s*\n\s*return;\s*\n\s*\}/,
    '清理函数必须先挡掉非 owned（含 foreign）'
  );
  assert.match(SERVICE_CODE, /fs\.unlinkSync\(overlayPath\)/, 'owned 的覆盖文件可以清理');
  // 清理分支只发生在 CLEAR 动作（absent/owned 且未配置），foreign 已被 SKIP 拦住。
  const clearBranch = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('if (action === OVERLAY_ACTION_CLEAR)'),
    SERVICE_CODE.indexOf('const overlay: string = buildProviderOverlayWithSession')
  );
  assert.ok(clearBranch.includes('this.clearOwnedOverlay(context, ownership)'));
  assert.equal(clearBranch.includes('writeOwnedOverlay'), false);
});

test('P-2 保存/准备入口存在：save 校验后写专用偏好；clearKey 只删密钥；prepareForHost 返回 env', () => {
  assert.match(SERVICE_CODE, /async save\(\s*context: common\.UIAbilityContext,\s*input: EmbeddedProviderSaveInput\s*\): Promise<EmbeddedProviderSaveResult>/);
  assert.match(SERVICE_CODE, /async clearKey\(context: common\.UIAbilityContext\): Promise<boolean>/);
  assert.match(SERVICE_CODE, /async prepareForHost\(context: common\.UIAbilityContext\): Promise<EmbeddedProviderPrepare>/);
  assert.match(SERVICE_CODE, /await store\.flush\(\)/, '偏好写入必须 flush');
  assert.match(SERVICE_CODE, /await store\.put\(KEY_PROVIDER_ID, check\.projection\.providerId\)/);
  assert.match(SERVICE_CODE, /await store\.put\(KEY_MODEL, check\.projection\.model\)/);
  assert.match(SERVICE_CODE, /await store\.put\(KEY_BASE_URL, check\.projection\.baseURL\)/);
  assert.match(SERVICE_CODE, /await store\.delete\(KEY_API_KEY\)/, 'clearKey 只删 key');
  assert.match(SERVICE_CODE, /return \{ ok: false, message: check\.message \};/, '校验失败必须返回 typed 原因');
});

// ---------------------------------------------------------------- P-3 宿主接线：顺序、env 合并、不打印

test('P-3 embeddedHost：provider 准备在 ensureDirs 之后、options 构建与 runtime.start 之前', () => {
  const ensureAt = HOST.indexOf('ensureDirs(context);');
  const prepAt = HOST.indexOf('await EmbeddedProvider.get().prepareForHost(context)');
  const startAt = HOST.indexOf('const started: NodeStartResult = runtime.start(context, options);');
  assert.ok(ensureAt > 0, 'ensureDirs 必须仍在 run() 里');
  assert.ok(prepAt > ensureAt, 'provider 准备必须在 ensureDirs 之后');
  assert.ok(startAt > prepAt, 'provider 准备必须在 runtime.start 之前');
  assert.match(HOST, /import \{ EmbeddedProvider \} from '\.\/embeddedProvider';/, '必须 import 新服务');
  assert.match(HOST, /import \{ EmbeddedProviderPrepare \} from '\.\/embeddedProvider';|EmbeddedProviderPrepare/,
    '准备结果类型必须显式声明');
});

test('P-3 embeddedHost：provider env 合并进 NodeRuntimeOptions.env，不打印 env/对象', () => {
  assert.match(HOST_CODE, /const providerEnv: Record<string, string> = providerPrep\.env;|providerPrep\.env/, '必须读取 provider env');
  assert.match(HOST_CODE, /env\[[^\]]+\] = providerEnv\[[^\]]+\];/, '必须逐项合并进 env');
  assert.match(HOST_CODE, /['"]?DSH_OHOS_HOME['"]?: dshHome\(context\)/, '既有 env 项必须保留');
  assert.equal(/this\.log\([^)]*env/i.test(HOST_CODE), false, '不得打印 env');
  assert.equal(/JSON\.stringify\([^)]*env/i.test(HOST_CODE), false, '不得序列化 env');
  assert.equal(/hilog\.[a-z]+\([^)]*providerPrep/.test(HOST_CODE), false, '不得打印 providerPrep 对象');
  assert.equal(/this\.log\([^)]*provider/i.test(HOST_CODE), false, '不得打印 provider 相关值');
});

test('P-3 整个应用源码不出现 .credentials.yaml 字面量（本设计绝不写该文件）', () => {
  const roots = [
    join(appRoot, 'entry/src/main/ets'),
    join(appRoot, 'entry/src/harmony/ets')
  ];
  const offenders = [];
  for (const root of roots) {
    for (const file of listFiles(root, ['.ets', '.ts'])) {
      if (readFileSync(file, 'utf8').includes('.credentials.yaml')) {
        offenders.push(relToEts(file));
      }
    }
  }
  assert.deepEqual(offenders, [], `这些源码出现凭据文件字面量：${offenders.join(', ')}`);
});

// ---------------------------------------------------------------- P-4 页面：密码框写入式密钥 + 边界句

test('P-4 LocalProvider 页面存在且无 hilog/console；key 输入只在密码框里', () => {
  assert.ok(PAGE_SRC.length > 0, 'harmony/ets/pages/LocalProvider.ets 必须存在');
  for (const line of PAGE_CODE.split('\n')) {
    assert.equal(/console\.(log|info|warn|error|debug)/.test(line), false, `页面里有 console：${line.trim()}`);
    assert.equal(/hilog\.(debug|info|warn|error|fatal)/.test(line), false, `页面里有 hilog：${line.trim()}`);
  }
  assert.match(PAGE_CODE, /\.type\(InputType\.Password\)/, 'API Key 必须是 Password 输入框');
  assert.match(PAGE_SRC, /@State apiKey: string = '';/, 'key 状态必须初始为空（不从存储回填）');
  // 不得把 key 放进 Text(...) 直接渲染或插值。
  assert.equal(/Text\(\s*this\.apiKey\s*\)/.test(PAGE_CODE), false, '不得 Text(this.apiKey)');
  assert.equal(/Text\([^)]*\$\{[^}]*this\.apiKey/.test(PAGE_CODE), false, '不得把 key 插值进 Text');
  // 所有 apiKey 赋值只能是清空或接收密码框输入。
  const assignments = [...PAGE_CODE.matchAll(/this\.apiKey\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(assignments.length > 0, '页面必须能把密码框输入写入状态');
  for (const value of assignments) {
    assert.ok(value === "''" || value === 'value', `apiKey 赋值只允许 '' 或 onChange 的 value，实测：${value}`);
  }
});

test('P-4 页面只回显 presence：加载结果里的密钥不进 UI 状态，占位符说「已保存（不显示）」', () => {
  assert.match(PAGE_CODE, /@State keyPresent: boolean = false;/, '只保留 boolean presence');
  assert.match(PAGE_CODE, /this\.keyPresent = config\.keyPresent;/, 'presence 只能来自布尔字段');
  assert.ok(PAGE_SRC.includes('PROVIDER_KEY_PLACEHOLDER'), '占位符必须来自纯模型常量');
  assert.equal(/\.apiKey\b/.test(PAGE_CODE.slice(0, PAGE_CODE.indexOf('aboutToAppear'))), false,
    '页面状态声明处不得出现读取密钥的字段');
  // 加载块里不得出现 apiKey 读取/赋值（只允许 onChange 与清空）。
  const loadBlock = PAGE_CODE.slice(PAGE_CODE.indexOf('private async loadConfig'), PAGE_CODE.indexOf('private pickProvider'));
  assert.equal(/apiKey/.test(loadBlock), false, 'loadConfig 不得触碰 apiKey');
  assert.match(PAGE_CODE, /onChange\(\(value: string\) => \{\s*\n\s*this\.apiKey = value;/, 'key 只能由密码框 onChange 写入');
});

test('P-4 页面复用 AI_PROVIDERS 预设、模型可编辑、baseURL 只在自定义源显示', () => {
  assert.ok(PAGE_SRC.includes('AI_PROVIDERS'), '预设选择器必须复用 AI_PROVIDERS');
  assert.match(PAGE_CODE, /findProvider\(/, 'provider 名称/归一走既有 findProvider');
  assert.match(PAGE_CODE, /TextInput\(\{ text: this\.model/, '模型 id 必须可编辑（TextInput）');
  assert.match(PAGE_CODE, /if \(this\.isCustomProvider\(\)\) \{\s*\n\s*[^}]*TextInput\(\{ text: this\.baseURL/,
    'baseURL 输入只能包在自定义源分支里');
  assert.match(PAGE_CODE, /defaultModelOf\(/, '切换预设时模型应回填该源默认模型');
});

test('P-4 页面含清除动作与逐字边界句；宿主已启动时提示重开应用', () => {
  assert.match(PAGE_CODE, /clearKey\(/, '必须有清除已保存密钥的动作');
  assert.match(PAGE_SRC, /PROVIDER_BOUNDARY_TEXT/, '必须使用逐字边界句常量');
  assert.match(PAGE_SRC, /PROVIDER_REOPEN_TEXT/, '必须使用宿主已启动的重开提示');
  assert.match(PAGE_CODE, /EmbeddedHost\.get\(\)\.snapshot\(\)\.nodeStartAttempted/, '是否已启动必须从宿主快照读取');
  assert.match(PAGE_SRC, /describeError\(/, '页面异常文案必须走 describeError（脱敏登记）');
});

test('P-4 页面校验依赖纯模型：保存前用 validateEmbeddedProvider，不自己造 provider 规则', () => {
  assert.match(PAGE_CODE, /validateEmbeddedProvider\(/, '页面必须用纯模型校验当前表单');
  assert.match(PAGE_CODE, /providerStatusLabel\(/, '状态文案必须走纯模型函数');
  assert.match(PAGE_CODE, /EmbeddedProvider\.get\(\)\.save\(/, '保存走服务');
  assert.match(PAGE_CODE, /EmbeddedProvider\.get\(\)\.loadConfig\(/, '读取走服务');
});

// ---------------------------------------------------------------- P-5 平台钩子 / 路由 / Android no-op / 覆盖层登记

test('P-5 共享平台钩子为空实现；鸿蒙实现返回路由并转调服务', () => {
  assert.match(SHARED_PF, /export function embeddedProviderPageRoute\(\): string \{\s*\n\s*return '';/,
    '共享层路由必须空串（Android 不渲染入口）');
  assert.match(SHARED_PF, /export function embeddedProviderRowSummary\([^)]*\): Promise<string> \{\s*\n\s*return Promise\.resolve\(''\);/,
    '共享层状态钩子必须返回空串');
  assert.match(HARMONY_PF, /return 'pages\/LocalProvider';/, '鸿蒙钩子返回真实页面路由');
  assert.match(HARMONY_PF, /EmbeddedProvider\.get\(\)\.rowSummary\(context\)/, '鸿蒙状态钩子转调服务');
  assert.equal(SHARED_PF.includes('LocalProvider'), false, '共享平台钩子不得出现 harmony 页面路径');
});

test('P-5 LocalProvider 只登记鸿蒙清单；共享清单与共享源码不得出现该页', () => {
  assert.match(HARMONY_PAGES, /"pages\/LocalProvider"/, '鸿蒙清单须登记 LocalProvider');
  assert.equal(SHARED_PAGES.includes('LocalProvider'), false, '共享清单不得登记 LocalProvider');
  const sharedSources = listFiles(join(appRoot, 'entry/src/main/ets'), ['.ets', '.ts']);
  for (const file of sharedSources) {
    assert.equal(readFileSync(file, 'utf8').includes('LocalProvider'), false,
      `${relToEts(file)} 是共享源码，不得出现 harmony-only 页名`);
  }
  assert.equal(SERVICE_SRC.includes('LocalProvider'), false, '服务不引用页面');
  assert.equal(HOST.includes('LocalProvider'), false, '宿主服务不引用页面');
});

test('P-5 Android no-op：共享源不含新服务 import；不新增权限声明', () => {
  for (const file of listFiles(join(appRoot, 'entry/src/main/ets'), ['.ets', '.ts'])) {
    const source = readFileSync(file, 'utf8');
    assert.equal(/from\s+'[^']*services\/embeddedProvider'/.test(source), false,
      `${relToEts(file)} 共享层不得 import harmony-only 服务`);
  }
  // module.json5 的权限集合必须是改造前那 8 个（本模块零权限、零 module.json5 改动）。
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

test('P-5 覆盖层生成物登记：GENERATED_PATHS 与 .gitignore 都含两个新路径', () => {
  for (const rel of [
    'ets/services/embeddedProvider.ets',
    'ets/pages/LocalProvider.ets'
  ]) {
    assert.ok(GENERATED_PATHS.includes(rel), `GENERATED_PATHS 应登记 ${rel}`);
    assert.ok(GITIGNORE.includes(`apps/arkui-schedule/entry/src/main/${rel}`), `.gitignore 应忽略 ${rel}`);
  }
  // 新源文件落在 main 下不存在的位置 → 必须在 GENERATED_PATHS 里（否则 overlay apply exit 5）。
  for (const rel of [
    'entry/src/harmony/ets/services/embeddedProvider.ets',
    'entry/src/harmony/ets/pages/LocalProvider.ets'
  ]) {
    assert.ok(existsSync(join(appRoot, rel)), `${rel} 必须存在`);
    assert.equal(existsSync(join(appRoot, rel.replace('/harmony/', '/main/'))), false,
      `${rel} 在 main 下不得存在（只能由覆盖层生成）`);
  }
});

test('P-5 SettingsApi 加受控的「本机 DSH 模型」行；Settings 根页仍恰好四行（无第五行）', () => {
  assert.ok(SETTINGS_API.includes("本机 DSH 模型"), '模型页必须有本机 DSH 模型行');
  assert.ok(SETTINGS_API.includes('embeddedProviderPageRoute()'), '行门控/跳转必须走平台钩子');
  assert.ok(SETTINGS_API.includes('embeddedProviderRowSummary('), '状态刷新必须走平台钩子');
  assert.match(SETTINGS_API, /@State providerSummary: string = '';/, '摘要初始为空（加载中）');
  assert.match(SETTINGS_API, /private async refreshProviderStatus\(\): Promise<void>/, '必须有异步状态刷新');
  assert.match(SETTINGS_API, /getFeatures\(\)\.embeddedHost && embeddedProviderPageRoute\(\)\.length > 0/,
    '行必须与内嵌宿主开关 + 平台路由双条件门控');
  assert.match(SETTINGS_API, /MenuSummaryRow\(\{[\s\S]*?title: '本机 DSH 模型'/, '行必须复用 MenuSummaryRow');
  assert.equal(SETTINGS_API.includes('LocalProvider'), false, '共享 SettingsApi 不得出现 harmony 页面路径字面量');
  assert.equal(/ROUTE_[A-Z_]+: string = 'pages\/LocalProvider'/.test(SETTINGS_API), false);
  assert.equal(SETTINGS_ROOT.includes('本机 DSH 模型'), false, 'Settings 根页不得新增第五行');
  assert.equal(/title: '删除实例'/.test(SETTINGS_ROOT), false, '设定根行历史守卫不得回潮');
});

test('P-5 SettingsApi 状态刷新：异步读、失败静默为空、不打印 key/异常；行仅在 gated 分支渲染', () => {
  const refresh = SETTINGS_API.slice(
    SETTINGS_API.indexOf('private async refreshProviderStatus'),
    SETTINGS_API.indexOf('private async refreshProviderStatus') + 1200
  );
  assert.ok(refresh.includes('await embeddedProviderRowSummary('), '刷新必须 await 平台钩子');
  assert.ok(refresh.includes('this.providerSummary = summary'), '刷新必须写摘要状态');
  assert.equal(/await embeddedProviderRowSummary\([^)]*\)[\s\S]{0,80}apiKey/.test(refresh), false);
  assert.match(SETTINGS_API, /onPageShow\(\): void \{[\s\S]*?this\.refreshProviderStatus\(\);/, '返回本页要刷新状态');
  // 行在 build() 里（不是表单外），且 gated。
  assert.match(
    SETTINGS_API,
    /if \(getFeatures\(\)\.embeddedHost && embeddedProviderPageRoute\(\)\.length > 0\) \{\s*\n\s*MenuSummaryRow\(\{[\s\S]*?title: '本机 DSH 模型'/,
    '本机 DSH 模型行必须在 gated 分支内'
  );
});

// ---------------------------------------------------------------- P-6 脱敏 / 凭据卫生登记

test('P-6 redactionSurface 登记 LocalProvider 为 describeError 产出点', () => {
  const redaction = read('tools/test/redactionSurface.test.mjs');
  assert.match(redaction, /'harmony\/ets\/pages\/LocalProvider\.ets': 'describeError'/, '必须登记新页面的脱敏点');
  assert.match(redaction, /'main\/ets\/pages\/SettingsApi\.ets': 'describeError'/, '既有登记不得丢失');
});

test('P-6 credentialHygiene 源清单扩展到新页面与新服务，key 渲染扫描覆盖新页面', () => {
  const hygiene = read('tools/test/credentialHygiene.test.mjs');
  assert.ok(hygiene.includes('LocalProvider.ets'), '凭据卫生必须扫描新页面');
  assert.ok(hygiene.includes('embeddedProvider.ets'), '凭据卫生必须扫描新服务');
  assert.ok(hygiene.includes('apiKey'), '凭据卫生必须钉住 apiKey 渲染路径');
  // 凭据卫生原有的「唯一允许日志行」不能因本模块新增而放宽。
  assert.match(hygiene, /console\.info\('\[ai\] provider=%s model=%s latency=%dms ok=%s'/);
});

test('P-6 新页面/新服务不写任何密钥日志、不序列化密钥', () => {
  for (const [name, src] of [['service', SERVICE_CODE], ['page', PAGE_CODE]]) {
    assert.equal(/console\.|hilog\./.test(src), false, `${name} 不得有日志调用`);
    assert.equal(/JSON\.stringify\([^)]*apiKey/.test(src), false, `${name} 不得序列化密钥`);
  }
  assert.equal(/JSON\.stringify\([^)]*apiKey/.test(MODEL_CODE), false, '纯模型不得序列化密钥');
});

// ---------------------------------------------------------------- P2 评审修复：密钥门控 / 永不抛异常 / 标记清理顺序

test('P2-1 已配置 = 校验通过且已保存密钥；无密钥一律未配置', () => {
  const valid = validateEmbeddedProvider({
    providerId: DEEPSEEK.id,
    model: PROJECTION.model,
    baseURL: ''
  });
  assert.equal(valid.ok, true, valid.message);
  const invalid = validateEmbeddedProvider({ providerId: DEEPSEEK.id, model: '', baseURL: '' });
  assert.equal(invalid.ok, false);

  assert.equal(isProviderConfigured(valid, false), false, '无密钥不得算已配置');
  assert.equal(isProviderConfigured(valid, true), true, '校验通过且有密钥才是已配置');
  assert.equal(isProviderConfigured(invalid, true), false, '校验失败即使有密钥也不算已配置');
  assert.equal(providerStatusLabel(isProviderConfigured(valid, false)), PROVIDER_STATUS_UNCONFIGURED);
  assert.equal(providerStatusLabel(isProviderConfigured(valid, true)), PROVIDER_STATUS_CONFIGURED);
});

test('P2-1 保存时密钥要求：无已存密钥且输入为空 → 请填写 API Key；空输入保留已存密钥', () => {
  assert.equal(PROVIDER_KEY_REQUIRED_MESSAGE, '请填写 API Key');
  assert.equal(saveKeyProblem('', false), PROVIDER_KEY_REQUIRED_MESSAGE);
  assert.equal(saveKeyProblem('   ', false), PROVIDER_KEY_REQUIRED_MESSAGE);
  assert.equal(saveKeyProblem('', true), '', '已有密钥时留空 = 保留已存密钥');
  assert.equal(saveKeyProblem('  ', true), '', '已有密钥时空白 = 保留已存密钥');
  assert.equal(saveKeyProblem(SENTINEL, false), '', '新输入密钥可保存');
  assert.equal(saveKeyProblem('  ' + SENTINEL + '  ', false), '');
  assert.equal(saveKeyProblem('sk-a\nb', true), PROVIDER_KEY_NEWLINE_MESSAGE);
  for (const message of [saveKeyProblem('', false), saveKeyProblem('sk-a\nb', true)]) {
    assert.equal(message.includes(SENTINEL), false, '拒绝原因不得回显密钥');
  }
});

test('P2-1 服务：rowSummary / prepareForHost 以「校验通过 + keyPresent」判定；无密钥走清理且不注入 env', () => {
  const rowBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('async rowSummary'),
    SERVICE_CODE.indexOf('async save(')
  );
  assert.ok(rowBlock.length > 0, '必须能定位 rowSummary');
  assert.match(rowBlock, /isProviderConfigured\(check, config\.keyPresent\)/, '摘要必须把 keyPresent 算进去');
  assert.match(rowBlock, /providerStatusLabel\(/, '摘要必须走纯模型状态函数');
  assert.equal(rowBlock.includes('providerStatusLabel(check.ok)'), false,
    '不得只按 provider/model 校验结果判已配置');

  const prepBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('async prepareForHost'),
    SERVICE_CODE.indexOf('private ownership')
  );
  assert.ok(prepBlock.length > 0, '必须能定位 prepareForHost');
  assert.match(prepBlock, /isProviderConfigured\(check, config\.keyPresent\)/, '启动准备必须把 keyPresent 算进去');
  assert.match(prepBlock, /decideOverlayAction\(ownership, configured\)/, '动作判定必须用含密钥的 configured');
  assert.equal(prepBlock.includes('decideOverlayAction(ownership, check.ok)'), false,
    '不得只用校验结果决定写覆盖文件');
  const clearAt = prepBlock.indexOf('action === OVERLAY_ACTION_CLEAR');
  const writeAt = prepBlock.indexOf('this.writeOwnedOverlay(context, overlay, ownership)');
  const keyEnvAt = prepBlock.indexOf('env[EMBEDDED_PROVIDER_KEY_ENV] = key;');
  assert.ok(clearAt > 0 && writeAt > clearAt, 'CLEAR 分支必须在写覆盖文件之前');
  assert.ok(keyEnvAt > writeAt, 'env 注入只能在写覆盖文件成功之后（无密钥不会走到这里）');
  assert.match(prepBlock, /if \(action === OVERLAY_ACTION_CLEAR\) \{[\s\S]*?return \{ env: emptyEnv, hint: '' \};/,
    '无密钥/无效配置的清理分支必须返回空 env');
});

test('P2-1 服务保存：空密钥且无已存密钥时拒绝（在任何 put 之前），不得谎报成功', () => {
  const saveBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('async save('),
    SERVICE_CODE.indexOf('async clearKey(')
  );
  assert.ok(saveBlock.length > 0, '必须能定位 save');
  assert.match(saveBlock, /saveKeyProblem\(input\.apiKey, keyPresent\)/, '必须用纯模型判定密钥是否齐备');
  assert.match(saveBlock, /return \{ ok: false, message: keyProblem \};/, '缺密钥必须返回 typed 失败');
  const problemAt = saveBlock.indexOf('saveKeyProblem');
  const putAt = saveBlock.indexOf('await store.put(');
  assert.ok(putAt > problemAt, '拒绝必须发生在任何偏好写入之前');
  // keyPresent 来自偏好（读取仅用于 presence，不进入 message）。
  assert.match(saveBlock, /readString\(store, KEY_API_KEY\)\)\.length > 0/, '必须从偏好判断已存密钥 presence');
  assert.equal(/message:\s*[^;]*apiKey/.test(saveBlock), false, '失败消息不得引用密钥值');
});

test('P2-1 页面：configured 由「校验通过 + keyPresent」派生；保存成功不再硬编码 true，清密钥后回到未配置', () => {
  assert.match(PAGE_CODE, /isProviderConfigured\(saved, config\.keyPresent\)/, '加载时按密钥 presence 派生');
  assert.equal(PAGE_CODE.includes('this.configured = true;'), false, '保存成功不得硬编码已配置');
  assert.match(PAGE_CODE, /isProviderConfigured\(savedCheck, config\.keyPresent\)/, '保存后按重新读取的 presence 派生');
  const clearBlock = PAGE_CODE.slice(
    PAGE_CODE.indexOf('private async clearKey'),
    PAGE_CODE.indexOf('// ------------------------------------------------------------------ 渲染')
  );
  assert.match(clearBlock, /this\.keyPresent = false;[\s\S]*?this\.configured = false;|this\.configured = false;[\s\S]*?this\.keyPresent = false;/,
    '清除密钥后状态必须回到未配置');
});

test('P2-2 prepareForHost 捕获构建器异常：给 static typed hint、返回空 env，宿主照常启动', () => {
  const prepBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('async prepareForHost'),
    SERVICE_CODE.indexOf('private ownership')
  );
  assert.match(
    prepBlock,
    /try \{\s*\n\s*const overlay: string = buildProviderOverlayWithSession\(check\.projection, sessionId\);[\s\S]*?\} catch \{\s*\n\s*this\.lastHint = PROVIDER_OVERLAY_WRITE_FAILED_HINT;\s*\n\s*return \{ env: emptyEnv, hint: this\.lastHint \};\s*\n\s*\}/,
    '构建器必须包在 try/catch 里，catch 给 static hint + 空 env'
  );
  assert.ok(PROVIDER_OVERLAY_WRITE_FAILED_HINT.length > 0, '失败提示必须是 static 文案');
  assert.equal(/secret|apiKey|sk-|DSH_OHOS_APP_API_KEY/.test(PROVIDER_OVERLAY_WRITE_FAILED_HINT), false,
    '失败提示不得含密钥/引用名');
  const catchAt = prepBlock.indexOf('} catch {');
  const catchBlock = prepBlock.slice(catchAt, catchAt + 220);
  assert.equal(/apiKey|readKey|KEY_API_KEY|\bkey\b/i.test(catchBlock), false,
    'catch 路径不得接触/写出密钥');
  assert.equal(/`[^`]*\$\{/.test(catchBlock), false, 'catch 提示不得插值');
});

test('P3 页面交互修正：重选当前源不清空草稿、清除按钮只对已存密钥显示、保存时刷新宿主已启动状态', () => {
  const pickBlock = PAGE_CODE.slice(
    PAGE_CODE.indexOf('private pickProvider'),
    PAGE_CODE.indexOf('private async save(')
  );
  assert.match(pickBlock, /if \(id === this\.providerId\) \{[\s\S]*?this\.pickerOpen = false;[\s\S]*?return;/,
    '重选当前源必须直接返回，不得清空已输入的模型/接口地址');
  assert.match(PAGE_CODE, /if \(this\.keyPresent\) \{\s*\n\s*Button\('清除已保存的 API Key'\)/,
    '清除按钮只对已保存密钥显示，不把草稿当「已保存」');
  const saveBlock = PAGE_CODE.slice(
    PAGE_CODE.indexOf('private async save('),
    PAGE_CODE.indexOf('private async clearKey(')
  );
  assert.match(saveBlock, /this\.hostStarted = EmbeddedHost\.get\(\)\.snapshot\(\)\.nodeStartAttempted;/,
    '保存时刷新宿主已启动状态，避免重开提示过期');
});

test('P2-3 清理标记必须由覆盖文件确实移除门控：删除失败保留标记，避免误判为外来文件', () => {
  assert.equal(canRemoveOverlayMarker(false, false), true, '覆盖文件本来就不在 → 可删标记');
  assert.equal(canRemoveOverlayMarker(true, true), true, '覆盖文件确认删除成功 → 可删标记');
  assert.equal(canRemoveOverlayMarker(true, false), false, '覆盖文件仍在（删除失败）→ 必须保留标记');

  const clearBlock = SERVICE_CODE.slice(
    SERVICE_CODE.indexOf('private clearOwnedOverlay'),
    SERVICE_CODE.indexOf('private writeTextAtomically')
  );
  assert.ok(clearBlock.length > 0, '必须能定位 clearOwnedOverlay');
  assert.match(clearBlock, /if \(!overlayChecked\) \{\s*\n\s*return;\s*\n\s*\}/,
    '无法确认覆盖文件是否还在（access 检查失败）时必须保留标记');
  assert.match(clearBlock, /canRemoveOverlayMarker\(overlayExists, overlayRemoved\)/, '必须用纯模型判定是否可删标记');
  assert.match(
    clearBlock,
    /if \(!canRemoveOverlayMarker\(overlayExists, overlayRemoved\)\) \{\s*\n\s*return;\s*\n\s*\}/,
    '覆盖文件仍在时必须先返回，不得继续删标记'
  );
  const gateAt = clearBlock.indexOf('canRemoveOverlayMarker(overlayExists, overlayRemoved)');
  const markerAt = clearBlock.indexOf('fs.unlinkSync(markerPath)');
  assert.ok(gateAt > 0 && markerAt > gateAt, '删除标记只能在门控之后');
  assert.equal(/catch \{\s*\n[^}]*fs\.unlinkSync\(markerPath\)/.test(clearBlock), false,
    'unlink 失败的 catch 里不得删标记');
});
