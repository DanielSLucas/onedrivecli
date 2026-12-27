import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDoctor } from '../../src/auth/doctor.ts';
import { DRIVE_ROUTE, env, signedInHome, TOKEN_ROUTE } from '../helpers/fake-auth.ts';
import { runTestCli } from '../helpers/cli.ts';
import { fakeFetch, type FakeRoute } from '../helpers/fake-fetch.ts';

async function doctor(home: string, routes: FakeRoute[]) {
  try {
    const run = await runTestCli(['--store', home, '--json', 'doctor'], { env, fetch: fakeFetch(routes).fetch });
    const result = JSON.parse(run.stdout);
    const checks = (result.data ?? result.error.details.checks) as { name: string; ok: boolean; detail: string }[];
    return { run, checks };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('doctor passes every check with a working login and shows no secret', async () => {
  const { run, checks } = await doctor(signedInHome(), [TOKEN_ROUTE, DRIVE_ROUTE]);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(checks.map(({ name, ok }) => [name, ok]), [['node', true], ['store', true], ['secretStore', true], ['drive', true]]);
  assert.doesNotMatch(run.stdout + run.stderr, /saved-refresh|rotated-refresh|test-access/);
});

test('doctor reports the first failure and skips the rest', async () => {
  const missing = await doctor(mkdtempSync(join(tmpdir(), 'onedrivecli-')), []);
  assert.equal(missing.run.code, 5);
  assert.deepEqual(missing.checks.map(({ ok }) => ok), [true, false, false, false]);
  assert.match(missing.checks[3]?.detail ?? '', /^skipped: store failed/);

  const rejected = await doctor(signedInHome(), [TOKEN_ROUTE, { url: DRIVE_ROUTE.url, status: 401 }]);
  assert.equal(rejected.run.code, 3);
  assert.match(rejected.run.stderr, /FAIL drive: /);
});

test('doctor refuses an old Node.js', async () => {
  const unused = () => { throw new Error('must not run'); };
  await assert.rejects(runDoctor({ account: 'default', home: '/none', nodeVersion: '22.1.0', createSecretStore: unused, createClient: unused, log: () => {} }), { code: 'usage' });
});
