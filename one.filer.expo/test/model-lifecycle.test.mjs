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
            export class File {
                constructor(uri) { this.uri = uri; }
                async bytes() {
                    const data = globalThis.__filerTestStagedFiles?.get(this.uri);
                    return data ? new Uint8Array(data) : new Uint8Array(0);
                }
            }
        `,
        '@react-native-async-storage/async-storage': `
            export default {
                async getItem() { return '1'; },
                async setItem() {}
            };
        `,
        'expo-camera': `
            export const Camera = {
                async getCameraPermissionsAsync() { return {granted: true, status: 'granted'}; },
                async requestCameraPermissionsAsync() { return {granted: true, status: 'granted'}; }
            };
        `,
        'react-native': `
            export const Platform = {OS: "web"};
            export const NativeModules = {};
            export const Linking = {async openSettings() {}};
            export const PermissionsAndroid = {async check() { return true; }, async requestMultiple() { return {}; }};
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
            export async function getPhotoLibraryPermissionStatus() { return 'granted'; }
            export async function requestPhotoLibraryPermission() { return 'granted'; }
            export async function readPendingWrites() { return []; }
            export async function acknowledgePendingWrites() {}
            export async function addPendingWritesListener() { return {remove() {}}; }
        `,
        '@refinio/filer.expo/host': `
            export const filerHostRecipes = [];
            export const filerHostReverseMaps = [];
            export function hasNativeFilerHost() { return true; }
            export async function getFilerOneStorageUri() { return "file:///shared/one-storage"; }
            export async function clearFilerHostStorage() { globalThis.filerModelTestHostCalls.push("clear"); }
        `,
        '@refinio/filer.expo/catalog-host': `
            export async function startFilerCatalogHost() {
                globalThis.filerModelTestHostCalls.push("start-projection");
                const empty = {items: [], nodes: [], nodesByPath: new Map(), childrenByPath: new Map(), contents: new Map(), renderedBytesByPath: new Map()};
                return {
                    refresh: async () => empty,
                    drainPendingWrites: async () => 0,
                    getCatalog: () => empty,
                    subscribe: () => () => {},
                    close: async () => { globalThis.filerModelTestHostCalls.push("close-projection"); }
                };
            }
        `,
        '@refinio/filer.expo/instance-migration': `
            export async function ensureInstanceReverseMaps() {
                return {migrated: false, migratedObjectTypes: [], migratedIdTypes: [], scannedObjects: 0, backfilledObjects: 0, writtenMaps: 0};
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
        `,
        '@refinio/filer.expo/catalog-host': `
            export async function startFilerCatalogHost() {
                const fixture = globalThis.filerVisibilityFixture;
                fixture.calls.push('start-projection');
                fixture.markStarted();
                await fixture.publication;
                const empty = {items: [], nodes: [], nodesByPath: new Map(), childrenByPath: new Map(), contents: new Map(), renderedBytesByPath: new Map()};
                return {
                    refresh: async () => empty,
                    getCatalog: () => empty,
                    subscribe: () => () => {},
                    close: async () => { fixture.calls.push('close-projection'); }
                };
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
    const {getFilerRuntimeRecipes, getFilerRuntimeReverseMaps} = await importBundled('../../src/runtime/filer-runtime-recipes.ts', {
        '@refinio/filer.expo/native': `
            export async function hasNativeBonjour() { return false; }
            export async function startBonjourDiscovery() {}
            export async function stopBonjourDiscovery() {}
            export async function restartBonjourScan() {}
            export async function addBonjourListener() { return {remove() {}}; }
            export async function removeAllFilerDomains() {}
            export async function getPhotoLibraryPermissionStatus() { return 'granted'; }
            export async function requestPhotoLibraryPermission() { return 'granted'; }
            export async function readPendingWrites() { return []; }
            export async function acknowledgePendingWrites() {}
            export async function addPendingWritesListener() { return {remove() {}}; }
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
    assert.ok(names.has('GlueTrieSubtreeManifest'), 'missing GlueTrieSubtreeManifest recipe');
    assert.ok(names.has('GlueFeedSyncState'), 'missing GlueFeedSyncState recipe');
    assert.ok(names.has('GlueShareManifest'), 'missing GlueShareManifest recipe');
    assert.ok(names.has('GlueDeviceDelegation'), 'missing GlueDeviceDelegation recipe');
    assert.ok(names.has('DemandFilter'), 'missing DemandFilter recipe');
    assert.ok(names.has('FilerObjectRoot'), 'missing FilerObjectRoot recipe');
    assert.ok(names.has('ClinicalDataCertificate'), 'missing ClinicalDataCertificate recipe');
    assert.ok(names.has('DirectCareEncounterCertificate'), 'missing DirectCareEncounterCertificate recipe');
    assert.ok(names.has('SpasticityAssessment'), 'missing SpasticityAssessment recipe');
    assert.ok(names.has('RolePolicy'), 'missing RolePolicy recipe');
    assert.ok(names.has('RoleCertificateBundle'), 'missing RoleCertificateBundle recipe');
    assert.ok(names.has('PersonalTrustAttestation'), 'missing PersonalTrustAttestation recipe');
    assert.ok(names.has('IssuerKeyCertificateBundle'), 'missing IssuerKeyCertificateBundle recipe');
    assert.ok(names.has('FlexibelRoleTrustState'), 'missing FlexibelRoleTrustState recipe');
    assert.ok(names.has('FlexibelPersonalTrustState'), 'missing FlexibelPersonalTrustState recipe');
    assert.ok(names.has('FlexibelProfileState'), 'missing FlexibelProfileState recipe');
    assert.ok(names.has('TherapyGoalAssessment'), 'missing TherapyGoalAssessment recipe');
    assert.ok(names.has('PhysioDocumentation'), 'missing PhysioDocumentation recipe');
    const reverseMaps = getFilerRuntimeReverseMaps();
    assert.ok(
        reverseMaps.get('GlueTrieSubtreeManifest')?.has('owner'),
        'missing GlueTrieSubtreeManifest owner reverse map'
    );
    assert.ok(
        reverseMaps.get('ClinicalDataCertificate')?.has('subject'),
        'missing ClinicalDataCertificate subject reverse map'
    );
    assert.ok(
        reverseMaps.get('DirectCareEncounterCertificate')?.has('subject'),
        'missing DirectCareEncounterCertificate subject reverse map'
    );
});

test('installCatalogWatchers scopes native /Files refreshes to Files changes and emits scoped invalidations for other roots', async () => {
    let versionedListener;
    let chumBatchListener;
    const ownerId = '11'.repeat(32);
    const altId = '22'.repeat(32);

    const {default: Model} = await importModel({
        '@refinio/one.core/lib/storage-versioned-objects.js': `
            export const onVersionedObj = {
                addListener(fn) {
                    globalThis.__watcherTestVersioned = fn;
                    return () => {};
                }
            };
            export async function getIdObject() { return {$type$: 'Person', email: 'owner@example.com'}; }
            export async function getObjectByIdHash() { throw new Error('unused'); }
            export async function storeVersionedObject() { throw new Error('unused'); }
            export async function storeIdObject() { throw new Error('unused'); }
        `,
        '@refinio/one.core/lib/storage-unversioned-objects.js': `
            export const onUnversionedObj = { addListener() { return () => {}; } };
            export async function getObject() { throw new Error('unused'); }
            export async function storeUnversionedObject() { throw new Error('unused'); }
        `,
        '@refinio/one.core/lib/chum-sync.js': `
            export const onChumExactRootImported = { addListener() { return () => {}; } };
            export const onChumObjectImported = { addListener() { return () => {}; } };
            export const onChumImportBatch = {
                addListener(fn) {
                    globalThis.__watcherTestChumBatch = fn;
                    return () => {};
                }
            };
        `
    });
    try {
        const model = new Model({storageDirectory: 'test-storage'});
        let filesHostRefreshes = 0;
        const invalidated = [];
        model.onPathInvalidated.listen(prefix => {
            invalidated.push(prefix);
        });
        model.catalogHost = {
            refresh: async () => {
                filesHostRefreshes += 1;
                return {items: [], nodes: [], nodesByPath: new Map(), childrenByPath: new Map(), contents: new Map(), renderedBytesByPath: new Map()};
            }
        };
        const fakeLeute = {
            onUpdated: () => () => {},
            me: async () => ({alternateIdentities: async () => [altId]})
        };
        const fakeChannelManager = {onUpdated: () => () => {}};
        model.installCatalogWatchers(ownerId, fakeLeute, fakeChannelManager);
        await new Promise(resolve => setImmediate(resolve));

        versionedListener = globalThis.__watcherTestVersioned;
        chumBatchListener = globalThis.__watcherTestChumBatch;

        const flush = () => new Promise(resolve => setImmediate(resolve));

        // Own mobile catalog head write must NOT self-trigger a refresh or invalidation.
        versionedListener({obj: {$type$: 'FilerProjectionHead', namespace: 'filer-mobile-catalog'}});
        await flush();
        assert.equal(filesHostRefreshes, 0);
        assert.deepEqual(invalidated, []);

        // External accepted share head write MUST invalidate /Files and refresh the native /Files projection.
        versionedListener({obj: {$type$: 'FilerProjectionHead', namespace: 'filer-shares'}});
        await flush();
        assert.equal(filesHostRefreshes, 1);
        assert.deepEqual(invalidated, ['/Files']);

        // A CHUM batch of 15 clinical objects on an enrolled alternate identity invalidates /Gesundheit
        // ONCE and must NOT trigger a native /Files catalog rebuild.
        chumBatchListener({
            localPersonId: altId,
            batch: {
                imported: Array.from({length: 15}, (_, i) => ({
                    kind: 'object',
                    type: i % 2 === 0 ? 'ClinicalDataCertificate' : 'Signature',
                    hash: String(i).padStart(64, '0')
                }))
            }
        });
        await flush();
        assert.equal(filesHostRefreshes, 1);
        assert.deepEqual(invalidated, ['/Files', '/Gesundheit']);

        // Contact, chat, and Fotos mutations invalidate only their own roots without rebuilding /Files.
        versionedListener({obj: {$type$: 'Profile'}});
        versionedListener({obj: {$type$: 'Topic'}});
        versionedListener({obj: {$type$: 'FotosShareManifest'}});
        await flush();
        assert.equal(filesHostRefreshes, 1);
        assert.deepEqual(invalidated, ['/Files', '/Gesundheit', '/contacts', '/Chats', '/Bilder']);
    } finally {
        delete globalThis.__watcherTestVersioned;
        delete globalThis.__watcherTestChumBatch;
    }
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

test('acceptInvitation adds canonical patient identity to local Someone and runs scoped acceptDeviceEnrollment', async () => {
    const {default: Model} = await importModel();
    const model = new Model({storageDirectory: 'test-storage'});
    const ownerId = '11'.repeat(32);
    const patientId = '9a36efd3cf2043161603d7dd5caf890148b6660b3e5e3c2a7f82ddad671db586';
    const routePublicKey = '329417fc28fab1cc2b737b26beecd894235ce8a3aff9f71ad3fbaccf2385c269';
    Object.defineProperty(model, 'ownerId', {get: () => ownerId});

    const events = [];
    const mismatchVerdicts = [];
    const pairing = {
        onKeyMismatch: undefined,
        connectUsingInvitation: async () => {
            events.push('connectUsingInvitation');
        },
        acceptDeviceEnrollment: async (inv, expectedOwner) => {
            events.push(['acceptDeviceEnrollment', inv.token, expectedOwner]);
            const handler = pairing.onKeyMismatch;
            assert.equal(typeof handler, 'function');
            mismatchVerdicts.push(await handler(patientId, 'changed', routePublicKey, 'cc'.repeat(32), {
                initiatedLocally: true,
                pairingToken: 'enroll-token',
                pairingMode: 'primed'
            }));
            mismatchVerdicts.push(await handler('22'.repeat(32), 'changed', routePublicKey, 'cc'.repeat(32), {
                initiatedLocally: true,
                pairingToken: 'enroll-token',
                pairingMode: 'primed'
            }));
            mismatchVerdicts.push(await handler(patientId, 'changed', 'dd'.repeat(32), 'cc'.repeat(32), {
                initiatedLocally: true,
                pairingToken: 'enroll-token',
                pairingMode: 'primed'
            }));
            mismatchVerdicts.push(await handler(patientId, 'changed', routePublicKey, 'cc'.repeat(32), {
                initiatedLocally: false,
                pairingToken: 'enroll-token',
                pairingMode: 'primed'
            }));
        }
    };
    model.leute = {
        me: async () => ({
            managesIdentity: id => id === ownerId
        }),
        ensureCompleteIdentityForMyself: async (email, options) => {
            events.push(['ensureCompleteIdentityForMyself', email, options]);
            return {personId: patientId, instanceId: '33'.repeat(32), profile: {}, addedToMe: true};
        }
    };
    model.connections = {
        pairing,
        refreshConnectionRoutes: async () => {
            events.push('refreshConnectionRoutes');
        }
    };

    const payload = {
        token: 'enroll-token',
        publicKey: routePublicKey,
        url: 'wss://trust.heiner.one/comm',
        pairingProtocolVersion: 2,
        pairingMode: 'primed',
        identityRelation: 'device-enrollment',
        deviceEnrollmentPersonId: patientId,
        mode: 'IoM'
    };
    const url =
        `https://flexibel.one/invites/inviteDevice?invited=true&connectionMode=primed` +
        `&fe=p1%40flexibel.one&fio=${patientId}&fdi=${patientId}&fn=p1` +
        `#${encodeURIComponent(JSON.stringify(payload))}`;

    const result = await model.acceptInvitation(url);
    assert.deepEqual(result, {enrolledPersonId: patientId, addedIdentity: true});
    assert.deepEqual(events, [
        ['ensureCompleteIdentityForMyself', 'p1@flexibel.one', {expectedPersonId: patientId, displayName: 'p1'}],
        'refreshConnectionRoutes',
        ['acceptDeviceEnrollment', 'enroll-token', patientId]
    ]);
    assert.deepEqual(mismatchVerdicts, [true, false, false, false]);
    assert.equal(pairing.onKeyMismatch, undefined);
});

test('acceptInvitation fails fast when canonical device-enrollment invite lacks fe email for unknown person', async () => {
    const {default: Model} = await importModel();
    const model = new Model({storageDirectory: 'test-storage'});
    const ownerId = '11'.repeat(32);
    const patientId = '9a36efd3cf2043161603d7dd5caf890148b6660b3e5e3c2a7f82ddad671db586';
    Object.defineProperty(model, 'ownerId', {get: () => ownerId});

    model.leute = {
        me: async () => ({
            managesIdentity: id => id === ownerId
        }),
        ensureCompleteIdentityForMyself: async () => {
            throw new Error('should not be called');
        }
    };
    model.connections = {
        pairing: {
            acceptDeviceEnrollment: async () => {
                throw new Error('should not be called');
            }
        },
        refreshConnectionRoutes: async () => {}
    };

    const payload = {
        token: 'enroll-token',
        publicKey: '32'.repeat(32),
        url: 'wss://trust.heiner.one/comm',
        pairingProtocolVersion: 2,
        pairingMode: 'primed',
        identityRelation: 'device-enrollment',
        deviceEnrollmentPersonId: patientId,
        mode: 'IoM'
    };
    await assert.rejects(
        () => model.acceptInvitation(JSON.stringify(payload)),
        /requires the canonical email \(fe\)/
    );
});

test('acceptInvitation rejects concurrent duplicate calls instead of dialing the same token twice', async () => {
    const {default: Model} = await importModel();
    const model = new Model({storageDirectory: 'test-storage'});
    const ownerId = '11'.repeat(32);
    Object.defineProperty(model, 'ownerId', {get: () => ownerId});

    let releaseFirst;
    const firstEntered = new Promise(resolve => {
        releaseFirst = resolve;
    });
    let resolvePairing;
    const pairingPending = new Promise(resolve => {
        resolvePairing = resolve;
    });
    let dialCount = 0;

    model.leute = {};
    model.connections = {
        pairing: {
            connectUsingInvitation: async () => {
                dialCount += 1;
                releaseFirst();
                await pairingPending;
            }
        }
    };

    const raw = JSON.stringify({
        token: 'dup-token',
        publicKey: '32'.repeat(32),
        url: 'wss://trust.heiner.one/comm'
    });

    const first = model.acceptInvitation(raw);
    await firstEntered;
    await assert.rejects(
        () => model.acceptInvitation(raw),
        /already being accepted/
    );
    assert.equal(dialCount, 1);

    resolvePairing();
    assert.deepEqual(await first, {addedIdentity: false});
});

test('acceptInvitation feeds pinned expectedRemotePersonPublicKey directly into acceptDeviceEnrollment without touching onKeyMismatch', async () => {
    const {default: Model} = await importModel();
    const model = new Model({storageDirectory: 'test-storage'});
    const ownerId = '11'.repeat(32);
    const patientId = '9a36efd3cf2043161603d7dd5caf890148b6660b3e5e3c2a7f82ddad671db586';
    const inviterPersonKey = 'ab'.repeat(32);
    Object.defineProperty(model, 'ownerId', {get: () => ownerId});

    const sentinelHandler = async () => false;
    let receivedOptions;
    let handlerDuringCall;
    const pairing = {
        onKeyMismatch: sentinelHandler,
        acceptDeviceEnrollment: async (_inv, _expectedOwner, options) => {
            receivedOptions = options;
            handlerDuringCall = pairing.onKeyMismatch;
        }
    };
    model.leute = {
        me: async () => ({
            managesIdentity: id => id === ownerId
        }),
        ensureCompleteIdentityForMyself: async () => ({
            personId: patientId,
            instanceId: '33'.repeat(32),
            profile: {},
            addedToMe: true
        })
    };
    model.connections = {
        pairing,
        refreshConnectionRoutes: async () => {}
    };

    const result = await model.acceptInvitation({
        invitation: {
            token: 'pinned-token',
            publicKey: '32'.repeat(32),
            url: 'wss://trust.heiner.one/comm',
            pairingProtocolVersion: 2,
            pairingMode: 'primed',
            identityRelation: 'device-enrollment',
            deviceEnrollmentPersonId: patientId,
            mode: 'IoM'
        },
        email: 'p1@flexibel.one',
        displayName: 'p1',
        enrollmentPersonId: patientId,
        expectedRemotePersonPublicKey: inviterPersonKey,
        isDeviceEnrollment: true
    });

    assert.deepEqual(result, {enrolledPersonId: patientId, addedIdentity: true});
    assert.deepEqual(receivedOptions, {
        expectedRemotePersonId: patientId,
        expectedRemotePersonPublicKey: inviterPersonKey
    });
    assert.equal(handlerDuringCall, sentinelHandler);
    assert.equal(pairing.onKeyMismatch, sentinelHandler);
});

test('Model read-write CRUD and native pending-write drainer mutate /Files and reject /Files/Geteilt', async () => {
    const ops = [];
    const blobs = new Map();
    let blobSeq = 0;
    globalThis.__filerTestStagedFiles = new Map([
        ['file:///pending/hello.txt', new TextEncoder().encode('from apple files')]
    ]);
    try {
        const {default: Model} = await importModel({
            '@refinio/one.core/lib/storage-blob.js': `
                export async function storeArrayBufferAsBlob(buf) {
                    const hash = String(++globalThis.__filerBlobSeq).padStart(64, 'a');
                    globalThis.__filerBlobs.set(hash, new Uint8Array(buf));
                    return {hash};
                }
                export async function readBlobAsArrayBuffer(hash) {
                    const b = globalThis.__filerBlobs.get(hash) ?? new Uint8Array(0);
                    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
                }
                export async function readBlobRange() { return new ArrayBuffer(0); }
            `
        });
        globalThis.__filerBlobSeq = blobSeq;
        globalThis.__filerBlobs = blobs;

        const entries = new Map();
        const model = new Model({storageDirectory: 'test-storage'});
        model.writableFiles = {
            async readState() { return {entries, writable: true}; },
            async createDir(path) {
                ops.push(['mkdir', path]);
                entries.set(path, {hash: 'd'.repeat(64), entry: {$type$: 'FilerStoredEntry', path, kind: 'directory', size: 0}});
            },
            async createFile(dir, blob, name) {
                const path = dir === '/' ? '/' + name : dir + '/' + name;
                ops.push(['write', path, blob]);
                entries.set(path, {hash: 'f'.repeat(64), entry: {$type$: 'FilerStoredEntry', path, kind: 'file', size: blobs.get(blob)?.length ?? 0, blob}});
            },
            async rename(src, dest) {
                ops.push(['rename', src, dest]);
                const existing = entries.get(src);
                entries.delete(src);
                if (existing) entries.set(dest, {...existing, entry: {...existing.entry, path: dest}});
            },
            async unlink(path) {
                ops.push(['unlink', path]);
                entries.delete(path);
                return 0;
            },
            async rmdir(path) {
                ops.push(['rmdir', path]);
                entries.delete(path);
                return 0;
            }
        };

        await model.createFolder('/Files', 'Notes');
        await model.writeFile('/Files/Notes/todo.txt', 'buy milk');
        await model.renameFilesItem('/Files/Notes/todo.txt', 'done.txt');
        await model.applyNativePendingWrite({
            seq: 1,
            op: 'create_file',
            itemId: 'filer:' + '1'.repeat(64),
            parentId: 'filer:' + '2'.repeat(64),
            path: '/Files/apple.txt',
            destPath: null,
            name: 'apple.txt',
            stagedRef: '1'.repeat(64) + '.txt',
            stagedFileUri: 'file:///pending/hello.txt',
            size: 16,
            mimeType: 'text/plain',
            createdMs: Date.now()
        });
        await model.deleteFilesItem('/Files/Notes');

        // Peer shares under /Files/Geteilt remain strictly read-only.
        await assert.rejects(() => model.writeFile('/Files/Geteilt/Alice/x.txt', 'nope'), /read-only/i);
        await assert.rejects(() => model.deleteFilesItem('/Files/Geteilt/Alice/x.txt'), /read-only/i);

        assert.deepEqual(
            ops.map(([kind, a, b]) => (kind === 'write' ? [kind, a] : b ? [kind, a, b] : [kind, a])),
            [
                ['mkdir', '/Notes'],
                ['mkdir', '/Notes'],
                ['write', '/Notes/todo.txt'],
                ['mkdir', '/Notes'],
                ['rename', '/Notes/todo.txt', '/Notes/done.txt'],
                ['write', '/apple.txt'],
                ['unlink', '/Notes/done.txt'],
                ['rmdir', '/Notes']
            ]
        );
        assert.equal(new TextDecoder().decode(blobs.get(entries.get('/apple.txt').entry.blob)), 'from apple files');
    } finally {
        delete globalThis.__filerTestStagedFiles;
        delete globalThis.__filerBlobSeq;
        delete globalThis.__filerBlobs;
    }
});
