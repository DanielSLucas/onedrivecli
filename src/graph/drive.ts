import { CliError } from '../errors.ts';
import type { Drive } from '../models.ts';
import type { GraphClient } from './client.ts';

interface RawDrive {
  id?: string;
  driveType?: string;
  webUrl?: string;
  owner?: { user?: { id?: string; displayName?: string } };
  quota?: { total?: number; used?: number; remaining?: number; deleted?: number; state?: string };
}

/** The signed-in user's OneDrive: owner and quota. */
export async function getDrive(client: GraphClient): Promise<Drive> {
  const raw = await client.json<RawDrive | null>('/me/drive');
  if (!raw?.id) throw new CliError('remote', 'OneDrive returned an unexpected drive description.');
  return {
    id: raw.id,
    type: raw.driveType ?? null,
    ownerId: raw.owner?.user?.id ?? null,
    ownerName: raw.owner?.user?.displayName ?? null,
    webUrl: raw.webUrl ?? null,
    quota: {
      total: raw.quota?.total ?? null,
      used: raw.quota?.used ?? null,
      remaining: raw.quota?.remaining ?? null,
      deleted: raw.quota?.deleted ?? null,
      state: raw.quota?.state ?? null,
    },
  };
}
