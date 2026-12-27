import { CliError, EXIT_CODES, type ErrorCode } from '../errors.ts';
import type { DriveItem, Permission } from '../models.ts';

/**
 * `--json` contract: stdout gets exactly one JSON document.
 *   success: {"ok":true,"data":<result>}, plus fields about the result that some commands add
 *   failure: {"ok":false,"error":{"code":"not_found","message":"…","details":null}}
 */
export function jsonSuccess(data: unknown, annotations: Record<string, unknown> = {}): string {
  return JSON.stringify({ ok: true, data: data ?? null, ...annotations });
}

export function jsonFailure(code: ErrorCode, message: string, details: unknown): string {
  return JSON.stringify({ ok: false, error: { code, message, details } });
}

/**
 * `--events` contract: one JSON object per line on stdout.
 *   {"v":1,"type":"sync.progress","at":"2026-10-27T12:00:00.000Z","data":{…}}
 * `v` changes only on breaking changes to the envelope or to an event's data.
 */
export function eventLine(type: string, data: unknown, at: Date): string {
  return JSON.stringify({ v: 1, type, at: at.toISOString(), data });
}

/** Default human rendering when a command has no `render`. */
export function renderHuman(result: unknown): string {
  if (result === undefined || result === null) return '';
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) {
    if (result.every(isRecord)) return table(result);
    return result.map(String).join('\n');
  }
  if (isRecord(result)) {
    const width = Math.max(0, ...Object.keys(result).map((key) => key.length));
    return Object.entries(result)
      .map(([key, value]) => `${key.padEnd(width)}  ${cell(value, key)}`)
      .join('\n');
  }
  return String(result);
}

/** Aligned text table. `columns` defaults to the keys of the first row. */
export function table(rows: Record<string, unknown>[], columns?: string[]): string {
  if (rows.length === 0) return '';
  const keys = columns ?? Object.keys(rows[0] ?? {});
  const lines = [keys, ...rows.map((row) => keys.map((key) => cell(row[key], key)))];
  const widths = keys.map((_, i) => lines.reduce((width, line) => Math.max(width, (line[i] ?? '').length), 0));
  return lines
    .map((line) => line.map((value, i) => value.padEnd(widths[i] ?? 0)).join('  ').trimEnd())
    .join('\n');
}

/** Formats an ISO timestamp in the process timezone, or in `tz` when supplied. */
export function formatTime(iso: string, tz?: string): string {
  if (!isIsoTimestamp(iso)) return iso;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

/** `1.5 MB`, in powers of 1024 like the OneDrive web page; `-` when unknown. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  // Above 1023.95 one decimal would round to 1024.0.
  while (value >= (unit === 0 ? 1024 : 1023.95) && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** One line per item: size, time, name and the id other commands accept. */
export function renderItems(items: DriveItem[]): string {
  if (items.length === 0) return 'No items.';
  return table(items.map((item) => ({ size: item.kind === 'folder' ? '-' : formatBytes(item.size), modifiedAt: item.modifiedAt, name: displayName(item), id: item.ref })));
}

/** Like `renderItems`, with the full path where OneDrive gives one. */
export function renderItemPaths(items: DriveItem[]): string {
  return renderItems(items.map((item) => ({ ...item, name: item.path ?? item.name })));
}

export function renderItem({ remote, ref, ...item }: DriveItem): string {
  return renderHuman({ ...item, size: formatBytes(item.size), id: ref, ...(remote ? { remote: `id:${remote.driveId}/${remote.id}` } : {}) });
}

export function renderPermissions(permissions: Permission[]): string {
  if (permissions.length === 0) return 'No permissions.';
  return table(permissions.map(({ id, roles, link, grantedTo, expiresAt, isInherited, error }) => ({
    id,
    roles: roles.join(','),
    who: grantedTo.map(({ name, email }) => (name && email ? `${name} <${email}>` : name ?? email ?? '-')).join(', ') || (link?.scope === 'anonymous' ? 'anyone with the link' : '-'),
    link: link?.webUrl ?? null,
    expiresAt,
    inherited: isInherited ? 'yes' : '',
    ...(permissions.some((permission) => permission.error) ? { error } : {}),
  })));
}

/** Folders end in `/`. */
export function displayName({ name, kind }: DriveItem): string {
  return kind === 'folder' && !name.endsWith('/') ? `${name}/` : name;
}

/** Maps any thrown value to what the CLI prints and the exit code. */
export function describeError(error: unknown): { code: ErrorCode; message: string; details: unknown; exitCode: number } {
  if (error instanceof CliError) {
    return { code: error.code, message: error.message, details: error.details, exitCode: EXIT_CODES[error.code] };
  }
  return { code: 'internal', message: 'Unexpected error; rerun with ONEDRIVECLI_DEBUG=1 for details.', details: null, exitCode: EXIT_CODES.internal };
}

function cell(value: unknown, key?: string): string {
  if (value === null || value === undefined) return '-';
  if (key?.endsWith('At') && typeof value === 'string' && isIsoTimestamp(value)) return formatTime(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
}

function isIsoTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
