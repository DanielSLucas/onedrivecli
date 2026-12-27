import type { DatabaseSync } from 'node:sqlite';
import { CliError, NetworkError } from '../errors.ts';
import type { DriveItem, StoredItem } from '../models.ts';
import { isSameDrive, pathSegments } from '../onedrive/items.ts';
import { databasePath } from '../runtime/paths.ts';
import { coverageOf, driveCoverage, type Coverage } from '../store/checkpoints.ts';
import { openDatabase } from '../store/database.ts';
import { findByPath, getItem } from '../store/items.ts';
import type { CommandContext } from './command.ts';
import { formatTime } from './output.ts';

// What commands share to answer from the local store: under `--offline`, and when OneDrive cannot be reached.

export const OFFLINE_HELP = 'needs "onedrivecli sync" first.';

/** An answer from the local store, and the item whose sync vouches for it; null for the whole drive. */
export interface StoredAnswer<T> {
  data: T;
  scope: StoredItem | null;
}

/** Answers from the local store, saying in the output how complete and how old it is. */
export function answerOffline<T>(ctx: CommandContext, read: (db: DatabaseSync) => StoredAnswer<T>): T {
  return withStore(ctx, (db) => {
    const { data, scope } = read(db);
    reportCoverage(ctx, scope ? coverageOf(db, scope.id) : driveCoverage(db));
    return data;
  });
}

/**
 * Answers from OneDrive or, when it cannot be reached, from the local store, saying so. Any answer of the
 * service, even an error, stands: the store never hides a login that expired or an item that is gone.
 */
export async function answerOnline<T>(ctx: CommandContext, online: () => Promise<T>, read: (db: DatabaseSync) => StoredAnswer<T>): Promise<T> {
  try {
    return await online();
  } catch (error) {
    if (!(error instanceof NetworkError) || ctx.options.noFallback) throw error;
    let stored: StoredAnswer<T> & { coverage: Coverage & { syncedAt: string } };
    try {
      stored = withStore(ctx, (db) => {
        const answer = read(db);
        const { isComplete, syncedAt } = answer.scope ? coverageOf(db, answer.scope.id) : driveCoverage(db);
        if (syncedAt === null) throw new CliError('not_found', 'Nothing was synced yet. Run "onedrivecli sync" first.');
        return { ...answer, coverage: { isComplete, syncedAt } };
      });
    } catch (storeError) {
      const reason = storeError instanceof CliError ? storeError.message : 'The local store could not be read.';
      throw new NetworkError(`${error.message} The local store cannot answer instead: ${reason}`, error);
    }
    ctx.log(`Warning: ${error.message} Showing the local store instead, synced at ${formatTime(stored.coverage.syncedAt)}; it may be out of date.`);
    ctx.annotate({ fallback: 'network' });
    reportCoverage(ctx, stored.coverage);
    return stored.data;
  }
}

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
  if (/^https?:\/\//i.test(target)) throw new CliError('usage', 'The local store does not know sharing links; pass a path or an id.');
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
  return new CliError('not_found', 'What is behind a shortcut to a shared folder is never in the local store; it needs the network.');
}

/** A warning when the store may lack part of the answer, and `isPartial` and `syncedAt` next to `data` in `--json`. */
function reportCoverage(ctx: CommandContext, { isComplete, syncedAt }: Coverage): void {
  ctx.annotate({ isPartial: !isComplete, syncedAt });
  if (!isComplete) ctx.log('Warning: this may be partial, because not all of it was synced. Run "onedrivecli sync".');
}

/** The fields of the online output. */
export function toDriveItem({ deletedAt: _deletedAt, ...item }: StoredItem): DriveItem {
  return item;
}
