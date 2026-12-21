import { expect, test, type BrowserContext } from '@playwright/test';

import { installAnswerPasskey } from '../support/authenticator.js';
import { control, type ControlAgent } from '../support/control.js';
import { pair, title } from '../support/fixtures.js';
import { emulateHomeScreenApp, stubPushManager } from '../support/push.js';
import { openConnectedRequest } from '../support/requests.js';

// WebKit smoke (07 §5.10): WebKit has no CDP virtual authenticator, so the account is
// registered with the harness's software passkey and the browser signs in with its cookie.
async function signIn(
  context: BrowserContext,
  baseURL: string | undefined,
  assertOnce = false,
): Promise<string> {
  const session = await control.createAccount(assertOnce);
  await context.addCookies([
    {
      name: '__Host-rc_session',
      value: session,
      url: baseURL!,
      secure: true,
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
  return session;
}

test('W1 — Safari in a tab: the capability probe asks to install first', async ({
  page,
  context,
  baseURL,
}) => {
  // iOS exposes PushManager only to Home Screen apps (05 F1).
  await context.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  await signIn(context, baseURL);
  await page.goto('/');
  await expect(title(page)).toHaveText('Install the app');
  await expect(
    page.getByText('Notifications only work once remote-control is on your Home Screen.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue in the browser' })).toHaveCount(0);
});

const pairedTest = test.extend<{ agent: ControlAgent; withAssertion: boolean }>({
  withAssertion: false,
  agent: async ({ page, context, baseURL, withAssertion }, use) => {
    await emulateHomeScreenApp(context);
    await stubPushManager(context);
    const session = await signIn(context, baseURL, withAssertion);
    // Session restoration starts device binding asynchronously. Enrolment
    // returns no_device (409) if we request the command before binding finishes.
    const [bound] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/devices/phone',
        { timeout: 15_000 },
      ),
      page.goto('/'),
    ]);
    expect(bound.ok(), 'WebKit phone binding').toBe(true);
    await page.getByRole('button', { name: 'Enable notifications' }).click();
    await expect(title(page)).toHaveText('Add your first computer');
    const agent = await control.startAgent('Studio Mac');
    try {
      // The software passkey's keys live in the harness, not in this browser (RV-SEC-03).
      await pair(page, agent, 'Studio Mac', { allowRelayTrust: true });
      await expect(page.locator('.machine-list .online .machine-name')).toHaveText('Studio Mac');
      if (withAssertion) await installAnswerPasskey(page, session, baseURL!);
      await use(agent);
    } finally {
      await agent.close();
    }
  },
});

pairedTest(
  'W2 — WebKit WebCrypto: pair (XXpsk0), then read a session over KK',
  async ({ page, agent }) => {
    await agent.session({
      sessionId: 'session-w2',
      name: 'fix-tests',
      prompt: 'Fix the failing test',
      answer: 'The test passes now.',
    });
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Sessions' })
      .click();
    const link = page.locator('.session-list a', { hasText: 'fix-tests' });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.getByText('The test passes now.')).toBeVisible();
  },
);

pairedTest('W3 — Deny reaches the agent', async ({ page, agent }) => {
  const { answer } = await openConnectedRequest(page, agent, 'permission', {
    sessionId: 'session-w3',
    command: 'npm run build',
  });
  await expect(title(page)).toHaveText('Approval request');
  await page.getByRole('button', { name: 'Deny', exact: true }).click();
  expect((await answer).output).toMatchObject({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } },
  });
  await expect(page.getByText('Denied.')).toBeVisible();
});

pairedTest.describe('with a software passkey', () => {
  pairedTest.use({ withAssertion: true });
  pairedTest('W4 — the selected question answer reaches the agent', async ({ page, agent }) => {
    const question = 'Which tests should run?';
    const { answer } = await openConnectedRequest(page, agent, 'question', {
      sessionId: 'session-w4',
      questions: [
        {
          question,
          header: 'Tests',
          options: [
            { label: 'Unit', description: 'Fast checks' },
            { label: 'Integration', description: 'Full workflows' },
          ],
          multiSelect: false,
        },
      ],
    });
    await expect(page.getByText(question)).toBeVisible();
    await page.getByRole('radio', { name: /Integration/ }).check();
    await page.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.getByText('Answered.')).toBeVisible();
    expect((await answer).output).toMatchObject({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { answers: { [question]: 'Integration' } },
      },
    });
  });
});
