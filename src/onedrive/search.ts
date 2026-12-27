import type { DriveItem } from '../models.ts';
import { errorStatus, type OneDriveClient } from './client.ts';
import { itemPath, MY_DRIVE, refUrl, toItem, type ItemRef, type RawItem } from './items.ts';
import { encodePath, siteItem, webUrl } from './site.ts';

interface ListPage {
  Row?: { FileRef?: string }[];
  /** Query string of the next page. */
  NextHref?: string;
}

/**
 * Items under `folder` (default: the whole drive) with `query` in their name. The search box of OneDrive on the
 * web uses another service, with its own token; this asks the list of files, which only knows names and is
 * walked page by page, so a large drive takes several requests.
 */
export async function* searchItems(client: OneDriveClient, folder: ItemRef | null, query: string): AsyncGenerator<DriveItem> {
  const start = folder ?? { drive: MY_DRIVE, id: 'root' };
  const { site, path } = await siteItem(client, start);
  const library = `${site}/Documents`;
  const prefix = comparable(`${path}/`);
  const ViewXml = `<View Scope="RecursiveAll"><Query><Where><Contains><FieldRef Name="FileLeafRef"/><Value Type="Text">${escapeXml(query)}</Value></Contains></Where></Query>`
    + '<ViewFields><FieldRef Name="FileRef"/></ViewFields><RowLimit Paged="TRUE">100</RowLimit></View>';
  const url = webUrl(site, 'GetListUsingPath(DecodedUrl=@a1)/RenderListDataAsStream', [library]);
  for (let next: string | null = ''; next !== null; ) {
    const page: ListPage | null = await client.json(`${url}${next}`, { method: 'POST', body: { parameters: { RenderOptions: 2, ViewXml } } });
    for (const { FileRef } of page?.Row ?? []) {
      if (FileRef === undefined || !comparable(FileRef).startsWith(prefix)) continue;
      const item = await describe(client, start, FileRef.slice(path.length + 1));
      if (item) yield item;
    }
    next = page?.NextHref ? `&${page.NextHref.replace(/^\?/, '')}` : null;
  }
}

/** The row only has a path; null when the drive does not show the item, or it is gone already. */
async function describe(client: OneDriveClient, folder: ItemRef, path: string): Promise<DriveItem | null> {
  try {
    const raw = await client.json<RawItem>(`${refUrl(folder)}:/${encodePath(path)}`);
    // In someone else's drive, items may come without a path.
    return folder.drive === MY_DRIVE && itemPath(raw) === null && !raw.root ? null : toItem(raw, folder.drive);
  } catch (error) {
    if (errorStatus(error) === 404) return null;
    throw error;
  }
}

function comparable(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

function escapeXml(text: string): string {
  return text.replace(/[<>&"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
