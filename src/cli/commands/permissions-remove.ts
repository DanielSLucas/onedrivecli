import { CliError } from '../../errors.ts';
import { locate } from '../../onedrive/items.ts';
import { removePermission } from '../../onedrive/permissions.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<{ removed: string }> = {
  name: 'permissions remove',
  summary: 'Revoke a permission or sharing link',
  usage: '<item> <permission-id> --yes',
  arguments: `<item> <permission-id>  ${TARGET_HELP}; permission id from "permissions list"`,
  options: { yes: { type: 'boolean', short: 'y' } },
  optionHelp: { yes: { description: 'Confirm that people using it lose access.' } },
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    const id = argument(input, 1, 'the permission id');
    if (input.values.yes !== true) throw new CliError('usage', 'Missing --yes: confirm revoking the permission.');
    const client = oneDriveClient(ctx);
    await removePermission(client, (await locate(client, target)).content, id);
    return { removed: id };
  },
};

export default command;
