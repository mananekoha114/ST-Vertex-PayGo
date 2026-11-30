import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createGemini4ReasoningTracker,
    parseRegexScriptPattern,
    hasNonEmptyRegexMatch,
    parseAutoParseReasoning,
    hasInBodyCot,
} from '../src/gemini4-reasoning.js';

function createEventEmitter({ withMakeFirst = true, withMakeLast = true } = {}) {
    const events = new Map();
    const listFor = name => {
        if (!events.has(name)) events.set(name, []);
        return events.get(name);
    };
    const emitter = {
        on(name, listener) {
            listFor(name).push(listener);
        },
        removeListener(name, listener) {
            const list = events.get(name);
            if (!list) return;
            const idx = list.indexOf(listener);
            if (idx > -1) list.splice(idx, 1);
            if (list.length === 0) events.delete(name);
        },
        emit(name, ...args) {
            const list = [...(events.get(name) ?? [])];
            for (const listener of list) listener(...args);
        },
        listenerCount(name) {
            return events.get(name)?.length ?? 0;
        },
        get totalListeners() {
            let count = 0;
            for (const list of events.values()) count += list.length;
            return count;
        },
    };
    if (withMakeFirst) {
        emitter.makeFirst = (name, listener) => {
            const list = listFor(name);
            const idx = list.indexOf(listener);
            if (idx > -1) list.splice(idx, 1);
            list.unshift(listener);
        };
    }
    if (withMakeLast) {
        emitter.makeLast = (name, listener) => {
            const list = listFor(name);
            const idx = list.indexOf(listener);
            if (idx > -1) list.splice(idx, 1);
            list.push(listener);
        };
    }
    return emitter;
}

function createHostReasoningListener(getContext) {
    // Mirrors SillyTavern's registerReasoningAppEvents in public/scripts/reasoning.js
    return messageId => {
        const ctx = getContext();
        if (!ctx?.powerUserSettings?.reasoning?.auto_parse) return;
        const message = ctx.chat?.[messageId];
        if (!message || !message.mes || message.mes === '...') return;
        if (message.extra?.reasoning) return;
        const parsed = parseAutoParseReasoning(message.mes, ctx);
        if (!parsed) return;
        message.extra ??= {};
        if (parsed.reasoning) {
            message.extra.reasoning = parsed.reasoning;
            message.extra.reasoning_type = 'parsed';
        }
        message.mes = parsed.content;
        const swipeId = message.swipe_id ?? 0;
        if (Array.isArray(message.swipes) && swipeId < message.swipes.length) {
            message.swipes[swipeId] = parsed.content;
        }
        const variant = message.swipe_info?.[swipeId];
        if (variant) {
            variant.extra ??= {};
            variant.extra.reasoning = parsed.reasoning;
            if (parsed.reasoning) variant.extra.reasoning_type = 'parsed';
            else delete variant.extra.reasoning_type;
        }
        ctx.updateMessageBlock?.(messageId, message);
    };
}

function fixture({
    withMakeFirst = true,
    withMakeLast = true,
    withHostAutoParseListener = false,
    powerUserSettings = { reasoning: { auto_parse: false, prefix: '<thinking>', suffix: '</thinking>' } },
    chatCompletionSettings = { extensions: {} },
    extensionSettings = {},
    substituteParams = value => value,
} = {}) {
    const eventSource = createEventEmitter({ withMakeFirst, withMakeLast });
    const eventTypes = {
        GENERATION_STARTED: 'generation_started',
        CHAT_CHANGED: 'chat_id_changed',
        MESSAGE_RECEIVED: 'message_received',
    };
    const calls = {
        updateMessageBlock: [],
        updateReasoningUI: [],
        saveChat: 0,
    };
    let context = {
        chat: [],
        getCurrentChatId: () => 'chat-A',
        eventTypes,
        eventSource,
        powerUserSettings,
        chatCompletionSettings,
        extensionSettings,
        substituteParams,
        updateMessageBlock: (id, msg) => calls.updateMessageBlock.push({ id, mes: msg.mes, reasoning: msg.extra?.reasoning }),
        updateReasoningUI: (id, opts) => calls.updateReasoningUI.push({ id, opts }),
        saveChat: () => { calls.saveChat += 1; },
    };
    if (withHostAutoParseListener) {
        eventSource.on(eventTypes.MESSAGE_RECEIVED, createHostReasoningListener(() => context));
    }
    const tracker = createGemini4ReasoningTracker({ context, getContext: () => context });
    return {
        tracker,
        eventSource,
        eventTypes,
        calls,
        get context() { return context; },
        switchChat(chatId = 'chat-B') {
            context = { ...context, chat: [], getCurrentChatId: () => chatId };
            eventSource.emit(eventTypes.CHAT_CHANGED, chatId);
        },
    };
}

const gemini4StreamData = { stream: true, chat_completion_source: 'vertexai', model: 'gemini-4-argon' };
const gemini4NonStreamData = { stream: false, chat_completion_source: 'makersuite', model: 'gemini-4-argon' };

function makeMessage(mes, {
    api = 'vertexai',
    model = 'gemini-4-argon',
    reasoning = 'Native model summary.',
    reasoningType = 'model',
    reasoningDuration = 1234,
    signature = 'st-vertex-paygo-text:v1:sig-123',
    swipeId = 0,
} = {}) {
    const extra = {
        api,
        model,
        reasoning,
        reasoning_type: reasoningType,
        reasoning_duration: reasoningDuration,
        reasoning_signature: signature,
    };
    const swipes = swipeId === 1 ? ['old swipe', mes] : [mes];
    const swipe_info = swipeId === 1
        ? [{ extra: { reasoning: 'old', reasoning_signature: 'old-sig' } }, { extra: { ...extra } }]
        : [{ extra: { ...extra } }];
    return {
        is_user: false,
        mes,
        extra,
        swipe_id: swipeId,
        swipes,
        swipe_info,
    };
}

test('pure regex helpers parse slash patterns safely and ignore zero-width or invalid patterns', () => {
    const valid = parseRegexScriptPattern('/\\[step_analysis\\][\\s\\S]*?<\\/thinking>/gi');
    assert.ok(valid instanceof RegExp);
    assert.equal(hasNonEmptyRegexMatch(valid, '[step_analysis]\nplan\n</thinking>'), true);

    const noOp = parseRegexScriptPattern('/(?!)/g');
    assert.ok(noOp instanceof RegExp);
    assert.equal(hasNonEmptyRegexMatch(noOp, 'plain story response'), false);

    const zeroWidth = parseRegexScriptPattern('/^/g');
    assert.equal(hasNonEmptyRegexMatch(zeroWidth, 'plain story response'), false);

    assert.equal(parseRegexScriptPattern('//g'), null);
    assert.equal(parseRegexScriptPattern('/[unclosed/g'), null);
    assert.equal(parseRegexScriptPattern(''), null);
});

test('Mode 1: auto_parse via makeFirst lets host listener extract custom CoT and overrides native part.thought', () => {
    const f = fixture({
        withHostAutoParseListener: true,
        powerUserSettings: { reasoning: { auto_parse: true, prefix: '<{{tag}}>', suffix: '</{{tag}}>' } },
        substituteParams: text => String(text).replaceAll('{{tag}}', 'thinking'),
    });
    const token = f.tracker.capture(gemini4StreamData, false);
    assert.equal(f.tracker.arm(token, { ok: true }), true);

    const msg = makeMessage('<thinking>\n  Step 1: analyze scene\n</thinking>\n\nThe door opens slowly.', {
        reasoning: 'Brief English native summary.',
        swipeId: 1,
    });
    f.context.chat.push(msg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0, 'normal');

    assert.equal(msg.mes, 'The door opens slowly.');
    assert.equal(msg.extra.reasoning, 'Step 1: analyze scene');
    assert.equal(msg.extra.reasoning_type, 'parsed');
    assert.equal(msg.extra.reasoning_duration, null);
    assert.equal(msg.extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123');
    assert.equal(msg.swipes[1], 'The door opens slowly.');
    assert.equal(msg.swipe_info[1].extra.reasoning, 'Step 1: analyze scene');
    assert.equal(msg.swipe_info[1].extra.reasoning_type, 'parsed');
    assert.equal(msg.swipe_info[1].extra.reasoning_duration, null);
    assert.equal(msg.swipe_info[1].extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123');
    assert.equal(msg.swipe_info[0].extra.reasoning, 'old');
    assert.equal(f.calls.updateMessageBlock.length, 1);

    f.tracker.cleanup();
    // Only the simulated host listener should remain after tracker cleanup.
    assert.equal(f.eventSource.totalListeners, 1);
});

test('Mode 1: standalone fallback extracts custom CoT when makeFirst or host auto_parse listener does not strip it', () => {
    for (const withMakeFirst of [true, false]) {
        const f = fixture({
            withMakeFirst,
            withMakeLast: withMakeFirst,
            withHostAutoParseListener: false,
            powerUserSettings: { reasoning: { auto_parse: true, prefix: '<think>', suffix: '</think>' } },
        });
        const token = f.tracker.capture(gemini4NonStreamData, false);
        assert.equal(f.tracker.arm(token, { ok: true }), true);

        const msg = makeMessage('  <think>\n  plan A\n</think>\nFinal answer.', {
            api: 'makersuite',
            reasoning: 'Native model summary.',
            swipeId: 0,
        });
        f.context.chat.push(msg);
        f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

        assert.equal(msg.mes, 'Final answer.');
        assert.equal(msg.extra.reasoning, 'plan A');
        assert.equal(msg.extra.reasoning_type, 'parsed');
        assert.equal(msg.extra.reasoning_duration, null);
        assert.equal(msg.extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123');
        assert.equal(msg.swipes[0], 'Final answer.');
        assert.equal(msg.swipe_info[0].extra.reasoning, 'plan A');
        assert.equal(msg.swipe_info[0].extra.reasoning_type, 'parsed');
        assert.equal(msg.swipe_info[0].extra.reasoning_duration, null);
        assert.equal(f.calls.updateMessageBlock.length, 1);
        assert.equal(f.calls.updateReasoningUI.length, 1);
        assert.equal(f.calls.saveChat, 1);
        f.tracker.cleanup();
    }
});

test('Mode 1 yields to Mode 2 when an enabled markdownOnly custom CoT card regex matches message.mes', () => {
    const rawMes = '<thinking>\n[step_analysis]\n场景分析...\n</thinking>\n\n正文开始。';
    const f = fixture({
        withHostAutoParseListener: true,
        powerUserSettings: { reasoning: { auto_parse: true, prefix: '<thinking>', suffix: '</thinking>' } },
        chatCompletionSettings: {
            extensions: {
                regex_scripts: [
                    {
                        scriptName: '自定义思维链折叠美化',
                        disabled: false,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/<thinking>[\\s\\S]*?\\[step_analysis\\][\\s\\S]*?<\\/thinking>/gi',
                        replaceString: '<details class="cot-card"><summary>思考过程</summary>$&</details>',
                    },
                ],
            },
        },
    });
    const token = f.tracker.capture(gemini4StreamData, false);
    f.tracker.arm(token, { ok: true });

    const msg = makeMessage(rawMes, { reasoning: 'Native model summary.' });
    f.context.chat.push(msg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

    // message.mes stays untouched for the custom CoT beautifier card; native summary is cleared.
    assert.equal(msg.mes, rawMes);
    assert.equal(msg.extra.reasoning, '');
    assert.equal(Object.hasOwn(msg.extra, 'reasoning_type'), false);
    assert.equal(msg.extra.reasoning_duration, null);
    assert.equal(msg.extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123');
    assert.equal(msg.swipe_info[0].extra.reasoning, '');
    assert.equal(Object.hasOwn(msg.swipe_info[0].extra, 'reasoning_type'), false);
    assert.equal(msg.swipe_info[0].extra.reasoning_duration, null);
    assert.equal(msg.swipe_info[0].extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123');
    assert.deepEqual(f.calls.updateReasoningUI, [{ id: 0, opts: { reset: true } }]);
    assert.equal(f.calls.saveChat, 1);
    f.tracker.cleanup();
});

test('Mode 1 is NOT blocked by disabled or non-markdownOnly CoT regexes', () => {
    const f = fixture({
        withHostAutoParseListener: true,
        powerUserSettings: { reasoning: { auto_parse: true, prefix: '<thinking>', suffix: '</thinking>' } },
        chatCompletionSettings: {
            extensions: {
                regex_scripts: [
                    {
                        scriptName: 'Disabled CoT Card',
                        disabled: true,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/<thinking>[\\s\\S]*?<\\/thinking>/gi',
                        replaceString: '<details>$&</details>',
                    },
                    {
                        scriptName: 'Non-markdownOnly CoT Strip',
                        disabled: false,
                        markdownOnly: false,
                        placement: [2],
                        findRegex: '/<thinking>[\\s\\S]*?<\\/thinking>/gi',
                        replaceString: '<details>$&</details>',
                    },
                ],
            },
        },
    });
    const token = f.tracker.capture(gemini4StreamData, false);
    f.tracker.arm(token, { ok: true });
    const msg = makeMessage('<thinking>custom</thinking>\nBody');
    f.context.chat.push(msg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

    assert.equal(msg.mes, 'Body');
    assert.equal(msg.extra.reasoning, 'custom');
    assert.equal(msg.extra.reasoning_type, 'parsed');
    f.tracker.cleanup();
});

test('Mode 2 clears redundant native reasoning while preserving message.mes and reasoning_signature across generic CoT formats', () => {
    const cases = [
        {
            name: 'Standard message-start <thinking> block',
            mes: '<thinking>\n阶段一思考\n</thinking>\n正文内容',
        },
        {
            name: 'Container-wrapped <thinking> block',
            mes: '<wrapper>\n<thinking>阶段一思考</thinking>\n</wrapper>\n正文内容',
        },
        {
            name: 'Container-wrapped <planning> block',
            mes: '<wrapper>\n<planning>阶段一规划</planning>\n</wrapper>\n正文内容',
        },
        {
            name: 'Close-only </thinking> at message start',
            mes: '[step_analysis]\n角色心理推演\n</thinking>\n正文内容',
        },
        {
            name: 'Compound <custom_planning~> full block',
            mes: '<custom_planning~>\n剧情规划\n</custom_planning~>\n正文内容',
        },
        {
            name: 'Close-only </custom_planning~> at message start',
            mes: '剧情规划继续...\n</custom_planning~>\n正文内容',
        },
        {
            name: 'Compound <think_notes~> full block',
            mes: '<think_notes~>\n分步思考\n</think_notes~>\n正文内容',
        },
        {
            name: 'Close-only </think_notes~> at message start',
            mes: '续写思考...\n</think_notes~>\n正文内容',
        },
        {
            name: 'Compound <custom_reasoning> full block',
            mes: '<custom_reasoning>\n推理步骤\n</custom_reasoning>\n正文内容',
        },
        {
            name: 'Custom CoT card regex in nested preset extension container',
            mes: '<outline_card>step by step</outline_card>\n正文内容',
            chatCompletionSettings: {
                extensions: {
                    customRegexExt: {
                        binding: {
                            enabled: true,
                            regexes: [
                                {
                                    scriptName: 'Custom CoT 美化',
                                    disabled: false,
                                    markdownOnly: true,
                                    placement: [2],
                                    findRegex: '/<outline_card>[\\s\\S]*?<\\/outline_card>/gi',
                                    replaceString: '<details class="cot-card">$&</details>',
                                },
                            ],
                        },
                    },
                },
            },
        },
        {
            name: 'Global extensionSettings.regex CoT script',
            mes: '===PLAN===\nplot\n===END===\n正文内容',
            extensionSettings: {
                regex: [
                    {
                        scriptName: '剧情规划美化',
                        disabled: false,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/===PLAN===[\\s\\S]*?===END===/g',
                        replaceString: '<div class="plan-card">$&</div>',
                    },
                ],
            },
        },
        {
            name: 'Leading HTML comment before <thinking>',
            mes: '<!-- phase -->\n<thinking>commented lead</thinking>\n正文内容',
        },
        {
            name: 'Compound <branch_plan> tag after lead text',
            mes: '前导句\n<branch_plan>分支推演</branch_plan>\n正文内容',
        },
    ];

    for (const tc of cases) {
        const f = fixture({
            chatCompletionSettings: tc.chatCompletionSettings ?? { extensions: {} },
            extensionSettings: tc.extensionSettings ?? {},
        });
        const token = f.tracker.capture(gemini4StreamData, false);
        f.tracker.arm(token, { ok: true });
        const msg = makeMessage(tc.mes, { reasoning: 'Native model summary.' });
        f.context.chat.push(msg);
        f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

        assert.equal(msg.mes, tc.mes, `${tc.name}: message.mes should stay untouched`);
        assert.equal(msg.extra.reasoning, '', `${tc.name}: native reasoning should be cleared`);
        assert.equal(Object.hasOwn(msg.extra, 'reasoning_type'), false, `${tc.name}: reasoning_type should be cleared`);
        assert.equal(msg.extra.reasoning_duration, null, `${tc.name}: reasoning_duration should be null`);
        assert.equal(msg.extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123', `${tc.name}: signature must stay intact`);
        assert.equal(msg.swipe_info[0].extra.reasoning, '', `${tc.name}: swipe reasoning should be cleared`);
        assert.equal(msg.swipe_info[0].extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123', `${tc.name}: swipe signature must stay intact`);
        assert.deepEqual(f.calls.updateReasoningUI, [{ id: 0, opts: { reset: true } }], `${tc.name}: updateReasoningUI reset`);
        assert.equal(f.calls.saveChat, 1, `${tc.name}: saveChat called`);
        f.tracker.cleanup();
    }
});

test('Plain chat and native reasoning preserve message.extra.reasoning even with no-op /(?!)/g or non-CoT regexes', () => {
    const f = fixture({
        chatCompletionSettings: {
            extensions: {
                regex_scripts: [
                    {
                        scriptName: '思维链占位禁用正则',
                        disabled: false,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/(?!)/g',
                    },
                    {
                        scriptName: '状态栏美化',
                        disabled: false,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/<status>[\\s\\S]*?<\\/status>/g',
                    },
                ],
            },
        },
    });
    const token = f.tracker.capture(gemini4StreamData, false);
    f.tracker.arm(token, { ok: true });

    const msg = makeMessage('She smiled quietly under the lantern.\n<status>HP: 100</status>\n<cottage>warm</cottage><planet>earth</planet>', {
        reasoning: 'Native model reasoning: stay in character and advance plot.',
        reasoningType: 'model',
        reasoningDuration: 2500,
    });
    assert.equal(hasInBodyCot(msg.mes, f.context), false);
    f.context.chat.push(msg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

    assert.equal(msg.extra.reasoning, 'Native model reasoning: stay in character and advance plot.');
    assert.equal(msg.extra.reasoning_type, 'model');
    assert.equal(msg.extra.reasoning_duration, 2500);
    assert.equal(msg.extra.reasoning_signature, 'st-vertex-paygo-text:v1:sig-123');
    assert.equal(f.calls.updateReasoningUI.length, 0);
    assert.equal(f.calls.saveChat, 0);
    f.tracker.cleanup();
});

test('lifecycle guards: background requests, failed responses, chat switches, generation resets, and multi-turn tool hops', () => {
    const f = fixture();

    // Background requests are never tracked.
    assert.equal(f.tracker.capture(gemini4StreamData, true), null);

    // Non-OK response does not arm.
    const failedToken = f.tracker.capture(gemini4StreamData, false);
    assert.equal(f.tracker.arm(failedToken, { ok: false }), false);
    const msgAfterFail = makeMessage('<thinking>x</thinking>Body', { reasoning: 'Native' });
    f.context.chat.push(msgAfterFail);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);
    assert.equal(msgAfterFail.extra.reasoning, 'Native');

    // Multi-turn tool hop within the same generation: second OK response overwrites pending and applies cleanly.
    const hop1 = f.tracker.capture(gemini4StreamData, false);
    assert.equal(f.tracker.arm(hop1, { ok: true }), true);
    const hop2 = f.tracker.capture(gemini4StreamData, false);
    assert.equal(f.tracker.arm(hop2, { ok: true }), true);
    const hopMsg = makeMessage('<custom_thinking>tool done</custom_thinking>Result', { reasoning: 'Native model summary.' });
    f.context.chat.push(hopMsg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 1);
    assert.equal(hopMsg.extra.reasoning, '');
    assert.equal(hopMsg.mes, '<custom_thinking>tool done</custom_thinking>Result');

    // Stale token after GENERATION_STARTED cannot arm or mutate.
    const staleGenToken = f.tracker.capture(gemini4StreamData, false);
    f.eventSource.emit(f.eventTypes.GENERATION_STARTED);
    assert.equal(f.tracker.arm(staleGenToken, { ok: true }), false);

    // Stale token after CHAT_CHANGED cannot mutate new chat.
    const staleChatToken = f.tracker.capture(gemini4StreamData, false);
    assert.equal(f.tracker.arm(staleChatToken, { ok: true }), true);
    f.switchChat('chat-B');
    const newChatMsg = makeMessage('<thinking>x</thinking>Body', { reasoning: 'Keep me' });
    f.context.chat.push(newChatMsg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);
    assert.equal(newChatMsg.extra.reasoning, 'Keep me');

    f.tracker.cleanup();
});

test('Regression #1: skips DOM UI updates when message is not yet rendered in browser DOM (non-streaming saveReply)', () => {
    const originalDocument = globalThis.document;
    let rendered = false;
    let uiThrows = false;
    const queries = [];
    globalThis.document = {
        querySelector(selector) {
            queries.push(selector);
            return rendered ? { getAttribute: () => '0' } : null;
        },
    };
    try {
        const f = fixture({
            withHostAutoParseListener: false,
            powerUserSettings: { reasoning: { auto_parse: false } },
        });
        f.context.updateReasoningUI = (id, opts) => {
            if (uiThrows) throw new TypeError("Cannot read properties of null (reading 'getAttribute')");
            f.calls.updateReasoningUI.push({ id, opts });
        };
        f.context.updateMessageBlock = (id, msg) => {
            if (uiThrows) throw new TypeError("Cannot read properties of null (reading 'getAttribute')");
            f.calls.updateMessageBlock.push({ id, mes: msg.mes });
        };

        // 1. Non-streaming Mode 2 before addOneMessage renders DOM: must not call updateReasoningUI or throw.
        uiThrows = true;
        const token1 = f.tracker.capture(gemini4NonStreamData, false);
        f.tracker.arm(token1, { ok: true });
        const msg0 = makeMessage('<custom_thinking>plan</custom_thinking>Hello', {
            api: 'makersuite',
            reasoning: 'Native model summary.',
        });
        f.context.chat.push(msg0);
        assert.doesNotThrow(() => f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0));
        assert.equal(msg0.extra.reasoning, '');
        assert.equal(f.calls.updateReasoningUI.length, 0);
        assert.equal(f.calls.saveChat, 1);
        assert.equal(queries.length, 1);

        // 2. Non-streaming Mode 1 fallback before DOM exists: mutates message cleanly without calling DOM updates.
        f.context.powerUserSettings.reasoning = { auto_parse: true, prefix: '<thinking>', suffix: '</thinking>' };
        const token2 = f.tracker.capture(gemini4NonStreamData, false);
        f.tracker.arm(token2, { ok: true });
        const msg1 = makeMessage('<thinking>custom</thinking>\nClean body', {
            api: 'makersuite',
            reasoning: 'Native model summary.',
        });
        f.context.chat.push(msg1);
        assert.doesNotThrow(() => f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 1));
        assert.equal(msg1.mes, 'Clean body');
        assert.equal(msg1.extra.reasoning, 'custom');
        assert.equal(msg1.extra.reasoning_duration, null);
        assert.equal(f.calls.updateMessageBlock.length, 0);
        assert.equal(f.calls.updateReasoningUI.length, 0);

        // 3. Rendered DOM (streaming): invokes UI updates and catches unexpected DOM exceptions safely.
        rendered = true;
        uiThrows = false;
        f.context.powerUserSettings.reasoning.auto_parse = false;
        const token3 = f.tracker.capture(gemini4StreamData, false);
        f.tracker.arm(token3, { ok: true });
        const msg2 = makeMessage('<custom_planning>p</custom_planning>Body', { reasoning: 'Native model summary.' });
        f.context.chat.push(msg2);
        f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 2);
        assert.deepEqual(f.calls.updateReasoningUI, [{ id: 2, opts: { reset: true } }]);

        uiThrows = true;
        const token4 = f.tracker.capture(gemini4StreamData, false);
        f.tracker.arm(token4, { ok: true });
        const msg3 = makeMessage('<custom_planning>p2</custom_planning>Body2', { reasoning: 'Native model summary.' });
        f.context.chat.push(msg3);
        assert.doesNotThrow(() => f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 3));
        assert.equal(msg3.extra.reasoning, '');
        f.tracker.cleanup();
    } finally {
        if (originalDocument === undefined) delete globalThis.document;
        else globalThis.document = originalDocument;
    }
});

test('Regression #2: Mode 1 clears stale reasoning_duration and avoids stale reasoning_type on empty custom CoT block', () => {
    const f = fixture({
        withHostAutoParseListener: true,
        powerUserSettings: { reasoning: { auto_parse: true, prefix: '<thinking>', suffix: '</thinking>' } },
    });
    const token = f.tracker.capture(gemini4StreamData, false);
    f.tracker.arm(token, { ok: true });
    const msg = makeMessage('<thinking>   </thinking>\nPure answer.', {
        reasoning: 'Native thought',
        reasoningType: 'model',
        reasoningDuration: 3456,
    });
    f.context.chat.push(msg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

    assert.equal(msg.mes, 'Pure answer.');
    assert.equal(msg.extra.reasoning, '');
    assert.equal(Object.hasOwn(msg.extra, 'reasoning_type'), false);
    assert.equal(msg.extra.reasoning_duration, null);
    assert.equal(msg.swipe_info[0].extra.reasoning, '');
    assert.equal(Object.hasOwn(msg.swipe_info[0].extra, 'reasoning_type'), false);
    assert.equal(msg.swipe_info[0].extra.reasoning_duration, null);
    f.tracker.cleanup();
});

test('Regression #3: empty-replacement cleanup regex and mid-message inline inner monologue do not falsely wipe native reasoning', () => {
    // 1. Cleanup regex with replaceString: "" does not render a CoT card.
    const cleanupFixture = fixture({
        chatCompletionSettings: {
            extensions: {
                regex_scripts: [
                    {
                        scriptName: '清理思考外壳与多余标记',
                        disabled: false,
                        markdownOnly: true,
                        promptOnly: true,
                        placement: [2],
                        findRegex: '/<note>[\\s\\S]*?<\\/note>|多余标记/gi',
                        replaceString: '',
                    },
                ],
            },
        },
    });
    const cleanupToken = cleanupFixture.tracker.capture(gemini4StreamData, false);
    cleanupFixture.tracker.arm(cleanupToken, { ok: true });
    const cleanupMsg = makeMessage('她微微抬起头，忽略多余标记。', {
        reasoning: 'Native model reasoning that must stay.',
        reasoningDuration: 1800,
    });
    assert.equal(hasInBodyCot(cleanupMsg.mes, cleanupFixture.context), false);
    cleanupFixture.context.chat.push(cleanupMsg);
    cleanupFixture.eventSource.emit(cleanupFixture.eventTypes.MESSAGE_RECEIVED, 0);
    assert.equal(cleanupMsg.extra.reasoning, 'Native model reasoning that must stay.');
    assert.equal(cleanupMsg.extra.reasoning_duration, 1800);
    cleanupFixture.tracker.cleanup();

    // 2. Short inline character-monologue regex "<(thought|os)>" + mid-message <thought>...</thought>.
    const monologueFixture = fixture({
        chatCompletionSettings: {
            extensions: {
                regex_scripts: [
                    {
                        scriptName: '思考',
                        disabled: false,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/<(thought|os)>\\s?([\\s\\S]*?)\\s?<\\/(?:thought|os)>/g',
                        replaceString: '<details><summary>内心</summary>\n*$1*\n</details>',
                    },
                ],
            },
        },
    });
    const monologueToken = monologueFixture.tracker.capture(gemini4StreamData, false);
    monologueFixture.tracker.arm(monologueToken, { ok: true });
    const monologueMsg = makeMessage('她低下头。<os>好紧张</os><thought>怎么办</thought>', {
        reasoning: 'Native reasoning preserved for story with inner monologue.',
        reasoningDuration: 2100,
    });
    assert.equal(hasInBodyCot(monologueMsg.mes, monologueFixture.context), false);
    monologueFixture.context.chat.push(monologueMsg);
    monologueFixture.eventSource.emit(monologueFixture.eventTypes.MESSAGE_RECEIVED, 0);
    assert.equal(monologueMsg.extra.reasoning, 'Native reasoning preserved for story with inner monologue.');
    assert.equal(monologueMsg.extra.reasoning_duration, 2100);
    monologueFixture.tracker.cleanup();
});

test('Regression #4: non-markup CoT helper regex (replaceString: "$1") does not block Mode 1 auto_parse', () => {
    const f = fixture({
        withHostAutoParseListener: true,
        powerUserSettings: { reasoning: { auto_parse: true, prefix: '<thinking>', suffix: '</thinking>' } },
        chatCompletionSettings: {
            extensions: {
                regex_scripts: [
                    {
                        scriptName: '思维链折叠',
                        disabled: true,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/<thinking>[\\s\\S]*?<\\/thinking>/gi',
                        replaceString: '<details class="st_custom_reasoning">$&</details>',
                    },
                    {
                        scriptName: '思维链内部标签转义',
                        disabled: false,
                        markdownOnly: true,
                        placement: [2],
                        findRegex: '/<(user|char)>/gi',
                        replaceString: '$1',
                    },
                ],
            },
        },
    });
    const token = f.tracker.capture(gemini4StreamData, false);
    f.tracker.arm(token, { ok: true });
    const msg = makeMessage('<thinking>思考 <user> 动作</thinking>\n正文内容', {
        reasoning: 'Native model summary.',
        reasoningDuration: 900,
    });
    f.context.chat.push(msg);
    f.eventSource.emit(f.eventTypes.MESSAGE_RECEIVED, 0);

    assert.equal(msg.mes, '正文内容');
    assert.equal(msg.extra.reasoning, '思考 <user> 动作');
    assert.equal(msg.extra.reasoning_type, 'parsed');
    assert.equal(msg.extra.reasoning_duration, null);
    f.tracker.cleanup();
});
