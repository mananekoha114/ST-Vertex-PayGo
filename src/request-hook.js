/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import {
    AI_STUDIO_SOURCE,
    CACHE_CONTROL,
    isGoogleSource,
    isVertexMultiRegion,
    PROTOCOL_VERSION,
    serverSupportsCacheControl,
    serverSupportsVertexMultiRegion,
    VERTEX_SOURCE,
} from './constants.js';
import { getSafeErrorContext } from './client-logger.js';
import { supportsCacheControlModel } from './gemini4-models.js';
import { hasUnsupportedGemini4Prefill } from './gemini4-request.js';
import { createLocalizer, localizeError, localizeSupport, localizeValidation } from './i18n.js';
import { requiresPlugin, validatePluginState } from './state-machine.js';

export function createEphemeralSecret() {
    if (globalThis.crypto?.randomUUID) {
        return `blocked-${globalThis.crypto.randomUUID()}`;
    }
    return `blocked-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export class PayGoRequestError extends Error {
    constructor(message, code = 'PAYGO_REQUEST_BLOCKED', options) {
        super(message, options);
        this.name = 'PayGoRequestError';
        this.code = code;
    }
}

export function installFailureSink(generateData, _origin, secretFactory = createEphemeralSecret) {
    // These assignments are the final safety net and must happen before any
    // operation that can throw. Node fetch rejects this private scheme without
    // opening a network connection.
    try {
        generateData.reverse_proxy = 'vertex-paygo-blocked://request';
    } catch {
        // SillyTavern currently emits a mutable plain object. Never propagate a
        // surprising setter/proxy failure into its error-swallowing event bus.
    }
    try {
        generateData.proxy_password = 'blocked';
    } catch {
        // See comment above.
    }

    try {
        delete generateData.base_url;
    } catch {
        // See comment above.
    }

    // Never point this fallback at the ST HTTP server: its global CSRF gate
    // would hide the preparation error behind an unauthenticated backend POST.
    try {
        generateData.proxy_password = String(secretFactory()) || 'blocked';
    } catch {
        // Keep the default non-empty credential.
    }
    return generateData;
}

function pickNonEmptyString(...candidates) {
    for (const candidate of candidates) {
        if (candidate === undefined || candidate === null) continue;
        const text = String(candidate).trim();
        if (text) return text;
    }
    return '';
}

/** The Vertex region a request uses: its own, else the saved connection's, else the host default. */
export function resolveVertexRegion(generateData, vertexDefaults = undefined) {
    return pickNonEmptyString(generateData?.vertexai_region, vertexDefaults?.vertexai_region, 'us-central1').toLowerCase();
}

export function buildPreparePayload(generateData, state, upstreamProxy = generateData, vertexDefaults = undefined) {
    const source = generateData.chat_completion_source === AI_STUDIO_SOURCE ? AI_STUDIO_SOURCE : VERTEX_SOURCE;
    const expressProjectId = generateData.vertexai_express_project_id !== undefined
        ? String(generateData.vertexai_express_project_id ?? '').trim()
        : String(vertexDefaults?.vertexai_express_project_id ?? '').trim();
    const reverseProxy = String(upstreamProxy?.reverse_proxy ?? '').trim();
    const baseUrl = String(upstreamProxy?.base_url ?? '').trim();
    return {
        protocolVersion: PROTOCOL_VERSION,
        chat_completion_source: source,
        model: String(generateData.model ?? '').trim(),
        stream: Boolean(generateData.stream),
        ...(reverseProxy ? {
            reverse_proxy: reverseProxy,
            proxy_password: String(upstreamProxy.proxy_password ?? ''),
        } : baseUrl ? {
            base_url: baseUrl,
        } : {}),
        ...(generateData.secret_id ? { secret_id: generateData.secret_id } : {}),
        ...(source === VERTEX_SOURCE ? {
            vertexai_auth_mode: pickNonEmptyString(generateData.vertexai_auth_mode, vertexDefaults?.vertexai_auth_mode, 'express').toLowerCase(),
            vertexai_region: resolveVertexRegion(generateData, vertexDefaults),
            vertexai_express_project_id: expressProjectId,
        } : {}),
        tier: state.tier,
        paygoOnly: source === VERTEX_SOURCE && state.paygoOnly,
        ...(state.cacheControl === CACHE_CONTROL.OFF ? { cacheControl: CACHE_CONTROL.OFF } : {}),
    };
}

export function applyPreparedProxy(generateData, prepared) {
    generateData.reverse_proxy = prepared.proxyUrl;
    generateData.proxy_password = prepared.proxySecret;
    delete generateData.base_url;
    return generateData;
}

function recordClientEvent(logger, level, event, context = {}) {
    try {
        logger?.event?.(level, event, context);
    } catch {
        // Diagnostics must never affect the fail-closed request hook.
    }
}

function buildSafeRequestLogContext(generateData, state, requestId, effectiveRegion = undefined) {
    return {
        requestId,
        provider: generateData?.chat_completion_source,
        model: String(generateData?.model ?? '').trim(),
        region: generateData?.chat_completion_source === VERTEX_SOURCE
            ? String(effectiveRegion ?? generateData?.vertexai_region ?? '').trim().toLowerCase() : undefined,
        tier: state?.tier,
        paygoOnly: generateData?.chat_completion_source === VERTEX_SOURCE && state?.paygoOnly,
        ...(state?.cacheControl ? { cacheControl: state.cacheControl } : {}),
        stream: Boolean(generateData?.stream),
    };
}

export function createRequestHook({
    stateProvider,
    serverClient,
    origin = globalThis.location?.origin,
    notifyError = () => {},
    notifyWarning = () => {},
    logger = console,
    secretFactory = createEphemeralSecret,
    localize = createLocalizer(),
    usageProvider = () => ({}),
    vertexDefaultsProvider = () => undefined,
    requestOptionsProvider = () => undefined,
}) {
    if (typeof stateProvider !== 'function') {
        throw new TypeError('stateProvider must be a function.');
    }

    const shownWarningKeys = new Set();

    return async function onChatCompletionSettingsReady(generateData) {
        const source = generateData?.chat_completion_source;
        if (!isGoogleSource(source)) {
            return;
        }

        const state = stateProvider(generateData);
        if (!requiresPlugin(state, source, generateData.model)) {
            return;
        }

        const opts = requestOptionsProvider(generateData);
        const background = opts?.background === true;
        const signal = opts?.signal;
        const vertexDefaults = source === VERTEX_SOURCE ? vertexDefaultsProvider(generateData) : undefined;
        const effectiveRegion = source === VERTEX_SOURCE
            ? pickNonEmptyString(generateData.vertexai_region, vertexDefaults?.vertexai_region)
            : undefined;
        const existingReverseProxy = String(generateData.reverse_proxy ?? '').trim();
        const existingBaseUrl = String(generateData.base_url ?? '').trim();
        const effectiveAuthMode = source === VERTEX_SOURCE && !existingReverseProxy && !existingBaseUrl && !generateData.secret_id
            ? pickNonEmptyString(generateData.vertexai_auth_mode, vertexDefaults?.vertexai_auth_mode, 'express').toLowerCase()
            : undefined;
        const upstreamProxy = {
            reverse_proxy: existingReverseProxy,
            proxy_password: generateData.proxy_password,
            base_url: existingBaseUrl,
        };
        const requestId = logger?.createRequestId?.();
        const startedAt = Date.now();
        const logContext = buildSafeRequestLogContext(generateData, state, requestId, effectiveRegion);

        // EventEmitter.emit catches listener errors. Install the failure sink
        // before validation or I/O so no exceptional path can fall back to a
        // credentialed native Vertex request.
        installFailureSink(generateData, origin, secretFactory);
        recordClientEvent(logger, 'info', 'request.prepare_started', {
            ...logContext,
            phase: 'started',
        });

        try {
            const validation = validatePluginState({
                state,
                source,
                model: generateData.model,
                region: effectiveRegion,
                authMode: effectiveAuthMode,
            });
            if (!validation.ok) {
                throw new PayGoRequestError(localizeValidation(localize, validation, state), validation.code);
            }
            if (hasUnsupportedGemini4Prefill(generateData)) {
                throw new PayGoRequestError(
                    localize('vertex_paygo.gemini4.prefill_unsupported'),
                    'GEMINI4_PREFILL_UNSUPPORTED',
                );
            }
            if (validation.warning) {
                const warningKey = `${source}:${validation.support?.level ?? 'warning'}:${String(generateData.model ?? '').trim().toLowerCase()}`;
                if (!shownWarningKeys.has(warningKey)) {
                    if (!background) {
                        shownWarningKeys.add(warningKey);
                        notifyWarning(localizeSupport(localize, validation.support, state.tier));
                    }
                    recordClientEvent(logger, 'warn', 'request.support_unverified', {
                        ...logContext,
                        phase: 'warning',
                        supportLevel: validation.support?.level,
                    });
                }
            }

            const usage = usageProvider(generateData, validation.state);
            const payload = {
                ...buildPreparePayload(generateData, validation.state, upstreamProxy, vertexDefaults),
                ...usage,
            };
            signal?.throwIfAborted?.();
            const prepared = signal
                ? await serverClient.prepare(payload, { signal })
                : await serverClient.prepare(payload);
            if (payload.chat_completion_source === VERTEX_SOURCE && !payload.reverse_proxy && !payload.base_url
                && isVertexMultiRegion(payload.vertexai_region)
                && !serverSupportsVertexMultiRegion(prepared, payload.vertexai_region)) {
                throw new PayGoRequestError(
                    localize('vertex_paygo.multi_region.server_upgrade', { region: payload.vertexai_region }),
                    'MULTI_REGION_SERVER_UPGRADE_REQUIRED',
                );
            }
            if (payload.cacheControl === CACHE_CONTROL.OFF
                && supportsCacheControlModel(payload.model)
                && !serverSupportsCacheControl(prepared)) {
                throw new PayGoRequestError(
                    localize('vertex_paygo.cache_control.server_upgrade'),
                    'CACHE_CONTROL_SERVER_UPGRADE_REQUIRED',
                );
            }
            applyPreparedProxy(generateData, prepared);
            if (!background && usage.usageChatId && !prepared.usageId) {
                notifyWarning(localize('vertex_paygo.costs.recording_unavailable'));
            }
            recordClientEvent(logger, 'info', 'request.prepare_succeeded', {
                ...logContext,
                phase: 'succeeded',
                durationMs: Date.now() - startedAt,
            });
            return prepared;
        } catch (error) {
            const aborted = Boolean(signal?.aborted) || error?.name === 'AbortError';
            if (aborted) {
                const failure = error?.name === 'AbortError'
                    ? error
                    : new DOMException('The operation was aborted.', 'AbortError');
                recordClientEvent(logger, 'info', 'request.prepare_aborted', {
                    ...logContext,
                    phase: 'aborted',
                    durationMs: Date.now() - startedAt,
                });
                throw failure;
            }
            const failure = error instanceof Error ? error : new PayGoRequestError(String(error), undefined, { cause: error });
            const blocked = failure instanceof PayGoRequestError;
            // UI and diagnostics must not replace the original failure.
            if (!background) {
                try {
                    notifyError(blocked ? failure.message : localize('vertex_paygo.hook.request_blocked', {
                        message: localizeError(localize, failure),
                    }));
                } catch { /* Preserve the request error. */ }
            }
            recordClientEvent(logger, blocked ? 'warn' : 'error', blocked ? 'request.blocked' : 'request.prepare_failed', {
                ...logContext,
                phase: blocked ? 'blocked' : 'failed',
                durationMs: Date.now() - startedAt,
                ...getSafeErrorContext(failure),
            });
            try { logger.error('[Vertex PayGo] Request blocked before generation.', failure); }
            catch { /* Preserve the request error. */ }
            throw failure;
        }
    };
}
