/*
 * Copyright (c) 2026 Mana Nekoha
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { CLIENT_VERSION, TIER } from '../src/constants.js';
import {
    MESSAGES,
    createLocalizer,
    formatMessage,
    getTierLabel,
    localizeError,
    localizeSupport,
    localizeValidation,
} from '../src/i18n.js';
import { MODEL_POLICY_SNAPSHOT } from '../src/model-policy.js';

async function readJson(relativePath) {
    return JSON.parse(await readFile(new URL(relativePath, import.meta.url), 'utf8'));
}

function getParameters(message) {
    return [...String(message).matchAll(/\{([a-zA-Z0-9_]+)\}/gu)].map(match => match[1]).sort();
}

test('manifest exposes exact SillyTavern locale IDs and package version matches', async () => {
    const [manifest, packageJson] = await Promise.all([
        readJson('../manifest.json'),
        readJson('../package.json'),
    ]);

    assert.deepEqual(manifest.i18n, {
        'default': 'locales/en.json',
        'en': 'locales/en.json',
        'zh-cn': 'locales/zh-cn.json',
        'zh-tw': 'locales/zh-tw.json',
    });
    assert.equal(manifest.version, packageJson.version);
    assert.equal(packageJson.version, CLIENT_VERSION);
});

test('every locale has exactly one non-empty string for every message key', async () => {
    const expectedKeys = Object.keys(MESSAGES).sort();

    for (const localePath of ['../locales/en.json', '../locales/zh-cn.json', '../locales/zh-tw.json']) {
        const locale = await readJson(localePath);
        assert.deepEqual(Object.keys(locale).sort(), expectedKeys, localePath);
        for (const [key, value] of Object.entries(locale)) {
            assert.equal(typeof value, 'string', `${localePath}: ${key}`);
            assert.notEqual(value.trim(), '', `${localePath}: ${key}`);
            assert.deepEqual(getParameters(value), getParameters(MESSAGES[key]), `${localePath}: ${key}`);
        }
    }
});

test('localizer uses namespaced translations and interpolates named parameters', () => {
    const calls = [];
    const localize = createLocalizer((fallback, key) => {
        calls.push({ fallback, key });
        return key === 'vertex_paygo.status.tier_global'
            ? '{tier} 计费将使用 global 端点。'
            : fallback;
    });

    assert.equal(
        localize('vertex_paygo.status.tier_global', { tier: 'Flex（灵活）' }),
        'Flex（灵活） 计费将使用 global 端点。',
    );
    assert.deepEqual(calls[0], {
        fallback: MESSAGES['vertex_paygo.status.tier_global'],
        key: 'vertex_paygo.status.tier_global',
    });
});

test('localizer safely falls back to English when translation is unavailable', () => {
    const localize = createLocalizer(() => { throw new Error('locale not loaded'); });
    assert.equal(localize('vertex_paygo.popup.tier_region.accept', { tier: 'Flex' }), 'Use Flex and global');
    assert.equal(formatMessage('Keep {tier}; preserve {unknown}.', { tier: 'Priority' }), 'Keep Priority; preserve {unknown}.');
});

test('policy and validation objects are localized by stable codes instead of English reasons', () => {
    const translations = {
        'vertex_paygo.tier.flex': 'Flex（灵活）',
        'vertex_paygo.policy.unverified': '未验证：{date}',
        'vertex_paygo.validation.global_required': '{tier} 必须使用 global',
    };
    const localize = createLocalizer((fallback, key) => translations[key] ?? fallback);

    assert.equal(getTierLabel(localize, TIER.FLEX), 'Flex（灵活）');
    assert.equal(
        localizeSupport(localize, { level: 'unverified', reason: 'raw English reason' }, TIER.FLEX),
        `未验证：${MODEL_POLICY_SNAPSHOT}`,
    );
    assert.equal(
        localizeSupport(localize, { level: 'unverified', snapshot: '2026-01-01' }, TIER.FLEX),
        '未验证：2026-01-01',
    );
    assert.equal(
        localizeValidation(localize, { code: 'TIER_REQUIRES_GLOBAL', message: 'raw English message' }, { tier: TIER.FLEX }),
        'Flex（灵活） 必须使用 global',
    );
});

test('server errors are localized by protocol code with unknown errors preserved', () => {
    const localize = createLocalizer((fallback, key) => (
        key === 'vertex_paygo.server_error.protocol' ? '需要协议 v{version}' : fallback
    ));

    assert.equal(localizeError(localize, { code: 'PROTOCOL_MISMATCH' }), '需要协议 v3');
    assert.equal(localizeError(localize, { code: 'LOG_TOO_LARGE' }), 'Server Plugin log exceeds the 5 MiB limit.');
    assert.equal(localizeError(localize, { code: 'INVALID_LOG_RESPONSE' }), 'Server Plugin returned an invalid log response.');
    assert.equal(localizeError(localize, new Error('opaque upstream failure')), 'opaque upstream failure');
});

test('HTTP diagnostics localize CSRF and non-JSON failures without rendering error pages', () => {
    const localize = createLocalizer();
    assert.match(localizeError(localize, { code: 'CSRF_REJECTED' }), /CSRF token \(HTTP 403\)/u);
    assert.match(localizeError(localize, { code: 'HTTP_ERROR', status: 502, responseFormat: 'non-json' }), /HTTP 502/u);
    const error = Object.assign(new Error('Credentials invalid.'), { code: 'HTTP_ERROR', status: 400, serverCode: 'INVALID_CREDENTIALS' });
    assert.match(localizeError(localize, error), /Credentials invalid.*HTTP 400.*INVALID_CREDENTIALS/u);
});

test('granular Vertex OAuth and missing-secret server codes localize across English and Chinese locales', async () => {
    const zhCn = await readJson('../locales/zh-cn.json');
    const localizeEn = createLocalizer();
    const localizeZh = createLocalizer((fallback, key) => zhCn[key] ?? fallback);

    const upstream500 = Object.assign(new Error('raw server message'), {
        code: 'HTTP_ERROR',
        status: 500,
        serverCode: 'VERTEX_OAUTH_UPSTREAM_ERROR',
        details: { upstreamStatus: 500 },
    });
    assert.match(localizeError(localizeEn, upstream500), /returned HTTP 500.*\(HTTP 500 \/ VERTEX_OAUTH_UPSTREAM_ERROR\)/u);
    assert.match(localizeError(localizeZh, upstream500), /返回了 HTTP 500.*\(HTTP 500 \/ VERTEX_OAUTH_UPSTREAM_ERROR\)/u);

    const rejected = Object.assign(new Error('raw server message'), {
        code: 'HTTP_ERROR',
        status: 400,
        serverCode: 'VERTEX_OAUTH_REJECTED',
        details: { upstreamStatus: 401, oauthError: 'invalid_grant', oauthDescription: 'Invalid JWT Signature.' },
    });
    assert.match(localizeError(localizeEn, rejected), /invalid_grant: Invalid JWT Signature\..*\(HTTP 400 \/ VERTEX_OAUTH_REJECTED\)/u);
    assert.match(localizeError(localizeZh, rejected), /invalid_grant: Invalid JWT Signature\..*系统时间.*\(HTTP 400 \/ VERTEX_OAUTH_REJECTED\)/u);

    const network = Object.assign(new Error('raw server message'), {
        code: 'HTTP_ERROR',
        status: 502,
        serverCode: 'VERTEX_OAUTH_NETWORK_FAILED',
        details: { networkCode: 'ECONNRESET' },
    });
    assert.match(localizeError(localizeZh, network), /ECONNRESET.*\(HTTP 502 \/ VERTEX_OAUTH_NETWORK_FAILED\)/u);

    const missingFull = Object.assign(new Error('raw server message'), {
        code: 'HTTP_ERROR',
        status: 400,
        serverCode: 'VERTEX_SECRET_MISSING',
        details: { authMode: 'full' },
    });
    assert.match(localizeError(localizeZh, missingFull), /服务账号 JSON.*\(HTTP 400 \/ VERTEX_SECRET_MISSING\)/u);

    const multiRegionExpress = Object.assign(new Error('raw server message'), {
        code: 'HTTP_ERROR',
        status: 400,
        serverCode: 'VERTEX_MULTI_REGION_REQUIRES_FULL_AUTH',
        details: { authMode: 'express', region: 'eu' },
    });
    assert.match(localizeError(localizeEn, multiRegionExpress), /“eu” requires Service Account \(Full\).*\(HTTP 400 \/ VERTEX_MULTI_REGION_REQUIRES_FULL_AUTH\)/u);
    assert.match(localizeError(localizeZh, multiRegionExpress), /“eu”仅支持服务账号（Full）.*\(HTTP 400 \/ VERTEX_MULTI_REGION_REQUIRES_FULL_AUTH\)/u);
    assert.match(
        localizeValidation(localizeZh, { code: 'MULTI_REGION_REQUIRES_FULL_AUTH', region: 'us' }),
        /“us”仅支持服务账号（Full）/u,
    );
    assert.match(
        localizeError(localizeEn, { code: 'CREDENTIAL_USAGE_UNSUPPORTED' }),
        /Update ST-Vertex-PayGo-Server and restart SillyTavern/u,
    );
    assert.match(
        localizeError(localizeZh, { code: 'CREDENTIAL_USAGE_UNSUPPORTED' }),
        /更新服务端插件 ST-Vertex-PayGo-Server 并重启 SillyTavern/u,
    );
});
