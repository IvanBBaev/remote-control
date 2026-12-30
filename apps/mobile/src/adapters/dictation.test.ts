import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event?: unknown) => void>();
  return {
    listeners,
    start: vi.fn(),
    stop: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
    addListener: (event: string, listener: (event?: unknown) => void) => {
      listeners.set(event, listener);
      return { remove: () => listeners.delete(event) };
    },
  };
});
let native: typeof mocks | null = mocks;
vi.mock('expo', () => ({ requireOptionalNativeModule: () => native }));

async function open(typed = '', cancel = false) {
  vi.resetModules();
  const { canDictate, dictate } = await import('./dictation');
  const onText = vi.fn();
  const onEnd = vi.fn();
  const dictation = dictate(typed, onText, onEnd);
  if (cancel) dictation.cancel();
  // Let the start settle, as it would have by the time the user taps again.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { canDictate, onText, onEnd, dictation };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners.clear();
  mocks.start.mockResolvedValue('started');
  native = mocks;
});

it('adds the dictated words to the typed text until the recognizer ends', async () => {
  const { canDictate, dictation, onText, onEnd } = await open('Please');
  expect(canDictate).toBe(true);
  expect(mocks.start).toHaveBeenCalledWith('en-US');
  mocks.listeners.get('onText')?.({ text: 'run', closed: false });
  dictation.stop();
  mocks.listeners.get('onText')?.({ text: 'run the tests', closed: true });
  expect(onText.mock.calls).toEqual([['Please run'], ['Please run the tests']]);
  expect(onEnd).not.toHaveBeenCalled();
  mocks.listeners.get('onEnd')?.();
  expect(onEnd).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(mocks.listeners.size).toBe(0);
  dictation.cancel();
  expect(mocks.cancel).not.toHaveBeenCalled();
});

it('cancels without reporting anything further', async () => {
  mocks.start.mockResolvedValue('cancelled');
  mocks.cancel.mockRejectedValueOnce(new Error('gone'));
  const { onEnd } = await open('', true);
  expect(mocks.cancel).toHaveBeenCalledOnce();
  expect(mocks.listeners.size).toBe(0);
  expect(onEnd).not.toHaveBeenCalled();
});

it.each([
  ['denied', 'Settings'],
  ['unavailable', 'not available'],
])('explains a %s start', async (outcome, message) => {
  mocks.start.mockResolvedValue(outcome);
  const { onEnd } = await open();
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledOnce());
  expect(onEnd).toHaveBeenCalledWith(expect.stringContaining(message));
});

it('ends quietly when stopped before listening began', async () => {
  mocks.start.mockResolvedValue('cancelled');
  const { onEnd } = await open();
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledExactlyOnceWith(undefined));
});

it('ends when the module fails', async () => {
  mocks.start.mockRejectedValueOnce(new Error('boom'));
  const failed = await open();
  await vi.waitFor(() =>
    expect(failed.onEnd).toHaveBeenCalledExactlyOnceWith('Dictation could not start.'),
  );
  mocks.stop.mockRejectedValueOnce(new Error('boom'));
  const stuck = await open();
  stuck.dictation.stop();
  await vi.waitFor(() => expect(stuck.onEnd).toHaveBeenCalledOnce());
});

it('is unavailable in a build without the module', async () => {
  native = null;
  const { canDictate, dictation, onEnd } = await open();
  expect(canDictate).toBe(false);
  dictation.stop();
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledOnce());
  const other = await open('', true);
  expect(other.onEnd).not.toHaveBeenCalled();
});
