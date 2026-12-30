# Market watch

Dated results of `pnpm tsx tools/market-watch`, which checks the public pages behind the
kill criteria K1–K3 ([v2 product report](../analysis/v2/reports/01-product.md) §5.3). Run it
monthly; `--dry-run` prints the verdicts without adding rows.

The check matches wording, not meaning. `holds`: the criterion is not met. `review`: the
wording changed, so read the page before you act. `unknown`: a page could not be fetched.

| Date       | Criterion | Result | Note                                                 |
| ---------- | --------- | ------ | ---------------------------------------------------- |
| 2026-12-30 | K1        | holds  | API keys not supported; "Always allow" not mentioned |
| 2026-12-30 | K2        | holds  | setup from the Codex CLI is ruled out                |
| 2026-12-30 | K3        | holds  | no signed decisions with an audit log mentioned      |
