/**
 * b64 P1c 白色等待屏修复的守卫（真机缺陷 1/2/3：云面板点「本地 DSH」白屏、首启 10 s 白、启动即做载荷工作）。
 *
 * 这一组只读源码，不需要构建产物、不碰设备。钉住六件事：
 *   P1  **没有 URL 不挂 Web**：`Web` 只出现在 `if (this.webMounted)` 分支里，而 `webMounted` 只由
 *       `applySnapshot` 在 `snapshot.hasUrl` 为真时打开；
 *   P2  **首帧之前不撤 overlay**：旧的 `showOverlay` 机制必须消失；overlay 的隐藏条件只剩
 *       「READY 且首帧已报（`webPending === false`）」；`onPageEnd` 才上报首帧，且主文档失败过就不再当首帧；
 *   P3  **进度态本身有内容**：`LoadingProgress` + 标题 + 首启/温启两句诚实文案 + 当前阶段 +
 *       （>5 s）已等待秒数；失败态有 typed 原因、重试、返回 —— 任何路径都有文字，没有白面；
 *   P4  **每段都有预算**：解包 90 s / 引导 60 s / 首帧 30 s，看门狗一定落成 typed 失败；
 *   P5  **kick 不在启动关键路径上**：EntryAbility 零引用；Home 只在首帧之后的定时器里调一次；
 *   P6  **marker 快路径**：marker（`.ready-<sha12>`）+ 解包目录同时存在即「载荷已解好」，
 *       跳过 payload 阶段、显示温启动文案；面板用 `@StorageLink` 读同一状态行（不新增 @State）。
 *
 * 另外钉一条颜色纪律（theme.test 的定点补充）：本次改动的五个文件里一处裸 hex 都不许有，
 * 颜色只能走 `$r('app.color.*')`。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { requireOverlayRestored } from './guard.mjs';
import { stripComments } from './helpers/etsSource.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(appRoot, rel), 'utf8');
const readCode = (rel) => stripComments(read(rel));

// 源码扫描类断言在 overlay 生效时无意义（构建期会把 harmony 树盖进 main）→ 硬失败。
requireOverlayRestored('embeddedPrepare.test.mjs');

const LOCAL_HOST = read('entry/src/harmony/ets/pages/LocalHost.ets');
const LOCAL_HOST_CODE = stripComments(LOCAL_HOST);
const PREPARE = read('entry/src/harmony/ets/services/embeddedPrepare.ets');
const PREPARE_CODE = stripComments(PREPARE);
const HOST = read('entry/src/harmony/ets/services/embeddedHost.ets');
const HOST_CODE = stripComments(HOST);
const HOME = read('entry/src/main/ets/pages/Home.ets');
const HOME_CODE = stripComments(HOME);
const ENTRY = read('entry/src/main/ets/entryability/EntryAbility.ets');
const CLOUD_CODE = readCode('entry/src/main/ets/pages/panes/CloudChatPane.ets');
const DOTS_CODE = readCode('entry/src/main/ets/pages/panes/DotsPane.ets');
const HARMONY_PF = read('entry/src/harmony/ets/common/platformFeatures.ets');
const SHARED_PF = read('entry/src/main/ets/common/platformFeatures.ets');

/** 取某个方法/函数的正文（从签名到同缩进的收尾大括号；本仓库源码缩进为两格）。 */
function bodyOf(source, signature) {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, `找不到 ${signature}`);
  const end = source.indexOf('\n  }', at);
  assert.ok(end > at, `${signature} 的花括号没配对`);
  return source.slice(at, end);
}

// ---------------------------------------------------------------- P1：先有 URL 才有 Web

test('P1c-1 没有宿主 URL 就不挂 Web：Web 只在 webMounted 分支里，而 webMounted 只由 hasUrl 打开', () => {
  assert.match(
    LOCAL_HOST_CODE,
    /if \(this\.webMounted\) \{\s*\n\s*Web\(\{ src: this\.pendingUrl/,
    'Web 必须在 webMounted 为真时才创建（没有 URL 时树上根本不该有 Web 节点）'
  );
  assert.match(
    LOCAL_HOST_CODE,
    /if \(snapshot\.hasUrl\) \{\s*\n\s*this\.mountWeb\(this\.prepare\.hostUrl\(\)\);/,
    '只有快照说「URL 可用」时才挂 Web'
  );
  const mount = bodyOf(LOCAL_HOST_CODE, 'private mountWeb(url: string): void {');
  assert.match(mount, /if \(this\.webMounted \|\| url === ''\) \{\s*\n\s*return;/, '空 URL / 已挂载都必须早退');
  assert.equal(
    (LOCAL_HOST_CODE.match(/this\.webMounted = /g) ?? []).length,
    1,
    'webMounted 只能有一处赋值（否则「什么时候挂 Web」就有第二个真相）'
  );
});

test('P1c-2 宿主就绪 ≠ 界面可见：Web 的 src 就是宿主 URL（不再用 boot.html 抢先 onPageEnd）', () => {
  assert.equal(
    LOCAL_HOST_CODE.includes('$rawfile('),
    false,
    'Web 不得再用白色 boot.html 起手：它会在真页面之前先触发 onPageEnd，把 overlay 骗走'
  );
  assert.match(LOCAL_HOST_CODE, /\.onPageEnd\(\(\): void => \{/, '必须有 onPageEnd（首帧信号）');
  assert.match(
    LOCAL_HOST_CODE,
    /Text\(this\.reason\)/,
    '失败正文必须是 typed 原因，不能是空行'
  );
});

// ---------------------------------------------------------------- P2：首帧之前不撤 overlay

test('P1c-3 overlay 与「URL 到达」彻底解耦：旧的 showOverlay 机制绝迹，隐藏条件只剩首帧', () => {
  assert.equal(
    LOCAL_HOST_CODE.includes('showOverlay'),
    false,
    '旧实现「URL 一到就 showOverlay = false」必须删掉——那是白屏的直接原因'
  );
  const overlay = bodyOf(LOCAL_HOST_CODE, 'private overlayVisible(): boolean {');
  assert.match(overlay, /PrepareState\.FAILED/, '失败态恒显示 overlay（不能退化成白面）');
  assert.match(overlay, /this\.prepState !== PrepareState\.READY/, '未就绪恒显示 overlay（进度）');
  assert.match(overlay, /return this\.webPending;/, '就绪之后仍要等首帧：隐藏条件是 webPending 为假');
});

test('P1c-4 首帧只在 onPageEnd 上报；主文档失败过就不再把它当首帧', () => {
  const pageEnd = bodyOf(LOCAL_HOST_CODE, '.onPageEnd((): void => {');
  assert.match(pageEnd, /if \(this\.documentFailed\) \{\s*\n\s*return;/, '失败过的主文档不能再被当成「界面已就绪」');
  assert.match(pageEnd, /this\.prepare\.reportWebLoaded\(\);/, '首帧必须上报给准备服务（overlay 才撤）');
  assert.match(
    LOCAL_HOST_CODE,
    /this\.prepare\.reportWebFailed\(/,
    '主文档失败必须落成 typed 失败态（有正文、有重试）'
  );
  assert.equal(
    (LOCAL_HOST_CODE.match(/this\.prepare\.reportWebLoaded\(\)/g) ?? []).length,
    1,
    '首帧上报只能有一个入口（onPageEnd）'
  );
});

// ---------------------------------------------------------------- P3：进度/失败态都有文字

test('P1c-5 进度态有转圈、标题、诚实文案、当前阶段与（>5 s 的）已等待秒数', () => {
  assert.match(LOCAL_HOST_CODE, /LoadingProgress\(\)/, '进度态必须有转圈');
  assert.ok(
    LOCAL_HOST.includes('首次启动正在准备本机 DSH（解包约 10–20 秒），之后启动会更快')
      || PREPARE.includes('首次启动正在准备本机 DSH（解包约 10–20 秒），之后启动会更快'),
    '首启必须有一句诚实的耗时说明（约 10–20 秒）'
  );
  assert.ok(
    PREPARE.includes("正在启动本机 DSH…"),
    '温启动（marker 已在）必须是另一句，不能把首次的说法套在热启动上'
  );
  assert.match(LOCAL_HOST_CODE, /Text\(this\.prepMessage\)/, '进度正文必须渲染出来');
  assert.match(LOCAL_HOST_CODE, /Text\(this\.phaseText\)/, '当前阶段必须显示');
  assert.equal(
    LOCAL_HOST.includes('仍在准备…（已等待 ${this.elapsedSeconds} 秒）'),
    true,
    '等待超过阈值后必须显示已等待秒数（长等待要有「还在动」的事实）'
  );
  const elapsed = bodyOf(LOCAL_HOST_CODE, 'private showElapsed(): boolean {');
  assert.match(elapsed, /this\.elapsedSeconds > ELAPSED_HINT_SECONDS/, '秒数只在 >5 s 时出现');
});

test('P1c-6 失败态：typed 原因 + 建议句 + 重试（仅可重试时）+ 返回，绝不留白', () => {
  assert.match(LOCAL_HOST_CODE, /Button\('重试'\)/, '失败态必须有重试按钮');
  assert.match(LOCAL_HOST_CODE, /Button\('返回'\)/, '失败态必须能返回');
  assert.match(
    LOCAL_HOST_CODE,
    /if \(this\.retryKind !== PrepareRetry\.NONE\) \{\s*\n\s*Button\('重试'\)/,
    '重试按钮只在「真的有可重试动作」时出现（不可重启时不许给假出口）'
  );
  assert.match(LOCAL_HOST_CODE, /Text\(this\.guidance\)/, '失败建议句要渲染（含「不可重启」的诚实说明）');
  assert.match(
    PREPARE,
    /const GUIDANCE_NOT_RESTARTABLE: string = '进程内运行时不可重启；如需重试，请退出应用后重新打开';/,
    'node::Start 之后的失败必须如实说明进程内不可重启'
  );
  // 重试的动作由服务决定，页面不自己推断。
  assert.match(LOCAL_HOST_CODE, /const kind: PrepareRetry = this\.prepare\.retry\(context\);/, '页面必须走服务的重试判据');
  assert.match(PREPARE_CODE, /if \(this\.url !== ''\) \{\s*\n\s*return PrepareRetry\.RELOAD_WEB;/, '宿主在跑 → 重新加载界面');
  assert.match(
    PREPARE_CODE,
    /if \(!this\.nodeStartAttempted\) \{\s*\n\s*return PrepareRetry\.REPREPARE;/,
    '只有还没碰 node::Start 的失败才允许重跑准备'
  );
});

// ---------------------------------------------------------------- P4：每段都有预算

test('P1c-7 三段预算与看门狗：解包 90 s / 引导 60 s / 首帧 30 s，超时即 typed 失败', () => {
  assert.match(PREPARE, /export const PAYLOAD_TIMEOUT_MS: number = 90000;/, '解包预算 90 s');
  assert.match(PREPARE, /export const HOST_TIMEOUT_MS: number = 60000;/, '引导预算 60 s');
  assert.match(PREPARE, /export const WEB_TIMEOUT_MS: number = 30000;/, '首帧预算 30 s');
  assert.match(PREPARE_CODE, /private armWatchdog\(phase: PreparePhase, ms: number\): void \{/, '必须有看门狗');
  assert.match(PREPARE_CODE, /private clearWatchdog\(\): void \{/, '看门狗必须能解除（否则正常完成也会被超时打断）');
  assert.match(PREPARE_CODE, /this\.armWatchdog\(PreparePhase\.WEB, WEB_TIMEOUT_MS\);/, '首帧看门狗必须在开始加载时武装');
  const budget = bodyOf(PREPARE_CODE, 'private budgetOf(phase: PreparePhase): number {');
  assert.match(budget, /PAYLOAD_TIMEOUT_MS/);
  assert.match(budget, /WEB_TIMEOUT_MS/);
  assert.match(budget, /HOST_TIMEOUT_MS/);
  // 宿主侧也要有同样的两段预算（公告轮询按阶段判定，不再是 10 s 一刀切）。
  assert.match(HOST, /const PAYLOAD_TIMEOUT_MS: number = 90000;/);
  assert.match(HOST, /const HOST_TIMEOUT_MS: number = 60000;/);
  assert.match(HOST_CODE, /private static async waitReady\(/, '公告轮询必须有界');
  assert.match(HOST_CODE, /if \(Date\.now\(\) - stageSince > budget\)/, '公告轮询必须按阶段判超预算');
  // 每个阶段迁移都重新计时：排后台启动前也先武装一次（marker 快路径没有 payload 阶段）。
  const startHost = bodyOf(PREPARE_CODE, 'private startHost(context: common.UIAbilityContext): void {');
  assert.match(startHost, /this\.armWatchdog\(this\.phase, this\.budgetOf\(this\.phase\)\);/, '排启动前先武装预算');
});

test('P1c-8 typed 失败原因：三段超时各有各的句子，不是一句「启动失败」打天下', () => {
  assert.match(PREPARE, /export const REASON_PAYLOAD_TIMEOUT: string = '解包载荷超时（90 秒内没有完成）';/);
  assert.match(PREPARE, /export const REASON_HOST_TIMEOUT: string = '本机 DSH 启动超时（60 秒内没有就绪）';/);
  assert.match(PREPARE, /export const REASON_WEB_TIMEOUT: string = '界面加载超时（30 秒内没有绘制完成）';/);
  const fail = bodyOf(PREPARE_CODE, 'private fail(phase: PreparePhase, reason: string, detail: string): void {');
  assert.match(fail, /this\.reason = text;/, '失败必须把原因落到快照上（页面正文读它）');
  assert.match(fail, /this\.state = PrepareState\.FAILED;/, '失败必须落成 FAILED');
  assert.match(fail, /this\.clearWatchdog\(\);/, '失败后必须撤看门狗（否则会连报第二次）');
});

// ---------------------------------------------------------------- P5：kick 不在启动关键路径

test('P1c-9 应用启动路径零载荷工作：EntryAbility 不引用准备服务/钩子', () => {
  assert.equal(ENTRY.includes('kickEmbeddedPrepare'), false, 'EntryAbility 不得调用 kick 钩子');
  assert.equal(ENTRY.includes('EmbeddedPrepare'), false, 'EntryAbility 不得引用准备服务');
  assert.equal(ENTRY.includes('embeddedPrepare'), false, 'EntryAbility 不得出现准备服务路径');
  // 终止收尾钩子 `onEmbeddedHostPrepareTerminate` 是 P1a 既有接线（只通知、不起宿主），不在此列。
  assert.equal(ENTRY.includes('EmbeddedHost.get()'), false, 'EntryAbility 不得直接取宿主实例');
  assert.equal(ENTRY.includes('services/embedded'), false, 'EntryAbility 不得 import harmony 服务树');
});

test('P1c-10 Home 只在首帧之后的定时器里 kick 一次（aboutToAppear 只排程，onPageShow 不碰）', () => {
  assert.equal(
    (HOME_CODE.match(/kickEmbeddedPrepare\(/g) ?? []).length,
    1,
    'Home 里只能有一处 kick 调用点'
  );
  const scheduler = bodyOf(HOME_CODE, 'private scheduleEmbeddedPrepare(): void {');
  assert.match(scheduler, /setTimeout\(\(\): void => \{\s*\n\s*kickEmbeddedPrepare\(context\);\s*\n\s*\}, EMBEDDED_PREPARE_KICK_MS\);/,
    'kick 必须排进定时器（首帧之后），不得同步调用');
  const appear = bodyOf(HOME_CODE, 'aboutToAppear(): void {');
  assert.match(appear, /this\.scheduleEmbeddedPrepare\(\);/, 'aboutToAppear 必须登记排程');
  assert.equal(appear.includes('kickEmbeddedPrepare('), false, 'aboutToAppear 不得直接 kick（只排程）');
  assert.ok(
    appear.indexOf('this.abilityContext = abilityContext;') < appear.indexOf('this.scheduleEmbeddedPrepare();'),
    '排程必须晚于 context 绑定（否则拿到 null 上下文）'
  );
  const onShow = bodyOf(HOME_CODE, 'onPageShow(): void {');
  assert.equal(onShow.includes('kickEmbeddedPrepare'), false, 'onPageShow 不得 kick（每次回首页都重跑）');
  assert.equal(/setTimeout|setInterval/.test(onShow), false, 'onPageShow 里连定时器都不许加（HLR-01 既有约束）');
  // 平台钩子：共享实现空操作（Android 不变），鸿蒙实现转调准备服务。
  assert.match(SHARED_PF, /export function kickEmbeddedPrepare\(context: common\.UIAbilityContext\): void \{\s*\n\}/,
    '共享钩子必须是空实现（Android 侧没有随包载荷）');
  assert.match(HARMONY_PF, /EmbeddedPrepare\.get\(\)\.kick\(context\);/, '鸿蒙钩子必须转调准备服务');
});

// ---------------------------------------------------------------- P6：marker 快路径 + 面板读同一状态

test('P1c-11 marker 快路径：marker 与解包目录同时在就跳过解包（不武装解包预算、显示温启动文案）', () => {
  assert.match(HOST_CODE, /const MARKER_PREFIX: string = '\.ready-';/, 'marker 前缀必须与 bootstrap 一致');
  assert.match(HOST_CODE, /const VERSION_FILE: string = 'dsh\.version';/, 'sha12 只能来自 dsh.version 声明');
  assert.match(HOST_CODE, /const EXTRACT_DIR: string = 'dsh';/, '解包目录名必须与 bootstrap 一致（<sha12>/dsh）');
  assert.match(HOST_CODE, /export function readPayloadMarker\(ctx: common\.Context\): PayloadMarkerInfo \{/,
    'marker 检查必须是可复用的纯本地读');
  assert.match(HOST_CODE, /fs\.accessSync\(marker\) && fs\.accessSync\(target\)/,
    'marker 存在还不够：解包目录也必须在（防打断的解包被当成已完成）');
  const kick = bodyOf(PREPARE_CODE, 'kick(context: common.UIAbilityContext): void {');
  assert.match(kick, /const marker: PayloadMarkerInfo = readPayloadMarker\(context\);/, 'kick 必须读 marker');
  assert.match(kick, /this\.firstRun = !marker\.prepared;/, 'marker 命中 = 温启动');
  assert.match(kick, /this\.phase = marker\.prepared \? PreparePhase\.HOST : PreparePhase\.PAYLOAD;/,
    'marker 命中必须跳过 payload 阶段（不武装解包预算）');
  assert.match(kick, /this\.message = marker\.prepared \? WARM_SENTENCE : FIRST_RUN_SENTENCE;/,
    '文案必须按 marker 分流');
});

test('P1c-12 面板读同一个状态行：@StorageLink 键三处逐字一致，且不新增 @State', () => {
  assert.match(PREPARE, /export const PREPARE_STATUS_KEY: string = 'embeddedHost\.statusLine';/, '状态行键的定义');
  for (const [name, code] of [['CloudChatPane.ets', CLOUD_CODE], ['DotsPane.ets', DOTS_CODE]]) {
    assert.match(
      code,
      /@StorageLink\('embeddedHost\.statusLine'\) embeddedPrepareLine: string = '';/,
      `${name} 必须用 @StorageLink 读同一个键`
    );
    assert.match(code, /Text\(this\.embeddedPrepareLine\)/, `${name} 必须把状态行渲染出来`);
    assert.equal(
      /@State\s+embeddedPrepareLine/.test(code),
      false,
      `${name} 不得把状态行做成 @State（面板的 @State 数量是既有结构契约）`
    );
    assert.match(code, /label: '本地 DSH'/, `${name} 的入口按钮原样保留`);
  }
  assert.match(PREPARE_CODE, /AppStorage\.setOrCreate<string>\(PREPARE_STATUS_KEY, this\.statusLine\(\)\);/,
    '准备服务必须把状态行写进 AppStorage');
});

test('P1c-13 宿主快照带 stage / elapsedMs / nodeStartAttempted，且 node::Start 之后拒绝重试', () => {
  assert.match(HOST_CODE, /export enum EmbeddedHostStage \{[\s\S]*?PAYLOAD = 'payload',[\s\S]*?HOST = 'host',/,
    '宿主必须把解包与引导分成两个阶段');
  assert.match(HOST_CODE, /elapsedMs: number;/, '快照必须带耗时（页面显示「已等待 N 秒」）');
  assert.match(HOST_CODE, /nodeStartAttempted: boolean;/, '快照必须带 node::Start 是否已发生');
  assert.match(
    HOST_CODE,
    /retryBeforeStart\(context: common\.UIAbilityContext, listener: \(s: EmbeddedLaunchSnapshot\) => void\): boolean \{[\s\S]*?if \(this\.nodeStartAttempted\) \{[\s\S]*?return false;/,
    'node::Start 之后必须拒绝重试'
  );
  assert.match(HOST_CODE, /this\.nodeStartAttempted = true;[\s\S]*?runtime\.start\(context, options\)/,
    'node::Start 之前就要把「已尝试」钉住（否则投递失败会被误当作可重试）');
  assert.match(PREPARE_CODE, /this\.nodeStartAttempted = snapshot\.nodeStartAttempted;/, '准备服务必须镜像该事实');
});

test('P1c-14 本次改动的文件里没有裸 hex 颜色（颜色只能走 $r 资源）', () => {
  const files = [
    ['LocalHost.ets', LOCAL_HOST_CODE],
    ['embeddedPrepare.ets', PREPARE_CODE],
    ['embeddedHost.ets', HOST_CODE],
    ['CloudChatPane.ets', CLOUD_CODE],
    ['DotsPane.ets', DOTS_CODE]
  ];
  const hex = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;
  for (const [name, code] of files) {
    assert.deepEqual([...code.matchAll(hex)].map((item) => item[0]), [], `${name} 出现了裸 hex 颜色`);
  }
  // 页面用到的颜色都必须来自资源令牌。
  assert.match(LOCAL_HOST_CODE, /\$r\('app\.color\.canvas'\)/, '背景色走 canvas 令牌');
  assert.match(LOCAL_HOST_CODE, /\$r\('app\.color\.text_primary'\)/, '正文色走 text_primary 令牌');
});
