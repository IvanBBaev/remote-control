import type { RelayApi } from '@remote-control/phone-core/auth/relay-api';
import type { PhoneService } from '@remote-control/phone-core/realtime/phone';
import { router } from 'expo-router';
import { Alert, Platform } from 'react-native';
import { create } from 'zustand';

import { clearDevConnection, saveDevConnection } from '../adapters/dev-connection';
import { nativeDeviceSigner } from '../adapters/device-signer';
import { clearSharedNotificationKeys } from '../adapters/notifications';
import type { RelayConnection } from '../adapters/relay-transport';
import { clearSecureKeyStore } from '../adapters/secure-key-store';
import { systemNow } from '../adapters/system-clock';
import { fixtureInbox } from '../core/fixtures';
import { decide, type DecisionInput, expire, type Inbox } from '../core/inbox';
import { sessionsFromRealtime } from '../core/realtime-inbox';
import { failureText, sendDecision, startLivePhone } from './live';
import { keyWrites, registrations } from './pending-writes';

/** A paired computer as the settings list it. */
export interface MachineRow {
  readonly deviceId: string;
  readonly name: string;
  readonly online: boolean;
}

export type LiveStatus =
  | { readonly state: 'off' }
  | { readonly state: 'connecting' | 'signing_out' | 'cleanup_failed' }
  | { readonly state: 'live'; readonly userId: string; readonly origin: string }
  | { readonly state: 'error'; readonly message: string };

interface InboxStore extends Inbox {
  /** Sample data until the app is connected to a relay (M4-03). */
  readonly sample: boolean;
  readonly live: LiveStatus;
  readonly phone: PhoneService | undefined;
  /** The signed-in relay API while live (APNs token registration, M4-05). */
  readonly relay: RelayApi | undefined;
  readonly machines: readonly MachineRow[];
  /** The oldest app version the relay accepts, while it refuses this one (V3-C12). */
  readonly upgradeRequired: string | null;
  decide: (input: DecisionInput) => void;
  expire: () => void;
  reset: () => void;
  /** Signs in on a relay and swaps the sample agents for the live ones. */
  connect: (connection: RelayConnection, remember?: boolean) => Promise<void>;
  /** Forget this phone and revoke its session. */
  signOut: () => Promise<void>;
}

let unsubscribe: (() => void) | undefined;

export const useInbox = create<InboxStore>()((set, get) => ({
  ...fixtureInbox(systemNow()),
  sample: true,
  live: { state: 'off' },
  phone: undefined,
  relay: undefined,
  machines: [],
  upgradeRequired: null,
  decide: (input) => {
    const { phone, sessions } = get();
    if (phone === undefined) {
      set(decide(get(), input, systemNow()));
      return;
    }
    const session = sessions.find((candidate) => candidate.id === input.sessionId);
    if (!session) return;
    void sendDecision(phone, session, input).then((result) => {
      if (get().phone !== phone) return;
      if (result.ok) {
        // Sessions follow the relay; only the local history records the decision.
        set({
          history: decide({ sessions: [session], history: get().history }, input, systemNow())
            .history,
        });
      } else {
        Alert.alert(
          'Not sent',
          failureText(result),
          result.failure === 're_pair_required'
            ? [
                { text: 'Later', style: 'cancel' },
                { text: 'Open Settings', onPress: () => router.push('/settings') },
              ]
            : undefined,
        );
      }
    });
  },
  expire: () => {
    const current = get();
    // Live requests expire in the phone core, on the relay's clock.
    if (current.phone !== undefined) return;
    const next = expire(current, systemNow());
    if (next !== current) set(next);
  },
  reset: () => {
    if (get().phone === undefined) set(fixtureInbox(systemNow()));
  },
  async connect(connection, remember = true) {
    const { live, phone: previous } = get();
    if (
      live.state === 'connecting' ||
      live.state === 'signing_out' ||
      live.state === 'cleanup_failed'
    )
      return;
    unsubscribe?.();
    unsubscribe = undefined;
    previous?.disconnect();
    set({
      ...fixtureInbox(systemNow()),
      sample: true,
      phone: undefined,
      relay: undefined,
      machines: [],
      upgradeRequired: null,
      live: { state: 'connecting' },
    });
    try {
      if (previous !== undefined) await clearDevConnection();
      const { phone, relay, userId } = await startLivePhone(connection);
      if (remember) {
        try {
          await saveDevConnection(connection);
        } catch (error) {
          phone.disconnect();
          throw error;
        }
      }
      const show = (state = phone.realtime.getState()) => {
        set({
          sessions: sessionsFromRealtime(state, systemNow()),
          upgradeRequired: state.upgradeRequired,
          machines: Object.values(state.machines).map(({ deviceId, machine, name, online }) => ({
            deviceId,
            name: machine?.name ?? name,
            online,
          })),
        });
      };
      unsubscribe = phone.realtime.subscribe((state) => {
        show(state);
      });
      set({
        phone,
        relay,
        sample: false,
        history: [],
        live: { state: 'live', userId, origin: connection.origin },
      });
      show();
    } catch (error) {
      set({
        live: { state: 'error', message: error instanceof Error ? error.message : String(error) },
      });
    }
  },
  async signOut() {
    const { phone, relay, live } = get();
    if (live.state === 'connecting' || live.state === 'signing_out') return;
    unsubscribe?.();
    unsubscribe = undefined;
    phone?.disconnect();
    set({
      ...fixtureInbox(systemNow()),
      sample: true,
      phone: undefined,
      relay: undefined,
      machines: [],
      upgradeRequired: null,
      live: { state: 'signing_out' },
    });

    const writes = keyWrites.drain();
    const local = Promise.allSettled([
      (async () => clearDevConnection())(),
      (async () => {
        await writes;
        await clearSecureKeyStore();
      })(),
      (async () => {
        await writes;
        await clearSharedNotificationKeys();
      })(),
      (async () => {
        if (Platform.OS === 'ios') await nativeDeviceSigner.remove();
      })(),
    ]);
    let remoteFailed = live.state === 'error';
    if (relay !== undefined) {
      await registrations.drain();
      if (Platform.OS === 'ios') {
        try {
          await relay.clearApnsTokens();
        } catch {
          remoteFailed = true;
        }
      }
      try {
        await relay.logout();
      } catch {
        remoteFailed = true;
      }
    }
    const failed = (await local).some((result) => result.status === 'rejected');
    set({ live: { state: failed ? 'cleanup_failed' : 'off' } });
    if (remoteFailed)
      Alert.alert(
        'Relay sign-out incomplete',
        'The relay session or push registration may still be active. Revoke this phone from another signed-in device.',
      );
  },
}));
