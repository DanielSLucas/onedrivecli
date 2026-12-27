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
  const run = (...argv: string[]) => runTestCli(['--store', home, ...argv], { env, fetch: drive.fetch });
  async function json<T = any>(...argv: string[]): Promise<T> {
    const result = await run('--json', ...argv);
    const parsed = JSON.parse(result.stdout);
    if (!parsed.ok) throw new Error(`${argv.join(' ')}: ${result.stdout}`);
    return parsed.data;
  }
  return { home, drive, run, json };
}
