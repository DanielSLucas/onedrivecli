import type { Account } from '../../models.ts';
import type { Command } from '../command.ts';
import { graphClient, secretStore, signedInAccount } from '../session.ts';

const command: Command<Account & { secretStore: string }> = {
  name: 'auth status',
  summary: 'Check that the saved login still works (exit 3 when a new "onedrivecli auth" is needed)',
  // Renewing the login saves the rotated refresh token, except under --read-only (see graphClient).
  mutates: false,
  async run(ctx) {
    const store = secretStore(ctx);
    return { ...(await signedInAccount(ctx, graphClient(ctx, { store }))), secretStore: store.kind };
  },
};

export default command;
