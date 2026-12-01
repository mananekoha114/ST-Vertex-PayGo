import test from 'node:test';
import assert from 'node:assert/strict';
import yaml from 'yaml';
import { initTauriTavern, assertTauriCapabilities } from '../src/tauri-runtime.js';
import { currentTauriRequest } from '../src/tauri-ui.js';
import { createMessageCosts, getMessageCost } from '../src/message-costs.js';
import { nativeContext, nativeDocument, nativeStore } from './helpers/native-dom.js';

test('native bootstrap, UI, fetch, streaming ledger and teardown work together without a Node plugin', async () => {
    const context = nativeContext(); const documentRef = nativeDocument(); const store = nativeStore();
    const requests = []; const notices = []; const originalFetch = async (url, options) => {
        requests.push({ url, data: JSON.parse(options.body) });
        assert.equal(url, '/api/backends/chat-completions/generate');
        return new Response('data: {"candidates":[{"content":{"parts":[{"text":"private answer"}]}}]}\n\n'
            + 'data: {"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":3,"thoughtsTokenCount":2,"cachedContentTokenCount":4}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    };
    const target = { document: documentRef, fetch: originalFetch, location: { origin: 'http://tauri.localhost' },
        __TAURITAVERN__: { ready: Promise.resolve(), api: { extension: { store }, llmConnections: { save: async () => {} } } },
        setInterval: () => 7, clearInterval(id) { assert.equal(id, 7); } };
    const runtime = await initTauriTavern({ target, getContext: () => context, loadLibrary: async () => ({ yaml }),
        notifyError: message => notices.push(message), factories: { refreshPolicy: async () => ({ changed: false }) } });
    const tier = documentRef.getElementById('vertex-paygo-tier'); tier.value = 'flex'; await tier.fire('change');
    const data = { ...currentTauriRequest(context), stream: true, messages: [{ content: 'private prompt' }] };
    await context.eventSource.emit('request', data);
    const response = await target.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: JSON.stringify(data) });
    assert.match(await response.text(), /private answer/);
    await runtime.usageClient.flush();
    const records = [...store.files.entries()].filter(([key]) => key.startsWith('vertex-paygo/chat-')).map(([, value]) => value);
    assert.equal(records.length, 1);
    assert.equal(records[0].tier, 'flex');
    assert.equal(records[0].usage.thoughtsTokenCount, 2);
    assert.equal(records[0].usage.cachedContentTokenCount, 4);
    assert.equal(records[0].requestOrigin, 'chat');
    assert.ok(records[0].credentialId);
    assert.deepEqual(store.files.get('vertex-paygo/ledger-meta/index'), { chatIds: [records[0].chatId], hasUnscoped: false });
    assert.doesNotMatch(JSON.stringify(records), /private prompt|private answer/);
    assert.equal(yaml.parse(requests[0].data.custom_include_headers)['X-Vertex-AI-LLM-Shared-Request-Type'], 'flex');
    assert.equal(requests[0].data.reverse_proxy, undefined);
    assert.equal(Object.keys(requests[0].data).some(key => key.startsWith('__vertex')), false);
    assert.deepEqual(notices, []);
    runtime.destroy(); assert.equal(target.fetch, originalFetch);
    assert.equal(documentRef.getElementById('vertex-paygo-settings'), null);
});

test('native non-streaming usage stays consumable and is explicitly marked approximate', async () => {
    const context = nativeContext(); const documentRef = nativeDocument(); const store = nativeStore();
    const original = { choices: [{ message: { content: 'answer' } }], usage: { prompt_tokens: 100, completion_tokens: 20,
        total_tokens: 150, prompt_tokens_details: { cached_tokens: 30 } } };
    const target = { document: documentRef, location: { origin: 'http://tauri.localhost' }, fetch: async () => Response.json(original),
        __TAURITAVERN__: { api: { extension: { store }, llmConnections: { save: async () => {} } } },
        setInterval: () => 1, clearInterval() {} };
    const runtime = await initTauriTavern({ target, getContext: () => context, loadLibrary: async () => ({ yaml }),
        factories: { refreshPolicy: async () => ({ changed: false }) } });
    const data = { ...currentTauriRequest(context), stream: false };
    const response = await target.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: JSON.stringify(data) });
    assert.deepEqual(await response.json(), original);
    await runtime.usageClient.flush();
    const [record] = [...store.files.entries()].filter(([key]) => key.startsWith('vertex-paygo/chat-')).map(([, value]) => value);
    assert.equal(record.usageAccuracy, 'tauri-normalized');
    assert.equal(record.usage.cachedContentTokenCount, 30);
    assert.equal(record.usage.thoughtsTokenCount, undefined);
    runtime.destroy();
});

test('native runtime binds a foreground reply to normalized usage and restores its message snapshot', async () => {
    const context = nativeContext(); const documentRef = nativeDocument(); const store = nativeStore();
    context.chat = [{ is_user: true, mes: 'prompt' }];
    Object.assign(context.eventTypes, {
        GENERATION_AFTER_COMMANDS: 'generation', MESSAGE_RECEIVED: 'message',
    });
    const original = { choices: [{ message: { content: 'answer' } }], usage: {
        input_tokens: 12, output_tokens: 4, prompt_tokens_details: { cached_tokens: 3 },
    } };
    const target = { document: documentRef, location: { origin: 'http://tauri.localhost' },
        fetch: async () => Response.json(original),
        __TAURITAVERN__: { api: { extension: { store }, llmConnections: { save: async () => {} } } },
        setInterval: () => 1, clearInterval() {} };
    let tracker; let destroyed = false;
    const runtime = await initTauriTavern({ target, getContext: () => context, loadLibrary: async () => ({ yaml }),
        factories: { refreshPolicy: async () => ({ changed: false }),
            messageCosts(options) {
                const actual = createMessageCosts(options);
                tracker = { ...actual, destroy() { destroyed = true; actual.destroy(); } };
                return tracker;
            },
        } });
    try {
        await context.eventSource.emit('generation', 'normal', {}, false);
        const data = { ...currentTauriRequest(context), model: 'gemini-2.0-flash', stream: false, type: 'normal' };
        await context.eventSource.emit('request', data);
        const response = await target.fetch('/api/backends/chat-completions/generate', {
            method: 'POST', body: JSON.stringify(data),
        });
        assert.deepEqual(await response.json(), original);
        const reply = { is_user: false, mes: 'answer', extra: {}, swipe_id: 0 };
        context.chat.push(reply);
        await context.eventSource.emit('message', 1, 'normal');
        await runtime.usageClient.flush();
        await tracker.refresh();
        const [record] = [...store.files.entries()].filter(([key]) => key.startsWith('vertex-paygo/chat-')).map(([, value]) => value);
        const snapshot = getMessageCost(reply);
        assert.equal(snapshot.requests.length, 1);
        assert.equal(snapshot.requests[0].id, record.id);
        assert.equal(snapshot.requests[0].record.usageAccuracy, 'tauri-normalized');
        assert.deepEqual(snapshot.requests[0].record.usage, {
            promptTokenCount: 12, cachedContentTokenCount: 3, candidatesTokenCount: 4,
        });
        assert.equal(snapshot.requests[0].timing.interrupted, false);
    } finally {
        runtime.destroy();
    }
    assert.equal(destroyed, true);
});

test('missing native capabilities fail before loading libraries or installing hooks', async () => {
    const context = nativeContext();
    assert.throws(() => assertTauriCapabilities(context, { api: {} }), { code: 'TAURI_CAPABILITIES_UNAVAILABLE' });
    await assert.rejects(initTauriTavern({ target: { __TAURITAVERN__: {} }, getContext: () => context,
        loadLibrary: () => assert.fail('must not load unsupported host libraries') }), { code: 'TAURI_CAPABILITIES_UNAVAILABLE' });
});

test('native placement settings save, immediately rerender messages and survive runtime reload', async () => {
    const context = nativeContext(); const documentRef = nativeDocument(); const store = nativeStore();
    let saves = 0;
    context.saveSettingsDebounced = () => { saves++; };
    const target = { document: documentRef, location: { origin: 'http://tauri.localhost' }, fetch: async () => Response.json({}),
        __TAURITAVERN__: { api: { extension: { store }, llmConnections: { save: async () => {} } } },
        setInterval: () => 1, clearInterval() {} };
    const displayed = []; const recentDisplayed = [];
    const start = () => initTauriTavern({ target, getContext: () => context, loadLibrary: async () => ({ yaml }),
        factories: { refreshPolicy: async () => ({ changed: false }),
            messageCostUi: ({ getPlacement, getRecentCount }) => ({ render() { displayed.push(getPlacement()); recentDisplayed.push(getRecentCount()); }, destroy() {} }),
        } });
    let runtime = await start();
    assert.equal(displayed.at(-1), 'avatar');
    const select = documentRef.getElementById('vertex-paygo-message-cost-placement');
    select.value = 'hidden'; await select.fire('change');
    assert.equal(displayed.at(-1), 'hidden');
    assert.equal(saves, 1);
    const recentInput = documentRef.getElementById('vertex-paygo-message-cost-recent-count');
    assert.equal(recentDisplayed.at(-1), 20);
    recentInput.value = '8'; await recentInput.fire('change');
    assert.equal(recentDisplayed.at(-1), 8);
    assert.equal(saves, 2);
    runtime.destroy();
    runtime = await start();
    assert.equal(documentRef.getElementById('vertex-paygo-message-cost-placement').value, 'hidden');
    assert.equal(displayed.at(-1), 'hidden');
    assert.equal(documentRef.getElementById('vertex-paygo-message-cost-recent-count').value, '8');
    assert.equal(recentDisplayed.at(-1), 8);
    const restored = documentRef.getElementById('vertex-paygo-message-cost-placement');
    restored.value = 'header'; await restored.fire('change');
    assert.equal(displayed.at(-1), 'header');
    assert.equal(saves, 3);
    runtime.destroy();
});

test('capability gate accepts optional reads without requiring a second storage read API', () => {
    const context = nativeContext();
    const store = { setJson() {}, tryGetJson() {}, listKeys() {} };
    assert.equal(assertTauriCapabilities(context, { api: { extension: { store }, llmConnections: { save() {} } } }), store);
});

test('initTauriTavern wires known conversations into usage client and cost UI, and stays compatible with legacy costContext mocks', async () => {
    const context = nativeContext();
    context.characters = [{ avatar: 'alice.png', name: 'Alice' }];
    context.extensionSettings['vertex-paygo-costs'] = {
        conversations: {
            [JSON.stringify(['character', 'alice.png', 'old-chat'])]: 'legacy-chat-1',
        },
        prices: {},
    };
    const documentRef = nativeDocument();
    const store = nativeStore();
    await store.setJson({
        namespace: 'vertex-paygo',
        table: 'chat-legacy-chat-1',
        key: 'old-req-1',
        value: {
            id: 'old-req-1',
            chatId: 'legacy-chat-1',
            source: 'vertexai',
            model: 'gemini-2.5-flash',
            tier: 'standard',
            status: 'complete',
            createdAt: '2026-09-20T00:00:00.000Z',
            usage: { promptTokenCount: 10, candidatesTokenCount: 5 },
        },
    });
    let capturedCostUiOptions = null;
    const target = {
        document: documentRef,
        location: { origin: 'http://tauri.localhost' },
        fetch: async () => Response.json({}),
        __TAURITAVERN__: { ready: Promise.resolve(), api: { extension: { store }, llmConnections: { save: async () => {} } } },
        setInterval: () => 1,
        clearInterval() {},
    };
    const runtime = await initTauriTavern({
        target,
        getContext: () => context,
        loadLibrary: async () => ({ yaml }),
        factories: {
            refreshPolicy: async () => ({ changed: false }),
            costUi(options) {
                capturedCostUiOptions = options;
                return { destroy() {} };
            },
        },
    });
    try {
        const listed = capturedCostUiOptions.listConversations();
        assert.equal(listed.length, 1);
        assert.equal(listed[0].chatId, 'legacy-chat-1');
        assert.equal(listed[0].ownerName, 'Alice');

        const catalog = await runtime.usageClient.readUsageCatalog();
        assert.equal(catalog.ok, true);
        assert.deepEqual(catalog.conversations, [{
            chatId: 'legacy-chat-1',
            requestCount: 1,
            lastCreatedAt: '2026-09-20T00:00:00.000Z',
        }]);
    } finally {
        runtime.destroy();
    }

    // Compatible with mocked costContext factory that omits listConversations().
    let legacyCostUiOptions = null;
    const runtimeLegacyMock = await initTauriTavern({
        target,
        getContext: () => context,
        loadLibrary: async () => ({ yaml }),
        factories: {
            refreshPolicy: async () => ({ changed: false }),
            costContext: () => ({
                getChatId: () => 'c1',
                getPrices: () => ({}),
                getPriceInfo: () => ({}),
                setPrice() {},
                resetPrice() {},
                captureUsageContext: () => 'c1',
                getUsagePrice: () => null,
                getMessageCostPlacement: () => 'avatar',
                setMessageCostPlacement() {},
                getMessageCostRecentCount: () => 20,
                setMessageCostRecentCount() {},
                destroy() {},
            }),
            costUi(options) {
                legacyCostUiOptions = options;
                return { destroy() {} };
            },
        },
    });
    try {
        assert.deepEqual(legacyCostUiOptions.listConversations(), []);
        const catalog = await runtimeLegacyMock.usageClient.readUsageCatalog();
        assert.equal(catalog.ok, true);
    } finally {
        runtimeLegacyMock.destroy();
    }
});
