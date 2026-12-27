# onedrivecli

`onedrivecli` is an unofficial command-line client for personal OneDrive, a sibling of [teamscli](https://github.com/DanielSLucas/teamscli). It lets people and agents browse, search, transfer, organize and share files from the terminal, and mirror the file list to a local SQLite database for offline search. It talks to the service behind [OneDrive on the web](docs/web-api.md), which Microsoft does not document.

Sign-in uses a device code. You complete the sign-in in a browser; the CLI does not ask for your password or open a browser for you. No app registration is needed.

## Requirements and installation

Node.js 24 or newer is required. `onedrivecli` is not published to npm; install it from source and link it globally:

```sh
git clone https://github.com/DanielSLucas/onedrivecli.git
cd onedrivecli
npm install
npm run build
npm link
onedrivecli --help
```

To update, run `git pull && npm run build` in the clone. To uninstall, run `npm unlink --global onedrivecli`.

For development, a link to the source needs no build: `ln -s "$PWD/src/main.ts" ~/.local/bin/onedrivecli`.

## Quick start

```sh
onedrivecli auth
onedrivecli ls
onedrivecli tree /Documents --depth 2
onedrivecli search "quarterly report"
onedrivecli download /Documents/report.pdf --out ./report.pdf
```

`auth` prints a device code and sign-in URL to stderr. Complete sign-in in a browser, then the CLI saves the refresh token in the selected system secret store.

These change your OneDrive:

```sh
onedrivecli mkdir /Projects/2026 --parents
onedrivecli upload ./video.mp4 /Projects/2026/       # interrupted? repeat the command within 15 minutes
onedrivecli mv /Projects/2026/video.mp4 /Projects/2026/intro.mp4
onedrivecli links create /Projects/2026/intro.mp4    # anyone with the link can view
onedrivecli rm /Projects/2026/intro.mp4 --yes        # to the recycle bin
```

Nothing is overwritten by default: a name that is taken is a `conflict` error (exit code 9).

## Naming an item

Commands take any of these where they ask for an item or folder:

| Form | Example |
|---|---|
| Path | `/Documents/report.pdf`; quote names with spaces |
| Id | `id:ITEM`, or `id:DRIVE/ITEM` for an item in someone else's drive; listings print it |
| Sharing link | `https://1drv.ms/…` |

## Offline use and continuous sync

```sh
onedrivecli sync                      # the whole drive, or --folder /Documents
onedrivecli search report --offline
onedrivecli ls /Documents --offline   # also tree and stat
onedrivecli --events sync --follow    # one JSON line per change
```

`sync` stores names, sizes, dates and links, never file contents. After the first run it asks OneDrive only for what changed. With `--offline`, `ls`, `tree`, `stat`, `search` and `recent` answer from that copy, without network or login.

Without `--offline`, the same commands fall back to that copy when OneDrive cannot be reached, with a warning (`"fallback": "network"` in `--json`). [`--no-fallback`](docs/commands.md#when-onedrive-cannot-be-reached) turns this off.

## Local data and accounts

Each account has its own directory and SQLite database at `~/.onedrivecli/accounts/<account>/onedrive.db` by default. File names are stored in plain text in that database. Use a separate account name for another OneDrive:

```sh
onedrivecli accounts add family
onedrivecli --account family auth
onedrivecli --account family ls
```

`--account` selects the account for a command. `accounts use <name>` changes the default account. See the [command reference](docs/commands.md) for storage paths and all options.

## Structured output

- [`--json`](docs/agents.md#json-output) returns one JSON envelope for scripts and agents.
- [`--events`](docs/events.md) streams versioned NDJSON events from `sync`.
- [`--read-only`](docs/agents.md#read-only-access) refuses commands that change local or remote data.

See [using onedrivecli with agents](docs/agents.md) for safe access patterns.

## Validation status

| Area | Current status |
|---|---|
| Device-code sign-in and token renewal in later processes (DPAPI) | Validated live on 2026-12-27. |
| Browse, search, transfer, resume after a crash, organize, recycle bin, versions, `sync --follow` | Validated live on 2026-12-27 on one personal account; everything that writes, only inside a test folder. |
| Links (view, edit, embed, expiring, with password), `permissions list` and `remove` | Validated live on 2026-12-27. |
| `permissions invite` and `update`, shortcuts to shared folders, writing in other people's drives | Covered by tests against a simulated drive only. |
| CLI output contracts (`--json`, `--events`, `--read-only`) | Implemented and covered by local tests with synthetic data. |

## Risks and limitations

- This is an unofficial tool and is not affiliated with Microsoft.
- Personal Microsoft accounts only. OneDrive for Business and SharePoint are outside the project scope.
- The endpoints are the ones of OneDrive on the web, mapped by observation. Microsoft can change them without notice; [the map](docs/web-api.md) is the starting point to fix a break.
- Sign-in uses a public client that belongs to Microsoft, the one of its Graph command-line tools, not the one of the web page, which refuses device codes. Microsoft can restrict it; [`ONEDRIVECLI_CLIENT_ID`](docs/authentication.md#using-your-own-application) selects your own application.
- Online search looks at names only and can take tens of seconds; `search --offline` is immediate.
- An interrupted upload can be resumed for 15 minutes after its last piece.
- The saved login gives access to all files of the account. Protect the machine accordingly, and prefer `--read-only` for agents.
- An anonymous sharing link works for anyone who has it, until it is removed with `permissions remove`.
- The local database stores file names in plain text.
- There is no continuous integration yet; running check, tests and `verify:pack` on GitHub Actions is the next step.

## License

[MIT](LICENSE)
