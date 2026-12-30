import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useStore } from 'zustand';

import { isSignedIn } from './auth/auth-store.js';
import type { AuthState, AuthStore } from './auth/auth-store.js';
import type { RelayApi } from './auth/relay-api.js';
import type { NotificationPermissionState, OnboardingState } from './onboarding.js';
import type { MediaQuery } from './ports/media-query.js';
import type { QrScanner } from './pairing/qr-scanner.js';
import type { PushRegistration } from './push/push-subscription.js';
import type { NavigationSource } from './push/navigation.js';
import { bindLifecycle } from './realtime/realtime-client.js';
import type { PhoneService } from './realtime/phone.js';
import type { RealtimeState } from './realtime/realtime-store.js';

/** Side effects the onboarding screens trigger; injected so tests stay in jsdom. */
export interface PlatformActions {
  /** Reads the current browser setting without requesting permission. */
  readonly readNotificationPermission?: () => NotificationPermissionState;
  /** Must run inside the tap handler: iOS grants permission only to a user gesture. */
  readonly requestNotificationPermission: () => Promise<NotificationPermissionState>;
  /** Subscribes to Web Push and stores the subscription on the relay (M0-21). */
  readonly registerPush?: () => Promise<PushRegistration>;
  /** The home-screen badge: the number of pending requests (05 Rec-2). */
  readonly setBadge?: (count: number) => void;
  /** Where the service worker posts `navigate` after a notification tap. */
  readonly serviceWorker?: NavigationSource;
  /** Loads the app again, for a version the relay refuses with no update waiting. */
  readonly reload?: () => void;
  readonly watchUpdates?: (offer: (reload: () => void) => void) => () => void;
  /** Reads the pairing QR with the camera (M2-04); missing without a camera API. */
  readonly qrScanner?: QrScanner;
  /** Remembers "Continue in the browser" across reloads. */
  readonly rememberInstallSkip?: () => void;
  /** Wide screens get the two-pane layout (M2-05); missing means narrow. */
  readonly wideLayout?: MediaQuery;
  /** The relay's origin for `remotectl login --relay` (RV-UX-03); the relay serves the PWA. */
  readonly relayOrigin?: string;
  /** Puts text on the clipboard; missing without the Clipboard API (no secure context). */
  readonly copyText?: (text: string) => Promise<void>;
}

export interface AppStateValue {
  readonly state: OnboardingState;
  readonly pushFailed: boolean;
  readonly auth: AuthStore;
  readonly relay: RelayApi;
  readonly phone: PhoneService;
  readonly platform: PlatformActions;
  readonly skipInstall: () => void;
  readonly requestNotifications: () => Promise<void>;
}

const AppStateContext = createContext<AppStateValue | undefined>(undefined);

export interface AppStateProviderProps {
  /** Everything but `signedIn`, which the auth store owns. */
  readonly initialState: Omit<OnboardingState, 'signedIn'>;
  readonly platform: PlatformActions;
  readonly auth: AuthStore;
  readonly relay: RelayApi;
  readonly phone: PhoneService;
  readonly children: ReactNode;
}

const signedInUser = (state: AuthState): string | null =>
  state.status === 'signed-in' ? state.userId : null;
const hasMachines = (state: RealtimeState): boolean | undefined =>
  state.machinesLoaded ? Object.keys(state.machines).length > 0 : undefined;
const isRevoked = (state: RealtimeState): boolean => state.revoked !== null;

/**
 * Holds the onboarding state for the screens. `signedIn` comes from the auth store
 * (M0-19); `paired` is the key store's count at start-up, then the realtime store's
 * machines (M0-20). The phone is connected exactly while a user is signed in.
 */
export function AppStateProvider({
  initialState,
  platform,
  auth,
  relay,
  phone,
  children,
}: AppStateProviderProps) {
  const [installSkipped, setInstallSkipped] = useState(initialState.installSkipped);
  // A new reading triggers a subscription check even if permission is still granted.
  const [notification, setNotification] = useState({
    notificationPermission: initialState.notificationPermission,
  });
  const [pushFailed, setPushFailed] = useState(false);
  const signedIn = useStore(auth, isSignedIn);
  const userId = useStore(auth, signedInUser);
  const machines = useStore(phone.realtime, hasMachines);
  const revoked = useStore(phone.realtime, isRevoked);
  useEffect(() => {
    const read = platform.readNotificationPermission;
    if (!read) return;
    return bindLifecycle(
      {
        wake() {
          if (document.visibilityState === 'visible') {
            setNotification({ notificationPermission: read() });
          }
        },
      },
      { window, document },
    );
  }, [platform]);
  useEffect(() => {
    // The relay revoked this phone or deleted the account (M1-10): its session is gone.
    if (revoked)
      auth
        .getState()
        .signOut()
        .catch(() => undefined);
  }, [auth, revoked]);
  useEffect(() => {
    const worker = platform.serviceWorker;
    if (!worker || userId === null) return;
    const onMessage = ({ data }: MessageEvent<unknown>) => {
      if (
        typeof data !== 'object' ||
        data === null ||
        !('t' in data) ||
        data.t !== 'push_registration' ||
        !('result' in data)
      )
        return;
      if (data.result === 'registered' || data.result === 'failed') {
        setPushFailed(data.result === 'failed');
      }
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, [platform, userId]);
  useEffect(() => {
    if (userId === null) {
      setPushFailed(false);
      phone.disconnect();
      return;
    }
    // A failure (e.g. offline) is retried when the app wakes up; see `PhoneService.wake`.
    // Push needs the bound phone (the relay answers `no_phone` before), so it follows.
    let active = true;
    phone
      .connect(userId)
      .then(async () => {
        if (!active || notification.notificationPermission !== 'granted' || !platform.registerPush)
          return;
        const result = await platform.registerPush().catch(() => 'failed');
        if (active) setPushFailed(result === 'failed');
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [phone, userId, notification, platform]);
  const state = useMemo(
    () => ({
      ...initialState,
      ...notification,
      installSkipped,
      signedIn,
      paired: machines ?? initialState.paired,
    }),
    [initialState, notification, installSkipped, signedIn, machines],
  );
  const skipInstall = useCallback(() => {
    platform.rememberInstallSkip?.();
    setInstallSkipped(true);
  }, [platform]);
  const requestNotifications = useCallback(async () => {
    const notificationPermission = await platform.requestNotificationPermission();
    setNotification({ notificationPermission });
  }, [platform]);
  const value = useMemo(
    () => ({ state, pushFailed, auth, relay, phone, platform, skipInstall, requestNotifications }),
    [state, pushFailed, auth, relay, phone, platform, skipInstall, requestNotifications],
  );
  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext);
  if (value === undefined) throw new Error('useAppState() outside <AppStateProvider>');
  return value;
}

/** A slice of the auth store; re-renders only when the slice changes. */
export function useAuth<T>(selector: (state: AuthState) => T): T {
  return useStore(useAppState().auth, selector);
}
