# ADR 0026 — Audit: a hash chain on the agent, anchors elsewhere

Status: Proposed
Deviates from: nothing; adds a local record beside the relay's `audit_log`, which stays as
it is
Work package: W-S1 (design); implemented by W-S5 (chain, verify) and W-S6 (anchors, export)
Builds on: D7, ADR 0009, ADR 0010, ADR 0017, ADR 0024
Enforcement point: none; the log is evidence, not a control

## Context

"Who approved this, and what exactly did they see?" has no answer today. The relay may not
hold it (I3). A plain file on the computer can be rewritten by whoever the record is
about.

## Decision

### The chain

- The agent appends JSON lines to `audit.log` in its data directory, mode 0600:
  `{seq, ts, kind, principal, device, request_hash, tool, body_hash?, decision,
policy_version, signature_ref, prev_hash, entry_hash}`.
- `entry_hash` is the SHA-256 of the canonical JSON of the entry without `entry_hash`. It
  covers `prev_hash`.
- The summary and text live in a sidecar file and appear in the chain only as `body_hash`.
  A body can be erased and the chain still verifies.
- The decision's signature is kept, with the data needed to check it against the pinned
  key. A reader does not have to take the agent's word for who approved.
- Logged: decisions, releases to the terminal, pairing, revocation, role and policy
  changes, delegations, rule creation and every rule use.
- Files are kept for 180 days and rotated; the first entry of a file carries the last hash
  of the file before.
- Writing never delays or fails a decision (I2). A failed write is reported and leaves a
  marked gap.

### Verification

`remotectl audit verify` checks the order, the hashes and the signatures. It exits with an
error that names the first bad `seq`.

### Anchors

- Every N entries, and at least every 10 minutes while the agent runs, the agent sends
  `{agent_device_id, seq, head_hash, ts}` to the relay and, over the KK session, to each
  connected phone.
- The verifier compares the log with the anchors. A `seq` that went back, or a head that
  differs, means the log was rewritten.
- An anchor is metadata: a counter and a hash over entries that contain random ids (I3).
  The relay can report "no anchor since T".

### Export

An owner's device asks for the log over the KK session and checks it locally. The relay
stores no log.

### Order

Chain and local verify first, then anchors, then export.

## Rejected

- **Entries at the relay, even hashed.** The hash of a short command can be guessed.
- **A log at the relay only.** Breaks I3.
- **A public transparency log.** Out of proportion for this product.

## Consequences

- The local chain alone detects damage and careless edits. Someone with the machine's
  account can rebuild it; only the anchors show that.
- A compromised machine can stop logging or write false entries from then on. The log is
  evidence about the past, not prevention.
- The sidecar holds plaintext on the computer it came from. It needs the same care as
  Claude Code's own transcripts.
