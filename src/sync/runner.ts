import type { DatabaseSync } from 'node:sqlite';
import { CliError } from '../errors.ts';
import { listChanges, listingUrl, needsNewListing, type ChangePage } from '../onedrive/delta.ts';
import { errorStatus, type OneDriveClient } from '../onedrive/client.ts';
import { getDrive } from '../onedrive/drive.ts';
import { isFolder, isSameDrive, locate, MY_DRIVE, pathSegments } from '../onedrive/items.ts';
import type { Checkpoint, DriveItem } from '../models.ts';
import { deleteCheckpointInTransaction, getCheckpoint, listCheckpoints, nextListing, upsertCheckpointInTransaction } from '../store/checkpoints.ts';
import { transaction } from '../store/database.ts';
import { findDeletedWith, findDetachedFolders, findOrphans, findUnlisted, getItem, isInside, lacksChildren, markDeletedInTransaction, markRestoredInTransaction, mayBeInside, pathKey, upsertItemInTransaction } from '../store/items.ts';
import { classifyItemChange, type ItemEventType, type SyncEvent } from './events.ts';

const MAX_RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;

export interface SyncResult {
  folder: string;
  created: number;
  updated: number;
  deleted: number;
  /** False when it was interrupted before reaching the last page; the next sync continues from there. */
  isComplete: boolean;
}

export type SyncSleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface SyncOptions {
  db: DatabaseSync;
  client: OneDriveClient;
  /** Folder to mirror, as the user named it; `/` for the whole drive. */
  folder: string;
  now: () => Date;
  log: (message: string) => void;
  emit?: (event: SyncEvent) => void;
  signal?: AbortSignal;
}

export interface SyncFollowOptions extends SyncOptions {
  intervalSeconds: number;
  signal: AbortSignal;
  sleep: SyncSleep;
}

/** Applies what changed since the last sync; the first one, or one cut short, lists the whole folder. */
export async function runSync(options: SyncOptions): Promise<SyncResult> {
  try {
    const result = newResult(options.folder);
    await runSyncPass(options, result);
    return result;
  } catch (error) {
    emitSyncError(options.emit, error, true);
    throw error;
  }
}

/** Repeats sync passes until the AbortSignal is raised. The result adds up all of them. */
export async function runSyncFollow({ intervalSeconds, signal, sleep, ...options }: SyncFollowOptions): Promise<SyncResult> {
  const total = newResult(options.folder);
  // Followed by id after the first pass, so that renaming the folder does not lose it.
  let folder = options.folder;
  let rateLimitBackoff = 1000;
  while (!signal.aborted) {
    try {
      folder = `id:${await runSyncPass({ ...options, folder, signal }, total)}`;
      rateLimitBackoff = 1000;
      await sleep(intervalSeconds * 1000, signal);
    } catch (error) {
      if (signal.aborted) break;
      const code = error instanceof CliError ? error.code : null;
      if (code !== 'rate_limited' && code !== 'remote') {
        emitSyncError(options.emit, error, true);
        throw error;
      }
      const delay = code === 'rate_limited' ? Math.max(rateLimitBackoff, retryAfterMs(error)) : intervalSeconds * 1000;
      if (code === 'rate_limited') rateLimitBackoff = Math.min(rateLimitBackoff * 2, MAX_RATE_LIMIT_BACKOFF_MS);
      emitSyncError(options.emit, error, false);
      options.log(`Sync warning: ${code}; retrying in ${Math.ceil(delay / 1000)} seconds.`);
      await sleep(delay, signal);
    }
  }
  return total;
}

function newResult(folder: string): SyncResult {
  return { folder, created: 0, updated: 0, deleted: 0, isComplete: false };
}

/** Adds what it does to `result` as it goes, and returns the id of the folder. */
async function runSyncPass({ db, client, folder: target, now, log, emit, signal }: SyncOptions, result: SyncResult): Promise<string> {
  result.isComplete = false;
  const report = (events: ItemEvent[]) => {
    for (const event of events) {
      result[EVENT_COUNTS[event.type]]++;
      emit?.(event);
    }
  };
  const { item, ref } = await locate(client, target).catch(async (error: unknown) => {
    if (errorStatus(error) !== 404) throw error;
    report(await settleReplacedFolders(db, client, target, null, now()));
    throw new CliError('not_found', `The folder "${result.folder}" is no longer in OneDrive.`, { status: 404 });
  });
  if (!isFolder(item) || item.remote || ref.drive !== MY_DRIVE || item.path === null) throw new CliError('usage', 'Only a folder of your own OneDrive can be synced.');
  const { path } = item;
  const driveId = item.driveId ?? (await getDrive(client)).id;
  requireSameDrive(db, driveId);

  result.folder = path;
  report(await settleReplacedFolders(db, client, path, item.id, now()));
  const saved = getCheckpoint(db, item.id);
  let checkpoint: Omit<Checkpoint, 'updatedAt'> = saved ?? { folderId: item.id, driveId, path, link: listingUrl(ref), listing: nextListing(db), isListing: true };
  checkpoint.path = path; // It may have been renamed.
  // The folder may be renamed while its pages come: its items are inside under any path it had meanwhile.
  const paths = [path];
  async function followRename(page: ChangePage): Promise<void> {
    if (!page.changes.some((change) => !change.deleted && isOutside(change.item, paths))) return;
    try {
      const { item: current } = await locate(client, `id:${item.id}`);
      if (current.path !== null && !paths.includes(current.path)) paths.push(checkpoint.path = current.path);
    } catch (error) {
      if (errorStatus(error) !== 404) throw error; // Deleted meanwhile: the next sync settles it.
    }
  }
  let items = 0;
  let restarted = false;

  for (;;) {
    try {
      for await (const page of listChanges(client, checkpoint.link)) {
        await followRename(page);
        const applied = applyPage(db, checkpoint, page, paths, listingUrl(ref), now());
        checkpoint = applied.checkpoint;
        items += page.changes.length;
        report(applied.events);
        if (items > 0) log(`Sync ${path}: ${items} ${items === 1 ? 'item' : 'items'}`);
        emit?.({ type: 'sync.progress', data: { phase: 'items', folder: path, items } });
        if (applied.isRestarted) break;
        if (page.isLast) result.isComplete = true;
        else if (signal?.aborted) return item.id;
      }
      if (!result.isComplete) continue;
      emit?.({ type: 'sync.progress', data: { phase: 'done', folder: path, items } });
      return item.id;
    } catch (error) {
      if (!needsNewListing(error) || restarted) throw error;
      restarted = true;
      log(`OneDrive no longer has the changes since the last sync; listing ${path} again.`);
      checkpoint = { ...checkpoint, link: listingUrl(ref), listing: nextListing(db), isListing: true };
    }
  }
}

const EVENT_COUNTS = { 'item.created': 'created', 'item.updated': 'updated', 'item.deleted': 'deleted' } as const;
type ItemEvent = Extract<SyncEvent, { type: ItemEventType }>;

/**
 * Folders synced before under this name (or id) that are not the one there now: they were renamed, so they
 * get their new path, or deleted, so what they held is marked deleted and they are no longer synced.
 */
async function settleReplacedFolders(db: DatabaseSync, client: OneDriveClient, target: string, currentId: string | null, at: Date): Promise<ItemEvent[]> {
  const key = pathKey(target.startsWith('id:') ? target : `/${pathSegments(target).join('/')}`);
  const events: ItemEvent[] = [];
  for (const checkpoint of listCheckpoints(db)) {
    const isNamed = `id:${checkpoint.folderId}` === target || pathKey(checkpoint.path) === key;
    if (!isNamed || checkpoint.folderId === currentId) continue;
    try {
      const { item } = await locate(client, `id:${checkpoint.folderId}`);
      if (item.path !== null) transaction(db, () => upsertCheckpointInTransaction(db, { ...checkpoint, path: item.path! }));
    } catch (error) {
      if (errorStatus(error) !== 404) throw error;
      const removed: string[] = [];
      const remove = (id: string) => { markDeletedInTransaction(db, id, at.toISOString()); removed.push(id); };
      transaction(db, () => {
        if (getItem(db, checkpoint.folderId)?.deletedAt === null) remove(checkpoint.folderId);
        findOrphans(db).forEach(remove);
      });
      events.push(...removed.map((id): ItemEvent => ({ type: 'item.deleted', data: getItem(db, id)! })));
      transaction(db, () => deleteCheckpointInTransaction(db, checkpoint.folderId));
    }
  }
  return events;
}

/** After the first listing, the feed of a folder also brings the folders above it and changes elsewhere in the drive. */
function isOutside({ path }: DriveItem, folders: string[]): boolean {
  return path !== null && !folders.some((folder) => pathKey(`${path}/`).startsWith(pathKey(folder === '/' ? '/' : `${folder}/`)));
}

/** Stores one page and the point to continue from in the same transaction, so a crash loses or repeats nothing. */
function applyPage(db: DatabaseSync, checkpoint: Omit<Checkpoint, 'updatedAt'>, page: ChangePage, paths: string[], listingLink: string, at: Date): { checkpoint: Omit<Checkpoint, 'updatedAt'>; events: ItemEvent[]; isRestarted: boolean } {
  const time = at.toISOString();
  const changed = new Map<string, ItemEventType>();
  let next = { ...checkpoint, link: page.link, isListing: checkpoint.isListing && !page.isLast };
  // A folder that comes from elsewhere in the drive may arrive without what is in it: only a listing brings that.
  const canArrive = !checkpoint.isListing && checkpoint.path !== '/';
  const created: string[] = [];
  let isRestarted = false;

  function remove(id: string): void {
    const before = getItem(db, id);
    if (!before || before.deletedAt !== null) return;
    markDeletedInTransaction(db, id, time);
    changed.set(id, 'item.deleted');
  }

  // An item seen now is newer than every listing started so far, whichever folder is being synced.
  const listing = Math.max(checkpoint.listing, nextListing(db) - 1);
  const deletedHere = new Set(page.changes.flatMap((change) => (change.deleted ? [change.id] : [])));

  transaction(db, () => {
    for (const change of page.changes) {
      if (change.deleted || isOutside(change.item, paths)) {
        // Moved out, or never here; another synced folder may hold it now.
        const id = change.deleted ? change.id : change.item.id;
        if (mayBeInside(db, id, checkpoint.folderId)) remove(id);
        continue;
      }
      const before = getItem(db, change.item.id);
      const event = classifyItemChange(before, change.item);
      if (canArrive && change.item.kind === 'folder' && !change.item.remote) {
        if (!before) created.push(change.item.id);
        else if (before.deletedAt !== null || !isInside(db, before.id, checkpoint.folderId)) isRestarted = true;
      }
      if (before?.deletedAt && !checkpoint.isListing && !isRestarted && change.item.childCount !== 0) {
        for (const id of findDeletedWith(db, before)) {
          if (deletedHere.has(id)) continue;
          markRestoredInTransaction(db, id);
          changed.set(id, 'item.created');
        }
      }
      upsertItemInTransaction(db, change.item, listing);
      // The same item may repeat in a page: created then updated is still news of a creation.
      if (event && changed.get(change.item.id) !== 'item.created') changed.set(change.item.id, event);
    }
    if (page.isLast) {
      if (checkpoint.isListing) findUnlisted(db, checkpoint.folderId, checkpoint.listing).forEach(remove);
      if (checkpoint.path === '/') {
        // The whole drive is known now, so a folder synced on its own that is not in it is gone, even if its parent was never seen.
        for (const id of findDetachedFolders(db, checkpoint.folderId, checkpoint.isListing ? checkpoint.listing : null)) {
          remove(id);
          deleteCheckpointInTransaction(db, id);
        }
      }
      findOrphans(db).forEach(remove);
    }
    isRestarted ||= created.some((id) => lacksChildren(db, id));
    if (isRestarted) next = { ...checkpoint, link: listingLink, listing: nextListing(db), isListing: true };
    upsertCheckpointInTransaction(db, { ...next, updatedAt: time });
  });
  return { checkpoint: next, events: [...changed].map(([id, type]) => ({ type, data: getItem(db, id)! })), isRestarted };
}

/** A new login under the same account name must not mix two people's files in one database. */
function requireSameDrive(db: DatabaseSync, driveId: string): void {
  const other = listCheckpoints(db).find((checkpoint) => checkpoint.driveId !== null && !isSameDrive(checkpoint.driveId, driveId));
  if (other) throw new CliError('usage', 'The local data belongs to another OneDrive. Use a different --account for this login.');
}

export function emitSyncError(emit: SyncOptions['emit'], error: unknown, fatal: boolean): void {
  const known = error instanceof CliError;
  emit?.({ type: 'sync.error', data: { code: known ? error.code : 'internal', message: known ? error.message : 'An unexpected error occurred.', fatal } });
}

function retryAfterMs(error: unknown): number {
  const seconds = error instanceof CliError ? (error.details as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds : 0;
  return typeof seconds === 'number' && Number.isFinite(seconds) ? seconds * 1000 : 0;
}
