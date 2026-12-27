import type { DriveItem } from '../../src/models.ts';

/** An invented file in the root folder. */
export function anItem(overrides: Partial<DriveItem> = {}): DriveItem {
  const id = overrides.id ?? 'item-1';
  return {
    id, ref: `id:${id}`, driveId: 'drive-1', parentId: 'ROOT', name: 'report.txt', path: null, kind: 'file', size: 10, mimeType: 'text/plain', quickXorHash: null, childCount: null,
    createdAt: '2026-01-01T10:00:00.000Z', modifiedAt: '2026-01-01T10:00:00.000Z', webUrl: null, eTag: null, isShared: false, remote: null, ...overrides,
  };
}

export const aFolder = (overrides: Partial<DriveItem> = {}) => anItem({ kind: 'folder', size: null, mimeType: null, ...overrides });
export const theRoot = () => aFolder({ id: 'ROOT', name: 'root', parentId: null });
