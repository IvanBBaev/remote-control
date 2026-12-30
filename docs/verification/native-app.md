# Native phone app (M4)

Verification log for the Expo app in `apps/mobile` (ADR 0017). Each M4 work package adds
its evidence here; the M4 exit (a real iPhone allowing a real Claude Code request from
the Lock Screen Live Activity) is pending. See the M4-08 checklist below.

## M4-01 — scaffold and screens (2026-10-18)

**Result: pass.** The app builds as a dev client and runs in the iOS simulator (iPhone 18
Pro) on Expo SDK 58.0.7, React Native 0.88.0-rc.4 and expo-router 58.0.17. The
store holds fixture sessions until M4-03 wires the relay; a banner on every screen says so.

| Screen           | Screenshot                                              | Checked                                                                                                                       |
| ---------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Agents           | [agents.png](native-app/agents.png)                     | Sorted by urgency (needs OK, question, error, working, done, idle); countdown on pending rows; tab badge counts waiting rows. |
| Session approval | [session-approval.png](native-app/session-approval.png) | Tool, command, cwd, countdown; Deny / Allow / Always; composer locked while a request is pending.                             |
| Session question | [session-question.png](native-app/session-question.png) | Question header, prompt and options with descriptions; answering sends the option label.                                      |
| History          | [history.png](native-app/history.png)                   | Decisions newest first, with outcome, tool, detail, project and machine.                                                      |
| Settings         | [settings.png](native-app/settings.png)                 | Machines, pairing, notifications, Face ID and sample-data reset; unbuilt rows name their work package.                        |

Swipe right to Allow and left to Deny on an Agents row uses `ReanimatedSwipeable`, which
decides only when a drag is released past the threshold. Navigating between screens by
deep link was checked not to decide anything: the store's `decide` was traced across
the sequence session → history → session and was never called.

The screenshots cover the React Native views in `src/{app,ui}`. Vitest checks
`src/core`, `src/state` and `src/adapters` at 100 % coverage using mocked native
modules. Hardware verification remains part of M4-08.

### How to run

```sh
pnpm install
cd apps/mobile
pnpm exec expo prebuild --platform ios   # generates ios/, never committed
pnpm exec expo run:ios                   # builds the dev client and opens the simulator
```

Deep links: `remotecontrol://session/<id>`, `remotecontrol://history`,
`remotecontrol://settings`.

## M4-03 — shared phone core, live relay (2026-10-22)

**Result: pass.** The pure phone logic moved from `apps/web/src` to `packages/phone-core`
(realtime client and store, pairing, envelopes, relay API, passkey key derivation); the
PWA imports it from there and its tests run unchanged. The app runs the same code on
Hermes through `src/adapters/platform.ts` (noble crypto backend, `getRandomValues` from
expo-crypto, `crypto.subtle.digest`, `AbortSignal.timeout`, `TextDecoder`), keeps its
identity and paired computers in the Keychain (expo-secure-store,
`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`) and sends the session cookie and `Origin` itself
on fetch and on the WebSocket upgrade.

Checked against a local relay (`RC_ORIGIN=http://localhost:3200`, `RC_RP_ID=localhost`)
and a `remotectl` built from this tree, in the iPhone 18 Pro simulator:

| Step                                                | Evidence                                                                                                                                                                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App signs in with a dev session and binds the phone | Relay log: `phone_bind` 201, then `ws_open` with `kind: phone`.                                                                                                                                                               |
| Pairing                                             | `remotectl pair` and the app showed the same fingerprint; both confirmed; the computer is listed Online ([live-settings.png](native-app/live-settings.png)).                                                                  |
| A real pending request                              | A `PermissionRequest` sent through the installed `hook.cjs` appears on Agents with its countdown ([live-agents.png](native-app/live-agents.png)) and on the session screen ([live-session.png](native-app/live-session.png)). |
| Reconnect                                           | After the app is killed and relaunched it signs in again from the Keychain and shows the request.                                                                                                                             |

Until the app has its own passkey (M4-04) it sends only what needs no assertion (Deny,
handing back to the terminal); Allow, Always, answers and instructions say they need
Face ID. The agent therefore records the phone without passkey keys and relies on the
relay's check, as it says when pairing.

### How to run (development builds)

```sh
pnpm --filter @remote-control/relay build
# relay with RC_ORIGIN=http://localhost:3200 RC_RP_ID=localhost RC_PORT=3200 and your DB env
node apps/relay/dist/admin.js invite                       # one-time invite code
pnpm dev:session --relay http://localhost:3200 --invite <code>   # prints a session token
```

Deep links into Settings drive the app without typing (a headless simulator has no
taps): `remotecontrol://settings?relay=<url>&token=<token>` signs in (development
builds only), `remotecontrol://settings?pair=<code>` starts pairing, and in
development builds `&confirm=<fingerprint>` confirms it when it matches what the app
computed. The session token is a credential: keep it out of shell history and files
that are committed.

## M4-07 — widgets and Control Center (2026-10-22)

**Result: pass** for the home-screen widgets and the Control Center control. Lock Screen
accessories are not covered (see the end of this section).

The app writes a privacy-reduced snapshot to the App Group `group.dev.ivanbaev.remotecontrol`
(`src/core/widget-snapshot.ts`, `src/state/widget-sync.ts`). Each row holds only the
machine, project, state, a plain label, the deadline and a deep link, which is the push
summary level (D5). The snapshot is written only when something the widgets show
changes. The WidgetKit extension (`targets/widgets`, via `@bacons/apple-targets`) contains:

- **AgentsWidget**: small (most urgent session, countdown), medium (three rows, each its
  own link), and the Lock Screen `accessoryCircular`, `accessoryRectangular` and
  `accessoryInline` families.
- **WaitingControl** (iOS 18): a Control Center button labelled "N waiting" that opens the
  most urgent waiting session, or the agents list when nothing waits. Control Center does
  not follow an `OpenURLIntent`, so the control's intent opens the app and leaves the link
  in the App Group. The app opens it when it becomes active (`src/state/pending-link.ts`)
  and ignores records older than 30 s.

Checked in a scratch iPhone 18 Pro simulator (iOS 27) against the Release build, running
on sample data. The widgets were placed by hand. The taps run as an XCUITest against
SpringBoard ([WidgetTapUITests.swift](native-app/WidgetTapUITests.swift), in a UI-test
target added locally to the git-ignored `ios/` project). All four tests pass:

| Step                               | Evidence                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Widgets render the sample data     | Small widget shows billing-api; medium shows three rows ([widgets-home.png](native-app/widgets-home.png)). |
| Medium row 2 opens its session     | marketing-site session screen ([widget-tap-marketing-site.png](native-app/widget-tap-marketing-site.png)). |
| Medium row 3 opens its session     | infra session screen ([widget-tap-infra.png](native-app/widget-tap-infra.png)).                            |
| Small widget opens the most urgent | billing-api session screen ([widget-tap-billing-api.png](native-app/widget-tap-billing-api.png)).          |
| Control shows the live count       | "2 waiting" in Control Center ([control-center.png](native-app/control-center.png)).                       |
| Control opens the most urgent      | billing-api session screen ([control-tap-billing-api.png](native-app/control-tap-billing-api.png)).        |

The sample deadlines count from app launch, so relaunch the app before you run the tests.

**Not verified:** the Lock Screen accessory families compile and use the same views and
links, but none was placed on a Lock Screen. A headless simulator cannot reliably drive the
Lock Screen editor. This check is left for a device.

## M4-04 — device signing key, Allow with Face ID (2026-10-28)

**Result: pass.** An Allow from the app, approved with Face ID, reaches the agent signed
with the device key. The agent checks the signature itself and applies the decision.

The app's device key (`modules/device-key`) is a P-256 key whose every use needs the
currently enrolled biometry. In the simulator there is no Secure Enclave, so the key is a
keychain key with the same access control. Pairing msg3 carries the key's SPKI. Every
non-deny decision carries an ES256 signature over the canonical decision. The agent
verifies it in `device-signature-check.ts`; the relay never sees this proof.

Checked in the iPhone 18 Pro simulator (iOS 27, Face ID enrolled) against the Debug build.
Setup: a local relay and Postgres, `remotectl` paired with the app, and one
`PermissionRequest` (`pnpm test`) sent through the installed `hook.cjs`. The taps run as
an XCUITest ([AllowFaceIDUITests.swift](native-app/AllowFaceIDUITests.swift)), in a
UI-test target added locally to the git-ignored `ios/` project. While the test waits, the
host sends a Face ID match every few seconds. The test passes.

| Step                         | Evidence                                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| The request waits on Agents  | "1 needs you", the `pnpm test` row with its countdown ([device-key-agents.png](native-app/device-key-agents.png)).               |
| Session screen               | Run a command card with Deny and Allow ([device-key-session.png](native-app/device-key-session.png)).                            |
| Allow, Face ID match         | The card leaves the screen ([device-key-decided.png](native-app/device-key-decided.png)).                                        |
| The agent checks and applies | Agent log: `pending_removed` with `outcome: decided`, then `decision_applied` with `kind: allow`; no `device_signature_refused`. |
| The hook gets the answer     | `hook.cjs` prints `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`.                |

### How to run

```sh
# Face ID: Features → Face ID → Enrolled once, then while the test waits:
xcrun simctl spawn booted notifyutil -p com.apple.BiometricKit_Sim.pearl.match
```

- `hook.cjs` reads `agent.json` from its own directory, so run the copy that
  `remotectl hooks install` places in the agent's data directory, not the one in `dist/`.
  When it finds no `agent.json` it hands the request back to the terminal without output.
- The app needs the Expo SDK packages aligned at 58.0.16. With `expo` 58.0.7, the
  autolinking it brings does not register `expo-application` 58.1 (a Swift `@ExpoModule`
  macro module), and the app stops at launch with "Cannot find native module
  'ExpoApplication'".

**Not verified:** a real device's Secure Enclave key, and a biometry change that
invalidates the key. Both need a device.

## M4-05 — APNs and actionable notifications (2026-10-28)

**Result: partial.** Relay unit tests passed. The simulator push check remains open.

### Simulator history (2026-10-27 to 2026-10-28)

- On October 27, the M4-04 build succeeded but Xcode 27.1 required a newer
  CoreSimulator before the app could run (`ed45074`).
- At 00:42 on October 28 (UTC+02:00), M4-05 still listed that blocker. The push
  fixture was committed without a simulator result (`377702d`).
- At 01:41, M4-04 recorded a successful in-app Allow on the iPhone 18 Pro
  simulator running iOS 27 (`00fb377`). That test exercised Face ID in the app.
  It did not exercise notification delivery or the extension.

### Notification behavior

Relay (`apps/relay`): the APNs sender signs an ES256 provider token from the `.p8` in the
environment and posts to the sandbox or production host the token was registered for
(`push_subscriptions.kind`, migration 0004). Unit tests check the payload shape: a
generic alert, `category: rc.review-only`, `mutable-content: 1` and the metadata-only `rc`
object (D5). They also check that config never echoes the `.p8` key (D19) and that a gone token
(410) is deleted.

App (`apps/mobile`): the app registers the APNs token with the relay when it goes live,
shares each pairing's notification key with the Notification Service Extension through
the App Group Keychain, and registers the categories. Generic alerts offer Review and Deny.
Only decrypted pending requests get Allow, Review, Deny and Reply (`rc.pending`). Turn notices get Reply only. Every action that decides needs an unlocked
phone. The extension (`targets/notification-service`) opens `rc.sum` with AES-GCM, using
the AAD `rc/v1/push` + rid, and replaces the title, body and category. When the summary is
missing or cannot be opened, it keeps the generic alert.

### How to run

```sh
xcrun simctl push booted docs/verification/native-app/apns-pending.json
```

[apns-pending.json](native-app/apns-pending.json) carries no `rc.sum`, so it shows the
generic alert with only Review and Deny. To see a decrypted summary, the push must come
from a paired agent, because the summary is sealed with that pairing's key.

**Not verified:**

- The simulator push fixture above. Record the runtime, Xcode version and visible
  actions when running it. A simulated push cannot establish APNs delivery.
- Per-option answer buttons. The summary carries no options, so a question is answered
  by a Reply whose text matches an option label.

## RV-MOB-09 — Swift tests and simulator build in CI (2026-12-30)

`.github/workflows/native-ios.yml` runs on macOS when the app or the packages it uses
change. It has two jobs:

- `swift-tests`: `xcodebuild test` on `apps/mobile/targets/Package.swift`, a test-only
  package around the notification service and the widget snapshot reader.
- `build`: `expo prebuild --platform ios`, then an unsigned simulator build of the app with
  its extensions.

The Swift and TypeScript tests read the same vectors: `packages/crypto/test-vectors/push-summary.json`
and `apps/mobile/test-vectors/*.json`. A change to a sealed format, a shared key name or the
snapshot shape fails on both sides until the vectors are updated. The vectors hold no keys:
both sides build them from fixed bytes (32 times 1, 2, 3 or 4).

## M4-08 — TestFlight and physical iPhone

**Result: pending.** Record the date, build number, commit, Xcode version, iPhone
model and iOS version for each run. Keep each box open until the observed result
and supporting evidence are recorded. Use a disposable test pairing.

- [ ] **Release build APNs.** Install the TestFlight build and allow notifications.
      Pair a computer, background the app and trigger a request. Confirm production
      APNs delivery, the decrypted summary and the actions on the phone. Check that
      Review opens the matching request without deciding it.
- [ ] **Secure Enclave.** Verify that the native device key reports
      `secureEnclave: true`. Cancel Face ID on an Allow and confirm the request
      stays pending. Authenticate and confirm the agent applies the decision once.
- [ ] **Lock Screen accessory.** Place the circular, rectangular and inline widgets
      on the Lock Screen in turn. Check the waiting state, tap through to the
      expected destination and confirm that opening the app sends no decision.
- [ ] **Lock Screen Live Activity (M4 exit).** With M4-06 installed, trigger a real
      Claude Code permission request and choose Allow from the Live Activity.
      Record the authentication outcome and confirm the waiting terminal resumes
      exactly once. Check that the activity ends and its remote update payload
      contains no command, path or summary.
- [ ] **Face ID enrolment change.** On a test phone, change the enrolled face
      after pairing. Check that the old key cannot approve a new request. Follow
      the recovery prompt, pair again and confirm that a fresh request succeeds.
