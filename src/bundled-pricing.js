/*
 * Copyright (c) 2026 Mana Nekoha
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0.
 * Pricing verified 2026-12-01. Vertex AI entries use the published Global base rates.
 * Since 2026-07-01 the Vertex pricing page charges non-global endpoints
 * (single regions and the us/eu multi-regions) 1.1x the global rate for
 * generally available Gemini 3 and later models. Their Vertex Standard
 * entries nest that rate as "regional"; preview models and Gemini 2.5 list
 * one price for every endpoint. Flex and Priority require global here, so
 * they carry no regional rate.
 * Gemini 4 Carbon and Argon promotional rates ended 2026-11-30 and switched
 * to their published permanent rates on 2026-12-01, matching their
 * cyber-permissive variants. No Gemini 4 model supports Vertex Flex PayGo.
 * Google AI Studio routes gemini-3.7-flash and (since 2026-12-01)
 * gemini-2.5-pro to gemini-3.8-flash, gemini-3.5-flash to gemini-3.6-flash,
 * and (since 2026-12-01) gemini-2.5-flash to gemini-3.5-flash-lite, so those
 * AI Studio IDs keep their Flex support and are priced at the routed model's
 * rates.
 */

export const BUNDLED_PRICING = {
    updatedAt: '2026-12-01',
    currency: 'USD',
    unit: 'per_million_tokens',
    entries: [
        { source: 'vertexai', model: 'gemini-4-neon', tier: 'standard', input: 3, cachedInput: 0.15, output: 15, regional: { input: 3.3, cachedInput: 0.165, output: 16.5 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-neon', tier: 'priority', input: 5.4, cachedInput: 0.27, output: 27, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-neon-cyber-permissive', tier: 'standard', input: 3, cachedInput: 0.15, output: 15, regional: { input: 3.3, cachedInput: 0.165, output: 16.5 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-neon-cyber-permissive', tier: 'priority', input: 5.4, cachedInput: 0.27, output: 27, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-hydrogen', tier: 'standard', input: 1.5, cachedInput: 0.075, output: 7.5, regional: { input: 1.65, cachedInput: 0.0825, output: 8.25 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-hydrogen', tier: 'priority', input: 2.7, cachedInput: 0.135, output: 13.5, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-carbon', tier: 'standard', input: 4, cachedInput: 0.2, output: 20, regional: { input: 4.4, cachedInput: 0.22, output: 22 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-carbon', tier: 'priority', input: 7.2, cachedInput: 0.36, output: 36, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-carbon-cyber-permissive', tier: 'standard', input: 4, cachedInput: 0.2, output: 20, regional: { input: 4.4, cachedInput: 0.22, output: 22 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-carbon-cyber-permissive', tier: 'priority', input: 7.2, cachedInput: 0.36, output: 36, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-argon', tier: 'standard', input: 4, cachedInput: 0.2, output: 20, regional: { input: 4.4, cachedInput: 0.22, output: 22 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-argon', tier: 'priority', input: 7.2, cachedInput: 0.36, output: 36, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-argon-cyber-permissive', tier: 'standard', input: 4, cachedInput: 0.2, output: 20, regional: { input: 4.4, cachedInput: 0.22, output: 22 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-4-argon-cyber-permissive', tier: 'priority', input: 7.2, cachedInput: 0.36, output: 36, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.8-flash-cyber', tier: 'standard', input: 1.5, cachedInput: 0.15, output: 7.5, regional: { input: 1.65, cachedInput: 0.165, output: 8.25 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.8-flash-cyber', tier: 'flex', input: 0.75, cachedInput: 0.075, output: 3.75, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.8-flash-cyber', tier: 'priority', input: 2.7, cachedInput: 0.27, output: 13.5, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.8-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, regional: { input: 0.825, cachedInput: 0.0825, output: 4.125 }, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.8-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.8-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.7-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, regional: { input: 0.825, cachedInput: 0.0825, output: 4.125 }, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.7-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.7-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.6-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, regional: { input: 0.825, cachedInput: 0.0825, output: 4.125 }, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.6-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.6-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.5-flash', tier: 'standard', input: 1.5, cachedInput: 0.15, output: 9, regional: { input: 1.65, cachedInput: 0.165, output: 9.9 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.5-flash', tier: 'flex', input: 0.75, cachedInput: 0.075, output: 4.5, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.5-flash', tier: 'priority', input: 2.7, cachedInput: 0.27, output: 16.2, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.5-flash-lite', tier: 'standard', input: 0.3, cachedInput: 0.03, output: 2.5, regional: { input: 0.33, cachedInput: 0.033, output: 2.75 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.5-flash-lite', tier: 'flex', input: 0.15, cachedInput: 0.015, output: 1.25, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.5-flash-lite', tier: 'priority', input: 0.54, cachedInput: 0.054, output: 4.5, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.1-flash-lite', tier: 'standard', input: 0.25, cachedInput: 0.025, output: 1.5, regional: { input: 0.275, cachedInput: 0.0275, output: 1.65 }, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.1-flash-lite', tier: 'flex', input: 0.125, cachedInput: 0.0125, output: 0.75, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.1-flash-lite', tier: 'priority', input: 0.45, cachedInput: 0.045, output: 2.7, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.1-pro-preview', tier: 'standard', input: 2, cachedInput: 0.2, output: 12, longContextThreshold: 200000, longInput: 4, longCachedInput: 0.4, longOutput: 18, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3.1-pro-preview', tier: 'priority', input: 3.6, cachedInput: 0.36, output: 21.6, longContextThreshold: 200000, longInput: 7.2, longCachedInput: 0.72, longOutput: 32.4, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3-flash-preview', tier: 'standard', input: 0.5, cachedInput: 0.05, output: 3, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-3-flash-preview', tier: 'priority', input: 0.9, cachedInput: 0.09, output: 5.4, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-2.5-pro', tier: 'standard', input: 1.25, cachedInput: 0.125, output: 10, longContextThreshold: 200000, longInput: 2.5, longCachedInput: 0.25, longOutput: 15, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-2.5-pro', tier: 'priority', input: 2.25, cachedInput: 0.225, output: 18, longContextThreshold: 200000, longInput: 4.5, longCachedInput: 0.45, longOutput: 27, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-2.5-flash', tier: 'standard', input: 0.3, cachedInput: 0.03, output: 2.5, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-2.5-flash', tier: 'priority', input: 0.54, cachedInput: 0.054, output: 4.5, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-2.5-flash-lite', tier: 'standard', input: 0.1, cachedInput: 0.01, output: 0.4, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'vertexai', model: 'gemini-2.5-flash-lite', tier: 'priority', input: 0.18, cachedInput: 0.018, output: 0.72, sourceUrl: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing' },
        { source: 'makersuite', model: 'gemini-4-neon', tier: 'standard', input: 3, cachedInput: 0.15, output: 15, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-neon', tier: 'flex', input: 1.5, cachedInput: 0.075, output: 7.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-neon', tier: 'priority', input: 5.4, cachedInput: 0.27, output: 27, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-hydrogen', tier: 'standard', input: 1.5, cachedInput: 0.075, output: 7.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-hydrogen', tier: 'flex', input: 0.75, cachedInput: 0.0375, output: 3.75, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-hydrogen', tier: 'priority', input: 2.7, cachedInput: 0.135, output: 13.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-carbon', tier: 'standard', input: 4, cachedInput: 0.2, output: 20, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-carbon', tier: 'flex', input: 2, cachedInput: 0.1, output: 10, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-carbon', tier: 'priority', input: 7.2, cachedInput: 0.36, output: 36, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-argon', tier: 'standard', input: 4, cachedInput: 0.2, output: 20, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-argon', tier: 'flex', input: 2, cachedInput: 0.1, output: 10, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-4-argon', tier: 'priority', input: 7.2, cachedInput: 0.36, output: 36, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.8-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.8-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.8-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.7-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.7-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.7-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.6-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.6-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.6-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.5-flash', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.5-flash', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.5-flash', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.5-flash-lite', tier: 'standard', input: 0.3, cachedInput: 0.03, output: 2.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.5-flash-lite', tier: 'flex', input: 0.15, cachedInput: 0.02, output: 1.25, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.5-flash-lite', tier: 'priority', input: 0.54, cachedInput: 0.05, output: 4.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.1-flash-lite', tier: 'standard', input: 0.25, cachedInput: 0.025, output: 1.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.1-flash-lite', tier: 'flex', input: 0.125, cachedInput: 0.0125, output: 0.75, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.1-flash-lite', tier: 'priority', input: 0.45, cachedInput: 0.045, output: 2.7, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.1-pro-preview', tier: 'standard', input: 2, cachedInput: 0.2, output: 12, longContextThreshold: 200000, longInput: 4, longCachedInput: 0.4, longOutput: 18, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.1-pro-preview', tier: 'flex', input: 1, cachedInput: 0.2, output: 6, longContextThreshold: 200000, longInput: 2, longCachedInput: 0.4, longOutput: 9, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3.1-pro-preview', tier: 'priority', input: 3.6, cachedInput: 0.36, output: 21.6, longContextThreshold: 200000, longInput: 7.2, longCachedInput: 0.72, longOutput: 32.4, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3-flash-preview', tier: 'standard', input: 0.5, cachedInput: 0.05, output: 3, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3-flash-preview', tier: 'flex', input: 0.25, cachedInput: 0.05, output: 1.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-3-flash-preview', tier: 'priority', input: 0.9, cachedInput: 0.09, output: 5.4, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-pro', tier: 'standard', input: 0.75, cachedInput: 0.075, output: 3.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-pro', tier: 'flex', input: 0.375, cachedInput: 0.0375, output: 1.875, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-pro', tier: 'priority', input: 1.35, cachedInput: 0.135, output: 6.75, validUntil: '2026-12-31', sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-flash', tier: 'standard', input: 0.3, cachedInput: 0.03, output: 2.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-flash', tier: 'flex', input: 0.15, cachedInput: 0.02, output: 1.25, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-flash', tier: 'priority', input: 0.54, cachedInput: 0.05, output: 4.5, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-flash-lite', tier: 'standard', input: 0.1, cachedInput: 0.01, output: 0.4, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-flash-lite', tier: 'flex', input: 0.05, cachedInput: 0.01, output: 0.2, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
        { source: 'makersuite', model: 'gemini-2.5-flash-lite', tier: 'priority', input: 0.18, cachedInput: 0.018, output: 0.72, sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing' },
    ],
};
