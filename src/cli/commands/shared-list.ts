import { listItems, take } from '../../graph/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { positiveInteger } from '../input.ts';
import { renderItems } from '../output.ts';
import { graphClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'shared list',
  summary: 'List items other people shared with you',
  usage: '[--limit 50]',
  options: { limit: { type: 'string' } },
  optionHelp: { limit: { valueName: 'N', description: 'Maximum number of items to show (default 50).' } },
  mutates: false,
  async run(ctx, input) {
    const items = await take(listItems(graphClient(ctx), '/me/drive/sharedWithMe?allowexternal=true'), positiveInteger(input, 'limit', 50));
    if (items.length === 0) ctx.log('OneDrive listed nothing. Microsoft is retiring this list; an item can still be opened with its sharing link, e.g. "onedrivecli stat LINK".');
    return items;
  },
  render: renderItems,
};

export default command;
