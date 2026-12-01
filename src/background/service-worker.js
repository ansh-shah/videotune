/* VideoTune background service worker (classic worker, MV3).
 *
 * Owns the per-site opt-in list and the dynamic content script registrations.
 * YouTube tabs report watch time here when the daily limit is enabled.
 */

importScripts('../common/limits.js', '../common/sites.js', 'youtube-usage.js');

(function () {
  'use strict';

  const S = globalThis.VTX.sites;

  const SCHEMA_VERSION = 1;

  /** Bundled in host_permissions — granted at install, cannot be given up. */
  const SEED_PATTERNS = S.BUILT_IN_PATTERNS;

  // Serialize storage read/modify/write operations from popup and permission events.
  let operation = Promise.resolve();
  function enqueue(work) {
    const next = operation.then(work);
    operation = next.catch(function (error) {
      console.warn('[VideoTune] Site operation failed', error);
    });
    return next;
  }

  function isSeed(pattern) {
    return SEED_PATTERNS.indexOf(pattern) !== -1;
  }

  // ---------------------------------------------------------------- storage --

  function getLocal(keys) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(keys, function (res) {
          if (chrome.runtime && chrome.runtime.lastError) resolve({});
          else resolve(res || {});
        });
      } catch (e) {
        resolve({});
      }
    });
  }

  function setLocal(obj) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.set(obj, function () {
          if (chrome.runtime && chrome.runtime.lastError) resolve(false);
          else resolve(true);
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  function hasPermission(pattern) {
    return new Promise(function (resolve) {
      try {
        chrome.permissions.contains({ origins: [pattern] }, function (granted) {
          if (chrome.runtime && chrome.runtime.lastError) resolve(false);
          else resolve(!!granted);
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  function removePermission(pattern) {
    return new Promise(function (resolve) {
      try {
        chrome.permissions.remove({ origins: [pattern] }, function (removed) {
          if (chrome.runtime && chrome.runtime.lastError) resolve(false);
          else resolve(!!removed);
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  /* A caller that knows the user's choice passes it; the permissions.onAdded
   * path does not, so fall back to reading the pattern itself. */
  function inferScope(pattern) {
    return String(pattern).indexOf('*://*.') === 0 ? 'domain' : 'host';
  }

  function makeRecord(pattern, host, scope) {
    return {
      id: S.scriptIdFor(pattern),
      host: host || S.hostOf(pattern),
      scope: scope === 'host' || scope === 'domain' ? scope : inferScope(pattern),
      required: isSeed(pattern),
      addedAt: Date.now()
    };
  }

  // ----------------------------------------------------------- registration --

  async function getRegistered() {
    try {
      const list = await chrome.scripting.getRegisteredContentScripts();
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  async function registerOne(pattern, rec) {
    if (!pattern || !rec) return false;
    if (S.isBroadPattern(pattern) && !S.isSavedDomain(pattern, rec)) return false;

    const granted = await hasPermission(pattern);
    if (!granted) return false;

    try {
      await chrome.scripting.registerContentScripts([
        {
          id: rec.id,
          matches: [pattern],
          js: S.contentFilesForHost(S.hostOf(pattern)),
          allFrames: true,
          runAt: 'document_idle',
          world: 'ISOLATED',
          persistAcrossSessions: true
        }
      ]);
      return true;
    } catch (e) {
      // A duplicate id means it is already registered, which is the state we
      // wanted anyway. Anything else is logged and treated as a failure.
      const msg = String((e && e.message) || e);
      if (/duplicate|already/i.test(msg)) return true;
      console.warn('[VideoTune] registerContentScripts failed for', pattern, msg);
      return false;
    }
  }

  async function unregisterOne(id) {
    if (!id) return false;
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Bring registrations and the stored site list back in sync.
   *   (a) drop registered vtx-* scripts that no longer have a site entry
   *   (b) drop site entries whose host permission has been revoked
   *   (c) register whatever is wanted but missing
   */
  async function reconcile() {
    const sites = await S.getSites();
    const registered = await getRegistered();

    const registeredIds = {};
    for (const script of registered) {
      if (script && typeof script.id === 'string' && script.id.indexOf('vtx-') === 0) {
        registeredIds[script.id] = script;
      }
    }

    const wantedIds = {};
    for (const pattern in sites) {
      const rec = sites[pattern];
      if (rec && rec.id) wantedIds[rec.id] = true;
    }

    // (a) orphaned registrations
    for (const id in registeredIds) {
      if (!wantedIds[id]) {
        await unregisterOne(id);
        delete registeredIds[id];
      }
    }

    // (b) entries whose permission is gone
    let changed = false;
    for (const pattern in sites) {
      const rec = sites[pattern];
      if (!rec || !rec.id || !(S.isAllowedPattern(pattern) || S.isSavedDomain(pattern, rec))) {
        delete sites[pattern];
        changed = true;
        continue;
      }
      const granted = await hasPermission(pattern);
      if (!granted) {
        await unregisterOne(rec.id);
        delete registeredIds[rec.id];
        delete sites[pattern];
        changed = true;
      }
    }

    // Existing profiles may still have a registration with an older file list.
    for (const pattern in sites) {
      const rec = sites[pattern];
      if (!registeredIds[rec.id]) {
        await registerOne(pattern, rec);
      } else {
        const js = S.contentFilesForHost(S.hostOf(pattern));
        const old = registeredIds[rec.id].js || [];
        if (js.length !== old.length || js.some((path, index) => path !== old[index])) {
          await chrome.scripting.updateContentScripts([{ id: rec.id, js: js }]);
        }
      }
    }

    if (changed) await S.setSites(sites);
    return sites;
  }

  // ------------------------------------------------------------- enable/off --

  async function enableSite(opts) {
    const pattern = opts && opts.pattern;
    if (!pattern || S.isBroadPattern(pattern)) return { ok: false, reason: 'bad-pattern' };

    if (!(await hasPermission(pattern))) return { ok: false, reason: 'permission-required' };
    const sites = await S.getSites();
    const existing = sites[pattern];
    const rec = existing && existing.id ? existing : makeRecord(pattern, opts.host, opts.scope);
    const registered = await registerOne(pattern, rec);
    if (!registered) return { ok: false, reason: 'registration-failed' };
    sites[pattern] = rec;
    if (!(await S.setSites(sites))) {
      if (!existing) await unregisterOne(rec.id);
      return { ok: false, reason: 'storage-failed' };
    }

    // Inject right now so open tabs on this site work without a reload.
    const tabIds = new Set(await openTabs(pattern));
    if (typeof opts.tabId === 'number') tabIds.add(opts.tabId);
    for (const tabId of tabIds) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tabId, allFrames: true },
          files: S.contentFilesForHost(S.hostOf(pattern))
        });
      } catch (e) {
        /* tab closed, restricted page, or no permission yet — harmless */
      }
    }

    return { ok: true, registered: registered, site: rec };
  }

  /** Tabs whose address this pattern's host permission lets us see. */
  async function openTabs(pattern) {
    try {
      const tabs = await chrome.tabs.query({ url: pattern });
      return tabs.filter(t => t.url && S.matchesUrl(pattern, t.url)).map(t => t.id);
    } catch (e) {
      return [];
    }
  }

  /** With limits locked, YouTube stays on until the lock comes off. */
  async function lockedOn(pattern) {
    const L = globalThis.VTX.limits;
    if (!S.matchesUrl(pattern, 'https://www.youtube.com/')) return false;
    try {
      const settings = await L.read();
      return settings.lock && L.restricts(settings);
    } catch (e) {
      return false;
    }
  }

  /**
   * Order matters here. The teardown message must go out before the permission
   * is dropped: once the origin permission is gone, tab.url comes back redacted
   * and we can no longer tell which tabs to notify.
   */
  async function disableSite(opts) {
    const pattern = opts && opts.pattern;
    if (!pattern) return { ok: false, reason: 'bad-pattern' };

    const sites = await S.getSites();
    const rec = sites[pattern];

    if (rec && rec.id) await unregisterOne(rec.id);
    else await unregisterOne(S.scriptIdFor(pattern));

    await teardownOpenTabs(pattern);

    if (rec) {
      delete sites[pattern];
      await S.setSites(sites);
    }

    // The manifest grants built-in sites; only their registration can be dropped.
    if (!isSeed(pattern)) await removePermission(pattern);

    return { ok: true };
  }

  /**
   * Tell already-injected content scripts on this pattern to shut down. Queries
   * every tab (no url filter) so we don't need the "tabs" permission; tabs we
   * can't read the url of get the message anyway and simply ignore it.
   */
  async function teardownOpenTabs(pattern) {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({});
    } catch (e) {
      return;
    }
    for (const t of tabs) {
      if (!t || typeof t.id !== 'number') continue;
      if (t.url && !S.matchesUrl(pattern, t.url)) continue;
      try {
        const p = chrome.tabs.sendMessage(t.id, { type: 'VTX_TEARDOWN', pattern: pattern });
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) {
        /* no receiver in that tab */
      }
    }
  }

  // --------------------------------------------------------------- seeding ---

  async function seedIfNeeded(force) {
    const data = await getLocal(['seeded', 'schemaVersion', 'sites']);
    if (!force && data.seeded) return;

    const sites = data.sites && typeof data.sites === 'object' ? data.sites : {};
    for (const pattern of SEED_PATTERNS) {
      if (!sites[pattern]) sites[pattern] = makeRecord(pattern, S.hostOf(pattern), 'domain');
      else sites[pattern].required = true;
    }
    await setLocal({ sites: sites, seeded: true, schemaVersion: SCHEMA_VERSION });
  }

  // -------------------------------------------------------------- listeners --

  chrome.runtime.onInstalled.addListener(function (details) {
    enqueue(async function () {
      const data = await getLocal(['seeded']);
      if ((details && details.reason === 'install') || !data.seeded) {
        await seedIfNeeded(true);
      }
      await reconcile();
    });
  });

  chrome.runtime.onStartup.addListener(function () {
    enqueue(reconcile);
  });

  // Safety net: the permission prompt can tear the popup down mid-flow, so the
  // grant itself is what actually enables a site.
  chrome.permissions.onAdded.addListener(function (perms) {
    const origins = (perms && perms.origins) || [];
    enqueue(async function () {
      for (const origin of origins) {
        if (S.isBroadPattern(origin)) continue;
        await enableSite({ pattern: origin, host: S.hostOf(origin), tabId: null });
      }
    });
  });

  chrome.permissions.onRemoved.addListener(function (perms) {
    const origins = (perms && perms.origins) || [];
    enqueue(async function () {
      const sites = await S.getSites();
      for (const origin of origins) {
        if (sites[origin]) await disableSite({ pattern: origin });
      }
      await reconcile();
    });
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'VTX_ENABLE_SITE') {
      enqueue(function () { return enableSite({
        pattern: msg.pattern,
        host: msg.host,
        scope: msg.scope,
        tabId: msg.tabId
      }); }).then(sendResponse, function () {
        sendResponse({ ok: false });
      });
      return true;
    }

    if (msg.type === 'VTX_DISABLE_SITE') {
      enqueue(async function () {
        if (await lockedOn(msg.pattern)) return { ok: false, reason: 'locked' };
        return disableSite({ pattern: msg.pattern });
      }).then(sendResponse, function () {
        sendResponse({ ok: false });
      });
      return true;
    }

    if (msg.type === 'VTX_LIST_SITES') {
      enqueue(function () { return S.getSites(); }).then(
        function (sites) {
          sendResponse({ sites: sites });
        },
        function () {
          sendResponse({ sites: {} });
        }
      );
      return true;
    }

    if (msg.type === 'VTX_INJECT_ONCE') {
      // Rides on the activeTab grant from the user's click on the action icon.
      chrome.tabs.get(msg.tabId)
        .then(function (tab) {
          return chrome.scripting.executeScript({
            target: { tabId: msg.tabId, allFrames: true },
            files: S.contentFilesForHost(new URL(tab.url).hostname)
          });
        })
        .then(
          function () {
            sendResponse({ ok: true });
          },
          function (e) {
            sendResponse({ ok: false, error: String((e && e.message) || e) });
          }
        );
      return true;
    }
  });
})();
