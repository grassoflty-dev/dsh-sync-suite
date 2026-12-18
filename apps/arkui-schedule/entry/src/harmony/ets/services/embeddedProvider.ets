/**
 * 本机 DSH 模型配置服务（b65，HarmonyOS 覆盖层专用）。
 *
 * 设计原文：`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`。三件事，边界都写死：
 *
 * 1. **专用偏好文件**（`ohos_app_provider`）：`providerId / model / baseURL / apiKey`，另有播种标记
 *    `aiSeed`（`'' / 'seeded' / 'settled'`，见 `model/embeddedProviderSeed.ts`）。
 *    与共享 `settingsStore` 的偏好文件、`ScheduleSettings` 信封完全分开；应用自己的 AI 服务不读它。
 *    对外只暴露 `keyPresent` 布尔，**密钥值只在这里内部读取**（`readKey`），绝不进页面状态。
 * 2. **应用覆盖文件**：`$DSH_HOME/ohos-app-provider.patch.yml` = `embeddedOverlayPath(filesDir)`，只由纯模型的
 *    `buildProviderOverlayWithSession(projection, sessionId)` 生成（三行、无密钥；第三行按 id 停用上游
 *    Models 设置 UI；OpenCode Go 路由额外带非密钥会话头 `x-opencode-session`）；写入走同目录临时文件 + `rename`，
 *    目标已存在时先备份再顶替（与 `attachmentStore` 的既有口径一致）。旁边有本应用自有的
 *    标记文件 `EMBEDDED_OVERLAY_MARKER_FILE`；**只有标记逐字匹配时才算应用自己的文件**。
 *    外来应用覆盖文件一律不覆盖、不删除，返回 typed hint，宿主照常启动。
 *    `host.js` 按 argv 顺序加载：用户 `$DSH_HOME/user-patch.yml` 在前、应用覆盖文件在后；
 *    本服务不读取、不检查、不写入、不删除用户手写的 `user-patch.yml`。
 * 3. **宿主启动时的 env**：`prepareForHost(context)` 在 `EmbeddedHost.run()` 里、`ensureDirs` 之后、
 *    `runtime.start` 之前被 await；只有配置有效且密钥已保存时返回
 *    `{ DSH_OHOS_APP_API_KEY: <密钥> }`，否则返回空 env。密钥不写应用覆盖文件、不进错误、不进日志。
 * 4. **一次性播种**（b70）：`applySeed` 只在 marker 为空、无已存密钥且纯投影有效时写入四字段 + 密钥 +
 *    marker `seeded`；`save` / `clearKey` 成功即把 marker 置 `settled`（手工管理、绝不再自动覆盖）。
 *    `prepareForHost` 对 OpenCode Go 使用进程内会话标识（`currentAiSessionId()`，不持久化、不打印）。
 *
 * 配置无效 / 未配置：`decideOverlayAction` 给出 `clear`，只清**应用自有**的覆盖文件与标记（外来
 * 应用覆盖文件仍是 `skip`）。设置保存不写应用覆盖文件——下次宿主启动才生效（`node::Start` 每进程一次）。
 */
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo as fs } from '@kit.CoreFileKit';
import {
  EMBEDDED_OVERLAY_MARKER_TEXT,
  EMBEDDED_PROVIDER_KEY_ENV,
  EMBEDDED_PROVIDER_PREFS_NAME,
  OPENCODE_GO_PROVIDER_ID,
  OVERLAY_ACTION_CLEAR,
  OVERLAY_ACTION_SKIP,
  OVERLAY_OWNERSHIP_FOREIGN,
  OVERLAY_OWNERSHIP_OWNED,
  PROVIDER_OVERLAY_FOREIGN_HINT,
  PROVIDER_OVERLAY_WRITE_FAILED_HINT,
  buildProviderOverlayWithSession,
  canRemoveOverlayMarker,
  decideOverlayAction,
  decideOverlayOwnership,
  embeddedOverlayPath,
  embeddedProviderMarkerPath,
  isProviderConfigured,
  normalizeProviderKey,
  providerStatusLabel,
  saveKeyProblem,
  validateEmbeddedProvider
} from '../model/embeddedProvider';
import type {
  EmbeddedProviderCheck,
  EmbeddedProviderDraft,
  EmbeddedProviderProjection
} from '../model/embeddedProvider';
import { currentAiSessionId } from '../model/aiRequest';
import {
  AI_SEED_MARKER_KEY,
  AI_SEED_MARKER_SEEDED,
  AI_SEED_MARKER_SETTLED
} from '../model/embeddedProviderSeed';
import {
  PC_MIRROR_ABSENT_MESSAGE,
  PC_MIRROR_MAX_BYTES,
  PC_MIRROR_READ_FAILED_MESSAGE,
  PC_MIRROR_STATUS_ABSENT,
  PC_MIRROR_STATUS_READ_FAILED,
  PC_MIRROR_STATUS_TEXT,
  PC_MIRROR_STATUS_TOO_LARGE,
  PC_MIRROR_WRITE_FAILED_MESSAGE,
  decidePcMirrorImport,
  pcMirrorPath
} from '../model/embeddedProviderImport';
import type {
  PcMirrorSnapshot,
  ProviderImportDecision
} from '../model/embeddedProviderImport';

const KEY_PROVIDER_ID: string = 'providerId';
const KEY_MODEL: string = 'model';
const KEY_BASE_URL: string = 'baseURL';
const KEY_API_KEY: string = 'apiKey';
/** 播种标记键（值由纯模型定义；只存状态，不含密钥）。 */
const KEY_AI_SEED: string = AI_SEED_MARKER_KEY;

/** 页面读取视图：只有 presence，没有密钥值。 */
export interface EmbeddedProviderConfigView {
  providerId: string;
  model: string;
  baseURL: string;
  keyPresent: boolean;
}

/** 保存输入（`apiKey` 为空串 = 保留已保存的密钥；非空 = 覆盖）。 */
export interface EmbeddedProviderSaveInput {
  providerId: string;
  model: string;
  baseURL: string;
  apiKey: string;
}

/** 保存结果（失败原因是 static 中文句，绝不带密钥）。 */
export interface EmbeddedProviderSaveResult {
  ok: boolean;
  message: string;
}

/** 宿主启动准备结果：env 只在已配置时非空；hint 是 typed 提示（空串 = 无）。 */
export interface EmbeddedProviderPrepare {
  env: Record<string, string>;
  hint: string;
}

/** 专用偏好五字段原始快照（仅服务内部用于失败回滚；密钥不返回、不打印）。 */
interface EmbeddedProviderRecord {
  providerId: string;
  model: string;
  baseURL: string;
  apiKey: string;
  aiSeed: string;
}

export class EmbeddedProvider {
  private static readonly instance: EmbeddedProvider = new EmbeddedProvider();

  /** 最近一次启动准备的提示（页面可读；内容永远只是 static 文案）。 */
  private lastHint: string = '';
  /** 写入事务串行链：save / clearKey / applySeed / settleSeed 一次只跑一个。 */
  private tail: Promise<void> = Promise.resolve();

  static get(): EmbeddedProvider {
    return EmbeddedProvider.instance;
  }

  /** 最近一次 `prepareForHost` 的 typed 提示（空串 = 无）。 */
  hint(): string {
    return this.lastHint;
  }

  // ---------------------------------------------------------------- 偏好

  private async prefs(context: common.UIAbilityContext): Promise<preferences.Preferences | null> {
    try {
      return await preferences.getPreferences(context, { name: EMBEDDED_PROVIDER_PREFS_NAME });
    } catch {
      return null;
    }
  }

  private async readString(store: preferences.Preferences, key: string): Promise<string> {
    try {
      const value: preferences.ValueType = await store.get(key, '');
      return typeof value === 'string' ? value.trim() : '';
    } catch {
      return '';
    }
  }

  /** 只给 `prepareForHost` 内部用：密钥值不离开本类。 */
  private async readKey(context: common.UIAbilityContext): Promise<string> {
    const store: preferences.Preferences | null = await this.prefs(context);
    if (store === null) {
      return '';
    }
    return this.readString(store, KEY_API_KEY);
  }

  /** 读取非密钥字段 + presence（密钥值不返回）。 */
  async loadConfig(context: common.UIAbilityContext): Promise<EmbeddedProviderConfigView> {
    const empty: EmbeddedProviderConfigView = { providerId: '', model: '', baseURL: '', keyPresent: false };
    const store: preferences.Preferences | null = await this.prefs(context);
    if (store === null) {
      return empty;
    }
    const providerId: string = await this.readString(store, KEY_PROVIDER_ID);
    const model: string = await this.readString(store, KEY_MODEL);
    const baseURL: string = await this.readString(store, KEY_BASE_URL);
    const key: string = await this.readString(store, KEY_API_KEY);
    return { providerId: providerId, model: model, baseURL: baseURL, keyPresent: key.length > 0 };
  }

  /** 设置行摘要：配置有效（provider + model）且已保存密钥才「已配置」，否则「未配置」。 */
  async rowSummary(context: common.UIAbilityContext): Promise<string> {
    const config: EmbeddedProviderConfigView = await this.loadConfig(context);
    const check: EmbeddedProviderCheck = validateEmbeddedProvider({
      providerId: config.providerId,
      model: config.model,
      baseURL: config.baseURL
    });
    return providerStatusLabel(isProviderConfigured(check, config.keyPresent));
  }

  // ---------------------------------------------------------------- 一次性播种（b70）

  /**
   * 写入事务串行锁：`save` / `clearKey` / `applySeed` / `settleSeed` 互斥，避免「播种刚决定、
   * 用户手工保存插进来」的竞态；返回释放函数，调用方必须在 finally 里调用。
   */
  private async lock(): Promise<() => void> {
    const previous: Promise<void> = this.tail;
    let release: () => void = () => {};
    this.tail = new Promise<void>((resolve: () => void) => {
      release = resolve;
    });
    await previous;
    return release;
  }

  /** 播种标记（`'' / 'seeded' / 'settled'`）；读失败返回空串（后续 applySeed 会重新校验）。 */
  async seedState(context: common.UIAbilityContext): Promise<string> {
    const store: preferences.Preferences | null = await this.prefs(context);
    if (store === null) {
      return '';
    }
    return this.readString(store, KEY_AI_SEED);
  }

  /**
   * 把播种标记记为 `settled`（DSH 已有配置/密钥时：不再自动播种）。
   * 只写 marker，不触碰配置字段与密钥。
   */
  async settleSeed(context: common.UIAbilityContext): Promise<boolean> {
    const release: () => void = await this.lock();
    try {
      const store: preferences.Preferences | null = await this.prefs(context);
      if (store === null) {
        return false;
      }
      try {
        await store.put(KEY_AI_SEED, AI_SEED_MARKER_SETTLED);
        await store.flush();
        return true;
      } catch {
        return false;
      }
    } finally {
      release();
    }
  }

  /**
   * 播种写入：仅当 marker 仍为空、还没有已存密钥、投影通过统一校验时，写入
   * providerId / model / baseURL / apiKey 与 marker `seeded` 并 flush。
   *
   * 在串行锁内**重读** marker 与密钥 presence（决定层之后用户可能已手工保存/清除）；
   * 任一不满足都返回 false 且零写入。密钥只写到专用偏好，不返回、不打印。
   */
  async applySeed(
    context: common.UIAbilityContext,
    projection: EmbeddedProviderProjection,
    rawKey: string
  ): Promise<boolean> {
    const providedKey: string = normalizeProviderKey(typeof rawKey === 'string' ? rawKey : '');
    if (providedKey.length === 0) {
      return false;
    }
    const release: () => void = await this.lock();
    try {
      const store: preferences.Preferences | null = await this.prefs(context);
      if (store === null) {
        return false;
      }
      const marker: string = await this.readString(store, KEY_AI_SEED);
      if (marker !== '') {
        return false;
      }
      const currentKey: string = await this.readString(store, KEY_API_KEY);
      if (currentKey.length > 0) {
        return false;
      }
      const draft: EmbeddedProviderDraft = {
        providerId: projection.providerId,
        model: projection.model,
        baseURL: projection.baseURL
      };
      const check: EmbeddedProviderCheck = validateEmbeddedProvider(draft);
      if (!check.ok) {
        return false;
      }
      try {
        await store.put(KEY_PROVIDER_ID, check.projection.providerId);
        await store.put(KEY_MODEL, check.projection.model);
        await store.put(KEY_BASE_URL, check.projection.baseURL);
        await store.put(KEY_API_KEY, providedKey);
        await store.put(KEY_AI_SEED, AI_SEED_MARKER_SEEDED);
        await store.flush();
        return true;
      } catch {
        return false;
      }
    } finally {
      release();
    }
  }

  /**
   * 保存配置（只写专用偏好，不写应用覆盖文件、不动宿主）。
   * 校验失败返回 typed 原因且零写入；`apiKey` 为空串时保留已保存的密钥；
   * 既没有已存密钥也没有输入新密钥时返回 `请填写 API Key`（不谎报成功）。
   */
  async save(
    context: common.UIAbilityContext,
    input: EmbeddedProviderSaveInput
  ): Promise<EmbeddedProviderSaveResult> {
    const release: () => void = await this.lock();
    try {
      const draft: EmbeddedProviderDraft = {
        providerId: input.providerId,
        model: input.model,
        baseURL: input.baseURL
      };
      const check: EmbeddedProviderCheck = validateEmbeddedProvider(draft);
      if (!check.ok) {
        return { ok: false, message: check.message };
      }
      const store: preferences.Preferences | null = await this.prefs(context);
      if (store === null) {
        return { ok: false, message: '无法打开本机 DSH 模型配置存储' };
      }
      // 只读 presence 判定「是否有已存密钥」；密钥值不进入消息、不进日志。
      const keyPresent: boolean = (await this.readString(store, KEY_API_KEY)).length > 0;
      const keyProblem: string = saveKeyProblem(input.apiKey, keyPresent);
      if (keyProblem !== '') {
        return { ok: false, message: keyProblem };
      }
      const typedKey: string = normalizeProviderKey(input.apiKey);
      try {
        await store.put(KEY_PROVIDER_ID, check.projection.providerId);
        await store.put(KEY_MODEL, check.projection.model);
        await store.put(KEY_BASE_URL, check.projection.baseURL);
        if (typedKey.length > 0) {
          await store.put(KEY_API_KEY, typedKey);
        }
        // 手工保存：用户自己的配置 → marker 置 settled（不再自动播种，披露行隐藏）。
        await store.put(KEY_AI_SEED, AI_SEED_MARKER_SETTLED);
        await store.flush();
        return { ok: true, message: '' };
      } catch {
        return { ok: false, message: '保存本机 DSH 模型配置失败' };
      }
    } finally {
      release();
    }
  }

  /** 清除已保存的密钥（只删 key 这一项；provider/model 配置保留）；marker 置 settled，绝不自动再复制。 */
  async clearKey(context: common.UIAbilityContext): Promise<boolean> {
    const release: () => void = await this.lock();
    try {
      const store: preferences.Preferences | null = await this.prefs(context);
      if (store === null) {
        return false;
      }
      try {
        // 先把 marker 置 settled（清除后不会再次自动播种），再删密钥，同一次 flush。
        await store.put(KEY_AI_SEED, AI_SEED_MARKER_SETTLED);
        await store.delete(KEY_API_KEY);
        await store.flush();
        return true;
      } catch {
        return false;
      }
    } finally {
      release();
    }
  }

  // ---------------------------------------------------------------- 手动带入/应用（b75）

  /**
   * B 写入：把已保存 AI 汇总的四字段（providerId/model/baseURL/apiKey）覆盖进专用偏好，
   * 并把 marker 置 `settled`。显式点击才调用：不检查 marker/已配置状态（settled 后仍可覆盖）。
   * 失败时尽力回滚旧值并返回 false；调用方给 typed 文案，绝不谎报成功。
   */
  async applyAiReimport(
    context: common.UIAbilityContext,
    projection: EmbeddedProviderProjection,
    rawKey: string
  ): Promise<boolean> {
    const providedKey: string = normalizeProviderKey(typeof rawKey === 'string' ? rawKey : '');
    if (providedKey.length === 0) {
      return false;
    }
    const check: EmbeddedProviderCheck = validateEmbeddedProvider({
      providerId: projection.providerId,
      model: projection.model,
      baseURL: projection.baseURL
    });
    if (!check.ok) {
      return false;
    }
    const release: () => void = await this.lock();
    try {
      const store: preferences.Preferences | null = await this.prefs(context);
      if (store === null) {
        return false;
      }
      const next: EmbeddedProviderRecord = {
        providerId: check.projection.providerId,
        model: check.projection.model,
        baseURL: check.projection.baseURL,
        apiKey: providedKey,
        aiSeed: AI_SEED_MARKER_SETTLED
      };
      return await this.writeProviderRecord(store, next, true);
    } finally {
      release();
    }
  }

  /**
   * A 应用：只读取本地工作副本 `<filesDir>/git-repo/config/nonsecret.json`（非密钥镜像），
   * 先快照/校验，再只覆盖 providerId/model/baseURL 并把 marker 置 `settled`；本机 API Key 必须已存在、
   * 且保持不写不动。镜像缺失/读失败/格式错误/密钥缺失/provider 不支持/校验失败一律 typed 拒绝零写入。
   */
  async applyPcMirror(context: common.UIAbilityContext): Promise<EmbeddedProviderSaveResult> {
    const snapshot: PcMirrorSnapshot = this.readPcMirrorSnapshot(context);
    if (snapshot.status === PC_MIRROR_STATUS_ABSENT) {
      return { ok: false, message: PC_MIRROR_ABSENT_MESSAGE };
    }
    if (snapshot.status === PC_MIRROR_STATUS_READ_FAILED) {
      return { ok: false, message: PC_MIRROR_READ_FAILED_MESSAGE };
    }
    const release: () => void = await this.lock();
    try {
      const store: preferences.Preferences | null = await this.prefs(context);
      let keyPresent: boolean = false;
      if (store !== null) {
        keyPresent = (await this.readString(store, KEY_API_KEY)).length > 0;
      }
      const decision: ProviderImportDecision = decidePcMirrorImport(snapshot, keyPresent);
      if (!decision.ok) {
        return { ok: false, message: decision.text };
      }
      if (store === null) {
        return { ok: false, message: PC_MIRROR_WRITE_FAILED_MESSAGE };
      }
      const next: EmbeddedProviderRecord = {
        providerId: decision.projection.providerId,
        model: decision.projection.model,
        baseURL: decision.projection.baseURL,
        apiKey: '',
        aiSeed: AI_SEED_MARKER_SETTLED
      };
      const applied: boolean = await this.writeProviderRecord(store, next, false);
      if (!applied) {
        return { ok: false, message: PC_MIRROR_WRITE_FAILED_MESSAGE };
      }
      return { ok: true, message: decision.text };
    } finally {
      release();
    }
  }

  /**
   * 只读镜像文件：不存在=absent；>1024 字节=too-large；access/stat/read 任一失败=read-failed。
   * 不使用任何写/删/rename API；路径来自纯模型 `pcMirrorPath`（应用从不写该仓库路径）。
   */
  private readPcMirrorSnapshot(context: common.UIAbilityContext): PcMirrorSnapshot {
    const path: string = pcMirrorPath(context.filesDir);
    let exists: boolean = false;
    try {
      exists = fs.accessSync(path);
    } catch {
      exists = false;
    }
    if (!exists) {
      return { status: PC_MIRROR_STATUS_ABSENT, text: '' };
    }
    try {
      const stat = fs.statSync(path);
      if (stat.size > PC_MIRROR_MAX_BYTES) {
        return { status: PC_MIRROR_STATUS_TOO_LARGE, text: '' };
      }
      const text: string = fs.readTextSync(path);
      return { status: PC_MIRROR_STATUS_TEXT, text: text };
    } catch {
      return { status: PC_MIRROR_STATUS_READ_FAILED, text: '' };
    }
  }

  /** 原样读取一个偏好值（不 trim；读失败返回 null）。快照与回读校验用。 */
  private async readRawValue(store: preferences.Preferences, key: string): Promise<string | null> {
    try {
      const value: preferences.ValueType = await store.get(key, '');
      return typeof value === 'string' ? value : '';
    } catch {
      return null;
    }
  }

  /** 失败回滚：把五个字段写回快照并 flush；尽力而为，失败不改变「本次未成功」的结论。 */
  private async restoreProviderRecord(
    store: preferences.Preferences,
    snapshot: EmbeddedProviderRecord
  ): Promise<void> {
    try {
      await store.put(KEY_PROVIDER_ID, snapshot.providerId);
      await store.put(KEY_MODEL, snapshot.model);
      await store.put(KEY_BASE_URL, snapshot.baseURL);
      await store.put(KEY_API_KEY, snapshot.apiKey);
      await store.put(KEY_AI_SEED, snapshot.aiSeed);
      await store.flush();
    } catch {
      // 回滚尽力而为：不覆盖原始失败结论。
    }
  }

  /**
   * 多字段写入事务（B/A 共用）：
   *   1. 先快照五字段（任一读不到 → 零写入返回 false）；
   *   2. 写 providerId/model/baseURL（+ `replaceKey` 时密钥）+ marker + flush；
   *   3. 回读校验五字段（`replaceKey=false` 时密钥须与快照一致）；
   *   4. 任一 put/flush 失败或回读不一致 → 尽力恢复旧五字段并返回 false（绝不谎报成功）。
   */
  private async writeProviderRecord(
    store: preferences.Preferences,
    next: EmbeddedProviderRecord,
    replaceKey: boolean
  ): Promise<boolean> {
    const prevProviderId: string | null = await this.readRawValue(store, KEY_PROVIDER_ID);
    const prevModel: string | null = await this.readRawValue(store, KEY_MODEL);
    const prevBaseURL: string | null = await this.readRawValue(store, KEY_BASE_URL);
    const prevApiKey: string | null = await this.readRawValue(store, KEY_API_KEY);
    const prevAiSeed: string | null = await this.readRawValue(store, KEY_AI_SEED);
    if (prevProviderId === null || prevModel === null || prevBaseURL === null ||
      prevApiKey === null || prevAiSeed === null) {
      return false;
    }
    const snapshot: EmbeddedProviderRecord = {
      providerId: prevProviderId,
      model: prevModel,
      baseURL: prevBaseURL,
      apiKey: prevApiKey,
      aiSeed: prevAiSeed
    };
    const expectedKey: string = replaceKey ? next.apiKey : prevApiKey;
    let writeFailed: boolean = false;
    try {
      await store.put(KEY_PROVIDER_ID, next.providerId);
      await store.put(KEY_MODEL, next.model);
      await store.put(KEY_BASE_URL, next.baseURL);
      if (replaceKey) {
        await store.put(KEY_API_KEY, next.apiKey);
      }
      await store.put(KEY_AI_SEED, next.aiSeed);
      await store.flush();
    } catch {
      writeFailed = true;
    }
    if (writeFailed) {
      await this.restoreProviderRecord(store, snapshot);
      return false;
    }
    const verifyProviderId: string | null = await this.readRawValue(store, KEY_PROVIDER_ID);
    const verifyModel: string | null = await this.readRawValue(store, KEY_MODEL);
    const verifyBaseURL: string | null = await this.readRawValue(store, KEY_BASE_URL);
    const verifyApiKey: string | null = await this.readRawValue(store, KEY_API_KEY);
    const verifyAiSeed: string | null = await this.readRawValue(store, KEY_AI_SEED);
    const verified: boolean = verifyProviderId === next.providerId &&
      verifyModel === next.model &&
      verifyBaseURL === next.baseURL &&
      verifyApiKey === expectedKey &&
      verifyAiSeed === next.aiSeed;
    if (!verified) {
      await this.restoreProviderRecord(store, snapshot);
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- 宿主启动准备

  /**
   * 宿主启动前准备：按当前配置写/清应用覆盖文件，并返回只含密钥引用名的 env。
   * 只有「校验通过 + 已保存密钥」才写应用覆盖文件并注入 env；否则按未配置清理应用自有覆盖文件
   * （想回退到随包默认模型，不盖住它）。永不抛异常；外来应用覆盖文件只返回 hint，绝不改写。
   * 应用覆盖文件独立于用户手写的 `user-patch.yml`：本方法不读取、不检查、不改写用户 patch。
   */
  async prepareForHost(context: common.UIAbilityContext): Promise<EmbeddedProviderPrepare> {
    const emptyEnv: Record<string, string> = {};
    const config: EmbeddedProviderConfigView = await this.loadConfig(context);
    const draft: EmbeddedProviderDraft = {
      providerId: config.providerId,
      model: config.model,
      baseURL: config.baseURL
    };
    const check: EmbeddedProviderCheck = validateEmbeddedProvider(draft);
    const configured: boolean = isProviderConfigured(check, config.keyPresent);
    const ownership: string = this.ownership(context);
    const action: string = decideOverlayAction(ownership, configured);
    if (action === OVERLAY_ACTION_SKIP) {
      const hint: string = ownership === OVERLAY_OWNERSHIP_FOREIGN ? PROVIDER_OVERLAY_FOREIGN_HINT : '';
      this.lastHint = hint;
      return { env: emptyEnv, hint: hint };
    }
    if (action === OVERLAY_ACTION_CLEAR) {
      this.clearOwnedOverlay(context, ownership);
      this.lastHint = '';
      return { env: emptyEnv, hint: '' };
    }
    // action === write：只把四字段投影交给构建器；密钥不在这条路径上。
    // OpenCode Go 需要会话标识（复用应用侧进程内 UUID v4：稳定跨请求、应用重启换新、
    // 不持久化、不打印；镜像桌面 dsh-opencode-go 插件缺 sessionId 时 randomUUID() 的回落行为；
    // 网关是否接受这种进程内静态 UUID 仅由真机测试验证）；其它源为空串。
    const sessionId: string = check.projection.providerId === OPENCODE_GO_PROVIDER_ID
      ? currentAiSessionId()
      : '';
    // 构建器可能因未来预设表畸形而抛 static 错误：这里必须吞掉，宿主照常启动。
    try {
      const overlay: string = buildProviderOverlayWithSession(check.projection, sessionId);
      if (!this.writeOwnedOverlay(context, overlay, ownership)) {
        this.lastHint = PROVIDER_OVERLAY_WRITE_FAILED_HINT;
        return { env: emptyEnv, hint: this.lastHint };
      }
      const env: Record<string, string> = {};
      if (config.keyPresent) {
        const key: string = await this.readKey(context);
        if (key !== '') {
          env[EMBEDDED_PROVIDER_KEY_ENV] = key;
        }
      }
      this.lastHint = '';
      return { env: env, hint: '' };
    } catch {
      this.lastHint = PROVIDER_OVERLAY_WRITE_FAILED_HINT;
      return { env: emptyEnv, hint: this.lastHint };
    }
  }

  // ---------------------------------------------------------------- 应用覆盖文件 IO

  /** 应用覆盖文件所有权：文件存在才看标记；标记不匹配一律按外来处理（fail-safe）。 */
  private ownership(context: common.UIAbilityContext): string {
    const overlayPath: string = embeddedOverlayPath(context.filesDir);
    const markerPath: string = embeddedProviderMarkerPath(context.filesDir);
    let overlayExists: boolean = false;
    try {
      overlayExists = fs.accessSync(overlayPath);
    } catch {
      overlayExists = false;
    }
    let markerText: string = '';
    try {
      if (fs.accessSync(markerPath)) {
        markerText = fs.readTextSync(markerPath);
      }
    } catch {
      markerText = '';
    }
    return decideOverlayOwnership(overlayExists, markerText);
  }

  /**
   * 写应用自有的覆盖文件：先确保标记（只有覆盖文件由本应用新建/已拥有时才会走到这里），
   * 再把覆盖内容原子写到正式路径。任一步失败返回 false（调用方给 typed 提示）。
   */
  private writeOwnedOverlay(
    context: common.UIAbilityContext,
    overlayText: string,
    ownership: string
  ): boolean {
    const markerPath: string = embeddedProviderMarkerPath(context.filesDir);
    if (ownership !== OVERLAY_OWNERSHIP_OWNED) {
      if (!this.writeTextAtomically(markerPath, EMBEDDED_OVERLAY_MARKER_TEXT)) {
        return false;
      }
    }
    return this.writeTextAtomically(embeddedOverlayPath(context.filesDir), overlayText);
  }

  /** 只清应用自有的覆盖文件与标记；非 owned（含 foreign）一律不动。 */
  private clearOwnedOverlay(context: common.UIAbilityContext, ownership: string): void {
    if (ownership !== OVERLAY_OWNERSHIP_OWNED) {
      return;
    }
    const overlayPath: string = embeddedOverlayPath(context.filesDir);
    const markerPath: string = embeddedProviderMarkerPath(context.filesDir);
    let overlayChecked: boolean = false;
    let overlayExists: boolean = false;
    let overlayRemoved: boolean = false;
    try {
      overlayExists = fs.accessSync(overlayPath);
      overlayChecked = true;
    } catch {
      overlayChecked = false;
    }
    if (!overlayChecked) {
      // 无法确认应用覆盖文件是否已不在：保留标记（保守），避免把仍存在的自有文件误判为外来文件。
      return;
    }
    if (overlayExists) {
      try {
        fs.unlinkSync(overlayPath);
        overlayRemoved = true;
      } catch {
        overlayRemoved = false;
      }
    }
    // 应用覆盖文件仍在（删除失败）时保留标记：否则残留的应用自有覆盖文件会被永久误判为外来文件。
    if (!canRemoveOverlayMarker(overlayExists, overlayRemoved)) {
      return;
    }
    try {
      if (fs.accessSync(markerPath)) {
        fs.unlinkSync(markerPath);
      }
    } catch {
      // 应用覆盖文件已确认不在：标记删除失败只留下孤立标记，下次启动仍按 absent 重建。
    }
  }

  /**
   * 原子写文本：同目录临时文件 → rename；覆盖式 rename 失败时先备份正式文件再重试，
   * 失败时恢复备份。绝不直接截断正式路径，失败也不 unlink 正式文件。
   */
  private writeTextAtomically(path: string, text: string): boolean {
    const tmpPath: string = path + '.tmp';
    let file: fs.File | null = null;
    try {
      file = fs.openSync(tmpPath, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, text);
      fs.closeSync(file);
      file = null;
    } catch {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch {
          // 关句柄失败不覆盖原始结论。
        }
      }
      this.removeQuietly(tmpPath);
      return false;
    }
    try {
      fs.renameSync(tmpPath, path);
      return true;
    } catch {
      const backupPath: string = path + '.bak';
      let hadOriginal: boolean = false;
      try {
        if (fs.accessSync(path)) {
          hadOriginal = true;
          fs.renameSync(path, backupPath);
        }
        fs.renameSync(tmpPath, path);
        return true;
      } catch {
        if (hadOriginal) {
          try {
            fs.renameSync(backupPath, path);
          } catch {
            // 备份恢复失败时保留现场（正式路径可能空缺），不假装写成功。
          }
        }
        this.removeQuietly(tmpPath);
        return false;
      }
    }
  }

  private removeQuietly(path: string): void {
    try {
      fs.unlinkSync(path);
    } catch {
      // 清理自己的临时文件失败不改变结论。
    }
  }
}
