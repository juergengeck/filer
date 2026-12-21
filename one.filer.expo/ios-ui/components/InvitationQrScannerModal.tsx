import {useCallback, useEffect, useRef, useState} from 'react';
import {
    ActivityIndicator,
    Linking,
    Modal,
    Pressable,
    StyleSheet,
    Text,
    View
} from 'react-native';
import {CameraView, useCameraPermissions, type BarcodeScanningResult} from 'expo-camera';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {CameraOff, RotateCcw, X} from 'lucide-react-native';
import {
    parseInvitationEnvelope,
    type ParsedInvitationEnvelope
} from '../../src/runtime/invitation-codec';
import {hasCompletedPermissionsOnboarding} from '../../src/runtime/permissions';
import {palette} from '../../src/theme';

type InvitationQrScannerModalProps = {
    onClose: () => void;
    onScanned: (envelope: ParsedInvitationEnvelope) => void;
};

const BARCODE_SETTINGS = {barcodeTypes: ['qr' as const]};

/**
 * Single-use QR invitation scanner modal.
 *
 * Mount only while scanning is active (`scannerOpen && <InvitationQrScannerModal ... />`).
 * Each mounted instance parses at most one valid `ParsedInvitationEnvelope` and feeds
 * that typed object directly to `onScanned` before unmounting, so dismissed sessions
 * cannot emit follow-up camera frames.
 */
export function InvitationQrScannerModal({
    onClose,
    onScanned
}: InvitationQrScannerModalProps) {
    const insets = useSafeAreaInsets();
    const [permission, requestPermission] = useCameraPermissions();
    const [requestingPermission, setRequestingPermission] = useState(false);
    const [paused, setPaused] = useState(false);
    const [scanError, setScanError] = useState<string | null>(null);
    const [cameraError, setCameraError] = useState<string | null>(null);
    const consumedRef = useRef(false);
    const requestedPermissionRef = useRef(false);

    const askCameraPermission = useCallback(async () => {
        setRequestingPermission(true);
        try {
            await requestPermission();
        } catch (err) {
            setCameraError(err instanceof Error ? err.message : String(err));
        } finally {
            setRequestingPermission(false);
        }
    }, [requestPermission]);

    useEffect(() => {
        if (!permission || permission.granted || !permission.canAskAgain) {
            return;
        }
        if (requestedPermissionRef.current) {
            return;
        }
        requestedPermissionRef.current = true;
        // Only auto-prompt if the one-time permissions setup has not already run.
        void hasCompletedPermissionsOnboarding().then(alreadyAsked => {
            if (!alreadyAsked) {
                void askCameraPermission();
            }
        });
    }, [permission, askCameraPermission]);

    const handleBarcodeScanned = useCallback(
        (result: BarcodeScanningResult) => {
            if (consumedRef.current) return;
            const raw = typeof result.data === 'string' ? result.data.trim() : '';
            if (!raw) return;

            consumedRef.current = true;
            setPaused(true);

            let envelope: ParsedInvitationEnvelope;
            try {
                envelope = parseInvitationEnvelope(raw);
            } catch (err) {
                setScanError(
                    err instanceof Error
                        ? err.message
                        : 'That QR code is not a valid ONE invitation.'
                );
                return;
            }

            setScanError(null);
            onScanned(envelope);
        },
        [onScanned]
    );

    const handleScanAgain = useCallback(() => {
        consumedRef.current = false;
        setScanError(null);
        setPaused(false);
    }, []);

    const handleOpenSettings = useCallback(() => {
        void Linking.openSettings().catch(err => {
            setCameraError(err instanceof Error ? err.message : String(err));
        });
    }, []);

    const topPadding = Math.max(insets.top, 16) + 8;
    const bottomPadding = Math.max(insets.bottom, 20) + 16;

    return (
        <Modal
            visible
            animationType="slide"
            presentationStyle="fullScreen"
            onRequestClose={onClose}>
            <View testID="devices-qr-scanner-modal" style={styles.root}>
                {permission?.granted && !cameraError ? (
                    <CameraView
                        testID="devices-qr-camera"
                        style={StyleSheet.absoluteFill}
                        facing="back"
                        active={!paused}
                        barcodeScannerSettings={BARCODE_SETTINGS}
                        onBarcodeScanned={paused ? undefined : handleBarcodeScanned}
                        onMountError={event => {
                            setCameraError(event.message || 'Could not start the camera.');
                        }}
                    />
                ) : null}

                <View style={[styles.header, {paddingTop: topPadding}]}>
                    <Text style={styles.title}>Scan QR invitation</Text>
                    <Pressable
                        testID="devices-qr-scanner-close"
                        accessibilityRole="button"
                        accessibilityLabel="Close QR scanner"
                        onPress={onClose}
                        style={styles.closeButton}>
                        <X color="#ffffff" size={22} />
                    </Pressable>
                </View>

                {cameraError ? (
                    <View style={styles.centerContent}>
                        <CameraOff color="#ffffff" size={40} />
                        <Text style={styles.messageTitle}>Camera unavailable</Text>
                        <Text style={styles.messageBody}>{cameraError}</Text>
                        <Pressable
                            accessibilityRole="button"
                            onPress={onClose}
                            style={styles.secondaryAction}>
                            <Text style={styles.secondaryActionText}>Close</Text>
                        </Pressable>
                    </View>
                ) : !permission || requestingPermission ? (
                    <View style={styles.centerContent}>
                        <ActivityIndicator color="#ffffff" size="large" />
                        <Text style={styles.messageBody}>Checking camera permission…</Text>
                    </View>
                ) : !permission.granted ? (
                    <View style={styles.centerContent}>
                        <CameraOff color="#ffffff" size={40} />
                        <Text style={styles.messageTitle}>Camera access needed</Text>
                        <Text style={styles.messageBody}>
                            Allow camera access to scan device pairing QR codes.
                        </Text>
                        {permission.canAskAgain ? (
                            <Pressable
                                testID="devices-qr-request-permission"
                                accessibilityRole="button"
                                onPress={() => void askCameraPermission()}
                                style={styles.primaryAction}>
                                <Text style={styles.primaryActionText}>Allow camera access</Text>
                            </Pressable>
                        ) : (
                            <Pressable
                                testID="devices-qr-open-settings"
                                accessibilityRole="button"
                                onPress={handleOpenSettings}
                                style={styles.primaryAction}>
                                <Text style={styles.primaryActionText}>Open Settings</Text>
                            </Pressable>
                        )}
                        <Pressable
                            accessibilityRole="button"
                            onPress={onClose}
                            style={styles.secondaryAction}>
                            <Text style={styles.secondaryActionText}>Cancel</Text>
                        </Pressable>
                    </View>
                ) : (
                    <>
                        <View pointerEvents="none" style={styles.reticleWrap}>
                            <View style={styles.reticle}>
                                <View style={[styles.corner, styles.cornerTopLeft]} />
                                <View style={[styles.corner, styles.cornerTopRight]} />
                                <View style={[styles.corner, styles.cornerBottomLeft]} />
                                <View style={[styles.corner, styles.cornerBottomRight]} />
                            </View>
                        </View>

                        <View style={[styles.footer, {paddingBottom: bottomPadding}]}>
                            {scanError ? (
                                <View testID="devices-qr-scan-error" style={styles.errorCard}>
                                    <Text style={styles.errorText}>{scanError}</Text>
                                    <Pressable
                                        testID="devices-qr-scan-again"
                                        accessibilityRole="button"
                                        onPress={handleScanAgain}
                                        style={styles.primaryAction}>
                                        <RotateCcw color="#ffffff" size={16} />
                                        <Text style={styles.primaryActionText}>Scan again</Text>
                                    </Pressable>
                                </View>
                            ) : (
                                <View style={styles.hintCard}>
                                    <Text style={styles.hintText}>
                                        Point the camera at a ONE pairing QR code. Pairing starts
                                        automatically once scanned.
                                    </Text>
                                </View>
                            )}
                        </View>
                    </>
                )}
            </View>
        </Modal>
    );
}

const CORNER_SIZE = 28;
const CORNER_WIDTH = 4;

const styles = StyleSheet.create({
    root: {
        flex: 1,
        backgroundColor: '#000000'
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingBottom: 12,
        backgroundColor: 'rgba(0, 0, 0, 0.55)',
        zIndex: 2
    },
    title: {
        fontSize: 17,
        fontWeight: '700',
        color: '#ffffff'
    },
    closeButton: {
        width: 36,
        height: 36,
        borderRadius: 18,
        backgroundColor: 'rgba(255, 255, 255, 0.18)',
        alignItems: 'center',
        justifyContent: 'center'
    },
    centerContent: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 32,
        gap: 14
    },
    messageTitle: {
        fontSize: 20,
        fontWeight: '700',
        color: '#ffffff',
        textAlign: 'center'
    },
    messageBody: {
        fontSize: 15,
        color: 'rgba(255, 255, 255, 0.82)',
        textAlign: 'center',
        lineHeight: 21
    },
    reticleWrap: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center'
    },
    reticle: {
        width: 248,
        height: 248,
        position: 'relative'
    },
    corner: {
        position: 'absolute',
        width: CORNER_SIZE,
        height: CORNER_SIZE,
        borderColor: '#ffffff'
    },
    cornerTopLeft: {
        top: 0,
        left: 0,
        borderTopWidth: CORNER_WIDTH,
        borderLeftWidth: CORNER_WIDTH,
        borderTopLeftRadius: 12
    },
    cornerTopRight: {
        top: 0,
        right: 0,
        borderTopWidth: CORNER_WIDTH,
        borderRightWidth: CORNER_WIDTH,
        borderTopRightRadius: 12
    },
    cornerBottomLeft: {
        bottom: 0,
        left: 0,
        borderBottomWidth: CORNER_WIDTH,
        borderLeftWidth: CORNER_WIDTH,
        borderBottomLeftRadius: 12
    },
    cornerBottomRight: {
        bottom: 0,
        right: 0,
        borderBottomWidth: CORNER_WIDTH,
        borderRightWidth: CORNER_WIDTH,
        borderBottomRightRadius: 12
    },
    footer: {
        paddingHorizontal: 20,
        paddingTop: 12,
        backgroundColor: 'rgba(0, 0, 0, 0.55)'
    },
    hintCard: {
        alignItems: 'center',
        paddingVertical: 8
    },
    hintText: {
        fontSize: 14,
        color: '#ffffff',
        textAlign: 'center',
        lineHeight: 20
    },
    errorCard: {
        gap: 12,
        alignItems: 'center'
    },
    errorText: {
        fontSize: 14,
        color: '#fecaca',
        textAlign: 'center',
        lineHeight: 20
    },
    primaryAction: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        borderRadius: 14,
        backgroundColor: palette.accent,
        paddingHorizontal: 20,
        minHeight: 48,
        minWidth: 180
    },
    primaryActionText: {
        color: '#ffffff',
        fontSize: 15,
        fontWeight: '700'
    },
    secondaryAction: {
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 14,
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.35)',
        paddingHorizontal: 20,
        minHeight: 44,
        minWidth: 140
    },
    secondaryActionText: {
        color: '#ffffff',
        fontSize: 15,
        fontWeight: '600'
    }
});
