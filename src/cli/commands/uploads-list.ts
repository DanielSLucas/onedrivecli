import { createSessionStore, type UploadSession } from '../../transfer/sessions.ts';
import type { Command } from '../command.ts';

type PendingUpload = Pick<UploadSession, 'id' | 'localPath' | 'size' | 'conflict' | 'createdAt' | 'expiresAt'> & { name: string };

const command: Command<PendingUpload[]> = {
  name: 'uploads list',
  summary: 'List large uploads that were interrupted and can be resumed',
  mutates: false,
  async run(ctx) {
    const sessions = await createSessionStore(ctx.home, ctx.account).list();
    return sessions.map(({ id, localPath, destination, size, conflict, createdAt, expiresAt }) => ({ id, localPath, name: destination.name, size, conflict, createdAt, expiresAt }));
  },
};

export default command;
