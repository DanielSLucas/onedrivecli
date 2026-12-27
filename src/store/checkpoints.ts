import type { DatabaseSync } from 'node:sqlite';
import type { Checkpoint } from '../models.ts';

export function getCheckpoint(db: DatabaseSync, folderId: string): Checkpoint | null {
  const row = db.prepare('SELECT * FROM checkpoints WHERE folder_id = ?').get(folderId);
  return row ? toCheckpoint(row) : null;
}

export function listCheckpoints(db: DatabaseSync): Checkpoint[] {
  return db.prepare('SELECT * FROM checkpoints ORDER BY path').all().map(toCheckpoint);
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
