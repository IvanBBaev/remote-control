import { expect, it, vi } from 'vitest';

import { setCryptoBackend, webCryptoBackend } from '@remote-control/crypto';
import { nobleBackend } from '@remote-control/crypto/noble';

vi.mock('expo-crypto', () => ({ getRandomValues: vi.fn() }));

it('selects and locks noble during native startup', async () => {
  await import('./platform');
  expect(Object.isFrozen(nobleBackend)).toBe(true);
  expect(() => setCryptoBackend(webCryptoBackend)).toThrow(
    expect.objectContaining({ name: 'CryptoError', code: 'invalid_state' }),
  );
});
