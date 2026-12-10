import {useState} from 'react';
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
import type {Invitation} from '@refinio/one.models/lib/misc/ConnectionEstablishment/PairingManager.js';
import type {PairingIdentityRelation} from '@refinio/one.models/lib/misc/ConnectionEstablishment/PairingManager.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {useModel} from '../../ios-ui/hooks/ModelContext';
import {useDiscoveredDevices} from '../../ios-ui/hooks/useDiscoveredDevices';
import {usePairedPeers} from '../../ios-ui/hooks/usePairedPeers';
import type {
    DiscoveredDeviceView,
    DiscoveryDiagnostics
} from '../../src/runtime/device-discovery';
import {
    formatInvitationUrl,
    parseInvitationInput,
    type InvitationMode
} from '../../src/runtime/invitation-codec';
import {palette} from '../../src/theme';

const MODES: Array<{mode: InvitationMode; label: string; relation: PairingIdentityRelation}> = [
    {mode: 'IoM', label: 'This person', relation: 'same-person'},
    {mode: 'IoP', label: 'Partner', relation: 'distinct-person'}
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
        parts.push('relay');
    }
    parts.push(`${device.deviceId.slice(0, 12)}…`);
    return parts.join(' · ');
}

function formatOwnerLabel(ownerName?: string, ownerEmail?: string): string | null {
    if (ownerName && ownerEmail) return `${ownerName} (${ownerEmail})`;
    return ownerName ?? ownerEmail ?? null;
}

export default function DevicesTab() {
    const model = useModel();
    const {peers, loading, refresh} = usePairedPeers(model);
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
    const [busy, setBusy] = useState(false);
    const [connectingId, setConnectingId] = useState<string | null>(null);
    const [togglingDiscovery, setTogglingDiscovery] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const myPersonId = () => model.ownerId as SHA256IdHash<Person> | undefined;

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
            const relation = MODES.find(entry => entry.mode === mode)?.relation ?? 'same-person';
            const created: Invitation = await model.connections.pairing.createInvitation(
                myPersonId(),
                undefined,
                {identityRelation: relation}
            );
            setInvitation(formatInvitationUrl(created, mode));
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

    const acceptInvitation = async () => {
        if (!model.connections) {
            setError('Connections are not ready yet.');
            return;
        }
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            const parsed = parseInvitationInput(invitationInput);
            await model.connections.pairing.connectUsingInvitation(parsed, myPersonId());
            setInvitationInput('');
            setNotice('Pairing started. Watch the peer list for the new device.');
            await refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };

    const otherOwnDevices = ownDevices.filter(device => !device.isCurrentDevice);

    return (
        <ScrollView
            style={{flex: 1, backgroundColor: palette.surface}}
            contentContainerStyle={{padding: 16, gap: 16}}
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
                                    borderRadius: 12,
                                    padding: 12,
                                    backgroundColor: palette.surfaceMuted,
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
                ) : peers.length === 0 && otherOwnDevices.length === 0 ? (
                    <Text style={{fontSize: 14, color: palette.textMuted}}>
                        No paired devices yet. Connect a discovered device above, or create an
                        invitation below and accept it on your other device.
                    </Text>
                ) : (
                    <>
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
                                        borderRadius: 12,
                                        padding: 12,
                                        backgroundColor: palette.surfaceMuted,
                                        gap: 4
                                    }}>
                                    <Text style={{fontSize: 15, fontWeight: '600', color: palette.text}}>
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
                                    {device.capabilities && device.capabilities.length > 0 ? (
                                        <Text style={{fontSize: 11, color: palette.textMuted}}>
                                            Services: {device.capabilities.join(', ')}
                                        </Text>
                                    ) : null}
                                </View>
                            );
                        })}
                        {peers.map(peer => (
                            <View
                                key={peer.id}
                                style={{
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    borderRadius: 12,
                                    padding: 12,
                                    backgroundColor: palette.surfaceMuted,
                                    gap: 6
                                }}>
                                <View style={{flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6}}>
                                    <Text style={{fontSize: 15, fontWeight: '600', color: palette.text}}>
                                        {peer.name}
                                    </Text>
                                    {peer.isTrusted ? (
                                        <View style={{
                                            borderRadius: 999,
                                            borderWidth: 1,
                                            borderColor: palette.accent,
                                            paddingHorizontal: 8,
                                            paddingVertical: 2
                                        }}>
                                            <Text style={{fontSize: 11, fontWeight: '600', color: palette.accent}}>
                                                Trusted IoP
                                            </Text>
                                        </View>
                                    ) : null}
                                </View>
                                <Text style={{fontSize: 12, color: palette.textMuted}}>
                                    {peer.email ? `${peer.email} · ` : ''}{peer.id.slice(0, 16)}… · {peer.endpoints} endpoints
                                </Text>
                                {peer.devices.map(device => {
                                    const contextParts = [
                                        device.os ?? device.platform,
                                        device.deviceModel,
                                        device.app,
                                        device.isConnected ? 'connected' : undefined
                                    ].filter(Boolean);
                                    return (
                                        <View
                                            key={`${peer.id}:${device.instanceId}`}
                                            style={{
                                                borderTopWidth: 1,
                                                borderTopColor: palette.border,
                                                paddingTop: 6,
                                                gap: 2
                                            }}>
                                            <Text style={{fontSize: 13, fontWeight: '600', color: palette.text}}>
                                                {device.name}
                                            </Text>
                                            {contextParts.length > 0 ? (
                                                <Text style={{fontSize: 12, color: palette.textMuted}}>
                                                    {contextParts.join(' · ')}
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
                                    );
                                })}
                            </View>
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
                        color: palette.text,
                        backgroundColor: palette.surfaceMuted
                    }}
                />
                <Pressable
                    testID="devices-invitation-accept"
                    accessibilityRole="button"
                    onPress={() => void acceptInvitation()}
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
        </ScrollView>
    );
}
