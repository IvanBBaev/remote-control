import type { InstructMessage, StartMessage } from '@remote-control/protocol';

import type { PairedMachine } from '../pairing/key-store.js';
import type { Timer, TimerHandle } from '../ports/timer.js';
import type {
  CommandView,
  DiffView,
  MachineView,
  RealtimeState,
  RealtimeStore,
  RequestUpdate,
} from './realtime-store.js';

const VIEW_RETENTION_MS = 60 * 60 * 1000;

/** Changes to single entries of the store; a change to an entry that is gone does nothing. */
export interface ViewUpdates {
  readonly update: (change: (state: RealtimeState) => Partial<RealtimeState>) => void;
  readonly updateMachine: (deviceId: string, change: Partial<MachineView>) => void;
  /** A change that ends the request also starts its retention. */
  readonly updateRequest: (requestId: string, change: RequestUpdate) => void;
  readonly updateCommand: (requestId: string, change: Partial<CommandView>) => void;
  /** Changes the diff under `key` only while it still belongs to `requestId`. */
  readonly updateDiff: (key: string, requestId: string, change: Partial<DiffView>) => void;
  /** Drops the ended requests and diffs past their retention, now and as each one expires. */
  readonly startPruning: () => void;
  readonly stopPruning: () => void;
}

export function createViewUpdates(store: RealtimeStore, timer: Timer): ViewUpdates {
  let pruning = false;
  // One timer for the next expiry, including while the socket is idle.
  let pruneTimer: TimerHandle | undefined;

  const update: ViewUpdates['update'] = (change) => {
    store.setState(change);
  };

  function pruneViews(): void {
    pruneTimer = undefined;
    const now = timer.now();
    let next = Infinity;
    const keep = ([, view]: [string, { readonly retainUntil?: number }]) => {
      if (view.retainUntil === undefined) return true;
      if (view.retainUntil <= now) return false;
      next = Math.min(next, view.retainUntil);
      return true;
    };
    update((state) => ({
      requests: Object.fromEntries(Object.entries(state.requests).filter(keep)),
      diffs: Object.fromEntries(Object.entries(state.diffs).filter(keep)),
    }));
    if (pruning && Number.isFinite(next)) pruneTimer = timer.after(next - now, pruneViews);
  }

  function retention(): { retainUntil: number } {
    if (pruning) pruneTimer ??= timer.after(VIEW_RETENTION_MS, pruneViews);
    return { retainUntil: timer.now() + VIEW_RETENTION_MS };
  }

  return {
    update,
    updateMachine(deviceId, change) {
      update((state) => {
        const current = state.machines[deviceId];
        if (current === undefined) return {};
        return { machines: { ...state.machines, [deviceId]: { ...current, ...change } } };
      });
    },
    updateRequest(requestId, change) {
      update((state) => {
        const current = state.requests[requestId];
        if (current === undefined) return {};
        const end = change.status === 'resolved' || change.status === 'expired';
        return {
          requests: {
            ...state.requests,
            [requestId]: { ...current, ...change, ...(end && retention()) },
          },
        };
      });
    },
    updateCommand(requestId, change) {
      update((state) => {
        const current = state.commands[requestId];
        if (current === undefined) return {};
        return { commands: { ...state.commands, [requestId]: { ...current, ...change } } };
      });
    },
    updateDiff(key, requestId, change) {
      update((state) => {
        const current = state.diffs[key];
        if (current?.requestId !== requestId) return {};
        return { diffs: { ...state.diffs, [key]: { ...current, ...change, ...retention() } } };
      });
    },
    startPruning() {
      pruning = true;
      pruneTimer?.cancel();
      pruneViews();
    },
    stopPruning() {
      pruning = false;
      pruneTimer?.cancel();
      pruneTimer = undefined;
    },
  };
}

/** What the store shows for a command this phone just sent, before the agent answers. */
export function commandView(
  machineId: string,
  message: StartMessage | InstructMessage,
): CommandView {
  return message.t === 'start'
    ? {
        machineId,
        kind: 'start',
        target: message.start.repositoryId,
        text: message.start.prompt,
      }
    : {
        machineId,
        kind: 'instruct',
        target: message.instruction.sessionId,
        text: message.instruction.text,
      };
}

/** A paired machine that has not answered on this connection yet. */
export function newMachineView({ deviceId, name }: PairedMachine): MachineView {
  return {
    deviceId,
    name,
    online: false,
    lastSeen: null,
    session: 'none',
    machine: null,
    sessions: [],
    history: null,
    repositories: [],
  };
}
