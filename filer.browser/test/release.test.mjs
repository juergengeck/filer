import assert from 'node:assert/strict';
import {copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const site = dirname(dirname(fileURLToPath(import.meta.url)));

/** Create disposable app and release directories without deployment tooling. */
function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'filer-browser-release-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    const app = join(root, 'dist');
    mkdirSync(app);
    return {root, app, output: join(root, 'release')};
}

test('landing reports availability when served without the app', () => {
    const landing = readFileSync(join(site, 'public/index.html'), 'utf8');
    assert.match(landing, /browser app is not yet available here/);
    assert.doesNotMatch(landing, /href="\/app\/"|Open Filer/);
});

test('combined release stages the validated app and enables its landing CTA', t => {
    const {app, output} = fixture(t);
    const appHtml = '<!doctype html><script type="module" src="/app/assets/app.js"></script>';
    writeFileSync(join(app, 'index.html'), appHtml);
    mkdirSync(join(app, 'assets'));
    writeFileSync(join(app, 'assets/app.js'), 'console.log("fixture");');
    const result = spawnSync(process.execPath, [join(site, 'stage-release.mjs'), app, output], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const landing = readFileSync(join(output, 'index.html'), 'utf8');
    assert.match(landing, /href="\/app\/">Open Filer/);
    assert.doesNotMatch(landing, /id="app-availability"/);
    assert.equal(readFileSync(join(output, 'app/index.html'), 'utf8'), appHtml);
    assert.equal(readFileSync(join(output, 'app/assets/app.js'), 'utf8'), 'console.log("fixture");');
    assert.ok(readFileSync(join(output, '404.html')).length);
    assert.ok(readFileSync(join(output, 'olive.svg')).length);
    assert.equal(lstatSync(join(output, 'olive.svg')).isSymbolicLink(), false);
    const favicon = readFileSync(join(output, 'favicon.svg'), 'utf8');
    assert.match(favicon, /#506b37/);
    assert.match(favicon, /#bdd59f/);
    assert.match(landing, /href="\/favicon\.svg"/);
    assert.match(landing, /href="https:\/\/refinio\.one\/downloads#desktop-release-filer"/);
    assert.doesNotMatch(readFileSync(join(site, 'public/index.html'), 'utf8'), /href="\/app\/"/);
});

test('staging refuses missing or empty app entries before writing a release', t => {
    const {app, output} = fixture(t);
    for (const emptyIndex of [false, true]) {
        if (emptyIndex) writeFileSync(join(app, 'index.html'), '');
        const result = spawnSync(process.execPath, [join(site, 'stage-release.mjs'), app, output], {encoding: 'utf8'});
        assert.notEqual(result.status, 0);
        assert.equal(existsSync(output), false);
    }
});

test('deployment retains its missing-source guard before build or deployment', t => {
    const {root} = fixture(t);
    const copiedSite = join(root, 'filer/filer.browser');
    mkdirSync(copiedSite, {recursive: true});
    copyFileSync(join(site, 'deploy.sh'), join(copiedSite, 'deploy.sh'));
    const result = spawnSync('bash', [join(copiedSite, 'deploy.sh')], {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing browser app package:/);
});
