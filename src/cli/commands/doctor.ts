import { runDoctor, type DoctorCheck } from '../../auth/doctor.ts';
import type { Command } from '../command.ts';
import { oneDriveClient, secretStore } from '../session.ts';

const command: Command<DoctorCheck[]> = {
  name: 'doctor',
  summary: 'Check the local installation, saved login, and OneDrive access',
  mutates: false,
  async run(ctx) {
    return runDoctor({
      account: ctx.account,
      home: ctx.home,
      nodeVersion: process.versions.node,
      createSecretStore: () => secretStore(ctx),
      createClient: (store) => oneDriveClient(ctx, { store }),
      log: ctx.log,
    });
  },
};

export default command;
