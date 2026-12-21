import { afterEach, expect, it, vi } from 'vitest';
import { useInbox } from './store';
import { keyWrites, registrations } from './pending-writes';

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  keys: vi.fn(),
  shared: vi.fn(),
  remove: vi.fn(),
  alert: vi.fn(),
  disconnect: vi.fn(),
  unsubscribe: vi.fn(),
  clearApnsTokens: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('expo-router', () => ({ router: {} }));
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert }, Platform: { OS: 'ios' } }));
vi.mock('../adapters/dev-connection', () => ({
  clearDevConnection: mocks.clear,
  saveDevConnection: vi.fn(),
}));
vi.mock('../adapters/device-signer', () => ({ nativeDeviceSigner: { remove: mocks.remove } }));
vi.mock('../adapters/notifications', () => ({ clearSharedNotificationKeys: mocks.shared }));
vi.mock('../adapters/secure-key-store', () => ({ clearSecureKeyStore: mocks.keys }));
vi.mock('../core/realtime-inbox', () => ({ sessionsFromRealtime: () => [] }));
vi.mock('./live', () => ({
  startLivePhone: () =>
    Promise.resolve({
      relay: mocks,
      userId: 'phone',
      phone: {
        disconnect: mocks.disconnect,
        realtime: { subscribe: () => mocks.unsubscribe, getState: () => ({ machines: {} }) },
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
