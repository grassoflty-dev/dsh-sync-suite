export const DEFAULT_SPACE = '00000000000000000000000000000000';
const ID_PATTERN = /^[0-9a-f]{32}$/;
const GROUP_PATH = /^timeline\/groups\/[0-9a-f]{32}\/[0-9a-f]{32}\.json$/;
const SPACE_PATH = /^timeline\/spaces\/[0-9a-f]{32}\/[0-9a-f]{32}\.json$/;
export function spaceOf(item) {
    const id = item.spaceId === undefined ? DEFAULT_SPACE : item.spaceId;
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        throw new Error('空间标识无效');
    }
    return id;
}
export function isSpacePath(path) {
    return SPACE_PATH.test(path);
}
export function isCatalogPath(path) {
    return isGroupPath(path) || isSpacePath(path);
}
export function spacePath(event) {
    const path = 'timeline/spaces/' + event.id + '/' + event.revision + '.json';
    if (!isSpacePath(path)) {
        throw new Error('空间标识无效');
    }
    return path;
}
export function isGroupPath(path) {
    return GROUP_PATH.test(path);
}
export function groupPath(event) {
    const path = 'timeline/groups/' + event.id + '/' + event.revision + '.json';
    if (!isGroupPath(path)) {
        throw new Error('时间线标识无效');
    }
    return path;
}
export function groupName(value, kind = '时间线') {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
        throw new Error(kind + '名称需为 1 至 60 个字符，不能包含控制字符');
    }
    return name;
}
function parseEvent(text, path, space) {
    const item = JSON.parse(text);
    const kind = space ? '空间' : '时间线';
    if (!item || typeof item.id !== 'string' || typeof item.revision !== 'string' ||
        !ID_PATTERN.test(item.id) || !ID_PATTERN.test(item.revision) ||
        !Number.isSafeInteger(item.version) || item.version < 1 ||
        item.name !== groupName(item.name, kind) || (space ? spacePath(item) : groupPath(item)) !== path ||
        (space && item.spaceId !== undefined)) {
        throw new Error(kind + '文件无效');
    }
    spaceOf(item);
    return item;
}
export function parseGroupEvent(text, path) {
    return parseEvent(text, path, false);
}
export function parseSpaceEvent(text, path) {
    return parseEvent(text, path, true);
}
export function currentGroups(events) {
    const groups = new Map();
    const ordered = [];
    for (const event of events) {
        const old = groups.get(event.id);
        if (old && spaceOf(old) !== spaceOf(event)) {
            throw new Error('同一时间线不能归属多个空间');
        }
        if (!old || event.version > old.version ||
            (event.version === old.version && event.revision > old.revision)) {
            groups.set(event.id, event);
        }
    }
    groups.forEach((item) => {
        ordered.push(item);
    });
    ordered.sort((a, b) => {
        const left = a.name + '\u0000' + a.id;
        const right = b.name + '\u0000' + b.id;
        return left === right ? 0 : (left < right ? -1 : 1);
    });
    return ordered;
}
export function currentSpaces(events) {
    const current = currentGroups(events);
    const fallback = { id: DEFAULT_SPACE, name: '默认', version: 0, revision: '' };
    const first = current.find((item) => item.id === DEFAULT_SPACE) || fallback;
    return [first].concat(current.filter((item) => item.id !== DEFAULT_SPACE));
}
function nextEvent(groups, id, value, expected, revision, spaceId, kind) {
    const name = groupName(value, kind);
    const previous = groups.find((item) => item.id === id);
    const version = previous ? previous.version + 1 : 1;
    const item = { id: id, name: name, revision: revision, version: version };
    if (typeof id !== 'string' || typeof revision !== 'string' || !Number.isSafeInteger(version) ||
        !ID_PATTERN.test(id) || !ID_PATTERN.test(revision) || (previous && spaceOf(previous) !== spaceId) ||
        (previous ? previous.revision !== expected : expected !== '') || expected === revision) {
        throw new Error(kind + '已发生变化，请重新查看后再编辑');
    }
    if (groups.some((item) => item.id !== id && spaceOf(item) === spaceId && item.name === name)) {
        throw new Error('该' + kind + '已存在，请直接选择或更换名称');
    }
    if (spaceId !== DEFAULT_SPACE || previous?.spaceId !== undefined) {
        item.spaceId = spaceId;
        spaceOf(item);
    }
    return item;
}
export function nextGroup(groups, id, value, expected, revision, spaceId = DEFAULT_SPACE) {
    return nextEvent(groups, id, value, expected, revision, spaceId, '时间线');
}
export function nextSpace(spaces, id, value, expected, revision) {
    return nextEvent(currentSpaces(spaces), id, value, expected, revision, DEFAULT_SPACE, '空间');
}
export function groupRecords(records, id, spaceId = DEFAULT_SPACE) {
    const bound = records.filter((item) => id.length > 0 && item.timelineId === id && spaceOf(item) === spaceId);
    bound.sort((a, b) => {
        const dayA = a.ts.slice(0, 10);
        const dayB = b.ts.slice(0, 10);
        const difference = Date.parse(a.ts) - Date.parse(b.ts);
        if (dayA !== dayB) {
            return dayA < dayB ? -1 : 1;
        }
        return difference || (a.id === b.id ? 0 : (a.id < b.id ? -1 : 1));
    });
    return bound;
}
