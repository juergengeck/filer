import {useEffect, useMemo, useState} from 'react';
import {ActivityIndicator, Image, Pressable, Text, View} from 'react-native';
import {
    Database,
    Download,
    FileCode2,
    FileImage,
    FileText,
    Maximize2,
    MessageSquare,
    ShieldCheck
} from 'lucide-react-native';
import {SvgXml} from 'react-native-svg';
import type Model from '../../src/runtime/Model';
import type {MobileFilerNode} from '../../src/runtime/mobile-filer-reader';
import {palette} from '../../src/theme';
import type {ResolvedPersonDetails} from '../utils/personDisplay';
import {PersonDetailCard} from './PersonDetailCard';
import {parseRenderedHtmlDocument, RenderedHtmlView} from './RenderedHtmlView';

interface PreviewChatMessage {
    hash: string;
    senderId: string;
    senderName: string;
    timestampMs: number;
    text: string;
    retracted?: boolean;
    attachments?: Array<{
        filename: string;
        displayName?: string;
        mime: string;
        size: number;
    }>;
}

interface ParsedVcard {
    fullName?: string;
    nickname?: string;
    organization?: string;
    title?: string;
    uid?: string;
    emails: string[];
    phones: string[];
}

export interface FolderPreviewDescriptor {
    kind: 'summary' | 'contact' | 'chat' | 'visual';
    summaryNode?: MobileFilerNode;
    svgNode?: MobileFilerNode;
    vcardNode?: MobileFilerNode;
    chatNode?: MobileFilerNode;
    oneDirNode?: MobileFilerNode;
    primaryNode: MobileFilerNode;
}

export interface FolderPreviewPaneProps {
    folderPath: string;
    folderTitle: string;
    preview: FolderPreviewDescriptor;
    personDetails?: ResolvedPersonDetails | null;
    model: Model;
    dataFileCount: number;
    onOpenNode: (node: MobileFilerNode) => void;
    onNavigateToPath: (path: string) => void;
    onSwitchToData?: () => void;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
    let output = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const a = bytes[i] ?? 0;
        const b = bytes[i + 1] ?? 0;
        const c = bytes[i + 2] ?? 0;
        const triple = (a << 16) | (b << 8) | c;
        output += BASE64_ALPHABET[(triple >> 18) & 0x3f];
        output += BASE64_ALPHABET[(triple >> 12) & 0x3f];
        output += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
        output += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : '=';
    }
    return output;
}

function decodeUtf8(bytes: Uint8Array): string {
    return new TextDecoder('utf-8', {fatal: false}).decode(bytes);
}

function formatMessageTime(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    const iso = d.toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function isBitmapImageMime(mime: string | undefined, name: string): boolean {
    if (mime && mime.startsWith('image/') && mime !== 'image/svg+xml') return true;
    return /\.(?:jpe?g|png|webp|gif|bmp)$/iu.test(name);
}

function parseVcard(raw: string): ParsedVcard {
    const unfolded = raw.replace(/\r\n[ \t]/g, '');
    const result: ParsedVcard = {emails: [], phones: []};
    for (const line of unfolded.split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const prop = line.slice(0, colon).toUpperCase();
        const key = prop.split(';')[0];
        const value = line.slice(colon + 1)
            .replace(/\\n/g, '\n')
            .replace(/\\,/g, ',')
            .replace(/\\;/g, ';')
            .replace(/\\\\/g, '\\')
            .trim();
        if (!value) continue;
        if (key === 'FN') result.fullName = value;
        else if (key === 'NICKNAME') result.nickname = value;
        else if (key === 'ORG') result.organization = value;
        else if (key === 'TITLE') result.title = value;
        else if (key === 'UID') result.uid = value;
        else if (key === 'EMAIL') result.emails.push(value);
        else if (key === 'TEL') result.phones.push(value);
    }
    return result;
}

function isExportChip(node: MobileFilerNode): boolean {
    if (node.kind !== 'file') return false;
    const lower = node.name.toLowerCase();
    return lower.endsWith('.csv')
        || lower.endsWith('.xlsx')
        || lower.endsWith('.fhir.json')
        || lower === 'certificates.json'
        || lower.endsWith('.vcf')
        || lower.endsWith('.svg');
}

function chipLabel(node: MobileFilerNode): string {
    const lower = node.name.toLowerCase();
    if (lower.endsWith('.csv')) return 'CSV';
    if (lower.endsWith('.xlsx')) return 'Excel';
    if (lower.endsWith('.fhir.json')) return 'FHIR JSON';
    if (lower === 'certificates.json') return 'Certificates';
    if (lower.endsWith('.vcf')) return 'vCard';
    if (lower.endsWith('.svg')) return lower.includes('card') ? 'Card SVG' : 'Trend SVG';
    return node.name;
}

function ChipIcon({node}: {node: MobileFilerNode}) {
    const lower = node.name.toLowerCase();
    if (lower === 'certificates.json') return <ShieldCheck size={13} color={palette.accent} />;
    if (lower.endsWith('.svg')) return <FileImage size={13} color={palette.accent} />;
    if (lower.endsWith('.fhir.json') || lower.endsWith('.json')) return <FileCode2 size={13} color={palette.accent} />;
    if (lower.endsWith('.csv') || lower.endsWith('.xlsx')) return <Download size={13} color={palette.accent} />;
    return <FileText size={13} color={palette.accent} />;
}

/** Detect the best primary preview rendering available inside a directory. */
export function detectFolderPreview(children: readonly MobileFilerNode[]): FolderPreviewDescriptor | null {
    const oneDirNode = children.find(node => node.kind === 'directory' && node.name === 'one');

    const summaryNode = children.find(
        node => node.kind === 'file'
            && (node.facetRole === 'summary' || node.name.toLowerCase() === 'summary.html')
            && (node.mimeType === 'text/html' || /\.html?$/iu.test(node.name))
    );
    const svgNode = children.find(
        node => node.kind === 'file'
            && (node.mimeType === 'image/svg+xml' || node.name.toLowerCase().endsWith('.svg'))
    );
    if (summaryNode) {
        return {
            kind: 'summary',
            summaryNode,
            svgNode,
            oneDirNode,
            primaryNode: summaryNode
        };
    }

    const chatNode = children.find(
        node => node.kind === 'file'
            && (node.facetId === 'chat-html' || node.name === 'chat.html' || node.facetId === 'chat-md' || node.name === 'chat.md')
    );
    if (chatNode) {
        return {
            kind: 'chat',
            chatNode,
            oneDirNode,
            primaryNode: chatNode
        };
    }

    const vcardNode = children.find(
        node => node.kind === 'file'
            && (node.mimeType === 'text/vcard' || node.name.toLowerCase().endsWith('.vcf'))
    );
    if (vcardNode || (svgNode && svgNode.surfaceType === 'Contact')) {
        return {
            kind: 'contact',
            vcardNode,
            svgNode,
            oneDirNode,
            primaryNode: vcardNode ?? svgNode!
        };
    }

    if (svgNode && svgNode.facetRole === 'preview') {
        return {
            kind: 'visual',
            svgNode,
            oneDirNode,
            primaryNode: svgNode
        };
    }

    return null;
}

/**
 * Preview-first renderer for rich ONE folders (Health studies/patients/series/questionnaires,
 * Contacts, and Chats). Renders human-readable previews and person details first, while
 * keeping raw data & exports one tap away.
 */
export function FolderPreviewPane({
    folderPath,
    folderTitle,
    preview,
    personDetails,
    model,
    dataFileCount,
    onOpenNode,
    onNavigateToPath,
    onSwitchToData
}: FolderPreviewPaneProps) {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [htmlText, setHtmlText] = useState<string | null>(null);
    const [svgText, setSvgText] = useState<string | null>(null);
    const [vcard, setVcard] = useState<ParsedVcard | null>(null);
    const [chatMessages, setChatMessages] = useState<PreviewChatMessage[] | null>(null);
    const [attachmentUris, setAttachmentUris] = useState<Record<string, string>>({});
    const [oneLinks, setOneLinks] = useState<MobileFilerNode[]>([]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setHtmlText(null);
        setSvgText(null);
        setVcard(null);
        setChatMessages(null);
        setAttachmentUris({});
        setOneLinks([]);

        (async () => {
            try {
                if (preview.kind === 'summary' && preview.summaryNode) {
                    const htmlBytes = await model.readFileBytes(preview.summaryNode.path);
                    if (cancelled) return;
                    setHtmlText(decodeUtf8(htmlBytes));

                    if (preview.svgNode) {
                        try {
                            const svgBytes = await model.readFileBytes(preview.svgNode.path);
                            if (!cancelled) setSvgText(decodeUtf8(svgBytes));
                        } catch {
                            // Keep summary visible if optional SVG fails.
                        }
                    }
                } else if (preview.kind === 'contact') {
                    if (preview.vcardNode) {
                        const vcardBytes = await model.readFileBytes(preview.vcardNode.path);
                        if (cancelled) return;
                        setVcard(parseVcard(decodeUtf8(vcardBytes)));
                    }
                    if (preview.svgNode) {
                        try {
                            const svgBytes = await model.readFileBytes(preview.svgNode.path);
                            if (!cancelled) setSvgText(decodeUtf8(svgBytes));
                        } catch {
                            // Optional SVG card preview.
                        }
                    }
                } else if (preview.kind === 'chat' && preview.chatNode) {
                    const messagesPath = `${folderPath}/one/messages.json`;
                    let loadedMessages = false;
                    try {
                        const raw = await model.readFileBytes(messagesPath);
                        if (cancelled) return;
                        const parsed = JSON.parse(decodeUtf8(raw)) as PreviewChatMessage[];
                        if (Array.isArray(parsed)) {
                            loadedMessages = true;
                            setChatMessages(parsed);
                            const recent = parsed.slice(-24);
                            const nextUris: Record<string, string> = {};
                            for (const msg of recent) {
                                for (const att of msg.attachments ?? []) {
                                    if (!isBitmapImageMime(att.mime, att.filename)) continue;
                                    try {
                                        const attBytes = await model.readFileBytes(`${folderPath}/attachments/${att.filename}`);
                                        if (cancelled) return;
                                        const mime = att.mime || 'image/jpeg';
                                        nextUris[att.filename] = `data:${mime};base64,${bytesToBase64(attBytes)}`;
                                    } catch {
                                        // Attachment blob may still be arriving.
                                    }
                                }
                            }
                            if (!cancelled) setAttachmentUris(nextUris);
                        }
                    } catch {
                        // Fall back to HTML/Markdown transcript.
                    }
                    if (!loadedMessages) {
                        const htmlBytes = await model.readFileBytes(preview.chatNode.path);
                        if (!cancelled) setHtmlText(decodeUtf8(htmlBytes));
                    }
                } else if (preview.kind === 'visual' && preview.svgNode) {
                    const svgBytes = await model.readFileBytes(preview.svgNode.path);
                    if (!cancelled) setSvgText(decodeUtf8(svgBytes));
                }

                if (preview.oneDirNode) {
                    try {
                        const oneChildren = await model.listDirectory(preview.oneDirNode.path);
                        if (!cancelled) {
                            setOneLinks(oneChildren.filter(isExportChip));
                        }
                    } catch {
                        // Optional export chips.
                    }
                }
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [folderPath, preview.kind, preview.summaryNode?.path, preview.svgNode?.path, preview.vcardNode?.path, preview.chatNode?.path, preview.oneDirNode?.path, model]);

    const parsedDoc = useMemo(
        () => (htmlText ? parseRenderedHtmlDocument(htmlText) : null),
        [htmlText]
    );

    const htmlContainsChart = useMemo(
        () => Boolean(parsedDoc?.blocks.some(block => block.kind === 'svg')),
        [parsedDoc]
    );

    const mergedPerson: ResolvedPersonDetails | null = useMemo(() => {
        if (preview.kind === 'contact' && vcard) {
            const base = personDetails ?? {
                displayName: vcard.fullName || folderTitle,
                relationship: 'Contact' as const,
                isConnected: false,
                connectedDeviceCount: 0,
                endpointCount: 0,
                devices: []
            };
            const uidMatch = vcard.uid?.match(/([0-9a-f]{64})$/iu);
            return {
                ...base,
                displayName: vcard.fullName || base.displayName,
                ...(vcard.emails[0] ? {email: base.email ?? vcard.emails[0]} : {}),
                ...(vcard.nickname ? {handle: vcard.nickname} : {}),
                ...(uidMatch?.[1] && !base.personId ? {personId: uidMatch[1]} : {})
            };
        }
        return personDetails ?? null;
    }, [preview.kind, vcard, personDetails, folderTitle]);

    const quickExports = useMemo(() => {
        const list: MobileFilerNode[] = [...oneLinks];
        if (preview.vcardNode && !list.some(item => item.path === preview.vcardNode!.path)) {
            list.push(preview.vcardNode);
        }
        if (preview.svgNode && !list.some(item => item.path === preview.svgNode!.path)) {
            list.push(preview.svgNode);
        }
        return list;
    }, [oneLinks, preview.vcardNode, preview.svgNode]);

    return (
        <View style={{gap: 14}}>
            {/* Lead with Person Details whenever viewing a patient or contact */}
            {mergedPerson ? (
                <PersonDetailCard
                    person={mergedPerson}
                    organization={vcard?.organization}
                    title={vcard?.title}
                    phones={vcard?.phones}
                    extraEmails={vcard?.emails}
                />
            ) : null}

            {/* Primary rendered preview card */}
            <View
                style={{
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: palette.border,
                    backgroundColor: palette.surfaceMuted,
                    padding: 14,
                    gap: 12
                }}>
                <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10}}>
                    <View style={{flex: 1, gap: 2}}>
                        {parsedDoc?.eyebrow ? (
                            <Text style={{fontSize: 11, fontWeight: '700', letterSpacing: 0.5, color: palette.accent}}>
                                {parsedDoc.eyebrow.toUpperCase()}
                            </Text>
                        ) : null}
                        <Text numberOfLines={1} style={{fontSize: 16, fontWeight: '700', color: palette.text}}>
                            {preview.kind === 'contact'
                                ? 'Contact Card'
                                : preview.kind === 'chat'
                                    ? 'Conversation'
                                    : parsedDoc?.title ?? folderTitle}
                        </Text>
                        {parsedDoc?.subtitle ? (
                            <Text numberOfLines={1} style={{fontSize: 12, color: palette.textMuted}}>
                                {parsedDoc.subtitle}
                            </Text>
                        ) : null}
                    </View>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Open full screen preview"
                        onPress={() => onOpenNode(preview.primaryNode)}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: palette.border,
                            backgroundColor: palette.surface
                        }}>
                        <Maximize2 size={12} color={palette.text} />
                        <Text style={{fontSize: 12, fontWeight: '600', color: palette.text}}>
                            Full view
                        </Text>
                    </Pressable>
                </View>

                {loading ? (
                    <View style={{paddingVertical: 24, alignItems: 'center', gap: 8}}>
                        <ActivityIndicator color={palette.accent} />
                        <Text style={{fontSize: 12, color: palette.textMuted}}>Rendering preview…</Text>
                    </View>
                ) : error ? (
                    <View
                        style={{
                            padding: 12,
                            borderRadius: 12,
                            backgroundColor: palette.dangerSoft,
                            borderWidth: 1,
                            borderColor: palette.dangerBorder
                        }}>
                        <Text style={{fontSize: 13, color: palette.danger}}>{error}</Text>
                    </View>
                ) : preview.kind === 'chat' && chatMessages ? (
                    chatMessages.length === 0 ? (
                        <View style={{paddingVertical: 18, alignItems: 'center', gap: 6}}>
                            <MessageSquare size={22} color={palette.textMuted} />
                            <Text style={{fontSize: 13, color: palette.textMuted}}>No messages yet.</Text>
                        </View>
                    ) : (
                        <View style={{gap: 8}}>
                            {chatMessages.slice(-20).map(msg => {
                                const isOwn = Boolean(model.ownerId && msg.senderId === model.ownerId);
                                return (
                                    <View
                                        key={msg.hash}
                                        style={{
                                            alignSelf: isOwn ? 'flex-end' : 'flex-start',
                                            maxWidth: '88%',
                                            borderRadius: 14,
                                            padding: 10,
                                            gap: 5,
                                            backgroundColor: isOwn ? palette.accentSoft : palette.surface,
                                            borderWidth: 1,
                                            borderColor: isOwn ? palette.accentBorder : palette.border
                                        }}>
                                        <Text style={{fontSize: 11, fontWeight: '700', color: palette.textMuted}}>
                                            {msg.senderName}
                                        </Text>
                                        {msg.retracted ? (
                                            <Text style={{fontSize: 13, fontStyle: 'italic', color: palette.textMuted}}>
                                                Message retracted
                                            </Text>
                                        ) : msg.text.length > 0 ? (
                                            <Text selectable style={{fontSize: 14, lineHeight: 20, color: palette.text}}>
                                                {msg.text}
                                            </Text>
                                        ) : null}
                                        {(msg.attachments ?? []).map(att => {
                                            const uri = attachmentUris[att.filename];
                                            const attPath = `${folderPath}/attachments/${att.filename}`;
                                            if (uri) {
                                                return (
                                                    <Pressable
                                                        key={`${msg.hash}:${att.filename}`}
                                                        onPress={() => onNavigateToPath(attPath)}>
                                                        <Image
                                                            source={{uri}}
                                                            resizeMode="cover"
                                                            style={{
                                                                width: 220,
                                                                height: 150,
                                                                borderRadius: 10,
                                                                backgroundColor: palette.border
                                                            }}
                                                        />
                                                    </Pressable>
                                                );
                                            }
                                            return (
                                                <Pressable
                                                    key={`${msg.hash}:${att.filename}`}
                                                    onPress={() => onNavigateToPath(attPath)}
                                                    style={{
                                                        paddingHorizontal: 8,
                                                        paddingVertical: 5,
                                                        borderRadius: 8,
                                                        backgroundColor: palette.surfaceMuted,
                                                        borderWidth: 1,
                                                        borderColor: palette.border
                                                    }}>
                                                    <Text style={{fontSize: 12, fontWeight: '600', color: palette.accent}}>
                                                        {att.displayName ?? att.filename}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                        <Text style={{fontSize: 10, color: palette.textMuted, alignSelf: 'flex-end'}}>
                                            {formatMessageTime(msg.timestampMs)}
                                        </Text>
                                    </View>
                                );
                            })}
                            {chatMessages.length > 20 ? (
                                <Pressable
                                    onPress={() => onOpenNode(preview.primaryNode)}
                                    style={{alignItems: 'center', paddingVertical: 6}}>
                                    <Text style={{fontSize: 13, fontWeight: '600', color: palette.accent}}>
                                        View all {chatMessages.length} messages
                                    </Text>
                                </Pressable>
                            ) : null}
                        </View>
                    )
                ) : (
                    <>
                        {parsedDoc && parsedDoc.blocks.length > 0 ? (
                            <RenderedHtmlView document={parsedDoc} />
                        ) : null}

                        {svgText && !htmlContainsChart ? (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Expand visual preview"
                                onPress={() => preview.svgNode && onOpenNode(preview.svgNode)}
                                style={{
                                    borderRadius: 12,
                                    overflow: 'hidden',
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    backgroundColor: palette.surface,
                                    aspectRatio: 16 / 9,
                                    width: '100%'
                                }}>
                                <SvgXml xml={svgText} width="100%" height="100%" />
                            </Pressable>
                        ) : null}
                    </>
                )}

                {quickExports.length > 0 || onSwitchToData ? (
                    <View
                        style={{
                            flexDirection: 'row',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: 8,
                            paddingTop: 4,
                            borderTopWidth: 1,
                            borderTopColor: palette.border
                        }}>
                        {quickExports.map(item => (
                            <Pressable
                                key={item.path}
                                accessibilityRole="button"
                                onPress={() => onOpenNode(item)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 6,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    backgroundColor: palette.surface
                                }}>
                                <ChipIcon node={item} />
                                <Text style={{fontSize: 12, fontWeight: '600', color: palette.text}}>
                                    {chipLabel(item)}
                                </Text>
                            </Pressable>
                        ))}
                        {onSwitchToData && dataFileCount > 0 ? (
                            <Pressable
                                accessibilityRole="button"
                                onPress={onSwitchToData}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 6,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: palette.accentBorder,
                                    backgroundColor: palette.accentSoft
                                }}>
                                <Database size={12} color={palette.accent} />
                                <Text style={{fontSize: 12, fontWeight: '600', color: palette.accent}}>
                                    Raw data ({dataFileCount})
                                </Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
            </View>
        </View>
    );
}
