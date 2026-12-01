/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { createClientLogger, getSafeErrorContext } from './src/client-logger.js';
import { CLIENT_VERSION, PROTOCOL_VERSION } from './src/constants.js';
import { createLocalizer } from './src/i18n.js';
import {
    MODEL_POLICY_REFRESH_INTERVAL_MS,
    refreshModelPolicyFromGitHub,
    restoreCachedModelPolicy,
} from './src/model-policy-updater.js';
import { installRequestTransport } from './src/request-transport.js';
import { createServerClient } from './src/server-client.js';
import { createPayGoUi } from './src/ui.js';
import { createOpenAiBridgeUi } from './src/openai-bridge-ui.js';
import { createCostContext } from './src/cost-context.js';
import { createCostUi } from './src/cost-ui.js';
import { createMessageCosts, getMessageCost } from './src/message-costs.js';
import { createMessageCostUi } from './src/message-cost-ui.js';
import { isTauriTavern, showTauriTavernNotice } from './src/tauritavern.js';
import { installGemini4HostCompatibility } from './src/gemini4-host.js';
import { createPublicApi, installPublicApi } from './src/public-api.js';

let initialized = false;
let controller = null;
let modelPolicyRefreshTimer = null;
let clientLogger = null;
let costUi = null;
let costContext = null;
let messageCosts = null;
let messageCostUi = null;
let openAiBridgeUi = null;
let gemini4Host = null;
let publicApi = null;
let uninstallPublicApi = null;

globalThis.vertexPayGoGemini4GenerateInterceptor = chat => gemini4Host?.captureMessages(chat);

function notify(kind, message) {
    const toaster = globalThis.toastr?.[kind];
    if (typeof toaster === 'function') {
        toaster.call(globalThis.toastr, message, 'Vertex AI PayGo', { preventDuplicates: true, timeOut: 10_000 });
    } else {
        console[kind === 'error' ? 'error' : 'warn'](`[Vertex PayGo] ${message}`);
    }
}

async function waitForVertexControls(timeoutMs = 10_000, localize = createLocalizer()) {
    if (document.getElementById('vertexai_region') && document.getElementById('model_vertexai_select')) {
        return;
    }

    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            observer.disconnect();
            reject(new Error(localize('vertex_paygo.error.controls_timeout')));
        }, timeoutMs);
        const observer = new MutationObserver(() => {
            if (document.getElementById('vertexai_region') && document.getElementById('model_vertexai_select')) {
                clearTimeout(timeout);
                observer.disconnect();
                resolve();
            }
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    });
}

export async function init() {
    if (initialized) return;
    initialized = true;

    let resetFetchBridge = null;
    try {
        if (isTauriTavern()) {
            try {
                const { initTauriTavern } = await import('./src/tauri-runtime.js');
                controller = await initTauriTavern({
                    notifyError: message => notify('error', message),
                    notifyWarning: message => notify('warning', message),
                });
            } catch (error) {
                if (error?.code !== 'TAURI_CAPABILITIES_UNAVAILABLE') throw error;
                let context;
                try { context = globalThis.SillyTavern?.getContext?.(); } catch { /* Use native fallback dialog. */ }
                void showTauriTavernNotice({ context }).catch(error =>
                    console.error('[Vertex PayGo] Could not display the compatibility notice.', error));
            }
            return;
        }
        const baseFetch = typeof globalThis.fetch === 'function'
            ? globalThis.fetch.bind(globalThis)
            : null;
        let activeFetch = baseFetch;
        if (baseFetch) {
            globalThis.fetch = function vertexPayGoFetchBridge(input, init) {
                return activeFetch.call(this, input, init);
            };
            resetFetchBridge = () => {
                activeFetch = baseFetch;
            };
        }
        const context = globalThis.SillyTavern?.getContext?.();
        const localize = createLocalizer(
            typeof context?.translate === 'function'
                ? (fallback, key) => context.translate(fallback, key)
                : undefined,
        );
        if (!context) {
            throw new Error(localize('vertex_paygo.error.context_unavailable'));
        }
        const serverClient = createServerClient({
            fetchImpl: baseFetch ?? globalThis.fetch?.bind(globalThis),
            getRequestHeaders: context.getRequestHeaders,
        });
        clientLogger = createClientLogger({
            sendEntry: entry => serverClient.writeClientLog(entry),
            clientVersion: CLIENT_VERSION,
            protocolVersion: PROTOCOL_VERSION,
            deliveryEnabled: false,
        });
        clientLogger.event('info', 'extension.init_started', { phase: 'started' });

        const restoredPolicy = restoreCachedModelPolicy({ logger: clientLogger });
        clientLogger.event('info', 'policy.restore_completed', {
            phase: restoredPolicy.applied
                ? (restoredPolicy.changed ? 'cache_changed' : 'cache_unchanged')
                : 'bundled',
            ...getSafeErrorContext(restoredPolicy.error),
        });
        await waitForVertexControls(10_000, localize);
        gemini4Host = await installGemini4HostCompatibility({ context });

        costContext = createCostContext({ getContext: () => globalThis.SillyTavern.getContext() });
        controller = createPayGoUi({
            context,
            serverClient,
            notifyError: message => notify('error', message),
            notifyWarning: message => notify('warning', message),
            logger: clientLogger,
            localize,
            getMessageCostRecentCount: costContext.getMessageCostRecentCount,
            setMessageCostRecentCount(value) {
                costContext.setMessageCostRecentCount(value);
                messageCostUi?.render();
            },
            getMessageCostPlacement: costContext.getMessageCostPlacement,
            setMessageCostPlacement(value) {
                costContext.setMessageCostPlacement(value);
                messageCostUi?.render();
            },
        });
        openAiBridgeUi = createOpenAiBridgeUi({ context, serverClient, localize });

        messageCostUi = createMessageCostUi({
            getContext: () => globalThis.SillyTavern.getContext(),
            getMessageCost,
            getPrices: costContext.getPrices,
            getPlacement: costContext.getMessageCostPlacement,
            getRecentCount: costContext.getMessageCostRecentCount,
            localize,
            onOpen: () => void messageCosts?.refresh({ retry: true }),
        });
        messageCosts = createMessageCosts({
            getContext: () => globalThis.SillyTavern.getContext(),
            getChatId: costContext.getChatId,
            serverClient,
            onChange: () => messageCostUi.render(),
        });
        messageCostUi.render();
        costUi = createCostUi({
            context,
            serverClient,
            getChatId: costContext.getChatId,
            listConversations: costContext.listConversations,
            getPrices: costContext.getPrices,
            getPriceInfo: costContext.getPriceInfo,
            setPrice: costContext.setPrice,
            resetPrice: costContext.resetPrice,
            refreshCatalog: () => refreshModelPolicy(),
            getCurrentPricingKey: () => {
                const current = globalThis.SillyTavern.getContext();
                return {
                    source: current.chatCompletionSettings?.chat_completion_source,
                    model: current.getChatCompletionModel?.(),
                    tier: controller.getState().tier,
                };
            },
        });

        publicApi = createPublicApi({
            mode: 'server',
            getState: controller.getState,
            serverClient,
            usageReader: serverClient,
            messageCosts,
            getVertexDefaults: () => globalThis.SillyTavern?.getContext?.()?.chatCompletionSettings ?? context.chatCompletionSettings,
            captureUsageContext: costContext.captureUsageContext,
            getUsagePrice: costContext.getUsagePrice,
            localize,
        });

        const transportTarget = baseFetch
            ? { location: globalThis.location, fetch: baseFetch, SillyTavern: globalThis.SillyTavern }
            : globalThis;
        const requestHook = installRequestTransport({
            context,
            stateProvider: controller.getState,
            serverClient,
            origin: globalThis.location.origin,
            target: transportTarget,
            notifyError: message => notify('error', message),
            notifyWarning: message => notify('warning', message),
            logger: clientLogger,
            localize,
            captureUsageContext: costContext.captureUsageContext,
            getUsagePrice: costContext.getUsagePrice,
            messageCosts,
            onPrepared: publicApi.emitPrepared,
        });
        if (baseFetch) {
            activeFetch = transportTarget.fetch;
        }

        const eventName = context.eventTypes.CHAT_COMPLETION_SETTINGS_READY;
        if (typeof context.eventSource.makeLast === 'function') {
            context.eventSource.makeLast(eventName, requestHook);
        } else {
            context.eventSource.on(eventName, requestHook);
        }

        uninstallPublicApi = installPublicApi(globalThis, publicApi.api);

        const refreshModelPolicy = async () => {
            clientLogger?.event('info', 'policy.refresh_started', { phase: 'started' });
            try {
                const result = await refreshModelPolicyFromGitHub({ logger: clientLogger });
                if (result.changed) controller?.onModelPolicyChanged();
                clientLogger?.event(result.applied ? 'info' : 'warn', result.applied
                    ? 'policy.refresh_completed'
                    : 'policy.refresh_failed', {
                    phase: result.applied ? (result.changed ? 'changed' : 'unchanged') : 'failed',
                    ...getSafeErrorContext(result.error),
                });
                return result;
            } catch (error) {
                clientLogger?.event('error', 'policy.refresh_failed', {
                    phase: 'failed',
                    ...getSafeErrorContext(error),
                });
                console.warn('[Vertex PayGo] Could not apply the refreshed model policy.', error);
                return { applied: false, error };
            }
        };
        void refreshModelPolicy();
        modelPolicyRefreshTimer ??= setInterval(refreshModelPolicy, MODEL_POLICY_REFRESH_INTERVAL_MS);
        clientLogger.event('info', 'extension.init_ready', { phase: 'ready' });
    } catch (error) {
        resetFetchBridge?.();
        uninstallPublicApi?.();
        uninstallPublicApi = null;
        publicApi?.destroy();
        publicApi = null;
        gemini4Host?.cleanup();
        gemini4Host = null;
        messageCosts?.destroy();
        openAiBridgeUi?.destroy();
        openAiBridgeUi = null;
        messageCostUi?.destroy();
        costUi?.destroy();
        costContext?.destroy();
        initialized = false;
        if (modelPolicyRefreshTimer !== null) {
            clearInterval(modelPolicyRefreshTimer);
            modelPolicyRefreshTimer = null;
        }
        clientLogger?.event('error', 'extension.init_failed', {
            phase: 'failed',
            ...getSafeErrorContext(error),
        });
        console.error('[Vertex PayGo] Extension initialization failed.', error);
        notify('error', error instanceof Error ? error.message : String(error));
    }
}

export function getControllerForDebug() {
    return controller;
}

export function installLegacyActivationFallback({
    documentRef = globalThis.document,
    activate = init,
    logger = console,
} = {}) {
    if (!documentRef || typeof activate !== 'function') return false;

    const run = () => {
        Promise.resolve()
            .then(activate)
            .catch(error => logger.error('[Vertex PayGo] Legacy activation fallback failed.', error));
    };

    if (documentRef.readyState === 'loading') {
        documentRef.addEventListener('DOMContentLoaded', run, { once: true });
    } else {
        run();
    }
    return true;
}

installLegacyActivationFallback();
