import { CliError } from '../../errors.ts';
import { errorStatus } from '../../onedrive/client.ts';
import { isFolder, listChildren, locate, type ItemRef } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { optionalArgument, positiveInteger, TARGET_HELP } from '../input.ts';
import { displayName } from '../output.ts';
import { oneDriveClient } from '../session.ts';

/** `depth` is 1 for the folder's own children. */
type TreeItem = DriveItem & { depth: number };

const command: Command<TreeItem[]> = {
  name: 'tree',
  summary: 'List a folder and its subfolders',
  usage: '[folder] [--depth 3]',
  arguments: `[folder]  Folder to start from: ${TARGET_HELP}; defaults to the root`,
  options: { depth: { type: 'string' } },
  optionHelp: { depth: { valueName: 'N', description: 'How many levels to go down (default 3). Every folder is one request.' } },
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const maxDepth = positiveInteger(input, 'depth', 3);
    const client = oneDriveClient(ctx);
    const start = await locate(client, optionalArgument(input, 0, 'the folder') ?? '/');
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
  },
  render: (items) => (items.length === 0 ? 'No items.' : items.map((item) => `${'  '.repeat(item.depth - 1)}${displayName(item)}`).join('\n')),
};

export default command;
