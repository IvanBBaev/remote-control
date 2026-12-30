# ADR 0027 — `enroll`: a new phone without the terminal

Status: Proposed
Deviates from: ADR 0010 ("no passkey add": a new key reaches the agent only by pairing
again at the terminal)
Work package: W-S1 (design); implemented by W-S8 (`enroll`) and W-S9 (key hygiene)
Builds on: D3, D6, D7, ADR 0010, ADR 0017, ADR 0024, ADR 0025
Enforcement point: the agent

## Context

The native app's signing key cannot leave its phone, and it dies when the face or the
fingerprints change or the phone is replaced. Today the cure is to pair again at the
terminal. That takes half a minute at one's own desk, and is a real obstacle for a
colleague's phone on a machine in another place.

## Decision

### The kind

A new decision kind `enroll`, checked like any other kind that needs user verification
(D7). Its payload is `{principal, new_device_id, noise_static_pub, decision_key_spki,
key_level, nonce}`.

- It is signed by a working key of the **same principal**. If none works, an `owner` signs
  it, or a quorum where policy asks for one (ADR 0025).
- It adds a device to an existing principal, with that principal's role and scopes or less.
  It never creates a principal and never raises a role.
- It reaches the agent over the KK session of the signing phone. The relay never delivers
  a key that the agent would trust.

### Proof of possession

The new phone runs the usual XXpsk0 pairing with a code that the signing person passes on
outside the relay. In it the new phone signs the agent's nonce with the new key. The
agent stores the device only if the keys it sees are the ones in the `enroll`.

### States

A device is `pending`, `active`, `suspended` or `revoked`; `replaced_by` names its
successor. Only an `active` device can decide.

- `pending` ends when the proof succeeds, or after 10 minutes.
- A replaced device is revoked in the same step.
- The Noise key and the signing key change together.

### Keys

- Keys are created `ThisDeviceOnly`, so a backup or iCloud Keychain does not copy them to
  another phone.
- `key_level` is `se`, `strongbox` or `tee`. The phone states it and the confirmation shows
  it. 2.0 does not verify attestation, so a policy that requires hardware keys is advisory.

## Rejected

- **A new key delivered by the relay.** The relay could add its own.
- **Recovery by the relay account.** The account routes; it has no authority on a machine.
- **Verified attestation in 2.0.** It needs X.509 and CBOR parsers beyond the budget of
  D13.

## Consequences

- An owner who loses their only phone still needs the terminal. `remotectl` should advise a
  team to have two owners.
- Whoever can sign as an owner can add a phone from anywhere. `enroll` therefore belongs
  in the recommended quorum preset, and every one is written to the audit log (ADR 0026)
  and shown on the principal's other phones.
