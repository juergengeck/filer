import {useEffect, useMemo, useState} from 'react';
import {
    ActivityIndicator,
    Alert,
    Image,
    Modal,
    Pressable,
    ScrollView,
    Share,
    Text,
    TextInput,
    View
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Check, Code2, ExternalLink, Eye, Pencil, Share2, Trash2, X} from 'lucide-react-native';
import {SvgXml} from 'react-native-svg';
import type {MobileFilerNode} from '../../src/runtime/mobile-filer-reader';
import type Model from '../../src/runtime/Model';
import {palette} from '../../src/theme';
import {
    formatByteSize,
    formatHumanFileLabel,
    stripPersonHashBrackets
} from '../utils/personDisplay';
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
        blobHash?: string;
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
    other: string[];
}

export interface DatatypeFilePreviewModalProps {
    node: MobileFilerNode;
    model: Model;
    onClose: () => void;
    onOpenInFiles?: () => void;
    onNavigateToPath?: (path: string) => void;
    onMutated?: () => void;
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

function formatTimestamp(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const iso = new Date(ms).toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function parseVcard(raw: string): ParsedVcard {
    const unfolded = raw.replace(/\r\n[ \t]/g, '');
    const result: ParsedVcard = {emails: [], phones: [], other: []};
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
        else if (key === 'IMPP') result.other.push(value);
    }
    return result;
}

function isBitmapImageMime(mime: string | undefined, name: string): boolean {
    if (mime && mime.startsWith('image/') && mime !== 'image/svg+xml') return true;
    return /\.(?:jpe?g|png|webp|gif|bmp)$/iu.test(name);
}

function isSvgNode(node: MobileFilerNode): boolean {
    return node.mimeType === 'image/svg+xml' || node.name.toLowerCase().endsWith('.svg');
}

function isVcardNode(node: MobileFilerNode): boolean {
    return node.mimeType === 'text/vcard' || node.name.toLowerCase().endsWith('.vcf');
}

function isJsonNode(node: MobileFilerNode): boolean {
    return node.mimeType === 'application/json' || node.name.toLowerCase().endsWith('.json');
}

function isHtmlNode(node: MobileFilerNode): boolean {
    return node.mimeType === 'text/html' || /\.html?$/iu.test(node.name);
}

function isCsvNode(node: MobileFilerNode): boolean {
    return node.mimeType === 'text/csv' || node.name.toLowerCase().endsWith('.csv');
}

function parseCsvRows(raw: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (inQuotes) {
            if (ch === '"') {
                if (raw[i + 1] === '"') {
                    field += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                field += ch;
            }
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(field);
            field = '';
        } else if (ch === '\r') {
            if (raw[i + 1] === '\n') i += 1;
            row.push(field);
            if (row.some(cell => cell.length > 0)) rows.push(row);
            row = [];
            field = '';
        } else if (ch === '\n') {
            row.push(field);
            if (row.some(cell => cell.length > 0)) rows.push(row);
            row = [];
            field = '';
        } else {
            field += ch;
        }
    }
    row.push(field);
    if (row.some(cell => cell.length > 0)) rows.push(row);
    return rows;
}

function isChatTranscriptNode(node: MobileFilerNode): boolean {
    return node.surfaceType === 'Topic'
        && (node.facetId === 'chat-html' || node.facetId === 'chat-md'
            || node.name === 'chat.html' || node.name === 'chat.md');
}

export default function DatatypeFilePreviewModal({
    node,
    model,
    onClose,
    onOpenInFiles,
    onNavigateToPath,
    onMutated
}: DatatypeFilePreviewModalProps) {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [bytes, setBytes] = useState<Uint8Array | null>(null);
    const [chatMessages, setChatMessages] = useState<PreviewChatMessage[] | null>(null);
    const [attachmentDataUris, setAttachmentDataUris] = useState<Record<string, string>>({});
    const [showSource, setShowSource] = useState(false);
    const [editing, setEditing] = useState(false);
    const [draftText, setDraftText] = useState('');
    const [saving, setSaving] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);

    const fileLabel = useMemo(() => formatHumanFileLabel(node), [node]);

    const siblingMessagesPath = useMemo(() => {
        if (!isChatTranscriptNode(node)) return null;
        return `${node.parentPath}/one/messages.json`;
    }, [node]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setBytes(null);
        setChatMessages(null);
        setAttachmentDataUris({});
        setShowSource(false);
        setEditing(false);
        setActionError(null);

        (async () => {
            try {
                const loaded = await model.readFileBytes(node.path);
                if (cancelled) return;
                setBytes(loaded);

                if (siblingMessagesPath) {
                    try {
                        const rawMessages = await model.readFileBytes(siblingMessagesPath);
                        if (cancelled) return;
                        const parsed = JSON.parse(decodeUtf8(rawMessages)) as PreviewChatMessage[];
                        if (Array.isArray(parsed)) {
                            setChatMessages(parsed);
                            const nextUris: Record<string, string> = {};
                            for (const message of parsed) {
                                for (const att of message.attachments ?? []) {
                                    if (!isBitmapImageMime(att.mime, att.filename)) continue;
                                    const attPath = `${node.parentPath}/attachments/${att.filename}`;
                                    try {
                                        const attBytes = await model.readFileBytes(attPath);
                                        if (cancelled) return;
                                        const mime = att.mime || 'image/jpeg';
                                        nextUris[att.filename] = `data:${mime};base64,${bytesToBase64(attBytes)}`;
                                    } catch {
                                        // Attachment blob may still be arriving.
                                    }
                                }
                            }
                            if (!cancelled) setAttachmentDataUris(nextUris);
                        }
                    } catch {
                        // Fall back cleanly to raw transcript text.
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
    }, [node.path, node.parentPath, siblingMessagesPath, model]);

    const decodedText = useMemo(() => (bytes ? decodeUtf8(bytes) : ''), [bytes]);
    const imageDataUri = useMemo(() => {
        if (!bytes || !isBitmapImageMime(node.mimeType, node.name)) return null;
        const mime = node.mimeType || 'image/jpeg';
        return `data:${mime};base64,${bytesToBase64(bytes)}`;
    }, [bytes, node.mimeType, node.name]);

    const parsedVcard = useMemo(
        () => (bytes && isVcardNode(node) ? parseVcard(decodedText) : null),
        [bytes, node, decodedText]
    );

    const parsedHtml = useMemo(
        () => (bytes && isHtmlNode(node) && !isChatTranscriptNode(node) ? parseRenderedHtmlDocument(decodedText) : null),
        [bytes, node, decodedText]
    );

    const parsedCsv = useMemo(
        () => (bytes && isCsvNode(node) ? parseCsvRows(decodedText) : null),
        [bytes, node, decodedText]
    );

    const prettyJson = useMemo(() => {
        if (!bytes || !isJsonNode(node)) return null;
        try {
            return JSON.stringify(JSON.parse(decodedText), null, 2);
        } catch {
            return decodedText;
        }
    }, [bytes, node, decodedText]);

    const supportsRenderedToggle = Boolean(
        (chatMessages && chatMessages.length > 0)
        || parsedVcard
        || (parsedHtml && parsedHtml.blocks.length > 0)
        || (parsedCsv && parsedCsv.length > 0)
        || (isSvgNode(node) && bytes)
    );

    const canShareText = Boolean(bytes && !imageDataUri && decodedText.length > 0);
    const isWritableFile = Boolean(node.writable && node.kind === 'file');
    const canEditText = Boolean(isWritableFile && bytes && !imageDataUri);

    const handleStartEdit = () => {
        setActionError(null);
        setDraftText(decodedText);
        setEditing(true);
    };

    const handleSaveEdit = async () => {
        setSaving(true);
        setActionError(null);
        try {
            await model.writeFile(node.path, draftText);
            setBytes(new TextEncoder().encode(draftText));
            setEditing(false);
            onMutated?.();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : String(err));
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteFile = () => {
        Alert.alert(
            `Delete "${node.name}"?`,
            'This removes the file from ONE Filer and Apple/Android Files.',
            [
                {text: 'Cancel', style: 'cancel'},
                {
                    text: 'Delete',
                    style: 'destructive',
                    onPress: () => {
                        setSaving(true);
                        setActionError(null);
                        void model.deleteFilesItem(node.path)
                            .then(() => {
                                onMutated?.();
                                onClose();
                            })
                            .catch(err => setActionError(err instanceof Error ? err.message : String(err)))
                            .finally(() => setSaving(false));
                    }
                }
            ]
        );
    };

    const handleShare = async () => {
        if (!canShareText) return;
        try {
            await Share.share({
                title: node.name,
                message: prettyJson ?? decodedText
            });
        } catch {
            // User cancelled share sheet.
        }
    };

    const renderBody = () => {
        if (loading) {
            return (
                <View style={{paddingVertical: 48, alignItems: 'center', gap: 12}}>
                    <ActivityIndicator color={palette.accent} />
                    <Text style={{color: palette.textMuted, fontSize: 14}}>Loading {fileLabel.title}…</Text>
                </View>
            );
        }
        if (error) {
            return (
                <View
                    style={{
                        padding: 16,
                        borderRadius: 14,
                        backgroundColor: palette.dangerSoft,
                        borderWidth: 1,
                        borderColor: palette.dangerBorder
                    }}>
                    <Text style={{color: palette.danger, fontSize: 14}}>{error}</Text>
                </View>
            );
        }
        if (!bytes) return null;

        if (editing) {
            return (
                <View style={{gap: 12}}>
                    <TextInput
                        testID="file-preview-editor"
                        value={draftText}
                        onChangeText={setDraftText}
                        multiline
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!saving}
                        style={{
                            borderRadius: 14,
                            padding: 14,
                            minHeight: 280,
                            textAlignVertical: 'top',
                            fontSize: 14,
                            lineHeight: 20,
                            fontFamily: isJsonNode(node) ? 'Menlo' : undefined,
                            backgroundColor: palette.surface,
                            borderWidth: 1,
                            borderColor: palette.accentBorder,
                            color: palette.text
                        }}
                    />
                    <View style={{flexDirection: 'row', gap: 10}}>
                        <Pressable
                            testID="file-preview-save"
                            accessibilityRole="button"
                            disabled={saving}
                            onPress={() => void handleSaveEdit()}
                            style={{
                                flex: 1,
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 6,
                                borderRadius: 12,
                                backgroundColor: palette.accent,
                                minHeight: 44,
                                opacity: saving ? 0.6 : 1
                            }}>
                            <Check size={16} color="#ffffff" />
                            <Text style={{color: '#ffffff', fontSize: 14, fontWeight: '700'}}>
                                {saving ? 'Saving…' : 'Save changes'}
                            </Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            disabled={saving}
                            onPress={() => setEditing(false)}
                            style={{
                                paddingHorizontal: 18,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: palette.border,
                                backgroundColor: palette.surfaceMuted,
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 44
                            }}>
                            <Text style={{color: palette.text, fontSize: 14, fontWeight: '600'}}>
                                Cancel
                            </Text>
                        </Pressable>
                    </View>
                </View>
            );
        }

        if (!showSource && chatMessages && chatMessages.length > 0) {
            const ownId = model.ownerId;
            return (
                <View style={{gap: 10}}>
                    {chatMessages.map(msg => {
                        const isOwn = Boolean(ownId && msg.senderId === ownId);
                        return (
                            <View
                                key={msg.hash}
                                style={{
                                    alignSelf: isOwn ? 'flex-end' : 'flex-start',
                                    maxWidth: '88%',
                                    borderRadius: 16,
                                    padding: 12,
                                    gap: 6,
                                    backgroundColor: isOwn ? palette.accentSoft : palette.surface,
                                    borderWidth: 1,
                                    borderColor: isOwn ? palette.accentBorder : palette.border
                                }}>
                                <Text style={{fontSize: 12, fontWeight: '700', color: palette.textMuted}}>
                                    {msg.senderName}
                                </Text>
                                {msg.retracted ? (
                                    <Text style={{fontSize: 14, fontStyle: 'italic', color: palette.textMuted}}>
                                        Message retracted
                                    </Text>
                                ) : msg.text.length > 0 ? (
                                    <Text selectable style={{fontSize: 15, lineHeight: 21, color: palette.text}}>
                                        {msg.text}
                                    </Text>
                                ) : null}
                                {(msg.attachments ?? []).map(att => {
                                    const attUri = attachmentDataUris[att.filename];
                                    const attPath = `${node.parentPath}/attachments/${att.filename}`;
                                    if (attUri) {
                                        return (
                                            <Pressable
                                                key={`${msg.hash}:${att.filename}`}
                                                onPress={() => onNavigateToPath?.(attPath)}>
                                                <Image
                                                    source={{uri: attUri}}
                                                    resizeMode="cover"
                                                    style={{
                                                        width: 240,
                                                        height: 180,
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
                                            onPress={() => onNavigateToPath?.(attPath)}
                                            style={{
                                                paddingHorizontal: 10,
                                                paddingVertical: 6,
                                                borderRadius: 8,
                                                backgroundColor: palette.surfaceMuted,
                                                borderWidth: 1,
                                                borderColor: palette.border
                                            }}>
                                            <Text style={{fontSize: 13, color: palette.accent, fontWeight: '600'}}>
                                                {att.displayName ?? att.filename} ({formatByteSize(att.size)})
                                            </Text>
                                        </Pressable>
                                    );
                                })}
                                <Text style={{fontSize: 11, color: palette.textMuted, alignSelf: 'flex-end'}}>
                                    {formatTimestamp(msg.timestampMs)}
                                </Text>
                            </View>
                        );
                    })}
                </View>
            );
        }

        if (!showSource && isSvgNode(node)) {
            return (
                <View
                    style={{
                        borderRadius: 16,
                        overflow: 'hidden',
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.surface,
                        aspectRatio: 16 / 9,
                        width: '100%'
                    }}>
                    <SvgXml xml={decodedText} width="100%" height="100%" />
                </View>
            );
        }

        if (!showSource && parsedVcard) {
            const uidMatch = parsedVcard.uid?.match(/([0-9a-f]{64})$/iu);
            return (
                <PersonDetailCard
                    person={{
                        displayName: parsedVcard.fullName ?? fileLabel.title,
                        ...(parsedVcard.emails[0] ? {email: parsedVcard.emails[0]} : {}),
                        ...(parsedVcard.nickname ? {handle: parsedVcard.nickname} : {}),
                        ...(uidMatch?.[1] ? {personId: uidMatch[1]} : {}),
                        relationship: 'Contact',
                        isConnected: false,
                        connectedDeviceCount: 0,
                        endpointCount: 0,
                        devices: []
                    }}
                    organization={parsedVcard.organization}
                    title={parsedVcard.title}
                    phones={parsedVcard.phones}
                    extraEmails={parsedVcard.emails.slice(1)}
                />
            );
        }

        if (!showSource && parsedHtml && parsedHtml.blocks.length > 0) {
            return <RenderedHtmlView document={parsedHtml} showHeader />;
        }

        if (!showSource && parsedCsv && parsedCsv.length > 0) {
            const [headers, ...dataRows] = parsedCsv;
            return (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator
                    style={{
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.surface
                    }}>
                    <View>
                        <View
                            style={{
                                flexDirection: 'row',
                                backgroundColor: palette.surfaceSubtle,
                                borderBottomWidth: 1,
                                borderBottomColor: palette.border,
                                paddingVertical: 9,
                                paddingHorizontal: 6
                            }}>
                            {headers.map((header, idx) => (
                                <Text
                                    key={`csv-h-${idx}`}
                                    style={{
                                        width: 140,
                                        paddingHorizontal: 6,
                                        fontSize: 11,
                                        fontWeight: '700',
                                        letterSpacing: 0.3,
                                        color: palette.textMuted
                                    }}>
                                    {header.toUpperCase()}
                                </Text>
                            ))}
                        </View>
                        {dataRows.map((row, rowIdx) => (
                            <View
                                key={`csv-r-${rowIdx}`}
                                style={{
                                    flexDirection: 'row',
                                    paddingVertical: 8,
                                    paddingHorizontal: 6,
                                    backgroundColor: rowIdx % 2 === 1 ? palette.surfaceSubtle : palette.surface,
                                    borderBottomWidth: rowIdx < dataRows.length - 1 ? 1 : 0,
                                    borderBottomColor: palette.border
                                }}>
                                {row.map((cell, cellIdx) => (
                                    <Text
                                        key={`csv-c-${rowIdx}-${cellIdx}`}
                                        selectable
                                        style={{
                                            width: 140,
                                            paddingHorizontal: 6,
                                            fontSize: 13,
                                            lineHeight: 18,
                                            color: palette.text
                                        }}>
                                        {stripPersonHashBrackets(cell)}
                                    </Text>
                                ))}
                            </View>
                        ))}
                    </View>
                </ScrollView>
            );
        }

        if (imageDataUri) {
            return (
                <View
                    style={{
                        borderRadius: 16,
                        overflow: 'hidden',
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: '#000000',
                        minHeight: 280,
                        justifyContent: 'center'
                    }}>
                    <Image
                        source={{uri: imageDataUri}}
                        resizeMode="contain"
                        style={{width: '100%', height: 360}}
                    />
                </View>
            );
        }

        if (prettyJson !== null) {
            return (
                <View
                    style={{
                        borderRadius: 14,
                        padding: 14,
                        backgroundColor: palette.surface,
                        borderWidth: 1,
                        borderColor: palette.border
                    }}>
                    <Text selectable style={{fontSize: 12, lineHeight: 18, fontFamily: 'Menlo', color: palette.text}}>
                        {prettyJson}
                    </Text>
                </View>
            );
        }

        return (
            <View
                style={{
                    borderRadius: 14,
                    padding: 14,
                    backgroundColor: palette.surface,
                    borderWidth: 1,
                    borderColor: palette.border
                }}>
                <Text selectable style={{fontSize: 14, lineHeight: 20, color: palette.text}}>
                    {decodedText || '(empty file)'}
                </Text>
            </View>
        );
    };

    const resolvedSize = bytes?.byteLength ?? node.size;

    return (
        <Modal
            visible
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={onClose}>
            <SafeAreaView style={{flex: 1, backgroundColor: palette.surfaceSubtle}}>
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingHorizontal: 16,
                        paddingVertical: 12,
                        backgroundColor: palette.surface,
                        borderBottomWidth: 1,
                        borderBottomColor: palette.border,
                        gap: 10
                    }}>
                    <View style={{flex: 1, gap: 2}}>
                        <Text numberOfLines={1} style={{fontSize: 17, fontWeight: '700', color: palette.text}}>
                            {fileLabel.title}
                        </Text>
                        <Text numberOfLines={1} style={{fontSize: 12, color: palette.textMuted}}>
                            {[
                                fileLabel.kindLabel,
                                resolvedSize !== undefined ? formatByteSize(resolvedSize) : null
                            ].filter(Boolean).join(' · ')}
                        </Text>
                    </View>
                    {canEditText && !editing ? (
                        <Pressable
                            testID="file-preview-edit"
                            accessibilityRole="button"
                            accessibilityLabel="Edit file"
                            onPress={handleStartEdit}
                            style={{
                                width: 36,
                                height: 36,
                                borderRadius: 10,
                                backgroundColor: palette.accentSoft,
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}>
                            <Pencil size={16} color={palette.accent} />
                        </Pressable>
                    ) : null}
                    {isWritableFile && !editing ? (
                        <Pressable
                            testID="file-preview-delete"
                            accessibilityRole="button"
                            accessibilityLabel="Delete file"
                            onPress={handleDeleteFile}
                            style={{
                                width: 36,
                                height: 36,
                                borderRadius: 10,
                                backgroundColor: palette.dangerSoft,
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}>
                            <Trash2 size={16} color={palette.danger} />
                        </Pressable>
                    ) : null}
                    {canShareText ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Share file"
                            onPress={() => void handleShare()}
                            style={{
                                width: 36,
                                height: 36,
                                borderRadius: 10,
                                backgroundColor: palette.surfaceMuted,
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}>
                            <Share2 size={17} color={palette.text} />
                        </Pressable>
                    ) : null}
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Close preview"
                        onPress={onClose}
                        style={{
                            width: 36,
                            height: 36,
                            borderRadius: 10,
                            backgroundColor: palette.surfaceMuted,
                            alignItems: 'center',
                            justifyContent: 'center'
                        }}>
                        <X size={18} color={palette.text} />
                    </Pressable>
                </View>

                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingHorizontal: 16,
                        paddingVertical: 8,
                        gap: 8,
                        backgroundColor: palette.surface,
                        borderBottomWidth: 1,
                        borderBottomColor: palette.border
                    }}>
                    <Text numberOfLines={1} style={{flex: 1, fontSize: 12, color: palette.textMuted}}>
                        {stripPersonHashBrackets(node.path)}
                    </Text>
                    {supportsRenderedToggle ? (
                        <View
                            style={{
                                flexDirection: 'row',
                                padding: 2,
                                borderRadius: 9,
                                backgroundColor: palette.surfaceMuted,
                                borderWidth: 1,
                                borderColor: palette.border
                            }}>
                            <Pressable
                                accessibilityRole="tab"
                                accessibilityState={{selected: !showSource}}
                                onPress={() => setShowSource(false)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: 7,
                                    backgroundColor: !showSource ? palette.surface : 'transparent'
                                }}>
                                <Eye size={12} color={!showSource ? palette.accent : palette.textMuted} />
                                <Text style={{fontSize: 11, fontWeight: '600', color: !showSource ? palette.text : palette.textMuted}}>
                                    Preview
                                </Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="tab"
                                accessibilityState={{selected: showSource}}
                                onPress={() => setShowSource(true)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: 7,
                                    backgroundColor: showSource ? palette.surface : 'transparent'
                                }}>
                                <Code2 size={12} color={showSource ? palette.accent : palette.textMuted} />
                                <Text style={{fontSize: 11, fontWeight: '600', color: showSource ? palette.text : palette.textMuted}}>
                                    Source
                                </Text>
                            </Pressable>
                        </View>
                    ) : null}
                    {onOpenInFiles ? (
                        <Pressable
                            accessibilityRole="button"
                            onPress={onOpenInFiles}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 6,
                                borderRadius: 8,
                                backgroundColor: palette.accentSoft,
                                borderWidth: 1,
                                borderColor: palette.accentBorder
                            }}>
                            <ExternalLink size={12} color={palette.accent} />
                            <Text style={{fontSize: 12, fontWeight: '600', color: palette.accent}}>
                                Files
                            </Text>
                        </Pressable>
                    ) : null}
                </View>

                <ScrollView
                    style={{flex: 1}}
                    contentContainerStyle={{padding: 16, gap: 16, paddingBottom: 32}}>
                    {actionError ? (
                        <View
                            style={{
                                padding: 12,
                                borderRadius: 12,
                                backgroundColor: palette.dangerSoft,
                                borderWidth: 1,
                                borderColor: palette.dangerBorder
                            }}>
                            <Text style={{color: palette.danger, fontSize: 13}}>{actionError}</Text>
                        </View>
                    ) : null}
                    {renderBody()}
                </ScrollView>
            </SafeAreaView>
        </Modal>
    );
}
