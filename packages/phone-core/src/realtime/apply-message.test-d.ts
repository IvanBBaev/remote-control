import type { AgentMessageHandlers } from './apply-message.js';

// Checked by `tsc -b`, never run: a table that misses one message kind must not compile.
type Complete<Handlers extends AgentMessageHandlers> = Handlers;

export type FullTable = Complete<AgentMessageHandlers>;

// @ts-expect-error -- `diff` has no handler
export type MissingDiff = Complete<Omit<AgentMessageHandlers, 'diff'>>;
