import {readFileSync} from 'node:fs';

const guideRef = 'repo://filer/docs/FILER-APP-BOOK.md';
const ref = path => `repo://filer/${path}`;
const platformRef = path => `repo://one/packages/${path}`;

/** Product flows and their bounded evidence; importing this catalog never starts Filer. */
const flows = [
  {
    journey: {
      id: 'filer.flow.import-reopen',
      title: 'Import a file and reopen its bytes',
      purpose: 'Retain exact imported content under the owner root for Finder and Explorer.',
      triggerHints: ['A person drops a file into Files or restarts Filer and opens an imported file.'],
      inputRequirements: ['Initialized owner identity and filesystem', 'Valid destination and source bytes'],
      steps: [
        {id: 'import', title: 'Import through the filesystem', actorRole: 'Person and filesystem owner', intent: 'Validate the destination and retain the original BLOB in a typed FilerStoredEntry.'},
        {id: 'retain', title: 'Commit the owner root', actorRole: 'Files owner', intent: 'Retain the exact entry version in FilerFilesRoot and invalidate the affected native directory.'},
        {id: 'reopen', title: 'Reopen committed content', actorRole: 'Native reader', intent: 'Resolve the retained root and BLOB after restart, surfacing missing state as a read failure.'},
      ],
      outputContracts: ['An imported file reopens with its original bytes.', 'Conflicting content at an occupied path fails visibly.'],
      verificationChecks: ['Repeated identical imports preserve the root.', 'Concurrent folder imports retain both children.', 'Imported bytes and root references survive restart.'],
      sourceRefs: [platformRef('filer.core/src/FilesFileSystem.ts'), platformRef('filer.runtime/src/host.ts'), ref('scripts/test-files-collections-integration.mjs')],
    },
    evidence: [{
      id: 'filer.protocol.files-collections-import', kind: 'protocol', cwd: '.',
      command: 'node scripts/test-files-collections-integration.mjs',
      sourceRefs: [ref('scripts/test-files-collections-integration.mjs'), ref('scripts/files-collections-integration-worker.mjs')],
      verifies: ['Disposable independent instances retain exact bytes, reject path conflicts, preserve concurrent imports and reopen content after restart.'],
    }, {
      id: 'filer.test.platform-providers', kind: 'test', cwd: '.',
      command: 'node --test scripts/platform-packages.test.mjs',
      sourceRefs: [ref('scripts/platform-packages.test.mjs')],
      verifies: ['Native package selection retains Linux FUSE, macOS File Provider and Windows ProjFS adapters.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.discover-pair',
      title: 'Find and pair a device',
      purpose: 'Show discovered device evidence and authenticate the requested person relation without treating discovery as a file grant.',
      triggerHints: ['A signed-in person opens Devices, selects a discovered device, or supplies an invitation.'],
      inputRequirements: ['Local person and instance identity', 'Discovery source or valid IoM/IoP invitation'],
      steps: [
        {id: 'discover', title: 'Merge discovery evidence', actorRole: 'Discovery owner', intent: 'Merge LAN and glue.one observations by device identity and expose source diagnostics.'},
        {id: 'select', title: 'Select the identity relation', actorRole: 'Person', intent: 'Choose relay Connect on a discovered device, or create or accept a This person or Partner invitation.'},
        {id: 'connect', title: 'Authenticate the connection', actorRole: 'Pairing owner', intent: 'Establish the peer lane and update paired state; content remains dependent on its own grants.'},
      ],
      outputContracts: ['The device projection retains surviving source evidence.', 'Malformed invitations fail with an actionable error.'],
      verificationChecks: ['Source withdrawal preserves another live source.', 'Discovery errors remain visible.', 'IoM and IoP invitation parsing and formatting preserve the relation.'],
      sourceRefs: [ref('one.filer.expo/src/runtime/device-discovery.ts'), ref('one.filer.expo/src/runtime/glue-presence-client.ts'), ref('one.filer.expo/src/runtime/invitation-codec.ts'), ref('one.filer.expo/app/(tabs)/devices.tsx')],
    },
    evidence: [{
      id: 'filer.test.mobile-discovery-pairing', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/device-discovery.test.mjs test/glue-presence-client.test.mjs test/invitation-codec.test.mjs test/device-context-supply.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/device-discovery.test.mjs'), ref('one.filer.expo/test/glue-presence-client.test.mjs'), ref('one.filer.expo/test/invitation-codec.test.mjs'), ref('one.filer.expo/test/device-context-supply.test.mjs')],
      verifies: ['Injected discovery sources merge and report errors.', 'Glue authority keys, delegated instances, and presence directories require authenticated authority proofs and cryptographic grant verification.', 'Unverified LAN claims do not earn own-person trust.', 'Pre-existing and arriving JSON-encoded remote device supplies match through the installed matching package without rewriting remote records.', 'Connection selection checks supported transports and an active local lane.', 'Invitation URLs validate and preserve IoM/IoP modes; no live two-device handshake is asserted.'],
    }, {
      id: 'filer.test.mobile-discovery-lifecycle', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/model-lifecycle.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/model-lifecycle.test.mjs'), ref('one.filer.expo/src/runtime/Model.ts')],
      verifies: ['Startup failure surfaces to the caller and rolls back MultiUser.', 'Logout awaits teardown before closing ONE and serializes a following init.', 'LAN discovery changes apply through accepted settings rather than before persistence.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.browser-explorer', title: 'Browse and preview a file with the browser components',
      purpose: 'Browse a host-provided directory and preview a file in the reusable web explorer.',
      triggerHints: ['A browser host supplies a FilerClient and opens a path.'],
      inputRequirements: ['Host-supplied FilerClient', 'Readable directory and file'],
      steps: [
        {id: 'list', title: 'Enumerate the current folder', actorRole: 'Explorer', intent: 'Resolve the item and collect its paged children through FilerClient.'},
        {id: 'preview', title: 'Open a preview', actorRole: 'Quick Look', intent: 'Read bounded file content and choose the preview for its type.'},
        {id: 'changes', title: 'Refresh changed content', actorRole: 'Directory observer', intent: 'Consume invalidations, apply changes, and reload on an expired anchor.'},
      ],
      outputContracts: ['The directory shows the host’s items.', 'Preview reads respect the configured byte limit.'],
      verificationChecks: ['Paged changes preserve item identities and late responses cannot overwrite the next folder.', 'Preview reads use bounded chunks.'],
      sourceRefs: [platformRef('filer.core/src/client.ts'), platformRef('filer.ui/src/components/FilerExplorer.tsx'), platformRef('filer.ui/src/hooks/observeFilerDirectory.ts'), platformRef('filer.ui/src/components/QuickLook.tsx')],
    },
    evidence: [{
      id: 'filer.test.browser-components', kind: 'test', cwd: '../one/packages/filer.ui',
      command: 'pnpm exec vitest run src/hooks/observeFilerDirectory.test.ts src/views/directory-logic.test.ts src/views/quicklook-logic.test.ts',
      sourceRefs: [platformRef('filer.ui/src/hooks/observeFilerDirectory.test.ts'), platformRef('filer.ui/src/views/directory-logic.test.ts'), platformRef('filer.ui/src/views/quicklook-logic.test.ts')],
      verifies: ['Host-injected directory paging, delta application, preview type selection and bounded content reads.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.grant-object', title: 'Grant a contact access to one file',
      purpose: 'Grant a contact access to the exact file and preserve the provenance of a received copy.',
      triggerHints: ['A person drops a contact vCard into Shared with at the headless endpoint.'],
      inputRequirements: ['Owned imported file', 'Contact vCard for the recipient'],
      steps: [
        {id: 'grant', title: 'Grant root access', actorRole: 'File owner', intent: 'Resolve the owned file and grant the recipient access to its FilerObjectRoot.'},
        {id: 'receipt', title: 'Record authenticated receipt', actorRole: 'Receiver', intent: 'Validate the imported root, retain a receipt and project the object and journal.'},
        {id: 'revoke', title: 'Remove recipient access', actorRole: 'File owner', intent: 'Check alternate grants before replacing the access set.'},
      ],
      outputContracts: ['Received bytes and their authenticated source survive restart.', 'Revocation removes future access through this root.'],
      verificationChecks: ['Removing the relationship excludes the root from new requests.', 'The read-only receipt and received file remain available.'],
      sourceRefs: [platformRef('filer.core/src/FilesObjectPlan.ts'), platformRef('filer.runtime/src/filer/HeadlessObjectsEndpoint.ts'), platformRef('filer.core/src/SharingJournalFileSystem.ts')],
    },
    evidence: [{
      id: 'filer.protocol.object-grant', kind: 'protocol', cwd: '.',
      command: 'node scripts/test-files-collections-integration.mjs',
      sourceRefs: [ref('scripts/test-files-collections-integration.mjs')],
      verifies: ['Grant, receipt persistence, exact file read and removal from the sender’s accessible roots.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.accept-file-share', title: 'Open a file shared by another device',
      purpose: 'Display the accepted release for the local audience and retain its last complete version during an incomplete replacement.',
      triggerHints: ['A publisher issues, updates or retires a Files release.'],
      inputRequirements: ['Accepted selection head addressed to the local owner', 'Files demand on desktop'],
      steps: [
        {id: 'select', title: 'Resolve the current cut', actorRole: 'Release owner', intent: 'Follow the accepted selection head for the source, audience, publisher and selection.'},
        {id: 'pins', title: 'Load exact file versions', actorRole: 'AcceptedSharesProjection', intent: 'Resolve the selected cut and wait for missing entry or BLOB pins.'},
        {id: 'commit', title: 'Publish membership', actorRole: 'Projection owner', intent: 'Commit the current snapshot including replacements and signed retirements.'},
        {id: 'open', title: 'Read a shared item', actorRole: 'Native reader', intent: 'Open the read-only appearance using the committed projection.'},
      ],
      outputContracts: ['Only accepted, demanded shares appear in the desktop Geteilt tree.', 'An older delivery cannot resurrect a retired share.'],
      verificationChecks: ['A pending replacement retains the previous complete selection.', 'An accepted cut reopens with exact bytes and stable item identities.'],
      sourceRefs: [platformRef('filer.core/src/AcceptedSharesProjection.ts'), platformRef('filer.runtime/src/filer/AcceptedSharesProjection.ts'), ref('scripts/integration/test-files-chum.mjs')],
    },
    evidence: [{
      id: 'filer.test.accepted-file-share', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec jest --runInBand --runTestsByPath src/filer/AcceptedSharesProjection.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/filer/AcceptedSharesProjection.test.ts')],
      verifies: ['Demand, exact bytes, identity across rename, pending pins, replacement, retirement and restart.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.mobile-publication', title: 'Open an accepted share in the Expo file provider',
      purpose: 'Serve accepted content from the local native catalog on iOS and Android.',
      triggerHints: ['The Files projection head changes while the mobile domain is visible.'],
      inputRequirements: ['Authenticated owner and instance', 'Registered domain and accepted share head or withdrawal'],
      steps: [
        {id: 'head', title: 'Observe the share head', actorRole: 'Expo host', intent: 'Serialize refreshes for the local owner and load the committed snapshot or withdrawal.'},
        {id: 'stage', title: 'Stage changed rows', actorRole: 'ProjectionPublisher', intent: 'Resolve content references while checking the captured source anchor.'},
        {id: 'publish', title: 'Advance the checkpoint', actorRole: 'Native database', intent: 'Commit rows and deletions against the expected checkpoint and notify readers.'},
        {id: 'read', title: 'Read through the native provider', actorRole: 'System file browser', intent: 'Resolve the item and its file reference from the committed catalog.'},
      ],
      outputContracts: ['Failed publication preserves the previous checkpoint.', 'Withdrawing the last share clears a visible standalone catalog.'],
      verificationChecks: ['Full and incremental publications yield exact file digests.', 'Stale source anchors fail.', 'The standalone domain stays registered on withdrawal.'],
      sourceRefs: [ref('one.filer.expo/src/runtime/Model.ts'), platformRef('filer.expo/src/share-receiver.ts'), platformRef('filer.expo/src/host.ts'), platformRef('filer.expo/src/ProjectionPublisher.ts')],
    },
    evidence: [{
      id: 'filer.test.native-catalog', kind: 'test', cwd: '../one/packages/filer.expo',
      command: 'node --test test/projection.test.mjs test/filer-withdrawal-keep-domain.test.mjs',
      sourceRefs: [platformRef('filer.expo/test/projection.test.mjs'), platformRef('filer.expo/test/filer-withdrawal-keep-domain.test.mjs')],
      verifies: ['SQLite publication, checkpoint preservation, file digests, and standalone domain withdrawal.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.receive-collection',
      title: 'Open a shared Fotos collection',
      purpose: 'Expose only publisher-authorized, verified collection content and withdraw access on revocation.',
      triggerHints: ['A publisher grants a collection to this person, updates its membership, or revokes the grant.'],
      inputRequirements: ['Authenticated peer lane', 'Signed share authority and authorized referenced content'],
      steps: [
        {id: 'receive', title: 'Receive authorized state', actorRole: 'CHUM and receiver', intent: 'Receive the authorized recipient index, certificate chain, manifest and media over CHUM.'},
        {id: 'verify', title: 'Verify the scope', actorRole: 'Fotos share owner', intent: 'Resolve the issuer/recipient FotosShareIndex and verify the active certificate chain and bound manifest.'},
        {id: 'read', title: 'Read through current authority', actorRole: 'Filesystem owner', intent: 'Resolve current collection membership and read the transferable original or preview BLOB.'},
      ],
      outputContracts: ['Incoming collection folders remain separate by issuer and scope.', 'Revoked or invalid shares expose no readable content.'],
      verificationChecks: ['Collection-only filtering excludes unrelated library content.', 'Membership changes and revocation update the receiving projection.', 'Received roots remain available across restart.'],
      sourceRefs: [ref('docs/files-and-fotos.md'), platformRef('filer.core/src/BilderFileSystem.ts'), platformRef('filer.runtime/src/filer/fotos-collection-entities.ts'), platformRef('media.core/src/fotos-surface.ts'), platformRef('filer.runtime/src/filer/AcceptedPictureSharesProjection.ts'), 'repo://fotos/fotos.core/src/received-shares.ts', 'repo://fotos/fotos.core/src/shared-fotos-file-system.ts'],
    },
    evidence: [{
      id: 'filer.protocol.files-collections-receive', kind: 'protocol', cwd: '.',
      command: 'node scripts/test-files-collections-integration.mjs',
      sourceRefs: [ref('scripts/test-files-collections-integration.mjs')],
      verifies: ['A disposable local-relay exchange projects collection-only content, membership changes, restart and revocation; native installation is a separate check.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.health-record', title: 'Open a certified health record',
      purpose: 'Read a patient record through the verified Edda or Flexibel owner view.',
      triggerHints: ['An owner publishes or retires a clinical view for the local audience.'],
      inputRequirements: ['Accepted owner selection', 'Signed clinical evidence for the selected patient'],
      steps: [
        {id: 'select', title: 'Resolve the selection', actorRole: 'Filer runtime', intent: 'Select the current owner-published clinical view for this patient.'},
        {id: 'verify', title: 'Verify clinical evidence', actorRole: 'Health acceptance owner', intent: 'Load the signed evidence roots and keep missing prerequisites pending.'},
        {id: 'project', title: 'Expose the health sections', actorRole: 'Health surface', intent: 'Build study, patient, questionnaire and certificate views from accepted records.'},
      ],
      outputContracts: ['Patients exposes read-only record summaries and exports.', 'A full retirement hides the last automatic health mount.'],
      verificationChecks: ['Pending pins trigger completion on arrival.', 'Current records survive restart and shrink with a replacement or retirement.'],
      sourceRefs: [platformRef('filer.runtime/src/filer/AcceptedHealthProjection.ts'), platformRef('health.core/src/health-filer-projection.ts')],
    },
    evidence: [{
      id: 'filer.test.health-projection', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec jest --runInBand --runTestsByPath src/filer/AcceptedHealthProjection.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/filer/AcceptedHealthProjection.test.ts')],
      verifies: ['Owner selection, verified evidence, pending arrivals, section reads and retirement across restart.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.folder-visibility',
      title: 'Hide a folder without deleting its content',
      purpose: 'Keep instance visibility configuration in the settings Book and reconcile the native projection without deleting retained content.',
      triggerHints: ['A person changes Files visibility or writes folders.json.'],
      inputRequirements: ['Instance-scoped filer.folders settings', 'Complete modes and the expected version for an editable file write'],
      steps: [
        {id: 'validate', title: 'Validate settings', actorRole: 'Settings owner', intent: 'Validate complete modes and instance ownership before accepting the settings version.'},
        {id: 'persist', title: 'Persist settings Book state', actorRole: 'Settings Plan', intent: 'Store TargetSettings for filer.folders and emit the accepted change.'},
        {id: 'project', title: 'Reconcile folder visibility', actorRole: 'Projection owner', intent: 'Publish or remove the visible projection according to mode and content, retaining the underlying files.'},
      ],
      outputContracts: ['Visibility configuration has one instance-scoped owner.', 'Hiding a folder retains its underlying content.'],
      verificationChecks: ['Incomplete or unknown mode values are rejected.', 'Foreign settings identities are not admitted.', 'Removing a populated configurable root is rejected without changing its mode.'],
      sourceRefs: [ref('docs/dynamic-folder-configuration.md'), platformRef('filer.core/src/filer-folder-settings.ts'), ref('one.filer.expo/src/runtime/Model.ts')],
    },
    evidence: [{
      id: 'filer.test.folder-settings', kind: 'test', cwd: '../one/packages/filer.core',
      command: 'pnpm exec vitest run src/filer-folder-settings.test.ts',
      sourceRefs: [platformRef('filer.core/src/filer-folder-settings.test.ts')],
      verifies: ['Folder settings reject incomplete values and foreign instance identities.', 'Configured modes carry their observed version.'],
    }, {
      id: 'filer.test.folder-projection', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec jest --runInBand --runTestsByPath src/filer/FilerFolderRegistry.test.ts src/filer/FilerSettingsFileSystem.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/filer/FilerFolderRegistry.test.ts'), platformRef('filer.runtime/src/filer/FilerSettingsFileSystem.test.ts')],
      verifies: ['Removing an empty root persists hidden mode; populated roots reject removal.', 'Stale or malformed settings replacements preserve canonical settings.'],
    }],
  },
];

/** @type {import('../one/packages/source.core/dist/app-book.js').AppBookCatalog} */
export const FILER_APP_BOOK_CATALOG = {
  book: {
    name: 'filer', title: 'Filer', kind: 'workspace',
    description: 'Filer platform entry points, file and device journeys, share authority, native projections and folder settings.',
    lifecycleStage: 'source', status: 'available', availabilityPayload: 'local',
    availabilitySourceRef: 'workspace://filer/app',
    uses: ['@refinio/filer.core', '@refinio/filer.runtime', '@refinio/filer.expo', '@refinio/filer.ui'],
    sourceRefs: [guideRef, ref('app-book.mjs')],
    entryIds: ['filer.app.flows', ...flows.map(({journey}) => journey.id)],
  },
  documents: [{
    name: 'filer.app.flows', title: 'Filer product flows',
    body: readFileSync(new URL('./docs/FILER-APP-BOOK.md', import.meta.url), 'utf8').trimEnd(),
    sourceRefs: [guideRef],
  }],
  journeys: flows.map(({journey}) => journey),
  flowBindings: flows.map(({journey, evidence}) => ({
    id: journey.id.replace('filer.flow.', 'filer.binding.'), flowId: journey.id,
    workspaceId: 'filer', scope: 'product', status: 'active',
    allowedStarterRefs: ['role:person'], toolRequirementRefs: [],
    outputDestinationRefs: ['evidence:flow-run'], evidence,
  })),
};

export default FILER_APP_BOOK_CATALOG;
