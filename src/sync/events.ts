import type { ErrorCode } from '../errors.ts';
import type { DriveItem, StoredItem } from '../models.ts';

// `--events` contract, documented in docs/events.md. Adding fields or event types is not breaking;
// renaming, removing or changing the meaning of a field is, and bumps `v` in cli/output.ts eventLine.

export interface SyncProgressData {
  /** `items`: one page was applied; `done`: a pass finished. */
  phase: 'items' | 'done';
  /** Path of the synced folder. */
  folder: string;
  /** Items handled so far in this pass. */
  items: number;
}

export interface SyncErrorData {
  code: ErrorCode;
  message: string;
  /** True when the sync stops after this event; false when it retries and goes on. */
  fatal: boolean;
}

export type SyncEvent =
  | { type: 'item.created'; data: StoredItem }
  | { type: 'item.updated'; data: StoredItem }
  | { type: 'item.deleted'; data: StoredItem }
  | { type: 'sync.progress'; data: SyncProgressData }
  | { type: 'sync.error'; data: SyncErrorData };

export type ItemEventType = 'item.created' | 'item.updated' | 'item.deleted';

/** Every change inside a folder also changes these fields of the folder; alone they are not news. */
const FOLDER_NOISE: ReadonlySet<string> = new Set(['size', 'childCount', 'eTag', 'modifiedAt']);

/** Which event, if any, storing `after` produces, given the stored item `before` (null if absent). */
export function classifyItemChange(before: StoredItem | null, after: DriveItem): ItemEventType | null {
  if (before === null || before.deletedAt !== null) return 'item.created';
  const changed = (Object.keys(after) as (keyof DriveItem)[]).some((key) =>
    // The feed carries no paths; a move shows in parentId.
    key !== 'path' && !(after.kind === 'folder' && FOLDER_NOISE.has(key)) && JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  return changed ? 'item.updated' : null;
}
