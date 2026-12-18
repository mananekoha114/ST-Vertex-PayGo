/*
 * Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0.
 */

import {
    UNASSIGNED_CREDENTIAL_ID,
    calculateCacheHitRate,
    filterRecordsByTimeRange,
    resolveTimeRange,
    summarizeByCredential,
    summarizeUsage,
} from './cost-model.js';
import { createLocalizer } from './i18n.js';
import { createPriceSettingsUi } from './price-settings-ui.js';
import { mountExtensionSettings } from './extension-settings.js';

const POLL_MS = 5_000;
const CURRENT_CONVERSATION_ID = '__current__';
const ALL_CREDENTIALS_ID = '__all__';
const TIME_PRESETS = ['all', 'today', 'last7d', 'month', 'custom'];
const ORIGIN_ORDER = ['chat', 'chat-background', 'background', 'bridge'];

const BUCKET_KEYS = {
    api_key_makersuite: 'vertex_paygo.costs.credential.bucket.api_key_makersuite',
    api_key_vertexai: 'vertex_paygo.costs.credential.bucket.api_key_vertexai',
    vertexai_service_account_json: 'vertex_paygo.costs.credential.bucket.vertexai_service_account_json',
};

const ORIGIN_KEYS = {
    chat: 'vertex_paygo.costs.credential.origin.chat',
    'chat-background': 'vertex_paygo.costs.credential.origin.chat_background',
    background: 'vertex_paygo.costs.credential.origin.background',
    bridge: 'vertex_paygo.costs.credential.origin.bridge',
};

function element(documentRef, tag, className, text) {
    const node = documentRef.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
}

function optionNode(documentRef, value, label) {
    const option = element(documentRef, 'option', '', label);
    option.value = value;
    return option;
}

function money(value) {
    return `$${Number(value).toFixed(6)}`;
}

function cacheRate(value) {
    return value == null ? '—' : `${(value * 100).toFixed(1)}%`;
}

function shortId(value) {
    const str = String(value ?? '').trim();
    if (!str) return '—';
    return str.length > 12 ? `${str.slice(0, 8)}…` : str;
}

function parseTimestamp(value) {
    const ts = Date.parse(value);
    return Number.isFinite(ts) ? ts : -Infinity;
}

function errorText(code) {
    const normalized = String(code ?? '').toUpperCase();
    if (!normalized) return '';
    if (normalized === '429' || normalized.endsWith('_429') || normalized.includes('RATE') || normalized.includes('QUOTA')) return '限流';
    if (normalized.includes('ABORT') || normalized.includes('CANCEL') || normalized === 'CLIENT_DISCONNECTED') return '连接中断';
    if (normalized.includes('COMPRESS') || normalized.includes('COMPACT')) return '压缩响应无法采集用量';
    if (normalized.includes('RESTART')) return '服务重启，用量不完整';
    if (normalized.includes('TIMEOUT')) return '等待用量超时';
    if (normalized === 'UPSTREAM_RESPONSE_STREAM_FAILED') return '响应流中断';
    if (normalized === 'USAGE_METADATA_MISSING') return '未返回用量';
    if (normalized.includes('LIMIT')) return '用量采集超出限制';
    const http = normalized.match(/HTTP_(\d{3})$/);
    if (http) return `HTTP ${http[1]}`;
    return '请求错误';
}

function statusText(record, estimate) {
    if (record?.status === 'pending') return '待生成';
    if (record?.status === 'failed') return `请求失败${errorText(record.errorCode) ? `（${errorText(record.errorCode)}）` : ''}`;
    if (record?.status === 'incomplete' && record.errorCode) {
        return errorText(record.errorCode) + (estimate.amount !== null ? '，部分估算' : '');
    }
    const reasons = {
        usage_missing: '无用量数据', usage_incomplete: '用量数据不完整',
        cache_exceeds_prompt: '用量数据无效', provisioned_throughput: '预置吞吐量无法估算',
        unsupported_modality: '非文本模态无法估算', traffic_tier_mismatch: '计费层级不匹配',
        price_missing: '未知价格，待配置', long_price_missing: '长上下文价格待配置',
        tool_use: '含工具调用，仅部分估算', request_incomplete: '用量不完整，仅部分估算',
        tauri_normalized: 'TauriTavern 用量信息可能不完整，仅部分估算',
    };
    if (estimate.reason && reasons[estimate.reason]) {
        const suffix = estimate.priceSource === 'current' && estimate.amount !== null ? '（按当前价格）' : '';
        return `${reasons[estimate.reason]}${suffix}`;
    }
    if (record?.status === 'incomplete') return '用量不完整';
    if (estimate.status === 'estimated') return estimate.priceSource === 'current' ? '估算（按当前价格）' : '估算';
    if (estimate.status === 'partial') return estimate.priceSource === 'current' ? '部分估算（按当前价格）' : '部分估算';
    if (estimate.status === 'unpriced') return '未知价格，待配置';
    return errorText(record?.errorCode) || '无法估算';
}

function choiceLabel(name, value) {
    if (name === 'source') return ({ vertexai: 'Vertex AI', makersuite: 'Google AI Studio' })[value] ?? value;
    if (name === 'tier') return ({ standard: '标准', flex: 'Flex', priority: 'Priority' })[value] ?? value;
    return value;
}

function bucketLabel(secretKey, localize) {
    return BUCKET_KEYS[secretKey] ? localize(BUCKET_KEYS[secretKey]) : String(secretKey || '');
}

function resolveRecordOrigin(record) {
    if (record?.requestOrigin && ORIGIN_KEYS[record.requestOrigin]) return record.requestOrigin;
    return record?.chatId ? 'chat' : 'background';
}

function originLabel(origin, localize) {
    return ORIGIN_KEYS[origin] ? localize(ORIGIN_KEYS[origin]) : String(origin || '');
}

function formatConversationName(item) {
    return [item?.ownerName, item?.chatName].map(value => String(value ?? '').trim()).filter(Boolean).join(' · ');
}

function formatConversationOption(item, localize) {
    const named = formatConversationName(item);
    if (named) return named;
    return localize('vertex_paygo.costs.conversation.unnamed', { id: shortId(item?.chatId) });
}

function describeCredential(credentialId, meta, secretMap, localize) {
    if (!credentialId || credentialId === UNASSIGNED_CREDENTIAL_ID) {
        return {
            displayName: localize('vertex_paygo.costs.credential.unassigned'),
            typeStatus: localize('vertex_paygo.costs.credential.status.legacy'),
        };
    }
    if (credentialId.startsWith('secret:')) {
        const rest = credentialId.slice('secret:'.length);
        const sep = rest.indexOf(':');
        const secretKey = sep >= 0 ? rest.slice(0, sep) : rest;
        const secretId = sep >= 0 ? rest.slice(sep + 1) : '';
        const bucket = bucketLabel(secretKey, localize);
        const entry = secretMap.get(credentialId);
        if (entry) {
            const isApiKey = secretKey !== 'vertexai_service_account_json';
            const maskedHint = isApiKey && entry.maskedValue ? ` (${entry.maskedValue})` : '';
            const activeBadge = entry.active ? ` ${localize('vertex_paygo.costs.credential.active_badge')}` : '';
            return {
                displayName: `${entry.label || secretId}${maskedHint} · ${bucket}${activeBadge}`,
                typeStatus: `${bucket} · ${localize(entry.active ? 'vertex_paygo.costs.credential.status.active' : 'vertex_paygo.costs.credential.status.saved')}`,
            };
        }
        const label = meta?.credentialLabel || shortId(secretId);
        return {
            displayName: `${label}${localize('vertex_paygo.costs.credential.deleted_suffix')} · ${bucket}`,
            typeStatus: `${bucket} · ${localize('vertex_paygo.costs.credential.status.deleted')}`,
        };
    }
    if (credentialId.startsWith('legacy:')) {
        const secretKey = credentialId.slice('legacy:'.length);
        const bucket = bucketLabel(secretKey, localize);
        return {
            displayName: `${bucket}${localize('vertex_paygo.costs.credential.legacy_suffix')}`,
            typeStatus: `${bucket} · ${localize('vertex_paygo.costs.credential.status.legacy')}`,
        };
    }
    if (credentialId.startsWith('proxy:')) {
        const url = credentialId.slice('proxy:'.length);
        return {
            displayName: `${localize('vertex_paygo.costs.credential.proxy_prefix')} · ${meta?.credentialLabel || url}`,
            typeStatus: localize('vertex_paygo.costs.credential.status.proxy'),
        };
    }
    if (credentialId.startsWith('target:') || credentialId.startsWith('profile:') || credentialId.startsWith('default:')) {
        const id = credentialId.slice(credentialId.indexOf(':') + 1);
        return {
            displayName: meta?.credentialLabel || id,
            typeStatus: meta?.source ? choiceLabel('source', meta.source) : localize('vertex_paygo.costs.credential.status.other'),
        };
    }
    return {
        displayName: meta?.credentialLabel || credentialId,
        typeStatus: meta?.source ? choiceLabel('source', meta.source) : localize('vertex_paygo.costs.credential.status.other'),
    };
}

function formatOriginSummary(group, localize) {
    const total = group?.summary?.requestCount ?? 0;
    if (total === 0) return '0';
    const counts = group?.originCounts ?? {};
    const parts = [];
    for (const origin of ORIGIN_ORDER) {
        const count = counts[origin] ?? 0;
        if (count > 0) parts.push(`${originLabel(origin, localize)} ${count}`);
    }
    if (parts.length === 0) return String(total);
    return localize('vertex_paygo.costs.credential.requests_breakdown', {
        total,
        breakdown: parts.join(' / '),
    });
}

function createZeroGroup(credentialId, meta = {}) {
    return {
        credentialId,
        credentialLabel: meta?.credentialLabel ?? meta?.label ?? null,
        source: meta?.source ?? (meta?.secretKey === 'api_key_makersuite' ? 'makersuite' : (meta?.secretKey ? 'vertexai' : null)),
        originCounts: { chat: 0, 'chat-background': 0, background: 0, bridge: 0 },
        summary: {
            amount: 0,
            estimatedCount: 0,
            promptTokenCount: 0,
            cachedTokenCount: 0,
            outputTokenCount: 0,
            thoughtsTokenCount: 0,
            cacheHitRate: null,
            unpricedCount: 0,
            incompleteCount: 0,
            requestCount: 0,
            details: [],
        },
        isZeroCatalogEntry: true,
    };
}

function buildRequestTable(documentRef, details, localize, { includeOrigin = false } = {}) {
    const table = element(documentRef, 'table', 'vertex-paygo-cost-table');
    const head = element(documentRef, 'thead');
    const headRow = element(documentRef, 'tr');
    const columns = includeOrigin
        ? ['时间', localize('vertex_paygo.costs.credential.col.origin'), '模型 / 层级', '状态', '输入', '缓存', localize('vertex_paygo.costs.cache_hit_rate'), '输出', '思考', '费用']
        : ['时间', '模型 / 层级', '状态', '输入', '缓存', localize('vertex_paygo.costs.cache_hit_rate'), '输出', '思考', '费用'];
    for (const title of columns) headRow.append(element(documentRef, 'th', '', title));
    head.append(headRow);
    const body = element(documentRef, 'tbody');
    for (const { record, estimate } of details.slice(-200).reverse()) {
        const row = element(documentRef, 'tr');
        const count = name => {
            const value = record.usage?.[name];
            return Number.isSafeInteger(value) && value >= 0 ? String(value) : '—';
        };
        const status = element(documentRef, 'td', '', statusText(record, estimate));
        status.title = [record.errorCode, estimate.reason].filter(Boolean).join(' / ');
        const cells = [
            element(documentRef, 'td', '', record.createdAt ? new Date(record.createdAt).toLocaleString() : '—'),
        ];
        if (includeOrigin) {
            cells.push(element(documentRef, 'td', '', originLabel(resolveRecordOrigin(record), localize)));
        }
        const promptCell = element(documentRef, 'td', '', count('promptTokenCount'));
        if (estimate.cacheWriteTokens > 0) {
            promptCell.title = `${localize('vertex_paygo.costs.cache_write')}: ${estimate.cacheWriteTokens}`;
        }
        const cacheControlTag = record.cacheControl === 'off'
            ? ` · ${localize('vertex_paygo.costs.cache_write_off')}` : '';
        cells.push(
            element(documentRef, 'td', '', `${choiceLabel('source', record.source || '')} · ${record.model || '未知模型'} / ${record.tier || '未知层级'}${cacheControlTag}`),
            status,
            promptCell,
            element(documentRef, 'td', '', count('cachedContentTokenCount')),
            element(documentRef, 'td', '', cacheRate(calculateCacheHitRate([record]))),
            element(documentRef, 'td', '', count('candidatesTokenCount')),
            element(documentRef, 'td', '', count('thoughtsTokenCount')),
            element(documentRef, 'td', '', estimate.amount === null ? '—' : money(estimate.amount)),
        );
        row.append(...cells);
        body.append(row);
    }
    table.append(head, body);
    return table;
}

export function createCostUi({
    context,
    serverClient,
    getChatId,
    listConversations,
    getCurrentPricingKey,
    getPrices = () => ({}),
    getPriceInfo = () => ({ source: 'missing' }),
    setPrice,
    resetPrice,
    refreshCatalog,
    coverageNotice = '',
    documentRef = globalThis.document,
    localize = createLocalizer((fallback, key) => context?.translate?.(fallback, key)),
}) {
    if (!documentRef?.createElement) throw new TypeError('A document implementation is required.');
    const menu = documentRef.getElementById('extensionsMenu');
    if (!menu) throw new Error('#extensionsMenu is unavailable.');

    const menuItem = element(documentRef, 'div', 'list-group-item flex-container flexGap5 interactable vertex-paygo-cost-menu');
    menuItem.setAttribute('role', 'button');
    menuItem.setAttribute('tabindex', '0');
    const icon = element(documentRef, 'i', 'fa-solid fa-coins extensionsMenuExtensionButton');
    const label = element(documentRef, 'span', '', '对话费用估算');
    menuItem.append(icon, label);
    menu.append(menuItem);

    let destroyed = false;
    let pollTimer = null;
    let activeChatId = null;
    let popup = null;
    let renderToken = 0;
    let activeView = null;
    const priceSettings = createPriceSettingsUi({
        documentRef, getCurrentPricingKey, getPrices, getPriceInfo,
        setPrice, resetPrice, refreshCatalog, onChange: async () => {
            if (!destroyed && activeView) await activeView.load();
        },
    });
    const unmountSettings = mountExtensionSettings(priceSettings.root, {
        documentRef, tab: 'pricing',
        label: localize('vertex_paygo.settings.tab.pricing'), onShow: priceSettings.syncCurrentKey,
    });

    function stopPolling() {
        if (pollTimer !== null) clearTimeout(pollTimer);
        pollTimer = null;
    }

    function buildContent(initialChatId) {
        const root = element(documentRef, 'section', 'vertex-paygo-cost');
        root.append(element(documentRef, 'h3', '', '当前对话费用估算'));

        let activeTab = 'chat';
        let selectedConversation = CURRENT_CONVERSATION_ID;
        let selectedCredential = ALL_CREDENTIALS_ID;
        let timePreset = 'all';
        let customStartDate = '';
        let customEndDate = '';
        let catalogConversations = [];
        let catalogCredentials = [];
        let secretCatalogEntries = [];
        const knownCredentialMeta = new Map();

        // Tab bar
        const tabBar = element(documentRef, 'div', 'vertex-paygo-cost-tabs');
        tabBar.setAttribute('role', 'tablist');
        tabBar.setAttribute('aria-label', localize('vertex_paygo.costs.tabs_label'));
        const chatTab = element(documentRef, 'button', 'menu_button vertex-paygo-cost-tab is-active', localize('vertex_paygo.costs.tab.chat'));
        chatTab.setAttribute('type', 'button');
        chatTab.setAttribute('role', 'tab');
        chatTab.setAttribute('aria-selected', 'true');
        chatTab.dataset.tab = 'chat';
        const credentialTab = element(documentRef, 'button', 'menu_button vertex-paygo-cost-tab', localize('vertex_paygo.costs.tab.credential'));
        credentialTab.setAttribute('type', 'button');
        credentialTab.setAttribute('role', 'tab');
        credentialTab.setAttribute('aria-selected', 'false');
        credentialTab.dataset.tab = 'credential';
        tabBar.append(chatTab, credentialTab);

        // Filter toolbar
        const toolbar = element(documentRef, 'div', 'vertex-paygo-cost-toolbar');

        // Conversation selector (Tab 1)
        const conversationControl = element(documentRef, 'label', 'vertex-paygo-cost-control');
        conversationControl.append(element(documentRef, 'span', '', localize('vertex_paygo.costs.conversation.label')));
        const conversationSelect = element(documentRef, 'select', 'text_pole vertex-paygo-cost-select');
        conversationSelect.dataset.role = 'conversation-select';
        conversationSelect.setAttribute('aria-label', localize('vertex_paygo.costs.conversation.label'));
        conversationControl.append(conversationSelect);

        // Credential selector (Tab 2)
        const credentialControl = element(documentRef, 'label', 'vertex-paygo-cost-control');
        credentialControl.hidden = true;
        credentialControl.append(element(documentRef, 'span', '', localize('vertex_paygo.costs.credential.label')));
        const credentialSelect = element(documentRef, 'select', 'text_pole vertex-paygo-cost-select');
        credentialSelect.dataset.role = 'credential-select';
        credentialSelect.setAttribute('aria-label', localize('vertex_paygo.costs.credential.label'));
        credentialControl.append(credentialSelect);

        // Time-range preset selector (shared)
        const timeControl = element(documentRef, 'label', 'vertex-paygo-cost-control');
        timeControl.append(element(documentRef, 'span', '', localize('vertex_paygo.costs.time_range.label')));
        const timeSelect = element(documentRef, 'select', 'text_pole vertex-paygo-cost-select');
        timeSelect.dataset.role = 'time-preset';
        timeSelect.setAttribute('aria-label', localize('vertex_paygo.costs.time_range.label'));
        for (const preset of TIME_PRESETS) {
            timeSelect.append(optionNode(documentRef, preset, localize(`vertex_paygo.costs.time_range.${preset}`)));
        }
        timeSelect.value = timePreset;
        timeControl.append(timeSelect);

        // Custom date controls
        const customDatesWrap = element(documentRef, 'div', 'vertex-paygo-cost-custom-dates');
        customDatesWrap.hidden = true;
        const startWrap = element(documentRef, 'label', 'vertex-paygo-cost-control');
        startWrap.append(element(documentRef, 'span', '', localize('vertex_paygo.costs.time_range.start')));
        const startDateInput = element(documentRef, 'input', 'text_pole vertex-paygo-cost-date');
        startDateInput.setAttribute('type', 'date');
        startDateInput.setAttribute('name', 'startDate');
        startDateInput.dataset.role = 'start-date';
        startWrap.append(startDateInput);
        const endWrap = element(documentRef, 'label', 'vertex-paygo-cost-control');
        endWrap.append(element(documentRef, 'span', '', localize('vertex_paygo.costs.time_range.end')));
        const endDateInput = element(documentRef, 'input', 'text_pole vertex-paygo-cost-date');
        endDateInput.setAttribute('type', 'date');
        endDateInput.setAttribute('name', 'endDate');
        endDateInput.dataset.role = 'end-date';
        endWrap.append(endDateInput);
        customDatesWrap.append(startWrap, endWrap);

        const refresh = element(documentRef, 'button', 'menu_button vertex-paygo-cost-refresh', '刷新');
        refresh.setAttribute('type', 'button');

        toolbar.append(conversationControl, credentialControl, timeControl, customDatesWrap, refresh);

        const rangeError = element(documentRef, 'p', 'vertex-paygo-cost-range-error', '');
        rangeError.hidden = true;

        const summary = element(documentRef, 'div', 'vertex-paygo-cost-summary', '正在读取用量…');
        const tableWrap = element(documentRef, 'div', 'vertex-paygo-cost-table-wrap');
        root.append(tabBar, toolbar, rangeError, summary, tableWrap);
        if (coverageNotice) root.append(element(documentRef, 'p', 'vertex-paygo-cost-coverage-notice', coverageNotice));

        function rebuildConversationOptions() {
            const merged = new Map();
            let currentMeta = null;
            const localConversations = typeof listConversations === 'function' ? (listConversations() ?? []) : [];
            for (const item of localConversations) {
                if (!item?.chatId) continue;
                const entry = {
                    chatId: item.chatId,
                    ownerType: item.ownerType ?? null,
                    ownerId: item.ownerId ?? null,
                    ownerName: item.ownerName ?? '',
                    chatName: item.chatName ?? '',
                    isCurrent: Boolean(item.isCurrent || (initialChatId && item.chatId === initialChatId)),
                    requestCount: 0,
                    lastCreatedAt: null,
                };
                if (entry.isCurrent) currentMeta = entry;
                merged.set(item.chatId, entry);
            }
            for (const item of catalogConversations) {
                if (!item?.chatId) continue;
                const existing = merged.get(item.chatId);
                if (existing) {
                    existing.requestCount = Number(item.requestCount) || existing.requestCount;
                    existing.lastCreatedAt = item.lastCreatedAt ?? existing.lastCreatedAt;
                } else {
                    const entry = {
                        chatId: item.chatId,
                        ownerName: '',
                        chatName: '',
                        isCurrent: Boolean(initialChatId && item.chatId === initialChatId),
                        requestCount: Number(item.requestCount) || 0,
                        lastCreatedAt: item.lastCreatedAt ?? null,
                    };
                    if (entry.isCurrent) currentMeta = entry;
                    merged.set(item.chatId, entry);
                }
            }
            if (selectedConversation !== CURRENT_CONVERSATION_ID && !merged.has(selectedConversation)) {
                merged.set(selectedConversation, {
                    chatId: selectedConversation,
                    ownerName: '',
                    chatName: '',
                    isCurrent: false,
                    requestCount: 0,
                    lastCreatedAt: null,
                });
            }

            const currentName = formatConversationName(currentMeta);
            const currentLabel = currentName
                ? localize('vertex_paygo.costs.conversation.current_named', { name: currentName })
                : localize('vertex_paygo.costs.conversation.current');

            const others = [...merged.values()]
                .filter(entry => !entry.isCurrent && (!initialChatId || entry.chatId !== initialChatId))
                .sort((a, b) => (
                    (parseTimestamp(b.lastCreatedAt) - parseTimestamp(a.lastCreatedAt))
                    || ((b.requestCount ?? 0) - (a.requestCount ?? 0))
                    || String(a.chatId).localeCompare(String(b.chatId))
                ));

            const options = [optionNode(documentRef, CURRENT_CONVERSATION_ID, currentLabel)];
            for (const entry of others) {
                options.push(optionNode(documentRef, entry.chatId, formatConversationOption(entry, localize)));
            }
            conversationSelect.replaceChildren(...options);
            conversationSelect.value = selectedConversation;
        }

        function rebuildCredentialOptions(secretMap, currentGroups = []) {
            for (const item of catalogCredentials) {
                if (!item?.credentialId) continue;
                const prev = knownCredentialMeta.get(item.credentialId) ?? {};
                knownCredentialMeta.set(item.credentialId, {
                    credentialId: item.credentialId,
                    credentialLabel: item.credentialLabel || prev.credentialLabel || null,
                    source: item.source || prev.source || null,
                });
            }
            for (const entry of secretCatalogEntries) {
                if (!entry?.credentialId) continue;
                const prev = knownCredentialMeta.get(entry.credentialId) ?? {};
                knownCredentialMeta.set(entry.credentialId, {
                    credentialId: entry.credentialId,
                    credentialLabel: entry.label || prev.credentialLabel || null,
                    source: prev.source || (entry.secretKey === 'api_key_makersuite' ? 'makersuite' : 'vertexai'),
                });
            }
            for (const group of currentGroups) {
                if (!group?.credentialId) continue;
                const prev = knownCredentialMeta.get(group.credentialId) ?? {};
                knownCredentialMeta.set(group.credentialId, {
                    credentialId: group.credentialId,
                    credentialLabel: group.credentialLabel || prev.credentialLabel || null,
                    source: group.source || prev.source || null,
                });
            }
            if (selectedCredential !== ALL_CREDENTIALS_ID && !knownCredentialMeta.has(selectedCredential)) {
                knownCredentialMeta.set(selectedCredential, {
                    credentialId: selectedCredential,
                    credentialLabel: null,
                    source: null,
                });
            }

            const orderedIds = [];
            const seen = new Set();
            for (const group of currentGroups) {
                if (!group?.credentialId || seen.has(group.credentialId)) continue;
                seen.add(group.credentialId);
                orderedIds.push(group.credentialId);
            }
            const remaining = [...knownCredentialMeta.keys()]
                .filter(id => !seen.has(id))
                .sort((a, b) => {
                    const activeDiff = Number(Boolean(secretMap.get(b)?.active)) - Number(Boolean(secretMap.get(a)?.active));
                    if (activeDiff !== 0) return activeDiff;
                    return a.localeCompare(b);
                });
            orderedIds.push(...remaining);

            const options = [optionNode(documentRef, ALL_CREDENTIALS_ID, localize('vertex_paygo.costs.credential.all'))];
            for (const credentialId of orderedIds) {
                const meta = knownCredentialMeta.get(credentialId);
                const info = describeCredential(credentialId, meta, secretMap, localize);
                options.push(optionNode(documentRef, credentialId, info.displayName));
            }
            credentialSelect.replaceChildren(...options);
            credentialSelect.value = selectedCredential;
        }

        function syncTabState() {
            const isChat = activeTab === 'chat';
            chatTab.className = isChat ? 'menu_button vertex-paygo-cost-tab is-active' : 'menu_button vertex-paygo-cost-tab';
            credentialTab.className = !isChat ? 'menu_button vertex-paygo-cost-tab is-active' : 'menu_button vertex-paygo-cost-tab';
            chatTab.setAttribute('aria-selected', isChat ? 'true' : 'false');
            credentialTab.setAttribute('aria-selected', !isChat ? 'true' : 'false');
            conversationControl.hidden = !isChat;
            credentialControl.hidden = isChat;
        }

        function startCatalogRefresh(token) {
            if (typeof serverClient?.readUsageCatalog !== 'function') return;
            try {
                Promise.resolve(serverClient.readUsageCatalog())
                    .then(catalog => {
                        if (token !== renderToken || destroyed || !catalog?.ok) return;
                        if (Array.isArray(catalog.conversations)) catalogConversations = catalog.conversations;
                        if (Array.isArray(catalog.credentials)) catalogCredentials = catalog.credentials;
                        rebuildConversationOptions();
                    })
                    .catch(() => {});
            } catch {
                // Best-effort catalog refresh.
            }
        }

        function buildCredentialSummaryTable(groups, secretMap) {
            const table = element(documentRef, 'table', 'vertex-paygo-cost-table vertex-paygo-cost-credential-table');
            const head = element(documentRef, 'thead');
            const headRow = element(documentRef, 'tr');
            const headers = [
                localize('vertex_paygo.costs.credential.col.credential'),
                localize('vertex_paygo.costs.credential.col.type_status'),
                localize('vertex_paygo.costs.credential.col.requests'),
                localize('vertex_paygo.costs.credential.col.input'),
                localize('vertex_paygo.costs.credential.col.cached'),
                localize('vertex_paygo.costs.cache_hit_rate'),
                localize('vertex_paygo.costs.credential.col.output_thinking'),
                localize('vertex_paygo.costs.credential.col.cost'),
            ];
            for (const title of headers) headRow.append(element(documentRef, 'th', '', title));
            head.append(headRow);
            const body = element(documentRef, 'tbody');
            for (const group of groups) {
                const info = describeCredential(group.credentialId, group, secretMap, localize);
                const isSelected = selectedCredential === group.credentialId;
                const row = element(
                    documentRef,
                    'tr',
                    isSelected ? 'vertex-paygo-cost-credential-row is-selected' : 'vertex-paygo-cost-credential-row',
                );
                row.dataset.credentialId = group.credentialId;
                row.setAttribute('tabindex', '0');
                row.setAttribute('role', 'button');

                const output = group.summary.outputTokenCount ?? 0;
                const thoughts = group.summary.thoughtsTokenCount ?? 0;
                const outputCell = element(documentRef, 'td', '', String(output + thoughts));
                if (thoughts > 0) outputCell.title = `${output} + ${thoughts}`;

                const costText = group.summary.requestCount === 0
                    ? money(0)
                    : (group.summary.estimatedCount > 0 ? money(group.summary.amount) : '—');

                row.append(
                    element(documentRef, 'td', '', info.displayName),
                    element(documentRef, 'td', '', info.typeStatus),
                    element(documentRef, 'td', '', formatOriginSummary(group, localize)),
                    element(documentRef, 'td', '', String(group.summary.promptTokenCount ?? 0)),
                    element(documentRef, 'td', '', String(group.summary.cachedTokenCount ?? 0)),
                    element(documentRef, 'td', '', cacheRate(group.summary.cacheHitRate)),
                    outputCell,
                    element(documentRef, 'td', '', costText),
                );
                const onSelect = event => {
                    if (event?.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
                    event?.preventDefault?.();
                    selectedCredential = group.credentialId;
                    credentialSelect.value = group.credentialId;
                    void load();
                };
                row.addEventListener('click', onSelect);
                row.addEventListener('keydown', onSelect);
                body.append(row);
            }
            table.append(head, body);
            return table;
        }

        rebuildConversationOptions();
        rebuildCredentialOptions(new Map(), []);
        syncTabState();

        async function load() {
            const range = resolveTimeRange({
                preset: timePreset,
                startDate: customStartDate,
                endDate: customEndDate,
            });
            if (!range.ok) {
                stopPolling();
                rangeError.textContent = range.error === 'range_inverted'
                    ? localize('vertex_paygo.costs.time_range.error_inverted')
                    : localize('vertex_paygo.costs.time_range.error_invalid');
                rangeError.hidden = false;
                refresh.disabled = false;
                return;
            }
            rangeError.hidden = true;
            rangeError.textContent = '';

            const token = ++renderToken;
            stopPolling();
            refresh.disabled = true;

            const hasRange = range.fromMs !== null || range.toMs !== null;
            const rangeQuery = {
                ...(range.fromMs !== null ? { from: range.fromMs } : {}),
                ...(range.toMs !== null ? { to: range.toMs } : {}),
            };

            try {
                if (activeTab === 'chat') {
                    rebuildConversationOptions();
                    startCatalogRefresh(token);

                    const isCurrentMode = selectedConversation === CURRENT_CONVERSATION_ID;
                    const targetChatId = isCurrentMode ? initialChatId : selectedConversation;

                    if (!targetChatId) {
                        summary.textContent = '尚无已采集请求；价格可在扩展设置的 ST-Vertex-PayGo「价格」页配置。';
                        summary.title = '';
                        tableWrap.replaceChildren();
                        return;
                    }
                    if (isCurrentMode && getChatId?.() !== initialChatId) {
                        summary.textContent = '当前对话已切换，请关闭并重新打开费用窗口。';
                        summary.title = '';
                        tableWrap.replaceChildren();
                        return;
                    }
                    const response = hasRange
                        ? await serverClient.readUsage(targetChatId, rangeQuery)
                        : await serverClient.readUsage(targetChatId);
                    if (token !== renderToken || (isCurrentMode && activeChatId !== initialChatId)) return;
                    if (isCurrentMode && getChatId?.() !== initialChatId) {
                        summary.textContent = '当前对话已切换，请关闭并重新打开费用窗口。';
                        summary.title = '';
                        tableWrap.replaceChildren();
                        return;
                    }
                    if (!response?.ok) throw new Error(response?.error || '读取失败');
                    const chatRecords = (Array.isArray(response.records) ? response.records : [])
                        .filter(record => record?.chatId === targetChatId);
                    const records = filterRecordsByTimeRange(chatRecords, range);
                    priceSettings.updateKeyLists(records);
                    const result = summarizeUsage(records, getPrices?.() ?? {});
                    const latest = result.details.at(-1)?.estimate;
                    const subtotal = result.estimatedCount ? money(result.amount) : '—';
                    const latestAmount = latest?.amount === null || latest === undefined ? '—' : money(latest.amount);
                    summary.textContent = `已估算小计 ${subtotal} · 最近一次 ${latestAmount} · ${result.requestCount} 次请求 · 缓存命中 ${result.cachedTokenCount} token${result.cacheWriteTokenCount > 0 ? ` · ${localize('vertex_paygo.costs.cache_write')} ${result.cacheWriteTokenCount} token` : ''} · 待计价 ${result.unpricedCount} · 不完整 ${result.incompleteCount}`;
                    summary.textContent += ` · ${localize('vertex_paygo.costs.cache_hit_rate')} ${cacheRate(result.cacheHitRate)}`;
                    summary.title = localize('vertex_paygo.costs.cache_hit_rate_hint');
                    if (response.truncated) summary.append(element(documentRef, 'strong', 'vertex-paygo-cost-truncated', ' · 记录过多，当前仅显示部分账本'));
                    tableWrap.replaceChildren();
                    if (records.some(record => record.usageAccuracy === 'tauri-normalized')) {
                        tableWrap.append(element(
                            documentRef,
                            'p',
                            'vertex-paygo-cost-tauri-warning',
                            '由于 TauriTavern 非流式用量可能缺少思考 Token 等信息，估算可能不准确或偏低。',
                        ));
                    }
                    if (hasRange && result.details.length === 0) {
                        tableWrap.append(element(documentRef, 'p', 'vertex-paygo-cost-empty', localize('vertex_paygo.costs.conversation.empty_range')));
                    } else {
                        // Sum the entire ledger, but bound the number of live DOM rows.
                        if (result.details.length > 200) tableWrap.append(element(documentRef, 'p', '', '累计包含全部请求；下表显示最近 200 条。'));
                        tableWrap.append(buildRequestTable(documentRef, result.details, localize, { includeOrigin: false }));
                    }
                    if (records.some(record => record.status === 'pending')) {
                        pollTimer = setTimeout(() => void load(), POLL_MS);
                    }
                    return;
                }

                // Tab 2: By credential
                const credQuery = {
                    scope: 'credential',
                    ...(selectedCredential !== ALL_CREDENTIALS_ID ? { credentialId: selectedCredential } : {}),
                    ...rangeQuery,
                };
                const secretPromise = typeof serverClient?.readSecretCatalog === 'function'
                    ? Promise.resolve().then(() => serverClient.readSecretCatalog()).catch(() => null)
                    : Promise.resolve(null);
                const catalogPromise = (selectedCredential !== ALL_CREDENTIALS_ID
                    && knownCredentialMeta.size === 0
                    && typeof serverClient?.readUsageCatalog === 'function')
                    ? Promise.resolve().then(() => serverClient.readUsageCatalog(rangeQuery)).catch(() => null)
                    : Promise.resolve(null);

                const [response, secretCatalog, usageCatalog] = await Promise.all([
                    serverClient.readUsage(credQuery),
                    secretPromise,
                    catalogPromise,
                ]);
                if (token !== renderToken || destroyed) return;
                if (!response?.ok) throw new Error(response?.error || '读取失败');

                if (Array.isArray(secretCatalog?.entries)) {
                    secretCatalogEntries = secretCatalog.entries;
                }
                if (Array.isArray(usageCatalog?.credentials)) {
                    catalogCredentials = usageCatalog.credentials;
                }
                const secretMap = new Map();
                for (const entry of secretCatalogEntries) {
                    if (entry?.credentialId) secretMap.set(entry.credentialId, entry);
                }

                const timeFiltered = filterRecordsByTimeRange(Array.isArray(response.records) ? response.records : [], range);
                const records = selectedCredential === ALL_CREDENTIALS_ID
                    ? timeFiltered
                    : timeFiltered.filter(record => {
                        const cid = typeof record?.credentialId === 'string' && record.credentialId
                            ? record.credentialId
                            : UNASSIGNED_CREDENTIAL_ID;
                        return cid === selectedCredential;
                    });

                priceSettings.updateKeyLists(records);
                const { total, groups } = summarizeByCredential(records, getPrices?.() ?? {});

                let displayGroups = [...groups];
                if (selectedCredential === ALL_CREDENTIALS_ID) {
                    const seenIds = new Set(groups.map(group => group.credentialId));
                    for (const entry of secretCatalogEntries) {
                        if (!entry?.credentialId || seenIds.has(entry.credentialId)) continue;
                        seenIds.add(entry.credentialId);
                        displayGroups.push(createZeroGroup(entry.credentialId, entry));
                    }
                } else if (displayGroups.length === 0) {
                    const meta = knownCredentialMeta.get(selectedCredential) ?? secretMap.get(selectedCredential) ?? {};
                    displayGroups = [createZeroGroup(selectedCredential, meta)];
                }

                rebuildCredentialOptions(secretMap, displayGroups);

                const totalLabel = localize(
                    selectedCredential === ALL_CREDENTIALS_ID
                        ? 'vertex_paygo.costs.credential.total_label'
                        : 'vertex_paygo.costs.credential.focused_label',
                );
                const subtotal = total.estimatedCount
                    ? money(total.amount)
                    : (total.requestCount === 0 ? money(0) : '—');
                summary.textContent = localize('vertex_paygo.costs.credential.summary_line', {
                    label: totalLabel,
                    subtotal,
                    requests: total.requestCount,
                    cached: total.cachedTokenCount,
                    unpriced: total.unpricedCount,
                    incomplete: total.incompleteCount,
                });
                summary.textContent += ` · ${localize('vertex_paygo.costs.cache_hit_rate')} ${cacheRate(total.cacheHitRate)}`;
                summary.title = localize('vertex_paygo.costs.cache_hit_rate_hint');
                if (response.truncated) summary.append(element(documentRef, 'strong', 'vertex-paygo-cost-truncated', ' · 记录过多，当前仅显示部分账本'));

                tableWrap.replaceChildren();
                if (records.some(record => record.usageAccuracy === 'tauri-normalized')) {
                    tableWrap.append(element(
                        documentRef,
                        'p',
                        'vertex-paygo-cost-tauri-warning',
                        '由于 TauriTavern 非流式用量可能缺少思考 Token 等信息，估算可能不准确或偏低。',
                    ));
                }

                if (selectedCredential === ALL_CREDENTIALS_ID) {
                    if (displayGroups.length === 0) {
                        tableWrap.append(element(documentRef, 'p', 'vertex-paygo-cost-empty', localize('vertex_paygo.costs.credential.empty')));
                    } else {
                        tableWrap.append(element(documentRef, 'p', 'vertex-paygo-cost-hint', localize('vertex_paygo.costs.credential.click_hint')));
                        tableWrap.append(buildCredentialSummaryTable(displayGroups, secretMap));
                    }
                } else {
                    const focusedGroup = displayGroups[0];
                    const focusedInfo = describeCredential(selectedCredential, focusedGroup, secretMap, localize);
                    const subbar = element(documentRef, 'div', 'vertex-paygo-cost-subbar');
                    subbar.append(element(documentRef, 'h4', '', localize('vertex_paygo.costs.credential.details_heading', {
                        credential: focusedInfo.displayName,
                    })));
                    const backButton = element(documentRef, 'button', 'menu_button vertex-paygo-cost-back', localize('vertex_paygo.costs.credential.back_to_all'));
                    backButton.setAttribute('type', 'button');
                    backButton.addEventListener('click', () => {
                        selectedCredential = ALL_CREDENTIALS_ID;
                        credentialSelect.value = ALL_CREDENTIALS_ID;
                        void load();
                    });
                    subbar.append(backButton);
                    tableWrap.append(buildCredentialSummaryTable(displayGroups, secretMap), subbar);
                    if (total.details.length === 0) {
                        tableWrap.append(element(documentRef, 'p', 'vertex-paygo-cost-empty', localize('vertex_paygo.costs.credential.empty')));
                    } else {
                        if (total.details.length > 200) tableWrap.append(element(documentRef, 'p', '', '累计包含全部请求；下表显示最近 200 条。'));
                        tableWrap.append(buildRequestTable(documentRef, total.details, localize, { includeOrigin: true }));
                    }
                }

                if (records.some(record => record.status === 'pending')) {
                    pollTimer = setTimeout(() => void load(), POLL_MS);
                }
            } catch (error) {
                if (token === renderToken) {
                    if (error?.code === 'CREDENTIAL_USAGE_UNSUPPORTED') {
                        const notice = localize('vertex_paygo.costs.credential.upgrade_required');
                        summary.textContent = notice;
                        summary.title = '';
                        tableWrap.replaceChildren(element(documentRef, 'p', 'vertex-paygo-cost-upgrade-notice', notice));
                    } else {
                        summary.textContent = `无法读取用量：${error instanceof Error ? error.message : String(error)}`;
                    }
                }
            } finally {
                if (token === renderToken) refresh.disabled = false;
            }
        }

        chatTab.addEventListener('click', () => {
            if (activeTab === 'chat') return;
            activeTab = 'chat';
            syncTabState();
            void load();
        });
        credentialTab.addEventListener('click', () => {
            if (activeTab === 'credential') return;
            activeTab = 'credential';
            syncTabState();
            void load();
        });
        conversationSelect.addEventListener('change', () => {
            selectedConversation = conversationSelect.value || CURRENT_CONVERSATION_ID;
            void load();
        });
        credentialSelect.addEventListener('change', () => {
            selectedCredential = credentialSelect.value || ALL_CREDENTIALS_ID;
            void load();
        });
        timeSelect.addEventListener('change', () => {
            timePreset = timeSelect.value || 'all';
            customDatesWrap.hidden = timePreset !== 'custom';
            void load();
        });
        const onDateChange = () => {
            customStartDate = startDateInput.value || '';
            customEndDate = endDateInput.value || '';
            if (timePreset === 'custom') void load();
        };
        startDateInput.addEventListener('change', onDateChange);
        endDateInput.addEventListener('change', onDateChange);
        refresh.addEventListener('click', () => {
            priceSettings.updateKeyLists();
            priceSettings.renderPriceMeta();
            void load();
        });

        return { root, load };
    }

    async function open() {
        if (destroyed || popup) return;
        stopPolling();
        const chatId = getChatId?.();
        activeChatId = typeof chatId === 'string' && chatId ? chatId : null;
        const view = buildContent(activeChatId);
        activeView = view;
        popup = new context.Popup(view.root, context.POPUP_TYPE.TEXT, '', {
            okButton: '关闭', wide: true, large: true, leftAlign: true,
            allowHorizontalScrolling: true, allowVerticalScrolling: true,
        });
        void view.load();
        try { return await popup.show(); } finally { stopPolling(); activeChatId = null; popup = null; activeView = null; ++renderToken; }
    }

    function onActivate(event) {
        if (event?.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        event?.preventDefault?.();
        void open();
    }
    menuItem.addEventListener('click', onActivate);
    menuItem.addEventListener('keydown', onActivate);
    const onChatChanged = () => {
        stopPolling();
        ++renderToken;
        popup?.complete?.(context.POPUP_RESULT?.CANCELLED);
    };
    if (context.eventTypes?.CHAT_CHANGED) context.eventSource?.on(context.eventTypes.CHAT_CHANGED, onChatChanged);

    return {
        open,
        destroy() {
            if (destroyed) return;
            destroyed = true;
            stopPolling();
            ++renderToken;
            menuItem.remove();
            activeView = null;
            priceSettings.destroy();
            unmountSettings();
            context.eventSource?.removeListener?.(context.eventTypes?.CHAT_CHANGED, onChatChanged);
            popup?.complete?.(context.POPUP_RESULT?.CANCELLED);
        },
    };
}
