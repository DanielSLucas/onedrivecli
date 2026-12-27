import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SecretStore } from '../../src/auth/secrets.ts';
import type { FakeRoute } from './fake-fetch.ts';

/** In-memory SecretStore; `secrets` exposes what was saved. */
export function memorySecretStore(initial: Record<string, string> = {}) {
  const secrets = new Map(Object.entries(initial));
  const store: SecretStore = {
    kind: 'file',
    get: async (account) => secrets.get(account) ?? null,
    set: async (account, secret) => void secrets.set(account, secret),
    delete: async (account) => void secrets.delete(account),
  };
  return { store, secrets };
}

export const TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';
export const DEVICECODE_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode';

/** A successful token response. */
export function tokenResponse(accessToken: string, refreshToken: string | null, expiresIn = 3600) {
  return { token_type: 'Bearer', access_token: accessToken, expires_in: expiresIn, ...(refreshToken ? { refresh_token: refreshToken } : {}) };
}

/** Renews the saved login of `signedInHome`. */
export const TOKEN_ROUTE: FakeRoute = { method: 'POST', url: TOKEN_URL, json: tokenResponse('test-access', 'rotated-refresh') };

export const DRIVE_ROUTE: FakeRoute = {
  url: 'https://my.microsoftpersonalcontent.com/_api/v2.0/drive',
  json: {
    id: 'drive-1', driveType: 'personal', webUrl: 'https://onedrive.example.com/',
    owner: { user: { id: 'user-1', displayName: 'Alice Example' } },
    quota: { total: 5368709120, used: 1073741824, remaining: 4294967296, deleted: 0, state: 'normal' },
  },
};

/** Environment that keeps secrets in a file, never in the system store. */
export const env = { ONEDRIVECLI_SECRET_STORE: 'file' };

/** Temporary state root whose `default` account has a saved login. */
export function signedInHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'onedrivecli-'));
  mkdirSync(join(home, 'accounts', 'default'), { recursive: true });
  writeFileSync(join(home, 'accounts', 'default', 'refresh_token'), 'saved-refresh', { mode: 0o600 });
  return home;
}
