import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCommands } from '../../src/cli/program.ts';
import { databasePath } from '../../src/runtime/paths.ts';
import { openDatabase } from '../../src/store/database.ts';
import { upsertItemInTransaction } from '../../src/store/items.ts';
import { anItem, theRoot } from '../helpers/builders.ts';
import { runTestCli } from '../helpers/cli.ts';

const mutatingCommands = [
  { name: 'auth', args: [] },
  { name: 'auth logout', args: [] },
  { name: 'accounts add', args: ['work'] },
  { name: 'accounts use', args: ['work'] },
  { name: 'accounts remove', args: ['work', '--yes'] },
  { name: 'cp', args: ['/a.txt', '/b.txt'] },
  { name: 'download', args: ['/a.txt'] },
  { name: 'links create', args: ['/a.txt'] },
  { name: 'mkdir', args: ['/folder'] },
  { name: 'mv', args: ['/a.txt', '/b.txt'] },
  { name: 'permissions invite', args: ['/a.txt', '--to', 'bob@example.com'] },
  { name: 'permissions remove', args: ['/a.txt', 'permission-test', '--yes'] },
  { name: 'permissions update', args: ['/a.txt', 'permission-test', '--role', 'read'] },
  { name: 'restore', args: ['id:item-test'] },
  { name: 'rm', args: ['/a.txt', '--yes'] },
  { name: 'sync', args: [] },
  { name: 'upload', args: ['missing.txt'] },
  { name: 'uploads cancel', args: ['upload-test'] },
  { name: 'versions download', args: ['/a.txt', '1.0'] },
  { name: 'versions restore', args: ['/a.txt', '1.0'] },
] as const;

const databaseReadCommands = [
  { name: 'recent', args: ['--offline'] },
  { name: 'search', args: ['report', '--offline'] },
  { name: 'store stats', args: [] },
] as const;

test('the real command registry matches the explicit mutation table', async () => {
  const commands = await loadCommands();
  assert.deepEqual(
    commands.filter(({ mutates }) => mutates).map(({ name }) => name),
    mutatingCommands.map(({ name }) => name).sort(),
  );
  for (const { name } of databaseReadCommands) {
    assert.equal(commands.find((command) => command.name === name)?.mutates, false, `${name} must remain read-only`);
  }
});

test('--read-only refuses every mutating command before fetch or store changes', async () => {
  for (const { name, args } of mutatingCommands) {
    const store = mkdtempSync(join(tmpdir(), 'onedrivecli-read-only-'));
    try {
      const before = snapshotStore(store);
      let fetchCalls = 0;
      const fetch = async (): Promise<Response> => {
        fetchCalls++;
        throw new Error('unexpected fetch');
      };
      const run = await runTestCli(
        ['--store', store, '--read-only', '--json', ...name.split(' '), ...args],
        { env: { ONEDRIVECLI_SECRET_STORE: 'file' }, fetch: fetch as typeof globalThis.fetch },
      );

      assert.equal(run.code, 4, `${name}: ${run.stdout}${run.stderr}`);
      assert.equal(JSON.parse(run.stdout).error.code, 'read_only', name);
      assert.equal(fetchCalls, 0, `${name} called fetch`);
      assert.equal(snapshotStore(store), before, `${name} touched the store`);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  }
});

test('--read-only database commands preserve onedrive.db and do not fetch', async () => {
  const store = mkdtempSync(join(tmpdir(), 'onedrivecli-read-only-'));
  try {
    seedStore(store);
    const dbPath = databasePath(store, 'default');
    const walPath = `${dbPath}-wal`;
    const dbHash = hashFile(dbPath);

    for (const { name, args } of databaseReadCommands) {
      let fetchCalls = 0;
      const fetch = async (): Promise<Response> => {
        fetchCalls++;
        throw new Error('unexpected fetch');
      };
      const run = await runTestCli(
        ['--store', store, '--read-only', '--json', ...name.split(' '), ...args],
        { fetch: fetch as typeof globalThis.fetch },
      );

      assert.equal(run.code, 0, `${name}: ${run.stdout}${run.stderr}`);
      assert.equal(fetchCalls, 0, `${name} called fetch`);
      assert.equal(hashFile(dbPath), dbHash, `${name} changed onedrive.db`);
      if (existsSync(walPath)) {
        assert.equal(statSync(walPath).size, 0, `${name} created a WAL with content`);
      }
    }
  } finally {
    rmSync(store, { recursive: true, force: true });
  }
});

function seedStore(store: string): void {
  const db = openDatabase(databasePath(store, 'default'));
  try {
    upsertItemInTransaction(db, theRoot(), 1);
    upsertItemInTransaction(db, anItem(), 1);
  } finally {
    db.close();
  }
}

function snapshotStore(root: string): string {
  const entries: { path: string; kind: string; mtimeMs: number; size: number; hash?: string }[] = [];
  const visit = (path: string): void => {
    const stat = statSync(path);
    const entry = {
      path: relative(root, path),
      kind: stat.isDirectory() ? 'directory' : 'file',
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      ...(!stat.isDirectory() ? { hash: createHash('sha256').update(readFileSync(path)).digest('hex') } : {}),
    };
    entries.push(entry);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(join(path, child));
    }
  };
  visit(root);
  return JSON.stringify(entries.sort((a, b) => a.path.localeCompare(b.path)));
}

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
