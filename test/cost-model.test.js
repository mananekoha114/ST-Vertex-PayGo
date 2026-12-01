/*
 * Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    UNASSIGNED_CREDENTIAL_ID,
    calculateCacheHitRate,
    estimateRecord,
    filterRecordsByTimeRange,
    normalizePrice,
    priceKey,
    resolveTimeRange,
    summarizeByCredential,
    summarizeUsage,
} from '../src/cost-model.js';

const price = { input: 2, cachedInput: .5, output: 10 };

test('calculates prompt-weighted cache hit rate and rejects incomplete or invalid usage', () => {
    const record = (prompt, cached, extra = {}) => ({ usage: { promptTokenCount: prompt, ...(cached === undefined ? {} : { cachedContentTokenCount: cached }) }, ...extra });
    assert.equal(calculateCacheHitRate([record(100, 20), record(1_000, 800)]), 820 / 1_100);
    assert.equal(calculateCacheHitRate([record(10, 0)]), 0);
    assert.equal(calculateCacheHitRate([record(10, 10)]), 1);
    assert.equal(calculateCacheHitRate([]), null);
    assert.equal(calculateCacheHitRate([record(0, 0)]), null);
    assert.equal(calculateCacheHitRate([record(10, undefined, { usageAccuracy: 'tauri-normalized' })]), null);
    assert.equal(calculateCacheHitRate([record(10, 3, { usageAccuracy: 'tauri-normalized' })]), .3);
    assert.equal(calculateCacheHitRate([null]), null);
    assert.equal(calculateCacheHitRate([{}]), null);
    assert.equal(calculateCacheHitRate([record(undefined, 0)]), null);
    for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '10', true]) {
        assert.equal(calculateCacheHitRate([record(value, 0)]), null);
        assert.equal(calculateCacheHitRate([record(10, value)]), null);
    }
    assert.equal(calculateCacheHitRate([record(10, 11)]), null);
    assert.equal(calculateCacheHitRate([record(Number.MAX_SAFE_INTEGER, 0), record(1, 0)]), null);
});

test('price keys preserve source, model and tier without collisions', () => {
    assert.equal(priceKey({ source: 'vertexai', model: 'gemini', tier: 'flex' }), '["vertexai","gemini","flex"]');
    assert.notEqual(
        priceKey({ source: 'vertexai', model: 'gemini', tier: 'flex' }),
        priceKey({ source: 'vertexai', model: 'gemini', tier: 'standard' }),
    );
});

test('normalizes complete prices and rejects partial long-context schedules', () => {
    assert.deepEqual(normalizePrice({ input: '2', cachedInput: 0, output: 10 }), { input: 2, cachedInput: 0, output: 10 });
    assert.equal(normalizePrice({ input: 2, output: 10 }), null);
    assert.equal(normalizePrice({ ...price, longContextThreshold: 100, longInput: 4 }), null);
    assert.equal(normalizePrice({ ...price, longContextThreshold: 1.5 }), null);
    assert.equal(normalizePrice({ ...price, longContextThreshold: true }), null);
    assert.equal(normalizePrice({ ...price, longInput: 'bad' }), null);
    assert.deepEqual(normalizePrice({
        ...price, longContextThreshold: 100, longInput: 4, longCachedInput: 1, longOutput: 20,
    }), { ...price, longContextThreshold: 100, longInput: 4, longCachedInput: 1, longOutput: 20 });
});

test('computes uncached input once and includes thoughts in output', () => {
    const result = estimateRecord({
        status: 'complete', price,
        usage: { promptTokenCount: 100, cachedContentTokenCount: 80, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
    });
    assert.equal(result.amount, (20 * 2 + 80 * .5 + 50 * 10) / 1_000_000);
    assert.deepEqual(result.tokens, { prompt: 100, cached: 80, candidates: 20, thoughts: 30 });
    assert.equal(result.status, 'estimated');
    assert.equal(result.priceSource, 'snapshot');
});

test('rejects cache overflow and non-integer or coerced token counts', () => {
    assert.equal(estimateRecord({ status: 'complete', price, usage: {
        promptTokenCount: 10, cachedContentTokenCount: 11, candidatesTokenCount: 1,
    } }).reason, 'cache_exceeds_prompt');
    for (const promptTokenCount of ['10', true, 1.5]) {
        assert.equal(estimateRecord({ status: 'complete', price, usage: {
            promptTokenCount, candidatesTokenCount: 1,
        } }).reason, 'usage_incomplete');
    }
});

test('uses long-context rates only beyond the configured threshold', () => {
    const longPrice = { ...price, longContextThreshold: 100, longInput: 4, longCachedInput: 1, longOutput: 20 };
    const result = estimateRecord({ status: 'complete', price: longPrice, usage: {
        promptTokenCount: 101, cachedContentTokenCount: 1, candidatesTokenCount: 10,
    } });
    assert.equal(result.longContext, true);
    assert.equal(result.amount, (100 * 4 + 1 + 10 * 20) / 1_000_000);
});

test('does not fall back to short-context rates above a configured threshold', () => {
    const result = estimateRecord({ status: 'complete', price: {
        ...price, longContextThreshold: 100,
    }, usage: { promptTokenCount: 101, candidatesTokenCount: 1 } });
    assert.equal(result.status, 'unpriced');
    assert.equal(result.reason, 'long_price_missing');
    assert.equal(result.amount, null);
});

test('never treats missing usage, missing prices or provisioned throughput as zero cost', () => {
    assert.deepEqual(estimateRecord({ status: 'failed', usage: null }), {
        status: 'unknown', amount: null, reason: 'usage_missing', priceSource: null,
    });
    assert.equal(estimateRecord({ status: 'complete', usage: { promptTokenCount: 1, candidatesTokenCount: 1 } }).status, 'unpriced');
    assert.equal(estimateRecord({ status: 'complete', price, usage: {
        promptTokenCount: 1, candidatesTokenCount: 1, trafficType: 'PROVISIONED_THROUGHPUT',
    } }).status, 'unknown');
});

test('marks interrupted tool-use requests as partial', () => {
    const result = estimateRecord({ status: 'incomplete', price, usage: {
        promptTokenCount: 10, candidatesTokenCount: 2, toolUsePromptTokenCount: 1,
    } });
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.reasons, ['tool_use', 'request_incomplete']);
    assert.ok(result.amount > 0);
});

test('keeps Tauri normalized usage calculable but marks the estimate partial', () => {
    const result = estimateRecord({ status: 'complete', usageAccuracy: 'tauri-normalized', price, usage: {
        promptTokenCount: 10, candidatesTokenCount: 2,
    } });
    assert.equal(result.status, 'partial');
    assert.equal(result.reason, 'tauri_normalized');
    assert.ok(result.amount > 0);
});

test('Google modality detail arrays make non-text usage unknown', () => {
    const result = estimateRecord({ status: 'complete', price, usage: {
        promptTokenCount: 10, candidatesTokenCount: 2,
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 8 }, { modality: 'IMAGE', tokenCount: 2 }],
        cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }],
        candidatesTokensDetails: [{ modality: 'TEXT', tokenCount: 2 }],
    } });
    assert.equal(result.status, 'unknown');
    assert.equal(result.reason, 'unsupported_modality');
    assert.equal(result.amount, null);
});

test('current prices can estimate old records but mismatched traffic tiers cannot', () => {
    const base = { source: 'vertexai', model: 'm', tier: 'standard', status: 'complete', usage: {
        promptTokenCount: 10, candidatesTokenCount: 2,
    } };
    assert.equal(estimateRecord(base, price).priceSource, 'current');
    assert.equal(estimateRecord({ ...base, tier: 'flex', usage: { ...base.usage, trafficType: 'ON_DEMAND' } }, price).reason, 'traffic_tier_mismatch');
    assert.equal(estimateRecord({ ...base, tier: 'flex', price, usage: { ...base.usage, trafficType: 'ON_DEMAND' } }).amount, null);
});

test('summary deduplicates record ids and counts unpriced and partial records', () => {
    const records = [
        { id: 'a', source: 'vertexai', model: 'm', tier: 'standard', status: 'complete', price, usage: { promptTokenCount: 10, cachedContentTokenCount: 3, candidatesTokenCount: 2, thoughtsTokenCount: 4 } },
        { id: 'a', source: 'vertexai', model: 'm', tier: 'standard', status: 'complete', price, usage: { promptTokenCount: 999, candidatesTokenCount: 999, thoughtsTokenCount: 999 } },
        { id: 'b', source: 'vertexai', model: 'x', tier: 'standard', status: 'pending', usage: { promptTokenCount: 5, candidatesTokenCount: 1 } },
    ];
    const result = summarizeUsage(records);
    assert.equal(result.requestCount, 2);
    assert.equal(result.promptTokenCount, 15);
    assert.equal(result.cachedTokenCount, 3);
    assert.equal(result.outputTokenCount, 3);
    assert.equal(result.thoughtsTokenCount, 4);
    assert.equal(result.cacheHitRate, .2);
    assert.equal(result.unpricedCount, 1);
    assert.equal(result.incompleteCount, 1);
});

test('resolveTimeRange resolves presets and validates custom local date bounds', () => {
    const anchor = new Date(2026, 4, 15, 14, 30, 0, 0).getTime();

    assert.deepEqual(resolveTimeRange({ preset: 'all', now: anchor }), {
        ok: true, preset: 'all', fromMs: null, toMs: null,
    });

    const today = resolveTimeRange({ preset: 'today', now: anchor });
    assert.equal(today.ok, true);
    assert.equal(today.fromMs, new Date(2026, 4, 15, 0, 0, 0, 0).getTime());
    assert.equal(today.toMs, new Date(2026, 4, 15, 23, 59, 59, 999).getTime());

    const last7d = resolveTimeRange({ preset: 'last7d', now: anchor });
    assert.equal(last7d.ok, true);
    assert.equal(last7d.fromMs, new Date(2026, 4, 9, 0, 0, 0, 0).getTime());
    assert.equal(last7d.toMs, new Date(2026, 4, 15, 23, 59, 59, 999).getTime());

    const month = resolveTimeRange({ preset: 'month', now: anchor });
    assert.equal(month.ok, true);
    assert.equal(month.fromMs, new Date(2026, 4, 1, 0, 0, 0, 0).getTime());
    assert.equal(month.toMs, new Date(2026, 4, 15, 23, 59, 59, 999).getTime());

    const customBoth = resolveTimeRange({ preset: 'custom', startDate: '2026-05-01', endDate: '2026-05-10' });
    assert.deepEqual(customBoth, {
        ok: true,
        preset: 'custom',
        fromMs: new Date(2026, 4, 1, 0, 0, 0, 0).getTime(),
        toMs: new Date(2026, 4, 10, 23, 59, 59, 999).getTime(),
    });

    assert.deepEqual(resolveTimeRange({ preset: 'custom', startDate: '2026-05-01', endDate: '' }), {
        ok: true, preset: 'custom', fromMs: new Date(2026, 4, 1, 0, 0, 0, 0).getTime(), toMs: null,
    });
    assert.deepEqual(resolveTimeRange({ preset: 'custom', startDate: '', endDate: '2026-05-10' }), {
        ok: true, preset: 'custom', fromMs: null, toMs: new Date(2026, 4, 10, 23, 59, 59, 999).getTime(),
    });
    assert.deepEqual(resolveTimeRange({ preset: 'custom', startDate: '', endDate: '' }), {
        ok: true, preset: 'custom', fromMs: null, toMs: null,
    });
    assert.deepEqual(resolveTimeRange({ preset: 'custom', startDate: '2026-02-30', endDate: '2026-03-01' }), {
        ok: false, preset: 'custom', error: 'invalid_date', fromMs: null, toMs: null,
    });
    assert.deepEqual(resolveTimeRange({ preset: 'custom', startDate: 'not-a-date' }), {
        ok: false, preset: 'custom', error: 'invalid_date', fromMs: null, toMs: null,
    });
    assert.deepEqual(resolveTimeRange({ preset: 'custom', startDate: '2026-05-10', endDate: '2026-05-01' }), {
        ok: false, preset: 'custom', error: 'range_inverted', fromMs: null, toMs: null,
    });
});

test('filterRecordsByTimeRange handles unbounded copies and inclusive timestamps', () => {
    const records = [
        { id: 'r1', createdAt: '2026-05-01T00:00:00.000Z' },
        { id: 'r2', createdAt: '2026-05-05T12:00:00.000Z' },
        { id: 'r3', createdAt: '2026-05-10T23:59:59.999Z' },
        { id: 'r4', createdAt: 'invalid' },
        null,
    ];
    const all = filterRecordsByTimeRange(records);
    assert.equal(all.length, 4);
    assert.notEqual(all, records);

    const bounded = filterRecordsByTimeRange(records, {
        fromMs: Date.parse('2026-05-01T00:00:00.000Z'),
        toMs: Date.parse('2026-05-05T12:00:00.000Z'),
    });
    assert.deepEqual(bounded.map(r => r.id), ['r1', 'r2']);
});

test('summarizeByCredential deduplicates, groups, counts origins, picks latest metadata, and sorts', () => {
    const records = [
        {
            id: 'cred-a-1',
            credentialId: 'secret:api_key_makersuite:k1',
            credentialLabel: 'Old Label',
            source: 'makersuite',
            chatId: 'chat-1',
            createdAt: '2026-05-01T00:00:00.000Z',
            status: 'complete',
            price,
            usage: { promptTokenCount: 100, candidatesTokenCount: 10 },
        },
        {
            id: 'cred-a-1',
            credentialId: 'secret:api_key_makersuite:k1',
            credentialLabel: 'Duplicate Should Be Ignored',
            source: 'makersuite',
            chatId: 'chat-1',
            createdAt: '2026-05-02T00:00:00.000Z',
            status: 'complete',
            price,
            usage: { promptTokenCount: 999_999, candidatesTokenCount: 999_999 },
        },
        {
            id: 'cred-a-2',
            credentialId: 'secret:api_key_makersuite:k1',
            credentialLabel: 'New Label',
            source: 'makersuite',
            chatId: null,
            requestOrigin: 'bridge',
            createdAt: '2026-05-03T00:00:00.000Z',
            status: 'complete',
            price,
            usage: { promptTokenCount: 200, candidatesTokenCount: 50 },
        },
        {
            id: 'cred-b-1',
            credentialId: 'secret:api_key_vertexai:v1',
            credentialLabel: 'Vertex High Spend',
            source: 'vertexai',
            chatId: 'chat-1',
            requestOrigin: 'chat-background',
            createdAt: '2026-05-04T00:00:00.000Z',
            status: 'complete',
            price,
            usage: { promptTokenCount: 1000, candidatesTokenCount: 500 },
        },
        {
            id: 'legacy-1',
            chatId: null,
            source: 'vertexai',
            createdAt: '2026-05-02T00:00:00.000Z',
            status: 'complete',
            usage: { promptTokenCount: 50, candidatesTokenCount: 5 },
        },
    ];

    const result = summarizeByCredential(records);
    assert.equal(result.total.requestCount, 4);
    assert.deepEqual(
        result.groups.map(g => g.credentialId),
        ['secret:api_key_vertexai:v1', 'secret:api_key_makersuite:k1', UNASSIGNED_CREDENTIAL_ID],
    );

    const makersuiteGroup = result.groups[1];
    assert.equal(makersuiteGroup.credentialLabel, 'New Label');
    assert.equal(makersuiteGroup.source, 'makersuite');
    assert.deepEqual(makersuiteGroup.originCounts, {
        chat: 1,
        'chat-background': 0,
        background: 0,
        bridge: 1,
    });
    assert.equal(makersuiteGroup.summary.requestCount, 2);
    assert.equal(makersuiteGroup.summary.promptTokenCount, 300);
    assert.equal(makersuiteGroup.summary.outputTokenCount, 60);

    const unassignedGroup = result.groups[2];
    assert.equal(unassignedGroup.credentialLabel, null);
    assert.deepEqual(unassignedGroup.originCounts, {
        chat: 0,
        'chat-background': 0,
        background: 1,
        bridge: 0,
    });
});
