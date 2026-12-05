/* Settings > Updates.
 *
 * An unpacked extension can't replace its own files, so updating is done by
 * the "Update VideoTune" script in the extension folder. This section tells
 * you whether GitHub has a newer release, notices when the script has put
 * new files in the folder, and reloads the extension to start using them.
 */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  const RELEASES_API = 'https://api.github.com/repos/ansh-shah/videotune/releases/latest';

  /** -1, 0 or 1 as version a is lower than, equal to or higher than b. */
  function compareVersions(a, b) {
    const x = String(a).split('.').map(Number);
    const y = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const p = x[i] || 0;
      const q = y[i] || 0;
      if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
  }

  /** "v2.1.0" → "2.1.0"; anything that isn't a plain release tag → null. */
  function versionFromTag(tag) {
    const match = /^v(\d+\.\d+\.\d+)$/.exec(String(tag || ''));
    return match ? match[1] : null;
  }

  /**
   * What to tell the user.
   * loaded: the running version. onDisk: the folder's manifest version, or
   * null if unknown. latest: GitHub's newest release, null if not checked,
   * or 'error' if the check failed.
   */
  function describe(loaded, onDisk, latest) {
    if (onDisk && compareVersions(onDisk, loaded) !== 0) {
      return { text: 'Version ' + onDisk + ' is in the folder. Click Reload to start using it, then reload your video tabs.', reload: true };
    }
    if (latest === 'error') return { text: 'Couldn\'t reach GitHub. Try again later.', reload: false };
    if (!latest) return { text: 'Check GitHub to see whether a newer release is out.', reload: false };
    const order = compareVersions(latest, loaded);
    if (order > 0) {
      return { text: 'Version ' + latest + ' is out. Double-click Update VideoTune in the VideoTune folder, then click Reload.', reload: false };
    }
    if (order < 0) return { text: 'This copy is newer than the latest release (' + latest + ').', reload: false };
    return { text: 'This is the latest release.', reload: false };
  }

  async function diskVersion() {
    try {
      const response = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
      const manifest = await response.json();
      return typeof manifest.version === 'string' ? manifest.version : null;
    } catch (e) {
      return null;
    }
  }

  async function latestVersion() {
    try {
      const response = await fetch(RELEASES_API, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok) return 'error';
      return versionFromTag((await response.json()).tag_name) || 'error';
    } catch (e) {
      return 'error';
    }
  }

  function start() {
    const $ = id => document.getElementById(id);
    const loaded = chrome.runtime.getManifest().version;
    let onDisk = null;
    let latest = null;

    function render() {
      const view = describe(loaded, onDisk, latest);
      $('installedVersion').textContent = 'VideoTune ' + loaded;
      $('updateStatus').textContent = view.text;
      $('reloadExtension').classList.toggle('primary', view.reload);
    }

    async function refreshDisk() {
      onDisk = await diskVersion();
      render();
    }

    $('checkUpdates').addEventListener('click', async function () {
      const button = $('checkUpdates');
      button.disabled = true;
      button.textContent = 'Checking…';
      latest = await latestVersion();
      onDisk = await diskVersion();
      button.disabled = false;
      button.textContent = 'Check for updates';
      render();
    });

    /* Reloading restarts the extension, which also closes this tab. */
    $('reloadExtension').addEventListener('click', function () {
      chrome.runtime.reload();
    });

    /* Coming back from running the update script. */
    addEventListener('focus', refreshDisk);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshDisk();
    });

    render();
    refreshDisk();
  }

  VTX.updates = { start, compareVersions, versionFromTag, describe };
})();
