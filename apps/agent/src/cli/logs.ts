import type { Container } from '../container.js';
import { EXIT_OK, UsageError, parse, type RunCliOptions } from './common.js';

export const LOGS_HELP = `  logs [-f] [-n <lines>]   Print the agent log (-f follows it)
`;

const DEFAULT_LOG_LINES = 50;
const MAX_LOG_LINES = 10_000;
const LOG_TAIL_BYTES = 1024 * 1024;
const LOG_POLL_MS = 500;

function parseLineCount(value: unknown): number {
  if (value === undefined) return DEFAULT_LOG_LINES;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_LOG_LINES) {
    throw new UsageError(`--lines must be an integer from 1 to ${MAX_LOG_LINES}`);
  }
  return n;
}

export async function logsCommand(
  args: readonly string[],
  c: Container,
  options: RunCliOptions,
): Promise<number> {
  const { values } = parse(args, {
    options: {
      follow: { type: 'boolean', short: 'f' },
      lines: { type: 'string', short: 'n' },
    },
  });
  const lines = parseLineCount(values['lines']);
  const follow = values['follow'] === true;
  let file = await c.logReader.newest();
  let offset = 0;
  if (file === undefined) {
    if (!follow) {
      c.output.stdout(`No logs yet in ${c.paths.log}.\n`);
      return EXIT_OK;
    }
  } else {
    const size = await c.logReader.size(file);
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const text = await c.logReader.read(file, start, size);
    const all = text.split('\n');
    if (all.at(-1) === '') all.pop();
    // A chunk that starts mid-file may begin with a partial line.
    if (start > 0) all.shift();
    const tail = all.slice(-lines);
    if (tail.length > 0) c.output.stdout(`${tail.join('\n')}\n`);
    offset = size;
  }
  while (follow && !options.signal.aborted) {
    try {
      await c.sleep(LOG_POLL_MS, options.signal);
    } catch {
      break;
    }
    const newest = await c.logReader.newest();
    if (newest !== file) {
      file = newest;
      offset = 0;
    }
    if (file === undefined) continue;
    const size = await c.logReader.size(file);
    if (size < offset) offset = 0;
    if (size > offset) {
      c.output.stdout(await c.logReader.read(file, offset, size));
      offset = size;
    }
  }
  return EXIT_OK;
}
