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

test('buildFilerMobileCatalog projects synced glue.one posts, attachments, contacts, and /Files via datatype surfaces', async () => {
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
            text: 'Yeeehaaawh'
        }],
        [DESCRIPTOR_HASH, {
            $type$: 'BlobDescriptor',
            data: PHOTO_BLOB_HASH,
            name: 'C201300A-4EFE-4F6A-9710-B2FDE0879917.jpeg',
            type: 'image/jpeg',
            size: 102400
        }]
    ]);

    globalThis.__mobileCatalogTestObjects = objects;
    try {
        const {buildFilerMobileCatalog} = await importBundled('../../src/runtime/mobile-catalog-sources.ts', {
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
                    const obj = globalThis.__mobileCatalogTestObjects.get(hash);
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
                export async function readBlobAsArrayBuffer() { return new ArrayBuffer(0); }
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

        const fakeOwnedFiles = {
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
        };

        const catalog = await buildFilerMobileCatalog({
            ownerId: OWNER_ID,
            ownerEmail: 'gecko@glue.one',
            leute: fakeLeute,
            ownedFiles: fakeOwnedFiles,
            folderModes: {files: 'visible', fotos: 'auto', 'health.flexibel': 'auto'},
            isBlobAvailable: async hash => hash === PHOTO_BLOB_HASH || hash === NOTE_BLOB_HASH
        });

        const paths = new Set(catalog.items.map(item => item.path));
        assert.ok(paths.has('/Files/welcome.txt'));
        assert.ok(paths.has('/contacts/gecko/gecko.vcf'));
        assert.ok(paths.has('/contacts/gecko/card.svg'));
        assert.ok(paths.has('/Chats/glue.one (gecko)/chat.html'));
        assert.ok(paths.has('/Chats/glue.one (gecko)/chat.md'));
        assert.ok(paths.has('/Chats/glue.one (gecko)/attachments/C201300A-4EFE-4F6A-9710-B2FDE0879917.jpeg'));
        assert.ok(paths.has('/Chats/glue.one (gecko)/one/messages.json'));

        const chatHtml = new TextDecoder().decode(
            catalog.renderedBytesByPath.get('/Chats/glue.one (gecko)/chat.html')
        );
        assert.match(chatHtml, /Yeeehaaawh/);
        assert.match(chatHtml, /C201300A-4EFE-4F6A-9710-B2FDE0879917\.jpeg/);

        const vcard = new TextDecoder().decode(
            catalog.renderedBytesByPath.get('/contacts/gecko/gecko.vcf')
        );
        assert.match(vcard, /FN:gecko/);
        assert.match(vcard, /EMAIL;TYPE=self:gecko@glue\.one/);

        const photoContent = catalog.contents.get(
            '/Chats/glue.one (gecko)/attachments/C201300A-4EFE-4F6A-9710-B2FDE0879917.jpeg'
        );
        assert.equal(photoContent?.kind, 'one_blob');
        assert.equal(photoContent?.hash, PHOTO_BLOB_HASH);
    } finally {
        delete globalThis.__mobileCatalogTestObjects;
    }
});

test('buildFilerMobileCatalog excludes glue.one authority from /contacts and projects verified Flexibel clinical evidence into /Gesundheit', async () => {
    const {createSignKeyPair, sign: signBytes} = await import('@refinio/one.core/lib/crypto/sign.js');
    const {uint8arrayToHexString} = await import('@refinio/one.core/lib/util/arraybuffer-to-and-from-hex-string.js');
    const {createClinicalDataCertificate} = await import('@refinio/health.core/recipes/ClinicalEvidenceRecipes.js');

    const PATIENT_ID = 'aa'.repeat(32);
    const AUTHORITY_ID = 'bb'.repeat(32);
    const RECORD_HASH = 'cc'.repeat(32);
    const CERT_HASH = 'dd'.repeat(32);
    const SIG_HASH = 'ee'.repeat(32);
    const KEYS_HASH = 'ff'.repeat(32);
    const ROLE_EVIDENCE_HASH = '12'.repeat(32);

    const keyPair = createSignKeyPair();
    const publicSignKeyHex = uint8arrayToHexString(keyPair.publicKey);
    const signatureHex = uint8arrayToHexString(signBytes(new TextEncoder().encode(CERT_HASH), keyPair.secretKey));

    const objects = new Map([
        [KEYS_HASH, {
            $type$: 'Keys',
            owner: PATIENT_ID,
            publicKey: '00'.repeat(32),
            publicSignKey: publicSignKeyHex
        }],
        [RECORD_HASH, {
            $type$: 'SpasticityAssessment',
            assessmentId: 'spast-1',
            patientId: PATIENT_ID,
            recordedAt: '2026-12-18T12:00:00.000Z',
            numericRatingScale: 4,
            affectedRegions: ['left_leg'],
            mobilityImpact: 'moderate',
            notes: 'Mild morning stiffness'
        }],
        [CERT_HASH, createClinicalDataCertificate({
            studyId: 'flexibel-study-1',
            data: RECORD_HASH,
            subject: PATIENT_ID,
            roleSubject: PATIENT_ID,
            author: PATIENT_ID,
            authorKeys: KEYS_HASH,
            authorRole: 'patient',
            roleEvidence: ROLE_EVIDENCE_HASH,
            provenance: 'patient-entry',
            issuedAt: '2026-12-18T12:00:00.000Z',
            occurredAt: '2026-12-18T11:30:00.000Z'
        })],
        [SIG_HASH, {
            $type$: 'Signature',
            issuer: PATIENT_ID,
            data: CERT_HASH,
            signature: signatureHex
        }]
    ]);

    globalThis.__mobileCatalogTestObjects = objects;
    try {
        const {buildFilerMobileCatalog} = await importBundled('../../src/runtime/mobile-catalog-sources.ts', {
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
                export function hexToUint8Array(hex) {
                    return new Uint8Array(Buffer.from(hex, 'hex'));
                }
            `,
            '@refinio/one.core/lib/reverse-map-query.js': `
                export async function getAllEntries(id, type) {
                    if (type === 'ClinicalDataCertificate' && id === '${PATIENT_ID}') {
                        return ['${CERT_HASH}'];
                    }
                    if (type === 'Signature' && id === '${CERT_HASH}') {
                        return ['${SIG_HASH}'];
                    }
                    return [];
                }
            `,
            '@refinio/one.core/lib/storage-unversioned-objects.js': `
                export async function getObject(hash) {
                    const obj = globalThis.__mobileCatalogTestObjects.get(hash);
                    if (!obj) throw Object.assign(new Error('missing ' + hash), {name: 'FileNotFoundError'});
                    return obj;
                }
                export async function storeUnversionedObject() { throw new Error('unused'); }
            `,
            '@refinio/one.core/lib/storage-versioned-objects.js': `
                export async function getIdObject(id) {
                    if (id === '${OWNER_ID}') return {$type$: 'Person', email: 'gecko@glue.one'};
                    if (id === '${PATIENT_ID}') return {$type$: 'Person', email: 'p1@flexibel.one'};
                    if (id === '${AUTHORITY_ID}') return {$type$: 'Person', email: 'authority@glue.one'};
                    throw new Error('missing id ' + id);
                }
                export async function getObjectByIdHash() { throw new Error('not found'); }
                export function isMissingVersionHeadError() { return true; }
                export async function storeIdObject() { throw new Error('unused'); }
                export async function storeVersionedObject() { throw new Error('unused'); }
            `,
            '@refinio/one.core/lib/system/storage-base.js': `
                export async function exists() { return false; }
                export async function fileSize() { return 0; }
            `,
            '@refinio/one.core/lib/storage-blob.js': `
                export async function readBlobAsArrayBuffer() { return new ArrayBuffer(0); }
                export async function readBlobRange() { return new ArrayBuffer(0); }
            `,
            '@refinio/one.core/lib/util/object.js': `
                export async function calculateIdHashOfObj() { return '${'ab'.repeat(32)}'; }
            `
        });

        const fakeLeute = {
            getPersonName: async id => {
                if (id === OWNER_ID) return 'gecko';
                if (id === PATIENT_ID) return 'p1';
                if (id === AUTHORITY_ID) return 'Authority';
                return 'N/A';
            },
            getDefaultProfileDisplayName: async id => {
                if (id === OWNER_ID) return 'gecko';
                if (id === PATIENT_ID) return 'p1';
                if (id === AUTHORITY_ID) return 'Authority';
                return 'N/A';
            },
            me: async () => ({
                mainIdentity: async () => OWNER_ID,
                alternateIdentities: async () => [PATIENT_ID],
                mainProfile: async () => ({
                    idHash: '10'.repeat(32),
                    descriptionsOfType: type => type === 'PersonName' ? [{name: 'gecko'}] : []
                })
            }),
            others: async () => [{
                mainIdentity: async () => AUTHORITY_ID,
                mainProfile: async () => ({
                    idHash: '20'.repeat(32),
                    descriptionsOfType: type => type === 'PersonName' ? [{name: 'Authority'}] : []
                })
            }]
        };

        const fakeOwnedFiles = {
            getEntries: async () => []
        };

        const catalog = await buildFilerMobileCatalog({
            ownerId: OWNER_ID,
            ownerEmail: 'gecko@glue.one',
            leute: fakeLeute,
            ownedFiles: fakeOwnedFiles,
            authorityPersonId: AUTHORITY_ID,
            folderModes: {files: 'visible', fotos: 'auto', 'health.flexibel': 'auto'},
            isBlobAvailable: async () => false
        });

        const paths = [...catalog.items.map(item => item.path)];
        assert.ok(
            !paths.some(path => path.toLowerCase().includes('authority')),
            `Expected glue.one authority to be excluded from /contacts, saw: ${paths.filter(p => p.startsWith('/contacts')).join(', ')}`
        );

        const healthPaths = paths.filter(path => path.startsWith('/Gesundheit/'));
        assert.ok(healthPaths.length > 0, 'Expected verified Flexibel clinical evidence to project under /Gesundheit');
        assert.ok(
            healthPaths.some(path => path.includes('/Patients/') && path.endsWith('/summary.html')),
            `Expected patient clinical summary.html under /Gesundheit/Patients, saw: ${healthPaths.join(', ')}`
        );
        assert.ok(
            healthPaths.some(path => path.includes('/Patients/') && path.endsWith('.fhir.json')),
            `Expected FHIR JSON under /Gesundheit/Patients, saw: ${healthPaths.join(', ')}`
        );
        assert.ok(
            healthPaths.some(path => path.includes('/Patients/') && (path.endsWith('.csv') || path.endsWith('.svg'))),
            `Expected rendered CSV table or SVG trend under /Gesundheit/Patients, saw: ${healthPaths.join(', ')}`
        );
        assert.ok(
            healthPaths.some(path => path.startsWith('/Gesundheit/Studies/flexibel-study-1/Observations/Spasticity/') && path.endsWith('/summary.html')),
            `Expected study-level Observations/Spasticity projection under /Gesundheit/Studies/flexibel-study-1, saw: ${healthPaths.join(', ')}`
        );
        assert.ok(
            healthPaths.some(path => path.startsWith('/Gesundheit/Certificates/')),
            `Expected /Gesundheit/Certificates projection, saw: ${healthPaths.join(', ')}`
        );
    } finally {
        delete globalThis.__mobileCatalogTestObjects;
    }
});
