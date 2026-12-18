import test from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLED_MODEL_POLICY, getActiveModelPolicy } from '../src/model-policy.js';
import { MODEL_POLICY_CACHE_KEY, parseModelPolicyDocument, refreshModelPolicyFromGitHub,
    restoreBundledModelPolicy, restoreCachedModelPolicy } from '../src/model-policy-updater.js';
import { createCostContext } from '../src/cost-context.js';
import { estimateRecord, priceKey } from '../src/cost-model.js';

// Test dates move with the bundled catalog so freshness checks remain meaningful.
const pricingDate = days => new Date(Date.parse(BUNDLED_MODEL_POLICY.pricing.updatedAt) + days * 86_400_000).toISOString().slice(0, 10);
const key = { source: 'vertexai', model: 'gemini-test', tier: 'standard' };
const entry = { ...key, input: 2, cachedInput: 0.2, output: 12, sourceUrl: 'https://cloud.google.com/vertex-ai/generative-ai/pricing' };
function catalog(overrides = {}) {
    return { updatedAt: pricingDate(1), currency: 'USD', unit: 'per_million_tokens', entries: [entry], ...overrides };
}
function policy(pricing = catalog()) { return { ...BUNDLED_MODEL_POLICY, pricing }; }
const logger = { warn() {} };
const now = Math.max(...[BUNDLED_MODEL_POLICY.updatedAt, BUNDLED_MODEL_POLICY.aiStudio.updatedAt, pricingDate(1)].map(date => Date.parse(date))) + 12 * 60 * 60 * 1_000;
function storage() {
    let text = JSON.stringify(BUNDLED_MODEL_POLICY);
    return { getItem: () => text, setItem: (_key, value) => { text = value; } };
}
function refresh(document, cache = storage()) {
    return refreshModelPolicyFromGitHub({ fetchImpl: async () => new Response(JSON.stringify(document)), storage: cache, logger, now });
}
test.afterEach(restoreBundledModelPolicy);

test('price-only update is installed with policy and survives cache restoration and legacy publishers', async () => {
    const cache = storage();
    const result = await refresh(policy(), cache);
    assert.equal(result.changed, true);
    assert.equal(result.pricingSnapshot, pricingDate(1));
    assert.deepEqual(getActiveModelPolicy().pricing, catalog());
    const legacy = { ...BUNDLED_MODEL_POLICY };
    delete legacy.pricing;
    assert.equal((await refresh(legacy, cache)).changed, false);
    assert.deepEqual(JSON.parse(cache.getItem(MODEL_POLICY_CACHE_KEY)).pricing, catalog());
    restoreBundledModelPolicy();
    assert.equal(restoreCachedModelPolicy({ storage: cache, logger, now }).applied, true);
    assert.deepEqual(getActiveModelPolicy().pricing, catalog());
});

test('invalid pricing rejects the entire support update without modifying active state or cache', async () => {
    const cache = storage();
    const original = cache.getItem();
    const invalid = [null, catalog({ currency: 'EUR' }), catalog({ unit: 'per_token' }), catalog({ updatedAt: '2026-02-30' }),
        catalog({ entries: [{ ...entry, input: '2' }] }), catalog({ entries: [{ ...entry, cachedInput: -1 }] }),
        catalog({ entries: [{ ...entry, longInput: 1 }] }), catalog({ entries: [{ ...entry, source: 'openai' }] }),
        catalog({ entries: [{ ...entry, model: 'Gemini-Test' }] }), catalog({ entries: [{ ...entry, tier: 'batch' }] }),
        catalog({ entries: [{ ...entry, validUntil: pricingDate(0) }] }),
        catalog({ entries: [{ ...entry, sourceUrl: 'javascript:alert(1)' }] }),
        catalog({ entries: [entry, entry] }), catalog({ entries: Array(257).fill(entry) }),
        catalog({ updatedAt: pricingDate(-1) }), catalog({ updatedAt: pricingDate(30) })];
    for (const pricing of invalid) {
        const document = policy(pricing);
        document.updatedAt = pricingDate(1);
        const result = await refresh(document, cache);
        assert.equal(result.applied, false, JSON.stringify(pricing));
        assert.deepEqual(getActiveModelPolicy(), BUNDLED_MODEL_POLICY);
        assert.equal(cache.getItem(), original);
    }
});

test('empty catalog explicitly removes auto prices, while absence preserves them', async () => {
    assert.equal((await refresh(policy(catalog({ entries: [] })))).applied, true);
    assert.deepEqual(getActiveModelPolicy().pricing.entries, []);
    const legacy = { ...BUNDLED_MODEL_POLICY };
    delete legacy.pricing;
    assert.equal(Object.hasOwn(parseModelPolicyDocument(legacy), 'pricing'), false);
});

test('manual overrides stay independent from automatic catalog and request snapshots', () => {
    let prices = catalog();
    let date = now;
    const context = { extensionSettings: {}, saveSettingsDebounced() {} };
    const api = createCostContext({ getContext: () => context, getPricing: () => prices, now: () => date });
    const data = { chat_completion_source: key.source, model: key.model };
    const captured = api.getUsagePrice(data, key);
    assert.equal(captured.input, 2);
    assert.equal(api.getPriceInfo(key).source, 'catalog');
    context.extensionSettings['vertex-paygo-costs'].prices[priceKey(key)] = { input: -1 };
    assert.equal(api.getUsagePrice(data, key).input, 2, 'invalid legacy override must not hide valid catalog');
    assert.equal(api.getPriceInfo(key).source, 'catalog');
    api.setPrice(key, { input: 3, cachedInput: 0.3, output: 15 });
    prices = catalog({ entries: [{ ...entry, input: 4 }, { ...entry, model: 'gemini-other' }] });
    assert.equal(api.getUsagePrice(data, key).input, 3);
    assert.equal(api.getPriceInfo(key).source, 'manual');
    assert.equal(Object.keys(context.extensionSettings['vertex-paygo-costs'].prices).length, 1);
    api.resetPrice(key);
    assert.equal(api.getUsagePrice(data, key).input, 4);
    assert.equal(captured.input, 2);
    const record = { status: 'complete', price: captured, usage: { promptTokenCount: 1_000_000, candidatesTokenCount: 0 } };
    assert.equal(estimateRecord(record, api.getPrices()[priceKey(key)]).amount, 2);
    prices = catalog({ entries: [{ ...entry, validUntil: pricingDate(1) }] });
    assert.equal(api.getUsagePrice(data, key).input, 2);
    // validUntil expires at midnight Google HQ time (Pacific Time, UTC-8 in winter).
    date = Date.parse(`${pricingDate(2)}T07:59:59.000Z`);
    assert.equal(api.getUsagePrice(data, key).input, 2);
    date = Date.parse(`${pricingDate(2)}T08:00:00.000Z`);
    assert.equal(api.getUsagePrice(data, key), null);
    assert.equal(api.getPriceInfo(key).source, 'missing');
    api.setPrice(key, { input: 0, cachedInput: 0, output: 0 });
    assert.equal(api.getUsagePrice(data, key).input, 0);
});
