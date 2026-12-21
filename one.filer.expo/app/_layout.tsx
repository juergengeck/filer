import {useCallback, useEffect, useRef, useState} from 'react';
import {
    ActivityIndicator,
    Image,
    KeyboardAvoidingView,
    Pressable,
    Text,
    TextInput,
    View
} from 'react-native';
import {Stack} from 'expo-router';
import {StatusBar} from 'expo-status-bar';
import {isMissingLocalUserError} from '@glueone/auth.core/mobile';
import {Model, getModel, setGlobalModel, ModelProvider} from '../ios-ui';
import {GlueLoginField} from '../ios-ui/components/GlueLoginField';
import {PermissionsSetupModal} from '../ios-ui/components/PermissionsSetupModal';
import {useGlueLogin} from '../ios-ui/hooks/useGlueLogin';
import {
    getAppPermissionsSnapshot,
    type AppPermissionsSnapshot
} from '../src/runtime/permissions';
import {
    clearGlueSession,
    forgetGlueSubject,
    prepareGlueSession,
    restoreGlueSession,
    type MobileGlueAuthOutcome
} from '../ios-ui/services/glue-login';
import {getFilerOneStorageUri, hasNativeFilerHost} from '@refinio/filer.expo/host';
import {removeAllFilerDomains} from '@refinio/filer.expo/native';
import {filerHostPlatform} from '../src/runtime/filer-platform';
import {palette} from '../src/theme';

type RememberGlueSession = ReturnType<typeof prepareGlueSession>;

interface LoginProps {
    busy: boolean;
    notice?: string | null;
    onLogin: (username: string, password: string) => Promise<void>;
    onGlueAuth: (outcome: MobileGlueAuthOutcome, rememberSession: RememberGlueSession) => Promise<void>;
    hasLocalInstance: (instanceName: string, email: string) => Promise<boolean>;
}

function LoginScreen({
    busy: localBusy,
    notice,
    onLogin,
    onGlueAuth,
    hasLocalInstance
}: LoginProps) {
    const glue = useGlueLogin(onGlueAuth, hasLocalInstance);
    const busy = localBusy || glue.busy;
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const canLoginLocally = username.trim().length > 0 && password.length > 0;

    const submit = useCallback(async () => {
        if (!username.trim() || !password) return;
        setError(null);
        try {
            await onLogin(username.trim(), password);
        } catch (loginError) {
            setError(loginError instanceof Error ? loginError.message : String(loginError));
        }
    }, [onLogin, password, username]);

    return (
        <KeyboardAvoidingView style={{flex: 1, backgroundColor: palette.surface}} behavior="padding">
            <View style={{flex: 1, justifyContent: 'center', paddingHorizontal: 24, gap: 20}}>
                <View style={{alignItems: 'center', gap: 10}}>
                    <Image
                        source={require('../assets/icon.png')}
                        style={{width: 96, height: 96, borderRadius: 24}}
                        resizeMode="cover"
                    />
                    <Text style={{fontSize: 32, fontWeight: '700', color: palette.text}}>ONE Filer</Text>
                    <Text style={{fontSize: 15, color: palette.textMuted, textAlign: 'center'}}>
                        Your ONE files in Apple Files. Sign in with your glue.one identity or a
                        local account, then pair devices from the Devices tab.
                    </Text>
                </View>

                <View style={{gap: 14}}>
                    <View style={{gap: 8}}>
                        <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                            Identity
                        </Text>
                        <GlueLoginField
                            busy={glue.busy}
                            disabled={busy}
                            onPress={() => {
                                setError(null);
                                void glue.signIn(username);
                            }}
                        >
                            <TextInput
                                testID="expo-login-identity"
                                accessibilityLabel="Identity"
                                value={username}
                                onChangeText={setUsername}
                                editable={!busy}
                                autoCapitalize="none"
                                autoCorrect={false}
                                clearButtonMode="while-editing"
                                placeholder="handle@glue.one"
                                style={{
                                    borderWidth: 1,
                                    borderColor: palette.border,
                                    borderRadius: 16,
                                    paddingHorizontal: 16,
                                    paddingVertical: 14,
                                    fontSize: 16,
                                    color: palette.text,
                                    backgroundColor: palette.surfaceMuted
                                }}
                            />
                        </GlueLoginField>
                    </View>
                    <View style={{gap: 8}}>
                        <Text style={{fontSize: 13, fontWeight: '600', color: palette.textMuted}}>
                            Secret
                        </Text>
                        <TextInput
                            testID="expo-login-secret"
                            accessibilityLabel="Secret"
                            value={password}
                            onChangeText={setPassword}
                            editable={!busy}
                            secureTextEntry
                            placeholder="Local account secret"
                            style={{
                                borderWidth: 1,
                                borderColor: palette.border,
                                borderRadius: 16,
                                paddingHorizontal: 16,
                                paddingVertical: 14,
                                fontSize: 16,
                                color: palette.text,
                                backgroundColor: palette.surfaceMuted
                            }}
                        />
                    </View>
                </View>

                {notice && !error && !glue.error ? (
                    <View style={{
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: palette.border,
                        backgroundColor: palette.surfaceMuted,
                        padding: 14
                    }}>
                        <Text style={{color: palette.textMuted, fontSize: 14}}>{notice}</Text>
                    </View>
                ) : null}

                {error || glue.error ? (
                    <View style={{
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: '#efc1b3',
                        backgroundColor: '#fff4ef',
                        padding: 14
                    }}>
                        <Text style={{color: palette.danger, fontSize: 14}}>{error || glue.error}</Text>
                    </View>
                ) : null}

                {glue.canCancel ? (
                    <Pressable testID="expo-glue-cancel" onPress={glue.cancel}>
                        <Text style={{color: palette.text}}>Cancel Glue sign-in</Text>
                    </Pressable>
                ) : null}

                <Pressable
                    testID="expo-local-login"
                    accessibilityRole="button"
                    onPress={submit}
                    disabled={busy || !canLoginLocally}
                    accessibilityState={{disabled: busy || !canLoginLocally}}
                    style={{
                        borderRadius: 16,
                        backgroundColor: palette.accent,
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: 52,
                        opacity: busy || !canLoginLocally ? 0.6 : 1
                    }}>
                    {busy ? (
                        <ActivityIndicator color="#ffffff" />
                    ) : (
                        <Text style={{color: '#ffffff', fontSize: 16, fontWeight: '700'}}>
                            Sign in locally
                        </Text>
                    )}
                </Pressable>
            </View>
        </KeyboardAvoidingView>
    );
}

function useAppInit() {
    const [model, setModel] = useState<Model | null>(null);
    const [initializing, setInitializing] = useState(true);
    const [startupStatus, setStartupStatus] = useState('Starting ONE Filer runtime...');
    const [authenticated, setAuthenticated] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loginNotice, setLoginNotice] = useState<string | null>(null);
    const [loginBusy, setLoginBusy] = useState(false);
    const loginInFlight = useRef(false);
    const deferAuthTransition = useRef(false);
    const mountedRef = useRef(true);
    const modelRef = useRef<Model | null>(null);
    const modelUnsubRef = useRef<(() => void) | null>(null);
    modelRef.current = model;

    const attachModelListeners = useCallback((target: Model) => {
        modelUnsubRef.current?.();
        if (target.startupStatus && mountedRef.current) {
            setStartupStatus(target.startupStatus);
        }
        const offStatus = target.onStartupStatus?.(status => {
            if (mountedRef.current) setStartupStatus(status);
        });
        const offReady = target.onOneModelsReady(() => {
            if (mountedRef.current && !deferAuthTransition.current) setAuthenticated(true);
        });
        const offLogout = target.one.onLogout(() => {
            if (mountedRef.current) setAuthenticated(false);
        });
        modelUnsubRef.current = () => {
            offStatus?.();
            offReady();
            offLogout();
        };
    }, []);

    const ensureModel = useCallback(async () => {
        const existing = modelRef.current ?? getModel();
        if (existing) {
            attachModelListeners(existing);
            modelRef.current = existing;
            if (mountedRef.current) setModel(existing);
            return existing;
        }
        // Resolve the App Group one-storage directory BEFORE MultiUser opens it.
        const storageDirectory = hasNativeFilerHost(filerHostPlatform)
            ? await getFilerOneStorageUri(filerHostPlatform)
            : 'filer.web.storage';
        const next = new Model({storageDirectory});
        attachModelListeners(next);
        modelRef.current = next;
        if (mountedRef.current) {
            setGlobalModel(next);
            setModel(next);
        }
        return next;
    }, [attachModelListeners]);

    const startupRestore = useRef<Promise<void> | null>(null);
    useEffect(() => {
        mountedRef.current = true;
        if (!startupRestore.current) {
            startupRestore.current = (async () => {
                const existingModel = getModel();
                if (existingModel?.initialized) {
                    attachModelListeners(existingModel);
                    modelRef.current = existingModel;
                    setModel(existingModel);
                    setAuthenticated(true);
                    return;
                }
                const activeModel = await ensureModel();
                await restoreGlueSession(async saved => {
                    if (!mountedRef.current) return;
                    // Reopening must never create a new account when local data is missing.
                    try {
                        await activeModel.login(saved.email, saved.secret, saved.instanceName);
                    } catch (loginErr) {
                        if (isMissingLocalUserError(loginErr)) {
                            // iOS Keychain survives app reinstall while local ONE storage was wiped.
                            await forgetGlueSubject(saved.personId).catch(() => {});
                            if (hasNativeFilerHost(filerHostPlatform)) {
                                await removeAllFilerDomains().catch(() => {});
                            }
                            if (mountedRef.current) {
                                setLoginNotice('Local storage was reset after reinstall. Sign in again to continue.');
                            }
                            return;
                        }
                        throw loginErr;
                    }
                });
            })();
        }
        void startupRestore.current
            .catch(err => {
                if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
                if (mountedRef.current) setInitializing(false);
            });
        return () => {
            mountedRef.current = false;
            modelUnsubRef.current?.();
            modelUnsubRef.current = null;
        };
    }, [attachModelListeners, ensureModel]);

    const login = useCallback(async (username: string, password: string) => {
        if (loginInFlight.current) return;
        loginInFlight.current = true;
        setLoginBusy(true);
        try {
            const activeModel = await ensureModel();
            const email = username.includes('@') ? username : `${username}@one.filer`;
            await activeModel.loginOrRegister(email, password, email);
            await clearGlueSession();
        } finally {
            loginInFlight.current = false;
            if (mountedRef.current) setLoginBusy(false);
        }
    }, [ensureModel]);

    const glueAuth = useCallback(async (
        outcome: MobileGlueAuthOutcome,
        rememberSession: RememberGlueSession
    ) => {
        const activeModel = await ensureModel();
        deferAuthTransition.current = true;
        try {
            if (outcome.kind === 'enrolled') {
                await activeModel.loginWithGlueEnrollment(outcome.receipt);
            } else {
                await activeModel.login(
                    outcome.credentials.email,
                    outcome.credentials.secret,
                    outcome.credentials.instanceName
                );
            }
            // Persist the Keychain session BEFORE unmounting LoginScreen so any
            // SecureStore failure surfaces visibly instead of failing silently.
            await rememberSession(outcome.credentials);
            if (mountedRef.current && activeModel.initialized) {
                setAuthenticated(true);
            }
        } catch (err) {
            // If login opened the runtime but session persistence failed, log out
            // cleanly so the user stays on LoginScreen and sees the real error.
            if (activeModel.initialized || activeModel.one.authState?.currentState === 'logged_in') {
                await activeModel.logout().catch(() => {});
            }
            throw err;
        } finally {
            deferAuthTransition.current = false;
        }
    }, [ensureModel]);

    const hasLocalInstance = useCallback(async (instanceName: string, email: string) => {
        const activeModel = await ensureModel();
        return activeModel.one.isRegistered(email, instanceName);
    }, [ensureModel]);

    const resetStartupError = useCallback(async () => {
        await clearGlueSession().catch(() => {});
        if (mountedRef.current) {
            setError(null);
            setLoginNotice(null);
        }
    }, []);

    return {
        model,
        initializing,
        startupStatus,
        authenticated,
        error,
        loginNotice,
        resetStartupError,
        login,
        glueAuth,
        hasLocalInstance,
        loginBusy
    };
}

export default function RootLayout() {
    const {
        model,
        initializing,
        startupStatus,
        authenticated,
        error,
        loginNotice,
        resetStartupError,
        login,
        glueAuth,
        hasLocalInstance,
        loginBusy
    } = useAppInit();
    const [permissionsSnapshot, setPermissionsSnapshot] = useState<AppPermissionsSnapshot | null>(null);
    const [showPermissionsModal, setShowPermissionsModal] = useState(false);

    useEffect(() => {
        if (!authenticated || !model) {
            setShowPermissionsModal(false);
            return;
        }
        let cancelled = false;
        void getAppPermissionsSnapshot().then(snapshot => {
            if (cancelled) return;
            setPermissionsSnapshot(snapshot);
            if (!snapshot.onboarded) {
                setShowPermissionsModal(true);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [authenticated, model]);

    if (error) {
        return (
            <View style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: palette.surface,
                padding: 24,
                gap: 16
            }}>
                <Text style={{fontSize: 22, fontWeight: '700', color: palette.danger}}>Startup Failed</Text>
                <Text style={{color: palette.textMuted, textAlign: 'center'}}>{error}</Text>
                <Pressable
                    accessibilityRole="button"
                    onPress={() => void resetStartupError()}
                    style={{
                        borderRadius: 14,
                        backgroundColor: palette.accent,
                        paddingHorizontal: 20,
                        paddingVertical: 12
                    }}>
                    <Text style={{color: '#ffffff', fontSize: 15, fontWeight: '700'}}>
                        Return to Sign In
                    </Text>
                </Pressable>
            </View>
        );
    }

    if (initializing) {
        return (
            <View style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: palette.surface,
                gap: 16
            }}>
                <ActivityIndicator size="large" color={palette.accent} />
                <Text style={{color: palette.textMuted, fontSize: 15}}>{startupStatus}</Text>
            </View>
        );
    }

    if (!authenticated || !model) {
        return (
            <>
                <StatusBar style="dark" />
                <LoginScreen
                    busy={loginBusy}
                    notice={loginNotice}
                    onLogin={login}
                    onGlueAuth={glueAuth}
                    hasLocalInstance={hasLocalInstance}
                />
            </>
        );
    }

    return (
        <ModelProvider model={model}>
            <StatusBar style="auto" />
            <Stack screenOptions={{headerShown: false}}>
                <Stack.Screen name="(tabs)" options={{headerShown: false}} />
            </Stack>
            <PermissionsSetupModal
                visible={showPermissionsModal}
                initialSnapshot={permissionsSnapshot}
                onTriggerLocalNetwork={() => model.activateLocalNetworkPermission()}
                onComplete={snapshot => {
                    setPermissionsSnapshot(snapshot);
                    setShowPermissionsModal(false);
                }}
            />
        </ModelProvider>
    );
}
