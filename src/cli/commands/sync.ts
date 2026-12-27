import { CliError } from '../../errors.ts';
import { accountDir, databasePath } from '../../runtime/paths.ts';
import { openDatabase } from '../../store/database.ts';
import type { SyncEvent } from '../../sync/events.ts';
import { acquireSyncLock } from '../../sync/lock.ts';
import { emitSyncError, runSync, runSyncFollow, type SyncResult } from '../../sync/runner.ts';
import type { Command } from '../command.ts';
import { positiveInteger, text } from '../input.ts';
import { oneDriveClient, signedInAccount } from '../session.ts';

const MAX_INTERVAL_SECONDS = 24 * 60 * 60;

const command: Command<SyncResult> = {
  name: 'sync',
  summary: 'Mirror file and folder metadata to the local store (contents are not downloaded)',
  usage: '[--folder PATH] [--follow] [--interval SECONDS]',
  options: { folder: { type: 'string' }, follow: { type: 'boolean' }, interval: { type: 'string' } },
  optionHelp: {
    folder: { valueName: 'PATH', description: 'Mirror only this folder and what is in it; the whole drive by default.' },
    follow: { description: 'Keep syncing until interrupted.' },
    interval: { valueName: 'SECONDS', description: 'Wait this many seconds between syncs (default 30).' },
  },
  mutates: true,
  async run(ctx, input) {
    const folder = text(input, 'folder') ?? '/';
    const follow = input.values.follow === true;
    if (input.values.interval !== undefined && !follow) throw new CliError('usage', '--interval requires --follow.');
    const intervalSeconds = positiveInteger(input, 'interval', 30);
    if (intervalSeconds > MAX_INTERVAL_SECONDS) throw new CliError('usage', `--interval must be at most ${MAX_INTERVAL_SECONDS} (one day).`);

    const controller = new AbortController();
    const onSignal = () => {
      controller.abort();
      ctx.log('stopping after the current page; press Ctrl+C again to quit now');
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    let db: ReturnType<typeof openDatabase> | null = null;
    let releaseLock: (() => void) | null = null;
    try {
      const client = oneDriveClient(ctx, {
        async sleep(ms) {
          await sleepUntilAbort(ms, controller.signal);
          if (controller.signal.aborted) throw new CliError('rate_limited', 'Interrupted while OneDrive was throttling requests.');
        },
      });
      // Before touching the disk: a mistyped --account must not leave a directory behind.
      await signedInAccount(ctx, client).catch((error: unknown) => {
        emitSyncError((event) => ctx.emit(event.type, event.data), error, true);
        throw error;
      });
      releaseLock = acquireSyncLock(accountDir(ctx.home, ctx.account));
      db = openDatabase(databasePath(ctx.home, ctx.account));
      const options = {
        db,
        client,
        folder,
        now: ctx.now,
        log: ctx.log,
        emit: ({ type, data }: SyncEvent) => ctx.emit(type, data),
        signal: controller.signal,
      };
      return follow ? await runSyncFollow({ ...options, intervalSeconds, sleep: sleepUntilAbort }) : await runSync(options);
    } finally {
      try {
        db?.close();
      } finally {
        releaseLock?.();
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
      }
    }
  },
};

export default command;

function sleepUntilAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
  });
}
