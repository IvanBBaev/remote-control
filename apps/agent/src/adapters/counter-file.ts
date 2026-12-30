import type { FileSystem } from '../ports/file-system.js';
import type { PathPort } from '../ports/path-port.js';
import { SECRET_DIR_MODE, SECRET_FILE_MODE } from './file-key-store.js';

/** A small JSON file of counters that hooks update concurrently. */
export interface CounterFile<T> {
  /** The counters; an unreadable or missing file reads as empty. */
  read(): Promise<T>;
  /** Wait for all updates queued before shutdown, including their warning handlers. */
  flush(): Promise<void>;
  /**
   * Replaces the counters with `change` of them. Never rejects: a counter that cannot be
   * written is reported through `onWarning` and must not disturb a hook (I2).
   */
  update(change: (counters: T) => T): Promise<void>;
}

export interface CounterFileOptions<T> {
  /** The env-paths `data` directory. */
  readonly dir: string;
  readonly file: string;
  readonly fs: FileSystem;
  readonly paths: PathPort;
  readonly parse: (text: string) => T | undefined;
  readonly empty: () => T;
  readonly onWarning?: ((message: string) => void) | undefined;
}

/**
 * `file` in the data directory: 0600 in a 0700 directory, written atomically (D22).
 * Writes are serialised, so concurrent hooks never lose a count.
 */
export function createCounterFile<T>(options: CounterFileOptions<T>): CounterFile<T> {
  const { dir, fs } = options;
  const path = options.paths.join(dir, options.file);
  let queue: Promise<void> = Promise.resolve();

  async function read(): Promise<T> {
    const text = await fs.readText(path);
    return (text === undefined ? undefined : options.parse(text)) ?? options.empty();
  }

  async function write(change: (counters: T) => T): Promise<void> {
    const next = change(await read());
    await fs.ensureDir(dir, SECRET_DIR_MODE);
    await fs.writeTextAtomic(path, `${JSON.stringify(next, null, 2)}\n`, SECRET_FILE_MODE);
  }

  return {
    read,
    flush: () => queue,
    update(change) {
      queue = queue
        .then(() => write(change))
        .catch((error: unknown) => {
          options.onWarning?.(
            `could not update ${path}: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      return queue;
    },
  };
}
