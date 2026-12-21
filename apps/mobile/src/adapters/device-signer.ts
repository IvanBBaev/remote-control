import { fromBase64, toBase64 } from '@remote-control/phone-core/realtime/envelope';
import { requireOptionalNativeModule } from 'expo';
import { Alert } from 'react-native';

import type { DeviceSigner } from '../core/authorize';

/** The `DeviceKey` Expo module in `modules/device-key` (Swift, Secure Enclave). */
interface DeviceKeyModule {
  getOrCreate(): Promise<{ publicKey: string; secureEnclave: boolean }>;
  sign(message: string, reason: string): Promise<string | null>;
  remove(): Promise<void>;
}

const native = requireOptionalNativeModule<DeviceKeyModule>('DeviceKey');

function module(): DeviceKeyModule {
  if (native === null) throw new Error('This build has no device key module.');
  return native;
}

// A failed biometric attempt and a changed enrollment can both return errSecAuthFailed.
// Only the user can authorize discarding a key that may still work.
function confirmReset(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Could not verify your identity',
      'Try again if verification failed. If you changed Face ID or Touch ID, reset the signing key and pair this phone again with each computer.',
      [
        { text: 'Keep key', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Reset key', style: 'destructive', onPress: () => resolve(true) },
      ],
    );
  });
}

/** The device signing key behind Face ID / Touch ID (ADR 0017, M4-04). */
export const nativeDeviceSigner: DeviceSigner = {
  async publicKey() {
    return fromBase64((await module().getOrCreate()).publicKey);
  },
  async sign(message, reason) {
    const signature = await module().sign(toBase64(message), reason);
    if (signature === '!missing') return 'missing';
    if (signature === '!auth-failed') {
      if (await confirmReset()) return 'invalidated';
      throw new Error('Device authentication failed');
    }
    return signature === null ? null : fromBase64(signature);
  },
  remove: () => module().remove(),
};
