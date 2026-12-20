import { canonicalRecordLine, sortRecordsForWrite, parseTimelineDay, withoutV1OnlyFields } from './timeline.mjs';
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
function isCalendarDate(date) {
    if (!DATE_KEY_RE.test(date)) {
        return false;
    }
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    if (year < 1 || year > 9999 || month < 1 || month > 12) {
        return false;
    }
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day >= 1 && day <= monthDays[month - 1];
}
const TS_SHAPE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
export function tsMillis(ts) {
    if (typeof ts !== 'string' || ts.length === 0) {
        return null;
    }
    const value = Date.parse(ts);
    return Number.isFinite(value) ? value : null;
}
export function isValidTsShape(ts) {
    if (typeof ts !== 'string' || !TS_SHAPE_RE.test(ts)) {
        return false;
    }
    return tsMillis(ts) !== null;
}
function summaryMillis(text) {
    if (typeof text !== 'string' || text.length === 0) {
        return null;
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return null;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const generated = parsed.generatedAt;
    if (typeof generated !== 'number' || !Number.isFinite(generated)) {
        return null;
    }
    return generated;
}
export function isNewerSummaryText(oldText, nextText) {
    const next = summaryMillis(nextText);
    if (next === null) {
        return false;
    }
    const old = summaryMillis(oldText);
    if (old === null) {
        return true;
    }
    return next > old;
}
function fail(reason) {
    return { ok: false, text: '', open: [], reason: reason };
}
export function openIdsOf(records) {
    const out = [];
    for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        const closed = record.closed_at;
        const isOpen = closed === undefined || closed === null ||
            (typeof closed === 'string' && closed.trim().length === 0);
        if (isOpen) {
            out.push(record.id);
        }
    }
    return out;
}
export function buildRecordsText(date, records) {
    if (!isCalendarDate(date)) {
        return '';
    }
    const cleaned = [];
    for (let index = 0; index < records.length; index += 1) {
        cleaned.push(withoutV1OnlyFields(records[index]));
    }
    const sorted = sortRecordsForWrite(cleaned);
    const lines = [];
    lines.push('{');
    lines.push(`  "date": ${JSON.stringify(date)},`);
    lines.push(`  "open": ${JSON.stringify(openIdsOf(sorted))},`);
    lines.push('  "records": [');
    for (let i = 0; i < sorted.length; i += 1) {
        const comma = i < sorted.length - 1 ? ',' : '';
        lines.push(`  ${canonicalRecordLine(sorted[i])}${comma}`);
    }
    lines.push('  ]');
    lines.push('}');
    const text = `${lines.join('\n')}\n`;
    const parsed = parseTimelineDay(text, date);
    if (parsed.day === null || parsed.errors.length > 0) {
        return '';
    }
    return text;
}
function hasClosedAt(record) {
    const value = record.closed_at;
    return typeof value === 'string' && value.trim().length > 0;
}
function wasClosedAndNowOpen(records, incoming) {
    if (hasClosedAt(incoming)) {
        return false;
    }
    let latestTs = null;
    let latestClosed = false;
    for (let i = 0; i < records.length; i += 1) {
        const existing = records[i];
        if (existing.id !== incoming.id) {
            continue;
        }
        const at = tsMillis(existing.ts);
        if (at === null) {
            continue;
        }
        if (latestTs === null || at > latestTs) {
            latestTs = at;
            latestClosed = hasClosedAt(existing);
        }
    }
    return latestClosed;
}
export function planUpsert(date, records, record) {
    if (!isCalendarDate(date)) {
        return fail(`非法日期：${date}`);
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
        return fail('记录必须是 JSON 对象');
    }
    if (typeof record.id !== 'string' || record.id.trim().length === 0) {
        return fail('记录 id 必须是非空字符串');
    }
    if (!isValidTsShape(record.ts)) {
        return fail('记录 ts 形状不合法（需 YYYY-MM-DDTHH:mm:ss 且可解析）');
    }
    const reopened = wasClosedAndNowOpen(records, record);
    const incoming = reopened ? { ...record, opened_at: record.ts } : record;
    const next = [];
    for (let i = 0; i < records.length; i += 1) {
        if (records[i].id !== record.id) {
            next.push(records[i]);
        }
    }
    next.push(incoming);
    const text = buildRecordsText(date, next);
    if (text.length === 0) {
        return fail('规范化后的记录文本无法通过解析自检');
    }
    return { ok: true, text: text, open: openIdsOf(next), reason: '' };
}
export function planRemove(date, records, id) {
    if (!isCalendarDate(date)) {
        return fail(`非法日期：${date}`);
    }
    if (typeof id !== 'string' || id.trim().length === 0) {
        return fail('记录 id 必须是非空字符串');
    }
    const next = [];
    for (let i = 0; i < records.length; i += 1) {
        if (records[i].id !== id) {
            next.push(records[i]);
        }
    }
    const text = buildRecordsText(date, next);
    if (text.length === 0) {
        return fail('规范化后的记录文本无法通过解析自检');
    }
    return { ok: true, text: text, open: openIdsOf(next), reason: '' };
}
export function canPurge(records, deleteLedger, id) {
    if (typeof id !== 'string' || id.length === 0) {
        return false;
    }
    let inRecords = false;
    for (let i = 0; i < records.length; i += 1) {
        if (records[i].id === id) {
            inRecords = true;
            break;
        }
    }
    if (!inRecords) {
        return false;
    }
    for (let i = 0; i < deleteLedger.length; i += 1) {
        if (deleteLedger[i].id === id) {
            return true;
        }
    }
    return false;
}
export function ledgerDeleteLine(id, ts, deletedAt) {
    if (id.length === 0 || ts.length === 0 || deletedAt.length === 0) {
        return '';
    }
    return JSON.stringify({ id: id, ts: ts, deletedAt: deletedAt });
}
export function ledgerRestoreLine(id, ts, restoredAt) {
    if (id.length === 0 || ts.length === 0 || restoredAt.length === 0) {
        return '';
    }
    return JSON.stringify({ id: id, ts: ts, restoredAt: restoredAt });
}
