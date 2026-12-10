/** Package the canonical API's installed runtime closure; never ship workspace symlinks. */
import {cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile, copyFile, chmod, access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const provider = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filerRuntime = path.resolve(provider, '../../one/packages/filer.runtime');
const api = await realpath(path.resolve(provider, '../../one/packages/refinio.api'));
const output = path.resolve(process.argv[2] ?? path.join(provider, 'build/native-runtime'));
const binary = process.env.NODE_BINARY;
if (!binary || !path.isAbsolute(binary)) throw new Error('Set NODE_BINARY to the absolute path of the Node.js release to bundle');
const architectures = execFileSync('lipo', ['-archs', binary], {encoding: 'utf8'}).trim().split(/\s+/).sort();
if (architectures.join(' ') !== 'arm64 x86_64') throw new Error(`Bundle a universal Node.js release, found ${architectures.join(' ')}`);
const version = execFileSync(binary, ['--version'], {encoding: 'utf8'}).trim();
if (!/^v(22|24)\./.test(version)) throw new Error('Bundle a maintained Node.js 22 or 24 LTS release');
await access(path.join(filerRuntime, 'dist/stdio-main.js'));
await access(path.join(filerRuntime, 'dist/filer/stdio-main.js'));
await rm(output, {recursive: true, force: true});
await mkdir(path.join(output, 'runtime/node_modules'), {recursive: true});
await copyFile(binary, path.join(output, 'node'));
await chmod(path.join(output, 'node'), 0o755);
await copyFile(path.join(provider, 'scripts/console-to-stderr.cjs'), path.join(output, 'runtime/console-to-stderr.cjs'));
const installed = new Map();
const packages = [];
// API can be installed without Fotos, but this concrete Filer entrypoint imports it.
const filerRequiredPeers = new Set(['@refinio/fotos.core', '@glueone/glue.core',
  '@refinio/device.core', '@refinio/llm.one', '@refinio/qa.protocol',
  '@refinio/settings.core', '@refinio/settings.devices']);
// vger.core and vger.glue declare broad monorepo peers (LLMs, Wikipedia, PDF, etc.)
// that Filer never imports, while importing cube/connection/sync at runtime.
const vgerCoreFilerDeps = new Set([
  '@glueone/glue.core', '@refinio/api', '@refinio/assembly.core',
  '@refinio/chat.core', '@refinio/connection.core', '@refinio/cube.core',
  '@refinio/device.core', '@refinio/group.core', '@refinio/matching.core',
  '@refinio/one.core', '@refinio/one.models', '@refinio/settings.core',
  '@refinio/settings.devices', '@refinio/sync.core', '@refinio/trust.abac',
  '@refinio/trust.core', '@refinio/trust.me', 'node-fetch',
]);
const vgerGlueFilerDeps = new Set([
  '@glueone/glue.core', '@refinio/api', '@refinio/assembly.core',
  '@refinio/connection.core', '@refinio/one.core', '@refinio/one.models',
  '@refinio/settings.core', '@refinio/trust.core', '@refinio/trust.me',
  '@vger/vger.core', 'base64-js',
]);

/** Resolve a dependency according to Node's directory lookup, including workspace peer links. */
async function resolvePackage(name, from) {
  let directory = from;
  for (;;) {
    const candidate = path.join(directory, 'node_modules', name);
    try { return await realpath(candidate); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error(`Missing runtime dependency ${name} from ${from}`);
    directory = parent;
  }
}

/** Resolve or fetch one macOS architecture slice of @resvg/resvg-js for universal bundling. */
async function resolveResvgSlice(source, version, arch, expectedLipoArch) {
  const filename = `resvgjs.darwin-${arch}.node`;
  const pkgName = `@resvg/resvg-js-darwin-${arch}`;
  let slicePath;
  try {
    const pkgDir = await resolvePackage(pkgName, source);
    slicePath = path.join(pkgDir, filename);
    await access(slicePath);
  } catch {
    const cacheDir = path.join(provider, 'build/toolchain/resvg-js', version);
    slicePath = path.join(cacheDir, filename);
    try {
      await access(slicePath);
    } catch {
      const tempDir = await mkdtemp(path.join(os.tmpdir(), 'onefiler-resvg-'));
      try {
        const tarball = execFileSync('npm', ['pack', `${pkgName}@${version}`, '--silent'], {
          cwd: tempDir, encoding: 'utf8', timeout: 60000,
        }).trim().split('\n').pop();
        execFileSync('tar', ['-xzf', tarball, `package/${filename}`], {cwd: tempDir});
        await mkdir(cacheDir, {recursive: true});
        await copyFile(path.join(tempDir, 'package', filename), slicePath);
      } finally {
        await rm(tempDir, {recursive: true, force: true});
      }
    }
  }
  const archs = execFileSync('lipo', ['-archs', slicePath], {encoding: 'utf8'}).trim();
  if (archs !== expectedLipoArch) {
    throw new Error(`Expected ${expectedLipoArch} in ${slicePath}, found ${archs}`);
  }
  return slicePath;
}

/** Combine arm64 + x64 @resvg/resvg-js bindings into the universal binary loaded first on macOS. */
async function bundleUniversalResvg(source, destination, version) {
  const arm64 = await resolveResvgSlice(source, version, 'arm64', 'arm64');
  const x64 = await resolveResvgSlice(source, version, 'x64', 'x86_64');
  const universal = path.join(destination, 'resvgjs.darwin-universal.node');
  execFileSync('lipo', ['-create', '-output', universal, arm64, x64]);
  await chmod(universal, 0o644);
}

/** Preserve each installed dependency's resolution graph, including distinct versions and cycles. */
async function copyPackage(source) {
  source = await realpath(source);
  if (installed.has(source)) return installed.get(source);
  const manifest = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
  const key = createHash('sha256').update(source).digest('hex').slice(0, 16);
  // Keep a real installed package position so self imports also resolve from
  // nested package scopes, without introducing node_modules self-link cycles.
  const destination = path.join(output, 'runtime/packages', key, 'node_modules', manifest.name);
  installed.set(source, destination);
  const skipped = new Set(['node_modules', '.git', '.turbo', '.build', 'test', 'tests', '__tests__']);
  await cp(source, destination, {recursive: true, dereference: true, filter: file => file === source || (!path.basename(file).startsWith('.') && !skipped.has(path.basename(file)))});
  if (manifest.name === '@resvg/resvg-js') {
    await bundleUniversalResvg(source, destination, manifest.version);
  }
  packages.push({name: manifest.name, version: manifest.version});
  const dependencyNames = manifest.name === '@vger/vger.core'
    ? [...vgerCoreFilerDeps]
    : manifest.name === '@vger/vger.glue'
      ? [...vgerGlueFilerDeps]
      : Object.keys({...manifest.dependencies, ...manifest.peerDependencies});
  for (const name of dependencyNames) {
    const requiredByFiler = source === api && filerRequiredPeers.has(name);
    const scopedOverride = manifest.name === '@vger/vger.core' || manifest.name === '@vger/vger.glue';
    const optional = !scopedOverride && manifest.peerDependenciesMeta?.[name]?.optional && !manifest.dependencies?.[name];
    if (optional && !requiredByFiler) continue;
    const dependency = await resolvePackage(name, source);
    const target = await copyPackage(dependency);
    const link = path.join(destination, 'node_modules', name);
    await mkdir(path.dirname(link), {recursive: true});
    await symlink(path.relative(path.dirname(link), target), link);
  }
  return destination;
}

const main = await copyPackage(filerRuntime);
const runtimeLink = path.join(output, 'runtime/node_modules/@refinio/filer.runtime');
await mkdir(path.dirname(runtimeLink), {recursive: true});
await symlink(path.relative(path.dirname(runtimeLink), main), runtimeLink);
const apiTarget = installed.get(api);
if (apiTarget) {
  const apiLink = path.join(output, 'runtime/node_modules/@refinio/api');
  await mkdir(path.dirname(apiLink), {recursive: true});
  await symlink(path.relative(path.dirname(apiLink), apiTarget), apiLink);
}
await writeFile(path.join(output, 'runtime/manifest.json'), JSON.stringify({node: version, packages}, null, 2) + '\n');

// Exercise both the Glue-wired and plain Filer compositions against isolated stores,
// including recipe registration, cold startup and offline reopen under --jitless.
for (const flag of ['--check-runtime', '--check-runtime=plain']) {
  execFileSync(path.join(output, 'node'), ['--jitless', '--require',
    path.join(output, 'runtime/console-to-stderr.cjs'),
    path.join(main, 'dist/stdio-main.js'), flag], {input: '', encoding: 'utf8', timeout: 45000});
}

// Exercise real HTTP with the same transport and JIT settings as the signed host.
execFileSync(path.join(output, 'node'), ['--jitless', '--input-type=module', '-e', `
  import {createServer} from 'node:http';
  import {ensureJitlessFetch} from ${JSON.stringify(path.join(main, 'dist/fetch-polyfill.js'))};
  ensureJitlessFetch();
  const server = createServer((_request, response) => response.end('filer-runtime-check'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await globalThis.fetch('http://127.0.0.1:' + server.address().port, {signal: AbortSignal.timeout(5000)});
    if (await response.text() !== 'filer-runtime-check') throw new Error('Bundled HTTP transport failed');
  } finally { server.close(); }
`], {encoding: 'utf8', timeout: 15000});

// Exercise universal resvg SVG->PNG rasterization and bundled Inter font under --jitless.
if (apiTarget) {
  execFileSync(path.join(output, 'node'), ['--jitless', '--input-type=module', '-e', `
    import {createSurfaceEncoders} from ${JSON.stringify(path.join(apiTarget, 'dist/src/filer/surface-encoders.js'))};
    const png = new Uint8Array(await createSurfaceEncoders().rasterizeSvgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><text x="4" y="20">OK</text></svg>'
    ));
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (png.length < 64 || !sig.every((byte, idx) => png[idx] === byte)) {
      throw new Error('Bundled SVG->PNG rasterizer did not produce a valid PNG');
    }
  `], {encoding: 'utf8', timeout: 15000});
}

const minimumMacOS = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :LSMinimumSystemVersion',
  path.join(provider, 'Resources/Info.plist')], {encoding: 'utf8'}).trim();
execFileSync('python3', [path.join(provider, 'scripts/verify-macos-runtime.py'), output,
  '--minimum-macos', minimumMacOS], {stdio: 'inherit'});
console.log(`Bundled Node ${version} and ${packages.length} runtime packages at ${output}`);
