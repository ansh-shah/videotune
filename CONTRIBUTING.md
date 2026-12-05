# Contributing

Use Node.js 22 or newer and run `npm ci --ignore-scripts`, then `npm run check`. The checks use Node's built-in test runner and lightweight Chrome and DOM mocks. There are no npm dependencies.

Keep runtime code as classic scripts: content scripts share the `VTX` namespace in Chrome's isolated world, and the background worker uses `importScripts`. The ordered content-file list is in `src/common/sites.js`.

## Test a change in Chrome

Load the repository root as an unpacked extension. After editing a file, reload the extension from `chrome://extensions` and reload the test pages.

1. On YouTube or Nebula, try pan, zoom, reset, auto-align and idle cursor hiding. Enter and leave fullscreen, then navigate to another video.
2. On another HTTP or HTTPS host, deny its permission prompt. Confirm it stays disabled. Grant permission on the next attempt and check that the controls start without reloading.
3. Disable that host while two matching tabs are open. Check that transforms and cursor behavior return to the player defaults and that an unrelated enabled host keeps working.
4. Try **Just this visit** on a fresh host. Reload it and confirm that no persistent site entry was added.
5. Change global and per-host preferences. Check that the override applies only to the intended hostname and that typing into a text field does not move the video.
6. Remeasure a display outside fullscreen. On a notched Mac, test fullscreen positioning on that display and on a second screen if available.
7. On a YouTube video, hold Space and press `B`, then let go. Confirm it stays at 2× and keeps playing, and that the note at the top center of the player fades after about a second, in full screen as well. Repeat with a quick tap of both keys, then with the mouse held on the video. Hold Space and press `B` again to return to the earlier speed. Press `Alt` + `.` and `Alt` + `,` and check the note at the top of the player each time. Lock, step up once, and confirm Space + `B` returns to normal speed and then locks at the adjusted speed. Move to the next video and confirm the speed carries over, then turn off **Keep the speed for the next video** and confirm it doesn't. Check that picking a speed from the player menu hands control back to the player.
8. Set a 1-minute YouTube limit and let it run out on a watch page, in full screen and in the miniplayer. Check an extension, a Short, a bedtime that covers the current time, and that playback stays stopped after a reload.
9. Turn on **Lock limits**, loosen a limit and confirm that it waits for midnight and that YouTube cannot be turned off.
10. Copy a release into a fresh folder, lower its manifest version, and run the update script. Confirm settings says the new version is in the folder, that **Reload** starts it, and that the script refuses to run in a git checkout.
11. Inspect the service worker and page consoles for errors. Test permission revocation in Chrome's extension details and a browser restart.

A passing Node test suite does not establish live player or browser compatibility. Include browser and OS versions, a reproducible page or minimal fixture, and expected versus observed behavior when reporting an issue. Leave account information and private browsing data out of reports.

## Package a release

Run `npm run check`, then `npm run package` with Python 3.10 or newer available as `python3`. Extract the ZIP into a fresh directory and load that directory in Chrome before distribution.

Publish the ZIP on a GitHub release tagged `v<version>`, with a `SHA256SUMS` file that lists it, such as the output of `shasum -a 256 videotune-<version>.zip`. The update scripts find the newest release through GitHub's latest-release link and refuse a ZIP that doesn't match its checksum.

Keep README and privacy statements consistent with the manifest and implementation. Add a regression test when changing permission scope, teardown or display calculations. Changes that introduce runtime dependencies also need their license notices in the distribution.
