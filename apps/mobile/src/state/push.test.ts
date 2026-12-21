import { afterEach, expect, it, vi } from 'vitest';

import { fixtureInbox } from '../core/fixtures';
import type { NotificationIntent } from '../core/notifications';
import { keyWrites, registrations } from './pending-writes';
import { startPushSync, usePush } from './push';

const mocks = vi.hoisted(() => ({
  extra: { apsEnvironment: 'development' },
  alert: vi.fn(),
  token: vi.fn(),
  share: vi.fn(),
  push: vi.fn(),
  decide: vi.fn(),
  getState: vi.fn(),
  subscribe: vi.fn((_sync: () => void) => vi.fn()),
  listen: vi.fn((_listener: (intent: NotificationIntent) => void) => vi.fn()),
}));
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: mocks.extra } } }));
vi.mock('expo-router', () => ({ router: { push: mocks.push } }));
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert } }));
vi.mock('./store', () => ({ useInbox: { getState: mocks.getState, subscribe: mocks.subscribe } }));
vi.mock('../adapters/secure-key-store', () => ({
  createSecureKeyStore: () => ({
    identity: () => Promise.resolve({ keyPair: {} }),
    machines: () => Promise.resolve([{ deviceId: 'mac' }]),
  }),
}));
vi.mock('../core/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/notifications')>()),
  rawNotificationKey: () => Promise.resolve(new Uint8Array([1])),
}));
vi.mock('../adapters/system-random', () => ({ systemRandom: {} }));
vi.mock('../adapters/notifications', () => ({
  apnsDeviceToken: mocks.token,
  saveSharedNotificationKeys: mocks.share,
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
    machines: [] as { deviceId: string }[],
    relay: undefined as { saveApnsToken: ReturnType<typeof vi.fn> } | undefined,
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
  vi.unstubAllGlobals();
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

it('registers, shares a pairing once and opens a review without deciding', async () => {
  mocks.extra.apsEnvironment = 'development';
  const { stop, state, sync, tap } = setup();
  const saveApnsToken = vi.fn().mockResolvedValue(undefined);
  mocks.token.mockResolvedValue('abc');
  state.relay = { saveApnsToken };
  state.machines = [{ deviceId: 'mac' }];
  state.sample = false;
  sync();
  sync();
  await keyWrites.drain();
  await registrations.drain();
  expect(mocks.share).toHaveBeenCalledExactlyOnceWith([{ deviceId: 'mac', key: 'AQ==' }]);
  expect(saveApnsToken).toHaveBeenCalledExactlyOnceWith({ token: 'abc', environment: 'sandbox' });
  expect(usePush.getState().status).toBe('on');
  tap({ action: 'review', requestId: 'r-api-1' });
  expect(mocks.push).toHaveBeenCalledWith('/session/s-api');
  state.live.state = 'signing_out';
  state.relay = undefined;
  sync();
  tap({ action: 'allow', requestId: 'r-api-1' });
  expect(mocks.decide).not.toHaveBeenCalled();
  expect(usePush.getState().status).toBe('off');
  stop();
});
it('reports denial and failure but ignores stale permission and registration results', async () => {
  mocks.extra.apsEnvironment = 'production';
  const { stop, state, sync } = setup();
  const saveApnsToken = vi.fn();
  const update = (relay: typeof state.relay) => {
    state.relay = relay;
    mocks.getState.mockReturnValue({ ...state });
    sync();
  };
  mocks.token
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue('abc');
  update({ saveApnsToken });
  await vi.waitFor(() => expect(usePush.getState().status).toBe('denied'));
  update({ saveApnsToken });
  await vi.waitFor(() => expect(usePush.getState().status).toBe('failed'));
  update({ saveApnsToken });
  update(undefined);
  await Promise.resolve();
  expect(saveApnsToken).not.toHaveBeenCalled();
  for (const fail of [false, true]) {
    const gate = Promise.withResolvers<void>();
    saveApnsToken.mockReturnValueOnce(gate.promise);
    update({ saveApnsToken });
    await Promise.resolve();
    update(undefined);
    if (fail) gate.reject(new Error());
    else gate.resolve();
    await registrations.drain();
    expect(usePush.getState().status).toBe('off');
  }
  expect(saveApnsToken).toHaveBeenCalledTimes(2);
  expect(saveApnsToken).toHaveBeenCalledWith({ token: 'abc', environment: 'production' });
  stop();
});

it('keeps push registration usable after the extension refuses a key write', async () => {
  mocks.extra.apsEnvironment = 'development';
  const { stop, state, sync } = setup();
  mocks.token.mockResolvedValue('abc');
  mocks.share.mockRejectedValueOnce(new Error('locked'));
  state.relay = { saveApnsToken: vi.fn().mockResolvedValue(undefined) };
  state.machines = [{ deviceId: 'mac' }];
  sync();
  await keyWrites.drain();
  expect(mocks.share).toHaveBeenCalledOnce();
  expect(usePush.getState().status).toBe('on');
  state.relay = undefined;
  sync();
  stop();
});
