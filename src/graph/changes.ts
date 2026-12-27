import { CliError } from '../errors.ts';
import type { DriveItem } from '../models.ts';
import { errorStatus, parseJson, type GraphClient } from './client.ts';
import { getDrive } from './drive.ts';
import { childOf, isFolder, locate, located, MY_DRIVE, pathSegments, refUrl, toItem, type ItemRef, type Located, type RawItem } from './items.ts';

const CONFLICT = '@microsoft.graph.conflictBehavior';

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
export async function resolveDestination(client: GraphClient, target: string, defaultName: string, movingId?: string): Promise<Destination> {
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

export async function requireFolder(client: GraphClient, target: string): Promise<ItemRef> {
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

export async function createFolder(client: GraphClient, parent: ItemRef, name: string): Promise<Located> {
  const raw = await client.json<RawItem>(`${refUrl(parent)}/children`, { method: 'POST', body: { name, folder: {}, [CONFLICT]: 'fail' } });
  return located(raw, parent.drive);
}

/** The folder called `name` in `parent`, created if missing. */
export async function ensureFolder(client: GraphClient, parent: ItemRef, name: string): Promise<Located> {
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
export async function moveItem(client: GraphClient, item: ItemRef, { folder, name }: Destination): Promise<DriveItem> {
  if (folder.drive !== item.drive) throw new CliError('usage', 'Items cannot be moved to another drive; use "onedrivecli cp" and then "rm".');
  return toItem(await client.json<RawItem>(refUrl(item), { method: 'PATCH', body: { parentReference: { id: folder.id }, name } }), item.drive);
}

/** To the recycle bin; a folder takes everything in it. */
export async function deleteItem(client: GraphClient, item: ItemRef): Promise<void> {
  await client.request(refUrl(item), { method: 'DELETE' });
}

/** Brings an item back from the recycle bin, to where it was or to `folder`. Personal OneDrive only. */
export async function restoreItem(client: GraphClient, id: string, { folder, name }: { folder?: ItemRef; name?: string }): Promise<DriveItem> {
  const body = { ...(folder ? { parentReference: { id: folder.id } } : {}), ...(name ? { name } : {}) };
  return toItem(await client.json<RawItem>(`${refUrl({ drive: MY_DRIVE, id })}/restore`, { method: 'POST', body }));
}

export interface CopyStatus {
  status: string;
  percentageComplete: number | null;
}

/**
 * Copies in the background on the server and waits for it. `onProgress` gets each status report.
 * Personal OneDrive ignores `conflictBehavior` here: a name clash always fails.
 */
export async function copyItem(client: GraphClient, item: ItemRef, { folder, name }: Destination, onProgress: (status: CopyStatus) => void): Promise<DriveItem> {
  // The copy wants the drive's real id, even for the user's own.
  const driveId = folder.drive === MY_DRIVE ? (await getDrive(client)).id : decodeURIComponent(folder.drive.slice('/drives/'.length));
  const response = await client.request(`${refUrl(item)}/copy`, { method: 'POST', body: { parentReference: { driveId, id: folder.id }, name } });
  const monitor = response.headers.get('location');
  if (!monitor) throw new CliError('remote', 'OneDrive accepted the copy but gave no way to follow it.');
  for (let attempt = 0; ; attempt++) {
    const report = await client.preauthenticated(monitor);
    // Some monitors answer with a redirect to the new item once they finish.
    const state = report.status >= 300 ? { status: 'completed' } : await parseJson<{ status?: string; percentageComplete?: number; error?: { code?: string; details?: { code?: string }[] } } | null>(report);
    const status = state?.status ?? 'inProgress';
    if (status === 'completed') return (await childOf(client, folder, name)).item;
    if (status === 'failed' || status === 'cancelled' || status === 'deleteFailed') {
      const code = state?.error?.details?.[0]?.code ?? state?.error?.code ?? null;
      if (code === 'nameAlreadyExists') throw new CliError('conflict', 'An item with that name already exists at the destination.', { code });
      throw new CliError('remote', `OneDrive could not copy the item${code ? ` (${code})` : ''}.`, { code });
    }
    onProgress({ status, percentageComplete: state?.percentageComplete ?? null });
    await client.sleep(Math.min(1000 * 2 ** attempt, 10_000));
  }
}
