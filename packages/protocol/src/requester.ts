import { z } from 'zod';

import type { DecisionKind } from './canonical-decision.js';
import { digestCanonical } from './digest.js';
import { toHex } from './encoding.js';
import { RequestId, Sha256Hex } from './ids.js';

// The requester peer (ADR 0019): a paired, ask-only identity such as a CI job. It seals a
// request for the phone and verifies the signed decision itself.

/** UTF-8 bytes of the text a requester may show on the card. */
export const MAX_REQUESTER_DETAIL_BYTES = 8 * 1024;

const encoder = new TextEncoder();

/**
 * One approval request from a requester. `title` and `detail` are the caller's own words,
 * so the phone shows them as "requester says" under the label it stored at pairing.
 */
export const RequesterRequestMessage = z.strictObject({
  t: z.literal('requester_request'),
  type: z.literal('approval'),
  requestId: RequestId,
  /** {@link requesterRequestHash} of this message; the phone recomputes it. */
  requestHash: Sha256Hex,
  title: z.string().trim().min(1).max(200),
  detail: z
    .string()
    .refine((detail) => encoder.encode(detail).length <= MAX_REQUESTER_DETAIL_BYTES, {
      message: `detail must be at most ${MAX_REQUESTER_DETAIL_BYTES} bytes`,
    }),
  /** Digest of content that is too long for `detail`, for example a release artifact. */
  detailDigest: Sha256Hex.optional(),
  /** 32 random bytes as hex, fresh for every request: it stops replayed decisions. */
  nonce: z.string().regex(/^[0-9a-f]{64}$/),
  /** Time left until the requester's deadline at send time, as for `request`. */
  ttlMs: z.int().nonnegative(),
});
export type RequesterRequestMessage = z.infer<typeof RequesterRequestMessage>;

/**
 * Hex SHA-256 binding a decision to a requester's request, its text and its nonce. The
 * `requester_request` key keeps the subject apart from every `requestHash` subject.
 */
export async function requesterRequestHash(
  request: Pick<RequesterRequestMessage, 'type' | 'title' | 'detail' | 'detailDigest' | 'nonce'>,
): Promise<string> {
  return toHex(
    await digestCanonical({
      requester_request: request.type,
      title: request.title,
      detail: request.detail,
      detail_digest: request.detailDigest ?? null,
      nonce: request.nonce,
    }),
  );
}

/** What a paired peer of the phone is; peers paired before ADR 0019 are agents. */
export type PeerRole = 'agent' | 'requester';

const REQUESTER_KINDS: ReadonlySet<DecisionKind> = new Set(['allow', 'deny']);

/** Whether the phone may send this kind of decision to a peer with this role. */
export function peerAcceptsDecision(role: PeerRole, kind: DecisionKind): boolean {
  return role === 'agent' || REQUESTER_KINDS.has(kind);
}
