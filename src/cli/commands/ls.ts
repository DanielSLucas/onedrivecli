import { CliError } from '../../errors.ts';
import { isFolder, listChildren, locate, take } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import { listStoredChildren } from '../../store/items.ts';
import type { Command } from '../command.ts';
import { optionalArgument, positiveInteger, TARGET_HELP } from '../input.ts';
import { locateStoredFolder, OFFLINE_HELP, reportCoverage, toDriveItem, withStore } from '../offline.ts';
import { renderItems } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'ls',
  summary: 'List a folder',
  usage: '[folder] [--limit N] [--offline]',
  arguments: `[folder]  Folder to list: ${TARGET_HELP}; defaults to the root`,
  options: { limit: { type: 'string' }, offline: { type: 'boolean' } },
  optionHelp: {
    limit: { valueName: 'N', description: 'Maximum number of items to show; all by default.' },
    offline: { description: `List what the local store has instead; ${OFFLINE_HELP}` },
  },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const limit = positiveInteger(input, 'limit', Infinity);
    const target = optionalArgument(input, 0, 'the folder') ?? '/';
    if (input.values.offline === true) {
      return withStore(ctx, (db) => {
        const folder = locateStoredFolder(db, target);
        reportCoverage(ctx, db, folder);
        return listStoredChildren(db, folder).slice(0, limit).map(toDriveItem);
      });
    }
    const client = oneDriveClient(ctx);
    const { item, content } = await locate(client, target);
    if (!isFolder(item)) throw new CliError('usage', 'That item is not a folder; use "onedrivecli stat" to see it.');
    return (await take(listChildren(client, content), limit)).map((child) => child.item);
  },
  render: renderItems,
};

export default command;
