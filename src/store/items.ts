import type { DatabaseSync } from 'node:sqlite';
import type { DriveItem, ItemKind, StoredItem } from '../models.ts';

export function getItem(db: DatabaseSync, id: string): StoredItem | null {
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  return row ? toStoredItem(row, itemPath(db, id)) : null;
}

/** Caller owns the surrounding transaction. An item that was deleted comes back. */
export function upsertItemInTransaction(db: DatabaseSync, item: DriveItem, listing: number): void {
  const { path: _path, ref: _ref, remote, isShared, ...fields } = item;
  db.prepare(`
    INSERT INTO items (id, drive_id, parent_id, name, kind, size, mime_type, quick_xor_hash, child_count, created_at, modified_at, web_url, e_tag, is_shared, remote_drive_id, remote_id, deleted_at, listing)
    VALUES (:id, :driveId, :parentId, :name, :kind, :size, :mimeType, :quickXorHash, :childCount, :createdAt, :modifiedAt, :webUrl, :eTag, :isShared, :remoteDriveId, :remoteId, NULL, :listing)
    ON CONFLICT (id) DO UPDATE SET
      drive_id = excluded.drive_id, parent_id = excluded.parent_id, name = excluded.name, kind = excluded.kind, size = excluded.size,
      mime_type = excluded.mime_type, quick_xor_hash = excluded.quick_xor_hash, child_count = excluded.child_count, created_at = excluded.created_at, modified_at = excluded.modified_at,
      web_url = excluded.web_url, e_tag = excluded.e_tag, is_shared = excluded.is_shared, remote_drive_id = excluded.remote_drive_id,
      remote_id = excluded.remote_id, deleted_at = NULL, listing = max(listing, excluded.listing)
  `).run({ ...fields, isShared: Number(isShared), remoteDriveId: remote?.driveId ?? null, remoteId: remote?.id ?? null, listing });
}

/** Caller owns the surrounding transaction. */
export function markDeletedInTransaction(db: DatabaseSync, id: string, deletedAt: string): void {
  db.prepare('UPDATE items SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(deletedAt, id);
}

/** Live items under a folder (and the folder) that neither its last full listing nor a later one returned. */
export function findUnlisted(db: DatabaseSync, folderId: string, listing: number): string[] {
  return ids(db.prepare(`
    WITH RECURSIVE inside (id) AS (
      SELECT :folderId
      UNION
      SELECT items.id FROM items JOIN inside ON items.parent_id = inside.id
    )
    SELECT items.id FROM items JOIN inside USING (id) WHERE deleted_at IS NULL AND listing < :listing
  `).all({ folderId, listing }));
}

/** Live items inside a deleted folder: the feed may report only the folder. */
export function findOrphans(db: DatabaseSync): string[] {
  return ids(db.prepare(`
    WITH RECURSIVE gone (id) AS (
      SELECT id FROM items WHERE deleted_at IS NOT NULL
      UNION
      SELECT items.id FROM items JOIN gone ON items.parent_id = gone.id
    )
    SELECT items.id FROM items JOIN gone USING (id) WHERE deleted_at IS NULL
  `).all());
}

/** Files by modification time, newest first. */
export function recentFiles(db: DatabaseSync, limit: number): StoredItem[] {
  return db.prepare(`SELECT * FROM items WHERE deleted_at IS NULL AND kind = 'file' ORDER BY modified_at DESC, id LIMIT ?`)
    .all(limit).map((row) => toStoredItem(row, itemPath(db, row.id as string)));
}

/**
 * Items whose name has every word of `query` (or starts one with it), ignoring case and accents, best match first.
 * User input is always quoted. `folderId` keeps only what is inside that folder.
 */
export function searchItems(db: DatabaseSync, query: string, { limit, folderId }: { limit: number; folderId?: string }): StoredItem[] {
  // Terms are split like the index splits names, so `report_2026.pdf` finds itself.
  const terms = query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (terms.length === 0) return [];
  return db.prepare(`
    WITH RECURSIVE inside (id) AS (
      SELECT id FROM items WHERE parent_id = :folderId
      UNION
      SELECT items.id FROM items JOIN inside ON items.parent_id = inside.id
    )
    SELECT items.* FROM items_fts JOIN items ON items.row_id = items_fts.rowid
    WHERE items_fts MATCH :match AND deleted_at IS NULL AND (:folderId IS NULL OR items.id IN inside)
    ORDER BY rank, name LIMIT :limit
  `).all({ match: terms.map((term) => `"${term}"*`).join(' AND '), folderId: folderId ?? null, limit })
    .map((row) => toStoredItem(row, itemPath(db, row.id as string)));
}

/** Built from the parents, because renaming a folder does not touch the items in it. Null when a parent is unknown. */
export function itemPath(db: DatabaseSync, id: string): string | null {
  const chain = ancestry(db, id);
  const top = chain.at(-1);
  if (!top) return null;
  // Only the root has no parent; a folder synced on its own knows its path.
  const base = top.parentId === null ? '/' : top.syncedPath;
  if (base === null) return null;
  const names = chain.slice(0, -1).reverse().map(({ name }) => name);
  return names.length === 0 ? base : `${base === '/' ? '' : base}/${names.join('/')}`;
}

/** False when the item is known to be somewhere else, for example after a move seen by the sync of another folder. */
export function mayBeInside(db: DatabaseSync, id: string, folderId: string): boolean {
  const chain = ancestry(db, id);
  if (chain.some((item) => item.id === folderId)) return true;
  // Under the root, or under another synced folder: it moved there.
  return chain.at(-1)?.parentId !== null && !chain.some((item) => item.syncedPath !== null);
}

/** What was deleted along with a folder. When the folder comes back, the feed may report only the folder. */
export function findDeletedWith(db: DatabaseSync, folder: StoredItem): string[] {
  return ids(db.prepare(`
    WITH RECURSIVE inside (id) AS (
      SELECT id FROM items WHERE parent_id = :id AND deleted_at = :deletedAt
      UNION
      SELECT items.id FROM items JOIN inside ON items.parent_id = inside.id WHERE deleted_at = :deletedAt
    )
    SELECT id FROM inside
  `).all({ id: folder.id, deletedAt: folder.deletedAt }));
}

/** Caller owns the surrounding transaction. */
export function markRestoredInTransaction(db: DatabaseSync, id: string): void {
  db.prepare('UPDATE items SET deleted_at = NULL WHERE id = ?').run(id);
}

/** The live folder at a path, ignoring case; null when it is not in the store. */
export function findFolder(db: DatabaseSync, path: string): string | null {
  const key = pathKey(path);
  const name = key.slice(key.lastIndexOf('/') + 1);
  for (const row of db.prepare(`SELECT id, name, parent_id FROM items WHERE kind = 'folder' AND deleted_at IS NULL`).iterate()) {
    // The stored name of the root is not the last part of its path.
    if (row.parent_id !== null && pathKey(row.name as string) !== name) continue;
    if (pathKey(itemPath(db, row.id as string) ?? '') === key) return row.id as string;
  }
  return null;
}

/** For comparing paths and names like OneDrive does: without case, and with accents in one form. */
export function pathKey(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** The item and its known parents, going up. */
function ancestry(db: DatabaseSync, id: string): { id: string; name: string; parentId: string | null; syncedPath: string | null }[] {
  return db.prepare(`
    WITH RECURSIVE up (id, depth) AS (
      SELECT :id, 0
      UNION ALL
      SELECT items.parent_id, depth + 1 FROM items JOIN up USING (id) WHERE items.parent_id IS NOT NULL AND depth < 1000
    )
    SELECT items.id, items.name, items.parent_id AS parentId, checkpoints.path AS syncedPath
    FROM up JOIN items USING (id) LEFT JOIN checkpoints ON checkpoints.folder_id = items.id
    ORDER BY depth
  `).all({ id }) as ReturnType<typeof ancestry>;
}

function ids(rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => row.id as string);
}

function toStoredItem(row: Record<string, unknown>, path: string | null): StoredItem {
  return {
    id: row.id as string,
    ref: `id:${row.id as string}`,
    driveId: row.drive_id as string | null,
    parentId: row.parent_id as string | null,
    name: row.name as string,
    path,
    kind: row.kind as ItemKind,
    size: row.size as number | null,
    mimeType: row.mime_type as string | null,
    quickXorHash: row.quick_xor_hash as string | null,
    childCount: row.child_count as number | null,
    createdAt: row.created_at as string | null,
    modifiedAt: row.modified_at as string | null,
    webUrl: row.web_url as string | null,
    eTag: row.e_tag as string | null,
    isShared: row.is_shared === 1,
    remote: row.remote_id ? { driveId: row.remote_drive_id as string, id: row.remote_id as string } : null,
    deletedAt: row.deleted_at as string | null,
  };
}
