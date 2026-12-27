import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driveCli } from '../helpers/drive-cli.ts';

const names = (items: { name: string }[]) => items.map(({ name }) => name);

test('ls lists the root or a folder across pages, by path, id or sharing link', async (t) => {
  const { drive, json, run } = driveCli(t, { pageSize: 2 });
  for (const name of ['a.txt', 'b.txt', 'c.txt', 'Sub 100%/d.txt']) drive.add(`/My docs/${name}`, 'x');
  const folderId = drive.add('/My docs/');

  assert.deepEqual(names(await json('ls')), ['My docs']);
  const expected = ['a.txt', 'b.txt', 'c.txt', 'Sub 100%'];
  for (const target of ['/My docs', 'My docs/', `id:${folderId}`, `id:drive-1/${folderId}`, `https://1drv.example.com/${folderId}`]) {
    assert.deepEqual(names(await json('ls', target)), expected, target);
  }
  drive.calls.length = 0;
  assert.deepEqual(names(await json('ls', '/My docs', '--limit', '2')), ['a.txt', 'b.txt']);
  assert.equal(drive.calls.filter(({ url }) => url.includes('/children')).length, 1, 'stops paging at the limit');

  const human = await run('ls', '/My docs');
  assert.match(human.stdout, /Sub 100%\/\s+id:ITEM!/);
  assert.equal((await run('ls', '')).code, 2, 'an unset variable is not the root');
  assert.equal((await run('stat', 'id:..')).code, 2);
  assert.equal((await run('ls', '/My docs/a.txt')).code, 2);
  assert.equal((await run('ls', '/missing')).code, 5);
  assert.equal((await run('ls', '/a/../b')).code, 2);
  assert.equal((await run('ls', '/empty/')).code, 5);
});

test('stat maps the item and never exposes its download link', async (t) => {
  const { drive, json, run } = driveCli(t);
  drive.add('/My docs/Sub 100%/d.txt', 'hello');
  const item = await json('stat', '/My docs/Sub 100%/d.txt');
  assert.deepEqual({ ...item, id: 0, parentId: 0, eTag: 0, webUrl: 0 }, {
    id: 0, ref: `id:${item.id}`, driveId: 'drive-1', parentId: 0, name: 'd.txt', path: '/My docs/Sub 100%/d.txt', kind: 'file', size: 5, mimeType: 'text/plain', quickXorHash: 'aCgDG9jwBgAAAAAABQAAAAAAAAA=', childCount: null,
    createdAt: '2026-01-01T10:00:00.000Z', modifiedAt: '2026-01-01T10:00:00.000Z', webUrl: 0, eTag: 0, isShared: false, remote: null,
  });
  const root = await json('stat', '/');
  assert.deepEqual([root.path, root.kind, root.parentId], ['/', 'folder', null]);
  const human = await run('stat', '/My docs/Sub 100%/d.txt');
  assert.match(human.stdout, /size\s+5 B/);
  assert.doesNotMatch(human.stdout, /tempauth/);
});

test('tree goes down to --depth', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/a/b/c/deep.txt');
  drive.add('/z.txt');
  assert.equal((await run('tree', '--depth', '2')).stdout, 'a/\n  b/\nz.txt\n');
  assert.deepEqual((await json('tree', '/a')).map((item: any) => [item.name, item.depth]), [['b', 1], ['c', 2], ['deep.txt', 3]]);
  assert.equal((await run('tree', '--depth', '0')).code, 2);
});

test('search quotes the query and can stay inside a folder', async (t) => {
  const { drive, json, run } = driveCli(t);
  drive.add("/a/it's 50% & done.txt");
  drive.add("/b/it's.txt");
  assert.deepEqual(names(await json('search', "it's")), ["it's 50% & done.txt", "it's.txt"]);
  assert.deepEqual(names(await json('search', "it's 50% &")), ["it's 50% & done.txt"]);
  const inB = drive.add('/b/');
  for (const folder of ['/b', '/B/', `id:${inB}`, `id:drive-1/${inB}`, `https://1drv.example.com/${inB}`]) assert.deepEqual(names(await json('search', "it's", '--in', folder)), ["it's.txt"], folder);
  assert.equal((await json('search', "it's", '--in', '/')).length, 2);
  assert.match((await run('search', "it's", '--limit', '1')).stdout, /\/a\/it's 50% & done\.txt/);
  assert.equal((await run('search', ' ')).code, 2);
  assert.equal((await run('search', 'x', '--limit', 'many')).code, 2);
});

test('recent and shared list; a shared folder opens in its own drive', async (t) => {
  const { drive, json } = driveCli(t);
  drive.add('/a.txt');
  assert.deepEqual(names(await json('recent')), ['a.txt']);
  const [shared] = await json('shared', 'list');
  assert.deepEqual([shared.name, shared.kind, shared.remote], ['Team folder', 'folder', { driveId: 'drive-1', id: 'ROOT' }]);
  assert.deepEqual(names(await json('ls', `id:${shared.remote.driveId}/${shared.remote.id}`)), ['a.txt']);
});

test('shared folders of another drive work through their shortcut, and every printed id can be used', async (t) => {
  const { drive, json, run } = driveCli(t);
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const shortcut = { id: 'S!1', name: 'Team', parentReference: { driveId: 'drive-1', id: 'ROOT', path: '/drive/root:' }, remoteItem: { id: 'D2!1', folder: { childCount: 1 }, parentReference: { driveId: 'drive-2' } } };
  const plan = { id: 'D2!5', name: 'the  plan.txt', size: 1_048_575, file: {}, parentReference: { driveId: 'drive-2', id: 'D2!1', path: '/drives/drive-2/root:/Private' } };
  const revoked = { ...shortcut, id: 'S!2', name: 'Revoked', remoteItem: { ...shortcut.remoteItem, id: 'D2!9' } };
  const answers: Record<string, Response> = {};
  drive.hooks.intercept = ({ url }) => {
    const path = decodeURIComponent(new URL(url).pathname).slice('/v1.0'.length);
    Object.assign(answers, {
      '/me/drive/items/ROOT/children': answer({ value: [revoked, shortcut] }),
      '/me/drive/root:/Team': answer(shortcut),
      '/me/drive/items/S!1': answer(shortcut),
      '/drives/drive-2/items/D2!1/children': answer({ value: [plan] }),
      '/drives/drive-2/items/D2!9/children': answer({ error: { code: 'accessDenied' } }, 403),
      '/drives/drive-2/items/D2!1:/the  plan.txt': answer(plan),
      '/drives/drive-2/items/D2!5': answer(plan),
    });
    return answers[path] ?? (path.startsWith('/drives/drive-2/') ? answer({ error: { code: 'itemNotFound' } }, 404) : undefined);
  };
  // The shortcut's own id: removing it must not remove the shared folder.
  assert.deepEqual((await json('ls')).map(({ ref }: any) => ref), ['id:S!2', 'id:S!1']);
  const [child] = await json('ls', 'id:S!1');
  assert.deepEqual([child.ref, child.path], ['id:drive-2/D2!5', null]);
  for (const target of [child.ref, '/Team/the  plan.txt']) assert.equal((await json('stat', target)).id, 'D2!5', target);
  assert.match((await run('ls', '/Team')).stdout, /^1\.0 MB .* the {2}plan\.txt +id:drive-2\/D2!5$/m);
  assert.equal((await run('stat', '/Team/missing')).code, 5);

  const tree = await run('tree');
  assert.equal(tree.stdout, 'Revoked/\nTeam/\n  the  plan.txt\n');
  assert.match(tree.stderr, /Skipped Revoked\//);
});
