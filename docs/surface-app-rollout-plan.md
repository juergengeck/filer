# Datatype Surfaces Rollout Plan: Fotos, Edda, and Vger

**Status:** proposed implementation plan
**Prerequisite complete:** core contract (`filer.core`), four domain surfaces (`contact.core`, `chat.core`, `media.core`, `health.core`), host encoders & disk render store (`refinio.api`), all four runtime mounts (`/contacts`, `/Chats`, `/Gesundheit`, `/Bilder`), `filer:fetchThumbnail` RPC, and the `filer.swift` thumbnail shim. See [datatype-surfaces.md](datatype-surfaces.md).

## Goals

1. Complete the macOS app-side `NSFileProviderThumbnailing` handoff in `one.provider` so Finder immediately renders surface thumbnails across all mounts.
2. Adopt the shared `../one/packages/*` surfaces inside **Vger**, **Fotos**, and **Edda** so in-app previews, exports, and Filer mounts produce byte-identical outputs from a single domain-owned renderer.
3. Enforce the per-host encoder split across every app:
   - **Node / Desktop / Headless** (`vger.headless`, `vger.cube`, `edda.cube`, `fotos.headless`, `filer.runtime`): `@resvg/resvg-js` (with bundled Inter font) + `fflate` XLSX/CSV + disk `SurfaceRenderStore`.
   - **Browser** (`vger.browser`, `fotos.browser`, `edda.browser`): direct SVG/HTML rendering in DOM, pure-JS `fflate` for `.xlsx`/`.csv`, `<canvas>` only for explicit PNG export (no WASM).
   - **Expo / Mobile** (`vger.expo`, `fotos.expo`, `edda.expo`): direct SVG via `react-native-svg` / Skia, pure-JS `fflate` for `.xlsx`/`.csv`, zero WebAssembly (Hermes lacks WASM) and zero native Node bindings.

---

## Milestone 0: OneFiler macOS Thumbnail Handoff (`filer/one.provider`) — done

Implemented and tested; remaining step is a live Finder check on a machine with the extension installed:

- **`one.provider/Sources/OneFiler/ONEBridge.swift`:** `fetchThumbnail(for:)` resolves the item path (prefers `ONEObject.path`, falls back to `resolvePath(id)`), calls `sendRequest(method: "fetchThumbnail", ...)`, base64-decodes `content` into `(Data, mimeType)`, and returns `nil` for JSON `null` or `-32601` (unsupported runtime). `sendRequest` was split into a nullable `sendRequestRaw` plus a validating wrapper so every existing caller is untouched.
- **`one.provider/Sources/OneFiler/FileProviderExtension.swift`:** Conforms to `NSFileProviderThumbnailing` and forwards `fetchThumbnails` verbatim to the shared `reads.fetchThumbnails(...)` in `OneFilerCore` (protocol requires `Data?`, not `NSData?`, on this SDK).
- **Verification:** 4 new `ThumbnailBridgeTests` (valid PNG, null absent, `-32601` unsupported, malformed payload rejected) plus 2 new `OneFilerCore` shim tests; `swift build` + `swift test` green in both packages. Live Finder verification on `/Contacts` (`card.png`) and `/Bilder` still needs a manual pass on an installed extension.

---

## Milestone 1: Vger (`/Users/gecko/src/vger` + `../one/packages/vger.*`)

**Surfaces consumed:** `ContactSurface` (`@refinio/contact.core`), `ChatTopicSurface` (`@refinio/chat.core`).
**Filer mounts exercised:** `/contacts`, `/Chats`, `/Objects`.

### 1.1 Rich Contact Entities & Business-Card / vCard Adoption

- **Hydrate full `ContactSurfaceEntity` fields in Filer wiring (done in `one`):** `getFilerContacts` now resolves profile communication endpoints plus the Person email, the latest `PersonImage`/`ProfileImage` as a `PHOTO` avatar (MIME sniffed from magic bytes, unreadable images skipped), `profileIdHash`, and the canonical Person payload, with a content-derived `versionHash`; `toSurfaceEntity` maps everything into the surface entity. Not available from `LeuteModel` and therefore omitted: organization/roleTitle/Glue handle, relationships, milestones (fields stay optional and the mount projects partial contacts). Composite `tsc --build` stays cycle-free: the `Gesundheit`/`Bilder` mount wrappers are generic over the entity type (their domains back-import the filer contract), while `contact`/`chat` surface-types never import filer at all.
- **In-app contact export & card preview (`vger.ui`, `vger.browser`, `vger.cube`, `vger.expo`):**
  - Wire “Export vCard (`.vcf`)” to `buildContactVcard` from `@refinio/contact.core`.
  - Wire “Share / Preview Business Card” to `renderContactCardSvg` (rendered inline in `vger.browser` / `vger.expo`, exported as PNG via `<canvas>` in browser and `@resvg/resvg-js` in `vger.cube` / `vger.headless`).
- **Sharing drag-and-drop continuity:** Confirm headless `/objects` and `/contacts` endpoints use `ContactsFileSystem` (`<Name>.vcf`, `card.png`, `one/`) and `ObjectFolderFileSystem`’s vCard reference import (`parseContactReferenceVcard`) with companion path staging (`card.png`, `one/*`).

### 1.2 Chat Surface Unification

- **In-app & CLI chat export (`vger.ui`, `vger.browser`, `vger.cube`, `vger.cli`):** Back “Export Conversation” (HTML / Markdown) with `ChatTopicSurface` (`buildChatHtmlBody`, `buildChatMarkdown`) so downloaded transcripts match `/Chats/<Topic>/{chat.html, chat.md}` byte-for-byte.
- **Consolidate legacy `ChatTrieFileSystem` (done in `one`):** Its only mount was the glue runtime's `/chats`; the HTML/Markdown renderers were never duplicated (the trie FS already delegates to `ChatTopicSurface` via `loadChatTopicSurfaceFromTopic`). Parity confirmed — trie roots flow through `trieSummary` into `one/trie.json`, attachments are zero-copy blob facets with chunked reads — so the glue mount is now the surface `/Chats` (`ChatsFileSystem` + `listChatTopicEntities`, exported from `@refinio/api/filer`) and `ChatTrieFileSystem.ts` plus its 4 mount tests are deleted (425 chat.core tests green). The trie domain itself (`ChatTrie*` recipes/services, `ExportPlanSimple`'s `messages.json`, debug `listTopicTries`) is untouched. Follow-up hardening in the same pass: all four mount wrappers are now generic over the entity type (concrete `HealthPatientSurfaceEntity`/`FotosCollectionSurfaceEntity`/`ContactSurfaceEntity` imports would close a composite-build cycle through the domain packages' declarations, since those dists back-import the filer contract), `toContactSurfaceEntity` moved host-side to `refinio.api` with a total endpoint order and oneObject in the version hash, the shared `surface-theme` module unifies the four copied theme/encoder blocks behind `FILER_MOUNT_THEME_VERSION=v2`, chat versions now mix title/roster/message-count, and glue subscribes channelManager/topicModel/leute updates so Finder wakes without the trie manager.
- **CLI surface command (`vger.cli`): done in `one` as `filer export <remote-path> <local-path>`** — adapted from the `SurfaceRegistry` sketch because `refinio.cli` is remote-only (QUIC/HTTP to a running instance, no local runtime). It walks the projected tree with the existing `filer:readFile`/`readFileInChunks` JSON-RPC (`POST /filer/rpc` + Bearer token, 1 MiB bounded ranges) and mirrors files locally; no server changes. In-app export wiring inside the vger checkout stays blocked on its uncommitted export-plan work.

### 1.3 Host Bundle Boundaries & Verification

- `vger.headless` and `vger.cube` (Electron main) consume `createSurfaceEncoders()` and `createDiskSurfaceRenderStore(<instance>/filer-renders)` from `@refinio/api/filer`.
- Verify `vger.browser` and `vger.expo` production builds contain zero Node `fs` or `@resvg/resvg-js` imports. (Audited without touching the dirty checkout: `one` packages verified — resvg lives only in `refinio.api`, `filer.core` has zero `node:` imports, expo packages import only `filer.core` types; `vger.browser`/`vger.expo` sources contain no resvg imports and only test-file `node:` shims. A production-bundle audit still needs the vger build after its export-plan work lands.)
- Two-instance integration test: export/drag a contact `.vcf` (and full contact folder) into `/Objects/<File>/Shared with/` → grant commits → CHUM transfers bytes → `filer:fetchThumbnail` returns contact `card.png`.

---

## Milestone 2: Fotos (`/Users/gecko/src/fotos`)

**Surfaces consumed:** `FotosCollectionSurface`, `FotosEntrySurface` (`@refinio/media.core/fotos-surface`).
**Filer mount exercised:** `/Bilder/<collection>`.

### 2.1 Canonical Variant & Metadata Completeness (`fotos.core`)

- Ensure every shared `FotosCollection` / `FotosManifest` entry publishes:
  - an exact `role: 'original'` `FotosMediaVariant` pointing to its transferable original `BLOB` (required by `refinio.api/src/filer/fotos-collection-entities.ts`),
  - a separate `role: 'thumbnail'` `FotosMediaVariant` (projected into `FotosEntrySurfaceEntity.thumbnail` — never substituted as original file bytes),
  - normalized EXIF metadata (`exifDate`, `exifCamera`, `exifLens`, GPS, dimensions) so `one/exif.json` and `contact-sheet.svg` populate deterministically.
- Keep all sharing and photo-association mutations (`Shared with`, `People in photo`) on Fotos’ authoritative collection/object-folder services; surface relationship folders stay read-only projections.

### 2.2 In-App Previews & Exports (`fotos.ui`, `fotos.browser`, `fotos.expo`, `fotos.headless`)

- **Album contact sheet & summary (`fotos.ui`, `fotos.browser`):** Reuse `buildFotosContactSheetSvg` and `buildFotosIndexHtml` from `@refinio/media.core/fotos-surface` for album contact-sheet previews, print views, and standalone gallery export; rasterize via `<canvas>` only when the user explicitly downloads a PNG contact sheet.
- **Mobile (`fotos.expo`):** Render `contact-sheet.svg` natively (`react-native-svg` / Skia) and resolve grid thumbnails directly from the `role: 'thumbnail'` variant BLOB; no WASM or Node encoder imports.
- **Headless (`fotos.headless`):** Wire `createSurfaceEncoders()` + disk `SurfaceRenderStore` if headless serves album contact-sheet exports or mounts `/Bilder` directly.

### 2.3 Verification

- Unit tests in `fotos.core` verifying `FotosEntry` → `FotosEntrySurfaceEntity` keeps original vs. thumbnail BLOB hashes strictly distinct and fails fast if an original variant is missing on a shared collection.
- End-to-end Fotos → CHUM → Filer test: publish a shared `FotosCollection` → verify `/Bilder/<collection>/{index.html, contact-sheet.svg, entries/<photo>/<filename>, entries/<photo>/one/exif.json}` and verify `filer:fetchThumbnail` serves the thumbnail BLOB without hydrating the original image.

---

## Milestone 3: Edda (`/Users/gecko/src/one.edda`)

**Surfaces consumed:** `HealthPatientSurface`, `HealthObservationSeriesSurface` (`@refinio/health.core`).
**Filer mount exercised:** `/Gesundheit/<patient>`.

### 3.1 Certified Record Coverage (`edda.core` + `health.core`)

- Verify every Edda clinical record type (`SpasticityAssessment`, `BodyTemperature`, `WbcObservation`, `DiaryEntry`, `QuestionnaireResponses` / `QuestionnaireResponses_2_0_0`, `QuestionnaireAttestation`, `ClinicalBaselineAssessment`, `ClinicalEncounterRecord`) round-trips cleanly through:
  - `RECORD_TYPE_TO_CATEGORY` in `refinio.api/src/filer/health-patient-entities.ts`,
  - `summarizeHealthPayload`, `buildHealthSeriesFhirBundle`, `buildHealthSeriesWorkbook`, and multi-stream SVG trend rendering in `health.core/src/health-surfaces.ts`.
- Any new Edda clinical record type (e.g. therapy recommendations or additional study questionnaires) must pass clinical certificate verification before being added to the closed category vocabulary; uncertified types continue to fail closed.

### 3.2 In-App Clinical Exports & Previews (`edda.app`, `edda.browser`, `edda.cube`, `edda.expo`)

- **Unified export pipeline:** Replace ad-hoc FHIR / CSV / spreadsheet generators across Edda with `HealthObservationSeriesSurface` and `HealthPatientSurface`:
  - **FHIR R4 Bundle (`.fhir.json`):** `buildHealthSeriesFhirBundle` (identical across browser, Electron, Expo, and Filer).
  - **Spreadsheet (`.xlsx` / `.csv`):** `buildHealthSeriesWorkbook` encoded via pure-JS `fflate` (works identically in `edda.browser`, `edda.cube`, `edda.expo`, and `refinio.api`).
  - **Clinical summary & trend charts:** `buildHealthSeriesSummaryHtml` + trend SVG rendered directly in DOM (`edda.browser`, `edda.cube`) or native SVG (`edda.expo`). PNG chart export uses `@resvg/resvg-js` in `edda.cube` (Electron main) and `<canvas>` in `edda.browser`.
- **Provenance visibility:** Surface verified certificate metadata (`one/certificates.json`) in Edda’s clinician export/audit drawer using the same `HealthSurfaceEvidenceRef` shape projected in Filer.

### 3.3 Filer `/Gesundheit` Policy & Authorization

- Keep `/Gesundheit` mounted with `{ materialization: 'lazy' }` by default so clinical projections never pre-materialize BLOBs and never retain stale patient data outside `AcceptedHealthProjection`.
- Role-neutral Filer enforcement remains unchanged: StudyCenter-signed patient grants exclusively determine which `/Gesundheit/<Patient> [id]` folders exist.

### 3.4 Verification

- Golden parity tests in `edda.core` / `edda.browser`: given a fixed verified clinical evidence root, Edda’s in-app FHIR Bundle and `.xlsx` exports are byte-identical to Filer’s `/Gesundheit/.../series/<Category>/` files.
- End-to-end clinical release test: StudyCenter grants a patient root to a clinician/patient Filer instance → verify `summary.html`, `<category>.fhir.json`, `<category>.xlsx`, `trend.png`, `one/records/<hash>.json`, and `one/certificates.json` → revoke grant and verify projection disappears and uncertified types fail closed.
- Bundle audit confirming `edda.browser` and `edda.expo` contain zero `@resvg/resvg-js` or Node `fs` imports.

---

## Rollout Order & Dependencies

| Order | Target | Primary Unlock | Key Risk to Watch |
| --- | --- | --- | --- |
| **M0** | `filer/one.provider` | Live Finder thumbnails across all mounts | Sandbox / base64 memory size on large thumbnails; keep thumbnails bounded. |
| **M1** | `vger` | Rich `ContactSurface` (`.vcf` + `card.png`) & unified `ChatTopicSurface` | Legacy `index.html` contact-drop compatibility during transition; keep browser/Expo bundles free of Node encoders. |
| **M2** | `fotos` | Complete `original` + `thumbnail` variants, EXIF `one/`, shared contact sheets | Ensuring shared collections always materialize transferable original BLOBs (never local `sourcePath`). |
| **M3** | `one.edda` | Byte-identical FHIR / `.xlsx` / trend exports across Edda apps & `/Gesundheit` | Strict fail-closed handling for uncertified clinical record types and lazy-only policy on `/Gesundheit`. |
