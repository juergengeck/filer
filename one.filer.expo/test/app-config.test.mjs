import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = name => JSON.parse(readFileSync(join(root, name), 'utf8'));

test('iOS identity matches the standalone Filer plan', () => {
    const app = readJson('app.json').expo;
    assert.equal(app.scheme, 'onefiler');
    assert.equal(app.ios.bundleIdentifier, 'one.filer');
    assert.equal(app.ios.appleTeamId, '26W8AC52QS');
    assert.deepEqual(app.ios.infoPlist.NSBonjourServices, ['_one-refinio._udp']);
    assert.equal(app.ios.infoPlist.ITSAppUsesNonExemptEncryption, false);
    assert.deepEqual(app.ios.infoPlist.LSApplicationQueriesSchemes, ['shareddocuments']);
    assert.equal(typeof app.ios.infoPlist.NSPhotoLibraryUsageDescription, 'string');
    assert.ok(app.ios.infoPlist.NSPhotoLibraryUsageDescription.length > 0, 'expects photo library usage description');
    assert.ok(app.android.permissions.includes('android.permission.READ_MEDIA_IMAGES'));
    assert.ok(app.android.permissions.includes('android.permission.NEARBY_WIFI_DEVICES'));
    assert.ok(
        Array.isArray(app.extra?.glueAuthorityRootPublicKeys)
            && app.extra.glueAuthorityRootPublicKeys.length > 0
            && app.extra.glueAuthorityRootPublicKeys.every(key => /^[a-f0-9]{64}$/.test(key)),
        'expects pinned Glue authority root public key(s) in expo.extra'
    );
    const pluginEntry = app.plugins.find(
        entry => (Array.isArray(entry) ? entry[0] : entry) === '@refinio/filer.expo'
    );
    assert.ok(pluginEntry, 'expects the @refinio/filer.expo plugin entry');
    const filerPlugin = Array.isArray(pluginEntry) ? pluginEntry[1] : undefined;
    assert.ok(filerPlugin, 'expects @refinio/filer.expo plugin options');
    assert.equal(filerPlugin.appGroupIdentifier, 'group.one.filer');
    assert.equal(filerPlugin.iosExtensionBundleIdentifier, 'one.filer.extension');
    assert.equal(filerPlugin.iosDisplayName, 'ONE Filer');

    const cameraPluginIndex = app.plugins.findIndex(
        entry => (Array.isArray(entry) ? entry[0] : entry) === 'expo-camera'
    );
    assert.ok(cameraPluginIndex !== -1, 'expects the expo-camera plugin entry');
    const cameraPluginEntry = app.plugins[cameraPluginIndex];
    const cameraPlugin = Array.isArray(cameraPluginEntry) ? cameraPluginEntry[1] : undefined;
    assert.ok(cameraPlugin, 'expects expo-camera plugin options');
    assert.equal(typeof cameraPlugin.cameraPermission, 'string');
    assert.ok(cameraPlugin.cameraPermission.length > 0, 'expects camera usage description');
    assert.equal(cameraPlugin.microphonePermission, false);
    assert.equal(cameraPlugin.recordAudioAndroid, false);
    assert.notEqual(
        cameraPlugin.barcodeScannerEnabled,
        false,
        'keeps Android ML Kit barcode scanning enabled'
    );

    const iosQrCameraIndex = app.plugins.findIndex(
        entry => (Array.isArray(entry) ? entry[0] : entry) === './plugins/withIosNativeQrCamera'
    );
    assert.ok(
        iosQrCameraIndex > cameraPluginIndex,
        'expects ./plugins/withIosNativeQrCamera after expo-camera so iOS omits ZXingObjC'
    );
});

test('withIosNativeQrCamera disables ZXingObjC in iOS Podfile.properties after expo-camera runs', async () => {
    const withCameraMod = require('expo-camera/app.plugin.js');
    const withCamera = withCameraMod.default ?? withCameraMod;
    const withIosNativeQrCamera = require('../plugins/withIosNativeQrCamera.js');
    let config = {name: 'ONE Filer', slug: 'one-filer'};
    config = withCamera(config, {
        cameraPermission: 'Scan QR codes',
        microphonePermission: false,
        recordAudioAndroid: false
    });
    config = withIosNativeQrCamera(config);

    const iosResult = await config.mods.ios.podfileProperties({
        ...config,
        modRequest: {},
        modResults: {}
    });
    assert.equal(iosResult.modResults['expo.camera.barcode-scanner-enabled'], 'false');

    const androidResult = await config.mods.android.gradleProperties({
        ...config,
        modRequest: {},
        modResults: []
    });
    assert.equal(
        androidResult.modResults.find(item => item.key === 'expo.camera.barcode-scanner-enabled'),
        undefined,
        'Android gradle.properties keeps ML Kit barcode scanning enabled'
    );
});

test('every vendored package resolves to a local archive', () => {
    const pkg = readJson('package.json');
    const vendorrc = readJson('.vendorrc.json');
    for (const entry of vendorrc.packages) {
        assert.match(entry.name, /^(@refinio|@glueone)\//, 'internal packages only');
        assert.ok(
            existsSync(resolve(root, entry.path)),
            `vendor source exists for ${entry.name}`
        );
        const spec = pkg.dependencies[entry.name];
        assert.match(spec ?? '', /^file:\.\/vendor\/.+\.tgz$/, `pinned archive for ${entry.name}`);
        assert.equal(pkg.pnpm.overrides[entry.name], spec, `pnpm override for ${entry.name}`);
        assert.equal(pkg.overrides[entry.name], spec, `npm override for ${entry.name}`);
    }
});
