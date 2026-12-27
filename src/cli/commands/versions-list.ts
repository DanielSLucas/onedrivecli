import { locateFile } from '../../onedrive/items.ts';
import { listVersions } from '../../onedrive/versions.ts';
import type { FileVersion } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { formatBytes, table } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<FileVersion[]> = {
  name: 'versions list',
  summary: 'List the versions of a file, newest first',
  usage: '<file>',
  arguments: `<file>  ${TARGET_HELP}`,
  maxPositionals: 1,
  mutates: false,
  async run(ctx, input) {
    const client = oneDriveClient(ctx);
    return listVersions(client, (await locateFile(client, argument(input, 0, 'the file'))).content);
  },
  render: (versions) => table(versions.map(({ id, size, modifiedAt, modifiedBy, isCurrent }) => ({ id, size: formatBytes(size), modifiedAt, modifiedBy, current: isCurrent ? 'yes' : '' }))),
};

export default command;
