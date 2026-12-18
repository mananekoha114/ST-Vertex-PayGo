/* Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. https://mozilla.org/MPL/2.0/ */

import { CACHE_CONTROL, DEFAULT_STATE, EXTENSION_ID, isGoogleSource, VERTEX_SOURCE } from './constants.js';
import { createRequestHook, installFailureSink, resolveVertexRegion } from './request-hook.js';
import { normalizeState, requiresPlugin } from './state-machine.js';
import { enrichGemini4ModelList, getGemini4RequestTarget, isNativeGemini4Request, localizeGemini4Response } from './gemini4-request.js';
import { serverSupportsNativeGemini4, supportsCacheControlModel } from './gemini4-models.js';
import { createGemini4SignatureTracker } from './gemini4-signatures.js';
import { createGemini4ReasoningTracker } from './gemini4-reasoning.js';

export const REQUEST_STATE_KEY = '__vertexPayGoRequestState';
const REQUEST_STATE = REQUEST_STATE_KEY;
const GENERATE_PATH = '/api/backends/chat-completions/generate';

// Carry state on each request, rather than in shared mutable state: background
// profile requests may overlap each other and normal chat requests.
function markRequest(data, state, origin, protect = true) {
    const marked = { ...data, [REQUEST_STATE]: { state: normalizeState(state) } };
    if (protect && isGoogleSource(data.chat_completion_source) && requiresPlugin(state, data.chat_completion_source, data.model)) {
        marked[REQUEST_STATE].originalReverseProxy = data.reverse_proxy;
        marked[REQUEST_STATE].originalProxyPassword = data.proxy_password;
        marked[REQUEST_STATE].originalBaseUrl = data.base_url;
        installFailureSink(marked, origin);
        marked[REQUEST_STATE].sink = marked.reverse_proxy;
    }
    return marked;
}

function presetState(context, name) {
    if (!name) return DEFAULT_STATE;
    const preset = context.getPresetManager?.('openai')?.getCompletionPresetByName?.(name);
    // A missing named preset cannot safely be interpreted as Standard.
    if (!preset) throw new Error(`[Vertex PayGo] Cannot resolve request preset: ${name}`);
    return preset.extensions?.[EXTENSION_ID] ?? DEFAULT_STATE;
}

export function installRequestTransport({ context, stateProvider, target = globalThis, captureUsageContext = () => null,
    getUsagePrice = () => null, messageCosts, onPrepared, ...hookOptions }) {
    const origin = hookOptions.origin ?? target.location?.origin;
    const originalFetch = target.fetch;
    if (typeof originalFetch !== 'function') throw new TypeError('fetch is required.');
    const requestStates = new WeakMap();
    const requestUsage = new WeakMap();
    const requestOptions = new WeakMap();
    const getHostContext = () => target.SillyTavern?.getContext?.() ?? context;
    const signatures = createGemini4SignatureTracker({ context,
        getContext: getHostContext });
    const reasoning = createGemini4ReasoningTracker({ context,
        getContext: getHostContext });
    // Presentation/telemetry must never prevent a generation or change its route.
    const observe = (method, ...args) => {
        try { return messageCosts?.[method]?.(...args); }
        catch (error) { console.warn('[Vertex PayGo] Message cost observation failed.', error); }
    };
    const prepareRequest = createRequestHook({
        vertexDefaultsProvider: () => getHostContext()?.chatCompletionSettings,
        requestOptionsProvider: data => requestOptions.get(data),
        ...hookOptions,
        origin,
        usageProvider: data => requestUsage.get(data) ?? {},
        stateProvider: data => requestStates.get(data),
    });

    const onSettingsReady = data => {
        if (!isGoogleSource(data?.chat_completion_source)) return;
        const background = data[REQUEST_STATE]?.background === true;
        if (background) return;
        const marked = markRequest(data, stateProvider(), origin);
        Object.assign(data, marked);
        if (marked[REQUEST_STATE]?.sink) delete data.base_url;
        data[REQUEST_STATE].usageChatId = captureUsageContext();
        data[REQUEST_STATE].background = background;
        data[REQUEST_STATE].messageCostToken = background ? null
            : observe('capture', data, data[REQUEST_STATE].usageChatId) ?? null;
    };

    target.fetch = async function payGoFetch(input, init) {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, origin);
        const method = init?.method ?? input?.method ?? 'GET';
        if (url.origin === origin && url.pathname === '/api/backends/chat-completions/status'
            && method.toUpperCase() === 'POST') {
            const body = init?.body ?? (typeof input?.clone === 'function' ? await input.clone().text() : undefined);
            let google = false;
            try { google = isGoogleSource(JSON.parse(body).chat_completion_source); } catch { /* Keep host validation. */ }
            const response = await originalFetch.call(this, input, init);
            return google ? enrichGemini4ModelList(response) : response;
        }
        if (url.origin !== origin || url.pathname !== GENERATE_PATH || method.toUpperCase() !== 'POST') {
            return originalFetch.call(this, input, init);
        }
        const signal = init?.signal ?? input?.signal;
        signal?.throwIfAborted();
        // Capture before async Request body/preset/credential work: switching
        // chats while a request is in flight must never move its charge.
        const fallbackChatId = captureUsageContext();
        const rawBody = init?.body ?? (typeof input?.clone === 'function' ? await input.clone().text() : undefined);
        // Host generation requests use JSON strings; reject unexpected formats
        // instead of silently letting a paid request bypass preparation.
        if (typeof rawBody !== 'string') throw new TypeError('[Vertex PayGo] Expected a JSON generation request.');
        const data = JSON.parse(rawBody);
        const metadata = data[REQUEST_STATE];
        if (!metadata && !isGoogleSource(data.chat_completion_source)) {
            return originalFetch.call(this, input, init);
        }
        delete data[REQUEST_STATE];
        const isExtensionInternal = data.type === 'extension_internal';
        const state = metadata?.state ?? (data.extensions?.[EXTENSION_ID]
            ? normalizeState(data.extensions[EXTENSION_ID])
            : isExtensionInternal ? DEFAULT_STATE : stateProvider());
        const background = Boolean(metadata?.background || isExtensionInternal);
        if (metadata?.sink && data.reverse_proxy === metadata.sink) {
            data.reverse_proxy = metadata.originalReverseProxy ?? '';
            data.proxy_password = metadata.originalProxyPassword ?? '';
            if (metadata.originalBaseUrl !== undefined) {
                data.base_url = metadata.originalBaseUrl;
            } else {
                delete data.base_url;
            }
        }
        requestStates.set(data, state);
        requestOptions.set(data, { background, ...(signal ? { signal } : {}) });
        const usageChatId = metadata && Object.hasOwn(metadata, 'usageChatId')
            ? metadata.usageChatId : fallbackChatId;
        const usageOrigin = background
            ? (usageChatId ? 'chat-background' : 'background')
            : (usageChatId ? 'chat' : 'background');
        requestUsage.set(data, {
            ...(usageChatId ? { usageChatId } : {}),
            usageOrigin,
            // Price the endpoint the prepare payload will target.
            usagePrice: getUsagePrice(data, state, data.chat_completion_source === VERTEX_SOURCE
                ? { region: resolveVertexRegion(data, getHostContext()?.chatCompletionSettings) } : {}),
        });
        const costToken = metadata?.messageCostToken;
        const isGemini4 = isNativeGemini4Request(data);
        const signatureToken = isGemini4 ? signatures.capture(data, background) : null;
        const reasoningToken = isGemini4 ? reasoning.capture(data, background) : null;
        let requestTarget = input;
        let nativeGemini4 = false;
        try {
            const prepared = await prepareRequest(data);
            if (isNativeGemini4Request(data)) {
                if (!serverSupportsNativeGemini4(prepared, data.model)) {
                    const message = hookOptions.localize?.('vertex_paygo.gemini4.server_upgrade')
                        ?? 'Gemini 4 compatibility requires the updated server plugin. Update the server plugin and restart SillyTavern.';
                    throw Object.assign(new Error(message), { code: 'GEMINI4_SERVER_UPGRADE_REQUIRED' });
                }
                data.native_gemini_api_version = prepared.nativeGeminiApiVersion;
                requestTarget = getGemini4RequestTarget(input, origin);
                nativeGemini4 = true;
            }
            if (prepared) {
                try {
                    const effectiveCacheControl = state.cacheControl === CACHE_CONTROL.OFF && supportsCacheControlModel(data.model)
                        ? CACHE_CONTROL.OFF
                        : CACHE_CONTROL.DEFAULT;
                    onPrepared?.(Object.freeze({
                        usageId: prepared.usageId ?? null,
                        usageChatId: usageChatId ?? null,
                        source: data.chat_completion_source,
                        model: data.model,
                        tier: state.tier,
                        paygoOnly: Boolean(state.paygoOnly),
                        cacheControl: effectiveCacheControl,
                        stream: Boolean(data.stream),
                        nativeGemini4,
                        nativeGeminiApiVersion: nativeGemini4 ? prepared.nativeGeminiApiVersion : null,
                        background,
                    }));
                } catch (err) {
                    console.warn('[Vertex PayGo] Prepare observer failed.', err);
                }
            }
            if (costToken) observe('prepared', costToken, prepared?.usageId, {
                chatId: usageChatId, model: data.model, source: data.chat_completion_source,
                tier: state.tier, stream: Boolean(data.stream), price: requestUsage.get(data).usagePrice,
                ...(state.cacheControl === CACHE_CONTROL.OFF && supportsCacheControlModel(data.model) ? { cacheControl: CACHE_CONTROL.OFF } : {}),
            });
        } catch (error) {
            if (costToken) observe('failed', costToken);
            throw error;
        } finally {
            requestStates.delete(data);
            requestUsage.delete(data);
            requestOptions.delete(data);
        }
        try {
            signal?.throwIfAborted();
            if (costToken) observe('started', costToken);
            let response = await originalFetch.call(this, requestTarget, { ...init, body: JSON.stringify(data) });
            if (signatureToken) {
                try { await signatures.observe(signatureToken, response); }
                catch (error) { console.warn('[Vertex PayGo] Could not preserve the native Gemini signature.', error); }
            }
            if (reasoningToken && response?.ok) {
                try { reasoning.arm(reasoningToken, response); }
                catch (error) { console.warn('[Vertex PayGo] Could not arm Gemini 4 reasoning compatibility.', error); }
            }
            if (nativeGemini4) response = await localizeGemini4Response(response, hookOptions.localize);
            return costToken ? observe('response', costToken, response, signal) ?? response : response;
        } catch (error) {
            if (costToken) observe('failed', costToken);
            throw error;
        }
    };

    const service = context.ChatCompletionService;
    if (service) {
        const processRequest = service.processRequest;
        const sendRequest = service.sendRequest;
        service.processRequest = async function (data, options = {}, ...args) {
            if (data.chat_completion_source && !isGoogleSource(data.chat_completion_source)) {
                return processRequest.call(this, data, options, ...args);
            }
            const marked = data[REQUEST_STATE] ? data : markRequest(data,
                // A sink here would override a proxy inherited from the preset
                // before the host merges it. This API propagates errors itself.
                presetState(context, options.presetName), origin, false);
            marked[REQUEST_STATE].background = true;
            marked[REQUEST_STATE].messageCostToken = null;
            if (!Object.hasOwn(marked[REQUEST_STATE], 'usageChatId')) {
                marked[REQUEST_STATE].usageChatId = captureUsageContext();
            }
            return processRequest.call(this, marked, options, ...args);
        };
        service.sendRequest = async function (data, ...args) {
            if (!isGoogleSource(data.chat_completion_source)) return sendRequest.call(this, data, ...args);
            const marked = data[REQUEST_STATE] ? data : markRequest(data,
                data.extensions?.[EXTENSION_ID] ?? DEFAULT_STATE, origin);
            marked[REQUEST_STATE].background = true;
            marked[REQUEST_STATE].messageCostToken = null;
            if (!Object.hasOwn(marked[REQUEST_STATE], 'usageChatId')) {
                marked[REQUEST_STATE].usageChatId = captureUsageContext();
            }
            return sendRequest.call(this, marked, ...args);
        };
    }

    const manager = context.ConnectionManagerRequestService;
    if (manager) {
        const sendRequest = manager.sendRequest;
        manager.sendRequest = async function (profileId, prompt, maxTokens, custom = {}, overridePayload = {}) {
            const profile = this.getProfile(profileId);
            if (profile?.mode !== 'cc' || !isGoogleSource(profile.api)) {
                return sendRequest.call(this, profileId, prompt, maxTokens, custom, overridePayload);
            }
            const state = profile?.[EXTENSION_ID] ?? presetState(context,
                custom.includePreset === false ? undefined : profile?.preset);
            // The host adds provider/model before merging overridePayload. Do
            // not insert a sink here: validation must see its final proxy too.
            return sendRequest.call(this, profileId, prompt, maxTokens, custom, {
                ...overridePayload, [REQUEST_STATE]: { state: normalizeState(state), usageChatId: captureUsageContext(), background: true },
            });
        };
    }
    return onSettingsReady;
}
