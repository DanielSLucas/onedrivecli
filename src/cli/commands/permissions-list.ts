import { locate } from '../../onedrive/items.ts';
import { listPermissions } from '../../onedrive/permissions.ts';
import type { Permission } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { renderPermissions } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<Permission[]> = {
  name: 'permissions list',
  summary: 'Show who can open an item, including sharing links',
  usage: '<item>',
  arguments: `<item>  ${TARGET_HELP}`,
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const client = oneDriveClient(ctx);
    return listPermissions(client, (await locate(client, argument(input, 0, 'the item'))).content);
  },
  render: renderPermissions,
};

export default command;
