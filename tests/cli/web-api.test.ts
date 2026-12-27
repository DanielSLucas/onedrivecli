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

test('the names OneDrive reports in its errors are not printed', async (t) => {
  const { drive, run } = driveCli(t);
  drive.hooks.intercept = ({ url }) => (url.includes('AddUsingPath') ? Response.json({ 'odata.error': { code: '-2130575257, Microsoft.SharePoint.SPException', message: { value: 'created by alice@example.com' } } }, { status: 400 }) : undefined);
  for (const flags of [[], ['--json']]) {
    const result = await run(...flags, 'mkdir', '/x');
    assert.equal(result.code, 9);
    assert.doesNotMatch(result.stdout + result.stderr, /alice/);
  }
});
