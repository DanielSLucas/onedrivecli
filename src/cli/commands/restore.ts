import { CliError } from '../../errors.ts';
import { requireFolder, restoreItem } from '../../graph/changes.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, text } from '../input.ts';
import { renderItem } from '../output.ts';
import { graphClient } from '../session.ts';

const command: Command<DriveItem> = {
  name: 'restore',
  summary: 'Bring an item back from the recycle bin',
  usage: '<id> [--to FOLDER] [--name NAME]',
  arguments: '<id>  Item id, as shown by "rm"; Graph cannot list the recycle bin',
  options: { to: { type: 'string' }, name: { type: 'string' } },
  optionHelp: {
    to: { valueName: 'FOLDER', description: 'Restore into this folder instead of the original one.' },
    name: { valueName: 'NAME', description: 'Restore under another name.' },
  },
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const id = argument(input, 0, 'the item id').replace(/^id:/, '');
    if (id === '' || id.includes('/')) throw new CliError('usage', 'A removed item has no path: pass its id, as shown by "rm".');
    const to = text(input, 'to');
    const name = text(input, 'name');
    const client = graphClient(ctx);
    return restoreItem(client, id, { ...(to ? { folder: await requireFolder(client, to) } : {}), ...(name ? { name } : {}) });
  },
  render: renderItem,
};

export default command;
