/**
 * 本机 DSH 模型配置（provider + API Key）的纯模型（零 SDK import，Node 可直接跑）。
 *
 * 设计原文：`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`。职责边界：
 * - **只做纯决策**：预设定源 → baseURL/model 校验、应用覆盖文件三行 JSON 的构建、应用覆盖文件所有权/动作判定、
 *   状态文案、密钥归一化。不读盘、不读偏好、不碰 env、不引 SDK。
 * - **构建器只收投影** `{providerId, model, baseURL, label}`：密钥**不是**参数，也永远不会被序列化。
 *   覆盖文件可以携带**非密钥**请求头：OpenCode Go 路由额外写
 *   `headers['x-opencode-session'] = <会话标识>`（值由调用方提供，纯模型只校验可打印 ASCII；
 *   不是凭据、不进日志）；其它源不写 `headers`。密钥仍然只走环境变量引用名。
 * - 应用覆盖文件 `$DSH_HOME/ohos-app-provider.patch.yml` 由应用独占，和用户手写的
 *   `$DSH_HOME/user-patch.yml` 是两个文件；本模块只判定应用覆盖文件的 `absent / owned / foreign`
 *   与 `write / clear / skip`，服务据此写、清或原样保留，永不读写用户的 `user-patch.yml`。
 *   `host.js` 按 argv 顺序加载 `--patch`：用户 patch 在前、应用覆盖文件在后，因此应用配置可生效。
 * - DSH 路由 id 恒为 `ohos-app`，密钥引用名恒为 `DSH_OHOS_APP_API_KEY`，与应用的「AI 源预设 id」
 *   （deepseek / opencode-go / codex / openrouter / custom）是两套不同的命名空间。
 */
import {
  AI_PROVIDERS,
  CUSTOM_PROVIDER_ID,
  findProvider,
  isValidBaseURL,
  normalizeBaseURL
} from './aiProvider';
import type { AiProviderPreset } from './aiProvider';
import { AI_SESSION_HEADER } from './aiRequest';

/** 应用在 DSH `llm-pi-ai` 里声明的固定路由 id。 */
export const EMBEDDED_APP_PROVIDER_ROUTE: string = 'ohos-app';
/** 注入 `NodeRuntimeOptions.env` 的唯一密钥引用名（覆盖文件只写引用名，不写值）。 */
export const EMBEDDED_PROVIDER_KEY_ENV: string = 'DSH_OHOS_APP_API_KEY';
/**
 * 唯一需要会话请求头的源（`AI_PROVIDERS` 里的 OpenCode Go）。
 *
 * 桌面 DSH 的 `dsh-opencode-go` 插件会在每次请求上注入 `x-opencode-session`；内嵌宿主没有该插件，
 * 只能把同一头写进本应用的 `llm-pi-ai` provider profile（`headers` 字典，随包 payload 已支持）。
 * 覆盖层是静态配置，读不到 DSH 自己的会话 id，因此用应用进程内 UUID v4（镜像桌面插件
 * 「缺 sessionId 时 randomUUID()」的回落语义）；网关是否接受这种进程内静态 UUID 只由真机测试验证。
 */
export const OPENCODE_GO_PROVIDER_ID: string = 'opencode-go';
/** 覆盖文件里 OpenCode Go 路由携带的会话请求头名（与应用侧 AI 请求同一常量，只在 aiRequest 定义）。 */
export const EMBEDDED_PROVIDER_SESSION_HEADER: string = AI_SESSION_HEADER;
/** OpenCode Go 路由缺少/带非法会话标识时的 static 错误句（不截图、不写密钥）。 */
export const PROVIDER_SESSION_INVALID_MESSAGE: string = 'OpenCode Go 会话标识必须是可打印 ASCII 且有值';
/** `$DSH_HOME` 在应用沙箱里的相对目录名（与 embeddedHost 的 `dshHome()` 同值）。 */
export const EMBEDDED_OVERLAY_DIR: string = 'dsh-home';
/** 应用独占的 DSH 覆盖文件（`host.js` 以 `--patch` 加载，排在用户 `user-patch.yml` 之后）。 */
export const EMBEDDED_OVERLAY_FILE: string = 'ohos-app-provider.patch.yml';
/** 应用自有的覆盖文件标记：只有「覆盖文件存在且标记逐字匹配」才算应用自己的文件。 */
export const EMBEDDED_OVERLAY_MARKER_FILE: string = '.ohos-app-provider-overlay.marker';
export const EMBEDDED_OVERLAY_MARKER_TEXT: string = 'dsh-ohos-app-provider-overlay-v1';
/** 本机 DSH 模型配置的专用偏好文件名（与 settingsStore 的偏好文件不是同一个）。 */
export const EMBEDDED_PROVIDER_PREFS_NAME: string = 'ohos_app_provider';
/** `llm-pi-ai` 的协议（预设源全部是 OpenAI 兼容 API Key 模式）。 */
export const EMBEDDED_PROVIDER_PROTOCOL: string = 'openai-completions';
/**
 * 内嵌宿主里上游「模型设置」页/区域的 cordis 插件行 id（应用覆盖文件第三行把它禁用）。
 *
 * 行名来自随包 rc.3 payload 的 `dsh/node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml`
 * 第 335–336 行：`ui-settings-models` = `@deepseek-ai/dsh-client-ui-settings-models`。
 * 应用覆盖文件只由内嵌 `host.js` 以 `--patch` 加载，PC 上直接运行的 DSH 不读它，因此只影响
 * 内嵌宿主：上游 Models 设置页（含其引导对话框）不再出现，`本机 DSH 模型` 仍是平板唯一的模型编辑入口。
 * 设备上是否真的隐藏干净（页面与引导对话框均不出现）尚无真机观察（unverified until smoke）。
 */
export const EMBEDDED_MODELS_UI_ROW_ID: string = 'ui-settings-models';

/** 设置行摘要（只允许这两句）。 */
export const PROVIDER_STATUS_CONFIGURED: string = '已配置';
export const PROVIDER_STATUS_UNCONFIGURED: string = '未配置';
/** 生效边界句（页面逐字显示）。 */
export const PROVIDER_BOUNDARY_TEXT: string = '修改后下次启动本机 DSH 生效';
/** 宿主已在本进程启动时的补充提示（`node::Start` 每进程只能一次）。 */
export const PROVIDER_REOPEN_TEXT: string = '本机 DSH 已在本进程内启动：修改后需退出应用并重新打开';
/** 已保存密钥的占位符（页面只显示 presence，不回填密钥）。 */
export const PROVIDER_KEY_PLACEHOLDER: string = '已保存（不显示）';
/** 保存时既没有已存密钥也没输入新密钥的拒绝原因（static，不含密钥）。 */
export const PROVIDER_KEY_REQUIRED_MESSAGE: string = '请填写 API Key';
/** 密钥含换行时的拒绝原因（env 换行会被桥丢弃并告警）。 */
export const PROVIDER_KEY_NEWLINE_MESSAGE: string = 'API Key 不能包含换行';
/** 外来应用覆盖文件的 typed 提示（不覆盖、宿主照常启动）。 */
export const PROVIDER_OVERLAY_FOREIGN_HINT: string =
  '检测到现有的 ohos-app-provider.patch.yml 不是本应用写入的，已保留原文件不覆盖；本机 DSH 仍可启动';
/** 覆盖文件写入失败时的 typed 提示（本次启动不加载应用配置）。 */
export const PROVIDER_OVERLAY_WRITE_FAILED_HINT: string =
  '本机 DSH 模型配置没有写入成功，本次启动不加载该配置';

/** 覆盖文件所有权。 */
export const OVERLAY_OWNERSHIP_ABSENT: string = 'absent';
export const OVERLAY_OWNERSHIP_OWNED: string = 'owned';
export const OVERLAY_OWNERSHIP_FOREIGN: string = 'foreign';
/** 所有权 + 配置状态 → 动作。 */
export const OVERLAY_ACTION_WRITE: string = 'write';
export const OVERLAY_ACTION_CLEAR: string = 'clear';
export const OVERLAY_ACTION_SKIP: string = 'skip';

/** 用户表单里的草稿（不含密钥：密钥只存专用偏好，不进构建器）。 */
export interface EmbeddedProviderDraft {
  providerId: string;
  model: string;
  baseURL: string;
}

/** 覆盖文件构建器唯一接受的投影：四字段，没有密钥。 */
export interface EmbeddedProviderProjection {
  providerId: string;
  model: string;
  baseURL: string;
  label: string;
}

/** 校验结果（`message` 是 static 中文原因；`projection` 在失败时为空投影）。 */
export interface EmbeddedProviderCheck {
  ok: boolean;
  message: string;
  projection: EmbeddedProviderProjection;
}

interface OverlayModel {
  id: string;
  name: string;
}

interface OverlayProvider {
  displayName: string;
  api: string;
  baseURL: string;
  apiKeyEnv: string;
  models: OverlayModel[];
  /** 仅 OpenCode Go 路由写会话头；值不是凭据，由调用方按进程生成。 */
  headers?: Record<string, string>;
}

interface OverlayLlmConfig {
  providers: Record<string, OverlayProvider>;
}

interface OverlayLlmRow {
  id: string;
  config: OverlayLlmConfig;
}

interface OverlayDefaultConfig {
  provider: string;
  model: string;
}

interface OverlayDefaultRow {
  id: string;
  config: OverlayDefaultConfig;
}

/** 仅按 id 停用一行（第三行：隐藏上游 Models 设置 UI）。 */
interface OverlayDisabledRow {
  id: string;
  disabled: boolean;
}

function emptyProjection(): EmbeddedProviderProjection {
  return { providerId: '', model: '', baseURL: '', label: '' };
}

function reject(message: string): EmbeddedProviderCheck {
  return { ok: false, message: message, projection: emptyProjection() };
}

/** 已知预设 id（未知一律空串；不让 findProvider 的未知回落悄悄放过覆盖文件里的 id）。 */
function knownProviderId(raw: string): string {
  const text: string = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  for (const preset of AI_PROVIDERS) {
    if (preset.id === text) {
      return preset.id;
    }
  }
  return '';
}

/** 模型 id 的原因（空串 = 合格）；非空一律保留，不在预设模型白名单里也可以。 */
function modelProblem(raw: string): string {
  const model: string = typeof raw === 'string' ? raw.trim() : '';
  if (model.length === 0) {
    return '模型 id 不能为空';
  }
  if (/\s/.test(model)) {
    return '模型 id 不能包含空白字符';
  }
  return '';
}

function authorityOf(url: string): string {
  const schemeAt: number = url.indexOf('://');
  const after: string = schemeAt >= 0 ? url.slice(schemeAt + 3) : url;
  let end: number = after.length;
  for (const marker of ['/', '?', '#']) {
    const at: number = after.indexOf(marker);
    if (at >= 0 && at < end) {
      end = at;
    }
  }
  return after.slice(0, end);
}

/** 接口地址的原因（空串 = 合格）：已有归一化 + 拒绝 userinfo / query / fragment。 */
function baseURLProblem(raw: string): string {
  const text: string = typeof raw === 'string' ? raw.trim() : '';
  const normalized: string = normalizeBaseURL(text);
  if (normalized.length === 0 || !isValidBaseURL(normalized)) {
    return '接口地址格式不正确：需要 http:// 或 https:// 开头的地址';
  }
  if (normalized.indexOf('?') >= 0 || normalized.indexOf('#') >= 0 ||
    authorityOf(normalized).indexOf('@') >= 0) {
    return '接口地址不能包含账号信息、查询参数或片段';
  }
  return '';
}

/**
 * 校验一份草稿并产出投影。
 *
 * - 预设源：baseURL 一律取预设表（页面不展示、用户不能改；只有 `custom` 才用草稿里的地址）；
 * - 自定义源：用 `normalizeBaseURL` 归一，拒绝空 / 非 http(s) / userinfo / query / fragment；
 * - 模型 id：非空、无空白；未知 provider id 直接拒绝（不回落默认源）。
 */
export function validateEmbeddedProvider(draft: EmbeddedProviderDraft): EmbeddedProviderCheck {
  const providerId: string = knownProviderId(draft.providerId);
  if (providerId === '') {
    return reject('未识别的 AI 源：请重新选择');
  }
  const problem: string = modelProblem(draft.model);
  if (problem !== '') {
    return reject(problem);
  }
  const preset: AiProviderPreset = findProvider(providerId);
  let baseURL: string = preset.baseURL;
  if (providerId === CUSTOM_PROVIDER_ID) {
    const rawBase: string = typeof draft.baseURL === 'string' ? draft.baseURL : '';
    const baseProblem: string = baseURLProblem(rawBase);
    if (baseProblem !== '') {
      return reject(baseProblem);
    }
    baseURL = normalizeBaseURL(rawBase);
  }
  const projection: EmbeddedProviderProjection = {
    providerId: providerId,
    model: draft.model.trim(),
    baseURL: baseURL,
    label: preset.label
  };
  return { ok: true, message: '', projection: projection };
}

/** 构建器自己的校验：投影必须是校验过的形状，预设源的地址不得被换掉。 */
function projectionProblem(projection: EmbeddedProviderProjection): string {
  const providerId: string = knownProviderId(projection.providerId);
  if (providerId === '') {
    return '未识别的 AI 源：请重新选择';
  }
  const problem: string = modelProblem(projection.model);
  if (problem !== '') {
    return problem;
  }
  const label: string = typeof projection.label === 'string' ? projection.label.trim() : '';
  if (label.length === 0) {
    return '显示名不能为空';
  }
  const baseProblem: string = baseURLProblem(projection.baseURL);
  if (baseProblem !== '') {
    return baseProblem;
  }
  if (providerId !== CUSTOM_PROVIDER_ID &&
    normalizeBaseURL(projection.baseURL) !== findProvider(providerId).baseURL) {
    return '非自定义 AI 源必须使用预设接口地址';
  }
  return '';
}

function indentJson(json: string): string {
  const lines: string[] = json.split('\n');
  const out: string[] = [];
  for (const line of lines) {
    out.push('  ' + line);
  }
  return out.join('\n');
}

/**
 * 会话标识校验（空串 = 合格）：非空、可打印 ASCII、不含空白/控制字符。
 *
 * 覆盖文件的 `headers` 只允许单行值；空白或非 ASCII 一律拒绝（fail-closed，由调用方给出 static 错误）。
 * 该值不是凭据：它只用于网关路由 / prompt cache 归属，不落盘、不进日志。
 */
function sessionIdProblem(raw: string): string {
  const text: string = typeof raw === 'string' ? raw : '';
  if (text.length === 0) {
    return PROVIDER_SESSION_INVALID_MESSAGE;
  }
  if (!/^[\x21-\x7E]+$/.test(text)) {
    return PROVIDER_SESSION_INVALID_MESSAGE;
  }
  return '';
}

/**
 * 构建 `$DSH_HOME/ohos-app-provider.patch.yml` 的内容（合法 JSON，对 YAML 加载器 valid）。
 * `host.js` 把它排在用户 `$DSH_HOME/user-patch.yml` 之后加载，应用路由/默认模型覆盖用户层；
 * 该文件只由内嵌宿主加载，PC 上的 DSH 不读它。
 *
 * 恰好三行：`llm-pi-ai`（唯一路由 `ohos-app` + 一个模型）、`agent-default-model` 指向同一路由/模型，
 * 以及 `{ id: 'ui-settings-models', disabled: true }` —— 停用上游 web-app 的 Models 设置页/区域
 * （含其引导对话框）；该行 id 存在于随包 rc.3 payload 的 `dsh-web-app/cordis.patch.yml`（第 335–336 行），
 * 让 `本机 DSH 模型` 成为内嵌宿主里唯一的模型编辑入口。设备渲染效果尚待真机 smoke（unverified）。
 * 参数只有四字段投影；**没有密钥参数**，输出里也不会有密钥字段。校验失败抛 static 中文错误。
 *
 * OpenCode Go 路由需要会话标识，请用 `buildProviderOverlayWithSession`；本函数不带会话标识，
 * 遇到 `opencode-go` 会 fail-closed（抛 static 错误），不会编造一个假会话。
 */
export function buildProviderOverlay(projection: EmbeddedProviderProjection): string {
  return buildProviderOverlayWithSession(projection, '');
}

/**
 * 构建覆盖文件（带会话标识参数）。
 *
 * - 只有 `providerId === 'opencode-go'` 才写 `headers: { 'x-opencode-session': sessionId }`；
 *   其它源的覆盖文件形状与旧版逐字节一致（没有 `headers` 字段）。
 * - 会话标识必须是可打印 ASCII（不含空白）；为空/非法一律抛 static 错误（fail-closed）。
 * - 仍然恰好三行，第三行只按 id 停用上游 `ui-settings-models`；仍然没有密钥参数/密钥字段
 *   （密钥只走 `apiKeyEnv` 引用名）。
 */
export function buildProviderOverlayWithSession(
  projection: EmbeddedProviderProjection,
  sessionId: string
): string {
  const problem: string = projectionProblem(projection);
  if (problem !== '') {
    throw new Error(problem);
  }
  const providerId: string = knownProviderId(projection.providerId);
  const model: string = projection.model.trim();
  const baseURL: string = normalizeBaseURL(projection.baseURL);
  const modelEntry: OverlayModel = { id: model, name: model };
  const route: OverlayProvider = {
    displayName: projection.label.trim(),
    api: EMBEDDED_PROVIDER_PROTOCOL,
    baseURL: baseURL,
    apiKeyEnv: EMBEDDED_PROVIDER_KEY_ENV,
    models: [modelEntry]
  };
  if (providerId === OPENCODE_GO_PROVIDER_ID) {
    const sessionProblem: string = sessionIdProblem(sessionId);
    if (sessionProblem !== '') {
      throw new Error(sessionProblem);
    }
    const headers: Record<string, string> = {};
    headers[EMBEDDED_PROVIDER_SESSION_HEADER] = sessionId;
    route.headers = headers;
  }
  const providers: Record<string, OverlayProvider> = {};
  providers[EMBEDDED_APP_PROVIDER_ROUTE] = route;
  const llmRow: OverlayLlmRow = {
    id: 'llm-pi-ai',
    config: { providers: providers }
  };
  const defaultRow: OverlayDefaultRow = {
    id: 'agent-default-model',
    config: { provider: EMBEDDED_APP_PROVIDER_ROUTE, model: model }
  };
  const modelsUiRow: OverlayDisabledRow = {
    id: EMBEDDED_MODELS_UI_ROW_ID,
    disabled: true
  };
  return `[\n${indentJson(JSON.stringify(llmRow, null, 2))},\n` +
    `${indentJson(JSON.stringify(defaultRow, null, 2))},\n` +
    `${indentJson(JSON.stringify(modelsUiRow, null, 2))}\n]\n`;
}

/**
 * 应用覆盖文件所有权判定。
 *
 * 只有「覆盖文件存在且标记内容逐字（trim 后）匹配」才算应用自己的文件；文件不存在 = absent
 * （即使有孤立标记也能重建）；其余（手写文件、被改过的标记、读不到标记）一律 foreign。
 */
export function decideOverlayOwnership(overlayExists: boolean, markerText: string): string {
  if (!overlayExists) {
    return OVERLAY_OWNERSHIP_ABSENT;
  }
  const marker: string = typeof markerText === 'string' ? markerText.trim() : '';
  return marker === EMBEDDED_OVERLAY_MARKER_TEXT ? OVERLAY_OWNERSHIP_OWNED : OVERLAY_OWNERSHIP_FOREIGN;
}

/**
 * 所有权 + 配置是否有效 → 动作。foreign 一律 skip（不写、不删）；未配置只清应用自有的覆盖文件。
 */
export function decideOverlayAction(ownership: string, configured: boolean): string {
  if (ownership === OVERLAY_OWNERSHIP_FOREIGN) {
    return OVERLAY_ACTION_SKIP;
  }
  if (configured) {
    return OVERLAY_ACTION_WRITE;
  }
  return OVERLAY_ACTION_CLEAR;
}

/** 设置行摘要 / 页面状态文案（只允许「已配置」「未配置」）。 */
export function providerStatusLabel(configured: boolean): string {
  return configured ? PROVIDER_STATUS_CONFIGURED : PROVIDER_STATUS_UNCONFIGURED;
}

/**
 * 「已配置」判据：provider/model 校验通过 **且** 已保存密钥。
 *
 * 只有 provider/model 没有密钥时，pi-ai 路由解析不到凭据、模型菜单为空；若此时仍写覆盖文件，
 * 应用覆盖会盖住随包默认的 `agent-default-model`，形成「路由无凭据」的死路。所以密钥存在
 * 是写覆盖文件与显示已配置的必要条件。
 */
export function isProviderConfigured(check: EmbeddedProviderCheck, keyPresent: boolean): boolean {
  return check.ok && keyPresent;
}

/** 密钥归一：去首尾空白；含换行一律空串（env 值含换行会被桥丢弃并告警）。 */
export function normalizeProviderKey(raw: string): string {
  const text: string = typeof raw === 'string' ? raw.trim() : '';
  if (text.indexOf('\n') >= 0 || text.indexOf('\r') >= 0) {
    return '';
  }
  return text;
}

/**
 * 保存输入里的密钥是否可接受（空串 = 可保存；否则是 static 中文原因）。
 *
 * - 输入含换行 → 拒绝；
 * - 输入为空且目前没有已存密钥 → 拒绝（不能把应用留在「显示未配置但保存成功」的含混状态）；
 * - 输入为空但已有密钥 → 空串：保留已存密钥。
 */
export function saveKeyProblem(rawKey: string, keyPresent: boolean): string {
  const raw: string = typeof rawKey === 'string' ? rawKey : '';
  const typed: string = normalizeProviderKey(raw);
  if (raw.trim().length > 0 && typed === '') {
    return PROVIDER_KEY_NEWLINE_MESSAGE;
  }
  if (typed === '' && !keyPresent) {
    return PROVIDER_KEY_REQUIRED_MESSAGE;
  }
  return '';
}

/**
 * 清理应用自有覆盖文件后是否允许删除标记。
 *
 * 只有覆盖文件本来就不存在（absent），或本次确认删除成功，才可以删标记；覆盖文件仍存在
 * （unlink 失败）时必须保留标记，否则残留的应用自有覆盖文件会被 `decideOverlayOwnership`
 * 永久误判为外来文件。
 */
export function canRemoveOverlayMarker(overlayExistsBefore: boolean, overlayRemoved: boolean): boolean {
  if (!overlayExistsBefore) {
    return true;
  }
  return overlayRemoved;
}

/** `$DSH_HOME/ohos-app-provider.patch.yml` 的绝对路径（`filesDir` 由调用方给）。 */
export function embeddedOverlayPath(filesDir: string): string {
  return `${filesDir}/${EMBEDDED_OVERLAY_DIR}/${EMBEDDED_OVERLAY_FILE}`;
}

/** 覆盖文件应用自有标记的绝对路径。 */
export function embeddedProviderMarkerPath(filesDir: string): string {
  return `${filesDir}/${EMBEDDED_OVERLAY_DIR}/${EMBEDDED_OVERLAY_MARKER_FILE}`;
}
