/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. https://mozilla.org/MPL/2.0/
 */

import {
    AI_STUDIO_SOURCE,
    CACHE_CONTROL,
    DEFAULT_STATE,
    EXTENSION_ID,
    VERTEX_SOURCE,
    isGoogleSource,
} from './constants.js';
import { supportsCacheControlModel } from './gemini4-models.js';
import { requiresPlugin, validatePluginState, normalizeState } from './state-machine.js';
import { resolveVertexRegion } from './request-hook.js';
import {
    applyTauriParameters,
    hasExplicitTauriState,
    hasTauriParameterSnapshot,
    readTauriState,
} from './tauri-parameters.js';

const GENERATE_PATH = '/api/backends/chat-completions/generate';
const REQUEST_STATE = '__vertexPayGoTauriRequestState';
const MODEL_TARGET_KIND = 'tauritavern.modelTarget';
const SECRET_KEYS = Object.freeze({
    [AI_STUDIO_SOURCE]: 'api_key_makersuite',
    vertexaiExpress: 'api_key_vertexai',
    vertexaiFull: 'vertexai_service_account_json',
});
const GOOGLE_SOURCE_ALIASES = Object.freeze({
    vertexai: VERTEX_SOURCE,
    'vertex-ai': VERTEX_SOURCE,
    'vertex ai': VERTEX_SOURCE,
    makersuite: AI_STUDIO_SOURCE,
    google: AI_STUDIO_SOURCE,
    gemini: AI_STUDIO_SOURCE,
});

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function sanitizeCredentialLabel(value, forbiddenSecrets = []) {
    if (typeof value !== 'string') return null;
    const cleaned = value.replace(/[\x00-\x1F\x7F]+/gu, ' ').trim();
    if (!cleaned) return null;
    if (/AIza[0-9A-Za-z_-]{20,}/u.test(cleaned)
        || /-----BEGIN[\sA-Z]*PRIVATE KEY-----/iu.test(cleaned)
        || /"private_key"\s*:/iu.test(cleaned)) {
        return null;
    }
    for (const secret of forbiddenSecrets) {
        if (typeof secret === 'string' && secret.trim().length >= 4 && cleaned.includes(secret.trim())) {
            return null;
        }
    }
    return cleaned.slice(0, 120);
}

function normalizeProxyCredential(rawUrl, forbiddenSecrets = []) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
    try {
        const url = new URL(rawUrl.trim());
        const normalizedPath = url.pathname.replace(/\/+$/u, '');
        const normalized = `${url.origin}${normalizedPath}`;
        const labelRaw = `${url.host}${normalizedPath && normalizedPath !== '/' ? normalizedPath : ''}`;
        return {
            credentialId: `proxy:${normalized.slice(0, 200)}`,
            credentialLabel: sanitizeCredentialLabel(labelRaw, forbiddenSecrets),
            priority: 1,
        };
    } catch {
        return null;
    }
}

function resolveAuthMode(source, data, profile, vertexDefaults) {
    if (source !== VERTEX_SOURCE) return undefined;
    const raw = data?.vertexai_auth_mode
        ?? profile?.vertexai_auth_mode
        ?? profile?.['vertexai-auth-mode']
        ?? vertexDefaults?.vertexai_auth_mode;
    return raw !== undefined && String(raw).trim() !== ''
        ? String(raw).trim().toLowerCase()
        : undefined;
}

function secretKeyFor(source, authMode) {
    if (source === AI_STUDIO_SOURCE) return SECRET_KEYS[AI_STUDIO_SOURCE];
    if (source === VERTEX_SOURCE) return authMode === 'full' ? SECRET_KEYS.vertexaiFull : SECRET_KEYS.vertexaiExpress;
    return null;
}

function normalizeTargetSource(value) {
    return GOOGLE_SOURCE_ALIASES[String(value ?? '').trim().toLowerCase()] ?? '';
}

function activeConnectionProfile(context, source, explicitProfile) {
    if (isRecord(explicitProfile)) return explicitProfile;
    const cm = context?.extensionSettings?.connectionManager;
    const selectedId = nonEmptyString(cm?.selectedProfile);
    if (!selectedId || !Array.isArray(cm?.profiles)) return null;
    return cm.profiles.find(item => isRecord(item)
        && String(item.id ?? '').trim() === selectedId
        && (!item.mode || item.mode === 'cc')
        && profileSource(item) === source) ?? null;
}

function matchModelTarget(context, data, profile, source, model, region) {
    if (profile?.kind === MODEL_TARGET_KIND && nonEmptyString(profile.id)) {
        return profile;
    }
    const cm = context?.extensionSettings?.connectionManager;
    const targets = Array.isArray(cm?.modelTargets) ? cm.modelTargets : [];
    const supported = targets.filter(target => isRecord(target)
        && (!target.kind || target.kind === MODEL_TARGET_KIND)
        && (!target.mode || target.mode === 'cc')
        && normalizeTargetSource(target.api) === source
        && nonEmptyString(target.id));
    if (supported.length === 0) return null;
    const explicitId = [
        data?.modelTargetId, data?.model_target_id, data?.connectionId, data?.connection_id,
        profile?.id, cm?.selectedProfile,
    ].map(nonEmptyString).find(Boolean);
    if (explicitId) {
        const byId = supported.find(target => String(target.id).trim() === explicitId);
        if (byId) return byId;
    }
    const cleanModel = nonEmptyString(model);
    if (!cleanModel) return null;
    const cleanRegion = typeof region === 'string' ? region.trim().toLowerCase() : '';
    const matches = supported.filter(target => {
        if (String(target.model ?? '').trim() !== cleanModel) return false;
        if (source === VERTEX_SOURCE && cleanRegion && nonEmptyString(target['api-url'])) {
            return String(target['api-url']).trim().toLowerCase() === cleanRegion;
        }
        return true;
    });
    return matches.length === 1 ? matches[0] : null;
}

function resolveCredentialMeta({ data, profile: explicitProfile, context, source, model, region, vertexDefaults }) {
    const profile = activeConnectionProfile(context, source, explicitProfile);
    const forbiddenSecrets = [
        data?.proxy_password,
        profile?.proxy_password,
        profile?.['proxy-password'],
    ].filter(value => typeof value === 'string' && value.trim());

    const rawProxy = nonEmptyString(data?.reverse_proxy)
        ?? nonEmptyString(profile?.reverse_proxy)
        ?? nonEmptyString(profile?.reverseProxy)
        ?? nonEmptyString(profile?.['reverse-proxy']);
    if (rawProxy) {
        const proxyMeta = normalizeProxyCredential(rawProxy, forbiddenSecrets);
        if (proxyMeta) return proxyMeta;
    }

    const authMode = resolveAuthMode(source, data, profile, vertexDefaults);
    const secretKey = secretKeyFor(source, authMode);
    const secretEntries = secretKey && Array.isArray(context?.secret_state?.[secretKey])
        ? context.secret_state[secretKey]
        : null;

    const explicitSecretId = nonEmptyString(data?.secret_id)
        ?? nonEmptyString(profile?.['secret-id'])
        ?? nonEmptyString(profile?.secret_id);
    if (explicitSecretId && secretKey) {
        const matched = secretEntries?.find(entry => isRecord(entry)
            && typeof entry.id === 'string' && entry.id.trim() === explicitSecretId);
        const label = sanitizeCredentialLabel(matched?.label, forbiddenSecrets)
            ?? sanitizeCredentialLabel(profile?.name, forbiddenSecrets);
        return {
            credentialId: `secret:${secretKey}:${explicitSecretId.slice(0, 128)}`,
            credentialLabel: label,
            priority: 2,
        };
    }

    if (secretEntries && secretKey) {
        const activeEntry = secretEntries.find(entry => entry?.active && typeof entry.id === 'string' && entry.id.trim());
        if (activeEntry) {
            return {
                credentialId: `secret:${secretKey}:${activeEntry.id.trim().slice(0, 128)}`,
                credentialLabel: sanitizeCredentialLabel(activeEntry.label, forbiddenSecrets),
                priority: 3,
            };
        }
    }

    const target = matchModelTarget(context, data, profile, source, model, region);
    if (target) {
        const targetId = String(target.id).trim();
        const targetName = nonEmptyString(target.name) ?? nonEmptyString(target.model) ?? targetId;
        return {
            credentialId: `target:${targetId.slice(0, 180)}`,
            credentialLabel: sanitizeCredentialLabel(`Agent · ${targetName}`, forbiddenSecrets),
            priority: 4,
        };
    }

    const profileId = nonEmptyString(profile?.id);
    if (profileId) {
        return {
            credentialId: `profile:${profileId.slice(0, 180)}`,
            credentialLabel: sanitizeCredentialLabel(profile.name ?? profileId, forbiddenSecrets),
            priority: 4,
        };
    }

    return {
        credentialId: `default:${source}:${authMode || 'default'}`,
        credentialLabel: null,
        priority: 5,
    };
}

function sourceOf(data) {
    return String(data?.chat_completion_source ?? data?.source ?? data?.provider ?? '').trim().toLowerCase();
}

function modelOf(data) {
    return data?.model ?? data?.model_name ?? data?.modelName;
}

function sourceIsGoogle(data) {
    return isGoogleSource(sourceOf(data));
}

function safeCall(fn, ...args) {
    if (typeof fn !== 'function') return undefined;
    try {
        return fn(...args);
    } catch {
        return undefined;
    }
}

// Vertex requests are priced in the region validation checked: the request's
// own region, else the host default.
function usagePriceFor(getUsagePrice, data, state, vertexDefaults = undefined) {
    return sourceOf(data) === VERTEX_SOURCE
        ? safeCall(getUsagePrice, data, state, { region: resolveVertexRegion(data, vertexDefaults) })
        : safeCall(getUsagePrice, data, state);
}

function makeRequestId(target = globalThis) {
    try {
        if (typeof target.crypto?.randomUUID === 'function') return target.crypto.randomUUID();
        if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
    } catch {
        // Fall through to an opaque local identifier.
    }
    return `tauri-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function signalAbort(signal) {
    if (!signal) return;
    if (typeof signal.throwIfAborted === 'function') {
        signal.throwIfAborted();
    } else if (signal.aborted) {
        const error = new Error('The operation was aborted.');
        error.name = 'AbortError';
        throw error;
    }
}

function requestUrl(input, init, origin) {
    const raw = typeof input === 'string' || input instanceof URL ? input : input?.url;
    if (!raw) return null;
    try {
        return new URL(raw, origin || 'http://tauri-paygo.invalid');
    } catch {
        return null;
    }
}

function isGenerationRequest(input, init, origin) {
    const url = requestUrl(input, init, origin);
    if (!url || url.pathname !== GENERATE_PATH) return false;
    const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
    if (method !== 'POST') return false;
    if (!origin) {
        // Relative URLs are local requests.  Absolute URLs are only accepted
        // when their origin is explicitly the host origin below.
        const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
        return !/^[a-z][a-z\d+.-]*:/i.test(raw);
    }
    try {
        return url.origin === new URL(origin).origin;
    } catch {
        return false;
    }
}

async function readRequestBody(input, init) {
    if (init && Object.hasOwn(init, 'body')) {
        if (typeof init.body === 'string') return init.body;
        if (init.body === null || init.body === undefined) return undefined;
        // URLSearchParams/FormData/Blob bodies cannot represent the host JSON
        // generate payload.  Reject rather than sending an unadapted request.
        throw new TypeError('[Vertex PayGo] Tauri generation requests require a JSON body.');
    }
    if (typeof input?.clone === 'function') return input.clone().text();
    return undefined;
}

function extensionState(data) {
    const direct = data?.extensions?.[EXTENSION_ID] ?? data?.[EXTENSION_ID];
    return isRecord(direct) ? direct : null;
}

function nativeState(data, yaml) {
    // Presence of any native custom/include field is authoritative, including
    // an all-empty snapshot emitted for Standard.  Checking only managed
    // values would let a legacy extension state resurrect after the user
    // selected Standard in native settings.
    if (!hasTauriParameterSnapshot(data, { yaml })) return null;
    return readTauriState(data, { yaml });
}

function presetCandidate(context, name) {
    if (!name) return null;
    if (typeof context?.getPresetManager !== 'function') {
        const error = new Error(`[Vertex PayGo] Cannot resolve request preset: ${name}`);
        error.code = 'TAURI_PRESET_UNAVAILABLE';
        throw error;
    }
    try {
        const manager = context.getPresetManager('openai');
        const preset = manager?.getCompletionPresetByName?.(name);
        if (!preset) {
            const error = new Error(`[Vertex PayGo] Cannot resolve request preset: ${name}`);
            error.code = 'TAURI_PRESET_NOT_FOUND';
            throw error;
        }
        return preset;
    } catch (error) {
        if (error?.code === 'TAURI_PRESET_NOT_FOUND' || error?.code === 'TAURI_PRESET_UNAVAILABLE') throw error;
        const wrapped = new Error(`[Vertex PayGo] Cannot resolve request preset: ${name}`, { cause: error });
        wrapped.code = 'TAURI_PRESET_RESOLUTION_FAILED';
        throw wrapped;
    }
}

function presetState(context, name, yaml) {
    const preset = presetCandidate(context, name);
    if (!preset) return null;
    const fromNative = nativeState(presetParameterData(preset), yaml);
    if (fromNative) return fromNative;
    const fromLegacy = extensionState(preset);
    return fromLegacy ? normalizeState(fromLegacy) : null;
}

function ownFirst(object, names) {
    if (!isRecord(object)) return undefined;
    for (const name of names) {
        if (Object.hasOwn(object, name)) return object[name];
    }
    return undefined;
}

/**
 * TauriTavern stores preset Additional Parameters by source.  Keep the
 * preset object itself intact for the host, but expose the selected source's
 * persistent entry in the request-shaped fields consumed by the parameter
 * adapter.  Empty strings are meaningful: they are the saved Standard
 * snapshot and must not fall through to the old extension state.
 */
function presetParameterData(preset) {
    if (!isRecord(preset)) return preset;
    const stores = preset.additional_parameters_by_source;
    if (!isRecord(stores)) return preset;
    const requested = String(preset.chat_completion_source ?? preset.source ?? preset.api ?? '').trim();
    const sourceKey = Object.keys(stores).find(key => key.toLowerCase() === requested.toLowerCase());
    if (sourceKey === undefined || !isRecord(stores[sourceKey])) return preset;
    const entry = stores[sourceKey];
    const output = { ...preset };
    const mappings = [
        [['include_body', 'custom_include_body', 'customIncludeBody'], 'custom_include_body'],
        [['exclude_body', 'custom_exclude_body', 'customExcludeBody'], 'custom_exclude_body'],
        [['include_headers', 'custom_include_headers', 'customIncludeHeaders'], 'custom_include_headers'],
    ];
    for (const [names, target] of mappings) {
        const value = ownFirst(entry, names);
        if (value !== undefined || names.some(name => Object.hasOwn(entry, name))) output[target] = value;
    }
    if (!output.chat_completion_source && requested) output.chat_completion_source = requested.toLowerCase();
    return output;
}

function profileSource(profile, fallback) {
    return String(profile?.api ?? profile?.chat_completion_source ?? profile?.source ?? fallback ?? '')
        .trim().toLowerCase();
}

function profilePayload(profile) {
    if (!isRecord(profile)) return null;
    const hints = isRecord(profile.adapterHints) ? profile.adapterHints : {};
    const output = {
        ...profile,
        chat_completion_source: profileSource(profile),
    };
    const mappings = [
        ['custom_include_headers', 'customIncludeHeaders'],
        ['custom_include_body', 'customIncludeBody'],
        ['custom_exclude_body', 'customExcludeBody'],
    ];
    for (const [field, hint] of mappings) {
        if (Object.hasOwn(profile, field) && profile[field] !== undefined) output[field] = profile[field];
        else if (Object.hasOwn(hints, hint)) output[field] = hints[hint];
        else delete output[field];
    }
    if (!Object.hasOwn(output, 'vertexai_region')
        && output.chat_completion_source === VERTEX_SOURCE
        && !profile.exclude?.includes('api-url')
        && typeof profile['api-url'] === 'string'
        && profile['api-url'].trim()) {
        output.vertexai_region = profile['api-url'];
    }
    return output;
}

function stateFromData({ data, context, yaml, presetName, fallback = true, stateProvider }) {
    if (isRecord(data?.[REQUEST_STATE]?.state)) return normalizeState(data[REQUEST_STATE].state);
    // Resolve a named preset even when the request already contains native
    // parameters.  A missing preset must never silently fall back to the
    // foreground state or accidentally send another preset's request.
    const fromPreset = presetName ? presetState(context, presetName, yaml) : null;
    const fromNative = hasTauriParameterSnapshot(data, { yaml }) ? nativeState(data, yaml) : null;
    if (fromNative) return fromNative;

    const fromLegacy = extensionState(data);
    if (fromLegacy) return normalizeState(fromLegacy);

    if (fromPreset) return fromPreset;

    if (fallback) {
        const supplied = safeCall(stateProvider, data);
        if (supplied) return normalizeState(supplied);
    }
    return { ...DEFAULT_STATE };
}

function metadataFor({ data, state, target, context, profile, background: suppliedBackground,
    captureUsageContext, getUsagePrice, startedAt,
    existing, chatId: suppliedChatId, price: suppliedPrice, vertexDefaults }) {
    const source = sourceOf(data);
    const model = modelOf(data);
    const shouldObserve = isGoogleSource(source) && requiresPlugin(state, source, model);
    if (!shouldObserve) return null;
    const prior = isRecord(existing) ? existing : null;
    const region = source === VERTEX_SOURCE ? resolveVertexRegion(data, vertexDefaults) : undefined;
    // A request's conversation and price are snapshots.  In particular,
    // preserve an explicit null chat ID: filling it from the current chat at
    // the final fetch boundary would misattribute delayed background work.
    const chatId = suppliedChatId !== undefined
        ? suppliedChatId
        : Object.hasOwn(prior ?? {}, 'chatId')
            ? prior.chatId
            : safeCall(captureUsageContext, data, state);
    const resolvedChatId = chatId ?? null;
    const effectiveBackground = suppliedBackground ?? (prior?.background === true);
    const requestOrigin = effectiveBackground
        ? (resolvedChatId ? 'chat-background' : 'background')
        : (resolvedChatId ? 'chat' : 'background');
    const resolvedCredential = resolveCredentialMeta({
        data,
        profile,
        context,
        source,
        model,
        region,
        vertexDefaults,
    });
    const keepPriorCredential = Boolean(prior?.credentialId)
        && typeof prior?.credentialPriority === 'number'
        && prior.credentialPriority < 5
        && (resolvedCredential.priority > prior.credentialPriority
            || (resolvedCredential.priority === prior.credentialPriority && resolvedCredential.priority > 2));
    const credentialId = keepPriorCredential ? prior.credentialId : resolvedCredential.credentialId;
    const credentialLabel = keepPriorCredential ? (prior.credentialLabel ?? null) : resolvedCredential.credentialLabel;
    const credentialPriority = keepPriorCredential ? prior.credentialPriority : resolvedCredential.priority;
    const price = suppliedPrice !== undefined
        ? suppliedPrice
        : Object.hasOwn(prior ?? {}, 'price')
            ? prior.price
            : usagePriceFor(getUsagePrice, data, state, vertexDefaults);
    return {
        ...(prior ?? {}),
        id: makeRequestId(target),
        ...(prior?.id ? { id: prior.id } : {}),
        chatId: resolvedChatId,
        source,
        model,
        ...(region !== undefined ? { region } : {}),
        tier: state.tier,
        paygoOnly: source === VERTEX_SOURCE && state.paygoOnly,
        cacheControl: state.cacheControl === CACHE_CONTROL.OFF && supportsCacheControlModel(model)
            ? CACHE_CONTROL.OFF
            : CACHE_CONTROL.DEFAULT,
        stream: Boolean(data?.stream),
        price: price ?? null,
        startedAt: prior?.startedAt ?? startedAt ?? Date.now(),
        credentialId,
        credentialLabel,
        credentialPriority,
        requestOrigin,
        state: normalizeState(state),
    };
}

function markPayload(data, state, options) {
    const marked = { ...data };
    const existing = isRecord(data?.[REQUEST_STATE]) ? data[REQUEST_STATE] : null;
    const metadata = metadataFor({
        ...options,
        data: options.metadataData ?? marked,
        state,
        existing,
        ...(existing && Object.hasOwn(existing, 'chatId') ? { chatId: existing.chatId } : {}),
        ...(existing && Object.hasOwn(existing, 'price') ? { price: existing.price } : {}),
        startedAt: existing?.startedAt ?? options.startedAt,
    });
    marked[REQUEST_STATE] = {
        state: normalizeState(state),
        ...(metadata ?? {}),
    };
    return marked;
}

function replacePayload(target, prepared) {
    try {
        Object.assign(target, prepared);
        return target;
    } catch {
        return prepared;
    }
}

function validationError(validation) {
    const error = new Error(validation.message || `Tauri request rejected: ${validation.code}`);
    error.name = 'TauriRequestValidationError';
    error.code = validation.code;
    error.validation = validation;
    return error;
}

function usageMetadataPayload(metadata) {
    return {
        id: metadata.id,
        chatId: metadata.chatId ?? null,
        source: metadata.source,
        model: metadata.model,
        ...(metadata.region !== undefined ? { region: metadata.region } : {}),
        tier: metadata.tier,
        paygoOnly: metadata.paygoOnly,
        ...(metadata.cacheControl === CACHE_CONTROL.OFF ? { cacheControl: CACHE_CONTROL.OFF } : {}),
        stream: metadata.stream,
        price: metadata.price,
        startedAt: metadata.startedAt,
        credentialId: metadata.credentialId ?? null,
        credentialLabel: metadata.credentialLabel ?? null,
        requestOrigin: metadata.requestOrigin ?? (metadata.chatId ? 'chat' : 'background'),
    };
}

function callFailure(usageClient, error, metadata) {
    try {
        // createTauriUsageClient uses (metadata, error), matching its
        // observeResponse metadata shape.  Keep the guard for injected
        // clients so accounting failures never alter request semantics.
        if (metadata?.id) usageClient?.recordFailure?.(usageMetadataPayload(metadata), error);
    } catch {
        // Accounting must never change the request failure semantics.
    }
}

function callObservation(usageClient, response, metadata, signal) {
    if (typeof usageClient?.observeResponse !== 'function' || !metadata?.id) return response;
    try {
        const result = usageClient.observeResponse(response, usageMetadataPayload(metadata), { signal });
        if (result && typeof result.then === 'function') {
            void result.catch(error => callFailure(usageClient, error, metadata));
        }
        return result ?? response;
    } catch (error) {
        callFailure(usageClient, error, metadata);
        return response;
    }
}

function notifyBlocked(notifyError, localize, error) {
    try {
        if (typeof notifyError !== 'function') return;
        const message = typeof localize === 'function'
            ? localize('vertex_paygo.tauri.request_blocked', { message: error?.message ?? String(error) })
            : (error?.message ?? String(error));
        notifyError(message || error?.message || String(error));
    } catch {
        // Notifications are advisory and cannot be allowed to mask the error.
    }
}

/**
 * Install the Tauri native-parameter transport.  The return value is the
 * settings-ready listener expected by the host event bus; it also exposes
 * `destroy()` so the fetch and service wrappers can be removed on teardown.
 */
export function installTauriTransport({
    context = {},
    stateProvider = () => DEFAULT_STATE,
    target = globalThis,
    yaml,
    usageClient,
    messageCosts,
    captureUsageContext = () => null,
    getUsagePrice = () => null,
    notifyError = () => {},
    notifyWarning = () => {},
    localize = message => message,
    origin = target.location?.origin,
} = {}) {
    if (typeof target.fetch !== 'function') throw new TypeError('fetch is required.');
    const originalFetch = target.fetch;
    const wrappedServices = [];
    let destroyed = false;
    const observeCost = (method, ...args) => {
        try { return messageCosts?.[method]?.(...args); }
        catch (error) { console.warn('[Vertex PayGo] Message cost observation failed.', error); }
    };

    function stateForEvent(data) {
        // Request/preset parameters are authoritative.  The foreground state
        // is consulted only when the host emitted no native snapshot.
        if (hasTauriParameterSnapshot(data, { yaml })) {
            return stateFromData({ data, context, yaml, fallback: false, stateProvider });
        }
        return stateFromData({ data, context, yaml, fallback: true, stateProvider });
    }

    function settingsReady(data) {
        if (!isRecord(data)) return data;
        const source = sourceOf(data);
        if (!isGoogleSource(source)) return data;
        const state = stateForEvent(data);
        try {
            const prepared = applyTauriParameters(data, state, { yaml });
            replacePayload(data, prepared);
            // Mark only after successful parameter application.  A malformed
            // exclude list is rejected again at the final fetch boundary.
            const marked = markPayload(data, state, {
                target,
                context,
                captureUsageContext,
                getUsagePrice,
                vertexDefaults: context?.chatCompletionSettings,
                startedAt: Date.now(),
            });
            data[REQUEST_STATE] = marked[REQUEST_STATE];
            if (data[REQUEST_STATE].background !== true && data[REQUEST_STATE].chatId && !data[REQUEST_STATE].messageCostToken) {
                data[REQUEST_STATE].messageCostToken = observeCost('capture', data, data[REQUEST_STATE].chatId) ?? null;
            }
        } catch (error) {
            // Preserve the intended request-local state even though the event
            // bus may swallow this error.  The final fetch gate will retry the
            // policy and fail closed (for example on an exclude conflict).
            const marked = markPayload(data, state, {
                target,
                context,
                captureUsageContext,
                getUsagePrice,
                vertexDefaults: context?.chatCompletionSettings,
                startedAt: Date.now(),
            });
            data[REQUEST_STATE] = marked[REQUEST_STATE];
            if (data[REQUEST_STATE].background !== true && data[REQUEST_STATE].chatId && !data[REQUEST_STATE].messageCostToken) {
                data[REQUEST_STATE].messageCostToken = observeCost('capture', data, data[REQUEST_STATE].chatId) ?? null;
            }
            notifyBlocked(notifyError, localize, error);
        }
        return data;
    }

    const service = context.ChatCompletionService;
    if (service && typeof service.processRequest === 'function') {
        const original = service.processRequest;
        const wrapped = async function tauriProcessRequest(data, options = {}, ...args) {
            if (!isRecord(data)) return original.call(this, data, options, ...args);
            const presetName = options?.presetName ?? options?.preset ?? data?.presetName;
            // The host may add chat_completion_source only after loading the
            // named preset.  Resolve that source before the await so the
            // request gets its own chat/price snapshot at generation start.
            const preset = !sourceOf(data) && presetName ? presetCandidate(context, presetName) : null;
            const source = sourceOf(data) || sourceOf(preset);
            if (!isGoogleSource(source)) return original.call(this, data, options, ...args);
            const state = stateFromData({ data, context, yaml, presetName, fallback: true, stateProvider });
            const marked = markPayload(data, state, {
                target,
                context,
                background: true,
                captureUsageContext,
                getUsagePrice,
                vertexDefaults: context?.chatCompletionSettings,
                startedAt: Date.now(),
                metadataData: preset ? { ...preset, ...data, chat_completion_source: source } : data,
            });
            marked[REQUEST_STATE].background = true;
            marked[REQUEST_STATE].messageCostToken = null;
            return original.call(this, marked, options, ...args);
        };
        service.processRequest = wrapped;
        wrappedServices.push(() => {
            if (service.processRequest === wrapped) service.processRequest = original;
        });
    }

    if (service && typeof service.sendRequest === 'function') {
        const original = service.sendRequest;
        const wrapped = async function tauriSendRequest(data, ...args) {
            if (!isRecord(data)) return original.call(this, data, ...args);
            const source = sourceOf(data);
            if (!isGoogleSource(source)) return original.call(this, data, ...args);
            const state = stateFromData({ data, context, yaml, fallback: true, stateProvider });
            const marked = markPayload(data, state, {
                target,
                context,
                background: true,
                captureUsageContext,
                getUsagePrice,
                vertexDefaults: context?.chatCompletionSettings,
                startedAt: Date.now(),
            });
            marked[REQUEST_STATE].background = true;
            marked[REQUEST_STATE].messageCostToken = null;
            return original.call(this, marked, ...args);
        };
        service.sendRequest = wrapped;
        wrappedServices.push(() => {
            if (service.sendRequest === wrapped) service.sendRequest = original;
        });
    }

    const manager = context.ConnectionManagerRequestService;
    if (manager && typeof manager.sendRequest === 'function') {
        const original = manager.sendRequest;
        const wrapped = async function tauriConnectionRequest(profileId, prompt, maxTokens, custom = {}, overridePayload = {}, ...args) {
            const profile = safeCall(this.getProfile?.bind(this), profileId);
            const profileData = profilePayload(profile);
            const source = profileSource(profile, overridePayload?.chat_completion_source);
            if (!isGoogleSource(source)) {
                return original.call(this, profileId, prompt, maxTokens, custom, overridePayload, ...args);
            }
            const native = (hasTauriParameterSnapshot(profileData, { yaml }) ? nativeState(profileData, yaml) : null)
                || (hasTauriParameterSnapshot(overridePayload, { yaml }) ? nativeState(overridePayload, yaml) : null);
            const oldState = extensionState(profile) ?? extensionState(overridePayload);
            const presetName = custom?.includePreset === false ? undefined : profile?.preset;
            const resolvedPreset = presetName ? presetState(context, presetName, yaml) : null;
            const state = native
                ?? (oldState ? normalizeState(oldState) : resolvedPreset)
                ?? safeCall(stateProvider, { ...profileData, ...overridePayload })
                ?? { ...DEFAULT_STATE };
            const payload = { ...overridePayload };
            payload[REQUEST_STATE] = {
                state: normalizeState(state),
                background: true,
                messageCostToken: null,
                ...(metadataFor({
                    data: { ...profileData, ...payload },
                    state: normalizeState(state),
                    target,
                    context,
                    profile,
                    background: true,
                    captureUsageContext,
                    getUsagePrice,
                    vertexDefaults: context?.chatCompletionSettings,
                    startedAt: Date.now(),
                }) ?? {}),
            };
            return original.call(this, profileId, prompt, maxTokens, custom, payload, ...args);
        };
        manager.sendRequest = wrapped;
        wrappedServices.push(() => {
            if (manager.sendRequest === wrapped) manager.sendRequest = original;
        });
    }

    target.fetch = async function tauriFetch(input, init) {
        if (destroyed || !isGenerationRequest(input, init, origin)) {
            return originalFetch.call(this, input, init);
        }

        const signal = init?.signal ?? input?.signal;
        if (signal?.aborted) {
            // Never wait for a Request body that may not finish after cancellation.
            // A settings-ready token can still be recovered from an inline body.
            let abortedMetadata;
            if (typeof init?.body === 'string') {
                try { abortedMetadata = JSON.parse(init.body)?.[REQUEST_STATE]; }
                catch { /* Cancellation takes precedence over malformed JSON. */ }
            }
            if (abortedMetadata?.background !== true && abortedMetadata?.messageCostToken) {
                observeCost('failed', abortedMetadata.messageCostToken);
            }
            signalAbort(signal);
        }
        // Request.clone().text() can yield after the active chat changes.  A
        // direct fetch therefore captures its fallback conversation before
        // awaiting the body, just like the service wrappers do synchronously.
        const fallbackStartedAt = Date.now();
        const fallbackChatId = safeCall(captureUsageContext);
        const rawBody = await readRequestBody(input, init);
        if (typeof rawBody !== 'string') {
            throw new TypeError('[Vertex PayGo] Expected a JSON generation request.');
        }
        const data = JSON.parse(rawBody);
        const requestMetadata = isRecord(data[REQUEST_STATE]) ? data[REQUEST_STATE] : null;
        const costToken = requestMetadata?.background === true ? null : requestMetadata?.messageCostToken;
        const source = sourceOf(data);
        // Providers outside the Google Gemini adapters are passed through
        // byte-for-byte, including their own custom parameters.
        if (!isGoogleSource(source) && !requestMetadata) return originalFetch.call(this, input, init);
        delete data[REQUEST_STATE];

        let validationState;
        let prepared;
        let usageMetadata = requestMetadata;
        try {
            signalAbort(signal);
            const state = hasExplicitTauriState(data, { yaml })
                ? readTauriState(data, { yaml })
                : (requestMetadata?.state ? normalizeState(requestMetadata.state) : { ...DEFAULT_STATE });
            validationState = state;
            const vertexDefaults = context?.chatCompletionSettings;
            if (isGoogleSource(source)) {
                const effectiveRegion = source === VERTEX_SOURCE
                    ? resolveVertexRegion(data, vertexDefaults)
                    : undefined;
                const rawAuthMode = source === VERTEX_SOURCE && !data.reverse_proxy && !data.secret_id
                    ? (data.vertexai_auth_mode ?? vertexDefaults?.vertexai_auth_mode)
                    : undefined;
                const authMode = rawAuthMode !== undefined && String(rawAuthMode).trim() !== ''
                    ? String(rawAuthMode).trim().toLowerCase()
                    : undefined;
                const validation = validatePluginState({
                    state,
                    source,
                    model: modelOf(data),
                    region: effectiveRegion,
                    authMode,
                });
                if (!validation.ok) throw validationError(validation);
                validationState = validation.state;
                if (validation.warning) {
                    try {
                        notifyWarning(localize(validation.warning));
                    } catch {
                        // A warning cannot change the request outcome.
                    }
                }
            }
            prepared = applyTauriParameters(data, validationState, { yaml });
            signalAbort(signal);
            const preparedSource = sourceOf(prepared);
            const preparedRegion = preparedSource === VERTEX_SOURCE
                ? resolveVertexRegion(prepared, vertexDefaults)
                : undefined;
            const samePricingIdentity = requestMetadata
                && requestMetadata.source === preparedSource
                && requestMetadata.model === modelOf(prepared)
                && requestMetadata.tier === validationState.tier
                && requestMetadata.region === preparedRegion
                && Object.hasOwn(requestMetadata, 'price');
            // The request-start price is a snapshot.  Keep it when host work
            // leaves source/model/tier/region unchanged; recompute only when
            // the final payload actually changed the pricing identity.
            const finalPrice = samePricingIdentity
                ? requestMetadata.price
                : usagePriceFor(getUsagePrice, prepared, validationState, vertexDefaults);
            usageMetadata = metadataFor({
                data: prepared,
                state: validationState,
                target,
                context,
                background: requestMetadata?.background === true,
                captureUsageContext,
                getUsagePrice,
                vertexDefaults,
                existing: requestMetadata,
                chatId: requestMetadata && Object.hasOwn(requestMetadata, 'chatId')
                    ? requestMetadata.chatId : (fallbackChatId ?? null),
                price: finalPrice !== undefined ? finalPrice : (samePricingIdentity ? undefined : null),
                startedAt: requestMetadata?.startedAt ?? fallbackStartedAt,
            });
            if (costToken) observeCost('prepared', costToken, usageMetadata?.id, {
                chatId: usageMetadata?.chatId,
                model: modelOf(prepared), source: sourceOf(prepared),
                tier: validationState.tier, stream: Boolean(prepared.stream),
                price: usageMetadata?.price,
            });
            signalAbort(signal);
            if (costToken) observeCost('started', costToken);
            const response = await originalFetch.call(this, input, { ...init, body: JSON.stringify(prepared) });
            const observed = await callObservation(usageClient, response, usageMetadata, signal);
            return costToken ? observeCost('response', costToken, observed, signal) ?? observed : observed;
        } catch (error) {
            callFailure(usageClient, error, usageMetadata);
            if (costToken) observeCost('failed', costToken);
            notifyBlocked(notifyError, localize, error);
            throw error;
        }
    };

    function destroy() {
        if (destroyed) return;
        destroyed = true;
        if (target.fetch === targetFetch) target.fetch = originalFetch;
        for (const restore of wrappedServices.splice(0)) restore();
    }

    const targetFetch = target.fetch;
    settingsReady.destroy = destroy;
    settingsReady.settingsReady = settingsReady;
    settingsReady.requestStateKey = REQUEST_STATE;
    return settingsReady;
}

export { GENERATE_PATH as TAURI_GENERATE_PATH, REQUEST_STATE as TAURI_REQUEST_STATE };
