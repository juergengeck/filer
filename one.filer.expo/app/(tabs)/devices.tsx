import {useRef, useState} from 'react';
import {
    ActivityIndicator,
    Pressable,
    RefreshControl,
    ScrollView,
    Share,
    Switch,
    Text,
    TextInput,
    View
} from 'react-native';
import {QrCode, Smartphone} from 'lucide-react-native';
import {InvitationQrScannerModal} from '../../ios-ui/components/InvitationQrScannerModal';
import {PersonDetailCard} from '../../ios-ui/components/PersonDetailCard';
import {useModel} from '../../ios-ui/hooks/ModelContext';
import {useDiscoveredDevices} from '../../ios-ui/hooks/useDiscoveredDevices';
import {usePairedPeers} from '../../ios-ui/hooks/usePairedPeers';
import type {
    DiscoveredDeviceView,
    DiscoveryDiagnostics
} from '../../src/runtime/device-discovery';
import {
    parseInvitationEnvelope,
    type InvitationMode,
    type ParsedInvitationEnvelope
} from '../../src/runtime/invitation-codec';
import {palette} from '../../src/theme';

const MODES: Array<{mode: InvitationMode; label: string}> = [
    {mode: 'IoM', label: 'This person'},
    {mode: 'IoP', label: 'Partner'}
];

function formatDiscoverySummary(diagnostics: DiscoveryDiagnostics): string {
    const parts: string[] = [];
    if (!diagnostics.localMdnsSupported) {
        parts.push('LAN unavailable');
    } else if (diagnostics.localDiscoveryActive) {
        parts.push('LAN active');
    } else {
        parts.push('LAN paused');
    }

    if (diagnostics.glueStatus === 'connected') {
        parts.push('glue.one connected');
    } else if (diagnostics.glueStatus === 'connecting') {
        parts.push('glue.one connecting…');
    } else if (diagnostics.glueStatus === 'error') {
        parts.push('glue.one offline');
    }
    return parts.join(' · ');
}

function formatDeviceSubtitle(device: DiscoveredDeviceView): string {
    const parts: string[] = [];
    if (device.os) {
        parts.push(device.os);
    } else if (device.deviceType) {
        parts.push(device.deviceType);
    } else if (device.platform) {
        parts.push(device.platform);
    }
    if (device.deviceModel) {
        parts.push(device.deviceModel);
    }
    if (device.app) {
        parts.push(device.app);
    }
    if (device.address) {
        parts.push(device.port ? `${device.address}:${device.port}` : device.address);
    } else if (device.sources.includes('glue')) {
        parts.push('glue.one relay');
    }
    return parts.join(' · ') || 'Nearby device';
}

function formatOwnerLabel(ownerName?: string, ownerEmail?: string): string | null {
    if (ownerName && ownerEmail) return `${ownerName} (${ownerEmail})`;
    return ownerName ?? ownerEmail ?? null;
}

export default function DevicesTab() {
    const model = useModel();
    const {peers, ownIdentities, loading, refresh} = usePairedPeers(model);
    const {
        discovered,
        diagnostics,
        ownDevices,
        refreshDiscovery,
        toggleLocalDiscovery,
        connectDevice
    } = useDiscoveredDevices(model);
    const [mode, setMode] = useState<InvitationMode>('IoM');
    const [invitation, setInvitation] = useState<string | null>(null);
    const [invitationInput, setInvitationInput] = useState('');
    const [scannerOpen, setScannerOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [connectingId, setConnectingId] = useState<string | null>(null);
    const [togglingDiscovery, setTogglingDiscovery] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const acceptInFlightRef = useRef(false);

    const refreshAll = async () => {
        setError(null);
        await Promise.allSettled([refresh(), refreshDiscovery()]);
    };

    const handleToggleDiscovery = async (enabled: boolean) => {
        setTogglingDiscovery(true);
        setError(null);
        try {
            await toggleLocalDiscovery(enabled);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setTogglingDiscovery(false);
        }
    };

    const handleConnectDiscovered = async (device: DiscoveredDeviceView) => {
        setConnectingId(device.deviceId);
        setError(null);
        setNotice(null);
        try {
            await connectDevice(device);
            setNotice(`Connected to ${device.name}.`);
            await refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setConnectingId(null);
        }
    };

    const createInvitation = async () => {
        if (!model.connections) {
            setError('Connections are not ready yet.');
            return;
        }
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            const url = await model.createInvitationUrl(mode);
            setInvitation(url);
            setNotice('Share this invitation URL with the other device, then accept it there.');
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };

    const shareInvitation = async () => {
        if (!invitation) return;
        try {
            await Share.share({message: invitation});
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
    };

    const acceptParsedInvitation = async (
        envelope: ParsedInvitationEnvelope,
        clearInputOnSuccess: boolean
    ) => {
        if (acceptInFlightRef.current) return;
        if (!model.connections) {
            setError('Connections are not ready yet.');
            return;
        }
        acceptInFlightRef.current = true;
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            const result = await model.acceptInvitation(envelope);
            if (clearInputOnSuccess) setInvitationInput('');
            setNotice(
                result.addedIdentity
                    ? 'Canonical identity added to this device and pairing started.'
                    : 'Pairing started. Watch the peer list for the new device.'
            );
            await refresh();
        } catch (err) {
            setNotice(null);
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            acceptInFlightRef.current = false;
            setBusy(false);
        }
    };

    const acceptPastedInvitation = async () => {
        let envelope: ParsedInvitationEnvelope;
        try {
            envelope = parseInvitationEnvelope(invitationInput);
        } catch (err) {
            setNotice(null);
            setError(err instanceof Error ? err.message : String(err));
            return;
        }
        await acceptParsedInvitation(envelope, true);
    };

    const handleScannedInvitation = (envelope: ParsedInvitationEnvelope) => {
        setScannerOpen(false);
        void acceptParsedInvitation(envelope, false);
    };

    const otherOwnDevices = ownDevices.filter(device => !device.isCurrentDevice);

    return (
        <ScrollView
            style={{flex: 1, backgroundColor: palette.surfaceSubtle}}
            contentContainerStyle={{padding: 16, gap: 18, paddingBottom: 32}}
            refreshControl={
                <RefreshControl refreshing={loading} onRefresh={() => void refreshAll()} />
            }>
            <View testID="devices-discovered-section" style={{gap: 8}}>
                <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
                    <View style={{flex: 1, gap: 2}}>
                        <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                            Discovered devices
                        </Text>
                        <Text style={{fontSize: 12, color: palette.textMuted}}>
                            {formatDiscoverySummary(diagnostics)}
                        </Text>
                    </View>
                    <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                        <Text style={{fontSize: 12, color: palette.textMuted}}>LAN</Text>
                        <Switch
                            testID="devices-local-discovery-toggle"
                            accessibilityLabel="Local network discovery"
                            value={diagnostics.localDiscoveryEnabled}
                            disabled={togglingDiscovery || !diagnostics.localMdnsSupported}
                            onValueChange={enabled => void handleToggleDiscovery(enabled)}
                            trackColor={{false: palette.border, true: palette.accent}}
                            thumbColor="#ffffff"
                        />
                    </View>
                </View>

                {diagnostics.localMdnsUnavailableReason ? (
                    <Text style={{fontSize: 12, color: palette.textMuted}}>
                        {diagnostics.localMdnsUnavailableReason}
                    </Text>
                ) : null}

                {diagnostics.localMdnsError ? (
                    <Text style={{fontSize: 12, color: palette.textMuted}}>
                        LAN: {diagnostics.localMdnsError}
                    </Text>
                ) : null}

                {diagnostics.glueError ? (
                    <Text style={{fontSize: 12, color: palette.textMuted}}>
                        glue.one: {diagnostics.glueError}
                    </Text>
                ) : null}

                {discovered.length === 0 ? (
                    <Text style={{fontSize: 14, color: palette.textMuted}}>
                        No nearby or glue.one devices discovered yet. Pull down to refresh.
                    </Text>
                ) : (
                    discovered.map(device => {
                        const isConnecting = connectingId === device.deviceId;
                        const canConnect =
                            !device.isConnected
                            && Boolean(device.publicEncryptionKey)
                            && connectingId === null;
                        return (
                            <View
                                key={device.key}
                                testID={`discovered-device-${device.deviceId}`}
                                style={{
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    borderRadius: 14,
                                    padding: 13,
                                    backgroundColor: palette.surface,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 12
                                }}>
                                <View style={{flex: 1, gap: 4}}>
                                    <View style={{flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6}}>
                                        <Text style={{fontSize: 15, fontWeight: '600', color: palette.text}}>
                                            {device.name}
                                        </Text>
                                        {device.isOwnPerson ? (
                                            <View style={{
                                                borderRadius: 999,
                                                paddingHorizontal: 8,
                                                paddingVertical: 2,
                                                backgroundColor: palette.accent
                                            }}>
                                                <Text style={{fontSize: 11, fontWeight: '600', color: '#ffffff'}}>
                                                    This person
                                                </Text>
                                            </View>
                                        ) : null}
                                        {device.sources.map(source => (
                                            <View
                                                key={source}
                                                style={{
                                                    borderRadius: 999,
                                                    borderWidth: 1,
                                                    borderColor: palette.border,
                                                    paddingHorizontal: 8,
                                                    paddingVertical: 2,
                                                    backgroundColor: palette.surface
                                                }}>
                                                <Text style={{fontSize: 11, fontWeight: '600', color: palette.textMuted}}>
                                                    {source === 'mdns' ? 'LAN' : source === 'glue' ? 'glue.one' : source}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                    <Text style={{fontSize: 12, color: palette.textMuted}}>
                                        {formatDeviceSubtitle(device)}
                                    </Text>
                                    {!device.isOwnPerson && formatOwnerLabel(device.ownerName, device.ownerEmail) ? (
                                        <Text style={{fontSize: 12, color: palette.textMuted}}>
                                            Owner: {formatOwnerLabel(device.ownerName, device.ownerEmail)}
                                        </Text>
                                    ) : null}
                                    {device.transports.length > 0 ? (
                                        <Text style={{fontSize: 11, color: palette.textMuted}}>
                                            Transports: {device.transports.join(', ')}
                                        </Text>
                                    ) : null}
                                    {device.services.length > 0 ? (
                                        <Text style={{fontSize: 11, color: palette.textMuted}}>
                                            Services: {device.services.join(', ')}
                                        </Text>
                                    ) : null}
                                </View>
                                {device.isConnected ? (
                                    <View style={{
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: palette.border,
                                        paddingHorizontal: 10,
                                        paddingVertical: 6,
                                        backgroundColor: palette.surface
                                    }}>
                                        <Text style={{fontSize: 12, fontWeight: '600', color: palette.text}}>
                                            Connected
                                        </Text>
                                    </View>
                                ) : device.publicEncryptionKey ? (
                                    <Pressable
                                        testID={`discovered-device-connect-${device.deviceId}`}
                                        accessibilityRole="button"
                                        disabled={!canConnect}
                                        onPress={() => void handleConnectDiscovered(device)}
                                        style={{
                                            borderRadius: 10,
                                            backgroundColor: palette.accent,
                                            paddingHorizontal: 12,
                                            paddingVertical: 8,
                                            minWidth: 78,
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            opacity: !canConnect ? 0.6 : 1
                                        }}>
                                        {isConnecting ? (
                                            <ActivityIndicator color="#ffffff" size="small" />
                                        ) : (
                                            <Text style={{fontSize: 13, fontWeight: '700', color: '#ffffff'}}>
                                                Connect
                                            </Text>
                                        )}
                                    </Pressable>
                                ) : null}
                            </View>
                        );
                    })
                )}
            </View>

            <View style={{gap: 8}}>
                <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                    Paired devices
                </Text>
                {loading ? (
                    <ActivityIndicator color={palette.accent} />
                ) : peers.length === 0 && otherOwnDevices.length === 0 && ownIdentities.length === 0 ? (
                    <Text style={{fontSize: 14, color: palette.textMuted}}>
                        No paired devices yet. Connect a discovered device above, or create an
                        invitation below and accept it on your other device.
                    </Text>
                ) : (
                    <>
                        {ownIdentities.map(identity => (
                            <PersonDetailCard
                                key={`own-identity:${identity.id}`}
                                compact
                                person={{
                                    displayName: identity.name,
                                    ...(identity.email ? {email: identity.email} : {}),
                                    personId: identity.id,
                                    relationship: 'This person',
                                    isConnected: identity.devices.some(d => d.isConnected),
                                    connectedDeviceCount: identity.devices.filter(d => d.isConnected).length,
                                    endpointCount: identity.endpoints,
                                    devices: identity.devices
                                }}
                            />
                        ))}
                        {otherOwnDevices.map(device => {
                            const meta = [
                                'This person',
                                device.os ?? device.platform,
                                device.deviceModel,
                                device.app,
                                device.connectionState
                            ].filter(Boolean);
                            return (
                                <View
                                    key={`own:${device.deviceId}`}
                                    style={{
                                        borderWidth: 1,
                                        borderColor: palette.border,
                                        borderRadius: 14,
                                        padding: 13,
                                        backgroundColor: palette.surface,
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 12
                                    }}>
                                    <View
                                        style={{
                                            width: 40,
                                            height: 40,
                                            borderRadius: 20,
                                            backgroundColor: palette.accentSoft,
                                            alignItems: 'center',
                                            justifyContent: 'center'
                                        }}>
                                        <Smartphone size={18} color={palette.accent} />
                                    </View>
                                    <View style={{flex: 1, gap: 3}}>
                                        <Text style={{fontSize: 15, fontWeight: '700', color: palette.text}}>
                                            {device.name}
                                        </Text>
                                        <Text style={{fontSize: 12, color: palette.textMuted}}>
                                            {meta.join(' · ')}
                                        </Text>
                                        {device.transports && device.transports.length > 0 ? (
                                            <Text style={{fontSize: 11, color: palette.textMuted}}>
                                                Transports: {device.transports.join(', ')}
                                            </Text>
                                        ) : null}
                                    </View>
                                </View>
                            );
                        })}
                        {peers.map(peer => (
                            <PersonDetailCard
                                key={peer.id}
                                compact
                                person={{
                                    displayName: peer.name,
                                    ...(peer.email ? {email: peer.email} : {}),
                                    personId: peer.id,
                                    relationship: peer.isTrusted ? 'Trusted peer' : 'Contact',
                                    isConnected: peer.devices.some(d => d.isConnected),
                                    connectedDeviceCount: peer.devices.filter(d => d.isConnected).length,
                                    endpointCount: peer.endpoints,
                                    devices: peer.devices
                                }}
                            />
                        ))}
                    </>
                )}
            </View>

            <View style={{gap: 8}}>
                <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                    Pair a new device
                </Text>
                <View style={{flexDirection: 'row', gap: 8}}>
                    {MODES.map(entry => {
                        const selected = mode === entry.mode;
                        return (
                            <Pressable
                                key={entry.mode}
                                accessibilityRole="button"
                                onPress={() => setMode(entry.mode)}
                                disabled={busy}
                                style={{
                                    flex: 1,
                                    borderRadius: 10,
                                    paddingVertical: 10,
                                    alignItems: 'center',
                                    backgroundColor: selected ? palette.accent : palette.surface,
                                    borderWidth: 1,
                                    borderColor: selected ? palette.accent : palette.border
                                }}>
                                <Text style={{
                                    fontSize: 13,
                                    fontWeight: '600',
                                    color: selected ? '#ffffff' : palette.text
                                }}>
                                    {entry.label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
                <Pressable
                    accessibilityRole="button"
                    onPress={() => void createInvitation()}
                    disabled={busy}
                    style={{
                        borderRadius: 16,
                        backgroundColor: palette.accent,
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: 52,
                        opacity: busy ? 0.6 : 1
                    }}>
                    {busy ? (
                        <ActivityIndicator color="#ffffff" />
                    ) : (
                        <Text style={{color: '#ffffff', fontSize: 16, fontWeight: '700'}}>
                            Create pairing invitation
                        </Text>
                    )}
                </Pressable>
                {invitation ? (
                    <View style={{
                        borderWidth: 1,
                        borderColor: palette.border,
                        borderRadius: 12,
                        padding: 12,
                        backgroundColor: palette.surfaceMuted,
                        gap: 8
                    }}>
                        <Text selectable style={{fontSize: 12, color: palette.text}}>{invitation}</Text>
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => void shareInvitation()}
                            style={{
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: palette.accent,
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 44
                            }}>
                            <Text style={{color: palette.accent, fontSize: 14, fontWeight: '700'}}>
                                Share invitation
                            </Text>
                        </Pressable>
                    </View>
                ) : null}
            </View>

            <View style={{gap: 8}}>
                <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                    Accept an invitation
                </Text>
                <Pressable
                    testID="devices-invitation-scan-qr"
                    accessibilityRole="button"
                    onPress={() => {
                        setError(null);
                        setNotice(null);
                        setScannerOpen(true);
                    }}
                    disabled={busy}
                    style={{
                        borderRadius: 16,
                        backgroundColor: palette.accent,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        minHeight: 52,
                        opacity: busy ? 0.6 : 1
                    }}>
                    <QrCode color="#ffffff" size={20} />
                    <Text style={{color: '#ffffff', fontSize: 16, fontWeight: '700'}}>
                        Scan QR code
                    </Text>
                </Pressable>
                <TextInput
                    testID="devices-invitation-input"
                    accessibilityLabel="Invitation"
                    value={invitationInput}
                    onChangeText={setInvitationInput}
                    editable={!busy}
                    multiline
                    placeholder="Paste invitation URL or JSON here"
                    style={{
                        borderWidth: 1,
                        borderColor: palette.border,
                        borderRadius: 12,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        fontSize: 13,
                        minHeight: 96,
                        maxHeight: 140,
                        textAlignVertical: 'top',
                        color: palette.text,
                        backgroundColor: palette.surfaceMuted
                    }}
                />
                <Pressable
                    testID="devices-invitation-accept"
                    accessibilityRole="button"
                    onPress={() => void acceptPastedInvitation()}
                    disabled={busy || invitationInput.trim().length === 0}
                    style={{
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: palette.accent,
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: 52,
                        opacity: busy || invitationInput.trim().length === 0 ? 0.6 : 1
                    }}>
                    <Text style={{color: palette.accent, fontSize: 16, fontWeight: '700'}}>
                        Accept invitation
                    </Text>
                </Pressable>
            </View>

            {error ? <Text style={{fontSize: 13, color: palette.danger}}>{error}</Text> : null}
            {notice ? <Text style={{fontSize: 13, color: palette.textMuted}}>{notice}</Text> : null}

            {scannerOpen ? (
                <InvitationQrScannerModal
                    onClose={() => setScannerOpen(false)}
                    onScanned={handleScannedInvitation}
                />
            ) : null}
        </ScrollView>
    );
}
