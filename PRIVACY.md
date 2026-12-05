# Privacy

VideoTune has no analytics, advertising, remote service, or account system. It does not send video frames, page contents, or browsing records to the developer.

The extension makes one kind of network request. When you click **Check for updates** in settings, it asks GitHub's public API for the latest VideoTune release. The update scripts in the extension folder download the release from GitHub only when you run them. GitHub sees those requests the way it sees any visit, including your IP address. Nothing about your settings or viewing is sent.

## Page access

The extension reads video dimensions, position, playback state, and related DOM and style information on permitted pages. When the browser allows it, auto-align samples video pixels in an in-memory canvas to estimate black bars. It does not save those frames. Cross-origin restrictions can prevent sampling.

On YouTube, the extension reads the page path to tell watch pages, Shorts and other pages apart. While a limit needs it, it also measures how long video plays. To let you finish a video, it keeps that video's identifier in the page's memory until the video ends or you leave the page.

The popup reads the active tab's URL to show its hostname and request permission for that host. The background worker inspects accessible tab URLs when it needs to stop controls on a site you disable. VideoTune does not build or store a browsing history.

YouTube and Nebula are included in the required host permissions. Other hosts need an explicit permission grant from the popup. **Just this visit** uses a temporary `activeTab` grant. Chrome controls those permissions and may restrict access to a page or embedded frame.

## Saved settings

`chrome.storage.sync` holds global feature preferences, keyboard bindings, and hostname-specific feature overrides. If browser sync is enabled, the browser may transmit these settings through its sync service. Those overrides include the hostnames on which you changed feature settings. It also holds your YouTube limits.

`chrome.storage.local` holds the enabled-site list, initialization metadata, and up to 20 display profiles. A site record includes its host permission pattern and when it was added. Display profiles include screen dimensions, pixel ratio, available area, top inset, and save times. It also holds today's YouTube watch time and up to 120 days of daily totals. Today's record has the start and end times of playback, how much of it was Shorts, and which extensions, break reminders and finished-video allowance you used. It also keeps up to 200 of the previous day's intervals so break reminders work across midnight. Each earlier day keeps only its date, watch time, Shorts time, limit and number of extensions. VideoTune counts watch time only while a daily limit, Shorts allowance, bedtime, break reminder or **Keep counting without a limit** is on. This data stays in the local browser profile through the extension storage API.

VideoTune does not store video URLs, titles, playback positions, or sampled images.

## Remove data or access

Remove an optional site under **Sites** in settings to release its permission. Choose **Use defaults** under **Changed for one site** to clear that hostname's saved preferences. **Clear history** under **YouTube watch time** removes the saved daily totals; today's count stays until midnight. Display profiles have separate Remove buttons. A display may be measured again when you next use VideoTune on it.

You can review or withhold site access in Chrome's extension details. Reload affected pages after changing browser-level access if controls remain on screen. Uninstalling VideoTune removes its extension storage from that browser profile; browser sync manages any synced copies under your browser's settings.
