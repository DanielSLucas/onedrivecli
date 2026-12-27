import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathUrl, toItem } from '../../src/graph/items.ts';

test('paths are encoded segment by segment', () => {
  assert.equal(pathUrl('/'), '/me/drive/root');
  assert.equal(pathUrl('Docs//a #1 100%.txt'), '/me/drive/root:/Docs/a%20%231%20100%25.txt');
  assert.throws(() => pathUrl('/a/../b'), { code: 'usage' });
});

test('maps the path from the parent, even when a "%" is not encoded', () => {
  const item = (path: string) => toItem({ id: '1', name: 'f.txt', file: {}, parentReference: { id: 'p', driveId: 'd', path } });
  assert.equal(item('/drive/root:').path, '/f.txt');
  assert.equal(item('/drives/d/root:/My%20docs').path, '/My docs/f.txt');
  assert.equal(item('/drive/root:/100% done').path, '/100% done/f.txt');
  assert.equal(toItem({ id: '1', name: 'f.txt', parentReference: { id: 'p' } }).path, null);
});

test('an item of another drive takes its details from remoteItem', () => {
  const item = toItem({ id: 's', name: 'Shared', remoteItem: { id: 'r', size: 7, folder: { childCount: 2 }, lastModifiedDateTime: '2026-01-01T10:00:00Z', parentReference: { driveId: 'other' } } });
  assert.deepEqual([item.kind, item.size, item.childCount, item.modifiedAt, item.remote], ['folder', 7, 2, '2026-01-01T10:00:00.000Z', { driveId: 'other', id: 'r' }]);
});

test('notebooks are packages and an answer without id is a remote error', () => {
  assert.equal(toItem({ id: 'n', name: 'Notes', package: { type: 'oneNote' } }).kind, 'package');
  assert.throws(() => toItem({}), { code: 'remote' });
});
