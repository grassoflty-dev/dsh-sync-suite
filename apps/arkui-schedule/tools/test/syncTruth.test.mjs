// mod-sync-truth（R2 / R4 / R8）：同步状态面的「不说谎」契约。
// 前置：node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
// 覆盖：持久化成功只报时间戳 / 实时成功文案不变 / 失败路径不变 / 关于组无假声明 /
//       「点重试继续」从本 lane 拥有的 .ets 全部消失且新句点出真实触发器。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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

const {
  clockOf, stampOf, syncFreshnessText,
  TEXT_LAST_SYNC_PREFIX, TEXT_LIVE_SYNCED_PREFIX, TEXT_NO_KNOWN_SYNC, TEXT_RETRY_NEXT
} = await import('../.build/model/syncFreshness.js');
const { bootSurface, encodeStatus, decodeStatus } = await import(
  '../.build/model/syncStatusPersist.js'
);
const { syncStatusLineOf, statusStateOf } = await import('../.build/model/syncStatusLine.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ETS = join(HERE, '..', '..', 'entry', 'src', 'main', 'ets');
const readEts = (rel) => readFileSync(join(ETS, rel), 'utf8');
const atMs = (year, month, day, hour, minute) =>
  new Date(year, month - 1, day, hour, minute, 0).getTime();

// 固定本机日历：2026-11-30 09:12 成功，分别在 2 小时后 / 3 天后重启。
const FRESH_AT = atMs(2026, 11, 30, 9, 12);
const NOW_FRESH = atMs(2026, 11, 30, 11, 0);
const NOW_OLD = atMs(2026, 12, 3, 11, 0);
const FRESH_TEXT = '上次同步 11-30 09:12';
const configured = { configured: true, missing: [], reason: '' };
const factsOf = (latest) => ({
  latest, legacyLastSyncAt: '', legacyLastSyncError: '',
  config: configured, blocked: false, blockAt: ''
});

// ---------------------------------------------------------- 1. 纯函数 API

test('F1 纯函数 API：持久化成功只给时间戳，实时成功保留「已同步 · HH:MM」', () => {
  assert.equal(clockOf(FRESH_AT), '09:12');
  assert.equal(stampOf(FRESH_AT), '11-30 09:12');
  assert.equal(TEXT_LAST_SYNC_PREFIX, '上次同步 ');
  assert.equal(TEXT_LIVE_SYNCED_PREFIX, '已同步 · ');
  assert.equal(
    syncFreshnessText({ persisted: true, atMs: FRESH_AT, nowMs: NOW_FRESH, ok: true }),
    FRESH_TEXT
  );
  assert.equal(
    syncFreshnessText({ persisted: false, atMs: FRESH_AT, nowMs: NOW_FRESH, ok: true }),
    '已同步 · 09:12'
  );
  // 陈旧成功依然只是时间戳，永远不升级为当前态。
  assert.equal(
    syncFreshnessText({ persisted: true, atMs: FRESH_AT, nowMs: NOW_OLD, ok: true }),
    FRESH_TEXT
  );
});

test('F2 不可证明的时刻给中性面；失败路径不返回任何成功声明', () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(syncFreshnessText({ persisted: true, atMs: bad, nowMs: NOW_FRESH, ok: true }),
      TEXT_NO_KNOWN_SYNC);
    assert.equal(syncFreshnessText({ persisted: false, atMs: bad, nowMs: NOW_FRESH, ok: true }),
      TEXT_NO_KNOWN_SYNC);
  }
  // 未来时刻不可能是已发生的同步。
  assert.equal(syncFreshnessText({
    persisted: true, atMs: NOW_OLD, nowMs: NOW_FRESH, ok: true
  }), TEXT_NO_KNOWN_SYNC);
  assert.equal(syncFreshnessText({
    persisted: false, atMs: NOW_OLD, nowMs: NOW_FRESH, ok: true
  }), TEXT_NO_KNOWN_SYNC);
  // ok=false 由调用方保留 typed 失败文案，纯函数不得产出替代声明。
  assert.equal(syncFreshnessText({ persisted: true, atMs: FRESH_AT, nowMs: NOW_FRESH, ok: false }), '');
  assert.equal(syncFreshnessText({ persisted: false, atMs: FRESH_AT, nowMs: NOW_FRESH, ok: false }), '');
});

// ------------------------------------------------- 2. bootSurface / 状态行接线

test('F3 重启（fresh / old）成功只读时间戳；label 也不冒充当前态', () => {
  for (const nowMs of [NOW_FRESH, NOW_OLD]) {
    const surface = bootSurface({ kind: 'synced', at: '09:12', atMs: FRESH_AT, reason: '' }, false, nowMs);
    assert.equal(surface.text, FRESH_TEXT);
    assert.equal(surface.label, '上次同步');
    assert.equal(surface.state, 'synced');
    assert.equal(surface.text.includes('已同步'), false);
    assert.equal(surface.lastAt, '09:12', '成功时刻仍可给诊断用，但不拼成当前态声明');
  }
  // 设置页状态行走同一个纯函数，不会出现「已同步」与「失败」双声明。
  const line = syncStatusLineOf(factsOf({ kind: 'synced', at: '09:12', atMs: FRESH_AT, reason: '' }), NOW_OLD);
  assert.equal(line, FRESH_TEXT);
  assert.deepEqual(statusStateOf(factsOf({ kind: 'synced', at: '09:12', atMs: FRESH_AT, reason: '' })),
    { kind: 'synced', at: '09:12', atMs: FRESH_AT });
});

test('F4 无 / 坏持久化记录留中性面，失败路径逐字不变', () => {
  const absent = bootSurface(null, false, NOW_FRESH);
  assert.equal(absent.text, '尚未同步');
  assert.equal(absent.state, 'never');
  const unparseable = bootSurface(decodeStatus('{"v":1,"kind":"synced","at":"刚刚","reason":""}'),
    false, NOW_FRESH);
  assert.equal(unparseable.text, '尚未同步');
  // 老信封只有 HH:MM、没有绝对时刻：不能编造日期，也不能冒充当前态。
  const legacy = bootSurface(decodeStatus('{"v":1,"kind":"synced","at":"09:12","reason":""}'),
    false, NOW_FRESH);
  assert.equal(legacy.text, '尚未同步');

  const failed = bootSurface({ kind: 'failed', at: '09:12', reason: 'E_PUSH_REJECTED' }, false, NOW_FRESH);
  assert.equal(failed.text, '上次失败 · 09:12', '失败路径不变');
  assert.equal(failed.reason, 'E_PUSH_REJECTED');
  const failedLine = syncStatusLineOf(factsOf({ kind: 'failed', at: '09:12', reason: 'E_PUSH_REJECTED' }), NOW_FRESH);
  assert.equal(failedLine, '上次失败 · 09:12 · E_PUSH_REJECTED');
  const syncing = bootSurface(null, true, NOW_FRESH);
  assert.equal(syncing.text, '同步中…', '在途仍优先');
});

test('F5 落盘信封携带绝对时刻；旧三标量形状仍可解码', () => {
  const withMs = encodeStatus({ kind: 'synced', at: '09:12', atMs: FRESH_AT, reason: '' });
  assert.equal(JSON.parse(withMs).atMs, FRESH_AT);
  assert.equal(decodeStatus(withMs).atMs, FRESH_AT);
  assert.equal(bootSurface(decodeStatus(withMs), false, NOW_OLD).text, FRESH_TEXT);
  const legacy = '{"v":1,"kind":"synced","at":"09:12","reason":""}';
  assert.equal(decodeStatus(legacy).atMs, undefined);
  assert.equal(bootSurface(decodeStatus(legacy), false, NOW_OLD).text, '尚未同步');
});

// ------------------------------------------------------------- 3. R4 关于组

test('F6 关于组不再渲染旧字段拼出的同步成败声明，版本/平台行仍在', () => {
  const about = readEts('components/settings/AboutSection.ets');
  const host = readEts('components/settings/SettingsHost.ets');
  assert.doesNotMatch(about, /describeLastSyncOutcome\(/);
  assert.doesNotMatch(about, /describeLastSync\(/);
  assert.match(about, /Text\('版本 v' \+ APP_VERSION\)/, '删行后仍有版本行，不留空组头');
  assert.match(about, /this\.HintLine\(this\.platformLine\)/, '平台信息行保留');
  assert.doesNotMatch(host, /AboutSection\(\{[\s\S]{0,200}lastSyncError:/);
  // 纯函数仍在（其它调用点可用），但关于组不再用它说话。
  assert.match(readEts('model/syncError.ts'), /export function describeLastSyncOutcome\(/);
});

// ------------------------------------------------------------- 4. R8 文案与接线

// 本 lane 拥有的 .ets 清单；其它 lane 正在编辑的文件不纳入本断言，避免跨 lane flake。
const OWNED_ETS = [
  'pages/Index.ets',
  'pages/panes/SchedulePane.ets',
  'components/settings/SyncSection.ets',
  'components/settings/AboutSection.ets',
  'services/syncStatusStore.ets',
  'model/syncStatusPersist.ts',
  'model/syncStatusLine.ts',
  'model/syncFreshness.ts'
];

test('F7 重试下一步指向真实触发器，且没有指向不存在的手动控件', () => {
  assert.equal(TEXT_RETRY_NEXT, '回到首页或切到前台时会自动再试（5 分钟内不重复）');
  assert.match(readEts('model/syncFreshness.ts'),
    /export const TEXT_RETRY_NEXT: string = '回到首页或切到前台时会自动再试（5 分钟内不重复）'/);
  for (const rel of ['pages/Index.ets', 'pages/panes/SchedulePane.ets']) {
    const src = stripComments(readEts(rel));
    assert.match(src, /setPending\(parked\.length, TEXT_RETRY_NEXT\)/, `${rel} 必须给真实下一步`);
    assert.doesNotMatch(src, /点重试继续|等待重试/);
  }
  const section = readEts('components/settings/SyncSection.ets');
  assert.match(section, /SYNC_ERROR_NEXT_RETRY: string = TEXT_RETRY_NEXT/);
  assert.match(section, /SYNC_ERROR_NEXT_FIX: string = `先按上面的原因修正；\$\{TEXT_RETRY_NEXT\}`/);
  assert.match(section, /onRetry: null/, '仍无手动重试按钮');
  for (const rel of OWNED_ETS) {
    const src = stripComments(readEts(rel));
    assert.doesNotMatch(src, /点重试继续/, `${rel} 不得复活无主承诺`);
    assert.doesNotMatch(src, /下一次自动同步会自行重试/, `${rel} 不得承诺无定时器的自动周期`);
  }
});

test('F8 文案点名的触发器由 Home 代码兑现（回首页 + 切前台 + 5 分钟冷却）', () => {
  const home = readEts('pages/Home.ets');
  assert.match(home, /onPageShow\(\): void \{[\s\S]{0,1200}void this\.maybeForegroundSync\(\);/,
    '回首页会进入前台触发判定');
  assert.match(home, /private async maybeForegroundSync\(\): Promise<void>/);
  assert.match(home, /globalRefreshCoordinator\.runOnce\(undefined, 'foreground'\)/,
    '前台触发真的会再跑一个周期');
  assert.match(home, /private subscribeNetworkRegain\(\): void \{/, '网络恢复也会武装周期');
  assert.match(home, /globalRefreshCoordinator\.runOnce\(undefined, 'network'\)/);
  assert.match(home, /shouldRunForegroundTrigger\(\{[\s\S]{0,400}lastAttemptMs:/,
    '冷却按上次尝试判定，文案里的 5 分钟限制有代码依据');
  const policy = readEts('model/syncTriggerPolicy.ts');
  assert.match(policy, /FOREGROUND_MIN_AGE_MS: number = 5 \* 60 \* 1000/);
  // 项目戒律：同步状态行是纯只读文本，没有可点的重试出口（AI 错误态的 onRetry 不是同步）。
  const index = readEts('pages/Index.ets');
  const rowAt = index.indexOf('SyncStatusRow() {');
  assert.ok(rowAt > 0, '找不到首页同步状态行');
  const row = index.slice(rowAt, rowAt + 900);
  assert.doesNotMatch(row, /onClick\(|\.enabled\(/, '同步状态行不得挂任何点击/启用控件');
});
