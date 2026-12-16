// b53 `mod-app-dots-target-facts` 的纯模型守卫（`model/dotsTargetFacts.ts`）+ 面板源码守卫。
//
// 这条判据的来源是 b51 §7.36「登记、不修」那一行：`pages/panes/DotsPane.ets` 曾用
// 「至少有一条活跃授权行」当「有目标」，再把**全部**实例的授权行求并集当授权事实，而
// `model/remoteCapability.dotsTool` 的判据是「设置里的地址解析出的**唯一**目标实例 + 该实例自己的授权」。
// 两个面于是在两个方向上都说错话（A 的授权说成 B 的；没授权说成没目标）。本文件钉住替代它的真值：
//   - 目标只用 `resolveTargetInstance()` 的答案（归一后逐字相等，恰好一行；0 行 / ≥2 行 = 空串）；
//   - view 工具只取**那个实例**的活跃授权行，按 canonical `VIEW_TOOLS` 顺序（不补、不推导命令工具）；
//   - `hasTarget === (reason !== 'no-instance')`、`commandGranted === (reason === 'ok')`；
//   - 面板自己不再数授权行、不再跨实例求并集，两条事实都来自同一个 `factsOf()`。
//
// DPT-10 顺便钉住 b53 的文案决定：`E_COMMAND_TARGET_MISSING` 的旧值「请先选择一个已配对的实例」
// 是**指令**（正是 §4.0i 纠正 #3 禁止的「去配置点什么」），现在改成一句事实
// 「dots 还不能控制电脑上的远程 DSH」；面板可达的三句拒绝文案都不含 请 / 选择 / 配置 / 设置。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/dotsPaneTarget.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';
import { stripComments } from './helpers/etsSource.mjs';

// tsc 的 `.build` 是「无扩展名相对 import」的 ESM：与 `instanceTarget.test.mjs` 同一套解析钩子。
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

const { dotsTargetFacts } = await import('../.build/model/dotsTargetFacts.js');
const { redactGrant, VIEW_TOOLS } = await import('../.build/model/instanceGrant.js');
const { placeholderRefusalReason } = await import('../.build/model/remoteCommandDraft.js');
const gate = await import('../.build/model/remoteCommandGate.js');

// b69 mod-app-entry-merge：原先的 `pages/panes/DotsPane.ets` 与 `CloudChatPane.ets` 合并为
// `pages/panes/LocalDshPane.ets`；纯模型与只读目标事实的源码守卫原样跟到新面板（不改判据）。
const DOTS_PANE = readFileSync(
  new URL('../../entry/src/main/ets/pages/panes/LocalDshPane.ets', import.meta.url),
  'utf8'
);
const DOTS_CODE = stripComments(DOTS_PANE);
const REFUSAL_DOC = readFileSync(new URL('../../../../docs/REFUSAL-WORDING.md', import.meta.url), 'utf8');

/** b53 批准的事实句（唯一来源仍是 `remoteCommandGate.COMMAND_WORDING`，这里只是逐字钉住）。 */
const FACT_SENTENCE = 'dots 还不能控制电脑上的远程 DSH';
/** 旧的「去配置」指令句：必须只剩历史，不得再出现在任何渲染路径上。 */
const OLD_TARGET_SENTENCE = '请先选择一个已配对的实例';

const NOW = 1760000000000;
const ID_A = 'inst-1111111111111111';
const ID_B = 'inst-2222222222222222';
const ID_C = 'inst-3333333333333333';
const URL_A = 'http://192.168.1.6:3080';
const URL_B = 'http://192.168.1.6:3081';

/** 实例表投影（`TargetRow` 只有 id + url）。 */
function row(id, url) {
  return { id: id, url: url };
}

function targets() {
  return [row(ID_A, URL_A), row(ID_B, URL_B)];
}

/** 一条真实形状的授权记录（`InstanceGrant`）。 */
function grant(overrides) {
  const base = {
    grantId: 'grant-1',
    instanceId: ID_A,
    principal: 'dots',
    tools: ['session.list'],
    grantedAt: NOW - 1000
  };
  return Object.assign(base, overrides === undefined ? {} : overrides);
}

/** 授权记录 → 渲染视图（`active` / `canPrompt` 由真实时间语义派生，测试不自己写判据）。 */
function views(grants) {
  return grants.map((item) => redactGrant(item, NOW));
}

/** 组装一次判据输入（默认：地址指向 A、两行实例表、空授权表）。 */
function input(overrides) {
  return Object.assign({
    remoteUrl: URL_A,
    targets: targets(),
    grants: [],
    nowMs: NOW
  }, overrides === undefined ? {} : overrides);
}

/** 面板把事实送进冻结闸门的方式（与 `DotsPane.buildRefusalReason()` 同一调用）。 */
function refusalOf(facts) {
  return placeholderRefusalReason({
    hasTarget: facts.hasTarget,
    commandGranted: facts.commandGranted,
    remoteVerified: false
  });
}

describe('DPT. dots 目标 / 命令事实 model/dotsTargetFacts', () => {
  test('DPT-01 地址恰好命中一行 ⇒ 目标实例就是它（不是永远第一行）', () => {
    const a = dotsTargetFacts(input());
    assert.equal(a.targetInstanceId, ID_A);
    assert.equal(a.hasTarget, true);
    assert.equal(a.commandGranted, false);
    assert.equal(a.reason, 'not-granted');
    assert.deepEqual(a.viewTools, []);

    const b = dotsTargetFacts(input({ remoteUrl: URL_B }));
    assert.equal(b.targetInstanceId, ID_B, '换一个地址必须命中另一行');
    assert.equal(b.reason, 'not-granted');
  });

  test('DPT-02 案例 A：授权 + session.prompt 给了实例 2、地址指向实例 1 ⇒ 目标在但命令权不在', () => {
    // 旧面板按「全部实例的活跃授权行」求并集，会在这里说「已授权」并把命令权也当成有。
    const grants = views([
      grant({ grantId: 'grant-b', instanceId: ID_B, tools: ['session.list', 'session.prompt'] })
    ]);
    const facts = dotsTargetFacts(input({ grants: grants }));
    assert.equal(facts.targetInstanceId, ID_A, '目标仍是地址解析出的那一行');
    assert.equal(facts.hasTarget, true, '目标存在（解析成功），不能说成「目标缺失」');
    assert.equal(facts.commandGranted, false, '实例 2 的 session.prompt 绝不算实例 1 的');
    assert.equal(facts.reason, 'not-granted');
    assert.deepEqual(facts.viewTools, [], '实例 2 的 view 工具也不能借给实例 1');
    assert.equal(refusalOf(facts), gate.COMMAND_WORDING.E_COMMAND_NOT_GRANTED);
  });

  test('DPT-03 案例 B：目标解析到了但授权表是空的 ⇒ hasTarget 为真（不是「没有目标」）', () => {
    const facts = dotsTargetFacts(input({ grants: [] }));
    assert.equal(facts.targetInstanceId, ID_A);
    assert.equal(facts.hasTarget, true, '实例配了就是有目标，哪怕一条授权都没有');
    assert.equal(facts.commandGranted, false);
    assert.equal(facts.reason, 'not-granted');
    assert.equal(refusalOf(facts), gate.COMMAND_WORDING.E_COMMAND_NOT_GRANTED,
      '没有授权只能说「未授予」，不能说「没有目标」');
  });

  test('DPT-04 0 行命中 ⇒ 空目标 + no-instance + 空 view 工具', () => {
    const facts = dotsTargetFacts(input({ remoteUrl: 'http://10.0.0.9:3080' }));
    assert.equal(facts.targetInstanceId, '');
    assert.equal(facts.hasTarget, false);
    assert.equal(facts.commandGranted, false);
    assert.equal(facts.reason, 'no-instance');
    assert.deepEqual(facts.viewTools, []);
    assert.equal(refusalOf(facts), FACT_SENTENCE);
  });

  test('DPT-05 两行实例指向同一个归一地址 ⇒ 空串（歧义拒绝回答，哪怕两边都授权了）', () => {
    // 两条不同的实例行、两种不同写法，归一后是同一个地址：实例表自己没回答「是哪一台」。
    const ambiguous = [row(ID_A, URL_A), row(ID_B, 'HTTP://192.168.1.6:3080')];
    const grants = views([
      grant({ grantId: 'grant-a', instanceId: ID_A, tools: ['session.list', 'session.prompt'] })
    ]);
    const facts = dotsTargetFacts(input({ targets: ambiguous, grants: grants }));
    assert.equal(facts.targetInstanceId, '');
    assert.equal(facts.hasTarget, false, '两行都能解释这个地址时，一台也不能冒充目标');
    assert.equal(facts.commandGranted, false);
    assert.equal(facts.reason, 'no-instance');
    assert.deepEqual(facts.viewTools, []);
  });

  test('DPT-06 空 / 坏地址与坏入参形状 ⇒ 一律 no-instance，永不抛异常', () => {
    for (const remoteUrl of ['', '   ', 'ftp://192.168.1.6:3080', 'http://', '不是地址']) {
      const facts = dotsTargetFacts(input({ remoteUrl: remoteUrl }));
      assert.equal(facts.targetInstanceId, '', `坏地址不得解析出目标：${remoteUrl}`);
      assert.equal(facts.reason, 'no-instance', `坏地址必须是 no-instance：${remoteUrl}`);
      assert.equal(facts.commandGranted, false);
    }
    // 「永不抛」是契约的一部分：坏形状只降级成 fail-closed，不把异常抛给渲染层。
    const garbage = [
      null,
      undefined,
      { remoteUrl: 42, targets: 'nope', grants: {}, nowMs: 'x' },
      { remoteUrl: URL_A, targets: [null], grants: [null], nowMs: NOW },
      { remoteUrl: URL_A, targets: targets(), grants: [{ instanceId: ID_A, active: true, tools: 'x' }], nowMs: NOW }
    ];
    for (const bad of garbage) {
      assert.doesNotThrow(() => dotsTargetFacts(bad), '纯模型不得抛异常');
      const facts = dotsTargetFacts(bad);
      assert.equal(facts.commandGranted, false, '坏入参绝不能给出命令权');
    }
  });

  test('DPT-07 已吊销 / 已过期 / 未生效的授权行不算数（时间语义来自真实派生）', () => {
    const grants = views([
      grant({ grantId: 'grant-active', tools: ['session.list'] }),
      grant({ grantId: 'grant-revoked', tools: ['session.info'], revokedAt: NOW - 500 }),
      grant({ grantId: 'grant-expired', tools: ['session.events'], expiresAt: NOW - 500 }),
      grant({ grantId: 'grant-future', tools: ['instance.list'], grantedAt: NOW + 5000 })
    ]);
    const facts = dotsTargetFacts(input({ grants: grants }));
    assert.deepEqual(facts.viewTools, ['session.list'], '只有当前有效的行参与并集');
    assert.equal(facts.commandGranted, false);

    // 控制：如果只剩失效行，事实必须回到「该目标实例没有授权」。
    const onlyStale = views([
      grant({ grantId: 'grant-revoked', tools: ['session.prompt'], revokedAt: NOW - 500 })
    ]);
    const stale = dotsTargetFacts(input({ grants: onlyStale }));
    assert.deepEqual(stale.viewTools, []);
    assert.equal(stale.commandGranted, false, '已吊销的 session.prompt 不得算命令权');
    assert.equal(stale.reason, 'not-granted');
  });

  test('DPT-08 同一实例的两条活跃行求并集，按 canonical VIEW_TOOLS 顺序', () => {
    const grants = views([
      grant({ grantId: 'grant-1', tools: ['session.events', 'session.list'] }),
      grant({ grantId: 'grant-2', tools: ['instance.inspect', 'instance.list', 'session.prompt'] })
    ]);
    const facts = dotsTargetFacts(input({ grants: grants }));
    assert.deepEqual(facts.viewTools, ['instance.list', 'instance.inspect', 'session.list', 'session.events'],
      'view 工具按 VIEW_TOOLS 的 canonical 顺序，不按授权行 / 工具出现顺序');
    assert.equal(facts.commandGranted, true, '同一实例的显式 session.prompt 算命令权');
    assert.equal(facts.reason, 'ok');
    // 命令工具永远不进 viewTools（view / command 两套词表不混）。
    assert.equal(facts.viewTools.includes('session.prompt'), false);
    // 其它实例的授权不参与：C 的行即使带 prompt 也不改变结论。
    const withC = views([
      grant({ grantId: 'grant-1', tools: ['session.list'] }),
      grant({ grantId: 'grant-c', instanceId: ID_C, tools: ['session.prompt', 'instance.list'] })
    ]);
    const narrow = dotsTargetFacts(input({ grants: withC }));
    assert.deepEqual(narrow.viewTools, ['session.list']);
    assert.equal(narrow.commandGranted, false, 'C 的授权不得让 A 变成可命令');
  });

  test('DPT-09 不变式：两个布尔与 reason 同真同假，view 工具恒为 canonical view 子集', () => {
    const scenarios = [
      input({ remoteUrl: '' }),
      input({ remoteUrl: URL_A, grants: [] }),
      input({ remoteUrl: 'http://10.0.0.9:3080' }),
      input({ grants: views([grant({ tools: ['session.list'] })]) }),
      input({ grants: views([grant({ tools: ['session.list', 'session.prompt'] })]) }),
      input({ targets: [], grants: [] })
    ];
    for (const scenario of scenarios) {
      const facts = dotsTargetFacts(scenario);
      assert.equal(facts.commandGranted, facts.reason === 'ok',
        'commandGranted 必须恒等于 reason === "ok"');
      assert.equal(facts.hasTarget, facts.reason !== 'no-instance',
        'hasTarget 必须恒等于 reason !== "no-instance"');
      assert.ok(['ok', 'not-granted', 'no-instance'].includes(facts.reason),
        `dotsTool.reason 只可能这三档，实际 ${facts.reason}`);
      for (const tool of facts.viewTools) {
        assert.ok(VIEW_TOOLS.includes(tool), `viewTools 只能含 view 工具，实际 ${tool}`);
      }
      // 顺序 = 从 VIEW_TOOLS 里按顺序筛出来的那一段（不重排、不重复）。
      assert.deepEqual(facts.viewTools, VIEW_TOOLS.filter((tool) => facts.viewTools.includes(tool)));
    }
  });

  test('DPT-10 文案钉子：目标缺失是事实句，不是「去配置」指令；面板可达三句都不含指令词', () => {
    assert.equal(gate.COMMAND_WORDING.E_COMMAND_TARGET_MISSING, FACT_SENTENCE,
      'E_COMMAND_TARGET_MISSING 必须是批准的事实句');
    assert.equal(Object.keys(gate.COMMAND_WORDING).length, 8, '文案表仍是 8 个键（不新增第 9 个）');
    assert.equal(Object.values(gate.COMMAND_WORDING).includes(OLD_TARGET_SENTENCE), false,
      '旧的「去选择一个实例」指令句必须绝迹');

    // 面板只经 `placeholderRefusalReason` 上屏，所以只有这三句可达。
    const reachable = [];
    for (const hasTarget of [true, false]) {
      for (const commandGranted of [true, false]) {
        for (const remoteVerified of [true, false]) {
          const wording = placeholderRefusalReason({
            hasTarget: hasTarget, commandGranted: commandGranted, remoteVerified: remoteVerified
          });
          if (wording.length > 0 && !reachable.includes(wording)) {
            reachable.push(wording);
          }
        }
      }
    }
    assert.deepEqual(reachable.sort(), [
      gate.COMMAND_WORDING.E_COMMAND_NOT_GRANTED,
      gate.COMMAND_WORDING.E_COMMAND_REMOTE_UNVERIFIED,
      FACT_SENTENCE
    ].sort(), '面板可达的拒绝文案恰好三句');
    for (const wording of reachable) {
      for (const word of ['请', '选择', '配置', '设置']) {
        assert.equal(wording.includes(word), false,
          `面板可达文案不得含指令词「${word}」：${wording}`);
      }
    }
    // 文档对照表那一格必须跟着改（插件 parity 门禁也读它，这里就近钉一次）。
    const docRow = REFUSAL_DOC.split(/\r?\n/).find((line) => line.startsWith('| prompt.target.missing |'));
    assert.ok(docRow !== undefined, 'REFUSAL-WORDING.md 必须有 prompt.target.missing 行');
    assert.ok(docRow.includes(FACT_SENTENCE), '文档逐字中文列必须是新事实句');
    assert.equal(docRow.includes(OLD_TARGET_SENTENCE), false, '文档不得再留旧指令句');
  });

  // b69 retarget（DPT-11，old→new，等价）：旧锚点 DotsPane 合并进 LocalDshPane，只读授权行与
  // 新建弹层三态都在新面板；八个 @State 与 factsOf 形状约束逐条不变（合并后仍恰好八个）。
  test('DPT-11 面板源码（LocalDshPane）：一个 factsOf() 喂两条事实，无跨实例聚合，@State 恰好八个（b60 新建弹层三态）', () => {
    assert.deepEqual(paneViolations(DOTS_CODE), [], '面板源码必须满足 b53 的五条形状约束');
    assert.deepEqual(paneViolations(DOTS_PANE), [], '注释剥离前后同一份真值（守卫看代码不看注释）');
  });

  test('DPT-12 负向控制：把旧的跨实例聚合写回面板，DPT-11 必须失败', () => {
    // 旧实现的两个形状：手数活跃授权行 + 手写 hasTarget 布尔。
    const mutated = DOTS_CODE
      .replace('    const facts: DotsTargetFacts = this.factsOf();\n    if (!facts.hasTarget) {', '    let instances: number = 0;\n    instances++;\n    let hasTarget: boolean = true;\n    const facts: DotsTargetFacts = this.factsOf();\n    if (!facts.hasTarget) {');
    assert.notEqual(mutated, DOTS_CODE, '变异必须真的改到源码（否则负向控制是假的）');
    const violations = paneViolations(mutated);
    assert.ok(violations.length > 0, '旧的跨实例聚合必须被守卫拒绝');
    assert.ok(violations.some((item) => item.includes('instances++')), '必须点名 instances++ 聚合');
    assert.ok(violations.some((item) => item.includes('hasTarget = true')), '必须点名手写 hasTarget');
    // 控制：真实源码里不存在这两种形状（不是守卫太宽）。
    assert.equal(/instances\+\+/.test(DOTS_CODE), false);
    assert.equal(/\bhasTarget\b[^\n]*=\s*true\b/.test(DOTS_CODE), false);
  });
});

/**
 * 面板形状约束（DPT-11 的真值）：返回全部违规项，空数组才是通过。
 * 只看剥注释后的代码：注释里写「已删除」不算实现。
 */
function paneViolations(code) {
  const violations = [];
  const factsOfDefs = (code.match(/private factsOf\(\): DotsTargetFacts/g) ?? []).length;
  if (factsOfDefs !== 1) {
    violations.push(`factsOf() 定义必须恰好一处，实际 ${factsOfDefs}`);
  }
  const factsOfCalls = (code.match(/this\.factsOf\(\)/g) ?? []).length;
  if (factsOfCalls !== 2) {
    violations.push(`this.factsOf() 必须恰好两处（授权行 + 拒绝原因），实际 ${factsOfCalls}`);
  }
  for (const token of ['dotsTargetFacts(', 'settingsStore.cached()', 'targetRowsOf(instanceStore.list())']) {
    if (!code.includes(token)) {
      violations.push(`必须由纯模型 / 本地缓存派生 ${token}`);
    }
  }
  if (code.includes('instances++')) {
    violations.push('面板不得自己做跨实例并集聚合（instances++）');
  }
  if (/\bhasTarget\b[^\n]*=\s*true\b/.test(code)) {
    violations.push('面板不得手写 hasTarget = true（目标由 resolver 回答）');
  }
  if (code.includes('isViewTool(')) {
    violations.push('view 工具过滤必须只在纯模型里（面板不得调 isViewTool）');
  }
  if (code.includes('VIEW_TOOLS')) {
    violations.push('canonical view 顺序只在纯模型里（面板不得引用 VIEW_TOOLS）');
  }
  const stateFields = [...code.matchAll(/@State\s+([A-Za-z_]\w*)\s*:/g)].map((item) => item[1]).sort();
  const pinned = ['chats', 'createReason', 'creating', 'errorText', 'grantLine', 'loading', 'refusalReason', 'showCreateSheet'];
  if (JSON.stringify(stateFields) !== JSON.stringify(pinned)) {
    violations.push(`@State 必须恰好是钉住的八个，实际 ${stateFields.join(',')}`);
  }
  if (!code.includes('aboutToAppear(') || !code.includes('aboutToDisappear()')) {
    violations.push('面板必须有 aboutToAppear 与 aboutToDisappear（异步补读回来不再写状态）');
  }
  if (!code.includes('this.loadSettingsOnce()')) {
    violations.push('首次挂载必须异步补读设置（否则 cached() 为 null 时事实永远停在悲观值）');
  }
  return violations;
}
