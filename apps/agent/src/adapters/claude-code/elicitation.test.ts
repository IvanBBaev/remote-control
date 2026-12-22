import { describe, expect, it, vi } from 'vitest';

import { forwardElicitation } from './elicitation.js';

const properties = {
  region: { type: 'string', enum: ['west', 'east'] },
  count: { type: 'integer' },
  size: { type: 'number' },
  enabled: { type: 'boolean' },
  note: { type: 'string' },
};
const requested_schema = { type: 'object', properties, required: ['region', 'count'] };
const input = {
  hook_event_name: 'Elicitation',
  mcp_server_name: 'inventory',
  message: 'Choose settings',
  requested_schema,
  transcript_path: '/local',
};
const content = { region: 'east', count: 0, size: 1.5, enabled: false };
const declined = { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } };
const cancelled = { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'cancel' } };

describe('Claude Code Elicitation', () => {
  it('forwards only the form and returns typed fields without filling optional values', async () => {
    const result = await forwardElicitation(input, 5000, (form) => {
      expect(form).toEqual({
        mcp_server_name: 'inventory',
        message: 'Choose settings',
        requested_schema,
      });
      return Promise.resolve({ action: 'accept' as const, content });
    });
    expect(result).toEqual({
      hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content },
    });
  });
  it.each([
    { mode: 'url' },
    { url: 'https://example.invalid' },
    { mode: 'other' },
    { hook_event_name: 'ElicitationResult' },
    { mcp_server_name: '' },
    { requested_schema: { ...requested_schema, required: ['unknown'] } },
    ...[{ type: 'array' }, { type: 'object' }, { type: 'string', pattern: 'abc' }].map((extra) => ({
      requested_schema: { ...requested_schema, properties: { ...properties, extra } },
    })),
    {
      requested_schema: {
        ...requested_schema,
        properties: { ...properties, ['__proto__']: { type: 'string' } },
      },
    },
  ])('declines unsupported input #%# before asking', async (patch) => {
    const ask = vi.fn();
    expect(await forwardElicitation({ ...input, ...patch }, 5000, ask)).toEqual(declined);
    expect(ask).not.toHaveBeenCalled();
  });
  it.each([
    { region: 'west' },
    { ...content, region: 'north' },
    { ...content, count: 0.1 },
    { ...content, size: Infinity },
    { ...content, enabled: 'false' },
    { ...content, extra: true },
  ])('rejects invalid answer #%#', async (answer) => {
    expect(
      await forwardElicitation({ ...input, mode: 'form' }, 5000, () =>
        Promise.resolve({
          action: 'accept',
          content: answer,
        }),
      ),
    ).toEqual(declined);
  });
  it('preserves decline and cancels on disconnection or exhausted budget', async () => {
    expect(
      await forwardElicitation(input, 5000, () => Promise.resolve({ action: 'decline' })),
    ).toEqual(declined);
    expect(
      await forwardElicitation(input, 5000, () => Promise.reject(new Error('offline'))),
    ).toEqual(cancelled);
    const ask = vi.fn();
    expect(await forwardElicitation(input, 1000, ask)).toEqual(cancelled);
    expect(ask).not.toHaveBeenCalled();
  });
  it('cancels a pending request one second before the hook deadline', async () => {
    vi.useFakeTimers();
    try {
      const aborted = vi.fn();
      const result = forwardElicitation(input, 5000, (_form, signal) => {
        signal.addEventListener('abort', aborted);
        return new Promise(() => {});
      });
      await vi.advanceTimersByTimeAsync(3999);
      expect(aborted).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual(cancelled);
      expect(aborted).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
