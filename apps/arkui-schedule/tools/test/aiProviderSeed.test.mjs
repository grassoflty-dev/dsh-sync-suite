/**
 * b70「AI 汇总 → 本机 DSH 模型」一次性播种（`mod-app-ai-provider-seed`）的守卫。
 *
 * 纯模型 `model/embeddedProviderSeed.ts` 在这里按真函数跑（先 tsc 编译到 `tools/.build/model/`）；
 * harmony 服务 `.ets` 只能做源码级断言（Node 跑不了 ArkTS 运行时）。
 *
 * 钉住的事：
 *   S-1 常量 / 披露句逐字、marker 键与状态；
 *   S-2 身份映射（复用 `AI_PROVIDERS` + `validateEmbeddedProvider`，不建第二张表）；
 *   S-3 决策状态机：未配置+无密钥+源完整才 seed；已配置/已有密钥 settle；无效源静默 noop；
 *   S-4 非空 marker 永远阻止自动播种；手工保存/清除 → settled；披露只在 seeded 显示；
 *   S-5 结果 / 决策 / 结果视图永不携带密钥值；
 *   S-6 harmony 服务单飞、只读 `settingsStore`、不打印、不写 AI 汇总 store；
 *   S-7 触发顺序：host `ensureDirs → seed → prepareForHost → runtime.start`；行刷新先 seed；
 *       LocalProvider 打开先 seed、披露行只在 seeded、保存/清除隐藏；EntryAbility/Home 不播种；
 *   S-8 覆盖层生成路径登记（GENERATED_PATHS / .gitignore）与凭据卫生扫描登记。
 *
 * 前置：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { GENERATED_PATHS } from '../overlay.mjs';
import { requireOverlayRestored } from './guard.mjs';
import { stripComments } from './helpers/etsSource.mjs';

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

requireOverlayRestored('aiProviderSeed.test.mjs');

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = resolve(appRoot, '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const readIfExists = (rel) => (existsSync(join(appRoot, rel)) ? read(rel) : '');
const code = (rel) => stripComments(readIfExists(rel));

const { AI_PROVIDERS, CUSTOM_PROVIDER_ID } = await import('../.build/model/aiProvider.js');
const embedded = await import('../.build/model/embeddedProvider.js');
const seed = await import('../.build/model/embeddedProviderSeed.js');

const SENTINEL = 'sk-SENTINEL-AI-SEED-DO-NOT-LEAK-0123456789abcdef';
const EMPTY_DSH = { providerId: '', model: '', baseURL: '', keyPresent: false };
const DEEPSEEK = AI_PROVIDERS.find((preset) => preset.id === 'deepseek');
const DEEPSEEK_SOURCE = {
  providerId: 'deepseek',
  model: 'deepseek-chat',
  baseURL: DEEPSEEK.baseURL,
  apiKey: SENTINEL
};

const SEED_MODEL_SRC = readIfExists('entry/src/main/ets/model/embeddedProviderSeed.ts');
const SEED_MODEL_CODE = code('entry/src/main/ets/model/embeddedProviderSeed.ts');
const SEED_SERVICE_SRC = readIfExists('entry/src/harmony/ets/services/embeddedProviderSeed.ets');
const SEED_SERVICE_CODE = code('entry/src/harmony/ets/services/embeddedProviderSeed.ets');
const EMBEDDED_SERVICE_SRC = read('entry/src/harmony/ets/services/embeddedProvider.ets');
const EMBEDDED_SERVICE_CODE = code('entry/src/harmony/ets/services/embeddedProvider.ets');
const HOST_CODE = code('entry/src/harmony/ets/services/embeddedHost.ets');
const HARMONY_PF_CODE = code('entry/src/harmony/ets/common/platformFeatures.ets');
const SHARED_PF = read('entry/src/main/ets/common/platformFeatures.ets');
const LOCAL_PROVIDER_SRC = read('entry/src/harmony/ets/pages/LocalProvider.ets');
const LOCAL_PROVIDER_CODE = code('entry/src/harmony/ets/pages/LocalProvider.ets');
const ENTRY_ABILITY = read('entry/src/main/ets/entryability/EntryAbility.ets');
const HOME = read('entry/src/main/ets/pages/Home.ets');
const GITIGNORE = readFileSync(join(repoRoot, '.gitignore'), 'latin1');
const HYGIENE = read('tools/test/credentialHygiene.test.mjs');

/** 取某个方法体：从签名到下一个两空格缩进的成员。 */
function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `找不到签名：${signature}`);
  const rest = source.slice(start + signature.length);
  const end = rest.search(/\n {2}(?:async |private |static |\/\*\*)/);
  return end < 0 ? rest : rest.slice(0, end);
}

// ---------------------------------------------------------------- S-1 常量 / 文案

test('M-SEED-01 常量：marker 键 aiSeed、状态空/seeded/settled、披露句逐字', () => {
  assert.equal(seed.AI_SEED_MARKER_KEY, 'aiSeed');
  assert.equal(seed.AI_SEED_MARKER_NONE, '');
  assert.equal(seed.AI_SEED_MARKER_SEEDED, 'seeded');
  assert.equal(seed.AI_SEED_MARKER_SETTLED, 'settled');
  assert.equal(
    seed.AI_SEED_DISCLOSURE_TEXT,
    '当前模型与 API Key 首次从「AI 汇总」复制，仅在本机使用、未上传；清除后不会自动再次复制。'
  );
  assert.equal(seed.AI_SEED_ACTION_NOOP, 'noop');
  assert.equal(seed.AI_SEED_ACTION_SEED, 'seed');
  assert.equal(seed.AI_SEED_ACTION_SETTLE, 'settle');
  assert.equal(seed.AI_SEED_STATUS_SEEDED, 'seeded');
  assert.equal(seed.AI_SEED_STATUS_SETTLED, 'settled');
  assert.equal(seed.AI_SEED_STATUS_NOOP, 'noop');
  assert.equal(seed.AI_SEED_STATUS_FAILED, 'failed');
});

test('M-SEED-01b 披露与 marker 转移：只在 seeded 显示；手工保存 / 清除都 → settled', () => {
  assert.equal(seed.seedDisclosureText('seeded'), seed.AI_SEED_DISCLOSURE_TEXT);
  assert.equal(seed.seedDisclosureText('  seeded  '), seed.AI_SEED_DISCLOSURE_TEXT);
  assert.equal(seed.seedDisclosureText('settled'), '');
  assert.equal(seed.seedDisclosureText(''), '');
  assert.equal(seed.seedDisclosureText('anything'), '');
  assert.equal(seed.isSeedDisclosureVisible('seeded'), true);
  assert.equal(seed.isSeedDisclosureVisible('settled'), false);
  assert.equal(seed.seedMarkerForManualSave(), 'settled');
  assert.equal(seed.seedMarkerForClearKey(), 'settled');
});

// ---------------------------------------------------------------- S-2 身份映射

test('M-SEED-02 身份映射：五个预设的 AI 汇总字段原样进入本机 DSH 校验（无第二张 provider 表）', () => {
  assert.equal(AI_PROVIDERS.length, 5);
  for (const preset of AI_PROVIDERS) {
    const model = preset.id === CUSTOM_PROVIDER_ID ? 'my-model' : preset.models[0].id;
    const baseURL = preset.id === CUSTOM_PROVIDER_ID ? 'https://my.example.com/v1' : preset.baseURL;
    const draft = seed.mapAiSourceToEmbeddedDraft({
      providerId: preset.id,
      model,
      baseURL,
      apiKey: SENTINEL
    });
    assert.deepEqual(draft, { providerId: preset.id, model, baseURL });
    const check = embedded.validateEmbeddedProvider(draft);
    assert.equal(check.ok, true, `${preset.id} 应通过校验：${check.message}`);
    assert.equal(check.projection.providerId, preset.id, 'provider id 必须身份映射');
    assert.equal(check.projection.label, preset.label);
    assert.equal(
      check.projection.baseURL,
      preset.id === CUSTOM_PROVIDER_ID ? 'https://my.example.com/v1' : preset.baseURL
    );
    assert.equal(JSON.stringify(draft).includes(SENTINEL), false, '草稿不得携带密钥');
  }
  const opencodeGo = AI_PROVIDERS.find((preset) => preset.id === 'opencode-go');
  assert.ok(opencodeGo, 'AI_PROVIDERS 必须含 opencode-go');
  assert.equal(opencodeGo.baseURL, 'https://opencode.ai/inference/go/openai/v1');
  const okGo = embedded.validateEmbeddedProvider(
    seed.mapAiSourceToEmbeddedDraft({
      providerId: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      baseURL: opencodeGo.baseURL,
      apiKey: SENTINEL
    })
  );
  assert.equal(okGo.ok, true, okGo.message);
  assert.equal(okGo.projection.baseURL, 'https://opencode.ai/inference/go/openai/v1');
  // 不另建 provider 表 / 地址表：不得出现预设地址字面量或重新声明源清单。
  assert.equal(SEED_MODEL_CODE.includes('https://api.deepseek.com'), false);
  assert.equal(SEED_MODEL_CODE.includes('opencode.ai'), false);
  assert.equal(SEED_MODEL_CODE.includes('https://api.openai.com'), false);
  assert.equal(SEED_MODEL_CODE.includes('https://openrouter.ai'), false);
  assert.match(SEED_MODEL_CODE, /from '\.\/embeddedProvider'/);
  assert.equal(SEED_MODEL_CODE.includes('const AI_PROVIDERS'), false);
});

// ---------------------------------------------------------------- S-3 决策状态机

test('M-SEED-03 播种决策：DSH 未配置 + 无密钥 + AI 源完整 → seed + marker seeded；结果不含密钥', () => {
  const decision = seed.decideProviderSeed({ marker: '', dsh: EMPTY_DSH, source: DEEPSEEK_SOURCE });
  assert.equal(decision.action, seed.AI_SEED_ACTION_SEED);
  assert.equal(decision.marker, 'seeded');
  assert.equal(decision.reason, seed.AI_SEED_REASON_READY);
  assert.equal(decision.projection.providerId, 'deepseek');
  assert.equal(decision.projection.model, 'deepseek-chat');
  assert.equal(decision.projection.baseURL, DEEPSEEK.baseURL);
  assert.equal(decision.projection.label, DEEPSEEK.label);
  assert.deepEqual(
    Object.keys(decision.projection).sort(),
    ['baseURL', 'label', 'model', 'providerId'],
    '投影仍然只有四字段，没有密钥'
  );
  assert.equal(JSON.stringify(decision).includes(SENTINEL), false, '决策结果不得携带密钥值');

  const opencodeGo = seed.decideProviderSeed({
    marker: '',
    dsh: EMPTY_DSH,
    source: {
      providerId: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
      apiKey: SENTINEL
    }
  });
  assert.equal(opencodeGo.action, seed.AI_SEED_ACTION_SEED);
  assert.equal(opencodeGo.projection.providerId, 'opencode-go');
  assert.equal(opencodeGo.projection.baseURL, 'https://opencode.ai/inference/go/openai/v1');

  // 源密钥首尾空白先归一，再判定非空。
  const trimmed = seed.decideProviderSeed({
    marker: '',
    dsh: EMPTY_DSH,
    source: { ...DEEPSEEK_SOURCE, apiKey: `  ${SENTINEL}  ` }
  });
  assert.equal(trimmed.action, seed.AI_SEED_ACTION_SEED);
});

test('M-SEED-03b 永不覆盖：DSH 已配置或已有密钥 → settle；有配置无密钥 → seed 覆盖配置并补密钥', () => {
  const configured = { providerId: 'deepseek', model: 'deepseek-chat', baseURL: DEEPSEEK.baseURL, keyPresent: true };
  let decision = seed.decideProviderSeed({ marker: '', dsh: configured, source: DEEPSEEK_SOURCE });
  assert.equal(decision.action, seed.AI_SEED_ACTION_SETTLE);
  assert.equal(decision.marker, seed.AI_SEED_MARKER_SETTLED);
  assert.equal(decision.reason, seed.AI_SEED_REASON_DSH_MANAGED);
  assert.equal(decision.projection.providerId, '', 'settle 不产出播种投影');

  // 密钥存在但 DSH 配置无效：绝不覆盖用户密钥，settle。
  const invalidWithKey = { providerId: 'not-a-provider', model: '', baseURL: '', keyPresent: true };
  decision = seed.decideProviderSeed({ marker: '', dsh: invalidWithKey, source: DEEPSEEK_SOURCE });
  assert.equal(decision.action, seed.AI_SEED_ACTION_SETTLE);
  assert.equal(decision.marker, seed.AI_SEED_MARKER_SETTLED);
  assert.equal(decision.reason, seed.AI_SEED_REASON_DSH_MANAGED);
  assert.equal(JSON.stringify(decision).includes(SENTINEL), false);

  // 有旧配置但无密钥：视为未配置，用 AI 汇总覆盖配置并补密钥。
  const partial = { providerId: 'openrouter', model: 'anthropic/claude-3.5-sonnet', baseURL: 'https://openrouter.ai/api/v1', keyPresent: false };
  decision = seed.decideProviderSeed({ marker: '', dsh: partial, source: DEEPSEEK_SOURCE });
  assert.equal(decision.action, seed.AI_SEED_ACTION_SEED);
  assert.equal(decision.marker, seed.AI_SEED_MARKER_SEEDED);
  assert.equal(decision.projection.providerId, 'deepseek');
  assert.equal(decision.projection.model, 'deepseek-chat');
});

test('M-SEED-04 不完整/无效 AI 源：静默 noop、不写 marker、不抛、不含密钥', () => {
  const cases = [
    null,
    { ...DEEPSEEK_SOURCE, apiKey: '' },
    { ...DEEPSEEK_SOURCE, apiKey: '   ' },
    { ...DEEPSEEK_SOURCE, apiKey: 'sk-a\nb' },
    { ...DEEPSEEK_SOURCE, apiKey: 'sk-a\rb' },
    { ...DEEPSEEK_SOURCE, providerId: 'not-a-provider' },
    { ...DEEPSEEK_SOURCE, providerId: '' },
    { ...DEEPSEEK_SOURCE, model: '' },
    { ...DEEPSEEK_SOURCE, model: '   ' },
    { ...DEEPSEEK_SOURCE, model: 'bad model' },
    { ...DEEPSEEK_SOURCE, providerId: CUSTOM_PROVIDER_ID, baseURL: '' },
    { ...DEEPSEEK_SOURCE, providerId: CUSTOM_PROVIDER_ID, baseURL: 'ftp://example.com/v1' },
    { ...DEEPSEEK_SOURCE, providerId: CUSTOM_PROVIDER_ID, baseURL: 'https://user:pass@example.com/v1' },
    { ...DEEPSEEK_SOURCE, providerId: CUSTOM_PROVIDER_ID, baseURL: 'https://example.com/v1?x=1' }
  ];
  for (const source of cases) {
    const decision = seed.decideProviderSeed({ marker: '', dsh: EMPTY_DSH, source });
    assert.equal(decision.action, seed.AI_SEED_ACTION_NOOP, `源应静默跳过：${JSON.stringify(source)}`);
    assert.equal(decision.marker, '', '无效源不得写 marker（留待用户修正后重试）');
    assert.equal(decision.projection.providerId, '');
    assert.equal(JSON.stringify(decision).includes(SENTINEL), false);
  }
  // custom 合法地址归一后可用。
  const custom = seed.decideProviderSeed({
    marker: '',
    dsh: EMPTY_DSH,
    source: { providerId: CUSTOM_PROVIDER_ID, model: 'm', baseURL: '  My.Example.com/v1/  ', apiKey: SENTINEL }
  });
  assert.equal(custom.action, seed.AI_SEED_ACTION_SEED);
  assert.equal(custom.projection.baseURL, 'https://my.example.com/v1');
});

test('M-SEED-05 非空 marker 永远阻止自动播种（seeded/settled/任意非空）', () => {
  for (const marker of ['seeded', 'settled', '  seeded  ', 'weird-marker']) {
    const decision = seed.decideProviderSeed({ marker, dsh: EMPTY_DSH, source: DEEPSEEK_SOURCE });
    assert.equal(decision.action, seed.AI_SEED_ACTION_NOOP);
    assert.equal(decision.marker, '', '已存在 marker 时不得改写它');
    assert.equal(decision.reason, seed.AI_SEED_REASON_MARKER_PRESENT);
    assert.equal(decision.projection.providerId, '');
    assert.equal(JSON.stringify(decision).includes(SENTINEL), false);
  }
});

test('M-SEED-06 settingsStore 读取失败（source=null）与坏输入：noop、不抛、typed 结果', () => {
  const decision = seed.decideProviderSeed({ marker: '', dsh: EMPTY_DSH, source: null });
  assert.equal(decision.action, seed.AI_SEED_ACTION_NOOP);
  assert.equal(decision.reason, seed.AI_SEED_REASON_SOURCE_UNAVAILABLE);
  assert.equal(decision.marker, '');
  assert.equal(decision.projection.providerId, '');

  for (const bad of [
    null,
    undefined,
    {},
    { marker: '', dsh: null, source: null },
    { marker: 123, dsh: {}, source: {} },
    { marker: '', dsh: { keyPresent: 'yes' }, source: { providerId: 7, model: null, baseURL: {}, apiKey: 42 } }
  ]) {
    const out = seed.decideProviderSeed(bad);
    assert.equal(typeof out.action, 'string');
    assert.equal(out.action, seed.AI_SEED_ACTION_NOOP);
    assert.equal(out.marker, '');
    assert.equal(JSON.stringify(out).includes(SENTINEL), false);
  }
  // 结果视图只带 status/reason，不含密钥。
  const outcome = seed.seedOutcome(seed.AI_SEED_STATUS_NOOP, seed.AI_SEED_REASON_SOURCE_UNAVAILABLE);
  assert.equal(JSON.stringify(outcome).includes(SENTINEL), false);
  assert.equal(Object.keys(outcome).sort().join(','), 'reason,status');
});

// ---------------------------------------------------------------- S-4 纯模型来源纪律

test('M-SEED-07 纯模型零 SDK / 零日志 / 零凭据文件字面量 / 不序列化密钥', () => {
  assert.ok(SEED_MODEL_SRC.length > 0, 'model/embeddedProviderSeed.ts 必须存在');
  for (const forbidden of ['@kit.', '@ohos.', 'hilog.', 'console.', 'fileIo', 'preferences']) {
    assert.equal(SEED_MODEL_CODE.includes(forbidden), false, `纯模型不得引用 ${forbidden}`);
  }
  assert.equal(SEED_MODEL_SRC.includes('.credentials.yaml'), false, '纯模型不得出现凭据文件字面量');
  assert.equal(/JSON\.stringify\([^)]*apiKey/.test(SEED_MODEL_CODE), false, '纯模型不得序列化密钥');
  assert.equal(/settingsStore/.test(SEED_MODEL_CODE), false, '纯模型不得引用 settingsStore');
});

// ---------------------------------------------------------------- S-5 harmony 服务（源码级）

test('M-SEED-08 embeddedProvider.ets：aiSeed 标记读写、applySeed 复核后再写、保存/清除 settle、无日志不沾 settingsStore', () => {
  const source = EMBEDDED_SERVICE_CODE;
  assert.ok(source.includes('AI_SEED_MARKER_KEY'), '必须使用 marker 键常量');
  assert.ok(source.includes('AI_SEED_MARKER_SEEDED'), '必须写 seeded 标记');
  assert.ok(source.includes('AI_SEED_MARKER_SETTLED'), '保存/清除必须写 settled 标记');
  assert.match(source, /async seedState\(context: common\.UIAbilityContext\): Promise<string>/);
  assert.match(source, /async applySeed\(/);
  assert.match(source, /async settleSeed\(context: common\.UIAbilityContext\): Promise<boolean>/);

  const saveBlock = methodBody(source, 'async save(');
  assert.match(saveBlock, /await store\.put\(KEY_AI_SEED, AI_SEED_MARKER_SETTLED\)/, '手工保存必须把 marker 置为 settled');
  assert.match(saveBlock, /await store\.flush\(\)/, '保存必须 flush');
  assert.equal(/AI_SEED_MARKER_SEEDED/.test(saveBlock), false, '手工保存不得写 seeded');

  const clearBlock = methodBody(source, 'async clearKey(');
  assert.match(clearBlock, /await store\.put\(KEY_AI_SEED, AI_SEED_MARKER_SETTLED\)/, '清除密钥必须置 settled（不再自动播种）');
  assert.match(clearBlock, /await store\.delete\(KEY_API_KEY\)/, '清除仍只删密钥');
  assert.match(clearBlock, /await store\.flush\(\)/);

  const applyBlock = methodBody(source, 'async applySeed(');
  assert.match(applyBlock, /normalizeProviderKey\(/, '播种写入前必须归一/校验密钥');
  assert.match(applyBlock, /const marker: string = await this\.readString\(store, KEY_AI_SEED\);/, '写入前必须重读 marker');
  assert.match(applyBlock, /if \(marker !== ''\) \{\s*\n\s*return false;/, 'marker 非空时绝不写入');
  assert.match(applyBlock, /const currentKey: string = await this\.readString\(store, KEY_API_KEY\);/, '必须重读已存密钥 presence');
  assert.match(applyBlock, /if \(currentKey\.length > 0\) \{\s*\n\s*return false;/, '已有密钥时绝不覆盖');
  assert.match(applyBlock, /validateEmbeddedProvider\(draft\)/, '播种仍走统一纯模型校验');
  assert.match(applyBlock, /await store\.put\(KEY_PROVIDER_ID, check\.projection\.providerId\)/);
  assert.match(applyBlock, /await store\.put\(KEY_MODEL, check\.projection\.model\)/);
  assert.match(applyBlock, /await store\.put\(KEY_BASE_URL, check\.projection\.baseURL\)/);
  assert.match(applyBlock, /await store\.put\(KEY_API_KEY, /);
  assert.match(applyBlock, /await store\.put\(KEY_AI_SEED, AI_SEED_MARKER_SEEDED\)/);
  assert.match(applyBlock, /await store\.flush\(\)/);
  const putKeyAt = applyBlock.indexOf('await store.put(KEY_API_KEY');
  const markerAt = applyBlock.indexOf('AI_SEED_MARKER_SEEDED');
  const flushAt = applyBlock.indexOf('await store.flush()');
  assert.ok(putKeyAt > 0 && markerAt > putKeyAt && flushAt > markerAt, '字段/密钥写入 → seeded 标记 → flush 顺序固定');

  const settleBlock = methodBody(source, 'async settleSeed(');
  assert.match(settleBlock, /await store\.put\(KEY_AI_SEED, AI_SEED_MARKER_SETTLED\)/);
  assert.match(settleBlock, /await store\.flush\(\)/);
  assert.equal(/KEY_API_KEY|apiKey/.test(settleBlock), false, 'settle 不得触碰密钥');

  assert.equal(source.includes('settingsStore'), false, '配置服务仍不碰 settingsStore');
  for (const line of source.split('\n')) {
    assert.equal(/console\.(log|info|warn|error|debug)/.test(line), false, `服务里有 console：${line.trim()}`);
    assert.equal(/hilog\.(debug|info|warn|error|fatal)/.test(line), false, `服务里有 hilog：${line.trim()}`);
  }
  assert.equal(/return\s+\{[^}]*apiKey/.test(source), false, '不得把密钥放进返回对象');
});

test('M-SEED-09 embeddedProviderSeed.ets：单飞、只读 settingsStore、失败 noop、无日志/无密钥回显', () => {
  assert.ok(SEED_SERVICE_SRC.length > 0, 'harmony/ets/services/embeddedProviderSeed.ets 必须存在');
  const source = SEED_SERVICE_CODE;
  for (const line of source.split('\n')) {
    assert.equal(/console\.(log|info|warn|error|debug)/.test(line), false, `服务里有 console：${line.trim()}`);
    assert.equal(/hilog\.(debug|info|warn|error|fatal)/.test(line), false, `服务里有 hilog：${line.trim()}`);
  }
  assert.match(source, /import \{ settingsStore \} from '\.\.\/services\/settingsStore';|import \{ settingsStore \} from '\.\/settingsStore';/);
  assert.match(source, /import \{ EmbeddedProvider \} from '\.\/embeddedProvider';/);
  assert.match(source, /from '\.\.\/model\/embeddedProviderSeed'/);
  // 只读 AI 汇总 store：没有 save/写入口，也不自己打开偏好文件。
  assert.equal(/settingsStore\.save\(/.test(source), false, '播种不得写 AI 汇总 store');
  assert.equal(/settingsStore\.(save|saveSyncState|saveAiModelsCache)/.test(source), false);
  assert.equal(source.includes('getPreferences'), false, '不直接打开偏好文件');
  assert.equal(source.includes('schedule_settings'), false, '不直接读 schedule_settings');
  assert.equal(source.includes('.credentials.yaml'), false);
  // 单飞：并发共享同一个 inflight Promise，完成后清空（未写标记可重试）。
  assert.match(source, /private inflight: Promise<AiSeedOutcome> \| null = null;/);
  assert.match(source, /if \(this\.inflight !== null\) \{\s*\n\s*return this\.inflight;/);
  assert.match(source, /this\.inflight = run;/);
  assert.match(source, /if \(this\.inflight === run\)/);
  // 读源走 settingsStore.load（与 AI 汇总同一归一结果），失败折成 source=null。
  assert.match(source, /settingsStore\.load\(context\)/);
  assert.match(source, /source = null;/, '读取失败必须回落 null（决定层 noop）');
  // 只把投影 + 源密钥交给配置服务的 applySeed；结果不含密钥。
  assert.match(source, /provider\.applySeed\(context, decision\.projection, /);
  assert.match(source, /provider\.settleSeed\(context\)/);
  assert.equal(/\$\{[^}]*apiKey[^}]*\}/.test(source), false, '不得把密钥插值进任何字符串');
  assert.equal(/\.message\b/.test(source), false, '不得转写原始异常消息');
  assert.equal(/JSON\.stringify\([^)]*apiKey/.test(source), false, '不得序列化密钥');
});

// ---------------------------------------------------------------- S-6 触发接线（源码级）

test('M-SEED-10 宿主启动序：ensureDirs → seedIfNeeded → prepareForHost → provider env / runtime.start；异常不阻塞宿主', () => {
  assert.match(HOST_CODE, /import \{ EmbeddedProviderSeed \} from '\.\/embeddedProviderSeed';/);
  const ensureAt = HOST_CODE.indexOf('ensureDirs(context);');
  const seedAt = HOST_CODE.indexOf('EmbeddedProviderSeed.get().seedIfNeeded(context)');
  const prepAt = HOST_CODE.indexOf('await EmbeddedProvider.get().prepareForHost(context)');
  const startAt = HOST_CODE.indexOf('const started: NodeStartResult = runtime.start(context, options);');
  assert.ok(ensureAt > 0, 'ensureDirs 必须仍在 run() 里');
  assert.ok(seedAt > ensureAt, '播种必须在 ensureDirs 之后');
  assert.ok(prepAt > seedAt, '播种必须在 prepareForHost 之前（同一次启动即用上种子配置）');
  assert.ok(startAt > prepAt, 'prepareForHost 必须在 runtime.start 之前');
  // 播种失败不阻塞宿主：await 包在 try/catch 中。
  assert.match(
    HOST_CODE,
    /try \{\s*\n\s*await EmbeddedProviderSeed\.get\(\)\.seedIfNeeded\(context\);[\s\S]*?\} catch \{[\s\S]*?\}\s*\n\s*const providerPrep/,
    '播种必须 fail-closed（catch 后继续 prepareForHost）'
  );
});

test('M-SEED-11 设置行刷新：鸿蒙钩子先 seedIfNeeded 再 rowSummary；共享默认仍是空实现；EntryAbility/Home 不播种', () => {
  assert.match(HARMONY_PF_CODE, /import \{ EmbeddedProviderSeed \} from '\.\.\/services\/embeddedProviderSeed';/);
  const summaryAt = HARMONY_PF_CODE.indexOf('embeddedProviderRowSummary');
  assert.ok(summaryAt > 0);
  const summary = HARMONY_PF_CODE.slice(summaryAt, summaryAt + 700);
  const seedAt = summary.indexOf('EmbeddedProviderSeed.get().seedIfNeeded(context)');
  const rowAt = summary.indexOf('EmbeddedProvider.get().rowSummary(context)');
  assert.ok(seedAt > 0, '行刷新必须先 await seedIfNeeded');
  assert.ok(rowAt > seedAt, 'rowSummary 必须在播种之后读取（行立即读作已配置）');
  assert.match(summary, /await EmbeddedProviderSeed\.get\(\)\.seedIfNeeded\(context\)/);

  assert.match(SHARED_PF, /export function embeddedProviderRowSummary\([^)]*\): Promise<string> \{\s*\n\s*return Promise\.resolve\(''\);/);
  assert.equal(SHARED_PF.includes('EmbeddedProviderSeed'), false, '共享默认实现不得引用鸿蒙播种服务');
  assert.equal(SHARED_PF.includes('seedIfNeeded'), false);

  for (const [name, source] of [['EntryAbility', ENTRY_ABILITY], ['Home', HOME]]) {
    assert.equal(source.includes('EmbeddedProviderSeed'), false, `${name} 不得引用播种服务（启动关键路径纪律）`);
    assert.equal(source.includes('seedIfNeeded'), false, `${name} 不得调用播种`);
    assert.equal(source.includes('embeddedProviderSeed'), false, `${name} 不得出现播种服务路径`);
  }
});

test('M-SEED-12 LocalProvider：打开先播种再 loadConfig；仅 seeded 显示披露行；保存/清除隐藏；保留既有文案与清除行为', () => {
  assert.match(LOCAL_PROVIDER_CODE, /import \{ EmbeddedProviderSeed \} from '\.\.\/services\/embeddedProviderSeed';/);
  assert.match(LOCAL_PROVIDER_CODE, /from '\.\.\/model\/embeddedProviderSeed'/);
  const appearBlock = methodBody(LOCAL_PROVIDER_CODE, 'aboutToAppear(): void {');
  assert.match(appearBlock, /this\.openPage\(\);/, 'aboutToAppear 必须启动打开流程');
  const openBlock = methodBody(LOCAL_PROVIDER_CODE, 'private async openPage(): Promise<void> {');
  const seedAt = openBlock.indexOf('EmbeddedProviderSeed.get().seedIfNeeded(context)');
  const loadAt = openBlock.indexOf('await this.loadConfig()');
  assert.ok(seedAt > 0, 'openPage 必须先调用 seedIfNeeded');
  assert.ok(loadAt > seedAt, 'seedIfNeeded 必须在 loadConfig 之前');
  assert.match(openBlock, /try \{\s*\n\s*await EmbeddedProviderSeed\.get\(\)\.seedIfNeeded\(context\);[\s\S]*?\} catch \{/, '打开时播种失败也不能阻塞页面读取');

  const loadBlock = methodBody(LOCAL_PROVIDER_CODE, 'private async loadConfig(): Promise<void> {');
  assert.match(loadBlock, /EmbeddedProvider\.get\(\)\.seedState\(context\)/, '披露状态来自 marker');
  assert.match(loadBlock, /seedDisclosureText\(/, '披露文案由纯模型按 marker 决定');
  assert.equal(/apiKey/.test(loadBlock), false, 'loadConfig 仍不得触碰密钥');

  assert.match(LOCAL_PROVIDER_CODE, /@State seedDisclosure: string = '';/);
  assert.match(
    LOCAL_PROVIDER_CODE,
    /if \(this\.seedDisclosure !== ''\) \{\s*\n\s*Text\(this\.seedDisclosure\)/,
    '披露行只在 marker=seeded（seedDisclosure 非空）时渲染'
  );
  assert.match(LOCAL_PROVIDER_SRC, /seedDisclosureText|AI_SEED_DISCLOSURE_TEXT/);

  const saveBlock = methodBody(LOCAL_PROVIDER_CODE, 'private async save(');
  assert.match(saveBlock, /this\.seedDisclosure = '';/, '手工保存后隐藏披露行（marker 已 settled）');
  const clearBlock = methodBody(LOCAL_PROVIDER_CODE, 'private async clearKey(');
  assert.match(clearBlock, /this\.seedDisclosure = '';/, '清除密钥后隐藏披露行');
  assert.match(clearBlock, /EmbeddedProvider\.get\(\)\.clearKey\(context\)/, '清除仍走配置服务（标记 settled + 删密钥）');
  assert.match(clearBlock, /this\.keyPresent = false;[\s\S]*?this\.configured = false;|this\.configured = false;[\s\S]*?this\.keyPresent = false;/);

  // 既有页面文案与边界句逐字保留。
  assert.ok(LOCAL_PROVIDER_SRC.includes('这里配置本应用嵌入的本机 DSH 使用的模型提供方与 API Key；不会覆盖外部手写的 user-patch.yml。'));
  assert.match(LOCAL_PROVIDER_SRC, /PROVIDER_BOUNDARY_TEXT/);
  assert.match(LOCAL_PROVIDER_SRC, /PROVIDER_REOPEN_TEXT/);
  assert.match(LOCAL_PROVIDER_SRC, /providerStatusLabel\(/);

  // b75 追加（既有断言不变）：手动带入控件与帮助文案由纯模型常量提供，
  // 首次自动播种仍是一次性；更细的按钮/结果/零写入语义见 embeddedProviderImport.test.mjs。
  assert.match(LOCAL_PROVIDER_SRC, /AI_REIMPORT_BUTTON_TEXT/);
  assert.match(LOCAL_PROVIDER_SRC, /AI_REIMPORT_HELP_TEXT/);
  assert.match(LOCAL_PROVIDER_SRC, /PC_MIRROR_BUTTON_TEXT/);
  assert.match(LOCAL_PROVIDER_SRC, /PC_MIRROR_HELP_TEXT/);
  assert.match(LOCAL_PROVIDER_SRC, /from '\.\.\/model\/embeddedProviderImport'/);
});

// ---------------------------------------------------------------- S-7 生成路径 / 凭据卫生登记

test('M-SEED-13 新 harmony 服务登记：GENERATED_PATHS 与 .gitignore 都含 embeddedProviderSeed.ets；main 下不存在同名文件', () => {
  const rel = 'ets/services/embeddedProviderSeed.ets';
  assert.ok(GENERATED_PATHS.includes(rel), `GENERATED_PATHS 应登记 ${rel}`);
  assert.ok(GITIGNORE.includes(`apps/arkui-schedule/entry/src/main/${rel}`), `.gitignore 应忽略 ${rel}`);
  assert.ok(existsSync(join(appRoot, 'entry/src/harmony/ets/services/embeddedProviderSeed.ets')), 'harmony 源文件必须存在');
  assert.equal(
    existsSync(join(appRoot, 'entry/src/main/ets/services/embeddedProviderSeed.ets')),
    false,
    'main 下不得存在同名文件（只能由覆盖层生成）'
  );
});

test('M-SEED-14 credentialHygiene 扫描新增的播种服务与纯模型', () => {
  assert.ok(HYGIENE.includes('embeddedProviderSeed.ets'), '凭据卫生必须扫描新服务');
  assert.ok(HYGIENE.includes('embeddedProviderSeed.ts'), '凭据卫生必须扫描新纯模型');
});
