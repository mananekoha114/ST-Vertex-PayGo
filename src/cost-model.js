/*
 * Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0.
 */

import { getGoogleCalendarDate, isCalendarDate } from './constants.js';

const NUMERIC_PRICE_FIELDS = [
    'input', 'cachedInput', 'cacheWriteInput', 'output', 'longContextThreshold',
    'longInput', 'longCachedInput', 'longOutput', 'cacheWriteMinTokens',
];
const LEGACY_PRICE_FIELDS = [
    'input', 'cachedInput', 'output', 'longContextThreshold',
    'longInput', 'longCachedInput', 'longOutput',
];
const EXTENDED_PRICE_FIELDS = [
    'cacheWriteInput', 'cacheWriteEffectiveFrom', 'cacheWriteMinTokens',
];

export const UNASSIGNED_CREDENTIAL_ID = '__unassigned__';

const VALID_ORIGINS = new Set(['chat', 'chat-background', 'background', 'bridge']);

function finiteNonNegative(value) {
    if (value === '' || value === null || value === undefined) return undefined;
    if (typeof value === 'boolean') return undefined;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : undefined;
}

export function priceKey({ source, model, tier } = {}) {
    return JSON.stringify([String(source ?? ''), String(model ?? ''), String(tier ?? '')]);
}

/** Key of the non-global endpoint rate for the same source, model and tier. */
export function regionalPriceKey({ source, model, tier } = {}) {
    return JSON.stringify([String(source ?? ''), String(model ?? ''), String(tier ?? ''), 'regional']);
}

/**
 * Vertex regional and multi-regional endpoints may cost more than global.
 * A missing region keeps the global rate, which is what records captured
 * before regional pricing (and Tauri records without a region) always used.
 */
export function isRegionalEndpoint({ source, region } = {}) {
    const location = String(region ?? '').trim().toLowerCase();
    return source === 'vertexai' && location !== '' && location !== 'global';
}

/** Looks up the rate for a request or record, preferring its regional rate. */
export function lookupPrice(prices, key = {}) {
    if (isRegionalEndpoint(key)) {
        const regional = prices?.[regionalPriceKey(key)];
        if (regional) return regional;
    }
    return prices?.[priceKey(key)];
}

export function normalizePrice(price) {
    if (!price || typeof price !== 'object') return null;
    const normalized = {};
    for (const field of NUMERIC_PRICE_FIELDS) {
        if (field === 'cacheWriteMinTokens') continue;
        const supplied = price[field] !== '' && price[field] !== null && price[field] !== undefined;
        const value = finiteNonNegative(price[field]);
        if (supplied && value === undefined) return null;
        if (value !== undefined) normalized[field] = value;
    }
    const effectiveSupplied = price.cacheWriteEffectiveFrom !== ''
        && price.cacheWriteEffectiveFrom !== null
        && price.cacheWriteEffectiveFrom !== undefined;
    if (effectiveSupplied) {
        if (!isCalendarDate(price.cacheWriteEffectiveFrom)) return null;
        normalized.cacheWriteEffectiveFrom = price.cacheWriteEffectiveFrom;
    }
    const minTokensSupplied = price.cacheWriteMinTokens !== ''
        && price.cacheWriteMinTokens !== null
        && price.cacheWriteMinTokens !== undefined;
    if (minTokensSupplied) {
        const minTokens = finiteNonNegative(price.cacheWriteMinTokens);
        if (minTokens === undefined) return null;
        normalized.cacheWriteMinTokens = minTokens;
    }
    if (!['input', 'cachedInput', 'output'].every(field => normalized[field] !== undefined)) return null;
    if (normalized.cacheWriteMinTokens !== undefined
        && (!Number.isSafeInteger(normalized.cacheWriteMinTokens) || normalized.cacheWriteMinTokens <= 0)) return null;
    if ((normalized.cacheWriteEffectiveFrom !== undefined || normalized.cacheWriteMinTokens !== undefined)
        && normalized.cacheWriteInput === undefined) return null;
    if (normalized.longContextThreshold !== undefined
        && (!Number.isSafeInteger(normalized.longContextThreshold) || normalized.longContextThreshold <= 0)) return null;
    const longFields = ['longInput', 'longCachedInput', 'longOutput'];
    const longCount = longFields.filter(field => normalized[field] !== undefined).length;
    if (longCount !== 0 && (longCount !== longFields.length || normalized.longContextThreshold === undefined)) return null;
    return normalized;
}

export function hasExtendedPriceFields(price) {
    return Boolean(price && typeof price === 'object'
        && EXTENDED_PRICE_FIELDS.some(field => price[field] !== undefined));
}

export function stripLegacyPrice(price) {
    const normalized = normalizePrice(price);
    if (!normalized) return null;
    const legacy = {};
    for (const field of LEGACY_PRICE_FIELDS) {
        if (normalized[field] !== undefined) legacy[field] = normalized[field];
    }
    return legacy;
}

/**
 * Whether the cache-write surcharge applies to this record.
 * Google billing schedules follow Google HQ Pacific Time (America/Los_Angeles).
 */
export function isCacheWritePricingActive(price, record, now = Date.now) {
    if (!price || price.cacheWriteInput === undefined) return false;
    if (!price.cacheWriteEffectiveFrom) return true;
    const recordDate = getGoogleCalendarDate(record?.createdAt) ?? getGoogleCalendarDate(now());
    return recordDate !== null && recordDate >= price.cacheWriteEffectiveFrom;
}

function tokenCount(usage, name) {
    const value = usage?.[name];
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Compute the prompt-token-weighted shared-cache hit rate for requests. */
export function calculateCacheHitRate(records) {
    if (!Array.isArray(records) || records.length === 0) return null;
    let promptTotal = 0;
    let cachedTotal = 0;
    for (const record of records) {
        const usage = record?.usage;
        if (!record || typeof record !== 'object' || !usage || typeof usage !== 'object') return null;
        const prompt = tokenCount(usage, 'promptTokenCount');
        if (prompt === undefined) return null;
        let cached;
        if (usage.cachedContentTokenCount == null) {
            if (record.usageAccuracy === 'tauri-normalized') return null;
            cached = 0;
        } else {
            cached = tokenCount(usage, 'cachedContentTokenCount');
            if (cached === undefined || cached > prompt) return null;
        }
        promptTotal += prompt;
        cachedTotal += cached;
        if (!Number.isSafeInteger(promptTotal) || !Number.isSafeInteger(cachedTotal)) return null;
    }
    return promptTotal === 0 ? null : cachedTotal / promptTotal;
}

function hasUnsupportedModalities(usage) {
    const values = [];
    for (const [key, value] of Object.entries(usage ?? {})) {
        if (!/modalit/i.test(key)
            && !['promptTokensDetails', 'cacheTokensDetails', 'candidatesTokensDetails'].includes(key)) continue;
        if (value == null) continue;
        if (Array.isArray(value)) {
            for (const entry of value) {
                values.push(entry && typeof entry === 'object' && 'modality' in entry ? entry.modality : entry);
            }
        }
        else if (typeof value === 'object') values.push(...Object.keys(value));
        else values.push(value);
    }
    return values.some(value => !['text', 'TEXT'].includes(String(value)));
}

/** Estimate one request. Prices are USD per million tokens. */
export function estimateRecord(record, currentPrice = null) {
    const usage = record?.usage;
    if (!usage || typeof usage !== 'object') {
        return { status: 'unknown', amount: null, reason: 'usage_missing', priceSource: null };
    }
    if (String(usage.trafficType ?? '').toUpperCase() === 'PROVISIONED_THROUGHPUT') {
        return { status: 'unknown', amount: null, reason: 'provisioned_throughput', priceSource: null };
    }

    const prompt = tokenCount(usage, 'promptTokenCount');
    const cachedPresent = usage.cachedContentTokenCount !== undefined && usage.cachedContentTokenCount !== null;
    const cachedRaw = cachedPresent ? tokenCount(usage, 'cachedContentTokenCount') : 0;
    const cacheWritePresent = usage.cacheWriteTokenCount !== undefined && usage.cacheWriteTokenCount !== null;
    const cacheWriteRaw = cacheWritePresent ? tokenCount(usage, 'cacheWriteTokenCount') : 0;
    const candidates = tokenCount(usage, 'candidatesTokenCount');
    const thoughtsPresent = usage.thoughtsTokenCount !== undefined && usage.thoughtsTokenCount !== null;
    const thoughts = thoughtsPresent ? tokenCount(usage, 'thoughtsTokenCount') : 0;
    if (prompt === undefined || cachedRaw === undefined || cacheWriteRaw === undefined || candidates === undefined || thoughts === undefined) {
        return { status: 'unknown', amount: null, reason: 'usage_incomplete', priceSource: null };
    }
    if (cachedRaw > prompt || (cacheWritePresent && cachedRaw + cacheWriteRaw > prompt)) {
        return { status: 'unknown', amount: null, reason: 'cache_exceeds_prompt', priceSource: null };
    }
    const cached = cachedRaw;
    const traffic = String(usage.trafficType ?? '').toUpperCase();
    const trafficTier = traffic.includes('FLEX') ? 'flex'
        : traffic.includes('PRIORITY') ? 'priority'
            : ['ON_DEMAND', 'PAYGO', 'STANDARD'].includes(traffic) ? 'standard' : null;
    const fallbackAllowed = !trafficTier || trafficTier === record?.tier;
    if (!fallbackAllowed) {
        return {
            status: 'unknown', amount: null, reason: 'traffic_tier_mismatch', priceSource: null,
            tokens: { prompt, cached, candidates, thoughts },
        };
    }
    if (hasUnsupportedModalities(usage)) {
        return {
            status: 'unknown', amount: null, reason: 'unsupported_modality', priceSource: null,
            tokens: { prompt, cached, candidates, thoughts },
        };
    }
    const snapshot = normalizePrice(record?.price);
    const fallback = fallbackAllowed ? normalizePrice(currentPrice) : null;
    const price = snapshot ?? fallback;
    if (!price) {
        return {
            status: 'unpriced', amount: null,
            reason: 'price_missing', priceSource: null,
            tokens: { prompt, cached, candidates, thoughts },
        };
    }

    const exceedsLongThreshold = price.longContextThreshold !== undefined && prompt > price.longContextThreshold;
    const hasLongRates = ['longInput', 'longCachedInput', 'longOutput'].every(field => price[field] !== undefined);
    if (exceedsLongThreshold && !hasLongRates) {
        return {
            status: 'unpriced', amount: null, reason: 'long_price_missing',
            priceSource: snapshot ? 'snapshot' : 'current', tokens: { prompt, cached, candidates, thoughts },
        };
    }
    const long = exceedsLongThreshold;
    const rates = long
        ? { input: price.longInput, cachedInput: price.longCachedInput, output: price.longOutput }
        : price;
    let cacheWriteTokens = 0;
    let cacheWriteMode = 'none';
    if (rates.cacheWriteInput !== undefined) {
        if (!isCacheWritePricingActive(price, record)) {
            cacheWriteMode = 'inactive';
        } else if (cacheWritePresent) {
            cacheWriteTokens = cacheWriteRaw;
            cacheWriteMode = 'explicit';
        } else if (String(record?.cacheControl ?? '').trim().toLowerCase() === 'off') {
            cacheWriteMode = 'disabled';
        } else {
            const minTokens = price.cacheWriteMinTokens ?? 0;
            if (prompt >= minTokens) {
                cacheWriteTokens = prompt - cached;
                cacheWriteMode = 'inferred';
            } else {
                cacheWriteMode = 'below_threshold';
            }
        }
    }
    const uncachedInput = prompt - cached - cacheWriteTokens;
    const writeRate = rates.cacheWriteInput ?? rates.input;
    const amount = (uncachedInput * rates.input
        + cacheWriteTokens * writeRate
        + cached * rates.cachedInput
        + (candidates + thoughts) * rates.output) / 1_000_000;
    if (!Number.isFinite(amount)) return { status: 'unknown', amount: null, reason: 'amount_out_of_range', priceSource: null };
    const partialReasons = [];
    if (record?.usageAccuracy === 'tauri-normalized') partialReasons.push('tauri_normalized');
    if ((tokenCount(usage, 'toolUsePromptTokenCount') ?? 0) > 0) partialReasons.push('tool_use');
    if (record?.status !== 'complete') partialReasons.push(`request_${record?.status ?? 'unknown'}`);
    return {
        status: partialReasons.length ? 'partial' : 'estimated',
        amount,
        reason: partialReasons[0] ?? null,
        reasons: partialReasons,
        priceSource: snapshot ? 'snapshot' : 'current',
        longContext: long,
        cacheWriteTokens,
        cacheWriteMode,
        tokens: { prompt, cached, candidates, thoughts },
    };
}

function dedupeRecords(records) {
    const unique = new Map();
    for (const record of Array.isArray(records) ? records : []) {
        if (!record || typeof record !== 'object') continue;
        const id = String(record.id ?? '');
        if (!id || unique.has(id)) continue;
        unique.set(id, record);
    }
    return [...unique.values()];
}

export function summarizeUsage(records, prices = {}) {
    const deduped = dedupeRecords(records);
    const details = [];
    let amount = 0;
    let promptTokenCount = 0;
    let cachedTokenCount = 0;
    let cacheWriteTokenCount = 0;
    let outputTokenCount = 0;
    let thoughtsTokenCount = 0;
    let unpricedCount = 0;
    let incompleteCount = 0;
    let estimatedCount = 0;
    for (const record of deduped) {
        const fallback = lookupPrice(prices, record);
        const estimate = estimateRecord(record, fallback);
        details.push({ record, estimate });
        if (estimate.amount !== null) amount += estimate.amount;
        if (estimate.amount !== null) estimatedCount += 1;
        if (Number.isSafeInteger(estimate.cacheWriteTokens) && estimate.cacheWriteTokens > 0) {
            cacheWriteTokenCount += estimate.cacheWriteTokens;
        }
        const cached = tokenCount(record.usage, 'cachedContentTokenCount');
        const prompt = tokenCount(record.usage, 'promptTokenCount');
        const output = tokenCount(record.usage, 'candidatesTokenCount');
        const thoughts = tokenCount(record.usage, 'thoughtsTokenCount');
        if (prompt !== undefined) promptTokenCount += prompt;
        if (cached !== undefined && prompt !== undefined && cached <= prompt) cachedTokenCount += cached;
        if (output !== undefined) outputTokenCount += output;
        if (thoughts !== undefined) thoughtsTokenCount += thoughts;
        if (estimate.status === 'unpriced') unpricedCount += 1;
        if (estimate.status === 'unknown' || estimate.status === 'partial' || record.status !== 'complete') incompleteCount += 1;
    }
    return {
        amount,
        estimatedCount,
        promptTokenCount,
        cachedTokenCount,
        cacheWriteTokenCount,
        outputTokenCount,
        thoughtsTokenCount,
        cacheHitRate: calculateCacheHitRate(deduped),
        unpricedCount,
        incompleteCount,
        requestCount: details.length,
        details,
    };
}

function parseLocalDate(value, endOfDay = false) {
    if (value === undefined || value === null || value === '') return { empty: true, invalid: false, ms: null };
    if (typeof value !== 'string') return { empty: false, invalid: true, ms: null };
    const text = value.trim();
    if (!text) return { empty: true, invalid: false, ms: null };
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return { empty: false, invalid: true, ms: null };
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return { empty: false, invalid: true, ms: null };
    const date = endOfDay
        ? new Date(year, month - 1, day, 23, 59, 59, 999)
        : new Date(year, month - 1, day, 0, 0, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
        return { empty: false, invalid: true, ms: null };
    }
    return { empty: false, invalid: false, ms: date.getTime() };
}

export function resolveTimeRange({ preset = 'all', startDate = '', endDate = '', now = Date.now() } = {}) {
    const anchorMs = now instanceof Date ? now.getTime() : Number(now);
    const anchor = new Date(Number.isFinite(anchorMs) ? anchorMs : Date.now());
    const year = anchor.getFullYear();
    const month = anchor.getMonth();
    const day = anchor.getDate();

    if (preset === 'today') {
        return {
            ok: true,
            preset: 'today',
            fromMs: new Date(year, month, day, 0, 0, 0, 0).getTime(),
            toMs: new Date(year, month, day, 23, 59, 59, 999).getTime(),
        };
    }
    if (preset === 'last7d') {
        return {
            ok: true,
            preset: 'last7d',
            fromMs: new Date(year, month, day - 6, 0, 0, 0, 0).getTime(),
            toMs: new Date(year, month, day, 23, 59, 59, 999).getTime(),
        };
    }
    if (preset === 'month') {
        return {
            ok: true,
            preset: 'month',
            fromMs: new Date(year, month, 1, 0, 0, 0, 0).getTime(),
            toMs: new Date(year, month, day, 23, 59, 59, 999).getTime(),
        };
    }
    if (preset === 'custom') {
        const start = parseLocalDate(startDate, false);
        const end = parseLocalDate(endDate, true);
        if (start.invalid || end.invalid) {
            return { ok: false, preset: 'custom', error: 'invalid_date', fromMs: null, toMs: null };
        }
        if (start.empty && end.empty) {
            return { ok: true, preset: 'custom', fromMs: null, toMs: null };
        }
        if (start.ms !== null && end.ms !== null && start.ms > end.ms) {
            return { ok: false, preset: 'custom', error: 'range_inverted', fromMs: null, toMs: null };
        }
        return { ok: true, preset: 'custom', fromMs: start.ms, toMs: end.ms };
    }
    return { ok: true, preset: 'all', fromMs: null, toMs: null };
}

export function filterRecordsByTimeRange(records, { fromMs = null, toMs = null } = {}) {
    const list = Array.isArray(records) ? records.filter(record => record && typeof record === 'object') : [];
    const hasFrom = typeof fromMs === 'number' && Number.isFinite(fromMs);
    const hasTo = typeof toMs === 'number' && Number.isFinite(toMs);
    if (!hasFrom && !hasTo) return list;
    return list.filter(record => {
        const ts = Date.parse(record.createdAt);
        if (!Number.isFinite(ts)) return false;
        if (hasFrom && ts < fromMs) return false;
        if (hasTo && ts > toMs) return false;
        return true;
    });
}

function pickLatestMeta(records, field) {
    let best = null;
    let bestTs = -Infinity;
    for (const record of records) {
        const raw = typeof record[field] === 'string' ? record[field].trim() : '';
        if (!raw) continue;
        const ts = Date.parse(record.createdAt);
        const score = Number.isFinite(ts) ? ts : -Infinity;
        if (best === null || score >= bestTs) {
            best = raw;
            bestTs = score;
        }
    }
    return best;
}

export function summarizeByCredential(records, prices = {}) {
    const deduped = dedupeRecords(records);
    const buckets = new Map();
    for (const record of deduped) {
        const credentialId = typeof record.credentialId === 'string' && record.credentialId
            ? record.credentialId
            : UNASSIGNED_CREDENTIAL_ID;
        let bucket = buckets.get(credentialId);
        if (!bucket) {
            bucket = [];
            buckets.set(credentialId, bucket);
        }
        bucket.push(record);
    }

    const groups = [];
    for (const [credentialId, groupRecords] of buckets.entries()) {
        const originCounts = { chat: 0, 'chat-background': 0, background: 0, bridge: 0 };
        for (const record of groupRecords) {
            const origin = VALID_ORIGINS.has(record.requestOrigin)
                ? record.requestOrigin
                : (record.chatId ? 'chat' : 'background');
            originCounts[origin] += 1;
        }
        const summary = summarizeUsage(groupRecords, prices);
        groups.push({
            credentialId,
            credentialLabel: pickLatestMeta(groupRecords, 'credentialLabel'),
            source: pickLatestMeta(groupRecords, 'source'),
            originCounts,
            summary,
        });
    }

    groups.sort((a, b) => (b.summary.amount - a.summary.amount) || (b.summary.requestCount - a.summary.requestCount));
    return { total: summarizeUsage(deduped, prices), groups };
}
