import { moveItem, resolveDestination } from '../../onedrive/changes.ts';
import { locate, refuseRoot } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { renderItem } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem> = {
  name: 'mv',
  summary: 'Move or rename a file or folder',
  usage: '<item> <destination>',
  arguments: `<item> <destination>  ${TARGET_HELP}; the destination is an existing folder or the item's new path`,
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const source = argument(input, 0, 'the item');
    const target = argument(input, 1, 'the destination');
    const client = oneDriveClient(ctx);
    const { item, ref } = await locate(client, source);
    refuseRoot(item);
    return moveItem(client, ref, await resolveDestination(client, target, item.name, item.id));
  },
  render: renderItem,
};

export default command;
