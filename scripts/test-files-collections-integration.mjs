import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdir, mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import CommunicationServer from '../../one/packages/one.models/lib/misc/ConnectionEstablishment/communicationServer/CommunicationServer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const native = process.argv.includes('--native');
if (native && process.platform !== 'win32') throw new Error('Native collections test requires Windows');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'filer-files-collections-'));
const workers = [];
const server = new CommunicationServer();
const traceOrigin = process.hrtime.bigint();
const workerNode = process.env.FILER_TEST_NODE ?? process.execPath;
const workerExecArgv = process.env.FILER_TEST_NODE_ARGS === undefined
  ? process.execArgv
  : JSON.parse(process.env.FILER_TEST_NODE_ARGS);
if (!Array.isArray(workerExecArgv) || !workerExecArgv.every(value => typeof value === 'string')) {
  throw new Error('FILER_TEST_NODE_ARGS must be a JSON array of Node arguments');
}

/** Timestamp one cross-process observation on the driver's monotonic clock. */
function tracePoint() {
  return {at: new Date().toISOString(), elapsedMs: Number(process.hrtime.bigint() - traceOrigin) / 1e6};
}

/** Compute a duration between two driver trace points. */
function traceDuration(start, end) { return end.elapsedMs - start.elapsedMs; }

/** Emit machine-readable evidence without coupling the test to a report writer. */
function trace(name, evidence) { console.log(`TRACE ${name} ${JSON.stringify(evidence)}`); }

/** Wait on an owning process event, with a deadline solely to fail a stuck test. */
function waitMessage(child, predicate, description = predicate.toString()) {
  const pending = new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Files/collections integration event deadline exceeded: ${description}`)), 90000);
    function finish(error, value) {
      clearTimeout(timer); child.off('message', receive); child.off('exit', exited);
      error ? reject(error) : resolve(value);
    }
    function receive(message) { if (predicate(message)) finish(null, message); }
    function exited(code, signal) { finish(new Error(`Files/collections worker exited: ${signal ?? code}`)); }
    child.on('message', receive); child.once('exit', exited);
  });
  // A command can fail before its caller awaits an event. Preserve that failure during worker cleanup.
  void pending.catch(() => {});
  return pending;
}

/** Allocate a disposable loopback port without touching any existing service. */
async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

/** Run each real ONE instance in an independent process and storage directory. */
async function startWorker(name, commServerUrl, previous) {
  const config = previous ?? {directory: path.join(temporary, name), email: `${name}@model-weights.test`,
    secret: randomBytes(32).toString('hex'), instanceName: name, commServerUrl,
    ...(native ? {mountPoint: path.join(temporary, `${name}-mount`)} : {}),
    inviteUrlPrefix: 'https://refinio.one/invite'};
  if (config.mountPoint) await mkdir(config.mountPoint, {recursive: true});
  const logPath = path.join(temporary, `${name}-${workers.length}.log`);
  const log = createWriteStream(logPath);
  const child = fork(path.join(root, 'scripts/files-collections-integration-worker.mjs'), [], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {...process.env, FILER_COLLECTIONS_CONFIG: JSON.stringify(config)},
    execPath: workerNode, execArgv: workerExecArgv
  });
  child.stdout.pipe(log); child.stderr.pipe(log);
  let requestId = 0;
  const worker = {child, logPath, log, config, stopped: false,
    async command(method, params = {}) {
      const id = ++requestId;
      const response = waitMessage(child, message => message.id === id, `${name}.${method} response ${id}`);
      child.send({id, method, params});
      const result = await response;
      if (result.error) throw new Error(result.error);
      return result.result;
    },
    async stop() {
      await this.command('stop'); this.stopped = true;
      child.kill('SIGTERM');
    }
  };
  workers.push(worker);
  worker.ready = await waitMessage(child, message => message.event === 'ready');
  return worker;
}

/** Read filesystem responses through the same RPC handler the native provider uses. */
async function rpc(worker, method, params) {
  return await rpcThrough(worker, 'rpc', method, params);
}

/** Use the headless sharing endpoint (/objects, /contacts), which the Filer UI does not mount. */
async function headlessRpc(worker, method, params) {
  return await rpcThrough(worker, 'headlessRpc', method, params);
}

/** Send one JSON-RPC call to the named worker transport and unwrap its result. */
async function rpcThrough(worker, transport, method, params) {
  const result = await worker.command(transport, {method, params});
  if (result.error) throw Object.assign(new Error(result.error.message), {code: result.error.code});
  return result.result;
}

/** Capture a filesystem probe as evidence without making today's projection gap an expected contract. */
async function headlessRpcOutcome(worker, method, params) {
  try { return {ok: true, result: await headlessRpc(worker, method, params)}; }
  catch (error) { return {ok: false, error: error instanceof Error ? error.message : String(error)}; }
}

try {
  const port = await freePort();
  await server.start('127.0.0.1', port);
  const commServerUrl = `ws://127.0.0.1:${port}`;
  const source = await startWorker('collection-source', commServerUrl);
  const recipient = await startWorker('collection-recipient', commServerUrl);
  console.log('1. Files drops retain BLOB references, exact bytes, nested folders, and durable roots');
  const bytes = randomBytes(220000);
  const beforeDrop = (await rpc(recipient, 'getCurrentAnchor', {container: '/Files'})).anchor;
  const notified = waitMessage(recipient.child, event => event.event === 'changed' && event.containers.includes('/Files'));
  await rpc(recipient, 'writeFile', {path: '/Files/document.bin', content: bytes.toString('base64')});
  await notified;
  assert.deepEqual(Buffer.from((await rpc(recipient, 'readFile', {path: '/Files/document.bin'})).content, 'base64'), bytes);
  let stored = await recipient.command('filesRoot');
  assert.equal(stored.entries[0].blob, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(stored.entries[0].size, bytes.length);
  await rpc(recipient, 'writeFile', {path: '/Files/document.bin', content: bytes.toString('base64')});
  assert.equal((await recipient.command('filesRoot')).hash, stored.hash);
  await assert.rejects(rpc(recipient, 'writeFile', {path: '/Files/document.bin', content: 'ZGlmZmVyZW50'}), /different Files item/);
  await assert.rejects(rpc(recipient, 'getChanges', {container: '/Files', since: beforeDrop}), /changed/);
  await rpc(recipient, 'createDir', {path: '/Files/Folder', mode: 0o40755});
  await Promise.all(['a.txt', 'b.txt'].map(name => rpc(recipient, 'writeFile', {path: `/Files/Folder/${name}`, content: 'aGVsbG8='})));
  assert.deepEqual((await rpc(recipient, 'readDir', {path: '/Files/Folder'})).children, ['a.txt', 'b.txt']);
  assert.equal((await rpc(recipient, 'stat', {path: '/Files'})).canAddChildren, true);
  // Auto mode exposes the owned library before pairing. This instance starts empty.
  assert.deepEqual((await rpc(recipient, 'readDir', {path: '/Bilder'})).children, []);
  assert.equal((await rpc(recipient, 'stat', {path: '/Bilder'})).canAddChildren, true);

  console.log('2. ONE pairing delivers a signed collection, separate from the sender library');
  const fixture = path.resolve(root, '../fotos/fotos.browser/browser-ui/src/lib/__fixtures__/photos/rose-detail.png');
  const photo = await readFile(fixture);
  const entries = await source.command('original', {name: 'rose.png', bytes: photo.toString('base64')});
  const paired = waitMessage(recipient.child, message => message.event === 'paired');
  await recipient.command('pair', {invitation: await source.command('invite')});
  await paired;
  console.log('2a. Native contact vCard grants an individual object and removal revokes the relationship');
  const contactNames = (await rpc(recipient, 'readDir', {path: '/contacts'})).children;
  assert.equal(contactNames.length, 1);
  const contactDirectory = `/contacts/${contactNames[0]}`;
  const contactCards = (await rpc(recipient, 'readDir', {path: contactDirectory})).children.filter(name => name.endsWith('.vcf'));
  assert.equal(contactCards.length, 1, 'Native contacts expose exactly one portable vCard');
  const contactVcard = (await rpc(recipient, 'readFile', {path: `${contactDirectory}/${contactCards[0]}`})).content;
  const objectPath = '/objects/document.bin';
  assert.equal((await headlessRpc(recipient, 'stat', {path: objectPath})).mode & 0o170000, 0o40000);
  const grantStarted = tracePoint();
  const receiptStored = waitMessage(source.child, message => message.event === 'FilerReceivedObjectsRoot')
    .then(message => ({message, observed: tracePoint()}));
  const accessGranted = waitMessage(recipient.child, message =>
    message.event === 'IdAccess' && message.recipients?.includes(source.ready.person))
    .then(message => ({message, observed: tracePoint()}));
  const objectReceived = waitMessage(source.child, message => message.event === 'FilerObjectRoot')
    .then(message => ({message, observed: tracePoint()}));
  const imported = await headlessRpc(recipient, 'writeFile', {path: `${objectPath}/Shared with/${contactCards[0]}`, content: contactVcard});
  const grantReturned = tracePoint();
  assert.equal(imported.path, `${objectPath}/Shared with/${contactNames[0]}`);
  const sharedObject = await objectReceived;
  const storedGrant = await accessGranted;
  const storedReceipt = await receiptStored;
  assert.equal(storedGrant.message.accessId, sharedObject.message.idHash);
  const blobReadStarted = tracePoint();
  const receiverRead = await source.command('objectReadEvidence', {idHash: sharedObject.message.idHash});
  const blobReadCompleted = tracePoint();
  assert.deepEqual(Buffer.from(receiverRead.content, 'base64'), bytes);
  assert.equal(receiverRead.byteLength, bytes.length);
  assert.equal(receiverRead.blobHash, createHash('sha256').update(bytes).digest('hex'));
  const receivedFiles = await rpc(source, 'readDir', {path: '/Files'});
  const receivedObjects = await headlessRpc(source, 'readDir', {path: '/objects'});
  const projectedRead = await headlessRpcOutcome(source, 'readFile', {path: `${objectPath}/document.bin`});
  const receivedRecords = await source.command('receivedObjectRecords');
  const journalPath = '/ONE/System/journal';
  const journalEntries = (await rpc(source, 'readDir', {path: journalPath})).children;
  assert.equal(journalEntries.length, 1);
  const journalRecord = JSON.parse(Buffer.from((await rpc(source, 'readFile', {
    path: `${journalPath}/${journalEntries[0]}`})).content, 'base64').toString('utf8'));
  await assert.rejects(rpc(source, 'unlink', {path: `${journalPath}/${journalEntries[0]}`}), {code: -30});
  assert.deepEqual(receivedFiles.children, []);
  assert.deepEqual(receivedObjects.children, ['document.bin']);
  assert.equal(projectedRead.ok, true);
  assert.deepEqual(Buffer.from(projectedRead.result.content, 'base64'), bytes);
  assert.deepEqual(receivedRecords.map(record => ({source: record.source, rootIdHash: record.rootIdHash,
    rootHash: record.rootHash, path: record.path, size: record.size})), [{source: recipient.ready.person,
    rootIdHash: sharedObject.message.idHash, rootHash: sharedObject.message.hash,
    path: '/document.bin', size: bytes.length}]);
  assert.deepEqual({source: journalRecord.source, rootIdHash: journalRecord.rootIdHash,
    rootHash: journalRecord.rootHash, path: journalRecord.path, size: journalRecord.size},
  {source: recipient.ready.person, rootIdHash: sharedObject.message.idHash,
    rootHash: sharedObject.message.hash, path: '/document.bin', size: bytes.length});
  const accessBeforeRevoke = await recipient.command('objectAccessEvidence', {
    idHash: sharedObject.message.idHash, person: source.ready.person
  });
  assert.equal(accessBeforeRevoke.idGranted, true);
  assert.ok(accessBeforeRevoke.idRootCount > 0);
  assert.equal(accessBeforeRevoke.idAccessible, true);
  trace('generic-object-transfer', {surface: 'FileProviderOperations.handle over test child-process IPC',
    nativeFinderExercised: false, grantor: recipient.config.instanceName, grantee: source.config.instanceName,
    workerRuntime: {grantor: recipient.ready.runtime, grantee: source.ready.runtime},
    grantRpc: {started: grantStarted, returned: grantReturned,
      durationMs: traceDuration(grantStarted, grantReturned)},
    authoritativeIdAccessStored: {workerObservedAt: storedGrant.message.observedAt,
      driverObserved: storedGrant.observed, afterGrantStartMs: traceDuration(grantStarted, storedGrant.observed)},
    chumRootArrival: {idHash: sharedObject.message.idHash, hash: sharedObject.message.hash,
      workerObservedAt: sharedObject.message.observedAt, driverObserved: sharedObject.observed,
      afterGrantStartMs: traceDuration(grantStarted, sharedObject.observed),
      afterGrantRpcReturnMs: traceDuration(grantReturned, sharedObject.observed)},
    receiverReceiptStored: {workerObservedAt: storedReceipt.message.observedAt,
      driverObserved: storedReceipt.observed,
      afterGrantStartMs: traceDuration(grantStarted, storedReceipt.observed)},
    receiverStorageRead: {started: blobReadStarted, completed: blobReadCompleted,
      roundTripMs: traceDuration(blobReadStarted, blobReadCompleted), ...receiverRead.timing,
      rootHash: receiverRead.rootHash, entryHash: receiverRead.entryHash,
      blobHash: receiverRead.blobHash, byteLength: receiverRead.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex')},
    receiverFilesystemProjection: {files: receivedFiles.children, objects: receivedObjects.children,
      projectedObjectReadable: projectedRead.ok,
      ...(projectedRead.ok ? {} : {readError: projectedRead.error})},
    receiverJournal: {path: journalPath, entries: journalEntries, record: journalRecord}, accessBeforeRevoke});
  const revokeStarted = tracePoint();
  const accessRevoked = waitMessage(recipient.child, message => message.event === 'IdAccess' &&
    message.accessId === sharedObject.message.idHash && !message.recipients?.includes(source.ready.person))
    .then(message => ({message, observed: tracePoint()}));
  await headlessRpc(recipient, 'rmdir', {path: imported.path});
  const revokeReturned = tracePoint();
  const storedRevocation = await accessRevoked;
  const accessCheckStarted = tracePoint();
  const accessAfterRevoke = await recipient.command('objectAccessEvidence', {
    idHash: sharedObject.message.idHash, person: source.ready.person
  });
  const accessCheckCompleted = tracePoint();
  assert.equal(accessAfterRevoke.idGranted, false);
  // ONE preserves exact roots and references already admitted to a live traversal.
  // The withdrawn identity grant must yield no roots for a subsequent request.
  assert.equal(accessAfterRevoke.idRootCount, 0);
  assert.deepEqual((await headlessRpc(recipient, 'readDir', {path: `${objectPath}/Shared with`})).children, []);
  assert.deepEqual((await headlessRpc(source, 'readDir', {path: '/objects'})).children, ['document.bin']);
  assert.deepEqual(Buffer.from((await headlessRpc(source, 'readFile', {path: `${objectPath}/document.bin`})).content, 'base64'), bytes);
  trace('generic-object-revocation', {surface: 'FileProviderOperations.handle over test child-process IPC',
    nativeFinderExercised: false, revokeRpc: {started: revokeStarted, returned: revokeReturned,
      durationMs: traceDuration(revokeStarted, revokeReturned)},
    authoritativeIdAccessStored: {workerObservedAt: storedRevocation.message.observedAt,
      driverObserved: storedRevocation.observed,
      afterRevokeStartMs: traceDuration(revokeStarted, storedRevocation.observed),
      recipients: storedRevocation.message.recipients},
    effectiveAccessCheck: {started: accessCheckStarted, completed: accessCheckCompleted,
      roundTripMs: traceDuration(accessCheckStarted, accessCheckCompleted), ...accessAfterRevoke},
    retainedCopyGuarantee: 'A revoked identity seed exports no roots; previously received immutable objects remain in receiver storage'});
  await headlessRpc(recipient, 'writeFile', {path: `${objectPath}/People in photo/${contactCards[0]}`, content: contactVcard});
  assert.deepEqual((await headlessRpc(recipient, 'readDir', {path: `${objectPath}/Shared with`})).children, []);
  assert.deepEqual((await headlessRpc(recipient, 'readDir', {path: `${objectPath}/People in photo`})).children, contactNames);
  const receivedManifest = waitMessage(recipient.child, message => message.event === 'FotosShareManifest' && message.scopeId === 'Summer');
  const receivedIndex = waitMessage(recipient.child, message => message.event === 'FotosShareIndex' &&
    message.issuer === source.ready.person && message.subject === recipient.ready.person);
  const publication = await source.command('share', {person: recipient.ready.person, collection: 'Summer', entries});
  trace('fotos-share-publication', publication);
  const [, index] = await Promise.all([receivedManifest, receivedIndex]);
  assert.equal(index.idHash, publication.transitions[0].indexIdHash);
  assert.ok(index.chains.some(chain => chain.hash === publication.transitions[0].chainHash && chain.status === 'active'));
  const activeScopes = await recipient.command('fotosShareEvidence');
  assert.ok(activeScopes.some(scope => scope.scope.id === 'Summer' && scope.verified &&
    scope.status === 'active' && scope.entryCount === 1));
  const wrongSubjectScopes = await recipient.command('fotosShareEvidence', {subject: source.ready.person});
  assert.deepEqual(wrongSubjectScopes, [], 'An issuer-addressed projection cannot use a different subject’s share index');
  const manifestAccessBefore = await source.command('idAccessEvidence', {
    idHash: publication.manifestIdHash, person: recipient.ready.person});
  assert.equal(manifestAccessBefore.idGranted, true);
  assert.ok(manifestAccessBefore.idRootCount > 0);
  trace('fotos-authorized-receipt', {index, scopes: activeScopes, wrongSubjectScopes, manifestAccessBefore});
  const folders = (await rpc(recipient, 'readDir', {path: '/Bilder'})).children;
  assert.equal(folders.length, 1);
  assert.ok(folders[0].startsWith('Summer ('), 'Shared collection retains scope and issuer attribution');
  const collection = `/Bilder/${folders[0]}`;
  const entryFolder = `${collection}/entries/rose.png`;
  const photoPath = `${entryFolder}/rose.png`;
  assert.ok((await rpc(recipient, 'readDir', {path: collection})).children.includes('entries'));
  assert.ok((await rpc(recipient, 'readDir', {path: entryFolder})).children.includes('one'));
  assert.ok((await rpc(recipient, 'readDir', {path: entryFolder})).children.includes('rose.png'));
  await rpc(recipient, 'readDir', {path: collection});
  assert.deepEqual(Buffer.from((await rpc(recipient, 'readFile', {path: photoPath})).content, 'base64'), photo);
  if (native) {
    await recipient.command('nativeSettled');
    assert.deepEqual(await readFile(path.join(recipient.config.mountPoint, photoPath)), photo);
  }
  await assert.rejects(rpc(recipient, 'writeFile', {path: `${collection}/import.png`, content: photo.toString('base64')}), {code: -30});
  const galleryIndexReceived = waitMessage(recipient.child, message => message.event === 'FotosShareIndex' &&
    message.chains.some(chain => chain.scopeKind === 'gallery' && chain.scopeId === 'Entire library'));
  const galleryManifestReceived = waitMessage(recipient.child, message => message.event === 'FotosShareManifest' &&
    message.scopeKind === 'gallery' && message.scopeId === 'Entire library');
  await source.command('share', {person: recipient.ready.person, collection: 'Entire library', kind: 'gallery', entries});
  await Promise.all([galleryIndexReceived, galleryManifestReceived]);
  assert.deepEqual((await rpc(recipient, 'readDir', {path: '/Bilder'})).children, folders);

  console.log('3. Live collection membership, offline restart, and revocation');
  const removed = waitMessage(recipient.child, message => message.event === 'FotosShareManifest' &&
    message.scopeId === 'Summer' && message.entries.length === 0);
  await source.command('share', {person: recipient.ready.person, collection: 'Summer', entries: []});
  await removed;
  const emptyScopes = await recipient.command('fotosShareEvidence');
  assert.ok(emptyScopes.some(scope => scope.scope.id === 'Summer' && scope.status === 'active' &&
    scope.verified && scope.entryCount === 0));
  trace('fotos-membership-removed', emptyScopes);
  assert.deepEqual((await rpc(recipient, 'readDir', {path: '/Bilder'})).children, []);
  await assert.rejects(rpc(recipient, 'readDir', {path: collection}), {code: -2});
  await assert.rejects(rpc(recipient, 'readFile', {path: photoPath}), {code: -2});
  if (native) {
    await recipient.command('nativeSettled');
    await assert.rejects(readdir(path.join(recipient.config.mountPoint, collection)), {code: 'ENOENT'});
    await assert.rejects(readFile(path.join(recipient.config.mountPoint, photoPath)), {code: 'ENOENT'});
  }
  const restored = waitMessage(recipient.child, message => message.event === 'FotosShareManifest' &&
    message.scopeId === 'Summer' && message.entries.length === entries.length);
  await source.command('share', {person: recipient.ready.person, collection: 'Summer', entries});
  await restored;
  console.log('Collection membership updates passed; restarting recipient');
  await recipient.stop();
  const reopened = await startWorker('recipient-reopened', commServerUrl, recipient.config);
  assert.deepEqual(Buffer.from((await rpc(reopened, 'readFile', {path: '/Files/document.bin'})).content, 'base64'), bytes);
  assert.deepEqual((await headlessRpc(reopened, 'readDir', {path: `${objectPath}/Shared with`})).children, []);
  assert.deepEqual((await headlessRpc(reopened, 'readDir', {path: `${objectPath}/People in photo`})).children, contactNames);
  assert.deepEqual(Buffer.from((await rpc(reopened, 'readFile', {path: photoPath})).content, 'base64'), photo);
  if (native) assert.deepEqual(await readFile(path.join(reopened.config.mountPoint, photoPath)), photo);
  console.log('Restart restored Files and the received collection; reconnecting for revocation');
  const reconnected = waitMessage(reopened.child, message => message.event === 'paired');
  await reopened.command('pair', {invitation: await source.command('invite')});
  await reconnected;
  const revokedIndex = waitMessage(reopened.child, message => message.event === 'FotosShareIndex' &&
    message.chains.some(chain => chain.status === 'revoked' && chain.scopeId === 'Summer'));
  const revocation = await source.command('revoke', {person: reopened.ready.person, collection: 'Summer'});
  const receivedRevocation = await revokedIndex;
  assert.ok(receivedRevocation.chains.some(chain => chain.hash === revocation.transitions[0].chainHash));
  const revokedScopes = await reopened.command('fotosShareEvidence');
  assert.ok(revokedScopes.some(scope => scope.scope.id === 'Summer' && scope.status === 'revoked' &&
    scope.verified && scope.entryCount === 0 && scope.revokedAt && scope.revocationReason));
  const manifestAccessAfter = await source.command('idAccessEvidence', {
    idHash: publication.manifestIdHash, person: reopened.ready.person});
  const retainedIndexAccess = await source.command('idAccessEvidence', {
    idHash: receivedRevocation.idHash, person: reopened.ready.person});
  assert.equal(manifestAccessAfter.idGranted, false);
  assert.equal(manifestAccessAfter.idRootCount, 0);
  assert.equal(retainedIndexAccess.idGranted, true);
  trace('fotos-revocation', {index: receivedRevocation, scopes: revokedScopes,
    manifestAccessAfter, retainedIndexAccess});
  assert.deepEqual((await rpc(reopened, 'readDir', {path: '/Bilder'})).children, []);
  await assert.rejects(rpc(reopened, 'readFile', {path: photoPath}), {code: -2});
  if (native) {
    await reopened.command('nativeSettled');
    assert.deepEqual(await readdir(path.join(reopened.config.mountPoint, 'Bilder')), []);
    await assert.rejects(readFile(path.join(reopened.config.mountPoint, photoPath)), {code: 'ENOENT'});
  }
  console.log('Generic received object remains projected after recipient restart');
  await source.stop();
  const sourceReopened = await startWorker('source-reopened', commServerUrl, source.config);
  assert.deepEqual((await headlessRpc(sourceReopened, 'readDir', {path: '/objects'})).children, ['document.bin']);
  assert.deepEqual(Buffer.from((await headlessRpc(sourceReopened, 'readFile', {path: `${objectPath}/document.bin`})).content, 'base64'), bytes);
  assert.equal((await sourceReopened.command('receivedObjectRecords')).length, 1);
  assert.deepEqual((await rpc(sourceReopened, 'readDir', {path: journalPath})).children, journalEntries);
  console.log('PASS: Files imports; projected received generic objects; native contact vCard object sharing and revocation; independent persisted photo associations; signed collection sharing, updates, and restart');
} catch (error) {
  for (const worker of workers) console.error(`${worker.logPath}\n${(await readFile(worker.logPath, 'utf8')).slice(-12000)}`);
  throw error;
} finally {
  for (const worker of workers) {
    if (!worker.stopped && worker.child.exitCode === null && worker.child.connected) {
      try { await worker.stop(); } catch { worker.child.kill('SIGTERM'); }
    }
    worker.log.end();
  }
  await server.stop();
  await rm(temporary, {recursive: true, force: true});
}
