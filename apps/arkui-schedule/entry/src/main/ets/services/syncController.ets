import { webview } from '@kit.ArkWeb';
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { GitSyncService } from './GitSyncService';
import type { GitSyncConfig } from './GitSyncService';
import { settingsStore } from './settingsStore';
import type { ScheduleSettings } from './settingsStore';
import { BRIDGE_NOT_READY_MESSAGE } from '../model/syncGuard';
import { DEFAULT_BRANCH, normalizeBranchName, redactSecrets } from '../model/syncError';
import { normalizeGitPlatform } from '../model/gitAuth';
// mod-config-persistence-wiring：版本信封接线（判定全在 configSchema 纯层，这里只编排 IO）。
import { CONFIG_ENVELOPE_KEY, encodeEnvelope } from '../model/configSchema';
import type { ConfigValue } from '../model/configSchema';
import { createConfigStore } from './configStore';
import type { ConfigStoreSpec } from './configStore';

// ---------------------------------------------------------------- Git 扩展设置

/** Git 扩展设置（分支 / 平台 / 平台是否被手动改过）。 */
export interface GitSyncExtras {
  /** 分支名（归一后；空串表示「沿用默认」）。 */
  branch: string;
  /** 平台：github | gitee | gitlab | custom（空串表示「沿用 settingsStore.gitPlatform」）。 */
  platform: string;
  /** 用户是否手动点过平台 chip（点过就以用户为准，不再按地址推断）。 */
  platformTouched: boolean;
}

/** 扩展设置的部分更新。 */
export interface GitExtrasPatch {
  branch?: string;
  platform?: string;
  platformTouched?: boolean;
}

const EXTRAS_PREFS_NAME: string = 'git_sync_extras';
const KEY_BRANCH: string = 'branch';
const KEY_PLATFORM: string = 'platform';
const KEY_PLATFORM_TOUCHED: string = 'platformTouched';

/**
 * 真实配置规格（mod-config-persistence-wiring）：当前名 = 本 store 名；仓库历史上从未改过
 * `git_sync_extras`，故 legacyNames 为空数组（不臆造旧名；旧名链机制由纯层测试覆盖）。
 * 三个旧扁平键全部登记；这里没有 AI 模型缓存之类独立键需要排除。
 */
export const GIT_EXTRAS_CONFIG_SPEC: ConfigStoreSpec = {
  name: EXTRAS_PREFS_NAME,
  legacyNames: [],
  legacyKeys: [KEY_BRANCH, KEY_PLATFORM, KEY_PLATFORM_TOUCHED]
};

/** 版本访问器实例：一次性重写只在 init 里跑一次，后续保存由本文件写穿同一信封。 */
const configStore = createConfigStore(GIT_EXTRAS_CONFIG_SPEC);

/** 把整表扩展设置编码成 v1 信封：一次编码 + 一个键 put，复用调用方那一次 flush。 */
function extrasEnvelopeBytes(next: GitSyncExtras): string {
  const values: Record<string, ConfigValue> = {};
  values[KEY_BRANCH] = next.branch;
  values[KEY_PLATFORM] = next.platform;
  values[KEY_PLATFORM_TOUCHED] = next.platformTouched;
  return encodeEnvelope(values);
}

function readString(value: preferences.ValueType, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

/** 扩展设置的默认值（未写盘/读失败时用它，保证同步仍能用 main + 默认平台）。 */
function defaultExtras(): GitSyncExtras {
  const extras: GitSyncExtras = { branch: DEFAULT_BRANCH, platform: '', platformTouched: false };
  return extras;
}

/**
 * Git 扩展设置的持久化（`@kit.ArkData` 的 preferences，单独一个文件 `git_sync_extras`）。
 *
 * 与 `settingsStore` 一致：不落任何凭据（这里只有分支名与平台枚举），不进同步载荷。
 */
export class GitExtrasStore {
  private prefs: preferences.Preferences | null = null;
  private cache: GitSyncExtras | null = null;
  /** 拒绝态（未知版本 / 坏字节 / 存储不可用）下只走老扁平键，不碰原信封字节。 */
  private envelopeWritable: boolean = true;

  /** 初始化（幂等）：拿不到 context 时由 `load()` 自己 `getContext()`。 */
  async init(context: object): Promise<void> {
    if (this.prefs !== null) {
      return;
    }
    const abilityContext: common.UIAbilityContext = context as common.UIAbilityContext;
    // 首次加载前先跑一次性重写（至多一次 put + flush；第二次运行必为 no-write）。
    // 防御：适配层若抛错 / reject，一律降级为「留在老路径、不重写、不崩」；照常打开
    // prefs 让同步主流程按老扁平键读取，写穿闸门关掉。只在 init 调一次，不在每次读里重试。
    try {
      const outcome = await configStore.migrateOnce(abilityContext);
      this.envelopeWritable = outcome.decision.kind !== 'refuse';
    } catch {
      this.envelopeWritable = false;
    }
    this.prefs = await preferences.getPreferences(abilityContext, { name: EXTRAS_PREFS_NAME });
  }

  /** 读取扩展设置；读失败返回默认值（**永不抛**：调用方是同步主流程）。 */
  async load(context?: object): Promise<GitSyncExtras> {
    try {
      if (this.prefs === null) {
        const abilityContext: common.UIAbilityContext =
          context === undefined ? (getContext() as common.UIAbilityContext) : (context as common.UIAbilityContext);
        await this.init(abilityContext);
      }
      const prefs: preferences.Preferences = this.prefs as preferences.Preferences;
      const branch: string = normalizeBranchName(
        readString(await prefs.get(KEY_BRANCH, DEFAULT_BRANCH), DEFAULT_BRANCH)
      );
      const platformRaw: string = readString(await prefs.get(KEY_PLATFORM, ''), '').trim();
      const touchedRaw: preferences.ValueType = await prefs.get(KEY_PLATFORM_TOUCHED, false);
      const extras: GitSyncExtras = {
        branch: branch.length > 0 ? branch : DEFAULT_BRANCH,
        platform: platformRaw.length > 0 ? normalizeGitPlatform(platformRaw) : '',
        platformTouched: touchedRaw === true
      };
      this.cache = extras;
      return extras;
    } catch (error) {
      const fallback: GitSyncExtras = this.cache === null ? defaultExtras() : this.cache;
      return fallback;
    }
  }

  /** 最近一次读取/写入的缓存（未加载过返回 null）。 */
  cached(): GitSyncExtras | null {
    return this.cache;
  }

  /** 部分更新并 flush；失败时返回当前值（**永不抛**）。 */
  async save(patch: GitExtrasPatch, context?: object): Promise<GitSyncExtras> {
    const current: GitSyncExtras = this.cache === null ? await this.load(context) : this.cache;
    let branch: string = current.branch;
    if (patch.branch !== undefined) {
      const normalized: string = normalizeBranchName(patch.branch);
      branch = normalized.length > 0 ? normalized : DEFAULT_BRANCH;
    }
    let platform: string = current.platform;
    if (patch.platform !== undefined) {
      platform = patch.platform.trim().length > 0 ? normalizeGitPlatform(patch.platform) : '';
    }
    const next: GitSyncExtras = {
      branch: branch,
      platform: platform,
      platformTouched: patch.platformTouched === undefined ? current.platformTouched : patch.platformTouched
    };
    this.cache = next;
    try {
      const prefs: preferences.Preferences = this.prefs as preferences.Preferences;
      await prefs.put(KEY_BRANCH, next.branch);
      await prefs.put(KEY_PLATFORM, next.platform);
      await prefs.put(KEY_PLATFORM_TOUCHED, next.platformTouched);
      // 写穿：信封是版本真值，扩展设置保存必须同步更新；一次编码 + 一个键 put，复用同一次 flush。
      // refuse 态整段跳过，原字节逐字节保留；写盘失败仍由下面的 catch 兜住，不阻断同步。
      if (this.envelopeWritable) {
        await prefs.put(CONFIG_ENVELOPE_KEY, extrasEnvelopeBytes(next));
      }
      await prefs.flush();
    } catch (error) {
      // 写盘失败不阻断同步：内存缓存已更新，本次会话内仍然生效
    }
    return next;
  }
}

/** App 级单例（设置页与 syncController 共用一份）。 */
export const gitExtrasStore: GitExtrasStore = new GitExtrasStore();

class SyncController {
  private service: GitSyncService | null = null;
  private starting: boolean = false;
  private cycleConfig: GitSyncConfig | null = null;
  /** 桥加载失败的原因（`GitBridgeHost.onFail` 写入）。 */
  private bridgeReason: string = '';

  /** 每次同步使用与仓库可见性校验相同的已保存设置。 */
  configureForCycle(settings: ScheduleSettings): void
  {
    this.cycleConfig = this.toConfig(settings);
    if (this.service !== null)
    {
      this.service.configure(this.cycleConfig);
    }
  }

  /** 桥是否可用（隐藏 Web 已加载 + 服务已配置）。 */
  isReady(): boolean {
    return this.service !== null && this.service.isBridgeReady();
  }

  /**
   * v2 runner 确定性取桥用的唯一入口：只返回本控制器在启动链上绑定、
   * 且已注册代理的那个服务。设置页自建的 GitSyncService 不算（不能抢走 activeService）。
   */
  readyService(): GitSyncService | null {
    return this.service !== null && this.service.isBridgeReady() ? this.service : null;
  }

  /** 桥不可用的原因（`isReady()` 为 true 时为空串）：页面用它做说明行/禁用理由。 */
  notReadyReason(): string {
    if (this.service === null) {
      return BRIDGE_NOT_READY_MESSAGE;
    }
    // mod-app-redaction-truth：这一行会直接渲染给用户，桥给的原文必须先脱敏。
    const reason: string = redactSecrets(this.service.bridgeFailure());
    return reason.length > 0 ? reason : BRIDGE_NOT_READY_MESSAGE;
  }

  /** 桥加载失败（`GitBridgeHost.onFail` 调）：置未就绪 + 记原因，**不抛**。 */
  markBridgeFailed(reason: string): void {
    this.bridgeReason = reason;
  }

  /** 桥失败原因（空串表示没失败过）。返回已脱敏文本：它只用于界面说明行。 */
  bridgeFailure(): string {
    return redactSecrets(this.bridgeReason);
  }

  /**
   * 绑定控制器并配置好服务（幂等：重复调用只更新配置）。
   * `GitBridgeHost.onReady` 里调这个。
   */
  async ensureStarted(controller: webview.WebviewController): Promise<void> {
    if (this.starting) {
      return;
    }
    this.starting = true;
    try {
      if (this.service === null) {
        this.service = new GitSyncService(controller);
        this.service.registerProxy();
      }
      const settings: ScheduleSettings = await settingsStore.load();
      // 扩展设置（分支 / 平台）读失败也要能同步：`load()` 内部已退回默认值
      await gitExtrasStore.load();
      this.service.configure(this.cycleConfig ?? this.toConfig(settings));
    } catch {
      // 配置失败（设置未初始化）：保持 null，下次调用再试
      this.service = null;
    } finally {
      this.starting = false;
    }
  }

  /** 设置 + 扩展设置 → 服务配置（字段全部显式映射，避免 ArkTS 对象字面量推断问题）。 */
  private toConfig(settings: ScheduleSettings): GitSyncConfig {
    // 注意：`ScheduleSettings` 没有「分支」字段 → 分支来自扩展设置（gitExtrasStore），默认 main；
    // 作者邮箱用 GitHub noreply 形式占位（只影响 commit 元数据，不影响同步）。
    const authorName: string = settings.author.length > 0 ? settings.author : 'schedule';
    const extras: GitSyncExtras | null = gitExtrasStore.cached();
    const branch: string = extras !== null && extras.branch.length > 0 ? extras.branch : DEFAULT_BRANCH;
    // 平台：扩展设置优先（能表达 gitlab/custom），否则沿用 settingsStore 的 github/gitee
    const platform: string =
      extras !== null && extras.platform.length > 0 ? extras.platform : settings.gitPlatform;
    const config: GitSyncConfig = {
      repoUrl: settings.repoUrl,
      branch: branch,
      deviceId: settings.deviceId,
      token: settings.token,
      authorName: authorName,
      authorEmail: `${authorName}@users.noreply.github.com`,
      // P0：Gitee 的 HTTPS 用户名必须=登录名；这里只透传，兜底规则在 model/gitAuth.ts
      platform: platform,
      gitUsername: settings.gitUsername,
      // A1：SSH 在本版本不可用，服务层会在发请求前拦住（见 describeAuthModeBlocker）
      authMode: settings.authMode
    };
    return config;
  }
}

/** App 级单例。 */
export const syncController: SyncController = new SyncController();
