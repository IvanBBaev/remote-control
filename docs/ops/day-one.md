# Day one — from a bought domain to the first approval

The owner's ordered checklist for going live: the relay on Railway behind the final
domain (Q2, M0-02b, M0-26b) and the first `remotectl` on npm (Q15, M0-27b, M1-09b). The
steps are spread over the [runbook](runbook.md), the
[relay README](../../apps/relay/README.md), `.env.example` and the
[release checklist](../release-checklist.md); this page puts them in the one order that
works. Tick each box in a copy of this list (a GitHub issue works).

Some steps cannot be undone, which is why the order matters:

- `RC_RP_ID` and `RC_ORIGIN` are part of every passkey. Changing them later strands every
  passkey, so they are final before anyone registers, and nobody registers on the
  `*.up.railway.app` host.
- Rotating the VAPID keys invalidates every push subscription, so they exist before the
  first phone subscribes.
- npm's trusted publisher can only be added to a package that already exists, so the
  placeholder `0.0.1` comes first.
- "Wait for CI" and the usage limits are set before the first automatic deploy.

The two tracks are independent until step C, which needs both.

## A. Relay and domain (Q2)

Before the first deploy:

- [ ] Buy the domain and pick the relay host, e.g. `rc.<domain>`. This host becomes
      `RC_RP_ID` for good.
- [ ] Railway: Hobby plan, create the project, and `railway link` it from the repository
      root.
- [ ] Workspace → Usage → limits: alert at $8, hard limit at $15
      ([Cost check](runbook.md#cost-check)).
- [ ] `relay` service → Source: the GitHub repository, branch `main`, with **Wait for CI**
      on. Never `railway up` from a laptop or from CI.
- [ ] `railway config plan`, then `railway config apply` for `.railway/railway.ts`. The
      plan must not delete a variable or a resource ([Deploy](runbook.md#deploy)).
- [ ] `relay` → Settings → Networking → custom domain `rc.<domain>`. Add the CNAME at the
      DNS provider and wait until Railway shows the certificate as issued.
- [ ] `relay` → Variables: `RC_RP_ID=rc.<domain>` (bare host),
      `RC_ORIGIN=https://rc.<domain>`, and `RC_DATABASE_URL` as a reference to
      `${{Postgres.DATABASE_URL}}`.
- [ ] VAPID keys: `pnpm build`, then
      `pnpm --filter @remote-control/relay admin vapid-keys` on the laptop; set
      `RC_VAPID_PUBLIC` and `RC_VAPID_PRIVATE` in Variables only.
- [ ] Sentry: create the project, then set `RC_SENTRY_DSN` (https).
- [ ] Optional: `RC_ADMIN_TOKEN` from `openssl rand -base64 33` for the
      [owner counters](runbook.md#owner-counters).
- [ ] Branch protection on `main` with the required checks `ci`, `agent-os` and `image`
      (the `gh api` command in [CI and branch protection](runbook.md#ci-and-branch-protection)).

First deploy and checks:

- [ ] Push or merge to `main`, wait for CI, and watch `railway logs --deployment`.
- [ ] `curl -si https://rc.<domain>/health` answers `200` over a valid certificate and
      shows the deployed `commit`.
- [ ] Error drill: `railway ssh -- node dist/admin.js sentry-test`, then check the
      Sentry issue shows `[redacted]` and no canary. Record it in the
      [runbook table](runbook.md#error-reporting-drill).
- [ ] Postgres → Backups: daily, weekly and monthly backups are on. Take a manual backup
      and run the [restore drill](runbook.md#restore-drill); record it.
- [ ] UptimeRobot: an HTTP monitor on `https://rc.<domain>/health` every 5 minutes, with
      e-mail alerts, showing green.
- [ ] Mint the owner's invite: `railway ssh -- node dist/admin.js invite`.

## B. npm package (Q15)

- [ ] npm account with two-factor authentication; `npm view remotectl` shows the name
      is free (or already the owner's).
- [ ] Publish the placeholder `remotectl@0.0.1` by hand from the owner's account (M0-27);
      `npm view remotectl` shows `0.0.1` with the owner as maintainer.
- [ ] Package settings → **trusted publisher**: GitHub Actions, repository
      `IvanBBaev/remote-control`, workflow `release.yml`, no environment.
- [ ] Package settings → Publishing access: require two-factor authentication and
      disallow tokens. No npm token is stored in GitHub secrets.
- [ ] Tag protection: only the owner can push `remotectl-v*` tags.
- [ ] Cut `0.1.0` as the [release checklist](../release-checklist.md) describes. The
      release items that need the relay wait for track A.
- [ ] `npm view remotectl@0.1.0` shows the version with the provenance badge.

## C. First user: the owner (needs A and B)

- [ ] On the phone, open the invite link on `https://rc.<domain>` (never the
      `*.up.railway.app` address), create the passkey and keep the recovery code.
- [ ] Install the app to the home screen, open it from the icon and turn on
      notifications.
- [ ] **Add a computer** and copy the login command it shows.
- [ ] On the computer: `npm install -g remotectl@0.1.0`, then paste the command
      (`remotectl login --relay https://rc.<domain> rc-enroll:…`).
- [ ] Add the allow-listed folders to `repositories` in the config file
      (`remotectl status` prints its path).
- [ ] `remotectl hooks install`, `remotectl install` and `remotectl pair`, then confirm
      the matching fingerprint on the phone.
- [ ] `remotectl status --self-test`, and approve the test request on the phone.
- [ ] One real Claude Code request approved from outside home: record it in
      `docs/verification/m0-exit.md`.
- [ ] Monitors still green, no new Sentry issue, and Railway usage as expected after the
      first day.
