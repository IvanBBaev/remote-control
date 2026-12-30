import type { Container } from '../container.js';
import { relayEndpoints } from '../core/relay-url.js';
import { EXIT_ERROR, EXIT_OK, UsageError, noArguments, relayMismatch, relayUrl } from './common.js';

export const DEVICES_HELP = `  devices                  List paired phones
  devices revoke <id>      Unpair a phone: forget its key here and revoke it at the
                           relay (its sessions end, it must pair again)
`;

export const PEERS_HELP = `  peers revoke <id>        Forget a phone's key on this computer only (works offline;
                           use "devices revoke" to also revoke it at the relay)
`;

const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `remotectl devices revoke <id>` (M1-10): forgets the phone's key at once (the agent
 * refuses its handshakes from now on), then revokes it at the relay, which closes its
 * socket and drops its login sessions and push subscriptions.
 */
async function revokeDevice(args: readonly string[], c: Container): Promise<number> {
  const [deviceId, ...rest] = args;
  if (deviceId === undefined || rest.length > 0) {
    throw new UsageError('expects exactly one phone ID: remotectl devices revoke <id>');
  }
  const id = deviceId.toLowerCase();
  if (!DEVICE_ID.test(id)) throw new UsageError('the phone ID is a UUID (see `remotectl devices`)');
  const forgotten = await c.keyStore.removePeer(id);
  const url = await relayUrl(c);
  const credentials = await c.keyStore.readRelayCredentials();
  if (url === undefined || credentials === undefined) {
    if (credentials === undefined) {
      c.output.stderr('remotectl devices revoke: not logged in; the relay was not told\n');
    }
    if (forgotten) c.output.stdout(`Forgot ${id} on this computer.\n`);
    return EXIT_ERROR;
  }
  const mismatch = relayMismatch(credentials, url);
  if (mismatch !== undefined) {
    if (forgotten) c.output.stdout(`Forgot ${id} on this computer.\n`);
    c.output.stderr(`remotectl devices revoke: the relay was not told: ${mismatch}\n`);
    return EXIT_ERROR;
  }
  const result = await c.relayApi(relayEndpoints(url).http, credentials.token).revokeDevice(id);
  if (result.ok) {
    c.output.stdout(`Revoked ${id}: it must pair again to reach this computer.\n`);
    return EXIT_OK;
  }
  if (result.status === 404 && forgotten) {
    // Already revoked (for example from another phone): only the local key was left.
    c.output.stdout(`Forgot ${id} on this computer; the relay no longer knew it.\n`);
    return EXIT_OK;
  }
  if (result.status === 404) {
    c.output.stderr(`remotectl devices revoke: no phone ${id} on this account\n`);
    return EXIT_ERROR;
  }
  if (forgotten) c.output.stdout(`Forgot ${id} on this computer.\n`);
  c.output.stderr(
    `remotectl devices revoke: the relay did not revoke it (${result.error}); run it again\n`,
  );
  return EXIT_ERROR;
}

/**
 * `remotectl peers revoke <id>` (W-S14): the local half of a revocation. It needs no relay,
 * so it still works when the relay's `peer_revoked` frame was dropped or the relay is down;
 * the agent refuses the phone's handshakes from the next one on.
 */
export async function peersCommand(args: readonly string[], c: Container): Promise<number> {
  const [action, deviceId, ...rest] = args;
  if (action !== 'revoke' || deviceId === undefined || rest.length > 0) {
    throw new UsageError('expects exactly one phone ID: remotectl peers revoke <id>');
  }
  const id = deviceId.toLowerCase();
  if (!DEVICE_ID.test(id)) throw new UsageError('the phone ID is a UUID (see `remotectl devices`)');
  if (!(await c.keyStore.removePeer(id))) {
    c.output.stderr(`remotectl peers revoke: no paired phone ${id}\n`);
    return EXIT_ERROR;
  }
  c.output.stdout(`Forgot ${id} on this computer; its connections are refused from now on.\n`);
  return EXIT_OK;
}

export async function devicesCommand(args: readonly string[], c: Container): Promise<number> {
  if (args[0] === 'revoke') return revokeDevice(args.slice(1), c);
  noArguments(args);
  const peers = await c.keyStore.listPeers();
  if (peers.length === 0) {
    c.output.stdout('No paired phones.\n');
    return EXIT_OK;
  }
  for (const peer of peers) {
    c.output.stdout(
      `${peer.deviceId}  ${peer.name}  paired ${new Date(peer.pairedAt).toISOString()}\n`,
    );
  }
  return EXIT_OK;
}
