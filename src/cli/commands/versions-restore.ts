import { locateFile } from '../../onedrive/items.ts';
import { findVersion, restoreVersion } from '../../onedrive/versions.ts';
import type { FileVersion } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<{ restored: FileVersion }> = {
  name: 'versions restore',
  summary: 'Make an old version the current one; the replaced content stays as a version',
  usage: '<file> <version-id>',
  arguments: `<file> <version-id>  ${TARGET_HELP}; version id from "versions list"`,
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the file');
    const id = argument(input, 1, 'the version id');
    const client = oneDriveClient(ctx);
    const { content } = await locateFile(client, target);
    const version = await findVersion(client, content, id);
    await restoreVersion(client, content, version);
    return { restored: version };
  },
  render: ({ restored }) => `Restored version ${restored.id}.`,
};

export default command;
