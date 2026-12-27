import { CliError } from '../../errors.ts';
import { locate, refuseRoot } from '../../onedrive/items.ts';
import { createLink, LINK_SCOPES, LINK_TYPES } from '../../onedrive/permissions.ts';
import type { Permission } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, choice, TARGET_HELP, text, futureTimestamp } from '../input.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<Permission> = {
  name: 'links create',
  summary: 'Create a sharing link',
  usage: '<item> [--type view|edit|embed] [--scope anonymous|users] [--expires ISO] [--password-env VAR]',
  arguments: `<item>  ${TARGET_HELP}`,
  options: { type: { type: 'string' }, scope: { type: 'string' }, expires: { type: 'string' }, 'password-env': { type: 'string' } },
  optionHelp: {
    type: { valueName: 'TYPE', description: 'view (default), edit, or embed for a web page (files only).' },
    scope: { valueName: 'SCOPE', description: 'anonymous (default): anyone with the link; users: only people you invite (not for embed).' },
    expires: { valueName: 'ISO', description: 'When the link stops working. Needs a paid plan.' },
    'password-env': { valueName: 'VAR', description: 'Environment variable with the link password. Needs a paid plan.' },
  },
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    const type = choice(input, 'type', LINK_TYPES, 'view');
    const scope = choice(input, 'scope', LINK_SCOPES, 'anonymous');
    const expiresAt = futureTimestamp(input, 'expires', ctx.now());
    const variable = text(input, 'password-env');
    const password = variable === undefined ? undefined : ctx.env[variable];
    if (variable !== undefined && !password) throw new CliError('usage', `The environment variable ${variable} is empty or not set.`);
    if (type === 'embed' && scope === 'users') throw new CliError('usage', 'An embed link is always public: it cannot be limited to invited people.');
    const client = oneDriveClient(ctx);
    const { item, content } = await locate(client, target);
    refuseRoot(item);
    return createLink(client, content, { type, scope, ...(password ? { password } : {}), ...(expiresAt ? { expiresAt } : {}) });
  },
  render: ({ link, id }) => `${link?.webUrl ?? '-'}\npermission  ${id}`,
};

export default command;
