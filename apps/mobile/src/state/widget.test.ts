import { expect, it, vi } from 'vitest';
import { startPendingLinkWatch } from './pending-link';
import { startWidgetSync } from './widget-sync';
import { PENDING_LINK_KEY, SNAPSHOT_KEY } from '../core/widget-snapshot';

const m = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
  widgets: vi.fn(),
  controls: vi.fn(),
  openURL: vi.fn(),
  change: vi.fn<(_: string, listener: (state: string) => void) => unknown>(),
  subscribe:
    vi.fn<(listener: (state: { sample: boolean; sessions: never[] }) => void) => unknown>(),
}));
vi.mock('@bacons/apple-targets', () => ({
  ExtensionStorage: class {
    get = m.get;
    set = m.set;
    remove = m.remove;
    static reloadWidget = m.widgets;
    static reloadControls = m.controls;
  },
}));
vi.mock('react-native', () => ({
  Linking: { openURL: m.openURL },
  AppState: { addEventListener: m.change },
}));
vi.mock('./store', () => ({
  useInbox: { getState: () => ({ sample: true, sessions: [] }), subscribe: m.subscribe },
}));

it('publishes only changed snapshots to both widget surfaces', () => {
  const stop = vi.fn();
  m.subscribe.mockReturnValue(stop);
  const unsubscribe = startWidgetSync();
  const sync = m.subscribe.mock.calls[0]![0];
  sync({ sample: true, sessions: [] });
  expect(m.set).toHaveBeenCalledExactlyOnceWith(SNAPSHOT_KEY, expect.any(String));
  sync({ sample: false, sessions: [] });
  expect(m.widgets).toHaveBeenCalledTimes(2);
  expect(m.controls).toHaveBeenCalledTimes(2);
  unsubscribe();
  expect(stop).toHaveBeenCalledOnce();
});
it('retries late control links on foreground and cancels polling on teardown', () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  try {
    const remove = vi.fn();
    m.change.mockReturnValue({ remove });
    m.get.mockReturnValue(null);
    const stop = startPendingLinkWatch();
    const change = m.change.mock.calls[0]![1];
    vi.runAllTimers();
    change('background');
    change('active');
    vi.advanceTimersByTime(0);
    const url = 'remotecontrol://session/test';
    m.get.mockReturnValueOnce(JSON.stringify({ url, at: 3000 }));
    vi.advanceTimersByTime(300);
    expect(m.openURL).toHaveBeenCalledExactlyOnceWith(url);
    expect(m.remove).toHaveBeenCalledWith(PENDING_LINK_KEY);
    change('active');
    stop();
    expect(remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
