import type { Checkpoint } from '../../models.ts';
import { databasePath } from '../../runtime/paths.ts';
import { listCheckpoints } from '../../store/checkpoints.ts';
import { openDatabase } from '../../store/database.ts';
import { storeStats, type StoreStats } from '../../store/stats.ts';
import type { Command } from '../command.ts';
import { formatBytes, renderHuman } from '../output.ts';

type SyncedFolder = Pick<Checkpoint, 'path' | 'updatedAt'> & { isComplete: boolean };

const command: Command<StoreStats & { account: string; path: string; synced: SyncedFolder[] }> = {
  name: 'store stats',
  summary: 'Show what the local store holds for the account',
  mutates: false,
  async run(ctx) {
    const path = databasePath(ctx.home, ctx.account);
    const db = openDatabase(path, { readOnly: true });
    try {
      const synced = listCheckpoints(db).map(({ path, updatedAt, isListing }) => ({ path, updatedAt, isComplete: !isListing }));
      return { account: ctx.account, path, ...storeStats(db), synced };
    } finally {
      db.close();
    }
  },
  render: ({ synced, size, ...stats }) => `${renderHuman({ ...stats, size: formatBytes(size) })}\n\n${renderHuman(synced)}`,
};

export default command;
