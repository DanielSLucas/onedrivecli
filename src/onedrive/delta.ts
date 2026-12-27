import { CliError } from '../errors.ts';
import type { DriveItem } from '../models.ts';
import { errorStatus, type OneDriveClient } from './client.ts';
import { refUrl, toItem, type ItemRef, type RawItem } from './items.ts';

export type Change = { deleted: false; item: DriveItem } | { deleted: true; id: string };

export interface ChangePage {
  changes: Change[];
  /** Where the next request continues: the next page, or after the last one, the next change query. */
  link: string;
  isLast: boolean;
}

/** First page of a full listing of a folder and everything under it. */
export function listingUrl(folder: ItemRef): string {
  return `${refUrl(folder)}/delta`;
}

/** Pages of a listing, or of what changed since a saved link. */
export async function* listChanges(client: OneDriveClient, link: string): AsyncGenerator<ChangePage> {
  for await (const page of client.pages<RawItem>(link)) {
    const next = page.nextLink ?? page.deltaLink;
    if (!next) throw new CliError('remote', 'OneDrive did not say where the change feed continues.');
    yield {
      // Deleted items come with little more than their id.
      changes: page.items.map((raw) => (raw.deleted && raw.id ? { deleted: true, id: raw.id } : { deleted: false, item: toItem(raw) })),
      link: next,
      isLast: page.nextLink === null,
    };
  }
}

/** OneDrive no longer has the changes behind a saved link: list everything again. */
export function needsNewListing(error: unknown): boolean {
  return errorStatus(error) === 410;
}
