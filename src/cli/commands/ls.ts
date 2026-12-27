import { CliError } from '../../errors.ts';
import { isFolder, listChildren, locate, take } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { optionalArgument, positiveInteger, TARGET_HELP } from '../input.ts';
import { renderItems } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'ls',
  summary: 'List a folder',
  usage: '[folder] [--limit N]',
  arguments: `[folder]  Folder to list: ${TARGET_HELP}; defaults to the root`,
  options: { limit: { type: 'string' } },
  optionHelp: { limit: { valueName: 'N', description: 'Maximum number of items to show; all by default.' } },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const limit = positiveInteger(input, 'limit', Infinity);
    const client = oneDriveClient(ctx);
    const { item, content } = await locate(client, optionalArgument(input, 0, 'the folder') ?? '/');
    if (!isFolder(item)) throw new CliError('usage', 'That item is not a folder; use "onedrivecli stat" to see it.');
    return (await take(listChildren(client, content), limit)).map((child) => child.item);
  },
  render: renderItems,
};

export default command;
