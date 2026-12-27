import { listItems, take } from '../../graph/items.ts';
import type { DriveItem } from '../../models.ts';
import { databasePath } from '../../runtime/paths.ts';
import { openDatabase } from '../../store/database.ts';
import { recentFiles } from '../../store/items.ts';
import type { Command } from '../command.ts';
import { positiveInteger } from '../input.ts';
import { renderItemPaths } from '../output.ts';
import { graphClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'recent',
  summary: 'List recently used files',
  usage: '[--limit 20] [--offline]',
  options: { limit: { type: 'string' }, offline: { type: 'boolean' } },
  optionHelp: {
    limit: { valueName: 'N', description: 'Maximum number of files to show (default 20).' },
    offline: { description: 'List the last modified files of the local store instead; needs "onedrivecli sync" first.' },
  },
  mutates: false,
  async run(ctx, input) {
    const limit = positiveInteger(input, 'limit', 20);
    if (input.values.offline === true) {
      const db = openDatabase(databasePath(ctx.home, ctx.account), { readOnly: true });
      try {
        return recentFiles(db, limit);
      } finally {
        db.close();
      }
    }
    const items = await take(listItems(graphClient(ctx), '/me/drive/recent'), limit);
    if (items.length === 0) ctx.log('OneDrive listed nothing. Microsoft is retiring this list; after a sync, "onedrivecli recent --offline" shows the last modified files.');
    return items;
  },
  render: renderItemPaths,
};

export default command;
