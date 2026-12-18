/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

export const EXTENSION_ID = 'vertex-paygo';
export const CLIENT_VERSION = '0.6.3';
export const CONFIG_VERSION = 1;
export const PROTOCOL_VERSION = 3;
export const REQUIRED_TRANSPORT = 'loopback-http';
export const CLIENT_LOG_MEDIA_TYPE = 'application/vnd.st-vertex-paygo.client-log+json';

export const VERTEX_SOURCE = 'vertexai';
export const AI_STUDIO_SOURCE = 'makersuite';

/** Google Cloud / AI Studio billing and pricing schedules follow Pacific Time. */
export const GOOGLE_BILLING_TIME_ZONE = 'America/Los_Angeles';

const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const googleCalendarDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: GOOGLE_BILLING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

export function isCalendarDate(value) {
    if (typeof value !== 'string' || !CALENDAR_DATE_PATTERN.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
}

/** Returns the YYYY-MM-DD calendar date in Google HQ time (America/Los_Angeles). */
export function getGoogleCalendarDate(value = Date.now()) {
    const ms = value instanceof Date ? value.getTime()
        : typeof value === 'number' ? value
        : typeof value === 'string' && value.trim() ? Date.parse(value)
        : NaN;
    if (!Number.isFinite(ms)) return null;
    const parts = googleCalendarDateFormatter.formatToParts(new Date(ms));
    const year = parts.find(part => part.type === 'year')?.value;
    const month = parts.find(part => part.type === 'month')?.value;
    const day = parts.find(part => part.type === 'day')?.value;
    return year && month && day ? `${year}-${month}-${day}` : null;
}

/** Vertex location IDs: global, multi-regions such as us/eu, or a single region. */
export const VERTEX_REGION_PATTERN = /^(?:global|[a-z0-9][a-z0-9-]{0,62})$/u;
export const VERTEX_MULTI_REGIONS = Object.freeze(['us', 'eu']);

export function isVertexMultiRegion(region) {
    return VERTEX_MULTI_REGIONS.includes(String(region ?? '').trim().toLowerCase());
}

export function isVertexPriorityRegion(region) {
    const normalized = String(region ?? '').trim().toLowerCase();
    return normalized === 'global' || VERTEX_MULTI_REGIONS.includes(normalized);
}

export function isVertexTierRegionAllowed(tier, region) {
    const normalizedTier = String(tier ?? '').trim().toLowerCase();
    const normalizedRegion = String(region ?? '').trim().toLowerCase();
    if (normalizedTier === 'flex') return normalizedRegion === 'global';
    if (normalizedTier === 'priority') return isVertexPriorityRegion(normalizedRegion);
    return true;
}

export function serverSupportsVertexMultiRegion(prepared, region) {
    const normalized = String(region ?? '').trim().toLowerCase();
    return Array.isArray(prepared?.vertexMultiRegions) && prepared.vertexMultiRegions.includes(normalized);
}

export function serverSupportsVertexPriorityMultiRegion(prepared, region) {
    const normalized = String(region ?? '').trim().toLowerCase();
    return Array.isArray(prepared?.vertexPriorityMultiRegions) && prepared.vertexPriorityMultiRegions.includes(normalized);
}

export function serverSupportsCacheControl(prepared) {
    return prepared?.supportsCacheControl === true;
}

export function serverSupportsCacheWritePricing(info) {
    return info?.supportsCacheWritePricing === true || info?.capabilities?.cacheWritePricing === true;
}

export function isGoogleSource(source) {
    return source === VERTEX_SOURCE || source === AI_STUDIO_SOURCE;
}

export const TIER = Object.freeze({
    STANDARD: 'standard',
    FLEX: 'flex',
    PRIORITY: 'priority',
});

export const CACHE_CONTROL = Object.freeze({
    DEFAULT: 'default',
    OFF: 'off',
});

export const DEFAULT_STATE = Object.freeze({
    version: CONFIG_VERSION,
    tier: TIER.STANDARD,
    paygoOnly: false,
    cacheControl: CACHE_CONTROL.DEFAULT,
});

export const SERVER_ROUTES = Object.freeze({
    HEALTH: '/api/plugins/vertex-paygo/health',
    PREPARE: '/api/plugins/vertex-paygo/prepare',
    REJECTED: '/api/plugins/vertex-paygo/rejected',
    LOGS: '/api/plugins/vertex-paygo/logs',
    CLIENT_LOG: '/api/plugins/vertex-paygo/logs/client',
    USAGE: '/api/plugins/vertex-paygo/usage',
    UPDATE: '/api/plugins/vertex-paygo/update',
    UPDATE_STATUS: '/api/plugins/vertex-paygo/update/status',
    DATA_BACKUPS: '/api/plugins/vertex-paygo/data-backups',
    DATA_RESTORE: '/api/plugins/vertex-paygo/data-restore',
    DATA_RESTORE_CANCEL: '/api/plugins/vertex-paygo/data-restore/cancel',
    OPENAI_BRIDGE: '/api/plugins/vertex-paygo/openai-bridge',
    OPENAI_BRIDGE_LOGS: '/api/plugins/vertex-paygo/openai-bridge/logs',
    OPENAI_BRIDGE_LOGS_CLEAR: '/api/plugins/vertex-paygo/openai-bridge/logs/clear',
});

export const HEALTH_TIMEOUT_MS = 5_000;
export const LOG_TIMEOUT_MS = 5_000;
export const MAX_LOG_RESPONSE_BYTES = 5 * 1024 * 1024;
// Bridge logs can retain 20 MiB, plus the JSON response envelope.
export const MAX_BRIDGE_LOG_RESPONSE_BYTES = 21 * 1024 * 1024;
export const BRIDGE_LOG_TIMEOUT_MS = 30_000;
// Full service-account authentication may need an OAuth token exchange before
// the ticket can be issued.
export const PREPARE_TIMEOUT_MS = 30_000;
// A check clones both repositories before it can decide anything, and starting
// an update only acknowledges a job that keeps running in the background.
export const UPDATE_CHECK_TIMEOUT_MS = 120_000;
export const UPDATE_START_TIMEOUT_MS = 10_000;
export const UPDATE_STATUS_TIMEOUT_MS = 10_000;
export const UPDATE_POLL_INTERVAL_MS = 1_000;
