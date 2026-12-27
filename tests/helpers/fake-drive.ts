import { createQuickXorHash } from '../../src/transfer/hash.ts';
import { TOKEN_URL, tokenResponse } from './fake-auth.ts';

// A stateful stand-in for the part of Microsoft Graph the CLI uses, with invented data.
// It enforces the rules the real service documents: conflicts, upload ranges, no token on preauthenticated URLs.

const GRAPH = 'https://graph.microsoft.com/v1.0';
const TRANSFER = 'https://transfer.example.test';
const TIME = '2026-01-01T10:00:00Z';
const FRAGMENT = 320 * 1024;

interface Node {
  id: string;
  parentId: string | null;
  name: string;
  folder: boolean;
  content: string;
  modified: string;
  created?: string;
  versions: string[];
  permissions: Record<string, unknown>[];
  deleted: boolean;
  /** Position in the change feed. */
  seq: number;
}

interface Upload {
  parentId: string;
  name: string;
  conflict: string;
  received: string;
}

export interface FakeState {
  nodes: Node[];
  uploads: Record<string, Upload>;
  copies: Record<string, Record<string, unknown>>;
  seq: number;
}

export interface FakeCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export type FakeDrive = ReturnType<typeof createFakeDrive>;

export function newState(): FakeState {
  return { nodes: [{ id: 'ROOT', parentId: null, name: 'root', folder: true, content: '', modified: TIME, versions: [], permissions: [], deleted: false, seq: 1 }], uploads: {}, copies: {}, seq: 1 };
}

/** Contents are latin1 strings, one character per byte. */
export function createFakeDrive(state: FakeState = newState(), { pageSize = 100 } = {}) {
  const calls: FakeCall[] = [];
  /** Answers a request instead of the drive when it returns a response; set by tests to inject failures. */
  const hooks: { intercept: ((call: FakeCall) => Response | undefined) | null } = { intercept: null };

  const live = () => state.nodes.filter((node) => !node.deleted);
  const byId = (id: string) => live().find((node) => node.id === (id === 'root' ? 'ROOT' : id));
  const childrenOf = (id: string) => live().filter((node) => node.parentId === id);
  const childNamed = (id: string, name: string) => childrenOf(id).find((node) => node.name.toLowerCase() === name.toLowerCase());
  const touch = (node: Node) => { node.seq = ++state.seq; return node; };
  const byPath = (path: string) => path.split('/').filter(Boolean).reduce<Node | undefined>((node, name) => node && childNamed(node.id, decodeURIComponent(name)), byId('ROOT'));

  function create(parentId: string, name: string, folder: boolean, content = ''): Node {
    const node: Node = { id: `ITEM!${state.seq + 1}`, parentId, name, folder, content, modified: TIME, versions: [], permissions: [], deleted: false, seq: 0 };
    state.nodes.push(node);
    return touch(node);
  }

  function pathOf(node: Node): string {
    return node.parentId === null ? '' : `${pathOf(state.nodes.find(({ id }) => id === node.parentId)!)}/${encodeURIComponent(node.name)}`;
  }

  function describe(node: Node, withPath = true): Record<string, unknown> {
    const parent = state.nodes.find(({ id }) => id === node.parentId);
    return {
      id: node.id, name: node.name, size: node.content.length, eTag: `"${node.id},${node.seq}"`,
      createdDateTime: node.created ?? TIME, lastModifiedDateTime: node.modified, webUrl: `https://onedrive.example.com/${encodeURIComponent(node.id)}`,
      ...(node.folder ? { folder: { childCount: childrenOf(node.id).length } } : { file: { mimeType: 'text/plain', hashes: { quickXorHash: hashOf(node.content) } }, '@microsoft.graph.downloadUrl': `${TRANSFER}/dl/${node.id}?tempauth=secret` }),
      ...(node.parentId === null ? { root: {} } : { parentReference: { driveId: 'drive-1', id: parent!.id, ...(withPath ? { path: `/drive/root:${pathOf(parent!)}` } : {}) } }),
      ...(node.permissions.length ? { shared: { scope: 'users' } } : {}),
      ...(node.deleted ? { deleted: { state: 'deleted' } } : {}),
    };
  }

  function isWithin(node: Node | undefined, folder: Node): boolean {
    return node !== undefined && (node === folder || (node.parentId !== null && isWithin(byId(node.parentId), folder)));
  }

  function removeTree(node: Node): void {
    for (const child of childrenOf(node.id)) removeTree(child);
    node.deleted = true;
    touch(node);
  }

  /** Stores content under a name, applying the conflict behavior; null when it conflicts. */
  function write(parentId: string, name: string, content: string, conflict: string): Node | null {
    const existing = childNamed(parentId, name);
    if (!existing) return create(parentId, name, false, content);
    if (conflict === 'rename') return create(parentId, freeName(parentId, name), false, content);
    if (conflict !== 'replace' || existing.folder) return null;
    existing.versions.unshift(existing.content);
    existing.content = content;
    return touch(existing);
  }

  function freeName(parentId: string, name: string): string {
    const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
    for (let n = 1; ; n++) {
      const candidate = `${name.slice(0, dot)} ${n}${name.slice(dot)}`;
      if (!childNamed(parentId, candidate)) return candidate;
    }
  }

  function copyTree(node: Node, parentId: string, name: string): Node {
    const copy = create(parentId, name, node.folder, node.content);
    for (const child of childrenOf(node.id)) if (child.id !== copy.id) copyTree(child, copy.id, child.name);
    return copy;
  }

  const ok = (json: unknown, status = 200, headers: Record<string, string> = {}) => new Response(json === null ? null : JSON.stringify(json), { status, headers });
  const fail = (status: number, code: string) => ok({ error: { code, message: 'synthetic failure' } }, status);
  const conflict = () => fail(409, 'nameAlreadyExists');

  function page(url: URL, items: unknown[], extra: Record<string, unknown> = {}): Response {
    const skip = Number(url.searchParams.get('skip') ?? 0);
    const next = new URL(url);
    next.searchParams.set('skip', String(skip + pageSize));
    return ok({ value: items.slice(skip, skip + pageSize), ...(skip + pageSize < items.length ? { '@odata.nextLink': next.href } : extra) });
  }

  function handle(call: FakeCall): Response {
    const url = new URL(call.url);
    if (url.href === TOKEN_URL) return ok(tokenResponse('test-access', 'rotated-refresh'));
    if (url.origin === TRANSFER) return transfer(call, url);
    if (!url.href.startsWith(GRAPH)) throw new Error(`fake drive: unexpected host ${url.host}`);
    if (call.headers.authorization !== 'Bearer test-access') return fail(401, 'InvalidAuthenticationToken');
    const body = (call.body ?? {}) as Record<string, any>;
    const path = url.pathname.slice('/v1.0'.length).replace(/^\/drives\/drive-1(?=\/|$)/, '/me/drive');

    if (path === '/me/drive') return ok({ id: 'drive-1', driveType: 'personal', owner: { user: { id: 'user-1', displayName: 'Alice Example' } }, quota: { total: 1000, used: 10, remaining: 990, deleted: 0, state: 'normal' } });
    if (path === '/me/drive/recent') return page(url, live().filter((node) => !node.folder).map((node) => describe(node)));
    if (path === '/me/drive/sharedWithMe') return page(url, [{ id: 'SHORTCUT!1', name: 'Team folder', remoteItem: { id: 'ROOT', folder: { childCount: 1 }, parentReference: { driveId: 'drive-1' } } }]);
    if (path.startsWith('/shares/u!')) {
      const node = byId(new URL(Buffer.from(path.split('/')[2]!.slice(2), 'base64url').toString()).pathname.slice(1).replace('%21', '!'));
      return node ? ok(describe(node)) : fail(404, 'itemNotFound');
    }

    // /me/drive/root[:/path[:]][/action] or /me/drive/items/{id}[/action…]
    const match = /^\/me\/drive\/(?:root(?::(\/.*?)(?::(?=\/)|$))?|items\/([^/:]+)(?::\/([^/:]+)(?::(?=\/)|$))?)(?:\/(.*))?$/.exec(path);
    if (!match) return fail(400, 'invalidRequest');
    const [, itemPath, rawId, childName, action = ''] = match;
    const node = rawId ? byId(decodeURIComponent(rawId)) : byPath(itemPath ?? '');
    if (action === 'restore') {
      const removed = state.nodes.find(({ id, deleted }) => deleted && id === decodeURIComponent(rawId!));
      if (!removed) return fail(404, 'itemNotFound');
      if (childNamed(body.parentReference?.id ?? removed.parentId, body.name ?? removed.name)) return conflict();
      const revive = (parent: Node) => { for (const child of state.nodes) if (child.deleted && child.parentId === parent.id) { child.deleted = false; revive(touch(child)); } };
      revive(removed);
      Object.assign(removed, { deleted: false, parentId: body.parentReference?.id ?? removed.parentId, name: body.name ?? removed.name });
      return ok(describe(touch(removed)));
    }
    if (!node) return fail(404, 'itemNotFound');
    const behavior = url.searchParams.get('@microsoft.graph.conflictBehavior') ?? 'replace';

    if (childName !== undefined) {
      const name = decodeURIComponent(childName);
      if (action === '' && call.method === 'GET') {
        const child = childNamed(node.id, name);
        return child ? ok(describe(child)) : fail(404, 'itemNotFound');
      }
      if (action === 'content' && call.method === 'PUT') {
        const written = write(node.id, name, toLatin1(call.body), behavior);
        return written ? ok(describe(written), 201) : conflict();
      }
      if (action === 'createUploadSession') {
        const wanted = body.item?.['@microsoft.graph.conflictBehavior'] ?? 'fail';
        if (wanted === 'fail' && childNamed(node.id, name)) return conflict();
        const key = `up${++state.seq}`;
        state.uploads[key] = { parentId: node.id, name, conflict: wanted, received: '' };
        return ok({ uploadUrl: `${TRANSFER}/up/${key}?tempauth=secret`, expirationDateTime: '2026-02-01T00:00:00Z' });
      }
      return fail(400, 'invalidRequest');
    }

    switch (`${call.method} ${action.split('/')[0]!.replace(/\(.*/, '')}`) {
      case 'GET ': return ok(describe(node));
      case 'GET children': return page(url, childrenOf(node.id).map((child) => describe(child)));
      case 'POST children': {
        if (childNamed(node.id, body.name)) return conflict();
        return ok(describe(create(node.id, body.name, true)), 201);
      }
      case 'GET search': {
        const query = decodeURIComponent(/search\(q='(.*)'\)/.exec(action)![1]!).replaceAll("''", "'").toLowerCase();
        // As in personal OneDrive: the folder is ignored and the whole drive is searched.
        return page(url, live().filter((item) => item.name.toLowerCase().includes(query)).map((item) => describe(item)));
      }
      case 'PATCH ': {
        const parentId = body.parentReference?.id ?? node.parentId;
        const name = body.name ?? node.name;
        if (isWithin(byId(parentId), node)) return fail(400, 'invalidRequest');
        const other = childNamed(parentId, name);
        if (other && other !== node) return conflict();
        Object.assign(node, { parentId, name });
        return ok(describe(touch(node)));
      }
      case 'DELETE ':
        removeTree(node);
        return ok(null, 204);
      case 'POST copy': {
        const name = body.name ?? node.name;
        if (isWithin(byId(body.parentReference.id), node)) return fail(400, 'invalidRequest');
        const key = `cp${++state.seq}`;
        state.copies[key] = childNamed(body.parentReference.id, name)
          ? { status: 'failed', error: { code: 'nameAlreadyExists' } }
          : { status: 'completed', percentageComplete: 100, resourceId: copyTree(node, body.parentReference.id, name).id };
        return ok(null, 202, { location: `${TRANSFER}/monitor/${key}?tempauth=secret` });
      }
      case 'GET content': return ok(null, 302, { location: `${TRANSFER}/dl/${node.id}?tempauth=secret` });
      case 'GET delta': {
        const since = Number(url.searchParams.get('token') ?? 0);
        const within = (item: Node): boolean => item.id === node.id || (item.parentId !== null && within(state.nodes.find(({ id }) => id === item.parentId)!));
        const changed = state.nodes.filter((item) => item.seq > since && within(item) && (since > 0 || !item.deleted)).sort((a, b) => a.seq - b.seq);
        const deltaLink = new URL(`${url.origin}${url.pathname}`);
        deltaLink.searchParams.set('token', String(state.seq));
        return page(url, changed.map((item) => describe(item, false)), { '@odata.deltaLink': deltaLink.href });
      }
      case 'GET versions': {
        const [, id, sub] = action.split('/');
        const all = [node.content, ...node.versions];
        if (id && sub === 'content') return ok(null, 302, { location: `${TRANSFER}/dl/${node.id}/${id}?tempauth=secret` });
        return page(url, all.map((content, index) => ({ id: `${all.length - index}.0`, size: content.length, lastModifiedDateTime: node.modified, lastModifiedBy: { user: { displayName: 'Alice Example' } } })));
      }
      case 'POST versions': {
        const wanted = Number.parseInt(action.split('/')[1]!, 10);
        const all = [node.content, ...node.versions];
        const content = all[all.length - wanted];
        if (content === undefined) return fail(404, 'itemNotFound');
        node.versions.unshift(node.content);
        node.content = content;
        touch(node);
        return ok(null, 204);
      }
      case 'GET permissions': return page(url, [...node.permissions, { id: 'owner', roles: ['owner'], link: { webUrl: 'https://1drv.example.com/item' }, grantedToV2: { user: { displayName: 'Alice Example' } } }]);
      case 'POST createLink': {
        const permission = { id: `perm${++state.seq}`, roles: [body.type === 'edit' ? 'write' : 'read'], link: { type: body.type, scope: body.scope, webUrl: `https://1drv.example.com/${node.id}` }, hasPassword: body.password !== undefined, ...(body.expirationDateTime ? { expirationDateTime: body.expirationDateTime } : {}) };
        node.permissions.push(permission);
        return ok(permission, 201);
      }
      case 'POST invite': {
        const added = body.recipients.map((recipient: { email: string }) => ({ id: `perm${++state.seq}`, roles: body.roles, invitation: { email: recipient.email, signInRequired: body.requireSignIn }, grantedToV2: { user: { displayName: 'Bob Example' } } }));
        node.permissions.push(...added);
        return ok({ value: added });
      }
      case 'PATCH permissions': case 'DELETE permissions': {
        const index = node.permissions.findIndex(({ id }) => id === decodeURIComponent(action.split('/')[1]!));
        if (index < 0) return fail(404, 'itemNotFound');
        if (call.method === 'DELETE') node.permissions.splice(index, 1);
        else Object.assign(node.permissions[index]!, body);
        return call.method === 'DELETE' ? ok(null, 204) : ok(node.permissions[index]);
      }
      default: return fail(400, 'invalidRequest');
    }
  }

  function transfer(call: FakeCall, url: URL): Response {
    if (call.headers.authorization) return fail(401, 'unauthenticated');
    const [, kind, rawKey = '', version] = url.pathname.split('/');
    const key = decodeURIComponent(rawKey);
    if (kind === 'monitor') return ok(state.copies[key], 200);
    if (kind === 'dl') {
      const node = byId(key);
      if (!node) return fail(404, 'itemNotFound');
      const all = [node.content, ...node.versions];
      const content = version ? all[all.length - Number.parseInt(version, 10)] : node.content;
      return content === undefined ? fail(404, 'itemNotFound') : new Response(Buffer.from(content, 'latin1'));
    }
    const upload = state.uploads[key];
    if (!upload) return fail(404, 'itemNotFound');
    if (call.method === 'DELETE') {
      delete state.uploads[key];
      return ok(null, 204);
    }
    const status = () => ({ expirationDateTime: '2026-02-01T00:00:00Z', nextExpectedRanges: [`${upload.received.length}-`] });
    if (call.method === 'GET') return ok(status());
    const [, start, end, total] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(call.headers['content-range'] ?? '')?.map(Number) ?? [];
    const bytes = toLatin1(call.body);
    if (start === undefined || end === undefined || total === undefined || end - start + 1 !== bytes.length) return fail(400, 'invalidRequest');
    if (start !== upload.received.length) return fail(416, 'invalidRange');
    if (end + 1 < total && bytes.length % FRAGMENT !== 0) return fail(400, 'invalidRequest');
    upload.received += bytes;
    if (upload.received.length < total) return ok(status(), 202);
    const written = write(upload.parentId, upload.name, upload.received, upload.conflict);
    if (!written) return conflict();
    delete state.uploads[key];
    return ok(describe(written), 201);
  }

  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const call: FakeCall = {
      method: init.method ?? 'GET',
      url: String(input instanceof Request ? input.url : input),
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body ?? null,
    };
    calls.push(call);
    return hooks.intercept?.(call) ?? handle(call);
  }) as typeof globalThis.fetch;

  /** Creates a file, and any missing folder above it. A path ending in `/` creates a folder. */
  function add(path: string, content = ''): string {
    const names = path.split('/').filter(Boolean);
    let parent = byId('ROOT')!;
    names.forEach((name, index) => {
      const isFolder = index < names.length - 1 || path.endsWith('/');
      parent = childNamed(parent.id, name) ?? create(parent.id, name, isFolder, isFolder ? '' : content);
    });
    return parent.id;
  }

  /** Changes a file as another device would. */
  function edit(path: string, content: string): void {
    const node = byPath(path)!;
    node.versions.unshift(node.content);
    node.content = content;
    touch(node);
  }

  return {
    fetch, calls, state, hooks, add, edit,
    read: (path: string) => byPath(path)?.content ?? null,
    exists: (path: string) => byPath(path) !== undefined,
    remove: (path: string) => removeTree(byPath(path)!),
  };
}

function hashOf(content: string): string {
  const hash = createQuickXorHash();
  hash.update(Buffer.from(content, 'latin1'));
  return hash.digest();
}

function toLatin1(body: unknown): string {
  return body instanceof Uint8Array ? Buffer.from(body).toString('latin1') : '';
}
