import {
  demandClass,
  emptyDemand,
  parseDemand,
  recordDemand,
  type DemandField,
  type DemandFile,
} from '../core/demand-stats.js';
import type { PendingRequest } from '../core/pending-request.js';
import type { Clock } from '../ports/clock.js';
import { createCounterFile, type CounterFileOptions } from './counter-file.js';

export const DEMAND_FILE = 'demand.json';

/** The opt-in demand counter (V3-P02). */
export interface DemandStore {
  /** The counters; an unreadable or missing file reads as empty. */
  read(): Promise<DemandFile>;
  /** Wait for all records queued before shutdown. */
  flush(): Promise<void>;
  /** Counts `request` today. Never rejects (I2). */
  record(request: PendingRequest, field: DemandField): Promise<void>;
}

export interface FileDemandStoreOptions extends Pick<
  CounterFileOptions<DemandFile>,
  'dir' | 'fs' | 'paths' | 'onWarning'
> {
  readonly clock: Clock;
}

export function createFileDemandStore(options: FileDemandStoreOptions): DemandStore {
  const { clock, ...rest } = options;
  const file = createCounterFile({
    ...rest,
    file: DEMAND_FILE,
    parse: parseDemand,
    empty: emptyDemand,
  });
  return {
    read: () => file.read(),
    flush: () => file.flush(),
    record: (request, field) =>
      file.update((demand) => recordDemand(demand, demandClass(request), field, clock.now())),
  };
}
