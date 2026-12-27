import { mkdirSync } from 'node:fs';
import { requestDeviceCode, resolveClientId, waitForDeviceLogin } from '../../auth/devicecode.ts';
import { CliError } from '../../errors.ts';
import type { Account } from '../../models.ts';
import { accountDir } from '../../runtime/paths.ts';
import type { Command } from '../command.ts';
import { oneDriveClient, secretStore, signedInAccount } from '../session.ts';

const command: Command<Account & { secretStore: string }> = {
  name: 'auth',
  summary: 'Sign in with a device code and save the login for the account',
  mutates: true,
  async run(ctx) {
    const store = secretStore(ctx);
    const deps = { fetch: ctx.fetch, now: ctx.now, clientId: resolveClientId(ctx.env) };
    const code = await requestDeviceCode(deps);
    ctx.log(`To sign in, open ${code.verificationUri} and enter the code ${code.userCode}`);
    ctx.log('Waiting for sign-in...');
    const login = await waitForDeviceLogin(code, deps);
    if (!login.refreshToken) throw new CliError('auth_required', 'Microsoft returned no refresh token; the login cannot be kept.');

    // Proves the login reaches OneDrive before saving it.
    const account = await signedInAccount(ctx, oneDriveClient(ctx, { store, login }));
    // System stores keep nothing here, but the other commands know an account by its directory.
    mkdirSync(accountDir(ctx.home, ctx.account), { recursive: true, mode: 0o700 });
    await store.set(ctx.account, login.refreshToken);
    ctx.log(`Signed in; login saved in the ${store.kind} secret store.`);
    return { ...account, secretStore: store.kind };
  },
};

export default command;
