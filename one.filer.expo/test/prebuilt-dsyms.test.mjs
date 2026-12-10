import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';

const require = createRequire(import.meta.url);
const {archiveSymbols, artifacts, uuids, matches, verifiedArchive} = require('../scripts/archive-prebuilt-dsyms.cjs');
const {installArchivePhase, installPostIntegrate, PHASE_NAME} = require('../plugins/withIosPrebuiltDsyms');
const lock = 'PODS:\n  - React-Core-prebuilt (0.86.0):\n  - ReactNativeDependencies (0.86.0)\n  - hermes-engine (250829098.0.14):\n';
const UUID = '12345678-1234-1234-1234-123456789ABC';
const OTHER_UUID = '87654321-1234-1234-1234-123456789ABC';

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filer-dsyms-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

function write(file, text = UUID) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
}

function environment(root) {
  const env = {
    ACTION: 'install', PLATFORM_NAME: 'iphoneos', CONFIGURATION: 'Release',
    PODS_ROOT: path.join(root, 'Pods'), PODS_XCFRAMEWORKS_BUILD_DIR: path.join(root, 'XCFrameworkIntermediates'),
    TARGET_BUILD_DIR: path.join(root, 'Products'), FRAMEWORKS_FOLDER_PATH: 'ONEFiler.app/Frameworks',
    DWARF_DSYM_FOLDER_PATH: path.join(root, 'dSYMs'), ONE_FILER_DSYM_CACHE: path.join(root, 'cache'),
  };
  write(path.join(env.PODS_ROOT, 'Manifest.lock'), 'PODS:\n  - React-Core-prebuilt (0.86.0):\n');
  write(path.join(env.TARGET_BUILD_DIR, env.FRAMEWORKS_FOLDER_PATH, 'React.framework/React'));
  return env;
}

function bundle(directory, uuid = UUID) {
  write(path.join(directory, 'Contents/Resources/DWARF/React'), uuid);
}

// Keep tar/hash/filesystem behavior real; substitute only dwarfdump and forbid network access.
function run(command, args) {
  if (command === '/usr/bin/xcrun') {
    let file = args[2];
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'Contents/Resources/DWARF/React');
    return `UUID: ${fs.readFileSync(file, 'utf8')} (arm64) ${file}\n`;
  }
  assert.notEqual(command, '/usr/bin/curl', 'unexpected network download');
  return execFileSync(command, args, {encoding: 'utf8'});
}

function cachedFixture(env, uuid = UUID) {
  const item = artifacts(fs.readFileSync(path.join(env.PODS_ROOT, 'Manifest.lock'), 'utf8'))[0];
  const source = path.join(path.dirname(env.PODS_ROOT), 'tar-source');
  bundle(path.join(source, item.slice, 'React.framework.dSYM'), uuid);
  // Unrequested simulator symbols must never be extracted.
  write(path.join(source, 'ios-arm64_x86_64-simulator/unwanted'), 'simulator');
  fs.mkdirSync(env.ONE_FILER_DSYM_CACHE, {recursive: true});
  const archive = path.join(env.ONE_FILER_DSYM_CACHE, item.filename);
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', source, '.']);
  write(`${archive}.sha1`, crypto.createHash('sha1').update(fs.readFileSync(archive)).digest('hex'));
  return {archive, item};
}

test('symbol coordinates follow resolved native pod versions', () => {
  const items = artifacts(lock);
  assert.equal(items.length, 3);
  assert.match(items[0].url, /react-native-artifacts\/0\.86\.0\/react-native-artifacts-0\.86\.0-reactnative-core-dSYM-release.tar.gz$/);
  assert.match(items[1].url, /reactnative-dependencies-dSYM-release.tar.gz$/);
  assert.match(items[2].url, /hermes-ios\/250829098\.0\.14\/hermes-ios-250829098\.0\.14-hermes-framework-dSYM-release.tar.gz$/);
  assert.equal(items[2].member, './iphoneos/hermesvm.framework.dSYM');
  assert.deepEqual(artifacts('PODS:\n'), []);
});

test('normal device/debug and simulator builds never inspect symbols or access network', async () => {
  for (const env of [
    {}, {ACTION: 'build', PLATFORM_NAME: 'iphoneos', CONFIGURATION: 'Release'},
    {ACTION: 'install', PLATFORM_NAME: 'iphonesimulator', CONFIGURATION: 'Release'},
    {ACTION: 'install', PLATFORM_NAME: 'iphoneos', CONFIGURATION: 'Debug'},
  ]) assert.deepEqual(await archiveSymbols(env, () => assert.fail('native tool invoked')), []);
});

test('every embedded architecture must have a matching symbol UUID', t => {
  const root = temporary(t);
  const file = path.join(root, 'bundle');
  write(file);
  const dump = () => `UUID: ${UUID.toLowerCase()} (arm64) /path with spaces\nUUID: ${OTHER_UUID} (x86_64) /path\n`;
  assert.deepEqual(uuids(file, dump), [`arm64:${UUID}`, `x86_64:${OTHER_UUID}`]);
  assert.equal(matches(file, [`arm64:${UUID}`], dump), true);
  assert.equal(matches(file, [`arm64:${OTHER_UUID}`], dump), false);
  assert.throws(() => uuids(file, () => ''), /No Mach-O UUIDs/);
});

test('verified cache extracts only device symbols and removes temporary extraction', async t => {
  const env = environment(temporary(t));
  cachedFixture(env);
  const installed = await archiveSymbols(env, run);
  assert.deepEqual(installed, [path.join(env.DWARF_DSYM_FOLDER_PATH, 'React.framework.dSYM')]);
  assert.equal(fs.readFileSync(path.join(installed[0], 'Contents/Resources/DWARF/React'), 'utf8'), UUID);
  assert.deepEqual(fs.readdirSync(env.DWARF_DSYM_FOLDER_PATH), ['React.framework.dSYM']);
});

test('matching output and local device symbols bypass all downloads and extraction', async t => {
  const env = environment(temporary(t));
  const output = path.join(env.DWARF_DSYM_FOLDER_PATH, 'React.framework.dSYM');
  bundle(output);
  await archiveSymbols(env, run);
  fs.rmSync(output, {recursive: true});
  bundle(path.join(env.PODS_ROOT, 'React-Core-prebuilt/React.xcframework/ios-arm64/React.framework/dSYMs/React.framework.dSYM'));
  await archiveSymbols(env, run);
  assert.equal(fs.existsSync(path.join(output, 'Contents/Resources/DWARF/React')), true);
  assert.equal(fs.existsSync(env.ONE_FILER_DSYM_CACHE), false);
});

test('a corrupt cached archive fails before extraction', async t => {
  const env = environment(temporary(t));
  const {archive, item} = cachedFixture(env);
  fs.appendFileSync(archive, 'corruption');
  await assert.rejects(verifiedArchive(item, env.ONE_FILER_DSYM_CACHE, run), /Published SHA-1 mismatch/);
  assert.equal(fs.existsSync(env.DWARF_DSYM_FOLDER_PATH), false);
});

test('wrong upstream UUID fails the archive and never installs a bundle', async t => {
  const env = environment(temporary(t));
  cachedFixture(env, OTHER_UUID);
  await assert.rejects(archiveSymbols(env, run), /Upstream dSYM UUID mismatch/);
  assert.deepEqual(fs.readdirSync(env.DWARF_DSYM_FOLDER_PATH), []);
});

test('a missing embedded framework fails with an ordering diagnosis', async t => {
  const env = environment(temporary(t));
  fs.rmSync(env.TARGET_BUILD_DIR, {recursive: true});
  await assert.rejects(archiveSymbols(env, run), /after CocoaPods framework embedding/);
});

/** Use a minimal Xcode project so a clean checkout does not need generated ios/ files. */
function configuredProject() {
  const project = require('xcode').project('test.xcodeproj');
  project.hash = require('xcode/lib/parser/pbxproj').parse(`{
    archiveVersion = 1;
    objectVersion = 54;
    classes = {};
    objects = {
      /* Begin PBXProject section */
      A00000000000000000000001 = {isa = PBXProject; targets = (A00000000000000000000002 /* App */, A00000000000000000000003 /* Extension */,);};
      /* End PBXProject section */
      /* Begin PBXNativeTarget section */
      A00000000000000000000002 = {isa = PBXNativeTarget; name = App; productType = "com.apple.product-type.application"; buildPhases = ();};
      A00000000000000000000003 = {isa = PBXNativeTarget; name = Extension; productType = "com.apple.product-type.app-extension"; buildPhases = ();};
      /* End PBXNativeTarget section */
      /* Begin PBXBuildFile section */
      /* End PBXBuildFile section */
      /* Begin PBXFileReference section */
      /* End PBXFileReference section */
    };
    rootObject = A00000000000000000000001;
  }
`);
  return project;
}

test('Expo plugin installs one archive-only phase on the application target', () => {
  const project = configuredProject();
  installArchivePhase(project);
  const first = project.writeSync();
  installArchivePhase(project);
  assert.equal(project.writeSync(), first);
  const target = project.getTarget('com.apple.product-type.application').target;
  const phase = project.hash.project.objects.PBXShellScriptBuildPhase[target.buildPhases.at(-1).value];
  assert.equal(phase.name, JSON.stringify(PHASE_NAME));
  assert.equal(phase.runOnlyForDeploymentPostprocessing, 1);
  assert.equal(phase.alwaysOutOfDate, 1);
  assert.match(JSON.parse(phase.shellScript), /archive-prebuilt-dsyms\.cjs/);
  assert.equal(phase.shellPath, '/bin/bash');
  assert.deepEqual(project.getTarget('com.apple.product-type.app-extension').target.buildPhases, []);
});

test('Podfile integration preserves existing hooks and is stable on repeat prebuilds', () => {
  for (const source of [
    'platform :ios, "16.4"\n',
    'post_integrate do |existing_installer|\n  puts "preserved"\nend\n',
  ]) {
    const result = installPostIntegrate(source);
    assert.equal(installPostIntegrate(result), result);
    assert.equal((result.match(/post_integrate do/g) || []).length, 1);
    if (source.includes('preserved')) assert.ok(result.includes('puts "preserved"'));
    assert.match(result, /target\.build_phases << phase/);
    assert.equal(execFileSync('/usr/bin/ruby', ['-c'], {input: result, encoding: 'utf8'}), 'Syntax OK\n');
  }
});


test('actual React Native environment wrapper launches the archive helper without positional arguments', t => {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, 'ios'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.symlinkSync(new URL('../scripts/archive-prebuilt-dsyms.cjs', import.meta.url).pathname,
    path.join(root, 'scripts/archive-prebuilt-dsyms.cjs'));
  const env = environment(root);
  write(path.join(env.PODS_ROOT, 'Manifest.lock'), 'PODS:\n');
  write(path.join(root, 'ios/.xcode.env'), `export NODE_BINARY=${JSON.stringify(process.execPath)}\n`);
  const project = configuredProject();
  installArchivePhase(project);
  const target = project.getTarget('com.apple.product-type.application').target;
  const phase = project.hash.project.objects.PBXShellScriptBuildPhase[target.buildPhases.at(-1).value];
  const output = execFileSync(phase.shellPath, ['-c', JSON.parse(phase.shellScript)], {
    encoding: 'utf8', env: {...process.env, ...env, SRCROOT: path.join(root, 'ios'),
      PODFILE_DIR: path.join(root, 'ios'),
      REACT_NATIVE_PATH: new URL('../node_modules/react-native', import.meta.url).pathname},
  });
  assert.match(output, /Node found at:/);
  assert.equal(fs.existsSync(env.ONE_FILER_DSYM_CACHE), false);
});


test('cold cache fetches the published checksum separately and retains verified archives', async t => {
  const root = temporary(t);
  const item = artifacts(lock)[0];
  const content = Buffer.from('published symbol archive');
  const checksum = crypto.createHash('sha1').update(content).digest('hex');
  const requests = [];
  const fetch = (command, args) => {
    assert.equal(command, '/usr/bin/curl');
    const url = args.at(-1);
    requests.push(url);
    const destination = args[args.indexOf('--output') + 1];
    fs.writeFileSync(destination, url.endsWith('.sha1') ? checksum : content);
  };
  const archive = await verifiedArchive(item, root, fetch);
  assert.deepEqual(requests, [`${item.url}.sha1`, item.url]);
  assert.deepEqual(fs.readFileSync(archive), content);
  assert.deepEqual(fs.readdirSync(root).sort(), [item.filename, `${item.filename}.sha1`].sort());
  await verifiedArchive(item, root, () => assert.fail('cached archive downloaded twice'));
});

test('failed downloads remove partial cache files', async t => {
  const root = temporary(t);
  const item = artifacts(lock)[0];
  await assert.rejects(verifiedArchive(item, root, (command, args) => {
    write(args[args.indexOf('--output') + 1], 'partial');
    throw new Error('connection failed');
  }), /connection failed/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('app configuration enables the archive plugin exactly once', () => {
  const plugins = JSON.parse(fs.readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo.plugins;
  assert.equal(plugins.filter(entry => entry === './plugins/withIosPrebuiltDsyms').length, 1);
});
