import MultiUser from '@refinio/one.models/lib/models/Authenticator/MultiUser.js';
import LeuteModel from '@refinio/one.models/lib/models/Leute/LeuteModel.js';
import ConnectionsModel from '@refinio/one.models/lib/models/ConnectionsModel.js';
import {OEvent} from '@refinio/one.models/lib/misc/OEvent.js';
import {
    getInstanceIdHash,
    getInstanceOwnerEmail,
    getInstanceOwnerIdHash
} from '@refinio/one.core/lib/instance.js';
import type {Instance, Person} from '@refinio/one.core/lib/recipes.js';
import {getIdObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    DEVICE_SUPPLY_DOMAIN,
    formatRuntimeOsLabel,
    splitTransportsAndPlans
} from '@refinio/matching.core';
import {createLocalDevicesPlan} from '@refinio/device.core/lib/plans/createLocalDevicesPlan.js';
import type {DevicesPlan} from '@refinio/device.core/lib/plans/DevicesPlan.js';
import {
    InstanceSettingsStorage,
    SettingsPlan,
    registerBuiltInSettings
} from '@refinio/settings.core';
import {DEFAULT_DEVICE_SETTINGS, registerDeviceSettings} from '@refinio/settings.devices';
import {
    decodeFilerFolderModes,
    FILER_FOLDER_SETTINGS_MODULE,
    registerFilerFolderSettings,
    type FilerFolderModes
} from '@refinio/filer.core';
import {
    createFilerBasicExportFilter,
    createFilerBasicImportFilter,
    createFilerChumSyncOptions,
    startFilerShareReceiver
} from '@refinio/filer.expo/share-receiver';
import {
    clearFilerHostStorage,
    hasNativeFilerHost,
    startFilerHostProjection
} from '@refinio/filer.expo/host';
import {removeAllFilerDomains} from '@refinio/filer.expo/native';
import {
    glueEnrollmentInstanceKeyPairs,
    installMobileGlueEnrollment,
    type GlueEnrollmentReceipt
} from '@glueone/auth.core/mobile';
import {Platform} from 'react-native';
import appConfig from '../../app.json';
import {
    DeviceDiscoveryController,
    type DiscoveredDeviceView
} from './device-discovery';
import {FilerDeviceContextSupply} from './device-context-supply';
import {
    createGlueIdentityEvidenceController,
    type GlueIdentityEvidenceController
} from './glue-presence-client';
import {filerHostPlatform} from './filer-platform';
import {
    getFilerHistoryDeclarations,
    getFilerRuntimeRecipes,
    getFilerRuntimeReverseMaps,
    getFilerRuntimeReverseMapsForIdObjects
} from './filer-runtime-recipes';

const COMM_SERVER_URL_DEFAULT = 'wss://api.glue.one/comm';
const GLUE_API_BASE_DEFAULT = 'https://api.glue.one';

export interface FilerModelOptions {
    storageDirectory: string;
    commServerUrl?: string;
    glueApiBase?: string;
}

/**
 * ONE Filer mobile runtime: auth, relay pairing, share intake and owned-head
 * projection into the App Group File Provider catalog.
 */
export default class Model {
    public onOneModelsReady = new OEvent<() => void>();
    public onFolderModesChange = new OEvent<(modes: FilerFolderModes) => void>();
    public initialized = false;

    public readonly one: MultiUser;
    public leute: LeuteModel | null = null;
    public connections: ConnectionsModel | null = null;
    public settingsPlan: SettingsPlan | null = null;
    public devicesPlan: DevicesPlan | null = null;
    public deviceSupply: FilerDeviceContextSupply | null = null;
    public deviceDiscovery: DeviceDiscoveryController | null = null;
    public folderModes: FilerFolderModes | null = null;

    private readonly commServerUrl: string;
    private readonly glueApiBase: string;
    private localDeviceDisplayName = Platform.OS === 'ios'
        ? 'ONE Filer iPhone'
        : Platform.OS === 'android'
            ? 'ONE Filer Android'
            : 'ONE Filer';
    private lastDiscoveryEnabled: boolean | null = null;
    private verifiedOwnerInfo = new Map<string, {ownerName?: string; ownerEmail?: string; trusted: boolean}>();
    private unsubscribeLeuteSupply: (() => void) | null = null;
    private closeShareReceiver: (() => Promise<void>) | null = null;
    private closeHostProjection: (() => Promise<void>) | null = null;
    private unsubscribeSettings: (() => void) | null = null;
    private initInFlight: Promise<void> | null = null;
    private teardownInFlight: Promise<void> | null = null;
    private logoutInFlight: Promise<void> | null = null;
    private pendingGlueEnrollment: GlueEnrollmentReceipt | null = null;

    get ownerId(): string | undefined {
        return getInstanceOwnerIdHash();
    }

    get instanceId(): string | undefined {
        return getInstanceIdHash();
    }

    constructor(options: FilerModelOptions) {
        this.commServerUrl = options.commServerUrl ?? COMM_SERVER_URL_DEFAULT;
        this.glueApiBase = options.glueApiBase ?? GLUE_API_BASE_DEFAULT;
        this.one = new MultiUser({
            directory: options.storageDirectory,
            recipes: getFilerRuntimeRecipes() as never,
            reverseMaps: getFilerRuntimeReverseMaps() as never,
            reverseMapsForIdObjects: getFilerRuntimeReverseMapsForIdObjects() as never,
            objectHistoryDeclarations: getFilerHistoryDeclarations() as never,
            storageInitTimeout: 20000
        });
        this.one.onLogin(() => this.init());
        this.one.onLogout(() => this.teardown());
    }

    private async initAfterAuth(): Promise<void> {
        try {
            await this.init();
        } catch (error) {
            if (
                typeof this.one.logout === 'function'
                && this.one.authState?.currentState === 'logged_in'
            ) {
                await this.one.logout().catch(() => {});
            }
            throw error;
        }
    }

    async loginOrRegister(email: string, secret: string, instanceName: string): Promise<void> {
        await this.one.loginOrRegister(email, secret, instanceName);
        // Surface post-login startup failures on the login screen even when a
        // custom authenticator stub does not invoke onLogin. init() is idempotent.
        await this.initAfterAuth();
    }

    async login(email: string, secret: string, instanceName: string): Promise<void> {
        await this.one.login(email, secret, instanceName);
        await this.initAfterAuth();
    }

    async loginWithGlueEnrollment(receipt: GlueEnrollmentReceipt): Promise<void> {
        glueEnrollmentInstanceKeyPairs(receipt);
        this.pendingGlueEnrollment = receipt;
        try {
            await this.one.registerWithIdentityKeys(receipt.keys, receipt.creds);
            await this.initAfterAuth();
        } finally {
            this.pendingGlueEnrollment = null;
        }
    }

    /** Tear down dependent models cleanly before closing the ONE instance. */
    async logout(): Promise<void> {
        if (this.logoutInFlight) return this.logoutInFlight;
        this.logoutInFlight = (async () => {
            await this.teardown();
            await this.one.logout();
        })().finally(() => {
            this.logoutInFlight = null;
        });
        return this.logoutInFlight;
    }

    /** Erase local ONE state, the host projection catalog and storage. */
    async reset(): Promise<void> {
        await this.teardown();
        // Close and erase the open instance before removing its directories;
        // the onLogout listener re-enters teardown(), which is a null-guarded
        // no-op once the first pass has run.
        await this.one.logoutAndErase();
        if (hasNativeFilerHost(filerHostPlatform)) {
            await clearFilerHostStorage(filerHostPlatform);
        }
    }

    async init(): Promise<void> {
        if (this.logoutInFlight) await this.logoutInFlight;
        if (this.teardownInFlight) await this.teardownInFlight;
        if (this.initialized) return;
        if (this.initInFlight) return this.initInFlight;
        this.initInFlight = this.initInner().finally(() => {
            this.initInFlight = null;
        });
        return this.initInFlight;
    }

    private async initInner(): Promise<void> {
        const owner = getInstanceOwnerIdHash();
        const instance = getInstanceIdHash();
        if (!owner || !instance) {
            throw new Error('[Filer] Login must complete before init');
        }
        const ownerId = owner as SHA256IdHash<Person>;
        const instanceId = instance as SHA256IdHash<Instance>;

        // A partial startup must not leak the Leute stack or receiver
        // listeners: tear down and let the next login retry from clean state.
        try {
            await this.initSettings(instanceId, ownerId);

            const leute = new LeuteModel(this.commServerUrl);
            await leute.init();
            this.leute = leute;

            // Install the share receiver before CHUM lanes start importing.
            const receiver = await startFilerShareReceiver(ownerId, () => ({
                getPersonName: id => leute.getPersonName(id),
                trust: leute.trust
            }), {handlerIdPrefix: 'filer.expo.filer', logPrefix: '[Filer Share]'});
            this.closeShareReceiver = () => receiver.close();

            const evidenceController = createGlueIdentityEvidenceController({
                ownerId,
                instanceId,
                trustedAuthorityRootPublicKeys: appConfig.expo.extra.glueAuthorityRootPublicKeys
            });

            const connections = new ConnectionsModel(leute, {
                commServerUrl: this.commServerUrl,
                publicCommServerUrl: this.commServerUrl,
                acceptUnknownInstances: true,
                acceptUnknownPersons: false,
                allowPairing: true,
                allowDebugRequests: false,
                chumSyncOptions: createFilerChumSyncOptions(),
                importFilter: createFilerBasicImportFilter(),
                objectFilter: createFilerBasicExportFilter(),
                identityEvidenceExchange: evidenceController.identityEvidenceExchange,
                authorizeKnownPersonKeys: evidenceController.authorizeKnownPersonKeys
            });
            await connections.init();
            this.connections = connections;
            await receiver.refresh();

            await this.initDevicesAndDiscovery(
                instanceId,
                ownerId,
                leute,
                connections,
                evidenceController
            );

            // A persisted `hidden` mode must not flash the domain: skip the
            // initial publish and let the visibility sync own the projection.
            if (this.folderModes?.files !== 'hidden') {
                this.closeHostProjection = await startFilerHostProjection(ownerId, instanceId, {
                    displayName: await this.resolveDomainDisplayName(),
                    keepDomainRegisteredWhenEmpty: true
                });
            } else if (hasNativeFilerHost(filerHostPlatform)) {
                await removeAllFilerDomains();
            }

            this.initialized = true;
            this.onOneModelsReady.emit();
            await this.syncProjectionWithFolderModes();
        } catch (error) {
            await this.teardown();
            throw error;
        }
    }

    private folderSyncTail: Promise<void> = Promise.resolve();

    /**
     * Pause the Files projection (leaving the registered domain empty) while
     * `files` is hidden, and republish it when visible again. Serialized so
     * rapid toggles cannot interleave a stop with a restart.
     */
    private syncProjectionWithFolderModes(): Promise<void> {
        const run = this.folderSyncTail.then(() => this.applyFolderVisibility());
        this.folderSyncTail = run.catch(error =>
            console.error('[Filer] Folder visibility sync failed:', error));
        return run;
    }

    private async applyFolderVisibility(): Promise<void> {
        const owner = getInstanceOwnerIdHash() as SHA256IdHash<Person> | undefined;
        const instance = getInstanceIdHash() as SHA256IdHash<Instance> | undefined;
        if (!owner || !instance) return;
        const hidden = this.folderModes?.files === 'hidden';
        if (hidden && this.closeHostProjection) {
            const close = this.closeHostProjection;
            this.closeHostProjection = null;
            // close() unregisters the domain; resuming starts a fresh
            // publisher that republishes the current head.
            await close();
        } else if (!hidden && !this.closeHostProjection && this.initialized && this.connections) {
            this.closeHostProjection = await startFilerHostProjection(owner, instance, {
                displayName: await this.resolveDomainDisplayName(),
                keepDomainRegisteredWhenEmpty: true
            });
        }
    }

    private async resolveDomainDisplayName(): Promise<string> {
        const sanitize = (value: unknown): string | null => {
            if (typeof value !== 'string') return null;
            const trimmed = value.trim();
            if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
            return trimmed;
        };
        if (this.settingsPlan) {
            try {
                const {values} = await this.settingsPlan.getSection({moduleId: 'glue'});
                const glueName = sanitize(values?.displayName);
                if (glueName) return glueName;
            } catch {
                // Fall through to owner email when glue settings are absent.
            }
        }
        return sanitize(getInstanceOwnerEmail()) ?? 'ONE Filer';
    }

    private async initSettings(
        instanceId: SHA256IdHash<Instance>,
        ownerId: SHA256IdHash<Person>
    ): Promise<void> {
        registerBuiltInSettings();
        registerDeviceSettings();
        registerFilerFolderSettings();
        const storage = new InstanceSettingsStorage({
            instanceIdHash: instanceId,
            ownerPersonIdHash: ownerId
        });
        const plan = new SettingsPlan(storage);
        if (this.pendingGlueEnrollment) {
            await installMobileGlueEnrollment(this.pendingGlueEnrollment, plan, {
                trustedAuthorityRootPublicKeys: appConfig.expo.extra.glueAuthorityRootPublicKeys
            });
        }
        this.settingsPlan = plan;
        await this.refreshFolderModes();
        // Tabs mount after init completes, but emit anyway so late subscribers
        // and same-instance re-logins never observe stale modes.
        if (this.folderModes) this.onFolderModesChange.emit(this.folderModes);
        this.unsubscribeSettings?.();
        this.unsubscribeSettings = plan.subscribe(settings => {
            const deviceSection = (settings as Record<string, Record<string, unknown> | undefined>)?.device;
            if (typeof deviceSection?.discoveryEnabled === 'boolean'
                && deviceSection.discoveryEnabled !== this.lastDiscoveryEnabled) {
                this.lastDiscoveryEnabled = deviceSection.discoveryEnabled;
                this.deviceDiscovery?.setLocalDiscoveryEnabled(deviceSection.discoveryEnabled);
            }
            const section = settings?.[FILER_FOLDER_SETTINGS_MODULE];
            if (!section) return;
            try {
                const modes = decodeFilerFolderModes(section);
                this.folderModes = modes;
                this.onFolderModesChange.emit(modes);
                void this.syncProjectionWithFolderModes();
            } catch (error) {
                console.warn('[Filer] Ignoring invalid folder modes:', error);
            }
        });
    }

    private async initDevicesAndDiscovery(
        instanceId: SHA256IdHash<Instance>,
        ownerId: SHA256IdHash<Person>,
        leute: LeuteModel,
        connections: ConnectionsModel,
        evidenceController: GlueIdentityEvidenceController
    ): Promise<void> {
        const osVersion = Platform.Version != null ? String(Platform.Version) : undefined;
        const platformConstants = (Platform as {constants?: Record<string, unknown>}).constants;
        const iosIdiom = typeof platformConstants?.interfaceIdiom === 'string'
            ? platformConstants.interfaceIdiom.toLowerCase()
            : undefined;
        const androidModel = typeof platformConstants?.Model === 'string' && platformConstants.Model.trim().length > 0
            ? platformConstants.Model.trim()
            : undefined;
        const osName = Platform.OS === 'ios' && iosIdiom === 'pad' ? 'ipados' : Platform.OS;
        const osLabel = formatRuntimeOsLabel({os: osName, osVersion});
        const deviceModel = Platform.OS === 'ios'
            ? (iosIdiom === 'pad' ? 'iPad' : 'iPhone')
            : Platform.OS === 'android'
                ? (androidModel ?? 'Android')
                : undefined;
        const defaultName = Platform.OS === 'ios'
            ? (iosIdiom === 'pad' ? 'ONE Filer iPad' : 'ONE Filer iPhone')
            : Platform.OS === 'android'
                ? (androidModel ? `ONE Filer (${androidModel})` : 'ONE Filer Android')
                : 'ONE Filer';
        const platform = Platform.OS === 'ios' ? 'ios' : 'expo';

        const deviceSupply = new FilerDeviceContextSupply(ownerId, instanceId);
        this.deviceSupply = deviceSupply;

        const devicesPlan = await createLocalDevicesPlan({
            displayName: defaultName,
            platform,
            getCurrentDeviceContext: () => ({
                ...(osLabel ? {os: osLabel} : {}),
                ...(deviceModel ? {deviceModel} : {}),
                app: 'ONE Filer'
            }),
            onDeviceRenamed: async ({isCurrentDevice, displayName}) => {
                if (!isCurrentDevice) return;
                this.localDeviceDisplayName = displayName;
                this.deviceDiscovery?.updateDisplayName(displayName);
                await deviceSupply.updateLocalDeviceName(displayName);
            }
        });
        devicesPlan.setConnectionSource({
            list: () => connections.connectionsInfo().map(info => {
                const remoteInstanceId = String(info.remoteInstanceId);
                const remotePersonId = info.remotePersonId ? String(info.remotePersonId) : undefined;
                if (remoteInstanceId && remotePersonId) {
                    void deviceSupply.seedSuppliesForInstance(remoteInstanceId, [remotePersonId]);
                }
                const matched = deviceSupply.getMatchedContext(remoteInstanceId, remotePersonId);
                const split = splitTransportsAndPlans([
                    'commserver-relay',
                    ...(matched?.transports ?? []),
                    ...(matched?.supportedPlans ?? [])
                ]);
                return {
                    instanceId: remoteInstanceId,
                    connected: info.isConnected,
                    ...(matched?.deviceName ? {deviceName: matched.deviceName} : {}),
                    ...(matched?.os ? {os: matched.os} : {}),
                    ...(matched?.arch ? {arch: matched.arch} : {}),
                    ...(matched?.deviceModel ? {deviceModel: matched.deviceModel} : {}),
                    ...(matched?.app ? {app: matched.app} : {}),
                    transports: split.transports.length > 0 ? split.transports : ['commserver-relay'],
                    ...(split.plans.length > 0 ? {capabilities: split.plans} : {})
                };
            }),
            subscribe: listener => {
                const offConn = connections.onConnectionsChange(() => listener());
                const offSupply = deviceSupply.subscribe(() => listener());
                return () => {
                    offConn();
                    offSupply();
                };
            }
        });
        this.devicesPlan = devicesPlan;

        const existingDevices = await devicesPlan.listDevices();
        const currentDevice = existingDevices.find(entry => entry.isCurrentDevice);
        this.localDeviceDisplayName = currentDevice?.name?.trim() || defaultName;

        const refreshTrustedOwnersAndGrants = async () => {
            const trustedPeerIds: SHA256IdHash<Person>[] = [];
            const nextOwners = new Map<string, {ownerName?: string; ownerEmail?: string; trusted: boolean}>();
            const ownEmail = getInstanceOwnerEmail()?.trim() || undefined;
            let ownName: string | undefined;
            try {
                const resolved = await leute.getPersonName(ownerId);
                if (resolved && resolved !== 'N/A') ownName = resolved.trim();
            } catch {
                // Best-effort owner display name.
            }
            nextOwners.set(String(ownerId), {
                ...(ownName ? {ownerName: ownName} : {}),
                ...(ownEmail ? {ownerEmail: ownEmail} : {}),
                trusted: true
            });
            try {
                const others = await leute.others();
                for (const someone of others) {
                    const personId = await someone.mainIdentity();
                    const idStr = String(personId);
                    if (!idStr || idStr === String(ownerId)) continue;
                    let trusted = false;
                    try {
                        const keys = await leute.trust.getTrustedKeysForPerson(personId);
                        trusted = keys.length > 0;
                    } catch {
                        trusted = false;
                    }
                    if (!trusted) continue;
                    trustedPeerIds.push(personId);
                    let ownerName: string | undefined;
                    let ownerEmail: string | undefined;
                    try {
                        const resolved = await leute.getPersonName(personId);
                        if (resolved && resolved !== 'N/A') ownerName = resolved.trim();
                    } catch {
                        // Best-effort contact name.
                    }
                    try {
                        const personObj = await getIdObject(personId);
                        if (typeof personObj?.email === 'string' && personObj.email.trim().length > 0) {
                            ownerEmail = personObj.email.trim();
                        }
                    } catch {
                        // Best-effort contact email.
                    }
                    nextOwners.set(idStr, {
                        ...(ownerName ? {ownerName} : {}),
                        ...(ownerEmail ? {ownerEmail} : {}),
                        trusted: true
                    });
                }
            } catch {
                // Best-effort contact list refresh.
            }
            this.verifiedOwnerInfo = nextOwners;
            await deviceSupply.grantAccessToPeers(trustedPeerIds);
        };

        try {
            await deviceSupply.publishLocalSupply({
                domain: DEVICE_SUPPLY_DOMAIN,
                runtimeKind: 'one.filer.expo',
                platform,
                deviceName: this.localDeviceDisplayName,
                os: Platform.OS,
                ...(osVersion ? {osVersion} : {}),
                ...(osLabel ? {osLabel} : {}),
                ...(deviceModel ? {deviceModel} : {}),
                app: 'ONE Filer',
                transports: ['commserver-relay'],
                supportedPlans: ['filer', 'devices'],
                capabilityKeywords: ['cap:files']
            });
            await refreshTrustedOwnersAndGrants();
        } catch (error) {
            console.warn('[Filer] Failed to publish local device-supply RuntimeSupply:', error);
        }
        this.unsubscribeLeuteSupply?.();
        this.unsubscribeLeuteSupply = leute.onUpdated(() => {
            void refreshTrustedOwnersAndGrants().catch(error =>
                console.warn('[Filer] Failed to refresh trusted owner supply grants:', error));
        });

        let discoveryEnabled = DEFAULT_DEVICE_SETTINGS.discoveryEnabled;
        let glueServerUrl = this.glueApiBase;
        if (this.settingsPlan) {
            try {
                const deviceSection = await this.settingsPlan.getSection({moduleId: 'device'});
                if (typeof deviceSection.values?.discoveryEnabled === 'boolean') {
                    discoveryEnabled = deviceSection.values.discoveryEnabled;
                }
            } catch {
                // Fall back to canonical default when section has not been saved yet.
            }
            try {
                const glueSection = await this.settingsPlan.getSection({moduleId: 'glue'});
                const configuredUrl = glueSection.values?.serverUrl;
                if (typeof configuredUrl === 'string' && configuredUrl.trim().length > 0) {
                    glueServerUrl = configuredUrl.trim();
                }
            } catch {
                // Use default glueApiBase when glue section has no explicit override.
            }
        }
        this.lastDiscoveryEnabled = discoveryEnabled;

        const email = getInstanceOwnerEmail();
        const discovery = new DeviceDiscoveryController({
            ownerId,
            instanceId,
            ...(email ? {email} : {}),
            displayName: () => this.localDeviceDisplayName,
            platform,
            deviceType: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'mobile',
            commServerUrl: this.commServerUrl,
            glueApiBase: glueServerUrl,
            trustedAuthorityRootPublicKeys: appConfig.expo.extra.glueAuthorityRootPublicKeys,
            initialLocalDiscoveryEnabled: discoveryEnabled,
            leute,
            connections,
            evidenceController,
            getMatchedSupply: (remoteInstanceId, supplierPersonId) =>
                deviceSupply.getMatchedContext(remoteInstanceId, supplierPersonId),
            onSupplyChanged: listener => deviceSupply.subscribe(listener),
            getVerifiedOwnerInfo: personId => {
                const info = this.verifiedOwnerInfo.get(personId);
                return info?.trusted ? {ownerName: info.ownerName, ownerEmail: info.ownerEmail} : undefined;
            },
            onVerifiedInstanceObserved: (remoteInstanceId, personId) => {
                void deviceSupply.seedSuppliesForInstance(remoteInstanceId, [personId]);
            }
        });
        this.deviceDiscovery = discovery;
        await discovery.start();
    }

    async setLocalDiscoveryEnabled(enabled: boolean): Promise<void> {
        if (!this.settingsPlan) throw new Error('[Filer] Settings are not ready');
        await this.settingsPlan.updateSection({
            moduleId: 'device',
            values: {discoveryEnabled: enabled}
        });
    }

    async connectDiscoveredDevice(device: DiscoveredDeviceView): Promise<void> {
        if (!this.deviceDiscovery) throw new Error('[Filer] Device discovery is not ready');
        await this.deviceDiscovery.connectDevice(device);
    }

    async refreshFolderModes(): Promise<FilerFolderModes | null> {
        if (!this.settingsPlan) return null;
        const response = await this.settingsPlan.getSection({
            moduleId: FILER_FOLDER_SETTINGS_MODULE
        });
        const modes = decodeFilerFolderModes(response.values);
        this.folderModes = modes;
        return modes;
    }

    async setFolderMode(
        folder: keyof FilerFolderModes,
        mode: FilerFolderModes[keyof FilerFolderModes]
    ): Promise<void> {
        if (!this.settingsPlan) throw new Error('[Filer] Settings are not ready');
        await this.settingsPlan.updateSection({
            moduleId: FILER_FOLDER_SETTINGS_MODULE,
            values: {[folder]: mode}
        });
        await this.refreshFolderModes();
        await this.syncProjectionWithFolderModes();
    }

    private async teardown(): Promise<void> {
        if (this.teardownInFlight) return this.teardownInFlight;
        this.teardownInFlight = this.teardownInner().finally(() => {
            this.teardownInFlight = null;
        });
        return this.teardownInFlight;
    }

    private async teardownInner(): Promise<void> {
        // Prevent queued visibility work from starting another publisher, and
        // wait for any publisher already starting before taking its close hook.
        this.initialized = false;
        this.unsubscribeSettings?.();
        this.unsubscribeSettings = null;
        await this.folderSyncTail;
        this.unsubscribeLeuteSupply?.();
        this.unsubscribeLeuteSupply = null;
        this.verifiedOwnerInfo.clear();
        this.settingsPlan = null;
        this.devicesPlan = null;
        this.deviceSupply?.shutdown();
        this.deviceSupply = null;
        this.lastDiscoveryEnabled = null;
        this.folderModes = null;
        if (this.deviceDiscovery) {
            const discovery = this.deviceDiscovery;
            this.deviceDiscovery = null;
            await discovery.stop();
        }
        if (this.closeShareReceiver) {
            const close = this.closeShareReceiver;
            this.closeShareReceiver = null;
            await close();
        }
        if (this.closeHostProjection) {
            const close = this.closeHostProjection;
            this.closeHostProjection = null;
            await close();
        }
        if (this.connections) {
            const connections = this.connections;
            this.connections = null;
            await connections.shutdown();
        }
        if (this.leute) {
            const leute = this.leute;
            this.leute = null;
            await leute.shutdown();
        }
    }
}
