import { copyItem, resolveDestination } from '../../onedrive/changes.ts';
import { locate, refuseRoot } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { renderItem } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem> = {
  name: 'cp',
  summary: 'Copy a file or folder inside OneDrive',
  usage: '<item> <destination>',
  arguments: `<item> <destination>  ${TARGET_HELP}; the destination is an existing folder or the path of the copy`,
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const source = argument(input, 0, 'the item');
    const target = argument(input, 1, 'the destination');
    const client = oneDriveClient(ctx);
    const { item, content } = await locate(client, source);
    refuseRoot(item);
    return copyItem(client, content, await resolveDestination(client, target, item.name), ({ percentageComplete }) =>
      ctx.log(`Copying ${item.name}${percentageComplete === null ? '...' : `: ${Math.round(percentageComplete)}%`}`));
  },
  render: renderItem,
};

export default command;
