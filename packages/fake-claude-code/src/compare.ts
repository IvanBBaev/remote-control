import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { keySet } from './anonymise.js';

const snapshot = new URL('../fixtures/key-sets.json', import.meta.url);

type Output = { stdout: (line: string) => void; stderr: (line: string) => void };

// Compare full sets, not their union. An event can have more than one valid shape.
// Only names from the committed snapshot are safe to print.
export function compareMain(argv: readonly string[], io: Output): number {
  const [dir] = argv;
  if (argv.length !== 1 || !dir || dir.startsWith('--')) {
    io.stderr('usage: fixtures:compare <recording-dir>\n');
    return 2;
  }
  try {
    const expected = JSON.parse(readFileSync(snapshot, 'utf8')) as Record<string, string[][]>;
    const actual = new Map<string, Set<string>>();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'key-sets.json' || !entry.name.endsWith('.json')) continue;
      if (!entry.isFile()) throw new Error();
      const raw: unknown = JSON.parse(readFileSync(join(dir, entry.name), 'utf8'));
      if (
        typeof raw !== 'object' ||
        raw === null ||
        !('hook_event_name' in raw) ||
        typeof raw.hook_event_name !== 'string' ||
        !raw.hook_event_name.trim()
      )
        throw new Error();
      const event = raw.hook_event_name;
      const shapes = actual.get(event) ?? new Set<string>();
      // Discard all field values immediately, including paths, IDs and prompts.
      shapes.add(JSON.stringify(keySet(raw)));
      actual.set(event, shapes);
    }
    if (!actual.size) throw new Error();
    let drift = false;
    for (const [event, variants] of Object.entries(expected)) {
      const observed = actual.get(event) ?? new Set<string>();
      let missing = 0;
      for (const keys of variants) {
        if (!observed.delete(JSON.stringify(keys))) missing++;
      }
      actual.delete(event);
      if (missing || observed.size) {
        drift = true;
        io.stderr(
          `${event}: ${String(missing)} missing, ${String(observed.size)} unexpected key set(s)\n`,
        );
      }
    }
    if (actual.size) io.stderr(`Unexpected hook events: ${String(actual.size)}\n`);
    if (drift || actual.size) return 1;
    io.stdout('Hook key sets match the committed fixtures.\n');
    return 0;
  } catch {
    io.stderr('Expected a readable directory of valid hook recordings (*.json).\n');
    return 2;
  }
}
