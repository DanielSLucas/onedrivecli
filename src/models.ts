/** The signed-in account and its OneDrive. */
export interface Account {
  name: string;
  userId: string | null;
  displayName: string | null;
  driveId: string;
  /** `personal` for a Microsoft account's OneDrive. */
  driveType: string | null;
}

export interface DriveQuota {
  total: number | null;
  used: number | null;
  remaining: number | null;
  /** Bytes in the recycle bin. */
  deleted: number | null;
  /** `normal`, `nearing`, `critical` or `exceeded`. */
  state: string | null;
}

export interface Drive {
  id: string;
  type: string | null;
  ownerId: string | null;
  ownerName: string | null;
  webUrl: string | null;
  quota: DriveQuota;
}

/** `package` is a folder-like item OneDrive shows as one file, e.g. a OneNote notebook. */
export type ItemKind = 'file' | 'folder' | 'package';

export interface DriveItem {
  id: string;
  driveId: string | null;
  parentId: string | null;
  name: string;
  /** Absolute path in its drive (`/Documents/report.pdf`); null when OneDrive does not say. */
  path: string | null;
  kind: ItemKind;
  size: number | null;
  mimeType: string | null;
  childCount: number | null;
  createdAt: string | null;
  modifiedAt: string | null;
  webUrl: string | null;
  eTag: string | null;
  isShared: boolean;
  /** Set on an item that lives in someone else's drive: where it really is. */
  remote: { driveId: string; id: string } | null;
}
