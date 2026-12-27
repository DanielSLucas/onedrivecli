# Authentication

`onedrivecli` signs in to personal Microsoft accounts with the OAuth 2.0 device code flow and uses the login only on the [service behind OneDrive on the web](web-api.md).

| Item | Value |
|---|---|
| Authority | `https://login.microsoftonline.com/consumers/oauth2/v2.0` |
| Client | `14d82eec-204b-4c2f-b7e8-296a70dab67e` (Microsoft Graph Command Line Tools, a public client) |
| Scope | `OneDrive.ReadWrite offline_access` |
| Where the user signs in | `https://www.microsoft.com/link` |

`OneDrive.ReadWrite` covers the user's files and the ones shared with them. The CLI asks for no mail, contacts or profile access. The first sign-in shows a consent screen for that client.

## Sign-in

`onedrivecli auth` prints a code and the URL to stderr and waits, up to about 15 minutes. Brief network failures while waiting do not lose the code. When you finish in the browser, it saves the refresh token and shows whose drive it is. Access tokens of personal accounts are opaque, so the identity comes from `GET /drive`, not from the token.

The access token lives in memory only, for one process. Each command that goes online exchanges the refresh token for a new one and saves the rotated refresh token, except with `--read-only`, which saves nothing.

When the login expires or is revoked, commands fail with `auth_required` (exit code 3): run `onedrivecli auth` again. `auth logout` forgets the login on this machine; to revoke it everywhere, remove the app at `https://account.live.com/consent/Manage`.

## Why this client

The page of OneDrive on the web signs in with its own client and browser cookies. That client refuses device codes (`AADSTS70002`: it is not registered as a mobile client), and the CLI does not read sessions from a browser. So the CLI signs in with a public client of Microsoft that accepts device codes. The scope `OneDrive.ReadWrite` gives a token that the web endpoints accept.

## Where the login is kept

| System | Store |
|---|---|
| Windows and WSL | DPAPI (`CurrentUser`) through `powershell.exe`; the encrypted blob is `accounts/<account>/refresh_token.dpapi`, mode 600 |
| macOS | Keychain, through `security` |
| Linux | libsecret, through `secret-tool` |
| Any, only when chosen | `ONEDRIVECLI_SECRET_STORE=file`: plain file, mode 600 |

`ONEDRIVECLI_SECRET_STORE` (`dpapi`, `keychain`, `libsecret`, `file`) overrides the choice. A command never falls back to the plain file by itself.

## Using your own application

If Microsoft blocks the default client, or you prefer your own:

1. In the Microsoft Entra admin center, register an application that supports **personal Microsoft accounts**.
2. Under Authentication, enable **Allow public client flows**. No redirect URI or secret is needed.
3. Set `ONEDRIVECLI_CLIENT_ID` to its application id and run `onedrivecli auth`.

A refresh token belongs to the client that obtained it: keep the variable set for later commands, and sign in again after changing it.

## Links that carry their own authorization

Downloads use temporary URLs, which work without the token for whoever has them. The CLI never sends the token to them, never prints them and leaves them out of error messages. Links returned for paging are followed only when they stay on `my.microsoftpersonalcontent.com`.

Interrupted uploads are recorded in `accounts/<account>/uploads/`, mode 600: local path, destination and an upload id that is useless without the login.
