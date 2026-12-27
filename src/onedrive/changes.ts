import { CliError } from '../errors.ts';
import type { DriveItem } from '../models.ts';
import { errorStatus, ORIGIN, type OneDriveClient } from './client.ts';
import { childOf, isFolder, locate, located, MY_DRIVE, pathSegments, refUrl, type ItemRef, type Located, type RawItem } from './items.ts';
import { absoluteUrl, encodePath, listItemUrl, siteItem, webUrl, type SiteItem } from './site.ts';

/** `NameConflictBehavior` of a copy job that must not touch an existing item. */
const FAIL_ON_CONFLICT = 0;
/** "Already exists", as a copy job reports it. */
const JOB_NAME_TAKEN = -2147024713;
/** Silent polls of a copy job before giving up on it: about ten minutes. */
const MAX_SILENT_POLLS = 65;

/** A folder and the name an item gets in it. */
export interface Destination {
  folder: ItemRef;
  name: string;
}

/**
 * Where `target` puts something, like `cp` and `mv`: inside it when it is an existing folder, otherwise as
 * that name in its parent folder, which must exist. A trailing `/` insists on a folder. `movingId` is the item
 * being moved, so that changing only the case of its name is a rename.
 */
export async function resolveDestination(client: OneDriveClient, target: string, defaultName: string, movingId?: string): Promise<Destination> {
  const isPath = !target.startsWith('id:') && !/^https?:\/\//i.test(target);
  try {
    const { item, content } = await locate(client, target);
    if (isFolder(item) && item.id !== movingId) return { folder: content, name: defaultName };
  } catch (error) {
    if (!isPath || errorStatus(error) !== 404) throw error;
    if (target.endsWith('/')) throw new CliError('not_found', `The destination folder "${target}" does not exist.`);
  }
  if (!isPath || target.endsWith('/')) throw new CliError('usage', 'The destination is not a folder; pass a folder or a new path.');
  const segments = pathSegments(target);
  const name = segments.pop()!;
  return { folder: await requireFolder(client, `/${segments.join('/')}`), name };
}

export async function requireFolder(client: OneDriveClient, target: string): Promise<ItemRef> {
  let found: Located;
  try {
    found = await locate(client, target);
  } catch (error) {
    if (errorStatus(error) === 404) throw new CliError('not_found', `The folder "${target}" does not exist.`, { status: 404 });
    throw error;
  }
  if (!isFolder(found.item)) throw new CliError('usage', `"${target}" is not a folder.`);
  return found.content;
}

export async function createFolder(client: OneDriveClient, parent: ItemRef, name: string): Promise<Located> {
  const { site, path } = await siteItem(client, parent);
  await client.request(webUrl(site, 'folders/AddUsingPath(DecodedUrl=@a1,overwrite=@a2)', [`${path}/${name}`, false]), { method: 'POST' });
  return childOf(client, parent, name);
}

/** The folder called `name` in `parent`, created if missing. */
export async function ensureFolder(client: OneDriveClient, parent: ItemRef, name: string): Promise<Located> {
  try {
    return await createFolder(client, parent, name);
  } catch (error) {
    if (!(error instanceof CliError) || error.code !== 'conflict') throw error;
  }
  const existing = await childOf(client, parent, name);
  if (!isFolder(existing.item)) throw new CliError('conflict', `"${name}" already exists and is not a folder.`);
  return existing;
}

/** Moves and renames; an existing item with the same name is a `conflict`. */
export async function moveItem(client: OneDriveClient, item: ItemRef, { folder, name }: Destination): Promise<DriveItem> {
  const [source, target] = await Promise.all([siteItem(client, item), siteItem(client, folder)]);
  requireSameSite(source, target);
  const path = `${target.path}/${name}`;
  if (path !== source.path) {
    if (source.path.slice(0, source.path.lastIndexOf('/')) === target.path) await renameItem(client, source, name, path);
    else await runCopyJob(client, source, target, name, { move: true }, () => {});
  }
  return located(await client.json<RawItem>(refUrl(item)), item.drive).item;
}

/** One drive has one site, but its id may be spelled as `/drive` or `/drives/<id>`. */
function requireSameSite(source: SiteItem, target: SiteItem): void {
  if (source.site.toLowerCase() !== target.site.toLowerCase()) throw new CliError('usage', 'Items cannot be moved to another drive; use "onedrivecli cp" and then "rm".');
}

async function renameItem(client: OneDriveClient, source: SiteItem, name: string, path: string): Promise<void> {
  if (source.isFolder) {
    const headers = { 'x-http-method': 'MERGE', 'if-match': '*', prefer: 'bypass-shared-lock' };
    return void (await client.request(listItemUrl(source), { method: 'POST', headers, body: { FileLeafRef: name } }));
  }
  // Setting the name of a file as above would silently keep its old extension.
  await client.request(`${encodePath(source.site)}/_api/SP.MoveCopyUtil.MoveFileByPath(overwrite=@a1)?@a1=false`, {
    method: 'POST',
    body: { srcPath: { DecodedUrl: ORIGIN + source.path }, destPath: { DecodedUrl: ORIGIN + path }, options: { KeepBoth: false, RetainEditorAndModifiedOnMove: true, ShouldBypassSharedLocks: true } },
  });
}

/** To the recycle bin; a folder takes everything in it. */
export async function deleteItem(client: OneDriveClient, item: ItemRef): Promise<void> {
  await client.request(refUrl(item), { method: 'DELETE' });
}

/** Brings an item back from the recycle bin to where it was, and then moves it to `folder` or `name` if given. */
export async function restoreItem(client: OneDriveClient, id: string, { folder, name }: { folder?: ItemRef; name?: string }): Promise<DriveItem> {
  const ref = { drive: MY_DRIVE, id };
  if (name && /[\\/]/.test(name)) throw new CliError('usage', 'The name cannot contain "/"; use --to for the folder.');
  if (folder && folder.drive !== MY_DRIVE) requireSameSite(await siteItem(client, { drive: MY_DRIVE, id: 'root' }), await siteItem(client, folder));
  const { item } = located(await client.json<RawItem>(`${refUrl(ref)}/restore`, { method: 'POST', body: {} }), MY_DRIVE);
  if (!folder && !name) return item;
  try {
    return await moveItem(client, ref, { folder: folder ?? { drive: MY_DRIVE, id: item.parentId ?? 'root' }, name: name ?? item.name });
  } catch (error) {
    if (error instanceof CliError) throw new CliError(error.code, `The item is back at ${item.path ?? 'its original folder'}, but could not be moved: ${error.message}`, error.details, { cause: error });
    throw error;
  }
}

export interface CopyStatus {
  percentageComplete: number | null;
}

/** Copies in the background on the server and waits for it; a name clash is a `conflict`. `onProgress` gets each report. */
export async function copyItem(client: OneDriveClient, item: ItemRef, { folder, name }: Destination, onProgress: (status: CopyStatus) => void): Promise<DriveItem> {
  const [source, target] = await Promise.all([siteItem(client, item), siteItem(client, folder)]);
  await runCopyJob(client, source, target, name, { move: false }, onProgress);
  return (await childOf(client, folder, name)).item;
}

interface CopyJob {
  EncryptionKey?: string;
  JobId?: string;
  JobQueueUri?: string;
}

interface JobEvent {
  Event?: string;
  ErrorCode?: number | string;
  BytesProcessed?: number | string;
  TotalExpectedBytes?: number | string;
}

async function runCopyJob(client: OneDriveClient, source: SiteItem, target: SiteItem, name: string, { move }: { move: boolean }, onProgress: (status: CopyStatus) => void): Promise<void> {
  const api = `${encodePath(source.site)}/_api/site`;
  const options = {
    // A copy starts its own history; a move takes the history along.
    IgnoreVersionHistory: !move,
    IsMoveMode: move,
    AllowSchemaMismatch: true,
    BypassSharedLock: true,
    SameWebCopyMoveOptimization: true,
    NameConflictBehavior: FAIL_ON_CONFLICT,
    // Unlike the other names of this API, this one is decoded by the service.
    CustomizedItemName: [name.replaceAll('%', '%25')],
  };
  if (`${target.path}/`.toLowerCase().startsWith(`${source.path}/`.toLowerCase())) throw new CliError('usage', `A folder cannot be ${move ? 'moved' : 'copied'} into itself.`);
  const body = { exportObjectUris: [absoluteUrl(source.path)], destinationUri: absoluteUrl(target.path), options };
  const created = await client.json<{ value?: CopyJob[] } | null>(`${api}/CreateCopyJobs`, { method: 'POST', body });
  const job = created?.value?.[0];
  if (!job?.JobId) throw new CliError('remote', 'OneDrive did not start the copy.');
  const copyJobInfo = { EncryptionKey: job.EncryptionKey, JobId: job.JobId, JobQueueUri: job.JobQueueUri };
  // Each report brings only what happened since the last one.
  for (let silent = 0; ; ) {
    const report = await client.json<{ Logs?: string[] } | null>(`${api}/GetCopyJobProgress`, { method: 'POST', body: { copyJobInfo } });
    const events = (report?.Logs ?? []).map(parseEvent);
    const failure = events.find(({ Event }) => Event === 'JobError' || Event === 'JobFatalError');
    if (failure) {
      const code = Number(failure.ErrorCode) || null;
      if (code === JOB_NAME_TAKEN) throw new CliError('conflict', 'An item with that name already exists at the destination.', { code });
      throw new CliError('remote', `OneDrive could not ${move ? 'move' : 'copy'} the item${code ? ` (${code})` : ''}.`, { code });
    }
    if (events.some(({ Event }) => Event === 'JobEnd')) return;
    silent = events.length === 0 ? silent + 1 : 0;
    if (silent > MAX_SILENT_POLLS) throw new CliError('remote', `OneDrive stopped reporting on the ${move ? 'move' : 'copy'}; it may still finish.`);
    const { BytesProcessed: done, TotalExpectedBytes: total } = events.findLast(({ Event }) => Event === 'JobProgress') ?? {};
    onProgress({ percentageComplete: Number(total) > 0 ? (100 * Number(done)) / Number(total) : null });
    await client.sleep(Math.min(500 * 2 ** silent, 10_000));
  }
}

function parseEvent(log: string): JobEvent {
  try {
    return (JSON.parse(log) ?? {}) as JobEvent;
  } catch {
    return {};
  }
}
