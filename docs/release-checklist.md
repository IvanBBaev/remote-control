# Release checklist — `remotectl`

The owner publishes the reservation once (M0-27b). The Release workflow publishes
the agent from a version tag on a verified commit of `main` (M1-09, ADR 0003).
Keep a dated copy of the manual checks with the release evidence.

## Reserve the name once (owner, Q15)

1. From a clean checkout of `main`, confirm the intended npm account and registry.
   Use an interactive login with two-factor authentication. Stop if the name is
   already taken. If this account already owns the reservation, skip to setup.

   ```sh
   npm config get registry
   npm whoami
   npm view remotectl name version maintainers
   ```

   Expect `https://registry.npmjs.org/`. Only a verified missing package is a
   candidate for reservation. Authentication or network errors need investigation.

2. Inspect the reservation from the repository root.

   ```sh
   npm pack --dry-run ./tools/placeholder
   ```

   Expect exactly `package.json` and `README.md`. Check the name `remotectl`,
   version `0.0.1` and absence of executables, scripts and dependencies.
   Stop on any difference.

3. Only for the approved one-time reservation, run the following in a subshell
   and complete npm's two-factor challenge interactively.

   ```sh
   (
     cd tools/placeholder || exit 1
     npm publish --access public
   )
   npm view remotectl@0.0.1 name version maintainers
   ```

## One-time setup (owner)

- [ ] Verify ownership of `remotectl@0.0.1` on npmjs.com.
- [ ] Configure the trusted publisher for GitHub Actions, repository
      `IvanBBaev/remote-control`, workflow `release.yml`, no environment.
- [ ] Set publishing access to require two-factor authentication and disallow
      tokens. Keep npm tokens out of GitHub secrets.
- [ ] Restrict `remotectl-v*` tag creation to the owner.

## Cut an agent release

1. Start on clean, up-to-date `main`. Choose an unused version higher than both
   the local agent version and the published version. Reserve `0.0.1` permanently
   for the placeholder. Set `VERSION` to the chosen `x.y.z` in your shell.
2. Run `pnpm release:version "$VERSION"`, then `pnpm check`. Inspect the changes
   to `apps/agent/package.json` and `apps/agent/src/version.ts`. Review the manual
   checks below using the candidate build before tagging.
3. Commit only those two version files as `release: remotectl <x.y.z>`. Push
   `main` directly with `git push origin main`. Record the candidate with
   `CANDIDATE=$(git rev-parse HEAD)`.
4. Wait for the required checks on that exact commit to pass. Run
   `git fetch origin main` and confirm `git rev-parse origin/main` still equals
   the recorded commit. If the branch moved, review and check the new tip first.
5. The owner creates and pushes the approved tag on the checked commit.

   ```sh
   test -n "$VERSION" && test -n "$CANDIDATE" &&
     test "$(git rev-parse origin/main)" = "$CANDIDATE" &&
     git tag "remotectl-v$VERSION" "$CANDIDATE" &&
     git push origin "remotectl-v$VERSION"
   ```

6. Watch the Release workflow through checks, pack, verification, trusted
   publishing with provenance, signature verification and the GitHub release.
   On failure, check `npm view "remotectl@$VERSION"` before recovery. Never
   move the tag or retry publication of an existing version.
7. Verify the npm version, the provenance link to that run and the installation
   checks below. After the first working agent becomes `latest`, retire only
   the placeholder.

   ```sh
   npm view remotectl dist-tags
   npm deprecate remotectl@0.0.1 "Reservation only. Install the latest remotectl release."
   npm view remotectl@0.0.1 deprecated
   ```

To withdraw a faulty agent release, deprecate its exact version with a reason
and ship a new patch version.

## Manual checks

Use the candidate tarball for pre-release installation checks, then repeat
with the published version. The test plan is in `docs/analysis/reports/07-qa.md` §5.14.

```markdown
- [ ] Fixtures: `claude --version` recorded; recorder session run, anonymised
      (`pnpm fixtures:anonymise`), key sets diffed against committed fixtures; fixtures and
      `packages/fake-claude-code` updated if anything changed.
- [ ] Agent install: `npm install -g remotectl@<x.y.z>` on macOS, Windows and Linux;
      `remotectl hooks install`; `remotectl install`; the service survives a reboot;
      `remotectl uninstall` leaves no files.
- [ ] Real Claude Code: a Bash permission request reaches the phone as a push with the
      screen locked (iPhone and Android); the tap opens the request; Face ID / fingerprint
      on Allow; Claude continues.
- [ ] `AskUserQuestion` answered from the phone; one request denied; one request left to
      expire (Claude falls back to the terminal prompt).
- [ ] Connectivity: phone on mobile data, computer at home; the agent reconnects after a
      Wi-Fi drop; a WebSocket idle for more than 10 minutes through Railway stays up.
- [ ] Sessions: list, steps, diff and last turn match the terminal; a new instruction
      lands; a new session starts in an allow-listed repo and is refused outside it.
- [ ] Security: revoking a phone stops its frames; a second phone pairs; the lost-phone
      flow works.
- [ ] Privacy: the canary planted in a test prompt appears in neither the Railway logs
      nor a `pg_dump` of the relay database.
- [ ] Railway: deploy from `main`, migrations applied, `/health` green, cost page
      checked (docs/ops/runbook.md "Cost check").
```

Items for features that do not exist yet in this version are marked "n/a (WP id)"
instead of being ticked.
