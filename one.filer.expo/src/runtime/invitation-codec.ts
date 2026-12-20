import type {Invitation} from '@refinio/one.models/lib/misc/ConnectionEstablishment/PairingManager.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {HexString} from '@refinio/one.core/lib/util/arraybuffer-to-and-from-hex-string.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';

export type InvitationMode = 'IoM' | 'IoP';

export interface ParsedInvitationEnvelope {
    invitation: Invitation;
    email?: string;
    displayName?: string;
    enrollmentPersonId?: SHA256IdHash<Person>;
    inviterOwnerPersonId?: SHA256IdHash<Person>;
    expectedRemotePersonPublicKey?: HexString;
    isDeviceEnrollment: boolean;
}

export interface FormatInvitationUrlOptions {
    ownerEmail?: string;
    ownerPersonId?: SHA256IdHash<Person>;
    ownerPersonPublicKey?: HexString;
}

const ROUTES: Record<InvitationMode, string> = {
    IoM: '/invites/inviteDevice',
    IoP: '/invites/invitePartner'
};

const BASE_URL = 'https://one.filer';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function assertInvitation(value: unknown): asserts value is Invitation {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Invitation must be an object');
    }
    const invitation = value as Record<string, unknown>;
    for (const field of ['token', 'publicKey', 'url']) {
        if (typeof invitation[field] !== 'string' || (invitation[field] as string).length === 0) {
            throw new Error(`Invitation is missing required field '${field}'`);
        }
    }
}

function parseHex64(value: string | null | undefined, label: string): HexString | undefined {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    if (!SHA256_HEX_RE.test(trimmed)) {
        throw new Error(`Invitation has invalid ${label}: expected a 64-character hex value`);
    }
    return trimmed.toLowerCase() as HexString;
}

function parsePersonIdHash(value: string | null | undefined, label: string): SHA256IdHash<Person> | undefined {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    if (!SHA256_HEX_RE.test(trimmed)) {
        throw new Error(`Invitation has invalid ${label}: expected a 64-character hex Person id`);
    }
    return trimmed.toLowerCase() as SHA256IdHash<Person>;
}

/**
 * Accept a standard ONE invitation URL (`https://…#<url-encoded JSON>` or
 * `one://…#<encoded>`, as produced by desktop Filer, VGER and Fotos) or raw
 * invitation JSON. Mirrors the `ConnectionPlan` accept-side format.
 */
export function parseInvitationInput(raw: string): Invitation {
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('Invitation is empty');
    const hashIndex = trimmed.indexOf('#');
    const encoded = hashIndex === -1 ? trimmed : trimmed.substring(hashIndex + 1);
    let parsed: unknown;
    try {
        parsed = JSON.parse(decodeURIComponent(encoded));
    } catch {
        throw new Error('Invitation is neither a valid ONE invitation URL nor valid JSON');
    }
    assertInvitation(parsed);
    return parsed;
}

/**
 * Parse a ONE invitation URL or raw JSON together with product-level enrollment
 * metadata carried in the URL query parameters (`fe`, `fdi`, `fio`, `fn`, `fpk`)
 * and the invitation fragment (`identityRelation`, `deviceEnrollmentPersonId`).
 */
export function parseInvitationEnvelope(raw: string): ParsedInvitationEnvelope {
    const trimmed = raw.trim();
    const invitation = parseInvitationInput(trimmed);

    let email: string | undefined;
    let displayName: string | undefined;
    let queryEnrollmentPersonId: SHA256IdHash<Person> | undefined;
    let inviterOwnerPersonId: SHA256IdHash<Person> | undefined;
    let queryExpectedRemotePersonPublicKey: HexString | undefined;

    const hashIndex = trimmed.indexOf('#');
    if (hashIndex !== -1) {
        const beforeHash = trimmed.substring(0, hashIndex);
        const queryIndex = beforeHash.indexOf('?');
        if (queryIndex !== -1) {
            const params = new URLSearchParams(beforeHash.substring(queryIndex + 1));
            const rawEmail = params.get('fe')?.trim();
            if (rawEmail) email = rawEmail;
            const rawName = params.get('fn')?.trim();
            if (rawName) displayName = rawName;
            queryEnrollmentPersonId = parsePersonIdHash(params.get('fdi'), 'fdi');
            inviterOwnerPersonId = parsePersonIdHash(params.get('fio'), 'fio');
            queryExpectedRemotePersonPublicKey = parseHex64(params.get('fpk'), 'fpk');
        }
    }

    const fragmentRecord = invitation as unknown as Record<string, unknown>;
    const fragmentEnrollmentPersonId = parsePersonIdHash(
        typeof invitation.deviceEnrollmentPersonId === 'string'
            ? invitation.deviceEnrollmentPersonId
            : undefined,
        'deviceEnrollmentPersonId'
    );
    if (
        queryEnrollmentPersonId !== undefined &&
        fragmentEnrollmentPersonId !== undefined &&
        queryEnrollmentPersonId !== fragmentEnrollmentPersonId
    ) {
        throw new Error('Invitation names conflicting enrollment owners');
    }

    const fragmentExpectedRemotePersonPublicKey = parseHex64(
        typeof fragmentRecord.expectedRemotePersonPublicKey === 'string'
            ? fragmentRecord.expectedRemotePersonPublicKey
            : undefined,
        'expectedRemotePersonPublicKey'
    );
    if (
        queryExpectedRemotePersonPublicKey !== undefined &&
        fragmentExpectedRemotePersonPublicKey !== undefined &&
        queryExpectedRemotePersonPublicKey !== fragmentExpectedRemotePersonPublicKey
    ) {
        throw new Error('Invitation names conflicting remote person public keys');
    }

    const enrollmentPersonId = fragmentEnrollmentPersonId ?? queryEnrollmentPersonId;
    const expectedRemotePersonPublicKey =
        fragmentExpectedRemotePersonPublicKey ?? queryExpectedRemotePersonPublicKey;
    const isDeviceEnrollment =
        invitation.identityRelation === 'device-enrollment' || enrollmentPersonId !== undefined;

    return {
        invitation,
        ...(email ? {email} : {}),
        ...(displayName ? {displayName} : {}),
        ...(enrollmentPersonId ? {enrollmentPersonId} : {}),
        ...(inviterOwnerPersonId ? {inviterOwnerPersonId} : {}),
        ...(expectedRemotePersonPublicKey ? {expectedRemotePersonPublicKey} : {}),
        isDeviceEnrollment
    };
}

/**
 * Format a created invitation as a standard ONE invitation URL so it can be
 * shared with desktop Filer, VGER and Fotos. The accept side rewrites the
 * origin to its own web URL; the path selects the IoM/IoP mode.
 */
export function formatInvitationUrl(
    invitation: Invitation,
    mode: InvitationMode,
    options?: FormatInvitationUrlOptions
): string {
    assertInvitation(invitation);
    const token = encodeURIComponent(JSON.stringify(invitation));
    const route = ROUTES[mode];
    const ownerEmail = options?.ownerEmail?.trim() || undefined;
    const ownerPersonId = options?.ownerPersonId
        ? parsePersonIdHash(String(options.ownerPersonId), 'ownerPersonId')
        : undefined;
    const ownerPersonPublicKey = options?.ownerPersonPublicKey
        ? parseHex64(String(options.ownerPersonPublicKey), 'ownerPersonPublicKey')
        : undefined;
    try {
        const base = new URL(BASE_URL);
        const normalized = base.pathname.toLowerCase();
        const alreadyRouted =
            /\/(?:invites\/)?invitedevice\/?$/.test(normalized) ||
            /\/(?:invites\/)?invitepartner\/?$/.test(normalized);
        if (!alreadyRouted) base.pathname = `${base.pathname.replace(/\/+$/, '')}${route}`;
        base.searchParams.set('invited', 'true');
        if (invitation.pairingMode === 'primed') {
            base.searchParams.set('connectionMode', 'primed');
        }
        if (mode === 'IoM') {
            if (ownerEmail) base.searchParams.set('fe', ownerEmail);
            if (ownerPersonId) base.searchParams.set('fdi', ownerPersonId);
            if (ownerPersonPublicKey) base.searchParams.set('fpk', ownerPersonPublicKey);
        }
        base.hash = token;
        return base.toString();
    } catch {
        const params = ['invited=true'];
        if (invitation.pairingMode === 'primed') params.push('connectionMode=primed');
        if (mode === 'IoM') {
            if (ownerEmail) params.push(`fe=${encodeURIComponent(ownerEmail)}`);
            if (ownerPersonId) params.push(`fdi=${encodeURIComponent(ownerPersonId)}`);
            if (ownerPersonPublicKey) params.push(`fpk=${encodeURIComponent(ownerPersonPublicKey)}`);
        }
        return `${BASE_URL}${route}?${params.join('&')}#${token}`;
    }
}
