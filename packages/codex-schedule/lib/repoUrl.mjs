const SCP_RE = /^git@([^:/\\\s]+):(.+)$/;
const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/;
const ALLOWED_SCHEMES = ['https', 'http', 'ssh'];
const HOST_RE = /^([A-Za-z0-9][A-Za-z0-9.-]*)(?::(\d{1,5}))?$/;
const INNER_SPACE_RE = /[\s\u3000]/;
function failed(reason) {
    const result = { ok: false, url: '', scheme: '', host: '', repoPath: '', error: reason };
    return result;
}
function passed(url, scheme, host, repoPath) {
    const result = { ok: true, url: url, scheme: scheme, host: host, repoPath: repoPath, error: '' };
    return result;
}
function normalizeRepoPath(rawPath) {
    let text = rawPath;
    const hash = text.indexOf('#');
    if (hash >= 0) {
        text = text.slice(0, hash);
    }
    const query = text.indexOf('?');
    if (query >= 0) {
        text = text.slice(0, query);
    }
    while (text.startsWith('/')) {
        text = text.slice(1);
    }
    while (text.endsWith('/')) {
        text = text.slice(0, text.length - 1);
    }
    if (text.toLowerCase().endsWith('.git')) {
        text = text.slice(0, text.length - 4);
    }
    return text;
}
function hostLooksUsable(host) {
    if (host === 'localhost') {
        return true;
    }
    return host.indexOf('.') > 0 && !host.startsWith('.') && !host.endsWith('.');
}
export function validateRepoUrl(rawUrl) {
    const text = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (text.length === 0) {
        return failed('仓库地址不能为空：请填写 https://github.com/<用户>/<仓库>.git 或 git@github.com:<用户>/<仓库>.git');
    }
    if (INNER_SPACE_RE.test(text)) {
        return failed('仓库地址不能包含空格：请删除中间的空格（首尾空白会自动去掉）');
    }
    if (/:\/\/[^/]*@/.test(text) && !text.startsWith('ssh://git@')) {
        return failed('仓库地址里不要写用户名、密码或 token：认证信息请填在下面的 token 输入框');
    }
    let scheme = '';
    let authority = '';
    let rawPath = '';
    if (text.startsWith('git@') || SCP_RE.test(text)) {
        const scp = SCP_RE.exec(text);
        if (scp === null) {
            return failed('git@ 形式的仓库地址必须写成 git@<域名>:<用户>/<仓库>.git（域名后是冒号）');
        }
        scheme = 'scp';
        const host = scp[1].toLowerCase();
        if (!HOST_RE.test(host)) {
            return failed(`仓库地址里的域名不合法：${scp[1]}`);
        }
        if (!hostLooksUsable(host)) {
            return failed(`仓库地址缺少有效域名（需要形如 github.com）：${scp[1]}`);
        }
        const repoPath = normalizeRepoPath(scp[2]);
        if (repoPath.length === 0) {
            return failed('仓库地址缺少仓库路径：请写成 git@github.com:<用户>/<仓库>.git');
        }
        return passed(text, scheme, host, repoPath);
    }
    const matched = SCHEME_RE.exec(text);
    if (matched === null) {
        return failed('仓库地址必须以 https://、http://、ssh:// 或 git@ 开头（例如 https://github.com/user/repo.git）');
    }
    scheme = matched[1].toLowerCase();
    if (ALLOWED_SCHEMES.indexOf(scheme) < 0) {
        return failed(`不支持的协议 ${matched[1]}：只支持 https、http、ssh`);
    }
    const rest = matched[2];
    const slash = rest.indexOf('/');
    if (slash < 0) {
        authority = rest;
        rawPath = '';
    }
    else {
        authority = rest.slice(0, slash);
        rawPath = rest.slice(slash + 1);
    }
    if (authority.length === 0) {
        return failed(`${scheme}:// 后面缺少域名：请填写完整仓库地址（例如 https://github.com/user/repo.git）`);
    }
    let hostPart = authority;
    const at = hostPart.lastIndexOf('@');
    if (at >= 0) {
        hostPart = hostPart.slice(at + 1);
    }
    const hostMatched = HOST_RE.exec(hostPart);
    if (hostMatched === null) {
        return failed(`仓库地址里的域名不合法：${hostPart}`);
    }
    const host = hostMatched[1].toLowerCase();
    if (!hostLooksUsable(host)) {
        return failed(`仓库地址缺少有效域名（需要形如 github.com）：${hostPart}`);
    }
    const repoPath = normalizeRepoPath(rawPath);
    if (repoPath.length === 0) {
        return failed(`仓库地址缺少路径：请在域名后补上 /<用户>/<仓库>（当前 ${scheme}://${hostPart} 后面没有内容）`);
    }
    return passed(text, scheme, host, repoPath);
}
export function repoProbeUrl(rawUrl) {
    const check = validateRepoUrl(rawUrl);
    if (!check.ok || (check.scheme !== 'https' && check.scheme !== 'http')) {
        return '';
    }
    let base = check.url;
    while (base.endsWith('/')) {
        base = base.slice(0, base.length - 1);
    }
    return `${base}/info/refs?service=git-upload-pack`;
}
export function describeRepoProbe(statusCode, errorText) {
    const reason = typeof errorText === 'string' ? errorText.trim() : '';
    if (statusCode === 200) {
        return '✅ 可达：HTTP 200（域名与仓库路径都存在，网络可连）';
    }
    if (statusCode === 301 || statusCode === 302 || statusCode === 307 || statusCode === 308) {
        return `⚠️ 可达但被重定向：HTTP ${statusCode}（请把仓库地址改成最终地址，避免同步时反复跳转）`;
    }
    if (statusCode === 401 || statusCode === 403) {
        return `⚠️ 可达但认证失败：HTTP ${statusCode}（域名可连，请检查 token 是否有效、是否有该仓库的读写权限）`;
    }
    if (statusCode === 404) {
        return '❌ 不可达：HTTP 404（仓库不存在或无权访问；GitHub 的私有仓库在无凭据时也返回 404）';
    }
    if (statusCode === 0) {
        return `❌ 不可达：${reason.length > 0 ? reason : '没有拿到 HTTP 响应（请检查网络或域名）'}`;
    }
    if (statusCode >= 500) {
        return `❌ 不可达：HTTP ${statusCode}（远端服务异常，请稍后重试）`;
    }
    return `❌ 不可达：HTTP ${statusCode}${reason.length > 0 ? `（${reason}）` : ''}`;
}
