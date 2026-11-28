# Datatype Surfaces for Filer

**Status:** core contract, generic `SurfaceFileSystem` (including nested `nodes` traversal, cached-size `stat()`, and `fetchThumbnail`), four domain surfaces (`Contact`, `Chat`, `Fotos`, `Health`), host plumbing (`refinio.api` deterministic XLSX/CSV encoders, `resvg` SVG→PNG rasterizer, disk-backed `SurfaceRenderStore`, `filer:fetchThumbnail` RPC), all three runtime mounts (`/contacts`, `/Chats`, `/Gesundheit`, `/Bilder`), and the shared Swift thumbnail shim (`FilerBackend.fetchThumbnail` + `FileProviderExtension.fetchThumbnails`) are implemented and tested in `../one/packages/*`. Remaining handoff is app-side only: a concrete backend calling the RPC and the `NSFileProviderExtension` subclass override forwarding to the shim.

## Decision

Every ONE datatype has three layers across `../one/packages/*`:

1. **Recipe** — canonical content-addressed storage schema.
2. **Model / Plan** — state transitions, authorization, and domain rules.
3. **Surface** — portable presentation and interchange contract defining how an entity or collection projects to humans, external applications, and raw ONE inspection.

Filesystems do not support HTTP content negotiation. A **Surface** solves this by projecting each entity (or collection) as a folder containing typed **facets** (visual previews, standard interchange files, zero-copy BLOBs) alongside a uniform, visible `one/` folder carrying canonical ONE metadata and payloads.

```text
<Entity Name>/
  <interop facet>     # e.g. Alice Smith.vcf, chat.md, bodyTemperature.fhir.json, *.xlsx
  <preview facet>     # e.g. card.png, chat.html, summary.html, trend.png, contact-sheet.svg
  one/                # visible canonical ONE inspection folder (uniform across all datatypes)
    identity.json
    object.json
    ...
```

## Ownership boundaries

This extends [DOMAIN_COLLECTIONS_AND_SHARING.md](../DOMAIN_COLLECTIONS_AND_SHARING.md) and keeps Filer domain-free while avoiding native binary dependencies inside browser/Expo-compatible domain packages:

| Responsibility | Owner | Notes |
| --- | --- | --- |
| Domain formats (`.vcf`, `.md`, `.fhir.json`, HTML bodies, SVG graphics, `SurfaceWorkbook` tables) | **Domain package** (`contact.core`, `chat.core`, `media.core`, `health.core`) | Pure TypeScript. No filesystem, disk, or native encoder imports. Reusable outside Filer (UI, CLI, agents). |
| Surface contract, registry, generic projector, collision-safe naming, `one/` layout, policy resolution | **`@refinio/filer.core`** (`surface.ts`, `surface-filesystem.ts`) | Zero domain schemas — and zero imports of domain packages, not even type-only: domain surface-types back-import the filer contract in their declarations, so any filer→domain edge closes a composite-build cycle. Mount wrappers stay generic; hosts bind concrete entity types and mappers. Replaces hardcoded per-domain folder boilerplate. |
| Visual theme tokens & offline CSP-locked HTML shell | **Host theme** (`FilerDocumentTheme` / `SurfaceTheme`) | Passed into HTML/SVG facets so all datatypes share one visual language. |
| Binary encoders (`resvg` SVG→PNG, `.xlsx`, `.csv`) | **Host runtime** (`filer.runtime` via `SurfaceEncoders`) | Platform-neutral `filer.core` ships a fail-fast `-95` (`ENOTSUP`) stub when encoders are omitted. |
| Materialization policy (`lazy` vs `persisted`) and disk-backed render cache | **Host runtime** (`filer.runtime` via `SurfaceMountPolicy` + `SurfaceRenderStore`) | Stored outside canonical ONE storage (never CHUM-synced); safe to delete and rebuild; swept against active snapshots. |

### Lazy vs. persisted materialization

Because materialization is a **host mount policy** rather than a surface property, lazy and persisted strategies coexist cleanly on the same `DatatypeSurface<T>` contract:

- A `/Gesundheit` mount can enforce `{ materialization: 'lazy' }` — preserving Phase 1–2 zero pre-materialized BLOB semantics for clinical views.
- A `/Contacts` mount can default to `'lazy'` with `facetOverrides: { 'card-png': 'persisted' }` — rasterizing `card.png` once per `(entityId, versionHash, facetId, rendererVersion, themeVersion, encoderVersion)` into the host `SurfaceRenderStore`.
- Zero-copy `blob` facets always resolve to `'lazy'` and read directly from ONE BLOB storage without touching `SurfaceRenderStore`.

## Core contract (`@refinio/filer.core/surface`)

Implemented in `../one/packages/filer.core/src/surface.ts` and `../one/packages/filer.core/src/surface-filesystem.ts`:

- **Facet kinds (`SurfaceFacet`):**
  - `blob` — zero-copy pass-through to an existing ONE `BLOB` hash (`size`, `mime`, `blobHash`; carries an inert `rendererVersion` for facet identity).
  - `bytes` — pre-encoded `ArrayBuffer`.
  - `text` — UTF-8 text (`.vcf`, `.md`).
  - `json` — deterministic pretty-printed JSON (`.fhir.json`).
  - `html` — semantic HTML body wrapped by the host `SurfaceTheme` into an offline CSP-locked document.
  - `svg` — pure SVG optionally flagged `rasterizeTo: 'png'` (or `.png` filename) for host rasterization.
  - `table` — host-independent `SurfaceWorkbook` (`sheets`, typed `columns`, `rows`, optional `summary`, pinned `timestampMs`) encoded to `.xlsx` or `.csv` by `SurfaceEncoders`.
- **Visible `one/` folder (`SURFACE_ONE_FOLDER = 'one'`):** Every surface returns `SurfaceOneEntry[]` (JSON or text, flat or nested paths such as `records/<hash>.json`).
- **Native thumbnails (`SurfaceThumbnail`):** Kept separate from visible directory files (`blob`, `svg`, or `facet` reference) so original media entries never substitute thumbnails for file content.
- **Relationships (`SurfaceRelationship`) & child groups (`SurfaceChildGroup`):** Supports named relationship folders (`Shared with`, `People in photo`) and nested child containers (`kind: 'facets'` for attachments, `kind: 'nodes'` for collection entries/series).
- **Reference codec (`SurfaceReferenceCodec`):** `parseReference(filename, bytes)` extracts canonical target IDs on drop; `isCompanionPath(relativePath)` allows OS recursive folder copy/delete of multi-file folders (`card.png`, `one/*`) to stage and clean up as non-authoritative no-ops without failing with `EROFS`.
- **Render keys & GC:** `computeFacetRenderKey(...)` derives deterministic cache keys without rendering bytes; `SurfaceFileSystem.sweepRenders()` drops unreferenced entries from `SurfaceRenderStore`.
- **Registry (`SurfaceRegistry`):** Maps ONE datatype names to `DatatypeSurface<T>`; idempotent on identical re-registration and fail-fast on conflicting duplicate owners.

## Implemented domain surfaces

### 1. Contacts (`../one/packages/contact.core`)

- **Files:** `packages/contact.core/src/surface-types.ts`, `packages/contact.core/src/contact-surface.ts`
- **Exported surface:** `ContactSurface` (`type: 'Contact'`, `nodeKind: 'entity'`)
- **Projection (`<Display Name>/`):**
  - `<Display Name>.vcf` (`interop`, `text/vcard`) — deterministic RFC 6350 vCard 4.0 with 75-octet folding, sorted endpoints, `UID:urn:one:person:<personId>`, and `X-ONE-CONTACT-REFERENCE:ONE-FILER-CONTACT-REFERENCE-V1 <personId>`. Replaces legacy `index.html`.
  - `card.png` (`preview`, `svg` → `png`, 800×450, `defaultMaterialization: 'persisted'`) — deterministic SVG business card rasterized by host encoders.
  - `one/identity.json`, `one/object.json`.
- **Reference codec & sharing integration:**
  - `parseContactVcardUid` extracts the single unambiguous `UID:urn:one:person:<64-hex>` line; `isCompanionPath` marks `card.png`, `one`, and `one/*` as companion paths.
  - `ContactsFileSystem` (`packages/filer.core/src/ContactsFileSystem.ts`) delegates to `SurfaceFileSystem` over a host-supplied `ContactSurface` (defaulting to lazy materialization with `'card-png': 'persisted'` and the `-95` encoder stub when no host encoders are injected).
  - `ObjectFolderFileSystem` (`packages/filer.core/src/ObjectFolderFileSystem.ts`) accepts both strict vCard drops (`parseContactReferenceVcard`) and legacy HTML references, and stages/cleans up companion `card.png` and `one/` entries without granting access until a valid reference file arrives.

### 2. Chat (`../one/packages/chat.core`)

- **Files:** `packages/chat.core/src/types/SurfaceTypes.ts`, `packages/chat.core/src/types/ChatSurface.ts` (covered by the existing `./types/*` export)
- **Exported surface:** `ChatTopicSurface` (`type: 'Topic'`, `nodeKind: 'entity'`)
- **Projection (`<Topic Title>/`):**
  - `chat.html` (`content`, `html`) — deterministic time-then-hash message order, escaped bodies, links into `./attachments/<filename>`.
  - `chat.md` (`interop`, `text/markdown`) — portable plain-text transcript with participant list and attachment inventory.
  - `attachments/` (`childGroups`, `kind: 'facets'`) — zero-copy `blob` facets backed directly by ONE BLOB hashes.
  - `one/identity.json`, `one/object.json`, and conditional `one/trie.json` when `trieSummary` is present.
- **Mutation posture:** No `referenceCodec` or `relationships` — topics accept no drops by design.

### 3. Fotos (`../one/packages/media.core`)

- **Files:** `packages/media.core/src/fotos-surface.ts` (exported as `@refinio/media.core/fotos-surface` and from barrel)
- **Exported surfaces:**
  - **`FotosEntrySurface`** (`type: 'FotosEntry'`, `nodeKind: 'entity'`):
    - `<filename>` (`content`, `blob`) — zero-copy original media BLOB; never substituted by a thumbnail.
    - `thumbnail` (`SurfaceThumbnail`, `kind: 'blob'`) — separate native preview reference.
    - `one/identity.json`, `one/object.json`, conditional `one/exif.json`.
    - Read-only `Shared with` and `People in photo` relationship listings (authoritative grants continue flowing through the object-folder / Fotos sharing mechanism).
  - **`FotosCollectionSurface`** (`type: 'FotosCollection'`, `nodeKind: 'collection'`):
    - `index.html` (`content`, `html`) — standalone collection gallery without hardcoded entry links, keeping `SurfaceFileSystem` as the single owner of filename sanitization and collision suffixes.
    - `contact-sheet.svg` (`preview`, `svg`) — deterministic labeled entry grid.
    - `entries/` (`childGroups`, `kind: 'nodes'`) — materialized `FotosEntry` child nodes.
    - `one/identity.json`, `one/object.json` (with sorted per-entry summaries), and read-only `Shared with` listing.

### 4. Health (`../one/packages/health.core`)

- **Files:** `packages/health.core/src/surface-types.ts`, `packages/health.core/src/health-surfaces.ts` (exported as `@refinio/health.core/surface-types` and from barrel)
- **Exported surfaces:**
  - **`HealthObservationSeriesSurface`** (`type: 'HealthObservationSeries'`, `nodeKind: 'entity'`):
    - `summary.html` (`summary`, `html`) — chronological clinical table and verified-certificate count.
    - `<category>.fhir.json` (`interop`, `application/fhir+json`) — deterministic FHIR R4 collection `Bundle`: `Observation` with LOINC `8310-5` for body temperature and WBC panel components, recursive `QuestionnaireResponse`, `Encounter` with v3-ActCode `class` and `period`, baseline `Observation`, and `Provenance` for questionnaire attestations.
    - `<category>.xlsx` (`interop`, `table`, `format: 'xlsx'`) — `SurfaceWorkbook` with `Records` and `Evidence` sheets.
    - `trend.png` (`preview`, `svg` → `png`) — deterministic multi-stream SVG trend chart with per-stream normalization and legend, rasterized by host encoders.
    - `one/identity.json`, `one/object.json`, `one/records/<objectHash>.json`, and conditional `one/certificates.json`.
  - **`HealthPatientSurface`** (`type: 'HealthPatient'`, `nodeKind: 'collection'`):
    - `summary.html` (`summary`, `html`) — patient overview across clinical series.
    - `series/` (`childGroups`, `kind: 'nodes'`) — sorted `HealthObservationSeries` child nodes.
    - `one/identity.json`, `one/object.json`, conditional `one/certificates.json`.

## Host plumbing (`../one/packages/refinio.api`)

- **Encoders (`packages/refinio.api/src/filer/surface-encoders.ts`):**
  - `createSurfaceEncoders()` provides:
    - `encodeWorkbookToXlsx` — deterministic pure-TypeScript OpenXML writer built on `fflate` (`0.8.2`), using inline strings, 31-char OOXML-sanitized sheet names, and per-file ZIP `mtime` derived from `workbook.timestampMs` with `PINNED_RENDER_MTIME` (`2024-01-01T00:00:00.000Z`) fallback (never wall-clock).
    - `encodeWorkbookToCsv` — RFC 4180 CSV encoder.
    - `rasterizeSvgToPng` — `@resvg/resvg-js` (`2.6.2`) with one vendored Inter variable TTF (SIL OFL 1.1, `src/filer/fonts/`, copied to `dist` by `scripts/copy-surface-font.mjs`) passed via `fontFiles` and `loadSystemFonts: false`; width/height options map to `fitTo`, no options keeps the SVG view size. The `-95` (`ENOTSUP`) path remains only as a fail-fast fallback when the native binding cannot load, so `FilerRuntime` still boots on exotic platforms.
- **Disk-backed render store (`packages/refinio.api/src/filer/surface-render-store.ts`):**
  - `createDiskSurfaceRenderStore(dir)` stores content-addressed 64-char lowercase hex files via atomic `tmp` → `rename` (with monotonic per-process staging names and failure cleanup for concurrent `put()` safety), validates keys/ranges fail-fast with `-22`, supports bounded range reads, and sweeps unreferenced keys while ignoring in-flight `.tmp-*` crash/staging files.
- **Runtime wiring:**
  - `FilerRuntime` injects `createSurfaceEncoders()` and a disk store at `<instance>/filer-renders` into `/contacts`.
  - `createFilerWithPairing` injects `createSurfaceEncoders()` with the default in-memory render store.

### SVG→PNG rasterization strategy (per-host, not WASM)

Domain packages emit pure SVG strings with zero rasterizer dependencies, and `SurfaceEncoders.rasterizeSvgToPng` is injected by each host runtime rather than forcing a single WASM dependency:

| Host | SVG / PNG strategy | Rationale |
| --- | --- | --- |
| **Headless & Desktop Node** (`refinio.api`, `filer.runtime`, `vger.headless`, `one.provider`, `one.fuse3`, `one.projfs`) | `@resvg/resvg-js` (prebuilt Rust N-API) + one bundled sans-serif font buffer | Faster and lower-memory than WASM, no `node-gyp` build step, no `.wasm` bundling/init overhead in desktop installers, and byte-identical output across macOS/Linux/Windows. `refinio.api/src/filer/` is already Node-only (`node:fs/promises`). |
| **Expo / Mobile** (`filer.expo`) | Render SVG directly in UI (`react-native-svg` / Skia); inject native Skia (`@shopify/react-native-skia`) or platform CoreGraphics/ImageIO only where PNG bytes are required | Hermes does not ship WebAssembly out of the box, so `@resvg/resvg-wasm` does not solve mobile. |
| **Browser** | Render SVG directly in DOM; use `<canvas>` for explicit PNG export | Native browser capability without shipping a multi-megabyte WASM binary. |

WASM (`@resvg/resvg-wasm`) is reserved only for constrained edge/worker environments (e.g. Cloudflare Workers) where neither DOM `<canvas>` nor Node N-API is available.

## Verification summary

All packages build, typecheck, and pass their suites after implementation:

| Package | Build & Typecheck | Tests |
| --- | --- | --- |
| `filer.core` | Pass | 82 passing across 13 files (5 new `fetchThumbnail` projector tests in `surface-filesystem.test.ts`) |
| `contact.core` | Pass | 41 passing across 6 files (`ContactSurface` thumbnail reuses `card-png`) |
| `chat.core` | Pass | 427 passing across 50 files (`ChatTrieFileSystem` + 4 mount tests retired with the glue `/chats` mount; +2 from an untracked parallel-work integration file) |
| `filer.runtime` | Pass (`tsc --build`, vitest) | 21 passing across 4 files (glue `/chats` → surface `/Chats`) |
| `media.core` | Pass | 46 passing (7 new in `fotos-surfaces.test.ts`) |
| `health.core` | Pass | 74 passing (9 new in `health-surfaces.test.ts`) |
| `refinio.api` (`src/filer`) | Pass | 230 passing across 37 files (hydrated contact entities + vCard/thumbnail render chain) |
| `refinio.cli` | Pass (`tsc`, jest) | 60 passing across 5 command suites (6 new `filer export` tests: file, tree, RPC-error, cleanup-on-401, traversal-reject, token-required) |
| `filer.runtime` | Pass | 21 passing across 4 files (glue `/chats` → surface `/Chats`; root lists `Chats` + `Bilder`) |
| `filer.swift` | Pass (`swift build` / `swift test`) | 48 passing (2 new `fetchThumbnails` shim tests in `FileProviderExtensionTests`) |
| `one.provider` | Pass (`swift build` / `swift test`) | 94 passing, 7 pre-existing env-gated skips (4 new `ThumbnailBridgeTests`: valid PNG, null absent, `-32601` unsupported, malformed rejected) |

Two implementation constraints surfaced and were resolved during rollout:
- Zero-copy `blob` facets still require a non-empty `rendererVersion` field for uniform facet identity even though no render key is computed for them.
- Composite `tsc --build` required dev-only workspace links to `@refinio/filer.core` in the domain packages (lockfile diff contains workspace links plus pinned `fflate@0.8.2` only).

## Remaining work

1. **Runtime mounts done; thumbnail chain done through RPC:** `/Chats`, `/Gesundheit`, and `/Bilder` are all mounted on `SurfaceFileSystem` (see above). `SurfaceFileSystem.fetchThumbnail(path)` resolves folder thumbnails without touching directory entries — `blob` specs read straight from BLOB storage, `svg` specs rasterize via host encoders, `facet` specs reuse the entity's own rendered facet (contacts reuse `card-png`; Fotos entries carry blob refs; nested series/photo nodes supported) — returning `{content, mime}` or `undefined` when a folder carries none. All four mount wrappers delegate it, `TemporaryFileSystem` routes it to the owning mount, and `FileProviderOperations` exposes it as `filer:fetchThumbnail` (base64 `{content, mime}`, `null` when absent, `-32601` when the filesystem has no thumbnail support). On Swift, `FilerBackend.fetchThumbnail(for:)` (default `nil`, non-breaking) plus `FileProviderExtension.fetchThumbnails(...)` mirror `NSFileProviderThumbnailing`, and `one.provider` implements the app side: `ONEBridge.fetchThumbnail` calls the RPC (nil on JSON null or `-32601`) and the replicated extension forwards `fetchThumbnails` verbatim to the shared shim. Remaining step is a live Finder check on an installed extension. Also fixed en route: `summarizeHealthPayload` now surfaces certified recipe `$type$` payloads (`SpasticityAssessment`, `BodyTemperature`, ...) by type name instead of `Clinical record`, since real evidence payloads are recipe-shaped, not `HealthRecord`-kind-shaped.
2. **App-side adoption plan (Fotos, Edda, Vger + `one.provider` handoff):** See [surface-app-rollout-plan.md](surface-app-rollout-plan.md).
