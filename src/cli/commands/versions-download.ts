import { locateFile } from '../../onedrive/items.ts';
import { findVersion, versionContentUrl } from '../../onedrive/versions.ts';
import { downloadFile, localTarget, type SavedFile } from '../../transfer/download.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP, text } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<SavedFile> = {
  name: 'versions download',
  summary: 'Download one version of a file',
  usage: '<file> <version-id> [--out PATH] [--force]',
  arguments: `<file> <version-id>  ${TARGET_HELP}; version id from "versions list"`,
  options: { out: { type: 'string' }, force: { type: 'boolean' } },
  optionHelp: {
    out: { valueName: 'PATH', description: 'Local file or directory; defaults to the file name in the current directory.' },
    force: { description: 'Replace a local file that already exists.' },
  },
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the file');
    const id = argument(input, 1, 'the version id');
    const out = text(input, 'out');
    const client = oneDriveClient(ctx);
    const { item, content } = await locateFile(client, target);
    const version = await findVersion(client, content, id);
    return downloadFile(client, versionContentUrl(content, version), localTarget(out, item.name), { overwrite: input.values.force === true, size: version.size });
  },
};

export default command;
