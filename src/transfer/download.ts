import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { CliError } from '../errors.ts';
import type { OneDriveClient } from '../onedrive/client.ts';
import { localError, onInterrupt } from '../runtime/local-files.ts';

/** A transfer that receives nothing for this long is dead. */
const STALL_MS = 60_000;

export interface SavedFile {
  path: string;
  bytes: number;
}

export interface DownloadOptions {
  /** Replace an existing local file. */
  overwrite: boolean;
  /** Size OneDrive reported; a different one means a broken download. */
  size: number | null;
  stallMs?: number;
}

/**
 * Saves the content behind `contentUrl` (`…/content`) as `path`. It is written next to the target and
 * renamed at the end, so an interrupted download never leaves a partial file under the final name.
 */
export async function downloadFile(client: OneDriveClient, contentUrl: string, path: string, { overwrite, size, stallMs = STALL_MS }: DownloadOptions): Promise<SavedFile> {
  assertFree(path, overwrite);
  makeDirectory(dirname(path));
  const redirect = await client.request(contentUrl);
  const location = redirect.headers.get('location');
  if (!location) throw new CliError('remote', 'OneDrive returned no download link for the file.');

  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), stallMs);
  // A short name of its own: the final one may already be as long as the system allows.
  const temporary = join(dirname(path), `.onedrivecli-${randomUUID()}.part`);
  const stopListening = onInterrupt(() => rmSync(temporary, { force: true }));
  try {
    const response = await client.preauthenticated(location, { signal: controller.signal, headers: { accept: '*/*' } });
    const file = await open(temporary, 'wx');
    let bytes = 0;
    try {
      const reader = response.body?.getReader();
      for (;;) {
        const chunk = await reader?.read().catch((error: unknown) => {
          throw new CliError('remote', controller.signal.aborted ? 'The download stalled.' : 'The download was interrupted.', null, { cause: error });
        });
        if (!chunk || chunk.done) break;
        timer.refresh();
        await file.writeFile(chunk.value);
        bytes += chunk.value.byteLength;
      }
    } finally {
      await file.close();
    }
    if (size !== null && bytes !== size) throw new CliError('remote', `The download is incomplete: got ${bytes} of ${size} bytes.`);
    assertFree(path, overwrite);
    await rename(temporary, path);
    return { path, bytes };
  } catch (error) {
    throw localError(error, path);
  } finally {
    clearTimeout(timer);
    await rm(temporary, { force: true }).catch(() => {});
    stopListening();
  }
}

/** Creates a local directory and its parents, if missing. */
export function makeDirectory(path: string): void {
  try {
    mkdirSync(path, { recursive: true });
  } catch (error) {
    throw localError(error, path);
  }
}

/** Local path for an item called `name`: `out` itself, or inside it when it is a directory. */
export function localTarget(out: string | undefined, name: string): string {
  if (out === undefined) return resolve(safeName(name));
  const isDirectory = out.endsWith('/') || localStat(out)?.isDirectory();
  return isDirectory ? resolve(out, safeName(name)) : resolve(out);
}

function localStat(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    throw localError(error, path);
  }
}

function assertFree(path: string, overwrite: boolean): void {
  const existing = localStat(path);
  if (existing?.isDirectory()) throw new CliError('conflict', `${path} is a directory; choose another --out.`);
  if (existing && !overwrite) throw new CliError('conflict', `${path} already exists; use --force to replace it or choose another --out.`);
}

/** A name from OneDrive as one plain file name inside the target directory. */
export function safeName(name: string): string {
  const base = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f]/g, '');
  return base === '' || base === '.' || base === '..' ? 'file' : base;
}
