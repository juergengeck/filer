# filer

Monorepo for the current Filer workspace and platform-specific filesystem providers.

The root workspace consumes and evolves the shared ONE packages in `../one/packages/*`. This is Filer's canonical platform base, including `one.core`, `trie.core`, `chat.core`, and `refinio.api`. `../one-experimental` remains the base for Flexibel only; Filer must not depend on or make shared-platform changes there.

## Platforms

| Platform | Entry point | Filesystem owner |
| --- | --- | --- |
| Linux | `one.filer` CLI and `fuse-native` | Replicant composes the mounted filesystem. The `one.fuse3` adapter builds separately. |
| Windows | `FilerDesktop` and ProjFS | The packaged Node host injects the ProjFS provider into `filer.runtime`. |
| macOS | Finder File Provider and `OneFilerHost` | The extension uses an authenticated app-group socket. The host forwards operations to `filer.runtime` over stdio. |
| Expo | `one.filer.expo` on iOS and Android | The app publishes accepted shares into a catalog for File Provider or DocumentsProvider. |
| Browser | `filer.browser` landing page and shared `filer.ui` explorer | The explorer takes a host-supplied `FilerClient`. The standalone app source location is TBD. |

The Filer App Book traces each platform and maps file imports, sharing, folder settings and native publication to executable evidence. The package exports the catalog at `./app-book`. [Filer App Book](docs/FILER-APP-BOOK.md)

For Windows development and installation, see the [validation record](docs/windows-update.md), [ProjFS build instructions](one.projfs/README.md) and [desktop installer](windows/README.md). `pnpm test:windows` runs disposable native mounts. The full host requires the canonical Fotos checkout.

## macOS and Windows filesystem layout

The root exposes content folders dynamically. `Files` is visible by default for BLOB-backed imports. `Bilder` opens the owner’s Fotos library and verified incoming collections, including an empty root before pairing. Verified health publications appear under `Gesundheit`. See [Files and Fotos](docs/files-and-fotos.md) and [Dynamic folder configuration](docs/dynamic-folder-configuration.md).
The `/objects` catchall belongs to the vger.headless API and is deliberately not mounted in the Filer UI.

System folders live under `ONE`:

```text
ONE/
├── System/
│   ├── debug/
│   ├── journal/
│   ├── models/
│   ├── objects/
│   ├── settings/
│   │   └── Filer/
│   │       ├── folders.json
│   │       └── status.json
│   └── types/
└── invites/
```

`ONE/System/settings/Filer/folders.json` is the writable settings-book projection for folder visibility. `status.json` reports the configured mode, detected content, and effective mount state. Chats, contacts, and visible domain folders remain at the filesystem root. Existing model libraries migrate to the new path on startup while preserving item identities and file content.

## Workspace Commands

The repository root provides pnpm entrypoints for the active platform packages:

```bash
pnpm install
pnpm build
pnpm test
pnpm clean
```

`pnpm build` builds sibling `../one` dependencies first, then the local packages for the current platform. Linux retains `one.filer` and `one.fuse3`; macOS retains `one.filer` and `one.provider`; Windows builds `one.projfs`.

`pnpm test` runs the macOS provider IPC smoke test. The legacy FUSE tests are available as `pnpm test:filer`, but they require a working `fuse-native` build for the current Node/platform combination.

The macOS app bundles Node.js and the canonical `filer.runtime` entry point. Its host uses the `refinio.api` operation transport over inherited pipes. See [provider build and runtime instructions](one.provider/README.md).

`pnpm test:fotos` builds and tests Fotos browsing, importing, pairing, and sync through the Swift bridge. See [Fotos integration](docs/fotos-integration.md) for coverage, the runtime command, and the remaining native Finder installation blocker.

Focused macOS File Provider commands are also available from the root:

```bash
pnpm build:provider
pnpm build:provider:swift
pnpm test:provider:ipc
pnpm test:provider:connection
```
