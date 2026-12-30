# ADR 0019 — Requester peer: an ask-only identity that verifies the answer itself

Status: Proposed
Work package: V3-A02 (design); implemented by V3-A03 (verifier package), V3-A04
(`pair --role requester`, `approve`) and V3-A05 once this ADR is accepted
Builds on: D3, D6, D7, D10, D14, D25, ADR 0009, ADR 0010

## Context

Approvals today start in one place: an agent hook on a paired computer. A CI job, a deploy
script, a workflow tool or an agent without a hook adapter cannot ask the owner anything.

An approval is worth only what its enforcement point is worth. A relay endpoint that
accepted approval requests would show request content to the relay (I3) and make it the
issuer of authority (I1). So whoever asks must be a paired peer that checks the signed
decision itself, and the caller must enforce the result.

## Decision

### Role and scope

- There is a third device kind, `requester`, beside `phone` and `agent`. It pairs with a
  phone through the same XXpsk0 handshake (D6) and talks over the same KK session (D3).
- Its scope is one thing: it sends `requester_request` and receives the decision for it.
  It lists no sessions, repositories or devices, and it takes no commands.
- The phone never sends `start`, `instruct`, `always`, `terminal` or a diff request to a
  requester. It checks this by the peer's role as stored at pairing, before it signs or
  queues anything. The requester refuses the same kinds on its side.
- A requester request offers Allow and Deny. A later `ask_human` variant may add `answer`;
  it needs its own `type` value.
- Standing rules (ADR 0018) never cover a requester request unless a rule names that
  requester.

### Pairing and label

- `remotectl pair --role requester --label <l>` suggests a label. The phone shows it,
  the owner confirms or edits it, and the phone stores the result. Every card shows the
  stored label. A label inside a request does not exist, so a request cannot rename its
  sender.
- The phone hands over its passkey public keys and its device key in msg3, as in ADR 0010.
  There is no relay-trust fallback: a requester refuses to pair with a phone that sends
  no key.

### Binding a decision to a request

- The sealed request carries `requestId`, `requestHash`, `title`, `detail`,
  `detailDigest` (optional), `nonce` and `ttlMs`. `detail` is at most 8 KiB of text.
  Content that does not fit is refused by the CLI, or shown as a digest the owner can
  compare; it is never cut silently.
- `nonce` is 32 fresh random bytes from the requester for each request.
- `requestHash` is the hex SHA-256 of the canonical JSON of
  `{detail, detail_digest, nonce, requester_request, title}`. The key
  `requester_request` holds the type and keeps this hash apart from tool calls and
  prompts, whose subjects have other keys.
- The phone recomputes `requestHash` from what it displays and refuses the request when it
  differs. An agent's request hash cannot be recomputed on the phone; this one can.
- The decision is today's `CanonicalDecision`, unchanged: `request_id` and `request_hash`
  bind it to the request, its nonce and its text, and `agent_device_id` names the
  requester. No new signed format is needed.
- `title` and `detail` are written by the caller. The card shows them as "requester says",
  below the stored label, with the hidden-character warnings of V3-S03. They never appear
  in a notification title or a Live Activity.

### Verification and replay

- The requester makes the checks of ADR 0010: known key, `webauthn.get`, challenge, `rpIdHash`, UV
  and ES256 signature. It also checks the decision's TTL, both device ids, and that the
  request id and nonce belong to the request it is waiting for.
- **Counter rule.** A requester that keeps state between runs applies the growing
  signature counter. An ephemeral one (a CI runner that gets its key from a secret) skips
  it, because it has nowhere to keep the last value. Replay is then stopped by the fresh
  nonce, the request id and the 300 s TTL: an old decision carries another
  `request_hash`. Synced passkeys report 0 in any case.
- A requester decides once per request (D25). Its deadline is its own `--timeout`; at the
  deadline the answer is "no".
- An assertion that fails a check is a deny, never a retry. Exit codes of `approve`:
  0 allow, 1 deny, 2 timeout, 3 error. Only 0 may let the caller continue.

### Rate limit

- The phone counts requests per requester: 10 in a rolling hour by default. It denies
  further ones without showing a card and says so once, next to the label. The
  limit lives on the phone because the relay cannot tell which envelopes are requests
  worth showing, and a stolen key would ignore a limit on the requester.
- The relay's own envelope and push limits apply as for any device.

### Revocation

- A requester is revoked like a computer (ADR 0009): one tap on the phone, 4002 on its
  socket, pairings marked revoked. The phone also forgets the key at once, so a relay that
  ignores the revocation cannot bring the requester back.
- A pending request from a revoked requester disappears from the phone. The requester
  sees its socket close and ends with exit code 3.

### Relay

- The relay learns a new device kind and nothing else: the kind in `devices` (a migration
  of the check constraint), in the presence and hello frames, and in the revocation rules.
  It still sees only sizes, times and routing (I1, I3).
- Older phones do not know the kind. They must not receive a frame with it; V3-A04 decides
  between a capability in `hello` and a raised `MIN_APP_VERSION` (V3-C12).

### Branches A and B

- **Branch B (personal product).** A requester is a peer of the single owner. No
  principals, roles or quorum.
- **Branch A (organisations).** A requester becomes a principal with the role `requester`
  in the signed policy bundle, and a quorum policy can cover its requests (V3-A13). The
  message format, the binding and the verifier stay the same. An OIDC identity check for
  CI (V3-S08) then adds verified claims next to the label.

## Rejected

- **Approval requests through a relay HTTP API.** Breaks I1 and I3.
- **Routing every requester through the home computer.** A gate would then fail whenever
  that computer sleeps. Local clients over a socket (V3-S05) stay possible and use the
  same verifier.
- **A signed token handed to a third party.** A bearer token can be stolen and needs work
  in each resource server.
- **Auto-allow for requesters.** Every allow is a fresh user-verified signature.

## Consequences

- Anyone who can read a requester's key can ask, but cannot decide. What remains is
  approval phishing; the fixed label, the rate limit, "requester says" and one-tap revoke
  are the answer to it.
- The gate is as strong as its caller. A CI step that ignores the exit code, or a job that
  can deploy without the step, is not protected. The documentation must say so.
- An MCP tool on top of this role is a check-in, not a control: the model may ignore a
  deny. It must be labelled that way.
- The verifier must leave the agent and become a package without dependencies (V3-A03), so
  that both peers run the same checks.
