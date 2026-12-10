/* Archive-only companion to withIosPrebuiltDsyms. No symbols are generated here.
 * Cache: ~/Library/Caches/one-filer/prebuilt-dsyms (override ONE_FILER_DSYM_CACHE).
 * Cache canonical Maven filenames alongside their independently published .sha1 files.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {pipeline} = require('node:stream/promises');

const MAVEN = 'https://repo.maven.apache.org/maven2/com/facebook';

/** Return the actual resolved pod version, rather than a package's version range. */
function podVersion(lock, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^  - ${escaped} \\(([^)]+)\\)`, 'm').exec(lock)?.[1];
}

/** Resolve release symbol coordinates from the native dependency lockfile. */
function artifacts(lock) {
  const core = podVersion(lock, 'React-Core-prebuilt');
  const dependencies = podVersion(lock, 'ReactNativeDependencies');
  const hermes = podVersion(lock, 'hermes-engine');
  return [
    {name: 'React', pod: 'React-Core-prebuilt', version: core, group: 'react/react-native-artifacts',
      filename: `react-native-artifacts-${core}-reactnative-core-dSYM-release.tar.gz`, slice: 'ios-arm64',
      xcframework: 'React-Core-prebuilt/React.xcframework'},
    {name: 'ReactNativeDependencies', pod: 'ReactNativeDependencies', version: dependencies,
      group: 'react/react-native-artifacts',
      filename: `react-native-artifacts-${dependencies}-reactnative-dependencies-dSYM-release.tar.gz`, slice: 'ios-arm64',
      xcframework: 'ReactNativeDependencies/framework/packages/react-native/ReactNativeDependencies.xcframework'},
    {name: 'hermesvm', pod: 'hermes-engine', version: hermes, group: 'hermes/hermes-ios',
      filename: `hermes-ios-${hermes}-hermes-framework-dSYM-release.tar.gz`, slice: 'iphoneos',
      xcframework: 'hermes-engine/destroot/Library/Frameworks/universal/hermesvm.xcframework'},
  ].filter(function(item) { return item.version; }).map(function(item) {
    if (!/^[\w.+-]+$/.test(item.version)) throw new Error(`Unsupported pod version: ${item.version}`);
    return {...item, url: `${MAVEN}/${item.group}/${item.version}/${item.filename}`,
      member: `./${item.slice}/${item.name}.framework.dSYM`};
  });
}

/** Run native tools with bounded output; failures stop the archive. */
function execute(command, args) {
  return execFileSync(command, args, {encoding: 'utf8', maxBuffer: 1024 * 1024});
}

/** Read all UUID/architecture pairs without depending on dwarfdump's path formatting. */
function uuids(file, run = execute) {
  const output = run('/usr/bin/xcrun', ['dwarfdump', '--uuid', file]);
  const result = [...output.matchAll(/^UUID: ([\da-f-]+) \(([^)]+)\)/gim)]
    .map(function(match) { return `${match[2]}:${match[1].toUpperCase()}`; }).sort();
  if (!result.length) throw new Error(`No Mach-O UUIDs found in ${file}`);
  return result;
}

/** Accept a symbol bundle only when it covers every architecture of the shipped binary. */
function matches(bundle, expected, run = execute) {
  if (!fs.existsSync(bundle)) return false;
  const actual = uuids(bundle, run);
  return expected.every(function(uuid) { return actual.includes(uuid); });
}

/** Hash large archives as a stream so symbol downloads do not consume their size in RAM. */
async function sha1(file) {
  const hash = crypto.createHash('sha1');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/** Download atomically; a failed connection never leaves a usable-looking cache entry. */
function download(url, destination, run = execute) {
  const temporary = `${destination}.${process.pid}.download`;
  try {
    console.log(`[prebuilt-dsyms] Downloading ${url}`);
    run('/usr/bin/curl', ['-fsSL', '--retry', '2', '--connect-timeout', '20', '--max-time', '1800',
      '--output', temporary, url]);
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

/** Verify the independently published Maven checksum, including on an offline cache hit. */
async function verifiedArchive(item, cache, run = execute) {
  fs.mkdirSync(cache, {recursive: true});
  const archive = path.join(cache, item.filename);
  const checksum = `${archive}.sha1`;
  if (!fs.existsSync(checksum)) download(`${item.url}.sha1`, checksum, run);
  const expected = fs.readFileSync(checksum, 'utf8').trim();
  if (!/^[a-f\d]{40}$/i.test(expected)) throw new Error(`Invalid published checksum in ${checksum}`);
  if (!fs.existsSync(archive)) download(item.url, archive, run);
  if (await sha1(archive) !== expected.toLowerCase()) {
    throw new Error(`Published SHA-1 mismatch for ${archive}; remove this corrupt cache entry and retry.`);
  }
  return archive;
}

/** Look only in the relevant device slice and selected build products, never all of Pods. */
function localBundles(item, env) {
  const filename = `${item.name}.framework.dSYM`;
  const roots = [path.join(env.PODS_ROOT, item.xcframework, 'ios-arm64')];
  if (env.PODS_XCFRAMEWORKS_BUILD_DIR) roots.unshift(path.join(env.PODS_XCFRAMEWORKS_BUILD_DIR, item.pod));
  const result = [];
  function visit(directory, depth) {
    if (!fs.existsSync(directory) || depth > 4) return;
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const file = path.join(directory, entry.name);
      if (entry.name === filename) result.push(file);
      else if (!entry.name.endsWith('.dSYM')) visit(file, depth + 1);
    }
  }
  for (const root of roots) visit(root, 0);
  return result;
}

/** Install each bundle after validating it against the framework actually embedded in the app. */
async function archiveSymbols(env = process.env, run = execute) {
  if (env.ACTION !== 'install' || env.PLATFORM_NAME !== 'iphoneos' || env.CONFIGURATION !== 'Release') {
    console.log('[prebuilt-dsyms] Skipping: only Release device archives need prebuilt symbols.');
    return [];
  }
  for (const key of ['PODS_ROOT', 'TARGET_BUILD_DIR', 'FRAMEWORKS_FOLDER_PATH', 'DWARF_DSYM_FOLDER_PATH']) {
    if (!env[key]) throw new Error(`Missing Xcode environment variable ${key}`);
  }
  const items = artifacts(fs.readFileSync(path.join(env.PODS_ROOT, 'Manifest.lock'), 'utf8'));
  const cache = env.ONE_FILER_DSYM_CACHE || path.join(os.homedir(), 'Library/Caches/one-filer/prebuilt-dsyms');
  const installed = [];
  fs.mkdirSync(env.DWARF_DSYM_FOLDER_PATH, {recursive: true});
  for (const item of items) {
    const binary = path.join(env.TARGET_BUILD_DIR, env.FRAMEWORKS_FOLDER_PATH, `${item.name}.framework`, item.name);
    if (!fs.existsSync(binary)) throw new Error(`Expected embedded framework is missing: ${binary}. Run this phase after CocoaPods framework embedding.`);
    const expected = uuids(binary, run);
    const destination = path.join(env.DWARF_DSYM_FOLDER_PATH, `${item.name}.framework.dSYM`);
    if (matches(destination, expected, run)) {
      console.log(`[prebuilt-dsyms] Reusing ${destination} (${expected.join(', ')})`);
      installed.push(destination);
      continue;
    }
    const local = localBundles(item, env).find(function(bundle) { return matches(bundle, expected, run); });
    if (local) {
      fs.rmSync(destination, {recursive: true, force: true});
      fs.cpSync(local, destination, {recursive: true});
    } else {
      const archive = await verifiedArchive(item, cache, run);
      // Extract on the destination volume and rename, avoiding a second full-size symbol copy.
      const temporary = fs.mkdtempSync(path.join(env.DWARF_DSYM_FOLDER_PATH, '.prebuilt-dsyms-'));
      try {
        run('/usr/bin/tar', ['-xzf', archive, '-C', temporary, item.member]);
        const source = path.join(temporary, item.slice, `${item.name}.framework.dSYM`);
        if (!matches(source, expected, run)) {
          throw new Error(`Upstream dSYM UUID mismatch for ${item.name} ${item.version}; embedded UUIDs: ${expected.join(', ')}`);
        }
        fs.rmSync(destination, {recursive: true, force: true});
        fs.renameSync(source, destination);
      } finally {
        fs.rmSync(temporary, {recursive: true, force: true});
      }
    }
    if (!matches(destination, expected, run)) throw new Error(`Installed dSYM UUID mismatch: ${destination}`);
    console.log(`[prebuilt-dsyms] Installed ${destination} (${expected.join(', ')})`);
    installed.push(destination);
  }
  return installed;
}

module.exports = {archiveSymbols, artifacts, uuids, matches, verifiedArchive};
if (require.main === module) {
  archiveSymbols().catch(function(error) {
    console.error(`[prebuilt-dsyms] ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}
