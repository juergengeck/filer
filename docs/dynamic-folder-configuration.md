# Dynamic folder configuration

Filer keeps folder visibility in one canonical settings book. The underlying
ONE object is a `TargetSettings` version addressed to the running instance with
module ID `filer.folders`. The filesystem exposes that state at:

- `/ONE/System/settings/Filer/folders.json` — writable configuration
- `/ONE/System/settings/Filer/status.json` — read-only effective status

`folders.json` accepts these keys and modes:

```json
{
  "files": "auto",
  "fotos": "auto",
  "health.flexibel": "auto"
}
```

Each value is `auto`, `visible`, or `hidden`. Writes use the same revision-bound
managed-file protocol as other editable Filer documents, so a stale Finder write
cannot overwrite a newer settings version.

## Automatic visibility

| Setting | Filesystem path | `auto` rule |
| --- | --- | --- |
| `files` | `/Files` | Visible by default |
| `fotos` | `/Bilder` | Visible when the owner's library is available. Incoming collections appear after share verification. |
| `health.flexibel` | `/Gesundheit` | Visible when an accepted Edda or Flexibel clinical view contains verified records |

`visible` forces the projection to mount even when it is empty. `hidden` keeps
it out of the root regardless of content. Filer derives availability from the
owned library and durable, verified publication roots. A transient network
connection does not change the filesystem layout.

The health mount groups records under `Studies`, `Patients`, `Questionnaires` and
`Certificates`. The stable `health.flexibel` setting governs the whole mount.
[Health projection](../../one/packages/health.core/src/health-filer-projection.ts)

## Removing a folder

Deleting an empty configurable root changes its setting to `hidden`. The health
registry applies the same rule to the mount and its section hide paths. A populated folder returns
`ENOTEMPTY`; Filer never interprets removal of a projection as permission to
delete imported data or shared publications. Edit `folders.json` to restore a
hidden folder or return it to `auto` mode.

## Endpoint boundary

Filer imports user files through `/Files`. It does not publish or mount a
top-level `/objects` folder. `/objects` remains a vger.headless sharing endpoint,
while Filer's read-only raw object browser is available at
`/ONE/System/objects`.

Settings changes, file imports, and verified publication updates reconcile the
mount registry and invalidate the native working set through events. No polling
or ambient object-store scan is involved.
