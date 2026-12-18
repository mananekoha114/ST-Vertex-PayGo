/* Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. https://mozilla.org/MPL/2.0/ */

/** Gemini 4 generation models (including Gemini Helium) that need the native compatibility route. */
export const GEMINI4_MODELS = Object.freeze([
    'gemini-helium',
    'gemini-4-helium',
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-4-carbon',
    'gemini-4-argon',
    'gemini-4-argon-cyber-permissive',
]);
export const GEMINI4_MODEL_LIMIT = 1048576;
export const isGemini4Model = model => GEMINI4_MODELS.includes(model);

/**
 * Gemini 4 generation models (including Gemini Helium and cyber-permissive
 * variants) support request-level cache_control opt-out and the upcoming
 * 1.25x implicit cache write rate.
 */
export function supportsCacheControlModel(model) {
    const normalized = String(model ?? '').trim().toLowerCase();
    return /^gemini-(?:4-|helium(?:$|-))/u.test(normalized);
}

// Servers that predate nativeGemini4Models only accept Argon natively.
const LEGACY_SERVER_MODELS = Object.freeze(['gemini-4-argon', 'gemini-4-argon-cyber-permissive']);

/** Whether a prepare response comes from a server that natively serves this model. */
export function serverSupportsNativeGemini4(prepared, model) {
    if (prepared?.nativeGemini4 !== true) return false;
    const models = Array.isArray(prepared.nativeGemini4Models) ? prepared.nativeGemini4Models : LEGACY_SERVER_MODELS;
    return models.includes(model);
}
