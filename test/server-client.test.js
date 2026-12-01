/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createServerClient, parseLoopbackProxyUrl, ServerPluginError } from '../src/server-client.js';
import { MAX_LOG_RESPONSE_BYTES, MAX_BRIDGE_LOG_RESPONSE_BYTES, PREPARE_TIMEOUT_MS, SERVER_ROUTES } from '../src/constants.js';

function jsonResponse(data, { ok = true, status = 200 } = {}) {
    return { ok, status, json: async () => data };
}

test('data backup operations use fresh authentication and validate the response contract', async () => {
    const requests = [];
    const report = { ok: true, entries: [{ id: 'snapshot', createdAt: '2026-10-17T00:00:00Z', restorable: true,
        reason: 'startup', files: ['usage-ledger.jsonl'] }], pending: null, nextCursor: null };
    const client = createServerClient({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'fixture' }), fetchImpl: async (url, options) => {
        requests.push({ url, options });
        return jsonResponse(url.includes('data-backups') ? report : url.endsWith('/cancel') ? { ok: true } : { ok: true, restartRequired: true });
    } });
    assert.equal((await client.listDataBackups('previous+id')).entries.length, 1);
    await client.scheduleDataRestore('snapshot'); await client.cancelDataRestore();
    assert.match(requests[0].url, /cursor=previous%2Bid/u);
    assert.deepEqual(JSON.parse(requests[1].options.body), { backupId: 'snapshot' });
    for (const request of requests) {
        assert.equal(request.options.headers['X-CSRF-Token'], 'fixture'); assert.equal(request.options.cache, 'no-store');
    }
    const invalid = createServerClient({ fetchImpl: async () => jsonResponse({ ok: true }) });
    for (const action of [() => invalid.listDataBackups(), () => invalid.scheduleDataRestore('snapshot')]) {
        await assert.rejects(action, { code: 'INVALID_BACKUP_RESPONSE' });
    }
});

function textResponse(data, {
    ok = true,
    status = 200,
    contentType = 'text/plain; charset=utf-8',
    contentLength,
} = {}) {
    const headers = new Map([['content-type', contentType]]);
    if (contentLength !== undefined) headers.set('content-length', String(contentLength));
    return {
        ok,
        status,
        headers: { get: name => headers.get(String(name).toLowerCase()) ?? null },
        text: async () => data,
    };
}

test('allows 30 seconds for service-account preparation', () => {
    assert.equal(PREPARE_TIMEOUT_MS, 30_000);
});

test('usage is read by conversation using authenticated no-store GET', async () => {
    let request;
    const client = createServerClient({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'fixture' }),
        fetchImpl: async (url, options) => {
            request = { url, options };
            return jsonResponse({ ok: true, records: [{ id: 'request-1', chatId: 'conversation-1' }] });
        } });
    assert.equal((await client.readUsage('conversation-1')).records.length, 1);
    assert.equal(request.url, '/api/plugins/vertex-paygo/usage?scope=chat&chatId=conversation-1');
    assert.equal(request.options.headers['X-CSRF-Token'], 'fixture');
    assert.equal(request.options.cache, 'no-store');
    await assert.rejects(client.readUsage('../other-user'), TypeError);
    const invalid = createServerClient({ fetchImpl: async () => jsonResponse({ ok: true }) });
    await assert.rejects(invalid.readUsage('conversation-1'), error => error.code === 'INVALID_USAGE_RESPONSE');
});

test('usage reader follows pages without silently dropping older charges or looping', async () => {
    const urls = [];
    const client = createServerClient({ fetchImpl: async url => {
        urls.push(url);
        return jsonResponse(url.includes('cursor=')
            ? { ok: true, records: [{ id: 'second' }], nextCursor: null }
            : { ok: true, records: [{ id: 'first' }], nextCursor: '1:2', truncated: true });
    } });
    const result = await client.readUsage('conversation-1');
    assert.deepEqual(result.records.map(record => record.id), ['first', 'second']);
    assert.equal(result.truncated, false);
    assert.match(urls[1], /cursor=1%3A2$/);
    const loop = createServerClient({ fetchImpl: async () => jsonResponse({ ok: true, records: [], nextCursor: 'same' }) });
    await assert.rejects(loop.readUsage('conversation-1'), error => error.code === 'INVALID_USAGE_RESPONSE');
});

test('health handshake requires protocol v3 and loopback transport', async () => {
    let request;
    const client = createServerClient({
        fetchImpl: async (url, options) => {
            request = { url, options };
            return jsonResponse({ ok: true, pluginId: 'vertex-paygo', protocolVersion: 3, transport: 'loopback-http', pluginVersion: '0.2.0' });
        },
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }),
    });
    const health = await client.checkHealth();
    assert.equal(health.pluginVersion, '0.2.0');
    assert.equal(request.url, '/api/plugins/vertex-paygo/health');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test');
});

test('rejects protocol and transport mismatches', async () => {
    const protocolClient = createServerClient({
        fetchImpl: async () => jsonResponse({ ok: true, pluginId: 'vertex-paygo', protocolVersion: 99, transport: 'loopback-http' }),
    });
    await assert.rejects(() => protocolClient.checkHealth(), error => error instanceof ServerPluginError && error.code === 'PROTOCOL_MISMATCH');

    const transportClient = createServerClient({
        fetchImpl: async () => jsonResponse({ ok: true, pluginId: 'vertex-paygo', protocolVersion: 3, transport: 'same-origin' }),
    });
    await assert.rejects(() => transportClient.checkHealth(), error => error.code === 'TRANSPORT_MISMATCH');
});

test('prepare validates and returns only an absolute 127.0.0.1 HTTP proxy', async () => {
    const client = createServerClient({
        fetchImpl: async () => jsonResponse({
            ok: true,
            pluginId: 'vertex-paygo',
            protocolVersion: 3,
            transport: 'loopback-http',
            proxyUrl: `http://127.0.0.1:32145/proxy/${'a'.repeat(32)}`,
            ticket: 'a'.repeat(32),
            proxySecret: 'a'.repeat(32),
        }),
    });
    const prepared = await client.prepare({ model: 'gemini-3.1-pro-preview' });
    assert.equal(prepared.proxyUrl, `http://127.0.0.1:32145/proxy/${'a'.repeat(32)}`);
    assert.equal(prepared.proxySecret.length, 32);
});

test('loopback URL validation rejects non-loopback, localhost aliases, HTTPS and missing ports', () => {
    const ticket = 'a'.repeat(32);
    assert.throws(() => parseLoopbackProxyUrl(`https://127.0.0.1:1234/proxy/${ticket}`), /loopback HTTP/);
    assert.throws(() => parseLoopbackProxyUrl(`http://localhost:1234/proxy/${ticket}`), /loopback HTTP/);
    assert.throws(() => parseLoopbackProxyUrl(`http://127.0.0.1/proxy/${ticket}`), /loopback HTTP/);
    assert.throws(() => parseLoopbackProxyUrl(`http://example.com:1234/proxy/${ticket}`), /loopback HTTP/);
    assert.throws(() => parseLoopbackProxyUrl(`http://127.0.0.1:1234/other/${ticket}`), /loopback HTTP/);
    assert.throws(() => parseLoopbackProxyUrl(`http://127.0.0.1:1234/proxy/${ticket}?target=other`), /loopback HTTP/);
});

test('prepare rejects a ticket that does not match the proxy URL', async () => {
    const client = createServerClient({
        fetchImpl: async () => jsonResponse({
            ok: true,
            pluginId: 'vertex-paygo',
            protocolVersion: 3,
            transport: 'loopback-http',
            proxyUrl: `http://127.0.0.1:32145/proxy/${'a'.repeat(32)}`,
            ticket: 'b'.repeat(32),
            proxySecret: 's'.repeat(32),
        }),
    });
    await assert.rejects(() => client.prepare({}), error => error.code === 'INVALID_PROXY_TICKET');
});

test('HTTP errors preserve the safe server message', async () => {
    const client = createServerClient({
        fetchImpl: async () => jsonResponse({ message: 'Invalid tier.' }, { ok: false, status: 400 }),
    });
    await assert.rejects(() => client.prepare({}), error => error.code === 'HTTP_ERROR' && error.message === 'Invalid tier.');
});

test('reads the bounded plain-text combined log with authenticated no-store request', async () => {
    let request;
    const client = createServerClient({
        fetchImpl: async (url, options) => {
            request = { url, options };
            return textResponse('{"source":"server"}\n{"source":"client","event":"猫"}\n');
        },
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }),
    });

    const logs = await client.readLogs();
    assert.match(logs, /"source":"client"/u);
    assert.match(logs, /猫/u);
    assert.equal(request.url, '/api/plugins/vertex-paygo/logs');
    assert.equal(request.options.method, 'GET');
    assert.equal(request.options.cache, 'no-store');
    assert.equal(request.options.headers.Accept, 'text/plain');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test');
});

test('writes one structured client event without requiring a response body', async () => {
    let request;
    const entry = {
        level: 'info',
        event: 'extension.init_ready',
        context: { clientVersion: '0.3.0', clientSessionId: 'session-1' },
    };
    const client = createServerClient({
        fetchImpl: async (url, options) => {
            request = { url, options };
            return { ok: true, status: 204 };
        },
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }),
    });

    await client.writeClientLog(entry);
    assert.equal(request.url, '/api/plugins/vertex-paygo/logs/client');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.cache, 'no-store');
    assert.equal(request.options.headers['Content-Type'], 'application/vnd.st-vertex-paygo.client-log+json');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test');
    assert.deepEqual(JSON.parse(request.options.body), entry);
});

test('log reader rejects an oversized declared body and non-text success response', async () => {
    const oversized = createServerClient({
        fetchImpl: async () => textResponse('', { contentLength: MAX_LOG_RESPONSE_BYTES + 1 }),
    });
    await assert.rejects(() => oversized.readLogs(), error => error.code === 'LOG_TOO_LARGE');

    const wrongType = createServerClient({
        fetchImpl: async () => textResponse('{}', { contentType: 'application/json' }),
    });
    await assert.rejects(() => wrongType.readLogs(), error => error.code === 'INVALID_LOG_RESPONSE');
});

test('log reader enforces the byte limit for text fallback including UTF-8 input', async () => {
    const exactAscii = 'a'.repeat(MAX_LOG_RESPONSE_BYTES);
    const exactClient = createServerClient({ fetchImpl: async () => textResponse(exactAscii) });
    assert.equal((await exactClient.readLogs()).length, MAX_LOG_RESPONSE_BYTES);

    const unicodeAtLimit = '猫'.repeat(Math.floor(MAX_LOG_RESPONSE_BYTES / 3));
    const unicodeClient = createServerClient({ fetchImpl: async () => textResponse(unicodeAtLimit) });
    assert.equal(await unicodeClient.readLogs(), unicodeAtLimit);

    const unicodeOverLimit = `${unicodeAtLimit}猫`;
    const oversizedUnicodeClient = createServerClient({ fetchImpl: async () => textResponse(unicodeOverLimit) });
    await assert.rejects(() => oversizedUnicodeClient.readLogs(), error => error.code === 'LOG_TOO_LARGE');
});

test('plain-text log HTTP errors preserve a safe JSON message', async () => {
    const client = createServerClient({
        fetchImpl: async () => textResponse(JSON.stringify({ message: 'Administrator access is required.' }), {
            ok: false,
            status: 403,
            contentType: 'application/json',
        }),
    });
    await assert.rejects(
        () => client.readLogs(),
        error => error.code === 'HTTP_ERROR' && error.status === 403 && error.message === 'Administrator access is required.',
    );
});

test('bridge log reader allows the larger store but bounds declared and streamed response bytes', async () => {
    const content = 'x'.repeat(MAX_LOG_RESPONSE_BYTES + 1);
    const valid = createServerClient({ fetchImpl: async () => new Response(JSON.stringify({ ok: true, entries: [{ responseBody: content }] }), {
        headers: { 'Content-Type': 'application/json' },
    }) });
    assert.equal((await valid.readOpenAiBridgeLogs()).entries[0].responseBody, content);

    let aborted = false;
    const declared = createServerClient({ fetchImpl: async (_url, { signal }) => {
        signal.addEventListener('abort', () => { aborted = true; });
        return { ok: true, status: 200, headers: new Map([['content-length', String(MAX_BRIDGE_LOG_RESPONSE_BYTES + 1)]]),
            text() { assert.fail('Oversized body must not be read'); } };
    } });
    await assert.rejects(declared.readOpenAiBridgeLogs(), error => error.code === 'LOG_TOO_LARGE');
    assert.equal(aborted, true);

    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    const streamed = createServerClient({ fetchImpl: async () => new Response(new ReadableStream({
        pull(controller) { controller.enqueue(chunk); },
        cancel() { cancelled = true; },
    }), { headers: { 'Content-Type': 'application/json' } }) });
    await assert.rejects(streamed.readOpenAiBridgeLogs(), error => error.code === 'LOG_TOO_LARGE');
    assert.equal(cancelled, true);
});

test('an interrupted response body is reported as a timeout rather than invalid JSON', async () => {
    const client = createServerClient({ fetchImpl: async () => new Response(new ReadableStream({
        start(controller) { controller.error(new DOMException('The operation was aborted', 'AbortError')); },
    }), { headers: { 'Content-Type': 'application/json' } }) });
    await assert.rejects(client.readOpenAiBridge(), error => error.code === 'TIMEOUT');
    await assert.rejects(client.readOpenAiBridgeLogs(), error => error.code === 'TIMEOUT');
});

test('update check, start, and status use authenticated no-store requests', async () => {
    const requests = [];
    const client = createServerClient({
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'fixture' }),
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            if (options.method === 'POST') return jsonResponse({ ok: true, started: true }, { status: 202 });
            if (url === SERVER_ROUTES.UPDATE_STATUS) {
                return jsonResponse({ ok: true, running: false, lastResult: { status: 'updated', restartRequired: true } });
            }
            return jsonResponse({ ok: true, status: 'update-available', components: [{ name: 'frontend', status: 'update' }] });
        },
    });

    const report = await client.checkUpdate();
    assert.equal(report.status, 'update-available');
    assert.equal(report.components.length, 1);
    assert.equal(requests[0].url, SERVER_ROUTES.UPDATE);
    assert.equal(requests[0].options.method, 'GET');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.equal(requests[0].options.headers['X-CSRF-Token'], 'fixture');

    await client.startUpdate();
    assert.equal(requests[1].options.method, 'POST');
    assert.equal(requests[1].options.headers['X-CSRF-Token'], 'fixture');

    const status = await client.readUpdateStatus();
    assert.equal(status.lastResult.status, 'updated');
    assert.equal(requests[2].url, SERVER_ROUTES.UPDATE_STATUS);
});

test('update responses are validated before they are trusted', async () => {
    const client = createServerClient({ fetchImpl: async () => jsonResponse({ ok: true }) });
    await assert.rejects(client.checkUpdate(), error => error.code === 'INVALID_UPDATE_RESPONSE');
    await assert.rejects(client.startUpdate(), error => error.code === 'INVALID_UPDATE_RESPONSE');
    await assert.rejects(client.readUpdateStatus(), error => error.code === 'INVALID_UPDATE_RESPONSE');

    const conflict = createServerClient({
        fetchImpl: async () => jsonResponse({ error: true, code: 'UPDATER_IN_PROGRESS', message: 'An update is already running.' }, { ok: false, status: 409 }),
    });
    await assert.rejects(conflict.startUpdate(), error => error.code === 'HTTP_ERROR' && error.status === 409 && error.serverCode === 'UPDATER_IN_PROGRESS');
    const unknown = createServerClient({
        fetchImpl: async () => jsonResponse({ ok: true, status: 'unexpected-status', components: [] }),
    });
    await assert.rejects(unknown.checkUpdate(), error => error.code === 'INVALID_UPDATE_RESPONSE');
});

test('prepare preserves server error code and HTTP status', async () => {
    const client = createServerClient({ fetchImpl: async () => new Response(JSON.stringify({
        code: 'GOOGLE_CREDENTIALS_INVALID', message: 'Credential parsing failed.',
    }), { status: 422 }) });
    await assert.rejects(client.prepare({}), error => error.code === 'HTTP_ERROR'
        && error.serverCode === 'GOOGLE_CREDENTIALS_INVALID' && error.status === 422
        && error.message === 'Credential parsing failed.');
});

test('only explicit CSRF rejection is diagnosed as CSRF; other HTML errors retain HTTP status', async () => {
    const csrf = createServerClient({ fetchImpl: async () => new Response(
        '<html><pre>Invalid CSRF token. Please refresh the page and try again.</pre></html>', { status: 403 }) });
    await assert.rejects(csrf.prepare({}), error => error.code === 'CSRF_REJECTED'
        && error.status === 403 && /HTTP 403/u.test(error.message) && !error.message.includes('<html>'));
    for (const status of [403, 404, 502]) {
        const client = createServerClient({ fetchImpl: async () => new Response('<html>Private proxy diagnostics</html>', { status }) });
        await assert.rejects(client.prepare({}), error => error.code === 'HTTP_ERROR'
            && error.status === status && error.message.includes(String(status))
            && !error.message.includes('Private proxy diagnostics'));
    }
});

test('error page inspection cancels the body after a bounded prefix', async () => {
    let cancelled = false;
    let reads = 0;
    const client = createServerClient({ fetchImpl: async () => new Response(new ReadableStream({
        pull(controller) { reads++; controller.enqueue(new Uint8Array(4096).fill(32)); },
        cancel() { cancelled = true; },
    }), { status: 502 }) });
    await assert.rejects(client.prepare({}), error => error.code === 'HTTP_ERROR' && error.status === 502);
    assert.equal(cancelled, true);
    assert.ok(reads <= 5);
});

test('prepare reads fresh authentication headers for every request', async () => {
    const tokens = [];
    let token = 'old';
    const client = createServerClient({ getRequestHeaders: () => ({ 'X-CSRF-Token': token }),
        fetchImpl: async (_url, options) => {
            tokens.push(options.headers['X-CSRF-Token']);
            return jsonResponse({ message: 'Blocked.' }, { ok: false, status: 400 });
        } });
    await assert.rejects(client.prepare({}));
    token = 'new';
    await assert.rejects(client.prepare({}));
    assert.deepEqual(tokens, ['old', 'new']);
});

test('an interrupted HTTP error body still reports timeout', async () => {
    const client = createServerClient({ fetchImpl: async () => new Response(new ReadableStream({
        start(controller) { controller.error(new DOMException('Aborted', 'AbortError')); },
    }), { status: 403 }) });
    await assert.rejects(client.prepare({}), error => error.code === 'TIMEOUT');
});

test('prepare forwards external signal and rethrows AbortError without wrapping as TIMEOUT', async () => {
    let observedSignal;
    let fetchCalls = 0;
    const client = createServerClient({
        fetchImpl: async (_url, options) => {
            fetchCalls += 1;
            observedSignal = options.signal;
            return await new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => {
                    reject(options.signal.reason ?? new DOMException('Aborted', 'AbortError'));
                }, { once: true });
            });
        },
    });

    const controller = new AbortController();
    const pending = client.prepare({ model: 'gemini-2.5-pro' }, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await assert.rejects(pending, error => error?.name === 'AbortError' && !(error instanceof ServerPluginError));
    assert.equal(observedSignal.aborted, true);
    assert.equal(fetchCalls, 1);

    // Pre-aborted signal with non-AbortError reason rejects immediately without calling fetch.
    const preAborted = new AbortController();
    preAborted.abort('user-stop');
    await assert.rejects(
        client.prepare({ model: 'gemini-2.5-pro' }, { signal: preAborted.signal }),
        error => error?.name === 'AbortError' && !(error instanceof ServerPluginError),
    );
    assert.equal(fetchCalls, 1);

    // Fallback path when AbortSignal.any is unavailable also forwards abort and cleans up.
    const originalAny = AbortSignal.any;
    try {
        AbortSignal.any = undefined;
        const fallbackController = new AbortController();
        const pendingFallback = client.prepare({ model: 'gemini-2.5-pro' }, { signal: fallbackController.signal });
        await Promise.resolve();
        fallbackController.abort();
        await assert.rejects(pendingFallback, error => error?.name === 'AbortError' && !(error instanceof ServerPluginError));
    } finally {
        AbortSignal.any = originalAny;
    }

    // Internal timeout still throws ServerPluginError('TIMEOUT') even when an unaborted outer signal is supplied.
    const originalSetTimeout = globalThis.setTimeout;
    const unaborted = new AbortController();
    const timeoutClient = createServerClient({
        fetchImpl: async (_url, options) => {
            if (options.signal.aborted) throw new DOMException('Timed out', 'AbortError');
            return await new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')), { once: true });
            });
        },
    });
    try {
        globalThis.setTimeout = fn => originalSetTimeout(fn, 5);
        await assert.rejects(
            timeoutClient.prepare({ model: 'gemini-2.5-pro' }, { signal: unaborted.signal }),
            error => error instanceof ServerPluginError && error.code === 'TIMEOUT',
        );
    } finally {
        globalThis.setTimeout = originalSetTimeout;
    }
});

test('readUsage supports server-aligned chatId, batched ids lookup, signal abort, and older server fallback', async () => {
    const requests = [];
    const client = createServerClient({
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            const parsed = new URL(url, 'http://localhost');
            const idsParam = parsed.searchParams.get('ids');
            const ids = idsParam ? idsParam.split(',') : [];
            return jsonResponse({
                ok: true,
                records: ids.filter(id => id !== 'missing-id').map(id => ({ id, chatId: parsed.searchParams.get('chatId') })),
                nextCursor: null,
                truncated: false,
            });
        },
    });

    // Empty ids returns immediately without calling fetch.
    assert.deepEqual(await client.readUsage('chat.1:part_a-1', { ids: [] }), { ok: true, records: [], truncated: false });
    assert.equal(requests.length, 0);

    // Invalid IDs and invalid chatId are rejected.
    await assert.rejects(client.readUsage('.leading-dot', { ids: ['a'] }), TypeError);
    await assert.rejects(client.readUsage('chat.1', { ids: ['ok', '../bad'] }), TypeError);

    // 55 unique IDs (plus duplicates) batch into chunks of 50 + 5.
    const manyIds = Array.from({ length: 55 }, (_, index) => `req-${index}`);
    const batchResult = await client.readUsage('chat.1:part_a-1', { ids: [...manyIds, 'req-0', 'req-10'] });
    assert.equal(requests.length, 2);
    assert.equal(new URL(requests[0].url, 'http://localhost').searchParams.get('ids').split(',').length, 50);
    assert.equal(new URL(requests[1].url, 'http://localhost').searchParams.get('ids').split(',').length, 5);
    assert.equal(batchResult.records.length, 55);
    assert.equal(batchResult.truncated, false);

    // Older server ignoring ids and paginating falls back cleanly and filters exact matches.
    const legacyUrls = [];
    const legacyClient = createServerClient({
        fetchImpl: async url => {
            legacyUrls.push(url);
            if (url.includes('cursor=page-2')) {
                return jsonResponse({
                    ok: true,
                    records: [{ id: 'target-2', chatId: 'chat-legacy' }, { id: 'unrelated-2', chatId: 'chat-legacy' }],
                    nextCursor: null,
                });
            }
            return jsonResponse({
                ok: true,
                records: [{ id: 'unrelated-1', chatId: 'chat-legacy' }, { id: 'target-1', chatId: 'chat-legacy' }],
                nextCursor: 'page-2',
            });
        },
    });
    const legacyResult = await legacyClient.readUsage('chat-legacy', { ids: ['target-1', 'target-2', 'missing'] });
    assert.deepEqual(legacyResult.records.map(r => r.id), ['target-1', 'target-2']);
    assert.equal(legacyUrls.length, 2);

    // Aborted signal cancels readUsage with AbortError.
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
        client.readUsage('chat.1', { ids: ['req-0'], signal: controller.signal }),
        error => error?.name === 'AbortError' && !(error instanceof ServerPluginError),
    );
});

test('readUsage supports time range, credential scope, 50-page cap, and old-server fallback error', async () => {
    const urls = [];
    const client = createServerClient({
        fetchImpl: async url => {
            urls.push(url);
            return jsonResponse({ ok: true, records: [{ id: 'rec-1' }], nextCursor: null });
        },
    });

    await client.readUsage('chat-1', { from: 1700000000000, to: 1700086400000 });
    assert.equal(
        urls[0],
        '/api/plugins/vertex-paygo/usage?scope=chat&chatId=chat-1&from=1700000000000&to=1700086400000',
    );

    // When ids are provided, from/to are omitted from the ids lookup request.
    await client.readUsage('chat-1', { ids: ['rec-1'], from: 1700000000000, to: 1700086400000 });
    assert.equal(urls[1], '/api/plugins/vertex-paygo/usage?scope=chat&chatId=chat-1&ids=rec-1');

    // Credential scope with optional credentialId and time bounds.
    await client.readUsage({
        scope: 'credential',
        credentialId: 'secret:api_key_makersuite:k1',
        from: 1000,
        to: 2000,
    });
    assert.equal(
        urls[2],
        '/api/plugins/vertex-paygo/usage?scope=credential&credentialId=secret%3Aapi_key_makersuite%3Ak1&from=1000&to=2000',
    );

    await client.readUsage({ scope: 'credential' });
    assert.equal(urls[3], '/api/plugins/vertex-paygo/usage?scope=credential');

    await assert.rejects(client.readUsage({ scope: 'unknown' }), TypeError);
    await assert.rejects(client.readUsage({ scope: 'credential', credentialId: 'bad\nkey' }), TypeError);

    // Pagination caps at 50 pages and marks truncated when nextCursor still remains.
    let pageCalls = 0;
    const pagedClient = createServerClient({
        fetchImpl: async () => {
            pageCalls += 1;
            return jsonResponse({
                ok: true,
                records: [{ id: `p-${pageCalls}` }],
                nextCursor: `cursor-${pageCalls}`,
            });
        },
    });
    const paged = await pagedClient.readUsage({ scope: 'credential' });
    assert.equal(pageCalls, 50);
    assert.equal(paged.records.length, 50);
    assert.equal(paged.truncated, true);

    // Older server rejecting scope=credential with HTTP 400 maps to CREDENTIAL_USAGE_UNSUPPORTED.
    for (const serverCode of ['INVALID_PREPARE_REQUEST', 'INVALID_USAGE_QUERY']) {
        const oldServer = createServerClient({
            fetchImpl: async () => jsonResponse({ code: serverCode, message: 'chatId required' }, { ok: false, status: 400 }),
        });
        await assert.rejects(
            oldServer.readUsage({ scope: 'credential' }),
            error => error instanceof ServerPluginError && error.code === 'CREDENTIAL_USAGE_UNSUPPORTED',
        );
    }
});

test('readUsageCatalog fetches catalog with range params and maps old-server 400', async () => {
    const urls = [];
    const client = createServerClient({
        fetchImpl: async url => {
            urls.push(url);
            return jsonResponse({
                ok: true,
                conversations: [{ chatId: 'c1', requestCount: 3, lastCreatedAt: '2026-05-01T00:00:00.000Z' }],
                credentials: [{ credentialId: 'secret:api_key_makersuite:k1', requestCount: 3 }],
            });
        },
    });

    const catalog = await client.readUsageCatalog({ from: 100, to: 200 });
    assert.equal(urls[0], '/api/plugins/vertex-paygo/usage?scope=catalog&from=100&to=200');
    assert.equal(catalog.ok, true);
    assert.equal(catalog.conversations.length, 1);
    assert.equal(catalog.credentials.length, 1);

    const invalid = createServerClient({ fetchImpl: async () => jsonResponse({ ok: true, conversations: [] }) });
    await assert.rejects(invalid.readUsageCatalog(), error => error.code === 'INVALID_USAGE_RESPONSE');

    const oldServer = createServerClient({
        fetchImpl: async () => jsonResponse({ code: 'INVALID_PREPARE_REQUEST', message: 'chatId required' }, { ok: false, status: 400 }),
    });
    await assert.rejects(
        oldServer.readUsageCatalog(),
        error => error instanceof ServerPluginError && error.code === 'CREDENTIAL_USAGE_UNSUPPORTED',
    );
});

test('readSecretCatalog extracts Google secret buckets and handles legacy/null slots', async () => {
    let seenRequest;
    const client = createServerClient({
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'tok' }),
        fetchImpl: async (url, options) => {
            seenRequest = { url, options };
            return jsonResponse({
                api_key_makersuite: [
                    { id: 'ms-1', label: 'Primary Studio', value: 'AIza...1111', active: true },
                ],
                api_key_vertexai: true,
                vertexai_service_account_json: [
                    { id: 'sa-1', label: 'Prod SA', value: '{"type":"service_account"}', active: false },
                ],
                api_key_openai: [
                    { id: 'ignored', label: 'OpenAI', value: 'sk-...', active: true },
                ],
            });
        },
    });

    const result = await client.readSecretCatalog();
    assert.equal(seenRequest.url, '/api/secrets/read');
    assert.equal(seenRequest.options.method, 'POST');
    assert.equal(seenRequest.options.body, '{}');
    assert.equal(result.ok, true);
    assert.equal(result.legacy, true);
    assert.deepEqual(result.entries, [
        {
            credentialId: 'secret:api_key_makersuite:ms-1',
            secretKey: 'api_key_makersuite',
            secretId: 'ms-1',
            label: 'Primary Studio',
            maskedValue: 'AIza...1111',
            active: true,
        },
        {
            credentialId: 'secret:vertexai_service_account_json:sa-1',
            secretKey: 'vertexai_service_account_json',
            secretId: 'sa-1',
            label: 'Prod SA',
            maskedValue: '{"type":"service_account"}',
            active: false,
        },
    ]);

    const emptyClient = createServerClient({
        fetchImpl: async () => jsonResponse({ api_key_makersuite: null, api_key_vertexai: null }),
    });
    assert.deepEqual(await emptyClient.readSecretCatalog(), { ok: true, legacy: false, entries: [] });
});
