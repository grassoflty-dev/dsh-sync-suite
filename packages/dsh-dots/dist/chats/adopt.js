/**
 * 会话声明的**采纳相位**（b40 / mod-chat-declaration）：无条件采纳共享仓库里的声明文件。
 *
 * 与 b35 的请求/回执握手的根本区别：这里没有"征求电脑同意"这一步。平板把一条事实写进
 * `chat-declarations/<id>.json`（`./declarations.ts`），电脑下一次周期就按 id 建会话；
 * **相位不写任何文件**（没有回执、没有判决、没有 TTL、没有每轮配额）。
 *
 * 为什么幂等（三条互相独立、按顺序生效）：
 *  1. **我们自己的检查**：本机已有该 id 的会话 ⇒ `skipped`。覆盖正常重试与
 *     "已采纳但导出器还没发布"这两种情况；`chats/index.jsonl` 已有该 id 的行、
 *     或 `chats/<id>/session.jsonl` 已存在时同样跳过（已发布的事实不能被一个空转写覆盖）。
 *  2. **宿主复用**：竞态重试（或崩溃后导出前的重试）传同一个 `sessionId`，宿主会复用那个
 *     还没开始的空会话，而不是再建一个。宿主契约的完整条件（`dsh-api-session-controller/README.md:50`，
 *     原文较长，这里按条件转述、不逐字引用）：命名会话**只在它仍是空白（未开始任何一轮）**、
 *     **且 cwd 与请求一致**、且没有被别人写过时才被复用；已经开始、cwd 不同、或被另一个 owner
 *     写过的命名会话保持原样，宿主改为新建一个会话。我们**不传 cwd**（见 `adoptOne()` 的注释），
 *     因此复用发生在宿主的 `defaultCwd` 上——这也是"重试同一 id 不会多出一个会话"的全部依据。
 *  3. **响应复核**：`create` 返回的是**真正被用上的**会话。若 id 与声明不同（命名会话已经开始、
 *     或别人写过），**绝不 rename**，报 `E_SESSION_ID_TAKEN`；若宿主回报了 `agentPreset` 且与
 *     `presetOfKind(kind)` 不同，同样**绝不 rename**，报 `E_SESSION_PRESET_MISMATCH`：
 *     宁可让这条声明保持未完成，也绝不把标题挂到错的会话上。
 *
 * 每进程一次的**按 id 闩**（`ports.latch`）：**确定性**的按 id 原因（`E_SESSION_ID_*`、
 * `E_SESSION_PRESET_MISMATCH`、内容确实坏掉的 `E_DECLARATION_INVALID`）在同一进程里只尝试一次——
 * 否则一条坏声明会每 5 分钟撞一次宿主。**读取失败不入闩也不落码**：一次没读到不是关于内容的
 * 证据（评审 F-P2-1），文件留到下一轮。闩只存内存、不落盘，重启即清；成功采纳没有上限。
 *
 * `run()` **永不抛**：读目录失败 / 读取瞬时失败 / 坏内容 / 端口抛错都只变成计数与（确定性问题才有的）
 * 冻结码，绝不让一次采纳替代掉时间线同步。
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { CHAT_DECLARATIONS_DIR, isConfinedDeclarationPath, isDeclarationId, parseDeclaration, presetOfKind } from './declarations.js';
/* -------------------------------------------------------------------------- */
/* 冻结的失败码与句子：一张表，码与句子永远成对取自这里                          */
/* -------------------------------------------------------------------------- */
/**
 * 相位**自己认得**的十一个码（DESIGN §4 的失败表 + 评审补的 preset 不符，逐字冻结）。
 *
 * 为什么是封闭集合：这些码会进面板状态行、`state.json` 与周期结果。宿主原始错误文本、
 * 路径、token 一律不进——它们会出现在共享仓库与 Git 历史里（b39 的教训）。
 */
export const CHAT_ADOPT_CODE = {
    PRESET_UNKNOWN: 'E_SESSION_PRESET_UNKNOWN',
    PRESET_INVALID: 'E_SESSION_PRESET_INVALID',
    PRESET_MISMATCH: 'E_SESSION_PRESET_MISMATCH',
    HOST_INTERNAL: 'E_SESSION_HOST_INTERNAL',
    ID_UNUSABLE: 'E_SESSION_ID_UNUSABLE',
    ID_CONFLICT: 'E_SESSION_ID_CONFLICT',
    ID_TAKEN: 'E_SESSION_ID_TAKEN',
    CREATE_FAILED: 'E_SESSION_CREATE_FAILED',
    HOST_UNAVAILABLE: 'E_HOST_UNAVAILABLE',
    DECLARATION_INVALID: 'E_DECLARATION_INVALID',
    TITLE_NOT_APPLIED: 'E_TITLE_NOT_APPLIED',
};
/**
 * 唯一一张「码 → 冻结句子」表（中文即面板默认语言；英文由 locale 表提供同一份语义）。
 * 改这里的任何一个字都是改面板契约，测试逐字钉住。
 */
export const CHAT_ADOPT_CODE_TEXT = {
    E_SESSION_PRESET_UNKNOWN: '电脑端没有 chat 会话模式，未创建会话',
    E_SESSION_PRESET_INVALID: '电脑端的 chat 会话模式加载失败，未创建会话',
    E_SESSION_PRESET_MISMATCH: '该 id 的会话模式与声明不符，未接管',
    E_SESSION_HOST_INTERNAL: '电脑端内部错误，未创建会话',
    E_SESSION_ID_UNUSABLE: '电脑端没有返回可用的会话 id，未创建会话',
    E_SESSION_ID_CONFLICT: '该 id 已被本机其它目录的会话占用，未创建会话',
    E_SESSION_ID_TAKEN: '该 id 已被占用，未接管',
    E_SESSION_CREATE_FAILED: '电脑端创建会话失败，未创建会话',
    E_HOST_UNAVAILABLE: '电脑端没有可用的会话创建接口，未创建会话',
    E_DECLARATION_INVALID: '仓库里有一条读不懂的会话声明，已忽略',
    E_TITLE_NOT_APPLIED: '会话已创建，标题未设置',
};
/** 是否这张表里的码（越界值一律 false：面板与 state.json 只认冻结码）。 */
export function isChatAdoptCode(value) {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHAT_ADOPT_CODE_TEXT, value);
}
/** 码 → 冻结句子；未知码返回空串（绝不把未知文本当句子）。 */
export function chatAdoptMessageOf(code) {
    return isChatAdoptCode(code) ? CHAT_ADOPT_CODE_TEXT[code] : '';
}
/**
 * 面板那一行的唯一构造：`<冻结句子>（<码>）`，未知码 / 空码返回空串。
 * 形如 `该 id 已被占用，未接管（E_SESSION_ID_TAKEN）`——括号里永远是冻结码，不是宿主原文。
 */
export function chatAdoptLineOf(code) {
    const message = chatAdoptMessageOf(code);
    if (message === '')
        return '';
    return `${message}（${code}）`;
}
/** 系统性原因：宿主整体不可用 / preset 装不上。它们短路整轮（剩下的记 deferred）。 */
const SYSTEMIC_CODES = [
    CHAT_ADOPT_CODE.HOST_UNAVAILABLE,
    CHAT_ADOPT_CODE.PRESET_UNKNOWN,
    CHAT_ADOPT_CODE.PRESET_INVALID,
    CHAT_ADOPT_CODE.HOST_INTERNAL,
    CHAT_ADOPT_CODE.CREATE_FAILED,
];
function isSystemicCode(code) {
    return SYSTEMIC_CODES.includes(code);
}
/**
 * 按 id 的原因：同一进程里只尝试一次（闩）。**不含** `E_TITLE_NOT_APPLIED`
 * （那是一条成功采纳后的说明，不是"这条声明没被处理"）。
 */
const PER_ID_CODES = [
    CHAT_ADOPT_CODE.ID_CONFLICT,
    CHAT_ADOPT_CODE.ID_TAKEN,
    CHAT_ADOPT_CODE.ID_UNUSABLE,
    CHAT_ADOPT_CODE.PRESET_MISMATCH,
    CHAT_ADOPT_CODE.DECLARATION_INVALID,
];
function isPerIdCode(code) {
    return PER_ID_CODES.includes(code);
}
/* -------------------------------------------------------------------------- */
/* 宿主错误 → 冻结码：只读 `error.code` 这一个字段                               */
/* -------------------------------------------------------------------------- */
/**
 * 纯分类器：只读 `error.code`（先 `typeof === 'string'`，再白名单**全等**），
 * 绝不读 `message` / `stack` / 任何其它字段——原始错误文本因此没有任何上屏通道。
 *
 * 同时接受两类输入：宿主原始码（远程服务会把它们原样抛出）与本模块自己的冻结码
 * （适配器可能已经翻译过一次）。白名单外的码、没有 `code`、`code` 不是字符串、
 * 甚至抛出的根本不是对象，一律 `E_SESSION_CREATE_FAILED`。
 *
 * `session/conflict`（命名会话在别的目录）与 `session/agent-busy`（被别人占用）是**按 id**
 * 的原因；`agent-preset/conflict` 是"这个 id 的 preset 与声明不符"，与 `E_SESSION_PRESET_MISMATCH`
 * 同码——它绝不能被并进系统性桶，否则一个坏 preset 结果会让整轮声明都不再尝试。
 */
export function adoptCodeOfHostError(error) {
    const code = error?.code;
    if (typeof code !== 'string')
        return CHAT_ADOPT_CODE.CREATE_FAILED;
    if (code === 'agent-preset/not-found')
        return CHAT_ADOPT_CODE.PRESET_UNKNOWN;
    if (code === 'agent-preset/invalid')
        return CHAT_ADOPT_CODE.PRESET_INVALID;
    if (code === 'agent-preset/conflict')
        return CHAT_ADOPT_CODE.PRESET_MISMATCH;
    if (code === 'gateway/internal')
        return CHAT_ADOPT_CODE.HOST_INTERNAL;
    if (code === 'session/conflict')
        return CHAT_ADOPT_CODE.ID_CONFLICT;
    if (code === 'session/agent-busy')
        return CHAT_ADOPT_CODE.ID_TAKEN;
    // 适配器可能已经翻译过：已经落在冻结表里的码原样返回（仍是白名单判定）。
    if (isChatAdoptCode(code))
        return code;
    return CHAT_ADOPT_CODE.CREATE_FAILED;
}
/** 端口返回值防御：只认非空字符串 `sessionId`，其余一律空串（= 不可用）。 */
function returnedSessionIdOf(created) {
    if (created === null || created === undefined || typeof created !== 'object')
        return '';
    const value = created.sessionId;
    return typeof value === 'string' ? value : '';
}
/** 端口返回值里的 preset：只认非空字符串；缺席 / 非字符串 = 没回报（不据此判失败）。 */
function returnedPresetOf(created) {
    if (created === null || created === undefined || typeof created !== 'object')
        return '';
    const value = created.agentPreset;
    return typeof value === 'string' ? value : '';
}
/** 文件名 < 字节序（ASCII 文件名，码元序 = 字节序；不用 `localeCompare`，避免本地化差异）。 */
function byteCompare(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}
/** 合法声明文件名：恰好 `<tab-16hex>.json`。别的名字（临时残片、README）一律忽略。 */
function isDeclarationFileName(name) {
    if (!name.endsWith('.json'))
        return false;
    const id = name.slice(0, -'.json'.length);
    return isDeclarationId(id) && isConfinedDeclarationPath(`${CHAT_DECLARATIONS_DIR}/${name}`);
}
function emptyOutcome() {
    return {
        declared: 0, adopted: 0, skipped: 0, failed: 0, deferred: 0,
        codes: {}, lastCode: '', lastAt: 0,
    };
}
const NO_LATCH = '';
/**
 * 相位工厂。`run()` 契约：**永不抛**、计数精确、零写入、确定性顺序（文件名字节升序）。
 *
 * 没有每轮配额：短路只由**系统性原因**触发（宿主整体坏了，一次尝试足以证明），
 * 与"一轮最多建 N 个"是两件事——配额会让排在后面的声明永远饿死。
 */
export function createChatAdoptPhase(ports) {
    const dir = path.join(ports.workDir, CHAT_DECLARATIONS_DIR);
    /** 注入时钟的防御包装：坏时钟绝不能把一次采纳变成异常。 */
    function at() {
        try {
            const value = ports.now();
            return typeof value === 'number' && Number.isFinite(value) ? value : 0;
        }
        catch {
            return 0;
        }
    }
    /**
     * `chats/index.jsonl` 里的 id 集合（每次 run 只读一次；读不到 = 空集，不抛）。
     *
     * 只有**真正的导出投影行**才算数（评审 F-P3-5）：导出器写的一行永远是
     * `{id,title,updatedAt,messageCount,sha256}` 五字段，所以这里要求 `id` 是非空字符串
     * **且** `updatedAt` 是字符串 **且** `sha256` 是非空字符串。只带一个 `id` 的外来行
     * （例如 `{"id":"tab-…","x":1}` 或一条 hide `op` 行）绝不能把一条声明悄悄降级成
     * "已发布"——那会让它既不被采纳、也不出现在面板/state 的任何一条码里。
     * 刻意**不** import 导出器的 `isValidChatIndexLine`：那会把会话采纳域耦合到导出模块，
     * 而且它认得 hide/op 行（那些行不是在说"这里有转写"）。
     */
    let indexIds = null;
    function publishedFromIndex() {
        if (indexIds !== null)
            return indexIds;
        indexIds = (async () => {
            const ids = new Set();
            let text = '';
            try {
                text = await readFile(path.join(ports.workDir, 'chats', 'index.jsonl'), 'utf8');
            }
            catch {
                return ids;
            }
            for (const line of text.split('\n')) {
                if (line.trim() === '')
                    continue;
                try {
                    const record = JSON.parse(line);
                    if (record === null || typeof record !== 'object' || Array.isArray(record))
                        continue;
                    const id = record.id;
                    const updatedAt = record.updatedAt;
                    const sha256 = record.sha256;
                    if (typeof id !== 'string' || id === '')
                        continue;
                    if (typeof updatedAt !== 'string')
                        continue;
                    if (typeof sha256 !== 'string' || sha256 === '')
                        continue;
                    ids.add(id);
                }
                catch {
                    /* 坏行不影响其它行：这个文件由导出器按 schema 逐行写，坏行只说明有外部改动 */
                }
            }
            return ids;
        })();
        return indexIds;
    }
    /**
     * 是否**已经发布**：`chats/index.jsonl` 有该 id 的**导出投影行**，或 `chats/<id>/session.jsonl`
     * 已存在（文件系统事实，不需要形状规则）。
     *
     * 为什么必须跳过：会话库丢失后宿主会为同一个声明再建一个空会话，而导出器下一次就会用
     * 这份空转写**覆盖**仓库里真实的历史（它是按 sha 变更写的）。已发布的事实优先于声明。
     * `<id>` 已经过白名单校验，因此拼进路径是安全的。
     */
    async function isPublished(id) {
        if ((await publishedFromIndex()).has(id))
            return true;
        try {
            const info = await stat(path.join(ports.workDir, 'chats', id, 'session.jsonl'));
            return info.isFile();
        }
        catch {
            return false;
        }
    }
    async function adoptOne(id, title, preset) {
        if (ports.host === null)
            return { bucket: 'failed', code: CHAT_ADOPT_CODE.HOST_UNAVAILABLE, latchKey: NO_LATCH };
        let created;
        try {
            // 入参**只有** sessionId + agentPreset：不传 cwd / workspaceId / 任何别的字段。
            // 不传 cwd 是刻意的：宿主用自己的 defaultCwd，重试同一 id 时的复用条件（同 cwd）因此稳定。
            created = await ports.host.create({ sessionId: id, agentPreset: preset });
        }
        catch (error) {
            // 只取白名单码；原始错误对象到此为止，绝不带着路径 / token / 宿主原文上屏。
            return { bucket: 'failed', code: adoptCodeOfHostError(error), latchKey: id };
        }
        const returned = returnedSessionIdOf(created);
        if (returned === '')
            return { bucket: 'failed', code: CHAT_ADOPT_CODE.ID_UNUSABLE, latchKey: id };
        // 响应 id 与声明 id 不同 ⇒ 宿主用了别的会话（命名会话已开始 / 被别人写过）。
        // **绝不 rename**：宁可让声明保持未完成，也不把标题挂到错的会话上。
        if (returned !== id)
            return { bucket: 'failed', code: CHAT_ADOPT_CODE.ID_TAKEN, latchKey: id };
        // 宿主回报了 preset 就核对：不一致说明这个 id 上已经坐着别的模式的会话，同样不 rename。
        const returnedPreset = returnedPresetOf(created);
        if (returnedPreset !== '' && returnedPreset !== preset) {
            return { bucket: 'failed', code: CHAT_ADOPT_CODE.PRESET_MISMATCH, latchKey: id };
        }
        // 到这里会话确实以声明的 id 建好了：标题是锦上添花，失败只记说明，不改采纳结论。
        if (typeof ports.host.rename !== 'function') {
            return { bucket: 'adopted', code: CHAT_ADOPT_CODE.TITLE_NOT_APPLIED, latchKey: NO_LATCH };
        }
        try {
            await ports.host.rename({ sessionId: id, title });
        }
        catch {
            return { bucket: 'adopted', code: CHAT_ADOPT_CODE.TITLE_NOT_APPLIED, latchKey: NO_LATCH };
        }
        return { bucket: 'adopted', code: '', latchKey: NO_LATCH };
    }
    async function handleOne(name) {
        // ① 名字不是恰好 `<tab-16hex>.json` ⇒ **完全忽略**：临时残片（`<id>.json.tmp-<ts>`）、
        //    README、子目录外的杂物都不算"读不懂的声明"，更不许因此每轮刷一条 E_DECLARATION_INVALID。
        if (!isDeclarationFileName(name))
            return null;
        const id = name.slice(0, -'.json'.length);
        // ② 该 id 已经按 id 失败过（本进程）：不再碰宿主，只按冻结码如实计数（闩的语义）。
        //    重启即清；成功采纳没有上限，闩只压"一条坏声明每 5 分钟撞一次宿主"。
        const latch = ports.latch;
        if (latch !== undefined && latch.has(id)) {
            const code = latch.get(id) ?? '';
            return { bucket: 'failed', code, latchKey: NO_LATCH };
        }
        let text;
        try {
            // 生产走真实 `readFile`；`ports.readText` 只是测试注入点（见 ChatAdoptPorts 的注释）。
            text = ports.readText !== undefined
                ? await ports.readText(name)
                : await readFile(path.join(dir, name), 'utf8');
        }
        catch {
            /*
             * 读取失败（权限抖动 / 被杀毒锁住 / 与 pull 的 checkout 撞车）是**关于"这次没读到"**的事实，
             * 不是关于**文件内容**的证据（评审 F-P2-1）。因此：
             *  - 绝不报 `E_DECLARATION_INVALID`（那句"仓库里有一条读不懂的声明"是假话）；
             *  - 绝不入闩：入闩会把这条 id 的宿主调用压到进程结束，而文件其实可能完全正常；
             *  - 计 failed、留到下一轮再读（相位零写入，文件仍在原地）。
             */
            return { bucket: 'failed', code: '', latchKey: NO_LATCH };
        }
        const doc = parseDeclaration(text);
        // 文档 id 必须等于文件名 id：不一致说明文件被改名 / 贴错，按坏文件处理
        // （绝不按文件名采纳一个自称别的 id 的文档）。
        // 到这里是**确定性**的内容缺陷：同一份字节下一轮还是同样的结论，所以带闩（每进程只报一次码，
        // 不再每 5 分钟重读重报）。
        if (doc === null || doc.id !== id) {
            return { bucket: 'failed', code: CHAT_ADOPT_CODE.DECLARATION_INVALID, latchKey: id };
        }
        // ③ 已经发布过的事实：跳过（不建会话、不改任何字节）。
        if (await isPublished(id))
            return { bucket: 'skipped', code: '', latchKey: NO_LATCH };
        // ④ 我们自己的检查：本机已有这个会话 ⇒ 跳过。这是正常重试与"已采纳、导出器还没发布"的家。
        let exists = false;
        try {
            exists = await ports.hasLocalSession(id);
        }
        catch {
            // 端口抛错（例如本机会话目录**扫不出来**）⇒ 计失败、**不动 lastCode**（上次已知码更可能
            // 是真原因），文件原样留到下一轮。**绝不在没有这项检查时采纳**：一次失败的扫描不是
            // "本机没有该会话"的证据。宿主对已经开始过的命名会话**不复用**、而是新铸一个
            // `session-<uuid>`（`.tmp/b40/probe/RESULT.md`），我们的 id 复核随后拒绝 rename，
            // 那个空转写会留在本机并被导出器当成一条空 chat 行发布——采纳唯一不幂等的那条路。
            return { bucket: 'failed', code: '', latchKey: NO_LATCH };
        }
        if (exists)
            return { bucket: 'skipped', code: '', latchKey: NO_LATCH };
        // ⑤ 交给宿主，再复核返回的 id / preset。
        return await adoptOne(id, doc.title, presetOfKind(doc.kind));
    }
    return {
        async run() {
            const outcome = emptyOutcome();
            let names;
            try {
                const entries = await readdir(dir, { withFileTypes: true });
                names = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
            }
            catch {
                // 目录不存在 = 平板还没声明过任何会话（正常空态）；不可读也按空处理——
                // 声明原样留在仓库里，下一轮再试，绝不因为一个目录把时间线同步带崩。
                return outcome;
            }
            // 只保留合法声明文件名，再按字节序排序：临时残片不参与计数，也不会挤进 deferred。
            const declarations = names.filter(isDeclarationFileName).sort(byteCompare);
            outcome.declared = declarations.length;
            for (let index = 0; index < declarations.length; index += 1) {
                const name = declarations[index];
                let verdict;
                try {
                    verdict = await handleOne(name);
                }
                catch {
                    // 兜底：单条声明的任何意外失败都只影响它自己，绝不替代时间线同步。
                    verdict = { bucket: 'failed', code: CHAT_ADOPT_CODE.CREATE_FAILED, latchKey: NO_LATCH };
                }
                if (verdict === null)
                    continue;
                outcome[verdict.bucket] += 1;
                if (verdict.code !== '') {
                    outcome.lastCode = verdict.code;
                    outcome.lastAt = at();
                    outcome.codes[verdict.code] = (outcome.codes[verdict.code] ?? 0) + 1;
                    // 按 id 的原因：记进闩，本进程后续轮次不再尝试这一条。
                    if (verdict.latchKey !== NO_LATCH && isPerIdCode(verdict.code) && ports.latch !== undefined) {
                        ports.latch.set(verdict.latchKey, verdict.code);
                    }
                }
                // 系统性原因：剩下的声明不再尝试（一次尝试足以证明宿主整体不可用），
                // 计进 deferred 让下一轮自然重试。这是错误短路，**不是**每轮配额。
                if (isSystemicCode(verdict.code)) {
                    outcome.deferred += declarations.length - index - 1;
                    break;
                }
            }
            return outcome;
        },
    };
}
/** 带 typed 码的错误：相位只读 `code`，码用于测试与面板定位（绝不带宿主原文）。 */
function adoptError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}
/**
 * 把宿主服务适配成 `ChatSessionAdopter`。
 *
 * 每次调用都重新 `lookup()`：宿主服务可能比插件晚挂载，构造时抓一次会把"晚到"冻成"缺席"。
 * 入参**只有** `{sessionId, agentPreset}`——不传 cwd / workspaceId：声明里没有这些字段，
 * 这里也不给宿主补（复用条件"同 cwd"因此稳定地落在宿主的 `defaultCwd` 上）。
 * 返回体原样透传（相位读 `sessionId` 与可选的 `agentPreset`，并逐字复核）。
 */
export function hostSessionAdopterOf(lookup) {
    const controllerOf = () => {
        try {
            const controller = lookup();
            return controller === null || controller === undefined ? null : controller;
        }
        catch {
            return null;
        }
    };
    return {
        async create(request) {
            const controller = controllerOf();
            if (controller === null || typeof controller.create !== 'function') {
                throw adoptError(CHAT_ADOPT_CODE.HOST_UNAVAILABLE, CHAT_ADOPT_CODE_TEXT.E_HOST_UNAVAILABLE);
            }
            const created = await controller.create({
                sessionId: request.sessionId,
                agentPreset: request.agentPreset,
            });
            return created !== null && typeof created === 'object' ? created : {};
        },
        async rename(request) {
            const controller = controllerOf();
            if (controller === null || typeof controller.rename !== 'function') {
                throw adoptError(CHAT_ADOPT_CODE.TITLE_NOT_APPLIED, CHAT_ADOPT_CODE_TEXT.E_TITLE_NOT_APPLIED);
            }
            return await controller.rename({ sessionId: request.sessionId, title: request.title });
        },
    };
}
