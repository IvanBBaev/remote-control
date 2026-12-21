import { expect, it, vi } from 'vitest';

import { deviceKeyLabel, nativeDeviceSigner } from './device-signer';

const mocks = vi.hoisted(() => ({
  keyStatus: vi.fn(),
  sign: vi.fn(),
  getOrCreate: vi.fn(),
  remove: vi.fn(),
  alert: vi.fn<(title: string, message: string, buttons: { onPress: () => void }[]) => void>(),
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => mocks }));
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert } }));

it('asks before treating a failed biometric check as key invalidation', async () => {
  mocks.sign.mockResolvedValue('!auth-failed');
  mocks.alert.mockImplementationOnce((_title, _message, buttons) => buttons[0]!.onPress());
  await expect(nativeDeviceSigner.sign(new Uint8Array(), 'Verify')).rejects.toThrow(
    'authentication failed',
  );
  expect(mocks.remove).not.toHaveBeenCalled();
  mocks.alert.mockImplementationOnce((_title, _message, buttons) => buttons[1]!.onPress());
  await expect(nativeDeviceSigner.sign(new Uint8Array(), 'Verify')).resolves.toBe('invalidated');
  await nativeDeviceSigner.remove();
  expect(mocks.remove).toHaveBeenCalledOnce();
});

it('distinguishes a missing key, cancellation and signature data', async () => {
  mocks.sign
    .mockResolvedValueOnce('!missing')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('AQI=');
  const sign = () => nativeDeviceSigner.sign(new Uint8Array(), 'Verify');
  expect(await sign()).toBe('missing');
  expect(await sign()).toBeNull();
  expect(await sign()).toEqual(new Uint8Array([1, 2]));
});

it('decodes the exported device public key', async () => {
  mocks.getOrCreate.mockResolvedValue({ publicKey: 'AQI=', secureEnclave: true, simulator: false });
  expect(await nativeDeviceSigner.publicKey()).toEqual({
    raw: new Uint8Array([1, 2]),
    secureEnclave: true,
    simulator: false,
  });
});

it('reads existing key status without creating a key', async () => {
  mocks.getOrCreate.mockClear();
  mocks.keyStatus
    .mockResolvedValueOnce('available')
    .mockResolvedValueOnce('missing')
    .mockResolvedValueOnce('simulator')
    .mockRejectedValueOnce(new Error('locked'));
  for (const label of ['Key present', 'No key', 'Simulator', 'Unavailable'])
    expect(await deviceKeyLabel()).toBe(label);
  expect(mocks.getOrCreate).not.toHaveBeenCalled();
});
it('fails explicitly without the native module', async () => {
  vi.resetModules();
  vi.doMock('expo', () => ({ requireOptionalNativeModule: () => null }));
  try {
    const { nativeDeviceSigner: absent } = await import('./device-signer');
    await expect(absent.publicKey()).rejects.toThrow('no device key module');
  } finally {
    vi.doUnmock('expo');
  }
});
