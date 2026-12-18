/**
 * b74 / mod-plugin-chat-intent-tools：dots preset 作用域内的两个模型工具。
 *
 * - `chat_intent`：经 `chat.intent` 信箱能力登记异步 create / prompt 意图；
 * - `chat_status`：只读查询已配对电脑与意图写入/回执事实（不轮询、不等待）。
 *
 * 环境门：`DSH_OHOS_MAILBOX` 只在嵌入式宿主进程设置。PC 上 `apply()` 立即返回，
 * 不读取 ctx、不注册任何工具、不做任何 fs I/O；只有嵌入式宿主才注册工具。
 * 工具挂载在 dots preset 的 `plugins` 行里，`ctx.tools.register` 保留接收者，
 * 因此注册落在 preset scope 而非全局（chat / standard 会话结构性看不到）。
 */
import { BRIDGE_UNAVAILABLE_CODE, BRIDGE_UNAVAILABLE_MESSAGE, CHAT_INTENT_CAPABILITY, INTENT_ERROR_FALLBACK, INTENT_ID_PATTERN_TEXT, INTENT_JOURNAL_WARNING, SESSION_ID_PATTERN_TEXT, } from './types.js';
import { isMailboxConfigured, sharedMailbox } from './mailbox.js';
/** 本模块在 dots preset 的 `plugins` 里的行 id（cordis.patch.yml 逐字对应）。 */
export const CHAT_INTENT_TOOLS_ROW_ID = 'chat-intent-tools';
/** 本模块的包内子路径说明符（cordis.patch.yml 的 `name:` 与 package.json exports 键）。 */
export const CHAT_INTENT_TOOLS_MODULE = 'dsh-dots/chat-intent-tools';
/** Cordis 元数据：等宿主 tools 服务就绪后再 apply。 */
export const CHAT_INTENT_TOOLS_INJECT = ['tools'];
export const inject = CHAT_INTENT_TOOLS_INJECT;
/** 模型可见描述（逐字冻结）。 */
export const CHAT_INTENT_DESCRIPTION = '在已授权且已配对的电脑上新建一条 Dots 会话，或向本机（平板）在该电脑上创建的 tab- Dots 会话继续发一条消息。只登记共享仓库里的异步意图，由电脑在同步周期处理；返回 accepted 只表示意图已写入，不代表已送达。';
/** 模型可见描述（逐字冻结）。 */
export const CHAT_STATUS_DESCRIPTION = '查询可用电脑与 Dots 意图的投递状态。不带 intentId 时列出已配对电脑（能否新建 / 能否继续）；带 intentId 时返回是否已写入、是否已收到电脑回执（chat-acks）。没有回执只表示尚未证明送达，不代表失败。';
/** 工具单次执行超时（大于信箱 15s 默认超时，给宿主留出余量）。 */
const TOOL_TIMEOUT_MS = 30_000;
/* -------------------------------------------------------------------------- */
/* 响应校验与清洗（绝不把未知字段/路径/宿主原文透传给模型）                       */
/* -------------------------------------------------------------------------- */
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function bridgeFailure() {
    return {
        ok: false,
        error: { code: BRIDGE_UNAVAILABLE_CODE, message: BRIDGE_UNAVAILABLE_MESSAGE },
    };
}
function isFailure(value) {
    return (isRecord(value) &&
        value.ok === false &&
        isRecord(value.error) &&
        typeof value.error.code === 'string' &&
        typeof value.error.message === 'string');
}
function safeText(value) {
    return value.replace(/[\r\n\t]+/g, ' ').trim();
}
/** 只接受 E_INTENT_* 形式的 typed 码；含斜杠/URL/超长/空白的消息一律换固定兜底文案。 */
function safeErrorMessage(code, rawMessage) {
    const fallback = INTENT_ERROR_FALLBACK[code] ?? '意图请求未受理';
    const singleLine = rawMessage.replace(/\s+/g, ' ').trim();
    if (singleLine === '' || singleLine.length > 240)
        return fallback;
    if (singleLine.includes('/') || singleLine.includes('\\') || singleLine.includes('://'))
        return fallback;
    return singleLine;
}
function normalizeCapabilityResponse(raw) {
    if (!isRecord(raw))
        return bridgeFailure();
    if (raw.ok === false) {
        const error = raw.error;
        if (!isRecord(error))
            return bridgeFailure();
        if (typeof error.code !== 'string' || typeof error.message !== 'string')
            return bridgeFailure();
        if (!/^E_INTENT_[A-Z0-9_]+$/.test(error.code))
            return bridgeFailure();
        return {
            ok: false,
            error: { code: error.code, message: safeErrorMessage(error.code, error.message) },
        };
    }
    if (raw.ok !== true)
        return bridgeFailure();
    return raw;
}
/** 经信箱调用 `chat.intent`；任何传输异常/超时/畸形响应统一折叠为 bridge-unavailable。 */
async function callBridge(mailbox, payload, timeoutMs) {
    let raw;
    try {
        raw =
            timeoutMs === undefined
                ? await mailbox.invoke(CHAT_INTENT_CAPABILITY, payload)
                : await mailbox.invoke(CHAT_INTENT_CAPABILITY, payload, { timeoutMs });
    }
    catch {
        return bridgeFailure();
    }
    return normalizeCapabilityResponse(raw);
}
function sanitizeTargetRef(value) {
    if (!isRecord(value))
        return undefined;
    if (typeof value.instanceId !== 'string' || typeof value.name !== 'string')
        return undefined;
    const instanceId = safeText(value.instanceId);
    const name = safeText(value.name);
    if (instanceId === '' || name === '')
        return undefined;
    return { instanceId, name };
}
function sanitizeTarget(value) {
    if (!isRecord(value))
        return undefined;
    if (typeof value.instanceId !== 'string' ||
        typeof value.name !== 'string' ||
        typeof value.canCreate !== 'boolean' ||
        typeof value.canPrompt !== 'boolean') {
        return undefined;
    }
    const instanceId = safeText(value.instanceId);
    const name = safeText(value.name);
    if (instanceId === '' || name === '')
        return undefined;
    return { instanceId, name, canCreate: value.canCreate, canPrompt: value.canPrompt };
}
const OPTIONAL_STRING_KEYS = ['declarationId', 'promptId', 'sessionId'];
const OPTIONAL_BOOLEAN_KEYS = ['published', 'acked', 'delivered', 'transcribed'];
function copyOptionalFacts(raw, out) {
    for (const key of OPTIONAL_STRING_KEYS) {
        const value = raw[key];
        if (value === undefined)
            continue;
        if (typeof value !== 'string' || value === '')
            return false;
        out[key] = value;
    }
    for (const key of OPTIONAL_BOOLEAN_KEYS) {
        const value = raw[key];
        if (value === undefined)
            continue;
        if (typeof value !== 'boolean')
            return false;
        out[key] = value;
    }
    return true;
}
/** 只透传与应用冻结警告逐字一致的字符串；任何其它值（路径/URL/宿主原文）一律丢弃。 */
function safeJournalWarning(raw) {
    return raw.journalWarning === INTENT_JOURNAL_WARNING ? INTENT_JOURNAL_WARNING : undefined;
}
function sanitizeCreateResult(raw, requestedIntentId, requestedTargetId) {
    if (raw.action !== 'create' || raw.accepted !== true)
        return undefined;
    if (typeof raw.intentId !== 'string' || raw.intentId !== requestedIntentId)
        return undefined;
    const target = sanitizeTargetRef(raw.target);
    if (target === undefined || target.instanceId !== requestedTargetId)
        return undefined;
    if (typeof raw.declarationId !== 'string' || raw.declarationId === '')
        return undefined;
    const out = {
        ok: true,
        action: 'create',
        intentId: raw.intentId,
        target,
        declarationId: raw.declarationId,
        accepted: true,
    };
    const warning = safeJournalWarning(raw);
    if (warning !== undefined)
        out.journalWarning = warning;
    return out;
}
function sanitizePromptResult(raw, requestedIntentId, requestedTargetId, requestedSessionId) {
    if (raw.action !== 'prompt' || raw.accepted !== true)
        return undefined;
    if (typeof raw.intentId !== 'string' || raw.intentId !== requestedIntentId)
        return undefined;
    const target = sanitizeTargetRef(raw.target);
    if (target === undefined || target.instanceId !== requestedTargetId)
        return undefined;
    if (typeof raw.promptId !== 'string' || raw.promptId === '')
        return undefined;
    if (typeof raw.sessionId !== 'string' || raw.sessionId !== requestedSessionId)
        return undefined;
    const out = {
        ok: true,
        action: 'prompt',
        intentId: raw.intentId,
        target,
        promptId: raw.promptId,
        sessionId: raw.sessionId,
        accepted: true,
    };
    const warning = safeJournalWarning(raw);
    if (warning !== undefined)
        out.journalWarning = warning;
    return out;
}
function sanitizeStatusWithId(raw, requestedIntentId) {
    if (raw.action !== 'status' || raw.accepted !== true)
        return undefined;
    if (typeof raw.intentId !== 'string' || raw.intentId !== requestedIntentId)
        return undefined;
    if (raw.intentKind !== 'create' && raw.intentKind !== 'prompt')
        return undefined;
    const target = sanitizeTargetRef(raw.target);
    if (target === undefined)
        return undefined;
    const out = {
        ok: true,
        action: 'status',
        intentId: raw.intentId,
        intentKind: raw.intentKind,
        target,
        accepted: true,
    };
    if (!copyOptionalFacts(raw, out))
        return undefined;
    return out;
}
/** 最近意图条目只保留已知字段的纯白名单副本（未知字段不透出）。 */
function sanitizeRecentItem(raw) {
    if (!isRecord(raw))
        return undefined;
    const out = {};
    let recognized = false;
    if (typeof raw.intentId === 'string' && raw.intentId !== '') {
        out.intentId = raw.intentId;
        recognized = true;
    }
    if (raw.intentKind === 'create' || raw.intentKind === 'prompt') {
        out.intentKind = raw.intentKind;
        recognized = true;
    }
    if (raw.action === 'create' || raw.action === 'prompt' || raw.action === 'status') {
        out.action = raw.action;
        recognized = true;
    }
    const target = sanitizeTargetRef(raw.target);
    if (target !== undefined) {
        out.target = target;
        recognized = true;
    }
    if (typeof raw.accepted === 'boolean') {
        out.accepted = raw.accepted;
        recognized = true;
    }
    for (const key of OPTIONAL_STRING_KEYS) {
        const value = raw[key];
        if (typeof value === 'string' && value !== '') {
            out[key] = value;
            recognized = true;
        }
    }
    for (const key of OPTIONAL_BOOLEAN_KEYS) {
        const value = raw[key];
        if (typeof value === 'boolean') {
            out[key] = value;
            recognized = true;
        }
    }
    return recognized ? out : undefined;
}
function sanitizeStatusTargets(raw) {
    if (raw.action !== 'status')
        return undefined;
    if (!Array.isArray(raw.targets) || !Array.isArray(raw.recent))
        return undefined;
    const targets = [];
    for (const item of raw.targets) {
        const target = sanitizeTarget(item);
        if (target === undefined)
            return undefined;
        targets.push(target);
    }
    const recent = [];
    for (const item of raw.recent) {
        const sanitized = sanitizeRecentItem(item);
        if (sanitized === undefined)
            return undefined;
        recent.push(sanitized);
    }
    return { ok: true, action: 'status', targets, recent };
}
/* -------------------------------------------------------------------------- */
/* 渲染：固定中文文案 + 机器字段（accepted 只代表意图已写入）                      */
/* -------------------------------------------------------------------------- */
function textBlock(text) {
    return [{ type: 'text', text }];
}
function renderIntentFailure(error) {
    return `意图请求未受理：${error.code}\n${error.message}`;
}
function renderStatusFailure(error) {
    return `状态查询未受理：${error.code}\n${error.message}`;
}
function renderIntentValue(value) {
    if (!isRecord(value))
        return renderIntentFailure(bridgeFailure().error);
    if (isFailure(value))
        return renderIntentFailure(value.error);
    const lines = [];
    lines.push(`意图已登记：accepted=${value.accepted === true ? 'true' : 'false'}`);
    if (typeof value.intentId === 'string')
        lines.push(`intentId=${value.intentId}`);
    if (typeof value.action === 'string')
        lines.push(`action=${value.action}`);
    const target = sanitizeTargetRef(value.target);
    if (target !== undefined)
        lines.push(`target=${target.name}（${target.instanceId}）`);
    if (typeof value.declarationId === 'string')
        lines.push(`declarationId=${value.declarationId}`);
    if (typeof value.promptId === 'string')
        lines.push(`promptId=${value.promptId}`);
    if (typeof value.sessionId === 'string')
        lines.push(`sessionId=${value.sessionId}`);
    if (value.journalWarning === INTENT_JOURNAL_WARNING) {
        lines.push(`警告：${INTENT_JOURNAL_WARNING}`);
    }
    lines.push('说明：accepted 只表示意图已写入，不代表已送达。');
    return lines.join('\n');
}
const STATUS_FACT_ORDER = [
    'declarationId',
    'published',
    'promptId',
    'sessionId',
    'acked',
    'delivered',
    'transcribed',
];
function renderStatusValue(value) {
    if (!isRecord(value))
        return renderStatusFailure(bridgeFailure().error);
    if (isFailure(value))
        return renderStatusFailure(value.error);
    const lines = [];
    if (typeof value.intentId === 'string') {
        lines.push('意图状态：');
        lines.push(`intentId=${value.intentId}`);
        if (typeof value.intentKind === 'string')
            lines.push(`intentKind=${value.intentKind}`);
        const target = sanitizeTargetRef(value.target);
        if (target !== undefined)
            lines.push(`target=${target.name}（${target.instanceId}）`);
        if (typeof value.accepted === 'boolean')
            lines.push(`accepted=${value.accepted}`);
        for (const key of STATUS_FACT_ORDER) {
            const fact = value[key];
            if (typeof fact === 'string' || typeof fact === 'boolean')
                lines.push(`${key}=${fact}`);
        }
        lines.push('说明：没有回执只表示尚未证明送达，不代表失败。');
        return lines.join('\n');
    }
    const targets = Array.isArray(value.targets) ? value.targets : [];
    lines.push(`可用电脑（已配对）：${targets.length} 台`);
    if (targets.length === 0)
        lines.push('（没有已配对电脑）');
    for (const item of targets) {
        const target = sanitizeTarget(item);
        if (target === undefined)
            continue;
        lines.push(`- name=${target.name} instanceId=${target.instanceId} canCreate=${target.canCreate} canPrompt=${target.canPrompt}`);
    }
    const recent = Array.isArray(value.recent) ? value.recent : [];
    lines.push(`最近意图：${recent.length} 条`);
    for (const item of recent) {
        if (!isRecord(item))
            continue;
        const parts = [];
        if (typeof item.intentId === 'string')
            parts.push(`intentId=${item.intentId}`);
        if (typeof item.intentKind === 'string')
            parts.push(`intentKind=${item.intentKind}`);
        if (typeof item.action === 'string')
            parts.push(`action=${item.action}`);
        const target = sanitizeTargetRef(item.target);
        if (target !== undefined)
            parts.push(`target=${target.name}（${target.instanceId}）`);
        if (typeof item.accepted === 'boolean')
            parts.push(`accepted=${item.accepted}`);
        for (const key of STATUS_FACT_ORDER) {
            const fact = item[key];
            if (typeof fact === 'string' || typeof fact === 'boolean')
                parts.push(`${key}=${fact}`);
        }
        if (parts.length > 0)
            lines.push(`- ${parts.join(' ')}`);
    }
    lines.push('说明：没有回执只表示尚未证明送达，不代表失败。');
    return lines.join('\n');
}
/* -------------------------------------------------------------------------- */
/* JSON Schema（与 schedule 工具同样补齐 additionalProperties）                   */
/* -------------------------------------------------------------------------- */
function sealToolSchema(node) {
    if (node === null || typeof node !== 'object')
        return node;
    if (Array.isArray(node))
        return node.map((item) => sealToolSchema(item));
    const record = node;
    const sealed = {};
    for (const [key, value] of Object.entries(record)) {
        if (key === 'properties' && isRecord(value)) {
            const properties = {};
            for (const [name, schema] of Object.entries(value)) {
                properties[name] = sealToolSchema(schema);
            }
            sealed.properties = properties;
            continue;
        }
        if (key === 'items') {
            sealed.items = sealToolSchema(value);
            continue;
        }
        sealed[key] = value;
    }
    if (sealed.type === 'object' && sealed.additionalProperties === undefined) {
        sealed.additionalProperties = true;
    }
    return sealed;
}
function sealToolDefinition(definition) {
    return {
        ...definition,
        parameters: sealToolSchema(definition.parameters),
        output: {
            ...definition.output,
            schema: sealToolSchema(definition.output.schema),
        },
    };
}
const TARGET_REF_SCHEMA = {
    type: 'object',
    properties: {
        instanceId: { type: 'string' },
        name: { type: 'string' },
    },
};
const TARGET_SCHEMA = {
    type: 'object',
    properties: {
        instanceId: { type: 'string' },
        name: { type: 'string' },
        canCreate: { type: 'boolean' },
        canPrompt: { type: 'boolean' },
    },
};
const ERROR_SCHEMA = {
    type: 'object',
    properties: {
        code: { type: 'string' },
        message: { type: 'string' },
    },
};
function factsSchema() {
    return {
        type: 'object',
        properties: {
            intentId: { type: 'string' },
            intentKind: { type: 'string' },
            action: { type: 'string' },
            target: TARGET_REF_SCHEMA,
            accepted: { type: 'boolean' },
            declarationId: { type: 'string' },
            published: { type: 'boolean' },
            promptId: { type: 'string' },
            sessionId: { type: 'string' },
            acked: { type: 'boolean' },
            delivered: { type: 'boolean' },
            transcribed: { type: 'boolean' },
        },
    };
}
function chatIntentParameters() {
    return {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: ['create', 'prompt'],
                description: '动作：create 新建一条 Dots 会话；prompt 向本机（平板）在该电脑上创建的 tab- Dots 会话继续发一条消息。',
            },
            targetInstanceId: {
                type: 'string',
                description: '目标电脑的已配对实例 id（inst-...）；可先用 chat_status 查看已配对电脑与权限。',
            },
            intentId: {
                type: 'string',
                pattern: INTENT_ID_PATTERN_TEXT,
                description: '意图幂等键：新生成一个 16 位小写十六进制 id（格式 ci-<16hex>）；重试同一意图时必须复用同一个 intentId，避免重复创建或重复发送。',
            },
            title: {
                type: 'string',
                description: 'create 时使用：新会话标题，单行 1..80 字符。',
            },
            sessionId: {
                type: 'string',
                pattern: SESSION_ID_PATTERN_TEXT,
                description: 'prompt 时使用：本机（平板）在该电脑上创建的 tab- Dots 会话 id（格式 tab-<16hex>）。',
            },
            text: {
                type: 'string',
                description: 'prompt 时使用：要发送的消息正文，1..4000 字符，可含换行，不能包含 NUL 字符。',
            },
        },
        required: ['action', 'targetInstanceId', 'intentId'],
    };
}
function chatStatusParameters() {
    return {
        type: 'object',
        properties: {
            intentId: {
                type: 'string',
                pattern: INTENT_ID_PATTERN_TEXT,
                description: '可选：意图幂等键（格式 ci-<16hex>）。省略时列出已配对电脑与最近意图；提供时返回该意图是否已写入、是否已收到电脑回执。',
            },
        },
    };
}
function chatIntentOutputSchema() {
    return {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            intentId: { type: 'string' },
            target: TARGET_REF_SCHEMA,
            declarationId: { type: 'string' },
            promptId: { type: 'string' },
            sessionId: { type: 'string' },
            accepted: { type: 'boolean' },
            journalWarning: { type: 'string' },
            error: ERROR_SCHEMA,
        },
    };
}
function chatStatusOutputSchema() {
    return {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            intentId: { type: 'string' },
            intentKind: { type: 'string' },
            target: TARGET_REF_SCHEMA,
            accepted: { type: 'boolean' },
            declarationId: { type: 'string' },
            published: { type: 'boolean' },
            promptId: { type: 'string' },
            sessionId: { type: 'string' },
            acked: { type: 'boolean' },
            delivered: { type: 'boolean' },
            transcribed: { type: 'boolean' },
            targets: { type: 'array', items: TARGET_SCHEMA },
            recent: { type: 'array', items: factsSchema() },
            error: ERROR_SCHEMA,
        },
    };
}
/* -------------------------------------------------------------------------- */
/* 工具定义与注册                                                              */
/* -------------------------------------------------------------------------- */
function chatIntentTool(mailbox, timeoutMs) {
    return {
        name: 'chat_intent',
        description: CHAT_INTENT_DESCRIPTION,
        parameters: chatIntentParameters(),
        output: {
            schema: chatIntentOutputSchema(),
            render: (_args, value) => textBlock(renderIntentValue(value)),
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        async execute(rawArgs) {
            const args = isRecord(rawArgs) ? rawArgs : {};
            const action = args.action;
            if (action !== 'create' && action !== 'prompt') {
                return {
                    ok: false,
                    error: { code: 'E_INTENT_BAD_ARGS', message: 'action 必须是 create 或 prompt' },
                };
            }
            const requestedIntentId = typeof args.intentId === 'string' ? args.intentId : '';
            const requestedTargetId = typeof args.targetInstanceId === 'string' ? args.targetInstanceId : '';
            const payload = action === 'create'
                ? {
                    action: 'create',
                    targetInstanceId: args.targetInstanceId,
                    title: args.title,
                    intentId: args.intentId,
                }
                : {
                    action: 'prompt',
                    targetInstanceId: args.targetInstanceId,
                    sessionId: args.sessionId,
                    text: args.text,
                    intentId: args.intentId,
                };
            const raw = await callBridge(mailbox, payload, timeoutMs);
            if (isFailure(raw))
                return raw;
            if (action === 'create') {
                return sanitizeCreateResult(raw, requestedIntentId, requestedTargetId) ?? bridgeFailure();
            }
            const requestedSessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
            return sanitizePromptResult(raw, requestedIntentId, requestedTargetId, requestedSessionId) ?? bridgeFailure();
        },
    };
}
function chatStatusTool(mailbox, timeoutMs) {
    return {
        name: 'chat_status',
        description: CHAT_STATUS_DESCRIPTION,
        parameters: chatStatusParameters(),
        output: {
            schema: chatStatusOutputSchema(),
            render: (_args, value) => textBlock(renderStatusValue(value)),
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        async execute(rawArgs) {
            const args = isRecord(rawArgs) ? rawArgs : {};
            const payload = { action: 'status' };
            if (args.intentId !== undefined)
                payload.intentId = args.intentId;
            const raw = await callBridge(mailbox, payload, timeoutMs);
            if (isFailure(raw))
                return raw;
            if (args.intentId !== undefined) {
                const requestedIntentId = typeof args.intentId === 'string' ? args.intentId : '';
                return sanitizeStatusWithId(raw, requestedIntentId) ?? bridgeFailure();
            }
            return sanitizeStatusTargets(raw) ?? bridgeFailure();
        },
    };
}
/** 构建两个工具的原始定义（已补齐 schema，纯函数、无 I/O）。 */
export function buildChatIntentTools(options = {}) {
    const mailbox = options.mailbox ?? sharedMailbox;
    const timeoutMs = options.timeoutMs;
    return [
        chatIntentTool(mailbox, timeoutMs),
        chatStatusTool(mailbox, timeoutMs),
    ].map(sealToolDefinition);
}
/**
 * 在传入 ctx 的 tools 服务上注册两个工具（dots preset scope）。
 * 环境缺失时什么都不做（零消费、零注册）；环境存在时逐个用 `ctx.tools.register`
 * 并保留接收者，disposer 交给 `ctx.effect` 随 preset 行卸载。
 */
export function registerChatIntentTools(ctx, options = {}) {
    if (!isMailboxConfigured())
        return [];
    const host = ctx !== null && typeof ctx === 'object' ? ctx : undefined;
    let tools;
    try {
        tools = host?.tools;
    }
    catch {
        tools = undefined;
    }
    if (tools === undefined || tools === null || typeof tools.register !== 'function') {
        throw new Error('宿主没有可用的 tools 服务，无法注册 chat.intent 工具');
    }
    const names = [];
    for (const tool of buildChatIntentTools(options)) {
        // 必须保留 ctx.tools 接收者：宿主靠这次方法调用把注册 trace 到本行 preset scope。
        const dispose = tools.register(tool);
        if (host !== undefined && typeof host.effect === 'function') {
            host.effect(() => (typeof dispose === 'function' ? dispose : () => undefined), `dsh-dots: tool ${tool.name}`);
        }
        names.push(tool.name);
    }
    return names;
}
/** Cordis 函数插件入口（dots preset 的 `plugins` 行加载本模块）。PC 上立即返回。 */
export function apply(ctx) {
    if (!isMailboxConfigured())
        return;
    registerChatIntentTools(ctx);
}
