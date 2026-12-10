/**
 * Mobile mDNS/Bonjour discovery adapter for ONE Filer Expo.
 *
 * Uses Apple's Network.framework (`NWBrowser.Descriptor.bonjourWithTXTRecord`)
 * exposed by `@refinio/filer.expo/native` on iOS so DNS-SD TXT records arrive
 * immediately even when Linux/Docker peers have no `.local` A/AAAA record.
 * Falls back to `react-native-zeroconf` on Android or hosts without the
 * FilerExpo Bonjour bridge.
 */

import Zeroconf, {type ZeroconfService} from 'react-native-zeroconf';
import {AppState, NativeModules, type NativeEventSubscription} from 'react-native';
import {
    addBonjourListener,
    hasNativeBonjour,
    restartBonjourScan,
    startBonjourDiscovery,
    stopBonjourDiscovery,
    type BonjourErrorEvent,
    type BonjourRemovedEvent,
    type BonjourResolvedEvent
} from '@refinio/filer.expo/native';
import type {
    LocalDiscoveryProvider,
    LocalPeerInfo
} from '@refinio/connection.core/discovery/DiscoveryService.js';
import {
    parseInstancePlatform,
    type InstancePlatform
} from '@refinio/connection.core/types/instance-platform.js';
import {
    capabilitiesFromTxtRecord,
    normalizeAdvertisedCapabilities,
    resolveAdvertisedQuicVCEndpoint,
    serializeDiscoveryCapabilities
} from '@refinio/connection.core/services/DiscoveryCapabilities.js';
import {
    domainClaimSuppliesFromTxtRecord,
    domainClaimSuppliesToTxtRecord,
    type DomainClaimSupply
} from '@refinio/connection.core/types/domain-claims.js';

const SERVICE_TYPE = 'one-refinio';
const PROTOCOL = 'udp';
const DOMAIN = 'local.';
const DEFAULT_PORT = 49497;
const PEER_EXPIRATION_MS = 60_000;
const CLEANUP_INTERVAL_MS = 10_000;
const HEX_64_RE = /^[0-9a-f]{64}$/i;

function isMeaningfulHex64(value: string | undefined): value is string {
    return !!value && HEX_64_RE.test(value) && !/^0{64}$/i.test(value);
}

function getTxtString(txt: Record<string, unknown>, key: string): string | undefined {
    const value = txt[key];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

export interface MobileMDNSConfig {
    deviceId: string;
    pubKey: string;
    publicSignKey?: string;
    personId?: string;
    email?: string;
    displayName: string;
    platform: InstancePlatform;
    deviceType: string;
    quicvcPort?: number;
    capabilities?: readonly string[];
    domainClaimSupplies?: readonly DomainClaimSupply[];
    webPort?: number;
}

export interface MobileMDNSAdapterDeps {
    hasNativeModule?: () => boolean;
    hasNativeBonjour?: () => Promise<boolean>;
    createZeroconf?: () => Zeroconf;
    addAppStateListener?: (
        listener: (state: string) => void
    ) => NativeEventSubscription | {remove(): void};
    now?: () => number;
    onError?: (message: string) => void;
}

/** Check whether the legacy RNZeroconf bridge is linked in this binary. */
export function isNativeMdnsAvailable(): boolean {
    return Boolean((NativeModules as Record<string, unknown> | undefined)?.RNZeroconf);
}

/** Check whether either FilerExpo NWBrowser Bonjour or RNZeroconf is linked. */
export async function isAnyNativeMdnsAvailable(): Promise<boolean> {
    if (await hasNativeBonjour()) return true;
    return isNativeMdnsAvailable();
}

export class MobileMDNSDiscoveryAdapter implements LocalDiscoveryProvider {
    private backend: 'filer-expo' | 'zeroconf' | null = null;
    private zeroconf: Zeroconf | null = null;
    private bonjourSubs: Array<{remove(): void}> = [];
    private config: MobileMDNSConfig;
    private readonly deps: MobileMDNSAdapterDeps;
    private peers = new Map<string, LocalPeerInfo & {serviceName: string}>();
    private discoveredCallbacks: Array<(peer: LocalPeerInfo) => void> = [];
    private updatedCallbacks: Array<(peer: LocalPeerInfo) => void> = [];
    private lostCallbacks: Array<(peerId: string) => void> = [];
    private cleanupTimer: ReturnType<typeof setInterval> | null = null;
    private listening = false;
    private appStateSubscription: {remove(): void} | null = null;
    private wasListening = false;
    private publishedServiceName: string | null = null;
    private lifecycleTail: Promise<void> = Promise.resolve();
    private lifecycleEpoch = 0;

    constructor(config: MobileMDNSConfig, deps: MobileMDNSAdapterDeps = {}) {
        this.config = config;
        this.deps = deps;
    }

    private enqueueLifecycle(op: () => Promise<void> | void): Promise<void> {
        const next = this.lifecycleTail.then(op);
        this.lifecycleTail = next.catch(error => {
            console.warn('[FilerMDNS] Lifecycle transition failed:', error);
        });
        return next;
    }

    async initialize(): Promise<void> {
        if (this.backend) return;

        // If caller injected a test createZeroconf / hasNativeModule, honor the Zeroconf backend.
        const preferFilerExpo = !this.deps.createZeroconf
            && (this.deps.hasNativeBonjour
                ? await this.deps.hasNativeBonjour()
                : await hasNativeBonjour());

        if (preferFilerExpo) {
            this.backend = 'filer-expo';
            this.bonjourSubs = await Promise.all([
                addBonjourListener<BonjourResolvedEvent>('onBonjourResolved', service => {
                    this.handleResolved(service);
                }),
                addBonjourListener<BonjourRemovedEvent>('onBonjourRemoved', event => {
                    if (event?.name) this.handleRemoved(event.name);
                }),
                addBonjourListener<BonjourErrorEvent>('onBonjourError', event => {
                    const message = event?.message ?? String(event);
                    console.warn('[FilerMDNS] Native Bonjour error:', message);
                    this.deps.onError?.(message);
                })
            ]);
        } else {
            const available = this.deps.hasNativeModule
                ? this.deps.hasNativeModule()
                : isNativeMdnsAvailable();
            if (!available) {
                throw new Error(
                    '[FilerMDNS] Native Bonjour/Zeroconf module is not linked in this build — run pod install and rebuild the native app'
                );
            }

            this.backend = 'zeroconf';
            this.zeroconf = this.deps.createZeroconf ? this.deps.createZeroconf() : new Zeroconf();

            this.zeroconf.on('resolved', (service: ZeroconfService) => {
                this.handleResolved(service);
            });

            this.zeroconf.on('remove', (name: string) => {
                this.handleRemoved(name);
            });

            this.zeroconf.on('error', (err: unknown) => {
                const errStr = String(err);
                if (errStr.includes('-72004')) return;
                if (errStr.includes('-72007')) {
                    console.warn('[FilerMDNS] Service name collision/timeout:', errStr);
                    return;
                }
                console.error('[FilerMDNS] Zeroconf error:', err);
                this.deps.onError?.(errStr);
            });
        }

        const addListener = this.deps.addAppStateListener
            ?? (listener => AppState.addEventListener('change', listener));
        this.appStateSubscription = addListener(state => {
            if (state === 'active' && this.wasListening) {
                this.wasListening = false;
                if (this.backend === 'filer-expo') {
                    void this.enqueueLifecycle(() => restartBonjourScan());
                } else if (this.zeroconf) {
                    this.zeroconf.stop();
                    this.zeroconf.scan(SERVICE_TYPE, PROTOCOL, DOMAIN);
                }
                if (!this.cleanupTimer) {
                    this.cleanupTimer = setInterval(() => this.expireStale(), CLEANUP_INTERVAL_MS);
                }
                this.listening = true;
            } else if (state === 'background' && this.listening) {
                this.wasListening = true;
                if (this.backend === 'zeroconf' && this.zeroconf) {
                    this.zeroconf.stop();
                }
                if (this.cleanupTimer) {
                    clearInterval(this.cleanupTimer);
                    this.cleanupTimer = null;
                }
                this.listening = false;
            }
        });
    }

    async startListening(): Promise<void> {
        if (this.listening) return;
        if (!this.backend) {
            throw new Error('[FilerMDNS] Cannot start before initialize() completes');
        }
        const epoch = ++this.lifecycleEpoch;
        await this.enqueueLifecycle(async () => {
            if (epoch !== this.lifecycleEpoch || this.listening || !this.backend) return;

            const port = this.config.quicvcPort ?? DEFAULT_PORT;
            const serviceName = this.config.deviceId.substring(0, 16);
            this.publishedServiceName = serviceName;

            const txt: Record<string, string> = {
                pubkey: this.config.pubKey,
                deviceId: this.config.deviceId,
                name: this.config.displayName,
                deviceType: this.config.deviceType,
                platform: 'one',
                instancePlatform: this.config.platform,
                capabilities: serializeDiscoveryCapabilities(
                    normalizeAdvertisedCapabilities(this.config.capabilities, {
                        webPort: this.config.webPort
                    })
                )
            };
            if (this.config.publicSignKey) txt.publicSignKey = this.config.publicSignKey;
            if (this.config.personId) txt.personId = this.config.personId;
            if (this.config.email) txt.email = this.config.email;
            if (this.config.webPort) txt.webPort = String(this.config.webPort);
            Object.assign(txt, domainClaimSuppliesToTxtRecord(this.config.domainClaimSupplies));

            if (this.backend === 'filer-expo') {
                await startBonjourDiscovery(
                    SERVICE_TYPE,
                    PROTOCOL,
                    DOMAIN,
                    serviceName,
                    port,
                    txt
                );
                if (epoch !== this.lifecycleEpoch) {
                    await stopBonjourDiscovery();
                    return;
                }
            } else if (this.zeroconf) {
                this.zeroconf.publishService(
                    SERVICE_TYPE,
                    PROTOCOL,
                    DOMAIN,
                    serviceName,
                    port,
                    txt
                );
                this.zeroconf.scan(SERVICE_TYPE, PROTOCOL, DOMAIN);
            }

            if (!this.cleanupTimer) {
                this.cleanupTimer = setInterval(() => this.expireStale(), CLEANUP_INTERVAL_MS);
            }
            this.listening = true;
            this.wasListening = false;
        });
    }

    stopListening(): void {
        const wasActive = this.listening || this.wasListening || this.publishedServiceName !== null;
        this.lifecycleEpoch++;
        this.listening = false;
        this.wasListening = false;
        if (this.cleanupTimer) {
            clearInterval(this.cleanupTimer);
            this.cleanupTimer = null;
        }
        if (!wasActive) return;

        if (this.backend === 'filer-expo') {
            this.publishedServiceName = null;
            void this.enqueueLifecycle(() => stopBonjourDiscovery());
        } else if (this.zeroconf) {
            const serviceName = this.publishedServiceName;
            this.publishedServiceName = null;
            if (serviceName) {
                this.zeroconf.unpublishService(serviceName);
            }
            this.zeroconf.stop();
        }
    }

    /** Restart the Bonjour browser scan to prompt fresh resolutions on LAN. */
    restartScan(): void {
        if (!this.listening) return;
        if (this.backend === 'filer-expo') {
            void this.enqueueLifecycle(() => restartBonjourScan());
        } else if (this.zeroconf) {
            this.zeroconf.stop();
            this.zeroconf.scan(SERVICE_TYPE, PROTOCOL, DOMAIN);
        }
    }

    async scan(_timeout: number): Promise<LocalPeerInfo[]> {
        return Array.from(this.peers.values()).map(({serviceName: _ignored, ...peer}) => peer);
    }

    onPeerDiscovered(callback: (peer: LocalPeerInfo) => void): void {
        this.discoveredCallbacks.push(callback);
    }

    onPeerUpdated(callback: (peer: LocalPeerInfo) => void): void {
        this.updatedCallbacks.push(callback);
    }

    onPeerLost(callback: (peerId: string) => void): void {
        this.lostCallbacks.push(callback);
    }

    async shutdown(): Promise<void> {
        this.stopListening();
        await this.lifecycleTail;

        if (this.appStateSubscription) {
            this.appStateSubscription.remove();
            this.appStateSubscription = null;
        }

        for (const sub of this.bonjourSubs.splice(0)) {
            sub.remove();
        }

        if (this.zeroconf) {
            this.zeroconf.removeDeviceListeners();
            this.zeroconf = null;
        }

        this.backend = null;

        for (const peerId of this.peers.keys()) {
            this.lostCallbacks.forEach(cb => cb(peerId));
        }
        this.peers.clear();
        this.discoveredCallbacks = [];
        this.updatedCallbacks = [];
        this.lostCallbacks = [];
    }

    updateDisplayName(newName: string): void {
        const displayName = newName.trim();
        if (!displayName) {
            throw new Error('[FilerMDNS] Display name must not be empty');
        }
        if (this.config.displayName === displayName) return;
        this.config = {...this.config, displayName};
        if (this.listening) {
            this.stopListening();
            void this.startListening();
        }
    }

    private handleResolved(service: ZeroconfService | BonjourResolvedEvent): void {
        const txt = (service.txt ?? {}) as Record<string, unknown>;
        const deviceId = getTxtString(txt, 'deviceId');
        if (!isMeaningfulHex64(deviceId)) return;
        if (deviceId === this.config.deviceId) return;

        const publicKey = getTxtString(txt, 'pubkey');
        if (!isMeaningfulHex64(publicKey)) return;

        const publicSignKey = getTxtString(txt, 'publicSignKey');
        if (publicSignKey !== undefined && !isMeaningfulHex64(publicSignKey)) return;

        const addresses = service.addresses ?? [];
        const ipv4 =
            addresses.find(addr => !addr.includes(':') && !addr.startsWith('169.254'))
            || addresses.find(addr => !addr.includes(':'))
            || addresses[0]
            || '';
        const observedPort = service.port ?? DEFAULT_PORT;
        const resolvedEndpoint = resolveAdvertisedQuicVCEndpoint(txt, ipv4, observedPort);
        const host = resolvedEndpoint?.host || ipv4 || service.host?.trim() || '';
        const port = resolvedEndpoint?.port || observedPort;
        const formattedAddress = host ? `${host}:${port}` : '';

        const displayName =
            getTxtString(txt, 'name')
            ?? (typeof service.name === 'string' && service.name.trim().length > 0
                ? service.name.trim()
                : undefined);
        if (!displayName) return;

        const capabilities = capabilitiesFromTxtRecord(txt, host || undefined);
        let domainClaimSupplies: DomainClaimSupply[] = [];
        try {
            domainClaimSupplies = domainClaimSuppliesFromTxtRecord(txt);
        } catch (error) {
            console.warn('[FilerMDNS] Ignoring service with invalid domain claim supplies:', service.name, error);
            return;
        }

        const now = this.deps.now ? this.deps.now() : Date.now();
        const serviceName = typeof service.name === 'string'
            ? service.name
            : deviceId.substring(0, 16);
        const existing = this.peers.get(deviceId);

        if (existing) {
            existing.lastSeenAt = now;
            if (formattedAddress) existing.address = formattedAddress;
            existing.name = displayName;
            existing.publicKey = publicKey;
            existing.publicSignKey = publicSignKey;
            existing.email = getTxtString(txt, 'email');
            existing.personId = getTxtString(txt, 'personId');
            existing.deviceType = getTxtString(txt, 'deviceType');
            existing.platform = parseInstancePlatform(txt.instancePlatform);
            existing.capabilities = capabilities;
            existing.domainClaimSupplies =
                domainClaimSupplies.length > 0 ? domainClaimSupplies : undefined;
            existing.serviceName = serviceName;
            const {serviceName: _ignored, ...peer} = existing;
            for (const cb of this.updatedCallbacks) cb(peer);
            return;
        }

        const peer: LocalPeerInfo = {
            id: deviceId,
            name: displayName,
            address: formattedAddress,
            publicKey,
            publicSignKey,
            email: getTxtString(txt, 'email'),
            personId: getTxtString(txt, 'personId'),
            deviceType: getTxtString(txt, 'deviceType'),
            platform: parseInstancePlatform(txt.instancePlatform),
            capabilities,
            domainClaimSupplies: domainClaimSupplies.length > 0 ? domainClaimSupplies : undefined,
            discoveredAt: now,
            lastSeenAt: now
        };

        this.peers.set(deviceId, {...peer, serviceName});
        for (const cb of this.discoveredCallbacks) cb(peer);
    }

    private handleRemoved(name: string): void {
        for (const [deviceId, peer] of this.peers) {
            if (
                peer.serviceName === name
                || deviceId === name
                || deviceId.substring(0, 16) === name
            ) {
                this.peers.delete(deviceId);
                for (const cb of this.lostCallbacks) cb(deviceId);
                return;
            }
        }
    }

    private expireStale(): void {
        const now = this.deps.now ? this.deps.now() : Date.now();
        const expired: string[] = [];
        for (const [deviceId, peer] of this.peers) {
            if (now - peer.lastSeenAt > PEER_EXPIRATION_MS) {
                expired.push(deviceId);
            }
        }
        for (const deviceId of expired) {
            this.peers.delete(deviceId);
            for (const cb of this.lostCallbacks) cb(deviceId);
        }
    }
}
