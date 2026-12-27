# Command reference

Run `onedrivecli --help` for the command list or `onedrivecli <command> --help` for a command's usage. Global options may appear before or after the command. Examples use fictional names.

## Global options

| Option | Meaning |
|---|---|
| `--account NAME` | Select an account. Resolution order: this option, `ONEDRIVECLI_ACCOUNT`, the saved default, then `default`. |
| `--store DIR` | Use a local state root. Default: `ONEDRIVECLI_HOME`, then `~/.onedrivecli`. |
| `--json` | Write one JSON result or error envelope to stdout. See [agent integration](agents.md#json-output). |
| `--events` | Emit NDJSON events from `sync`. See the [event contract](events.md). Do not combine with `--json`. |
| `--read-only` | Refuse commands that change local or remote data, with exit code `4`. Read-only commands remain available. |
| `--no-fallback` | Fail with exit code `7` when OneDrive cannot be reached, instead of [answering from the local store](#when-onedrive-cannot-be-reached). |
| `-h`, `--help` | Show help. |

Other environment variables: `ONEDRIVECLI_SECRET_STORE` and `ONEDRIVECLI_CLIENT_ID` ([authentication](authentication.md)), and `ONEDRIVECLI_DEBUG=1`, which prints stack traces to stderr.

Under the state root, each account has `accounts/<account>/` with `onedrive.db` (local store), `uploads/` (interrupted uploads) and, depending on the system, the encrypted login.

## Items

Where a command takes an `<item>`, `[folder]` or remote `<destination>`, use a path (`/Documents/a.txt`), an id (`id:ITEM`, or `id:DRIVE/ITEM` in another drive) or a sharing link. A destination that does not exist yet must be a path. Paths go through shortcuts to shared folders. Names cannot contain `" * : < > ? / \ |` nor start or end with a space.

Items in JSON output:

| Field | Meaning |
|---|---|
| `id`, `driveId`, `parentId` | Ids as OneDrive returns them. |
| `ref` | What other commands accept as this item. |
| `name`, `path` | `path` is null when OneDrive does not say, and for items named as `id:DRIVE/ITEM`. |
| `kind` | `file`, `folder` or `package` (a OneNote notebook). |
| `size`, `mimeType`, `childCount` | Size in bytes; for a folder, of everything in it. |
| `quickXorHash` | Hash of a file's content, in base64; null when OneDrive gives none. |
| `createdAt`, `modifiedAt` | ISO 8601 UTC. |
| `webUrl`, `eTag`, `isShared` | |
| `remote` | For a shortcut to a shared item, where it really is: `{ driveId, id }`; otherwise null. |
| `deletedAt` | Only in `search --offline` and `recent --offline`; always null in results. |

Removing or moving a shortcut acts on the shortcut, not on the shared folder.

### Offline

`ls`, `tree` and `stat` with `--offline` read what the last [`sync`](#sync) stored: no request and no login. The output has the same format and fields as online, with these differences:

- An item is named by path or id; sharing links need the network.
- Values are the ones of the last sync, and a field is null when OneDrive did not send it then. The `size` of a folder may stay behind, because OneDrive does not always report it as a change. `webUrl` opens the same item, but may be written differently. `path` is also filled for items named as `id:DRIVE/ITEM`, and `ref` is always `id:ITEM`.
- What is behind a shortcut to a shared folder is not synced: `ls` on it is `not_found`, and `tree` skips it with a warning.
- Without a local store, or when the item is not in it, the error is `not_found` (`5`). An item created after the last sync is one of those: run `sync` again.
- With `--json`, the envelope has two more fields next to `data`. `isPartial` is true when the sync that covers the folder has not finished its full listing, so items may be missing; a warning also goes to stderr. `syncedAt` is when that sync last stored something.

### When OneDrive cannot be reached

Without `--offline`, `ls`, `tree`, `stat`, `search` and `recent` answer from the local store when the network fails: no connection, DNS, timeout, or a connection refused or dropped. The whole answer then comes from the store, never a mix, and it says so:

- A warning on stderr has the network error and the time of the last sync.
- With `--json`, the envelope has `"fallback": "network"`, `isPartial` and `syncedAt` next to `data`. An answer from OneDrive has none of the three. For `search` and `recent` over the whole drive, `isPartial` is also true when only some folders were synced, and `syncedAt` is then the oldest of them.
- `search` follows the rules of `search --offline`: words match the start of a word of the name. `recent` lists the last modified files, like `recent --offline`.

Only a network failure does this. An error OneDrive answers with (login, permission, not found, throttling, `5xx`) stays an error. So does the network error (`7`) when there is no local store or the item is not in it; the message then says to run `sync`. Other commands, including `download`, have no fallback. `--no-fallback` turns it off.

A connection that gets no reply only fails after its timeout, about 10 seconds to connect and up to 60 for an answer; `--offline` does not wait.

## Accounts and authentication

### `accounts add`

- **Usage:** `onedrivecli accounts add <name>`
- **Options:** Account name is positional; no command-specific options.
- **Example:** `onedrivecli accounts add family`
- **Changes:** Yes. Creates a local account directory; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `4`.

### `accounts list`

- **Usage:** `onedrivecli accounts list`
- **Options:** No command-specific options.
- **Example:** `onedrivecli --json accounts list`
- **Changes:** No. Reads local account and secret-store metadata.
- **Exit codes:** `0`, `1`, `2`.

### `accounts remove`

- **Usage:** `onedrivecli accounts remove <name> --yes`
- **Options:** `--yes` confirms removal.
- **Example:** `onedrivecli accounts remove demo-only --yes`
- **Changes:** Yes. Deletes that account's local database, pending uploads and saved login; blocked by `--read-only`. OneDrive itself is not touched.
- **Exit codes:** `0`, `1`, `2`, `4`, `5` if the account does not exist.

### `accounts use`

- **Usage:** `onedrivecli accounts use <name>`
- **Options:** Account name is positional; no command-specific options.
- **Example:** `onedrivecli accounts use family`
- **Changes:** Yes. Changes the saved default account; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `4`, `5` if the account does not exist.

### `auth`

- **Usage:** `onedrivecli auth`
- **Options:** No command-specific options. Use `--account NAME` to select the account.
- **Example:** `onedrivecli auth`
- **Changes:** Yes. Completes device-code sign-in and saves the refresh token in the selected secret store; blocked by `--read-only`. See [authentication](authentication.md).
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `7`, `8`.

### `auth status`

- **Usage:** `onedrivecli auth status`
- **Options:** No command-specific options.
- **Example:** `onedrivecli --read-only auth status`
- **Changes:** No. Checks the saved login online and may save a rotated refresh token; with `--read-only`, rotation is not saved.
- **Exit codes:** `0`, `1`, `2`, `3`, `7`, `8`.

### `auth logout`

- **Usage:** `onedrivecli auth logout`
- **Options:** No command-specific options.
- **Example:** `onedrivecli auth logout`
- **Changes:** Yes. Removes the saved login; the local store is kept. Blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `4`.

### `doctor`

- **Usage:** `onedrivecli doctor`
- **Options:** No command-specific options.
- **Example:** `onedrivecli --read-only --json doctor`
- **Changes:** No. Checks the installation, the saved login and access to OneDrive.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

### `drive info`

- **Usage:** `onedrivecli drive info`
- **Options:** No command-specific options.
- **Example:** `onedrivecli drive info`
- **Output:** `{ id, type, ownerId, ownerName, webUrl, quota: { total, used, remaining, deleted, state } }`, sizes in bytes.
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `7`, `8`.

## Browsing and searching

### `ls`

- **Usage:** `onedrivecli ls [folder] [--limit N] [--offline]`
- **Options:** The root when no folder is given; every item unless `--limit`. `--offline` reads the [local store](#offline).
- **Example:** `onedrivecli ls /Documents`
- **Output:** a list of [items](#items).
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`; `2` also when the item is not a folder.

### `tree`

- **Usage:** `onedrivecli tree [folder] [--depth 3] [--offline]`
- **Options:** `--depth` is how many levels to go down. Each folder costs one request; for a whole drive, `sync` and then use `--offline`, which reads the [local store](#offline).
- **Example:** `onedrivecli tree /Documents --depth 2`
- **Output:** a flat list of items with `depth`, parents before children. Shared folders that no longer open are skipped with a warning.
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

### `stat`

- **Usage:** `onedrivecli stat <item> [--offline]`
- **Options:** `--offline` reads the [local store](#offline).
- **Example:** `onedrivecli stat 'https://1drv.ms/t/s!example'`
- **Output:** one [item](#items).
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

### `search`

- **Usage:** `onedrivecli search <query> [--in FOLDER] [--limit 50] [--offline]`
- **Options:** `--in` stays inside a folder; the whole drive is searched either way. `--offline` searches names in the local store: every word must match the start of a word of the name, ignoring case and accents; `--in` then takes a path or id.
- **Example:** `onedrivecli search "quarterly report" --in /Documents`
- **Output:** a list of items.
- **Changes:** No. Online, finds items whose name contains the text, ignoring case; contents are not searched, emoji and rare characters need other text with them, and a large drive can take tens of seconds.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`; with `--offline`, `5` means no local store yet.

### `recent`

- **Usage:** `onedrivecli recent [--limit 20] [--offline]`
- **Options:** `--offline` lists the last modified files of the local store.
- **Example:** `onedrivecli recent --offline`
- **Output:** a list of items.
- **Changes:** No. OneDrive on the web no longer uses the online list, so it may stop working; `--offline` does not depend on it.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

### `shared list`

- **Usage:** `onedrivecli shared list [--limit 50]`
- **Options:** `--limit` caps the number of items.
- **Example:** `onedrivecli shared list`
- **Output:** a list of items of other drives; `ref` names them.
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

## Transferring files

### `download`

- **Usage:** `onedrivecli download <item> [--out PATH] [--recursive] [--force]`
- **Options:** `--out` is a file or a directory; one that does not exist yet needs a trailing `/`. The current directory by default. `--recursive` downloads a folder, always into a directory with its name inside `--out`. `--force` replaces local files.
- **Example:** `onedrivecli download /Documents/report.pdf --out ./report.pdf`
- **Output:** `[{ path, bytes }]`, one per file. OneNote notebooks are skipped with a warning.
- **Changes:** Yes, local files; blocked by `--read-only`. A file appears under its name only once complete; a killed download can leave a `.onedrivecli-*.part` file behind.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the local file exists.

### `upload`

- **Usage:** `onedrivecli upload <local> <destination> [--conflict fail|rename|replace] [--recursive]`
- **Options:** The destination is an existing folder or the new path of the file. `--conflict` decides what happens when the name is taken; `replace` keeps the old content as a version. `--recursive` uploads a directory, under its own name, into an existing folder; it merges with folders that exist and skips files already there with the same content, so repeating it continues where it stopped (with `rename`, a file whose name was taken is uploaded again, as `name (1).ext`).
- **Example:** `onedrivecli upload ./video.mp4 /Videos/`
- **Output:** the uploaded items.
- **Changes:** Yes, remote; blocked by `--read-only`. Files over 4 MiB go in parts: when interrupted, the same command resumes within about 15 minutes if the local file did not change, and starts over after that. Until it ends, a new file shows up empty on OneDrive; `replace` keeps the old content until the end.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the name is taken.

### `uploads list`

- **Usage:** `onedrivecli uploads list`
- **Options:** No command-specific options.
- **Example:** `onedrivecli uploads list`
- **Changes:** No. Reads local records of interrupted uploads.
- **Exit codes:** `0`, `1`, `2`.

### `uploads cancel`

- **Usage:** `onedrivecli uploads cancel <id>`
- **Options:** Id from `uploads list`.
- **Example:** `onedrivecli uploads cancel 0123456789abcdef`
- **Changes:** Yes. Discards what was already sent and the empty file that held the name; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

## Organizing

### `mkdir`

- **Usage:** `onedrivecli mkdir <path> [--parents]`
- **Options:** `--parents` creates missing parents and accepts a folder that exists.
- **Example:** `onedrivecli mkdir /Projects/2026 --parents`
- **Output:** the folder.
- **Changes:** Yes, remote; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the name is taken.

### `mv`

- **Usage:** `onedrivecli mv <item> <destination>`
- **Options:** The destination is an existing folder (moves into it) or a new path (moves and renames). A trailing `/` insists on a folder.
- **Example:** `onedrivecli mv /draft.txt /Documents/final.txt`
- **Output:** the item in its new place.
- **Changes:** Yes, remote; blocked by `--read-only`. Never replaces an item, and cannot move between drives.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the name is taken.

### `cp`

- **Usage:** `onedrivecli cp <item> <destination>`
- **Options:** Destination as in `mv`.
- **Example:** `onedrivecli cp /Templates/budget.xlsx /Projects/2026/`
- **Output:** the copy.
- **Changes:** Yes, remote; blocked by `--read-only`. OneDrive copies in the background and the command waits.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the name is taken.

### `rm`

- **Usage:** `onedrivecli rm <item> --yes`
- **Options:** `--yes` confirms the removal.
- **Example:** `onedrivecli rm /Projects/old --yes`
- **Output:** `{ removed: { id, ref, name, path, kind } }`. Keep the id: the CLI cannot list the recycle bin.
- **Changes:** Yes, remote; blocked by `--read-only`. Moves the item, and everything in a folder, to the recycle bin.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

### `restore`

- **Usage:** `onedrivecli restore <id> [--to FOLDER] [--name NAME]`
- **Options:** Id shown by `rm`. `--to` and `--name` choose another place. An item removed along with its folder comes back with the folder.
- **Example:** `onedrivecli restore 'id:ITEM!101'`
- **Output:** the restored item.
- **Changes:** Yes, remote; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the name is taken.

## Sharing

### Permissions

Permissions in JSON output: `{ id, roles, link: { type, scope, webUrl }, grantedTo: [{ name, email }], hasPassword, expiresAt, isInherited, error }`. `link` is null for people invited directly. The root folder cannot be shared.

### `links create`

- **Usage:** `onedrivecli links create <item> [--type view|edit|embed] [--scope anonymous|users] [--expires ISO] [--password-env VAR]`
- **Options:** By default anyone with the link can view. `--scope users` limits it to invited people; an `embed` link is always public. The password is read from an environment variable, so it does not show in the process list. Expiration and password need a paid plan.
- **Example:** `onedrivecli links create /Photos/trip --type view`
- **Output:** one [permission](#permissions).
- **Changes:** Yes, remote: **gives access to the item**; blocked by `--read-only`. The same request returns the link that already exists.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

### `permissions list`

- **Usage:** `onedrivecli permissions list <item>`
- **Options:** No command-specific options.
- **Example:** `onedrivecli permissions list /Photos/trip`
- **Output:** a list of permissions, including inherited ones.
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

### `permissions invite`

- **Usage:** `onedrivecli permissions invite <item> --to EMAIL [--to EMAIL] [--role read|write] [--message TEXT] [--no-email] [--expires ISO]`
- **Options:** Repeat `--to` for more people. `--no-email` gives access without notifying.
- **Example:** `onedrivecli permissions invite /Photos/trip --to bob@example.com --no-email`
- **Output:** the new permissions; `error` tells which invitation failed.
- **Changes:** Yes, remote: **emails each person** unless `--no-email`; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

### `permissions update`

- **Usage:** `onedrivecli permissions update <item> <permission-id> --role read|write`
- **Options:** Permission id from `permissions list`. What a link allows cannot be changed.
- **Example:** `onedrivecli permissions update /Photos/trip PERMISSION --role read`
- **Output:** the permission.
- **Changes:** Yes, remote; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

### `permissions remove`

- **Usage:** `onedrivecli permissions remove <item> <permission-id> --yes`
- **Options:** Also removes sharing links. Inherited permissions are removed on the parent folder.
- **Example:** `onedrivecli permissions remove /Photos/trip PERMISSION --yes`
- **Changes:** Yes, remote; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

## Versions

### `versions list`

- **Usage:** `onedrivecli versions list <file>`
- **Options:** No command-specific options.
- **Example:** `onedrivecli versions list /Documents/report.docx`
- **Output:** newest first, `[{ id, size, modifiedAt, modifiedBy, isCurrent }]`.
- **Changes:** No.
- **Exit codes:** `0`, `1`, `2`, `3`, `5`, `7`, `8`.

### `versions download`

- **Usage:** `onedrivecli versions download <file> <version-id> [--out PATH] [--force]`
- **Options:** As in `download`.
- **Example:** `onedrivecli versions download /Documents/report.docx 2.0 --out ./old.docx`
- **Changes:** Yes, a local file; blocked by `--read-only`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`, `9` if the local file exists.

### `versions restore`

- **Usage:** `onedrivecli versions restore <file> <version-id>`
- **Options:** No command-specific options.
- **Example:** `onedrivecli versions restore /Documents/report.docx 2.0`
- **Changes:** Yes, remote; blocked by `--read-only`. The replaced content stays as a version.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`.

## Local store

### `sync`

- **Usage:** `onedrivecli sync [--folder PATH] [--follow] [--interval SECONDS]`
- **Options:** `--folder` mirrors one folder; the whole drive by default. `--follow` keeps polling every `--interval` seconds (default 30) until interrupted. One sync per account at a time.
- **Example:** `onedrivecli --events sync --folder /Documents --follow`
- **Output:** `{ folder, created, updated, deleted, isComplete }`. `isComplete` is false when it was interrupted before the last page. If the synced folder was deleted, its content is marked deleted and the command fails with `5`.
- **Changes:** Yes, the local database; blocked by `--read-only`. Stores metadata only. The first run lists everything and resumes if interrupted; the next ones fetch only changes. Emits [events](events.md) with `--events`.
- **Exit codes:** `0`, `1`, `2`, `3`, `4`, `5`, `7`, `8`; `2` also when another sync is running.

### `store stats`

- **Usage:** `onedrivecli store stats`
- **Options:** No command-specific options.
- **Example:** `onedrivecli store stats`
- **Output:** `{ account, path, files, folders, size, deleted, newestModifiedAt, synced: [{ path, updatedAt, isComplete }] }`.
- **Changes:** No. Works offline.
- **Exit codes:** `0`, `1`, `2`, `5` if there is no local store yet.

## Exit codes

These codes are defined in [`src/errors.ts`](../src/errors.ts) and are part of the CLI contract:

| Code | Name | Meaning |
|---:|---|---|
| `0` | — | Command succeeded. |
| `1` | `internal` | Unexpected error. Set `ONEDRIVECLI_DEBUG=1` to print a stack trace to stderr. |
| `2` | `usage` | Invalid command, option or argument. |
| `3` | `auth_required` | Sign-in is missing or must be renewed; run `onedrivecli auth`. |
| `4` | `read_only` | A data-changing command was refused by `--read-only`. |
| `5` | `not_found` | The item, account or local store does not exist. |
| `6` | `ambiguous` | Reserved, for parity with teamscli; no command uses it today. |
| `7` | `remote` | A request to OneDrive failed. |
| `8` | `rate_limited` | OneDrive is throttling requests; `details.retryAfterSeconds`, when present, says how long to wait. |
| `9` | `conflict` | An item or local file with that name already exists. |
