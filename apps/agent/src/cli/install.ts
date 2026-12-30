import type { Container } from '../container.js';
import { loadConfig } from '../core/load-config.js';
import { parse } from './common.js';
import { installService, uninstallService } from './service.js';

export const INSTALL_HELP = `  install [--dry-run]      Run the agent as a login service (launchd, systemd --user,
                           Task Scheduler)
`;

export const UNINSTALL_HELP = `  uninstall [--dry-run]    Stop and remove the login service
`;

export async function installCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { 'dry-run': { type: 'boolean' } } });
  if (c.platform === 'darwin' || c.platform === 'linux') {
    const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
    if (loaded.status === 'ok' && loaded.config.agent.sessions === 'sdk') {
      c.output.stderr(
        'remotectl install: SDK sessions require ANTHROPIC_API_KEY in the service environment. ' +
          'The installer does not copy it from your shell. Configure it separately or use `remotectl run`.\n',
      );
    }
  }
  return installService(c, { dryRun: values['dry-run'] === true });
}

export function uninstallCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { 'dry-run': { type: 'boolean' } } });
  return uninstallService(c, { dryRun: values['dry-run'] === true });
}
