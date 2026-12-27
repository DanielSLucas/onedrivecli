import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driveCli } from '../helpers/drive-cli.ts';

test('mkdir creates one folder, or the whole path with --parents', async (t) => {
  const { drive, run, json } = driveCli(t);
  assert.equal((await json('mkdir', '/a')).path, '/a');
  assert.equal((await run('mkdir', '/a')).code, 9);
  assert.equal((await run('mkdir', '/x/y')).code, 5);
  assert.equal((await run('mkdir', '/')).code, 2);
  assert.equal((await json('mkdir', '-p', '/a/b/c')).path, '/a/b/c');
  assert.equal((await json('mkdir', '-p', '/a/b/c')).path, '/a/b/c');
  drive.add('/file');
  assert.equal((await run('mkdir', '-p', '/file/x')).code, 9);
});

test('mv moves into a folder, renames, and never overwrites', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/a.txt', 'a');
  drive.add('/b.txt', 'b');
  drive.add('/Docs/sub/');
  assert.equal((await json('mv', '/a.txt', '/Docs')).path, '/Docs/a.txt');
  assert.equal((await json('mv', '/Docs/a.txt', '/Docs/sub/c.txt')).path, '/Docs/sub/c.txt');
  assert.equal((await json('mv', '/Docs', '/docs')).path, '/docs', 'changing only the case renames');
  drive.add('/c.txt', 'other');
  assert.equal((await run('mv', '/b.txt', '/c.txt')).code, 9);
  assert.equal(drive.read('/c.txt'), 'other');
  assert.equal((await run('mv', '/b.txt', '/nope/')).code, 5);
  assert.equal((await run('mv', '/', '/docs')).code, 2);
  assert.equal((await run('mv', '/b.txt')).code, 2);
});

test('cp waits for the copy and reports a name clash', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/a.txt', 'a');
  drive.add('/Backup/');
  let polls = 0;
  assert.equal((await json('cp', '/Docs', '/Backup')).path, '/Backup/Docs');
  assert.equal(drive.read('/Backup/Docs/a.txt'), 'a');
  assert.equal((await json('cp', '/Docs/a.txt', '/Docs/b.txt')).path, '/Docs/b.txt');
  assert.equal((await run('cp', '/Docs', '/Backup')).code, 9);
  drive.hooks.intercept = ({ url }) => (url.includes('/monitor/') && ++polls === 1 ? Response.json({ status: 'inProgress', percentageComplete: 40.2 }, { status: 202 }) : undefined);
  const slow = await run('cp', '/Docs/a.txt', '/Docs/c.txt');
  assert.equal(slow.code, 0, slow.stderr);
  assert.match(slow.stderr, /Copying a\.txt: 40%/);
  assert.ok(drive.calls.filter(({ url }) => url.includes('/monitor/')).every(({ headers }) => headers.authorization === undefined));
});

test('rm needs --yes and restore brings the item back', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/a.txt', 'a');
  assert.equal((await run('rm', '/Docs/a.txt')).code, 2);
  assert.ok(drive.exists('/Docs/a.txt'));
  const { removed } = await json('rm', '/Docs/a.txt', '--yes');
  assert.equal(removed.path, '/Docs/a.txt');
  assert.ok(!drive.exists('/Docs/a.txt'));
  assert.equal((await json('restore', `id:${removed.id}`)).path, '/Docs/a.txt');
  await json('rm', '/Docs/a.txt', '-y');
  assert.equal((await json('restore', removed.id, '--to', '/', '--name', 'back.txt')).path, '/back.txt');
  assert.equal((await run('rm', '/', '--yes')).code, 2);
  assert.equal((await run('restore', '/Docs/a.txt')).code, 2);
  assert.equal((await run('restore', 'id:nope')).code, 5);
});
