# Antigravity CLI: hook and permission surface (V2-P16)

As of 2026-12-30. Read-only research of the vendor's documentation; nothing was run
against a real CLI. Checks assumption A6 of the
[v2 product report](reports/01-product.md): "Antigravity CLI exposes no
`PermissionRequest`-class hook".

**Result: A6 holds. Decision: no-go for a hook adapter now; the adapter stays frozen.**

## Mechanism

| Surface                | What it offers                                                                                                                                                                  | Source                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Hooks                  | Shell commands with JSON on stdin and stdout. Events: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`. No event for a permission prompt. | https://antigravity.google/docs/hooks              |
| Hook config            | `.agents/hooks.json` in the workspace, `~/.gemini/config/hooks.json` globally, or a plugin's `hooks.json`                                                                       | https://antigravity.google/docs/hooks              |
| `PreToolUse` decisions | `allow` (pass-through, not an approval), `auto_approve`, `deny`, `ask`, `force_ask`, `deny_unless_prior_grant`                                                                  | https://antigravity.google/docs/hooks              |
| Hook failure           | A timeout (default 30 s), crash or invalid output is ignored and the call continues as if there were no hook. Only hooks required by an organization fail closed.               | https://antigravity.google/docs/hooks              |
| Permission rules       | `action(target)` lists, evaluated Deny > Ask > Allow. Personal accounts start in `auto` mode when the terminal sandbox is available.                                            | https://antigravity.google/docs/permissions        |
| ACP                    | `agy acp` speaks JSON-RPC over stdio. The client receives the permission request and answers Allow or Deny; the turn waits for the answer.                                      | https://antigravity.google/docs/ide/extensions/acp |
| Vendor remote control  | `/remote-control`: tool confirmations can be answered from a browser or phone signed in to the same Google Account                                                              | https://antigravity.google/docs/remote-control     |

## Why not a hook adapter

- `PreToolUse` fires before the permission check and its input does not say whether a
  prompt would follow. An adapter would send the phone every matched tool call, including
  those that the user's rules or `auto` mode would let through.
- The adapter would have to duplicate the CLI's rule evaluation to filter them, and drift
  with every release.
- An unanswered request falls back to the CLI's own policy. In default mode that is the
  terminal prompt, as with Claude Code. In `auto` mode the call may run unprompted.
- F20 of the product report ("no official mobile-approval product") no longer holds: the
  vendor now ships its own remote approvals.

## What would work

ACP carries real permission requests, so an adapter would be an ACP client that owns the
session, like the `claude-sdk` adapter ([ADR 0015](../../adr/0015-claude-sdk-sessions.md)).
It could not attach to a session that the user started in a terminal.

## Reopen when

- the hooks page lists an event for permission prompts, or `PreToolUse` input says that a
  prompt would follow; or
- users ask for Antigravity support, in which case start with an ACP spike against a real CLI.
