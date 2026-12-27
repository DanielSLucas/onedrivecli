import { createQuickXorHash } from '../../src/transfer/hash.ts';
import { TOKEN_URL, tokenResponse } from './fake-auth.ts';

// A stateful stand-in for the endpoints of OneDrive on the web that the CLI uses, with invented data.
// It follows what the real service was seen doing (docs/web-api.md), including its oddities.

const ORIGIN = 'https://my.microsoftpersonalcontent.com';
const DRIVE_API = '/_api/v2.0';
const SITE = '/personal/drive-1';
const LIBRARY = `${SITE}/Documents`;
const TRANSFER = 'https://transfer.example.test';
const TIME = '2026-01-01T10:00:00Z';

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
  nodeId: string;
  received: string;
}

export interface FakeState {
  nodes: Node[];
  uploads: Record<string, Upload>;
  copies: Record<string, string[]>;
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
  const byPath = (path: string, start = byId('ROOT')) => path.split('/').filter(Boolean).reduce<Node | undefined>((node, name) => node && childNamed(node.id, decodeURIComponent(name)), start);

  function create(parentId: string, name: string, folder: boolean, content = ''): Node {
    const node: Node = { id: `ITEM!${state.seq + 1}`, parentId, name, folder, content, modified: TIME, versions: [], permissions: [], deleted: false, seq: 0 };
    state.nodes.push(node);
    return touch(node);
  }

  function pathOf(node: Node): string {
    return node.parentId === null ? '' : `${pathOf(state.nodes.find(({ id }) => id === node.parentId)!)}/${node.name}`;
  }

  function describe(node: Node, withPath = true): Record<string, unknown> {
    const parent = state.nodes.find(({ id }) => id === node.parentId);
    return {
      id: node.id, name: node.name, size: node.content.length, eTag: `"${node.id},${node.seq}"`,
      createdDateTime: node.created ?? TIME, lastModifiedDateTime: node.modified, webUrl: `https://onedrive.example.com/${encodeURIComponent(node.id)}`,
      ...(node.folder ? { folder: { childCount: childrenOf(node.id).length } } : { file: { mimeType: 'text/plain', hashes: { quickXorHash: hashOf(node.content) } }, '@content.downloadUrl': `${TRANSFER}/dl/${node.id}?tempauth=secret` }),
      ...(node.parentId === null ? { root: {} } : { parentReference: { driveId: 'drive-1', id: parent!.id, ...(withPath ? { path: `/drives/drive-1/root:${pathOf(parent!)}` } : {}) } }),
      sharepointIds: { siteUrl: ORIGIN + SITE, listId: 'list-1', listItemId: node.id, listItemUniqueId: node.id },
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

  /** Stores content under a name; null when the name is taken. */
  function write(parentId: string, name: string, content: string, conflict: 'fail' | 'rename' | 'replace'): Node | null {
    const existing = childNamed(parentId, name);
    if (!existing) return create(parentId, name, false, content);
    if (conflict === 'rename') return create(parentId, freeName(parentId, name), false, content);
    if (conflict !== 'replace' || existing.folder) return null;
    return replaceContent(existing, content);
  }

  function replaceContent(node: Node, content: string): Node {
    node.versions.unshift(node.content);
    node.content = content;
    return touch(node);
  }

  function freeName(parentId: string, name: string, open = ' ('): string {
    const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
    for (let n = 1; ; n++) {
      const candidate = `${name.slice(0, dot)}${open}${n})${name.slice(dot)}`;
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
    if (url.origin !== ORIGIN) throw new Error(`fake drive: unexpected host ${url.host}`);
    if (call.headers.authorization !== 'Bearer test-access') return fail(401, 'InvalidAuthenticationToken');
    const body = (call.body ?? {}) as Record<string, any>;
    if (url.pathname.startsWith(`${SITE}/_api/`)) return site(call, url, body);
    if (!url.pathname.startsWith(DRIVE_API)) return fail(400, 'invalidRequest');
    const path = url.pathname.slice(DRIVE_API.length).replace(/^\/drives\/drive-1(?=\/|$)/, '/drive').replace(/^\/drive\/root\//, '/drive/items/root/');

    if (path === '/drive') return ok({ id: 'drive-1', driveType: 'personal', owner: { user: { id: 'user-1', displayName: 'Alice Example' } }, quota: { total: 1000, used: 10, remaining: 990, deleted: 0, state: 'normal' } });
    if (path === '/drive/recent') return page(url, live().filter((node) => !node.folder).map((node) => describe(node)));
    if (path === '/drive/sharedWithMe') return page(url, [{ id: 'SHORTCUT!1', name: 'Team folder', remoteItem: { id: 'ROOT', folder: { childCount: 1 }, parentReference: { driveId: 'drive-1' } } }]);
    if (path.startsWith('/shares/u!')) {
      const node = byId(new URL(Buffer.from(path.split('/')[2]!.slice(2), 'base64url').toString()).pathname.slice(1).replace('%21', '!'));
      return node ? ok(describe(node)) : fail(404, 'itemNotFound');
    }

    // /drive/root[:/path[:]][/action] or /drive/items/{id}[/action…]
    const match = /^\/drive\/(?:root(?::(\/.*?)(?::(?=\/)|$))?|items\/([^/:]+)(?::(\/.+)|(?:\/(.*))?)?)$/.exec(path);
    if (!match) return fail(400, 'invalidRequest');
    const [, itemPath, rawId, relativePath, action = ''] = match;
    const start = rawId ? byId(decodeURIComponent(rawId)) : byPath(itemPath ?? '');
    const node = relativePath ? start && byPath(relativePath, start) : start;
    if (action === 'restore') {
      const removed = state.nodes.find(({ id, deleted }) => deleted && id === decodeURIComponent(rawId!));
      if (!removed) return node ? conflict() : fail(404, 'itemNotFound');
      if (!byId(removed.parentId!)) return fail(404, 'itemNotFound');
      // A folder or a name in the request are ignored, and whoever has the name now loses it.
      const holder = childNamed(removed.parentId!, removed.name);
      if (holder) touch(holder).name = freeName(removed.parentId!, removed.name, '(');
      const revive = (parent: Node) => { for (const child of state.nodes) if (child.deleted && child.parentId === parent.id) { child.deleted = false; revive(touch(child)); } };
      revive(removed);
      removed.deleted = false;
      return ok(describe(touch(removed)));
    }
    if (!node) return fail(404, 'itemNotFound');
    switch (`${call.method} ${action.split('/')[0]!.replace(/\(.*/, '')}`) {
      case 'GET ': return ok(describe(node));
      case 'GET children': return page(url, childrenOf(node.id).map((child) => describe(child)));
      case 'DELETE ':
        removeTree(node);
        return ok(null, 204);
      case 'GET content': return ok(null, 302, { location: `${TRANSFER}/dl/${node.id}?tempauth=secret` });
      case 'GET delta': {
        const token = url.searchParams.get('token') ?? 0;
        const since = token === 'latest' ? state.seq : Number(token);
        const within = (item: Node): boolean => item.id === node.id || (item.parentId !== null && within(state.nodes.find(({ id }) => id === item.parentId)!));
        // The first listing is of the folder; after that, changes come from the whole drive.
        const changed = state.nodes.filter((item) => item.seq > since && (since > 0 || (within(item) && !item.deleted))).sort((a, b) => a.seq - b.seq);
        const deltaLink = new URL(`${url.origin}${url.pathname}`);
        deltaLink.searchParams.set('token', String(state.seq));
        return page(url, changed.map((item) => describe(item, !item.deleted)), { '@odata.deltaLink': deltaLink.href });
      }
      case 'GET versions': {
        const [, id, sub] = action.split('/');
        return id && sub === 'content' ? ok(null, 302, { location: `${TRANSFER}/dl/${node.id}/${id}?tempauth=secret` }) : fail(400, 'invalidRequest');
      }
      case 'GET permissions': return page(url, [...node.permissions, { id: 'owner', roles: ['owner'], link: { webUrl: 'https://1drv.example.com/item' }, grantedToV2: { user: { displayName: 'Alice Example' } } }]);
      case 'POST createLink': {
        if (body.type !== 'embed') return fail(400, 'invalidRequest');
        return ok(addLink(node, 'embed', 'anonymous', body.password !== undefined, body.expirationDateTime), 201);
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

  function addLink(node: Node, type: string, scope: string, hasPassword: boolean, expiration?: string | null): Record<string, unknown> {
    const permission = { id: `perm${++state.seq}`, roles: [type === 'edit' ? 'write' : 'read'], link: { type, scope, webUrl: `https://1drv.example.com/${node.id}` }, hasPassword, ...(expiration ? { expirationDateTime: expiration } : {}) };
    node.permissions.push(permission);
    return permission;
  }

  const siteFail = (status: number, code: string) => ok({ 'odata.error': { code, message: { lang: 'en-US', value: 'synthetic failure' } } }, status);
  const nameTaken = () => siteFail(400, '-2130575257, Microsoft.SharePoint.SPException');
  const noFile = () => siteFail(404, '-2130575338, Microsoft.SharePoint.SPException');

  /** The SharePoint side: files by server path, with parameters as `@a1='text'` in the query. */
  function site(call: FakeCall, url: URL, body: Record<string, any>): Response {
    const method = decodeURIComponent(url.pathname.slice(`${SITE}/_api/`.length));
    const value = (name: string) => url.searchParams.get(name)?.replace(/^'(.*)'$/s, '$1').replaceAll("''", "'") ?? '';
    const atPath = (path: string) => (path === LIBRARY ? byId('ROOT') : path.startsWith(`${LIBRARY}/`) ? byPath(encodeURI(path.slice(LIBRARY.length)).replaceAll('#', '%23').replaceAll('?', '%3F')) : undefined);
    const split = (path: string) => ({ parent: atPath(path.slice(0, path.lastIndexOf('/'))), name: path.slice(path.lastIndexOf('/') + 1) });
    const literal = (name: string) => new RegExp(`${name}=(?:guid')?([^,)']+)`).exec(method)?.[1] ?? '';

    if (method === 'web/folders/AddUsingPath(DecodedUrl=@a1,overwrite=@a2)') {
      const { parent, name } = split(value('@a1'));
      if (!parent) return noFile();
      return childNamed(parent.id, name) ? nameTaken() : ok({ Name: create(parent.id, name, true).name });
    }
    if (method.startsWith('web/GetFolderByServerRelativePath(DecodedUrl=@a1)/Files/')) {
      const folder = atPath(value('@a1'));
      if (!folder?.folder) return noFile();
      const conflict = /EnsureUniqueFileName=(@a3|true)/.test(method) ? 'rename' : /Overwrite=@a3/.test(method) && value('@a3') === 'true' ? 'replace' : 'fail';
      const written = write(folder.id, value('@a2'), toLatin1(call.body), conflict);
      if (!written) return nameTaken();
      if (method.includes('/StartUploadFile(')) state.uploads[literal('uploadId')] = { nodeId: written.id, received: '' };
      return ok({ Name: written.name });
    }
    if (method === 'web/GetListItemUsingPath(DecodedUrl=@a1)/versions') {
      const node = atPath(value('@a1'));
      if (!node) return noFile();
      const all = [node.content, ...node.versions];
      return ok({ value: all.map((content, index) => ({ VersionLabel: `${all.length - index}.0`, Created: node.modified, IsCurrentVersion: index === 0, CreatedBy: { Title: 'Alice Example' }, SMTotalFileStreamSize: String(node.content.length), FileVersion: index === 0 ? null : { Length: String(content.length) } })) });
    }
    if (method.startsWith('web/GetFileByServerRelativePath(DecodedUrl=@a1)/')) {
      const node = atPath(value('@a1'));
      if (!node || node.folder) return noFile();
      if (method.endsWith('/versions/RestoreByLabel(versionLabel=@a2)')) {
        const all = [node.content, ...node.versions];
        const content = all[all.length - Number.parseInt(value('@a2'), 10)];
        if (content === undefined) return noFile();
        replaceContent(node, content);
        return ok({ 'odata.null': true });
      }
      return upload(node, /\/(\w+)\(uploadId=/.exec(method)?.[1] ?? '', literal('uploadId'), Number(literal('fileOffset')), toLatin1(call.body));
    }
    if (method === 'web/GetListUsingPath(DecodedUrl=@a1)/RenderListDataAsStream') {
      const wanted = (/<Value Type="Text">(.*?)<\/Value>/.exec(body.parameters.ViewXml)?.[1] ?? '').replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(code)).toLowerCase();
      const skip = Number(url.searchParams.get('p_ID') ?? 0);
      const window = live().filter(({ parentId }) => parentId !== null);
      const rows = window.slice(skip, skip + pageSize).filter(({ name }) => name.toLowerCase().includes(wanted));
      // A page covers a stretch of the list, so it may have no match and still be followed by another.
      return ok({ Row: rows.map((node) => ({ FileRef: LIBRARY + pathOf(node) })), ...(skip + pageSize < window.length ? { NextHref: `?Paged=TRUE&p_ID=${skip + pageSize}` } : {}) });
    }
    if (method.startsWith('web/Lists(@a1)/GetItemById(@a2)')) {
      const node = byId(value('@a2'));
      if (!node) return noFile();
      if (method.endsWith('/ShareLink')) {
        const { linkKind, scope, role, password, expiration } = body.request.settings;
        if (password && linkKind !== 6) return siteFail(400, '-4, System.InvalidOperationException');
        // The kind decides what a plain link allows, whatever the role says.
        const type = linkKind === 6 ? (role === 2 ? 'edit' : 'view') : linkKind === 5 ? 'edit' : 'view';
        return ok({ sharingLinkInfo: { ShareId: addLink(node, type, scope === 2 ? 'users' : 'anonymous', Boolean(password), expiration).id } });
      }
      if (call.headers['x-http-method'] !== 'MERGE') return siteFail(400, 'invalidRequest');
      const other = childNamed(node.parentId!, body.FileLeafRef);
      if (other && other !== node) return nameTaken();
      node.name = node.folder ? body.FileLeafRef : body.FileLeafRef.replace(/(\.[^.]*)?$/, /(\.[^.]*)?$/.exec(node.name)![0]);
      touch(node);
      return ok(null, 204);
    }
    if (method === 'SP.MoveCopyUtil.MoveFileByPath(overwrite=@a1)') {
      const node = atPath(body.srcPath.DecodedUrl.slice(ORIGIN.length));
      const { parent, name } = split(body.destPath.DecodedUrl.slice(ORIGIN.length));
      if (!node || node.folder || !parent) return noFile();
      const other = childNamed(parent.id, name);
      if (other && other !== node) return nameTaken();
      Object.assign(node, { parentId: parent.id, name });
      touch(node);
      return ok({ 'odata.null': true });
    }
    if (method === 'site/CreateCopyJobs') {
      const node = atPath(decodeURIComponent(new URL(body.exportObjectUris[0]).pathname));
      const folder = atPath(decodeURIComponent(new URL(body.destinationUri).pathname));
      if (!node || !folder || isWithin(folder, node)) return siteFail(500, '-2147213276, Microsoft.SharePoint.Deployment.SPMigrationQosException');
      const name = decodeURIComponent(body.options.CustomizedItemName?.[0] ?? encodeURIComponent(node.name));
      const JobId = `job${++state.seq}`;
      const taken = childNamed(folder.id, name) !== undefined;
      if (!taken && body.options.IsMoveMode) touch(Object.assign(node, { parentId: folder.id, name }));
      else if (!taken) copyTree(node, folder.id, name);
      state.copies[JobId] = [{ Event: 'JobQueued' }, { Event: 'JobStart' }, taken ? { Event: 'JobError', ErrorCode: -2147024713 } : { Event: 'JobFinishedObjectInfo' }, { Event: 'JobEnd' }].map((event) => JSON.stringify(event));
      return ok({ value: [{ EncryptionKey: 'key', JobId, JobQueueUri: 'https://queue.example.test/' }] });
    }
    if (method === 'site/GetCopyJobProgress') {
      const Logs = state.copies[body.copyJobInfo.JobId] ?? [];
      state.copies[body.copyJobInfo.JobId] = [];
      return ok({ JobState: 0, Logs });
    }
    return siteFail(400, 'invalidRequest');
  }

  function upload(node: Node, method: string, id: string, offset: number, bytes: string): Response {
    if (method === 'StartUpload') {
      state.uploads[id] = { nodeId: node.id, received: bytes };
      return ok({ value: String(bytes.length) });
    }
    const current = state.uploads[id];
    if (current?.nodeId !== node.id) return siteFail(500, '-2146232832, Microsoft.SharePoint.Utilities.SPBITSSessionNotFoundException');
    const isNew = node.content === '' && node.versions.length === 0;
    switch (method) {
      case 'GetUploadStatus': return ok({ ExpectedContentRange: `${current.received.length}-18446744073709551614`, ExpirationDateTime: '2026-02-01T00:00:00Z', UploadId: id });
      case 'CancelUpload':
        delete state.uploads[id];
        if (isNew) removeTree(node);
        return ok({ 'odata.null': true });
      case 'ContinueUpload': case 'FinishUpload':
        // A wrong offset is accepted, and damages the file.
        current.received = current.received.slice(0, offset).padEnd(offset, '\0') + bytes;
        if (method === 'ContinueUpload') return ok({ value: String(current.received.length) });
        delete state.uploads[id];
        if (isNew) touch(Object.assign(node, { content: current.received }));
        else replaceContent(node, current.received);
        return ok({ Name: node.name });
      default: return siteFail(400, 'invalidRequest');
    }
  }

  function transfer(call: FakeCall, url: URL): Response {
    if (call.headers.authorization) return fail(401, 'unauthenticated');
    const [, kind, rawKey = '', version] = url.pathname.split('/');
    const node = kind === 'dl' ? byId(decodeURIComponent(rawKey)) : undefined;
    if (!node) return fail(404, 'itemNotFound');
    const all = [node.content, ...node.versions];
    const content = version ? all[all.length - Number.parseInt(version, 10)] : node.content;
    return content === undefined ? fail(404, 'itemNotFound') : new Response(Buffer.from(content, 'latin1'));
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
    replaceContent(byPath(path)!, content);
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
