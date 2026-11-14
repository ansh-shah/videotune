# Privacy

VideoTune has no analytics, advertising, remote service, or account system. Its code makes no outgoing network requests and does not send video frames, page contents, or browsing records to the developer.

## Page access

The extension reads video dimensions, position, playback state, and related DOM and style information on permitted pages. When the browser allows it, auto-align samples video pixels in an in-memory canvas to estimate black bars. It does not save those frames. Cross-origin restrictions can prevent sampling.

The popup reads the active tab's URL to show its hostname and request permission for that host. The background worker inspects accessible tab URLs when it needs to stop controls on a site you disable. VideoTune does not build or store a browsing history.

YouTube and Nebula are included in the required host permissions. Other hosts need an explicit permission grant from the popup. **Enable once** uses a temporary `activeTab` grant. Chrome controls those permissions and may restrict access to a page or embedded frame.

## Saved settings

`chrome.storage.sync` holds global feature preferences, keyboard bindings, and hostname-specific feature overrides. If browser sync is enabled, the browser may transmit these settings through its sync service. Those overrides include the hostnames on which you changed feature settings.

`chrome.storage.local` holds the enabled-site list, initialization metadata, and up to 20 display profiles. A site record includes its host permission pattern and when it was added. Display profiles include screen dimensions, pixel ratio, available area, top inset, and save times. This data stays in the local browser profile through the extension storage API.

VideoTune does not store video URLs, titles, playback positions, or sampled images.

## Remove data or access

Remove an optional site under **Options > Enabled sites** to release its permission. Remove its feature override under **Per-site feature settings** to clear that hostname's saved preferences. Display profiles have separate Remove buttons. A display may be measured again when you next use VideoTune on it.

You can review or withhold site access in Chrome's extension details. Reload affected pages after changing browser-level access if controls remain on screen. Uninstalling VideoTune removes its extension storage from that browser profile; browser sync manages any synced copies under your browser's settings.
