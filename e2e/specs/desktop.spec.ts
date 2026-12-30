import { expect, paired, test, title } from '../support/fixtures.js';
import { openRequest } from '../support/requests.js';

test('D1 — sessions list and detail side by side at 1280 px', async ({ page, agents }) => {
  const agent = await paired(page, agents, 'Studio Mac');
  await page.goto('/sessions');
  await expect(title(page)).toHaveText('Sessions');
  await agent.session({
    sessionId: 'session-d1a',
    name: 'fix-tests',
    prompt: 'Fix the failing test',
    answer: 'The test passes now.',
  });
  await agent.session({
    sessionId: 'session-d1b',
    name: 'write-docs',
    prompt: 'Document the API',
    answer: 'Done.',
  });

  const list = page.getByRole('navigation', { name: 'Sessions' });
  await expect(list.getByRole('link', { name: /write-docs/ })).toBeVisible();
  await expect(page.getByText('Pick a session on the left')).toBeVisible();

  await list.getByRole('link', { name: /fix-tests/ }).click();
  await expect(title(page)).toHaveText('fix-tests');
  await expect(page.getByText('Fix the failing test')).toBeVisible();
  // Both panes stay on screen, next to each other.
  const listBox = await list.boundingBox();
  const detailBox = await title(page).boundingBox();
  expect(listBox && detailBox && listBox.x + listBox.width <= detailBox.x).toBe(true);
  await expect(list.getByRole('link', { name: /fix-tests/ })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // Keyboard navigation between the panes: the list links are reachable without a mouse.
  await list.getByRole('link', { name: /write-docs/ }).focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('write-docs');
});

test('D2 — the A key allows, still with the passkey (UV)', async ({
  page,
  agents,
  authenticator,
}) => {
  const agent = await paired(page, agents, 'Studio Mac');
  const { answer } = await openRequest(page, agent, 'permission', {
    sessionId: 'session-d2',
    command: 'npm test',
  });

  await expect(page.getByRole('navigation', { name: 'Sessions' })).toBeVisible();
  await expect(page.getByText('Your passkey still confirms')).toBeVisible();
  const signatures = (await authenticator.credentials())[0];
  await page.keyboard.press('a');

  const result = await answer;
  expect(result.output).toMatchObject({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
  });
  await expect(page.getByText('Allowed.')).toBeVisible();
  const after = (await authenticator.credentials())[0];
  expect(after?.signCount).toBeGreaterThan(signatures?.signCount ?? 0);
});

test('D3 — the web app is installable on a desktop', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);

  const cdp = await page.context().newCDPSession(page);
  const { data, errors } = await cdp.send('Page.getAppManifest');
  expect(errors).toEqual([]);
  const manifest = JSON.parse(data ?? '{}') as {
    display?: string;
    icons?: { src: string; sizes: string }[];
  };
  expect(manifest.display).toBe('standalone');
  for (const sizes of ['192x192', '512x512']) {
    const icon = manifest.icons?.find((entry) => entry.sizes === sizes);
    expect(icon, sizes).toBeDefined();
    const response = await page.request.get(icon!.src);
    expect(response.headers()['content-type'], sizes).toContain('image/png');
  }

  // Chromium's own installability audit, which Lighthouse's removed PWA category reported.
  // A Playwright context is off the record; that is the one error a real profile lacks.
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  expect(
    installabilityErrors.map(({ errorId }) => errorId).filter((id) => id !== 'in-incognito'),
  ).toEqual([]);
});
