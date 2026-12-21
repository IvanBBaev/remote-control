import { expect, it, vi } from 'vitest';
import { SoftwareAuthenticator } from '../testing/software-authenticator.js';
import { createSimpleWebAuthn } from './simple-webauthn.js';

const verify = vi.hoisted(() => ({ registration: vi.fn(), authentication: vi.fn() }));
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: verify.registration,
  verifyAuthenticationResponse: verify.authentication,
}));

const rp = { id: 'rc.example.test', origin: 'https://rc.example.test', name: 'remote-control' };
const adapter = createSimpleWebAuthn(rp);

it('discards unverified registration data and hides verifier exceptions', async () => {
  const device = new SoftwareAuthenticator(rp.id, rp.origin);
  const options = await adapter.registrationOptions({
    userId: new Uint8Array(16),
    userName: 'test',
    challenge: new Uint8Array(32),
    excludeCredentialIds: [],
  });
  const response = await device.create(options);
  verify.registration
    .mockResolvedValueOnce({
      verified: false,
      registrationInfo: { credential: { id: 'unverified' } },
    })
    .mockRejectedValueOnce(new Error('verifier exception'));
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await adapter.verifyRegistration(response, options.challenge)).toBeNull();
  }
  expect(verify.registration).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      supportedAlgorithmIDs: [-7],
    }),
  );
});

it('rejects unverified assertions even when the response contains a counter and transports are unavailable', async () => {
  const device = new SoftwareAuthenticator(rp.id, rp.origin);
  const registration = await device.create(
    await adapter.registrationOptions({
      userId: new Uint8Array(16),
      userName: 'test',
      challenge: new Uint8Array(32),
      excludeCredentialIds: [],
    }),
  );
  const options = await adapter.authenticationOptions(new Uint8Array(32).fill(1));
  const response = await device.get(options);
  const stored = {
    id: registration.id,
    userId: 'test',
    webauthnUserId: 'phone',
    counter: 0,
    publicKey: new Uint8Array(),
    transports: undefined,
  };
  verify.authentication
    .mockResolvedValueOnce({
      verified: false,
      authenticationInfo: { newCounter: 1, credentialBackedUp: true },
    })
    .mockRejectedValueOnce(new Error('verifier exception'));
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await adapter.verifyAuthentication(response, options.challenge, stored)).toBeNull();
  }
  expect(verify.authentication).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: { id: stored.id, counter: 0, publicKey: stored.publicKey },
    }),
  );
});
