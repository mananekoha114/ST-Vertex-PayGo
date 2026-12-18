import test from 'node:test';
import assert from 'node:assert/strict';
import { installRequestTransport, REQUEST_STATE_KEY } from '../src/request-transport.js';

const origin = 'http://localhost:8000';
const endpoint = '/api/backends/chat-completions/generate';
const flex = { tier: 'flex', paygoOnly: false };
const standard = { tier: 'standard', paygoOnly: false };
const data = () => ({ chat_completion_source: 'makersuite', model: 'gemini-2.5-pro', stream: false });

function setup({ state = flex, prepare, presets = {}, profiles = {}, captureUsageContext, getUsagePrice } = {}) {
    const sent = [];
    const prepared = [];
    const target = { location: { origin }, fetch: async (input, init) => {
        sent.push({ input, init, data: init?.body ? JSON.parse(init.body) : undefined });
        return 'response';
    } };
    class ChatCompletionService {
        static async processRequest(payload, options) {
            // Model the host's clone/merge boundary and async preset work.
            await Promise.resolve();
            return this.sendRequest({ ...data(), ...presets[options.presetName]?.payload, ...structuredClone(payload) });
        }
        static sendRequest(payload, extract, signal) {
            return target.fetch(endpoint, { method: 'POST', body: JSON.stringify(payload), signal });
        }
    }
    class ConnectionManagerRequestService {
        static getProfile(id) { return profiles[id]; }
        static sendRequest(id, prompt, max, custom, overrides) {
            const profile = this.getProfile(id);
            return ChatCompletionService.processRequest({ ...data(), secret_id: profile['secret-id'], ...overrides },
                { presetName: custom.includePreset === false ? undefined : profile.preset });
        }
    }
    const context = { ChatCompletionService, ConnectionManagerRequestService,
        getPresetManager: () => ({ getCompletionPresetByName: name => presets[name] }) };
    const hook = installRequestTransport({ context, target, stateProvider: () => state, captureUsageContext, getUsagePrice,
        logger: { error() {} }, serverClient: { prepare: async payload => {
            prepared.push(payload);
            if (prepare) await prepare(payload);
            return { proxyUrl: 'http://127.0.0.1:12345/proxy/ticket', proxySecret: 'fake-token' };
        } } });
    return { target, hook, context, sent, prepared };
}

test('chat prepare runs after a late secret override and keeps the event failure sink', async () => {
    const f = setup();
    const payload = data();
    f.hook(payload);
    assert.equal(f.prepared.length, 0);
    assert.match(payload.reverse_proxy, /^vertex-paygo-blocked:/);
    const finalBody = { ...structuredClone(payload), secret_id: 'chosen-key' };
    await f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(finalBody) });
    assert.equal(f.prepared.length, 1);
    assert.equal(f.prepared[0].secret_id, 'chosen-key');
    assert.equal(f.sent[0].data.proxy_password, 'fake-token');
    assert.equal(Object.keys(f.sent[0].data).some(k => k.startsWith('__vertex')), false);
});

test('overlapping profiles use their own state and never the active UI tier', async () => {
    const f = setup({ profiles: {
        a: { mode: 'cc', api: 'makersuite', 'vertex-paygo': flex, 'secret-id': 'a-key' },
        b: { mode: 'cc', api: 'makersuite', 'vertex-paygo': standard, 'secret-id': 'b-key' },
    } });
    await Promise.all(['a', 'b'].map(id => f.context.ConnectionManagerRequestService.sendRequest(id, 'fixture', 10)));
    assert.equal(f.prepared.length, 2);
    assert.equal(f.prepared.find(x => x.secret_id === 'a-key').tier, 'flex');
    assert.equal(f.prepared.find(x => x.secret_id === 'b-key').tier, 'standard');
    assert.match(f.sent.find(x => x.data.secret_id === 'b-key').data.reverse_proxy, /127\.0\.0\.1/);
});

test('profile preference overrides preset; absent profile preference uses the requested preset', async () => {
    const f = setup({ state: standard, presets: { discounted: { extensions: { 'vertex-paygo': flex } } },
        profiles: { a: { mode: 'cc', api: 'makersuite', preset: 'discounted' },
            b: { mode: 'cc', api: 'makersuite', preset: 'discounted', 'vertex-paygo': standard } } });
    await f.context.ConnectionManagerRequestService.sendRequest('a', 'fixture', 10);
    await f.context.ConnectionManagerRequestService.sendRequest('b', 'fixture', 10);
    await f.context.ConnectionManagerRequestService.sendRequest('a', 'fixture', 10, { includePreset: false });
    assert.deepEqual(f.prepared.map(x => x.tier), ['flex', 'standard', 'standard']);
    assert.match(f.sent[1].data.reverse_proxy, /127\.0\.0\.1/);
    assert.match(f.sent[2].data.reverse_proxy, /127\.0\.0\.1/);
});

test('direct preset requests use that preset and direct payloads default to Standard', async () => {
    const f = setup({ presets: { discounted: { extensions: { 'vertex-paygo': flex } } } });
    await f.context.ChatCompletionService.processRequest(data(), { presetName: 'discounted' });
    await f.context.ChatCompletionService.sendRequest(data());
    assert.deepEqual(f.prepared.map(x => x.tier), ['flex', 'standard']);
    assert.match(f.sent[1].data.reverse_proxy, /127\.0\.0\.1/);
    await assert.rejects(f.context.ChatCompletionService.processRequest(data(), { presetName: 'missing' }), /Cannot resolve/);
});

test('preparation failure rejects before any generation request', async () => {
    const failure = Object.assign(new Error('Selected Google credential was not found.'), {
        code: 'HTTP_ERROR', serverCode: 'EXPLICIT_SECRET_NOT_FOUND', status: 400,
    });
    const f = setup({ prepare: () => { throw failure; } });
    const payload = data();
    f.hook(payload);
    await assert.rejects(f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(payload) }), error => error === failure);
    assert.equal(f.prepared.length, 1);
    assert.equal(f.sent.length, 0);
});

test('background service, preset and connection profile failures propagate without generating', async () => {
    const failure = Object.assign(new Error('The selected Google credential was not found.'), {
        code: 'HTTP_ERROR', serverCode: 'EXPLICIT_SECRET_NOT_FOUND', status: 400,
    });
    const f = setup({ prepare: () => { throw failure; },
        presets: { discounted: { extensions: { 'vertex-paygo': flex } } },
        profiles: { a: { mode: 'cc', api: 'makersuite', 'vertex-paygo': flex } },
    });
    for (const send of [
        () => f.context.ChatCompletionService.sendRequest(data()),
        () => f.context.ChatCompletionService.processRequest(data(), { presetName: 'discounted' }),
        () => f.context.ConnectionManagerRequestService.sendRequest('a', 'fixture', 10),
    ]) await assert.rejects(send(), error => error === failure);
    assert.equal(f.prepared.length, 3);
    assert.equal(f.sent.length, 0);
});

test('unmarked chat paths also prepare; unrelated fetches remain untouched', async () => {
    const f = setup();
    await f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(data()) });
    assert.equal(f.prepared.length, 1);
    const init = { method: 'POST', body: JSON.stringify({ chat_completion_source: 'custom' }) };
    await f.target.fetch(endpoint, init);
    assert.equal(f.sent[1].init, init);
    await f.target.fetch('/api/other');
    assert.equal(f.prepared.length, 1);
});

test('preset-inherited Studio proxies are prepared and non-Google preset fallbacks stay native', async () => {
    const f = setup({ presets: { proxy: { extensions: { 'vertex-paygo': flex },
        payload: { reverse_proxy: 'https://custom.example', proxy_password: 'custom' } } } });
    await f.context.ChatCompletionService.processRequest(data(), { presetName: 'proxy' });
    assert.equal(f.prepared[0].reverse_proxy, 'https://custom.example');
    assert.equal(f.prepared[0].proxy_password, 'custom');
    assert.equal(f.sent[0].data.proxy_password, 'fake-token');
    await f.context.ChatCompletionService.processRequest({ chat_completion_source: 'custom' }, { presetName: 'missing' });
    assert.equal(f.prepared.length, 1);
    assert.equal(f.sent[1].data.reverse_proxy, undefined);
});

test('Studio proxy credentials survive the chat failure sink and remain isolated across background requests', async () => {
    const f = setup({ presets: {
        first: { payload: { reverse_proxy: 'http://localhost:9000/gateway', proxy_password: 'first-password' } },
        second: { payload: { reverse_proxy: 'https://second.example', proxy_password: 'second-password' } },
    } });
    const request = { ...data(), reverse_proxy: 'https://chat.example/prefix/', proxy_password: 'chat-password' };
    f.hook(request);
    assert.notEqual(request.proxy_password, 'chat-password');
    await Promise.all([
        f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(request) }),
        ...['first', 'second'].map(presetName => f.context.ChatCompletionService.processRequest(data(), { presetName })),
        f.context.ChatCompletionService.sendRequest({ ...data(), reverse_proxy: 'https://direct.example' }),
    ]);
    assert.deepEqual(Object.fromEntries(f.prepared.map(p => [p.reverse_proxy, p.proxy_password])), {
        'https://chat.example/prefix/': 'chat-password',
        'http://localhost:9000/gateway': 'first-password',
        'https://second.example': 'second-password',
        'https://direct.example': '',
    });
    for (const sent of f.sent) {
        assert.match(sent.data.reverse_proxy, /^http:\/\/127\.0\.0\.1:/u);
        assert.equal(sent.data.proxy_password, 'fake-token');
        assert.equal(Object.keys(sent.data).some(k => k.startsWith('__vertex')), false);
    }
});

test('Vertex proxy credentials survive the chat failure sink and remain isolated across background requests', async () => {
    const vertex = () => ({ ...data(), chat_completion_source: 'vertexai', vertexai_auth_mode: 'full', vertexai_region: 'global' });
    const f = setup({ state: { tier: 'priority', paygoOnly: true }, presets: {
        preset: { payload: { reverse_proxy: 'https://preset.example/v1/', proxy_password: 'preset-password' } },
    } });
    const request = { ...vertex(), reverse_proxy: 'https://vertex.example/prefix/', proxy_password: 'chat-password' };
    f.hook(request);
    assert.notEqual(request.proxy_password, 'chat-password');
    await Promise.all([
        f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(request) }),
        f.context.ChatCompletionService.processRequest(vertex(), { presetName: 'preset' }),
    ]);
    assert.deepEqual(f.prepared.map(p => [p.chat_completion_source, p.reverse_proxy, p.proxy_password, p.tier, p.paygoOnly]), [
        ['vertexai', 'https://vertex.example/prefix/', 'chat-password', 'priority', true],
        // A preset without its own PayGo state defaults to Standard.
        ['vertexai', 'https://preset.example/v1/', 'preset-password', 'standard', false],
    ]);
    for (const sent of f.sent) {
        assert.match(sent.data.reverse_proxy, /^http:\/\/127\.0\.0\.1:/u);
        assert.equal(sent.data.proxy_password, 'fake-token');
    }
});

test('aborted requests never generate; Request objects preserve headers and abort signal', async () => {
    const controller = new AbortController();
    const f = setup({ prepare: () => controller.abort() });
    const input = new Request(`${origin}${endpoint}`, { method: 'POST', headers: { 'x-csrf-token': 'fixture' },
        signal: controller.signal, body: JSON.stringify(data()) });
    await assert.rejects(f.target.fetch(input), { name: 'AbortError' });
    assert.equal(f.sent.length, 0);
    await assert.rejects(f.target.fetch(input), { name: 'AbortError' });
    assert.equal(f.prepared.length, 1);
});

test('usage attribution is fixed at generation start even if the active conversation changes', async () => {
    let chatId = 'chat-first';
    const rate = { input: 2, cachedInput: 0.2, output: 12 };
    const f = setup({ state: standard, captureUsageContext: () => chatId, getUsagePrice: () => ({ ...rate }) });
    const request = data();
    f.hook(request);
    chatId = 'chat-second';
    await f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(request) });
    assert.equal(f.prepared[0].usageChatId, 'chat-first');
    assert.deepEqual(f.prepared[0].usagePrice, rate);
    assert.equal(f.sent[0].data.usageChatId, undefined);
    assert.equal(f.sent[0].data.usagePrice, undefined);
    assert.equal(Object.keys(f.sent[0].data).some(key => key.startsWith('__vertex')), false);
});

test('background preset work keeps its conversation and missing conversation does not fall into a later chat', async () => {
    let chatId = 'chat-first';
    const f = setup({ state: standard, captureUsageContext: () => chatId });
    const pending = f.context.ChatCompletionService.processRequest(data(), {});
    chatId = 'chat-second';
    await pending;
    assert.equal(f.prepared[0].usageChatId, 'chat-first');
    chatId = null;
    const request = data();
    f.hook(request);
    chatId = 'chat-third';
    await f.target.fetch(endpoint, { method: 'POST', body: JSON.stringify(request) });
    assert.equal(f.prepared[1].usageChatId, undefined);
});

test('background Vertex requests inherit saved chatCompletionSettings and suppress global error toasts while foreground chat still toasts', async () => {
    const errors = [];
    const prepared = [];
    let failNext = false;
    const target = {
        location: { origin },
        fetch: async (_input, init) => ({ ok: true, body: init?.body }),
    };
    class ChatCompletionService {
        static async processRequest(payload) {
            return this.sendRequest(structuredClone(payload));
        }
        static sendRequest(payload) {
            return target.fetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
        }
    }
    class ConnectionManagerRequestService {
        static getProfile(id) {
            return id === 'vertex-profile'
                ? { mode: 'cc', api: 'vertexai', 'vertex-paygo': flex, 'secret-id': 'sa-secret-id' }
                : undefined;
        }
        static sendRequest(id, _prompt, _max, _custom, overrides) {
            const profile = this.getProfile(id);
            return ChatCompletionService.processRequest({
                chat_completion_source: 'vertexai',
                model: 'gemini-3.1-pro-preview',
                stream: false,
                secret_id: profile['secret-id'],
                ...overrides,
            });
        }
    }
    const context = {
        chatCompletionSettings: {
            vertexai_auth_mode: 'full',
            vertexai_region: 'global',
            vertexai_express_project_id: '',
        },
        ChatCompletionService,
        ConnectionManagerRequestService,
        getPresetManager: () => ({ getCompletionPresetByName: () => undefined }),
    };
    const hook = installRequestTransport({
        context,
        target,
        stateProvider: () => flex,
        notifyError: message => errors.push(message),
        logger: { error() {} },
        serverClient: {
            prepare: async payload => {
                prepared.push(payload);
                if (failNext) {
                    throw Object.assign(new Error('Google OAuth returned HTTP 500.'), {
                        code: 'HTTP_ERROR',
                        status: 500,
                        serverCode: 'VERTEX_OAUTH_UPSTREAM_ERROR',
                    });
                }
                return { proxyUrl: 'http://127.0.0.1:12345/proxy/ticket', proxySecret: 'fake-token' };
            },
        },
    });

    await context.ConnectionManagerRequestService.sendRequest('vertex-profile', 'probe', 16);
    assert.equal(prepared[0].vertexai_auth_mode, 'full');
    assert.equal(prepared[0].vertexai_region, 'global');
    assert.equal(prepared[0].secret_id, 'sa-secret-id');

    failNext = true;
    await assert.rejects(
        context.ConnectionManagerRequestService.sendRequest('vertex-profile', 'probe', 16),
        { status: 500, serverCode: 'VERTEX_OAUTH_UPSTREAM_ERROR' },
    );
    assert.deepEqual(errors, []);

    const foreground = { chat_completion_source: 'vertexai', model: 'gemini-3.1-pro-preview', stream: true };
    hook(foreground);
    await assert.rejects(
        target.fetch(endpoint, { method: 'POST', body: JSON.stringify(foreground) }),
        { status: 500, serverCode: 'VERTEX_OAUTH_UPSTREAM_ERROR' },
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /HTTP 500 \/ VERTEX_OAUTH_UPSTREAM_ERROR/u);
});

test('transport preserves originalBaseUrl, propagates abort signal during prepare without toast, isolates extension_internal, and notifies onPrepared safely', async () => {
    assert.equal(REQUEST_STATE_KEY, '__vertexPayGoRequestState');
    const errors = [];
    const preparedCalls = [];
    const observedPrepared = [];
    const sent = [];
    const target = {
        location: { origin },
        fetch: async (input, init) => {
            sent.push({ input, body: init?.body ? JSON.parse(init.body) : undefined });
            return { ok: true };
        },
    };
    const context = {
        chatCompletionSettings: { vertexai_auth_mode: 'full', vertexai_region: 'global', vertexai_express_project_id: '' },
    };

    let prepareImpl = async (payload, options) => {
        preparedCalls.push({ payload, options });
        return {
            usageId: `usage-${preparedCalls.length}`,
            proxyUrl: 'http://127.0.0.1:12345/proxy/ticket-1234567890',
            proxySecret: 'super-secret-proxy-token',
        };
    };

    let throwInObserver = false;
    const hook = installRequestTransport({
        context,
        target,
        stateProvider: () => flex,
        captureUsageContext: () => 'chat-transport',
        notifyError: message => errors.push(message),
        logger: { error() {} },
        onPrepared: summary => {
            observedPrepared.push(summary);
            if (throwInObserver) throw new Error('observer boom');
        },
        serverClient: {
            prepare: (payload, options) => prepareImpl(payload, options),
        },
    });

    // 1. markRequest preserves originalBaseUrl while scrubbing base_url on sink, restores it for prepare,
    // and strips base_url once loopback reverse_proxy is applied.
    const studioReq = {
        chat_completion_source: 'makersuite',
        model: 'gemini-2.5-pro',
        stream: true,
        base_url: 'https://studio-custom.example/v1',
    };
    hook(studioReq);
    assert.equal(studioReq[REQUEST_STATE_KEY].originalBaseUrl, 'https://studio-custom.example/v1');
    assert.equal('base_url' in studioReq, false);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(studioReq) });
    assert.equal(preparedCalls[0].payload.base_url, 'https://studio-custom.example/v1');
    assert.equal(sent.length, 1);
    assert.equal('base_url' in sent[0].body, false);

    // onPrepared receives frozen sanitized summary without proxySecret or proxyUrl.
    assert.equal(observedPrepared.length, 1);
    assert.equal(Object.isFrozen(observedPrepared[0]), true);
    assert.deepEqual(observedPrepared[0], {
        usageId: 'usage-1',
        usageChatId: 'chat-transport',
        source: 'makersuite',
        model: 'gemini-2.5-pro',
        tier: 'flex',
        paygoOnly: false,
        cacheControl: 'default',
        stream: true,
        nativeGemini4: false,
        nativeGeminiApiVersion: null,
        background: false,
    });
    assert.equal('proxySecret' in observedPrepared[0], false);
    assert.equal('proxyUrl' in observedPrepared[0], false);

    // 2. Unmarked extension_internal request isolates to DEFAULT_STATE (Standard) + background: true instead of UI Flex.
    throwInObserver = true; // Also confirm observer exception never breaks generation.
    const internalPayload = {
        chat_completion_source: 'vertexai',
        model: 'gemini-3.1-pro-preview',
        stream: false,
        type: 'extension_internal',
    };
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(internalPayload) });
    assert.equal(preparedCalls[1].payload.tier, 'standard');
    assert.equal(preparedCalls[1].payload.paygoOnly, false);
    assert.equal(observedPrepared[1].tier, 'standard');
    assert.equal(observedPrepared[1].background, true);
    assert.equal(sent.length, 2);

    // Explicit extension override on unmarked extension_internal request is honored while staying background.
    throwInObserver = false;
    const explicitInternal = {
        chat_completion_source: 'vertexai',
        model: 'gemini-3.1-pro-preview',
        stream: false,
        type: 'extension_internal',
        extensions: { 'vertex-paygo': { tier: 'priority', paygoOnly: true } },
    };
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(explicitInternal) });
    assert.equal(preparedCalls[2].payload.tier, 'priority');
    assert.equal(preparedCalls[2].payload.paygoOnly, true);
    assert.equal(observedPrepared[2].background, true);

    // 3. Aborting host signal while waiting on /prepare aborts immediately without toast or generation fetch.
    const controller = new AbortController();
    let seenSignal;
    prepareImpl = async (_payload, options) => {
        seenSignal = options?.signal;
        return await new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'));
            }, { once: true });
        });
    };
    const abortReq = { chat_completion_source: 'vertexai', model: 'gemini-3.1-pro-preview', stream: true };
    hook(abortReq);
    const pendingFetch = target.fetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(abortReq),
        signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();
    await assert.rejects(pendingFetch, error => error?.name === 'AbortError');
    assert.equal(seenSignal, controller.signal);
    assert.equal(sent.length, 3);
    assert.deepEqual(errors, []);
});

function createTransportEventSource() {
    const events = new Map();
    const listFor = name => {
        if (!events.has(name)) events.set(name, []);
        return events.get(name);
    };
    return {
        on(name, listener) { listFor(name).push(listener); },
        makeFirst(name, listener) {
            const list = listFor(name);
            const idx = list.indexOf(listener);
            if (idx > -1) list.splice(idx, 1);
            list.unshift(listener);
        },
        makeLast(name, listener) {
            const list = listFor(name);
            const idx = list.indexOf(listener);
            if (idx > -1) list.splice(idx, 1);
            list.push(listener);
        },
        removeListener(name, listener) {
            const list = events.get(name);
            if (!list) return;
            const idx = list.indexOf(listener);
            if (idx > -1) list.splice(idx, 1);
        },
        emit(name, ...args) {
            for (const listener of [...(events.get(name) ?? [])]) listener(...args);
        },
    };
}

test('native Gemini 4 transport coordinates signature preservation with streaming and non-streaming reasoning compatibility', async () => {
    const sent = [];
    const uiResets = [];
    let saveCalls = 0;
    const eventTypes = {
        GENERATION_STARTED: 'generation_started',
        CHAT_CHANGED: 'chat_id_changed',
        MESSAGE_RECEIVED: 'message_received',
    };
    const eventSource = createTransportEventSource();
    const context = {
        chat: [],
        getCurrentChatId: () => 'chat-g4',
        eventTypes,
        eventSource,
        powerUserSettings: { reasoning: { auto_parse: false, prefix: '<thinking>', suffix: '</thinking>' } },
        chatCompletionSettings: { vertexai_auth_mode: 'full', vertexai_region: 'global', extensions: {} },
        extensionSettings: {},
        substituteParams: value => value,
        updateMessageBlock: () => {},
        updateReasoningUI: (id, opts) => uiResets.push({ id, opts }),
        saveChat: () => { saveCalls += 1; },
    };

    // Simulate host registerReasoningAppEvents listener (runs after makeFirst).
    eventSource.on(eventTypes.MESSAGE_RECEIVED, idx => {
        if (!context.powerUserSettings.reasoning.auto_parse) return;
        const msg = context.chat[idx];
        if (!msg || msg.extra?.reasoning) return;
        const match = /^\s*<thinking>([\s\S]*?)<\/thinking>/u.exec(msg.mes);
        if (!match) return;
        msg.extra.reasoning = match[1].trim();
        msg.extra.reasoning_type = 'parsed';
        msg.mes = msg.mes.slice(match[0].length).trim();
    });

    const target = {
        location: { origin },
        fetch: async (input, init) => {
            const body = JSON.parse(init.body);
            sent.push({ url: String(input), body });
            if (body.stream) {
                return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', {
                    status: 200,
                    headers: { 'content-type': 'text/event-stream' },
                });
            }
            return Response.json({
                choices: [{ message: { content: 'ok' } }],
                nativeGeminiSignature: 'st-vertex-paygo-text:v1:transport-sig',
            });
        },
    };

    const hook = installRequestTransport({
        context,
        target,
        stateProvider: () => standard,
        logger: { error() {} },
        serverClient: {
            prepare: async () => ({
                proxyUrl: 'http://127.0.0.1:12345/proxy/ticket',
                proxySecret: 'fake-token',
                nativeGemini4: true,
                nativeGeminiApiVersion: 2,
                nativeGemini4Models: ['gemini-4-argon'],
            }),
        },
    });

    // 1. Non-streaming Mode 2: clears redundant native reasoning summary while keeping message.mes AND nativeGeminiSignature.
    const nonStreamReq = { chat_completion_source: 'vertexai', model: 'gemini-4-argon', stream: false };
    hook(nonStreamReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(nonStreamReq) });
    assert.match(sent[0].url, /\/api\/plugins\/vertex-paygo\/native-gemini\/generate$/u);
    const mode2Mes = '<custom_thinking>\n自定义思考过程\n</custom_thinking>\n正文输出';
    context.chat.push({
        is_user: false,
        mes: mode2Mes,
        extra: { api: 'vertexai', model: 'gemini-4-argon', reasoning: 'Native model summary.', reasoning_type: 'model', reasoning_duration: 900, reasoning_signature: null },
        swipe_id: 0,
        swipe_info: [{ extra: { reasoning: 'Native model summary.', reasoning_type: 'model', reasoning_duration: 900, reasoning_signature: null } }],
    });
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    assert.equal(context.chat[0].mes, mode2Mes);
    assert.equal(context.chat[0].extra.reasoning, '');
    assert.equal(context.chat[0].extra.reasoning_signature, 'st-vertex-paygo-text:v1:transport-sig');
    assert.equal(context.chat[0].swipe_info[0].extra.reasoning, '');
    assert.equal(context.chat[0].swipe_info[0].extra.reasoning_signature, 'st-vertex-paygo-text:v1:transport-sig');
    assert.deepEqual(uiResets, [{ id: 0, opts: { reset: true } }]);
    assert.equal(saveCalls, 1);

    // 2. Streaming Mode 1: auto_parse overrides native part.thought via makeFirst + host listener.
    context.powerUserSettings.reasoning.auto_parse = true;
    const streamReq = { chat_completion_source: 'vertexai', model: 'gemini-4-argon', stream: true };
    hook(streamReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(streamReq) });
    context.chat.push({
        is_user: false,
        mes: '<thinking>自定义流式思考</thinking>\n流式正文',
        extra: { api: 'vertexai', model: 'gemini-4-argon', reasoning: 'Native model summary.', reasoning_type: 'model', reasoning_signature: 'stream-sig' },
        swipe_id: 0,
        swipe_info: [{ extra: { reasoning: 'Native model summary.', reasoning_signature: 'stream-sig' } }],
    });
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 1);
    assert.equal(context.chat[1].mes, '流式正文');
    assert.equal(context.chat[1].extra.reasoning, '自定义流式思考');
    assert.equal(context.chat[1].extra.reasoning_type, 'parsed');
    assert.equal(context.chat[1].extra.reasoning_signature, 'stream-sig');

    // 3. Plain chat / native reasoning only: no custom CoT tags -> preserves native extra.reasoning and signature.
    context.powerUserSettings.reasoning.auto_parse = false;
    const nativeOnlyReq = { chat_completion_source: 'vertexai', model: 'gemini-4-argon', stream: false };
    hook(nativeOnlyReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(nativeOnlyReq) });
    context.chat.push({
        is_user: false,
        mes: '普通剧情正文，无自定义思维链标签。',
        extra: { api: 'vertexai', model: 'gemini-4-argon', reasoning: '原生模型思考摘要内容', reasoning_type: 'model', reasoning_duration: 1500, reasoning_signature: null },
        swipe_id: 0,
        swipe_info: [{ extra: { reasoning: '原生模型思考摘要内容', reasoning_signature: null } }],
    });
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 2);
    assert.equal(context.chat[2].extra.reasoning, '原生模型思考摘要内容');
    assert.equal(context.chat[2].extra.reasoning_signature, 'st-vertex-paygo-text:v1:transport-sig');
});

test('outer fetch wrapper matching /api/backends/chat-completions/generate works on top of installRequestTransport with 400 retry', async () => {
    const backendCalls = [];
    const wrapperSeenUrls = [];
    const eventTypes = {
        GENERATION_STARTED: 'generation_started',
        CHAT_CHANGED: 'chat_id_changed',
        MESSAGE_RECEIVED: 'message_received',
    };
    const eventSource = createTransportEventSource();
    const context = {
        chat: [],
        getCurrentChatId: () => 'chat-outer-wrapper',
        eventTypes,
        eventSource,
        powerUserSettings: { reasoning: { auto_parse: false } },
        chatCompletionSettings: { extensions: {} },
        extensionSettings: {},
        updateReasoningUI: () => {},
        saveChat: () => {},
    };

    const target = {
        location: { origin },
        fetch: async (input, init) => {
            const payload = JSON.parse(init.body);
            backendCalls.push({ url: String(input), payload });
            if (backendCalls.length === 1) {
                return Response.json({ error: { message: 'Custom payload format rejected' } }, { status: 400 });
            }
            return Response.json({
                choices: [{ message: { content: '<custom_planning>retried</custom_planning>Hello' } }],
                nativeGeminiSignature: 'st-vertex-paygo-text:v1:retry-sig',
            });
        },
    };

    // Inner layer: PayGo transport installed first (loading_order: 0).
    const hook = installRequestTransport({
        context,
        target,
        stateProvider: () => standard,
        logger: { error() {} },
        serverClient: {
            prepare: async () => ({
                proxyUrl: 'http://127.0.0.1:12345/proxy/ticket',
                proxySecret: 'fake-token',
                nativeGemini4: true,
                nativeGeminiApiVersion: 2,
                nativeGemini4Models: ['gemini-4-argon'],
            }),
        },
    });

    // Outer layer: third-party extension fetch wrapper installed on top of payGoFetch.
    const innerFetch = target.fetch;
    target.fetch = async function outerFetchWrapper(input, init) {
        const url = typeof input === 'string' ? input : input.url;
        wrapperSeenUrls.push(url);
        if (!url.includes('/api/backends/chat-completions/generate')) {
            return innerFetch.call(this, input, init);
        }
        const parsed = JSON.parse(init.body);
        const injected = {
            ...parsed,
            messages: [...(parsed.messages ?? []), { role: 'user', content: '<custom_rule>extra prompt note</custom_rule>' }],
        };
        const firstRes = await innerFetch.call(this, input, { ...init, body: JSON.stringify(injected) });
        if (firstRes.status === 400) {
            const fallbackPayload = {
                ...parsed,
                messages: [{ role: 'user', content: 'single-turn fallback with <custom_rule>' }],
            };
            return innerFetch.call(this, input, { ...init, body: JSON.stringify(fallbackPayload) });
        }
        return firstRes;
    };

    const req = {
        chat_completion_source: 'makersuite',
        model: 'gemini-4-argon',
        stream: false,
        messages: [{ role: 'user', content: 'hi' }],
    };
    hook(req);
    const finalRes = await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(req) });
    assert.equal(finalRes.ok, true);
    assert.deepEqual(wrapperSeenUrls, [endpoint]);
    assert.equal(backendCalls.length, 2);
    assert.match(backendCalls[0].url, /\/api\/plugins\/vertex-paygo\/native-gemini\/generate$/u);
    assert.match(backendCalls[1].url, /\/api\/plugins\/vertex-paygo\/native-gemini\/generate$/u);
    assert.equal(backendCalls[0].payload.messages.at(-1).content, '<custom_rule>extra prompt note</custom_rule>');
    assert.equal(backendCalls[1].payload.messages[0].content, 'single-turn fallback with <custom_rule>');

    // Verify retry's 200 response properly armed both reasoning tracker and signature tracker.
    const mes = '<custom_planning>retried</custom_planning>Hello';
    context.chat.push({
        is_user: false,
        mes,
        extra: { api: 'makersuite', model: 'gemini-4-argon', reasoning: 'Native model summary.', reasoning_type: 'model', reasoning_duration: 500, reasoning_signature: null },
        swipe_id: 0,
        swipe_info: [{ extra: { reasoning: 'Native model summary.', reasoning_signature: null } }],
    });
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    assert.equal(context.chat[0].mes, mes);
    assert.equal(context.chat[0].extra.reasoning, '');
    assert.equal(context.chat[0].extra.reasoning_signature, 'st-vertex-paygo-text:v1:retry-sig');
});

test('prepare payloads include accurate usageOrigin for chat, chat-background, and background requests', async () => {
    let activeChat = 'chat-origin-1';
    const { target, hook, context, prepared } = setup({
        captureUsageContext: () => activeChat,
    });

    // 1. Foreground chat with active chat -> 'chat'
    const chatReq = data();
    hook(chatReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(chatReq) });
    assert.equal(prepared[0].usageChatId, 'chat-origin-1');
    assert.equal(prepared[0].usageOrigin, 'chat');

    // 2. Background service request inside active chat -> 'chat-background'
    await context.ChatCompletionService.sendRequest(data());
    assert.equal(prepared[1].usageChatId, 'chat-origin-1');
    assert.equal(prepared[1].usageOrigin, 'chat-background');

    // 3. Background request with no active chat -> 'background'
    activeChat = null;
    await context.ChatCompletionService.sendRequest(data());
    assert.equal(prepared[2].usageChatId, undefined);
    assert.equal(prepared[2].usageOrigin, 'background');

    // 4. Foreground request when no active chat exists -> 'background'
    const unscopedReq = data();
    hook(unscopedReq);
    await target.fetch(endpoint, { method: 'POST', body: JSON.stringify(unscopedReq) });
    assert.equal(prepared[3].usageChatId, undefined);
    assert.equal(prepared[3].usageOrigin, 'background');
});
