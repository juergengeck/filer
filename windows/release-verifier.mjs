#!/usr/bin/env node
/**
 * Cryptographic verifier and verified downloader for Refinio 42 signed release
 * manifests (`current-release.json`), matching macOS `ReleaseManifestVerifier.swift`
 * byte-for-byte. Uses Node's native `node:crypto` Ed25519 + SHA-256 so Windows
 * (`.NET Framework 4.8` host) shares the exact same fail-closed trust model.
 */
import {createHash, createPublicKey, verify as cryptoVerify} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_MANIFEST_URL = 'https://refinio.one/downloads/filer/current-release.json';
export const DEFAULT_DOWNLOADS_URL = 'https://refinio.one/downloads/';
/** Pinned 42 release root Ed25519 public key (fingerprint b0b99db40b635d8a). */
export const PINNED_RELEASE_ROOT_PUBLIC_KEY = '5e76f9484830a557134fe10abb240f066838cd20461a7fe4fc892a612cf84a20';
export const MAX_MANIFEST_BYTES = 1024 * 1024;
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;

// SubjectPublicKeyInfo (SPKI) DER prefix for a raw 32-byte Ed25519 public key.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function hexToBuffer(hex, label) {
    if (typeof hex !== 'string' || !/^[0-9a-f]+$/i.test(hex.trim()) || hex.trim().length % 2 !== 0) {
        throw new Error(`Invalid hex string for ${label}`);
    }
    return Buffer.from(hex.trim(), 'hex');
}

export function sha256Hex(data) {
    return createHash('sha256').update(data).digest('hex');
}

export function rootFingerprint(publicKeyHex) {
    return sha256Hex(hexToBuffer(publicKeyHex, 'releaseRootPublicKey')).slice(0, 16);
}

export function parseSemanticVersion(value) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value ?? '').trim());
    if (!match) return null;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        prerelease: match[4] ?? null,
        raw: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`,
    };
}

export function compareSemanticVersions(a, b) {
    const left = typeof a === 'string' ? parseSemanticVersion(a) : a;
    const right = typeof b === 'string' ? parseSemanticVersion(b) : b;
    if (!left || !right) throw new Error('Invalid semantic version comparison');
    for (const field of ['major', 'minor', 'patch']) {
        if (left[field] !== right[field]) return left[field] - right[field];
    }
    if (left.prerelease === right.prerelease) return 0;
    if (left.prerelease === null) return 1;
    if (right.prerelease === null) return -1;
    return left.prerelease.localeCompare(right.prerelease);
}

function canonicalObject(entries) {
    return `{${entries.map(([key, raw]) => `${JSON.stringify(key)}:${raw}`).join(',')}}`;
}

export function computeArtifactLeafHash(channel, releaseVersion, artifact) {
    const json = canonicalObject([
        ['channel', JSON.stringify(channel)],
        ['releaseVersion', JSON.stringify(releaseVersion)],
        ['platform', JSON.stringify(artifact.platform)],
        ['arch', JSON.stringify(artifact.arch)],
        ['label', JSON.stringify(artifact.label)],
        ['stableUrl', JSON.stringify(artifact.stableUrl)],
        ['sourceFilename', JSON.stringify(artifact.sourceFilename)],
        ['sizeBytes', String(artifact.sizeBytes)],
        ['sha256', JSON.stringify(artifact.sha256)],
        ['packageMetadataHash', JSON.stringify(artifact.packageMetadataHash)],
        ['signatureChain', JSON.stringify(artifact.signatureChain ?? '')],
    ]);
    return sha256Hex(Buffer.from(json, 'utf8'));
}

export function computeManifestHash(manifest) {
    const sorted = [...manifest.artifacts].sort((left, right) =>
        left.platform.localeCompare(right.platform)
        || left.arch.localeCompare(right.arch)
        || left.stableUrl.localeCompare(right.stableUrl)
        || left.sourceFilename.localeCompare(right.sourceFilename));
    const encodedArtifacts = sorted.map(artifact => {
        const encodedProof = (artifact.merkleProof ?? []).map(step => canonicalObject([
            ['siblingHash', JSON.stringify(step.siblingHash)],
            ['position', JSON.stringify(step.position)],
        ])).join(',');
        return canonicalObject([
            ['platform', JSON.stringify(artifact.platform)],
            ['arch', JSON.stringify(artifact.arch)],
            ['label', JSON.stringify(artifact.label)],
            ['stableUrl', JSON.stringify(artifact.stableUrl)],
            ['sourceFilename', JSON.stringify(artifact.sourceFilename)],
            ['sizeBytes', String(artifact.sizeBytes)],
            ['sha256', JSON.stringify(artifact.sha256)],
            ['packageMetadataHash', JSON.stringify(artifact.packageMetadataHash)],
            ['signatureChain', JSON.stringify(artifact.signatureChain ?? '')],
            ['leafHash', JSON.stringify(artifact.leafHash)],
            ['merkleProof', `[${encodedProof}]`],
        ]);
    }).join(',');
    const json = canonicalObject([
        ['schemaVersion', '1'],
        ['channel', JSON.stringify(manifest.channel)],
        ['releaseVersion', JSON.stringify(manifest.releaseVersion)],
        ['publishedAt', JSON.stringify(manifest.publishedAt)],
        ['releaseRootPublicKey', JSON.stringify(manifest.releaseRootPublicKey)],
        ['releaseRootFingerprint', JSON.stringify(manifest.releaseRootFingerprint)],
        ['merkleRoot', JSON.stringify(manifest.merkleRoot)],
        ['artifacts', `[${encodedArtifacts}]`],
    ]);
    return sha256Hex(Buffer.from(json, 'utf8'));
}

export function verifyMerkleProof(leafHash, proof, expectedRootHash) {
    let current = hexToBuffer(leafHash, 'leafHash');
    for (const step of proof ?? []) {
        const sibling = hexToBuffer(step.siblingHash, 'siblingHash');
        if (step.position === 'left') {
            current = createHash('sha256').update(Buffer.concat([sibling, current])).digest();
        } else if (step.position === 'right') {
            current = createHash('sha256').update(Buffer.concat([current, sibling])).digest();
        } else {
            throw new Error(`Invalid Merkle proof position: ${step.position}`);
        }
    }
    return current.toString('hex') === String(expectedRootHash ?? '').trim().toLowerCase();
}

export function verifyEd25519(payloadBuffer, signatureHex, publicKeyHex) {
    const rawKey = hexToBuffer(publicKeyHex, 'ed25519PublicKey');
    if (rawKey.length !== 32) throw new Error('Ed25519 public key must be 32 bytes');
    const sig = hexToBuffer(signatureHex, 'ed25519Signature');
    const keyObject = createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, rawKey]),
        format: 'der',
        type: 'spki',
    });
    return cryptoVerify(null, payloadBuffer, keyObject, sig);
}

export function verifySignatureChain(chain, expectedDataHash, pinnedRootPublicKey, nowMs = Date.now()) {
    const rootKeyHex = String(chain?.rootPublicKey ?? '').trim().toLowerCase();
    if (rootKeyHex !== pinnedRootPublicKey) {
        throw new Error('Signature chain root key does not match the pinned release root.');
    }
    const cert = chain.publisherCert;
    if (!cert || String(cert.issuerPublicKey ?? '').toLowerCase() !== rootKeyHex) {
        throw new Error('Publisher certificate issuer does not match the release root.');
    }
    if (!cert.claims?.canSign || !Array.isArray(cert.claims.purposes) || cert.claims.purposes.length !== 1 || cert.claims.purposes[0] !== 'signing') {
        throw new Error('Publisher certificate lacks signing capability.');
    }
    if (nowMs < cert.validFrom) throw new Error('Publisher certificate is not yet valid.');
    if (nowMs > cert.validUntil) throw new Error('Publisher certificate has expired.');

    const claimsJson = canonicalObject([
        ['canSign', cert.claims.canSign ? 'true' : 'false'],
        ['purposes', `[${cert.claims.purposes.map(p => JSON.stringify(p)).join(',')}]`],
    ]);
    const certPayload = [
        cert.subject,
        cert.subjectPublicKey,
        cert.issuerPublicKey,
        String(cert.validFrom),
        String(cert.validUntil),
        claimsJson,
    ].join('|');
    if (!verifyEd25519(Buffer.from(certPayload, 'utf8'), cert.signature, rootKeyHex)) {
        throw new Error('Publisher certificate signature is invalid.');
    }

    const pkg = chain.packageSignature;
    if (!pkg || String(pkg.dataHash ?? '').toLowerCase() !== expectedDataHash.toLowerCase()) {
        throw new Error('Package signature hash does not match the expected payload hash.');
    }
    if (String(pkg.publisherPublicKey ?? '').toLowerCase() !== String(cert.subjectPublicKey ?? '').toLowerCase()) {
        throw new Error('Package signature key does not match the publisher certificate.');
    }
    const packagePayload = [pkg.dataHash, pkg.publisherPublicKey, String(pkg.signedAt)].join('|');
    if (!verifyEd25519(Buffer.from(packagePayload, 'utf8'), pkg.signature, cert.subjectPublicKey)) {
        throw new Error('Package Ed25519 signature is invalid.');
    }
}

export function selectPlatformArtifact(artifacts, platform = 'windows', arch = process.arch === 'arm64' ? 'arm64' : 'x64') {
    const candidates = artifacts.filter(item => String(item.platform ?? '').toLowerCase() === platform.toLowerCase());
    return candidates.find(item => String(item.arch ?? '').toLowerCase() === arch.toLowerCase())
        ?? candidates.find(item => String(item.arch ?? '').toLowerCase() === 'universal')
        ?? null;
}

/** Verify a Refinio signed release manifest and select the verified artifact for the target platform. */
export function verifyReleaseManifest(manifest, options = {}) {
    const pinnedRoot = String(options.pinnedRootPublicKey ?? PINNED_RELEASE_ROOT_PUBLIC_KEY).trim().toLowerCase();
    const allowedHost = String(options.allowedHost ?? 'refinio.one').trim().toLowerCase();
    const nowMs = options.nowMs ?? Date.now();
    const platform = options.platform ?? 'windows';
    const arch = options.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64');

    if (!manifest || manifest.schemaVersion !== 1) {
        throw new Error(`Unsupported release manifest schemaVersion: ${manifest?.schemaVersion}`);
    }
    if (!['latest', 'preview'].includes(manifest.channel)) {
        throw new Error(`Unsupported release channel: ${manifest.channel}`);
    }
    const version = parseSemanticVersion(manifest.releaseVersion);
    if (!version) throw new Error(`Invalid release version: ${manifest.releaseVersion}`);

    const manifestRoot = String(manifest.releaseRootPublicKey ?? '').trim().toLowerCase();
    if (manifestRoot !== pinnedRoot) {
        throw new Error('Release root public key does not match the pinned Refinio release root.');
    }
    const expectedFp = rootFingerprint(manifestRoot);
    if (String(manifest.releaseRootFingerprint ?? '').toLowerCase() !== expectedFp) {
        throw new Error('Release root fingerprint does not match the release root public key.');
    }
    if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
        throw new Error('Release manifest contains no artifacts.');
    }

    for (const artifact of manifest.artifacts) {
        const expectedLeaf = computeArtifactLeafHash(manifest.channel, manifest.releaseVersion, artifact);
        if (String(artifact.leafHash ?? '').toLowerCase() !== expectedLeaf) {
            throw new Error(`Artifact leaf hash mismatch for ${artifact.sourceFilename}.`);
        }
        if (!verifyMerkleProof(expectedLeaf, artifact.merkleProof, manifest.merkleRoot)) {
            throw new Error(`Merkle proof failed for ${artifact.sourceFilename}.`);
        }
        const chain = typeof artifact.signatureChain === 'string' && artifact.signatureChain
            ? JSON.parse(artifact.signatureChain)
            : null;
        if (!chain) throw new Error(`Artifact signature chain is missing for ${artifact.sourceFilename}.`);
        verifySignatureChain(chain, artifact.sha256, pinnedRoot, nowMs);
    }

    if (manifest.manifestSignatureChain) {
        const manifestChain = typeof manifest.manifestSignatureChain === 'string'
            ? JSON.parse(manifest.manifestSignatureChain)
            : manifest.manifestSignatureChain;
        const manifestHash = computeManifestHash(manifest);
        verifySignatureChain(manifestChain, manifestHash, pinnedRoot, nowMs);
    }

    const artifact = selectPlatformArtifact(manifest.artifacts, platform, arch);
    if (!artifact) throw new Error(`Release ${version.raw} contains no artifact for ${platform}/${arch}.`);
    if (!Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0 || artifact.sizeBytes > MAX_ARTIFACT_BYTES) {
        throw new Error(`Invalid artifact size: ${artifact.sizeBytes}`);
    }
    const downloadUrl = new URL(artifact.stableUrl);
    if (downloadUrl.protocol !== 'https:' || downloadUrl.hostname.toLowerCase() !== allowedHost) {
        throw new Error(`Refusing artifact URL outside https://${allowedHost}: ${artifact.stableUrl}`);
    }
    const safeFilename = path.basename(artifact.sourceFilename);
    if (!safeFilename || safeFilename !== artifact.sourceFilename || safeFilename.includes('..')) {
        throw new Error(`Unsafe artifact filename: ${artifact.sourceFilename}`);
    }

    return {
        version: version.raw,
        channel: manifest.channel,
        publishedAt: manifest.publishedAt,
        rootFingerprint: expectedFp,
        artifact: {
            platform: artifact.platform,
            arch: artifact.arch,
            label: artifact.label,
            sourceFilename: safeFilename,
            stableUrl: downloadUrl.toString(),
            sizeBytes: artifact.sizeBytes,
            sha256: String(artifact.sha256).toLowerCase(),
        },
    };
}

/** Download a verified release artifact into `targetDir`, checking size and exact SHA-256 before moving into place. */
export async function downloadVerifiedArtifact(verifiedRelease, targetDir, fetchImpl = globalThis.fetch) {
    await mkdir(targetDir, {recursive: true});
    const finalPath = path.join(targetDir, verifiedRelease.artifact.sourceFilename);
    const tempPath = `${finalPath}.downloading-${process.pid}-${Date.now()}`;
    const response = await fetchImpl(verifiedRelease.artifact.stableUrl);
    if (!response.ok || !response.body) {
        throw new Error(`Failed to download update artifact (HTTP ${response.status})`);
    }
    const hash = createHash('sha256');
    const out = createWriteStream(tempPath);
    let totalBytes = 0;
    try {
        for await (const chunk of response.body) {
            const buf = Buffer.from(chunk);
            totalBytes += buf.byteLength;
            if (totalBytes > verifiedRelease.artifact.sizeBytes || totalBytes > MAX_ARTIFACT_BYTES) {
                throw new Error('Downloaded update exceeded expected artifact size');
            }
            hash.update(buf);
            if (!out.write(buf)) {
                await new Promise(resolve => out.once('drain', resolve));
            }
        }
        await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
        if (totalBytes !== verifiedRelease.artifact.sizeBytes) {
            throw new Error(`Update size mismatch: expected ${verifiedRelease.artifact.sizeBytes}, received ${totalBytes}`);
        }
        const actualSha256 = hash.digest('hex');
        if (actualSha256 !== verifiedRelease.artifact.sha256) {
            throw new Error(`Update SHA-256 mismatch: expected ${verifiedRelease.artifact.sha256}, received ${actualSha256}`);
        }
        await rename(tempPath, finalPath);
        return {filePath: finalPath, sha256: actualSha256, sizeBytes: totalBytes};
    } catch (error) {
        out.destroy();
        await rm(tempPath, {force: true}).catch(() => {});
        throw error;
    }
}

async function fetchManifestJson(manifestUrl = DEFAULT_MANIFEST_URL, fetchImpl = globalThis.fetch) {
    const response = await fetchImpl(manifestUrl);
    if (!response.ok) throw new Error(`Release manifest request failed (HTTP ${response.status})`);
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) {
        throw new Error('Release manifest exceeds 1 MiB limit');
    }
    return JSON.parse(text);
}

async function runCli() {
    const [command, currentVersion, targetDir] = process.argv.slice(2);
    const manifestUrl = process.env.ONEFILER_RELEASE_MANIFEST_URL || DEFAULT_MANIFEST_URL;
    if (command === 'check') {
        const manifest = await fetchManifestJson(manifestUrl);
        const verified = verifyReleaseManifest(manifest, {platform: 'windows'});
        const updateAvailable = currentVersion
            ? compareSemanticVersions(verified.version, currentVersion) > 0
            : true;
        process.stdout.write(`${JSON.stringify({status: updateAvailable ? 'updateAvailable' : 'upToDate', ...verified})}\n`);
        return;
    }
    if (command === 'download') {
        if (!targetDir) throw new Error('Usage: release-verifier.mjs download <currentVersion> <targetDir>');
        const manifest = await fetchManifestJson(manifestUrl);
        const verified = verifyReleaseManifest(manifest, {platform: 'windows'});
        if (currentVersion && compareSemanticVersions(verified.version, currentVersion) <= 0) {
            process.stdout.write(`${JSON.stringify({status: 'upToDate', ...verified})}\n`);
            return;
        }
        const saved = await downloadVerifiedArtifact(verified, targetDir);
        process.stdout.write(`${JSON.stringify({status: 'readyToInstall', ...verified, ...saved})}\n`);
        return;
    }
    throw new Error('Usage: release-verifier.mjs <check|download> <currentVersion> [targetDir]');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch(error => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
    });
}
