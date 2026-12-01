# VideoTune

VideoTune lets you move and zoom HTML video with the keyboard, align the picture to the top of its player, and hide an idle cursor. It is a Manifest V3 extension for Chrome 102 or newer.

On a notched Mac display, auto-align can place fullscreen video below the camera cutout. On other screens, it removes the empty space above the picture. You can adjust framing yourself at any time.

## Install

Download the source folder, or extract a packaged `videotune-1.2.0.zip`. You do not need Node.js to use the extension.

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Open a YouTube or Nebula video and try `Alt` + an arrow key.

Keep that folder on your computer. Chrome loads the extension from it. After replacing files with a newer version, click **Reload** on the extension and reload any video tabs.

## Choose where it runs

YouTube and Nebula are built in. Chrome grants their host permissions at installation, and VideoTune registers its content scripts for those sites. Their entries stay in the enabled-sites list; the feature switches and shortcuts remain configurable.

For another site, open its page and use **Enable on this site** in the popup. Chrome asks for access to the exact hostname shown there. Enabling `video.example.com` does not enable `example.com` or a neighboring subdomain. HTTP and HTTPS pages on that hostname share the grant.

**Enable once** uses the temporary `activeTab` grant from your click on the extension. It applies to the current page without adding a saved site. Reload or navigate away to end that session. Browser restrictions still apply to embedded players.

Turn an optional site off in the popup, or remove it under **Options > Enabled sites**. VideoTune unregisters its scripts, tears down controls in matching open pages, and releases that site's permission. Feature preferences for the hostname remain until you remove them under **Per-site feature settings**.

VideoTune never registers a content script for every website. The manifest declares optional HTTP and HTTPS access so that you can choose sites later. The [privacy details](PRIVACY.md) explain what it reads and saves.

## Controls

| Action | Default shortcut |
| --- | --- |
| Move up / down / left / right | `Alt` + arrow key |
| Zoom in | `Alt` + `=` |
| Zoom out | `Alt` + `-` |
| Reset manual pan and zoom | `Alt` + `0` |
| Toggle auto-align | `Alt` + `T` |
| Hide the cursor now | `Alt` + `H` |

On a Mac keyboard, `Alt` is **Option**. You can change every binding in **Options** if a site or the browser uses the same keys. Shortcuts ignore text fields and editable content.

Within each permitted frame, VideoTune chooses the video with the largest visible area. A playing video wins when two candidates have the same area. Cross-origin frames need their own matching permission.

Pan and zoom reset on page reload. Switching to another player clears the previous player's adjustment. Resetting manual framing keeps any active auto-align offset. Turning a site off restores the inline transform and transform origin that the player had before VideoTune changed them.

## Settings

The popup controls **Auto align to top** and **Hide cursor when idle** for the current hostname. Feature overrides are separate for `www.youtube.com` and `youtube.com`.

**Options** sets the defaults used on other enabled hosts: cursor hiding, auto-align, idle delay, zoom step, and movement step. It also lists enabled sites, saved displays, keyboard bindings, and per-host feature overrides. Changes save as you make them. Auto-align starts off; idle cursor hiding starts on.

## YouTube limits

Open **Options** and find **YouTube limits**. You can turn either control on independently.

- Turn on **Limit daily watch time** and choose how many minutes you want. Regular videos, live streams and Shorts count while they play in a visible YouTube tab. Paused videos, background tabs, feed previews and embedded players use none of your allowance. Two visible windows playing at once count the same minutes only once. When time runs out, playback pauses until local midnight. Choose **Stay on this page** to keep reading the comments.
- Turn on **Block the Shorts feed** to stop playback when you open the feed or follow a direct Shorts link. Regular videos remain available.

The popup on YouTube shows your remaining allowance. Your settings sync through Chrome, but each browser profile keeps its own total. VideoTune stores playback intervals for the daily count without collecting video titles or URLs.


## Displays and the Mac notch

VideoTune saves each display's size, pixel ratio, and measured top inset locally. Auto-align uses that geometry for fullscreen YouTube watch and embed pages, with a 16:9 assumption when the reported frame is close to that ratio. Shorts and clearly different aspect ratios use the reported size.

If the picture clips at the top, leave browser fullscreen and click **Recalc** in the popup, or **Recalculate this display** in Options. A windowed measurement lets Chrome report the menu-bar inset. Recalculate after changing display scaling as well.

Screens with the same dimensions and pixel ratio share a profile. The notch measurement is a browser-derived estimate and may need recalculation after display or operating-system changes.

## Limits

- Chromium needs one real mouse movement after page load before it will hide the cursor.
- Cross-origin video often blocks pixel sampling. Auto-align then uses player geometry; it cannot identify black bars encoded into those frames.
- Very dark scenes can look like black bars. For readable video, the sampler takes multiple samples over time before applying a correction.
- Some players replace video elements or rewrite styles. VideoTune can reapply a transform to an existing element; a replacement element starts with its own state.
- Browser pages, the Chrome Web Store, file URLs, and players inside frames without a matching grant are outside the supported scope.

## How it works

The background service worker owns permissions and dynamic script registration. It responds to installation, startup, permission changes, and popup messages. It has no page-navigation listener or recurring background timer.

Content scripts discover video elements and manage transforms, alignment, and cursor hiding. They run only on the built-in or explicitly enabled hosts, plus temporary one-page sessions. Video discovery polls only after a frame contains video and pauses polling while the page is hidden.

The runtime is plain JavaScript with no build step or third-party packages. The source modules live under `src/common`, `src/content`, `src/background`, `src/popup`, and `src/options`. See [contributing](CONTRIBUTING.md) for checks and a manual test sequence.

## Development and packaging

Use Node.js 22 or newer for checks. Packaging also needs Python 3.10 or newer.

```sh
npm ci --ignore-scripts
npm run check
npm run package
```

The package command writes `release/videotune-1.2.0.zip`. It contains the loadable extension, license and user documentation. Tests and development tools stay in the source repository. The ZIP uses fixed file dates and permissions so repeated packaging of the same files produces the same archive.

The automated checks cover syntax, manifest and UI resource paths, permission scope, registration and revocation, teardown, display geometry, video selection, and restoration of player styles. Live browser testing is separate from those checks.

## License

[MIT](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for the runtime and tooling inventory.
