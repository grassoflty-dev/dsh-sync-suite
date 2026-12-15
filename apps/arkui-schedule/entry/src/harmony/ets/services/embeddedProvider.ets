/**
 * 本机 DSH 模型配置服务（b65，HarmonyOS 覆盖层专用）。
 *
 * 设计原文：`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`。三件事，边界都写死：
 *
 * 1. **专用偏好文件**（`ohos_app_provider`）：`providerId / model / baseURL / apiKey`。
 *    与共享 `settingsStore` 的偏好文件、`ScheduleSettings` 信封完全分开；应用自己的 AI 服务不读它。
 *    对外只暴露 `keyPresent` 布尔，**密钥值只在这里内部读取**（`readKey`），绝不进页面状态。
 * 2. **覆盖文件**：`$DSH_HOME/user-patch.yml` = `embeddedOverlayPath(filesDir)`，只由纯模型的
 *    `buildProviderOverlay(projection)` 生成（两行、无密钥）；写入走同目录临时文件 + `rename`，
 *    目标已存在时先备份再顶替（与 `attachmentStore` 的既有口径一致）。旁边有本应用自有的
 *    标记文件 `EMBEDDED_OVERLAY_MARKER_FILE`；**只有标记逐字匹配时才算应用自己的文件**。
 *    外来 `user-patch.yml` 一律不覆盖、不删除，返回 typed hint，宿主照常启动。
 * 3. **宿主启动时的 env**：`prepareForHost(context)` 在 `EmbeddedHost.run()` 里、`ensureDirs` 之后、
 *    `runtime.start` 之前被 await；只有配置有效且密钥已保存时返回
 *    `{ DSH_OHOS_APP_API_KEY: <密钥> }`，否则返回空 env。密钥不写覆盖文件、不进错误、不进日志。
 *
 * 配置无效 / 未配置：`decideOverlayAction` 给出 `clear`，只清**应用自有**的覆盖文件与标记（外来文件
 * 仍是 `skip`）。设置保存不写覆盖文件——下次宿主启动才生效（`node::Start` 每进程一次）。
 */
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo as fs } from '@kit.CoreFileKit';
import {
  EMBEDDED_OVERLAY_MARKER_TEXT,
  EMBEDDED_PROVIDER_KEY_ENV,
  EMBEDDED_PROVIDER_PREFS_NAME,
  OVERLAY_ACTION_CLEAR,
  OVERLAY_ACTION_SKIP,
  OVERLAY_OWNERSHIP_FOREIGN,
  OVERLAY_OWNERSHIP_OWNED,
  PROVIDER_OVERLAY_FOREIGN_HINT,
  PROVIDER_OVERLAY_WRITE_FAILED_HINT,
  buildProviderOverlay,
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
  EmbeddedProviderDraft
} from '../model/embeddedProvider';

const KEY_PROVIDER_ID: string = 'providerId';
const KEY_MODEL: string = 'model';
const KEY_BASE_URL: string = 'baseURL';
const KEY_API_KEY: string = 'apiKey';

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

export class EmbeddedProvider {
  private static readonly instance: EmbeddedProvider = new EmbeddedProvider();

  /** 最近一次启动准备的提示（页面可读；内容永远只是 static 文案）。 */
  private lastHint: string = '';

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

  /**
   * 保存配置（只写专用偏好，不写覆盖文件、不动宿主）。
   * 校验失败返回 typed 原因且零写入；`apiKey` 为空串时保留已保存的密钥；
   * 既没有已存密钥也没有输入新密钥时返回 `请填写 API Key`（不谎报成功）。
   */
  async save(
    context: common.UIAbilityContext,
    input: EmbeddedProviderSaveInput
  ): Promise<EmbeddedProviderSaveResult> {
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
      await store.flush();
      return { ok: true, message: '' };
    } catch {
      return { ok: false, message: '保存本机 DSH 模型配置失败' };
    }
  }

  /** 清除已保存的密钥（只删 key 这一项；provider/model 配置保留）。 */
  async clearKey(context: common.UIAbilityContext): Promise<boolean> {
    const store: preferences.Preferences | null = await this.prefs(context);
    if (store === null) {
      return false;
    }
    try {
      await store.delete(KEY_API_KEY);
      await store.flush();
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------- 宿主启动准备

  /**
   * 宿主启动前准备：按当前配置写/清覆盖文件，并返回只含密钥引用名的 env。
   * 只有「校验通过 + 已保存密钥」才写覆盖文件并注入 env；否则按未配置清理应用自有覆盖文件
   * （想回退到随包默认模型，不盖住它）。永不抛异常；外来覆盖文件只返回 hint，绝不改写。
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
    // 构建器可能因未来预设表畸形而抛 static 错误：这里必须吞掉，宿主照常启动。
    try {
      const overlay: string = buildProviderOverlay(check.projection);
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

  // ---------------------------------------------------------------- 覆盖文件 IO

  /** 覆盖文件所有权：文件存在才看标记；标记不匹配一律按外来处理（fail-safe）。 */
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
      // 无法确认覆盖文件是否已不在：保留标记（保守），避免把仍存在的自有文件误判为外来文件。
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
    // 覆盖文件仍在（删除失败）时保留标记：否则残留的应用自有覆盖文件会被永久误判为外来文件。
    if (!canRemoveOverlayMarker(overlayExists, overlayRemoved)) {
      return;
    }
    try {
      if (fs.accessSync(markerPath)) {
        fs.unlinkSync(markerPath);
      }
    } catch {
      // 覆盖文件已确认不在：标记删除失败只留下孤立标记，下次启动仍按 absent 重建。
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
