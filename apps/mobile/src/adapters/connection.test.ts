import { expect, it, vi } from 'vitest';
import { clearDevConnection, loadDevConnection, saveDevConnection } from './dev-connection';
import { nativeSocketFactory, relayFetch, relaySocketUrl } from './relay-transport';

const storage = vi.hoisted(() => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock('expo-secure-store', () => storage);
const connection = { origin: 'https://relay.test', token: '<session>' };
it('persists only a usable saved connection and clears the same item', async () => {
  await saveDevConnection(connection);
  expect(storage.setItemAsync).toHaveBeenCalledWith(
    'rc.dev.connection',
    JSON.stringify(connection),
  );
  for (const saved of [null, '{}', '{"origin":"x"}', JSON.stringify(connection)]) {
    storage.getItemAsync.mockResolvedValueOnce(saved);
    expect(await loadDevConnection()).toEqual(
      saved === JSON.stringify(connection) ? connection : undefined,
    );
  }
  await clearDevConnection();
  expect(storage.deleteItemAsync).toHaveBeenCalledWith('rc.dev.connection');
});
it('uses explicit session headers for fetch and socket upgrade without ambient cookies', async () => {
  const request = vi.fn();
  const socket = vi.fn();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('WebSocket', socket);
  try {
    const headers = { origin: connection.origin, cookie: '__Host-rc_session=<session>' };
    await relayFetch(connection)('/session', {
      headers: { accept: 'application/json' },
      credentials: 'include',
    });
    expect(request).toHaveBeenCalledWith('https://relay.test/session', {
      headers: { ...headers, accept: 'application/json' },
      credentials: 'omit',
    });
    expect(relaySocketUrl('http://localhost:3200')).toBe('ws://localhost:3200/ws');
    nativeSocketFactory(connection)(relaySocketUrl(connection.origin));
    expect(socket).toHaveBeenCalledWith('wss://relay.test/ws', null, { headers });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('forwards socket events and send and close calls', () => {
  const send = vi.fn(),
    close = vi.fn();
  const native = { send, close } as { send: typeof send; close: typeof close } & Record<
    'onopen' | 'onmessage' | 'onclose' | 'onerror',
    (event: unknown) => void
  >;
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        return native;
      }
    },
  );
  try {
    const socket = nativeSocketFactory(connection)('wss://relay.test/ws');
    for (const name of ['onopen', 'onmessage', 'onclose', 'onerror'] as const) {
      const handle = vi.fn();
      socket[name] = handle;
      native[name]({ type: name });
      expect(handle).toHaveBeenCalledWith({ type: name });
    }
    socket.send('frame');
    socket.close(1000, 'end');
    expect(send).toHaveBeenCalledWith('frame');
    expect(close).toHaveBeenCalledWith(1000, 'end');
  } finally {
    vi.unstubAllGlobals();
  }
});
