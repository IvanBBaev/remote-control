import { emptyStats, parseStats, recordStats } from '../core/usage-stats.js';
import type { StatDelta, StatsFile } from '../core/usage-stats.js';
import type { Clock } from '../ports/clock.js';
import type { FileSystem } from '../ports/file-system.js';
import type { PathPort } from '../ports/path-port.js';
import { createCounterFile } from './counter-file.js';

export const STATS_FILE = 'stats.json';

/** The local usage counters (M1-11, M2-06). */
export interface StatsStore {
  /** The counters; an unreadable or missing file reads as empty. */
  read(): Promise<StatsFile>;
  /** Wait for all records queued before shutdown, including their warning handlers. */
  flush(): Promise<void>;
  /**
   * Adds `delta` to `project`, active now. Never rejects: a counter that cannot be written
   * is reported through `onWarning` and must not disturb a hook (I2).
   */
  record(project: string | undefined, delta: StatDelta): Promise<void>;
}

export interface FileStatsStoreOptions {
  /** The env-paths `data` directory. */
  readonly dir: string;
  readonly fs: FileSystem;
  readonly paths: PathPort;
  readonly clock: Clock;
  readonly onWarning?: (message: string) => void;
}

/** `stats.json` in the data directory. */
export function createFileStatsStore(options: FileStatsStoreOptions): StatsStore {
  const { clock, ...rest } = options;
  const file = createCounterFile({
    ...rest,
    file: STATS_FILE,
    parse: parseStats,
    empty: emptyStats,
  });
  return {
    read: () => file.read(),
    flush: () => file.flush(),
    record: (project, delta) =>
      file.update((stats) => recordStats(stats, project, delta, clock.now())),
  };
}
