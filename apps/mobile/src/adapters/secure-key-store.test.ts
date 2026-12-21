import { expect, it, vi } from 'vitest';
import { clearSecureKeyStore, createSecureKeyStore } from './secure-key-store';

const storage = vi.hoisted(() => ({
  getItemAsync: vi.fn().mockResolvedValue(null),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn<(key: string) => Promise<void>>(),
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
}));
vi.mock('expo-secure-store', () => storage);

it('drains native writes, tries both deletes on failure and refuses delayed pairing writes', async () => {
  const keys = createSecureKeyStore({ bytes: (n) => new Uint8Array(n) });
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  storage.setItemAsync.mockImplementationOnce(() => {
    started.resolve();
    return gate.promise;
  });
  storage.deleteItemAsync.mockRejectedValueOnce(new Error());
  const write = keys.removeMachine('old');
  await started.promise;
  const clear = clearSecureKeyStore();
  await Promise.resolve();
  expect(storage.deleteItemAsync).not.toHaveBeenCalled();
  gate.resolve();
  await write;
  await expect(clear).rejects.toThrow('Could not clear');
  expect(storage.deleteItemAsync.mock.calls.map((args) => args[0])).toEqual([
    'rc.identity',
    'rc.machines',
  ]);
  await expect(keys.removeMachine('old')).rejects.toThrow('Signed out');
  expect(storage.setItemAsync).toHaveBeenCalledOnce();
});
