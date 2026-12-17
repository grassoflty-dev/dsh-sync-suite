/**
 * 平台能力装配 —— **HarmonyOS 覆盖实现**。
 *
 * 与共享层 `entry/src/main/ets/common/platformFeatures.ts` 同名相对路径，
 * 鸿蒙构建时整体替换共享实现（`docs/CONTRACT.md` §3.1）。因此这里必须：
 * - `setPlatform('harmony')`：页面才能正确判定 `isHarmonyOS()`；
 * - `setFeatures({ handwriting: true, ocr: true })`：打开手写板与 OCR 入口；
 * - 提供真实的手写页路由（共享层不能引用它）。
 *
 * 关键：这里的 `setPlatform('harmony')` **不依赖运行时检测结果**。`EntryAbility.onCreate` 会先同步
 * 调一次 `installPlatformFeatures()`（第一道防线，页面 `aboutToAppear()` 立刻读到正确开关），再用
 * `detectPlatform()` 的结果重放（第二道防线）。即使设备检测失败/误判为 android，本覆盖层仍然让
 * 「鸿蒙构建 = 鸿蒙能力」，保证 sourceRoots 生效时手写/OCR 一定可用。
 */
import { common } from '@kit.AbilityKit';
import { setFeatures } from './features';
import { setPlatform } from './platform';
import { EmbeddedHost } from '../services/embeddedHost';
import { EmbeddedPrepare } from '../services/embeddedPrepare';
import { EmbeddedProvider } from '../services/embeddedProvider';
import { EmbeddedProviderSeed } from '../services/embeddedProviderSeed';

/** 安装鸿蒙平台能力：平台标记 + 打开手写/OCR/内嵌宿主。 */
export function installPlatformFeatures(): void {
  setPlatform('harmony');
  setFeatures({ handwriting: true, ocr: true, embeddedHost: true });
}

/** 手写板页面路径（仅鸿蒙清单 `entry/src/harmony/resources/base/profile/main_pages.json` 登记）。 */
export function handwritingPageRoute(): string {
  return 'pages/Handwriting';
}

/** 内嵌本地宿主页面路径（仅鸿蒙清单登记；Android 构建不存在该页）。 */
export function embeddedHostPageRoute(): string {
  return 'pages/LocalHost';
}

/**
 * 应用将终止 → 通知内嵌宿主收尾（探针口径：只通知、不拦截终止）。
 * 宿主从未启动时该调用是空操作（单例快照仍在 IDLE，不投递 Node）。
 */
export function onEmbeddedHostPrepareTerminate(): void {
  EmbeddedHost.get().prepareToTerminate();
}

/**
 * 后台上准备内嵌 DSH 载荷（b64 P1c）：转调 `services/embeddedPrepare`。
 *
 * 唯一调用点 = Home 首帧之后的定时器（`Home.scheduleEmbeddedPrepare`）——应用启动路径、
 * EntryAbility 创建、页面 `aboutToAppear` 都不在这里做载荷工作。幂等由准备服务自己保证：
 * 已在准备/已就绪只重放快照，`node::Start` 之后的失败不会被悄悄重跑。
 */
export function kickEmbeddedPrepare(context: common.UIAbilityContext): void {
  EmbeddedPrepare.get().kick(context);
}

/** 本机 DSH 模型配置页面路径（仅鸿蒙清单登记；Android 构建不存在该页）。 */
export function embeddedProviderPageRoute(): string {
  return 'pages/LocalProvider';
}

/**
 * 本机 DSH 模型配置的设置行摘要：先一次性播种（b70，失败不阻塞），再转调专用偏好服务
 * 读取摘要（只读配置，不读密钥值）。这样行在宿主 800ms 定时器启动前就能立即读作「已配置」。
 */
export async function embeddedProviderRowSummary(context: common.UIAbilityContext): Promise<string> {
  try {
    await EmbeddedProviderSeed.get().seedIfNeeded(context);
  } catch {
    // 播种失败保持原配置；行摘要照常读取（未配置显示「未配置」）。
  }
  return EmbeddedProvider.get().rowSummary(context);
}
