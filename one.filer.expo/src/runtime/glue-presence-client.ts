/**
 * Lightweight glue.one presence discovery & identity evidence client for ONE Filer Expo.
 *
 * Uses only canonical `@glueone/glue.core`, `@refinio/connection.core`,
 * `@refinio/one.core`, and `@refinio/one.models` primitives:
 *  - Provides signed `GlueInstanceAuthorization` + `SubscriptionCertificate`
 *    evidence during `ExchangePersonIds` so `api.glue.one` and sibling enrolled
 *    devices authenticate this device's keys without key-mismatch rejection
 *  - Verifies the pinned glue.one authority certificate
 *  - Opens a primed CHUM lane to the authority over `/api/invite`
 *  - Publishes this device's private `PresencePeerList` to the authority
 *  - Consumes incoming `PresenceShareManifest` / `PresencePeerList` objects
 *    and feeds live remote devices into `UnifiedPeerDiscovery`
 */

import {initGlueCore} from '@glueone/glue.core';
import {
    GLUE_AUTHORITY_INSTANCE_DELEGATION_TYPE,
    assertGlueInstanceAuthorization,
    buildHeadlessAuthToken,
    fetchVerifiedGlueAuthority,
    getGlueInstanceAuthorizationId,
    verifyGlueAuthorityCertificate,
    verifyGlueAuthorityInstanceDelegation,
    verifyGlueInstanceAuthorization,
    type GlueAuthorityInstanceDelegation,
    type VerifiedGlueAuthority
} from '@glueone/glue.core/registration';
import {PresenceManifest} from '@glueone/glue.core/presence/PresenceManifest.js';
import type {GlueAuthorityCertificate} from '@glueone/glue.core/recipes/GlueAuthorityRecipes.js';
import type {GlueInstanceAuthorization} from '@glueone/glue.core/recipes/GlueInstanceAuthorization.js';
import type {
    PresenceDeviceEntry,
    PresencePeerEntry,
    PresencePeerList,
    PresenceShareManifest
} from '@glueone/glue.core/recipes/PresenceRecipes.js';
import {
    presencePeerToObservations
} from '@refinio/connection.core/discovery/PeerObservationAdapters.js';
import type {UnifiedPeerDiscovery} from '@refinio/connection.core/discovery/UnifiedPeerDiscovery.js';
import {createAccess} from '@refinio/one.core/lib/access.js';
import {
    onChumExactRootImported,
    onChumObjectImported
} from '@refinio/one.core/lib/chum-sync.js';
import {getDefaultKeys} from '@refinio/one.core/lib/keychain/keychain.js';
import type {Instance, Keys, Person} from '@refinio/one.core/lib/recipes.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {
    getObject,
    storeUnversionedObject
} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {
    getIdObject,
    getObjectByIdHash
} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {
    calculateHashOfObj,
    calculateIdHashOfObj
} from '@refinio/one.core/lib/util/object.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type {
    KnownPersonKeysAuthority,
    PeerIdentityEvidenceExchange,
    PublicIdentityEvidence
} from '@refinio/one.models/lib/misc/ConnectionEstablishment/protocols/ExchangePersonIds.js';
import {isInvitation} from '@refinio/one.models/lib/misc/ConnectionEstablishment/PairingManager.js';
import type ConnectionsModel from '@refinio/one.models/lib/models/ConnectionsModel.js';
import type {SubscriptionCertificate} from '@refinio/trust.core/recipes/SubscriptionCertificate.js';

export type GluePresenceStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface GlueIdentityEvidenceController {
    identityEvidenceExchange: PeerIdentityEvidenceExchange;
    authorizeKnownPersonKeys: KnownPersonKeysAuthority;
    setVerifiedAuthority(authority: VerifiedGlueAuthority): void;
    getAuthorityPersonId(): string | null;
}

export interface GlueIdentityEvidenceOptions {
    ownerId: SHA256IdHash<Person>;
    instanceId: SHA256IdHash<Instance>;
    trustedAuthorityRootPublicKeys: readonly string[];
}

/**
 * Provides our enrolled `GlueInstanceAuthorization` + `SubscriptionCertificate`
 * proof during `ExchangePersonIds` and verifies incoming Glue evidence from
 * `api.glue.one` and sibling enrolled devices.
 */
export function createGlueIdentityEvidenceController(
    options: GlueIdentityEvidenceOptions
): GlueIdentityEvidenceController {
    let verifiedAuthority: VerifiedGlueAuthority | null = null;
    const authorizedPeerKeys = new Map<string, number>();

    function recordAuthorizedPeerKey(key: string, validUntil: number): void {
        if (!Number.isFinite(validUntil) || validUntil <= Date.now()) return;
        const previous = authorizedPeerKeys.get(key) ?? 0;
        if (validUntil > previous) {
            authorizedPeerKeys.set(key, validUntil);
        }
    }

    async function loadAuthority(): Promise<VerifiedGlueAuthority | null> {
        if (verifiedAuthority) return verifiedAuthority;
        try {
            const certId = await calculateIdHashOfObj<
                Pick<GlueAuthorityCertificate, '$type$' | 'id'>
            >({
                $type$: 'GlueAuthorityCertificate',
                id: 'glue-authority-certificate'
            });
            const stored = await getObjectByIdHash<GlueAuthorityCertificate>(certId);
            const verified = verifyGlueAuthorityCertificate(stored.obj, {
                trustedRootPublicKeys: [...options.trustedAuthorityRootPublicKeys]
            });
            if (!verified.authorityOwnerId) return null;
            verifiedAuthority = {
                ownerId: verified.authorityOwnerId,
                publicKey: verified.authorityPublicKey,
                certificate: verified
            };
            return verifiedAuthority;
        } catch {
            return null;
        }
    }

    const identityEvidenceExchange: PeerIdentityEvidenceExchange = {
        async provide(personId: SHA256IdHash<Person>): Promise<PublicIdentityEvidence[]> {
            if (String(personId) !== String(options.ownerId)) return [];
            try {
                const personKeysHash = await getDefaultKeys(options.ownerId);
                const personKeys = (await getObject(personKeysHash)) as Keys;
                if (!personKeys.publicSignKey) return [];

                const grantId = await calculateIdHashOfObj<
                    Pick<GlueInstanceAuthorization, '$type$' | 'id'>
                >({
                    $type$: 'GlueInstanceAuthorization',
                    id: getGlueInstanceAuthorizationId(personKeys.publicSignKey)
                });
                const storedGrant = await getObjectByIdHash<GlueInstanceAuthorization>(grantId);
                const grant = storedGrant.obj;
                assertGlueInstanceAuthorization(grant);
                if (
                    grant.person !== String(personId)
                    || grant.instance !== String(options.instanceId)
                    || grant.status !== 'active'
                ) {
                    return [];
                }

                const objects = await Promise.all([
                    getObject(grant.accountCertificate),
                    getIdObject(grant.person as SHA256IdHash<Person>),
                    getIdObject(grant.instance as SHA256IdHash<Instance>),
                    getObject(grant.personKeys as SHA256Hash<Keys>),
                    getObject(grant.instanceKeys as SHA256Hash<Keys>)
                ]);

                const evidence = new Map<string, PublicIdentityEvidence>();
                for (const obj of [grant, ...objects]) {
                    const typed = obj as {$type$?: string};
                    const identity =
                        typed.$type$ === 'Person' || typed.$type$ === 'Instance'
                            ? `id:${await calculateIdHashOfObj(obj as never)}`
                            : `hash:${await calculateHashOfObj(obj as never)}`;
                    evidence.set(identity, obj as unknown as PublicIdentityEvidence);
                }
                return [...evidence.values()];
            } catch (error) {
                console.warn('[FilerGlueEvidence] Local Glue identity evidence unavailable:', error);
                return [];
            }
        },

        async accept(input): Promise<void> {
            const authority = await loadAuthority();
            if (!authority || !Array.isArray(input.evidence) || input.evidence.length === 0) return;

            const objectsByHash = new Map<string, unknown>();
            const objectsByIdHash = new Map<string, unknown>();
            const grants: GlueInstanceAuthorization[] = [];
            const delegations: GlueAuthorityInstanceDelegation[] = [];

            for (const item of input.evidence) {
                if (!item || typeof item !== 'object') continue;
                const typed = item as {$type$?: string};
                try {
                    if (typed.$type$ === 'GlueInstanceAuthorization') {
                        grants.push(item as unknown as GlueInstanceAuthorization);
                    } else if (typed.$type$ === GLUE_AUTHORITY_INSTANCE_DELEGATION_TYPE) {
                        delegations.push(item as unknown as GlueAuthorityInstanceDelegation);
                    }
                    if (typed.$type$ === 'Person' || typed.$type$ === 'Instance') {
                        objectsByIdHash.set(String(await calculateIdHashOfObj(item as never)), item);
                    } else {
                        objectsByHash.set(String(await calculateHashOfObj(item as never)), item);
                    }
                } catch {
                    // Ignore malformed evidence items; verification below enforces full proof.
                }
            }

            if (String(input.personId) === authority.ownerId) {
                for (const delegation of delegations) {
                    try {
                        if (
                            delegation.person !== authority.ownerId
                            || delegation.personKeys !== String(input.keysHash)
                        ) {
                            continue;
                        }
                        const personKeys = objectsByHash.get(String(delegation.personKeys)) as Keys | undefined;
                        const instanceKeys = objectsByHash.get(String(delegation.instanceKeys)) as Keys | undefined;
                        const instance = objectsByIdHash.get(String(delegation.instance)) as
                            | Pick<Instance, '$type$' | 'owner' | 'name'>
                            | undefined;
                        if (!personKeys || !instanceKeys || !instance) continue;

                        const verified = await verifyGlueAuthorityInstanceDelegation({
                            delegation,
                            personKeys,
                            instanceKeys,
                            instance,
                            authority: {
                                ownerId: authority.ownerId,
                                publicKey: authority.publicKey,
                                validUntil: authority.certificate.validUntil
                            }
                        });
                        const validUntil = Math.min(
                            verified.validUntil,
                            authority.certificate.validUntil ?? Number.POSITIVE_INFINITY
                        );
                        recordAuthorizedPeerKey(`${input.personId}:${input.keysHash}`, validUntil);
                        return;
                    } catch (error) {
                        console.warn('[FilerGlueEvidence] Rejected Glue authority delegation:', error);
                    }
                }
            }

            for (const grant of grants) {
                try {
                    if (grant.person !== String(input.personId) || grant.personKeys !== String(input.keysHash)) {
                        continue;
                    }
                    const accountCertificate = objectsByHash.get(String(grant.accountCertificate)) as
                        | SubscriptionCertificate
                        | undefined;
                    const personKeys = objectsByHash.get(String(grant.personKeys)) as Keys | undefined;
                    const instanceKeys = objectsByHash.get(String(grant.instanceKeys)) as Keys | undefined;
                    const instance = objectsByIdHash.get(String(grant.instance)) as
                        | Pick<Instance, '$type$' | 'owner' | 'name'>
                        | undefined;
                    if (!accountCertificate || !personKeys || !instanceKeys || !instance) continue;

                    await verifyGlueInstanceAuthorization({
                        authorization: grant,
                        accountCertificate,
                        personKeys,
                        instanceKeys,
                        instance,
                        authority: {
                            ownerId: authority.ownerId,
                            publicKey: authority.publicKey,
                            validUntil: authority.certificate.validUntil
                        }
                    });
                    const validUntil = Math.min(
                        grant.validUntil,
                        accountCertificate.validUntil,
                        authority.certificate.validUntil ?? Number.POSITIVE_INFINITY
                    );
                    recordAuthorizedPeerKey(`${input.personId}:${input.keysHash}`, validUntil);
                    return;
                } catch (error) {
                    console.warn('[FilerGlueEvidence] Rejected peer Glue authorization:', error);
                }
            }
        }
    };

    const authorizeKnownPersonKeys: KnownPersonKeysAuthority = async ({personId, keys}) => {
        if (!keys || String(keys.owner) !== String(personId)) {
            return false;
        }
        const now = Date.now();
        const authority = await loadAuthority();
        if (
            authority
            && (!authority.certificate.validUntil || authority.certificate.validUntil > now)
            && String(personId) === authority.ownerId
            && typeof keys.publicSignKey === 'string'
            && keys.publicSignKey.toLowerCase() === authority.publicKey.toLowerCase()
        ) {
            return true;
        }
        try {
            const keysHash = String(await calculateHashOfObj(keys));
            const cacheKey = `${personId}:${keysHash}`;
            const validUntil = authorizedPeerKeys.get(cacheKey);
            if (validUntil === undefined) return false;
            if (validUntil <= now) {
                authorizedPeerKeys.delete(cacheKey);
                return false;
            }
            return true;
        } catch {
            return false;
        }
    };

    return {
        identityEvidenceExchange,
        authorizeKnownPersonKeys,
        setVerifiedAuthority(authority: VerifiedGlueAuthority) {
            verifiedAuthority = authority;
        },
        getAuthorityPersonId() {
            return verifiedAuthority?.ownerId ?? null;
        }
    };
}

export interface GluePresenceClientOptions {
    apiBase: string;
    trustedAuthorityRootPublicKeys: readonly string[];
    ownerId: SHA256IdHash<Person>;
    instanceId: SHA256IdHash<Instance>;
    displayName: () => string | undefined;
    connections: ConnectionsModel;
    unifiedDiscovery: UnifiedPeerDiscovery;
    evidenceController?: GlueIdentityEvidenceController;
    heartbeatIntervalMs?: number;
    leaseDurationMs?: number;
    fetchImpl?: typeof fetch;
    onStatusChange?: (status: GluePresenceStatus, error: string | null) => void;
}

const DEFAULT_HEARTBEAT_MS = 25_000;
const DEFAULT_LEASE_MS = 60_000;
const LEASE_SWEEP_MS = 10_000;

function getEntryLeaseExpiry(entry: PresencePeerEntry): number {
    return entry.transportLeaseExpiresAt ?? entry.expiresAt;
}

export class GluePresenceClient {
    private readonly options: GluePresenceClientOptions;
    private readonly manifest: PresenceManifest;
    private status: GluePresenceStatus = 'idle';
    private error: string | null = null;
    private authority: VerifiedGlueAuthority | null = null;
    private localEncryptionKey: string | null = null;
    private localSignKey: string | null = null;
    private localInstanceAuthHash: SHA256Hash<GlueInstanceAuthorization> | null = null;
    private lastImportedManifestPublishedAt = 0;
    private lastHandledManifestHash: string | undefined;
    private pendingDirectoryList: SHA256Hash<PresencePeerList> | undefined;
    private fedDeviceIds = new Set<string>();
    private stopObjectListener: (() => void) | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private leaseSweepTimer: ReturnType<typeof setInterval> | null = null;
    private generation = 0;
    private running = false;

    constructor(options: GluePresenceClientOptions) {
        this.options = options;
        this.manifest = new PresenceManifest({
            storeUnversionedObject: async obj => {
                const stored = await storeUnversionedObject(obj);
                return {hash: String(stored.hash)};
            },
            getObject: async hash => getObject(hash as SHA256Hash)
        });
    }

    getStatus(): {status: GluePresenceStatus; error: string | null} {
        return {status: this.status, error: this.error};
    }

    getAuthorityPersonId(): string | null {
        return this.authority?.ownerId ?? null;
    }

    async start(): Promise<void> {
        if (this.running) return;
        this.running = true;
        const gen = ++this.generation;
        const normalizedBase = this.options.apiBase.replace(/\/+$/, '');
        initGlueCore({
            apiBase: normalizedBase,
            trustedAuthorityRootPublicKeys: [...this.options.trustedAuthorityRootPublicKeys]
        });

        const keysHash = await getDefaultKeys(this.options.instanceId);
        const keys = (await getObject(keysHash)) as Keys;
        if (gen !== this.generation) return;
        this.localEncryptionKey = keys.publicKey;
        this.localSignKey = keys.publicSignKey ?? null;

        // Resolve stored GlueInstanceAuthorization hash so self-presence advertises our grant.
        try {
            const personKeys = (await getObject(await getDefaultKeys(this.options.ownerId))) as Keys;
            if (personKeys.publicSignKey) {
                const grantId = await calculateIdHashOfObj<
                    Pick<GlueInstanceAuthorization, '$type$' | 'id'>
                >({
                    $type$: 'GlueInstanceAuthorization',
                    id: getGlueInstanceAuthorizationId(personKeys.publicSignKey)
                });
                const stored = await getObjectByIdHash<GlueInstanceAuthorization>(grantId);
                if (
                    stored.obj.person === String(this.options.ownerId)
                    && stored.obj.instance === String(this.options.instanceId)
                    && stored.obj.status === 'active'
                ) {
                    this.localInstanceAuthHash = stored.hash as SHA256Hash<GlueInstanceAuthorization>;
                }
            }
        } catch {
            this.localInstanceAuthHash = null;
        }
        if (gen !== this.generation) return;

        this.attachIncomingPresenceListener(gen);
        this.leaseSweepTimer = setInterval(() => {
            if (gen === this.generation) {
                this.options.unifiedDiscovery.withdrawExpiredLeases(Date.now());
            }
        }, LEASE_SWEEP_MS);

        await this.connectAndPublish(gen);
    }

    /** Retry authority connection (if needed) and immediately republish self-presence. */
    async refresh(): Promise<void> {
        if (!this.running) return;
        const gen = this.generation;
        if (this.status !== 'connected' || !this.authority) {
            await this.connectAndPublish(gen);
            return;
        }
        await this.publishSelfPresence(gen);
    }

    async stop(): Promise<void> {
        this.running = false;
        this.generation++;

        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
        if (this.leaseSweepTimer) {
            clearInterval(this.leaseSweepTimer);
            this.leaseSweepTimer = null;
        }
        this.stopObjectListener?.();
        this.stopObjectListener = null;

        this.withdrawMissingDevices(new Set());
        this.authority = null;
        this.localInstanceAuthHash = null;
        this.pendingDirectoryList = undefined;
        this.lastHandledManifestHash = undefined;
        this.lastImportedManifestPublishedAt = 0;
        this.setStatus('idle', null);
    }

    /** Public helper for unit tests and direct peer-list hydration. */
    ingestPeerList(peerList: PresencePeerList, now = Date.now()): void {
        const nextDeviceIds = new Set<string>();

        for (const [rawPersonId, entry] of peerList.peers ?? []) {
            const personId = String(rawPersonId);
            if (!personId) continue;
            if (!(getEntryLeaseExpiry(entry) > now)) continue;

            // The directory retains instance keys after disconnect. Only a live
            // route advertised for this particular device makes it discoverable.
            const remoteDevices = (entry.devices ?? []).filter(device => {
                if (device.instanceId && device.instanceId === String(this.options.instanceId)) {
                    return false;
                }
                if (
                    this.localEncryptionKey
                    && device.publicEncryptionKey
                    && device.publicEncryptionKey.toLowerCase() === this.localEncryptionKey.toLowerCase()
                ) {
                    return false;
                }
                return Boolean(device.routes?.some(route => route.leaseExpiresAt > now));
            });
            if (remoteDevices.length === 0) continue;

            const observations = presencePeerToObservations({
                personId,
                timestamp: entry.timestamp,
                transportLeaseExpiresAt: entry.transportLeaseExpiresAt,
                expiresAt: entry.expiresAt,
                displayName: entry.displayName,
                identityCredential: entry.identityCredential
                    ? String(entry.identityCredential)
                    : undefined,
                subscriptionCertificate: entry.subscriptionCertificate
                    ? String(entry.subscriptionCertificate)
                    : undefined,
                transportCapabilities: entry.transportCapabilities,
                devices: remoteDevices
            }, now);

            const gen = this.generation;
            for (const observation of observations) {
                nextDeviceIds.add(observation.deviceId);
                this.options.unifiedDiscovery.observe(observation);
                // Presence entries remain unverified until cryptographic verification succeeds.
                this.options.unifiedDiscovery.markObservationVerified('glue', observation.deviceId, false);
                const matchingDevice = remoteDevices.find(
                    device =>
                        (device.instanceId === observation.deviceId
                            || device.publicEncryptionKey === observation.devicePublicKey)
                        && Boolean(device.instanceAuthorization)
                );
                if (matchingDevice?.instanceAuthorization && this.authority) {
                    void this.verifyObservedDeviceAuthorization(
                        gen,
                        personId,
                        observation.deviceId,
                        observation.devicePublicKey,
                        matchingDevice.instanceAuthorization
                    );
                }
            }
        }

        this.withdrawMissingDevices(nextDeviceIds);
    }

    private async verifyObservedDeviceAuthorization(
        gen: number,
        personId: string,
        deviceId: string,
        devicePublicKey: string | undefined,
        grantHash: SHA256Hash<GlueInstanceAuthorization>
    ): Promise<void> {
        const authority = this.authority;
        if (!authority || gen !== this.generation || !this.running) return;
        try {
            const grant = (await getObject(grantHash)) as GlueInstanceAuthorization;
            assertGlueInstanceAuthorization(grant);
            if (
                grant.person !== personId
                || grant.status !== 'active'
                || grant.instance !== deviceId
            ) {
                return;
            }
            const [accountCertificate, personKeys, instanceKeys, instance] = await Promise.all([
                getObject(grant.accountCertificate) as Promise<SubscriptionCertificate>,
                getObject(grant.personKeys as SHA256Hash<Keys>) as Promise<Keys>,
                getObject(grant.instanceKeys as SHA256Hash<Keys>) as Promise<Keys>,
                getIdObject(grant.instance as SHA256IdHash<Instance>)
            ]);
            if (
                devicePublicKey
                && instanceKeys.publicKey.toLowerCase() !== devicePublicKey.toLowerCase()
            ) {
                return;
            }
            await verifyGlueInstanceAuthorization({
                authorization: grant,
                accountCertificate,
                personKeys,
                instanceKeys,
                instance,
                authority: {
                    ownerId: authority.ownerId,
                    publicKey: authority.publicKey,
                    validUntil: authority.certificate.validUntil
                }
            });
            if (gen !== this.generation || !this.running || !this.fedDeviceIds.has(deviceId)) return;
            this.options.unifiedDiscovery.markObservationVerified('glue', deviceId, true);
        } catch {
            // Unverified or missing cryptographic proof keeps the observation claimed-only.
        }
    }

    private withdrawMissingDevices(nextDeviceIds: Set<string>): void {
        for (const previous of this.fedDeviceIds) {
            if (!nextDeviceIds.has(previous)) {
                this.options.unifiedDiscovery.withdrawObservation('glue', previous);
            }
        }
        this.fedDeviceIds = nextDeviceIds;
    }

    private setStatus(status: GluePresenceStatus, error: string | null): void {
        if (this.status === status && this.error === error) return;
        this.status = status;
        this.error = error;
        this.options.onStatusChange?.(status, error);
    }

    private attachIncomingPresenceListener(gen: number): void {
        this.stopObjectListener?.();
        const isFromVerifiedAuthority = (remotePersonId: SHA256IdHash<Person>): boolean =>
            gen === this.generation
            && this.running
            && Boolean(this.authority)
            && String(remotePersonId) === this.authority?.ownerId;

        const stopExactRoot = onChumExactRootImported.addListener(event => {
            if (!isFromVerifiedAuthority(event.remotePersonId)) return;
            if (String(event.root.oneType) === 'PresenceShareManifest') {
                void this.handleManifestHash(
                    event.root.hash as unknown as SHA256Hash<PresenceShareManifest>,
                    gen
                );
            }
        });
        const stopObject = onChumObjectImported.addListener(event => {
            if (!isFromVerifiedAuthority(event.remotePersonId)) return;
            if (event.imported.kind !== 'object') return;
            if (event.imported.type === 'PresenceShareManifest') {
                void this.handleManifestHash(event.imported.hash as SHA256Hash<PresenceShareManifest>, gen);
            } else if (
                event.imported.type === 'PresencePeerList'
                && String(event.imported.hash) === this.pendingDirectoryList
            ) {
                void this.handlePendingPeerListHash(event.imported.hash as SHA256Hash<PresencePeerList>, gen);
            }
        });
        this.stopObjectListener = () => {
            stopExactRoot();
            stopObject();
        };
    }

    private async handleManifestHash(
        manifestHash: SHA256Hash<PresenceShareManifest>,
        gen: number
    ): Promise<void> {
        const hashKey = String(manifestHash);
        if (hashKey === this.lastHandledManifestHash) return;
        try {
            const obj = await getObject(manifestHash);
            if (gen !== this.generation || !this.running) return;
            if (obj.$type$ !== 'PresenceShareManifest') return;
            await this.handleManifest(obj as PresenceShareManifest, hashKey, gen);
        } catch (error) {
            if (gen !== this.generation || !this.running) return;
            console.warn('[FilerGluePresence] Failed to load PresenceShareManifest:', error);
        }
    }

    private async handlePendingPeerListHash(
        listHash: SHA256Hash<PresencePeerList>,
        gen: number
    ): Promise<void> {
        try {
            const obj = await getObject(listHash);
            if (gen !== this.generation || !this.running || String(listHash) !== this.pendingDirectoryList) {
                return;
            }
            if (obj.$type$ !== 'PresencePeerList') throw new Error('Expected a PresencePeerList.');
            this.pendingDirectoryList = undefined;
            this.ingestPeerList(obj as PresencePeerList);
        } catch (error) {
            if (gen !== this.generation || !this.running || String(listHash) !== this.pendingDirectoryList) {
                return;
            }
            console.warn('[FilerGluePresence] Failed to load pending PresencePeerList:', error);
        }
    }

    private async handleManifest(
        manifest: PresenceShareManifest,
        manifestHash: string,
        gen: number
    ): Promise<void> {
        if (manifest.publishedAt < this.lastImportedManifestPublishedAt) return;
        this.lastImportedManifestPublishedAt = manifest.publishedAt;
        this.lastHandledManifestHash = manifestHash;
        const hash = manifest.currentList;
        this.pendingDirectoryList = hash;
        if (!hash) {
            this.withdrawMissingDevices(new Set());
            return;
        }
        try {
            const obj = await getObject(hash);
            if (gen !== this.generation || hash !== this.pendingDirectoryList) return;
            if (obj.$type$ !== 'PresencePeerList') throw new Error('Expected a PresencePeerList.');
            this.ingestPeerList(obj);
            this.pendingDirectoryList = undefined;
        } catch (error) {
            if (gen !== this.generation || hash !== this.pendingDirectoryList) return;
            // CHUM may deliver the manifest before its child. Only that exact
            // child's import event from the verified authority can complete the directory.
            if (error instanceof Error && error.name === 'FileNotFoundError') return;
            console.warn('[FilerGluePresence] Failed to load PresencePeerList from manifest:', error);
        }
    }

    private async connectAndPublish(gen: number): Promise<void> {
        this.setStatus('connecting', null);
        const fetchFn = this.options.fetchImpl ?? fetch;
        const base = this.options.apiBase.replace(/\/+$/, '');
        try {
            const authority = await fetchVerifiedGlueAuthority({
                apiBase: base,
                fetch: fetchFn,
                trustedAuthorityRootPublicKeys: this.options.trustedAuthorityRootPublicKeys
            });
            if (gen !== this.generation) return;
            this.authority = authority;
            this.options.evidenceController?.setVerifiedAuthority(authority);

            const alreadyConnected = this.options.connections
                .connectionsInfo()
                .some(
                    info =>
                        info.isConnected
                        && String(info.remotePersonId) === authority.ownerId
                );

            if (!alreadyConnected) {
                const proof = await buildHeadlessAuthToken(this.options.ownerId);
                if (gen !== this.generation) return;

                const response = await fetchFn(`${base}/api/invite`, {
                    headers: {Authorization: `GlueCert ${proof}`}
                });
                if (!response.ok) {
                    throw new Error(`Glue invite failed (${response.status} ${response.statusText})`);
                }
                const invitation = (await response.json()) as unknown;
                if (!isInvitation(invitation)) {
                    throw new Error('Glue authority returned an invalid bootstrap invitation');
                }
                if (gen !== this.generation) return;

                await this.options.connections.pairing.connectUsingInvitation(
                    invitation,
                    this.options.ownerId,
                    {
                        mode: 'primed',
                        expectedRemotePersonId: authority.ownerId as SHA256IdHash<Person>,
                        localInstanceId: this.options.instanceId
                    }
                );
            }

            if (gen !== this.generation) return;
            this.setStatus('connected', null);
            await this.publishSelfPresence(gen);

            if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
            const interval = this.options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
            this.heartbeatTimer = setInterval(() => {
                if (gen === this.generation && this.running) {
                    void this.publishSelfPresence(gen).catch(err =>
                        console.warn('[FilerGluePresence] Heartbeat publish failed:', err)
                    );
                }
            }, interval);
        } catch (err) {
            if (gen !== this.generation) return;
            const message = err instanceof Error ? err.message : String(err);
            this.setStatus('error', message);
            console.warn('[FilerGluePresence] Authority connection failed:', message);
        }
    }

    private async publishSelfPresence(gen: number): Promise<void> {
        if (gen !== this.generation || !this.authority || !this.localEncryptionKey) return;
        const now = Date.now();
        const leaseExpiresAt = now + (this.options.leaseDurationMs ?? DEFAULT_LEASE_MS);
        const deviceEntry: PresenceDeviceEntry = {
            instanceId: String(this.options.instanceId),
            publicEncryptionKey: this.localEncryptionKey,
            ...(this.localSignKey ? {publicKey: this.localSignKey} : {}),
            ...(this.localInstanceAuthHash ? {instanceAuthorization: this.localInstanceAuthHash} : {}),
            transportCapabilities: ['commserver-relay'],
            routes: [{transport: 'commserver-relay', leaseExpiresAt}]
        };
        const displayName = this.options.displayName()?.trim();
        const published = await this.manifest.publishPeerListWithManifest([
            {
                personId: this.options.ownerId,
                timestamp: now,
                transportLeaseExpiresAt: leaseExpiresAt,
                expiresAt: leaseExpiresAt,
                instanceEncryptionKey: this.localEncryptionKey,
                ...(displayName ? {displayName} : {}),
                ...(this.localInstanceAuthHash ? {instanceAuthorization: this.localInstanceAuthHash} : {}),
                transportCapabilities: ['commserver-relay'],
                devices: [deviceEntry]
            }
        ]);
        if (gen !== this.generation || !published.peerListHash) return;

        // Grant only the private PresencePeerList to the authority — never the shared manifest.
        const peerListHash = published.peerListHash as SHA256Hash<PresencePeerList>;
        await createAccess([
            {
                object: peerListHash,
                person: [this.authority.ownerId as SHA256IdHash<Person>],
                hashGroup: [],
                mode: SET_ACCESS_MODE.REPLACE
            }
        ]);
    }
}
