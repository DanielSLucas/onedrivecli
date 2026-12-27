import { CliError } from '../errors.ts';
import { ORIGIN, type OneDriveClient } from './client.ts';
import { itemPath, refUrl, type ItemRef, type RawItem } from './items.ts';

// OneDrive on the web changes files through the SharePoint side of the service, which addresses them by path
// on a "site" (one per drive) instead of by drive and item id.

/** The document library that holds a personal OneDrive. */
const LIBRARY = 'Documents';

/** An item as the site addresses it. Paths are decoded, e.g. `/personal/abc/Documents/Folder/a.txt`. */
export interface SiteItem {
  site: string;
  path: string;
  listId: string;
  listItemId: string;
  isFolder: boolean;
}

export async function siteItem(client: OneDriveClient, ref: ItemRef): Promise<SiteItem> {
  const raw = await client.json<RawItem>(`${refUrl(ref)}?$select=id,name,root,folder,parentReference,sharepointIds`);
  const { siteUrl, listId = '', listItemId = '', listItemUniqueId } = raw?.sharepointIds ?? {};
  const url = siteUrl === undefined ? null : URL.parse(siteUrl);
  if (url?.origin !== ORIGIN) throw new CliError('remote', 'OneDrive did not say where the item is stored.');
  const site = decodeURIComponent(url.pathname.replace(/\/$/, ''));
  const isFolder = raw.folder !== undefined || raw.root !== undefined;
  return { site, path: await serverPath(), listId, listItemId, isFolder };

  async function serverPath(): Promise<string> {
    const path = raw.root ? '' : itemPath(raw);
    if (path !== null) return `${site}/${LIBRARY}${path}`;
    // Items of someone else's drive may come without a path.
    const kind = isFolder ? 'GetFolderById' : 'GetFileById';
    const found = await client.json<{ ServerRelativeUrl?: string } | null>(webUrl(site, `${kind}(@a1)`, [listItemUniqueId ?? ''], '$select=ServerRelativeUrl'));
    if (!found?.ServerRelativeUrl) throw new CliError('remote', 'OneDrive did not say where the item is stored.');
    return found.ServerRelativeUrl;
  }
}

/** URL of `method` on a site; `@a1`, `@a2`… in it stand for `values`: quoted text, or literals such as `true`. */
export function webUrl(site: string, method: string, values: (string | boolean)[], query = ''): string {
  const parameters = values.map((value, index) => `@a${index + 1}=${encodeURIComponent(typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value))}`);
  return `${encodePath(site)}/_api/web/${method}?${[...parameters, ...(query ? [query] : [])].join('&')}`;
}

/** Address of a path, for the operations that take whole URLs. */
export function absoluteUrl(path: string): string {
  return ORIGIN + encodePath(path);
}

/** URL of the item as an entry of its list, or of an operation on it. */
export function listItemUrl({ site, listId, listItemId }: SiteItem, method = ''): string {
  return webUrl(site, `Lists(@a1)/GetItemById(@a2)${method && `/${method}`}`, [listId, listItemId]);
}

export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}
