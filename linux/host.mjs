import {Console} from 'node:console';
import {IFSFuse3Provider} from '../one.fuse3/IFSFuse3Provider.js';

// Keep stdout exclusively for the authenticated private stdio JSON-RPC protocol.
globalThis.console = new Console({stdout: process.stderr, stderr: process.stderr});
const {runFilerGlueHost} = await import('@refinio/filer.runtime/host');
await runFilerGlueHost(
    process.argv.includes('--glue-enroll')
        ? {}
        : {providerFactory: options => new IFSFuse3Provider(options)},
);
