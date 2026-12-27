#!/usr/bin/env node
import { runCli } from './cli/program.ts';

// The reader closed the pipe (`onedrivecli … | head`): there is nobody left to write to.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
  process.exit();
});

process.exitCode = await runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  env: process.env,
  fetch,
  now: () => new Date(),
});
