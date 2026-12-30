import type { Container } from '../container.js';
import { KeyStoreError } from '../core/key-store-error.js';
import {
  EXIT_ERROR,
  EXIT_OK,
  EXIT_USAGE,
  UsageError,
  noArguments,
  type RunCliOptions,
} from './common.js';
import { DEVICES_HELP, PEERS_HELP, devicesCommand, peersCommand } from './devices.js';
import { HOOKS_HELP, hooksCommand } from './hooks.js';
import { INSTALL_HELP, UNINSTALL_HELP, installCommand, uninstallCommand } from './install.js';
import { LOGIN_HELP, loginCommand } from './login.js';
import { LOGS_HELP, logsCommand } from './logs.js';
import { PAIR_HELP, pairCommand } from './pair.js';
import { PAUSE_HELP, RESUME_HELP, pauseCommand, resumeCommand } from './pause.js';
import { RUN_HELP, runCommand } from './run.js';
import { STATS_HELP, statsCommand } from './stats.js';
import { STATUS_HELP, statusCommand } from './status.js';
import { UPDATE_HELP, updateCommand } from './update.js';

export { EXIT_ERROR, EXIT_OK, EXIT_USAGE, type RunCliOptions } from './common.js';
export { CODEX_TRUST_HINT, GEMINI_HINT, TRUST_HINT } from './hooks.js';

type Command = (args: readonly string[], c: Container, options: RunCliOptions) => Promise<number>;

interface CommandEntry {
  readonly run: Command;
  /** The command's lines in `remotectl --help`. */
  readonly help: string;
}

/** Every command, in the order `--help` lists them. */
const COMMANDS: Readonly<Record<string, CommandEntry>> = {
  run: { run: runCommand, help: RUN_HELP },
  install: { run: installCommand, help: INSTALL_HELP },
  uninstall: { run: uninstallCommand, help: UNINSTALL_HELP },
  status: { run: statusCommand, help: STATUS_HELP },
  stats: { run: statsCommand, help: STATS_HELP },
  login: { run: loginCommand, help: LOGIN_HELP },
  pair: { run: pairCommand, help: PAIR_HELP },
  devices: { run: devicesCommand, help: DEVICES_HELP },
  peers: { run: peersCommand, help: PEERS_HELP },
  hooks: { run: hooksCommand, help: HOOKS_HELP },
  logs: { run: logsCommand, help: LOGS_HELP },
  update: { run: updateCliCommand, help: UPDATE_HELP },
  pause: { run: pauseCommand, help: PAUSE_HELP },
  resume: { run: resumeCommand, help: RESUME_HELP },
};

export const HELP_TEXT = `Usage: remotectl <command> [options]

Commands:
${Object.values(COMMANDS)
  .map((command) => command.help)
  .join('')}
Options:
  -h, --help               Show this help
  -v, --version            Show the version

Environment:
  REMOTECTL_NO_UPDATE_CHECK=1   No automatic update check in \`run\` and \`status\`
`;

/** Runs one CLI invocation and returns the process exit code. */
export async function runCli(
  argv: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  const [first, ...rest] = argv;
  if (first === undefined) {
    c.output.stderr(HELP_TEXT);
    return EXIT_USAGE;
  }
  if (first === '-h' || first === '--help' || first === 'help') {
    c.output.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  if (first === '-v' || first === '--version') {
    c.output.stdout(`${c.version}\n`);
    return EXIT_OK;
  }
  const command = Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
  if (command === undefined) {
    c.output.stderr(`remotectl: unknown command '${first}'\n\n${HELP_TEXT}`);
    return EXIT_USAGE;
  }
  if (rest.includes('-h') || rest.includes('--help')) {
    c.output.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  try {
    return await command.run(rest, c, options);
  } catch (error) {
    if (error instanceof UsageError) {
      c.output.stderr(`remotectl ${first}: ${error.message}\n`);
      return EXIT_USAGE;
    }
    if (error instanceof KeyStoreError) {
      c.output.stderr(`remotectl ${first}: ${error.message}\n`);
      return EXIT_ERROR;
    }
    throw error;
  }
}

function updateCliCommand(args: readonly string[], c: Container): Promise<number> {
  noArguments(args);
  return updateCommand(c);
}
