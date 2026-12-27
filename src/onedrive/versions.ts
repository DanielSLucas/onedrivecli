import { CliError } from '../errors.ts';
import type { FileVersion } from '../models.ts';
import type { OneDriveClient } from './client.ts';
import { refUrl, type ItemRef } from './items.ts';
import { siteItem, webUrl } from './site.ts';

interface RawVersion {
  VersionLabel?: string;
  Created?: string;
  IsCurrentVersion?: boolean;
  CreatedBy?: { Title?: string } | null;
  /** Null for the current version. */
  FileVersion?: { Length?: string | number } | null;
  /** Size of the current content, whatever the version. */
  SMTotalFileStreamSize?: string | number;
}

const FIELDS = '$select=VersionLabel,Created,CreatedBy/Title,FileVersion/Length,SMTotalFileStreamSize,IsCurrentVersion&$expand=CreatedBy,FileVersion&$top=5000';

/** Versions of a file, newest first; the first one is the current content. */
export async function listVersions(client: OneDriveClient, item: ItemRef): Promise<FileVersion[]> {
  const { site, path } = await siteItem(client, item);
  const response = await client.json<{ value?: RawVersion[] } | null>(webUrl(site, 'GetListItemUsingPath(DecodedUrl=@a1)/versions', [path], FIELDS));
  return (response?.value ?? []).map((raw) => {
    const isCurrent = raw.IsCurrentVersion === true;
    const size = isCurrent ? raw.SMTotalFileStreamSize : raw.FileVersion?.Length;
    return {
      id: raw.VersionLabel ?? '',
      size: size === undefined ? null : Number(size),
      modifiedAt: raw.Created ? new Date(raw.Created).toISOString() : null,
      modifiedBy: raw.CreatedBy?.Title ?? null,
      isCurrent,
    };
  });
}

export async function findVersion(client: OneDriveClient, item: ItemRef, id: string): Promise<FileVersion> {
  const version = (await listVersions(client, item)).find((candidate) => candidate.id === id);
  if (!version) throw new CliError('not_found', `The file has no version "${id}"; see "onedrivecli versions list".`);
  return version;
}

/** OneDrive only serves old versions by id; the current one is the file itself. */
export function versionContentUrl(item: ItemRef, version: FileVersion): string {
  return version.isCurrent ? `${refUrl(item)}/content` : `${refUrl(item)}/versions/${encodeURIComponent(version.id)}/content`;
}

/** Makes an old version current; the content it replaces stays as a version. */
export async function restoreVersion(client: OneDriveClient, item: ItemRef, version: FileVersion): Promise<void> {
  if (version.isCurrent) throw new CliError('usage', 'That is already the current version.');
  const { site, path } = await siteItem(client, item);
  await client.request(webUrl(site, 'GetFileByServerRelativePath(DecodedUrl=@a1)/versions/RestoreByLabel(versionLabel=@a2)', [path, version.id]), { method: 'POST' });
}
