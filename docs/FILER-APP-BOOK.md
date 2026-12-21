# Filer App Book

Filer exposes ONE content, datatype surfaces, devices and shared releases across five platform targets: **macOS**, **Windows**, **Linux**, **Expo (iOS and Android)**, and **Browser / HTML**. macOS, Windows, and Linux share the canonical `filer.runtime` (`FilerGlueRuntime` + `NativeFilerMount`) desktop host. Expo runs ONE in-process and publishes a native offline-readable SQLite catalog for Apple Files and Android DocumentsProvider alongside in-app owned `/Files` import. Browser ships the `filer.one` landing page, the standalone `@refinio/filer.browser` SPA staged at `/app/`, reusable React explorer components (`filer.ui` with sandboxed HTML/SVG and multi-sheet `.xlsx`/`.csv` Quick Look grids), portable browser projection exports, and offline CSP-locked HTML datatype facets.

The **settings Book** stores each instance’s configuration in `TargetSettings`. On desktop, you can edit folder visibility preferences through `folders.json`. The ONE Platform App Book covers the underlying storage, access and capability-matching rules that Filer relies on. [ONE Platform App Book](../../one/packages/one.headless/ONE-APP-BOOK.md)

## Platform entry points

### Linux

```mermaid
flowchart TD
    host["linux/host.mjs or scripts/linux-filer.mjs (--glue-enroll loopback or mount)"] --> runtime["runFilerGlueHost boots FilerGlueRuntime"]
    runtime --> mount["NativeFilerMount binds IFSFuse3Provider"]
    mount --> fuse3["one.fuse3 IFSFuse3Provider (EventEmitter, bounded reads, staged writes, refresh)"]
    fuse3 --> fs["FilerRuntime mount registry, surfaces, and domain filesystems"]
    fs -->|Committed changes| refresh["Invalidate containers via NativeFilerMount"]
    legacy["Legacy one.filer CLI (fuse-native)"] -.->|Retained for legacy tests only| oldfs["Legacy one.models filesystems"]
```

Linux now wires `one.fuse3` (`IFSFuse3Provider`, implementing `NativeProvider` with bounded `filer.core/reads`, staged local writes, `refresh`, and `'operationError'` events) directly into `FilerGlueRuntime` and `NativeFilerMount` via `linux/host.mjs` and `scripts/linux-filer.mjs`, including `--glue-enroll` loopback passkey enrollment. The legacy `one.filer` (`fuse-native`) CLI remains intact for backwards-compatible desktop tests while canonical Linux runs on `filer.runtime`. Live kernel FUSE3 mount smoke testing requires a Linux host with `libfuse3-dev`. [Canonical Linux host](../linux/host.mjs) · [Linux launcher](../scripts/linux-filer.mjs) · [FUSE3 provider](../one.fuse3/IFSFuse3Provider.js) · [Linux host tests](../scripts/test-linux-host.mjs) · [Legacy CLI](../one.filer/src/commands/start.ts)

### Windows

```mermaid
flowchart TD
    app["FilerDesktop tray host (DPAPI config, Devices Mount/Unmount, loopback Glue auth)"] --> host["windows/host.mjs starts runFilerGlueHost"]
    host --> mount["NativeFilerMount binds FilerGlueRuntime and provider factory"]
    explorer["Windows Explorer"] --> proj["Async ProjFS callbacks in IFSProjFSProvider (+ fetchThumbnail bridge)"]
    mount --> proj
    proj --> fs["FilerRuntime mount registry, surfaces, and domain filesystems"]
    fs -->|Committed changes| refresh["Invalidate affected native placeholders via NativeFilerMount"]
    app -->|Updates submenu| verifier["windows/release-verifier.mjs (Ed25519 + Merkle + SHA-256 verified installer)"]
```

Explorer reads through native ProjFS (`native_provider.cpp` / `IFSProjFSProvider.js`) with bounded memory (`ReadBudget`), 64-bit file sizes above 4 GiB, placeholder invalidation, and a bounded `fetchThumbnail` provider bridge for future Shell `IThumbnailProvider` COM integration. `FilerDesktop.cs` launches Node over private pipes, protects secrets with DPAPI, manages Devices (including Mount/Unmount via `filer:performAction`, Refresh, Rename, Forget), drives `glue.one` passkey enrollment over `127.0.0.1` loopback, and verifies signed releases via `windows/release-verifier.mjs` matching macOS’s Ed25519 + Merkle + SHA-256 contract. [Desktop launcher](../windows/FilerDesktop.cs) · [Release verifier](../windows/release-verifier.mjs) · [Installer](../windows/OneFiler.iss) · [Packaged host](../windows/host.mjs) · [Development launcher](../scripts/windows-filer.mjs) · [Native mount](../../one/packages/filer.runtime/src/filer/NativeFilerMount.ts) · [ProjFS provider](../one.projfs/IFSProjFSProvider.js) · [Windows update notes](windows-update.md)

### macOS

```mermaid
flowchart TD
    menubar["OneFilerHost MenuBarApp (multi-domain RuntimePool, ASWebAuthenticationSession, UpdateManager)"] --> host["RuntimeService over authenticated App Group socket"]
    host -->|Private stdio operations| runtime["Bundled Node and FilerGlueRuntime"]
    finder["Finder"] --> ext["NSFileProviderReplicatedExtension + NSFileProviderThumbnailing (ONEBridge)"]
    ext --> host
    runtime --> fs["FilerRuntime mount registry, surfaces, and domain filesystems"]
    fs -->|Changed containers| wake["Signal native working-set and container enumerators"]
    wake -->|Request changes since anchor| ext
    ext -->|fetchThumbnail RPC| thumbs["SurfaceFileSystem and FotosThumbnail"]
    menubar -->|Signed manifest + verified DMG| updates["Direct self-update or App Store handoff"]
```

`OneFilerHost` owns one or more bundled Node runtimes (`RuntimePool`) and serves the sandboxed File Provider extension over an authenticated App Group socket. Runtime operations resolve item identities, content, native Finder thumbnails (`NSFileProviderThumbnailing`), custom `/ONE/devices` mount actions, and container anchors. A change to a published root can expire an old working-set anchor and trigger fresh enumeration. `UpdateManager` verifies signed release manifests and downloads verified DMGs for direct builds. [File Provider](../one.provider/Sources/OneFiler/FileProviderExtension.swift) · [ONEBridge](../one.provider/Sources/OneFiler/ONEBridge.swift) · [Menu bar host](../one.provider/Sources/OneFilerHost/MenuBarApp.swift) · [Host service](../one.provider/Sources/OneFilerHost/RuntimeService.swift) · [Node process](../one.provider/Sources/OneFilerHost/NodeRuntimeProcess.swift) · [Shared host](../../one/packages/filer.runtime/src/host.ts) · [Published working set](../../one/packages/filer.runtime/src/filer/PublishedWorkingSet.ts)

### Expo

```mermaid
flowchart TD
    app["Expo app: Glue mobile auth or local sign-in"] --> model["ONE in-process: MultiUser, ensureInstanceReverseMaps backfill, SettingsPlan, LeuteModel, ChannelManager, TopicModel, FilesFileSystem"]
    model --> receiver["Install multi-identity startFilerShareReceiver + Glue, Chat, Filer, Health, Role/Personal Trust recipes before CHUM starts"]
    receiver --> sources["buildFilerMobileCatalog: /Files (owned + shares), /Chats (TopicModel + glue.one feeds), /contacts (excluding presence authority), /Gesundheit (verified Flexibel/Edda clinical cuts)"]
    sources --> surfaces["Render datatype surfaces (ChatTopicSurface, ContactSurface, createHealthFilerProjection) + pure-JS CSV + zero-copy BLOBs via buildMobileCatalog"]
    surfaces --> host["startFilerCatalogHost skips unchanged fingerprints, batches CHUM imports, and commits ProjectionPublisher"]
    surfaces --> explorer["In-app FilesTab explorer (paired peers + own alternate identities) + DatatypeFilePreviewModal (chat bubbles, clinical HTML/SVG/CSV/FHIR, vCards, images, JSON)"]
    model --> discovery["LAN mDNS (Bonjour / Zeroconf) + Glue presence + RuntimeSupply"]
    qr["One-shot QR scanner (iOS AVFoundation / Android ML Kit) or paste"] --> envelope["Parse once into typed ParsedInvitationEnvelope (IoM / IoP / canonical device-enrollment)"]
    envelope --> model
    model --> iomSettings["Watch incoming TargetSettings (filer.folders) for IoM reconciliation"]
    ios["iOS File Provider (App Group group.one.filer)"] --> catalog["Committed SQLite catalog, materialized rendered facets, and zero-copy BLOBs"]
    android["Android DocumentsProvider (app-private SAF + thumbnails)"] --> catalog
    host --> catalog
    app -.->|Deferred gates| gaps["Native File Provider write-back, background CHUM scheduler, QuicVC, Android APK smoke"]
```

The mobile app owns synchronization (including full `glue.one` subtree/manifest recipes `GlueFeedSubtreeRecipes`, `DemandChainRecipes`, `GlueDeviceDelegationRecipes`, `CubeCoreRecipes`, `FilesObjectRecipes`, plus `HealthClinicalRecipes`, `RoleTrustRecipes`, `PersonalTrustRecipes`, and `TagCoreRecipes`), quiescent additive Instance reverse-map migration and historical object backfill on boot (`ensureInstanceReverseMaps` via `publishInstanceReverseMapMigration` + `indexExistingObjectReferences`, so upgraded installations index newly added types such as `ClinicalDataCertificate` and `GlueTrieSubtreeManifest` without wiping storage), discovery, QR/URL pairing and canonical device enrollment (`ensureCompleteIdentityForMyself` → `acceptDeviceEnrollment`), in-app owned `/Files` import (`FilesFileSystem`), and incoming `TargetSettings` (`filer.folders`) IoM reconciliation. Glue infrastructure authority (`authority@glue.one` / `authorityPersonId`) is excluded from paired peer lists, `deviceSupply` peer grants, and `/contacts`, while own enrolled identities (`This person`, e.g. `p1@flexibel.one`) and live connected peers render without background refresh spinner flapping. On iOS, `withIosNativeQrCamera` keeps `ExpoCamera` on native `AVFoundation` QR detection without linking the optional `ZXingObjC` companion pod, while Android keeps ML Kit barcode scanning enabled. `startFilerCatalogHost` + `buildMobileCatalog` batch CHUM arrivals via `onChumImportBatch` across all managed local identities, ignore self-written `FilerProjectionHead` (`filer-mobile-catalog`) heads, skip unchanged SQLite commits by catalog fingerprint, and project `/Files` (owned + accepted shares), `/Chats` (`TopicModel` chats plus synced `glue.one` feeds via `ChatTopicSurface`), `/contacts` (`LeuteModel` via `ContactSurface`), and `/Gesundheit` (verified Flexibel/Edda clinical cuts via `createHealthFilerProjection` → `Studies`, `Patients`, `Questionnaires`, `Certificates`) into BOTH the offline native SQLite catalog (`AppGroupSQLiteBackend` on iOS Apple Files and `OneFilerDocumentsProvider` on Android) AND the in-app `FilesTab` explorer with `DatatypeFilePreviewModal` per-datatype rendering (including clinical HTML summaries, SVG trends, CSV tables, and FHIR JSON). Native File Provider write-back, background CHUM refresh while suspended, direct QuicVC transport, and Android APK release verification remain follow-up gates. [Expo README](../one.filer.expo/README.md) · [Expo config](../one.filer.expo/app.json) · [iOS native QR camera plugin](../one.filer.expo/plugins/withIosNativeQrCamera.js) · [QR scanner modal](../one.filer.expo/ios-ui/components/InvitationQrScannerModal.tsx) · [Instance reverse-map migration](../../one/packages/filer.expo/src/instance-migration.ts) · [Surface projection](../../one/packages/filer.expo/src/surface-projection.ts) · [Catalog host](../../one/packages/filer.expo/src/catalog-host.ts) · [Mobile catalog sources](../one.filer.expo/src/runtime/mobile-catalog-sources.ts) · [Datatype preview modal](../one.filer.expo/ios-ui/components/DatatypeFilePreviewModal.tsx) · [Vendor sources](../one.filer.expo/.vendorrc.json) · [Expo entry](../one.filer.expo/app/_layout.tsx) · [Files tab](../one.filer.expo/app/%28tabs%29/files.tsx) · [Mobile model](../one.filer.expo/src/runtime/Model.ts) · [iOS backend](../../one/packages/filer.expo/ios/AppGroupSQLiteBackend.swift) · [Android provider](../../one/packages/filer.expo/android/src/main/java/one/refinio/filer/OneFilerDocumentsProvider.kt)

### Browser

```mermaid
flowchart TD
    landing["filer.browser static landing page (filer.one)"] --> stage["stage-release.mjs mounts built @refinio/filer.browser at /app/ and injects Open Filer link"]
    stage --> spa["@refinio/filer.browser React 19 SPA (Files, Devices, Settings)"]
    spa --> modes{"Browser FilerClient mode"}
    modes -->|Local workspace| local["BrowserLocalFilerClient (IndexedDB persistence, chunk reads, folder modes)"]
    modes -->|Remote node| remote["RemoteRpcFilerClient (JSON-RPC 2.0 POST /filer/rpc + Bearer auth)"]
    local --> explorer["Reusable FilerExplorer (@refinio/filer.ui)"]
    remote --> explorer
    explorer --> quicklook["QuickLook: native media, text/JSON, sandboxed HTML/SVG iframe, inline .xlsx/.csv sheet grids"]
    encoders["createBrowserSurfaceEncoders (pure-JS fflate + DOM canvas PNG, zero Node/WASM)"] --> spa
```

The standalone `@refinio/filer.browser` SPA now builds via `vite build --base /app/` and stages cleanly into `filer.one/app/` through `filer.browser/stage-release.mjs`. It ships both a local-first IndexedDB `BrowserLocalFilerClient` and an authenticated `RemoteRpcFilerClient` (`/filer/rpc`), pure-JS `fflate` + DOM `<canvas>` `createBrowserSurfaceEncoders`, Devices/pairing and `filer.folders` Settings tabs, and `@refinio/filer.ui`’s `FilerExplorer` + `QuickLook` (including sandboxed `<iframe sandbox="" srcDoc>` HTML/SVG views and interactive multi-sheet `.xlsx`/`.csv` tables). Chunked IndexedDB large-BLOB streaming and full in-browser CHUM/Glue passkey relay wiring remain follow-up enhancements. [Browser SPA](../../one/packages/filer.browser/src/App.tsx) · [Local client](../../one/packages/filer.browser/src/clients/BrowserLocalFilerClient.ts) · [Remote RPC client](../../one/packages/filer.browser/src/clients/RemoteRpcFilerClient.ts) · [Browser encoders](../../one/packages/filer.browser/src/clients/browser-encoders.ts) · [Landing page](../filer.browser/public/index.html) · [Release script](../filer.browser/deploy.sh) · [Staging script](../filer.browser/stage-release.mjs) · [Explorer](../../one/packages/filer.ui/src/components/FilerExplorer.tsx) · [Quick Look](../../one/packages/filer.ui/src/components/QuickLook.tsx)

## Platform matrix and missing pieces

**Where do all five platforms stand today, and what remains?**

```mermaid
flowchart LR
    core["Shared canonical core: filer.core, filer.runtime, domain surfaces"]
    core --> mac["macOS OneFilerHost + File Provider"]
    core --> win["Windows FilerDesktop + ProjFS + signed updater"]
    core --> lin["Linux linux/host.mjs + one.fuse3 + FilerGlueRuntime"]
    core --> expo["Expo mobile (iOS + Android SAF, multi-namespace host, owned /Files import)"]
    core --> web["Browser / HTML (@refinio/filer.browser SPA + filer.ui workbook/HTML QuickLook)"]
    mac -.->|Live gates| gates["OS/hardware gates: Finder thumb smoke, Windows ProjFS/COM shell, Linux kernel FUSE3, TestFlight/APK, QuicVC"]
    win -.->|Live gates| gates
    lin -.->|Live gates| gates
    expo -.->|Live gates| gates
    web -.->|Enhancements| webNext["In-browser CHUM/Glue passkey relay & chunked IndexedDB BLOBs"]
```

| Capability | macOS | Windows | Linux | Expo iOS | Expo Android | Browser / HTML |
| --- | --- | --- | --- | --- | --- | --- |
| Canonical `FilerGlueRuntime` / `filer.core` | Shipped | Shipped | Shipped (`linux/host.mjs` + `one.fuse3`) | In-process `Model.ts` + `FilesFileSystem` | In-process `Model.ts` + `FilesFileSystem` | Shipped (`@refinio/filer.browser` SPA) |
| `glue.one` sign-in & enrollment | Shipped (`ASWebAuthenticationSession`) | Shipped (`127.0.0.1` loopback) | Shipped (`--glue-enroll` loopback) | Shipped (mobile canonical auth) | Shipped (mobile canonical auth) | Local / Remote RPC auth (Glue passkey popup TBD) |
| `/Files` read/write + `/Files/Geteilt` | Shipped (RW + RO shares) | Shipped (RW + RO shares) | Shipped (staged FUSE3 writes + shares) | Owned import in-app + RO Apple Files | Owned import in-app + RO Android SAF | Shipped (local IndexedDB + remote RPC) |
| `/Dateien` & `/Freigaben` folder Supply/Demand | Shipped (`MenuBarApp` Share/Pending + Finder Accept/Decline + `folders:*`) | Shipped (`FilerDesktop` Shares & GitHub tab + nested `/Freigaben` ProjFS) | Shipped (`filer.runtime`) | Planned (UI + catalog wiring) | Planned (UI + catalog wiring) | Planned (Share/Mount UI specced) |
| Git repo → generic `FilerFolder` integration | Shipped (`MenuBarApp` Share/Sync GitHub Repo, sandbox-safe HTTPS) | Shipped (`FilerDesktop` Share/Sync GitHub Repo + tray menu) | Shipped (`filer.runtime`) | Consumes shared `/Freigaben` generically | Consumes shared `/Freigaben` generically | Shipped (`filer.core` zero-Node `GitFolderSyncPlan`) |
| `/Bilder`, `/Chats`, `/contacts`, `/Gesundheit` | Shipped | Shipped | Shipped (via `FilerGlueRuntime`) | `/Chats`, `/contacts`, `/Gesundheit` rendered + Apple Files | `/Chats`, `/contacts`, `/Gesundheit` rendered + Android SAF | Via remote RPC + Quick Look HTML/SVG/XLSX |
| Native OS thumbnails (`fetchThumbnail`) | Wired (manual Finder check open) | JS bridge wired (COM shell shim TBD) | Pending desktop thumbnailer | Wired (`AppGroupSQLiteBackend`) | Wired (`openDocumentThumbnail`) | `useFilerThumbnail` + Quick Look |
| `/ONE/devices` discovery & Slice 2 mount | Shipped (`DeviceMountedSubtreeFileSystem`) | Shipped (+ Mount/Unmount UI buttons) | Shipped (via `FilerGlueRuntime`) | Discovery + QR/URL pairing + canonical device enrollment | Discovery + QR/URL pairing + canonical device enrollment | Devices & pairing tab shipped |
| `/ONE/System/models` (model weights) | Shipped | Shipped | Shipped (via `FilerGlueRuntime`) | Not targeted | Not targeted | Not targeted (IndexedDB whole-BLOB limit) |
| `filer.folders` settings & IoM sync | Shipped (`folders.json`) | Shipped (`folders.json`) | Shipped (`folders.json`) | Local + incoming IoM reconciliation | Local + incoming IoM reconciliation | Shipped (Settings tab + `folders.json`) |
| Direct LAN transport (QuicVC) | **Remaining** (comm-server relay) | **Remaining** (comm-server relay) | **Remaining** (comm-server relay) | **Remaining** (mDNS + relay) | **Remaining** (mDNS + relay) | WebRTC/relay only |
| Signed self-update & distribution | Shipped (`UpdateManager`) | Shipped (`release-verifier.mjs` + Updates menu) | Native package / systemd TBD | TestFlight shipping (dSYM-verified Release archives) | Play / APK release handoff open | Cloudflare Pages `deploy.sh` ready |

### Remaining external and follow-up gates

- **Hardware & OS-specific verification:** Live macOS Finder thumbnail smoke test on `/contacts` and `/Bilder`, live Windows ProjFS + `csc.exe` build & Windows Shell `IThumbnailProvider` COM shim, live Linux kernel `libfuse3` mount verification, and signed iOS TestFlight / Android device smoke tests.
- **Transport & mobile follow-ups:** Direct LAN QuicVC transport across desktop/mobile, Expo Phase 4 native File Provider write-back, background CHUM refresh while mobile is suspended, and per-channel trust CHUM gating.
- **Browser & sibling app follow-ups:** In-browser CHUM + `glue.one` passkey relay login inside `@refinio/filer.browser`, chunked IndexedDB storage for multi-gigabyte BLOBs, end-user folder Share/Mount UI on top of `folders:*` (including Glue trusted group consumption via `folders:listGroups`), Phase 2 bidirectional Git PR-branch write-back on top of `GitFolderSyncPlan`, and M1–M3 sibling app surface adoption in VGER, Fotos, and Edda. [Datatype surfaces](datatype-surfaces.md) · [Surface rollout plan](surface-app-rollout-plan.md) · [Windows update notes](windows-update.md) · [Expo README](../one.filer.expo/README.md)

## Sign in and enroll a Filer instance with glue.one

**How does a person bind a new or returning Filer device to their glue.one identity without exposing private keys to the native shell?**

```mermaid
flowchart TD
    start["Choose Sign in with glue.one (macOS, Windows, Linux, or Expo)"] --> auth{"Platform auth transport?"}
    auth -->|macOS| deeplink["ASWebAuthenticationSession with refinio42:// callback"]
    auth -->|Windows / Linux| loopback["System browser with 127.0.0.1 loopback server"]
    auth -->|Expo iOS / Android| mobileAuth["WebBrowser auth session + SecureStore session"]
    deeplink --> verify["Verify authority proof and passkey enrollment receipt inside runtime"]
    loopback --> verify
    mobileAuth --> verify
    verify -->|Invalid or cancelled| fail["Abort enrollment and preserve prior state"]
    verify -->|Valid| enroll["Install instance keys, bind glue settings, and store DPAPI / Keychain / SecureStore secret"]
    enroll --> boot["Boot FilerGlueRuntime or Expo Model with same-owner IoM and trusted contacts"]
```

Private cryptographic keys never cross the native UI boundary on desktop: macOS passes only the public auth URL and `refinio42://glue-auth-result` callback between `GlueEnrollmentSession.swift` and Node’s `createDeepLinkEnrollmentTransport`; Windows (`windows/host.mjs --glue-enroll`) and Linux (`linux/host.mjs --glue-enroll`) use `createLoopbackEnrollmentTransport` over an ephemeral `127.0.0.1` port. On Expo, `createMobileCanonicalGlueAuth` installs supplied keys on first enrollment, restores saved sessions from `SecureStore` on returning launches, and requires re-authentication if local ONE storage was wiped. [Desktop enrollment](../../one/packages/filer.runtime/src/glue-enrollment.ts) · [macOS session](../one.provider/Sources/OneFilerHost/GlueEnrollmentSession.swift) · [Windows desktop host](../windows/FilerDesktop.cs) · [Linux host](../linux/host.mjs) · [Expo Glue login](../one.filer.expo/ios-ui/services/glue-login.ts) · [Expo boot entry](../one.filer.expo/app/_layout.tsx)

## Import a file and reopen its bytes

**What happens when I drop a file into Filer and open it again tomorrow?**

```mermaid
flowchart TD
    drop["Drop or import a file under /Files (macOS, Windows, Linux, Expo, or Browser)"] --> import["Store the bytes as a BLOB and validate the destination"]
    import --> occupied{"What is at this path?"}
    occupied -->|Same entry| unchanged["Return the existing root"]
    occupied -->|Conflicting entry| conflict["Return a filesystem conflict"]
    occupied -->|Free| retain["Serialize the update and commit the exact entry version in FilerFilesRoot"]
    retain --> wake["Notify observed directories"]
    wake --> listing["Native client or browser explorer refreshes its listing"]
    listing --> reopen["Resolve the file through the committed owner root"]
    restart["Runtime starts again"] --> reopen
    reopen --> bytes{"Entry and BLOB available?"}
    bytes -->|Yes| read["Return original bytes"]
    bytes -->|No| error["Return a read error"]
```

You can add files to a writable directory on macOS, Windows, Linux (`IFSFuse3Provider` staged writes), Expo (`FilesTab` local `/Files` import), and Browser (`BrowserLocalFilerClient` / `RemoteRpcFilerClient`) and read the imported bytes later with bounded range reads (`ReadBudget`). Importing the same bytes at the same path succeeds again. Different bytes at an occupied path produce a conflict. The raw object browser is under `/ONE/System/objects`.

[Files filesystem](../../one/packages/filer.core/src/FilesFileSystem.ts) · [Shared desktop host](../../one/packages/filer.runtime/src/host.ts) · [Linux FUSE3 provider](../one.fuse3/IFSFuse3Provider.js) · [Import and restart protocol](../scripts/test-files-collections-integration.mjs) · [Native Windows protocol](../scripts/test-windows-runtime.mjs) · [Native provider wiring](../scripts/platform-packages.test.mjs)

## Find and pair a device

**Does a device appearing in Devices mean it can read my files?**

```mermaid
flowchart TD
    lan["LAN mDNS (Bonjour / Zeroconf)"] --> discover["Merge observations by device identity"]
    glue["glue.one presence"] --> discover
    discover --> devices["Devices screen or desktop inventory"]
    supply["Decode stored or incoming RuntimeSupply"] -->|Enrich verified devices| devices
    devices --> relay["Connect using the advertised key via the relay"]
    relay --> handoff{"Authenticated connection and active CHUM lane?"}
    handoff -->|Yes| connect["Authenticate peer lane and update paired peers / own identities"]
    handoff -->|No| failure["Show connection or pairing error"]
    select["Create primed IoM or IoP invite, scan QR (one-shot modal), or paste URL/JSON"] --> parse["Parse once at boundary into typed ParsedInvitationEnvelope (fe, fdi, fn, optional pinned fpk)"]
    parse -->|Malformed or conflicting metadata| failure
    parse -->|Standard IoM / IoP| connect
    parse -->|Canonical device-enrollment| enroll["Materialize canonical Person under local Someone and refresh local routes"]
    enroll --> connect
    connect --> grant{"Has the content owner granted access?"}
    grant -->|Yes| sync["CHUM can deliver the authorized roots"]
    grant -->|No| paired["Peer is connected without the content"]
```

In the Devices screen, **This person** pairs an instance belonging to the same person (IoM, primed with canonical `fe`/`fdi` owner metadata). **Partner** pairs a different person (IoP). Incoming invitations can be scanned with the one-shot camera QR modal (`InvitationQrScannerModal`, which mounts only while scanning and parses once into a typed `ParsedInvitationEnvelope` before unmounting) or pasted as a URL/JSON string. Canonical device-enrollment invitations (such as Flexibel patient enrollment) materialize the target `Person` under local `Someone` (`ensureCompleteIdentityForMyself`) and refresh local routes before calling `acceptDeviceEnrollment` — pinning `expectedRemotePersonPublicKey` directly whenever `fpk` is carried forward. Discovery combines LAN and `glue.one` sightings and keeps a device visible while either source still sees it; the device owner decides which peers can read its capabilities.

The LAN switch saves the discovery preference before changing the local scan and advertisement. If the save fails, Devices shows the error and keeps the previously saved behavior. [Mobile settings and discovery](../one.filer.expo/src/runtime/Model.ts) · [Lifecycle tests](../one.filer.expo/test/model-lifecycle.test.mjs)

[Devices surface](../one.filer.expo/app/%28tabs%29/devices.tsx) · [QR scanner modal](../one.filer.expo/ios-ui/components/InvitationQrScannerModal.tsx) · [iOS native QR camera plugin](../one.filer.expo/plugins/withIosNativeQrCamera.js) · [Discovery owner](../one.filer.expo/src/runtime/device-discovery.ts) · [Glue presence client](../one.filer.expo/src/runtime/glue-presence-client.ts) · [mDNS adapter](../one.filer.expo/src/runtime/mobile-mdns-adapter.ts) · [Invitation codec](../one.filer.expo/src/runtime/invitation-codec.ts) · [Paired projection](../one.filer.expo/ios-ui/hooks/usePairedPeers.ts) · [Device supply](../one.filer.expo/src/runtime/device-context-supply.ts)

**How does Filer read an older device record?** Some devices stored route hints, hardware and metadata as JSON text. Filer decodes those fields before indexing a `RuntimeSupply`, both when reopening a known instance and when CHUM delivers a version. The Devices view can then show the remote machine’s transport, operating system and name. The regression exercises both paths against the matching package installed in the app. [Device-supply adapter](../one.filer.expo/src/runtime/device-context-supply.ts) · [Encoded remote-supply tests](../one.filer.expo/test/device-context-supply.test.mjs) · [Shared decoder](../../one/packages/matching.core/src/runtime-supply-shape.ts)

The discovery tests drive LAN sightings, authority-authenticated presence, and connection events through injected adapters. The invitation tests check that a shared URL preserves its pairing information. [Discovery tests](../one.filer.expo/test/device-discovery.test.mjs) · [Glue presence tests](../one.filer.expo/test/glue-presence-client.test.mjs) · [Invitation tests](../one.filer.expo/test/invitation-codec.test.mjs)

## Mount and inspect a peer device supply

**How does `/ONE/devices` reflect remote devices, mount requests, and mounted subtrees?**

```mermaid
flowchart TD
    publish["Each device publishes a typed RuntimeSupply with capabilities and route hints"] --> discover["CHUM and inventory surface supplies in FilerDeviceSupplySource"]
    discover --> match["Evaluate trust, connection state, and RuntimeDemand via matching.core"]
    match --> project["Project /ONE/devices/<Device>/{device.json, supply.json}, devices.json, and mounts.json"]
    action["User edits mounts.json, clicks Windows Mount/Unmount, or triggers macOS File Provider action"] --> mount["DeviceSupplyMountPlan stores active or withdrawn RuntimeDemand"]
    mount --> match
    match -->|Mounted state| subtree["DeviceMountedSubtreeFileSystem exposes capabilities.json, plans.json, and delegated remote files"]
    match -->|Unmounted / offline / denied| unbind["Fail closed and hide subtree without deleting retained objects"]
```

On desktop (`FilerGlueRuntime`), `/ONE/devices` projects local and discovered peer devices, their decoded `RuntimeSupply` records, and `mounts.json`. Requesting a mount writes a persistent `RuntimeDemand` (`status: 'active'`) pinned to the target instance via `DeviceSupplyMountPlan`; unmounting writes `status: 'withdrawn'` without deleting retained objects. macOS exposes File Provider custom actions (`one.filer.action.device.mount` / `unmount`) and Windows exposes **Mount device** / **Unmount device** buttons in `FilerDesktop.cs`. When `mountState === 'mounted'`, `DeviceMountedSubtreeFileSystem` projects live `capabilities.json`, `plans.json`, and any delegated remote `IFileSystem` inside `/ONE/devices/<Device>/`, isolating collisions and failing closed immediately upon unmount or denial. [Mount plan](../../one/packages/filer.core/src/DeviceSupplyMountPlan.ts) · [Devices filesystem](../../one/packages/filer.runtime/src/filer/DevicesFileSystem.ts) · [Mounted subtree](../../one/packages/filer.runtime/src/filer/DeviceMountedSubtreeFileSystem.ts) · [Supply source](../../one/packages/filer.runtime/src/device-supply-source.ts) · [Glue runtime](../../one/packages/filer.runtime/src/glue-runtime.ts) · [Device settings spec](device-settings-in-your-devices.md)

## Project datatype surfaces, HTML views, and native thumbnails

**How does one ONE datatype appear identically as files, offline HTML, and native OS thumbnails across hosts?**

```mermaid
flowchart TD
    define["Domain package defines pure-TS DatatypeSurface facets (HTML, SVG, vCard, Markdown, FHIR, Workbook, BLOB) + one/"] --> policy["Host applies SurfaceMountPolicy (lazy vs persisted) via SurfaceFileSystem"]
    policy --> encode{"Host encoder environment?"}
    encode -->|Desktop Node| nodeEnc["@resvg/resvg-js (Inter TTF) + fflate XLSX/CSV + disk SurfaceRenderStore"]
    encode -->|Browser / HTML| webEnc["DOM SVG / sandboxed HTML iframe + fflate + canvas PNG export"]
    encode -->|Expo Mobile| mobileEnc["Native SVG / Skia + fflate (zero WASM, zero Node bindings)"]
    nodeEnc --> expose["Project /contacts, /Chats, /Bilder, /Gesundheit + CSP-locked offline HTML documents"]
    webEnc --> expose
    mobileEnc --> expose
    expose --> thumb["Serve SurfaceThumbnail separately from original BLOBs via fetchThumbnail RPC, ProjFS bridge, or SQLite"]
    thumb --> os["macOS NSFileProviderThumbnailing, Android openDocumentThumbnail, or filer.ui hook"]
```

Every ONE datatype has three layers: Recipe, Model/Plan, and a pure-TypeScript **Surface** (`ContactSurface`, `ChatTopicSurface`, `FotosEntrySurface`, `FotosCollectionSurface`, `HealthObservationSeriesSurface`, `HealthPatientSurface`). `SurfaceFileSystem` projects each entity as a folder of interop and preview facets alongside a uniform `one/` inspection folder. HTML facets (`chat.html`, collection `index.html`, clinical `summary.html`, and `NativeHtmlDocument` styled microdata) share `FilerDocumentTheme` (`FILER_MOUNT_THEME_VERSION=v2`) and ship with a strict offline CSP (`default-src 'none'; img-src data:; style-src 'unsafe-inline'`). Native thumbnails stay strictly separate from original media bytes. Desktop mounts run on macOS, Windows, and canonical Linux; browser hosts use `createBrowserSurfaceEncoders` (`fflate` + `<canvas>`). [Datatype surfaces contract](datatype-surfaces.md) · [Rollout plan](surface-app-rollout-plan.md) · [Surface contract](../../one/packages/filer.core/src/surface.ts) · [Generic projector](../../one/packages/filer.core/src/surface-filesystem.ts) · [Document theme](../../one/packages/filer.core/src/FilerDocumentTheme.ts) · [Native HTML wrapper](../../one/packages/filer.runtime/src/filer/NativeHtmlDocument.ts) · [Disk render store](../../one/packages/filer.runtime/src/filer/surface-render-store.ts) · [Browser encoders](../../one/packages/filer.browser/src/clients/browser-encoders.ts) · [macOS thumbnail bridge](../one.provider/Sources/OneFiler/ONEBridge.swift)

## Browse and preview a file with the browser components

**What does the browser app provide for browsing files, HTML facets, and workbooks?** `@refinio/filer.browser` passes either `BrowserLocalFilerClient` or `RemoteRpcFilerClient` to `FilerExplorer`.

```mermaid
flowchart TD
    navigate["Open a path in @refinio/filer.browser"] --> list["Resolve the item and enumerate directory pages through FilerClient"]
    list --> select["Select a file for Quick Look"]
    select --> preview["Read bounded content (8 MiB cap) and choose preview: media, text/JSON, sandboxed HTML/SVG iframe, or multi-sheet .xlsx/.csv table"]
    event["Host reports a container invalidation"] --> changes["Drain change pages from the directory anchor"]
    changes -->|Current folder| listUpdated["Publish the items and their new anchor together"]
    changes -->|User navigated away| discard["Discard the previous folder response"]
    changes -->|Expired anchor| list
```

The directory observer captures an anchor before listing, accounts for changes during the read and discards late results after navigation. Quick Look reads bounded chunks up to 8 MiB, renders HTML and SVG surface facets inside `<iframe sandbox="" srcDoc={...}>`, and parses `.xlsx` (pure Web `DecompressionStream` OOXML reader) and RFC 4180 `.csv` files into interactive, bounded multi-sheet HTML tables. [Browser app](../../one/packages/filer.browser/src/App.tsx) · [Directory hook](../../one/packages/filer.ui/src/hooks/useFilerDirectory.ts) · [Directory observer](../../one/packages/filer.ui/src/hooks/observeFilerDirectory.ts) · [Directory operations](../../one/packages/filer.ui/src/views/directory-logic.ts) · [Quick Look](../../one/packages/filer.ui/src/components/QuickLook.tsx) · [Workbook parser](../../one/packages/filer.ui/src/views/workbook-preview.ts) · [Preview tests](../../one/packages/filer.ui/src/views/quicklook-logic.test.ts) · [Browser boundary test](../../one/packages/filer.core/src/browser-boundary.test.ts)

## Share and mount a folder via Supply/Demand

**How does a person share a generic owned folder with a peer or trusted Glue group and mount it under `/Freigaben`?**

```mermaid
flowchart TD
    create["Create owned FilerFolder under /Dateien with signed Assembly genesis"] --> publish["Publish FolderSupplySpec targeting Person, ONE Group, or HashGroup"]
    publish --> demand["Peer or IoM instance submits FolderDemandSpec"]
    demand --> gate{"Trusted, mode matches, and in audience Group?"}
    gate -->|No| deny["Deny match and grant no root access"]
    gate -->|Yes| mount["Grant root IdAccess, update WriterPolicy for write mode, and mount /Freigaben/<owner>/<folder>"]
```

`FilerFolder` provides a stable `(owner, folderKey)` root backed by signed `Assembly<FilerFolder>` turns, exact `FilerStoredEntry` / `BLOB` closure, and cryptographic `WriterPolicy` enforcement. `FolderSupplyDemandPlan` and `FolderSupplyDemandCoordinator` consume canonical ONE `Person`, `Group`, and `HashGroup<Person>` objects with zero Glue coupling, so any trusted Glue group synced to local ONE storage works directly as a folder audience. [FilerFolder](../../one/packages/filer.core/src/FilerFolder.ts) · [FolderSupplyDemandPlan](../../one/packages/filer.core/src/FolderSupplyDemandPlan.ts) · [MountedFoldersFileSystem](../../one/packages/filer.core/src/MountedFoldersFileSystem.ts) · [FolderSupplyDemandCoordinator](../../one/packages/filer.runtime/src/filer/FolderSupplyDemandCoordinator.ts) · [AssemblyFilerFolderCommitter](../../one/packages/filer.runtime/src/filer/AssemblyFilerFolderCommitter.ts) · [FilerFolderOperations](../../one/packages/filer.runtime/src/filer/FilerFolderOperations.ts)

## Bind and share a Git repository as a generic Filer folder

**How does an owner expose a GitHub repository or monorepo subpath as a generic shared Filer folder without requiring Git on peers or inside the macOS sandbox?**

```mermaid
flowchart TD
    bind["Store owner-local GitFolderBinding (remoteUrl, ref, optional subpath; never stores tokens)"] --> fetch["GitTreeProvider resolves commit and recursive tree over HTTPS, fetching only changed Git blob SHAs"]
    fetch --> commit["Materialize working tree (excluding .git/) into content-addressed BLOBs + signed Assembly<FilerFolder>"]
    commit --> share["Share generically via FolderSupplyDemandCoordinator to /Dateien and group peers under /Freigaben/<owner>/<folder>"]
```

`GitFolderSyncPlan` and `createGitHubTreeProvider` run purely over standard `fetch` and `one.core` storage (zero `/usr/bin/git` subprocesses and zero Node-only imports), working identically inside the sandboxed macOS `OneFiler` host (`--jitless`), Windows, Linux, and browser. `GitFolderBinding` is denied on inbound CHUM so remote peers only ever see a standard generic `FilerFolder` under `/Freigaben/<owner>/<folder>`, and subsequent Git commits reuse unchanged `FilerStoredEntry` / `BLOB` hashes without re-downloading unchanged files. [GitFolderBinding](../../one/packages/filer.core/src/GitFolderBinding.ts) · [FolderSupplyDemandCoordinator](../../one/packages/filer.runtime/src/filer/FolderSupplyDemandCoordinator.ts) · [FilerFolderOperations](../../one/packages/filer.runtime/src/filer/FilerFolderOperations.ts) · [Filer runtime config](../../one/packages/filer.runtime/src/config.ts)

## Grant a contact access to one file

**What survives when I remove someone from Shared with?** A grant controls future access through the sender’s object root. The receiver can retain bytes it already obtained and a receipt identifying their source.

```mermaid
flowchart TD
    card["Copy a contact vCard into the object's Shared with folder"] --> grant["Resolve the owned file and grant IdAccess on its FilerObjectRoot"]
    grant --> transfer["CHUM transfers the accessible entry and BLOB"]
    transfer --> receipt["Validate the received root and persist its receipt"]
    receipt --> journal["Show the receipt in /ONE/System/journal and bytes at the headless endpoint"]
    remove["Remove the vCard from Shared with"] --> revoke["Check other access paths and update the grant set"]
    revoke -->|Access still granted elsewhere| conflict["Report the remaining grant"]
    revoke -->|Grant removed| future["Future requests lose this route to the root"]
```

The relationship folders live at the headless `/objects/<file>` endpoint. `ObjectFolderFileSystem` accepts strict RFC 6350 vCard drops (`UID:urn:one:person:<id>`) alongside legacy HTML contact references, staging companion `card.png` and `one/*` files without granting access until a valid reference arrives. A received object is read-only. Adding the same vCard to `People in photo` records who is depicted and leaves access unchanged. [Headless endpoint](../../one/packages/filer.runtime/src/filer/HeadlessObjectsEndpoint.ts) · [Object plan and receipts](../../one/packages/filer.core/src/FilesObjectPlan.ts) · [Object folder FS](../../one/packages/filer.core/src/ObjectFolderFileSystem.ts) · [Sharing journal](../../one/packages/filer.core/src/SharingJournalFileSystem.ts) · [Grant and revoke protocol](../scripts/test-files-collections-integration.mjs)

## Open a file shared by another device

**Which version appears under Geteilt when a peer replaces a share?** A release selection names the exact cut for a source, audience and publisher. On desktop, Files category demand and the folder setting determine whether the accepted selection appears under `/Files/Geteilt/<person>/<share>`.

```mermaid
flowchart TD
    select["Resolve the accepted selection head for this audience"] --> state{"Selection state?"}
    state -->|Retired| withdraw["Remove this share from the next snapshot"]
    state -->|Active and demanded| pins["Load the selected cut and its exact entry and BLOB references"]
    state -->|Demand disabled| hidden["Leave the share out of the visible view"]
    pins --> ready{"All required pins available?"}
    ready -->|No| pending["Keep the prior committed selection if present"]
    pending -->|Missing pin arrives| select
    ready -->|Yes| commit["Commit a snapshot and projection head"]
    withdraw --> commit
    commit --> open["List or read the current share through its stable item identities"]
```

A late delivery of an older cut cannot undo a replacement or a signed retirement. A pending replacement can coexist with a ready update from another sender. The desktop mount serves shared entries read-only and interoperates with VGER and Akte release producers. Expo uses the same accepted-share projection at its native domain root. [Selection and snapshot owner](../../one/packages/filer.core/src/AcceptedSharesProjection.ts) · [Desktop Files mount](../../one/packages/filer.runtime/src/filer/AcceptedSharesProjection.ts) · [Replacement and retirement tests](../../one/packages/filer.runtime/src/filer/AcceptedSharesProjection.test.ts) · [VGER integration](../scripts/integration/test-vger-integration.mjs) · [Akte integration](../scripts/integration/test-akte-integration.mjs)

## Open an accepted share in the Expo file provider

**How can iOS and Android reopen a share after the app leaves the foreground?** On sign-in, the app installs the share receiver before CHUM starts. It verifies the local audience and publisher authority, waits for the required objects and BLOBs, and commits the accepted projection. The native reader uses a SQLite catalog in storage shared with the host app.

```mermaid
flowchart TD
    head["Watch this owner's committed projection head(s)"] --> state{"Head available?"}
    state -->|Withdrawn| clear["Clear the catalog and keep the visible domain registered"]
    state -->|Available| stage["Capture the snapshot and prepare a replacement or incremental update"]
    stage --> check{"Source anchor stable and expected checkpoint current?"}
    check -->|No| fail["Report publication failure and preserve the last committed checkpoint"]
    check -->|Yes| publish["Commit item rows, deletions and checkpoint atomically to SQLite"]
    publish --> notify["Notify affected native containers"]
    notify --> read["iOS File Provider (App Group) or Android DocumentsProvider (SAF) reads catalog and referenced bytes"]
```

Hiding Files closes the publisher and removes the domain. Showing it starts publication from the current head. During sign-out, the model drains any in-flight visibility change before closing its publisher and connections. Because mobile has no background CHUM scheduler yet, fresh shares sync only while the Expo app is active, while already-committed shares stay readable offline from the native catalog. [Mobile model](../one.filer.expo/src/runtime/Model.ts) · [Share admission](../../one/packages/filer.expo/src/share-receiver.ts) · [Head observer](../../one/packages/filer.expo/src/host.ts) · [Catalog publisher](../../one/packages/filer.expo/src/ProjectionPublisher.ts) · [Checkpoint tests](../../one/packages/filer.expo/test/projection.test.mjs) · [iOS plugin tests](../../one/packages/filer.expo/test/ios-plugin.test.mjs) · [Android plugin tests](../../one/packages/filer.expo/test/android-plugin.test.mjs)

## Open a shared Fotos collection

**When does a collection shared from Fotos appear in Bilder, and when does it disappear?**

```mermaid
flowchart TD
    publish["Publisher commits collection membership, certificate chain and recipient index"] --> receive["CHUM delivers authorized roots and media"]
    receive --> verify["Walk FotosShareIndex for the issuer and recipient"]
    verify --> active{"Trusted signature, matching scope and active certificate?"}
    active -->|No| omitted["Omit the collection from this source"]
    active -->|Yes| entries["Follow the current manifest and resolve transferable media"]
    entries --> ready{"Any materialized entries?"}
    ready -->|No| omitted
    ready -->|Yes| folder["Expose collection under /Bilder by scope and issuer"]
    folder --> read["Resolve the current entry facet and read its media BLOB"]
    change["Membership or certificate changes"] --> verify
```

Desktop `/Bilder` combines the owner’s writable library with verified incoming read-only collections. The publisher grants a specific collection to the paired identity. The receiver verifies the certificate chain and current manifest before exposing collection cards (`index.html`, `contact-sheet.svg`), media under `entries/<photo>/`, and `one/` inspection data. Empty and pending-only collections disappear from the listing. The settings key remains `fotos`. A transferable original supplies the original file. A locator-only entry can supply a verified preview. The same Bilder surface also accepts picture collections from the Assembly release projection.

[Files and Fotos contract](files-and-fotos.md) · [Received-share owner](../../fotos/fotos.core/src/received-shares.ts) · [Native Bilder filesystem](../../one/packages/filer.core/src/BilderFileSystem.ts) · [Collection source and authorization](../../one/packages/filer.runtime/src/filer/fotos-collection-entities.ts) · [Fotos datatype surface](../../one/packages/media.core/src/fotos-surface.ts) · [Accepted picture releases](../../one/packages/filer.runtime/src/filer/AcceptedPictureSharesProjection.ts)

The two-instance protocol exercises the desktop Bilder path, including exact bytes, scope filtering, membership changes and revocation after restart. It also checks that the publisher removes manifest access while retaining index access so the recipient can learn of revocation. A separate Fotos filesystem test covers revocation during a read. [Integration protocol](../scripts/test-files-collections-integration.mjs) · [Read revocation test](../../fotos/fotos.core/src/shared-fotos-file-system.test.ts)

## Open a certified health record

**Which records appear under Gesundheit?** Filer admits an owner-published clinical view for the local audience. The selection identifies the patient and the product, Edda or Flexibel. The health surface groups records from the accepted view into Studies, Patients, Questionnaires and Certificates.

```mermaid
flowchart TD
    select["Resolve the current owner-view clinical selection"] --> verify["Match patient and resolve the signed clinical evidence roots"]
    verify --> evidence{"Evidence state?"}
    evidence -->|Missing pin| pending["Wait for the referenced object and refresh on arrival"]
    pending --> verify
    evidence -->|Invalid| error["Reject the cut"]
    evidence -->|Verified| project["Build lazy read-only health sections (summary.html, .fhir.json, .xlsx, trend.png, one/)"]
    project --> read["Open a patient summary, series export or certificate"]
    retire["Signed retirement or smaller replacement"] --> select
    select -->|Retired| remove["Remove its contribution and reconcile folder visibility"]
```

In `auto` mode the last retirement removes the mount when no qualifying publication remains. On desktop `/Gesundheit` stays `lazy`-materialized so clinical views never pre-materialize stale BLOBs outside `AcceptedHealthProjection`. On Expo mobile, `startFilerShareReceiver` admits `health.clinical-view:*` owner-view selections across primary and enrolled alternate local identities (`me.alternateIdentities()`), and `loadMobileHealthCuts` verifies signed `ClinicalDataCertificate` / `DirectCareEncounterCertificate` evidence through `loadVerifiedClinicalEvidenceRoot` before projecting the 4-pillar `createHealthFilerProjection` (`Studies`, `Patients`, `Questionnaires`, `Certificates` — with study- and patient-level `Observations`, `Bio Signals`, `Questionnaires`, and `Certificates` subfolders) into Apple Files, Android DocumentsProvider, and `DatatypeFilePreviewModal`. The settings key is still `health.flexibel`. [Clinical acceptance](../../one/packages/filer.runtime/src/filer/AcceptedHealthProjection.ts) · [Health section definitions](../../one/packages/health.core/src/health-filer-projection.ts) · [Mobile catalog sources](../one.filer.expo/src/runtime/mobile-catalog-sources.ts) · [Restart, pending and retirement tests](../../one/packages/filer.runtime/src/filer/AcceptedHealthProjection.test.ts)

## Publish, share, and hydrate model weights

**How does Filer distribute multi-gigabyte model snapshots without eagerly downloading every shard?**

```mermaid
flowchart TD
    publish["ModelWeightsPlan chunks snapshot into verified 4 MiB BLOBs and stores ModelWeightRevision"] --> share["Grant exact revision root + bulk content IdAccess over CHUM"]
    share --> meta["Background CHUM imports metadata only (bulk chunks excluded by import filter)"]
    meta --> browse["Browse /ONE/System/models/<model>/<revision>-<hash>/ from metadata alone"]
    browse --> mode{"Read unpinned range or explicit pin?"}
    mode -->|Unpinned read| hydrate["Fetch only intersecting 4 MiB chunks over CHUM and verify hashes in bounded 1 MiB reads"]
    mode -->|Explicit pin| pin["Download all missing chunks, resume across restarts, verify whole-file SHA-256, and commit pin"]
    pin --> onward["Pinned recipient can read offline and share onward without original publisher"]
```

`ModelWeightsPlan` in `llm.one` publishes immutable model snapshots under `/ONE/System/models` while enforcing an explicit `allowedRoot` symlink boundary and storing no local source paths. Background CHUM imports only lightweight metadata; unpinned reads stream verified 4 MiB chunks on demand through bounded 1 MiB transport reads, while `modelWeights:pin` resumes partial downloads and commits only after checking every chunk hash and whole-file SHA-256. Corruption fails visibly. This first slice does not yet include automatic eviction or durable partial-revision offline state. [Model weights spec](model-weights.md) · [Model weights plan](../../one/packages/llm.one/src/services/ModelWeightsPlan.ts) · [Model weights FS](../../one/packages/filer.runtime/src/filer/ModelWeightsFileSystem.ts) · [Local operations](../../one/packages/filer.runtime/src/filer/ModelWeightsOperations.ts) · [Integration protocol](../scripts/test-model-weights-integration.mjs)

## Hide a folder without deleting its content

**If I hide Files, does Filer erase what I imported?**

```mermaid
flowchart TD
    edit["Edit folders.json on desktop or Browser Settings"] --> validate["Validate complete modes and expected revision"]
    validate -->|Invalid or stale| reject["Return the settings error"]
    validate -->|Valid| persist["Commit instance TargetSettings for filer.folders"]
    remove["Remove a configurable root"] --> empty{"Root empty?"}
    empty -->|No| populated["Return ENOTEMPTY"]
    empty -->|Yes| hide["Request hidden mode"]
    hide --> persist
    mobile["Set Files visibility in mobile Settings or receive incoming IoM TargetSettings"] --> persist
    persist --> project["Reconcile the accepted settings"]
    project --> desktop["Mount or unmount desktop views and update status.json"]
    project --> native["Start or close the mobile publisher and update the native domain"]
```

On desktop, edit `/ONE/System/settings/Filer/folders.json` and read the result in `status.json`. The available modes are `auto`, `visible` and `hidden`. Files is visible by default. Removing an empty configurable root hides it. Removing a nonempty root returns `ENOTEMPTY`. Mobile Settings applies the same preference to its Files projection, watches incoming `TargetSettings` versions for IoM reconciliation, and completes each stop or start before applying the next transition.

[Settings Book contract](dynamic-folder-configuration.md) · [Settings producer](../../one/packages/filer.core/src/filer-folder-settings.ts) · [Settings tests](../../one/packages/filer.core/src/filer-folder-settings.test.ts) · [Mobile settings surface](../one.filer.expo/app/%28tabs%29/settings.tsx) · [Mobile lifecycle](../one.filer.expo/src/runtime/Model.ts)

## Verify and install a desktop application update

**How does OneFiler check for updates safely across macOS and Windows without trusting an unsigned download?**

```mermaid
flowchart TD
    check["UpdateManager (macOS) or FilerDesktop Updates menu (Windows) checks release channel"] --> channel{"Managed by App Store?"}
    channel -->|Yes (macOS App Store)| store["Defer to macappstore://showUpdatesPage"]
    channel -->|No (Direct macOS / Windows)| fetch["Fetch bounded release manifest (<= 1 MiB) from refinio.one"]
    fetch --> verify["ReleaseManifestVerifier / windows/release-verifier.mjs verifies pinned Ed25519 root, cert chain, Merkle proofs, and version"]
    verify -->|Invalid or older| reject["Surface verification error or stay upToDate"]
    verify -->|Valid newer release| download["Stream DMG or Windows .exe installer and verify exact size and SHA-256 digest"]
    download -->|Digest mismatch or error| reject
    download -->|Verified| install["Prompt to install verified DMG (macOS) or setup.exe (Windows)"]
```

Both macOS (`ReleaseManifestVerifier.swift` + `UpdateManager.swift`) and Windows (`windows/release-verifier.mjs` invoked by `FilerDesktop.cs` via its bundled Node runtime) enforce the identical pinned Ed25519 release root (`b0b99db40b635d8a`), publisher certificate validity window, Merkle inclusion proofs, allowed `refinio.one` HTTPS origin, and exact artifact SHA-256 digest before offering installation. App Store builds defer to the Mac App Store. [macOS update manager](../one.provider/Sources/OneFilerHost/UpdateManager.swift) · [macOS verifier](../one.provider/Sources/OneFilerHost/ReleaseManifestVerifier.swift) · [Windows verifier](../windows/release-verifier.mjs) · [Windows host](../windows/FilerDesktop.cs) · [Windows updater tests](../scripts/test-windows-updater.mjs)

## Evidence and executable discovery

Run each command from the directory shown. Live Windows ProjFS mount checks require Windows; Swift checks require macOS with Xcode/Swift 5.9+.

| Check | Command from its directory | What it establishes |
| --- | --- | --- |
| Desktop Glue enrollment | `pnpm exec vitest run src/glue-enrollment.test.ts` in `../one/packages/filer.runtime` | Deep-link and loopback Glue passkey enrollment, receipt verification, and key custody |
| Mobile lifecycle and Glue login | `node --test test/model-lifecycle.test.mjs test/glue-login.test.mjs` in `one.filer.expo` | Startup errors surface, reset ordering, enrolled identity and session lifecycle |
| Mobile discovery and invitations | `node --test test/app-config.test.mjs test/device-discovery.test.mjs test/glue-presence-client.test.mjs test/invitation-codec.test.mjs test/device-context-supply.test.mjs` in `one.filer.expo` | Native iOS AVFoundation QR camera config, discovery source merging, authority-authenticated Glue presence, connection selection, typed `ParsedInvitationEnvelope` / `fpk` validation and encoded remote supply matching |
| Desktop provider selection | `node --test scripts/platform-packages.test.mjs` in Filer root | Native package selection retains platform adapters |
| Linux canonical FUSE3 host | `node --test scripts/test-linux-host.mjs` in Filer root | `IFSFuse3Provider` satisfies `NativeFilerMount` with bounded reads, staged writes, and refresh invalidation |
| Device supply mount plan & Slice 2 subtree | `pnpm exec vitest run src/DeviceSupplyMountPlan.test.ts` in `../one/packages/filer.core` and `pnpm exec jest --runInBand --runTestsByPath src/filer/DevicesFileSystem.test.ts src/filer/DeviceMountedSubtreeFileSystem.test.ts` in `../one/packages/filer.runtime` | `RuntimeDemand`/`RuntimeSupply` evaluation, `/ONE/devices` projection, `mounts.json`, and Slice 2 live mounted subtrees |
| Device supply integration | `pnpm exec vitest run src/devices-supply-mount.integration.test.ts` in `../one/packages/filer.runtime` | End-to-end device supply discovery, matching, and mount state transitions |
| Datatype surfaces & render cache | `pnpm exec vitest run src/surface.test.ts src/surface-filesystem.test.ts` in `../one/packages/filer.core` and `pnpm exec jest --runInBand --runTestsByPath src/filer/surface-render-store.test.ts` in `../one/packages/filer.runtime` | Pure-TS surface facets, `one/` inspection tree, HTML/SVG/table rendering, thumbnails, and atomic disk render store |
| Folder settings | `pnpm exec vitest run src/filer-folder-settings.test.ts` in `../one/packages/filer.core` | Complete mode validation, instance ownership and version admission |
| Folder projection and editable settings | `pnpm exec jest --runInBand --runTestsByPath src/filer/FilerFolderRegistry.test.ts src/filer/FilerSettingsFileSystem.test.ts` in `../one/packages/filer.runtime` | Empty-root removal persists hidden mode, populated roots reject removal, stale settings fail |
| Files and collections | `pnpm test:files` in Filer root | Builds canonical dependencies and tests content, restart and revocation between independent instances |
| Model weights distribution | `pnpm test:models` in Filer root | Publication, symlink boundary rejection, metadata-only sharing, selective range hydration, resumable pinning, corruption rejection, and onward sharing |
| Linux legacy CLI and read callbacks | `npm run test:desktop` in `one.filer` | Legacy CLI startup and ONE instance creation with native binding substituted, plus FUSE byte-count and error callbacks |
| macOS bridge, thumbnails & updater | `swift test --package-path one.provider` in Filer root | Swift File Provider, `ThumbnailBridgeTests`, `GlueEnrollmentSessionTests`, `ReleaseManifestVerifierTests`, and `UpdateManagerTests` |
| Windows signed updater | `node --test scripts/test-windows-updater.mjs` in Filer root | Ed25519 signature chain, root key pinning, Merkle proofs, allowed host enforcement, and SHA-256 download verification |
| Windows mount | `pnpm test:windows:runtime` in Filer root on Windows with ProjFS | Native namespace, persisted file and restart |
| Expo catalog & native plugins | `node --test test/projection.test.mjs test/filer-withdrawal-keep-domain.test.mjs test/filer-share-receiver.test.mjs test/ios-plugin.test.mjs test/android-plugin.test.mjs` in `../one/packages/filer.expo` | SQLite checkpoints, file references, share admission, last-share withdrawal, and iOS/Android config plugin generation |
| Browser standalone SPA | `pnpm exec vitest run src/clients/filer-browser.test.ts` in `../one/packages/filer.browser` | Local IndexedDB client, Remote `/filer/rpc` client, and pure-JS workbook encoders |
| Browser landing and release | `node --test filer.browser/test/release.test.mjs` in Filer root | Landing-only availability and combined release staged with `/app/` |
| Browser components & Quick Look workbooks | `pnpm exec vitest run` in `../one/packages/filer.ui` | Explorer directory, delta invalidations, sandboxed HTML/SVG, and `.xlsx`/`.csv` multi-sheet Quick Look tables |
| Browser runtime boundary | `pnpm exec vitest run src/browser-boundary.test.ts` in `../one/packages/filer.core` and `pnpm exec jest --runInBand --runTestsByPath src/filer/filer-browser-boundary.test.ts` in `../one/packages/filer.runtime` | Node-free portable projection entry and browser import boundary |
| Folder Supply/Demand & Assembly folders | `pnpm exec vitest run src/FilerFolder.test.ts src/FolderSupplyDemandPlan.test.ts src/MountedFoldersFileSystem.test.ts` in `../one/packages/filer.core` and `pnpm exec vitest run src/folder-supply-demand.integration.test.ts` in `../one/packages/filer.runtime` | `FilerFolder` versioning, `Person`/`Group`/`HashGroup` audience matching, signed `Assembly<FilerFolder>` commits, `WriterPolicy`, and `/Dateien` + `/Freigaben` mounting |
| Git repo → generic `FilerFolder` sync | `pnpm exec vitest run src/GitFolderBinding.test.ts src/browser-boundary.test.ts` in `../one/packages/filer.core` and `pnpm exec vitest run src/folder-supply-demand.integration.test.ts src/config.test.ts` in `../one/packages/filer.runtime` | Sandbox-safe GitHub tree/blob fetch, subpath filtering, incremental blob reuse, signed `Assembly<FilerFolder>` commits, Group `/Freigaben` sharing, and owner-local binding CHUM denial |
| Accepted file and clinical views | `pnpm exec jest --runInBand --runTestsByPath src/filer/AcceptedSharesProjection.test.ts src/filer/AcceptedHealthProjection.test.ts` in `../one/packages/filer.runtime` | Current selections, pending versions, restart and retirement |

Run `pnpm test:app-book` to check package discovery, platform and journey diagrams, evidence commands and source links. Run `pnpm test:files` to build the dependencies and exercise independent instances on a disposable relay. Native mount tests require the corresponding operating system and provider. [App Book catalog](../app-book.mjs)
