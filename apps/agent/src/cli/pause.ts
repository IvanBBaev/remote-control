import type { Container } from '../container.js';
import { isPaused, parseDuration, pauseAt } from '../core/pause-state.js';
import { openPause } from './agent-files.js';
import { EXIT_OK, UsageError, noArguments, parse } from './common.js';

export const PAUSE_HELP = `  pause [--for <duration>] Hand every request straight back to the terminal; nothing
                           reaches the phones (duration: 30m, 2h, 1d; default: until
                           \`remotectl resume\`)
`;

export const RESUME_HELP = `  resume                   End a pause
`;

/**
 * `remotectl pause [--for <duration>]` (M1-03): a running agent hands every blocking hook
 * straight back to the terminal (D10 handoff) and sends nothing to the phones.
 */
export async function pauseCommand(args: readonly string[], c: Container): Promise<number> {
  const { values } = parse(args, { options: { for: { type: 'string' } } });
  let durationMs: number | undefined;
  if (values.for !== undefined) {
    durationMs = parseDuration(String(values.for));
    if (durationMs === undefined) {
      throw new UsageError(
        `invalid duration '${String(values.for)}' (use minutes, hours or days: 30m, 2h, 1d; at most 30d)`,
      );
    }
  }
  const state = pauseAt(c.clock.now(), durationMs);
  await openPause(c).write(state);
  c.output.stdout(
    `Paused: requests go straight to the terminal; nothing reaches your phones` +
      `${state.until === null ? ' until `remotectl resume`' : ` until ${new Date(state.until).toISOString()}`}.\n`,
  );
  return EXIT_OK;
}

/** `remotectl resume` (M1-03): ends a pause; requests reach the phones again. */
export async function resumeCommand(args: readonly string[], c: Container): Promise<number> {
  noArguments(args);
  const pause = openPause(c);
  const was = isPaused(await pause.read(), c.clock.now());
  await pause.clear();
  c.output.stdout(was ? 'Resumed: requests reach your phones again.\n' : 'Not paused.\n');
  return EXIT_OK;
}
