/** A key file exists but cannot be used; the agent refuses to start rather than re-key. */
export class KeyStoreError extends Error {
  override readonly name = 'KeyStoreError';
}
