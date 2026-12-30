// The agent's small state files in the data directory, opened by `run` and by the commands
// that report on them or change them.
import {
  CODEX_HOOK_SEEN_FILE,
  GEMINI_HOOK_SEEN_FILE,
  createFileHookSeenStore,
} from '../adapters/file-hook-seen-store.js';
import { createFileDemandStore, type DemandStore } from '../adapters/file-demand-store.js';
import { createFilePauseStore, type PauseStore } from '../adapters/file-pause-store.js';
import { createFileStatsStore, type StatsStore } from '../adapters/file-stats-store.js';
import type { Container } from '../container.js';

/** `hooks-seen.json`: the repositories a hook came from (M1-07). */
export function openHookSeen(c: Container) {
  return createFileHookSeenStore({ dir: c.paths.data, fs: c.fs, paths: c.pathPort });
}

export function openAgentHookSeen(c: Container, agent: 'codex' | 'gemini') {
  return createFileHookSeenStore({
    dir: c.paths.data,
    fs: c.fs,
    paths: c.pathPort,
    file: agent === 'codex' ? CODEX_HOOK_SEEN_FILE : GEMINI_HOOK_SEEN_FILE,
  });
}

/** The local usage counters (M1-11): this computer only, never sent to the relay (I1/I3). */
export function openStats(c: Container, onWarning: (message: string) => void): StatsStore {
  return createFileStatsStore({
    dir: c.paths.data,
    fs: c.fs,
    paths: c.pathPort,
    clock: c.clock,
    onWarning,
  });
}

/** The opt-in demand counter (V3-P02): this computer only, never sent anywhere. */
export function openDemand(c: Container, onWarning?: (message: string) => void): DemandStore {
  return createFileDemandStore({
    dir: c.paths.data,
    fs: c.fs,
    paths: c.pathPort,
    clock: c.clock,
    onWarning,
  });
}

/** The `remotectl pause` switch (M1-03) in the data directory. */
export function openPause(c: Container): PauseStore {
  return createFilePauseStore({ dir: c.paths.data, fs: c.fs, paths: c.pathPort });
}
