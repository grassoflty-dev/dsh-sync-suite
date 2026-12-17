/**
 * 「AI 汇总」→ 本机 DSH 模型：一次性播种服务（b70，HarmonyOS 覆盖层专用）。
 *
 * 设计原文：`.tmp/b70/PART1-AI-CONFIG-SEED.md`。职责：
 * - **单飞**：并发调用（宿主启动 / 设置行刷新 / LocalProvider 打开）共享同一个 in-flight Promise；
 *   完成后清空（本次没写 marker 时，下次触发可重试）。`seedIfNeeded` 永不抛异常。
 * - **只读 AI 汇总**：经 `settingsStore.load(context)` 读取与 AI 汇总相同的归一值
 *   （provider / model / baseURL / key）；绝不 `settingsStore.save`、绝不直接打开 `schedule_settings`；
 *   不写任何 DSH 文件。
 * - **决策交给纯模型**：`decideProviderSeed`（`model/embeddedProviderSeed.ts`）判断 seed/settle/noop；
 *   写盘只经 `EmbeddedProvider`（专用偏好 `ohos_app_provider`）：`settleSeed` / `applySeed`（带串行锁）。
 * - 源密钥只在这个服务内存里转手给 `applySeed`，不打印、不进返回值/异常/字符串；返回值只有
 *   `{ status, reason }`。
 *
 * 触发点（不在 EntryAbility/Home 启动路径上）：
 * - `embeddedHost.ets`：`ensureDirs` 之后、`prepareForHost` 之前；
 * - `platformFeatures.embeddedProviderRowSummary`：读取行摘要之前；
 * - `LocalProvider` 打开：`loadConfig` 之前。
 */
import { common } from '@kit.AbilityKit';
import { settingsStore } from '../services/settingsStore';
import type { ScheduleSettings } from '../services/settingsStore';
import { EmbeddedProvider } from './embeddedProvider';
import type { EmbeddedProviderConfigView } from './embeddedProvider';
import {
  AI_SEED_ACTION_SEED,
  AI_SEED_ACTION_SETTLE,
  AI_SEED_REASON_ERROR,
  AI_SEED_STATUS_FAILED,
  AI_SEED_STATUS_NOOP,
  AI_SEED_STATUS_SEEDED,
  AI_SEED_STATUS_SETTLED,
  decideProviderSeed,
  seedOutcome
} from '../model/embeddedProviderSeed';
import type {
  AiSeedDecision,
  AiSeedOutcome,
  AiSeedSource
} from '../model/embeddedProviderSeed';

export class EmbeddedProviderSeed {
  private static readonly instance: EmbeddedProviderSeed = new EmbeddedProviderSeed();

  /** 单飞：并发的调用方共享同一个 Promise；完成后清空。 */
  private inflight: Promise<AiSeedOutcome> | null = null;

  static get(): EmbeddedProviderSeed {
    return EmbeddedProviderSeed.instance;
  }

  /**
   * 需要时把 AI 汇总配置一次性复制进本机 DSH 模型专用偏好。
   * 永不抛异常；返回 typed `{ status, reason }`（不含密钥）。
   */
  async seedIfNeeded(context: common.UIAbilityContext): Promise<AiSeedOutcome> {
    if (this.inflight !== null) {
      return this.inflight;
    }
    const run: Promise<AiSeedOutcome> = this.run(context).catch(
      (): AiSeedOutcome => seedOutcome(AI_SEED_STATUS_FAILED, AI_SEED_REASON_ERROR)
    );
    this.inflight = run;
    try {
      return await run;
    } finally {
      if (this.inflight === run) {
        this.inflight = null;
      }
    }
  }

  private async run(context: common.UIAbilityContext): Promise<AiSeedOutcome> {
    const provider: EmbeddedProvider = EmbeddedProvider.get();
    const marker: string = await provider.seedState(context);
    const config: EmbeddedProviderConfigView = await provider.loadConfig(context);
    let source: AiSeedSource | null = null;
    try {
      const settings: ScheduleSettings = await settingsStore.load(context);
      const loaded: AiSeedSource = {
        providerId: settings.aiProviderId,
        model: settings.aiModel,
        baseURL: settings.aiBaseURL,
        apiKey: settings.aiKey
      };
      source = loaded;
    } catch {
      // 读取失败：不写任何东西、不写 marker；宿主/页面照常继续。
      source = null;
    }
    const decision: AiSeedDecision = decideProviderSeed({
      marker: marker,
      dsh: config,
      source: source
    });
    if (decision.action === AI_SEED_ACTION_SETTLE) {
      const settled: boolean = await provider.settleSeed(context);
      return seedOutcome(settled ? AI_SEED_STATUS_SETTLED : AI_SEED_STATUS_FAILED, decision.reason);
    }
    if (decision.action === AI_SEED_ACTION_SEED) {
      const seedKey: string = source === null ? '' : source.apiKey;
      const applied: boolean = await provider.applySeed(context, decision.projection, seedKey);
      return seedOutcome(applied ? AI_SEED_STATUS_SEEDED : AI_SEED_STATUS_FAILED, decision.reason);
    }
    return seedOutcome(AI_SEED_STATUS_NOOP, decision.reason);
  }
}
