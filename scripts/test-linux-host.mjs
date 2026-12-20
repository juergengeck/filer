import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IFSFuse3Provider} from '../one.fuse3/IFSFuse3Provider.js';
import {NativeFilerMount} from '../../one/packages/filer.runtime/dist/filer/NativeFilerMount.js';

/** Minimal in-process Fuse stand-in that exposes mounted FUSE3 callbacks for testing. */
class FakeFuse {
    constructor(mountPath, operations, options) {
        this.mountPath = mountPath;
        this.operations = operations;
        this.options = options;
        this.mounted = false;
        this.invalidated = [];
        FakeFuse.lastInstance = this;
    }
    mount(cb) { this.mounted = true; cb(null); }
    unmount(cb) { this.mounted = false; cb(null); }
    isMounted() { return this.mounted; }
    async invalidate(container) { this.invalidated.push(container); }
}

function invoke(fn, ...args) {
    return new Promise((resolve, reject) => {
        fn(...args, (err, value) => {
            if (err) reject(err);
            else resolve(value);
        });
    });
}

test('IFSFuse3Provider satisfies NativeFilerMount with bounded reads, staged writes, and refresh invalidation', async () => {
    const imported = [];
    const files = new Map([['/Files/readme.txt', Buffer.from('Canonical Linux FUSE3 content')]]);
    const dirs = new Set(['/', '/Files']);
    let publishedListener;
    let modelListener;

    const fakeFs = {
        async stat(target) {
            if (dirs.has(target)) return {mode: 0o40755, size: 0, canAddChildren: target === '/Files'};
            if (files.has(target)) return {mode: 0o100444, size: files.get(target).length};
            throw Object.assign(new Error('ENOENT'), {code: -2});
        },
        async readDir(target) {
            if (target === '/') return {children: ['Files']};
            if (target === '/Files') {
                return {children: [...files.keys()].filter(k => k.startsWith('/Files/')).map(k => k.slice('/Files/'.length))};
            }
            throw Object.assign(new Error('ENOENT'), {code: -2});
        },
        async readFileInChunks(target, length, position) {
            const buf = files.get(target);
            if (!buf) throw Object.assign(new Error('ENOENT'), {code: -2});
            const slice = buf.subarray(position, position + length);
            return {content: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength)};
        },
        async createDir(target) { dirs.add(target); },
        async unlink(target) { files.delete(target); return 0; },
        async rmdir(target) { dirs.delete(target); return 0; },
        async rename(src, dest) { files.set(dest, files.get(src)); files.delete(src); return 0; },
    };

    const runtime = {
        onPublishedFilesChanged(listener) {
            publishedListener = listener;
            return () => { publishedListener = undefined; };
        },
        getModelWeightsPlan() {
            return {
                onProjectionChanged: {
                    addListener(listener) {
                        modelListener = listener;
                        return () => { modelListener = undefined; };
                    },
                },
            };
        },
    };

    const errors = [];
    let provider;
    const mount = new NativeFilerMount(
        runtime,
        fakeFs,
        options => {
            provider = new IFSFuse3Provider({
                ...options,
                Fuse: FakeFuse,
                importLocal: async (target, local, directory) => {
                    imported.push({target, directory, content: directory ? '' : await readFile(local, 'utf8')});
                    if (directory) dirs.add(target);
                    else files.set(target, await readFile(local));
                },
            });
            return provider;
        },
        error => errors.push(error),
    );

    await mount.start('/tmp/fake-linux-mount');
    const ops = FakeFuse.lastInstance.operations;

    const entries = await invoke(ops.readdir, '/Files');
    assert.deepEqual(entries, ['.', '..', 'readme.txt']);

    const readBuf = Buffer.alloc(64);
    const bytesRead = await invoke(ops.read, '/Files/readme.txt', 0, readBuf, 64, 0);
    assert.equal(readBuf.subarray(0, bytesRead).toString('utf8'), 'Canonical Linux FUSE3 content');

    const fd = await invoke(ops.create, '/Files/new.txt', 0o100644);
    const written = await invoke(ops.write, '/Files/new.txt', fd, Buffer.from('hello linux'), 11, 0);
    assert.equal(written, 11);
    await invoke(ops.flush, '/Files/new.txt', fd);
    await invoke(ops.release, '/Files/new.txt', fd);
    assert.equal(imported.length, 1);
    assert.equal(imported[0].target, '/Files/new.txt');
    assert.equal(imported[0].content, 'hello linux');

    publishedListener(['/Files']);
    modelListener({containers: ['workingSet']});
    await new Promise(resolve => setImmediate(resolve));
    await mount.stop();

    assert.equal(errors.length, 0);
    assert.ok(FakeFuse.lastInstance.invalidated.includes('/Files'));
    assert.ok(FakeFuse.lastInstance.invalidated.includes('/ONE/System/models'));
    assert.equal(provider.isRunning(), false);
});
