/* Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. https://mozilla.org/MPL/2.0/ */

const AI_OUTPUT_PLACEMENT = 2;

export const COT_REGEX_NAME_PATTERN = /思维链|思考|规划|推理|(?:\b|_)(?:cot|think|thinking|thought|plan|planning|reasoning)(?:\b|_)/iu;
export const COT_BEAUTIFIER_MARKUP_PATTERN = /<(?:details|div|section|aside|article|blockquote|style|iframe)\b|<!doctype\s+html/iu;
const INLINE_MONOLOGUE_FIND_PATTERN = /<(?:\(\?:|\()?(?:thought\|os|os\|thought|os)\)?(?=[\s>])/iu;
const INLINE_MONOLOGUE_REPLACE_PATTERN = /<summary>\s*(?:内心|心理|OS)\s*<\/summary>/iu;

const COMPOUND_COT_TAG_SOURCE = '(?:(?:[a-z][a-z0-9_~-]*)?(?:thinking|planning|reasoning)[a-z0-9_~-]*|(?:[a-z][a-z0-9_~-]*[_~-])(?:think|plan|cot)(?:[_~-][a-z0-9_~-]*)?|(?:think|plan|cot)[_~-][a-z0-9_~-]*)';
const CLOSE_ONLY_COT_TAG_REGEX = new RegExp(
    `^\\s*(?!<)([\\s\\S]+?)<\\/((?:think|thinking|reasoning|cot)|${COMPOUND_COT_TAG_SOURCE})\\s*>`,
    'iu',
);

export const BUILTIN_COT_PATTERNS = Object.freeze([
    /^\s*(?:<!--[\s\S]*?-->\s*)*<(think|thinking|thought|reasoning|cot)(?=[\s>])[^<>]*>[\s\S]*?<\/\1\s*>/iu,
    new RegExp(`<(${COMPOUND_COT_TAG_SOURCE})(?=[\\s>])[^<>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'iu'),
]);

export function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function parseRegexScriptPattern(findRegex) {
    if (typeof findRegex !== 'string' || !findRegex.trim()) return null;
    try {
        if (findRegex.startsWith('/')) {
            const match = /^\/([\s\S]*)\/([a-z]*)$/u.exec(findRegex);
            if (!match || !match[1]) return null;
            return new RegExp(match[1], match[2]);
        }
        return new RegExp(findRegex);
    } catch {
        return null;
    }
}

export function hasNonEmptyRegexMatch(regex, text) {
    if (!(regex instanceof RegExp) || typeof text !== 'string' || !text) return false;
    regex.lastIndex = 0;
    if (!regex.global) {
        const match = regex.exec(text);
        return Boolean(match && match[0].length > 0);
    }
    let match;
    while ((match = regex.exec(text)) !== null) {
        if (match[0].length > 0) return true;
        if (regex.lastIndex >= text.length) break;
        regex.lastIndex += 1;
    }
    return false;
}

function collectRegexScriptLists(node, sources, visited = new Set(), depth = 0) {
    if (!node || typeof node !== 'object' || depth > 3 || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
        if (node.some(item => item && typeof item === 'object'
            && typeof item.findRegex === 'string' && Array.isArray(item.placement))) {
            sources.push(node);
        }
        return;
    }
    if (node.enabled === false || node.disabled === true) return;
    for (const value of Object.values(node)) {
        if (value && typeof value === 'object') {
            collectRegexScriptLists(value, sources, visited, depth + 1);
        }
    }
}

export function collectEnabledCotRegexScripts(context) {
    const sources = [];
    const presetExtensions = context?.chatCompletionSettings?.extensions;
    if (presetExtensions && typeof presetExtensions === 'object') {
        collectRegexScriptLists(presetExtensions, sources);
    }
    if (Array.isArray(context?.extensionSettings?.regex)) {
        sources.push(context.extensionSettings.regex);
    }
    const scripts = [];
    for (const list of sources) {
        for (const script of list) {
            if (!script || typeof script !== 'object' || script.disabled) continue;
            if (!Array.isArray(script.placement) || !script.placement.some(place => Number(place) === AI_OUTPUT_PLACEMENT)) continue;
            if (script.markdownOnly !== true) continue;
            if (typeof script.scriptName !== 'string' || !COT_REGEX_NAME_PATTERN.test(script.scriptName)) continue;
            if (typeof script.findRegex !== 'string' || !script.findRegex.trim()) continue;
            const replaceString = typeof script.replaceString === 'string' ? script.replaceString : '';
            if (!COT_BEAUTIFIER_MARKUP_PATTERN.test(replaceString)) continue;
            if (INLINE_MONOLOGUE_FIND_PATTERN.test(script.findRegex)
                || INLINE_MONOLOGUE_REPLACE_PATTERN.test(replaceString)) continue;
            scripts.push(script);
        }
    }
    return scripts;
}

export function hasEnabledCotRegexMatch(text, context) {
    if (typeof text !== 'string' || !text) return false;
    for (const script of collectEnabledCotRegexScripts(context)) {
        const regex = parseRegexScriptPattern(script.findRegex);
        if (regex && hasNonEmptyRegexMatch(regex, text)) return true;
    }
    return false;
}

export function parseAutoParseReasoning(text, context) {
    if (typeof text !== 'string' || !text) return null;
    const settings = context?.powerUserSettings?.reasoning;
    if (settings?.auto_parse !== true) return null;
    const substitute = typeof context?.substituteParams === 'function'
        ? value => String(context.substituteParams(value) ?? '')
        : value => String(value ?? '');
    const prefix = substitute(settings.prefix ?? '');
    const suffix = substitute(settings.suffix ?? '');
    if (!prefix || !suffix) return null;
    const regex = new RegExp(`^\\s*${escapeRegex(prefix)}([\\s\\S]*?)${escapeRegex(suffix)}`, 'u');
    const match = regex.exec(text);
    if (!match) return null;
    return {
        reasoning: match[1].trim(),
        content: text.slice(match[0].length).trim(),
        prefix,
        suffix,
    };
}

function hasCloseOnlyStartCotTag(text) {
    const match = CLOSE_ONLY_COT_TAG_REGEX.exec(text);
    if (!match) return false;
    const [, leading, tagName] = match;
    const openingPattern = new RegExp(`<${escapeRegex(tagName)}(?=[\\s>])`, 'iu');
    return !openingPattern.test(leading);
}

export function hasInBodyCot(text, context) {
    if (typeof text !== 'string' || !text) return false;
    for (const pattern of BUILTIN_COT_PATTERNS) {
        if (pattern.test(text)) return true;
    }
    if (hasCloseOnlyStartCotTag(text)) return true;
    return hasEnabledCotRegexMatch(text, context);
}

function getCurrentSwipeVariant(message) {
    const swipeId = message.swipe_id ?? 0;
    const variant = message.swipe_info?.[swipeId];
    return {
        swipeId,
        variant: variant && typeof variant === 'object' ? variant : null,
    };
}

function clearNativeReasoning(message) {
    message.extra ??= {};
    message.extra.reasoning = '';
    delete message.extra.reasoning_type;
    message.extra.reasoning_duration = null;
    const { variant } = getCurrentSwipeVariant(message);
    if (variant) {
        variant.extra ??= {};
        variant.extra.reasoning = '';
        delete variant.extra.reasoning_type;
        variant.extra.reasoning_duration = null;
    }
}

function applyFallbackAutoParse(message, parsed) {
    message.extra ??= {};
    message.extra.reasoning = parsed.reasoning;
    if (parsed.reasoning) {
        message.extra.reasoning_type = 'parsed';
    } else {
        delete message.extra.reasoning_type;
    }
    message.extra.reasoning_duration = null;
    message.mes = parsed.content;
    const { swipeId, variant } = getCurrentSwipeVariant(message);
    if (Array.isArray(message.swipes) && swipeId >= 0 && swipeId < message.swipes.length) {
        message.swipes[swipeId] = parsed.content;
    }
    if (variant) {
        variant.extra ??= {};
        variant.extra.reasoning = parsed.reasoning;
        if (parsed.reasoning) {
            variant.extra.reasoning_type = 'parsed';
        } else {
            delete variant.extra.reasoning_type;
        }
        variant.extra.reasoning_duration = null;
    }
}

function isMessageRendered(messageId) {
    if (typeof globalThis.document?.querySelector !== 'function') return true;
    return globalThis.document.querySelector(`.mes[mesid="${messageId}"], #chat [mesid="${messageId}"]`) !== null;
}

function safeUpdateMessageBlock(current, messageId, message) {
    if (!isMessageRendered(messageId)) return;
    try { current.updateMessageBlock?.(messageId, message); }
    catch (error) { console.warn('[Vertex PayGo] Could not update Gemini 4 message block.', error); }
}

function safeUpdateReasoningUI(current, messageId, options) {
    if (!isMessageRendered(messageId)) return;
    try {
        if (options === undefined) current.updateReasoningUI?.(messageId);
        else current.updateReasoningUI?.(messageId, options);
    } catch (error) {
        console.warn('[Vertex PayGo] Could not update Gemini 4 reasoning UI.', error);
    }
}

export function createGemini4ReasoningTracker({ context, getContext }) {
    let epoch = 0;
    let pending = null;
    let activePass = null;
    const resolveContext = typeof getContext === 'function' ? getContext : () => context;
    const events = context?.eventTypes ?? {};
    const eventSource = context?.eventSource;
    const reset = () => {
        epoch++;
        pending = null;
        activePass = null;
    };

    const preReceive = messageId => {
        const current = resolveContext();
        const entry = pending;
        if (!entry || entry.epoch !== epoch || entry.chat !== current?.chat
            || entry.chatId !== current?.getCurrentChatId?.()) return;
        const message = current.chat?.[messageId];
        if (!message || message.is_user || message.extra?.api !== entry.source
            || message.extra?.model !== entry.model) return;
        if (typeof message.mes !== 'string' || !message.mes || message.mes === '...') return;
        pending = null;

        const autoParsed = parseAutoParseReasoning(message.mes, current);
        const blockedByMarkdownCotRegex = autoParsed
            ? hasEnabledCotRegexMatch(message.mes, current)
            : false;

        if (autoParsed && !blockedByMarkdownCotRegex) {
            clearNativeReasoning(message);
            activePass = {
                epoch,
                chat: entry.chat,
                chatId: entry.chatId,
                messageId,
                message,
                mode: 'auto_parse',
                originalMes: message.mes,
            };
            return;
        }

        activePass = {
            epoch,
            chat: entry.chat,
            chatId: entry.chatId,
            messageId,
            message,
            mode: 'in_body_check',
            originalMes: message.mes,
        };
    };

    const postReceive = messageId => {
        const pass = activePass;
        const current = resolveContext();
        if (!pass || pass.epoch !== epoch || pass.chat !== current?.chat
            || pass.chatId !== current?.getCurrentChatId?.()) return;
        const message = current.chat?.[messageId];
        if (!message || pass.messageId !== messageId || pass.message !== message) return;
        activePass = null;

        if (pass.mode === 'auto_parse') {
            if (message.mes === pass.originalMes) {
                const fallbackParsed = parseAutoParseReasoning(message.mes, current);
                if (fallbackParsed) {
                    applyFallbackAutoParse(message, fallbackParsed);
                    safeUpdateMessageBlock(current, messageId, message);
                    safeUpdateReasoningUI(current, messageId);
                    current.saveChat?.();
                }
            }
            return;
        }

        if (hasInBodyCot(message.mes, current) && message.extra?.reasoning) {
            clearNativeReasoning(message);
            safeUpdateReasoningUI(current, messageId, { reset: true });
            current.saveChat?.();
        }
    };

    const registered = [];
    const register = (eventName, listener, method = 'on') => {
        if (!eventName || !eventSource) return;
        const fn = typeof eventSource[method] === 'function' ? eventSource[method] : eventSource.on;
        if (typeof fn !== 'function') return;
        fn.call(eventSource, eventName, listener);
        registered.push([eventName, listener]);
    };

    register(events.GENERATION_STARTED, reset, 'on');
    register(events.CHAT_CHANGED, reset, 'on');
    if (events.MESSAGE_RECEIVED) {
        if (typeof eventSource?.makeFirst === 'function') {
            register(events.MESSAGE_RECEIVED, preReceive, 'makeFirst');
            register(events.MESSAGE_RECEIVED, postReceive, typeof eventSource.makeLast === 'function' ? 'makeLast' : 'on');
        } else {
            const combinedReceive = (messageId, type) => {
                preReceive(messageId, type);
                postReceive(messageId, type);
            };
            register(events.MESSAGE_RECEIVED, combinedReceive, 'on');
        }
    }

    return {
        capture(data, background) {
            if (background) return null;
            const current = resolveContext();
            if (!Array.isArray(current?.chat)) return null;
            return {
                epoch,
                chat: current.chat,
                chatId: current.getCurrentChatId?.(),
                source: data?.chat_completion_source,
                model: data?.model,
            };
        },
        arm(token, response) {
            if (!token || !response?.ok || token.epoch !== epoch) return false;
            pending = { ...token };
            return true;
        },
        cleanup() {
            reset();
            for (const [eventName, listener] of registered) {
                eventSource?.removeListener?.(eventName, listener);
            }
            registered.length = 0;
        },
    };
}
