import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile, access} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import CommunicationServer from '../../one/packages/one.models/lib/misc/ConnectionEstablishment/communicationServer/CommunicationServer.js';

if (process.platform !== 'win32' || process.argv.length !== 3) {
    throw new Error('Usage: node scripts/test-windows-installer.mjs <path-to-OneFiler-setup.exe>');
}
const installer = path.resolve(process.argv[2]);
const temporary = await mkdtemp(path.join(tmpdir(), 'Filer installer test '));
const installed = path.join(temporary, 'Installed Filer');
const profile = path.join(temporary, 'Protected profile');
const server = new CommunicationServer();

async function run(command, args, input = '') {
    const env = {...process.env};
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    delete env.PSModulePath;
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {cwd: temporary, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env});
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', bytes => { stdout += bytes; });
        child.stderr.on('data', bytes => { stderr += bytes; });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve(stdout) : reject(new Error(`Command failed (${code}): ${command} ${args.join(' ')}\n${stderr}`)));
        child.stdin.end(input);
    });
}

async function waitForRemoval(filePath, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            await access(filePath);
        } catch (error) {
            if (error.code === 'ENOENT') return;
            throw error;
        }
        if (Date.now() > deadline) throw new Error(`File still exists after uninstall: ${filePath}`);
        await new Promise(resolve => setTimeout(resolve, 250));
    }
}

try {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    await server.start('127.0.0.1', port);

    // Silent per-user install without touching Start Menu or Startup shortcuts.
    await run(installer, [
        '/VERYSILENT',
        '/SUPPRESSMSGBOXES',
        '/NORESTART',
        '/NOICONS',
        `/DIR=${installed}`,
    ]);

    const executable = path.join(installed, 'Filer.exe');
    const uninstaller = path.join(installed, 'unins000.exe');
    await access(executable);
    await access(uninstaller);

    const secret = randomBytes(32).toString('hex');
    const config = {
        email: 'installer@filer.test',
        name: 'Installed OneFiler',
        secret,
        directory: path.join(profile, 'storage'),
        mountPoint: path.join(temporary, 'Mounted files'),
        commServerUrl: `ws://127.0.0.1:${port}`,
        inviteUrlPrefix: 'https://refinio.one/invite',
    };
    await run(executable, ['--configure-stdin', profile], JSON.stringify(config) + '\n');
    const protectedBytes = await readFile(path.join(profile, 'profile.dat'));
    assert.equal(protectedBytes.includes(Buffer.from(secret)), false);

    for (let attempt = 0; attempt < 2; attempt++) {
        const result = JSON.parse((await run(executable, ['--smoke', profile])).trim());
        assert.equal(result.ready, true);
        assert.equal(result.devices, 1);
        for (const name of ['Bilder', 'Chats', 'Files', 'ONE']) {
            assert.ok(result.root.children.includes(name));
        }
    }

    const keep = path.join(installed, 'user-note.txt');
    await writeFile(keep, 'Preserve unlisted files');

    // Silent uninstall via Inno Setup uninstaller; verify app files removed and user data kept.
    await run(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);
    await waitForRemoval(executable);
    assert.equal(await readFile(keep, 'utf8'), 'Preserve unlisted files');
    assert.deepEqual(await readFile(path.join(profile, 'profile.dat')), protectedBytes);
    console.log('PASS: OneFiler Windows setup.exe silent install, DPAPI credentials, Devices, native browsing, restart, and safe uninstall');
} finally {
    await server.stop();
    await rm(temporary, {recursive: true, force: true});
}
