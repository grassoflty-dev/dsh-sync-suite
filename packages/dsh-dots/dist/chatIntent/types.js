/**
 * b74 / mod-plugin-chat-intent-tools：`chat.intent` 能力契约与聊天意图工具的类型/常量。
 *
 * 本模块纯声明、零 I/O。插件侧只经文件信箱调用嵌入式宿主注册的 `chat.intent`
 * 能力；所有校验、授权与写入由平板应用负责，插件绝不接触共享仓库路径。
 */
/** 宿主能力名（冻结契约；应用侧注册同名 capability）。 */
export const CHAT_INTENT_CAPABILITY = 'chat.intent';
/** 意图幂等键格式：`ci-` + 16 位小写十六进制。 */
export const INTENT_ID_PATTERN_TEXT = '^ci-[0-9a-f]{16}$';
/** 目标会话格式：`tab-` + 16 位小写十六进制。 */
export const SESSION_ID_PATTERN_TEXT = '^tab-[0-9a-f]{16}$';
/** 与上面字符串逐字一致的校验正则（不带 g，避免 lastIndex 翻转）。 */
export const INTENT_ID_PATTERN = /^ci-[0-9a-f]{16}$/;
export const INTENT_SESSION_ID_PATTERN = /^tab-[0-9a-f]{16}$/;
/** 桥不可用时的固定错误码与固定中文消息（不得把宿主原始路径/提示透出）。 */
export const BRIDGE_UNAVAILABLE_CODE = 'E_INTENT_BRIDGE_UNAVAILABLE';
export const BRIDGE_UNAVAILABLE_MESSAGE = '本机 DSH 与平板应用桥当前不可用';
/**
 * 应用侧 `chat.intent` 的非致命日志警告（冻结定值）。
 * 必须与应用 `entry/src/main/ets/model/chatIntent.ts` 的 `INTENT_JOURNAL_WARNING` 逐字一致；
 * 插件只透传与它完全相等的字符串，且由守卫测试核对 app 源码。
 */
export const INTENT_JOURNAL_WARNING = '意图已写入，但本机幂等记录没有写成；重试同一请求可能再写一次';
/**
 * 能力级失败码的兜底中文文案：仅当应用返回的 message 缺失、为空或含路径/URL 等
 * 不可安全展示内容时使用，绝不把宿主原始文本或路径带到模型面前。
 */
export const INTENT_ERROR_FALLBACK = {
    E_INTENT_BAD_ARGS: '意图参数无效',
    E_INTENT_TARGET_UNKNOWN: '目标电脑不存在',
    E_INTENT_TARGET_NOT_PAIRED: '目标电脑尚未配对',
    E_INTENT_NOT_GRANTED: '目标电脑未授权该操作',
    E_INTENT_SESSION_UNKNOWN: '目标会话不存在',
    E_INTENT_SESSION_NOT_DOTS: '目标会话不是 Dots 会话',
    E_INTENT_ID_REUSED: '同一个 intentId 被用于不同的意图内容',
    E_INTENT_JOURNAL_UNAVAILABLE: '意图记录暂时不可读',
    E_INTENT_BUSY: '应用正忙，请稍后重试',
    E_INTENT_WRITE_FAILED: '写入意图失败',
    E_INTENT_BRIDGE_UNAVAILABLE: BRIDGE_UNAVAILABLE_MESSAGE,
};
/** 信箱层抛出的结构化桥不可用错误（不外泄路径/宿主原文）。 */
export class IntentBridgeError extends Error {
    code = BRIDGE_UNAVAILABLE_CODE;
    reason;
    constructor(reason, message) {
        super(message);
        this.name = 'IntentBridgeError';
        this.reason = reason;
    }
}
