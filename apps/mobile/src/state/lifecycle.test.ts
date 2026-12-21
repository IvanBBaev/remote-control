import { expect, it, vi } from 'vitest';

import { startLifecycle } from './lifecycle';

const mocks = vi.hoisted(() => {
  const remove = vi.fn();
  const addEventListener = vi.fn((_event: string, _listener: (state: string) => void) => ({
    remove,
  }));
  const connect = vi.fn().mockResolvedValue(undefined);
  const load = vi.fn().mockResolvedValue('saved');
  const getState = vi.fn();
  return { addEventListener, remove, connect, load, getState };
});

vi.mock('react-native', () => ({
  AppState: { currentState: null, addEventListener: mocks.addEventListener },
}));
vi.mock('../adapters/dev-connection', () => ({ loadDevConnection: mocks.load }));
vi.mock('./store', () => ({ useInbox: { getState: mocks.getState } }));

it('restores without rewriting storage, wakes the current phone and unsubscribes', async () => {
  const { connect, getState, addEventListener, remove } = mocks;
  getState.mockReturnValue({ live: { state: 'off' }, connect });
  const stop = startLifecycle();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledWith('saved', false));
  const [event, change] = addEventListener.mock.calls[0]!;
  expect(event).toBe('change');
  const wake = vi.fn();
  getState.mockReturnValue({ live: { state: 'live' }, phone: { wake } });
  change('background');
  change('active');
  expect(wake).toHaveBeenCalledOnce();
  stop();
  expect(remove).toHaveBeenCalledOnce();
  change('background');
  change('active');
  expect(wake).toHaveBeenCalledOnce();
});

it('handles a locked keychain on startup and retries on foreground', async () => {
  const { getState, load, connect, addEventListener } = mocks;
  vi.clearAllMocks();
  getState.mockReturnValue({ live: { state: 'off' }, connect });
  load.mockRejectedValueOnce(new Error('locked'));
  const stop = startLifecycle();
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  await Promise.resolve();
  const change = addEventListener.mock.calls[0]![1];
  change('background');
  change('active');
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
  stop();
});
