import { afterEach, expect, it, vi } from 'vitest';
import { systemNow } from '../adapters/system-clock';
import { fixtureInbox } from '../core/fixtures';
import { useInbox } from './store';
import { keyWrites, registrations } from './pending-writes';

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  keys: vi.fn(),
  shared: vi.fn(),
  remove: vi.fn(),
  alert: vi.fn<(_: string, message: string, buttons?: { onPress?: () => void }[]) => void>(),
  save: vi.fn(),
  push: vi.fn(),
  send: vi.fn(),
  os: { OS: 'ios' },
  subscribe: vi.fn<(show: (state: unknown) => void) => unknown>(),
  disconnect: vi.fn(),
  unsubscribe: vi.fn(),
  clearApnsTokens: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('expo-router', () => ({ router: { push: mocks.push } }));
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert }, Platform: mocks.os }));
vi.mock('../adapters/dev-connection', () => ({
  clearDevConnection: mocks.clear,
  saveDevConnection: mocks.save,
}));
vi.mock('../adapters/device-signer', () => ({ nativeDeviceSigner: { remove: mocks.remove } }));
vi.mock('../adapters/notifications', () => ({ clearSharedNotificationKeys: mocks.shared }));
vi.mock('../adapters/secure-key-store', () => ({ clearSecureKeyStore: mocks.keys }));
vi.mock('../core/realtime-inbox', () => ({
  sessionsFromRealtime: () => fixtureInbox(systemNow()).sessions,
}));
vi.mock('./live', () => ({
  sendDecision: mocks.send,
  failureText: () => 'Failed',
  startLivePhone: () =>
    Promise.resolve({
      relay: mocks,
      userId: 'phone',
      phone: {
        disconnect: mocks.disconnect,
        realtime: {
          subscribe: mocks.subscribe.mockReturnValue(mocks.unsubscribe),
          getState: () => ({ machines: {} }),
        },
      },
    }),
}));
const connection = { origin: 'https://relay.test', token: '<session>' };
const { connect, signOut } = useInbox.getState();
afterEach(() => {
  vi.clearAllMocks();
});

it('preserves keys on reconnect and drains outstanding writes before sign-out', async () => {
  await connect(connection);
  await connect(connection);
  expect(mocks.keys).not.toHaveBeenCalled();
  expect(mocks.logout).not.toHaveBeenCalled();
  const gate = Promise.withResolvers<void>();
  void keyWrites.track(gate.promise);
  void registrations.track(gate.promise);
  const done = signOut();
  await connect(connection);
  await signOut();
  expect(useInbox.getState()).toMatchObject({
    sample: true,
    phone: undefined,
    relay: undefined,
    live: { state: 'signing_out' },
  });
  expect(mocks.shared).not.toHaveBeenCalled();
  expect(mocks.clearApnsTokens).not.toHaveBeenCalled();
  gate.resolve();
  await done;
  expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);
  expect(mocks.disconnect).toHaveBeenCalledTimes(2);
  expect(mocks.clear).toHaveBeenCalledTimes(2);
  for (const action of [
    mocks.keys,
    mocks.shared,
    mocks.remove,
    mocks.clearApnsTokens,
    mocks.logout,
  ])
    expect(action).toHaveBeenCalledOnce();
  expect(mocks.clearApnsTokens).toHaveBeenCalledBefore(mocks.logout);
  expect(useInbox.getState().live.state).toBe('off');
});

it('attempts every cleanup, warns on relay failure and blocks reconnect until local retry succeeds', async () => {
  await connect(connection);
  mocks.clearApnsTokens.mockRejectedValueOnce(new Error());
  mocks.clear.mockRejectedValueOnce(new Error());
  await signOut();
  expect(mocks.logout).toHaveBeenCalledOnce();
  expect(mocks.alert).toHaveBeenCalledOnce();
  expect(mocks.keys).toHaveBeenCalledOnce();
  expect(mocks.shared).toHaveBeenCalledOnce();
  expect(mocks.remove).toHaveBeenCalledOnce();
  await connect(connection);
  expect(useInbox.getState().live.state).toBe('cleanup_failed');
  await signOut();
  expect(useInbox.getState().live.state).toBe('off');
});

it('resets and expires sample data without changing live sessions', async () => {
  vi.useFakeTimers();
  try {
    const { decide, reset, expire } = useInbox.getState();
    reset();
    expire();
    decide({ sessionId: 's-api', kind: 'allow' });
    expect(useInbox.getState().sessions.find((s) => s.id === 's-api')?.approval).toBeUndefined();
    reset();
    vi.advanceTimersByTime(600000);
    expire();
    expect(useInbox.getState().sessions.find((s) => s.id === 's-api')?.approval).toBeUndefined();
    await connect(connection, false);
    const live = useInbox.getState();
    reset();
    expire();
    expect(useInbox.getState()).toBe(live);
    await signOut();
  } finally {
    vi.useRealTimers();
  }
});
it('records live outcomes only for the current phone and offers recovery when needed', async () => {
  await connect(connection);
  const show = mocks.subscribe.mock.calls[0]![0];
  show({
    machines: { one: { name: 'first' }, two: { machine: { name: 'second' } } },
    upgradeRequired: '2.0.0',
  });
  expect(useInbox.getState().machines.map((m) => m.name)).toEqual(['first', 'second']);
  expect(useInbox.getState().upgradeRequired).toBe('2.0.0');
  const { decide } = useInbox.getState();
  const input = { sessionId: 's-api', kind: 'deny' } as const;
  decide({ ...input, sessionId: 'missing' });
  expect(mocks.send).not.toHaveBeenCalled();
  mocks.send
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, failure: 'offline' })
    .mockResolvedValue({ ok: false, failure: 're_pair_required' });
  decide(input);
  await Promise.resolve();
  expect(useInbox.getState().history).toHaveLength(1);
  decide(input);
  await Promise.resolve();
  expect(mocks.alert.mock.calls[0]![2]).toBeUndefined();
  decide(input);
  await Promise.resolve();
  mocks.alert.mock.calls[1]![2]![1]!.onPress!();
  expect(mocks.push).toHaveBeenCalledWith('/settings');
  decide(input);
  await signOut();
  expect(mocks.alert).toHaveBeenCalledTimes(2);
  expect(useInbox.getState().upgradeRequired).toBeNull();
});
it('disconnects after persistence failure and reports a failed logout on Android', async () => {
  for (const error of [new Error('locked'), 'locked']) {
    mocks.save.mockRejectedValueOnce(error);
    await connect(connection);
    expect(useInbox.getState().live).toEqual({ state: 'error', message: 'locked' });
  }
  expect(mocks.disconnect).toHaveBeenCalledTimes(2);
  mocks.os.OS = 'android';
  try {
    await connect(connection);
    mocks.logout.mockRejectedValueOnce(new Error());
    await signOut();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.clearApnsTokens).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledOnce();
  } finally {
    mocks.os.OS = 'ios';
  }
});
