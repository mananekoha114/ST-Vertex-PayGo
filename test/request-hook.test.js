/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { TIER } from '../src/constants.js';
import { hasUnsupportedGemini4Prefill, localizeGemini4Response } from '../src/gemini4-request.js';
import { createLocalizer } from '../src/i18n.js';
import { createPublicApi } from '../src/public-api.js';
import {
    buildPreparePayload,
    createRequestHook,
    installFailureSink,
} from '../src/request-hook.js';

const ORIGIN = 'http://st.local:8000';

function vertexData(overrides = {}) {
    return {
        chat_completion_source: 'vertexai',
        model: 'gemini-3.1-pro-preview',
        stream: true,
        vertexai_auth_mode: 'full',
        vertexai_region: 'global',
        vertexai_express_project_id: '',
        ...overrides,
    };
}

test('Standard collects usage through a custom Vertex reverse proxy', async () => {
    const data = vertexData({ vertexai_region: 'europe-west4', reverse_proxy: ' https://user-proxy.example/prefix/ ' });
    let payload;
    await createRequestHook({
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        serverClient: { prepare: async value => {
            payload = value;
            return { proxyUrl: 'http://127.0.0.1:1234/proxy/fixture', proxySecret: 'fixture-secret' };
        } },
        origin: ORIGIN,
    })(data);
    assert.equal(payload.reverse_proxy, 'https://user-proxy.example/prefix/');
    assert.equal(payload.proxy_password, '');
    assert.equal(payload.vertexai_region, 'europe-west4');
    assert.equal(data.reverse_proxy, 'http://127.0.0.1:1234/proxy/fixture');
    assert.equal(data.proxy_password, 'fixture-secret');
});

test('Standard collects usage without changing region or enabling PayGo-only', async () => {
    const data = vertexData({ vertexai_region: 'europe-west4' });
    let payload;
    await createRequestHook({
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        origin: ORIGIN,
        serverClient: { prepare: async value => {
            payload = value;
            return { proxyUrl: 'http://127.0.0.1:1234/proxy/fixture', proxySecret: 'fixture' };
        } },
    })(data);
    assert.equal(payload.tier, 'standard');
    assert.equal(payload.paygoOnly, false);
    assert.equal(payload.vertexai_region, 'europe-west4');
    assert.equal(data.vertexai_region, 'europe-west4');
    assert.match(data.reverse_proxy, /127\.0\.0\.1/);
});

test('a ledger failure warns about incomplete costs without redirecting the prepared generation', async () => {
    const data = vertexData();
    const warnings = [];
    await createRequestHook({ stateProvider: () => ({ tier: TIER.STANDARD }), origin: ORIGIN,
        usageProvider: () => ({ usageChatId: 'chat-1', usagePrice: null }),
        notifyWarning: message => warnings.push(message),
        serverClient: { prepare: async () => ({ usageId: null, proxyUrl: 'http://127.0.0.1:1234/proxy/fixture', proxySecret: 'fixture' }) },
    })(data);
    assert.match(data.reverse_proxy, /127\.0\.0\.1/);
    assert.match(warnings[0], /costs will be incomplete/);
});

test('non-Vertex sources are untouched even when a PayGo state is selected', async () => {
    const data = { chat_completion_source: 'custom', model: 'gemini-3.1-pro-preview' };
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: false }),
        serverClient: { prepare: async () => assert.fail('prepare should not run') },
        origin: ORIGIN,
    });
    await hook(data);
    assert.equal(Object.hasOwn(data, 'reverse_proxy'), false);
});

test('installs the failure sink before awaiting prepare and replaces it only after success', async () => {
    let resolvePrepare;
    let payload;
    const preparePromise = new Promise(resolve => { resolvePrepare = resolve; });
    const data = vertexData();
    const hook = createRequestHook({
        stateProvider: () => ({ version: 1, tier: TIER.FLEX, paygoOnly: true }),
        serverClient: { prepare: value => { payload = value; return preparePromise; } },
        origin: ORIGIN,
        secretFactory: () => 'temporary-block-secret',
    });

    const pending = hook(data);
    assert.equal(data.reverse_proxy, 'vertex-paygo-blocked://request');
    assert.equal(data.proxy_password, 'temporary-block-secret');

    resolvePrepare({ proxyUrl: `http://127.0.0.1:32145/proxy/${'a'.repeat(32)}`, proxySecret: 'proxy-secret-value' });
    await pending;
    assert.equal(data.reverse_proxy, `http://127.0.0.1:32145/proxy/${'a'.repeat(32)}`);
    assert.equal(data.proxy_password, 'proxy-secret-value');
    assert.deepEqual(payload, {
        protocolVersion: 3,
        chat_completion_source: 'vertexai',
        model: 'gemini-3.1-pro-preview',
        stream: true,
        vertexai_auth_mode: 'full',
        vertexai_region: 'global',
        vertexai_express_project_id: '',
        tier: TIER.FLEX,
        paygoOnly: true,
    });
});

test('prepare failure retains the failure sink and reports a visible error', async () => {
    const errors = [];
    const data = vertexData();
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.PRIORITY, paygoOnly: false }),
        serverClient: { prepare: async () => { throw new Error('Plugin unavailable'); } },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        logger: { error() {} },
        secretFactory: () => 'blocked',
    });
    await assert.rejects(hook(data), /Plugin unavailable/);
    assert.match(data.reverse_proxy, /^vertex-paygo-blocked:/);
    assert.equal(data.proxy_password, 'blocked');
    assert.match(errors[0], /not sent to Google/);
});

test('invalid tier/region state is blocked before prepare', async () => {
    const errors = [];
    let prepares = 0;
    const data = vertexData({ vertexai_region: 'us-central1' });
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: false }),
        serverClient: { prepare: async () => prepares++ },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        localize: (key, parameters = {}) => key === 'vertex_paygo.validation.global_required'
            ? `${parameters.tier} 必须使用 global`
            : key === 'vertex_paygo.tier.flex' ? 'Flex（灵活）' : key,
        logger: { error() {} },
    });
    await assert.rejects(hook(data), { code: 'TIER_REQUIRES_GLOBAL', message: 'Flex（灵活） 必须使用 global' });
    assert.equal(prepares, 0);
    assert.match(data.reverse_proxy, /^vertex-paygo-blocked:/);
    assert.equal(errors[0], 'Flex（灵活） 必须使用 global');
});

test('unverified model warning is shown only once per model in a page session', async () => {
    const warnings = [];
    let prepares = 0;
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: false }),
        serverClient: {
            prepare: async () => {
                prepares += 1;
                return { proxyUrl: 'http://127.0.0.1:32145/proxy/ticket', proxySecret: 'secret' };
            },
        },
        origin: ORIGIN,
        notifyWarning: message => warnings.push(message),
    });

    await hook(vertexData({ model: 'gemini-9.0-future' }));
    await hook(vertexData({ model: 'gemini-9.0-future' }));
    await hook(vertexData({ model: 'gemini-9.1-future' }));

    assert.equal(prepares, 3);
    assert.equal(warnings.length, 2);
    assert.equal(warnings[0], warnings[1]);
});

test('a pre-existing custom Vertex reverse proxy reaches prepare and never the generation request', async () => {
    const errors = [];
    const payloads = [];
    const data = vertexData({ reverse_proxy: 'https://user-proxy.example', proxy_password: 'user-secret' });
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.PRIORITY, paygoOnly: true }),
        serverClient: { prepare: async value => {
            payloads.push(value);
            return { proxyUrl: 'http://127.0.0.1:1234/proxy/fixture', proxySecret: 'fixture-secret' };
        } },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        logger: { error() {} },
    });
    await hook(data);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].reverse_proxy, 'https://user-proxy.example');
    assert.equal(payloads[0].proxy_password, 'user-secret');
    assert.equal(payloads[0].tier, TIER.PRIORITY);
    assert.equal(payloads[0].paygoOnly, true);
    assert.equal(data.reverse_proxy, 'http://127.0.0.1:1234/proxy/fixture');
    assert.equal(data.proxy_password, 'fixture-secret');
    assert.deepEqual(errors, []);
});

test('payload builder supplies safe defaults for optional Vertex fields', () => {
    assert.deepEqual(buildPreparePayload(vertexData({
        stream: 0,
        vertexai_auth_mode: ' FULL ',
        vertexai_region: ' GLOBAL ',
        vertexai_express_project_id: ' project-id ',
    }), { tier: TIER.STANDARD, paygoOnly: true }), {
        protocolVersion: 3,
        chat_completion_source: 'vertexai',
        model: 'gemini-3.1-pro-preview',
        stream: false,
        vertexai_auth_mode: 'full',
        vertexai_region: 'global',
        vertexai_express_project_id: 'project-id',
        tier: TIER.STANDARD,
        paygoOnly: true,
    });
});

test('failure sink always installs a non-empty secret', () => {
    const data = {};
    installFailureSink(data, ORIGIN, () => '');
    assert.equal(data.proxy_password, 'blocked');
});

test('failure sink itself cannot throw and retains a non-network URL', () => {
    const data = {};
    assert.doesNotThrow(() => installFailureSink(data, 'not a URL', () => { throw new Error('rng failed'); }));
    assert.equal(data.reverse_proxy, 'vertex-paygo-blocked://request');
    assert.equal(data.proxy_password, 'blocked');
});

test('failure sink never calls the ST HTTP server even with a valid origin', async () => {
    const data = {};
    installFailureSink(data, ORIGIN);
    assert.equal(new URL(data.reverse_proxy).protocol, 'vertex-paygo-blocked:');
    // Model the host appending its Google path before the server-side fetch.
    await assert.rejects(fetch(`${data.reverse_proxy}/v1/publishers/google/models/gemini-2.5-pro:generateContent`, {
        method: 'POST', body: '{}',
    }), error => error.cause?.message === 'unknown scheme');
});

test('notification and logging failures cannot replace the preparation error', async () => {
    const failure = Object.assign(new Error('The requested Google credential was not found.'), { code: 'EXPLICIT_SECRET_NOT_FOUND' });
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.STANDARD }),
        serverClient: { prepare: async () => { throw failure; } },
        origin: ORIGIN,
        notifyError: () => { throw new Error('notification failed'); },
        logger: { error() { throw new Error('logging failed'); }, event() { throw new Error('event failed'); } },
    });
    await assert.rejects(hook(vertexData()), error => error === failure);
});

test('failure sink does not propagate hostile property setters', () => {
    const data = new Proxy({}, { set() { throw new Error('setter failed'); } });
    assert.doesNotThrow(() => installFailureSink(data, ORIGIN, () => 'secret'));
});

test('structured request events cover preparation without exposing proxy credentials', async () => {
    const events = [];
    const logger = {
        createRequestId: () => 'request-1',
        event: (level, event, context) => events.push({ level, event, context }),
        error() {},
    };
    const data = vertexData();
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: true }),
        serverClient: {
            prepare: async () => ({
                proxyUrl: `http://127.0.0.1:32145/proxy/${'a'.repeat(32)}`,
                proxySecret: 'proxy-secret-value',
                ticket: 'a'.repeat(32),
            }),
        },
        origin: ORIGIN,
        logger,
    });

    await hook(data);
    assert.deepEqual(events.map(entry => entry.event), [
        'request.prepare_started',
        'request.prepare_succeeded',
    ]);
    assert.equal(events[0].context.requestId, 'request-1');
    assert.equal(events[0].context.model, 'gemini-3.1-pro-preview');
    assert.equal(events[1].context.phase, 'succeeded');
    const serialized = JSON.stringify(events);
    assert.doesNotMatch(serialized, /proxy-secret-value/u);
    assert.doesNotMatch(serialized, new RegExp('a{32}', 'u'));
    assert.doesNotMatch(serialized, /proxyUrl|proxySecret|proxy_password|ticket/u);
});

test('blocked and failed preparations emit stable error metadata only', async () => {
    const blockedEvents = [];
    const blockedHook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: false }),
        serverClient: { prepare: async () => assert.fail('prepare should not run') },
        origin: ORIGIN,
        logger: {
            createRequestId: () => 'request-blocked',
            event: (level, event, context) => blockedEvents.push({ level, event, context }),
            error() {},
        },
    });
    await assert.rejects(blockedHook(vertexData({ model: 'claude-3-7-sonnet' })), { code: 'PAYGO_REQUIRES_GEMINI' });
    assert.equal(blockedEvents[1].event, 'request.blocked');
    assert.equal(blockedEvents[1].context.model, 'claude-3-7-sonnet');
    assert.equal(blockedEvents[1].context.errorCode, 'PAYGO_REQUIRES_GEMINI');

    const failedEvents = [];
    const failedHook = createRequestHook({
        stateProvider: () => ({ tier: TIER.PRIORITY, paygoOnly: false }),
        serverClient: {
            prepare: async () => {
                const error = new Error('secret-bearing detail');
                error.code = 'UNAVAILABLE';
                error.status = 503;
                throw error;
            },
        },
        origin: ORIGIN,
        logger: {
            createRequestId: () => 'request-failed',
            event: (level, event, context) => failedEvents.push({ level, event, context }),
            error() {},
        },
    });
    await assert.rejects(failedHook(vertexData()), { code: 'UNAVAILABLE', status: 503 });
    const failure = failedEvents.at(-1);
    assert.equal(failure.event, 'request.prepare_failed');
    assert.equal(failure.context.errorCode, 'UNAVAILABLE');
    assert.equal(failure.context.statusCode, 503);
    assert.doesNotMatch(JSON.stringify(failure), /secret-bearing detail/u);
});

test('missing Vertex auth mode and region inherit from vertexDefaultsProvider and background failures stay toast-silent', async () => {
    const errors = [];
    const warnings = [];
    const events = [];
    let background = true;
    let shouldFail = false;
    const payloads = [];

    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: true }),
        vertexDefaultsProvider: () => ({
            vertexai_auth_mode: 'full',
            vertexai_region: 'global',
            vertexai_express_project_id: 'saved-express-project',
        }),
        requestOptionsProvider: () => ({ background }),
        usageProvider: () => ({ usageChatId: 'chat-1', usagePrice: null }),
        serverClient: {
            prepare: async value => {
                payloads.push(value);
                if (shouldFail) {
                    const err = new Error('OAuth upstream HTTP 500');
                    err.code = 'HTTP_ERROR';
                    err.status = 500;
                    err.serverCode = 'VERTEX_OAUTH_UPSTREAM_ERROR';
                    throw err;
                }
                return { usageId: null, proxyUrl: 'http://127.0.0.1:32145/proxy/ticket', proxySecret: 'secret' };
            },
        },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        notifyWarning: message => warnings.push(message),
        logger: {
            createRequestId: () => 'req-bg',
            event: (level, event, context) => events.push({ level, event, context }),
            error() {},
        },
    });

    // Background request omits vertexai_auth_mode and vertexai_region; inherits 'full' and 'global', suppresses warnings.
    await hook({ chat_completion_source: 'vertexai', model: 'gemini-9.9-future', stream: false });
    assert.equal(payloads[0].vertexai_auth_mode, 'full');
    assert.equal(payloads[0].vertexai_region, 'global');
    assert.equal(payloads[0].vertexai_express_project_id, 'saved-express-project');
    assert.deepEqual(warnings, []);
    assert.equal(events[0].context.region, 'global');

    // Background failure still rejects and logs, without popping a foreground toast.
    shouldFail = true;
    const failedBg = { chat_completion_source: 'vertexai', model: 'gemini-9.9-future', stream: false };
    await assert.rejects(hook(failedBg), { serverCode: 'VERTEX_OAUTH_UPSTREAM_ERROR', status: 500 });
    assert.match(failedBg.reverse_proxy, /^vertex-paygo-blocked:/u);
    assert.deepEqual(errors, []);

    // Subsequent foreground request still displays both warnings and error toasts normally.
    background = false;
    await assert.rejects(hook({ chat_completion_source: 'vertexai', model: 'gemini-9.9-future', stream: false }), {
        serverCode: 'VERTEX_OAUTH_UPSTREAM_ERROR',
    });
    assert.equal(warnings.length, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /HTTP 500.*VERTEX_OAUTH_UPSTREAM_ERROR/u);
});

test('buildPreparePayload and request hook forward base_url for AI Studio and Vertex AI when reverse_proxy is absent', async () => {
    const studioBaseUrl = buildPreparePayload(
        { chat_completion_source: 'makersuite', model: 'gemini-2.5-pro', stream: false, base_url: ' https://studio-proxy.example/v1 ' },
        { tier: TIER.STANDARD, paygoOnly: false },
    );
    assert.equal(studioBaseUrl.base_url, 'https://studio-proxy.example/v1');
    assert.equal('reverse_proxy' in studioBaseUrl, false);

    // reverse_proxy takes precedence over base_url.
    const studioBoth = buildPreparePayload(
        { chat_completion_source: 'makersuite', model: 'gemini-2.5-pro', stream: false, reverse_proxy: 'https://rp.example', base_url: 'https://studio-proxy.example/v1' },
        { tier: TIER.STANDARD, paygoOnly: false },
    );
    assert.equal(studioBoth.reverse_proxy, 'https://rp.example');
    assert.equal('base_url' in studioBoth, false);

    // Vertex AI also forwards Luker base_url when reverse_proxy is absent.
    const vertexWithBaseUrl = buildPreparePayload(
        vertexData({ base_url: ' https://vertex-proxy.example/v1 ' }),
        { tier: TIER.STANDARD, paygoOnly: false },
    );
    assert.equal(vertexWithBaseUrl.base_url, 'https://vertex-proxy.example/v1');
    assert.equal('reverse_proxy' in vertexWithBaseUrl, false);

    // Hook captures generateData.base_url for both sources, strips base_url after applying loopback proxy,
    // and skips official multi-region full-auth blocking when base_url is configured.
    const prepareArgs = [];
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        serverClient: {
            prepare: async (...args) => {
                prepareArgs.push(args);
                return { proxyUrl: 'http://127.0.0.1:32145/proxy/ticket', proxySecret: 'secret-token' };
            },
        },
        origin: ORIGIN,
    });
    const req = { chat_completion_source: 'makersuite', model: 'gemini-2.5-pro', stream: true, base_url: ' https://custom.studio.example ' };
    await hook(req);
    assert.equal(prepareArgs.length, 1);
    assert.equal(prepareArgs[0].length, 1); // no 2nd arg when signal is undefined
    assert.equal(prepareArgs[0][0].base_url, 'https://custom.studio.example');
    assert.equal(req.reverse_proxy, 'http://127.0.0.1:32145/proxy/ticket');
    assert.equal('base_url' in req, false);

    const vertexReq = vertexData({
        model: 'gemini-4-neon',
        vertexai_region: 'us',
        vertexai_auth_mode: 'express',
        base_url: ' https://custom.vertex.example/v1 ',
    });
    await hook(vertexReq);
    assert.equal(prepareArgs.length, 2);
    assert.equal(prepareArgs[1][0].base_url, 'https://custom.vertex.example/v1');
    assert.equal(vertexReq.reverse_proxy, 'http://127.0.0.1:32145/proxy/ticket');
    assert.equal('base_url' in vertexReq, false);
});

test('request hook forwards signal and handles abort during prepare without error toast', async () => {
    const errors = [];
    const loggerErrors = [];
    const events = [];
    let observedOptions;
    const controller = new AbortController();

    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: true }),
        requestOptionsProvider: () => ({ background: false, signal: controller.signal }),
        serverClient: {
            prepare: async (_payload, options) => {
                observedOptions = options;
                return await new Promise((_resolve, reject) => {
                    options.signal.addEventListener('abort', () => {
                        reject(new DOMException('The operation was aborted.', 'AbortError'));
                    }, { once: true });
                });
            },
        },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        logger: {
            createRequestId: () => 'req-abort',
            event: (level, event, context) => events.push({ level, event, context }),
            error: (...args) => loggerErrors.push(args),
        },
    });

    const data = vertexData();
    const pending = hook(data);
    await Promise.resolve();
    controller.abort();

    await assert.rejects(pending, error => error?.name === 'AbortError');
    assert.equal(observedOptions.signal, controller.signal);
    assert.match(data.reverse_proxy, /^vertex-paygo-blocked:/u);
    assert.deepEqual(errors, []);
    assert.deepEqual(loggerErrors, []);
    const abortedEvent = events.at(-1);
    assert.equal(abortedEvent.level, 'info');
    assert.equal(abortedEvent.event, 'request.prepare_aborted');
    assert.equal(abortedEvent.context.phase, 'aborted');

    // Pre-aborted signal never invokes serverClient.prepare and stays toast-silent.
    let called = false;
    const preAborted = new AbortController();
    preAborted.abort();
    const hook2 = createRequestHook({
        stateProvider: () => ({ tier: TIER.FLEX, paygoOnly: true }),
        requestOptionsProvider: () => ({ background: false, signal: preAborted.signal }),
        serverClient: { prepare: async () => { called = true; } },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        logger: { event: (level, event, context) => events.push({ level, event, context }), error: (...args) => loggerErrors.push(args) },
    });
    await assert.rejects(hook2(vertexData()), error => error?.name === 'AbortError');
    assert.equal(called, false);
    assert.deepEqual(errors, []);
    assert.deepEqual(loggerErrors, []);
});

test('request hook enforces Full auth on us/eu unless secret_id or proxy is set, and rejects outdated server plugins without vertexMultiRegions', async () => {
    const errors = [];
    let prepareCount = 0;
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        serverClient: {
            prepare: async payload => {
                prepareCount += 1;
                return {
                    proxyUrl: 'http://127.0.0.1:32145/proxy/ticket',
                    proxySecret: 'secret-token',
                    ...(payload.vertexai_region === 'us' ? { vertexMultiRegions: ['us', 'eu'] } : {}),
                };
            },
        },
        origin: ORIGIN,
        notifyError: message => errors.push(message),
    });

    // Express without secret_id or proxy is blocked locally before prepare.
    const expressReq = vertexData({ model: 'gemini-4-hydrogen', vertexai_region: 'us', vertexai_auth_mode: 'express' });
    await assert.rejects(hook(expressReq), { code: 'MULTI_REGION_REQUIRES_FULL_AUTH' });
    assert.equal(prepareCount, 0);
    assert.match(expressReq.reverse_proxy, /^vertex-paygo-blocked:/u);

    // Explicit secret_id defers mode resolution to the server plugin.
    const secretReq = vertexData({ model: 'gemini-4-hydrogen', vertexai_region: 'us', vertexai_auth_mode: 'express', secret_id: 'sa-uuid' });
    await hook(secretReq);
    assert.equal(prepareCount, 1);
    assert.equal(secretReq.reverse_proxy, 'http://127.0.0.1:32145/proxy/ticket');

    // Outdated server omitting vertexMultiRegions fails closed before applying proxyUrl.
    const outdatedReq = vertexData({ model: 'gemini-4-hydrogen', vertexai_region: 'eu', vertexai_auth_mode: 'full' });
    await assert.rejects(hook(outdatedReq), { code: 'MULTI_REGION_SERVER_UPGRADE_REQUIRED' });
    assert.equal(prepareCount, 2);
    assert.match(outdatedReq.reverse_proxy, /^vertex-paygo-blocked:/u);
});

test('Gemini 4 prefill check blocks trailing assistant messages before prepare while allowing continue, single post-processing, and zero-width user tails', async () => {
    const errors = [];
    let prepareCount = 0;
    const localize = createLocalizer((fallback, key) => (
        key === 'vertex_paygo.gemini4.prefill_unsupported'
            ? 'Gemini 4 不支持模型预填充。'
            : fallback
    ));
    const serverClient = {
        prepare: async () => {
            prepareCount += 1;
            return {
                proxyUrl: 'http://127.0.0.1:32145/proxy/ticket',
                proxySecret: 'secret-token',
                ticket: 'ticket-1',
                nativeGemini4Models: ['gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon'],
            };
        },
    };
    const hook = createRequestHook({
        stateProvider: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        serverClient,
        origin: ORIGIN,
        notifyError: message => errors.push(message),
        localize,
    });

    const prefillReq = vertexData({
        model: 'gemini-4-argon',
        messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: '<thinking>' },
        ],
    });
    assert.equal(hasUnsupportedGemini4Prefill(prefillReq), true);
    await assert.rejects(hook(prefillReq), {
        code: 'GEMINI4_PREFILL_UNSUPPORTED',
        message: 'Gemini 4 不支持模型预填充。',
    });
    assert.equal(prepareCount, 0);
    assert.match(prefillReq.reverse_proxy, /^vertex-paygo-blocked:/u);
    assert.deepEqual(errors, ['Gemini 4 不支持模型预填充。']);

    // Public API prepareTicket also blocks before calling serverClient.prepare.
    const { api } = createPublicApi({
        mode: 'server',
        getState: () => ({ tier: TIER.STANDARD, paygoOnly: false }),
        serverClient,
        localize,
    });
    await assert.rejects(
        api.prepareTicket({
            chat_completion_source: 'makersuite',
            model: 'gemini-4-carbon',
            messages: [
                { role: 'user', content: 'Hi' },
                { role: 'assistant', content: 'Sure:' },
            ],
        }),
        { code: 'GEMINI4_PREFILL_UNSUPPORTED', message: 'Gemini 4 不支持模型预填充。' },
    );
    assert.equal(prepareCount, 0);

    // Continue requests are allowed.
    const continueReq = vertexData({
        model: 'gemini-4-argon',
        type: 'continue',
        messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: 'Partial reply' },
        ],
    });
    assert.equal(hasUnsupportedGemini4Prefill(continueReq), false);
    await hook(continueReq);
    assert.equal(prepareCount, 1);

    // Explicit continue_prefill is allowed.
    const continuePrefillReq = vertexData({
        model: 'gemini-4-hydrogen',
        continue_prefill: true,
        messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: 'Partial reply' },
        ],
    });
    assert.equal(hasUnsupportedGemini4Prefill(continuePrefillReq), false);
    await hook(continuePrefillReq);
    assert.equal(prepareCount, 2);

    // Prompt Post-Processing set to 'single' is allowed (server collapses into a single user message).
    const singleReq = vertexData({
        model: 'gemini-4-carbon',
        custom_prompt_post_processing: ' SINGLE ',
        messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: 'Prefill' },
        ],
    });
    assert.equal(hasUnsupportedGemini4Prefill(singleReq), false);
    await hook(singleReq);
    assert.equal(prepareCount, 3);

    // Trailing zero-width space user message has role 'user' and is allowed.
    const zwUserReq = vertexData({
        model: 'gemini-4-neon',
        messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: 'Pseudo prefill' },
            { role: 'user', content: '\u200b' },
        ],
    });
    assert.equal(hasUnsupportedGemini4Prefill(zwUserReq), false);
    await hook(zwUserReq);
    assert.equal(prepareCount, 4);

    // Non-Gemini-4 models ending with assistant are unaffected.
    const gemini3Req = vertexData({
        model: 'gemini-3.1-pro-preview',
        messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: 'Prefill' },
        ],
    });
    assert.equal(hasUnsupportedGemini4Prefill(gemini3Req), false);
    await hook(gemini3Req);
    assert.equal(prepareCount, 5);
});

test('localizeGemini4Response translates server GEMINI4_PREFILL_UNSUPPORTED responses', async () => {
    const localize = createLocalizer((fallback, key) => (
        key === 'vertex_paygo.gemini4.prefill_unsupported'
            ? 'Gemini 4 不支持模型预填充（本地化）。'
            : fallback
    ));

    const httpResponse = new Response(
        JSON.stringify({
            error: {
                code: 'GEMINI4_PREFILL_UNSUPPORTED',
                message: 'English fallback from server',
            },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
    );
    const localized = await localizeGemini4Response(httpResponse, localize);
    assert.equal(localized.status, 400);
    const body = await localized.json();
    assert.equal(body.error.code, 'GEMINI4_PREFILL_UNSUPPORTED');
    assert.equal(body.error.message, 'Gemini 4 不支持模型预填充（本地化）。');
    assert.equal(body.message, 'Gemini 4 不支持模型预填充（本地化）。');
});
