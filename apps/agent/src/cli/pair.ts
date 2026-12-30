import type { Container } from '../container.js';
import { createPairingLock, PAIRING_LOCK_FILE } from '../core/pairing-lock.js';
import { runPairing, type PairingOutcome } from '../core/pairing.js';
import { relayEndpoints } from '../core/relay-url.js';
import {
  EXIT_ERROR,
  EXIT_OK,
  parse,
  relayMismatch,
  relayUrl,
  type RunCliOptions,
} from './common.js';

export const PAIR_HELP = `  pair [--allow-relay-trust]
                           Pair a phone with this agent (--allow-relay-trust accepts a
                           phone without passkey keys: the relay alone checks its
                           passkey)
`;

const PAIRING_FAILURES: Readonly<Record<string, string>> = {
  attempts: 'three failed handshakes; the pairing slot is closed. Start again',
  expired: 'the code expired; start again',
  aborted: 'cancelled',
  relay: 'the relay refused the request',
  keyless:
    'the phone handed over no passkey keys, so this agent could not check its approvals ' +
    'itself; nothing was stored. Register a passkey on the phone and pair again, or ' +
    'pass --allow-relay-trust to rely on the relay alone',
};

function describePairing(outcome: Exclude<PairingOutcome, { status: 'paired' }>): string {
  if (outcome.status === 'declined') return 'declined; nothing was stored';
  const text = PAIRING_FAILURES[outcome.reason]!;
  return outcome.detail === undefined ? text : `${text} (${outcome.detail})`;
}

export async function pairCommand(
  args: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  const { values } = parse(args, { options: { 'allow-relay-trust': { type: 'boolean' } } });
  const url = await relayUrl(c);
  if (url === undefined) return EXIT_ERROR;
  const credentials = await c.keyStore.readRelayCredentials();
  if (credentials === undefined) {
    c.output.stderr('remotectl pair: not logged in; run `remotectl login` first\n');
    return EXIT_ERROR;
  }
  const mismatch = relayMismatch(credentials, url);
  if (mismatch !== undefined) {
    c.output.stderr(`remotectl pair: ${mismatch}\n`);
    return EXIT_ERROR;
  }
  const key = await c.keyStore.loadOrCreateDeviceKey();
  const endpoints = relayEndpoints(url);
  const lock = createPairingLock(c.fs, c.pathPort.join(c.paths.data, PAIRING_LOCK_FILE), c.clock);
  await lock.acquire();
  let outcome: PairingOutcome;
  try {
    outcome = await runPairing({
      clock: c.clock,
      random: c.random,
      timer: c.timer,
      userId: credentials.userId,
      deviceKey: key.keyPair,
      agentName: credentials.name ?? c.hostname,
      relayHost: endpoints.host,
      wsUrl: endpoints.ws,
      token: credentials.token,
      version: c.version,
      webSocket: c.webSocket,
      api: c.relayApi(endpoints.http, credentials.token),
      prompt: c.prompt,
      print: (line) => c.output.stdout(`${line}\n`),
      addPeer: (peer) => c.keyStore.addPeer({ ...peer, relayUrl: endpoints.http }),
      signal: options.signal,
      allowRelayTrust: values['allow-relay-trust'] === true,
    });
  } finally {
    await lock.release();
  }
  if (outcome.status === 'paired') {
    c.output.stdout(`Paired with "${outcome.peer.name}" (${outcome.peer.deviceId}).\n`);
    return EXIT_OK;
  }
  c.output.stderr(`remotectl pair: ${describePairing(outcome)}\n`);
  return EXIT_ERROR;
}
