import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
});

it.each(['webcrypto', 'noble'])('locks the selected %s backend for the runtime', async (name) => {
  const { CryptoError, lockCryptoBackend, setCryptoBackend, webCryptoBackend } =
    await import('./index.js');
  const { cryptoBackend } = await import('./backend.js');
  const { nobleBackend } = await import('./backends/noble.js');
  if (name === 'noble') setCryptoBackend(nobleBackend);
  const selected = cryptoBackend();
  expect(selected.name).toBe(name);

  lockCryptoBackend();
  lockCryptoBackend();
  for (const backend of [webCryptoBackend, nobleBackend]) {
    expect(() => setCryptoBackend(backend)).toThrow(
      expect.objectContaining({ name: 'CryptoError', code: 'invalid_state' }),
    );
  }
  expect(() => setCryptoBackend(selected)).toThrow(CryptoError);
  expect(cryptoBackend()).toBe(selected);
  expect(Object.isFrozen(selected)).toBe(true);
});
