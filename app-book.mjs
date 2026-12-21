import {readFileSync} from 'node:fs';

const guideRef = 'repo://filer/docs/FILER-APP-BOOK.md';
const ref = path => `repo://filer/${path}`;
const platformRef = path => `repo://one/packages/${path}`;

/** Product flows and their bounded evidence; importing this catalog never starts Filer. */
const flows = [
  {
    journey: {
      id: 'filer.flow.glue-signin',
      title: 'Sign in and enroll a Filer instance with glue.one',
      purpose: 'Authenticate a person via glue.one passkey enrollment and bind local ONE instance keys without exposing private keys to native UI shells.',
      triggerHints: ['A person launches OneFiler on macOS, Windows, or Expo and chooses Sign in with glue.one, or reopens an enrolled mobile session.'],
      inputRequirements: ['glue.one authority public keys and endpoint config', 'Platform auth session transport (ASWebAuthenticationSession, loopback browser, or Expo WebBrowser)'],
      steps: [
        {id: 'start', title: 'Start Glue sign-in', actorRole: 'Person and platform shell', intent: 'Collect the login hint and open the platform authentication transport.'},
        {id: 'auth', title: 'Complete authority passkey auth', actorRole: 'glue.one authority and browser', intent: 'Authenticate the identity and return the signed enrollment payload to the local callback.'},
        {id: 'enroll', title: 'Install enrolled instance keys', actorRole: 'Enrollment owner', intent: 'Verify the receipt, install instance keys inside ONE custody, bind glue settings, and protect local secrets.'},
        {id: 'boot', title: 'Boot authenticated Filer runtime', actorRole: 'FilerGlueRuntime or Expo Model', intent: 'Start the instance with same-owner IoM and trusted contact discovery enabled.'},
      ],
      outputContracts: ['Private keys remain inside ONE/Node custody.', 'Cancelled or invalid receipts preserve prior configuration and surface an error.'],
      verificationChecks: ['Deep-link and loopback transports reject invalid or mismatched request IDs.', 'Expo restores enrolled sessions and requires re-login when local storage is missing.'],
      sourceRefs: [platformRef('filer.runtime/src/glue-enrollment.ts'), ref('one.provider/Sources/OneFilerHost/GlueEnrollmentSession.swift'), ref('windows/FilerDesktop.cs'), ref('one.filer.expo/ios-ui/services/glue-login.ts'), ref('one.filer.expo/app/_layout.tsx')],
    },
    evidence: [{
      id: 'filer.test.desktop-glue-enrollment', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec vitest run src/glue-enrollment.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/glue-enrollment.test.ts'), platformRef('filer.runtime/src/glue-enrollment.ts')],
      verifies: ['Deep-link and loopback Glue enrollment transports verify receipts, bind instance keys, and reject cancelled or invalid responses.'],
    }, {
      id: 'filer.test.expo-glue-login', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/glue-login.test.mjs test/model-lifecycle.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/glue-login.test.mjs'), ref('one.filer.expo/test/model-lifecycle.test.mjs'), ref('one.filer.expo/ios-ui/services/glue-login.ts')],
      verifies: ['Canonical mobile Glue enrollment installs keys, restores sessions, handles missing local storage, and tears down cleanly on logout or reset.'],
    }, {
      id: 'filer.test.macos-glue-session', kind: 'test', cwd: '.',
      command: 'swift test --package-path one.provider --filter GlueEnrollmentSessionTests',
      sourceRefs: [ref('one.provider/Tests/OneFilerTests/GlueEnrollmentSessionTests.swift'), ref('one.provider/Sources/OneFilerHost/GlueEnrollmentSession.swift')],
      verifies: ['macOS ASWebAuthenticationSession handoff passes only public URLs and callbacks across the Swift boundary.'],
    }],
  },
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
    }, {
      id: 'filer.test.linux-canonical-host', kind: 'test', cwd: '.',
      command: 'node --test scripts/test-linux-host.mjs',
      sourceRefs: [ref('scripts/test-linux-host.mjs'), ref('one.fuse3/IFSFuse3Provider.js'), ref('linux/host.mjs')],
      verifies: ['Linux IFSFuse3Provider satisfies NativeFilerMount with bounded reads, staged writes, and refresh invalidation.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.discover-pair',
      title: 'Find and pair a device',
      purpose: 'Show discovered device evidence, parse QR or pasted invitations once into typed envelopes, materialize canonical enrollment identities before dialing, and authenticate the requested person relation without treating discovery as a file grant.',
      triggerHints: ['A signed-in person opens Devices, selects a discovered device, scans a pairing QR code, or pastes an invitation URL or JSON.'],
      inputRequirements: ['Local person and instance identity', 'Discovery source or valid IoM, IoP, or canonical device-enrollment invitation'],
      steps: [
        {id: 'discover', title: 'Merge discovery evidence', actorRole: 'Discovery owner', intent: 'Merge LAN and glue.one observations by device identity and expose source diagnostics.'},
        {id: 'select', title: 'Capture or create invitation', actorRole: 'Person and Devices UI', intent: 'Create a primed IoM or IoP invitation with owner metadata, scan a QR code in a one-shot modal session, or paste an invitation URL/JSON.'},
        {id: 'parse', title: 'Parse typed invitation envelope', actorRole: 'Invitation codec', intent: 'Validate once at the input boundary into a typed ParsedInvitationEnvelope carrying fe, fdi, fn, and optional pinned fpk.'},
        {id: 'enroll', title: 'Materialize canonical enrollment identity', actorRole: 'Mobile Model and LeuteModel', intent: 'For canonical device-enrollment invites, add the canonical Person to local Someone and refresh local routes before dialing.'},
        {id: 'connect', title: 'Authenticate the connection', actorRole: 'Pairing owner', intent: 'Establish the peer lane (pinning expectedRemotePersonPublicKey directly when supplied) and refresh paired peers and own alternate identities; content remains dependent on its own grants.'},
      ],
      outputContracts: ['The device projection retains surviving source evidence.', 'One-shot QR scanning feeds forward a single typed ParsedInvitationEnvelope and never dials duplicate live pairing connections.', 'Malformed or conflicting invitations fail with an actionable error.'],
      verificationChecks: ['Source withdrawal preserves another live source.', 'Discovery errors remain visible.', 'IoM, IoP, and canonical device-enrollment envelopes validate metadata and pinned keys (fpk).', 'iOS camera config uses native AVFoundation QR scanning without linking ZXingObjC while keeping Android ML Kit enabled.'],
      sourceRefs: [ref('one.filer.expo/src/runtime/device-discovery.ts'), ref('one.filer.expo/src/runtime/glue-presence-client.ts'), ref('one.filer.expo/src/runtime/invitation-codec.ts'), ref('one.filer.expo/ios-ui/components/InvitationQrScannerModal.tsx'), ref('one.filer.expo/plugins/withIosNativeQrCamera.js'), ref('one.filer.expo/ios-ui/hooks/usePairedPeers.ts'), ref('one.filer.expo/app/(tabs)/devices.tsx'), ref('one.filer.expo/src/runtime/Model.ts')],
    },
    evidence: [{
      id: 'filer.test.mobile-discovery-pairing', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/app-config.test.mjs test/device-discovery.test.mjs test/glue-presence-client.test.mjs test/invitation-codec.test.mjs test/device-context-supply.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/app-config.test.mjs'), ref('one.filer.expo/test/device-discovery.test.mjs'), ref('one.filer.expo/test/glue-presence-client.test.mjs'), ref('one.filer.expo/test/invitation-codec.test.mjs'), ref('one.filer.expo/test/device-context-supply.test.mjs'), ref('one.filer.expo/plugins/withIosNativeQrCamera.js')],
      verifies: ['iOS uses native AVFoundation QR scanning via withIosNativeQrCamera while Android retains ML Kit.', 'Injected discovery sources merge and report errors.', 'Glue authority keys, delegated instances, and presence directories require authenticated authority proofs and cryptographic grant verification.', 'Unverified LAN claims do not earn own-person trust.', 'Pre-existing and arriving JSON-encoded remote device supplies match through the installed matching package without rewriting remote records.', 'Connection selection checks supported transports and an active local lane.', 'Invitation URLs validate IoM/IoP modes, canonical device-enrollment metadata, and pinned remote person keys (fpk).'],
    }, {
      id: 'filer.test.mobile-discovery-lifecycle', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/model-lifecycle.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/model-lifecycle.test.mjs'), ref('one.filer.expo/src/runtime/Model.ts')],
      verifies: ['Startup failure surfaces to the caller and rolls back MultiUser.', 'Logout awaits teardown before closing ONE and serializes a following init.', 'LAN discovery changes apply through accepted settings rather than before persistence.', 'Canonical device-enrollment materializes the identity before dialing, feeds pinned expectedRemotePersonPublicKey directly when present, and rejects concurrent duplicate acceptances.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.device-supply-mount',
      title: 'Mount and inspect a peer device supply',
      purpose: 'Project discovered RuntimeSupply records under /ONE/devices and persist active or withdrawn RuntimeDemand mount requests.',
      triggerHints: ['A desktop person inspects /ONE/devices, edits mounts.json, or invokes a mount or unmount action on a peer device.'],
      inputRequirements: ['Initialized owner identity and DeviceSupplyMountPlan', 'Local inventory and RuntimeSupply observations'],
      steps: [
        {id: 'publish', title: 'Publish device RuntimeSupply', actorRole: 'Device host', intent: 'Publish local capabilities, OS/platform metadata, and route hints as a typed RuntimeSupply.'},
        {id: 'match', title: 'Evaluate mount state against supplies', actorRole: 'DeviceSupplyMountPlan and matching.core', intent: 'Match active RuntimeDemand constraints against admitted supplies, trust level, and live connection state.'},
        {id: 'project', title: 'Project /ONE/devices inventory', actorRole: 'DevicesFileSystem', intent: 'Expose devices.json, mounts.json, and per-device device.json and supply.json files.'},
        {id: 'mount', title: 'Persist mount or unmount demand', actorRole: 'Person and mount plan', intent: 'Store an active or withdrawn RuntimeDemand without deleting retained local objects.'},
      ],
      outputContracts: ['Untrusted devices evaluate as denied and cannot mount.', 'Withdrawing a mount demand preserves retained local data.'],
      verificationChecks: ['Stale or malformed mounts.json writes fail without corrupting state.', 'Matched supply updates recompute mount state deterministically.'],
      sourceRefs: [platformRef('filer.core/src/DeviceSupplyMountPlan.ts'), platformRef('filer.runtime/src/filer/DevicesFileSystem.ts'), platformRef('filer.runtime/src/device-supply-source.ts'), platformRef('filer.runtime/src/glue-runtime.ts')],
    },
    evidence: [{
      id: 'filer.test.device-supply-mount-plan', kind: 'test', cwd: '../one/packages/filer.core',
      command: 'pnpm exec vitest run src/DeviceSupplyMountPlan.test.ts',
      sourceRefs: [platformRef('filer.core/src/DeviceSupplyMountPlan.test.ts'), platformRef('filer.core/src/DeviceSupplyMountPlan.ts')],
      verifies: ['RuntimeDemand creation, reactivation, withdrawal, trust denial, and supply matching state machine.'],
    }, {
      id: 'filer.test.devices-filesystem', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec jest --runInBand --runTestsByPath src/filer/DevicesFileSystem.test.ts src/filer/DeviceMountedSubtreeFileSystem.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/filer/DevicesFileSystem.test.ts'), platformRef('filer.runtime/src/filer/DevicesFileSystem.ts'), platformRef('filer.runtime/src/filer/DeviceMountedSubtreeFileSystem.test.ts'), platformRef('filer.runtime/src/filer/DeviceMountedSubtreeFileSystem.ts')],
      verifies: ['/ONE/devices directory layout, mounts.json validation, File Provider mount/unmount actions, and Slice 2 live mounted subtrees.'],
    }, {
      id: 'filer.test.devices-supply-integration', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec vitest run src/devices-supply-mount.integration.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/devices-supply-mount.integration.test.ts'), platformRef('filer.runtime/src/device-supply-source.ts')],
      verifies: ['Device supply publication, matching, and mount/unmount transitions across source and demand state.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.datatype-surfaces',
      title: 'Project datatype surfaces, HTML views, and native thumbnails',
      purpose: 'Project ONE entities uniformly across /contacts, /Chats, /Bilder and /Gesundheit with offline CSP-locked HTML/SVG/interop facets, one/ metadata, and host-appropriate encoders.',
      triggerHints: ['Finder, Explorer, Quick Look, or an app opens a contact, chat, photo collection, or health patient folder or requests a thumbnail.'],
      inputRequirements: ['Pure-TS DatatypeSurface definition', 'Host SurfaceMountPolicy, SurfaceEncoders, and optional SurfaceRenderStore'],
      steps: [
        {id: 'define', title: 'Define domain surface facets', actorRole: 'Domain package', intent: 'Emit deterministic interop, HTML, SVG, workbook, zero-copy BLOB facets, and one/ entries without host bindings.'},
        {id: 'encode', title: 'Encode facets with host adapters', actorRole: 'Host runtime', intent: 'Rasterize SVG and encode XLSX/CSV via resvg/fflate on desktop, DOM/canvas in browser, or native SVG + pure-JS CSV + rendered HTML/vCard/Markdown/FHIR facets via buildMobileCatalog on Expo.'},
        {id: 'expose', title: 'Expose mounted surface folders', actorRole: 'SurfaceFileSystem and FilerCatalogHost', intent: 'Project collision-safe directories, offline CSP-locked HTML documents, zero-copy BLOBs, and per-datatype in-app + native Files views (skipping redundant SQLite commits when the catalog fingerprint is unchanged).'},
        {id: 'thumb', title: 'Serve native thumbnails', actorRole: 'Thumbnail bridge', intent: 'Resolve SurfaceThumbnail separately from original media BLOBs through fetchThumbnail RPC or native SQLite.'},
      ],
      outputContracts: ['Original media BLOBs are never replaced by thumbnails.', 'HTML facets render offline with strict CSP and shared theme tokens.', 'Expo projects /Files, /Chats (TopicModel + synced glue.one feeds), /contacts (excluding presence authority infrastructure), and /Gesundheit (verified Flexibel/Edda clinical views) into both Apple Files / Android DocumentsProvider and the in-app datatype previewer.'],
      verificationChecks: ['Render keys are deterministic and sweepRenders removes unreferenced cache files.', 'fetchThumbnail returns nil for absent thumbnails and fails closed on malformed payloads.', 'buildMobileCatalog and buildFilerMobileCatalog project zero-copy BLOBs alongside rendered HTML, Markdown, vCard, SVG, CSV, FHIR JSON, and one/ facets across single and multi-section surface groups.'],
      sourceRefs: [ref('docs/datatype-surfaces.md'), platformRef('filer.core/src/surface.ts'), platformRef('filer.core/src/surface-filesystem.ts'), platformRef('filer.core/src/FilerDocumentTheme.ts'), platformRef('filer.expo/src/surface-projection.ts'), platformRef('filer.expo/src/catalog-host.ts'), ref('one.filer.expo/src/runtime/mobile-catalog-sources.ts'), ref('one.filer.expo/ios-ui/components/DatatypeFilePreviewModal.tsx'), platformRef('filer.runtime/src/filer/NativeHtmlDocument.ts'), platformRef('filer.runtime/src/filer/surface-render-store.ts'), ref('one.provider/Sources/OneFiler/ONEBridge.swift')],
    },
    evidence: [{
      id: 'filer.test.surface-projector', kind: 'test', cwd: '../one/packages/filer.core',
      command: 'pnpm exec vitest run src/surface.test.ts src/surface-filesystem.test.ts',
      sourceRefs: [platformRef('filer.core/src/surface.test.ts'), platformRef('filer.core/src/surface-filesystem.test.ts')],
      verifies: ['Surface registry, facet rendering, collision-safe naming, nested node traversal, one/ layout, render GC, and fetchThumbnail projection.'],
    }, {
      id: 'filer.test.mobile-surface-catalog', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/mobile-catalog-sources.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/mobile-catalog-sources.test.mjs'), ref('one.filer.expo/src/runtime/mobile-catalog-sources.ts'), platformRef('filer.expo/test/surface-projection.test.mjs'), platformRef('filer.expo/src/surface-projection.ts')],
      verifies: ['Expo projects synced glue.one GlueTrieSubtreeManifest posts + attachments, contacts (excluding glue.one presence authority), verified Flexibel clinical evidence under /Gesundheit, and /Files through ChatTopicSurface, ContactSurface, and createHealthFilerProjection with zero-copy BLOBs and rendered facets.'],
    }, {
      id: 'filer.test.surface-render-store', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec jest --runInBand --runTestsByPath src/filer/surface-render-store.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/filer/surface-render-store.test.ts'), platformRef('filer.runtime/src/filer/surface-render-store.ts')],
      verifies: ['Atomic disk render cache writes, bounded range reads, key validation, and sweep cleanup.'],
    }, {
      id: 'filer.test.macos-thumbnail-bridge', kind: 'test', cwd: '.',
      command: 'swift test --package-path one.provider --filter ThumbnailBridgeTests',
      sourceRefs: [ref('one.provider/Tests/OneFilerTests/ThumbnailBridgeTests.swift'), ref('one.provider/Sources/OneFiler/ONEBridge.swift')],
      verifies: ['macOS ONEBridge decodes valid PNG thumbnails, treats null and -32601 as absent, and rejects malformed payloads.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.browser-explorer', title: 'Browse and preview a file with the browser components',
      purpose: 'Browse a host-provided directory and preview files (including sandboxed HTML and SVG surface facets) in the reusable web explorer.',
      triggerHints: ['A browser host supplies a FilerClient and opens a path.'],
      inputRequirements: ['Host-supplied FilerClient', 'Readable directory and file'],
      steps: [
        {id: 'list', title: 'Enumerate the current folder', actorRole: 'Explorer', intent: 'Resolve the item and collect its paged children through FilerClient.'},
        {id: 'preview', title: 'Open a preview', actorRole: 'Quick Look', intent: 'Read bounded file content and choose media, text/JSON, or sandboxed HTML/SVG iframe preview.'},
        {id: 'changes', title: 'Refresh changed content', actorRole: 'Directory observer', intent: 'Consume invalidations, apply changes, and reload on an expired anchor.'},
      ],
      outputContracts: ['The directory shows the host’s items.', 'Preview reads respect the configured 8 MiB cap and sandbox HTML/SVG facets.'],
      verificationChecks: ['Paged changes preserve item identities and late responses cannot overwrite the next folder.', 'Browser-safe exports contain zero Node built-in imports.'],
      sourceRefs: [platformRef('filer.core/src/client.ts'), platformRef('filer.ui/src/components/FilerExplorer.tsx'), platformRef('filer.ui/src/hooks/observeFilerDirectory.ts'), platformRef('filer.ui/src/components/QuickLook.tsx'), platformRef('filer.runtime/src/filer/filer-browser.ts'), ref('filer.browser/stage-release.mjs')],
    },
    evidence: [{
      id: 'filer.test.browser-components', kind: 'test', cwd: '../one/packages/filer.ui',
      command: 'pnpm exec vitest run src/hooks/observeFilerDirectory.test.ts src/views/directory-logic.test.ts src/views/quicklook-logic.test.ts',
      sourceRefs: [platformRef('filer.ui/src/hooks/observeFilerDirectory.test.ts'), platformRef('filer.ui/src/views/directory-logic.test.ts'), platformRef('filer.ui/src/views/quicklook-logic.test.ts')],
      verifies: ['Host-injected directory paging, delta application, preview type selection and bounded content reads.'],
    }, {
      id: 'filer.test.browser-spa', kind: 'test', cwd: '../one/packages/filer.browser',
      command: 'pnpm exec vitest run src/clients/filer-browser.test.ts',
      sourceRefs: [platformRef('filer.browser/src/clients/filer-browser.test.ts'), platformRef('filer.browser/src/clients/BrowserLocalFilerClient.ts'), platformRef('filer.browser/src/clients/RemoteRpcFilerClient.ts'), platformRef('filer.browser/src/clients/browser-encoders.ts')],
      verifies: ['Standalone browser SPA local IndexedDB client, Remote /filer/rpc client, and pure-JS workbook encoders.'],
    }, {
      id: 'filer.test.browser-boundary-and-release', kind: 'test', cwd: '.',
      command: 'node --test filer.browser/test/release.test.mjs',
      sourceRefs: [ref('filer.browser/test/release.test.mjs'), ref('filer.browser/stage-release.mjs')],
      verifies: ['Landing-only availability fails closed when /app/ is absent and injects Open Filer only when a valid browser build is staged.'],
    }, {
      id: 'filer.test.browser-core-boundary', kind: 'test', cwd: '../one/packages/filer.core',
      command: 'pnpm exec vitest run src/browser-boundary.test.ts',
      sourceRefs: [platformRef('filer.core/src/browser-boundary.test.ts')],
      verifies: ['filer.core browser exports remain free of Node-only imports.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.folder-supply-demand',
      title: 'Share and mount a folder via Supply/Demand',
      purpose: 'Create canonical Glue-signed ONE Groups via folders:createGroup (createSignedGlueGroup in one/glue.core), create versioned owned folders under /Files, share them with a Person, living ONE Group, or pinned HashGroup via typed Supply/Demand, and mount accepted peer folders under /Freigaben/<owner>/<folder> with cryptographic WriterPolicy enforcement.',
      triggerHints: ['An owner creates or shares a folder under /Dateien, or a trusted peer or IoM device demands an available folder supply.'],
      inputRequirements: ['Initialized owner identity, AssemblyPlan, and FolderSupplyDemandCoordinator', 'Trusted peer or canonical ONE Group / HashGroup audience'],
      steps: [
        {id: 'create', title: 'Create an owned FilerFolder', actorRole: 'Folder owner and AssemblyFilerFolderCommitter', intent: 'Initialize a stable (owner, folderKey) FilerFolder under /Dateien with a signed Assembly genesis and initial WriterPolicy.'},
        {id: 'publish', title: 'Publish typed folder Supply', actorRole: 'FolderSupplyDemandPlan', intent: 'Store a FolderSupplySpec targeting a Person, living ONE Group, or HashGroup with read or write mode and visibility.'},
        {id: 'demand', title: 'Evaluate peer or IoM Demand', actorRole: 'FolderSupplyDemandCoordinator', intent: 'Match incoming FolderDemandSpec against trust level, mode, and resolved group membership fail-closed.'},
        {id: 'mount', title: 'Grant root access and mount /Freigaben', actorRole: 'Coordinator and MountedFoldersFileSystem', intent: 'Grant single-root IdAccess, advance WriterPolicy for write matches, and project the folder under /Freigaben/<owner>/<folder>.'},
      ],
      outputContracts: ['Untrusted or non-member demanders are denied and receive no root access.', 'Write-mode turns enforce cryptographic WriterPolicy and causal Assembly predecessors.'],
      verificationChecks: ['IoM and Group supplies enforce trust, mode, and audience membership before granting root access or writer rights.', 'Withdrawing a supply or demand cleanly unmounts or stops new grants without corrupting owned entries.'],
      sourceRefs: [platformRef('filer.core/src/FilerFolder.ts'), platformRef('filer.core/src/FolderSupplyDemandPlan.ts'), platformRef('filer.core/src/MountedFoldersFileSystem.ts'), platformRef('filer.runtime/src/filer/FolderSupplyDemandCoordinator.ts'), platformRef('filer.runtime/src/filer/AssemblyFilerFolderCommitter.ts'), platformRef('filer.runtime/src/filer/FilerFolderOperations.ts')],
    },
    evidence: [{
      id: 'filer.test.folder-supply-demand-plan', kind: 'test', cwd: '../one/packages/filer.core',
      command: 'pnpm exec vitest run src/FilerFolder.test.ts src/FolderSupplyDemandPlan.test.ts src/MountedFoldersFileSystem.test.ts',
      sourceRefs: [platformRef('filer.core/src/FilerFolder.test.ts'), platformRef('filer.core/src/FolderSupplyDemandPlan.test.ts'), platformRef('filer.core/src/MountedFoldersFileSystem.test.ts')],
      verifies: ['FilerFolder versioning, FolderSupplySpec/FolderDemandSpec matching with Person/Group/HashGroup audiences, and /Dateien + /Freigaben mounting.'],
    }, {
      id: 'filer.test.folder-supply-demand-integration', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec vitest run src/folder-supply-demand.integration.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/folder-supply-demand.integration.test.ts'), platformRef('filer.runtime/src/filer/FolderSupplyDemandCoordinator.ts'), platformRef('filer.runtime/src/filer/AssemblyFilerFolderCommitter.ts')],
      verifies: ['End-to-end signed Assembly<FilerFolder> commits, WriterPolicy enforcement across IoM and Group audiences, fail-closed admission, and withdrawal.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.git-folder-sync',
      title: 'Bind and share a Git repository as a generic Filer folder',
      purpose: 'Materialize a remote Git repository (e.g. GitHub) or monorepo subpath into a generic FilerFolder via sandbox-safe HTTPS fetch, commit signed Assembly turns incrementally, and share the folder with peers or trusted Glue groups with zero Git coupling on receivers.',
      triggerHints: ['An owner invokes folders:bindGitRepo or folders:syncGitFolder to publish a Git repository or subpath as a shared Filer folder.'],
      inputRequirements: ['Initialized owner identity and FolderSupplyDemandCoordinator', 'GitHub repository URL or owner/repo shorthand, branch/ref, optional subpath, and optional bearer token for private repos'],
      steps: [
        {id: 'bind', title: 'Bind repo metadata locally', actorRole: 'GitFolderSyncPlan', intent: 'Validate remote URL, ref, and traversal-safe subpath, storing an owner-local GitFolderBinding without persisting credentials.'},
        {id: 'fetch', title: 'Resolve commit and changed blobs over HTTPS', actorRole: 'GitTreeProvider', intent: 'Resolve the remote commit and recursive tree over HTTPS (no /usr/bin/git subprocess), fetching only blobs whose Git SHA changed.'},
        {id: 'commit', title: 'Materialize working tree into FilerFolder', actorRole: 'AssemblyFilerFolderCommitter', intent: 'Store content-addressed BLOBs and FilerStoredEntry objects (excluding .git/) and commit one atomic signed Assembly<FilerFolder> turn.'},
        {id: 'share', title: 'Share generically via Supply/Demand', actorRole: 'FolderSupplyDemandCoordinator', intent: 'Serve the resulting generic FilerFolder under /Dateien and to trusted peers or Glue groups under /Freigaben/<owner>/<folder>.'},
      ],
      outputContracts: ['GitFolderBinding stays strictly owner-local and is denied on inbound CHUM.', 'Remote peers read normal files under /Freigaben with zero Git tooling or credentials.', 'Unchanged Git commits and unchanged file SHAs skip redundant blob downloads and commits.'],
      verificationChecks: ['URL parsing and subpath normalization reject traversal and .git paths.', 'createGitHubTreeProvider resolves commits, subpaths, and raw blobs over fetch without shelling out.', 'End-to-end Git bind + Group supply syncs updated commits cleanly to /Freigaben.'],
      sourceRefs: [platformRef('filer.core/src/GitFolderBinding.ts'), platformRef('filer.runtime/src/filer/FolderSupplyDemandCoordinator.ts'), platformRef('filer.runtime/src/filer/FilerFolderOperations.ts'), platformRef('filer.runtime/src/config.ts')],
    },
    evidence: [{
      id: 'filer.test.git-folder-binding', kind: 'test', cwd: '../one/packages/filer.core',
      command: 'pnpm exec vitest run src/GitFolderBinding.test.ts src/browser-boundary.test.ts',
      sourceRefs: [platformRef('filer.core/src/GitFolderBinding.test.ts'), platformRef('filer.core/src/GitFolderBinding.ts'), platformRef('filer.core/src/browser-boundary.test.ts')],
      verifies: ['GitHub URL/subpath validation, sandbox-safe fetch tree/blob resolution, incremental blob reuse, updates, deletions, and browser-safe zero-Node exports.'],
    }, {
      id: 'filer.test.git-folder-group-share', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec vitest run src/folder-supply-demand.integration.test.ts src/config.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/folder-supply-demand.integration.test.ts'), platformRef('filer.runtime/src/config.test.ts'), platformRef('filer.runtime/src/filer/FolderSupplyDemandCoordinator.ts')],
      verifies: ['End-to-end Git repo subpath binding into signed Assembly<FilerFolder>, Group Supply/Demand sharing into /Freigaben, incremental v2 Git sync, and owner-local GitFolderBinding CHUM denial.'],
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
      sourceRefs: [platformRef('filer.core/src/FilesObjectPlan.ts'), platformRef('filer.core/src/ObjectFolderFileSystem.ts'), platformRef('filer.runtime/src/filer/HeadlessObjectsEndpoint.ts'), platformRef('filer.core/src/SharingJournalFileSystem.ts')],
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
      sourceRefs: [platformRef('filer.core/src/AcceptedSharesProjection.ts'), platformRef('filer.runtime/src/filer/AcceptedSharesProjection.ts'), ref('scripts/integration/test-files-chum.mjs'), ref('scripts/integration/test-vger-integration.mjs'), ref('scripts/integration/test-akte-integration.mjs')],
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
      purpose: 'Serve accepted content from the local native SQLite catalog on iOS and Android even while the Expo UI is inactive.',
      triggerHints: ['The Files projection head changes while the mobile domain is visible.'],
      inputRequirements: ['Authenticated owner and instance', 'Registered domain and accepted share head or withdrawal'],
      steps: [
        {id: 'head', title: 'Observe the share head', actorRole: 'Expo host', intent: 'Serialize refreshes for the local owner and load the committed snapshot or withdrawal.'},
        {id: 'stage', title: 'Stage changed rows', actorRole: 'ProjectionPublisher', intent: 'Resolve content references while checking the captured source anchor.'},
        {id: 'publish', title: 'Advance the checkpoint', actorRole: 'Native database', intent: 'Commit rows and deletions against the expected checkpoint and notify readers.'},
        {id: 'read', title: 'Read through the native provider', actorRole: 'System file browser', intent: 'Resolve the item and its file reference from the committed iOS App Group or Android SAF catalog.'},
      ],
      outputContracts: ['Failed publication preserves the previous checkpoint.', 'Withdrawing the last share clears a visible standalone catalog.'],
      verificationChecks: ['Full and incremental publications yield exact file digests.', 'Stale source anchors fail.', 'The standalone domain stays registered on withdrawal.'],
      sourceRefs: [ref('one.filer.expo/src/runtime/Model.ts'), platformRef('filer.expo/src/share-receiver.ts'), platformRef('filer.expo/src/host.ts'), platformRef('filer.expo/src/ProjectionPublisher.ts'), platformRef('filer.expo/ios/AppGroupSQLiteBackend.swift'), platformRef('filer.expo/android/src/main/java/one/refinio/filer/OneFilerDocumentsProvider.kt')],
    },
    evidence: [{
      id: 'filer.test.native-catalog', kind: 'test', cwd: '../one/packages/filer.expo',
      command: 'node --test test/projection.test.mjs test/filer-withdrawal-keep-domain.test.mjs test/filer-share-receiver.test.mjs test/instance-migration.test.mjs test/ios-plugin.test.mjs test/android-plugin.test.mjs',
      sourceRefs: [platformRef('filer.expo/test/projection.test.mjs'), platformRef('filer.expo/test/filer-withdrawal-keep-domain.test.mjs'), platformRef('filer.expo/test/filer-share-receiver.test.mjs'), platformRef('filer.expo/test/instance-migration.test.mjs'), platformRef('filer.expo/test/ios-plugin.test.mjs'), platformRef('filer.expo/test/android-plugin.test.mjs')],
      verifies: ['SQLite publication, checkpoint preservation, share admission, file digests, standalone domain withdrawal, and iOS/Android Expo plugin wiring.'],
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
      purpose: 'Read a patient record through the verified Edda or Flexibel owner view on desktop and Expo mobile.',
      triggerHints: ['An owner publishes or retires a clinical view for the local audience, or enrolls a canonical patient identity on Expo.'],
      inputRequirements: ['Accepted owner selection or signed clinical evidence for a managed local identity', 'Registered HealthClinicalRecipes, RoleTrustRecipes, PersonalTrustRecipes, and IssuerKeyLifecycleRecipes'],
      steps: [
        {id: 'select', title: 'Resolve the selection', actorRole: 'Filer runtime or Expo Model', intent: 'Select the current owner-published clinical view across primary and enrolled alternate local identities.'},
        {id: 'verify', title: 'Verify clinical evidence', actorRole: 'Health acceptance owner', intent: 'Verify Signature -> ClinicalDataCertificate / DirectCareEncounterCertificate -> author Keys and keep missing prerequisites pending.'},
        {id: 'project', title: 'Expose the health sections', actorRole: 'Health surface', intent: 'Build Studies, Patients, Questionnaires, and Certificates views (summary.html, FHIR JSON, trend SVG/PNG, CSV/XLSX, one/) from verified records.'},
      ],
      outputContracts: ['Patients exposes read-only record summaries and exports.', 'A full retirement hides the last automatic health mount.'],
      verificationChecks: ['Pending pins trigger completion on arrival.', 'Current records survive restart and shrink with a replacement or retirement.', 'Expo renders verified clinical evidence under /Gesundheit into Apple Files / Android SAF and DatatypeFilePreviewModal.'],
      sourceRefs: [platformRef('filer.runtime/src/filer/AcceptedHealthProjection.ts'), platformRef('health.core/src/health-filer-projection.ts'), platformRef('filer.expo/src/share-receiver.ts'), platformRef('filer.expo/src/instance-migration.ts'), ref('one.filer.expo/src/runtime/mobile-catalog-sources.ts'), ref('one.filer.expo/ios-ui/components/DatatypeFilePreviewModal.tsx')],
    },
    evidence: [{
      id: 'filer.test.health-projection', kind: 'test', cwd: '../one/packages/filer.runtime',
      command: 'pnpm exec jest --runInBand --runTestsByPath src/filer/AcceptedHealthProjection.test.ts',
      sourceRefs: [platformRef('filer.runtime/src/filer/AcceptedHealthProjection.test.ts')],
      verifies: ['Owner selection, verified evidence, pending arrivals, section reads and retirement across restart.'],
    }, {
      id: 'filer.test.mobile-health-projection', kind: 'test', cwd: 'one.filer.expo',
      command: 'node --test test/mobile-catalog-sources.test.mjs test/model-lifecycle.test.mjs',
      sourceRefs: [ref('one.filer.expo/test/mobile-catalog-sources.test.mjs'), ref('one.filer.expo/test/model-lifecycle.test.mjs')],
      verifies: ['Expo registers clinical + trust recipes, accepts multi-identity clinical batches without self-trigger loops, and projects verified Flexibel clinical evidence into /Gesundheit.'],
    }],
  },
  {
    journey: {
      id: 'filer.flow.model-weights',
      title: 'Publish, share, and hydrate model weights',
      purpose: 'Distribute multi-gigabyte chunked model weight revisions over CHUM with metadata-only browsing, on-demand range reads, and resumable verified pinning.',
      triggerHints: ['An operator publishes a model snapshot, shares it with a peer, reads an unpinned range, or pins the complete revision under /ONE/System/models.'],
      inputRequirements: ['Source snapshot within allowedRoot boundary', 'Authenticated peer CHUM connection'],
      steps: [
        {id: 'publish', title: 'Publish chunked revision', actorRole: 'ModelWeightsPlan', intent: 'Chunk snapshot files into verified 4 MiB BLOBs and store immutable ModelWeightRevision metadata.'},
        {id: 'share', title: 'Share revision metadata and bulk root', actorRole: 'Publisher', intent: 'Grant revision and bulk IdAccess so background CHUM imports metadata without bulk chunks.'},
        {id: 'hydrate', title: 'Hydrate requested range on demand', actorRole: 'ModelWeightsFileSystem', intent: 'Fetch and hash-verify only chunks intersecting an unpinned byte range within bounded 1 MiB reads.'},
        {id: 'pin', title: 'Pin and verify complete revision', actorRole: 'Recipient ModelWeightsPlan', intent: 'Resume missing chunks, verify chunk and whole-file SHA-256 hashes, and commit offline pin for onward sharing.'},
      ],
      outputContracts: ['Symlink escapes outside allowedRoot are rejected.', 'Corrupted chunks or altered chunk manifests fail visibly.', 'Pinned revisions serve offline and share onward without the original publisher.'],
      verificationChecks: ['Metadata-only sharing avoids eager bulk transfer.', 'Interrupted pins resume using verified chunks and pass full-file hash checks.'],
      sourceRefs: [ref('docs/model-weights.md'), platformRef('llm.one/src/services/ModelWeightsPlan.ts'), platformRef('filer.runtime/src/filer/ModelWeightsFileSystem.ts'), platformRef('filer.runtime/src/filer/ModelWeightsOperations.ts'), ref('scripts/test-model-weights-integration.mjs')],
    },
    evidence: [{
      id: 'filer.protocol.model-weights', kind: 'protocol', cwd: '.',
      command: 'node scripts/test-model-weights-integration.mjs',
      sourceRefs: [ref('scripts/test-model-weights-integration.mjs'), ref('scripts/model-weights-integration-worker.mjs')],
      verifies: ['Stable publication, symlink-boundary rejection, metadata-only sharing, selective range reads, resumed pinning, restart offline read, corruption rejection, and onward sharing.'],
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
  {
    journey: {
      id: 'filer.flow.desktop-update',
      title: 'Verify and install a desktop application update',
      purpose: 'Check for direct desktop releases, verify signed release manifests and DMG digests, and defer App Store builds to the store.',
      triggerHints: ['A person chooses Check for Updates in macOS MenuBarApp or the automatic 6-hour check triggers.'],
      inputRequirements: ['Pinned release root public key', 'Signed manifest URL and distribution channel'],
      steps: [
        {id: 'check', title: 'Check update channel and manifest', actorRole: 'UpdateManager', intent: 'Defer App Store installs to macappstore:// or fetch the bounded direct release manifest.'},
        {id: 'verify', title: 'Verify manifest signature chain', actorRole: 'ReleaseManifestVerifier', intent: 'Validate root fingerprint, Ed25519 signature, and semantic version ordering.'},
        {id: 'download', title: 'Download and hash-verify artifact', actorRole: 'StreamingDownload', intent: 'Stream the DMG with progress and cancellation and check its exact SHA-256 digest.'},
        {id: 'install', title: 'Offer verified install', actorRole: 'MenuBarApp', intent: 'Expose Install Verified Update only after manifest and artifact verification succeed.'},
      ],
      outputContracts: ['Tampered manifests or digest mismatches never offer installation.', 'App Store builds never self-update outside the store.'],
      verificationChecks: ['Manifest verifier rejects invalid signatures, untrusted roots, and downgrades.', 'UpdateManager handles cancellation, digest failure, and App Store deferral.'],
      sourceRefs: [ref('one.provider/Sources/OneFilerHost/UpdateManager.swift'), ref('one.provider/Sources/OneFilerHost/ReleaseManifestVerifier.swift'), ref('one.provider/Sources/OneFilerHost/MenuBarApp.swift'), ref('windows/FilerDesktop.cs')],
    },
    evidence: [{
      id: 'filer.test.macos-release-verifier', kind: 'test', cwd: '.',
      command: 'swift test --package-path one.provider --filter ReleaseManifestVerifierTests',
      sourceRefs: [ref('one.provider/Tests/OneFilerTests/ReleaseManifestVerifierTests.swift'), ref('one.provider/Sources/OneFilerHost/ReleaseManifestVerifier.swift')],
      verifies: ['Manifest signature chain, root key pinning, expiry, and semantic version checks fail closed on tampered inputs.'],
    }, {
      id: 'filer.test.macos-update-manager', kind: 'test', cwd: '.',
      command: 'swift test --package-path one.provider --filter UpdateManagerTests',
      sourceRefs: [ref('one.provider/Tests/OneFilerTests/UpdateManagerTests.swift'), ref('one.provider/Sources/OneFilerHost/UpdateManager.swift')],
      verifies: ['Direct update state machine, verified DMG digest check, download cancellation, and App Store channel deferral.'],
    }, {
      id: 'filer.test.windows-signed-updater', kind: 'test', cwd: '.',
      command: 'node --test scripts/test-windows-updater.mjs',
      sourceRefs: [ref('scripts/test-windows-updater.mjs'), ref('windows/release-verifier.mjs'), ref('windows/FilerDesktop.cs')],
      verifies: ['Windows release-verifier enforces pinned Ed25519 root, certificate validity window, Merkle proofs, allowed host, and exact SHA-256 download digest.'],
    }],
  },
];

/** @type {import('../one/packages/source.core/dist/app-book.js').AppBookCatalog} */
export const FILER_APP_BOOK_CATALOG = {
  book: {
    name: 'filer', title: 'Filer', kind: 'workspace',
    description: 'Filer platform entry points, cross-platform gap matrix, identity enrollment, file/device/surface/model-weight journeys, native projections, folder settings, and signed updates.',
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
