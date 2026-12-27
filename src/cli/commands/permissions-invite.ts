import { CliError } from '../../errors.ts';
import { locate, refuseRoot } from '../../onedrive/items.ts';
import { invite, ROLES } from '../../onedrive/permissions.ts';
import type { Permission } from '../../models.ts';
import type { Command } from '../command.ts';
import { argument, choice, TARGET_HELP, text, futureTimestamp } from '../input.ts';
import { renderPermissions } from '../output.ts';
import { oneDriveClient } from '../session.ts';

const command: Command<Permission[]> = {
  name: 'permissions invite',
  summary: 'Share an item with people by email',
  usage: '<item> --to EMAIL [--to EMAIL] [--role read|write] [--message TEXT] [--no-email] [--expires ISO]',
  arguments: `<item>  ${TARGET_HELP}`,
  options: { to: { type: 'string', multiple: true }, role: { type: 'string' }, message: { type: 'string' }, 'no-email': { type: 'boolean' }, expires: { type: 'string' } },
  optionHelp: {
    to: { valueName: 'EMAIL', description: 'Person to share with; repeat for more people.' },
    role: { valueName: 'ROLE', description: 'read (default) or write.' },
    message: { valueName: 'TEXT', description: 'Text included in the email.' },
    'no-email': { description: 'Give access without sending an email.' },
    expires: { valueName: 'ISO', description: 'When the access ends. Needs a paid plan.' },
  },
  maxPositionals: 1,
  mutates: true,
  async run(ctx, input) {
    const target = argument(input, 0, 'the item');
    const emails = Array.isArray(input.values.to) ? input.values.to.map(String) : [];
    if (emails.length === 0) throw new CliError('usage', 'Missing --to: the email of the person to share with.');
    if (!emails.every((email) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email))) throw new CliError('usage', '--to must be one email address; repeat the option for more people.');
    const role = choice(input, 'role', ROLES, 'read');
    const notify = input.values['no-email'] !== true;
    const message = text(input, 'message');
    if (message && !notify) throw new CliError('usage', '--message goes in the email; remove it or --no-email.');
    const expiresAt = futureTimestamp(input, 'expires', ctx.now());
    const client = oneDriveClient(ctx);
    const { item, content } = await locate(client, target);
    refuseRoot(item);
    const permissions = await invite(client, content, { emails, role, notify, ...(message ? { message } : {}), ...(expiresAt ? { expiresAt } : {}) });
    const failed = permissions.filter(({ error }) => error !== null).length;
    if (failed > 0) ctx.log(`${failed} invitation(s) had a problem; see the error field.`);
    return permissions;
  },
  render: renderPermissions,
};

export default command;
