import { seededRandom } from '@remote-control/fake-claude-code';
import { describe, expect, it, vi } from 'vitest';

import type { Timer } from '../ports/timer.js';
import {
  blockingKind,
  createHookDispatcher,
  fingerprint,
  type HookInput,
} from './hook-dispatcher.js';
import { createPendingStore } from './pending-store.js';

const idleTimer: Timer = { after: () => ({ cancel: () => undefined }) };

function setup() {
  const store = createPendingStore({
    clock: { now: () => 1_000 },
    timer: idleTimer,
    random: seededRandom(3),
  });
  const seen: HookInput[] = [];
  const handler = createHookDispatcher({ store, onEvent: (input) => seen.push(input) });
  return { store, handler, seen };
}

const permission: HookInput = {
  hook_event_name: 'PermissionRequest',
  session_id: 's1',
  tool_name: 'Bash',
  tool_input: { command: 'ls' },
};

describe('hook dispatcher', () => {
  it('classifies blocking events (D11)', () => {
    expect(blockingKind(permission)).toBe('permission');
    expect(
      blockingKind({
        hook_event_name: 'PreToolUse',
        session_id: 's',
        tool_name: 'AskUserQuestion',
      }),
    ).toBe('question');
    expect(
      blockingKind({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash' }),
    ).toBe(undefined);
    expect(blockingKind({ hook_event_name: 'Stop', session_id: 's' })).toBe(undefined);
  });

  it('blocks only on PermissionRequest for Codex (04 §2.11)', () => {
    expect(blockingKind(permission, 'codex')).toBe('permission');
    expect(
      blockingKind(
        { hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'AskUserQuestion' },
        'codex',
      ),
    ).toBe(undefined);
  });

  it('blocks only on BeforeTool for Gemini (04 §5.9)', () => {
    const beforeTool = { hook_event_name: 'BeforeTool', session_id: 's', tool_name: 'replace' };
    expect(blockingKind(beforeTool, 'gemini')).toBe('permission');
    expect(blockingKind(beforeTool)).toBe(undefined);
    expect(blockingKind(permission, 'gemini')).toBe(undefined);
    expect(blockingKind({ hook_event_name: 'AfterTool', session_id: 's' }, 'gemini')).toBe(
      undefined,
    );
  });

  it('records the agent on a held Codex request and in onEvent', () => {
    const store = createPendingStore({
      clock: { now: () => 1_000 },
      timer: idleTimer,
      random: seededRandom(3),
    });
    const agents: string[] = [];
    const handler = createHookDispatcher({ store, onEvent: (_input, agent) => agents.push(agent) });
    const signal = new AbortController().signal;
    void handler(permission, { hookTimeoutMs: 1_800_000, signal, agent: 'codex' });
    void handler({ ...permission, session_id: 's2' }, { hookTimeoutMs: 1_800_000, signal });
    const [codex, claude] = store.list();
    expect(codex?.agent).toBe('codex');
    expect(claude && 'agent' in claude).toBe(false);
    expect(agents).toEqual(['codex', 'claude-code']);
    store.releaseAll('shutdown');
  });

  it('fingerprints tool name and input', () => {
    expect(fingerprint(permission)).toBe('Bash\0{"command":"ls"}');
    expect(fingerprint({ hook_event_name: 'PermissionRequest', session_id: 's' })).toBe('\0null');
  });

  it('answers feed events at once with no output', async () => {
    const { handler, store, seen } = setup();
    const reply = await handler(
      { hook_event_name: 'PostToolUse', session_id: 's1' },
      { hookTimeoutMs: 5_000, signal: new AbortController().signal },
    );
    expect(reply).toEqual({ status: 204 });
    expect(store.list()).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it('returns the decision body for a resolved request', async () => {
    const { handler, store } = setup();
    const pending = handler(permission, {
      hookTimeoutMs: 1_800_000,
      signal: new AbortController().signal,
    });
    const [request] = store.list();
    expect(request).toMatchObject({ kind: 'permission', sessionId: 's1', payload: permission });
    const body = { hookSpecificOutput: { decision: { behavior: 'allow' } } };
    store.resolve(request!.id, body);
    await expect(pending).resolves.toEqual({ status: 200, body });
  });

  it('answers {} on a handoff and cancels when the hook disconnects', async () => {
    const { handler, store } = setup();
    const controller = new AbortController();
    const pending = handler(permission, { hookTimeoutMs: 1_800_000, signal: controller.signal });
    controller.abort();
    await expect(pending).resolves.toEqual({ status: 200, body: {} });
    expect(store.list()).toEqual([]);
  });

  describe('MCP forms (V3-A06)', () => {
    const form: HookInput = {
      hook_event_name: 'Elicitation',
      session_id: 's1',
      mcp_server_name: 'inventory',
      message: 'How many?',
      requested_schema: { type: 'object', properties: { count: { type: 'integer' } } },
    };
    const call = (signal = new AbortController().signal) => ({ hookTimeoutMs: 1_800_000, signal });
    const output = (action: string) => ({
      status: 200,
      body: { hookSpecificOutput: { hookEventName: 'Elicitation', action } },
    });

    it('holds a form as a question covering the server, message and schema', async () => {
      const { handler, store } = setup();
      expect(blockingKind(form)).toBe('question');
      expect(blockingKind(form, 'codex')).toBe(undefined);
      const pending = handler(form, call());
      const [request] = store.list();
      const { mcp_server_name, message, requested_schema } = form;
      const tool_input = { mcp_server_name, message, requested_schema };
      expect(request).toMatchObject({
        kind: 'question',
        fingerprint: `Elicitation\0${JSON.stringify(tool_input)}`,
        payload: { ...form, tool_name: 'Elicitation', tool_input },
      });
      store.resolve(request!.id, { ok: true });
      await expect(pending).resolves.toEqual({ status: 200, body: { ok: true } });
    });

    it('declines URL mode at once, but only while a phone can answer', async () => {
      const { handler, store } = setup();
      const url = { ...form, mode: 'url', url: 'https://example.invalid' };
      await expect(handler(url, call())).resolves.toEqual(output('decline'));
      expect(store.list()).toEqual([]);
      const unanswered = createHookDispatcher({ store, canAnswer: () => Promise.resolve(false) });
      await expect(unanswered(url, call())).resolves.toEqual({ status: 200, body: {} });
    });

    it('cancels at the deadline and hands off when the hook disconnects', async () => {
      const fire: (() => void)[] = [];
      const store = createPendingStore({
        clock: { now: () => 1_000 },
        timer: {
          after: (_ms, callback) => {
            fire.push(callback);
            return { cancel: () => undefined };
          },
        },
        random: seededRandom(5),
      });
      const handler = createHookDispatcher({ store });
      const expiring = handler(form, call());
      fire[0]!();
      await expect(expiring).resolves.toEqual(output('cancel'));
      const controller = new AbortController();
      const disconnected = handler(form, call(controller.signal));
      controller.abort();
      await expect(disconnected).resolves.toEqual({ status: 200, body: {} });
    });
  });

  it('answers with onDeadline at the deadline only (onExpire "deny", D10)', async () => {
    const fire: (() => void)[] = [];
    const timer: Timer = {
      after: (_ms, callback) => {
        fire.push(callback);
        return { cancel: () => undefined };
      },
    };
    const store = createPendingStore({
      clock: { now: () => 1_000 },
      timer,
      random: seededRandom(5),
    });
    const deny = { hookSpecificOutput: { decision: { behavior: 'deny' } } };
    const seen: string[] = [];
    const handler = createHookDispatcher({
      store,
      onDeadline: (request) => {
        seen.push(request.id);
        return deny;
      },
    });
    const expiring = handler(permission, {
      hookTimeoutMs: 1_800_000,
      signal: new AbortController().signal,
    });
    const [request] = store.list();
    fire[0]!();
    await expect(expiring).resolves.toEqual({ status: 200, body: deny });
    expect(seen).toEqual([request!.id]);

    const controller = new AbortController();
    const disconnected = handler(permission, {
      hookTimeoutMs: 1_800_000,
      signal: controller.signal,
    });
    controller.abort();
    await expect(disconnected).resolves.toEqual({ status: 200, body: {} });
    expect(seen).toHaveLength(1);
  });

  it('AC: while paused a held request is answered at once with no decision (M1-03)', async () => {
    const store = createPendingStore({
      clock: { now: () => 1_000 },
      timer: idleTimer,
      random: seededRandom(6),
    });
    const added: string[] = [];
    let paused = true;
    const handler = createHookDispatcher({
      store: {
        ...store,
        register: (input) => {
          added.push(input.kind);
          return store.register(input);
        },
      },
      paused: () => Promise.resolve(paused),
    });
    const context = { hookTimeoutMs: 1_800_000, signal: new AbortController().signal };
    const question: HookInput = {
      hook_event_name: 'PreToolUse',
      session_id: 's1',
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [] },
    };
    await expect(handler(permission, context)).resolves.toEqual({ status: 200, body: {} });
    await expect(handler(question, context)).resolves.toEqual({ status: 200, body: {} });
    // Never registered: no phone sees it, no doorbell rings.
    expect(added).toEqual([]);
    expect(store.list()).toEqual([]);
    // Feed events are unaffected.
    await expect(handler({ hook_event_name: 'Stop', session_id: 's1' }, context)).resolves.toEqual({
      status: 204,
    });

    // `remotectl resume`: the next hook is held again, without a restart.
    paused = false;
    const held = handler(permission, context);
    await vi.waitFor(() => expect(store.list()).toHaveLength(1));
    expect(added).toEqual(['permission']);
    store.releaseAll('shutdown');
    await expect(held).resolves.toEqual({ status: 200, body: {} });
  });

  it('holds the request when the pause check fails', async () => {
    const store = createPendingStore({
      clock: { now: () => 1_000 },
      timer: idleTimer,
      random: seededRandom(7),
    });
    const handler = createHookDispatcher({
      store,
      paused: () => Promise.reject(new Error('EACCES')),
    });
    const held = handler(permission, {
      hookTimeoutMs: 1_800_000,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(store.list()).toHaveLength(1));
    const body = { hookSpecificOutput: { decision: { behavior: 'allow' } } };
    store.resolve(store.list()[0]!.id, body);
    await expect(held).resolves.toEqual({ status: 200, body });
  });

  it('hands off immediately when no phone can answer (RV-AGT-01)', async () => {
    const store = createPendingStore({
      clock: { now: () => 1_000 },
      timer: idleTimer,
      random: seededRandom(8),
    });
    let answerable = false;
    let handedOff = 0;
    const handler = createHookDispatcher({
      store,
      canAnswer: () => Promise.resolve(answerable),
      onNoAnswerer: () => (handedOff += 1),
    });
    const context = { hookTimeoutMs: 1_800_000, signal: new AbortController().signal };
    await expect(handler(permission, context)).resolves.toEqual({ status: 200, body: {} });
    expect(store.list()).toEqual([]);
    expect(handedOff).toBe(1);
    // Feed events never ask.
    await expect(handler({ hook_event_name: 'Stop', session_id: 's1' }, context)).resolves.toEqual({
      status: 204,
    });
    expect(handedOff).toBe(1);

    // A phone paired: the next hook is held again.
    answerable = true;
    const held = handler(permission, context);
    await vi.waitFor(() => expect(store.list()).toHaveLength(1));
    store.releaseAll('shutdown');
    await expect(held).resolves.toEqual({ status: 200, body: {} });
    expect(handedOff).toBe(1);
  });

  it('holds the request when the answerability check fails', async () => {
    const store = createPendingStore({
      clock: { now: () => 1_000 },
      timer: idleTimer,
      random: seededRandom(9),
    });
    const handler = createHookDispatcher({
      store,
      canAnswer: () => Promise.reject(new Error('EACCES')),
    });
    const held = handler(permission, {
      hookTimeoutMs: 1_800_000,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(store.list()).toHaveLength(1));
    store.releaseAll('shutdown');
    await expect(held).resolves.toEqual({ status: 200, body: {} });
  });

  it('hands off at once when the signal is already aborted', async () => {
    const { handler } = createHookDispatcherWithoutListener();
    const controller = new AbortController();
    controller.abort();
    await expect(
      handler(permission, { hookTimeoutMs: 1_800_000, signal: controller.signal }),
    ).resolves.toEqual({ status: 200, body: {} });
  });
});

function createHookDispatcherWithoutListener() {
  const store = createPendingStore({
    clock: { now: () => 1_000 },
    timer: idleTimer,
    random: seededRandom(4),
  });
  return { handler: createHookDispatcher({ store }) };
}
