// What every command shares: exit codes, argument parsing and the usage error.
import { parseArgs } from 'node:util';

import type { Container } from '../container.js';
import { loadConfig, type LoadConfigResult } from '../core/load-config.js';
import { relayEndpoints, sameRelay } from '../core/relay-url.js';
import type { RelayCredentials } from '../ports/key-store.js';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export interface RunCliOptions {
  /** Aborted on SIGINT/SIGTERM; ends `run` and `logs --follow`. */
  readonly signal: AbortSignal;
}

export class UsageError extends Error {
  override readonly name = 'UsageError';
}

export function parse(
  args: readonly string[],
  config: Parameters<typeof parseArgs>[0] = {},
): ReturnType<typeof parseArgs> {
  try {
    return parseArgs({ ...config, args: [...args], strict: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

export function noArguments(args: readonly string[]): void {
  parse(args);
}

export function reportInvalidConfig(
  c: Container,
  loaded: Extract<LoadConfigResult, { status: 'invalid' }>,
): void {
  c.output.stderr(`remotectl: invalid config file ${loaded.path}\n`);
  for (const error of loaded.errors) c.output.stderr(`  ${error}\n`);
}

/** Why stored credentials must not go to the relay at `url`, or `undefined` if they may (P-4). */
export function relayMismatch(credentials: RelayCredentials, url: string): string | undefined {
  if (sameRelay(credentials.relayUrl, url)) return undefined;
  return (
    `the config names the relay ${relayEndpoints(url).http}, but this computer is logged in ` +
    `to ${credentials.relayUrl!}; restore "relay" in the config, or run \`remotectl login\` ` +
    'for the new relay and pair again'
  );
}

/** The relay URL from a valid config, or an error message. */
export async function relayUrl(c: Container): Promise<string | undefined> {
  const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  if (loaded.status === 'invalid') {
    reportInvalidConfig(c, loaded);
    return undefined;
  }
  if (loaded.status === 'ok' && loaded.config.relay !== undefined) return loaded.config.relay.url;
  c.output.stderr(`remotectl: no relay configured; set "relay": { "url": … } in ${loaded.path}\n`);
  return undefined;
}
