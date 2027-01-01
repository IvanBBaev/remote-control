import type { DecisionResultMessage, Repository, Session } from '@remote-control/protocol';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CommandResult } from '../realtime/phone.js';
import type { CommandView, MachineView } from '../realtime/realtime-store.js';
import { createTestPhone } from '../realtime/test-phone.js';
import type { TestPhone } from '../realtime/test-phone.js';
import { fixtures } from '../test-fixtures.js';
import { click, renderApp, settle } from '../test-render.js';
import type { RenderedApp } from '../test-render.js';
import { commandText } from './request-status.js';

const MAC = 'agent-mac';
const LAPTOP = 'agent-laptop';
const RID = '0199a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';

let mounted: RenderedApp | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
});

const repository = (machineId: string, name: string): Repository => ({
  id: `${machineId}-${name}`,
  machineId,
  name,
  path: `/Users/me/code/${name}`,
});

function session(change: Partial<Session> = {}): Session {
  return {
    id: 'sess-1',
    machineId: MAC,
    repositoryId: null,
    agent: 'claude-code',
    state: 'idle',
    statusText: 'Waiting for you',
    lastPrompt: null,
    lastAnswer: null,
    steps: [],
    changedFiles: [],
    ...change,
  };
}

function machine(
  deviceId: string,
  name: string,
  online: boolean,
  change: Partial<MachineView> = {},
): MachineView {
  return {
    deviceId,
    name,
    online,
    lastSeen: null,
    session: online ? 'open' : 'none',
    machine: null,
    sessions: [],
    history: null,
    repositories: [],
    ...change,
  };
}

async function open(path: string, machines: MachineView[]) {
  const test = createTestPhone();
  vi.spyOn(test.phone, 'connect').mockResolvedValue();
  const start = vi.spyOn(test.phone, 'start');
  const instruct = vi.spyOn(test.phone, 'instruct');
  test.phone.realtime.setState({
    connection: 'open',
    machines: Object.fromEntries(machines.map((m) => [m.deviceId, m])),
  });
  mounted = await renderApp(path, fixtures.onboarded, { phone: test.phone });
  return { test, start, instruct, app: mounted };
}

const text = () => mounted?.container.textContent ?? '';
const query = <T extends Element>(selector: string) =>
  mounted?.container.querySelector<T>(selector) ?? null;
const button = (label: string) =>
  [...(mounted?.container.querySelectorAll('button') ?? [])].find(
    (candidate) => candidate.textContent === label,
  ) as HTMLButtonElement;

async function write(selector: string, value: string): Promise<void> {
  const area = query<HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Reflect.set(HTMLTextAreaElement.prototype, 'value', value, area);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

async function pick(selector: string, value: string): Promise<void> {
  const select = query<HTMLSelectElement>(selector)!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
}

const accepted = (requestId: string): CommandResult => ({
  ok: true,
  decisionHash: 'h',
  asserted: true,
  requestId,
});

/** What the realtime client stores for a sent command, then the agent's answer. */
function track(test: TestPhone, view: CommandView, id = RID): void {
  act(() => {
    test.phone.realtime.setState((state) => ({ commands: { ...state.commands, [id]: view } }));
  });
}
function answer(test: TestPhone, change: Partial<CommandView>, id = RID): void {
  act(() => {
    test.phone.realtime.setState((state) => ({
      commands: { ...state.commands, [id]: { ...state.commands[id]!, ...change } },
    }));
  });
}

describe('new session screen (M1-04)', () => {
  it('asks for a pairing when there is no computer', async () => {
    await open('/new', []);
    expect(text()).toContain('Pair a computer first.');
    expect(query('a.button')?.getAttribute('href')).toBe('/onboarding/pair');
  });

  it('picks the first online computer and lists its folders by name, the path on tap', async () => {
    await open('/new', [
      machine(LAPTOP, 'A laptop', false),
      machine(MAC, 'Studio Mac', true, {
        repositories: [repository(MAC, 'api'), repository(MAC, 'web')],
      }),
    ]);
    const select = query<HTMLSelectElement>('#new-machine')!;
    expect(select.value).toBe(MAC);
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'A laptop (offline)',
      'Studio Mac',
    ]);
    expect(
      [...mounted!.container.querySelectorAll('.project-name')].map((n) => n.textContent),
    ).toEqual(['api', 'web']);
    expect(text()).not.toContain('/Users/me/code/api');
    const reveal = button('Show path');
    expect(reveal.getAttribute('aria-label')).toBe('Show the path of api');
    await click(reveal);
    expect(query('code.details')?.textContent).toBe('/Users/me/code/api');
    expect(reveal.getAttribute('aria-expanded')).toBe('true');
    await click(button('Hide path'));
    expect(query('code.details')).toBeNull();
  });

  it('keeps a path reveal local to the same computer, folder and path', async () => {
    const first = { ...repository(MAC, 'api'), id: 'api' };
    const second = { ...repository(LAPTOP, 'api'), id: 'api' };
    const laptop = machine(LAPTOP, 'Work laptop', true, { repositories: [second] });
    const { test } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [first] }),
      laptop,
    ]);
    await click(button('Show path'));
    expect(query('code.details')?.textContent).toBe(first.path);
    await pick('#new-machine', LAPTOP);
    expect(query('code.details')).toBeNull();
    expect(button('Show path').getAttribute('aria-expanded')).toBe('false');
    await click(button('Show path'));
    expect(query('code.details')?.textContent).toBe(second.path);

    const moved = { ...second, path: '/moved/api' };
    const updated = { ...laptop, repositories: [moved] };
    act(() => {
      test.phone.realtime.setState({ machines: { [LAPTOP]: updated } });
    });
    expect(query('code.details')).toBeNull();
    expect(text()).not.toContain(moved.path);
    await click(button('Show path'));
    expect(query('code.details')?.textContent).toBe(moved.path);
  });

  it('keeps Start off while offline, without folders or without a prompt', async () => {
    await open('/new', [
      machine(MAC, 'Studio Mac', true),
      machine(LAPTOP, 'Work laptop', false, { repositories: [repository(LAPTOP, 'api')] }),
    ]);
    expect(text()).toContain('No folders are allowed on this computer yet.');
    await write('#new-prompt', 'Fix the tests');
    expect(button('Start').disabled).toBe(true);

    await pick('#new-machine', LAPTOP);
    expect(text()).toContain('Offline. Start is available when the computer is online.');
    expect(button('Start').disabled).toBe(true);
  });

  it('starts with the picked folder and follows the result to the new session', async () => {
    const api = repository(MAC, 'api');
    const web = repository(MAC, 'web');
    const { test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api, web] }),
    ]);
    start.mockResolvedValue(accepted(RID));
    expect(button('Start').disabled).toBe(true);
    await write('#new-prompt', '   ');
    expect(button('Start').disabled).toBe(true);
    await click(mounted!.container.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]!);
    await write('#new-prompt', '  Fix the tests ');
    await click(button('Start'));
    track(test, { machineId: MAC, kind: 'start', target: web.id, text: 'Fix the tests' });
    expect(start).toHaveBeenCalledWith(MAC, web, 'Fix the tests', 'default');
    // No bound from the computer: no mode picker, only the default.
    expect(query('#new-mode')).toBeNull();
    expect(text()).toContain('Sent. Waiting for your computer…');
    expect(button('Start').disabled).toBe(true);

    const result: DecisionResultMessage = {
      t: 'decision_result',
      requestId: RID,
      result: 'accepted',
      sessionId: 'sess/9',
    };
    answer(test, { result });
    expect(text()).toContain('Session started.');
    const link = [...mounted!.container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Open the session',
    );
    expect(link?.getAttribute('href')).toBe('/sessions/sess%2F9');

    // The new session may not appear in the Mac's snapshot until after the answer.
    const laptop = machine(LAPTOP, 'Work laptop', true, {
      sessions: [session({ id: 'sess/9', machineId: LAPTOP, followUp: true })],
    });
    act(() => {
      test.phone.realtime.setState((state) => ({
        machines: { ...state.machines, [LAPTOP]: laptop },
      }));
    });
    expect(link?.getAttribute('href')).toBe('/sessions/sess%2F9#machine=agent-mac');
    await click(link!);
    expect(text()).toContain('This session no longer exists.');
    expect(query('#compose-text')).toBeNull();
  });

  it('resumes an unanswered Start after leaving /new and follows its reply', async () => {
    const api = repository(MAC, 'api');
    const { app, test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api] }),
    ]);
    start.mockResolvedValue(accepted(RID));
    await write('#new-prompt', 'Go');
    await click(button('Start'));
    track(test, { machineId: MAC, kind: 'start', target: api.id, text: 'Go' });
    await click(query<HTMLAnchorElement>('a.back')!);
    expect(app.path()).toBe('/sessions');
    await app.go(-1);
    await write('#new-prompt', 'Go');
    expect(text()).toContain('Sent. Waiting for your computer…');
    expect(button('Start').disabled).toBe(true);
    const form = query('form.new-session')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(start).toHaveBeenCalledOnce();

    answer(test, {
      result: { t: 'decision_result', requestId: RID, result: 'accepted', sessionId: 'new' },
    });
    expect(text()).toContain('Open the session');
    expect(button('Start').disabled).toBe(false);
    await click(query<HTMLAnchorElement>('a.back')!);
    await app.go(-1);
    await write('#new-prompt', 'Another prompt');
    expect(text()).not.toContain('Open the session');
    expect(button('Start').disabled).toBe(false);
  });

  it('recovers an unconfirmed Start after leaving /new and opens a late reply', async () => {
    const api = repository(MAC, 'api');
    const { app, test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api] }),
      machine(LAPTOP, 'Work laptop', true),
    ]);
    track(test, { machineId: MAC, kind: 'start', target: api.id, text: 'Go' });
    await click(query<HTMLAnchorElement>('a.back')!);
    answer(test, { expiredAfterSend: true });
    await app.go(-1);
    expect(text()).toContain('The session may have started. Check Sessions');
    expect(text()).not.toContain('Nothing was sent.');
    expect(text()).not.toContain('Waiting for your computer');
    expect(start).not.toHaveBeenCalled();
    await pick('#new-machine', LAPTOP);
    expect(text()).not.toContain('The session may have started.');
    await pick('#new-machine', MAC);
    await write('#new-prompt', 'Go');
    expect(button('Start').disabled).toBe(false);

    answer(test, {
      result: { t: 'decision_result', requestId: RID, result: 'accepted', sessionId: 'later' },
    });
    expect(text()).not.toContain('The session may have started.');
    expect(query('a[href="/sessions/later"]')?.textContent).toBe('Open the session');
  });

  it('does not revive an old delivery warning after a newer Start', async () => {
    const api = repository(MAC, 'api');
    const { app, test } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api] }),
    ]);
    const command: CommandView = { machineId: MAC, kind: 'start', target: api.id, text: 'Go' };
    track(test, { ...command, expiredAfterSend: true });
    expect(text()).toContain('The session may have started.');
    track(test, command, 'retry');
    expect(text()).toContain('Waiting for your computer');
    answer(test, { relayError: 'expired' }, 'retry');
    expect(text()).toContain('Nothing was sent.');
    await click(query<HTMLAnchorElement>('a.back')!);
    await app.go(-1);
    expect(text()).not.toContain('The session may have started.');
  });

  it('blocks only starts on the same computer and releases them on a relay error', async () => {
    const api = repository(MAC, 'api');
    const laptopApi = { ...api, machineId: LAPTOP };
    const { test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api, repository(MAC, 'web')] }),
      machine(LAPTOP, 'Work laptop', true, { repositories: [laptopApi] }),
    ]);
    await write('#new-prompt', 'Go');
    track(test, { machineId: MAC, kind: 'instruct', target: api.id, text: 'Go' }, 'instruction');
    expect(button('Start').disabled).toBe(false);
    track(test, { machineId: MAC, kind: 'start', target: api.id, text: 'Go' });
    await click(mounted!.container.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]!);
    expect(button('Start').disabled).toBe(true);
    await pick('#new-machine', LAPTOP);
    expect(button('Start').disabled).toBe(false);
    expect(text()).not.toContain('Waiting for your computer');
    await pick('#new-machine', MAC);
    expect(button('Start').disabled).toBe(true);
    answer(test, { relayError: 'expired' });
    expect(text()).toContain('Not delivered in time.');
    expect(button('Start').disabled).toBe(false);
    await pick('#new-machine', LAPTOP);
    expect(text()).not.toContain('Not delivered in time.');
    start.mockResolvedValue(accepted('other'));
    await click(button('Start'));
    expect(start).toHaveBeenCalledExactlyOnceWith(LAPTOP, laptopApi, 'Go', 'default');
  });

  it('keeps both Start replies when the selected computer changes', async () => {
    const api = repository(MAC, 'api');
    const web = repository(LAPTOP, 'web');
    const { test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api] }),
      machine(LAPTOP, 'Work laptop', true, { repositories: [web] }),
    ]);
    await write('#new-prompt', 'Go');
    track(test, { machineId: MAC, kind: 'start', target: api.id, text: 'Go' });
    expect(button('Start').disabled).toBe(true);
    await pick('#new-machine', LAPTOP);
    track(test, { machineId: LAPTOP, kind: 'start', target: web.id, text: 'Go' }, 'second');
    answer(test, { relayError: 'expired' });
    expect(text()).toContain('Waiting for your computer');
    expect(text()).not.toContain('Not delivered in time.');
    expect(button('Start').disabled).toBe(true);

    await pick('#new-machine', MAC);
    expect(text()).toContain('Not delivered in time.');
    expect(button('Start').disabled).toBe(false);
    const result: DecisionResultMessage = {
      t: 'decision_result',
      requestId: 'second',
      result: 'accepted',
      sessionId: 'new',
    };
    answer(test, { result }, 'second');
    expect(text()).not.toContain('Open the session');
    start.mockResolvedValueOnce({ ok: false, failure: 'cancelled', requestId: 'retry' });
    await click(button('Start'));
    expect(text()).toContain('Face ID was cancelled.');
    expect(text()).not.toContain('Not delivered in time.');

    await pick('#new-machine', LAPTOP);
    expect(text()).toContain('Open the session');
    expect(text()).not.toContain('Face ID was cancelled.');
    expect(button('Start').disabled).toBe(false);
    await pick('#new-machine', MAC);
    expect(text()).toContain('Face ID was cancelled.');
    expect(text()).not.toContain('Open the session');
  });

  it.each(['.', '..'])('opens a newly started %s session and sends to its exact ID', async (id) => {
    const api = repository(MAC, 'api');
    const mac = machine(MAC, 'Studio Mac', true, {
      repositories: [api],
      sessions: [session({ id, name: 'Chosen', followUp: true })],
    });
    const { test, start } = await open('/new', [mac]);
    start.mockResolvedValue(accepted(RID));
    await write('#new-prompt', 'Go');
    await click(button('Start'));
    track(test, { machineId: MAC, kind: 'start', target: api.id, text: 'Go' });
    answer(test, {
      result: { t: 'decision_result', requestId: RID, result: 'accepted', sessionId: id },
    });
    const link = [...mounted!.container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Open the session',
    );
    expect(link).toBeDefined();
    const url = new URL(link!.getAttribute('href')!, 'https://app.example');
    mounted!.unmount();
    const { instruct } = await open(url.pathname + url.hash, [mac]);
    expect(mounted!.heading()).toBe('Chosen');
    instruct.mockResolvedValue(accepted(RID));
    await write('#compose-text', 'Only here');
    await click(button('Send'));
    expect(instruct).toHaveBeenCalledExactlyOnceWith(MAC, id, 'Only here');
  });

  it('offers the modes up to the folder bound and starts in the picked one (M2-09)', async () => {
    const api = { ...repository(MAC, 'api'), maxPermissionMode: 'acceptEdits' as const };
    const web = { ...repository(MAC, 'web'), maxPermissionMode: 'plan' as const };
    const docs = { ...repository(MAC, 'docs'), maxPermissionMode: 'default' as const };
    const { test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [api, web, docs] }),
    ]);
    start.mockResolvedValue(accepted(RID));
    const options = () =>
      [...mounted!.container.querySelectorAll<HTMLOptionElement>('#new-mode option')].map(
        (option) => [option.value, option.textContent],
      );
    expect(options()).toEqual([
      ['plan', 'Plan only (no edits)'],
      ['default', 'Ask before each edit'],
      ['acceptEdits', 'Accept file edits'],
    ]);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
    await pick('#new-mode', 'acceptEdits');
    await write('#new-prompt', 'Go');
    await click(button('Start'));
    track(test, { machineId: MAC, kind: 'start', target: api.id, text: 'Go' });
    expect(start).toHaveBeenLastCalledWith(MAC, api, 'Go', 'acceptEdits');

    // Another folder resets the pick and offers only what its bound allows.
    const radios = mounted!.container.querySelectorAll<HTMLInputElement>('input[type=radio]');
    await click(radios[1]!);
    expect(options().map(([value]) => value)).toEqual(['plan']);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('plan');
    await click(radios[2]!);
    expect(options().map(([value]) => value)).toEqual(['plan', 'default']);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
  });

  it('resets the mode when a snapshot selects a different folder (M2-09)', async () => {
    const api = { ...repository(MAC, 'api'), maxPermissionMode: 'acceptEdits' as const };
    const web = { ...repository(MAC, 'web'), maxPermissionMode: 'acceptEdits' as const };
    const mac = machine(MAC, 'Studio Mac', true, { repositories: [api, web] });
    const { test, start } = await open('/new', [mac]);
    start.mockResolvedValue(accepted(RID));
    const refresh = (repositories: Repository[]) => {
      act(() => {
        test.phone.realtime.setState({ machines: { [MAC]: { ...mac, repositories } } });
      });
    };
    await write('#new-prompt', 'Go');
    await pick('#new-mode', 'acceptEdits');
    refresh([{ ...api }, web]);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('acceptEdits');
    refresh([web]);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
    await click(button('Start'));
    expect(start).toHaveBeenCalledExactlyOnceWith(MAC, web, 'Go', 'default');
    refresh([api, web]);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
  });

  it('keeps a mode local to the same computer, folder path and allowed modes (M2-09)', async () => {
    const api = { ...repository(MAC, 'api'), maxPermissionMode: 'acceptEdits' as const };
    const mac = machine(MAC, 'Studio Mac', true, { repositories: [api] });
    const { test, start } = await open('/new', [mac]);
    start.mockResolvedValue(accepted(RID));
    const refresh = (repo: Repository) => {
      const laptop = machine(LAPTOP, 'Work laptop', true, { repositories: [repo] });
      act(() => {
        test.phone.realtime.setState({ machines: { [LAPTOP]: laptop } });
      });
    };
    await pick('#new-mode', 'acceptEdits');
    const other = { ...api, machineId: LAPTOP };
    refresh(other);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
    await pick('#new-mode', 'acceptEdits');
    const moved = { ...other, path: '/moved/api' };
    refresh(moved);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
    await pick('#new-mode', 'acceptEdits');
    refresh({ ...moved, maxPermissionMode: 'plan' });
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('plan');
    refresh(moved);
    expect(query<HTMLSelectElement>('#new-mode')?.value).toBe('default');
    await write('#new-prompt', 'Go');
    await click(button('Start'));
    expect(start).toHaveBeenCalledExactlyOnceWith(LAPTOP, moved, 'Go', 'default');
  });

  it.each([
    ['not_allowed', "That folder is not on your computer's allow-list."],
    ['start_failed', 'The computer did not start the session.'],
    ['unsupported', "Your computer's remotectl cannot do this yet."],
  ] as const)('shows the %s rejection', async (reason, shown) => {
    const { test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [repository(MAC, 'api')] }),
    ]);
    start.mockResolvedValue(accepted(RID));
    await write('#new-prompt', 'Go');
    await click(button('Start'));
    track(test, { machineId: MAC, kind: 'start', target: `${MAC}-api`, text: 'Go' });
    answer(test, { result: { t: 'decision_result', requestId: RID, result: 'rejected', reason } });
    expect(query('p.notice.error[role="alert"]')?.textContent).toContain(shown);
    // Answered: Start works again.
    expect(button('Start').disabled).toBe(false);
  });

  it('removes the previous result and session link when a new attempt is cancelled', async () => {
    const repo = repository(MAC, 'api');
    const { test, start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [repo] }),
    ]);
    start.mockResolvedValueOnce(accepted(RID));
    await write('#new-prompt', 'First');
    await click(button('Start'));
    track(test, { machineId: MAC, kind: 'start', target: repo.id, text: 'First' });
    answer(test, {
      result: { t: 'decision_result', requestId: RID, result: 'accepted', sessionId: 'old' },
    });
    expect(text()).toContain('Open the session');

    start.mockResolvedValueOnce({ ok: false, failure: 'cancelled', requestId: 'other' });
    await write('#new-prompt', 'Second');
    await click(button('Start'));
    expect(text()).toContain('Nothing was sent.');
    expect(text()).not.toContain('Session started.');
    expect(text()).not.toContain('Open the session');
  });

  it('shows why the passkey step failed and sends nothing else', async () => {
    const { start } = await open('/new', [
      machine(MAC, 'Studio Mac', true, { repositories: [repository(MAC, 'api')] }),
    ]);
    start.mockResolvedValue({ ok: false, failure: 'cancelled', requestId: RID });
    await write('#new-prompt', 'Go');
    await click(button('Start'));
    expect(query('p.notice.error[role="alert"]')).not.toBeNull();
    expect(text()).not.toContain('Waiting for your computer');
    expect(start).toHaveBeenCalledOnce();
  });
});

describe('session compose box (M1-04)', () => {
  it('distinguishes a literal %2F from a slash on the selected computer', async () => {
    const literal = session({ id: 'a%2Fb', name: 'Literal', followUp: true });
    const slash = session({ id: 'a/b', name: 'Slash', followUp: true });
    const mac = machine(MAC, 'Studio Mac', true, { sessions: [slash, literal] });
    const laptop = machine(LAPTOP, 'Work laptop', true, {
      sessions: [{ ...literal, machineId: LAPTOP, name: 'Other' }],
    });
    const { instruct } = await open('/sessions', [mac, laptop]);
    instruct.mockResolvedValue(accepted(RID));
    const links = mounted!.container.querySelectorAll<HTMLAnchorElement>('.session-list a');
    expect(links[1]!.getAttribute('href')).toBe('/sessions/a%252Fb#machine=agent-mac');
    await click(links[1]!);
    expect(mounted!.heading()).toBe('Literal');
    await write('#compose-text', 'Only here');
    await click(button('Send'));
    expect(instruct).toHaveBeenCalledExactlyOnceWith(MAC, literal.id, 'Only here');
    await mounted!.go(-1);
    await click(query<HTMLAnchorElement>('.session-list a')!);
    expect(mounted!.heading()).toBe('Slash');
  });

  it('sends a follow-up to the chosen computer even when another has the same ID', async () => {
    const mac = machine(MAC, 'Studio Mac', true, { sessions: [session({ followUp: true })] });
    const laptop = machine(LAPTOP, 'Work laptop', true, {
      sessions: [session({ machineId: LAPTOP, name: 'On the laptop', followUp: true })],
    });
    const { instruct } = await open('/sessions', [mac, laptop]);
    instruct.mockResolvedValue(accepted(RID));
    const links = mounted!.container.querySelectorAll<HTMLAnchorElement>('.session-list a');
    await click(links[1]!);
    expect(mounted!.heading()).toBe('On the laptop');
    await write('#compose-text', 'On this computer');
    await click(button('Send'));
    expect(instruct).toHaveBeenCalledExactlyOnceWith(LAPTOP, 'sess-1', 'On this computer');
  });

  it('keeps a draft on refresh but never transfers it to another computer', async () => {
    const live = session({ followUp: true });
    const mac = machine(MAC, 'Studio Mac', true, { sessions: [live] });
    const laptop = machine(LAPTOP, 'Work laptop', true, {
      sessions: [{ ...live, machineId: LAPTOP, name: 'Laptop session' }],
    });
    const { test, instruct } = await open('/sessions/sess-1', [mac, laptop]);
    await write('#compose-text', 'Run on the Mac');
    const refreshed = { ...mac, sessions: [{ ...live, statusText: 'Ready' }] };
    act(() => {
      test.phone.realtime.setState({ machines: { [MAC]: refreshed, [LAPTOP]: laptop } });
    });
    expect(text()).toContain('Ready');
    expect(query<HTMLTextAreaElement>('#compose-text')?.value).toBe('Run on the Mac');

    // The Mac stops reporting this ID. The route now resolves to the laptop.
    act(() => {
      test.phone.realtime.setState({ machines: { [LAPTOP]: laptop } });
    });
    expect(mounted!.heading()).toBe('Laptop session');
    expect(query<HTMLTextAreaElement>('#compose-text')?.value).toBe('');
    expect(button('Send').disabled).toBe(true);
    expect(instruct).not.toHaveBeenCalled();
  });

  it('leaves a pending follow-up and its eventual answer on the original computer', async () => {
    const live = session({ followUp: true });
    const { test, instruct } = await open('/sessions/sess-1', [
      machine(MAC, 'Studio Mac', true, { sessions: [live] }),
    ]);
    instruct.mockResolvedValue(accepted(RID));
    await write('#compose-text', 'First');
    track(test, { machineId: MAC, kind: 'instruct', target: live.id, text: 'First' });
    await click(button('Send'));
    expect(text()).toContain('Waiting for your computer');

    const laptop = machine(LAPTOP, 'Work laptop', true, {
      sessions: [{ ...live, machineId: LAPTOP }],
    });
    act(() => {
      test.phone.realtime.setState({ machines: { [LAPTOP]: laptop } });
    });
    await write('#compose-text', 'Second');
    expect(button('Send').disabled).toBe(false);
    expect(text()).not.toContain('Waiting for your computer');
    answer(test, { result: { t: 'decision_result', requestId: RID, result: 'accepted' } });
    expect(text()).not.toContain('Sent to the session.');
    expect(query<HTMLTextAreaElement>('#compose-text')?.value).toBe('Second');
    expect(instruct).toHaveBeenCalledExactlyOnceWith(MAC, live.id, 'First');
  });

  it.each(['Next message', 'First'])(
    'keeps a new draft typed during confirmation: %s',
    async (draft) => {
      const { instruct } = await open('/sessions/sess-1', [
        machine(MAC, 'Studio Mac', true, { sessions: [session({ followUp: true })] }),
      ]);
      let finish!: (result: CommandResult) => void;
      const pending = new Promise<CommandResult>((resolve) => {
        finish = resolve;
      });
      instruct.mockReturnValueOnce(pending);
      await write('#compose-text', 'First');
      await click(button('Send'));
      expect(button('Send').disabled).toBe(true);
      await write('#compose-text', '');
      await write('#compose-text', draft);
      await act(async () => {
        finish(accepted(RID));
        await pending;
      });
      expect(instruct).toHaveBeenCalledExactlyOnceWith(MAC, 'sess-1', 'First');
      expect(query<HTMLTextAreaElement>('#compose-text')?.value).toBe(draft);
    },
  );

  it('shows the session and sends a follow-up when it takes one', async () => {
    const live = session({ name: 'fix-tests', followUp: true, state: 'working' });
    const { test, instruct } = await open('/sessions/sess-1', [
      machine(MAC, 'Studio Mac', true, { sessions: [live] }),
    ]);
    expect(mounted!.heading()).toBe('fix-tests');
    expect(text()).toContain('working · Waiting for you');
    instruct.mockResolvedValue(accepted(RID));
    const area = query<HTMLTextAreaElement>('#compose-text')!;
    expect(area.disabled).toBe(false);
    expect(button('Send').disabled).toBe(true);
    await write('#compose-text', ' Now run lint ');
    track(test, { machineId: MAC, kind: 'instruct', target: 'sess-1', text: 'Now run lint' });
    await click(button('Send'));
    expect(instruct).toHaveBeenCalledWith(MAC, 'sess-1', 'Now run lint');
    expect(area.value).toBe('');
    answer(test, { result: { t: 'decision_result', requestId: RID, result: 'accepted' } });
    expect(text()).toContain('Sent to the session.');
    expect(text()).not.toContain('Open the session');

    answer(test, {
      result: {
        t: 'decision_result',
        requestId: RID,
        result: 'rejected',
        reason: 'follow_up_unsupported',
      },
    });
    expect(text()).toContain('This session cannot take instructions from the phone.');
  });

  it.each([
    [{ followUp: false }, true, 'This session runs in a terminal. Continue it there.'],
    [{}, true, 'This session runs in a terminal. Continue it there.'],
    [{ followUp: true, state: 'ended' as const }, true, 'This session has ended.'],
    [{ followUp: true }, false, 'Offline.'],
  ])('disables the box with the reason for %o (online %s)', async (change, online, reason) => {
    await open('/sessions/sess-1', [
      machine(MAC, 'Studio Mac', online, { sessions: [session(change)] }),
    ]);
    expect(mounted!.heading()).toBe('Session');
    expect(query<HTMLTextAreaElement>('#compose-text')?.disabled).toBe(true);
    expect(button('Send').disabled).toBe(true);
    expect(text()).toContain(reason);
  });

  it('says when the session is gone or the phone is still connecting', async () => {
    const { test } = await open('/sessions/sess-404', [machine(MAC, 'Studio Mac', true)]);
    expect(text()).toContain('This session no longer exists.');
    act(() => {
      test.phone.realtime.setState({ connection: 'connecting' });
    });
    await settle();
    expect(text()).toContain('Connecting…');
  });
});

describe('commandText', () => {
  const view: CommandView = { machineId: MAC, kind: 'start', target: 'r', text: 'x' };
  const rejected = (reason: string) =>
    commandText({
      ...view,
      result: { t: 'decision_result', requestId: RID, result: 'rejected', reason },
    } as CommandView);

  it('names every outcome', () => {
    expect(commandText(view)).toBeUndefined();
    expect(commandText({ ...view, relayError: 'expired' })).toBe(
      'Not delivered in time. Nothing was sent.',
    );
    expect(commandText({ ...view, relayError: 'rate_limited' })).toBe(
      'The relay refused it. Try again.',
    );
    expect(commandText({ ...view, kind: 'instruct', expiredAfterSend: true })).toContain(
      'Your message may have arrived. Check the session',
    );
    const result: DecisionResultMessage = {
      t: 'decision_result',
      requestId: RID,
      result: 'rejected',
      reason: 'not_allowed',
    };
    const late = commandText({ ...view, expiredAfterSend: true, result });
    expect(late).toContain('Nothing was started.');
    expect(rejected('too_late')).toContain('Too late');
    expect(rejected('expired')).toContain('Too late');
    expect(rejected('future')).toContain("phone's clock is ahead");
    expect(rejected('no_session')).toBe('Your computer lost the connection. Try again.');
    expect(rejected('hash_mismatch')).toBe('Your computer refused it.');
  });
});
