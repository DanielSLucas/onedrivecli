import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { driveCli } from '../helpers/drive-cli.ts';

test('sync feeds store stats, offline search and offline recent', async (t) => {
  const { drive, json, run } = driveCli(t);
  assert.equal((await run('store', 'stats')).code, 5);
  drive.add('/Docs/Relatório.txt', 'hello');
  drive.add('/z.txt', 'x');
  assert.deepEqual(await json('sync'), { folder: '/', created: 4, updated: 0, deleted: 0, isComplete: true });

  drive.calls.length = 0;
  const stats = await json('store', 'stats');
  assert.deepEqual([stats.files, stats.folders, stats.size, stats.synced.map((folder: any) => [folder.path, folder.isComplete])], [2, 2, 6, [['/', true]]]);
  assert.deepEqual((await json('search', 'relatorio', '--offline')).map(({ path }: any) => path), ['/Docs/Relatório.txt']);
  for (const folder of ['/docs', '/', `id:${drive.add('/Docs/')}`]) assert.equal((await json('search', 'relatorio', '--offline', '--in', folder)).length, 1, folder);
  assert.deepEqual(await json('search', 'z', '--offline', '--in', '/Docs'), []);
  assert.equal((await run('search', 'z', '--offline', '--in', '/Other')).code, 5);
  assert.equal((await json('recent', '--offline', '--limit', '1')).length, 1);
  assert.match((await run('store', 'stats')).stdout, /size\s+6 B/);
  assert.equal(drive.calls.length, 0, 'offline commands do not use the network');
});

test('sync --events prints one JSON line per event and no result', async (t) => {
  const { drive, run } = driveCli(t);
  drive.add('/a.txt', 'x');
  const { code, stdout } = await run('sync', '--events');
  const lines = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(code, 0);
  assert.deepEqual(lines.map(({ v, type }) => [v, type]), [[1, 'item.created'], [1, 'item.created'], [1, 'sync.progress'], [1, 'sync.progress']]);
  assert.equal(lines[1].data.path, '/a.txt');
});

test('--interval needs --follow and a positive number', async (t) => {
  const { run } = driveCli(t);
  assert.equal((await run('sync', '--interval', '5')).code, 2);
  assert.equal((await run('sync', '--follow', '--interval', '0')).code, 2);
  assert.equal((await run('sync', '--follow', '--interval', '2147484')).code, 2);
});

test('a sync without a login leaves nothing on disk', async (t) => {
  const { home, run } = driveCli(t);
  assert.equal((await run('--account', 'typo', 'sync')).code, 3);
  assert.equal(existsSync(join(home, 'accounts', 'typo')), false);
});
