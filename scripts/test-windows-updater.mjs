import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign as cryptoSign} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    compareSemanticVersions,
    computeArtifactLeafHash,
    computeManifestHash,
    downloadVerifiedArtifact,
    rootFingerprint,
    sha256Hex,
    verifyReleaseManifest,
} from '../windows/release-verifier.mjs';

function makeEd25519Keypair() {
    const {publicKey, privateKey} = generateKeyPairSync('ed25519');
    const spki = publicKey.export({format: 'der', type: 'spki'});
    // Last 32 bytes of Ed25519 SPKI DER are the raw public key.
    return {publicKeyHex: spki.subarray(spki.length - 32).toString('hex'), privateKey};
}

function signHex(payload, privateKey) {
    return cryptoSign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex');
}

function buildSignedFixture(installerBytes, overrides = {}) {
    const root = makeEd25519Keypair();
    const publisher = makeEd25519Keypair();
    const nowMs = Date.UTC(2026, 11, 14, 12, 0, 0);
    const validFrom = nowMs - 86_400_000;
    const validUntil = nowMs + 86_400_000;

    const claimsJson = '{"canSign":true,"purposes":["signing"]}';
    const certPayload = [
        'refinio-release-publisher',
        publisher.publicKeyHex,
        root.publicKeyHex,
        String(validFrom),
        String(validUntil),
        claimsJson,
    ].join('|');
    const publisherCert = {
        subject: 'refinio-release-publisher',
        subjectPublicKey: publisher.publicKeyHex,
        issuerPublicKey: root.publicKeyHex,
        validFrom,
        validUntil,
        claims: {canSign: true, purposes: ['signing']},
        signature: signHex(certPayload, root.privateKey),
    };

    const signChainFor = (dataHash) => {
        const signedAt = nowMs;
        return JSON.stringify({
            rootPublicKey: root.publicKeyHex,
            publisherCert,
            packageSignature: {
                dataHash,
                publisherPublicKey: publisher.publicKeyHex,
                signedAt,
                signature: signHex(`${dataHash}|${publisher.publicKeyHex}|${signedAt}`, publisher.privateKey),
            },
        });
    };

    const artifactSha = sha256Hex(installerBytes);
    const channel = 'latest';
    const releaseVersion = overrides.releaseVersion ?? '1.2.0';
    const artifact = {
        platform: 'windows',
        arch: 'x64',
        label: 'Windows x64 Installer',
        stableUrl: overrides.stableUrl ?? 'https://refinio.one/downloads/filer/OneFiler-1.2.0-setup.exe',
        sourceFilename: 'OneFiler-1.2.0-setup.exe',
        sizeBytes: installerBytes.length,
        sha256: artifactSha,
        packageMetadataHash: sha256Hex(Buffer.from('meta')),
        signatureChain: signChainFor(artifactSha),
        merkleProof: [],
    };
    artifact.leafHash = computeArtifactLeafHash(channel, releaseVersion, artifact);

    const manifest = {
        schemaVersion: 1,
        channel,
        releaseVersion,
        publishedAt: '2026-12-14T12:00:00.000Z',
        releaseRootPublicKey: root.publicKeyHex,
        releaseRootFingerprint: rootFingerprint(root.publicKeyHex),
        merkleRoot: artifact.leafHash,
        artifacts: [artifact],
    };
    manifest.manifestSignatureChain = signChainFor(computeManifestHash(manifest));
    return {manifest, root, nowMs};
}

test('verifies a signed Windows release manifest and downloads a SHA-256 verified installer', async () => {
    const installer = Buffer.from('MZ-fake-signed-windows-installer-bytes');
    const {manifest, root, nowMs} = buildSignedFixture(installer);

    const verified = verifyReleaseManifest(manifest, {
        pinnedRootPublicKey: root.publicKeyHex,
        nowMs,
        platform: 'windows',
        arch: 'x64',
    });
    assert.equal(verified.version, '1.2.0');
    assert.equal(verified.artifact.sourceFilename, 'OneFiler-1.2.0-setup.exe');
    assert.equal(compareSemanticVersions(verified.version, '1.0.6') > 0, true);

    const tmp = await mkdtemp(path.join(os.tmpdir(), 'filer-win-update-'));
    try {
        const fakeFetch = async () => new Response(installer, {status: 200});
        const saved = await downloadVerifiedArtifact(verified, tmp, fakeFetch);
        assert.deepEqual(await readFile(saved.filePath), installer);

        // Tampered download bytes must fail closed and leave no file behind.
        const badFetch = async () => new Response(Buffer.from('MZ-tampered-bytes-different-length!!'), {status: 200});
        await assert.rejects(() => downloadVerifiedArtifact(verified, tmp, badFetch));
    } finally {
        await rm(tmp, {recursive: true, force: true});
    }
});

test('rejects untrusted root keys, expired certificates, tampered Merkle roots, and untrusted hosts', () => {
    const installer = Buffer.from('MZ-installer');
    const {manifest, root, nowMs} = buildSignedFixture(installer);

    assert.throws(
        () => verifyReleaseManifest(manifest, {pinnedRootPublicKey: '00'.repeat(32), nowMs, platform: 'windows', arch: 'x64'}),
        /pinned Refinio release root/,
    );
    assert.throws(
        () => verifyReleaseManifest(manifest, {pinnedRootPublicKey: root.publicKeyHex, nowMs: nowMs + 10 * 86_400_000, platform: 'windows', arch: 'x64'}),
        /expired/,
    );
    const badMerkle = structuredClone(manifest);
    badMerkle.merkleRoot = 'ff'.repeat(32);
    assert.throws(
        () => verifyReleaseManifest(badMerkle, {pinnedRootPublicKey: root.publicKeyHex, nowMs, platform: 'windows', arch: 'x64'}),
        /Merkle proof failed/,
    );

    const badHost = buildSignedFixture(installer, {stableUrl: 'https://evil.example/OneFiler-1.2.0-setup.exe'});
    assert.throws(
        () => verifyReleaseManifest(badHost.manifest, {pinnedRootPublicKey: badHost.root.publicKeyHex, nowMs: badHost.nowMs, platform: 'windows', arch: 'x64'}),
        /outside https:\/\/refinio\.one/,
    );
});
