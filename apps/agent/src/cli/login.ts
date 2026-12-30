// `remotectl login` (M1-14b, RV-UX-02): trades the phone's one-time enrolment token for an
// agent token. `--relay <url>` records the relay origin in the config, so the single
// command the phone shows works on a computer that has no config yet (09 F3).
import { parseArgs } from 'node:util';

import { defaultConfigText } from '../core/default-config-text.js';
import { loadConfig } from '../core/load-config.js';
import { relayEndpoints } from '../core/relay-url.js';
import type { Container } from '../container.js';

export const LOGIN_HELP = `  login [--relay <url>] <rc-enroll:token> [--user-id <uuid>]
                           Store the relay credentials from the enrolment token
                           (--relay records the relay URL in the config)
`;

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_USAGE = 2;
const CONFIG_DIR_MODE = 0o700;
const CONFIG_FILE_MODE = 0o600;
const ENROLL_PREFIX = 'rc-enroll:';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Relay refusals that mean "this enrolment token is spent, wrong or too old". */
const SPENT_TOKEN = new Set(['unauthenticated', 'unauthorized', 'invalid_token', 'expired']);

/** What a refused login means for the user, as a sentence, never the raw code (09 F11). */
function refusal(error: string, relayUrl: string): string {
  if (SPENT_TOKEN.has(error)) {
    return 'this login command is no longer valid (each one works once and expires). Get a new one on the phone: Add a computer → Get the login command';
  }
  if (error === 'rate_limited') return 'too many login attempts; wait an hour and try again';
  if (error === 'network') {
    return `could not reach the relay at ${relayUrl}; check the address and the connection`;
  }
  return `the relay at ${relayUrl} could not log this computer in; get a new login command on the phone and try again`;
}

/** The setup steps after a login, in order (09 F5): hooks, daemon, phone, end-to-end check. */
const NEXT_STEPS = `Logged in; relay credentials stored. Next, on this computer:
  1. remotectl hooks install        connect Claude Code's approval hooks
  2. remotectl install              run the agent as a login service
  3. remotectl pair                 pair your phone (the phone's step 2)
  4. remotectl status --self-test   send a test request to the phone
`;

/** The relay origin `--relay` names: https, or plain http only on this machine. */
function relayOrigin(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol === 'https:') return url.origin;
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) ? url.origin : undefined;
}

/** The parsed arguments, or a usage message. */
function parseLogin(
  args: readonly string[],
): { enroll: string; userId?: string; relay?: string } | string {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: true,
      options: { 'user-id': { type: 'string' }, relay: { type: 'string' } },
    });
  } catch (error) {
    return (error as Error).message;
  }
  const [enroll, ...extra] = parsed.positionals;
  if (enroll === undefined || extra.length > 0) return 'expects exactly one enrolment token';
  const userId = parsed.values['user-id'];
  if (userId !== undefined && !UUID_PATTERN.test(userId)) {
    return '--user-id must be the lower-case account UUID';
  }
  const relay = parsed.values.relay;
  if (relay === undefined) return userId === undefined ? { enroll } : { enroll, userId };
  const origin = relayOrigin(relay);
  if (origin === undefined) {
    return '--relay must be an https: URL (http: only on localhost)';
  }
  return { enroll, relay: origin, ...(userId === undefined ? {} : { userId }) };
}

/**
 * The relay URL to log in against, and how to record `--relay` once the relay accepted
 * the token; `undefined` after reporting why there is none.
 */
async function resolveRelay(
  c: Container,
  relay: string | undefined,
): Promise<{ url: string; record?: () => Promise<void> } | undefined> {
  const loaded = await loadConfig(c.paths.config, c.fs, c.pathPort);
  if (loaded.status === 'invalid') {
    c.output.stderr(`remotectl: invalid config file ${loaded.path}\n`);
    for (const error of loaded.errors) c.output.stderr(`  ${error}\n`);
    return undefined;
  }
  const configured = loaded.status === 'ok' ? loaded.config.relay?.url : undefined;
  if (relay === undefined) {
    if (configured !== undefined) return { url: configured };
    c.output.stderr(
      `remotectl login: no relay configured; pass --relay <url> (the phone's login command has it)\n`,
    );
    return undefined;
  }
  if (configured !== undefined) {
    if (relayEndpoints(configured).http === relayEndpoints(relay).http) return { url: configured };
    c.output.stderr(
      `remotectl login: --relay ${relay} differs from the relay in ${loaded.path} (${configured}); nothing changed. Edit or remove "relay" there to switch relays\n`,
    );
    return undefined;
  }
  const record = async (): Promise<void> => {
    const text = (await c.fs.readText(loaded.path)) ?? defaultConfigText();
    const config = JSON.parse(text) as Record<string, unknown>;
    config['relay'] = { url: relay };
    await c.fs.ensureDir(c.paths.config, CONFIG_DIR_MODE);
    await c.fs.writeTextAtomic(
      loaded.path,
      `${JSON.stringify(config, null, 2)}\n`,
      CONFIG_FILE_MODE,
    );
    c.output.stdout(`Relay ${relay} recorded in ${loaded.path}.\n`);
  };
  return { url: relay, record };
}

/**
 * `remotectl login [--relay <url>] <rc-enroll:token> [--user-id <uuid>]`: trades the
 * one-time enrolment token for a fresh agent token (the enrolment token stops working)
 * and stores it with the account id the relay reports in `relay.json` (0600). `--relay`
 * writes the relay URL into the config (creating the default config if absent) once the
 * relay accepted the token; it never replaces a different configured relay. `--user-id`
 * is an optional cross-check: when given, it must match the relay's answer.
 */
export async function loginCommand(args: readonly string[], c: Container): Promise<number> {
  const parsed = parseLogin(args);
  if (typeof parsed === 'string') {
    c.output.stderr(`remotectl login: ${parsed}\n`);
    return EXIT_USAGE;
  }
  const relay = await resolveRelay(c, parsed.relay);
  if (relay === undefined) return EXIT_ERROR;
  const { enroll, userId: expected } = parsed;
  const token = enroll.startsWith(ENROLL_PREFIX) ? enroll.slice(ENROLL_PREFIX.length) : enroll;
  const rotated = await c.relayApi(relayEndpoints(relay.url).http, token).rotateToken();
  if (!rotated.ok) {
    c.output.stderr(`remotectl login: ${refusal(rotated.error, relay.url)}\n`);
    return EXIT_ERROR;
  }
  const { token: agentToken, userId, name } = rotated.value;
  if (expected !== undefined && expected !== userId) {
    c.output.stderr(
      `remotectl login: the token belongs to account ${userId}, not ${expected}; nothing stored, ask for a new enrolment token\n`,
    );
    return EXIT_ERROR;
  }
  await relay.record?.();
  await c.keyStore.writeRelayCredentials({
    token: agentToken,
    userId,
    name,
    relayUrl: relayEndpoints(relay.url).http,
  });
  c.output.stdout(NEXT_STEPS);
  return EXIT_OK;
}
