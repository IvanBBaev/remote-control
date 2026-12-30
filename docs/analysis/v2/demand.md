# Demand evidence (V2-P02)

What people who cannot use the vendor's own phone remote say in public, and whether they
would install this product. It tests assumption A4 of the
[v2 product report](reports/01-product.md) and records the K4 baseline.

Status: public threads only, read on 2026-12-31. No interviews were held.

## How to read the table

- **Nobody was asked.** "Would install" is inferred from the text of the thread. `yes` means
  the thread describes a need this product covers and no objection to a third-party tool.
  `no` means it names a blocker, or a solution that already satisfies the author.
- One row is one thread, or one comment where the link points to a comment. Dates are when
  it was opened or posted. Reaction and comment counts are as read on 2026-12-31.
- Authors are not named.

## Threads

| #   | Date       | Source                                                                                      | Setup                                                   | What they ask for                                                                                                                              | Would install |
| --- | ---------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 1   | 2026-02-26 | [claude-code#28795](https://github.com/anthropics/claude-code/issues/28795)                 | Claude Code on Bedrock with AWS SSO                     | Remote Control without a claude.ai login. Open, 102 👍, 14 comments; one commenter was building a Microsoft Teams bridge instead               | yes           |
| 2   | 2026-04-19 | [claude-code#50642](https://github.com/anthropics/claude-code/issues/50642)                 | Bedrock through a VPC endpoint, sandboxed EC2 instances | Monitor and answer sessions from a phone. Closed as a duplicate of row 1. An outbound connection to a relay may not be allowed there           | yes           |
| 3   | 2026-04-20 | [claude-code#50977](https://github.com/anthropics/claude-code/issues/50977)                 | Anthropic API key, or a `setup-token` login             | Remote Control for users who pay through the API. Closed                                                                                       | yes           |
| 4   | 2026-12-08 | [claude-code#115314](https://github.com/anthropics/claude-code/issues/115314)               | Bedrock, Vertex, or a custom base URL                   | An always-on daemon with approvals on the phone, a service installer and a health check. Prefers a built-in one: says third-party bridges drift | yes           |
| 5   | 2026-09-20 | [claude-code#95744](https://github.com/anthropics/claude-code/issues/95744)                 | A gateway next to a subscription                        | A second model provider inside one Remote Control session. Closed as not planned. Wants model routing, which this product does not do          | no            |
| 6   | 2026-05-19 | [claude-code#60433](https://github.com/anthropics/claude-code/issues/60433)                 | Claude Code in VS Code, login not stated                | Push notification and approve or deny on the phone. Closed by the author, who chose to build it from hooks and a relay                         | no            |
| 7   | 2026-08-17 | [codex#38963](https://github.com/openai/codex/issues/38963)                                 | Codex CLI on Windows; commenters on Linux, WSL, a VPS   | See, steer and approve a running CLI session from the phone. Open, 17 👍. Needs the Codex adapter, which does not exist yet                    | yes           |
| 8   | 2026-09-06 | [codex#43273](https://github.com/openai/codex/issues/43273)                                 | Codex CLI on native Windows, under a second account     | The terminal and the phone driving one live session. A commenter cancelled a subscription over this. Needs the Codex adapter and Windows       | yes           |
| 9   | 2026-10-13 | [codex#53674](https://github.com/openai/codex/issues/53674)                                 | Codex app and CLI through mobile Remote                 | Proof, bound to the exact action, that a person approved it and that an agent cannot forge or replay. The closest match to signed decisions    | yes           |
| 10  | 2025-08-13 | [Hacker News comment](https://news.ycombinator.com/item?id=44888785) on a competitor launch | A company with several seats                            | The same product on premises, otherwise it is never approved internally. Offers to pay per seat                                                | yes           |
| 11  | 2025-08-13 | [Hacker News comment](https://news.ycombinator.com/item?id=44883448) on the same launch     | One developer with a laptop                             | A direct connection only; will not send code through someone else's server. Stays with VNC                                                     | no            |

Eleven rows: eight `yes`, three `no`. Two of the eight (7 and 8) depend on Codex support.

## Evidence against

- **The built-in feature is enough for many.** When a similar tool was
  [posted in June 2026](https://news.ycombinator.com/item?id=48612844) (39 points), two
  commenters answered that Claude Code's Remote Control already does this. Others in the
  thread called it unreliable.
- **Similar launches drew little interest.** An approve-from-phone tool built on ntfy
  [got 5 points](https://news.ycombinator.com/item?id=47111171) in February 2026. The larger
  response, [310 points](https://news.ycombinator.com/item?id=44878650), came in August 2025.
- **The need is already being served.** Rows 1, 4, 5 and 7 each have replies from authors of
  competing tools, some of which also need no Anthropic login.
- **The vendor can close the gap.** Row 1 is still open, so K1 can still be met.
  [Market watch](../../verification/market-watch.md) checks this monthly.

## What it shows

- The group in A4 exists and says so in public: people on Bedrock, API keys and gateways are
  locked out of Remote Control. Row 1 is the strongest single signal.
- Its size is still unknown. Reactions count people who found an issue, not users.
- Self-hosting and where the data goes decide the answer for companies (rows 2, 10, 11).
- Verifiable approval is requested by one thread only (row 9). That is too little to call it
  a reason to buy.
- Threads over-represent people with a complaint, and they were found by searching for the
  complaint. The share of `yes` is not a conversion rate.

## K4 baseline

K4: 90 days after 1.0 is tagged, fewer than 3 external people with at least 5 approvals each.

**Baseline on 2026-12-31: 0 external people.** 1.0 is not tagged, `remotectl` is not on npm
and no public relay runs, so nobody outside the project could have used it. The 90 days have
not started.

## Still open

Interviews with people the owner names (roadmap question Q-P5). Add them to the table with an
interview id instead of a link, and with the answer they gave to "would install".
