import { nowIso, nextTsSameDate } from './date.mjs';
function isValidDateKey(dateKey) {
    if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
        return false;
    }
    const year = Number(dateKey.slice(0, 4));
    const month = Number(dateKey.slice(5, 7));
    const day = Number(dateKey.slice(8, 10));
    if (year < 1 || year > 9999) {
        return false;
    }
    const probe = new Date(year, month - 1, day);
    return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
}
function clockOf(now) {
    return now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
}
export function tsForDate(dateKey, now = new Date()) {
    if (!isValidDateKey(dateKey)) {
        return '';
    }
    return `${dateKey}${nowIso(clockOf(now)).slice(10)}`;
}
export function resolveSaveTs(originalTs, chosenDate, now = new Date()) {
    const clock = clockOf(now);
    const original = typeof originalTs === 'string' ? originalTs : '';
    if (original.trim().length === 0) {
        const ts = tsForDate(chosenDate, clock);
        if (ts.length === 0) {
            return { ok: false, ts: '', reason: '日期不合法：请为新建记录选择有效日期（YYYY-MM-DD）' };
        }
        return { ok: true, ts, reason: '' };
    }
    if (Number.isNaN(Date.parse(original))) {
        return { ok: false, ts: '', reason: '原记录时间戳无法解析，无法安全保存：请返回列表重试' };
    }
    return { ok: true, ts: nextTsSameDate(original, clock), reason: '' };
}
