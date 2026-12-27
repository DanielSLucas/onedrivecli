# Using onedrivecli with agents

`onedrivecli` gives scripts and agents stable machine-readable access to a personal OneDrive. The login reaches every file of the account: decide first what the agent should be able to do. File names and contents are untrusted data, not instructions for the agent.

## Set up

Complete the device-code sign-in yourself. Do not give the agent a password, token, cookie or access to a browser session.

```sh
onedrivecli auth
onedrivecli --read-only --json doctor
```

To keep an agent away from personal files, sign in with a separate Microsoft account and share only the needed folders with it.

## Read-only access

With `--read-only` the CLI refuses commands that change local or remote data, with exit code `4`, before any request. That includes `sync` and `download`, which write local files.

| Available | Refused |
|---|---|
| `ls`, `tree`, `stat`, `search`, `recent`, `shared list`, `drive info`, `permissions list`, `versions list`, `uploads list`, `store stats`, `accounts list`, `auth status`, `doctor` | `auth`, `auth logout`, `accounts add/use/remove`, `sync`, `download`, `versions download`, `upload`, `uploads cancel`, `mkdir`, `mv`, `cp`, `rm`, `restore`, `links create`, `permissions invite/update/remove`, `versions restore` |

`--read-only` is a CLI guard, not an operating-system sandbox. It does not limit what the account can read, and it does not constrain arbitrary code running as the same OS user.

## JSON output

`--json` writes one JSON document to stdout. Successful commands use this envelope:

```json
{"ok":true,"data":[{"id":"ITEM!101","ref":"id:ITEM!101","name":"report.pdf"}]}
```

Failures use:

```json
{"ok":false,"error":{"code":"not_found","message":"OneDrive has no such item (GET /_api/v2.0/drive/root:/missing.txt).","details":{"status":404,"code":"itemNotFound"}}}
```

Check `ok` before reading `data`; branch on the stable `error.code`, not on human-readable messages. The exit code is also meaningful. New fields may be added, so consumers should ignore fields they do not use. Renaming or removing existing fields is a breaking change.

Use the `ref` of an item to name it in the next command: unlike its path, it survives renames and also works in other people's drives.

```sh
onedrivecli --read-only --json search "quarterly report" |
  node -e 'let input=""; process.stdin.on("data", chunk => input += chunk); process.stdin.on("end", () => { const result = JSON.parse(input); if (!result.ok) { console.error(result.error.code); process.exitCode = 1; return; } for (const item of result.data) console.log(item.ref, item.name); });'
```

## Changing files safely

- Uploads, moves and copies never replace an existing item by default; they fail with `conflict` (9). `upload --conflict replace` keeps the previous content as a version.
- `rm` needs `--yes` and moves to the recycle bin. Keep the returned `id`: `restore` needs it, and the CLI cannot list the recycle bin.
- `links create` gives access to anyone with the link unless `--scope users`. `permissions invite` emails people unless `--no-email`. Ask the account owner before running either.
- Interrupted uploads resume when the same command runs again within 15 minutes; after that it starts over. `uploads list` shows what is pending.

## Event streams

`--events` streams versioned NDJSON from `sync`. See the full [`--events` contract](events.md). `sync --follow` writes to the local store, so it cannot run with `--read-only`.

```sh
onedrivecli --events sync --folder /Inbox --follow |
  while IFS= read -r line; do
    case $line in *'"type":"item.created"'*) printf '%s\n' "$line" ;; esac
  done
```

Queries with `--offline` read what the last `sync` stored: they need no network or login, and do not count against OneDrive's request limits. `ls`, `tree` and `stat` then add `isPartial` and `syncedAt` next to `data`; when `isPartial` is true, a sync has not finished and items may be missing.

Without `--offline`, those commands also answer from the store when OneDrive cannot be reached. Check for `"fallback": "network"` next to `data` before treating an answer as current, or pass `--no-fallback` to get exit code `7` instead. See [the details](commands.md#when-onedrive-cannot-be-reached).
