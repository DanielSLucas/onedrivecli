import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driveCli } from '../helpers/drive-cli.ts';

const unreachable = () => { throw new TypeError('fetch failed'); };
const COMMANDS = [['ls'], ['ls', '/Docs'], ['tree'], ['stat', '/Docs/report.txt'], ['search', 'report'], ['search', 'report', '--in', '/Docs'], ['recent']];

test('when OneDrive cannot be reached, reads answer from the local store and say so', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/report.txt', 'x');
  drive.add('/b.txt', 'x');
  await json('sync');
  const { syncedAt } = JSON.parse((await run('--json', 'ls', '--offline')).stdout);
  assert.match(syncedAt, /^2026-01-02T03:04:/);
  drive.hooks.intercept = unreachable;
  for (const command of COMMANDS) {
    const { code, stdout, stderr } = await run('--json', ...command);
    assert.equal(code, 0, stdout);
    const { data, ...envelope } = JSON.parse(stdout);
    assert.deepEqual(data, await json(...command, '--offline'), command.join(' '));
    assert.ok(Array.isArray(data) ? data.length > 0 : data.name === 'report.txt');
    assert.deepEqual([envelope.ok, envelope.fallback, envelope.isPartial, envelope.syncedAt], [true, 'network', false, syncedAt]);
    assert.match(stderr, /^Warning: Could not reach .* Showing the local store instead, synced at .*\n$/);
  }
  const shown = await run('ls');
  assert.equal(shown.stdout, (await run('ls', '--offline')).stdout);
  assert.match(shown.stderr, /Showing the local store instead/);
});

test('without local data for the item, the network error stands and points to sync', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/report.txt', 'x');
  drive.add('/Other/c.txt', 'x');
  drive.hooks.intercept = unreachable;
  for (const command of COMMANDS) {
    const { code, stdout, stderr } = await run(...command);
    assert.deepEqual([code, stdout], [7, ''], command.join(' '));
    assert.match(stderr, /Could not reach .*No local data.*Run "onedrivecli sync"/);
  }
  drive.hooks.intercept = null;
  await json('sync', '--folder', '/Docs');
  drive.hooks.intercept = unreachable;
  for (const command of [['ls', '/Other'], ['ls'], ['tree', '/Other'], ['stat', '/Other/c.txt'], ['search', 'c', '--in', '/Other']]) {
    const { code, stdout } = await run('--json', ...command);
    const { error } = JSON.parse(stdout);
    assert.deepEqual([code, error.code], [7, 'remote'], command.join(' '));
    assert.match(error.message, /Could not reach .*not in the local store.*sync --folder/);
  }
});

test('an error OneDrive answers with is never replaced by local data', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/report.txt', 'x');
  await json('sync');
  for (const [status, exit] of [[401, 3], [403, null], [404, 5], [429, 8], [500, 7], [503, 7]] as const) {
    const headers: Record<string, string> = status === 429 ? { 'retry-after': '0' } : {};
    drive.hooks.intercept = ({ url }) => (url.includes('login.microsoftonline.com') ? undefined : new Response('{}', { status, headers }));
    for (const command of COMMANDS) {
      const { code, stdout, stderr } = await run('--json', ...command);
      assert.equal(JSON.parse(stdout).ok, false, `${status} ${command.join(' ')}`);
      if (exit !== null) assert.equal(code, exit, `${status} ${command.join(' ')}`);
      assert.doesNotMatch(stdout + stderr, /local store/);
    }
  }
});

test('--no-fallback keeps the network error', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/report.txt', 'x');
  await json('sync');
  drive.hooks.intercept = unreachable;
  for (const command of COMMANDS) {
    const { code, stdout, stderr } = await run('--no-fallback', ...command);
    assert.deepEqual([code, stdout], [7, ''], command.join(' '));
    assert.doesNotMatch(stderr, /local store/);
  }
  assert.equal((await run('--no-fallback', 'ls', '--offline')).code, 0);
});

test('a connection lost midway gives one answer, all of it from the local store', async (t) => {
  const { drive, run, json } = driveCli(t);
  for (const path of ['/A/a.txt', '/B/b.txt', '/C/c.txt']) drive.add(path, 'x');
  await json('sync');
  drive.add('/A/new.txt', 'x');
  const expected = await json('tree', '--offline');
  let requests = 0;
  drive.hooks.intercept = ({ url }) => (!url.includes('login.microsoftonline.com') && ++requests > 3 ? unreachable() : undefined);
  const { stdout } = await run('--json', 'tree');
  const { data, fallback } = JSON.parse(stdout);
  assert.ok(requests > 3);
  assert.equal(fallback, 'network');
  assert.deepEqual(data, expected);
});

test('the answer of an incomplete store is marked as partial', async (t) => {
  const { drive, run, json } = driveCli(t, { pageSize: 3 });
  for (const path of ['/Docs/report.txt', '/Docs/b.txt', '/c.txt', '/d.txt']) drive.add(path, 'x');
  await json('sync', '--folder', '/Docs');
  const fallback = async (...command: string[]) => {
    drive.hooks.intercept = unreachable;
    const { stdout, stderr } = await run('--json', ...command);
    const envelope = JSON.parse(stdout);
    assert.equal(envelope.fallback, 'network');
    assert.equal(/may be partial/.test(stderr), envelope.isPartial);
    return envelope.isPartial;
  };
  // Only one folder was synced: complete for itself, not for the whole drive.
  assert.deepEqual([await fallback('ls', '/Docs'), await fallback('search', 'report', '--in', '/Docs')], [false, false]);
  assert.deepEqual([await fallback('search', 'report'), await fallback('recent')], [true, true]);
  let pages = 0;
  drive.hooks.intercept = ({ url }) => (url.includes('/delta') && ++pages === 2 ? new Response(null, { status: 500 }) : undefined);
  assert.equal((await run('sync')).code, 7);
  assert.deepEqual([await fallback('ls'), await fallback('recent')], [true, true]);
});

test('commands that write or transfer have no fallback', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/report.txt', 'x');
  await json('sync');
  drive.hooks.intercept = unreachable;
  for (const command of [['mkdir', '/New'], ['rm', '/Docs/report.txt', '--yes'], ['download', '/Docs/report.txt'], ['versions', 'list', '/Docs/report.txt'], ['sync']]) {
    const { code, stderr } = await run(...command);
    assert.equal(code, 7, command.join(' '));
    assert.doesNotMatch(stderr, /local store/);
  }
});

test('a store that cannot really answer does not turn into an empty result', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/Docs/report.txt', 'x');
  drive.hooks.intercept = ({ url }) => (url.includes('/delta') ? new Response(null, { status: 500 }) : undefined);
  assert.equal((await run('sync')).code, 7); // Leaves a store with nothing in it.
  drive.hooks.intercept = unreachable;
  for (const command of [['search', 'report'], ['recent']]) assert.equal((await run(...command)).code, 7, command.join(' '));
  drive.hooks.intercept = null;
  await json('sync');
  drive.hooks.intercept = unreachable;
  assert.equal((await run('search', '()')).code, 7);
  assert.equal((await run('search', 'report')).code, 0);
});

test('a sign-in error whose body is cut is still an error of the service', async (t) => {
  const { drive, run, json } = driveCli(t);
  drive.add('/a.txt', 'x');
  await json('sync');
  const cut = () => new ReadableStream({ start: (controller) => controller.error(new TypeError('terminated')) });
  drive.hooks.intercept = () => new Response(cut(), { status: 500 });
  assert.doesNotMatch((await run('ls')).stderr, /local store/);
  drive.hooks.intercept = () => new Response(cut(), { status: 200 });
  assert.match((await run('ls')).stderr, /Showing the local store/);
});
