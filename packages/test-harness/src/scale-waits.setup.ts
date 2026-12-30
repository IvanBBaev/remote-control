// Vitest setup of the `node` and `web` projects: `vi.waitFor` deadlines follow
// `RC_TEST_TIME_SCALE`, as the test, hook and `expect.poll` timeouts already do.
import { vi } from 'vitest';

import { scaleWaits } from './scale-waits.js';

scaleWaits(vi);
