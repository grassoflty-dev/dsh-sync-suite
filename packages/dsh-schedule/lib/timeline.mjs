const KEY_ORDER = [
    'id', 'ts', 'title', 'body', 'author', 'done', 'media',
    'ocr_text', 'ai_structured', 'ai_processed', 'ocr_time', 'opened_at', 'closed_at'
];
const KNOWN_KEYS = new Set(KEY_ORDER);
const MEDIA_FILE_RE = /^[0-9a-f]{16}\.jpg$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
function lineOf(source, index) {
    let line = 1;
    for (let i = 0; i < index; i += 1) {
        if (source[i] === '\n') {
            line += 1;
        }
    }
    return line;
}
function tsMillis(ts) {
    const value = Date.parse(ts);
    return Number.isNaN(value) ? Number.NaN : value;
}
function compareTs(left, right) {
    const a = tsMillis(left);
    const b = tsMillis(right);
    if (!Number.isNaN(a) && !Number.isNaN(b)) {
        return a === b ? 0 : (a < b ? -1 : 1);
    }
    if (left === right) {
        return 0;
    }
    return left < right ? -1 : 1;
}
function utf8Bytes(text) {
    const out = [];
    for (let i = 0; i < text.length; i += 1) {
        let cp = text.charCodeAt(i);
        if (cp >= 0xD800 && cp <= 0xDBFF) {
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
            if (next >= 0xDC00 && next <= 0xDFFF) {
                cp = 0x10000 + ((cp - 0xD800) << 10) + (next - 0xDC00);
                i += 1;
            }
            else {
                cp = 0xFFFD;
            }
        }
        else if (cp >= 0xDC00 && cp <= 0xDFFF) {
            cp = 0xFFFD;
        }
        if (cp < 0x80) {
            out.push(cp);
        }
        else if (cp < 0x800) {
            out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F));
        }
        else if (cp < 0x10000) {
            out.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
        }
        else {
            out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
        }
    }
    return out;
}
function byteCompare(a, b) {
    const left = utf8Bytes(a);
    const right = utf8Bytes(b);
    const len = Math.min(left.length, right.length);
    for (let i = 0; i < len; i += 1) {
        if (left[i] !== right[i]) {
            return left[i] < right[i] ? -1 : 1;
        }
    }
    return left.length === right.length ? 0 : (left.length < right.length ? -1 : 1);
}
export function canonicalRecordLine(record) {
    const source = record;
    const out = {};
    for (const key of KEY_ORDER) {
        if (hasOwn(source, key)) {
            out[key] = source[key];
        }
    }
    for (const key of Object.keys(source)) {
        if (!KNOWN_KEYS.has(key)) {
            out[key] = source[key];
        }
    }
    return JSON.stringify(out);
}
export const V1_ONLY_RECORD_FIELDS = ['attachments'];
export function isV1OnlyRecordField(key) {
    return V1_ONLY_RECORD_FIELDS.indexOf(key) >= 0;
}
export function withoutV1OnlyFields(record) {
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
        return record;
    }
    const source = record;
    const keys = Object.keys(source);
    let dirty = false;
    for (let i = 0; i < keys.length; i += 1) {
        if (isV1OnlyRecordField(keys[i])) {
            dirty = true;
            break;
        }
    }
    if (!dirty) {
        return record;
    }
    const out = {};
    for (let i = 0; i < keys.length; i += 1) {
        if (isV1OnlyRecordField(keys[i])) {
            continue;
        }
        out[keys[i]] = source[keys[i]];
    }
    return out;
}
export function sortRecordsForWrite(records) {
    const sorted = records.slice();
    sorted.sort((left, right) => {
        const delta = compareTs(left.ts, right.ts);
        if (delta !== 0) {
            return delta;
        }
        if (left.id === right.id) {
            return 0;
        }
        return left.id < right.id ? -1 : 1;
    });
    return sorted;
}
export function timelineDayPath(date) {
    return `timeline/${date}/records.json`;
}
function describeRecordProblem(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return '记录必须是 JSON 对象';
    }
    const record = value;
    if (record.spaceId !== undefined && (typeof record.spaceId !== 'string' || !/^[0-9a-f]{32}$/.test(record.spaceId))) {
        return '空间标识无效';
    }
    if (typeof record.id !== 'string' || record.id.trim().length === 0) {
        return '缺少字段 id（非空字符串）';
    }
    if (typeof record.ts !== 'string' || record.ts.trim().length === 0) {
        return '缺少字段 ts（ISO 8601 字符串）';
    }
    if (typeof record.title !== 'string') {
        return '缺少字段 title（字符串）';
    }
    if (typeof record.body !== 'string') {
        return '缺少字段 body（字符串）';
    }
    if (typeof record.author !== 'string') {
        return '缺少字段 author（字符串）';
    }
    if (typeof record.done !== 'boolean') {
        return '缺少字段 done（布尔）';
    }
    if (!Array.isArray(record.media)) {
        return '缺少字段 media（数组）';
    }
    if (typeof record.ai_processed !== 'boolean') {
        return '缺少字段 ai_processed（布尔）';
    }
    if (typeof record.opened_at !== 'string') {
        return '缺少字段 opened_at（字符串）';
    }
    for (const key of ['ocr_text', 'ai_structured', 'ocr_time', 'closed_at']) {
        const value = record[key];
        if (value !== undefined && value !== null && typeof value !== 'string') {
            return `字段 ${key} 必须是字符串`;
        }
    }
    return null;
}
function validMedia(value, line, errors) {
    const kept = [];
    const source = Array.isArray(value) ? value : [];
    for (let i = 0; i < source.length; i += 1) {
        const item = source[i];
        let problem = null;
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            problem = '必须是 {file,sha256,pageIndex} 对象';
        }
        else {
            const media = item;
            if (typeof media.file !== 'string' || !MEDIA_FILE_RE.test(media.file)) {
                problem = `media[${i}].file 必须是不含路径的 <hex16>.jpg 裸文件名`;
            }
            else if (typeof media.sha256 !== 'string' || !SHA256_RE.test(media.sha256)) {
                problem = `media[${i}].sha256 必须是 64 位小写十六进制字符串`;
            }
            else if (!Number.isInteger(media.pageIndex) || media.pageIndex < 0) {
                problem = `media[${i}].pageIndex 必须是非负整数`;
            }
        }
        if (problem === null) {
            kept.push(item);
        }
        else {
            errors.push({ line: line, message: problem });
        }
    }
    return kept;
}
function consumeBlock(block, line, errors, out) {
    let parsed;
    try {
        parsed = JSON.parse(block);
    }
    catch (error) {
        errors.push({ line: line, message: `记录行不是合法 JSON：${errorText(error)}` });
        return;
    }
    const problem = describeRecordProblem(parsed);
    if (problem !== null) {
        errors.push({ line: line, message: `字段校验失败：${problem}` });
        return;
    }
    const record = parsed;
    record.media = validMedia(record.media, line, errors);
    out.push(record);
}
function extractRecords(source, openBracket, errors) {
    const out = [];
    const elements = [];
    let arrayDepth = 1;
    let braceDepth = 0;
    let inString = false;
    let escaped = false;
    let elemStart = -1;
    const topLevel = () => arrayDepth === 1 && braceDepth === 0;
    for (let i = openBracket + 1; i < source.length; i += 1) {
        const ch = source[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (ch === '\\') {
                escaped = true;
            }
            else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            if (topLevel() && elemStart < 0) {
                elemStart = i;
            }
            inString = true;
            continue;
        }
        if (ch === '{') {
            if (topLevel() && elemStart < 0) {
                elemStart = i;
            }
            braceDepth += 1;
            continue;
        }
        if (ch === '}') {
            if (braceDepth > 0) {
                braceDepth -= 1;
            }
            continue;
        }
        if (ch === '[') {
            if (topLevel() && elemStart < 0) {
                elemStart = i;
            }
            arrayDepth += 1;
            continue;
        }
        if (ch === ']') {
            arrayDepth -= 1;
            if (arrayDepth === 0) {
                if (elemStart >= 0) {
                    elements.push({ start: elemStart, end: i });
                }
                break;
            }
            continue;
        }
        if (ch === ',' && topLevel()) {
            if (elemStart >= 0) {
                elements.push({ start: elemStart, end: i });
                elemStart = -1;
            }
            continue;
        }
        if (topLevel() && elemStart < 0 && !/\s/.test(ch)) {
            elemStart = i;
        }
    }
    for (const range of elements) {
        const text = source.slice(range.start, range.end).trim();
        if (text.length === 0) {
            continue;
        }
        if (text.startsWith('{')) {
            consumeBlock(text, lineOf(source, range.start), errors, out);
        }
        else {
            errors.push({
                line: lineOf(source, range.start),
                message: `records 数组中的非对象元素被跳过：${text.slice(0, 40)}`
            });
        }
    }
    return out;
}
function extractTopArray(source, prefix, key) {
    const regex = new RegExp(`"${key}"\\s*:\\s*\\[`);
    const match = regex.exec(prefix);
    if (match === null) {
        return [];
    }
    const start = match.index + match[0].length - 1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i += 1) {
        const ch = source[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (ch === '\\') {
                escaped = true;
            }
            else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === '[') {
            depth += 1;
            continue;
        }
        if (ch === ']') {
            depth -= 1;
            if (depth === 0) {
                try {
                    const parsed = JSON.parse(source.slice(start, i + 1));
                    if (Array.isArray(parsed)) {
                        return parsed.filter((value) => typeof value === 'string');
                    }
                }
                catch {
                    return [];
                }
                return [];
            }
        }
    }
    return [];
}
function foldDuplicateIds(records) {
    const byId = new Map();
    for (const record of records) {
        const group = byId.get(record.id);
        if (group === undefined) {
            byId.set(record.id, [record]);
        }
        else {
            group.push(record);
        }
    }
    const folded = [];
    const resolutions = [];
    let duplicates = 0;
    for (const [id, group] of byId) {
        let winner = group[0];
        let winnerLine = canonicalRecordLine(winner);
        let winnerTs = winner.ts;
        let losers = [];
        const emit = () => {
            if (losers.length === 0) {
                return;
            }
            const reason = losers.every((line) => line === winnerLine) ? 'identical' : 'equal-ts-byte-order';
            resolutions.push({ id: id, ts: winnerTs, winner: winnerLine, losers: losers.slice(), reason: reason });
            losers = [];
        };
        for (let k = 1; k < group.length; k += 1) {
            const candidate = group[k];
            const delta = compareTs(candidate.ts, winner.ts);
            if (delta > 0) {
                emit();
                winner = candidate;
                winnerLine = canonicalRecordLine(candidate);
                winnerTs = candidate.ts;
                continue;
            }
            if (delta < 0) {
                continue;
            }
            const candidateLine = canonicalRecordLine(candidate);
            const cmp = byteCompare(candidateLine, winnerLine);
            if (cmp > 0) {
                losers.push(winnerLine);
                winner = candidate;
                winnerLine = candidateLine;
                winnerTs = candidate.ts;
            }
            else {
                losers.push(candidateLine);
                if (cmp === 0) {
                    duplicates += 1;
                }
            }
        }
        emit();
        folded.push(winner);
    }
    return { records: folded, resolutions: resolutions, duplicates: duplicates };
}
export function parseTimelineDay(text, expectedDate) {
    const errors = [];
    const source = typeof text === 'string' ? text : '';
    if (source.trim().length === 0) {
        return {
            day: { date: expectedDate, open: [], allRecords: [] },
            errors: errors, resolutions: [], duplicates: 0
        };
    }
    const recordsMatch = /"records"\s*:\s*\[/.exec(source);
    const prefix = recordsMatch === null ? source : source.slice(0, recordsMatch.index);
    const dateMatch = /"date"\s*:\s*"([^"]*)"/.exec(prefix);
    const fileDate = dateMatch === null ? expectedDate : dateMatch[1];
    const open = extractTopArray(source, prefix, 'open');
    if (fileDate !== expectedDate) {
        errors.push({
            line: dateMatch === null ? 1 : lineOf(source, dateMatch.index),
            message: `date 字段 ${JSON.stringify(fileDate)} 与目录日期 ${JSON.stringify(expectedDate)} 不符，按目录日期处理`
        });
    }
    if (recordsMatch === null) {
        let isObject = false;
        try {
            const parsed = JSON.parse(source);
            isObject = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
        }
        catch {
            isObject = false;
        }
        if (!isObject) {
            errors.push({ line: 1, message: 'records.json 顶层不是合法 JSON 对象' });
            return { day: null, errors: errors, resolutions: [], duplicates: 0 };
        }
        errors.push({ line: 1, message: 'records.json 缺少 records 数组' });
        return {
            day: { date: expectedDate, open: open, allRecords: [] },
            errors: errors, resolutions: [], duplicates: 0
        };
    }
    const openBracket = recordsMatch.index + recordsMatch[0].length - 1;
    const folded = foldDuplicateIds(extractRecords(source, openBracket, errors));
    return {
        day: { date: expectedDate, open: open, allRecords: folded.records },
        errors: errors, resolutions: folded.resolutions, duplicates: folded.duplicates
    };
}
export function parseLedger(text) {
    const entries = [];
    const errors = [];
    const source = typeof text === 'string' ? text : '';
    if (source.length === 0) {
        return { entries: entries, errors: errors };
    }
    const lines = source.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
        const raw = lines[i].trim();
        if (raw.length === 0) {
            continue;
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch (error) {
            errors.push({ line: i + 1, message: `不是合法 JSON：${errorText(error)}` });
            continue;
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            errors.push({ line: i + 1, message: '账本条目必须是 JSON 对象' });
            continue;
        }
        const row = parsed;
        if (typeof row.id !== 'string' || row.id.length === 0) {
            errors.push({ line: i + 1, message: '缺少字段 id（非空字符串）' });
            continue;
        }
        if (typeof row.ts !== 'string' || row.ts.length === 0) {
            errors.push({ line: i + 1, message: '缺少字段 ts（非空字符串）' });
            continue;
        }
        const entry = { id: row.id, ts: row.ts };
        if (typeof row.deletedAt === 'string') {
            entry.deletedAt = row.deletedAt;
        }
        if (typeof row.restoredAt === 'string') {
            entry.restoredAt = row.restoredAt;
        }
        entries.push(entry);
    }
    return { entries: entries, errors: errors };
}
export function parseSchemaMarker(text) {
    let parsed;
    try {
        parsed = JSON.parse(typeof text === 'string' ? text : '');
    }
    catch (error) {
        return { ok: false, version: null, reason: `schema.json 不是合法 JSON：${errorText(error)}` };
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, version: null, reason: 'schema.json 顶层必须是 JSON 对象' };
    }
    const marker = parsed;
    if (!hasOwn(marker, 'schemaVersion')) {
        return { ok: false, version: null, reason: 'schema.json 缺少 schemaVersion 字段' };
    }
    const version = marker.schemaVersion;
    if (typeof version !== 'number' || !Number.isFinite(version)) {
        return {
            ok: false,
            version: null,
            reason: `schemaVersion 必须是数字，实际为 ${typeof version}`
        };
    }
    if (version !== 2) {
        return { ok: false, version: version, reason: `不支持的 schemaVersion：${version}（仅支持 2）` };
    }
    return { ok: true, version: 2, reason: '' };
}
export function deletionState(id, deletions, restores) {
    let deletedTs = null;
    for (let i = 0; i < deletions.length; i += 1) {
        const entry = deletions[i];
        if (entry.id === id && (deletedTs === null || compareTs(entry.ts, deletedTs) > 0)) {
            deletedTs = entry.ts;
        }
    }
    if (deletedTs === null) {
        return 'visible';
    }
    let restoredTs = null;
    for (let i = 0; i < restores.length; i += 1) {
        const entry = restores[i];
        if (entry.id === id && (restoredTs === null || compareTs(entry.ts, restoredTs) > 0)) {
            restoredTs = entry.ts;
        }
    }
    if (restoredTs !== null && compareTs(restoredTs, deletedTs) > 0) {
        return 'visible';
    }
    return 'deleted';
}
export function visibleRecords(day, deletions, restores) {
    const out = [];
    for (let i = 0; i < day.allRecords.length; i += 1) {
        const record = day.allRecords[i];
        if (deletionState(record.id, deletions, restores) === 'visible') {
            out.push(record);
        }
    }
    return out;
}
export function openRecords(day, deletions, restores) {
    return visibleRecords(day, deletions, restores).filter((record) => {
        const closed = record.closed_at;
        return closed === undefined || closed === null || (typeof closed === 'string' && closed.trim().length === 0);
    });
}
