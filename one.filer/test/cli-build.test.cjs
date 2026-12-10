const assert = require('node:assert/strict');
const {mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const test = require('node:test');

/** Exercise the built executable with only the OS mount dependency replaced. */
test('CommonJS CLI preserves commands and shares the initialized ONE platform', function () {
    const temporary = mkdtempSync(path.join(tmpdir(), 'filer-cli-build-'));
    try {
        const preload = path.join(temporary, 'native.cjs');
        writeFileSync(preload, `
            const Module = require('node:module');
            const original = Module._load;
            Module._load = function load(name, ...args) {
                if (name === 'fuse-native') return {};
                if (name.startsWith('@refinio/one.core')) throw new Error('Unbundled ONE core: ' + name);
                return original.call(this, name, ...args);
            };
        `);
        const executable = path.join(__dirname, '../lib/index.js');
        /** Keep each CLI invocation bounded and independent of the checkout working directory. */
        function run(args) {
            const result = spawnSync(process.execPath, ['--require', preload, executable, ...args], {
                cwd: temporary, timeout: 30000, encoding: 'utf8'
            });
            assert.ifError(result.error);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            return result.stdout;
        }
        const help = run(['--help']);
        for (const command of ['configure', 'delete', 'init', 'start', 'write-default-config']) {
            assert.ok(help.includes(command), command);
        }
        const {version} = JSON.parse(readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
        assert.equal(run(['--version']).trim(), version);
        if (process.platform !== 'win32') {
            const bin = spawnSync(executable, ['--version'], {
                cwd: temporary, timeout: 30000, encoding: 'utf8',
                env: {...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}`}
            });
            assert.ifError(bin.error);
            assert.equal(bin.status, 0, bin.stderr);
            assert.equal(bin.stdout.trim(), version);
        }
        assert.match(run(['start', '--help']), /--secret/);
        const configuration = path.join(temporary, 'config.json');
        run(['write-default-config', configuration]);
        assert.equal(typeof JSON.parse(readFileSync(configuration, 'utf8')).directory, 'string');

        // This traverses real crypto, settings and storage code. Duplicate platform
        // singletons would fail with an uninitialized backend during instance creation.
        const storage = path.join(temporary, 'storage');
        const args = ['init', '-s', 'filer-build-test-password', '-d', storage,
            '-p', 'build@filer.test', '-n', 'CLI build test'];
        assert.match(run(args), /Replicant instance created/);
        const repeated = spawnSync(process.execPath, ['--require', preload, executable, ...args], {
            cwd: temporary, timeout: 30000, encoding: 'utf8'
        });
        assert.ifError(repeated.error);
        assert.equal(repeated.status, 1);
        assert.match(repeated.stdout, /instance already exists/);
    } finally {
        rmSync(temporary, {recursive: true, force: true});
    }
});
