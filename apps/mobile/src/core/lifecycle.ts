interface ConnectionState {
  readonly live: {
    readonly state: 'off' | 'signing_out' | 'cleanup_failed' | 'connecting' | 'live' | 'error';
  };
  readonly phone: { wake(): void } | undefined;
}

interface LifecycleOptions<T> {
  readonly current: () => ConnectionState;
  readonly load: () => Promise<T | undefined>;
  readonly connect: (saved: T) => Promise<void>;
}

/** Restore at launch and check the socket on each return to the foreground (D23). */
export function createLifecycle<T>({ current, load, connect }: LifecycleOptions<T>) {
  let active = false;
  let stopped = false;
  let restoring = false;

  async function change(state: string): Promise<void> {
    if (stopped) return;
    if (state !== 'active') {
      active = false;
      return;
    }
    if (active) return;
    active = true;
    const { live, phone } = current();
    if (
      live.state === 'connecting' ||
      live.state === 'signing_out' ||
      live.state === 'cleanup_failed'
    )
      return;
    if (live.state === 'live' && phone !== undefined) {
      phone.wake();
      return;
    }
    if (restoring) return;
    restoring = true;
    try {
      const saved = await load();
      // A manual connection or disconnect replaces the live status while storage is pending.
      if (saved !== undefined && active && !stopped && current().live === live) {
        await connect(saved);
      }
    } finally {
      restoring = false;
    }
  }

  return {
    change,
    stop: () => {
      stopped = true;
    },
  };
}
