import { CliError } from '../../errors.ts';
import { locate, searchItems, take } from '../../graph/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { positiveInteger, text } from '../input.ts';
import { renderItemPaths } from '../output.ts';
import { graphClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'search',
  summary: 'Search files and folders by name and content',
  usage: '<query> [--in FOLDER] [--limit 50]',
  arguments: '<query>  Text to search for',
  options: { in: { type: 'string' }, limit: { type: 'string' } },
  optionHelp: {
    in: { valueName: 'FOLDER', description: 'Search only inside this folder.' },
    limit: { valueName: 'N', description: 'Maximum number of items to show (default 50).' },
  },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const query = input.positionals[0]?.trim();
    if (!query) throw new CliError('usage', 'Missing the search query: pass it after the command.');
    const limit = positiveInteger(input, 'limit', 50);
    const folder = text(input, 'in');
    const client = graphClient(ctx);
    return take(searchItems(client, folder === undefined ? null : (await locate(client, folder)).content, query), limit);
  },
  render: renderItemPaths,
};

export default command;
