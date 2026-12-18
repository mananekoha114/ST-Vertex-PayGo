/* Copyright (c) 2026 Mana Nekoha; MPL-2.0 */
import { normalizePrice } from './cost-model.js';
const NS = 'vertex-paygo';
const UNSCOPED_TABLE = 'chat-__unscoped__';
const LEDGER_META_TABLE = 'ledger-meta';
const LEDGER_META_KEY = 'index';
const UNASSIGNED_CREDENTIAL_ID = '__unassigned__';
const VALID_ORIGINS = new Set(['chat', 'chat-background', 'background', 'bridge']);
const SECRET_CATALOG_KEYS = ['api_key_makersuite', 'api_key_vertexai', 'vertexai_service_account_json'];
const MAX_CAPTURE = 1024 * 1024;
const COUNTS = ['promptTokenCount', 'cachedContentTokenCount', 'cacheWriteTokenCount', 'candidatesTokenCount', 'thoughtsTokenCount', 'toolUsePromptTokenCount'];
const CACHE_WRITE_ALIASES = ['cacheWriteTokenCount', 'cachedContentWriteTokenCount', 'cacheCreationTokenCount', 'cacheCreationInputTokenCount', 'cache_write_token_count', 'cache_creation_input_tokens'];
const DETAILS = ['promptTokensDetails', 'cacheTokensDetails', 'candidatesTokensDetails'];

function method(store, name) {
    if (typeof store?.[name] !== 'function') throw new TypeError(`TauriTavern store is missing ${name}.`);
    return store[name].bind(store);
}
function isValidChatId(chatId) {
    return typeof chatId === 'string' && chatId !== '__unscoped__' && /^[A-Za-z0-9_-]{1,128}$/.test(chatId);
}
function table(chatId, { allowUnscoped = false } = {}) {
    if (allowUnscoped && (chatId === null || chatId === undefined)) return UNSCOPED_TABLE;
    if (!isValidChatId(chatId)) throw new TypeError('A valid conversation usage ID is required.');
    return `chat-${chatId}`;
}
function sanitizeCredentialId(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 256 || /[\x00-\x1F\x7F]/u.test(trimmed)) return null;
    return trimmed;
}
function sanitizeCredentialLabel(value) {
    if (typeof value !== 'string') return null;
    const cleaned = value.replace(/[\x00-\x1F\x7F]+/gu, ' ').trim();
    if (!cleaned) return null;
    if (/AIza[0-9A-Za-z_-]{20,}/u.test(cleaned)
        || /-----BEGIN[\sA-Z]*PRIVATE KEY-----/iu.test(cleaned)
        || /"private_key"\s*:/iu.test(cleaned)) {
        return null;
    }
    return cleaned.slice(0, 120);
}
function metadata(value, idFactory) {
    const out = {};
    for (const key of ['id', 'source', 'model', 'region', 'tier', 'paygoOnly', 'stream', 'startedAt']) if (value?.[key] !== undefined) out[key] = value[key];
    if (value?.cacheControl === 'off') out.cacheControl = 'off';
    out.chatId = value?.chatId === undefined ? null : value.chatId;
    if (value?.credentialId !== undefined) out.credentialId = sanitizeCredentialId(value.credentialId);
    if (value?.credentialLabel !== undefined) out.credentialLabel = sanitizeCredentialLabel(value.credentialLabel);
    if (typeof value?.requestOrigin === 'string' && VALID_ORIGINS.has(value.requestOrigin)) out.requestOrigin = value.requestOrigin;
    const price = normalizePrice(value?.price);
    if (price) out.price = price;
    out.id ||= idFactory?.();
    if (typeof out.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(out.id)) throw new TypeError('Usage metadata requires a safe id.');
    table(out.chatId, { allowUnscoped: true });
    return out;
}
function parseTimeBound(value, name) {
    if (value === undefined || value === null || value === '') return null;
    let ms;
    if (typeof value === 'number') {
        ms = Number.isFinite(value) ? value : NaN;
    } else if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        ms = /^-?\d+$/u.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
    } else {
        ms = NaN;
    }
    if (!Number.isFinite(ms)) {
        const error = new TypeError(`Invalid ${name} timestamp.`);
        error.code = 'INVALID_USAGE_RANGE';
        throw error;
    }
    return ms;
}
function parseTimeRange(from, to) {
    const fromMs = parseTimeBound(from, 'from');
    const toMs = parseTimeBound(to, 'to');
    if (fromMs !== null && toMs !== null && fromMs > toMs) {
        const error = new RangeError('Usage range start must not exceed end.');
        error.code = 'INVALID_USAGE_RANGE';
        throw error;
    }
    return { fromMs, toMs };
}
function validateCredentialFilter(credentialId) {
    if (credentialId === undefined || credentialId === null || credentialId === '') return null;
    if (typeof credentialId !== 'string' || credentialId.length > 256 || /[\x00-\x1F\x7F]/u.test(credentialId)) {
        const error = new TypeError('A valid credential usage ID is required.');
        error.code = 'INVALID_USAGE_QUERY';
        throw error;
    }
    return credentialId;
}
function matchesTimeRange(record, fromMs, toMs) {
    if (fromMs === null && toMs === null) return true;
    const ts = Date.parse(record?.createdAt);
    if (!Number.isFinite(ts)) return false;
    if (fromMs !== null && ts < fromMs) return false;
    if (toMs !== null && ts > toMs) return false;
    return true;
}
function matchesCredential(record, credentialFilter) {
    if (!credentialFilter) return true;
    const id = typeof record?.credentialId === 'string' && record.credentialId ? record.credentialId : null;
    if (credentialFilter === UNASSIGNED_CREDENTIAL_ID) return !id;
    return id === credentialFilter;
}
function unwrapJson(result) {
    return result && typeof result === 'object' && typeof result.found === 'boolean'
        ? (result.found ? result.value : null) : result;
}
function checkAborted(signal) {
    if (!signal?.aborted) return;
    if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
    const error = new Error('The operation was aborted.');
    error.name = 'AbortError';
    throw error;
}
function code(error, fallback = 'REQUEST_FAILED') {
    if (error?.name === 'AbortError') return 'CLIENT_ABORTED';
    return typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.code) ? error.code : fallback;
}
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
function details(value) {
    if (!Array.isArray(value)) return undefined;
    return value.flatMap(item => {
        const modality = typeof item?.modality === 'string' ? item.modality : undefined;
        const tokenCount = integer(item?.tokenCount ?? item?.token_count);
        return modality !== undefined && tokenCount !== undefined ? [{ modality, tokenCount }] : [];
    });
}
function exactUsage(value) {
    const source = value?.usageMetadata ?? value?.usage;
    if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
    const out = {};
    for (const key of COUNTS) { const count = integer(source[key]); if (count !== undefined) out[key] = count; }
    if (out.cacheWriteTokenCount === undefined) {
        for (const alias of CACHE_WRITE_ALIASES) {
            const count = integer(source[alias]);
            if (count !== undefined) { out.cacheWriteTokenCount = count; break; }
        }
    }
    if (typeof source.trafficType === 'string') out.trafficType = source.trafficType;
    for (const key of DETAILS) { const clean = details(source[key]); if (clean !== undefined) out[key] = clean; }
    return Object.keys(out).length ? out : null;
}
function normalizedUsage(value) {
    const source = value?.usage;
    if (!source || typeof source !== 'object') return null;
    const pick = (...keys) => keys.map(key => integer(source[key])).find(item => item !== undefined);
    const nestedCached = integer(source.prompt_tokens_details?.cached_tokens)
        ?? (Array.isArray(source.prompt_tokens_details)
            ? source.prompt_tokens_details.reduce((sum, item) => sum + (integer(item?.cached_tokens) ?? 0), 0) : undefined);
    const nestedCacheWrite = integer(source.prompt_tokens_details?.cache_write_tokens)
        ?? integer(source.prompt_tokens_details?.cache_creation_tokens)
        ?? integer(source.prompt_tokens_details?.cache_creation_input_tokens);
    const out = {
        promptTokenCount: pick('promptTokenCount', 'inputTokens', 'input_tokens', 'prompt_tokens'),
        cachedContentTokenCount: pick('cachedContentTokenCount', 'cachedInputTokens', 'cached_input_tokens', 'cache_read_input_tokens') ?? nestedCached,
        cacheWriteTokenCount: pick(...CACHE_WRITE_ALIASES) ?? nestedCacheWrite,
        candidatesTokenCount: pick('candidatesTokenCount', 'outputTokens', 'output_tokens', 'completion_tokens'),
        thoughtsTokenCount: pick('thoughtsTokenCount', 'thoughtTokens', 'thought_tokens', 'reasoning_tokens'),
    };
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out.promptTokenCount !== undefined || out.candidatesTokenCount !== undefined ? out : null;
}
function merge(current, value) {
    const next = exactUsage(value);
    if (!next) return current;
    const out = { ...(current ?? {}) };
    for (const [key, item] of Object.entries(next)) out[key] = Number.isSafeInteger(item) && Number.isSafeInteger(out[key]) ? Math.max(item, out[key]) : item;
    return out;
}
function parseEvent(event, consume) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    try { consume(JSON.parse(data)); } catch { /* Response bytes remain untouched. */ }
}
function preserveMetadata(target, source) {
    for (const key of ['url', 'redirected', 'type']) try { Object.defineProperty(target, key, { configurable: true, value: source[key] }); } catch { /* host restriction */ }
    return target;
}

export function createTauriUsageClient({
    store,
    notifyWarning = () => {},
    idFactory,
    getKnownChatIds,
    fetchImpl = globalThis.fetch,
    getRequestHeaders = () => ({}),
} = {}) {
    const setJson = method(store, 'setJson');
    const listKeys = method(store, 'listKeys');
    const getJson = typeof store?.tryGetJson === 'function' ? store.tryGetJson.bind(store) : method(store, 'getJson');
    let writes = Promise.resolve();
    let writeError = null;
    let destroyed = false;
    let indexState = null;
    const recordCache = new Map();
    const activeCleanups = new Set();
    function warn(error) {
        try { notifyWarning('This request could not be added to the usage ledger. Conversation costs will be incomplete.', error); }
        catch (notificationError) { console.warn('[Vertex PayGo] Usage warning failed.', notificationError); }
        console.warn('[Vertex PayGo] Usage ledger write failed.', error);
    }
    async function loadIndex() {
        if (indexState) return indexState;
        let raw = null;
        try {
            raw = unwrapJson(await getJson({ namespace: NS, table: LEDGER_META_TABLE, key: LEDGER_META_KEY }));
        } catch {
            raw = null;
        }
        const chatIds = new Set();
        if (Array.isArray(raw?.chatIds)) {
            for (const id of raw.chatIds) {
                if (isValidChatId(id)) chatIds.add(id);
            }
        }
        indexState = { chatIds, hasUnscoped: raw?.hasUnscoped === true };
        return indexState;
    }
    async function updateIndex(chatId) {
        const idx = await loadIndex();
        if (chatId === null) {
            if (idx.hasUnscoped) return;
        } else if (idx.chatIds.has(chatId)) {
            return;
        }
        const nextChatIds = chatId !== null ? [...idx.chatIds, chatId] : [...idx.chatIds];
        const nextHasUnscoped = idx.hasUnscoped || chatId === null;
        await setJson({
            namespace: NS,
            table: LEDGER_META_TABLE,
            key: LEDGER_META_KEY,
            value: { chatIds: nextChatIds, hasUnscoped: nextHasUnscoped },
        });
        if (chatId === null) idx.hasUnscoped = true;
        else idx.chatIds.add(chatId);
    }
    function persist(record) {
        if (destroyed) return Promise.reject(new Error('Usage client has been destroyed.'));
        const tableName = table(record.chatId, { allowUnscoped: true });
        const cacheKey = `${tableName}:${record.id}`;
        const task = writes.then(async () => {
            await setJson({ namespace: NS, table: tableName, key: record.id, value: record });
            if (recordCache.has(cacheKey)) {
                if (record.status !== 'pending') recordCache.set(cacheKey, record);
                else recordCache.delete(cacheKey);
            }
            await updateIndex(record.chatId);
        });
        writes = task.catch(error => { writeError = error; warn(error); });
        return task;
    }
    const base = value => { const clean = metadata(value, idFactory); return { ...clean, createdAt: new Date(clean.startedAt ?? Date.now()).toISOString() }; };
    function recordFailure(meta, error) {
        const record = { ...base(meta), status: 'failed', errorCode: code(error), usage: null };
        void persist(record).catch(() => {}); return record;
    }
    function observeResponse(response, meta, { signal } = {}) {
        if (!(response instanceof Response)) throw new TypeError('A Response is required.');
        const recordBase = base(meta);
        if (!response.ok) { void persist({ ...recordBase, status: 'failed', errorCode: `UPSTREAM_HTTP_${response.status}`, usage: null }).catch(() => {}); return response; }
        if (!response.body) { void persist({ ...recordBase, status: 'incomplete', errorCode: 'USAGE_METADATA_MISSING', usage: null }).catch(() => {}); return response; }
        const streaming = meta?.stream === true || /text\/event-stream/i.test(response.headers.get('content-type') ?? '');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '', captured = 0, limited = false, discardEvent = false, discardTail = '';
        let usage = null, responseError = false, finished = false, aborted = false;
        const cleanup = () => { signal?.removeEventListener('abort', abort); activeCleanups.delete(cleanup); };
        activeCleanups.add(cleanup);
        const finalize = (status, errorCode = null) => {
            if (finished) return;
            finished = true;
            let finalUsage = usage, accuracy;
            if (!streaming && !limited && status === 'complete') {
                try {
                    const value = JSON.parse(buffer);
                    responseError ||= Boolean(value?.error);
                    finalUsage = value?.usageMetadata ? exactUsage(value) : normalizedUsage(value);
                    if (finalUsage && !value?.usageMetadata) accuracy = 'tauri-normalized';
                } catch { finalUsage = null; }
            }
            if (responseError) { status = 'failed'; errorCode = 'UPSTREAM_RESPONSE_ERROR'; }
            if (limited) { status = 'incomplete'; errorCode = 'USAGE_CAPTURE_LIMIT'; }
            const hasUsage = finalUsage && Object.keys(finalUsage).length;
            void persist({ ...recordBase, status: hasUsage ? status : status === 'failed' ? 'failed' : 'incomplete',
                errorCode: hasUsage ? errorCode : errorCode ?? 'USAGE_METADATA_MISSING', usage: hasUsage ? finalUsage : null,
                ...(accuracy ? { usageAccuracy: accuracy } : {}) }).catch(() => {});
        };
        const abort = () => { aborted = true; void reader.cancel(signal?.reason).catch(() => {}); finalize('incomplete', 'CLIENT_ABORTED'); };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        const body = new ReadableStream({
            async pull(controller) {
                try {
                    if (aborted) throw signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
                    const result = await reader.read();
                    if (aborted) throw signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
                    if (result.done) {
                        if (!limited || (streaming && !discardEvent)) buffer += decoder.decode();
                        if (streaming && buffer.trim() && !discardEvent) parseEvent(buffer, value => { usage = merge(usage, value); responseError ||= Boolean(value?.error); });
                        finalize('complete'); cleanup(); controller.close(); return;
                    }
                    const decoded = decoder.decode(result.value, { stream: true });
                    if (streaming) {
                        let piece = decoded;
                        if (discardEvent) {
                            piece = discardTail + piece;
                            const boundary = piece.search(/\r?\n\r?\n/);
                            if (boundary < 0) { discardTail = piece.slice(-3); piece = ''; }
                            else { piece = piece.slice(boundary).replace(/^\r?\n\r?\n/, ''); discardEvent = false; discardTail = ''; }
                        }
                        buffer += piece;
                        const events = buffer.split(/\r?\n\r?\n/); buffer = events.pop() ?? '';
                        for (const event of events) {
                            if (event.length > MAX_CAPTURE) { limited = true; continue; }
                            parseEvent(event, value => { usage = merge(usage, value); responseError ||= Boolean(value?.error); });
                        }
                        if (buffer.length > MAX_CAPTURE) { limited = true; discardEvent = true; discardTail = buffer.slice(-3); buffer = ''; }
                    } else {
                        captured += result.value.byteLength;
                        if (!limited && captured <= MAX_CAPTURE) buffer += decoded;
                        else { limited = true; buffer = ''; }
                    }
                    controller.enqueue(result.value);
                } catch (error) { finalize('incomplete', code(error, 'UPSTREAM_RESPONSE_STREAM_FAILED')); cleanup(); controller.error(error); }
            },
            async cancel(reason) { try { await reader.cancel(reason); } finally { finalize('incomplete', signal?.aborted ? 'CLIENT_ABORTED' : 'CLIENT_DISCONNECTED'); cleanup(); } },
        });
        return preserveMetadata(new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers }), response);
    }
    async function flush() { await writes; if (writeError) { const error = writeError; writeError = null; throw error; } }
    async function readRecord(tableName, key, expectedChatId) {
        const cacheKey = `${tableName}:${key}`;
        if (recordCache.has(cacheKey)) {
            const cached = recordCache.get(cacheKey);
            return cached && typeof cached === 'object' && cached.id === key && cached.chatId === expectedChatId
                ? cached : null;
        }
        const value = unwrapJson(await getJson({ namespace: NS, table: tableName, key }));
        if (value && typeof value === 'object' && value.id === key && value.chatId === expectedChatId) {
            if (value.status !== 'pending') recordCache.set(cacheKey, value);
            return value;
        }
        return null;
    }
    async function readTable(tableName, expectedChatId, { signal } = {}) {
        checkAborted(signal);
        const keys = await listKeys({ namespace: NS, table: tableName });
        if (!Array.isArray(keys)) throw new TypeError('Invalid TauriTavern usage key list.');
        const records = [];
        let truncated = false;
        let cursor = 0;
        async function worker() {
            while (cursor < keys.length) {
                checkAborted(signal);
                const key = keys[cursor++];
                const value = await readRecord(tableName, key, expectedChatId);
                if (value) records.push(value);
                else truncated = true;
            }
        }
        await Promise.all(Array.from({ length: Math.min(8, keys.length) }, worker));
        return { records, truncated };
    }
    async function discoverTables() {
        const idx = await loadIndex();
        const chatIds = new Set(idx.chatIds);
        if (typeof getKnownChatIds === 'function') {
            try {
                const known = getKnownChatIds();
                if (known && typeof known[Symbol.iterator] === 'function') {
                    for (const id of known) {
                        if (isValidChatId(id)) chatIds.add(id);
                    }
                }
            } catch {
                // Best-effort discovery from known conversations.
            }
        }
        const tables = [{ tableName: UNSCOPED_TABLE, expectedChatId: null }];
        for (const id of chatIds) tables.push({ tableName: table(id), expectedChatId: id });
        return tables;
    }
    async function scanAllRecords({ fromMs, toMs, credentialFilter = null, signal } = {}) {
        await flush();
        checkAborted(signal);
        const tables = await discoverTables();
        const seenIds = new Set();
        const records = [];
        let truncated = false;
        for (const entry of tables) {
            checkAborted(signal);
            const result = await readTable(entry.tableName, entry.expectedChatId, { signal });
            truncated ||= result.truncated;
            for (const record of result.records) {
                if (seenIds.has(record.id)) continue;
                seenIds.add(record.id);
                if (!matchesTimeRange(record, fromMs, toMs)) continue;
                if (!matchesCredential(record, credentialFilter)) continue;
                records.push(record);
            }
        }
        records.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
        return { records, truncated };
    }
    async function readUsage(chatIdOrOptions, options = {}) {
        const query = chatIdOrOptions && typeof chatIdOrOptions === 'object' && !Array.isArray(chatIdOrOptions)
            ? { ...(options ?? {}), ...chatIdOrOptions }
            : { ...(options ?? {}), scope: 'chat', chatId: chatIdOrOptions };
        const scope = query.scope ?? 'chat';
        const { chatId, credentialId, ids, from, to, signal } = query;
        checkAborted(signal);
        if (scope !== 'chat' && scope !== 'credential') {
            const error = new TypeError('Unsupported usage query scope.');
            error.code = 'INVALID_USAGE_QUERY';
            throw error;
        }
        const { fromMs, toMs } = parseTimeRange(from, to);
        if (scope === 'credential') {
            if (ids !== undefined && ids !== null) {
                throw new TypeError('Usage record IDs are only supported for conversation queries.');
            }
            const credentialFilter = validateCredentialFilter(credentialId);
            const { records, truncated } = await scanAllRecords({ fromMs, toMs, credentialFilter, signal });
            return { ok: true, records, truncated };
        }
        const tableName = table(chatId);
        const byIds = Array.isArray(ids);
        let keys;
        if (byIds) {
            const seen = new Set();
            keys = [];
            for (const id of ids) {
                if (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/u.test(id)) {
                    throw new TypeError('Usage record IDs must be valid identifiers.');
                }
                if (!seen.has(id)) {
                    seen.add(id);
                    keys.push(id);
                }
            }
            if (keys.length === 0) return { ok: true, records: [], truncated: false };
            await flush();
        } else {
            if (ids !== undefined && ids !== null) {
                throw new TypeError('Usage record IDs must be an array.');
            }
            await flush();
            keys = await listKeys({ namespace: NS, table: tableName });
            if (!Array.isArray(keys)) throw new TypeError('Invalid TauriTavern usage key list.');
        }
        const records = [];
        let truncated = false;
        let cursor = 0;
        async function worker() {
            while (cursor < keys.length) {
                checkAborted(signal);
                const key = keys[cursor++];
                const value = await readRecord(tableName, key, chatId);
                if (value) {
                    if (matchesTimeRange(value, fromMs, toMs)) records.push(value);
                } else if (!byIds) {
                    truncated = true;
                }
            }
        }
        await Promise.all(Array.from({ length: Math.min(8, keys.length) }, worker));
        records.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
        return { ok: true, records, truncated };
    }
    async function readUsageCatalog({ from, to, signal } = {}) {
        checkAborted(signal);
        const { fromMs, toMs } = parseTimeRange(from, to);
        const { records } = await scanAllRecords({ fromMs, toMs, signal });
        const conversationMap = new Map();
        const credentialMap = new Map();
        for (const record of records) {
            const createdAt = typeof record.createdAt === 'string' ? record.createdAt : '';
            if (typeof record.chatId === 'string' && record.chatId) {
                let conv = conversationMap.get(record.chatId);
                if (!conv) {
                    conv = { chatId: record.chatId, requestCount: 0, lastCreatedAt: createdAt };
                    conversationMap.set(record.chatId, conv);
                }
                conv.requestCount += 1;
                if (createdAt && (!conv.lastCreatedAt || createdAt > conv.lastCreatedAt)) conv.lastCreatedAt = createdAt;
            }
            const credId = typeof record.credentialId === 'string' && record.credentialId
                ? record.credentialId : UNASSIGNED_CREDENTIAL_ID;
            let cred = credentialMap.get(credId);
            if (!cred) {
                cred = {
                    credentialId: credId,
                    credentialLabel: null,
                    source: null,
                    requestCount: 0,
                    lastCreatedAt: createdAt,
                };
                credentialMap.set(credId, cred);
            }
            cred.requestCount += 1;
            if (typeof record.credentialLabel === 'string' && record.credentialLabel) cred.credentialLabel = record.credentialLabel;
            if (typeof record.source === 'string' && record.source) cred.source = record.source;
            if (createdAt && (!cred.lastCreatedAt || createdAt > cred.lastCreatedAt)) cred.lastCreatedAt = createdAt;
        }
        const conversations = [...conversationMap.values()].sort((a, b) =>
            String(b.lastCreatedAt ?? '').localeCompare(String(a.lastCreatedAt ?? ''))
            || a.chatId.localeCompare(b.chatId));
        const credentials = [...credentialMap.values()].sort((a, b) =>
            String(b.lastCreatedAt ?? '').localeCompare(String(a.lastCreatedAt ?? ''))
            || a.credentialId.localeCompare(b.credentialId));
        return { ok: true, conversations, credentials };
    }
    async function readSecretCatalog({ signal } = {}) {
        if (typeof fetchImpl !== 'function') return { ok: true, legacy: false, entries: [] };
        try {
            let headers = {};
            try { headers = getRequestHeaders?.() ?? {}; } catch { headers = {}; }
            const response = await fetchImpl('/api/secrets/read', {
                method: 'POST',
                headers: { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' },
                body: '{}',
                cache: 'no-store',
                ...(signal ? { signal } : {}),
            });
            if (!response || !response.ok) return { ok: true, legacy: false, entries: [] };
            const data = await response.json();
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                return { ok: true, legacy: false, entries: [] };
            }
            let legacy = false;
            const entries = [];
            for (const secretKey of SECRET_CATALOG_KEYS) {
                const bucket = data[secretKey];
                if (bucket === true) {
                    legacy = true;
                    continue;
                }
                if (!Array.isArray(bucket)) continue;
                for (const item of bucket) {
                    if (!item || typeof item !== 'object') continue;
                    const id = typeof item.id === 'string' ? item.id.trim() : '';
                    if (!id) continue;
                    entries.push({
                        credentialId: `secret:${secretKey}:${id}`,
                        secretKey,
                        secretId: id,
                        label: String(item.label ?? ''),
                        maskedValue: String(item.value ?? ''),
                        active: Boolean(item.active),
                    });
                }
            }
            return { ok: true, legacy, entries };
        } catch {
            return { ok: true, legacy: false, entries: [] };
        }
    }
    function destroy() { destroyed = true; recordCache.clear(); for (const cleanup of activeCleanups) cleanup(); activeCleanups.clear(); }
    return { observeResponse, recordFailure, readUsage, readUsageCatalog, readSecretCatalog, flush, destroy };
}
