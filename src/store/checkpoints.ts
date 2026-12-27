import type { DatabaseSync } from 'node:sqlite';
import type { Checkpoint } from '../models.ts';

export function getCheckpoint(db: DatabaseSync, folderId: string): Checkpoint | null {
  const row = db.prepare('SELECT * FROM checkpoints WHERE folder_id = ?').get(folderId);
  return row ? toCheckpoint(row) : null;
}

export function listCheckpoints(db: DatabaseSync): Checkpoint[] {
  return db.prepare('SELECT * FROM checkpoints ORDER BY path').all().map(toCheckpoint);
}

export interface Coverage {
  /** Whether one of the syncs that cover the item listed everything at least once. */
  isComplete: boolean;
  /** When the store was last brought up to date there; null when no sync covers the item. */
  syncedAt: string | null;
}

/** What the syncs of the item's folder, or of those above, say about it. */
export function coverageOf(db: DatabaseSync, itemId: string): Coverage {
  const row = db.prepare(`
    WITH RECURSIVE up (id) AS (
      SELECT :itemId
      UNION
      SELECT items.parent_id FROM items JOIN up USING (id) WHERE items.parent_id IS NOT NULL
    )
    SELECT is_listing, updated_at FROM checkpoints JOIN up ON up.id = checkpoints.folder_id ORDER BY is_listing, updated_at DESC LIMIT 1
  `).get({ itemId });
  return { isComplete: row?.is_listing === 0, syncedAt: (row?.updated_at as string | undefined) ?? null };
}

/** The same for the whole drive: without a sync of it, the store has only some folders, as old as the oldest. */
export function driveCoverage(db: DatabaseSync): Coverage {
  const checkpoints = listCheckpoints(db);
  const whole = checkpoints.find(({ path }) => path === '/');
  if (whole) return { isComplete: !whole.isListing, syncedAt: whole.updatedAt };
  return { isComplete: false, syncedAt: checkpoints.map(({ updatedAt }) => updatedAt).sort()[0] ?? null };
}

/** Caller owns the surrounding transaction. */
export function deleteCheckpointInTransaction(db: DatabaseSync, folderId: string): void {
  db.prepare('DELETE FROM checkpoints WHERE folder_id = ?').run(folderId);
}

/** Listings are numbered across folders, so that overlapping ones can tell which saw an item last. */
export function nextListing(db: DatabaseSync): number {
  return db.prepare('SELECT coalesce(max(listing), 0) + 1 AS next FROM checkpoints').get()!.next as number;
}

/** Caller owns the surrounding transaction. */
export function upsertCheckpointInTransaction(db: DatabaseSync, checkpoint: Checkpoint): void {
  db.prepare(`
    INSERT INTO checkpoints (folder_id, drive_id, path, link, listing, is_listing, updated_at)
    VALUES (:folderId, :driveId, :path, :link, :listing, :isListing, :updatedAt)
    ON CONFLICT (folder_id) DO UPDATE SET
      drive_id = excluded.drive_id, path = excluded.path, link = excluded.link,
      listing = excluded.listing, is_listing = excluded.is_listing, updated_at = excluded.updated_at
  `).run({ ...checkpoint, isListing: Number(checkpoint.isListing) });
}

function toCheckpoint(row: Record<string, unknown>): Checkpoint {
  return {
    folderId: row.folder_id as string,
    driveId: row.drive_id as string | null,
    path: row.path as string,
    link: row.link as string,
    listing: row.listing as number,
    isListing: row.is_listing === 1,
    updatedAt: row.updated_at as string,
  };
}
