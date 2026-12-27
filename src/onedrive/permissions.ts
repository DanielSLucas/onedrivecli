import { CliError } from '../errors.ts';
import type { Permission } from '../models.ts';
import type { OneDriveClient } from './client.ts';
import { refUrl, type ItemRef } from './items.ts';
import { listItemUrl, siteItem } from './site.ts';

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

export async function listPermissions(client: OneDriveClient, item: ItemRef): Promise<Permission[]> {
  const permissions: Permission[] = [];
  for await (const page of client.pages<RawPermission>(`${refUrl(item)}/permissions`)) permissions.push(...page.items.map(toPermission));
  return permissions;
}

/** `linkKind` of the sharing dialog. Only a flexible link can have a password or be limited to invited people. */
const LINK_KIND = { view: 4, edit: 5, flexible: 6 } as const;
const LINK_ROLE = { view: 1, edit: 2 } as const;
const LINK_SCOPE = { anonymous: 0, users: 2 } as const;

/** Creates a sharing link, or returns the item's link with the same settings. */
export async function createLink(client: OneDriveClient, item: ItemRef, { type, scope, password, expiresAt }: LinkOptions): Promise<Permission> {
  if (type === 'embed') {
    // Embed links are always public and take no scope.
    const body = { type, ...(password ? { password } : {}), ...(expiresAt ? { expirationDateTime: expiresAt } : {}) };
    return toPermission(await client.json<RawPermission>(`${refUrl(item)}/createLink`, { method: 'POST', body }));
  }
  const settings = {
    linkKind: password || scope === 'users' ? LINK_KIND.flexible : LINK_KIND[type],
    role: LINK_ROLE[type],
    scope: LINK_SCOPE[scope],
    allowAnonymousAccess: scope === 'anonymous',
    restrictShareMembership: scope === 'users',
    trackLinkUsers: false,
    expiration: expiresAt ?? null,
    updatePassword: password !== undefined,
    password: password ?? '',
    nav: '',
  };
  const url = listItemUrl(await siteItem(client, item), 'ShareLink');
  const created = await client.json<{ sharingLinkInfo?: { ShareId?: string } } | null>(url, { method: 'POST', body: { request: { createLink: true, settings } } });
  const id = created?.sharingLinkInfo?.ShareId;
  const permission = id ? (await listPermissions(client, item)).find((candidate) => candidate.id.toLowerCase() === id.toLowerCase()) : undefined;
  if (!permission?.link) throw new CliError('remote', 'OneDrive did not confirm the sharing link; see "onedrivecli permissions list".');
  return permission;
}

export async function invite(client: OneDriveClient, item: ItemRef, { emails, role, notify, message, expiresAt }: InviteOptions): Promise<Permission[]> {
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

export async function updatePermission(client: OneDriveClient, item: ItemRef, id: string, role: Role): Promise<Permission> {
  const permission = await ownPermission(client, item, id);
  if (permission.link) throw new CliError('usage', 'What a link allows cannot be changed; create another one and remove this.');
  return toPermission(await client.json<RawPermission>(permissionUrl(item, permission.id), { method: 'PATCH', body: { roles: [role] } }));
}

export async function removePermission(client: OneDriveClient, item: ItemRef, id: string): Promise<void> {
  const permission = await ownPermission(client, item, id);
  await client.request(permissionUrl(item, permission.id), { method: 'DELETE' });
}

/** OneDrive accepts changes to an inherited permission and does nothing. */
async function ownPermission(client: OneDriveClient, item: ItemRef, id: string): Promise<Permission> {
  const permission = (await listPermissions(client, item)).find((candidate) => candidate.id.toLowerCase() === id.toLowerCase());
  if (!permission) throw new CliError('not_found', 'The item has no permission with that id; see "onedrivecli permissions list".');
  if (permission.isInherited) throw new CliError('usage', 'That permission comes from a folder above; change it there.');
  return permission;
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
