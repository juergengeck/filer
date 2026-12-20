import {useCallback, useEffect, useRef, useState} from 'react';
import {splitTransportsAndPlans} from '@refinio/matching.core';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import {getIdObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {getLocalInstanceOfPerson} from '@refinio/one.models/lib/misc/instance.js';
import type Model from '../../src/runtime/Model';

export interface PairedPeerDevice {
    instanceId: string;
    name: string;
    platform?: string;
    os?: string;
    deviceModel?: string;
    app?: string;
    transports: string[];
    services: string[];
    isConnected: boolean;
}

export interface PairedPeer {
    id: string;
    name: string;
    email?: string;
    isTrusted: boolean;
    isOwnIdentity?: boolean;
    endpoints: number;
    devices: PairedPeerDevice[];
}

function isInfrastructureAuthority(
    personId: string,
    email: string | undefined,
    authorityPersonId: string | null
): boolean {
    if (authorityPersonId && personId === authorityPersonId) return true;
    const normalizedEmail = email?.trim().toLowerCase();
    return normalizedEmail === 'authority@glue.one';
}

export function usePairedPeers(model: Model) {
    const [peers, setPeers] = useState<PairedPeer[]>([]);
    const [ownIdentities, setOwnIdentities] = useState<PairedPeer[]>([]);
    const [loading, setLoading] = useState(true);
    const mountedRef = useRef(true);
    const hasLoadedOnceRef = useRef(false);
    const inFlightRef = useRef(false);
    const rerunRequestedRef = useRef(false);
    const generationRef = useRef(0);

    const loadSnapshot = useCallback(async (generation: number) => {
        if (!model.leute) {
            if (mountedRef.current && generation === generationRef.current) {
                setPeers([]);
                setOwnIdentities([]);
                hasLoadedOnceRef.current = true;
                setLoading(false);
            }
            return;
        }

        const leute = model.leute;
        const authorityPersonId = model.getAuthorityPersonId?.() ?? null;
        const activeConnections = model.connections?.connectionsInfo() ?? [];
        const connectedInstances = new Set<string>();
        const connectedInstancesByPerson = new Map<string, Set<string>>();
        for (const info of activeConnections) {
            if (!info.isConnected || !info.remoteInstanceId) continue;
            const remoteInstanceId = String(info.remoteInstanceId);
            connectedInstances.add(remoteInstanceId);
            if (info.remotePersonId) {
                const remotePersonId = String(info.remotePersonId);
                let bucket = connectedInstancesByPerson.get(remotePersonId);
                if (!bucket) {
                    bucket = new Set<string>();
                    connectedInstancesByPerson.set(remotePersonId, bucket);
                }
                bucket.add(remoteInstanceId);
            }
        }

        const localInstanceIds = new Set<string>();
        if (model.instanceId) {
            localInstanceIds.add(String(model.instanceId));
        }

        async function resolveDeviceList(
            personId: SHA256IdHash<Person>,
            id: string,
            includeSupply: boolean,
            excludeLocal: boolean
        ): Promise<{endpoints: number; devices: PairedPeerDevice[]}> {
            let endpointList: Array<{instanceId?: unknown}> = [];
            try {
                if (excludeLocal) {
                    try {
                        const ownLocalInstance = await getLocalInstanceOfPerson(personId);
                        localInstanceIds.add(String(ownLocalInstance));
                    } catch {
                        // Local instance may not exist for an identity yet.
                    }
                }
                endpointList = await leute.findAllOneInstanceEndpointsForPerson(personId);
            } catch {
                endpointList = [];
            }

            const instanceIds: string[] = [];
            const seenInstances = new Set<string>();
            const addInstance = (rawId: unknown) => {
                const instanceId = rawId ? String(rawId) : '';
                if (!instanceId || seenInstances.has(instanceId)) return;
                if (excludeLocal && localInstanceIds.has(instanceId)) return;
                seenInstances.add(instanceId);
                instanceIds.push(instanceId);
            };
            for (const endpoint of endpointList) {
                addInstance(endpoint.instanceId);
            }
            // Also include live connected instances even if their OneInstanceEndpoint has not converged yet.
            for (const liveInstanceId of connectedInstancesByPerson.get(id) ?? []) {
                addInstance(liveInstanceId);
            }

            const devices = await Promise.all(instanceIds.map(async instanceId => {
                const matched = includeSupply
                    ? await model.deviceSupply?.matchInstanceContext(instanceId, id)
                    : undefined;
                const split = splitTransportsAndPlans([
                    ...(matched?.transports ?? []),
                    ...(matched?.supportedPlans ?? [])
                ]);
                return {
                    instanceId,
                    name: matched?.deviceName ?? `Instance ${instanceId.slice(0, 8)}`,
                    ...(matched?.platform ? {platform: matched.platform} : {}),
                    ...(matched?.os ? {os: matched.os} : {}),
                    ...(matched?.deviceModel ? {deviceModel: matched.deviceModel} : {}),
                    ...(matched?.app ? {app: matched.app} : {}),
                    transports: split.transports,
                    services: split.plans,
                    isConnected: connectedInstances.has(instanceId)
                } satisfies PairedPeerDevice;
            }));

            devices.sort((a, b) =>
                a.isConnected !== b.isConnected ? (a.isConnected ? -1 : 1) : a.name.localeCompare(b.name));

            return {
                endpoints: Math.max(endpointList.length, devices.length),
                devices
            };
        }

        // 1. Linked own identities (e.g. canonical Flexibel patient identity added via QR enrollment).
        let ownRows: PairedPeer[] = [];
        try {
            const me = await leute.me();
            const altIds = await me.alternateIdentities();
            ownRows = await Promise.all(altIds.map(async personId => {
                const id = String(personId);
                const [resolvedName, personObj, deviceInfo] = await Promise.all([
                    leute.getPersonName(personId).catch(() => undefined),
                    getIdObject(personId).catch(() => undefined),
                    resolveDeviceList(personId, id, true, true)
                ]);
                const name = resolvedName && resolvedName !== 'N/A' ? resolvedName : id.slice(0, 8);
                const email = typeof personObj?.email === 'string' && personObj.email.trim().length > 0
                    ? personObj.email.trim()
                    : undefined;
                return {
                    id,
                    name,
                    ...(email ? {email} : {}),
                    isTrusted: true,
                    isOwnIdentity: true,
                    endpoints: deviceInfo.endpoints,
                    devices: deviceInfo.devices
                } satisfies PairedPeer;
            }));
        } catch {
            ownRows = [];
        }

        // 2. Paired IoP peers (strictly excluding the glue.one presence infrastructure authority).
        let rows: PairedPeer[] = [];
        try {
            const others = await leute.others();
            const resolvedPeers = await Promise.all(others.map(async someone => {
                const personId = await someone.mainIdentity();
                const id = String(personId);
                if (isInfrastructureAuthority(id, undefined, authorityPersonId)) {
                    return null;
                }
                const [resolvedName, trustedKeys, personObj] = await Promise.all([
                    leute.getPersonName(personId).catch(() => undefined),
                    leute.trust.getTrustedKeysForPerson(personId).catch(() => []),
                    getIdObject(personId).catch(() => undefined)
                ]);
                const email = typeof personObj?.email === 'string' && personObj.email.trim().length > 0
                    ? personObj.email.trim()
                    : undefined;
                if (isInfrastructureAuthority(id, email, authorityPersonId)) {
                    return null;
                }
                const isTrusted = trustedKeys.length > 0;
                const name = resolvedName && resolvedName !== 'N/A' ? resolvedName : id.slice(0, 8);
                const deviceInfo = await resolveDeviceList(personId, id, isTrusted, false);
                return {
                    id,
                    name,
                    ...(isTrusted && email ? {email} : {}),
                    isTrusted,
                    endpoints: deviceInfo.endpoints,
                    devices: deviceInfo.devices
                } satisfies PairedPeer;
            }));
            rows = resolvedPeers.filter((entry): entry is PairedPeer => entry !== null);
        } catch {
            rows = [];
        }

        if (mountedRef.current && generation === generationRef.current) {
            setPeers(rows);
            setOwnIdentities(ownRows);
            hasLoadedOnceRef.current = true;
            setLoading(false);
        }
    }, [model]);

    const refresh = useCallback(async () => {
        if (inFlightRef.current) {
            rerunRequestedRef.current = true;
            return;
        }
        inFlightRef.current = true;
        // Only show the loading spinner before the very first snapshot completes.
        // Background refreshes keep the rendered list stable so peers never flash/disappear.
        if (!hasLoadedOnceRef.current && mountedRef.current) {
            setLoading(true);
        }
        try {
            do {
                rerunRequestedRef.current = false;
                const gen = generationRef.current;
                await loadSnapshot(gen);
            } while (rerunRequestedRef.current && mountedRef.current);
        } finally {
            inFlightRef.current = false;
            if (mountedRef.current && !hasLoadedOnceRef.current) {
                hasLoadedOnceRef.current = true;
                setLoading(false);
            }
        }
    }, [loadSnapshot]);

    useEffect(() => {
        mountedRef.current = true;
        const cleanups: Array<() => void> = [];
        const attach = () => {
            void refresh();
            if (model.leute) {
                cleanups.push(model.leute.onUpdated(() => void refresh()));
            }
            if (model.connections) {
                cleanups.push(model.connections.onConnectionsChange(() => void refresh()));
            }
            if (model.deviceSupply) {
                cleanups.push(model.deviceSupply.subscribe(() => void refresh()));
            }
        };
        attach();
        const offReady = model.onOneModelsReady(() => {
            for (const stop of cleanups.splice(0)) stop();
            attach();
        });
        return () => {
            mountedRef.current = false;
            generationRef.current++;
            offReady();
            for (const stop of cleanups.splice(0)) stop();
        };
    }, [model, refresh]);

    return {peers, ownIdentities, loading, refresh};
}
