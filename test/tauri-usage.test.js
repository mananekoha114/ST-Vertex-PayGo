/*
 * Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTauriUsageClient } from '../src/tauri-usage.js';

function memoryStore() {
    const data = new Map();
    const path = ({ namespace, table, key }) => `${namespace}/${table}/${key}`;
    return {
        data,
        async setJson(options) { data.set(path(options), structuredClone(options.value)); },
        async tryGetJson(options) {
            const key = path(options);
            return data.has(key) ? { found: true, value: data.get(key) } : { found: false };
        },
        async listKeys({ namespace, table }) {
            const prefix = `${namespace}/${table}/`;
            return [...data.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
        },
    };
}

const metadata = (id, extra = {}) => ({
    id, chatId: 'chat-1', source: 'vertexai', model: 'gemini', tier: 'standard',
    paygoOnly: true, stream: true, price: { input: 1, cachedInput: .1, output: 2 },
    startedAt: '2026-09-22T00:00:00Z', ...extra,
});

test('oversized SSE event recovery handles a split delimiter and final unterminated usage event', async () => {
    const store = memoryStore(); const client = createTauriUsageClient({ store });
    const chunks = ['data: "' + 'x'.repeat(1024 * 1024) + '"\r', '\n', '\r', '\n',
        'data: {"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":5}}'];
    let index = 0;
    const body = new ReadableStream({ pull(controller) {
        if (index === chunks.length) controller.close();
        else controller.enqueue(new TextEncoder().encode(chunks[index++]));
    } });
    const response = client.observeResponse(new Response(body), metadata('oversized-split'));
    assert.equal(await response.text(), chunks.join(''));
    const { records } = await client.readUsage('chat-1');
    assert.equal(records[0].usage.candidatesTokenCount, 5);
    assert.equal(records[0].status, 'incomplete');
});

test('non-streaming raw Gemini usage and error responses preserve their semantics', async () => {
    const store = memoryStore(); const client = createTauriUsageClient({ store });
    const good = client.observeResponse(Response.json({ usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1,
        thoughtsTokenCount: 3, cachedContentTokenCount: 1 } }), metadata('raw', { stream: false }));
    await good.text();
    const bad = client.observeResponse(Response.json({ error: { message: 'private error' } }), metadata('error', { stream: false }));
    await bad.text();
    const { records } = await client.readUsage('chat-1');
    assert.equal(records.find(item => item.id === 'raw').usage.thoughtsTokenCount, 3);
    assert.equal(records.find(item => item.id === 'error').status, 'failed');
    assert.doesNotMatch(JSON.stringify(records), /private error/);
});

test('parses Gemini SSE across byte boundaries as cumulative snapshots and preserves response bytes', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const source = 'data: {"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2}}\n\n'
        + 'data: {"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"thoughtsTokenCount":3,"cachedContentTokenCount":4,"trafficType":"ON_DEMAND","promptTokensDetails":[{"modality":"TEXT","tokenCount":10}]}}\n\n';
    const bytes = new TextEncoder().encode(source);
    const body = new ReadableStream({ start(controller) {
        for (const end of [1, 7, 29, 71, bytes.length]) {
            const start = this.last ?? 0; controller.enqueue(bytes.slice(start, end)); this.last = end;
        }
        controller.close();
    } });
    const observed = client.observeResponse(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), metadata('sse'));
    assert.equal(await observed.text(), source);
    await client.flush();
    const { records, truncated } = await client.readUsage('chat-1');
    assert.equal(truncated, false);
    assert.equal(records[0].usage.candidatesTokenCount, 5);
    assert.equal(records[0].usage.thoughtsTokenCount, 3);
    assert.equal(records[0].usage.trafficType, 'ON_DEMAND');
    assert.deepEqual(records[0].usage.promptTokensDetails, [{ modality: 'TEXT', tokenCount: 10 }]);
});

test('maps a non-stream normalized response without deriving thoughts from totals', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const response = new Response(JSON.stringify({ usage: {
        input_tokens: 12, output_tokens: 4, prompt_tokens_details: { cached_tokens: 3 }, total_tokens: 99,
        requestBody: 'secret prompt', apiKey: 'secret-key',
    } }), { headers: { 'content-type': 'application/json' } });
    const observed = client.observeResponse(response, metadata('json', { stream: false, requestBody: 'private request', apiKey: 'secret-key' }));
    await observed.arrayBuffer();
    await client.flush();
    const record = (await client.readUsage('chat-1')).records[0];
    assert.deepEqual(record.usage, { promptTokenCount: 12, cachedContentTokenCount: 3, candidatesTokenCount: 4 });
    assert.equal(record.usageAccuracy, 'tauri-normalized');
    assert.equal(record.usage.thoughtsTokenCount, undefined);
    assert.doesNotMatch(JSON.stringify([...store.data.values()]), /private request|secret-key/);
});

test('allowlists persisted usage and marks an SSE payload error failed', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const source = 'data: {"candidates":[{"content":{"parts":[{"text":"private answer"}]}}],"apiKey":"secret","usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":1,"unknownSecret":"no"}}\n\n'
        + 'data: {"error":{"message":"upstream failed","secret":"no"}}\n\n';
    const observed = client.observeResponse(new Response(source, { headers: { 'content-type': 'text/event-stream' } }), metadata('private'));
    assert.equal(await observed.text(), source);
    await client.flush();
    const saved = (await client.readUsage('chat-1')).records[0];
    assert.equal(saved.status, 'failed');
    assert.equal(saved.errorCode, 'UPSTREAM_RESPONSE_ERROR');
    assert.deepEqual(saved.usage, { promptTokenCount: 2, candidatesTokenCount: 1 });
    assert.doesNotMatch(JSON.stringify([...store.data.values()]), /private answer|secret-key|unknownSecret|upstream failed/);
});

test('bounds capture memory while transparently forwarding oversized responses', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const source = JSON.stringify({ usage: { input_tokens: 1 }, padding: 'x'.repeat(1024 * 1024 + 1) });
    const observed = client.observeResponse(new Response(source), metadata('large', { stream: false }));
    assert.equal((await observed.text()).length, source.length);
    await client.flush();
    const saved = (await client.readUsage('chat-1')).records[0];
    assert.equal(saved.errorCode, 'USAGE_CAPTURE_LIMIT');
    assert.equal(saved.usage, null);
});

test('drops one oversized SSE event and still captures later usage metadata', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const source = `data: ${'x'.repeat(1024 * 1024 + 1)}\n\ndata: {"usageMetadata":{"promptTokenCount":7,"candidatesTokenCount":2}}\n\n`;
    const observed = client.observeResponse(new Response(source, { headers: { 'content-type': 'text/event-stream' } }), metadata('large-sse'));
    assert.equal(await observed.text(), source);
    await client.flush();
    const saved = (await client.readUsage('chat-1')).records[0];
    assert.deepEqual(saved.usage, { promptTokenCount: 7, candidatesTokenCount: 2 });
    assert.equal(saved.errorCode, 'USAGE_CAPTURE_LIMIT');
});

test('marks cancellation, missing usage, HTTP errors and explicit failures distinctly', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    let cancelled = false;
    const response = new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; } }));
    const observed = client.observeResponse(response, metadata('cancel'));
    const reader = observed.body.getReader();
    await reader.read();
    await reader.cancel();
    assert.equal(cancelled, true);
    client.observeResponse(new Response('', { status: 429 }), metadata('http'));
    client.recordFailure(metadata('failure'), Object.assign(new Error('offline'), { code: 'NETWORK_OFFLINE' }));
    const missing = client.observeResponse(new Response('{}'), metadata('missing', { stream: false }));
    await missing.text();
    await client.flush();
    const byId = Object.fromEntries((await client.readUsage('chat-1')).records.map(record => [record.id, record]));
    assert.equal(byId.cancel.errorCode, 'CLIENT_DISCONNECTED');
    assert.equal(byId.http.errorCode, 'UPSTREAM_HTTP_429');
    assert.equal(byId.failure.errorCode, 'NETWORK_OFFLINE');
    assert.equal(byId.missing.errorCode, 'USAGE_METADATA_MISSING');
});

test('an abort signal rejects response consumption and records the abort', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const abortController = new AbortController();
    let pulls = 0;
    const upstream = new Response(new ReadableStream({
        pull(controller) { if (pulls++ === 0) controller.enqueue(new TextEncoder().encode('data: {}\n\n')); },
    }));
    Object.defineProperty(upstream, 'url', { value: 'https://example.invalid/model' });
    const observed = client.observeResponse(upstream, metadata('aborted'), { signal: abortController.signal });
    assert.equal(observed.url, upstream.url);
    const reader = observed.body.getReader();
    await reader.read();
    abortController.abort(new DOMException('stop', 'AbortError'));
    await assert.rejects(reader.read(), error => error?.name === 'AbortError');
    await client.flush();
    const saved = (await client.readUsage('chat-1')).records[0];
    assert.equal(saved.errorCode, 'CLIENT_ABORTED');
});

test('serializes concurrent writes by chat and exposes storage failures after warning', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    client.recordFailure(metadata('a'), new Error('a'));
    client.recordFailure(metadata('b', { chatId: 'chat-2' }), new Error('b'));
    client.recordFailure(metadata('c'), new Error('c'));
    await client.flush();
    assert.deepEqual((await client.readUsage('chat-1')).records.map(record => record.id), ['a', 'c']);
    assert.deepEqual((await client.readUsage('chat-2')).records.map(record => record.id), ['b']);

    const warnings = [];
    const bad = createTauriUsageClient({
        store: { async listKeys() { return []; }, async tryGetJson() {}, async setJson() { throw new Error('disk full'); } },
        notifyWarning: (message, error) => warnings.push([message, error.message]),
    });
    const upstream = bad.observeResponse(new Response('{}'), metadata('bad', { stream: false }));
    assert.equal(await upstream.text(), '{}');
    await assert.rejects(bad.flush(), /disk full/);
    assert.match(warnings[0][0], /could not be added/);
    assert.equal(warnings[0][1], 'disk full');
});

test('readUsage with ids reads deduplicated keys directly without listKeys and omits missing keys without truncation', async () => {
    const baseStore = memoryStore();
    let listKeysCalls = 0;
    const requestedKeys = [];
    const store = {
        ...baseStore,
        async listKeys(options) { listKeysCalls += 1; return baseStore.listKeys(options); },
        async tryGetJson(options) {
            if (options.table !== 'ledger-meta') requestedKeys.push(options.key);
            return baseStore.tryGetJson(options);
        },
    };
    const client = createTauriUsageClient({ store });
    client.recordFailure(metadata('r2', { startedAt: '2026-09-22T00:02:00Z' }), new Error('second'));
    client.recordFailure(metadata('r1', { startedAt: '2026-09-22T00:01:00Z' }), new Error('first'));
    client.recordFailure(metadata('r3', { startedAt: '2026-09-22T00:03:00Z' }), new Error('third'));
    await client.flush();

    // Empty ids returns immediately without listKeys or tryGetJson.
    assert.deepEqual(await client.readUsage('chat-1', { ids: [] }), { ok: true, records: [], truncated: false });
    assert.equal(listKeysCalls, 0);
    assert.equal(requestedKeys.length, 0);

    // Invalid ID throws TypeError.
    await assert.rejects(client.readUsage('chat-1', { ids: ['../evil'] }), TypeError);

    // Direct lookup deduplicates, omits missing keys without setting truncated, and sorts by createdAt.
    const result = await client.readUsage('chat-1', { ids: ['r2', 'missing-key', 'r1', 'r2'] });
    assert.equal(listKeysCalls, 0);
    assert.deepEqual(requestedKeys, ['r2', 'missing-key', 'r1']);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.records.map(record => record.id), ['r1', 'r2']);

    // Repeated lookup uses in-memory finalized record cache without re-fetching r1 or r2.
    requestedKeys.length = 0;
    const cachedResult = await client.readUsage('chat-1', { ids: ['r1', 'r2'] });
    assert.deepEqual(requestedKeys, []);
    assert.deepEqual(cachedResult.records.map(record => record.id), ['r1', 'r2']);
});

test('persists unscoped chatId: null records to chat-__unscoped__, isolates chat scope, and supports credential scope', async () => {
    const store = memoryStore();
    const client = createTauriUsageClient({ store });
    const okResp = () => Response.json({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });

    await client.observeResponse(okResp(), metadata('scoped-1', {
        chatId: 'chat-1',
        stream: false,
        startedAt: '2026-09-22T01:00:00Z',
        credentialId: 'secret:api_key_vertexai:k1',
        credentialLabel: 'Vertex Key 1',
        requestOrigin: 'chat',
    })).text();
    await client.observeResponse(okResp(), metadata('unscoped-1', {
        chatId: null,
        stream: false,
        startedAt: '2026-09-22T02:00:00Z',
        credentialId: 'secret:api_key_vertexai:k1',
        credentialLabel: 'Vertex Key 1',
        requestOrigin: 'background',
    })).text();
    await client.observeResponse(okResp(), metadata('unassigned-1', {
        chatId: 'chat-2',
        stream: false,
        startedAt: '2026-09-22T03:00:00Z',
        credentialLabel: 'AIzaSyD1234567890123456789012345',
    })).text();
    await client.flush();

    assert.ok(store.data.has('vertex-paygo/chat-__unscoped__/unscoped-1'));
    assert.equal(store.data.get('vertex-paygo/chat-__unscoped__/unscoped-1').chatId, null);
    assert.equal(store.data.get('vertex-paygo/chat-chat-2/unassigned-1').credentialLabel, null);
    assert.deepEqual(store.data.get('vertex-paygo/ledger-meta/index'), {
        chatIds: ['chat-1', 'chat-2'],
        hasUnscoped: true,
    });

    // Scoped chat queries NEVER return unscoped records and reject null / __unscoped__.
    const chat1 = await client.readUsage('chat-1');
    assert.deepEqual(chat1.records.map(r => r.id), ['scoped-1']);
    const chat1Obj = await client.readUsage({ scope: 'chat', chatId: 'chat-1' });
    assert.deepEqual(chat1Obj.records.map(r => r.id), ['scoped-1']);
    await assert.rejects(client.readUsage(null), TypeError);
    await assert.rejects(client.readUsage('__unscoped__'), TypeError);

    // Credential scope scans both scoped and unscoped tables.
    const allCred = await client.readUsage({ scope: 'credential' });
    assert.deepEqual(allCred.records.map(r => r.id), ['scoped-1', 'unscoped-1', 'unassigned-1']);

    const byKey = await client.readUsage({ scope: 'credential', credentialId: 'secret:api_key_vertexai:k1' });
    assert.deepEqual(byKey.records.map(r => r.id), ['scoped-1', 'unscoped-1']);

    const unassigned = await client.readUsage({ scope: 'credential', credentialId: '__unassigned__' });
    assert.deepEqual(unassigned.records.map(r => r.id), ['unassigned-1']);
});

test('discovers pre-existing chat tables via getKnownChatIds, preserves index across restarts, and filters time ranges', async () => {
    const store = memoryStore();
    // Simulate a pre-upgrade chat table with no ledger-meta/index yet.
    await store.setJson({
        namespace: 'vertex-paygo',
        table: 'chat-legacy-1',
        key: 'old-1',
        value: {
            id: 'old-1',
            chatId: 'legacy-1',
            source: 'makersuite',
            model: 'gemini-2.5-flash',
            tier: 'standard',
            status: 'complete',
            createdAt: '2026-09-20T10:00:00.000Z',
            usage: { promptTokenCount: 5, candidatesTokenCount: 2 },
        },
    });
    let getJsonCalls = 0;
    const trackedStore = {
        ...store,
        async tryGetJson(options) {
            if (options.table !== 'ledger-meta') getJsonCalls += 1;
            return store.tryGetJson(options);
        },
    };
    const client = createTauriUsageClient({
        store: trackedStore,
        getKnownChatIds: () => ['legacy-1'],
    });
    client.recordFailure(metadata('new-1', {
        chatId: 'chat-new',
        startedAt: '2026-09-22T12:00:00.000Z',
        credentialId: 'proxy:https://proxy.example',
        credentialLabel: 'proxy.example',
        requestOrigin: 'chat',
    }), new Error('boom'));
    await client.flush();

    const fullCatalog = await client.readUsageCatalog();
    assert.equal(fullCatalog.ok, true);
    assert.deepEqual(fullCatalog.conversations.map(c => c.chatId), ['chat-new', 'legacy-1']);
    assert.deepEqual(fullCatalog.credentials.map(c => c.credentialId), ['proxy:https://proxy.example', '__unassigned__']);
    assert.equal(getJsonCalls, 2);

    // Repeated readUsage / readUsageCatalog hits in-memory cache with 0 extra getJson calls.
    const rangeResult = await client.readUsage({
        scope: 'credential',
        from: '2026-09-21T00:00:00.000Z',
        to: Date.parse('2026-09-23T00:00:00.000Z'),
    });
    assert.deepEqual(rangeResult.records.map(r => r.id), ['new-1']);
    assert.equal(getJsonCalls, 2);

    const chatRange = await client.readUsage('chat-new', {
        from: '2026-09-22T12:00:00.000Z',
        to: '2026-09-22T12:00:00.000Z',
    });
    assert.deepEqual(chatRange.records.map(r => r.id), ['new-1']);

    await assert.rejects(
        client.readUsage({ scope: 'credential', from: '2026-09-25T00:00:00Z', to: '2026-09-20T00:00:00Z' }),
        { code: 'INVALID_USAGE_RANGE' },
    );
    await assert.rejects(
        client.readUsage({ scope: 'credential', from: 'not-a-date' }),
        { code: 'INVALID_USAGE_RANGE' },
    );

    // Restarting client preserves existing ledger-meta/index chatIds when writing another chat.
    const restarted = createTauriUsageClient({ store });
    restarted.recordFailure(metadata('new-2', { chatId: 'chat-third', startedAt: '2026-09-23T00:00:00.000Z' }), new Error('err'));
    await restarted.flush();
    assert.deepEqual(store.data.get('vertex-paygo/ledger-meta/index'), {
        chatIds: ['chat-new', 'chat-third'],
        hasUnscoped: false,
    });
});

test('readSecretCatalog parses Google secret buckets and falls back safely when unavailable', async () => {
    const store = memoryStore();
    const okClient = createTauriUsageClient({
        store,
        fetchImpl: async (url, init) => {
            assert.equal(url, '/api/secrets/read');
            assert.equal(init.method, 'POST');
            assert.equal(init.body, '{}');
            return Response.json({
                api_key_makersuite: [
                    { id: 'ms-1', label: 'Studio Primary', value: 'AIza...1111', active: true },
                ],
                api_key_vertexai: true,
                vertexai_service_account_json: [
                    { id: 'sa-1', label: 'Vertex SA', value: '{...}', active: false },
                ],
            });
        },
    });
    const catalog = await okClient.readSecretCatalog();
    assert.equal(catalog.ok, true);
    assert.equal(catalog.legacy, true);
    assert.deepEqual(catalog.entries, [
        {
            credentialId: 'secret:api_key_makersuite:ms-1',
            secretKey: 'api_key_makersuite',
            secretId: 'ms-1',
            label: 'Studio Primary',
            maskedValue: 'AIza...1111',
            active: true,
        },
        {
            credentialId: 'secret:vertexai_service_account_json:sa-1',
            secretKey: 'vertexai_service_account_json',
            secretId: 'sa-1',
            label: 'Vertex SA',
            maskedValue: '{...}',
            active: false,
        },
    ]);

    // Sandbox / offline / HTTP error never throws.
    const offlineClient = createTauriUsageClient({
        store,
        fetchImpl: async () => { throw new Error('sandboxed'); },
    });
    assert.deepEqual(await offlineClient.readSecretCatalog(), { ok: true, legacy: false, entries: [] });

    const notFoundClient = createTauriUsageClient({
        store,
        fetchImpl: async () => new Response('not found', { status: 404 }),
    });
    assert.deepEqual(await notFoundClient.readSecretCatalog(), { ok: true, legacy: false, entries: [] });
});
