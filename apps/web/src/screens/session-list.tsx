import type { Session } from '@remote-control/protocol';
import { NavLink } from 'react-router';
import { useStore } from 'zustand';

import { useAppState } from '../app-state.js';
import { Notice } from './layout.js';

/** A session's name as the lists show it. */
export const sessionName = (session: Session) => session.name ?? 'Session';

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
  const machines = Object.values(useStore(phone.realtime, (state) => state.machines))
    .filter((machine) => machine.sessions.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (machines.length === 0) {
    return <Notice>No sessions yet. Start one here or run an agent on a paired computer.</Notice>;
  }
  return machines.map((machine) => (
    <section key={machine.deviceId} className="session-group">
      <h2>{machine.name}</h2>
      <ul className="session-list">
        {machine.sessions.map((session) => (
          <li key={session.id}>
            <NavLink caseSensitive to={`/sessions/${encodeURIComponent(session.id)}`}>
              <span className="session-name">{sessionName(session)}</span>
              <span className={`badge state-${session.state}`}>{STATE_LABEL[session.state]}</span>
              <span className="meta">{session.statusText}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  ));
}
