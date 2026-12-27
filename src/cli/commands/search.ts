import type { DatabaseSync } from 'node:sqlite';
import { CliError } from '../../errors.ts';
import { requireFolder } from '../../onedrive/changes.ts';
import { pathSegments, take } from '../../onedrive/items.ts';
import { searchItems } from '../../onedrive/search.ts';
import type { DriveItem } from '../../models.ts';
import { databasePath } from '../../runtime/paths.ts';
import { openDatabase } from '../../store/database.ts';
import { findFolder, getItem, searchItems as searchStore } from '../../store/items.ts';
import type { Command } from '../command.ts';
import { positiveInteger, text } from '../input.ts';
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
    if (input.values.offline === true) {
      const db = openDatabase(databasePath(ctx.home, ctx.account), { readOnly: true });
      try {
        return searchStore(db, query, { limit, ...(folder === undefined ? {} : { folderId: storedFolder(db, folder) }) });
      } finally {
        db.close();
      }
    }
    const client = oneDriveClient(ctx);
    if (folder === undefined) return take(searchItems(client, null, query), limit);
    return take(searchItems(client, await requireFolder(client, folder), query), limit);
  },
  render: renderItemPaths,
};

export default command;

function storedFolder(db: DatabaseSync, folder: string): string {
  if (/^https?:\/\//i.test(folder)) throw new CliError('usage', 'With --offline, --in takes a path or an id.');
  const item = folder.startsWith('id:') ? getItem(db, folder.slice(3)) : null;
  const id = folder.startsWith('id:') ? (item?.kind === 'folder' && item.deletedAt === null ? item.id : null) : findFolder(db, `/${pathSegments(folder).join('/')}`);
  if (id === null) throw new CliError('not_found', `The folder "${folder}" is not in the local store.`);
  return id;
}
