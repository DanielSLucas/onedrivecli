import type { DatabaseSync } from 'node:sqlite';
import { locate } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { answerOffline, answerOnline, locateStored, OFFLINE_HELP, toDriveItem } from '../offline.ts';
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
    const stored = (db: DatabaseSync) => {
      const item = locateStored(db, target);
      return { data: toDriveItem(item), scope: item };
    };
    if (input.values.offline === true) return answerOffline(ctx, stored);
    return answerOnline(ctx, async () => (await locate(oneDriveClient(ctx), target)).item, stored);
  },
  render: renderItem,
};

export default command;
