import {cp, mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const [appDist, output, ...extra] = process.argv.slice(2);
if (!appDist || !output || extra.length) {
    throw new Error('Usage: stage-release.mjs <built-app-directory> <output-directory>');
}

const appIndex = join(appDist, 'index.html');
const appIndexStat = await stat(appIndex);
if (!appIndexStat.isFile() || appIndexStat.size === 0) {
    throw new Error(`Missing or empty browser app entry: ${appIndex}`);
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), 'public');
const availability = /<p id="app-availability">[^<]*<\/p>/g;
const landing = await readFile(join(publicDir, 'index.html'), 'utf8');
if (Array.from(landing.matchAll(availability)).length !== 1) {
    throw new Error('Landing page must contain exactly one app availability slot');
}

await mkdir(output, {recursive: true});
const stagedApp = join(output, 'app');
await mkdir(stagedApp);
await cp(publicDir, output, {recursive: true, dereference: true});
await cp(appDist, stagedApp, {recursive: true, dereference: true});
await writeFile(join(output, 'index.html'), landing.replace(
    availability,
    '<a class="cta" href="/app/">Open Filer <span aria-hidden="true">→</span></a>'
));
