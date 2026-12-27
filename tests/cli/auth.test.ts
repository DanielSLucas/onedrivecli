import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEVICECODE_URL, DRIVE_ROUTE, env, signedInHome, TOKEN_ROUTE, TOKEN_URL, tokenResponse } from '../helpers/fake-auth.ts';
import { runTestCli } from '../helpers/cli.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';

const DEVICECODE_ROUTE = { method: 'POST', url: DEVICECODE_URL, json: { device_code: 'test-device-code', user_code: 'ABCD-EFGH', verification_uri: 'https://example.test/link', expires_in: 900, interval: 0 } };
const LOGIN_ROUTE = { method: 'POST', url: TOKEN_URL, json: tokenResponse('login-access', 'login-refresh') };
const ACCOUNT = { userId: 'user-1', displayName: 'Alice Example', driveId: 'drive-1', driveType: 'personal', secretStore: 'file' };

function tempHome(t: { after: (fn: () => void) => void }, home = mkdtempSync(join(tmpdir(), 'onedrivecli-'))): string {
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('auth shows the code on stderr, checks OneDrive and saves the login', async (t) => {
  const home = tempHome(t);
  const { fetch } = fakeFetch([DEVICECODE_ROUTE, { method: 'POST', url: TOKEN_URL, status: 400, json: { error: 'authorization_pending' }, times: 1 }, LOGIN_ROUTE, DRIVE_ROUTE]);
  const run = await runTestCli(['--store', home, '--account', 'work', '--json', 'auth'], { env, fetch });

  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).data, { name: 'work', ...ACCOUNT });
  assert.match(run.stderr, /https:\/\/example\.test\/link.*ABCD-EFGH/);
  for (const secret of ['login-refresh', 'login-access', 'test-device-code']) {
    assert.ok(!run.stdout.includes(secret) && !run.stderr.includes(secret), 'output leaks a secret');
  }
  assert.equal(readFileSync(join(home, 'accounts', 'work', 'refresh_token'), 'utf8'), 'login-refresh');
});

test('auth saves nothing when OneDrive rejects the login, and is refused under --read-only', async (t) => {
  const home = tempHome(t);
  const { fetch } = fakeFetch([DEVICECODE_ROUTE, LOGIN_ROUTE, { url: DRIVE_ROUTE.url, status: 401 }]);
  assert.equal((await runTestCli(['--store', home, 'auth'], { env, fetch })).code, 3);
  assert.equal(existsSync(join(home, 'accounts', 'default', 'refresh_token')), false);
  assert.equal((await runTestCli(['--read-only', 'auth'], { env })).code, 4);
});

for (const [flags, saved] of [[[], 'rotated-refresh'], [['--read-only'], 'saved-refresh']] as const) {
  test(`auth status ${flags.join(' ') || '(default)'} renews the login and leaves ${saved} saved`, async (t) => {
    const home = tempHome(t, signedInHome());
    const run = await runTestCli(['--store', home, ...flags, '--json', 'auth', 'status'], { env, fetch: fakeFetch([TOKEN_ROUTE, DRIVE_ROUTE]).fetch });
    assert.equal(run.code, 0, run.stdout);
    assert.deepEqual(JSON.parse(run.stdout).data, { name: 'default', ...ACCOUNT });
    assert.equal(readFileSync(join(home, 'accounts', 'default', 'refresh_token'), 'utf8'), saved);
  });
}

test('auth status without a login exits with auth_required', async (t) => {
  const run = await runTestCli(['--store', tempHome(t), '--json', 'auth', 'status'], { env });
  assert.equal(run.code, 3);
  assert.equal(JSON.parse(run.stdout).error.code, 'auth_required');
});

test('drive info shows the quota', async (t) => {
  const run = await runTestCli(['--store', tempHome(t, signedInHome()), 'drive', 'info'], { env, fetch: fakeFetch([TOKEN_ROUTE, DRIVE_ROUTE]).fetch });
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /ownerName\s+Alice Example/);
  assert.match(run.stdout, /remaining\s+4\.0 GB/);
});
