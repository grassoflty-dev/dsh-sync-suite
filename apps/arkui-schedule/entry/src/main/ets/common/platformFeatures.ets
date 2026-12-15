/**
 * 平台能力装配 —— **共享默认实现**（Android / 未知平台走本文件）。
 *
 * 平台覆盖语义（`docs/CONTRACT.md` §3.1）：构建某平台时源码 = `main` + 该平台目录，
 * 同名相对路径以后者为准。`entry/src/harmony/ets/common/platformFeatures.ts` 会整体替换本文件，
 * 在鸿蒙侧无条件打开手写/OCR 并显式 `setPlatform('harmony')`（不依赖运行时检测结果）。
 *
 * 本文件是**第二道防线**：不再写死 `'android'`，而是按 `getPlatform()` 装配 ——
 * `EntryAbility.onCreate` 先用 `setPlatform('android')` 把初值钉成 fail-closed，再被
 * `devicePlatform.detectPlatform()` 的结果覆盖（鸿蒙覆盖层读 `deviceInfo`，共享实现恒为 `'android'`）。
 * 因此 Android 产物里这里只会走关闭分支；只有「平台=harmony」时才打开能力（BRIEF §3.3）。
 *
 * 前提：调用方必须先 `setPlatform(...)` 再调本函数（`getPlatform()` 未设置时默认 `'harmony'`，
 * 这是契约 §3.2 的历史语义，EntryAbility 已按此顺序调用）。
 *
 * 契约：`docs/CONTRACT.md` §3.1 / §3.2、BRIEF §3.1。
 *
 * 除任务书指定的 `installPlatformFeatures()` 之外，本文件额外导出一个「平台钩子」：
 * - `handwritingPageRoute()`：共享层不能出现手写页面的路径字面量（validate 规则 4 会把
 *   共享/Android 侧的手写页名字符串判为不可编译），故由平台覆盖文件提供路由。
 */
import { common } from '@kit.AbilityKit';
import { setFeatures } from './features';
import { getPlatform } from './platform';

/**
 * 安装当前平台的能力开关。
 * 共享默认实现：按 `getPlatform()` 装配 —— harmony → 手写/OCR 可用，其余（含 Android）关闭。
 */
export function installPlatformFeatures(): void {
  const platform = getPlatform();
  if (platform === 'harmony') {
    setFeatures({ handwriting: true, ocr: true, embeddedHost: true });
    return;
  }
  setFeatures({ handwriting: false, ocr: false, embeddedHost: false });
}

/**
 * 手写板页面的路由路径。
 * 共享默认实现返回空串：Android 侧没有该页面（也不允许出现该路径字面量）。
 */
export function handwritingPageRoute(): string {
  return '';
}

/**
 * 内嵌本地宿主页面的路由路径。
 * 共享默认实现返回空串：Android 侧没有该页面、没有随包 Node 载荷（也不允许出现该路径字面量）。
 */
export function embeddedHostPageRoute(): string {
  return '';
}

/**
 * 应用将终止时的内嵌宿主收尾钩子（探针 `EntryAbility.onPrepareToTerminate` 同口径）。
 * 共享实现是空操作：Android 侧无宿主可停；鸿蒙覆盖实现转调内嵌宿主服务。
 */
export function onEmbeddedHostPrepareTerminate(): void {
}

/**
 * 把「本机 DSH 载荷准备」提到后台（b64 P1c）。
 *
 * 共享实现是空操作：Android 侧没有随包 Node 载荷、也没有宿主进程，准备无从谈起。
 * 鸿蒙覆盖实现转调 `services/embeddedPrepare`（幂等：外壳每次创建都调也只会准备一次，
 * 且 `node::Start` 之后不会重跑）。
 *
 * 调用点纪律（`tools/test/embeddedPrepare.test.mjs` 钉住）：
 * - 只允许 **Home 首帧之后的定时器** 调用（`Home.scheduleEmbeddedPrepare`）；
 * - `EntryAbility` / 应用启动路径**绝不**直接调用 —— 启动关键路径上不做任何载荷工作。
 */
export function kickEmbeddedPrepare(context: common.UIAbilityContext): void {
}

/**
 * 本机 DSH 模型配置页面的路由路径（b65）。
 * 共享默认实现返回空串：Android 侧没有该页面、也没有随包 Node 载荷（不允许出现该页路径字面量）。
 */
export function embeddedProviderPageRoute(): string {
  return '';
}

/**
 * 本机 DSH 模型配置的设置行摘要（`已配置` / `未配置`；加载中为空串）。
 * 共享默认实现返回空串：Android 侧没有本机 DSH 模型配置。
 */
export function embeddedProviderRowSummary(context: common.UIAbilityContext): Promise<string> {
  return Promise.resolve('');
}
