import { open, stat, type FileHandle } from 'node:fs/promises';
import { parse } from 'node:path';
import { CliError } from '../errors.ts';
import type { Destination } from '../graph/changes.ts';
import { errorStatus, parseJson, type GraphClient } from '../graph/client.ts';
import { childOf, childUrl, listChildren, toItem, type RawItem } from '../graph/items.ts';
import type { DriveItem } from '../models.ts';
import { localError } from '../runtime/local-files.ts';
import { hashFile } from './hash.ts';
import { sessionId, type ConflictChoice, type SessionStore, type UploadSession } from './sessions.ts';

/** Files up to this size go in one request; larger ones use an upload session. */
export const SIMPLE_LIMIT = 4 * 1024 * 1024;
/** Graph requires multiples of 320 KiB and recommends 5 to 10 MiB. */
const FRAGMENT = 32 * 320 * 1024;
const FRAGMENT_TIMEOUT_MS = 5 * 60_000;
/** Failed attempts in a row at the same fragment before giving up; the session stays saved. */
const MAX_ATTEMPTS = 5;
/** Times one command starts over because OneDrive lost the session. */
const MAX_RESTARTS = 2;
/** How far this clock and OneDrive's may disagree. */
const CLOCK_SKEW_MS = 5 * 60_000;

export interface UploadDeps {
  client: GraphClient;
  sessions: SessionStore;
  now: () => Date;
  /** Bytes OneDrive has so far, after each fragment. */
  onProgress: (uploaded: number, total: number, resumed: boolean) => void;
  fragmentSize?: number;
}

interface UploadStatus {
  nextExpectedRanges?: string[];
  expirationDateTime?: string;
}

/** Uploads a local file. A large upload that was interrupted resumes when called again with the same arguments. */
export async function uploadFile(deps: UploadDeps, localPath: string, destination: Destination, conflict: ConflictChoice): Promise<DriveItem> {
  const file = await openLocal(localPath);
  try {
    const { size, mtimeMs } = await file.stat();
    const item = await send(size, mtimeMs);
    const after = await file.stat();
    if (after.size !== size || after.mtimeMs !== mtimeMs) throw new CliError('usage', `"${localPath}" changed during the upload; upload it again with --conflict replace.`);
    return item;
  } finally {
    await file.close();
  }

  async function send(size: number, mtimeMs: number): Promise<DriveItem> {
    if (size <= SIMPLE_LIMIT) {
      const data = await readFragment(file, 0, size);
      const url = `${childUrl(destination.folder, destination.name)}:/content?@microsoft.graph.conflictBehavior=${conflict}`;
      return toItem(await deps.client.json<RawItem>(url, { method: 'PUT', data, timeoutMs: FRAGMENT_TIMEOUT_MS }), destination.folder.drive);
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
  const { client, sessions, onProgress, fragmentSize = FRAGMENT } = deps;
  const id = sessionId(job.localPath, job.destination, job.conflict);
  let session = await sessions.get(id);
  let offset = 0;

  /** With `rename` OneDrive chose the name: look for `big 1.bin` and the like, created since this upload began. */
  async function renamedCopy(): Promise<DriveItem | null> {
    if (!session) return null;
    const since = Date.parse(session.createdAt) - CLOCK_SKEW_MS;
    const { base, ext } = parse(job.destination.name);
    const stem = base.slice(0, base.length - ext.length).toLowerCase();
    for await (const { item } of listChildren(client, job.destination.folder)) {
      const name = item.name.toLowerCase();
      if (!name.startsWith(stem) || !name.endsWith(ext.toLowerCase()) || Date.parse(item.createdAt ?? '') < since) continue;
      if (/^( \(?\d+\)?)?$/.test(name.slice(stem.length, name.length - ext.length)) && (await isCopyOf(file, job.size, item))) return item;
    }
    return null;
  }

  /** The file, when a lost session turns out to have finished: only its last answer went missing. */
  async function finished(): Promise<DriveItem | null> {
    const existing = job.conflict === 'rename' ? await renamedCopy() : await existingChild(client, job.destination);
    if (!existing || !(await isCopyOf(file, job.size, existing))) return null;
    await sessions.delete(id);
    onProgress(job.size, job.size, false);
    return existing;
  }

  if (session && (session.size !== job.size || session.modifiedMs !== job.modifiedMs)) {
    await cancelUpload(client, sessions, session); // The local file changed: its first half is stale.
    session = null;
  }
  if (session) {
    const status = await uploadStatus(client, session);
    if (status === null) {
      const done = await finished();
      if (done) return done;
      session = null;
    } else {
      offset = status;
      onProgress(offset, job.size, true);
    }
  }
  session ??= await startSession(deps, id, job);

  for (let failures = 0, restarts = 0; ; ) {
    const data = await readFragment(file, offset, Math.min(fragmentSize, job.size - offset));
    try {
      const response = await client.preauthenticated(session.uploadUrl, {
        method: 'PUT',
        data,
        headers: { 'content-range': `bytes ${offset}-${offset + data.byteLength - 1}/${job.size}` },
        timeoutMs: FRAGMENT_TIMEOUT_MS,
      });
      const body = await parseJson<(UploadStatus & RawItem) | null>(response);
      failures = 0;
      if (response.status !== 202) {
        await sessions.delete(id);
        onProgress(job.size, job.size, false);
        return toItem(body ?? {}, job.destination.folder.drive);
      }
      offset = nextOffset(body) ?? offset + data.byteLength;
      if (body?.expirationDateTime && body.expirationDateTime !== session.expiresAt) {
        session = { ...session, expiresAt: body.expirationDateTime };
        await sessions.save(session);
      }
      onProgress(offset, job.size, false);
    } catch (error) {
      if (error instanceof CliError && error.code === 'conflict') {
        await cancelUpload(client, sessions, session);
        throw error;
      }
      const status = errorStatus(error);
      const lost = status === 404;
      const retryable = lost || status === 416 || (status === null ? error instanceof CliError && error.code === 'remote' : status >= 500 && status !== 507);
      if (!retryable || ++failures >= MAX_ATTEMPTS) throw error;
      await client.sleep(1000 * 2 ** (failures - 1));
      // Ask what arrived instead of guessing; a session that no longer exists starts over.
      const resumeAt = lost ? null : await uploadStatus(client, session).catch(() => offset);
      if (resumeAt === null) {
        const done = await finished();
        if (done) return done;
        if (++restarts > MAX_RESTARTS) throw new CliError('remote', 'OneDrive keeps losing the upload; try again later.');
        session = await startSession(deps, id, job);
        offset = 0;
      } else offset = resumeAt;
    }
  }
}

async function startSession({ client, sessions, now }: UploadDeps, id: string, job: Job): Promise<UploadSession> {
  // OneDrive may report a taken name only after the last byte.
  if (job.conflict === 'fail' && (await existingChild(client, job.destination))) {
    await sessions.delete(id);
    throw new CliError('conflict', `"${job.destination.name}" already exists at the destination.`);
  }
  const url = `${childUrl(job.destination.folder, job.destination.name)}:/createUploadSession`;
  const created = await client.json<{ uploadUrl?: string; expirationDateTime?: string } | null>(url, {
    method: 'POST',
    body: { item: { '@microsoft.graph.conflictBehavior': job.conflict } },
  });
  if (typeof created?.uploadUrl !== 'string') throw new CliError('remote', 'OneDrive did not open an upload session.');
  const session: UploadSession = { id, ...job, uploadUrl: created.uploadUrl, createdAt: now().toISOString(), expiresAt: created.expirationDateTime ?? null };
  await sessions.save(session);
  return session;
}

async function existingChild(client: GraphClient, { folder, name }: Destination): Promise<DriveItem | null> {
  try {
    return (await childOf(client, folder, name)).item;
  } catch (error) {
    if (errorStatus(error) === 404) return null;
    throw error;
  }
}

/** Where to continue from; null when OneDrive no longer has the session. */
async function uploadStatus(client: GraphClient, session: UploadSession): Promise<number | null> {
  try {
    return nextOffset(await parseJson<UploadStatus | null>(await client.preauthenticated(session.uploadUrl))) ?? 0;
  } catch (error) {
    if (errorStatus(error) === 404) return null;
    throw error;
  }
}

function nextOffset(status: UploadStatus | null): number | null {
  const start = Number.parseInt(status?.nextExpectedRanges?.[0] ?? '', 10);
  return Number.isSafeInteger(start) ? start : null;
}

/** Drops the partial upload on both sides. A session OneDrive already forgot is fine. */
export async function cancelUpload(client: GraphClient, sessions: SessionStore, session: UploadSession): Promise<void> {
  try {
    await client.preauthenticated(session.uploadUrl, { method: 'DELETE' });
  } catch (error) {
    if (errorStatus(error) !== 404) throw error;
  }
  await sessions.delete(session.id);
}

async function readFragment(file: FileHandle, offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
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
