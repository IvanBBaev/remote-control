import { describe, expect, it } from 'vitest';

import { DecisionKind } from './canonical-decision.js';
import {
  MAX_REQUESTER_DETAIL_BYTES,
  peerAcceptsDecision,
  RequesterRequestMessage,
  requesterRequestHash,
} from './requester.js';

const request = {
  t: 'requester_request',
  type: 'approval',
  requestId: '11111111-1111-4111-8111-111111111111',
  requestHash: 'a'.repeat(64),
  title: 'Deploy to production',
  detail: 'release 1.4.0',
  nonce: 'b'.repeat(64),
  ttlMs: 60_000,
} as const;

describe('RequesterRequestMessage', () => {
  it('parses an approval request', () => {
    expect(RequesterRequestMessage.parse(request)).toEqual(request);
  });

  it('refuses other types, unknown fields and a short nonce', () => {
    for (const change of [{ type: 'start' }, { label: 'ci' }, { nonce: 'b'.repeat(62) }]) {
      expect(RequesterRequestMessage.safeParse({ ...request, ...change }).success).toBe(false);
    }
  });

  it('counts the detail in bytes, not characters', () => {
    const fits = 'я'.repeat(MAX_REQUESTER_DETAIL_BYTES / 2);
    expect(RequesterRequestMessage.safeParse({ ...request, detail: fits }).success).toBe(true);
    const over = RequesterRequestMessage.safeParse({ ...request, detail: `${fits}x` });
    expect(over.success).toBe(false);
  });
});

describe('requesterRequestHash', () => {
  it('changes with every field the decision must be bound to', async () => {
    const changes = [
      {},
      { title: 'Deploy to staging' },
      { detail: 'release 1.4.1' },
      { detailDigest: 'c'.repeat(64) },
      { nonce: 'd'.repeat(64) },
    ];
    const hashes = await Promise.all(
      changes.map((change) => requesterRequestHash({ ...request, ...change })),
    );
    expect(new Set(hashes).size).toBe(changes.length);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('peerAcceptsDecision', () => {
  it('limits a requester to allow and deny', () => {
    const kinds = DecisionKind.options;
    expect(kinds.filter((kind) => peerAcceptsDecision('requester', kind))).toEqual([
      'allow',
      'deny',
    ]);
    expect(kinds.every((kind) => peerAcceptsDecision('agent', kind))).toBe(true);
  });
});
