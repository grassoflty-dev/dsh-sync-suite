/**
 * 远程访问方式的**纯逻辑模型**：方式元数据表 + 设置归一。
 *
 * 职责：
 *   - 六种方式的展示文案、可用性判定、要填的字段、用户操作步骤（UI/文档/RPC 同源）；
 *   - `RemoteSettings` 的缺省/清空/校验归一（`remote.json` 落盘前必须过这一关）。
 *
 * 不变式：
 *   1. 元数据是**唯一真相**：UI、RPC、文档都从这里读，别处不许再写一份同义文案。
 *   2. 归一一律 fail-closed：字段缺省才沿用 `previous`，显式 `''` 才清空，其余非法
 *      一律抛 `SyncError('E_VALIDATION')`；绝不把坏值悄悄吞成默认值（否则用户会
 *      以为保存成功，实际监听/建链必然失败）。
 *   3. 错误 `details` 里的值可原样给出（这些字段不含 secret），例外有两个：`manualUrl`
 *      含 `token=` 时先把值打码再放进 details；`token` 字段则**只给 `length`**，
 *      连长度以外的任何形态都不放进 details/message（它是 secret，见 `types.ts` 纪律 3）。
 *   4. 本文件只 import `engine/errors.ts`（`types.ts` 纪律 1 允许的纯工具），不碰同步实现。
 *
 * 可用性来自调研，**结论不许在此推翻**（2026-11-18 订正过一次，见 `docs/REMOTE-ACCESS-OPTIONS.md`
 * 的「勘误」小节）：
 *   - uu（2026-11-29 决策）：**模式 id 保留**——用户 `remote.json` 里已存这个值，改名等于一次
 *     数据迁移。它现在是**通用第三方 TCP 隧道 / 公网地址**槽位：桌面跑隧道客户端，平板拨它
 *     打印的公网 `host:port`，平板端零安装。原先「网易 UU 端口映射就是入口」的说法按
 *     `docs/TRANSPORT-PROPOSAL.md` §5.5.5 全部撤回——UU 文档化出口只是发起端的
 *     `127.0.0.1:<本地端口>`，没有公网 `host:port`；营销文与帮助页冲突时采信帮助页；
 *   - tailscale：平板必须装**鸿蒙原生**客户端（HarmoTail 等，需侧载 HAP），
 *     卓易通里的安卓 Tailscale 只作用于容器内的 App → needs-setup；
 *   - ipv6 / cloudflare：技术上可行，但要用户先做环境准备 → needs-setup；
 *   - lan / manual：本仓库可直接落地 → ready。
 */
import { SyncError } from '../engine/errors.js';
import { normalizeHostname, normalizeIpv4, normalizeIpv6 } from './urls.js';
/** 方式顺序 = UI 下拉框顺序：从最可能可用到最不推荐（uu 恒排末尾）。 */
export const REMOTE_MODE_ORDER = [
    'lan',
    'tailscale',
    'ipv6',
    'cloudflare',
    'manual',
    'uu',
];
/** 字段名 → 给用户看的短标签（错误消息与表单标题共用，避免两套叫法）。 */
const FIELD_LABELS = {
    enabled: '总开关',
    mode: '访问方式',
    port: '端口',
    lanAddress: '局域网地址',
    tailscaleHost: 'Tailscale 地址',
    cloudflareHost: '隧道域名',
    ipv6Address: 'IPv6 地址',
    manualUrl: '完整地址',
    token: '访问令牌（可选）',
};
/** 端口字段在所有"要起监听"的方式里都是必填项（0 = 跟 DSH 同端口，所以恒有值）。 */
function portField() {
    return {
        key: 'port',
        label: FIELD_LABELS.port,
        placeholder: '0',
        hint: '0 = 跟 DSH 同端口',
        required: true,
    };
}
/**
 * 「访问令牌（可选）」字段：`lan` / `ipv6` / `tailscale` 三种"插件自己拼地址"的方式用它，
 * `uu` 也显式给了一个（见下面 uu 的 `fields`）。
 *
 * 为什么 `cloudflare` / `manual` 没有它：隧道域名与手动完整地址由用户给定，
 * 令牌要么由 DSH 的登录页要、要么已经写在完整地址里，再拼一个 `?token=` 只会打不开。
 *
 * `required: false` 是硬约束：留空 = 不追加任何参数（与升级前行为完全一致）。
 */
function tokenField() {
    return {
        key: 'token',
        label: FIELD_LABELS.token,
        placeholder: '粘贴电脑上 DSH 地址里的 token',
        hint: '留空则不带令牌；填了会在链接里追加 ?token=…',
        required: false,
    };
}
/** 访问令牌的合法形态：base64 / base64url 字符集，长度 8–512（与 App 侧 `REMOTE_TOKEN_PATTERN` 逐字一致）。 */
const TOKEN_PATTERN = /^[A-Za-z0-9+/=_-]{8,512}$/;
export const REMOTE_MODES = {
    lan: {
        mode: 'lan',
        label: '局域网直连',
        description: '平板和电脑连同一个 Wi-Fi，直接用局域网地址打开。',
        availability: 'ready',
        unavailableReason: '',
        requires: ['平板和电脑在同一 Wi-Fi 或局域网里'],
        fields: [
            {
                key: 'lanAddress',
                label: FIELD_LABELS.lanAddress,
                placeholder: '192.168.1.6',
                hint: '电脑在局域网里的 IPv4，可在「设置 → 网络」里看',
                required: true,
            },
            portField(),
            tokenField(),
        ],
        steps: [
            '在电脑「设置 → 网络」里查看当前 Wi-Fi 的 IPv4 地址。',
            '把地址填进「局域网地址」；端口留 0 就是跟 DSH 同端口。',
            '平板连同一个 Wi-Fi，用 App 里显示的链接打开。',
        ],
        hostsListener: true,
        bindKind: 'lan',
    },
    tailscale: {
        mode: 'tailscale',
        label: 'Tailscale 组网',
        description: '电脑和装了 Tailscale 的平板组成虚拟内网，走 100.x 地址。',
        availability: 'needs-setup',
        unavailableReason: '',
        requires: [
            '电脑装 Tailscale 并登录同一账号',
            '平板要装鸿蒙原生客户端（如 HarmoTail，需侧载 HAP）',
            '卓易通里装的安卓 Tailscale 不能让本机 App 走它',
        ],
        fields: [
            {
                key: 'tailscaleHost',
                label: FIELD_LABELS.tailscaleHost,
                placeholder: '100.101.102.103',
                hint: '电脑在 Tailscale 里的 100.x 地址或 MagicDNS 名',
                required: true,
            },
            portField(),
            tokenField(),
        ],
        steps: [
            '电脑上安装 Tailscale 客户端并登录同一个账号。',
            '平板侧载安装鸿蒙原生客户端（例如 HarmoTail）。',
            '在 Tailscale 后台「设备」列表里复制电脑的 100.x 地址。',
            '把 100.x 地址填进「Tailscale 地址」，端口留 0。',
            '平板能打开这个 100.x 地址后，再回 App 打开链接。',
        ],
        hostsListener: true,
        bindKind: 'tailnet',
    },
    ipv6: {
        mode: 'ipv6',
        label: '公网 IPv6 直连',
        description: '家里宽带有公网 IPv6 时，平板用流量也能直接连到电脑。',
        availability: 'needs-setup',
        unavailableReason: '',
        requires: [
            '家里宽带已开通公网 IPv6（多数新装宽带默认有）',
            '光猫或路由器放行该端口的入站访问',
            '平板所在网络（Wi-Fi 或流量）也支持 IPv6',
        ],
        fields: [
            {
                key: 'ipv6Address',
                label: FIELD_LABELS.ipv6Address,
                placeholder: '2409:8a20:4cad:ba20:1234:5678:9abc:def0',
                hint: '只填地址，不要带 [ ] 方括号',
                required: true,
            },
            portField(),
            tokenField(),
        ],
        steps: [
            '电脑上运行 ipconfig，找「IPv6 地址」里不带「临时」的那条。',
            '它要以 2 或 3 开头；fe80 开头的是内网地址，不能用。',
            '把地址去掉方括号后填进「IPv6 地址」字段。',
            '在光猫或路由器上给这个端口放行入站 IPv6。',
            '平板用手机流量打开链接测试；打不开多半是运营商没给 IPv6。',
        ],
        hostsListener: true,
        bindKind: 'ipv6',
    },
    cloudflare: {
        mode: 'cloudflare',
        label: 'Cloudflare 隧道',
        description: '电脑上跑 cloudflared，得到一个 https 网址，平板不用装东西。',
        availability: 'needs-setup',
        unavailableReason: '',
        requires: [
            '电脑上装 cloudflared（Cloudflare 官方命令行工具）',
            '用 quick tunnel 试，或有自有域名时配命名隧道（更稳定）',
        ],
        fields: [
            {
                key: 'cloudflareHost',
                label: FIELD_LABELS.cloudflareHost,
                placeholder: 'xxx.trycloudflare.com',
                hint: 'cloudflared 打印的域名，不带 https:// 和路径',
                required: true,
            },
            portField(),
        ],
        steps: [
            '电脑上装 cloudflared（官网下载 exe 或用 winget）。',
            '运行 cloudflared tunnel --url http://127.0.0.1:40596。',
            '命令行会打印 https://xxx.trycloudflare.com，复制域名。',
            '把域名填进「隧道域名」，不要带 https:// 和路径。',
            'quick tunnel 每次重启域名都会变；长期用请配命名隧道。',
        ],
        hostsListener: true,
        bindKind: 'loopback',
    },
    manual: {
        mode: 'manual',
        label: '手动填地址',
        description: '你自己已有一条能访问这台电脑的地址，插件只负责保存。',
        availability: 'ready',
        unavailableReason: '',
        requires: ['你自己已有的可用地址（如反向代理、花生壳）'],
        fields: [
            {
                key: 'manualUrl',
                label: FIELD_LABELS.manualUrl,
                placeholder: 'https://example.com/?token=…',
                hint: '必须带 http:// 或 https://；可以带 ?token= 参数',
                required: true,
            },
        ],
        steps: [
            '把能访问这台电脑的完整地址（含 http:// 或 https://）填进来。',
            '保存后点「测试连接」，能打开 DSH 页面就说明可用。',
        ],
        hostsListener: false,
        bindKind: 'none',
    },
    uu: {
        mode: 'uu',
        label: '第三方隧道（公网地址）',
        description: '桌面跑 TCP 隧道客户端，平板拨它打印的公网 host:port；不用 VPN，平板零安装。',
        availability: 'needs-setup',
        // 第三方隧道要用户自己准备，所以是 needs-setup（没有可显示的禁用理由，必须为空串）。
        unavailableReason: '',
        requires: [
            '桌面运行 TCP 隧道客户端（如花生壳 / cpolar / 自建 frp），把 DSH 端口映射出去',
            '隧道必须给出公网 host:port——不是 127.0.0.1:<端口>，也不是只能浏览器打开的 HTTPS 网址',
            '隧道必须原样转发 TCP 流；一旦它改写或终止 TLS，配对时记下的证书 pin 就对不上，这个地址不能用',
        ],
        fields: [
            // **刻意复用 `manualUrl`**：uu 与 manual 都是"用户粘一个地址"，只是 label/placeholder/hint
            // 不同。`types.ts` 是契约，不为 uu 新开存储字段（否则 RemoteSettings 要多一个键、旧配置
            // 迁移、RPC 视图全都要跟着动）。代价是两种方式共用一个槽位：切方式时旧的地址仍在，
            // 这是可接受的——渲染期 `urlForMode` 会按当前方式重新判一遍（见 `urls.ts`）。
            // 唯一差别在 `checkManualUrl`：只有本方式允许裸 host:port，manual 仍要求带协议。
            {
                key: 'manualUrl',
                label: '公网入口',
                placeholder: 'abc.example.com:12345',
                hint: '只填 host:port，不用带 http:// 或 https://；只有本方式接受这种裸地址。裸地址按 https 打开，写成 http:// 会被拒绝',
                required: true,
            },
            {
                key: 'token',
                label: '访问令牌（可选）',
                placeholder: '粘贴电脑上 DSH 地址里的 token',
                hint: '留空则不带令牌；填了会追加 ?token=…',
                required: false,
            },
        ],
        steps: [
            '电脑上启动 DSH，并运行 TCP 隧道客户端（花生壳 / cpolar / 自建 frp 等）。',
            '从隧道控制台复制它打印的公网 host:port，不要复制 127.0.0.1 的地址。',
            '把公网入口粘到上面的「公网入口」，host:port 不用带协议。',
            '用平板打开 App 里的链接；平板不需要装隧道客户端或 VPN。',
            '证伪检查：把隧道里看到的叶证书 SHA-256 与笔记本局域网直连时拿到的比对；不一致说明隧道改写了 TLS，这个地址不能用。',
        ],
        // 隧道自己负责把公网请求转到本机端口，插件**不**起旁挂监听。
        hostsListener: false,
        bindKind: 'none',
    },
};
/** 按 UI 顺序列出方式元数据（返回新数组，调用方乱改不会污染常量表）。 */
export function listModes() {
    return REMOTE_MODE_ORDER.map((mode) => REMOTE_MODES[mode]);
}
/**
 * 把外部输入解析成方式元数据。
 *
 * 只认枚举里的**精确**字符串：不做 trim/大小写容错，因为 App 侧、RPC 侧、UI 下拉框
 * 共用同一套枚举值，多出来的宽容只会掩盖前端 bug。
 */
export function findMode(raw) {
    if (typeof raw !== 'string')
        return null;
    return REMOTE_MODE_ORDER.includes(raw) ? REMOTE_MODES[raw] : null;
}
/**
 * 默认设置：默认关闭，方式 lan，端口跟随 DSH，所有地址留空（由用户在设置页选/填）。
 *
 * **刻意不声明 `autoStart` / `lanAddressChosen`**（mod-plugin-remote-accepting-surface 与
 * mod-plugin-remote-dispose-race 的决定，别"顺手补上"）：这个默认值对象的**精确形状**（9 个键）
 * 被既有断言按深度相等钉住，加键会当场把它打红；而"重建不丢意图/不丢来源标记"并不需要它们在
 * 这里——`normalizeRemoteSettings` 以 `previous` 起步，真正的保真靠它直接读记录里的这两个键
 * （见该函数内注释）。把键加在这里反而会给出一种"默认有意图位 / 默认是手选"的假象：重建路径
 * 传的 `previous` 就是本对象，`autoStart` 永远是 `false`、`lanAddressChosen` 永远是"缺键"，
 * 而缺键在选路规则里等价于"没记录过 = 不是运维选的"。
 */
export function defaultRemoteSettings() {
    return {
        enabled: false,
        mode: 'lan',
        port: 0,
        lanAddress: '',
        tailscaleHost: '',
        cloudflareHost: '',
        ipv6Address: '',
        manualUrl: '',
        // 空串 = 不追加 `?token=`（与升级前拼出的地址完全一致）。
        token: '',
    };
}
function asRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value
        : null;
}
/** 错误 details 里展示的值：manualUrl 可能含 token，先打码；其余字段不含 secret，原样给出。 */
function detailValue(field, raw) {
    if (field === 'manualUrl' && typeof raw === 'string')
        return maskTokenInUrl(raw);
    if (typeof raw === 'string')
        return raw;
    if (raw === null || raw === undefined)
        return raw;
    return typeof raw === 'object' ? '[object]' : String(raw);
}
/** 只用于错误展示：把 `?token=…` / `&token=…` 后面那段换成 ***。 */
function maskTokenInUrl(text) {
    return text.replace(/([?&;]token=)[^&#\s]*/gi, '$1***');
}
/**
 * `manualUrl` 槽位的**持久化**校验。
 *
 * - `manual`：必须是带协议的 http/https 完整地址。与 `urls.urlForMode('manual', …)` 的容错
 *   （缺协议自动补 http://）刻意不同：落盘时严格，免得把 `example.com` 这种半成品存进去；
 *   渲染时容错，是为了兼容用户在别处粘贴的短地址。
 * - `uu`：**允许缺协议、也不拒绝显式 `http://`**——这个槽位现在是通用第三方 TCP 隧道，
 *   隧道控制台打印的多是 `abc.example.com:12345` 这种裸 `host:port`（见 `fields.manualUrl.placeholder`）。
 *   这里只证明"它能被解析成一个有主机名的 http(s) 地址"，落盘不该替用户猜协议，也不该把
 *   用户原样粘来的东西判成非法。协议规则只在渲染期生效：`urls.ts` 的 `urlForMode('uu')`
 *   一律补 `https://` 并拒绝显式 `http://`，与平板端一致。
 *
 *   刻意**不**在落盘时加协议拒绝：平板的 `normalizeRemoteAccessConfig` 也把 manualUrl 逐字存下、
 *   只在拼链接时拒绝 `http://`；插件若收紧保存，既会打断已存配置，也会破坏两端的一致性。
 *
 * 两处的判定理由都写在这里，避免以后被当成 bug 改掉。
 */
function checkManualUrl(value, mode) {
    if (!/^https?:\/\//i.test(value)) {
        if (mode !== 'uu')
            return '必须以 http:// 或 https:// 开头';
        // 缺协议：只在这一种方式下放行，仍要求能解析出主机名（拦掉 `abc` 之外的乱写）。
        try {
            const probe = new URL(`http://${value}`);
            if (probe.hostname === '')
                return '地址里缺少主机名';
        }
        catch {
            return '地址解析失败，请检查是否拼错';
        }
        return '';
    }
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        return '地址解析失败，请检查是否拼错';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return '只支持 http:// 或 https://';
    if (parsed.hostname === '')
        return '地址里缺少主机名';
    return '';
}
/** 校验并归一一个字符串字段；`reason` 为空串表示通过。`mode` 只影响 `manualUrl` 的严格度。 */
function checkField(field, value, mode) {
    if (value === '')
        return { value: '', reason: '' };
    switch (field) {
        case 'lanAddress': {
            const v4 = normalizeIpv4(value);
            return { value: v4.ok ? v4.value : value, reason: v4.ok ? '' : v4.reason };
        }
        case 'ipv6Address': {
            const v6 = normalizeIpv6(value);
            return { value: v6.ok ? v6.value : value, reason: v6.ok ? '' : v6.reason };
        }
        case 'tailscaleHost':
        case 'cloudflareHost': {
            const host = normalizeHostname(value);
            return { value: host.ok ? host.value : value, reason: host.ok ? '' : host.reason };
        }
        case 'manualUrl':
            return { value, reason: checkManualUrl(value, mode) };
        default:
            // enabled/mode/port 不在这里处理（各有专门规则）。
            return { value, reason: '' };
    }
}
const STRING_FIELDS = [
    'lanAddress',
    'tailscaleHost',
    'cloudflareHost',
    'ipv6Address',
    'manualUrl',
];
/**
 * 把外部输入（UI/RPC）合并到既有设置并校验。
 *
 * - 缺省（undefined）→ 沿用 `previous`；
 * - 显式 `''` → 清空该字段（用户主动清掉主机名是合法操作）；
 * - 其余非法 → `SyncError('E_VALIDATION')`，message 直接可展示。
 *
 * `mode` 允许存成 `uu`（`needs-setup`，需要用户先准备）：第三方隧道这一侧**不需要**本机监听，
 * 所以真正起监听时 `service.start()` 会按"这种方式不需要本机监听"拒绝（`E_NO_BIND_ADDRESS`），
 * 而"生成一条可打开地址"走的是 `urlForMode('uu')`（用户粘的公网入口）。
 */
export function normalizeRemoteSettings(input, previous) {
    const record = asRecord(input);
    if (record === null)
        throw new SyncError('E_VALIDATION', '远程访问设置必须是对象');
    const next = { ...previous };
    if (record.enabled !== undefined) {
        if (typeof record.enabled !== 'boolean') {
            throw new SyncError('E_VALIDATION', '总开关 enabled 必须是布尔值 true/false', {
                field: 'enabled',
                value: detailValue('enabled', record.enabled),
            });
        }
        next.enabled = record.enabled;
    }
    if (record.mode !== undefined) {
        if (typeof record.mode !== 'string' || !REMOTE_MODE_ORDER.includes(record.mode)) {
            throw new SyncError('E_VALIDATION', `访问方式 mode 取值非法，只支持：${REMOTE_MODE_ORDER.join('、')}`, {
                field: 'mode',
                value: detailValue('mode', record.mode),
                allowed: [...REMOTE_MODE_ORDER],
            });
        }
        next.mode = record.mode;
    }
    if (record.port !== undefined) {
        const raw = record.port;
        const allowed = { min: 0, max: 65535 };
        if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < allowed.min || raw > allowed.max) {
            throw new SyncError('E_VALIDATION', '端口 port 必须是 0–65535 之间的整数（0 = 跟 DSH 同端口）', {
                field: 'port',
                value: detailValue('port', raw),
                allowed,
            });
        }
        next.port = raw;
    }
    for (const field of STRING_FIELDS) {
        const raw = record[field];
        if (raw === undefined)
            continue;
        if (typeof raw !== 'string') {
            throw new SyncError('E_VALIDATION', `${FIELD_LABELS[field]}必须是字符串`, {
                field,
                value: detailValue(field, raw),
            });
        }
        const trimmed = raw.trim();
        const checked = checkField(field, trimmed, next.mode);
        if (checked.reason !== '') {
            throw new SyncError('E_VALIDATION', `${FIELD_LABELS[field]}不可用：${checked.reason}`, {
                field,
                value: detailValue(field, trimmed),
            });
        }
        next[field] = checked.value;
    }
    if (record.token !== undefined) {
        const raw = record.token;
        if (typeof raw !== 'string') {
            // 非字符串也不回显值：令牌是 secret，details 里只给字段名。
            throw new SyncError('E_VALIDATION', `${FIELD_LABELS.token}必须是字符串`, { field: 'token' });
        }
        const trimmed = raw.trim();
        if (trimmed === '') {
            // 显式空串 = 用户清掉了令牌（合法操作）：地址不再追加任何参数。
            next.token = '';
        }
        else if (!TOKEN_PATTERN.test(trimmed)) {
            // **绝不**把令牌值放进 details/message——只给长度，够定位问题又不泄露。
            throw new SyncError('E_VALIDATION', '访问令牌只允许字母数字与 + / = _ -，长度 8–512', {
                field: 'token',
                length: trimmed.length,
            });
        }
        else {
            next.token = trimmed;
        }
    }
    // mod-plugin-remote-accepting-surface：`autoStart` 是**意图位**（不是表单字段，不在
    // `REMOTE_SETTING_KEYS` 里）。这里唯一的职责是"**重建不丢**"：`pairingProvision.persistEndpoint()`
    // 用 `normalizeRemoteSettings(raw, defaultRemoteSettings())` 把整份设置重写一遍，旧实现只把
    // 认识的表单字段搬进 `next`，于是键被静默丢掉（运行中靠 `service.ts` 的自愈代偿，停机状态
    // 直接丢意图）。**判据刻意写死成字面布尔**：缺键 / `null` / 字符串一律不写，`previous` 里
    // 的值原样留着（缺键 = `false` 由读侧解释），绝不因为一个坏值把整份设置判成 E_VALIDATION
    // ——那会让旧文件升级路径直接读不出设置。
    if (record.autoStart === true || record.autoStart === false)
        next.autoStart = record.autoStart;
    // mod-plugin-remote-dispose-race：`lanAddressChosen` 是**落盘的来源标记**（不是表单字段，不在
    // `REMOTE_SETTING_KEYS` 里）。这里与 `autoStart` 只共享"保真"这一件事：
    //   · **保留**：记录里有字面布尔就沿用 —— `pairingProvision.persistEndpoint()` 的整文件重写
    //     （`normalizeRemoteSettings(raw, defaultRemoteSettings())`）因此不会把运维的手选标记抹掉；
    //   · **绝不设置**：`lanAddress` 非空 ≠ 运维选的（自动镜像写进去的也是非空值）。设置成 `true`
    //     的入口只有 `service.saveSettings()` 里那条"调用方自己给了非空 lanAddress"的规则。
    // 缺键 / null / 字符串一律不写，也绝不因为坏值把整份设置判成 E_VALIDATION（同 autoStart）。
    if (record.lanAddressChosen === true || record.lanAddressChosen === false) {
        next.lanAddressChosen = record.lanAddressChosen;
    }
    return next;
}
/**
 * 当前方式还缺哪些必填字段（UI 用它禁用「启动」并在字段下面飘红）。
 *
 * `port` 永远不算缺失：它的有效值包含 `0`（跟 DSH 同端口），"没填"与"填 0"无法区分，
 * 也无法更安全地拒绝——真正的端口可用性由监听侧探测。
 */
export function missingRequiredFields(mode, settings) {
    const spec = REMOTE_MODES[mode];
    if (spec === undefined)
        return [];
    const missing = [];
    for (const field of spec.fields) {
        if (!field.required)
            continue;
        if (field.key === 'port')
            continue;
        const value = settings[field.key];
        if (typeof value === 'string' && value.trim() === '')
            missing.push(field.key);
    }
    return missing;
}
/** 该方式在本轮实现里是否可落地（`unsupported` 一律 false，UI 必须显示原因而不是假开关）。 */
export function isModeUsable(mode) {
    const spec = REMOTE_MODES[mode];
    // 运行时可能收到旧配置里的未知 mode → fail-closed。
    return spec !== undefined && spec.availability !== 'unsupported';
}
