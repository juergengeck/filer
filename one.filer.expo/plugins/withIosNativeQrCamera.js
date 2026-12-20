const {createRunOncePlugin, withBaseMod} = require('@expo/config-plugins');

const BARCODE_SCANNER_KEY = 'expo.camera.barcode-scanner-enabled';

/**
 * Exclude the optional ExpoCameraBarcodeScanning (ZXingObjC) companion pod on iOS.
 *
 * On iOS, ExpoCamera scans QR codes natively via AVFoundation (AVCaptureMetadataOutput);
 * ExpoCameraBarcodeScanning is only a ZXingObjC fallback for PDF417, Code39, and Codabar
 * (and its dual-xcframework pod triggers a CocoaPods rsync --delete bug that deletes
 * ExpoCameraBarcodeScanning.framework.dSYM during archive). Setting this only in
 * Podfile.properties.json keeps Android's ML Kit barcode scanner enabled.
 */
function withIosNativeQrCamera(config) {
  return withBaseMod(config, {
    platform: 'ios',
    mod: 'podfileProperties',
    isProvider: false,
    isIntrospective: true,
    async action({modRequest: {nextMod, ...modRequest}, ...rest}) {
      // Run earlier mods (including expo-camera) first so their default cleanup
      // does not erase our iOS-only Podfile property.
      const results = await nextMod({...rest, modRequest});
      results.modResults[BARCODE_SCANNER_KEY] = 'false';
      return results;
    },
  });
}

module.exports = createRunOncePlugin(withIosNativeQrCamera, 'withIosNativeQrCamera', '1.0.0');
module.exports.BARCODE_SCANNER_KEY = BARCODE_SCANNER_KEY;
