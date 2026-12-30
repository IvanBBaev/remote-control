import { applyFeedEvent } from '@remote-control/protocol';
import type { AgentMessage, CanonicalDecision } from '@remote-control/protocol';

import type { Timer } from '../ports/timer.js';
import { diffKey } from './realtime-store.js';
import type { ViewUpdates } from './view-updates.js';

/** The outcome an accepted decision of this kind ends its request with. */
const ACCEPTED_OUTCOME: Partial<Record<CanonicalDecision['kind'], 'allow' | 'deny' | 'answer'>> = {
  allow: 'allow',
  always: 'allow',
  deny: 'deny',
  answer: 'answer',
};

/** One handler per message kind: a kind added to the protocol fails the build until it has one. */
export type AgentMessageHandlers = {
  readonly [T in AgentMessage['t']]: (
    machineId: string,
    message: Extract<AgentMessage, { t: T }>,
  ) => void;
};

export interface MessageContext {
  readonly timer: Pick<Timer, 'now'>;
  readonly views: ViewUpdates;
  /** The agent answered the request: forgets what this phone queued and returns what it decided. */
  readonly settle: (requestId: string) => CanonicalDecision['kind'] | undefined;
}

/** How each decrypted agent message changes the store. */
export function createMessageHandlers(context: MessageContext): AgentMessageHandlers {
  const { timer, settle } = context;
  const { update, updateMachine, updateRequest, updateCommand, updateDiff } = context.views;

  return {
    request(machineId, { request, ttlMs }) {
      const deadline = timer.now() + ttlMs;
      update((state) => ({
        requests: {
          ...state.requests,
          [request.id]: { machineId, request, deadline, status: 'pending' },
        },
      }));
    },
    question(machineId, { question, ttlMs }) {
      const deadline = timer.now() + ttlMs;
      update((state) => ({
        requests: {
          ...state.requests,
          [question.id]: {
            machineId,
            kind: 'question',
            request: question,
            deadline,
            status: 'pending',
          },
        },
      }));
    },
    snapshot(machineId, message) {
      const pending = new Set(message.pending);
      update((state) => ({
        machines: {
          ...state.machines,
          [machineId]: {
            ...state.machines[machineId]!,
            name: message.machine.name,
            machine: message.machine,
            sessions: message.sessions,
            repositories: message.repositories ?? [],
            devices: message.devices ?? [],
            hooksInstalled: message.hooksInstalled,
          },
        },
        // Anything this machine no longer has pending is gone from the agent (D4).
        requests: Object.fromEntries(
          Object.entries(state.requests).filter(
            ([id, view]) =>
              view.machineId !== machineId || view.status !== 'pending' || pending.has(id),
          ),
        ),
      }));
    },
    event(machineId, message) {
      update((state) => {
        const machine = state.machines[machineId];
        const session = machine?.sessions.find((s) => s.id === message.sessionId);
        // A snapshot built after this event already holds it (M1-05).
        if (session === undefined || message.seq <= (session.feedSeq ?? 0)) return {};
        const next = { ...applyFeedEvent(session, message.event), feedSeq: message.seq };
        return {
          machines: {
            ...state.machines,
            [machineId]: {
              ...machine!,
              sessions: machine!.sessions.map((s) => (s === session ? next : s)),
            },
          },
        };
      });
    },
    history(machineId, message) {
      updateMachine(machineId, { history: message.projects });
    },
    resolved(_machineId, { requestId, outcome }) {
      settle(requestId);
      updateRequest(requestId, { status: 'resolved', outcome });
    },
    expired(_machineId, { requestId }) {
      settle(requestId);
      updateRequest(requestId, { status: 'expired' });
    },
    decision_result(_machineId, message) {
      const kind = settle(message.requestId);
      // `resolved` goes to the other phones only (03 §6): the winner learns its own
      // outcome from the acceptance. "Reply in terminal" keeps its own released state.
      const outcome = message.result === 'accepted' ? kind && ACCEPTED_OUTCOME[kind] : undefined;
      updateRequest(message.requestId, {
        result: message,
        ...(outcome === undefined ? {} : { status: 'resolved', outcome }),
      });
      updateCommand(message.requestId, { result: message });
    },
    diff(machineId, message) {
      updateDiff(
        diffKey(machineId, message.sessionId, message.file),
        message.requestId,
        message.patch === null
          ? { status: 'unavailable' }
          : { status: 'ready', patch: message.patch, truncated: message.truncated },
      );
    },
  };
}

export function applyMessage(
  handlers: AgentMessageHandlers,
  machineId: string,
  message: AgentMessage,
): void {
  // The key and the message come from one union member, which TypeScript cannot correlate.
  const handle = handlers[message.t] as (machineId: string, message: AgentMessage) => void;
  handle(machineId, message);
}
