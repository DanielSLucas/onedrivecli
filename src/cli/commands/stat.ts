import { locate } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { locateStored, OFFLINE_HELP, reportCoverage, toDriveItem, withStore } from '../offline.ts';
import { renderItem } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem> = {
  name: 'stat',
  summary: 'Show one file or folder',
  usage: '<item> [--offline]',
  arguments: `<item>  ${TARGET_HELP}`,
  options: { offline: { type: 'boolean' } },
  optionHelp: { offline: { description: `Show what the local store has instead; ${OFFLINE_HELP}` } },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    if (input.values.offline !== true) return (await locate(oneDriveClient(ctx), target)).item;
    return withStore(ctx, (db) => {
      const item = locateStored(db, target);
      reportCoverage(ctx, db, item);
      return toDriveItem(item);
    });
  },
  render: renderItem,
};

export default command;
