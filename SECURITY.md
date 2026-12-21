# Security

remote-control lets a phone approve, answer and start AI coding agent sessions on your
own machines through a hosted relay. The agent checks commands against its local
policy and the keys recorded at pairing. Which checks it can perform depends on the
phone and the pairing.

> **Status: pre-release.** This page describes the current source tree. The first
> public npm release is pending. See the [README](README.md) for setup and limitations.

## Reporting a vulnerability

Report privately through GitHub:
[Security → Report a vulnerability](https://github.com/IvanBBaev/remote-control/security/advisories/new).
Do not open a public issue for a security problem.

This is a one-person project; expect an acknowledgement within a week. There is no bug
bounty. Only the latest commit on `main` (and, once published, the latest `remotectl`
release) is supported.

## Components and trust boundaries

| Component                        | Holds                                       | Trusted for                                          |
| -------------------------------- | ------------------------------------------- | ---------------------------------------------------- |
| Phone (PWA browser profile)      | Device key, access to a passkey             | Displaying requests and requesting user verification |
| Native iOS app                   | Device key and a separate signing key       | Displaying requests and signing decisions            |
| Relay                            | Account metadata, routing, presence         | Account authentication, delivery and serving the PWA |
| Agent `remotectl` (your machine) | Device keys, project allow-list, spawn argv | Enforcing local policy and checking phone decisions  |
| Local coding agent               | Your user permissions                       | Whatever it can already do locally                   |

**The relay also serves the PWA.** A compromised deployment can send changed JavaScript
to the browser. That code runs at an endpoint, where it can read decrypted content
and show a different request from the one it asks you to sign. A valid signature
proves which bytes were signed. It cannot prove what the screen showed. If you need
to separate the client from the relay deployment, use an independently obtained
native build and verify its source.

## Guarantees (design conditions)

1. **The agent authenticates the paired phone.** With trusted endpoint code and
   uncompromised keys, a relay handling a Noise `KK` session can drop, delay or replay
   traffic but cannot produce a fresh authenticated command. The agent also checks
   the decision against the request and its expiry.
2. **Allow, Always, Answer, Instruct and Start require proof bound to the decision.**
   The [pairing modes](#how-the-agent-checks-a-decision) below determine who verifies
   it. Deny, Stop and read-only views do not require a fresh signature.

3. **Spawning is a fixed argv.** `--dangerously-skip-permissions`, `bypassPermissions`,
   `dontAsk`, `--allowedTools` and `--settings` are never emitted. A start may carry a
   permission mode (`plan` or `acceptEdits`, M2-09) only up to the bound set per
   repository in the local config; the mode is part of the signed start and the agent
   refuses one above the bound before anything runs (ADR 0006). A CI gate (`apps/agent/scripts/check-argv-policy.mjs`)
   restricts process creation to the CLI and service-manager adapters.
4. **The project allow-list and relay URL are local config**, not protocol fields, and
   cannot be changed from the phone. Paths are resolved with `realpath` and must lie
   inside an allow-listed root. The same holds for `always.destinations`: "Always" writes
   allow rules to a settings file only if that file is listed there (default: session
   only), and the chosen destination is part of the signed canonical decision.
5. **The hook endpoint is local.** It binds to `127.0.0.1`
   only, requires a per-install token and has no "decide" API. Decisions arrive only over
   the agent's outbound WebSocket session.
6. **Cards mark hidden characters** (V3-S03). Bidi
   overrides, zero-width and control characters are shown as visible `⟨U+XXXX⟩` markers
   on every card, and the agent applies the same reveal to the sealed push summary
   (project, tool label, summary line) before it seals it, so the lock-screen
   notification, the widget and the future Live Activity show marked text without
   running any reveal of their own. A Live Activity shows only the summary's project and
   tool label, never the summary line or other free text.

Design invariants for trusted endpoints:

- **I1** — Nothing runs on your machine because the relay said so.
- **I2** — The agent never leaves Claude Code hanging: an undecidable request is released
  or denied before Claude Code's hook timeout; an undeliverable decision is dropped,
  never queued.
- **I3** — The relay handles routing metadata. Message bodies, transcripts and sealed
  push summaries stay encrypted and out of logs.
- **I4** — The agent never auto-updates its code. Service installation needs a stable
  path and refuses an ephemeral `npx` cache.

## What this does not protect against

A prompt-injected or malicious Claude Code session already runs with the user's full
permissions. It can read the agent's key file, edit `~/.claude/settings.json`, or kill
the agent. The loopback hook API can request a phone decision but has no endpoint
for granting one. Protect the local account and its files independently.

Recommended hardening (a ready-made snippet is _planned_): `permissions.deny` for `Read`
and `Edit` of the agent's config and data directories and of `~/.claude/settings.json`,
`disableBypassPermissionsMode: "disable"`, and a `ConfigChange` hook that blocks changes
while a remote session is active.

## Threat model

Assets: the ability to execute on your machine; permission-request content (commands,
paths, diffs, prompts — often secrets); account and device identity; availability of the
approval path.

| Actor                                                      | Can                                                                                | Cannot (by design)                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Compromised relay handling traffic between trusted clients | See metadata, drop, delay, replay, revoke, send fake push, skip relay-side checks  | Read encrypted content or generate a paired phone’s authenticated command                |
| Compromised host serving the PWA                           | Deliver modified client code, read content in that client, misrepresent a decision | Change an independently installed native binary through a PWA update                     |
| Other tenant                                               | Hit public endpoints, create accounts (invite code required)                       | Route to your devices (routing is keyed by the authenticated socket's user)              |
| Stolen phone, locked                                       | Read notifications visible on the lock screen                                      | Use the native signing key while locked                                                  |
| Stolen phone, unlocked                                     | View sessions, Deny, Stop                                                          | Sign a new approval without the required user verification                               |
| Stolen session cookie                                      | Call the relay API as you                                                          | Decrypt a paired session or sign an approval with the cookie alone                       |
| Attacker on your LAN                                       | Nothing: no inbound port, hook endpoint is loopback-only                           | —                                                                                        |
| npm supply chain (agent dependencies)                      | Full compromise if a malicious version is installed                                | Mitigated, not prevented (see Supply chain)                                              |
| Prompt-injected Claude Code session                        | Everything you can do locally                                                      | Approve its own request remotely                                                         |
| Lost machine                                               | Holds the agent key and relay token                                                | Keep access once you revoke the device from the phone (the relay deletes the token hash) |

## How the agent checks a decision

- **PWA with paired passkeys.** The relay checks the WebAuthn assertion for the
  decision hash. The agent independently verifies the assertion against a public key
  received at pairing, including the challenge, origin, relying party and user
  verification flag. [WebAuthn user verification](https://www.w3.org/TR/webauthn-3/#user-verification)
  can use a PIN or biometrics.
- **Native iOS app.** The agent checks a P-256 signature over the decision hash using the
  device public key exchanged at pairing. The signature travels inside the encrypted
  command. On physical devices the app requests a Secure Enclave key tied to the
  current biometric enrollment. The simulator uses a software key. The agent verifies
  the signature and requires the paired key to be marked as user-verified. It does
  not receive hardware attestation.
- **Legacy relay-trust pairing.** A peer without either verification key relies on
  the relay for the passkey check. The agent still authenticates the encrypted
  session and compares the decision hash, but a compromised relay could skip user
  verification. New pairings without verification keys are refused by default.
  `remotectl pair --allow-relay-trust` explicitly permits this weaker mode. Register
  a passkey and re-pair to enable independent verification.

## What the relay sees and stores

**Sees in plaintext:** your user id (from the authenticated socket), sender and recipient
device ids, message kind, session id, counter, byte length, timestamps, and, for PWA
decisions, the hash and WebAuthn assertion supplied for verification.
The relay composes push payloads that carry
metadata (envelope id, device, expiry) plus, when the agent sent one, a notification
summary (project, tool label or turn-notice label, one secret-masked line; a finished
turn carries no line, since the last assistant message may quote files) that the agent
sealed with a per-pairing key. The relay forwards the sealed bytes without that key
(ADR 0001).

For native alerts, Apple Push Notification service (APNs) receives a generic alert
that can include the machine name, routing metadata and the optional sealed summary.
The iOS Notification Service Extension opens the summary locally. If it cannot,
the generic alert remains. Review lock-screen preview settings before enabling push.

**Stores (Postgres):** users (random handle), passkey public keys, one hashed recovery
code, devices (kind, name, created / last seen / revoked), pairings, push subscriptions,
session hashes, agent token hashes, short-lived pairing slots, and an audit log (event,
user, device, timestamp — no bodies). Request logs with IPs are kept 14 days, audit
events 90 days.

**Never stores:** message bodies, transcripts, permission-request content, decisions'
payloads, e-mail addresses or any queued message — there is no message table and
no store-and-forward; a frame the recipient cannot receive is dropped. Presence lives in
memory. Logs redact tokens, cookies, payloads, ciphertext, push endpoints, WebAuthn
challenges and pairing codes.

## Cryptography

- Phone ↔ agent sessions: `Noise_KK_25519_AESGCM_SHA256`, re-handshake on every
  reconnect, strict counters, header bound as AAD so the relay cannot re-address frames,
  padded frames.
- Pairing: `Noise_XXpsk0_25519_AESGCM_SHA256`; the PSK comes from a one-time code the
  relay never sees, in a single-use five-minute slot with fingerprint confirmation on
  both ends.
- Node and the PWA use the WebCrypto backend. The native app uses the noble backend
  for session cryptography and the iOS device signing key for decisions.
- Accounts: passkeys only, no e-mail, `__Host-` session cookie `SameSite=Strict`.

## Supply chain

- The `remotectl` package bundles the CLI, ships files from `dist/` and has no install
  scripts. SDK sessions require a separate installation of the Claude Agent SDK.
  A test checks the packed file list.
- Releases are published only by npm trusted publishing from a tagged GitHub Actions run
  with provenance (_planned_ with the first release). Verify an install with
  `npm audit signatures`.
- The repo installs with a frozen lockfile and pnpm `minimumReleaseAge` of 7 days, so a
  freshly published (possibly compromised) dependency version is never picked up.
- `remotectl update` checks for a newer version. You choose when to install it.
