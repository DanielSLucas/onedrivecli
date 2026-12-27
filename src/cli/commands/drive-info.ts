import { getDrive } from '../../graph/drive.ts';
import type { Drive } from '../../models.ts';
import type { Command } from '../command.ts';
import { formatBytes, renderHuman } from '../output.ts';
import { graphClient } from '../session.ts';

const command: Command<Drive> = {
  name: 'drive info',
  summary: 'Show the OneDrive owner and storage quota',
  mutates: false,
  run: (ctx) => getDrive(graphClient(ctx)),
  render: ({ quota, ...drive }) => renderHuman({
    ...drive,
    total: formatBytes(quota.total),
    used: formatBytes(quota.used),
    remaining: formatBytes(quota.remaining),
    recycleBin: formatBytes(quota.deleted),
    state: quota.state,
  }),
};

export default command;
