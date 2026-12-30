import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createTestPhone } from './realtime/test-phone.js';
import { fixtures } from './test-fixtures.js';
import { renderApp } from './test-render.js';
import { watchUpdates } from './updates.js';

function setup() {
  const worker = { postMessage: vi.fn() };
  const registration = Object.assign(new EventTarget(), {
    waiting: null as typeof worker | null,
    installing: null as EventTarget | null,
  });
  const source = Object.assign(new EventTarget(), { ready: Promise.resolve(registration) });
  const reload = vi.fn();
  const platform = {
    requestNotificationPermission: () => Promise.resolve('granted' as const),
    watchUpdates: (offer: (apply: () => void) => void) => watchUpdates(source, offer, reload),
  };
  return { worker, registration, source, reload, platform };
}

describe('service worker updates', () => {
  it('offers a waiting update, then reloads once after the new worker takes control', async () => {
    const t = setup();
    t.registration.waiting = t.worker;
    const app = await renderApp('/sessions', fixtures.onboarded, { platform: t.platform });
    try {
      expect(t.worker.postMessage).not.toHaveBeenCalled();
      const button = app.button('Reload');
      button.click();
      button.click();
      expect(t.worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
      expect(t.reload).not.toHaveBeenCalled();
      t.source.dispatchEvent(new Event('controllerchange'));
      t.source.dispatchEvent(new Event('controllerchange'));
      expect(t.reload).toHaveBeenCalledOnce();
    } finally {
      app.unmount();
    }
  });

  it('observes a later install and leaves reload to the user when another tab activates it', async () => {
    const t = setup();
    const app = await renderApp('/sessions', fixtures.onboarded, { platform: t.platform });
    try {
      t.registration.installing = new EventTarget();
      t.registration.dispatchEvent(new Event('updatefound'));
      expect(app.container.textContent).not.toContain('A new version');
      t.registration.waiting = t.worker;
      act(() => {
        t.registration.installing!.dispatchEvent(new Event('statechange'));
      });
      t.registration.waiting = null;
      t.source.dispatchEvent(new Event('controllerchange'));
      expect(t.reload).not.toHaveBeenCalled();
      app.button('Reload').click();
      expect(t.reload).toHaveBeenCalledOnce();
      expect(t.worker.postMessage).not.toHaveBeenCalled();
    } finally {
      app.unmount();
    }
  });

  it('says the app is too old when the relay refuses it, and reloads it (V3-C12)', async () => {
    const t = setup();
    const reload = vi.fn();
    const test = createTestPhone();
    vi.spyOn(test.phone, 'connect').mockResolvedValue();
    const app = await renderApp('/sessions', fixtures.onboarded, {
      platform: { ...t.platform, reload },
      phone: test.phone,
    });
    try {
      act(() => test.phone.realtime.setState({ upgradeRequired: '2.0.0' }));
      expect(app.container.textContent).toContain('needs 2.0.0 or newer');
      app.button('Reload').click();
      expect(reload).toHaveBeenCalledOnce();

      // A waiting update is applied in place of a plain reload, under the same notice.
      t.registration.waiting = t.worker;
      act(() => {
        t.registration.installing = new EventTarget();
        t.registration.dispatchEvent(new Event('updatefound'));
        t.registration.installing.dispatchEvent(new Event('statechange'));
      });
      expect(app.container.textContent).not.toContain('A new version');
      app.button('Reload').click();
      expect(t.worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
      expect(reload).toHaveBeenCalledOnce();

      act(() => test.phone.realtime.setState({ upgradeRequired: null }));
      expect(app.container.textContent).not.toContain('or newer');
    } finally {
      app.unmount();
    }
  });

  it('stops observing on cleanup even before registration is ready', async () => {
    const t = setup();
    const offer = vi.fn();
    t.registration.waiting = t.worker;
    t.platform.watchUpdates(offer)();
    await t.source.ready;
    expect(offer).not.toHaveBeenCalled();
  });
});
