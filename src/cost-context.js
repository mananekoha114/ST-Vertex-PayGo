/* Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. https://mozilla.org/MPL/2.0/ */

import { getGoogleCalendarDate } from './constants.js';
import { lookupPrice, normalizePrice, priceKey, regionalPriceKey } from './cost-model.js';
import { getActivePricing } from './model-policy.js';
import { normalizeMessageCostPlacement, normalizeMessageCostRecentCount } from './message-cost-settings.js';

const SETTINGS_KEY = 'vertex-paygo-costs';

export function createConversationId(cryptoImpl = globalThis.crypto) {
    if (typeof cryptoImpl?.randomUUID === 'function') return cryptoImpl.randomUUID();
    // LAN HTTP pages do not expose randomUUID, while getRandomValues remains
    // available. This ID is a correlation key, never an authorization token.
    if (typeof cryptoImpl?.getRandomValues === 'function') {
        const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
        return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    }
    return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function identity(context) {
    const chat = context.getCurrentChatId?.() ?? context.chatId;
    if (typeof chat !== 'string' || !chat) return null;
    const owner = context.groupId != null && context.groupId !== ''
        ? ['group', String(context.groupId)]
        : ['character', context.characters?.[context.characterId]?.avatar];
    if (!owner[1]) return null;
    return JSON.stringify([...owner, chat.replace(/\.jsonl$/i, '')]);
}

function parseKey(key) {
    try {
        const parsed = JSON.parse(key);
        return Array.isArray(parsed) && parsed.length === 3
            ? { source: parsed[0], model: parsed[1], tier: parsed[2] } : null;
    } catch {
        return null;
    }
}

// Account settings survive browser reloads and server restarts. Chat names stay
// in local ST settings; only random conversation IDs are sent to the usage API.
export function createCostContext({ getContext, idFactory = createConversationId, getPricing = getActivePricing, now = Date.now }) {
    function settings(context = getContext()) {
        const root = context.extensionSettings;
        if (!root) throw new Error('SillyTavern extension settings are unavailable.');
        const value = root[SETTINGS_KEY] ??= { conversations: {}, prices: {} };
        value.conversations ??= {};
        value.prices ??= {};
        return value;
    }

    function getChatId() {
        const context = getContext();
        const key = identity(context);
        return key ? settings(context).conversations[key] ?? null : null;
    }

    function listConversations() {
        const context = getContext();
        const conversations = settings(context).conversations;
        const currentKey = identity(context);
        const currentChatId = currentKey ? conversations[currentKey] ?? null : null;
        const characters = Array.isArray(context.characters)
            ? context.characters
            : Object.values(context.characters ?? {});
        const groups = Array.isArray(context.groups)
            ? context.groups
            : Object.values(context.groups ?? {});
        const result = [];
        for (const [key, chatId] of Object.entries(conversations)) {
            if (typeof chatId !== 'string' || !chatId) continue;
            let parsed;
            try {
                parsed = JSON.parse(key);
            } catch {
                continue;
            }
            if (!Array.isArray(parsed) || parsed.length !== 3) continue;
            const [ownerType, rawOwnerId, rawChatName] = parsed;
            if (ownerType !== 'character' && ownerType !== 'group') continue;
            const ownerId = rawOwnerId == null ? '' : String(rawOwnerId);
            const chatName = rawChatName == null ? '' : String(rawChatName);
            if (!ownerId) continue;
            let ownerName = ownerId;
            if (ownerType === 'character') {
                const character = characters.find(c => c?.avatar === ownerId);
                ownerName = character?.name || ownerId;
            } else {
                const group = groups.find(g => g?.id != null && String(g.id) === String(ownerId));
                ownerName = group?.name || ownerId;
            }
            result.push({
                chatId,
                ownerType,
                ownerId,
                ownerName,
                chatName,
                isCurrent: chatId === currentChatId,
            });
        }
        return result;
    }

    function getMessageCostPlacement() {
        return normalizeMessageCostPlacement(settings().messageCostPlacement);
    }

    function setMessageCostPlacement(value) {
        const context = getContext();
        settings(context).messageCostPlacement = normalizeMessageCostPlacement(value);
        context.saveSettingsDebounced();
    }

    function getMessageCostRecentCount() {
        return normalizeMessageCostRecentCount(settings().messageCostRecentCount);
    }

    function setMessageCostRecentCount(value) {
        const context = getContext();
        settings(context).messageCostRecentCount = normalizeMessageCostRecentCount(value);
        context.saveSettingsDebounced();
    }

    function captureUsageContext() {
        const context = getContext();
        const key = identity(context);
        if (!key) return null;
        const config = settings(context);
        if (!config.conversations[key]) {
            config.conversations[key] = idFactory();
            context.saveSettingsDebounced();
        }
        return config.conversations[key];
    }

    function buildRegionalPrice(entry) {
        if (!entry?.regional) return null;
        return normalizePrice({
            ...entry.regional,
            ...(entry.regionalCacheWriteInput !== undefined ? {
                cacheWriteInput: entry.regionalCacheWriteInput,
                ...(entry.cacheWriteEffectiveFrom ? { cacheWriteEffectiveFrom: entry.cacheWriteEffectiveFrom } : {}),
                ...(entry.cacheWriteMinTokens !== undefined ? { cacheWriteMinTokens: entry.cacheWriteMinTokens } : {}),
            } : {}),
        });
    }

    function catalogPrices() {
        const catalog = getPricing();
        const today = getGoogleCalendarDate(now()) ?? new Date(now()).toISOString().slice(0, 10);
        const entries = catalog.entries.filter(entry => !entry.validUntil || today <= entry.validUntil);
        return { catalog, entries };
    }

    // Catalog rates are keyed by source/model/tier, plus a regional key for
    // Vertex non-global endpoints. Manual rates have no region: they replace
    // both, so a user's own price applies to every endpoint.
    function getPrices() {
        const prices = {};
        for (const entry of catalogPrices().entries) {
            prices[priceKey(entry)] = normalizePrice(entry);
            const regional = buildRegionalPrice(entry);
            if (regional) prices[regionalPriceKey(entry)] = regional;
        }
        for (const [key, value] of Object.entries(settings().prices)) {
            const rate = normalizePrice(value);
            if (!rate) continue;
            prices[key] = rate;
            const parsed = parseKey(key);
            if (parsed) delete prices[regionalPriceKey(parsed)];
        }
        return prices;
    }

    function getPriceInfo(key) {
        if (normalizePrice(settings().prices[priceKey(key)])) return { source: 'manual' };
        const { catalog, entries } = catalogPrices();
        const entry = entries.find(entry => priceKey(entry) === priceKey(key));
        const regional = buildRegionalPrice(entry);
        return entry ? {
            source: 'catalog',
            updatedAt: catalog.updatedAt,
            validUntil: entry.validUntil,
            ...(entry.cacheWriteInput !== undefined ? { cacheWriteInput: entry.cacheWriteInput } : {}),
            ...(entry.cacheWriteEffectiveFrom ? { cacheWriteEffectiveFrom: entry.cacheWriteEffectiveFrom } : {}),
            ...(entry.cacheWriteMinTokens !== undefined ? { cacheWriteMinTokens: entry.cacheWriteMinTokens } : {}),
            ...(regional ? { regional } : {}),
            sourceUrl: entry.sourceUrl,
        } : { source: 'missing', updatedAt: catalog.updatedAt };
    }
    function setPrices(prices) {
        const validated = {};
        for (const [key, value] of Object.entries(prices)) {
            const rate = normalizePrice(value);
            if (!rate) throw new TypeError('Invalid token price.');
            validated[key] = rate;
        }
        const context = getContext();
        settings(context).prices = validated;
        context.saveSettingsDebounced();
    }

    function setPrice(key, price) {
        setPrices({ ...settings().prices, [priceKey(key)]: price });
    }

    function resetPrice(key) {
        const prices = { ...settings().prices };
        delete prices[priceKey(key)];
        setPrices(prices);
    }

    // The caller passes the region it validated, since background requests
    // can omit vertexai_region and inherit the saved connection instead.
    function getUsagePrice(data, state, { region = data.vertexai_region } = {}) {
        return normalizePrice(lookupPrice(getPrices(), {
            source: data.chat_completion_source, model: data.model, tier: state.tier, region,
        }));
    }

    function renamed({ avatarId, groupId, oldFileName, newFileName } = {}) {
        if (!oldFileName || !newFileName) return;
        const owner = groupId != null && groupId !== '' ? ['group', String(groupId)] : ['character', avatarId];
        if (!owner[1]) return;
        const context = getContext();
        const map = settings(context).conversations;
        const oldKey = JSON.stringify([...owner, oldFileName.replace(/\.jsonl$/i, '')]);
        const newKey = JSON.stringify([...owner, newFileName.replace(/\.jsonl$/i, '')]);
        if (map[oldKey]) {
            map[newKey] = map[oldKey];
            delete map[oldKey];
            context.saveSettingsDebounced();
        }
    }
    const context = getContext();
    if (context.eventTypes?.CHAT_RENAMED) context.eventSource?.on(context.eventTypes.CHAT_RENAMED, renamed);

    return { getChatId, listConversations, captureUsageContext, getPrices, setPrices, setPrice, resetPrice, getPriceInfo, getUsagePrice,
        getMessageCostPlacement, setMessageCostPlacement, getMessageCostRecentCount, setMessageCostRecentCount,
        destroy() { context.eventSource?.removeListener?.(context.eventTypes?.CHAT_RENAMED, renamed); } };
}
