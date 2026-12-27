import { CliError } from '../errors.ts';
import type { DriveItem, ItemKind } from '../models.ts';
import { errorStatus, type OneDriveClient } from './client.ts';

/** Where an item lives: `drive` is `/drive` (the user's own) or `/drives/<id>`. */
export interface ItemRef {
  drive: string;
  id: string;
}

export interface Located {
  item: DriveItem;
  /** The item itself; for a shortcut to a shared folder, the shortcut. */
  ref: ItemRef;
  /** Where its content is: the shared folder behind a shortcut, otherwise the same as `ref`. */
  content: ItemRef;
}

/** Item fields as OneDrive returns them; `remoteItem` repeats most of them for items of other drives. */
export interface RawItem {
  id?: string;
  name?: string;
  size?: number;
  file?: { mimeType?: string; hashes?: { quickXorHash?: string } };
  folder?: { childCount?: number };
  package?: { type?: string };
  root?: unknown;
  shared?: unknown;
  deleted?: unknown;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  webUrl?: string;
  eTag?: string;
  parentReference?: { driveId?: string; id?: string; path?: string };
  remoteItem?: RawItem;
  sharepointIds?: { siteUrl?: string; listId?: string; listItemId?: string; listItemUniqueId?: string };
}

export const MY_DRIVE = '/drive';

export function refUrl({ drive, id }: ItemRef): string {
  return `${drive}/items/${encodeURIComponent(id)}`;
}

/** `/a//b/` -> `['a', 'b']`. */
export function pathSegments(path: string): string[] {
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) throw new CliError('usage', 'OneDrive paths cannot contain "..".');
  segments.forEach(requireValidName);
  return segments;
}

/** Names OneDrive refuses. It answers some of them as if the login had expired, so they must not get there. */
export function requireValidName(name: string): void {
  if (/["*:<>?/\\|]|^ | $/.test(name)) {
    throw new CliError('usage', `OneDrive does not allow the name "${name}": it cannot contain " * : < > ? / \\ | or start or end with a space.`);
  }
}

export function pathUrl(path: string): string {
  const segments = pathSegments(path);
  return segments.length === 0 ? `${MY_DRIVE}/root` : `${MY_DRIVE}/root:/${segments.map(encodeURIComponent).join('/')}`;
}

/**
 * Finds what the user named: a path (`/Documents/a.txt`), an id (`id:ITEM`, or `id:DRIVE/ITEM` for an item
 * of another drive) or a sharing link (`https://1drv.ms/…`).
 */
export async function locate(client: OneDriveClient, target: string): Promise<Located> {
  if (/^https?:\/\//i.test(target)) {
    // Without this, a link nobody opened in a browser is refused; this variant grants access for the request, not for good.
    const headers = { prefer: 'redeemSharingLinkIfNecessary' };
    const raw = await client.json<RawItem>(`/shares/u!${Buffer.from(target).toString('base64url')}/driveItem`, { headers });
    const driveId = raw?.parentReference?.driveId;
    if (!driveId) throw new CliError('remote', 'OneDrive did not say where the shared item is.');
    return located(raw, `/drives/${encodeURIComponent(driveId)}`);
  }
  if (target.startsWith('id:')) {
    const [, driveId, id] = /^id:(?:([^/]+)\/)?([^/]+)$/.exec(target) ?? [];
    if (!id || [id, driveId].some((part) => part === '.' || part === '..')) throw new CliError('usage', `Invalid item id "${target}": use id:ITEM or id:DRIVE/ITEM.`);
    const drive = driveId ? `/drives/${encodeURIComponent(driveId)}` : MY_DRIVE;
    return located(await client.json<RawItem>(refUrl({ drive, id })), drive);
  }
  try {
    return located(await client.json<RawItem>(pathUrl(target)), MY_DRIVE);
  } catch (error) {
    if (errorStatus(error) !== 404) throw error;
    return (await locateThroughShortcut(client, pathSegments(target))) ?? Promise.reject(error);
  }
}

/** OneDrive does not follow a shortcut to a shared folder in the middle of a path: the rest is a path of the other drive. */
async function locateThroughShortcut(client: OneDriveClient, segments: string[]): Promise<Located | null> {
  for (let count = 1; count < segments.length; count++) {
    let found: Located;
    try {
      found = located(await client.json<RawItem>(pathUrl(segments.slice(0, count).join('/'))), MY_DRIVE);
    } catch (error) {
      if (errorStatus(error) === 404) return null;
      throw error;
    }
    if (found.item.remote) {
      const rest = segments.slice(count).map(encodeURIComponent).join('/');
      return located(await client.json<RawItem>(`${refUrl(found.content)}:/${rest}`), found.content.drive);
    }
  }
  return null;
}

export async function locateFile(client: OneDriveClient, target: string): Promise<Located> {
  const found = await locate(client, target);
  if (found.item.kind !== 'file') throw new CliError('usage', 'That item is not a file.');
  return found;
}

export function refuseRoot({ path }: DriveItem): void {
  if (path === '/') throw new CliError('usage', 'The root folder cannot be moved, copied, removed or shared.');
}

export function located(raw: RawItem, drive: string): Located {
  const item = toItem(raw, drive);
  const ref = { drive, id: item.id };
  return { item, ref, content: item.remote ? { drive: `/drives/${encodeURIComponent(item.remote.driveId)}`, id: item.remote.id } : ref };
}

/** The item called `name` inside a folder. */
export async function childOf(client: OneDriveClient, folder: ItemRef, name: string): Promise<Located> {
  return located(await client.json<RawItem>(childUrl(folder, name)), folder.drive);
}

export function childUrl(folder: ItemRef, name: string): string {
  return `${refUrl(folder)}:/${encodeURIComponent(name)}`;
}

/** Items directly inside a folder, page by page. */
export async function* listChildren(client: OneDriveClient, folder: ItemRef): AsyncGenerator<Located> {
  for await (const page of client.pages<RawItem>(`${refUrl(folder)}/children?$top=200`)) {
    for (const raw of page.items) yield located(raw, folder.drive);
  }
}

/** Every item of a collection endpoint such as `/drive/recent`. `drive` is null when it mixes drives. */
export async function* listItems(client: OneDriveClient, url: string, drive: string | null = null): AsyncGenerator<DriveItem> {
  for await (const page of client.pages<RawItem>(url)) yield* page.items.map((raw) => toItem(raw, drive));
}

/** The first `limit` values; stops requesting pages once it has them. */
export async function take<T>(source: AsyncIterable<T>, limit: number): Promise<T[]> {
  const taken: T[] = [];
  if (limit < 1) return taken;
  for await (const value of source) {
    taken.push(value);
    if (taken.length >= limit) break;
  }
  return taken;
}

/** Personal drive ids vary in case and leading zeros between answers. */
export function isSameDrive(a: string, b: string): boolean {
  const normalize = (id: string) => id.toLowerCase().replace(/^0+/, '');
  return normalize(a) === normalize(b);
}

export function isFolder({ kind }: DriveItem): boolean {
  return kind === 'folder';
}

/** `drive` is where the item was found; null for lists that mix drives, whose `remoteItem` is the only address. */
export function toItem(raw: RawItem, drive: string | null = MY_DRIVE): DriveItem {
  if (typeof raw?.id !== 'string') throw new CliError('remote', 'OneDrive returned an unexpected item description.');
  const remote = raw.remoteItem;
  const source = remote ? { ...remote, ...raw, file: raw.file ?? remote.file, folder: raw.folder ?? remote.folder, package: raw.package ?? remote.package } : raw;
  const remoteDrive = remote?.parentReference?.driveId;
  const remoteRef = remote?.id && remoteDrive ? { driveId: remoteDrive, id: remote.id } : null;
  const isMine = drive === null || drive === MY_DRIVE;
  return {
    id: raw.id,
    ref: drive === null && remoteRef ? `id:${remoteRef.driveId}/${remoteRef.id}` : isMine ? `id:${raw.id}` : `id:${decodeURIComponent(drive.slice('/drives/'.length))}/${raw.id}`,
    driveId: raw.parentReference?.driveId ?? null,
    parentId: raw.root ? null : raw.parentReference?.id ?? null,
    name: source.name ?? '',
    // A path of another drive would name something else here.
    path: raw.root ? '/' : isMine ? itemPath(raw) : null,
    kind: kindOf(source),
    size: source.size ?? null,
    mimeType: source.file?.mimeType ?? null,
    quickXorHash: source.file?.hashes?.quickXorHash ?? null,
    childCount: source.folder?.childCount ?? null,
    createdAt: timestamp(source.createdDateTime),
    modifiedAt: timestamp(source.lastModifiedDateTime),
    webUrl: source.webUrl ?? null,
    eTag: raw.eTag ?? null,
    isShared: source.shared !== undefined || remote !== undefined,
    remote: remoteRef,
  };
}

function kindOf(raw: RawItem): ItemKind {
  if (raw.package) return 'package';
  return raw.folder || raw.root ? 'folder' : 'file';
}

/** `parentReference.path` is `/drives/<id>/root:/Folder A`, not encoded; the path starts after `root:`. */
export function itemPath({ name, parentReference }: RawItem): string | null {
  const path = parentReference?.path;
  const start = path?.indexOf('root:') ?? -1;
  return path === undefined || start < 0 || name === undefined ? null : `${path.slice(start + 'root:'.length)}/${name}`;
}

function timestamp(value: string | undefined): string | null {
  const date = value === undefined ? null : new Date(value);
  return date && !Number.isNaN(date.valueOf()) ? date.toISOString() : null;
}
