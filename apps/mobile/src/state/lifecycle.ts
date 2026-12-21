import { AppState } from 'react-native';

import { loadDevConnection } from '../adapters/dev-connection';
import { createLifecycle } from '../core/lifecycle';
import { useInbox } from './store';

export function startLifecycle(): () => void {
  const lifecycle = createLifecycle({
    current: useInbox.getState,
    load: loadDevConnection,
    connect: (saved) => useInbox.getState().connect(saved, false),
  });
  const change = (state: string) => {
    // A locked Keychain can be unavailable until the next foreground transition.
    void lifecycle.change(state).catch(() => undefined);
  };
  const subscription = AppState.addEventListener('change', change);
  change(AppState.currentState ?? 'active');
  return () => {
    lifecycle.stop();
    subscription.remove();
  };
}
