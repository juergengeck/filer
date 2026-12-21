/**
 * Demand-driven ONE Filer reader for the mobile app.
 *
 * Reads ONLY the ONE objects needed for the directory the user opened, and
 * renders ONLY the single facet or BLOB the user taps to preview. Never scans
 * the whole database on startup and never pre-renders unopened files.
 */

import {ChatTopicSurface} from '@refinio/chat.surface';
import type {ChatTopicSurfaceEntity} from '@refinio/chat.surface/surface-types';
import {ContactSurface} from '@refinio/contact.core/contact-surface';
import type {ContactSurfaceEntity} from '@refinio/contact.core/surface-types';
import {
    createStableProjectionNames,
    FILER_MOUNT_THEME_VERSION,
    filerDocumentTheme,
    SURFACE_ONE_FOLDER,
    type DatatypeSurface,
    type SurfaceChildGroup,
    type SurfaceFacet,
    type SurfaceFacetRole,
    type SurfaceIdentity,
    type SurfaceOneEntry,
    type SurfaceProjectedNode
} from '@refinio/filer.core';
import {
    encodeSurfaceWorkbookToCsv,
    guessMimeTypeFromFilename
} from '@refinio/filer.expo/surface-projection';
import {
    createHealthFilerProjection
} from '@refinio/health.core/health-filer-projection';
import {
    FotosCollectionSurface,
    type FotosCollectionSurfaceEntity
} from '@refinio/media.core/fotos-surface';
import type {BLOB} from '@refinio/one.core/lib/recipes.js';
import {readBlobAsArrayBuffer} from '@refinio/one.core/lib/storage-blob.js';
import {getObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {exists} from '@refinio/one.core/lib/system/storage-base.js';
import type {SHA256Hash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    collectLocalIdentities,
    listMobileChatIndex,
    loadMobileContactEntities,
    loadMobileFilesEntries,
    loadMobileFotosCollectionEntities,
    loadMobileHealthCuts,
    loadSingleMobileChatEntity,
    resolveDisplayName,
    type MobileCatalogSources,
    type MobileChatIndexEntry
} from './mobile-catalog-sources';

/** Metadata for one folder or file row resolved on demand. */
export interface MobileFilerNode {
    readonly path: string;
    readonly parentPath: string;
    readonly name: string;
    readonly kind: 'directory' | 'file';
    /** Exact byte size when known without rendering (e.g. BLOBs); omitted for lazy facets. */
    readonly size?: number;
    readonly mimeType?: string;
    readonly surfaceType?: string;
    readonly facetId?: string;
    readonly facetRole?: SurfaceFacetRole;
    readonly storageKind?: 'one_blob' | 'rendered';
    readonly blobHash?: SHA256Hash<BLOB>;
    readonly createdMs?: number;
    readonly modifiedMs?: number;
    readonly writable?: boolean;
}

export type MobileFilerRootPrefix = '/Files' | '/Bilder' | '/Chats' | '/contacts' | '/Gesundheit';

interface HealthSectionSnapshot {
    readonly name: string;
    readonly surface: DatatypeSurface<any>;
    readonly entities: readonly unknown[];
}

const HEALTH_SECTION_NAMES = ['Studies', 'Patients', 'Questionnaires', 'Certificates'] as const;

function splitCanonicalPath(rawPath: string): string[] {
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed === '/') return [];
    const cleaned = trimmed.replace(/^\/+/u, '').replace(/\/+$/u, '');
    if (!cleaned) return [];
    return cleaned.split('/').filter(Boolean);
}

function parentPathOf(path: string): string {
    if (path === '/') return '/';
    const slash = path.lastIndexOf('/');
    return slash <= 0 ? '/' : path.slice(0, slash);
}

function validTimestamp(value: number | undefined): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function replaceExtension(filename: string, nextExtension: string): string {
    const dot = filename.lastIndexOf('.');
    return dot > 0 ? `${filename.slice(0, dot)}.${nextExtension}` : `${filename}.${nextExtension}`;
}

function plannedFacetName(facet: SurfaceFacet): string {
    if (facet.kind === 'svg') {
        const wantsPng = facet.rasterizeTo === 'png' || facet.filename.toLowerCase().endsWith('.png');
        if (wantsPng) {
            return replaceExtension(facet.filename, 'svg');
        }
    }
    if (facet.kind === 'table' && facet.format === 'xlsx') {
        return replaceExtension(facet.filename, 'csv');
    }
    return facet.filename;
}

function plannedFacetMimeType(facet: SurfaceFacet, filename: string): string {
    switch (facet.kind) {
        case 'blob':
            return facet.mime || guessMimeTypeFromFilename(filename);
        case 'bytes':
        case 'text':
            return facet.mime || guessMimeTypeFromFilename(filename);
        case 'json':
            return facet.mime || 'application/json';
        case 'html':
            return 'text/html';
        case 'svg':
            return 'image/svg+xml';
        case 'table':
            return 'text/csv';
        default:
            return guessMimeTypeFromFilename(filename);
    }
}

function sortNodes(nodes: MobileFilerNode[]): MobileFilerNode[] {
    return nodes.sort((left, right) => {
        if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1;
        return left.name.localeCompare(right.name, 'en-US');
    });
}

function encodeUtf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/** Health raw/interop exports (FHIR bundles, CSV/XLSX workbooks) live inside `one/`. */
function isHealthInteropFacet(identity: SurfaceIdentity, facet: SurfaceFacet): boolean {
    return identity.type.startsWith('Health') && facet.role === 'interop';
}

/**
 * Demand-driven virtual filesystem reader over live ONE storage.
 *
 * Every method reads only the data required for the requested path and caches
 * only lightweight per-root entity structures until that root is invalidated.
 */
export class MobileFilerReader {
    private readonly theme = filerDocumentTheme(FILER_MOUNT_THEME_VERSION);
    private contactsCache: {gen: number; promise: Promise<ContactSurfaceEntity[]>} | null = null;
    private contactsGen = 0;

    private bilderCache: {gen: number; promise: Promise<FotosCollectionSurfaceEntity[]>} | null = null;
    private bilderGen = 0;

    private chatIndexCache: {gen: number; promise: Promise<Array<{entry: MobileChatIndexEntry; folderName: string}>>} | null = null;
    private chatEntitiesCache = new Map<string, {gen: number; promise: Promise<ChatTopicSurfaceEntity | null>}>();
    private chatsGen = 0;

    private healthSectionsCache: {gen: number; promise: Promise<Map<string, HealthSectionSnapshot>>} | null = null;
    private healthGen = 0;

    constructor(private readonly getSources: () => MobileCatalogSources | null) {}

    /** Drop cached entity structures for one root (or all roots when omitted). */
    invalidate(prefix?: MobileFilerRootPrefix): void {
        if (!prefix || prefix === '/contacts') {
            this.contactsGen += 1;
            this.contactsCache = null;
        }
        if (!prefix || prefix === '/Bilder') {
            this.bilderGen += 1;
            this.bilderCache = null;
        }
        if (!prefix || prefix === '/Chats') {
            this.chatsGen += 1;
            this.chatIndexCache = null;
            this.chatEntitiesCache.clear();
        }
        if (!prefix || prefix === '/Gesundheit') {
            this.healthGen += 1;
            this.healthSectionsCache = null;
        }
    }

    /** List direct children of `path`, reading ONLY what that directory needs. */
    async listDirectory(rawPath: string): Promise<MobileFilerNode[]> {
        const sources = this.getSources();
        if (!sources) return [];
        const segments = splitCanonicalPath(rawPath);

        if (segments.length === 0) {
            return this.listRootDirectories(sources);
        }

        const [rootName, ...rest] = segments;
        if (rootName === 'Files') {
            if (sources.folderModes?.files === 'hidden') return [];
            return this.listFilesDirectory(sources, rest);
        }
        if (rootName === 'Bilder') {
            if (sources.folderModes?.fotos === 'hidden') return [];
            return this.listBilderDirectory(sources, rest);
        }
        if (rootName === 'contacts') {
            return this.listContactsDirectory(sources, rest);
        }
        if (rootName === 'Chats') {
            return this.listChatsDirectory(sources, rest);
        }
        if (rootName === 'Gesundheit') {
            if (sources.folderModes?.['health.flexibel'] === 'hidden') return [];
            return this.listHealthDirectory(sources, rest);
        }
        return [];
    }

    /** Resolve metadata for one path by inspecting only its containing directory. */
    async statNode(rawPath: string): Promise<MobileFilerNode | null> {
        const segments = splitCanonicalPath(rawPath);
        if (segments.length === 0) {
            return {
                path: '/',
                parentPath: '/',
                name: 'ONE Filer',
                kind: 'directory'
            };
        }
        const canonicalPath = `/${segments.join('/')}`;
        const parent = parentPathOf(canonicalPath);
        const siblings = await this.listDirectory(parent);
        return siblings.find(node => node.path === canonicalPath) ?? null;
    }

    /** Read or render ONLY the single requested file on demand. */
    async readFile(rawPath: string): Promise<Uint8Array> {
        const sources = this.getSources();
        if (!sources) {
            throw new Error('Runtime is not initialized yet.');
        }
        const segments = splitCanonicalPath(rawPath);
        if (segments.length < 2) {
            throw new Error(`Not a file: ${rawPath}`);
        }
        const [rootName, ...rest] = segments;

        if (rootName === 'Files') {
            return this.readFilesEntry(sources, rest);
        }
        if (rootName === 'Bilder') {
            return this.readBilderFile(sources, rest);
        }
        if (rootName === 'contacts') {
            return this.readContactsFile(sources, rest);
        }
        if (rootName === 'Chats') {
            return this.readChatsFile(sources, rest);
        }
        if (rootName === 'Gesundheit') {
            return this.readHealthFile(sources, rest);
        }
        throw new Error(`File not found: ${rawPath}`);
    }

    private listRootDirectories(sources: MobileCatalogSources): MobileFilerNode[] {
        const roots: MobileFilerNode[] = [];
        if (sources.folderModes?.files !== 'hidden') {
            roots.push({
                path: '/Files',
                parentPath: '/',
                name: 'Files',
                kind: 'directory',
                writable: true
            });
        }
        if (sources.folderModes?.fotos !== 'hidden') {
            roots.push({
                path: '/Bilder',
                parentPath: '/',
                name: 'Bilder',
                kind: 'directory',
                surfaceType: FotosCollectionSurface.type
            });
        }
        roots.push({
            path: '/Chats',
            parentPath: '/',
            name: 'Chats',
            kind: 'directory',
            surfaceType: ChatTopicSurface.type
        });
        roots.push({
            path: '/contacts',
            parentPath: '/',
            name: 'contacts',
            kind: 'directory',
            surfaceType: ContactSurface.type
        });
        if (sources.folderModes?.['health.flexibel'] !== 'hidden') {
            roots.push({
                path: '/Gesundheit',
                parentPath: '/',
                name: 'Gesundheit',
                kind: 'directory',
                surfaceType: 'SurfaceGroup'
            });
        }
        return sortNodes(roots);
    }

    private isBlobAvailable(sources: MobileCatalogSources, hash: SHA256Hash<BLOB>): Promise<boolean> {
        return sources.isBlobAvailable ? sources.isBlobAvailable(hash) : exists(hash);
    }

    private async listFilesDirectory(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        const entries = await loadMobileFilesEntries(sources.ownerId, sources.ownedFiles, sources.writableFiles);
        const dirPath = relSegments.length === 0 ? '/Files' : `/Files/${relSegments.join('/')}`;
        const childDirs = new Map<string, MobileFilerNode>();
        const candidateFiles: Array<{
            name: string;
            path: string;
            size: number;
            blob: SHA256Hash<BLOB>;
            mimeType: string;
            createdMs?: number;
            modifiedMs?: number;
            writable: boolean;
        }> = [];

        for (const entry of entries) {
            const parts = splitCanonicalPath(entry.path);
            if (parts.length <= relSegments.length) continue;
            let matchesPrefix = true;
            for (let i = 0; i < relSegments.length; i += 1) {
                if (parts[i] !== relSegments[i]) {
                    matchesPrefix = false;
                    break;
                }
            }
            if (!matchesPrefix) continue;

            const nextName = parts[relSegments.length];
            const nextPath = `${dirPath}/${nextName}`;
            const isDirectLeaf = parts.length === relSegments.length + 1;
            const entryWritable = entry.writable !== false && !nextPath.startsWith('/Files/Geteilt');

            if (!isDirectLeaf || entry.kind === 'directory') {
                if (!childDirs.has(nextName)) {
                    childDirs.set(nextName, {
                        path: nextPath,
                        parentPath: dirPath,
                        name: nextName,
                        kind: 'directory',
                        ...(entryWritable ? {writable: true} : {}),
                        ...(isDirectLeaf && validTimestamp(entry.createdMs) !== undefined
                            ? {createdMs: validTimestamp(entry.createdMs)}
                            : {}),
                        ...(isDirectLeaf && validTimestamp(entry.modifiedMs) !== undefined
                            ? {modifiedMs: validTimestamp(entry.modifiedMs)}
                            : {})
                    });
                }
                continue;
            }

            if (entry.blob) {
                candidateFiles.push({
                    name: nextName,
                    path: nextPath,
                    size: entry.size,
                    blob: entry.blob,
                    mimeType: entry.mimeType ?? guessMimeTypeFromFilename(nextName),
                    createdMs: validTimestamp(entry.createdMs),
                    modifiedMs: validTimestamp(entry.modifiedMs),
                    writable: entryWritable
                });
            }
        }

        const checkedFiles = await Promise.all(candidateFiles.map(async file => {
            if (!await this.isBlobAvailable(sources, file.blob)) return null;
            return {
                path: file.path,
                parentPath: dirPath,
                name: file.name,
                kind: 'file' as const,
                size: file.size,
                mimeType: file.mimeType,
                storageKind: 'one_blob' as const,
                blobHash: file.blob,
                ...(file.writable ? {writable: true} : {}),
                ...(file.createdMs !== undefined ? {createdMs: file.createdMs} : {}),
                ...(file.modifiedMs !== undefined ? {modifiedMs: file.modifiedMs} : {})
            };
        }));

        const nodes: MobileFilerNode[] = [...childDirs.values()];
        const seenNames = new Set(childDirs.keys());
        for (const file of checkedFiles) {
            if (file && !seenNames.has(file.name)) {
                seenNames.add(file.name);
                nodes.push(file);
            }
        }
        return sortNodes(nodes);
    }

    private async readFilesEntry(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<Uint8Array> {
        const target = `/${relSegments.join('/')}`;
        const entries = await loadMobileFilesEntries(sources.ownerId, sources.ownedFiles, sources.writableFiles);
        const match = entries.find(entry => {
            const normalized = `/${splitCanonicalPath(entry.path).join('/')}`;
            return normalized === target && entry.kind === 'file' && entry.blob;
        });
        if (!match || !match.blob) {
            throw new Error(`File not found: /Files${target}`);
        }
        const buffer = await readBlobAsArrayBuffer(match.blob as never);
        return new Uint8Array(buffer);
    }

    private async getBilder(sources: MobileCatalogSources): Promise<FotosCollectionSurfaceEntity[]> {
        if (this.bilderCache && this.bilderCache.gen === this.bilderGen) {
            return this.bilderCache.promise;
        }
        const gen = this.bilderGen;
        const promise = (async () => {
            const localIdentities = await collectLocalIdentities(sources.ownerId, sources.leute);
            return loadMobileFotosCollectionEntities(sources.ownerId, localIdentities, sources.leute);
        })();
        this.bilderCache = {gen, promise};
        try {
            return await promise;
        } catch (error) {
            if (this.bilderCache?.promise === promise) {
                this.bilderCache = null;
            }
            throw error;
        }
    }

    private async listBilderDirectory(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        const entities = await this.getBilder(sources);
        return this.listSurfacePath(sources, '/Bilder', FotosCollectionSurface, entities, relSegments);
    }

    private async readBilderFile(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<Uint8Array> {
        const entities = await this.getBilder(sources);
        return this.readSurfacePath('/Bilder', FotosCollectionSurface, entities, relSegments);
    }

    private async getContacts(sources: MobileCatalogSources): Promise<ContactSurfaceEntity[]> {
        if (this.contactsCache && this.contactsCache.gen === this.contactsGen) {
            return this.contactsCache.promise;
        }
        const gen = this.contactsGen;
        const promise = loadMobileContactEntities(
            sources.leute,
            sources.ownerEmail,
            sources.authorityPersonId
        );
        this.contactsCache = {gen, promise};
        try {
            return await promise;
        } catch (error) {
            if (this.contactsCache?.promise === promise) {
                this.contactsCache = null;
            }
            throw error;
        }
    }

    private async listContactsDirectory(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        const entities = await this.getContacts(sources);
        return this.listSurfacePath(sources, '/contacts', ContactSurface, entities, relSegments);
    }

    private async readContactsFile(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<Uint8Array> {
        const entities = await this.getContacts(sources);
        return this.readSurfacePath('/contacts', ContactSurface, entities, relSegments);
    }

    private async getChatIndex(
        sources: MobileCatalogSources
    ): Promise<Array<{entry: MobileChatIndexEntry; folderName: string}>> {
        if (this.chatIndexCache && this.chatIndexCache.gen === this.chatsGen) {
            return this.chatIndexCache.promise;
        }
        const gen = this.chatsGen;
        const promise = (async () => {
            const raw = await listMobileChatIndex(sources);
            if (raw.length === 0) return [];
            const named = await createStableProjectionNames(
                raw.map(entry => ({id: entry.id, name: entry.title}))
            );
            const nameById = new Map(named.map(item => [item.value.id, item.filename]));
            return raw
                .map(entry => ({entry, folderName: nameById.get(entry.id)!}))
                .sort((left, right) => left.folderName.localeCompare(right.folderName, 'en-US'));
        })();
        this.chatIndexCache = {gen, promise};
        try {
            return await promise;
        } catch (error) {
            if (this.chatIndexCache?.promise === promise) {
                this.chatIndexCache = null;
            }
            throw error;
        }
    }

    private async getSingleChatEntity(
        sources: MobileCatalogSources,
        entry: MobileChatIndexEntry
    ): Promise<ChatTopicSurfaceEntity | null> {
        const cached = this.chatEntitiesCache.get(entry.id);
        if (cached && cached.gen === this.chatsGen) {
            return cached.promise;
        }
        const gen = this.chatsGen;
        const promise = loadSingleMobileChatEntity(sources, entry);
        this.chatEntitiesCache.set(entry.id, {gen, promise});
        try {
            return await promise;
        } catch (error) {
            if (this.chatEntitiesCache.get(entry.id)?.promise === promise) {
                this.chatEntitiesCache.delete(entry.id);
            }
            throw error;
        }
    }

    private async listChatsDirectory(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        const index = await this.getChatIndex(sources);
        if (relSegments.length === 0) {
            return index.map(({folderName}) => ({
                path: `/Chats/${folderName}`,
                parentPath: '/Chats',
                name: folderName,
                kind: 'directory' as const,
                surfaceType: ChatTopicSurface.type
            }));
        }

        const [chatFolder, ...innerSegments] = relSegments;
        const match = index.find(item => item.folderName === chatFolder);
        if (!match) return [];

        const entity = await this.getSingleChatEntity(sources, match.entry);
        if (!entity) return [];

        const identity = ChatTopicSurface.describe(entity);
        return this.listSurfaceNode(
            sources,
            `/Chats/${chatFolder}`,
            identity,
            ChatTopicSurface.facets(entity),
            ChatTopicSurface.oneEntries(entity),
            ChatTopicSurface.childGroups?.(entity) ?? [],
            innerSegments
        );
    }

    private async readChatsFile(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<Uint8Array> {
        if (relSegments.length < 2) {
            throw new Error(`Chat file not found: /Chats/${relSegments.join('/')}`);
        }
        const [chatFolder, ...innerSegments] = relSegments;
        const index = await this.getChatIndex(sources);
        const match = index.find(item => item.folderName === chatFolder);
        if (!match) {
            throw new Error(`Chat not found: /Chats/${chatFolder}`);
        }
        const entity = await this.getSingleChatEntity(sources, match.entry);
        if (!entity) {
            throw new Error(`Chat could not be loaded: /Chats/${chatFolder}`);
        }
        const identity = ChatTopicSurface.describe(entity);
        return this.readSurfaceNode(
            identity,
            ChatTopicSurface.facets(entity),
            ChatTopicSurface.oneEntries(entity),
            ChatTopicSurface.childGroups?.(entity) ?? [],
            innerSegments,
            `/Chats/${relSegments.join('/')}`
        );
    }

    private async getHealthSections(
        sources: MobileCatalogSources
    ): Promise<Map<string, HealthSectionSnapshot>> {
        if (this.healthSectionsCache && this.healthSectionsCache.gen === this.healthGen) {
            return this.healthSectionsCache.promise;
        }
        const gen = this.healthGen;
        const promise = (async () => {
            const localIdentities = await collectLocalIdentities(sources.ownerId, sources.leute);
            const cuts = await loadMobileHealthCuts(localIdentities, sources.assemblyReleases);
            const map = new Map<string, HealthSectionSnapshot>();
            if (cuts.length === 0) return map;

            const healthSpec = createHealthFilerProjection({
                listActiveHealthShares: () => cuts,
                resolvePersonName: id => resolveDisplayName(sources.leute, id),
                getObject: hash => getObject(hash)
            }, '/Gesundheit');

            const loaded = await Promise.all(healthSpec.sections.map(async section => ({
                name: section.name,
                surface: section.surface,
                entities: await section.list()
            })));
            for (const section of loaded) {
                map.set(section.name, section);
            }
            return map;
        })();
        this.healthSectionsCache = {gen, promise};
        try {
            return await promise;
        } catch (error) {
            if (this.healthSectionsCache?.promise === promise) {
                this.healthSectionsCache = null;
            }
            throw error;
        }
    }

    private async listHealthDirectory(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        if (relSegments.length === 0) {
            return HEALTH_SECTION_NAMES.map(name => ({
                path: `/Gesundheit/${name}`,
                parentPath: '/Gesundheit',
                name,
                kind: 'directory' as const,
                surfaceType: 'SurfaceGroup'
            }));
        }
        const [sectionName, ...innerSegments] = relSegments;
        const sections = await this.getHealthSections(sources);
        const section = sections.get(sectionName);
        if (!section) return [];
        return this.listSurfacePath(
            sources,
            `/Gesundheit/${sectionName}`,
            section.surface,
            section.entities,
            innerSegments
        );
    }

    private async readHealthFile(
        sources: MobileCatalogSources,
        relSegments: string[]
    ): Promise<Uint8Array> {
        if (relSegments.length < 3) {
            throw new Error(`Health file not found: /Gesundheit/${relSegments.join('/')}`);
        }
        const [sectionName, ...innerSegments] = relSegments;
        const sections = await this.getHealthSections(sources);
        const section = sections.get(sectionName);
        if (!section) {
            throw new Error(`Health section not found: /Gesundheit/${sectionName}`);
        }
        return this.readSurfacePath(
            `/Gesundheit/${sectionName}`,
            section.surface,
            section.entities,
            innerSegments
        );
    }

    private async listSurfacePath(
        sources: MobileCatalogSources,
        mountPath: string,
        surface: DatatypeSurface<any>,
        entities: readonly unknown[],
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        const described = entities.map(entity => ({
            entity,
            identity: surface.describe(entity)
        }));
        if (described.length === 0) return [];

        const named = await createStableProjectionNames(
            described.map(({identity}) => ({id: identity.id, name: identity.displayName}))
        );
        const nameById = new Map(named.map(entry => [entry.value.id, entry.filename]));

        if (relSegments.length === 0) {
            return sortNodes(described.map(({identity}) => {
                const folderName = nameById.get(identity.id)!;
                const createdMs = validTimestamp(identity.createdAtMs);
                const modifiedMs = validTimestamp(identity.updatedAtMs);
                return {
                    path: `${mountPath}/${folderName}`,
                    parentPath: mountPath,
                    name: folderName,
                    kind: 'directory' as const,
                    surfaceType: identity.type,
                    ...(createdMs !== undefined ? {createdMs} : {}),
                    ...(modifiedMs !== undefined ? {modifiedMs} : {})
                };
            }));
        }

        const [entityFolder, ...innerSegments] = relSegments;
        const match = described.find(({identity}) => nameById.get(identity.id) === entityFolder);
        if (!match) return [];

        return this.listSurfaceNode(
            sources,
            `${mountPath}/${entityFolder}`,
            match.identity,
            surface.facets(match.entity),
            surface.oneEntries(match.entity),
            surface.childGroups?.(match.entity) ?? [],
            innerSegments
        );
    }

    private async readSurfacePath(
        mountPath: string,
        surface: DatatypeSurface<any>,
        entities: readonly unknown[],
        relSegments: string[]
    ): Promise<Uint8Array> {
        if (relSegments.length < 2) {
            throw new Error(`File not found: ${mountPath}/${relSegments.join('/')}`);
        }
        const described = entities.map(entity => ({
            entity,
            identity: surface.describe(entity)
        }));
        const named = await createStableProjectionNames(
            described.map(({identity}) => ({id: identity.id, name: identity.displayName}))
        );
        const nameById = new Map(named.map(entry => [entry.value.id, entry.filename]));

        const [entityFolder, ...innerSegments] = relSegments;
        const match = described.find(({identity}) => nameById.get(identity.id) === entityFolder);
        if (!match) {
            throw new Error(`Folder not found: ${mountPath}/${entityFolder}`);
        }
        return this.readSurfaceNode(
            match.identity,
            surface.facets(match.entity),
            surface.oneEntries(match.entity),
            surface.childGroups?.(match.entity) ?? [],
            innerSegments,
            `${mountPath}/${relSegments.join('/')}`
        );
    }

    private async listFacetFiles(
        sources: MobileCatalogSources,
        parentPath: string,
        identity: SurfaceIdentity,
        facets: readonly SurfaceFacet[]
    ): Promise<MobileFilerNode[]> {
        if (facets.length === 0) return [];
        const plannedNames = await createStableProjectionNames(
            facets.map(facet => ({id: facet.facetId, name: plannedFacetName(facet)}))
        );
        const nameById = new Map(plannedNames.map(entry => [entry.value.id, entry.filename]));
        const createdMs = validTimestamp(identity.createdAtMs);
        const modifiedMs = validTimestamp(identity.updatedAtMs);

        const resolved = await Promise.all(facets.map(async facet => {
            const filename = nameById.get(facet.facetId)!;
            if (facet.kind === 'blob') {
                if (!await this.isBlobAvailable(sources, facet.blobHash)) return null;
                return {
                    path: `${parentPath}/${filename}`,
                    parentPath,
                    name: filename,
                    kind: 'file' as const,
                    size: facet.size,
                    mimeType: plannedFacetMimeType(facet, filename),
                    surfaceType: identity.type,
                    facetId: facet.facetId,
                    facetRole: facet.role,
                    storageKind: 'one_blob' as const,
                    blobHash: facet.blobHash,
                    ...(createdMs !== undefined ? {createdMs} : {}),
                    ...(modifiedMs !== undefined ? {modifiedMs} : {})
                };
            }
            return {
                path: `${parentPath}/${filename}`,
                parentPath,
                name: filename,
                kind: 'file' as const,
                mimeType: plannedFacetMimeType(facet, filename),
                surfaceType: identity.type,
                facetId: facet.facetId,
                facetRole: facet.role,
                storageKind: 'rendered' as const,
                ...(createdMs !== undefined ? {createdMs} : {}),
                ...(modifiedMs !== undefined ? {modifiedMs} : {})
            };
        }));

        return resolved.filter((node): node is NonNullable<typeof node> => node !== null);
    }

    private listOneEntriesDirectory(
        oneRootPath: string,
        identity: SurfaceIdentity,
        entries: readonly SurfaceOneEntry[],
        rest: string[]
    ): MobileFilerNode[] {
        const dirPath = rest.length === 0 ? oneRootPath : `${oneRootPath}/${rest.join('/')}`;
        const childDirs = new Map<string, MobileFilerNode>();
        const files: MobileFilerNode[] = [];
        const createdMs = validTimestamp(identity.createdAtMs);
        const modifiedMs = validTimestamp(identity.updatedAtMs);

        for (const entry of entries) {
            const parts = splitCanonicalPath(entry.path);
            if (parts.length <= rest.length) continue;
            let matches = true;
            for (let i = 0; i < rest.length; i += 1) {
                if (parts[i] !== rest[i]) {
                    matches = false;
                    break;
                }
            }
            if (!matches) continue;

            const nextName = parts[rest.length];
            const nextPath = `${dirPath}/${nextName}`;
            if (parts.length > rest.length + 1) {
                if (!childDirs.has(nextName)) {
                    childDirs.set(nextName, {
                        path: nextPath,
                        parentPath: dirPath,
                        name: nextName,
                        kind: 'directory',
                        surfaceType: identity.type
                    });
                }
            } else {
                files.push({
                    path: nextPath,
                    parentPath: dirPath,
                    name: nextName,
                    kind: 'file',
                    mimeType: entry.kind === 'json' ? 'application/json' : guessMimeTypeFromFilename(nextName),
                    surfaceType: identity.type,
                    storageKind: 'rendered',
                    ...(createdMs !== undefined ? {createdMs} : {}),
                    ...(modifiedMs !== undefined ? {modifiedMs} : {})
                });
            }
        }
        return sortNodes([...childDirs.values(), ...files]);
    }

    private async listSurfaceNode(
        sources: MobileCatalogSources,
        nodePath: string,
        identity: SurfaceIdentity,
        facets: readonly SurfaceFacet[],
        oneEntries: readonly SurfaceOneEntry[],
        childGroups: readonly SurfaceChildGroup[],
        relSegments: string[]
    ): Promise<MobileFilerNode[]> {
        const visibleFacets = facets.filter(facet => !isHealthInteropFacet(identity, facet));
        const oneFacets = facets.filter(facet => isHealthInteropFacet(identity, facet));

        if (relSegments.length === 0) {
            const nodes: MobileFilerNode[] = await this.listFacetFiles(sources, nodePath, identity, visibleFacets);
            if (oneEntries.length > 0 || oneFacets.length > 0) {
                nodes.push({
                    path: `${nodePath}/${SURFACE_ONE_FOLDER}`,
                    parentPath: nodePath,
                    name: SURFACE_ONE_FOLDER,
                    kind: 'directory',
                    surfaceType: identity.type
                });
            }
            for (const group of childGroups) {
                const isEmpty = group.kind === 'facets'
                    ? group.facets.length === 0
                    : group.nodes.length === 0;
                if (isEmpty) continue;
                nodes.push({
                    path: `${nodePath}/${group.name}`,
                    parentPath: nodePath,
                    name: group.name,
                    kind: 'directory',
                    surfaceType: identity.type
                });
            }
            return sortNodes(nodes);
        }

        const [head, ...tail] = relSegments;
        if (head === SURFACE_ONE_FOLDER) {
            const oneRootPath = `${nodePath}/${SURFACE_ONE_FOLDER}`;
            const entryNodes = this.listOneEntriesDirectory(oneRootPath, identity, oneEntries, tail);
            if (tail.length === 0 && oneFacets.length > 0) {
                const facetNodes = await this.listFacetFiles(sources, oneRootPath, identity, oneFacets);
                return sortNodes([...entryNodes, ...facetNodes]);
            }
            return entryNodes;
        }

        const group = childGroups.find(candidate => candidate.name === head);
        if (!group) return [];

        const groupPath = `${nodePath}/${group.name}`;
        if (group.kind === 'facets') {
            if (tail.length > 0) return [];
            return sortNodes(await this.listFacetFiles(sources, groupPath, identity, group.facets));
        }

        const named = await createStableProjectionNames(
            group.nodes.map(child => ({
                id: `${child.identity.type} ${child.identity.id}`,
                name: child.identity.displayName
            }))
        );
        const nameById = new Map(named.map(entry => [entry.value.id, entry.filename]));

        if (tail.length === 0) {
            return sortNodes(group.nodes.map(child => {
                const folderName = nameById.get(`${child.identity.type} ${child.identity.id}`)!;
                const createdMs = validTimestamp(child.identity.createdAtMs);
                const modifiedMs = validTimestamp(child.identity.updatedAtMs);
                return {
                    path: `${groupPath}/${folderName}`,
                    parentPath: groupPath,
                    name: folderName,
                    kind: 'directory' as const,
                    surfaceType: child.identity.type,
                    ...(createdMs !== undefined ? {createdMs} : {}),
                    ...(modifiedMs !== undefined ? {modifiedMs} : {})
                };
            }));
        }

        const [childFolder, ...childRest] = tail;
        const child = group.nodes.find(
            candidate => nameById.get(`${candidate.identity.type} ${candidate.identity.id}`) === childFolder
        );
        if (!child) return [];

        return this.listSurfaceNode(
            sources,
            `${groupPath}/${childFolder}`,
            child.identity,
            child.facets,
            child.oneEntries ?? [],
            child.childGroups ?? [],
            childRest
        );
    }

    private async renderSingleFacet(
        identity: SurfaceIdentity,
        facet: SurfaceFacet
    ): Promise<Uint8Array> {
        if (facet.kind === 'blob') {
            const buffer = await readBlobAsArrayBuffer(facet.blobHash as never);
            return new Uint8Array(buffer);
        }
        switch (facet.kind) {
            case 'bytes': {
                const buffer = await facet.render();
                return new Uint8Array(buffer);
            }
            case 'text':
                return encodeUtf8(await facet.render());
            case 'json':
                return encodeUtf8(`${JSON.stringify(await facet.render(), null, 2)}\n`);
            case 'html': {
                const bodyHtml = await facet.render(this.theme);
                const doc = this.theme.renderHtmlDocument({
                    title: identity.displayName,
                    eyebrow: identity.type,
                    ...(facet.subtitle ? {subtitle: facet.subtitle} : {}),
                    bodyHtml
                });
                return encodeUtf8(doc);
            }
            case 'svg':
                return encodeUtf8(await facet.render(this.theme));
            case 'table': {
                const workbook = await facet.render();
                return new Uint8Array(encodeSurfaceWorkbookToCsv(workbook));
            }
            default:
                throw new Error(`Unsupported facet kind for ${identity.displayName}`);
        }
    }

    private async findAndRenderFacet(
        identity: SurfaceIdentity,
        facets: readonly SurfaceFacet[],
        filename: string,
        fullPath: string
    ): Promise<Uint8Array> {
        const plannedNames = await createStableProjectionNames(
            facets.map(facet => ({id: facet.facetId, name: plannedFacetName(facet)}))
        );
        const match = plannedNames.find(entry => entry.filename === filename);
        if (!match) {
            throw new Error(`File not found: ${fullPath}`);
        }
        const facet = facets.find(candidate => candidate.facetId === match.value.id);
        if (!facet) {
            throw new Error(`File not found: ${fullPath}`);
        }
        return this.renderSingleFacet(identity, facet);
    }

    private async readSurfaceNode(
        identity: SurfaceIdentity,
        facets: readonly SurfaceFacet[],
        oneEntries: readonly SurfaceOneEntry[],
        childGroups: readonly SurfaceChildGroup[],
        relSegments: string[],
        fullPath: string
    ): Promise<Uint8Array> {
        if (relSegments.length === 0) {
            throw new Error(`Not a file: ${fullPath}`);
        }
        const visibleFacets = facets.filter(facet => !isHealthInteropFacet(identity, facet));
        const oneFacets = facets.filter(facet => isHealthInteropFacet(identity, facet));
        const [head, ...tail] = relSegments;

        if (head === SURFACE_ONE_FOLDER) {
            const targetRel = tail.join('/');
            const entry = oneEntries.find(candidate => splitCanonicalPath(candidate.path).join('/') === targetRel);
            if (entry) {
                const rendered = await entry.render();
                const text = entry.kind === 'text'
                    ? String(rendered)
                    : `${JSON.stringify(rendered, null, 2)}\n`;
                return encodeUtf8(text);
            }
            if (tail.length === 1 && oneFacets.length > 0) {
                return this.findAndRenderFacet(identity, oneFacets, tail[0], fullPath);
            }
            throw new Error(`ONE inspection entry not found: ${fullPath}`);
        }

        if (tail.length === 0) {
            return this.findAndRenderFacet(identity, visibleFacets, head, fullPath);
        }

        const group = childGroups.find(candidate => candidate.name === head);
        if (!group) {
            throw new Error(`File not found: ${fullPath}`);
        }

        if (group.kind === 'facets') {
            if (tail.length !== 1) {
                throw new Error(`File not found: ${fullPath}`);
            }
            return this.findAndRenderFacet(identity, group.facets, tail[0], fullPath);
        }

        const named = await createStableProjectionNames(
            group.nodes.map(child => ({
                id: `${child.identity.type} ${child.identity.id}`,
                name: child.identity.displayName
            }))
        );
        const nameById = new Map(named.map(entry => [entry.value.id, entry.filename]));
        const [childFolder, ...childRest] = tail;
        const child = group.nodes.find(
            candidate => nameById.get(`${candidate.identity.type} ${candidate.identity.id}`) === childFolder
        );
        if (!child) {
            throw new Error(`Folder not found: ${fullPath}`);
        }
        return this.readSurfaceNode(
            child.identity,
            child.facets,
            child.oneEntries ?? [],
            child.childGroups ?? [],
            childRest,
            fullPath
        );
    }
}
