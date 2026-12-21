import { afterEach, expect, it, vi } from 'vitest';

import { fixtureInbox } from '../core/fixtures';
import type { NotificationIntent } from '../core/notifications';
import { startPushSync } from './push';

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  decide: vi.fn(),
  getState: vi.fn(),
  subscribe: vi.fn((_sync: () => void) => vi.fn()),
  listen: vi.fn((_listener: (intent: NotificationIntent) => void) => vi.fn()),
}));
vi.mock('expo-router', () => ({ router: { push: vi.fn() } }));
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert } }));
vi.mock('./store', () => ({ useInbox: { getState: mocks.getState, subscribe: mocks.subscribe } }));
vi.mock('../adapters/secure-key-store', () => ({}));
vi.mock('../adapters/system-random', () => ({}));
vi.mock('../adapters/notifications', () => ({
  onNotificationIntent: mocks.listen,
  installNotificationHandler: vi.fn(),
  registerNotificationCategories: vi.fn(),
}));

function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const state = {
    live: { state: 'off' },
    sample: true,
    machines: [],
    sessions: fixtureInbox(0).sessions,
    decide: mocks.decide,
  };
  mocks.getState.mockReturnValue(state);
  const stop = startPushSync();
  return {
    stop,
    state,
    sync: mocks.subscribe.mock.calls[0]![0],
    tap: mocks.listen.mock.calls[0]![0],
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('sends once when reconnecting after 30 seconds but before expiry', () => {
  const { stop, state, sync, tap } = setup();
  tap({ action: 'allow', requestId: 'r-api-1', expiresAt: 90_000 });
  vi.advanceTimersByTime(45_000);
  state.sample = false;
  sync();
  sync();
  vi.advanceTimersByTime(90_000);
  expect(mocks.decide).toHaveBeenCalledExactlyOnceWith({ sessionId: 's-api', kind: 'allow' });
  expect(mocks.alert).not.toHaveBeenCalled();
  stop();
});

it('warns at each deadline without waiting for store changes and never replays expired actions', () => {
  const { stop, state, sync, tap } = setup();
  tap({ action: 'deny', requestId: 'r-api-1', expiresAt: 60_000 });
  tap({ action: 'allow', requestId: 'r-web-1', expiresAt: 40_000 });
  vi.advanceTimersByTime(40_000);
  expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Allow was not sent', expect.any(String));
  vi.advanceTimersByTime(20_000);
  expect(mocks.alert).toHaveBeenLastCalledWith('Deny was not sent', expect.any(String));
  state.sample = false;
  sync();
  expect(mocks.decide).not.toHaveBeenCalled();
  stop();
});

it('ignores expired review taps and cancels outstanding timers on cleanup', () => {
  const { stop, tap } = setup();
  tap({ action: 'review', requestId: 'past', expiresAt: 0 });
  tap({ action: 'deny', requestId: 'legacy' });
  expect(vi.getTimerCount()).toBe(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(mocks.alert).not.toHaveBeenCalled();
});

it('discards queued actions and deadlines on sign-out', () => {
  const { stop, state, sync, tap } = setup();
  tap({ action: 'deny', requestId: 'r-api-1', expiresAt: 60000 });
  state.live.state = 'signing_out';
  sync();
  state.live.state = 'live';
  state.sample = false;
  sync();
  vi.advanceTimersByTime(60000);
  expect(mocks.decide).not.toHaveBeenCalled();
  expect(mocks.alert).not.toHaveBeenCalled();
  stop();
});
