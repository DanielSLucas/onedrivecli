import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { CliError, type ErrorCode } from '../errors.ts';
import type { OneDriveClient } from '../onedrive/client.ts';
import { getDrive } from '../onedrive/drive.ts';
import { accountDir } from '../runtime/paths.ts';
import type { SecretStore } from './secrets.ts';

const CHECKS = ['node', 'store', 'secretStore', 'drive'] as const;

export interface DoctorCheck {
  name: (typeof CHECKS)[number];
  ok: boolean;
  detail: string;
}

export interface DoctorDeps {
  account: string;
  home: string;
  nodeVersion: string;
  createSecretStore: () => SecretStore;
  createClient: (store: SecretStore) => OneDriveClient;
  log: (message: string) => void;
}

/** Checks the installation, the saved login and OneDrive access, in order; the first failure skips the rest. */
export async function runDoctor({ account, home, nodeVersion, createSecretStore, createClient, log }: DoctorDeps): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  function record(name: DoctorCheck['name'], ok: boolean, detail: string): void {
    checks.push({ name, ok, detail });
    log(`${ok ? 'OK' : detail.startsWith('skipped:') ? 'SKIP' : 'FAIL'} ${name}: ${detail}`);
  }

  function fail(name: DoctorCheck['name'], code: ErrorCode, detail: string): never {
    record(name, false, detail);
    for (const skipped of CHECKS.slice(CHECKS.indexOf(name) + 1)) record(skipped, false, `skipped: ${name} failed`);
    throw new CliError(code, 'Doctor found a problem; see the checks for details.', { checks });
  }

  const majorVersion = Number(nodeVersion.replace(/^v/, '').split('.')[0]);
  if (!(majorVersion >= 24)) fail('node', 'usage', `Node.js ${nodeVersion} is unsupported; use version 24 or newer.`);
  record('node', true, `Node.js ${nodeVersion}`);

  const directory = accountDir(home, account);
  let isDirectory = false;
  try {
    isDirectory = (await stat(directory)).isDirectory();
    if (isDirectory) await access(directory, constants.W_OK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail('store', 'not_found', 'Account directory does not exist. Run "onedrivecli auth".');
    fail('store', 'usage', 'Account directory is not writable.');
  }
  if (!isDirectory) fail('store', 'usage', 'Account store path is not a directory.');
  record('store', true, 'Account directory exists and is writable.');

  let store: SecretStore;
  let hasSavedLogin: boolean;
  try {
    store = createSecretStore();
    hasSavedLogin = Boolean(await store.get(account));
  } catch (error) {
    fail('secretStore', error instanceof CliError ? error.code : 'usage', error instanceof CliError && error.code === 'usage' ? error.message : 'Selected secret store is unavailable or could not be read.');
  }
  if (!hasSavedLogin) fail('secretStore', 'auth_required', `Secret store: ${store.kind}; no saved login.`);
  record('secretStore', true, `Secret store: ${store.kind}; saved login found.`);

  try {
    const drive = await getDrive(createClient(store));
    record('drive', true, `Signed in; drive type: ${drive.type ?? 'unknown'}.`);
  } catch (error) {
    fail('drive', error instanceof CliError ? error.code : 'remote', error instanceof CliError ? error.message : 'Could not reach OneDrive.');
  }
  return checks;
}
