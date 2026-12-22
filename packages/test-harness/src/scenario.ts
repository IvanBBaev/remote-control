import type { AgentSdk } from 'remotectl';

import { startAgent, type HarnessAgent, type HarnessRepository } from './agent.js';
import { createCanaries, type Canaries } from './canaries.js';
import { createFakeClock, type FakeClock } from './fake-clock.js';
import { createPhone, type HeadlessPhone } from './phone.js';
import { assertNoLeaks, type LeakSource } from './privacy-gate.js';
import { startRelay, type HarnessRelay } from './relay.js';

export interface ScenarioOptions {
  /** Local hostname, used for legacy credentials (default `harness-mac`). */
  readonly agentName?: string;
  /** Exercise the private hostname fallback by reproducing a pre-name credentials file. */
  readonly legacyCredentials?: boolean;
  /** The name the phone enrols the agent under at the relay (default `harness-agent`). */
  readonly enrolName?: string;
  /** The phone's device name (default `harness-phone`). */
  readonly phoneName?: string;
  /** Canaries minted before the run (e.g. for `agentName`); default: a fresh set. */
  readonly canaries?: Canaries;
  /** Subscribe the phone to push (default: yes). */
  readonly push?: boolean;
  /** The agent's allow-listed repository folders (see `StartAgentOptions`). */
  readonly repositories?: readonly HarnessRepository[];
  /** Extra environment for the agent and its `claude` runs. */
  readonly env?: Readonly<Record<string, string>>;
  /** Extra keys for the agent's `config.json` (see `StartAgentOptions`). */
  readonly config?: Readonly<Record<string, unknown>>;
  /** Sessions run through this Agent SDK stand-in (see `StartAgentOptions`). */
  readonly agentSdk?: AgentSdk;
  /** The phone runs the relay's passkey check too (default: yes; see `CreatePhoneOptions`). */
  readonly relayCheck?: boolean;
  /**
   * `2`: two relay replicas on one database (ADR 0012); the phone uses {@link Scenario.relay},
   * the agent {@link Scenario.replica}. Default `1`.
   */
  readonly replicas?: 1 | 2;
}

export interface Scenario {
  readonly clock: FakeClock;
  readonly relay: HarnessRelay;
  /** The agent's relay when `replicas: 2`; otherwise `undefined`. */
  readonly replica: HarnessRelay | undefined;
  readonly agent: HarnessAgent;
  readonly phone: HeadlessPhone;
  readonly canaries: Canaries;
  /** Wall-clock ms spent booting the relay (PGlite migrations) and the agent's temp HOME. */
  readonly bootMs: number;
  /** The agent's relay device id. */
  readonly agentDeviceId: string;
  /** The agent's static X25519 key, as the phone learnt it in the pairing handshake. */
  readonly agentPublicKey: Uint8Array;
  /**
   * What the privacy gate scans: relay logs, HTTP bodies, WS frames, a PGlite dump, every push (wire body
   * and what it decrypts to) and the agent's log lines.
   */
  leakSources(): Promise<LeakSource[]>;
  /** Drain captured responses and frames between soak rounds. */
  takeEgress(): LeakSource[];
  /**
   * The I3 gate (07 §5.12): no canary in any of {@link leakSources}. Run it after the
   * scenario's traffic, before `close`.
   */
  assertNoLeaks(): Promise<void>;
  close(): Promise<void>;
}

/**
 * One relay, one agent and one phone, paired and connected (07 §5.6): the phone redeems
 * an invite, enrols the agent, the agent logs in and pairs, then `remotectl run` holds a
 * live E2E session with the phone (the snapshot has arrived).
 */
export async function scenario(options: ScenarioOptions = {}): Promise<Scenario> {
  const started = performance.now();
  const clock = createFakeClock();
  const canaries = options.canaries ?? createCanaries();
  const twoReplicas = options.replicas === 2;
  const egress = { http: [] as string[], ws: [] as string[] };
  const traffic = (drain: boolean): LeakSource[] => [
    { name: 'relay-http', lines: drain ? egress.http.splice(0) : egress.http.slice() },
    { name: 'relay-ws-out', lines: drain ? egress.ws.splice(0) : egress.ws.slice() },
  ];
  const relay = await startRelay({ clock, egress, hub: twoReplicas ? 'pg' : 'local' });
  const cleanup: (() => Promise<void>)[] = [() => relay.close()];
  const close = async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
  };
  try {
    const replica = twoReplicas ? await startRelay({ clock, egress, replicaOf: relay }) : undefined;
    if (replica !== undefined) cleanup.push(() => replica.close());
    const agent = await startAgent({
      relayUrl: (replica ?? relay).wsOrigin,
      clock,
      name: options.agentName ?? 'harness-mac',
      ...(options.repositories !== undefined ? { repositories: options.repositories } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.config !== undefined ? { config: options.config } : {}),
      ...(options.agentSdk !== undefined ? { agentSdk: options.agentSdk } : {}),
    });
    cleanup.push(() => agent.close());
    const bootMs = performance.now() - started;
    const phone = await createPhone({
      relay,
      clock,
      name: options.phoneName ?? 'harness-phone',
      ...(options.relayCheck !== undefined && { relayCheck: options.relayCheck }),
      ...(replica !== undefined && { replicas: [replica] }),
    });
    cleanup.push(() => Promise.resolve(phone.disconnect()));

    await phone.register(await relay.mintInvite());
    await phone.bind();
    if (options.push ?? true) await phone.subscribePush();
    await phone.connect();
    const enrolled = await phone.enrollAgent(options.enrolName ?? 'harness-agent');
    await agent.login(enrolled.enrollToken, phone.userId);

    if (options.legacyCredentials) {
      const keys = agent.container.keyStore;
      const stored = await keys.readRelayCredentials();
      if (!stored) throw new Error('Missing relay credentials after login');
      await keys.writeRelayCredentials({ token: stored.token, userId: stored.userId });
    }

    const pairing = agent.pair();
    const paired = await phone.pair(await pairing.code);
    const exit = await pairing.done;
    if (exit !== 0) throw new Error(`remotectl pair exited ${String(exit)}: ${agent.stderr()}`);

    await agent.run();
    await phone.handshake(paired.agentDeviceId, paired.agentPublicKey);

    const leakSources = async (): Promise<LeakSource[]> => {
      await relay.idle();
      await replica?.idle();
      return [
        ...traffic(false),
        { name: 'relay-log', lines: relay.logs() },
        ...(replica === undefined ? [] : [{ name: 'replica-log', lines: replica.logs() }]),
        { name: 'pglite', lines: await relay.dump() },
        // The push message as the relay built it: the wire body and what it decrypts to.
        {
          name: 'push',
          lines: relay.push.received.flatMap((push) => [
            Buffer.from(push.body).toString('latin1'),
            push.plaintext ?? '',
          ]),
        },
        { name: 'agent-log', lines: agent.logs() },
      ];
    };
    return {
      clock,
      relay,
      replica,
      agent,
      phone,
      canaries,
      bootMs,
      agentDeviceId: paired.agentDeviceId,
      agentPublicKey: paired.agentPublicKey,
      leakSources,
      takeEgress: () => traffic(true),
      async assertNoLeaks() {
        assertNoLeaks(await leakSources(), canaries.all());
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
