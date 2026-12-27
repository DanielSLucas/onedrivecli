import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOneDriveClient } from '../../src/onedrive/client.ts';
import { fakeFetch, fakeSession } from '../helpers/fake-fetch.ts';

const BASE = 'https://my.microsoftpersonalcontent.com/_api/v2.0';

function client(routes: Parameters<typeof fakeFetch>[0]) {
  const fake = fakeFetch(routes);
  const sleeps: number[] = [];
  return { onedrive: createOneDriveClient({ fetch: fake.fetch, session: fakeSession(), sleep: async (ms) => void sleeps.push(ms) }), calls: fake.calls, sleeps };
}

test('sends the token and a JSON body; extra headers cannot replace the token', async () => {
  const { onedrive, calls } = client([{ method: 'POST', url: `${BASE}/me/x`, status: 201, json: { id: '1' } }]);
  assert.deepEqual(await onedrive.json('/me/x', { method: 'POST', body: { a: 1 }, headers: { authorization: 'forged', prefer: 'x' } }), { id: '1' });
  assert.equal(calls[0]?.headers.authorization, 'Bearer test-token');
  assert.equal(calls[0]?.headers.prefer, 'x');
  assert.deepEqual(calls[0]?.body, { a: 1 });
});

test('429 and 503 with Retry-After wait and retry; beyond the budget it is rate_limited', async () => {
  const { onedrive, sleeps } = client([
    { url: `${BASE}/a`, status: 429, headers: { 'retry-after': '7' }, times: 1 },
    { url: `${BASE}/a`, status: 503, headers: { 'retry-after': '2' }, times: 1 },
    { url: `${BASE}/a`, json: { ok: true } },
    { url: `${BASE}/b`, status: 429 },
  ]);
  assert.deepEqual(await onedrive.json('/a'), { ok: true });
  assert.deepEqual(sleeps.splice(0), [7000, 2000]);
  await assert.rejects(onedrive.json('/b'), { code: 'rate_limited', details: { retryAfterSeconds: 8 } });
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test('maps failures to error codes without the query string', async () => {
  const error = (code: string) => ({ error: { code, message: 'private detail' } });
  const cases: [number, unknown, string][] = [
    [401, null, 'auth_required'], [404, error('itemNotFound'), 'not_found'], [409, error('nameAlreadyExists'), 'conflict'],
    [507, null, 'remote'], [500, 'not an object', 'remote'], [503, null, 'remote'],
  ];
  for (const [status, json, code] of cases) {
    const { onedrive } = client([{ url: `${BASE}/x?secret=1`, status, json }]);
    await assert.rejects(onedrive.json('/x?secret=1'), (thrown: Error & { code: string }) => {
      assert.equal(thrown.code, code, String(status));
      assert.doesNotMatch(thrown.message, /secret|private detail/);
      return true;
    });
  }
});

test('preauthenticated requests carry no token, require https and hide the URL on failure', async () => {
  const { onedrive, calls } = client([{ url: 'https://up.example.test/?tempauth=abc', status: 500 }]);
  await assert.rejects(onedrive.preauthenticated('https://up.example.test/?tempauth=abc'), (error: Error) => {
    assert.doesNotMatch(error.message, /tempauth|example/);
    return true;
  });
  assert.equal(calls[0]?.headers.authorization, undefined);
  await assert.rejects(onedrive.preauthenticated('http://up.example.test/'), { code: 'remote' });
  assert.equal(calls.length, 1);
});

test('a very long Retry-After fails at once, and a refused transfer link is not a lost login', async () => {
  const { onedrive, sleeps } = client([
    { url: `${BASE}/a`, status: 429, headers: { 'retry-after': '86400' } },
    { url: 'https://up.example.test/', status: 401 },
    { url: `${BASE}/moved`, status: 302, headers: { location: 'https://x.example.test/' } },
  ]);
  await assert.rejects(onedrive.json('/a'), { code: 'rate_limited', details: { retryAfterSeconds: 86400 } });
  assert.deepEqual(sleeps, []);
  await assert.rejects(onedrive.preauthenticated('https://up.example.test/'), { code: 'remote' });
  await assert.rejects(onedrive.json('/moved'), { code: 'remote' });
});

test('redirects are returned, not followed', async () => {
  const { onedrive, calls } = client([{ url: `${BASE}/content`, status: 302, headers: { location: 'https://dl.example.test/x' } }]);
  assert.equal((await onedrive.request('/content')).headers.get('location'), 'https://dl.example.test/x');
  assert.equal(calls.length, 1);
});

test('a request timeout is a remote error', async () => {
  const onedrive = createOneDriveClient({
    fetch: (_input, init) => new Promise((_resolve, reject) => {
      const fallback = setTimeout(() => reject(new Error('fetch did not time out')), 2000);
      init?.signal?.addEventListener('abort', () => { clearTimeout(fallback); reject(new Error('aborted')); }, { once: true });
    }),
    session: fakeSession(),
    requestTimeoutMs: 10,
  });
  await assert.rejects(onedrive.json('/slow?x=1'), { code: 'remote', message: 'OneDrive did not answer in time (GET /_api/v2.0/slow).' });
});

test('pages follow nextLink, expose deltaLink and refuse links to other hosts', async () => {
  const { onedrive } = client([
    { url: `${BASE}/list`, json: { value: [1], '@odata.nextLink': `${BASE}/list?p=2` } },
    { url: `${BASE}/list?p=2`, json: { value: [2], '@odata.deltaLink': `${BASE}/list?token=t` } },
  ]);
  const seen = [];
  for await (const page of onedrive.pages<number>('/list')) seen.push(page);
  assert.deepEqual(seen.map((page) => page.items), [[1], [2]]);
  assert.equal(seen[1]?.deltaLink, `${BASE}/list?token=t`);

  const evil = client([{ url: `${BASE}/list`, json: { value: [], '@odata.nextLink': 'https://other.example.test/x' } }]);
  await assert.rejects(async () => { for await (const page of evil.onedrive.pages('/list')) void page; }, (error: Error) => {
    assert.equal(error.message, 'OneDrive returned a link to an unexpected host; refusing to follow it.');
    return true;
  });
  await assert.rejects(evil.onedrive.json('https://other.example.test/saved'), { code: 'remote' });
  assert.equal(evil.calls.length, 1);
});
