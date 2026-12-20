/**
 * IFSFuse3Provider - Bridges ONE.models IFileSystem to FUSE3 and NativeFilerMount.
 *
 * Implements the shared `NativeProvider` contract (`start`, `stop`, `refresh`,
 * `'operationError'` events) used by `@refinio/filer.runtime`'s `NativeFilerMount`
 * so Linux exposes the exact same canonical FilerGlueRuntime namespace as macOS and Windows.
 */

import {EventEmitter} from 'node:events';
import {mkdtemp, open as openFs, rm, stat as statFs, unlink as unlinkFs} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {filerReadBudget, FILER_READ_CHUNK_SIZE} from '@refinio/filer.core/reads';

const DEFAULT_ERRNO = {
    EPERM: -1,
    ENOENT: -2,
    EIO: -5,
    EACCES: -13,
    EEXIST: -17,
    ENOTDIR: -20,
    EISDIR: -21,
    EINVAL: -22,
    ENOSPC: -28,
    EROFS: -30,
    ENOTEMPTY: -39,
};

function mapErrno(error, errno, fallback = errno.EIO) {
    const code = error && typeof error === 'object' ? error.code : undefined;
    if (typeof code === 'number' && code < 0) return code;
    if (code === 'ENOENT') return errno.ENOENT;
    if (code === 'EEXIST') return errno.EEXIST;
    if (code === 'ENOTEMPTY') return errno.ENOTEMPTY;
    if (code === 'EROFS') return errno.EROFS;
    if (code === 'EISDIR') return errno.EISDIR;
    if (code === 'ENOTDIR') return errno.ENOTDIR;
    if (code === 'EACCES') return errno.EACCES;
    if (code === 'EPERM') return errno.EPERM;
    if (code === 'EINVAL') return errno.EINVAL;
    return fallback;
}

class IFSFuse3Provider extends EventEmitter {
    constructor(options) {
        super();
        if (!options?.fileSystem) {
            throw new Error('fileSystem is required');
        }
        if (!options?.virtualRoot) {
            throw new Error('virtualRoot (mount point) is required');
        }

        this.fileSystem = options.fileSystem;
        this.virtualRoot = options.virtualRoot;
        this.importLocal = options.importLocal;
        this.debug = Boolean(options.debug);
        this.FuseClass = options.Fuse ?? null;
        this.errno = {...DEFAULT_ERRNO, ...(options.errno ?? {})};
        this.fuse = null;
        this.running = false;
        this.stagingDir = null;
        this.nextFd = 1;
        this.openWrites = new Map();
        this.refreshedContainers = [];

        this.log('IFSFuse3Provider created');
    }

    async _resolveFuseModule() {
        if (this.FuseClass) return this.FuseClass;
        const mod = await import('./index.js');
        this.FuseClass = mod.default;
        for (const key of Object.keys(DEFAULT_ERRNO)) {
            if (typeof mod[key] === 'number') this.errno[key] = mod[key];
        }
        return this.FuseClass;
    }

    /** Start the FUSE3 provider (mount filesystem). */
    async start(mountPoint) {
        if (this.running) {
            throw new Error('Already running');
        }

        const Fuse = await this._resolveFuseModule();
        const actualMountPoint = mountPoint || this.virtualRoot;
        this.stagingDir = await mkdtemp(path.join(os.tmpdir(), 'one-fuse3-stage-'));
        this.log('Starting FUSE3 mount at', actualMountPoint);

        const operations = {
            getattr: this._getattr.bind(this),
            readdir: this._readdir.bind(this),
            open: this._open.bind(this),
            read: this._read.bind(this),
            create: this._create.bind(this),
            write: this._write.bind(this),
            truncate: this._truncate.bind(this),
            flush: this._flush.bind(this),
            release: this._release.bind(this),
            mkdir: this._mkdir.bind(this),
            unlink: this._unlink.bind(this),
            rmdir: this._rmdir.bind(this),
            rename: this._rename.bind(this),
        };

        this.fuse = new Fuse(actualMountPoint, operations, {
            debug: this.debug,
            force: true,
            mkdir: true,
        });

        await new Promise((resolve, reject) => {
            this.fuse.mount((err) => {
                if (err) {
                    reject(err);
                } else {
                    this.running = true;
                    resolve();
                }
            });
        });
    }

    /** Stop the FUSE3 provider (unmount filesystem and clean staged writes). */
    async stop() {
        for (const entry of this.openWrites.values()) {
            await entry.handle?.close().catch(() => {});
        }
        this.openWrites.clear();
        if (this.stagingDir) {
            const dir = this.stagingDir;
            this.stagingDir = null;
            await rm(dir, {recursive: true, force: true}).catch(() => {});
        }

        if (!this.running || !this.fuse) {
            return;
        }

        this.log('Stopping FUSE3 mount');
        const fuse = this.fuse;
        this.fuse = null;
        this.running = false;
        await new Promise((resolve) => {
            fuse.unmount(() => resolve());
        });
    }

    /**
     * Reconcile changed containers from NativeFilerMount.
     * FUSE3 serves live getattr/readdir calls directly from IFileSystem; if the
     * kernel bridge supports entry/inode invalidation, forward container paths.
     */
    async refresh(containers = []) {
        if (!this.running) return;
        this.refreshedContainers.push(...containers);
        if (typeof this.fuse?.invalidate === 'function') {
            for (const container of containers) {
                await this.fuse.invalidate(container);
            }
        }
    }

    isRunning() {
        return Boolean(this.running && this.fuse && this.fuse.isMounted());
    }

    _reportError(operation, targetPath, error) {
        this.emit('operationError', {operation, path: targetPath, error});
    }

    _getattr(filePath, callback) {
        (async () => {
            try {
                const staged = this._findStagedByPath(filePath);
                if (staged) {
                    const info = await statFs(staged.tempPath);
                    callback(null, {
                        mode: 0o100644,
                        uid: process.getuid ? process.getuid() : 1000,
                        gid: process.getgid ? process.getgid() : 1000,
                        size: info.size,
                        atime: info.atime,
                        mtime: info.mtime,
                        ctime: info.ctime,
                    });
                    return;
                }
                const stats = await this.fileSystem.stat(filePath);
                callback(null, {
                    mode: stats.mode,
                    uid: process.getuid ? process.getuid() : 1000,
                    gid: process.getgid ? process.getgid() : 1000,
                    size: stats.size || 0,
                    atime: stats.atime || new Date(),
                    mtime: stats.mtime || new Date(),
                    ctime: stats.ctime || new Date(),
                });
            } catch (error) {
                callback(mapErrno(error, this.errno, this.errno.ENOENT));
            }
        })();
    }

    _readdir(dirPath, callback) {
        (async () => {
            try {
                const result = await this.fileSystem.readDir(dirPath);
                const children = result.children || [];
                callback(null, ['.', '..', ...children]);
            } catch (error) {
                callback(mapErrno(error, this.errno, this.errno.ENOENT), []);
            }
        })();
    }

    _open(filePath, _flags, callback) {
        const existing = this._findStagedByPath(filePath);
        callback(null, existing ? existing.fd : 0);
    }

    _read(filePath, _fd, buffer, length, offset, callback) {
        (async () => {
            try {
                let bytesToRead = 0;
                while (bytesToRead < length) {
                    const chunkLength = Math.min(length - bytesToRead, FILER_READ_CHUNK_SIZE);
                    const count = await filerReadBudget.consume(
                        this.fileSystem,
                        filePath,
                        offset + bytesToRead,
                        chunkLength,
                        bytes => {
                            buffer.set(bytes, bytesToRead);
                            return bytes.byteLength;
                        },
                    );
                    bytesToRead += count;
                    if (count < chunkLength) break;
                }
                callback(null, bytesToRead);
            } catch (error) {
                this._reportError('read', filePath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _findStagedByPath(filePath) {
        for (const entry of this.openWrites.values()) {
            if (entry.filePath === filePath) return entry;
        }
        return undefined;
    }

    _create(filePath, _mode, callback) {
        (async () => {
            try {
                const parent = path.posix.dirname(filePath);
                const parentStat = await this.fileSystem.stat(parent);
                if (parentStat.canAddChildren === false) {
                    callback(this.errno.EROFS);
                    return;
                }
                const fd = this.nextFd++;
                const tempPath = path.join(this.stagingDir, `stage-${fd}`);
                const handle = await openFs(tempPath, 'w+');
                this.openWrites.set(fd, {fd, filePath, tempPath, handle, committed: false});
                callback(null, fd);
            } catch (error) {
                this._reportError('create', filePath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _write(filePath, fd, buffer, length, position, callback) {
        (async () => {
            try {
                const entry = this.openWrites.get(fd) ?? this._findStagedByPath(filePath);
                if (!entry) {
                    if (typeof this.fileSystem.writeFile === 'function') {
                        await this.fileSystem.writeFile(filePath, buffer.subarray(0, length), {offset: position});
                        callback(null, length);
                        return;
                    }
                    callback(this.errno.EROFS);
                    return;
                }
                const {bytesWritten} = await entry.handle.write(buffer, 0, length, position);
                callback(null, bytesWritten);
            } catch (error) {
                this._reportError('write', filePath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _truncate(filePath, size, callback) {
        (async () => {
            try {
                const entry = this._findStagedByPath(filePath);
                if (entry) {
                    await entry.handle.truncate(size);
                    callback(null);
                    return;
                }
                callback(this.errno.EROFS);
            } catch (error) {
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    async _commitStaged(entry) {
        if (!entry || entry.committed) return;
        entry.committed = true;
        await entry.handle.close();
        entry.handle = null;
        try {
            if (typeof this.importLocal === 'function') {
                await this.importLocal(entry.filePath, entry.tempPath, false);
            } else if (typeof this.fileSystem.writeFile === 'function') {
                const {readFile} = await import('node:fs/promises');
                await this.fileSystem.writeFile(entry.filePath, await readFile(entry.tempPath));
            } else {
                throw Object.assign(new Error('No write handler configured'), {code: this.errno.EROFS});
            }
        } finally {
            await unlinkFs(entry.tempPath).catch(() => {});
        }
    }

    _flush(filePath, fd, callback) {
        (async () => {
            const entry = this.openWrites.get(fd);
            if (!entry) {
                callback(null);
                return;
            }
            try {
                await this._commitStaged(entry);
                callback(null);
            } catch (error) {
                this._reportError('flush', filePath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _release(filePath, fd, callback) {
        (async () => {
            const entry = this.openWrites.get(fd);
            if (!entry) {
                callback(null);
                return;
            }
            this.openWrites.delete(fd);
            try {
                await this._commitStaged(entry);
                callback(null);
            } catch (error) {
                this._reportError('release', filePath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _mkdir(dirPath, mode, callback) {
        (async () => {
            try {
                if (typeof this.importLocal === 'function') {
                    await this.importLocal(dirPath, '', true);
                } else {
                    await this.fileSystem.createDir(dirPath, mode || 0o40755);
                }
                callback(null);
            } catch (error) {
                this._reportError('mkdir', dirPath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _unlink(filePath, callback) {
        (async () => {
            try {
                const code = await this.fileSystem.unlink(filePath);
                callback(code ? code : null);
            } catch (error) {
                this._reportError('unlink', filePath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _rmdir(dirPath, callback) {
        (async () => {
            try {
                const code = await this.fileSystem.rmdir(dirPath);
                callback(code ? code : null);
            } catch (error) {
                this._reportError('rmdir', dirPath, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    _rename(src, dest, callback) {
        (async () => {
            try {
                const code = await this.fileSystem.rename(src, dest);
                callback(code ? code : null);
            } catch (error) {
                this._reportError('rename', src, error);
                callback(mapErrno(error, this.errno, this.errno.EIO));
            }
        })();
    }

    log(...args) {
        if (this.debug) {
            console.error('[IFSFuse3Provider]', ...args);
        }
    }
}

export {IFSFuse3Provider};
