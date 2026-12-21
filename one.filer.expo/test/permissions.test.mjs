import {strict as assert} from 'node:assert';
import test from 'node:test';
import {importBundled} from './helpers/bundle.mjs';

function importPermissions() {
    return importBundled('../../src/runtime/permissions.ts', {
        '@react-native-async-storage/async-storage': `
            export default {
                async getItem() { return null; },
                async setItem() {}
            };
        `,
        'expo-camera': `
            export const Camera = {
                async getCameraPermissionsAsync() { return {granted: false, canAskAgain: true, status: 'undetermined'}; },
                async requestCameraPermissionsAsync() { return {granted: true, canAskAgain: true, status: 'granted'}; }
            };
        `,
        'react-native': `
            export const Platform = {OS: 'ios', Version: '18.0'};
            export const Linking = {async openSettings() {}};
            export const PermissionsAndroid = {
                async check() { return false; },
                async requestMultiple() { return {}; }
            };
        `,
        '@refinio/filer.expo/native': `
            export async function getPhotoLibraryPermissionStatus() { return 'undetermined'; }
            export async function requestPhotoLibraryPermission() { return 'granted'; }
        `
    });
}

test('requestAllAppPermissionsOnce requests iOS camera, photos, and local network once and remembers completion', async () => {
    const mod = await importPermissions();
    const store = new Map();
    const calls = [];
    let cameraStatus = {granted: false, canAskAgain: true, status: 'undetermined'};
    let photoStatus = 'undetermined';

    const deps = {
        platformOs: 'ios',
        storage: {
            async getItem(key) { return store.get(key) ?? null; },
            async setItem(key, value) { store.set(key, value); }
        },
        camera: {
            async getCameraPermissionsAsync() { return cameraStatus; },
            async requestCameraPermissionsAsync() {
                calls.push('camera');
                cameraStatus = {granted: true, canAskAgain: true, status: 'granted'};
                return cameraStatus;
            }
        },
        photos: {
            async getStatus() { return photoStatus; },
            async request() {
                calls.push('photos');
                photoStatus = 'granted';
                return photoStatus;
            }
        },
        triggerLocalNetworkPrompt: async () => {
            calls.push('local-network');
        }
    };

    assert.equal(await mod.hasCompletedPermissionsOnboarding(deps), false);
    const before = await mod.getAppPermissionsSnapshot(deps);
    assert.equal(before.onboarded, false);
    assert.equal(before.camera, 'undetermined');
    assert.equal(before.photos, 'undetermined');
    assert.equal(before.filesIntegration, 'ready');

    const after = await mod.requestAllAppPermissionsOnce(deps);
    assert.deepEqual(calls, ['camera', 'photos', 'local-network']);
    assert.equal(after.onboarded, true);
    assert.equal(after.camera, 'granted');
    assert.equal(after.photos, 'granted');
    assert.equal(after.localNetwork, 'granted');
    assert.equal(await mod.hasCompletedPermissionsOnboarding(deps), true);
    assert.equal(store.get(mod.PERMISSIONS_ONBOARDED_STORAGE_KEY), '1');
});

test('requestAllAppPermissionsOnce requests Android 13+ camera, media, and nearby wifi permissions in one pass', async () => {
    const mod = await importPermissions();
    const store = new Map();
    const grantedAndroid = new Set();
    const calls = [];

    const deps = {
        platformOs: 'android',
        platformVersion: 34,
        storage: {
            async getItem(key) { return store.get(key) ?? null; },
            async setItem(key, value) { store.set(key, value); }
        },
        camera: {
            async getCameraPermissionsAsync() { return {granted: false, canAskAgain: true, status: 'undetermined'}; },
            async requestCameraPermissionsAsync() {
                calls.push('camera');
                return {granted: true, canAskAgain: true, status: 'granted'};
            }
        },
        androidPermissions: {
            async check(permission) { return grantedAndroid.has(permission); },
            async requestMultiple(permissions) {
                calls.push(['android', ...permissions]);
                const result = {};
                for (const p of permissions) {
                    grantedAndroid.add(p);
                    result[p] = 'granted';
                }
                return result;
            }
        },
        triggerLocalNetworkPrompt: async () => {
            calls.push('lan-start');
        }
    };

    const snapshot = await mod.requestAllAppPermissionsOnce(deps);
    assert.deepEqual(calls, [
        'camera',
        [
            'android',
            'android.permission.READ_MEDIA_IMAGES',
            'android.permission.READ_MEDIA_VIDEO',
            'android.permission.NEARBY_WIFI_DEVICES'
        ],
        'lan-start'
    ]);
    assert.equal(snapshot.onboarded, true);
    assert.equal(snapshot.photos, 'granted');
    assert.equal(snapshot.localNetwork, 'granted');
    assert.equal(snapshot.filesIntegration, 'ready');
});
