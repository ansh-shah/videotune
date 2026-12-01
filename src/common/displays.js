(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  if (VTX.displays) return;

  const STORAGE_KEY = 'displays';
  const AR_16_9 = 16 / 9;
  const NOTCH_MIN_PX = 32; // notched Mac menu bar is ~37–38px; classic is ~25
  const MAX_DISPLAYS = 20;
  const RESIZE_MS = 250;

  let memory = Object.create(null); // id -> profile
  let currentProfile = null;
  const changeListeners = new Set();
  let storageRevision = 0;
  let contentBound = false;
  let resizeTimer = 0;
  let writing = false;

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function isMac() {
    try {
      const p = navigator.platform || '';
      const ua = navigator.userAgent || '';
      return /Mac/i.test(p) || /Mac OS/.test(ua);
    } catch (e) {
      return false;
    }
  }

  function roundDpr(dpr) {
    const n = Number(dpr);
    if (!isFinite(n) || n <= 0) return 1;
    return Math.round(n * 100) / 100;
  }

  function displayId(width, height, dpr) {
    return String(width) + 'x' + String(height) + '@' + String(roundDpr(dpr));
  }

  function letterboxTop(width, height, ar) {
    const w = Number(width);
    const h = Number(height);
    const a = Number(ar);
    if (!w || !h || !a || a <= 0) return 0;
    if (w / h >= a - 1e-6) return 0;
    const gap = (h - w / a) / 2;
    return gap > 0 && isFinite(gap) ? gap : 0;
  }

  function measureEnvSafeTop() {
    try {
      const el = document.createElement('div');
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText =
        'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)';
      const root = document.documentElement;
      if (!root) return 0;
      root.appendChild(el);
      const pt = parseFloat(window.getComputedStyle(el).paddingTop) || 0;
      root.removeChild(el);
      return pt > 0 && isFinite(pt) ? pt : 0;
    } catch (e) {
      return 0;
    }
  }

  function measure() {
    let width = 0;
    let height = 0;
    let dpr = 1;
    let availWidth = 0;
    let availHeight = 0;
    let availTop = 0;
    let availLeft = 0;
    try {
      const s = window.screen;
      width = (s && s.width) || 0;
      height = (s && s.height) || 0;
      availWidth = (s && s.availWidth) || width;
      availHeight = (s && s.availHeight) || height;
      availTop = s && typeof s.availTop === 'number' ? s.availTop : 0;
      availLeft = s && typeof s.availLeft === 'number' ? s.availLeft : 0;
    } catch (e) {
      /* ignore */
    }
    try {
      dpr = roundDpr(window.devicePixelRatio || 1);
    } catch (e2) {
      dpr = 1;
    }

    let topInset = 0;
    if (isMac() && availTop >= NOTCH_MIN_PX) topInset = availTop;
    const envInset = measureEnvSafeTop();
    if (envInset > topInset) topInset = envInset;

    return normalize({
      width: width,
      height: height,
      dpr: dpr,
      availWidth: availWidth,
      availHeight: availHeight,
      availTop: availTop,
      availLeft: availLeft,
      topInset: topInset
    });
  }

  function normalize(snap) {
    const width = Math.round(Number(snap && snap.width) || 0);
    const height = Math.round(Number(snap && snap.height) || 0);
    const dpr = roundDpr(snap && snap.dpr);
    const topInset = Math.max(0, Math.round(Number(snap && snap.topInset) || 0));
    const id =
      snap && typeof snap.id === 'string' && snap.id
        ? snap.id
        : displayId(width, height, dpr);
    return {
      id: id,
      width: width,
      height: height,
      dpr: dpr,
      pxWidth: Math.round(width * dpr),
      pxHeight: Math.round(height * dpr),
      availWidth: Math.round(Number(snap && snap.availWidth) || width),
      availHeight: Math.round(Number(snap && snap.availHeight) || height),
      availTop: Math.round(Number(snap && snap.availTop) || 0),
      availLeft: Math.round(Number(snap && snap.availLeft) || 0),
      topInset: topInset,
      ar: width && height ? width / height : 0,
      letterboxTop16x9: letterboxTop(width, height, AR_16_9),
      contentHeight16x9: width ? width / AR_16_9 : 0,
      savedAt: snap && snap.savedAt ? snap.savedAt : Date.now(),
      updatedAt: snap && snap.updatedAt ? snap.updatedAt : Date.now()
    };
  }

  function merge(prev, snap, force) {
    const out = normalize(snap);
    if (prev && !force) {
      if ((prev.topInset || 0) > 0 && (out.topInset || 0) === 0) {
        out.topInset = prev.topInset;
        out.availTop = prev.availTop;
      }
      out.savedAt = prev.savedAt || out.savedAt;
    }
    out.updatedAt = Date.now();
    if (!out.savedAt) out.savedAt = out.updatedAt;
    return out;
  }

  function prune(map) {
    const ids = Object.keys(map);
    if (ids.length <= MAX_DISPLAYS) return map;
    ids.sort(function (a, b) {
      return (map[a].updatedAt || 0) - (map[b].updatedAt || 0);
    });
    const drop = ids.length - MAX_DISPLAYS;
    for (let i = 0; i < drop; i++) delete map[ids[i]];
    return map;
  }

  function loadAll() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get([STORAGE_KEY], function (res) {
          if (chrome.runtime && chrome.runtime.lastError) return resolve({});
          const raw = res && isObj(res[STORAGE_KEY]) ? res[STORAGE_KEY] : {};
          const out = Object.create(null);
          for (const id in raw) {
            if (isObj(raw[id])) out[id] = normalize(raw[id]);
          }
          resolve(out);
        });
      } catch (e) {
        resolve({});
      }
    });
  }

  function saveAll(map) {
    writing = true;
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.set({ displays: prune(map) }, function () {
          writing = false;
          if (chrome.runtime && chrome.runtime.lastError) resolve(false);
          else resolve(true);
        });
      } catch (e) {
        writing = false;
        resolve(false);
      }
    });
  }

  function emitChange() {
    for (const listener of changeListeners) {
      try {
        listener(currentProfile);
      } catch (e) {
        /* never throw from listeners */
      }
    }
  }

  function remember(profile) {
    if (!profile || !profile.id) return;
    memory[profile.id] = profile;
    currentProfile = profile;
  }

  function syncCurrentFromMemory() {
    const snap = measure();
    const found = memory[snap.id] || null;
    currentProfile = found || snap;
    return currentProfile;
  }

  function upsert(snap, force) {
    const measured = snap ? normalize(snap) : measure();
    return loadAll().then(function (all) {
      memory = all;
      const prev = all[measured.id] || null;
      const next = merge(prev, measured, !!force);
      const same =
        prev &&
        prev.topInset === next.topInset &&
        prev.width === next.width &&
        prev.height === next.height &&
        prev.dpr === next.dpr;
      if (!force && same) {
        remember(next);
        return next;
      }
      all[next.id] = next;
      return saveAll(all).then(function () {
        remember(next);
        emitChange();
        return next;
      });
    });
  }

  function ensure() {
    return upsert(measure(), false);
  }

  function recalculate() {
    return upsert(measure(), true);
  }

  function list() {
    return loadAll().then(function (all) {
      memory = all;
      syncCurrentFromMemory();
      const ids = Object.keys(all);
      ids.sort(function (a, b) {
        return (all[b].updatedAt || 0) - (all[a].updatedAt || 0);
      });
      return ids.map(function (id) {
        return all[id];
      });
    });
  }

  function remove(id) {
    if (!id) return Promise.resolve(false);
    return loadAll().then(function (all) {
      if (!all[id]) return false;
      delete all[id];
      delete memory[id];
      return saveAll(all).then(function (ok) {
        syncCurrentFromMemory();
        emitChange();
        return ok;
      });
    });
  }

  /* Tab snapshot wins for identity (the video's screen). Popup snapshot wins
   * for topInset when both are the same display — the popup is never fullscreen,
   * so availTop still reports the menu bar / notch. */
  function prefer(tabSnap, popupSnap) {
    if (!tabSnap) return popupSnap ? normalize(popupSnap) : null;
    if (!popupSnap) return normalize(tabSnap);
    const tab = normalize(tabSnap);
    const pop = normalize(popupSnap);
    if (tab.id !== pop.id) return tab;
    const out = Object.assign({}, tab);
    if (pop.topInset >= out.topInset) {
      out.topInset = pop.topInset;
      out.availTop = pop.availTop;
    }
    return normalize(out);
  }

  function current() {
    if (currentProfile && currentProfile.id) return currentProfile;
    return measure();
  }

  function onStorageChanged(changes) {
    if (!changes[STORAGE_KEY] || writing) return;
    storageRevision++;
    const next = changes[STORAGE_KEY].newValue;
    memory = isObj(next) ? next : Object.create(null);
    for (const id in memory) {
      if (isObj(memory[id])) memory[id] = normalize(memory[id]);
    }
    syncCurrentFromMemory();
    emitChange();
  }

  function onChange(cb) {
    changeListeners.add(cb);
    if (changeListeners.size === 1) {
      chrome.storage.local.onChanged.addListener(onStorageChanged);
      const revision = ++storageRevision;
      // A popup may have recalculated the screen while auto-align was off.
      loadAll().then(function (all) {
        if (revision !== storageRevision) return;
        memory = all;
        syncCurrentFromMemory();
        emitChange();
      });
    }
    return function () {
      if (changeListeners.delete(cb) && changeListeners.size === 0) {
        storageRevision++;
        chrome.storage.local.onChanged.removeListener(onStorageChanged);
      }
    };
  }

  function onResize() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resizeTimer = 0;
      ensure();
    }, RESIZE_MS);
  }

  function watchMessages() {
    try {
      chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'VTX_DISPLAY_MEASURE') {
          try {
            sendResponse({ ok: true, display: measure() });
          } catch (e) {
            sendResponse({ ok: false });
          }
          return;
        }
        if (msg.type === 'VTX_DISPLAY_ENSURE') {
          ensure().then(
            function (d) {
              sendResponse({ ok: true, display: d });
            },
            function () {
              sendResponse({ ok: false });
            }
          );
          return true;
        }
      });
    } catch (e) {
      /* ignore */
    }
  }

  function init(opts) {
    opts = opts || {};
    ensure();
    if (opts.content && !contentBound) {
      contentBound = true;
      try {
        window.addEventListener('resize', onResize, true);
      } catch (e) {
        /* ignore */
      }
      watchMessages();
    }
  }

  function sizeLabel(d) {
    if (!d) return 'Unknown display';
    return d.width + ' × ' + d.height;
  }

  function metaLabel(d) {
    if (!d) return '';
    const parts = [];
    if (d.pxWidth && d.pxHeight) parts.push(d.pxWidth + ' × ' + d.pxHeight + ' px');
    if (d.dpr) parts.push(d.dpr + '×');
    if (d.topInset > 0) parts.push(d.topInset + 'px below notch');
    else parts.push('no top inset');
    return parts.join(' · ');
  }

  VTX.displays = {
    AR_16_9: AR_16_9,
    measure: measure,
    letterboxTop: letterboxTop,
    normalize: normalize,
    prefer: prefer,
    ensure: ensure,
    upsert: upsert,
    recalculate: recalculate,
    list: list,
    remove: remove,
    current: current,
    onChange: onChange,
    init: init,
    sizeLabel: sizeLabel,
    metaLabel: metaLabel
  };
})();
