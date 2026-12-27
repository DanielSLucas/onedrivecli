import type { DatabaseSync } from 'node:sqlite';
import { CliError } from '../errors.ts';
import type { DriveItem, StoredItem } from '../models.ts';
import { isSameDrive, pathSegments } from '../onedrive/items.ts';
import { databasePath } from '../runtime/paths.ts';
import { isFullyListed } from '../store/checkpoints.ts';
import { openDatabase } from '../store/database.ts';
import { findByPath, getItem } from '../store/items.ts';
import type { CommandContext } from './command.ts';

// What commands share under `--offline`: they read the local store, without network or login.

export const OFFLINE_HELP = 'needs "onedrivecli sync" first.';

export function withStore<T>(ctx: CommandContext, read: (db: DatabaseSync) => T): T {
  const db = openDatabase(databasePath(ctx.home, ctx.account), { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** The stored item the user named, by path or id. */
export function locateStored(db: DatabaseSync, target: string): StoredItem {
  if (/^https?:\/\//i.test(target)) throw new CliError('usage', 'With --offline, pass a path or an id; the local store does not know sharing links.');
  let item: StoredItem | null;
  if (target.startsWith('id:')) {
    const [, driveId, id] = /^id:(?:([^/]+)\/)?([^/]+)$/.exec(target) ?? [];
    if (!id) throw new CliError('usage', `Invalid item id "${target}": use id:ITEM or id:DRIVE/ITEM.`);
    item = id === 'root' ? findByPath(db, '/') : getItem(db, id);
    if (driveId && !isSameDrive(item?.driveId ?? '', driveId)) item = null;
  } else {
    const segments = pathSegments(target);
    item = findByPath(db, `/${segments.join('/')}`);
    const above = segments.map((_segment, index) => `/${segments.slice(0, index).join('/')}`);
    if (!item && above.some((path) => findByPath(db, path)?.remote)) throw behindShortcut();
  }
  if (!item || item.deletedAt !== null) {
    throw new CliError('not_found', `"${target}" is not in the local store. Run "onedrivecli sync", or "onedrivecli sync --folder FOLDER" for one folder.`);
  }
  return item;
}

export function locateStoredFolder(db: DatabaseSync, target: string): StoredItem {
  const item = locateStored(db, target);
  if (item.kind !== 'folder') throw new CliError('usage', 'That item is not a folder; use "onedrivecli stat" to see it.');
  // Listing it online shows what is in the other drive, which is never synced.
  if (item.remote) throw behindShortcut();
  return item;
}

function behindShortcut(): CliError {
  return new CliError('not_found', 'What is behind a shortcut to a shared folder is never in the local store. Try without --offline.');
}

/** Tells whether the store may lack part of the answer: a warning, and `isPartial` next to `data` in `--json`. */
export function reportCoverage(ctx: CommandContext, db: DatabaseSync, item: StoredItem): void {
  const isPartial = !isFullyListed(db, item.id);
  ctx.annotate({ isPartial });
  if (isPartial) ctx.log('Warning: the sync of this folder did not finish, so this may be partial. Run "onedrivecli sync" again.');
}

/** The fields of the online output. */
export function toDriveItem({ deletedAt: _deletedAt, ...item }: StoredItem): DriveItem {
  return item;
}
