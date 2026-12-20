import {build} from 'esbuild';
import {createReadStream, existsSync} from 'node:fs';
import {mkdir, rm, readFile, copyFile, readdir, writeFile, stat, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {builtinModules, createRequire} from 'node:module';
import path from 'node:path';
import {generateWindowsIcons} from './generate-icons.mjs';

const repository = path.resolve(import.meta.dirname, '..');
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Package on Windows x64 with the matching built ProjFS addon');
const binary = process.env.NODE_BINARY ?? process.execPath;
const runtime = JSON.parse(execFileSync(binary, ['-p', 'JSON.stringify({version:process.version,arch:process.arch,platform:process.platform})'], {encoding: 'utf8'}));
if (!/^v22\./.test(runtime.version) || runtime.arch !== 'x64' || runtime.platform !== 'win32') throw new Error('This package requires Windows x64 Node 22');
const version = (process.env.VERSION || JSON.parse(await readFile(path.join(repository, 'one.provider/package.json'), 'utf8')).version || '').trim();
if (!version) throw new Error('Missing OneFiler release version');
const distDir = path.join(repository, 'dist');
await mkdir(distDir, {recursive: true});
const output = path.join(distDir, `OneFiler-${version}-windows-x64`);
await rm(output, {recursive: true, force: true});
await mkdir(output, {recursive: true});
const bundle = await build({absWorkingDir: repository, entryPoints: ['windows/host.mjs'], outfile: path.join(output, 'host.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', metafile: true, legalComments: 'eof',
  banner: {js: "import {createRequire as __createRequire} from 'node:module'; import {fileURLToPath as __fileURLToPath} from 'node:url'; import {dirname as __dirnameFn} from 'node:path'; const require = __createRequire(import.meta.url); globalThis.__dirname = __dirnameFn(__fileURLToPath(import.meta.url));"},
  external: ['bufferutil', 'utf-8-validate', '@resvg/resvg-js'], define: {'process.env.WS_NO_BUFFER_UTIL': '"1"', 'process.env.WS_NO_UTF_8_VALIDATE': '"1"'}});
const builtins = new Set(builtinModules.flatMap(name => [name, 'node:' + name]));
const allowedExternalNative = new Set(['@resvg/resvg-js']);
for (const entry of Object.values(bundle.metafile.outputs).flatMap(entry => entry.imports)) {
  if (!builtins.has(entry.path) && !allowedExternalNative.has(entry.path)) throw new Error('Unbundled dependency: ' + entry.path);
}
await mkdir(path.join(output, 'build/Release'), {recursive: true});
await copyFile(path.join(repository, 'one.projfs/build/Release/ifsprojfs.node'), path.join(output, 'build/Release/ifsprojfs.node'));
await copyFile(binary, path.join(output, 'node.exe'));
const filerDist = path.resolve(repository, '../one/packages/filer.runtime/dist/filer');
const apiFilerDist = path.resolve(repository, '../one/packages/refinio.api/dist/src/filer');
for (const name of ['health-theme.css', 'NativeHtmlDocument.js']) {
  await copyFile(path.join(filerDist, name), path.join(output, name));
}
await mkdir(path.join(output, 'fonts'), {recursive: true});
await copyFile(path.join(apiFilerDist, 'fonts/Inter-Variable.ttf'), path.join(output, 'fonts/Inter-Variable.ttf'));

// Ship @resvg/resvg-js and its Windows x64 native addon for SVG->PNG surface rendering.
const apiRequire = createRequire(path.resolve(repository, '../one/packages/refinio.api/package.json'));
const resvgPackages = [];
for (const pkgName of ['@resvg/resvg-js', '@resvg/resvg-js-win32-x64-msvc']) {
  const pkgRoot = await realpath(path.dirname(apiRequire.resolve(`${pkgName}/package.json`)));
  const pkgManifest = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8'));
  const destRoot = path.join(output, 'node_modules', ...pkgName.split('/'));
  await mkdir(destRoot, {recursive: true});
  for (const entry of await readdir(pkgRoot, {withFileTypes: true})) {
    if (entry.isFile()) await copyFile(path.join(pkgRoot, entry.name), path.join(destRoot, entry.name));
  }
  resvgPackages.push([pkgRoot, pkgManifest]);
}
for (const name of ['Install.ps1', 'Uninstall.ps1', 'README.md', 'release-verifier.mjs']) await copyFile(path.join(import.meta.dirname, name), path.join(output, name));
const {appIcon} = await generateWindowsIcons({repository, outputDir: output});
const compiler = path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
execFileSync(compiler, ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/win32icon:' + appIcon, '/out:' + path.join(output, 'Filer.exe'),
  '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll', '/reference:System.Security.dll',
  path.join(import.meta.dirname, 'FilerDesktop.cs')], {stdio: 'inherit'});

// Carry the licenses of every package contributing bytes, not just direct dependencies.
const packages = new Map(resvgPackages);
for (const input of Object.keys(bundle.metafile.inputs)) {
  let directory = path.dirname(path.resolve(repository, input));
  for (;;) {
    try {
      const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
      if (manifest.name) packages.set(directory, manifest);
      break;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = path.dirname(directory); if (parent === directory) break; directory = parent;
  }
}
const inventory = [];
for (const [source, manifest] of packages) {
  const id = (manifest.name + '-' + manifest.version).replace(/[^a-zA-Z0-9.-]/g, '_');
  const destination = path.join(output, 'licenses', id);
  await mkdir(destination, {recursive: true});
  for (const file of await readdir(source)) if (/^(licen[sc]e|copying|notice)(\.|$)/i.test(file) && (await stat(path.join(source, file))).isFile())
    await copyFile(path.join(source, file), path.join(destination, file));
  await writeFile(path.join(destination, 'package.json'), JSON.stringify({name: manifest.name, version: manifest.version, license: manifest.license}, null, 2));
  inventory.push({name: manifest.name, version: manifest.version, license: manifest.license});
}
const licenseResponse = await fetch(`https://raw.githubusercontent.com/nodejs/node/${runtime.version}/LICENSE`);
if (!licenseResponse.ok) throw new Error('Could not obtain the matching Node redistribution license');
await writeFile(path.join(output, 'licenses/Node-LICENSE'), await licenseResponse.text());
await copyFile(path.resolve(repository, '../one/packages/refinio.api/src/filer/fonts/OFL.txt'), path.join(output, 'licenses/Inter-OFL.txt'));

/** Hash only package-owned regular files; the installer rejects extra or escaped paths. */
async function files(directory) {
  const result = {};
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(result, await files(target));
    else if (entry.isFile()) result[path.relative(output, target).split(path.sep).join('/')] = createHash('sha256').update(await readFile(target)).digest('hex');
    else throw new Error('Package contains a link or unsupported file: ' + target);
  }
  return result;
}
await writeFile(path.join(output, 'manifest.json'), JSON.stringify({format: 1, version, platform: 'win32', arch: 'x64', node: runtime.version,
  packages: inventory, files: await files(output)}, null, 2) + '\n');

async function writeSha256(filePath) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  const checksumPath = filePath + '.sha256';
  await writeFile(checksumPath, digest.digest('hex') + '  ' + path.basename(filePath) + '\n');
  return checksumPath;
}

function findInnoCompiler() {
  const candidates = [
    process.env.ISCC_BINARY,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup', 'ISCC.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Inno Setup 6', 'ISCC.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Inno Setup 6', 'ISCC.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Inno Setup', 'ISCC.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const resolved = execFileSync('where.exe', ['ISCC.exe'], {encoding: 'utf8'}).split(/\r?\n/).map(line => line.trim()).find(Boolean);
    if (resolved && existsSync(resolved)) return resolved;
  } catch {
    // Fall through to explicit error below.
  }
  throw new Error('Inno Setup compiler (ISCC.exe) not found. Install Inno Setup or set ISCC_BINARY.');
}

const archive = output + '.zip';
await rm(archive, {force: true});
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(import.meta.dirname, 'Archive.ps1'), output, archive], {stdio: 'inherit'});
const checksum = await writeSha256(archive);

const iscc = findInnoCompiler();
const installer = path.join(distDir, `OneFiler-${version}-setup.exe`);
await rm(installer, {force: true});
execFileSync(iscc, [
  '/Q',
  `/DMyAppVersion=${version}`,
  `/DSourceDir=${output}`,
  `/DOutputDir=${distDir}`,
  path.join(import.meta.dirname, 'OneFiler.iss'),
], {stdio: 'inherit'});
if (!existsSync(installer)) throw new Error('Expected installer output not produced: ' + installer);
const installerChecksum = await writeSha256(installer);

console.log(JSON.stringify({version, directory: output, archive, checksum, installer, installerChecksum}));
