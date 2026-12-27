import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driveCli } from '../helpers/drive-cli.ts';

test('links and permissions: create, list, update, remove', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/a.txt');
  const link = await json('links', 'create', '/a.txt', '--type', 'edit', '--expires', '2026-06-01');
  assert.deepEqual({ ...link, id: 0, link: { ...link.link, webUrl: 0 } }, {
    id: 0, roles: ['write'], link: { type: 'edit', scope: 'anonymous', webUrl: 0 }, grantedTo: [], hasPassword: false, expiresAt: '2026-06-01T00:00:00.000Z', isInherited: false, error: null,
  });
  assert.match((await run('links', 'create', '/a.txt')).stdout, /^https:\/\/1drv/);
  assert.equal((await run('links', 'create', '/a.txt', '--password-env', 'NOT_SET')).code, 2);
  assert.equal((await run('links', 'create', '/a.txt', '--expires', 'soon')).code, 2);

  const [person] = await json('permissions', 'invite', '/a.txt', '--to', 'bob@example.com', '--no-email');
  assert.deepEqual(person.grantedTo, [{ name: 'Bob Example', email: 'bob@example.com' }]);
  const sent = drive.calls.find(({ url }) => url.endsWith('/invite'))?.body;
  assert.deepEqual(sent, { recipients: [{ email: 'bob@example.com' }], roles: ['read'], requireSignIn: true, sendInvitation: false });
  for (const extra of [[], ['--to', 'a@example.com,b@example.com'], ['--to', 'bob@example.com', '--no-email', '--message', 'hi']]) {
    assert.equal((await run('permissions', 'invite', '/a.txt', ...extra)).code, 2, extra.join(' '));
  }

  assert.equal((await json('permissions', 'list', '/a.txt')).length, 4, 'with the owner');
  assert.deepEqual((await json('permissions', 'update', '/a.txt', person.id, '--role', 'write')).roles, ['write']);
  assert.equal((await run('permissions', 'update', '/a.txt', person.id)).code, 2);
  assert.equal((await run('permissions', 'remove', '/a.txt', person.id)).code, 2);
  assert.deepEqual(await json('permissions', 'remove', '/a.txt', person.id, '--yes'), { removed: person.id });
  assert.equal((await json('permissions', 'list', '/a.txt')).length, 3);
  assert.equal((await json('permissions', 'list', '/a.txt')).find(({ roles }: any) => roles.includes('owner')).link, null);
  assert.match((await run('permissions', 'list', '/a.txt')).stdout, /anyone with the link/);
});

test('versions: list, download an old one, restore it', async (t) => {
  const { home, drive, run, json } = driveCli(t);
  drive.add('/a.txt', 'one');
  drive.edit('/a.txt', 'three');
  assert.deepEqual((await json('versions', 'list', '/a.txt')).map((v: any) => [v.id, v.size, v.isCurrent]), [['2.0', 5, true], ['1.0', 3, false]]);
  assert.equal((await json('versions', 'download', '/a.txt', '1.0', '--out', `${home}/old.txt`)).bytes, 3);
  assert.equal((await json('versions', 'download', '/a.txt', '2.0', '--out', `${home}/now.txt`)).bytes, 5);
  await json('versions', 'restore', '/a.txt', '1.0');
  assert.equal(drive.read('/a.txt'), 'one');
  assert.equal((await run('versions', 'restore', '/a.txt', '3.0')).code, 2);
  assert.equal((await run('versions', 'restore', '/a.txt', '9.0')).code, 5);
  assert.equal((await run('versions', 'list', '/')).code, 2);
});
