# one.filer.expo — standalone ONE Filer mobile host

Thin Expo host app for ONE Filer. It runs ONE in-process and publishes the
authenticated owner's accepted-share projection into a native SQLite catalog.
On iOS, the catalog and ONE storage live in the `group.one.filer` App Group;
the embedded `OneFilerExtension` exposes them in Apple Files. On Android,
the catalog and ONE storage live in app-private storage and a DocumentsProvider
exposes them to the system document picker. Both use the name **ONE Filer**.
The web target does not provide native Files integration.

This directory is the app shell. The reusable native/runtime pieces live in
`../../one/packages/filer.expo` (`share-receiver`, `host`, config plugin),
relative to this directory.

## Setup

Requires Node 22+, `corepack`, Xcode 15+ (iOS) or an Android SDK (Android),
and the shared platform checkout at `../../one` (vendored package sources
are configured in `.vendorrc.json`).

```bash
pnpm run vendor:setup   # pack workspace deps -> vendor/, install, verify pins
pnpm run build          # tsc --noEmit
npx expo prebuild --platform ios --clean
```

Verify the generated `ios/OneFilerExtension` embeds `OneFilerCore`,
`group.one.filer`, `one.filer.extension` and `UIApplicationSceneManifest`,
then open `ios/*.xcworkspace` in Xcode.
For Android, use `pnpm run android` to generate and build the native host.
LAN discovery requires a native build with the Bonjour/Zeroconf module linked.

## App structure

- `app/_layout.tsx` — boot: resolves native `one-storage` via
  `getFilerOneStorageUri()` before `MultiUser` opens it, restores a saved Glue
  session or offers Glue/local sign-in, then mounts the authenticated tabs.
- `ios-ui/services/glue-login.ts` — canonical Glue mobile authentication for
  `https://filer.one`, browser authentication and SecureStore session storage.
  New enrollment installs the supplied identity keys; returning sessions reopen
  the existing local instance. Missing local data requires signing in again.
- `app/(tabs)/files.tsx` — runtime/peer status, folder modes, and the Apple Files
  shortcut. Android's native projection is available through the system
  document picker.
- `app/(tabs)/devices.tsx` — own/paired devices, LAN and Glue presence discovery,
  connect actions, and create/accept IoM or IoP pairing invitations.
- `app/(tabs)/settings.tsx` — `filer.folders` visibility toggles
  (`files`, `fotos`, `health.flexibel`), identity, storage reset.
- `src/runtime/Model.ts` — `MultiUser` auth, settings, `LeuteModel` and
  `ConnectionsModel`. It installs `startFilerShareReceiver` before CHUM starts,
  then starts discovery and `startFilerHostProjection`. The host publishes the
  committed accepted-share head; imported projection records are never trusted
  as native catalog input. The `files` folder mode stops/resumes publication;
  teardown drains pending visibility work before closing the publisher.
- `src/runtime/device-discovery.ts` — merges LAN mDNS and authority-backed
  Glue presence. iOS prefers the FilerExpo native Bonjour bridge; Android uses
  `react-native-zeroconf`. Discovered-device connections and pairing use the
  comm-server relay and hand authenticated sockets to ConnectionsModel for CHUM.
- `src/runtime/device-context-supply.ts` — publishes canonical `RuntimeSupply`
  device context, grants access to the owner and trusted peers, and matches
  received supplies for verified discovery and paired-device views. Detailed
  device context travels through authenticated storage/CHUM rather than LAN TXT.

## Branding assets

`assets/icon.png` (1024, opaque), `splash-icon.png` (1024, white olive on
black, splash background `#000000`), `adaptive-icon.png` (1024 foreground) and
`favicon.png` (64) are exported from `assets/olive.svg` (ImageMagick MSVG
renderer, pixel-verified). Re-export from the SVG if the artwork changes.

## Deferred to follow-ups (explicit)

- **Direct transports**: LAN mDNS discovery is wired, but this host does not
  dial/listen with QuicVC. Pairing and synchronization use the comm-server relay.
- **Channel-demand import gating**: the CHUM prefilter in `Model.ts` enforces
  the trust-free subset of `createFilerFilesSyncRules` (receiver-local
  projection types + `Access`/`IdAccess`/`Group` never import). Authoritative
  share verification is the `AssemblyPlan` admission in `share-receiver`.
  Per-channel trust gating arrives with the module-graph connection stack.
- **GlueModule IoM settings sync**: `filer.folders` is local-first with a live
  subscription; remote IoM edits from desktop flow once the settings sync lane
  is attached.
- **Write-back**: `/Files` is read-write in-app (via `FilerFolderFileSystem`) and
  from Apple Files (`OneFilerExtension`) and Android Files (`OneFilerDocumentsProvider`)
  through the SQLite `pending_writes` outbox; `/Files/Geteilt` and rendered
  datatype surfaces remain read-only.
- **One-time permissions**: Camera, Photo Library, Local Network, and native
  Files guidance are requested once on first sign-in (`PermissionsSetupModal`)
  and persisted in `AsyncStorage` so screens never re-prompt.

## Handoff: Xcode archive, TestFlight, on-device smoke

`expo prebuild` and `tsc` are runnable here. The Xcode archive, TestFlight
upload and the on-device smoke test (sign in, share a folder cut, browse in
Files with the app force-quit, withdraw the share) need Apple signing assets
and a device, and stay with you.
