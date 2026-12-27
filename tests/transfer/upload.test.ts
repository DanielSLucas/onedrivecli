import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOneDriveClient } from '../../src/onedrive/client.ts';
import { createSessionStore, type ConflictChoice } from '../../src/transfer/sessions.ts';
import { cancelUpload, SIMPLE_LIMIT, uploadFile } from '../../src/transfer/upload.ts';
import { createFakeDrive, type FakeCall } from '../helpers/fake-drive.ts';

const PIECE = 2560 * 1024;

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'onedrivecli-upload-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drive = createFakeDrive();
  const sleeps: number[] = [];
  const client = createOneDriveClient({ fetch: drive.fetch, session: { headers: async () => ({ authorization: 'Bearer test-access' }) }, sleep: async (ms) => void sleeps.push(ms) });
  const sessions = createSessionStore(home, 'default');
  const path = join(home, 'big.bin');
  /** Bytes that differ along the file, so a misplaced piece shows. */
  const content = Buffer.alloc(SIMPLE_LIMIT + 1000 + 7, 0);
  for (let i = 0; i < content.length - 4; i += 1000) content.writeUInt32LE(i, i);
  writeFileSync(path, content);
  const progress: [number, boolean][] = [];
  const upload = (conflict: ConflictChoice = 'fail') => uploadFile(
    { client, sessions, now: () => new Date('2026-01-01T00:00:00Z'), pieceSize: PIECE, onProgress: (done, _total, resumed) => progress.push([done, resumed]) },
    path, { folder: { drive: '/drive', id: 'ROOT' }, name: 'big.bin' }, conflict,
  );
  const same = () => assert.ok(drive.read('/big.bin') === content.toString('latin1'), 'the stored file differs');
  return { home, drive, client, sessions, path, content, progress, sleeps, upload, same };
}

const isPieceUrl = (url: string) => /\/(Continue|Finish)Upload\(/.test(url);
const isPiece = ({ url }: FakeCall) => isPieceUrl(url);
const offsets = (calls: FakeCall[]) => calls.filter(isPiece).map(({ url }) => Number(/fileOffset=(\d+)/.exec(url)![1]));

test('a large file goes in ordered pieces and leaves no session behind', async (t) => {
  const { drive, sessions, content, upload, same } = setup(t);
  assert.equal((await upload()).size, content.length);
  same();
  assert.deepEqual(offsets(drive.calls), [0, PIECE]);
  assert.match(drive.calls.filter(isPiece).at(-1)!.url, /FinishUpload/);
  assert.deepEqual(await sessions.list(), []);
});

test('an interrupted upload resumes from what OneDrive received', async (t) => {
  const { home, drive, sessions, progress, upload, same } = setup(t);
  let sent = 0;
  drive.hooks.intercept = (call) => (isPiece(call) && ++sent > 1 ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(upload(), { code: 'remote' });
  const [saved] = await sessions.list();
  assert.ok(saved);
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'accounts/default/uploads', `${saved.id}.json`)).mode & 0o777, 0o600);

  drive.hooks.intercept = null;
  drive.calls.length = 0;
  progress.length = 0;
  await upload();
  same();
  assert.deepEqual(progress[0], [PIECE, true]);
  assert.equal(drive.calls.filter(isPiece).length, 1);
  assert.deepEqual(await sessions.list(), []);
});

test('a dropped connection or 5xx asks for the status and continues', async (t) => {
  const { drive, sleeps, upload, same } = setup(t);
  let sent = 0;
  drive.hooks.intercept = (call) => {
    if (!isPiece(call)) return undefined;
    sent++;
    if (sent === 1) throw new TypeError('socket closed');
    return sent === 3 ? new Response(null, { status: 502 }) : undefined;
  };
  await upload();
  same();
  assert.deepEqual(sleeps, [1000, 1000]);
});

test('a piece that arrived although its answer was lost is not sent twice', async (t) => {
  const { drive, path, sessions, same } = setup(t);
  let lost = false;
  const client = createOneDriveClient({
    fetch: async (input, init) => {
      const response = await drive.fetch(input, init);
      if (!isPieceUrl(String(input)) || lost) return response;
      lost = true;
      throw new TypeError('socket closed');
    },
    session: { headers: async () => ({ authorization: 'Bearer test-access' }) },
    sleep: async () => {},
  });
  await uploadFile({ client, sessions, now: () => new Date(0), pieceSize: PIECE, onProgress: () => {} }, path, { folder: { drive: '/drive', id: 'ROOT' }, name: 'big.bin' }, 'fail');
  same();
  assert.equal(drive.calls.filter(isPiece).length, 2);
});

test('gives up after repeated failures and keeps the session for later', async (t) => {
  const { drive, sessions, upload } = setup(t);
  drive.hooks.intercept = (call) => (isPiece(call) ? new Response(null, { status: 500 }) : undefined);
  await assert.rejects(upload(), { code: 'remote' });
  assert.equal(drive.calls.filter(isPiece).length, 5);
  assert.equal((await sessions.list()).length, 1);
});

test('a session OneDrive forgot, or a changed local file, starts over', async (t) => {
  const { drive, path, content, upload, same } = setup(t);
  const interrupt = async () => {
    let sent = 0;
    drive.hooks.intercept = (call) => (isPiece(call) && ++sent > 1 ? new Response(null, { status: 403 }) : undefined);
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

test('a file damaged on the way is reported', async (t) => {
  const { drive, client, sessions, path } = setup(t);
  // The service accepts a piece at the wrong offset without complaint.
  const wrong = createOneDriveClient({
    fetch: (input, init) => drive.fetch(String(input).replace(`fileOffset=${PIECE}`, 'fileOffset=5'), init),
    session: { headers: async () => ({ authorization: 'Bearer test-access' }) }, sleep: async () => {},
  });
  void client;
  await assert.rejects(uploadFile({ client: wrong, sessions, now: () => new Date(0), pieceSize: PIECE, onProgress: () => {} }, path, { folder: { drive: '/drive', id: 'ROOT' }, name: 'big.bin' }, 'fail'), { code: 'remote', message: /damaged/ });
  assert.deepEqual(await sessions.list(), []);
});

test('replacing keeps the old content until the end, and as a version after it', async (t) => {
  const { drive, client, sessions, upload, same } = setup(t);
  drive.add('/big.bin', 'old');
  drive.hooks.intercept = (call) => (isPiece(call) ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(upload('replace'), { code: 'remote' });
  assert.equal(drive.read('/big.bin'), 'old');
  await cancelUpload(client, sessions, (await sessions.list())[0]!);
  assert.equal(drive.read('/big.bin'), 'old', 'cancelling never touches the file being replaced');
  drive.hooks.intercept = null;
  await upload('replace');
  same();
  assert.deepEqual(drive.state.nodes.find(({ name }) => name === 'big.bin')!.versions, ['old']);
});

test('cancel removes both sides, even when OneDrive already forgot the session', async (t) => {
  const { drive, client, sessions, upload } = setup(t);
  drive.hooks.intercept = (call) => (isPiece(call) ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(upload());
  const [saved] = await sessions.list();
  assert.equal(drive.read('/big.bin'), '', 'the name is held by an empty file');
  drive.state.uploads = {};
  await cancelUpload(client, sessions, saved!);
  assert.deepEqual([await sessions.list(), drive.exists('/big.bin')], [[], false]);
});

test('a lost answer to the last piece is recognized instead of uploading again', async (t) => {
  for (const conflict of ['fail', 'rename', 'replace'] as const) {
    const { drive, sessions, path, same } = setup(t);
    let sent = 0;
    const client = createOneDriveClient({
      fetch: async (input, init) => {
        const response = await drive.fetch(input, init);
        if (isPieceUrl(String(input)) && ++sent === 2) throw new TypeError('socket closed');
        return response;
      },
      session: { headers: async () => ({ authorization: 'Bearer test-access' }) },
      sleep: async () => {},
    });
    const item = await uploadFile({ client, sessions, now: () => new Date(0), pieceSize: PIECE, onProgress: () => {} }, path, { folder: { drive: '/drive', id: 'ROOT' }, name: 'big.bin' }, conflict);
    assert.equal(item.name, 'big.bin');
    same();
    assert.equal(sent, 2, conflict);
    assert.equal(drive.exists('/big (1).bin'), false);
    assert.deepEqual([drive.state.nodes.find(({ name }) => name === 'big.bin')?.versions, await sessions.list()], [[], []]);
  }
});

test('a session that keeps vanishing does not loop', async (t) => {
  const { drive, upload } = setup(t);
  drive.hooks.intercept = (call) => {
    if (!isPiece(call) || offsets([call])[0] === 0) return undefined;
    drive.state.uploads = {};
    return undefined;
  };
  await assert.rejects(upload(), { code: 'remote', message: /keeps losing/ });
  assert.equal(drive.calls.filter(({ url }) => /StartUpload/.test(url)).length, 3);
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
    if (isPiece(call)) writeFileSync(path, 'more', { flag: 'a' });
    return undefined;
  };
  await assert.rejects(upload(), { code: 'usage', message: /changed during the upload/ });
});

test('rename uses the name OneDrive chose, also when the last answer is lost', async (t) => {
  const { drive, sessions, path, content } = setup(t);
  drive.add('/big.bin', content.toString('latin1'));
  let sent = 0;
  const client = createOneDriveClient({
    fetch: async (input, init) => {
      const response = await drive.fetch(input, init);
      if (isPieceUrl(String(input)) && ++sent === 2) throw new TypeError('socket closed');
      return response;
    },
    session: { headers: async () => ({ authorization: 'Bearer test-access' }) },
    sleep: async () => {},
  });
  const item = await uploadFile({ client, sessions, now: () => new Date('2026-01-01T09:00:00Z'), pieceSize: PIECE, onProgress: () => {} }, path, { folder: { drive: '/drive', id: 'ROOT' }, name: 'big.bin' }, 'rename');
  assert.deepEqual([item.name, drive.exists('/big (2).bin'), await sessions.list()], ['big (1).bin', false, []]);
});

test('resuming follows a renamed folder and never touches a file that took the old place', async (t) => {
  const { drive, client, sessions, path, content } = setup(t);
  const id = drive.add('/A/');
  const send = () => uploadFile({ client, sessions, now: () => new Date(0), pieceSize: PIECE, onProgress: () => {} }, path, { folder: { drive: '/drive', id }, name: 'big.bin' }, 'fail');
  drive.hooks.intercept = (call) => (/FinishUpload/.test(call.url) ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(send());
  drive.hooks.intercept = null;
  drive.state.nodes.find((node) => node.id === id)!.name = 'B';
  drive.add('/A/big.bin', 'precious');
  await send();
  assert.deepEqual([drive.read('/A/big.bin'), drive.read('/B/big.bin') === content.toString('latin1')], ['precious', true]);
});

test('a file someone wrote over the unfinished one is kept, on resume and on cancel', async (t) => {
  const { drive, client, sessions, upload } = setup(t);
  drive.hooks.intercept = (call) => (/FinishUpload/.test(call.url) ? new Response(null, { status: 403 }) : undefined);
  await assert.rejects(upload());
  drive.hooks.intercept = null;
  const [saved] = await sessions.list();
  drive.edit('/big.bin', 'newer');
  await assert.rejects(upload(), { code: 'conflict' });
  assert.equal(drive.read('/big.bin'), 'newer');
  await sessions.save(saved!);
  await cancelUpload(client, sessions, saved!);
  assert.deepEqual([drive.read('/big.bin'), await sessions.list()], ['newer', []]);
});

test('an upload that opened but whose answer was lost goes on', async (t) => {
  const { drive, sessions, path, same } = setup(t);
  let lost = false;
  const client = createOneDriveClient({
    fetch: async (input, init) => {
      const response = await drive.fetch(input, init);
      if (lost || !String(input).includes('StartUploadFile')) return response;
      lost = true;
      throw new TypeError('socket closed');
    },
    session: { headers: async () => ({ authorization: 'Bearer test-access' }) }, sleep: async () => {},
  });
  await uploadFile({ client, sessions, now: () => new Date(0), pieceSize: PIECE, onProgress: () => {} }, path, { folder: { drive: '/drive', id: 'ROOT' }, name: 'big.bin' }, 'fail');
  same();
});

test('a finished upload that could not be checked is found by the next run', async (t) => {
  const { drive, sessions, upload, same } = setup(t);
  drive.hooks.intercept = ({ url }) => (url.includes(':/big.bin') && drive.calls.some((call) => call.url.includes('FinishUpload')) ? new Response(null, { status: 502 }) : undefined);
  await assert.rejects(upload(), { code: 'remote' });
  drive.hooks.intercept = null;
  await upload();
  same();
  assert.deepEqual(await sessions.list(), []);
});
