# Filer App Book

Filer has five platform targets. macOS and Windows share a desktop runtime. Linux has its own CLI and FUSE frontend. Expo publishes a native catalog on iOS and Android. Browser has a landing page and reusable explorer components. The standalone browser application's source location is TBD.

The **settings Book** stores each instance’s configuration in `TargetSettings`. On desktop, you can edit its folder preferences through `folders.json`. The ONE Platform App Book covers the storage, access and matching rules that Filer uses. [ONE Platform App Book](../../one/packages/one.headless/ONE-APP-BOOK.md)

## Platform entry points

### Linux

```mermaid
flowchart TD
    cli["one.filer CLI"] --> replicant["start command and Replicant"]
    replicant --> filer["Filer composes its IFileSystem"]
    filer --> frontend["FuseFrontend mounts fuse-native"]
    request["Linux file request"] --> frontend
    frontend --> adapter["FuseApiToIFileSystemAdapter"] --> fs["Owning filesystem operation"]
    fs --> result["Return byte count or errno to FUSE"]
```

The legacy CLI loads `fuse-native` through a wrapper named `native-fuse3.ts`. The workspace also builds the standalone `one.fuse3` adapter, which has its own native tests. Linux filesystem composition belongs to `Replicant` and `Filer`. The desktop mount names in the journeys below apply to macOS and Windows. [CLI](../one.filer/src/commands/start.ts) · [FUSE frontend](../one.filer/src/filer/FuseFrontend.ts) · [Native module loader](../one.filer/src/fuse/native-fuse3.ts) · [Read adapter](../one.filer/src/filer/FuseApiToIFileSystemAdapter.ts) · [Standalone FUSE3 adapter](../one.fuse3/IFSFuse3Provider.js)

### Windows

```mermaid
flowchart TD
    app["FilerDesktop starts Node with private pipes"] --> host["windows/host.mjs starts runFilerGlueHost"]
    host --> mount["NativeFilerMount receives the initialized filesystem and provider factory"]
    explorer["Explorer"] --> proj["ProjFS callbacks in IFSProjFSProvider"]
    mount --> proj
    proj --> fs["FilerRuntime mount registry and domain filesystems"]
    fs -->|Committed changes| refresh["Refresh affected native paths through NativeFilerMount"]
```

Explorer reads through ProjFS. Imports are admitted by the destination filesystem. The desktop launcher supplies bootstrap configuration over its private pipe, and the development launcher injects the same provider. [Desktop launcher](../windows/FilerDesktop.cs) · [Packaged host](../windows/host.mjs) · [Development launcher](../scripts/windows-filer.mjs) · [Native mount](../../one/packages/filer.runtime/src/filer/NativeFilerMount.ts) · [ProjFS provider](../one.projfs/IFSProjFSProvider.js)

### macOS

```mermaid
flowchart TD
    finder["Finder"] --> ext["File Provider extension and ONEBridge"]
    ext -->|Authenticated app-group socket| host["OneFilerHost RuntimeService"]
    host -->|Private stdio operations| runtime["Bundled Node and filer.runtime"]
    runtime --> fs["FilerRuntime mount registry and domain filesystems"]
    fs -->|Changed containers| wake["Signal the native enumerators"]
    wake -->|Request changes since anchor| ext
```

The app owns the Node process. Runtime operations resolve item identities, content and container anchors. A change to a published root can expire an old working-set anchor and trigger a fresh enumeration. [File Provider](../one.provider/Sources/OneFiler/FileProviderExtension.swift) · [ONEBridge](../one.provider/Sources/OneFiler/ONEBridge.swift) · [Host service](../one.provider/Sources/OneFilerHost/RuntimeService.swift) · [Node process](../one.provider/Sources/OneFilerHost/NodeRuntimeProcess.swift) · [Shared host](../../one/packages/filer.runtime/src/host.ts) · [Published working set](../../one/packages/filer.runtime/src/filer/PublishedWorkingSet.ts)

### Expo

```mermaid
flowchart TD
    app["Expo sign-in or session restore"] --> model["Instance settings and LeuteModel"]
    model --> receiver["Install the share receiver before ConnectionsModel starts CHUM"]
    receiver --> accepted["Accept share releases and retain the current projection head"]
    accepted --> publisher["Expo host writes the per-instance SQLite catalog"]
    ios["iOS File Provider in the App Group"] --> catalog["Committed catalog and referenced bytes"]
    android["Android DocumentsProvider in app-private storage"] --> catalog
    publisher --> catalog
```

The mobile app owns synchronization. iOS Files and Android's system file picker can enumerate the committed catalog and request content while the JavaScript UI is inactive. Device discovery and pairing run in the app. Expo installs pinned archives built from the canonical platform packages. [Vendor sources](../one.filer.expo/.vendorrc.json) · [Expo entry](../one.filer.expo/app/_layout.tsx) · [Mobile model](../one.filer.expo/src/runtime/Model.ts) · [iOS backend](../../one/packages/filer.expo/ios/AppGroupSQLiteBackend.swift) · [Android provider](../../one/packages/filer.expo/android/src/main/java/one/refinio/filer/OneFilerDocumentsProvider.kt)

### Browser

```mermaid
flowchart TD
    landing["filer.browser static landing page"] --> release{"Standalone app build available?"}
    release -->|Yes| route["Stage the build at /app/"]
    release -->|No| missing["App source TBD; release stops before deployment"]
    route -.->|Standalone host wiring TBD| explorer["Reusable FilerExplorer React component"]
    explorer --> client["Host-supplied FilerClient"]
    client --> ops["List, preview, mutate or subscribe through the host"]
    portable["Browser-safe projection exports"] -.->|Available to a host implementation| ops
```

The standalone landing page reports browser app availability. Staging adds the **Open Filer** link only after a build supplies an index at `/app/`. The deploy script expects `../one/packages/filer.browser`. The checkout supplies the landing page, explorer, client contract and portable projection exports. A standalone application must supply bootstrap, identity, storage and a concrete client before the explorer can open a user's files. [Landing page](../filer.browser/public/index.html) · [Release script](../filer.browser/deploy.sh) · [Staging tests](../filer.browser/test/release.test.mjs) · [Explorer](../../one/packages/filer.ui/src/components/FilerExplorer.tsx) · [Client contract](../../one/packages/filer.core/src/client.ts) · [Browser exports](../../one/packages/filer.runtime/src/filer/filer-browser.ts)

## Import a file and reopen its bytes

**What happens when I drop a file into Filer and open it again tomorrow?**

```mermaid
flowchart TD
    drop["Drop a file under /Files"] --> import["Store the bytes as a BLOB and validate the destination"]
    import --> occupied{"What is at this path?"}
    occupied -->|Same entry| unchanged["Return the existing root"]
    occupied -->|Conflicting entry| conflict["Return a filesystem conflict"]
    occupied -->|Free| retain["Serialize the update and commit the exact entry version in FilerFilesRoot"]
    retain --> wake["Notify observed directories"]
    wake --> listing["Native client refreshes its listing"]
    listing --> reopen["Resolve the file through the committed owner root"]
    restart["Runtime starts again"] --> reopen
    reopen --> bytes{"Entry and BLOB available?"}
    bytes -->|Yes| read["Return original bytes"]
    bytes -->|No| error["Return a read error"]
```

You can add files to a writable directory and read the imported bytes later. Importing the same bytes at the same path succeeds again. Different bytes at an occupied path produce a conflict. The raw object browser is under `/ONE/System/objects`.

[Files filesystem](../../one/packages/filer.core/src/FilesFileSystem.ts) · [Shared desktop host](../../one/packages/filer.runtime/src/host.ts) · [Import and restart protocol](../scripts/test-files-collections-integration.mjs) · [Native Windows protocol](../scripts/test-windows-runtime.mjs) · [Native provider wiring](../scripts/platform-packages.test.mjs)

## Find and pair a device

**Does a device appearing in Devices mean it can read my files?**

```mermaid
flowchart TD
    lan["LAN mDNS"] --> discover["Merge observations by device identity"]
    glue["glue.one presence"] --> discover
    discover --> devices["Devices screen"]
    supply["Decode stored or incoming RuntimeSupply"] -->|Enrich verified devices| devices
    devices --> relay["Connect using the advertised key via the relay"]
    relay --> handoff{"Authenticated connection and active CHUM lane?"}
    handoff -->|Yes| connect["Show connected peer"]
    handoff -->|No| failure["Show connection error"]
    select["Create This person or Partner invitation"] --> invite["Share the invitation URL"]
    invite --> accept["Recipient accepts the invitation"]
    accept --> valid{"Pairing authenticates the requested relation?"}
    valid -->|No| failure
    valid -->|Yes| connect
    connect --> grant{"Has the content owner granted access?"}
    grant -->|Yes| sync["CHUM can deliver the authorized roots"]
    grant -->|No| paired["Peer is connected without the content"]
```

In the Devices screen, **This person** pairs an instance belonging to the same person (IoM). **Partner** pairs a different person (IoP). Discovery combines LAN and glue.one sightings and keeps a device visible while either source still sees it. The device owner decides which peers can read its capabilities.

The LAN switch saves the discovery preference before changing the local scan and advertisement. If the save fails, Devices shows the error and keeps the previously saved behavior. [Mobile settings and discovery](../one.filer.expo/src/runtime/Model.ts) · [Lifecycle tests](../one.filer.expo/test/model-lifecycle.test.mjs)

[Devices surface](../one.filer.expo/app/%28tabs%29/devices.tsx) · [Discovery owner](../one.filer.expo/src/runtime/device-discovery.ts) · [Glue presence client](../one.filer.expo/src/runtime/glue-presence-client.ts) · [mDNS adapter](../one.filer.expo/src/runtime/mobile-mdns-adapter.ts) · [Invitation codec](../one.filer.expo/src/runtime/invitation-codec.ts) · [Paired projection](../one.filer.expo/ios-ui/hooks/usePairedPeers.ts) · [Device supply](../one.filer.expo/src/runtime/device-context-supply.ts)

**How does Filer read an older device record?** Some devices stored route hints, hardware and metadata as JSON text. Filer decodes those fields before indexing a `RuntimeSupply`, both when reopening a known instance and when CHUM delivers a version. The Devices view can then show the remote machine’s transport, operating system and name. The regression exercises both paths against the matching package installed in the app. [Device-supply adapter](../one.filer.expo/src/runtime/device-context-supply.ts) · [Encoded remote-supply tests](../one.filer.expo/test/device-context-supply.test.mjs) · [Shared decoder](../../one/packages/matching.core/src/runtime-supply-shape.ts)

The discovery tests drive LAN sightings, authority-authenticated presence, and connection events through injected adapters. The invitation tests check that a shared URL preserves its pairing information. [Discovery tests](../one.filer.expo/test/device-discovery.test.mjs) · [Glue presence tests](../one.filer.expo/test/glue-presence-client.test.mjs) · [Invitation tests](../one.filer.expo/test/invitation-codec.test.mjs)

## Browse and preview a file with the browser components

**What does a host need to provide for the web explorer?** It passes a `FilerClient` to `FilerExplorer`. This component journey can be tested independently of the standalone browser app.

```mermaid
flowchart TD
    navigate["Open a path"] --> list["Resolve the item and enumerate directory pages through FilerClient"]
    list --> select["Select a file for Quick Look"]
    select --> preview["Read bounded content and choose its preview by media type"]
    event["Host reports a container invalidation"] --> changes["Drain change pages from the directory anchor"]
    changes -->|Current folder| listUpdated["Publish the items and their new anchor together"]
    changes -->|User navigated away| discard["Discard the previous folder response"]
    changes -->|Expired anchor| list
```

The directory observer captures an anchor before listing, accounts for changes during the read and discards late results after navigation. Quick Look reads file chunks and limits preview size. The host supplies filesystem permissions, thumbnails and invalidations. [Directory hook](../../one/packages/filer.ui/src/hooks/useFilerDirectory.ts) · [Directory observer](../../one/packages/filer.ui/src/hooks/observeFilerDirectory.ts) · [Directory operations](../../one/packages/filer.ui/src/views/directory-logic.ts) · [Quick Look](../../one/packages/filer.ui/src/components/QuickLook.tsx) · [Preview tests](../../one/packages/filer.ui/src/views/quicklook-logic.test.ts)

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

The relationship folders live at the headless `/objects/<file>` endpoint. A received object is read-only. Adding the same vCard to `People in photo` records who is depicted and leaves access unchanged. [Headless endpoint](../../one/packages/filer.runtime/src/filer/HeadlessObjectsEndpoint.ts) · [Object plan and receipts](../../one/packages/filer.core/src/FilesObjectPlan.ts) · [Sharing journal](../../one/packages/filer.core/src/SharingJournalFileSystem.ts) · [Grant and revoke protocol](../scripts/test-files-collections-integration.mjs)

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

A late delivery of an older cut cannot undo a replacement or a signed retirement. A pending replacement can coexist with a ready update from another sender. The desktop mount serves shared entries read-only. Expo uses the same accepted-share projection at its native domain root. [Selection and snapshot owner](../../one/packages/filer.core/src/AcceptedSharesProjection.ts) · [Desktop Files mount](../../one/packages/filer.runtime/src/filer/AcceptedSharesProjection.ts) · [Replacement and retirement tests](../../one/packages/filer.runtime/src/filer/AcceptedSharesProjection.test.ts)

## Open an accepted share in the Expo file provider

**How can the operating system reopen a share after the app leaves the foreground?** On sign-in, the app installs the share receiver before CHUM starts. It verifies the local audience and publisher authority, waits for the required objects and BLOBs, and commits the accepted projection. The native reader uses a catalog in storage shared with the host app.

```mermaid
flowchart TD
    head["Watch this owner's committed shares projection head"] --> state{"Head available?"}
    state -->|Withdrawn| clear["Clear the catalog and keep the visible domain registered"]
    state -->|Available| stage["Capture the snapshot and prepare a replacement or incremental update"]
    stage --> check{"Source anchor stable and expected checkpoint current?"}
    check -->|No| fail["Report publication failure and preserve the last committed checkpoint"]
    check -->|Yes| publish["Commit item rows, deletions and checkpoint atomically"]
    publish --> notify["Notify affected native containers"]
    notify --> read["iOS File Provider or Android DocumentsProvider reads the catalog and referenced bytes"]
```

Hiding Files closes the publisher and removes the domain. Showing it starts publication from the current head. During sign-out, the model drains any in-flight visibility change before closing its publisher and connections. [Mobile model](../one.filer.expo/src/runtime/Model.ts) · [Share admission](../../one/packages/filer.expo/src/share-receiver.ts) · [Head observer](../../one/packages/filer.expo/src/host.ts) · [Catalog publisher](../../one/packages/filer.expo/src/ProjectionPublisher.ts) · [Checkpoint tests](../../one/packages/filer.expo/test/projection.test.mjs)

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

Desktop `/Bilder` combines the owner’s writable library with verified incoming read-only collections. The publisher grants a specific collection to the paired identity. The receiver verifies the certificate chain and current manifest before exposing collection cards, media under `entries/<photo>/` and `one/` inspection data. Empty and pending-only collections disappear from the listing. The settings key remains `fotos`. A transferable original supplies the original file. A locator-only entry can supply a verified preview. The same Bilder surface also accepts picture collections from the Assembly release projection.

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
    evidence -->|Verified| project["Build the read-only health sections from accepted records"]
    project --> read["Open a patient summary, series export or certificate"]
    retire["Signed retirement or smaller replacement"] --> select
    select -->|Retired| remove["Remove its contribution and reconcile folder visibility"]
```

In `auto` mode the last retirement removes the mount when no qualifying publication remains. The settings key is still `health.flexibel`. [Clinical acceptance](../../one/packages/filer.runtime/src/filer/AcceptedHealthProjection.ts) · [Health section definitions](../../one/packages/health.core/src/health-filer-projection.ts) · [Restart, pending and retirement tests](../../one/packages/filer.runtime/src/filer/AcceptedHealthProjection.test.ts)

## Hide a folder without deleting its content

**If I hide Files, does Filer erase what I imported?**

```mermaid
flowchart TD
    edit["Edit folders.json on desktop"] --> validate["Validate complete modes and expected revision"]
    validate -->|Invalid or stale| reject["Return the settings error"]
    validate -->|Valid| persist["Commit instance TargetSettings for filer.folders"]
    remove["Remove a configurable root"] --> empty{"Root empty?"}
    empty -->|No| populated["Return ENOTEMPTY"]
    empty -->|Yes| hide["Request hidden mode"]
    hide --> persist
    mobile["Set Files visibility in mobile Settings"] --> persist
    persist --> project["Reconcile the accepted settings"]
    project --> desktop["Mount or unmount desktop views and update status.json"]
    project --> native["Start or close the mobile publisher and update the native domain"]
```

On desktop, edit `/ONE/System/settings/Filer/folders.json` and read the result in `status.json`. The available modes are `auto`, `visible` and `hidden`. Files is visible by default. Removing an empty configurable root hides it. Removing a nonempty root returns `ENOTEMPTY`. Mobile Settings applies the same preference to its Files projection and completes each stop or start before applying the next transition.

[Settings Book contract](dynamic-folder-configuration.md) · [Settings producer](../../one/packages/filer.core/src/filer-folder-settings.ts) · [Settings tests](../../one/packages/filer.core/src/filer-folder-settings.test.ts) · [Mobile settings surface](../one.filer.expo/app/%28tabs%29/settings.tsx) · [Mobile lifecycle](../one.filer.expo/src/runtime/Model.ts)

## Evidence and executable discovery

Run each command from the directory shown. The Windows mount check requires ProjFS.

| Check | Command from its directory | What it establishes |
| --- | --- | --- |
| Mobile discovery and invitations | `node --test test/device-discovery.test.mjs test/glue-presence-client.test.mjs test/invitation-codec.test.mjs test/device-context-supply.test.mjs` in `one.filer.expo` | Discovery source merging, authority-authenticated Glue presence, connection selection, invitation validation and encoded remote supply matching |
| Mobile lifecycle and Glue login | `node --test test/model-lifecycle.test.mjs test/glue-login.test.mjs` in `one.filer.expo` | Startup errors surface, reset ordering, enrolled identity and session lifecycle |
| Desktop provider selection | `node --test scripts/platform-packages.test.mjs` in Filer root | Native package selection retains platform adapters |
| Folder settings | `pnpm exec vitest run src/filer-folder-settings.test.ts` in `../one/packages/filer.core` | Complete mode validation, instance ownership and version admission |
| Folder projection and editable settings | `pnpm exec jest --runInBand --runTestsByPath src/filer/FilerFolderRegistry.test.ts src/filer/FilerSettingsFileSystem.test.ts` in `../one/packages/filer.runtime` | Empty-root removal persists hidden mode, populated roots reject removal, stale settings fail |
| Files and collections | `pnpm test:files` in Filer root | Builds canonical dependencies and tests content, restart and revocation between independent instances |
| Linux CLI and read callbacks | `npm run test:desktop` in `one.filer` | CLI startup and ONE instance creation with the native binding substituted, plus FUSE byte-count and error callbacks |
| macOS bridge | `swift test --package-path one.provider` in Filer root | Swift File Provider and host tests |
| Windows mount | `pnpm test:windows:runtime` in Filer root on Windows with ProjFS | Native namespace, persisted file and restart |
| Expo catalog | `node --test test/projection.test.mjs test/filer-withdrawal-keep-domain.test.mjs` in `../one/packages/filer.expo` | SQLite checkpoints, file references and last-share withdrawal |
| Browser landing and release | `node --test filer.browser/test/release.test.mjs` in Filer root | Landing-only availability and a combined release staged with a disposable app build |
| Browser components | `pnpm exec vitest run` in `../one/packages/filer.ui` | Explorer directory and preview behavior with an injected client |
| Browser runtime boundary | `pnpm exec jest --runInBand --runTestsByPath src/filer/filer-browser-boundary.test.ts` in `../one/packages/filer.runtime` | Portable projection entry and import boundary |
| Accepted file and clinical views | `pnpm exec jest --runInBand --runTestsByPath src/filer/AcceptedSharesProjection.test.ts src/filer/AcceptedHealthProjection.test.ts` in `../one/packages/filer.runtime` | Current selections, pending versions, restart and retirement |

Run `pnpm test:app-book` to check package discovery, platform and journey diagrams, evidence commands and source links. Run `pnpm test:files` to build the dependencies and exercise independent instances on a disposable relay. Native mount tests require the corresponding operating system and provider. [App Book catalog](../app-book.mjs)
