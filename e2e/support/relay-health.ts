import { RELAY_PORT } from '../ports.js';

/** Playwright accepts any 200, including the SPA fallback of a local preview. */
export default async function verifyHarnessRelay(): Promise<void> {
  const url = `http://localhost:${String(RELAY_PORT)}/health`;
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  const body: unknown = await response.json().catch(() => null);
  if (
    !response.ok ||
    !body ||
    typeof body !== 'object' ||
    !('status' in body) ||
    body.status !== 'ok' ||
    !('version' in body) ||
    body.version !== '0.0.0-harness'
  ) {
    throw new Error(
      `Expected the healthy test relay at ${url}. Check E2E_RELAY_PORT before reusing a server.`,
    );
  }
}
