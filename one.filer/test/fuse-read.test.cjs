const assert = require('node:assert/strict');
const {readFileSync, realpathSync} = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {transformSync} = require('@babel/core');

const native = {EPERM: -1, ENOENT: -2, EIO: -5, EACCES: -13, EEXIST: -17,
    ENOTDIR: -20, EISDIR: -21, EINVAL: -22, ENOSPC: -28, EROFS: -30,
    EBUSY: -16, ENOTEMPTY: -39};

/** Load the real TypeScript adapter while isolating native mounting and storage setup. */
function loadSource(filename, dependencies) {
    const {code} = transformSync(readFileSync(filename, 'utf8'), {
        filename, babelrc: false, configFile: false,
        presets: [require.resolve('@babel/preset-typescript')],
        plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')]
    });
    const result = {exports: {}};
    const execute = vm.runInThisContext(`(function(require, module, exports) {${code}\n})`, {filename});
    execute(function requireDependency(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw new Error('Unexpected test dependency: ' + name);
    }, result, result.exports);
    return result.exports;
}

const models = realpathSync(path.join(__dirname, '../node_modules/@refinio/one.models'));
const errors = loadSource(path.join(models, 'src/fileSystems/FileSystemErrors.ts'), {});
const helper = loadSource(path.join(__dirname, '../src/misc/fuseHelper.ts'), {
    '@refinio/one.models/lib/fileSystems/FileSystemErrors': errors,
    '@refinio/one.core/lib/errors': {createError: function createError(code) { return new Error(code); }},
    '@refinio/one.core/lib/logger': {COLOR: {}},
    '../fuse/native-fuse3.js': native
});
const {default: Adapter} = loadSource(path.join(__dirname, '../src/filer/FuseApiToIFileSystemAdapter.ts'), {
    path,
    '../fuse/native-fuse3.js': {Fuse: native},
    '@refinio/one.models/lib/misc/OEvent': {OEvent: class OEvent {}},
    '@refinio/one.models/lib/fileSystems/FileSystemErrors': errors,
    '@refinio/one.core/lib/errors': {},
    '../misc/fuseHelper': helper,
    './FuseTemporaryFilesManager': {default: class TemporaryFilesManager {}, __esModule: true}
});

/** Wait one event-loop turn so a missing completion fails without a polling timer. */
async function read(fileSystem, length = 4, position = 3) {
    const buffer = Buffer.alloc(length + 4, 0xff);
    const replies = [];
    const adapter = new Adapter({supportsChunkedReading: function () { return true; }, ...fileSystem}, '/unused');
    adapter.fuseRead('/file', 10, buffer, length, position, function callback(...args) {
        replies.push(args);
    });
    await new Promise(setImmediate);
    assert.equal(replies.length, 1, 'every read completes exactly once');
    return {buffer, reply: replies[0]};
}

test('unsupported or vanished owner paths complete with an I/O error', async function () {
    for (const code of ['FSE-CHUNK-R', 'FSE-FSMAP']) {
        const {reply} = await read({
            readFileInChunks: async function readFileInChunks() {
                throw Object.assign(new Error('Owner rejected the read'), {code});
            }
        });
        assert.deepEqual(reply, [-5, 0]);
    }
});

test('whole-file-only owners serve offset ranges and EOF without calling chunk reads', async function () {
    const owner = {
        supportsChunkedReading: function supportsChunkedReading(name) {
            assert.equal(name, '/file');
            return false;
        },
        readFile: async function readFile(name) {
            assert.equal(name, '/file');
            return {content: Uint8Array.from([1, 2, 3, 4, 5, 6]).buffer};
        },
        readFileInChunks: function readFileInChunks() { assert.fail('Unsupported chunk operation called'); }
    };
    const range = await read(owner, 4, 3);
    assert.deepEqual(range.reply, [0, 3]);
    assert.deepEqual([...range.buffer], [4, 5, 6, 255, 255, 255, 255, 255]);
    const eof = await read(owner, 4, 8);
    assert.deepEqual(eof.reply, [0, 0]);
    assert.deepEqual([...eof.buffer], Array(8).fill(255));
    const failure = await read({...owner, readFile: function () {
        throw Object.assign(new Error('Missing whole file'), {code: 'FSE-ENOENT'});
    }});
    assert.deepEqual(failure.reply, [-2, 0]);
});

/** Load installed fuse-native JS, replacing only native loading/mount setup. */
function nativeBoundary() {
    const filename = require.resolve('fuse-native');
    const nativeRequire = createRequire(filename);
    const signals = [];
    const binding = {op_read: 0, op_write: 1};
    for (const operation of ['read', 'write']) {
        binding['fuse_native_signal_' + operation] = function signal(thread, result, unusedCount, arrayBuffer) {
            // Installed C's FUSE_METHOD reads argv[1] as res, sets l->res,
            // then returns l->res to FUSE; the second JS count is unused.
            signals.push({operation, result, arrayBuffer});
        };
    }
    const cSource = readFileSync(path.join(path.dirname(filename), 'fuse-native.c'), 'utf8');
    assert.match(cSource, /NAPI_ARGV_INT32\(res, 1\);[\s\S]*?l->res = res;/);
    assert.match(cSource, /return l->res;/);
    const module = {exports: {}};
    const execute = vm.runInThisContext(`(function(require, module, exports, __dirname) {${readFileSync(filename, 'utf8')}\n})`, {filename});
    execute(function requireDependency(name) {
        if (name === 'node-gyp-build') return function () { return binding; };
        if (name === 'fuse-shared-library') return {};
        return nativeRequire(name);
    }, module, module.exports, path.dirname(filename));
    const {Fuse} = loadSource(path.join(__dirname, '../src/fuse/native-fuse3.ts'), {
        events: require('node:events'),
        'fuse-native': module.exports
    });
    return {Fuse, binding, signals};
}

test('installed fuse-native receives signed read/write byte counts at its native signal ABI', async function () {
    const {Fuse, binding, signals} = nativeBoundary();
    const adapter = new Adapter({
        supportsChunkedReading: function () { return true; },
        readFileInChunks: async function () { return {content: Uint8Array.from([1, 2, 3]).buffer}; }
    }, '/unused');
    adapter.tmpFilesMgr.writeToTemporaryFile = async function (name, buffer, length, position) {
        assert.deepEqual([name, length, position], ['/file', 4, 3]);
        return 2;
    };
    const operations = {read: adapter.fuseRead.bind(adapter), write: adapter.fuseWrite.bind(adapter)};
    const fuse = new Fuse('/unused', operations, {timeout: false});
    const buffer = Buffer.alloc(4);
    for (const operation of ['read', 'write']) {
        fuse.realFuse._handlers[binding['op_' + operation]]({}, binding['op_' + operation], '/file', 10, buffer, 4, 3, 0);
    }
    await new Promise(setImmediate);
    assert.deepEqual(signals.map(signal => [signal.operation, signal.result]).sort(), [['read', 3], ['write', 2]]);
    assert.ok(signals.every(signal => signal.arrayBuffer === buffer.buffer));
    assert.equal(fuse.operations, operations, 'Caller-facing operations retain their original contract');

    signals.length = 0;
    adapter.fs.readFileInChunks = async function () { return {content: new ArrayBuffer(0)}; };
    adapter.tmpFilesMgr.writeToTemporaryFile = async function () {
        throw Object.assign(new Error('No write target'), {code: 'FSE-ENOENT'});
    };
    fuse.realFuse._handlers[binding.op_read]({}, binding.op_read, '/file', 10, buffer, 4, 3, 0);
    fuse.realFuse._handlers[binding.op_write]({}, binding.op_write, '/file', 10, buffer, 4, 3, 0);
    await new Promise(setImmediate);
    assert.deepEqual(signals.map(signal => [signal.operation, signal.result]).sort(), [['read', 0], ['write', -2]]);

    signals.length = 0;
    adapter.fs.readFileInChunks = async function () { throw new Error('Owner read failed'); };
    adapter.tmpFilesMgr.writeToTemporaryFile = async function () { return 0; };
    fuse.realFuse._handlers[binding.op_read]({}, binding.op_read, '/file', 10, buffer, 4, 3, 0);
    fuse.realFuse._handlers[binding.op_write]({}, binding.op_write, '/file', 10, buffer, 4, 3, 0);
    await new Promise(setImmediate);
    assert.deepEqual(signals.map(signal => [signal.operation, signal.result]).sort(), [['read', -5], ['write', 0]]);
});

test('synchronous owner failures and rejected reads report failure', async function () {
    const lostOwner = await read({supportsChunkedReading: function supportsChunkedReading() {
        throw Object.assign(new Error('Owner vanished'), {code: 'FSE-FSMAP'});
    }});
    assert.deepEqual(lostOwner.reply, [-5, 0]);
    const missing = await read({readFileInChunks: function readFileInChunks() {
        throw Object.assign(new Error('FSE-ENOENT: Missing'), {code: 'FSE-ENOENT'});
    }});
    assert.deepEqual(missing.reply, [-2, 0]);
    const unknown = await read({readFileInChunks: async function readFileInChunks() {
        throw new Error('Owner read failed');
    }});
    assert.deepEqual(unknown.reply, [-5, 0]);
});

test('range reads copy only the requested bytes and report the copied count', async function () {
    const {buffer, reply} = await read({readFileInChunks: async function readFileInChunks(name, length, position) {
        assert.deepEqual([name, length, position], ['/file', 4, 3]);
        return {content: Uint8Array.from([1, 2, 3, 4, 5, 6]).buffer};
    }});
    assert.deepEqual(reply, [0, 4]);
    assert.deepEqual([...buffer], [1, 2, 3, 4, 255, 255, 255, 255]);
    const eof = await read({readFileInChunks: async function readFileInChunks() {
        return {content: new ArrayBuffer(0)};
    }});
    assert.deepEqual(eof.reply, [0, 0]);
});

test('internal and unknown owner errors never translate to success', function () {
    assert.equal(helper.handleError(new Error('FSE-CHUNK-R: Unsupported')), -5);
    assert.equal(helper.handleError(Object.assign(new Error('Unsupported'), {code: 'FSE-CHUNK-R'})), -5);
    assert.equal(helper.handleError(new Error('Unknown failure')), -5);
    assert.equal(helper.handleError(Object.assign(new Error('Missing'), {code: 'FSE-ENOENT'})), -2);
});
