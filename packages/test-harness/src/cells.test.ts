import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { startAgent } from './agent.js';
import { eventually } from './eventually.js';
import { createFakeClock } from './fake-clock.js';
import { JOURNEY } from './journeys/fixtures.js';
import { createPhone } from './phone.js';
import { startRelay } from './relay.js';

describe('two cells: two relays, two databases (P-4)', () => {
  const cleanup: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) await step();
  });

  it(
    'keeps a user paired on cell A off cell B, and refuses a relay URL that is not in the pairing record',
    JOURNEY,
    async () => {
      const clock = createFakeClock();
      const a = await startRelay({ clock });
      cleanup.push(() => a.close());
      const b = await startRelay({ clock });
      cleanup.push(() => b.close());
      const agent = await startAgent({ relayUrl: a.wsOrigin, clock, name: 'cell-mac' });
      cleanup.push(() => agent.close());

      const enter = async (relay: typeof a, name: string) => {
        const phone = await createPhone({ relay, clock, name });
        cleanup.push(() => phone.disconnect());
        await phone.register(await relay.mintInvite());
        await phone.bind();
        await phone.connect();
        const enrolled = await phone.enrollAgent('cell-agent');
        await agent.login(enrolled.enrollToken, phone.userId);
        return { phone, agentDeviceId: enrolled.deviceId };
      };
      const useRelay = async (url: string) => {
        const path = join(agent.container.paths.config, 'config.json');
        const config = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
        await writeFile(path, JSON.stringify({ ...config, relay: { url } }));
      };

      const { phone: phoneA } = await enter(a, 'phone-a');
      const pairing = agent.pair();
      const paired = await phoneA.pair(await pairing.code);
      expect(await pairing.done).toBe(0);
      const [peerA] = await agent.container.keyStore.listPeers();
      expect(peerA?.relayUrl).toBe(a.url);
      await agent.run();
      await phoneA.handshake(paired.agentDeviceId, paired.agentPublicKey);
      await agent.stop();

      // The config now names cell B: the agent runs, but never contacts it.
      await useRelay(b.wsOrigin);
      agent.takeLogs();
      await agent.run();
      // A second `run` returns before it is up: wait for what it logs.
      await eventually(
        () => agent.logs().join('\n').includes('"reason":"relay_mismatch"'),
        'the agent did not refuse cell B',
      );
      expect(agent.stderr()).toContain(`logged in to ${a.url}`);
      expect(await agent.pair().done).toBe(1);
      await agent.stop();

      const onB = async () => (await b.dump()).join('\n');
      await b.idle();
      const traces = [phoneA.userId, peerA!.deviceId, paired.agentDeviceId];
      for (const id of traces) expect(await onB()).not.toContain(id);
      expect(b.connected(phoneA.userId, paired.agentDeviceId)).toBe(false);
      expect(b.logs().join('\n')).not.toContain('/api/agents');

      // Logged in to cell B as another user: the phone from cell A is no peer there.
      const { phone: phoneB, agentDeviceId } = await enter(b, 'phone-b');
      await agent.run();
      await eventually(
        () => b.connected(phoneB.userId, agentDeviceId),
        'the agent did not connect to cell B',
      );
      expect(await agent.container.keyStore.listPeers()).toHaveLength(1);
      const answer = await agent.fire({
        hook_event_name: 'PermissionRequest',
        session_id: '0b8f6f0e-5a63-4c1e-9d53-1f6f6a7d2c11',
        cwd: agent.base,
        tool_name: 'Bash',
        tool_input: { command: 'true' },
      });
      expect(answer.output ?? {}).toEqual({});
      expect(agent.logs().join('\n')).toContain('hook_handoff_no_answerer');
      expect(await onB()).toContain(phoneB.userId);
      for (const id of traces) expect(await onB()).not.toContain(id);
    },
  );
});
