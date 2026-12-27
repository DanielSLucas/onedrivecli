import { CliError } from '../errors.ts';
import type { FileVersion } from '../models.ts';
import type { GraphClient } from './client.ts';
import { refUrl, type ItemRef } from './items.ts';

interface RawVersion {
  id?: string;
  size?: number;
  lastModifiedDateTime?: string;
  lastModifiedBy?: { user?: { displayName?: string } };
}

/** Versions of a file, newest first; the first one is the current content. */
export async function listVersions(client: GraphClient, item: ItemRef): Promise<FileVersion[]> {
  const versions: FileVersion[] = [];
  for await (const page of client.pages<RawVersion>(`${refUrl(item)}/versions`)) {
    for (const raw of page.items) {
      versions.push({
        id: raw.id ?? '',
        size: raw.size ?? null,
        modifiedAt: raw.lastModifiedDateTime ? new Date(raw.lastModifiedDateTime).toISOString() : null,
        modifiedBy: raw.lastModifiedBy?.user?.displayName ?? null,
        isCurrent: versions.length === 0,
      });
    }
  }
  return versions;
}

export async function findVersion(client: GraphClient, item: ItemRef, id: string): Promise<FileVersion> {
  const version = (await listVersions(client, item)).find((candidate) => candidate.id === id);
  if (!version) throw new CliError('not_found', `The file has no version "${id}"; see "onedrivecli versions list".`);
  return version;
}

/** Graph only serves old versions by id; the current one is the file itself. */
export function versionContentUrl(item: ItemRef, version: FileVersion): string {
  return version.isCurrent ? `${refUrl(item)}/content` : `${refUrl(item)}/versions/${encodeURIComponent(version.id)}/content`;
}

/** Makes an old version current; the content it replaces stays as a version. */
export async function restoreVersion(client: GraphClient, item: ItemRef, version: FileVersion): Promise<void> {
  if (version.isCurrent) throw new CliError('usage', 'That is already the current version.');
  await client.request(`${refUrl(item)}/versions/${encodeURIComponent(version.id)}/restoreVersion`, { method: 'POST' });
}
