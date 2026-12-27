import type { Permission } from '../models.ts';
import type { GraphClient } from './client.ts';
import { refUrl, type ItemRef } from './items.ts';

interface RawIdentity {
  user?: { displayName?: string; email?: string };
  siteUser?: { displayName?: string; email?: string };
}

interface RawPermission {
  id?: string;
  roles?: string[];
  link?: { type?: string; scope?: string; webUrl?: string };
  grantedToV2?: RawIdentity;
  grantedTo?: RawIdentity;
  grantedToIdentitiesV2?: RawIdentity[];
  grantedToIdentities?: RawIdentity[];
  invitation?: { email?: string };
  hasPassword?: boolean;
  expirationDateTime?: string;
  inheritedFrom?: { id?: string };
  error?: { code?: string; innererror?: { code?: string } };
}

export const ROLES = ['read', 'write'] as const;
export type Role = (typeof ROLES)[number];
export const LINK_TYPES = ['view', 'edit', 'embed'] as const;
export const LINK_SCOPES = ['anonymous', 'users'] as const;

export interface LinkOptions {
  type: (typeof LINK_TYPES)[number];
  scope: (typeof LINK_SCOPES)[number];
  password?: string;
  expiresAt?: string;
}

export interface InviteOptions {
  emails: string[];
  role: Role;
  /** Email the people about it. */
  notify: boolean;
  message?: string;
  expiresAt?: string;
}

export async function listPermissions(client: GraphClient, item: ItemRef): Promise<Permission[]> {
  const permissions: Permission[] = [];
  for await (const page of client.pages<RawPermission>(`${refUrl(item)}/permissions`)) permissions.push(...page.items.map(toPermission));
  return permissions;
}

/** Creates a sharing link, or returns the one this application already made with the same settings. */
export async function createLink(client: GraphClient, item: ItemRef, { type, scope, password, expiresAt }: LinkOptions): Promise<Permission> {
  const body = {
    type,
    // Embed links are always public and take no scope.
    ...(type === 'embed' ? {} : { scope }),
    ...(password ? { password } : {}),
    ...(expiresAt ? { expirationDateTime: expiresAt } : {}),
  };
  return toPermission(await client.json<RawPermission>(`${refUrl(item)}/createLink`, { method: 'POST', body }));
}

export async function invite(client: GraphClient, item: ItemRef, { emails, role, notify, message, expiresAt }: InviteOptions): Promise<Permission[]> {
  const body = {
    recipients: emails.map((email) => ({ email })),
    roles: [role],
    requireSignIn: true,
    sendInvitation: notify,
    ...(message ? { message } : {}),
    ...(expiresAt ? { expirationDateTime: expiresAt } : {}),
  };
  const response = await client.json<{ value?: RawPermission[] } | null>(`${refUrl(item)}/invite`, { method: 'POST', body });
  return (response?.value ?? []).map(toPermission);
}

export async function updatePermission(client: GraphClient, item: ItemRef, id: string, role: Role): Promise<Permission> {
  return toPermission(await client.json<RawPermission>(permissionUrl(item, id), { method: 'PATCH', body: { roles: [role] } }));
}

export async function removePermission(client: GraphClient, item: ItemRef, id: string): Promise<void> {
  await client.request(permissionUrl(item, id), { method: 'DELETE' });
}

function permissionUrl(item: ItemRef, id: string): string {
  return `${refUrl(item)}/permissions/${encodeURIComponent(id)}`;
}

function toPermission(raw: RawPermission | null): Permission {
  const single = raw?.grantedToV2 ?? raw?.grantedTo;
  const identities = raw?.grantedToIdentitiesV2 ?? raw?.grantedToIdentities ?? (single ? [single] : []);
  const grantedTo = identities.map(({ user, siteUser }) => ({
    name: user?.displayName ?? siteUser?.displayName ?? null,
    email: user?.email ?? siteUser?.email ?? null,
  }));
  const invited = raw?.invitation?.email;
  if (invited && grantedTo.length === 0) grantedTo.push({ name: null, email: invited });
  else if (invited && grantedTo.length === 1) grantedTo[0]!.email ??= invited;
  return {
    id: raw?.id ?? '',
    roles: raw?.roles ?? [],
    // The owner comes with a `link` too, the address of the item, without a type.
    link: raw?.link?.type ? { type: raw.link.type ?? null, scope: raw.link.scope ?? null, webUrl: raw.link.webUrl ?? null } : null,
    grantedTo,
    hasPassword: raw?.hasPassword === true,
    expiresAt: expiry(raw?.expirationDateTime),
    isInherited: raw?.inheritedFrom !== undefined && raw.inheritedFrom !== null,
    error: raw?.error ? raw.error.innererror?.code ?? raw.error.code ?? 'unknown' : null,
  };
}

/** Personal OneDrive reports "never" as year 1. */
function expiry(value: string | undefined): string | null {
  const date = value ? new Date(value) : null;
  return date && date.getUTCFullYear() > 1 ? date.toISOString() : null;
}
