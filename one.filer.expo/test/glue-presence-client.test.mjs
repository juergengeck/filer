import {strict as assert} from 'node:assert';
import {setImmediate as drainEvents} from 'node:timers/promises';
import test from 'node:test';
import {UnifiedPeerDiscovery} from '@refinio/connection.core/discovery/UnifiedPeerDiscovery.js';
import {importBundled} from './helpers/bundle.mjs';

const owner = '11'.repeat(32);
const iphone = '22'.repeat(32);
const iphoneKey = 'ab'.repeat(32);

async function startClient(t, extra = {}) {
    const objects = new Map([[iphone, {publicKey: iphoneKey}], [owner, {}]]);
    const idObjects = new Map();
    const objectListeners = new Set();
    const exactRootListeners = new Set();
    let writes = 0;
    function arrive(hash, obj, remotePersonId = 'authority') {
        objects.set(hash, obj);
        if (obj?.$type$ === 'PresenceShareManifest') {
            for (const fn of exactRootListeners) {
                fn({remotePersonId, root: {type: 'unversioned', oneType: 'PresenceShareManifest', hash}});
            }
        }
        for (const fn of objectListeners) {
            fn({remotePersonId, imported: {kind: 'object', type: obj?.$type$, hash}});
        }
    }
    const io = {
        listenObject(fn) {
            objectListeners.add(fn);
            return () => { objectListeners.delete(fn); };
        },
        listenExactRoot(fn) {
            exactRootListeners.add(fn);
            return () => { exactRootListeners.delete(fn); };
        },
        async get(hash) {
            if (objects.has(hash)) return objects.get(hash);
            throw Object.assign(new Error('Missing object'), {name: 'FileNotFoundError'});
        },
        async getId(idHash) {
            if (idObjects.has(idHash)) return idObjects.get(idHash);
            throw Object.assign(new Error('Missing id object'), {name: 'FileNotFoundError'});
        },
        async store(obj) {
            const hash = 'own-' + ++writes;
            objects.set(hash, obj);
            return {obj, hash};
        },
        verifyGrant: extra.verifyGrant ?? (async () => {
            throw new Error('Grant not verified in default fixture');
        }),
        verifyDelegation: extra.verifyDelegation ?? (async ({delegation}) => delegation)
    };
    globalThis.filerPresenceTestIO = io;
    const {GluePresenceClient, createGlueIdentityEvidenceController} = await importBundled(
        '../../src/runtime/glue-presence-client.ts',
        {
            '@glueone/glue.core': 'export function initGlueCore() {}',
            '@glueone/glue.core/registration': `
                export const GLUE_AUTHORITY_INSTANCE_DELEGATION_TYPE = 'GlueAuthorityInstanceDelegation';
                export async function fetchVerifiedGlueAuthority() {
                    return {
                        ownerId: 'authority',
                        publicKey: '${'aa'.repeat(32)}',
                        certificate: {validUntil: Date.now() + 3600_000}
                    };
                }
                export function assertGlueInstanceAuthorization() {}
                export function buildHeadlessAuthToken() {}
                export function getGlueInstanceAuthorizationId() {}
                export function verifyGlueAuthorityCertificate() {}
                export async function verifyGlueInstanceAuthorization(input) {
                    return globalThis.filerPresenceTestIO.verifyGrant(input);
                }
                export async function verifyGlueAuthorityInstanceDelegation(input) {
                    return globalThis.filerPresenceTestIO.verifyDelegation(input);
                }
            `,
            '@refinio/one.core/lib/chum-sync.js': `
                export const onChumObjectImported = {addListener: fn => globalThis.filerPresenceTestIO.listenObject(fn)};
                export const onChumExactRootImported = {addListener: fn => globalThis.filerPresenceTestIO.listenExactRoot(fn)};
            `,
            '@refinio/one.core/lib/storage-unversioned-objects.js': `
                export const getObject = hash => globalThis.filerPresenceTestIO.get(hash);
                export const storeUnversionedObject = obj => globalThis.filerPresenceTestIO.store(obj);
            `,
            '@refinio/one.core/lib/storage-versioned-objects.js': `
                export const getIdObject = id => globalThis.filerPresenceTestIO.getId(id);
                export const getObjectByIdHash = async () => { throw new Error('Not stored'); };
            `,
            '@refinio/one.core/lib/util/object.js': `
                export async function calculateHashOfObj(obj) { return 'hash:' + JSON.stringify(obj); }
                export async function calculateIdHashOfObj(obj) { return 'id:' + JSON.stringify(obj); }
            `,
            '@refinio/one.core/lib/keychain/keychain.js': 'export const getDefaultKeys = async id => id;',
            '@refinio/one.core/lib/access.js': 'export async function createAccess() {}',
        }
    );
    const discovery = new UnifiedPeerDiscovery();
    const client = new GluePresenceClient({
        apiBase: 'https://glue.invalid', ownerId: owner, instanceId: iphone,
        displayName: () => 'gecko', trustedAuthorityRootPublicKeys: [], unifiedDiscovery: discovery,
        connections: {connectionsInfo: () => [{isConnected: true, remotePersonId: 'authority'}]}
    });
    t.after(async () => { await client.stop(); delete globalThis.filerPresenceTestIO; });
    await client.start();
    assert.equal(client.getStatus().status, 'connected');
    return {client, discovery, arrive, objects, idObjects, createGlueIdentityEvidenceController,
        deviceIds: () => discovery.getCandidates().flatMap(c => c.devices.map(d => d.deviceId)).sort()};
}

function device(instanceId, publicEncryptionKey, expiresAt) {
    return {instanceId, publicEncryptionKey, ...(expiresAt === undefined ? {} : {
        routes: [{transport: 'commserver-relay', leaseExpiresAt: expiresAt}]
    })};
}

function directory(devices, now) {
    return {$type$: 'PresencePeerList', publishedAt: now, peers: new Map([[owner, {
        displayName: 'gecko', timestamp: now, expiresAt: now + 60_000, instanceEncryptionKey: iphoneKey,
        transportCapabilities: ['commserver-relay', 'quicvc', 'webrtc'], devices
    }]])};
}

function manifest(publishedAt, currentList) {
    return {$type$: 'PresenceShareManifest', publishedAt, ...(currentList ? {currentList} : {})};
}

test('restarting with one iPhone and fourteen retained device keys never offers them to Connect', async t => {
    const {client, discovery, deviceIds, arrive} = await startClient(t);
    const now = Date.now();
    const retained = Array.from({length: 14}, (_, i) =>
        device('old-' + i, 'key-' + i, i % 2 ? undefined : now - 1));
    const local = device(iphone, iphoneKey, now + 40_000);
    const keyOnlySelf = device(undefined, iphoneKey.toUpperCase(), now + 40_000);
    const snapshot = directory([...retained, local, keyOnlySelf], now);
    for (let launch = 0; launch < 2; launch++) {
        arrive('list', snapshot);
        arrive('directory', manifest(now, 'list'));
        await drainEvents();
        assert.deepEqual(deviceIds(), []);
        if (launch === 0) { await client.stop(); await client.start(); }
    }
    const mac = device('mac', 'mac-key', now + 15_000);
    const ipad = device('ipad', 'ipad-key', now + 30_000);
    arrive('with-mac', directory([...retained, local, mac, ipad], now + 1));
    arrive('next', manifest(now + 1, 'with-mac'));
    await drainEvents();
    assert.deepEqual(deviceIds(), ['ipad', 'mac']);
    discovery.withdrawExpiredLeases(now + 15_001);
    assert.deepEqual(deviceIds(), ['ipad']);
    discovery.withdrawExpiredLeases(now + 30_001);
    assert.deepEqual(deviceIds(), []);
});

test('only the selected directory changes devices, in either import order and across own heartbeats', async t => {
    const {client, arrive, objects, deviceIds} = await startClient(t);
    const now = Date.now();
    const peerList = directory([device('mac', 'mac-key', now + 60_000)], now);
    arrive('orphan', peerList);
    assert.deepEqual(deviceIds(), []);
    arrive('first', manifest(now, 'orphan'));
    await drainEvents();
    assert.deepEqual(deviceIds(), ['mac']);
    await client.refresh();
    assert.deepEqual(deviceIds(), ['mac']);
    arrive('waiting', manifest(now + 1, 'not-here'));
    await drainEvents();
    const freshList = directory([device('ipad', 'ipad-key', now + 60_000)], now + 1);
    arrive('not-here', freshList);
    await drainEvents();
    assert.deepEqual(deviceIds(), ['ipad']);
    const delayed = Promise.withResolvers();
    objects.set('slow', delayed.promise);
    arrive('older', manifest(now + 2, 'slow'));
    arrive('empty', manifest(now + 3));
    delayed.resolve(peerList);
    await drainEvents();
    assert.deepEqual(deviceIds(), []);
    arrive('replay', manifest(now, 'orphan'));
    arrive('orphan', peerList);
    await drainEvents();
    assert.deepEqual(deviceIds(), []);
});

test('ignores PresenceShareManifest imported from non-authority peers and requires cryptographic grant verification', async t => {
    const validMacGrant = 'grant-mac-valid';
    const {arrive, discovery, objects, idObjects, deviceIds} = await startClient(t, {
        verifyGrant: async ({authorization}) => {
            if (authorization.id !== validMacGrant) throw new Error('Invalid grant');
        }
    });
    const now = Date.now();
    // Spoofed manifest from a non-authority peer with huge publishedAt must be ignored
    // and must not poison lastImportedManifestPublishedAt.
    const spoofList = directory([device('evil-box', 'evil-key', now + 60_000)], now + 999_999);
    arrive('spoof-list', spoofList, 'malicious-peer');
    arrive('spoof-manifest', manifest(now + 999_999, 'spoof-list'), 'malicious-peer');
    await drainEvents();
    assert.deepEqual(deviceIds(), []);

    // Unverified credential/certificate strings or unverifiable instanceAuthorization stay claimed-only.
    const unverifiedList = {
        $type$: 'PresencePeerList',
        publishedAt: now,
        peers: new Map([[owner, {
            displayName: 'gecko',
            timestamp: now,
            expiresAt: now + 60_000,
            identityCredential: 'fake-cred-hash',
            subscriptionCertificate: 'fake-cert-hash',
            transportCapabilities: ['commserver-relay'],
            devices: [
                {...device('unverified-mac', 'unverified-key', now + 60_000), instanceAuthorization: 'missing-grant'},
                {...device('verified-mac', 'verified-key', now + 60_000), instanceAuthorization: validMacGrant}
            ]
        }]])
    };
    objects.set(validMacGrant, {
        $type$: 'GlueInstanceAuthorization',
        id: validMacGrant,
        person: owner,
        instance: 'verified-mac',
        status: 'active',
        accountCertificate: 'acct-cert',
        personKeys: 'p-keys',
        instanceKeys: 'i-keys'
    });
    objects.set('acct-cert', {$type$: 'SubscriptionCertificate', validUntil: now + 60_000});
    objects.set('p-keys', {$type$: 'Keys', owner, publicKey: 'pk', publicSignKey: 'psk'});
    objects.set('i-keys', {$type$: 'Keys', owner: 'verified-mac', publicKey: 'verified-key', publicSignKey: 'isk'});
    idObjects.set('verified-mac', {$type$: 'Instance', owner, name: 'mac'});

    arrive('auth-list', unverifiedList, 'authority');
    arrive('auth-manifest', manifest(now, 'auth-list'), 'authority');
    await drainEvents();
    assert.deepEqual(deviceIds(), ['unverified-mac', 'verified-mac']);
    const candidates = discovery.getCandidates();
    const verifiedCandidate = candidates.find(c => c.devices.some(d => d.deviceId === 'verified-mac'));
    const unverifiedCandidate = candidates.find(c => c.devices.some(d => d.deviceId === 'unverified-mac'));
    assert.equal(verifiedCandidate?.binding, 'verified');
    assert.notEqual(unverifiedCandidate?.binding, 'verified');
});

test('authorizeKnownPersonKeys rejects forged authority keys, accepts delegated authority keys, and enforces expiry', async t => {
    const authorityKey = 'aa'.repeat(32);
    const {createGlueIdentityEvidenceController} = await startClient(t, {
        verifyDelegation: async ({delegation}) => {
            if (delegation.signature !== 'valid-delegation-sig') throw new Error('Bad delegation');
            return delegation;
        },
        verifyGrant: async ({authorization}) => {
            if (authorization.signature !== 'valid-grant-sig') throw new Error('Bad grant');
        }
    });
    const controller = createGlueIdentityEvidenceController({
        ownerId: owner,
        instanceId: iphone,
        trustedAuthorityRootPublicKeys: []
    });
    const now = Date.now();
    controller.setVerifiedAuthority({
        ownerId: 'authority',
        publicKey: authorityKey,
        certificate: {validUntil: now + 60_000}
    });

    // Forged key claiming authority.ownerId MUST be rejected.
    const forgedKeys = {$type$: 'Keys', owner: 'authority', publicKey: 'cc'.repeat(32), publicSignKey: 'dd'.repeat(32)};
    assert.equal(
        await controller.authorizeKnownPersonKeys({personId: 'authority', keysHash: 'ignored', keys: forgedKeys}),
        false
    );

    // Direct authority signing key match is accepted.
    const directAuthorityKeys = {$type$: 'Keys', owner: 'authority', publicKey: 'ee'.repeat(32), publicSignKey: authorityKey};
    assert.equal(
        await controller.authorizeKnownPersonKeys({personId: 'authority', keysHash: 'ignored', keys: directAuthorityKeys}),
        true
    );

    // Delegated authority key is accepted only after valid GlueAuthorityInstanceDelegation evidence.
    const delegatedPersonKeys = {$type$: 'Keys', owner: 'authority', publicKey: '12'.repeat(32), publicSignKey: '34'.repeat(32)};
    const delegatedInstanceKeys = {$type$: 'Keys', owner: 'id:{"$type$":"Instance","owner":"authority","name":"relay"}', publicKey: '56'.repeat(32), publicSignKey: '78'.repeat(32)};
    const relayInstance = {$type$: 'Instance', owner: 'authority', name: 'relay'};
    const pKeyHash = 'hash:' + JSON.stringify(delegatedPersonKeys);
    const iKeyHash = 'hash:' + JSON.stringify(delegatedInstanceKeys);
    const instId = 'id:' + JSON.stringify(relayInstance);
    await controller.identityEvidenceExchange.accept({
        personId: 'authority',
        keysHash: pKeyHash,
        keys: delegatedPersonKeys,
        evidence: [
            {
                $type$: 'GlueAuthorityInstanceDelegation',
                person: 'authority',
                instance: instId,
                personKeys: pKeyHash,
                instanceKeys: iKeyHash,
                validUntil: now + 30_000,
                signature: 'valid-delegation-sig'
            },
            delegatedPersonKeys,
            delegatedInstanceKeys,
            relayInstance
        ]
    });
    assert.equal(
        await controller.authorizeKnownPersonKeys({personId: 'authority', keysHash: pKeyHash, keys: delegatedPersonKeys}),
        true
    );

    // Expired peer authorization must not be admitted.
    const expiredPeerKeys = {$type$: 'Keys', owner, publicKey: '90'.repeat(32), publicSignKey: '91'.repeat(32)};
    const peerInst = {$type$: 'Instance', owner, name: 'old-peer'};
    const peerInstKeys = {$type$: 'Keys', owner: 'id:' + JSON.stringify(peerInst), publicKey: '92'.repeat(32), publicSignKey: '93'.repeat(32)};
    const expiredCert = {$type$: 'SubscriptionCertificate', validUntil: now - 1};
    await controller.identityEvidenceExchange.accept({
        personId: owner,
        keysHash: 'hash:' + JSON.stringify(expiredPeerKeys),
        keys: expiredPeerKeys,
        evidence: [
            {
                $type$: 'GlueInstanceAuthorization',
                person: owner,
                instance: 'id:' + JSON.stringify(peerInst),
                personKeys: 'hash:' + JSON.stringify(expiredPeerKeys),
                instanceKeys: 'hash:' + JSON.stringify(peerInstKeys),
                accountCertificate: 'hash:' + JSON.stringify(expiredCert),
                validUntil: now - 1,
                status: 'active',
                signature: 'valid-grant-sig'
            },
            expiredCert,
            expiredPeerKeys,
            peerInstKeys,
            peerInst
        ]
    });
    assert.equal(
        await controller.authorizeKnownPersonKeys({personId: owner, keysHash: 'hash:' + JSON.stringify(expiredPeerKeys), keys: expiredPeerKeys}),
        false
    );
});
