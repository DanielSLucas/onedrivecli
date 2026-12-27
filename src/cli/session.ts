import { resolveClientId, type TokenSet } from '../auth/devicecode.ts';
import { createSession } from '../auth/session.ts';
import { selectSecretStore, type SecretStore } from '../auth/secrets.ts';
import { createOneDriveClient, type OneDriveClient } from '../onedrive/client.ts';
import { getDrive } from '../onedrive/drive.ts';
import type { Account } from '../models.ts';
import { runCommand } from '../runtime/exec.ts';
import type { CommandContext } from './command.ts';

/** The account's secret store, with the real platform and command runner. */
export function secretStore(ctx: CommandContext): SecretStore {
  return selectSecretStore({ platform: process.platform, env: ctx.env, home: ctx.home, exec: runCommand });
}

/** OneDrive client for the selected account. Under `--read-only` nothing is saved, not even the rotated refresh token. */
export function oneDriveClient(ctx: CommandContext, { store = secretStore(ctx), login, sleep }: { store?: SecretStore; login?: TokenSet; sleep?: (ms: number) => Promise<void> } = {}): OneDriveClient {
  const session = createSession({
    account: ctx.account,
    store,
    fetch: ctx.fetch,
    clientId: resolveClientId(ctx.env),
    persistRotation: !ctx.options.readOnly,
    ...(login ? { login } : {}),
  });
  return createOneDriveClient({ fetch: ctx.fetch, session, ...(sleep ? { sleep } : {}) });
}

/** Who is signed in, from the drive itself: personal access tokens carry no readable claims. */
export async function signedInAccount(ctx: CommandContext, client: OneDriveClient): Promise<Account> {
  const drive = await getDrive(client);
  return { name: ctx.account, userId: drive.ownerId, displayName: drive.ownerName, driveId: drive.id, driveType: drive.type };
}
