import { basename, join, resolve } from 'node:path';
import { CliError } from '../../errors.ts';
import { isFolder, listChildren, locate, refUrl, type Located } from '../../onedrive/items.ts';
import { downloadFile, localTarget, makeDirectory, safeName, type SavedFile } from '../../transfer/download.ts';
import type { Command } from '../command.ts';
import { argument, TARGET_HELP, text } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<SavedFile[]> = {
  name: 'download',
  summary: 'Download a file, or a folder with --recursive',
  usage: '<item> [--out PATH] [--recursive] [--force]',
  arguments: `<item>  ${TARGET_HELP}`,
  options: { out: { type: 'string' }, recursive: { type: 'boolean', short: 'r' }, force: { type: 'boolean' } },
  optionHelp: {
    out: { valueName: 'PATH', description: 'Local file or directory; defaults to the item name in the current directory. A folder is saved inside it.' },
    recursive: { description: 'Download a folder and everything in it.' },
    force: { description: 'Replace local files that already exist.' },
  },
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    const out = text(input, 'out');
    const overwrite = input.values.force === true;
    const client = oneDriveClient(ctx);
    const start = await locate(client, target);
    if (isFolder(start.item) && input.values.recursive !== true) throw new CliError('usage', 'That item is a folder; add --recursive to download everything in it.');

    const saved: SavedFile[] = [];
    async function visit({ item, content }: Located, path: string): Promise<void> {
      if (item.kind === 'package') {
        ctx.log(`Skipped ${basename(path)}: OneDrive does not offer notebooks as files.`);
      } else if (isFolder(item)) {
        makeDirectory(path);
        for await (const child of listChildren(client, content)) await visit(child, join(path, safeName(child.item.name)));
      } else {
        saved.push(await downloadFile(client, `${refUrl(content)}/content`, path, { overwrite, size: item.size }));
        ctx.log(`Downloaded ${path}`);
      }
    }
    const name = start.item.path === '/' ? 'OneDrive' : start.item.name;
    // A folder always goes inside --out, so that repeating the command means the same place.
    await visit(start, isFolder(start.item) ? join(resolve(out ?? '.'), safeName(name)) : localTarget(out, name));
    return saved;
  },
};

export default command;
