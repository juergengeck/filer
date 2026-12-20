import {strict as assert} from 'node:assert';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';

async function importCodec() {
    const source = await readFile(new URL('../src/runtime/invitation-codec.ts', import.meta.url), 'utf8');
    const {code} = await transform(source, {loader: 'ts', format: 'esm'});
    const url = 'data:text/javascript,' + encodeURIComponent(code);
    return import(url);
}

const invitation = {
    token: 'test-token',
    publicKey: 'listener-key',
    url: 'wss://relay.example/comm'
};

test('parses desktop, PairingFileSystem QR, and one:// invitation URLs', async () => {
    const {parseInvitationInput} = await importCodec();
    for (const raw of [
        `https://vger.one/invites/invitePartner/?invited=true#${encodeURIComponent(JSON.stringify(invitation))}`,
        `https://leute.dev.refinio.one/invites/invitePartner/?invited=true/#${encodeURIComponent(JSON.stringify(invitation))}`,
        `one://one.filer/invites/inviteDevice?invited=true#${encodeURIComponent(JSON.stringify(invitation))}`,
        `onefiler://invites/inviteDevice?invited=true#${encodeURIComponent(JSON.stringify(invitation))}`,
        JSON.stringify(invitation),
        `  ${JSON.stringify(invitation)}  `
    ]) {
        assert.deepEqual(parseInvitationInput(raw), invitation);
    }
});

test('rejects malformed and non-invitation QR payloads with a clear error', async () => {
    const {parseInvitationInput} = await importCodec();
    assert.throws(() => parseInvitationInput(''), /empty/);
    assert.throws(() => parseInvitationInput('not-json{{{'), /neither/);
    assert.throws(() => parseInvitationInput('https://example.com/not-an-invite'), /neither/);
    assert.throws(
        () => parseInvitationInput('https://vger.one/invites/invitePartner/?invited=true#oops'),
        /neither/
    );
    assert.throws(
        () => parseInvitationInput(JSON.stringify({token: 'only-token'})),
        /missing required field/
    );
});

test('formats shareable IoM/IoP invitation URLs', async () => {
    const {formatInvitationUrl, parseInvitationInput} = await importCodec();
    const iom = formatInvitationUrl(invitation, 'IoM');
    const iop = formatInvitationUrl(invitation, 'IoP');
    assert.match(iom, /^https:\/\/one\.filer\/invites\/inviteDevice\?invited=true#/);
    assert.match(iop, /^https:\/\/one\.filer\/invites\/invitePartner\?invited=true#/);
    assert.deepEqual(parseInvitationInput(iom), invitation);
    assert.deepEqual(parseInvitationInput(iop), invitation);
});

test('parses Flexibel device-enrollment invitation envelope with canonical patient metadata', async () => {
    const {parseInvitationEnvelope} = await importCodec();
    const patientId = '9a36efd3cf2043161603d7dd5caf890148b6660b3e5e3c2a7f82ddad671db586';
    const payload = {
        token: 'enroll-token-1',
        publicKey: '329417fc28fab1cc2b737b26beecd894235ce8a3aff9f71ad3fbaccf2385c269',
        url: 'wss://trust.heiner.one/comm',
        pairingProtocolVersion: 2,
        pairingMode: 'primed',
        identityRelation: 'device-enrollment',
        deviceEnrollmentPersonId: patientId,
        mode: 'IoM'
    };
    const raw =
        `https://flexibel.one/invites/inviteDevice?invited=true&connectionMode=primed` +
        `&fe=p1%40flexibel.one&fio=${patientId}&fdi=${patientId}&fn=p1` +
        `#${encodeURIComponent(JSON.stringify(payload))}`;

    const envelope = parseInvitationEnvelope(raw);
    assert.deepEqual(envelope.invitation, payload);
    assert.equal(envelope.email, 'p1@flexibel.one');
    assert.equal(envelope.displayName, 'p1');
    assert.equal(envelope.enrollmentPersonId, patientId);
    assert.equal(envelope.inviterOwnerPersonId, patientId);
    assert.equal(envelope.isDeviceEnrollment, true);

    const partnerRaw = `https://vger.one/invites/invitePartner/?invited=true#${encodeURIComponent(JSON.stringify(invitation))}`;
    const partnerEnvelope = parseInvitationEnvelope(partnerRaw);
    assert.equal(partnerEnvelope.isDeviceEnrollment, false);
    assert.equal(partnerEnvelope.enrollmentPersonId, undefined);
});

test('rejects conflicting or malformed enrollment owner metadata', async () => {
    const {parseInvitationEnvelope} = await importCodec();
    const personA = 'a'.repeat(64);
    const personB = 'b'.repeat(64);
    const conflictingPayload = {
        ...invitation,
        identityRelation: 'device-enrollment',
        deviceEnrollmentPersonId: personA
    };
    assert.throws(
        () => parseInvitationEnvelope(
            `https://flexibel.one/invites/inviteDevice?fdi=${personB}#${encodeURIComponent(JSON.stringify(conflictingPayload))}`
        ),
        /conflicting enrollment owners/
    );
    assert.throws(
        () => parseInvitationEnvelope(
            `https://flexibel.one/invites/inviteDevice?fdi=not-a-hash#${encodeURIComponent(JSON.stringify(invitation))}`
        ),
        /invalid fdi/i
    );
});

test('formats and parses IoM owner bootstrap metadata and pinned remote person key (fpk)', async () => {
    const {formatInvitationUrl, parseInvitationEnvelope} = await importCodec();
    const ownerId = 'c'.repeat(64);
    const inviterKey = 'd'.repeat(64);
    const primed = {...invitation, pairingMode: 'primed', identityRelation: 'same-person'};
    const url = formatInvitationUrl(primed, 'IoM', {
        ownerEmail: 'alice@glue.one',
        ownerPersonId: ownerId,
        ownerPersonPublicKey: inviterKey
    });
    const parsedUrl = new URL(url);
    assert.equal(parsedUrl.searchParams.get('connectionMode'), 'primed');
    assert.equal(parsedUrl.searchParams.get('fe'), 'alice@glue.one');
    assert.equal(parsedUrl.searchParams.get('fdi'), ownerId);
    assert.equal(parsedUrl.searchParams.get('fpk'), inviterKey);

    const envelope = parseInvitationEnvelope(url);
    assert.equal(envelope.email, 'alice@glue.one');
    assert.equal(envelope.enrollmentPersonId, ownerId);
    assert.equal(envelope.expectedRemotePersonPublicKey, inviterKey);
    assert.equal(envelope.isDeviceEnrollment, true);

    assert.throws(
        () => parseInvitationEnvelope(
            `https://one.filer/invites/inviteDevice?fpk=${'e'.repeat(64)}#${encodeURIComponent(JSON.stringify({...primed, expectedRemotePersonPublicKey: inviterKey}))}`
        ),
        /conflicting remote person public keys/
    );
});
