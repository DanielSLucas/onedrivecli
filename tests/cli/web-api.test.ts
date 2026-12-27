import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { driveCli } from '../helpers/drive-cli.ts';

// Behaviour that comes from how the endpoints of OneDrive on the web work (docs/web-api.md).

test('names with characters special to URLs, queries and OData survive every write', async (t) => {
  const { home, drive, json } = driveCli(t);
  const name = "50%41 #1 d'água & c+d.txt";
  writeFileSync(join(home, name), 'x');
  await json('mkdir', "/it's 100%/");
  assert.equal((await json('upload', join(home, name), "/it's 100%"))[0].path, `/it's 100%/${name}`);
  assert.equal((await json('cp', `/it's 100%/${name}`, `/copy ${name}`)).name, `copy ${name}`);
  assert.equal((await json('mv', `/copy ${name}`, `/it's 100%/moved ${name}`)).name, `moved ${name}`);
  assert.equal((await json('mv', `/it's 100%/moved ${name}`, `/it's 100%/last ${name}`)).name, `last ${name}`);
  assert.equal((await json('mv', "/it's 100%", '/100% #2')).name, '100% #2');
  assert.deepEqual((await json('search', "%41 #1 d'á")).map((item: any) => item.name).sort(), [name, `last ${name}`]);
  assert.equal(drive.read(`/${encodeURIComponent('100% #2')}/${encodeURIComponent(name)}`), 'x');
});

test('mv can change the extension of a file', async (t) => {
  const { drive, json } = driveCli(t);
  drive.add('/a.txt', 'x');
  assert.equal((await json('mv', '/a.txt', '/a.md')).name, 'a.md');
  assert.equal(drive.read('/a.md'), 'x');
});

test('a folder cannot go into itself, and one with a similar name is not itself', async (t) => {
  const { drive, run } = driveCli(t);
  drive.add('/Docs/Sub/');
  drive.add('/Docs 2/');
  for (const command of ['mv', 'cp']) assert.equal((await run(command, '/Docs', '/docs/Sub')).code, 2, command);
  assert.ok(drive.exists('/Docs/Sub'));
  assert.equal((await run('mv', '/Docs', '/Docs 2')).code, 0);
  assert.ok(drive.exists('/Docs 2/Docs/Sub'));
});

test('a failed or silent copy job is an error', async (t) => {
  const { drive, run } = driveCli(t);
  drive.add('/a.txt', 'x');
  drive.hooks.intercept = ({ url }) => (url.endsWith('/GetCopyJobProgress') ? Response.json({ Logs: [JSON.stringify({ Event: 'JobFatalError', ErrorCode: '-1', Message: 'alice@example.com' })] }) : undefined);
  const failed = await run('cp', '/a.txt', '/b.txt');
  assert.equal(failed.code, 7);
  assert.doesNotMatch(failed.stderr, /alice/);
});

test('search follows pages, including pages without a match', async (t) => {
  const { drive, json } = driveCli(t, { pageSize: 2 });
  for (const name of ['match 1', 'b', 'c', 'd', 'e', 'f', 'match 2']) drive.add(`/${name}.txt`);
  assert.deepEqual((await json('search', 'MATCH')).map(({ path }: any) => path).sort(), ['/match 1.txt', '/match 2.txt']);
  assert.equal((await json('search', 'match', '--limit', '1')).length, 1);
});

test('a synced folder ignores what the feed says about the rest of the drive', async (t) => {
  const { drive, json } = driveCli(t);
  drive.add('/Docs/a.txt', 'x');
  drive.add('/Docs 2/');
  await json('sync', '--folder', '/Docs');
  drive.add('/other.txt', 'x');
  drive.add('/Docs 2/b.txt', 'x');
  drive.add('/Docs/c.txt', 'x');
  assert.deepEqual(await json('sync', '--folder', '/Docs'), { folder: '/Docs', created: 1, updated: 0, deleted: 0, isComplete: true });
  // An item that left the folder is no longer in the mirror.
  await json('mv', '/Docs/a.txt', '/a.txt');
  assert.equal((await json('sync', '--folder', '/Docs')).deleted, 1);
  assert.deepEqual((await json('search', 'txt', '--offline')).map(({ path }: any) => path), ['/Docs/c.txt']);
});

test('a folder renamed while it syncs keeps what it holds', async (t) => {
  const { drive, json } = driveCli(t, { pageSize: 2 });
  for (const name of ['a', 'b', 'c', 'd']) drive.add(`/S/${name}.txt`, 'x');
  const folder = drive.state.nodes.find(({ name }) => name === 'S')!;
  let pages = 0;
  drive.hooks.intercept = ({ url }) => {
    if (url.includes('/delta') && ++pages === 2) folder.name = 'T';
    return undefined;
  };
  assert.deepEqual(await json('sync', '--folder', '/S'), { folder: '/S', created: 5, updated: 0, deleted: 0, isComplete: true });
  drive.add('/T/e.txt', 'x');
  folder.name = 'S';
  drive.hooks.intercept = ({ url }) => {
    if (url.includes('/delta')) folder.name = 'T';
    return undefined;
  };
  assert.deepEqual(await json('sync', '--folder', '/S'), { folder: '/S', created: 1, updated: 0, deleted: 0, isComplete: true });
});

test('items of the same drive work under any form of address', async (t) => {
  const { drive, run, json } = driveCli(t);
  const id = drive.add('/a.txt', 'x');
  const folder = drive.add('/Docs/');
  await json('mv', `id:drive-1/${id}`, '/Docs');
  assert.ok(drive.exists('/Docs/a.txt'));
  await json('rm', '/Docs/a.txt', '--yes');
  await json('restore', id, '--to', `id:drive-1/${folder}`, '--name', 'b.txt');
  assert.ok(drive.exists('/Docs/b.txt'));
  await json('rm', '/Docs/b.txt', '--yes');
  assert.equal((await run('restore', id, '--name', 'x/b.txt')).code, 2);
  assert.ok(!drive.exists('/Docs/b.txt'), 'nothing is restored by a wrong command');
  assert.equal((await run('search', 'a', '--in', `id:drive-1/${drive.add('/z.txt')}`)).code, 2);
});

test('an embed link cannot be limited to people', async (t) => {
  const { drive, run } = driveCli(t);
  drive.add('/a.txt', 'x');
  assert.equal((await run('links', 'create', '/a.txt', '--type', 'embed', '--scope', 'users')).code, 2);
  assert.equal(drive.calls.length, 0);
});

test('a sharing link does not show in errors', async (t) => {
  const { run } = driveCli(t);
  const link = 'https://1drv.example.com/gone?e=secret';
  const result = await run('--json', 'stat', link);
  assert.equal(result.code, 5);
  assert.ok(!result.stdout.includes(Buffer.from(link).toString('base64url').slice(0, 12)), result.stdout);
});

test('restoring over a name in use changes nothing, and elsewhere leaves the item in use alone', async (t) => {
  const { drive, run, json } = driveCli(t);
  for (const [path, renamed] of [['/a.b.txt', 'c.txt'], ['/Docs/', 'Old']] as const) {
    const id = drive.add(path, 'old');
    await json('rm', `id:${id}`, '--yes');
    const current = drive.add(path, 'new');
    const nameOf = (item: string) => drive.state.nodes.find((node) => node.id === item && !node.deleted)?.name;
    const name = nameOf(current);
    assert.equal((await run('restore', id)).code, 9);
    assert.deepEqual([nameOf(current), nameOf(id)], [name, undefined]);
    assert.equal((await run('restore', id, '--name', name!)).code, 9);
    assert.deepEqual([nameOf(current), nameOf(id)], [name, undefined]);
    assert.equal((await json('restore', id, '--name', renamed)).name, renamed);
    assert.deepEqual([nameOf(current), nameOf(id)], [name, renamed]);
    assert.equal((await run('restore', id)).code, 2, 'it is not in the recycle bin');
  }
  assert.equal((await run('restore', 'ITEM!999')).code, 5);
});

test('restore recognizes the item it displaced by any of its possible names', async (t) => {
  const { drive, run } = driveCli(t);
  for (const path of ['/x.txt', '/a.b/', '/.env', '/a.tar.gz']) {
    const id = drive.add(path, 'old');
    await run('rm', path, '--yes');
    const current = drive.add(path, 'new');
    if (path === '/x.txt') drive.add('/x(1).txt', 'mine');
    const before = drive.state.nodes.filter(({ deleted }) => !deleted).map((node) => [node.id, node.name]);
    for (const args of [[], ['--to', '/'], ['--name', path.replaceAll('/', '').toUpperCase()]]) {
      assert.equal((await run('restore', id, ...args)).code, 9, `${path} ${args}`);
      assert.deepEqual(drive.state.nodes.filter(({ deleted }) => !deleted).map((node) => [node.id, node.name]), before);
    }
    assert.ok(before.some(([other]) => other === current));
  }
});

test('a restore whose move fails changes nothing, and one whose answer is lost succeeds', async (t) => {
  const { drive, run, json } = driveCli(t);
  const id = drive.add('/x.txt', 'old');
  await run('rm', '/x.txt', '--yes');
  const current = drive.add('/x.txt', 'new');
  const nameOf = (item: string) => drive.state.nodes.find((node) => node.id === item && !node.deleted)?.name;
  const isMove = (url: string) => url.includes('MoveFileByPath');
  let moves = 0;
  drive.hooks.intercept = ({ url }) => (isMove(url) && ++moves === 1 ? new Response(null, { status: 500 }) : undefined);
  const failed = await run('restore', id, '--name', 'z.txt');
  assert.equal(failed.code, 7);
  assert.doesNotMatch(failed.stderr, /halfway/);
  assert.deepEqual([nameOf(current), nameOf(id)], ['x.txt', undefined]);

  moves = 0;
  drive.hooks.intercept = ({ url }) => {
    if (!isMove(url) || ++moves > 1) return undefined;
    drive.state.nodes.find((node) => node.id === id)!.name = 'z.txt';
    return new Response(null, { status: 504 });
  };
  assert.equal((await json('restore', id, '--name', 'z.txt')).name, 'z.txt');
  assert.deepEqual([nameOf(current), nameOf(id)], ['x.txt', 'z.txt']);
});

test('a restore cut halfway says what may have changed name; a lost answer does not cut it', async (t) => {
  const { drive, run } = driveCli(t);
  const id = drive.add('/x.txt', 'old');
  await run('rm', '/x.txt', '--yes');
  drive.add('/x.txt', 'new');
  let restored = false;
  drive.hooks.intercept = ({ url, method }) => {
    restored ||= url.endsWith('/restore');
    return restored && method === 'DELETE' ? new Response(null, { status: 502 }) : undefined;
  };
  const cut = await run('restore', id);
  assert.equal(cut.code, 7);
  assert.match(cut.stderr, /halfway.*"x\(1\)\.txt"/);

  const other = drive.add('/y.txt', 'old');
  drive.hooks.intercept = null;
  await run('rm', '/y.txt', '--yes');
  drive.hooks.intercept = ({ url }) => (url.endsWith('/restore') ? new Response(null, { status: 500 }) : undefined);
  assert.doesNotMatch((await run('restore', other)).stderr, /halfway/, 'nothing was restored');
  drive.hooks.intercept = ({ url }) => {
    if (!url.endsWith('/restore')) return undefined;
    drive.hooks.intercept = null;
    drive.state.nodes.find((node) => node.id === other)!.deleted = false;
    return new Response(null, { status: 504 });
  };
  assert.equal((await run('restore', other)).code, 0);
});

test('names OneDrive does not allow are refused before any request', async (t) => {
  const { home, drive, run } = driveCli(t);
  writeFileSync(join(home, 'what?.txt'), 'x');
  for (const args of [['stat', '/a?.txt'], ['mkdir', '/a:b'], ['mkdir', '/a '], ['upload', join(home, 'what?.txt'), '/a*']]) {
    const result = await run(...args);
    assert.equal(result.code, 2, args.join(' '));
    assert.match(result.stderr, /does not allow the name/);
  }
  assert.equal(drive.calls.length, 0);
  assert.equal((await run('upload', join(home, 'what?.txt'), '/')).code, 2);
  assert.equal((await run('upload', join(home, 'what?.txt'), '/what.txt')).code, 0, 'the local name is not used');
});

test('search checks characters the service cannot filter by', async (t) => {
  const { drive, json, run } = driveCli(t);
  for (const name of ['trip🏖99.txt', 'trip 🏖.txt', 'trip.txt', '🏖.txt']) drive.add(`/${name}`);
  assert.deepEqual((await json('search', 'trip 🏖')).map((item: any) => item.name), ['trip 🏖.txt']);
  assert.equal((await json('search', 'trip')).length, 3);
  assert.equal((await run('search', '🏖')).code, 2);
});

test('an inherited or unknown permission is not reported as removed', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/a.txt', 'x');
  const link = await json('links', 'create', '/a.txt');
  assert.equal((await run('permissions', 'update', '/a.txt', link.id, '--role', 'write')).code, 2);
  drive.state.nodes.at(-1)!.permissions[0]!.inheritedFrom = { id: 'ROOT' };
  assert.equal((await run('permissions', 'remove', '/a.txt', link.id, '--yes')).code, 2);
  assert.equal((await run('permissions', 'remove', '/a.txt', 'nope', '--yes')).code, 5);
  assert.equal((await run('links', 'create', '/a.txt', '--expires', '2020-01-01')).code, 2);
});

test('the names OneDrive reports in its errors are not printed', async (t) => {
  const { drive, run } = driveCli(t);
  drive.hooks.intercept = ({ url }) => (url.includes('AddUsingPath') ? Response.json({ 'odata.error': { code: '-2130575257, Microsoft.SharePoint.SPException', message: { value: 'created by alice@example.com' } } }, { status: 400 }) : undefined);
  for (const flags of [[], ['--json']]) {
    const result = await run(...flags, 'mkdir', '/x');
    assert.equal(result.code, 9);
    assert.doesNotMatch(result.stdout + result.stderr, /alice/);
  }
});
