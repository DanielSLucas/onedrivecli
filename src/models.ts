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
  /** What other commands accept as this item: `id:ITEM`, or `id:DRIVE/ITEM` in another drive. */
  ref: string;
  driveId: string | null;
  parentId: string | null;
  name: string;
  /** Absolute path in its drive (`/Documents/report.pdf`); null when OneDrive does not say. */
  path: string | null;
  kind: ItemKind;
  size: number | null;
  mimeType: string | null;
  /** Content hash OneDrive computes for files, in base64; null when it gives none. */
  quickXorHash: string | null;
  childCount: number | null;
  createdAt: string | null;
  modifiedAt: string | null;
  webUrl: string | null;
  eTag: string | null;
  isShared: boolean;
  /** Set on an item that lives in someone else's drive: where it really is. */
  remote: { driveId: string; id: string } | null;
}

export interface Permission {
  id: string;
  /** `read`, `write` or `owner`. */
  roles: string[];
  /** Set when the permission is a sharing link. */
  link: { type: string | null; scope: string | null; webUrl: string | null } | null;
  /** People it was given to. */
  grantedTo: { name: string | null; email: string | null }[];
  hasPassword: boolean;
  expiresAt: string | null;
  /** True when it comes from a parent folder; change it there. */
  isInherited: boolean;
  /** Why an invitation could not be delivered; null when nothing failed. */
  error: string | null;
}

export interface FileVersion {
  id: string;
  size: number | null;
  modifiedAt: string | null;
  modifiedBy: string | null;
  isCurrent: boolean;
}

/** An item in the local store. `path` is null while its parent folders are not synced. */
export interface StoredItem extends DriveItem {
  deletedAt: string | null;
}

/** Progress of one synced folder. */
export interface Checkpoint {
  folderId: string;
  driveId: string | null;
  path: string;
  link: string;
  /** Number of the last full listing. */
  listing: number;
  /** True until that listing reaches its last page. */
  isListing: boolean;
  updatedAt: string;
}
