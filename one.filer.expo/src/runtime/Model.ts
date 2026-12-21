import MultiUser from '@refinio/one.models/lib/models/Authenticator/MultiUser.js';
import ChannelManager from '@refinio/one.models/lib/models/ChannelManager.js';
import TopicModel from '@refinio/one.models/lib/models/Chat/TopicModel.js';
import LeuteModel from '@refinio/one.models/lib/models/Leute/LeuteModel.js';
import ConnectionsModel from '@refinio/one.models/lib/models/ConnectionsModel.js';
import {OEvent} from '@refinio/one.models/lib/misc/OEvent.js';
import {createAccess} from '@refinio/one.core/lib/access.js';
import {
    getInstanceIdHash,
    getInstanceOwnerEmail,
    getInstanceOwnerIdHash
} from '@refinio/one.core/lib/instance.js';
import {
    onChumExactRootImported,
    onChumImportBatch
} from '@refinio/one.core/lib/chum-sync.js';
import type {Instance, Person} from '@refinio/one.core/lib/recipes.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {getOwnedFotosManifestId} from '@refinio/fotos.core/filesystem';
import {getObject, onUnversionedObj} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {getIdObject, onVersionedObj} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {storeArrayBufferAsBlob} from '@refinio/one.core/lib/storage-blob.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type {Signature} from '@refinio/one.models/lib/recipes/SignatureRecipes.js';
import type {AssemblyReleasePlan} from '@refinio/assembly.core';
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
    createStorageFilerFolderCommitter,
    decodeFilerFolderModes,
    FILER_FOLDER_SETTINGS_MODULE,
    FilerFolderFileSystem,
    FilesFileSystem,
    isMissingSharePin,
    registerFilerFolderSettings,
    type FilerFolderModes
} from '@refinio/filer.core';
import type {PendingWriteRecord} from '@refinio/filer.expo';
import {File as ExpoFile} from 'expo-file-system';
import {AppState} from 'react-native';
import {hasCompletedPermissionsOnboarding} from './permissions';
import {
    createFilerBasicExportFilter,
    createFilerBasicImportFilter,
    createFilerChumSyncOptions,
    startFilerShareReceiver
} from '@refinio/filer.expo/share-receiver';
import {
    clearFilerHostStorage,
    hasNativeFilerHost
} from '@refinio/filer.expo/host';
import {
    startFilerCatalogHost,
    type FilerCatalogHost
} from '@refinio/filer.expo/catalog-host';
import {ensureInstanceReverseMaps} from '@refinio/filer.expo/instance-migration';
import {
    MOBILE_CATALOG_NAMESPACE,
    type MobileCatalog
} from '@refinio/filer.expo/surface-projection';
import {
    loadVerifiedClinicalEvidenceRoot,
    parseHealthClinicalViewSelection
} from '@refinio/health.core/clinical-release';
import {CLINICAL_DATA_TYPES} from '@refinio/health.core/recipes/ClinicalEvidenceRecipes.js';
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
    formatInvitationUrl,
    parseInvitationEnvelope,
    type InvitationMode,
    type ParsedInvitationEnvelope
} from './invitation-codec';
import {
    getFilerHistoryDeclarations,
    getFilerRuntimeRecipes,
    getFilerRuntimeReverseMaps,
    getFilerRuntimeReverseMapsForIdObjects
} from './filer-runtime-recipes';
import {
    buildFilerFilesOnlyCatalog,
    type MobileCatalogSources
} from './mobile-catalog-sources';
import {
    MobileFilerReader,
    type MobileFilerNode,
    type MobileFilerRootPrefix
} from './mobile-filer-reader';

const FILES_VERSIONED_TYPES = new Set(['FilerFilesRoot', 'FilerFolder']);
const FILES_UNVERSIONED_TYPES = new Set(['FilerStoredEntry']);

const CONTACTS_VERSIONED_TYPES = new Set(['Profile', 'Someone']);

const CHATS_VERSIONED_TYPES = new Set([
    'GlueShareManifest',
    'Topic',
    'ChannelInfo',
    'Message',
    'MessageInteraction'
]);
const CHATS_UNVERSIONED_TYPES = new Set([
    'GlueTrieSubtreeManifest',
    'ChatMessage',
    'BlobDescriptor',
    'ChatAttachment'
]);

const HEALTH_VERSIONED_TYPES = new Set(['BodyTemperature', 'WbcObservation']);
const HEALTH_UNVERSIONED_TYPES = new Set<string>([
    'Signature',
    'ClinicalDataCertificate',
    'DirectCareEncounterCertificate',
    ...CLINICAL_DATA_TYPES
]);

const FOTOS_VERSIONED_TYPES = new Set([
    'FotosManifest',
    'FotosEntry',
    'FotosMediaVariant',
    'FotosShareIndex',
    'FotosShareCertificate',
    'FotosShareCertificateChain',
    'FotosShareManifest'
]);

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
    public onPathInvalidated = new OEvent<(prefix: MobileFilerRootPrefix) => void>();
    public onStartupStatus = new OEvent<(status: string) => void>();
    public startupStatus = 'Starting ONE Filer runtime...';
    public initialized = false;

    public readonly one: MultiUser;
    public leute: LeuteModel | null = null;
    public channelManager: ChannelManager | null = null;
    public topicModel: TopicModel | null = null;
    public connections: ConnectionsModel | null = null;
    public settingsPlan: SettingsPlan | null = null;
    public devicesPlan: DevicesPlan | null = null;
    public deviceSupply: FilerDeviceContextSupply | null = null;
    public deviceDiscovery: DeviceDiscoveryController | null = null;
    public folderModes: FilerFolderModes | null = null;
    public ownedFiles: FilesFileSystem | null = null;
    public writableFiles: FilerFolderFileSystem | null = null;
    private unsubscribeRemoteFolderSettings: (() => void) | null = null;
    private appStateSubscription: {remove(): void} | null = null;

    private readonly commServerUrl: string;
    private readonly glueApiBase: string;
    private localDeviceDisplayName = Platform.OS === 'ios'
        ? 'ONE Filer iPhone'
        : Platform.OS === 'android'
            ? 'ONE Filer Android'
            : 'ONE Filer';
    private lastDiscoveryEnabled: boolean | null = null;
    private verifiedOwnerInfo = new Map<string, {ownerName?: string; ownerEmail?: string; trusted: boolean}>();
    private managedLocalPersonIds = new Set<string>();
    private observedGlueSubtreeHashes = new Set<string>();
    private evidenceController: GlueIdentityEvidenceController | null = null;
    private assemblyReleases: AssemblyReleasePlan | null = null;
    private catalogWatchStops: Array<() => void> = [];
    private catalogHost: FilerCatalogHost | null = null;
    private readonly filerReader: MobileFilerReader;
    private unsubscribeLeuteSupply: (() => void) | null = null;
    private closeShareReceiver: (() => Promise<void>) | null = null;
    private closeHostProjection: (() => Promise<void>) | null = null;
    private unsubscribeSettings: (() => void) | null = null;
    private initInFlight: Promise<void> | null = null;
    private teardownInFlight: Promise<void> | null = null;
    private logoutInFlight: Promise<void> | null = null;
    private acceptingInvitation = false;
    private pendingGlueEnrollment: GlueEnrollmentReceipt | null = null;

    get ownerId(): string | undefined {
        return getInstanceOwnerIdHash();
    }

    get instanceId(): string | undefined {
        return getInstanceIdHash();
    }

    /** Verified glue.one presence infrastructure authority Person id, if resolved. */
    getAuthorityPersonId(): string | null {
        return this.deviceDiscovery?.getAuthorityPersonId()
            ?? this.evidenceController?.getAuthorityPersonId()
            ?? null;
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
        this.filerReader = new MobileFilerReader(() => this.getMobileFilerSources());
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

    private setStartupStatus(status: string): void {
        this.startupStatus = status;
        this.onStartupStatus.emit(status);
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
            // Upgrade an existing quiescent Instance with any newly added
            // runtime reverse-map definitions (and backfill already-stored
            // objects for those types) before models or CHUM lanes start.
            const migration = await ensureInstanceReverseMaps({
                recipes: getFilerRuntimeRecipes() as never,
                reverseMaps: getFilerRuntimeReverseMaps(),
                reverseMapsForIdObjects: getFilerRuntimeReverseMapsForIdObjects(),
                onProgress: status => this.setStartupStatus(status)
            });
            if (migration.migrated) {
                console.info(
                    `[Filer Migration] Migrated ${migration.migratedObjectTypes.length} object and ${migration.migratedIdTypes.length} ID reverse maps (scanned ${migration.scannedObjects}, backfilled ${migration.backfilledObjects}, wrote ${migration.writtenMaps} maps)`
                );
            }

            this.setStartupStatus('Loading identities and chats...');
            this.ownedFiles = new FilesFileSystem(ownerId);
            await this.ownedFiles.init();
            this.writableFiles = new FilerFolderFileSystem({
                owner: ownerId,
                folderKey: 'default',
                actor: ownerId,
                mountPrefix: '/Files',
                committer: createStorageFilerFolderCommitter()
            });
            await this.writableFiles.init({name: 'Files'});
            await this.migrateOwnedFilesToWritableFolder();
            try {
                const ownedFotosManifestId = await calculateIdHashOfObj({
                    $type$: 'FotosManifest',
                    id: getOwnedFotosManifestId(String(ownerId))
                } as never);
                await createAccess([{
                    id: ownedFotosManifestId,
                    person: [ownerId],
                    hashGroup: [],
                    mode: SET_ACCESS_MODE.ADD
                }]);
            } catch (error) {
                console.warn('[Filer] Failed to grant own FotosManifest access:', error);
            }
            await this.initSettings(instanceId, ownerId);

            const leute = new LeuteModel(this.commServerUrl);
            await leute.init();
            this.leute = leute;

            const channelManager = new ChannelManager(leute);
            await channelManager.init();
            this.channelManager = channelManager;

            const topicModel = new TopicModel(channelManager, leute);
            await topicModel.init();
            this.topicModel = topicModel;

            const resolveLocalIdentities = async (): Promise<SHA256IdHash<Person>[]> => {
                const ids: SHA256IdHash<Person>[] = [ownerId];
                const seen = new Set<string>([String(ownerId)]);
                try {
                    const me = await leute.me();
                    for (const alt of await me.alternateIdentities()) {
                        const key = String(alt);
                        if (key && !seen.has(key)) {
                            seen.add(key);
                            ids.push(alt);
                        }
                    }
                } catch {
                    // Primary owner alone if Someone is not yet ready.
                }
                this.managedLocalPersonIds = seen;
                return ids;
            };
            await resolveLocalIdentities();

            // Install the share receiver before CHUM lanes start importing so
            // both peer Files shares and multi-identity Flexibel/Edda clinical
            // owner-view cuts are verified and accepted on arrival.
            const receiver = await startFilerShareReceiver(ownerId, () => ({
                getPersonName: id => leute.getPersonName(id),
                trust: leute.trust
            }), {
                handlerIdPrefix: 'filer.expo.filer',
                logPrefix: '[Filer Share]',
                getLocalIdentities: resolveLocalIdentities,
                extraSelections: [{
                    id: 'accept-health-clinical-view',
                    pinTypes: [
                        'Signature',
                        'Keys',
                        'ClinicalDataCertificate',
                        'DirectCareEncounterCertificate',
                        ...CLINICAL_DATA_TYPES
                    ],
                    matches: selection => parseHealthClinicalViewSelection(selection.selection) !== undefined,
                    admits: async (verified, localIds) => {
                        const {object, assembly, signingKeys} = verified;
                        if (object.$type$ !== 'GraphReleaseState' && object.$type$ !== 'GraphReleaseSelectionHead') {
                            return false;
                        }
                        const parsed = parseHealthClinicalViewSelection(object.selection);
                        if (!parsed) return false;
                        const audience = String(object.audience);
                        if (!localIds.has(audience)) return false;
                        if (String(object.publisher) !== audience || String(assembly.signer) !== audience) {
                            return false;
                        }
                        if (String(object.source) !== String(parsed.patientId)) {
                            return false;
                        }
                        const keys = await getObject(signingKeys);
                        return keys.$type$ === 'Keys' && String(keys.owner) === audience;
                    },
                    validateRoots: async (selection, roots, onMissing) => {
                        const parsed = parseHealthClinicalViewSelection(selection.selection);
                        if (!parsed) return false;
                        let allValid = true;
                        for (const root of roots) {
                            let missingHash: SHA256Hash | null = null;
                            const reader = async (hash: SHA256Hash) => {
                                try {
                                    return await getObject(hash as never);
                                } catch (error) {
                                    if (isMissingSharePin(error)) {
                                        missingHash = hash;
                                    }
                                    throw error;
                                }
                            };
                            try {
                                await loadVerifiedClinicalEvidenceRoot(
                                    root as SHA256Hash<Signature>,
                                    parsed.patientId,
                                    reader
                                );
                            } catch (error) {
                                if (isMissingSharePin(error)) {
                                    onMissing(missingHash ?? root);
                                    allValid = false;
                                    continue;
                                }
                                throw error;
                            }
                        }
                        return allValid;
                    },
                    onAccepted: () => {
                        this.invalidateFilerPath('/Gesundheit');
                    }
                }]
            });
            this.assemblyReleases = receiver.releases;
            this.closeShareReceiver = () => receiver.close();

            const evidenceController = createGlueIdentityEvidenceController({
                ownerId,
                instanceId,
                trustedAuthorityRootPublicKeys: appConfig.expo.extra.glueAuthorityRootPublicKeys
            });
            this.evidenceController = evidenceController;

            this.setStartupStatus('Starting peer sync...');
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

            this.installCatalogWatchers(ownerId, leute, channelManager);
            this.appStateSubscription?.remove();
            this.appStateSubscription = AppState.addEventListener('change', state => {
                if (state === 'active') {
                    void this.drainNativePendingWrites().catch(error =>
                        console.warn('[Filer] Foreground pending-writes drain failed:', error));
                }
            });

            this.initialized = true;
            this.setStartupStatus('Ready');
            this.onOneModelsReady.emit();

            // Project /Files into the native File Provider strictly in the
            // background so app startup never blocks on SQLite or catalog work.
            if (hasNativeFilerHost(filerHostPlatform)) {
                void this.syncProjectionWithFolderModes();
            }
        } catch (error) {
            await this.teardown();
            throw error;
        }
    }

    private installCatalogWatchers(
        ownerId: SHA256IdHash<Person>,
        leute: LeuteModel,
        channelManager: ChannelManager
    ): void {
        this.clearCatalogWatchers();
        this.managedLocalPersonIds.add(String(ownerId));
        const syncManagedIdentities = () => {
            void leute.me()
                .then(me => me.alternateIdentities())
                .then(alts => {
                    const next = new Set<string>([String(ownerId)]);
                    for (const alt of alts) {
                        if (alt) next.add(String(alt));
                    }
                    this.managedLocalPersonIds = next;
                })
                .catch(() => {
                    this.managedLocalPersonIds.add(String(ownerId));
                });
        };
        syncManagedIdentities();

        const triggerFilesProjectionRefresh = () => {
            if (!this.catalogHost) return;
            void this.catalogHost.refresh().catch(error =>
                console.warn('[Filer] Background /Files projection refresh failed:', error));
        };
        const invalidateRoot = (prefix: MobileFilerRootPrefix) => {
            this.invalidateFilerPath(prefix);
            if (prefix === '/Files') {
                triggerFilesProjectionRefresh();
            }
        };

        this.catalogWatchStops.push(
            leute.onUpdated(() => {
                syncManagedIdentities();
                invalidateRoot('/contacts');
                invalidateRoot('/Bilder');
            }),
            ...(leute.trust ? [
                leute.trust.onTrustedKeysChanged(() => invalidateRoot('/Bilder')),
                leute.trust.onPersonRightsChanged(() => invalidateRoot('/Bilder'))
            ] : []),
            channelManager.onUpdated(() => invalidateRoot('/Chats')),
            onVersionedObj.addListener(result => {
                const obj = result.obj as {$type$?: string; namespace?: string} | undefined;
                const type = obj?.$type$;
                if (!type) return;
                if (type === 'FilerProjectionHead') {
                    // Never re-trigger on our own mobile catalog head writes;
                    // only refresh /Files when accepted peer shares update.
                    if (obj?.namespace !== MOBILE_CATALOG_NAMESPACE) {
                        invalidateRoot('/Files');
                    }
                    return;
                }
                if (FILES_VERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Files');
                } else if (FOTOS_VERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Bilder');
                } else if (CONTACTS_VERSIONED_TYPES.has(type)) {
                    invalidateRoot('/contacts');
                } else if (CHATS_VERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Chats');
                } else if (HEALTH_VERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Gesundheit');
                }
            }),
            onUnversionedObj.addListener(result => {
                const type = (result.obj as {$type$?: string} | undefined)?.$type$;
                if (!type) return;
                if (type === 'GlueTrieSubtreeManifest' && typeof result.hash === 'string') {
                    this.observedGlueSubtreeHashes.add(result.hash);
                }
                if (FILES_UNVERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Files');
                } else if (CHATS_UNVERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Chats');
                } else if (HEALTH_UNVERSIONED_TYPES.has(type)) {
                    invalidateRoot('/Gesundheit');
                }
            }),
            onChumExactRootImported.addListener(event => {
                if (!this.managedLocalPersonIds.has(String(event.localPersonId))) return;
                if (event.root.oneType === 'GlueTrieSubtreeManifest') {
                    this.observedGlueSubtreeHashes.add(String(event.root.hash));
                    invalidateRoot('/Chats');
                } else if (event.root.oneType === 'Signature') {
                    invalidateRoot('/Gesundheit');
                } else if (FOTOS_VERSIONED_TYPES.has(String(event.root.oneType))) {
                    invalidateRoot('/Bilder');
                }
            }),
            onChumImportBatch.addListener(event => {
                if (!this.managedLocalPersonIds.has(String(event.localPersonId))) return;
                const dirty = new Set<MobileFilerRootPrefix>();
                for (const imported of event.batch.imported) {
                    if (imported.kind === 'blob') {
                        dirty.add('/Files');
                        dirty.add('/Bilder');
                        dirty.add('/Chats');
                        continue;
                    }
                    if (imported.type === 'GlueTrieSubtreeManifest') {
                        this.observedGlueSubtreeHashes.add(String(imported.hash));
                        dirty.add('/Chats');
                        continue;
                    }
                    if (FILES_VERSIONED_TYPES.has(imported.type) || FILES_UNVERSIONED_TYPES.has(imported.type)) {
                        dirty.add('/Files');
                    } else if (FOTOS_VERSIONED_TYPES.has(imported.type)) {
                        dirty.add('/Bilder');
                    } else if (CONTACTS_VERSIONED_TYPES.has(imported.type)) {
                        dirty.add('/contacts');
                    } else if (CHATS_VERSIONED_TYPES.has(imported.type) || CHATS_UNVERSIONED_TYPES.has(imported.type)) {
                        dirty.add('/Chats');
                    } else if (HEALTH_VERSIONED_TYPES.has(imported.type) || HEALTH_UNVERSIONED_TYPES.has(imported.type)) {
                        dirty.add('/Gesundheit');
                    }
                }
                for (const prefix of dirty) {
                    invalidateRoot(prefix);
                }
            })
        );
    }

    private clearCatalogWatchers(): void {
        for (const stop of this.catalogWatchStops.splice(0)) {
            try {
                stop();
            } catch {
                // Ignore listener cleanup errors during teardown.
            }
        }
    }

    private getMobileFilerSources(): MobileCatalogSources | null {
        const owner = getInstanceOwnerIdHash() as SHA256IdHash<Person> | undefined;
        if (!owner || !this.leute || !this.ownedFiles) {
            return null;
        }
        return {
            ownerId: owner,
            ownerEmail: getInstanceOwnerEmail()?.trim() || undefined,
            leute: this.leute,
            ownedFiles: this.ownedFiles,
            writableFiles: this.writableFiles,
            topicModel: this.topicModel,
            folderModes: this.folderModes,
            authorityPersonId: this.getAuthorityPersonId(),
            assemblyReleases: this.assemblyReleases,
            observedGlueSubtreeHashes: this.observedGlueSubtreeHashes
        };
    }

    private async buildFilesOnlyCatalog(): Promise<MobileCatalog> {
        const owner = getInstanceOwnerIdHash() as SHA256IdHash<Person> | undefined;
        if (!owner || !this.ownedFiles) {
            return {
                items: [],
                nodes: [],
                nodesByPath: new Map(),
                childrenByPath: new Map(),
                contents: new Map(),
                renderedBytesByPath: new Map(),
                writablePaths: new Set()
            };
        }
        return buildFilerFilesOnlyCatalog({
            ownerId: owner,
            ownedFiles: this.ownedFiles,
            writableFiles: this.writableFiles,
            folderModes: this.folderModes
        });
    }

    private async startCatalogHost(
        owner: SHA256IdHash<Person>,
        instance: SHA256IdHash<Instance>
    ): Promise<void> {
        const host = await startFilerCatalogHost(owner, instance, {
            displayName: await this.resolveDomainDisplayName(),
            keepDomainRegisteredWhenEmpty: true,
            nativePublish: hasNativeFilerHost(filerHostPlatform),
            buildCatalog: () => this.buildFilesOnlyCatalog(),
            applyPendingWrite: write => this.applyNativePendingWrite(write),
            onPendingWritesDrained: () => {
                this.invalidateFilerPath('/Files');
            }
        });
        this.catalogHost = host;
        this.closeHostProjection = async () => {
            if (this.catalogHost === host) {
                this.catalogHost = null;
            }
            await host.close();
        };
    }

    /** Drain any native Apple Files / Android Files writes queued while suspended. */
    async drainNativePendingWrites(): Promise<number> {
        if (!this.catalogHost) return 0;
        return this.catalogHost.drainPendingWrites();
    }

    private folderSyncTail: Promise<void> = Promise.resolve();

    /**
     * Pause the native `/Files` projection while `files` is hidden, and
     * republish it in the background when visible. Serialized so rapid toggles
     * cannot interleave a stop with a restart.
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
            await close();
        } else if (hidden && hasNativeFilerHost(filerHostPlatform)) {
            await removeAllFilerDomains();
        } else if (!hidden && !this.closeHostProjection && this.initialized && this.connections && hasNativeFilerHost(filerHostPlatform)) {
            await this.startCatalogHost(owner, instance);
        } else if (!hidden && this.catalogHost) {
            await this.catalogHost.refresh();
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
        this.unsubscribeRemoteFolderSettings?.();
        this.unsubscribeRemoteFolderSettings = onVersionedObj.addListener(result => {
            const obj = result.obj as {$type$?: string; moduleId?: string} | undefined;
            if (obj?.$type$ !== 'TargetSettings' || obj.moduleId !== FILER_FOLDER_SETTINGS_MODULE) return;
            void this.refreshFolderModes()
                .then(modes => {
                    if (modes) this.onFolderModesChange.emit(modes);
                    return this.syncProjectionWithFolderModes();
                })
                .catch(error => console.warn('[Filer] Remote folder settings reconciliation failed:', error));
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
                const me = await leute.me();
                for (const altPersonId of await me.alternateIdentities()) {
                    const altIdStr = String(altPersonId);
                    if (!altIdStr || nextOwners.has(altIdStr)) continue;
                    let altName: string | undefined;
                    let altEmail: string | undefined;
                    try {
                        const resolved = await leute.getPersonName(altPersonId);
                        if (resolved && resolved !== 'N/A') altName = resolved.trim();
                    } catch {
                        // Best-effort alternate identity display name.
                    }
                    try {
                        const personObj = await getIdObject(altPersonId);
                        if (typeof personObj?.email === 'string' && personObj.email.trim().length > 0) {
                            altEmail = personObj.email.trim();
                        }
                    } catch {
                        // Best-effort alternate identity email.
                    }
                    nextOwners.set(altIdStr, {
                        ...(altName ? {ownerName: altName} : {}),
                        ...(altEmail ? {ownerEmail: altEmail} : {}),
                        trusted: true
                    });
                }
            } catch {
                // Best-effort local Someone identity refresh.
            }
            try {
                const authorityPersonId = this.getAuthorityPersonId();
                const others = await leute.others();
                for (const someone of others) {
                    const personId = await someone.mainIdentity();
                    const idStr = String(personId);
                    if (!idStr || idStr === String(ownerId) || nextOwners.has(idStr)) continue;
                    if (authorityPersonId && idStr === authorityPersonId) continue;
                    let ownerEmail: string | undefined;
                    try {
                        const personObj = await getIdObject(personId);
                        if (typeof personObj?.email === 'string' && personObj.email.trim().length > 0) {
                            ownerEmail = personObj.email.trim();
                        }
                    } catch {
                        // Best-effort contact email.
                    }
                    if (ownerEmail?.toLowerCase() === 'authority@glue.one') continue;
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
                    try {
                        const resolved = await leute.getPersonName(personId);
                        if (resolved && resolved !== 'N/A') ownerName = resolved.trim();
                    } catch {
                        // Best-effort contact name.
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
        const permissionsOnboarded = await hasCompletedPermissionsOnboarding();
        const startLocalDiscoveryNow = discoveryEnabled && permissionsOnboarded;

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
            initialLocalDiscoveryEnabled: startLocalDiscoveryNow,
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

    /** Activate LAN Bonjour discovery after one-time permissions setup completes. */
    async activateLocalNetworkPermission(): Promise<void> {
        const shouldEnable = this.lastDiscoveryEnabled ?? DEFAULT_DEVICE_SETTINGS.discoveryEnabled;
        if (shouldEnable) {
            this.deviceDiscovery?.setLocalDiscoveryEnabled(true);
        }
    }

    async connectDiscoveredDevice(device: DiscoveredDeviceView): Promise<void> {
        if (!this.deviceDiscovery) throw new Error('[Filer] Device discovery is not ready');
        await this.deviceDiscovery.connectDevice(device);
    }

    /**
     * Create a shareable ONE invitation URL carrying canonical owner metadata
     * (`fe`, `fdi`) and primed mode for IoM ("This person") invitations so the
     * receiving device can bootstrap directly without inferring mode or owner.
     */
    async createInvitationUrl(mode: InvitationMode): Promise<string> {
        if (!this.connections) {
            throw new Error('Connections are not ready yet.');
        }
        const ownerId = this.ownerId as SHA256IdHash<Person> | undefined;
        const isIom = mode === 'IoM';
        const created = await this.connections.pairing.createInvitation(
            ownerId,
            undefined,
            {
                mode: isIom ? 'primed' : 'standard',
                identityRelation: isIom ? 'same-person' : 'distinct-person',
                ...(isIom && ownerId ? {boundPersonId: ownerId} : {})
            }
        );
        const ownerEmail = isIom ? getInstanceOwnerEmail()?.trim() || undefined : undefined;
        return formatInvitationUrl(created, mode, {
            ...(ownerEmail ? {ownerEmail} : {}),
            ...(isIom && ownerId ? {ownerPersonId: ownerId} : {})
        });
    }

    /**
     * Accept a pairing or canonical device-enrollment invitation.
     *
     * Accepts an already-parsed `ParsedInvitationEnvelope` (fed forward from
     * the QR scanner or paste input boundary) or a raw URL/JSON string. When a
     * device-enrollment invitation targets a canonical Person identity (such as
     * a Flexibel patient id carried via `deviceEnrollmentPersonId` / `fdi` and
     * `fe`), add that canonical identity to the local `Someone` (`me`) before
     * completing `acceptDeviceEnrollment` bound to that exact identity.
     *
     * When the invitation carries a pinned `expectedRemotePersonPublicKey`
     * (`fpk`), feed it directly to `acceptDeviceEnrollment` so key verification
     * succeeds on the first exchange without reactive `onKeyMismatch` retries.
     */
    async acceptInvitation(input: ParsedInvitationEnvelope | string): Promise<{
        enrolledPersonId?: SHA256IdHash<Person>;
        addedIdentity: boolean;
    }> {
        if (!this.connections || !this.leute) {
            throw new Error('Connections are not ready yet.');
        }
        if (this.acceptingInvitation) {
            throw new Error('An invitation is already being accepted.');
        }
        this.acceptingInvitation = true;
        try {
            const envelope = typeof input === 'string' ? parseInvitationEnvelope(input) : input;
            const ownerId = this.ownerId as SHA256IdHash<Person> | undefined;

            if (!envelope.isDeviceEnrollment) {
                await this.connections.pairing.connectUsingInvitation(envelope.invitation, ownerId);
                return {addedIdentity: false};
            }

            const targetPersonId = envelope.enrollmentPersonId;
            if (!targetPersonId) {
                throw new Error('Device enrollment invitation is missing a canonical Person id.');
            }

            let addedIdentity = false;
            const me = await this.leute.me();
            if (targetPersonId !== ownerId || !me.managesIdentity(targetPersonId)) {
                let canonicalEmail = envelope.email;
                if (!canonicalEmail) {
                    try {
                        const existingPerson = await getIdObject(targetPersonId);
                        if (
                            typeof existingPerson?.email === 'string' &&
                            existingPerson.email.trim().length > 0
                        ) {
                            canonicalEmail = existingPerson.email.trim();
                        }
                    } catch {
                        // Person id object is not yet stored locally.
                    }
                }
                if (!canonicalEmail) {
                    throw new Error(
                        'Device enrollment invitation requires the canonical email (fe) to add this identity to local Someone.'
                    );
                }
                const ensured = await this.leute.ensureCompleteIdentityForMyself(canonicalEmail, {
                    expectedPersonId: targetPersonId,
                    displayName: envelope.displayName
                });
                addedIdentity = ensured.addedToMe;
                this.managedLocalPersonIds.add(String(targetPersonId));
                await this.connections.refreshConnectionRoutes();
            } else if (envelope.email) {
                const expectedFromEmail = await calculateIdHashOfObj({
                    $type$: 'Person',
                    email: envelope.email
                });
                if (expectedFromEmail !== targetPersonId) {
                    throw new Error(
                        `Canonical identity email '${envelope.email}' does not match expected Person id`
                    );
                }
            }

            const pairing = this.connections.pairing;
            if (envelope.expectedRemotePersonPublicKey) {
                await pairing.acceptDeviceEnrollment(envelope.invitation, targetPersonId, {
                    expectedRemotePersonId: targetPersonId,
                    expectedRemotePersonPublicKey: envelope.expectedRemotePersonPublicKey
                });
                return {enrolledPersonId: targetPersonId, addedIdentity};
            }

            // Compatibility path for enrollment URLs that do not yet carry a
            // pinned inviter key (`fpk`): scope key-mismatch authorization to
            // this exact local initiation, token, Person id, and route key.
            const previousHandler = pairing.onKeyMismatch;
            pairing.onKeyMismatch = async (
                remotePersonId,
                message,
                remoteRoutePublicKey,
                remotePersonPublicKey,
                context
            ) => {
                if (
                    context.initiatedLocally &&
                    context.pairingToken === envelope.invitation.token &&
                    remotePersonId === String(targetPersonId) &&
                    remoteRoutePublicKey === envelope.invitation.publicKey
                ) {
                    return true;
                }
                return previousHandler
                    ? previousHandler(
                        remotePersonId,
                        message,
                        remoteRoutePublicKey,
                        remotePersonPublicKey,
                        context
                    )
                    : false;
            };
            try {
                await pairing.acceptDeviceEnrollment(envelope.invitation, targetPersonId);
            } finally {
                pairing.onKeyMismatch = previousHandler;
            }
            return {enrolledPersonId: targetPersonId, addedIdentity};
        } finally {
            this.acceptingInvitation = false;
        }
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

    invalidateFilerPath(prefix?: MobileFilerRootPrefix): void {
        this.filerReader.invalidate(prefix);
        if (prefix) {
            this.onPathInvalidated.emit(prefix);
        } else {
            this.onPathInvalidated.emit('/Files');
            this.onPathInvalidated.emit('/Chats');
            this.onPathInvalidated.emit('/contacts');
            this.onPathInvalidated.emit('/Gesundheit');
        }
    }

    async listDirectory(path: string): Promise<MobileFilerNode[]> {
        return this.filerReader.listDirectory(path);
    }

    async statNode(path: string): Promise<MobileFilerNode | null> {
        return this.filerReader.statNode(path);
    }

    async readFileBytes(path: string): Promise<Uint8Array> {
        return this.filerReader.readFile(path);
    }

    async listOwnedFiles(): Promise<string[]> {
        if (this.writableFiles) {
            try {
                const dir = await this.writableFiles.readDir('/');
                return (dir.children ?? []).filter(name => name !== 'Geteilt').sort((a, b) => a.localeCompare(b));
            } catch {
                // Fall back to legacy ownedFiles below.
            }
        }
        if (!this.ownedFiles) return [];
        try {
            const dir = await this.ownedFiles.readDir('/');
            return (dir.children ?? []).filter(name => name !== 'Geteilt').sort((a, b) => a.localeCompare(b));
        } catch {
            return [];
        }
    }

    private normalizeWritableFilesRelPath(fullPath: string): string {
        const cleaned = fullPath.trim().replace(/\/+$/u, '');
        if (cleaned === '/Files') return '/';
        if (!cleaned.startsWith('/Files/')) {
            throw new Error(`Path is read-only: ${fullPath}`);
        }
        const rel = cleaned.slice('/Files'.length);
        if (rel === '/Geteilt' || rel.startsWith('/Geteilt/')) {
            throw new Error('Shared files under /Files/Geteilt are read-only.');
        }
        const parts = rel.slice(1).split('/');
        if (parts.some(p => !p || p === '.' || p === '..' || p.includes('\\') || p.includes('\0'))) {
            throw new Error(`Invalid file path: ${fullPath}`);
        }
        return rel;
    }

    private async ensureWritableParentDirs(relDirPath: string): Promise<void> {
        if (!this.writableFiles || relDirPath === '/' || !relDirPath) return;
        const parts = relDirPath.slice(1).split('/').filter(Boolean);
        let acc = '';
        for (const part of parts) {
            acc = `${acc}/${part}`;
            try {
                await this.writableFiles.createDir(acc, 0o40755);
            } catch (error) {
                if ((error as {code?: number})?.code !== -17) {
                    throw error;
                }
            }
        }
    }

    private async migrateOwnedFilesToWritableFolder(): Promise<void> {
        if (!this.ownedFiles || !this.writableFiles) return;
        try {
            const legacyEntries = await this.ownedFiles.getEntries();
            if (legacyEntries.length === 0) return;
            const current = await this.writableFiles.readState();
            const missingDirs: string[] = [];
            const missingFiles: Array<{path: string; blob: SHA256Hash<any>}> = [];
            for (const {entry} of legacyEntries) {
                const rel = entry.path.startsWith('/') ? entry.path : `/${entry.path}`;
                if (rel === '/Geteilt' || rel.startsWith('/Geteilt/')) continue;
                if (current.entries.has(rel)) continue;
                if (entry.kind === 'directory') {
                    missingDirs.push(rel);
                } else if (entry.blob) {
                    missingFiles.push({path: rel, blob: entry.blob});
                }
            }
            missingDirs.sort((a, b) => a.length - b.length);
            for (const dir of missingDirs) {
                await this.ensureWritableParentDirs(dir);
            }
            for (const file of missingFiles) {
                const slash = file.path.lastIndexOf('/');
                const dir = slash <= 0 ? '/' : file.path.slice(0, slash);
                const name = file.path.slice(slash + 1);
                await this.ensureWritableParentDirs(dir);
                await this.writableFiles.createFile(dir, file.blob, name, 0o100644);
            }
        } catch (error) {
            console.warn('[Filer] Legacy /Files migration to writable FilerFolder skipped:', error);
        }
    }

    private notifyFilesMutated(): void {
        this.invalidateFilerPath('/Files');
        if (this.catalogHost) {
            void this.catalogHost.refresh().catch(error =>
                console.warn('[Filer] Background /Files projection refresh failed:', error));
        }
    }

    /** Create or overwrite a file at any writable path beneath `/Files`. */
    async writeFile(targetPath: string, content: string | Uint8Array): Promise<void> {
        if (!this.writableFiles) throw new Error('[Filer] Local Files store is not initialized');
        const rel = this.normalizeWritableFilesRelPath(targetPath);
        if (rel === '/') throw new Error('Enter a valid file name.');
        const slash = rel.lastIndexOf('/');
        const parentDir = slash <= 0 ? '/' : rel.slice(0, slash);
        const safeName = rel.slice(slash + 1).trim();
        if (!safeName || safeName === '.' || safeName === '..' || safeName.includes('/') || safeName.includes('\\')) {
            throw new Error('Enter a valid file name without path separators.');
        }
        const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const stored = await storeArrayBufferAsBlob(buffer);
        await this.ensureWritableParentDirs(parentDir);
        await this.writableFiles.createFile(parentDir, stored.hash, safeName, 0o100644);
        this.notifyFilesMutated();
    }

    async importLocalFile(
        fileName: string,
        content: string | Uint8Array,
        directoryPath = '/Files'
    ): Promise<void> {
        const safeName = fileName.trim();
        if (!safeName || safeName.includes('/') || safeName.includes('\\')) {
            throw new Error('Enter a valid file name without path separators.');
        }
        const base = directoryPath.replace(/\/+$/u, '') || '/Files';
        const target = base === '/Files' || base.startsWith('/Files/')
            ? `${base}/${safeName}`
            : `/Files/${safeName}`;
        await this.writeFile(target, content);
    }

    /** Create a new folder inside `/Files` (or any writable subfolder). */
    async createFolder(directoryPath: string, folderName: string): Promise<void> {
        if (!this.writableFiles) throw new Error('[Filer] Local Files store is not initialized');
        const safeName = folderName.trim();
        if (!safeName || safeName === '.' || safeName === '..' || safeName.includes('/') || safeName.includes('\\')) {
            throw new Error('Enter a valid folder name without path separators.');
        }
        const base = directoryPath.replace(/\/+$/u, '') || '/Files';
        const target = base === '/Files' || base.startsWith('/Files/')
            ? `${base}/${safeName}`
            : `/Files/${safeName}`;
        const rel = this.normalizeWritableFilesRelPath(target);
        const parentDir = rel.slice(0, rel.lastIndexOf('/')) || '/';
        await this.ensureWritableParentDirs(parentDir);
        await this.writableFiles.createDir(rel, 0o40755);
        this.notifyFilesMutated();
    }

    /** Rename or move a file or folder inside `/Files`. */
    async renameFilesItem(sourcePath: string, newNameOrDestPath: string): Promise<void> {
        if (!this.writableFiles) throw new Error('[Filer] Local Files store is not initialized');
        const srcRel = this.normalizeWritableFilesRelPath(sourcePath);
        if (srcRel === '/') throw new Error('Cannot rename /Files root.');
        let destFull: string;
        if (newNameOrDestPath.startsWith('/')) {
            destFull = newNameOrDestPath;
        } else {
            const safeName = newNameOrDestPath.trim();
            if (!safeName || safeName === '.' || safeName === '..' || safeName.includes('/') || safeName.includes('\\')) {
                throw new Error('Enter a valid name without path separators.');
            }
            const parentFull = sourcePath.slice(0, sourcePath.lastIndexOf('/')) || '/Files';
            destFull = `${parentFull}/${safeName}`;
        }
        const destRel = this.normalizeWritableFilesRelPath(destFull);
        const destParent = destRel.slice(0, destRel.lastIndexOf('/')) || '/';
        await this.ensureWritableParentDirs(destParent);
        await this.writableFiles.rename(srcRel, destRel);
        this.notifyFilesMutated();
    }

    /** Delete a file or recursively delete a folder inside `/Files`. */
    async deleteFilesItem(targetPath: string): Promise<void> {
        if (!this.writableFiles) throw new Error('[Filer] Local Files store is not initialized');
        const rel = this.normalizeWritableFilesRelPath(targetPath);
        if (rel === '/') throw new Error('Cannot delete /Files root.');
        await this.deleteWritableRelPathRecursive(rel);
        this.notifyFilesMutated();
    }

    private async deleteWritableRelPathRecursive(rel: string): Promise<void> {
        if (!this.writableFiles) return;
        const state = await this.writableFiles.readState();
        const existing = state.entries.get(rel);
        if (!existing) return;
        if (existing.entry.kind === 'file') {
            await this.writableFiles.unlink(rel);
            return;
        }
        const prefix = `${rel}/`;
        const descendants = [...state.entries.values()]
            .filter(({entry}) => entry.path.startsWith(prefix));
        const files = descendants.filter(({entry}) => entry.kind === 'file');
        const dirs = descendants
            .filter(({entry}) => entry.kind === 'directory')
            .sort((a, b) => b.entry.path.length - a.entry.path.length);
        for (const file of files) {
            await this.writableFiles.unlink(file.entry.path);
        }
        for (const dir of dirs) {
            await this.writableFiles.rmdir(dir.entry.path);
        }
        await this.writableFiles.rmdir(rel);
    }

    /** Apply one queued native Apple Files / Android Files write-back entry into ONE storage. */
    async applyNativePendingWrite(write: PendingWriteRecord): Promise<void> {
        if (!this.writableFiles) {
            throw new Error('[Filer] Writable Files store is not initialized');
        }
        const rel = this.normalizeWritableFilesRelPath(write.path);
        if (rel === '/') return;

        switch (write.op) {
            case 'create_dir': {
                const parentDir = rel.slice(0, rel.lastIndexOf('/')) || '/';
                await this.ensureWritableParentDirs(parentDir);
                try {
                    await this.writableFiles.createDir(rel, 0o40755);
                } catch (error) {
                    if ((error as {code?: number})?.code !== -17) throw error;
                }
                return;
            }
            case 'create_file':
            case 'modify_file': {
                let bytes = new Uint8Array(0);
                if (write.stagedFileUri) {
                    const file = new ExpoFile(write.stagedFileUri);
                    bytes = await file.bytes();
                }
                const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
                const stored = await storeArrayBufferAsBlob(buffer);
                const slash = rel.lastIndexOf('/');
                const parentDir = slash <= 0 ? '/' : rel.slice(0, slash);
                const name = rel.slice(slash + 1);
                await this.ensureWritableParentDirs(parentDir);
                await this.writableFiles.createFile(parentDir, stored.hash, name, 0o100644);
                return;
            }
            case 'rename': {
                if (!write.destPath) return;
                const destRel = this.normalizeWritableFilesRelPath(write.destPath);
                const destParent = destRel.slice(0, destRel.lastIndexOf('/')) || '/';
                await this.ensureWritableParentDirs(destParent);
                try {
                    await this.writableFiles.rename(rel, destRel);
                } catch (error) {
                    if ((error as {code?: number})?.code !== -2) throw error;
                }
                return;
            }
            case 'delete': {
                try {
                    await this.deleteWritableRelPathRecursive(rel);
                } catch (error) {
                    if ((error as {code?: number})?.code !== -2) throw error;
                }
                return;
            }
        }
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
        this.clearCatalogWatchers();
        this.filerReader.invalidate();
        this.managedLocalPersonIds.clear();
        this.observedGlueSubtreeHashes.clear();
        this.evidenceController = null;
        this.assemblyReleases = null;
        this.unsubscribeSettings?.();
        this.unsubscribeSettings = null;
        this.unsubscribeRemoteFolderSettings?.();
        this.unsubscribeRemoteFolderSettings = null;
        await this.folderSyncTail;
        this.appStateSubscription?.remove();
        this.appStateSubscription = null;
        this.ownedFiles = null;
        this.writableFiles = null;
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
        if (this.topicModel) {
            const topicModel = this.topicModel;
            this.topicModel = null;
            await topicModel.shutdown();
        }
        if (this.channelManager) {
            const channelManager = this.channelManager;
            this.channelManager = null;
            await channelManager.shutdown();
        }
        if (this.leute) {
            const leute = this.leute;
            this.leute = null;
            await leute.shutdown();
        }
    }
}
