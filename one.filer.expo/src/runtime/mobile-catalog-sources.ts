/**
 * Feed-forward entity loaders for the unified mobile Filer catalog.
 *
 * Reads canonical ONE.core objects (owned FilesFileSystem, accepted peer
 * shares, LeuteModel contacts, TopicModel chats, synced glue.one feeds via
 * GlueTrieSubtreeManifest + GlueShareManifest, and verified Flexibel/Edda
 * clinical evidence) and projects them through the shared datatype surfaces
 * (`ContactSurface`, `ChatTopicSurface`, `createHealthFilerProjection`) into
 * one deterministic `MobileCatalog`.
 */

import {
    getGlueShareManifestId,
    LEGACY_GLUE_SHARE_MANIFEST_ID,
    type GlueShareManifest
} from '@glueone/glue.core/recipes/GlueContentRecipes.js';
import type {GlueTrieSubtreeManifest} from '@glueone/glue.core/recipes/GlueFeedSubtreeRecipes.js';
import type {AssemblyReleasePlan} from '@refinio/assembly.core';
import {ChatTopicSurface} from '@refinio/chat.surface';
import type {
    ChatSurfaceAttachment,
    ChatSurfaceMessage,
    ChatSurfaceParticipant,
    ChatTopicSurfaceEntity
} from '@refinio/chat.surface/surface-types';
import {ContactSurface} from '@refinio/contact.core/contact-surface';
import type {ContactSurfaceEntity} from '@refinio/contact.core/surface-types';
import {
    FILER_WORKING_SET,
    FilerSnapshotStore,
    FilesFileSystem,
    loadProjectionHeadSnapshot,
    SHARES_PROJECTION_NAMESPACE,
    type FilerFolderFileSystem,
    type FilerFolderModes
} from '@refinio/filer.core';
import {
    buildMobileCatalog,
    guessMimeTypeFromFilename,
    type MobileCatalog,
    type MobileCatalogRoot,
    type MobileFilesEntry,
    type MobileSurfaceSection
} from '@refinio/filer.expo/surface-projection';
import {
    HEALTH_CLINICAL_VIEW_PREFIX,
    loadVerifiedClinicalEvidenceRoot,
    parseHealthClinicalViewSelection,
    type HealthClinicalViewProduct,
    type VerifiedClinicalEvidence
} from '@refinio/health.core/clinical-release';
import {
    createHealthFilerProjection,
    type AcceptedHealthCut
} from '@refinio/health.core/health-filer-projection';
import type {FotosEntry, FotosManifest, FotosMediaVariant} from '@refinio/fotos.core';
import {getOwnedFotosManifestId} from '@refinio/fotos.core/filesystem';
import {
    projectReceivedFotosShares,
    type ReceivedFotosShareScope
} from '@refinio/fotos.core/received-shares';
import {
    FotosCollectionSurface,
    type FotosCollectionSurfaceEntity,
    type FotosEntrySurfaceEntity,
    type FotosExifMetadata
} from '@refinio/media.core/fotos-surface';
import type {BLOB, Person} from '@refinio/one.core/lib/recipes.js';
import {getAllEntries} from '@refinio/one.core/lib/reverse-map-query.js';
import {getObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {getIdObject, getObjectByIdHash} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {exists, fileSize} from '@refinio/one.core/lib/system/storage-base.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import type TopicModel from '@refinio/one.models/lib/models/Chat/TopicModel.js';
import type LeuteModel from '@refinio/one.models/lib/models/Leute/LeuteModel.js';
import type SomeoneModel from '@refinio/one.models/lib/models/Leute/SomeoneModel.js';
import type {BlobDescriptor} from '@refinio/one.models/lib/recipes/BlobRecipes.js';
import type {
    ChatAttachment,
    ChatMessage,
    Message,
    MessageInteraction,
    Topic
} from '@refinio/one.models/lib/recipes/ChatRecipes.js';
import type {Signature} from '@refinio/one.models/lib/recipes/SignatureRecipes.js';

const UNKNOWN_SENDER = 'unknown' as SHA256IdHash<Person>;
const SHA256_HEX = /^[0-9a-f]{64}$/u;

export interface MobileCatalogSources {
    ownerId: SHA256IdHash<Person>;
    ownerEmail?: string;
    leute: LeuteModel;
    ownedFiles: FilesFileSystem;
    writableFiles?: FilerFolderFileSystem | null;
    topicModel?: TopicModel | null;
    folderModes?: FilerFolderModes | null;
    /** Verified glue.one authority ownerId to exclude from user contacts. */
    authorityPersonId?: string | null;
    /** Active AssemblyReleasePlan backing accepted health clinical-view selections. */
    assemblyReleases?: AssemblyReleasePlan | null;
    /** Live GlueTrieSubtreeManifest hashes observed on CHUM or unversioned storage. */
    observedGlueSubtreeHashes?: ReadonlySet<string>;
    /** Optional BLOB availability check override (defaults to ONE.core `exists`). */
    isBlobAvailable?: (hash: SHA256Hash<BLOB>) => Promise<boolean>;
}

function isGlueAuthorityIdentity(
    personId: string,
    email: string | undefined,
    authorityPersonId?: string | null
): boolean {
    if (authorityPersonId && personId === authorityPersonId) return true;
    return email?.trim().toLowerCase() === 'authority@glue.one';
}

export async function resolveDisplayName(
    leute: LeuteModel,
    personId: SHA256IdHash<Person>,
    fallbackEmail?: string
): Promise<string> {
    if (personId === UNKNOWN_SENDER) return 'Unknown';
    try {
        const name = await leute.getPersonName(personId);
        if (typeof name === 'string' && name.trim().length > 0 && name.trim() !== 'N/A') {
            return name.trim();
        }
    } catch {
        // Fall through to profile display name or Person email.
    }
    try {
        const name = await leute.getDefaultProfileDisplayName(personId);
        if (typeof name === 'string' && name.trim().length > 0 && name.trim() !== 'N/A') {
            return name.trim();
        }
    } catch {
        // Fall through to Person email.
    }
    try {
        const person = await getIdObject(personId);
        if (typeof person?.email === 'string' && person.email.trim().length > 0) {
            return person.email.trim();
        }
    } catch {
        // Fall through to fallbackEmail or short id.
    }
    if (fallbackEmail?.trim()) return fallbackEmail.trim();
    return String(personId).slice(0, 12);
}

/** Collect all Person identities managed by local `me` (primary owner + enrolled alternate identities). */
export async function collectLocalIdentities(
    ownerId: SHA256IdHash<Person>,
    leute: LeuteModel
): Promise<SHA256IdHash<Person>[]> {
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
    return ids;
}

/** Collect writable `/Files` entries, legacy owned entries, and read-only accepted peer shares. */
export async function loadMobileFilesEntries(
    ownerId: SHA256IdHash<Person>,
    ownedFiles: FilesFileSystem,
    writableFiles?: FilerFolderFileSystem | null
): Promise<MobileFilesEntry[]> {
    const entries: MobileFilesEntry[] = [];
    const seenPaths = new Set<string>();

    if (writableFiles) {
        try {
            const state = await writableFiles.readState();
            for (const {entry} of state.entries.values()) {
                const path = entry.path.startsWith('/') ? entry.path : `/${entry.path}`;
                if (seenPaths.has(path)) continue;
                seenPaths.add(path);
                entries.push({
                    path,
                    kind: entry.kind,
                    size: entry.size,
                    ...(entry.blob ? {blob: entry.blob} : {}),
                    writable: state.writable
                });
            }
        } catch {
            // Writable folder root may not exist yet before init completes.
        }
    }

    try {
        const owned = await ownedFiles.getEntries();
        for (const {entry} of owned) {
            const path = entry.path.startsWith('/') ? entry.path : `/${entry.path}`;
            if (seenPaths.has(path)) continue;
            seenPaths.add(path);
            entries.push({
                path,
                kind: entry.kind,
                size: entry.size,
                ...(entry.blob ? {blob: entry.blob} : {}),
                writable: true
            });
        }
    } catch {
        // Owned files root may not exist yet before init completes.
    }

    try {
        const shareHead = await loadProjectionHeadSnapshot(ownerId, SHARES_PROJECTION_NAMESPACE);
        if (shareHead) {
            const store = new FilerSnapshotStore(ownerId, SHARES_PROJECTION_NAMESPACE, async () => shareHead);
            let cursor: string | undefined;
            do {
                const page = await store.enumerateItems(FILER_WORKING_SET, cursor, 200);
                for (const item of page.items) {
                    const relPath = item.path.startsWith('/Geteilt/') || item.path === '/Geteilt'
                        ? item.path
                        : `/Geteilt${item.path.startsWith('/') ? item.path : `/${item.path}`}`;
                    if (seenPaths.has(relPath)) continue;
                    seenPaths.add(relPath);
                    if (item.type === 'directory') {
                        entries.push({path: relPath, kind: 'directory', size: 0, writable: false});
                    } else if (SHA256_HEX.test(item.contentVersion)) {
                        entries.push({
                            path: relPath,
                            kind: 'file',
                            size: item.size,
                            blob: item.contentVersion as SHA256Hash<BLOB>,
                            mimeType: guessMimeTypeFromFilename(item.name),
                            writable: false
                        });
                    }
                }
                cursor = page.nextPage;
            } while (cursor !== undefined);
        }
    } catch (error) {
        console.warn('[Filer Catalog] Failed to load accepted shares snapshot:', error);
    }

    return entries;
}

/** Project one `SomeoneModel` into a canonical `ContactSurfaceEntity`. */
async function someoneToContactEntity(
    leute: LeuteModel,
    someone: SomeoneModel,
    isSelf: boolean,
    ownerEmail?: string,
    authorityPersonId?: string | null
): Promise<ContactSurfaceEntity | null> {
    let personId: SHA256IdHash<Person>;
    try {
        personId = await someone.mainIdentity();
    } catch {
        return null;
    }
    if (!isSelf && isGlueAuthorityIdentity(String(personId), undefined, authorityPersonId)) {
        return null;
    }

    const endpoints: Array<{type: string; value: string; label?: string}> = [];
    const seenEndpoints = new Set<string>();
    const addEndpoint = (type: string, value: string, label?: string) => {
        const trimmed = value.trim();
        if (!trimmed) return;
        const key = `${type}:${trimmed}:${label ?? ''}`;
        if (seenEndpoints.has(key)) return;
        seenEndpoints.add(key);
        endpoints.push({type, value: trimmed, ...(label ? {label} : {})});
    };

    const [personObj, profile] = await Promise.all([
        getIdObject(personId).catch(() => undefined),
        someone.mainProfile().catch(() => undefined)
    ]);

    let email: string | undefined;
    if (typeof personObj?.email === 'string' && personObj.email.trim().length > 0) {
        email = personObj.email.trim();
    }
    if (!isSelf && isGlueAuthorityIdentity(String(personId), email, authorityPersonId)) {
        return null;
    }
    if (!email && isSelf && ownerEmail?.trim()) {
        email = ownerEmail.trim();
    }
    if (email) {
        addEndpoint('email', email, isSelf ? 'self' : undefined);
    }

    let profileIdHash: string | undefined;
    let displayName: string | undefined;
    let avatar: {blobHash: SHA256Hash<BLOB>; mime: string} | undefined;
    if (profile) {
        profileIdHash = String(profile.idHash);
        const names = profile.descriptionsOfType('PersonName');
        const firstName = names[0]?.name?.trim();
        if (firstName && firstName !== 'N/A') {
            displayName = firstName;
        }
        const images = profile.descriptionsOfType('ProfileImage');
        const firstImage = images[0]?.image;
        if (typeof firstImage === 'string' && SHA256_HEX.test(firstImage)) {
            avatar = {blobHash: firstImage as SHA256Hash<BLOB>, mime: 'image/jpeg'};
        }
    }

    if (!displayName) {
        displayName = await resolveDisplayName(leute, personId, email);
    }

    const handle = email && email.includes('@') ? `@${email.split('@')[0]}` : undefined;
    const sortedEndpoints = [...endpoints].sort((left, right) =>
        left.type < right.type ? -1 : left.type > right.type ? 1 :
        left.value < right.value ? -1 : left.value > right.value ? 1 : 0);

    const versionHash = [
        String(personId),
        displayName,
        profileIdHash ?? '',
        ...sortedEndpoints.map(ep => `${ep.type}:${ep.value}:${ep.label ?? ''}`),
        avatar ? `${avatar.blobHash}:${avatar.mime}` : ''
    ].join('|');

    return {
        personId,
        ...(profileIdHash ? {profileIdHash: profileIdHash as ContactSurfaceEntity['profileIdHash']} : {}),
        versionHash,
        displayName,
        ...(handle ? {handle} : {}),
        ...(isSelf ? {roleTitle: 'This device owner'} : {}),
        endpoints: sortedEndpoints,
        ...(avatar ? {avatar} : {}),
        oneObject: {
            personId: String(personId),
            displayName,
            ...(email ? {email} : {}),
            ...(profileIdHash ? {profileIdHash} : {}),
            isSelf
        }
    };
}

/** Collect all user contacts (self + paired contacts, excluding infrastructure authority). */
export async function loadMobileContactEntities(
    leute: LeuteModel,
    ownerEmail?: string,
    authorityPersonId?: string | null
): Promise<ContactSurfaceEntity[]> {
    const byPersonId = new Map<string, ContactSurfaceEntity>();
    const [me, others] = await Promise.all([
        leute.me().catch(() => null),
        leute.others().catch(() => [] as SomeoneModel[])
    ]);

    const resolved = await Promise.all([
        me ? someoneToContactEntity(leute, me, true, ownerEmail, authorityPersonId) : Promise.resolve(null),
        ...others.map(someone => someoneToContactEntity(leute, someone, false, undefined, authorityPersonId))
    ]);

    for (const entity of resolved) {
        if (!entity) continue;
        const key = String(entity.personId);
        if (!byPersonId.has(key)) {
            byPersonId.set(key, entity);
        }
    }

    return [...byPersonId.values()].sort((left, right) =>
        left.displayName.localeCompare(right.displayName, 'en-US'));
}

/** Resolve a ChatAttachment, BlobDescriptor, or raw BLOB hash into a zero-copy surface attachment. */
async function resolveAttachment(
    messageHash: string,
    attachmentHash: string
): Promise<ChatSurfaceAttachment | null> {
    if (!SHA256_HEX.test(attachmentHash)) return null;
    try {
        const obj = await getObject(attachmentHash as SHA256Hash);
        if (obj.$type$ === 'BlobDescriptor') {
            const descriptor = obj as BlobDescriptor;
            return {
                blobHash: descriptor.data as SHA256Hash<BLOB>,
                filename: descriptor.name || `${String(descriptor.data).slice(0, 12)}.bin`,
                mime: descriptor.type || guessMimeTypeFromFilename(descriptor.name || ''),
                size: descriptor.size,
                attachmentHash,
                messageHash
            };
        }
        if (obj.$type$ === 'ChatAttachment') {
            const attachment = obj as ChatAttachment;
            const targetHash = String(attachment.hash);
            if (attachment.type === 'BlobDescriptor' && SHA256_HEX.test(targetHash)) {
                const nested = await resolveAttachment(messageHash, targetHash);
                if (nested) return nested;
            }
            if (attachment.type === 'BLOB' && SHA256_HEX.test(targetHash)) {
                const filename = attachment.metadata?.name || `${targetHash.slice(0, 12)}.bin`;
                let size = attachment.metadata?.size ?? 0;
                if (size === 0 && await exists(targetHash as SHA256Hash<BLOB>)) {
                    try {
                        size = await fileSize(targetHash as SHA256Hash<BLOB>);
                    } catch {
                        size = 0;
                    }
                }
                return {
                    blobHash: targetHash as SHA256Hash<BLOB>,
                    filename,
                    mime: attachment.metadata?.mimeType || guessMimeTypeFromFilename(filename),
                    size,
                    attachmentHash,
                    messageHash
                };
            }
            const inline = JSON.stringify(attachment);
            return {
                fallbackBytes: new TextEncoder().encode(inline),
                filename: `${attachment.type || 'attachment'}.json`,
                mime: 'application/json',
                size: inline.length,
                attachmentHash,
                messageHash
            };
        }
    } catch {
        try {
            if (await exists(attachmentHash as SHA256Hash<BLOB>)) {
                const size = await fileSize(attachmentHash as SHA256Hash<BLOB>);
                return {
                    blobHash: attachmentHash as SHA256Hash<BLOB>,
                    filename: `${attachmentHash.slice(0, 12)}.bin`,
                    mime: 'application/octet-stream',
                    size,
                    attachmentHash,
                    messageHash
                };
            }
        } catch {
            return null;
        }
    }
    return null;
}

/** Lightweight chat descriptor returned when listing `/Chats` without reading messages. */
export type MobileChatIndexEntry =
    | {
          readonly kind: 'topic';
          readonly id: string;
          readonly title: string;
          readonly topic: Topic;
          readonly idHash: SHA256IdHash<Topic>;
      }
    | {
          readonly kind: 'glue';
          readonly id: string;
          readonly title: string;
          readonly producerId: SHA256IdHash<Person>;
      };

/** Collect all known local + peer Person IDs for glue feed lookup. */
async function collectKnownPersonIds(
    localIdentities: readonly SHA256IdHash<Person>[],
    leute: LeuteModel
): Promise<SHA256IdHash<Person>[]> {
    const knownPersons: SHA256IdHash<Person>[] = [...localIdentities];
    const seenPersons = new Set<string>(localIdentities.map(String));
    try {
        for (const someone of await leute.others()) {
            const id = await someone.mainIdentity();
            const key = String(id);
            if (key && !seenPersons.has(key)) {
                seenPersons.add(key);
                knownPersons.push(id);
            }
        }
    } catch {
        // Ignore if contacts are unavailable.
    }
    return knownPersons;
}

/**
 * List available chat/feed folders for `/Chats` WITHOUT opening rooms,
 * reading messages, or walking glue subtrees.
 */
export async function listMobileChatIndex(
    sources: Pick<MobileCatalogSources, 'ownerId' | 'ownerEmail' | 'leute' | 'topicModel' | 'observedGlueSubtreeHashes'>
): Promise<MobileChatIndexEntry[]> {
    const entries: MobileChatIndexEntry[] = [];

    const topicWork = async (): Promise<MobileChatIndexEntry[]> => {
        if (!sources.topicModel) return [];
        try {
            const topics = await sources.topicModel.topics.allWithIdHash();
            return topics.map(({topic, idHash}) => ({
                kind: 'topic' as const,
                id: String(idHash),
                title: topic.displayName ?? topic.originalName ?? `Chat ${String(idHash).slice(0, 8)}`,
                topic,
                idHash
            }));
        } catch {
            return [];
        }
    };

    const glueWork = async (): Promise<MobileChatIndexEntry[]> => {
        const localIdentities = await collectLocalIdentities(sources.ownerId, sources.leute);
        const knownPersons = await collectKnownPersonIds(localIdentities, sources.leute);
        const producerIds = new Set<string>();

        await Promise.all([
            ...(sources.observedGlueSubtreeHashes
                ? [...sources.observedGlueSubtreeHashes].map(async hash => {
                    if (!SHA256_HEX.test(hash)) return;
                    try {
                        const obj = await getObject(hash as SHA256Hash) as Partial<GlueTrieSubtreeManifest>;
                        if (obj?.$type$ === 'GlueTrieSubtreeManifest' && typeof obj.owner === 'string' && SHA256_HEX.test(obj.owner)) {
                            producerIds.add(obj.owner);
                        }
                    } catch {
                        // Ignore unreadable observed hash.
                    }
                })
                : []),
            ...knownPersons.map(async personId => {
                try {
                    const manifestHashes = await getAllEntries(personId, 'GlueTrieSubtreeManifest');
                    if (manifestHashes.length > 0) {
                        producerIds.add(String(personId));
                        return;
                    }
                } catch {
                    // Reverse map may have no entries yet.
                }
                try {
                    const manifestId = getGlueShareManifestId(String(personId));
                    const idHash = await calculateIdHashOfObj({
                        $type$: 'GlueShareManifest',
                        id: manifestId
                    } as never);
                    const stored = await getObjectByIdHash(idHash as never);
                    const manifest = stored.obj as GlueShareManifest;
                    if (manifest.$type$ === 'GlueShareManifest' && manifest.entries && manifest.entries.size > 0) {
                        producerIds.add(String(personId));
                    }
                } catch {
                    // Producer may not have a GlueShareManifest yet.
                }
            })
        ]);

        if (knownPersons.length > 0 && !producerIds.has(String(knownPersons[0]))) {
            try {
                const legacyIdHash = await calculateIdHashOfObj({
                    $type$: 'GlueShareManifest',
                    id: LEGACY_GLUE_SHARE_MANIFEST_ID
                } as never);
                const stored = await getObjectByIdHash(legacyIdHash as never);
                const manifest = stored.obj as GlueShareManifest;
                if (manifest.$type$ === 'GlueShareManifest' && manifest.entries && manifest.entries.size > 0) {
                    producerIds.add(String(knownPersons[0]));
                }
            } catch {
                // No legacy manifest present.
            }
        }

        const resolved = await Promise.all([...producerIds].map(async producerId => {
            const producerName = await resolveDisplayName(
                sources.leute,
                producerId as SHA256IdHash<Person>,
                producerId === String(sources.ownerId) ? sources.ownerEmail : undefined
            );
            return {
                kind: 'glue' as const,
                id: `glue-feed:${producerId}`,
                title: `glue.one (${producerName})`,
                producerId: producerId as SHA256IdHash<Person>
            };
        }));
        return resolved;
    };

    const [topicEntries, glueEntries] = await Promise.all([topicWork(), glueWork()]);
    entries.push(...glueEntries, ...topicEntries);
    return entries.sort((left, right) => left.title.localeCompare(right.title, 'en-US'));
}

/** Load messages and attachments for ONE Topic on demand. */
async function loadSingleTopicChatEntity(
    ownerId: SHA256IdHash<Person>,
    leute: LeuteModel,
    topicModel: TopicModel,
    topic: Topic,
    idHash: SHA256IdHash<Topic>
): Promise<ChatTopicSurfaceEntity | null> {
    const nameCache = new Map<string, string>();
    const getName = async (id: SHA256IdHash<Person>): Promise<string> => {
        const key = String(id);
        let name = nameCache.get(key);
        if (!name) {
            name = await resolveDisplayName(leute, id);
            nameCache.set(key, name);
        }
        return name;
    };

    try {
        const room = await topicModel.enterTopicRoom(idHash);
        const rawMessages = await room.retrieveAllMessages();
        const ordered = [...rawMessages].sort((left, right) => {
            const leftMs = new Date(left.creationTime).getTime();
            const rightMs = new Date(right.creationTime).getTime();
            if (leftMs !== rightMs) return leftMs - rightMs;
            return String(left.dataHash).localeCompare(String(right.dataHash));
        });

        const surfaceMessages: ChatSurfaceMessage[] = [];
        const surfaceAttachments: ChatSurfaceAttachment[] = [];
        const participantsById = new Map<string, ChatSurfaceParticipant>();

        for (const item of ordered) {
            const hash = String(item.dataHash);
            const senderId = (item.data.sender ?? item.author ?? UNKNOWN_SENDER) as SHA256IdHash<Person>;
            const senderName = await getName(senderId);
            if (!participantsById.has(String(senderId))) {
                participantsById.set(String(senderId), {
                    personId: senderId,
                    displayName: senderName,
                    isSelf: String(senderId) === String(ownerId)
                });
            }
            const msgAttachments = (await Promise.all(
                (item.data.attachments ?? []).map(attHash => resolveAttachment(hash, String(attHash)))
            )).filter((att): att is ChatSurfaceAttachment => att !== null);
            for (const att of msgAttachments) surfaceAttachments.push(att);
            surfaceMessages.push({
                hash,
                senderId,
                senderName,
                text: item.data.text ?? '',
                timestampMs: new Date(item.creationTime).getTime(),
                isOwn: String(senderId) === String(ownerId),
                ...(msgAttachments.length ? {attachments: msgAttachments} : {})
            });
        }

        const title = topic.displayName ?? topic.originalName ?? `Chat ${String(idHash).slice(0, 8)}`;
        const timestamps = surfaceMessages.map(msg => msg.timestampMs);
        const participants = [...participantsById.values()];
        return {
            topicId: String(idHash),
            owner: ownerId,
            versionHash: [
                String(topic.chatTrieRoot ?? topic.topicTrieRoot ?? idHash),
                title,
                String(surfaceMessages.length),
                surfaceMessages.length ? surfaceMessages[surfaceMessages.length - 1].hash : ''
            ].join('|'),
            title,
            participants,
            messages: surfaceMessages,
            attachments: surfaceAttachments,
            trieSummary: {
                ...(topic.chatTrieRoot ? {chatTrieRoot: String(topic.chatTrieRoot)} : {}),
                ...(topic.topicTrieRoot ? {topicTrieRoot: String(topic.topicTrieRoot)} : {}),
                ...(topic.subjectTrieRoot ? {subjectTrieRoot: String(topic.subjectTrieRoot)} : {})
            },
            ...(timestamps.length ? {
                createdAtMs: Math.min(...timestamps),
                updatedAtMs: Math.max(...timestamps)
            } : {})
        };
    } catch (error) {
        console.warn('[Filer] Skipping unreadable topic:', String(idHash).slice(0, 12), error);
        return null;
    }
}

/** Collect TopicModel conversations as `ChatTopicSurfaceEntity[]`. */
async function loadTopicChatEntities(
    ownerId: SHA256IdHash<Person>,
    leute: LeuteModel,
    topicModel: TopicModel
): Promise<ChatTopicSurfaceEntity[]> {
    let entries: Array<{topic: Topic; idHash: SHA256IdHash<Topic>}>;
    try {
        entries = await topicModel.topics.allWithIdHash();
    } catch {
        return [];
    }

    const entities: ChatTopicSurfaceEntity[] = [];
    for (const {topic, idHash} of entries) {
        const entity = await loadSingleTopicChatEntity(ownerId, leute, topicModel, topic, idHash);
        if (entity) entities.push(entity);
    }

    return entities;
}

/** Collect all MessageInteraction / Message entry hashes from GlueTrieSubtreeManifest and GlueShareManifest. */
async function collectGlueEntryHashesByProducer(
    knownPersonIds: readonly SHA256IdHash<Person>[],
    observedSubtreeHashes?: ReadonlySet<string>
): Promise<Map<string, Set<string>>> {
    const entriesByProducer = new Map<string, Set<string>>();
    const visitedManifests = new Set<string>();

    const recordEntry = (producerId: string, entryHash: string) => {
        if (!SHA256_HEX.test(entryHash)) return;
        let bucket = entriesByProducer.get(producerId);
        if (!bucket) {
            bucket = new Set<string>();
            entriesByProducer.set(producerId, bucket);
        }
        bucket.add(entryHash);
    };

    const walkSubtree = async (hash: string): Promise<void> => {
        if (!SHA256_HEX.test(hash) || visitedManifests.has(hash)) return;
        visitedManifests.add(hash);
        let obj: unknown;
        try {
            obj = await getObject(hash as SHA256Hash);
        } catch {
            return;
        }
        if (!obj || typeof obj !== 'object') return;
        const manifest = obj as Partial<GlueTrieSubtreeManifest>;
        if (manifest.$type$ !== 'GlueTrieSubtreeManifest' || typeof manifest.owner !== 'string') return;
        if (manifest.entries) {
            for (const entryHash of manifest.entries) {
                recordEntry(String(manifest.owner), String(entryHash));
            }
        }
        if (manifest.children && manifest.children.size > 0) {
            await Promise.all([...manifest.children].map(childHash => walkSubtree(String(childHash))));
        }
    };

    await Promise.all([
        ...(observedSubtreeHashes ? [...observedSubtreeHashes].map(hash => walkSubtree(hash)) : []),
        ...knownPersonIds.map(async personId => {
            try {
                const manifestHashes = await getAllEntries(personId, 'GlueTrieSubtreeManifest');
                await Promise.all(manifestHashes.map(manifestHash => walkSubtree(String(manifestHash))));
            } catch {
                // Reverse map may have no entries yet.
            }
            try {
                const manifestId = getGlueShareManifestId(String(personId));
                const idHash = await calculateIdHashOfObj({
                    $type$: 'GlueShareManifest',
                    id: manifestId
                } as never);
                const stored = await getObjectByIdHash(idHash as never);
                const manifest = stored.obj as GlueShareManifest;
                if (manifest.$type$ === 'GlueShareManifest' && manifest.entries) {
                    for (const entryHash of manifest.entries) {
                        recordEntry(String(personId), String(entryHash));
                    }
                }
            } catch {
                // Producer may not have a GlueShareManifest yet.
            }
        })
    ]);

    try {
        const legacyIdHash = await calculateIdHashOfObj({
            $type$: 'GlueShareManifest',
            id: LEGACY_GLUE_SHARE_MANIFEST_ID
        } as never);
        const stored = await getObjectByIdHash(legacyIdHash as never);
        const manifest = stored.obj as GlueShareManifest;
        if (manifest.$type$ === 'GlueShareManifest' && manifest.entries && knownPersonIds.length > 0) {
            for (const entryHash of manifest.entries) {
                recordEntry(String(knownPersonIds[0]), String(entryHash));
            }
        }
    } catch {
        // No legacy manifest present.
    }

    return entriesByProducer;
}

/** Resolve one MessageInteraction or Message hash into a ChatSurfaceMessage + attachments. */
async function decodeGlueEntry(
    entryHash: string,
    ownerId: SHA256IdHash<Person>,
    getName: (personId: SHA256IdHash<Person>) => Promise<string>
): Promise<{
    dedupeKey: string;
    message: ChatSurfaceMessage;
    attachments: ChatSurfaceAttachment[];
} | null> {
    let raw: unknown;
    try {
        raw = await getObject(entryHash as SHA256Hash);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object') return null;

    let messageObj: Message | null = null;
    let chatContent: ChatMessage | null = null;
    let messageHash = entryHash;
    let fallbackSender: SHA256IdHash<Person> | undefined;
    let fallbackTimestamp: number | undefined;

    const candidate = raw as {$type$?: string};
    if (candidate.$type$ === 'MessageInteraction') {
        const interaction = raw as MessageInteraction;
        if (interaction.hidden || interaction.blocked) return null;
        fallbackSender = interaction.person;
        fallbackTimestamp = interaction.updatedAt;
        messageHash = String(interaction.message);
        try {
            const target = await getObject(interaction.message as SHA256Hash);
            if (target.$type$ === 'Message') {
                messageObj = target as Message;
            } else if (target.$type$ === 'ChatMessage') {
                chatContent = target as ChatMessage;
            }
        } catch {
            return null;
        }
    } else if (candidate.$type$ === 'Message') {
        messageObj = raw as Message;
    } else if (candidate.$type$ === 'ChatMessage') {
        chatContent = raw as ChatMessage;
    } else {
        return null;
    }

    if (messageObj && !chatContent) {
        try {
            const loaded = await getObject(messageObj.content as SHA256Hash);
            if (loaded.$type$ === 'ChatMessage') {
                chatContent = loaded as ChatMessage;
            }
        } catch {
            // Content object may still be arriving.
        }
    }

    const senderId = (messageObj?.author ?? chatContent?.sender ?? fallbackSender ?? UNKNOWN_SENDER) as SHA256IdHash<Person>;
    const senderName = messageObj?.senderName?.trim() || await getName(senderId);
    const timestampMs = typeof messageObj?.created === 'number' && Number.isFinite(messageObj.created)
        ? messageObj.created
        : (typeof fallbackTimestamp === 'number' && Number.isFinite(fallbackTimestamp) ? fallbackTimestamp : 0);
    const text = chatContent?.text ?? '';
    const retracted = messageObj?.retracted === true;

    const attachmentHashes = new Set<string>();
    for (const h of messageObj?.attachments ?? []) attachmentHashes.add(String(h));
    for (const h of chatContent?.attachments ?? []) attachmentHashes.add(String(h));

    const attachments = (await Promise.all(
        [...attachmentHashes].map(attHash => resolveAttachment(messageHash, attHash))
    )).filter((att): att is ChatSurfaceAttachment => att !== null);

    if (!retracted && text.length === 0 && attachments.length === 0) {
        return null;
    }

    return {
        dedupeKey: messageHash,
        message: {
            hash: messageHash,
            senderId,
            senderName,
            text,
            timestampMs,
            isOwn: String(senderId) === String(ownerId),
            ...(retracted ? {retracted: true} : {}),
            ...(attachments.length > 0 ? {attachments} : {})
        },
        attachments
    };
}

/** Collect synced glue.one feeds (from GlueTrieSubtreeManifest & GlueShareManifest) as ChatTopicSurfaceEntity[]. */
async function loadGlueFeedEntities(
    ownerId: SHA256IdHash<Person>,
    localIdentities: readonly SHA256IdHash<Person>[],
    leute: LeuteModel,
    observedSubtreeHashes?: ReadonlySet<string>,
    ownerEmail?: string
): Promise<ChatTopicSurfaceEntity[]> {
    const knownPersons: SHA256IdHash<Person>[] = [...localIdentities];
    const seenPersons = new Set<string>(localIdentities.map(String));
    try {
        for (const someone of await leute.others()) {
            const id = await someone.mainIdentity();
            const key = String(id);
            if (key && !seenPersons.has(key)) {
                seenPersons.add(key);
                knownPersons.push(id);
            }
        }
    } catch {
        // Ignore if contacts are unavailable.
    }

    const entriesByProducer = await collectGlueEntryHashesByProducer(knownPersons, observedSubtreeHashes);
    if (entriesByProducer.size === 0) return [];

    const nameCache = new Map<string, string>();
    const getName = async (id: SHA256IdHash<Person>): Promise<string> => {
        const key = String(id);
        let name = nameCache.get(key);
        if (!name) {
            name = await resolveDisplayName(leute, id, key === String(ownerId) ? ownerEmail : undefined);
            nameCache.set(key, name);
        }
        return name;
    };

    const entities: ChatTopicSurfaceEntity[] = [];
    for (const [producerId, entryHashes] of entriesByProducer.entries()) {
        const decodedList = await Promise.all(
            [...entryHashes].map(entryHash => decodeGlueEntry(entryHash, ownerId, getName))
        );
        const messagesByKey = new Map<string, ChatSurfaceMessage>();
        const attachmentsByKey = new Map<string, ChatSurfaceAttachment>();

        for (const decoded of decodedList) {
            if (!decoded) continue;
            const existing = messagesByKey.get(decoded.dedupeKey);
            if (!existing || decoded.message.timestampMs >= existing.timestampMs) {
                messagesByKey.set(decoded.dedupeKey, decoded.message);
            }
            for (const attachment of decoded.attachments) {
                const attKey = attachment.blobHash ?? attachment.attachmentHash ?? attachment.filename;
                if (!attachmentsByKey.has(attKey)) {
                    attachmentsByKey.set(attKey, attachment);
                }
            }
        }

        const messages = [...messagesByKey.values()].sort((left, right) =>
            left.timestampMs - right.timestampMs || (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0));
        if (messages.length === 0) continue;

        const attachments = [...attachmentsByKey.values()];
        const participantsById = new Map<string, ChatSurfaceParticipant>();
        for (const msg of messages) {
            const key = String(msg.senderId);
            if (!participantsById.has(key)) {
                participantsById.set(key, {
                    personId: msg.senderId,
                    displayName: msg.senderName,
                    isSelf: key === String(ownerId)
                });
            }
        }

        const producerName = await getName(producerId as SHA256IdHash<Person>);
        const title = `glue.one (${producerName})`;
        const timestamps = messages.map(msg => msg.timestampMs).filter(ts => ts > 0);
        entities.push({
            topicId: `glue-feed:${producerId}`,
            owner: ownerId,
            versionHash: [
                'glue-feed-v1',
                producerId,
                producerName,
                String(messages.length),
                messages[messages.length - 1].hash,
                String(attachments.length)
            ].join('|'),
            title,
            participants: [...participantsById.values()],
            messages,
            attachments,
            ...(timestamps.length ? {
                createdAtMs: Math.min(...timestamps),
                updatedAtMs: Math.max(...timestamps)
            } : {})
        });
    }

    return entities;
}

/**
 * Resolve all cryptographically verified clinical evidence cuts for managed
 * local identities (both accepted `health.clinical-view:*` Assembly releases
 * and direct signed `ClinicalDataCertificate` / `DirectCareEncounterCertificate`
 * evidence stored for an enrolled Flexibel/Edda patient identity).
 */
export async function loadMobileHealthCuts(
    localIdentities: readonly SHA256IdHash<Person>[],
    assemblyReleases?: AssemblyReleasePlan | null
): Promise<AcceptedHealthCut[]> {
    const cutsByKey = new Map<string, {
        patientId: SHA256IdHash<Person>;
        product: HealthClinicalViewProduct;
        recordsByRoot: Map<string, VerifiedClinicalEvidence>;
    }>();

    const recordEvidence = (
        product: HealthClinicalViewProduct,
        patientId: SHA256IdHash<Person>,
        evidence: VerifiedClinicalEvidence
    ) => {
        const key = `${product}:${String(patientId)}`;
        let slot = cutsByKey.get(key);
        if (!slot) {
            slot = {patientId, product, recordsByRoot: new Map()};
            cutsByKey.set(key, slot);
        }
        slot.recordsByRoot.set(String(evidence.evidenceRootHash), evidence);
    };

    // 1. Canonical owner-view cuts accepted via AssemblyReleasePlan across all managed local identities.
    if (assemblyReleases) {
        await Promise.all(localIdentities.map(async identity => {
            try {
                const selections = await assemblyReleases.listAcceptedGraphReleaseSelections({
                    audience: identity,
                    selectionFamily: HEALTH_CLINICAL_VIEW_PREFIX
                });
                for (const selection of selections) {
                    const parsed = parseHealthClinicalViewSelection(selection.selection);
                    if (!parsed || String(selection.source) !== String(parsed.patientId)) continue;
                    const verifiedList = await Promise.all([...selection.roots].map(async root => {
                        try {
                            return await loadVerifiedClinicalEvidenceRoot(
                                root as SHA256Hash<Signature>,
                                parsed.patientId,
                                hash => getObject(hash as never)
                            );
                        } catch {
                            return null;
                        }
                    }));
                    for (const verified of verifiedList) {
                        if (verified) recordEvidence(parsed.product, parsed.patientId, verified);
                    }
                }
            } catch {
                // Release plan may not have accepted selections yet.
            }
        }));
    }

    // 2. Cryptographically verified clinical evidence certificates synced directly for any managed patient identity.
    const verifiedRootsSeen = new Set<string>();
    for (const cut of cutsByKey.values()) {
        for (const rootHash of cut.recordsByRoot.keys()) verifiedRootsSeen.add(rootHash);
    }

    await Promise.all(localIdentities.map(async patientId => {
        const certHashes = new Set<string>();
        for (const certType of ['ClinicalDataCertificate', 'DirectCareEncounterCertificate'] as const) {
            try {
                const entries = await getAllEntries(patientId, certType as never);
                for (const hash of entries) certHashes.add(String(hash));
            } catch {
                // Reverse map may have no entries for this identity.
            }
        }
        if (certHashes.size === 0) return;

        // Infer product cleanly from the patient Person email when not carried in an explicit view selection.
        let product: HealthClinicalViewProduct = 'flexibel';
        try {
            const personObj = await getIdObject(patientId);
            if (typeof personObj?.email === 'string' && personObj.email.toLowerCase().includes('edda')) {
                product = 'edda';
            }
        } catch {
            // Default to flexibel for patient study/clinical authority graphs.
        }

        // Filter out superseded ClinicalDataCertificates so only active records project.
        const supersededCertHashes = new Set<string>();
        await Promise.all([...certHashes].map(async certHash => {
            try {
                const cert = await getObject(certHash as SHA256Hash) as {supersedes?: unknown};
                if (typeof cert?.supersedes === 'string' && SHA256_HEX.test(cert.supersedes)) {
                    supersededCertHashes.add(cert.supersedes);
                }
            } catch {
                // Ignore incomplete certificates here; verified below.
            }
        }));

        await Promise.all([...certHashes].map(async certHash => {
            if (supersededCertHashes.has(certHash)) return;
            try {
                const sigHashes = await getAllEntries(certHash as SHA256Hash, 'Signature');
                for (const sigHash of sigHashes) {
                    const key = String(sigHash);
                    if (verifiedRootsSeen.has(key)) continue;
                    try {
                        const verified = await loadVerifiedClinicalEvidenceRoot(
                            sigHash as SHA256Hash<Signature>,
                            patientId,
                            hash => getObject(hash as never)
                        );
                        verifiedRootsSeen.add(key);
                        recordEvidence(product, patientId, verified);
                    } catch (error) {
                        console.warn(
                            `[Filer Health] Skipping clinical evidence root ${key.slice(0, 8)} for ${String(patientId).slice(0, 8)}:`,
                            error instanceof Error ? error.message : String(error)
                        );
                    }
                }
            } catch {
                // Signature reverse map may not have arrived yet.
            }
        }));
    }));

    return [...cutsByKey.values()]
        .filter(slot => slot.recordsByRoot.size > 0)
        .map(slot => ({
            patientId: slot.patientId,
            product: slot.product,
            records: [...slot.recordsByRoot.values()]
        }));
}

/** Load one chat or glue.one feed entity on demand when the user opens it. */
export async function loadSingleMobileChatEntity(
    sources: Pick<MobileCatalogSources, 'ownerId' | 'ownerEmail' | 'leute' | 'topicModel' | 'observedGlueSubtreeHashes'>,
    entry: MobileChatIndexEntry
): Promise<ChatTopicSurfaceEntity | null> {
    if (entry.kind === 'topic') {
        if (!sources.topicModel) return null;
        return loadSingleTopicChatEntity(
            sources.ownerId,
            sources.leute,
            sources.topicModel,
            entry.topic,
            entry.idHash
        );
    }
    const entriesByProducer = await collectGlueEntryHashesByProducer(
        [entry.producerId],
        sources.observedGlueSubtreeHashes
    );
    const entryHashes = entriesByProducer.get(String(entry.producerId));
    if (!entryHashes || entryHashes.size === 0) return null;

    const nameCache = new Map<string, string>();
    const getName = async (id: SHA256IdHash<Person>): Promise<string> => {
        const key = String(id);
        let name = nameCache.get(key);
        if (!name) {
            name = await resolveDisplayName(
                sources.leute,
                id,
                key === String(sources.ownerId) ? sources.ownerEmail : undefined
            );
            nameCache.set(key, name);
        }
        return name;
    };

    const decodedList = await Promise.all(
        [...entryHashes].map(entryHash => decodeGlueEntry(entryHash, sources.ownerId, getName))
    );
    const messagesByKey = new Map<string, ChatSurfaceMessage>();
    const attachmentsByKey = new Map<string, ChatSurfaceAttachment>();

    for (const decoded of decodedList) {
        if (!decoded) continue;
        const existing = messagesByKey.get(decoded.dedupeKey);
        if (!existing || decoded.message.timestampMs >= existing.timestampMs) {
            messagesByKey.set(decoded.dedupeKey, decoded.message);
        }
        for (const attachment of decoded.attachments) {
            const attKey = attachment.blobHash ?? attachment.attachmentHash ?? attachment.filename;
            if (!attachmentsByKey.has(attKey)) {
                attachmentsByKey.set(attKey, attachment);
            }
        }
    }

    const messages = [...messagesByKey.values()].sort((left, right) =>
        left.timestampMs - right.timestampMs || (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0));
    if (messages.length === 0) return null;

    const attachments = [...attachmentsByKey.values()];
    const participantsById = new Map<string, ChatSurfaceParticipant>();
    for (const msg of messages) {
        const key = String(msg.senderId);
        if (!participantsById.has(key)) {
            participantsById.set(key, {
                personId: msg.senderId,
                displayName: msg.senderName,
                isSelf: key === String(sources.ownerId)
            });
        }
    }

    const producerName = await getName(entry.producerId);
    const timestamps = messages.map(msg => msg.timestampMs).filter(ts => ts > 0);
    return {
        topicId: entry.id,
        owner: sources.ownerId,
        versionHash: [
            'glue-feed-v1',
            String(entry.producerId),
            producerName,
            String(messages.length),
            messages[messages.length - 1].hash,
            String(attachments.length)
        ].join('|'),
        title: entry.title,
        participants: [...participantsById.values()],
        messages,
        attachments,
        ...(timestamps.length ? {
            createdAtMs: Math.min(...timestamps),
            updatedAtMs: Math.max(...timestamps)
        } : {})
    };
}

function toMobileFotosExif(entry: FotosEntry): FotosExifMetadata | undefined {
    const exif: FotosExifMetadata = {
        ...(entry.exifDate ? {date: entry.exifDate} : {}),
        ...(entry.exifCamera ? {camera: entry.exifCamera} : {}),
        ...(entry.exifLens ? {lens: entry.exifLens} : {}),
        ...(entry.exifFocalLength ? {focalLength: entry.exifFocalLength} : {}),
        ...(entry.exifAperture ? {aperture: entry.exifAperture} : {}),
        ...(entry.exifShutter ? {shutter: entry.exifShutter} : {}),
        ...(entry.exifIso !== undefined ? {iso: entry.exifIso} : {}),
        ...(entry.exifGpsLat !== undefined && entry.exifGpsLon !== undefined
            ? {gps: {lat: entry.exifGpsLat, lon: entry.exifGpsLon}} : {}),
        ...(entry.exifWidth !== undefined ? {width: entry.exifWidth} : {}),
        ...(entry.exifHeight !== undefined ? {height: entry.exifHeight} : {})
    };
    return Object.keys(exif).length ? exif : undefined;
}

function parseMobileFotosTimeMs(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
}

function mobilePreviewFilename(filename: string, mime: string): string {
    if (mime !== 'image/jpeg') return filename;
    const dot = filename.lastIndexOf('.');
    const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
    if (ext === 'jpg' || ext === 'jpeg') return filename;
    return dot > 0 ? `${filename.slice(0, dot)}.jpg` : `${filename}.jpg`;
}

async function resolveMobileFotosEntry(
    entry: FotosEntry,
    entryId: string
): Promise<FotosEntrySurfaceEntity | undefined> {
    const family = await calculateIdHashOfObj(entry as never);
    let previewCandidate: {blob: SHA256Hash<BLOB>; mime: string; size: number} | undefined;
    let chosen: {blob: SHA256Hash<BLOB>; mime: string; size: number; isPreview: boolean} | undefined;

    for (const hash of entry.variants ?? []) {
        let variant: FotosMediaVariant;
        try {
            variant = (await getObject(hash as never)) as FotosMediaVariant;
        } catch (error) {
            if (error instanceof Error && error.name === 'FileNotFoundError') continue;
            throw error;
        }
        if (variant.role === 'original' && variant.blob) {
            if (
                variant.family === family
                && variant.contentHash === entry.contentHash
                && (variant.byteSize === undefined || variant.byteSize === entry.size)
            ) {
                chosen = {
                    blob: variant.blob as SHA256Hash<BLOB>,
                    mime: variant.mime || entry.mime,
                    size: variant.byteSize ?? entry.size,
                    isPreview: false
                };
                break;
            }
            continue;
        }
        if (
            variant.role === 'preview'
            && variant.blob
            && variant.family === family
            && (variant.byteSize === undefined || (Number.isSafeInteger(variant.byteSize) && variant.byteSize > 0))
        ) {
            previewCandidate ??= {
                blob: variant.blob as SHA256Hash<BLOB>,
                mime: variant.mime || 'image/jpeg',
                size: variant.byteSize ?? entry.size
            };
        }
    }

    if (!chosen && previewCandidate) {
        chosen = {...previewCandidate, isPreview: true};
    }
    if (!chosen) return undefined;

    const rawFilename = entry.sourcePath?.split('/').pop()?.trim() || entry.originalFilename?.trim();
    if (!rawFilename || rawFilename === '.' || rawFilename === '..') return undefined;
    const filename = chosen.isPreview ? mobilePreviewFilename(rawFilename, chosen.mime) : rawFilename;
    const displayName = chosen.isPreview
        ? mobilePreviewFilename(entry.originalFilename ?? rawFilename, chosen.mime)
        : (entry.originalFilename ?? rawFilename);
    const exif = toMobileFotosExif(entry);

    return {
        entryId,
        versionHash: `${entryId}:${String(chosen.blob)}`,
        filename,
        displayName,
        originalBlobHash: chosen.blob,
        mime: chosen.mime,
        size: chosen.size,
        ...(entry.thumb ? {thumbnail: {blobHash: entry.thumb as SHA256Hash<BLOB>, mime: 'image/jpeg'}} : {}),
        ...(exif ? {exif} : {}),
        ...(entry.tags?.size ? {tags: [...entry.tags]} : {}),
        ...(parseMobileFotosTimeMs(entry.exifDate ?? entry.capturedAt) !== undefined
            ? {capturedAtMs: parseMobileFotosTimeMs(entry.exifDate ?? entry.capturedAt)} : {}),
        ...(parseMobileFotosTimeMs(entry.updatedAt) !== undefined
            ? {addedAtMs: parseMobileFotosTimeMs(entry.updatedAt)} : {})
    };
}

/**
 * Load owned IoM Fotos library entries and verified received Fotos shares
 * (collections and galleries from IoM or 3rd-party peers) across all managed
 * local identities.
 */
export async function loadMobileFotosCollectionEntities(
    ownerId: SHA256IdHash<Person>,
    localIdentities: readonly SHA256IdHash<Person>[],
    leute: LeuteModel
): Promise<FotosCollectionSurfaceEntity[]> {
    const collections: FotosCollectionSurfaceEntity[] = [];
    const subjects = localIdentities.length > 0 ? localIdentities : [ownerId];

    const ownedEntities: FotosEntrySurfaceEntity[] = [];
    const seenOwnedHashes = new Set<string>();
    for (const subject of subjects) {
        let manifest: FotosManifest;
        try {
            const rootId = await calculateIdHashOfObj({
                $type$: 'FotosManifest',
                id: getOwnedFotosManifestId(String(subject))
            } as never);
            manifest = (await getObjectByIdHash(rootId as never)).obj as FotosManifest;
        } catch (error) {
            if (error instanceof Error && error.name === 'FileNotFoundError') continue;
            continue;
        }
        for (const hash of [...(manifest.entries ?? [])].sort()) {
            const key = String(hash);
            if (seenOwnedHashes.has(key)) continue;
            seenOwnedHashes.add(key);
            try {
                const entry = (await getObject(hash as never)) as FotosEntry;
                const entity = await resolveMobileFotosEntry(entry, key);
                if (entity) ownedEntities.push(entity);
            } catch (error) {
                if (error instanceof Error && error.name === 'FileNotFoundError') continue;
            }
        }
    }
    if (ownedEntities.length > 0) {
        const rootId = await calculateIdHashOfObj({
            $type$: 'FotosManifest',
            id: getOwnedFotosManifestId(String(ownerId))
        } as never);
        collections.push({
            collectionId: `owned:${String(rootId)}`,
            collectionKey: 'owned',
            owner: ownerId,
            versionHash: `owned:${String(rootId)}:${ownedEntities.map(item => item.versionHash).join('|')}`,
            name: 'Owned Library',
            entries: ownedEntities
        });
    }

    const verifySignature = async (signature: unknown): Promise<boolean> => {
        try {
            await leute.trust.waitForPendingTrustUpdates();
            return await leute.trust.verifySignatureWithTrustedKeys(
                signature as Parameters<typeof leute.trust.verifySignatureWithTrustedKeys>[0]
            );
        } catch {
            return false;
        }
    };

    const scopesByCertId = new Map<string, ReceivedFotosShareScope>();
    for (const subject of subjects) {
        try {
            const received = await projectReceivedFotosShares(String(subject), verifySignature);
            for (const scope of received) {
                if (!scope.verified || scope.status !== 'active') continue;
                if (!scopesByCertId.has(scope.certificateIdHash)) {
                    scopesByCertId.set(scope.certificateIdHash, scope);
                }
            }
        } catch (error) {
            console.warn('[Filer Catalog] Failed to load received Fotos shares:', error);
        }
    }

    const sortedScopes = [...scopesByCertId.values()].sort((left, right) =>
        String(left.certificateIdHash).localeCompare(String(right.certificateIdHash))
    );
    for (const scope of sortedScopes) {
        const seenContent = new Set<string>();
        const entries: FotosEntrySurfaceEntity[] = [];
        for (const entry of [...scope.entries].sort((left, right) =>
            (left.sourcePath ?? '').localeCompare(right.sourcePath ?? '')
        )) {
            if (seenContent.has(entry.contentHash)) continue;
            seenContent.add(entry.contentHash);
            const entity = await resolveMobileFotosEntry(entry, entry.contentHash);
            if (entity) entries.push(entity);
        }
        if (entries.length === 0) continue;
        const publisherName = await resolveDisplayName(leute, scope.issuer as SHA256IdHash<Person>);
        const title = scope.scopeName
            ?? (scope.scope.kind === 'gallery'
                ? (scope.scope.id === 'main' ? 'Gallery' : scope.scope.id)
                : scope.scope.id);
        collections.push({
            collectionId: `shared:${scope.certificateIdHash}`,
            collectionKey: String(scope.scope.id),
            owner: scope.issuer as SHA256IdHash<Person>,
            versionHash: `shared:${scope.certificateHash}:${entries.map(item => item.entryId).sort().join('|')}`,
            name: `${publisherName} — ${title}`,
            entries
        });
    }

    return collections.sort((left, right) => left.name.localeCompare(right.name, 'en-US'));
}

/**
 * Build a minimal zero-copy `/Files`-only catalog for the background native
 * File Provider (Apple Files / Android DocumentsProvider). Never touches
 * chats, contacts, glue feeds, or clinical records and never pre-renders
 * derived HTML/JSON/CSV/SVG files.
 */
export async function buildFilerFilesOnlyCatalog(sources: {
    ownerId: SHA256IdHash<Person>;
    ownedFiles: FilesFileSystem;
    writableFiles?: FilerFolderFileSystem | null;
    folderModes?: FilerFolderModes | null;
    isBlobAvailable?: (hash: SHA256Hash<BLOB>) => Promise<boolean>;
}): Promise<MobileCatalog> {
    if (sources.folderModes?.files === 'hidden') {
        return buildMobileCatalog({
            roots: [],
            ...(sources.isBlobAvailable ? {isBlobAvailable: sources.isBlobAvailable} : {})
        });
    }
    const entries = await loadMobileFilesEntries(sources.ownerId, sources.ownedFiles, sources.writableFiles);
    return buildMobileCatalog({
        roots: [{
            kind: 'files',
            path: '/Files',
            entries,
            showWhenEmpty: true,
            writable: true
        }],
        ...(sources.isBlobAvailable ? {isBlobAvailable: sources.isBlobAvailable} : {})
    });
}

/** Build the unified mobile Filer catalog covering `/Files`, `/Chats`, `/contacts`, and `/Gesundheit`. */
export async function buildFilerMobileCatalog(sources: MobileCatalogSources): Promise<MobileCatalog> {
    const tStart = Date.now();
    const localIdentities = await collectLocalIdentities(sources.ownerId, sources.leute);

    const time = async <T>(work: () => Promise<T>): Promise<{value: T; ms: number}> => {
        const t0 = Date.now();
        const value = await work();
        return {value, ms: Date.now() - t0};
    };

    const includeFiles = sources.folderModes?.files !== 'hidden';
    const includeFotos = sources.folderModes?.fotos !== 'hidden';
    const includeHealth = sources.folderModes?.['health.flexibel'] !== 'hidden';

    const [filesRes, fotosRes, topicsRes, glueRes, contactsRes, healthRes] = await Promise.all([
        includeFiles
            ? time(() => loadMobileFilesEntries(sources.ownerId, sources.ownedFiles, sources.writableFiles))
            : Promise.resolve({value: [] as MobileFilesEntry[], ms: 0}),
        includeFotos
            ? time(() => loadMobileFotosCollectionEntities(sources.ownerId, localIdentities, sources.leute))
            : Promise.resolve({value: [] as FotosCollectionSurfaceEntity[], ms: 0}),
        sources.topicModel
            ? time(() => loadTopicChatEntities(sources.ownerId, sources.leute, sources.topicModel!))
            : Promise.resolve({value: [] as ChatTopicSurfaceEntity[], ms: 0}),
        time(() => loadGlueFeedEntities(
            sources.ownerId,
            localIdentities,
            sources.leute,
            sources.observedGlueSubtreeHashes,
            sources.ownerEmail
        )),
        time(() => loadMobileContactEntities(sources.leute, sources.ownerEmail, sources.authorityPersonId)),
        includeHealth
            ? time(() => loadMobileHealthCuts(localIdentities, sources.assemblyReleases))
            : Promise.resolve({value: [] as AcceptedHealthCut[], ms: 0})
    ]);

    const roots: MobileCatalogRoot[] = [];

    if (includeFiles) {
        roots.push({
            kind: 'files',
            path: '/Files',
            entries: filesRes.value,
            showWhenEmpty: true,
            writable: true
        });
    }

    if (includeFotos && fotosRes.value.length > 0) {
        roots.push({
            kind: 'surface',
            path: '/Bilder',
            surface: FotosCollectionSurface,
            entities: fotosRes.value
        });
    }

    const allChats = [...glueRes.value, ...topicsRes.value].sort((left, right) =>
        left.title.localeCompare(right.title, 'en-US'));
    if (allChats.length > 0) {
        roots.push({
            kind: 'surface',
            path: '/Chats',
            surface: ChatTopicSurface,
            entities: allChats
        });
    }

    if (contactsRes.value.length > 0) {
        roots.push({
            kind: 'surface',
            path: '/contacts',
            surface: ContactSurface,
            entities: contactsRes.value
        });
    }

    if (includeHealth && healthRes.value.length > 0) {
        const healthSpec = createHealthFilerProjection({
            listActiveHealthShares: () => healthRes.value,
            resolvePersonName: id => resolveDisplayName(sources.leute, id),
            getObject: hash => getObject(hash)
        }, '/Gesundheit');
        const sections: MobileSurfaceSection[] = await Promise.all(
            healthSpec.sections.map(async section => ({
                name: section.name,
                surface: section.surface,
                entities: await section.list(),
                showWhenEmpty: section.showWhenEmpty
            }))
        );
        roots.push({
            kind: 'surface-group',
            path: '/Gesundheit',
            sections
        });
    }

    const tRender = Date.now();
    const catalog = await buildMobileCatalog({
        roots,
        ...(sources.isBlobAvailable ? {isBlobAvailable: sources.isBlobAvailable} : {})
    });
    const renderMs = Date.now() - tRender;
    const totalMs = Date.now() - tStart;
    const healthRecordCount = healthRes.value.reduce((sum, cut) => sum + cut.records.length, 0);
    console.info(
        `[Filer Perf] sources total=${totalMs}ms (files=${filesRes.ms}ms, topics=${topicsRes.ms}ms, glue=${glueRes.ms}ms, contacts=${contactsRes.ms}ms, health=${healthRes.ms}ms/${healthRecordCount}rec, render=${renderMs}ms, items=${catalog.items.length})`
    );
    return catalog;
}
