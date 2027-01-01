import { generateX25519KeyPair, webCryptoRandom } from '@remote-control/crypto';
import {
  DECISION_TTL_SECONDS,
  HANDSHAKE_TAG,
  REVOKED_CLOSE_CODE,
  VERSION_TABLE,
} from '@remote-control/protocol';
import type {
  AgentMessage,
  ApprovalRequest,
  CanonicalDecision,
  Machine,
  Question,
  Session,
} from '@remote-control/protocol';
import { describe, expect, it, vi } from 'vitest';

import type { RelayState } from '../auth/relay-api.js';
import type { PairedMachine } from '../pairing/key-store.js';
import { createManualTimer } from '../test-timer.js';
import { fromBase64 } from './envelope.js';
import { fakeSockets } from './fake-socket.js';
import type { FakeSocket } from './fake-socket.js';
import {
  bindLifecycle,
  createRealtimeClient,
  DIFF_TIMEOUT_MS,
  PAIRING_TIMEOUT_MS,
  POLL_INTERVAL_MS,
} from './realtime-client.js';
import { BACKOFF_MIN_MS } from './relay-socket.js';
import { createRealtimeStore, diffKey, pendingRequests } from './realtime-store.js';
import { createTestAgent } from './test-agent.js';

const FIRST_RETRY_MAX_MS = BACKOFF_MIN_MS * 1.2;
const USER = '0d6f8a52-3c5e-4f0b-9a4e-000000000000';
const PHONE = '0d6f8a52-3c5e-4f0b-9a4e-111111111111';
const AGENT = '0d6f8a52-3c5e-4f0b-9a4e-222222222222';
const OTHER = '0d6f8a52-3c5e-4f0b-9a4e-333333333333';
const RID = '7a1b2c3d-4e5f-4a6b-8c7d-000000000001';
const RID2 = '7a1b2c3d-4e5f-4a6b-8c7d-000000000002';
const HASH = 'a'.repeat(64);
const ASSERTION = {
  credentialId: 'cred',
  authenticatorData: 'auth',
  clientDataJSON: 'client',
  signature: 'sig',
};

// Pairing starts outside the frame queue. Wait for the actual outbound message
// before responding, replacing the attempt or advancing the simulated deadline.
async function pairingFrames(socket: FakeSocket, count: number): Promise<void> {
  await expect
    .poll(() =>
      socket
        .of('data')
        .filter(
          (frame) =>
            frame.to === AGENT &&
            frame.cls === 'control' &&
            fromBase64(frame.payload)[0] === HANDSHAKE_TAG.pairing,
        ),
    )
    .toHaveLength(count);
}

function approval(id: string): ApprovalRequest {
  return {
    id,
    sessionId: '5e5e5e5e-0000-4000-8000-000000000001',
    requestHash: HASH,
    toolLabel: 'Run a command',
    toolName: 'Bash',
    content: 'pnpm test',
    truncated: false,
    suggestions: [],
    expiresAt: Date.UTC(2026, 9, 1, 0, 5),
    alwaysSupported: true,
  };
}

const MACHINE: Machine = {
  id: AGENT,
  name: 'Studio Mac',
  platform: 'darwin',
  agentVersion: '0.1.0',
  agents: [],
};

async function setup(options: { visible?: () => boolean; state?: () => Promise<RelayState> } = {}) {
  const timer = createManualTimer();
  const sockets = fakeSockets();
  const store = createRealtimeStore();
  const keyPair = await generateX25519KeyPair(webCryptoRandom);
  const errors: unknown[] = [];
  const agent = await createTestAgent({
    deviceId: AGENT,
    userId: USER,
    phoneDeviceId: PHONE,
    phonePublicKey: () => keyPair.publicKey,
    now: () => timer.now(),
  });
  let paired: PairedMachine[] = [
    { deviceId: AGENT, name: 'Mac', publicKey: agent.keyPair.publicKey, pairedAt: 1 },
  ];
  const state = vi.fn(
    options.state ??
      (() =>
        Promise.resolve<RelayState>({
          relayTs: timer.now() + 1_000,
          cursor: 1,
          devices: [
            {
              deviceId: AGENT,
              kind: 'agent',
              name: 'Mac',
              online: true,
              lastSeen: 42,
              revoked: false,
            },
            {
              deviceId: OTHER,
              kind: 'agent',
              name: 'x',
              online: true,
              lastSeen: null,
              revoked: false,
            },
          ],
        })),
  );
  const client = createRealtimeClient({
    url: 'wss://rc.example.test/ws',
    createSocket: sockets.create,
    timer,
    random: webCryptoRandom,
    version: '0.0.0-test',
    relay: { state },
    keyStore: {
      machines: () => Promise.resolve(paired),
      removeMachine: (deviceId: string) => {
        paired = paired.filter((machine) => machine.deviceId !== deviceId);
        return Promise.resolve();
      },
    },
    identity: { userId: USER, deviceId: PHONE, keyPair },
    store,
    ...(options.visible === undefined ? {} : { isVisible: options.visible }),
    onError: (error) => errors.push(error),
  });
  /** Opens the socket with the agent online and waits for the first KK message. */
  const beginHandshake = async (socket?: FakeSocket): Promise<FakeSocket> => {
    const current = socket ?? sockets.last;
    current.open();
    current.helloOk(PHONE, timer.now() + 500, [
      { deviceId: AGENT, kind: 'agent', name: 'Mac', online: true, lastSeen: timer.now() },
    ]);
    // Wait for the phone's asynchronous handshake before consuming it exactly once.
    await vi.waitFor(
      () => {
        const sent = current
          .of('data')
          .some(
            (frame) =>
              frame.to === AGENT &&
              frame.cls === 'control' &&
              fromBase64(frame.payload)[0] === HANDSHAKE_TAG.kk,
          );
        expect(sent).toBe(true);
      },
      { interval: 5, timeout: 2000 },
    );
    return current;
  };
  const connect = async (socket?: FakeSocket): Promise<FakeSocket> => {
    const current = await beginHandshake(socket);
    await agent.acceptKk(current);
    await client.framesProcessed();
    return current;
  };
  return {
    timer,
    sockets,
    store,
    agent,
    client,
    errors,
    state,
    connect,
    beginHandshake,
    setPaired: (machines: PairedMachine[]) => {
      paired = machines;
    },
    paired: () => paired,
  };
}

function decision(timerNow: number, kind: CanonicalDecision['kind'] = 'allow'): CanonicalDecision {
  const issuedAt = Math.floor(timerNow / 1000);
  return {
    v: VERSION_TABLE.v,
    kind,
    request_id: RID,
    request_hash: HASH,
    payload: null,
    issued_at: issuedAt,
    expires_at: issuedAt + DECISION_TTL_SECONDS,
    phone_device_id: PHONE,
    agent_device_id: AGENT,
  };
}

describe('realtime client', () => {
  it('opens a KK session per machine and decrypts agent messages into the store', async () => {
    const t = await setup();
    await t.client.start();
    expect(t.store.getState().machines[AGENT]).toMatchObject({ name: 'Mac', session: 'none' });
    const socket = t.sockets.last;
    socket.open();
    socket.helloOk(PHONE, t.timer.now() + 500, [
      { deviceId: AGENT, kind: 'agent', name: 'Mac', online: true, lastSeen: 7 },
      { deviceId: OTHER, kind: 'agent', name: 'Unpaired', online: true, lastSeen: 1 },
    ]);
    await t.client.framesProcessed();
    expect(t.store.getState()).toMatchObject({
      connection: 'open',
      relayOffset: 500,
      confirmedAt: t.timer.now() + 500,
    });
    expect(t.store.getState().machines[AGENT]).toMatchObject({
      online: true,
      lastSeen: 7,
      session: 'handshaking',
    });
    // One KK message, to the paired machine only.
    expect(socket.of('data').map((frame) => frame.to)).toEqual([AGENT]);

    await t.agent.acceptKk(socket);
    await t.client.framesProcessed();
    expect(t.store.getState().machines[AGENT]?.session).toBe('open');
    // Nothing decrypted yet: the relay's presence alone never counts as "heard" (W-S14).
    expect(t.store.getState().machines[AGENT]?.lastHeard).toBeUndefined();

    await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 }, 'request');
    await t.agent.send(socket, { t: 'snapshot', machine: MACHINE, sessions: [], pending: [RID] });
    await t.client.framesProcessed();
    const state = t.store.getState();
    expect(state.machines[AGENT]).toMatchObject({ name: 'Studio Mac', machine: MACHINE });
    expect(state.machines[AGENT]?.lastHeard).toBe(t.timer.now());
    expect(pendingRequests(state)).toEqual([
      {
        machineId: AGENT,
        request: approval(RID),
        deadline: t.timer.now() + 60_000,
        status: 'pending',
      },
    ]);
    // Every data frame from the agent is acked: msg2, request, snapshot.
    expect(socket.of('ack').flatMap((ack) => ack.ids)).toHaveLength(3);
    expect(t.errors).toEqual([]);
  });

  it('applies snapshots, resolutions, expiries and decision results', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
    await t.agent.send(socket, { t: 'request', request: approval(RID2), ttlMs: 60_000 });
    await t.agent.send(socket, { t: 'snapshot', machine: MACHINE, sessions: [], pending: [RID2] });
    await t.client.framesProcessed();
    expect(Object.keys(t.store.getState().requests)).toEqual([RID2]);
    expect(t.store.getState().machines[AGENT]?.history).toBeNull();

    const history = [
      {
        project: 'api',
        sessions: 1,
        toolCalls: 2,
        approvals: 1,
        denials: 0,
        activeMs: 60_000,
        lastActiveAt: 5,
      },
    ];
    await t.agent.send(socket, { t: 'history', projects: history });
    await t.client.framesProcessed();
    expect(t.store.getState().machines[AGENT]?.history).toEqual(history);

    await t.agent.send(socket, { t: 'decision_result', requestId: RID2, result: 'accepted' });
    await t.agent.send(socket, { t: 'resolved', requestId: RID2, outcome: 'allow' });
    await t.client.framesProcessed();
    expect(t.store.getState().requests[RID2]).toMatchObject({
      status: 'resolved',
      outcome: 'allow',
      result: { result: 'accepted' },
    });

    await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 1_000 });
    await t.agent.send(socket, { t: 'expired', requestId: RID });
    // Updates for a request the phone never saw change nothing.
    await t.agent.send(socket, { t: 'expired', requestId: '7a1b2c3d-4e5f-4a6b-8c7d-0000000000ff' });
    await t.client.framesProcessed();
    expect(t.store.getState().requests[RID]?.status).toBe('expired');
    expect(Object.keys(t.store.getState().requests)).toHaveLength(2);
  });

  it('stores a question as a question view and resolves it as answered (M1-01)', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    const question: Question = {
      id: RID,
      sessionId: '5e5e5e5e-0000-4000-8000-000000000001',
      requestHash: HASH,
      expiresAt: 0,
      questions: [{ text: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multi: false }],
    };
    await t.agent.send(socket, { t: 'question', question, ttlMs: 30_000 });
    await t.client.framesProcessed();
    expect(t.store.getState().requests[RID]).toEqual({
      machineId: AGENT,
      kind: 'question',
      request: question,
      deadline: t.timer.now() + 30_000,
      status: 'pending',
    });
    await t.agent.send(socket, { t: 'resolved', requestId: RID, outcome: 'answer' });
    await t.client.framesProcessed();
    expect(t.store.getState().requests[RID]).toMatchObject({
      kind: 'question',
      status: 'resolved',
      outcome: 'answer',
    });
  });

  it('ignores doorbells, unknown senders and frames outside a session', async () => {
    const t = await setup();
    await t.client.start();
    const socket = t.sockets.last;
    socket.open();
    socket.helloOk(PHONE, t.timer.now(), []);
    await t.client.framesProcessed();
    socket.receive(t.agent.envelope('request', new Uint8Array(0)));
    // Ciphertext before any session, a KK reply nobody asked for, an unknown tag.
    socket.receive(t.agent.envelope('event', new Uint8Array([1, 2, 3])));
    socket.receive(t.agent.envelope('control', new Uint8Array([0x01, 9, 9])));
    socket.receive(t.agent.envelope('control', new Uint8Array([0x02, 9, 9])));
    socket.receive(t.agent.envelope('control', new Uint8Array([0x7f])));
    socket.receive({ ...t.agent.envelope('event', new Uint8Array([1])), from: OTHER });
    socket.receive({ v: 1, kind: 'presence', deviceId: OTHER, online: true, at: t.timer.now() });
    await t.client.framesProcessed();
    expect(t.store.getState().requests).toEqual({});
    expect(t.store.getState().machines[AGENT]?.session).toBe('none');
    expect(t.errors).toEqual([]);
  });

  it('re-handshakes after a frame fails to decrypt', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    const kkBefore = socket.of('data').length;
    const bad = t.agent.envelope('event', new Uint8Array(64));
    socket.receive(bad);
    await t.client.framesProcessed();
    expect(t.errors).toHaveLength(1);
    expect(t.store.getState().machines[AGENT]?.session).toBe('handshaking');
    expect(socket.of('data').length).toBe(kkBefore + 1);
    expect(socket.of('ack').flatMap((ack) => ack.ids)).not.toContain(bad.id);
  });

  it('prunes resolved requests after one hour but keeps pending requests', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
    await t.agent.send(socket, { t: 'request', request: approval(RID2), ttlMs: 60_000 });
    await t.agent.send(socket, { t: 'resolved', requestId: RID, outcome: 'allow' });
    await t.client.framesProcessed();
    t.timer.advance(3_599_999);
    expect(t.store.getState().requests[RID]?.status).toBe('resolved');
    t.timer.advance(1);
    expect(Object.keys(t.store.getState().requests)).toEqual([RID2]);
  });

  it('follows agent presence: offline drops the session, online runs KK again', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    const at = t.timer.now() + 900;
    socket.receive({ v: 1, kind: 'presence', deviceId: AGENT, online: false, at });
    await t.client.framesProcessed();
    expect(t.store.getState().machines[AGENT]).toMatchObject({
      online: false,
      lastSeen: at,
      session: 'none',
    });
    expect(t.store.getState().confirmedAt).toBe(at);

    socket.receive({ v: 1, kind: 'presence', deviceId: AGENT, online: true, at: at + 1 });
    await t.client.framesProcessed();
    expect(t.store.getState().machines[AGENT]?.session).toBe('handshaking');
    await t.agent.acceptKk(socket);
    await t.client.framesProcessed();
    expect(t.store.getState().machines[AGENT]?.session).toBe('open');
  });

  it('records the relay offset from pongs', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    socket.receive({ v: 1, kind: 'pong', t: t.timer.now(), relayTs: t.timer.now() - 2_000 });
    await t.client.framesProcessed();
    expect(t.store.getState()).toMatchObject({
      relayOffset: -2_000,
      confirmedAt: t.timer.now() - 2_000,
    });
  });

  it('ignores frames the relay does not send after hello_ok', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    const before = t.store.getState();
    socket.receive({ v: 1, kind: 'ping', t: t.timer.now() });
    await t.client.framesProcessed();
    expect(t.store.getState()).toEqual(before);
  });

  describe('decisions', () => {
    it('restarts KK after ten seconds without a reply and flushes once on success', async () => {
      const t = await setup();
      await t.client.start();
      const made = decision(t.timer.now());
      t.client.decide(AGENT, made);
      const socket = await t.beginHandshake();
      t.timer.advance(9_999);
      await t.client.framesProcessed();
      expect(socket.of('data')).toHaveLength(1);
      t.timer.advance(1);
      await vi.waitFor(() => expect(socket.of('data')).toHaveLength(2));
      const [first, retry] = socket.of('data');
      expect(retry!.payload).not.toBe(first!.payload);
      await t.agent.acceptKk(socket);
      await vi.waitFor(() => expect(socket.of('data')).toHaveLength(3));
      await expect(t.agent.read(socket.of('data')[2]!)).resolves.toEqual({
        t: 'decision',
        decision: made,
      });
      t.timer.advance(10_000);
      await t.client.framesProcessed();
      expect(socket.of('data')).toHaveLength(3);
      expect(t.store.getState().machines[AGENT]?.session).toBe('open');
    });

    it('backs off repeated KK timeouts and cancels the pending retry on offline presence', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.beginHandshake();
      t.timer.advance(10_000);
      await vi.waitFor(() => expect(socket.of('data')).toHaveLength(2));
      t.timer.advance(10_000);
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]?.session).toBe('none');
      socket.receive({ v: 1, kind: 'presence', deviceId: AGENT, online: false, at: t.timer.now() });
      t.timer.advance(BACKOFF_MIN_MS);
      await t.client.framesProcessed();
      expect(socket.of('data')).toHaveLength(2);
      expect(t.errors).toEqual([]);
    });

    it.each([-400_000, 400_000])(
      'checks decision expiry with a relay offset of %i ms',
      async (offset) => {
        const t = await setup();
        await t.client.start();
        const socket = await t.connect();
        const now = t.timer.now();
        const relayTs = now + offset;
        socket.receive({ v: 1, kind: 'pong', t: now, relayTs });
        const fresh = decision(relayTs);
        const expired = {
          ...decision(relayTs - (DECISION_TTL_SECONDS + 1) * 1000),
          request_id: RID2,
        };
        t.client.decide(AGENT, expired);
        t.client.decide(AGENT, fresh);
        await t.client.framesProcessed();
        const commands = socket.of('data').filter((frame) => frame.cls === 'command');
        expect(commands).toHaveLength(1);
        await expect(t.agent.read(commands[0]!)).resolves.toMatchObject({ decision: fresh });
      },
    );

    it('queues until the session opens, then sends with the decision hash', async () => {
      const t = await setup();
      await t.client.start();
      const made = decision(t.timer.now());
      t.client.decide(AGENT, made, { decisionHash: HASH });
      await t.client.framesProcessed();
      const socket = await t.connect();
      const commands = socket.of('data').filter((frame) => frame.cls === 'command');
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({ to: AGENT, from: PHONE, decisionHash: HASH });
      await expect(t.agent.read(commands[0]!)).resolves.toEqual({ t: 'decision', decision: made });
    });

    it('seals the passkey assertion into the decision for the agent to check (M2-03)', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      const made = decision(t.timer.now());
      t.client.decide(AGENT, made, { decisionHash: HASH, assertion: ASSERTION });
      await t.client.framesProcessed();
      const [sent] = socket.of('data').filter((frame) => frame.cls === 'command');
      expect(sent).toMatchObject({ decisionHash: HASH });
      await expect(t.agent.read(sent!)).resolves.toEqual({
        t: 'decision',
        decision: made,
        assertion: ASSERTION,
      });
    });

    it('seals a device signature with no decision hash in the head (M4-04)', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      const made = decision(t.timer.now());
      t.client.decide(AGENT, made, { deviceSignature: 'MEUC' });
      await t.client.framesProcessed();
      const [sent] = socket.of('data').filter((frame) => frame.cls === 'command');
      expect(sent).not.toHaveProperty('decisionHash');
      await expect(t.agent.read(sent!)).resolves.toEqual({
        t: 'decision',
        decision: made,
        deviceSignature: 'MEUC',
      });
    });

    it('re-sends an unacked decision on the next session with a new envelope', async () => {
      const t = await setup();
      await t.client.start();
      const first = await t.connect();
      t.client.decide(AGENT, decision(t.timer.now(), 'deny'));
      await t.client.framesProcessed();
      const sent = first.of('data').filter((frame) => frame.cls === 'command');
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toHaveProperty('decisionHash');

      first.onclose?.({});
      expect(t.store.getState().machines[AGENT]?.session).toBe('none');
      t.timer.advance(FIRST_RETRY_MAX_MS);
      const second = await t.connect(t.sockets.last);
      const resent = second.of('data').filter((frame) => frame.cls === 'command');
      expect(resent).toHaveLength(1);
      expect(resent[0]?.id).not.toBe(sent[0]?.id);
      await expect(t.agent.read(resent[0]!)).resolves.toMatchObject({ decision: { kind: 'deny' } });

      // The agent's ack retires it: a third session sends nothing.
      second.receive({ v: 1, kind: 'ack', ids: [resent[0]!.id] });
      await t.client.framesProcessed();
      second.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      const third = await t.connect(t.sockets.last);
      expect(third.of('data').filter((frame) => frame.cls === 'command')).toEqual([]);
    });

    it('drops decisions that expired, were answered, or the relay refused', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
      await t.client.framesProcessed();

      t.client.decide(AGENT, decision(t.timer.now()), { decisionHash: HASH });
      await t.client.framesProcessed();
      const [command] = socket.of('data').filter((frame) => frame.cls === 'command');
      socket.receive({ v: 1, kind: 'ack', ids: ['01a0f4c2-c400-7fff-bfff-ffffffffffff'] });
      socket.receive({ v: 1, kind: 'error', code: 'unverified', ref: command!.id, message: 'no' });
      await t.client.framesProcessed();
      expect(t.store.getState().requests[RID]?.relayError).toBe('unverified');

      // An answered decision is not re-sent.
      t.client.decide(AGENT, decision(t.timer.now()), { decisionHash: HASH });
      await t.client.framesProcessed();
      await t.agent.send(socket, {
        t: 'decision_result',
        requestId: RID,
        result: 'rejected',
        reason: 'too_late',
      });
      await t.client.framesProcessed();
      socket.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      let next = await t.connect(t.sockets.last);
      expect(next.of('data').filter((frame) => frame.cls === 'command')).toEqual([]);

      // One past its `expires_at` is dropped instead of sent.
      t.client.decide(AGENT, decision(t.timer.now() - (DECISION_TTL_SECONDS + 1) * 1000));
      await t.client.framesProcessed();
      next.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      next = await t.connect(t.sockets.last);
      expect(next.of('data').filter((frame) => frame.cls === 'command')).toEqual([]);
    });

    it.each([
      ['allow', 'allow'],
      ['always', 'allow'],
      ['deny', 'deny'],
    ] as const)('resolves its own accepted %s as %s', async (kind, outcome) => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
      await t.client.framesProcessed();

      // `resolved` goes to the other phones only: the acceptance ends it here.
      t.client.decide(AGENT, decision(t.timer.now(), kind), { decisionHash: HASH });
      await t.client.framesProcessed();
      // The relay's ack comes first and empties the outbox.
      const [command] = socket.of('data').filter((frame) => frame.cls === 'command');
      socket.receive({ v: 1, kind: 'ack', ids: [command!.id] });
      await t.agent.send(socket, { t: 'decision_result', requestId: RID, result: 'accepted' });
      await t.client.framesProcessed();
      expect(t.store.getState().requests[RID]).toMatchObject({ status: 'resolved', outcome });
    });

    it('leaves a request pending when its decision is rejected or released', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
      await t.agent.send(socket, { t: 'request', request: approval(RID2), ttlMs: 60_000 });
      await t.client.framesProcessed();

      t.client.decide(AGENT, decision(t.timer.now()), { decisionHash: HASH });
      await t.client.framesProcessed();
      await t.agent.send(socket, {
        t: 'decision_result',
        requestId: RID,
        result: 'rejected',
        reason: 'already_resolved',
      });
      // Not this phone's decision (sent before a reload): nothing to infer.
      await t.agent.send(socket, { t: 'decision_result', requestId: RID2, result: 'accepted' });
      await t.client.framesProcessed();
      expect(t.store.getState().requests[RID]?.status).toBe('pending');
      expect(t.store.getState().requests[RID2]?.status).toBe('pending');
    });

    it('drops a decision when the agent resolves or expires its request', async () => {
      const t = await setup();
      await t.client.start();
      t.client.decide(AGENT, decision(t.timer.now()), { decisionHash: HASH });
      t.client.decide(
        AGENT,
        { ...decision(t.timer.now()), request_id: RID2 },
        { decisionHash: HASH },
      );
      // Another machine's queue is untouched by this machine's session.
      t.client.decide(OTHER, {
        ...decision(t.timer.now()),
        request_id: '7a1b2c3d-4e5f-4a6b-8c7d-0000000000ff',
      });
      const socket = t.sockets.last;
      socket.open();
      socket.helloOk(PHONE, t.timer.now(), [
        { deviceId: AGENT, kind: 'agent', name: 'Mac', online: true, lastSeen: 1 },
      ]);
      await t.client.framesProcessed();
      // Messages ahead of the flush cannot exist: msg2 flushes. So retire them first.
      await t.agent.acceptKk(socket);
      await t.client.framesProcessed();
      await t.agent.send(socket, { t: 'resolved', requestId: RID, outcome: 'withdrawn' });
      await t.agent.send(socket, { t: 'expired', requestId: RID2 });
      await t.client.framesProcessed();
      expect(socket.of('data').filter((frame) => frame.cls === 'command')).toHaveLength(2);
      socket.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      const next = await t.connect(t.sockets.last);
      expect(next.of('data').filter((frame) => frame.cls === 'command')).toEqual([]);
    });
  });

  describe('commands (M1-04)', () => {
    const REPO = { id: 'repo-api', machineId: AGENT, name: 'api', path: '/code/api' };

    it('stores repositories from the snapshot and keeps the pending requests it lists', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      await t.agent.send(socket, { t: 'snapshot', machine: MACHINE, sessions: [], pending: [] });
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]?.repositories).toEqual([]);

      await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
      await t.agent.send(socket, { t: 'request', request: approval(RID2), ttlMs: 60_000 });
      const snapshot: AgentMessage = {
        t: 'snapshot',
        machine: MACHINE,
        sessions: [],
        pending: [RID, RID2],
        repositories: [REPO],
      };
      await t.agent.send(socket, snapshot);
      // A re-sent snapshot (reconnect, resync) drops nothing still pending.
      await t.agent.send(socket, snapshot);
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]?.repositories).toEqual([REPO]);
      expect(Object.keys(t.store.getState().requests).sort()).toEqual([RID, RID2]);
      expect(pendingRequests(t.store.getState())).toHaveLength(2);
    });

    it('stores the paired phones and hook facts from the snapshot (M1-07)', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      await t.agent.send(socket, { t: 'snapshot', machine: MACHINE, sessions: [], pending: [] });
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]).toMatchObject({ devices: [] });
      expect(t.store.getState().machines[AGENT]?.hooksInstalled).toBeUndefined();

      const devices = [{ id: AGENT, name: 'iPhone', pairedAt: 1_791_764_990_000 }];
      await t.agent.send(socket, {
        t: 'snapshot',
        machine: MACHINE,
        sessions: [],
        pending: [],
        repositories: [{ ...REPO, hookSeen: true }],
        devices,
        hooksInstalled: true,
      });
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]).toMatchObject({
        devices,
        hooksInstalled: true,
        repositories: [{ ...REPO, hookSeen: true }],
      });
    });

    it('sends a start, tracks it, and records the accepted session id', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      const message = {
        t: 'start',
        start: { machineId: AGENT, repositoryId: REPO.id, prompt: 'Fix it' },
        decision: { ...decision(t.timer.now(), 'start'), payload: REPO.id },
      } as const;
      t.client.command(AGENT, message, { decisionHash: HASH });
      await t.client.framesProcessed();
      expect(t.store.getState().commands[RID]).toEqual({
        machineId: AGENT,
        kind: 'start',
        target: REPO.id,
        text: 'Fix it',
      });
      const [sent] = socket.of('data').filter((frame) => frame.cls === 'command');
      expect(sent).toMatchObject({ to: AGENT, decisionHash: HASH });
      await expect(t.agent.read(sent!)).resolves.toEqual(message);

      await t.agent.send(socket, {
        t: 'decision_result',
        requestId: RID,
        result: 'accepted',
        sessionId: 's-new',
      });
      await t.client.framesProcessed();
      expect(t.store.getState().commands[RID]?.result).toEqual({
        t: 'decision_result',
        requestId: RID,
        result: 'accepted',
        sessionId: 's-new',
      });
    });

    it('refuses everything but Allow and Deny for a requester (ADR 0019)', async () => {
      const t = await setup();
      t.setPaired(t.paired().map((machine) => ({ ...machine, role: 'requester' })));
      await t.client.start();
      const socket = await t.connect();
      const sent = socket.of('data').length;
      const now = t.timer.now();
      const start = {
        t: 'start',
        start: { machineId: AGENT, repositoryId: REPO.id, prompt: 'Fix it' },
        decision: { ...decision(now, 'start'), payload: REPO.id },
      } as const;
      const refused = 'A requester takes only Allow or Deny';
      expect(() => t.client.command(AGENT, start, { decisionHash: HASH })).toThrow(refused);
      expect(() => t.client.decide(AGENT, decision(now, 'always'))).toThrow(refused);
      expect(() => t.client.decide(AGENT, decision(now, 'terminal'))).toThrow(refused);
      expect(() => t.client.requestDiff(AGENT, 's-1', 'a.ts')).toThrow(refused);
      await t.client.framesProcessed();
      expect(socket.of('data')).toHaveLength(sent);
      expect(t.store.getState().commands).toEqual({});

      t.client.decide(AGENT, decision(now));
      await t.client.framesProcessed();
      expect(socket.of('data')).toHaveLength(sent + 1);
    });

    it('records an instruction rejection and a relay error', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      const instruct = (id: string) =>
        ({
          t: 'instruct',
          instruction: { sessionId: 's-1', text: 'Next' },
          decision: { ...decision(t.timer.now(), 'instruct'), request_id: id, payload: 'Next' },
        }) as const;
      t.client.command(AGENT, instruct(RID));
      t.client.command(AGENT, instruct(RID2));
      await t.client.framesProcessed();
      expect(t.store.getState().commands[RID]).toMatchObject({ kind: 'instruct', target: 's-1' });
      await t.agent.send(socket, {
        t: 'decision_result',
        requestId: RID,
        result: 'rejected',
        reason: 'follow_up_unsupported',
      });
      // The last frame carries the second command.
      const second = socket
        .of('data')
        .filter((frame) => frame.cls === 'command')
        .at(-1)!;
      socket.receive({ v: 1, kind: 'error', code: 'rate_limited', ref: second.id, message: 'no' });
      await t.client.framesProcessed();
      expect(t.store.getState().commands[RID]?.result).toMatchObject({
        result: 'rejected',
        reason: 'follow_up_unsupported',
      });
      expect(t.store.getState().commands[RID2]?.relayError).toBe('rate_limited');
    });

    it('marks a command that expired in the outbox instead of sending it', async () => {
      const t = await setup();
      await t.client.start();
      t.client.command(AGENT, {
        t: 'start',
        start: { machineId: AGENT, repositoryId: REPO.id, prompt: 'Late' },
        decision: {
          ...decision(t.timer.now() - (DECISION_TTL_SECONDS + 1) * 1000, 'start'),
          payload: REPO.id,
        },
      });
      const socket = await t.connect();
      expect(socket.of('data').filter((frame) => frame.cls === 'command')).toEqual([]);
      expect(t.store.getState().commands[RID]?.relayError).toBe('expired');
      expect(t.store.getState().commands[RID]?.expiredAfterSend).toBeUndefined();
    });

    it('flags an unconfirmed Start without retrying it after expiry', async () => {
      const t = await setup();
      await t.client.start();
      const first = await t.connect();
      // Two seconds remain before expiry. The computer sees the request, but
      // the connection drops before either the ack or the result reaches us.
      const issued = t.timer.now() - (DECISION_TTL_SECONDS - 2) * 1000;
      t.client.command(AGENT, {
        t: 'start',
        start: { machineId: AGENT, repositoryId: REPO.id, prompt: 'Go' },
        decision: { ...decision(issued, 'start'), payload: REPO.id },
      });
      await t.client.framesProcessed();
      const sent = first.of('data').filter((frame) => frame.cls === 'command');
      expect(sent).toHaveLength(1);
      await expect(t.agent.read(sent[0]!)).resolves.toMatchObject({ t: 'start' });

      first.onclose?.({});
      t.timer.advance(2_000);
      const next = await t.connect(t.sockets.last);
      expect(next.of('data').filter((frame) => frame.cls === 'command')).toEqual([]);
      const view = t.store.getState().commands[RID];
      expect(view?.expiredAfterSend).toBe(true);
      expect(view?.relayError).toBeUndefined();
      expect(view?.result).toBeUndefined();

      await t.agent.send(next, {
        t: 'decision_result',
        requestId: RID,
        result: 'accepted',
        sessionId: 'later',
      });
      await t.client.framesProcessed();
      expect(t.store.getState().commands[RID]?.result).toMatchObject({
        result: 'accepted',
        sessionId: 'later',
      });
    });
  });

  describe('live feed (M1-05)', () => {
    const session = (id: string, feedSeq?: number): Session => ({
      id,
      machineId: AGENT,
      repositoryId: null,
      agent: 'claude-code',
      state: 'working',
      statusText: 'Working',
      lastPrompt: 'Go',
      lastAnswer: null,
      steps: ['Run a command: ls'],
      changedFiles: [],
      ...(feedSeq === undefined ? {} : { feedSeq }),
    });

    it('applies events newer than the snapshot, once, and ignores unknown sessions', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      await t.agent.send(socket, {
        t: 'snapshot',
        machine: MACHINE,
        sessions: [session('s1', 2), session('s2')],
        pending: [],
      });
      const sessions = () => t.store.getState().machines[AGENT]!.sessions;
      // Seq 2 is already in the snapshot.
      await t.agent.send(socket, {
        t: 'event',
        sessionId: 's1',
        seq: 2,
        event: { kind: 'compact' },
      });
      await t.agent.send(socket, {
        t: 'event',
        sessionId: 's1',
        seq: 3,
        event: { kind: 'stop', text: 'Done' },
      });
      await t.agent.send(socket, {
        t: 'event',
        sessionId: 's2',
        seq: 1,
        event: { kind: 'compact' },
      });
      await t.agent.send(socket, {
        t: 'event',
        sessionId: 'gone',
        seq: 9,
        event: { kind: 'compact' },
      });
      await t.client.framesProcessed();
      expect(sessions()[0]).toMatchObject({
        steps: ['Run a command: ls'],
        lastAnswer: 'Done',
        feedSeq: 3,
      });
      expect(sessions()[1]).toMatchObject({
        steps: ['Run a command: ls', 'Context compacted'],
        feedSeq: 1,
      });
      expect(sessions()).toHaveLength(2);
      expect(t.errors).toEqual([]);
    });
  });

  describe('diffs (M2-02)', () => {
    const KEY = diffKey(AGENT, 's1', '/a.ts');

    it('asks for a diff without a decision hash and stores the answer', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      t.client.requestDiff(AGENT, 's1', '/a.ts');
      await t.client.framesProcessed();
      const [sent] = socket.of('data').filter((frame) => frame.cls === 'command');
      expect(sent).toMatchObject({ to: AGENT });
      expect(sent).not.toHaveProperty('decisionHash');
      const request = await t.agent.read(sent!);
      expect(request).toMatchObject({ t: 'diff_request', sessionId: 's1', file: '/a.ts' });
      const requestId = t.store.getState().diffs[KEY]!.requestId;
      expect(t.store.getState().diffs[KEY]).toMatchObject({ status: 'loading' });
      // An answer to an older request changes nothing.
      const answer = { t: 'diff', sessionId: 's1', file: '/a.ts', truncated: true } as const;
      await t.agent.send(socket, { ...answer, requestId: RID, patch: 'stale' }, 'reply');
      await t.agent.send(socket, { ...answer, requestId, patch: '@@ -1 +1 @@\n+b' }, 'reply');
      await t.client.framesProcessed();
      expect(t.store.getState().diffs[KEY]).toEqual({
        requestId,
        status: 'ready',
        retainUntil: t.timer.now() + 3_600_000,
        patch: '@@ -1 +1 @@\n+b',
        truncated: true,
      });
      // The timeout no longer applies to an answered request.
      t.timer.advance(DIFF_TIMEOUT_MS);
      expect(t.store.getState().diffs[KEY]?.status).toBe('ready');
      t.timer.advance(3_600_000);
      expect(t.store.getState().diffs[KEY]).toBeUndefined();
      expect(t.errors).toEqual([]);
    });

    it('marks a diff unavailable on a null patch, a timeout or no session', async () => {
      const t = await setup();
      await t.client.start();
      const socket = await t.connect();
      t.client.requestDiff(AGENT, 's1', '/a.ts');
      await t.client.framesProcessed();
      const { requestId } = t.store.getState().diffs[KEY]!;
      await t.agent.send(
        socket,
        { t: 'diff', requestId, sessionId: 's1', file: '/a.ts', patch: null, truncated: false },
        'reply',
      );
      await t.client.framesProcessed();
      expect(t.store.getState().diffs[KEY]?.status).toBe('unavailable');

      t.client.requestDiff(AGENT, 's1', '/a.ts');
      await t.client.framesProcessed();
      expect(t.store.getState().diffs[KEY]?.status).toBe('loading');
      t.timer.advance(DIFF_TIMEOUT_MS);
      expect(t.store.getState().diffs[KEY]?.status).toBe('unavailable');

      t.client.requestDiff(OTHER, 's1', '/a.ts');
      await t.client.framesProcessed();
      expect(t.store.getState().diffs[diffKey(OTHER, 's1', '/a.ts')]?.status).toBe('unavailable');
    });
  });

  describe('polling', () => {
    async function startPendingPoll() {
      const t = await setup();
      let respond!: (state: RelayState) => void;
      let rejectPoll!: (error: Error) => void;
      const pending = new Promise<RelayState>((resolve, reject) => {
        respond = resolve;
        rejectPoll = reject;
      });
      t.state.mockReturnValueOnce(pending);
      await t.client.start();
      t.sockets.last.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      t.sockets.last.onclose?.({});
      expect(t.state).toHaveBeenCalledTimes(1);
      const relayTs = t.timer.now();
      const reply = async (online: boolean) => {
        respond({
          relayTs,
          cursor: 1,
          devices: [
            { deviceId: AGENT, kind: 'agent', name: 'Mac', online, lastSeen: 3, revoked: false },
          ],
        });
        await pending;
      };
      return { ...t, reply, rejectPoll, pending };
    }

    it('ignores a delayed poll after hello_ok restores socket presence', async () => {
      const t = await startPendingPoll();
      t.timer.advance(FIRST_RETRY_MAX_MS * 2);
      const socket = t.sockets.last;
      socket.open();
      const relayTs = t.timer.now() + 500;
      socket.helloOk(PHONE, relayTs, [
        { deviceId: AGENT, kind: 'agent', name: 'Mac', online: false, lastSeen: 41 },
      ]);
      await t.client.framesProcessed();
      await t.reply(true);
      expect(t.store.getState()).toMatchObject({
        polling: false,
        confirmedAt: relayTs,
        relayOffset: 500,
      });
      expect(t.store.getState().machines[AGENT]).toMatchObject({ online: false, lastSeen: 41 });
      t.timer.advance(POLL_INTERVAL_MS);
      expect(t.state).toHaveBeenCalledTimes(1);
      t.client.stop();
    });

    it('keeps the newer wake poll when the previous request settles last', async () => {
      const t = await startPendingPoll();
      t.client.wake();
      await expect.poll(() => t.store.getState().machines[AGENT]?.lastSeen).toBe(42);
      expect(t.state).toHaveBeenCalledTimes(2);
      await t.reply(false);
      expect(t.store.getState()).toMatchObject({
        polling: true,
        confirmedAt: t.timer.now() + 1_000,
        relayOffset: 1_000,
      });
      expect(t.store.getState().machines[AGENT]).toMatchObject({ online: true, lastSeen: 42 });
      t.timer.advance(POLL_INTERVAL_MS);
      expect(t.state).toHaveBeenCalledTimes(3);
      t.client.stop();
    });

    it('discards a late polling error after the client stops', async () => {
      const t = await startPendingPoll();
      t.client.stop();
      const failure = new Error('stale request');
      t.rejectPoll(failure);
      await expect(t.pending).rejects.toBe(failure);
      expect(t.errors).toEqual([]);
      t.timer.advance(POLL_INTERVAL_MS);
      expect(t.state).toHaveBeenCalledTimes(1);
    });

    it('defers the first poll in a hidden tab until a visible tick', async () => {
      let visible = false;
      const t = await setup({ visible: () => visible });
      await t.client.start();
      t.sockets.last.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      t.sockets.last.onclose?.({});
      expect(t.store.getState().polling).toBe(true);
      expect(t.state).not.toHaveBeenCalled();
      t.timer.advance(POLL_INTERVAL_MS);
      expect(t.state).not.toHaveBeenCalled();

      visible = true;
      t.timer.advance(POLL_INTERVAL_MS);
      expect(t.state).toHaveBeenCalledTimes(1);
      await expect.poll(() => t.store.getState().machines[AGENT]?.lastSeen).toBe(42);
      t.client.stop();
    });

    it('reconnects on a hidden wake and polls immediately on a visible wake', async () => {
      let visible = true;
      const t = await setup({ visible: () => visible });
      await t.client.start();
      t.sockets.last.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      const failed = t.sockets.last;
      failed.onclose?.({});
      await expect.poll(() => t.store.getState().machines[AGENT]?.lastSeen).toBe(42);

      visible = false;
      t.client.wake();
      expect(t.sockets.last).not.toBe(failed);
      expect(t.state).toHaveBeenCalledTimes(1);
      visible = true;
      t.client.wake();
      expect(t.state).toHaveBeenCalledTimes(2);
      await expect.poll(() => t.state.mock.settledResults[1]?.type).toBe('fulfilled');
      t.timer.advance(POLL_INTERVAL_MS);
      expect(t.state).toHaveBeenCalledTimes(3);
      t.client.stop();
    });

    it('polls /api/state every 15 s after two failed attempts, while visible', async () => {
      let visible = true;
      const t = await setup({ visible: () => visible });
      await t.client.start();
      t.sockets.last.onerror?.({});
      expect(t.store.getState()).toMatchObject({ failures: 1, polling: false });
      t.timer.advance(FIRST_RETRY_MAX_MS);
      t.sockets.last.onclose?.({});
      expect(t.store.getState()).toMatchObject({ failures: 2, polling: true });
      await expect.poll(() => t.store.getState().machines[AGENT]?.lastSeen).toBe(42);
      expect(t.state).toHaveBeenCalledTimes(1);
      expect(t.store.getState()).toMatchObject({
        relayOffset: 1_000,
        confirmedAt: t.timer.now() + 1_000,
      });
      expect(t.store.getState().machines[AGENT]).toMatchObject({ online: true, lastSeen: 42 });
      expect(t.store.getState().machines[OTHER]).toBeUndefined();

      visible = false;
      t.timer.advance(POLL_INTERVAL_MS);

      expect(t.state).toHaveBeenCalledTimes(1);
      visible = true;
      t.timer.advance(POLL_INTERVAL_MS);
      await expect.poll(() => t.state.mock.settledResults[1]?.type).toBe('fulfilled');
      expect(t.state).toHaveBeenCalledTimes(2);

      // wake polls at once; a socket that opens ends polling.
      t.client.wake();
      await expect.poll(() => t.state.mock.settledResults[2]?.type).toBe('fulfilled');
      expect(t.state).toHaveBeenCalledTimes(3);
      const socket = t.sockets.last;
      socket.open();
      socket.helloOk(PHONE, t.timer.now(), []);
      await t.client.framesProcessed();
      expect(t.store.getState().polling).toBe(false);
      t.timer.advance(POLL_INTERVAL_MS);

      expect(t.state).toHaveBeenCalledTimes(3);
    });

    it('keeps polling through relay errors and keeps a known last-seen', async () => {
      let fail = true;
      const t = await setup({
        state: () =>
          fail
            ? Promise.reject(new Error('offline'))
            : Promise.resolve({
                relayTs: 5,
                cursor: 1,
                devices: [
                  {
                    deviceId: AGENT,
                    kind: 'agent',
                    name: 'Mac',
                    online: false,
                    lastSeen: null,
                    revoked: false,
                  },
                ],
              }),
      });
      await t.client.start();
      t.store.setState((state) => ({
        machines: { ...state.machines, [AGENT]: { ...state.machines[AGENT]!, lastSeen: 3 } },
      }));
      t.sockets.last.onclose?.({});
      t.timer.advance(FIRST_RETRY_MAX_MS);
      t.sockets.last.onclose?.({});
      await expect.poll(() => t.errors).toHaveLength(1);
      expect(t.errors).toEqual([new Error('offline')]);
      fail = false;
      t.timer.advance(POLL_INTERVAL_MS);
      await expect.poll(() => t.store.getState().confirmedAt).toBe(5);
      expect(t.store.getState().machines[AGENT]).toMatchObject({ online: false, lastSeen: 3 });
      t.client.stop();
      expect(t.store.getState()).toMatchObject({ polling: false, connection: 'stopped' });
    });
  });

  describe('pairing', () => {
    it('runs the XXpsk0 initiator and returns the agent key and name', async () => {
      const t = await setup();
      t.setPaired([]);
      await t.client.start();
      const socket = t.sockets.last;
      socket.open();
      socket.helloOk(PHONE, t.timer.now(), []);
      await t.client.framesProcessed();
      const psk = webCryptoRandom.bytes(32);
      const hello = {
        name: 'Pixel',
        passkeys: [{ id: 'cred', publicKey: 'spki', rpId: 'rc.test' }],
      };
      const result = t.client.pair(AGENT, psk, hello);
      await pairingFrames(socket, 1);
      const [phoneSide, agentSide] = await Promise.all([
        result,
        t.agent.acceptPairing(socket, psk, 'Studio Mac'),
      ]);
      expect(agentSide).toEqual(hello);
      expect(phoneSide.name).toBe('Studio Mac');
      expect(phoneSide.publicKey).toEqual(t.agent.keyPair.publicKey);
      expect(phoneSide.handshakeHash).toHaveLength(32);

      // Saving the pairing and reloading opens a session with the new machine at once.
      t.setPaired([
        { deviceId: AGENT, name: 'Studio Mac', publicKey: phoneSide.publicKey, pairedAt: 2 },
      ]);
      await t.client.reloadMachines();
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]?.session).toBe('handshaking');
      await t.agent.acceptKk(socket);
      await t.client.framesProcessed();
      expect(t.store.getState().machines[AGENT]?.session).toBe('open');
    });

    it('fails without a socket, when replaced, on timeout or a wrong code, and on stop', async () => {
      const t = await setup();
      t.setPaired([]);
      await t.client.start();
      const psk = webCryptoRandom.bytes(32);
      await expect(t.client.pair(AGENT, psk, { name: 'Pixel' })).rejects.toThrow('Not connected');
      const socket = t.sockets.last;
      socket.open();
      socket.helloOk(PHONE, t.timer.now(), []);
      await t.client.framesProcessed();

      const replaced = t.client.pair(AGENT, psk, { name: 'Pixel' });
      await pairingFrames(socket, 1);
      const timedOut = t.client.pair(AGENT, psk, { name: 'Pixel' });
      await expect(replaced).rejects.toThrow('replaced');
      await pairingFrames(socket, 2);
      // A wrong code fails on the agent, which then never answers.
      await expect(
        t.agent.acceptPairing(socket, webCryptoRandom.bytes(32), 'Mac'),
      ).rejects.toThrow();
      t.timer.advance(PAIRING_TIMEOUT_MS);
      await expect(timedOut).rejects.toThrow('did not answer');

      // The unanswered heartbeat dropped the socket meanwhile; wake reconnects.
      t.client.wake();
      t.sockets.last.open();
      t.sockets.last.helloOk(PHONE, t.timer.now(), []);
      await t.client.framesProcessed();
      const stopped = t.client.pair(AGENT, psk, { name: 'Pixel' });
      await pairingFrames(t.sockets.last, 1);
      t.client.stop();
      await expect(stopped).rejects.toThrow('stopped');
      // A late timer for a finished pairing does nothing.
      t.timer.advance(PAIRING_TIMEOUT_MS);
    });

    it('fails when the reply cannot go out', async () => {
      const t = await setup();
      t.setPaired([]);
      await t.client.start();
      const socket = t.sockets.last;
      socket.open();
      socket.helloOk(PHONE, t.timer.now(), []);
      await t.client.framesProcessed();
      const psk = webCryptoRandom.bytes(32);
      const result = t.client.pair(AGENT, psk, { name: 'Pixel' });
      await pairingFrames(socket, 1);
      // msg2 arrives, then the socket refuses msg3.
      const send = socket.send.bind(socket);
      vi.spyOn(socket, 'send').mockImplementation((data) => {
        if (data.includes('"cls":"control"')) throw new Error('closed');
        send(data);
      });
      const agentSide = t.agent.acceptPairing(socket, psk, 'Mac').catch(() => undefined);
      await expect(result).rejects.toThrow('closed');
      await agentSide;
    });
  });

  it('forgets a machine that is no longer paired, with its requests', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
    await t.client.framesProcessed();
    t.setPaired([]);
    await t.client.reloadMachines();
    expect(t.store.getState().machines).toEqual({});
    expect(t.store.getState().requests).toEqual({});
    // Its frames are ignored from now on.
    await t.agent.send(socket, { t: 'request', request: approval(RID2), ttlMs: 60_000 });
    await t.client.framesProcessed();
    expect(t.store.getState().requests).toEqual({});
  });

  it('keeps the minimum version in the store while the relay refuses this one (V3-C12)', async () => {
    const t = await setup();
    await t.client.start();
    t.sockets.last.open();
    t.sockets.last.onmessage?.({
      data: JSON.stringify({ v: 1, kind: 'upgrade_required', minimum: '2.0.0', hint: 'store' }),
    });
    t.sockets.last.onclose?.({ code: 4426, reason: 'upgrade_required' });
    expect(t.store.getState().upgradeRequired).toBe('2.0.0');
    t.client.wake();
    await t.connect();
    expect(t.store.getState().upgradeRequired).toBeNull();
  });

  it('forgets every machine and flags the store on close 4002 (M1-10)', async () => {
    const t = await setup();
    await t.client.start();
    const socket = await t.connect();
    await t.agent.send(socket, { t: 'request', request: approval(RID), ttlMs: 60_000 });
    await t.client.framesProcessed();
    const polls = t.state.mock.calls.length;
    socket.onclose?.({ code: REVOKED_CLOSE_CODE, reason: 'account_deleted' });
    await t.client.framesProcessed();
    expect(t.store.getState()).toMatchObject({
      connection: 'stopped',
      revoked: 'account_deleted',
      machines: {},
      requests: {},
    });
    expect(t.paired()).toEqual([]);
    // No reconnect and no polling after it.
    t.timer.advance(60_000);
    await t.client.framesProcessed();
    expect(t.sockets.all).toHaveLength(1);
    expect(t.state).toHaveBeenCalledTimes(polls);
  });

  it('starts once and decodes base64 payloads it sent', async () => {
    const t = await setup();
    await t.client.start();
    await t.client.start();
    expect(t.sockets.all).toHaveLength(1);
    const socket = t.sockets.last;
    socket.open();
    socket.helloOk(PHONE, t.timer.now(), [
      { deviceId: AGENT, kind: 'agent', name: 'Mac', online: true, lastSeen: 1 },
    ]);
    await t.client.framesProcessed();
    const [kk] = socket.of('data');
    expect(fromBase64(kk!.payload)[0]).toBe(0x01);
  });
});

describe('bindLifecycle', () => {
  it('wakes on visible, pageshow and online, and unbinds', () => {
    const wake = vi.fn();
    const doc = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
    doc.visibilityState = 'hidden';
    const win = new EventTarget();
    const unbind = bindLifecycle({ wake }, { document: doc, window: win });
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(wake).not.toHaveBeenCalled();
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('pageshow'));
    win.dispatchEvent(new Event('online'));
    expect(wake).toHaveBeenCalledTimes(3);
    unbind();
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('online'));
    expect(wake).toHaveBeenCalledTimes(3);
  });
});
