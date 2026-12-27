# Events (`--events`)

`onedrivecli --events sync` and `onedrivecli --events sync --follow` write one JSON object per line (NDJSON) to stdout. This is a public contract for scripts and agents. Progress text and diagnostics still go to stderr. With `--events`, the final result of the command is not printed; other commands emit no events. Types live in `src/sync/events.ts`.

## Envelope

```json
{"v":1,"type":"item.created","at":"2026-10-27T12:00:00.000Z","data":{…}}
```

| Field | Meaning |
|---|---|
| `v` | Format version. Currently `1`. |
| `type` | One of the types below. |
| `at` | When the event was written (ISO 8601 UTC), not when the item changed. |
| `data` | Payload for that type. |

## Types

| Type | `data` | Emitted when |
|---|---|---|
| `item.created` | `Item` | An item is stored for the first time, or comes back after a deletion. |
| `item.updated` | `Item` | A stored item changes: content, name, folder, sharing. |
| `item.deleted` | `Item` | A stored item is gone, or left the synced folder. Deleting a folder emits one event for each item in it. |
| `sync.progress` | `SyncProgress` | See below. |
| `sync.error` | `SyncError` | See below. |

A folder's size, child count, tag and modification date change whenever something inside it does. Those alone emit nothing. Renaming or moving a folder emits one `item.updated` for the folder, although the path of everything in it changes.

### `Item`

Same fields as `onedrivecli --json stat`, plus `deletedAt`:

```json
{
  "id": "ITEM!101",
  "ref": "id:ITEM!101",
  "driveId": "0123456789abcdef",
  "parentId": "ITEM!100",
  "name": "report.pdf",
  "path": "/Documents/report.pdf",
  "kind": "file",
  "size": 20480,
  "mimeType": "application/pdf",
  "quickXorHash": "AAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  "childCount": null,
  "createdAt": "2026-01-01T10:00:00.000Z",
  "modifiedAt": "2026-01-02T10:00:00.000Z",
  "webUrl": "https://onedrive.example.com/ITEM!101",
  "eTag": "\"tag\"",
  "isShared": false,
  "remote": null,
  "deletedAt": null
}
```

`path` is `null` when a parent folder is not in the store. An `item.deleted` carries the last known fields.

### `SyncProgress`

```json
{"phase":"items","folder":"/Documents","items":230}
```

| Field | Meaning |
|---|---|
| `phase` | `items`: one page was applied. `done`: a pass finished. |
| `folder` | Path of the synced folder. |
| `items` | Items handled in this pass so far. |

A one-off `sync` is a single pass. `sync --follow` runs one pass per poll and emits `done` after each, so `done` doubles as a heartbeat.

### `SyncError`

```json
{"code":"rate_limited","message":"OneDrive is throttling requests; try again later.","fatal":false}
```

| Field | Meaning |
|---|---|
| `code` | An error code from `src/errors.ts` (`remote`, `rate_limited`, `auth_required`, …). |
| `message` | One sentence for people. Never contains tokens or temporary links. |
| `fatal` | `false`: the sync will retry and goes on. `true`: the sync stops after this event and the process exits with the code's exit status (and the usual message on stderr). |

## When events are emitted

- Events describe changes applied to the local database, after they are written.
- The first `sync` emits `item.created` for every item, including the synced folder itself.
- `sync --follow` emits only what changed since the previous pass. Several changes to one item between two passes come as one event.

## Guarantees

- **Order:** pages are applied in the order OneDrive sends them. There is no order between items.
- **At most once:** the store is updated before the event is written, and an unchanged item emits nothing. A consumer that stops in between misses the event: to catch up, compare with the store (`search --offline`, `store stats`) or start over with another `--store`.

## Compatibility

- Consumers must ignore unknown event types and unknown fields.
- Adding an event type or a field is not a breaking change and keeps `v`.
- Renaming or removing a field, changing its type or meaning, or changing the envelope bumps `v`.
