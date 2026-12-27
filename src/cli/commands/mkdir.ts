import { CliError } from '../../errors.ts';
import { createFolder, ensureFolder, requireFolder } from '../../onedrive/changes.ts';
import { MY_DRIVE, pathSegments, type Located } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument } from '../input.ts';
import { renderItem } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem> = {
  name: 'mkdir',
  summary: 'Create a folder',
  usage: '<path> [--parents]',
  arguments: '<path>  Path of the new folder',
  options: { parents: { type: 'boolean', short: 'p' } },
  optionHelp: { parents: { description: 'Create missing parent folders, and accept a folder that already exists.' } },
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const segments = pathSegments(argument(input, 0, 'the folder path'));
    const name = segments.pop();
    if (!name) throw new CliError('usage', 'The root folder always exists; pass the path of a new folder.');
    const client = oneDriveClient(ctx);
    if (input.values.parents !== true) return (await createFolder(client, await requireFolder(client, `/${segments.join('/')}`), name)).item;
    let folder: Located | null = null;
    for (const segment of [...segments, name]) folder = await ensureFolder(client, folder?.content ?? { drive: MY_DRIVE, id: 'root' }, segment);
    return folder!.item;
  },
  render: renderItem,
};

export default command;
