import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PlatformActions } from '../app-state.js';
import type { OnboardingState } from '../onboarding.js';
import { QrScanError } from '../pairing/qr-scanner.js';
import type { QrScanner } from '../pairing/qr-scanner.js';
import { PairingError } from '../realtime/phone.js';
import type { PendingPairing, PhoneService } from '../realtime/phone.js';
import { createTestPhone } from '../realtime/test-phone.js';
import { fixtures } from '../test-fixtures.js';
import { click, renderApp, settle, type } from '../test-render.js';
import type { RenderedApp } from '../test-render.js';

const firstComputer: OnboardingState = { ...fixtures.onboarded, paired: false };

let mounted: RenderedApp | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  vi.restoreAllMocks();
});

async function mount(
  state: OnboardingState = firstComputer,
  phone?: PhoneService,
  qrScanner?: QrScanner,
  extra: Partial<PlatformActions> = {},
) {
  const test = phone ?? createTestPhone().phone;
  const platform: PlatformActions = {
    requestNotificationPermission: () => Promise.resolve('granted'),
    ...(qrScanner && { qrScanner }),
    ...extra,
  };
  mounted = await renderApp('/onboarding/pair', state, { phone: test, platform });
  return { app: mounted, phone: test };
}

const QR_TEXT = 'rc1:rc.example.test:0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b:key';

/** A scanner whose result the test settles; `signal` is the one the screen passed. */
function fakeScanner() {
  let outcome: { resolve: (text: string) => void; reject: (error: unknown) => void } | undefined;
  let signal: AbortSignal | undefined;
  const scan = vi.fn((_video: HTMLVideoElement, abort: AbortSignal) => {
    signal = abort;
    return new Promise<string>((resolve, reject) => {
      outcome = { resolve, reject };
    });
  });
  const scanner: QrScanner = { scan };
  return {
    scanner,
    scan,
    signal: () => signal,
    async found(text: string) {
      await act(async () => {
        outcome?.resolve(text);
        await Promise.resolve();
      });
      await settle();
    },
    async fail(error: unknown) {
      await act(async () => {
        outcome?.reject(error);
        await Promise.resolve();
      });
      await settle();
    },
  };
}

function input(app: RenderedApp, id: string): HTMLInputElement {
  const found = app.container.querySelector<HTMLInputElement>(`#${id}`);
  if (found === null) throw new Error(`no #${id}`);
  return found;
}

function pending(overrides: Partial<PendingPairing> = {}): PendingPairing {
  return {
    agentDeviceId: 'agent-1',
    name: 'Studio Mac',
    fingerprint: 'ABCD-EFGH',
    confirm: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe('pair screen', () => {
  it('titles the first computer and later ones differently', async () => {
    const { app } = await mount();
    expect(app.heading()).toBe('Add your first computer');
    expect(app.container.querySelector('a.back')).toBeNull();
    app.unmount();
    const later = await mount(fixtures.onboarded);
    expect(later.app.heading()).toBe('Add a computer');
    expect(later.app.container.querySelector('a.back')?.getAttribute('href')).toBe('/machines');
  });

  it('formats the code while typing and enables Pair once complete', async () => {
    const { app } = await mount();
    const code = input(app, 'pair-code');
    await type(code, 'abcdefgh');
    expect(code.value).toBe('ABCD-EFGH');
    expect(app.button('Pair').disabled).toBe(true);
    await type(code, 'abcd efgh jkmn xyz');
    expect(code.value).toBe('ABCD-EFGH-JKMN');
    expect(app.button('Pair').disabled).toBe(false);
  });

  it('pairs, shows the fingerprint and saves on confirm', async () => {
    const test = createTestPhone().phone;
    // Like the real confirm: the saved machine reaches the realtime store.
    const confirm = vi.fn(() => {
      test.realtime.setState({
        machinesLoaded: true,
        machines: {
          'agent-1': {
            deviceId: 'agent-1',
            name: 'Studio Mac',
            online: false,
            lastSeen: null,
            session: 'handshaking',
            machine: null,
            sessions: [],
            history: null,
            repositories: [],
          },
        },
      });
      return Promise.resolve();
    });
    const result = pending({ confirm });
    const pair = vi.spyOn(test, 'pair').mockResolvedValue(result);
    const { app } = await mount(firstComputer, test);
    await type(input(app, 'pair-code'), 'ABCD-EFGH-JKMN');
    await click(app.button('Pair'));
    expect(pair).toHaveBeenCalledWith('ABCD-EFGH-JKMN');
    expect(app.heading()).toBe('Check the code');
    expect(app.container.querySelector('.fingerprint')?.textContent).toBe('ABCD-EFGH');
    expect(app.container.textContent).toContain('Studio Mac');
    await click(app.button('The codes match'));
    expect(confirm).toHaveBeenCalledOnce();
    expect(app.path()).toBe('/machines');
  });

  it('keeps the confirm screen when saving fails', async () => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'pair').mockResolvedValue(
      pending({ confirm: () => Promise.reject(new Error('quota')) }),
    );
    const { app } = await mount(firstComputer, test);
    await type(input(app, 'pair-code'), 'ABCD-EFGH-JKMN');
    await click(app.button('Pair'));
    await click(app.button('The codes match'));
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not save the pairing',
    );
    expect(app.button('The codes match').disabled).toBe(false);
  });

  it('cancels back to code entry', async () => {
    const test = createTestPhone().phone;
    const confirm = vi.fn(() => Promise.resolve());
    vi.spyOn(test, 'pair').mockResolvedValue(pending({ confirm }));
    const { app } = await mount(firstComputer, test);
    await type(input(app, 'pair-code'), 'ABCD-EFGH-JKMN');
    await click(app.button('Pair'));
    await click(app.button('Cancel'));
    expect(confirm).not.toHaveBeenCalled();
    expect(app.heading()).toBe('Add your first computer');
    expect(app.container.textContent).toContain('Pairing cancelled');
  });

  it.each([
    [
      new PairingError('That code has expired. Run `remotectl pair` again.'),
      'That code has expired',
    ],
    [new Error('boom'), 'Pairing failed. Try again.'],
  ])('shows why pairing failed: %s', async (error, message) => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'pair').mockRejectedValue(error);
    const { app } = await mount(firstComputer, test);
    await type(input(app, 'pair-code'), 'ABCD-EFGH-JKMN');
    await click(app.button('Pair'));
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(app.button('Pair').disabled).toBe(false);
  });

  it('shows the wait while the computer answers', async () => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'pair').mockReturnValue(new Promise(() => undefined));
    const { app } = await mount(firstComputer, test);
    await type(input(app, 'pair-code'), 'ABCD-EFGH-JKMN');
    await click(app.button('Pair'));
    expect(app.container.textContent).toContain('Waiting for your computer');
    expect(app.button('Pair').disabled).toBe(true);
  });

  it('creates the login command for a new computer', async () => {
    const test = createTestPhone().phone;
    const enroll = vi
      .spyOn(test, 'enroll')
      .mockResolvedValue({ deviceId: 'agent-1', enrollToken: 'rc-enroll:abc' });
    const { app } = await mount(firstComputer, test);
    const button = app.button('Get the login command');
    expect(button.disabled).toBe(true);
    await type(input(app, 'enrol-name'), '  Studio Mac ');
    await click(button);
    expect(enroll).toHaveBeenCalledWith('Studio Mac');
    // Without an injected origin the command names the page's own origin.
    expect(app.container.textContent).toContain(
      `remotectl login --relay ${window.location.origin} rc-enroll:abc`,
    );
    // A global install, never npx: `remotectl install` needs it (ADR 0002, RV-UX-01).
    expect(app.container.textContent).toContain('npm install -g remotectl');
    expect(app.container.textContent).not.toContain('npx');
  });

  it('shows the full login command with the relay origin and copies it (RV-UX-03)', async () => {
    const test = createTestPhone().phone;
    const enrollToken = `rc-enroll:${'aZ0_-'.repeat(8)}abc`;
    vi.spyOn(test, 'enroll').mockResolvedValue({ deviceId: 'agent-1', enrollToken });
    const copyText = vi.fn(() => Promise.resolve());
    const { app } = await mount(firstComputer, test, undefined, {
      relayOrigin: 'https://rc.example.test',
      copyText,
    });
    await type(input(app, 'enrol-name'), 'Studio Mac');
    await click(app.button('Get the login command'));
    const shown = [...app.container.querySelectorAll('pre.command')].map((pre) => pre.textContent);
    const command = shown.find((text) => text?.startsWith('remotectl login'));
    expect(command).toMatch(/^remotectl login --relay https:\/\/\S+ rc-enroll:[A-Za-z0-9_-]{43}$/);
    expect(command).toBe(`remotectl login --relay https://rc.example.test ${enrollToken}`);
    await click(app.button('Copy command'));
    expect(copyText).toHaveBeenCalledWith(command);
    expect(app.container.querySelector('[role="status"]')?.textContent).toBe(
      "Copied. Paste it into the computer's terminal.",
    );
  });

  it.each([
    { mode: 'rejects', copyText: () => Promise.reject(new Error('denied')) },
    {
      mode: 'throws',
      copyText: () => {
        throw new Error('denied');
      },
    },
  ])('offers manual selection when the clipboard $mode', async ({ copyText }) => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'enroll').mockResolvedValue({ deviceId: 'agent-1', enrollToken: 'example' });
    const { app } = await mount(firstComputer, test, undefined, { copyText });
    await type(input(app, 'enrol-name'), 'Studio Mac');
    await click(app.button('Get the login command'));
    await click(app.button('Copy command'));
    expect(app.container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not copy. Select the command instead.',
    );
    expect(app.container.textContent).toContain('remotectl login --relay');
    expect(app.container.querySelector('[role="status"]')).toBeNull();
  });

  it('offers no Copy without a clipboard', async () => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'enroll').mockResolvedValue({ deviceId: 'agent-1', enrollToken: 'example' });
    const bare = await mount(firstComputer, test);
    await type(input(bare.app, 'enrol-name'), 'Studio Mac');
    await click(bare.app.button('Get the login command'));
    expect(bare.app.container.textContent).toContain('remotectl login --relay');
    expect(
      [...bare.app.container.querySelectorAll('button')].map((b) => b.textContent),
    ).not.toContain('Copy command');
  });

  it('explains a failed enrolment', async () => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'enroll').mockRejectedValue(new Error('500'));
    const { app } = await mount(firstComputer, test);
    await type(input(app, 'enrol-name'), 'Studio Mac');
    await click(app.button('Get the login command'));
    expect(app.container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not create the login command. Try again.',
    );
  });

  it('disables pairing while offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { app } = await mount();
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
      await Promise.resolve();
    });
    await type(input(app, 'pair-code'), 'ABCD-EFGH-JKMN');
    await type(input(app, 'enrol-name'), 'Studio Mac');
    await settle();
    expect(app.container.textContent).toContain('You are offline — pairing needs a connection.');
    expect(app.button('Pair').disabled).toBe(true);
    expect(app.button('Get the login command').disabled).toBe(true);
  });

  it('offers no scan without a camera', async () => {
    const { app } = await mount();
    expect(app.container.querySelector('.qr-start')).toBeNull();
    expect(app.container.textContent).toContain('Then enter the code it shows.');
  });

  it('pairs from the scanned QR code', async () => {
    const test = createTestPhone().phone;
    const pairScanned = vi.spyOn(test, 'pairScanned').mockResolvedValue(pending());
    const camera = fakeScanner();
    const { app } = await mount(firstComputer, test, camera.scanner);
    expect(app.container.textContent).toContain('scan the QR code it shows, or enter the code');
    await click(app.button('Scan the QR code'));
    expect(camera.scan).toHaveBeenCalledOnce();
    expect(app.container.querySelector('video.qr-video')).not.toBeNull();
    await camera.found(QR_TEXT);
    expect(pairScanned).toHaveBeenCalledWith(QR_TEXT);
    expect(app.heading()).toBe('Check the code');
    expect(app.container.querySelector('.fingerprint')?.textContent).toBe('ABCD-EFGH');
  });

  it('shows why a scanned code failed and lets the user scan again', async () => {
    const test = createTestPhone().phone;
    vi.spyOn(test, 'pairScanned').mockRejectedValue(
      new PairingError('That is not a pairing QR code.'),
    );
    const camera = fakeScanner();
    const { app } = await mount(firstComputer, test, camera.scanner);
    await click(app.button('Scan the QR code'));
    await camera.found('https://example.com');
    expect(app.container.querySelector('[role="alert"]')?.textContent).toBe(
      'That is not a pairing QR code.',
    );
    expect(app.container.querySelector('video')).toBeNull();
    expect(app.button('Scan the QR code').disabled).toBe(false);
  });

  it.each([
    [new QrScanError('denied'), 'Camera access is blocked'],
    [new QrScanError('unavailable'), 'The camera could not start'],
  ])('explains a camera that cannot start: %s', async (error, message) => {
    const camera = fakeScanner();
    const { app } = await mount(firstComputer, undefined, camera.scanner);
    await click(app.button('Scan the QR code'));
    await camera.fail(error);
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(message);
  });

  it('stops the camera when the user goes back to typing', async () => {
    const camera = fakeScanner();
    const { app } = await mount(firstComputer, undefined, camera.scanner);
    await click(app.button('Scan the QR code'));
    expect(camera.signal()?.aborted).toBe(false);
    await click(app.button('Enter the code instead'));
    expect(camera.signal()?.aborted).toBe(true);
    expect(app.container.querySelector('video')).toBeNull();
    expect(input(app, 'pair-code')).toBeDefined();
  });
});
