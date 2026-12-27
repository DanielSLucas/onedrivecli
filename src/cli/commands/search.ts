import type { DatabaseSync } from 'node:sqlite';
import { CliError } from '../../errors.ts';
import { requireFolder } from '../../onedrive/changes.ts';
import { take } from '../../onedrive/items.ts';
import { searchItems } from '../../onedrive/search.ts';
import type { DriveItem } from '../../models.ts';
import { searchItems as searchStore } from '../../store/items.ts';
import type { Command } from '../command.ts';
import { positiveInteger, text } from '../input.ts';
import { answerOnline, locateStoredFolder, withStore } from '../offline.ts';
import { renderItemPaths } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'search',
  summary: 'Search files and folders by name',
  usage: '<query> [--in FOLDER] [--limit 50] [--offline]',
  arguments: '<query>  Text to look for in the names',
  options: { in: { type: 'string' }, limit: { type: 'string' }, offline: { type: 'boolean' } },
  optionHelp: {
    in: { valueName: 'FOLDER', description: 'Search only inside this folder.' },
    limit: { valueName: 'N', description: 'Maximum number of items to show (default 50).' },
    offline: { description: 'Search names in the local store instead; needs "onedrivecli sync" first.' },
  },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const query = input.positionals[0]?.trim();
    if (!query) throw new CliError('usage', 'Missing the search query: pass it after the command.');
    const limit = positiveInteger(input, 'limit', 50);
    const folder = text(input, 'in');
    const stored = (db: DatabaseSync) => {
      const scope = folder === undefined ? null : locateStoredFolder(db, folder);
      return { data: searchStore(db, query, { limit, ...(scope ? { folderId: scope.id } : {}) }), scope };
    };
    if (input.values.offline === true) return withStore(ctx, stored).data;
    return answerOnline(ctx, async () => {
      const client = oneDriveClient(ctx);
      return take(searchItems(client, folder === undefined ? null : await requireFolder(client, folder), query), limit);
    }, (db) => {
      // OneDrive finds any text; the store indexes words, so an empty result here would be a wrong answer.
      if (!/[\p{L}\p{N}]/u.test(query)) throw new CliError('usage', 'It only finds words with letters or numbers.');
      return stored(db);
    });
  },
  render: renderItemPaths,
};

export default command;
