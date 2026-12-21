import { expect, type CDPSession, type Page } from '@playwright/test';

import { control } from './control.js';

export interface VirtualAuthenticator {
  readonly cdp: CDPSession;
  readonly authenticatorId: string;
  /** Every credential the authenticator holds (one per registered account). */
  credentials(): Promise<readonly { readonly credentialId: string; readonly signCount: number }[]>;
}

/**
 * A platform passkey with user verification (A1, 07 §5.10): a CTAP2 internal
 * authenticator through the Chrome DevTools Protocol that holds resident keys and
 * reports every ceremony as user-verified, so Allow and Start get their UV flag.
 */
export async function withVirtualAuthenticator(page: Page): Promise<VirtualAuthenticator> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    cdp,
    authenticatorId,
    async credentials() {
      const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
      return credentials;
    },
  };
}

/** D7 requires UV for answers. Use the test account's software authenticator
 * in WebKit while keeping the real challenge and relay verification. */
export async function installAnswerPasskey(
  page: Page,
  session: string,
  baseURL: string,
): Promise<void> {
  await page.exposeBinding('testAssertion', ({ frame }, challenge: string) => {
    expect(frame).toBe(page.mainFrame());
    expect(new URL(frame.url()).origin).toBe(baseURL);
    return control.assertOnce(session, challenge);
  });
  await page.evaluate(() => {
    const binding = (
      window as unknown as {
        testAssertion: (challenge: string) => Promise<AuthenticationResponseJSON>;
      }
    ).testAssertion;
    Object.defineProperty(CredentialsContainer.prototype, 'get', {
      value: async ({ publicKey }: CredentialRequestOptions) => {
        if (!publicKey || publicKey.userVerification !== 'required') throw new Error('Expected UV');
        const challenge = btoa(
          String.fromCharCode(...new Uint8Array(publicKey.challenge as ArrayBuffer)),
        )
          .replaceAll('+', '-')
          .replaceAll('/', '_')
          .replace(/=+$/u, '');
        const credential = await binding(challenge);
        const bytes = (value: string) =>
          Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
            c.charCodeAt(0),
          ).buffer;
        const response = credential.response;
        return {
          ...credential,
          rawId: bytes(credential.rawId),
          getClientExtensionResults: () => credential.clientExtensionResults,
          response: {
            authenticatorData: bytes(response.authenticatorData),
            clientDataJSON: bytes(response.clientDataJSON),
            signature: bytes(response.signature),
            userHandle: response.userHandle ? bytes(response.userHandle) : null,
          },
        };
      },
    });
  });
}
