import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIMPLE_LIMIT } from '../../src/transfer/upload.ts';
import { driveCli } from '../helpers/drive-cli.ts';

test('upload puts a file in a folder or under a new name, and refuses to overwrite by default', async (t) => {
  const { home, drive, run, json } = driveCli(t);
  drive.add('/Docs/');
  const local = join(home, 'a b.txt');
  writeFileSync(local, 'one');
  assert.deepEqual((await json('upload', local, '/Docs')).map((item: any) => item.path), ['/Docs/a b.txt']);
  assert.deepEqual((await json('upload', local, '/Docs/new.txt')).map((item: any) => item.path), ['/Docs/new.txt']);

  writeFileSync(local, 'two');
  assert.equal((await run('upload', local, '/Docs')).code, 9);
  assert.equal((await run('upload', local, '/Docs/new.txt')).code, 9);
  assert.equal(drive.read('/Docs/new.txt'), 'one');
  await json('upload', local, '/Docs/new.txt', '--conflict', 'replace');
  assert.equal(drive.read('/Docs/new.txt'), 'two');
  await json('upload', local, '/Docs', '--conflict', 'rename');
  assert.equal(drive.read('/Docs/a b 1.txt'), 'two');

  assert.equal((await run('upload', local, '/missing/')).code, 5);
  assert.equal((await run('upload', local, '/missing/x.txt')).code, 5);
  assert.equal((await run('upload', join(home, 'nope'), '/Docs')).code, 2);
  assert.equal((await run('upload', local)).code, 2);
  assert.equal((await run('upload', local, '/Docs', '--conflict', 'merge')).code, 2);
  assert.equal((await run('upload', home, '/Docs')).code, 2);
});

test('an empty file uploads', async (t) => {
  const { home, drive, json } = driveCli(t);
  writeFileSync(join(home, 'empty'), '');
  await json('upload', join(home, 'empty'), '/');
  assert.equal(drive.read('/empty'), '');
});

test('directories upload and download recursively, merging folders and skipping links', async (t) => {
  const { home, drive, run, json } = driveCli(t);
  drive.add('/dir/kept.txt', 'kept');
  const local = join(home, 'dir');
  mkdirSync(join(local, 'sub', 'empty'), { recursive: true });
  writeFileSync(join(local, 'sub', 'x.txt'), 'x');
  if (process.platform !== 'win32') symlinkSync('/etc/hostname', join(local, 'link'));
  assert.deepEqual((await json('upload', local, '/', '-r')).map((item: any) => item.path), ['/dir/sub/x.txt']);
  assert.ok(drive.exists('/dir/sub/empty') && drive.exists('/dir/kept.txt') && !drive.exists('/dir/link'));

  assert.equal((await run('download', '/dir')).code, 2);
  const out = join(home, 'out');
  assert.deepEqual((await json('download', '/dir', '--recursive', '--out', out)).map((file: any) => [file.path, file.bytes]), [[join(out, 'dir', 'kept.txt'), 4], [join(out, 'dir', 'sub', 'x.txt'), 1]]);
  assert.ok(existsSync(join(out, 'dir', 'sub', 'empty')));
  assert.equal(readFileSync(join(out, 'dir', 'sub', 'x.txt'), 'utf8'), 'x');
});

test('download saves into a directory or as a file, and needs --force to replace', async (t) => {
  const { home, drive, run, json } = driveCli(t);
  drive.add('/a.txt', 'one');
  assert.deepEqual(await json('download', '/a.txt', '--out', home), [{ path: join(home, 'a.txt'), bytes: 3 }]);
  assert.deepEqual(await json('download', '/a.txt', '--out', join(home, 'new/dir/')), [{ path: join(home, 'new/dir/a.txt'), bytes: 3 }]);
  assert.equal((await run('download', '/a.txt', '--out', join(home, 'a.txt'))).code, 9);
  drive.edit('/a.txt', 'three');
  await json('download', '/a.txt', '--out', join(home, 'a.txt'), '--force');
  assert.equal(readFileSync(join(home, 'a.txt'), 'utf8'), 'three');
});

test('an interrupted upload is listed without its link, resumes or is cancelled', async (t) => {
  const { home, drive, run, json } = driveCli(t);
  const local = join(home, 'big.bin');
  writeFileSync(local, Buffer.alloc(SIMPLE_LIMIT + 1, 7));
  const interrupt = async () => {
    drive.hooks.intercept = ({ method, url }) => (method === 'PUT' && url.includes('/up/') ? new Response(null, { status: 403 }) : undefined);
    assert.equal((await run('upload', local, '/')).code, 7);
    drive.hooks.intercept = null;
  };
  await interrupt();
  const listed = await run('--json', '--read-only', 'uploads', 'list');
  assert.doesNotMatch(listed.stdout, /tempauth|transfer\.example/);
  const [pending] = JSON.parse(listed.stdout).data;
  assert.deepEqual([pending.name, pending.localPath, pending.size], ['big.bin', local, SIMPLE_LIMIT + 1]);
  assert.match((await run('upload', local, '/')).stderr, /Resuming big\.bin/);
  assert.equal(drive.read('/big.bin')?.length, SIMPLE_LIMIT + 1);
  assert.deepEqual(await json('uploads', 'list'), []);

  drive.remove('/big.bin');
  await interrupt();
  const [again] = await json('uploads', 'list');
  assert.deepEqual(await json('uploads', 'cancel', again.id), { cancelled: again.id });
  assert.deepEqual([await json('uploads', 'list'), drive.state.uploads], [[], {}]);
  assert.equal((await run('uploads', 'cancel', '../../x')).code, 5);
});

test('repeating an interrupted directory upload skips what is there and resumes the rest', async (t) => {
  const { home, drive, run, json } = driveCli(t);
  const local = join(home, 'tree');
  mkdirSync(local);
  writeFileSync(join(local, 'a.txt'), 'a');
  writeFileSync(join(local, 'big.bin'), Buffer.alloc(SIMPLE_LIMIT + 1, 7));
  writeFileSync(join(local, 'z.txt'), 'z');
  assert.equal((await run('upload', local, '/new-name', '-r')).code, 5, 'a directory needs an existing folder');

  drive.hooks.intercept = ({ method, url }) => (method === 'PUT' && url.includes('/up/') ? new Response(null, { status: 403 }) : undefined);
  assert.equal((await run('upload', local, '/', '-r')).code, 7);
  drive.hooks.intercept = null;
  const again = await run('upload', local, '/', '-r');
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stderr, /Skipped a\.txt: already there\.\nResuming big\.bin/);
  assert.deepEqual((await json('ls', '/tree')).map(({ name }: any) => name), ['a.txt', 'big.bin', 'z.txt']);
  assert.deepEqual(await json('upload', local, '/', '-r'), []);

  writeFileSync(join(local, 'a.txt'), 'b');
  assert.equal((await run('upload', local, '/', '-r')).code, 9);
});
