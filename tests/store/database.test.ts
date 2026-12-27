import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrations, openDatabase, transaction } from '../../src/store/database.ts';
import { upsertItemInTransaction } from '../../src/store/items.ts';
import { storeStats } from '../../src/store/stats.ts';
import { anItem } from '../helpers/builders.ts';

const tempPath = () => join(mkdtempSync(join(tmpdir(), 'onedrivecli-')), 'accounts', 'test', 'onedrive.db');

test('migrations are numbered 1..N', () => {
  assert.deepEqual(migrations().map((m) => m.version), migrations().map((_, i) => i + 1));
});

test('a writable open creates the file, applies migrations once and uses WAL', () => {
  const path = tempPath();
  const latest = migrations().at(-1)?.version;
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(path);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, latest);
    assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
    db.close();
  }
});

test('a read-only open never creates nor writes', () => {
  assert.throws(() => openDatabase(tempPath(), { readOnly: true }), { code: 'not_found' });

  const path = tempPath();
  openDatabase(path).close();
  const db = openDatabase(path, { readOnly: true });
  assert.throws(() => upsertItemInTransaction(db, anItem(), 1));
  db.close();
});

test('a database from a newer version is refused', () => {
  const path = tempPath();
  const db = openDatabase(path);
  db.exec('PRAGMA user_version = 999');
  db.close();
  assert.throws(() => openDatabase(path), { code: 'usage' });
});

test('transaction rolls back on error', () => {
  const db = openDatabase(':memory:');
  assert.throws(() =>
    transaction(db, () => {
      upsertItemInTransaction(db, anItem(), 1);
      throw new Error('boom');
    }),
  );
  assert.equal(storeStats(db).files, 0);
});
