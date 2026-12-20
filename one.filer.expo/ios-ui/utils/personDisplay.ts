import type {MobileFilerNode} from '../../src/runtime/mobile-filer-reader';
import type {PairedPeer, PairedPeerDevice} from '../hooks/usePairedPeers';

const PERSON_FOLDER_REGEX = /^(.*?)\s*\[([0-9a-f]{64})\](?:\s*\(([^)]+)\))?$/iu;
const INLINE_HASH_BRACKET_REGEX = /\s*\[([0-9a-f]{64})\]/giu;

export interface ParsedPersonLabel {
    displayName: string;
    personId?: string;
    productSuffix?: string;
}

export interface ResolvedPersonDetails {
    displayName: string;
    email?: string;
    handle?: string;
    personId?: string;
    relationship?: 'This person' | 'Owner' | 'Trusted peer' | 'Contact' | 'Patient';
    productSuffix?: string;
    isConnected: boolean;
    connectedDeviceCount: number;
    endpointCount: number;
    devices: PairedPeerDevice[];
}

export interface OwnerProfileSummary {
    displayName: string;
    email?: string;
    handle?: string;
    personId?: string;
}

/**
 * Parse a filesystem-safe folder name such as `p1 [9a36efd3...64hex]` or
 * `p1 [9a36efd3...64hex] (Flexibel)` into a human-friendly name and optional person ID.
 */
export function parsePersonFolderLabel(raw: string): ParsedPersonLabel {
    const trimmed = raw.trim();
    const match = PERSON_FOLDER_REGEX.exec(trimmed);
    if (!match) {
        return {displayName: trimmed};
    }
    const baseName = match[1].trim() || 'Person';
    const personId = match[2].toLowerCase();
    const productSuffix = match[3]?.trim() || undefined;
    return {
        displayName: baseName,
        personId,
        ...(productSuffix ? {productSuffix} : {})
    };
}

/**
 * Strip collision-avoiding `[64-hex]` person hash brackets from user-facing text
 * (table cells, headings, breadcrumbs) without altering non-hash text.
 */
export function stripPersonHashBrackets(text: string): string {
    return text.replace(INLINE_HASH_BRACKET_REGEX, '').replace(/\s{2,}/g, ' ').trim();
}

/** Compute crisp 1-2 character avatar initials for a person or entity name. */
export function getInitials(name: string): string {
    const cleaned = stripPersonHashBrackets(name).trim();
    if (!cleaned) return '?';
    const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) {
        return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
}

/** Human-friendly folder or root name for headers and breadcrumbs. */
export function formatDisplayName(name: string, path?: string): string {
    if (path === '/contacts' || name === 'contacts') return 'Contacts';
    if (path === '/one' || name === 'one') return 'ONE Data';
    const parsed = parsePersonFolderLabel(name);
    return parsed.productSuffix
        ? `${parsed.displayName} (${parsed.productSuffix})`
        : parsed.displayName;
}

/** Human-readable category eyebrow for a ONE datatype surface. */
export function formatSurfaceEyebrow(surfaceType?: string): string | undefined {
    switch (surfaceType) {
        case 'HealthStudy':
            return 'Clinical Study';
        case 'HealthPatient':
            return 'Patient Record';
        case 'HealthObservationSeries':
            return 'Clinical Series';
        case 'HealthQuestionnaire':
            return 'Questionnaire';
        case 'HealthCertificateLedger':
            return 'Verified Certificates';
        case 'Contact':
            return 'Contact';
        case 'Topic':
            return 'Conversation';
        default:
            return undefined;
    }
}

/** Format byte counts cleanly for file metadata. */
export function formatByteSize(size: number): string {
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** Format a human-friendly file label instead of raw MIME / storage internals. */
export function formatHumanFileLabel(node: MobileFilerNode): {
    title: string;
    kindLabel: string;
    badge?: string;
} {
    const lower = node.name.toLowerCase();
    if (lower === 'summary.html') {
        return {title: 'Clinical Summary', kindLabel: 'Interactive report', badge: 'HTML'};
    }
    if (lower === 'trend.svg') {
        return {title: 'Trend Chart', kindLabel: 'Visual chart', badge: 'SVG'};
    }
    if (lower === 'card.svg') {
        return {title: 'Contact Card', kindLabel: 'Visual business card', badge: 'SVG'};
    }
    if (lower === 'chat.html') {
        return {title: 'Formatted Transcript', kindLabel: 'Conversation view', badge: 'HTML'};
    }
    if (lower === 'chat.md') {
        return {title: 'Markdown Transcript', kindLabel: 'Plain text export', badge: 'MD'};
    }
    if (lower.endsWith('.fhir.json')) {
        const stem = node.name.replace(/\.fhir\.json$/iu, '');
        return {title: `${stripPersonHashBrackets(stem)}`, kindLabel: 'FHIR R4 clinical bundle', badge: 'FHIR'};
    }
    if (lower.endsWith('.csv')) {
        const stem = node.name.replace(/\.csv$/iu, '');
        return {title: `${stripPersonHashBrackets(stem)}`, kindLabel: 'Spreadsheet export', badge: 'CSV'};
    }
    if (lower.endsWith('.vcf')) {
        const stem = node.name.replace(/\.vcf$/iu, '');
        return {title: `${stripPersonHashBrackets(stem)}`, kindLabel: 'vCard contact file', badge: 'vCard'};
    }
    if (lower === 'certificates.json') {
        return {title: 'Verified Certificates', kindLabel: 'Cryptographic clinical signatures', badge: 'JSON'};
    }
    if (lower === 'identity.json') {
        return {title: 'Surface Identity', kindLabel: 'Canonical ONE ID & version', badge: 'JSON'};
    }
    if (lower === 'object.json') {
        return {title: 'Object Snapshot', kindLabel: 'Structured ONE record', badge: 'JSON'};
    }
    if (lower === 'messages.json') {
        return {title: 'Messages Data', kindLabel: 'Structured conversation log', badge: 'JSON'};
    }
    if (node.mimeType?.startsWith('image/') || /\.(?:jpe?g|png|webp|gif|svg)$/iu.test(lower)) {
        return {title: node.name, kindLabel: 'Image', badge: lower.split('.').pop()?.toUpperCase()};
    }
    if (lower.endsWith('.json')) {
        return {title: node.name, kindLabel: 'Structured JSON data', badge: 'JSON'};
    }
    const ext = node.name.includes('.') ? node.name.split('.').pop()?.toUpperCase() : undefined;
    return {
        title: node.name,
        kindLabel: node.storageKind === 'one_blob' ? 'Synced file' : 'Rendered document',
        ...(ext && ext.length <= 5 ? {badge: ext} : {})
    };
}

/** Friendly label for a paired device, avoiding bare hex hashes when device context exists. */
export function formatDeviceFriendlyName(device: PairedPeerDevice): string {
    if (device.name && !/^Instance [0-9a-f]{8}$/iu.test(device.name)) {
        return device.name;
    }
    const context = [device.deviceModel, device.os ?? device.platform, device.app].filter(Boolean);
    if (context.length > 0) {
        return context.join(' · ');
    }
    return 'Paired device';
}

/**
 * Resolve rich person details for a patient folder, contact folder, or person ID
 * using local owner profile, linked own identities, and paired peers.
 */
export function resolvePersonDetails(params: {
    rawName: string;
    surfaceType?: string;
    owner?: OwnerProfileSummary | null;
    ownIdentities: readonly PairedPeer[];
    peers: readonly PairedPeer[];
}): ResolvedPersonDetails | null {
    const parsed = parsePersonFolderLabel(params.rawName);
    const isPersonContext = Boolean(parsed.personId)
        || params.surfaceType === 'HealthPatient'
        || params.surfaceType === 'Contact';
    if (!isPersonContext) return null;

    const matchByIdOrName = (candidate: PairedPeer): boolean => {
        if (parsed.personId && candidate.id.toLowerCase() === parsed.personId) return true;
        if (!parsed.personId && candidate.name.toLowerCase() === parsed.displayName.toLowerCase()) return true;
        return false;
    };

    const ownMatch = params.ownIdentities.find(matchByIdOrName);
    if (ownMatch) {
        const connectedCount = ownMatch.devices.filter(d => d.isConnected).length;
        const email = ownMatch.email;
        const handle = email && email.includes('@') ? `@${email.split('@')[0]}` : undefined;
        return {
            displayName: ownMatch.name || parsed.displayName,
            ...(email ? {email} : {}),
            ...(handle ? {handle} : {}),
            personId: ownMatch.id,
            relationship: 'This person',
            ...(parsed.productSuffix ? {productSuffix: parsed.productSuffix} : {}),
            isConnected: connectedCount > 0,
            connectedDeviceCount: connectedCount,
            endpointCount: ownMatch.endpoints,
            devices: ownMatch.devices
        };
    }

    const peerMatch = params.peers.find(matchByIdOrName);
    if (peerMatch) {
        const connectedCount = peerMatch.devices.filter(d => d.isConnected).length;
        const email = peerMatch.email;
        const handle = email && email.includes('@') ? `@${email.split('@')[0]}` : undefined;
        return {
            displayName: peerMatch.name || parsed.displayName,
            ...(email ? {email} : {}),
            ...(handle ? {handle} : {}),
            personId: peerMatch.id,
            relationship: peerMatch.isTrusted ? 'Trusted peer' : 'Contact',
            ...(parsed.productSuffix ? {productSuffix: parsed.productSuffix} : {}),
            isConnected: connectedCount > 0,
            connectedDeviceCount: connectedCount,
            endpointCount: peerMatch.endpoints,
            devices: peerMatch.devices
        };
    }

    if (
        params.owner
        && (
            (parsed.personId && params.owner.personId?.toLowerCase() === parsed.personId)
            || (!parsed.personId && params.owner.displayName.toLowerCase() === parsed.displayName.toLowerCase())
        )
    ) {
        return {
            displayName: params.owner.displayName || parsed.displayName,
            ...(params.owner.email ? {email: params.owner.email} : {}),
            ...(params.owner.handle ? {handle: params.owner.handle} : {}),
            ...(params.owner.personId ? {personId: params.owner.personId} : {}),
            relationship: 'Owner',
            ...(parsed.productSuffix ? {productSuffix: parsed.productSuffix} : {}),
            isConnected: true,
            connectedDeviceCount: 1,
            endpointCount: 1,
            devices: []
        };
    }

    return {
        displayName: parsed.displayName,
        ...(parsed.personId ? {personId: parsed.personId} : {}),
        relationship: params.surfaceType === 'HealthPatient' ? 'Patient' : 'Contact',
        ...(parsed.productSuffix ? {productSuffix: parsed.productSuffix} : {}),
        isConnected: false,
        connectedDeviceCount: 0,
        endpointCount: 0,
        devices: []
    };
}

/** Build a compact one-line human subtitle for a resolved person. */
export function formatPersonSummaryLine(person: ResolvedPersonDetails): string {
    const parts: string[] = [];
    if (person.email) {
        parts.push(person.email);
    } else if (person.handle) {
        parts.push(person.handle);
    }
    if (person.productSuffix) {
        parts.push(person.productSuffix);
    }
    if (person.isConnected) {
        parts.push(
            person.connectedDeviceCount === 1
                ? '1 device connected'
                : `${person.connectedDeviceCount} devices connected`
        );
    } else if (person.endpointCount > 0) {
        parts.push(`${person.endpointCount} ${person.endpointCount === 1 ? 'endpoint' : 'endpoints'}`);
    } else if (person.relationship) {
        parts.push(person.relationship);
    }
    return parts.join(' · ') || 'ONE identity';
}
