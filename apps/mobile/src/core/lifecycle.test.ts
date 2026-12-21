import { expect, it, vi } from 'vitest';

import { createLifecycle } from './lifecycle';

function setup() {
  const phone = { wake: vi.fn() };
  const state = {
    live: { state: 'off' } as { state: 'off' | 'connecting' | 'live' | 'error' },
    phone: undefined as typeof phone | undefined,
  };
  const load = vi.fn<() => Promise<string | undefined>>().mockResolvedValue('saved');
  const connect = vi.fn(async (_saved: string) => {});
  const lifecycle = createLifecycle({ current: () => state, load, connect });
  return { ...lifecycle, state, phone, load, connect };
}

it('wakes on background→active', async () => {
  const t = setup();
  t.state.live = { state: 'live' };
  t.state.phone = t.phone;
  await t.change('background');
  expect(t.phone.wake).not.toHaveBeenCalled();
  await t.change('active');
  await t.change('active');
  expect(t.phone.wake).toHaveBeenCalledTimes(1);
  expect(t.load).not.toHaveBeenCalled();
});

it('reconnects when live state is error', async () => {
  const t = setup();
  await t.change('active');
  t.state.live = { state: 'error' };
  await t.change('inactive');
  await t.change('active');
  expect(t.connect.mock.calls).toEqual([['saved'], ['saved']]);
});

it('skips an in-flight connection and leaves an unconfigured phone alone', async () => {
  const t = setup();
  t.state.live = { state: 'connecting' };
  await t.change('active');
  expect(t.load).not.toHaveBeenCalled();
  await t.change('background');
  t.state.live = { state: 'live' };
  t.load.mockResolvedValue(undefined);
  await t.change('active');
  expect(t.load).toHaveBeenCalledOnce();
  expect(t.connect).not.toHaveBeenCalled();
});

it('shares a pending storage read across quick foreground transitions', async () => {
  const t = setup();
  await Promise.all([t.change('active'), t.change('inactive'), t.change('active')]);
  expect(t.load).toHaveBeenCalledOnce();
  expect(t.connect).toHaveBeenCalledOnce();
});

it.each(['background', 'manual', 'stop'])(
  'discards a stale saved connection after %s',
  async (reason) => {
    const t = setup();
    const pending = t.change('active');
    if (reason === 'background') await t.change('background');
    if (reason === 'manual') t.state.live = { state: 'connecting' };
    if (reason === 'stop') {
      t.stop();
      await t.change('active');
    }
    await pending;
    expect(t.connect).not.toHaveBeenCalled();
  },
);

it('can retry a failed storage read on the next foreground event', async () => {
  const t = setup();
  t.load.mockRejectedValueOnce(new Error('locked'));
  await expect(t.change('active')).rejects.toThrow('locked');
  await t.change('background');
  await t.change('active');
  expect(t.connect).toHaveBeenCalledWith('saved');
});
