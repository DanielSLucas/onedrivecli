import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { driveCli } from '../helpers/drive-cli.ts';
import { runTestCli } from '../helpers/cli.ts';

const byId = <T extends { id: string }>(items: T[]) => items.toSorted((a, b) => (a.id < b.id ? -1 : 1));

test('ls, tree and stat give offline what they give online, without network or login', async (t) => {
  const { home, drive, json } = driveCli(t);
  for (const path of ['/Docs/Sub/deep/x.txt', '/Docs/a.txt', "/Docs/50% d'água #1.txt", '/z.txt', '/Empty/']) drive.add(path, 'x');
  const id = drive.add('/Docs/');
  await json('sync');
  const commands = [['ls'], ['ls', '/docs'], ['ls', 'Docs/'], ['ls', `id:${id}`], ['ls', '/Empty'], ['tree'], ['tree', '/Docs', '--depth', '1'], ['tree', '--depth', '9'],
    ['stat', '/'], ['stat', '/DOCS'], ['stat', "/Docs/50% d'água #1.txt"], ['stat', `id:${id}`], ['ls', 'id:root']];
  const online = [];
  for (const command of commands) online.push(await json(...command));

  rmSync(join(home, 'accounts', 'default', 'refresh_token'));
  drive.calls.length = 0;
  for (const [index, command] of commands.entries()) {
    const run = await runTestCli(['--store', home, '--json', '--read-only', ...command, '--offline'], { env: {}, fetch: drive.fetch });
    assert.equal(run.code, 0, run.stdout);
    const { data, isPartial } = JSON.parse(run.stdout);
    const expected: unknown = online[index];
    assert.deepEqual(Array.isArray(data) ? byId(data) : data, Array.isArray(expected) ? byId(expected) : expected, command.join(' '));
    assert.equal(isPartial, false);
    assert.equal(run.stderr, '');
  }
  assert.equal(drive.calls.length, 0, 'no request at all');
});

test('offline listings are ordered like online ones, with parents before children, and respect --limit', async (t) => {
  const { drive, run, json } = driveCli(t);
  for (const path of ['/b.txt', '/a-b.txt', '/a.txt', '/Á.txt', '/10.txt', '/9.txt', '/_u.txt', '/Zeta/x.txt', '/alfa/', '/Beta/']) drive.add(path);
  await json('sync');
  const names = (items: any[]) => items.map(({ name }) => name);
  const sorted = ['alfa', 'Beta', 'Zeta', '_u.txt', '10.txt', '9.txt', 'a.txt', 'Á.txt', 'a-b.txt', 'b.txt'];
  assert.deepEqual(names(await json('ls', '--offline')), sorted);
  assert.deepEqual(names(await json('ls', '--offline', '--limit', '2')), sorted.slice(0, 2));
  assert.match((await run('tree', '--offline')).stdout, /^alfa\/\nBeta\/\nZeta\/\n {2}x\.txt\n_u\.txt\n/);
  assert.match((await run('ls', '--offline')).stdout, /^size +modifiedAt +name +id\n- +.* alfa\/ +id:ITEM!/);
  assert.match((await run('stat', '/a.txt', '--offline')).stdout, /^path +\/a\.txt$/m);
});

test('deleted items, items never synced and wrong targets are clear errors', async (t) => {
  const { drive, run, json } = driveCli(t);
  for (const command of ['ls', 'tree', 'stat']) {
    const none = await run(command, '/', '--offline');
    assert.deepEqual([none.code, none.stderr], [5, 'onedrivecli: No local data for this account yet. Run "onedrivecli sync" first.\n']);
  }
  const file = drive.add('/Docs/a.txt', 'x');
  drive.add('/Docs/b.txt', 'x');
  drive.add('/Other/c.txt', 'x');
  await json('sync', '--folder', '/Docs');
  drive.remove('/Docs/a.txt');
  await json('sync', '--folder', '/Docs');
  assert.deepEqual((await json('ls', '/Docs', '--offline')).map(({ path }: any) => path), ['/Docs/b.txt']);
  assert.equal((await json('tree', '/Docs', '--offline')).length, 1);
  for (const target of ['/Docs/a.txt', `id:${file}`, '/Other', '/', '/Docs/none/x', 'id:nope', `id:drive-9/${drive.add('/Docs/')}`]) {
    const missing = await run('stat', target, '--offline');
    assert.equal(missing.code, 5, target);
    assert.match(missing.stderr, /not in the local store.*sync --folder/);
  }
  assert.equal((await run('ls', '/Docs/b.txt', '--offline')).code, 2);
  assert.equal((await run('stat', 'https://1drv.example.com/x', '--offline')).code, 2);
  assert.equal((await run('stat', 'id:', '--offline')).code, 2);
  assert.equal((await run('stat', '--offline')).code, 2);
  assert.equal((await run('ls', '/Docs', '--offline', '--limit', '0')).code, 2);
});

test('an unfinished sync is reported, unless another one covers the folder', async (t) => {
  const { drive, run, json } = driveCli(t, { pageSize: 3 });
  for (const path of ['/Docs/a.txt', '/Docs/b.txt', '/c.txt', '/d.txt']) drive.add(path, 'x');
  let pages = 0;
  drive.hooks.intercept = ({ url }) => (url.includes('/delta') && ++pages === 2 ? new Response(null, { status: 500 }) : undefined);
  assert.equal((await run('sync')).code, 7);
  drive.hooks.intercept = null;
  for (const command of [['ls'], ['tree'], ['stat', '/Docs']]) {
    const { stdout, stderr } = await run('--json', ...command, '--offline');
    assert.equal(JSON.parse(stdout).isPartial, true);
    assert.match(stderr, /may be partial/);
  }
  assert.match((await run('ls', '--offline')).stderr, /may be partial/);
  const partial = async (...args: string[]) => JSON.parse((await run('--json', ...args, '--offline')).stdout).isPartial;
  await json('sync', '--folder', '/Docs');
  assert.deepEqual([await partial('ls', '/Docs'), await partial('ls')], [false, true]);
  await json('sync');
  assert.equal(await partial('ls'), false);
  assert.ok(!('isPartial' in JSON.parse((await run('--json', 'ls')).stdout)), 'the online envelope does not change');
});

test('a shortcut to a shared folder is listed, but not what is in it', async (t) => {
  const { drive, run } = driveCli(t);
  const folder = drive.add('/Docs/');
  drive.hooks.intercept = ({ url }) => (url.includes('/delta') ? Response.json({
    value: [
      { id: 'ROOT', name: 'root', root: {}, folder: { childCount: 2 }, parentReference: { driveId: 'drive-1' } },
      { id: folder, name: 'Docs', folder: { childCount: 0 }, parentReference: { driveId: 'drive-1', id: 'ROOT', path: '/drives/drive-1/root:' } },
      { id: 'S!1', name: 'Team', parentReference: { driveId: 'drive-1', id: 'ROOT', path: '/drives/drive-1/root:' }, remoteItem: { id: 'D2!1', folder: { childCount: 1 }, parentReference: { driveId: 'drive-2' } } },
    ], '@odata.deltaLink': url,
  }) : undefined);
  assert.equal((await run('sync')).code, 0);
  const tree = await run('tree', '--offline');
  assert.equal(tree.stdout, 'Docs/\nTeam/\n');
  assert.match(tree.stderr, /Skipped Team\//);
  assert.equal((await run('stat', '/Team', '--offline')).code, 0);
  const listed = await run('ls', '/Team', '--offline');
  assert.equal(listed.code, 5);
  assert.match(listed.stderr, /shortcut/);
  assert.match((await run('stat', '/Team/x.txt', '--offline')).stderr, /shortcut/);
  assert.equal((await run('search', 'x', '--in', '/Team', '--offline')).code, 5);
});

test('a folder synced on its own does not outlive its removal once the whole drive is synced', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/A/B/C/old.txt', 'x');
  await json('sync', '--folder', '/A/B/C');
  drive.remove('/A');
  assert.equal((await json('sync')).deleted, 2);
  assert.equal((await run('ls', '/A/B/C', '--offline')).code, 5);
  drive.add('/A/B/C/new.txt', 'x');
  await json('sync');
  assert.deepEqual((await json('ls', '/A/B/C', '--offline')).map(({ path }: any) => path), ['/A/B/C/new.txt']);
  assert.deepEqual((await json('store', 'stats')).synced.map(({ path }: any) => path), ['/']);
});

test('the folder synced last decides its path when the one above has an old name', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/A/B/x.txt', 'x');
  await json('sync', '--folder', '/A');
  await json('sync', '--folder', '/A/B');
  drive.state.nodes.find(({ name }) => name === 'A')!.name = 'A2';
  await json('sync', '--folder', '/A2/B');
  assert.deepEqual((await json('ls', '/A2/B', '--offline')).map(({ path }: any) => path), ['/A2/B/x.txt']);
  await json('sync', '--folder', '/A2');
  assert.equal((await json('stat', '/A2/B/x.txt', '--offline')).path, '/A2/B/x.txt');
  assert.equal((await run('stat', '/A/B', '--offline')).code, 5);
});

test('a folder moved into a synced one brings what is in it', async (t) => {
  const { drive, json } = driveCli(t);
  drive.add('/Docs/a.txt', 'x');
  drive.add('/Out/in/b.txt', 'x');
  await json('sync', '--folder', '/Docs');
  const out = drive.state.nodes.find(({ name }) => name === 'Out')!;
  // The feed tells of the folder that moved only.
  Object.assign(out, { parentId: drive.add('/Docs/'), seq: ++drive.state.seq });
  assert.deepEqual(await json('sync', '--folder', '/Docs'), { folder: '/Docs', created: 3, updated: 0, deleted: 0, isComplete: true });
  assert.deepEqual((await json('tree', '/Docs', '--offline')).map(({ path }: any) => path), ['/Docs/Out', '/Docs/Out/in', '/Docs/Out/in/b.txt', '/Docs/a.txt']);
  assert.deepEqual((await json('sync', '--folder', '/Docs')).created, 0);
});

test('a folder that comes back, or comes from another synced folder, brings what changed in it meanwhile', async (t) => {
  const { drive, json } = driveCli(t, { pageSize: 3 });
  const docs = drive.add('/Docs/');
  const out = drive.add('/Out/');
  drive.add('/Docs/Sub/old.txt', 'x');
  drive.add('/Docs/a.txt', 'x');
  await json('sync', '--folder', '/Docs');
  // Only the folder that moved is in the feed.
  const move = (name: string, parentId: string) => Object.assign(drive.state.nodes.find((node) => node.name === name)!, { parentId, seq: ++drive.state.seq });
  const stored = async () => (await json('tree', '/Docs', '--offline')).map(({ path }: any) => path);

  move('Sub', out);
  await json('sync', '--folder', '/Docs');
  assert.deepEqual(await stored(), ['/Docs/a.txt']);
  drive.remove('/Out/Sub/old.txt');
  drive.add('/Out/Sub/new.txt', 'x');
  move('Sub', docs);
  await json('sync', '--folder', '/Docs');
  assert.deepEqual(await stored(), ['/Docs/Sub', '/Docs/Sub/new.txt', '/Docs/a.txt']);

  move('Sub', out);
  await json('sync', '--folder', '/Docs');
  await json('sync', '--folder', '/Out');
  drive.add('/Out/Sub/newer.txt', 'x');
  move('Sub', docs);
  await json('sync', '--folder', '/Docs');
  assert.deepEqual(await stored(), ['/Docs/Sub', '/Docs/Sub/new.txt', '/Docs/Sub/newer.txt', '/Docs/a.txt']);

  move('Sub', out);
  await json('sync', '--folder', '/Docs');
  drive.remove('/Out/Sub/new.txt');
  drive.remove('/Out/Sub/newer.txt');
  move('Sub', docs);
  await json('sync', '--folder', '/Docs');
  assert.deepEqual(await stored(), ['/Docs/Sub', '/Docs/a.txt']);
});

test('a sync interrupted after a folder arrived still brings what is in it', async (t) => {
  const { drive, run, json } = driveCli(t, { pageSize: 3 });
  drive.add('/Docs/a.txt', 'x');
  drive.add('/Out/in/b.txt', 'x');
  await json('sync', '--folder', '/Docs');
  Object.assign(drive.state.nodes.find(({ name }) => name === 'Out')!, { parentId: drive.add('/Docs/'), seq: ++drive.state.seq });
  for (const name of ['1', '2', '3', '4']) drive.add(`/Docs/${name}.txt`, 'x');
  let pages = 0;
  drive.hooks.intercept = ({ url }) => (url.includes('/delta') && ++pages === 2 ? new Response(null, { status: 500 }) : undefined);
  assert.equal((await run('sync', '--folder', '/Docs')).code, 7);
  assert.equal(JSON.parse((await run('--json', 'ls', '/Docs', '--offline')).stdout).isPartial, true);
  drive.hooks.intercept = null;
  await json('sync', '--folder', '/Docs');
  assert.ok((await json('tree', '/Docs', '--offline')).some(({ path }: any) => path === '/Docs/Out/in/b.txt'));
});
