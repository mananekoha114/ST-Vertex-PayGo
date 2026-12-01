import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { discoverHosts, editConfig, install, parseArgs, safePath } from '../scripts/install.mjs';
import { normalizeHostAnswer, onlineOptions } from '../scripts/install-online.mjs';

const require = createRequire(import.meta.url);
const yaml = require('yaml');
const yamlRoot = path.dirname(require.resolve('yaml/package.json'));
const front = 'ST-Vertex-PayGo';
const server = 'ST-Vertex-PayGo-Server';
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const json = (p, value) => put(p, JSON.stringify(value));
function copyTree(from, to) {
    if (fs.statSync(from).isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
    } else fs.copyFileSync(from, to);
}

function fixture(t, name = 'sillytavern', tempRoot = os.tmpdir()) {
    // macOS aliases /var to /private/var; fault injection must use the same
    // canonical paths as the installer so rollback checks actually run.
    const base = fs.realpathSync(fs.mkdtempSync(path.join(tempRoot, 'paygo installer 测试 ')));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const host = path.join(base, 'host with spaces');
    const source = path.join(base, 'source');
    json(path.join(host, 'package.json'), {
        name,
        version: name === 'luker' ? '2.7.0' : name === '@funnycups/luker' ? '2.10.0' : '1.18.0',
    });
    for (const file of ['server.js', 'src/plugin-loader.js', 'src/endpoints/google.js']) put(path.join(host, file), '');
    fs.mkdirSync(path.join(host, 'public/scripts/extensions'), { recursive: true });
    copyTree(yamlRoot, path.join(host, 'node_modules/yaml'));
    put(path.join(host, 'config.yaml'), '# keep comment\r\ndataRoot: ./data\r\nenableServerPlugins: false # plugins\r\nlisten: false\r\n');
    json(path.join(source, front, 'manifest.json'), { display_name: 'Vertex AI PayGo Tiers', js: 'index.js', css: 'style.css' });
    json(path.join(source, front, 'package.json'), { name: 'st-vertex-paygo', version: '0.4.0' });
    put(path.join(source, front, 'index.js'), '// new frontend');
    put(path.join(source, front, 'style.css'), '');
    json(path.join(source, server, 'package.json'), { name: 'st-vertex-paygo-server', main: 'index.cjs', version: '0.4.0' });
    put(path.join(source, server, 'index.cjs'), '// new server');
    const options = { host, 'local-source': source, branch: 'main' };
    return { base, host, source, options, frontend: path.join(host, 'public/scripts/extensions/third-party', front), backend: path.join(host, 'plugins', server) };
}
const quiet = () => {};

test('CLI rejects removed components, missing values and invalid refs', () => {
    assert.equal(parseArgs(['--host', 'a b', '--dry-run']).host, 'a b');
    for (const args of [['--with-direct-event'], ['--bootstrap'], ['--host'], ['--branch', '../x']]) assert.throws(() => parseArgs(args));
});

test('online options preserve explicit choices and validate environment input', () => {
    assert.deepEqual(parseArgs(['--update']), { update: true });
    assert.equal(onlineOptions(['--update'], {}).branch, undefined);
    assert.equal(onlineOptions(['--update'], { PAYGO_BRANCH: 'release' }).branch, 'release');
    assert.equal(onlineOptions(['--update'], { PAYGO_MODE: 'commit' }).mode, 'commit');
    assert.equal(onlineOptions(['--update'], { PAYGO_TAG: 'v0.4.0' }).tag, 'v0.4.0');
    assert.throws(() => onlineOptions(['--update'], { PAYGO_MODE: 'commit', PAYGO_TAG: 'v0.4.0' }), /cannot be combined/);
    assert.equal(parseArgs(['--frontend-commit', 'abc1234'])['frontend-commit'], 'abc1234');
    assert.throws(() => parseArgs(['--frontend-commit', 'not-a-sha']), /hexadecimal/);
    assert.throws(() => parseArgs(['--component', 'server', '--frontend-commit', 'abc1234']), /cannot be used/);
    assert.throws(() => parseArgs(['--component', 'everything']), /frontend, server or all/);
    assert.equal(onlineOptions(['--update'], { PAYGO_COMPONENT: 'server' }).component, 'server');
    assert.throws(() => onlineOptions(['--update'], { PAYGO_COMPONENT: 'both' }), /frontend, server or all/);
    assert.deepEqual(onlineOptions([], { PAYGO_HOST: '/my host', PAYGO_BRANCH: 'feat/bridge', PAYGO_DRY_RUN: '1' }), {
        host: '/my host', branch: 'feat/bridge', 'dry-run': true,
    });
    assert.equal(onlineOptions(['--host', 'explicit', '--branch', 'main'], { PAYGO_HOST: 'ignored', PAYGO_BRANCH: 'ignored' }).host, 'explicit');
    assert.equal(onlineOptions(['--branch', 'main'], { PAYGO_BRANCH: 'ignored' }).branch, 'main');
    assert.throws(() => onlineOptions([], { PAYGO_BRANCH: '../bad' }), /Invalid branch/);
    assert.throws(() => onlineOptions([], { PAYGO_DRY_RUN: 'yes' }), /0 or 1/);
    assert.equal(normalizeHostAnswer('2', ['/first', '/second']), '/second');
    assert.equal(normalizeHostAnswer('"some path"'), path.resolve('some path'));
    assert.throws(() => normalizeHostAnswer(''), /cancelled/);
});

test('online entry auto-detects the current host without reading piped input', t => {
    const f = fixture(t);
    const script = fileURLToPath(new URL('../scripts/install-online.mjs', import.meta.url));
    const env = { ...process.env, PAYGO_DRY_RUN: '1' };
    delete env.PAYGO_HOST;
    const result = spawnSync(process.execPath, [script, '--local-source', f.source], {
        cwd: f.host, encoding: 'utf8', env, input: 'THIS IS NOT A HOST PATH\n',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Dry run complete/);
    assert.equal(fs.existsSync(f.frontend), false);
});

test('YAML edit preserves comments, CRLF and unrelated semantic values', () => {
    const text = '# hello\r\nenableServerPlugins: false # trailing\r\nlisten: false\r\nnested: { port: 1234 }\r\n';
    const { next } = editConfig(text, yaml);
    assert.match(next, /# hello\r\n/);
    assert.match(next, /true # trailing/);
    assert.deepEqual(yaml.parse(next), { enableServerPlugins: true, listen: false, nested: { port: 1234 } });
    assert.equal(editConfig(next, yaml).next, next);
    assert.throws(() => editConfig('enableServerPlugins: true\nenableServerPlugins: false\n', yaml), /Invalid YAML/);
    assert.throws(() => editConfig('extensions:\n  enabled: false\n', yaml), /extensions.enabled/);
});

test('dry run performs no writes, install copies both components and updates only config setting', t => {
    const f = fixture(t);
    const before = fs.readFileSync(path.join(f.host, 'config.yaml'), 'utf8');
    install({ ...f.options, 'dry-run': true }, quiet);
    assert.equal(fs.existsSync(f.frontend), false);
    assert.equal(fs.existsSync(path.join(f.host, '.paygo-install-backups')), false);
    assert.equal(fs.readFileSync(path.join(f.host, 'config.yaml'), 'utf8'), before);
    put(path.join(f.source, front, '.env'), 'DO_NOT_COPY');
    install(f.options, quiet);
    assert.match(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), /new server/);
    assert.equal(fs.existsSync(path.join(f.frontend, '.env')), false);
    assert.equal(yaml.parse(fs.readFileSync(path.join(f.host, 'config.yaml'), 'utf8')).enableServerPlugins, true);
    const backup = path.join(f.host, '.paygo-install-backups', fs.readdirSync(path.join(f.host, '.paygo-install-backups'))[0]);
    assert.equal(fs.readFileSync(path.join(backup, 'config.yaml'), 'utf8'), before);
    assert.equal(fs.existsSync(path.join(f.host, '.paygo-install.lock')), false);
    assert.throws(() => install(f.options, quiet), /replace-modified/);
    put(path.join(f.frontend, 'my-local-change.txt'), 'keep me');
    install({ ...f.options, 'replace-modified': true }, quiet);
    const backups = fs.readdirSync(path.join(f.host, '.paygo-install-backups'));
    assert.ok(backups.some(b => fs.existsSync(path.join(f.host, '.paygo-install-backups', b, front, 'my-local-change.txt'))));
});

test('a config activation failure restores both old plugins and original config', t => {
    const f = fixture(t);
    install(f.options, quiet);
    put(path.join(f.frontend, 'index.js'), '// previous frontend');
    put(path.join(f.backend, 'index.cjs'), '// previous server');
    put(path.join(f.host, 'config.yaml'), 'enableServerPlugins: false\n');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
        if (from.endsWith('config.yaml.tmp')) throw new Error('simulated disk failure');
        return rename(from, to);
    };
    try { assert.throws(() => install({ ...f.options, 'replace-modified': true }, quiet), /simulated disk failure/); }
    finally { fs.renameSync = rename; }
    assert.equal(fs.readFileSync(path.join(f.frontend, 'index.js'), 'utf8'), '// previous frontend');
    assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// previous server');
    assert.equal(fs.readFileSync(path.join(f.host, 'config.yaml'), 'utf8'), 'enableServerPlugins: false\n');
    assert.equal(fs.existsSync(path.join(f.host, '.paygo-install.lock')), false);
});

test('invalid second payload leaves the first plugin untouched', t => {
    const f = fixture(t);
    fs.rmSync(path.join(f.source, server, 'index.cjs'));
    assert.throws(() => install(f.options, quiet), /entry/);
    assert.equal(fs.existsSync(f.frontend), false);
});

test('user-level renamed PayGo copy blocks a duplicate global installation', t => {
    const f = fixture(t);
    copyTree(path.join(f.source, front), path.join(f.host, 'data/default-user/extensions/old-paygo'));
    assert.throws(() => install(f.options, quiet), /Duplicate ST-Vertex-PayGo/);
});

test('Luker paths come from config and duplicate scans use them', t => {
    for (const hostName of ['luker', '@funnycups/luker']) {
        const f = fixture(t, hostName);
        put(path.join(f.host, 'config.yaml'), 'serverPluginsPath: ./custom/server\nglobalExtensionsPath: ./custom/frontend\nenableServerPlugins: false\n');
        install(f.options, quiet);
        assert.ok(fs.existsSync(path.join(f.host, 'custom/server', server, 'index.cjs')));
        assert.ok(fs.existsSync(path.join(f.host, 'custom/frontend', front, 'index.js')));
        fs.renameSync(path.join(f.host, 'custom/frontend', front), path.join(f.host, 'custom/frontend/old-copy'));
        assert.throws(() => install({ ...f.options, 'replace-modified': true }, quiet), /Duplicate/);
    }
});

test('Luker Desktop layout resolves external userData, honors data-location.json and guards uninitialized setups', t => {
    const f = fixture(t, '@funnycups/luker');
    const appDir = path.join(f.base, 'Programs/luker-desktop');
    const backendRoot = path.join(appDir, 'resources/luker');
    copyTree(f.host, backendRoot);
    fs.rmSync(path.join(backendRoot, 'config.yaml'));
    put(path.join(backendRoot, 'default/config.yaml'), 'dataRoot: ./data\nserverPluginsPath: ./plugins\nglobalExtensionsPath: ./public/scripts/extensions/third-party\nenableServerPlugins: false\n');
    put(path.join(appDir, 'resources/app.asar'), 'asar-placeholder');
    const appData = path.join(f.base, 'AppData/Roaming');
    const localAppData = path.join(f.base, 'AppData/Local');
    fs.mkdirSync(path.join(localAppData, 'Programs'), { recursive: true });
    copyTree(appDir, path.join(localAppData, 'Programs/luker-desktop'));
    const installedAppDir = path.join(localAppData, 'Programs/luker-desktop');
    const defaultUserData = path.join(appData, 'Luker');
    const ctx = {
        platform: 'win32',
        homedir: f.base,
        cwd: f.base,
        env: { APPDATA: appData, LOCALAPPDATA: localAppData, PATH: '' },
    };

    // Uninitialized Luker Desktop must not bypass first-run data directory selection.
    assert.deepEqual(discoverHosts(ctx), []);
    assert.throws(() => install({ host: installedAppDir, 'local-source': f.source, branch: 'main' }, quiet, ctx), /not initialized/);

    // Stock config.yaml copied by Luker Desktop keeps ./public/scripts/... while CLI args use extensions/third-party.
    put(path.join(defaultUserData, 'config.yaml'), '# desktop config\ndataRoot: ./data\nserverPluginsPath: ./plugins\nglobalExtensionsPath: ./public/scripts/extensions/third-party\nenableServerPlugins: false\n');
    fs.mkdirSync(path.join(defaultUserData, 'data'), { recursive: true });
    assert.deepEqual(discoverHosts(ctx), [installedAppDir]);
    install({ 'local-source': f.source, branch: 'main' }, quiet, ctx);
    assert.ok(fs.existsSync(path.join(defaultUserData, 'extensions/third-party', front, 'index.js')));
    assert.ok(fs.existsSync(path.join(defaultUserData, 'plugins', server, 'index.cjs')));
    assert.equal(fs.existsSync(path.join(defaultUserData, 'public')), false);
    assert.equal(fs.existsSync(path.join(installedAppDir, 'resources/luker/plugins')), false);
    assert.equal(yaml.parse(fs.readFileSync(path.join(defaultUserData, 'config.yaml'), 'utf8')).enableServerPlugins, true);

    // Passing the Luker data directory directly updates the installed components in place.
    put(path.join(f.source, front, 'index.js'), '// updated desktop frontend');
    put(path.join(f.source, server, 'index.cjs'), '// updated desktop server');
    install({ host: defaultUserData, 'local-source': f.source, update: true, 'replace-modified': true }, quiet, ctx);
    assert.equal(fs.readFileSync(path.join(defaultUserData, 'extensions/third-party', front, 'index.js'), 'utf8'), '// updated desktop frontend');

    // Moved data directory recorded in data-location.json is followed from both app and defaultUserData paths.
    const movedData = path.join(f.base, 'Custom Luker Data');
    put(path.join(movedData, 'config.yaml'), 'enableServerPlugins: false\n');
    fs.mkdirSync(path.join(movedData, 'data'), { recursive: true });
    json(path.join(defaultUserData, 'data-location.json'), { version: 1, userData: movedData, pendingMoveTo: path.join(f.base, 'Pending'), pendingMoveToIdentity: '1:2' });
    assert.throws(() => install({ host: installedAppDir, 'local-source': f.source, branch: 'main' }, quiet, ctx), /unfinished data directory migration/);
    json(path.join(defaultUserData, 'data-location.json'), { version: 1, userData: movedData });
    install({ host: defaultUserData, 'local-source': f.source, branch: 'main' }, quiet, ctx);
    assert.ok(fs.existsSync(path.join(movedData, 'extensions/third-party', front, 'index.js')));
    assert.ok(fs.existsSync(path.join(movedData, 'plugins', server, 'index.cjs')));
});

test('Luker global npm CLI layout and macOS shared workspace discovery work cleanly', t => {
    const f = fixture(t, '@funnycups/luker');
    const npmPrefix = path.join(f.base, 'npm-global');
    const globalPkg = path.join(npmPrefix, 'node_modules/@funnycups/luker');
    copyTree(f.host, globalPkg);
    fs.rmSync(path.join(globalPkg, 'config.yaml'));
    put(path.join(globalPkg, 'default/config.yaml'), 'dataRoot: ./data\nserverPluginsPath: ./plugins\nglobalExtensionsPath: ./public/scripts/extensions/third-party\nenableServerPlugins: false\n');
    put(path.join(npmPrefix, 'luker.cmd'), '@echo off\r\n');
    const appData = path.join(f.base, 'Roaming');
    const localAppData = path.join(f.base, 'Local');
    const winGlobalData = path.join(localAppData, 'Luker/Data');
    const winCtx = {
        platform: 'win32',
        homedir: f.base,
        cwd: f.base,
        env: { APPDATA: appData, LOCALAPPDATA: localAppData, PATH: npmPrefix },
    };

    // Explicit --host to @funnycups/luker initializes global config.yaml from default/config.yaml.
    install({ host: globalPkg, 'local-source': f.source, branch: 'main', 'dry-run': true }, quiet, winCtx);
    assert.equal(fs.existsSync(winGlobalData), false);
    install({ host: globalPkg, 'local-source': f.source, branch: 'main' }, quiet, winCtx);
    assert.ok(fs.existsSync(path.join(winGlobalData, 'extensions/third-party', front, 'index.js')));
    assert.ok(fs.existsSync(path.join(winGlobalData, 'plugins', server, 'index.cjs')));
    assert.equal(yaml.parse(fs.readFileSync(path.join(winGlobalData, 'config.yaml'), 'utf8')).enableServerPlugins, true);
    assert.deepEqual(discoverHosts(winCtx), [globalPkg]);

    // On macOS, Luker.app and global CLI share ~/Library/Application Support/Luker without duplicate host conflict.
    const macApp = path.join(f.base, 'Applications/Luker.app');
    copyTree(globalPkg, path.join(macApp, 'Contents/Resources/luker'));
    put(path.join(macApp, 'Contents/Resources/app.asar'), 'asar');
    const binDir = path.join(f.base, 'bin');
    put(path.join(binDir, 'luker'), '#!/bin/sh\n');
    copyTree(globalPkg, path.join(f.base, 'lib/node_modules/@funnycups/luker'));
    const macData = path.join(f.base, 'Library/Application Support/Luker');
    put(path.join(macData, 'config.yaml'), 'enableServerPlugins: false\n');
    const macCtx = {
        platform: 'darwin',
        homedir: f.base,
        cwd: f.base,
        env: { PATH: binDir },
    };
    assert.equal(discoverHosts(macCtx).length, 1);
    install({ host: macApp, 'local-source': f.source, branch: 'main' }, quiet, macCtx);
    assert.ok(fs.existsSync(path.join(macData, 'extensions/third-party', front, 'index.js')));
});

test('unsupported hosts, versions, escaping paths and concurrent runs are refused', t => {
    const f = fixture(t);
    assert.throws(() => safePath(f.host, path.join(f.host, '../outside')), /Unsafe/);
    assert.throws(() => install({ ...f.options, config: '../outside.yaml' }, quiet), /Unsafe/);
    fs.mkdirSync(path.join(f.host, '.paygo-install.lock'));
    assert.throws(() => install(f.options, quiet), /incomplete installation/);
    fs.rmdirSync(path.join(f.host, '.paygo-install.lock'));
    json(path.join(f.host, 'package.json'), { name: 'tauritavern', version: '9.0.0' });
    assert.throws(() => install(f.options, quiet), /Not a supported/);
    json(path.join(f.host, 'package.json'), { name: 'sillytavern', version: '1.15.9' });
    assert.throws(() => install(f.options, quiet), /requires >=/);
    json(path.join(f.host, 'package.json'), { name: '@funnycups/luker', version: '2.6.9' });
    assert.throws(() => install(f.options, quiet), /requires >=/);
});

test('fresh config is created from host defaults', t => {
    const f = fixture(t);
    fs.renameSync(path.join(f.host, 'config.yaml'), path.join(f.host, 'default-config.yaml'));
    put(path.join(f.host, 'default/config.yaml'), '# defaults\nenableServerPlugins: false\nlisten: false\n');
    install(f.options, quiet);
    assert.equal(yaml.parse(fs.readFileSync(path.join(f.host, 'config.yaml'), 'utf8')).listen, false);
});

test('native launcher forwards paths with spaces from an unrelated working directory', t => {
    const f = fixture(t);
    const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const args = ['--host', f.host, '--local-source', f.source, '--dry-run'];
    const command = process.platform === 'win32' ? 'powershell.exe' : 'sh';
    const launcherArgs = process.platform === 'win32'
        ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repository, 'install.ps1'), ...args]
        : [path.join(repository, 'install.sh'), ...args];
    const result = spawnSync(command, launcherArgs, { cwd: path.dirname(repository), encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /Dry run complete/);
    assert.equal(fs.existsSync(f.frontend), false);
});

test('native launcher falls back to Luker Desktop runtime when standalone Node is absent', t => {
    const f = fixture(t, '@funnycups/luker');
    const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const appDir = process.platform === 'darwin' ? path.join(f.base, 'Luker.app') : path.join(f.base, 'luker-desktop');
    const resourcesDir = process.platform === 'darwin' ? path.join(appDir, 'Contents/Resources') : path.join(appDir, 'resources');
    copyTree(f.host, path.join(resourcesDir, 'luker'));
    put(path.join(resourcesDir, 'app.asar'), 'asar');
    if (process.platform === 'win32') {
        const fakeExe = path.join(appDir, 'Luker.exe');
        try { fs.linkSync(process.execPath, fakeExe); }
        catch { fs.copyFileSync(process.execPath, fakeExe); }
    } else {
        const fakeBin = process.platform === 'darwin' ? path.join(appDir, 'Contents/MacOS/Luker') : path.join(appDir, 'luker-desktop');
        put(fakeBin, `#!/bin/sh\n[ "\${ELECTRON_RUN_AS_NODE:-}" = "1" ] || exit 9\nexec "${process.execPath}" "$@"\n`);
        fs.chmodSync(fakeBin, 0o755);
    }
    const userData = path.join(f.base, 'LukerUserData');
    put(path.join(userData, 'config.yaml'), 'enableServerPlugins: false\n');
    fs.mkdirSync(path.join(userData, 'data'), { recursive: true });
    const filteredPath = (process.env.PATH || '').split(path.delimiter)
        .filter(dir => dir && !fs.existsSync(path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node')))
        .join(path.delimiter);
    const env = {
        ...process.env,
        PATH: filteredPath,
        HOME: f.base,
        USERPROFILE: f.base,
        LUKER_DESKTOP_USER_DATA: userData,
    };
    const args = ['--host', appDir, '--local-source', f.source];
    const command = process.platform === 'win32' ? 'powershell.exe' : 'sh';
    const launcherArgs = process.platform === 'win32'
        ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repository, 'install.ps1'), ...args]
        : [path.join(repository, 'install.sh'), ...args];
    const result = spawnSync(command, launcherArgs, { cwd: f.base, env, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
    assert.ok(fs.existsSync(path.join(userData, 'extensions/third-party', front, 'index.js')));
    assert.ok(fs.existsSync(path.join(userData, 'plugins', server, 'index.cjs')));
});

test('managed directory junctions/symlinks are refused', t => {
    const f = fixture(t);
    const outside = path.join(f.base, 'external-plugins');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(f.host, 'plugins'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => install(f.options, quiet), /Symlink\/junction/);
    assert.deepEqual(fs.readdirSync(outside), []);
});

test('Git download path works offline and download failure leaves installed files unchanged', t => {
    if (spawnSync('git', ['--version']).status !== 0) return t.skip('Git unavailable');
    const f = fixture(t);
    for (const name of [front, server]) {
        const cwd = path.join(f.source, name);
        for (const args of [['init', '-b', 'main'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture']]) {
            const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
            assert.equal(result.status, 0, result.stderr);
        }
    }
    const envKeys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1'];
    const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    process.env.GIT_CONFIG_COUNT = '2';
    for (const [i, name] of [front, server].entries()) {
        process.env[`GIT_CONFIG_KEY_${i}`] = `url.${path.join(f.source, name).replaceAll('\\', '/')}.insteadOf`;
        process.env[`GIT_CONFIG_VALUE_${i}`] = `https://github.com/mananekoha114/${name}.git`;
    }
    try {
        const options = { host: f.host, branch: 'main', mode: 'commit' };
        install(options, quiet);
        assert.ok(fs.existsSync(path.join(f.frontend, '.git')));
        assert.throws(() => install({ ...options, branch: 'missing-branch' }, quiet), /Unknown branch or tag/);
        assert.equal(fs.readFileSync(path.join(f.frontend, 'index.js'), 'utf8'), '// new frontend');
        assert.equal(fs.existsSync(path.join(f.host, '.paygo-install.lock')), false);
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});

function bootstrapFixture(t) {
    // Git Bash canonicalizes Windows short TEMP paths; keep these fixtures in
    // the workspace so subprocesses share the same permitted absolute root.
    const f = fixture(t, 'sillytavern', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
    for (const script of ['install.mjs', 'install-online.mjs', 'update-channel.cjs']) {
        put(path.join(f.source, front, 'scripts', script), fs.readFileSync(new URL(`../scripts/${script}`, import.meta.url), 'utf8'));
    }
    const env = { ...process.env, PAYGO_HOST: f.host, PAYGO_BRANCH: 'main', PAYGO_INSTALLER_REF: 'main',
        PAYGO_MODE: '', PAYGO_TAG: '', PAYGO_FRONTEND_COMMIT: '', PAYGO_SERVER_COMMIT: '',
        PAYGO_DRY_RUN: '0', PAYGO_REPLACE_MODIFIED: '0',
        HOME: f.base.replaceAll('\\', '/'), PAYGO_TEST_HOME: f.base.replaceAll('\\', '/'), USERPROFILE: f.base,
        APPDATA: path.join(f.base, 'AppData/Roaming'), LOCALAPPDATA: path.join(f.base, 'AppData/Local'),
        XDG_CONFIG_HOME: path.join(f.base, '.config'), XDG_DATA_HOME: path.join(f.base, '.local/share'),
        LUKER_DESKTOP_DEFAULT_USER_DATA: '', LUKER_DESKTOP_USER_DATA: '', LUKER_BACKEND_ROOT: '',
        TMP: f.base, TEMP: f.base, GIT_CONFIG_COUNT: '2' };
    delete env.TERMUX_VERSION;
    delete env.PREFIX;
    for (const [i, name] of [front, server].entries()) {
        const cwd = path.join(f.source, name);
        for (const args of [['init', '-b', 'main'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture']]) {
            const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
            assert.equal(result.status, 0, result.stderr);
        }
        gitAt(cwd, ['tag', 'v0.4.0']);
        env[`GIT_CONFIG_KEY_${i}`] = `url.${cwd.replaceAll('\\', '/')}.insteadOf`;
        env[`GIT_CONFIG_VALUE_${i}`] = `https://github.com/mananekoha114/${name}.git`;
    }
    return { ...f, env };
}

function gitAt(cwd, args) {
    const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

function withGitMapping(env, action) {
    const keys = Object.keys(env).filter(key => key.startsWith('GIT_CONFIG_'));
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    for (const key of keys) process.env[key] = env[key];
    try { action(); } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
}

test('update requires an installed pair and preserves disabled config; failed replacement rolls back', t => {
    const f = fixture(t);
    assert.throws(() => install({ ...f.options, update: true }, quiet), /not installed/);
    install(f.options, quiet);
    const configPath = path.join(f.host, 'config.yaml');
    const disabledConfig = '# preserve exactly\r\nenableServerPlugins: false\r\nextensions:\r\n  enabled: false\r\n';
    put(configPath, disabledConfig);
    put(path.join(f.host, 'data/default-user/settings.json'), '{"keep":"my settings"}');
    const updateOptions = { ...f.options, update: true, 'replace-modified': true };
    put(path.join(f.source, front, 'index.js'), '// updated frontend');
    put(path.join(f.source, server, 'index.cjs'), '// updated server');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
        if (from.includes('.paygo-install-stage-') && to === f.backend) throw new Error('simulated second activation failure');
        return rename(from, to);
    };
    try { assert.throws(() => install(updateOptions, quiet), /simulated second activation failure/); }
    finally { fs.renameSync = rename; }
    assert.equal(fs.readFileSync(path.join(f.frontend, 'index.js'), 'utf8'), '// new frontend');
    assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// new server');
    assert.equal(fs.readFileSync(configPath, 'utf8'), disabledConfig);
    install(updateOptions, quiet);
    assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// updated server');
    assert.equal(fs.readFileSync(configPath, 'utf8'), disabledConfig);
    assert.equal(fs.readFileSync(path.join(f.host, 'data/default-user/settings.json'), 'utf8'), '{"keep":"my settings"}');
    fs.rmSync(configPath);
    assert.throws(() => install(updateOptions, quiet), /existing host config/);
    assert.equal(fs.existsSync(configPath), false);
});

test('Git update keeps each branch, skips unchanged versions and honors explicit same-commit branch changes', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        install({ host: f.host }, quiet);
        gitAt(f.frontend, ['checkout', '-b', 'frontend-release']);
        gitAt(f.backend, ['checkout', '-b', 'server-release']);
        for (const [name, branch, entry] of [[front, 'frontend-release', 'index.js'], [server, 'server-release', 'index.cjs']]) {
            const repository = path.join(f.source, name);
            gitAt(repository, ['checkout', '-b', branch]);
            put(path.join(repository, entry), `// updated ${branch}`);
            gitAt(repository, ['add', entry]);
            gitAt(repository, ['commit', '-m', 'remote update']);
        }
        const configPath = path.join(f.host, 'config.yaml');
        put(configPath, 'enableServerPlugins: false # keep disabled\r\n');
        install({ host: f.host, update: true }, quiet);
        assert.equal(gitAt(f.frontend, ['branch', '--show-current']), 'frontend-release');
        assert.equal(gitAt(f.backend, ['branch', '--show-current']), 'server-release');
        assert.equal(fs.readFileSync(path.join(f.frontend, 'index.js'), 'utf8'), '// updated frontend-release');
        assert.equal(fs.readFileSync(configPath, 'utf8'), 'enableServerPlugins: false # keep disabled\r\n');
        const backupRoot = path.join(f.host, '.paygo-install-backups');
        const beforeBackups = fs.readdirSync(backupRoot);
        const beforeStat = fs.statSync(path.join(f.frontend, 'index.js')).mtimeMs;
        const messages = [];
        install({ host: f.host, update: true }, message => messages.push(message));
        assert.ok(messages.some(message => message.includes('Already up to date')));
        assert.deepEqual(fs.readdirSync(backupRoot), beforeBackups);
        assert.equal(fs.statSync(path.join(f.frontend, 'index.js')).mtimeMs, beforeStat);
        for (const name of [front, server]) gitAt(path.join(f.source, name), ['branch', 'unified-release']);
        install({ host: f.host, update: true, branch: 'unified-release' }, quiet);
        assert.equal(gitAt(f.frontend, ['branch', '--show-current']), 'unified-release');
        assert.equal(gitAt(f.backend, ['branch', '--show-current']), 'unified-release');
        for (const name of [front, server]) {
            gitAt(path.join(f.source, name), ['branch', '-f', 'main', 'HEAD']);
            gitAt(path.join(f.source, name), ['tag', 'v0.4.1-test']);
        }
        install({ host: f.host, update: true, branch: 'v0.4.1-test' }, quiet);
        assert.equal(gitAt(f.frontend, ['branch', '--show-current']), '');
        const pinnedBackups = fs.readdirSync(backupRoot);
        install({ host: f.host, update: true, branch: 'v0.4.1-test' }, quiet);
        assert.deepEqual(fs.readdirSync(backupRoot), pinnedBackups);
    });
});

test('updates reject host data inside a replaced plugin, including linked data paths', t => {
    const f = fixture(t);
    install(f.options, quiet);
    const dataPath = path.join(f.backend, 'state');
    put(path.join(dataPath, 'default-user/settings.json'), 'preserve me');
    const updateOptions = { ...f.options, update: true, 'replace-modified': true };
    put(path.join(f.host, 'config.yaml'), 'dataRoot: ./plugins/ST-Vertex-PayGo-Server/state\nenableServerPlugins: true\n');
    assert.throws(() => install(updateOptions, quiet), /dataRoot must not be inside/);
    fs.symlinkSync(dataPath, path.join(f.host, 'linked-data'), process.platform === 'win32' ? 'junction' : 'dir');
    put(path.join(f.host, 'config.yaml'), 'dataRoot: ./linked-data\nenableServerPlugins: true\n');
    assert.throws(() => install(updateOptions, quiet), /dataRoot must not be inside/);
    assert.equal(fs.readFileSync(path.join(dataPath, 'default-user/settings.json'), 'utf8'), 'preserve me');
});

test('Git update protects dirty files, committed local changes and detached installations', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        install({ host: f.host }, quiet);
        const beforeHead = gitAt(f.frontend, ['rev-parse', 'HEAD']);
        put(path.join(f.frontend, 'custom.txt'), 'my untracked customization');
        assert.throws(() => install({ host: f.host, update: true }, quiet), /Local changes/);
        gitAt(f.frontend, ['add', 'custom.txt']);
        gitAt(f.frontend, ['commit', '-m', 'local customization']);
        assert.throws(() => install({ host: f.host, update: true }, quiet), /commits absent/);
        assert.equal(fs.readFileSync(path.join(f.frontend, 'custom.txt'), 'utf8'), 'my untracked customization');
        install({ host: f.host, update: true, 'replace-modified': true }, quiet);
        assert.equal(gitAt(f.frontend, ['rev-parse', 'HEAD']), beforeHead);
        const backupRoot = path.join(f.host, '.paygo-install-backups');
        assert.ok(fs.readdirSync(backupRoot).some(name => fs.existsSync(path.join(backupRoot, name, front, 'custom.txt'))));
        gitAt(f.frontend, ['checkout', '--detach']);
        fs.rmSync(path.join(f.frontend, '.git/paygo-updater.json'));
        install({ host: f.host, update: true }, quiet); // Legacy tag checkout without metadata.
        install({ host: f.host, update: true, branch: 'main', mode: 'commit' }, quiet);
        assert.equal(gitAt(f.frontend, ['branch', '--show-current']), 'main');
        assert.throws(() => install({ host: f.host, update: true, branch: 'missing-branch' }, quiet), /Unknown branch or tag/);
        assert.equal(gitAt(f.frontend, ['rev-parse', 'HEAD']), beforeHead);
    });
});

test('main defaults to tag commits; advanced mode uses SHA and never silently downgrades', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        install({ host: f.host }, quiet);
        const originalFront = gitAt(f.frontend, ['rev-parse', 'HEAD']);
        const originalServer = gitAt(f.backend, ['rev-parse', 'HEAD']);
        assert.equal(gitAt(f.frontend, ['branch', '--show-current']), '');
        for (const [name, entry] of [[front, 'index.js'], [server, 'index.cjs']]) {
            put(path.join(f.source, name, entry), '// untagged development');
            gitAt(path.join(f.source, name), ['add', entry]);
            gitAt(path.join(f.source, name), ['commit', '-m', 'unreleased changes']);
        }
        install({ host: f.host, update: true }, quiet);
        assert.equal(gitAt(f.frontend, ['rev-parse', 'HEAD']), originalFront);
        assert.equal(gitAt(f.backend, ['rev-parse', 'HEAD']), originalServer);
        install({ host: f.host, update: true, mode: 'commit' }, quiet);
        const advancedHead = gitAt(f.frontend, ['rev-parse', 'HEAD']);
        assert.notEqual(advancedHead, originalFront);
        const backupRoot = path.join(f.host, '.paygo-install-backups');
        const backups = fs.readdirSync(backupRoot);
        const messages = [];
        install({ host: f.host, update: true }, message => messages.push(message));
        assert.ok(messages.some(message => message.includes('ahead of tag')));
        assert.equal(gitAt(f.frontend, ['rev-parse', 'HEAD']), advancedHead);
        assert.deepEqual(fs.readdirSync(backupRoot), backups);
        // Frontend has newer untagged official commits; only the server advances
        // when the next matching release tags arrive.
        gitAt(path.join(f.source, front), ['tag', 'v0.4.1', originalFront]);
        gitAt(path.join(f.source, server), ['tag', 'v0.4.1']);
        install({ host: f.host, update: true }, quiet);
        assert.equal(gitAt(f.frontend, ['rev-parse', 'HEAD']), advancedHead);
        assert.equal(gitAt(f.frontend, ['branch', '--show-current']), 'main');
        assert.equal(gitAt(f.backend, ['branch', '--show-current']), 'main');
    });
});

test('explicit commit pairs and same-SHA tracking changes are honored; conflicting tag modes fail', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        install({ host: f.host }, quiet);
        const frontHead = gitAt(f.frontend, ['rev-parse', 'HEAD']);
        const serverHead = gitAt(f.backend, ['rev-parse', 'HEAD']);
        for (const name of [front, server]) gitAt(path.join(f.source, name), ['branch', 'development']);
        const options = { host: f.host, update: true, branch: 'development', mode: 'commit', 'frontend-commit': frontHead, 'server-commit': serverHead };
        install(options, quiet);
        assert.equal(JSON.parse(fs.readFileSync(path.join(f.frontend, '.git/paygo-updater.json'), 'utf8')).branch, 'development');
        assert.equal(gitAt(f.frontend, ['rev-parse', 'HEAD']), frontHead);
        const backupRoot = path.join(f.host, '.paygo-install-backups');
        const backups = fs.readdirSync(backupRoot);
        install(options, quiet);
        assert.deepEqual(fs.readdirSync(backupRoot), backups);
        assert.throws(() => install({ host: f.host, update: true, branch: 'v0.4.0', mode: 'commit' }, quiet), /cannot be combined/);
        assert.throws(() => install({ ...options, 'frontend-commit': '1234567' }, quiet), /not in/);
    });
});

test('missing tags never fall back to unreleased main; different tag names install independently', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        gitAt(path.join(f.source, front), ['tag', '-d', 'v0.4.0']);
        assert.throws(() => install({ host: f.host }, quiet), /No reachable tag/);
        assert.equal(fs.existsSync(f.frontend), false);
        // Each component follows its own release tags; names need not match.
        gitAt(path.join(f.source, front), ['tag', 'v0.5.0']);
        install({ host: f.host }, quiet);
        assert.equal(gitAt(f.frontend, ['describe', '--tags', '--exact-match', 'HEAD']), 'v0.5.0');
        assert.equal(gitAt(f.backend, ['describe', '--tags', '--exact-match', 'HEAD']), 'v0.4.0');
    });
});

// Exercise the same Git operations as ST's src/plugin-loader.js, including
// its upstream resolution before checking whether a pull is needed.
function hostAutoUpdate(directory) {
    gitAt(directory, ['fetch']);
    const head = gitAt(directory, ['rev-parse', 'HEAD']);
    const upstream = gitAt(directory, ['rev-parse', '--abbrev-ref', '@{u}']);
    const changes = gitAt(directory, ['log', '--format=%H', `${head}..${upstream}`]);
    if (changes) gitAt(directory, ['pull']);
    return changes;
}

for (const selection of ['tag', 'sha']) {
    test(`server ${selection} installs support ST auto-update without advancing the selected version`, t => {
        const f = bootstrapFixture(t);
        const source = path.join(f.source, server);
        const selected = gitAt(source, ['rev-parse', 'HEAD']);
        const branch = selection === 'tag' ? 'main' : 'release/test';
        if (selection === 'tag') gitAt(source, ['tag', '-a', 'v0.4.1', '-m', 'annotated release']);
        else gitAt(source, ['checkout', '-b', branch]);
        const options = { host: f.host, component: 'server', branch,
            ...(selection === 'sha' ? { 'server-commit': selected } : {}) };
        withGitMapping(f.env, () => {
            install(options, quiet);
            assert.equal(gitAt(f.backend, ['branch', '--show-current']), branch);
            assert.equal(gitAt(f.backend, ['rev-parse', 'HEAD']), selected);
            assert.equal(gitAt(f.backend, ['config', '--get', `branch.${branch}.remote`]), '.');
            const metadata = JSON.parse(fs.readFileSync(path.join(f.backend, '.git/paygo-updater.json'), 'utf8'));
            assert.equal(metadata.mode, selection === 'tag' ? 'tag' : 'commit');
            assert.equal(metadata.tag, selection === 'tag' ? 'v0.4.1' : null);

            put(path.join(source, 'index.cjs'), '// untagged remote change');
            gitAt(source, ['add', 'index.cjs']);
            gitAt(source, ['commit', '-m', 'unreleased change']);
            assert.equal(hostAutoUpdate(f.backend), '');
            gitAt(f.backend, ['pull']); // A manual pull is also a no-op for a pin.
            assert.equal(gitAt(f.backend, ['rev-parse', 'HEAD']), selected);
            const backupRoot = path.join(f.host, '.paygo-install-backups');
            const backups = fs.readdirSync(backupRoot);
            install({ ...options, update: true }, quiet);
            assert.deepEqual(fs.readdirSync(backupRoot), backups);

            if (selection === 'tag') {
                gitAt(source, ['tag', 'v0.4.2']);
                install({ host: f.host, component: 'server', update: true }, quiet);
            } else {
                // Choosing regular commit mode restores the real upstream.
                install({ host: f.host, component: 'server', update: true, mode: 'commit' }, quiet);
                assert.equal(gitAt(f.backend, ['rev-parse', '--abbrev-ref', '@{u}']), `origin/${branch}`);
                put(path.join(source, 'index.cjs'), '// next development commit');
                gitAt(source, ['add', 'index.cjs']);
                gitAt(source, ['commit', '-m', 'next development commit']);
                assert.notEqual(hostAutoUpdate(f.backend), '');
            }
            assert.equal(gitAt(f.backend, ['rev-parse', 'HEAD']), gitAt(source, ['rev-parse', 'HEAD']));
        });
    });
}

for (const legacy of ['detached', 'tag-without-metadata', 'missing-upstream', 'wrong-upstream']) {
    test(`update repairs a ${legacy} server at the same release and remains idempotent`, t => {
        const f = bootstrapFixture(t);
        withGitMapping(f.env, () => {
            install({ host: f.host }, quiet);
            const head = gitAt(f.backend, ['rev-parse', 'HEAD']);
            if (legacy.startsWith('detached') || legacy === 'tag-without-metadata') {
                gitAt(f.backend, ['checkout', '--detach']);
                const result = spawnSync('git', ['rev-parse', '--abbrev-ref', '@{u}'], { cwd: f.backend, encoding: 'utf8' });
                assert.notEqual(result.status, 0);
                assert.match(result.stderr, /HEAD does not point to a branch/);
            }
            if (legacy === 'tag-without-metadata') fs.rmSync(path.join(f.backend, '.git/paygo-updater.json'));
            if (legacy === 'missing-upstream') gitAt(f.backend, ['config', '--remove-section', 'branch.main']);
            if (legacy === 'wrong-upstream') gitAt(f.backend, ['config', 'branch.main.remote', 'origin']);
            const configPath = path.join(f.host, 'config.yaml');
            const config = '# keep auto-update on for other plugins\r\nenableServerPlugins: true\r\nenableServerPluginsAutoUpdate: true\r\n';
            put(configPath, config);
            const backupRoot = path.join(f.host, '.paygo-install-backups');
            const before = fs.readdirSync(backupRoot);
            const options = { host: f.host, update: true, component: 'server' };
            install(options, quiet);
            const backups = fs.readdirSync(backupRoot);
            const backup = backups.find(name => !before.includes(name));
            assert.ok(backup, 'repair at the same SHA must still back up and replace');
            assert.equal(gitAt(path.join(backupRoot, backup, server), ['rev-parse', 'HEAD']), head);
            assert.equal(gitAt(f.backend, ['branch', '--show-current']), 'main');
            assert.equal(hostAutoUpdate(f.backend), '');
            assert.equal(gitAt(f.backend, ['rev-parse', 'HEAD']), head);
            assert.equal(fs.readFileSync(configPath, 'utf8'), config);
            install(options, quiet);
            assert.deepEqual(fs.readdirSync(backupRoot), backups);
        });
    });
}

test('repairing a detached server ahead of the latest tag preserves its official commit', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        const source = path.join(f.source, server);
        put(path.join(source, 'index.cjs'), '// newer official commit');
        gitAt(source, ['add', 'index.cjs']);
        gitAt(source, ['commit', '-m', 'after release']);
        const head = gitAt(source, ['rev-parse', 'HEAD']);
        install({ host: f.host, component: 'server', 'server-commit': head }, quiet);
        gitAt(f.backend, ['checkout', '--detach']);
        const options = { host: f.host, update: true, component: 'server' };
        install(options, quiet);
        assert.equal(gitAt(f.backend, ['rev-parse', 'HEAD']), head);
        assert.equal(gitAt(f.backend, ['branch', '--show-current']), 'main');
        assert.equal(hostAutoUpdate(f.backend), '');
        const backupRoot = path.join(f.host, '.paygo-install-backups');
        const backups = fs.readdirSync(backupRoot);
        install(options, quiet);
        assert.deepEqual(fs.readdirSync(backupRoot), backups);
    });
});

const protocolFile = { [front]: 'src/constants.js', [server]: 'src/protocol.cjs' };
const setProtocol = (root, name, version) => put(path.join(root, name, protocolFile[name]),
    name === front ? `export const PROTOCOL_VERSION = ${version};\n` : `const PROTOCOL_VERSION = ${version};\n`);

test('a component can be installed and updated on its own', t => {
    const f = fixture(t);
    install({ ...f.options, component: 'server' }, quiet);
    assert.equal(fs.existsSync(f.backend), true);
    assert.equal(fs.existsSync(f.frontend), false);
    // A default update covers what is installed and skips the rest.
    put(path.join(f.source, server, 'index.cjs'), '// updated server');
    const messages = [];
    const result = install({ ...f.options, update: true, 'replace-modified': true }, message => messages.push(message));
    assert.deepEqual(result.blocked, []);
    assert.ok(messages.some(message => message.includes(`${front}: not installed; skipped.`)));
    assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// updated server');
    assert.equal(fs.existsSync(f.frontend), false);
    // Naming a component that is not installed still fails.
    assert.throws(() => install({ ...f.options, update: true, component: 'frontend', 'replace-modified': true }, quiet), /not installed/);
});

test('one blocked component does not stop the other from updating', t => {
    const f = bootstrapFixture(t);
    withGitMapping(f.env, () => {
        install({ host: f.host }, quiet);
        put(path.join(f.frontend, 'index.js'), '// local edit');
        for (const [name, entry] of [[front, 'index.js'], [server, 'index.cjs']]) {
            put(path.join(f.source, name, entry), '// v0.4.1');
            gitAt(path.join(f.source, name), ['add', entry]);
            gitAt(path.join(f.source, name), ['commit', '-m', 'release']);
            gitAt(path.join(f.source, name), ['tag', 'v0.4.1']);
        }
        const messages = [];
        const result = install({ host: f.host, update: true }, message => messages.push(message));
        assert.deepEqual(result.blocked, [front]);
        assert.ok(messages.some(message => message.startsWith(`${front}: not updated`) && message.includes('Local changes')));
        assert.equal(fs.readFileSync(path.join(f.frontend, 'index.js'), 'utf8'), '// local edit');
        assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// v0.4.1');
        const backups = path.join(f.host, '.paygo-install-backups');
        const backup = fs.readdirSync(backups).sort().at(-1);
        const record = JSON.parse(fs.readFileSync(path.join(backups, backup, 'restore.json'), 'utf8'));
        assert.deepEqual(record.components.map(c => [c.name, c.changed]), [[front, false], [server, true]]);
        assert.equal(fs.existsSync(path.join(backups, backup, front)), false);
    });
});

test('an update that would split the protocol versions is held back', t => {
    const f = fixture(t);
    setProtocol(f.source, front, 2);
    setProtocol(f.source, server, 2);
    install(f.options, quiet);
    const update = { ...f.options, update: true, 'replace-modified': true };

    // The new frontend needs protocol v3, but the server source is still v2.
    setProtocol(f.source, front, 3);
    put(path.join(f.source, server, 'index.cjs'), '// server on v2');
    const result = install(update, quiet);
    assert.deepEqual(result.blocked, [front]);
    assert.equal(fs.readFileSync(path.join(f.frontend, 'src/constants.js'), 'utf8'), 'export const PROTOCOL_VERSION = 2;\n');
    assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// server on v2');

    // Updating only the frontend cannot split the pair either.
    assert.throws(() => install({ ...update, component: 'frontend' }, quiet), /requires protocol v3, but ST-Vertex-PayGo-Server stays on v2/);

    // Both sources on v3 move together; a fresh install never mixes versions.
    setProtocol(f.source, server, 3);
    assert.deepEqual(install(update, quiet).blocked, []);
    assert.equal(fs.readFileSync(path.join(f.frontend, 'src/constants.js'), 'utf8'), 'export const PROTOCOL_VERSION = 3;\n');
    setProtocol(f.source, server, 2);
    assert.throws(() => install({ ...f.options, 'replace-modified': true }, quiet), /requires protocol v3|requires protocol v2/);
});

test('legacy ZIP user-scope and version-suffixed directories update in place after backup consent', t => {
    const f = bootstrapFixture(t);
    const oldFrontend = path.join(f.host, 'data/default-user/extensions/PayGo-v0.2.0');
    const oldBackend = path.join(f.host, 'plugins/ST-Vertex-PayGo-Server-v0.2.0');
    for (const [source, target] of [[path.join(f.source, front), oldFrontend], [path.join(f.source, server), oldBackend]]) {
        copyTree(source, target);
        fs.rmSync(path.join(target, '.git'), { recursive: true, force: true });
    }
    put(path.join(oldFrontend, 'index.js'), '// legacy customization to preserve in backup');
    withGitMapping(f.env, () => {
        assert.throws(() => install({ host: f.host, update: true }, quiet), /non-Git installation/);
        install({ host: f.host, update: true, 'replace-modified': true }, quiet);
        assert.ok(fs.existsSync(path.join(oldFrontend, '.git/paygo-updater.json')));
        assert.ok(fs.existsSync(path.join(oldBackend, '.git/paygo-updater.json')));
        assert.equal(fs.existsSync(f.frontend), false);
        assert.equal(fs.existsSync(f.backend), false);
        const backupRoot = path.join(f.host, '.paygo-install-backups');
        assert.ok(fs.readdirSync(backupRoot).some(name => fs.readFileSync(path.join(backupRoot, name, front, 'index.js'), 'utf8').includes('legacy customization')));
    });
});

for (const mode of ['shell', 'powershell']) {
    test(`${mode} piped commands install and update offline, propagate failures and clean temporary downloads`, t => {
        if (mode === 'powershell' && process.platform !== 'win32') return t.skip('Windows PowerShell test');
        const shell = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe') : 'sh';
        if (mode === 'shell' && process.platform === 'win32' && !fs.existsSync(shell)) return t.skip('Git Bash not available');
        if (spawnSync('git', ['--version']).status !== 0) return t.skip('Git unavailable');
        const f = bootstrapFixture(t);
        const content = fs.readFileSync(new URL(`../bootstrap.${mode === 'shell' ? 'sh' : 'ps1'}`, import.meta.url), 'utf8');
        const invoke = (env = f.env, input = content) => {
            const runner = "$installerExit = 77; $ErrorActionPreference = 'Continue'; $download = [Console]::In.ReadToEnd(); try { Invoke-Expression $download } catch { $global:LASTEXITCODE = 1; Write-Output ('BOOTSTRAP_ERROR:' + $_.Exception.Message) }; Write-Output ('SESSION_ALIVE:' + $ErrorActionPreference + ':' + $installerExit); exit $global:LASTEXITCODE";
            return spawnSync(mode === 'shell' ? shell : 'powershell.exe', mode === 'shell' ? ['-c', 'HOME="$PAYGO_TEST_HOME"; export HOME; exec sh -s'] : ['-NoProfile', '-EncodedCommand', Buffer.from(runner, 'utf16le').toString('base64')], {
                cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), env, input, encoding: 'utf8', timeout: 60_000, windowsHide: true,
            });
        };
        const checkCleanup = () => {
            for (const directory of [path.join(f.base, '.cache/paygo-bootstrap'), path.join(f.base, 'paygo-bootstrap')]) {
                if (fs.existsSync(directory)) assert.deepEqual(fs.readdirSync(directory), [], `Unremoved download: ${directory}`);
            }
        };
        const success = invoke();
        assert.equal(success.status, 0, success.stdout + success.stderr);
        assert.match(success.stdout, /Installed successfully/);
        assert.ok(fs.existsSync(path.join(f.backend, 'index.cjs')));
        if (mode === 'powershell') assert.match(success.stdout, /SESSION_ALIVE:Continue:77/);
        checkCleanup();
        const updateContent = fs.readFileSync(new URL(`../update.${mode === 'shell' ? 'sh' : 'ps1'}`, import.meta.url), 'utf8');
        for (const [name, entry] of [[front, 'index.js'], [server, 'index.cjs']]) {
            const repository = path.join(f.source, name);
            put(path.join(repository, entry), '// latest version');
            gitAt(repository, ['add', entry]);
            gitAt(repository, ['commit', '-m', 'publish update']);
            gitAt(repository, ['tag', 'v0.4.1']);
        }
        const updated = invoke(f.env, updateContent);
        assert.equal(updated.status, 0, updated.stdout + updated.stderr);
        assert.match(updated.stdout, /Updated successfully/);
        assert.equal(fs.readFileSync(path.join(f.backend, 'index.cjs'), 'utf8'), '// latest version');
        if (mode === 'powershell') assert.match(updated.stdout, /SESSION_ALIVE:Continue:77/);
        checkCleanup();
        const failedClone = invoke({ ...f.env, PAYGO_INSTALLER_REF: 'does-not-exist' });
        assert.notEqual(failedClone.status, 0);
        assert.match(failedClone.stdout + failedClone.stderr, /Unable to download/);
        checkCleanup();
        const failedInstall = invoke({ ...f.env, PAYGO_HOST: path.join(f.base, 'missing host') });
        assert.notEqual(failedInstall.status, 0);
        if (mode === 'powershell') assert.match(failedInstall.stdout, /SESSION_ALIVE:Continue:77/);
        checkCleanup();
        const noHost = invoke({ ...f.env, PAYGO_HOST: '', PAYGO_DRY_RUN: '1' });
        assert.notEqual(noHost.status, 0);
        assert.match(noHost.stdout + noHost.stderr, /No unique host found/);
        checkCleanup();
        // Missing final closure must prevent all side effects, including cloning.
        const truncated = invoke(f.env, content.slice(0, content.lastIndexOf(mode === 'shell' ? ')' : '}')));
        assert.notEqual(truncated.status, 0);
        assert.doesNotMatch(truncated.stdout, /Downloading/);
        checkCleanup();
    });
}
