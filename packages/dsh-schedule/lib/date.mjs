function pad2(value) {
    return value < 10 ? `0${value}` : `${value}`;
}
export function localDateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}
function offsetMinutes(date) {
    return -date.getTimezoneOffset();
}
export function nowIso(date = new Date()) {
    const offset = offsetMinutes(date);
    const sign = offset >= 0 ? '+' : '-';
    const abs = Math.abs(offset);
    const text = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
        `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}` +
        `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
    return text;
}
export function formatClock(iso) {
    const text = typeof iso === 'string' ? iso.trim() : '';
    const matched = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})/.exec(text);
    if (matched !== null) {
        return `${matched[1]}:${matched[2]}`;
    }
    const millis = Date.parse(text);
    if (Number.isNaN(millis)) {
        return '';
    }
    const date = new Date(millis);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
function clockMillis(iso) {
    const matched = /T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(iso);
    if (matched === null) {
        return -1;
    }
    const millis = matched[4] === undefined ? 0 : Number(matched[4].padEnd(3, '0'));
    return (Number(matched[1]) * 3600 + Number(matched[2]) * 60 + Number(matched[3])) * 1000 + millis;
}
export function nextTsSameDate(originalTs, now = new Date()) {
    if (typeof originalTs !== 'string' || Number.isNaN(Date.parse(originalTs))) {
        return nowIso(now);
    }
    const date = /^\d{4}-\d{2}-\d{2}/.test(originalTs) ? originalTs.slice(0, 10) : localDateKey(now);
    const originalClock = clockMillis(originalTs);
    const nowClock = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) * 1000 + now.getMilliseconds();
    const limit = 24 * 3600 * 1000 - 1;
    let target = Math.max(nowClock, originalClock < 0 ? 0 : originalClock + 1);
    if (target > limit) {
        target = limit;
    }
    const hours = Math.floor(target / 3600000);
    const minutes = Math.floor((target % 3600000) / 60000);
    const seconds = Math.floor((target % 60000) / 1000);
    const millis = target % 1000;
    const offset = offsetMinutes(now);
    const sign = offset >= 0 ? '+' : '-';
    const abs = Math.abs(offset);
    const fraction = millis === 0 ? '' : `.${`${millis}`.padStart(3, '0')}`;
    return (`${date}T${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}${fraction}` +
        `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`);
}
