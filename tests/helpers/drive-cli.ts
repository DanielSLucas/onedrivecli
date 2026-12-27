import { rmSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { env, signedInHome } from './fake-auth.ts';
import { runTestCli } from './cli.ts';
import { createFakeDrive, newState } from './fake-drive.ts';

/** A signed-in CLI talking to a fresh fake drive. `run` returns the output, `json` the parsed `data` of a successful run. */
export function driveCli(t: TestContext, options: { pageSize?: number } = {}) {
  const home = signedInHome();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drive = createFakeDrive(newState(), options);
  let seconds = 0; // Time passes, so that later runs are later.
  const now = () => new Date(Date.UTC(2026, 0, 2, 3, 4, 5 + seconds++));
  const run = (...argv: string[]) => runTestCli(['--store', home, ...argv], { env, fetch: drive.fetch, now });
  async function json<T = any>(...argv: string[]): Promise<T> {
    const result = await run('--json', ...argv);
    const parsed = JSON.parse(result.stdout);
    if (!parsed.ok) throw new Error(`${argv.join(' ')}: ${result.stdout}`);
    return parsed.data;
  }
  return { home, drive, run, json };
}
