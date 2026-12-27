import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/auth/session.ts';
import { memorySecretStore, TOKEN_URL, tokenResponse } from '../helpers/fake-auth.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';

const clientId = 'test-client';

/** Sign-in service that rotates the refresh token on every call: refresh-1 -> refresh-2 -> … */
function rotating(expiresIn = 3600) {
  const used: (string | null)[] = [];
  const fetch = (async (_input, init) => {
    used.push(new URLSearchParams(String(init?.body)).get('refresh_token'));
    return Response.json(tokenResponse(`access-${used.length}`, `refresh-${used.length + 1}`, expiresIn));
  }) as typeof globalThis.fetch;
  return { fetch, used };
}

test('caches the token and shares one renewal between concurrent callers', async () => {
  const { store } = memorySecretStore({ work: 'refresh-1' });
  const { fetch, used } = rotating();
  const session = createSession({ account: 'work', store, fetch, clientId });
  assert.deepEqual(await Promise.all([session.headers(), session.headers()]), [{ authorization: 'Bearer access-1' }, { authorization: 'Bearer access-1' }]);
  await session.headers();
  assert.deepEqual(used, ['refresh-1']);
});

test('renews close to expiry, using and saving the rotated refresh token', async () => {
  const { store, secrets } = memorySecretStore({ work: 'refresh-1', other: 'other-refresh' });
  const { fetch, used } = rotating(600);
  let clock = new Date('2026-01-01T00:00:00.000Z');
  const session = createSession({ account: 'work', store, fetch, clientId, now: () => clock });
  await session.headers();
  clock = new Date('2026-01-01T00:05:00.000Z');
  await session.headers();
  clock = new Date('2026-01-01T00:09:00.000Z');
  assert.deepEqual(await Promise.all([session.headers(), session.headers()]), [{ authorization: 'Bearer access-2' }, { authorization: 'Bearer access-2' }]);
  assert.deepEqual(used, ['refresh-1', 'refresh-2']);
  assert.equal(secrets.get('work'), 'refresh-3');
  assert.equal(secrets.get('other'), 'other-refresh');
});

test('persistRotation false keeps the rotated refresh token in memory only', async () => {
  const { store, secrets } = memorySecretStore({ work: 'refresh-1' });
  const { fetch, used } = rotating(60);
  const session = createSession({ account: 'work', store, fetch, clientId, persistRotation: false });
  await session.headers();
  await session.headers();
  assert.deepEqual(used, ['refresh-1', 'refresh-2']);
  assert.equal(secrets.get('work'), 'refresh-1');
});

test('missing or rejected login is auth_required, and a later call retries', async () => {
  const { store, secrets } = memorySecretStore();
  const session = createSession({ account: 'work', store, fetch: rotating().fetch, clientId });
  await assert.rejects(session.headers(), { code: 'auth_required', message: /not signed in/ });
  secrets.set('work', 'refresh-1');
  assert.deepEqual(await session.headers(), { authorization: 'Bearer access-1' });

  const rejected = fakeFetch([{ method: 'POST', url: TOKEN_URL, status: 400, json: { error: 'invalid_grant' } }]);
  await assert.rejects(createSession({ account: 'work', store, fetch: rejected.fetch, clientId }).headers(), { code: 'auth_required' });
});

test('a fresh login is used without reading or writing the store', async () => {
  const { store, secrets } = memorySecretStore();
  const { fetch, used } = rotating();
  const login = { accessToken: 'login-access', refreshToken: 'login-refresh', expiresAt: new Date(Date.now() + 3600_000) };
  assert.deepEqual(await createSession({ account: 'work', store, fetch, clientId, login }).headers(), { authorization: 'Bearer login-access' });
  assert.equal(used.length, 0);
  assert.equal(secrets.size, 0);
});
