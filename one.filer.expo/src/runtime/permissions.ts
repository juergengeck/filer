import AsyncStorage from '@react-native-async-storage/async-storage';
import {Camera} from 'expo-camera';
import {Linking, PermissionsAndroid, Platform} from 'react-native';
import type {PhotoLibraryPermissionStatus} from '@refinio/filer.expo';
import {
    getPhotoLibraryPermissionStatus,
    requestPhotoLibraryPermission
} from '@refinio/filer.expo/native';

export const PERMISSIONS_ONBOARDED_STORAGE_KEY = 'filer.permissions.onboarded.v1';

export type PermissionState = 'granted' | 'limited' | 'denied' | 'undetermined' | 'unavailable';

export interface AppPermissionsSnapshot {
    onboarded: boolean;
    camera: PermissionState;
    photos: PermissionState;
    localNetwork: PermissionState;
    filesIntegration: 'ready' | 'unavailable';
}

export interface PermissionsRuntimeDeps {
    platformOs?: string;
    platformVersion?: number | string;
    storage?: {
        getItem(key: string): Promise<string | null>;
        setItem(key: string, value: string): Promise<void>;
    };
    camera?: {
        getCameraPermissionsAsync(): Promise<{granted: boolean; canAskAgain?: boolean; status?: string}>;
        requestCameraPermissionsAsync(): Promise<{granted: boolean; canAskAgain?: boolean; status?: string}>;
    };
    photos?: {
        getStatus(): Promise<PhotoLibraryPermissionStatus>;
        request(): Promise<PhotoLibraryPermissionStatus>;
    };
    androidPermissions?: {
        check(permission: string): Promise<boolean>;
        requestMultiple(permissions: string[]): Promise<Record<string, string>>;
    };
    triggerLocalNetworkPrompt?: () => Promise<void>;
}

function defaultDeps(overrides: PermissionsRuntimeDeps = {}) {
    return {
        platformOs: overrides.platformOs ?? Platform.OS,
        platformVersion: overrides.platformVersion ?? Platform.Version,
        storage: overrides.storage ?? AsyncStorage,
        camera: overrides.camera ?? Camera,
        photos: overrides.photos ?? {
            getStatus: getPhotoLibraryPermissionStatus,
            request: requestPhotoLibraryPermission
        },
        androidPermissions: overrides.androidPermissions ?? {
            check: permission => PermissionsAndroid.check(permission as never),
            requestMultiple: permissions => PermissionsAndroid.requestMultiple(permissions as never)
        },
        triggerLocalNetworkPrompt: overrides.triggerLocalNetworkPrompt
    };
}

function mapExpoPermission(result: {granted: boolean; status?: string} | null | undefined): PermissionState {
    if (!result) return 'unavailable';
    if (result.granted || result.status === 'granted') return 'granted';
    if (result.status === 'undetermined') return 'undetermined';
    return 'denied';
}

function mapPhotoStatus(status: PhotoLibraryPermissionStatus): PermissionState {
    if (status === 'granted') return 'granted';
    if (status === 'limited') return 'limited';
    if (status === 'undetermined') return 'undetermined';
    if (status === 'unavailable') return 'unavailable';
    return 'denied';
}

function androidApiLevel(version: number | string | undefined): number {
    if (typeof version === 'number') return version;
    const parsed = Number.parseInt(String(version ?? '0'), 10);
    return Number.isFinite(parsed) ? parsed : 0;
}

function androidMediaPermissions(apiLevel: number): string[] {
    if (apiLevel >= 33) {
        return [
            'android.permission.READ_MEDIA_IMAGES',
            'android.permission.READ_MEDIA_VIDEO'
        ];
    }
    return ['android.permission.READ_EXTERNAL_STORAGE'];
}

function androidLanPermissions(apiLevel: number): string[] {
    if (apiLevel >= 33) {
        return ['android.permission.NEARBY_WIFI_DEVICES'];
    }
    return [];
}

/** Check whether the one-time permissions prompt has already completed on this device. */
export async function hasCompletedPermissionsOnboarding(
    deps: PermissionsRuntimeDeps = {}
): Promise<boolean> {
    const d = defaultDeps(deps);
    if (d.platformOs === 'web') return true;
    try {
        return (await d.storage.getItem(PERMISSIONS_ONBOARDED_STORAGE_KEY)) === '1';
    } catch {
        return false;
    }
}

/** Persist completion so permissions are never automatically re-prompted. */
export async function markPermissionsOnboardingComplete(
    deps: PermissionsRuntimeDeps = {}
): Promise<void> {
    const d = defaultDeps(deps);
    try {
        await d.storage.setItem(PERMISSIONS_ONBOARDED_STORAGE_KEY, '1');
    } catch {
        // Best-effort persistence.
    }
}

/** Read current OS permission statuses without triggering any system prompt. */
export async function getAppPermissionsSnapshot(
    deps: PermissionsRuntimeDeps = {}
): Promise<AppPermissionsSnapshot> {
    const d = defaultDeps(deps);
    const onboarded = await hasCompletedPermissionsOnboarding(deps);
    if (d.platformOs === 'web') {
        return {
            onboarded: true,
            camera: 'unavailable',
            photos: 'unavailable',
            localNetwork: 'unavailable',
            filesIntegration: 'unavailable'
        };
    }

    let camera: PermissionState = 'unavailable';
    try {
        camera = mapExpoPermission(await d.camera.getCameraPermissionsAsync());
    } catch {
        camera = 'unavailable';
    }

    let photos: PermissionState = 'unavailable';
    let localNetwork: PermissionState = onboarded ? 'granted' : 'undetermined';

    if (d.platformOs === 'ios') {
        try {
            photos = mapPhotoStatus(await d.photos.getStatus());
        } catch {
            photos = 'unavailable';
        }
    } else if (d.platformOs === 'android') {
        const api = androidApiLevel(d.platformVersion);
        try {
            const mediaPerms = androidMediaPermissions(api);
            const checks = await Promise.all(mediaPerms.map(p => d.androidPermissions.check(p)));
            photos = checks.every(Boolean) ? 'granted' : (onboarded ? 'denied' : 'undetermined');
        } catch {
            photos = 'unavailable';
        }
        try {
            const lanPerms = androidLanPermissions(api);
            if (lanPerms.length === 0) {
                localNetwork = 'granted';
            } else {
                const checks = await Promise.all(lanPerms.map(p => d.androidPermissions.check(p)));
                localNetwork = checks.every(Boolean) ? 'granted' : (onboarded ? 'denied' : 'undetermined');
            }
        } catch {
            localNetwork = 'unavailable';
        }
    }

    return {
        onboarded,
        camera,
        photos,
        localNetwork,
        filesIntegration: d.platformOs === 'ios' || d.platformOs === 'android' ? 'ready' : 'unavailable'
    };
}

/**
 * Request all required app permissions once in a single guided pass and persist
 * completion so individual screens never ambush or re-prompt the user later.
 */
export async function requestAllAppPermissionsOnce(
    deps: PermissionsRuntimeDeps = {}
): Promise<AppPermissionsSnapshot> {
    const d = defaultDeps(deps);
    if (d.platformOs === 'web') {
        return getAppPermissionsSnapshot(deps);
    }

    // 1. Camera (QR pairing)
    try {
        const current = await d.camera.getCameraPermissionsAsync();
        if (!current.granted && current.canAskAgain !== false) {
            await d.camera.requestCameraPermissionsAsync();
        }
    } catch {
        // Continue requesting remaining permissions.
    }

    // 2. Photo Library (read-write for /Bilder and native Apple/Android Files media access)
    if (d.platformOs === 'ios') {
        try {
            const status = await d.photos.getStatus();
            if (status === 'undetermined') {
                await d.photos.request();
            }
        } catch {
            // Continue requesting remaining permissions.
        }
        // 3. Local Network (iOS triggers the system prompt when Bonjour starts)
        if (d.triggerLocalNetworkPrompt) {
            try {
                await d.triggerLocalNetworkPrompt();
            } catch {
                // Best-effort Bonjour trigger.
            }
        }
    } else if (d.platformOs === 'android') {
        const api = androidApiLevel(d.platformVersion);
        const toRequest = [
            ...androidMediaPermissions(api),
            ...androidLanPermissions(api)
        ];
        if (toRequest.length > 0) {
            try {
                await d.androidPermissions.requestMultiple(toRequest);
            } catch {
                // Continue even if user dismisses dialog.
            }
        }
        if (d.triggerLocalNetworkPrompt) {
            try {
                await d.triggerLocalNetworkPrompt();
            } catch {
                // Best-effort discovery trigger.
            }
        }
    }

    await markPermissionsOnboardingComplete(deps);
    return getAppPermissionsSnapshot(deps);
}

/** Open the OS Settings screen for ONE Filer so the user can adjust permissions anytime. */
export async function openAppPermissionSettings(): Promise<void> {
    await Linking.openSettings();
}
