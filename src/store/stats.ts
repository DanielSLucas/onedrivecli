import type { DatabaseSync } from 'node:sqlite';

export interface StoreStats {
  files: number;
  folders: number;
  /** Total size of the files, in bytes. */
  size: number;
  deleted: number;
  newestModifiedAt: string | null;
}

export function storeStats(db: DatabaseSync): StoreStats {
  return { ...db.prepare(`
    SELECT
      count(*) FILTER (WHERE deleted_at IS NULL AND kind <> 'folder') AS files,
      count(*) FILTER (WHERE deleted_at IS NULL AND kind = 'folder') AS folders,
      coalesce(sum(size) FILTER (WHERE deleted_at IS NULL AND kind <> 'folder'), 0) AS size,
      count(*) FILTER (WHERE deleted_at IS NOT NULL) AS deleted,
      max(modified_at) FILTER (WHERE deleted_at IS NULL AND kind <> 'folder') AS newestModifiedAt
    FROM items
  `).get() } as unknown as StoreStats;
}
