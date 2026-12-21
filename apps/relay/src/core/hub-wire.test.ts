import { describe, expect, it } from 'vitest';

import { decodeMessage, HubWire, MAX_NOTIFY_BYTES } from './hub-wire.js';

describe('hub notification wire format', () => {
  const target = { u: 'user', d: 'device' };

  it('keeps the existing direct and broadcast channels and JSON fields', () => {
    const wire = new HubWire('source');
    expect(wire.broadcast({ t: 'hb', r: 'source' })).toEqual({
      channel: 'rc_hub',
      payload: '{"t":"hb","r":"source"}',
    });
    expect(wire.frameNotifications('peer', target, 'hello')).toEqual([
      {
        channel: 'rc_hub_peer',
        payload: '{"t":"tx","r":"source","u":"user","d":"device","x":"hello"}',
      },
    ]);
  });

  it('reassembles reordered chunks once and forgets partial frames on clear', () => {
    const text = '🌍'.repeat(3000);
    const chunks = new HubWire('source')
      .frameNotifications('peer', target, text)
      .map(({ payload }) => {
        expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(MAX_NOTIFY_BYTES);
        const message = decodeMessage(payload);
        if (message.t !== 'tx') throw new Error('expected a frame');
        return message;
      });
    expect(chunks.length).toBeGreaterThan(1);
    const receiver = new HubWire('peer');
    const first = chunks[0]!;
    expect(receiver.decodeFrame(first)).toBeUndefined();
    receiver.clear();
    for (const part of chunks.slice(1).reverse()) {
      expect(receiver.decodeFrame(part)).toBeUndefined();
      expect(receiver.decodeFrame(part)).toBeUndefined();
    }
    expect(receiver.decodeFrame(first)).toBe(text);
    expect(receiver.decodeFrame(first)).toBeUndefined();
  });
});
