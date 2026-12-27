import { CliError } from '../errors.ts';
import type { Session } from '../graph/client.ts';
import { refreshAccessToken, type TokenSet } from './devicecode.ts';
import type { SecretStore } from './secrets.ts';

/** Renew a token this long before it expires. */
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

export interface SessionDeps {
  account: string;
  store: SecretStore;
  fetch: typeof fetch;
  clientId: string;
  now?: () => Date;
  /** Tokens of a login that just finished; without it the refresh token comes from the store. */
  login?: TokenSet;
  /** Save rotated refresh tokens (default). False under `--read-only`: rotation stays in memory; the saved token remains valid. */
  persistRotation?: boolean;
}

/**
 * Microsoft Graph credentials for one account, cached for the life of the process. Every refresh rotates
 * the refresh token and saves the new one, unless `persistRotation` is false. A missing or rejected login is `auth_required`.
 */
export function createSession({ account, store, fetch, clientId, now = () => new Date(), login, persistRotation = true }: SessionDeps): Session {
  let refreshToken: string | null = login?.refreshToken ?? null;
  let current: Promise<TokenSet> | null = login ? Promise.resolve(login) : null;

  async function renew(): Promise<TokenSet> {
    refreshToken ??= await store.get(account);
    if (!refreshToken) throw new CliError('auth_required', `Account "${account}" is not signed in. Run "onedrivecli auth".`);
    const tokens = await refreshAccessToken(refreshToken, { fetch, now, clientId });
    if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
      refreshToken = tokens.refreshToken;
      if (persistRotation) await store.set(account, tokens.refreshToken);
    }
    return tokens;
  }

  return {
    // Concurrent callers share one renewal; failures are not cached.
    async headers() {
      const seen = current;
      const cached = seen && (await seen.catch(() => null));
      if (!cached || cached.expiresAt.getTime() - now().getTime() <= EXPIRY_MARGIN_MS) {
        if (current === seen) current = renew();
      }
      return { authorization: `Bearer ${(await current!).accessToken}` };
    },
  };
}
