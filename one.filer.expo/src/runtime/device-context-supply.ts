/**
 * Demand-and-supply device context controller for ONE Filer Expo.
 *
 * Uses canonical `@refinio/matching.core` `RuntimeSupply` / `RuntimeDemand`
 * records (`domain: 'device-supply'`) over authenticated ONE storage + CHUM:
 *  - Publishes this device's OS, device model, app, name, transports, and plans
 *  - Grants ONE `IdAccess` strictly to IoM (`ownerId`) and trusted IoP peers
 *  - Reactively indexes incoming `RuntimeSupply` versions and seeds deterministic
 *    idHashes for verified instances so discovery & paired views resolve device
 *    context without bloating open LAN mDNS.
 */

import {
    DEVICE_SUPPLY_DOMAIN,
    buildDeviceContextRuntimeSupply,
    matchDeviceContextSupply,
    normalizeRuntimeSupplyRecord,
    type BuildDeviceContextRuntimeSupplyParams,
    type DeviceSupplyContext,
    type RuntimeSupplyRecord
} from '@refinio/matching.core';
import {createAccess} from '@refinio/one.core/lib/access.js';
import type {Instance, Person} from '@refinio/one.core/lib/recipes.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {
    getObjectByIdHash,
    onVersionedObj,
    storeVersionedObject
} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';

const DEFAULT_DOMAINS = [DEVICE_SUPPLY_DOMAIN, 'agent-runtime'] as const;

function isRuntimeSupplyObject(value: unknown): value is RuntimeSupplyRecord {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Record<string, unknown>;
    return (
        candidate.$type$ === 'RuntimeSupply'
        && typeof candidate.domain === 'string'
        && typeof candidate.supplierPersonId === 'string'
        && typeof candidate.runtimeInstanceId === 'string'
        && typeof candidate.status === 'string'
    );
}

function supplyFingerprint(supply: RuntimeSupplyRecord): string {
    return JSON.stringify({
        domain: supply.domain,
        supplierPersonId: supply.supplierPersonId,
        runtimeInstanceId: supply.runtimeInstanceId,
        status: supply.status,
        runtimeKind: supply.runtimeKind,
        platform: supply.platform,
        capabilityKeywords: supply.capabilityKeywords,
        supportedPlans: supply.supportedPlans ?? [],
        routeHints: supply.routeHints ?? [],
        hardware: supply.hardware ?? null,
        metadata: supply.metadata ?? null
    });
}

export class FilerDeviceContextSupply {
    private readonly ownerId: SHA256IdHash<Person>;
    private readonly instanceId: SHA256IdHash<Instance>;
    private readonly suppliesByKey = new Map<string, RuntimeSupplyRecord>();
    private readonly missingKeys = new Set<string>();
    private readonly grantedPeers = new Set<string>();
    private readonly listeners = new Set<() => void>();
    private lastLocalParams: BuildDeviceContextRuntimeSupplyParams | null = null;
    private lastLocalIdHash: SHA256IdHash<any> | null = null;
    private unsubscribeStorage: (() => void) | null = null;

    constructor(ownerId: SHA256IdHash<Person>, instanceId: SHA256IdHash<Instance>) {
        this.ownerId = ownerId;
        this.instanceId = instanceId;
        this.unsubscribeStorage = onVersionedObj.addListener(result => {
            if (isRuntimeSupplyObject(result?.obj)) {
                this.noteSupply(result.obj);
            }
        });
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emit(): void {
        for (const listener of this.listeners) {
            try {
                listener();
            } catch (error) {
                console.warn('[FilerDeviceSupply] Listener failed:', error);
            }
        }
    }

    private keyOf(domain: string, supplierPersonId: string, runtimeInstanceId: string): string {
        return `${domain}:${supplierPersonId}:${runtimeInstanceId}`;
    }

    noteSupply(storedSupply: RuntimeSupplyRecord): void {
        const supply = normalizeRuntimeSupplyRecord(storedSupply);
        const key = this.keyOf(supply.domain, supply.supplierPersonId, supply.runtimeInstanceId);
        const existing = this.suppliesByKey.get(key);
        this.missingKeys.delete(key);
        this.suppliesByKey.set(key, supply);
        if (!existing || supplyFingerprint(existing) !== supplyFingerprint(supply)) {
            this.emit();
        }
    }

    async publishLocalSupply(
        params: Omit<BuildDeviceContextRuntimeSupplyParams, 'supplierPersonId' | 'runtimeInstanceId'>,
        trustedPeerPersonIds: readonly SHA256IdHash<Person>[] = []
    ): Promise<RuntimeSupplyRecord> {
        const fullParams: BuildDeviceContextRuntimeSupplyParams = {
            ...params,
            domain: params.domain ?? DEVICE_SUPPLY_DOMAIN,
            supplierPersonId: String(this.ownerId),
            runtimeInstanceId: String(this.instanceId)
        };
        this.lastLocalParams = fullParams;

        const domain = fullParams.domain ?? DEVICE_SUPPLY_DOMAIN;
        const idHash = await calculateIdHashOfObj({
            $type$: 'RuntimeSupply',
            domain,
            supplierPersonId: fullParams.supplierPersonId,
            runtimeInstanceId: fullParams.runtimeInstanceId
        } as never);
        this.lastLocalIdHash = idHash as SHA256IdHash<any>;

        let existing = this.suppliesByKey.get(
            this.keyOf(domain, fullParams.supplierPersonId, fullParams.runtimeInstanceId)
        );
        if (!existing) {
            try {
                const stored = await getObjectByIdHash(idHash as never);
                if (isRuntimeSupplyObject(stored?.obj)) {
                    existing = stored.obj;
                    this.suppliesByKey.set(
                        this.keyOf(domain, fullParams.supplierPersonId, fullParams.runtimeInstanceId),
                        normalizeRuntimeSupplyRecord(existing)
                    );
                }
            } catch {
                // First publication for this instance.
            }
        }

        const candidate = buildDeviceContextRuntimeSupply({
            ...fullParams,
            createdAt: existing?.createdAt ?? fullParams.createdAt
        });

        let active = existing;
        if (!existing || supplyFingerprint(existing) !== supplyFingerprint(candidate)) {
            await storeVersionedObject(candidate as never);
            active = candidate;
            this.noteSupply(candidate);
        }

        const peersToGrant = [this.ownerId, ...trustedPeerPersonIds];
        await this.grantAccessToPeers(peersToGrant);
        return active ?? candidate;
    }

    async updateLocalDeviceName(deviceName: string): Promise<void> {
        const trimmed = deviceName.trim();
        if (!trimmed || !this.lastLocalParams) return;
        await this.publishLocalSupply({
            ...this.lastLocalParams,
            deviceName: trimmed
        });
    }

    async grantAccessToPeers(peerPersonIds: readonly SHA256IdHash<Person>[]): Promise<void> {
        if (!this.lastLocalIdHash || peerPersonIds.length === 0) return;
        const pending: SHA256IdHash<Person>[] = [];
        for (const peerId of peerPersonIds) {
            const key = String(peerId);
            if (!key || this.grantedPeers.has(key)) continue;
            pending.push(peerId);
        }
        if (pending.length === 0) return;
        await createAccess([
            {
                id: this.lastLocalIdHash,
                person: pending,
                hashGroup: [],
                mode: SET_ACCESS_MODE.ADD
            }
        ]);
        for (const peerId of pending) {
            this.grantedPeers.add(String(peerId));
        }
    }

    /** Seed deterministic RuntimeSupply idHashes for verified instance/supplier pairs. */
    async seedSuppliesForInstance(
        instanceId: string,
        supplierPersonIds: readonly string[]
    ): Promise<void> {
        let changed = false;
        for (const domain of DEFAULT_DOMAINS) {
            for (const supplierPersonId of supplierPersonIds) {
                if (!supplierPersonId || !instanceId) continue;
                const key = this.keyOf(domain, supplierPersonId, instanceId);
                if (this.suppliesByKey.has(key) || this.missingKeys.has(key)) continue;
                try {
                    const idHash = await calculateIdHashOfObj({
                        $type$: 'RuntimeSupply',
                        domain,
                        supplierPersonId,
                        runtimeInstanceId: instanceId
                    } as never);
                    const stored = await getObjectByIdHash(idHash as never);
                    if (isRuntimeSupplyObject(stored?.obj)) {
                        this.suppliesByKey.set(key, normalizeRuntimeSupplyRecord(stored.obj));
                        changed = true;
                    } else {
                        this.missingKeys.add(key);
                    }
                } catch {
                    this.missingKeys.add(key);
                }
            }
        }
        if (changed) {
            this.emit();
        }
    }

    /** Synchronously match indexed supplies for an instance using canonical matching.core. */
    getMatchedContext(
        instanceId: string,
        supplierPersonId?: string
    ): DeviceSupplyContext | undefined {
        const candidates = [...this.suppliesByKey.values()].filter(
            supply => supply.runtimeInstanceId === instanceId
        );
        if (candidates.length === 0) return undefined;
        return matchDeviceContextSupply(
            {
                demanderPersonId: String(this.ownerId),
                instanceId,
                ...(supplierPersonId ? {supplierPersonId} : {}),
                domains: DEFAULT_DOMAINS
            },
            candidates
        )?.context;
    }

    /** Seed if needed, then match via canonical RuntimeDemand -> RuntimeSupply matching. */
    async matchInstanceContext(
        instanceId: string,
        supplierPersonId?: string
    ): Promise<DeviceSupplyContext | undefined> {
        const suppliers = supplierPersonId
            ? [...new Set([supplierPersonId, String(this.ownerId)])]
            : [String(this.ownerId)];
        await this.seedSuppliesForInstance(instanceId, suppliers);
        return this.getMatchedContext(instanceId, supplierPersonId);
    }

    shutdown(): void {
        this.unsubscribeStorage?.();
        this.unsubscribeStorage = null;
        this.listeners.clear();
        this.suppliesByKey.clear();
        this.missingKeys.clear();
        this.grantedPeers.clear();
        this.lastLocalParams = null;
        this.lastLocalIdHash = null;
    }
}
