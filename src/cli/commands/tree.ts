import type { DatabaseSync } from 'node:sqlite';
import { CliError } from '../../errors.ts';
import { errorStatus } from '../../onedrive/client.ts';
import { isFolder, listChildren, locate, type ItemRef } from '../../onedrive/items.ts';
import type { DriveItem, StoredItem } from '../../models.ts';
import { listStoredChildren } from '../../store/items.ts';
import type { Command, CommandContext } from '../command.ts';
import { optionalArgument, positiveInteger, TARGET_HELP } from '../input.ts';
import { answerOffline, answerOnline, locateStoredFolder, OFFLINE_HELP, toDriveItem, type StoredAnswer } from '../offline.ts';
import { displayName } from '../output.ts';
import { oneDriveClient } from '../session.ts';

/** `depth` is 1 for the folder's own children. */
type TreeItem = DriveItem & { depth: number };

const command: Command<TreeItem[]> = {
  name: 'tree',
  summary: 'List a folder and its subfolders',
  usage: '[folder] [--depth 3] [--offline]',
  arguments: `[folder]  Folder to start from: ${TARGET_HELP}; defaults to the root`,
  options: { depth: { type: 'string' }, offline: { type: 'boolean' } },
  optionHelp: {
    depth: { valueName: 'N', description: 'How many levels to go down (default 3). Online, every folder is one request.' },
    offline: { description: `List what the local store has instead; ${OFFLINE_HELP}` },
  },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const maxDepth = positiveInteger(input, 'depth', 3);
    const target = optionalArgument(input, 0, 'the folder') ?? '/';
    const stored = (db: DatabaseSync) => storedTree(ctx, db, target, maxDepth);
    if (input.values.offline === true) return answerOffline(ctx, stored);
    return answerOnline(ctx, () => onlineTree(ctx, target, maxDepth), stored);
  },
  render: (items) => (items.length === 0 ? 'No items.' : items.map((item) => `${'  '.repeat(item.depth - 1)}${displayName(item)}`).join('\n')),
};

export default command;

async function onlineTree(ctx: CommandContext, target: string, maxDepth: number): Promise<TreeItem[]> {
  const client = oneDriveClient(ctx);
  const start = await locate(client, target);
  if (!isFolder(start.item)) throw new CliError('usage', 'That item is not a folder; use "onedrivecli stat" to see it.');
  const items: TreeItem[] = [];
  async function visit(folder: ItemRef, depth: number): Promise<void> {
    for await (const { item, content } of listChildren(client, folder)) {
      items.push({ ...item, depth });
      if (isFolder(item) && item.childCount !== 0 && depth < maxDepth) {
        try {
          await visit(content, depth + 1);
        } catch (error) {
          // One folder that was removed meanwhile, or is no longer shared, does not spoil the rest.
          if (![403, 404].includes(errorStatus(error) ?? 0)) throw error;
          ctx.log(`Skipped ${displayName(item)}: ${(error as Error).message}`);
        }
      }
    }
  }
  await visit(start.content, 1);
  return items;
}

function storedTree(ctx: CommandContext, db: DatabaseSync, target: string, maxDepth: number): StoredAnswer<TreeItem[]> {
  const start = locateStoredFolder(db, target);
  const items: TreeItem[] = [];
  const visited = new Set<string>(); // Moves of a half-applied sync can leave a folder inside itself.
  function visit(folder: StoredItem, depth: number): void {
    if (visited.has(folder.id)) return;
    visited.add(folder.id);
    for (const item of listStoredChildren(db, folder)) {
      items.push({ ...toDriveItem(item), depth });
      if (item.kind !== 'folder' || depth >= maxDepth) continue;
      if (item.remote) ctx.log(`Skipped ${displayName(item)}: what is in a shared folder is not in the local store.`);
      else visit(item, depth + 1);
    }
  }
  visit(start, 1);
  return { data: items, scope: start };
}
