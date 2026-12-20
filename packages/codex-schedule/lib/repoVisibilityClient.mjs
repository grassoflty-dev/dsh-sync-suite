import { validateRepoUrl } from './repoUrl.mjs';
import { decideRepoVisibility } from './repoVisibility.mjs';
export const REPO_VISIBILITY_TIMEOUT_MS = 5000;
export function providerEndpoint(target) {
    if (target === null || target === undefined) {
        return '';
    }
    if (target.host === 'gitee.com') {
        return `https://gitee.com/api/v5/repos/${target.owner}/${target.repo}`;
    }
    if (target.host === 'github.com') {
        return `https://api.github.com/repos/${target.owner}/${target.repo}`;
    }
    return '';
}
export function visibilityHeaders(target, token) {
    const scheme = target !== null && target !== undefined && target.host === 'gitee.com' ? 'token' : 'Bearer';
    const headers = {
        'User-Agent': 'arkui-schedule',
        'Accept': 'application/json',
        'Authorization': `${scheme} ${token}`
    };
    return headers;
}
export function repoTargetFromUrl(rawUrl) {
    const check = validateRepoUrl(rawUrl);
    if (!check.ok || !/^https:\/\/(?:github\.com|gitee\.com)\/[\w.-]+\/[\w.-]+\/?$/i.test(check.url)) {
        return null;
    }
    const parts = check.repoPath.split('/');
    if (parts.length !== 2 || parts.some((part) => !part || part === '.' || part === '..')) {
        return null;
    }
    const target = { host: check.host, owner: parts[0], repo: parts[1] };
    return target;
}
export async function fetchRepoVisibility(target, token, transport) {
    const url = providerEndpoint(target);
    if (url.length === 0) {
        const facts = { host: target === null || target === undefined ? '' : target.host, status: 0, contentType: '', body: '' };
        return decideRepoVisibility(facts);
    }
    try {
        const headers = visibilityHeaders(target, token);
        const response = await transport(url, headers, REPO_VISIBILITY_TIMEOUT_MS);
        const facts = {
            host: target.host,
            status: response.status,
            contentType: response.contentType,
            body: response.body
        };
        return decideRepoVisibility(facts);
    }
    catch (error) {
        void error;
        const facts = { host: target.host, status: 0, contentType: '', body: '' };
        return decideRepoVisibility(facts);
    }
}
