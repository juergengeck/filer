# Datatype Surfaces for Filer

**Status:** core contract, generic `SurfaceFileSystem`, and four domain surfaces (`Contact`, `Chat`, `Fotos`, `Health`) implemented and tested in `../one/packages/*`. Host binary encoders, disk-backed render persistence, and runtime mounts for `/Bilder`, `/Chats`, and `/Gesundheit` are deferred to Phase 2.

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
| Surface contract, registry, generic projector, collision-safe naming, `one/` layout, policy resolution | **`@refinio/filer.core`** (`surface.ts`, `surface-filesystem.ts`) | Zero domain schemas. Replaces hardcoded per-domain folder boilerplate. |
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

## Verification summary

All packages build, typecheck, and pass their suites after implementation:

| Package | Build & Typecheck | Tests |
| --- | --- | --- |
| `filer.core` | Pass | 72 passing across 13 files (`surface.test.ts`, `surface-filesystem.test.ts`, updated `ObjectFolderFileSystem.test.ts` / `FilesObjectPlan.test.ts`) |
| `contact.core` | Pass | 40 passing across 6 files (including `contact-surface.test.ts`) |
| `chat.core` | Pass | 427 passing (6 new in `ChatSurface.test.ts`) |
| `media.core` | Pass | 46 passing (7 new in `fotos-surfaces.test.ts`) |
| `health.core` | Pass | 74 passing (9 new in `health-surfaces.test.ts`) |

Two implementation constraints surfaced and were resolved during rollout:
- Zero-copy `blob` facets still require a non-empty `rendererVersion` field for uniform facet identity even though no render key is computed for them.
- Composite `tsc --build` required dev-only workspace links to `@refinio/filer.core` in the domain packages (lockfile diff contains workspace links only).

## Remaining work (Phase 2)

1. **Host `SurfaceEncoders` in `filer.runtime`:** Wire `resvg` for `rasterizeSvgToPng` and deterministic pure-TS OpenXML/CSV encoders for `encodeWorkbookToXlsx` / `encodeWorkbookToCsv`, replacing the `-95` stub.
2. **Disk-backed `SurfaceRenderStore` in `filer.runtime`:** Persist rendered facet versions under the instance cache directory (atomic `tmp` → `rename`, outside canonical ONE storage) and hook `sweepRenders()` into snapshot commits.
3. **Nested `nodes` traversal & cheap `stat()` in `SurfaceFileSystem`:** Extend `SurfaceFileSystem` (`readDir`, `readFile`, `stat`) to traverse nested `kind: 'nodes'` child groups (`entries/<photo>/...`, `series/<category>/...`) and return cached `SurfaceRenderStore.stat()` metadata on `stat()` without re-decoding binary bytes.
4. **Runtime mounts & native thumbnails:** Mount `/Bilder`, `/Chats`, and `/Gesundheit` onto `SurfaceFileSystem` with per-mount `SurfaceMountPolicy`, and connect `SurfaceThumbnail` to `NSFileProviderThumbnailing` (`fetchThumbnails`) in `one.provider`.
