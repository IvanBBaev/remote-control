import { expect, it, vi } from 'vitest';
import {
  NOTIFICATION_CATEGORIES,
  ALLOW_ACTION,
  PENDING_CATEGORY,
  REVIEW_CATEGORY,
  REPLY_ACTION,
  NOTICE_CATEGORY,
} from '../core/notifications';
import {
  installNotificationHandler,
  registerNotificationCategories,
  apnsDeviceToken,
  onNotificationIntent,
  saveSharedNotificationKeys,
  clearSharedNotificationKeys,
} from './notifications';

const api = vi.hoisted(() => ({
  os: { OS: 'ios' },
  setNotificationHandler: vi.fn<(handler: { handleNotification(): Promise<unknown> }) => void>(),
  setNotificationCategoryAsync: vi.fn(),
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  getDevicePushTokenAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getLastNotificationResponse: vi.fn(),
  clearLastNotificationResponse: vi.fn(),
  addNotificationResponseReceivedListener:
    vi.fn<(listener: (response: unknown) => void) => unknown>(),
}));
vi.mock('expo-secure-store', () => api);
vi.mock('expo-notifications', () => api);
vi.mock('react-native', () => ({ Platform: api.os }));

it('enables foreground banners, registers categories and removes shared keys from the same group', async () => {
  installNotificationHandler();
  expect(await api.setNotificationHandler.mock.calls[0]![0].handleNotification()).toMatchObject({
    shouldShowBanner: true,
    shouldSetBadge: false,
  });
  await registerNotificationCategories();
  for (const category of NOTIFICATION_CATEGORIES)
    expect(api.setNotificationCategoryAsync).toHaveBeenCalledWith(
      category.identifier,
      category.actions,
    );
  await saveSharedNotificationKeys([]);
  await clearSharedNotificationKeys();
  const options = expect.objectContaining({
    keychainService: 'rc.push',
    accessGroup: expect.any(String) as unknown,
  }) as unknown;
  expect(api.setItemAsync).toHaveBeenCalledWith('rc.push.keys', '[]', options);
  expect(api.deleteItemAsync).toHaveBeenCalledWith('rc.push.keys', options);
});
it('requests permission only on iOS when needed and normalizes native tokens', async () => {
  api.os.OS = 'android';
  expect(await apnsDeviceToken()).toBeUndefined();
  expect(api.getPermissionsAsync).not.toHaveBeenCalled();
  api.os.OS = 'ios';
  api.getPermissionsAsync.mockResolvedValue({ granted: false });
  api.requestPermissionsAsync
    .mockResolvedValueOnce({ granted: false })
    .mockResolvedValueOnce({ granted: true });
  expect(await apnsDeviceToken()).toBeUndefined();
  api.getDevicePushTokenAsync
    .mockResolvedValueOnce({ data: 'ABC' })
    .mockResolvedValueOnce({ data: null });
  expect(await apnsDeviceToken()).toBe('abc');
  api.getPermissionsAsync.mockResolvedValue({ granted: true });
  expect(await apnsDeviceToken()).toBeUndefined();
  expect(api.requestPermissionsAsync).toHaveBeenCalledTimes(2);
});
it('consumes launch and subsequent remote actions and ignores malformed or local triggers', () => {
  const response = (trigger: unknown, categoryIdentifier = PENDING_CATEGORY) => ({
    notification: { request: { trigger, content: { categoryIdentifier } } },
    actionIdentifier: ALLOW_ACTION,
  });
  const remote = { type: 'push', payload: { rc: { rid: 'e' }, body: { request: 'r' } } };
  const valid = response(remote);
  const listener = vi.fn();
  const remove = vi.fn();
  api.addNotificationResponseReceivedListener.mockReturnValue({ remove });
  for (const launch of [null, response(null), valid]) {
    api.getLastNotificationResponse.mockReturnValueOnce(launch);
    const stop = onNotificationIntent(listener);
    stop();
  }
  expect(listener).toHaveBeenCalledExactlyOnceWith({ action: 'allow', requestId: 'r' });
  expect(remove).toHaveBeenCalledTimes(3);
  const receive = api.addNotificationResponseReceivedListener.mock.calls[2]![0];
  for (const trigger of [null, 'bad', { type: 'local' }]) receive(response(trigger));
  receive(response(remote, REVIEW_CATEGORY));
  receive(response(remote, NOTICE_CATEGORY));
  receive({ ...response(remote, REVIEW_CATEGORY), actionIdentifier: REPLY_ACTION, userText: 'no' });
  receive(valid);
  expect(listener).toHaveBeenCalledTimes(2);
  receive({ ...response(remote, NOTICE_CATEGORY), actionIdentifier: REPLY_ACTION, userText: 'ok' });
  expect(listener).toHaveBeenLastCalledWith({ action: 'reply', requestId: 'r', text: 'ok' });
  expect(api.clearLastNotificationResponse).toHaveBeenCalledTimes(10);
});
