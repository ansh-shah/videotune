# VideoTune

VideoTune lets you move and zoom web video, align the picture to the top of its player, hide an idle cursor, and limit your time on YouTube. It is a Manifest V3 extension for Chrome 123 or newer and other current Chromium browsers.

![The VideoTune popup in dark and light themes](docs/popup.png)

On a notched Mac display, auto-align can place full screen video below the camera cutout. On other screens, it removes the empty space above the picture. You can adjust framing yourself at any time.

## Install

Download `videotune-2.2.2.zip` from the [latest release](https://github.com/ansh-shah/videotune/releases/latest) and extract it. You do not need Node.js to use the extension. A git clone of the source also loads, but the update script won't run in one, so use `git pull` there instead.

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Open a YouTube or Nebula video and click the VideoTune icon.

Keep that folder on your computer. Chrome loads the extension from it. After replacing files with a newer version, click **Reload** on the extension and reload any video tabs.

## Update

Chrome won't let an extension loaded this way replace its own files, so updates run from the folder:

1. Double-click **Update VideoTune.command** on a Mac or **Update VideoTune.bat** on Windows. On Linux, run `sh update/update.sh` in the folder.
2. When it finishes, open VideoTune settings and click **Reload** under **Updates**. That restarts the extension and closes the settings tab. Reload your video tabs afterwards.

The script downloads the latest release from GitHub, checks it against the release's `SHA256SUMS` file, and copies its files over the folder. Files that aren't part of the release stay where they are. It changes nothing if the folder is already up to date, if the download doesn't match its checksum, or if the folder is a git checkout. **Check for updates** in settings tells you whether a newer release is out.

The first time you open the Mac file, macOS may refuse because the file came from the internet. Control-click it and choose **Open**, or allow it under **Privacy & Security** in System Settings. Windows may also ask you to confirm the first run. Release 2.0.0 and earlier don't include the update files, so moving off 2.0.0 takes one manual install. From 2.1.0 on, the script handles updates.

## Choose where it runs

YouTube and Nebula are built in. Chrome grants their host permissions at installation, and VideoTune registers its content scripts for those sites. You can switch either one off in the popup or in settings. Chrome keeps the built-in permission, but VideoTune stops running there.

For another site, open its page, open the popup and click **Turn on for this site**. Chrome asks for access to the exact hostname shown there. Enabling `video.example.com` does not enable `example.com` or a neighboring subdomain. HTTP and HTTPS pages on that hostname share the grant. Whole-domain sites saved by earlier local builds keep working until you turn them off.

**Just this visit** uses the temporary `activeTab` grant from your click on the extension. It applies to the current page without adding a saved site. Reload or navigate away to end that session. Browser restrictions still apply to embedded players.

Turn an optional site off in the popup, or under **Sites** in settings. VideoTune unregisters its scripts, tears down controls in matching open pages, and releases that site's permission. Feature preferences for the hostname remain until you choose **Use defaults** for it.

VideoTune never registers a content script for every website. The manifest declares optional HTTP and HTTPS access so that you can choose sites later. The [privacy details](PRIVACY.md) explain what it reads and saves.

## Framing

The popup has a pad that stands for your screen. Drag the picture to move the video, scroll to zoom, or use the buttons beside it. Double-click the pad to reset. The same controls work from the keyboard on the video page:

| Action | Default shortcut |
| --- | --- |
| Move up / down / left / right | `Alt` + arrow key |
| Zoom in | `Alt` + `=` |
| Zoom out | `Alt` + `-` |
| Reset framing | `Alt` + `0` |
| Toggle auto-align | `Alt` + `T` |
| Hide the cursor now | `Alt` + `H` |
| Lock or unlock speed | Hold `Space`, press `B` |
| Speed up / slow down | `Alt` + `.` / `Alt` + `,` |

On a Mac keyboard, `Alt` is **Option**. You can change every binding in settings if a site or the browser uses the same keys. Shortcuts ignore text fields and editable content. After each shortcut, a short note in the style of YouTube's 2× pill appears at the top center of the player, including in full screen.

Within each permitted frame, VideoTune chooses the video with the largest visible area. A playing video wins when two candidates have the same area. Cross-origin frames need their own matching permission.

Pan and zoom reset on page reload. Switching to another player clears the previous player's adjustment. Resetting manual framing keeps any active auto-align offset. Turning a site off restores the inline transform and transform origin that the player had before VideoTune changed them.

## Playback speed

YouTube plays at 2× while you hold Space or hold the mouse button on the video, and shows a "2×" badge at the top of the player until you let go. To keep the faster speed after you let go, press `B` during the hold. VideoTune sets the speed on the video itself, so YouTube shows no badge. Hold and press `B` again to return to the speed you had before. The locked speed is 2× unless you change it under **Playback speed** in settings, where it goes from 0.5× to 4× in steps of 0.1×.

`Alt` + `.` speeds the video up and `Alt` + `,` slows it down, by 0.1× a press unless you set another step in settings. YouTube's `Shift` + `>` and `Shift` + `<` change YouTube's own speed setting, which doesn't know about a locked speed. VideoTune's keys start from the speed that is playing and go past YouTube's 2× limit, up to 16×. While a speed is locked, they change the locked speed, and Space + `B` still returns to the speed you had before the lock. The next lock in that tab uses the adjusted speed until you change **Locked speed** in settings.

Your speed carries over when the tab moves to another video. Turn off **Keep the speed for the next video** in settings to start each video at the player's own speed. Picking a speed in the player's menu hands control back to the player, and YouTube's menu keeps showing its own setting while VideoTune sets the speed. If a quick Space + `B` would have paused or played the video, VideoTune puts it back the way it was. To rebind the lock to another Space shortcut in settings, hold Space before pressing the second key. It can also have an ordinary shortcut that needs no hold. The same keys work on other enabled sites.

## YouTube watch time

All limits start off. On YouTube, the popup offers a daily limit in one click and then shows how much time is left. The rest is in settings.

![The watch time settings, with sample data](docs/settings.png)

- Set the daily limit by dragging seven bars, one per weekday. You can change them together, as weekdays and weekend, or one at a time. The top of a bar means no limit and the bottom means no YouTube that day.
- Shorts can be allowed, given their own daily allowance inside the daily limit, or blocked.
- Bedtime stops videos between two times, including overnight.
- A break reminder appears after a stretch of watching without a five-minute gap.
- Extensions add a few minutes when time runs out. You choose how many a day, how long each lasts, and whether there is a wait before one starts. Days set to no YouTube have none.
- **Finish the current video** offers to let a nearly finished video end, once a day. Reloading the page cancels it.
- A heads-up can appear on the player before time runs out, and a countdown can show always, in the last 10 minutes, or never.
- **Lock limits** holds looser changes until midnight, along with any attempt to turn VideoTune off on YouTube. Stricter changes apply right away. You can still remove the extension in Chrome.

Time counts while a video, live stream or Short plays on its own YouTube page or in the miniplayer, in a visible tab. Paused video, background tabs, feed previews and players embedded on other sites do not count. Ads on a counted page do. Two visible windows playing at once count the same minutes once. Totals reset at local midnight, and each browser profile keeps its own.

The chart shows the last 14 days. VideoTune counts while a limit that uses time, bedtime, or break reminders are on. Turn on **Keep counting without a limit** to fill the chart without one.

If you used the 1.3 limit, its minutes and Shorts setting carry over with no extensions, so the upgrade does not loosen them.

## Settings

The popup controls **Align picture to the top** and **Hide the cursor when idle** for the current hostname. Those choices are separate for `www.youtube.com` and `youtube.com`.

The settings page sets the defaults used on other enabled hosts: cursor hiding, auto-align, idle time, zoom step, and move step. It also has the playback speed options, enabled sites, saved displays, keyboard shortcuts, and hosts with their own choices, and it checks for updates. Changes save as you make them. Auto-align starts off; idle cursor hiding starts on.

## Displays and the Mac notch

VideoTune saves each display's size, pixel ratio, and measured top inset locally. Auto-align uses that geometry for full screen YouTube watch and embed pages, with a 16:9 assumption when the reported frame is close to that ratio. Shorts and clearly different aspect ratios use the reported size.

If the picture clips at the top, leave browser full screen and click **Remeasure** in the popup, or **Remeasure this display** in settings. A windowed measurement lets Chrome report the menu-bar inset. Remeasure after changing display scaling as well.

Screens with the same dimensions and pixel ratio share a profile. The notch measurement is a browser-derived estimate and may need remeasuring after display or operating-system changes.

## Limits

- Chromium needs one real mouse movement after page load before it will hide the cursor.
- Cross-origin video often blocks pixel sampling. Auto-align then uses player geometry; it cannot identify black bars encoded into those frames.
- Very dark scenes can look like black bars. For readable video, the sampler takes multiple samples over time before applying a correction.
- Some players replace video elements or rewrite styles. VideoTune can reapply a transform to an existing element; a replacement element starts with its own state.
- Watch limits cover `www.youtube.com`, `m.youtube.com` and `youtube.com`. They do not cover YouTube Music or embedded players.
- Once time is up, a video already playing in a hidden tab is paused when you return to that tab.
- VideoTune does not work on browser pages, the Chrome Web Store, file URLs, or players inside frames without a matching grant.

## How it works

The background service worker owns permissions, dynamic script registration and the watch-time ledger. It responds to installation, startup, permission changes, and messages from the popup, settings page and YouTube tabs. It has no page-navigation listener or recurring background timer.

Content scripts discover video elements and manage transforms, alignment, and cursor hiding. On YouTube they also count playback and report closed intervals, which the worker merges. They run only on the built-in or explicitly enabled hosts, plus temporary one-page sessions. Video discovery reacts to page events and stops while the page is hidden.

The runtime is plain JavaScript with no build step or third-party packages. The source modules live under `src/common`, `src/content`, `src/background`, `src/popup`, and `src/options`. See [contributing](CONTRIBUTING.md) for checks and a manual test sequence.

## Development and packaging

Use Node.js 22 or newer for checks. Packaging also needs Python 3.10 or newer.

```sh
npm ci --ignore-scripts
npm run check
npm run package
```

The package command writes `release/videotune-2.2.2.zip`. It contains the loadable extension, the update scripts, license and user documentation. Publish it on a GitHub release tagged with the version, such as `v2.2.2`, along with a `SHA256SUMS` file that lists it. The update scripts look for those names. Tests and development tools stay in the source repository. The ZIP uses fixed file dates and permissions so repeated packaging of the same files produces the same archive.

The automated checks cover syntax, manifest and UI resource paths, permission scope, registration and revocation, teardown, display geometry, video selection, restoration of player styles, playback speed, the on-screen notes, and the watch limits.

## License

[MIT](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for the bundled font and the runtime and tooling inventory.
