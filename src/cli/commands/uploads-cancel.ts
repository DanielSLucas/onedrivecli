import { CliError } from '../../errors.ts';
import { createSessionStore } from '../../transfer/sessions.ts';
import { cancelUpload } from '../../transfer/upload.ts';
import type { Command } from '../command.ts';
import { argument } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<{ cancelled: string }> = {
  name: 'uploads cancel',
  summary: 'Discard an interrupted upload',
  usage: '<id>',
  arguments: '<id>  Id from "uploads list"',
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const id = argument(input, 0, 'the upload id');
    const sessions = createSessionStore(ctx.home, ctx.account);
    const session = await sessions.get(id);
    if (!session) throw new CliError('not_found', 'There is no interrupted upload with that id.');
    await cancelUpload(oneDriveClient(ctx), sessions, session);
    return { cancelled: id };
  },
};

export default command;
