// b74 / mod-app-intent-grants：每台已配对 PC 的两枚 Dots 授权开关（纯模型 + 面板静态守卫）。
//
// 纯逻辑覆盖：switch↔tools 映射、确定性 grantId、只对已配对 + 当前有效授权、变更计划
// （开/关/不写/撤销）、rekey 时撤销旧实例授权、typed 失败文案。
// 面板静态守卫覆盖：开关只在 configurable + 已配对行出现、默认关、写入走既有 store、
// 失败原因来自纯模型并重读 store 真值、rekey 先撤销旧授权。
//
// 前置：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/instanceGrantUi.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { APP_ROOT, ETS_ROOT, readApp, stripComments } from './helpers/etsSource.mjs';
import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('instanceGrantUi.test.mjs');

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

const UI = await import('../.build/model/instanceGrantUi.js');
const G = await import('../.build/model/instanceGrant.js');

const ID_A = 'inst-0123456789abcdef';
const ID_B = 'inst-fedcba9876543210';
const NOW = 1_000_000;
const PIN = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';

function caps() {
  return { webUI: true, rpc: false, chatExport: false, lease: false, sessionCreate: false };
}

function paired(overrides = {}) {
  return {
    id: ID_A,
    name: '电脑 A',
    url: 'https://192.168.1.2:8443',
    mode: 'lan',
    token: 'tok-0123456789abcdef0123456789abcdef',
    reachable: 'unknown',
    capabilities: caps(),
    pairingInstanceId: 'pc-a',
    tlsFingerprint: PIN,
    ...overrides
  };
}

function grant(tools, overrides = {}) {
  return {
    grantId: 'g-a',
    instanceId: ID_A,
    principal: 'dots',
    tools,
    grantedAt: NOW - 1000,
    ...overrides
  };
}

describe('isPairedInstance：token + 配对证据（pairingInstanceId 或 tlsFingerprint）', () => {
  test('两种证据任一即可；缺 token / 缺证据 / 空白 / null 都是未配对', () => {
    assert.equal(UI.isPairedInstance(paired()), true);
    const idOnly = paired();
    delete idOnly.tlsFingerprint;
    assert.equal(UI.isPairedInstance(idOnly), true);
    const pinOnly = paired();
    delete pinOnly.pairingInstanceId;
    assert.equal(UI.isPairedInstance(pinOnly), true);
    const noEvidence = paired();
    delete noEvidence.pairingInstanceId;
    delete noEvidence.tlsFingerprint;
    assert.equal(UI.isPairedInstance(noEvidence), false);
    assert.equal(UI.isPairedInstance(paired({ token: '' })), false);
    assert.equal(UI.isPairedInstance(paired({ token: '   ' })), false);
    assert.equal(UI.isPairedInstance(paired({ token: undefined })), false);
    assert.equal(UI.isPairedInstance(paired({ pairingInstanceId: '   ', tlsFingerprint: undefined })), false);
    assert.equal(UI.isPairedInstance(paired({ pairingInstanceId: undefined, tlsFingerprint: 'not-a-fingerprint' })), false);
    assert.equal(UI.isPairedInstance(paired({ tlsFingerprint: 'not-a-fingerprint', pairingInstanceId: 'pc-a' })), true);
    assert.equal(UI.isPairedInstance(null), false);
    assert.equal(UI.isPairedInstance(undefined), false);
  });
});

describe('确定性 grantId 与开关状态', () => {
  test('grantId = dots-<instanceId>；非法实例 id 返回空串', () => {
    assert.equal(UI.grantIdForInstance(ID_A), `dots-${ID_A}`);
    for (const bad of ['', 'local', 'inst-0123456789abcde', 'inst-0123456789abcdef0',
      'INST-0123456789abcdef', 'inst-0123456789ABCDEF', 'dots-inst-0123456789abcdef', null, 42]) {
      assert.equal(UI.grantIdForInstance(bad), '');
    }
  });

  test('默认关：空表 / view-only / 跨实例 / 失效授权都不会点亮任何开关', () => {
    assert.deepEqual(UI.grantUiStateOf([], ID_A, NOW), {
      instanceId: ID_A, canCreate: false, canPrompt: false, active: false
    });
    assert.deepEqual(UI.grantUiStateOf([grant(['session.list', 'session.info', 'session.events'])], ID_A, NOW), {
      instanceId: ID_A, canCreate: false, canPrompt: false, active: false
    });
    const stale = [
      grant(['session.create', 'session.prompt'], { grantId: 'expired', expiresAt: NOW }),
      grant(['session.create', 'session.prompt'], { grantId: 'revoked', revokedAt: NOW }),
      grant(['session.create', 'session.prompt'], { grantId: 'future', grantedAt: NOW + 1 }),
      grant(['session.create', 'session.prompt'], { grantId: 'other', instanceId: ID_B })
    ];
    assert.equal(UI.grantUiStateOf(stale, ID_A, NOW).canCreate, false);
    assert.equal(UI.grantUiStateOf(stale, ID_A, NOW).canPrompt, false);
  });

  test('两个开关分别对应 session.create / session.prompt', () => {
    assert.deepEqual(UI.grantUiStateOf([grant(['session.create'])], ID_A, NOW), {
      instanceId: ID_A, canCreate: true, canPrompt: false, active: true
    });
    assert.deepEqual(UI.grantUiStateOf([grant(['session.prompt'])], ID_A, NOW), {
      instanceId: ID_A, canCreate: false, canPrompt: true, active: true
    });
    assert.deepEqual(UI.grantUiStateOf([grant(['session.create', 'session.prompt'])], ID_A, NOW), {
      instanceId: ID_A, canCreate: true, canPrompt: true, active: true
    });
  });
});

describe('toolsForGrantToggles：只生成看两个工具，canonical 顺序', () => {
  test('四种组合', () => {
    assert.deepEqual(UI.toolsForGrantToggles(false, false), []);
    assert.deepEqual(UI.toolsForGrantToggles(true, false), ['session.create']);
    assert.deepEqual(UI.toolsForGrantToggles(false, true), ['session.prompt']);
    assert.deepEqual(UI.toolsForGrantToggles(true, true), ['session.prompt', 'session.create']);
    for (const tools of [
      UI.toolsForGrantToggles(true, false),
      UI.toolsForGrantToggles(false, true),
      UI.toolsForGrantToggles(true, true)
    ]) {
      for (const tool of tools) {
        assert.ok(tool === 'session.create' || tool === 'session.prompt', '不得引入新工具 id');
      }
    }
  });
});

describe('planGrantToggle：开 = upsert 确定性 grant；关 = revoke；已是目标态 = 不写', () => {
  test('都不开且没有授权 → 不写', () => {
    assert.deepEqual(UI.planGrantToggle(null, paired(), false, false, NOW), { writeKind: 'none', grant: null, grantId: '' });
  });

  test('开启一项 → upsert，grantId 确定、principal=dots、grantedAt=now、无吊销/到期字段', () => {
    const plan = UI.planGrantToggle(null, paired(), true, false, NOW);
    assert.equal(plan.writeKind, 'upsert');
    assert.deepEqual(plan.grant, {
      grantId: `dots-${ID_A}`,
      instanceId: ID_A,
      principal: 'dots',
      tools: ['session.create'],
      grantedAt: NOW
    });
    assert.equal('revokedAt' in plan.grant, false);
    assert.equal('expiresAt' in plan.grant, false);
    assert.equal(plan.grantId, `dots-${ID_A}`);
    const both = UI.planGrantToggle(null, paired(), true, true, NOW);
    assert.deepEqual(both.grant.tools, ['session.prompt', 'session.create']);
  });

  test('已有同样有效授权 → 不写（避免每次渲染都写盘）', () => {
    const existing = grant(['session.create'], { grantId: `dots-${ID_A}`, grantedAt: NOW });
    assert.deepEqual(UI.planGrantToggle(existing, paired(), true, false, NOW), {
      writeKind: 'none', grant: null, grantId: ''
    });
  });

  test('已有授权但开关集合变化 → upsert 覆盖成新集合，新的生效时刻', () => {
    const existing = grant(['session.create'], { grantId: `dots-${ID_A}`, grantedAt: NOW - 500 });
    const plan = UI.planGrantToggle(existing, paired(), true, true, NOW);
    assert.equal(plan.writeKind, 'upsert');
    assert.equal(plan.grant.grantedAt, NOW);
    assert.deepEqual(plan.grant.tools, ['session.prompt', 'session.create']);
  });

  test('两项都关 → 按既有 grantId 吊销（不删行、不丢历史）；无效/已失效行不重复写', () => {
    const existing = grant(['session.create', 'session.prompt'], { grantId: 'legacy-grant' });
    assert.deepEqual(UI.planGrantToggle(existing, paired(), false, false, NOW), {
      writeKind: 'revoke', grant: null, grantId: 'legacy-grant'
    });
    const revoked = grant(['session.create'], { revokedAt: NOW - 10 });
    assert.equal(UI.planGrantToggle(revoked, paired(), false, false, NOW).writeKind, 'none');
    const expired = grant(['session.create'], { expiresAt: NOW - 10 });
    assert.equal(UI.planGrantToggle(expired, paired(), false, false, NOW).writeKind, 'none');
  });

  test('已吊销行重新打开 → upsert 新有效授权（同一确定 grantId 覆盖旧行）', () => {
    const revoked = grant(['session.create'], { grantId: `dots-${ID_A}`, revokedAt: NOW - 10 });
    const plan = UI.planGrantToggle(revoked, paired(), true, false, NOW);
    assert.equal(plan.writeKind, 'upsert');
    assert.equal(plan.grant.grantId, `dots-${ID_A}`);
    assert.equal('revokedAt' in plan.grant, false);
  });

  test('未配对 / 非法实例 id / 非法时间 → 一律不写（fail-closed）', () => {
    const unpaired = paired();
    delete unpaired.pairingInstanceId;
    delete unpaired.tlsFingerprint;
    assert.equal(UI.planGrantToggle(null, unpaired, true, true, NOW).writeKind, 'none');
    assert.equal(UI.planGrantToggle(null, paired({ id: 'local' }), true, true, NOW).writeKind, 'none');
    assert.equal(UI.planGrantToggle(null, null, true, true, NOW).writeKind, 'none');
    for (const bad of [0, -1, NaN, Infinity, 'x']) {
      assert.equal(UI.planGrantToggle(null, paired(), true, true, bad).writeKind, 'none');
    }
  });

  test('existing 是别的实例 / 非法对象 → 按没有既有授权处理', () => {
    const other = grant(['session.create'], { instanceId: ID_B });
    const plan = UI.planGrantToggle(other, paired(), true, false, NOW);
    assert.equal(plan.writeKind, 'upsert');
    assert.equal(plan.grant.instanceId, ID_A);
    assert.equal(UI.planGrantToggle(null, paired(), 'yes', 0, NOW).writeKind, 'none');
    const coerced = UI.planGrantToggle(null, paired(), 'yes', true, NOW);
    assert.equal(coerced.writeKind, 'upsert');
    assert.deepEqual(coerced.grant.tools, ['session.prompt'],
      '非布尔开关按未开处理（"yes" 不得打开 session.create）');
  });
});

describe('rekey / typed 失败文案', () => {
  test('shouldRevokeOnRekey：只有旧 id 合法且换了 id 才撤销', () => {
    assert.equal(UI.shouldRevokeOnRekey(ID_A, ID_B), true);
    assert.equal(UI.shouldRevokeOnRekey(ID_A, ID_A), false);
    assert.equal(UI.shouldRevokeOnRekey('local', ID_B), false);
    assert.equal(UI.shouldRevokeOnRekey('', ID_B), false);
    assert.equal(UI.shouldRevokeOnRekey(null, ID_B), false);
    assert.equal(UI.shouldRevokeOnRekey(ID_A, null), false);
  });

  test('grantProblemReason 来自既有 problemText，ok 为空串', () => {
    assert.equal(UI.grantProblemReason('ok'), '');
    assert.equal(UI.grantProblemReason('E_GRANT_STORAGE_UNAVAILABLE'), G.problemText('E_GRANT_STORAGE_UNAVAILABLE'));
    assert.equal(UI.grantProblemReason('E_GRANT_ENVELOPE_JSON'), G.problemText('E_GRANT_ENVELOPE_JSON'));
  });
});

const PANE_REL = 'entry/src/main/ets/pages/panes/InstancesPane.ets';
const MODEL_REL = 'entry/src/main/ets/model/instanceGrantUi.ts';

function readSource(rel) {
  return readFileSync(join(APP_ROOT, rel), 'utf8');
}

function braceRegions(source, marker) {
  const out = [];
  let at = source.indexOf(marker);
  while (at >= 0) {
    const open = source.indexOf('{', at);
    let depth = 0;
    let end = open;
    for (let i = open; i < source.length; i++) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    out.push(source.slice(open + 1, end - 1));
    at = source.indexOf(marker, end);
  }
  return out;
}

function configRegions(source) {
  const out = braceRegions(source, 'if (this.configurable) {');
  const formAt = source.indexOf('\n  FormPanel() {');
  if (formAt >= 0) {
    const open = source.indexOf('{', formAt);
    let depth = 0;
    let end = open;
    for (let i = open; i < source.length; i++) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    out.push(source.slice(open + 1, end - 1));
  }
  return out;
}

function readonlyRegions(source) {
  let result = source;
  for (const marker of ['if (this.configurable) {', '\n  FormPanel() {']) {
    let at = result.indexOf(marker);
    while (at >= 0) {
      const open = result.indexOf('{', at);
      let depth = 0;
      let end = open;
      for (let i = open; i < result.length; i++) {
        if (result[i] === '{') depth += 1;
        else if (result[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      result = result.slice(0, open) + ' '.repeat(end - open) + result.slice(end);
      at = result.indexOf(marker, end);
    }
  }
  return result;
}

describe('InstancesPane 静态守卫：开关只在 configurable + 已配对行', () => {
  test('纯模型零 SDK / 零 IO / 零日志 / 不反向依赖 bridge 模型', () => {
    const raw = readSource(MODEL_REL);
    assert.equal(/@kit\.|@ohos\.|hilog\.|console\.|fileIo|preferences|fs\./.test(raw), false,
      'instanceGrantUi.ts 必须是纯模型');
    assert.equal(/from '\.\/chatIntent'/.test(raw), false, '授权 UI 模型不得反向依赖 chatIntent');
  });

  test('开关标签逐字；只出现在 configurable 区域，只读区域无 Toggle / 授权标签', () => {
    const pane = stripComments(readSource(PANE_REL));
    const config = configRegions(pane).join('\n');
    const readonly = readonlyRegions(pane);
    assert.ok(config.includes('GRANT_CREATE_LABEL'), '配置模式渲染「允许 Dots 在电脑上新建会话」标签');
    assert.ok(config.includes('GRANT_PROMPT_LABEL'), '配置模式渲染「允许 Dots 继续已创建的 Dots 会话」标签');
    assert.match(config, /Toggle\(\{ type: ToggleType\.Switch, isOn: this\.grantStateOf\(view\.id\)\.canCreate \}\)/,
      '新建开关绑定 session.create 状态');
    assert.match(config, /Toggle\(\{ type: ToggleType\.Switch, isOn: this\.grantStateOf\(view\.id\)\.canPrompt \}\)/,
      '继续开关绑定 session.prompt 状态');
    assert.match(config, /toggleGrant\(view, 'create', isOn\)/);
    assert.match(config, /toggleGrant\(view, 'prompt', isOn\)/);
    assert.equal(readonly.includes('Text(GRANT_CREATE_LABEL)'), false, '只读模式不得渲染新建授权开关');
    assert.equal(readonly.includes('Text(GRANT_PROMPT_LABEL)'), false, '只读模式不得渲染继续授权开关');
    assert.equal(readonly.includes('Toggle({ type: ToggleType.Switch'), false,
      '只读模式不得渲染任何授权 Toggle');
    assert.equal(config.includes('Text(GRANT_CREATE_LABEL)'), true);
    assert.equal(config.includes('Text(GRANT_PROMPT_LABEL)'), true);
  });

  test('开关只在已配对行：pairedFor 用 isPairedInstance(full)，InstanceRow 以 pairedFor 门控', () => {
    const pane = stripComments(readSource(PANE_REL));
    assert.match(pane, /private pairedFor\(view: RedactedInstance\): boolean \{[\s\S]*?isPairedInstance\(full\)/,
      'pairedFor 必须调用纯模型 isPairedInstance');
    const rowAt = pane.indexOf('\n  InstanceRow(');
    assert.ok(rowAt > 0, '必须能定位 InstanceRow');
    const rows = pane.slice(rowAt, pane.indexOf('\n  PairingPanel()', rowAt));
    assert.match(rows, /if \(this\.pairedFor\(view\)\) \{/,
      'InstanceRow 内授权开关必须以 pairedFor(view) 为门控');
    const gateAt = rows.indexOf('if (this.configurable) {');
    const pairedAt = rows.indexOf('if (this.pairedFor(view)) {');
    assert.ok(gateAt >= 0 && pairedAt > gateAt, '配置门控在配对门控之前');
  });

  test('状态来自 store 每次重读；默认数组为空（默认关）', () => {
    const pane = stripComments(readSource(PANE_REL));
    assert.match(pane, /@State grantStates: InstanceGrantUiState\[\] = \[\];/, 'grantStates 初始为空 = 默认全关');
    assert.match(pane, /this\.grantStates = this\.buildGrantStates\(\);/,
      'reload 必须重读 store 真值到 grantStates');
    assert.match(pane, /const grants = instanceGrantStore\.list\(\);/,
      'buildGrantStates 必须从既有 grant store 读');
    assert.match(pane, /grantUiStateOf\(grants, row\.id, nowMs\)/,
      '状态由纯模型计算（不是页面自己推导）');
    assert.match(pane, /@State grantErrorText: string = '';/);
  });

  test('toggle 写入走既有 upsert/revoke，失败原因来自纯模型并重读 store', () => {
    const pane = stripComments(readSource(PANE_REL));
    const at = pane.indexOf('private toggleGrant(');
    assert.ok(at > 0, '必须存在 toggleGrant');
    const end = pane.indexOf('\n  private ', at + 'private toggleGrant('.length);
    const body = pane.slice(at, end > 0 ? end : pane.length);
    assert.match(body, /planGrantToggle\(existing, full, canCreate, canPrompt, nowMs\)/,
      '开关变更必须交给纯模型 planGrantToggle');
    assert.match(body, /instanceGrantStore\.upsert\(plan\.grant\)/, '开 = 既有 store upsert');
    assert.match(body, /instanceGrantStore\.revoke\(plan\.grantId, nowMs\)/, '关 = 既有 store revoke');
    assert.match(body, /instanceGrantStore\.lastProblem\(\)/, '必须读 store typed 问题');
    assert.match(body, /grantProblemReason\(problem\)/, '原因必须来自纯模型');
    assert.match(body, /this\.reload\(\)/, '写后必须重读 store 真值');
  });

  test('rekey 先撤销旧实例授权，再走原有 rekey；删除路径不变', () => {
    const pane = stripComments(readSource(PANE_REL));
    const at = pane.indexOf('private submitForm()');
    assert.ok(at > 0);
    const end = pane.indexOf('\n  /**', at + 'private submitForm()'.length);
    const body = pane.slice(at, end > 0 ? end : pane.length);
    const revokeAt = body.indexOf('instanceGrantStore.revokeAllForInstance(this.formId, Date.now())');
    const rekeyAt = body.indexOf('instanceStore.rekey(this.formId, result.instance)');
    assert.ok(revokeAt >= 0, 'rekey 路径必须撤销旧实例授权');
    assert.ok(rekeyAt > revokeAt, '撤销必须发生在 rekey 之前');
    assert.match(body, /shouldRevokeOnRekey\(this\.formId, id\)/, '用纯模型判定是否换 id');
    const deleteAt = pane.indexOf('private async confirmDelete()');
    const deleteBody = pane.slice(deleteAt, pane.indexOf('\n  private ', deleteAt + 10));
    assert.match(deleteBody, /instanceGrantStore\.revokeAllForInstance\(id, Date\.now\(\)\)/,
      '删除仍走既有 revokeAllForInstance');
  });
});
