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

it('restores a bound identity and replaces pairings by device id', async () => {
  const data = new Map<string, string>();
  storage.getItemAsync.mockImplementation((key: string) => Promise.resolve(data.get(key) ?? null));
  storage.setItemAsync.mockImplementation((key: string, value: string) => {
    data.set(key, value);
    return Promise.resolve();
  });
  const random = { bytes: vi.fn((size: number) => new Uint8Array(size)) };
  const keys = createSecureKeyStore(random);
  const initial = await keys.identity();
  expect(initial.deviceId).toBeNull();
  await keys.setDeviceId('phone');
  const restored = createSecureKeyStore(random);
  expect((await restored.identity()).deviceId).toBe('phone');
  expect(random.bytes).toHaveBeenCalledOnce();
  const machine = {
    deviceId: 'mac',
    publicKey: new Uint8Array([1, 2]),
    pairedAt: 10,
    name: 'Laptop',
  };
  await keys.saveMachine(machine);
  await keys.saveMachine({ ...machine, deviceId: 'pc' });
  await keys.saveMachine({ ...machine, name: 'New' });
  await restored.removeMachine('pc');
  expect(await restored.machines()).toEqual([{ ...machine, name: 'New' }]);
  data.clear();
  await expect(restored.setDeviceId('phone')).rejects.toThrow('missing');
  await createSecureKeyStore(random).setDeviceId('second');
  expect(random.bytes).toHaveBeenCalledTimes(2);
});

it('finishes a clean reset when both items are deleted', async () => {
  await expect(clearSecureKeyStore()).resolves.toBeUndefined();
});
