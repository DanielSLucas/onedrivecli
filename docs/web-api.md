# OneDrive web endpoints

`onedrivecli` talks to the service behind OneDrive on the web (`https://onedrive.live.com`), not to Microsoft Graph. Most requests are the ones the page makes; the exceptions are marked. Microsoft does not document them for personal accounts and may change them. This file maps what the CLI depends on, so that a break can be traced and captured again.

The map was made on 2026-12-27 by watching the requests of the page in Chrome while doing each operation by hand in a test folder. It holds endpoints and formats only: ids, names, cookies and tokens of the capture are not kept here.

**Seen** says how an endpoint is known:

| Mark | Meaning |
|---|---|
| C | Captured while using the page. |
| S | Present in the scripts of the page, not triggered in the capture. |
| N | Not seen in the page. It answers on the same host; the CLI uses it for lack of another. |

## Host and formats

Everything is on `https://my.microsoftpersonalcontent.com`, with the bearer token of [the login](authentication.md). The same `_api` also answers at `https://onedrive.live.com/personal/<drive>/_api`. Two APIs live there:

| API | Base | Used for | Format |
|---|---|---|---|
| Drive | `/_api/v2.0` | Reading, delta, delete, permissions | Items with `id`, `parentReference`, `@odata.nextLink` |
| SharePoint | `/personal/<drive>/_api/web` and `/_api/site` | Writing, versions, links, search | OData parameters in the query: `…(DecodedUrl=@a1)?@a1='/personal/<drive>/Documents/…'` |

The page signs in with its own client and cookies; the CLI does not use either. See [authentication](authentication.md#why-this-client).

## What each command uses

Drive paths are relative to `/_api/v2.0`, SharePoint ones to `/personal/<drive>/_api`.

| Command | Request | Seen |
|---|---|---|
| `auth`, `auth status`, `doctor`, `drive info`, `sync` | `GET /drive` | N; the page asks `api.onedrive.com` for the quota |
| `stat` | `GET /drive/root`, `/drive/root:/<path>`, `/drive/items/<id>`, `/drives/<drive>/items/<id>` | C by id |
| `stat <link>` | `GET /shares/u!<link>/driveItem` | N |
| `ls`, `tree` | `GET /drive/items/<id>/children` | C in the file picker; the file list itself uses `RenderListDataAsStream` |
| `search` | `POST web/GetListUsingPath(DecodedUrl=@a1)/RenderListDataAsStream`, with a filter on the name | C for listing; the search box uses another service and token |
| `recent` | `GET /drive/recent` | N; the page uses another service and token |
| `shared list` | `GET /drive/sharedWithMe` | C |
| `sync` | `GET /drive/items/<id>/delta`, then the `@odata.deltaLink` it returned | C as `view.delta` |
| `download`, `versions download` | `GET /drive/items/<id>/content`, `…/versions/<id>/content`; answers with a temporary URL | N; the page uses `/_layouts/15/download.aspx` |
| `mkdir` | `POST web/folders/AddUsingPath(DecodedUrl=@a1,overwrite=@a2)` | C |
| `upload`, up to 4 MiB | `POST web/GetFolderByServerRelativePath(DecodedUrl=@a1)/Files/AddUsingPath(DecodedUrl=@a2,…)` | C |
| `upload`, larger | `…/Files/AddStubUsingPath(DecodedUrl=@a2)/StartUploadFile(uploadId=…)`, or `StartUpload` on an existing file; then `ContinueUpload`, `FinishUpload` | S; the page sent up to 160 MB in a single request |
| `upload` again, `uploads cancel` | `GetUploadStatus`, `CancelUpload` on the file; `DELETE` of the empty file when the upload had expired | S |
| `mv`, rename a file | `POST SP.MoveCopyUtil.MoveFileByPath(overwrite=@a1)` | S |
| `mv`, rename a folder | `POST web/Lists(@a1)/GetItemById(@a2)` with `X-HTTP-Method: MERGE` and `FileLeafRef` | C, addressing the item as `web/GetListUsingPath(…)/items(…)` |
| `mv` to another folder, `cp` | `POST site/CreateCopyJobs`, then `site/GetCopyJobProgress` until `JobEnd` | C |
| `rm` | `DELETE /drive/items/<id>` | C |
| `restore` | `POST /drive/items/<id>/restore`, between two reads of `/drive/root/delta` | N; the page restores by recycle bin entry |
| `versions list` | `GET web/GetListItemUsingPath(DecodedUrl=@a1)/versions` | C |
| `versions restore` | `POST web/GetFileByServerRelativePath(…)/versions/RestoreByLabel(versionLabel=@a2)` | C |
| `links create` | `POST web/Lists(@a1)/GetItemById(@a2)/ShareLink` | C |
| `links create --type embed` | `POST /drive/items/<id>/createLink` | N |
| `permissions list`, `invite`, `remove` | `GET …/permissions`, `POST …/invite`, `DELETE …/permissions/<id>` | S |
| `permissions update` | `PATCH …/permissions/<id>` | N |

Two requests come along with others:

- Before a SharePoint request, `GET <item>?$select=…,sharepointIds` tells the site, the list and the server path of an item (N). When an item of someone else's drive has no path, `web/GetFileById` or `GetFolderById` tells it (S).
- After a write or a search, `GET /drive/items/<folder>:/<name>` reads the item back (N).

## Behaviour to know about

Found by trying each endpoint. The fake drive in `tests/helpers/fake-drive.ts` reproduces most of it.

**Items and paths**

- `parentReference.path` is not URL-encoded: do not decode it.
- The delta of a folder also brings the folders above it and, after the first listing, changes from anywhere in the drive. `sync` drops what is outside.
- `search(q=…)` answers `501`. The name filter reads the whole library in pages, and a page may have no match and still be followed by another; a whole drive can take tens of seconds. Characters outside the BMP, such as emoji, make the service ignore the filter, so the CLI leaves them out and checks the names itself.

**Names**

- `?`, `*`, `<`, `>` and a space at the end are answered with `401`, as if the login had expired; a space at the start, with a `400`. The CLI refuses such names before asking.
- A taken name is a `400` with code `-2130575257`. The message of these errors can hold the e-mail of whoever created the item, so the CLI never prints it.
- `CustomizedItemName` in a copy job is URL-decoded by the service, unlike every other name: `%` goes as `%25`.
- Setting `FileLeafRef` on a file silently keeps the old extension. That is why files are renamed with `MoveFileByPath`.
- `MoveFolderByPath` answers `200` even when the source does not exist. It is not used.

**Uploads**

- Starting a large upload creates an empty file with the final name, visible until the upload ends. `CancelUpload` removes it. When replacing, the old content stays until the end.
- Uploads are addressed by path. The CLI finds the path again from the folder's id before resuming or cancelling, and never touches a file it created that has content by then: another file may have taken the place.
- The service forgets an upload 15 minutes after its last piece, and then answers `500` with `SPBITSSessionNotFoundException`, or `404`.
- A piece at the wrong `fileOffset` is accepted without an error and damages the file. The CLI asks `GetUploadStatus` after any failure and compares the QuickXorHash at the end.
- `EnsureUniqueFileName` picks `name (1).ext`, and the answer of the first request tells the name.

**Copy jobs**

- Each `GetCopyJobProgress` returns only the events since the last call. A taken name is a `JobError` with code `-2147024713`.

**Recycle bin**

- `restore` ignores a name or folder in the request, and takes the old name even from an item that has it now: that one silently becomes `name(1).ext`, or the first free number. The entries of the recycle bin do not tell the item's id, so the CLI cannot check first. It marks the change feed (`/drive/root/delta?token=latest`), restores, reads what changed and undoes it when another item lost its name.

**Links**

- `linkKind` decides the access whatever `role` says: 4 views, 5 edits, 6 follows `role` and is needed for a password or for specific people. `ShareId` in the answer is the id of the permission.
- Deleting an inherited permission answers with success and does nothing.

## Capturing again

1. Start Chrome with `--remote-debugging-port` and a separate profile, and sign in by hand.
2. Listen to `Network.requestWillBeSent` and `Network.responseReceived` on the OneDrive tab, and on its workers.
3. Do the operation in a test folder of your own. Keep the method, the URL without values, header names and the shape of the body; discard cookies, `Authorization`, names and ids **before** writing to disk.
4. Update the table above and the fake drive together.
