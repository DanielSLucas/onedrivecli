import { listItems, take } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import { recentFiles } from '../../store/items.ts';
import type { Command } from '../command.ts';
import { positiveInteger } from '../input.ts';
import { answerOnline, withStore } from '../offline.ts';
import { renderItemPaths } from '../output.ts';
import { oneDriveClient } from '../session.ts';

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
    if (input.values.offline === true) return withStore(ctx, (db) => recentFiles(db, limit));
    return answerOnline(ctx, async () => {
      const items = await take(listItems(oneDriveClient(ctx), '/drive/recent'), limit);
      if (items.length === 0) ctx.log('OneDrive listed nothing. After a sync, "onedrivecli recent --offline" shows the last modified files.');
      return items;
    }, (db) => ({ data: recentFiles(db, limit), scope: null }));
  },
  render: renderItemPaths,
};

export default command;
