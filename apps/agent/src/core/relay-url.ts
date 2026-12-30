/** Where the agent reaches the relay, derived from the configured `relay.url` origin. */
export interface RelayEndpoints {
  /** The WebSocket endpoint: `<origin>/ws`. */
  readonly ws: string;
  /** The HTTP API base: `https:` for `wss:`/`https:`, `http:` for loopback `ws:`/`http:`. */
  readonly http: string;
  /** `host[:port]`, as the `rc1:` pairing text carries it. */
  readonly host: string;
}

/** Derives the relay's WebSocket and HTTP endpoints from the configured origin (either scheme). */
export function relayEndpoints(relayUrl: string): RelayEndpoints {
  const url = new URL(relayUrl);
  const secure = url.protocol === 'wss:' || url.protocol === 'https:';
  const ws = new URL('/ws', url);
  ws.protocol = secure ? 'wss:' : 'ws:';
  const http = new URL('/', url);
  http.protocol = secure ? 'https:' : 'http:';
  return { ws: ws.href, http: http.origin, host: url.host };
}

/**
 * Whether a record made against `recorded` (a login or a pairing, P-4) may be used with the
 * relay at `configured`. Records from before P-4 name no relay and stay usable.
 */
export function sameRelay(recorded: string | undefined, configured: string): boolean {
  return (
    recorded === undefined || relayEndpoints(recorded).http === relayEndpoints(configured).http
  );
}
