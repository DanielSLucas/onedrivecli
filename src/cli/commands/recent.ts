import { listItems, take } from '../../graph/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { positiveInteger } from '../input.ts';
import { renderItemPaths } from '../output.ts';
import { graphClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'recent',
  summary: 'List recently used files',
  usage: '[--limit 20]',
  options: { limit: { type: 'string' } },
  optionHelp: { limit: { valueName: 'N', description: 'Maximum number of files to show (default 20).' } },
  mutates: false,
  async run(ctx, input) {
    return take(listItems(graphClient(ctx), '/me/drive/recent'), positiveInteger(input, 'limit', 20));
  },
  render: renderItemPaths,
};

export default command;
