import {useState} from 'react';
import {
    ActivityIndicator,
    Linking,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    Text,
    View
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Camera, CheckCircle2, FolderOpen, Image as ImageIcon, ShieldCheck, Wifi} from 'lucide-react-native';
import {
    markPermissionsOnboardingComplete,
    requestAllAppPermissionsOnce,
    type AppPermissionsSnapshot,
    type PermissionState
} from '../../src/runtime/permissions';
import {palette} from '../../src/theme';

export interface PermissionsSetupModalProps {
    visible: boolean;
    initialSnapshot: AppPermissionsSnapshot | null;
    onTriggerLocalNetwork: () => Promise<void>;
    onComplete: (snapshot: AppPermissionsSnapshot) => void;
}

function statusBadge(state: PermissionState | 'ready'): {label: string; granted: boolean} {
    if (state === 'granted' || state === 'limited' || state === 'ready') {
        return {label: state === 'limited' ? 'Limited' : 'Ready', granted: true};
    }
    if (state === 'denied') {
        return {label: 'Off', granted: false};
    }
    return {label: 'Pending', granted: false};
}

export function PermissionsSetupModal({
    visible,
    initialSnapshot,
    onTriggerLocalNetwork,
    onComplete
}: PermissionsSetupModalProps) {
    const [busy, setBusy] = useState(false);
    const [snapshot, setSnapshot] = useState<AppPermissionsSnapshot | null>(initialSnapshot);
    const [doneStep, setDoneStep] = useState(false);

    const filesLabel = Platform.OS === 'android' ? 'Android Files' : 'Apple Files';

    const handleGrantAll = async () => {
        setBusy(true);
        try {
            const next = await requestAllAppPermissionsOnce({
                triggerLocalNetworkPrompt: onTriggerLocalNetwork
            });
            setSnapshot(next);
            setDoneStep(true);
        } finally {
            setBusy(false);
        }
    };

    const handleSkip = async () => {
        setBusy(true);
        try {
            await markPermissionsOnboardingComplete();
            await onTriggerLocalNetwork().catch(() => {});
            onComplete(
                snapshot ?? {
                    onboarded: true,
                    camera: 'undetermined',
                    photos: 'undetermined',
                    localNetwork: 'undetermined',
                    filesIntegration: Platform.OS === 'web' ? 'unavailable' : 'ready'
                }
            );
        } finally {
            setBusy(false);
        }
    };

    const handleOpenFiles = async () => {
        try {
            if (Platform.OS === 'ios') {
                const url = 'shareddocuments://';
                if (await Linking.canOpenURL(url)) {
                    await Linking.openURL(url);
                }
            } else if (Platform.OS === 'android') {
                await Linking.openURL('content://com.android.externalstorage.documents/root/primary');
            }
        } catch {
            // User can open Files manually later.
        }
    };

    const rows: Array<{
        key: string;
        icon: typeof Camera;
        title: string;
        description: string;
        state: PermissionState | 'ready';
    }> = [
        {
            key: 'files',
            icon: FolderOpen,
            title: `${filesLabel} (Read & Write)`,
            description: Platform.OS === 'ios'
                ? 'Enable ONE Filer under Locations in Apple Files to browse, create, edit, and organize your ONE files.'
                : 'Access and edit your ONE Filer folders directly from Android Files and the document picker.',
            state: snapshot?.filesIntegration ?? 'ready'
        },
        {
            key: 'lan',
            icon: Wifi,
            title: 'Local Network',
            description: 'Discover nearby trusted devices on Wi-Fi for fast peer-to-peer sync.',
            state: snapshot?.localNetwork ?? 'undetermined'
        },
        {
            key: 'camera',
            icon: Camera,
            title: 'Camera',
            description: 'Scan device pairing QR codes to link your devices.',
            state: snapshot?.camera ?? 'undetermined'
        },
        {
            key: 'photos',
            icon: ImageIcon,
            title: 'Photo Library',
            description: 'View and hydrate your owned and shared Bilder collections in ONE Filer and Files.',
            state: snapshot?.photos ?? 'undetermined'
        }
    ];

    return (
        <Modal
            visible={visible}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={() => void handleSkip()}>
            <SafeAreaView style={{flex: 1, backgroundColor: palette.surface}}>
                <ScrollView
                    style={{flex: 1}}
                    contentContainerStyle={{padding: 24, gap: 20, paddingBottom: 32}}>
                    <View style={{alignItems: 'center', gap: 10, paddingTop: 12}}>
                        <View
                            style={{
                                width: 64,
                                height: 64,
                                borderRadius: 20,
                                backgroundColor: palette.accentSoft,
                                borderWidth: 1,
                                borderColor: palette.accentBorder,
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}>
                            <ShieldCheck size={32} color={palette.accent} />
                        </View>
                        <Text style={{fontSize: 24, fontWeight: '700', color: palette.text, textAlign: 'center'}}>
                            {doneStep ? 'Permissions configured' : 'One-time setup'}
                        </Text>
                        <Text style={{fontSize: 15, color: palette.textMuted, textAlign: 'center', lineHeight: 21}}>
                            {doneStep
                                ? `ONE Filer won't ask again. You can open ${filesLabel} now to verify ONE Filer under Locations, or adjust anything later in Settings.`
                                : 'Grant access once so ONE Filer can sync over your local network, scan pairing QR codes, access photos, and work read-write with your Files app.'}
                        </Text>
                    </View>

                    <View style={{gap: 10}}>
                        {rows.map(row => {
                            const Icon = row.icon;
                            const badge = statusBadge(row.state);
                            return (
                                <View
                                    key={row.key}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'flex-start',
                                        gap: 12,
                                        padding: 14,
                                        borderRadius: 14,
                                        borderWidth: 1,
                                        borderColor: palette.border,
                                        backgroundColor: palette.surfaceSubtle
                                    }}>
                                    <View
                                        style={{
                                            width: 38,
                                            height: 38,
                                            borderRadius: 11,
                                            backgroundColor: palette.accentSoft,
                                            alignItems: 'center',
                                            justifyContent: 'center'
                                        }}>
                                        <Icon size={19} color={palette.accent} />
                                    </View>
                                    <View style={{flex: 1, gap: 3}}>
                                        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8}}>
                                            <Text style={{fontSize: 15, fontWeight: '700', color: palette.text}}>
                                                {row.title}
                                            </Text>
                                            {doneStep ? (
                                                <View
                                                    style={{
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 4,
                                                        paddingHorizontal: 8,
                                                        paddingVertical: 2,
                                                        borderRadius: 999,
                                                        backgroundColor: badge.granted ? palette.successSoft : palette.surfaceMuted
                                                    }}>
                                                    {badge.granted ? <CheckCircle2 size={12} color={palette.success} /> : null}
                                                    <Text
                                                        style={{
                                                            fontSize: 11,
                                                            fontWeight: '700',
                                                            color: badge.granted ? palette.success : palette.textMuted
                                                        }}>
                                                        {badge.label}
                                                    </Text>
                                                </View>
                                            ) : null}
                                        </View>
                                        <Text style={{fontSize: 13, color: palette.textMuted, lineHeight: 18}}>
                                            {row.description}
                                        </Text>
                                    </View>
                                </View>
                            );
                        })}
                    </View>

                    <View style={{gap: 10, paddingTop: 4}}>
                        {!doneStep ? (
                            <>
                                <Pressable
                                    testID="permissions-grant-all"
                                    accessibilityRole="button"
                                    disabled={busy}
                                    onPress={() => void handleGrantAll()}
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
                                            Allow permissions once
                                        </Text>
                                    )}
                                </Pressable>
                                <Pressable
                                    testID="permissions-skip"
                                    accessibilityRole="button"
                                    disabled={busy}
                                    onPress={() => void handleSkip()}
                                    style={{
                                        borderRadius: 14,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        minHeight: 46
                                    }}>
                                    <Text style={{color: palette.textMuted, fontSize: 15, fontWeight: '600'}}>
                                        Not now
                                    </Text>
                                </Pressable>
                            </>
                        ) : (
                            <>
                                <Pressable
                                    testID="permissions-done"
                                    accessibilityRole="button"
                                    onPress={() => onComplete(snapshot!)}
                                    style={{
                                        borderRadius: 16,
                                        backgroundColor: palette.accent,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        minHeight: 52
                                    }}>
                                    <Text style={{color: '#ffffff', fontSize: 16, fontWeight: '700'}}>
                                        Continue to ONE Filer
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="permissions-open-files"
                                    accessibilityRole="button"
                                    onPress={() => void handleOpenFiles()}
                                    style={{
                                        borderRadius: 14,
                                        borderWidth: 1,
                                        borderColor: palette.accentBorder,
                                        backgroundColor: palette.accentSoft,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        minHeight: 48
                                    }}>
                                    <Text style={{color: palette.accent, fontSize: 15, fontWeight: '700'}}>
                                        Open {filesLabel}
                                    </Text>
                                </Pressable>
                            </>
                        )}
                    </View>
                </ScrollView>
            </SafeAreaView>
        </Modal>
    );
}
