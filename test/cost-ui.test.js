/*
 * Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCostUi } from '../src/cost-ui.js';

function fakeDocument() {
    const ids = new Map();
    class Node {
        constructor(tag) { this.tag = tag; this.children = []; this.listeners = new Map(); this.dataset = {}; this.value = ''; }
        setAttribute(name, value) { this[name] = value; }
        append(...children) { this.children.push(...children); for (const child of children) child.parentElement = this; }
        replaceChildren(...children) { this.children = []; this.append(...children); }
        addEventListener(name, handler) { this.listeners.set(name, handler); }
        removeEventListener(name, handler) { if (this.listeners.get(name) === handler) this.listeners.delete(name); }
        remove() { this.parentElement?.children.splice(this.parentElement.children.indexOf(this), 1); }
        async fire(name, extra = {}) { return await this.listeners.get(name)?.({ type: name, preventDefault() {}, ...extra }); }
    }
    const document = { createElement: tag => new Node(tag), getElementById: id => [...ids.values()].map(root => find(root, node => node.id === id)).find(Boolean) ?? null };
    const menu = new Node('div'); menu.id = 'extensionsMenu'; ids.set(menu.id, menu);
    const extensions = new Node('div'); extensions.id = 'extensions_settings2'; ids.set(extensions.id, extensions);
    return { document, menu, extensions };
}

function text(node) {
    return [node.textContent, ...node.children.flatMap(child => text(child))].filter(Boolean);
}

function find(node, predicate) {
    if (predicate(node)) return node;
    for (const child of node.children) {
        const match = find(child, predicate);
        if (match) return match;
    }
    return null;
}

test('wand statistics show weighted and per-request cache rates using host translations', async () => {
    for (const missingCache of [false, true]) {
        const { document } = fakeDocument();
        let shown;
        class Popup { constructor(content) { shown = content; } async show() { return 0; } }
        const records = [
            { id: 'a', chatId: 'chat', status: 'complete', usage: { promptTokenCount: 100, cachedContentTokenCount: 20 } },
            { id: 'b', chatId: 'chat', status: 'complete', usage: { promptTokenCount: 1000, cachedContentTokenCount: 800 } },
        ];
        if (missingCache) {
            records[1].usageAccuracy = 'tauri-normalized';
            delete records[1].usage.cachedContentTokenCount;
        }
        const ui = createCostUi({ context: { Popup, POPUP_TYPE: { TEXT: 1 },
            translate: (fallback, key) => key === 'vertex_paygo.costs.cache_hit_rate' ? '自定义命中率' : fallback },
        documentRef: document, getChatId: () => 'chat',
        serverClient: { readUsage: async () => ({ ok: true, records }) } });
        await ui.open();
        const summary = find(shown, node => node.className === 'vertex-paygo-cost-summary');
        assert.ok(summary.textContent.includes(`自定义命中率 ${missingCache ? '—' : '74.5%'}`));
        const table = find(shown, node => node.tag === 'table');
        assert.equal(table.children[0].children[0].children[5].textContent, '自定义命中率');
        assert.equal(table.children[1].children[0].children[5].textContent, missingCache ? '—' : '80.0%');
        assert.equal(table.children[1].children[1].children[5].textContent, '20.0%');
        ui.destroy();
    }
});

test('attaches a menu entry and a new chat can edit prices without reading usage', async () => {
    const { document, menu } = fakeDocument();
    let reads = 0;
    let shown;
    class Popup { constructor(content) { this.content = content; shown = content; } async show() { return 0; } }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        serverClient: { readUsage: async () => { reads += 1; } }, getChatId: () => null,
    });
    assert.equal(menu.children.length, 1);
    assert.ok(text(menu).includes('对话费用估算'));
    await ui.open();
    assert.equal(reads, 0);
    assert.ok(text(document.getElementById('vertex-paygo-extension-settings-content')).includes('价格设置（美元 / 百万 token）'));
    assert.ok(text(document.getElementById('vertex-paygo-extension-settings-content')).some(value => value.includes('Vertex 按请求的地区使用 Global 或地区端点价格')));
    assert.ok(text(shown).includes('尚无已采集请求；价格可在扩展设置的 ST-Vertex-PayGo「价格」页配置。'));
    assert.equal(find(shown, node => node.tag === 'form'), null);
    ui.destroy();
    assert.equal(menu.children.length, 0);
});

test('renders untrusted model names as text and uses the current price label for backfill estimates', async () => {
    const { document } = fakeDocument();
    let shown;
    let resolvePopup;
    let options;
    class Popup {
        constructor(content, _type, _unused, popupOptions) { shown = content; options = popupOptions; }
        show() { return new Promise(resolve => { resolvePopup = resolve; }); }
    }
    const key = JSON.stringify(['vertexai', '<img src=x onerror=alert(1)>', 'standard']);
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        getChatId: () => 'chat-1', getCurrentPricingKey: () => ({ source: 'vertexai', model: 'm', tier: 'standard' }),
        getPrices: () => ({ [key]: { input: 1, cachedInput: .1, output: 2 } }),
        serverClient: { readUsage: async () => ({ ok: true, truncated: true, records: [{
            id: 'r1', chatId: 'chat-1', createdAt: '2026-01-01T00:00:00Z', source: 'vertexai',
            model: '<img src=x onerror=alert(1)>', tier: 'standard', status: 'complete', price: null,
            usage: { promptTokenCount: 10, cachedContentTokenCount: 2, candidatesTokenCount: 3 },
        }, {
            id: 'wrong-chat', chatId: 'chat-2', source: 'vertexai', model: 'must-not-render',
            tier: 'standard', status: 'complete', price: { input: 1, cachedInput: 1, output: 1 },
            usage: { promptTokenCount: 10, candidatesTokenCount: 3 },
        }, {
            id: 'limited', chatId: 'chat-1', source: 'vertexai', model: 'm', tier: 'standard',
            status: 'failed', errorCode: 'UPSTREAM_HTTP_429', usage: null,
        }, {
            id: 'compacted', chatId: 'chat-1', source: 'vertexai', model: 'm', tier: 'standard',
            status: 'incomplete', errorCode: 'USAGE_COMPRESSED_RESPONSE', usage: null,
        }] }) },
    });
    const promise = ui.open();
    await new Promise(resolve => setTimeout(resolve, 0));
    const allText = text(shown);
    assert.ok(allText.some(value => value.includes('<img src=x onerror=alert(1)>')));
    assert.ok(!allText.some(value => value.includes('must-not-render')));
    assert.ok(allText.includes('估算（按当前价格）'));
    assert.ok(allText.includes('请求失败（限流）'));
    assert.ok(allText.includes('压缩响应无法采集用量'));
    assert.ok(allText.some(value => value.includes('已估算小计')));
    assert.ok(allText.some(value => value.includes('当前仅显示部分账本')));
    assert.equal(options.allowHorizontalScrolling, true);
    assert.equal(options.allowVerticalScrolling, true);
    resolvePopup(0);
    await promise;
    ui.destroy();
});

test('a chat switch during loading replaces stale amounts with an explicit reopen notice', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    let finishRead;
    let chatId = 'chat-1';
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        getChatId: () => chatId, getCurrentPricingKey: () => ({ source: 'vertexai', model: 'm', tier: 'standard' }),
        serverClient: { readUsage: () => new Promise(resolve => { finishRead = resolve; }) },
    });
    const opened = ui.open();
    await Promise.resolve();
    chatId = 'chat-2';
    finishRead({ ok: true, records: [] });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(text(shown).includes('当前对话已切换，请关闭并重新打开费用窗口。'));
    closePopup(0);
    await opened;
    ui.destroy();
});

test('warns that Tauri normalized non-stream usage may underestimate cost', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    class Popup { constructor(content) { shown = content; } show() { return new Promise(resolve => { closePopup = resolve; }); } }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        getChatId: () => 'chat-1', getCurrentPricingKey: () => ({ source: 'vertexai', model: 'm', tier: 'standard' }),
        coverageNotice: 'Agent 原生模型循环费用暂未计入。',
        serverClient: { readUsage: async () => ({ ok: true, records: [{
            id: 'r', chatId: 'chat-1', source: 'vertexai', model: 'm', tier: 'standard', status: 'complete',
            usageAccuracy: 'tauri-normalized', price: { input: 1, cachedInput: 0, output: 2 },
            usage: { promptTokenCount: 10, candidatesTokenCount: 2 },
        }] }) },
    });
    const opened = ui.open();
    await new Promise(setImmediate);
    assert.ok(text(shown).some(value => value.includes('非流式用量可能缺少思考 Token')));
    assert.ok(text(shown).includes('TauriTavern 用量信息可能不完整，仅部分估算'));
    assert.ok(text(shown).includes('Agent 原生模型循环费用暂未计入。'));
    closePopup(0);
    await opened;
    ui.destroy();
});

test('pending requests poll serially every five seconds until completion', async t => {
    const { document } = fakeDocument();
    const timers = [];
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = (callback, delay) => {
        const timer = { callback, delay, cleared: false };
        timers.push(timer);
        return timer;
    };
    globalThis.clearTimeout = timer => { if (timer) timer.cleared = true; };
    t.after(() => { globalThis.setTimeout = originalSetTimeout; globalThis.clearTimeout = originalClearTimeout; });
    let reads = 0;
    let closePopup;
    class Popup { show() { return new Promise(resolve => { closePopup = resolve; }); } }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        getChatId: () => 'chat-1', getCurrentPricingKey: () => ({ source: 'vertexai', model: 'm', tier: 'standard' }),
        serverClient: { readUsage: async () => ({ ok: true, records: [{
            id: 'pending', chatId: 'chat-1', source: 'vertexai', model: 'm', tier: 'flex',
            status: reads++ === 0 ? 'pending' : 'complete', usage: null,
        }] }) },
    });
    const opened = ui.open();
    await new Promise(setImmediate);
    assert.equal(reads, 1);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 5_000);
    timers[0].callback();
    await new Promise(setImmediate);
    assert.equal(reads, 2);
    assert.equal(timers.length, 1);
    closePopup(0);
    await opened;
    ui.destroy();
});

test('extension settings save and reset only the selected price without opening usage', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    const selected = { source: 'vertexai', model: 'gemini-test', tier: 'standard' };
    const selectedKey = JSON.stringify(Object.values(selected));
    const otherKey = JSON.stringify(['makersuite', 'other', 'standard']);
    const catalog = { input: 1, cachedInput: .1, output: 2 };
    let prices = { [selectedKey]: catalog, [otherKey]: { input: 9, cachedInput: 9, output: 9 } };
    let manual = false;
    const setCalls = [];
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        getChatId: () => null, getCurrentPricingKey: () => selected,
        getPrices: () => prices,
        getPriceInfo: () => ({ source: manual ? 'manual' : 'catalog', updatedAt: '2026-09-20', sourceUrl: 'https://example.com/pricing' }),
        setPrice: async (key, price) => {
            setCalls.push({ key, price });
            prices = { ...prices, [selectedKey]: price };
            manual = true;
        },
        resetPrice: async key => {
            assert.deepEqual(key, selected);
            prices = { ...prices, [selectedKey]: catalog };
            manual = false;
        },
        serverClient: { readUsage: async () => ({ ok: true, records: [] }) },
    });
    const settings = document.getElementById('vertex-paygo-extension-settings-content');
    assert.equal(shown, undefined);
    assert.ok(text(settings).some(value => value.includes('自动价格 · 核验 2026-09-20')));
    const input = find(settings, node => node.name === 'input');
    input.value = '3';
    const form = find(settings, node => node.tag === 'form');
    await form.fire('submit');
    assert.equal(setCalls.length, 1);
    assert.equal(setCalls[0].price.input, 3);
    assert.deepEqual(prices[otherKey], { input: 9, cachedInput: 9, output: 9 });
    assert.ok(text(settings).includes('手动价格 · 核验 2026-09-20'));

    const reset = find(settings, node => node.textContent === '恢复自动价格');
    await reset.fire('click');
    assert.equal(prices[selectedKey].input, 1);
    assert.equal(input.value, 1);
    assert.ok(text(settings).includes('自动价格 · 核验 2026-09-20'));
    assert.equal(shown, undefined);
    ui.destroy();
    assert.equal(document.getElementById('vertex-paygo-extension-settings'), null);
});

test('catalog refresh preserves an edited field on failure and reloads prices and totals on success', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    const keyObject = { source: 'vertexai', model: 'm', tier: 'standard' };
    const key = JSON.stringify(Object.values(keyObject));
    let prices = { [key]: { input: 1, cachedInput: 0, output: 1 } };
    let updatedAt = '2026-09-21';
    let refreshResult = { applied: false, changed: false, error: '网络不可用', snapshot: null };
    let reads = 0;
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } }, documentRef: document,
        getChatId: () => 'chat-1', getCurrentPricingKey: () => keyObject,
        getPrices: () => prices, getPriceInfo: () => ({ source: 'catalog', updatedAt }),
        refreshCatalog: async () => refreshResult,
        serverClient: { readUsage: async () => {
            reads += 1;
            return { ok: true, records: [{
                id: 'r', chatId: 'chat-1', source: 'vertexai', model: 'm', tier: 'standard', status: 'complete',
                usage: { promptTokenCount: 1_000_000, cachedContentTokenCount: 0, candidatesTokenCount: 0 },
            }] };
        } },
    });
    const opened = ui.open();
    await new Promise(setImmediate);
    const settings = document.getElementById('vertex-paygo-extension-settings-content');
    const input = find(settings, node => node.name === 'input');
    const refresh = find(settings, node => node.textContent === '更新支持列表和价格');
    input.value = '77';
    prices = { ...prices, [JSON.stringify(['vertexai', 'new-model', 'standard'])]: { input: 2, cachedInput: 0, output: 2 } };
    updatedAt = '2026-09-22';
    const ledgerRefresh = find(shown, node => node.textContent === '刷新');
    await ledgerRefresh.fire('click');
    await new Promise(setImmediate);
    assert.equal(input.value, '77');
    assert.ok(text(settings).includes('自动价格 · 核验 2026-09-22'));
    const modelList = find(settings, node => node.tag === 'datalist');
    assert.ok(modelList.children.some(option => option.value === 'new-model'));
    await refresh.fire('click');
    assert.equal(input.value, '77');
    assert.ok(text(settings).some(value => value.includes('更新失败，已保留现有价格：网络不可用')));
    assert.equal(reads, 2);

    prices = { [key]: { input: 4, cachedInput: 0, output: 1 } };
    refreshResult = { applied: true, changed: true, snapshot: {}, pricingSnapshot: {} };
    await refresh.fire('click');
    assert.equal(input.value, 4);
    assert.equal(reads, 3);
    assert.ok(text(shown).some(value => value.includes('已估算小计 $4.000000')));
    closePopup(0);
    await opened;
    ui.destroy();
});

test('opening pricing follows the current connection and removes its settings on destroy', async () => {
    const { document, extensions } = fakeDocument();
    let current = { source: 'vertexai', model: 'first', tier: 'standard' };
    let reads = 0;
    const ui = createCostUi({ context: {}, documentRef: document, getChatId: () => null,
        getCurrentPricingKey: () => current,
        serverClient: { readUsage: async () => { reads++; return { records: [] }; } } });
    const drawer = document.getElementById('vertex-paygo-extension-settings');
    const header = document.getElementById('vertex-paygo-extension-settings-header');
    const pricing = document.getElementById('vertex-paygo-pricing-settings');
    assert.equal(drawer.parentElement, extensions);
    assert.equal(header.children[0].textContent, 'ST-Vertex-PayGo');
    assert.equal(pricing.parentElement.id, 'vertex-paygo-settings-panel-pricing');
    current = { source: 'makersuite', model: 'new-model', tier: 'flex' };
    await header.fire('click');
    assert.equal(header['aria-expanded'], 'true');
    for (const [name, value] of Object.entries(current)) {
        assert.equal(find(pricing, node => node.name === name).value, value);
    }
    assert.equal(reads, 0);
    ui.destroy();
    assert.equal(document.getElementById('vertex-paygo-extension-settings'), null);
    assert.equal(header.listeners.has('click'), false);
    assert.doesNotThrow(() => ui.destroy());
});

test('conversation dropdown merges local and catalog conversations and lets an empty current chat view history', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    const readCalls = [];
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } },
        documentRef: document,
        getChatId: () => null,
        listConversations: () => [
            { chatId: 'chat-a', ownerType: 'character', ownerId: 'alice.png', ownerName: 'Alice', chatName: 'Tavern Night', isCurrent: false },
        ],
        serverClient: {
            readUsageCatalog: async () => ({
                ok: true,
                conversations: [
                    { chatId: 'chat-a', requestCount: 2, lastCreatedAt: '2026-05-01T10:00:00Z' },
                    { chatId: 'legacy-orphan-1234567890', requestCount: 5, lastCreatedAt: '2026-05-03T12:00:00Z' },
                ],
                credentials: [],
            }),
            readUsage: async (arg1, arg2) => {
                readCalls.push([arg1, arg2]);
                return {
                    ok: true,
                    records: [{
                        id: 'r-hist',
                        chatId: arg1,
                        createdAt: '2026-05-01T10:00:00Z',
                        source: 'vertexai',
                        model: 'gemini-2.5-pro',
                        tier: 'standard',
                        status: 'complete',
                        price: { input: 2, cachedInput: 0.2, output: 10 },
                        usage: { promptTokenCount: 1_000_000, cachedContentTokenCount: 0, candidatesTokenCount: 0 },
                    }],
                };
            },
        },
    });

    const opened = ui.open();
    await new Promise(setImmediate);
    assert.equal(readCalls.length, 0);
    assert.ok(text(shown).includes('尚无已采集请求；价格可在扩展设置的 ST-Vertex-PayGo「价格」页配置。'));

    const convSelect = find(shown, node => node.dataset?.role === 'conversation-select');
    assert.equal(convSelect.children.length, 3);
    assert.equal(convSelect.children[0].value, '__current__');
    assert.equal(convSelect.children[1].value, 'legacy-orphan-1234567890');
    assert.match(convSelect.children[1].textContent, /legacy-o…/u);
    assert.equal(convSelect.children[2].value, 'chat-a');
    assert.equal(convSelect.children[2].textContent, 'Alice · Tavern Night');

    convSelect.value = 'chat-a';
    await convSelect.fire('change');
    await new Promise(setImmediate);
    assert.equal(readCalls.length, 1);
    assert.equal(readCalls[0][0], 'chat-a');
    assert.ok(text(shown).some(value => value.includes('已估算小计 $2.000000')));

    convSelect.value = '__current__';
    await convSelect.fire('change');
    await new Promise(setImmediate);
    assert.equal(readCalls.length, 1);
    assert.ok(text(shown).includes('尚无已采集请求；价格可在扩展设置的 ST-Vertex-PayGo「价格」页配置。'));

    closePopup(0);
    await opened;
    ui.destroy();
});

test('time-range filter validates custom dates inline and filters records client-side', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    const readCalls = [];
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const allRecords = [
        {
            id: 'r-apr',
            chatId: 'chat-1',
            createdAt: '2026-04-20T12:00:00Z',
            source: 'vertexai',
            model: 'm-apr',
            tier: 'standard',
            status: 'complete',
            price: { input: 5, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 1_000_000, candidatesTokenCount: 0 },
        },
        {
            id: 'r-may',
            chatId: 'chat-1',
            createdAt: '2026-05-03T12:00:00Z',
            source: 'vertexai',
            model: 'm-may',
            tier: 'standard',
            status: 'complete',
            price: { input: 2, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 1_000_000, candidatesTokenCount: 0 },
        },
    ];
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } },
        documentRef: document,
        getChatId: () => 'chat-1',
        serverClient: {
            readUsage: async (chatId, opts) => {
                readCalls.push({ chatId, opts });
                return { ok: true, records: allRecords };
            },
        },
    });

    const opened = ui.open();
    await new Promise(setImmediate);
    assert.equal(readCalls.length, 1);
    assert.ok(text(shown).some(value => value.includes('已估算小计 $7.000000')));

    const timeSelect = find(shown, node => node.dataset?.role === 'time-preset');
    const customWrap = find(shown, node => node.className === 'vertex-paygo-cost-custom-dates');
    const startInput = find(shown, node => node.dataset?.role === 'start-date');
    const endInput = find(shown, node => node.dataset?.role === 'end-date');
    const rangeError = find(shown, node => node.className === 'vertex-paygo-cost-range-error');

    assert.equal(customWrap.hidden, true);
    timeSelect.value = 'custom';
    await timeSelect.fire('change');
    await new Promise(setImmediate);
    assert.equal(customWrap.hidden, false);

    const callsBeforeInvalid = readCalls.length;
    startInput.value = '2026-05-10';
    endInput.value = '2026-05-01';
    await endInput.fire('change');
    await new Promise(setImmediate);
    assert.equal(readCalls.length, callsBeforeInvalid);
    assert.equal(rangeError.hidden, false);
    assert.match(rangeError.textContent, /Start date cannot be later than end date/u);

    startInput.value = '2026-05-01';
    endInput.value = '2026-05-05';
    await endInput.fire('change');
    await new Promise(setImmediate);
    assert.equal(rangeError.hidden, true);
    assert.equal(readCalls.length, callsBeforeInvalid + 1);
    assert.equal(typeof readCalls.at(-1).opts?.from, 'number');
    assert.equal(typeof readCalls.at(-1).opts?.to, 'number');
    const renderedText = text(shown);
    assert.ok(renderedText.some(value => value.includes('已估算小计 $2.000000')));
    assert.ok(renderedText.some(value => value.includes('m-may')));
    assert.ok(!renderedText.some(value => value.includes('m-apr')));

    closePopup(0);
    await opened;
    ui.destroy();
});

test('credential tab renders all credential display formats, zero-usage saved keys, row drill-down, and origins', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    const queries = [];
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const ledgerRecords = [
        {
            id: 'r1', chatId: 'c1', createdAt: '2026-05-01T10:00:00Z', source: 'makersuite', model: 'gemini-2.5-flash',
            tier: 'standard', status: 'complete', requestOrigin: 'chat',
            credentialId: 'secret:api_key_makersuite:k1', credentialLabel: 'Studio Key',
            price: { input: 1, cachedInput: 0.1, output: 2 },
            usage: { promptTokenCount: 1_000_000, cachedContentTokenCount: 0, candidatesTokenCount: 500_000 },
        },
        {
            id: 'r2', chatId: null, createdAt: '2026-05-01T11:00:00Z', source: 'makersuite', model: 'gemini-2.5-flash',
            tier: 'standard', status: 'complete', requestOrigin: 'bridge',
            credentialId: 'secret:api_key_makersuite:k1', credentialLabel: 'Studio Key',
            price: { input: 1, cachedInput: 0.1, output: 2 },
            usage: { promptTokenCount: 1_000_000, cachedContentTokenCount: 500_000, candidatesTokenCount: 0 },
        },
        {
            id: 'r3', chatId: 'c1', createdAt: '2026-05-01T12:00:00Z', source: 'vertexai', model: 'gemini-2.5-pro',
            tier: 'standard', status: 'complete', requestOrigin: 'chat-background',
            credentialId: 'secret:vertexai_service_account_json:sa1', credentialLabel: 'Prod SA',
            price: { input: 2, cachedInput: 0, output: 4 },
            usage: { promptTokenCount: 500_000, candidatesTokenCount: 0, thoughtsTokenCount: 250_000 },
        },
        {
            id: 'r4', chatId: null, createdAt: '2026-05-01T13:00:00Z', source: 'vertexai', model: 'gemini-2.5-pro',
            tier: 'standard', status: 'complete', requestOrigin: 'background',
            credentialId: 'secret:api_key_vertexai:deleted-id', credentialLabel: 'Old Express',
            price: { input: 1, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 100_000, candidatesTokenCount: 0 },
        },
        {
            id: 'r5', chatId: 'c1', createdAt: '2026-05-01T14:00:00Z', source: 'makersuite', model: 'gemini-2.5-flash',
            tier: 'standard', status: 'complete', requestOrigin: 'chat',
            credentialId: 'legacy:api_key_makersuite',
            price: { input: 1, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 100_000, candidatesTokenCount: 0 },
        },
        {
            id: 'r6', chatId: 'c1', createdAt: '2026-05-01T15:00:00Z', source: 'makersuite', model: 'gemini-2.5-flash',
            tier: 'standard', status: 'complete', requestOrigin: 'chat',
            credentialId: 'proxy:https://proxy.example.com/v1', credentialLabel: 'proxy.example.com/v1',
            price: { input: 1, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 100_000, candidatesTokenCount: 0 },
        },
        {
            id: 'r7', chatId: 'c1', createdAt: '2026-05-01T16:00:00Z', source: 'vertexai', model: 'gemini-2.5-flash',
            tier: 'standard', status: 'complete', requestOrigin: 'chat',
            credentialId: 'target:agent-1', credentialLabel: 'Agent · Planner',
            price: { input: 1, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 100_000, candidatesTokenCount: 0 },
        },
        {
            id: 'r8', chatId: 'c1', createdAt: '2026-05-01T17:00:00Z', source: 'vertexai', model: 'gemini-2.5-flash',
            tier: 'standard', status: 'complete',
            credentialId: null,
            price: { input: 1, cachedInput: 0, output: 0 },
            usage: { promptTokenCount: 100_000, candidatesTokenCount: 0 },
        },
    ];
    const ui = createCostUi({
        context: { Popup, POPUP_TYPE: { TEXT: 1 } },
        documentRef: document,
        getChatId: () => 'c1',
        serverClient: {
            readSecretCatalog: async () => ({
                ok: true,
                legacy: false,
                entries: [
                    { credentialId: 'secret:api_key_makersuite:k1', secretKey: 'api_key_makersuite', secretId: 'k1', label: 'Primary Studio', maskedValue: 'AIza...1111', active: true },
                    { credentialId: 'secret:vertexai_service_account_json:sa1', secretKey: 'vertexai_service_account_json', secretId: 'sa1', label: 'Prod SA', maskedValue: 'JSON_MASK_HIDDEN', active: true },
                    { credentialId: 'secret:api_key_makersuite:k-unused', secretKey: 'api_key_makersuite', secretId: 'k-unused', label: 'Backup Key', maskedValue: 'AIza...9999', active: false },
                ],
            }),
            readUsage: async query => {
                queries.push(query);
                if (typeof query === 'object' && query.scope === 'credential') {
                    const filtered = query.credentialId
                        ? ledgerRecords.filter(r => (r.credentialId ?? '__unassigned__') === query.credentialId)
                        : ledgerRecords;
                    return { ok: true, records: filtered };
                }
                return { ok: true, records: [] };
            },
        },
    });

    const opened = ui.open();
    await new Promise(setImmediate);

    const credentialTab = find(shown, node => node.dataset?.tab === 'credential');
    await credentialTab.fire('click');
    await new Promise(setImmediate);

    assert.deepEqual(queries.at(-1), { scope: 'credential' });
    const overviewText = text(shown);
    assert.ok(overviewText.some(value => value.includes('All credentials total')));
    assert.ok(overviewText.some(value => value.includes('Primary Studio (AIza...1111) · Google AI Studio API key [Active]')));
    assert.ok(overviewText.some(value => value.includes('Prod SA · Vertex AI Service Account [Active]')));
    assert.ok(!overviewText.some(value => value.includes('JSON_MASK_HIDDEN')));
    assert.ok(overviewText.some(value => value.includes('Old Express (Deleted) · Vertex AI Express API key')));
    assert.ok(overviewText.some(value => value.includes('Google AI Studio API key (Legacy slot)')));
    assert.ok(overviewText.some(value => value.includes('Reverse proxy · proxy.example.com/v1')));
    assert.ok(overviewText.some(value => value.includes('Agent · Planner')));
    assert.ok(overviewText.some(value => value.includes('Unrecorded credential (legacy history)')));
    assert.ok(overviewText.some(value => value.includes('Backup Key (AIza...9999) · Google AI Studio API key')));
    assert.ok(overviewText.includes('$0.000000'));
    assert.ok(overviewText.some(value => value.includes('Main chat 1 / OpenAI bridge 1')));

    const k1Row = find(shown, node => node.dataset?.credentialId === 'secret:api_key_makersuite:k1');
    assert.ok(k1Row);
    await k1Row.fire('click');
    await new Promise(setImmediate);

    assert.deepEqual(queries.at(-1), { scope: 'credential', credentialId: 'secret:api_key_makersuite:k1' });
    const credSelect = find(shown, node => node.dataset?.role === 'credential-select');
    assert.equal(credSelect.value, 'secret:api_key_makersuite:k1');
    const detailText = text(shown);
    assert.ok(detailText.includes('Origin'));
    assert.ok(detailText.includes('Main chat'));
    assert.ok(detailText.includes('OpenAI bridge'));

    const backBtn = find(shown, node => node.className === 'menu_button vertex-paygo-cost-back');
    assert.ok(backBtn);
    await backBtn.fire('click');
    await new Promise(setImmediate);
    assert.equal(credSelect.value, '__all__');
    assert.deepEqual(queries.at(-1), { scope: 'credential' });

    closePopup(0);
    await opened;
    ui.destroy();
});

test('credential tab displays localized upgrade notice when server returns CREDENTIAL_USAGE_UNSUPPORTED', async () => {
    const { document } = fakeDocument();
    let shown;
    let closePopup;
    class Popup {
        constructor(content) { shown = content; }
        show() { return new Promise(resolve => { closePopup = resolve; }); }
    }
    const ui = createCostUi({
        context: {
            Popup,
            POPUP_TYPE: { TEXT: 1 },
            translate: (fallback, key) => (
                key === 'vertex_paygo.costs.credential.upgrade_required'
                    ? '请更新服务端插件 ST-Vertex-PayGo-Server 并重启 SillyTavern。'
                    : fallback
            ),
        },
        documentRef: document,
        getChatId: () => 'chat-1',
        serverClient: {
            readUsage: async query => {
                if (typeof query === 'object' && query.scope === 'credential') {
                    throw Object.assign(new Error('Unsupported query'), { code: 'CREDENTIAL_USAGE_UNSUPPORTED' });
                }
                return { ok: true, records: [] };
            },
        },
    });

    const opened = ui.open();
    await new Promise(setImmediate);
    const credentialTab = find(shown, node => node.dataset?.tab === 'credential');
    await credentialTab.fire('click');
    await new Promise(setImmediate);

    const summary = find(shown, node => node.className === 'vertex-paygo-cost-summary');
    assert.match(summary.textContent, /ST-Vertex-PayGo-Server/u);
    assert.ok(find(shown, node => node.className === 'vertex-paygo-cost-upgrade-notice'));

    closePopup(0);
    await opened;
    ui.destroy();
});
