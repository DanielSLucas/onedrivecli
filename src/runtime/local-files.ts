import { CliError } from '../errors.ts';

/** Turns a file system failure on a path the user chose into a usage error; anything else stays as it is. */
export function localError(error: unknown, path: string): unknown {
  const { code, syscall } = error as NodeJS.ErrnoException;
  if (!(error instanceof Error) || typeof code !== 'string' || typeof syscall !== 'string') return error;
  return new CliError('usage', `Could not use "${path}": ${LOCAL_ERRORS[code] ?? code}.`, { code }, { cause: error });
}

const LOCAL_ERRORS: Record<string, string> = {
  EACCES: 'permission denied',
  EPERM: 'operation not permitted',
  ENOENT: 'it does not exist',
  EEXIST: 'a file is in the way of a directory',
  ENOTDIR: 'a file is in the way of a directory',
  EISDIR: 'it is a directory',
  ENOSPC: 'the disk is full',
  ENAMETOOLONG: 'the name is too long for this system',
};

/** Runs `cleanup` if Ctrl+C or a termination request ends the process. Returns how to stop waiting for that. */
export function onInterrupt(cleanup: () => void): () => void {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const stop = () => { for (const signal of signals) process.off(signal, end); };
  const end = (signal: NodeJS.Signals) => {
    stop();
    cleanup();
    process.kill(process.pid, signal); // Ends the process as if nobody had listened.
  };
  for (const signal of signals) process.on(signal, end);
  return stop;
}
