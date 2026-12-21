import {useEffect, useState} from 'react';
import {ActivityIndicator, Alert, Platform, Pressable, ScrollView, Text, View} from 'react-native';
import {ChevronDown, ChevronUp, KeyRound, ShieldCheck} from 'lucide-react-native';
import {FILER_FOLDER_IDS, type FilerFolderId, type FilerFolderMode} from '@refinio/filer.core';
import {PersonDetailCard} from '../../ios-ui/components/PersonDetailCard';
import {useModel} from '../../ios-ui/hooks/ModelContext';
import {useFolderModes} from '../../ios-ui/hooks/useFilerStatus';
import {useOwnerProfile} from '../../ios-ui/hooks/useOwnerProfile';
import {usePairedPeers} from '../../ios-ui/hooks/usePairedPeers';
import {clearGlueSession, forgetGlueSubject} from '../../ios-ui/services/glue-login';
import {
    getAppPermissionsSnapshot,
    openAppPermissionSettings,
    type AppPermissionsSnapshot,
    type PermissionState
} from '../../src/runtime/permissions';
import {palette} from '../../src/theme';

const MODE_LABELS: Array<{mode: FilerFolderMode; label: string}> = [
    {mode: 'auto', label: 'Auto'},
    {mode: 'visible', label: 'Visible'},
    {mode: 'hidden', label: 'Hidden'}
];

const NATIVE_FILES_NAME = Platform.OS === 'android' ? 'Android Files (DocumentsProvider)' : 'Apple Files';

const FOLDER_TITLES: Record<FilerFolderId, string> = {
    files: 'Files',
    fotos: 'Photos (Fotos)',
    'health.flexibel': 'Gesundheit (Flexibel)'
};

const FOLDER_HINTS: Record<FilerFolderId, string> = {
    files: `Projects zero-copy into ${NATIVE_FILES_NAME} under ONE Filer.`,
    fotos: 'Synced visibility preference across your desktop and mobile devices.',
    'health.flexibel': 'Clinical studies, patient summaries, and verified FHIR records.'
};

export default function SettingsTab() {
    const model = useModel();
    const ownerProfile = useOwnerProfile(model);
    const {ownIdentities} = usePairedPeers(model);
    const modes = useFolderModes(model);
    const [busyFolder, setBusyFolder] = useState<FilerFolderId | null>(null);
    const [loggingOut, setLoggingOut] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [showTechnicalIds, setShowTechnicalIds] = useState(false);
    const [permissions, setPermissions] = useState<AppPermissionsSnapshot | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        void getAppPermissionsSnapshot().then(snapshot => {
            if (!cancelled) setPermissions(snapshot);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    const formatPermissionLabel = (state: PermissionState | 'ready' | undefined): string => {
        if (state === 'granted' || state === 'ready') return 'Allowed';
        if (state === 'limited') return 'Limited';
        if (state === 'denied') return 'Off';
        if (state === 'undetermined') return 'Not requested';
        return 'Unavailable';
    };

    const setMode = async (folder: FilerFolderId, mode: FilerFolderMode) => {
        setBusyFolder(folder);
        setError(null);
        try {
            await model.setFolderMode(folder, mode);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusyFolder(null);
        }
    };

    const logout = () => {
        Alert.alert(
            'Log out',
            'Shut down the local ONE runtime and return to the sign-in screen?',
            [
                {text: 'Cancel', style: 'cancel'},
                {
                    text: 'Log out',
                    style: 'destructive',
                    onPress: () => {
                        setLoggingOut(true);
                        setError(null);
                        void clearGlueSession()
                            .then(() => model.logout())
                            .catch(err => setError(err instanceof Error ? err.message : String(err)))
                            .finally(() => setLoggingOut(false));
                    }
                }
            ]
        );
    };

    const reset = () => {
        Alert.alert(
            'Reset ONE Filer?',
            'This erases local ONE storage and the File Provider catalog on this device.',
            [
                {text: 'Cancel', style: 'cancel'},
                {
                    text: 'Reset',
                    style: 'destructive',
                    onPress: () => {
                        setResetting(true);
                        const ownerId = model.ownerId;
                        void (async () => {
                            if (ownerId && /^[a-f0-9]{64}$/.test(ownerId)) {
                                await forgetGlueSubject(ownerId).catch(() => {});
                            }
                            await clearGlueSession().catch(() => {});
                            await model.reset();
                        })()
                            .catch(err => setError(err instanceof Error ? err.message : String(err)))
                            .finally(() => setResetting(false));
                    }
                }
            ]
        );
    };

    return (
        <ScrollView
            style={{flex: 1, backgroundColor: palette.surfaceSubtle}}
            contentContainerStyle={{padding: 16, gap: 18, paddingBottom: 32}}>
            <View style={{gap: 8}}>
                <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                    ACCOUNT
                </Text>
                <PersonDetailCard
                    person={{
                        displayName: ownerProfile.displayName,
                        ...(ownerProfile.email ? {email: ownerProfile.email} : {}),
                        ...(ownerProfile.handle ? {handle: ownerProfile.handle} : {}),
                        ...(ownerProfile.personId ? {personId: ownerProfile.personId} : {}),
                        relationship: 'Owner',
                        isConnected: model.initialized,
                        connectedDeviceCount: model.initialized ? 1 : 0,
                        endpointCount: 1,
                        devices: []
                    }}
                />
                {ownIdentities.map(identity => (
                    <PersonDetailCard
                        key={identity.id}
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
                <View
                    style={{
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.surface,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        gap: 8
                    }}>
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => setShowTechnicalIds(prev => !prev)}
                        style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
                        <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                            <KeyRound size={14} color={palette.textMuted} />
                            <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                                Device & Instance IDs
                            </Text>
                        </View>
                        {showTechnicalIds ? (
                            <ChevronUp size={16} color={palette.textMuted} />
                        ) : (
                            <ChevronDown size={16} color={palette.textMuted} />
                        )}
                    </Pressable>
                    {showTechnicalIds ? (
                        <View style={{gap: 6, paddingTop: 4, borderTopWidth: 1, borderTopColor: palette.border}}>
                            <View style={{gap: 2}}>
                                <Text style={{fontSize: 11, fontWeight: '700', color: palette.textMuted}}>OWNER ID</Text>
                                <Text selectable style={{fontSize: 11, fontFamily: 'Menlo', color: palette.text}}>
                                    {model.ownerId ?? '—'}
                                </Text>
                            </View>
                            <View style={{gap: 2}}>
                                <Text style={{fontSize: 11, fontWeight: '700', color: palette.textMuted}}>INSTANCE ID</Text>
                                <Text selectable style={{fontSize: 11, fontFamily: 'Menlo', color: palette.text}}>
                                    {model.instanceId ?? '—'}
                                </Text>
                            </View>
                        </View>
                    ) : null}
                </View>
            </View>

            <View style={{gap: 8}}>
                <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                    FILER SPACES
                </Text>
                <Text style={{fontSize: 13, color: palette.textMuted, lineHeight: 19}}>
                    Auto follows the owning app; Visible and Hidden apply explicit overrides synced across your devices.
                </Text>
                {FILER_FOLDER_IDS.map(folder => {
                    const current = modes?.[folder] ?? 'auto';
                    return (
                        <View
                            key={folder}
                            style={{
                                borderWidth: 1,
                                borderColor: palette.border,
                                borderRadius: 14,
                                padding: 14,
                                backgroundColor: palette.surface,
                                gap: 10
                            }}>
                            <View style={{gap: 2}}>
                                <Text style={{fontSize: 15, fontWeight: '700', color: palette.text}}>
                                    {FOLDER_TITLES[folder] ?? folder}
                                </Text>
                                <Text style={{fontSize: 12, color: palette.textMuted, lineHeight: 17}}>
                                    {FOLDER_HINTS[folder]}
                                    {folder === 'files' && current === 'hidden'
                                        ? ' Hidden pauses the Files projection.'
                                        : ''}
                                </Text>
                            </View>
                            <View
                                style={{
                                    flexDirection: 'row',
                                    padding: 3,
                                    borderRadius: 11,
                                    backgroundColor: palette.surfaceMuted,
                                    gap: 4
                                }}>
                                {MODE_LABELS.map(({mode, label}) => {
                                    const selected = current === mode;
                                    return (
                                        <Pressable
                                            key={mode}
                                            accessibilityRole="button"
                                            onPress={() => void setMode(folder, mode)}
                                            disabled={busyFolder === folder}
                                            style={{
                                                flex: 1,
                                                borderRadius: 8,
                                                paddingVertical: 8,
                                                alignItems: 'center',
                                                backgroundColor: selected
                                                    ? palette.accent
                                                    : 'transparent'
                                            }}>
                                            {busyFolder === folder && selected ? (
                                                <ActivityIndicator color="#ffffff" size="small" />
                                            ) : (
                                                <Text
                                                    style={{
                                                        fontSize: 13,
                                                        fontWeight: '600',
                                                        color: selected ? '#ffffff' : palette.text
                                                    }}>
                                                    {label}
                                                </Text>
                                            )}
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </View>
                    );
                })}
            </View>

            {Platform.OS !== 'web' && permissions ? (
                <View style={{gap: 8}}>
                    <Text style={{fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: palette.textMuted}}>
                        PERMISSIONS
                    </Text>
                    <View
                        style={{
                            borderWidth: 1,
                            borderColor: palette.border,
                            borderRadius: 14,
                            padding: 14,
                            backgroundColor: palette.surface,
                            gap: 10
                        }}>
                        <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                            <ShieldCheck size={16} color={palette.accent} />
                            <Text style={{fontSize: 14, fontWeight: '700', color: palette.text}}>
                                App permissions (asked once)
                            </Text>
                        </View>
                        {[
                            {label: `${NATIVE_FILES_NAME} (Read & Write)`, value: formatPermissionLabel(permissions.filesIntegration)},
                            {label: 'Local Network', value: formatPermissionLabel(permissions.localNetwork)},
                            {label: 'Camera (QR Pairing)', value: formatPermissionLabel(permissions.camera)},
                            {label: 'Photo Library', value: formatPermissionLabel(permissions.photos)}
                        ].map(item => (
                            <View
                                key={item.label}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    paddingVertical: 2
                                }}>
                                <Text style={{fontSize: 13, color: palette.text}}>{item.label}</Text>
                                <Text style={{fontSize: 12, fontWeight: '600', color: palette.textMuted}}>
                                    {item.value}
                                </Text>
                            </View>
                        ))}
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => void openAppPermissionSettings()}
                            style={{
                                marginTop: 4,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: palette.border,
                                backgroundColor: palette.surfaceMuted,
                                paddingVertical: 10,
                                alignItems: 'center'
                            }}>
                            <Text style={{fontSize: 13, fontWeight: '600', color: palette.text}}>
                                Open system Settings
                            </Text>
                        </Pressable>
                    </View>
                </View>
            ) : null}

            {error ? (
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
            ) : null}

            <View style={{gap: 10}}>
                <Pressable
                    accessibilityRole="button"
                    onPress={logout}
                    disabled={loggingOut || resetting}
                    style={{
                        borderRadius: 14,
                        backgroundColor: palette.accent,
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: 50,
                        opacity: loggingOut || resetting ? 0.6 : 1
                    }}>
                    {loggingOut ? (
                        <ActivityIndicator color="#ffffff" />
                    ) : (
                        <Text style={{color: '#ffffff', fontSize: 15, fontWeight: '700'}}>
                            Log out
                        </Text>
                    )}
                </Pressable>

                <Pressable
                    accessibilityRole="button"
                    onPress={reset}
                    disabled={resetting || loggingOut}
                    style={{
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: palette.dangerBorder,
                        backgroundColor: palette.dangerSoft,
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: 50,
                        opacity: resetting || loggingOut ? 0.6 : 1
                    }}>
                    {resetting ? (
                        <ActivityIndicator color={palette.danger} />
                    ) : (
                        <Text style={{color: palette.danger, fontSize: 15, fontWeight: '700'}}>
                            Reset storage
                        </Text>
                    )}
                </Pressable>
            </View>
        </ScrollView>
    );
}
