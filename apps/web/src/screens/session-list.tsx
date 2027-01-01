import type { Session } from '@remote-control/protocol';
import { Link, useLocation, useMatch } from 'react-router';
import { useStore } from 'zustand';

import { useAppState } from '../app-state.js';
import type { RealtimeState } from '../realtime/realtime-store.js';
import { Notice } from './layout.js';

/** A session's name as the lists show it. */
export const sessionName = (session: Session) => session.name ?? 'Session';

/** Keep unique URLs intact. A copied ambiguous link needs its computer in the fragment. */
export function sessionLink(machineId: string, id: string, ambiguous: boolean) {
  // Browsers resolve "." and ".." even when percent-encoded. A separate path
  // keeps these IDs distinct from every ordinary single-segment link.
  const segment = id === '.' || id === '..' ? `dot/${id.length}` : encodeURIComponent(id);
  const path = `/sessions/${segment}`;
  return {
    to: ambiguous ? `${path}#machine=${encodeURIComponent(machineId)}` : path,
    // Keep an ordinary click pinned if another computer later reports the same ID.
    state: { sessionMachine: machineId },
  };
}

/** Both panes must choose the same computer, even when the list is sorted differently. */
export function useSelectedSession(machines: RealtimeState['machines']) {
  const route = useMatch('/sessions/:id');
  const dots = useMatch('/sessions/dot/:count')?.params.count;
  const location = useLocation();
  // The router's decoded param folds both "%2F" and "%252F" into a slash.
  // Session IDs are opaque. Decode the original segment exactly once.
  let segment = route ? location.pathname.split('/')[2] : undefined;
  if (dots === '1' || dots === '2') segment = '.'.repeat(Number(dots));
  if (segment === undefined) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return undefined;
  }
  const state: unknown = location.state;
  const targets = new URLSearchParams(location.hash.slice(1)).getAll('machine');
  if (targets.length > 1) return undefined;
  const saved =
    typeof state === 'object' && state !== null && 'sessionMachine' in state
      ? state.sessionMachine
      : undefined;
  const target = targets[0] ?? saved;
  // Only legacy links without a target may use the first matching snapshot.
  for (const machine of Object.values(machines)) {
    if (target !== undefined && machine.deviceId !== target) continue;
    const session = machine.sessions.find((candidate) => candidate.id === id);
    if (session !== undefined) return { machineId: machine.deviceId, session };
  }
  return undefined;
}

/** The badge of a session's state: "needs you" for a session waiting on the phone. */
const STATE_LABEL: Record<Session['state'], string> = {
  starting: 'Starting',
  working: 'Working',
  waiting: 'Needs you',
  idle: 'Idle',
  ended: 'Ended',
};

/**
 * Running and recent agent sessions, per computer (M1-05): the state badge and what the
 * session waits for. The open session is marked `aria-current` (M2-05).
 */
export function SessionList() {
  const { phone } = useAppState();
  const snapshots = useStore(phone.realtime, (state) => state.machines);
  const selected = useSelectedSession(snapshots);
  const machines = Object.values(snapshots)
    .filter((machine) => machine.sessions.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (machines.length === 0) {
    return <Notice>No sessions yet. Start one here or run an agent on a paired computer.</Notice>;
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const machine of machines) {
    for (const session of machine.sessions) {
      if (seen.has(session.id)) duplicates.add(session.id);
      seen.add(session.id);
    }
  }
  return machines.map((machine) => (
    <section key={machine.deviceId} className="session-group">
      <h2>{machine.name}</h2>
      <ul className="session-list">
        {machine.sessions.map((session) => (
          <li key={session.id}>
            <Link
              {...sessionLink(machine.deviceId, session.id, duplicates.has(session.id))}
              aria-current={
                selected?.machineId === machine.deviceId && selected.session.id === session.id
                  ? 'page'
                  : undefined
              }
            >
              <span className="session-name">{sessionName(session)}</span>
              <span className={`badge state-${session.state}`}>{STATE_LABEL[session.state]}</span>
              <span className="meta">{session.statusText}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  ));
}
