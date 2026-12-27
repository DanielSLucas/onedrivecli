import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGraphClient } from '../../src/graph/client.ts';
import { createSessionStore, type ConflictChoice } from '../../src/transfer/sessions.ts';
import { cancelUpload, SIMPLE_LIMIT, uploadFile } from '../../src/transfer/upload.ts';
import { createFakeDrive, type FakeCall } from '../helpers/fake-drive.ts';

const UNIT = 320 * 1024;
const FRAGMENT = 8 * UNIT;

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'onedrivecli-upload-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drive = createFakeDrive();
  const sleeps: number[] = [];
  const client = createGraphClient({ fetch: drive.fetch, session: { headers: async () => ({ authorization: 'Bearer test-access' }) }, sleep: async (ms) => void sleeps.push(ms) });
  const sessions = createSessionStore(home, 'default');
  const path = join(home, 'big.bin');
  /** Bytes that differ along the file, so a misplaced fragment shows. */
  const content = Buffer.alloc(SIMPLE_LIMIT + UNIT + 7, 0);
  for (let i = 0; i < content.length - 4; i += 1000) content.writeUInt32LE(i, i);
  writeFileSync(path, content);
  const progress: [number, boolean][] = [];
  const upload = (conflict: ConflictChoice = 'fail') => uploadFile(
    { client, sessions, now: () => new Date('2026-01-01T00:00:00Z'), fragmentSize: FRAGMENT, onProgress: (done, _total, resumed) => progress.push([done, resumed]) },
    path, { folder: { drive: '/me/drive', id: 'ROOT' }, name: 'big.bin' }, conflict,
  );
  const same = () => assert.ok(drive.read('/big.bin') === content.toString('latin1'), 'the stored file differs');
  return { home, drive, client, sessions, path, content, progress, sleeps, upload, same };
}

const isFragment = ({ method, url }: FakeCall) => method === 'PUT' && url.includes('/up/');

test('a large file goes in ordered fragments without the token, and leaves no session behind', async (t) => {
  const { drive, sessions, content, upload, same } = setup(t);
  assert.equal((await upload()).size, content.length);
  same();
  const fragments = drive.calls.filter(isFragment);
  assert.deepEqual(fragments.map(({ headers }) => headers['content-range']), [
    `bytes 0-${FRAGMENT - 1}/${content.length}`,
    `bytes ${FRAGMENT}-${content.length - 1}/${content.length}`,
  ]);
  assert.ok(fragments.every(({ headers }) => headers.authorization === undefined));
  assert.deepEqual(await sessions.list(), []);
});

test('an interrupted upload resumes from what OneDrive received', async (t) => {
  const { home, drive, sessions, progress, upload, same } = setup(t);
  let sent = 0;
  drive.hooks.intercept = (call) => (isFragment(call) && ++sent > 1 ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(upload(), { code: 'remote' });
  const [saved] = await sessions.list();
  assert.ok(saved);
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'accounts/default/uploads', `${saved.id}.json`)).mode & 0o777, 0o600);

  drive.hooks.intercept = null;
  drive.calls.length = 0;
  progress.length = 0;
  await upload();
  same();
  assert.deepEqual(progress[0], [FRAGMENT, true]);
  assert.equal(drive.calls.filter(isFragment).length, 1);
  assert.deepEqual(await sessions.list(), []);
});

test('a dropped connection or 5xx asks for the status and continues', async (t) => {
  const { drive, sleeps, upload, same } = setup(t);
  let sent = 0;
  drive.hooks.intercept = (call) => {
    if (!isFragment(call)) return undefined;
    sent++;
    if (sent === 1) throw new TypeError('socket closed');
    return sent === 3 ? new Response(null, { status: 502 }) : undefined;
  };
  await upload();
  same();
  assert.deepEqual(sleeps, [1000, 1000]);
});

test('a fragment that arrived although its answer was lost is not sent twice', async (t) => {
  const { drive, path, sessions, same } = setup(t);
  let lost = false;
  const client = createGraphClient({
    fetch: async (input, init) => {
      const response = await drive.fetch(input, init);
      if (init?.method !== 'PUT' || lost) return response;
      lost = true;
      throw new TypeError('socket closed');
    },
    session: { headers: async () => ({ authorization: 'Bearer test-access' }) },
    sleep: async () => {},
  });
  await uploadFile({ client, sessions, now: () => new Date(0), fragmentSize: FRAGMENT, onProgress: () => {} }, path, { folder: { drive: '/me/drive', id: 'ROOT' }, name: 'big.bin' }, 'fail');
  same();
  assert.equal(drive.calls.filter(isFragment).length, 2);
});

test('gives up after repeated failures and keeps the session for later', async (t) => {
  const { drive, sessions, upload } = setup(t);
  drive.hooks.intercept = (call) => (isFragment(call) ? new Response(null, { status: 500 }) : undefined);
  await assert.rejects(upload(), { code: 'remote' });
  assert.equal(drive.calls.filter(isFragment).length, 5);
  assert.equal((await sessions.list()).length, 1);
});

test('a session OneDrive forgot, or a changed local file, starts over', async (t) => {
  const { drive, path, content, upload, same } = setup(t);
  const interrupt = async () => {
    let sent = 0;
    drive.hooks.intercept = (call) => (isFragment(call) && ++sent > 1 ? new Response(null, { status: 403 }) : undefined);
    await assert.rejects(upload());
    drive.hooks.intercept = null;
  };
  await interrupt();
  drive.state.uploads = {};
  await upload();
  same();

  drive.remove('/big.bin');
  await interrupt();
  content.fill(1);
  writeFileSync(path, content);
  await upload();
  same();
  assert.deepEqual(drive.state.uploads, {});
});

test('a name taken during the upload is a conflict and drops the session', async (t) => {
  const { drive, sessions, upload } = setup(t);
  drive.hooks.intercept = (call) => {
    if (isFragment(call)) drive.add('/big.bin', 'other');
    return undefined;
  };
  await assert.rejects(upload(), { code: 'conflict' });
  assert.equal(drive.read('/big.bin'), 'other');
  assert.deepEqual(await sessions.list(), []);
});

test('cancel removes both sides, even when OneDrive already forgot the session', async (t) => {
  const { drive, client, sessions, upload } = setup(t);
  drive.hooks.intercept = (call) => (isFragment(call) ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(upload());
  const [saved] = await sessions.list();
  drive.state.uploads = {};
  await cancelUpload(client, sessions, saved!);
  assert.deepEqual(await sessions.list(), []);
});

test('a lost answer to the last fragment is recognized instead of uploading again', async (t) => {
  for (const conflict of ['fail', 'rename', 'replace'] as const) {
    const { drive, sessions, path, same } = setup(t);
    let sent = 0;
    const client = createGraphClient({
      fetch: async (input, init) => {
        const response = await drive.fetch(input, init);
        if (init?.method === 'PUT' && ++sent === 2) throw new TypeError('socket closed');
        return response;
      },
      session: { headers: async () => ({ authorization: 'Bearer test-access' }) },
      sleep: async () => {},
    });
    const item = await uploadFile({ client, sessions, now: () => new Date(0), fragmentSize: FRAGMENT, onProgress: () => {} }, path, { folder: { drive: '/me/drive', id: 'ROOT' }, name: 'big.bin' }, conflict);
    assert.equal(item.name, 'big.bin');
    same();
    assert.equal(sent, 2, conflict);
    assert.equal(drive.exists('/big 1.bin'), false);
    assert.deepEqual([drive.state.nodes.find(({ name }) => name === 'big.bin')?.versions, await sessions.list()], [[], []]);
  }
});

test('a session that keeps vanishing does not loop', async (t) => {
  const { drive, upload } = setup(t);
  drive.hooks.intercept = (call) => {
    if (!isFragment(call) || call.headers['content-range']!.startsWith('bytes 0-')) return undefined;
    drive.state.uploads = {};
    return undefined;
  };
  await assert.rejects(upload(), { code: 'remote', message: /keeps losing/ });
  assert.equal(drive.calls.filter(({ url }) => url.endsWith('/createUploadSession')).length, 3);
});

test('a taken name fails before sending anything', async (t) => {
  const { drive, upload } = setup(t);
  drive.add('/big.bin', 'other');
  await assert.rejects(upload(), { code: 'conflict' });
  assert.equal(drive.calls.filter(({ method }) => method !== 'GET').length, 0);
});

test('a file that changes during the upload is reported', async (t) => {
  const { drive, path, upload } = setup(t);
  drive.hooks.intercept = (call) => {
    if (isFragment(call)) writeFileSync(path, 'more', { flag: 'a' });
    return undefined;
  };
  await assert.rejects(upload(), { code: 'usage', message: /changed during the upload/ });
});

test('a lost last answer with rename finds the renamed copy, not an older equal file', async (t) => {
  const { drive, sessions, path, content } = setup(t);
  drive.add('/big.bin', content.toString('latin1'));
  let sent = 0;
  const client = createGraphClient({
    fetch: async (input, init) => {
      const response = await drive.fetch(input, init);
      if (init?.method === 'PUT' && ++sent === 2) throw new TypeError('socket closed');
      return response;
    },
    session: { headers: async () => ({ authorization: 'Bearer test-access' }) },
    sleep: async () => {},
  });
  drive.state.nodes.find(({ name }) => name === 'big.bin')!.created = '2020-01-01T00:00:00Z';
  const item = await uploadFile({ client, sessions, now: () => new Date('2026-01-01T09:00:00Z'), fragmentSize: FRAGMENT, onProgress: () => {} }, path, { folder: { drive: '/me/drive', id: 'ROOT' }, name: 'big.bin' }, 'rename');
  assert.deepEqual([item.name, drive.exists('/big 2.bin'), await sessions.list()], ['big 1.bin', false, []]);
});
