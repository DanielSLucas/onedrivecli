// Runs the real executable against the fake drive, keeping its state in a file between commands:
//   ONEDRIVECLI_FAKE_STATE=/tmp/x/state.json node --import ./tests/helpers/fake-drive-preload.ts src/main.ts ls
// The account must have any saved login.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createFakeDrive, newState } from './fake-drive.ts';

const path = process.env.ONEDRIVECLI_FAKE_STATE;
if (!path) throw new Error('Set ONEDRIVECLI_FAKE_STATE to a file for the fake drive.');
const drive = createFakeDrive(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : newState());
globalThis.fetch = async (input, init) => {
  const response = await drive.fetch(input, init);
  writeFileSync(path, JSON.stringify(drive.state));
  return response;
};
