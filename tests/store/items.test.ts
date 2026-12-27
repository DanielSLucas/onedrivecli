import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/store/database.ts';
import { findByPath, findOrphans, findUnlisted, getItem, itemPath, markDeletedInTransaction, recentFiles, searchItems, upsertItemInTransaction } from '../../src/store/items.ts';
import { storeStats } from '../../src/store/stats.ts';
import { aFolder, anItem, theRoot } from '../helpers/builders.ts';

const TIME = '2026-01-03T00:00:00.000Z';
const ids = (items: { id: string }[]) => items.map(({ id }) => id);

function store() {
  const db = openDatabase(':memory:');
  for (const item of [
    theRoot(),
    aFolder({ id: 'docs', name: 'Docs' }),
    aFolder({ id: 'sub', name: 'Sub', parentId: 'docs' }),
    anItem({ id: 'a', name: 'Relatório_mensal 2026.pdf', parentId: 'sub', modifiedAt: '2026-01-02T00:00:00.000Z' }),
    anItem({ id: 'b', name: 'relatorio.txt', remote: { driveId: 'd2', id: 'x' }, isShared: true }),
  ]) upsertItemInTransaction(db, item, 1);
  return db;
}

test('items come back as stored, with the path their parents give', () => {
  const db = store();
  assert.deepEqual(getItem(db, 'b'), { ...anItem({ id: 'b', name: 'relatorio.txt', remote: { driveId: 'd2', id: 'x' }, isShared: true }), path: '/relatorio.txt', deletedAt: null });
  assert.equal(itemPath(db, 'ROOT'), '/');
  assert.equal(itemPath(db, 'a'), '/Docs/Sub/Relatório_mensal 2026.pdf');
  upsertItemInTransaction(db, aFolder({ id: 'docs', name: 'Renamed' }), 1);
  assert.equal(itemPath(db, 'a'), '/Renamed/Sub/Relatório_mensal 2026.pdf');
  upsertItemInTransaction(db, anItem({ id: 'lost', parentId: 'unknown' }), 1);
  assert.equal(itemPath(db, 'lost'), null);
});

test('search ignores case and accents, takes prefixes and file names, and follows renames and deletions', () => {
  const db = store();
  const search = (query: string, folderId?: string) => ids(searchItems(db, query, { limit: 10, ...(folderId ? { folderId } : {}) })).sort();
  assert.deepEqual(search('RELATORIO'), ['a', 'b']);
  assert.deepEqual(search('relat 2026'), ['a']);
  assert.deepEqual(search('Relatório_mensal 2026.pdf'), ['a']);
  assert.deepEqual(search('relatorio', 'docs'), ['a']);
  assert.deepEqual(search('relatorio', 'ROOT'), ['a', 'b']);
  assert.deepEqual([findByPath(db, '/docs/SUB')?.id, findByPath(db, '/')?.id, findByPath(db, '/Sub')], ['sub', 'ROOT', null]);
  assert.deepEqual(search('"* OR ('), []);
  upsertItemInTransaction(db, anItem({ id: 'b', name: 'notes.txt' }), 1);
  assert.deepEqual(search('relatorio'), ['a']);
  markDeletedInTransaction(db, 'a', TIME);
  assert.deepEqual(search('relatorio'), []);
});

test('recent files leave out folders and deleted items', () => {
  const db = store();
  assert.deepEqual(ids(recentFiles(db, 10)), ['a', 'b']);
  markDeletedInTransaction(db, 'a', TIME);
  assert.deepEqual(ids(recentFiles(db, 10)), ['b']);
  assert.deepEqual(storeStats(db), { files: 1, folders: 3, size: 10, deleted: 1, newestModifiedAt: '2026-01-01T10:00:00.000Z' });
});

test('items a listing missed are found inside its folder only, and orphans anywhere', () => {
  const db = store();
  upsertItemInTransaction(db, aFolder({ id: 'docs', name: 'Docs' }), 2);
  assert.deepEqual(findUnlisted(db, 'docs', 2).sort(), ['a', 'sub']);
  // A sync that started earlier does not make the item look older.
  upsertItemInTransaction(db, aFolder({ id: 'docs', name: 'Docs' }), 1);
  assert.deepEqual(findUnlisted(db, 'docs', 2).sort(), ['a', 'sub']);
  markDeletedInTransaction(db, 'docs', TIME);
  assert.deepEqual(findOrphans(db).sort(), ['a', 'sub']);
});
