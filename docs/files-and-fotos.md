# Files and shared Fotos collections

The macOS and Windows runtime serves imported files and Fotos collections through these mounts.

- `/Files` accepts dropped files and folders. Every imported file is a typed
  `FilerStoredEntry` with a native `referenceToBlob`; `FilerFilesRoot`, addressed
  by the instance owner, retains the exact entry versions. Original bytes are
  preserved, including non-photo files. Reimporting the same bytes at the same
  path is idempotent. A different file at an occupied path is rejected. Imported
  entries are read-only; directory capabilities permit adding children.
- `/Bilder` combines the signed-in owner's writable Fotos library with read-only
  collections shared from fotos.one. Each incoming collection folder is
  addressed by its scope ID and issuer, keeping different senders' collections
  separate. Incoming contents follow the sender's current `FotosShareManifest`
  and transferable original or preview BLOB variants. Collections expose `index.html`, `contact-sheet.svg`, an `entries/<photo>/` folder for each materialized photo with its original-media facet, and visible `one/` inspection data. Empty or pending-only collections are omitted.

Use the existing Filer pairing controls to pair Filer with fotos.one, then share
an individual collection to that Filer identity from fotos.one. A collection
appears after Filer verifies the share. In the default `auto` mode, `/Bilder`
opens as soon as the owner's library is available, including an empty library
before pairing. Its visibility can be overridden in
`/ONE/System/settings/Filer/folders.json`.

`/Files` is visible by default. Deleting an empty `/Files` folder changes its
configuration to `hidden`; deleting it never deletes imported content, and a
non-empty folder is rejected as `ENOTEMPTY`. The same settings book can restore
it or force either content projection visible or hidden. See
[Dynamic folder configuration](dynamic-folder-configuration.md).

The collection receiver walks the publisher’s `FotosShareIndex` for the local recipient. Each index entry names an exact certificate chain. The receiver in `fotos.core` verifies the recipient, issuer, scope,
certificate chain, and signature with the runtime's trusted keys. Revoked or
invalid shares are excluded. The Bilder surface resolves reads through the current collection source.
Changes to manifests and certificates invalidate observed Finder directories;
committed file imports do the same for `/Files`. Received shares and imported
file references survive runtime restarts.

No live account is connected by a source build. The installed native app needs
a rebuilt runtime bundle to pick up these mounts. `prepare:runtime` includes
`fotos.core` in the native dependency closure.

## Validation

```sh
pnpm test:files
```

This uses disposable independent ONE instances and a local relay to test BLOB
references, byte equality, repeated imports, concurrent folder imports, signed
collection sharing through CHUM, collection-only filtering, live membership,
restart, and revocation. It does not use a live fotos.one account.
