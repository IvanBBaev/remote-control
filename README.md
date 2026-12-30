# remote-control

One inbox for every coding agent on your own machines: approve, answer, instruct and
start sessions from your phone, from anywhere, with your transcripts never stored off
your machines.

> **Status: pre-release.** The M1 feature set is built and tested end to end against a
> fake Claude Code (journeys J1–J12, Playwright P1–P9). Not done yet: the public relay
> deployment, the runs on real iPhone / Android phones and with the real `claude` CLI,
> and the first npm release `remotectl@0.1.0`. The native iPhone app (`apps/mobile`)
> runs in the iOS simulator only; it is not on TestFlight yet. Until then, build from
> source (Development below).

## How it works

```
phone (PWA) ──WSS──▶ relay (Railway) ◀──WSS── remotectl (your machine) ──hooks── Claude Code / Codex
      └──────────── end-to-end encrypted (Noise) ────────────┘
```

- **`remotectl`** runs on your machine, receives permission requests through the agent's
  hooks on a loopback-only endpoint, and connects outbound to the relay. No inbound port.
- **The relay** routes encrypted frames between your paired devices, sends Web Push and
  stores account metadata only. It cannot read requests or forge decisions: the computer
  checks the passkey signature on every Allow itself.
- **The phone** is a PWA with passkey login. Every Allow / Always / Answer / Instruct /
  Start requires a biometric bound to that exact request. Deny and "Reply in terminal"
  do not.

Details and the threat model: [SECURITY.md](SECURITY.md).

## Why not Claude Code's Remote Control?

If you use only Claude Code on a claude.ai Pro or Max plan, **Claude Code's built-in
[Remote Control](https://code.claude.com/docs/en/remote-control) already does most of
this today** and is the better choice. remote-control exists for the cases it does not
cover.

| Need                             | Claude Code Remote Control                                                                                                                                                                   | remote-control                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Approvals and questions on phone | Yes, with push and biometric step-up                                                                                                                                                         | Yes: push, approval card, `AskUserQuestion`, "Reply in terminal"                                   |
| Live sessions, diffs, follow-ups | Yes, cross-machine session list and diff pane                                                                                                                                                | Thin live view, diffs fetched on demand, follow-ups to sessions started from the phone             |
| "Always allow" from the phone    | Not documented                                                                                                                                                                               | Yes: this session by default; project settings only if the computer's config allows it             |
| New session in a chosen repo     | Beta via [Projects](https://code.claude.com/docs/en/claude-projects) / [Desktop](https://code.claude.com/docs/en/desktop): Pro/Max, auto mode, Desktop app running, not with Trusted Devices | Any allow-listed folder on any paired computer, permission mode bounded per folder                 |
| Agents other than Claude Code    | No ([Channels](https://code.claude.com/docs/en/channels) permission relay is also Claude-only)                                                                                               | Codex CLI approvals (no questions or follow-ups yet)                                               |
| Auth                             | claude.ai Pro / Max / Team / Enterprise only; not API keys, Bedrock, Vertex, Foundry, gateways, ZDR                                                                                          | Any — it only talks to your local agent's hooks                                                    |
| Where the transcript lives       | On Anthropic's servers while connected                                                                                                                                                       | Never leaves your machines; relay sees metadata only                                               |
| History and cost per project     | Not documented ([cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web) show usage limits only)                                                                             | Sessions, tool calls, active time, approvals per repository (kept on the computer); no token costs |
| Maturity                         | Shipped, supported by Anthropic                                                                                                                                                              | Pre-release, one maintainer                                                                        |

### Other tools

Each row was checked against the product's own public pages on the date shown. These
products change quickly, so check the linked page before you decide.

| Product                                                                                                           | Agents and setup                                                                                | Approve from the phone                                              | Where the session lives                                    | Checked            |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------ |
| [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control)                                      | Claude Code, on a claude.ai plan; API keys are not supported                                    | Yes, with push                                                      | On Anthropic's servers                                     | (as of 2026-12-30) |
| [Claude Code Channels](https://code.claude.com/docs/en/channels)                                                  | Claude Code; research preview, custom channels need a development flag                          | Yes, through a chat plugin such as Telegram or Discord              | Prompts pass through the chat service you connect          | (as of 2026-12-30) |
| [Codex on mobile](https://learn.chatgpt.com/docs/remote-connections)                                              | Codex on a Mac or Windows computer running the ChatGPT desktop app; no setup from the Codex CLI | Yes, including "Always approve"                                     | Work runs on your computer; the phone goes through ChatGPT | (as of 2026-12-30) |
| [Cursor](https://docs.grok.com/build/agents-window/cloud-agent/mobile) (its docs now call the product Grok Build) | Its own agents, in the cloud or handed over from your computer; paid plans                      | Not documented on the mobile page                                   | The agent loop and conversation state run in its cloud     | (as of 2026-12-30) |
| [Coucou](https://github.com/Louis-CFM/coucou)                                                                     | Claude Code, Codex, Cursor, Gemini CLI and more; phone apps for iPhone (beta) and Android       | Yes, Face ID on every Allow on iPhone                               | iPhone app syncs through your own iCloud, encrypted        | (as of 2026-12-30) |
| [Happy](https://github.com/slopus/happy)                                                                          | Claude, Codex, Grok, Gemini and more; self-hostable server                                      | Yes, [Allow/Deny prompts](https://happy.engineering/docs/features/) | End-to-end encrypted between your devices                  | (as of 2026-12-30) |
| [Grass](https://codeongrass.com)                                                                                  | Claude Code and OpenCode, on a hosted VM or your own machine                                    | Yes, with push                                                      | On the hosted VM, unless you use your own machine          | (as of 2026-12-30) |

What remote-control does differently: each approval is signed on the phone for one exact
request, your computer verifies the signature before acting, and the relay in between
cannot read or forge it. We found no signed approval described on the pages above; that
is not proof that a product lacks one. Coucou and Happy already ship
and have far more users, so try them first if you want an app you can install today.

Sources: the linked Claude Code docs pages and the
[hooks reference](https://code.claude.com/docs/en/hooks), as summarised in
[the product analysis](docs/analysis/reports/01-product.md) (§2.1–2.3, §4.2). If Remote
Control gains "Always" from the phone and a non-Claude agent, this project stops.

## Quick start

> Not published yet: the first public version is **`remotectl@0.1.0`**. The commands
> below are the intended flow; from source, run `pnpm build` and use
> `node apps/agent/dist/cli.mjs` in place of `remotectl`. How long setting up takes is
> still being measured with a first outside user.

You need an invite code from the relay operator, a phone with a passkey (Face ID, Touch
ID or a screen lock) and, on the computer, Node 22 or later.

**1. On the phone** — open the invite link, then follow the app:

1. **Create passkey**, and save the recovery code it shows once.
2. **Install the app** (Add to Home Screen; on iPhone this is required for notifications)
   and open it from the icon.
3. **Turn on notifications.**
4. **Add a computer**: name it, and the app shows a one-time `remotectl login …` command.

**2. On the computer** that runs your coding agent:

```sh
npm install -g remotectl@0.1.0
remotectl login --relay https://<relay host> rc-enroll:…   # the command the phone showed
```

`login` writes the relay address into the config file (creating it) and prints the next
steps. Add the folders the phone may work in to that file next to the `relay` entry
`login` wrote (`remotectl status` prints its path; `repositories` is the allow-list,
editable only here):

```json
{
  "relay": { "url": "https://<relay host>" },
  "repositories": ["/Users/you/code/my-project"]
}
```

Then:

```sh
remotectl hooks install       # Claude Code hooks; --agent codex or --agent gemini for those CLIs
remotectl install             # runs the agent as a login service (launchd, systemd --user, Task Scheduler)
remotectl pair                # prints a QR code and a 12-character code
```

**3. Back on the phone** — scan the QR code or type the code, check that both screens show
the same fingerprint, and tap **The codes match**.

**4. Check it end to end:**

```sh
remotectl status --self-test  # sends a test request; approve it on the phone
```

Claude Code runs hooks only in folders you trusted, so open each allow-listed folder in
Claude Code once. `remotectl status` and the phone's **Can't connect?** list show which
check fails and how to fix it.

Install it globally, not through `npx`: the service must point at a stable path
([ADR 0002](docs/adr/0002-install-from-npx-refuses.md)). Every release is published from
GitHub Actions with npm provenance; check it with `npm audit signatures`. How releases are
cut: [docs/release-checklist.md](docs/release-checklist.md).

## Everyday use

| Command                         | What it does                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `remotectl status`              | Config, allowed folders, keys, hooks, the setup checklist and the local counters |
| `remotectl stats [--json]`      | Requests and approvals of the last 7 days by kind of tool (opt-in, see below)    |
| `remotectl pause [--for 2h]`    | Hand every request straight back to the terminal; nothing reaches the phones     |
| `remotectl resume`              | End a pause                                                                      |
| `remotectl devices`             | List paired phones                                                               |
| `remotectl devices revoke <id>` | Unpair a phone; it must pair again                                               |
| `remotectl peers revoke <id>`   | Forget a phone's key on this computer only (works offline)                       |
| `remotectl logs [-f]`           | Print (or follow) the agent log                                                  |
| `remotectl update`              | Check npm for a newer version (never installs it)                                |
| `remotectl uninstall`           | Remove the login service; `remotectl hooks remove` removes the hooks             |
| `remotectl run`                 | Run the agent in the foreground instead of as a service                          |

Optional settings in `config.json`:

| Key                                         | Default       | Effect                                                                                  |
| ------------------------------------------- | ------------- | --------------------------------------------------------------------------------------- |
| `repositories[].maxPermissionMode`          | `"default"`   | Highest mode the phone may start a session in: `plan`, `default` or `acceptEdits`       |
| `always.destinations`                       | `["session"]` | Add `localSettings` / `projectSettings` to let "Always" write to Claude Code's settings |
| `hooks.holdSeconds`                         | `1800`        | Seconds to wait for a phone decision in Claude Code and Codex                           |
| `hooks.gemini.holdSeconds`                  | `120`         | Seconds to wait for a phone denial in Gemini. The phone cannot approve Gemini calls.    |
| `agent.onExpire`                            | `"handoff"`   | At that deadline: hand back to the terminal, or `"deny"`                                |
| `agent.sessions`                            | `"cli"`       | `"sdk"`: run phone-started sessions through the Agent SDK (API-key users, see below)    |
| `notifications.turnFinished` / `needsInput` | `false`       | Also push when a turn ends / the agent waits for input                                  |
| `transcripts.backfill`                      | `false`       | Rebuild a session's view from its Claude Code transcript when the agent first sees it   |
| `stats.demand`                              | `false`       | Count held and approved requests for `remotectl stats`; stays on this computer          |

Run `remotectl hooks install --agent gemini` to apply the shorter window to existing
Gemini hooks or after changing the setting.

A folder is written as a plain path or as `{ "path": "…", "maxPermissionMode": "plan" }`.

**Agent SDK sessions (API key only).** With `agent.sessions` set to `"sdk"`, sessions
started from the phone run through the Claude Agent SDK instead of `claude --bg`
([ADR 0015](docs/adr/0015-claude-sdk-sessions.md)). Install the SDK next to the agent
(`npm i -g @anthropic-ai/claude-agent-sdk`), and give the agent `ANTHROPIC_API_KEY` in
its environment. The key is never read from `config.json`. A session that runs on a
claude.ai login is refused. A request nobody answers is denied, because there is no
terminal to hand it to.

On the phone, **Computers** lists each paired computer with its setup checks, history
per repository and paired phones (each with **Revoke**), and **Delete account**, which
removes the account and everything the relay keeps about it. The screens and their
states are described in [docs/product/screens.md](docs/product/screens.md).

## Approvals for scripts and CI

remote-control only handles prompts from coding agents. A command that lets a deploy job or
a script wait for a signed approval from your phone is not built. If you would use one, open
a [signed approval request](https://github.com/IvanBBaev/remote-control/issues/new?template=signed-approval-request.yml)
and describe the case; we will build it only if enough people ask.

## Repository layout

| Path                        | What                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- |
| `apps/agent`                | `remotectl` — home agent and CLI, [published to npm](docs/release-checklist.md) |
| `apps/relay`                | Fastify relay — see [apps/relay/README.md](apps/relay/README.md)                |
| `apps/web`                  | Phone PWA (React, Vite)                                                         |
| `apps/mobile`               | Native iPhone app (Expo): agents inbox, session view, Live Activity             |
| `packages/protocol`         | `rc/v1` envelope and message schemas (zod)                                      |
| `packages/crypto`           | Noise `KK` / `XXpsk0` over WebCrypto                                            |
| `packages/phone-core`       | Phone logic shared by the PWA and the native app: relay API, realtime, pairing  |
| `packages/log`              | pino logger with payload redaction                                              |
| `packages/fake-claude-code` | Test double for Claude Code and Codex hooks                                     |
| `packages/test-harness`     | End-to-end journeys (J1–J12) and the privacy gate                               |
| `e2e`                       | Playwright specs for the PWA                                                    |
| `docs`                      | [Roadmap](docs/analysis/ROADMAP.md), ADRs, screens, verification logs, runbook  |

## Development

Requirements: Node 24 (see `.nvmrc`; `remotectl` itself runs on Node 22 or later), pnpm 11
(via corepack).

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm check      # typecheck, lint, format check, tests with coverage, build
pnpm test:e2e   # Playwright against the built PWA and a local relay
```

Running the relay locally: [apps/relay/README.md](apps/relay/README.md).

## Security

Read [SECURITY.md](SECURITY.md) for the guarantees, the non-guarantees and the threat
model. Report vulnerabilities privately via
[GitHub security advisories](https://github.com/IvanBBaev/remote-control/security/advisories/new),
not as public issues.

## License

[MIT](LICENSE)
