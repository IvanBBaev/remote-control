# ADR 0025 — Quorum: the agent counts signatures

Status: Proposed
Deviates from: D25 (the first valid decision resolves a request), for classes under a
quorum policy
Work package: W-S1 (design); implemented by W-S4
Builds on: D7, D10, ADR 0010, ADR 0017, ADR 0024
Enforcement point: the agent

## Context

A team may want two people behind a dangerous action. Something has to count the
approvals. The relay may not (I1), and a phone cannot vouch for another phone.

## Decision

- The policy (ADR 0024) sets `k` for a class of requests, for example `Bash` outside the
  project root, `instruct` or `enroll`. Quorum is off by default.
- Each approver signs today's `CanonicalDecision`. There is no new signed format. The
  agent checks each signature as it does now.
- The agent allows when `k` **distinct principals** have a valid `allow` for the same
  `request_hash`. Two phones of one person count once.
- The principal that started the session or sent the instruction does not count.
- One valid `deny` from a principal with that right ends the request.
- The window is `min(300 s, hook deadline − 10 s)`. At its end the request resolves as
  deny, so Claude Code never waits on a missing approver (I2).
- An `allow` whose device is revoked or suspended before `k` is reached is dropped.
- Every approver sees the same request, because the agent seals it and `request_hash`
  binds it. Phones show how many approvals are in and who gave them.
- If fewer than `k` eligible principals are paired, the agent refuses at once and says so.
- `always`, standing rules (ADR 0018) and batch approval do not apply to a class under
  quorum.

## Rejected

- **Threshold signatures (FROST, multisig).** Secure Enclave keys sign plain ECDSA only,
  and no vetted small library fits the dependency budget of D13.
- **Counting at the relay.** The relay would hold authority.
- **Counting devices.** One person with two phones would be a quorum.
- **A longer window.** The hook's own deadline is the limit.

## Consequences

- Quorum protects against one careless or compromised remote approver. It does not protect
  against the machine's own user, or against an owner who creates two principals for
  themselves at the terminal.
- A second approver who is asleep means a deny. Teams should require quorum for few
  classes.
- The code that counts should be reviewed externally before the product is called
  team-ready.
