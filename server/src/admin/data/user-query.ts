import { ObjectId } from 'mongodb';
import { HttpError } from '../common';

export type UserFilter = { field: string; op: string; type: string; value?: string };
export type FieldInfo = { path: string; types: string[] };
export type SearchProfile = {
    textFields: string[];
    emailFields?: string[];
    idFields?: string[];
    ipFields?: string[];
    numberFields: string[];
    dateFields: string[];
    booleanFields?: string[];
};

const operators = new Set(['contains', 'notContains', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists', 'missing']);
const types = new Set(['string', 'number', 'boolean', 'date', 'null', 'objectId']);
const secret = /token|password|passwd|secret|cookie|authorization|credential|api[_-]?key|private[_-]?key/i;
const excludedSearchRoot = /^(?:sigma|cards)(?:\.|$)/i;

export const hiddenField = (field: string): boolean =>
    field.split('.').some((part) => ['__v', '_bsontype', '__proto__', 'prototype', 'constructor'].includes(part) || secret.test(part));

export const isExcludedFromGlobalSearch = (field: string): boolean =>
    hiddenField(field) || field.split('.').some((part) => excludedSearchRoot.test(part));

export function validField(field: unknown): string {
    if (typeof field !== 'string' || field.length > 400 || !/^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*$/u.test(field) || hiddenField(field)) {
        throw new HttpError(400, 'Invalid or protected field.');
    }
    return field;
}

export function parseUserQuery(query: Record<string, unknown>): { q: string; searchField: string; filters: UserFilter[] } {
    const q = query.q ?? '';
    if (typeof q !== 'string' || q.length > 200) throw new HttpError(400, 'Search must be 200 characters or fewer.');
    const searchField = query.searchField === undefined || query.searchField === '' ? '' : validField(query.searchField);
    let filters: unknown = [];
    if (query.filters !== undefined) {
        if (typeof query.filters !== 'string' || query.filters.length > 16000) throw new HttpError(400, 'Invalid filters.');
        try {
            filters = JSON.parse(query.filters);
        } catch {
            throw new HttpError(400, 'Invalid filters.');
        }
    }
    if (!Array.isArray(filters) || filters.length > 20) throw new HttpError(400, 'At most 20 filters are allowed.');
    for (const filter of filters) {
        if (
            !filter ||
            typeof filter !== 'object' ||
            Array.isArray(filter) ||
            Object.keys(filter).some((key) => !['field', 'op', 'type', 'value'].includes(key))
        )
            throw new HttpError(400, 'Invalid filter.');
        validField(filter.field);
        if (
            !operators.has(filter.op) ||
            !types.has(filter.type) ||
            (filter.value !== undefined && (typeof filter.value !== 'string' || filter.value.length > 1000))
        )
            throw new HttpError(400, 'Invalid filter operator or value.');
        if (['contains', 'notContains'].includes(filter.op)) {
            if (!filter.value?.trim()) throw new HttpError(400, 'Contains filters require a value.');
        } else if (!['exists', 'missing'].includes(filter.op)) filterValue(filter);
    }
    return { q: q.trim(), searchField, filters: filters as UserFilter[] };
}

export function filterValue(filter: UserFilter): string | number | boolean | Date | ObjectId | null {
    const value = filter.value ?? '';
    if (filter.type === 'null') return null;
    if (filter.type === 'number') {
        if (!value.trim() || !Number.isFinite(Number(value))) throw new HttpError(400, 'Invalid numeric filter.');
        return Number(value);
    }
    if (filter.type === 'boolean') {
        if (!['true', 'false'].includes(value)) throw new HttpError(400, 'Boolean filters require true or false.');
        return value === 'true';
    }
    if (filter.type === 'date') {
        if (!value || !Number.isFinite(Date.parse(value))) throw new HttpError(400, 'Invalid date filter.');
        return new Date(value);
    }
    if (filter.type === 'objectId') {
        if (!/^[a-f\d]{24}$/i.test(value)) throw new HttpError(400, 'Invalid ObjectId filter.');
        return new ObjectId(value);
    }
    return value;
}

export function visibleData(value: unknown): unknown {
    if (value == null || typeof value !== 'object') return value;
    if (value instanceof Date) return value.toISOString();
    if (value instanceof ObjectId) return value.toHexString();
    if ('toObject' in value && typeof value.toObject === 'function') return visibleData(value.toObject());
    if (Array.isArray(value)) return value.map(visibleData);
    return Object.fromEntries(
        Object.entries(value)
            .filter(([key]) => !hiddenField(key))
            .map(([key, entry]) => [key, visibleData(entry)])
    );
}

export function fieldCatalog(rows: unknown[]): FieldInfo[] {
    const fields = new Map<string, Set<string>>();
    const walk = (value: unknown, prefix = '', depth = 0): void => {
        if (!value || typeof value !== 'object' || depth > 16) return;
        for (const [key, entry] of Object.entries(value)) {
            const path = prefix ? `${prefix}.${key}` : key;
            if (hiddenField(path)) continue;
            const type =
                entry == null
                    ? 'null'
                    : entry instanceof ObjectId
                      ? 'objectId'
                      : entry instanceof Date
                        ? 'date'
                        : Array.isArray(entry)
                          ? 'array'
                          : typeof entry;
            if (!fields.has(path)) fields.set(path, new Set());
            fields.get(path)!.add(type);
            if (type === 'object') walk(entry, path, depth + 1);
            if (type === 'array')
                for (const child of entry as unknown[]) if (child && typeof child === 'object') walk(child, path, depth + 1);
        }
    };
    rows.forEach((row) => walk(row));
    return [...fields].sort(([a], [b]) => a.localeCompare(b)).map(([path, types]) => ({ path, types: [...types] }));
}

export function mergeFieldCatalogs(...catalogs: FieldInfo[][]): FieldInfo[] {
    const fields = new Map<string, Set<string>>();
    for (const catalog of catalogs) {
        for (const field of catalog) {
            if (hiddenField(field.path)) continue;
            if (!fields.has(field.path)) fields.set(field.path, new Set());
            for (const type of field.types) fields.get(field.path)!.add(type);
        }
    }
    return [...fields].sort(([a], [b]) => a.localeCompare(b)).map(([path, types]) => ({ path, types: [...types] }));
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV4_PREFIX_RE = /^(?:\d{1,3}\.){1,3}\d{0,3}$/;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i;
const EURO_DAY_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const US_DAY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const MONTH_NAME_RE = /[a-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[a-z]{3,9}\s+\d{4}/i;
const DISCORD_ID_RE = /^\d{17,20}$/;

const DEFAULT_PROFILE: SearchProfile = {
    textFields: ['fullName', 'givenName', 'nick', 'email', 'clan', 'username'],
    emailFields: ['email'],
    idFields: ['_id', 'clan'],
    ipFields: ['ip'],
    numberFields: ['level', 'gold', 'subscription', 'lastAuth'],
    dateFields: ['createTime', 'updateTime', 'lastAuth', 'subscription', 'lastOnline', 'create_time'],
    booleanFields: ['online', 'visible'],
};

type DateRange = { start: Date; end: Date; stringPrefixes: string[] };

function parseDateSearch(q: string): DateRange | null {
    const dayMatch = ISO_DAY_RE.exec(q);
    if (dayMatch) {
        const [y, m, d] = [Number(dayMatch[1]), Number(dayMatch[2]), Number(dayMatch[3])];
        if (m < 1 || m > 12 || d < 1 || d > 31) return null;
        const start = new Date(Date.UTC(y, m - 1, d));
        if (start.getUTCFullYear() !== y || start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return null;
        const end = new Date(Date.UTC(y, m - 1, d + 1));
        return { start, end, stringPrefixes: [`${dayMatch[1]}-${dayMatch[2]}-${dayMatch[3]}`] };
    }

    const monthMatch = ISO_MONTH_RE.exec(q);
    if (monthMatch) {
        const [y, m] = [Number(monthMatch[1]), Number(monthMatch[2])];
        if (m < 1 || m > 12) return null;
        const start = new Date(Date.UTC(y, m - 1, 1));
        const end = new Date(Date.UTC(y, m, 1));
        return { start, end, stringPrefixes: [`${monthMatch[1]}-${monthMatch[2]}`] };
    }

    const dtMatch = ISO_DATETIME_RE.exec(q);
    if (dtMatch) {
        const normalized = q.includes('T') || q.includes('t') ? q : q.replace(' ', 'T');
        const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`;
        const parsed = Date.parse(withZone);
        if (!Number.isFinite(parsed)) return null;
        const hasSeconds = dtMatch[6] !== undefined;
        const start = new Date(parsed);
        const end = new Date(parsed + (hasSeconds ? 1000 : 60_000));
        const prefix = `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]}T${dtMatch[4]}:${dtMatch[5]}${hasSeconds ? `:${dtMatch[6]}` : ''}`;
        return { start, end, stringPrefixes: [prefix] };
    }

    const euroMatch = EURO_DAY_RE.exec(q);
    if (euroMatch) {
        const [d, m, y] = [Number(euroMatch[1]), Number(euroMatch[2]), Number(euroMatch[3])];
        if (m < 1 || m > 12 || d < 1 || d > 31) return null;
        const start = new Date(Date.UTC(y, m - 1, d));
        if (start.getUTCFullYear() !== y || start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return null;
        const end = new Date(Date.UTC(y, m - 1, d + 1));
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        return { start, end, stringPrefixes: [iso] };
    }

    const usMatch = US_DAY_RE.exec(q);
    if (usMatch) {
        const [m, d, y] = [Number(usMatch[1]), Number(usMatch[2]), Number(usMatch[3])];
        if (m < 1 || m > 12 || d < 1 || d > 31) return null;
        const start = new Date(Date.UTC(y, m - 1, d));
        if (start.getUTCFullYear() !== y || start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return null;
        const end = new Date(Date.UTC(y, m - 1, d + 1));
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        return { start, end, stringPrefixes: [iso] };
    }

    if (MONTH_NAME_RE.test(q)) {
        const parsed = Date.parse(`${q} UTC`);
        if (!Number.isFinite(parsed)) return null;
        const base = new Date(parsed);
        const start = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()));
        const end = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + 1));
        const iso = start.toISOString().slice(0, 10);
        return { start, end, stringPrefixes: [iso] };
    }

    return null;
}

type SearchIntent =
    | { kind: 'objectId'; value: string }
    | { kind: 'email'; value: string }
    | { kind: 'ip'; value: string; exact: boolean }
    | { kind: 'boolean'; value: boolean; raw: string }
    | { kind: 'date'; range: DateRange }
    | { kind: 'number'; value: number; raw: string }
    | { kind: 'text'; value: string };

function detectSearchIntent(q: string): SearchIntent {
    if (OBJECT_ID_RE.test(q)) return { kind: 'objectId', value: q };
    if (EMAIL_RE.test(q)) return { kind: 'email', value: q };
    if (IPV4_RE.test(q)) return { kind: 'ip', value: q, exact: true };
    if (q.includes('.') && IPV4_PREFIX_RE.test(q) && q.split('.').length >= 3) return { kind: 'ip', value: q, exact: false };
    const lower = q.toLowerCase();
    if (lower === 'true' || lower === 'false') return { kind: 'boolean', value: lower === 'true', raw: q };
    const dateRange = parseDateSearch(q);
    if (dateRange) return { kind: 'date', range: dateRange };
    if (NUMBER_RE.test(q)) {
        const num = Number(q);
        if (Number.isFinite(num)) return { kind: 'number', value: num, raw: q };
    }
    return { kind: 'text', value: q };
}

function mongoDateRangeClauses(field: string, range: DateRange): Record<string, unknown>[] {
    const startMs = range.start.getTime();
    const endMs = range.end.getTime();
    const clauses: Record<string, unknown>[] = [
        { [field]: { $gte: range.start, $lt: range.end } },
        { [field]: { $gte: startMs, $lt: endMs } },
    ];
    for (const prefix of range.stringPrefixes) {
        clauses.push({ [field]: { $regex: `^${escapeRegex(prefix)}` } });
    }
    return clauses;
}

function mongoGlobalSearch(q: string, profile: SearchProfile): Record<string, unknown> {
    const intent = detectSearchIntent(q);
    const clauses: Record<string, unknown>[] = [];
    const safeTextFields = profile.textFields.filter((f) => !isExcludedFromGlobalSearch(f));
    const safeNumberFields = profile.numberFields.filter((f) => !isExcludedFromGlobalSearch(f));
    const safeDateFields = profile.dateFields.filter((f) => !isExcludedFromGlobalSearch(f));
    const safeIdFields = (profile.idFields ?? []).filter((f) => !hiddenField(f));
    const safeEmailFields = (profile.emailFields ?? []).filter((f) => !isExcludedFromGlobalSearch(f));
    const safeIpFields = (profile.ipFields ?? []).filter((f) => !isExcludedFromGlobalSearch(f));
    const safeBoolFields = (profile.booleanFields ?? []).filter((f) => !isExcludedFromGlobalSearch(f));

    if (intent.kind === 'objectId') {
        const oid = new ObjectId(intent.value);
        for (const field of safeIdFields) {
            if (field === '_id' || field.endsWith('._id')) clauses.push({ [field]: oid });
            clauses.push({ [field]: intent.value });
        }
        if (!clauses.length) clauses.push({ _id: oid });
        return clauses.length === 1 ? clauses[0] : { $or: clauses };
    }

    if (intent.kind === 'email') {
        const pattern = new RegExp(escapeRegex(intent.value), 'i');
        const targets = safeEmailFields.length ? safeEmailFields : safeTextFields;
        for (const field of targets) clauses.push({ [field]: { $regex: pattern } });
        return clauses.length === 1 ? clauses[0] : { $or: clauses };
    }

    if (intent.kind === 'ip') {
        if (safeIpFields.length) {
            for (const field of safeIpFields) {
                clauses.push(intent.exact ? { [field]: intent.value } : { [field]: { $regex: `^${escapeRegex(intent.value)}` } });
            }
            return clauses.length === 1 ? clauses[0] : { $or: clauses };
        }
        // Fallback to text fields if this profile has no IP fields (e.g. a clan/nick with dots)
        const pattern = new RegExp(escapeRegex(intent.value), 'i');
        for (const field of safeTextFields) clauses.push({ [field]: { $regex: pattern } });
        return clauses.length === 1 ? clauses[0] : { $or: clauses };
    }

    if (intent.kind === 'boolean') {
        for (const field of safeBoolFields) clauses.push({ [field]: intent.value });
        const pattern = new RegExp(escapeRegex(intent.raw), 'i');
        for (const field of safeTextFields) clauses.push({ [field]: { $regex: pattern } });
        return clauses.length === 1 ? clauses[0] : { $or: clauses };
    }

    if (intent.kind === 'date') {
        for (const field of safeDateFields) clauses.push(...mongoDateRangeClauses(field, intent.range));
        if (!clauses.length) {
            const pattern = new RegExp(escapeRegex(q), 'i');
            for (const field of safeTextFields) clauses.push({ [field]: { $regex: pattern } });
        }
        return clauses.length === 1 ? clauses[0] : { $or: clauses };
    }

    if (intent.kind === 'number') {
        for (const field of safeNumberFields) clauses.push({ [field]: intent.value });
        if (DISCORD_ID_RE.test(intent.raw)) {
            for (const field of safeIdFields) {
                if (field !== '_id' && !field.endsWith('._id')) clauses.push({ [field]: intent.raw });
            }
        }
        if (!clauses.length) {
            // If this collection has no numeric fields (e.g. SigMod accounts), fall back to text fields
            const pattern = new RegExp(escapeRegex(intent.raw), 'i');
            for (const field of [...safeIdFields.filter((f) => f !== '_id' && !f.endsWith('._id')), ...safeTextFields]) {
                clauses.push({ [field]: { $regex: pattern } });
            }
        }
        return clauses.length === 1 ? clauses[0] : { $or: clauses };
    }

    const pattern = new RegExp(escapeRegex(intent.value), 'i');
    for (const field of safeTextFields) clauses.push({ [field]: { $regex: pattern } });
    return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

function mongoFieldContains(field: string, value: string): Record<string, unknown> {
    const intent = detectSearchIntent(value);
    const clauses: Record<string, unknown>[] = [];

    if (intent.kind === 'objectId') {
        clauses.push({ [field]: new ObjectId(intent.value) });
        clauses.push({ [field]: intent.value });
        return { $or: clauses };
    }

    if (intent.kind === 'date') {
        clauses.push(...mongoDateRangeClauses(field, intent.range));
        clauses.push({ [field]: { $regex: new RegExp(escapeRegex(value), 'i') } });
        return { $or: clauses };
    }

    if (intent.kind === 'number') {
        clauses.push({ [field]: intent.value });
        clauses.push({ [field]: { $regex: new RegExp(escapeRegex(value), 'i') } });
        return { $or: clauses };
    }

    if (intent.kind === 'boolean') {
        clauses.push({ [field]: intent.value });
        clauses.push({ [field]: { $regex: new RegExp(escapeRegex(value), 'i') } });
        return { $or: clauses };
    }

    return { [field]: { $regex: new RegExp(escapeRegex(value), 'i') } };
}

export function mongoUserQuery(
    input: ReturnType<typeof parseUserQuery>,
    profile: SearchProfile = DEFAULT_PROFILE
): Record<string, unknown> {
    const clauses: Record<string, unknown>[] = [];
    if (input.q) {
        clauses.push(input.searchField ? mongoFieldContains(input.searchField, input.q) : mongoGlobalSearch(input.q, profile));
    }
    for (const filter of input.filters) {
        const { field, op } = filter;
        if (op === 'exists' || op === 'missing') clauses.push({ [field]: { $exists: op === 'exists' } });
        else if (op === 'contains' || op === 'notContains') {
            const condition = mongoFieldContains(field, filter.value ?? '');
            clauses.push(op === 'contains' ? condition : { $nor: [condition] });
        } else {
            const value = filterValue(filter);
            if (filter.type === 'date' && value instanceof Date) {
                const startMs = value.getTime();
                const dateClauses: Record<string, unknown>[] = [
                    { [field]: { [`$${op}`]: value } },
                    { [field]: { [`$${op}`]: startMs } },
                ];
                if (op === 'eq') {
                    clauses.push({ $or: dateClauses });
                } else {
                    const expr = {
                        $let: {
                            vars: {
                                parsed: { $convert: { input: `$${field}`, to: 'date', onError: null, onNull: null } },
                            },
                            in: { $and: [{ $ne: ['$$parsed', null] }, { [`$${op}`]: ['$$parsed', value] }] },
                        },
                    };
                    clauses.push({ $expr: expr });
                }
            } else clauses.push({ [field]: { [`$${op}`]: value } });
            if (op === 'eq' && value === null) clauses.push({ [field]: { $exists: true } });
        }
    }
    return clauses.length ? { $and: clauses } : {};
}

function pathValues(value: unknown, path: string[]): unknown[] {
    if (!path.length) return [value];
    if (Array.isArray(value) && !/^\d+$/.test(path[0])) return value.flatMap((item) => pathValues(item, path));
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, path[0])) return [];
    return pathValues((value as Record<string, unknown>)[path[0]], path.slice(1));
}

function valueMatchesDateRange(value: unknown, range: DateRange): boolean {
    if (Array.isArray(value)) return value.some((v) => valueMatchesDateRange(v, range));
    const startMs = range.start.getTime();
    const endMs = range.end.getTime();
    if (value instanceof Date) {
        const t = value.getTime();
        return t >= startMs && t < endMs;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return value >= startMs && value < endMs;
    if (typeof value === 'string') {
        if (range.stringPrefixes.some((p) => value.startsWith(p))) return true;
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) && parsed >= startMs && parsed < endMs;
    }
    return false;
}

function valueContains(value: unknown, term: string): boolean {
    if (Array.isArray(value)) return value.some((v) => valueContains(v, term));
    if (value == null) return false;
    const lower = term.toLowerCase();
    if (value instanceof Date) return value.toISOString().toLowerCase().includes(lower);
    if (value instanceof ObjectId) return value.toHexString().toLowerCase().includes(lower);
    if (typeof value === 'object') return false;
    return String(value).toLowerCase().includes(lower);
}

function fieldMatchesIntent(row: Record<string, unknown>, field: string, intent: SearchIntent, raw: string): boolean {
    const values = pathValues(row, field.split('.'));
    if (!values.length) return false;
    switch (intent.kind) {
        case 'objectId':
            return values.some((v) =>
                Array.isArray(v)
                    ? v.some((x) => String(x) === intent.value)
                    : v instanceof ObjectId
                      ? v.toHexString().toLowerCase() === intent.value.toLowerCase()
                      : typeof v === 'string' && v.toLowerCase() === intent.value.toLowerCase()
            );
        case 'date':
            return values.some((v) => valueMatchesDateRange(v, intent.range) || valueContains(v, raw));
        case 'number':
            return values.some((v) => (typeof v === 'number' ? v === intent.value : valueContains(v, raw)));
        case 'boolean':
            return values.some((v) => (typeof v === 'boolean' ? v === intent.value : valueContains(v, raw)));
        default:
            return values.some((v) => valueContains(v, raw));
    }
}

function globalRowMatches(row: Record<string, unknown>, q: string, profile: SearchProfile): boolean {
    const intent = detectSearchIntent(q);
    const safeTextFields = profile.textFields.filter((f) => !isExcludedFromGlobalSearch(f));
    const safeNumberFields = profile.numberFields.filter((f) => !isExcludedFromGlobalSearch(f));
    const safeDateFields = profile.dateFields.filter((f) => !isExcludedFromGlobalSearch(f));
    const safeIdFields = (profile.idFields ?? []).filter((f) => !hiddenField(f));
    const safeEmailFields = (profile.emailFields ?? []).filter((f) => !isExcludedFromGlobalSearch(f));
    const safeIpFields = (profile.ipFields ?? []).filter((f) => !isExcludedFromGlobalSearch(f));
    const safeBoolFields = (profile.booleanFields ?? []).filter((f) => !isExcludedFromGlobalSearch(f));

    if (intent.kind === 'objectId') {
        const targets = safeIdFields.length ? safeIdFields : ['_id'];
        return targets.some((field) =>
            pathValues(row, field.split('.')).some((v) => String(v ?? '').toLowerCase() === intent.value.toLowerCase())
        );
    }
    if (intent.kind === 'email') {
        const targets = safeEmailFields.length ? safeEmailFields : safeTextFields;
        return targets.some((field) => pathValues(row, field.split('.')).some((v) => valueContains(v, intent.value)));
    }
    if (intent.kind === 'ip') {
        if (safeIpFields.length) {
            return safeIpFields.some((field) =>
                pathValues(row, field.split('.')).some((v) =>
                    typeof v === 'string' && (intent.exact ? v === intent.value : v.startsWith(intent.value))
                )
            );
        }
        return safeTextFields.some((field) => pathValues(row, field.split('.')).some((v) => valueContains(v, intent.value)));
    }
    if (intent.kind === 'boolean') {
        return (
            safeBoolFields.some((field) => pathValues(row, field.split('.')).some((v) => v === intent.value)) ||
            safeTextFields.some((field) => pathValues(row, field.split('.')).some((v) => valueContains(v, intent.raw)))
        );
    }
    if (intent.kind === 'date') {
        if (safeDateFields.length) {
            return safeDateFields.some((field) => pathValues(row, field.split('.')).some((v) => valueMatchesDateRange(v, intent.range)));
        }
        return safeTextFields.some((field) => pathValues(row, field.split('.')).some((v) => valueContains(v, q)));
    }
    if (intent.kind === 'number') {
        if (safeNumberFields.some((field) => pathValues(row, field.split('.')).some((v) => v === intent.value))) return true;
        if (DISCORD_ID_RE.test(intent.raw)) {
            if (safeIdFields.some((field) => pathValues(row, field.split('.')).some((v) => String(v ?? '') === intent.raw))) return true;
        }
        if (!safeNumberFields.length) {
            return [...safeIdFields, ...safeTextFields].some((field) =>
                pathValues(row, field.split('.')).some((v) => valueContains(v, intent.raw))
            );
        }
        return false;
    }
    return safeTextFields.some((field) => pathValues(row, field.split('.')).some((v) => valueContains(v, intent.value)));
}

export function matchesUser(
    row: Record<string, unknown>,
    input: ReturnType<typeof parseUserQuery>,
    profile: SearchProfile = DEFAULT_PROFILE
): boolean {
    if (input.q) {
        if (input.searchField) {
            if (!fieldMatchesIntent(row, input.searchField, detectSearchIntent(input.q), input.q)) return false;
        } else if (!globalRowMatches(row, input.q, profile)) {
            return false;
        }
    }
    return input.filters.every((filter) => {
        const values = pathValues(row, filter.field.split('.'));
        if (filter.op === 'exists') return values.length > 0;
        if (filter.op === 'missing') return !values.length;
        if (filter.op === 'contains')
            return fieldMatchesIntent(row, filter.field, detectSearchIntent(filter.value ?? ''), filter.value ?? '');
        if (filter.op === 'notContains')
            return !fieldMatchesIntent(row, filter.field, detectSearchIntent(filter.value ?? ''), filter.value ?? '');
        const parsed = filterValue(filter);
        const target = parsed instanceof Date ? parsed.getTime() : parsed instanceof ObjectId ? parsed.toString() : parsed;
        if (
            filter.type === 'date' &&
            !values.some((value) => value != null && Number.isFinite(typeof value === 'string' ? Date.parse(value) : Number(value)))
        )
            return false;
        const compare = (value: unknown): boolean => {
            if (Array.isArray(value)) return value.some(compare);
            const actual = filter.type === 'date' && typeof value === 'string' ? Date.parse(value) : value;
            if (filter.type === 'date' && (typeof actual !== 'number' || !Number.isFinite(actual))) return false;
            if (filter.op === 'eq' || filter.op === 'ne') return actual === target;
            if (
                actual == null ||
                target == null ||
                typeof actual !== typeof target ||
                (typeof actual !== 'string' && typeof actual !== 'number')
            )
                return false;
            const order =
                actual === target ? 0 : typeof actual === 'number' ? (actual < Number(target) ? -1 : 1) : actual < String(target) ? -1 : 1;
            if (filter.op === 'gt') return order > 0;
            if (filter.op === 'gte') return order >= 0;
            if (filter.op === 'lt') return order < 0;
            return order <= 0;
        };
        const matched = values.some(compare);
        if (filter.op === 'ne' && parsed === null && !values.length) return false;
        return filter.op === 'ne' ? !matched : matched;
    });
}
