# Desktop installation

Open [the installation guide](../../apps/web/public/desktop-install.html) at
`/desktop-install.html` on the relay serving the web app. Use a secure origin.
The guide opens the root of that same relay in a separate tab.

1. In the new tab, follow the [Safari on Mac](https://support.apple.com/en-us/104996)
   or [desktop Chrome](https://support.google.com/chrome/answer/9658361?hl=en&co=GENIE.Platform%3DDesktop)
   instructions. Launch the installed app and confirm that it opens in its own window.
2. Check that the manifest starts at `/`, uses `standalone` display and provides
   192 × 192 and 512 × 512 icons. The web build also checks that the files exist.
3. On a platform with app badges enabled, sign in, allow notifications and pair a
   test computer. Send two test approval requests and verify the icon count reaches
   two. Resolve one and check that the count drops to one. Resolve the last request
   and check that the badge clears.
4. Repeat with badges unavailable. Both requests should still appear in Sessions.
