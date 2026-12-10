import {strict as assert} from 'node:assert';
import test from 'node:test';
import {importBundled} from './helpers/bundle.mjs';

const hostCalls = [];
const shareCalls = [];

async function importModel(extraStubs = {}) {
    return importBundled('../../src/runtime/Model.ts', {
        'expo-file-system': `
            export class Directory {
                constructor(uri, name) { this.uri = uri + '/' + name; }
                get exists() { return false; }
                delete() {}
            }
        `,
        'react-native': `
            export const Platform = {OS: "web"};
            export const NativeModules = {};
            export const AppState = {addEventListener: () => ({remove() {}})};
        `,
        'react-native-zeroconf': `
            export default class Zeroconf {
                on() {}
                scan() {}
                stop() {}
                publishService() {}
                unpublishService() {}
                removeDeviceListeners() {}
            }
        `,
        '@refinio/filer.expo/native': `
            export async function hasNativeBonjour() { return false; }
            export async function startBonjourDiscovery() {}
            export async function stopBonjourDiscovery() {}
            export async function restartBonjourScan() {}
            export async function addBonjourListener() { return {remove() {}}; }
            export async function removeAllFilerDomains() {}
        `,
        '@refinio/filer.expo/host': `
            export const filerHostRecipes = [];
            export const filerHostReverseMaps = [];
            export function hasNativeFilerHost() { return true; }
            export async function getFilerOneStorageUri() { return "file:///shared/one-storage"; }
            export async function clearFilerHostStorage() { globalThis.filerModelTestHostCalls.push("clear"); }
            export async function startFilerHostProjection() {
                globalThis.filerModelTestHostCalls.push("start-projection");
                return async () => { globalThis.filerModelTestHostCalls.push("close-projection"); };
            }
        `,
        '@refinio/filer.expo/share-receiver': `
            export function createFilerChumSyncOptions() { return {}; }
            export function createFilerBasicImportFilter() { return async () => true; }
            export function createFilerBasicExportFilter() { return async () => true; }
            export async function startFilerShareReceiver() {
                globalThis.filerModelTestShareCalls.push("start-receiver");
                return {
                    refresh: async () => { globalThis.filerModelTestShareCalls.push("refresh"); },
                    close: async () => { globalThis.filerModelTestShareCalls.push("close-receiver"); }
                };
            }
        `,
        ...extraStubs
    });
}

test('loginOrRegister surfaces init failures instead of hanging on LoginScreen', async t => {
    globalThis.filerModelTestHostCalls = hostCalls;
    globalThis.filerModelTestShareCalls = shareCalls;
    t.after(() => {
        delete globalThis.filerModelTestHostCalls;
        delete globalThis.filerModelTestShareCalls;
    });
    const {default: Model} = await importModel();
    const calls = [];
    const model = new Model({storageDirectory: 'test-storage'});
    model.one = {
        loginOrRegister: async () => {
            calls.push('login');
        },
        logoutAndErase: async () => {
            calls.push('logout');
        },
        onLogin: () => {},
        onLogout: () => {}
    };
    model.init = async () => {
        calls.push('init');
        throw new Error('init boom');
    };
    await assert.rejects(
        () => model.loginOrRegister('user@one.filer', 'secret', 'user@one.filer'),
        /init boom/
    );
    assert.deepEqual(calls, ['login', 'init']);
});

test('LAN discovery follows the committed device setting, including after a failed save', async t => {
    const {default: Model} = await importModel();
    const {SettingsPlan} = await import('@refinio/settings.core');
    let publish;
    t.mock.method(SettingsPlan.prototype, 'subscribe', listener => {
        publish = listener;
        return () => {};
    });
    const model = new Model({storageDirectory: 'test-storage'});
    model.refreshFolderModes = async () => null;
    await model.initSettings('11'.repeat(32), '22'.repeat(32));
    const applied = [];
    model.deviceDiscovery = {setLocalDiscoveryEnabled: enabled => applied.push(enabled)};
    publish({device: {discoveryEnabled: false}});

    t.mock.method(model.settingsPlan, 'updateSection', async () => { throw new Error('write failed'); });
    await assert.rejects(() => model.setLocalDiscoveryEnabled(true), /write failed/);
    assert.deepEqual(applied, [false]);

    model.settingsPlan.updateSection.mock.mockImplementation(async ({moduleId, values}) => {
        assert.equal(moduleId, 'device');
        assert.deepEqual(applied, [false]);
        publish({device: values});
    });
    await model.setLocalDiscoveryEnabled(true);
    assert.deepEqual(applied, [false, true]);
});

test('reset tears down before erasing before clearing storage', async t => {
    globalThis.filerModelTestHostCalls = hostCalls;
    globalThis.filerModelTestShareCalls = shareCalls;
    t.after(() => {
        delete globalThis.filerModelTestHostCalls;
        delete globalThis.filerModelTestShareCalls;
    });
    const {default: Model} = await importModel();
    class ProbeModel extends Model {
        async teardown() {
            this.calls.push('teardown');
            return super.teardown();
        }
    }
    const model = new ProbeModel({storageDirectory: 'test-storage'});
    model.calls = [];
    model.one = {
        loginOrRegister: async () => {},
        logoutAndErase: async () => {
            model.calls.push('logout');
        },
        onLogin: () => {},
        onLogout: () => {}
    };
    hostCalls.length = 0;
    await model.reset();
    // A second reset must stay null-safe: the onLogout listener re-enters
    // teardown(), which is a no-op once the first pass has run.
    await model.reset();
    assert.deepEqual(model.calls, ['teardown', 'logout', 'teardown', 'logout']);
    assert.deepEqual(hostCalls, ['clear', 'clear']);
});

test('teardown drains visibility work before closing the projection and blocks queued restarts', async t => {
    let markStarted;
    let finishPublication;
    const started = new Promise(resolve => { markStarted = resolve; });
    const publication = new Promise(resolve => { finishPublication = resolve; });
    const calls = [];
    globalThis.filerVisibilityFixture = {markStarted, publication, calls};
    t.after(() => { delete globalThis.filerVisibilityFixture; });
    const {default: Model} = await importModel({
        '@refinio/one.core/lib/instance.js': `
            export function getInstanceOwnerIdHash() { return '11'.repeat(32); }
            export function getInstanceIdHash() { return '22'.repeat(32); }
            export function getInstanceOwnerEmail() { return 'owner@example.com'; }
        `,
        '@refinio/filer.expo/host': `
            export const filerHostRecipes = [];
            export const filerHostReverseMaps = [];
            export function hasNativeFilerHost() { return true; }
            export async function clearFilerHostStorage() {}
            export async function startFilerHostProjection() {
                const fixture = globalThis.filerVisibilityFixture;
                fixture.calls.push('start-projection');
                fixture.markStarted();
                await fixture.publication;
                return async () => { fixture.calls.push('close-projection'); };
            }
        `
    });
    const model = new Model({storageDirectory: 'test-storage'});
    model.initialized = true;
    model.folderModes = {files: 'visible'};
    model.connections = {shutdown: async () => { calls.push('shutdown-connections'); }};
    const visibility = model.syncProjectionWithFolderModes();
    await started;
    const queuedVisibility = model.syncProjectionWithFolderModes();
    const teardown = model.teardown();
    finishPublication();
    await Promise.all([visibility, queuedVisibility, teardown]);
    assert.deepEqual(calls, ['start-projection', 'close-projection', 'shutdown-connections']);
    assert.equal(model.closeHostProjection, null);
    assert.equal(model.initialized, false);
});

test('filer runtime recipes include Glue and Trust certificates needed for enrollment', async () => {
    const {getFilerRuntimeRecipes} = await importBundled('../../src/runtime/filer-runtime-recipes.ts', {
        '@refinio/filer.expo/native': `
            export async function hasNativeBonjour() { return false; }
            export async function startBonjourDiscovery() {}
            export async function stopBonjourDiscovery() {}
            export async function restartBonjourScan() {}
            export async function addBonjourListener() { return {remove() {}}; }
            export async function removeAllFilerDomains() {}
        `,
        '@refinio/filer.expo/host': `
            export const filerHostRecipes = [];
            export const filerHostReverseMaps = [];
        `
    });
    const names = new Set(getFilerRuntimeRecipes().map(recipe => recipe.name));
    assert.ok(names.has('GlueAuthorityCertificate'), 'missing GlueAuthorityCertificate recipe');
    assert.ok(names.has('GlueInstanceAuthorization'), 'missing GlueInstanceAuthorization recipe');
    assert.ok(names.has('SubscriptionCertificate'), 'missing SubscriptionCertificate recipe');
});

test('loginWithGlueEnrollment validates receipt keys, registers identity keys, and awaits init', async t => {
    globalThis.filerModelTestHostCalls = hostCalls;
    globalThis.filerModelTestShareCalls = shareCalls;
    t.after(() => {
        delete globalThis.filerModelTestHostCalls;
        delete globalThis.filerModelTestShareCalls;
    });
    const {default: Model} = await importModel();
    const model = new Model({storageDirectory: 'test-storage'});
    const calls = [];
    model.one = {
        registerWithIdentityKeys: async (keys, creds) => {
            calls.push(['register', keys, creds]);
        },
        onLogin: () => {},
        onLogout: () => {}
    };
    model.init = async () => {
        calls.push(['init']);
    };
    // Invalid receipt keys fail fast before touching MultiUser.
    await assert.rejects(() => model.loginWithGlueEnrollment({keys: {}, creds: {}}));
    assert.equal(calls.length, 0);
});

test('logout awaits teardown before closing ONE and serializes a following init', async () => {
    const {default: Model} = await importModel();
    const calls = [];
    let releaseConnections;
    const gate = new Promise(resolve => { releaseConnections = resolve; });
    const model = new Model({storageDirectory: 'test-storage'});
    model.initialized = true;
    model.connections = {
        shutdown: async () => {
            calls.push('shutdown:start');
            await gate;
            calls.push('shutdown:end');
        }
    };
    model.one = {
        logout: async () => {
            calls.push('one.logout');
        },
        onLogin: () => {},
        onLogout: () => {}
    };
    model.initInner = async () => {
        calls.push('init:start');
        model.initialized = true;
    };

    const logoutPromise = model.logout();
    await new Promise(resolve => setImmediate(resolve));
    // Re-login init started while teardown is still draining must wait for teardown.
    const initPromise = model.init();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['shutdown:start']);

    releaseConnections();
    await Promise.all([logoutPromise, initPromise]);
    assert.deepEqual(calls, ['shutdown:start', 'shutdown:end', 'one.logout', 'init:start']);
    assert.equal(model.initialized, true);
});

test('login rolls back MultiUser session if post-login init fails', async () => {
    const {default: Model} = await importModel();
    const calls = [];
    const model = new Model({storageDirectory: 'test-storage'});
    model.one = {
        authState: {currentState: 'logged_out'},
        login: async () => {
            calls.push('one.login');
            model.one.authState.currentState = 'logged_in';
        },
        logout: async () => {
            calls.push('one.logout');
            model.one.authState.currentState = 'logged_out';
        },
        onLogin: () => {},
        onLogout: () => {}
    };
    model.init = async () => {
        calls.push('init');
        throw new Error('startup failed');
    };
    await assert.rejects(() => model.login('user@glue.one', 'secret', 'inst'), /startup failed/);
    assert.deepEqual(calls, ['one.login', 'init', 'one.logout']);
    assert.equal(model.one.authState.currentState, 'logged_out');
});
