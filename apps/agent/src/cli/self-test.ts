import { SETUP_CHECKLIST } from '@remote-control/protocol';

import { NO_DECISION_MESSAGE } from '../adapters/claude-code/decide.js';
import { AGENT_ENDPOINT_FILE } from '../adapters/file-key-store.js';
import type { Container } from '../container.js';
import type { AgentConfig } from '../core/agent-config.js';
import { SELF_TEST_SESSION_ID } from '../core/agent-runtime.js';
import { isPaused } from '../core/pause-state.js';
import { runHook } from '../hook/run-hook.js';
import { openPause } from './agent-files.js';
import { EXIT_ERROR, EXIT_OK } from './common.js';

/** The self-test's hook timeout: the agent holds the request for about two minutes. */
const SELF_TEST_TIMEOUT_SECONDS = 130;

/**
 * `status --self-test` (M1-07): one harmless permission request through the running
 * agent, exactly as `hook.cjs` sends it, answered on a paired phone. Nothing runs either
 * way; the command only reports whether an answer came back.
 */
export async function runSelfTest(
  c: Container,
  config: AgentConfig | undefined,
  out: (line: string) => void,
): Promise<number> {
  if (isPaused(await openPause(c).read(), c.clock.now())) {
    out('self-test: the agent is paused; run `remotectl resume` first.');
    return EXIT_ERROR;
  }
  if (!(await c.agentAlive())) {
    out(`self-test: the agent is not running. ${SETUP_CHECKLIST[0]!.fix}`);
    return EXIT_ERROR;
  }
  out('self-test: sent a test request; answer it on a paired phone (Allow or Deny).');
  let stdout = '';
  await runHook({
    argv: [String(SELF_TEST_TIMEOUT_SECONDS)],
    readStdin: () =>
      Promise.resolve(
        JSON.stringify({
          hook_event_name: 'PermissionRequest',
          session_id: SELF_TEST_SESSION_ID,
          cwd: c.paths.data,
          transcript_path: '',
          permission_mode: 'default',
          tool_name: 'Bash',
          tool_input: {
            command: 'echo "remotectl self-test"',
            description: 'remotectl self-test: nothing runs, whatever you answer',
          },
        }),
      ),
    readEndpoint: async () =>
      (await c.fs.readText(c.pathPort.join(c.paths.data, AGENT_ENDPOINT_FILE))) ?? '',
    write: (text) => {
      stdout += text;
      return Promise.resolve();
    },
  });
  const behavior = selfTestAnswer(stdout, config);
  if (behavior === undefined) {
    out('self-test: no answer from a phone. Is a phone paired and online? See the checklist.');
    return EXIT_ERROR;
  }
  out(`self-test: ok — the phone answered ${behavior}.`);
  return EXIT_OK;
}

/** The phone's answer in the hook output; the agent's own deadline deny is no answer. */
function selfTestAnswer(stdout: string, config: AgentConfig | undefined): string | undefined {
  let decision: unknown;
  try {
    const output = JSON.parse(stdout) as {
      hookSpecificOutput?: { decision?: { behavior?: unknown; message?: unknown } };
    };
    decision = output.hookSpecificOutput?.decision;
  } catch {
    return undefined;
  }
  if (typeof decision !== 'object' || decision === null) return undefined;
  const { behavior, message } = decision as { behavior?: unknown; message?: unknown };
  if (behavior !== 'allow' && behavior !== 'deny') return undefined;
  if (behavior === 'deny' && message === NO_DECISION_MESSAGE && config?.agent.onExpire === 'deny') {
    return undefined;
  }
  return behavior;
}
