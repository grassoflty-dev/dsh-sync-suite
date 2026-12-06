// b48C「远程对话对等」的纯模型守卫（`model/remoteCapability.ts`）。
//
// 产品口径（用户对 b47 的纠正）：**云端会话与 dots 会话都能和远程 DSH 对话**；两者的唯一差别是
// dots 作为 agent 多一项「按目标实例的远程控制工具授权」——那是授权表里的真实权限，不是 UI 上的
// 分配开关。所以：
//   - `converse` 只按「有没有归一化后的远程目标」判定，与种类无关（I1/I2）；
//   - `dotsTool` 按 (kind, 目标实例, 该实例的授权) 判定（I3–I6）；
//   - 判据输入里**没有**任何「分配 / 启用」状态（I7）；
//   - 跨实例不泄漏由调用方边界保证（I8：只传目标实例自己的授权）。
//
// b51（`mod-dots-remote-control-tool`）起原因键分三档，不再把两件事实压成一个：
//   `no-instance`（解析不到目标实例）/ `not-granted`（有目标实例、没有显式授权）/ `ok`（可用）。
// 输入侧同时要求是**事实**：`hasTargetInstance` 来自 `model/instanceTarget.resolveTargetInstance()`，
// `grantsForTarget` 只取那个实例的授权（`remoteCapability.test` 的兄弟文件 `instanceTarget.test.mjs` 钉解析规则）。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/remoteCapability.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 的 `.build` 是「无扩展名相对 import」的 ESM（`instanceGrant.js` 会 import './instances'）：
// 与 `chatDemoAlign.test.mjs` 同一套解析钩子。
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

const { CONTROL_TOOL, remoteGateStateOf } = await import('../.build/model/remoteCapability.js');

// 授权表里的 canonical 工具 id（`session.prompt`）：本模型的常量必须与它逐字相同，不许各写一份。
const { TOOL_SESSION_PROMPT } = await import('../.build/model/instanceGrant.js');

/** 模型源码：I7（输入字段表 / 无分配字段）与「模型不产出用户可见文案」都在源码上判定。 */
const MODEL = readFileSync(
  new URL('../../entry/src/main/ets/model/remoteCapability.ts', import.meta.url),
  'utf8'
);

/** 去掉注释后的可执行代码（中文只允许出现在注释里）。 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

const MODEL_CODE = stripComments(MODEL);

/** 判据的四个入参：I7 要求恰好这四个字段（新增「分配 / 监控 / 启用」字段会在这里红）。 */
const INPUT_FIELDS = ['grantsForTarget', 'hasRemoteTarget', 'hasTargetInstance', 'kind'];

/** 构造一份输入（默认值 = 最保守：没有目标、没有实例、没有授权）。 */
function input(kind, hasRemoteTarget, hasTargetInstance, grantsForTarget) {
  return {
    kind: kind,
    hasRemoteTarget: hasRemoteTarget === true,
    hasTargetInstance: hasTargetInstance === true,
    grantsForTarget: grantsForTarget === undefined ? [] : grantsForTarget
  };
}

/** 全组合（种类 × 目标 × 实例 × 授权）：用来一次性钉住「与种类无关」和「与授权无关」两条轴。 */
function allCombos() {
  const out = [];
  for (const kind of ['cloud', 'dots']) {
    for (const hasRemoteTarget of [true, false]) {
      for (const hasTargetInstance of [true, false]) {
        for (const grants of [[], [CONTROL_TOOL], ['session.info', 'session.events', 'session.list']]) {
          out.push(input(kind, hasRemoteTarget, hasTargetInstance, grants));
        }
      }
    }
  }
  return out;
}

describe('RCP. 远程能力闸 model/remoteCapability：converse 只看目标，dotsTool 只看按实例授权', () => {
  test('RCP-01 I1 对话可见性 === 有没有远程目标，且与种类无关（8 组合逐一比对）', () => {
    // 有目标：云端与 dots 的 converse 视图逐字节相同。
    for (const hasInstance of [true, false]) {
      for (const grants of [[], [CONTROL_TOOL]]) {
        const cloud = remoteGateStateOf(input('cloud', true, hasInstance, grants));
        const dots = remoteGateStateOf(input('dots', true, hasInstance, grants));
        assert.equal(cloud.converse.visible, true, '有目标时云端会话必须有对话出口');
        assert.deepEqual(
          dots.converse,
          cloud.converse,
          'converse 不得随种类变化（b47 的 dots-only 口径已被推翻）'
        );
      }
    }
    // 没有目标：两种会话都没有出口（原因是 no-target，不是「云端被排除」）。
    for (const kind of ['cloud', 'dots']) {
      const state = remoteGateStateOf(input(kind, false, false, [CONTROL_TOOL]));
      assert.equal(state.converse.visible, false, `没有目标时 ${kind} 会话不得给出口`);
      assert.equal(state.converse.reason, 'no-target', '没有目标的原因键必须是 no-target');
    }
  });

  test('RCP-02 I2 可见即可用：converse.enabled === converse.visible（全 24 组合）', () => {
    const combos = allCombos();
    assert.equal(combos.length, 24, '组合数变了：先确认判定轴没有被悄悄改掉');
    for (const item of combos) {
      const view = remoteGateStateOf(item).converse;
      assert.equal(view.enabled, view.visible, 'converse 不得出现「看得见但点不动」的灰按钮');
    }
  });

  test('RCP-03 I3 dotsTool 可见性 === (kind === dots && 有目标实例)，与授权无关', () => {
    for (const item of allCombos()) {
      const expected = item.kind === 'dots' && item.hasTargetInstance;
      assert.equal(
        remoteGateStateOf(item).dotsTool.visible,
        expected,
        `dotsTool.visible 判据错了：${item.kind}/${item.hasTargetInstance}`
      );
    }
  });

  test('RCP-04 I4 云端会话恒不可见远程控制工具（即使目标实例与授权都在）', () => {
    for (const hasTarget of [true, false]) {
      for (const grants of [[], [CONTROL_TOOL]]) {
        const state = remoteGateStateOf(input('cloud', hasTarget, true, grants));
        assert.equal(state.dotsTool.visible, false, '云端会话不得出现 dots 的远程控制工具');
        assert.equal(state.dotsTool.enabled, false, '云端会话不得启用 dots 的远程控制工具');
      }
    }
  });

  test('RCP-05 I5 enabled ⇒ visible && 显式授予 CONTROL_TOOL；缺一项就不启用', () => {
    // 正例：dots + 目标实例 + 显式授权。
    const granted = remoteGateStateOf(input('dots', true, true, [CONTROL_TOOL]));
    assert.equal(granted.dotsTool.visible, true);
    assert.equal(granted.dotsTool.enabled, true);
    assert.equal(granted.dotsTool.reason, 'ok');
    // 反例 1：有实例、没有授权（空表）。
    const noGrant = remoteGateStateOf(input('dots', true, true, []));
    assert.equal(noGrant.dotsTool.visible, true, '没有授权时工具入口仍可见（可见 ≠ 可用）');
    assert.equal(noGrant.dotsTool.enabled, false, '没有授权绝不可用');
    // 反例 2：只有 view 权，命令权不得由 view 推导（`session.info` 等绝不放宽发送权）。
    const viewOnly = remoteGateStateOf(
      input('dots', true, true, ['instance.list', 'instance.inspect', 'session.list', 'session.info', 'session.events'])
    );
    assert.equal(viewOnly.dotsTool.enabled, false, '5 个 view 工具不得推导出远程控制权');
    // 反例 3：有授权但目标实例不存在（地址有、实例没解析出来）。
    const noInstance = remoteGateStateOf(input('dots', true, false, [CONTROL_TOOL]));
    assert.equal(noInstance.dotsTool.visible, false, '没有目标实例时工具入口不可见');
    assert.equal(noInstance.dotsTool.enabled, false, '没有目标实例时工具绝不可用');
    // 反例 4：字符串包含不算授予（必须是精确 id，`indexOf` 语义）。
    const nearMiss = remoteGateStateOf(input('dots', true, true, ['session.prompt.v2', 'SESSION.PROMPT']));
    assert.equal(nearMiss.dotsTool.enabled, false, '近似 id 不得被当成授权');
  });

  test('RCP-06 I6 原因键按「实例 → 授权」给出；reason 是键不是句子（ok ⇔ enabled）', () => {
    const allowed = ['ok', 'no-target', 'no-instance', 'not-granted'];
    for (const item of allCombos()) {
      const state = remoteGateStateOf(item);
      for (const view of [state.converse, state.dotsTool]) {
        assert.equal(allowed.includes(view.reason), true, `reason 必须是键：${view.reason}`);
        assert.equal(/[\u4e00-\u9fff\s。]/.test(view.reason), false, 'reason 不得是句子或含中文');
        assert.equal(view.reason === 'ok', view.enabled, 'reason===ok 必须与 enabled 同真同假');
      }
      // retarget（b51 / 评审 P3-2，**加强**）：旧断言把「没有目标实例」与「没有授权」都要求成
      // `not-granted`；现在两件事必须分开说，且「实例 + 显式授权 + dots 会话」必须给出 `ok`。
      if (item.hasTargetInstance !== true) {
        assert.equal(state.dotsTool.reason, 'no-instance',
          '没有目标实例时必须给出 no-instance（not-granted 预设了实例存在）');
      } else if (item.kind !== 'dots' || !item.grantsForTarget.includes(CONTROL_TOOL)) {
        assert.equal(state.dotsTool.reason, 'not-granted',
          '目标实例存在但没有这份显式授权（或不是 dots 会话）时必须给出 not-granted');
      } else {
        assert.equal(state.dotsTool.reason, 'ok', '实例 + 显式授权 + dots 会话 ⇒ ok');
      }
    }
  });

  test('RCP-10 P3-2 三档原因：no-instance / not-granted / ok 逐档可区分，且 ok ⇔ enabled', () => {
    // 三条输入只差一个事实：同种类、同目标，只有「实例在不在」与「授权有没有」不同。
    const noInstance = remoteGateStateOf(input('dots', true, false, [CONTROL_TOOL]));
    const noGrant = remoteGateStateOf(input('dots', true, true, []));
    const granted = remoteGateStateOf(input('dots', true, true, [CONTROL_TOOL]));
    assert.equal(noInstance.dotsTool.reason, 'no-instance', '没有实例 → no-instance');
    assert.equal(noGrant.dotsTool.reason, 'not-granted', '有实例、没授权 → not-granted');
    assert.equal(granted.dotsTool.reason, 'ok', '实例 + 授权 → ok');
    // 三档里前两档的「可用」都是 false，但可见性不同：没有实例连入口都不该出现。
    assert.equal(noInstance.dotsTool.visible, false, '没有目标实例时入口不可见');
    assert.equal(noInstance.dotsTool.enabled, false);
    assert.equal(noGrant.dotsTool.visible, true, '有目标实例时入口可见（可见 ≠ 可用）');
    assert.equal(noGrant.dotsTool.enabled, false);
    // 「有授权但没有实例」仍必须说 no-instance：授权表里那一行不构成目标实例。
    assert.notEqual(noInstance.dotsTool.reason, noGrant.dotsTool.reason,
      '两种缺失必须给出不同的原因键（这正是评审 P3-2 的缺陷）');
    // 全 24 组合：原因由 (实例, 显式授权, 种类) 唯一决定，且 ok 与 enabled 同真同假。
    for (const item of allCombos()) {
      const view = remoteGateStateOf(item).dotsTool;
      const expected = item.hasTargetInstance !== true
        ? 'no-instance'
        : (item.kind === 'dots' && item.grantsForTarget.includes(CONTROL_TOOL) ? 'ok' : 'not-granted');
      assert.equal(view.reason, expected,
        `原因键与事实不符：${item.kind}/${item.hasTargetInstance}/${item.grantsForTarget}`);
      assert.equal(view.reason === 'ok', view.enabled, 'reason===ok 必须与 enabled 同真同假');
      assert.equal(view.visible, item.kind === 'dots' && item.hasTargetInstance === true,
        '可见性仍只看 (dots, 目标实例)，不随原因键变化');
    }
    // 云端会话（即使该实例的 dots 授权存在）恒不可用、且原因不是 ok：授权属于 dots 这个主体。
    const cloudGranted = remoteGateStateOf(input('cloud', true, true, [CONTROL_TOOL]));
    assert.equal(cloudGranted.dotsTool.reason, 'not-granted', '云端会话不因实例有 dots 授权而可用');
    assert.equal(cloudGranted.dotsTool.reason === 'ok', cloudGranted.dotsTool.enabled,
      '云端会话的 reason / enabled 仍须同真同假');
  });

  test('RCP-07 I7 判据输入恰好四个字段，且没有任何分配 / 监控 / 启用标识符', () => {
    const block = /export interface RemoteGateInput \{([\s\S]*?)\n\}/.exec(MODEL);
    assert.ok(block, '找不到 RemoteGateInput 接口（判据输入必须是一个显式接口）');
    const fields = [...block[1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\??:/gm)].map((m) => m[1]);
    assert.deepEqual(fields.sort(), INPUT_FIELDS, '判据输入只允许这四个字段（不得混入分配 / 启用状态）');
    // 可执行代码里没有「分配 / 监控 / 启用」这类 UI 赋权标识符（名字与中文都算）。
    assert.equal(/assign|monitor|activate|分配|启用状态|监控状态/i.test(MODEL_CODE), false,
      '判据不得携带 UI 赋权状态（授权只能来自授权表）');
    // 模型不产出用户可见文案：可执行代码里没有中文（中文只允许在注释里）。
    assert.equal(/[\u4e00-\u9fff]/.test(MODEL_CODE), false, '纯模型不得出现用户可见中文（reason 是键）');
  });

  test('RCP-08 I8 跨实例不泄漏：A 的授权只对 A 生效，B 必须由调用方传自己的空表', () => {
    // 本模型没有 instanceId —— 这正是 I8 的边界：它无法自己判断「这条授权属于哪个实例」，
    // 所以调用方**只传目标实例自己的**授权（`services/instanceGrantStore.grantedTools`）。
    // 用两条输入把这个契约钉在模型边界上：
    const instanceA = 'inst-00000000000000aa';
    const instanceB = 'inst-00000000000000bb';
    const grantsA = [CONTROL_TOOL];
    const grantsB = [];
    assert.equal(instanceA === instanceB, false, '两个实例 id 必须不同（否则这条测试没有意义）');
    const a = remoteGateStateOf(input('dots', true, true, grantsA));
    const b = remoteGateStateOf(input('dots', true, true, grantsB));
    assert.equal(a.dotsTool.enabled, true, 'A 有授权 → A 可用');
    assert.equal(b.dotsTool.enabled, false, 'B 没有授权 → B 不可用（A 的授权不得让 B 可用）');
    // 结构证据：判据里没有任何按实例匹配的键（instanceId / targetInstanceId），
    // 模型不可能自己「并集」跨实例的授权。
    assert.equal(/instanceId|targetInstanceId/i.test(MODEL_CODE), false,
      '判据不得按实例 id 做匹配（过滤只能由调用方在传入前完成）');
  });

  test('RCP-09 工具 id 与授权表逐字同源：CONTROL_TOOL === instanceGrant.TOOL_SESSION_PROMPT', () => {
    assert.equal(CONTROL_TOOL, 'session.prompt');
    assert.equal(CONTROL_TOOL, TOOL_SESSION_PROMPT, '远程控制工具 id 不得各写一份');
    assert.equal(typeof CONTROL_TOOL, 'string', '工具 id 必须是字符串常量');
  });
});
