import { open, stat, type FileHandle } from 'node:fs/promises';
import { CliError } from '../errors.ts';
import { deleteItem, type Destination } from '../onedrive/changes.ts';
import { errorStatus, type OneDriveClient } from '../onedrive/client.ts';
import { childOf } from '../onedrive/items.ts';
import { siteItem } from '../onedrive/site.ts';
import { dropUpload, isUploadLost, sendFile, sendPiece, startNewFile, startReplacing, uploadedBytes, type PartialUpload } from '../onedrive/uploads.ts';
import type { DriveItem } from '../models.ts';
import { localError } from '../runtime/local-files.ts';
import { hashFile } from './hash.ts';
import { sessionId, type ConflictChoice, type SessionStore, type UploadSession } from './sessions.ts';

/** Files up to this size go in one request; larger ones go in pieces and can be resumed. */
export const SIMPLE_LIMIT = 4 * 1024 * 1024;
const PIECE = 10 * 1024 * 1024;
const PIECE_TIMEOUT_MS = 5 * 60_000;
/** Failed attempts in a row at the same piece before giving up; the session stays saved. */
const MAX_ATTEMPTS = 5;
/** Times one command starts over because OneDrive lost the session. */
const MAX_RESTARTS = 2;
/** OneDrive forgets an upload this long after its last piece. */
const SESSION_LIFETIME_MS = 15 * 60_000;

export interface UploadDeps {
  client: OneDriveClient;
  sessions: SessionStore;
  now: () => Date;
  /** Bytes OneDrive has so far, after each piece. */
  onProgress: (uploaded: number, total: number, resumed: boolean) => void;
  pieceSize?: number;
}

/** Uploads a local file. A large upload that was interrupted resumes when called again with the same arguments. */
export async function uploadFile(deps: UploadDeps, localPath: string, destination: Destination, conflict: ConflictChoice): Promise<DriveItem> {
  const file = await openLocal(localPath);
  try {
    const { size, mtimeMs } = await file.stat();
    const item = await send(size, mtimeMs);
    await assertUnchanged(file, { localPath, size, modifiedMs: mtimeMs });
    return item;
  } finally {
    await file.close();
  }

  async function send(size: number, mtimeMs: number): Promise<DriveItem> {
    if (size <= SIMPLE_LIMIT) {
      const { folder, name } = destination;
      const { site, path } = await siteItem(deps.client, folder);
      const sent = await sendFile(deps.client, site, path, name, await readPiece(file, 0, size), conflict === 'rename' ? 'unique' : conflict, { timeoutMs: PIECE_TIMEOUT_MS });
      return (await childOf(deps.client, folder, sent)).item;
    }
    return uploadLarge(deps, file, { localPath, size, modifiedMs: mtimeMs, destination, conflict });
  }
}

/** Whether OneDrive's item has the content of the local file. An item without a hash never counts. */
export async function hasSameContent(localPath: string, item: DriveItem): Promise<boolean> {
  const file = await openLocal(localPath);
  try {
    return await isCopyOf(file, (await file.stat()).size, item);
  } finally {
    await file.close();
  }
}

async function assertUnchanged(file: FileHandle, { localPath, size, modifiedMs }: Pick<UploadSession, 'localPath' | 'size' | 'modifiedMs'>): Promise<void> {
  const now = await file.stat();
  if (now.size !== size || now.mtimeMs !== modifiedMs) throw new CliError('usage', `"${localPath}" changed during the upload; upload it again with --conflict replace.`);
}

async function isCopyOf(file: FileHandle, size: number, item: DriveItem): Promise<boolean> {
  return item.kind === 'file' && item.size === size && item.quickXorHash !== null && item.quickXorHash === (await hashFile(file));
}

async function openLocal(path: string): Promise<FileHandle> {
  return open(path, 'r').catch((error: unknown) => {
    throw localError(error, path);
  });
}

type Job = Pick<UploadSession, 'localPath' | 'size' | 'modifiedMs' | 'destination' | 'conflict'>;

async function uploadLarge(deps: UploadDeps, file: FileHandle, job: Job): Promise<DriveItem> {
  const { client, sessions, onProgress, pieceSize = PIECE } = deps;
  const { folder } = job.destination;
  const id = sessionId(job.localPath, job.destination, job.conflict);
  let session = await sessions.get(id);
  let offset = 0;
  let restarts = 0;

  /** The uploaded file, checked against the local one: OneDrive accepts misplaced pieces without complaint. */
  async function finish(name: string): Promise<DriveItem> {
    // The session is forgotten only now: until the file is seen, repeating the command must find it.
    const { item } = await childOf(client, folder, name);
    await sessions.delete(id);
    if (item.size !== job.size || (item.quickXorHash !== null && !(await isCopyOf(file, job.size, item)))) {
      await assertUnchanged(file, job);
      throw new CliError('remote', 'The uploaded file is damaged; upload it again with --conflict replace.');
    }
    onProgress(job.size, job.size, false);
    return item;
  }

  /**
   * Where a session stands: how much OneDrive has or, when the upload was lost, a new session from the start.
   * Returns the file when it had finished and only the last answer went missing.
   */
  async function resume(saved: UploadSession): Promise<DriveItem | { session: UploadSession; offset: number; isRestart: boolean }> {
    const { current, file: existing } = await findUpload(client, saved);
    const status = existing && isUntouched(saved, existing) ? await uploadedBytes(client, current) : null;
    if (status) return { session: current, offset: status.offset, isRestart: false };
    if (existing && (await isCopyOf(file, job.size, existing))) return finish(existing.name);
    if (++restarts > MAX_RESTARTS) throw new CliError('remote', 'OneDrive keeps losing the upload; try again later.');
    // The empty file of the lost session is still there, holding the name.
    const isLeftover = saved.isNew && existing !== null && isUntouched(saved, existing);
    return { session: await startSession(deps, id, job, isLeftover ? current : null), offset: 0, isRestart: true };
  }

  if (session && (session.size !== job.size || session.modifiedMs !== job.modifiedMs)) {
    await cancelUpload(client, sessions, session); // The local file changed: its first half is stale.
    session = null;
  }
  if (session) {
    const resumed = await resume(session);
    if (!('session' in resumed)) return resumed;
    ({ session, offset } = resumed);
    if (!resumed.isRestart) onProgress(offset, job.size, true);
  }
  session ??= await startSession(deps, id, job, null);

  // After a failure, `unsure` makes the next turn ask what arrived instead of guessing.
  for (let failures = 0, unsure = false; ; ) {
    try {
      if (unsure) {
        const resumed = await resume(session);
        if (!('session' in resumed)) return resumed;
        ({ session, offset } = resumed);
        unsure = false;
      }
      const data = await readPiece(file, offset, Math.min(pieceSize, job.size - offset));
      const isLast = offset + data.byteLength === job.size;
      await sendPiece(client, session, offset, data, isLast, { timeoutMs: PIECE_TIMEOUT_MS });
      if (isLast) return await finish(nameOf(session));
      failures = 0;
      offset += data.byteLength;
      session = { ...session, expiresAt: expiry(deps) };
      await sessions.save(session);
      onProgress(offset, job.size, false);
    } catch (error) {
      if (!isRetryable(error) || ++failures >= MAX_ATTEMPTS) throw error;
      await client.sleep(1000 * 2 ** (failures - 1));
      unsure = true;
    }
  }
}

/** Connection failures, server errors and lost sessions; not a full drive or a refusal. */
function isRetryable(error: unknown): boolean {
  if (isUploadLost(error)) return true;
  const status = errorStatus(error);
  if (status !== null) return status >= 500 && status !== 507;
  return error instanceof CliError && error.code === 'remote' && error.cause !== undefined;
}

function expiry({ now }: UploadDeps): string {
  return new Date(now().getTime() + SESSION_LIFETIME_MS).toISOString();
}

/** Opens an upload and saves it. `leftover` is an earlier session whose empty file takes the content now. */
async function startSession(deps: UploadDeps, id: string, job: Job, leftover: UploadSession | null): Promise<UploadSession> {
  const { client, sessions, now } = deps;
  const { folder, name } = job.destination;
  let upload: PartialUpload;
  if (leftover) upload = await startReplacing(client, leftover.site, leftover.path, true);
  else {
    await sessions.delete(id);
    const existing = job.conflict === 'rename' ? null : await existingChild(client, job.destination);
    if (existing && (job.conflict === 'fail' || existing.kind !== 'file')) throw new CliError('conflict', `"${name}" already exists at the destination.`);
    const { site, path } = await siteItem(client, folder);
    upload = existing ? await startReplacing(client, site, `${path}/${name}`) : await startNewFile(client, site, path, name, job.conflict === 'rename');
  }
  const session: UploadSession = { id, ...job, ...upload, createdAt: now().toISOString(), expiresAt: expiry(deps) };
  await sessions.save(session);
  return session;
}

function nameOf({ path }: PartialUpload): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The file of a session and its path now: the folder may have been renamed, and another file may be at the saved path. */
async function findUpload(client: OneDriveClient, session: UploadSession): Promise<{ current: UploadSession; file: DriveItem | null }> {
  const { folder } = session.destination;
  const name = nameOf(session);
  const [{ site, path }, item] = await Promise.all([siteItem(client, folder), existingChild(client, { folder, name })]);
  return { current: { ...session, site, path: `${path}/${name}` }, file: item?.kind === 'file' ? item : null };
}

/** False when the file this session created has content already: someone else's, or its own after finishing. */
function isUntouched({ isNew }: UploadSession, file: DriveItem): boolean {
  return !isNew || file.size === 0;
}

async function existingChild(client: OneDriveClient, { folder, name }: Destination): Promise<DriveItem | null> {
  try {
    return (await childOf(client, folder, name)).item;
  } catch (error) {
    if (errorStatus(error) === 404) return null;
    throw error;
  }
}

/** Drops the partial upload on both sides, never a file with content. An upload OneDrive already forgot is fine. */
export async function cancelUpload(client: OneDriveClient, sessions: SessionStore, session: UploadSession): Promise<void> {
  const found = await findUpload(client, session).catch((error: unknown) => {
    if (errorStatus(error) === 404) return null; // The folder is gone, and the upload with it.
    throw error;
  });
  if (found?.file && isUntouched(session, found.file)) {
    const dropped = await dropUpload(client, found.current);
    // OneDrive forgot the upload, but the empty file it created stays behind.
    if (!dropped && session.isNew) await deleteItem(client, { drive: session.destination.folder.drive, id: found.file.id });
  }
  await sessions.delete(session.id);
}

async function readPiece(file: FileHandle, offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const data = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(data, filled, length - filled, offset + filled);
    if (bytesRead === 0) throw new CliError('usage', 'The local file got shorter during the upload; run the command again.');
    filled += bytesRead;
  }
  return data;
}

/** Fails early, with a usage error, when the local path cannot be uploaded. */
export async function localKind(path: string): Promise<'file' | 'directory'> {
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    throw new CliError('usage', `Could not read "${path}": ${error.code ?? 'unknown error'}.`);
  });
  if (info.isDirectory()) return 'directory';
  if (!info.isFile()) throw new CliError('usage', `"${path}" is not a regular file.`);
  return 'file';
}
