import { CliError } from '../errors.ts';

/** Where OneDrive on the web keeps personal drives; see docs/web-api.md. */
export const ORIGIN = 'https://my.microsoftpersonalcontent.com';
/** Items, listings and changes, as JSON. Other targets are paths of a site (`/personal/<id>/_api/…`). */
const DRIVE_API = '/_api/v2.0';
/** SharePoint's "a file or folder with that name already exists". */
const NAME_TAKEN = '-2130575257';
/** Longer waits than this are the caller's decision: the command fails with `rate_limited` instead. */
const MAX_RETRY_DELAY_MS = 5 * 60_000;

/** Implemented by auth/: valid OneDrive credentials, refreshed as needed. */
export interface Session {
  headers(): Promise<Record<string, string>>;
}

export interface ClientDeps {
  fetch: typeof fetch;
  session: Session;
  sleep?: (ms: number) => Promise<void>;
  /** Retries of a throttled request before giving up with `rate_limited`. */
  maxRetries?: number;
  /** Maximum time for one request, including reading its body. Defaults to 60 seconds. */
  requestTimeoutMs?: number;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Serialized as JSON. */
  body?: unknown;
  /** Sent as is, as `application/octet-stream`; takes the place of `body`. */
  data?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Takes the place of the timeout; for long bodies, where the caller watches for stalls. */
  signal?: AbortSignal;
}

export interface Page<T> {
  items: T[];
  nextLink: string | null;
  deltaLink: string | null;
}

export type OneDriveClient = ReturnType<typeof createOneDriveClient>;

export function createOneDriveClient({ fetch, session, sleep = defaultSleep, maxRetries = 3, requestTimeoutMs = 60_000 }: ClientDeps) {
  /** Authenticated JSON request to a drive path (`/drive/…`), a site path (`/personal/…`) or a link OneDrive returned. */
  async function json<T>(target: string, options: RequestOptions = {}): Promise<T> {
    const response = await request(target, options);
    if (!response.ok) throw new CliError('remote', `OneDrive answered with an unexpected redirect (${options.method ?? 'GET'}).`, { status: response.status });
    return parseJson<T>(response, options, target);
  }

  /**
   * Authenticated request, returning the raw response with its body unread. Redirects are not followed, so the
   * token never leaves OneDrive: the caller gets the `Location` of a download. Failures map to CliError.
   */
  async function request(target: string, options: RequestOptions = {}): Promise<Response> {
    const url = !target.startsWith('/') ? trustedLink(target) : ORIGIN + (isSitePath(target) ? target : DRIVE_API + target);
    return send(url, options, true);
  }

  /**
   * Request to a URL that carries its own authorization (a download).
   * They must not receive the token. Errors never show the URL.
   */
  async function preauthenticated(url: string, options: RequestOptions = {}): Promise<Response> {
    if (URL.parse(url)?.protocol !== 'https:') throw new CliError('remote', 'OneDrive returned an invalid link; refusing to use it.');
    return send(url, options, false);
  }

  async function send(url: string, { method = 'GET', body, data, headers: extra, timeoutMs = requestTimeoutMs, signal: ownSignal }: RequestOptions, authenticated: boolean): Promise<Response> {
    const where = authenticated ? `${method} ${shownPath(new URL(url).pathname)}` : `${method} transfer`;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { accept: isSitePath(new URL(url).pathname) ? 'application/json;odata=nometadata' : 'application/json', ...extra, ...(authenticated ? await session.headers() : {}) };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (data !== undefined) headers['content-type'] = 'application/octet-stream';
      let response: Response;
      const signal = ownSignal ?? AbortSignal.timeout(timeoutMs);
      try {
        response = await fetch(url, { method, headers, body: data ?? (body === undefined ? null : JSON.stringify(body)), redirect: 'manual', signal });
      } catch (error) {
        throw connectionError(error, where, signal.aborted);
      }
      if (response.ok || (response.status >= 300 && response.status < 400)) return response;
      // OneDrive throttles with 429, and with 503 plus Retry-After when overloaded; neither processed the request.
      const throttled = response.status === 429 || (response.status === 503 && response.headers.has('retry-after'));
      if (throttled) {
        const delay = retryDelay(response.headers.get('retry-after'), attempt);
        await response.body?.cancel();
        if (attempt < maxRetries && delay <= MAX_RETRY_DELAY_MS) {
          await sleep(delay);
          continue;
        }
        throw new CliError('rate_limited', 'OneDrive is throttling requests; try again later.', { retryAfterSeconds: Math.ceil(delay / 1000) });
      }
      throw await responseError(response, where, authenticated);
    }
  }

  /** Yields every page of a collection from `target`, following `@odata.nextLink` verbatim. */
  async function* pages<T>(target: string): AsyncGenerator<Page<T>> {
    let next: string | null = target;
    while (next) {
      const body: Record<string, unknown> | null = await json(next);
      const page: Page<T> = { items: (body?.value ?? []) as T[], nextLink: link(body, '@odata.nextLink'), deltaLink: link(body, '@odata.deltaLink') };
      yield page;
      next = page.nextLink;
    }
  }

  return { json, request, preauthenticated, pages, sleep };
}

/** Reads a response's JSON body; null when it is empty. */
export async function parseJson<T>(response: Response, { method = 'GET' }: RequestOptions = {}, target = ''): Promise<T> {
  const where = target.startsWith('/') ? `${method} ${shownPath(target.split('?')[0]!)}` : method;
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw connectionError(error, where, (error as Error).name === 'TimeoutError');
  }
  try {
    return (text ? JSON.parse(text) : null) as T;
  } catch (error) {
    throw new CliError('remote', `OneDrive returned invalid JSON (${where}).`, null, { cause: error });
  }
}

/** HTTP status behind a CliError raised by the client, if any. */
export function errorStatus(error: unknown): number | null {
  const status = error instanceof CliError ? (error.details as { status?: unknown } | null)?.status : null;
  return typeof status === 'number' ? status : null;
}

function link(body: Record<string, unknown> | null, key: string): string | null {
  const value = body?.[key];
  return value === undefined || value === null ? null : trustedLink(value);
}

/** For messages: a sharing link gives access, and its request holds all of it. */
function shownPath(path: string): string {
  return path.replace(/\/shares\/[^/]+/, '/shares/…');
}

function isSitePath(path: string): boolean {
  return path.startsWith('/personal/');
}

/** Links go out with the token, so they must stay on OneDrive. */
function trustedLink(value: unknown): string {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (url?.origin !== ORIGIN) throw new CliError('remote', 'OneDrive returned a link to an unexpected host; refusing to follow it.');
  return value as string;
}

async function responseError(response: Response, where: string, authenticated: boolean): Promise<CliError> {
  const { status } = response;
  const text = await response.text().catch(() => '');
  let code: string | null = null;
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown }; 'odata.error'?: { code?: unknown } } | null;
    const value = (body?.error ?? body?.['odata.error'])?.code;
    if (typeof value === 'string') code = value;
  } catch {
    // Not JSON: the status says enough.
  }
  const details = { status, code };
  if (status === 401 && authenticated) return new CliError('auth_required', 'The OneDrive session expired or was revoked. Run "onedrivecli auth".');
  if (status === 404) return new CliError('not_found', `OneDrive has no such item (${where}).`, details);
  if (code === 'nameAlreadyExists' || code?.startsWith(NAME_TAKEN)) return new CliError('conflict', 'An item with that name already exists at the destination.', details);
  if (status === 507 || code === 'quotaLimitReached') return new CliError('remote', 'The OneDrive is out of space.', details);
  return new CliError('remote', `OneDrive request failed: ${status}${code ? ` ${code}` : ''} (${where}).`, details);
}

function connectionError(error: unknown, where: string, timedOut: boolean): CliError {
  return new CliError('remote', timedOut ? `OneDrive did not answer in time (${where}).` : `Could not reach OneDrive (${where}).`, null, { cause: error });
}

/** `Retry-After` in seconds or as an HTTP date; exponential backoff from 1 s when absent. */
function retryDelay(header: string | null, attempt: number): number {
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  }
  return 1000 * 2 ** attempt;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
