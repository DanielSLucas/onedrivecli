import { CliError } from '../../errors.ts';
import { locate } from '../../onedrive/items.ts';
import { ROLES, updatePermission } from '../../onedrive/permissions.ts';
import type { Permission } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, choice, TARGET_HELP } from '../input.ts';
import { renderPermissions } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<Permission> = {
  name: 'permissions update',
  summary: 'Change what a permission allows',
  usage: '<item> <permission-id> --role read|write',
  arguments: `<item> <permission-id>  ${TARGET_HELP}; permission id from "permissions list"`,
  options: { role: { type: 'string' } },
  optionHelp: { role: { valueName: 'ROLE', description: 'read or write.' } },
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    const id = argument(input, 1, 'the permission id');
    if (input.values.role === undefined) throw new CliError('usage', 'Missing --role: read or write.');
    const role = choice(input, 'role', ROLES, 'read');
    const client = oneDriveClient(ctx);
    return updatePermission(client, (await locate(client, target)).content, id, role);
  },
  render: (permission) => renderPermissions([permission]),
};

export default command;
