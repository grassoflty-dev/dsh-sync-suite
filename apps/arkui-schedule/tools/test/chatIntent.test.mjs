// b74 / mod-app-chat-intent-model：`chat.intent` 宿主能力（app 侧）的纯模型 + 静态守卫。
//
// 分三层：
//  1. `model/chatIntent.ts` 纯逻辑：参数校验、target / grant / 会话证据判定、幂等指纹与日志、
//     状态事实组合——零 IO、零 SDK、永不抛；
//  2. `.ets` 接线静态守卫：能力只在 harmony 嵌入宿主路径注册、调用既有声明/消息写者、
//     不自己写仓库、日志路径在 `<filesDir>` 根（仓库之外）、不新增上传路径；
//  3. 宿主桥能力表 14→15（8 implemented + 7 pending）。
//
// 前置：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/chatIntent.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { APP_ROOT, ETS_ROOT, listFiles, readApp, readEts, relToEts, stripComments } from './helpers/etsSource.mjs';
import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('chatIntent.test.mjs');

// tsc 产出的 `.build` 是无扩展名相对 import 的 ESM；与 chatList.test.mjs 同一解析钩子。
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

const M = await import('../.build/model/chatIntent.js');
const grantsModel = await import('../.build/model/instanceGrant.js');

const ID_A = 'inst-0123456789abcdef';
const ID_B = 'inst-fedcba9876543210';
const ID_C = 'inst-aaaaaaaaaaaaaaaa';
const TAB_A = 'tab-0123456789abcdef';
const TAB_B = 'tab-fedcba9876543210';
const PROMPT_A = 'tp-0123456789abcdef';
const INTENT_A = 'ci-0123456789abcdef';
const INTENT_B = 'ci-fedcba9876543210';
const NOW = 1_000_000;
const FP_A = 'a'.repeat(64);
const PIN = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';

function caps() {
  return { webUI: true, rpc: false, chatExport: false, lease: false, sessionCreate: false };
}

function pairedInstance(overrides = {}) {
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

function unpairedInstance(overrides = {}) {
  const row = pairedInstance(overrides);
  delete row.pairingInstanceId;
  delete row.tlsFingerprint;
  return row;
}

function grantRow(tools, overrides = {}) {
  return {
    grantId: 'g-a',
    instanceId: ID_A,
    principal: 'dots',
    tools,
    grantedAt: NOW - 1000,
    ...overrides
  };
}

function evidence(overrides = {}) {
  return {
    declaration: 'other',
    pendingDeclaration: 'none',
    published: 'none',
    ...overrides
  };
}

function createArgs(overrides = {}) {
  return { action: 'create', targetInstanceId: ID_A, title: '新会话', intentId: INTENT_A, ...overrides };
}

function promptArgs(overrides = {}) {
  return { action: 'prompt', targetInstanceId: ID_A, sessionId: TAB_A, text: '你好', intentId: INTENT_A, ...overrides };
}

function createRecord(overrides = {}) {
  return {
    intentId: INTENT_A,
    action: 'create',
    fingerprint: FP_A,
    targetInstanceId: ID_A,
    targetName: '电脑 A',
    declarationId: TAB_A,
    recordedAt: NOW,
    ...overrides
  };
}

function promptRecord(overrides = {}) {
  return {
    intentId: INTENT_A,
    action: 'prompt',
    fingerprint: FP_A,
    targetInstanceId: ID_A,
    targetName: '电脑 A',
    sessionId: TAB_A,
    promptId: PROMPT_A,
    recordedAt: NOW,
    ...overrides
  };
}

function decisionInput(args, overrides = {}) {
  return {
    args,
    instances: [pairedInstance()],
    grants: [grantRow(['session.create', 'session.prompt'])],
    nowMs: NOW,
    journalRecords: [],
    sessionEvidence: evidence({ declaration: 'dots' }),
    ...overrides
  };
}

describe('参数校验（fail-closed，固定错误码）', () => {
  test('targets / create / prompt / status 的合法形状', () => {
    assert.equal(M.validateIntentArgs({ action: 'targets' }).ok, true);
    const create = M.validateIntentArgs(createArgs());
    assert.equal(create.ok, true);
    assert.equal(create.args.kind, 'dots');
    assert.equal(create.args.title, '新会话');
    const prompt = M.validateIntentArgs(promptArgs({ text: '第一行\n第二行' }));
    assert.equal(prompt.ok, true);
    const status = M.validateIntentArgs({ action: 'status' });
    assert.equal(status.ok, true);
    assert.equal(status.args.intentId, undefined);
    const status2 = M.validateIntentArgs({ action: 'status', intentId: INTENT_A });
    assert.equal(status2.ok, true);
    assert.equal(status2.args.intentId, INTENT_A);
  });

  test('kind 只认缺省 / dots；别的值一律 E_INTENT_BAD_ARGS', () => {
    assert.equal(M.validateIntentArgs(createArgs({ kind: 'dots' })).ok, true);
    for (const bad of ['chat', 'standard', 'DOTS', '', 1, null, true]) {
      const result = M.validateIntentArgs(createArgs({ kind: bad }));
      assert.equal(result.ok, false, `kind=${String(bad)} 必须拒绝`);
      assert.equal(result.code, 'E_INTENT_BAD_ARGS');
    }
  });

  test('未知 action / 坏 JSON / 非对象 / 多余字段 → E_INTENT_BAD_ARGS', () => {
    for (const raw of [null, undefined, 42, 'targets', [], [1], true]) {
      const result = M.parseIntentArgText(raw);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'E_INTENT_BAD_ARGS');
    }
    for (const text of ['{', '[]', 'null', '42', '"targets"', '{bad']) {
      const result = M.parseIntentArgText(text);
      assert.equal(result.ok, false, `JSON=${text} 必须拒绝`);
      assert.equal(result.code, 'E_INTENT_BAD_ARGS');
    }
    assert.equal(M.parseIntentArgText(JSON.stringify({ action: 'targets' })).ok, true);
    assert.equal(M.validateIntentArgs({ action: 'delete' }).code, 'E_INTENT_BAD_ARGS');
    assert.equal(M.validateIntentArgs({ action: 'targets', extra: 1 }).code, 'E_INTENT_BAD_ARGS');
    assert.equal(M.validateIntentArgs(createArgs({ preset: 'chat' })).code, 'E_INTENT_BAD_ARGS');
    assert.equal(M.validateIntentArgs(createArgs({ cwd: '/tmp' })).code, 'E_INTENT_BAD_ARGS');
    assert.equal(M.validateIntentArgs(promptArgs({ extra: 1 })).code, 'E_INTENT_BAD_ARGS');
    assert.equal(M.validateIntentArgs({ action: 'status', extra: 1 }).code, 'E_INTENT_BAD_ARGS');
  });

  test('intentId 必须 ^ci-[0-9a-f]{16}$；大小写 / 长度 / 前后缀 / 路径别名全拒', () => {
    const badIds = [
      '', 'ci-0123456789abcde', 'ci-0123456789abcdef0', 'CI-0123456789abcdef', 'ci-0123456789ABCDEF',
      'ci_0123456789abcdef', 'ci-0123456789abcdeg', 'tp-0123456789abcdef', 'ci-0123456789abcdef/x',
      '../ci-0123456789abcdef', 'ci-0123456789abcdef ', 12, null
    ];
    for (const bad of badIds) {
      assert.equal(M.validateIntentArgs(createArgs({ intentId: bad })).code, 'E_INTENT_BAD_ARGS',
        `create intentId=${String(bad)} 必须拒绝`);
      assert.equal(M.validateIntentArgs(promptArgs({ intentId: bad })).code, 'E_INTENT_BAD_ARGS',
        `prompt intentId=${String(bad)} 必须拒绝`);
      assert.equal(M.validateIntentArgs({ action: 'status', intentId: bad }).code, 'E_INTENT_BAD_ARGS',
        `status intentId=${String(bad)} 必须拒绝`);
    }
    assert.equal(M.isIntentId(INTENT_A), true);
    assert.equal(M.isIntentId('ci-0123456789ABCDEF'), false);
    assert.equal(M.isIntentId(null), false);
  });

  test('create 标题：沿用既有 titleProblem（1..80）；空 / 超长 / 非字符串拒绝', () => {
    assert.equal(M.validateIntentArgs(createArgs({ title: '一'.repeat(80) })).ok, true);
    for (const bad of ['', '   ', '一'.repeat(81), 42, null, undefined]) {
      const result = M.validateIntentArgs(createArgs({ title: bad }));
      assert.equal(result.ok, false, `title=${String(bad)} 必须拒绝`);
      assert.equal(result.code, 'E_INTENT_BAD_ARGS');
    }
  });

  test('prompt 正文：沿用既有 textProblem（1..4000、无 NUL）；sessionId 只认 tab-16hex', () => {
    assert.equal(M.validateIntentArgs(promptArgs({ text: 'a'.repeat(4000) })).ok, true);
    for (const bad of ['', '   ', '\u0000', 'a\u0000b', 'a'.repeat(4001), 42, null]) {
      const result = M.validateIntentArgs(promptArgs({ text: bad }));
      assert.equal(result.ok, false, `text=${String(bad)} 必须拒绝`);
      assert.equal(result.code, 'E_INTENT_BAD_ARGS');
    }
    const badSessions = [
      '', 'tab-0123456789abcde', 'tab-0123456789abcdef0', 'TAB-0123456789abcdef',
      'tab-0123456789ABCDEF', 'session-0123456789abcdef', 'tp-0123456789abcdef',
      'tab-0123456789abcdef/x', '../tab-0123456789abcdef', 'tab-0123456789abcdef '
    ];
    for (const bad of badSessions) {
      const result = M.validateIntentArgs(promptArgs({ sessionId: bad }));
      assert.equal(result.ok, false, `sessionId=${String(bad)} 必须拒绝`);
      assert.equal(result.code, 'E_INTENT_BAD_ARGS');
    }
  });

  test('targetInstanceId 只认 inst-16hex（格式错 = 参数错，不是 target unknown）', () => {
    for (const bad of ['', 'inst-0123456789abcde', 'inst-0123456789abcdef0', 'INST-0123456789abcdef',
      'inst-0123456789ABCDEF', 'local', '../inst-0123456789abcdef', 42, null]) {
      assert.equal(M.validateIntentArgs(createArgs({ targetInstanceId: bad })).code, 'E_INTENT_BAD_ARGS');
      assert.equal(M.validateIntentArgs(promptArgs({ targetInstanceId: bad })).code, 'E_INTENT_BAD_ARGS');
    }
  });

  test('任意畸形输入都不抛（handler 永不抛的上游）', () => {
    const weird = [
      null, undefined, 0, -1, NaN, Infinity, true, false, '', 'x', [], {}, [{}],
      { action: {} }, { action: 'create' }, { action: 'prompt' }, { action: 'status', intentId: {} },
      { action: 'create', targetInstanceId: ID_A, title: 'x', intentId: INTENT_A, kind: undefined }
    ];
    for (const raw of weird) {
      assert.doesNotThrow(() => M.validateIntentArgs(raw));
      assert.doesNotThrow(() => M.parseIntentArgText(raw));
    }
    assert.doesNotThrow(() => M.parseIntentArgText('{"action":"create"}'));
  });

  test('错误码与固定中文句子：11 个码，句子不含路径 / 凭据 / URL', () => {
    const codes = [
      'E_INTENT_BAD_ARGS', 'E_INTENT_TARGET_UNKNOWN', 'E_INTENT_TARGET_NOT_PAIRED',
      'E_INTENT_NOT_GRANTED', 'E_INTENT_SESSION_UNKNOWN', 'E_INTENT_SESSION_NOT_DOTS',
      'E_INTENT_ID_REUSED', 'E_INTENT_JOURNAL_UNAVAILABLE', 'E_INTENT_BUSY',
      'E_INTENT_WRITE_FAILED', 'E_INTENT_BRIDGE_UNAVAILABLE'
    ];
    assert.deepEqual([...M.INTENT_ERROR_CODES].sort(), [...codes].sort());
    for (const code of codes) {
      const text = M.intentErrorText(code);
      assert.equal(typeof text, 'string');
      assert.ok(text.length > 0, `${code} 必须有固定句子`);
      for (const forbidden of ['/', '\\', 'http', 'token', 'tls', 'pin', 'path', 'C:', 'inst-', 'tab-']) {
        assert.equal(text.includes(forbidden), false,
          `${code} 的句子不得含 ${forbidden}：${text}`);
      }
      const result = M.intentErrorResult(code);
      assert.deepEqual(result, { ok: false, error: { code, message: text } });
    }
    assert.equal(M.intentErrorText('not-a-code'), '');
  });
});

describe('targets：只列已配对行，能力按活跃授权实时计算，无秘密', () => {
  test('只列配对行；两个开关分别来自 session.create / session.prompt', () => {
    const instances = [
      pairedInstance(),
      unpairedInstance({ id: ID_B, name: '电脑 B' }),
      pairedInstance({ id: ID_C, name: '电脑 C' })
    ];
    const grants = [
      grantRow(['session.create'], { grantId: 'g-create', instanceId: ID_A }),
      grantRow(['session.prompt'], { grantId: 'g-prompt', instanceId: ID_C }),
      grantRow(['session.list', 'session.info', 'session.events', 'instance.list'], { grantId: 'g-view', instanceId: ID_B })
    ];
    const targets = M.intentTargetsOf(instances, grants, NOW);
    assert.deepEqual(targets, [
      { instanceId: ID_A, name: '电脑 A', canCreate: true, canPrompt: false },
      { instanceId: ID_C, name: '电脑 C', canCreate: false, canPrompt: true }
    ]);
  });

  test('view-only / 过期 / 吊销 / 未生效 / 跨实例都不升成 command 权', () => {
    const grants = [
      grantRow(['session.list', 'session.info', 'session.events'], { grantId: 'g-view' }),
      grantRow(['session.create'], { grantId: 'g-expired', expiresAt: NOW }),
      grantRow(['session.prompt'], { grantId: 'g-revoked', revokedAt: NOW }),
      grantRow(['session.create', 'session.prompt'], { grantId: 'g-future', grantedAt: NOW + 1 }),
      grantRow(['session.create', 'session.prompt'], { grantId: 'g-other', instanceId: ID_B })
    ];
    const targets = M.intentTargetsOf([pairedInstance()], grants, NOW);
    assert.deepEqual(targets, [{ instanceId: ID_A, name: '电脑 A', canCreate: false, canPrompt: false }]);
  });

  test('targets 行只含 instanceId/name/canCreate/canPrompt，不含令牌 / URL / 指纹 / 路径', () => {
    const targets = M.intentTargetsOf(
      [pairedInstance()],
      [grantRow(['session.create', 'session.prompt'])],
      NOW
    );
    assert.equal(targets.length, 1);
    assert.deepEqual(Object.keys(targets[0]).sort(), ['canCreate', 'canPrompt', 'instanceId', 'name']);
    const text = JSON.stringify(targets);
    for (const forbidden of ['tok-', 'https://', '192.168.1.2', 'AA:BB', 'tlsFingerprint', 'pairingInstanceId',
      'token', 'url', 'path', 'git-repo']) {
      assert.equal(text.includes(forbidden), false, `targets 不得泄漏 ${forbidden}`);
    }
  });

  test('空 / 坏输入不抛；重复调用无缓存（传入哪张表就按哪张算）', () => {
    assert.deepEqual(M.intentTargetsOf([], [], NOW), []);
    assert.deepEqual(M.intentTargetsOf(null, null, NOW), []);
    assert.deepEqual(M.intentTargetsOf([pairedInstance()], [grantRow(['session.create'])], NaN), [
      { instanceId: ID_A, name: '电脑 A', canCreate: false, canPrompt: false }
    ]);
    const before = M.intentTargetsOf([pairedInstance()], [grantRow(['session.create'])], NOW);
    const after = M.intentTargetsOf([pairedInstance()], [grantRow(['session.prompt'])], NOW);
    assert.equal(before[0].canCreate, true);
    assert.equal(after[0].canCreate, false);
  });
});

describe('decideIntentWrite：target / grant / session / 幂等（拒绝即零写入）', () => {
  test('create 快乐路径：target 名称来自实例、指纹稳定', () => {
    const decision = M.decideIntentWrite(decisionInput(createArgs()));
    assert.equal(decision.ok, true);
    assert.equal(decision.action, 'create');
    assert.equal(decision.targetInstanceId, ID_A);
    assert.equal(decision.targetName, '电脑 A');
    assert.equal(decision.title, '新会话');
    assert.equal(decision.replay, null);
    assert.match(decision.fingerprint, /^[0-9a-f]{64}$/);
  });

  test('prompt 快乐路径：会话证据为 dots 时才通过', () => {
    const decision = M.decideIntentWrite(decisionInput(promptArgs(), {
      sessionEvidence: evidence({ declaration: 'dots' })
    }));
    assert.equal(decision.ok, true);
    assert.equal(decision.action, 'prompt');
    assert.equal(decision.sessionId, TAB_A);
    assert.equal(decision.text, '你好');
    assert.equal(decision.replay, null);
  });

  test('target unknown / not paired：拒绝且不带任何写入信息', () => {
    const unknown = M.decideIntentWrite(decisionInput(createArgs({ targetInstanceId: ID_B })));
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'E_INTENT_TARGET_UNKNOWN');
    assert.equal(unknown.message, M.intentErrorText('E_INTENT_TARGET_UNKNOWN'));

    const unpaired = M.decideIntentWrite(decisionInput(createArgs(), {
      instances: [unpairedInstance()]
    }));
    assert.equal(unpaired.ok, false);
    assert.equal(unpaired.code, 'E_INTENT_TARGET_NOT_PAIRED');

    const promptUnpaired = M.decideIntentWrite(decisionInput(promptArgs(), {
      instances: [unpairedInstance()]
    }));
    assert.equal(promptUnpaired.code, 'E_INTENT_TARGET_NOT_PAIRED');
  });

  test('没有授权 / 只有 view 授权 / 只授权了别的实例 / 失效授权 → E_INTENT_NOT_GRANTED', () => {
    const cases = [
      [],
      [grantRow(['session.list', 'session.info', 'session.events', 'instance.list', 'instance.inspect'])],
      [grantRow(['session.create', 'session.prompt'], { instanceId: ID_B })],
      [grantRow(['session.create'], { expiresAt: NOW })],
      [grantRow(['session.create'], { revokedAt: NOW })],
      [grantRow(['session.create'], { grantedAt: NOW + 1 })]
    ];
    for (const grants of cases) {
      const decision = M.decideIntentWrite(decisionInput(createArgs(), { grants }));
      assert.equal(decision.ok, false);
      assert.equal(decision.code, 'E_INTENT_NOT_GRANTED', `grants=${JSON.stringify(grants)}`);
    }
  });

  test('create 必须 session.create；prompt 必须 session.prompt，互不隐含', () => {
    const createOnly = M.decideIntentWrite(decisionInput(createArgs(), {
      grants: [grantRow(['session.create'])]
    }));
    assert.equal(createOnly.ok, true);
    const promptWithCreateOnly = M.decideIntentWrite(decisionInput(promptArgs(), {
      grants: [grantRow(['session.create'])]
    }));
    assert.equal(promptWithCreateOnly.code, 'E_INTENT_NOT_GRANTED');

    const promptOnly = M.decideIntentWrite(decisionInput(promptArgs(), {
      grants: [grantRow(['session.prompt'])]
    }));
    assert.equal(promptOnly.ok, true);
    const createWithPromptOnly = M.decideIntentWrite(decisionInput(createArgs(), {
      grants: [grantRow(['session.prompt'])]
    }));
    assert.equal(createWithPromptOnly.code, 'E_INTENT_NOT_GRANTED');
  });

  test('prompt 会话证据：dots 任一来源通过；chat / other 存在 → NOT_DOTS；无证据 → UNKNOWN', () => {
    const grants = [grantRow(['session.prompt'])];
    const base = { grants };
    const okCases = [
      evidence({ declaration: 'dots' }),
      evidence({ declaration: 'dots', pendingDeclaration: 'chat', published: 'chat' }),
      evidence({ pendingDeclaration: 'dots' }),
      evidence({ pendingDeclaration: 'dots', published: 'none' }),
      evidence({ published: 'dots' }),
      evidence({ declaration: 'other', pendingDeclaration: 'none', published: 'dots' })
    ];
    for (const sessionEvidence of okCases) {
      const decision = M.decideIntentWrite(decisionInput(promptArgs(), { ...base, sessionEvidence }));
      assert.equal(decision.ok, true, `evidence=${JSON.stringify(sessionEvidence)} 应通过`);
    }
    const notDotsCases = [
      evidence({ declaration: 'chat' }),
      evidence({ pendingDeclaration: 'chat' }),
      evidence({ published: 'chat' }),
      evidence({ published: 'other' })
    ];
    for (const sessionEvidence of notDotsCases) {
      const decision = M.decideIntentWrite(decisionInput(promptArgs(), { ...base, sessionEvidence }));
      assert.equal(decision.ok, false, `evidence=${JSON.stringify(sessionEvidence)} 应拒绝`);
      assert.equal(decision.code, 'E_INTENT_SESSION_NOT_DOTS');
    }
    for (const sessionEvidence of [
      evidence(),
      evidence({ declaration: 'other', pendingDeclaration: 'none', published: 'none' }),
      null,
      undefined
    ]) {
      const decision = M.decideIntentWrite(decisionInput(promptArgs(), { ...base, sessionEvidence }));
      assert.equal(decision.ok, false);
      assert.equal(decision.code, 'E_INTENT_SESSION_UNKNOWN');
    }
  });

  test('create 不看会话证据；prompt 目标/授权仍先于会话证据判定', () => {
    const create = M.decideIntentWrite(decisionInput(createArgs(), {
      sessionEvidence: null,
      grants: [grantRow(['session.create'])]
    }));
    assert.equal(create.ok, true);
    const noGrant = M.decideIntentWrite(decisionInput(promptArgs(), {
      grants: [],
      sessionEvidence: evidence()
    }));
    assert.equal(noGrant.code, 'E_INTENT_NOT_GRANTED');
  });

  test('参数错误 / targets / status 交给 decideIntentWrite 都是 E_INTENT_BAD_ARGS', () => {
    for (const args of [
      { action: 'targets' },
      { action: 'status' },
      { action: 'status', intentId: INTENT_A },
      createArgs({ title: '' }),
      promptArgs({ text: '\u0000' }),
      promptArgs({ sessionId: 'session-x' }),
      { action: 'delete' }
    ]) {
      const decision = M.decideIntentWrite(decisionInput(args));
      assert.equal(decision.ok, false);
      assert.equal(decision.code, 'E_INTENT_BAD_ARGS');
    }
  });

  test('同 intentId + 同 payload → replay（不要求第二次写入）；同 intentId + 不同 payload → E_INTENT_ID_REUSED', () => {
    const first = M.decideIntentWrite(decisionInput(createArgs()));
    assert.equal(first.replay, null);
    const record = createRecord({ fingerprint: first.fingerprint });
    const same = M.decideIntentWrite(decisionInput(createArgs(), { journalRecords: [record] }));
    assert.equal(same.ok, true);
    assert.notEqual(same.replay, null);
    assert.equal(same.replay.declarationId, TAB_A);

    const differentTitle = M.decideIntentWrite(decisionInput(createArgs({ title: '另一个标题' }), {
      journalRecords: [record]
    }));
    assert.equal(differentTitle.ok, false);
    assert.equal(differentTitle.code, 'E_INTENT_ID_REUSED');

    const differentAction = M.decideIntentWrite(decisionInput(promptArgs(), {
      journalRecords: [record],
      sessionEvidence: evidence({ declaration: 'dots' })
    }));
    assert.equal(differentAction.code, 'E_INTENT_ID_REUSED');
  });

  test('同意图编号当前不满足授权：仍按当前策略拒绝（不返回旧的 accepted）', () => {
    const first = M.decideIntentWrite(decisionInput(createArgs()));
    const record = createRecord({ fingerprint: first.fingerprint });
    const revoked = M.decideIntentWrite(decisionInput(createArgs(), {
      grants: [],
      journalRecords: [record]
    }));
    assert.equal(revoked.ok, false);
    assert.equal(revoked.code, 'E_INTENT_NOT_GRANTED');
  });

  test('任意坏输入不抛；失败结果只有 ok/code/message', () => {
    for (const raw of [null, undefined, 42, 'x', [], {}, createArgs({ intentId: 'bad' })]) {
      assert.doesNotThrow(() => M.decideIntentWrite(decisionInput(raw)));
    }
    const failed = M.decideIntentWrite(decisionInput(createArgs(), { grants: [] }));
    assert.deepEqual(Object.keys(failed).sort(), ['code', 'message', 'ok']);
  });
});

describe('指纹、日志、幂等结果与状态事实', () => {
  test('指纹：64 位小写 hex；动作/目标/会话/标题/正文任一变化都变', () => {
    const base = M.intentPayloadFingerprint(createArgs());
    assert.match(base, /^[0-9a-f]{64}$/);
    assert.equal(base, M.intentPayloadFingerprint(createArgs()));
    // 幂等键不属于 payload，改 intentId 不会改变指纹（同一个请求换键仍可重放判定）。
    assert.equal(base, M.intentPayloadFingerprint(createArgs({ intentId: INTENT_B })));
    const variants = [
      createArgs({ targetInstanceId: ID_B }),
      createArgs({ title: '别的标题' }),
      promptArgs(),
      promptArgs({ sessionId: TAB_B }),
      promptArgs({ text: '别的话' })
    ];
    for (let i = 0; i < variants.length; i++) {
      const fp = M.intentPayloadFingerprint(variants[i]);
      assert.notEqual(fp, base, `variant ${i} 的指纹必须不同`);
    }
  });

  test('日志行往返：intentJournalText → parseIntentJournal；空文本是空日志', () => {
    const records = [createRecord(), promptRecord({ intentId: INTENT_B })];
    const text = M.intentJournalText(records);
    assert.ok(text.endsWith('\n'));
    const parsed = M.parseIntentJournal(text);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.records, records);
    assert.deepEqual(M.parseIntentJournal(''), { ok: true, records: [] });
    assert.deepEqual(M.parseIntentJournal('   '), { ok: true, records: [] });
  });

  test('日志 fail-closed：坏 JSON / 版本错 / 多余键 / 缺字段 / 重复 id / 坏值都不可用', () => {
    const good = JSON.parse(M.intentJournalText([createRecord()]));
    const bads = [
      '{',
      '[]',
      'null',
      JSON.stringify({ ...good, v: 2 }),
      JSON.stringify({ ...good, extra: 1 }),
      JSON.stringify({ v: 1 }),
      JSON.stringify({ v: 1, items: 'x' }),
      JSON.stringify({ v: 1, items: [{ ...good.items[0], extra: 1 }] }),
      JSON.stringify({ v: 1, items: [{ ...good.items[0], intentId: 'ci-BAD' }] }),
      JSON.stringify({ v: 1, items: [{ ...good.items[0], fingerprint: 'x' }] }),
      JSON.stringify({ v: 1, items: [{ ...good.items[0], recordedAt: 0 }] }),
      JSON.stringify({ v: 1, items: [{ ...good.items[0], declarationId: 'session-x' }] }),
      JSON.stringify({ v: 1, items: [{ ...good.items[0], action: 'prompt' }] }),
      JSON.stringify({ v: 1, items: [good.items[0], good.items[0]] })
    ];
    for (const text of bads) {
      const parsed = M.parseIntentJournal(text);
      assert.equal(parsed.ok, false, `坏日志必须不可用：${text.slice(0, 80)}`);
      assert.deepEqual(parsed.records, []);
    }
  });

  test('日志有界：只保留最后 200 条；recent 按最新在前并受限', () => {
    let records = [];
    for (let i = 0; i < 205; i++) {
      const id = `ci-${i.toString(16).padStart(16, '0')}`;
      records = M.appendIntentRecord(records, createRecord({ intentId: id, declarationId: TAB_A }));
    }
    assert.equal(records.length, M.INTENT_JOURNAL_MAX_RECORDS);
    assert.equal(records[0].intentId, 'ci-0000000000000005');
    assert.equal(records[records.length - 1].intentId, 'ci-00000000000000cc');
    const recent = M.recentIntentRecords(records, M.INTENT_RECENT_LIMIT);
    assert.equal(recent.length, M.INTENT_RECENT_LIMIT);
    assert.equal(recent[0].intentId, 'ci-00000000000000cc');
    assert.equal(recent[recent.length - 1].intentId, 'ci-00000000000000b9');
    assert.deepEqual(M.recentIntentRecords(records, 0), []);
  });

  test('findIntentRecord 精确匹配；intentAcceptedResult 回放同一 declarationId/promptId', () => {
    const records = [createRecord(), promptRecord({ intentId: INTENT_B })];
    assert.equal(M.findIntentRecord(records, INTENT_A).declarationId, TAB_A);
    assert.equal(M.findIntentRecord(records, INTENT_B).promptId, PROMPT_A);
    assert.equal(M.findIntentRecord(records, 'ci-ffffffffffffffff'), null);

    const createResult = M.intentAcceptedResult(createRecord(), '');
    assert.deepEqual(createResult, {
      ok: true,
      action: 'create',
      intentId: INTENT_A,
      target: { instanceId: ID_A, name: '电脑 A' },
      declarationId: TAB_A,
      accepted: true
    });
    assert.equal('journalWarning' in createResult, false);

    const promptResult = M.intentAcceptedResult(promptRecord(), M.INTENT_JOURNAL_WARNING);
    assert.equal(promptResult.ok, true);
    assert.equal(promptResult.action, 'prompt');
    assert.equal(promptResult.promptId, PROMPT_A);
    assert.equal(promptResult.sessionId, TAB_A);
    assert.equal(promptResult.accepted, true);
    assert.equal(promptResult.journalWarning, M.INTENT_JOURNAL_WARNING);
  });

  test('ack 事实：无回执 → delivered false；有回执 + 无转录 → delivered && !transcribed；仅转录 → 不 delivered；两者 → 全真', () => {
    const none = M.promptFactsOf(false, false);
    assert.deepEqual(none, { transcribed: false, acked: false, delivered: false });
    const ackOnly = M.promptFactsOf(true, false);
    assert.equal(ackOnly.acked, true);
    assert.equal(ackOnly.transcribed, false);
    assert.equal(ackOnly.delivered, true);
    const transOnly = M.promptFactsOf(false, true);
    assert.equal(transOnly.acked, false);
    assert.equal(transOnly.transcribed, true);
    assert.equal(transOnly.delivered, false);
    const both = M.promptFactsOf(true, true);
    assert.deepEqual(both, { transcribed: true, acked: true, delivered: true });
    for (const facts of [none, ackOnly, transOnly, both]) {
      assert.equal(facts.delivered, facts.acked, 'delivered 恒等于 acked');
    }
    // 即使调用方传进不一致的输入，状态行也遵守 delivered === acked。
    const row = M.intentPromptStatusRow(promptRecord(), { acked: false, transcribed: true, delivered: true });
    assert.equal(row.delivered, false);
    assert.equal(row.acked, false);
  });

  test('状态行：create 有 declarationId + published；prompt 有 promptId/sessionId + 三事实；外层 action=status', () => {
    const createRow = M.intentCreateStatusRow(createRecord(), true);
    assert.deepEqual(createRow, {
      intentId: INTENT_A,
      intentKind: 'create',
      target: { instanceId: ID_A, name: '电脑 A' },
      accepted: true,
      declarationId: TAB_A,
      published: true
    });
    const createResult = M.intentStatusResult(createRow);
    assert.equal(createResult.ok, true);
    assert.equal(createResult.action, 'status');
    assert.equal(createResult.intentId, INTENT_A);
    assert.equal(createResult.intentKind, 'create');
    assert.equal(createResult.published, true);
    assert.equal(createResult.declarationId, TAB_A);

    const promptRow = M.intentPromptStatusRow(promptRecord(), M.promptFactsOf(true, false));
    assert.deepEqual(promptRow, {
      intentId: INTENT_A,
      intentKind: 'prompt',
      target: { instanceId: ID_A, name: '电脑 A' },
      accepted: true,
      promptId: PROMPT_A,
      sessionId: TAB_A,
      acked: true,
      transcribed: false,
      delivered: true
    });
    const promptResult = M.intentStatusResult(promptRow);
    assert.equal(promptResult.action, 'status');
    assert.equal(promptResult.delivered, true);
    assert.equal(promptResult.transcribed, false);
  });

  test('accept / status 响应不含 token / URL / 指纹 / 路径', () => {
    const accepted = M.intentAcceptedResult(createRecord(), '');
    const status = M.intentStatusResult(M.intentCreateStatusRow(createRecord(), false));
    const text = JSON.stringify({ accepted, status });
    for (const forbidden of ['tok-', 'https://', '192.168.1.2', 'AA:BB', 'tlsFingerprint',
      'pairingInstanceId', 'token', 'git-repo', '/data/']) {
      assert.equal(text.includes(forbidden), false, `响应不得泄漏 ${forbidden}`);
    }
  });
});

const SERVICE_REL = 'entry/src/main/ets/services/chatIntentService.ets';
const JOURNAL_REL = 'entry/src/main/ets/services/chatIntentJournalStore.ets';
const BRIDGE_REL = 'entry/src/harmony/ets/services/embeddedHostCapabilities.ets';
const HOST_REL = 'entry/src/harmony/ets/services/embeddedHost.ets';
const readSrc = (rel) => readApp(rel);
const codeOf = (rel) => stripComments(readSrc(rel));
// b74 新增 / 改动的 `.ets`（相对 `entry/src`）：这些文件只经过 ArkTS 编译，不经过 tsc，
// 所以「导入名与源文件导出不一致 / 用到的类型没写进导入列表」只能由静态测试拦截。
// 新增 b74 `.ets` 时把路径加进这里。
const B74_ETS_FILES = [
  'main/ets/services/chatIntentService.ets',
  'main/ets/services/chatIntentJournalStore.ets',
  'harmony/ets/services/embeddedHostCapabilities.ets',
  'main/ets/pages/panes/InstancesPane.ets',
  'main/ets/pages/ChatDetail.ets',
  'main/ets/pages/Chats.ets',
  'main/ets/services/chatDeclarationStore.ets',
  'main/ets/services/chatPromptStore.ets'
];
const LOCAL_NAMED_IMPORT = /import\s+(?:type\s+)?(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/g;

/** 路径 → 导出名集合（只做正则在源码上扫声明；`export { a as b }` 取对外名）。 */
function exportedNamesOfSource(source, kinds = 'const|let|var|function|class|interface|type|enum|namespace|struct') {
  const code = stripComments(source);
  const names = new Set();
  const decl = new RegExp(`export\\s+(?:declare\\s+)?(?:${kinds})\\s+([A-Za-z_$][\\w$]*)`, 'g');
  for (const match of code.matchAll(decl)) {
    names.add(match[1]);
  }
  for (const match of code.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of match[1].split(',')) {
      const text = part.trim().replace(/^type\s+/, '');
      if (text.length === 0) {
        continue;
      }
      const pair = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(text);
      if (pair !== null) {
        names.add(pair[2] ?? pair[1]);
      }
    }
  }
  if (/export\s+default\b/.test(code)) {
    names.add('default');
  }
  return names;
}

/** 解析本地相对导入（`.ts` / `.ets`）；harmony 覆盖层按 overlay 规则映射回 main 树。 */
function resolveLocalSource(fromRel, spec) {
  const bases = [join(ETS_ROOT, dirname(fromRel), spec)];
  if (fromRel.startsWith('harmony/')) {
    bases.push(join(ETS_ROOT, 'main', dirname(fromRel.slice('harmony/'.length)), spec));
  }
  for (const base of bases) {
    for (const ext of ['', '.ts', '.ets']) {
      const candidate = `${base}${ext}`;
      if (/\.(ts|ets)$/.test(candidate) && existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/** 抽出 b74 `.ets` 的本地命名导入及其目标文件（保持源码正文用于「用到的类型是否导入」检查）。 */
function readB74ImportAudit() {
  const perFile = new Map();
  for (const rel of B74_ETS_FILES) {
    const code = stripComments(readEts(rel));
    const imports = [];
    for (const match of code.matchAll(LOCAL_NAMED_IMPORT)) {
      const spec = match[2];
      if (!(spec.startsWith('./') || spec.startsWith('../'))) {
        continue;
      }
      const names = [];
      for (const part of match[1].split(',')) {
        const text = part.trim().replace(/^type\s+/, '');
        if (text.length === 0) {
          continue;
        }
        const imported = /^([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*)?$/.exec(text);
        assert.ok(imported !== null, `${rel}: 无法解析导入项 '${text}'`);
        names.push(imported[1]);
      }
      imports.push({ spec, names, target: resolveLocalSource(rel, spec) });
    }
    perFile.set(rel, { code, imports });
  }
  return perFile;
}

describe('静态守卫：注册 / 写者 / 日志 / 数据契约', () => {
  test('能力只在嵌入宿主注册；能力表 14→15（8 implemented + 7 pending），其余能力不变', () => {
    const bridge = codeOf(BRIDGE_REL);
    assert.match(bridge, /host\.register\('chat\.intent', \(args: string\): Promise<string> => chatIntentService\.handle\(args, context\)\)/,
      'chat.intent 必须经导出的单例 chatIntentService 调用实例方法 handle（不是类静态方法）');
    assert.match(bridge, /import \{ chatIntentService \} from '\.\.\/services\/chatIntentService';/,
      '必须从主服务层导入 chatIntentService 单例（不是 ChatIntentService 类）');
    const singletonImport = /import \{ (\w+) \} from '\.\.\/services\/chatIntentService';/.exec(bridge);
    assert.ok(singletonImport !== null, '必须能定位 chatIntentService 导入符号');
    assert.equal(singletonImport[1], 'chatIntentService', '导入符号必须就是导出的单例名');
    assert.ok(bridge.includes(`${singletonImport[1]}.handle(args, context)`),
      '注册处理器必须调用所导入符号的实例方法 handle');
    const serviceSingleton = codeOf(SERVICE_REL);
    assert.match(serviceSingleton, new RegExp(`export const ${singletonImport[1]}: ChatIntentService = new ChatIntentService\\(\\);`),
      '导入的符号必须与主服务层导出的 app 级单例同名（import 名 ≠ export 名会编译失败）');
    assert.match(serviceSingleton, /async handle\(args: string, context: common\.UIAbilityContext\): Promise<string>/,
      'handle 必须是 ChatIntentService 的实例方法');
    assert.equal(/static\s+(async\s+)?handle\b/.test(serviceSingleton), false,
      'handle 不得改成 static（会绕过单例 inFlight 状态）');
    // ArkTS 不收窄字面量 ok 的可辨识联合：.ets 里必须显式断言失败分支，不能直接读 .code。
    assert.match(serviceSingleton, /const failed: IntentArgsFail = parsed as IntentArgsFail;/,
      'handle 必须显式断言 IntentArgsFail 再读 code（ArkTS 安全）');
    assert.match(serviceSingleton, /const failed: IntentWriteDecisionFail = decision as IntentWriteDecisionFail;/,
      'writeResult 必须显式断言 IntentWriteDecisionFail 再读 code（ArkTS 安全）');
    const modelText = readApp('entry/src/main/ets/model/chatIntent.ts');
    assert.match(modelText, /const args: IntentArgs = \(parsed as IntentArgsOk\)\.args;/,
      'decideIntentWrite 也必须显式断言 IntentArgsOk（不依赖字面量 ok 收窄）');
    const implemented = /const implemented: string\[\] = \[([\s\S]*?)\];/.exec(bridge);
    assert.ok(implemented !== null, '必须能定位 implemented 列表');
    const implNames = [...implemented[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(implNames, [
      'runtime.facts', 'log.hilog', 'perm.check', 'perm.request', 'perm.openAppInfo',
      'shell.openExternal', 'image.normalize', 'chat.intent'
    ]);
    const pending = /const pending: string\[\] = \[([\s\S]*?)\];/.exec(bridge);
    assert.ok(pending !== null);
    const pendNames = [...pending[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(pendNames, [
      'fs.pickFolder', 'fs.pickFiles', 'fs.saveFile', 'notify.show',
      'clipboard.readImage', 'clipboard.writeText', 'power.keepAwake'
    ]);
    assert.equal(implNames.length + pendNames.length, 15, '能力总数 14→15');

    // 所有活动源码里只有 embeddedHostCapabilities.ets 注册该名字。
    const registrations = [];
    for (const file of listFiles(join(APP_ROOT, 'entry/src'), ['.ets', '.ts'])) {
      const raw = readFileSync(file, 'utf8');
      if (/host\.register\(\s*['"]chat\.intent['"]/.test(raw)) {
        registrations.push(relToEts(file));
      }
    }
    assert.deepEqual(registrations, ['harmony/ets/services/embeddedHostCapabilities.ets'],
      'chat.intent 只能在内嵌宿主路径注册（PC 无 mailbox）');

    // 仍在 node::Start 之前安装。
    const host = codeOf(HOST_REL);
    const installAt = host.indexOf('EmbeddedHostCapabilities.install(runtime.host, context);');
    const startAt = host.indexOf('runtime.start(context, options)');
    assert.ok(installAt > 0 && startAt > installAt, '能力安装必须在 node::Start 之前');
    assert.equal((host.match(/EmbeddedHostCapabilities\.install\(/g) ?? []).length, 1, '安装点恰好一处');
  });

  test('服务只调用既有声明 / 消息写者（kind 固定 dots），不自己写仓库', () => {
    assert.ok(existsSync(join(APP_ROOT, SERVICE_REL)), 'chatIntentService.ets 必须存在');
    const service = codeOf(SERVICE_REL);
    assert.match(service, /chatDeclarationStore\.declare\(accepted\.title, 'dots'\)/,
      'create 必须走既有 chatDeclarationStore.declare，kind 固定 dots');
    assert.match(service, /chatPromptStore\.send\(accepted\.sessionId, accepted\.text\)/,
      'prompt 必须走既有 chatPromptStore.send');
    // 服务层不做任何 fs 写（写只发生在两个 store 与日志层）。
    for (const writeCall of ['writeSync', 'openSync', 'renameSync', 'mkdirSync', 'unlinkSync', 'writeFileSync']) {
      assert.equal(new RegExp(`\\b${writeCall}\\b`).test(service), false,
        `服务层不得调用 ${writeCall}（只读 + 调 store）`);
    }
    assert.equal(/CHAT_DECLARATIONS_DIR|CHAT_ACKS_DIR|PROMPT_DIR/.test(service), false,
      '服务层不得直接拼声明 / 消息 / 回执目录');
    assert.equal(/chat-declarations\//.test(service), false, '服务层不得拼声明文件路径');
    assert.equal(/chat-prompts\//.test(service), false, '服务层不得拼消息文件路径');
    assert.equal(/chat-acks\//.test(service), false, '服务层不得拼回执文件路径');
    assert.equal(/instanceGrantStore\.upsert\(|instanceGrantStore\.revoke\(/.test(service), false,
      '意图服务不写授权');
  });

  test('写请求顺序：journal 读不出 → 判定 → 拒绝 / 回放 → 才写 store（拒绝与回放零写入）', () => {
    const service = codeOf(SERVICE_REL);
    const at = service.indexOf('private async writeResult(');
    assert.ok(at > 0, '必须能定位 writeResult');
    const end = service.indexOf('\n  private ', at + 'private async writeResult('.length);
    assert.ok(end > at, '必须能切出 writeResult 正文');
    const body = service.slice(at, end);
    const journalAt = body.indexOf('if (!journal.ok)');
    const decisionAt = body.indexOf('const decision: IntentWriteDecision = decideIntentWrite(');
    const failAt = body.indexOf('if (!decision.ok)');
    const acceptedAt = body.indexOf('const accepted: IntentWriteDecisionOk = decision as IntentWriteDecisionOk;');
    const replayAt = body.indexOf('if (accepted.replay !== null)');
    const declareAt = body.indexOf("chatDeclarationStore.declare(accepted.title, 'dots')");
    const sendAt = body.indexOf('chatPromptStore.send(accepted.sessionId, accepted.text)');
    assert.ok(journalAt >= 0 && journalAt < decisionAt, '日志不可用必须早于判定（fail-closed）');
    assert.ok(decisionAt < failAt, '先判定再决定是否拒绝');
    assert.ok(failAt < acceptedAt, '拒绝分支必须先读失败枚举并返回');
    assert.ok(acceptedAt < replayAt, '失败分支之后才断言成功枚举');
    assert.ok(failAt < replayAt, '拒绝分支必须在回放分支之前');
    assert.ok(replayAt < declareAt && replayAt < sendAt, '回放分支必须在任何 store 写入之前返回');
    assert.ok(body.slice(0, failAt).includes('declare(') === false, '拒绝分支之前不得有声明写入');
    assert.ok(body.slice(0, failAt).includes('send(') === false, '拒绝分支之前不得有消息写入');
  });

  test('服务永不抛、不打印、不读取 / 返回 URL / 令牌 / 指纹', () => {
    const service = codeOf(SERVICE_REL);
    assert.match(service, /async handle\(args: string, context: common\.UIAbilityContext\): Promise<string>/);
    assert.match(service, /try \{/);
    assert.match(service, /catch \(/, '必须有 catch-all 把异常收敛为 typed 错误');
    assert.equal(/\bthrow\b/.test(service), false, '服务层不得 throw');
    assert.equal(/console\.|hilog\./.test(service), false, '服务层不得打印日志');
    assert.equal(/JSON\.stringify\(\s*error\s*\)/.test(service), false, '不得把异常原文序列化给宿主');
    assert.equal(/\.token\b|\.tlsFingerprint\b|\.url\b|pairingInstanceId/.test(service), false,
      '服务层不得直接读取令牌 / URL / 指纹字段');
  });

  test('意图日志住 <filesDir> 根（仓库之外）、原子写、有界、不进上传允许表', () => {
    assert.equal(M.INTENT_JOURNAL_FILE_NAME, 'chat-intents.json');
    assert.equal(M.INTENT_JOURNAL_FILE_NAME.includes('/'), false);
    const journal = codeOf(JOURNAL_REL);
    assert.ok(journal.length > 0, 'chatIntentJournalStore.ets 必须存在');
    assert.match(journal, /INTENT_JOURNAL_FILE_NAME/, '文件名只能来自模型常量');
    assert.equal(journal.includes('git-repo'), false, '日志路径不得包含 git-repo');
    assert.match(journal, /renameSync\(/, '必须原子替换（tmp → rename）');
    assert.match(journal, /readTextSync\(|readTextEquals\(|readText\(/, '必须回读校验');
    assert.equal(/console\.|hilog\./.test(journal), false, '日志层不得打印（不泄漏内容）');
    // 仓库上传允许表（两处）不得出现新路径：chat-intents 只在本机沙箱。
    for (const rel of [
      'apps/arkui-schedule/entry/src/main/ets/model/syncUploadScope.ts',
      'apps/arkui-schedule/entry/src/main/resources/rawfile/git/git-bridge.js'
    ]) {
      const source = readFileSync(join(APP_ROOT, '..', '..', rel), 'utf8');
      assert.equal(source.includes('chat-intents'), false, `${rel} 不得新增 chat-intents 路径`);
    }
  });

  test('能力表文档性断言之外：main 树没有第二份钉死的 chat.intent 注册 / 不引 harmony', () => {
    const mainFiles = listFiles(join(ETS_ROOT, 'main'), ['.ets', '.ts']);
    for (const file of mainFiles) {
      const rel = relToEts(file);
      const source = readFileSync(file, 'utf8');
      assert.equal(/host\.register\(\s*['"]chat\.intent['"]/.test(source), false,
        `${rel} 不得注册 chat.intent（共享树无嵌入宿主）`);
    }
    // 服务（共享 main）不得静态 import harmony 覆盖层。
    const serviceRel = join(ETS_ROOT, 'main/ets/services/chatIntentService.ets');
    const serviceRaw = readFileSync(serviceRel, 'utf8');
    assert.equal(/from\s+'[^']*harmony\//.test(serviceRaw), false, '服务不得 import harmony 文件');
  });

  test('b74 .ets 的本地命名导入都必须是目标源文件的导出（防错名 / 漏名）', () => {
    const files = readB74ImportAudit();
    let checked = 0;
    for (const [rel, { imports }] of files) {
      for (const item of imports) {
        assert.ok(item.target !== null, `${rel}: 无法解析本地导入 '${item.spec}'`);
        const exported = exportedNamesOfSource(readFileSync(item.target, 'utf8'));
        for (const name of item.names) {
          checked += 1;
          assert.ok(exported.has(name),
            `${rel}: import '${name}' from '${item.spec}' 不是 ${relToEts(item.target)} 的导出`);
        }
      }
    }
    assert.ok(checked >= 100, `应扫描到足够多的本地命名导入（实际 ${checked}）`);
    // 回归钉：b74 构建失败过的 IntentArgsResult 必须真的在导入列表里（类型导出，不是值）。
    const service = files.get('main/ets/services/chatIntentService.ets');
    const intentArgs = service.imports.find((item) =>
      item.spec === '../model/chatIntent' && item.names.includes('IntentArgsResult'));
    assert.ok(intentArgs !== undefined,
      'chatIntentService.ets 必须从 ../model/chatIntent 导入 IntentArgsResult（handle 的 parsed 标注）');
    assert.ok(intentArgs.target !== null &&
      intentArgs.target.replace(/\\/g, '/').endsWith('/entry/src/main/ets/model/chatIntent.ts'));
    assert.equal(/export type IntentArgsResult\b/.test(readFileSync(intentArgs.target, 'utf8')), true,
      'IntentArgsResult 必须由 model/chatIntent.ts 导出');
    // harmony 覆盖层文件按 overlay 规则映射回 main 树解析。
    const bridge = files.get('harmony/ets/services/embeddedHostCapabilities.ets');
    const bridgeImport = bridge.imports.find((item) => item.names.includes('chatIntentService'));
    assert.ok(bridgeImport !== undefined, 'embeddedHostCapabilities.ets 必须导入 chatIntentService 单例');
    assert.equal(bridgeImport.spec, '../services/chatIntentService');
    assert.ok(bridgeImport.target !== null &&
      bridgeImport.target.replace(/\\/g, '/').endsWith('/entry/src/main/ets/services/chatIntentService.ets'),
      'chatIntentService 导入必须解析到 main 树服务文件');
  });

  test('b74 .ets 用到的本地导出类型必须已导入（防 IntentArgsResult 类漏导入）', () => {
    const files = readB74ImportAudit();
    let checked = 0;
    for (const [rel, { code, imports }] of files) {
      const imported = new Set(imports.flatMap((item) => item.names));
      let body = code;
      for (const match of code.matchAll(LOCAL_NAMED_IMPORT)) {
        body = body.replace(match[0], ' ');
      }
      const seenTargets = new Set();
      for (const item of imports) {
        if (item.target === null || seenTargets.has(item.target)) {
          continue;
        }
        seenTargets.add(item.target);
        const typeExports = exportedNamesOfSource(readFileSync(item.target, 'utf8'),
          'class|interface|type|enum|struct');
        for (const name of typeExports) {
          if (!new RegExp(`\\b${name}\\b`).test(body)) {
            continue;
          }
          checked += 1;
          assert.ok(imported.has(name),
            `${rel}: 使用了类型 ${name}（${relToEts(item.target)} 导出）但导入列表里没有它`);
        }
      }
    }
    assert.ok(checked > 0, '应实际检查到 b74 .ets 对本地导出类型的使用');
  });
});
