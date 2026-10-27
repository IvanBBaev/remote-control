import type { Clock } from '@remote-control/protocol';

export interface AccountQuotaLimits {
  /** Envelope text bytes one account may route per fixed 24 h window. */
  readonly bytesPerDay: number;
  /** Live `cls: request` envelopes one machine may have at one phone since the user last acted. */
  readonly pendingPerMachine: number;
  /** `cls: command` envelopes one account may send per hour (the relay cannot see `startSession`). */
  readonly commandsPerHour: number;
  /** Web Pushes one account may trigger per hour. */
  readonly pushPerHour: number;
}

export const DEFAULT_ACCOUNT_QUOTAS: AccountQuotaLimits = {
  bytesPerDay: 256 * 1024 * 1024,
  pendingPerMachine: 100,
  commandsPerHour: 600,
  pushPerHour: 120,
};

export type QuotaName = 'bytes' | 'pending' | 'commands' | 'push';

/** `first` is true for the first refusal of a window, so callers audit once, not per frame. */
export type QuotaVerdict = { readonly ok: true } | { readonly ok: false; readonly first: boolean };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** A request without `expiresAt` stops counting as pending after this long. */
const PENDING_FALLBACK_MS = 5 * 60 * 1000;
const PRUNE_THRESHOLD = 10_000;

interface Window {
  used: number;
  resetAt: number;
  denied: boolean;
}

/**
 * Per-account abuse bounds (P-5, 03 §4.4): in-memory fixed windows, so with R replicas an
 * account gets at most R times each limit (ADR 0016). Everything is keyed by ids and sees
 * sizes and counts only — never a payload (I1, I3).
 */
export class AccountQuotas {
  readonly #windows = new Map<string, Window>();
  /** machine device id → recipient → request envelope id → instant it stops counting. */
  readonly #pending = new Map<string, Map<string | null, Map<string, number>>>();

  constructor(
    private readonly clock: Clock,
    readonly limits: AccountQuotaLimits = DEFAULT_ACCOUNT_QUOTAS,
  ) {}

  /** Charges `bytes` of routed traffic to the account. */
  bytes(userId: string, bytes: number): QuotaVerdict {
    return this.#charge(`bytes:${userId}`, bytes, this.limits.bytesPerDay, DAY_MS);
  }

  command(userId: string): QuotaVerdict {
    return this.#charge(`commands:${userId}`, 1, this.limits.commandsPerHour, HOUR_MS);
  }

  push(userId: string): QuotaVerdict {
    return this.#charge(`push:${userId}`, 1, this.limits.pushPerHour, HOUR_MS);
  }

  /**
   * Registers a request of `machineId` for `to`; refuses when too many are open there. Each
   * phone gets its own sealed copy, so copies count per phone and not together.
   */
  requestOpened(
    machineId: string,
    to: string | null,
    envelopeId: string,
    expiresAt: number | null,
  ): QuotaVerdict {
    const now = this.clock.now();
    const phones = this.#pending.get(machineId) ?? new Map<string | null, Map<string, number>>();
    this.#pending.set(machineId, phones);
    const open = phones.get(to) ?? new Map<string, number>();
    phones.set(to, open);
    for (const [id, until] of open) if (until <= now) open.delete(id);
    if (!open.has(envelopeId) && open.size >= this.limits.pendingPerMachine) {
      const key = `pending:${machineId}`;
      const first =
        this.#windows.get(key)?.resetAt === undefined || now >= this.#windows.get(key)!.resetAt;
      if (first) this.#windows.set(key, { used: 0, resetAt: now + HOUR_MS, denied: true });
      return { ok: false, first };
    }
    open.set(envelopeId, expiresAt ?? now + PENDING_FALLBACK_MS);
    return { ok: true };
  }

  /**
   * The user sent `machineId` a command. What it answers is sealed (I1), so the relay cannot
   * match it to a request; a user who acts is no longer being flooded, and the count restarts.
   */
  userActed(machineId: string): void {
    this.#pending.delete(machineId);
  }

  #charge(key: string, amount: number, max: number, windowMs: number): QuotaVerdict {
    const now = this.clock.now();
    if (this.#windows.size > PRUNE_THRESHOLD) this.#prune(now);
    let window = this.#windows.get(key);
    if (window === undefined || now >= window.resetAt) {
      window = { used: 0, resetAt: now + windowMs, denied: false };
      this.#windows.set(key, window);
    }
    if (window.used + amount > max) {
      const first = !window.denied;
      window.denied = true;
      return { ok: false, first };
    }
    window.used += amount;
    return { ok: true };
  }

  #prune(now: number): void {
    for (const [key, window] of this.#windows) if (now >= window.resetAt) this.#windows.delete(key);
  }
}
