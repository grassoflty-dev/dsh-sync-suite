/**
 * b75 手动配置带入/应用（`mod-app-model-refresh-b75` + `mod-app-pc-mirror-apply-b75`）守卫。
 *
 * 覆盖：
 *   IMP-01 常量与文案逐字（B 控件「从「AI 汇总」重新带入」、A 控件「从电脑同步模型配置」）；
 *   IMP-02 电脑镜像 `config/nonsecret.json` 夹具往返：精确 schema → 纯决策 → 只应用三字段、密钥保留、
 *          标记 settled；自定义源 baseURL 规则、预设源地址强制；
 *   IMP-03 镜像 absent / 读失败 / 超 1024 字节 / 坏 JSON / 缺/多键 / 版本/来源/时间戳/字段形状错误 → typed 拒绝；
 *   IMP-04 provider 必须恰好是五个支持 id 之一，任何 PC id 不做静默映射；拒绝不回显不可信 id；
 *   IMP-05 本机 API Key 必须已存在；镜像永不携带密钥、永不覆盖密钥；结果/消息不含密钥；
 *   IMP-06 validateEmbeddedProvider 规则（custom 需要有效 baseURL、null/空/无效模型拒绝）；
 *   IMP-07 B 从已保存 AI 汇总夹具带入；无效/不完整零写入；显式点击无视 settled（不查 marker）；
 *   IMP-08 harmony 服务静态：B/A 共用回滚安全写入事务（快照→写→flush→回读校验→失败回滚），
 *          A 只读镜像不改密钥，B 覆盖密钥且置 settled，无日志/无密钥回显；
 *   IMP-09 LocalProvider 页面静态：两个显式按钮 + 就近结果 + 帮助文案，打开/保存路径不自动触发；
 *   IMP-10 A 应用侧只读不写：上传范围/桥白名单/protect 均排除 `config/nonsecret.json`，应用源码只读该路径；
 *   IMP-11 不自动应用 / 不自动再次播种：新方法没有启动路径调用，settled 仍阻止自动播种。
 *   IMP-12 跨包 schema 对齐：PC 写者 emit 的大写协议 baseURL（HTTPS://…）被应用解析/决策接受，
 *          custom 归一为小写协议与主机、保留路径，本机密钥保留；预设源按现有规则强制预设地址。
 *
 * 前置：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { requireOverlayRestored } from './guard.mjs';
import { listFiles, readEts, relToEts, stripComments } from './helpers/etsSource.mjs';

// 模型源码里的相对 import 不带 `.js`；Node ESM 加载时补后缀。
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

requireOverlayRestored('embeddedProviderImport.test.mjs');

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const code = (rel) => stripComments(read(rel));

const { AI_PROVIDERS, CUSTOM_PROVIDER_ID } = await import('../.build/model/aiProvider.js');
const embedded = await import('../.build/model/embeddedProvider.js');
const seed = await import('../.build/model/embeddedProviderSeed.js');
const imp = await import('../.build/model/embeddedProviderImport.js');
const scope = await import('../.build/model/syncUploadScope.js');

const SENTINEL = 'sk-SENTINEL-B75-DO-NOT-LEAK-0123456789abcdef';
const EMPTY_DSH = { providerId: '', model: '', baseURL: '', keyPresent: false };
const VALID_KEYS = ['schemaVersion', 'source', 'updatedAt', 'providerId', 'model', 'baseURL'];

const IMPORT_MODEL_SRC = read('entry/src/main/ets/model/embeddedProviderImport.ts');
const IMPORT_MODEL_CODE = code('entry/src/main/ets/model/embeddedProviderImport.ts');
const PROVIDER_SERVICE_SRC = read('entry/src/harmony/ets/services/embeddedProvider.ets');
const PROVIDER_SERVICE_CODE = code('entry/src/harmony/ets/services/embeddedProvider.ets');
const SEED_SERVICE_SRC = read('entry/src/harmony/ets/services/embeddedProviderSeed.ets');
const SEED_SERVICE_CODE = code('entry/src/harmony/ets/services/embeddedProviderSeed.ets');
const PAGE_SRC = read('entry/src/harmony/ets/pages/LocalProvider.ets');
const PAGE_CODE = code('entry/src/harmony/ets/pages/LocalProvider.ets');
const BRIDGE_SRC = read('entry/src/main/resources/rawfile/git/git-bridge.js');

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响测试结论
    }
  }
});

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** 把对象（或原始字符串）写到 `<tmp>/config/nonsecret.json`，返回路径。 */
function writeMirrorFixture(doc, pretty = true) {
  const dir = tempDir('b75-mirror-');
  mkdirSync(join(dir, 'config'), { recursive: true });
  const path = join(dir, 'config', 'nonsecret.json');
  const text = typeof doc === 'string' ? doc : `${JSON.stringify(doc, null, pretty ? 2 : 0)}\n`;
  writeFileSync(path, text, 'utf8');
  return path;
}

function mirrorDoc(overrides = {}) {
  return {
    schemaVersion: 1,
    source: 'pc-dsh',
    updatedAt: '2026-12-18T21:37:26.000Z',
    providerId: 'deepseek',
    model: 'deepseek-chat',
    baseURL: null,
    ...overrides
  };
}

function textSnapshot(text) {
  return { status: imp.PC_MIRROR_STATUS_TEXT, text };
}

function decideMirror(doc, keyPresent = true) {
  return imp.decidePcMirrorImport(textSnapshot(typeof doc === 'string' ? doc : `${JSON.stringify(doc)}\n`), keyPresent);
}

/** 取某个方法体：从签名到下一个两空格缩进的成员。 */
function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `找不到签名：${signature}`);
  const rest = source.slice(start + signature.length);
  const end = rest.search(/\n {2}(?:async |private |static |\/\*\*)/);
  return end < 0 ? rest : rest.slice(0, end);
}

function assertNoSecret(text, label) {
  assert.equal(String(text).includes(SENTINEL), false, `${label} 不得泄漏密钥值`);
}

// ---------------------------------------------------------------- IMP-01 常量与文案

test('IMP-01 常量：两个控件文案、成功句、固定拒绝句与帮助文案逐字', () => {
  assert.equal(imp.AI_REIMPORT_BUTTON_TEXT, '从「AI 汇总」重新带入');
  assert.equal(imp.PC_MIRROR_BUTTON_TEXT, '从电脑同步模型配置');
  assert.equal(
    imp.AI_REIMPORT_SUCCESS_MESSAGE,
    '已从「AI 汇总」重新带入本机 DSH 模型；退出应用并重新打开后生效。'
  );
  assert.equal(
    imp.AI_REIMPORT_INVALID_MESSAGE,
    '未带入：AI 汇总配置不完整或不支持，请先在「AI 汇总」填写并保存。'
  );
  assert.equal(imp.PC_MIRROR_KEY_REQUIRED_MESSAGE, '请先在本机 DSH 模型保存 API Key，再应用电脑配置。');
  assert.equal(
    imp.PC_MIRROR_PROVIDER_UNSUPPORTED_MESSAGE,
    '电脑当前的模型提供方不在平板支持范围内（仅支持 deepseek、opencode-go、codex、openrouter、custom），未应用。'
  );
  assert.equal(
    imp.PC_MIRROR_ABSENT_MESSAGE,
    '电脑还没有同步可用的模型配置（需在电脑更新并运行同步插件并同步共享仓库）。'
  );
  assert.equal(imp.PC_MIRROR_CORRUPT_MESSAGE, '电脑同步的模型配置格式不正确，未应用。');
  assert.equal(imp.PC_MIRROR_REPO_PATH, 'config/nonsecret.json');
  assert.equal(imp.PC_MIRROR_MAX_BYTES, 1024);
  assert.equal(imp.pcMirrorPath('/data/files'), '/data/files/git-repo/config/nonsecret.json');
  assert.equal(
    imp.AI_REIMPORT_HELP_TEXT,
    '从「AI 汇总」自动带入本机 DSH 模型仅在首次未配置时执行一次；之后修改「AI 汇总」不会自动同步，' +
      '需先在「AI 汇总」填写并保存，再点『从「AI 汇总」重新带入』。' +
      '「AI 汇总」的「测试」只检查该处表单/存储，不代表本机 DSH 宿主已使用该配置；退出应用并重新打开后生效。'
  );
  assert.equal(
    imp.PC_MIRROR_HELP_TEXT,
    '『从电脑同步模型配置』只读取共享仓库 config/nonsecret.json 中的非密钥配置（提供方、模型、接口地址），' +
      '不会读取或写入 API Key；本机 DSH 模型需已保存 API Key，电脑需已更新并运行同步插件并同步共享仓库。' +
      '退出应用并重新打开后生效，API Key 始终只存本机。'
  );
  assert.deepEqual(AI_PROVIDERS.map((preset) => preset.id).sort(),
    ['codex', 'custom', 'deepseek', 'opencode-go', 'openrouter'], '支持 id 必须来自唯一预设表');
  for (const message of [
    imp.AI_REIMPORT_SUCCESS_MESSAGE,
    imp.AI_REIMPORT_INVALID_MESSAGE,
    imp.PC_MIRROR_KEY_REQUIRED_MESSAGE,
    imp.PC_MIRROR_PROVIDER_UNSUPPORTED_MESSAGE,
    imp.PC_MIRROR_ABSENT_MESSAGE,
    imp.PC_MIRROR_CORRUPT_MESSAGE
  ]) {
    assertNoSecret(message, '固定文案');
  }
  assert.ok(imp.PC_MIRROR_HELP_TEXT.includes('退出应用并重新打开后生效'));
  assert.ok(imp.AI_REIMPORT_HELP_TEXT.includes('「AI 汇总」的「测试」只检查该处表单/存储'));
});

// ---------------------------------------------------------------- IMP-02 镜像夹具往返

test('IMP-02 镜像夹具往返：精确 schema → 校验 → 只应用 provider/model/baseURL，密钥保留，标记 settled', () => {
  const path = writeMirrorFixture(mirrorDoc());
  const text = readFileSync(path, 'utf8');
  const parsed = imp.parsePcMirror(text);
  assert.equal(parsed.ok, true, '合法夹具必须通过解析');
  assert.deepEqual(parsed.config, {
    providerId: 'deepseek',
    model: 'deepseek-chat',
    baseURL: null
  });
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), [...VALID_KEYS].sort(), '夹具必须是精确 key 集');

  const decision = imp.decidePcMirrorImport(textSnapshot(text), true);
  assert.equal(decision.ok, true, decision.text);
  assert.equal(
    decision.text,
    '已应用电脑同步的模型配置：deepseek / deepseek-chat；退出应用并重新打开后生效；API Key 仍只存本机。'
  );
  assert.deepEqual(decision.projection, {
    providerId: 'deepseek',
    model: 'deepseek-chat',
    baseURL: 'https://api.deepseek.com/v1',
    label: 'DeepSeek 官方'
  });
  assert.equal(decision.replaceKey, false, '电脑镜像绝不替换本机 API Key');
  assert.equal(Object.keys(decision.projection).sort().join(','), 'baseURL,label,model,providerId',
    '投影只有四字段，不含密钥');
  assertNoSecret(JSON.stringify(decision), '镜像决定');
  // 成功只写三字段 + marker settled（常量在服务里钉住）；该决定不携带密钥。
  assert.equal(seed.AI_SEED_MARKER_SETTLED, 'settled');
  assert.equal('apiKey' in decision, false);
  assert.equal('apiKey' in decision.projection, false);

  // 自定义源：镜像 baseURL 归一后进入投影（尾斜杠/主机大小写）。
  const custom = decideMirror(mirrorDoc({
    providerId: 'custom', model: 'my-model', baseURL: 'https://My.Example.com/v1/'
  }));
  assert.equal(custom.ok, true, custom.text);
  assert.equal(custom.projection.providerId, 'custom');
  assert.equal(custom.projection.baseURL, 'https://my.example.com/v1');

  // 预设源：镜像里即使是别的合法 URL，也强制用预设地址（现有 validateEmbeddedProvider 规则）。
  const preset = decideMirror(mirrorDoc({
    providerId: 'openrouter', model: 'anthropic/claude-3.5-sonnet', baseURL: 'https://evil.example/v1'
  }));
  assert.equal(preset.ok, true, preset.text);
  assert.equal(preset.projection.baseURL, 'https://openrouter.ai/api/v1');

  // OpenCode Go 同样只认预设地址。
  const go = decideMirror(mirrorDoc({
    providerId: 'opencode-go', model: 'deepseek-v4.1-flash', baseURL: null
  }));
  assert.equal(go.ok, true, go.text);
  assert.equal(go.projection.baseURL, 'https://opencode.ai/inference/go/openai/v1');

  // 合法边界：null 字段可解析（但 provider null 在应用决定时被拒）；64/128/512 长度上限与 ISO 偏移。
  const boundary = imp.parsePcMirror(JSON.stringify(mirrorDoc({
    providerId: 'a'.repeat(64),
    model: 'm'.repeat(128),
    baseURL: `https://example.com/${'b'.repeat(512 - 'https://example.com/'.length)}`,
    updatedAt: '2026-12-18T21:37:26+08:00'
  })));
  assert.equal(boundary.ok, true, '长度上限内的精确 schema 必须可解析');
  const nulls = imp.parsePcMirror(JSON.stringify(mirrorDoc({
    providerId: null, model: null, baseURL: null, updatedAt: '2026-12-18T21:37:26Z'
  })));
  assert.equal(nulls.ok, true, '镜像 schema 允许三个值字段为 null');
  assert.deepEqual(nulls.config, { providerId: null, model: null, baseURL: null });
});

// ---------------------------------------------------------------- IMP-03 镜像拒绝

test('IMP-03 镜像 absent/读失败/超限/坏 schema：固定中文拒绝、零应用决定、不回显文件内容', () => {
  assert.equal(imp.decidePcMirrorImport({ status: imp.PC_MIRROR_STATUS_ABSENT, text: '' }, true).text,
    imp.PC_MIRROR_ABSENT_MESSAGE, '缺失 = 固定「电脑还没有同步」句');
  assert.equal(imp.decidePcMirrorImport({ status: imp.PC_MIRROR_STATUS_ABSENT, text: '' }, false).text,
    imp.PC_MIRROR_ABSENT_MESSAGE, '缺失先于密钥检查');
  assert.equal(imp.decidePcMirrorImport({ status: imp.PC_MIRROR_STATUS_READ_FAILED, text: '' }, true).text,
    imp.PC_MIRROR_READ_FAILED_MESSAGE, '读失败必须 typed');
  assert.equal(imp.PC_MIRROR_STATUS_TOO_LARGE.length > 0, true);
  assert.equal(imp.decidePcMirrorImport({ status: imp.PC_MIRROR_STATUS_TOO_LARGE, text: '' }, true).text,
    imp.PC_MIRROR_CORRUPT_MESSAGE, '超 1024 字节按格式不正确处理');
  assert.equal(imp.PC_MIRROR_STATUS_ABSENT.length > 0, true);
  assert.equal(imp.PC_MIRROR_STATUS_READ_FAILED.length > 0, true);

  const valid = mirrorDoc();
  const missing = { ...valid };
  delete missing.model;
  const cases = [
    ['非 JSON', 'not json'],
    ['空串', ''],
    ['数组', '[]'],
    ['null', 'null'],
    ['字符串', '"x"'],
    ['多余键', { ...valid, apiKey: SENTINEL }],
    ['多余键（插件/凭据形状）', { ...valid, headers: { Authorization: SENTINEL } }],
    ['缺键', missing],
    ['schemaVersion=2', { ...valid, schemaVersion: 2 }],
    ['schemaVersion 字符串', { ...valid, schemaVersion: '1' }],
    ['source 非 pc-dsh', { ...valid, source: 'pc' }],
    ['updatedAt 数字', { ...valid, updatedAt: 1 }],
    ['updatedAt 非 ISO', { ...valid, updatedAt: '2026/12/18 21:37:26' }],
    ['updatedAt 超 64', { ...valid, updatedAt: '2026-12-18T21:37:26' + '0'.repeat(45) + 'Z' }],
    ['providerId 非法字符', { ...valid, providerId: 'deep seek' }],
    ['providerId 空串', { ...valid, providerId: '' }],
    ['providerId 超 64', { ...valid, providerId: 'a'.repeat(65) }],
    ['providerId 非字符串', { ...valid, providerId: 7 }],
    ['model 空串', { ...valid, model: '' }],
    ['model 含空白', { ...valid, model: 'deep seek' }],
    ['model 非 ASCII', { ...valid, model: '模型' }],
    ['model 超 128', { ...valid, model: 'm'.repeat(129) }],
    ['model 非字符串', { ...valid, model: 7 }],
    ['baseURL 非 http(s)', { ...valid, baseURL: 'ftp://example.com/v1' }],
    ['baseURL 带 userinfo', { ...valid, baseURL: 'https://user:pass@example.com/v1' }],
    ['baseURL 带 query', { ...valid, baseURL: 'https://example.com/v1?x=1' }],
    ['baseURL 带 fragment', { ...valid, baseURL: 'https://example.com/v1#x' }],
    ['baseURL 带空白', { ...valid, baseURL: 'https://example.com/v 1' }],
    ['baseURL 空串', { ...valid, baseURL: '' }],
    ['baseURL 非字符串', { ...valid, baseURL: 7 }],
    ['baseURL 超 512', { ...valid, baseURL: `https://example.com/${'b'.repeat(513)}` }]
  ];
  for (const [label, doc] of cases) {
    const text = typeof doc === 'string' ? doc : JSON.stringify(doc);
    const parsed = imp.parsePcMirror(text);
    assert.equal(parsed.ok, false, `${label} 必须被判为格式不正确`);
    const decision = imp.decidePcMirrorImport(textSnapshot(text), true);
    assert.equal(decision.ok, false, `${label} 必须拒绝`);
    assert.equal(decision.text, imp.PC_MIRROR_CORRUPT_MESSAGE, `${label} 必须给固定 corrupt 句`);
    assert.equal(decision.projection.providerId, '', `${label} 不得产出应用投影`);
    assert.equal(decision.replaceKey, false);
    assertNoSecret(decision.text, `${label} 拒绝消息`);
    assertNoSecret(JSON.stringify(decision), `${label} 决定`);
  }
  // 文件字节上限（合法 JSON 但 >1024 字节；前后空白也算字节）。
  const padded = `${' '.repeat(1025)}${JSON.stringify(valid)}`;
  assert.equal(imp.parsePcMirror(padded).ok, false, '超 1024 字节必须判为格式不正确');
  assert.equal(imp.decidePcMirrorImport(textSnapshot(padded), true).text, imp.PC_MIRROR_CORRUPT_MESSAGE);
});

// ---------------------------------------------------------------- IMP-04 provider 不静默映射

test('IMP-04 电脑 provider 必须恰好是五个支持 id 之一；PC 专有 id 不映射、不回显', () => {
  for (const providerId of ['deepseek', 'opencode-go', 'codex', 'openrouter', 'custom']) {
    const doc = providerId === 'custom'
      ? mirrorDoc({ providerId, model: 'my-model', baseURL: 'https://my.example.com/v1' })
      : mirrorDoc({ providerId, model: 'some-model', baseURL: null });
    const decision = decideMirror(doc);
    assert.equal(decision.ok, true, `${providerId} 必须支持：${decision.text}`);
    assert.equal(decision.projection.providerId, providerId);
  }
  const unsupported = ['dsh-opencode-go', 'deepseek-official', 'DEEPSEEK', 'DeepSeek', 'openai', 'custom2', null];
  for (const providerId of unsupported) {
    const doc = mirrorDoc({ providerId, model: 'some-model', baseURL: 'https://my.example.com/v1' });
    assert.equal(imp.parsePcMirror(JSON.stringify(doc)).ok, true,
      `${String(providerId)} 的 schema 形状合法（由应用决定拒绝，而非格式错误）`);
    const decision = decideMirror(doc);
    assert.equal(decision.ok, false, `${String(providerId)} 不得被静默映射`);
    assert.equal(decision.text, imp.PC_MIRROR_PROVIDER_UNSUPPORTED_MESSAGE);
    assert.equal(decision.projection.providerId, '');
    if (providerId !== null) {
      assert.equal(decision.text.includes(providerId), false, `拒绝消息不得回显不可信 id：${providerId}`);
    }
  }
});

// ---------------------------------------------------------------- IMP-05 密钥

test('IMP-05 本机 API Key 必须先存在；镜像不带密钥、不碰密钥；消息/决定不含密钥', () => {
  const doc = mirrorDoc();
  const decision = imp.decidePcMirrorImport(textSnapshot(`${JSON.stringify(doc)}\n`), false);
  assert.equal(decision.ok, false);
  assert.equal(decision.text, imp.PC_MIRROR_KEY_REQUIRED_MESSAGE);
  assert.equal(decision.projection.providerId, '');
  assert.equal(decision.replaceKey, false);
  // 镜像永不携带密钥：多带 apiKey 字段一律格式不正确。
  const withKey = decideMirror(mirrorDoc({ apiKey: SENTINEL }));
  assert.equal(withKey.ok, false);
  assert.equal(withKey.text, imp.PC_MIRROR_CORRUPT_MESSAGE);
  assertNoSecret(withKey.text, '带密钥镜像的拒绝消息');
  assertNoSecret(JSON.stringify(withKey), '带密钥镜像的决定');
  // 成功决定仍不含密钥字段/值，且 replaceKey=false（保持本机已有密钥不变）。
  const ok = decideMirror(doc, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.replaceKey, false);
  assertNoSecret(JSON.stringify(ok), '成功决定');
  assert.equal(JSON.stringify(ok).toLowerCase().includes('apikey'), false, '决定对象没有 apiKey 字段');
});

// ---------------------------------------------------------------- IMP-06 validateEmbeddedProvider 规则

test('IMP-06 模型/地址组合走现有 validateEmbeddedProvider：custom 需有效地址；null/空/无效模型拒绝', () => {
  const customOk = decideMirror(mirrorDoc({ providerId: 'custom', model: 'm', baseURL: 'https://x.example/v1' }));
  assert.equal(customOk.ok, true, customOk.text);
  for (const baseURL of [null, 'https://user@x.example/v1', 'https://x.example/v1?q=1', 'https://x.example/v1#f']) {
    const doc = mirrorDoc({ providerId: 'custom', model: 'm', baseURL });
    const decision = decideMirror(doc);
    assert.equal(decision.ok, false, `custom baseURL ${String(baseURL)} 必须拒绝`);
    // null 通过 schema、验证失败 → 本机校验句；带 userinfo/query/fragment 的地址先被 schema 拒绝。
    assert.ok(
      decision.text === imp.PC_MIRROR_INVALID_MESSAGE || decision.text === imp.PC_MIRROR_CORRUPT_MESSAGE,
      `custom 非法地址必须 typed 拒绝：${decision.text}`
    );
  }
  // validateEmbeddedProvider 本身不受影响（防回归）。
  assert.equal(embedded.validateEmbeddedProvider({ providerId: 'deepseek', model: 'deepseek-chat', baseURL: '' }).ok, true);
  assert.equal(embedded.validateEmbeddedProvider({ providerId: 'custom', model: 'm', baseURL: '' }).ok, false);
  assert.equal(embedded.validateEmbeddedProvider({ providerId: 'deepseek', model: '', baseURL: '' }).ok, false);
  assert.equal(embedded.validateEmbeddedProvider({ providerId: 'NOPE', model: 'm', baseURL: '' }).ok, false);

  const nullModel = decideMirror(mirrorDoc({ model: null }));
  assert.equal(nullModel.ok, false);
  assert.equal(nullModel.text, imp.PC_MIRROR_INVALID_MESSAGE, 'null 模型必须走本机校验拒绝（非格式错误）');
  // 空/空白模型在 schema 层就判为格式不正确。
  for (const model of ['', '   ', 'bad model']) {
    assert.equal(imp.parsePcMirror(JSON.stringify(mirrorDoc({ model }))).ok, false);
    assert.equal(decideMirror(mirrorDoc({ model })).text, imp.PC_MIRROR_CORRUPT_MESSAGE);
  }
});

// ---------------------------------------------------------------- IMP-07 B 从已保存 AI 汇总带入

test('IMP-07 B 从已保存 AI 汇总夹具带入：成功、无效零写、显式点击无视 settled、消息不含密钥', () => {
  const dir = tempDir('b75-ai-settings-');
  const settingsPath = join(dir, 'schedule_settings.json');
  const saved = {
    aiProviderId: 'openrouter',
    aiModel: 'anthropic/claude-3.5-sonnet',
    aiBaseURL: 'https://openrouter.ai/api/v1',
    aiKey: SENTINEL
  };
  writeFileSync(settingsPath, JSON.stringify(saved), 'utf8');
  const loaded = JSON.parse(readFileSync(settingsPath, 'utf8'));
  const source = {
    providerId: loaded.aiProviderId,
    model: loaded.aiModel,
    baseURL: loaded.aiBaseURL,
    apiKey: loaded.aiKey
  };
  const decision = imp.decideAiReimport(source);
  assert.equal(decision.ok, true, decision.text);
  assert.equal(decision.text, imp.AI_REIMPORT_SUCCESS_MESSAGE);
  assert.deepEqual(decision.projection, {
    providerId: 'openrouter',
    model: 'anthropic/claude-3.5-sonnet',
    baseURL: 'https://openrouter.ai/api/v1',
    label: 'OpenRouter'
  });
  assert.equal(decision.replaceKey, true, 'B 成功时用 AI 汇总的密钥覆盖本机 DSH 密钥');
  assertNoSecret(JSON.stringify(decision), 'B 决定');
  assert.equal('apiKey' in decision, false);
  assert.equal('apiKey' in decision.projection, false);
  // 决策不接收/不依赖 marker：settled 后显式点击仍可带入（服务也不查 marker，见 IMP-08）。
  assert.equal(Object.keys(decision).includes('marker'), false);

  // custom 源经 AI 汇总归一后的地址可带入。
  const custom = imp.decideAiReimport({
    providerId: 'custom', model: 'my-model', baseURL: 'https://my.example.com/v1', apiKey: SENTINEL
  });
  assert.equal(custom.ok, true, custom.text);
  assert.equal(custom.projection.baseURL, 'https://my.example.com/v1');

  // 读取失败（source=null）→ 固定读失败句。
  const readFailed = imp.decideAiReimport(null);
  assert.equal(readFailed.ok, false);
  assert.equal(readFailed.text, imp.AI_REIMPORT_READ_FAILED_MESSAGE);
  assert.equal(readFailed.projection.providerId, '');
  assert.equal(readFailed.replaceKey, false);

  // 不完整/无效 → 固定「请先在 AI 汇总填写并保存」句、无投影、无 replaceKey（零写入）。
  const invalidSources = [
    { ...source, apiKey: '' },
    { ...source, apiKey: '   ' },
    { ...source, apiKey: 'sk-a\nb' },
    { ...source, apiKey: 'sk-a\rb' },
    { ...source, providerId: 'deepseek-official' },
    { ...source, providerId: '' },
    { ...source, model: '' },
    { ...source, model: '   ' },
    { ...source, model: 'bad model' },
    { ...source, providerId: CUSTOM_PROVIDER_ID, baseURL: '' },
    { ...source, providerId: CUSTOM_PROVIDER_ID, baseURL: 'ftp://example.com/v1' },
    { ...source, providerId: CUSTOM_PROVIDER_ID, baseURL: 'https://user:pass@example.com/v1' },
    { ...source, providerId: CUSTOM_PROVIDER_ID, baseURL: 'https://example.com/v1?x=1' }
  ];
  for (const bad of invalidSources) {
    const refused = imp.decideAiReimport(bad);
    assert.equal(refused.ok, false, `无效源必须拒绝：${JSON.stringify({ ...bad, apiKey: '***' })}`);
    assert.equal(refused.text, imp.AI_REIMPORT_INVALID_MESSAGE);
    assert.equal(refused.projection.providerId, '');
    assert.equal(refused.replaceKey, false);
    assertNoSecret(JSON.stringify(refused), 'B 拒绝决定');
    assertNoSecret(refused.text, 'B 拒绝消息');
  }
});

// ---------------------------------------------------------------- IMP-08 harmony 服务静态

test('IMP-08 服务静态：回滚安全写入事务（快照→写→flush→回读校验→失败回滚），B/A 共用，无日志/密钥回显', () => {
  const service = PROVIDER_SERVICE_CODE;
  assert.equal(service.includes('settingsStore'), false, '配置服务仍不碰 AI 汇总 store');
  for (const line of service.split('\n')) {
    assert.equal(/console\.(log|info|warn|error|debug)/.test(line), false, `服务里有 console：${line.trim()}`);
    assert.equal(/hilog\.(debug|info|warn|error|fatal)/.test(line), false, `服务里有 hilog：${line.trim()}`);
  }
  assert.equal(service.includes('writeFile'), false, '只允许服务既有原子写实现/偏好写入，不新增文本写文件');

  // B 服务：每次点击重新读取已保存的 AI 汇总（settingsStore.load），不查 marker/已配置状态；
  // 无效源在调用写入前返回；不写 AI 汇总 store、不打印、不转写原始异常/密钥。
  const reimport = methodBody(SEED_SERVICE_CODE, 'async reimportFromAiSummary(');
  assert.ok(reimport.length > 0, '播种服务必须有 B 手动带入入口');
  assert.match(reimport, /settingsStore\.load\(context\)/);
  assert.match(reimport, /providerId: settings\.aiProviderId/);
  assert.match(reimport, /model: settings\.aiModel/);
  assert.match(reimport, /baseURL: settings\.aiBaseURL/);
  assert.match(reimport, /apiKey: settings\.aiKey/);
  assert.match(reimport, /decideAiReimport\(source\)/);
  assert.match(reimport, /EmbeddedProvider\.get\(\)\.applyAiReimport\(context, decision\.projection, /);
  assert.match(reimport, /if \(!decision\.ok\) \{\s*\n\s*return \{ ok: false, message: decision\.text \};/,
    'B 无效源必须在任何写入前返回');
  assert.equal(/settingsStore\.(save|saveSyncState|saveAiModelsCache)/.test(reimport), false,
    'B 不得写 AI 汇总 store');
  assert.equal(/seedState|KEY_AI_SEED|AI_SEED_MARKER/.test(reimport), false,
    'B 显式点击不得检查 marker/已配置状态');
  assert.equal(/\.message\b/.test(reimport), false, 'B 不得转写原始异常');
  assert.equal(/\$\{[^}]*apiKey[^}]*\}/.test(reimport), false, 'B 不得把密钥插值进字符串');
  for (const line of reimport.split('\n')) {
    assert.equal(/console\.|hilog\./.test(line), false, 'B 服务不得有日志调用');
  }

  // 事务助手：快照五字段 → 写字段 + marker + flush → 回读五字段 → 失败回滚 → false。
  const tx = methodBody(service, 'private async writeProviderRecord(');
  assert.ok(tx.length > 0, '必须有共享写入事务助手');
  const firstPutAt = tx.indexOf('await store.put(');
  assert.ok(firstPutAt > 0, '事务必须包含偏好写入');
  for (const key of ['KEY_PROVIDER_ID', 'KEY_MODEL', 'KEY_BASE_URL', 'KEY_API_KEY', 'KEY_AI_SEED']) {
    const readAt = tx.indexOf(`await this.readRawValue(store, ${key})`);
    assert.ok(readAt > 0 && readAt < firstPutAt, `写前必须快照 ${key}（不得先写后读）`);
  }
  assert.match(tx, /if \(prevProviderId === null \|\| prevModel === null \|\| prevBaseURL === null \|\|\s*\n\s*prevApiKey === null \|\| prevAiSeed === null\) \{\s*\n\s*return false;/,
    '快照任一读取失败必须零写入直接失败');
  assert.match(tx, /const snapshot: EmbeddedProviderRecord = \{[\s\S]*?apiKey: prevApiKey,[\s\S]*?aiSeed: prevAiSeed\s*\};/,
    '快照必须保存旧五字段');
  const puts = tx.slice(firstPutAt);
  assert.match(puts, /await store\.put\(KEY_PROVIDER_ID, next\.providerId\)/);
  assert.match(puts, /await store\.put\(KEY_MODEL, next\.model\)/);
  assert.match(puts, /await store\.put\(KEY_BASE_URL, next\.baseURL\)/);
  assert.match(puts, /if \(replaceKey\) \{\s*\n\s*await store\.put\(KEY_API_KEY, next\.apiKey\);\s*\n\s*\}/,
    'replaceKey=true 才写密钥（A 保持密钥不变）');
  assert.match(puts, /await store\.put\(KEY_AI_SEED, next\.aiSeed\)/);
  assert.match(puts, /await store\.flush\(\)/);
  assert.match(puts, /const verified: boolean = verifyProviderId === next\.providerId &&[\s\S]*?verifyModel === next\.model &&[\s\S]*?verifyBaseURL === next\.baseURL &&[\s\S]*?verifyApiKey === expectedKey &&[\s\S]*?verifyAiSeed === next\.aiSeed;/,
    '写完必须回读校验五个字段');
  const verifyAt = puts.indexOf('const verified: boolean');
  assert.ok(verifyAt > puts.indexOf('await store.flush()'), '回读校验必须在 flush 之后');
  const rollbackCalls = puts.split('await this.restoreProviderRecord(store, snapshot);').length - 1;
  assert.ok(rollbackCalls >= 2, 'put/flush 失败与回读不一致都必须回滚');
  assert.match(puts, /if \(writeFailed\) \{[\s\S]*?await this\.restoreProviderRecord\(store, snapshot\);[\s\S]*?return false;[\s\S]*?\}/,
    '写入失败必须回滚并返回 false');
  assert.match(puts, /if \(!verified\) \{[\s\S]*?await this\.restoreProviderRecord\(store, snapshot\);[\s\S]*?return false;[\s\S]*?\}/,
    '回读不一致必须回滚并返回 false');
  assert.match(puts, /return true;/, '全部校验通过才返回 true');

  const restore = methodBody(service, 'private async restoreProviderRecord(');
  assert.ok(restore.length > 0, '必须有回滚助手');
  for (const key of ['KEY_PROVIDER_ID', 'KEY_MODEL', 'KEY_BASE_URL', 'KEY_API_KEY', 'KEY_AI_SEED']) {
    assert.match(restore, new RegExp(`await store\\.put\\(${key}, snapshot\\.`), `回滚必须恢复 ${key}`);
  }
  assert.match(restore, /await store\.flush\(\)/);
  assert.equal(/\bthrow\b/.test(restore), false, '回滚尽力而为，不得抛异常破坏原始失败结论');

  // B：覆盖四字段 + settled；不查 marker/已有配置（settled 后显式点击仍可覆盖）；校验失败零写入。
  const applyAi = methodBody(service, 'async applyAiReimport(');
  assert.ok(applyAi.length > 0, '必须有 B 写入方法');
  assert.match(applyAi, /normalizeProviderKey\(/, 'B 写入前必须归一/校验密钥');
  assert.match(applyAi, /validateEmbeddedProvider\(/, 'B 仍走统一纯模型校验');
  const aiLockAt = applyAi.indexOf('this.lock()');
  const aiValidateAt = applyAi.indexOf('validateEmbeddedProvider(');
  const aiWriteAt = applyAi.indexOf('this.writeProviderRecord(store, next, true)');
  assert.ok(aiValidateAt > 0 && aiLockAt > aiValidateAt && aiWriteAt > aiLockAt, '校验 → 串行锁 → 事务写入');
  assert.match(applyAi, /aiSeed: AI_SEED_MARKER_SETTLED/, 'B 成功后 marker 必须是 settled');
  assert.match(applyAi, /apiKey: providedKey,/, 'B 写入 AI 汇总的已保存密钥');
  assert.equal(/seedState|KEY_AI_SEED/.test(applyAi.replace(/aiSeed: AI_SEED_MARKER_SETTLED/g, '')), false,
    'B 不得检查 marker 或已配置状态（显式点击可直接覆盖）');
  assert.equal(/readString\(store, KEY_API_KEY\)/.test(applyAi), false, 'B 不要求已有本机密钥');
  assert.equal(/return\s+\{[^}]*apiKey/.test(applyAi), false, 'B 返回值不得带密钥');

  // A：只读镜像；需要本机密钥 presence；只覆盖三字段（replaceKey=false）；marker settled。
  const applyPc = methodBody(service, 'async applyPcMirror(');
  assert.ok(applyPc.length > 0, '必须有 A 应用方法');
  assert.match(applyPc, /this\.readPcMirrorSnapshot\(context\)/, 'A 只读本地工作副本镜像');
  assert.match(applyPc, /decidePcMirrorImport\(snapshot, keyPresent\)/, 'A 决策走纯模型');
  assert.match(applyPc, /readString\(store, KEY_API_KEY\)\)\.length > 0/, 'A 必须检查本机密钥 presence');
  assert.match(applyPc, /if \(!decision\.ok\) \{\s*\n\s*return \{ ok: false, message: decision\.text \};/, '拒绝在任何写入前返回');
  assert.match(applyPc, /this\.writeProviderRecord\(store, next, false\)/, 'A 不替换本机密钥（replaceKey=false）');
  assert.match(applyPc, /aiSeed: AI_SEED_MARKER_SETTLED/, 'A 成功后 marker 必须是 settled');
  assert.match(applyPc, /apiKey: '',/, 'A 事务里的 apiKey 只是占位，不写入（replaceKey=false）');
  assert.equal(/return\s+\{[^}]*apiKey/.test(applyPc), false, 'A 返回值不得带密钥');
  assert.equal(/GitSyncService|commit|push|pullNow|setInterval|setTimeout/.test(applyPc), false,
    'A 不得触发同步/PC 写镜像/定时器');
  const pcLockAt = applyPc.indexOf('this.lock()');
  assert.ok(pcLockAt > 0 && applyPc.indexOf('this.writeProviderRecord') > pcLockAt, 'A 事务写入在串行锁内');

  // 镜像读取助手只读：access/stat/readText，不写/删/rename；路径来自纯模型。
  const readPc = methodBody(service, 'private readPcMirrorSnapshot(');
  assert.ok(readPc.length > 0, '必须有镜像只读助手');
  assert.match(readPc, /const path: string = pcMirrorPath\(context\.filesDir\)/);
  assert.match(readPc, /fs\.accessSync\(path\)/);
  assert.match(readPc, /fs\.statSync\(path\)/);
  assert.match(readPc, /stat\.size > PC_MIRROR_MAX_BYTES/);
  assert.match(readPc, /fs\.readTextSync\(path\)/);
  assert.equal(/write|unlink|rename|mkdir|remove|openSync/.test(readPc), false, '镜像读取不得有任何写/删 API');
  // 整个服务里 pcMirrorPath 只出现在读取助手（不会在别处写仓库路径）。
  const mirrorPathUses = service.split('pcMirrorPath(').length - 1;
  assert.equal(mirrorPathUses, 1, 'pcMirrorPath 仅用于只读镜像路径');

  // 纯模型零 SDK/日志/凭据文件字面量、不写盘。
  for (const forbidden of ['@kit.', '@ohos.', 'hilog.', 'console.', 'fileIo', 'preferences', 'writeFile']) {
    assert.equal(IMPORT_MODEL_CODE.includes(forbidden), false, `纯模型不得引用 ${forbidden}`);
  }
  assert.equal(IMPORT_MODEL_SRC.includes('.credentials.yaml'), false);
  assert.equal(IMPORT_MODEL_SRC.includes('LocalProvider'), false, '共享模型不得出现 harmony-only 页名');
});

// ---------------------------------------------------------------- IMP-09 页面静态

test('IMP-09 LocalProvider 页面：两个显式按钮、就近结果、帮助文案；打开/保存不自动触发', () => {
  assert.match(PAGE_SRC, /AI_REIMPORT_BUTTON_TEXT/);
  assert.match(PAGE_SRC, /PC_MIRROR_BUTTON_TEXT/);
  assert.match(PAGE_SRC, /AI_REIMPORT_HELP_TEXT/);
  assert.match(PAGE_SRC, /PC_MIRROR_HELP_TEXT/);
  assert.match(PAGE_CODE, /Button\(AI_REIMPORT_BUTTON_TEXT\)/);
  assert.match(PAGE_CODE, /Button\(PC_MIRROR_BUTTON_TEXT\)/);
  assert.match(PAGE_CODE, /Text\(AI_REIMPORT_HELP_TEXT\)/);
  assert.match(PAGE_CODE, /Text\(PC_MIRROR_HELP_TEXT\)/);
  assert.match(PAGE_CODE, /@State reimportHint: string = '';/);
  assert.match(PAGE_CODE, /@State mirrorHint: string = '';/);

  // 按钮只由 onClick 显式触发；结果紧邻按钮。
  assert.match(
    PAGE_CODE,
    /Button\(AI_REIMPORT_BUTTON_TEXT\)[\s\S]*?\.onClick\(\(\): void => \{\s*\n\s*this\.reimportFromAiSummary\(\);\s*\n\s*\}\)[\s\S]*?if \(this\.reimportHint !== ''\) \{\s*\n\s*Text\(this\.reimportHint\)/
  );
  assert.match(
    PAGE_CODE,
    /Button\(PC_MIRROR_BUTTON_TEXT\)[\s\S]*?\.onClick\(\(\): void => \{\s*\n\s*this\.applyPcMirror\(\);\s*\n\s*\}\)[\s\S]*?if \(this\.mirrorHint !== ''\) \{\s*\n\s*Text\(this\.mirrorHint\)/
  );
  assert.equal((PAGE_CODE.match(/this\.reimportFromAiSummary\(\);/g) ?? []).length, 1,
    '重新带入只能由唯一按钮点击触发');
  assert.equal((PAGE_CODE.match(/this\.applyPcMirror\(\);/g) ?? []).length, 1,
    '电脑配置应用只能由唯一按钮点击触发');
  assert.equal(/setInterval|setTimeout/.test(PAGE_CODE), false, '页面不新增定时器');

  // 页面方法只调用服务/纯常量，不直接读 AI 汇总/镜像文件，不显示密钥。
  const reimportBlock = methodBody(PAGE_CODE, 'private async reimportFromAiSummary(');
  assert.match(reimportBlock, /EmbeddedProviderSeed\.get\(\)\.reimportFromAiSummary\(context\)/);
  assert.match(reimportBlock, /this\.reimportHint = result\.message;/);
  assert.equal(/settingsStore|apiKey:/i.test(reimportBlock), false, '页面不直接读 AI 汇总，不把密钥放进结果');
  const mirrorBlock = methodBody(PAGE_CODE, 'private async applyPcMirror(');
  assert.match(mirrorBlock, /EmbeddedProvider\.get\(\)\.applyPcMirror\(context\)/);
  assert.match(mirrorBlock, /this\.mirrorHint = result\.message;/);
  assert.equal(/readTextSync|JSON\.parse|settingsStore|pcMirrorPath/.test(mirrorBlock), false,
    '页面不自行读镜像/解析 JSON');
  assert.equal(/apiKey:/i.test(mirrorBlock), false, '结果句不携带密钥');

  // 打开路径仍只做一次性自动播种 + 读取当前配置；不自动应用 BI/A。
  const openBlock = methodBody(PAGE_CODE, 'private async openPage(): Promise<void> {');
  assert.equal(/reimportFromAiSummary|applyPcMirror|applyAiReimport/.test(openBlock), false,
    'openPage 只能保留一次性播种，不能自动带入/应用');
  const appearBlock = methodBody(PAGE_CODE, 'aboutToAppear(): void {');
  assert.match(appearBlock, /this\.openPage\(\);/);
  assert.equal(/reimportFromAiSummary|applyPcMirror/.test(appearBlock), false);
  // 这两个新方法只由页面内的 this.xxx() 调用一次（按钮），页面方法内调服务用 get().xxx()。
  assert.equal((PAGE_CODE.match(/this\.reimportFromAiSummary\(/g) ?? []).length, 1);
  assert.equal((PAGE_CODE.match(/this\.applyPcMirror\(/g) ?? []).length, 1);

  // 结果只来自 static 消息；catch 兜底也用纯模型常量（不含原始异常/密钥）。
  assert.match(PAGE_SRC, /AI_REIMPORT_WRITE_FAILED_MESSAGE/);
  assert.match(PAGE_SRC, /PC_MIRROR_WRITE_FAILED_MESSAGE/);
  assert.equal(/Text\(\(?this\.apiKey/.test(PAGE_CODE), false);
  for (const line of PAGE_CODE.split('\n')) {
    if (/reimportHint|mirrorHint/.test(line)) {
      assert.equal(/apiKey/.test(line), false, `结果句不得引用密钥：${line.trim()}`);
    }
  }
});

// ---------------------------------------------------------------- IMP-10 应用只读不写路径

test('IMP-10 A 应用侧只读：上传范围/桥白名单/protect 排除 config/nonsecret.json；源码只读该路径', () => {
  const mirrorPath = 'config/nonsecret.json';
  assert.equal(scope.isUploadableTimelinePath(mirrorPath), false, '上传范围不得接受镜像路径');
  assert.equal(scope.isUploadableTimelinePath(mirrorPath, 'tablet'), false);
  const part = scope.partitionDirtyPaths([mirrorPath]);
  assert.deepEqual(part.uploadable, []);
  assert.deepEqual(part.notUploadable, [mirrorPath]);
  assert.deepEqual(scope.stagePathsForCycle([mirrorPath], [mirrorPath], ['2026-12-18']), [],
    '周期提交集合即使被传入镜像路径也必须排除');
  assert.deepEqual(scope.stagePathsForCycle([], [mirrorPath], []), []);

  // 桥：commitPaths 白名单仍只有 devices/registry.jsonl；addCommit 白名单没有 config 槽位；
  // protect 只收窄到 timeline/声明/消息/本机 chat-sessions（镜像一律不保护，pull 时才可 checkout）。
  assert.match(BRIDGE_SRC, /var COMMIT_PATH_WHITELIST = \['devices\/registry\.jsonl'\];/);
  const addCommitBlock = BRIDGE_SRC.slice(
    BRIDGE_SRC.indexOf("if (op === 'addCommit')"),
    BRIDGE_SRC.indexOf('for (var i = 0; i < paths.length; i++) {', BRIDGE_SRC.indexOf("if (op === 'addCommit')"))
  );
  assert.ok(addCommitBlock.length > 0, '必须能定位 addCommit 白名单');
  assert.equal(addCommitBlock.includes('config/'), false, 'addCommit 不得出现 config 白名单');
  assert.equal(addCommitBlock.includes('nonsecret'), false);
  assert.equal(addCommitBlock.includes("indexOf('config"), false);
  assert.equal(addCommitBlock.includes('isConfig'), false);
  const protectBlock = BRIDGE_SRC.slice(
    BRIDGE_SRC.indexOf('function protectPathsFromJson('),
    BRIDGE_SRC.indexOf('var PROTECT_MAX_ROWS', BRIDGE_SRC.indexOf('function protectPathsFromJson('))
  );
  assert.ok(protectBlock.length > 0, '必须能定位 protectPathsFromJson');
  assert.equal(protectBlock.includes('config/'), false, 'protect 不得保护 config 路径');
  assert.equal(protectBlock.includes('nonsecret'), false);
  assert.equal(protectBlock.includes("indexOf('config"), false);

  // 应用源码里出现 `nonsecret` 的只能是：纯模型（常量/文案）与配置服务的只读助手。
  const roots = [
    join(appRoot, 'entry/src/main/ets'),
    join(appRoot, 'entry/src/harmony/ets')
  ];
  const hits = [];
  for (const root of roots) {
    for (const file of listFiles(root, ['.ts', '.ets'])) {
      if (readFileSync(file, 'utf8').toLowerCase().includes('nonsecret')) {
        hits.push(relToEts(file));
      }
    }
  }
  assert.deepEqual(hits.sort(), [
    'harmony/ets/services/embeddedProvider.ets',
    'main/ets/model/embeddedProviderImport.ts'
  ], `仅纯模型与只读服务可提到镜像路径，实测：${hits.join(', ')}`);
  // 服务中该路径只在读取助手出现；没有任何写 API 与之同块。
  const service = PROVIDER_SERVICE_CODE;
  assert.equal(service.split('pcMirrorPath(').length - 1, 1, '镜像路径只用于只读读取');
  assert.equal(existsSync(join(appRoot, 'entry/src/main/ets/services/embeddedProvider.ets')), false,
    'harmony-only 服务不得落到共享 main 树');
  assert.equal(existsSync(join(appRoot, 'entry/src/main/ets/model/embeddedProviderImport.ts')), true,
    '纯模型必须在共享 main 树以便 tsc/Node 测试覆盖');
});

// ---------------------------------------------------------------- IMP-11 不自动 / 不再次自动播种

test('IMP-11 新方法没有启动路径调用；settled 仍阻止自动播种（无自动应用/无自动再次带入）', () => {
  const source = {
    providerId: 'deepseek', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com/v1', apiKey: SENTINEL
  };
  // B/A 成功后 marker 都是 settled；自动播种在 marker 非空时 noop（不再次自动复制）。
  for (const marker of ['seeded', 'settled']) {
    const decision = seed.decideProviderSeed({ marker, dsh: EMPTY_DSH, source });
    assert.equal(decision.action, seed.AI_SEED_ACTION_NOOP);
    assert.equal(decision.reason, seed.AI_SEED_REASON_MARKER_PRESENT);
    assert.equal(decision.marker, '', '自动播种不得改写非空 marker');
  }
  // 已配置（有密钥）时即使 marker 为空也只会 settle，绝不自动覆盖。
  const configured = seed.decideProviderSeed({
    marker: '', dsh: { providerId: '', model: '', baseURL: '', keyPresent: true }, source
  });
  assert.equal(configured.action, seed.AI_SEED_ACTION_SETTLE);
  assert.equal(configured.marker, seed.AI_SEED_MARKER_SETTLED);

  // 新方法只允许在页面（按钮/方法）、配置服务、播种服务里出现；启动路径不引用。
  const allowed = {
    reimportFromAiSummary: [
      'harmony/ets/pages/LocalProvider.ets',
      'harmony/ets/services/embeddedProviderSeed.ets'
    ],
    applyPcMirror: [
      'harmony/ets/pages/LocalProvider.ets',
      'harmony/ets/services/embeddedProvider.ets'
    ],
    applyAiReimport: [
      'harmony/ets/services/embeddedProvider.ets',
      'harmony/ets/services/embeddedProviderSeed.ets'
    ]
  };
  const roots = [
    join(appRoot, 'entry/src/main/ets'),
    join(appRoot, 'entry/src/harmony/ets')
  ];
  const allSources = [];
  for (const root of roots) {
    for (const file of listFiles(root, ['.ts', '.ets'])) {
      allSources.push({ rel: relToEts(file), source: readFileSync(file, 'utf8') });
    }
  }
  for (const [name, files] of Object.entries(allowed)) {
    const hits = allSources.filter((entry) => entry.source.includes(name)).map((entry) => entry.rel).sort();
    assert.deepEqual(hits, [...files].sort(),
      `${name} 只能出现在显式按钮/服务调用链，不得被启动路径自动调用；实测：${hits.join(', ')}`);
  }
  for (const rel of [
    'main/ets/entryability/EntryAbility.ets',
    'main/ets/pages/Home.ets',
    'harmony/ets/services/embeddedHost.ets',
    'main/ets/common/platformFeatures.ets',
    'harmony/ets/common/platformFeatures.ets'
  ]) {
    const entry = allSources.find((item) => item.rel === rel);
    assert.ok(entry, `${rel} 必须存在`);
    assert.equal(/reimportFromAiSummary|applyPcMirror|applyAiReimport/.test(entry.source), false,
      `${rel} 不得自动触发新方法`);
  }
});

// ---------------------------------------------------------------- IMP-12 跨包 schema 对齐：大写协议

test('IMP-12 大写协议 baseURL：PC 写者输出被应用解析/决策接受，custom 归一，预设源仍强制预设地址', () => {
  // 逐字节模拟 PC 写者（packages/dsh-dots/src/sync/configMirror.ts 的 canonical 单行 JSON + 结尾 LF）：
  // 写者 `/^https?:\/\//i` 接受大写协议并原样输出（不归一）。
  const writerText = `${JSON.stringify({
    schemaVersion: 1,
    source: 'pc-dsh',
    updatedAt: '2026-12-18T21:37:26.000Z',
    providerId: 'custom',
    model: 'm',
    baseURL: 'HTTPS://Example.test/v1'
  })}\n`;
  assert.equal(writerText.includes('HTTPS://Example.test/v1'), true,
    '夹具必须包含写者原样输出的 uppercase 协议');

  const parsed = imp.parsePcMirror(writerText);
  assert.equal(parsed.ok, true, 'PC 写者可输出的 uppercase 协议镜像必须被应用接受（不再是 corrupt）');
  assert.deepEqual(parsed.config, {
    providerId: 'custom',
    model: 'm',
    baseURL: 'HTTPS://Example.test/v1'
  });

  const decision = imp.decidePcMirrorImport(textSnapshot(writerText), true);
  assert.equal(decision.ok, true, decision.text);
  assert.equal(decision.text, '已应用电脑同步的模型配置：custom / m；退出应用并重新打开后生效；API Key 仍只存本机。');
  assert.equal(decision.replaceKey, false, '本机 API Key 保留，不被镜像替换');
  assert.equal(Object.keys(decision.projection).sort().join(','), 'baseURL,label,model,providerId');
  assert.equal(decision.projection.label, '自定义（OpenAI 兼容）');
  // normalizeBaseURL：协议与主机小写，路径大小写保留、尾斜杠去除。
  assert.equal(decision.projection.baseURL, 'https://example.test/v1');
  assert.equal('apiKey' in decision, false);
  assertNoSecret(JSON.stringify(decision), '大写协议镜像决定');

  // 非法地址仍拒绝：不能因大小写放宽而通过解析层。
  for (const bad of ['HTTPS://', 'HTTP://exa mple.test/v1', 'HTTPS://user@Example.test/v1']) {
    const parsedBad = imp.parsePcMirror(JSON.stringify(mirrorDoc({ baseURL: bad })));
    assert.equal(parsedBad.ok, false, `非法/不受支持地址必须仍被拒绝：${bad}`);
  }
  // 只有路径没有主机：schema 层按既有规则放行，决策层由 validateEmbeddedProvider 拒绝、零应用。
  const missingHost = decideMirror(mirrorDoc({ providerId: 'custom', model: 'm', baseURL: 'HTTPS:///v1' }));
  assert.equal(missingHost.ok, false, 'custom 缺主机不得通过本机校验');
  assert.equal(missingHost.text, imp.PC_MIRROR_INVALID_MESSAGE);

  // 预设源：uppercase 协议地址合法但按现有规则被忽略，一律用预设地址（不采用镜像地址）。
  for (const [providerId, model, presetBase] of [
    ['deepseek', 'deepseek-chat', 'https://api.deepseek.com/v1'],
    ['openrouter', 'anthropic/claude-3.5-sonnet', 'https://openrouter.ai/api/v1'],
    ['opencode-go', 'deepseek-v4.1-flash', 'https://opencode.ai/inference/go/openai/v1']
  ]) {
    const doc = mirrorDoc({ providerId, model, baseURL: 'HTTPS://Evil.Example/v1' });
    const parsedPreset = imp.parsePcMirror(JSON.stringify(doc));
    assert.equal(parsedPreset.ok, true, `${providerId} uppercase 协议镜像应可解析`);
    const presetDecision = decideMirror(doc);
    assert.equal(presetDecision.ok, true, presetDecision.text);
    assert.equal(presetDecision.projection.providerId, providerId);
    assert.equal(presetDecision.projection.baseURL, presetBase,
      `${providerId} 必须使用预设地址而不是镜像里的 uppercase 协议地址`);
    assert.equal(presetDecision.replaceKey, false);
    assertNoSecret(JSON.stringify(presetDecision), '预设源 uppercase 协议决定');
  }
});
