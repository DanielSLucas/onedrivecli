import { CliError } from '../../errors.ts';
import { deleteItem } from '../../onedrive/changes.ts';
import { locate, refuseRoot } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<{ removed: Pick<DriveItem, 'id' | 'ref' | 'name' | 'path' | 'kind'> }> = {
  name: 'rm',
  summary: 'Move a file or folder to the recycle bin',
  usage: '<item> --yes',
  arguments: `<item>  ${TARGET_HELP}`,
  options: { yes: { type: 'boolean', short: 'y' } },
  optionHelp: { yes: { description: 'Confirm the removal; a folder goes with everything in it.' } },
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    if (input.values.yes !== true) throw new CliError('usage', 'Missing --yes: confirm moving the item to the recycle bin.');
    const client = oneDriveClient(ctx);
    const { item, ref } = await locate(client, target);
    refuseRoot(item);
    await deleteItem(client, ref);
    return { removed: { id: item.id, ref: item.ref, name: item.name, path: item.path, kind: item.kind } };
  },
  render: ({ removed }) => `Moved ${removed.path ?? removed.name} to the recycle bin.${removed.ref.includes('/') ? '' : ` To bring it back: onedrivecli restore '${removed.ref}'`}`,
};

export default command;
