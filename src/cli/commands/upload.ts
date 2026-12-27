import { readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { CliError } from '../../errors.ts';
import { ensureFolder, requireFolder, resolveDestination, type Destination } from '../../onedrive/changes.ts';
import { listChildren, requireValidName } from '../../onedrive/items.ts';
import type { DriveItem } from '../../models.ts';
import { CONFLICT_CHOICES, createSessionStore, sessionId } from '../../transfer/sessions.ts';
import { hasSameContent, localKind, uploadFile } from '../../transfer/upload.ts';
import type { Command } from '../command.ts';
import { argument, choice } from '../input.ts';
import { formatBytes, renderItemPaths } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<DriveItem[]> = {
  name: 'upload',
  summary: 'Upload a file, or a directory with --recursive; repeat the command to resume',
  usage: '<local> <destination> [--conflict fail|rename|replace] [--recursive]',
  arguments: '<local> <destination>  Local file and where it goes: an existing folder, or the new path of the file. A directory keeps its name and needs an existing folder',
  options: { conflict: { type: 'string' }, recursive: { type: 'boolean', short: 'r' } },
  optionHelp: {
    conflict: { valueName: 'MODE', description: 'When the name is taken: fail (default), rename the new file, or replace the content (OneDrive keeps the old version).' },
    recursive: { description: 'Upload a directory and everything in it. Folders that exist are merged and files already there with the same content are skipped.' },
  },
  maxPositionals: 2,
  mutates: true,
  async run(ctx, input) {
    const local = resolve(argument(input, 0, 'the local file'));
    const target = argument(input, 1, 'the destination');
    const conflict = choice(input, 'conflict', CONFLICT_CHOICES, 'fail');
    const kind = await localKind(local);
    if (kind === 'directory' && input.values.recursive !== true) throw new CliError('usage', 'That is a directory; add --recursive to upload everything in it.');

    const client = oneDriveClient(ctx);
    const sessions = createSessionStore(ctx.home, ctx.account);
    const uploaded: DriveItem[] = [];
    async function send(path: string, destination: Destination): Promise<void> {
      const onProgress = (done: number, total: number, resumed: boolean) =>
        ctx.log(`${resumed ? 'Resuming' : 'Uploading'} ${destination.name}: ${formatBytes(done)} of ${formatBytes(total)}`);
      uploaded.push(await uploadFile({ client, sessions, now: ctx.now, onProgress }, path, destination, conflict));
      ctx.log(`Uploaded ${destination.name}`);
    }
    async function sendDirectory(path: string, destination: Destination): Promise<void> {
      requireValidName(destination.name);
      const { content } = await ensureFolder(client, destination.folder, destination.name);
      const present = new Map<string, DriveItem>();
      for await (const { item } of listChildren(client, content)) present.set(item.name.toLowerCase(), item);
      for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (entry.isFile()) requireValidName(entry.name);
        const child = { folder: content, name: entry.name };
        if (entry.isDirectory()) await sendDirectory(join(path, entry.name), child);
        else if (entry.isFile()) {
          const existing = present.get(entry.name.toLowerCase());
          if (existing && (await hasSameContent(join(path, entry.name), existing))) {
            await sessions.delete(sessionId(join(path, entry.name), child, conflict)); // Left when only the last answer was lost.
            ctx.log(`Skipped ${entry.name}: already there.`);
          } else await send(join(path, entry.name), child);
        }
        else ctx.log(`Skipped ${join(path, entry.name)}: not a regular file.`);
      }
    }
    // With a directory, repeating the command must mean the same place, so the destination cannot be a new name.
    if (kind === 'directory') await sendDirectory(local, { folder: await requireFolder(client, target), name: basename(local) });
    else await send(local, await resolveDestination(client, target, basename(local)));
    return uploaded;
  },
  render: renderItemPaths,
};

export default command;
