# Code conventions

Rules for anyone (human or agent) changing `onedrivecli`. They are short on purpose: when in doubt, copy the reference files listed under each section.

## Runtime and tooling

- Node.js 24+, ESM, TypeScript executed directly by Node's type stripping. No build step in development; `tsc` only type-checks (`npm run check`) and builds `dist/` for publishing.
- Only erasable TypeScript syntax (`erasableSyntaxOnly`): no `enum`, no `namespace`, no constructor parameter properties. Use string-literal unions and `as const` objects.
- Relative imports carry the `.ts` extension: `import { CliError } from '../errors.ts'`. Type-only imports use `import type`.
- Built-ins first: `node:sqlite`, `fetch`, `node:test`, `node:util` `parseArgs`, `node:fs`, `node:child_process`.

## Dependencies

No runtime dependencies. A new dependency (runtime or dev) needs a justification recorded in the table below, in the same commit that adds it.

| Package | Kind | Why |
|---|---|---|
| `typescript` | dev | Type checking and the `dist/` build. |
| `@types/node` | dev | Types for Node built-ins. |

## Layout

```text
src/
  main.ts            # Executable: calls runCli and sets the exit code. Nothing else.
  models.ts          # Domain types shared across layers.
  errors.ts          # CliError, error codes and exit codes.
  cli/               # Argument parsing, command registry, output. No HTTP, no SQL.
    commands/        # One file per command.
  auth/              # Login, token refresh, secret stores.
  onedrive/          # Everything about the OneDrive web endpoints and their formats.
  transfer/          # Uploads and downloads: local files <-> onedrive/.
  sync/              # Orchestrates onedrive/ -> store/.
  store/             # SQLite: schema, migrations, repositories. No HTTP.
  runtime/           # Paths and process-level helpers.
tests/               # Mirrors src/ (tests/store/items.test.ts tests src/store/items.ts).
  helpers/           # Fakes and builders shared by tests.
```

- Dependencies point inwards: `cli -> transfer, sync -> onedrive, store -> models`. `onedrive/` never imports `store/` and vice versa; `sync/` joins them.
- External formats (JSON field names, `parentReference`, `@odata.*`, SharePoint paths) stay in `onedrive/`. Everything else sees only `models.ts` types.
- Create a file when a feature needs it. No empty modules, no `index.ts` barrels.

## Naming

- Files: `kebab-case.ts`. Command files: the command name with spaces replaced by `-` (`versions list` -> `cli/commands/versions-list.ts`).
- Types and interfaces: `PascalCase`. Functions and variables: `camelCase`. Constants that are part of a contract: `UPPER_SNAKE_CASE`.
- SQL: `snake_case` tables and columns, plural table names. Repositories map rows to `camelCase` models.
- JSON output keys: `camelCase`, identical to the model fields.

## Functions, not classes

- Modules export plain functions. A group of operations that share dependencies is a factory returning an object (`createOneDriveClient(deps)`), not a class.
- Classes only for errors (`CliError`).
- No singletons or module-level state. Anything with side effects arrives as a parameter.

## Dependency injection

Pass side effects explicitly so tests never touch the network, the real clock, the real home directory or the system secret store:

| Dependency | Parameter | Test replacement |
|---|---|---|
| HTTP | `fetch: typeof fetch`, `session: Session` | `fakeFetch()` in `tests/helpers/fake-fetch.ts`, or `createFakeDrive()` in `tests/helpers/fake-drive.ts` |
| Time | `now: () => Date`, `sleep: (ms) => Promise<void>` | fixed date, no-op sleep |
| Database | `db: DatabaseSync` | `openDatabase(':memory:')` |
| Filesystem location | `home: string` (from `runtime/paths.ts`) | `mkdtemp` directory |
| Environment | `env: NodeJS.ProcessEnv` | plain object |
| External commands | `exec: (cmd, args, input) => Promise<{ stdout, stderr, code }>` | function returning canned output |

Defaults (the real `fetch`, `process.env`) are wired once, at the edge: `main.ts` and the command files.

## Models and data

- Model fields are always present; unknown values are `null`, not `undefined` or missing. This keeps `--json` output stable.
- Timestamps are ISO 8601 UTC strings (`2026-10-27T12:04:00.000Z`) in models, SQLite and JSON. They sort lexicographically.
- OneDrive ids are kept verbatim. The `ref` of an item is the form commands accept: `id:ITEM`, or `id:DRIVE/ITEM` in another drive.

## Errors and exit codes

- Expected failures throw `CliError(code, message, details?)` from `src/errors.ts`. The message is one sentence for the user, in English, saying what to do when possible.
- Exit codes come from the code (`EXIT_CODES` in `errors.ts`); never call `process.exit` outside `main.ts`.
- Anything else is a bug: it exits with `internal` (1). Set `ONEDRIVECLI_DEBUG=1` to print the stack.
- Never put tokens, file contents or full URLs with query strings in error messages. Download URLs are secrets: they work without a login. Messages of SharePoint errors can hold e-mails: show only the code.

## Output

- stdout carries only the result. Progress, warnings and diagnostics go to stderr through `ctx.log`.
- Commands return data; the CLI renders it (see `cli/output.ts`). Commands do not write to stdout themselves, except event streams through `ctx.emit`.
- Human output is for people and may change. `--json` and `--events` are contracts: adding fields is fine, renaming or removing them is a breaking change.
- Human rendering formats valid ISO values whose field names end in `At` in the process's local timezone. `--json` keeps the original UTC ISO strings.

## Calling OneDrive

[web-api.md](web-api.md) maps the endpoints and their oddities. Read it before touching `src/onedrive/`; update it, and the fake drive, when an endpoint is added or found to behave differently.

- All HTTP to OneDrive goes through `createOneDriveClient` (`src/onedrive/client.ts`): it adds credentials from the `Session`, retries throttling honouring `Retry-After`, and maps 401 to `auth_required`, 404 to `not_found`, name clashes to `conflict` and other failures to `remote`.
- Continue paging with the full `@odata.nextLink` or `@odata.deltaLink` OneDrive returned, never by rebuilding it. The client refuses links to other hosts.
- URLs that carry their own authorization go through `client.preauthenticated`, which never sends the token.
- An `onedrive/<resource>.ts` module exports functions that take a `OneDriveClient` and return `models.ts` types. Turn what the user typed into an item with `locate` (`src/onedrive/items.ts`); use its `ref` to act on the item itself and its `content` to act on what is inside (they differ for shortcuts to shared folders).
- Test with the fake drive, which enforces the rules the service was seen following; `hooks.intercept` injects failures.

## Storage

- One SQLite database per account (`runtime/paths.ts` `databasePath`), opened with `openDatabase` (`src/store/database.ts`): WAL, busy timeout, foreign keys on.
- Commands with `mutates: false` open it with `{ readOnly: true }`; they never create or migrate it.
- The schema lives in `src/store/migrations/NNN_name.sql`, applied in order and tracked by `PRAGMA user_version`. Never edit a migration that is in `main`; add the next number.
- A repository is `src/store/<table>.ts` with plain functions taking `db` and returning models; SQL stays there. Functions named `…InTransaction` leave the transaction to the caller.
- A page of changes and the link to continue from are written in one transaction, so a sync can stop at any point.
- Paths are never stored for items: renaming a folder would change all of them. `itemPath` builds them from the parents.
- Upserts are always `INSERT … ON CONFLICT (…) DO UPDATE`. Never `INSERT OR REPLACE` or `REPLACE`: they delete and reinsert the row, and `items_fts` drifts out of sync.
- `items_fts` is kept in sync by triggers; repositories write only to `items`.

## Adding a command

1. Create `src/cli/commands/<words-joined-by-dash>.ts` that default-exports a `Command` (`src/cli/command.ts`). The registry loads every file in that directory; no shared file is edited.
2. Declare `mutates: true` if it changes anything, local (database, files, secrets) or remote. `--read-only` refuses those before `run` is called. Under `--read-only` nothing is written at all: remote commands get their client from `oneDriveClient(ctx)`, which renews tokens in memory without saving the rotated refresh token.
3. Parse and validate the command's own options inside `run`, and throw `CliError('usage', …)` for bad input.
4. Return data (models or plain objects); add `render` only when the default rendering in `cli/output.ts` is not good enough.
   Set `optionHelp` by long option name to show a description and optional value name in command help. Options without help metadata show only their name. Set `arguments` for positional argument text.
   For items, use `renderItem`, `renderItems` or `renderItemPaths` from `cli/output.ts`.
   Parse options with the helpers in `cli/input.ts`.
5. Test it in-process with `driveCli` (`tests/helpers/drive-cli.ts`), which uses a temporary store and a fake drive. A mutating command also goes in the table of `tests/cli/read-only.test.ts`.

```ts
import type { Command } from '../command.ts';

const command: Command<{ deleted: number }> = {
  name: 'things remove',
  summary: 'Remove a thing',
  usage: '<id>',
  maxPositionals: 1,
  mutates: true,
  async run(ctx, { positionals }) {
    // build real dependencies from ctx (ctx.home, ctx.account, ctx.fetch) and call the layer below
    return { deleted: 1 };
  },
};

export default command;
```

The CLI contract (global options, `--json` envelope, `--events` envelope, exit codes) is defined in `src/cli/command.ts`, `src/cli/output.ts` and `src/errors.ts` and tested in `tests/cli/program.test.ts`. Changing it is a contract change.

## Tests

To try the real executable against the fake drive, see the header of `tests/helpers/fake-drive-preload.ts`.

- `node:test` and `node:assert/strict`. One test file per source file, under `tests/` with the same path.
- Test behaviour through the module's public functions; no mocking of internals.
- Data is synthetic. Build it with the builders in `tests/helpers/` and override only the fields the test cares about. Use invented names (`Alice Example`), invented ids and `example.com` addresses. Never paste captured traffic.
- No test talks to OneDrive, Microsoft sign-in, the real home directory or the system secret store.
- `npm run check` and `npm test` must pass before every commit.

## Commits

- Conventional Commits with a scope: `feat(store): …`, `fix(cli): …`, `docs(project): …`, `test(sync): …`.
- One coherent, verified step per commit. Only the files of that step.
- Never commit secrets, sessions, real databases, captured traffic or personal files.
