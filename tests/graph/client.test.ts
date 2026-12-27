import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient } from '../../src/graph/client.ts';
import { fakeFetch, fakeSession } from '../helpers/fake-fetch.ts';

const BASE = 'https://graph.microsoft.com/v1.0';

function client(routes: Parameters<typeof fakeFetch>[0]) {
  const fake = fakeFetch(routes);
  const sleeps: number[] = [];
  return { graph: createGraphClient({ fetch: fake.fetch, session: fakeSession(), sleep: async (ms) => void sleeps.push(ms) }), calls: fake.calls, sleeps };
}

test('sends the token and a JSON body; extra headers cannot replace the token', async () => {
  const { graph, calls } = client([{ method: 'POST', url: `${BASE}/me/x`, status: 201, json: { id: '1' } }]);
  assert.deepEqual(await graph.json('/me/x', { method: 'POST', body: { a: 1 }, headers: { authorization: 'forged', prefer: 'x' } }), { id: '1' });
  assert.equal(calls[0]?.headers.authorization, 'Bearer test-token');
  assert.equal(calls[0]?.headers.prefer, 'x');
  assert.deepEqual(calls[0]?.body, { a: 1 });
});

test('429 and 503 with Retry-After wait and retry; beyond the budget it is rate_limited', async () => {
  const { graph, sleeps } = client([
    { url: `${BASE}/a`, status: 429, headers: { 'retry-after': '7' }, times: 1 },
    { url: `${BASE}/a`, status: 503, headers: { 'retry-after': '2' }, times: 1 },
    { url: `${BASE}/a`, json: { ok: true } },
    { url: `${BASE}/b`, status: 429 },
  ]);
  assert.deepEqual(await graph.json('/a'), { ok: true });
  assert.deepEqual(sleeps.splice(0), [7000, 2000]);
  await assert.rejects(graph.json('/b'), { code: 'rate_limited', details: { retryAfterSeconds: 8 } });
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test('maps failures to error codes without the query string', async () => {
  const error = (code: string) => ({ error: { code, message: 'private detail' } });
  const cases: [number, unknown, string][] = [
    [401, null, 'auth_required'], [404, error('itemNotFound'), 'not_found'], [409, error('nameAlreadyExists'), 'conflict'],
    [507, null, 'remote'], [500, 'not an object', 'remote'], [503, null, 'remote'],
  ];
  for (const [status, json, code] of cases) {
    const { graph } = client([{ url: `${BASE}/x?secret=1`, status, json }]);
    await assert.rejects(graph.json('/x?secret=1'), (thrown: Error & { code: string }) => {
      assert.equal(thrown.code, code, String(status));
      assert.doesNotMatch(thrown.message, /secret|private detail/);
      return true;
    });
  }
});

test('preauthenticated requests carry no token, require https and hide the URL on failure', async () => {
  const { graph, calls } = client([{ url: 'https://up.example.test/?tempauth=abc', status: 500 }]);
  await assert.rejects(graph.preauthenticated('https://up.example.test/?tempauth=abc'), (error: Error) => {
    assert.doesNotMatch(error.message, /tempauth|example/);
    return true;
  });
  assert.equal(calls[0]?.headers.authorization, undefined);
  await assert.rejects(graph.preauthenticated('http://up.example.test/'), { code: 'remote' });
  assert.equal(calls.length, 1);
});

test('a very long Retry-After fails at once, and a refused transfer link is not a lost login', async () => {
  const { graph, sleeps } = client([
    { url: `${BASE}/a`, status: 429, headers: { 'retry-after': '86400' } },
    { url: 'https://up.example.test/', status: 401 },
    { url: `${BASE}/moved`, status: 302, headers: { location: 'https://x.example.test/' } },
  ]);
  await assert.rejects(graph.json('/a'), { code: 'rate_limited', details: { retryAfterSeconds: 86400 } });
  assert.deepEqual(sleeps, []);
  await assert.rejects(graph.preauthenticated('https://up.example.test/'), { code: 'remote' });
  await assert.rejects(graph.json('/moved'), { code: 'remote' });
});

test('redirects are returned, not followed', async () => {
  const { graph, calls } = client([{ url: `${BASE}/content`, status: 302, headers: { location: 'https://dl.example.test/x' } }]);
  assert.equal((await graph.request('/content')).headers.get('location'), 'https://dl.example.test/x');
  assert.equal(calls.length, 1);
});

test('a request timeout is a remote error', async () => {
  const graph = createGraphClient({
    fetch: (_input, init) => new Promise((_resolve, reject) => {
      const fallback = setTimeout(() => reject(new Error('fetch did not time out')), 2000);
      init?.signal?.addEventListener('abort', () => { clearTimeout(fallback); reject(new Error('aborted')); }, { once: true });
    }),
    session: fakeSession(),
    requestTimeoutMs: 10,
  });
  await assert.rejects(graph.json('/slow?x=1'), { code: 'remote', message: 'OneDrive did not answer in time (GET /v1.0/slow).' });
});

test('pages follow nextLink, expose deltaLink and refuse links to other hosts', async () => {
  const { graph } = client([
    { url: `${BASE}/list`, json: { value: [1], '@odata.nextLink': `${BASE}/list?p=2` } },
    { url: `${BASE}/list?p=2`, json: { value: [2], '@odata.deltaLink': `${BASE}/list?token=t` } },
  ]);
  const seen = [];
  for await (const page of graph.pages<number>('/list')) seen.push(page);
  assert.deepEqual(seen.map((page) => page.items), [[1], [2]]);
  assert.equal(seen[1]?.deltaLink, `${BASE}/list?token=t`);

  const evil = client([{ url: `${BASE}/list`, json: { value: [], '@odata.nextLink': 'https://other.example.test/x' } }]);
  await assert.rejects(async () => { for await (const page of evil.graph.pages('/list')) void page; }, (error: Error) => {
    assert.equal(error.message, 'OneDrive returned a link to an unexpected host; refusing to follow it.');
    return true;
  });
  await assert.rejects(evil.graph.json('https://other.example.test/saved'), { code: 'remote' });
  assert.equal(evil.calls.length, 1);
});
