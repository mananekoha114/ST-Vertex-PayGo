import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import YAML from 'yaml';

import {
    AI_STUDIO_SOURCE,
    CACHE_CONTROL,
    DEFAULT_STATE,
    TIER,
    VERTEX_SOURCE,
    getGoogleCalendarDate,
} from '../src/constants.js';
import { BUNDLED_MODEL_POLICY, getRegionSupport, getTierSupport } from '../src/model-policy.js';
import { parseModelPolicyDocument } from '../src/model-policy-updater.js';
import { GEMINI4_MODELS, isGemini4Model, supportsCacheControlModel } from '../src/gemini4-models.js';
import { createCostContext } from '../src/cost-context.js';
import { estimateRecord, lookupPrice, normalizePrice, summarizeUsage } from '../src/cost-model.js';
import { summarizeMessageCost } from '../src/message-cost-view.js';
import { createRequestHook } from '../src/request-hook.js';
import { createServerClient } from '../src/server-client.js';
import { applyTauriParameters, readTauriState } from '../src/tauri-parameters.js';

const yaml = { parse: text => YAML.parse(text), stringify: value => YAML.stringify(value) };

test('gemini-helium and alias gemini-4-helium appear in support lists, regions, native Gemini 4 list, and published catalog', async () => {
    const published = JSON.parse(await fs.readFile(new URL('../data/model-support.json', import.meta.url), 'utf8'));
    assert.deepEqual(parseModelPolicyDocument(published), BUNDLED_MODEL_POLICY);

    for (const model of ['gemini-helium', 'gemini-4-helium']) {
        assert.equal(GEMINI4_MODELS.includes(model), true);
        assert.equal(isGemini4Model(model), true);
        assert.equal(supportsCacheControlModel(model), true);

        assert.equal(getTierSupport(model, TIER.STANDARD, VERTEX_SOURCE).allowed, true);
        assert.equal(getTierSupport(model, TIER.PRIORITY, VERTEX_SOURCE).allowed, true);
        assert.equal(getTierSupport(model, TIER.PRIORITY, VERTEX_SOURCE).level, 'known');
        assert.equal(getTierSupport(model, TIER.FLEX, VERTEX_SOURCE).allowed, false);

        assert.equal(getTierSupport(model, TIER.STANDARD, AI_STUDIO_SOURCE).allowed, true);
        assert.equal(getTierSupport(model, TIER.FLEX, AI_STUDIO_SOURCE).allowed, true);
        assert.equal(getTierSupport(model, TIER.FLEX, AI_STUDIO_SOURCE).level, 'known');

        for (const region of ['global', 'us', 'eu']) {
            assert.equal(getRegionSupport(model, region, VERTEX_SOURCE).allowed, true, `${model} ${region}`);
        }
        assert.equal(getRegionSupport(model, 'us-central1', VERTEX_SOURCE).allowed, false);
    }

    // Legacy clients reject extra keys nested inside entry.regional.
    for (const entry of published.pricing.entries) {
        if (!entry.regional) continue;
        assert.deepEqual(Object.keys(entry.regional).sort(), ['cachedInput', 'input', 'output']);
    }
});

test('cache write billing uses Google HQ Pacific Time (2027-01-12 PT) and respects threshold, opt-out, explicit counts, and regional rates', () => {
    assert.equal(getGoogleCalendarDate('2027-01-12T07:59:59.999Z'), '2027-01-11');
    assert.equal(getGoogleCalendarDate('2027-01-12T08:00:00.000Z'), '2027-01-12');

    const context = { extensionSettings: {}, saveSettingsDebounced() {} };
    const costs = createCostContext({ getContext: () => context, now: () => Date.parse('2026-12-19T12:00:00Z') });
    const prices = costs.getPrices();

    for (const model of ['gemini-helium', 'gemini-4-helium']) {
        const globalPrice = lookupPrice(prices, { source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'global' });
        const regionalPrice = lookupPrice(prices, { source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'eu' });
        const priorityPrice = lookupPrice(prices, { source: VERTEX_SOURCE, model, tier: TIER.PRIORITY, region: 'global' });
        const flexPrice = lookupPrice(prices, { source: AI_STUDIO_SOURCE, model, tier: TIER.FLEX });

        assert.equal(globalPrice.cacheWriteInput, 1.875);
        assert.equal(regionalPrice.cacheWriteInput, 2.0625);
        assert.equal(priorityPrice.cacheWriteInput, 3.375);
        assert.equal(flexPrice.cacheWriteInput, 0.9375);

        const usage = { promptTokenCount: 10_000, cachedContentTokenCount: 2_000, candidatesTokenCount: 1_000, thoughtsTokenCount: 0 };

        // 1 second before 2027-01-12 00:00:00 PT -> still 1.0x base input.
        const beforePt = estimateRecord({
            status: 'complete',
            createdAt: '2027-01-12T07:59:59.000Z',
            source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'global',
            price: globalPrice, usage,
        });
        assert.equal(beforePt.cacheWriteMode, 'inactive');
        assert.equal(beforePt.cacheWriteTokens, 0);
        assert.ok(Math.abs(beforePt.amount - ((8_000 * 1.5 + 2_000 * 0.075 + 1_000 * 7.5) / 1_000_000)) < 1e-12);

        // Exactly at 2027-01-12 00:00:00 PT -> 1.25x cache write surcharge applies.
        const afterPt = estimateRecord({
            status: 'complete',
            createdAt: '2027-01-12T08:00:00.000Z',
            source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'global',
            price: globalPrice, usage,
        });
        assert.equal(afterPt.cacheWriteMode, 'inferred');
        assert.equal(afterPt.cacheWriteTokens, 8_000);
        assert.ok(Math.abs(afterPt.amount - ((8_000 * 1.875 + 2_000 * 0.075 + 1_000 * 7.5) / 1_000_000)) < 1e-12);

        // Regional Vertex endpoint applies 1.1x * 1.25x = $2.0625 for cache writes.
        const regionalAfterPt = estimateRecord({
            status: 'complete',
            createdAt: '2027-01-12T08:00:00.000Z',
            source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'eu',
            price: regionalPrice, usage,
        });
        assert.ok(Math.abs(regionalAfterPt.amount - ((8_000 * 2.0625 + 2_000 * 0.0825 + 1_000 * 8.25) / 1_000_000)) < 1e-12);

        // Opting out via cache_control: { mode: "off" } avoids the 25% surcharge while keeping cached reads at 0.05x.
        const optedOut = estimateRecord({
            status: 'complete',
            createdAt: '2027-01-12T08:00:00.000Z',
            source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'global',
            cacheControl: CACHE_CONTROL.OFF,
            price: globalPrice, usage,
        });
        assert.equal(optedOut.cacheWriteMode, 'disabled');
        assert.equal(optedOut.cacheWriteTokens, 0);
        assert.ok(Math.abs(optedOut.amount - beforePt.amount) < 1e-12);

        // Prompts under 4,096 tokens do not trigger implicit cache write billing.
        const shortPrompt = estimateRecord({
            status: 'complete',
            createdAt: '2027-01-12T08:00:00.000Z',
            source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'global',
            price: globalPrice,
            usage: { promptTokenCount: 3_000, cachedContentTokenCount: 0, candidatesTokenCount: 1_000 },
        });
        assert.equal(shortPrompt.cacheWriteMode, 'below_threshold');
        assert.equal(shortPrompt.cacheWriteTokens, 0);
        assert.ok(Math.abs(shortPrompt.amount - ((3_000 * 1.5 + 1_000 * 7.5) / 1_000_000)) < 1e-12);

        // Explicit upstream cacheWriteTokenCount overrides inference cleanly.
        const explicitWrite = estimateRecord({
            status: 'complete',
            createdAt: '2027-01-12T08:00:00.000Z',
            source: VERTEX_SOURCE, model, tier: TIER.STANDARD, region: 'global',
            price: globalPrice,
            usage: { promptTokenCount: 10_000, cachedContentTokenCount: 2_000, cacheWriteTokenCount: 3_000, candidatesTokenCount: 1_000 },
        });
        assert.equal(explicitWrite.cacheWriteMode, 'explicit');
        assert.equal(explicitWrite.cacheWriteTokens, 3_000);
        assert.ok(Math.abs(explicitWrite.amount - ((5_000 * 1.5 + 3_000 * 1.875 + 2_000 * 0.075 + 1_000 * 7.5) / 1_000_000)) < 1e-12);
    }

    // Manual cacheWriteInput applies immediately without an effective date gate.
    const manual = normalizePrice({ input: 2, cachedInput: 0.1, cacheWriteInput: 2.5, output: 10 });
    const manualEst = estimateRecord({
        status: 'complete',
        createdAt: '2026-12-19T10:00:00.000Z',
        price: manual,
        usage: { promptTokenCount: 1_000_000, cachedContentTokenCount: 0, candidatesTokenCount: 0 },
    });
    assert.equal(manualEst.amount, 2.5);
    assert.equal(manualEst.cacheWriteTokens, 1_000_000);

    // summarizeUsage and summarizeMessageCost aggregate cache write tokens and opt-out flag.
    const summary = summarizeUsage([
        {
            id: 'r1', status: 'complete', createdAt: '2027-01-12T08:00:00.000Z',
            source: VERTEX_SOURCE, model: 'gemini-helium', tier: TIER.STANDARD, region: 'global',
            usage: { promptTokenCount: 10_000, cachedContentTokenCount: 2_000, candidatesTokenCount: 100 },
        },
        {
            id: 'r2', status: 'complete', createdAt: '2027-01-12T08:05:00.000Z',
            source: VERTEX_SOURCE, model: 'gemini-4-helium', tier: TIER.STANDARD, region: 'global',
            cacheControl: CACHE_CONTROL.OFF,
            usage: { promptTokenCount: 10_000, cachedContentTokenCount: 2_000, candidatesTokenCount: 100 },
        },
    ], prices);
    assert.equal(summary.cacheWriteTokenCount, 8_000);

    const msgSummary = summarizeMessageCost({
        requests: [
            { id: 'r1', status: 'complete', record: summary.details[0].record },
            { id: 'r2', status: 'complete', record: summary.details[1].record },
        ],
    }, prices);
    assert.equal(msgSummary.cacheWriteTokens, 8_000);
    assert.equal(msgSummary.cacheWriteDisabled, true);
});

test('request hook fails closed if server lacks cacheControl support for Gemini 4 / Helium, while serverClient degrades legacy usagePrice', async () => {
    const sent = [];
    const client = createServerClient({
        fetchImpl: async (_url, options) => {
            const body = JSON.parse(options.body);
            sent.push(body);
            if (body.usagePrice?.cacheWriteInput !== undefined) {
                return new Response(JSON.stringify({ code: 'INVALID_PREPARE_REQUEST', message: 'Invalid usage price field.' }), { status: 400 });
            }
            return new Response(JSON.stringify({
                ok: true,
                protocolVersion: 3,
                pluginId: 'vertex-paygo',
                transport: 'loopback-http',
                ticket: 'ticket_1234567890abcdef',
                proxySecret: 'secret_1234567890abcdef',
                proxyUrl: 'http://127.0.0.1:45678/proxy/ticket_1234567890abcdef',
                // Intentionally omit supportsCacheControl to simulate an older server.
            }), { status: 200 });
        },
    });

    // When cacheControl is default, extended usagePrice degrades cleanly for older servers.
    const preparedLegacy = await client.prepare({
        protocolVersion: 3,
        chat_completion_source: VERTEX_SOURCE,
        model: 'gemini-helium',
        stream: true,
        tier: TIER.STANDARD,
        paygoOnly: false,
        vertexai_auth_mode: 'full',
        vertexai_region: 'global',
        usagePrice: { input: 1.5, cachedInput: 0.075, cacheWriteInput: 1.875, cacheWriteEffectiveFrom: '2027-01-12', cacheWriteMinTokens: 4096, output: 7.5 },
    });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].usagePrice.cacheWriteInput, undefined);
    assert.equal(preparedLegacy.ticket, 'ticket_1234567890abcdef');

    // When cacheControl is off for gemini-helium, an older server without supportsCacheControl is blocked fail-closed.
    const hook = createRequestHook({
        stateProvider: () => ({ ...DEFAULT_STATE, cacheControl: CACHE_CONTROL.OFF }),
        serverClient: client,
    });
    await assert.rejects(
        hook({
            chat_completion_source: VERTEX_SOURCE,
            model: 'gemini-helium',
            stream: true,
            vertexai_auth_mode: 'full',
            vertexai_region: 'global',
        }),
        { code: 'CACHE_CONTROL_SERVER_UPGRADE_REQUIRED' },
    );

    // Non-Gemini-4 models do not trigger the cache_control upgrade block.
    const olderModelPrepared = await hook({
        chat_completion_source: VERTEX_SOURCE,
        model: 'gemini-3.8-flash',
        stream: true,
        vertexai_auth_mode: 'full',
        vertexai_region: 'global',
    });
    assert.equal(olderModelPrepared.ticket, 'ticket_1234567890abcdef');
});

test('Tauri parameters write, read, scope, and guard cache_control: { mode: "off" }', () => {
    const applied = applyTauriParameters({
        chat_completion_source: VERTEX_SOURCE,
        model: 'gemini-helium',
        custom_include_body: '',
        custom_exclude_body: '',
        custom_include_headers: '',
    }, { tier: TIER.STANDARD, paygoOnly: false, cacheControl: CACHE_CONTROL.OFF }, { yaml });
    assert.deepEqual(yaml.parse(applied.custom_include_body), { cache_control: { mode: 'off' } });
    assert.equal(readTauriState(applied, { yaml }).cacheControl, CACHE_CONTROL.OFF);

    // Non-Gemini-4 models omit cache_control from the outgoing body.
    const omitted = applyTauriParameters({
        chat_completion_source: VERTEX_SOURCE,
        model: 'gemini-3.8-flash',
        custom_include_body: yaml.stringify({ cache_control: { mode: 'off' } }),
        custom_exclude_body: '',
        custom_include_headers: '',
    }, { tier: TIER.STANDARD, paygoOnly: false, cacheControl: CACHE_CONTROL.OFF }, { yaml });
    assert.equal(omitted.custom_include_body, '');

    // Excluded cache_control fails closed when disabling cache writes.
    assert.throws(() => applyTauriParameters({
        chat_completion_source: AI_STUDIO_SOURCE,
        model: 'gemini-4-helium',
        custom_include_body: '',
        custom_exclude_body: yaml.stringify(['cache_control']),
        custom_include_headers: '',
    }, { tier: TIER.STANDARD, paygoOnly: false, cacheControl: CACHE_CONTROL.OFF }, { yaml }), { code: 'TAURI_EXCLUDE_CONFLICT' });
});
