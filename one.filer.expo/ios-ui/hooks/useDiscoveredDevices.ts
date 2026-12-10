import {useCallback, useEffect, useRef, useState} from 'react';
import type {ManagedDeviceSummary} from '@refinio/device.core/lib/plans/DevicesPlan.js';
import type Model from '../../src/runtime/Model';
import type {
    DeviceDiscoverySnapshot,
    DiscoveredDeviceView,
    DiscoveryDiagnostics
} from '../../src/runtime/device-discovery';

const EMPTY_DIAGNOSTICS: DiscoveryDiagnostics = {
    localMdnsSupported: false,
    localDiscoveryEnabled: false,
    localDiscoveryActive: false,
    localMdnsUnavailableReason: null,
    localMdnsError: null,
    glueStatus: 'idle',
    glueError: null
};

const EMPTY_SNAPSHOT: DeviceDiscoverySnapshot = {
    devices: [],
    diagnostics: EMPTY_DIAGNOSTICS
};

export interface UseDiscoveredDevicesResult {
    discovered: DiscoveredDeviceView[];
    diagnostics: DiscoveryDiagnostics;
    ownDevices: ManagedDeviceSummary[];
    refreshDiscovery: () => Promise<void>;
    toggleLocalDiscovery: (enabled: boolean) => Promise<void>;
    connectDevice: (device: DiscoveredDeviceView) => Promise<void>;
}

export function useDiscoveredDevices(model: Model): UseDiscoveredDevicesResult {
    const [snapshot, setSnapshot] = useState<DeviceDiscoverySnapshot>(
        () => model.deviceDiscovery?.getSnapshot() ?? EMPTY_SNAPSHOT
    );
    const [ownDevices, setOwnDevices] = useState<ManagedDeviceSummary[]>([]);
    const mountedRef = useRef(true);
    const ownDevicesSeqRef = useRef(0);

    const syncSnapshot = useCallback(() => {
        if (!mountedRef.current) return;
        setSnapshot(model.deviceDiscovery?.getSnapshot() ?? EMPTY_SNAPSHOT);
    }, [model]);

    const loadOwnDevices = useCallback(async () => {
        const seq = ++ownDevicesSeqRef.current;
        if (!model.devicesPlan) {
            if (mountedRef.current && seq === ownDevicesSeqRef.current) setOwnDevices([]);
            return;
        }
        try {
            const list = await model.devicesPlan.listDevices();
            if (mountedRef.current && seq === ownDevicesSeqRef.current) {
                setOwnDevices(list);
            }
        } catch (error) {
            console.warn('[Filer] Failed to load registered devices:', error);
        }
    }, [model]);

    useEffect(() => {
        mountedRef.current = true;
        let active = true;
        const cleanups: Array<() => void> = [];

        const attach = () => {
            if (!active) return;
            syncSnapshot();
            void loadOwnDevices();

            if (model.deviceDiscovery) {
                cleanups.push(model.deviceDiscovery.subscribe(syncSnapshot));
            }
            if (model.connections) {
                cleanups.push(model.connections.onConnectionsChange(() => {
                    syncSnapshot();
                    void loadOwnDevices();
                }));
            }
            if (model.devicesPlan) {
                cleanups.push(model.devicesPlan.subscribe(() => {
                    void loadOwnDevices();
                }));
            }
        };

        attach();
        const offReady = model.onOneModelsReady(() => {
            for (const stop of cleanups.splice(0)) stop();
            attach();
        });

        return () => {
            active = false;
            mountedRef.current = false;
            ownDevicesSeqRef.current++;
            offReady();
            for (const stop of cleanups.splice(0)) stop();
        };
    }, [model, syncSnapshot, loadOwnDevices]);

    const refreshDiscovery = useCallback(async () => {
        await model.deviceDiscovery?.refresh();
        syncSnapshot();
        await loadOwnDevices();
    }, [model, syncSnapshot, loadOwnDevices]);

    const toggleLocalDiscovery = useCallback(async (enabled: boolean) => {
        await model.setLocalDiscoveryEnabled(enabled);
        syncSnapshot();
    }, [model, syncSnapshot]);

    const connectDevice = useCallback(async (device: DiscoveredDeviceView) => {
        await model.connectDiscoveredDevice(device);
        syncSnapshot();
        await loadOwnDevices();
    }, [model, syncSnapshot, loadOwnDevices]);

    return {
        discovered: snapshot.devices,
        diagnostics: snapshot.diagnostics,
        ownDevices,
        refreshDiscovery,
        toggleLocalDiscovery,
        connectDevice
    };
}
