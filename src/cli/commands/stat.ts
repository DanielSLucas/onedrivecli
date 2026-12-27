import { locate } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { renderItem } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem> = {
  name: 'stat',
  summary: 'Show one file or folder',
  usage: '<item>',
  arguments: `<item>  ${TARGET_HELP}`,
  maxPositionals: 1,
  mutates: false,
  run: async (ctx, input) => (await locate(oneDriveClient(ctx), argument(input, 0, 'the item'))).item,
  render: renderItem,
};

export default command;
