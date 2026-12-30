# ADR 0024 — Principals, roles and a policy that only restricts

Status: Proposed
Deviates from: D25 (every request goes to every paired phone) and the single-owner reading
of D8, for pairings with more than one person
Work package: W-S1 (design); implemented by W-S2 (principals), W-S3 (policy) and W-S7
(delegation)
Builds on: D3, D6, D7, D8, D13, ADR 0009, ADR 0010
Enforcement point: the agent

## Context

Today every paired phone belongs to the owner and may do everything. With a second person
that is wrong twice: an approver runs code as the machine's user, and every extra phone
reads all commands, diffs and answers.

The relay knows accounts, not authority. A role that the relay hands out would let the
relay decide who may approve (I1).

## Decision

### Principals

- The agent keeps a principal table next to its peers: `{principal_id, display,
role_ceiling, scopes[], devices[], lease_until?}`. A principal is a person; one person
  may have several devices.
- A principal is added at the terminal, or by an `enroll` or `delegate` that an owner
  signed (ADR 0027 and below). Nothing the relay sends adds or raises one.
- Peers paired before this change become devices of one `owner` principal. For a single
  owner nothing changes.

### Roles

Each role includes the ones after it: `owner`, `approver`, `responder`, `viewer`.

| Role        | May send                                                                      |
| ----------- | ----------------------------------------------------------------------------- |
| `viewer`    | nothing; reads requests and sessions in scope                                 |
| `responder` | `deny`, `terminal`, stop; `answer` only where policy allows it                |
| `approver`  | also `allow`, `always` for the session, `answer`, `instruct`                  |
| `owner`     | also `start`, `always` in settings files, `enroll`, `delegate`, rules, policy |

- `remotectl invite --role <role> --scope <project> --ttl <time>` prints the usual pairing
  code (D6). The role is bound into the pairing prologue and shown in the confirmation
  prompt. Without `--role` it is `viewer`.
- The agent refuses a decision outside the role with the reason `role`.

### Scopes

The agent filters what it sends: a request, session or summary outside a principal's
scopes is never sealed for that principal's devices. Hiding it on the phone would be too
late.

### Leases

A team peer has a lease of 30 days, renewed by every valid signed decision or by an owner.
After it the peer is suspended. This bounds what a relay gains by withholding a
revocation. A single owner's peers have no lease.

### Delegation

An owner signs `{kind: "delegate", delegate_device_id, role, scope, not_after, max_uses?}`
with user verification. It raises an already paired device for at most 24 hours by the
agent's clock. A delegate cannot delegate. Taking it back needs no user verification.

### Policy bundle

- Canonical JSON `{v, org_id, version, issued_at, valid_until, rules[],
revoked_principals[], signature}`, signed by an admin's device key.
- The agent pins the admin key at `remotectl org enroll`, after a fingerprint check at the
  terminal.
- A bundle is accepted only if its signature is valid, its `version` is greater than the
  stored one, and it has not expired. The default lifetime is 14 days.
- `effective = local configuration ∩ role ceiling ∩ policy`. A rule that would widen
  anything is ignored and logged as `policy_widen_ignored`.
- When a bundle expires, only owners keep their rights. The agent does not hang (I2).
- `remotectl policy reset`, at the terminal only, removes the organisation.
- The bundle travels from an admin's phone over the KK session. The relay may store it as
  an opaque blob of at most 16 KiB.

## Rejected

- **Roles at the relay.** The relay would hold authority. Its organisation records are
  labels for the UI, and the agent never reads them.
- **A policy that can add approvers.** The admin key would become remote root on every
  enrolled machine.
- **Policy evaluated by the relay.** Its conditions need plaintext (I3).
- **SSO and SCIM in 2.0.** They need identities that D8 does not store.

## Consequences

- Adding a person to N machines takes a step at N terminals, or an `enroll` for each.
- A stolen admin key can lock people out until someone resets at the terminal. It cannot
  let anyone in.
- A `viewer` still reads plaintext. An `approver` has a shell. SECURITY.md must say both
  (W-S15).
- None of this protects against the machine's own user, who can edit the agent's files.
