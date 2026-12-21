// Drain writes already in progress before removing keys and relay registrations.
function pendingWrites() {
  const pending = new Set<Promise<void>>();
  return {
    async track(write: Promise<void>): Promise<void> {
      pending.add(write);
      try {
        await write;
      } finally {
        pending.delete(write);
      }
    },
    async drain(): Promise<void> {
      await Promise.allSettled([...pending]);
    },
  };
}
export const keyWrites = pendingWrites();
export const registrations = pendingWrites();
