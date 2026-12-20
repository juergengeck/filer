import {strict as assert} from 'node:assert';
import test from 'node:test';
import '@refinio/one.core/lib/system/load-nodejs.js';
import {importBundled} from './helpers/bundle.mjs';

const OWNER_ID = '11'.repeat(32);
const ROOT_MANIFEST = '22'.repeat(32);
const DAY_MANIFEST = '33'.repeat(32);
const INTERACTION_HASH = '44'.repeat(32);
const MESSAGE_HASH = '55'.repeat(32);
const CHAT_CONTENT_HASH = '66'.repeat(32);
const DESCRIPTOR_HASH = '77'.repeat(32);
const PHOTO_BLOB_HASH = '88'.repeat(32);
const NOTE_BLOB_HASH = '99'.repeat(32);

test('MobileFilerReader reads ONE strictly on demand: root and /Chats listing do zero message or file decoding', async () => {
    const readObjectCalls = [];
    const blobReads = [];
    let topicEnterCalls = 0;
    let filesGetEntriesCalls = 0;

    const objects = new Map([
        [ROOT_MANIFEST, {
            $type$: 'GlueTrieSubtreeManifest',
            owner: OWNER_ID,
            key: 'root',
            children: new Set([DAY_MANIFEST])
        }],
        [DAY_MANIFEST, {
            $type$: 'GlueTrieSubtreeManifest',
            owner: OWNER_ID,
            key: '2026-12-18',
            entries: new Set([INTERACTION_HASH])
        }],
        [INTERACTION_HASH, {
            $type$: 'MessageInteraction',
            message: MESSAGE_HASH,
            person: OWNER_ID,
            updatedAt: 1797619000000
        }],
        [MESSAGE_HASH, {
            $type$: 'Message',
            author: OWNER_ID,
            senderName: 'gecko',
            created: 1797619000000,
            content: CHAT_CONTENT_HASH,
            attachments: [DESCRIPTOR_HASH]
        }],
        [CHAT_CONTENT_HASH, {
            $type$: 'ChatMessage',
            text: 'On demand only!'
        }],
        [DESCRIPTOR_HASH, {
            $type$: 'BlobDescriptor',
            data: PHOTO_BLOB_HASH,
            name: 'photo.jpeg',
            type: 'image/jpeg',
            size: 4096
        }]
    ]);

    globalThis.__lazyReaderTest = {objects, readObjectCalls, blobReads};
    try {
        const {MobileFilerReader} = await importBundled('../../src/runtime/mobile-filer-reader.ts', {
            '@refinio/one.core/lib/system/crypto-helpers.js': `
                import {createHash} from 'node:crypto';
                export async function sha256(bytes) {
                    return new Uint8Array(createHash('sha256').update(bytes).digest());
                }
                export async function createCryptoHash(text) {
                    return createHash('sha256').update(String(text)).digest('hex');
                }
            `,
            '@refinio/one.core/lib/util/arraybuffer-to-and-from-hex-string.js': `
                export function uint8arrayToHexString(bytes) {
                    return Buffer.from(bytes).toString('hex');
                }
            `,
            '@refinio/one.core/lib/reverse-map-query.js': `
                export async function getAllEntries(id, type) {
                    if (type === 'GlueTrieSubtreeManifest' && id === '${OWNER_ID}') {
                        return ['${ROOT_MANIFEST}'];
                    }
                    return [];
                }
            `,
            '@refinio/one.core/lib/storage-unversioned-objects.js': `
                export async function getObject(hash) {
                    globalThis.__lazyReaderTest.readObjectCalls.push(hash);
                    const obj = globalThis.__lazyReaderTest.objects.get(hash);
                    if (!obj) throw new Error('missing ' + hash);
                    return obj;
                }
                export async function storeUnversionedObject() { throw new Error('unused'); }
            `,
            '@refinio/one.core/lib/storage-versioned-objects.js': `
                export async function getIdObject(id) {
                    if (id === '${OWNER_ID}') return {$type$: 'Person', email: 'gecko@glue.one'};
                    throw new Error('missing id ' + id);
                }
                export async function getObjectByIdHash() { throw new Error('not found'); }
                export function isMissingVersionHeadError() { return true; }
                export async function storeIdObject() { throw new Error('unused'); }
                export async function storeVersionedObject() { throw new Error('unused'); }
            `,
            '@refinio/one.core/lib/system/storage-base.js': `
                export async function exists(hash) {
                    return hash === '${PHOTO_BLOB_HASH}' || hash === '${NOTE_BLOB_HASH}';
                }
                export async function fileSize() { return 0; }
            `,
            '@refinio/one.core/lib/storage-blob.js': `
                export async function readBlobAsArrayBuffer(hash) {
                    globalThis.__lazyReaderTest.blobReads.push(hash);
                    const bytes = new TextEncoder().encode('hello from ' + hash.slice(0, 6));
                    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
                }
                export async function readBlobRange() { return new ArrayBuffer(0); }
            `,
            '@refinio/one.core/lib/util/object.js': `
                export async function calculateIdHashOfObj() { return '${'aa'.repeat(32)}'; }
            `
        });

        const fakeLeute = {
            getPersonName: async id => (id === OWNER_ID ? 'gecko' : 'N/A'),
            getDefaultProfileDisplayName: async id => (id === OWNER_ID ? 'gecko' : 'N/A'),
            me: async () => ({
                mainIdentity: async () => OWNER_ID,
                alternateIdentities: async () => [],
                mainProfile: async () => ({
                    idHash: 'cc'.repeat(32),
                    descriptionsOfType: type => type === 'PersonName' ? [{name: 'gecko'}] : []
                })
            }),
            others: async () => []
        };

        const fakeTopicModel = {
            topics: {
                allWithIdHash: async () => [{
                    idHash: 'ab'.repeat(32),
                    topic: {displayName: 'Project Chat'}
                }]
            },
            enterTopicRoom: async () => {
                topicEnterCalls += 1;
                return {retrieveAllMessages: async () => []};
            }
        };

        const fakeOwnedFiles = {
            getEntries: async () => {
                filesGetEntriesCalls += 1;
                return [{
                    hash: 'dd'.repeat(32),
                    entry: {
                        $type$: 'FilerStoredEntry',
                        path: '/welcome.txt',
                        kind: 'file',
                        size: 17,
                        blob: NOTE_BLOB_HASH
                    }
                }];
            }
        };

        const reader = new MobileFilerReader(() => ({
            ownerId: OWNER_ID,
            ownerEmail: 'gecko@glue.one',
            leute: fakeLeute,
            ownedFiles: fakeOwnedFiles,
            topicModel: fakeTopicModel,
            folderModes: {files: 'visible', fotos: 'auto', 'health.flexibel': 'auto'},
            isBlobAvailable: async hash => hash === PHOTO_BLOB_HASH || hash === NOTE_BLOB_HASH
        }));

        // 1. Listing '/' must do ZERO ONE storage reads!
        const rootNodes = await reader.listDirectory('/');
        assert.deepEqual(
            rootNodes.map(n => n.path).sort(),
            ['/Bilder', '/Chats', '/Files', '/Gesundheit', '/contacts']
        );
        assert.equal(readObjectCalls.length, 0);
        assert.equal(filesGetEntriesCalls, 0);
        assert.equal(topicEnterCalls, 0);

        // 2. Listing '/Gesundheit' must also do ZERO ONE reads or certificate verifications!
        const healthSections = await reader.listDirectory('/Gesundheit');
        assert.deepEqual(
            healthSections.map(n => n.name),
            ['Studies', 'Patients', 'Questionnaires', 'Certificates']
        );
        assert.equal(readObjectCalls.length, 0);

        // 3. Listing '/Chats' lists chat folders WITHOUT entering topic rooms or walking glue subtrees!
        const chatFolders = await reader.listDirectory('/Chats');
        assert.deepEqual(
            chatFolders.map(n => n.name),
            ['glue.one (gecko)', 'Project Chat']
        );
        assert.equal(topicEnterCalls, 0);
        assert.equal(readObjectCalls.length, 0);
        assert.equal(filesGetEntriesCalls, 0);

        // 4. Opening ONE specific chat folder loads ONLY that chat's messages (still not Project Chat!).
        const glueChatFiles = await reader.listDirectory('/Chats/glue.one (gecko)');
        assert.ok(glueChatFiles.some(n => n.name === 'chat.html' && n.storageKind === 'rendered'));
        assert.ok(glueChatFiles.some(n => n.name === 'chat.md' && n.storageKind === 'rendered'));
        assert.ok(glueChatFiles.some(n => n.name === 'attachments' && n.kind === 'directory'));
        assert.ok(glueChatFiles.some(n => n.name === 'one' && n.kind === 'directory'));
        assert.equal(topicEnterCalls, 0);
        assert.equal(blobReads.length, 0);

        // 5. Reading chat.html renders ONLY chat.html on demand.
        const htmlBytes = await reader.readFile('/Chats/glue.one (gecko)/chat.html');
        assert.match(new TextDecoder().decode(htmlBytes), /On demand only!/);

        // 6. Reading a BLOB in /Files reads ONLY that BLOB.
        const fileNodes = await reader.listDirectory('/Files');
        assert.equal(fileNodes.length, 1);
        assert.equal(fileNodes[0].path, '/Files/welcome.txt');
        const noteBytes = await reader.readFile('/Files/welcome.txt');
        assert.equal(new TextDecoder().decode(noteBytes), `hello from ${NOTE_BLOB_HASH.slice(0, 6)}`);
        assert.deepEqual(blobReads, [NOTE_BLOB_HASH]);

        // 7. Reading a contact vCard renders ONLY that contact's vCard on demand.
        const contactFiles = await reader.listDirectory('/contacts/gecko');
        assert.ok(contactFiles.some(n => n.name === 'gecko.vcf'));
        const vcard = new TextDecoder().decode(await reader.readFile('/contacts/gecko/gecko.vcf'));
        assert.match(vcard, /FN:gecko/);
    } finally {
        delete globalThis.__lazyReaderTest;
    }
});

test('buildFilerFilesOnlyCatalog projects only zero-copy /Files BLOBs without touching chats, contacts, or health', async () => {
    const {buildFilerFilesOnlyCatalog} = await importBundled('../../src/runtime/mobile-catalog-sources.ts', {
        '@refinio/one.core/lib/system/crypto-helpers.js': `
            import {createHash} from 'node:crypto';
            export async function sha256(bytes) {
                return new Uint8Array(createHash('sha256').update(bytes).digest());
            }
            export async function createCryptoHash(text) {
                return createHash('sha256').update(String(text)).digest('hex');
            }
        `,
        '@refinio/one.core/lib/util/arraybuffer-to-and-from-hex-string.js': `
            export function uint8arrayToHexString(bytes) {
                return Buffer.from(bytes).toString('hex');
            }
        `,
        '@refinio/one.core/lib/storage-versioned-objects.js': `
            export async function getIdObject() { throw new Error('must not touch Person'); }
            export async function getObjectByIdHash() { throw new Error('not found'); }
            export function isMissingVersionHeadError() { return true; }
            export async function storeIdObject() { throw new Error('unused'); }
            export async function storeVersionedObject() { throw new Error('unused'); }
        `,
        '@refinio/one.core/lib/storage-unversioned-objects.js': `
            export async function getObject() { throw new Error('must not touch unversioned objects'); }
            export async function storeUnversionedObject() { throw new Error('unused'); }
        `,
        '@refinio/one.core/lib/reverse-map-query.js': `
            export async function getAllEntries() { throw new Error('must not query reverse maps'); }
        `,
        '@refinio/one.core/lib/system/storage-base.js': `
            export async function exists(hash) { return hash === '${NOTE_BLOB_HASH}'; }
            export async function fileSize() { return 0; }
        `,
        '@refinio/one.core/lib/storage-blob.js': `
            export async function readBlobAsArrayBuffer() { return new ArrayBuffer(0); }
            export async function readBlobRange() { return new ArrayBuffer(0); }
        `,
        '@refinio/one.core/lib/util/object.js': `
            export async function calculateIdHashOfObj() { return '${'aa'.repeat(32)}'; }
        `
    });

    const catalog = await buildFilerFilesOnlyCatalog({
        ownerId: OWNER_ID,
        ownedFiles: {
            getEntries: async () => [{
                hash: 'dd'.repeat(32),
                entry: {
                    $type$: 'FilerStoredEntry',
                    path: '/welcome.txt',
                    kind: 'file',
                    size: 11,
                    blob: NOTE_BLOB_HASH
                }
            }]
        },
        folderModes: {files: 'visible', fotos: 'auto', 'health.flexibel': 'auto'},
        isBlobAvailable: async hash => hash === NOTE_BLOB_HASH
    });

    const paths = catalog.items.map(i => i.path);
    assert.deepEqual(paths, ['/Files', '/Files/welcome.txt']);
    assert.equal(catalog.renderedBytesByPath.size, 0);
    assert.equal(catalog.contents.get('/Files/welcome.txt')?.kind, 'one_blob');
});
