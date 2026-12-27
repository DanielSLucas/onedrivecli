import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOneDriveClient } from '../../src/onedrive/client.ts';
import { downloadFile, safeName } from '../../src/transfer/download.ts';
import { fakeSession } from '../helpers/fake-fetch.ts';

function setup(t: TestContext, body: () => BodyInit | null) {
  const dir = mkdtempSync(join(tmpdir(), 'onedrivecli-download-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: { url: string; auth: string | null; signal: AbortSignal }[] = [];
  const client = createOneDriveClient({
    session: fakeSession(),
    fetch: (async (input, init) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization'), signal: init!.signal! });
      return String(input).startsWith('https://my.microsoftpersonalcontent.com/') ? new Response(null, { status: 302, headers: { location: 'https://dl.example.test/x?tempauth=secret' } }) : new Response(body());
    }) as typeof fetch,
  });
  return { dir, path: join(dir, 'f.txt'), client, calls };
}

test('follows the download link without the token', async (t) => {
  const { path, client, calls } = setup(t, () => 'hello');
  assert.deepEqual(await downloadFile(client, '/drive/items/1/content', path, { overwrite: false, size: 5 }), { path, bytes: 5 });
  assert.equal(readFileSync(path, 'utf8'), 'hello');
  assert.deepEqual(calls.map(({ auth }) => auth), ['Bearer test-token', null]);
});

test('refuses to replace a file before downloading anything, unless told to', async (t) => {
  const { path, client, calls } = setup(t, () => 'new');
  writeFileSync(path, 'old');
  await assert.rejects(downloadFile(client, '/x', path, { overwrite: false, size: 3 }), { code: 'conflict' });
  assert.equal(calls.length, 0);
  await downloadFile(client, '/x', path, { overwrite: true, size: 3 });
  assert.equal(readFileSync(path, 'utf8'), 'new');
});

test('a short, broken or stalled download leaves nothing behind and keeps the old file', async (t) => {
  const broken = () => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('he')); }, pull(c) { c.error(new Error('reset')); } });
  for (const [body, message] of [[() => 'hel', /incomplete: got 3 of 5/], [broken, /interrupted/]] as const) {
    const { dir, path, client } = setup(t, body);
    writeFileSync(path, 'old');
    await assert.rejects(downloadFile(client, '/x', path, { overwrite: true, size: 5 }), { code: 'remote', message });
    assert.deepEqual(readdirSync(dir), ['f.txt']);
    assert.equal(readFileSync(path, 'utf8'), 'old');
  }
  const stalled = setup(t, () => null);
  const client = createOneDriveClient({
    session: fakeSession(),
    fetch: (async (input, init) => String(input).startsWith('https://my.microsoftpersonalcontent.com/')
      ? new Response(null, { status: 302, headers: { location: 'https://dl.example.test/' } })
      : new Response(new ReadableStream({ start(c) { init!.signal!.addEventListener('abort', () => c.error(new Error('aborted'))); } }))) as typeof fetch,
  });
  await assert.rejects(downloadFile(client, '/x', stalled.path, { overwrite: false, size: 5, stallMs: 20 }), /stalled/);
  assert.deepEqual(readdirSync(stalled.dir), []);
});

test('names from OneDrive stay inside the target directory', () => {
  assert.deepEqual(['a.txt', '../x', '..', 'a\\..\\b', ''].map(safeName), ['a.txt', 'x', 'file', 'b', 'file']);
});

test('names as long as the system allows can be saved, and local problems are usage errors', async (t) => {
  const { dir, client } = setup(t, () => 'x');
  const options = { overwrite: true, size: 1 };
  assert.equal((await downloadFile(client, '/x', join(dir, 'ç'.repeat(127)), options)).bytes, 1);
  writeFileSync(join(dir, 'file'), '');
  await assert.rejects(downloadFile(client, '/x', join(dir, 'file', 'x'), options), { code: 'usage' });
  await assert.rejects(downloadFile(client, '/x', dir, options), { code: 'conflict' });
});

test('an interrupted process removes its partial file and dies of the signal', { skip: process.platform === 'win32' }, async (t) => {
  const { dir } = setup(t, () => null);
  const script = `
    import { downloadFile } from ${JSON.stringify(new URL('../../src/transfer/download.ts', import.meta.url).href)};
    const client = {
      request: async () => new Response(null, { headers: { location: 'x' } }),
      preauthenticated: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3)); setTimeout(() => console.log('ready'), 100); } })),
    };
    await downloadFile(client, '/x', ${JSON.stringify(join(dir, 'f.txt'))}, { overwrite: false, size: 5 });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  assert.equal(readdirSync(dir).length, 1);
  child.kill('SIGTERM');
  assert.deepEqual(await once(child, 'exit'), [null, 'SIGTERM']);
  assert.deepEqual(readdirSync(dir), []);
});
