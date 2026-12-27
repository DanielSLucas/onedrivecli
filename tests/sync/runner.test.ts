import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOneDriveClient } from '../../src/onedrive/client.ts';
import { openDatabase } from '../../src/store/database.ts';
import { getItem, searchItems } from '../../src/store/items.ts';
import { listCheckpoints } from '../../src/store/checkpoints.ts';
import { storeStats } from '../../src/store/stats.ts';
import type { SyncEvent } from '../../src/sync/events.ts';
import { runSync, runSyncFollow } from '../../src/sync/runner.ts';
import { createFakeDrive, newState } from '../helpers/fake-drive.ts';

function setup(pageSize = 100) {
  const drive = createFakeDrive(newState(), { pageSize });
  const client = createOneDriveClient({ fetch: drive.fetch, session: { headers: async () => ({ authorization: 'Bearer test-access' }) }, sleep: async () => {}, maxRetries: 0 });
  const db = openDatabase(':memory:');
  let events: SyncEvent[] = [];
  const options = { db, client, now: () => new Date('2026-01-03T00:00:00Z'), log: () => {}, emit: (event: SyncEvent) => { events.push(event); } };
  /** Item events since the last call, as `type path`. */
  const news = () => {
    const seen = events.flatMap((event) => ('id' in event.data ? [`${event.type.slice(5)} ${event.data.path}`] : []));
    events = [];
    return seen.sort();
  };
  return { drive, db, options, news, all: () => events, sync: (folder = '/') => runSync({ ...options, folder }) };
}

test('the first sync lists everything; the next ones apply only changes', async () => {
  const { drive, db, sync, news } = setup(2);
  for (const path of ['/Docs/a.txt', '/Docs/Sub/b.txt', '/c.txt']) drive.add(path, 'x');
  assert.deepEqual(await sync(), { folder: '/', created: 6, updated: 0, deleted: 0, isComplete: true });
  assert.equal(getItem(db, drive.add('/Docs/Sub/b.txt'))?.path, '/Docs/Sub/b.txt');
  news();

  assert.deepEqual(await sync(), { folder: '/', created: 0, updated: 0, deleted: 0, isComplete: true });
  drive.edit('/Docs/a.txt', 'changed');
  drive.add('/new.txt');
  drive.remove('/c.txt');
  assert.deepEqual(await sync(), { folder: '/', created: 1, updated: 1, deleted: 1, isComplete: true });
  assert.deepEqual(news(), ['created /new.txt', 'deleted /c.txt', 'updated /Docs/a.txt']);
});

test('deleting a folder deletes what was in it even when the feed reports only the folder', async () => {
  const { drive, db, sync, news } = setup();
  drive.add('/Docs/Sub/b.txt', 'x');
  await sync();
  news();
  const folder = drive.state.nodes.find(({ name }) => name === 'Docs')!;
  Object.assign(folder, { deleted: true, seq: ++drive.state.seq });
  await sync();
  assert.deepEqual(news(), ['deleted /Docs', 'deleted /Docs/Sub', 'deleted /Docs/Sub/b.txt']);
  assert.deepEqual([storeStats(db).files, storeStats(db).deleted], [0, 3]);
});

test('--folder mirrors only that folder, with its paths, and refuses files', async () => {
  const { drive, db, sync } = setup();
  drive.add('/Docs/Sub/b.txt', 'x');
  drive.add('/other.txt', 'x');
  assert.deepEqual(await sync('/Docs/Sub/'), { folder: '/Docs/Sub', created: 2, updated: 0, deleted: 0, isComplete: true });
  assert.deepEqual(searchItems(db, 'b', { limit: 5 }).map(({ path }) => path), ['/Docs/Sub/b.txt']);
  await assert.rejects(sync('/other.txt'), { code: 'usage' });
  await assert.rejects(sync('/missing'), { code: 'not_found' });
});

test('an interrupted listing continues from the page it reached', async () => {
  const { drive, db, sync } = setup(2);
  for (let n = 0; n < 6; n++) drive.add(`/f${n}.txt`);
  let pages = 0;
  drive.hooks.intercept = ({ url }) => (url.includes('/delta') && ++pages === 3 ? new Response('{}', { status: 500 }) : undefined);
  await assert.rejects(sync(), { code: 'remote' });
  assert.equal(listCheckpoints(db)[0]?.isListing, true);
  drive.hooks.intercept = null;
  drive.calls.length = 0;
  assert.equal((await sync()).created, 3);
  assert.equal(drive.calls.filter(({ url }) => url.includes('/delta')).length, 2);
  assert.equal(listCheckpoints(db)[0]?.isListing, false);
});

test('an expired link lists again and finds what was deleted meanwhile', async () => {
  const { drive, sync, news } = setup();
  drive.add('/keep.txt');
  drive.add('/gone.txt');
  await sync();
  news();
  drive.remove('/gone.txt');
  drive.hooks.intercept = ({ url }) => (url.includes('token=') ? new Response(JSON.stringify({ error: { code: 'resyncChangesApplyDifferences' } }), { status: 410 }) : undefined);
  assert.deepEqual(await sync(), { folder: '/', created: 0, updated: 0, deleted: 1, isComplete: true });
  assert.deepEqual(news(), ['deleted /gone.txt']);
});

test('overlapping folders do not lose items moved between them', async () => {
  const { drive, db, sync } = setup();
  const id = drive.add('/Docs/a.txt', 'x');
  await sync();
  await sync('/Docs');
  const node = drive.state.nodes.find((candidate) => candidate.id === id)!;
  Object.assign(node, { parentId: 'ROOT', seq: ++drive.state.seq });
  await sync();
  // The folder's own feed reports the item as deleted from it.
  drive.hooks.intercept = ({ url }) => (url.includes('/delta')
    ? new Response(JSON.stringify({ value: [{ id, deleted: {} }], '@odata.deltaLink': url })) : undefined);
  await sync('/Docs');
  assert.deepEqual([getItem(db, id)?.path, getItem(db, id)?.deletedAt], ['/a.txt', null]);
});

test('the store refuses items of a second OneDrive', async () => {
  const { drive, sync } = setup();
  await sync();
  drive.hooks.intercept = ({ url }) => (url.endsWith('/drive/root')
    ? new Response(JSON.stringify({ id: 'OTHER', root: {}, folder: {}, parentReference: { driveId: 'drive-9' } })) : undefined);
  await assert.rejects(sync(), { code: 'usage' });
});

test('items moved from one synced folder to another survive, whichever syncs first', async () => {
  for (const order of [['/A', '/B'], ['/B', '/A']]) {
    const { drive, db, sync } = setup();
    const file = drive.add('/A/Sub/one.txt', 'x');
    const folder = drive.state.nodes.find(({ name }) => name === 'Sub')!;
    drive.add('/B/');
    await sync('/A');
    await sync('/B');
    Object.assign(folder, { parentId: drive.add('/B/'), seq: ++drive.state.seq });
    const inA = drive.add('/A/');
    // The feed of a folder reports what left it as deleted, and of what arrived, maybe only the top.
    drive.hooks.intercept = ({ url }) => (url.includes(`${encodeURIComponent(inA)}/delta`)
      ? new Response(JSON.stringify({ value: [{ id: folder.id, deleted: {} }], '@odata.deltaLink': url })) : undefined);
    for (const name of order) await sync(name);
    assert.deepEqual([getItem(db, file)?.path, getItem(db, file)?.deletedAt], ['/B/Sub/one.txt', null], order.join());
  }
});

test('a synced folder that was deleted, or replaced by a new one, leaves no ghosts', async () => {
  const { drive, db, sync, news } = setup();
  drive.add('/Docs/a.txt', 'x');
  await sync('/Docs');
  news();
  drive.remove('/Docs');
  await assert.rejects(sync('/Docs'), { code: 'not_found' });
  assert.deepEqual([storeStats(db).files, listCheckpoints(db)], [0, []]);
  assert.equal(news().length, 2);

  drive.add('/Docs/b.txt', 'x');
  await sync('/Docs');
  drive.remove('/Docs');
  drive.add('/Docs/c.txt', 'x');
  await sync('/Docs');
  assert.deepEqual(searchItems(db, 'b', { limit: 5 }), []);
  assert.deepEqual([storeStats(db).files, listCheckpoints(db).length], [1, 1]);
});

test('follow keeps up with a folder that is renamed', async () => {
  const { drive, db, options } = setup();
  drive.add('/Docs/a.txt', 'x');
  const controller = new AbortController();
  const steps = [
    () => { const node = drive.state.nodes.find(({ name }) => name === 'Docs')!; Object.assign(node, { name: 'Papers', seq: ++drive.state.seq }); },
    () => controller.abort(),
  ];
  const result = await runSyncFollow({ ...options, folder: '/Docs', intervalSeconds: 1, signal: controller.signal, sleep: async () => steps.shift()!() });
  assert.deepEqual(result, { folder: '/Papers', created: 2, updated: 1, deleted: 0, isComplete: true });
  assert.equal(searchItems(db, 'a', { limit: 1 })[0]?.path, '/Papers/a.txt');
});

test('an interrupted sync says it is incomplete', async () => {
  const { drive, options } = setup(1);
  drive.add('/a.txt');
  const controller = new AbortController();
  controller.abort();
  const result = await runSync({ ...options, folder: '/', signal: controller.signal });
  assert.deepEqual([result.created, result.isComplete], [1, false]);
});

test('follow repeats passes, survives throttling and stops on abort', async () => {
  const { drive, options, news, all } = setup();
  drive.add('/a.txt');
  const controller = new AbortController();
  const delays: number[] = [];
  const steps = [
    () => { drive.add('/b.txt'); drive.hooks.intercept = () => new Response('{}', { status: 429, headers: { 'retry-after': '7' } }); },
    () => { drive.hooks.intercept = null; },
    () => controller.abort(),
  ];
  const result = await runSyncFollow({ ...options, folder: '/', intervalSeconds: 30, signal: controller.signal, sleep: async (ms) => { delays.push(ms); steps.shift()!(); } });
  assert.deepEqual(delays, [30_000, 7000, 30_000]);
  assert.deepEqual(result, { folder: '/', created: 3, updated: 0, deleted: 0, isComplete: true });
  assert.deepEqual(all().filter(({ type }) => type === 'sync.error').map(({ data }) => data), [{ code: 'rate_limited', message: 'OneDrive is throttling requests; try again later.', fatal: false }]);
  assert.deepEqual(news(), ['created /', 'created /a.txt', 'created /b.txt']);
});

test('follow stops on errors that waiting does not fix', async () => {
  const { options, all } = setup();
  await assert.rejects(runSyncFollow({ ...options, folder: '/missing', intervalSeconds: 1, signal: new AbortController().signal, sleep: async () => {} }), { code: 'not_found' });
  assert.equal((all().at(-1)?.data as { fatal: boolean }).fatal, true);
});
