import test from 'node:test';
import assert from 'node:assert/strict';
import * as yaml from 'yaml';
import { AI_STUDIO_SOURCE, TIER, VERTEX_SOURCE } from '../src/constants.js';
import { installTauriTransport, TAURI_REQUEST_STATE } from '../src/tauri-transport.js';

const origin = 'http://localhost:8000';
const endpoint = '/api/backends/chat-completions/generate';

function setup({ state = { tier: TIER.FLEX, paygoOnly: false }, context = {}, usageClient,
    captureUsageContext = () => 'chat-transport', getUsagePrice = () => ({ input: 1, cachedInput: 0.1, output: 2 }) } = {}) {
    const calls = [];
    const target = {
        location: { origin },
        fetch: async (input, init) => {
            calls.push({ input, init, data: init?.body ? JSON.parse(init.body) : undefined });
            return new Response('upstream', { headers: { 'content-type': 'text/plain' } });
        },
    };
    const originalFetch = target.fetch;
    const transport = installTauriTransport({ context, target, yaml, stateProvider: () => state,
        usageClient, captureUsageContext, getUsagePrice });
    return { target, transport, calls, originalFetch };
}

function request(source = VERTEX_SOURCE, fields = {}) {
    return {
        chat_completion_source: source,
        model: 'gemini-2.0-flash',
        vertexai_region: 'global',
        stream: false,
        ...fields,
    };
}

test('settings-ready and final fetch apply native Vertex policy without a reverse proxy', async () => {
    let observed;
    const usageClient = {
        observeResponse(response, metadata, options) {
            observed = { response, metadata, options };
            return new Response('observed', { status: response.status, headers: response.headers });
        },
    };
    const f = setup({ usageClient });
    const data = request(VERTEX_SOURCE, {
        custom_include_body: yaml.stringify({ temperature: 0.2 }),
        custom_include_headers: yaml.stringify({ 'X-Trace': 'keep' }),
        custom_exclude_body: '',
    });
    f.transport(data);
    assert.equal(data.reverse_proxy, undefined);
    const controller = new AbortController();
    const result = await f.target.fetch(endpoint, {
        method: 'POST',
        headers: { 'x-csrf-token': 'fixture' },
        signal: controller.signal,
        body: JSON.stringify(data),
    });
    assert.equal(await result.text(), 'observed');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].init.method, 'POST');
    assert.equal(f.calls[0].init.headers['x-csrf-token'], 'fixture');
    assert.equal(f.calls[0].init.signal, controller.signal);
    assert.deepEqual(yaml.parse(f.calls[0].data.custom_include_headers), {
        'X-Trace': 'keep',
        'X-Vertex-AI-LLM-Shared-Request-Type': 'flex',
        'X-Server-Timeout': '1800',
    });
    assert.equal(f.calls[0].data[TAURI_REQUEST_STATE], undefined);
    assert.equal(observed.metadata.chatId, 'chat-transport');
    assert.equal(observed.metadata.source, VERTEX_SOURCE);
    assert.equal(observed.metadata.tier, TIER.FLEX);
    assert.equal(observed.metadata.paygoOnly, false);
    assert.equal(observed.options.signal, controller.signal);
});

test('native request parameters outrank the foreground state for direct generation', async () => {
    const f = setup({ state: { tier: TIER.PRIORITY, paygoOnly: true } });
    const data = request(VERTEX_SOURCE, {
        custom_include_headers: yaml.stringify({ 'X-Vertex-AI-LLM-Shared-Request-Type': 'flex' }),
    });
    await f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data) });
    assert.equal(yaml.parse(f.calls[0].data.custom_include_headers)['X-Vertex-AI-LLM-Shared-Request-Type'], 'flex');
    assert.equal(yaml.parse(f.calls[0].data.custom_include_headers)['X-Vertex-AI-LLM-Request-Type'], undefined);
});

test('AI Studio Flex uses service_tier and a service_tier exclusion blocks the send', async () => {
    const f = setup({ state: { tier: TIER.FLEX, paygoOnly: true } });
    const data = request(AI_STUDIO_SOURCE, {
        custom_include_body: yaml.stringify({ temperature: 0.2 }),
        custom_exclude_body: yaml.stringify(['service_tier']),
    });
    f.transport(data);
    await assert.rejects(f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data) }), error => {
        assert.equal(error.code, 'TAURI_EXCLUDE_CONFLICT');
        return true;
    });
    assert.equal(f.calls.length, 0);
});

test('unknown service_tier is fail-closed and non-Google requests remain untouched', async () => {
    const f = setup({ state: { tier: TIER.STANDARD, paygoOnly: false } });
    const invalid = request(AI_STUDIO_SOURCE, {
        custom_include_body: yaml.stringify({ service_tier: 'priority' }),
    });
    await assert.rejects(f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(invalid) }), error => {
        assert.equal(error.code, 'TAURI_UNKNOWN_SERVICE_TIER');
        return true;
    });
    assert.equal(f.calls.length, 0);

    const customBody = JSON.stringify({ provider: 'custom', custom_include_body: yaml.stringify({ temperature: 0.3 }) });
    const init = { method: 'POST', body: customBody, headers: { 'x-test': 'keep' } };
    await f.target.fetch(`${origin}${endpoint}`, init);
    assert.equal(f.calls[0].init, init);
    assert.equal(f.calls[0].data.custom_include_body, yaml.stringify({ temperature: 0.3 }));
});

test('background process and connection requests retain request-local state', async () => {
    const sent = [];
    const context = {
        ChatCompletionService: {
            async processRequest(data, options) {
                await Promise.resolve();
                return this.sendRequest({ ...request(data.chat_completion_source), ...data });
            },
            async sendRequest(data) {
                return target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data) });
            },
        },
        ConnectionManagerRequestService: {
            getProfile(id) { return this.profiles[id]; },
            profiles: {
                flex: { mode: 'cc', api: VERTEX_SOURCE, 'vertex-paygo': { tier: TIER.FLEX }, },
            },
            async sendRequest(id, prompt, maxTokens, custom, override) {
                return this.__chat.sendRequest({ ...request(VERTEX_SOURCE), ...override });
            },
        },
    };
    const target = {
        location: { origin },
        fetch: async (input, init) => {
            sent.push(JSON.parse(init.body));
            return new Response('ok');
        },
    };
    context.ConnectionManagerRequestService.__chat = context.ChatCompletionService;
    const transport = installTauriTransport({ context, target, yaml,
        stateProvider: () => ({ tier: TIER.PRIORITY, paygoOnly: false }),
    });
    await context.ChatCompletionService.processRequest(request(VERTEX_SOURCE), {});
    await context.ConnectionManagerRequestService.sendRequest('flex', 'p', 10);
    assert.equal(sent.length, 2);
    assert.equal(yaml.parse(sent[0].custom_include_headers)['X-Vertex-AI-LLM-Shared-Request-Type'], 'priority');
    assert.equal(yaml.parse(sent[1].custom_include_headers)['X-Vertex-AI-LLM-Shared-Request-Type'], 'flex');
    transport.destroy();
});

test('destroy restores fetch and wrapped services', async () => {
    const service = { async sendRequest(data) { return data; } };
    const context = { ChatCompletionService: service };
    const originalSend = service.sendRequest;
    const f = setup({ context });
    f.transport.destroy();
    assert.equal(f.target.fetch, f.originalFetch);
    assert.equal(service.sendRequest, originalSend);
});

test('all-empty native Standard snapshots outrank a legacy extension state', async () => {
    const f = setup({ state: { tier: TIER.FLEX, paygoOnly: true } });
    const data = request(VERTEX_SOURCE, {
        extensions: { 'vertex-paygo': { tier: TIER.FLEX, paygoOnly: true } },
        custom_include_body: '',
        custom_exclude_body: '',
        custom_include_headers: '',
    });
    f.transport(data);
    await f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data) });
    assert.equal(f.calls[0].data.custom_include_headers, '');
    assert.equal(f.calls[0].data.custom_include_body, '');
});

test('nested native preset parameters select state before a delayed host source merge', async () => {
    let chatId = 'chat-at-start';
    let observed;
    const preset = {
        chat_completion_source: VERTEX_SOURCE,
        model: 'gemini-2.0-flash',
        additional_parameters_by_source: {
            [VERTEX_SOURCE]: {
                include_body: yaml.stringify({ temperature: 0.1 }),
                exclude_body: '',
                include_headers: yaml.stringify({ 'X-Vertex-AI-LLM-Shared-Request-Type': TIER.PRIORITY }),
            },
        },
    };
    const target = {
        location: { origin },
        fetch: async (input, init) => {
            const payload = JSON.parse(init.body);
            return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
        },
    };
    const context = {
        getPresetManager: () => ({ getCompletionPresetByName: () => preset }),
        ChatCompletionService: {
            async processRequest(data) {
                await Promise.resolve();
                chatId = 'chat-after-host-work';
                return target.fetch(endpoint, {
                    method: 'POST',
                    body: JSON.stringify({ ...data, chat_completion_source: VERTEX_SOURCE,
                        model: 'gemini-2.5-flash', vertexai_region: 'global', stream: true }),
                });
            },
        },
    };
    const usageClient = {
        observeResponse(response, metadata) { observed = metadata; return response; },
    };
    const transport = installTauriTransport({ context, target, yaml, usageClient,
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        captureUsageContext: () => chatId,
        getUsagePrice: data => data.stream ? { input: 2, output: 3 } : { input: 1, output: 1 },
    });
    await context.ChatCompletionService.processRequest({}, { presetName: 'native-preset' });
    assert.equal(observed.chatId, 'chat-at-start');
    assert.equal(observed.tier, TIER.PRIORITY);
    assert.equal(observed.stream, true);
    assert.equal(observed.model, 'gemini-2.5-flash');
    assert.deepEqual(observed.price, { input: 2, output: 3 });
    transport.destroy();
});

test('final metadata updates stream and model while preserving a null chat snapshot and recording unscoped usage', async () => {
    let chatId = null;
    const observed = [];
    const failures = [];
    const usageClient = {
        observeResponse(response, metadata) { observed.push(metadata); return response; },
        recordFailure(metadata, error) { failures.push({ metadata, error }); },
    };
    const f = setup({ usageClient, state: { tier: TIER.FLEX, paygoOnly: false },
        captureUsageContext: () => chatId });
    const data = request(VERTEX_SOURCE, {
        stream: false,
        custom_include_body: '', custom_exclude_body: '', custom_include_headers: '',
    });
    f.transport(data);
    chatId = 'chat-switched-later';
    const input = new Request(`${origin}${endpoint}`, {
        method: 'POST', body: JSON.stringify({ ...data, stream: true }),
    });
    await f.target.fetch(input);
    assert.equal(observed.length, 1);
    assert.equal(observed[0].chatId, null);
    assert.equal(observed[0].stream, true);
    assert.equal(observed[0].requestOrigin, 'background');
    assert.equal(failures.length, 0);

    // Unscoped failures are also recorded with chatId: null.
    const failingTarget = {
        location: { origin },
        fetch: async () => { throw Object.assign(new Error('offline'), { code: 'NETWORK_OFFLINE' }); },
    };
    const failTransport = installTauriTransport({
        context: {},
        target: failingTarget,
        yaml,
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: false }),
        usageClient,
        captureUsageContext: () => null,
    });
    await assert.rejects(
        failingTarget.fetch(endpoint, { method: 'POST', body: JSON.stringify(request(VERTEX_SOURCE)) }),
        { code: 'NETWORK_OFFLINE' },
    );
    assert.equal(failures.length, 1);
    assert.equal(failures[0].metadata.chatId, null);
    assert.equal(failures[0].metadata.requestOrigin, 'background');
    failTransport.destroy();
});

test('tauri background requests inherit saved multi-region settings, price profile api-url, and block explicit Express on us/eu', async () => {
    const pricedRegions = [];
    let observed = null;
    const target = {
        location: { origin },
        fetch: async (_input, init) => new Response(init.body, { headers: { 'content-type': 'application/json' } }),
    };
    const profile = { id: 'p-eu', mode: 'cc', api: VERTEX_SOURCE, model: 'gemini-4-hydrogen', 'api-url': 'eu' };
    const context = {
        chatCompletionSettings: {
            chat_completion_source: VERTEX_SOURCE,
            vertexai_model: 'gemini-4-hydrogen',
            vertexai_region: 'us',
        },
        ChatCompletionService: {
            async sendRequest(data) {
                return target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data) });
            },
        },
        ConnectionManagerRequestService: {
            getProfile: id => (id === 'p-eu' ? profile : null),
            async sendRequest(_profileId, _prompt, _maxTokens, _custom, overridePayload) {
                return target.fetch(endpoint, {
                    method: 'POST',
                    body: JSON.stringify({
                        chat_completion_source: VERTEX_SOURCE,
                        model: profile.model,
                        vertexai_region: profile['api-url'],
                        ...overridePayload,
                    }),
                });
            },
        },
    };
    const usageClient = {
        observeResponse(response, metadata) { observed = metadata; return response; },
        recordFailure() {},
    };
    const transport = installTauriTransport({
        context,
        target,
        yaml,
        usageClient,
        captureUsageContext: () => 'chat-1',
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        getUsagePrice: (_data, _state, opts) => {
            pricedRegions.push(opts?.region);
            return { input: opts?.region === 'global' ? 1.5 : 1.65, output: 7.5 };
        },
    });

    // Background sendRequest omitting vertexai_region inherits saved 'us' instead of failing as 'us-central1'.
    await context.ChatCompletionService.sendRequest({
        chat_completion_source: VERTEX_SOURCE,
        model: 'gemini-4-hydrogen',
        messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(observed.region, 'us');
    assert.equal(pricedRegions.at(-1), 'us');

    // ConnectionManager profile maps api-url ('eu') at metadata snapshot time.
    pricedRegions.length = 0;
    await context.ConnectionManagerRequestService.sendRequest('p-eu', 'hi', 32);
    assert.equal(observed.region, 'eu');
    assert.deepEqual(pricedRegions, ['eu']);

    // Explicit Express mode on us/eu is blocked cleanly.
    await assert.rejects(
        context.ChatCompletionService.sendRequest({
            chat_completion_source: VERTEX_SOURCE,
            model: 'gemini-4-hydrogen',
            vertexai_region: 'us',
            vertexai_auth_mode: 'express',
            messages: [{ role: 'user', content: 'hi' }],
        }),
        { code: 'MULTI_REGION_REQUIRES_FULL_AUTH' },
    );

    transport.destroy();
});

test('resolves credentialId, sanitized credentialLabel, and requestOrigin across priority levels', async () => {
    const observed = [];
    const usageClient = {
        observeResponse(response, metadata) { observed.push(metadata); return response; },
        recordFailure() {},
    };
    const longLabel = '  ' + 'A'.repeat(150) + '  ';
    const profiles = {
        proxyProf: {
            id: 'p-proxy',
            name: 'Proxy Prof',
            mode: 'cc',
            api: VERTEX_SOURCE,
            reverse_proxy: 'https://user:topsecret@proxy.example.com:8443/v1/gemini/?api_key=leak#frag',
            proxy_password: 'super-secret-password',
        },
        secretProf: {
            id: 'p-sec',
            name: 'Backup Key Profile',
            mode: 'cc',
            api: AI_STUDIO_SOURCE,
            'secret-id': 'key-2',
        },
        plainProf: {
            id: 'p-plain',
            name: 'Plain Vertex Profile',
            mode: 'cc',
            api: VERTEX_SOURCE,
        },
    };
    let chatId = 'chat-1';
    const target = {
        location: { origin },
        fetch: async (_input, init) => new Response(init.body, { headers: { 'content-type': 'application/json' } }),
    };
    const context = {
        chatCompletionSettings: { vertexai_auth_mode: 'express' },
        secret_state: {
            api_key_makersuite: [
                { id: 'key-1', label: 'Primary Studio Key', active: true },
                { id: 'key-2', label: longLabel, active: false },
                { id: 'key-raw', label: 'AIzaSyD1234567890123456789012345', active: false },
            ],
            vertexai_service_account_json: [
                { id: 'sa-1', label: 'Prod SA', active: true },
            ],
            api_key_vertexai: [
                { id: 'vk-1', label: 'Express Vertex Key', active: true },
            ],
        },
        extensionSettings: {
            connectionManager: {
                selectedProfile: 'p-plain',
                profiles: [profiles.plainProf],
                modelTargets: [
                    {
                        id: 'mt-story',
                        name: 'Story Agent',
                        kind: 'tauritavern.modelTarget',
                        mode: 'cc',
                        api: VERTEX_SOURCE,
                        model: 'gemini-2.5-pro',
                        'api-url': 'global',
                    },
                ],
            },
        },
        ChatCompletionService: {
            async sendRequest(data) {
                return target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data) });
            },
        },
        ConnectionManagerRequestService: {
            getProfile: id => profiles[id] ?? null,
            async sendRequest(profileId, _prompt, _maxTokens, _custom, overridePayload) {
                const p = profiles[profileId];
                return target.fetch(endpoint, {
                    method: 'POST',
                    body: JSON.stringify({
                        chat_completion_source: p.api,
                        model: 'gemini-2.0-flash',
                        vertexai_region: 'global',
                        ...overridePayload,
                    }),
                });
            },
        },
    };
    const transport = installTauriTransport({
        context,
        target,
        yaml,
        usageClient,
        captureUsageContext: () => chatId,
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
    });

    // 1. Priority 1: reverse_proxy strips userinfo/query/hash/trailing slash and never records proxy_password.
    await context.ConnectionManagerRequestService.sendRequest('proxyProf', 'hi', 16);
    assert.equal(observed.at(-1).credentialId, 'proxy:https://proxy.example.com:8443/v1/gemini');
    assert.equal(observed.at(-1).credentialLabel, 'proxy.example.com:8443/v1/gemini');
    assert.equal(observed.at(-1).requestOrigin, 'chat-background');
    assert.doesNotMatch(JSON.stringify(observed.at(-1)), /topsecret|super-secret-password|api_key=leak|frag/);

    // 2. Priority 2: explicit secret_id on profile + sanitized/truncated 120-char label.
    await context.ConnectionManagerRequestService.sendRequest('secretProf', 'hi', 16);
    assert.equal(observed.at(-1).credentialId, 'secret:api_key_makersuite:key-2');
    assert.equal(observed.at(-1).credentialLabel, 'A'.repeat(120));
    assert.equal(observed.at(-1).requestOrigin, 'chat-background');

    // 2b. Priority 2: explicit data.secret_id with raw API key pasted as label is scrubbed to null.
    const rawLabelReq = request(AI_STUDIO_SOURCE, { secret_id: 'key-raw' });
    transport(rawLabelReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(rawLabelReq) });
    assert.equal(observed.at(-1).credentialId, 'secret:api_key_makersuite:key-raw');
    assert.equal(observed.at(-1).credentialLabel, null);
    assert.equal(observed.at(-1).requestOrigin, 'chat');

    // 2c. Priority 2: vertexai full authMode picks vertexai_service_account_json.
    const fullSaReq = request(VERTEX_SOURCE, { vertexai_auth_mode: 'full', secret_id: 'sa-1' });
    transport(fullSaReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(fullSaReq) });
    assert.equal(observed.at(-1).credentialId, 'secret:vertexai_service_account_json:sa-1');
    assert.equal(observed.at(-1).credentialLabel, 'Prod SA');

    // 3. Priority 3: active entry in context.secret_state[secretKey].
    const activeReq = request(AI_STUDIO_SOURCE);
    transport(activeReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(activeReq) });
    assert.equal(observed.at(-1).credentialId, 'secret:api_key_makersuite:key-1');
    assert.equal(observed.at(-1).credentialLabel, 'Primary Studio Key');

    // 4a. Priority 4: matched Tauri modelTarget when no active secret_state exists.
    context.secret_state = {};
    const targetReq = request(VERTEX_SOURCE, { model: 'gemini-2.5-pro', vertexai_region: 'global' });
    transport(targetReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(targetReq) });
    assert.equal(observed.at(-1).credentialId, 'target:mt-story');
    assert.equal(observed.at(-1).credentialLabel, 'Agent · Story Agent');

    // 4b. Priority 4: ConnectionManager profile preserved across target.fetch when body omits profile ID.
    chatId = null;
    await context.ConnectionManagerRequestService.sendRequest('plainProf', 'hi', 16);
    assert.equal(observed.at(-1).credentialId, 'profile:p-plain');
    assert.equal(observed.at(-1).credentialLabel, 'Plain Vertex Profile');
    assert.equal(observed.at(-1).chatId, null);
    assert.equal(observed.at(-1).requestOrigin, 'background');

    // 5. Priority 5: fallback default:<source>:<authMode || 'default'>.
    context.extensionSettings.connectionManager = {};
    const fallbackReq = request(VERTEX_SOURCE, { vertexai_auth_mode: 'full' });
    await context.ChatCompletionService.sendRequest(fallbackReq);
    assert.equal(observed.at(-1).credentialId, 'default:vertexai:full');
    assert.equal(observed.at(-1).credentialLabel, null);
    assert.equal(observed.at(-1).requestOrigin, 'background');

    transport.destroy();
});
