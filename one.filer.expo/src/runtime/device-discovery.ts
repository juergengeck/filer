/**
 * Unified device discovery controller for ONE Filer Expo.
 *
 * Combines LAN mDNS (`_one-refinio._udp`) and `glue.one` presence into the
 * canonical `UnifiedPeerDiscovery` projection from `@refinio/connection.core`.
 */

import {
    DiscoveryService,
    type LocalDiscoveryProvider
} from '@refinio/connection.core/discovery/DiscoveryService.js';
import {mdnsPeerToObservation} from '@refinio/connection.core/discovery/PeerObservationAdapters.js';
import {
    UnifiedPeerDiscovery,
    type IdentityBinding,
    type UnifiedDiscoverySource,
    type UnifiedPeerCandidate
} from '@refinio/connection.core/discovery/UnifiedPeerDiscovery.js';
import type {PeerIdentity} from '@refinio/connection.core/types/platform-interfaces.js';
import type {InstancePlatform} from '@refinio/connection.core/types/instance-platform.js';
import {
    splitTransportsAndPlans,
    type DeviceSupplyContext
} from '@refinio/matching.core';
import {ensurePublicKey} from '@refinio/one.core/lib/crypto/encryption.js';
import {getDefaultKeys} from '@refinio/one.core/lib/keychain/keychain.js';
import type {Instance, Keys, Person} from '@refinio/one.core/lib/recipes.js';
import {getObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {
    hexToUint8Array,
    type HexString
} from '@refinio/one.core/lib/util/arraybuffer-to-and-from-hex-string.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type Connection from '@refinio/one.models/lib/misc/Connection/Connection.js';
import {LOWER_PRIORITY_CONNECTION_CLOSE_REASON} from '@refinio/one.models/lib/misc/ConnectionEstablishment/ConnectionRouteManager.js';
import {
    connectToInstance,
    type ConnectionInfo as ConnectToInstanceResult
} from '@refinio/one.models/lib/misc/ConnectionEstablishment/protocols/ConnectToInstance.js';
import type ConnectionsModel from '@refinio/one.models/lib/models/ConnectionsModel.js';
import type LeuteModel from '@refinio/one.models/lib/models/Leute/LeuteModel.js';
import {
    GluePresenceClient,
    type GlueIdentityEvidenceController,
    type GluePresenceStatus
} from './glue-presence-client';
import {
    isAnyNativeMdnsAvailable,
    MobileMDNSDiscoveryAdapter,
    type MobileMDNSConfig
} from './mobile-mdns-adapter';

export interface DiscoveredDeviceView {
    key: string;
    deviceId: string;
    name: string;
    sources: UnifiedDiscoverySource[];
    binding: IdentityBinding;
    claimedPersonId?: string;
    verifiedPersonId?: string;
    ownerName?: string;
    ownerEmail?: string;
    isOwnPerson: boolean;
    publicEncryptionKey?: string;
    address?: string;
    port?: number;
    deviceType?: string;
    platform?: InstancePlatform;
    os?: string;
    arch?: string;
    deviceModel?: string;
    app?: string;
    transports: string[];
    services: string[];
    capabilities: string[];
    lastObservedAt: number;
    isConnected: boolean;
}

export interface DiscoveryDiagnostics {
    localMdnsSupported: boolean;
    localDiscoveryEnabled: boolean;
    localDiscoveryActive: boolean;
    localMdnsUnavailableReason: string | null;
    localMdnsError: string | null;
    glueStatus: GluePresenceStatus;
    glueError: string | null;
}

export interface DeviceDiscoverySnapshot {
    devices: DiscoveredDeviceView[];
    diagnostics: DiscoveryDiagnostics;
}

export interface DeviceDiscoveryControllerOptions {
    ownerId: SHA256IdHash<Person>;
    instanceId: SHA256IdHash<Instance>;
    email?: string;
    displayName: () => string;
    platform: InstancePlatform;
    deviceType: string;
    commServerUrl: string;
    glueApiBase?: string;
    trustedAuthorityRootPublicKeys?: readonly string[];
    initialLocalDiscoveryEnabled: boolean;
    leute: LeuteModel;
    connections: ConnectionsModel;
    evidenceController?: GlueIdentityEvidenceController;
    /** Optional demand-and-supply device context lookup for verified peers/instances. */
    getMatchedSupply?: (instanceId: string, supplierPersonId?: string) => DeviceSupplyContext | undefined;
    /** Optional subscription notified when RuntimeSupply versions arrive or change. */
    onSupplyChanged?: (listener: () => void) => () => void;
    /** Optional verified owner info (name/email) gated to IoM and trusted IoP peers only. */
    getVerifiedOwnerInfo?: (personId: string) => {ownerName?: string; ownerEmail?: string} | undefined;
    /** Optional hook to trigger deterministic RuntimeSupply seeding for newly verified instances. */
    onVerifiedInstanceObserved?: (instanceId: string, personId: string) => void;
    /** Optional overrides for deterministic tests. */
    localDiscoveryProvider?: LocalDiscoveryProvider;
    isLocalMdnsSupported?: () => boolean | Promise<boolean>;
    enableGluePresence?: boolean;
    connectToInstanceImpl?: typeof connectToInstance;
    getLocalPublicKeyHex?: (instanceId: SHA256IdHash<Instance>) => Promise<HexString>;
}

interface MdnsMetadata {
    name?: string;
    address?: string;
    port?: number;
    deviceType?: string;
    platform?: InstancePlatform;
    publicKey?: string;
}

function parseAddressHostPort(address: string | undefined): {host?: string; port?: number} {
    if (!address) return {};
    const idx = address.lastIndexOf(':');
    if (idx <= 0 || idx >= address.length - 1) return {host: address};
    const port = Number.parseInt(address.slice(idx + 1), 10);
    if (!Number.isInteger(port) || port <= 0) return {host: address};
    return {host: address.slice(0, idx), port};
}

export class DeviceDiscoveryController {
    public readonly unified = new UnifiedPeerDiscovery({supportedSources: []});
    private readonly options: DeviceDiscoveryControllerOptions;
    private readonly mdnsMetadata = new Map<string, MdnsMetadata>();
    private readonly listeners = new Set<() => void>();
    private discoveryService: DiscoveryService | null = null;
    private mdnsAdapter: MobileMDNSDiscoveryAdapter | null = null;
    private glueClient: GluePresenceClient | null = null;
    private disconnects: Array<() => void> = [];
    private localMdnsSupported = false;
    private localDiscoveryEnabled: boolean;
    private localMdnsUnavailableReason: string | null = null;
    private localMdnsError: string | null = null;
    private glueStatus: GluePresenceStatus = 'idle';
    private glueError: string | null = null;
    private started = false;

    constructor(options: DeviceDiscoveryControllerOptions) {
        this.options = options;
        this.localDiscoveryEnabled = options.initialLocalDiscoveryEnabled;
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
                console.error('[FilerDiscovery] Listener failed:', error);
            }
        }
    }

    async start(): Promise<void> {
        if (this.started) return;
        this.started = true;

        const supported: UnifiedDiscoverySource[] = [];
        const canRunMdns = this.options.localDiscoveryProvider
            ? true
            : (this.options.isLocalMdnsSupported
                ? await this.options.isLocalMdnsSupported()
                : await isAnyNativeMdnsAvailable());

        this.localMdnsSupported = canRunMdns;
        if (canRunMdns) {
            supported.push('mdns');
            this.localMdnsUnavailableReason = null;
        } else {
            this.localMdnsUnavailableReason =
                'Native Bonjour/mDNS module is not linked in this build. Rebuild the iOS/Android app to enable LAN discovery.';
        }

        const useGlue = this.options.enableGluePresence !== false
            && Boolean(this.options.glueApiBase)
            && Boolean(this.options.trustedAuthorityRootPublicKeys?.length);
        if (useGlue) {
            supported.push('glue');
        }

        this.unified.setSupportedSources(supported);

        this.disconnects.push(
            this.unified.onCandidatesChanged.listen(() => {
                this.seedVerifiedCandidateSupplies();
                this.emit();
            })
        );
        if (this.options.onSupplyChanged) {
            this.disconnects.push(
                this.options.onSupplyChanged(() => {
                    this.emit();
                })
            );
        }

        if (canRunMdns) {
            await this.startMdns();
        }

        if (useGlue && this.options.glueApiBase && this.options.trustedAuthorityRootPublicKeys) {
            this.glueClient = new GluePresenceClient({
                apiBase: this.options.glueApiBase,
                trustedAuthorityRootPublicKeys: this.options.trustedAuthorityRootPublicKeys,
                ownerId: this.options.ownerId,
                instanceId: this.options.instanceId,
                displayName: this.options.displayName,
                connections: this.options.connections,
                unifiedDiscovery: this.unified,
                evidenceController: this.options.evidenceController,
                onStatusChange: (status, error) => {
                    this.glueStatus = status;
                    this.glueError = error;
                    this.emit();
                }
            });
            // Kick off Glue authority connect asynchronously so offline LAN discovery
            // never waits on internet connectivity (DISCOVERY-PRD D1a).
            void this.glueClient.start().catch(error => {
                this.glueStatus = 'error';
                this.glueError = error instanceof Error ? error.message : String(error);
                this.emit();
            });
        }

        this.emit();
    }

    private seedVerifiedCandidateSupplies(): void {
        if (!this.options.onVerifiedInstanceObserved) return;
        const localInstanceId = String(this.options.instanceId);
        for (const candidate of this.unified.getCandidates()) {
            if (candidate.binding !== 'verified' || !candidate.verifiedPersonId) continue;
            for (const entry of candidate.devices) {
                if (!entry.deviceId || entry.deviceId === localInstanceId) continue;
                this.options.onVerifiedInstanceObserved(entry.deviceId, candidate.verifiedPersonId);
            }
        }
    }

    private async startMdns(): Promise<void> {
        let provider: LocalDiscoveryProvider;
        if (this.options.localDiscoveryProvider) {
            provider = this.options.localDiscoveryProvider;
        } else {
            const keysHash = await getDefaultKeys(this.options.instanceId);
            const keys = (await getObject(keysHash)) as Keys;
            const mdnsConfig: MobileMDNSConfig = {
                deviceId: String(this.options.instanceId),
                pubKey: keys.publicKey,
                ...(keys.publicSignKey ? {publicSignKey: keys.publicSignKey} : {}),
                personId: String(this.options.ownerId),
                ...(this.options.email ? {email: this.options.email} : {}),
                displayName: this.options.displayName(),
                platform: this.options.platform,
                deviceType: this.options.deviceType,
                capabilities: ['commserver-relay']
            };
            this.mdnsAdapter = new MobileMDNSDiscoveryAdapter(mdnsConfig, {
                onError: message => {
                    this.localMdnsError = message;
                    this.emit();
                }
            });
            provider = this.mdnsAdapter;
        }

        const service = new DiscoveryService();
        await service.initialize({localDiscovery: provider});
        this.discoveryService = service;

        const observePeer = (peer: PeerIdentity) => {
            if (peer.discoveryMethod !== 'local') return;
            const parsed = parseAddressHostPort(peer.address);
            this.mdnsMetadata.set(peer.id, {
                name: peer.name,
                address: parsed.host,
                port: parsed.port,
                deviceType: peer.deviceType,
                platform: peer.platform,
                publicKey: peer.publicKey
            });
            this.unified.observe(mdnsPeerToObservation(peer));
        };

        this.disconnects.push(
            service.onPeerDiscovered.listen(observePeer),
            service.onPeerUpdated.listen(observePeer),
            service.onPeerLost.listen(peer => {
                this.mdnsMetadata.delete(peer.id);
                this.unified.withdrawObservation('mdns', peer.id);
            })
        );

        if (this.localDiscoveryEnabled) {
            service.start({methods: ['local']});
        }
    }

    setLocalDiscoveryEnabled(enabled: boolean): void {
        this.localDiscoveryEnabled = enabled;
        if (this.discoveryService) {
            if (enabled) {
                this.discoveryService.start({methods: ['local']});
            } else {
                this.discoveryService.stop();
                this.mdnsMetadata.clear();
                this.unified.withdrawSource('mdns');
            }
        }
        this.emit();
    }

    updateDisplayName(newName: string): void {
        if (this.mdnsAdapter && newName.trim()) {
            this.mdnsAdapter.updateDisplayName(newName.trim());
        }
    }

    getAuthorityPersonId(): string | null {
        return this.glueClient?.getAuthorityPersonId()
            ?? this.options.evidenceController?.getAuthorityPersonId()
            ?? null;
    }

    async refresh(): Promise<void> {
        if (this.mdnsAdapter && this.discoveryService?.isRunning()) {
            this.mdnsAdapter.restartScan();
        }
        if (this.glueClient) {
            await this.glueClient.refresh();
        }
        this.emit();
    }

    private isDeviceConnected(deviceId: string, publicKeyHex?: string): boolean {
        const normalizedKey = publicKeyHex?.trim().toLowerCase();
        for (const info of this.options.connections.connectionsInfo()) {
            if (!info.isConnected) continue;
            if (deviceId && info.remoteInstanceId && String(info.remoteInstanceId) === deviceId) {
                return true;
            }
            if (
                normalizedKey
                && info.remotePublicKey
                && String(info.remotePublicKey).toLowerCase() === normalizedKey
            ) {
                return true;
            }
        }
        return false;
    }

    private async resolveLocalPublicKeyHex(
        instanceId: SHA256IdHash<Instance>
    ): Promise<HexString> {
        if (this.options.getLocalPublicKeyHex) {
            return (await this.options.getLocalPublicKeyHex(instanceId)).trim().toLowerCase() as HexString;
        }
        const keysHash = await getDefaultKeys(instanceId);
        const keys = (await getObject(keysHash)) as Keys;
        const publicKey = keys?.publicKey?.trim().toLowerCase();
        if (!publicKey || !/^[0-9a-f]{64}$/i.test(publicKey)) {
            throw new Error('Local instance encryption key is unavailable.');
        }
        return publicKey as HexString;
    }

    private watchChumStartup(
        conn: Connection,
        remoteInstanceId: string,
        fallbackDeviceId: string,
        remotePublicKeyHex: string
    ): {promise: Promise<void>; cancel: () => void} {
        const isConnected = () =>
            this.isDeviceConnected(remoteInstanceId, remotePublicKeyHex)
            || (fallbackDeviceId !== remoteInstanceId
                && this.isDeviceConnected(fallbackDeviceId, remotePublicKeyHex));

        let settled = false;
        let offConnections: (() => void) | null = null;
        let offClose: (() => void) | null = null;

        const cleanup = () => {
            offConnections?.();
            offConnections = null;
            offClose?.();
            offClose = null;
        };

        const promise = new Promise<void>((resolve, reject) => {
            const checkConnected = () => {
                if (settled) return;
                if (isConnected()) {
                    settled = true;
                    cleanup();
                    resolve();
                }
            };

            const handleClosed = () => {
                if (settled) return;
                settled = true;
                cleanup();
                if (isConnected()) {
                    resolve();
                } else {
                    reject(
                        new Error(
                            conn.closedReason || 'Connection closed before CHUM sync became active.'
                        )
                    );
                }
            };

            if (isConnected()) {
                settled = true;
                resolve();
                return;
            }
            if (conn.state.currentState === 'closed') {
                handleClosed();
                return;
            }

            offConnections = this.options.connections.onConnectionsChange(checkConnected);
            offClose = conn.state.onEnterState(state => {
                if (state === 'closed') {
                    handleClosed();
                }
            });
        });

        return {
            promise,
            cancel: () => {
                settled = true;
                cleanup();
            }
        };
    }

    /**
     * Establish a CHUM connection over commserver relay to a discovered device
     * using its advertised instance encryption key, then hand the socket off
     * to `ConnectionsModel` so CHUM starts and the connection is tracked.
     */
    async connectDevice(device: DiscoveredDeviceView): Promise<void> {
        const keyHex = device.publicEncryptionKey?.trim().toLowerCase();
        if (!keyHex || !/^[0-9a-f]{64}$/i.test(keyHex)) {
            throw new Error(`Device "${device.name}" has no valid encryption key to connect to.`);
        }
        if (this.isDeviceConnected(device.deviceId, keyHex)) {
            this.emit();
            return;
        }
        const expectedRemotePersonId = (device.verifiedPersonId ?? device.claimedPersonId) as
            | SHA256IdHash<Person>
            | undefined;
        const remotePublicKey = ensurePublicKey(hexToUint8Array(keyHex as HexString));
        const connectFn = this.options.connectToInstanceImpl ?? connectToInstance;
        let connInfo: ConnectToInstanceResult;
        try {
            connInfo = await connectFn(
                this.options.commServerUrl,
                remotePublicKey,
                this.options.leute,
                'chum',
                this.options.ownerId,
                {
                    localInstanceId: this.options.instanceId,
                    ...(expectedRemotePersonId ? {expectedRemotePersonId} : {}),
                    ...(this.options.evidenceController
                        ? {
                            identityEvidenceExchange:
                                this.options.evidenceController.identityEvidenceExchange,
                            authorizeKnownPersonKeys:
                                this.options.evidenceController.authorizeKnownPersonKeys
                        }
                        : {})
                }
            );
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (
                message.includes(LOWER_PRIORITY_CONNECTION_CLOSE_REASON)
                && this.isDeviceConnected(device.deviceId, keyHex)
            ) {
                this.emit();
                return;
            }
            throw error;
        }

        const remoteInstanceId = String(connInfo.instanceInfo.remoteInstanceId);
        const remotePersonId = String(connInfo.personInfo.personId);
        let localPublicKeyHex: HexString;
        try {
            localPublicKeyHex = await this.resolveLocalPublicKeyHex(connInfo.instanceInfo.localInstanceId);
        } catch (error) {
            if (connInfo.conn.state.currentState !== 'closed') {
                connInfo.conn.close('Failed to resolve local instance encryption key');
            }
            throw error;
        }

        if (
            this.isDeviceConnected(remoteInstanceId, keyHex)
            || this.isDeviceConnected(device.deviceId, keyHex)
        ) {
            if (connInfo.conn.state.currentState !== 'closed') {
                connInfo.conn.close('Redundant relay connection - keeping active connection');
            }
            this.emit();
            return;
        }

        const startupWait = this.watchChumStartup(
            connInfo.conn,
            remoteInstanceId,
            device.deviceId,
            keyHex
        );
        // Prevent unhandled rejection if transitionPairedConnectionToChum throws before await.
        startupWait.promise.catch(() => {});

        try {
            await this.options.connections.transitionPairedConnectionToChum(
                connInfo.conn,
                this.options.ownerId,
                connInfo.instanceInfo.localInstanceId,
                connInfo.personInfo.personId,
                connInfo.instanceInfo.remoteInstanceId,
                true,
                localPublicKeyHex,
                keyHex as HexString
            );
            await startupWait.promise;
        } catch (error) {
            startupWait.cancel();
            if (connInfo.conn.state.currentState !== 'closed') {
                connInfo.conn.close('Failed to start CHUM after relay connect');
            }
            throw error;
        } finally {
            startupWait.cancel();
        }

        this.options.onVerifiedInstanceObserved?.(remoteInstanceId, remotePersonId);
        this.emit();
    }

    getSnapshot(): DeviceDiscoverySnapshot {
        const ownerId = String(this.options.ownerId);
        const localInstanceId = String(this.options.instanceId);
        const activeInfos = this.options.connections.connectionsInfo();
        const connectedInstanceIds = new Set<string>();
        const connectedKeys = new Set<string>();
        const connectedOwnInstanceIds = new Set<string>();
        const connectedOwnKeys = new Set<string>();
        for (const info of activeInfos) {
            if (!info.isConnected) continue;
            const isAuthenticatedOwn = Boolean(info.remotePersonId && String(info.remotePersonId) === ownerId);
            if (info.remoteInstanceId) {
                const id = String(info.remoteInstanceId);
                connectedInstanceIds.add(id);
                if (isAuthenticatedOwn) connectedOwnInstanceIds.add(id);
            }
            if (info.remotePublicKey) {
                const key = String(info.remotePublicKey).toLowerCase();
                connectedKeys.add(key);
                if (isAuthenticatedOwn) connectedOwnKeys.add(key);
            }
        }

        const byDeviceId = new Map<string, DiscoveredDeviceView>();
        const candidates: UnifiedPeerCandidate[] = this.unified.getCandidates();

        for (const candidate of candidates) {
            const candidateVerifiedOwn =
                candidate.binding === 'verified' && candidate.verifiedPersonId === ownerId;
            const verifiedOwnerInfo =
                candidate.binding === 'verified' && candidate.verifiedPersonId
                    ? this.options.getVerifiedOwnerInfo?.(candidate.verifiedPersonId)
                    : undefined;

            for (const entry of candidate.devices) {
                if (entry.deviceId === localInstanceId) continue;

                const mdns = this.mdnsMetadata.get(entry.deviceId);
                const firstRoute = entry.routes[0];
                const parsedRoute = parseAddressHostPort(firstRoute?.address);
                const address = mdns?.address ?? parsedRoute.host;
                const port = mdns?.port ?? firstRoute?.port ?? parsedRoute.port;
                const publicKey = entry.devicePublicKey ?? mdns?.publicKey;
                const normalizedPublicKey = publicKey?.toLowerCase();
                const isConnected =
                    connectedInstanceIds.has(entry.deviceId)
                    || Boolean(normalizedPublicKey && connectedKeys.has(normalizedPublicKey));
                const isConnectedOwn =
                    connectedOwnInstanceIds.has(entry.deviceId)
                    || Boolean(normalizedPublicKey && connectedOwnKeys.has(normalizedPublicKey));
                // Only verified identity bindings or authenticated own-person connections
                // qualify as "This person"; unverified LAN claims must never earn trust badges.
                const isOwnPerson = candidateVerifiedOwn || isConnectedOwn;
                const effectiveBinding: IdentityBinding =
                    candidate.binding === 'verified' || isConnectedOwn ? 'verified' : candidate.binding;
                const effectiveVerifiedPersonId =
                    candidate.verifiedPersonId ?? (isConnectedOwn ? ownerId : undefined);
                const supplyContext =
                    effectiveBinding === 'verified'
                        ? this.options.getMatchedSupply?.(entry.deviceId, effectiveVerifiedPersonId)
                        : undefined;
                const routeTransports = entry.routes
                    .map(route => route.transport)
                    .filter((transport): transport is string => Boolean(transport));
                const splitObserved = splitTransportsAndPlans([
                    ...entry.capabilities,
                    ...(supplyContext?.supportedPlans ?? [])
                ]);
                const entryTransports = Array.from(
                    new Set([
                        ...routeTransports,
                        ...splitObserved.transports,
                        ...(supplyContext?.transports ?? [])
                    ])
                ).sort();
                const entryServices = splitObserved.plans;

                const existing = byDeviceId.get(entry.deviceId);
                if (existing) {
                    const mergedSources = Array.from(
                        new Set<UnifiedDiscoverySource>([...existing.sources, entry.source])
                    );
                    existing.sources = mergedSources;
                    existing.capabilities = Array.from(
                        new Set([...existing.capabilities, ...entry.capabilities])
                    );
                    existing.transports = Array.from(
                        new Set([...existing.transports, ...entryTransports])
                    ).sort();
                    existing.services = Array.from(
                        new Set([...existing.services, ...entryServices])
                    ).sort();
                    if (effectiveBinding === 'verified') existing.binding = 'verified';
                    if (effectiveVerifiedPersonId) existing.verifiedPersonId = effectiveVerifiedPersonId;
                    if (verifiedOwnerInfo?.ownerName && !existing.ownerName) {
                        existing.ownerName = verifiedOwnerInfo.ownerName;
                    }
                    if (verifiedOwnerInfo?.ownerEmail && !existing.ownerEmail) {
                        existing.ownerEmail = verifiedOwnerInfo.ownerEmail;
                    }
                    if (candidate.claimedPersonId && !existing.claimedPersonId) {
                        existing.claimedPersonId = candidate.claimedPersonId;
                    }
                    existing.isOwnPerson = existing.isOwnPerson || isOwnPerson;
                    if (!existing.publicEncryptionKey && publicKey) {
                        existing.publicEncryptionKey = publicKey;
                    }
                    if (!existing.address && address) existing.address = address;
                    if (!existing.port && port) existing.port = port;
                    if (!existing.deviceType && mdns?.deviceType) existing.deviceType = mdns.deviceType;
                    if (!existing.platform && (supplyContext?.platform || mdns?.platform)) {
                        existing.platform = (supplyContext?.platform as InstancePlatform | undefined) ?? mdns?.platform;
                    }
                    if (!existing.os && supplyContext?.os) existing.os = supplyContext.os;
                    if (!existing.arch && supplyContext?.arch) existing.arch = supplyContext.arch;
                    if (!existing.deviceModel && supplyContext?.deviceModel) {
                        existing.deviceModel = supplyContext.deviceModel;
                    }
                    if (!existing.app && supplyContext?.app) existing.app = supplyContext.app;
                    if (supplyContext?.deviceName) {
                        existing.name = supplyContext.deviceName;
                    } else if (mdns?.name) {
                        existing.name = mdns.name;
                    }
                    existing.lastObservedAt = Math.max(existing.lastObservedAt, entry.observedAt);
                    existing.isConnected = existing.isConnected || isConnected;
                    continue;
                }

                const name =
                    supplyContext?.deviceName
                    ?? mdns?.name
                    ?? entry.displayName
                    ?? (isOwnPerson ? `My device (${entry.deviceId.slice(0, 8)})` : entry.deviceId.slice(0, 12));

                byDeviceId.set(entry.deviceId, {
                    key: `${candidate.candidateId}:${entry.deviceId}`,
                    deviceId: entry.deviceId,
                    name,
                    sources: [entry.source],
                    binding: effectiveBinding,
                    ...(candidate.claimedPersonId ? {claimedPersonId: candidate.claimedPersonId} : {}),
                    ...(effectiveVerifiedPersonId ? {verifiedPersonId: effectiveVerifiedPersonId} : {}),
                    ...(verifiedOwnerInfo?.ownerName ? {ownerName: verifiedOwnerInfo.ownerName} : {}),
                    ...(verifiedOwnerInfo?.ownerEmail ? {ownerEmail: verifiedOwnerInfo.ownerEmail} : {}),
                    isOwnPerson,
                    ...(publicKey ? {publicEncryptionKey: publicKey} : {}),
                    ...(address ? {address} : {}),
                    ...(port ? {port} : {}),
                    ...(mdns?.deviceType ? {deviceType: mdns.deviceType} : {}),
                    ...((supplyContext?.platform as InstancePlatform | undefined) ?? mdns?.platform
                        ? {platform: (supplyContext?.platform as InstancePlatform | undefined) ?? mdns?.platform}
                        : {}),
                    ...(supplyContext?.os ? {os: supplyContext.os} : {}),
                    ...(supplyContext?.arch ? {arch: supplyContext.arch} : {}),
                    ...(supplyContext?.deviceModel ? {deviceModel: supplyContext.deviceModel} : {}),
                    ...(supplyContext?.app ? {app: supplyContext.app} : {}),
                    transports: entryTransports,
                    services: entryServices,
                    capabilities: [...entry.capabilities],
                    lastObservedAt: entry.observedAt,
                    isConnected
                });
            }
        }

        const devices = Array.from(byDeviceId.values()).sort((a, b) => {
            if (a.isOwnPerson !== b.isOwnPerson) return a.isOwnPerson ? -1 : 1;
            if (a.isConnected !== b.isConnected) return a.isConnected ? -1 : 1;
            if ((a.binding === 'verified') !== (b.binding === 'verified')) {
                return a.binding === 'verified' ? -1 : 1;
            }
            return b.lastObservedAt - a.lastObservedAt;
        });

        return {
            devices,
            diagnostics: {
                localMdnsSupported: this.localMdnsSupported,
                localDiscoveryEnabled: this.localDiscoveryEnabled,
                localDiscoveryActive: Boolean(this.discoveryService?.isRunning()),
                localMdnsUnavailableReason: this.localMdnsUnavailableReason,
                localMdnsError: this.localMdnsError,
                glueStatus: this.glueStatus,
                glueError: this.glueError
            }
        };
    }

    async stop(): Promise<void> {
        this.started = false;
        for (const disconnect of this.disconnects.splice(0)) disconnect();
        if (this.glueClient) {
            const glue = this.glueClient;
            this.glueClient = null;
            await glue.stop();
        }
        if (this.discoveryService) {
            const svc = this.discoveryService;
            this.discoveryService = null;
            await svc.shutdown();
        }
        this.mdnsAdapter = null;
        this.mdnsMetadata.clear();
        this.unified.setSupportedSources([]);
        this.emit();
    }
}
