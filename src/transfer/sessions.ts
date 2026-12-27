import { createHash } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readPrivateFile, writePrivateFile } from '../auth/secrets-file.ts';
import { accountDir } from '../runtime/paths.ts';
import type { Destination } from '../graph/changes.ts';

/** `rename` keeps both files; `replace` keeps the old content as a previous version. */
export const CONFLICT_CHOICES = ['fail', 'rename', 'replace'] as const;
export type ConflictChoice = (typeof CONFLICT_CHOICES)[number];

/** An unfinished large upload, kept so that repeating the command resumes it. */
export interface UploadSession {
  id: string;
  localPath: string;
  size: number;
  modifiedMs: number;
  destination: Destination;
  conflict: ConflictChoice;
  /** Secret: anyone who has it can write to this upload. Never shown. */
  uploadUrl: string;
  createdAt: string;
  expiresAt: string | null;
}

/** Same file to the same place, same session. */
export function sessionId(localPath: string, { folder, name }: Destination, conflict: ConflictChoice): string {
  return createHash('sha256').update(JSON.stringify([localPath, folder.drive, folder.id, name, conflict])).digest('hex').slice(0, 16);
}

/** Saved sessions, one 0600 file each in `accounts/<account>/uploads/`. */
export function createSessionStore(home: string, account: string) {
  const directory = join(accountDir(home, account), 'uploads');
  const path = (id: string) => join(directory, `${id}.json`);

  async function get(id: string): Promise<UploadSession | null> {
    if (!/^[\da-f]{16}$/.test(id)) return null;
    const contents = await readPrivateFile(path(id));
    try {
      return contents === null ? null : (JSON.parse(contents) as UploadSession);
    } catch {
      return null; // Damaged: the upload just starts over.
    }
  }

  return {
    get,
    save: (session: UploadSession) => writePrivateFile(path(session.id), `${JSON.stringify(session)}\n`),
    delete: (id: string) => rm(path(id), { force: true }),
    async list(): Promise<UploadSession[]> {
      const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const sessions = await Promise.all(files.filter((file) => file.endsWith('.json')).map((file) => get(file.slice(0, -5))));
      return sessions.filter((session) => session !== null).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    },
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
