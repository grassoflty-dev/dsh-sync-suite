export const REPO_VISIBILITY_OK = 'OK';
export const E_REPO_PUBLIC = 'E_REPO_PUBLIC';
export const E_REPO_AUTH = 'E_REPO_AUTH';
export const E_REPO_NOT_FOUND = 'E_REPO_NOT_FOUND';
export const E_REPO_HOST_UNSUPPORTED = 'E_REPO_HOST_UNSUPPORTED';
export const E_REPO_VISIBILITY_UNKNOWN = 'E_REPO_VISIBILITY_UNKNOWN';
export const E_REPO_BAD_RESPONSE = 'E_REPO_BAD_RESPONSE';
export const REPO_PRIVATE_RULE_TEXT = '仓库必须是私有仓库（日程和附件会提交到这里）';
export const REPO_PUBLIC_STATUS_TEXT = '仓库已变为公开，已停止上传';
export const REPO_UNKNOWN_STATUS_TEXT = '无法确认仓库可见性，已停止上传';
export const REPO_VISIBILITY_MESSAGES = {
    E_REPO_PUBLIC: '仓库是公开的：日程和附件不允许提交到公开仓库。请把仓库改成私有后重试',
    E_REPO_AUTH: '令牌无权读取该仓库：请确认令牌有效且具备仓库读权限',
    E_REPO_NOT_FOUND: '仓库不存在：请检查地址（owner/repo）后重试',
    E_REPO_HOST_UNSUPPORTED: '不支持自动校验该仓库的可见性。请改用 Gitee 或 GitHub 的私有仓库；本应用不会把无法校验的仓库当作私有',
    E_REPO_VISIBILITY_UNKNOWN: '暂时无法确认仓库可见性：请检查网络后重试（未确认私有前不会提交任何数据）',
    E_REPO_BAD_RESPONSE: '仓库接口返回了非预期内容（可能被代理或登录页拦截）：请检查网络后重试'
};
function refuse(code) {
    const message = REPO_VISIBILITY_MESSAGES[code];
    const decision = {
        ok: false, code: code, message: typeof message === 'string' ? message : REPO_VISIBILITY_MESSAGES[E_REPO_BAD_RESPONSE]
    };
    return decision;
}
function accept() {
    const decision = { ok: true, code: REPO_VISIBILITY_OK, message: '' };
    return decision;
}
function normalizeHost(raw) {
    const text = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (text.length === 0) {
        return '';
    }
    const colon = text.indexOf(':');
    return colon > 0 ? text.slice(0, colon) : text;
}
const SUPPORTED_HOSTS = ['gitee.com', 'github.com'];
const REPO_IDENTITY_KEYS = [
    'id', 'full_name', 'name', 'path', 'html_url', 'clone_url', 'ssh_url'
];
export function decisionForRepoCode(code) {
    if (code === REPO_VISIBILITY_OK) {
        return accept();
    }
    return refuse(code);
}
export function decideRepoVisibility(request) {
    const facts = request === null || request === undefined
        ? { host: '', status: 0, contentType: '', body: '' }
        : request;
    const host = normalizeHost(facts.host);
    const status = facts.status;
    const contentType = typeof facts.contentType === 'string' ? facts.contentType.toLowerCase() : '';
    const body = typeof facts.body === 'string' ? facts.body : '';
    if (SUPPORTED_HOSTS.indexOf(host) < 0) {
        return refuse(E_REPO_HOST_UNSUPPORTED);
    }
    if (status === 401 || status === 403) {
        return refuse(E_REPO_AUTH);
    }
    if (status === 404) {
        return refuse(E_REPO_NOT_FOUND);
    }
    if (status === 0 || status >= 500) {
        return refuse(E_REPO_VISIBILITY_UNKNOWN);
    }
    if (status !== 200) {
        return refuse(E_REPO_BAD_RESPONSE);
    }
    if (contentType.indexOf('html') >= 0) {
        return refuse(E_REPO_BAD_RESPONSE);
    }
    const text = body.trim();
    if (text.length === 0 || text.charAt(0) === '<') {
        return refuse(E_REPO_BAD_RESPONSE);
    }
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    }
    catch (error) {
        void error;
        return refuse(E_REPO_BAD_RESPONSE);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return refuse(E_REPO_BAD_RESPONSE);
    }
    const obj = parsed;
    const keys = Object.keys(obj);
    let hasIdentity = false;
    for (const key of REPO_IDENTITY_KEYS) {
        if (keys.indexOf(key) >= 0) {
            hasIdentity = true;
            break;
        }
    }
    if (!hasIdentity) {
        return refuse(E_REPO_NOT_FOUND);
    }
    if (keys.indexOf('private') < 0) {
        return refuse(E_REPO_BAD_RESPONSE);
    }
    const visibility = obj['private'];
    if (typeof visibility !== 'boolean') {
        return refuse(E_REPO_BAD_RESPONSE);
    }
    if (visibility !== true) {
        return refuse(E_REPO_PUBLIC);
    }
    return accept();
}
export function repoBlockStatusText(code, at) {
    const clock = typeof at === 'string' ? at : '';
    const base = code === E_REPO_PUBLIC ? REPO_PUBLIC_STATUS_TEXT
        : (code === E_REPO_VISIBILITY_UNKNOWN ? REPO_UNKNOWN_STATUS_TEXT : '');
    if (base.length === 0) {
        return '';
    }
    return clock.length > 0 ? `${base}（最近尝试 ${clock}）` : base;
}
