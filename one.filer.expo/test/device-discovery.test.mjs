import {strict as assert} from 'node:assert';
import test from 'node:test';
import {importBundled} from './helpers/bundle.mjs';

const LOCAL_OWNER = '11'.repeat(32);
const LOCAL_INSTANCE = '22'.repeat(32);
const LOCAL_PUBKEY = '33'.repeat(32);
const REMOTE_INSTANCE = '44'.repeat(32);
const REMOTE_PUBKEY = '55'.repeat(32);
const REMOTE_SIGNKEY = '66'.repeat(32);
const OTHER_OWNER = '77'.repeat(32);
const OTHER_INSTANCE = '88'.repeat(32);
const OTHER_PUBKEY = '99'.repeat(32);

class FakeZeroconf {
    handlers = new Map();
    published = [];
    unpublished = [];
    scans = [];
    stops = 0;

    on(event, handler) {
        const list = this.handlers.get(event) ?? [];
        list.push(handler);
        this.handlers.set(event, list);
    }

    emit(event, payload) {
        for (const handler of this.handlers.get(event) ?? []) {
            handler(payload);
        }
    }

    publishService(type, protocol, domain, name, port, txt) {
        this.published.push({type, protocol, domain, name, port, txt});
    }

    unpublishService(name) {
        this.unpublished.push(name);
    }

    scan(type, protocol, domain) {
        this.scans.push({type, protocol, domain});
    }

    stop() {
        this.stops += 1;
    }

    removeDeviceListeners() {
        this.handlers.clear();
    }
}

async function importMdnsAdapter() {
    return importBundled('../../src/runtime/mobile-mdns-adapter.ts', {
        'react-native': `
            export const Platform = {OS: "ios"};
            export const NativeModules = {};
            export const AppState = {addEventListener: () => ({remove() {}})};
        `,
        '@refinio/filer.expo/native': `
            export async function hasNativeBonjour() { return false; }
            export async function startBonjourDiscovery() {}
            export async function stopBonjourDiscovery() {}
            export async function restartBonjourScan() {}
            export async function addBonjourListener() { return {remove() {}}; }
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
        `
    });
}

async function importDiscoveryController() {
    return importBundled('../../src/runtime/device-discovery.ts', {
        'react-native': `
            export const Platform = {OS: "ios"};
            export const NativeModules = {};
            export const AppState = {addEventListener: () => ({remove() {}})};
        `,
        '@refinio/filer.expo/native': `
            export async function hasNativeBonjour() { return false; }
            export async function startBonjourDiscovery() {}
            export async function stopBonjourDiscovery() {}
            export async function restartBonjourScan() {}
            export async function addBonjourListener() { return {remove() {}}; }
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
        `
    });
}

test('MobileMDNSDiscoveryAdapter publishes canonical _one-refinio._udp TXT and filters/resolves peers', async () => {
    const {MobileMDNSDiscoveryAdapter} = await importMdnsAdapter();
    const fake = new FakeZeroconf();
    let appStateListener = null;
    let now = 1_700_000_000_000;

    const adapter = new MobileMDNSDiscoveryAdapter(
        {
            deviceId: LOCAL_INSTANCE,
            pubKey: LOCAL_PUBKEY,
            personId: LOCAL_OWNER,
            email: 'gecko@glue.one',
            displayName: 'ONE Filer iPhone',
            platform: 'ios',
            deviceType: 'ios',
            capabilities: ['commserver-relay']
        },
        {
            hasNativeModule: () => true,
            createZeroconf: () => fake,
            addAppStateListener: listener => {
                appStateListener = listener;
                return {remove() {}};
            },
            now: () => now
        }
    );

    const discovered = [];
    const updated = [];
    const lost = [];
    adapter.onPeerDiscovered(peer => discovered.push(peer));
    adapter.onPeerUpdated(peer => updated.push(peer));
    adapter.onPeerLost(peerId => lost.push(peerId));

    await adapter.initialize();
    await adapter.startListening();

    assert.equal(fake.published.length, 1);
    assert.equal(fake.published[0].type, 'one-refinio');
    assert.equal(fake.published[0].protocol, 'udp');
    assert.equal(fake.published[0].name, LOCAL_INSTANCE.slice(0, 16));
    assert.equal(fake.published[0].txt.deviceId, LOCAL_INSTANCE);
    assert.equal(fake.published[0].txt.pubkey, LOCAL_PUBKEY);
    assert.equal(fake.published[0].txt.personId, LOCAL_OWNER);
    assert.equal(fake.published[0].txt.name, 'ONE Filer iPhone');
    assert.equal(fake.scans.length, 1);

    // Self-announcement is ignored.
    fake.emit('resolved', {
        name: LOCAL_INSTANCE.slice(0, 16),
        port: 49497,
        addresses: ['192.168.1.10'],
        txt: {deviceId: LOCAL_INSTANCE, pubkey: LOCAL_PUBKEY, name: 'ONE Filer iPhone'}
    });
    assert.equal(discovered.length, 0);

    // Invalid pubkey is ignored.
    fake.emit('resolved', {
        name: 'bad-device',
        port: 49497,
        addresses: ['192.168.1.11'],
        txt: {deviceId: REMOTE_INSTANCE, pubkey: 'not-a-hex-key', name: 'Bad'}
    });
    assert.equal(discovered.length, 0);

    // Valid remote device resolves (prefers non-link-local IPv4 over IPv6 / 169.254).
    fake.emit('resolved', {
        name: REMOTE_INSTANCE.slice(0, 16),
        port: 49497,
        addresses: ['fe80::1', '169.254.1.5', '192.168.1.42'],
        txt: {
            deviceId: REMOTE_INSTANCE,
            pubkey: REMOTE_PUBKEY,
            publicSignKey: REMOTE_SIGNKEY,
            personId: LOCAL_OWNER,
            name: 'MacBook Pro',
            deviceType: 'macbook',
            instancePlatform: 'cube',
            capabilities: 'quicvc,commserver-relay'
        }
    });
    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].id, REMOTE_INSTANCE);
    assert.equal(discovered[0].name, 'MacBook Pro');
    assert.equal(discovered[0].address, '192.168.1.42:49497');
    assert.equal(discovered[0].deviceType, 'macbook');
    assert.equal(discovered[0].platform, 'cube');
    assert.equal(discovered[0].personId, LOCAL_OWNER);

    // Linux/Docker peer with empty A/AAAA addresses still resolves via TXT quicvcHost/quicvcPort.
    fake.emit('resolved', {
        name: OTHER_INSTANCE.slice(0, 16),
        port: 49497,
        addresses: [],
        txt: {
            deviceId: OTHER_INSTANCE,
            pubkey: OTHER_PUBKEY,
            personId: LOCAL_OWNER,
            name: 'vger-headless-spark',
            deviceType: 'linux',
            instancePlatform: 'headless',
            capabilities: 'quicvc,websocket',
            quicvcHost: '192.168.178.117',
            quicvcPort: '49497'
        }
    });
    assert.equal(discovered.length, 2);
    assert.equal(discovered[1].id, OTHER_INSTANCE);
    assert.equal(discovered[1].name, 'vger-headless-spark');
    assert.equal(discovered[1].address, '192.168.178.117:49497');

    // Backgrounding pauses scan without unpublishing; foregrounding resumes scan.
    appStateListener('background');
    assert.equal(fake.unpublished.length, 0);
    appStateListener('active');
    assert.equal(fake.scans.length, 2);

    // Stopping while backgrounded unpublishes and prevents foreground resume from restarting scan.
    appStateListener('background');
    adapter.stopListening();
    assert.deepEqual(fake.unpublished, [LOCAL_INSTANCE.slice(0, 16)]);
    appStateListener('active');
    assert.equal(fake.scans.length, 2);

    // Restart listening to exercise removal event.
    await adapter.startListening();

    // Removal emits peer lost.
    fake.emit('remove', REMOTE_INSTANCE.slice(0, 16));
    assert.deepEqual(lost, [REMOTE_INSTANCE]);

    await adapter.shutdown();
});

test('MobileMDNSDiscoveryAdapter serializes stopBonjourDiscovery before startBonjourDiscovery on rename', async () => {
    const events = [];
    let releaseStop;
    const stopGate = new Promise(resolve => { releaseStop = resolve; });
    globalThis.filerMdnsOrderEvents = events;
    globalThis.filerMdnsStopGate = stopGate;
    const {MobileMDNSDiscoveryAdapter} = await importBundled('../../src/runtime/mobile-mdns-adapter.ts', {
        'react-native': `
            export const Platform = {OS: "ios"};
            export const NativeModules = {};
            export const AppState = {addEventListener: () => ({remove() {}})};
        `,
        '@refinio/filer.expo/native': `
            export async function hasNativeBonjour() { return true; }
            export async function startBonjourDiscovery(_t, _p, _d, _n, _port, txt) {
                globalThis.filerMdnsOrderEvents.push('start:' + txt.name);
            }
            export async function stopBonjourDiscovery() {
                globalThis.filerMdnsOrderEvents.push('stop:begin');
                await globalThis.filerMdnsStopGate;
                globalThis.filerMdnsOrderEvents.push('stop:end');
            }
            export async function restartBonjourScan() {}
            export async function addBonjourListener() { return {remove() {}}; }
        `,
        'react-native-zeroconf': 'export default class Zeroconf {}'
    });
    try {
        const adapter = new MobileMDNSDiscoveryAdapter({
            deviceId: LOCAL_INSTANCE,
            pubKey: LOCAL_PUBKEY,
            personId: LOCAL_OWNER,
            displayName: 'Old Name',
            platform: 'ios',
            deviceType: 'ios'
        });
        await adapter.initialize();
        await adapter.startListening();
        adapter.updateDisplayName('New Name');
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(events, ['start:Old Name', 'stop:begin']);
        releaseStop();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(events, ['start:Old Name', 'stop:begin', 'stop:end', 'start:New Name']);
        await adapter.shutdown();
    } finally {
        delete globalThis.filerMdnsOrderEvents;
        delete globalThis.filerMdnsStopGate;
    }
});

test('DeviceDiscoveryController merges LAN mDNS and glue.one presence, keeps surviving source, and orders own devices first', async t => {
    const {DeviceDiscoveryController} = await importDiscoveryController();

    const listeners = {discovered: [], updated: [], lost: []};
    let listening = false;
    const localProvider = {
        async initialize() {},
        async startListening() {
            listening = true;
        },
        stopListening() {
            listening = false;
        },
        async scan() {
            return [];
        },
        onPeerDiscovered(cb) {
            listeners.discovered.push(cb);
        },
        onPeerUpdated(cb) {
            listeners.updated.push(cb);
        },
        onPeerLost(cb) {
            listeners.lost.push(cb);
        },
        async shutdown() {
            listening = false;
        }
    };

    let activeConnections = [];
    const controller = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer iPhone',
        platform: 'ios',
        deviceType: 'ios',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: true,
        leute: {},
        connections: {
            connectionsInfo: () => activeConnections
        },
        localDiscoveryProvider: localProvider,
        enableGluePresence: false
    });

    t.after(() => controller.stop());
    await controller.start();
    // Enable 'glue' source alongside 'mdns' to test cross-source merging directly.
    controller.unified.setSupportedSources(['mdns', 'glue']);

    assert.equal(listening, true);

    // Discover another person's device over mDNS first.
    const now = Date.now();
    for (const cb of listeners.discovered) {
        cb({
            id: OTHER_INSTANCE,
            name: 'Partner Cube',
            address: '192.168.1.99:49497',
            publicKey: OTHER_PUBKEY,
            personId: OTHER_OWNER,
            deviceType: 'linux',
            platform: 'cube',
            capabilities: ['quicvc'],
            discoveredAt: now,
            lastSeenAt: now
        });
    }

    // Discover our own MacBook over both mDNS and glue.one.
    for (const cb of listeners.discovered) {
        cb({
            id: REMOTE_INSTANCE,
            name: 'My MacBook',
            address: '192.168.1.42:49497',
            publicKey: REMOTE_PUBKEY,
            personId: LOCAL_OWNER,
            deviceType: 'macbook',
            capabilities: ['commserver-relay'],
            discoveredAt: now,
            lastSeenAt: now
        });
    }
    controller.unified.observe({
        source: 'glue',
        deviceId: REMOTE_INSTANCE,
        displayName: 'gecko@glue.one',
        claimedPersonId: LOCAL_OWNER,
        devicePublicKey: REMOTE_PUBKEY,
        routes: [{transport: 'commserver-relay', address: 'wss://api.glue.one/comm'}],
        capabilities: ['commserver-relay'],
        observedAt: now + 100
    });
    controller.unified.markObservationVerified('glue', REMOTE_INSTANCE, true);
    // DiscoveryService dispatches OEvent listeners on the microtask queue.
    await new Promise(resolve => setImmediate(resolve));

    let snap = controller.getSnapshot();
    assert.equal(snap.devices.length, 2);
    // Verified own person's device sorts ahead of partner device.
    assert.equal(snap.devices[0].deviceId, REMOTE_INSTANCE);
    assert.equal(snap.devices[0].isOwnPerson, true);
    assert.equal(snap.devices[0].name, 'My MacBook');
    assert.deepEqual(snap.devices[0].sources.sort(), ['glue', 'mdns']);
    assert.equal(snap.devices[1].deviceId, OTHER_INSTANCE);
    assert.equal(snap.devices[1].isOwnPerson, false);

    // Unverified LAN mDNS device claiming LOCAL_OWNER must NOT earn isOwnPerson trust.
    const spoofedInstance = 'aa'.repeat(32);
    for (const cb of listeners.discovered) {
        cb({
            id: spoofedInstance,
            name: 'Spoofed LAN Device',
            address: '192.168.1.77:49497',
            publicKey: 'bb'.repeat(32),
            personId: LOCAL_OWNER,
            deviceType: 'linux',
            capabilities: ['quicvc'],
            discoveredAt: now + 200,
            lastSeenAt: now + 200
        });
    }
    await new Promise(resolve => setImmediate(resolve));
    snap = controller.getSnapshot();
    const spoofed = snap.devices.find(device => device.deviceId === spoofedInstance);
    assert.ok(spoofed);
    assert.equal(spoofed.isOwnPerson, false);
    assert.notEqual(spoofed.binding, 'verified');
    assert.equal(snap.devices[0].deviceId, REMOTE_INSTANCE);

    // Disabling local discovery withdraws mDNS observations while keeping live glue.one device.
    controller.setLocalDiscoveryEnabled(false);
    assert.equal(listening, false);
    snap = controller.getSnapshot();
    assert.equal(snap.devices.length, 1);
    assert.equal(snap.devices[0].deviceId, REMOTE_INSTANCE);
    assert.deepEqual(snap.devices[0].sources, ['glue']);

    // Reflecting active connection state.
    activeConnections = [{isConnected: true, remoteInstanceId: REMOTE_INSTANCE, remotePublicKey: REMOTE_PUBKEY}];
    snap = controller.getSnapshot();
    assert.equal(snap.devices[0].isConnected, true);

    await controller.stop();
});

test('DeviceDiscoveryController reports explicit unavailable reason when native mDNS is absent', async () => {
    const {DeviceDiscoveryController} = await importDiscoveryController();
    const controller = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer Web',
        platform: 'expo',
        deviceType: 'mobile',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: true,
        leute: {},
        connections: {connectionsInfo: () => []},
        isLocalMdnsSupported: () => false,
        enableGluePresence: false
    });

    await controller.start();
    const snap = controller.getSnapshot();
    assert.equal(snap.diagnostics.localMdnsSupported, false);
    assert.equal(snap.diagnostics.localDiscoveryActive, false);
    assert.match(snap.diagnostics.localMdnsUnavailableReason ?? '', /RNZeroconf|Bonjour/);
    await controller.stop();
});

test('DeviceDiscoveryController enriches verified devices from matched RuntimeSupply, separates transports from services, and hides owner info on unverified sightings', async t => {
    const {DeviceDiscoveryController} = await importDiscoveryController();
    const supplyListeners = new Set();
    const supplies = new Map([
        [OTHER_INSTANCE, {
            deviceName: 'Alice Spark',
            platform: 'headless',
            os: 'Linux 6.8',
            arch: 'arm64',
            deviceModel: 'DGX Spark',
            app: 'VGER Headless',
            transports: ['commserver-relay', 'webrtc'],
            supportedPlans: ['AIAssistantPlan', 'ChatPlan']
        }]
    ]);
    const seeded = [];

    const controller = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer iPhone',
        platform: 'ios',
        deviceType: 'ios',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: false,
        leute: {},
        connections: {connectionsInfo: () => []},
        isLocalMdnsSupported: () => false,
        enableGluePresence: false,
        getMatchedSupply: instanceId => supplies.get(instanceId),
        onSupplyChanged: listener => {
            supplyListeners.add(listener);
            return () => supplyListeners.delete(listener);
        },
        getVerifiedOwnerInfo: personId => (
            personId === OTHER_OWNER
                ? {ownerName: 'Alice', ownerEmail: 'alice@glue.one'}
                : undefined
        ),
        onVerifiedInstanceObserved: (instanceId, personId) => {
            seeded.push({instanceId, personId});
        }
    });
    t.after(() => controller.stop());

    await controller.start();
    controller.unified.setSupportedSources(['glue', 'mdns']);

    const now = Date.now();
    // Verified trusted IoP device.
    controller.unified.observe({
        source: 'glue',
        deviceId: OTHER_INSTANCE,
        displayName: 'Instance 88888888',
        claimedPersonId: OTHER_OWNER,
        devicePublicKey: OTHER_PUBKEY,
        routes: [{transport: 'commserver-relay'}],
        capabilities: ['webrtc', 'ConnectionPlan'],
        observedAt: now
    });
    controller.unified.markObservationVerified('glue', OTHER_INSTANCE, true);

    // Unverified mDNS sighting claiming OTHER_OWNER must not receive owner PII or supply context.
    controller.unified.observe({
        source: 'mdns',
        deviceId: REMOTE_INSTANCE,
        displayName: 'Unverified Mac',
        claimedPersonId: OTHER_OWNER,
        devicePublicKey: REMOTE_PUBKEY,
        routes: [{transport: 'quicvc'}],
        capabilities: ['quicvc'],
        observedAt: now
    });
    await new Promise(resolve => setImmediate(resolve));

    const snap = controller.getSnapshot();
    const verified = snap.devices.find(device => device.deviceId === OTHER_INSTANCE);
    assert.ok(verified);
    assert.equal(verified.name, 'Alice Spark');
    assert.equal(verified.os, 'Linux 6.8');
    assert.equal(verified.arch, 'arm64');
    assert.equal(verified.deviceModel, 'DGX Spark');
    assert.equal(verified.app, 'VGER Headless');
    assert.equal(verified.ownerName, 'Alice');
    assert.equal(verified.ownerEmail, 'alice@glue.one');
    assert.deepEqual(verified.transports, ['commserver-relay', 'webrtc']);
    assert.deepEqual(verified.services, ['AIAssistantPlan', 'ChatPlan', 'ConnectionPlan']);
    assert.ok(seeded.some(item => item.instanceId === OTHER_INSTANCE && item.personId === OTHER_OWNER));

    const unverified = snap.devices.find(device => device.deviceId === REMOTE_INSTANCE);
    assert.ok(unverified);
    assert.equal(unverified.ownerName, undefined);
    assert.equal(unverified.ownerEmail, undefined);
    assert.equal(unverified.os, undefined);
    assert.deepEqual(unverified.transports, ['quicvc']);
    assert.deepEqual(unverified.services, []);
});

function createFakeConnection() {
    const enterListeners = new Set();
    const conn = {
        closedReason: undefined,
        closedCalls: [],
        state: {
            currentState: 'open',
            onEnterState(listener) {
                enterListeners.add(listener);
                return () => enterListeners.delete(listener);
            }
        },
        close(reason) {
            this.closedCalls.push(reason);
            this.closedReason = reason;
            this.state.currentState = 'closed';
            for (const listener of [...enterListeners]) {
                listener('closed');
            }
        }
    };
    return conn;
}

test('DeviceDiscoveryController.connectDevice hands off relay socket to ConnectionsModel CHUM and avoids duplicate dials', async () => {
    const {DeviceDiscoveryController} = await importDiscoveryController();
    const activeConnections = [];
    const connListeners = new Set();
    const emitConnections = () => {
        for (const listener of [...connListeners]) listener();
    };
    const transitionCalls = [];
    const dialCalls = [];
    const observedVerified = [];

    const controller = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer iPhone',
        platform: 'ios',
        deviceType: 'ios',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: false,
        leute: {},
        connections: {
            connectionsInfo: () => activeConnections,
            onConnectionsChange: listener => {
                connListeners.add(listener);
                return () => connListeners.delete(listener);
            },
            transitionPairedConnectionToChum: async (
                conn,
                localPersonId,
                localInstanceId,
                remotePersonId,
                remoteInstanceId,
                initiatedLocally,
                localPublicKey,
                remotePublicKey
            ) => {
                transitionCalls.push({
                    conn,
                    localPersonId,
                    localInstanceId,
                    remotePersonId,
                    remoteInstanceId,
                    initiatedLocally,
                    localPublicKey,
                    remotePublicKey
                });
                queueMicrotask(() => {
                    activeConnections.push({
                        isConnected: true,
                        remoteInstanceId,
                        remotePersonId,
                        remotePublicKey
                    });
                    emitConnections();
                });
            }
        },
        isLocalMdnsSupported: () => false,
        enableGluePresence: false,
        getLocalPublicKeyHex: async () => LOCAL_PUBKEY,
        onVerifiedInstanceObserved: (instanceId, personId) => {
            observedVerified.push({instanceId, personId});
        },
        connectToInstanceImpl: async (...args) => {
            dialCalls.push(args);
            return {
                conn: createFakeConnection(),
                personInfo: {personId: LOCAL_OWNER},
                instanceInfo: {localInstanceId: LOCAL_INSTANCE, remoteInstanceId: REMOTE_INSTANCE}
            };
        }
    });

    const device = {
        key: `cand:${REMOTE_INSTANCE}`,
        deviceId: REMOTE_INSTANCE,
        name: 'vger-headless-spark',
        sources: ['mdns'],
        binding: 'unverified',
        claimedPersonId: LOCAL_OWNER,
        isOwnPerson: true,
        publicEncryptionKey: REMOTE_PUBKEY,
        transports: ['commserver-relay'],
        services: [],
        capabilities: [],
        lastObservedAt: Date.now(),
        isConnected: false
    };

    await controller.connectDevice(device);
    assert.equal(dialCalls.length, 1);
    assert.equal(transitionCalls.length, 1);
    assert.equal(transitionCalls[0].initiatedLocally, true);
    assert.equal(transitionCalls[0].localPublicKey, LOCAL_PUBKEY);
    assert.equal(transitionCalls[0].remotePublicKey, REMOTE_PUBKEY);
    assert.deepEqual(observedVerified, [{instanceId: REMOTE_INSTANCE, personId: LOCAL_OWNER}]);

    // Subsequent connect call sees the live CHUM lane and does not dial a duplicate socket.
    await controller.connectDevice(device);
    assert.equal(dialCalls.length, 1);
});

test('DeviceDiscoveryController.connectDevice closes socket and surfaces error if CHUM closes before becoming active', async () => {
    const {DeviceDiscoveryController} = await importDiscoveryController();
    const connListeners = new Set();
    const fakeConn = createFakeConnection();

    const controller = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer iPhone',
        platform: 'ios',
        deviceType: 'ios',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: false,
        leute: {},
        connections: {
            connectionsInfo: () => [],
            onConnectionsChange: listener => {
                connListeners.add(listener);
                return () => connListeners.delete(listener);
            },
            transitionPairedConnectionToChum: async conn => {
                queueMicrotask(() => {
                    conn.close('Remote rejected CHUM admission');
                });
            }
        },
        isLocalMdnsSupported: () => false,
        enableGluePresence: false,
        getLocalPublicKeyHex: async () => LOCAL_PUBKEY,
        connectToInstanceImpl: async () => ({
            conn: fakeConn,
            personInfo: {personId: LOCAL_OWNER},
            instanceInfo: {localInstanceId: LOCAL_INSTANCE, remoteInstanceId: REMOTE_INSTANCE}
        })
    });

    await assert.rejects(
        () => controller.connectDevice({
            key: `cand:${REMOTE_INSTANCE}`,
            deviceId: REMOTE_INSTANCE,
            name: 'vger-headless-spark',
            sources: ['mdns'],
            binding: 'unverified',
            isOwnPerson: true,
            publicEncryptionKey: REMOTE_PUBKEY,
            transports: [],
            services: [],
            capabilities: [],
            lastObservedAt: Date.now(),
            isConnected: false
        }),
        /Remote rejected CHUM admission/
    );
    assert.equal(fakeConn.state.currentState, 'closed');
});

test('DeviceDiscoveryController.connectDevice resolves Lower-priority race only when local lane is active', async () => {
    const {DeviceDiscoveryController} = await importDiscoveryController();
    let activeConnections = [];

    const controller = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer iPhone',
        platform: 'ios',
        deviceType: 'ios',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: false,
        leute: {},
        connections: {
            connectionsInfo: () => activeConnections,
            onConnectionsChange: () => () => {}
        },
        isLocalMdnsSupported: () => false,
        enableGluePresence: false,
        getLocalPublicKeyHex: async () => LOCAL_PUBKEY,
        connectToInstanceImpl: async () => {
            throw new Error(
                'WSP-ONCL0: Aborted: Connection closed Original message: The websocket was closed: Close called: Lower-priority connection - keeping active connection'
            );
        }
    });

    const device = {
        key: `cand:${REMOTE_INSTANCE}`,
        deviceId: REMOTE_INSTANCE,
        name: 'vger-headless-spark',
        sources: ['mdns'],
        binding: 'unverified',
        isOwnPerson: true,
        publicEncryptionKey: REMOTE_PUBKEY,
        transports: [],
        services: [],
        capabilities: [],
        lastObservedAt: Date.now(),
        isConnected: false
    };

    // Without a local active lane, surface the real error.
    await assert.rejects(() => controller.connectDevice(device), /Lower-priority connection/);

    // When a reciprocal inbound lane became active during the dial race, treat as connected.
    const racingController = new DeviceDiscoveryController({
        ownerId: LOCAL_OWNER,
        instanceId: LOCAL_INSTANCE,
        displayName: () => 'ONE Filer iPhone',
        platform: 'ios',
        deviceType: 'ios',
        commServerUrl: 'wss://api.glue.one/comm',
        initialLocalDiscoveryEnabled: false,
        leute: {},
        connections: {
            connectionsInfo: () => activeConnections,
            onConnectionsChange: () => () => {}
        },
        isLocalMdnsSupported: () => false,
        enableGluePresence: false,
        getLocalPublicKeyHex: async () => LOCAL_PUBKEY,
        connectToInstanceImpl: async () => {
            activeConnections = [{isConnected: true, remoteInstanceId: REMOTE_INSTANCE, remotePublicKey: REMOTE_PUBKEY}];
            throw new Error(
                'WSP-ONCL0: Aborted: Connection closed Original message: The websocket was closed: Close called: Lower-priority connection - keeping active connection'
            );
        }
    });

    await racingController.connectDevice(device);
});
