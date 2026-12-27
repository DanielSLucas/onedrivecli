import { randomUUID } from 'node:crypto';
import { CliError } from '../errors.ts';
import { errorStatus, type OneDriveClient, type RequestOptions } from './client.ts';
import { webUrl } from './site.ts';

type Bytes = Uint8Array<ArrayBuffer>;

/** A large file being sent in pieces to its final path. OneDrive drops it 15 minutes after the last piece. */
export interface PartialUpload {
  site: string;
  /** Server path of the file. */
  path: string;
  uploadId: string;
  /** True when this upload created the file: it stays there, empty, until the upload finishes. */
  isNew: boolean;
}

/** `unique` lets OneDrive choose another name when this one is taken; `replace` keeps the old content as a version. */
export type NameChoice = 'fail' | 'unique' | 'replace';

/** Sends a whole small file and returns the name it got. */
export async function sendFile(client: OneDriveClient, site: string, folder: string, name: string, data: Bytes, choice: NameChoice, options: RequestOptions): Promise<string> {
  const flag = choice === 'unique' ? 'EnsureUniqueFileName' : 'Overwrite';
  const url = webUrl(site, `GetFolderByServerRelativePath(DecodedUrl=@a1)/Files/AddUsingPath(DecodedUrl=@a2,${flag}=@a3)`, [folder, name, choice !== 'fail'], '$select=Name');
  return nameOf(await client.json(url, { ...options, method: 'POST', data }));
}

/** Creates the file, empty, and opens an upload for it. */
export async function startNewFile(client: OneDriveClient, site: string, folder: string, name: string, unique: boolean): Promise<PartialUpload> {
  const uploadId = randomUUID();
  const stub = unique ? 'AddStubUsingPath(DecodedUrl=@a2,EnsureUniqueFileName=true)' : 'AddStubUsingPath(DecodedUrl=@a2)';
  const url = webUrl(site, `GetFolderByServerRelativePath(DecodedUrl=@a1)/Files/${stub}/StartUploadFile(uploadId=guid'${uploadId}')`, [folder, name]);
  const upload = { site, path: `${folder}/${name}`, uploadId, isNew: true };
  try {
    return { ...upload, path: `${folder}/${nameOf(await client.json(url, { method: 'POST', data: new Uint8Array(0) }))}` };
  } catch (error) {
    // The file may be there although the answer was lost; only this upload knows its id.
    const isOpen = !unique && errorCode(error) === 'remote' && (await uploadedBytes(client, upload).catch(() => null)) !== null;
    if (isOpen) return upload;
    throw error;
  }
}

/** Opens an upload that replaces the content of a file; the old content stays until the upload finishes. */
export async function startReplacing(client: OneDriveClient, site: string, path: string, isNew = false): Promise<PartialUpload> {
  const upload = { site, path, uploadId: randomUUID(), isNew };
  await client.request(uploadUrl(upload, 'StartUpload'), { method: 'POST', data: new Uint8Array(0) });
  return upload;
}

/** Sends the piece at `offset`. OneDrive does not check the offset, so the caller must be sure of it. */
export async function sendPiece(client: OneDriveClient, upload: PartialUpload, offset: number, data: Bytes, isLast: boolean, options: RequestOptions): Promise<void> {
  await client.request(uploadUrl(upload, isLast ? 'FinishUpload' : 'ContinueUpload', `,fileOffset=${offset}`), { ...options, method: 'POST', data });
}

/** How many bytes OneDrive has; null when it no longer has the upload. */
export async function uploadedBytes(client: OneDriveClient, upload: PartialUpload): Promise<{ offset: number; expiresAt: string | null } | null> {
  try {
    const status = await client.json<{ ExpectedContentRange?: string; ExpirationDateTime?: string } | null>(uploadUrl(upload, 'GetUploadStatus'));
    const offset = Number.parseInt(status?.ExpectedContentRange ?? '', 10);
    if (!Number.isSafeInteger(offset)) throw new CliError('remote', 'OneDrive did not say how much of the file it has.');
    return { offset, expiresAt: status?.ExpirationDateTime ?? null };
  } catch (error) {
    if (isUploadLost(error)) return null;
    throw error;
  }
}

/** Drops an upload, along with the empty file it created; false when OneDrive had already forgotten it. */
export async function dropUpload(client: OneDriveClient, upload: PartialUpload): Promise<boolean> {
  try {
    await client.request(uploadUrl(upload, 'CancelUpload'), { method: 'POST' });
    return true;
  } catch (error) {
    if (isUploadLost(error)) return false;
    throw error;
  }
}

/** The file is gone, or OneDrive forgot the upload. */
export function isUploadLost(error: unknown): boolean {
  const code = error instanceof CliError ? (error.details as { code?: unknown } | null)?.code : null;
  return errorStatus(error) === 404 || (typeof code === 'string' && code.includes('SessionNotFound'));
}

function errorCode(error: unknown): string | null {
  return error instanceof CliError ? error.code : null;
}

function uploadUrl({ site, path, uploadId }: PartialUpload, method: string, extra = ''): string {
  return webUrl(site, `GetFileByServerRelativePath(DecodedUrl=@a1)/${method}(uploadId=guid'${uploadId}'${extra})`, [path]);
}

function nameOf(file: { Name?: string } | null): string {
  if (typeof file?.Name !== 'string') throw new CliError('remote', 'OneDrive did not confirm the new file.');
  return file.Name;
}
