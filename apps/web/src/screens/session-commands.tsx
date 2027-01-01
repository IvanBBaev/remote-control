import { permissionModesUpTo } from '@remote-control/protocol';
import type { PermissionMode, Repository, Session } from '@remote-control/protocol';
import { useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';

import { useAppState } from '../app-state.js';
import type { CommandResult } from '../realtime/phone.js';
import type { CommandView, MachineView } from '../realtime/realtime-store.js';
import { ErrorNotice, Notice, Screen } from './layout.js';
import { commandText, failureText } from './request-status.js';
import type { Failure } from './request-status.js';
import { sessionLink } from './session-list.js';

/** The longest prompt the protocol carries (`StartSession.prompt`, `Instruction.text`). */
export const MAX_PROMPT_LENGTH = 16_384;

/** What each permission mode lets the started session do (M2-09, 04 §5.4). */
export const PERMISSION_MODE_LABELS: Readonly<Record<PermissionMode, string>> = {
  plan: 'Plan only (no edits)',
  default: 'Ask before each edit',
  acceptEdits: 'Accept file edits',
};

/** A computer the phone can send to right now: online with an open session. */
const reachable = (machine: MachineView | undefined): boolean =>
  machine?.online === true && machine.session === 'open';

type Attempt = { requestId?: string; failure?: Failure };

/**
 * Sends one start or instruction and follows it in the store: the passkey sheet first
 * (D7), then "waiting" until the agent's `decision_result` or the relay's error.
 */
function useCommand(startMachineId?: string) {
  const { phone } = useAppState();
  // Keep the latest attempt per computer while this screen is mounted. A
  // compose box has just one target and uses the undefined key.
  const [attempts, setAttempts] = useState(() => new Map<string | undefined, Attempt>());
  const current = attempts.get(startMachineId);
  const setAttempt = (attempt: Attempt) => {
    setAttempts((previous) => new Map(previous).set(startMachineId, attempt));
  };
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const commands = useStore(phone.realtime, (state) => state.commands);
  // Always follow an outstanding Start on this computer. On returning to /new,
  // also show an unconfirmed outcome if it was the last Start here. A newer
  // attempt supersedes that warning, even if the user cancels the passkey sheet.
  const follow = useMemo(() => {
    if (startMachineId === undefined) return undefined;
    let unconfirmed: string | undefined;
    for (const [id, command] of Object.entries(commands)) {
      if (command.kind !== 'start' || command.machineId !== startMachineId) continue;
      if (commandText(command) === undefined) return id;
      unconfirmed = command.expiredAfterSend && command.result === undefined ? id : undefined;
    }
    return current === undefined ? unconfirmed : undefined;
  }, [commands, startMachineId, current]);
  if (follow !== undefined && follow !== current?.requestId) {
    setAttempt({ requestId: follow });
  }
  const view = current?.requestId === undefined ? undefined : commands[current.requestId];

  const run = async (send: () => Promise<CommandResult>): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setAttempt({});
    const result = await send();
    busy.current = false;
    setSending(false);
    if (result.ok) setAttempt({ requestId: result.requestId });
    else setAttempt({ failure: result.failure });
  };

  const status = view === undefined ? undefined : commandText(view);
  /** Sent and not yet answered: a second tap would start a second session. */
  const waiting = view !== undefined && status === undefined;
  return { run, view, status, waiting, sending, failure: current?.failure };
}

function CommandStatus({
  view,
  status,
  waiting,
  failure,
}: {
  readonly view: CommandView | undefined;
  readonly status: string | undefined;
  readonly waiting: boolean;
  readonly failure: Failure | undefined;
}) {
  const sessionId = view?.result?.result === 'accepted' ? view.result.sessionId : undefined;
  const { phone } = useAppState();
  const ambiguous = useStore(
    phone.realtime,
    (state) =>
      sessionId !== undefined &&
      Object.values(state.machines).some(
        (machine) =>
          machine.deviceId !== view?.machineId && machine.sessions.some((s) => s.id === sessionId),
      ),
  );
  return (
    <>
      {failure !== undefined && <ErrorNotice>{failureText(failure)}</ErrorNotice>}
      {waiting && <Notice>Sent. Waiting for your computer…</Notice>}
      {status !== undefined &&
        (view?.result?.result === 'accepted' ? (
          <Notice>{status}</Notice>
        ) : (
          <ErrorNotice>{status}</ErrorNotice>
        ))}
      {sessionId !== undefined && view !== undefined && (
        <div className="actions">
          <Link className="button primary" {...sessionLink(view.machineId, sessionId, ambiguous)}>
            Open the session
          </Link>
        </div>
      )}
    </>
  );
}

/** The repository's folder name; its full path only after a tap (01 §5.3, 04 §5.4). */
function RepositoryChoice({
  repository,
  checked,
  onPick,
}: {
  readonly repository: Repository;
  readonly checked: boolean;
  readonly onPick: () => void;
}) {
  const [path, setPath] = useState(false);
  return (
    <li>
      <label>
        <input type="radio" name="repository" checked={checked} onChange={onPick} />{' '}
        <span className="project-name">{repository.name}</span>
      </label>{' '}
      <button
        type="button"
        className="link"
        aria-expanded={path}
        aria-label={`${path ? 'Hide' : 'Show'} the path of ${repository.name}`}
        onClick={() => setPath((shown) => !shown)}
      >
        {path ? 'Hide path' : 'Show path'}
      </button>
      {path && <code className="details">{repository.path}</code>}
    </li>
  );
}

/**
 * Start a session on a paired computer (M1-04): pick the computer, one of its
 * allow-listed repositories (the phone only picks, never edits the list), and the
 * prompt. Start asks for the passkey (D7); the computer still refuses a repository that
 * is not on its list, before anything runs.
 */
export function NewSessionScreen() {
  const { phone } = useAppState();
  const machines = useStore(phone.realtime, (state) => state.machines);
  const sorted = Object.values(machines).sort((a, b) => a.name.localeCompare(b.name));
  const [machineId, setMachineId] = useState<string>();
  const [repositoryId, setRepositoryId] = useState<string>();
  const [prompt, setPrompt] = useState('');
  const [picked, setPicked] = useState<{ target: string; mode: PermissionMode }>();
  const machine =
    (machineId === undefined ? undefined : machines[machineId]) ??
    sorted.find(reachable) ??
    sorted[0];
  const command = useCommand(machine?.deviceId);
  const repositories = machine?.repositories ?? [];
  const repository =
    repositories.find((candidate) => candidate.id === repositoryId) ?? repositories[0];
  const target = JSON.stringify([machine?.deviceId, repository?.id, repository?.path]);
  const bound = repository?.maxPermissionMode;
  const modes = bound === undefined ? [] : permissionModesUpTo(bound);
  // Snapshots can change the selected folder without a form event. Forget the old
  // choice even if the previous folder or its former bound later returns.
  const choice = picked?.target === target && modes.includes(picked.mode) ? picked.mode : undefined;
  if (picked && choice === undefined) setPicked(undefined);

  if (!machine) {
    return (
      <Screen title="New session" back="/sessions">
        <Notice>Pair a computer first.</Notice>
        <div className="actions">
          <Link className="button primary" to="/onboarding/pair">
            Add a computer
          </Link>
        </div>
      </Screen>
    );
  }

  // The computer's config bounds the mode per folder; an agent before M2-09 sends no
  // bound and gets no mode. The pick falls back to the default, or to the only mode a
  // `plan`-bound folder allows.
  const permissionMode = choice ?? (bound === 'plan' ? 'plan' : 'default');
  const online = reachable(machine);
  const text = prompt.trim();
  const canStart =
    online && repository !== undefined && text.length > 0 && !command.sending && !command.waiting;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canStart) return;
    void command.run(() => phone.start(machine.deviceId, repository, text, permissionMode));
  };

  return (
    <Screen title="New session" back="/sessions">
      <form className="new-session" onSubmit={submit}>
        <label htmlFor="new-machine">Computer</label>
        <select
          id="new-machine"
          name="machine"
          value={machine.deviceId}
          onChange={(event) => {
            setMachineId(event.target.value);
            setRepositoryId(undefined);
          }}
        >
          {sorted.map((candidate) => (
            <option key={candidate.deviceId} value={candidate.deviceId}>
              {candidate.name}
              {reachable(candidate) ? '' : ' (offline)'}
            </option>
          ))}
        </select>
        <fieldset className="repositories">
          <legend>Folder</legend>
          {repositories.length === 0 ? (
            <Notice>
              No folders are allowed on this computer yet. Add them under &quot;repositories&quot;
              in its remotectl config.
            </Notice>
          ) : (
            <ul className="repository-list">
              {repositories.map((candidate) => (
                <RepositoryChoice
                  key={JSON.stringify([machine.deviceId, candidate.id, candidate.path])}
                  repository={candidate}
                  checked={candidate.id === repository?.id}
                  onPick={() => setRepositoryId(candidate.id)}
                />
              ))}
            </ul>
          )}
        </fieldset>
        {modes.length > 0 && (
          <>
            <label htmlFor="new-mode">Mode</label>
            <select
              id="new-mode"
              name="permissionMode"
              value={permissionMode}
              onChange={(event) => {
                setPicked({ target, mode: event.target.value as PermissionMode });
              }}
            >
              {modes.map((mode) => (
                <option key={mode} value={mode}>
                  {PERMISSION_MODE_LABELS[mode]}
                </option>
              ))}
            </select>
          </>
        )}
        <label htmlFor="new-prompt">Prompt</label>
        <textarea
          id="new-prompt"
          name="prompt"
          rows={4}
          maxLength={MAX_PROMPT_LENGTH}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        {!online && <Notice>Offline. Start is available when the computer is online.</Notice>}
        <button type="submit" className="primary" disabled={!canStart}>
          Start
        </button>
      </form>
      <CommandStatus
        view={command.view}
        status={command.status}
        waiting={command.waiting}
        failure={command.failure}
      />
    </Screen>
  );
}

/**
 * The follow-up box on a session (M1-04): enabled only when the agent says the session
 * takes one (`followUp`, a background session); otherwise disabled with the reason.
 * Send asks for the passkey (D7).
 */
export function ComposeBox({
  machineId,
  session,
}: {
  readonly machineId: string;
  readonly session: Session;
}) {
  const { phone } = useAppState();
  const online = useStore(phone.realtime, (state) => reachable(state.machines[machineId]));
  const [draft, setDraft] = useState({ text: '' });
  const command = useCommand();
  const supported = session.followUp === true && session.state !== 'ended';
  const enabled = supported && online;
  const trimmed = draft.text.trim();
  const canSend = enabled && trimmed.length > 0 && !command.sending && !command.waiting;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    void command.run(async () => {
      const result = await phone.instruct(machineId, session.id, trimmed);
      // A new draft may even have the same text after the passkey prompt.
      if (result.ok) setDraft((current) => (current === draft ? { text: '' } : current));
      return result;
    });
  };

  const reason = !supported
    ? session.state === 'ended'
      ? 'This session has ended.'
      : 'This session runs in a terminal. Continue it there.'
    : !online
      ? 'Offline.'
      : undefined;
  return (
    <>
      <form className="compose" onSubmit={submit}>
        <label htmlFor="compose-text">Message</label>
        <textarea
          id="compose-text"
          name="text"
          rows={3}
          maxLength={MAX_PROMPT_LENGTH}
          value={draft.text}
          disabled={!enabled}
          onChange={(event) => setDraft({ text: event.target.value })}
        />
        {reason !== undefined && <Notice>{reason}</Notice>}
        <button type="submit" className="primary" disabled={!canSend}>
          Send
        </button>
      </form>
      <CommandStatus
        view={command.view}
        status={command.status}
        waiting={command.waiting}
        failure={command.failure}
      />
    </>
  );
}
