import {useCallback, useEffect, useRef, useState} from 'react';
import {splitTransportsAndPlans} from '@refinio/matching.core';
import {getIdObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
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
    endpoints: number;
    devices: PairedPeerDevice[];
}

export function usePairedPeers(model: Model) {
    const [peers, setPeers] = useState<PairedPeer[]>([]);
    const [loading, setLoading] = useState(true);
    const mountedRef = useRef(true);
    const requestSeqRef = useRef(0);

    const refresh = useCallback(async () => {
        const seq = ++requestSeqRef.current;
        if (mountedRef.current) setLoading(true);
        try {
            if (!model.leute) {
                if (mountedRef.current && seq === requestSeqRef.current) setPeers([]);
                return;
            }
            const activeConnections = model.connections?.connectionsInfo() ?? [];
            const connectedInstances = new Set<string>();
            for (const info of activeConnections) {
                if (info.isConnected && info.remoteInstanceId) {
                    connectedInstances.add(String(info.remoteInstanceId));
                }
            }
            const others = await model.leute.others();
            const rows: PairedPeer[] = [];
            for (const someone of others) {
                const personId = await someone.mainIdentity();
                const id = personId as string;
                let name = id.slice(0, 8);
                try {
                    const resolved = await model.leute.getPersonName(personId);
                    if (resolved && resolved !== 'N/A') name = resolved;
                } catch {
                    // Fall back to the id prefix.
                }
                let isTrusted = false;
                try {
                    const keys = await model.leute.trust.getTrustedKeysForPerson(personId);
                    isTrusted = keys.length > 0;
                } catch {
                    isTrusted = false;
                }
                let email: string | undefined;
                if (isTrusted) {
                    try {
                        const personObj = await getIdObject(personId);
                        if (typeof personObj?.email === 'string' && personObj.email.trim().length > 0) {
                            email = personObj.email.trim();
                        }
                    } catch {
                        // Email lookup is best-effort for trusted peers.
                    }
                }
                let endpoints = 0;
                const devices: PairedPeerDevice[] = [];
                try {
                    const endpointList = await model.leute.findAllOneInstanceEndpointsForPerson(personId);
                    endpoints = endpointList.length;
                    const seenInstances = new Set<string>();
                    for (const endpoint of endpointList) {
                        const instanceId = endpoint.instanceId ? String(endpoint.instanceId) : '';
                        if (!instanceId || seenInstances.has(instanceId)) continue;
                        seenInstances.add(instanceId);
                        const matched = isTrusted
                            ? await model.deviceSupply?.matchInstanceContext(instanceId, id)
                            : undefined;
                        const split = splitTransportsAndPlans([
                            ...(matched?.transports ?? []),
                            ...(matched?.supportedPlans ?? [])
                        ]);
                        devices.push({
                            instanceId,
                            name: matched?.deviceName ?? `Instance ${instanceId.slice(0, 8)}`,
                            ...(matched?.platform ? {platform: matched.platform} : {}),
                            ...(matched?.os ? {os: matched.os} : {}),
                            ...(matched?.deviceModel ? {deviceModel: matched.deviceModel} : {}),
                            ...(matched?.app ? {app: matched.app} : {}),
                            transports: split.transports,
                            services: split.plans,
                            isConnected: connectedInstances.has(instanceId)
                        });
                    }
                } catch {
                    // Endpoints are best-effort here.
                }
                rows.push({
                    id,
                    name,
                    ...(email ? {email} : {}),
                    isTrusted,
                    endpoints,
                    devices
                });
            }
            if (mountedRef.current && seq === requestSeqRef.current) {
                setPeers(rows);
            }
        } finally {
            if (mountedRef.current && seq === requestSeqRef.current) {
                setLoading(false);
            }
        }
    }, [model]);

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
            requestSeqRef.current++;
            offReady();
            for (const stop of cleanups.splice(0)) stop();
        };
    }, [model, refresh]);

    return {peers, loading, refresh};
}
