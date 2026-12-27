import { CliError, NetworkError } from '../errors.ts';

// Personal Microsoft accounts only, through a public client that accepts device code sign-in (see docs/authentication.md).
const AUTHORITY = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
export const DEFAULT_CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** The OneDrive service's own scope: the endpoints of OneDrive on the web take its tokens. */
export const SCOPE = 'OneDrive.ReadWrite offline_access';

export interface TokenSet {
  accessToken: string;
  /** Rotated on every refresh; null when the response did not include one. */
  refreshToken: string | null;
  expiresAt: Date;
}

export interface DeviceCode {
  /** What the user types at `verificationUri`. Safe to show. */
  userCode: string;
  verificationUri: string;
  expiresAt: Date;
  /** Seconds between polls. */
  interval: number;
  /** Secret: proves this login to Microsoft. Never shown. */
  deviceCode: string;
}

export interface LoginDeps {
  fetch: typeof fetch;
  now: () => Date;
  clientId: string;
}

/** Application that signs in: `ONEDRIVECLI_CLIENT_ID`, then the default public client. */
export function resolveClientId(env: NodeJS.ProcessEnv): string {
  return env.ONEDRIVECLI_CLIENT_ID || DEFAULT_CLIENT_ID;
}

/** Starts a device code login for OneDrive files, plus a refresh token. */
export async function requestDeviceCode({ fetch, now, clientId }: LoginDeps): Promise<DeviceCode> {
  const { status, body } = await post(fetch, '/devicecode', { client_id: clientId, scope: SCOPE });
  if (status !== 200 || typeof body.device_code !== 'string' || typeof body.user_code !== 'string') {
    throw new CliError('auth_required', `Microsoft refused the device code login (${errorCode(body, status)}).`);
  }
  return {
    userCode: body.user_code,
    verificationUri: String(body.verification_uri ?? 'https://www.microsoft.com/link'),
    expiresAt: new Date(now().getTime() + Number(body.expires_in ?? 900) * 1000),
    interval: Number(body.interval ?? 5),
    deviceCode: body.device_code,
  };
}

/** Polls until the user finishes (or abandons) the login in a browser. */
export async function waitForDeviceLogin(code: DeviceCode, { fetch, now, clientId, sleep = defaultSleep }: LoginDeps & { sleep?: (ms: number) => Promise<void> }): Promise<TokenSet> {
  let interval = code.interval;
  for (;;) {
    if (now() >= code.expiresAt) throw new CliError('auth_required', 'The sign-in code expired; run "onedrivecli auth" again.');
    await sleep(interval * 1000);
    const answer = await post(fetch, '/token', { grant_type: DEVICE_CODE_GRANT, client_id: clientId, device_code: code.deviceCode }).catch((error: unknown) => {
      if (error instanceof CliError && error.code === 'remote') return null;
      throw error;
    });
    // The user may be typing the code right now: a network or service hiccup must not end the login.
    if (!answer || answer.status === 429 || answer.status >= 500) continue;
    const { status, body } = answer;
    if (status === 200) return tokenSet(body, now);
    switch (body.error) {
      case 'authorization_pending':
        continue;
      case 'slow_down':
        interval += 5;
        continue;
      case 'authorization_declined':
        throw new CliError('auth_required', 'Sign-in was declined.');
      case 'expired_token':
        throw new CliError('auth_required', 'The sign-in code expired; run "onedrivecli auth" again.');
      default:
        throw new CliError('auth_required', `Sign-in failed (${errorCode(body, status)}).`);
    }
  }
}

/** Access token from a refresh token. A rejected refresh token is `auth_required`. */
export async function refreshAccessToken(refreshToken: string, { fetch, now, clientId }: LoginDeps): Promise<TokenSet> {
  const { status, body } = await post(fetch, '/token', {
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
    scope: SCOPE,
  });
  if (status === 200) return tokenSet(body, now);
  if (status === 400 || status === 401) {
    throw new CliError('auth_required', `The saved login expired or was revoked (${errorCode(body, status)}). Run "onedrivecli auth".`);
  }
  if (status === 429) throw new CliError('rate_limited', 'Microsoft sign-in is throttling requests; try again later.');
  throw new CliError('remote', `Microsoft token request failed: ${status}.`, { status });
}

type OAuthBody = Record<string, unknown>;

const REQUEST_TIMEOUT_MS = 60_000;

async function post(fetch: typeof globalThis.fetch, path: string, form: Record<string, string>): Promise<{ status: number; body: OAuthBody }> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(AUTHORITY + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    text = await response.text().catch((error: unknown) => {
      if (response.ok) throw error;
      return ''; // It did answer, with an error.
    });
  } catch (error) {
    throw new NetworkError('Could not reach Microsoft sign-in (login.microsoftonline.com).', error);
  }
  try {
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as OAuthBody };
  } catch {
    throw new CliError('remote', `Microsoft sign-in returned an unexpected response: ${response.status}.`, { status: response.status });
  }
}

function tokenSet(body: OAuthBody, now: () => Date): TokenSet {
  if (typeof body.access_token !== 'string') throw new CliError('remote', 'Microsoft returned no access token.');
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
    expiresAt: new Date(now().getTime() + Number(body.expires_in ?? 3600) * 1000),
  };
}

/** The OAuth error code only: descriptions carry trace ids and are not useful to the user. */
function errorCode(body: OAuthBody, status: number): string {
  return typeof body.error === 'string' ? body.error : `HTTP ${status}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
